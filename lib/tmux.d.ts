// Generated from src/core/tmux.ts; edit that source and run npm run build:core.
import type { ProcessIdentity, ProcessIdentityInput } from './contracts';
export interface PaneTarget {
    socket: string;
    paneId: string;
}
/** Location only: none of these fields establish process or pane ownership. */
export interface PaneLocation {
    tmuxSession: string;
    windowIndex: number;
    windowName: string;
}
export interface TmuxServer {
    socket: string;
    name: string;
    sessions: {
        name: string;
        windows: number;
        attached: boolean;
    }[];
}
/** Values are interpolated as-is, including undefined. */
export type SpawnEnvironment = Readonly<Record<string, unknown>>;
interface PaneCommand {
    cwd?: unknown;
    command: readonly unknown[];
    env?: SpawnEnvironment | null;
}
export interface SpawnOptions extends PaneCommand {
    socket: string;
    tmuxSession?: string | null;
    newTmuxSessionName?: string | null;
    windowName?: string | null;
    /** Bind launch to one exact already-running server and never start a new one (-N). */
    expectedServer?: ProcessIdentity | null;
}
/** Raised when a launch bound to a specific tmux server finds that server dead or replaced. */
export declare class TmuxServerLostError extends Error {
    readonly beforeSpawn: boolean;
    constructor(message: string, beforeSpawn?: boolean);
}
/** Async preparation returns the synchronous checker run adjacent to execFile. */
export interface RespawnOptions extends PaneTarget, PaneCommand {
    expectedProcess: ProcessIdentityInput | null;
    beforeAction?: (() => (() => undefined) | Promise<() => undefined>) | null;
}
/**
 * Persisted evidence, never live authority. Optional observations are kept
 * verbatim and uncoerced; consumers must narrow them before use.
 */
export interface SpawnPlacement extends PaneTarget, Record<string, unknown> {
    createdAt?: unknown;
    spawnToken?: unknown;
    bridgeInstanceId?: unknown;
    paneProcess?: unknown;
    wrapperPath?: unknown;
    /** Prime daemon transport: the root agent this pane's launch created or resumed. */
    primeAgent?: unknown;
}
/** Daemon owning a pi-dish-launched Prime root agent, plus the root/worker identity seen at registration. */
export interface PrimeAgentPlacement {
    daemonSocket: string;
    activeSessionId: string;
    workerInstanceId: string | null;
    sessionFile: string;
}
/** Persisted evidence only: callers re-read the live roster before acting on it. */
export declare function primeAgentPlacement(value: unknown): PrimeAgentPlacement | null;
export declare function spawnPrimeAgent(spawn: SpawnPlacement | null | undefined): PrimeAgentPlacement | null;
export interface PaneProcessState {
    paneExists: boolean;
    knownProcesses: ProcessIdentity[];
}
export interface PaneProcessOptions {
    knownProcesses?: readonly ProcessIdentity[];
}
export interface PaneCleanupOptions extends PaneProcessOptions {
    timeout?: number;
    /** When set, refuse to kill the pane unless the socket's live tmux server birth matches. */
    expectedServer?: ProcessIdentity | null;
    /** When set, refuse to kill the pane unless the pane's live root process birth matches. */
    expectedPaneProcess?: ProcessIdentity | null;
}
export interface PaneCleanupError extends Error {
    remainingProcesses: ProcessIdentity[];
}
/** True when tmux rejected a command because no server listens on the target socket. */
export declare function isNoServerError(error: unknown): boolean;
/** Fires when a tmux command against pi-dish's headless socket fails with no server running. */
export declare function onHeadlessNoServer(listener: (socket: string) => void): () => void;
/** Fires after a spawn placement is recorded on pi-dish's headless socket. */
export declare function onHeadlessSpawn(listener: (sessionId: string, socket: string) => void): () => void;
/**
 * Argv prefix that starts the tmux server for `socket` in its own transient
 * user scope. A tmux server stays in the cgroup of whatever started it, and
 * tmux puts each pane in a scope PartOf= that unit; started from a pi-dish
 * pane, agent panes would stop whenever pi-dish.service stops. Null - start
 * tmux directly - without a reachable user systemd manager, without
 * systemd-run, or with PI_DISH_TMUX_SCOPE=0.
 */
