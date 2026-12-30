/**
 * Antigravity CLI (`agy acp`) sessions: one owned stdio child per live session,
 * spoken to as an ACP v1 client. This is the fourth sibling of the bridge, Pi
 * RPC and Prime daemon transports; `TransportSession` supplies the replay maps
 * and the EventEmitter shape its consumers already expect.
 *
 * Pi-dish never injects prompt text or history (no `_meta` system prompt),
 * never reads `agy` token files and never sets GEMINI_HOME: the agent keeps its
 * own sign-in, tools and transcript store. The Pi-format mirror written here is
 * the only history surface pi-dish reads.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import fs = require('fs');
import path = require('path');
import crypto = require('crypto');
import { once } from 'events';
import { dishDir, replaceFile } from './dish-store';
import { createJsonLineSplitter } from './line-splitter';
import { PendingRequests } from './pending-requests';
import { asRecord, type ProtocolRecord } from './wire-protocol';
import { record as isRecord, finite, text } from './helper-values';
import { errorMessage } from './http-boundary';
import { describeStartError, type AgyStartTrace } from './agy-start-log';
import { trackRunningToolCalls } from './running-tool-calls';
import { reduceExtensionUIState } from './extension-ui-state';
import { TransportSession } from './transport-session';
import type { NativeSessionId, PromptOptions } from './contracts';
import { validSessionId } from './session-key';
import { getHarness, parseLaunchWords } from './harnesses';
import { harnessLaunchSpec } from './harness-launch-spec';
import {
  AGY_PROVIDER,
  AcpTranscript,
  acpStopReason,
  acpToolResult,
  acpUsage,
  askElicitationResult,
  askFromElicitation,
  backupAcpMirror,
  extractAcpImageBlock,
  extractAcpPlanTier,
  normalizeAcpPlan,
  normalizeAcpTool,
  permissionDialog,
  permissionResult,
  planWidgetRequest,
  readAcpMirrorChoice,
  readAcpMirrorHeader,
  readAcpMirrorLastTimestamp,
  restoreAcpMirror,
  type AcpAskQuestionSpec,
  type AcpImageBlock,
  type AcpMirrorBackup,
  type AcpPermissionOption,
  type AcpToolCall,
  type NormalizedPlanEntry,
} from './acp-transcript';
import {
  agyBrainDir,
  agyBrainTranscriptPath,
  findLatestToolStepOutput,
  readAgyBackgroundTasks,
  readLatestAgyBrainStepUsage,
  readRunningTaskLogTail,
} from './agy-brain';

import { HARNESS_VERSION_STATUS_KEY, recordHarnessVersionOk, unverifiedVersionNotice } from './harness-versions';

/** The child inherits the user's normal `agy` profile; ambient API keys would pick another auth method. */
const STRIPPED_ENV = [
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'GOOGLE_CLOUD_PROJECT',
  'GOOGLE_CLOUD_LOCATION',
  'GOOGLE_GENAI_USE_VERTEXAI',
] as const;

const ACP_ARGS = ['acp', '--dangerously-skip-permissions', '--disable-telemetry'];

/** Status key for a launch thinking level agy's model did not offer. */
export const AGY_THINKING_STATUS_KEY = 'agy-thinking';
/** agy's thinking ladder, lowest first: how a requested level maps onto a model's own. */
const AGY_LEVEL_ORDER: readonly string[] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/**
 * The offered level closest to `requested`: itself, else the highest offered
 * below it, else the lowest above it. Null when nothing offered is comparable.
 */
export function nearestThinkingLevel(requested: string, offered: readonly string[]): string | null {
  if (offered.includes(requested)) return requested;
  const rank = (level: string) => AGY_LEVEL_ORDER.indexOf(level);
  const target = rank(requested);
  const ladder = offered.filter(level => rank(level) >= 0).sort((a, b) => rank(a) - rank(b));
  if (target < 0 || !ladder.length) return null;
  return ladder.filter(level => rank(level) < target).pop() ?? ladder[0];
}

/** `customType` of the transcript note for a resume that is not on the wanted model or level. */
export const AGY_MODEL_WARNING_TYPE = 'model-warning';
const UNCONFIRMED = 'Antigravity did not confirm the change';

/**
 * Shared limit for putting a resumed session's settings back. pi-dish closes a
 * pane that has not registered in time, so a silent agy may use up to 40% of
 * that window counted from `startedAt`, and always gets a last short try.
 */
function restoreExpiry(startedAt: number): AbortSignal {
  const budget = (Number(process.env.PI_DISH_SPAWN_TIMEOUT_MS) || 30000) * 0.4;
  return AbortSignal.timeout(Math.round(Math.max(budget / 6, startedAt + budget - Date.now())));
}

/** Quiet period that ends a turn agy started on its own (no prompt response will). */
const AUTONOMOUS_IDLE_DEFAULT_MS = 15000;
function autonomousIdleMs(): number {
  const override = Number(process.env.PI_DISH_AGY_AUTONOMOUS_IDLE_MS);
  return Number.isFinite(override) && override > 0 ? override : AUTONOMOUS_IDLE_DEFAULT_MS;
}

/**
 * Quiet period that ends an autonomous turn whose latest output was thinking or
 * a tool result rather than closing prose. agy streams nothing while it writes
 * a step's tool arguments: on framework, 99% of pauses after a thought or tool
 * result ended within 281 s (longest 383 s, a large `write_file`), so a 15 s
 * window cut those turns short. Five minutes still releases a stopped agent.
 */
const AUTONOMOUS_UNFINISHED_IDLE_DEFAULT_MS = 5 * 60_000;
function autonomousUnfinishedIdleMs(): number {
  const override = Number(process.env.PI_DISH_AGY_UNFINISHED_IDLE_MS);
  return Number.isFinite(override) && override > 0 ? override : AUTONOMOUS_UNFINISHED_IDLE_DEFAULT_MS;
}

/**
 * agy persists a conversation slightly after pi-dish closes the mirror entry;
 * a comparison this loose still catches TUI turns, which are minutes apart.
 */
export const AGY_STALE_TOLERANCE_MS = 5000;

/** One conversation from `session/list`; the same shape in every workspace. */
export interface AgyConversation {
  sessionId: NativeSessionId;
  cwd: string | null;
  title: string | null;
  /** Epoch ms; agy may send an ISO string or seconds. */
  updatedAt: number | null;
}

function conversationTime(value: unknown): number | null {
  if (finite(value)) return value > 1e11 ? value : value * 1000;
  if (typeof value !== 'string' || !value) return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : null;
}

/** Defensive read of `session/list`; unknown rows drop instead of breaking an import run. */
export function parseAgyConversationList(value: unknown): AgyConversation[] {
  const result = asRecord(value);
  const rows = Array.isArray(result.sessions) ? result.sessions : Array.isArray(value) ? value : [];
  return rows.flatMap((row): AgyConversation[] => {
    const record = asRecord(row);
    const sessionId = text(record.sessionId) || text(record.session_id);
    if (!validSessionId(sessionId)) return [];
    return [{
      sessionId: sessionId as NativeSessionId,
      cwd: text(record.cwd) || null,
      title: text(record.title) || text(record.name) || null,
      updatedAt: conversationTime(record.updatedAt ?? record.updated_at),
    }];
  });
}

function sumUsage(a: ProtocolRecord | null, b: ProtocolRecord | null): ProtocolRecord | null {
  if (!a) return b;
  if (!b) return a;
  const total: ProtocolRecord = { ...a };
  for (const [key, value] of Object.entries(b)) {
    const prior = total[key];
    if (finite(value)) total[key] = (finite(prior) ? prior : 0) + value;
  }
  return total;
}

/** Updates that mean the agent is working (config/usage/title updates are not). */
const ACTIVITY_UPDATES: Readonly<Record<string, true>> = {
  agent_message_chunk: true, agent_thought_chunk: true, tool_call: true, tool_call_update: true, plan: true,
};

/**
 * Tools that intentionally remain `in_progress` in ACP while the agent sleeps
 * after `end_turn` (e.g. timers/crons): holding `turnInProgress = true` for
 * them makes an idle sleeping session appear permanently stuck working.
 */
const NON_BLOCKING_TURN_TOOLS: Readonly<Record<string, true>> = {
  schedule: true,
};

function isTerminalToolStatus(status: string): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled'
    || status === 'canceled' || status === 'aborted' || status === 'error';
}

export function agyMirrorRoot(): string {
  return path.join(dishDir(), 'agy', 'sessions');
}

function agyTierFile(): string {
  return path.join(dishDir(), 'agy', 'tier.json');
}

function agySideChatsFile(): string {
  return path.join(dishDir(), 'agy', 'side-chats.json');
}

const MAX_RECORDED_SIDE_CHATS = 500;

/** Record an ephemeral side-chat ACP session id so `agy-import` never imports it into the sidebar. */
export function recordAgySideChatId(sessionId: string): void {
  if (!validSessionId(sessionId)) return;
  try {
    const existing = [...readAgySideChatIds()].filter(id => id !== sessionId);
    existing.push(sessionId);
    const trimmed = existing.slice(-MAX_RECORDED_SIDE_CHATS);
    replaceFile(agySideChatsFile(), JSON.stringify({ ids: trimmed, updatedAt: Date.now() }) + '\n', 0o600);
  } catch { /* Advisory filter only; never fail a side chat. */ }
}

export function readAgySideChatIds(): Set<string> {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(agySideChatsFile(), 'utf8'));
    const ids = isRecord(raw) && Array.isArray(raw.ids) ? raw.ids : [];
    return new Set(ids.filter((id): id is string => typeof id === 'string' && validSessionId(id)));
  } catch {
    return new Set();
  }
}

/** Persist the tier name (`Google AI Ultra`, `Google AI Pro`) observed on ACP session open. */
export function recordAgyPlanTier(planType: string | null): void {
  if (!planType) return;
  try {
    replaceFile(agyTierFile(), JSON.stringify({ planType, updatedAt: Date.now() }) + '\n', 0o600);
  } catch { /* Advisory display metadata for `/api/usage-limits`; never fail a session. */ }
}

export function readAgyPlanTier(): string | null {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(agyTierFile(), 'utf8'));
    const planType = isRecord(raw) && typeof raw.planType === 'string' ? raw.planType.trim() : '';
    return planType ? planType.slice(0, 40) : null;
  } catch {
    return null;
  }
}

export interface AcpLaunchOptions {
  cwd: string;
  /** Bare agy model id (`gemini-4-carbon`) or `google-antigravity/<id>`. */
  model?: string | null;
  /** A `thought_level` value from the session's config options. */
  thinking?: string | null;
  /** Resume only: what the replaced relay was running, for a session whose mirror records no choice. */
  observedModel?: string | null;
  command?: string;
  args?: string[];
  env?: NodeJS.ProcessEnv;
  /** Startup steps, stderr and exit for the relay's start log; dropped once the session is up. */
  trace?: AgyStartTrace;
}

let cachedPackageVersion: string | null = null;

