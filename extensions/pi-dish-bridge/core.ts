// Type-only dependency: alternate wrappers execute this core without loading
// upstream Pi's AgentSession implementation at runtime.
import type { ContextUsage, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { PiPrivateOperations } from "./pi-private.js";
import { createLoginController, type LoginAdapter } from "./login.js";
import { asRecord, callHost, field, isHostMethod, isObject, optionalHostCall, type HostMethod, type HostObject } from "./host.js";
import { captureSendUserMessage } from "./send-observer.js";
import * as cp from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { createSessionObserver } from "../../lib/session-recovery.js";
import { EMULATED_COMMAND_METADATA, PI_EMULATED_THINKING_LEVELS } from "../../lib/helper-command-metadata.js";
import { collectActivePath, walkBranchTree } from "../../lib/helper-tree.js";
import { stripVaultAttachmentsContext } from "../../lib/helper-refs.js";
import { createToolEventStream } from "../../lib/tool-event-stream.js";
import { TURN_ERROR_ENTRY_TYPE, turnErrorData, type TurnErrorEntryData } from "../../lib/turn-error-entry.js";

type UserContent = Parameters<ExtensionAPI["sendUserMessage"]>[0];
type DeliveryOptions = Parameters<ExtensionAPI["sendUserMessage"]>[1];
export type UIRequest = Record<string, unknown> & { method: string; id?: string };
/**
 * Puts a host dialog the extension ui object never sees on the web, raced
 * against its local presentation. `openLocal` receives the signal that tears
 * the local dialog down after a web answer, or null when the call is already
 * part of a bridged ui dialog and must run unchanged.
 */
export type HostDialogRace = (
  req: UIRequest,
  mapResponse: (response: unknown) => unknown,
  openLocal: (dismiss: AbortSignal | null) => unknown,
) => unknown;
type HostModel = HostObject & { provider: string; id: string };
type HostCommand = HostObject & { name: string; source: string };
type FastModeBridgeValue = "off" | "fast" | "ultrafast";
type FastModeBridgeState = {
  available: boolean;
  enabled: boolean;
  active: boolean;
  mode?: FastModeBridgeValue;
  ultrafastAvailable?: boolean;
};
// The session's mention scope (OMP's Alt+P picker) plus the selectors the host
// would leave as literal text. `scope` is empty when the host cannot report it.
export type ModelMentionCheck = { scope: readonly string[]; unresolved: readonly string[] };
const MODEL_MENTION_SELECTOR = /(?:^|\s)\^([^\s^]+)(?=\s|$)/g;

function modelMentionSelectors(content: UserContent): string[] {
  const texts = typeof content === "string"
    ? [content]
    : content.filter((part): part is { type: "text"; text: string } => part.type === "text").map(part => part.text);
  const selectors: string[] = [];
  for (const text of texts) {
    for (const match of text.matchAll(MODEL_MENTION_SELECTOR)) {
      const selector = match[1];
      if (selector && !selectors.includes(selector)) selectors.push(selector);
    }
  }
  return selectors;
}

function errorText(error: unknown): string {
  return String(field(error, "message") || error);
}

/**
 * Every OMP dialog renderer wires options.signal to a teardown that disposes
 * the TUI component and resolves the dialog with undefined, so aborting a
 * per-dialog controller when the remote answer wins dismisses the tmux-side
 * dialog. Hosts that ignore signal just discard the late local result.
 */
export function withDismissSignal(options: unknown, dismiss: AbortSignal): Record<string, unknown> {
  const caller = field(options, "signal");
  const signal = caller instanceof AbortSignal ? AbortSignal.any([caller, dismiss]) : dismiss;
  return { ...(isObject(options) ? options : {}), signal };
}

/** A host prompt's headline becomes the card title; its detail lines become the scrollable message. */
export function dialogText(text: unknown): { title: string; message?: string } {
  const value = typeof text === "string" ? text : "";
  const newline = value.indexOf("\n");
  return newline < 0 ? { title: value } : { title: value.slice(0, newline), message: value.slice(newline + 1) };
}

type ApprovalChoice = { label: string; answer: unknown };

// OMP's ui.approve() choice list and answer shapes (tools/approval.ts,
// verified 18.18.6): scoped grants, then their "always" forms, the one-call
// approval, the optional session-wide approval, and Deny.
function approvalChoices(prompt: unknown): ApprovalChoice[] {
  const grants = field(prompt, "grants");
  const grantList: unknown[] = Array.isArray(grants) ? grants : [];
  const choices: ApprovalChoice[] = [];
  for (const always of [false, true]) {
    for (const grant of grantList) {
      const label = field(grant, always ? "alwaysLabel" : "label");
      if (typeof label === "string") choices.push({ label, answer: { grant: field(grant, "scope"), always } });
    }
  }
  choices.push({ label: grantList.length ? "Approve Once" : "Approve", answer: "once" });
  const session = field(prompt, "session");
  if (typeof session === "string" && session) choices.push({ label: session, answer: "session" });
  choices.push({ label: "Deny", answer: "deny" });
  return choices;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((item: unknown) => typeof item === "string")) {
    throw new Error("host returned an invalid string array");
  }
  return value;
}

function hostModels(value: unknown): HostModel[] {
  if (!Array.isArray(value) || !value.every((model: unknown): model is HostModel =>
    isObject(model) && typeof model.provider === "string" && typeof model.id === "string")) {
    throw new Error("host returned an invalid model list");
  }
  return value;
}

function hostCommands(host: unknown): HostCommand[] {
  const value = callHost(host, "getCommands");
  if (!Array.isArray(value) || !value.every((command: unknown): command is HostCommand =>
    isObject(command) && typeof command.name === "string" && typeof command.source === "string")) {
    throw new Error("host returned an invalid command list");
  }
  return value;
}

function sessionNameFrom(ctx: unknown): string | undefined {
  return stringValue(optionalHostCall(field(ctx, "sessionManager"), "getSessionName"));
}

function isContextUsage(value: unknown): value is ContextUsage {
  return isObject(value) && (value.tokens === null || typeof value.tokens === "number") &&
    typeof value.contextWindow === "number" && (value.percent === null || typeof value.percent === "number");
}

// Process-birth identity for registry consumers: a PID alone can be reused.
// Omitted where /proc is absent, so consumers fall back to the handshake.
function processStartTime(pid: number): string | null {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    if (!fields[19] || fields[0] === "Z") return null;
    return fields[19];
  } catch {
    return null;
  }
}

const PROCESS_START_TIME = processStartTime(process.pid);

const ROOT = path.join(os.homedir(), ".pi", "dish");
const REGISTRY_DIR = path.join(ROOT, "sessions");
const DEFAULT_SOCKET_DIR = path.join(ROOT, "sockets");

// Owner-only: registry claims carry the launch's spawn token.
function replaceFile(file: string, data: string): void {
  const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, data, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    try { fs.unlinkSync(tmp); } catch {}
  }
}
const SOCKET_DIR_OVERRIDE = process.env.PI_DISH_SOCKET_DIR || null;
// Opt-in projection churn logging (PI_DISH_BRIDGE_DEBUG=1). Writes to a file
// rather than stderr because harness TUIs own the pane, and records whether the
// raw todos value was an array: "harness emptied the list" vs "reader fell back".
const DEBUG_PROJECTION_LOG = process.env.PI_DISH_BRIDGE_DEBUG
  ? path.join(ROOT, "projection-debug.log")
  : null;
function debugProjection(line: string): void {
  if (!DEBUG_PROJECTION_LOG) return;
  try { fs.appendFileSync(DEBUG_PROJECTION_LOG, line + "\n"); } catch {}
}
const SOCKET_DIR = (() => {
  if (!SOCKET_DIR_OVERRIDE) return DEFAULT_SOCKET_DIR;
  if (!path.isAbsolute(SOCKET_DIR_OVERRIDE)) {
    throw new Error("[pi-dish-bridge] PI_DISH_SOCKET_DIR must be an absolute path");
  }
  return path.resolve(SOCKET_DIR_OVERRIDE);
})();

// macOS exposes 104 bytes for sockaddr_un.sun_path (Linux exposes 108), and
// one byte is needed for the terminating NUL. Enforce the conservative limit
// against the UTF-8 byte length before bind() or a registry write is attempted.
const MAX_SOCKET_PATH_BYTES = 103;

function assertSocketPathLength(socketPath: string): void {
  const bytes = Buffer.byteLength(socketPath);
  if (bytes <= MAX_SOCKET_PATH_BYTES) return;
  const source = SOCKET_DIR_OVERRIDE ? "PI_DISH_SOCKET_DIR" : "the default socket directory";
  const action = SOCKET_DIR_OVERRIDE
    ? "Set PI_DISH_SOCKET_DIR to a shorter absolute directory."
    : "Set PI_DISH_SOCKET_DIR to a short absolute directory and make it available to every pi process.";
  throw new Error(`[pi-dish-bridge] Unix socket path is ${bytes} bytes (maximum ${MAX_SOCKET_PATH_BYTES}) using ${source}: ${socketPath}. ${action}`);
}

// bind() caps a Unix socket path at sun_path (~104 bytes) and session ids can
// exceed it, so the socket file is named by a hash; consumers read socketPath
// from the registry entry, never derive it.
function socketPathFor(sessionId: string): string {
  const digest = crypto.createHash("sha256").update(sessionId).digest("hex").slice(0, 24);
  const socketPath = path.join(SOCKET_DIR, `${digest}.sock`);
  assertSocketPathLength(socketPath);
  return socketPath;
}

// The basename is fixed-size, so this rejects a long HOME/override as soon as
// the extension loads rather than waiting for session_start and bind().
assertSocketPathLength(path.join(SOCKET_DIR, `${"0".repeat(24)}.sock`));

function ensureSocketDirectory(): void {
  const label = SOCKET_DIR_OVERRIDE ? "PI_DISH_SOCKET_DIR" : "the default pi-dish socket directory";
  let created = false;
  try {
    created = fs.mkdirSync(SOCKET_DIR, { recursive: true, mode: 0o700 }) !== undefined;
    let stat = fs.statSync(SOCKET_DIR);
    if (!stat.isDirectory()) throw new Error("path is not a directory");
    if (typeof process.getuid === "function" && stat.uid !== process.getuid()) {
      throw new Error(`directory is owned by uid ${stat.uid}, expected uid ${process.getuid()}`);
    }
    // mkdir's mode is umask-sensitive. Tighten directories this bridge made,
    // and migrate the bridge-owned default from older releases (normally
    // 0755 under umask 022). Existing overrides are never mutated.
    if (created || (!SOCKET_DIR_OVERRIDE && (stat.mode & 0o777) !== 0o700)) {
      if (!created && typeof process.getuid !== "function") {
        throw new Error("cannot verify ownership before repairing directory mode");
      }
      fs.chmodSync(SOCKET_DIR, 0o700);
      stat = fs.statSync(SOCKET_DIR);
    }
    const mode = stat.mode & 0o777;
    if (mode !== 0o700) {
      throw new Error(`directory mode is ${mode.toString(8).padStart(4, "0")}, expected 0700`);
    }
  } catch (e: unknown) {
    throw new Error(`[pi-dish-bridge] ${label} is not a private usable directory: ${SOCKET_DIR}: ${errorText(e)}. Choose an absolute directory owned by this user with mode 0700.`);
  }
}

// Set by pi-dish when it spawns this pi inside a tmux window (see lib/tmux.js).
// Written into the registry entry so the server can correlate the tmux spawn
// with the session it registers. Harmless (and undefined) otherwise.
const SPAWN_TOKEN = process.env.PI_DISH_SPAWN_TOKEN || null;

// tmux location for pi-dish's "Running in" display, stamped into the registry
// entry so even externally spawned sessions report it. Null outside tmux.
const TMUX_LOCATION = process.env.TMUX
  ? { socket: process.env.TMUX.split(",")[0], pane: process.env.TMUX_PANE || null }
  : null;

export const PI_EVENT_PROFILE = [
  "agent_start",
  "agent_end",
  "turn_start",
  "turn_end",
  "message_start",
  "message_update",
  "message_end",
  "tool_execution_start",
  "tool_execution_update",
  "tool_execution_end",
  // queue_update is deliberately NOT here: pi never routes it through the
  // extension runner (verified pi 0.80.3), so on("queue_update") never
  // fires. The real source is the AgentSession.subscribe() listener installed
  // in ensureSessionSubscription() through the Pi-private adapter.
  "auto_retry_start",
  "auto_retry_end",
  "extension_error",
  "extension_ui_request",
  "model_select",
  "thinking_level_select",
] as const;

// Conservative events shared by the known Pi-lineage public extension APIs.
// Pi-only lifecycle events are registered separately when its wrapper opts in.
export const PUBLIC_EVENT_PROFILE = [
  "agent_start",
  "agent_end",
  "turn_start",
  "turn_end",
  "message_start",
  "message_update",
  "message_end",
  "tool_execution_start",
  "tool_execution_update",
  "tool_execution_end",
  "extension_error",
  "extension_ui_request",
] as const;

// Listing and slash execution intentionally use different capability sources.
// This is not the socket-operation admission map or the upstream TUI catalog.
type EmulationGate = "runtime" | "descriptor" | "selfPrime";
type EmulatedBuiltin = {
  command: { readonly name: string; readonly description: string };
  capability?: string;
  listing: EmulationGate;
  execution: EmulationGate;
  requiresSideTurn?: boolean;
};
const EMULATED_BUILTINS: readonly EmulatedBuiltin[] = [
  { command: EMULATED_COMMAND_METADATA.compact, capability: "compact", listing: "runtime", execution: "runtime" },
  { command: EMULATED_COMMAND_METADATA.model, capability: "setModel", listing: "runtime", execution: "descriptor" },
  { command: EMULATED_COMMAND_METADATA.name, capability: "rename", listing: "runtime", execution: "descriptor" },
  { command: EMULATED_COMMAND_METADATA.thinking, capability: "setThinking", listing: "runtime", execution: "descriptor" },
  { command: EMULATED_COMMAND_METADATA.abort, capability: "abort", listing: "runtime", execution: "descriptor" },
  { command: EMULATED_COMMAND_METADATA.reload, listing: "selfPrime", execution: "selfPrime" },
  { command: EMULATED_COMMAND_METADATA.btw, capability: "sideChat", listing: "runtime", execution: "runtime", requiresSideTurn: true },
  { command: EMULATED_COMMAND_METADATA.login, capability: "login", listing: "runtime", execution: "runtime" },
];

export type SideChatTurnStatus = "running" | "complete" | "error" | "cancelled";
export type SideChatTurn = {
  id: string;
  question: string;
  answer: string;
  status: SideChatTurnStatus;
  error?: string;
  startedAt: number;
  updatedAt: number;
};
export type SideChat = { id: string; createdAt: number; turns: SideChatTurn[] };
// At most one side chat per bridge session, and at most one running turn —
// its last turn.
export type SideChatState = SideChat | null;

/**
 * One side-chat provider turn. `history` carries this chat's earlier COMPLETE
 * turns (oldest first) so a follow-up keeps its context; the turn itself is
 * ephemeral and never enters the session transcript.
 */
export interface SideTurnInput {
  question: string;
  history: ReadonlyArray<{ question: string; answer: string }>;
  conversationKey: string;
  signal: AbortSignal;
  onTextDelta: (delta: string) => void;
}
// Host-supplied provider turn (OMP: AgentSession.runEphemeralTurn, a TUI-only
// built-in its RPC/socket layer never dispatches). `sessionManager` is the
// bridge's ctx.sessionManager, identifying which host session to run against.
export type SideTurnRunner = (input: SideTurnInput, sessionManager: unknown) => Promise<string>;

// Prompt template argument substitution mirrors pi's prompt-templates.ts.
function parseCommandArgs(argsString: string): string[] {
  const args: string[] = [];
  let current = "";
  let inQuote: string | null = null;
  for (const char of argsString) {
    if (inQuote) {
      if (char === inQuote) inQuote = null;
      else current += char;
    } else if (char === '"' || char === "'") {
      inQuote = char;
    } else if (/\s/.test(char)) {
      if (current) { args.push(current); current = ""; }
    } else {
      current += char;
    }
  }
  if (current) args.push(current);
  return args;
}

function substituteArgs(content: string, args: string[]): string {
  const allArgs = args.join(" ");
  return content.replace(
    /\$\{(\d+):-([^}]*)\}|\$\{@:(\d+)(?::(\d+))?\}|\$(ARGUMENTS|@|\d+)/g,
    (_match, defaultNum, defaultValue, sliceStart, sliceLength, simple) => {
      if (defaultNum) {
        const value = args[parseInt(defaultNum, 10) - 1];
        return value ? value : defaultValue;
      }
      if (sliceStart) {
        let start = parseInt(sliceStart, 10) - 1;
        if (start < 0) start = 0;
        if (sliceLength) return args.slice(start, start + parseInt(sliceLength, 10)).join(" ");
        return args.slice(start).join(" ");
      }
      if (simple === "ARGUMENTS" || simple === "@") return allArgs;
      return args[parseInt(simple, 10) - 1] ?? "";
    },
  );
}

