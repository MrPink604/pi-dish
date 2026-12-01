// Generated from src/core/session-worktree.ts; edit that source and run npm run build:core.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.WorktreeError = exports.DEFAULT_ROLLBACK_TIMEOUT_MS = exports.MAX_NPM_CI_TIMEOUT_MS = exports.DEFAULT_NPM_CI_TIMEOUT_MS = exports.DEFAULT_GIT_WORKTREE_TIMEOUT_MS = exports.MAX_GIT_FETCH_TIMEOUT_MS = exports.DEFAULT_GIT_FETCH_TIMEOUT_MS = exports.DEFAULT_WORKTREE_BASE = exports.SPAWN_WORKTREE_CAPABILITY = void 0;
exports.resolveCappedTimeoutMs = resolveCappedTimeoutMs;
exports.expandHomeDir = expandHomeDir;
exports.validateWorktreeCwdInput = validateWorktreeCwdInput;
exports.validateWorktreeRequest = validateWorktreeRequest;
exports.branchSlug = branchSlug;
exports.removeWorkerWorktree = removeWorkerWorktree;
exports.rollbackSessionWorktree = rollbackSessionWorktree;
exports.prepareSessionWorktreeForLaunch = prepareSessionWorktreeForLaunch;
exports.prepareSessionWorktree = prepareSessionWorktree;
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const child_process_1 = require("child_process");
const helper_values_1 = require("./helper-values");
const host_identity_1 = require("./host-identity");
/** Host capability advertised via GET /api/host when server-side spawn worktrees are supported. */
exports.SPAWN_WORKTREE_CAPABILITY = 'spawnWorktree';
exports.DEFAULT_WORKTREE_BASE = 'origin/main';
/**
 * Server-side worktree + launch timeouts stay strictly inside the CLI's 240 s
 * poll budget and bot-relay's 270 s timeout:
 * fetch (<= 30 s) + worktree add (45 s) + npm ci (<= 120 s) + launch (30 s) = 225 s < 240 s.
 */
exports.DEFAULT_GIT_FETCH_TIMEOUT_MS = 30_000;
exports.MAX_GIT_FETCH_TIMEOUT_MS = 30_000;
exports.DEFAULT_GIT_WORKTREE_TIMEOUT_MS = 45_000;
exports.DEFAULT_NPM_CI_TIMEOUT_MS = 120_000;
exports.MAX_NPM_CI_TIMEOUT_MS = 120_000;
exports.DEFAULT_ROLLBACK_TIMEOUT_MS = 15_000;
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
/** Read a positive ms env override, capped at `maxMs` so server budgets never outgrow CLI/relay timeouts. */
function resolveCappedTimeoutMs(envName, fallback, maxMs) {
    const raw = process.env[envName];
    if (raw === undefined || raw === '')
        return Math.min(fallback, maxMs);
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0)
        return Math.min(fallback, maxMs);
    return Math.min(Math.floor(parsed), maxMs);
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
const npmGroups = new Set();
function signalNpmGroup(pid, signal) {
    try {
        process.kill(-pid, signal);
    }
    catch (error) {
        if (error.code !== 'ESRCH')
            console.warn(`Could not send ${signal} to npm group ${pid}:`, error);
    }
}
function stopWorktreeInstalls() {
    for (const pid of npmGroups)
        signalNpmGroup(pid, 'SIGKILL');
}
/**
 * Run `npm ci --allow-remote=root` without a shell, placing it in its own POSIX
 * process group (`detached: true`) so a timeout terminates npm and any child
 * build/install processes together via `process.kill(-pid)`.
 */