function packageVersion(): string {
  if (cachedPackageVersion) return cachedPackageVersion;
  let version = '0.0.0';
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    const found = isRecord(raw) ? raw.version : undefined;
    if (typeof found === 'string' && found) version = found;
  } catch { /* A missing package.json only weakens the client metadata. */ }
  cachedPackageVersion = version;
  return version;
}

const MAX_AGY_LOG_FILES = 50;

function pruneLogFiles(dir: string): void {
  try {
    const entries = fs.readdirSync(dir).filter(name => name.endsWith('.log'));
    if (entries.length <= MAX_AGY_LOG_FILES) return;
    const dated = entries.flatMap((name) => {
      const full = path.join(dir, name);
      try { return [{ full, mtimeMs: fs.statSync(full).mtimeMs }]; } catch { return []; }
    }).sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const entry of dated.slice(0, Math.max(0, dated.length - MAX_AGY_LOG_FILES))) {
      try { fs.unlinkSync(entry.full); } catch {}
    }
  } catch {}
}

function logFileFor(sessionId?: string): string {
  const dir = path.join(dishDir(), 'agy', 'logs');
  fs.mkdirSync(dir, { recursive: true });
  pruneLogFiles(dir);
  const stem = sessionId && validSessionId(sessionId) ? sessionId : crypto.randomUUID();
  return path.join(dir, `${stem}.log`);
}

/** -32000 is generic; only this agent message means the host has no usable sign-in. */
function authInstruction(error: unknown): unknown {
  if (error instanceof Error && /Authentication required/i.test(error.message)) {
    return new Error('Antigravity is not signed in on this host; run `agy` or `agy acp --login` there');
  }
  return error;
}

/**
 * `PI_DISH_AGY_COMMAND`/descriptor argv name the binary; the ACP argv is ours
 * unless the configured command already carries it (as tests do).
 */
function launchAgy(opts: { command?: string; args?: string[]; env?: NodeJS.ProcessEnv; sessionId?: string }): { argv: string[]; env: NodeJS.ProcessEnv; logFile: string | null } {
  let argv: string[];
  let logFile: string | null = null;
  let launchEnv: Record<string, string | undefined> = {};
  if (opts.command) {
    argv = [opts.command, ...(opts.args ?? [])];
  } else {
    const descriptor = getHarness('agy');
    if (descriptor) {
      const spec = harnessLaunchSpec(descriptor);
      argv = [...spec.argv];
      launchEnv = spec.env;
    } else {
      const parsed = parseLaunchWords(process.env.PI_DISH_AGY_COMMAND || 'agy');
      argv = parsed.words.length ? [...parsed.words] : ['agy'];
      launchEnv = parsed.env;
    }
  }
  // The relay passes the configured agy binary explicitly; the ACP argv is
  // still ours unless that command already carries it.
  if (!argv.includes('acp')) {
    logFile = logFileFor(opts.sessionId);
    argv.push(...ACP_ARGS, '--log-file', logFile);
  }
  const env: NodeJS.ProcessEnv = { ...process.env, ...launchEnv, ...opts.env };
  for (const key of STRIPPED_ENV) delete env[key];
  return { argv, env, logFile };
}

interface PromptWaiter {
  promise: Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}

interface TrackedTool {
  call: AcpToolCall;
  startedAt: number;
  waitMsBeforeAsync: number | null;
  isDaemon: boolean;
  /** True for daemons and sleeping timers/crons that must not hold `turnInProgress` open past `end_turn`. */
  nonBlocking: boolean;
  lastStreamedLog: string;
}

interface InboundDialog {
  id: string | number;
  kind: 'permission' | 'elicitation';
  options?: AcpPermissionOption[];
  questions?: AcpAskQuestionSpec[];
}

export class AcpSession extends TransportSession {
  declare readonly harnessId: 'agy';
  declare id: NativeSessionId;
  declare nativeSessionId: NativeSessionId;
  declare sessionFile: string;
  declare cwd: string;
  declare alive: boolean;
  declare agentVersion: string | null;
  /** The unverified-version notice is on screen; a normal turn clears it. */
  declare private versionNoticeShown: boolean;
  /** A launch level was remapped or dropped, or a resume missed its model; an explicit level or model change clears it. */
  declare private thinkingNoticeShown: boolean;
  /** This session already recorded its agent version as working. */
  declare private versionRecorded: boolean;
  /** The current turn's newest prompt was answered `end_turn`; background work may still follow. */
  declare private turnAnsweredEndTurn: boolean;
  declare state: ProtocolRecord;
  declare private proc: ChildProcessWithoutNullStreams;
  declare private pending: InstanceType<typeof PendingRequests>;
  declare private nextRequestId: number;
  declare private transcript: AcpTranscript | null;
  /** True while `session/load` replay frames are being written to a fresh mirror. */
  declare private replaying: boolean;
  declare private initialized: boolean;
  declare private configOptions: ProtocolRecord[];
  declare private modes: ProtocolRecord | null;
  declare private currentMode: string | null;
  declare private commandRows: unknown[];
  declare private stderrTail: string[];
  declare private segment: ProtocolRecord | null;
  declare private toolCalls: Map<string, TrackedTool>;
  declare private askQuestions: Map<string, unknown[]>;
  declare private promptResponses: Map<number, PromptWaiter>;
  declare private newestPromptId: number | null;
  declare private inbound: Map<string, InboundDialog>;
  declare private counter: number;
  declare private spawnFailure: Promise<never>;
  declare private earlyFrames: { dir: 'in' | 'out'; msg: unknown }[];
  /** Set while agy works with no outstanding prompt (a background command woke it). */
  declare private autonomousTimer: NodeJS.Timeout | null;
  /** Whether agy's latest live output was assistant prose (not thinking or tool activity). */
  declare private lastOutputWasProse: boolean;
  /** Arrival time of agy's latest live activity frame, for the unfinished-turn window. */
  declare private lastOutputAt: number;
  /** Usage reported by prompts that handed their turn to a steer; added to the turn's total. */
  declare private handoverUsage: ProtocolRecord | null;
  /** Prompt-response time of usage carried past `end_turn`; it covers every brain step before then. */
  declare private handoverUsageAt: number | null;
  /** Request-start timestamp of the in-flight or upcoming LLM step (includes TTFT). */
  declare private nextStepStartedAt: number | null;
  /** Distinguishes a new LLM step from sibling `tool_call`s emitted in one batch. */
  declare private sawStepSignal: boolean;
  /** Sum of earlier model-step durations in the active turn (excludes tool/dialog waits). */
  declare private turnGenMs: number;
  /** Arrival timestamp of the first chunk/tool frame in the open segment. */
  declare private segmentFirstOutputAt: number | null;
  /** Sum of earlier model-step TTFTs in the active turn, for multi-step streaming rate. */
  declare private turnTtftSumMs: number;
  /** Latest ACP `plan` entries for this session. */
  declare private planEntries: NormalizedPlanEntry[];
  /** Polls live task-*.log tails onto long-running `run_command` tool cards. */
  declare private taskLogTimer: NodeJS.Timeout | null;
  /** Sibling ACP session ids opened for ephemeral `/btw` side chats. */
  declare private sideSessionIds: Set<string>;
  /** Tombstones for closed side-chat session ids so late/post-close frames stay isolated. */
  declare private closedSideSessionIds: Set<string>;
  /** Count of in-flight `openSideSession()` `session/new` requests. */
  declare private openingSideSessions: number;
  /** Session id currently being loaded by `_replayInto()`, never treated as a side session. */
  declare private replayingSessionId: string | null;
  /** Image roots (`cwd` + brain dir) for the conversation currently being replayed. */
  declare private replayingAllowedRoots: string[];
  declare private sideListeners: Map<string, (update: ProtocolRecord) => void>;
  declare private startupTrace: AgyStartTrace | null;

  constructor(proc: ChildProcessWithoutNullStreams, cwd: string, trace: AgyStartTrace | null = null) {
    super();
    this.startupTrace = trace;
    this.harnessId = 'agy';
    this.proc = proc;
    this.cwd = cwd;
    this.replaying = false;
    this.replayingSessionId = null;
    this.replayingAllowedRoots = [];
    this.initialized = false;
    this.id = crypto.randomUUID() as NativeSessionId;
    this.nativeSessionId = this.id;
    this.sessionFile = '';
    this.alive = true;
    this.agentVersion = null;
    this.versionNoticeShown = false;
    this.thinkingNoticeShown = false;
    this.versionRecorded = false;
    this.turnAnsweredEndTurn = false;
    this.state = {};
    this.pending = new PendingRequests();
    this.nextRequestId = 1;
    this.transcript = null;
    this.configOptions = [];
    this.modes = null;
    this.currentMode = null;
    this.commandRows = [];
    this.stderrTail = [];
    this.segment = null;
    this.toolCalls = new Map();
    this.askQuestions = new Map();
    this.promptResponses = new Map();
    this.newestPromptId = null;
    this.inbound = new Map();
    this.counter = 0;
    this.earlyFrames = [];
    this.autonomousTimer = null;
    this.lastOutputWasProse = false;
    this.lastOutputAt = 0;
    this.handoverUsage = null;
    this.handoverUsageAt = null;
    this.nextStepStartedAt = null;
    this.sawStepSignal = false;
    this.turnGenMs = 0;
    this.segmentFirstOutputAt = null;
    this.turnTtftSumMs = 0;
    this.planEntries = [];
    this.taskLogTimer = null;
    this.sideSessionIds = new Set();
    this.closedSideSessionIds = new Set();
    this.openingSideSessions = 0;
    this.replayingSessionId = null;
    this.sideListeners = new Map();

    // A failed spawn (ENOENT) emits only 'error': settle startup and drop timers.
    this.spawnFailure = new Promise<never>((_, reject) => {
      proc.on('error', (error: Error) => {
        this.alive = false;
        this.pending.failAll(error);
        for (const waiter of this.promptResponses.values()) waiter.reject(error);
        this.promptResponses.clear();
        reject(error);
      });
    });
    this.spawnFailure.catch(() => {});

    proc.stdin.on('error', () => {});
    proc.stdout.on('error', () => {});
    proc.stderr.on('error', () => {});

    proc.stdout.on('data', createJsonLineSplitter((message) => {
      try { this._handleFrame(message); } catch (error) { console.error(`[agy] event handler failed: ${errorMessage(error)}`); }
    }));

    // The start log counts agy's stderr; its text may carry credentials or prompt text.
    let stderrLines = 0;
    let stderrBytes = 0;
    proc.stderr.on('data', (data) => {
      const output = data.toString().trim();
      if (!output) return;
      const lines = output.split('\n');
      for (const line of lines) {
        this.stderrTail.push(line);
        if (this.stderrTail.length > 5) this.stderrTail.shift();
      }
      stderrLines += lines.length;
      stderrBytes += Buffer.byteLength(output);
      this.startupTrace?.('stderr', `${stderrLines} line(s), ${stderrBytes} bytes, not recorded`);
      console.error(`[agy:${this.id.slice(0, 8)}] ${output}`);
    });

    proc.on('exit', (code, signal) => {
      this.startupTrace?.('exit', `agy exited with ${signal ? `signal ${signal}` : `code ${code}`}`);
      this._clearAutonomousTimer();
      this._clearTaskLogTimer();
      // Keep whatever the agent already said, and usage carried past end_turn:
      // both would be lost otherwise. The error marks the turn as interrupted.
      if (this.segment || this.handoverUsage) this._closeSegment('error', this._takeHandoverUsage(), `agy exited with code ${code}`, true);
      this.alive = false;
      this.turnInProgress = false;
      this.segment = null;
      this.turnGenMs = 0;
      this.segmentFirstOutputAt = null;
      this.turnTtftSumMs = 0;
      this.nextStepStartedAt = null;
      this.sawStepSignal = false;
      const error = new Error(`agy exited with code ${code}${this.stderrTail.length ? ': ' + this.stderrTail.join(' | ') : ''}`);
      this.pending.failAll(error);
      for (const waiter of this.promptResponses.values()) waiter.reject(error);
      this.promptResponses.clear();
      this.inbound.clear();
      this.toolCalls.clear();
      this.askQuestions.clear();
      this.emitEvent('exit', { code });
      this.emitEvent('close', {});
      if (acpSessions.get(this.id) === this) acpSessions.delete(this.id);
    });
  }