function stripFrontmatter(content: string): string {
  const match = content.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  return match ? content.slice(match[0].length) : content;
}

export type BridgeDescriptor = {
  harnessId: string;
  name: string;
  hostVersion: string;
  wrapperVersion: string;
  eventProfile: readonly string[];
  capabilities: Record<string, boolean>;
  piPrivate?: PiPrivateOperations;
  // Keyed by the bridge's ctx.sessionManager: one host process may run
  // several sessions (OMP's in-process subagents), and only the bridge's own
  // session may drive its widgets.
  nativeProjection?: {
    get: (sessionManager: unknown) => unknown;
    subscribe: (sessionManager: unknown, listener: (projection: unknown) => void) => (() => void);
  };
  // Fast mode (OMP's /fast priority and /ultrafast service tiers). `state` reads
  // the live session (registry, hello, get_state); `set` updates it for the
  // set_fast_mode command and reports the host's own refusal message.
  fastMode?: {
    state: (sessionManager: unknown) => FastModeBridgeState | null;
    set: (sessionManager: unknown, target: boolean | FastModeBridgeValue) => { ok: boolean; state: FastModeBridgeState | null; message?: string };
  };
  // OMP registers `^provider/model` mentions only inside the session's model
  // scope (its Alt+P picker: enabledModels, filtered by credentials) and
  // silently leaves every other selector as literal user text. `check` names
  // the selectors the host will not register so the bridge can refuse the send
  // instead of acknowledging inert text; `scope` feeds the model catalog so the
  // web picker offers the same models the TUI picker and mentions accept. Both
  // return null when the host session cannot be inspected (discovery-loaded
  // bridge without the wrapper's host import).
  modelMentions?: {
    check: (sessionManager: unknown, selectors: readonly string[]) => ModelMentionCheck | null;
    scope: (sessionManager: unknown) => unknown[] | null;
  };
  selfPrime?: boolean;
  piLifecycleEvents?: boolean;
  // OMP keeps one extension runner alive while /new, /resume, fork, and
  // /btw "branch to chat" replace the session underneath it (emitting
  // session_switch or session_branch). Other known hosts either replace the
  // runner or do not publish these events.
  sessionSwitchEvents?: boolean;
  publicCompactionEvents?: boolean;
  compactArgument?: (instructions: string) => unknown;
  // OMP permits branch()/navigateTree() only inside an extension command
  // handler. Socket requests are queued for an internal command to service.
  // Shortcuts get the same command context, so the service is also bound to a
  // key chord: pi-dish presses it rather than typing into the user's composer.
  treeCommandContext?: boolean;
  treeCommandAcquireTimeoutMs?: number;
  treeCommandOperationTimeoutMs?: number;
  // OMP stores subagents at `<parent>/<agent>.jsonl`. Their local agent
  // filename is not the globally unique session identity in the header.
  nestedSubsessions?: boolean;
  // A launch-specific wrapper can inject this value directly instead of
  // relying on an inherited environment variable.
  spawnToken?: string;
  // Accepted values for set_thinking_level / the /thinking command. Pi hosts
  // keep the default six; wrapper hosts pass their own vocabulary (OMP adds
  // max/auto). Individual models may support a subset — the host clamps.
  thinkingLevels?: readonly string[];
  // Wrapper hosts (OMP, …) embed pi's extension API, so the stock bridge from
  // the wrapper's user-extension directory also loads inside their processes
  // — where it must not register, because the wrapper's own dedicated bridge
  // owns the session and a second generic-pi claim shows it twice in pi-dish.
  standDownUnderForeignHost?: boolean;
  runSideTurn?: SideTurnRunner;
  // Remote /login: adapts the host's provider login to `auth` dialog steps.
  login?: LoginAdapter;
  // Host prompts the extension ui object never sees (OMP's cfg:// approval).
  // The live bridge hands over its racer on every event, null at shutdown.
  routeHostDialogs?: (race: HostDialogRace | null) => void;
  // Host parser for ui.formDialog HTML (OMP's ask tool): returns its
  // { sections, hidden } form model; without it the form stays TUI-only.
  parseForm?: (html: string) => unknown;
  // An assistant error the host never writes to its session file. The bridge
  // records it once the run ends with it, so the transcript shows why it stopped.
  unpersistedErrorTurn?: (message: unknown) => boolean;
};

// Identifying the OMP host from inside an extension, verified against bun
// 1.3.14 / OMP 17.3.0: execPath is bun, argv[1] is the global install's cli.js,
// the Symbol.for("omp.*") registry is not on globalThis yet, and PI_* env vars
// are plain-pi markers that pi also sets for children.
function foreignWrapperHost(): string | null {
  try {
    const entry = process.argv[1] || "";
    const base = path.basename(entry).replace(/\.exe$/, "").toLowerCase();
    if (process.versions.bun && (base === "omp" || entry.includes("@oh-my-pi/"))) return "omp";
    for (const sym of Object.getOwnPropertySymbols(globalThis)) {
      const key = Symbol.keyFor(sym);
      if (typeof key === "string" && key.startsWith("omp.")) return "omp";
    }
  } catch {}
  return null;
}

function deriveSessionIdentity(
  ctx: HostObject,
  descriptor: BridgeDescriptor,
): { sessionFile: string; sessionId: string; cwd: string } | null {
  const manager = ctx.sessionManager;
  const sessionFile = optionalHostCall(manager, "getSessionFile");
  if (typeof sessionFile !== "string" || !sessionFile || typeof ctx.cwd !== "string") return null; // ephemeral, skip

  // Normal sessions use their unique JSONL basename. pi-subagents-style
  // explicit <run-N>/session.jsonl files and OMP sibling-directory subagents
  // are exceptions: their basenames are generic/local agent handles, so use
  // the unique, path-safe header id when available.
  let sessionId = path.basename(sessionFile, ".jsonl");
  const nestedSubsession = descriptor.nestedSubsessions && fs.existsSync(`${path.dirname(sessionFile)}.jsonl`);
  if (sessionId === "session" || nestedSubsession) {
    const headerId = optionalHostCall(manager, "getSessionId");
    if (
      typeof headerId === "string" &&
      headerId.length > 0 &&
      headerId.length <= 200 &&
      /^[A-Za-z0-9._:-]+$/.test(headerId)
    ) {
      sessionId = headerId;
    }
  }
  return { sessionFile, sessionId, cwd: ctx.cwd };
}

function treeEntryText(content: unknown): string {
  return typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.filter((part: unknown) => field(part, "type") === "text").map((part: unknown) => field(part, "text")).join("")
      : "";
}

function treeEntryPreview(content: unknown, maxLength: number): string {
  return treeEntryText(content).replace(/[\n\t]/g, " ").trim().slice(0, maxLength);
}

function treeToolSummary(name: unknown, args: unknown): string {
  if (!isObject(args)) return "";
  if (name === "Bash" || name === "bash") return typeof args.command === "string" ? args.command.split("\n")[0].slice(0, 60) : "";
  if (typeof name === "string" && ["Read", "read", "Edit", "edit", "Write", "write"].includes(name)) return typeof args.path === "string" ? args.path : "";
  const key = Object.keys(args)[0];
  return key ? String(args[key]).slice(0, 40) : "";
}

// Public ReadonlySessionManager -> the compact tree shape consumed by the web
// modal. This intentionally uses only getTree/getEntries/getLeafId: OMP tree
// reads are safe in ordinary event/socket contexts, unlike tree mutations.
function serializeSessionTree(sessionManager: unknown) {
  if (!isHostMethod(field(sessionManager, "getTree")) ||
      !isHostMethod(field(sessionManager, "getEntries")) || !isHostMethod(field(sessionManager, "getLeafId"))) {
    throw new Error("tree read unavailable: host does not expose the ReadonlySessionManager tree API");
  }
  const tree = callHost(sessionManager, "getTree");
  const entries = callHost(sessionManager, "getEntries");
  const leafId = callHost(sessionManager, "getLeafId") ?? null;
  if (!Array.isArray(tree) || !Array.isArray(entries)) {
    throw new Error("tree read unavailable: host returned an invalid session tree");
  }

  const byId = new Map<string, HostObject>();
  for (const entry of entries) {
    if (isObject(entry) && typeof entry.id === "string") byId.set(entry.id, entry);
  }
  const activePathIds = collectActivePath(typeof leafId === "string" ? leafId : null, id => {
    const parent = byId.get(id)?.parentId;
    return typeof parent === "string" ? parent : null;
  });

  const nodes: Record<string, unknown>[] = [];
  walkBranchTree(tree, (node: unknown, depth) => {
    const entry = field(node, "entry");
    if (!isObject(node) || !isObject(entry) || typeof entry.id !== "string" || !entry.id || !Array.isArray(node.children)) {
      throw new Error("tree read unavailable: host returned an invalid tree node");
    }
    const result: Record<string, unknown> = {
      id: entry.id,
      parentId: entry.parentId ?? null,
      type: entry.type,
      timestamp: entry.timestamp,
      depth,
      active: activePathIds.has(entry.id),
      isLeaf: entry.id === leafId,
      label: node.label ?? null,
      childCount: node.children.length,
    };
    if (entry.type === "message") {
      const message = isObject(entry.message) ? entry.message : {};
      result.role = message.role;
      if (message.role === "user") {
        result.text = treeEntryPreview(stripVaultAttachmentsContext(treeEntryText(message.content)), 120);
      } else if (message.role === "assistant") {
        result.text = treeEntryPreview(message.content, 120);
        result.model = message.model;
        result.stopReason = message.stopReason;
        result.errorMessage = message.errorMessage;
        if (Array.isArray(message.content)) {
          result.toolCalls = message.content
            .filter((part: unknown): part is HostObject => isObject(part) && part.type === "toolCall")
            .map((part) => ({ id: part.id, name: part.name, args: treeToolSummary(part.name, part.arguments) }));
        }
      } else if (message.role === "toolResult") {
        result.toolName = message.toolName;
        result.toolCallId = message.toolCallId;
        result.isError = !!message.isError;
      }
    } else if (entry.type === "compaction") {
      result.tokensBefore = entry.tokensBefore;
    } else if (entry.type === "model_change") {
      const ref = typeof entry.model === "string" ? entry.model : "";
      const slash = ref.indexOf("/");
      result.modelId = entry.modelId ?? (slash >= 0 ? ref.slice(slash + 1) : ref);
      result.provider = entry.provider ?? (slash >= 0 ? ref.slice(0, slash) : undefined);
    } else if (entry.type === "branch_summary") {
      result.summary = String(entry.summary || "").slice(0, 120);
    }
    nodes.push(result);
    return node.children;
  });
  return { nodes, leafId, activePathIds: [...activePathIds] };
}

