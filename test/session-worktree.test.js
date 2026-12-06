// Generated test/tool from test/session-worktree.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * Focused unit and end-to-end server tests for server-side git worktree creation
 * during session spawn (`src/core/session-worktree.ts` + `POST /api/sessions/new`).
 */
const test = require("node:test");
const assert = require("node:assert");
const node_child_process_1 = require("node:child_process");
const node_events_1 = require("node:events");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const test_env_js_1 = require("./test-env.js");
const test_types_js_1 = require("./test-types.js");
const worktreeMod = require('../lib/session-worktree');
const { branchSlug, MAX_GIT_FETCH_TIMEOUT_MS, MAX_NPM_CI_TIMEOUT_MS, prepareSessionWorktree, resolveCappedTimeoutMs, SPAWN_WORKTREE_CAPABILITY, validateWorktreeRequest, WorktreeError, } = worktreeMod;
const { createSessionOperations } = require('../lib/session-operations');
const { LaunchError } = require('../lib/session-launch');
const SERVER = path.join(__dirname, '..', 'server.js');
const FAKE_RPC_PI = path.join(__dirname, 'fixtures', 'fake-rpc-pi.js');
const ownedDirs = new Set();
const children = new Map();
const originalHome = process.env.HOME;
test.before(() => { process.env.HOME = makeTempDir('pi-dish-wt-home-'); });
test.after(async () => {
    if (originalHome === undefined)
        delete process.env.HOME;
    else
        process.env.HOME = originalHome;
    for (const child of children.keys()) {
        if (child.pid !== undefined && child.exitCode === null && child.signalCode === null && !child.killed) {
            child.kill('SIGTERM');
        }
    }
    await Promise.all(children.values());
    for (const dir of ownedDirs) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
function makeTempDir(prefix) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    ownedDirs.add(dir);
    return dir;
}
function runGit(cwd, args) {
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
    delete env.GIT_DIR;
    delete env.GIT_WORK_TREE;
    delete env.GIT_INDEX_FILE;
    return (0, node_child_process_1.execFileSync)('git', ['-C', cwd, ...args], { encoding: 'utf8', env }).trim();
}
function mockProcessList(t, pids = []) {
    const readdir = fs.readdirSync;
    // Editors can start Git helpers inside temporary worktrees. Only enumerate fixture processes.
    t.mock.method(fs, 'readdirSync', (dir, ...args) => dir === '/proc' ? pids.map(String) : Reflect.apply(readdir, fs, [dir, ...args]));
}
/** Create an isolated temp git repo with a local bare `origin` remote and optional initial files. */
function createFixtureRepo(files = {}) {
    const root = makeTempDir('pi-dish-wt-');
    const originDir = path.join(root, 'origin.git');
    const repoDir = path.join(root, 'demo-repo');
    (0, node_child_process_1.execFileSync)('git', ['init', '-q', '--bare', '-b', 'main', originDir], { encoding: 'utf8' });
    (0, node_child_process_1.execFileSync)('git', ['init', '-q', '-b', 'main', repoDir], { encoding: 'utf8' });
    runGit(repoDir, ['config', 'user.email', 'test@example.com']);
    runGit(repoDir, ['config', 'user.name', 'Test User']);
    fs.writeFileSync(path.join(repoDir, 'README.md'), '# demo\n');
    fs.mkdirSync(path.join(repoDir, 'src', 'nested'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'src', 'nested', 'index.txt'), 'nested\n');
    for (const [rel, content] of Object.entries(files)) {
        const abs = path.join(repoDir, rel);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content);
    }
    runGit(repoDir, ['add', '.']);
    runGit(repoDir, ['commit', '-q', '-m', 'initial commit']);
    runGit(repoDir, ['remote', 'add', 'origin', originDir]);
    runGit(repoDir, ['push', '-q', '-u', 'origin', 'main']);
    const initialCommit = runGit(repoDir, ['rev-parse', 'HEAD']);
    return { root, repoDir, originDir, initialCommit };
}
function freePort() {
    return new Promise((resolve, reject) => {
        const probe = net.createServer();
        probe.once('error', reject);
        probe.listen(0, '127.0.0.1', () => {
            const address = probe.address();
            if (address === null || typeof address === 'string') {
                probe.close(() => reject(new Error('Expected loopback TCP address')));
                return;
            }
            const { port } = address;
            probe.close(error => error ? reject(error) : resolve(port));
        });
    });
}
async function bootServer(extraEnv = {}) {
    const home = makeTempDir('pi-dish-wt-home-');
    const tmuxRoot = makeTempDir('pi-dish-wt-tmux-');
    fs.mkdirSync(path.join(home, '.pi', 'agent', 'sessions'), { recursive: true });
    fs.mkdirSync(path.join(home, '.pi', 'dish'), { recursive: true });
    const port = await freePort();
    const env = {
        ...(0, test_env_js_1.sanitizeTestEnv)(process.env),
        HOME: home,
        PORT: String(port),
        TMUX_TMPDIR: tmuxRoot,
        PI_DISH_HEADLESS: 'rpc',
        PI_DISH_PI_COMMAND: `${process.execPath} ${FAKE_RPC_PI}`,
        PI_OFFLINE: '1',
        ...extraEnv,
    };
    delete env.PI_DISH_TOKEN;
    const child = (0, node_child_process_1.spawn)(process.execPath, [SERVER], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    children.set(child, new Promise(resolve => child.once('close', () => resolve())));
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.stdout.resume();
    const base = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(`${base}/api/host`);
            if (res.ok)
                return { base, home, child };
        }
        catch { }
        await new Promise(resolve => setTimeout(resolve, 40));
    }
    throw new Error(`server did not start within 10s: ${stderr}`);
}
test('happy path: creates sibling worktree from subdirectory cwd, fetches origin, and supports custom base/path', async () => {
    const fixture = createFixtureRepo({
        'package.json': JSON.stringify({ name: 'wt-ok', version: '1.0.0' }),
        'package-lock.json': JSON.stringify({
            name: 'wt-ok',
            version: '1.0.0',
            lockfileVersion: 3,
            requires: true,
            packages: { '': { name: 'wt-ok', version: '1.0.0' } },
        }),
    });
    // Push a newer commit to bare origin from a temporary second clone so `git fetch origin` actually updates origin/main.
    const pusher = path.join(fixture.root, 'pusher');
    (0, node_child_process_1.execFileSync)('git', ['clone', '-q', '-b', 'main', fixture.originDir, pusher], { encoding: 'utf8' });
    runGit(pusher, ['config', 'user.email', 'test@example.com']);
    runGit(pusher, ['config', 'user.name', 'Test User']);
    fs.writeFileSync(path.join(pusher, 'UPSTREAM.txt'), 'from origin\n');
    runGit(pusher, ['add', 'UPSTREAM.txt']);
    runGit(pusher, ['commit', '-q', '-m', 'upstream commit']);
    runGit(pusher, ['push', '-q', 'origin', 'main']);
    const upstreamCommit = runGit(pusher, ['rev-parse', 'HEAD']);
    // Call from a nested subdirectory: repo root must come from rev-parse --show-toplevel, sibling of demo-repo.
    const nestedCwd = path.join(fixture.repoDir, 'src', 'nested');
    const prepared = await prepareSessionWorktree(nestedCwd, { branch: 'feat/spawn-wt' });
    const expectedPath = path.join(fs.realpathSync(fixture.root), `demo-repo-${branchSlug('feat/spawn-wt')}`);
    assert.equal(prepared.path, expectedPath);
    assert.equal(prepared.branch, 'feat/spawn-wt');
    assert.equal(prepared.base, 'origin/main');
    assert.equal(prepared.warnings, undefined, 'offline zero-dep npm ci and local origin fetch produce no warnings');
    assert.equal(fs.readFileSync(path.join(prepared.path, 'UPSTREAM.txt'), 'utf8'), 'from origin\n');
    assert.equal(runGit(prepared.path, ['rev-parse', '--abbrev-ref', 'HEAD']), 'feat/spawn-wt');
    assert.equal(runGit(prepared.path, ['rev-parse', 'HEAD']), upstreamCommit);
    // DO 1: --no-track ensures the new branch never tracks origin/main.
    assert.throws(() => runGit(prepared.path, ['rev-parse', '--verify', '--quiet', 'feat/spawn-wt@{upstream}']), 'new branch must not have an upstream tracking ref pointing at origin/main');
    // Explicit path + explicit base (initialCommit) creates a separate worktree at the requested path.
    const customPath = path.join(fixture.root, 'custom-wt-dir');
    const custom = await prepareSessionWorktree(fixture.repoDir, {
        branch: 'fix/older-base',
        base: fixture.initialCommit,
        path: customPath,
    });
    assert.equal(custom.path, path.resolve(customPath));
    assert.equal(custom.branch, 'fix/older-base');
    assert.equal(custom.base, fixture.initialCommit);
    assert.equal(runGit(custom.path, ['rev-parse', 'HEAD']), fixture.initialCommit);
    assert.equal(fs.existsSync(path.join(custom.path, 'UPSTREAM.txt')), false);
});
test('refusals create nothing: non-git cwd, missing cwd, existing branch, existing path, bad base, and unsafe paths', async () => {
    const fixture = createFixtureRepo();
    const nonGitDir = makeTempDir('pi-dish-wt-nongit-');
    const branchesBefore = () => runGit(fixture.repoDir, ['branch', '--list']).split('\n').map(s => s.trim()).filter(Boolean);
    const worktreesBefore = () => runGit(fixture.repoDir, ['worktree', 'list', '--porcelain']);
    const initBranches = branchesBefore();
    const initWorktrees = worktreesBefore();
    // 1. Non-git cwd
    await assert.rejects(() => prepareSessionWorktree(nonGitDir, { branch: 'feat/non-git' }), (error) => error instanceof WorktreeError && error.status === 400 && /not inside a git repository/i.test(error.message));
    assert.equal(fs.existsSync(path.join(path.dirname(nonGitDir), `${path.basename(nonGitDir)}-feat-non-git`)), false);
    // 2. Missing cwd
    await assert.rejects(() => prepareSessionWorktree(path.join(fixture.root, 'does-not-exist'), { branch: 'feat/missing' }), (error) => error instanceof WorktreeError && error.status === 400 && /does not exist/i.test(error.message));
    // 3. Branch already exists ("main")
    const mainSibling = path.join(fs.realpathSync(fixture.root), 'demo-repo-main');
    await assert.rejects(() => prepareSessionWorktree(fixture.repoDir, { branch: 'main' }), (error) => error instanceof WorktreeError && error.status === 409 && /already exists/i.test(error.message));
    assert.equal(fs.existsSync(mainSibling), false, 'existing branch refusal creates no directory');
    // 4. Target path already exists (directory, file, and broken symlink)
    const existingDir = path.join(fixture.root, 'already-dir');
    fs.mkdirSync(existingDir);
    await assert.rejects(() => prepareSessionWorktree(fixture.repoDir, { branch: 'feat/dir-clash', path: existingDir }), (error) => error instanceof WorktreeError && error.status === 409 && /path already exists/i.test(error.message));
    const existingFile = path.join(fixture.root, 'already-file');
    fs.writeFileSync(existingFile, 'occupied');
    await assert.rejects(() => prepareSessionWorktree(fixture.repoDir, { branch: 'feat/file-clash', path: existingFile }), (error) => error instanceof WorktreeError && error.status === 409 && /path already exists/i.test(error.message));
    const brokenLink = path.join(fixture.root, 'broken-link');
    fs.symlinkSync(path.join(fixture.root, 'no-such-target'), brokenLink);
    await assert.rejects(() => prepareSessionWorktree(fixture.repoDir, { branch: 'feat/link-clash', path: brokenLink }), (error) => error instanceof WorktreeError && error.status === 409 && /path already exists/i.test(error.message));
    // 5. Disallowed path characters, traversal, relative path, or targeting .git
    for (const badPath of [
        'relative/path',
        '/tmp/foo/../bar',
        '/tmp/bad;path',
        '/tmp/bad$(id)',
        '/tmp/bad\nline',
        '/',
    ]) {
        assert.throws(() => validateWorktreeRequest({ branch: 'feat/ok', path: badPath }), (error) => error instanceof WorktreeError && error.status === 400, `should reject unsafe path: ${JSON.stringify(badPath)}`);
    }
    await assert.rejects(() => prepareSessionWorktree(fixture.repoDir, { branch: 'feat/dotgit', path: path.join(fixture.repoDir, '.git', 'wt') }), (error) => error instanceof WorktreeError && error.status === 400 && /\.git/i.test(error.message));
    // DO 9: refuse explicit worktree.path inside the repository root (not only equal to it).
    const insideRepoPath = path.join(fixture.repoDir, 'nested-worktree');
    await assert.rejects(() => prepareSessionWorktree(fixture.repoDir, { branch: 'feat/inside-repo', path: insideRepoPath }), (error) => error instanceof WorktreeError && error.status === 400 && /inside the repository root/i.test(error.message));
    assert.equal(fs.existsSync(insideRepoPath), false);
    const deepInsideRepoPath = path.join(fixture.repoDir, '.worktrees', 'wt-1');
    await assert.rejects(() => prepareSessionWorktree(fixture.repoDir, { branch: 'feat/deep-inside', path: deepInsideRepoPath }), (error) => error instanceof WorktreeError && error.status === 400 && /inside the repository root/i.test(error.message));
    assert.equal(fs.existsSync(deepInsideRepoPath), false);
    // 6. Unknown base ref creates nothing
    const badBasePath = path.join(fixture.root, 'bad-base-wt');
    await assert.rejects(() => prepareSessionWorktree(fixture.repoDir, { branch: 'feat/bad-base', base: 'origin/no-such-branch', path: badBasePath }), (error) => error instanceof WorktreeError && error.status === 400 && /does not resolve to a commit/i.test(error.message));
    assert.equal(fs.existsSync(badBasePath), false);
    // Repo branches and worktrees are completely untouched after all refusals.
    assert.deepEqual(branchesBefore(), initBranches);
    assert.equal(worktreesBefore(), initWorktrees);
});
test('creation rejects nested registered checkouts, symlink aliases and a separate-git-dir main checkout', async () => {
    const { root, repoDir } = createFixtureRepo();
    runGit(repoDir, ['init', '-q', '--separate-git-dir', path.join(root, 'admin')]);
    const linked = path.join(root, 'linked');
    const other = path.join(root, 'other');
    runGit(repoDir, ['worktree', 'add', '-q', '--detach', linked]);
    runGit(repoDir, ['worktree', 'add', '-q', '--detach', other]);
    fs.symlinkSync(other, path.join(root, 'alias'));
    // Registration still protects a linked checkout whose gitfile went missing.
    fs.renameSync(path.join(other, '.git'), path.join(other, 'saved-gitfile'));
    for (const dir of [repoDir, other, path.join(root, 'alias')]) {
        const target = path.join(dir, 'new-worker');
        await assert.rejects(prepareSessionWorktree(linked, { branch: 'nested', path: target }), /inside the repository root/);
        assert.ok(!fs.existsSync(target));
    }
    assert.equal(runGit(linked, ['branch', '--list', 'nested']), '');
});
test('worker cleanup retains dirty, untracked, ignored, unmerged, locked or mismatched checkouts; removes only clean merged checkout', async (t) => {
    mockProcessList(t);
    const { root, repoDir } = createFixtureRepo({ '.gitignore': 'ignored\n' });
    const tree = await prepareSessionWorktree(repoDir, { branch: 'worker' });
    const cleanup = worktreeMod.removeWorkerWorktree;
    for (const file of ['README.md', 'untracked', 'ignored']) {
        const target = path.join(tree.path, file);
        fs.writeFileSync(target, `keep ${file}`);
        assert.match(String(await cleanup(tree)), /local files/);
        assert.equal(fs.readFileSync(target, 'utf8'), `keep ${file}`);
        if (file === 'README.md')
            runGit(tree.path, ['restore', file]);
        else
            fs.unlinkSync(target);
    }
    runGit(tree.path, ['update-index', '--skip-worktree', 'README.md']);
    fs.writeFileSync(path.join(tree.path, 'README.md'), 'hidden edit');
    assert.match(String(await cleanup(tree)), /hidden index/);
    assert.equal(fs.readFileSync(path.join(tree.path, 'README.md'), 'utf8'), 'hidden edit');
    runGit(tree.path, ['update-index', '--no-skip-worktree', 'README.md']);
    runGit(tree.path, ['restore', 'README.md']);
    runGit(tree.path, ['commit', '-q', '--allow-empty', '-m', 'worker-only']);
    const head = runGit(tree.path, ['rev-parse', 'HEAD']);
    assert.match(String(await cleanup(tree)), /merged/);
    assert.equal(runGit(tree.path, ['rev-parse', 'HEAD']), head);
    runGit(repoDir, ['merge', '--ff-only', tree.branch]);
    const alias = path.join(root, 'alias');
    fs.symlinkSync(tree.path, alias);
    for (const override of [{ path: alias }, { path: repoDir, branch: 'main' }, { branch: 'other' }, { gitFileId: 'replaced' }]) {
        assert.notEqual(await cleanup({ ...tree, ...override }), null);
        assert.equal(runGit(tree.path, ['rev-parse', 'HEAD']), head);
        assert.ok(fs.existsSync(path.join(repoDir, 'README.md')));
    }
    runGit(repoDir, ['worktree', 'lock', tree.path]);
    assert.match(String(await cleanup(tree)), /locked/i);
    assert.equal(runGit(tree.path, ['rev-parse', 'HEAD']), head);
    runGit(repoDir, ['worktree', 'unlock', tree.path]);
    assert.equal(await cleanup(tree), null);
    assert.ok(!fs.existsSync(tree.path));
    assert.ok(!runGit(repoDir, ['worktree', 'list', '--porcelain']).includes(tree.path));
    assert.equal(runGit(repoDir, ['rev-parse', tree.branch]), head, 'cleanup does not delete branch history');
});
test('stale checkout identity refuses a replacement at the same path and branch; nested process cwd blocks removal', async (t) => {
    const pids = [];
    mockProcessList(t, pids);
    const { repoDir } = createFixtureRepo();
    const first = await worktreeMod.prepareSessionWorktreeForLaunch(repoDir, { branch: 'worker' });
    assert.equal(await worktreeMod.rollbackSessionWorktree(first), null);
    const next = await prepareSessionWorktree(repoDir, { branch: first.worktree.branch, path: first.worktree.path });
    assert.notEqual(first.worktree.gitFileId, next.gitFileId);
    assert.match(String(await worktreeMod.removeWorkerWorktree(first.worktree)), /identity or HEAD changed/);
    assert.match(String(await worktreeMod.rollbackSessionWorktree(first)), /identity or HEAD changed/);
    const holder = (0, node_child_process_1.spawn)(process.execPath, ['-e', 'process.stdin.resume()'], { cwd: path.join(next.path, 'src/nested'), stdio: ['pipe', 'ignore', 'ignore'] });
    const exit = (0, node_events_1.once)(holder, 'exit');
    try {
        await (0, node_events_1.once)(holder, 'spawn');
        assert.ok(holder.pid !== undefined);
        pids.push(holder.pid);
        assert.match(String(await worktreeMod.removeWorkerWorktree(next)), new RegExp(`in use by process ${holder.pid}`));
        assert.equal(runGit(next.path, ['symbolic-ref', '--short', 'HEAD']), next.branch);
    }
    finally {
        holder.stdin.end();
        await exit;
    }
    assert.equal(await worktreeMod.removeWorkerWorktree(next), null);
});
test('failed-launch rollback permits retry with ignored npm output and main behind origin; worker cleanup accepts only the install and merged remote base', async (t) => {
    mockProcessList(t);
    const { root, repoDir, initialCommit } = createFixtureRepo({ '.gitignore': 'node_modules/\n', 'package-lock.json': '{}' });
    runGit(repoDir, ['switch', '-qc', 'ahead']);
    runGit(repoDir, ['commit', '--allow-empty', '-qm', 'upstream-only']);
    runGit(repoDir, ['push', '-q', 'origin', 'HEAD:main']);
    runGit(repoDir, ['switch', '-q', 'main']);
    const npmBin = path.join(root, 'npm');
    fs.writeFileSync(npmBin, '#!/bin/sh\nmkdir -p node_modules/demo && echo installed > node_modules/demo/index.js\n', { mode: 0o755 });
    const create = () => worktreeMod.prepareSessionWorktreeForLaunch(repoDir, { branch: 'worker' }, { npmBin });
    const first = await create();
    assert.ok(fs.existsSync(path.join(first.worktree.path, 'node_modules/demo/index.js')));
    assert.notEqual(first.baseSha, initialCommit);
    const keep = path.join(first.worktree.path, 'do-not-lose');
    fs.writeFileSync(keep, 'untracked work');
    assert.match(String(await worktreeMod.rollbackSessionWorktree(first)), /local files/);
    assert.equal(fs.readFileSync(keep, 'utf8'), 'untracked work');
    fs.unlinkSync(keep);
    assert.equal(await worktreeMod.rollbackSessionWorktree(first), null);
    const retry = await create();
    const tree = retry.worktree;
    assert.equal(tree.path, first.worktree.path);
    assert.equal(runGit(repoDir, ['rev-parse', 'HEAD']), initialCommit);
    runGit(tree.path, ['commit', '--allow-empty', '-qm', 'worker changes']);
    assert.match(String(await worktreeMod.rollbackSessionWorktree(retry)), /advanced/);
    assert.match(String(await worktreeMod.removeWorkerWorktree(tree)), /merged/);
    runGit(tree.path, ['push', '-q', 'origin', 'HEAD:main']);
    assert.match(String(await worktreeMod.removeWorkerWorktree({ ...tree, ranNpmCi: undefined })), /local files/);
    fs.mkdirSync(path.join(tree.path, 'src/node_modules'));
    fs.writeFileSync(path.join(tree.path, 'src/node_modules/keep'), 'mine');
    assert.match(String(await worktreeMod.removeWorkerWorktree(tree)), /local files/);
    assert.equal(fs.readFileSync(path.join(tree.path, 'src/node_modules/keep'), 'utf8'), 'mine');
    fs.unlinkSync(path.join(tree.path, 'src/node_modules/keep'));
    fs.rmdirSync(path.join(tree.path, 'src/node_modules'));
    assert.equal(await worktreeMod.removeWorkerWorktree(tree), null);
    assert.ok(!fs.existsSync(tree.path));
    assert.equal(runGit(repoDir, ['rev-parse', tree.branch]), runGit(repoDir, ['rev-parse', 'origin/main']));
});
test('npm group signal errors are logged without aborting settlement', async (t) => {
    const { repoDir } = createFixtureRepo({ 'package-lock.json': '{}' });
    const kill = process.kill;
    const warnings = [];
    t.mock.method(console, 'warn', (message) => warnings.push(message));
    t.mock.method(process, 'kill', (pid, signal) => {
        if (pid < 0 && signal === 'SIGKILL')
            throw Object.assign(new Error('permission denied'), { code: 'EPERM' });
        return kill(pid, signal);
    });
    const tree = await prepareSessionWorktree(repoDir, { branch: 'worker' }, { npmBin: '/bin/true' });
    assert.equal(tree.warnings, undefined);
    assert.ok(warnings.some(w => /send SIGKILL to npm group/.test(w)));
});
test('npm leader exit with inherited stdout and server shutdown both reap the entire install group', async () => {
    for (const shutdown of [false, true]) {
        const { root, repoDir } = createFixtureRepo({ 'package-lock.json': '{}' });
        const ready = path.join(root, 'install.pids');
        const npmBin = path.join(root, 'npm');
        fs.writeFileSync(npmBin, `#!/bin/sh\nsleep 30 &\necho "$$ $!" > "${ready}"\n${shutdown ? 'wait' : 'exit 0'}\n`, { mode: 0o755 });
        if (shutdown) {
            const { base, child } = await bootServer({ PATH: `${root}:${process.env.PATH}` });
            const res = await fetch(`${base}/api/sessions/new`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ async: true, cwd: repoDir, worktree: { branch: 'stopping' } }) });
            assert.equal(res.status, 202);
            const deadline = Date.now() + 5000;
            while (!fs.existsSync(ready) && Date.now() < deadline)
                await new Promise(resolve => setTimeout(resolve, 10));
            assert.ok(fs.existsSync(ready), 'server started detached install');
            child.kill('SIGTERM');
            await children.get(child);
        }
        else {
            const tree = await prepareSessionWorktree(repoDir, { branch: 'finished' }, { npmBin, npmCiTimeoutMs: 1000 });
            assert.equal(tree.warnings, undefined, 'grandchild holding stdout did not turn success into a timeout');
        }
        const [pgid, grandchild] = fs.readFileSync(ready, 'utf8').trim().split(' ').map(Number);
        for (const pid of [-pgid, grandchild]) {
            assert.ok(Number.isSafeInteger(pid) && Math.abs(pid) > 1);
            const deadline = Date.now() + 2000;
            while (Date.now() < deadline) {
                try {
                    process.kill(pid, 0);
                }
                catch {
                    break;
                }
                await new Promise(resolve => setTimeout(resolve, 10));
            }
            assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, `no surviving pid/group ${pid}`);
        }
    }
});
test('non-fatal warnings: git fetch origin failure and npm ci --allow-remote=root failure/timeout do not abort worktree creation', async () => {
    // Broken package-lock.json triggers real offline npm ci --allow-remote=root failure.
    const fixture = createFixtureRepo({
        'package.json': JSON.stringify({ name: 'wt-broken', version: '1.0.0' }),
        'package-lock.json': 'not valid json',
    });
    // Break origin URL so git fetch origin also fails non-fatally while local origin/main still resolves.
    runGit(fixture.repoDir, ['remote', 'set-url', 'origin', path.join(fixture.root, 'missing-origin.git')]);
    const prepared = await prepareSessionWorktree(fixture.repoDir, { branch: 'feat/warn-case' });
    assert.equal(fs.existsSync(prepared.path), true, 'worktree created despite fetch and npm ci failures');
    assert.equal(runGit(prepared.path, ['rev-parse', '--abbrev-ref', 'HEAD']), 'feat/warn-case');
    assert.ok(Array.isArray(prepared.warnings) && prepared.warnings.length === 2, `expected 2 warnings, got ${JSON.stringify(prepared.warnings)}`);
    assert.match(prepared.warnings[0], /git fetch origin failed/i);
    assert.match(prepared.warnings[1], /npm ci --allow-remote=root failed/i);
    // Also verify npm ci timeout produces a non-fatal warning AND kills the entire process group (including grandchildren).
    const fixture2 = createFixtureRepo({
        'package.json': JSON.stringify({ name: 'wt-slow', version: '1.0.0' }),
        'package-lock.json': JSON.stringify({ name: 'wt-slow', version: '1.0.0', lockfileVersion: 3, packages: {} }),
    });
    const grandchildPidFile = path.join(fixture2.root, 'grandchild.pid');
    const fakeNpm = path.join(fixture2.root, 'slow-npm');
    fs.writeFileSync(fakeNpm, [
        `#!${process.execPath}`,
        'const fs = require("fs");',
        'const { spawn } = require("child_process");',
        'const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });',
        `fs.writeFileSync(${JSON.stringify(grandchildPidFile)}, String(child.pid));`,
        'setTimeout(() => {}, 60000);',
        '',
    ].join('\n'), { mode: 0o755 });
    const timedOut = await prepareSessionWorktree(fixture2.repoDir, { branch: 'feat/timeout-case' }, {
        npmBin: fakeNpm,
        npmCiTimeoutMs: 250,
    });
    assert.equal(fs.existsSync(timedOut.path), true, 'worktree created despite npm ci timeout');
    assert.ok(Array.isArray(timedOut.warnings) && timedOut.warnings.some(w => /npm ci --allow-remote=root failed.*timed out/i.test(w)), `expected timeout warning, got ${JSON.stringify(timedOut.warnings)}`);
    if (fs.existsSync(grandchildPidFile)) {
        const gcPid = Number(fs.readFileSync(grandchildPidFile, 'utf8').trim());
        assert.ok(Number.isInteger(gcPid) && gcPid > 0);
        // Give the kernel a brief moment to reap the signaled process group member.
        let alive = true;
        for (let i = 0; i < 20; i++) {
            try {
                process.kill(gcPid, 0);
            }
            catch {
                alive = false;
                break;
            }
            await new Promise(resolve => setTimeout(resolve, 25));
        }
        assert.equal(alive, false, `npm ci timeout must kill grandchild process ${gcPid} via process group`);
    }
    // DO 5: env timeout overrides are capped so server worktree budgets always fit inside CLI/relay timeouts.
    const prevFetch = process.env.PI_DISH_WORKTREE_FETCH_TIMEOUT_MS;
    const prevNpm = process.env.PI_DISH_WORKTREE_NPM_CI_TIMEOUT_MS;
    try {
        process.env.PI_DISH_WORKTREE_FETCH_TIMEOUT_MS = '999999';
        process.env.PI_DISH_WORKTREE_NPM_CI_TIMEOUT_MS = '999999';
        assert.equal(resolveCappedTimeoutMs('PI_DISH_WORKTREE_FETCH_TIMEOUT_MS', 30_000, MAX_GIT_FETCH_TIMEOUT_MS), MAX_GIT_FETCH_TIMEOUT_MS);
        assert.equal(resolveCappedTimeoutMs('PI_DISH_WORKTREE_NPM_CI_TIMEOUT_MS', 120_000, MAX_NPM_CI_TIMEOUT_MS), MAX_NPM_CI_TIMEOUT_MS);
        process.env.PI_DISH_WORKTREE_FETCH_TIMEOUT_MS = '1500';
        assert.equal(resolveCappedTimeoutMs('PI_DISH_WORKTREE_FETCH_TIMEOUT_MS', 30_000, MAX_GIT_FETCH_TIMEOUT_MS), 1500);
    }
    finally {
        if (prevFetch === undefined)
            delete process.env.PI_DISH_WORKTREE_FETCH_TIMEOUT_MS;
        else
            process.env.PI_DISH_WORKTREE_FETCH_TIMEOUT_MS = prevFetch;
        if (prevNpm === undefined)
            delete process.env.PI_DISH_WORKTREE_NPM_CI_TIMEOUT_MS;
        else
            process.env.PI_DISH_WORKTREE_NPM_CI_TIMEOUT_MS = prevNpm;
    }
});
test('launch failure rolls back freshly created worktree and branch so retry succeeds without 409, keeps worktree on uncertain outcomes, and reports path/branch if rollback fails', async (t) => {
    mockProcessList(t);
    const fixture = createFixtureRepo();
    let mode = 'fail-once';
    const movedGit = path.join(fixture.root, 'moved-dot-git');
    const expectedPath = path.join(fs.realpathSync(fixture.root), 'demo-repo-feat-retry-me');
    const ops = createSessionOperations({
        ownership: {},
        launch: {
            validateHarnessPilotSelection: async () => { },
            launchNewSession: async ({ cwd }) => {
                if (mode === 'fail-once') {
                    mode = 'ready';
                    assert.equal(cwd, expectedPath);
                    assert.equal(fs.existsSync(expectedPath), true, 'worktree exists when launch is attempted');
                    return { kind: 'fallback-forbidden', error: new LaunchError('simulated tmux launch failure', 500), status: 500 };
                }
                if (mode === 'uncertain') {
                    return {
                        kind: 'explicit-uncertain',
                        error: new LaunchError('launch registration timed out', 504),
                        status: 504,
                        placement: { socket: '/tmp/tmux-test', paneId: '%1', knownProcesses: [] },
                    };
                }
                if (mode === 'corrupt-rollback') {
                    // Removing the Git directory prevents rollback from proving ownership.
                    fs.renameSync(path.join(fixture.repoDir, '.git'), movedGit);
                    return { kind: 'fallback-forbidden', error: new LaunchError('simulated second launch failure', 500), status: 500 };
                }
                return { kind: 'ready', id: 'session-after-retry' };
            },
            launchResumedSession: async () => ({ kind: 'ready', id: 'unused' }),
            resumeRpcSession: async () => ({ kind: 'ready', id: 'unused' }),
            spawnHarnessInTmux: async () => ({ kind: 'ready', id: 'unused' }),
        },
        getActiveSessions: () => [],
        readSessionCwd: () => null,
        recordLaunchProvenance: () => { },
    });
    // 1. First launch fails -> worktree directory and branch are rolled back cleanly.
    await assert.rejects(() => ops.createSessionWithDetails({ harness: 'pi', cwd: fixture.repoDir, worktree: { branch: 'feat/retry-me' } }), /simulated tmux launch failure/);
    assert.equal(fs.existsSync(expectedPath), false, 'failed launch removes newly created worktree directory');
    assert.throws(() => runGit(fixture.repoDir, ['show-ref', '--verify', '--quiet', 'refs/heads/feat/retry-me']), 'failed launch deletes newly created branch');
    // 2. Retrying the exact same branch/path succeeds instead of getting 409.
    const retried = await ops.createSessionWithDetails({ harness: 'pi', cwd: fixture.repoDir, worktree: { branch: 'feat/retry-me' } });
    assert.equal(retried.id, 'session-after-retry');
    assert.equal(retried.worktree?.path, expectedPath);
    assert.equal(retried.worktree?.branch, 'feat/retry-me');
    // 3. Uncertain launch outcome keeps the worktree and branch intact and explains why in the error.
    mode = 'uncertain';
    const uncertainPath = path.join(fs.realpathSync(fixture.root), 'demo-repo-feat-uncertain');
    await assert.rejects(() => ops.createSessionWithDetails({ harness: 'pi', cwd: fixture.repoDir, worktree: { branch: 'feat/uncertain' } }), (error) => {
        const message = error instanceof Error ? error.message : String(error);
        assert.match(message, /launch registration timed out/);
        assert.ok(message.includes(`worktree kept at ${uncertainPath} (branch feat/uncertain); launch may still be running`), `uncertain error must report kept worktree: ${message}`);
        return true;
    });
    assert.equal(fs.existsSync(uncertainPath), true, 'uncertain launch must keep worktree directory');
    assert.equal(runGit(uncertainPath, ['rev-parse', '--abbrev-ref', 'HEAD']), 'feat/uncertain');
    // 4. When rollback itself fails, the error names both the worktree path and branch.
    mode = 'corrupt-rollback';
    const brokenPath = path.join(fs.realpathSync(fixture.root), 'demo-repo-feat-rollback-fail');
    try {
        await assert.rejects(() => ops.createSessionWithDetails({ harness: 'pi', cwd: fixture.repoDir, worktree: { branch: 'feat/rollback-fail' } }), (error) => {
            const message = error instanceof Error ? error.message : String(error);
            assert.match(message, /simulated second launch failure/);
            assert.match(message, /worktree rollback failed/i);
            assert.ok(message.includes('feat/rollback-fail'), `error must include branch name: ${message}`);
            assert.ok(message.includes(brokenPath), `error must include worktree path: ${message}`);
            return true;
        });
    }
    finally {
        if (fs.existsSync(movedGit) && !fs.existsSync(path.join(fixture.repoDir, '.git'))) {
            fs.renameSync(movedGit, path.join(fixture.repoDir, '.git'));
        }
    }
});
test('shell-safety of hostile branch names: invalid names refused and git-legal shell metacharacters never invoke a shell', async () => {
    const fixture = createFixtureRepo();
    const marker = path.join(fixture.root, 'pwned-marker');
    // 1. Invalid git branch names & flag-injection attempts are refused before mutating anything and never execute shell commands.
    const rejectedHostile = [
        `feat/$(touch ${marker})`,
        `feat/\`touch ${marker}\``,
        `feat/x; touch ${marker}`,
        '--orphan',
        '-f',
        '-b',
        'HEAD',
        '@{-1}',
        'feat/a..b',
        'feat/bad.lock',
        'feat/line\nbreak',
        'feat/with\0nul',
    ];
    for (const branch of rejectedHostile) {
        await assert.rejects(() => prepareSessionWorktree(fixture.repoDir, { branch }), (error) => error instanceof WorktreeError && error.status === 400, `expected refusal for hostile branch: ${JSON.stringify(branch)}`);
        assert.equal(fs.existsSync(marker), false, `shell command must not run for ${JSON.stringify(branch)}`);
    }
    // 2. Spaceless shell metacharacters that git check-ref-format --branch accepts still never touch a shell
    // and derive a sanitized sibling directory name.
    const spacelessHostile = `feat/$(touch>${marker});echo`;
    const prepared = await prepareSessionWorktree(fixture.repoDir, { branch: spacelessHostile });
    assert.equal(fs.existsSync(marker), false, 'execFile argument arrays never execute shell metacharacters');
    assert.equal(runGit(prepared.path, ['rev-parse', '--abbrev-ref', 'HEAD']), spacelessHostile);
    assert.match(path.basename(prepared.path), /^demo-repo-[A-Za-z0-9._-]+$/, 'derived worktree dirname contains only safe slug chars');
});
test('POST /api/sessions/new creates worktree on target host, advertises spawnWorktree capability, and launches session in worktree cwd', async () => {
    const fixture = createFixtureRepo({
        'package.json': JSON.stringify({ name: 'wt-server', version: '1.0.0' }),
        'package-lock.json': 'broken-lockfile-json',
    });
    const { base } = await bootServer();
    // 1. Host advertises spawnWorktree capability.
    const hostRes = await fetch(`${base}/api/host`);
    assert.equal(hostRes.status, 200);
    const hostBody = (0, test_types_js_1.record)(await hostRes.json());
    assert.equal((0, test_types_js_1.record)(hostBody.capabilities)[SPAWN_WORKTREE_CAPABILITY], true);
    // 2. Async spawn (path used by pi-dish-sessions and spawn_worker) launches session with cwd = worktree path and reports npm ci warning.
    const asyncRes = await fetch(`${base}/api/sessions/new`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            async: true,
            harness: 'pi',
            cwd: fixture.repoDir,
            worktree: { branch: 'feat/http-async' },
        }),
    });
    assert.equal(asyncRes.status, 202);
    const { spawnId } = (0, test_types_js_1.record)(await asyncRes.json());
    assert.equal(typeof spawnId, 'string');
    let op = {};
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
        const pollRes = await fetch(`${base}/api/session-spawns/${encodeURIComponent(String(spawnId))}`);
        op = (0, test_types_js_1.record)(await pollRes.json());
        if (op.status !== 'starting')
            break;
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(op.status, 'ready', `expected ready, got ${JSON.stringify(op)}`);
    assert.equal(typeof op.sessionId, 'string');
    const wt = (0, test_types_js_1.record)(op.worktree);
    const expectedPath = path.join(fs.realpathSync(fixture.root), 'demo-repo-feat-http-async');
    assert.equal(wt.path, expectedPath);
    assert.equal(wt.branch, 'feat/http-async');
    assert.ok(Array.isArray(wt.warnings) && wt.warnings.some(w => /npm ci --allow-remote=root failed/i.test(String(w))));
    // Verify the launched session's actual cwd is the new worktree path.
    const resolveRes = await fetch(`${base}/api/sessions/resolve?id=${encodeURIComponent(String(op.sessionId))}`);
    assert.equal(resolveRes.status, 200);
    const resolved = (0, test_types_js_1.record)(await resolveRes.json());
    assert.equal((0, test_types_js_1.record)(resolved.session).cwd, expectedPath);
    // Close the fake RPC session cleanly so no child process lingers.
    const closeRes = await fetch(`${base}/api/sessions/${encodeURIComponent(String(op.sessionId))}/close`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
    });
    assert.equal(closeRes.status, 200);
    // 3. Duplicate branch refusal surfaces cleanly as spawn error (and HTTP 400 on sync bad payload).
    const dupRes = await fetch(`${base}/api/sessions/new`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            async: true,
            harness: 'pi',
            cwd: fixture.repoDir,
            worktree: { branch: 'feat/http-async' },
        }),
    });
    assert.equal(dupRes.status, 202);
    const { spawnId: dupSpawnId } = (0, test_types_js_1.record)(await dupRes.json());
    let dupOp = {};
    const dupDeadline = Date.now() + 10_000;
    while (Date.now() < dupDeadline) {
        const pollRes = await fetch(`${base}/api/session-spawns/${encodeURIComponent(String(dupSpawnId))}`);
        dupOp = (0, test_types_js_1.record)(await pollRes.json());
        if (dupOp.status !== 'starting')
            break;
        await new Promise(resolve => setTimeout(resolve, 40));
    }
    assert.equal(dupOp.status, 'error');
    assert.match(String(dupOp.error), /already exists/i);
    assert.equal(dupOp.httpStatus, 409);
    // 4. Synchronous HTTP 400/409 validation rejects missing cwd and existing branch cleanly.
    const missingCwdRes = await fetch(`${base}/api/sessions/new`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ async: true, harness: 'pi', worktree: { branch: 'feat/no-cwd' } }),
    });
    assert.equal(missingCwdRes.status, 400);
    assert.match(String((0, test_types_js_1.record)(await missingCwdRes.json()).error), /requires cwd/i);
    const syncDupRes = await fetch(`${base}/api/sessions/new`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ harness: 'pi', cwd: fixture.repoDir, worktree: { branch: 'feat/http-async' } }),
    });
    assert.equal(syncDupRes.status, 409);
    assert.match(String((0, test_types_js_1.record)(await syncDupRes.json()).error), /already exists/i);
});
