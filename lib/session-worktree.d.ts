// Generated from src/core/session-worktree.ts; edit that source and run npm run build:core.
/** Host capability advertised via GET /api/host when server-side spawn worktrees are supported. */
export declare const SPAWN_WORKTREE_CAPABILITY = "spawnWorktree";
export declare const DEFAULT_WORKTREE_BASE = "origin/main";
/**
 * Server-side worktree + launch timeouts stay strictly inside the CLI's 240 s
 * poll budget and bot-relay's 270 s timeout:
 * fetch (<= 30 s) + worktree add (45 s) + npm ci (<= 120 s) + launch (30 s) = 225 s < 240 s.
 */
export declare const DEFAULT_GIT_FETCH_TIMEOUT_MS = 30000;
export declare const MAX_GIT_FETCH_TIMEOUT_MS = 30000;
export declare const DEFAULT_GIT_WORKTREE_TIMEOUT_MS = 45000;
export declare const DEFAULT_NPM_CI_TIMEOUT_MS = 120000;
export declare const MAX_NPM_CI_TIMEOUT_MS = 120000;
export declare const DEFAULT_ROLLBACK_TIMEOUT_MS = 15000;
export interface WorktreeRequest {
    branch: string;
    base?: string;
    path?: string;
}
export interface PreparedWorktree {
    repoRoot: string;
    /** Identity of this checkout's gitfile; path and branch names alone can be reused. */
    gitFileId: string;
    path: string;
    branch: string;
    base: string;
    warnings?: string[];
}
export interface PreparedWorktreeForLaunch {
    worktree: PreparedWorktree;
    repoRoot: string;
}
export interface PrepareWorktreeOptions {
    gitBin?: string;
    npmBin?: string;
    fetchTimeoutMs?: number;
    worktreeTimeoutMs?: number;
    npmCiTimeoutMs?: number;
}
export declare class WorktreeError extends Error {
    readonly status: number;
    constructor(message: string, status?: number);
}
/** Read a positive ms env override, capped at `maxMs` so server budgets never outgrow CLI/relay timeouts. */
export declare function resolveCappedTimeoutMs(envName: string, fallback: number, maxMs: number): number;
export declare function stopWorktreeInstalls(): void;
/** Expand leading `~` or `~/...` against HOME; never expands `~otheruser`. */
export declare function expandHomeDir(raw: string): string;
/** Validate the request `cwd` string before touching the filesystem or running git. */
export declare function validateWorktreeCwdInput(raw: unknown): string;
/**
 * Synchronous structural validation of a `worktree` launch payload.
 * Rejects malformed shapes, option-like refs, control chars, and unsafe explicit paths
 * before any async spawn starts or git command runs.
 */
export declare function validateWorktreeRequest(raw: unknown): WorktreeRequest;
/**
 * Convert a git branch name into a safe single directory-name suffix for the default
 * `<repo-basename>-<branch slug>` sibling worktree path.
 */
export declare function branchSlug(branch: string): string;
/** Keep the branch. A refusal (including any git/FS error) is a diagnostic, never a force retry. */
export declare function removeWorkerWorktree(tree: Pick<PreparedWorktree, 'repoRoot' | 'path' | 'branch' | 'gitFileId'>): Promise<string | null>;
/**
 * Remove a freshly created worktree and delete its newly created branch after a
 * failed session launch so retries do not hit 409. Returns null on full success,
 * or a diagnostic string describing what failed to roll back.
 */
export declare function rollbackSessionWorktree(repoRoot: string, worktreePath: string, branch: string, options?: {
    gitBin?: string;
    timeoutMs?: number;
}): Promise<string | null>;
/**
 * Prepare a git worktree on this host for a new session, returning both the
 * wire-visible worktree metadata and `repoRoot` so callers can roll back on
 * launch failure.
 */
export declare function prepareSessionWorktreeForLaunch(rawCwd: unknown, rawRequest: WorktreeRequest, options?: PrepareWorktreeOptions): Promise<PreparedWorktreeForLaunch>;
/** Convenience wrapper returning the wire-visible prepared worktree metadata. */
export declare function prepareSessionWorktree(rawCwd: unknown, rawRequest: WorktreeRequest, options?: PrepareWorktreeOptions): Promise<PreparedWorktree>;
