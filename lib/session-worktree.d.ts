// Generated from src/core/session-worktree.ts; edit that source and run npm run build:core.
/** Host capability advertised via GET /api/host when server-side spawn worktrees are supported. */
export declare const SPAWN_WORKTREE_CAPABILITY = "spawnWorktree";
export declare const DEFAULT_WORKTREE_BASE = "origin/main";
export declare const DEFAULT_GIT_FETCH_TIMEOUT_MS = 30000;
export declare const DEFAULT_GIT_WORKTREE_TIMEOUT_MS = 60000;
export declare const DEFAULT_NPM_CI_TIMEOUT_MS = 120000;
export interface WorktreeRequest {
    branch: string;
    base?: string;
    path?: string;
}
export interface PreparedWorktree {
    path: string;
    branch: string;
    base: string;
    warnings?: string[];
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
/**
 * Prepare a git worktree on this host for a new session:
 * 1. Validate cwd is inside a git repo (`git -C cwd rev-parse --show-toplevel`),
 *    branch name (`git check-ref-format --branch`), branch non-existence, and target path non-existence.
 * 2. Run `git fetch origin` (non-fatal; appends a warning on failure).
 * 3. Verify `base` resolves to a commit, then run `git worktree add -b <branch> -- <path> <base>`.
 * 4. If `<path>/package-lock.json` exists, run `npm ci --allow-remote=root` with a timeout
 *    (non-fatal; appends a warning on failure).
 *
 * Refusals happen before mutating anything on disk or creating a branch.
 * All subprocesses run via `execFile` with argument arrays (never a shell).
 */
export declare function prepareSessionWorktree(rawCwd: unknown, rawRequest: WorktreeRequest, options?: PrepareWorktreeOptions): Promise<PreparedWorktree>;
