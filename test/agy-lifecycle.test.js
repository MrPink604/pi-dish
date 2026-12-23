// Generated test/tool from test/agy-lifecycle.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * Antigravity (`agy`) session lifecycle: memory-pressure hibernation, wake on
 * message, and crash recovery. Each case boots server.js as a child process
 * against a temp HOME and an isolated tmux server; the relay in the pane drives
 * the scripted `agy acp` fixture (`FAKE_AGY_SCRIPT`).
 *
 * Why child servers: hibernation reads a meminfo file seam, samples on a short
 * interval, and automatic recovery only runs at startup — all configuration a
 * single in-process server would have to fake.
 *
 * Run with: npm test
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const node_child_process_1 = require("node:child_process");
const test_types_js_1 = require("./test-types.js");
const test_env_js_1 = require("./test-env.js");
const recovery_runner_js_1 = require("../lib/recovery-runner.js");
const SERVER = path.join(__dirname, '..', 'server.js');
const FIXTURE = path.join(__dirname, 'fixtures', 'fake-agy-acp.js');
const agyCommand = (script) => `env FAKE_AGY_SCRIPT=${script} ${process.execPath} ${FIXTURE}`;
const HOUR = 3_600_000;
const MEMINFO_PRESSURE = [
    'MemTotal:       16777216 kB',
    'MemFree:          102400 kB',
    'MemAvailable:     524288 kB',
    'SwapTotal:       16777216 kB',
    'SwapFree:        16777216 kB',
].join('\n') + '\n';
const MEMINFO_CALM = [
    'MemTotal:       16777216 kB',
    'MemFree:         8388608 kB',
    'MemAvailable:   8388608 kB',
    'SwapTotal:       16777216 kB',
    'SwapFree:        16777216 kB',
].join('\n') + '\n';
const children = new Set();
const ownedRoots = new Set();
const tmuxDirs = new Set();
function listPrivateTmuxPanes(tmuxDir) {
    const socket = path.join(tmuxDir, 'pi-dish');
    try {
        const out = (0, node_child_process_1.execFileSync)('tmux', ['-S', socket, 'list-panes', '-a', '-F', '#{session_name}:#{pane_id} #{pane_current_command}'], {
            encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: (0, test_env_js_1.sanitizeTestEnv)(process.env),
        });
        return out.trim().split('\n').filter(Boolean);
    }
    catch {
        return [];
    }
}
function tmuxServerAlive(tmuxDir) {
    const socket = path.join(tmuxDir, 'pi-dish');
    try {
        (0, node_child_process_1.execFileSync)('tmux', ['-S', socket, 'list-sessions', '-F', '#{session_name}'], {
            encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: (0, test_env_js_1.sanitizeTestEnv)(process.env),
        });
        return true;
    }
    catch {
        return false;
    }
}
async function stopTmuxServer(tmuxDir) {
    const socket = path.join(tmuxDir, 'pi-dish');
    const killServer = () => {
        try {
            (0, node_child_process_1.execFileSync)('tmux', ['-S', socket, 'kill-server'], {
                stdio: 'ignore', env: (0, test_env_js_1.sanitizeTestEnv)(process.env),
            });
        }
        catch { /* already stopped */ }
    };
    killServer();
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline && (listPrivateTmuxPanes(tmuxDir).length > 0 || tmuxServerAlive(tmuxDir))) {
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (listPrivateTmuxPanes(tmuxDir).length > 0 || tmuxServerAlive(tmuxDir)) {
        killServer();
        const retryDeadline = Date.now() + 2_000;
        while (Date.now() < retryDeadline && (listPrivateTmuxPanes(tmuxDir).length > 0 || tmuxServerAlive(tmuxDir))) {
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        const remaining = listPrivateTmuxPanes(tmuxDir);
        if (remaining.length > 0 || tmuxServerAlive(tmuxDir)) {
            throw new Error(`private tmux server did not exit (${socket}): ${remaining.join(', ') || 'server still responding'}`);
        }
    }
}
test.after(async () => {
    const errors = [];
    for (const booted of [...children]) {
        try {
            await booted.stop();
        }
        catch (error) {
            errors.push(error instanceof Error ? error : new Error(String(error)));
        }
    }
    // Relay panes and their agy children outlive the server; stop every isolated tmux server and wait for it to exit.
    for (const dir of [...tmuxDirs]) {
        try {
            await stopTmuxServer(dir);
            tmuxDirs.delete(dir);
        }
        catch (error) {
            errors.push(error instanceof Error ? error : new Error(String(error)));
        }
    }
    for (const root of [...ownedRoots]) {
        if (tmuxDirs.has(path.join(root, 'tmux')))
            continue;
        fs.rmSync(root, { recursive: true, force: true });
        ownedRoots.delete(root);
    }
    if (errors.length > 0) {
        throw new Error(`agy-lifecycle teardown left surviving test resources:\n${errors.map(e => e.message).join('\n')}`);
    }
});
function ownedRoot(prefix) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    ownedRoots.add(root);
    return root;
}
function makeHome(t, settings) {
    const home = ownedRoot('pi-dish-agy-life-');
    fs.mkdirSync(path.join(home, '.pi', 'dish'), { recursive: true });
    fs.mkdirSync(path.join(home, 'proj'), { recursive: true });
    fs.writeFileSync(path.join(home, '.pi', 'dish', 'settings.json'), JSON.stringify(settings));
    t.after(async () => {
        const dir = path.join(home, 'tmux');
        if (!tmuxDirs.has(dir))
            return;
        await stopTmuxServer(dir);
        tmuxDirs.delete(dir);
    });
    return home;
}
function makeTmuxDir(home) {
    const dir = path.join(home, 'tmux');
    fs.mkdirSync(dir, { recursive: true });
    tmuxDirs.add(dir);
    return dir;
}
function meminfoFile(home, text) {
    const file = path.join(home, 'meminfo.txt');
    fs.writeFileSync(file, text);
    return file;
}
function freePort() {
    return new Promise((resolve, reject) => {
        const probe = net.createServer();
        probe.once('error', reject);
        probe.listen(0, '127.0.0.1', () => {
            const address = probe.address();
            if (!address || typeof address === 'string') {
                probe.close(() => reject(new Error('loopback probe lacked a TCP address')));
                return;
            }
            const port = address.port;
            probe.close(error => error ? reject(error) : resolve(port));
        });
    });
}
async function boot(home, extraEnv = {}) {
    const port = await freePort();
    const env = {
        ...(0, test_env_js_1.sanitizeTestEnv)(process.env), HOME: home, PORT: String(port),
        TMUX_TMPDIR: makeTmuxDir(home), PI_OFFLINE: '1', ...extraEnv,
    };
    const child = (0, node_child_process_1.spawn)(process.execPath, [SERVER], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    let stdout = '';
    child.stderr?.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.stdout?.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    const exited = new Promise(resolve => { child.once('close', () => resolve()); });
    const booted = {
        base: `http://127.0.0.1:${port}`,
        child,
        output: () => stdout + stderr,
        async stop() {
            if (child.exitCode === null && child.signalCode === null) {
                child.kill('SIGTERM');
                await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 5_000))]);
            }
            if (child.exitCode === null && child.signalCode === null) {
                child.kill('SIGKILL');
                await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 2_000))]);
            }
            if (child.exitCode === null && child.signalCode === null) {
                throw new Error(`test server process did not exit (port ${port})`);
            }
            children.delete(booted);
        },
    };
    children.add(booted);
    const deadline = Date.now() + 30_000;
    for (;;) {
        if (child.exitCode !== null || child.signalCode !== null) {
            throw new Error(`server exited during startup (${child.exitCode ?? child.signalCode}): ${stderr}`);
        }
        try {
            const response = await fetch(`${booted.base}/api/host`);
            if (response.ok)
                break;
        }
        catch { /* not listening yet */ }
        if (Date.now() > deadline)
            throw new Error(`server did not come up: ${stderr}`);
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    return booted;
}
async function until(predicate, message, timeout = 30_000) {
    const deadline = Date.now() + timeout;
    while (!predicate()) {
        if (Date.now() > deadline)
            throw new Error(`Timed out: ${message}`);
        await new Promise(resolve => setTimeout(resolve, 50));
    }
}
async function untilAsync(predicate, message, timeout = 30_000) {
    const deadline = Date.now() + timeout;
    while (!await predicate()) {
        if (Date.now() > deadline)
            throw new Error(`Timed out: ${message}`);
        await new Promise(resolve => setTimeout(resolve, 50));
    }
}
/**
 * Hibernation idleness comes from the transcript (entry timestamps floor at the
 * file mtime), not the relay claim: move both back so an idle relay looks idle.
 */