export declare function tmuxServerScopeArgv(socket: string, env?: NodeJS.ProcessEnv): string[] | null;
export declare function isTmuxAvailable(): boolean;
export declare function tmuxTmpdir(): string;
/** pi-dish's own server for agents launched without a target. */
export declare function headlessTmuxSocket(): string;
export declare function listServers(): Promise<TmuxServer[]>;
export declare function isSocketAllowed(socket: unknown): socket is string;
/** Open a detached window or session running child argv with `env` added to its environment. */
export declare function spawnInTmux({ socket, tmuxSession, newTmuxSessionName, windowName, cwd, command, env, expectedServer }: SpawnOptions): Promise<{
    paneId: string;
}>;
/** Replace only the exact pane-root birth authorized by the caller. */
export declare function respawnPane({ socket, paneId, cwd, command, env, expectedProcess, beforeAction }: RespawnOptions): Promise<{
    paneId: string;
}>;
export declare function sendKeys(socket: string, paneId: string, text: string): Promise<void>;
export declare function sendKey(socket: string, paneId: string, key: string): Promise<void>;
export declare function renameWindow(socket: string | null | undefined, target: string | null | undefined, name: unknown): Promise<void>;
export declare function hasSession(socket: string, name: string): Promise<boolean>;
export declare function killPane(socket: string, paneId: string): Promise<void>;
/**
 * Read-only snapshot. Keep known exact descendants observable after the root
 * exits and they are reparented; never mistake PID reuse for the old writer.
 */
export declare function paneProcessState(socket: string, paneId: string, { knownProcesses }?: PaneProcessOptions): Promise<PaneProcessState>;
export declare function paneProcessIdentity(socket: string, paneId: string): Promise<ProcessIdentity | null>;
/**
 * Kill the pane, then wait for both tmux and its captured process tree to exit.
 * Hidden-session fallback cannot leave two processes writing the same JSONL.
 */
export declare function killPaneAndWait(socket: string, paneId: string, { timeout, knownProcesses, expectedServer, expectedPaneProcess }?: PaneCleanupOptions): Promise<void>;
/** Human-facing location, not process ownership. Window names can contain ':'. */
export declare function paneLocation(socket: string, paneId: string): Promise<PaneLocation | null>;
/**
 * Weak location backstop for old/stale registry stamps, not ownership proof.
 * Scan allowed sockets and walk at most 20 parents to find the containing pane.
 */
export declare function findPaneByPid(pid: number | string | null | undefined): Promise<(PaneTarget & PaneLocation) | null>;
export declare function paneExists(socket: string, paneId: string): Promise<boolean>;
/** Fixed exit notice for a held pane, so a user's `remain-on-exit-format` (which may print the command line) never reaches captured output. */
export declare const HELD_PANE_NOTICE = "pi-dish: launch command exited";
/**
 * `held`: the pane stays open on exit and shows the fixed notice. `dead`: the
 * command exited before the fixed notice was in place (a user `remain-on-exit`
 * kept the pane), so its screen may carry the user's notice and must not be
 * captured. `none`: no hold.
 */
export type PaneHold = 'held' | 'dead' | 'none';
/**
 * Keep a pane open after its command exits, so a launch can read why the
 * command died before registering. Only pane-scoped options are set, never
 * window-wide: tmux reads `remain-on-exit` from the pane from 3.0a (3.0 reads
 * it from the window, so the hold has no effect there and an early exit reads
 * as gone, without output).
 */