export function createBridge(descriptor: BridgeDescriptor) {
 return function (pi: unknown) {
  if (!isObject(pi) || !isHostMethod(pi.on) || !isHostMethod(pi.registerCommand)) {
    throw new Error("pi-dish bridge needs a host with on and registerCommand");
  }
  const on = (name: string, handler: (event: HostObject, ctx: HostObject) => void | Promise<void>) => {
    callHost(pi, "on", name, (event: unknown, ctx: unknown) => {
      if (!isObject(ctx)) throw new Error("host supplied an invalid extension context");
      return handler(isObject(event) ? event : {}, ctx);
    });
  };
  const registerCommand = (name: string, options: {
    description?: string;
    handler: (args: string, ctx: HostObject) => void | Promise<void>;
  }) => {
    callHost(pi, "registerCommand", name, {
      ...options,
      handler: (args: unknown, ctx: unknown) => {
        if (typeof args !== "string" || !isObject(ctx)) throw new Error("host supplied an invalid command context");
        return options.handler(args, ctx);
      },
    });
  };
  // The stock bridge rides along inside wrapper hosts that embed pi's
  // extension API (OMP autoloads its user-extension directory). Their
  // dedicated bridges own those sessions; a second generic-pi registration
  // would double-book the session in pi-dish.
  if (descriptor.standDownUnderForeignHost) {
    const foreign = foreignWrapperHost();
    if (foreign) {
      try {
        process.stderr.write(`[pi-dish-bridge] ${foreign} wrapper host detected — the stock Pi bridge stays inactive; the ${foreign} bridge owns this session.\n`);
      } catch {}
      return;
    }
  }
  // Validate/create before claiming the duplicate-load sentinel. A corrected
  // environment followed by /reload must not be blocked by a failed claim.
  ensureSocketDirectory();

  // Two bridge copies loaded into one pi process (e.g. a stale copied install
  // alongside the repo symlink) would each unlink and re-bind the same session
  // socket — whichever loads last wins, and a stale winner silently downgrades
  // the protocol. First load claims the process; pi's /reload emits
  // session_shutdown before re-evaluating extensions, which releases the claim.
  const LOAD_SENTINEL = Symbol.for(`pi-dish-bridge.loaded.${descriptor.harnessId}`);
  const g = globalThis as { [key: symbol]: unknown };
  const effectiveSpawnToken: string | null = descriptor.spawnToken ?? SPAWN_TOKEN ?? null;
  if (g[LOAD_SENTINEL]) {
    try {
      process.stderr.write("[pi-dish-bridge] duplicate bridge extension load detected — this copy stays inactive. Remove the extra pi-dish-bridge install.\n");
    } catch {}
    return;
  }
  g[LOAD_SENTINEL] = true;

  fs.mkdirSync(REGISTRY_DIR, { recursive: true });

  // Session-control methods (ctx.navigateTree, ctx.reload, …) exist only on
  // command contexts, which events never get. A command context stays valid
  // until the runner is replaced, so every bridge command stashes its ctx for
  // socket handlers to reuse. RPC sessions prime remotely through pi's command
  // executor; TUI sessions use the captured AgentSession self-prime below. OMP's
  // sendUserMessage() bypasses command handling, so pi-dish queues the
  // operation and presses the service shortcut in the tmux pane.
  let commandCtx: HostObject | null = null;
  function stashCommandCtx(ctx: HostObject) {
    if (ctx && typeof ctx.navigateTree === "function") commandCtx = ctx;
  }

  const TREE_SERVICE_COMMAND = "dish-tree-service";
  // A keypress cannot disturb the composer, unlike typing the command name into
  // a pane holding a draft. F12 with every modifier is inert and tmux-encodable;
  // pi-dish reads the chord from the registry.
  const TREE_SERVICE_SHORTCUT = "ctrl+alt+shift+f12";
  // Null until the host accepts the registration — the registry entry only
  // advertises a chord pi-dish can actually press.
  let treeServiceShortcut: string | null = null;
  type TreeOperationResult = { editorText?: string; leafId: unknown };
  type PendingTreeOperation = {
    kind: "navigate" | "branch";
    targetId: string;
    summarize: boolean;
    editorText?: string;
    resolve: (value: TreeOperationResult) => void;
    reject: (error: Error) => void;
    acquireTimer: ReturnType<typeof setTimeout> | undefined;
    settled: boolean;
  };
  const pendingTreeOperations: PendingTreeOperation[] = [];
  const activeTreeOperations = new Set<PendingTreeOperation>();
  let treeServiceRunning = false;

  function rejectTreeOperation(operation: PendingTreeOperation, error: Error) {
    if (operation.settled) return;
    operation.settled = true;
    clearTimeout(operation.acquireTimer);
    activeTreeOperations.delete(operation);
    const index = pendingTreeOperations.indexOf(operation);
    if (index >= 0) pendingTreeOperations.splice(index, 1);
    operation.reject(error);
  }

  async function runTreeOperationInCommand(operation: PendingTreeOperation, ctx: HostObject): Promise<TreeOperationResult> {
    const operationName = operation.kind === "branch" ? "tree branch" : "tree navigation";
    const method = operation.kind === "branch" ? ctx.branch : ctx.navigateTree;
    if (!isHostMethod(method)) {
      capabilities.treeNavigation = false;
      writeRegistry();
      throw new Error(`${operationName} unavailable: host command context does not expose ${operation.kind === "branch" ? "branch" : "navigateTree"}`);
    }
    // Fire before BridgeSession's 180s request deadline so callers receive
    // this operation-specific error rather than a generic socket timeout.
    const timeoutMs = descriptor.treeCommandOperationTimeoutMs ?? 170000;
    let timer: ReturnType<typeof setTimeout>;
    try {
      const call = operation.kind === "branch"
        ? Promise.resolve(method.call(ctx, operation.targetId))
        : Promise.resolve(method.call(ctx, operation.targetId, { summarize: operation.summarize }));
      const result = await Promise.race([
        call,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`${operationName} timed out after ${timeoutMs}ms`)), timeoutMs);
        }),
      ]);
      if (field(result, "cancelled")) {
        throw new Error(`${operationName} cancelled by ${descriptor.name}`);
      }
      refreshContextUsage(ctx);
      writeRegistry();
      let tree;
      try { tree = serializeSessionTree(ctx.sessionManager); } catch {}
      return { editorText: operation.editorText, leafId: tree?.leafId ?? null };
    } finally {
      clearTimeout(timer!);
    }
  }

  async function servicePendingTreeOperations(ctx: HostObject) {
    // HTTP requests and tmux-triggered command handlers can overlap. Keep
    // mutations strictly serialized; the first command handler drains work
    // queued for later handlers too.
    if (treeServiceRunning) return;
    treeServiceRunning = true;
    try {
      while (pendingTreeOperations.length) {
        const operation = pendingTreeOperations.shift()!;
        if (operation.settled) continue;
        clearTimeout(operation.acquireTimer);
        activeTreeOperations.add(operation);
        try {
          const result = await runTreeOperationInCommand(operation, ctx);
          if (!operation.settled) {
            operation.settled = true;
            activeTreeOperations.delete(operation);
            operation.resolve(result);
          }
        } catch (error: unknown) {
          if (!operation.settled) {
            operation.settled = true;
            activeTreeOperations.delete(operation);
            operation.reject(error instanceof Error ? error : new Error(String(error)));
          }
        }
      }
    } finally {
      treeServiceRunning = false;
    }
  }

  function queueTreeOperation(kind: "navigate" | "branch", targetId: string, summarize: boolean, editorText?: string) {
    return new Promise<TreeOperationResult>((resolve, reject) => {
      const acquireTimeoutMs = descriptor.treeCommandAcquireTimeoutMs ?? 5000;
      const operationName = kind === "branch" ? "tree branch" : "tree navigation";
      const operation: PendingTreeOperation = {
        kind, targetId, summarize, editorText, resolve, reject,
        acquireTimer: undefined,
        settled: false,
      };
      operation.acquireTimer = setTimeout(() => {
        rejectTreeOperation(operation, new Error(`${operationName} command context acquisition timed out after ${acquireTimeoutMs}ms`));
      }, acquireTimeoutMs);
      pendingTreeOperations.push(operation);
    });
  }

  // The captured AgentSession's own prompt() executes extension commands with a
  // fresh command context, so running /dish-prime through it stashes that ctx
  // without the user typing in the TUI. Feature-detected: no session, no prime.
  async function acquireCommandCtx(): Promise<void> {
    if (commandCtx) return;
    if (!descriptor.selfPrime) return;
    const prime = descriptor.piPrivate?.captureCommand("/dish-prime");
    if (!prime) return;
    try { await prime(); } catch {}
  }

  registerCommand("dish-prime", {
    description: "Enable pi-dish remote session control (tree navigation)",
    handler: async (_args: string, ctx: HostObject) => {
      stashCommandCtx(ctx);
    },
  });

  if (descriptor.treeCommandContext) {
    registerCommand(TREE_SERVICE_COMMAND, {
      // OMP has no public hidden-command flag. Keep this out of the bridge's
      // command listing below and give it no user-facing description. Kept
      // for hosts whose shortcut registration is unavailable (and for manual
      // recovery); the shortcut below is the trigger pi-dish actually uses.
      handler: async (_args: string, ctx: HostObject) => {
        await servicePendingTreeOperations(ctx);
      },
    });
    // Feature-detected: upstream Pi's ExtensionAPI has no registerShortcut,
    // and only a host that hands shortcut handlers a command context can
    // service navigation this way. Advertised through the registry so the
    // server presses the chord instead of typing the command name.
    if ("registerShortcut" in pi && typeof pi.registerShortcut === "function") {
      callHost(pi, "registerShortcut", TREE_SERVICE_SHORTCUT, {
        description: "pi-dish remote tree navigation service",
        // Invoked without await by the host: servicePendingTreeOperations
        // settles every operation itself and never rejects.
        handler: (ctx: unknown) => {
          if (isObject(ctx)) void servicePendingTreeOperations(ctx);
        },
      });
      treeServiceShortcut = TREE_SERVICE_SHORTCUT;
    }
  }

  // Reload entrypoint: RPC sessions can invoke this via a plain `prompt`
  // command ("/dish-reload"); TUI sessions cannot (see commandCtx above).
  registerCommand("dish-reload", {
    description: "Reload extensions, skills, and prompt templates (pi-dish)",
    handler: async (_args: string, ctx: HostObject) => {
      await callHost(ctx, "reload");
    },
  });

  // Bulk reload enters a real command context and checks safety there, not
  // when the server queued it. Never type into the user's TUI draft.
  let guardedReloadReply: ((success: boolean, data?: unknown, error?: string) => void) | null = null;
  registerCommand("dish-bounce-reload", {
    description: "Reload an idle agent for pi-dish maintenance",
    handler: async (_args, ctx) => {
      const reply = guardedReloadReply;
      guardedReloadReply = null;
      if (!reply) return;
      const state = lifecycleSnapshot(ctx);
      if (turnInProgress || compacting || state.idle !== true ||
          state.pendingMessages !== false || state.pendingDialogs ||
          state.backgroundWork !== false) {
        reply(false, undefined, "Agent is no longer safely idle; reload was not started.");
        return;
      }
      reply(true, { info: "Reload dispatched" });
      await callHost(ctx, "reload");
    },
  });

  // Manual recovery/debug: re-broadcast current widget/status state to
  // connected pi-dish clients (and re-check socket ownership). Usable from
  // the TUI and from the web composer (run_command → executeSlashCommand).
  registerCommand("dish-push", {
    description: "Re-broadcast extension UI state to pi-dish clients (pi-dish)",
    handler: async (_args: string, ctx: HostObject) => {
      stashCommandCtx(ctx);
      const r = forcePushExtensionUI();
      try { callHost(ctx.ui, "notify", `pi-dish: pushed ${r.widgets} widget(s), ${r.statuses} status(es) to ${r.clients} client(s)`, "info"); } catch {}
    },
  });

  let server: net.Server | null = null;
  let socketReady = false;
  let socketPath: string | null = null;
  let registryPath: string | null = null;
  let sessionId: string | null = null;
  let sessionFile: string | null = null;
  // The transcript clients were last told about (hello/session_start or session_switch).
  let announcedSessionFile: string | null = null;
  let cwd: string | null = null;
  const clients = new Set<net.Socket>();
  const wrappedUIs = new Map<Record<string, unknown>, Map<string, { original: unknown; wrapped: unknown }>>();
  const UI_METHOD_WRAPPER = Symbol("pi-dish-ui-method-wrapper");

  // OMP hands every extension handler a fresh Proxy over the shared UI object:
  // reading proxy.method yields a new delegate, so wrapping ordinary property
  // access stacks layers until the stack overflows (most visibly in ask). Own
  // property descriptors pass through and expose the stable target method.
  function underlyingUIMethod(ui: Record<string, unknown>, name: string): unknown {
    try {
      const property = Reflect.getOwnPropertyDescriptor(ui, name);
      if (property && "value" in property) return property.value;
    } catch {}
    return ui[name];
  }

  // OMP 19.4 hands each extension Object.create(sharedUI, { setWidget }) so its
  // widgets stay its own. Assigning on that view would shadow the method for
  // this extension only, while tools (ask's formDialog, approve) read the shared
  // object. Wrap the nearest object owning the method as a data property; the
  // extension's own setWidget is its own and is wrapped there.
  function uiMethodOwner(ui: Record<string, unknown>, name: string): Record<string, unknown> {
    try {
      for (let owner: object | null = ui; owner; owner = Reflect.getPrototypeOf(owner)) {
        const property = Reflect.getOwnPropertyDescriptor(owner, name);
        if (property) return "value" in property ? owner as Record<string, unknown> : ui;
      }
    } catch {}
    return ui;
  }

  function installUIWrapper(
    view: Record<string, unknown>,
    name: string,
    build: (original: HostMethod) => HostMethod,
  ): void {
    const ui = uiMethodOwner(view, name);
    const original = underlyingUIMethod(ui, name);
    if (!isHostMethod(original) || field(original, UI_METHOD_WRAPPER)) return;
    const wrapped = build(original);
    Object.defineProperty(wrapped, UI_METHOD_WRAPPER, { value: true });
    try { ui[name] = wrapped; } catch { return; }
    if (underlyingUIMethod(ui, name) !== wrapped) return;
    let methods = wrappedUIs.get(ui);
    if (!methods) {
      methods = new Map();
      wrappedUIs.set(ui, methods);
    }
    methods.set(name, { original, wrapped });
  }
  // A wrapper may opt into an operation that is absent on an older host.
  // Resolve that claim against the live public context before registration;
  // alternative hosts must fail closed rather than throwing at extension load.
  // followUpIfBusy: `prompt` takes deliverAs "followUpIfBusy" and answers whether the host admitted it.
  // switchFirst: no destination projection precedes its session_switch (pd-tzro).
  const capabilities: Record<string, boolean> = { ...descriptor.capabilities, guardedReload: descriptor.selfPrime === true, followUpIfBusy: true, switchFirst: true };

  function emulationAvailable(builtin: EmulatedBuiltin, phase: "listing" | "execution"): boolean {
    if (builtin.requiresSideTurn && !descriptor.runSideTurn) return false;
    const source = builtin[phase];
    if (source === "selfPrime") return !!descriptor.selfPrime;
    const available = source === "runtime" ? capabilities : descriptor.capabilities;
    return !!(builtin.capability && available[builtin.capability]);
  }

  let turnInProgress = false;
  // Compaction has no active turn (turn_start never fires), yet pi has aborted
  // the agent and is rewriting its message list — a prompt sent now would start
  // a concurrent turn and race that rewrite. Gate sends while compacting and
  // replay them once it finishes. pi emits an extension event only on success
  // (session_compact), never on failure/cancel, so a stuck timer is the net
  // that keeps a failed compaction from swallowing every later prompt.
  let compacting = false;
  let compactionStuckTimer: ReturnType<typeof setTimeout> | null = null;
  // Distinguishes compaction episodes so a stale resolution probe from one
  // /compact can never release the gate a newer compaction raised.
  let compactionGeneration = 0;
  const compactionQueue: UserContent[] = [];
  const COMPACTION_STUCK_MS = 6 * 60 * 1000;
  // Pending sends waiting for the host to admit them (sendToHost).
  const admissionWaiters = new Set<() => void>();
  // Pre-flight refusals (sign-in, model) settle well inside this; a slower
  // OAuth refresh or MCP warm-up falls back to the public API's "delivered".
  const PROMPT_ADMISSION_MS = 10_000;
  // True once ensureSessionSubscription() is listening to the AgentSession's
  // real compaction_start/compaction_end events. While live, those drive the
  // gate and the wire broadcasts; the session_before_compact/session_compact
  // extension handlers below then skip their own broadcasts instead of
  // double-reporting. (The extension pair stays as the fallback for the rare
  // uncaptured session — nothing has called prompt/subscribe since load.)
  let compactionEventsLive = false;

  // Steering/follow-up queue mirrored from Pi's private event subscription.
  // Prefer the adapter's live snapshot; lastQueue remains the fallback.
  let lastQueue: { steering: string[]; followUp: string[] } = { steering: [], followUp: [] };
  let queueUnsub: (() => void) | null = null;
  let nativeProjectionUnsub: (() => void) | null = null;
  let nativeProjectionOwner: unknown = null;
  let modelId: string | null = null;
  let contextUsage: ContextUsage | null = null;
  let sessionName: string | null = null;
  let lastCtx: HostObject | null = null;

  // Dialog requests waiting for a remote (web) answer. id -> resolve(raw response)
  const pendingDialogs = new Map<string, (resp: unknown) => void>();

  function formatModel(model: unknown): string | null {
    if (!model) return null;
    if (typeof model === "string") return model;
    const provider = field(model, "provider");
    const id = field(model, "id") ?? field(model, "modelId");
    return provider && id ? `${provider}/${id}` : null;
  }

  async function resolveModel(ref: string): Promise<HostModel | null> {
    if (!lastCtx) return null;
    const slashIdx = ref.indexOf("/");
    const provider = slashIdx > 0 ? ref.slice(0, slashIdx) : null;
    const id = slashIdx > 0 ? ref.slice(slashIdx + 1) : ref;
    const available = hostModels(await callHost(lastCtx.modelRegistry, "getAvailable"));
    return available.find((m) => provider ? (m.provider === provider && m.id === id) : m.id === id)
      ?? available.find((m) => formatModel(m) === ref)
      // Loose fallback so "/model fable" works like the TUI's fuzzy picker.
      ?? available.find((m) => m.id.includes(id))
      ?? null;
  }

  function refreshModel(ctx?: HostObject | null) {
    const model = formatModel(ctx?.model ?? lastCtx?.model);
    if (model) modelId = model;
  }

  function refreshContextUsage(ctx?: HostObject | null) {
    const c = ctx ?? lastCtx;
    if (!c) return;
    try {
      const usage = callHost(c, "getContextUsage");
      if (isContextUsage(usage)) contextUsage = usage;
    } catch {}
  }

  let lastSyncedTmuxTitle: string | null = null;
  function syncTmuxTitle(title: string | null): void {
    if (process.env.PI_DISH_NO_TMUX_TITLE === "1" || !title || !TMUX_LOCATION?.socket || !TMUX_LOCATION?.pane) return;
    const sanitized = String(title).replace(/[\r\n\t]+/g, " ").trim().slice(0, 80);
    if (!sanitized || sanitized === lastSyncedTmuxTitle) return;
    lastSyncedTmuxTitle = sanitized;
    const sessionSafe = sanitized.replace(/[.:\s]+/g, "-").replace(/[^a-zA-Z0-9_-]+/g, "").slice(0, 48);
    try {
      cp.execFile("tmux", ["-S", TMUX_LOCATION.socket, "rename-window", "-t", TMUX_LOCATION.pane, sanitized], { timeout: 2000 }, () => {});
      cp.execFile("tmux", ["-S", TMUX_LOCATION.socket, "select-pane", "-t", TMUX_LOCATION.pane, "-T", sanitized], { timeout: 2000 }, () => {});
      if (sessionSafe) {
        cp.execFile("tmux", ["-S", TMUX_LOCATION.socket, "rename-session", "-t", TMUX_LOCATION.pane, sessionSafe], { timeout: 2000 }, () => {});
      }
    } catch {}
  }

  const uiState = {
    widgets: new Map<string, UIRequest>(),
    statuses: new Map<string, UIRequest>(),
    title: null as UIRequest | null,
    editorText: null as UIRequest | null,
  };

  function broadcast(obj: unknown) {
    const line = JSON.stringify(obj) + "\n";
    for (const c of clients) {
      try { c.write(line); } catch {}
    }
  }

  // Bound cumulative worker snapshots before JSON serialization and socket writes.
  const toolEvents = createToolEventStream((event, data) => broadcast({ type: "event", event, data }));

  function emitTo(sock: net.Socket, obj: unknown) {
    try { sock.write(JSON.stringify(obj) + "\n"); } catch {}
  }

  // Current queue as clients should see it: pi's steering/follow-up queues
  // (live read when the instance is captured, else the mirrored fallback) plus
  // any messages we're holding through compaction — a send during compaction
  // should be just as visible and cancellable as a real queued one.
  function mergedQueue(): { steering: string[]; followUp: string[] } {
    const queue = descriptor.piPrivate?.readQueue() ?? {
      steering: [...lastQueue.steering],
      followUp: [...lastQueue.followUp],
    };
    for (const entry of compactionQueue) queue.followUp.push(treeEntryText(entry));
    return queue;
  }

  function broadcastQueue(): void {
    broadcast({ type: "event", event: "queue_update", data: mergedQueue() });
  }

  // Side chat: an asynchronous, multi-turn /btw replacement.
  // The provider turn is ephemeral: it never enters the transcript and its
  // answer only ever reaches socket/SSE clients. State lives here so a reload
  // or a second device replays the same chat through stateSnapshot/hello.
  let sideChat: SideChatState = null;
  // Identity of the turn currently allowed to publish. A cancelled, replaced,
  // closed or switched-away turn fails this check, so a late completion can
  // never overwrite newer state.
  let sideTurn: { chatId: string; turnId: string; controller: AbortController } | null = null;

  function broadcastSideChat(): void {
    broadcast({ type: "event", event: "side_chat", data: { sideChat } });
  }

  function currentSideChat(chatId: unknown): SideChat | null {
    return typeof chatId === "string" && sideChat && sideChat.id === chatId ? sideChat : null;
  }

  function sideChatTurnOf(chat: SideChat | null, turnId: string): SideChatTurn | undefined {
    return chat?.turns.find(turn => turn.id === turnId);
  }

  function abortSideTurn(): void {
    if (!sideTurn) return;
    const { controller } = sideTurn;
    sideTurn = null;
    try { controller.abort(); } catch {}
  }

  // Clear the chat and any running turn. `notify` broadcasts the empty state;
  // shutdown clears sockets instead, so it passes false.
  function clearSideChat(notify: boolean): void {
    const hadState = sideChat !== null || sideTurn !== null;
    abortSideTurn();
    sideChat = null;
    if (notify && hadState) broadcastSideChat();
  }

  async function runSideChatTurn(chatId: string, turnId: string, question: string): Promise<void> {
    const chat = currentSideChat(chatId);
    const runner = descriptor.runSideTurn;
    if (!chat || !runner) return;
    const turn = sideChatTurnOf(chat, turnId);
    if (!turn || turn.status !== "running") return;
    // Earlier complete turns only: the running turn is always the last one,
    // so no answer of theirs can still be streaming into the history.
    const history = chat.turns
      .filter(earlier => earlier.id !== turnId && earlier.status === "complete")
      .map(earlier => ({ question: earlier.question, answer: earlier.answer }));
    const controller = new AbortController();
    sideTurn = { chatId, turnId, controller };
    const isCurrent = () => sideTurn?.chatId === chatId && sideTurn.turnId === turnId;
    try {
      const answer = await runner({
        question,
        history,
        conversationKey: `side:${chatId}`,
        signal: controller.signal,
        onTextDelta: (delta: string) => {
          if (!isCurrent() || typeof delta !== "string" || !delta) return;
          const live = sideChatTurnOf(currentSideChat(chatId), turnId);
          if (!live || live.status !== "running") return;
          live.answer += delta;
          live.updatedAt = Date.now();
          broadcast({ type: "event", event: "side_chat_delta", data: { chatId, turnId, delta } });
        },
      }, field(lastCtx, "sessionManager"));
      if (!isCurrent()) return;
      sideTurn = null;
      const settled = sideChatTurnOf(currentSideChat(chatId), turnId);
      if (!settled) return;
      const finalAnswer = typeof answer === "string" ? answer : String(answer ?? "");
      // The runner's reply is authoritative (deltas may have been missed);
      // keep the accumulated text when a host returns nothing extra.
      if (finalAnswer) settled.answer = finalAnswer;
      settled.status = "complete";
      settled.updatedAt = Date.now();
      broadcastSideChat();
    } catch (e: unknown) {
      if (!isCurrent()) return;
      sideTurn = null;
      const failed = sideChatTurnOf(currentSideChat(chatId), turnId);
      if (!failed) return;
      failed.status = "error";
      failed.error = errorText(e);
      failed.updatedAt = Date.now();
      broadcastSideChat();
    }
  }

  // `/btw <q>` and side_chat_ask share this entry point. Returns an error
  // string for refused requests; on success the turn runs asynchronously and
  // the response carries the fresh snapshot.
  function askSideChat(question: unknown, chatId?: unknown): { ok: true } | { ok: false; error: string } {
    const text = typeof question === "string" ? question.trim() : "";
    if (!text) return { ok: false, error: "usage: /btw <question>" };
    if (!descriptor.runSideTurn) {
      return { ok: false, error: `/${EMULATED_COMMAND_METADATA.btw.name} is unavailable in the ${descriptor.name} public bridge profile.` };
    }
    let chat: SideChat;
    if (chatId === undefined || chatId === null || chatId === "") {
      // A new ask starts a new chat; any previous chat/turn is discarded.
      abortSideTurn();
      chat = { id: crypto.randomUUID(), createdAt: Date.now(), turns: [] };
      sideChat = chat;
    } else {
      const existing = currentSideChat(chatId);
      if (!existing) return { ok: false, error: "That side chat was closed." };
      if (existing.turns.some(turn => turn.status === "running")) {
        return { ok: false, error: "The side chat is still answering; stop it or wait." };
      }
      chat = existing;
    }
    const now = Date.now();
    const turn: SideChatTurn = {
      id: crypto.randomUUID(), question: text, answer: "", status: "running", startedAt: now, updatedAt: now,
    };
    chat.turns.push(turn);
    broadcastSideChat();
    // Deferred one microtask so the response frame leaves before the first
    // provider delta; the turn itself never blocks the socket request.
    queueMicrotask(() => { void runSideChatTurn(chat.id, turn.id, text); });
    return { ok: true };
  }

  function cancelSideChat(chatId: unknown): void {
    const chat = currentSideChat(chatId);
    if (!chat) return;
    if (!sideTurn || sideTurn.chatId !== chat.id) return;
    const turn = sideChatTurnOf(chat, sideTurn.turnId);
    abortSideTurn();
    if (turn && turn.status === "running") {
      turn.status = "cancelled";
      turn.updatedAt = Date.now();
    }
    broadcastSideChat();
  }

  function closeSideChat(chatId: unknown): void {
    const chat = currentSideChat(chatId);
    if (!chat) return;
    abortSideTurn();
    sideChat = null;
    broadcastSideChat();
  }

  // Subscribe to the live AgentSession's event stream once, lazily: two event
  // families never reach the extension runner. queue_update carries the
  // steering/follow-up queues; compaction_start/compaction_end also fire on
  // failure or abort, so the send gate releases without waiting out its timer.
  function ensureSessionSubscription(): void {
    if (queueUnsub) return;
    try {
      const unsub = descriptor.piPrivate?.subscribe((value: unknown) => {
        if (!isObject(value)) return;
        const event = value;
        if (event?.type === "queue_update") {
          lastQueue = {
            steering: Array.isArray(event.steering) ? [...stringArray(event.steering)] : [],
            followUp: Array.isArray(event.followUp) ? [...stringArray(event.followUp)] : [],
          };
          broadcastQueue();
        } else if (event?.type === "agent_end") {
          // The private stream adds willRetry, omitted by Pi's public event.
          recoveryObserver.event("agent_end", event);
        } else if (event?.type === "compaction_start") {
          beginCompaction();
          broadcast({ type: "event", event: "compaction_start", data: { reason: event.reason } });
        } else if (event?.type === "compaction_end") {
          const r = isObject(event.result) ? event.result : null;
          broadcast({
            type: "event",
            event: "compaction_end",
            data: {
              reason: event.reason,
              aborted: !!event.aborted,
              willRetry: !!event.willRetry,
              errorMessage: event.errorMessage,
              result: r ? { tokensBefore: r.tokensBefore, estimatedTokensAfter: r.estimatedTokensAfter } : undefined,
            },
          });
          // Manual compaction emits this inside compact(), before its finally
          // reconnects the agent — defer the gate release so flushed prompts
          // don't start a turn mid-reconnect.
          const observer = recoveryObserver;
          setTimeout(() => {
            if (observer === recoveryObserver) endCompaction(event);
          }, 0);
        }
      });
      if (unsub) {
        queueUnsub = unsub;
        compactionEventsLive = true;
      }
    } catch (e) {
      try { process.stderr.write(`[pi-dish-bridge] session subscription failed: ${e}\n`); } catch {}
    }
  }

  function emitExtensionUIRequest(req: UIRequest) {
    if (!req?.id) req.id = crypto.randomUUID();

    if (req.method === "setWidget") {
      // Extensions re-set widgets on every internal tick (pi-processes does it
      // per output line) — don't rebroadcast content clients already have.
      const key = stringValue(req.widgetKey) || "default";
      if (req.widgetLines === undefined || (Array.isArray(req.widgetLines) && req.widgetLines.length === 0)) {
        if (!uiState.widgets.delete(key)) return;
      } else {
        const prev = uiState.widgets.get(key);
        if (prev && prev.widgetPlacement === req.widgetPlacement &&
            JSON.stringify(prev.widgetLines) === JSON.stringify(req.widgetLines)) return;
        uiState.widgets.set(key, req);
      }
    } else if (req.method === "setStatus") {
      const key = stringValue(req.statusKey) || "default";
      if (!req.statusText) {
        if (!uiState.statuses.delete(key)) return;
      } else {
        if (uiState.statuses.get(key)?.statusText === req.statusText) return;
        uiState.statuses.set(key, req);
      }
    } else if (req.method === "setTitle") {
      uiState.title = req;
      if (typeof req.title === "string") syncTmuxTitle(req.title);
    } else if (req.method === "set_editor_text") {
      uiState.editorText = req;
    }

    broadcast({ type: "event", event: "extension_ui_request", data: req });
    // Widget ticks are the only regular activity on an idle session — probe
    // (throttled) here too, or a socket stolen by a stale bridge copy stays
    // stolen until the next agent turn.
    ensureSocketOwnership();
  }

  function renderNativeTodoLines(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    const lines: string[] = [];
    const markerByStatus: Record<string, string> = {
      pending: "[ ]",
      in_progress: "[>]",
      completed: "[x]",
      abandoned: "[-]",
      blocked: "[!]",
    };
    for (const phaseValue of value) {
      const phase = asRecord(phaseValue);
      if (!phase || typeof phase.name !== "string" || !Array.isArray(phase.tasks)) continue;
      const tasks = phase.tasks.map(asRecord).filter((task): task is Record<string, unknown> => task !== null);
      const closed = tasks.filter(task => task.status === "completed" || task.status === "abandoned").length;
      lines.push(`${phase.name}  ${closed}/${tasks.length}`);
      for (const task of tasks) {
        if (typeof task.content !== "string") continue;
        const status = typeof task.status === "string" ? task.status : "pending";
        const blocker = status === "blocked" && typeof task.blocker === "string" ? ` — ${task.blocker}` : "";
        lines.push(`  ${markerByStatus[status] ?? "[ ]"} ${task.content}${blocker}`);
      }
    }
    return lines;
  }

  // Last projected todo-render state for PI_DISH_BRIDGE_DEBUG logging.
  let debugTodoProjection: { signature: string; count: number } | null = null;

  function projectNativeState(value: unknown): void {
    const projection = asRecord(value) ?? {};
    const todoLines = renderNativeTodoLines(projection.todos);
    if (DEBUG_PROJECTION_LOG) {
      const signature = JSON.stringify(todoLines);
      if (!debugTodoProjection || debugTodoProjection.signature !== signature) {
        const from = debugTodoProjection ? String(debugTodoProjection.count) : "init";
        const raw = Array.isArray(projection.todos) ? String(projection.todos.length) : "non-array";
        const sample = todoLines[0] ? ` first=${JSON.stringify(todoLines[0].slice(0, 60))}` : "";
        debugProjection(
          `[${new Date().toISOString()}] todo projection ${from} -> ${todoLines.length} lines (raw todos: ${raw})${todoLines.length ? "" : " CLEAR"}${sample} pid=${process.pid}`);
        debugTodoProjection = { signature, count: todoLines.length };
      }
    }
    emitExtensionUIRequest({
      method: "setWidget",
      widgetKey: "Todos",
      widgetLines: todoLines,
      widgetPlacement: "aboveEditor",
    });

    const plan = asRecord(projection.planMode);
    const planText = plan?.enabled === true
      ? `Plan mode${typeof plan.workflow === "string" ? ` · ${plan.workflow}` : ""}`
      : undefined;
    emitExtensionUIRequest({ method: "setStatus", statusKey: "planmode", statusText: planText });

    const prewalk = asRecord(projection.prewalk);
    const target = asRecord(prewalk?.target);
    const targetName = target && typeof target.provider === "string" && typeof target.id === "string"
      ? `${target.provider}/${target.id}` : null;
    const thinking = typeof prewalk?.thinkingLevel === "string" ? ` · ${prewalk.thinkingLevel}` : "";
    emitExtensionUIRequest({
      method: "setStatus",
      statusKey: "prewalk",
      statusText: targetName ? `Prewalk → ${targetName}${thinking}` : undefined,
    });

    emitExtensionUIRequest({ method: "setStatus", statusKey: "goal", statusText: renderGoalStatus(projection.goal) });
    emitExtensionUIRequest({ method: "setStatus", statusKey: "advisor", statusText: renderAdvisorStatus(projection.advisor) });
  }

  // Goal mode: one terse line, cleared once the goal is finished or dropped —
  // a completed goal is history, not status. Projection values arrive as
  // untrusted unknowns, so every field is checked before it is read.
  function renderGoalStatus(value: unknown): string | undefined {
    const state = asRecord(value);
    if (state?.enabled !== true) return undefined;
    const goal = asRecord(state.goal);
    if (!goal) return undefined;
    const status = typeof goal.status === "string" ? goal.status : "active";
    if (status === "complete" || status === "dropped") return undefined;
    const objective = typeof goal.objective === "string" ? goal.objective.replace(/\s+/g, " ").trim() : "";
    const label = objective.length > 60 ? `${objective.slice(0, 59)}…` : (objective || "goal");
    const paused = status === "paused" ? " · paused" : "";
    const budget = typeof goal.tokenBudget === "number" && Number.isFinite(goal.tokenBudget) && goal.tokenBudget > 0
      ? ` · ${formatCompactCount(goal.tokensUsed)}/${formatCompactCount(goal.tokenBudget)} tok`
      : "";
    return `Goal · ${label}${paused}${budget}`;
  }

  // Advisor: on/off plus the one failure mode worth a status line — configured
  // but with no model resolved, where nothing is actually watching.
  function renderAdvisorStatus(value: unknown): string | undefined {
    const advisor = asRecord(value);
    if (advisor?.enabled !== true) return undefined;
    if (advisor.active !== true) return "Advisor · no model";
    const overview = asRecord(advisor.overview);
    const count = Array.isArray(overview?.advisors) ? overview.advisors.length : 0;
    return count > 1 ? `Advisor on · ${count} advisors` : "Advisor on";
  }

  function formatCompactCount(value: unknown): string {
    const count = typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;
    if (count < 1000) return String(Math.round(count));
    const scaled = count < 1_000_000 ? count / 1000 : count / 1_000_000;
    return `${scaled.toFixed(1).replace(/\.0$/, "")}${count < 1_000_000 ? "K" : "M"}`;
  }

  function refreshNativeProjection(): void {
    const owner = field(lastCtx, "sessionManager");
    // A session switch may hand the bridge a different SessionManager.
    if (owner !== nativeProjectionOwner) return attachNativeProjection();
    try { projectNativeState(descriptor.nativeProjection?.get(owner)); } catch {}
  }

  function attachNativeProjection(): void {
    if (nativeProjectionUnsub) {
      try { nativeProjectionUnsub(); } catch {}
      nativeProjectionUnsub = null;
    }
    if (!descriptor.nativeProjection) return;
    nativeProjectionOwner = field(lastCtx, "sessionManager");
    try {
      // A store change can land before or while the bridge adopts a switch
      // (registry construction reads host state). Only the identity clients
      // were last told about may project; the switch handler re-projects
      // after announcing the new one (pd-tzro).
      nativeProjectionUnsub = descriptor.nativeProjection.subscribe(nativeProjectionOwner, (value: unknown) => {
        if ((optionalHostCall(nativeProjectionOwner, "getSessionFile") ?? null) === announcedSessionFile) projectNativeState(value);
      });
    } catch {}
    refreshNativeProjection();
  }

  // Re-broadcast current UI state to connected clients on demand. The
  // `forced` flag tells the pi-dish server to bypass its per-connection
  // content dedup — without it an unchanged widget would be swallowed.
  // Deliberately skips editorText: force-replacing what someone is typing
  // in the web composer is worse than a stale draft.
  function forcePushExtensionUI(): { widgets: number; statuses: number; clients: number } {
    ensureSocketOwnership();
    let widgets = 0;
    let statuses = 0;
    for (const req of uiState.widgets.values()) {
      broadcast({ type: "event", event: "extension_ui_request", data: { ...req, forced: true } });
      widgets++;
    }
    for (const req of uiState.statuses.values()) {
      broadcast({ type: "event", event: "extension_ui_request", data: { ...req, forced: true } });
      statuses++;
    }
    if (uiState.title) broadcast({ type: "event", event: "extension_ui_request", data: { ...uiState.title, forced: true } });
    return { widgets, statuses, clients: clients.size };
  }

  function replayExtensionUI(sock: net.Socket) {
    for (const req of uiState.widgets.values()) emitTo(sock, { type: "event", event: "extension_ui_request", data: req });
    for (const req of uiState.statuses.values()) emitTo(sock, { type: "event", event: "extension_ui_request", data: req });
    if (uiState.title) emitTo(sock, { type: "event", event: "extension_ui_request", data: uiState.title });
    if (uiState.editorText) emitTo(sock, { type: "event", event: "extension_ui_request", data: uiState.editorText });
    // Replay any dialogs still waiting so a freshly connected client can answer them.
    for (const id of pendingDialogs.keys()) {
      const req = dialogRequests.get(id);
      if (req) emitTo(sock, { type: "event", event: "extension_ui_request", data: req });
    }
  }

  // Keep the original request payload for replay to late-joining clients.
  const dialogRequests = new Map<string, UIRequest>();
  // Pending dialogs that hold the agent until answered; any of them sets the
  // registry's askPending (sidebar badge, "waits for an answer" push).
  const agentDialogs = new Set<string>();
  // True while a bridged dialog opens its local presentation. A host dialog
  // primitive reached from inside it is the same prompt, already on the web.
  let openingDialog = false;

  // Broadcast the request and race the local TUI dialog against a remote
  // answer from a connected pi-dish client. Whichever side answers first wins;
  // the loser's result is discarded, and aborting the dismiss signal tears down
  // a still-visible local dialog after a remote answer.
  function raceDialog(
    req: UIRequest,
    mapResponse: (response: unknown) => unknown,
    openLocal: (dismiss: AbortSignal) => unknown,
    blocksAgent: boolean,
  ): Promise<unknown> {
    const id = crypto.randomUUID();
    req.id = id;
    const dismiss = new AbortController();
    let settled = false;
    const settle = (source: string) => {
      if (settled) return;
      settled = true;
      dismiss.abort();
      pendingDialogs.delete(id);
      dialogRequests.delete(id);
      if (agentDialogs.delete(id)) writeRegistry();
      broadcast({ type: "event", event: "extension_ui_resolved", data: { id, source } });
    };
    const remote = new Promise<unknown>((resolve) => {
      pendingDialogs.set(id, (response: unknown) => resolve(mapResponse(response)));
    });
    dialogRequests.set(id, req);
    // Both notifications are needed: the registry entry drives the catalog's
    // askPending flag without a socket client, and the broadcast delivers the
    // request to connected pi-dish clients so the dialog renders.
    if (blocksAgent) {
      agentDialogs.add(id);
      writeRegistry();
    }
    try { emitExtensionUIRequest(req); } catch {}
    let local: unknown;
    const outer = openingDialog;
    openingDialog = true;
    try {
      local = openLocal(dismiss.signal);
    } catch (error) {
      settle("tui-error");
      throw error;
    } finally {
      openingDialog = outer;
    }
    return Promise.race([
      Promise.resolve(local).then(
        (value) => { settle("tui"); return value; },
        (error) => { settle("tui-error"); throw error; },
      ),
      remote.then((value) => { settle("web"); return value; }),
    ]);
  }

  // Host prompts reached outside the extension ui object all wait on the user
  // for the agent (OMP's cfg:// approval and report consent).
  const raceHostDialog: HostDialogRace = (req, mapResponse, openLocal) =>
    openingDialog ? openLocal(null) : raceDialog(req, mapResponse, openLocal, true);

  const valueResponse = (response: unknown) => (field(response, "cancelled") ? undefined : field(response, "value"));

  function wrapExtensionUI(ctx?: HostObject | null) {
    descriptor.routeHostDialogs?.(raceHostDialog);
    const ui = ctx?.ui;
    if (!isObject(ui)) return;

    const wrapFireAndForget = (name: string, makeReq: (...args: unknown[]) => UIRequest) => {
      installUIWrapper(ui, name, original => function (this: unknown, ...args: unknown[]) {
        const ret = original.apply(this, args);
        try { emitExtensionUIRequest(makeReq(...args)); } catch {}
        return ret;
      });
    };

    wrapFireAndForget("notify", (message: unknown, type?: unknown) => ({ method: "notify", message, notifyType: type }));
    wrapFireAndForget("setStatus", (key: unknown, text?: unknown) => ({ method: "setStatus", statusKey: key, statusText: text }));
    wrapFireAndForget("setTitle", (title: unknown) => ({ method: "setTitle", title }));
    wrapFireAndForget("setEditorText", (text: unknown) => ({ method: "set_editor_text", text }));
    wrapFireAndForget("pasteToEditor", (text: unknown) => ({ method: "set_editor_text", text }));

    installUIWrapper(ui, "setWidget", originalSetWidget => function (this: unknown, key: unknown, content: unknown, options?: unknown) {
      const ret = Reflect.apply(originalSetWidget, this, arguments);
      try {
        if (content === undefined || Array.isArray(content)) {
          emitExtensionUIRequest({
            method: "setWidget",
            widgetKey: key,
            widgetLines: content,
            widgetPlacement: field(options, "placement"),
          });
        }
      } catch {}
      return ret;
    });

    // OMP's native ask tool uses the same shared UI context as extensions but
    // prefers the richer askDialog primitive. Intercept it directly so the web
    // can answer the native tool without reducing multi-question forms to a
    // sequence of lossy select dialogs.
    installUIWrapper(ui, "askDialog", originalAskDialog => function (this: unknown, questions: unknown, options?: unknown) {
      return raceDialog(
        { method: "ask", questions, timeout: field(options, "timeout") },
        valueResponse,
        dismiss => Reflect.apply(originalAskDialog, this, [questions, withDismissSignal(options, dismiss)]),
        true,
      );
    });

    // OMP's tool-approval prompt: the web offers the host's own choices and
    // maps the picked label back to its answer; dismissing denies.
    installUIWrapper(ui, "approve", originalApprove => function (this: unknown, prompt: unknown, options?: unknown) {
      const choices = approvalChoices(prompt);
      return raceDialog(
        { method: "select", ...dialogText(field(prompt, "full")), options: choices.map(choice => choice.label), timeout: field(options, "timeout") },
        response => field(response, "cancelled") ? "deny" : choices.find(choice => choice.label === field(response, "value"))?.answer ?? "deny",
        dismiss => Reflect.apply(originalApprove, this, [prompt, withDismissSignal(options, dismiss)]),
        true,
      );
    });

    // OMP's ask tool (18.18.3+) sends one HTML form. The host's own parser
    // reduces it to sections and fields the web renders natively, so the web
    // submits the same data shape as the TUI dialog; an unparsable form stays
    // TUI-only rather than reaching the browser as raw markup.
    const parseForm = descriptor.parseForm;
    if (parseForm) installUIWrapper(ui, "formDialog", originalFormDialog => function (this: unknown, html: unknown, options?: unknown) {
      const openLocal = (dismiss: AbortSignal | null) =>
        Reflect.apply(originalFormDialog, this, [html, dismiss ? withDismissSignal(options, dismiss) : options]);
      let form: unknown = null;
      try { if (typeof html === "string") form = parseForm(html); } catch {}
      if (!Array.isArray(field(form, "sections"))) return openLocal(null);
      return raceDialog(
        { method: "form", sections: field(form, "sections"), hidden: field(form, "hidden"), timeout: field(options, "timeout") },
        (response) => {
          const data = field(field(response, "value"), "data");
          return !field(response, "cancelled") && asRecord(data) ? { data } : undefined;
        },
        openLocal,
        true,
      );
    });

    // select/confirm/input/editor all take their options object at args[2].
    const wrapDialog = (
      name: string,
      makeReq: (...args: unknown[]) => UIRequest,
      mapResponse: (resp: unknown) => unknown,
    ) => {
      installUIWrapper(ui, name, original => function (this: unknown, ...args: unknown[]) {
        return raceDialog(makeReq(...args), mapResponse, (dismiss) => {
          args[2] = withDismissSignal(args[2], dismiss);
          return original.apply(this, args);
        }, false);
      });
    };

    wrapDialog("select", (title: unknown, options: unknown, opts?: unknown) => ({ method: "select", title, options, timeout: field(opts, "timeout") }), valueResponse);
    wrapDialog("confirm", (title: unknown, message: unknown, opts?: unknown) => ({ method: "confirm", title, message, timeout: field(opts, "timeout") }), (resp) => (field(resp, "cancelled") ? false : !!field(resp, "confirmed")));
    wrapDialog("input", (title: unknown, placeholder?: unknown, opts?: unknown) => ({ method: "input", title, placeholder, timeout: field(opts, "timeout") }), valueResponse);
    wrapDialog("editor", (title: unknown, prefill?: unknown) => ({ method: "editor", title, prefill }), valueResponse);
  }

  // Remote /login steps are ordinary pending dialogs (replayed, reconciled,
  // cancelled on shutdown) that the login flow opens and retires itself.
  const loginController = descriptor.login ? createLoginController({
    open(req, onResponse) {
      pendingDialogs.set(req.id, onResponse);
      dialogRequests.set(req.id, req);
      writeRegistry();
      emitExtensionUIRequest(req);
    },
    close(id, source) {
      pendingDialogs.delete(id);
      dialogRequests.delete(id);
      writeRegistry();
      broadcast({ type: "event", event: "extension_ui_resolved", data: { id, source } });
    },
    notify(message, type) {
      // pi-dish started the login, so tell pi-dish directly (OMP 18.11:
      // notify through the stored session_start context never arrived).
      emitExtensionUIRequest({ method: "notify", message, notifyType: type });
    },
  }, descriptor.login) : null;

  // Callers invoke this on every turn/message/model event; skip the disk
  // write when nothing but the timestamp would change (message_end fires per
  // assistant message and usually only moves contextUsage).
  let lastRegistrySig: string | null = null;

  // A bridge copy predating the load sentinel unlinks and re-binds our socket
  // once, at its session_start. Detect it by matching the hello's instanceId
  // (an inode check cannot work: listen() completes asynchronously). Runs from
  // writeRegistry, and the old copy never re-checks, so one reclaim lasts.
  const instanceId = crypto.randomUUID();
  let recoverySuppressedByWrapper = false;
  function makeRecoveryObserver() {
    return createSessionObserver({
      waitsForSettled: !!descriptor.piLifecycleEvents,
      // All extension factories run before session_start. A dedicated wrapper
      // owns observations even when its host also loaded the stock Pi bridge.
      canWrite: () => {
        if (descriptor.harnessId === "pi" && g[Symbol.for("pi-dish-bridge.loaded.omp")]) {
          recoverySuppressedByWrapper = true;
        }
        return !recoverySuppressedByWrapper;
      },
      snapshot: () => {
        if (!sessionId || !sessionFile || !cwd) return null;
        // An embedded OMP subagent never owns an independently recoverable
        // process. Keep its transcript out even if a host loads extensions in it.
        if (descriptor.nestedSubsessions && fs.existsSync(`${path.dirname(sessionFile)}.jsonl`)) return null;
        return {
          harnessId: descriptor.harnessId, nativeSessionId: sessionId,
          sessionFile, cwd, name: sessionName, model: modelId,
          thinkingLevel: getThinkingLevel(), pid: process.pid,
          startTime: PROCESS_START_TIME, instanceId,
        };
      },
    });
  }
  let recoveryObserver = makeRecoveryObserver();
  let ownershipProbe = false;
  let lastOwnershipProbe = 0;

  function bindSocket() {
    if (!socketPath) return;
    try { fs.unlinkSync(socketPath); } catch {}
    socketReady = false;
    const nextServer = net.createServer(handleClient);
    server = nextServer;
    nextServer.on("error", (e) => {
      if (server === nextServer) socketReady = false;
      // best effort: log to stderr
      try { process.stderr.write(`[pi-dish-bridge] server error: ${e}\n`); } catch {}
    });
    nextServer.listen(socketPath, () => {
      if (server !== nextServer) return;
      socketReady = true;
      try { fs.chmodSync(socketPath!, 0o600); } catch {}
      // A registry entry is a liveness claim. Publish it only after bind has
      // created the socket, or an immediate server scan can prune the entry in
      // the listen()/writeRegistry race.
      writeRegistry();
    });
  }

  function ensureSocketOwnership() {
    if (!server || !server.listening || !socketPath || ownershipProbe) return;
    if (Date.now() - lastOwnershipProbe < 5000) return;
    ownershipProbe = true;
    lastOwnershipProbe = Date.now();
    const probePath = socketPath;
    const probe = net.connect(probePath);
    let buf = "";
    let settled = false;
    const done = (owned: boolean) => {
      if (settled) return;
      settled = true;
      ownershipProbe = false;
      try { probe.destroy(); } catch {}
      // Session may have shut down or moved while the probe was in flight.
      if (owned || !server || socketPath !== probePath) return;
      try {
        process.stderr.write("[pi-dish-bridge] session socket was re-bound by another bridge instance — reclaiming. Remove duplicate pi-dish-bridge installs.\n");
      } catch {}
      try { server.close(); } catch {}
      bindSocket();
    };
    probe.on("data", (chunk) => {
      buf += chunk.toString("utf-8");
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      try { done(field(JSON.parse(buf.slice(0, nl)), "instanceId") === instanceId); } catch { done(false); }
    });
    probe.on("error", () => done(false)); // path unlinked/dead → rebind
    probe.setTimeout(2000, () => done(true)); // unresponsive: don't fight it
  }

  function writeRegistry() {
    if (!sessionId || !registryPath || !sessionFile || !socketReady) return;
    ensureSocketOwnership();
    const entry = {
      protocolVersion: 2,
      wrapper: {
        harnessId: descriptor.harnessId, name: descriptor.name,
        hostVersion: descriptor.hostVersion, wrapperVersion: descriptor.wrapperVersion,
        eventProfile: descriptor.eventProfile,
      },
      harnessId: descriptor.harnessId,
      bridgeInstanceId: instanceId,
      nativeSessionId: sessionId,
      recoveryObservation: true,
      waitsForSettled: !!descriptor.piLifecycleEvents,
      capabilities,
      sessionId,
      sessionFile,
      cwd,
      pid: process.pid,
      ...(PROCESS_START_TIME ? { startTime: PROCESS_START_TIME } : {}),
      instanceId,
      socketPath,
      name: sessionName,
      model: modelId,
      contextUsage,
      fastMode: fastModeState(),
      thinkingLevel: getThinkingLevel(),
      turnInProgress,
      askPending: agentDialogs.size > 0,
      spawnToken: effectiveSpawnToken,
      tmux: TMUX_LOCATION,
      treeServiceShortcut,
    };
    const sig = JSON.stringify(entry);
    if (sig === lastRegistrySig) return;
    try {
      // Readers authorize lifecycle operations from this file while event
      // handlers refresh it. Atomic replacement prevents a transient partial
      // JSON read from being cached as "Session not active".
      replaceFile(registryPath, JSON.stringify({ ...entry, updatedAt: new Date().toISOString() }, null, 2));
      lastRegistrySig = sig;
    } catch (e) {
      // best effort
    }
  }

  function cleanup() {
    toolEvents.clear();
    clearSideChat(false);
    recoveryObserver.dispose();
    for (const [id, resolve] of pendingDialogs) {
      try { resolve({ cancelled: true }); } catch {}
      broadcast({ type: "event", event: "extension_ui_resolved", data: { id, source: "shutdown" } });
    }
    for (const [ui, methods] of wrappedUIs) {
      for (const [name, method] of methods) {
        if (underlyingUIMethod(ui, name) === method.wrapped) ui[name] = method.original;
      }
    }
    descriptor.routeHostDialogs?.(null);
    wrappedUIs.clear();
    for (const c of clients) { try { c.destroy(); } catch {} }
    clients.clear();
    if (server) { try { server.close(); } catch {} server = null; }
    socketReady = false;
    ownershipProbe = false;
    lastOwnershipProbe = 0;
    if (socketPath) { try { fs.unlinkSync(socketPath); } catch {} }
    if (registryPath) { try { fs.unlinkSync(registryPath); } catch {} }
    socketPath = null;
    registryPath = null;
    sessionId = null;
    sessionFile = null;
    cwd = null;
    commandCtx = null;
    for (const operation of [...pendingTreeOperations]) {
      rejectTreeOperation(operation, new Error("tree operation cancelled: session shut down"));
    }
    for (const operation of [...activeTreeOperations]) {
      rejectTreeOperation(operation, new Error("tree operation cancelled: session shut down"));
    }
    turnInProgress = false;
    if (compactionStuckTimer) { clearTimeout(compactionStuckTimer); compactionStuckTimer = null; }
    compacting = false;
    compactionQueue.length = 0;
    if (queueUnsub) { try { queueUnsub(); } catch {} queueUnsub = null; }
    if (nativeProjectionUnsub) { try { nativeProjectionUnsub(); } catch {} nativeProjectionUnsub = null; }
    nativeProjectionOwner = null;
    compactionEventsLive = false;
    lastQueue = { steering: [], followUp: [] };
    contextUsage = null;
    lastRegistrySig = null;
    pendingDialogs.clear();
    dialogRequests.clear();
    uiState.widgets.clear();
    uiState.statuses.clear();
    uiState.title = null;
    uiState.editorText = null;
    // Release the duplicate-load claim so /reload's re-evaluation can bind.
    g[LOAD_SENTINEL] = false;
  }

  function getThinkingLevel(): string | null {
    try { return stringValue(callHost(pi, "getThinkingLevel")) ?? null; } catch { return null; }
  }

  function lifecycleSnapshot(ctx: unknown = lastCtx) {
    const readBoolean = (name: "isIdle" | "hasPendingMessages"): boolean | null => {
      try {
        if (!ctx || typeof ctx !== "object" || !(name in ctx)) return null;
        const method: unknown = Reflect.get(ctx, name);
        if (typeof method !== "function") return null;
        const value: unknown = Reflect.apply(method, ctx, []);
        return typeof value === "boolean" ? value : null;
      } catch { return null; }
    };
    let backgroundWork: boolean | null = descriptor.harnessId === "pi" ? false : null;
    if (descriptor.harnessId === "omp" && ctx && typeof ctx === "object" &&
        "getAsyncJobSnapshot" in ctx && typeof ctx.getAsyncJobSnapshot === "function") {
      try {
        const jobs: unknown = Reflect.apply(ctx.getAsyncJobSnapshot, ctx, []);
        // OMP explicitly returns null when this session has no job manager.
        if (jobs === null) backgroundWork = false;
        else if (jobs && typeof jobs === "object" && "delivery" in jobs && "running" in jobs) {
          const delivery = jobs.delivery;
          if (Array.isArray(jobs.running) && delivery && typeof delivery === "object" &&
              "queued" in delivery && typeof delivery.queued === "number" &&
              Number.isSafeInteger(delivery.queued) && delivery.queued >= 0 &&
              "delivering" in delivery && typeof delivery.delivering === "boolean" &&
              "pendingJobIds" in delivery && Array.isArray(delivery.pendingJobIds)) {
            backgroundWork = jobs.running.length > 0 || delivery.queued > 0 ||
              delivery.delivering || delivery.pendingJobIds.length > 0;
          }
        }
      } catch {}
    }
    return {
      idle: readBoolean("isIdle"),
      pendingMessages: compactionQueue.length > 0 ? true : readBoolean("hasPendingMessages"),
      pendingDialogs: pendingDialogs.size,
      backgroundWork,
    };
  }
  // Fresh read every time: the registry and snapshot must never serve a
  // stale tier after a TUI /fast flip.
  function fastModeState(): FastModeBridgeState | null {
    return descriptor.fastMode?.state(field(lastCtx, "sessionManager")) ?? null;
  }


  function stateSnapshot() {
    return {
      protocolVersion: 2,
      wrapper: {
        harnessId: descriptor.harnessId, name: descriptor.name,
        hostVersion: descriptor.hostVersion, wrapperVersion: descriptor.wrapperVersion,
        eventProfile: descriptor.eventProfile,
      },
      harnessId: descriptor.harnessId,
      bridgeInstanceId: instanceId,
      nativeSessionId: sessionId,
      waitsForSettled: !!descriptor.piLifecycleEvents,
      capabilities,
      sessionId,
      sessionFile,
      socketPath,
      cwd,
      turnInProgress,
      compacting,
      model: modelId,
      contextUsage,
      fastMode: fastModeState(),
      thinkingLevel: getThinkingLevel(),
      name: sessionName,
      pid: process.pid,
      ...(PROCESS_START_TIME ? { startTime: PROCESS_START_TIME } : {}),
      spawnToken: effectiveSpawnToken,
      queue: mergedQueue(),
      lifecycle: lifecycleSnapshot(),
      sideChat,
    };
  }

  function handleClient(sock: net.Socket) {
    clients.add(sock);
    sock.on("close", () => clients.delete(sock));
    sock.on("error", () => {});

    let buf = "";
    sock.on("data", async (chunk) => {
      buf += chunk.toString("utf-8");
      let idx: number;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        if (!line.trim()) continue;
        try {
          const cmd: unknown = JSON.parse(line);
          await handleCommand(cmd, sock);
        } catch (e: unknown) {
          try {
            sock.write(JSON.stringify({
              type: "response",
              id: null,
              success: false,
              error: errorText(e),
            }) + "\n");
          } catch {}
        }
      }
    });

    ensureSessionSubscription();
    emitTo(sock, { type: "hello", instanceId, ...stateSnapshot() });
    replayExtensionUI(sock);
  }

  /**
   * Execute a slash command remotely. Supports:
   * - Emulated built-ins: /compact, /model, /name, /thinking, /abort, /btw
   * - Skills (/skill:name args): expanded like pi does, sent as a user message
   * - Prompt templates: expanded with arg substitution, sent as a user message
   * - Extension commands: NOT supported (pi's extension API has no way to
   *   invoke another extension's command handler) — returns a clear error.
   */
  async function executeSlashCommand(text: string, deliverAs?: unknown): Promise<{ ok: boolean; error?: string; info?: string }> {
    const spaceIdx = text.indexOf(" ");
    const name = (spaceIdx === -1 ? text.slice(1) : text.slice(1, spaceIdx)).trim();
    const args = spaceIdx === -1 ? "" : text.slice(spaceIdx + 1).trim();
    const builtin = EMULATED_BUILTINS.find(entry => entry.command.name === name);
    if (builtin && !emulationAvailable(builtin, "execution")) {
      return { ok: false, error: `/${name} is unavailable in the ${descriptor.name} public bridge profile.` };
    }

    if (name === "btw") {
      // Same entry point as side_chat_ask: the answer streams through the
      // side_chat events, so this request returns as soon as the turn starts.
      const asked = askSideChat(args);
      return asked.ok ? { ok: true, info: "Asked in side chat" } : { ok: false, error: asked.error };
    }
    if (name === "login") {
      if (!loginController || !lastCtx) {
        return { ok: false, error: `/${name} is unavailable in the ${descriptor.name} public bridge profile.` };
      }
      return loginController.start(lastCtx, args);
    }
    if (name === "compact") {
      if (!lastCtx) return { ok: false, error: "no active context" };
      // pi's compact() starts by aborting the agent and rewriting its message
      // list — triggered while a compaction (auto or manual) is already
      // running, the two race that rewrite and corrupt the session. Refuse
      // instead; isCompacting is pi's own authoritative flag (it also covers
      // branch summarization, which the same race applies to).
      if (compacting || descriptor.piPrivate?.isCompacting()) {
        return { ok: false, error: "Compaction already in progress — wait for it to finish." };
      }
      // Raise the gate before the async events land so two rapid /compact
      // sends can't both get past the check above.
      beginCompaction();
      // ctx.compact() is fire-and-forget and returns void (pi >= 0.80);
      // outcome arrives via the AgentSession compaction events (or the
      // session_before_compact/session_compact fallback below). Older pi
      // returned a promise — report a rejection so the client isn't stuck.
      const attempt = compactionGeneration;
      try {
        const argument = args
          ? (descriptor.compactArgument?.(args) ?? { customInstructions: args })
          : undefined;
        const invocation = callHost(lastCtx, "compact", argument);
        // OMP resolves this promise on success or failure but reports failures
        // only to its TUI, and "nothing to compact" throws before any extension
        // event. Success emits session_compact first, so a gate still up shortly
        // after resolution means the host swallowed a failure: release it.
        optionalHostCall(invocation, "then", () => {
          setTimeout(() => {
            if (!compacting || attempt !== compactionGeneration) return;
            console.error("[pi-dish-bridge] compact settled without a compaction event; treating as host-reported failure");
            broadcast({ type: "event", event: "compaction_end", data: { reason: "manual", errorMessage: "The harness finished without compacting (it may have refused, e.g. session too small); check the harness terminal for details." } });
            endCompaction();
          }, 1000);
        });
        optionalHostCall(invocation, "catch", (e: unknown) => {
            console.error("[pi-dish-bridge] compact failed:", errorText(e));
            // With the session subscription live the AgentSession's own
            // compaction_end (errorMessage) already reported and released.
            if (!compactionEventsLive) {
              broadcast({ type: "event", event: "compaction_end", data: { reason: "manual", errorMessage: errorText(e) } });
            }
            endCompaction();
          });
      } catch (e: unknown) {
        // Synchronous throw: compaction never started — drop the gate we
        // raised optimistically or it would swallow sends until the net.
        endCompaction();
        return { ok: false, error: errorText(e) };
      }
      return { ok: true, info: "Compaction started" };
    }
    if (name === "dish-push") {
      if (!descriptor.capabilities.extensionUI) {
        return { ok: false, error: `/${name} is unavailable in the ${descriptor.name} public bridge profile.` };
      }
      const r = forcePushExtensionUI();
      return { ok: true, info: `Re-broadcast ${r.widgets} widget(s), ${r.statuses} status(es) to ${r.clients} client(s)` };
    }
    if (name === "abort") {
      if (!lastCtx) return { ok: false, error: "no active context" };
      descriptor.piPrivate?.abortCompactionIfRunning(compacting);
      optionalHostCall(callHost(lastCtx, "abort"), "catch", (e: unknown) => console.error("[pi-dish-bridge] abort failed:", errorText(e)));
      return { ok: true, info: "Aborted" };
    }
    if (name === "model") {
      if (!args) return { ok: false, error: "usage: /model <provider/model-id>" };
      const model = await resolveModel(args);
      if (!model) return { ok: false, error: `model not found: ${args}` };
      const ok = await callHost(pi, "setModel", model);
      if (ok) {
        modelId = formatModel(model) ?? modelId;
        refreshContextUsage();
        writeRegistry();
        return { ok: true, info: `Model set to ${modelId}` };
      }
      return { ok: false, error: `no API key for ${formatModel(model)}` };
    }
    if (name === "name") {
      if (!args) return { ok: false, error: "usage: /name <session name>" };
      await callHost(pi, "setSessionName", args);
      sessionName = args;
      syncTmuxTitle(sessionName);
      writeRegistry();
      return { ok: true, info: `Session renamed` };
    }
    if (name === "thinking") {
      const levels = descriptor.thinkingLevels ?? PI_EMULATED_THINKING_LEVELS;
      if (!levels.includes(args)) return { ok: false, error: `usage: /thinking <${levels.join("|")}>` };
      // Runtime-validated against the host's own vocabulary just above;
      // wrapper hosts accept levels pi's ThinkingLevel union doesn't name.
      callHost(pi, "setThinkingLevel", args);
      writeRegistry();
      return { ok: true, info: `Thinking level: ${args}` };
    }

    if (name === "reload") {
      // ctx.reload() lives on command contexts only, so the captured session's
      // prompt() runs /dish-reload to get one. Fire-and-forget: reload tears
      // this module down. Deferred a beat, or the teardown outruns the
      // run_command response and the server reports a closed socket.
      const reload = descriptor.piPrivate?.captureCommand("/dish-reload");
      if (!reload) {
        return { ok: false, error: "pi's extension API can't trigger /reload on this session remotely — run /reload in the TUI." };
      }
      setTimeout(() => {
        optionalHostCall(reload(), "catch", (e: unknown) => console.error("[pi-dish-bridge] reload failed:", errorText(e)));
      }, 50);
      return { ok: true, info: "Reload started" };
    }

    const commands = hostCommands(pi);
    const skillCmd = commands.find((c) => c.source === "skill" && c.name === name);
    if (skillCmd) {
      if (!descriptor.capabilities.prompt) {
        return { ok: false, error: `/${name} cannot send a prompt in the ${descriptor.name} public bridge profile.` };
      }
      const filePath = stringValue(field(skillCmd.sourceInfo, "path"));
      if (!filePath) return { ok: false, error: `skill file not found for /${name}` };
      let body: string;
      try {
        body = stripFrontmatter(fs.readFileSync(filePath, "utf-8")).trim();
      } catch (e: unknown) {
        return { ok: false, error: `failed to read skill: ${errorText(e)}` };
      }
      const baseDir = stringValue(field(skillCmd.sourceInfo, "baseDir")) || path.dirname(filePath);
      const skillName = name.startsWith("skill:") ? name.slice(6) : name;
      const skillBlock = `<skill name="${skillName}" location="${filePath}">\nReferences are relative to ${baseDir}.\n\n${body}\n</skill>`;
      const expanded = args ? `${skillBlock}\n\n${args}` : skillBlock;
      const { queued } = await deliverUserMessage(expanded, deliverAs);
      return { ok: true, info: queued ? "Queued until compaction finishes" : undefined };
    }

    const promptCmd = commands.find((c) => c.source === "prompt" && c.name === name);
    if (promptCmd) {
      if (!descriptor.capabilities.prompt) {
        return { ok: false, error: `/${name} cannot send a prompt in the ${descriptor.name} public bridge profile.` };
      }
      const filePath = stringValue(field(promptCmd.sourceInfo, "path"));
      if (!filePath) return { ok: false, error: `template file not found for /${name}` };
      let content: string;
      try {
        content = stripFrontmatter(fs.readFileSync(filePath, "utf-8"));
      } catch (e: unknown) {
        return { ok: false, error: `failed to read template: ${errorText(e)}` };
      }
      const expanded = substituteArgs(content, parseCommandArgs(args));
      const { queued } = await deliverUserMessage(expanded, deliverAs);
      return { ok: true, info: queued ? "Queued until compaction finishes" : undefined };
    }

    const extCmd = commands.find((c) => c.source === "extension" && c.name === name);
    if (extCmd) {
      return { ok: false, error: `/${name} is an extension command — pi's extension API can't invoke it remotely. Run it in the TUI.` };
    }

    return { ok: false, error: `unknown or unsupported command: /${name}` };
  }

  // Text-only messages stay plain strings; attachments become a content
  // array in pi-ai's TextContent/ImageContent shape. Returns null when the
  // command carries neither text nor a usable image.
  function buildUserContent(cmd: HostObject): UserContent | null {
    const text = typeof cmd?.message === "string" ? cmd.message : "";
    const images = (Array.isArray(cmd?.images) ? cmd.images : []).filter(
      (i: unknown): i is { data: string; mimeType: string } => isObject(i) && typeof i.data === "string" && !!i.data && typeof i.mimeType === "string",
    );
    if (!images.length) return text || null;
    const content: Exclude<UserContent, string> = [];
    if (text) content.push({ type: "text", text });
    for (const i of images) content.push({ type: "image", data: i.data, mimeType: i.mimeType });
    return content;
  }

  // "followUpIfBusy" (pi-dish's form answers) is decided here, at admission,
  // from the host's own turn state: a follow-up mid-turn, else a prompt. An
  // idle OMP drains a queued follow-up only after an assistant or tool tail.
  function deliverAsOptions(deliverAs?: unknown): DeliveryOptions {
    if (deliverAs === "steer" || deliverAs === "followUp") return { deliverAs };
    if (deliverAs === "followUpIfBusy") return turnInProgress ? { deliverAs: "followUp" } : {};
    if (turnInProgress) return { deliverAs: "steer" };
    return {};
  }

  // Single chokepoint for user-message sends: buffer while compacting, else
  // hand off to pi with the usual mid-turn steer default. Reports whether the
  // message was queued (buffered here) and whether the host was seen to admit it.
  async function deliverUserMessage(content: UserContent, deliverAs?: unknown): Promise<{ queued: boolean; admitted: boolean }> {
    let delivery = deliverAsOptions(deliverAs);
    const mentions = descriptor.harnessId === "omp" ? modelMentionSelectors(content) : [];
    if (mentions.length) {
      // OMP expands ^model only in prompt(). An omitted deliverAs reaches it
      // with streamingBehavior "steer" (the TUI's own steer path); an explicit
      // deliverAs, compaction buffering and follow-ups bypass the expansion.
      // Never acknowledge a mention that would arrive as inert literal text.
      if (compacting) throw new Error("OMP model mentions cannot wait for compaction; send this prompt after compaction finishes");
      if (delivery?.deliverAs === "followUp") {
        throw new Error("OMP model mentions cannot be queued as follow-ups; steer or send this prompt after the current turn finishes");
      }
      delivery = {};
      assertMentionsRegister(mentions);
    }
    if (compacting) {
      compactionQueue.push(content);
      broadcastQueue();
      return { queued: true, admitted: false };
    }
    return { queued: false, admitted: await sendToHost(content, delivery) };
  }

  // OMP keeps the `^selector` verbatim when it is outside the session's model
  // scope (enabledModels minus missing credentials), and sendUserMessage()
  // resolves either way. Refuse here: no turn starts, nothing is queued, and
  // the composer gets the host's refusal instead of silently inert text.
  function assertMentionsRegister(selectors: readonly string[]): void {
    const check = descriptor.modelMentions?.check(lastCtx?.sessionManager, selectors);
    if (!check || check.unresolved.length === 0) return;
    const scope = check.scope.length
      ? ` This session's model scope: ${check.scope.slice(0, 12).join(", ")}${check.scope.length > 12 ? ", …" : ""}.`
      : "";
    throw new Error(
      `OMP cannot register ${check.unresolved.map(selector => `^${selector}`).join(", ")} as a model agent: `
      + `not in this session's model scope (enabledModels filtered by credentials — the same scope as OMP's Alt+P picker).${scope} `
      + "Mention a model from that scope, or ask the operator to add it to enabledModels.",
    );
  }

  // Hand a message to the host and report a refusal the host would otherwise
  // show only in its TUI (send-observer.ts). A fresh prompt's promise settles
  // only when its whole turn ends, so wait until the host admits it (agent or
  // turn start, or the pre-prompt compaction check), the call settles, or
  // PROMPT_ADMISSION_MS passes; past that the public API's answer stands, and
  // the result is false: the host was not seen to take it.
  async function sendToHost(content: UserContent, delivery: DeliveryOptions): Promise<boolean> {
    let admit = () => {};
    let timedOut = false;
    const admitted = new Promise<void>(resolve => { admit = resolve; });
    admissionWaiters.add(admit);
    const timer = setTimeout(() => { timedOut = true; admit(); }, PROMPT_ADMISSION_MS);
    try {
      const promise = captureSendUserMessage(() => callHost(pi, "sendUserMessage", content, delivery));
      if (promise) {
        await Promise.race([promise, admitted]).catch(async (error: unknown) => {
          throw new Error(`${descriptor.name} did not accept the message: ${await refusalReason(error)}`);
        });
      }
      return !timedOut;
    } finally {
      clearTimeout(timer);
      admissionWaiters.delete(admit);
    }
  }

  // Pi and OMP refuse a prompt whose provider has no usable credential before
  // the turn starts, naming remedies only a terminal can apply (env vars, the
  // auth database path). Say why when the host knows (an expired sign-in) and
  // name the remedies a pi-dish client can send.
  async function refusalReason(error: unknown): Promise<string> {
    const text = errorText(error);
    const provider = /^No API key found for "?([^\s".]+)/.exec(text)?.[1];
    if (!provider) return text;
    const ctx = lastCtx;
    const cause = await descriptor.login?.disabledCause?.(ctx, provider).catch(() => null) ?? null;
    const problem = cause ? `the ${provider} sign-in stopped working (${cause}).` : `not signed in to ${provider}.`;
    const login = descriptor.login?.available(ctx)
      ? `Send /login to sign in${cause ? " again" : ""}`
      : `Sign in to ${provider} in the ${descriptor.name} terminal`;
    return `${problem} ${login}, or switch models with /model.`;
  }

  function admitPendingSends(): void {
    for (const admit of admissionWaiters) admit();
    admissionWaiters.clear();
  }

  // Drain messages buffered during compaction. Compaction just ended and no
  // turn is running, so the first message starts a fresh turn and any extras
  // ride as follow-ups (delivered after that turn) rather than racing a second
  // one. The original deliverAs is intentionally dropped — a steer aimed at a
  // now-finished compaction just resumes the conversation.
  function flushCompactionQueue(): void {
    const pending = compactionQueue.splice(0);
    if (!pending.length) return;
    // The buffer just emptied; the replayed sends re-enter pi's own queue and
    // re-emit queue_update, but reflect the drain immediately.
    broadcastQueue();
    (async () => {
      for (let i = 0; i < pending.length; i++) {
        try {
          await callHost(pi, "sendUserMessage", pending[i], i === 0 ? {} : { deliverAs: "followUp" });
        } catch (e: unknown) {
          console.error("[pi-dish-bridge] queued send failed:", errorText(e));
        }
      }
    })();
  }

  // Raise the compaction gate: buffer user sends until it releases, and
  // (re-)arm the stuck-timer net. Idempotent — the manual /compact trigger,
  // the AgentSession compaction_start event, and the session_before_compact
  // fallback can each fire first.
  function beginCompaction(): void {
    admitPendingSends();
    if (compactionStuckTimer) clearTimeout(compactionStuckTimer);
    compactionStuckTimer = setTimeout(() => {
      console.error("[pi-dish-bridge] compaction end never observed; releasing queue gate");
      endCompaction();
    }, COMPACTION_STUCK_MS);
    if (compacting) return;
    compactionGeneration++;
    recoveryObserver.event("compaction_start");
    compacting = true;
    writeRegistry();
  }

  // Clear the compaction gate and flush. Idempotent: the compaction_end
  // paths and the stuck-timer net can all call it.
  function endCompaction(outcome: unknown = { unknown: true }): void {
    if (compactionStuckTimer) { clearTimeout(compactionStuckTimer); compactionStuckTimer = null; }
    if (!compacting) return;
    compacting = false;
    recoveryObserver.event("compaction_end", outcome);
    writeRegistry();
    flushCompactionQueue();
  }

  async function handleCommand(value: unknown, sock: net.Socket) {
    const cmd = isObject(value) ? value : {};
    const respond = (success: boolean, data?: unknown, error?: string) => {
      try {
        sock.write(JSON.stringify({
          type: "response",
          id: cmd?.id ?? null,
          command: cmd?.command,
          success,
          data,
          error,
        }) + "\n");
      } catch {}
    };

    try {
      const commandCapabilities: Record<string, string> = {
        compact: "compact",
        prompt: "prompt",
        steer: "steer",
        follow_up: "followUp",
        cancel_queued: "queueCancel",
        abort: "abort",
        get_available_models: "models",
        get_commands: "commands",
        share_snapshot: "shareSnapshot",
        run_command: "commands",
        extension_ui_response: "extensionUI",
        set_model: "setModel",
        set_thinking_level: "setThinking",
        set_fast_mode: "fastMode",
        tree_read: "treeRead",
        tree_leaf: "treeRead",
        navigate_tree: "treeNavigation",
        tree_navigate: "treeNavigation",
        branch: "treeNavigation",
        set_session_name: "rename",
        side_chat_ask: "sideChat",
        side_chat_cancel: "sideChat",
        side_chat_close: "sideChat",
        guarded_reload: "guardedReload",
      };
      const requiredCapability = typeof cmd.command === "string" ? commandCapabilities[cmd.command] : undefined;
      if (requiredCapability && !capabilities[requiredCapability]) {
        respond(false, undefined,
          `unsupported command ${cmd.command}: ${descriptor.harnessId} wrapper does not advertise ${requiredCapability}`);
        return;
      }
      switch (cmd?.command) {
        case "ping":
          respond(true, { pong: true });
          return;

        case "get_state":
          refreshContextUsage();
          respond(true, stateSnapshot());
          return;

        case "guarded_reload": {
          const reload = descriptor.piPrivate?.captureCommand("/dish-bounce-reload");
          if (!reload) {
            return respond(false, undefined, "The bridge cannot acquire a reload command context.");
          }
          if (guardedReloadReply) return respond(false, undefined, "A guarded reload is already pending.");
          guardedReloadReply = respond;
          const requestedSession = sessionId;
          // Preserve the macrotask boundary required by Pi's reload teardown.
          setTimeout(() => {
            if (sessionId !== requestedSession || guardedReloadReply !== respond) {
              if (guardedReloadReply === respond) guardedReloadReply = null;
              respond(false, undefined, "Session changed before reload; no reload was started.");
              return;
            }
            Promise.resolve().then(reload).then(() => {
              if (guardedReloadReply === respond) {
                guardedReloadReply = null;
                respond(false, undefined, "The runtime did not execute its reload command.");
              }
            }).catch((error: unknown) => {
              if (guardedReloadReply === respond) {
                guardedReloadReply = null;
                respond(false, undefined, error instanceof Error ? error.message : String(error));
              }
            });
          }, 50);
          return;
        }

        case "compact": {
          const instructions = typeof cmd.instructions === "string" ? cmd.instructions.trim() : "";
          const result = await executeSlashCommand(`/compact${instructions ? ` ${instructions}` : ""}`);
          if (result.ok) respond(true, { info: result.info });
          else respond(false, undefined, result.error);
          return;
        }

        case "tree_leaf": {
          // Leaf-only tree read: the transcript endpoint needs just the live
          // leaf id, while tree_read costs O(session bytes) per request.
          if (!lastCtx) return respond(false, undefined, "tree leaf unavailable: no active context");
          const manager = lastCtx.sessionManager;
          if (!manager || !isHostMethod(field(manager, "getLeafId"))) {
            return respond(false, undefined, "tree leaf unavailable: session manager lacks getLeafId");
          }
          respond(true, { leafId: callHost(manager, "getLeafId") ?? null });
          return;
        }

        case "tree_read": {
          if (!lastCtx) return respond(false, undefined, "tree read unavailable: no active context");
          try {
            respond(true, serializeSessionTree(lastCtx.sessionManager));
          } catch (error: unknown) {
            capabilities.treeRead = false;
            capabilities.treeNavigation = false;
            writeRegistry();
            respond(false, undefined, errorText(error));
          }
          return;
        }

        case "prompt": {
          const content = buildUserContent(cmd);
          if (!content) return respond(false, undefined, "message required");
          // deliverUserMessage applies the mid-turn steer default (matching the
          // RPC backend and this file's own run_command paths) and buffers the
          // send while compacting instead of racing pi's message rewrite.
          const { queued, admitted } = await deliverUserMessage(content, cmd.deliverAs);
          respond(true, { queued, admitted });
          return;
        }

        case "steer": {
          const content = buildUserContent(cmd);
          if (!content) return respond(false, undefined, "message required");
          const { queued } = await deliverUserMessage(content, "steer");
          respond(true, { queued });
          return;
        }

        case "follow_up": {
          const content = buildUserContent(cmd);
          if (!content) return respond(false, undefined, "message required");
          const { queued } = await deliverUserMessage(content, "followUp");
          respond(true, { queued });
          return;
        }

        case "cancel_queued": {
          if (!descriptor.capabilities.queueCancel) {
            return respond(false, undefined, `unsupported command cancel_queued: ${descriptor.harnessId} wrapper does not support queue cancellation`);
          }
          // Return the selected queued text to the composer. The Pi adapter
          // owns aligned native cancellation; compaction buffering stays here.
          try {
            const kind = cmd?.kind;
            const text = typeof cmd?.text === "string" ? cmd.text : "";
            if ((kind !== "steering" && kind !== "followUp") || !text) {
              return respond(false, undefined, "kind (steering|followUp) and non-empty text required");
            }
            const index = cmd?.index;
            if (typeof index !== "number" || !Number.isInteger(index) || index < 0) {
              return respond(false, undefined, "index must be a non-negative integer");
            }

            // Messages held through compaction live in our own buffer, not pi's
            // queue yet — only ever surfaced after pi's follow-ups. Translate
            // the selected merged-row index to the exact compaction buffer row;
            // matching by text would cancel the wrong duplicate.
            if (kind === "followUp") {
              const piFollowUpCount = descriptor.piPrivate?.followUpCount() ?? lastQueue.followUp.length;
              const compactionIndex = index - piFollowUpCount;
              if (compactionIndex >= 0) {
                if (compactionIndex >= compactionQueue.length ||
                    treeEntryText(compactionQueue[compactionIndex]) !== text) {
                  return respond(false, undefined, "message already delivered or queue changed");
                }
                compactionQueue.splice(compactionIndex, 1);
                broadcastQueue();
                return respond(true, { text });
              }
            }

            if (!descriptor.piPrivate) {
              return respond(false, undefined, "queue editing unavailable (pi internals changed — update pi-dish-bridge)");
            }
            descriptor.piPrivate.cancelQueued(kind, index, text);
            return respond(true, { text });
          } catch (e: unknown) {
            return respond(false, undefined, errorText(e));
          }
        }

        case "abort": {
          if (!lastCtx) return respond(false, undefined, "no active context");
          descriptor.piPrivate?.abortCompactionIfRunning(compacting);
          await callHost(lastCtx, "abort");
          respond(true);
          return;
        }

        case "get_available_models": {
          if (!lastCtx) return respond(false, undefined, "no active context");
          const scoped = descriptor.modelMentions?.scope(lastCtx.sessionManager);
          if (scoped && scoped.length > 0) {
            respond(true, { models: scoped });
            return;
          }
          const models = await callHost(lastCtx.modelRegistry, "getAvailable");
          respond(true, { models });
          return;
        }

        case "share_snapshot": {
          if (!lastCtx) return respond(false, undefined, "no active context");
          try {
            const active = new Set(stringArray(callHost(pi, "getActiveTools")));
            const availableTools = callHost(pi, "getAllTools");
            if (!Array.isArray(availableTools)) throw new Error("host returned an invalid tool list");
            const tools = availableTools
              .filter((tool: unknown): tool is HostObject => isObject(tool) && typeof tool.name === "string" && active.has(tool.name))
              .map(tool => ({ name: tool.name, description: tool.description || "" }));
            respond(true, {
              systemPrompt: callHost(lastCtx, "getSystemPrompt"),
              tools,
            });
          } catch (error: unknown) {
            capabilities.shareSnapshot = false;
            writeRegistry();
            respond(false, undefined, errorText(error));
          }
          return;
        }

        case "get_commands": {
          const commands = hostCommands(pi)
            .filter((c) => c.name !== TREE_SERVICE_COMMAND)
            .map((c) => ({
            name: c.name,
            description: c.description || "",
            source: c.source,
            path: stringValue(field(c.sourceInfo, "path")),
            // Skills/templates and the explicitly emulated built-ins can be
            // invoked over the public bridge. Other host/extension commands
            // require their own TUI command context.
            supported: c.source === "skill" || c.source === "prompt"
              || (c.source === "extension" && c.name === "dish-push"),
            }));
          const discoveredNames = new Set(commands.map((command) => command.name));
          for (const builtin of EMULATED_BUILTINS) {
            if (!emulationAvailable(builtin, "listing")) continue;
            const command = builtin.command;
            if (discoveredNames.has(command.name)) continue;
            const description = command.name === "thinking"
              ? `${command.description} (${(descriptor.thinkingLevels ?? PI_EMULATED_THINKING_LEVELS).join("|")})`
              : command.description;
            commands.unshift({ name: command.name, description, source: "builtin", path: undefined, supported: true });
          }
          respond(true, { commands });
          return;
        }

        case "run_command": {
          if (!cmd.message || !String(cmd.message).startsWith("/")) {
            return respond(false, undefined, "message must start with /");
          }
          const result = await executeSlashCommand(String(cmd.message), cmd.deliverAs);
          if (result.ok) respond(true, { info: result.info });
          else respond(false, undefined, result.error);
          return;
        }

        // Side chats answer asynchronously: the ask responds with the fresh
        // snapshot and the provider turn reports through side_chat events.
        case "side_chat_ask": {
          const asked = askSideChat(cmd.question, cmd.chatId);
          if (!asked.ok) return respond(false, undefined, asked.error);
          respond(true, { sideChat });
          return;
        }

        case "side_chat_cancel": {
          cancelSideChat(cmd.chatId);
          respond(true, { sideChat });
          return;
        }

        case "side_chat_close": {
          closeSideChat(cmd.chatId);
          respond(true, { sideChat });
          return;
        }

        case "extension_ui_response": {
          const requestId = String(cmd.requestId ?? "");
          const pending = pendingDialogs.get(requestId);
          if (!pending) return respond(false, undefined, `no pending dialog with id ${requestId}`);
          pending(cmd);
          respond(true);
          return;
        }

        case "set_model": {
          const requested = cmd.model ?? (cmd.provider && cmd.modelId ? `${cmd.provider}/${cmd.modelId}` : null);
          if (!requested) return respond(false, undefined, "model required");
          const model = typeof requested === "string" ? await resolveModel(requested) : requested;
          if (!model) return respond(false, undefined, `model not found: ${requested}`);
          const ok = await callHost(pi, "setModel", model);
          if (ok) {
            modelId = formatModel(model) ?? modelId;
            refreshContextUsage();
            writeRegistry();
          }
          respond(!!ok, { model: modelId });
          return;
        }

        case "set_thinking_level": {
          const levels = descriptor.thinkingLevels ?? PI_EMULATED_THINKING_LEVELS;
          if (typeof cmd.level !== "string" || !levels.includes(cmd.level)) {
            return respond(false, undefined, `level must be one of: ${levels.join(", ")}`);
          }
          callHost(pi, "setThinkingLevel", cmd.level);
          writeRegistry();
          respond(true, { level: getThinkingLevel() });
          return;
        }

        case "set_fast_mode": {
          const mode = cmd.mode;
          let target: FastModeBridgeValue;
          if (mode !== undefined) {
            if (mode !== "off" && mode !== "fast" && mode !== "ultrafast") {
              return respond(false, undefined, "mode must be one of: off, fast, ultrafast");
            }
            target = mode;
          } else if (typeof cmd.enabled === "boolean") {
            target = cmd.enabled ? "fast" : "off";
          } else {
            return respond(false, undefined, "mode (off|fast|ultrafast) or boolean enabled required");
          }
          if (!descriptor.fastMode) {
            return respond(false, undefined, `unsupported command set_fast_mode: ${descriptor.name} bridge does not implement fast mode`);
          }
          const result = descriptor.fastMode.set(field(lastCtx, "sessionManager"), target);
          writeRegistry();
          if (!result.ok) return respond(false, undefined, result.message);
          respond(true, { fastMode: result.state });
          return;
        }

        case "navigate_tree":
        case "tree_navigate":
        case "branch": {
          // pi's /tree, remotely: move the session leaf to targetId,
          // optionally appending an LLM summary of the abandoned branch.
          // ctx.navigateTree does the heavy lifting in-process (summary via
          // the session's own model/auth, agent state update, TUI re-render)
          // but only command contexts carry it — see commandCtx above. Its
          // mode handlers also strip editorText from the result, so the
          // user-message re-edit text is computed here for the web composer.
          if (!lastCtx) return respond(false, undefined, "no active context");
          if (turnInProgress) return respond(false, undefined, "cannot navigate the tree while a turn is in progress");
          // Compaction (and branch summarization) rewrite the message list;
          // navigating the tree concurrently races that rewrite.
          if (compacting || descriptor.piPrivate?.isCompacting()) {
            return respond(false, undefined, "cannot navigate the tree while compaction is in progress");
          }
          const targetId = typeof cmd.targetId === "string" ? cmd.targetId : "";
          if (!targetId) return respond(false, undefined, "targetId required");
          const manager = lastCtx.sessionManager;
          if (!manager || !isHostMethod(field(manager, "getEntry"))) {
            capabilities.treeRead = false;
            capabilities.treeNavigation = false;
            writeRegistry();
            return respond(false, undefined, "tree navigation unavailable: host does not expose the ReadonlySessionManager entry API");
          }
          const target = callHost(manager, "getEntry", targetId);
          if (!isObject(target)) return respond(false, undefined, `entry not found: ${targetId}`);
          let editorText: string | undefined;
          if (target.type === "message" && field(target.message, "role") === "user") {
            editorText = stripVaultAttachmentsContext(treeEntryText(field(target.message, "content"))) || undefined;
          } else if (target.type === "custom_message") {
            editorText = treeEntryText(target.content) || undefined;
          }

          const operation = cmd.command === "branch" ? "branch" : "navigate";
          if (descriptor.treeCommandContext) {
            try {
              const pending = queueTreeOperation(operation, targetId, !!cmd.summarize, editorText);
              // The server must not type the service command until this socket
              // handler has queued the operation. A request-scoped event gives
              // it an explicit barrier instead of relying on socket/tmux timing.
              broadcast({
                type: "event",
                event: "tree_operation_queued",
                data: { requestId: cmd.id, operation },
              });
              const data = await pending;
              respond(true, data);
            } catch (error: unknown) {
              respond(false, undefined, errorText(error));
            }
            return;
          }

          if (operation === "branch") {
            if (!commandCtx) await acquireCommandCtx();
            if (!commandCtx || typeof commandCtx.branch !== "function") return respond(false, undefined, "no command context");
            const result = await callHost(commandCtx, "branch", targetId);
            if (field(result, "cancelled")) return respond(false, undefined, "tree branch was cancelled");
            refreshContextUsage();
            writeRegistry();
            respond(true, { editorText });
            return;
          }

          if (!commandCtx) await acquireCommandCtx();
          if (!commandCtx) return respond(false, undefined, "no command context");
          let result;
          for (let attempt = 0; ; attempt++) {
            try {
              result = await callHost(commandCtx, "navigateTree", targetId, {
                summarize: !!cmd.summarize,
                customInstructions: typeof cmd.customInstructions === "string" && cmd.customInstructions.trim() ? cmd.customInstructions : undefined,
                label: typeof cmd.label === "string" && cmd.label.trim() ? cmd.label : undefined,
              });
              break;
            } catch (e: unknown) {
              const msg = errorText(e);
              if (/stale/i.test(msg)) {
                // Captured before a reload/session switch — re-prime and retry
                // once before giving up.
                commandCtx = null;
                if (attempt === 0) {
                  await acquireCommandCtx();
                  if (commandCtx) continue;
                }
                return respond(false, undefined, "no command context");
              }
              return respond(false, undefined, msg);
            }
          }
          refreshContextUsage();
          writeRegistry();
          if (field(result, "cancelled")) return respond(false, undefined, "tree navigation was cancelled");
          respond(true, { editorText });
          return;
        }

        case "set_session_name": {
          if (typeof cmd.name !== "string" || !cmd.name) return respond(false, undefined, "name required");
          await callHost(pi, "setSessionName", cmd.name);
          sessionName = cmd.name;
          syncTmuxTitle(sessionName);
          writeRegistry();
          respond(true);
          return;
        }

        default:
          respond(false, undefined, `unknown command: ${cmd?.command}`);
      }
    } catch (e: unknown) {
      respond(false, undefined, errorText(e));
    }
  }

  on("session_start", async (_event, ctx) => {
    wrapExtensionUI(ctx);
    lastCtx = ctx;
    Object.assign(capabilities, descriptor.capabilities);
    if (descriptor.capabilities.compact) {
      capabilities.compact = isHostMethod(ctx.compact);
    }
    if (descriptor.capabilities.shareSnapshot) {
      capabilities.shareSnapshot = isHostMethod(ctx.getSystemPrompt)
        && isHostMethod(pi.getActiveTools)
        && isHostMethod(pi.getAllTools);
    }
    if (descriptor.capabilities.login) {
      capabilities.login = !!descriptor.login?.available(ctx);
    }
    commandCtx = null; // any stashed command ctx predates this runner/session
    const manager = ctx.sessionManager;
    if (capabilities.treeRead && (!manager || !isHostMethod(field(manager, "getTree")) ||
        !isHostMethod(field(manager, "getEntries")) || !isHostMethod(field(manager, "getLeafId")) ||
        !isHostMethod(field(manager, "getEntry")))) {
      // Older hosts can still load the wrapper and use its baseline controls;
      // they simply never advertise tree operations.
      capabilities.treeRead = false;
      capabilities.treeNavigation = false;
    }
    refreshModel(ctx);
    refreshContextUsage(ctx);
    try { sessionName = sessionNameFrom(ctx) ?? sessionName; } catch {}
    if (sessionName) syncTmuxTitle(sessionName);
    const identity = deriveSessionIdentity(ctx, descriptor);
    if (!identity) return;
    ({ sessionFile, sessionId, cwd } = identity);
    announcedSessionFile = sessionFile;
    const claimKey = `${descriptor.harnessId}:${instanceId}`;
    socketPath = socketPathFor(claimKey);
    registryPath = path.join(REGISTRY_DIR, `${descriptor.harnessId}-${instanceId}.json`);

    bindSocket();
    ensureSessionSubscription();
    attachNativeProjection();
    recoveryObserver.initialize();

    writeRegistry();
    broadcast({ type: "event", event: "session_start", data: { sessionId, sessionFile, cwd } });
  });

  const handleSessionSwitch = (event: HostObject, ctx: HostObject) => {
    wrapExtensionUI(ctx);
    lastCtx = ctx ?? lastCtx;
    commandCtx = null;

    const identity = deriveSessionIdentity(ctx, descriptor);
    if (!identity) return;
    const previousSessionId = sessionId;
    const previousSessionFile = sessionFile;
    if (previousSessionId !== identity.sessionId || previousSessionFile !== identity.sessionFile) {
      recoveryObserver.event("retire");
      recoveryObserver.dispose();
      recoveryObserver = makeRecoveryObserver();
    }

    // These values belong to the newly adopted session. Clear first so a host
    // that temporarily cannot report one never leaves the old session's model
    // or usage attached to the new identity.
    modelId = null;
    contextUsage = null;
    refreshModel(ctx);
    refreshContextUsage(ctx);
    sessionName = null;
    try { sessionName = sessionNameFrom(ctx) ?? null; } catch {}
    if (sessionName) syncTmuxTitle(sessionName);
    ({ sessionFile, sessionId, cwd } = identity);
    recoveryObserver.initialize();

    // The registry and socket are instance-keyed, not session-keyed: update
    // the claim in place so existing socket/SSE clients stay attached. The
    // path may not exist yet for a fresh /new; publishing it is safe and lets
    // history routes retain their established pre-first-flush 409 behavior.
    writeRegistry();

    // OMP's reload emits session_switch for the same identity. Refreshing the
    // registry above is useful, but a wire event would make the browser bounce
    // and reload an unchanged transcript. A new file under the same id is a
    // transition: the server re-authorizes its readers.
    if (previousSessionId && (sessionId !== previousSessionId || sessionFile !== previousSessionFile)) {
      // The side chat was forked from the previous session's context; its
      // answers must not reappear under the new identity. Broadcast the empty
      // state before the switch so clients clear the panel first.
      clearSideChat(true);
      toolEvents.clear();
      // The switch is the first frame about the destination: the server retires
      // readers who may not see it before any projection below reaches them.
      broadcast({
        type: "event",
        event: "session_switch",
        data: {
          sessionId,
          sessionFile,
          previousSessionId,
          previousSessionFile: previousSessionFile ?? event?.previousSessionFile ?? null,
          cwd,
          reason: event?.reason,
        },
      });
    }
    announcedSessionFile = sessionFile;
    refreshNativeProjection();
  };
  if (descriptor.sessionSwitchEvents) {
    on("session_switch", handleSessionSwitch);
    on("session_branch", handleSessionSwitch);
  }

  on("session_shutdown", async () => {
    recoveryObserver.event("shutdown");
    broadcast({ type: "event", event: "session_shutdown", data: {} });
    cleanup();
  });

  // Pi's whole-run boundary includes retries, post-run auto-compaction and
  // queued continuations. Older hosts without this event remain uncertain.
  if (descriptor.piLifecycleEvents) on("agent_settled", (event: HostObject, ctx: HostObject) => {
    wrapExtensionUI(ctx);
    lastCtx = ctx ?? lastCtx;
    recoveryObserver.event("agent_settled", event);
    turnInProgress = false;
    refreshContextUsage(ctx);
    writeRegistry();
    broadcast({ type: "event", event: "agent_settled", data: event });
  });
  // Latest assistant outcome when it is a dropped error; a retry or fallback
  // model's next assistant message supersedes it before the run settles.
  let droppedTurnError: TurnErrorEntryData | null = null;
  let assistantStartMs: number | null = null;
  let assistantFirstTokenMs: number | null = null;
  for (const ev of descriptor.eventProfile) {
    on(ev, (event: HostObject, ctx: HostObject) => {
      wrapExtensionUI(ctx);
      lastCtx = ctx ?? lastCtx;
      refreshModel(ctx);
      recoveryObserver.event(ev, event);
      if (ev === "message_start" && field(event.message, "role") === "assistant") {
        const ts = field(event.message, "timestamp");
        assistantStartMs = typeof ts === "number" && Number.isFinite(ts) ? ts : Date.now();
        assistantFirstTokenMs = null;
      } else if (ev === "message_update" && field(event.message, "role") === "assistant") {
        if (assistantStartMs !== null && assistantFirstTokenMs === null) {
          const subType = field(event.assistantMessageEvent, "type");
          const content = field(event.message, "content");
          const hasDelta = typeof subType === "string"
            ? (subType !== "start" && subType !== "done" && subType !== "error")
            : (Array.isArray(content) && content.length > 0);
          if (hasDelta) assistantFirstTokenMs = Date.now();
        }
      } else if (ev === "message_end" && field(event.message, "role") === "assistant") {
        if (assistantStartMs !== null && assistantFirstTokenMs !== null && field(event.message, "ttft") === undefined) {
          const ttft = Math.max(0, assistantFirstTokenMs - assistantStartMs);
          try {
            if (event.message && typeof event.message === "object" && Object.isExtensible(event.message)) {
              (event.message as Record<string, unknown>).ttft = ttft;
            }
          } catch {}
        }
        assistantStartMs = null;
        assistantFirstTokenMs = null;
        droppedTurnError = descriptor.unpersistedErrorTurn?.(event.message) ? turnErrorData(event.message) : null;
      } else if (ev === "agent_end" && droppedTurnError && event.willContinue !== true) {
        const data = droppedTurnError;
        droppedTurnError = null;
        try { callHost(pi, "appendEntry", TURN_ERROR_ENTRY_TYPE, data); }
        catch (e) { try { process.stderr.write(`[pi-dish-bridge] could not record turn error: ${e}\n`); } catch {} }
      }
      if (ev === "turn_end" || ev === "agent_end") {
        assistantStartMs = null;
        assistantFirstTokenMs = null;
      }
      if (ev === "agent_start" || ev === "turn_start") admitPendingSends();
      if (ev === "agent_start" || ev === "turn_start") {
        turnInProgress = true;
        writeRegistry();
      } else if (ev === "turn_end" || ev === "agent_end") {
        // Modern Pi can continue automatically after these low-level
        // boundaries (queued messages, retries, compaction recovery). Keep it
        // busy until agent_settled; older/wrapper hosts retain agent_end as
        // their best available completion signal.
        if (!descriptor.piLifecycleEvents) turnInProgress = false;
        refreshContextUsage(ctx);
        try {
          const name = sessionNameFrom(ctx) ?? null;
          if (name && name !== sessionName) {
            sessionName = name;
            syncTmuxTitle(sessionName);
          }
        } catch {}
        writeRegistry();
      } else if (ev === "message_end") {
        // Usage data lands with the assistant message; keep the registry fresh
        // so the session list shows accurate context numbers mid-turn too.
        refreshContextUsage(ctx);
        try {
          const name = sessionNameFrom(ctx) ?? null;
          if (name && name !== sessionName) {
            sessionName = name;
            syncTmuxTitle(sessionName);
          }
        } catch {}
        writeRegistry();
      } else if (ev === "model_select") {
        modelId = formatModel(event?.model) ?? modelId;
        refreshContextUsage(ctx);
        writeRegistry();
      } else if (ev === "thinking_level_select") {
        writeRegistry();
      }
      toolEvents.push(ev, event);
    });
  }

  // pi's extension API has no compaction_start/compaction_end — those are
  // internal AgentSession events (subscribing to them never fires). The
  // extension-facing pair is session_before_compact/session_compact;
  // translate onto the wire names the server and client already speak.
  if (descriptor.piLifecycleEvents || descriptor.publicCompactionEvents) on("session_before_compact", (event: HostObject, ctx: HostObject) => {
    wrapExtensionUI(ctx);
    lastCtx = ctx ?? lastCtx;
    // Gate + stuck-timer net regardless of source; with the session
    // subscription live the AgentSession's compaction_start already broadcast
    // (it fires before this extension event in both the manual and auto
    // paths), so only the fallback broadcasts here.
    beginCompaction();
    if (compactionEventsLive) return;
    // Don't forward the raw event: it carries branchEntries (the whole
    // pre-compaction transcript) and an AbortSignal.
    broadcast({ type: "event", event: "compaction_start", data: { reason: event?.reason, willRetry: event?.willRetry } });
  });
  if (descriptor.piLifecycleEvents || descriptor.publicCompactionEvents) on("session_compact", (event: HostObject, ctx: HostObject) => {
    wrapExtensionUI(ctx);
    lastCtx = ctx ?? lastCtx;
    refreshContextUsage(ctx);
    writeRegistry();
    // With the subscription live, the richer compaction_end (result incl.
    // estimatedTokensAfter, aborted, errorMessage) follows via the
    // AgentSession event stream and releases the gate there.
    if (compactionEventsLive) return;
    const entry = isObject(event.compactionEntry) ? event.compactionEntry : null;
    broadcast({
      type: "event",
      event: "compaction_end",
      data: {
        reason: event?.reason,
        willRetry: event?.willRetry,
        result: entry ? { tokensBefore: entry.tokensBefore } : undefined,
      },
    });
    // This event fires synchronously inside pi's compact(), before its finally
    // reconnects the agent. Defer the gate release + queue flush a tick so the
    // replayed prompts don't start a turn mid-reconnect.
    const observer = recoveryObserver;
    setTimeout(() => {
      if (observer === recoveryObserver) endCompaction(event);
    }, 0);
  });

  // Tree navigation (pi's /tree): anchor the new leaf on disk — a no-summary
  // branch() only moves an in-memory pointer while readers re-derive the leaf
  // from the file's last entry, so append the same no-op label lib/pi-sdk.js
  // writes — then broadcast so clients re-render from the anchored file.
  if (descriptor.piLifecycleEvents) on("session_tree", (event: HostObject, ctx: HostObject) => {
    wrapExtensionUI(ctx);
    lastCtx = ctx ?? lastCtx;
    try {
      const sm = ctx.sessionManager;
      const entries = optionalHostCall(sm, "getEntries");
      const last: unknown = Array.isArray(entries) ? entries[entries.length - 1] : undefined;
      const leafId = optionalHostCall(sm, "getLeafId") ?? null;
      if (isObject(last) && last.id !== leafId) {
        // Navigating to the root resets the leaf to null — anchor via the old
        // tip then (appendLabelChange needs an existing target; parentId is
        // taken from the current leaf either way).
        const target = leafId ?? event?.oldLeafId ?? last.id;
        callHost(sm, "appendLabelChange", target, callHost(sm, "getLabel", target));
      }
    } catch (e) {
      console.error("[pi-dish-bridge] failed to anchor tree navigation:", e);
    }
    refreshContextUsage(ctx);
    writeRegistry();
    broadcast({ type: "event", event: "session_tree", data: { newLeafId: event?.newLeafId ?? null } });
  });
  if (descriptor.treeCommandContext) on("session_tree", (event: HostObject, ctx: HostObject) => {
    wrapExtensionUI(ctx);
    lastCtx = ctx ?? lastCtx;
    refreshContextUsage(ctx);
    writeRegistry();
    broadcast({ type: "event", event: "session_tree", data: { newLeafId: event?.newLeafId ?? null } });
  });
 }
}