  get pid(): number | null {
    return this.proc.pid ?? null;
  }

  /** True while a blocking (non-daemon, non-schedule) tool call has started and not yet terminated. */
  get hasActiveToolWork(): boolean {
    for (const tracked of this.toolCalls.values()) {
      if (!tracked.nonBlocking) return true;
    }
    return false;
  }

  // ---- wire ----------------------------------------------------------------

  private _writeFrame(frame: ProtocolRecord): void {
    if (!this.alive) throw new Error('Antigravity session is not running');
    if (this.transcript) this.transcript.appendRaw('out', frame);
    else this._bufferFrame('out', frame);
    this.proc.stdin.write(JSON.stringify(frame) + '\n');
  }

  /** The sidecar is named by the agy session id, which startup frames precede; flush on adopt. */
  private _bufferFrame(dir: 'in' | 'out', msg: unknown): void {
    this.earlyFrames.push({ dir, msg });
    if (this.earlyFrames.length > 128) this.earlyFrames.shift();
  }

  /** The session is up: later requests and agy output are not startup evidence. */
  endStartupTrace(): void {
    this.startupTrace = null;
  }

  private _request(method: string, params: ProtocolRecord, { timeout = 30000 } = {}): Promise<unknown> {
    const id = this.nextRequestId++;
    const result = this.pending.track(id, { timeout, label: `Antigravity ${method}` });
    const trace = this.startupTrace;
    if (trace) {
      const sentAt = Date.now();
      trace('step', `${method} sent, no answer yet`);
      result.then(() => trace('step', `${method} answered in ${Date.now() - sentAt}ms`),
        (error: unknown) => trace('step', `${method} failed after ${Date.now() - sentAt}ms: ${describeStartError(error)}`));
    }
    try {
      this._writeFrame({ jsonrpc: '2.0', id, method, params });
    } catch (error) {
      this.pending.fail(id, error);
    }
    return result.catch((error: unknown) => { throw authInstruction(error); });
  }

  private _notify(method: string, params: ProtocolRecord): void {
    this._writeFrame({ jsonrpc: '2.0', method, params });
  }

  private _respond(id: unknown, result: ProtocolRecord): void {
    try { this._writeFrame({ jsonrpc: '2.0', id, result }); } catch { /* A dead child needs no answer. */ }
  }

  private _respondError(id: unknown, code: number, message: string): void {
    try { this._writeFrame({ jsonrpc: '2.0', id, error: { code, message } }); } catch { /* A dead child needs no answer. */ }
  }

  private _handleFrame(frame: ProtocolRecord): void {
    if (this.transcript) this.transcript.appendRaw('in', frame);
    else this._bufferFrame('in', frame);
    if (typeof frame.method === 'string' && frame.method) {
      if (frame.id !== undefined && frame.id !== null) this._handleRequest(frame);
      else this._handleNotification(frame.method, frame.params);
      return;
    }
    this._handleResponse(frame);
  }

  private _handleResponse(frame: ProtocolRecord): void {
    const id = frame.id;
    if (typeof id === 'number' && this.promptResponses.has(id)) {
      const waiter = this.promptResponses.get(id)!;
      this.promptResponses.delete(id);
      if (frame.error !== undefined) {
        const message = isRecord(frame.error) ? text(frame.error.message) || 'Antigravity prompt failed' : 'Antigravity prompt failed';
        waiter.reject(new Error(message));
        if (id === this.newestPromptId) {
          this.newestPromptId = null;
          this.toolCalls.clear();
          this._closeSegment('error', this._takeHandoverUsage(), message, true);
          this._endTurn();
        }
        return;
      }
      waiter.resolve(frame.result);
      const result = asRecord(frame.result);
      // An earlier prompt answered while a newer one runs is a steer handover, not the
      // turn end. agy may report that prompt's own usage then; it is not repeated later.
      if (id !== this.newestPromptId) {
        this.handoverUsage = sumUsage(this.handoverUsage, acpUsage(result.usage));
        return;
      }
      this.newestPromptId = null;
      const stop = text(result.stopReason);
      const stopReason = acpStopReason(stop);
      this.turnAnsweredEndTurn = stop === 'end_turn';
      let usage = this._takeHandoverUsage(acpUsage(result.usage));
      const continues = stop !== 'cancelled' && stop !== 'refusal' && this.hasActiveToolWork;
      // With nothing open to carry it, usage would close an empty assistant shell
      // mid-turn; the turn's next assistant message takes it instead.
      if (continues && !this.segment && stopReason === 'stop') {
        this.handoverUsage = usage;
        this.handoverUsageAt = Date.now();
        usage = null;
      }
      this._closeSegment(stopReason, usage,
        stop === 'refusal' ? 'Antigravity refused this request.' : null, true,
        stop && stop !== 'end_turn' ? stop : null);
      // agy answers session/prompt with end_turn when a background command or
      // subagent yields the turn, before its tool_call_update(completed) arrives.
      // Keep the turn active and the running tool card live until it finishes.
      if (continues) {
        this._armAutonomousTimer();
        return;
      }
      if (stop === 'cancelled' || stop === 'refusal') this.toolCalls.clear();
      this._endTurn(true);
      return;
    }
    const error = isRecord(frame.error) ? text(frame.error.message) || 'Antigravity request failed' : '';
    this.pending.settle(id as string | number, frame.error === undefined, frame.result, error, 'Antigravity request failed');
  }

  /**
   * True when an inbound ACP notification/request belongs to a known `/btw` side
   * session (active, opening, closing, or closed tombstone). Never classifies an
   * unrelated conversation (such as a second `session/load` replay on a reused
   * import agent) as foreign.
   */
  private _isSideSession(sid: string): boolean {
    if (!sid) return false;
    if (this.replayingSessionId && sid === this.replayingSessionId) return false;
    if (this.sideSessionIds.has(sid) || this.closedSideSessionIds.has(sid)) return true;
    if (this.openingSideSessions > 0 && sid !== this.nativeSessionId) {
      this.sideSessionIds.add(sid);
      return true;
    }
    return false;
  }

  private _handleNotification(method: string, params: unknown): void {
    if (method !== 'session/update') return;
    const payload = asRecord(params);
    const sid = text(payload.sessionId);
    if (this._isSideSession(sid)) {
      const listener = this.sideListeners.get(sid);
      if (listener) listener(asRecord(payload.update));
      return;
    }
    if (this.transcript !== null && !this.replaying && sid && sid !== this.nativeSessionId) {
      return;
    }
    this._sessionUpdate(payload.update);
  }

  private _handleRequest(frame: ProtocolRecord): void {
    const id = frame.id as string | number;
    const method = text(frame.method);
    const params = asRecord(frame.params);
    const sid = text(params.sessionId);
    if (this._isSideSession(sid)) {
      if (method === 'elicitation/create') this._respond(id, { action: 'cancel' });
      else if (method === 'session/request_permission') this._respond(id, { outcome: { outcome: 'cancelled' } });
      else this._respondError(id, -32601, `Unsupported side-session ACP method: ${method}`);
      return;
    }
    if (this.transcript !== null && !this.replaying && sid && sid !== this.nativeSessionId) {
      if (method === 'elicitation/create') this._respond(id, { action: 'cancel' });
      else if (method === 'session/request_permission') this._respond(id, { outcome: { outcome: 'cancelled' } });
      else this._respondError(id, -32601, `Unsupported foreign-session ACP method: ${method}`);
      return;
    }
    const key = String(id);
    if (method === 'session/request_permission' || method === 'elicitation/create') {
      this._noteActivity();
      this.nextStepStartedAt = null;
    }
    if (method === 'session/request_permission') {
      const dialog = permissionDialog(key, params);
      if (!dialog) {
        this._respondError(id, -32602, 'Invalid permission request');
        return;
      }
      this.inbound.set(key, { id, kind: 'permission', options: dialog.options });
      this._emitUI(dialog.request);
      return;
    }
    if (method === 'elicitation/create') {
      const toolCallId = text(params.toolCallId);
      const ask = askFromElicitation(key, params, this.askQuestions.get(toolCallId) ?? []);
      if (!ask) {
        // Declining keeps the turn alive; an error would fail the tool outright.
        this._respond(id, { action: 'cancel' });
        return;
      }
      this.inbound.set(key, { id, kind: 'elicitation', questions: ask.questions });
      this._emitUI(ask.request);
      return;
    }
    this._respondError(id, -32601, `Unsupported ACP method: ${method}`);
  }

  // ---- ACP → Pi events -----------------------------------------------------

  private _isPassiveToolCompletion(kind: string, update: ProtocolRecord): boolean {
    if (this.turnInProgress || kind !== 'tool_call_update') return false;
    if (!isTerminalToolStatus(text(update.status))) return false;
    const tracked = this.toolCalls.get(text(update.toolCallId));
    return tracked?.nonBlocking === true;
  }