function backdateSession(home, agoMs) {
    const file = (0, test_types_js_1.present)(mirrorFile(home), 'the relay wrote one mirror');
    const at = new Date(Date.now() - agoMs);
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => {
        const entry = (0, test_types_js_1.record)(JSON.parse(line));
        if (typeof entry.timestamp === 'number')
            entry.timestamp = at.getTime();
        else if (typeof entry.timestamp === 'string')
            entry.timestamp = at.toISOString();
        return JSON.stringify(entry);
    });
    fs.writeFileSync(file, lines.join('\n') + '\n');
    fs.utimesSync(file, at, at);
    const claim = readJsonFile(claimPath(home));
    if (claim)
        fs.writeFileSync(claimPath(home), JSON.stringify({ ...claim, updatedAt: at.toISOString() }, null, 2));
}
async function get(base, requestPath) {
    const response = await fetch(base + requestPath);
    return { status: response.status, body: (0, test_types_js_1.record)(await response.json()) };
}
async function post(base, requestPath, body) {
    const response = await fetch(base + requestPath, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
    });
    return { status: response.status, body: (0, test_types_js_1.record)(await response.json().catch(() => ({}))) };
}
const sessionPath = (id, suffix) => `/api/sessions/${encodeURIComponent(id)}${suffix}`;
const messageText = (message) => (0, test_types_js_1.records)((0, test_types_js_1.record)(message).content)
    .filter(block => block.type === 'text').map(block => String(block.text ?? '')).join('');