function runNpmCi(npmBin, cwd, timeoutMs, maxBuffer = 4 * 1024 * 1024) {
    return new Promise(resolve => {
        const detached = process.platform !== 'win32';
        const child = (0, child_process_1.spawn)(npmBin, ['ci', '--allow-remote=root'], {
            cwd,
            env: { ...process.env },
            stdio: ['ignore', 'pipe', 'pipe'],
            detached,
        });
        const stdoutChunks = [];
        const stderrChunks = [];
        let stdoutBytes = 0;
        let stderrBytes = 0;
        let timedOut = false;
        let settled = false;
        let killEscalation;
        const pgid = detached ? child.pid : undefined;
        if (pgid !== undefined) {
            // The signal-driven server exit need not close its HTTP listener.
            if (!npmGroups.size)
                process.once('exit', stopWorktreeInstalls);
            npmGroups.add(pgid);
        }
        const killGroup = (signal) => {
            if (pgid !== undefined)
                signalNpmGroup(pgid, signal);
            else
                child.kill(signal);
        };
        const timer = setTimeout(() => {
            timedOut = true;
            killGroup('SIGTERM');
            killEscalation = setTimeout(() => { killGroup('SIGKILL'); }, 2000);
            killEscalation.unref();
        }, timeoutMs);
        timer.unref();
        const finish = (outcome) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            if (killEscalation)
                clearTimeout(killEscalation);
            if (pgid !== undefined) {
                signalNpmGroup(pgid, 'SIGKILL');
                npmGroups.delete(pgid);
                if (!npmGroups.size)
                    process.off('exit', stopWorktreeInstalls);
            }
            child.stdout.destroy();
            child.stderr.destroy();
            resolve(outcome);
        };
        child.stdout.on('data', (chunk) => {
            if (stdoutBytes >= maxBuffer)
                return;
            const take = chunk.subarray(0, maxBuffer - stdoutBytes);
            stdoutBytes += take.length;
            stdoutChunks.push(take);
        });
        child.stderr.on('data', (chunk) => {
            if (stderrBytes >= maxBuffer)
                return;
            const take = chunk.subarray(0, maxBuffer - stderrBytes);
            stderrBytes += take.length;
            stderrChunks.push(take);
        });
        child.once('error', (error) => {
            finish({
                ok: false,
                stdout: Buffer.concat(stdoutChunks).toString('utf8'),
                stderr: Buffer.concat(stderrChunks).toString('utf8'),
                code: error.code ?? null,
                killed: timedOut,
                signal: null,
                message: error.message || String(error),
            });
        });
        child.once('exit', (code, signal) => {
            const stdout = Buffer.concat(stdoutChunks).toString('utf8');
            const stderr = Buffer.concat(stderrChunks).toString('utf8');
            if (code === 0 && !timedOut) {
                finish({ ok: true, stdout, stderr, code: 0, killed: false, signal: null, message: '' });
                return;
            }
            finish({
                ok: false,
                stdout,
                stderr,
                code,
                killed: timedOut,
                signal,
                message: timedOut ? `timed out after ${timeoutMs}ms` : `exited with code ${String(code ?? signal ?? 'unknown')}`,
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
        catch (error) {
            if (error.code !== 'ENOENT' || fs.lstatSync(cursor, { throwIfNoEntry: false }))
                throw error;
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
async function checkedGit(root, args, gitBin = 'git', timeout = exports.DEFAULT_ROLLBACK_TIMEOUT_MS) {
    const result = await runExecFile(gitBin, ['-C', root, ...args], { timeout, env: gitEnv() });
    if (!result.ok)
        throw new WorktreeError(`git ${args[0]} failed: ${summarizeFailure(result, timeout)}`);
    return result.stdout;
}
async function listedWorktrees(root, gitBin = 'git', timeout = exports.DEFAULT_ROLLBACK_TIMEOUT_MS) {
    const list = await checkedGit(root, ['worktree', 'list', '--porcelain', '-z'], gitBin, timeout);
    return list.split('\0\0').filter(Boolean).map(entry => {
        const [first, ...fields] = entry.split('\0');
        if (!first.startsWith('worktree /'))
            throw new WorktreeError('Unrecognized git worktree list');
        return { path: first.slice(9), head: fields.find(f => f.startsWith('HEAD '))?.slice(5),
            branch: fields.find(f => f.startsWith('branch '))?.slice(7) };
    });
}
function gitFileId(target) {
    const stat = fs.lstatSync(path.join(target, '.git'), { bigint: true });
    if (!stat.isFile())
        throw new WorktreeError('Expected a linked checkout gitfile');
    return stat.birthtimeNs > 0n ? `${(0, host_identity_1.getHostId)()}:${stat.dev}:${stat.ino}:${stat.birthtimeNs}` : '';
}
async function inspectCheckout(tree, rollback) {
    const { repoRoot, path: target, branch } = tree;
    const trees = await listedWorktrees(repoRoot);
    const main = trees[0];
    const entry = trees.find(w => w.path === target);
    if (!main || !entry?.head || entry === main || entry.branch !== `refs/heads/${branch}` || repoRoot === target ||
        !trees.some(w => w.path === repoRoot) ||
        trees.some(w => w !== entry && (sameOrInside(w.path, target) || sameOrInside(target, w.path)))) {
        throw new WorktreeError('not the recorded linked worktree and branch');
    }
    if (await checkedGit(target, ['rev-parse', '--show-toplevel']) !== `${target}\n` ||
        await checkedGit(target, ['symbolic-ref', 'HEAD']) !== `${entry.branch}\n`)
        throw new WorktreeError('checkout changed');
    const status = await checkedGit(target, ['-c', 'core.fsmonitor=false', 'status', '--porcelain', '-z', '--untracked-files=all',
        '--ignore-submodules=none', ...(rollback ? [] : ['--ignored=matching'])]);
    if ((status && !(tree.ranNpmCi && status === '!! node_modules/\0')) ||
        /(?:^|\0)[a-zS] /.test(await checkedGit(target, ['ls-files', '-v', '-z']))) {
        throw new WorktreeError('checkout has local files, edits or hidden index entries');
    }
    return { head: entry.head, mainHead: main.branch ? main.head : undefined };
}
async function removeCheckedCheckout(tree, expectedHead, force) {
    if (await checkedGit(tree.path, ['rev-parse', 'HEAD']) !== `${expectedHead}\n` ||
        !tree.gitFileId || gitFileId(tree.path) !== tree.gitFileId)
        throw new WorktreeError('checkout identity or HEAD changed');
    // Check observable process cwds immediately before removal. Processes can exit during the scan;
    // procfs also withholds cwd from unprivileged callers for protected processes.
    for (const pid of fs.readdirSync('/proc')) {
        if (!/^\d+$/.test(pid))
            continue;
        let cwd;
        try {
            cwd = fs.readlinkSync(`/proc/${pid}/cwd`);
        }
        catch (error) {
            const code = error.code;
            if (code === 'ENOENT' || code === 'ESRCH' || code === 'EACCES' || code === 'EPERM')
                continue;
            throw error;
        }
        if (sameOrInside(cwd, tree.path))
            throw new WorktreeError(`checkout is in use by process ${pid}`);
    }
    await checkedGit(tree.repoRoot, ['worktree', 'remove', ...(force ? ['--force'] : []), '--', tree.path]);
}
/** Keep the branch. A refusal (including any git/FS error) is a diagnostic, never a force retry. */
async function removeWorkerWorktree(tree) {
    try {
        if (!tree.gitFileId?.startsWith(`${(0, host_identity_1.getHostId)()}:`))
            return 'owner host or gitfile identity unconfirmed';
        const { head, mainHead } = await inspectCheckout(tree, false);
        const bases = [mainHead, tree.remoteBase?.startsWith('refs/remotes/') ? tree.remoteBase : undefined];
        for (const base of bases) {
            if (!base)
                continue;
            const merged = await runExecFile('git', ['-C', tree.repoRoot, 'merge-base', '--is-ancestor', head, base], { timeout: exports.DEFAULT_ROLLBACK_TIMEOUT_MS, env: gitEnv() });
            if (merged.code === 1)
                continue; // Not an ancestor. Other errors are not negative ancestry evidence.
            if (!merged.ok)
                throw new WorktreeError(summarizeFailure(merged, exports.DEFAULT_ROLLBACK_TIMEOUT_MS));
            await removeCheckedCheckout(tree, head, false);
            return null;
        }
        return 'cannot prove worker HEAD is merged into main checkout or recorded remote base';
    }
    catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
}
/**
 * Remove a freshly created worktree and delete its newly created branch after a
 * failed session launch so retries do not hit 409. Returns null on full success,
 * or a diagnostic string describing what failed to roll back.
 */
async function rollbackSessionWorktree({ worktree, baseSha }) {
    try {
        const { head } = await inspectCheckout(worktree, true);
        if (head !== baseSha)
            return 'worker branch advanced since creation';
        await removeCheckedCheckout(worktree, baseSha, true);
        await checkedGit(worktree.repoRoot, ['update-ref', '--no-deref', '-d', `refs/heads/${worktree.branch}`, baseSha]);
        return null;
    }
    catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
}
/**
 * Prepare a git worktree and retain its starting commit privately for failed-launch rollback.
 */
async function prepareSessionWorktreeForLaunch(rawCwd, rawRequest, options = {}) {
    const request = validateWorktreeRequest(rawRequest);
    const resolvedCwd = validateWorktreeCwdInput(rawCwd);
    const gitBin = options.gitBin || 'git';
    const npmBin = options.npmBin || 'npm';
    const fetchTimeoutMs = options.fetchTimeoutMs ?? resolveCappedTimeoutMs('PI_DISH_WORKTREE_FETCH_TIMEOUT_MS', exports.DEFAULT_GIT_FETCH_TIMEOUT_MS, exports.MAX_GIT_FETCH_TIMEOUT_MS);
    const worktreeTimeoutMs = options.worktreeTimeoutMs ?? exports.DEFAULT_GIT_WORKTREE_TIMEOUT_MS;
    const npmCiTimeoutMs = options.npmCiTimeoutMs ?? resolveCappedTimeoutMs('PI_DISH_WORKTREE_NPM_CI_TIMEOUT_MS', exports.DEFAULT_NPM_CI_TIMEOUT_MS, exports.MAX_NPM_CI_TIMEOUT_MS);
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
    const repoRoot = fs.realpathSync(top.stdout.replace(/\n$/, ''));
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
    const common = await checkedGit(repoRoot, ['rev-parse', '--git-common-dir'], gitBin, 10_000);
    const realGitCommon = fs.realpathSync(path.resolve(repoRoot, common.replace(/\n$/, '')));
    const trees = await listedWorktrees(repoRoot, gitBin, 10_000);
    targetPath = resolveTargetRealPath(targetPath);
    // Git can list the admin directory rather than the main checkout for --separate-git-dir.
    let insideCheckout = false;
    for (let dir = path.dirname(targetPath); dir !== path.dirname(dir); dir = path.dirname(dir)) {
        if (fs.lstatSync(path.join(dir, '.git'), { throwIfNoEntry: false })) {
            insideCheckout = true;
            break;
        }
    }
    if (!trees.length || insideCheckout || sameOrInside(targetPath, realGitCommon) ||
        trees.some(tree => sameOrInside(targetPath, resolveTargetRealPath(tree.path)))) {
        throw new WorktreeError(`Refused: worktree path cannot be inside the repository root or .git: ${targetPath}`, 400);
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
    const baseSha = baseCheck.stdout.trim();
    // Capture the actual remote-tracking ref, not a shorthand to reinterpret at cleanup time.
    const symbolic = (await checkedGit(repoRoot, ['rev-parse', '--symbolic-full-name', '--verify', '--end-of-options', base], gitBin)).trim();
    const remoteBase = symbolic.startsWith('refs/heads/')
        ? (await checkedGit(repoRoot, ['for-each-ref', '--format=%(upstream)', '--', symbolic], gitBin)).trim() : symbolic;
    // Step 2: git worktree add --no-track -b <branch> -- <path> <base>.
    // `--no-track` ensures the new feature branch never inherits origin/main as its upstream.
    const addOutcome = await runExecFile(gitBin, ['-C', repoRoot, 'worktree', 'add', '--no-track', '-b', request.branch, '--', targetPath, baseSha], { timeout: worktreeTimeoutMs, env });
    if (!addOutcome.ok) {
        const detail = summarizeFailure(addOutcome, worktreeTimeoutMs);
        const status = /already exists|already checked out/i.test(detail) ? 409 : 400;
        throw new WorktreeError(`Refused: git worktree add failed: ${detail}`, status);
    }
    const checkoutId = gitFileId(targetPath);
    // Step 3: if package-lock.json exists in the new worktree, run npm ci --allow-remote=root (non-fatal; warn).
    const lockfilePath = path.join(targetPath, 'package-lock.json');
    let hasLockfile = false;
    try {
        hasLockfile = fs.statSync(lockfilePath).isFile();
    }
    catch { }
    if (hasLockfile) {
        const npmOutcome = await runNpmCi(npmBin, targetPath, npmCiTimeoutMs);
        if (!npmOutcome.ok) {
            warnings.push(`npm ci --allow-remote=root failed (${summarizeFailure(npmOutcome, npmCiTimeoutMs)})`);
        }
    }
    return {
        baseSha,
        worktree: {
            repoRoot, gitFileId: checkoutId,
            path: targetPath,
            branch: request.branch,
            base,
            ...(remoteBase.startsWith('refs/remotes/') ? { remoteBase } : {}),
            ...(hasLockfile ? { ranNpmCi: true } : {}),
            ...(warnings.length ? { warnings } : {}),
        },
    };
}
/** Convenience wrapper returning the wire-visible prepared worktree metadata. */
async function prepareSessionWorktree(rawCwd, rawRequest, options = {}) {
    return (await prepareSessionWorktreeForLaunch(rawCwd, rawRequest, options)).worktree;
}