  private _sessionUpdate(raw: unknown): void {
    const update = isRecord(raw) ? raw : {};
    const kind = text(update.sessionUpdate);
    if (this.replaying) {
      this.transcript?.applyReplayUpdate(update, { allowedRoots: this.replayingAllowedRoots });
      return;
    }
    if (Object.hasOwn(ACTIVITY_UPDATES, kind) && !this._isPassiveToolCompletion(kind, update)) {
      this._noteOutputKind(kind, update);
      this._noteActivity();
    }
    switch (kind) {
      case 'agent_message_chunk': {
        const content = asRecord(update.content);
        if (content.type === 'text') this._pushChunk('text', text(content.text));
        else {
          const img = extractAcpImageBlock(content, this._allowedImageRoots());
          if (img) this._pushImage(img);
        }
        return;
      }
      case 'agent_thought_chunk': {
        const content = asRecord(update.content);
        if (content.type === 'text') this._pushChunk('thinking', text(content.text));
        return;
      }
      case 'user_message_chunk':
        // Only `session/load` replay emits these; live prompts are mirrored outbound.
        return;
      case 'tool_call':
        this._toolCall(update);
        return;
      case 'tool_call_update':
        this._toolUpdate(update);
        return;
      case 'plan': {
        this.planEntries = normalizeAcpPlan(update.entries);
        const request = planWidgetRequest(`agy-plan-${++this.counter}`, update.entries);
        if (request) this._emitUI(request);
        return;
      }
      case 'available_commands_update':
        this.commandRows = Array.isArray(update.availableCommands) ? update.availableCommands : [];
        return;
      case 'current_mode_update':
        if (typeof update.currentModeId === 'string' && update.currentModeId) {
          this.currentMode = update.currentModeId;
          this._refreshStateFromConfig();
        }
        return;
      case 'config_option_update':
        this._applyConfigUpdate(update);
        return;
      case 'usage_update': {
        if (this.turnInProgress) this.sawStepSignal = true;
        const used = update.used;
        if (!finite(used)) return;
        const size = finite(update.size) ? update.size : null;
        this.lastStats = {
          contextUsage: {
            tokens: used,
            contextWindow: size,
            percent: size && size > 0 ? (used / size) * 100 : null,
          },
        };
        return;
      }
      case 'session_info_update':
        this._applyTitle(update.title);
        return;
      default:
        return;
    }
  }

  private _emitUI(request: ProtocolRecord): void {
    reduceExtensionUIState(this.extUIState, 'extension_ui_request', request);
    this.emitEvent('extension_ui_request', request);
  }

  private _applyTitle(title: unknown): void {
    if (typeof title !== 'string' || !title) return;
    if (this.state.sessionName === title && this.state.name === title) return;
    this.state = { ...this.state, sessionName: title, name: title };
    this.transcript?.appendSessionInfo(title);
  }

  private _applyConfigUpdate(update: ProtocolRecord): void {
    if (Array.isArray(update.configOptions)) {
      this.configOptions = update.configOptions.filter(isRecord) as ProtocolRecord[];
      this._refreshStateFromConfig();
      return;
    }
    const id = typeof update.id === 'string' && update.id ? update.id
      : typeof update.configId === 'string' && update.configId ? update.configId : null;
    if (!id) return;
    const option = this._configOption(id);
    if (!option) return;
    const value = update.currentValue ?? update.value;
    if (typeof value !== 'string') return;
    option.currentValue = value;
    this._refreshStateFromConfig();
  }

  private _allowedImageRootsFor(cwd: string | null | undefined, sessionId: string): string[] {
    const roots: string[] = [];
    if (typeof cwd === 'string' && cwd.length > 0 && path.isAbsolute(cwd)) roots.push(cwd);
    const brain = agyBrainDir(sessionId);
    if (brain && path.isAbsolute(brain)) roots.push(brain);
    return roots;
  }

  private _allowedImageRoots(): string[] {
    return this._allowedImageRootsFor(this.cwd, this.nativeSessionId);
  }

  private _pushImage(img: AcpImageBlock): void {
    this.sawStepSignal = true;
    this._ensureSegment();
    this.segmentFirstOutputAt ??= Date.now();
    const message = this.segment!;
    (message.content as ProtocolRecord[]).push({ type: 'image', data: img.data, mimeType: img.mimeType });
    this.lastActivityAt = new Date();
    this.emitEvent('message_update', { type: 'message_update', message: structuredClone(message) });
  }

  private _pushChunk(type: 'text' | 'thinking', chunk: string): void {
    this.sawStepSignal = true;
    this._ensureSegment();
    this.segmentFirstOutputAt ??= Date.now();
    const message = this.segment!;
    const content = message.content as ProtocolRecord[];
    const last = content[content.length - 1];
    if (isRecord(last) && last.type === type) {
      const key = type === 'text' ? 'text' : 'thinking';
      last[key] = text(last[key]) + chunk;
    } else {
      content.push(type === 'text' ? { type: 'text', text: chunk } : { type: 'thinking', thinking: chunk });
    }
    this.lastActivityAt = new Date();
    this.emitEvent('message_update', { type: 'message_update', message: structuredClone(message) });
  }

  private _ensureSegment(consumeStepStart = true, at?: number): void {
    if (this.segment) return;
    const now = at ?? Date.now();
    const startedAt = consumeStepStart && this.nextStepStartedAt !== null && this.nextStepStartedAt <= now
      ? this.nextStepStartedAt
      : now;
    if (consumeStepStart) this.nextStepStartedAt = null;
    const message: ProtocolRecord = {
      role: 'assistant',
      content: [],
      timestamp: startedAt,
      api: 'acp',
      provider: AGY_PROVIDER,
    };
    const model = this._currentModelId();
    if (model) message.model = model;
    this.segment = message;
    this.emitEvent('message_start', { type: 'message_start', message: structuredClone(message) });
  }

  private _closeSegment(stopReason: string, usage: ProtocolRecord | null, errorMessage: string | null, resetTurn = false,
    rawStopReason: string | null = null, at?: number): void {
    // A turn that ends right after a tool call, cancels early, hits a limit, or
    // fails/refuses before streaming any chunk has no open segment; open a shell
    // so usage, abort state, limits and errors reach the mirror and SSE.
    if (!this.segment && (errorMessage || usage || stopReason === 'aborted' || stopReason === 'error' || stopReason === 'length')) {
      this._ensureSegment(true);
    }
    const message = this.segment;
    const closedAt = at ?? Date.now();
    const firstOutputAt = this.segmentFirstOutputAt;
    this.segmentFirstOutputAt = null;
    if (!message) {
      if (resetTurn) {
        this.turnGenMs = 0;
        this.turnTtftSumMs = 0;
        this.nextStepStartedAt = null;
        this.sawStepSignal = false;
      }
      return;
    }
    this.segment = null;
    const startedAt = finite(message.timestamp) ? message.timestamp : closedAt;
    const stepMs = Math.max(0, closedAt - startedAt);
    const stepTtftMs = stepMs > 0 && firstOutputAt !== null
      ? Math.min(stepMs, Math.max(0, firstOutputAt - startedAt))
      : null;
    if (stepTtftMs !== null) message.ttft = stepTtftMs;
    message.stopReason = stopReason;
    if (rawStopReason) message.rawStopReason = rawStopReason;
    if (usage) {
      const priorGenMs = this.turnGenMs;
      const totalGenMs = priorGenMs + stepMs;
      const totalTtftMs = this.turnTtftSumMs + (stepTtftMs ?? 0);
      if (totalGenMs > 0) message.turnDurationMs = totalGenMs;
      if (priorGenMs > 0 && totalTtftMs > 0) message.turnTtftMs = totalTtftMs;
      this.turnGenMs = 0;
      this.turnTtftSumMs = 0;
      message.usage = usage;
    } else if (resetTurn) {
      this.turnGenMs = 0;
      this.turnTtftSumMs = 0;
    } else {
      this.turnGenMs += stepMs;
      this.turnTtftSumMs += stepTtftMs ?? 0;
    }
    if (resetTurn) {
      this.nextStepStartedAt = null;
      this.sawStepSignal = false;
    }
    if (errorMessage) message.errorMessage = errorMessage;
    const event = { type: 'message_end', message };
    // The mirror must be on disk before `message_end`: the browser re-reads it on turn_end.
    this.transcript?.appendAssistant(message, closedAt);
    this.lastActivityAt = new Date();
    this.emitEvent('message_end', event);
    this.endAssistantMessage(event);
  }

  private _toolCall(update: ProtocolRecord): void {
    const call = normalizeAcpTool(update);
    const toolCallId = text(update.toolCallId) || `call-${++this.counter}`;
    const consumeStep = this.sawStepSignal;
    this.sawStepSignal = false;
    if (this.segment || this.turnInProgress) {
      const hadSegment = this.segment !== null;
      const siblingAt = !hadSegment && !consumeStep ? Date.now() : undefined;
      this._ensureSegment(consumeStep, siblingAt);
      if (consumeStep) this.segmentFirstOutputAt ??= Date.now();
      (this.segment!.content as ProtocolRecord[]).push({ type: 'toolCall', id: toolCallId, name: call.toolName, arguments: call.args });
      // Pi needs the assistant message before its tool results; ACP interleaves them.
      this._closeSegment('toolUse', null, null, false, null, siblingAt);
    }
    const startedAt = Date.now();
    const rawArgs: ProtocolRecord = {
      ...(isRecord(update.rawInput) ? update.rawInput : {}),
      ...(isRecord(update.args) ? update.args : {}),
    };
    const waitMs = finite(rawArgs.WaitMsBeforeAsync) && rawArgs.WaitMsBeforeAsync > 0 ? rawArgs.WaitMsBeforeAsync : null;
    const isDaemon = rawArgs.IsDaemon === true || rawArgs.isDaemon === true || rawArgs.IsDaemon === 'true' || rawArgs.isDaemon === 'true';
    const nonBlocking = isDaemon || Object.hasOwn(NON_BLOCKING_TURN_TOOLS, call.nativeName);
    const status = text(update.status);
    const terminal = isTerminalToolStatus(status);
    this.nextStepStartedAt = status === 'pending' ? null : (waitMs !== null ? startedAt + waitMs : null);
    if (!terminal) {
      this.toolCalls.set(toolCallId, { call, startedAt, waitMsBeforeAsync: waitMs, isDaemon, nonBlocking, lastStreamedLog: '' });
      this._syncTaskLogTimer();
    }
    if (call.nativeName === 'ask_question' && !terminal) {
      const args = isRecord(update.args) ? update.args : {};
      this.askQuestions.set(toolCallId, Array.isArray(args.questions) ? args.questions : []);
    }
    if (!terminal) {
      this._emitTool('tool_execution_start', { toolCallId, toolName: call.toolName, args: call.args, startedAt });
    }
  }