function storeFile(home, name, ...parts) {
    return path.join(home, '.pi', 'dish', ...parts, name);
}
function readJsonFile(file) {
    try {
        return (0, test_types_js_1.record)(JSON.parse(fs.readFileSync(file, 'utf8')));
    }
    catch {
        return null;
    }
}
function mirrorFile(home) {
    const root = path.join(home, '.pi', 'dish', 'agy', 'sessions');
    try {
        const mirrors = fs.readdirSync(root).filter(name => name.endsWith('.jsonl') && !name.endsWith('.acp.jsonl'));
        return mirrors.length === 1 ? path.join(root, mirrors[0]) : null;
    }
    catch {
        return null;
    }
}
function mirrorText(home) {
    const file = mirrorFile(home);
    try {
        return file ? fs.readFileSync(file, 'utf8') : '';
    }
    catch {
        return '';
    }
}
function mirrorEntries(home) {
    return mirrorText(home).split('\n').filter(Boolean).flatMap(line => {
        try {
            return [(0, test_types_js_1.record)(JSON.parse(line))];
        }
        catch {
            return [];
        }
    });
}
function nativeId(home) {
    const file = (0, test_types_js_1.present)(mirrorFile(home), 'the relay wrote one mirror');
    return path.basename(file, '.jsonl');
}
function claimPath(home) {
    return path.join(home, '.pi', 'dish', 'sessions', `${nativeId(home)}.json`);
}
function readClaim(home) {
    return (0, test_types_js_1.record)((0, test_types_js_1.present)(readJsonFile(claimPath(home)), 'the relay published a claim'));
}
function spawnOf(home, routeId) {
    const store = readJsonFile(path.join(home, '.pi', 'dish', 'tmux-spawns.json'));
    const placement = store ? store[routeId] : null;
    return placement ? (0, test_types_js_1.record)(placement) : null;
}
function paneExists(socket, paneId) {
    try {
        return (0, node_child_process_1.execFileSync)('tmux', ['-S', socket, 'list-panes', '-t', paneId, '-F', '#{pane_id}'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').includes(paneId);
    }
    catch {
        return false;
    }
}
function hibernationRecords(home) {
    return readJsonFile(path.join(home, '.pi', 'dish', 'hibernation.json')) || {};
}
function recoveryObservation(home, routeId) {
    const identity = /^(.+):(.+):(.+)$/.exec(routeId);
    const harnessId = identity ? identity[2] : 'agy';
    const native = nativeId(home);
    const key = crypto.createHash('sha256').update(JSON.stringify([harnessId, native])).digest('hex');
    return readJsonFile(path.join(home, '.pi', 'dish', 'recovery', 'observations', `${key}.json`));
}
function startLogs(home) {
    const dir = path.join(home, '.pi', 'dish', 'agy', 'start-logs');
    try {
        return fs.readdirSync(dir).map(name => path.join(dir, name));
    }
    catch {
        return [];
    }
}
function agyChildOf(relayPid) {
    try {
        const children = fs.readFileSync(`/proc/${relayPid}/task/${relayPid}/children`, 'utf8').trim().split(/\s+/).filter(Boolean);
        for (const pid of children) {
            const cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ');
            if (cmdline.includes('fake-agy-acp'))
                return Number(pid);
        }
    }
    catch { /* the relay is gone */ }
    return null;
}
function sessionRow(body, id) {
    const rows = [...(0, test_types_js_1.records)(body.active), ...(0, test_types_js_1.records)(body.previous)].map(row => (0, test_types_js_1.record)(row));
    return rows.find(row => row.id === id) || null;
}
test('an idle agy relay hibernates under pressure and a message wakes it with a completed turn', { timeout: 120000 }, async (t) => {
    const home = makeHome(t, { hibernation: 'pressure' });
    const projDir = path.join(home, 'proj');
    const server = await boot(home, {
        PI_DISH_AGY_COMMAND: agyCommand('default'),
        PI_DISH_MEMINFO_FILE: meminfoFile(home, MEMINFO_PRESSURE),
        PI_DISH_HIBERNATION_SAMPLE_MS: '100',
    });
    t.after(() => server.stop());
    const created = await post(server.base, '/api/sessions/new', { harness: 'agy', cwd: projDir });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const sessionId = String((0, test_types_js_1.present)(created.body.id, 'the created agy route'));
    assert.deepEqual(startLogs(home), [], 'a relay that registered removed its start log');
    const prompted = await post(server.base, sessionPath(sessionId, '/prompt'), { message: 'hello antigravity' });
    assert.equal(prompted.status, 200, JSON.stringify(prompted.body));
    await until(() => mirrorText(home).includes('Fake Antigravity reply.'), 'the first turn reached the mirror');
    await until(() => readClaim(home).turnInProgress === false, 'the first turn ended');
    const spawn = (0, test_types_js_1.present)(spawnOf(home, sessionId), 'the relay pane was recorded');
    // Let the finished turn's final appends settle before moving the clock.
    await new Promise(resolve => setTimeout(resolve, 300));
    // Idle means the transcript has not advanced for the hibernation window.
    backdateSession(home, 3 * HOUR);
    // The browser catalogue poll and the hibernation sampler share the session
    // index; read it here as a viewer would while the sampler decides.
    await untilAsync(async () => {
        await get(server.base, '/api/sessions');
        return Object.keys(hibernationRecords(home)).length === 1;
    }, 'the idle agy relay was hibernated', 30000);
    const recordId = Object.keys(hibernationRecords(home))[0];
    assert.equal(recordId, sessionId, 'the record names the agy route');
    await until(() => !paneExists(String(spawn.socket), String(spawn.paneId)), 'the relay pane closed');
    assert.equal(fs.existsSync(claimPath(home)), false, 'the retired relay removed its claim');
    assert.equal(spawnOf(home, sessionId), null, 'the spawn record was retired');
    assert.match(mirrorText(home), /Fake Antigravity reply\./, 'the transcript survives hibernation');
    const listed = await get(server.base, '/api/sessions');
    const row = (0, test_types_js_1.record)((0, test_types_js_1.present)(sessionRow(listed.body, sessionId), 'the hibernated route is still listed'));
    assert.equal(row.isActive, false, 'a hibernated session is inactive');
    assert.equal((0, test_types_js_1.record)(row.capabilities).resume, true, 'and resumable');
    assert.match(String((0, test_types_js_1.record)((0, test_types_js_1.present)(row.hibernation, 'the row carries the hibernation state')).reason), /Memory pressure/);
    const woken = await post(server.base, sessionPath(sessionId, '/prompt'), { message: 'wake up' });
    assert.equal(woken.status, 200, JSON.stringify(woken.body));
    await until(() => mirrorText(home).includes('wake up'), 'the waking message reached the mirror');
    await until(() => (mirrorText(home).match(/Fake Antigravity reply\./g) || []).length >= 2, 'the wake turn completed');
    await until(() => Object.keys(hibernationRecords(home)).length === 0, 'the wake cleared the record');
    assert.ok(fs.existsSync(claimPath(home)), 'a fresh relay published a claim');
    const resumedSpawn = (0, test_types_js_1.present)(spawnOf(home, sessionId), 'resume recorded a new pane');
    assert.equal(paneExists(String(resumedSpawn.socket), String(resumedSpawn.paneId)), true, 'the relay runs again');
    const closed = await post(server.base, sessionPath(sessionId, '/close'), {});
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
});
test('an agy start that never registers keeps a bounded start log and names its last step', { timeout: 60000 }, async (t) => {
    const home = makeHome(t, {});
    const server = await boot(home, {
        PI_DISH_AGY_COMMAND: agyCommand('hang-new'),
        PI_DISH_SPAWN_TIMEOUT_MS: '3000',
    });
    t.after(() => server.stop());
    const created = await post(server.base, '/api/sessions/new', { harness: 'agy', cwd: path.join(home, 'proj') });
    assert.equal(created.status, 500, JSON.stringify(created.body));
    const error = String(created.body.error);
    assert.match(error, /Antigravity did not register within 3s/);
    assert.match(error, /Last startup step: session\/new sent, no answer yet \(\d+\.\ds before pi-dish gave up\)/);
    assert.match(error, /agy stderr: 1 line\(s\), \d+ bytes, not recorded\./);
    assert.match(error, /Last agy log event: 04:10:58\.000001 W fetchUserInfo; status 503\./);
    assert.doesNotMatch(error, /pi-dish-bridge extension/, 'no Pi extension hint for the agy relay');
    const [file, ...others] = startLogs(home);
    assert.deepEqual(others, [], 'one start log for one launch');
    assert.ok(error.includes(`Start log: ${file}`), 'the error names the kept log');
    assert.equal(fs.statSync(file).mode & 0o077, 0, 'the start log is owner-only');
    const log = fs.readFileSync(file, 'utf8');
    assert.match(log, / step: initialize answered in \d+ms\n/);
    assert.match(log, / info: agy 1\.5\.10\n/);
    assert.match(log, / step: session\/new sent, no answer yet\n/);
    assert.match(log, / stderr: 1 line\(s\), \d+ bytes, not recorded\n/);
    assert.match(log, / pi-dish: Antigravity did not register within 3s; closing the pane\n/);
    // agy's own log survives its pruning as allowlisted events only.
    assert.match(log, / agy-log-event: 04:10:47\.202370 I request session\/new\n/);
    assert.match(log, / agy-log-event: 04:10:48\.097508 I FetchConfig; serving AICode FetchConfig flags\n/);
    assert.match(log, / agy-log-event: 04:10:58\.000001 W fetchUserInfo; status 503\n/);
    assert.doesNotMatch(log, /04:10:59/, 'an unrecognised agy log line is dropped');
    assert.doesNotMatch(log, /PI_DISH_SPAWN_TOKEN|FAKE_AGY_SCRIPT|spawnToken/, 'no token or configured command');
    // Raw agy output never leaves agy: not to the start log, the client or the server log.
    for (const [where, text] of [['start log', log], ['HTTP response', JSON.stringify(created.body)], ['server log', server.output()]]) {
        assert.doesNotMatch(text, /STDERR_CANARY|GLOG_CANARY|Bearer|prompt=/, `no raw agy output in the ${where}`);
    }
});
test('unusable start-log storage never fails an agy launch', { timeout: 60000 }, async (t) => {
    const home = makeHome(t, {});
    // A file where the directory belongs: creating, pruning, writing and deleting start logs all fail.
    fs.mkdirSync(path.join(home, '.pi', 'dish', 'agy'), { recursive: true });
    fs.writeFileSync(path.join(home, '.pi', 'dish', 'agy', 'start-logs'), '');
    const server = await boot(home, { PI_DISH_AGY_COMMAND: agyCommand('default') });
    t.after(() => server.stop());
    const created = await post(server.base, '/api/sessions/new', { harness: 'agy', cwd: path.join(home, 'proj') });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const sessionId = String((0, test_types_js_1.present)(created.body.id, 'the created agy route'));
    const spawn = (0, test_types_js_1.present)(spawnOf(home, sessionId), 'the relay pane was recorded');
    assert.equal(paneExists(String(spawn.socket), String(spawn.paneId)), true, 'the registered relay keeps running');
    const closed = await post(server.base, sessionPath(sessionId, '/close'), {});
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
});
test('a busy agy relay is never hibernated', { timeout: 120000 }, async (t) => {
    const home = makeHome(t, { hibernation: 'pressure' });
    const projDir = path.join(home, 'proj');
    const server = await boot(home, {
        PI_DISH_AGY_COMMAND: agyCommand('slow'),
        PI_DISH_MEMINFO_FILE: meminfoFile(home, MEMINFO_PRESSURE),
        PI_DISH_HIBERNATION_SAMPLE_MS: '100',
    });
    t.after(() => server.stop());
    const created = await post(server.base, '/api/sessions/new', { harness: 'agy', cwd: projDir });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const sessionId = String((0, test_types_js_1.present)(created.body.id, 'the created agy route'));
    const prompted = await post(server.base, sessionPath(sessionId, '/prompt'), { message: 'start a long turn' });
    assert.equal(prompted.status, 200, JSON.stringify(prompted.body));
    await until(() => readClaim(home).turnInProgress === true, 'the claim reports the live turn');
    backdateSession(home, 3 * HOUR);
    // Several 100 ms sample intervals with pressure, yet the turn keeps it alive.
    // The sampling loop runs in the child server, so its ticks have no in-process
    // signal to await; the elapsed time is the condition being exercised.
    await new Promise(resolve => setTimeout(resolve, 800));
    assert.deepEqual(hibernationRecords(home), {}, 'no hibernation record for a working relay');
    assert.ok(fs.existsSync(claimPath(home)), 'the working relay kept its claim');
    const spawn = (0, test_types_js_1.present)(spawnOf(home, sessionId), 'the working relay kept its pane record');
    assert.equal(paneExists(String(spawn.socket), String(spawn.paneId)), true, 'the pane was not closed');
    const closed = await post(server.base, sessionPath(sessionId, '/close'), {});
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
});
test('a relay whose agent dies mid-turn leaves a resumable session with the partial text', { timeout: 120000 }, async (t) => {
    const home = makeHome(t, { hibernation: 'off' });
    const projDir = path.join(home, 'proj');
    const server = await boot(home, {
        PI_DISH_AGY_COMMAND: agyCommand('slow'),
        PI_DISH_MEMINFO_FILE: meminfoFile(home, MEMINFO_CALM),
    });
    t.after(() => server.stop());
    const created = await post(server.base, '/api/sessions/new', { harness: 'agy', cwd: projDir });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const sessionId = String((0, test_types_js_1.present)(created.body.id, 'the created agy route'));
    const prompted = await post(server.base, sessionPath(sessionId, '/prompt'), { message: 'work, then die' });
    assert.equal(prompted.status, 200, JSON.stringify(prompted.body));
    await until(() => readClaim(home).turnInProgress === true, 'the streaming reply started');
    // The agent dies under a running turn; the relay owns the flush of the open
    // assistant segment before it exits.
    const relayPid = Number(readClaim(home).pid);
    const agentPid = (0, test_types_js_1.present)(agyChildOf(relayPid), 'the panes agy child');
    process.kill(agentPid, 'SIGKILL');
    await until(() => !fs.existsSync(claimPath(home)), 'the relay retired its claim');
    const crashed = (0, test_types_js_1.present)(spawnOf(home, sessionId), 'the crashed relay pane was recorded');
    await until(() => !paneExists(String(crashed.socket), String(crashed.paneId)), 'the relay pane exited');
    const assistant = mirrorEntries(home).filter(entry => entry.type === 'message')
        .map(entry => (0, test_types_js_1.record)(entry.message)).filter(message => message.role === 'assistant').pop();
    assert.equal(messageText(assistant), 'Working on it.', 'the interrupted partial answer is in the mirror');
    assert.equal((0, test_types_js_1.record)(assistant).stopReason, 'error');
    await untilAsync(async () => {
        const listed = await get(server.base, '/api/sessions');
        return sessionRow(listed.body, sessionId)?.isActive === false;
    }, 'the crashed relay stopped counting as active');
    const listed = await get(server.base, '/api/sessions');
    const row = (0, test_types_js_1.record)((0, test_types_js_1.present)(sessionRow(listed.body, sessionId), 'the crashed route is still listed'));
    assert.equal((0, test_types_js_1.record)(row.capabilities).resume, true, 'and stays resumable');
    const resumed = await post(server.base, sessionPath(sessionId, '/resume'), {});
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(resumed.body.id, sessionId);
    const second = await post(server.base, sessionPath(sessionId, '/prompt'), { message: 'after the crash' });
    assert.equal(second.status, 200, JSON.stringify(second.body));
    await until(() => mirrorText(home).includes('after the crash'), 'the resumed relay serves a new turn');
    const closed = await post(server.base, sessionPath(sessionId, '/close'), {});
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
});
test('automatic recovery resumes an interrupted agy relay and delivers one recovery prompt', { timeout: 180000 }, async (t) => {
    const home = makeHome(t, { hibernation: 'off', recoveryMode: 'continue' });
    const projDir = path.join(home, 'proj');
    const first = await boot(home, {
        PI_DISH_AGY_COMMAND: agyCommand('crash'),
        PI_DISH_MEMINFO_FILE: meminfoFile(home, MEMINFO_CALM),
    });
    t.after(() => first.stop());
    const created = await post(first.base, '/api/sessions/new', { harness: 'agy', cwd: projDir });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const sessionId = String((0, test_types_js_1.present)(created.body.id, 'the created agy route'));
    const prompted = await post(first.base, sessionPath(sessionId, '/prompt'), { message: 'interrupt me' });
    assert.equal(prompted.status, 200, JSON.stringify(prompted.body));
    await until(() => mirrorText(home).includes('Partial before crash.'), 'the partial reply was written');
    await until(() => !fs.existsSync(claimPath(home)), 'the crashed relay retired its claim');
    await until(() => {
        const observation = recoveryObservation(home, sessionId);
        return !!observation && observation.activity === 'running';
    }, 'the relay recorded the interrupted run', 30000);
    const observation = (0, test_types_js_1.record)((0, test_types_js_1.present)(recoveryObservation(home, sessionId), 'the interruption observation'));
    assert.equal(observation.shutdown, false, 'an agent crash is not a harness shutdown');
    await untilAsync(async () => {
        const listed = await get(first.base, '/api/sessions');
        return sessionRow(listed.body, sessionId)?.isActive === false;
    }, 'the crashed session stopped counting as active');
    const listed = await get(first.base, '/api/sessions');
    const row = (0, test_types_js_1.record)((0, test_types_js_1.present)(sessionRow(listed.body, sessionId), 'the crashed route is still listed'));
    assert.equal((0, test_types_js_1.record)(row.capabilities).resume, true, 'and resumable');
    await first.stop();
    const second = await boot(home, {
        PI_DISH_AGY_COMMAND: agyCommand('crash'),
        PI_DISH_MEMINFO_FILE: meminfoFile(home, MEMINFO_CALM),
    });
    t.after(() => second.stop());
    await until(() => mirrorText(home).includes(recovery_runner_js_1.RECOVERY_PROMPT), 'the recovery prompt reached the mirror', 120000);
    await until(() => (mirrorText(home).match(/Fake Antigravity reply\./g) || []).length >= 1, 'the resumed relay answered the recovery prompt', 120000);
    const recovered = await get(second.base, '/api/recovery');
    const outcome = (0, test_types_js_1.records)(recovered.body.sessions).map(session => (0, test_types_js_1.record)(session))
        .find(session => session.id === sessionId);
    assert.equal((0, test_types_js_1.record)((0, test_types_js_1.present)(outcome, 'the recovered route is reported')).status, 'continued');
    assert.ok(fs.existsSync(claimPath(home)), 'recovery left the relay running');
    const closed = await post(second.base, sessionPath(sessionId, '/close'), {});
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
});
