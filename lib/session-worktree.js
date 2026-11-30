// Generated from src/core/session-worktree.ts; edit that source and run npm run build:core.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.WorktreeError = exports.DEFAULT_NPM_CI_TIMEOUT_MS = exports.DEFAULT_GIT_WORKTREE_TIMEOUT_MS = exports.DEFAULT_GIT_FETCH_TIMEOUT_MS = exports.DEFAULT_WORKTREE_BASE = exports.SPAWN_WORKTREE_CAPABILITY = void 0;
exports.expandHomeDir = expandHomeDir;
exports.validateWorktreeCwdInput = validateWorktreeCwdInput;
exports.validateWorktreeRequest = validateWorktreeRequest;
exports.branchSlug = branchSlug;
exports.prepareSessionWorktree = prepareSessionWorktree;
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const child_process_1 = require("child_process");
const helper_values_1 = require("./helper-values");
/** Host capability advertised via GET /api/host when server-side spawn worktrees are supported. */
exports.SPAWN_WORKTREE_CAPABILITY = 'spawnWorktree';
exports.DEFAULT_WORKTREE_BASE = 'origin/main';
exports.DEFAULT_GIT_FETCH_TIMEOUT_MS = 30_000;
exports.DEFAULT_GIT_WORKTREE_TIMEOUT_MS = 60_000;
exports.DEFAULT_NPM_CI_TIMEOUT_MS = 120_000;
const MAX_BRANCH_LENGTH = 255;
const MAX_BASE_LENGTH = 255;
const MAX_PATH_LENGTH = 4096;
const MAX_DIRNAME_LENGTH = 200;
const WHITESPACE_RE = /\s/;
const DISALLOWED_PATH_CHARS_RE = /[`$;&|<>\\*?'"()!{}[\]]/;
function hasControlChar(value) {
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code <= 0x1f || code === 0x7f)
            return true;
    }
    return false;
}
/** Git env vars that would override `-C <dir>` if inherited from a hook or wrapper process. */
const GIT_OVERRIDE_ENV_KEYS = [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_COMMON_DIR',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
];
class WorktreeError extends Error {
    status;
    constructor(message, status = 400) {
        super(message);
        this.status = status;
        this.name = 'WorktreeError';
    }
}
exports.WorktreeError = WorktreeError;
function optionalEnvMs(name, fallback) {
    const raw = process.env[name];
    if (raw === undefined || raw === '')
        return fallback;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}
function gitEnv() {
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
    for (const key of GIT_OVERRIDE_ENV_KEYS)
        delete env[key];
    return env;
}
function runExecFile(file, args, options) {
    return new Promise(resolve => {
        (0, child_process_1.execFile)(file, [...args], {
            cwd: options.cwd,
            timeout: options.timeout,
            env: options.env,
            maxBuffer: options.maxBuffer ?? 2 * 1024 * 1024,
            encoding: 'utf8',
        }, (error, stdout, stderr) => {
            if (!error) {
                resolve({
                    ok: true,
                    stdout: String(stdout ?? ''),
                    stderr: String(stderr ?? ''),
                    code: 0,
                    killed: false,
                    signal: null,
                    message: '',
                });
                return;
            }
            const errRecord = error;
            resolve({
                ok: false,
                stdout: String(stdout ?? ''),
                stderr: String(stderr ?? ''),
                code: errRecord.code ?? null,
                killed: errRecord.killed === true,
                signal: errRecord.signal ?? null,
                message: error.message || String(error),
            });
        });
    });
}
/** Extract a concise, single-line diagnostic from command output (never dumps whole usage pages). */
function summarizeFailure(outcome, timeoutMs) {
    if (outcome.killed || outcome.code === 'ETIMEDOUT') {
        const secs = timeoutMs < 1000 ? `${timeoutMs}ms` : `${Math.round(timeoutMs / 1000)}s`;
        return `timed out after ${secs}`;
    }
    const lines = `${outcome.stderr}\n${outcome.stdout}`
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line.length > 0 && line !== 'npm error');
    if (lines.length) {
        const summary = lines.slice(0, 2).join('; ');
        return summary.length > 220 ? `${summary.slice(0, 217)}...` : summary;
    }
    const fallback = outcome.message.replace(/\s+/g, ' ').trim();
    return fallback.length > 220 ? `${fallback.slice(0, 217)}...` : fallback || 'command failed';
}
/** Expand leading `~` or `~/...` against HOME; never expands `~otheruser`. */
function expandHomeDir(raw) {
    const home = process.env.HOME || os.homedir();
    if (raw === '~')
        return home;
    if (raw.startsWith('~/'))
        return path.join(home, raw.slice(2));
    return raw;
}
/** Validate characters and structural safety of an explicit worktree target path. */
function validateExplicitWorktreePath(rawPath) {
    if (!rawPath || rawPath.length > MAX_PATH_LENGTH) {
        throw new WorktreeError('worktree.path must be a non-empty path (<= 4096 chars)', 400);
    }
    if (hasControlChar(rawPath)) {
        throw new WorktreeError('worktree.path contains disallowed control characters', 400);
    }
    if (DISALLOWED_PATH_CHARS_RE.test(rawPath)) {
        throw new WorktreeError('worktree.path contains disallowed characters', 400);
    }
    if (!rawPath.startsWith('/') && !rawPath.startsWith('~/')) {
        throw new WorktreeError('worktree.path must be an absolute path or start with ~/', 400);
    }
    const body = rawPath.startsWith('~/') ? rawPath.slice(2) : rawPath.slice(1);
    const segments = body.split('/').filter(Boolean);
    if (!segments.length) {
        throw new WorktreeError('worktree.path cannot name the filesystem root or home directory itself', 400);
    }
    if (segments.some(segment => segment === '.' || segment === '..')) {
        throw new WorktreeError('worktree.path must not contain "." or ".." path segments', 400);
    }
    const expanded = path.resolve(expandHomeDir(rawPath));
    if (expanded === '/' || expanded === path.resolve(expandHomeDir('~'))) {
        throw new WorktreeError('worktree.path cannot name the filesystem root or home directory itself', 400);
    }
    return expanded;
}
/** Validate the request `cwd` string before touching the filesystem or running git. */
function validateWorktreeCwdInput(raw) {
    if (typeof raw !== 'string' || !raw.trim()) {
        throw new WorktreeError('worktree requires cwd inside a git repository', 400);
    }
    if (raw.length > MAX_PATH_LENGTH || hasControlChar(raw)) {
        throw new WorktreeError('cwd contains disallowed characters', 400);
    }
    const expanded = expandHomeDir(raw);
    if (!path.isAbsolute(expanded)) {
        throw new WorktreeError('cwd must be an absolute path or start with ~ when creating a worktree', 400);
    }
    return path.resolve(expanded);
}
/**
 * Synchronous structural validation of a `worktree` launch payload.
 * Rejects malformed shapes, option-like refs, control chars, and unsafe explicit paths
 * before any async spawn starts or git command runs.
 */
function validateWorktreeRequest(raw) {
    if (!(0, helper_values_1.record)(raw) || Array.isArray(raw)) {
        throw new WorktreeError('worktree must be an object with a branch name', 400);
    }
    const branch = raw.branch;
    if (typeof branch !== 'string' || !branch) {
        throw new WorktreeError('worktree.branch must be a non-empty string', 400);
    }
    if (branch.length > MAX_BRANCH_LENGTH) {
        throw new WorktreeError(`worktree.branch must be at most ${MAX_BRANCH_LENGTH} characters`, 400);
    }
    if (hasControlChar(branch)) {
        throw new WorktreeError('worktree.branch contains disallowed control characters', 400);
    }
    if (branch.startsWith('-')) {
        throw new WorktreeError(`Invalid git branch name "${branch}": branch names cannot start with "-"`, 400);
    }
    if (branch.includes('@{')) {
        throw new WorktreeError(`Invalid git branch name "${branch}": reflog syntax "@{" is not allowed`, 400);
    }
    let base;
    if (raw.base !== undefined) {
        if (typeof raw.base !== 'string' || !raw.base) {
            throw new WorktreeError('worktree.base must be a non-empty string', 400);
        }
        if (raw.base.length > MAX_BASE_LENGTH || hasControlChar(raw.base) || WHITESPACE_RE.test(raw.base)) {
            throw new WorktreeError('worktree.base contains disallowed characters', 400);
        }
        if (raw.base.startsWith('-')) {
            throw new WorktreeError(`Invalid worktree base ref "${raw.base}": base refs cannot start with "-"`, 400);
        }
        base = raw.base;
    }
    let requestedPath;
    if (raw.path !== undefined) {
        if (typeof raw.path !== 'string') {
            throw new WorktreeError('worktree.path must be a string', 400);
        }
        validateExplicitWorktreePath(raw.path);
        requestedPath = raw.path;
    }
    return {
        branch,
        ...(base !== undefined ? { base } : {}),
        ...(requestedPath !== undefined ? { path: requestedPath } : {}),
    };
}
/**
 * Convert a git branch name into a safe single directory-name suffix for the default
 * `<repo-basename>-<branch slug>` sibling worktree path.
 */
function branchSlug(branch) {
    const cleaned = branch
        .replace(/[^A-Za-z0-9._-]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^[.-]+|[.-]+$/g, '');
    const hash = crypto.createHash('sha256').update(branch).digest('hex').slice(0, 8);
    const slug = cleaned || `wt-${hash}`;
    if (Buffer.byteLength(slug, 'utf8') <= 120)
        return slug;
    return `${slug.slice(0, 100).replace(/[.-]+$/, '') || 'wt'}-${hash}`;
}
/** Resolve realpath of the deepest existing ancestor of `targetPath`, then re-append missing tail segments. */
function resolveTargetRealPath(targetPath) {
    const abs = path.resolve(targetPath);
    const tail = [];
    let cursor = abs;
    for (;;) {
        try {
            const real = fs.realpathSync(cursor);
            return tail.length ? path.join(real, ...tail.reverse()) : real;
        }
        catch {
            const parent = path.dirname(cursor);
            if (parent === cursor)
                return abs;
            tail.push(path.basename(cursor));
            cursor = parent;
        }
    }
}
function sameOrInside(candidate, root) {
    return candidate === root || candidate.startsWith(root + path.sep);
}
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
async function prepareSessionWorktree(rawCwd, rawRequest, options = {}) {
    const request = validateWorktreeRequest(rawRequest);
    const resolvedCwd = validateWorktreeCwdInput(rawCwd);
    const gitBin = options.gitBin || 'git';
    const npmBin = options.npmBin || 'npm';
    const fetchTimeoutMs = options.fetchTimeoutMs ?? optionalEnvMs('PI_DISH_WORKTREE_FETCH_TIMEOUT_MS', exports.DEFAULT_GIT_FETCH_TIMEOUT_MS);
    const worktreeTimeoutMs = options.worktreeTimeoutMs ?? exports.DEFAULT_GIT_WORKTREE_TIMEOUT_MS;
    const npmCiTimeoutMs = options.npmCiTimeoutMs ?? optionalEnvMs('PI_DISH_WORKTREE_NPM_CI_TIMEOUT_MS', exports.DEFAULT_NPM_CI_TIMEOUT_MS);
    const env = gitEnv();
    let cwdStat;
    try {
        cwdStat = fs.statSync(resolvedCwd);
    }
    catch {
        throw new WorktreeError(`Refused: cwd does not exist: ${resolvedCwd}`, 400);
    }
    if (!cwdStat.isDirectory()) {
        throw new WorktreeError(`Refused: cwd is not a directory: ${resolvedCwd}`, 400);
    }
    // Locate repository root.
    const top = await runExecFile(gitBin, ['-C', resolvedCwd, 'rev-parse', '--show-toplevel'], {
        timeout: 10_000,
        env,
    });
    if (!top.ok || !top.stdout.trim()) {
        throw new WorktreeError(`Refused: cwd is not inside a git repository: ${resolvedCwd}`, 400);
    }
    const repoRoot = path.resolve(top.stdout.trim());
    if (repoRoot === '/') {
        throw new WorktreeError('Refused: cannot create a worktree from a repository rooted at /', 400);
    }
    // Validate branch name syntactically via git check-ref-format --branch (run outside repo so shorthand cannot expand).
    const checkRef = await runExecFile(gitBin, ['check-ref-format', '--branch', request.branch], {
        cwd: '/',
        timeout: 10_000,
        env,
    });
    if (!checkRef.ok || checkRef.stdout.trim() !== request.branch) {
        throw new WorktreeError(`Refused: invalid git branch name "${request.branch}"`, 400);
    }
    // Refuse if the local branch already exists.
    const existingRef = await runExecFile(gitBin, ['-C', repoRoot, 'show-ref', '--verify', '--quiet', `refs/heads/${request.branch}`], {
        timeout: 10_000,
        env,
    });
    if (existingRef.ok) {
        throw new WorktreeError(`Refused: git branch "${request.branch}" already exists`, 409);
    }
    if (existingRef.code !== 1) {
        throw new WorktreeError(`Failed to inspect git refs in ${repoRoot}: ${summarizeFailure(existingRef, 10_000)}`, 500);
    }
    // Resolve target path: explicit path or default `<parent>/<repo-basename>-<branch-slug>`.
    let targetPath;
    if (request.path !== undefined) {
        targetPath = validateExplicitWorktreePath(request.path);
    }
    else {
        const repoBase = path.basename(repoRoot);
        let dirname = `${repoBase}-${branchSlug(request.branch)}`;
        if (Buffer.byteLength(dirname, 'utf8') > MAX_DIRNAME_LENGTH) {
            const hash = crypto.createHash('sha256').update(request.branch).digest('hex').slice(0, 8);
            dirname = `${repoBase.slice(0, 80)}-${branchSlug(request.branch).slice(0, 80)}-${hash}`;
        }
        targetPath = path.join(path.dirname(repoRoot), dirname);
    }
    if (hasControlChar(targetPath) || DISALLOWED_PATH_CHARS_RE.test(path.basename(targetPath))) {
        throw new WorktreeError(`Refused: resolved worktree path contains disallowed characters: ${targetPath}`, 400);
    }
    // Refuse if the target path already exists (including broken symlinks).
    if (fs.lstatSync(targetPath, { throwIfNoEntry: false })) {
        throw new WorktreeError(`Refused: worktree path already exists: ${targetPath}`, 409);
    }
    // Refuse targeting the repo root itself or anywhere inside the repository's git directory.
    const commonDirOutcome = await runExecFile(gitBin, ['-C', repoRoot, 'rev-parse', '--git-common-dir'], {
        timeout: 10_000,
        env,
    });
    const gitCommonDir = commonDirOutcome.ok && commonDirOutcome.stdout.trim()
        ? path.resolve(repoRoot, commonDirOutcome.stdout.trim())
        : path.join(repoRoot, '.git');
    const realRepo = resolveTargetRealPath(repoRoot);
    const realGitCommon = resolveTargetRealPath(gitCommonDir);
    const realDotGit = resolveTargetRealPath(path.join(repoRoot, '.git'));
    const realTarget = resolveTargetRealPath(targetPath);
    if (realTarget === realRepo || sameOrInside(realTarget, realGitCommon) || sameOrInside(realTarget, realDotGit)) {
        throw new WorktreeError(`Refused: worktree path cannot be the repository root or inside .git: ${targetPath}`, 400);
    }
    const base = request.base ?? exports.DEFAULT_WORKTREE_BASE;
    const warnings = [];
    // Step 1: git fetch origin (non-fatal; warn).
    const fetchOutcome = await runExecFile(gitBin, ['-C', repoRoot, 'fetch', 'origin'], {
        timeout: fetchTimeoutMs,
        env,
    });
    if (!fetchOutcome.ok) {
        warnings.push(`git fetch origin failed (${summarizeFailure(fetchOutcome, fetchTimeoutMs)})`);
    }
    // Verify base resolves to a commit before mutating anything.
    const baseCheck = await runExecFile(gitBin, ['-C', repoRoot, 'rev-parse', '--verify', '--end-of-options', `${base}^{commit}`], {
        timeout: 10_000,
        env,
    });
    if (!baseCheck.ok) {
        const fetchHint = warnings.length ? ` (${warnings[0]})` : '';
        throw new WorktreeError(`Refused: base ref "${base}" does not resolve to a commit in ${repoRoot}${fetchHint}`, 400);
    }
    // Step 2: git worktree add -b <branch> -- <path> <base>.
    const addOutcome = await runExecFile(gitBin, ['-C', repoRoot, 'worktree', 'add', '-b', request.branch, '--', targetPath, base], { timeout: worktreeTimeoutMs, env });
    if (!addOutcome.ok) {
        const detail = summarizeFailure(addOutcome, worktreeTimeoutMs);
        const status = /already exists|already checked out/i.test(detail) ? 409 : 400;
        throw new WorktreeError(`Refused: git worktree add failed: ${detail}`, status);
    }
    // Step 3: if package-lock.json exists in the new worktree, run npm ci --allow-remote=root (non-fatal; warn).
    const lockfilePath = path.join(targetPath, 'package-lock.json');
    let hasLockfile = false;
    try {
        hasLockfile = fs.statSync(lockfilePath).isFile();
    }
    catch { }
    if (hasLockfile) {
        const npmOutcome = await runExecFile(npmBin, ['ci', '--allow-remote=root'], {
            cwd: targetPath,
            timeout: npmCiTimeoutMs,
            env: { ...process.env },
            maxBuffer: 4 * 1024 * 1024,
        });
        if (!npmOutcome.ok) {
            warnings.push(`npm ci --allow-remote=root failed (${summarizeFailure(npmOutcome, npmCiTimeoutMs)})`);
        }
    }
    return {
        path: targetPath,
        branch: request.branch,
        base,
        ...(warnings.length ? { warnings } : {}),
    };
}