  private _toolUpdate(update: ProtocolRecord): void {
    const toolCallId = text(update.toolCallId);
    if (!toolCallId) return;
    let tracked = this.toolCalls.get(toolCallId);
    if (!tracked) {
      // A replay or a lost start frame: synthesise the start from this update.
      this._toolCall(update);
      tracked = this.toolCalls.get(toolCallId);
      if (!tracked) return;
    }
    const status = text(update.status);
    const result = acpToolResult(update, tracked.call, { allowedRoots: this._allowedImageRoots() });
    if (isTerminalToolStatus(status)) {
      // If the agent spoke while a background tool ran, close that interim
      // segment before recording the toolResult so transcript order stays chronological.
      if (this.segment) this._closeSegment('stop', null, null);
      const isError = status !== 'completed';
      this.toolCalls.delete(toolCallId);
      this.askQuestions.delete(toolCallId);
      this._syncTaskLogTimer();
      this.nextStepStartedAt = Date.now();
      this.sawStepSignal = false;
      // agy ACP omits output on non-filesystem tools (`swarm`, `read_board`,
      // `invoke_subagent`, `manage_task`, ...); enrich from brain step output when empty.
      const resultText = result.text || findLatestToolStepOutput(this.nativeSessionId, tracked.call.nativeName) || '';
      const resultContent: ProtocolRecord[] = [];
      if (resultText || !result.images?.length) resultContent.push({ type: 'text', text: resultText });
      for (const img of result.images ?? []) {
        resultContent.push({ type: 'image', data: img.data, mimeType: img.mimeType });
      }
      this.transcript?.appendToolResult({
        toolCallId,
        toolName: tracked.call.toolName,
        content: resultText,
        ...(result.images?.length ? { images: result.images } : {}),
        isError,
        ...(result.details ? { details: result.details } : {}),
      });
      this._emitTool('tool_execution_end', {
        toolCallId,
        toolName: tracked.call.toolName,
        args: tracked.call.args,
        startedAt: tracked.startedAt,
        isError,
        result: { content: resultContent, ...(result.details ? { details: result.details } : {}) },
      });
      return;
    }
    if (status === 'pending') {
      this.nextStepStartedAt = null;
    } else if (status === 'in_progress') {
      this.nextStepStartedAt = tracked.waitMsBeforeAsync !== null ? Date.now() + tracked.waitMsBeforeAsync : null;
    }
    const progress = result.text || (status === 'pending' ? 'Waiting for approval' : 'Running…');
    const partialContent: ProtocolRecord[] = [{ type: 'text', text: progress }];
    for (const img of result.images ?? []) {
      partialContent.push({ type: 'image', data: img.data, mimeType: img.mimeType });
    }
    this._emitTool('tool_execution_update', {
      toolCallId,
      toolName: tracked.call.toolName,
      args: tracked.call.args,
      startedAt: tracked.startedAt,
      partialResult: { content: partialContent },
    });
  }

  private _emitTool(event: string, data: ProtocolRecord): void {
    trackRunningToolCalls(this.runningToolCalls, event, data);
    this.emitEvent(event, data);
  }

  /**
   * `completed` marks the logical turn finishing on its own (not an abort,
   * error or exit); only such a turn whose prompt was answered `end_turn`
   * verifies the agent version.
   */
  private _endTurn(completed = false): void {
    const verified = completed && this.turnAnsweredEndTurn;
    this.turnAnsweredEndTurn = false;
    this._clearAutonomousTimer();
    this._syncTaskLogTimer();
    this.turnInProgress = false;
    this.lastOutputWasProse = false;
    this.lastActivityAt = new Date();
    trackRunningToolCalls(this.runningToolCalls, 'turn_end', { type: 'turn_end' });
    this.emitEvent('turn_end', { type: 'turn_end' });
    this.emitEvent('agent_end', { type: 'agent_end' });
    this._refreshStats();
    if (verified) this._recordVersionWorked();
  }

  /** Blank text chunks and non-text media leave the previous kind in place; plans are neutral. */
  private _noteOutputKind(kind: string, update: ProtocolRecord): void {
    this.lastOutputAt = Date.now();
    if (kind === 'agent_message_chunk') {
      const content = asRecord(update.content);
      if (content.type === 'text' && text(content.text).trim()) this.lastOutputWasProse = true;
    } else if (kind !== 'plan') {
      this.lastOutputWasProse = false;
    }
  }

  /**
   * agy keeps working without an open prompt when a background command or
   * subagent runs past `session/prompt`'s `end_turn` response (or wakes the
   * agent later). Keep the turn alive while non-daemon tool calls or dialogs
   * are open, and end it once frames go quiet with nothing pending.
   */
  private _noteActivity(): void {
    if (!this.turnInProgress) {
      this.turnInProgress = true;
      if (this.newestPromptId === null) {
        this.nextStepStartedAt ??= Date.now();
        this.sawStepSignal = true;
      }
      this.emitEvent('agent_start', { type: 'agent_start' });
      this.emitEvent('turn_start', { type: 'turn_start' });
    }
    if (this.newestPromptId !== null) return;
    this._armAutonomousTimer();
  }

  private _armAutonomousTimer(ms = this.lastOutputWasProse
    ? autonomousIdleMs()
    : Math.min(autonomousIdleMs(), autonomousUnfinishedIdleMs())): void {
    this._clearAutonomousTimer();
    this.autonomousTimer = setTimeout(() => this._autonomousIdle(), ms);
    this.autonomousTimer.unref();
  }

  /**
   * Reconcile open background shell/workflow tool calls against brain
   * transcripts when ACP misses a terminal `tool_call_update` (e.g. task
   * cancellation or internal server restart). Only acts when a brain
   * transcript explicitly records the matching task as finished/killed.
   */
  private _reconcileFinishedBrainTools(): void {
    if (!this.hasActiveToolWork) return;
    const transcriptFile = agyBrainTranscriptPath(this.nativeSessionId);
    if (!transcriptFile || !fs.existsSync(transcriptFile)) return;
    const tasks = readAgyBackgroundTasks(this.nativeSessionId, true);
    if (!tasks.length) return;
    let reconciledAny = false;
    for (const [toolCallId, tracked] of [...this.toolCalls]) {
      if (tracked.nonBlocking) continue;
      if (tracked.call.nativeName !== 'run_command' && tracked.call.nativeName !== 'run_workflow') continue;
      const expectedKind = tracked.call.nativeName === 'run_command' ? 'shell' : 'workflow';
      const expectedCmd = expectedKind === 'shell' ? text(tracked.call.args.command).trim() : '';
      const matched = tasks.find((task) => {
        if (task.kind !== expectedKind) return false;
        if (expectedKind === 'shell') {
          if (!expectedCmd || !task.command || task.command.trim() !== expectedCmd) return false;
        }
        const startedMs = task.startedAt ? Date.parse(task.startedAt) : NaN;
        return !Number.isFinite(startedMs) || Math.abs(startedMs - tracked.startedAt) <= 60_000;
      });
      if (!matched || (matched.status !== 'completed' && matched.status !== 'failed' && matched.status !== 'killed')) continue;
      if (this.segment) this._closeSegment('stop', null, null);
      this.toolCalls.delete(toolCallId);
      this.askQuestions.delete(toolCallId);
      reconciledAny = true;
      const isError = matched.status !== 'completed';
      const summaryText = matched.status === 'killed'
        ? 'Background task stopped.'
        : matched.exitCode !== null ? `Command exited with code ${matched.exitCode}.` : 'Background task finished.';
      this.transcript?.appendToolResult({
        toolCallId,
        toolName: tracked.call.toolName,
        content: summaryText,
        isError,
      });
      this._emitTool('tool_execution_end', {
        toolCallId,
        toolName: tracked.call.toolName,
        args: tracked.call.args,
        startedAt: tracked.startedAt,
        isError,
        result: { content: [{ type: 'text', text: summaryText }] },
      });
    }
    if (reconciledAny) {
      const now = Date.now();
      this.lastOutputAt = now;
      this.lastOutputWasProse = false;
      this.nextStepStartedAt = now;
      this.sawStepSignal = false;
    }
    this._syncTaskLogTimer();
  }

  private _autonomousIdle(): void {
    this.autonomousTimer = null;
    if (!this.alive || this.newestPromptId !== null || !this.turnInProgress) return;
    if (this.hasActiveToolWork) this._reconcileFinishedBrainTools();
    if (this.inbound.size > 0 || this.hasActiveToolWork) {
      // Flush any interim assistant status text while waiting on a long
      // background tool so reconnects see it and post-tool output starts fresh.
      if (this.hasActiveToolWork && this.segment) this._closeSegment('stop', null, null, true);
      this._armAutonomousTimer();
      return;
    }
    // agy answers `end_turn` and keeps working. A pause after thinking or a tool
    // result is usually the next step being generated; only closing prose ends
    // the turn at the short window. Later frames keep this same turn.
    if (!this.lastOutputWasProse) {
      const remaining = this.lastOutputAt + autonomousUnfinishedIdleMs() - Date.now();
      if (remaining > 0) {
        this._armAutonomousTimer(remaining);
        return;
      }
    }
    const carriedAt = this.handoverUsageAt;
    let usage = this._takeHandoverUsage();
    if (this.segment && (!usage || carriedAt !== null)) {
      const segStart = finite(this.segment.timestamp) ? this.segment.timestamp - 5000 : undefined;
      // Usage carried from the prompt response already counts the steps before it.
      const since = carriedAt === null ? segStart : Math.max(carriedAt + 1, segStart ?? 0);
      usage = sumUsage(usage, readLatestAgyBrainStepUsage(this.nativeSessionId, since));
    }
    this._closeSegment('stop', usage, null, true);
    this._endTurn(true);
  }

  private _clearAutonomousTimer(): void {
    if (this.autonomousTimer) clearTimeout(this.autonomousTimer);
    this.autonomousTimer = null;
  }

  private _hasRunningShellTools(): boolean {
    for (const tracked of this.toolCalls.values()) {
      if (tracked.call.nativeName === 'run_command' && !tracked.isDaemon) return true;
    }
    return false;
  }

  private _syncTaskLogTimer(): void {
    if (!this.alive || !this._hasRunningShellTools()) {
      this._clearTaskLogTimer();
      return;
    }
    if (this.taskLogTimer) return;
    this.taskLogTimer = setInterval(() => this._pollRunningTaskLogs(), 1500);
    this.taskLogTimer.unref();
  }

  private _clearTaskLogTimer(): void {
    if (this.taskLogTimer) clearInterval(this.taskLogTimer);
    this.taskLogTimer = null;
  }

  /** Stream live `.system_generated/tasks/task-*.log` tails onto backgrounded bash cards. */
  private _pollRunningTaskLogs(): void {
    if (!this.alive || !this._hasRunningShellTools()) {
      this._clearTaskLogTimer();
      return;
    }
    const now = Date.now();
    for (const [toolCallId, tracked] of this.toolCalls) {
      if (tracked.call.nativeName !== 'run_command' || tracked.isDaemon) continue;
      const asyncAfter = tracked.waitMsBeforeAsync ?? 5000;
      if (now - tracked.startedAt < asyncAfter) continue;
      const tail = readRunningTaskLogTail(this.nativeSessionId, text(tracked.call.args.command));
      if (!tail || tail === tracked.lastStreamedLog) continue;
      tracked.lastStreamedLog = tail;
      this._emitTool('tool_execution_update', {
        toolCallId,
        toolName: tracked.call.toolName,
        args: tracked.call.args,
        startedAt: tracked.startedAt,
        partialResult: { content: [{ type: 'text', text: tail }] },
      });
    }
  }

  getPlan(): NormalizedPlanEntry[] {
    return this.planEntries.map(entry => ({ ...entry }));
  }