export declare function holdPaneOnExit(socket: string, paneId: string): Promise<PaneHold>;
/** Unset both pane options so the pane inherits the window/server values again. */
export declare function releasePaneHold(socket: string, paneId: string): Promise<void>;
export type PaneCommandState = {
    state: 'running';
} | {
    state: 'gone';
} | {
    state: 'dead';
    status: number | null;
    signal: string | null;
    output: string;
};
/** Lines of the dead pane's screen worth showing: no blank lines, stack frames or tmux's exit notice. */
export declare function paneExitOutput(screen: string, maxLines?: number, maxChars?: number): string;
/** Close the pane only if it is still dead when tmux runs the command, so a respawned pane is never killed. */
export declare function killPaneIfDead(socket: string, paneId: string): Promise<void>;
/**
 * Whether the pane's command still runs; a dead pane (remain-on-exit) also
 * yields its last output. Only tmux saying the pane (or its server) is gone
 * counts as gone: a slow or failed query reads as still running.
 */
export declare function paneCommandState(socket: string, paneId: string, { capture }?: {
    capture?: boolean | undefined;
}): Promise<PaneCommandState>;
export interface LiveTmuxPane {
    paneId: string;
    panePid: number | null;
    dead: boolean;
    paneProcess: ProcessIdentity | null;
}
export interface TmuxServerSnapshot {
    pid: number;
    server: ProcessIdentity;
    panes: Map<string, LiveTmuxPane>;
}
/** PID of the server answering on `socket`; null when none answers. Never starts a server. */
export declare function serverPid(socket: string): Promise<number | null>;
/** Process identity of the server answering on `socket`; null when none answers. Never starts a server. */
export declare function serverIdentity(socket: string): Promise<ProcessIdentity | null>;
/**
 * Single-command snapshot of a running tmux server and its panes. Uses -N so
 * it never starts a server; handles an empty server (exit-empty off) by
 * falling back to serverPid when list-panes reports "no current target".
 */
export declare function inspectServer(socket: string): Promise<TmuxServerSnapshot | null>;
/** Applies exit-empty off to an already-running headless server without ever starting one. */
export declare function configureHeadlessServer(socket?: string): Promise<boolean>;
/**
 * Ensures pi-dish's headless tmux server is running using the same flags
 * (-f /dev/null, HEADLESS_SERVER_OPTIONS, transient systemd scope) as
 * spawnInTmux, and -N when a server is already running.
 */
export declare function ensureHeadlessServer(socket?: string): Promise<ProcessIdentity | null>;
/**
 * Clients attached to the pane's session, including grouped viewer sessions.
 * Null (unreadable) means "possibly watched", never "nobody is looking".
 */
export declare function paneAttachedClients(socket: string, paneId: string): Promise<number | null>;
/**
 * Viewers get a throwaway grouped session (own current window, destroyed on
 * detach) so the desktop client's focus is not stolen. -N: a viewer arriving
 * after the server died must not start a replacement that reads tmux.conf.
 */
export declare function attachPaneArgv(socket: string, paneId: string): Promise<string[] | null>;
export declare function getPrefixKey(socket: string): Promise<string | null>;
/**
 * Lists environment variable names starting with `prefix` in the tmux server
 * global environment (and optional target session environment). Uses `-N` so it
 * never starts a server.
 */
export declare function environmentNamesWithPrefix(socket: string, prefix: string, tmuxSession?: string | null): Promise<string[]>;
/** Persisted placements by route id. Evidence only: callers re-read live state before acting. */
export declare function listSpawns(): Record<string, SpawnPlacement>;
export declare function recordSpawn(sessionId: string, { socket, paneId, spawnToken, bridgeInstanceId, paneProcess, wrapperPath, primeAgent }: PaneTarget & {
    spawnToken?: unknown;
    bridgeInstanceId?: unknown;
    paneProcess?: ProcessIdentityInput | null;
    wrapperPath?: unknown;
    primeAgent?: unknown;
}): void;
export declare function getSpawn(sessionId: string): SpawnPlacement | null;
export declare function removeSpawn(sessionId: string, expected?: SpawnPlacement | null): boolean;
/** Move one exact placement when its live bridge adopts a new session. */
export declare function rekeySpawn(previousSessionId: string, sessionId: string, expected?: SpawnPlacement | null): boolean;
/** Drop unregistered placements whose panes are gone, preserving concurrent writes. */
export declare function pruneSpawns(registeredIds?: ReadonlySet<string>): Promise<Record<string, unknown>>;
export {};
