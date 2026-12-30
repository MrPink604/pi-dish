// Generated from src/core/acp-session.ts; edit that source and run npm run build:core.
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
import { type ChildProcessWithoutNullStreams } from 'child_process';
import { type ProtocolRecord } from './wire-protocol';
import { type AgyStartTrace } from './agy-start-log';
import { TransportSession } from './transport-session';
import type { NativeSessionId, PromptOptions } from './contracts';
import { type NormalizedPlanEntry } from './acp-transcript';
/** Status key for a launch thinking level agy's model did not offer. */
export declare const AGY_THINKING_STATUS_KEY = "agy-thinking";
/**
 * The offered level closest to `requested`: itself, else the highest offered
 * below it, else the lowest above it. Null when nothing offered is comparable.
 */
export declare function nearestThinkingLevel(requested: string, offered: readonly string[]): string | null;
/** `customType` of the transcript note for a resume that is not on the wanted model or level. */
export declare const AGY_MODEL_WARNING_TYPE = "model-warning";
/**
 * agy persists a conversation slightly after pi-dish closes the mirror entry;
 * a comparison this loose still catches TUI turns, which are minutes apart.
 */
export declare const AGY_STALE_TOLERANCE_MS = 5000;
/** One conversation from `session/list`; the same shape in every workspace. */
export interface AgyConversation {
    sessionId: NativeSessionId;
    cwd: string | null;
    title: string | null;
    /** Epoch ms; agy may send an ISO string or seconds. */
    updatedAt: number | null;
}
/** Defensive read of `session/list`; unknown rows drop instead of breaking an import run. */
export declare function parseAgyConversationList(value: unknown): AgyConversation[];
export declare function agyMirrorRoot(): string;
/** Record an ephemeral side-chat ACP session id so `agy-import` never imports it into the sidebar. */
export declare function recordAgySideChatId(sessionId: string): void;
export declare function readAgySideChatIds(): Set<string>;
/** Persist the tier name (`Google AI Ultra`, `Google AI Pro`) observed on ACP session open. */
export declare function recordAgyPlanTier(planType: string | null): void;
export declare function readAgyPlanTier(): string | null;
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
export declare class AcpSession extends TransportSession {
    readonly harnessId: 'agy';
    id: NativeSessionId;
    nativeSessionId: NativeSessionId;
    sessionFile: string;
    cwd: string;
    alive: boolean;
    agentVersion: string | null;
    /** The unverified-version notice is on screen; a normal turn clears it. */
    private versionNoticeShown;
    /** A launch level was remapped or dropped, or a resume missed its model; an explicit level or model change clears it. */
    private thinkingNoticeShown;
    /** This session already recorded its agent version as working. */
    private versionRecorded;
    /** The current turn's newest prompt was answered `end_turn`; background work may still follow. */
    private turnAnsweredEndTurn;
    state: ProtocolRecord;
    private proc;
    private pending;
    private nextRequestId;
    private transcript;
    /** True while `session/load` replay frames are being written to a fresh mirror. */
    private replaying;
    private initialized;
    private configOptions;
    private modes;
    private currentMode;
    private commandRows;
    private stderrTail;
    private segment;
    private toolCalls;
    private askQuestions;
    private promptResponses;
    private newestPromptId;
    private inbound;
    private counter;
    private spawnFailure;
    private earlyFrames;
    /** Set while agy works with no outstanding prompt (a background command woke it). */
    private autonomousTimer;
    /** Whether agy's latest live output was assistant prose (not thinking or tool activity). */
    private lastOutputWasProse;
    /** Arrival time of agy's latest live activity frame, for the unfinished-turn window. */
    private lastOutputAt;
    /** Usage reported by prompts that handed their turn to a steer; added to the turn's total. */
    private handoverUsage;
    /** Prompt-response time of usage carried past `end_turn`; it covers every brain step before then. */
    private handoverUsageAt;
    /** Request-start timestamp of the in-flight or upcoming LLM step (includes TTFT). */
    private nextStepStartedAt;
    /** Distinguishes a new LLM step from sibling `tool_call`s emitted in one batch. */
    private sawStepSignal;
    /** Sum of earlier model-step durations in the active turn (excludes tool/dialog waits). */
    private turnGenMs;
    /** Arrival timestamp of the first chunk/tool frame in the open segment. */
    private segmentFirstOutputAt;
    /** Sum of earlier model-step TTFTs in the active turn, for multi-step streaming rate. */
    private turnTtftSumMs;
    /** Latest ACP `plan` entries for this session. */
    private planEntries;
    /** Polls live task-*.log tails onto long-running `run_command` tool cards. */
    private taskLogTimer;
    /** Sibling ACP session ids opened for ephemeral `/btw` side chats. */
    private sideSessionIds;
    /** Tombstones for closed side-chat session ids so late/post-close frames stay isolated. */
    private closedSideSessionIds;
    /** Count of in-flight `openSideSession()` `session/new` requests. */
    private openingSideSessions;
    /** Session id currently being loaded by `_replayInto()`, never treated as a side session. */
    private replayingSessionId;
    /** Image roots (`cwd` + brain dir) for the conversation currently being replayed. */
    private replayingAllowedRoots;
    private sideListeners;
    private startupTrace;
    constructor(proc: ChildProcessWithoutNullStreams, cwd: string, trace?: AgyStartTrace | null);
    get pid(): number | null;
    /** True while a blocking (non-daemon, non-schedule) tool call has started and not yet terminated. */
    get hasActiveToolWork(): boolean;
    private _writeFrame;
    /** The sidecar is named by the agy session id, which startup frames precede; flush on adopt. */
    private _bufferFrame;
    /** The session is up: later requests and agy output are not startup evidence. */
    endStartupTrace(): void;
    private _request;
    private _notify;
    private _respond;
    private _respondError;
    private _handleFrame;
    private _handleResponse;
    /**
     * True when an inbound ACP notification/request belongs to a known `/btw` side
     * session (active, opening, closing, or closed tombstone). Never classifies an
     * unrelated conversation (such as a second `session/load` replay on a reused
     * import agent) as foreign.
     */
    private _isSideSession;
    private _handleNotification;
    private _handleRequest;
    private _isPassiveToolCompletion;
    private _sessionUpdate;
    private _emitUI;
    private _applyTitle;
    private _applyConfigUpdate;
    private _allowedImageRootsFor;
    private _allowedImageRoots;
    private _pushImage;
    private _pushChunk;
    private _ensureSegment;
    private _closeSegment;
    private _toolCall;
    private _toolUpdate;
    private _emitTool;
    /**
     * `completed` marks the logical turn finishing on its own (not an abort,
     * error or exit); only such a turn whose prompt was answered `end_turn`
     * verifies the agent version.
     */
    private _endTurn;
    /** Blank text chunks and non-text media leave the previous kind in place; plans are neutral. */
    private _noteOutputKind;
    /**
     * agy keeps working without an open prompt when a background command or
     * subagent runs past `session/prompt`'s `end_turn` response (or wakes the
     * agent later). Keep the turn alive while non-daemon tool calls or dialogs
     * are open, and end it once frames go quiet with nothing pending.
     */
    private _noteActivity;
    private _armAutonomousTimer;
    /**
     * Reconcile open background shell/workflow tool calls against brain
     * transcripts when ACP misses a terminal `tool_call_update` (e.g. task
     * cancellation or internal server restart). Only acts when a brain
     * transcript explicitly records the matching task as finished/killed.
     */
    private _reconcileFinishedBrainTools;
    private _autonomousIdle;
    private _clearAutonomousTimer;
    private _hasRunningShellTools;
    private _syncTaskLogTimer;
    private _clearTaskLogTimer;
    /** Stream live `.system_generated/tasks/task-*.log` tails onto backgrounded bash cards. */
    private _pollRunningTaskLogs;
    getPlan(): NormalizedPlanEntry[];
    private _takeHandoverUsage;
    private _configOption;
    private _configValues;
    private _configValue;
    private _currentModelId;
    private _modelName;
    private _modeId;
    private _refreshStateFromConfig;
    private _adoptSession;
    private _versionStatus;
    private _warnUnverifiedVersion;
    private _thinkingStatus;
    /**
     * A launch level the model does not offer must not fail the start (agy
     * refuses it): use the nearest offered level, or the model's default when it
     * offers none, and say so in the status strip.
     */
    private _applyLaunchThinking;
    private _noticeThinkingLevel;
    /** Set one option without recording it as a choice; returns why agy is not known to use it, or ''. */
    private _restoreOption;
    /**
     * agy resumes a conversation on its own default model, so put back what was
     * last chosen; the relay takes no prompt until this returns. An explicit
     * request wins and, as at launch, fails the start when agy refuses it. A
     * restore, or an agy that stays silent past the shared limit, never does: the
     * session comes up on what agy reports, the transcript says so, and the
     * recorded choice stays for the next resume.
     */
    private _applyResumeSelection;
    /** A turn completed normally after `end_turn`: this agent version speaks the protocol pi-dish expects. */
    private _recordVersionWorked;
    _initialize(): Promise<void>;
    /**
     * Resolves to whether agy itself reports the new value; the live state only
     * ever shows what agy reported. Once `expired` fires nothing more is sent and
     * a pending request counts as unconfirmed, though a late answer still applies.
     */
    private _setConfigOption;
    /** New session: spawn → initialize → `session/new` → mirror header → initial options. */
    _start(opts: AcpLaunchOptions): Promise<void>;
    /**
     * Open an ephemeral sibling ACP session on the same `agy acp` process for
     * pi-dish's `/btw` Side Chat. Never creates a mirror or touches main session state.
     */
    openSideSession(): Promise<string>;
    promptSideSession(sideId: string, question: string, opts: {
        signal: AbortSignal;
        onTextDelta: (delta: string) => void;
    }): Promise<string>;
    closeSideSession(sideId: string): Promise<void>;
    /**
     * Rebuild a conversation's mirror from `session/load` replay. The previous
     * mirror and sidecar are kept as `.bak`; a failed replay restores them.
     */
    private _replayInto;
    /** `session/list` newer than the mirror's tail means turns happened outside pi-dish. */
    private _agyHasNewerTurns;
    /**
     * Resume: compare `session/list` with the mirror. A newer conversation is
     * rebuilt with `session/load` so the live session continues with complete
     * history; otherwise `session/resume` keeps the existing mirror and replays
     * nothing.
     */
    _startResume(sessionId: string, sessionFile: string, opts: Partial<AcpLaunchOptions>): Promise<void>;
    /** Every conversation agy knows about, across workspaces (`session/list`). */
    listConversations(timeout?: number): Promise<AgyConversation[]>;
    /**
     * Import one conversation started outside pi-dish into a fresh mirror. The
     * caller owns the short-lived child (see `createAcpImportAgent`).
     */
    importConversation(conversation: AgyConversation, sessionFile: string): Promise<{
        file: string;
        backup: string | null;
    }>;
    private _bareModelId;
    private _promptContent;
    private _sendPrompt;
    prompt(message: string, opts?: PromptOptions): Promise<{
        ok: true;
    }>;
    steer(message: string, opts?: PromptOptions): Promise<{
        ok: true;
    }>;
    abort(): Promise<unknown>;
    /** Resolves to whether agy reports the model in use. */
    setModel(provider: string, modelId: string, expired?: AbortSignal): Promise<boolean>;
    setThinkingLevel(level: string, expired?: AbortSignal): Promise<unknown>;
    setMode(modeId: string): Promise<unknown>;
    /** agy has no rename ACP method; the title is read-only from `session_info_update`. */
    setName(_name: string): Promise<never>;
    getState(): Promise<ProtocolRecord>;
    /** Gemini-only; same payload shape the Pi RPC `get_available_models` returns. */
    getAvailableModels(): Promise<ProtocolRecord>;
    /** `available_commands_update` rows for the slash picker. */
    getCommands(): Promise<ProtocolRecord>;
    getSessionStats(): Promise<unknown>;
    respondExtensionUI(requestId: string, response: ProtocolRecord): Promise<void>;
    close(): Promise<void>;
    kill(): void;
}
export declare function createAcpSession(opts: AcpLaunchOptions): Promise<AcpSession>;
/**
 * A short-lived ACP child for `session/list` + `session/load` import work. It
 * is not registered as a live session; the caller closes it when the batch ends.
 */
export declare function createAcpImportAgent(opts: AcpLaunchOptions): Promise<AcpSession>;
/** Resume one mirror; concurrent resumes of the same file share a single child. */
export declare function resumeAcpSession(sessionFile: string, opts?: Partial<AcpLaunchOptions>): Promise<AcpSession>;
export declare function getAcpSession(nativeId: unknown): AcpSession | undefined;
export declare function getAllAcpSessions(): AcpSession[];
export declare function shutdownAcpSessions(): Promise<void>;