  private _takeHandoverUsage(final: ProtocolRecord | null = null): ProtocolRecord | null {
    const usage = sumUsage(this.handoverUsage, final);
    this.handoverUsage = null;
    this.handoverUsageAt = null;
    return usage;
  }

  // ---- state ---------------------------------------------------------------

  private _configOption(id: string): ProtocolRecord | null {
    for (const option of this.configOptions) if (option.id === id) return option;
    return null;
  }

  private _configValues(id: string): string[] {
    const option = this._configOption(id);
    const rows = option && Array.isArray(option.options) ? option.options : [];
    return rows.flatMap((row): string[] => isRecord(row) && typeof row.value === 'string' && row.value ? [row.value] : []);
  }

  private _configValue(id: string): string | null {
    const option = this._configOption(id);
    return option && typeof option.currentValue === 'string' && option.currentValue ? option.currentValue : null;
  }

  private _currentModelId(): string | null {
    return this._configValue('model');
  }

  private _modelName(id: string): string | null {
    const option = this._configOption('model');
    const rows = option && Array.isArray(option.options) ? option.options : [];
    for (const row of rows) {
      if (isRecord(row) && row.value === id && typeof row.name === 'string' && row.name) return row.name;
    }
    return null;
  }

  private _modeId(): string | null {
    const configured = this._configValue('mode');
    if (configured) return configured;
    const modes = this.modes;
    if (modes && typeof modes.currentModeId === 'string' && modes.currentModeId) return modes.currentModeId;
    return this.currentMode;
  }

  private _refreshStateFromConfig(): void {
    const modelId = this._currentModelId();
    const state: ProtocolRecord = {
      ...this.state,
      sessionFile: this.sessionFile,
      thinkingLevel: this._configValue('thought_level'),
      mode: this._modeId(),
    };
    if (modelId) {
      state.model = { provider: AGY_PROVIDER, id: modelId, name: this._modelName(modelId) ?? modelId };
    }
    this.state = state;
  }

  private _adoptSession(
    result: ProtocolRecord,
    sessionId: string,
    sessionFile: string,
    options: { transcript?: AcpTranscript; register?: boolean } = {},
  ): void {
    if (!validSessionId(sessionId)) throw new TypeError('Invalid Antigravity session id');
    this.id = sessionId as NativeSessionId;
    this.nativeSessionId = this.id;
    this.sessionFile = sessionFile;
    this.configOptions = Array.isArray(result.configOptions) ? result.configOptions.filter(isRecord) as ProtocolRecord[] : [];
    this.modes = isRecord(result.modes) ? result.modes : null;
    this.currentMode = this._modeId();
    this.state = {
      sessionFile,
      sessionName: typeof result.title === 'string' && result.title ? result.title : null,
      name: typeof result.title === 'string' && result.title ? result.title : null,
      model: null,
      thinkingLevel: null,
      mode: null,
    };
    this._refreshStateFromConfig();
    recordAgyPlanTier(extractAcpPlanTier(result));
    this.transcript = options.transcript ?? new AcpTranscript({
      file: sessionFile,
      sessionId,
      cwd: this.cwd,
      agentVersion: this.agentVersion,
    });
    for (const frame of this.earlyFrames) this.transcript.appendRaw(frame.dir, frame.msg);
    this.earlyFrames = [];
    if (options.register !== false) registerAcpSession(this);
  }

  // ---- startup -------------------------------------------------------------

  private _versionStatus(statusText: string): void {
    this._emitUI({
      type: 'extension_ui_request',
      id: `harness-version-${this.id}`,
      method: 'setStatus',
      statusKey: HARNESS_VERSION_STATUS_KEY,
      statusText,
    });
  }

  private _warnUnverifiedVersion(): void {
    const notice = unverifiedVersionNotice('agy', 'Antigravity', this.agentVersion);
    if (!notice) return;
    this.versionNoticeShown = true;
    this._versionStatus(notice);
  }

  private _thinkingStatus(statusText: string): void {
    this.thinkingNoticeShown = !!statusText;
    this._emitUI({
      type: 'extension_ui_request',
      id: `agy-thinking-${this.id}`,
      method: 'setStatus',
      statusKey: AGY_THINKING_STATUS_KEY,
      statusText,
    });
  }

  /**
   * A launch level the model does not offer must not fail the start (agy
   * refuses it): use the nearest offered level, or the model's default when it
   * offers none, and say so in the status strip.
   */
  private async _applyLaunchThinking(requested: string | null | undefined, expired?: AbortSignal): Promise<string | null> {
    if (!requested) return null;
    const offered = this._configValues('thought_level');
    const level = nearestThinkingLevel(requested, offered);
    if (level) await this.setThinkingLevel(level, expired);
    else {
      // The model's own default stays in use; record it as an unrequested launch does.
      const current = this._configValue('thought_level');
      if (current) this.transcript?.appendThinkingLevel(current, false);
    }
    if (level !== requested) this._noticeThinkingLevel(requested, level, offered);
    return level;
  }

  private _noticeThinkingLevel(requested: string, level: string | null, offered: readonly string[]): void {
    const model = this._currentModelId();
    const label = (model && this._modelName(model)) || model || 'This model';
    const notice = level ? `Thinking level ${requested} is not offered by ${label}; using ${level}.`
      : offered.length ? `Thinking level ${requested} is not offered by ${label}; using its default.`
        : `${label} has no configurable thinking level; ignoring ${requested}.`;
    console.error(`[agy] ${notice}`);
    this._thinkingStatus(notice);
  }

  /** Set one option without recording it as a choice; returns why agy is not known to use it, or ''. */
  private async _restoreOption(configId: 'model' | 'thought_level', value: string, expired: AbortSignal): Promise<string> {
    if (this._configValue(configId) === value) return '';
    const offered = this._configValues(configId);
    if (offered.length && !offered.includes(value)) return 'Antigravity does not offer it';
    try { return await this._setConfigOption(configId, value, expired) ? '' : UNCONFIRMED; }
    catch (error) { return errorMessage(error); }
  }

  /**
   * agy resumes a conversation on its own default model, so put back what was
   * last chosen; the relay takes no prompt until this returns. An explicit
   * request wins and, as at launch, fails the start when agy refuses it. A
   * restore, or an agy that stays silent past the shared limit, never does: the
   * session comes up on what agy reports, the transcript says so, and the
   * recorded choice stays for the next resume.
   */
  private async _applyResumeSelection(opts: Partial<AcpLaunchOptions>, sessionFile: string, startedAt: number): Promise<void> {
    const recorded = readAcpMirrorChoice(sessionFile);
    const expired = restoreExpiry(startedAt);
    const warnings: string[] = [];
    const requested = opts.model || recorded.model || opts.observedModel;
    const wanted = requested ? this._bareModelId(requested) : null;
    let modelProblem = '';
    if (wanted && opts.model) modelProblem = await this.setModel(AGY_PROVIDER, wanted, expired) ? '' : UNCONFIRMED;
    else if (wanted) modelProblem = await this._restoreOption('model', wanted, expired);
    let level: string | null = null;
    let levelProblem = '';
    if (opts.thinking) level = await this._applyLaunchThinking(opts.thinking, expired);
    else if (recorded.thinking) {
      const offered = this._configValues('thought_level');
      level = nearestThinkingLevel(recorded.thinking, offered);
      if (level) levelProblem = await this._restoreOption('thought_level', level, expired);
      // A model without levels ran without one before the resume too.
      if (level !== recorded.thinking && offered.length) this._noticeThinkingLevel(recorded.thinking, level, offered);
    }
    // One setting can undo another, so only agy's last report after all of them counts.
    const model = this._currentModelId();
    if (wanted && model !== wanted) {
      // Transcript readers take a closed session's model from its last model entry.
      if (model) this.transcript?.appendModelChange(model, false);
      warnings.push(`This session should run on ${AGY_PROVIDER}/${wanted}, but after resuming Antigravity last reported `
        + `${model ? `${AGY_PROVIDER}/${model}` : 'no model'} (${modelProblem || 'the model changed again while settings were restored'}). `
        + 'Set the model again before relying on its answers.');
    }
    const actualLevel = this._configValue('thought_level');
    if (level && actualLevel !== level) {
      warnings.push(`Thinking level should be ${level}, but Antigravity last reported ${actualLevel ?? 'none'} (${levelProblem || UNCONFIRMED}).`);
    }
    if (!warnings.length) return;
    const warning = warnings.join(' ');
    console.error(`[agy] ${warning}`);
    this.transcript?.appendNotice(AGY_MODEL_WARNING_TYPE, warning);
    this._thinkingStatus(warning);
  }

  /** A turn completed normally after `end_turn`: this agent version speaks the protocol pi-dish expects. */
  private _recordVersionWorked(): void {
    const version = this.agentVersion;
    if (!version || this.versionRecorded) return;
    this.versionRecorded = true;
    // The notice is cosmetic: a store that cannot be written must not affect the turn.
    recordHarnessVersionOk('agy', version).then(outcome => {
      if (outcome === 'busy') this.versionRecorded = false;
    }, (error: unknown) => {
      console.error(`[pi-dish] could not record Antigravity ${version} as verified:`, error instanceof Error ? error.message : error);
    });
    if (this.versionNoticeShown) {
      this.versionNoticeShown = false;
      this._versionStatus('');
    }
  }

  async _initialize(): Promise<void> {
    if (this.initialized) return;
    // A spawn failure (ENOENT) never yields a frame; race it so startup fails fast.
    const result = await Promise.race([
      this._request('initialize', {
        protocolVersion: 1,
        clientInfo: { name: 'pi-dish', title: 'pi-dish', version: packageVersion() },
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
          elicitation: { form: {} },
        },
      }, { timeout: 20000 }),
      this.spawnFailure,
    ]);
    const handshake = asRecord(result);
    const info = asRecord(handshake.agentInfo);
    const capabilities = asRecord(handshake.agentCapabilities);
    if (handshake.protocolVersion !== 1) throw new Error(`Unsupported ACP protocol version: ${String(handshake.protocolVersion)}`);
    if (info.name !== 'Antigravity ACP Server') throw new Error(`Unexpected ACP agent: ${String(info.name)}`);
    if (capabilities.loadSession !== true) throw new Error('Antigravity ACP does not support session loading');
    if (!isRecord(capabilities.sessionCapabilities) || !Object.hasOwn(capabilities.sessionCapabilities, 'resume')) {
      throw new Error('Antigravity ACP does not support session resume');
    }
    this.agentVersion = typeof info.version === 'string' && info.version ? info.version : null;
    this.startupTrace?.('info', `agy ${this.agentVersion && /^\d+(?:\.\d+){1,3}$/.test(this.agentVersion) ? this.agentVersion : '(unrecognised version)'}`);
    this.initialized = true;
    this._warnUnverifiedVersion();
  }

  /**
   * Resolves to whether agy itself reports the new value; the live state only
   * ever shows what agy reported. Once `expired` fires nothing more is sent and
   * a pending request counts as unconfirmed, though a late answer still applies.
   */
  private async _setConfigOption(configId: string, value: string, expired?: AbortSignal): Promise<boolean> {
    if (expired?.aborted) return false;
    const confirmed = this._request('session/set_config_option',
      { sessionId: this.nativeSessionId, configId, value }, { timeout: 15000 }).then((result) => {
      // agy 1.5.10 returns the refreshed options (e.g. Hydrogen's xhigh ladder) in the
      // result rather than as a config_option_update notification.
      const options = asRecord(result).configOptions;
      if (Array.isArray(options)) this._applyConfigUpdate({ configOptions: options });
      return this._configValue(configId) === value;
    });
    return expired ? Promise.race([confirmed, once(expired, 'abort').then(() => false)]) : confirmed;
  }

  /** New session: spawn → initialize → `session/new` → mirror header → initial options. */
  async _start(opts: AcpLaunchOptions): Promise<void> {
    await this._initialize();
    const result = asRecord(await this._request('session/new', { cwd: this.cwd, mcpServers: [] }, { timeout: 30000 }));
    const sessionId = text(result.sessionId);
    if (!sessionId) throw new Error('Antigravity did not return a session id');
    const sessionFile = path.join(agyMirrorRoot(), `${sessionId}.jsonl`);
    this._adoptSession(result, sessionId, sessionFile);
    if (opts.model) await this.setModel(AGY_PROVIDER, opts.model);
    await this._applyLaunchThinking(opts.thinking);
    // The mirror's first model/thinking entries make the transcript self-describing.
    if (!opts.model) {
      const model = this._currentModelId();
      if (model) this.transcript?.appendModelChange(model, false);
    }
    if (!opts.thinking) {
      const level = this._configValue('thought_level');
      if (level) this.transcript?.appendThinkingLevel(level, false);
    }
  }

  /**
   * Open an ephemeral sibling ACP session on the same `agy acp` process for
   * pi-dish's `/btw` Side Chat. Never creates a mirror or touches main session state.
   */
  async openSideSession(): Promise<string> {
    if (!this.alive) throw new Error('Antigravity session is not running');
    this.openingSideSessions++;
    let sideId: string;
    try {
      const result = asRecord(await this._request('session/new', { cwd: this.cwd, mcpServers: [] }, { timeout: 30000 }));
      sideId = text(result.sessionId);
      if (!sideId) throw new Error('Antigravity did not return a side-chat session id');
      this.sideSessionIds.add(sideId);
      recordAgySideChatId(sideId);
    } finally {
      this.openingSideSessions--;
    }
    const model = this._currentModelId();
    const level = this._configValue('thought_level');
    if (model) {
      await this._request('session/set_config_option', { sessionId: sideId, configId: 'model', value: model }, { timeout: 10000 }).catch(() => {});
    }
    if (level) {
      await this._request('session/set_config_option', { sessionId: sideId, configId: 'thought_level', value: level }, { timeout: 10000 }).catch(() => {});
    }
    return sideId;
  }

  async promptSideSession(
    sideId: string,
    question: string,
    opts: { signal: AbortSignal; onTextDelta: (delta: string) => void },
  ): Promise<string> {
    if (!this.alive) throw new Error('Antigravity session is not running');
    if (opts.signal.aborted) throw new Error('Cancelled');
    this.sideSessionIds.add(sideId);
    let answer = '';
    this.sideListeners.set(sideId, (update) => {
      if (text(update.sessionUpdate) !== 'agent_message_chunk') return;
      const content = asRecord(update.content);
      if (content.type !== 'text') return;
      const chunk = text(content.text);
      if (!chunk) return;
      answer += chunk;
      opts.onTextDelta(chunk);
    });
    const onAbort = () => {
      try { this._notify('session/cancel', { sessionId: sideId }); } catch {}
    };
    opts.signal.addEventListener('abort', onAbort, { once: true });
    try {
      const result = asRecord(await this._request(
        'session/prompt',
        { sessionId: sideId, prompt: [{ type: 'text', text: question }] },
        { timeout: 600_000 },
      ));
      if (opts.signal.aborted || text(result.stopReason) === 'cancelled') {
        throw new Error('Cancelled');
      }
      if (text(result.stopReason) === 'refusal') {
        throw new Error('Antigravity refused this request.');
      }
      return answer;
    } finally {
      opts.signal.removeEventListener('abort', onAbort);
      this.sideListeners.delete(sideId);
    }
  }

  async closeSideSession(sideId: string): Promise<void> {
    this.sideListeners.delete(sideId);
    this.closedSideSessionIds.add(sideId);
    recordAgySideChatId(sideId);
    try {
      if (this.alive) {
        await this._request('session/close', { sessionId: sideId }, { timeout: 5000 }).catch(() => {});
      }
    } finally {
      this.sideSessionIds.delete(sideId);
    }
  }

  /**
   * Rebuild a conversation's mirror from `session/load` replay. The previous
   * mirror and sidecar are kept as `.bak`; a failed replay restores them.
   */
  private async _replayInto(
    sessionId: string,
    sessionFile: string,
    cwd: string,
    options: { register: boolean; title?: string | null; allowedCwd?: string | null },
  ): Promise<{ result: ProtocolRecord; backup: AcpMirrorBackup }> {
    const chosen = readAcpMirrorChoice(sessionFile);
    const backup = backupAcpMirror(sessionFile);
    try {
      const transcript = new AcpTranscript({
        file: sessionFile,
        sessionId,
        cwd,
        agentVersion: this.agentVersion,
        imported: { at: Date.now(), source: 'session/load' },
      });
      this.transcript = transcript;
      for (const frame of this.earlyFrames) transcript.appendRaw(frame.dir, frame.msg);
      this.earlyFrames = [];
      this.replaying = true;
      this.replayingSessionId = sessionId;
      this.replayingAllowedRoots = this._allowedImageRootsFor(options.allowedCwd, sessionId);
      let result: ProtocolRecord;
      try {
        result = asRecord(await this._request('session/load',
          { sessionId, cwd, mcpServers: [] }, { timeout: 120000 }));
      } finally {
        this.replaying = false;
        this.replayingSessionId = null;
        this.replayingAllowedRoots = [];
      }
      transcript.flushReplay();
      if (!text(result.title) && options.title) result.title = options.title;
      this._adoptSession(result, sessionId, sessionFile, { transcript, register: options.register });
      const model = this._currentModelId();
      if (model) transcript.appendModelChange(model, false);
      const level = this._configValue('thought_level');
      if (level) transcript.appendThinkingLevel(level, false);
      // The rebuilt mirror replaces the one that recorded the choice.
      if (chosen.model) transcript.appendModelChange(chosen.model);
      if (chosen.thinking) transcript.appendThinkingLevel(chosen.thinking);
      const title = text(result.title) || options.title;
      if (title) transcript.appendSessionInfo(title);
      return { result, backup };
    } catch (error) {
      this.transcript = null;
      restoreAcpMirror(sessionFile, backup);
      throw error;
    }
  }

  /** `session/list` newer than the mirror's tail means turns happened outside pi-dish. */
  private async _agyHasNewerTurns(sessionId: string, sessionFile: string): Promise<boolean> {
    const conversations = await this.listConversations();
    const conversation = conversations.find(entry => entry.sessionId === sessionId);
    if (!conversation || conversation.updatedAt === null) return false;
    const last = readAcpMirrorLastTimestamp(sessionFile);
    return last === null || conversation.updatedAt > last + AGY_STALE_TOLERANCE_MS;
  }

  /**
   * Resume: compare `session/list` with the mirror. A newer conversation is
   * rebuilt with `session/load` so the live session continues with complete
   * history; otherwise `session/resume` keeps the existing mirror and replays
   * nothing.
   */
  async _startResume(sessionId: string, sessionFile: string, opts: Partial<AcpLaunchOptions>): Promise<void> {
    const startedAt = Date.now();
    await this._initialize();
    let stale = false;
    try {
      stale = await this._agyHasNewerTurns(sessionId, sessionFile);
    } catch (error) {
      console.error(`[agy] session/list failed while checking ${sessionId}: ${errorMessage(error)}`);
    }
    if (stale) {
      try {
        await this._replayInto(sessionId, sessionFile, this.cwd, { register: true, allowedCwd: this.cwd });
        await this._applyResumeSelection(opts, sessionFile, startedAt);
        return;
      } catch (error) {
        console.error(`[agy] re-import failed; keeping the existing mirror: ${errorMessage(error)}`);
      }
    }
    const result = asRecord(await this._request('session/resume',
      { sessionId, cwd: this.cwd, mcpServers: [] }, { timeout: 30000 }));
    const returned = text(result.sessionId);
    if (returned && returned !== sessionId) throw new Error(`Antigravity resumed a different session: ${returned}`);
    this._adoptSession(result, sessionId, sessionFile);
    await this._applyResumeSelection(opts, sessionFile, startedAt);
  }

  /** Every conversation agy knows about, across workspaces (`session/list`). */
  async listConversations(timeout = 20000): Promise<AgyConversation[]> {
    await this._initialize();
    return parseAgyConversationList(await this._request('session/list', { cwd: this.cwd }, { timeout }));
  }

  /**
   * Import one conversation started outside pi-dish into a fresh mirror. The
   * caller owns the short-lived child (see `createAcpImportAgent`).
   */
  async importConversation(conversation: AgyConversation, sessionFile: string): Promise<{ file: string; backup: string | null }> {
    await this._initialize();
    const { backup } = await this._replayInto(conversation.sessionId, sessionFile, conversation.cwd || this.cwd, {
      register: false,
      title: conversation.title,
      allowedCwd: conversation.cwd || null,
    });
    return { file: sessionFile, backup: backup.mirror };
  }

  // ---- public transport surface -------------------------------------------

  private _bareModelId(value: string): string {
    const prefix = `${AGY_PROVIDER}/`;
    return value.startsWith(prefix) ? value.slice(prefix.length) : value;
  }

  private _promptContent(message: string, opts: PromptOptions): ProtocolRecord[] {
    const images: ProtocolRecord[] = [];
    for (const image of opts.images ?? []) {
      if (!isRecord(image) || typeof image.data !== 'string' || !image.data) continue;
      images.push({ type: 'image', data: image.data, mimeType: text(image.mimeType) || 'image/png' });
    }
    const content: ProtocolRecord[] = [];
    if (message || !images.length) content.push({ type: 'text', text: message });
    content.push(...images);
    return content;
  }

  private _sendPrompt(message: string, opts: PromptOptions): Promise<{ ok: true }> {
    if (!this.alive) return Promise.reject(new Error('Antigravity session is not running'));
    const content = this._promptContent(message, opts);
    const id = this.nextRequestId++;
    let resolve!: (value: unknown) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<unknown>((res, rej) => { resolve = res; reject = rej; });
    promise.catch(() => {});
    this.promptResponses.set(id, { promise, resolve, reject });
    try {
      this._writeFrame({ jsonrpc: '2.0', id, method: 'session/prompt', params: { sessionId: this.nativeSessionId, prompt: content } });
    } catch (error) {
      this.promptResponses.delete(id);
      return Promise.reject(error);
    }
    // What agy said before this prompt stays before it in the transcript.
    const steering = this.newestPromptId !== null;
    if (this.segment) this._closeSegment('stop', null, null, !steering);
    else if (!steering) {
      this.turnGenMs = 0;
      this.turnTtftSumMs = 0;
    }
    const timestamp = Date.now();
    this.nextStepStartedAt = timestamp;
    this.sawStepSignal = true;
    this.transcript?.appendUser(content, timestamp);
    if (!this.turnInProgress) {
      this.turnInProgress = true;
      this.emitEvent('agent_start', { type: 'agent_start' });
      this.emitEvent('turn_start', { type: 'turn_start' });
    }
    this.emitEvent('message_end', {
      type: 'message_end',
      message: { role: 'user', content, timestamp },
    });
    // A prompt sent while agy works on its own takes the turn over; its response ends it.
    this._clearAutonomousTimer();
    this.newestPromptId = id;
    this.lastActivityAt = new Date();
    // The ACP answer arrives at turn end (20–60 s); callers track completion by events.
    return Promise.resolve({ ok: true });
  }

  prompt(message: string, opts: PromptOptions = {}): Promise<{ ok: true }> {
    return this._sendPrompt(message, opts);
  }

  steer(message: string, opts: PromptOptions = {}): Promise<{ ok: true }> {
    return this._sendPrompt(message, opts);
  }

  async abort(): Promise<unknown> {
    if (!this.alive) throw new Error('Antigravity session is not running');
    const newest = this.newestPromptId;
    const waiter = newest === null ? undefined : this.promptResponses.get(newest);
    this._notify('session/cancel', { sessionId: this.nativeSessionId });
    if (!waiter) {
      if (this.turnInProgress) {
        this.toolCalls.clear();
        this._closeSegment('aborted', this._takeHandoverUsage(), null, true);
        this._endTurn();
      }
      return { ok: true };
    }
    const deadline = new Promise<never>((_, reject) => {
      const timer = setTimeout(() => reject(new Error('Antigravity did not acknowledge the cancel')), 20000);
      timer.unref();
    });
    try { await Promise.race([waiter.promise, deadline]); } catch { /* Turn end/exit already ended the turn. */ }
    return { ok: true };
  }

  /** Resolves to whether agy reports the model in use. */
  async setModel(provider: string, modelId: string, expired?: AbortSignal): Promise<boolean> {
    if (provider && provider !== AGY_PROVIDER) {
      throw new Error(`Antigravity sessions serve Gemini models only (provider ${AGY_PROVIDER})`);
    }
    const id = this._bareModelId(modelId);
    if (!id.startsWith('gemini-')) throw new Error(`Antigravity serves Gemini models only: ${modelId}`);
    const offered = this._configValues('model');
    if (offered.length && !offered.includes(id)) throw new Error(`Antigravity did not offer model ${id}`);
    const confirmed = await this._setConfigOption('model', id, expired);
    this.transcript?.appendModelChange(id);
    if (this.thinkingNoticeShown) this._thinkingStatus('');
    return confirmed;
  }

  async setThinkingLevel(level: string, expired?: AbortSignal): Promise<unknown> {
    const offered = this._configValues('thought_level');
    if (!offered.includes(level)) {
      const model = this._currentModelId();
      const label = (model && this._modelName(model)) || model || 'this model';
      throw new Error(offered.length
        ? `Antigravity did not offer thinking level ${level} for ${label} (offered: ${offered.join(', ')})`
        : `Antigravity did not offer thinking level ${level}: ${label} has no configurable thinking level`);
    }
    const result = await this._setConfigOption('thought_level', level, expired);
    this.transcript?.appendThinkingLevel(level);
    if (this.thinkingNoticeShown) this._thinkingStatus('');
    return result;
  }

  async setMode(modeId: string): Promise<unknown> {
    if (!modeId) throw new Error('modeId required');
    const result = await this._request('session/set_mode', { sessionId: this.nativeSessionId, modeId }, { timeout: 15000 });
    this.currentMode = modeId;
    const option = this._configOption('mode');
    if (option) option.currentValue = modeId;
    this._refreshStateFromConfig();
    return result;
  }

  /** agy has no rename ACP method; the title is read-only from `session_info_update`. */
  setName(_name: string): Promise<never> {
    return Promise.reject(new Error('Antigravity session titles come from the agent; renaming is not supported.'));
  }

  getState(): Promise<ProtocolRecord> {
    return Promise.resolve(this.state);
  }

  /** Gemini-only; same payload shape the Pi RPC `get_available_models` returns. */
  getAvailableModels(): Promise<ProtocolRecord> {
    const option = this._configOption('model');
    const rows = option && Array.isArray(option.options) ? option.options : [];
    const thinking = this._configValues('thought_level');
    const usage = asRecord(asRecord(this.lastStats).contextUsage);
    const contextWindow = finite(usage.contextWindow) ? usage.contextWindow : 0;
    const models = rows.flatMap((row): ProtocolRecord[] => {
      if (!isRecord(row) || typeof row.value !== 'string' || !row.value.startsWith('gemini-')) return [];
      return [{
        id: row.value,
        provider: AGY_PROVIDER,
        name: typeof row.name === 'string' && row.name ? row.name : row.value,
        selector: `${AGY_PROVIDER}/${row.value}`,
        contextWindow,
        thinking: thinking.length ? thinking : null,
        pricing: null,
        free: false,
      }];
    });
    return Promise.resolve({ models });
  }

  /** `available_commands_update` rows for the slash picker. */
  getCommands(): Promise<ProtocolRecord> {
    return Promise.resolve({ commands: this.commandRows });
  }

  getSessionStats(): Promise<unknown> {
    const usage = asRecord(asRecord(this.lastStats).contextUsage);
    return Promise.resolve(Object.keys(usage).length ? { contextUsage: usage } : {});
  }

  respondExtensionUI(requestId: string, response: ProtocolRecord): Promise<void> {
    const dialog = this.inbound.get(requestId);
    if (!dialog) return Promise.resolve();
    this.inbound.delete(requestId);
    if (dialog.kind === 'permission' && dialog.options) {
      this._respond(dialog.id, permissionResult(response, dialog.options));
    } else if (dialog.kind === 'elicitation' && dialog.questions) {
      this._respond(dialog.id, askElicitationResult(response, dialog.questions));
    }
    const now = Date.now();
    this.lastOutputAt = now;
    this.lastOutputWasProse = false;
    this.nextStepStartedAt = now;
    this.sawStepSignal = false;
    if (this.newestPromptId === null && this.turnInProgress) this._armAutonomousTimer();
    return Promise.resolve();
  }

  async close(): Promise<void> {
    if (!this.alive) return;
    const exited = new Promise<void>((resolve) => { this.once('exit', () => resolve()); });
    try {
      await this._request('session/close', { sessionId: this.nativeSessionId }, { timeout: 5000 });
    } catch { /* Closing is best effort; the signal below is authoritative. */ }
    if (!this.alive) return;
    this.proc.kill('SIGTERM');
    const force = setTimeout(() => { if (this.alive) this.proc.kill('SIGKILL'); }, 2000);
    force.unref();
    const deadline = new Promise<void>((resolve) => { const timer = setTimeout(resolve, 5000); timer.unref(); });
    await Promise.race([exited, deadline]);
    clearTimeout(force);
  }

  kill(): void {
    if (!this.alive) return;
    try { this.proc.kill('SIGTERM'); } catch { /* Already gone. */ }
  }
}

const acpSessions = new Map<NativeSessionId, AcpSession>();

/** Registered as soon as the ACP session id exists, so `getAcpSession` works during startup. */
function registerAcpSession(session: AcpSession): void {
  acpSessions.set(session.id, session);
  session.on('exit', () => {
    if (acpSessions.get(session.id) === session) acpSessions.delete(session.id);
  });
}

function spawnAcp(cwd: string, opts: { command?: string; args?: string[]; env?: NodeJS.ProcessEnv; sessionId?: string; trace?: AgyStartTrace }): ChildProcessWithoutNullStreams {
  const { argv, env, logFile } = launchAgy(opts);
  const proc = spawn(argv[0], argv.slice(1), { cwd, stdio: ['pipe', 'pipe', 'pipe'], env });
  opts.trace?.('step', `agy spawned${proc.pid ? ` as pid ${proc.pid}` : ''}`);
  if (logFile) opts.trace?.('agy-log', logFile);
  return proc;
}

export async function createAcpSession(opts: AcpLaunchOptions): Promise<AcpSession> {
  const session = new AcpSession(spawnAcp(opts.cwd, opts), opts.cwd, opts.trace);
  try {
    await session._start(opts);
    session.endStartupTrace();
    return session;
  } catch (error) {
    session.kill();
    throw error;
  }
}

/**
 * A short-lived ACP child for `session/list` + `session/load` import work. It
 * is not registered as a live session; the caller closes it when the batch ends.
 */
export async function createAcpImportAgent(opts: AcpLaunchOptions): Promise<AcpSession> {
  const session = new AcpSession(spawnAcp(opts.cwd, opts), opts.cwd);
  try {
    await session._initialize();
    return session;
  } catch (error) {
    session.kill();
    throw error;
  }
}

const resumingByFile = new Map<string, Promise<AcpSession>>();

async function _resumeAcpSession(sessionFile: string, opts: Partial<AcpLaunchOptions>): Promise<AcpSession> {
  const header = readAcpMirrorHeader(sessionFile);
  const live = acpSessions.get(header.id as NativeSessionId);
  if (live?.alive) return live;
  const cwd = opts.cwd || header.cwd || process.cwd();
  const session = new AcpSession(spawnAcp(cwd, { ...opts, sessionId: header.id }), cwd, opts.trace);
  try {
    await session._startResume(header.id, sessionFile, opts);
    session.endStartupTrace();
    return session;
  } catch (error) {
    session.kill();
    throw error;
  }
}

/** Resume one mirror; concurrent resumes of the same file share a single child. */
export async function resumeAcpSession(sessionFile: string, opts: Partial<AcpLaunchOptions> = {}): Promise<AcpSession> {
  const inFlight = resumingByFile.get(sessionFile);
  if (inFlight) return inFlight;
  const promise = _resumeAcpSession(sessionFile, opts);
  resumingByFile.set(sessionFile, promise);
  try {
    return await promise;
  } finally {
    resumingByFile.delete(sessionFile);
  }
}

export function getAcpSession(nativeId: unknown): AcpSession | undefined {
  return typeof nativeId === 'string' ? acpSessions.get(nativeId as NativeSessionId) : undefined;
}

export function getAllAcpSessions(): AcpSession[] {
  return [...acpSessions.values()];
}

export async function shutdownAcpSessions(): Promise<void> {
  await Promise.all(getAllAcpSessions().map(async (session) => {
    try { await session.close(); } catch { session.kill(); }
  }));
}
