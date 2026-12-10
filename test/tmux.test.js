// Generated test/tool from test/tmux.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const test_types_js_1 = require("./test-types.js");
/**
 * tmux-spawning tests for server.js + lib/tmux.js.
 *
 * Uses the real tmux (3.6b) against a throwaway server on a socket inside a
 * temp TMUX_TMPDIR (never the user's default server). A fixture stands in for
 * the `pi` binary (test/fixtures/fake-pi.js): tmux runs it, it reads
 * PI_DISH_SPAWN_TOKEN and writes a bridge-style registry entry carrying that
 * token — the same handshake the real bridge extension performs.
 *
 * HOME and TMUX_TMPDIR are pointed at temp dirs before server.js loads.
 * Run with: npm test
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const crypto = require("node:crypto");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const promises_1 = require("node:timers/promises");
const util = require("node:util");
const node_child_process_1 = require("node:child_process");
const { encodeSessionKey, VERSION: SESSION_KEY_VERSION } = require('../lib/session-key');
const { privateRootPath } = require('../lib/private-sessions');
const { createLineSplitter } = require('../lib/line-splitter');
const test_env_js_1 = require("./test-env.js");
function processEvidence(value) {
    const evidence = (0, test_types_js_1.record)(value);
    if (typeof evidence.pid !== 'number' || typeof evidence.startTime !== 'string') {
        throw new Error('Expected process identity evidence');
    }
    return { pid: evidence.pid, startTime: evidence.startTime };
}
// Run directly from a deployment shell, HOST (a tailnet address) would add a
// loopback alias listener that closing `server` leaves open, and the Prime
// socket and tmux tmpdir would point at the operator's own.
(0, test_env_js_1.applyTestEnv)();
// Short temp dirs — Unix socket paths have a ~108 char limit.
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-home-'));
const tmuxTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-tmux-'));
process.env.HOME = tmpHome;
process.env.TMUX_TMPDIR = tmuxTmp;
process.env.PORT = '0';
// Stands in for a user tmux.conf (tmux-resurrect restored a whole layout into
// pi-dish's server); servers on the user's sockets still read it.
fs.writeFileSync(path.join(tmpHome, '.tmux.conf'), 'set -g @user-conf loaded\n');
const TMUX_SOCKET = path.join(tmuxTmp, 's');
// listServers probes every socket in TMUX_TMPDIR with tmux's binary protocol.
// Keep the JSON supervisor outside that discovery root, like a separate service.
const FIXTURE = path.join(__dirname, 'fixtures', 'fake-pi.js');
const PRUNE_DRIVER = path.join(__dirname, 'fixtures', 'tmux-prune-driver.js');
const SURVIVOR_HOST = path.join(__dirname, 'fixtures', 'tmux-survivor-host.js');
// getPiLaunchSpec() reads this — run our fixture instead of a real `pi`.
process.env.PI_DISH_PI_COMMAND = `${process.execPath} ${FIXTURE}`;
process.env.PI_DISH_OMP_COMMAND = `env PI_FIXTURE_HARNESS=omp ${process.execPath} ${FIXTURE}`;
process.env.PI_DISH_PRIME_COMMAND = `env PI_FIXTURE_HARNESS=prime ${process.execPath} ${FIXTURE}`;
// Force the headless-tmux dispatch: the temp HOME has no bridge extension
// installed, so auto-detection would (correctly) fall back to RPC children.
process.env.PI_DISH_HEADLESS = 'tmux';
let tmuxOk = true;
try {
    (0, node_child_process_1.execFileSync)('tmux', ['-V'], { stdio: 'ignore' });
}
catch {
    tmuxOk = false;
}
function tmuxCmd(args) {
    return (0, node_child_process_1.execFileSync)('tmux', ['-S', TMUX_SOCKET, ...args], { encoding: 'utf8' });
}
if (tmuxOk) {
    // A config-less server with one session named "work" to new-window into.
    (0, node_child_process_1.execFileSync)('tmux', ['-S', TMUX_SOCKET, '-f', '/dev/null', 'new-session', '-d', '-s', 'work'], { stdio: 'ignore' });
}
const server = require('../server.js');
const tmux = require('../lib/tmux');
const sessionRecovery = require('../lib/session-recovery');
const bridgeRegistry = require('../lib/bridge-session');
const sessionOwnership = require('../lib/session-ownership');
const sessionFiles = require('../lib/session-files');
const sessionLaunch = require('../lib/session-launch');
const harnesses = require('../lib/harnesses');
// Prime 0.10's TUI is a client of a resident daemon. This fake daemon owns the
// roster: the fixture's prime mode registers a root over this socket (cwd plus
// session file), pi-dish lists/attaches/stops through the same protocol, and a
// kill drops the agent while the client process keeps running.
process.env.PRIME_AGENT_DAEMON_SOCKET = path.join(tmpHome, 'prime.sock');
process.env.PI_FIXTURE_PRIME_DAEMON_SOCKET = process.env.PRIME_AGENT_DAEMON_SOCKET;
let primeRows = [];
let primeRowSeq = 0;
let primeRosterTransform = rows => rows;
let primeStopMode = 'stop';
let primeProtocolVersion = 7;
let primeAfterList = () => { };
let primeAfterKill = () => { };
let primeAfterRegister = () => { };
let primeKillResponseDelayMs = 0;
const primeKills = [];
const primeSessionCommands = [];
let primeConnections = 0;
function primeRow(activeSessionId) {
    return primeRows.find(row => row.activeSessionId === activeSessionId) ?? null;
}
const primeDaemon = net.createServer(socket => {
    primeConnections++;
    socket.on('error', () => { });
    const write = (message) => { try {
        socket.write(JSON.stringify(message) + '\n');
    }
    catch { } };
    write({ type: 'daemon_hello', protocol: { name: 'prime-agent.daemon', version: primeProtocolVersion }, serverCapabilities: ['supervisor', 'sessions', 'events'] });
    socket.on('data', createLineSplitter((line) => {
        const envelope = (0, test_types_js_1.record)(JSON.parse(line));
        assert.equal(envelope.type, 'command');
        assert.deepEqual(envelope.protocol, { name: 'prime-agent.daemon', version: 7 });
        const command = (0, test_types_js_1.record)(envelope.command);
        const response = { id: envelope.id, type: 'response', command: command.type, success: true, data: {} };
        void (async () => {
            if (command.type === 'register') {
                primeRowSeq++;
                const row = {
                    activeSessionId: `prime-root-${primeRowSeq}`, workerInstanceId: `prime-worker-${primeRowSeq}`,
                    sessionId: command.sessionId, sessionFile: command.sessionFile, cwd: command.cwd,
                    workerPid: command.workerPid, workerStartTime: command.startTime,
                    runtimeKind: 'top-level', lifecycle: 'live', isStreaming: false, isCompacting: false, attachedClients: 0,
                    sessionName: `Prime ${primeRowSeq}`, model: { provider: 'anthropic', id: 'claude-opus-4' },
                    sessionActions: { steering: [], followUps: [] },
                };
                primeRows.push(row);
                response.data = { activeSessionId: row.activeSessionId, workerInstanceId: row.workerInstanceId };
                primeAfterRegister();
            }
            else if (command.type === 'list') {
                response.data = { sessions: primeRosterTransform([...primeRows]) };
                primeAfterList();
            }
            else if (command.type === 'attach') {
                response.data = { snapshot: { state: { isStreaming: false, isCompacting: false, sessionActions: { steering: [], followUps: [] } } } };
            }
            else if (command.type === 'kill') {
                primeKills.push(command.activeSessionId);
                const index = primeRows.findIndex(row => row.activeSessionId === command.activeSessionId);
                assert.ok(index >= 0, 'stop targets an exact live root');
                if (primeStopMode !== 'hang')
                    primeRows.splice(index, 1);
                if (primeKillResponseDelayMs)
                    await (0, promises_1.setTimeout)(primeKillResponseDelayMs);
                primeAfterKill();
                if (primeStopMode === 'lost-response') {
                    socket.destroy();
                    return;
                }
            }
            else if (command.activeSessionId)
                primeSessionCommands.push(command);
            // Session commands (prompt/get_state/…) succeed against the live root.
            write(response);
        })().catch(error => write({ ...response, success: false, error: String(error) }));
    }));
});
let base = '';
test.before(async () => {
    await new Promise((resolve, reject) => {
        primeDaemon.once('error', reject);
        primeDaemon.listen(process.env.PRIME_AGENT_DAEMON_SOCKET, resolve);
    });
    if (!server.listening)
        await new Promise(resolve => server.once('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string')
        throw new Error('Test server lacks TCP address');
    base = `http://127.0.0.1:${address.port}`;
});
test.after(() => {
    primeDaemon.close();
    server.close();
    try {
        (0, node_child_process_1.execFileSync)('tmux', ['-S', TMUX_SOCKET, 'kill-server'], { stdio: 'ignore' });
    }
    catch { }
    try {
        (0, node_child_process_1.execFileSync)('tmux', ['-S', path.join(tmuxTmp, 'pi-dish'), 'kill-server'], { stdio: 'ignore' });
    }
    catch { }
    try {
        fs.rmSync(tmpHome, { recursive: true, force: true });
    }
    catch { }
    try {
        fs.rmSync(tmuxTmp, { recursive: true, force: true });
    }
    catch { }
});
const get = async (requestPath) => {
    const response = await fetch(base + requestPath);
    return { status: response.status, body: (0, test_types_js_1.record)(await response.json()) };
};
const post = async (requestPath, body) => {
    const response = await fetch(base + requestPath, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
    });
    return { status: response.status, body: (0, test_types_js_1.record)(await response.json().catch(() => ({}))) };
};
const text = (value) => String(value ?? '');
test('GET /api/config reports tmux availability', async () => {
    const { body } = await get('/api/config');
    assert.equal(body.tmux, tmuxOk);
});
test('GET /api/tmux/targets lists the running server and its sessions', { skip: !tmuxOk }, async () => {
    const connectionsBefore = primeConnections;
    const { status, body } = await get('/api/tmux/targets');
    assert.equal(status, 200);
    assert.equal(body.available, true);
    const srv = (0, test_types_js_1.present)((0, test_types_js_1.records)(body.servers).find(candidate => path.resolve(String(candidate.socket)) === path.resolve(TMUX_SOCKET)));
    assert.ok(srv, 'our tmux socket is listed');
    assert.ok((0, test_types_js_1.records)(srv.sessions).some(session => session.name === 'work'), 'the "work" session is listed');
    assert.equal(primeConnections, connectionsBefore, 'tmux discovery must not probe the Prime fixture supervisor');
});
test('POST /api/sessions/new with a tmux target spawns and returns the registered id', { skip: !tmuxOk }, async () => {
    const { status, body } = await post('/api/sessions/new', {
        model: 'anthropic/claude-opus-4',
        thinking: 'high',
        target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
    });
    assert.equal(status, 200, JSON.stringify(body));
    assert.ok(body.id, 'a session id is returned');
    // It shows up as an active session (bridge registry entry present). Poll a
    // few times to ride out the registry listing's sub-second memo.
    let active = false;
    for (let i = 0; i < 10 && !active; i++) {
        const list = await get('/api/sessions?active=1');
        active = (0, test_types_js_1.records)(list.body.active).some(session => session.id === body.id);
        if (!active)
            await new Promise((r) => setTimeout(r, 200));
    }
    assert.ok(active, 'spawned session is active');
    const registry = JSON.parse(fs.readFileSync(path.join(tmpHome, '.pi', 'dish', 'sessions', `${body.id}.json`), 'utf8'));
    assert.deepEqual(registry.launchArgs.slice(registry.launchArgs.indexOf('--thinking'), registry.launchArgs.indexOf('--thinking') + 2), ['--thinking', 'high'], 'reasoning level is forwarded to a tmux-hosted pi CLI');
    // The placement was persisted for later re-priming.
    const spawn = tmux.getSpawn(text(body.id));
    assert.ok(spawn, 'tmux-spawns.json has the mapping');
    assert.equal(path.resolve(spawn.socket), path.resolve(TMUX_SOCKET));
    assert.match(spawn.paneId, /^%\d+$/);
    // The spawn must not steal focus: "work" was created with one window
    // (index 0) and an attached user would be looking at it — the pi window
    // appears in the background (new-window -d).
    const current = tmuxCmd(['display-message', '-p', '-t', 'work:', '#{window_index}']).trim();
    assert.equal(current, '0', `session's current window unchanged (got ${current})`);
    const panes = tmuxCmd(['list-panes', '-s', '-t', 'work', '-F', '#{pane_id}']).trim().split('\n');
    assert.ok(panes.includes(spawn.paneId), 'pi pane exists in the session');
});
test('a launch env override replaces the HOME and agent directory a configured pi profile sets (bot sign-in)', { skip: !tmuxOk }, async () => {
    // The interactive pi profile signs in elsewhere; the bots' relay reads tmpHome and its own agent directory.
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-other-'));
    const relayAgentDir = path.join(tmpHome, '.pi', 'bots-agent');
    const profile = `HOME=${other} PI_CODING_AGENT_DIR=${path.join(other, 'agent')}`;
    const flagDir = path.join(other, 'flag-agent');
    // pi's own rule (pi-coding-agent cli/agent-dir-arg): the last `--agent-dir <dir>` before a `--` wins.
    const piAgentDir = (args) => {
        let dir;
        for (let i = 0; i < args.length && args[i] !== '--'; i++)
            if (args[i] === '--agent-dir')
                dir = args[++i];
        return dir;
    };
    const saved = process.env.PI_DISH_PI_COMMAND;
    try {
        for (const command of [
            `${profile} ${process.execPath} ${FIXTURE} --agent-dir ${flagDir}`,
            // A wrapper: its `--` is the shell's $0, and pi receives what follows it.
            `${profile} sh -c 'exec ${process.execPath} ${FIXTURE} --agent-dir ${flagDir} "$@"' --`,
        ]) {
            process.env.PI_DISH_PI_COMMAND = command;
            const pi = harnesses.getHarness('pi');
            assert.ok(pi);
            const launch = sessionLaunch.createSessionLaunch({ runHarnessModelCommand: async () => [] });
            const outcome = await launch.launchNewSession({
                descriptor: pi, name: 'Sign in for bots', cwd: tmpHome, target: null,
                env: { HOME: tmpHome, PI_CODING_AGENT_DIR: relayAgentDir },
            });
            assert.equal(outcome.kind, 'ready', util.inspect(outcome));
            const id = outcome.kind === 'ready' ? outcome.id : '';
            const registry = (0, test_types_js_1.record)(JSON.parse(fs.readFileSync(path.join(tmpHome, '.pi', 'dish', 'sessions', `${id}.json`), 'utf8')));
            assert.deepEqual(registry.launchEnv, { HOME: tmpHome, PI_CODING_AGENT_DIR: relayAgentDir }, 'the sign-in session reads the credentials the relay reads, not the profile\u2019s');
            // The arguments the pi process received: the profile's --agent-dir, which pi applies over PI_CODING_AGENT_DIR, loses.
            assert.equal(piAgentDir(Array.isArray(registry.launchArgs) ? registry.launchArgs : []), relayAgentDir, command);
            const headless = path.join(tmuxTmp, 'pi-dish');
            const pane = (0, node_child_process_1.execFileSync)('tmux', ['-S', headless, 'list-panes', '-a', '-F', '#{pane_pid} #{pane_id}'], { encoding: 'utf8' })
                .split('\n').find(line => line.startsWith(`${registry.pid} `))?.split(' ')[1];
            assert.ok(pane, 'the sign-in session runs in a headless pane');
            (0, node_child_process_1.execFileSync)('tmux', ['-S', headless, 'kill-pane', '-t', pane], { stdio: 'ignore' });
            fs.rmSync(path.join(tmpHome, '.pi', 'dish', 'sessions', `${id}.json`), { force: true });
        }
    }
    finally {
        process.env.PI_DISH_PI_COMMAND = saved;
        fs.rmSync(other, { recursive: true, force: true });
    }
});
test('POST /api/sessions/new with private:true writes under the private root and lists the row as private', { skip: !tmuxOk }, async () => {
    const { status, body } = await post('/api/sessions/new', {
        private: true,
        target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
    });
    assert.equal(status, 200, JSON.stringify(body));
    const privateRoot = privateRootPath('pi');
    const registry = (0, test_types_js_1.record)(JSON.parse(fs.readFileSync(path.join(tmpHome, '.pi', 'dish', 'sessions', `${text(body.id)}.json`), 'utf8')));
    assert.ok(Array.isArray(registry.launchArgs), 'registry records the launch argv');
    const launchArgs = registry.launchArgs.map(String);
    const dirIndex = launchArgs.indexOf('--session-dir');
    assert.ok(dirIndex >= 0, `private spawn passes --session-dir: ${JSON.stringify(launchArgs)}`);
    assert.equal(launchArgs[dirIndex + 1], privateRoot);
    assert.equal(path.dirname(String(registry.sessionFile)), privateRoot, 'the transcript lands in the private root');
    assert.equal(fs.statSync(privateRoot).mode & 0o777, 0o700, 'the private root is owner-only');
    const locked = await get('/api/sessions?active=1');
    assert.ok(!(0, test_types_js_1.records)(locked.body.active).some(session => session.id === body.id), 'a locked list hides the private row');
    await fetch(`${base}/api/private-sessions/pin`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: '1357' }) });
    const unlock = await post('/api/private-sessions/unlock', { pin: '1357' });
    assert.equal(unlock.status, 200, JSON.stringify(unlock.body));
    const headers = { 'X-Pi-Dish-Private-Unlock': text(unlock.body.token) };
    let row;
    try {
        for (let i = 0; i < 10 && !row; i++) {
            const list = (0, test_types_js_1.record)(await (await fetch(`${base}/api/sessions?active=1`, { headers })).json());
            row = (0, test_types_js_1.records)(list.active).find(session => session.id === body.id);
            if (!row)
                await new Promise((resolve) => setTimeout(resolve, 200));
        }
    }
    finally {
        fs.rmSync(path.join(tmpHome, '.pi', 'dish', 'private-pin.json'), { force: true });
    }
    assert.ok(row, 'private session is listed as active once unlocked');
    assert.equal(row.private, true, 'the live-registry-only row carries the private flag');
});
test('POST /api/sessions/new rejects private for an unsupported harness and non-boolean input', async () => {
    const unsupported = await post('/api/sessions/new', { harness: 'prime', private: true });
    assert.equal(unsupported.status, 400);
    assert.equal(unsupported.body.error, 'Prime Agent does not support private sessions.');
    const malformed = await post('/api/sessions/new', { private: 'yes' });
    assert.equal(malformed.status, 400);
    assert.equal(malformed.body.error, 'private must be a boolean');
});
test('OMP spawn omits the launch wrapper when the discovery bridge is installed', { skip: !tmuxOk }, async () => {
    // install.sh links the bridge into OMP's extension discovery dir; a spawn
    // must then rely on discovery + the PI_DISH_SPAWN_TOKEN env instead of
    // injecting a second copy via --extension.
    const extDir = path.join(tmpHome, '.omp', 'agent', 'extensions');
    fs.mkdirSync(extDir, { recursive: true });
    const link = path.join(extDir, 'pi-dish-bridge-omp');
    fs.symlinkSync(path.join(__dirname, '..', 'extensions', 'pi-dish-bridge-omp'), link);
    try {
        const { status, body } = await post('/api/sessions/new', {
            harness: 'omp',
            target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
        });
        assert.equal(status, 200, JSON.stringify(body));
        const spawn = (0, test_types_js_1.present)(tmux.getSpawn(text(body.id)));
        assert.ok(spawn.spawnToken, 'spawn token recorded');
        const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
        const registryFile = fs.readdirSync(registryDir).find(name => {
            const entry = (0, test_types_js_1.record)(JSON.parse(fs.readFileSync(path.join(registryDir, name), 'utf8')));
            return entry.harnessId === 'omp' && entry.spawnToken === spawn.spawnToken;
        });
        assert.ok(registryFile, 'session registered via the env spawn token');
        const registry = (0, test_types_js_1.record)(JSON.parse(fs.readFileSync(path.join(registryDir, registryFile), 'utf8')));
        assert.ok(Array.isArray(registry.launchArgs) && !registry.launchArgs.includes('--extension'), `launch args carry no --extension: ${JSON.stringify(registry.launchArgs)}`);
        const wrapperDir = path.join(tmpHome, '.pi', 'dish', 'launch-wrappers');
        const wrappers = fs.existsSync(wrapperDir)
            ? fs.readdirSync(wrapperDir).filter(name => fs.readFileSync(path.join(wrapperDir, name), 'utf8').includes(text(spawn.spawnToken))) : [];
        assert.deepEqual(wrappers, [], 'no launch wrapper was materialized for this token');
    }
    finally {
        fs.rmSync(link, { force: true });
    }
});
test('OMP session models gain catalog thinking levels the live registry omits', { skip: !tmuxOk }, async () => {
    const { status, body } = await post('/api/sessions/new', {
        harness: 'omp',
        target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
    });
    assert.equal(status, 200, JSON.stringify(body));
    // The fixture's live model registry answers get_available_models without
    // per-model thinking arrays (like the real OMP runtime); the server merges
    // them in from the `omp models --json` catalog.
    const res = await fetch(`${base}/api/models?sessionId=${encodeURIComponent(text(body.id))}`);
    assert.equal(res.status, 200);
    const models = (0, test_types_js_1.records)(await res.json());
    const glm52 = (0, test_types_js_1.present)(models.find(model => model.selector === 'zai/glm-5.2'));
    assert.deepEqual(glm52.thinking, ['high', 'max'], 'catalog levels merged onto the live entry');
    assert.equal(glm52.contextWindow, 1000000, 'live registry fields survive the merge');
    const flash = (0, test_types_js_1.present)(models.find(model => model.selector === 'zai/glm-4.7-flash'));
    assert.deepEqual(flash.thinking, ['minimal', 'low', 'medium', 'high', 'xhigh']);
    const uncatalogued = (0, test_types_js_1.present)(models.find(model => model.selector === 'live-only/uncatalogued'));
    assert.equal(uncatalogued.thinking, null, 'models absent from the catalog stay list-less');
});
test('OMP spawn keeps its launch wrapper when the configured agent directory has no discovery bridge', { skip: !tmuxOk }, async () => {
    const defaultExtDir = path.join(tmpHome, '.omp', 'agent', 'extensions');
    fs.mkdirSync(defaultExtDir, { recursive: true });
    const link = path.join(defaultExtDir, 'pi-dish-bridge-omp');
    fs.symlinkSync(path.join(__dirname, '..', 'extensions', 'pi-dish-bridge-omp'), link);
    const customAgentDir = path.join(tmpHome, 'custom-omp-agent');
    fs.mkdirSync(customAgentDir, { recursive: true });
    const originalCommand = process.env.PI_DISH_OMP_COMMAND;
    process.env.PI_DISH_OMP_COMMAND = `env PI_FIXTURE_HARNESS=omp OMP_AGENT_DIR=${customAgentDir} ${process.execPath} ${FIXTURE}`;
    try {
        const { status, body } = await post('/api/sessions/new', {
            harness: 'omp',
            target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
        });
        assert.equal(status, 200, JSON.stringify(body));
        const spawn = tmux.getSpawn(text(body.id));
        const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
        const registryFile = fs.readdirSync(registryDir).find(name => {
            const entry = JSON.parse(fs.readFileSync(path.join(registryDir, name), 'utf8'));
            return entry.harnessId === 'omp' && entry.spawnToken === spawn?.spawnToken;
        });
        const registry = JSON.parse(fs.readFileSync(path.join(registryDir, (0, test_types_js_1.present)(registryFile)), 'utf8'));
        const extensionIndex = registry.launchArgs.indexOf('--extension');
        assert.ok(extensionIndex >= 0, `launch args retain --extension: ${JSON.stringify(registry.launchArgs)}`);
        assert.match(registry.launchArgs[extensionIndex + 1], /launch-wrappers/, 'the child gets a tokenized wrapper because its own discovery directory is empty');
    }
    finally {
        process.env.PI_DISH_OMP_COMMAND = originalCommand;
        fs.rmSync(link, { force: true });
    }
});
test('OMP launch uses its wrapper descriptor and encoded cross-harness identity', { skip: !tmuxOk }, async () => {
    const { status, body } = await post('/api/sessions/new', {
        harness: 'omp',
        model: 'anthropic/claude-opus-4',
        target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
    });
    assert.equal(status, 200, JSON.stringify(body));
    assert.ok(text(body.id).startsWith(SESSION_KEY_VERSION));
    assert.ok(tmux.getSpawn(text(body.id)), 'the encoded route identity owns the tmux placement');
    const list = await get('/api/sessions?active=1');
    const session = (0, test_types_js_1.records)(list.body.active).find((entry) => entry.id === body.id);
    assert.ok(session, 'OMP registration appears in the active list');
    assert.equal(session.harnessId, 'omp');
    assert.equal(session.sessionKey, body.id);
    const capabilities = (0, test_types_js_1.record)(session.capabilities);
    assert.equal(capabilities.tree, false);
    assert.equal(capabilities.export, true);
    assert.equal(session.closeMode, 'owned-pane');
    assert.equal(capabilities.close, true);
    const messages = await get(`/api/sessions/${encodeURIComponent(text(body.id))}/messages`);
    assert.equal(messages.status, 200, JSON.stringify(messages.body));
    const messageSession = (0, test_types_js_1.record)(messages.body.session);
    assert.equal(messageSession.harnessId, 'omp');
    assert.equal(messageSession.name, 'OMP tmux spawn');
    const tree = await get(`/api/sessions/${encodeURIComponent(text(body.id))}/tree`);
    assert.equal(tree.status, 409);
    assert.match(text(tree.body.error), /does not advertise live tree reads/i);
});
test('a tmux server can launch another harness after its starting release is removed', { skip: !tmuxOk }, async (t) => {
    const socket = path.join(tmuxTmp, 'rollout');
    const release = fs.mkdtempSync(path.join(tmpHome, 'release-'));
    const callerCwd = process.cwd();
    t.after(() => { try {
        (0, node_child_process_1.execFileSync)('tmux', ['-S', socket, 'kill-server'], { stdio: 'ignore' });
    }
    catch { } });
    process.chdir(release);
    try {
        await tmux.spawnInTmux({ socket, newTmuxSessionName: 'first', cwd: tmpHome, command: ['sleep', '60'] });
    }
    finally {
        process.chdir(callerCwd);
    }
    fs.rmdirSync(release);
    const pid = (0, node_child_process_1.execFileSync)('tmux', ['-S', socket, 'display-message', '-p', '#{pid}'], { encoding: 'utf8' }).trim();
    assert.ok(fs.statSync(`/proc/${pid}/cwd`).nlink > 0, 'tmux must not retain the deleted deployment directory');
    const { status, body } = await post('/api/sessions/new', {
        harness: 'omp', cwd: tmpHome, target: { type: 'tmux', socket, newTmuxSession: 'after-rollout' },
    });
    assert.equal(status, 200, JSON.stringify(body));
    const spawn = (0, test_types_js_1.present)(tmux.getSpawn(text(body.id)));
    assert.equal((await tmux.paneLocation(socket, spawn.paneId))?.tmuxSession, 'after-rollout');
    assert.equal((0, node_child_process_1.execFileSync)('tmux', ['-S', socket, 'display-message', '-p', '-t', spawn.paneId, '#{pane_current_path}'], { encoding: 'utf8' }).trim(), tmpHome);
    assert.equal((0, node_child_process_1.execFileSync)('tmux', ['-S', socket, 'show-options', '-gqv', '@user-conf'], { encoding: 'utf8' }).trim(), 'loaded', 'a server on a user socket keeps the user tmux.conf');
});
test('OMP close kills and verifies only its exact pi-dish-owned pane process tree', { skip: !tmuxOk }, async () => {
    const created = await post('/api/sessions/new', {
        harness: 'omp',
        target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const spawn = (0, test_types_js_1.present)(tmux.getSpawn(text(created.body.id)));
    processEvidence(spawn.paneProcess);
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    const registryFile = fs.readdirSync(registryDir).find(name => {
        const entry = (0, test_types_js_1.record)(JSON.parse(fs.readFileSync(path.join(registryDir, name), 'utf8')));
        return entry.harnessId === 'omp' && entry.spawnToken === spawn.spawnToken;
    });
    assert.ok(registryFile, 'matching OMP registry claim exists');
    const registryPath = path.join(registryDir, registryFile);
    const registry = (0, test_types_js_1.record)(JSON.parse(fs.readFileSync(registryPath, 'utf8')));
    const registryProcess = processEvidence(registry);
    const sibling = await post('/api/sessions/new', {
        harness: 'omp',
        target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
    });
    assert.equal(sibling.status, 200, JSON.stringify(sibling.body));
    const siblingSpawn = (0, test_types_js_1.present)(tmux.getSpawn(text(sibling.body.id)));
    const siblingRegistryFile = fs.readdirSync(registryDir).find(name => {
        const entry = (0, test_types_js_1.record)(JSON.parse(fs.readFileSync(path.join(registryDir, name), 'utf8')));
        return entry.harnessId === 'omp' && entry.spawnToken === siblingSpawn.spawnToken;
    });
    assert.ok(siblingRegistryFile, 'sibling OMP registry claim exists');
    const siblingRegistryPath = path.join(registryDir, siblingRegistryFile);
    const siblingRegistry = (0, test_types_js_1.record)(JSON.parse(fs.readFileSync(siblingRegistryPath, 'utf8')));
    const siblingProcess = processEvidence(siblingRegistry);
    try {
        const list = await get('/api/sessions?active=1');
        const session = (0, test_types_js_1.records)(list.body.active).find(entry => entry.id === created.body.id);
        assert.equal(session?.closeMode, 'owned-pane');
        assert.equal((0, test_types_js_1.record)(session?.capabilities).close, true);
        const closed = await post(`/api/sessions/${encodeURIComponent(text(created.body.id))}/close`);
        assert.equal(closed.status, 200, JSON.stringify(closed.body));
        assert.deepEqual(closed.body, { success: true });
        assert.equal(await tmux.paneExists(spawn.socket, spawn.paneId), false);
        assert.throws(() => process.kill(registryProcess.pid, 0), 'the exact OMP process exited');
        assert.equal(tmux.getSpawn(text(created.body.id)), null, 'owned pane record was removed');
        assert.equal(fs.existsSync(registryPath), false, 'closed bridge claim was pruned');
        assert.equal(await tmux.paneExists(siblingSpawn.socket, siblingSpawn.paneId), true, 'the sibling OMP pane remains live');
        assert.doesNotThrow(() => process.kill(siblingProcess.pid, 0), 'the sibling OMP process remains live');
    }
    finally {
        if (await tmux.paneExists(spawn.socket, spawn.paneId)) {
            await tmux.killPane(spawn.socket, spawn.paneId).catch(() => { });
        }
        try {
            process.kill(registryProcess.pid, 'SIGTERM');
        }
        catch { }
        fs.rmSync(registryPath, { force: true });
        await tmux.killPaneAndWait(siblingSpawn.socket, siblingSpawn.paneId, {
            knownProcesses: [siblingProcess],
        }).catch(() => { });
        tmux.removeSpawn(text(sibling.body.id), siblingSpawn);
        fs.rmSync(siblingRegistryPath, { force: true });
    }
});
test('POST /restart respawns an owned agent in the exact tmux pane', { skip: !tmuxOk }, async () => {
    const created = await post('/api/sessions/new', {
        harness: 'omp',
        target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const id = text(created.body.id);
    const beforeSpawn = (0, test_types_js_1.present)(tmux.getSpawn(id));
    const beforeProcess = processEvidence(beforeSpawn.paneProcess);
    const beforeLocation = await tmux.paneLocation(beforeSpawn.socket, beforeSpawn.paneId);
    const beforeList = await get('/api/sessions?active=1');
    const beforeSession = (0, test_types_js_1.present)((0, test_types_js_1.records)(beforeList.body.active).find(entry => entry.id === id));
    assert.equal((0, test_types_js_1.record)(beforeSession.capabilities).restart, true);
    const restarted = await post(`/api/sessions/${encodeURIComponent(id)}/restart`);
    assert.equal(restarted.status, 200, JSON.stringify(restarted.body));
    assert.deepEqual(restarted.body, {
        success: true,
        id,
        placement: 'tmux',
        paneId: beforeSpawn.paneId,
    });
    const afterSpawn = (0, test_types_js_1.present)(tmux.getSpawn(id), 'replacement owns a persisted pane claim');
    const afterProcess = processEvidence(afterSpawn.paneProcess);
    assert.equal(afterSpawn.paneId, beforeSpawn.paneId, 'restart preserves pane identity');
    assert.equal(path.resolve(afterSpawn.socket), path.resolve(beforeSpawn.socket));
    assert.notEqual(afterSpawn.spawnToken, beforeSpawn.spawnToken, 'replacement has fresh launch authority');
    assert.notEqual(afterProcess.pid, beforeProcess.pid, 'replacement is a fresh CLI process');
    assert.deepEqual(await tmux.paneLocation(afterSpawn.socket, afterSpawn.paneId), beforeLocation, 'restart preserves the tmux session and window');
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    const replacement = fs.readdirSync(registryDir)
        .map(name => (0, test_types_js_1.record)(JSON.parse(fs.readFileSync(path.join(registryDir, name), 'utf8'))))
        .find(entry => entry.harnessId === 'omp' && entry.spawnToken === afterSpawn.spawnToken);
    const replacementEntry = (0, test_types_js_1.present)(replacement, 'replacement bridge registration is live');
    assert.equal(fs.realpathSync(text(replacementEntry.sessionFile)), fs.realpathSync(text(beforeSession.sessionFile)));
    const closed = await post(`/api/sessions/${encodeURIComponent(id)}/close`);
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
});
test('OMP close stays unavailable for a live pane pi-dish does not own', { skip: !tmuxOk }, async () => {
    const created = await post('/api/sessions/new', {
        harness: 'omp',
        target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const spawn = tmux.getSpawn(text(created.body.id));
    assert.ok(spawn);
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    const registryFile = fs.readdirSync(registryDir).find(name => {
        const entry = JSON.parse(fs.readFileSync(path.join(registryDir, name), 'utf8'));
        return entry.harnessId === 'omp' && entry.spawnToken === spawn.spawnToken;
    });
    assert.ok(registryFile);
    const registryPath = path.join(registryDir, registryFile);
    const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
    try {
        assert.equal(tmux.removeSpawn(text(created.body.id), spawn), true, 'simulate an externally owned live pane');
        const list = await get('/api/sessions?active=1');
        const session = (0, test_types_js_1.records)(list.body.active).find((entry) => entry.id === created.body.id);
        assert.equal((0, test_types_js_1.record)(session?.capabilities).close, false);
        assert.equal((0, test_types_js_1.record)(session?.capabilities).restart, false);
        const refused = await post(`/api/sessions/${encodeURIComponent(text(created.body.id))}/close`);
        assert.equal(refused.status, 409, JSON.stringify(refused.body));
        assert.match(text(refused.body.error), /not launched by pi-dish/i);
        const restartRefused = await post(`/api/sessions/${encodeURIComponent(text(created.body.id))}/restart`);
        assert.equal(restartRefused.status, 409, JSON.stringify(restartRefused.body));
        assert.match(text(restartRefused.body.error), /only for RPC sessions and tmux panes launched by pi-dish/i);
        assert.equal(await tmux.paneExists(spawn.socket, spawn.paneId), true, 'unowned pane remains live');
        assert.doesNotThrow(() => process.kill(registry.pid, 0), 'unowned OMP process remains live');
    }
    finally {
        await tmux.killPaneAndWait(spawn.socket, spawn.paneId, {
            knownProcesses: [{ pid: registry.pid, startTime: registry.startTime }],
        }).catch(() => { });
        fs.rmSync(registryPath, { force: true });
    }
});
test('OMP resume selects its corpus and uses the descriptor resume path without RPC', { skip: !tmuxOk }, async () => {
    const nativeId = 'omp-resume-fixture';
    const file = path.join(tmpHome, '.omp', 'agent', 'sessions', 'project', `${nativeId}.jsonl`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, [
        { type: 'title', title: 'Resume OMP' },
        { type: 'session', id: nativeId, cwd: tmpHome },
    ].map(value => JSON.stringify(value)).join('\n') + '\n');
    const routeId = encodeSessionKey('omp', (0, test_types_js_1.nativeId)(nativeId));
    const resumed = await post(`/api/sessions/${encodeURIComponent(routeId)}/resume`, {
        model: 'zai/glm-4.7-flash',
        target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
    });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(resumed.body.id, routeId);
    assert.ok(tmux.getSpawn(routeId));
    const entries = fs.readdirSync(path.join(tmpHome, '.pi', 'dish', 'sessions'))
        .map(name => JSON.parse(fs.readFileSync(path.join(tmpHome, '.pi', 'dish', 'sessions', name), 'utf8')));
    const registry = entries.find(entry => entry.sessionId === nativeId);
    assert.ok(registry, 'resumed OMP bridge registration is present');
    assert.deepEqual(registry.launchArgs.slice(registry.launchArgs.indexOf('--model')), [
        '--model', 'zai/glm-4.7-flash',
    ], 'resume model override reaches omp argv');
    const spawn = (0, test_types_js_1.present)(tmux.getSpawn(routeId));
    assert.equal(tmuxCmd(['show-options', '-p', '-v', '-t', String(spawn.paneId), 'remain-on-exit']).trim(), '', 'a registered pane no longer stays open after its command exits');
});
test('alternate harness registration timeout cleans its pane and never falls back to RPC', { skip: !tmuxOk }, async () => {
    const before = tmuxCmd(['list-panes', '-s', '-t', 'work', '-F', '#{pane_id}']).trim().split('\n').filter(Boolean);
    process.env.PI_DISH_OMP_COMMAND = `env PI_FIXTURE_HARNESS=omp PI_FIXTURE_NOREGISTER=1 ${process.execPath} ${FIXTURE}`;
    process.env.PI_DISH_SPAWN_TIMEOUT_MS = '300';
    try {
        const { status, body } = await post('/api/sessions/new', {
            harness: 'omp',
            target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
        });
        assert.equal(status, 500, JSON.stringify(body));
        assert.match(text(body.error), /Oh My Pi did not register/i);
        assert.doesNotMatch(text(body.error), /RPC fallback/i);
        const after = tmuxCmd(['list-panes', '-s', '-t', 'work', '-F', '#{pane_id}']).trim().split('\n').filter(Boolean);
        assert.deepEqual(after.sort(), before.sort(), 'failed alternate launch leaves no extra pane');
    }
    finally {
        process.env.PI_DISH_OMP_COMMAND = `env PI_FIXTURE_HARNESS=omp ${process.execPath} ${FIXTURE}`;
        delete process.env.PI_DISH_SPAWN_TIMEOUT_MS;
    }
});
test('alternate harness that dies at startup reports its output without waiting out the timeout', { skip: !tmuxOk }, async () => {
    const before = tmuxCmd(['list-panes', '-s', '-t', 'work', '-F', '#{pane_id}']).trim().split('\n').filter(Boolean);
    process.env.PI_DISH_OMP_COMMAND = `env PI_FIXTURE_HARNESS=omp PI_FIXTURE_STARTUP_CRASH=1 ${process.execPath} ${FIXTURE}`;
    process.env.PI_DISH_SPAWN_TIMEOUT_MS = '20000';
    // A user exit notice that prints the command line must never reach the captured output.
    tmuxCmd(['set-option', '-gw', 'remain-on-exit-format', 'LEAKED #{pane_start_command}']);
    const logged = [];
    const consoleError = console.error;
    console.error = (...args) => { logged.push(util.format(...args)); };
    const started = Date.now();
    try {
        const { status, body } = await post('/api/sessions/new', {
            harness: 'omp',
            target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
        });
        assert.equal(status, 500, JSON.stringify(body));
        const error = text(body.error);
        // tmux can see the pty close well before it reaps the command, so the status is best effort.
        assert.match(error, /Oh My Pi exited(?: with status 1)? during startup/);
        assert.match(error, /SQLiteError: Database ".*agent\.db": database is locked/);
        assert.match(error, /another process holds a write lock/);
        assert.doesNotMatch(error, /bun:sqlite:318/, 'stack frames are left out');
        assert.doesNotMatch(error, /LEAKED|PI_FIXTURE_STARTUP_CRASH/, 'no exit notice or command line in the output');
        assert.doesNotMatch(error, /did not register/i);
        assert.ok(Date.now() - started < 10000, 'the failure does not wait for the 20 s registration timeout');
        const log = logged.join('\n');
        assert.match(log, /Oh My Pi exited(?: with status 1)? during startup.*SQLite database locked/);
        assert.doesNotMatch(log, /agent\.db|SQLiteError/, 'the output tail goes to the client, not the server log');
        const after = tmuxCmd(['list-panes', '-s', '-t', 'work', '-F', '#{pane_id}']).trim().split('\n').filter(Boolean);
        assert.deepEqual(after.sort(), before.sort(), 'the dead pane is closed');
    }
    finally {
        console.error = consoleError;
        tmuxCmd(['set-option', '-gwu', 'remain-on-exit-format']);
        process.env.PI_DISH_OMP_COMMAND = `env PI_FIXTURE_HARNESS=omp ${process.execPath} ${FIXTURE}`;
        delete process.env.PI_DISH_SPAWN_TIMEOUT_MS;
    }
});
test('a routine whose launch dies at startup keeps the output in its ledger, out of the server log', { skip: !tmuxOk }, async () => {
    process.env.PI_DISH_OMP_COMMAND = `env PI_FIXTURE_HARNESS=omp PI_FIXTURE_STARTUP_CRASH=1 ${process.execPath} ${FIXTURE}`;
    const logged = [];
    const consoleError = console.error;
    const consoleWarn = console.warn;
    console.error = console.warn = (...args) => { logged.push(util.format(...args)); };
    try {
        const created = await post('/api/routines', { name: 'crash-routine', harness: 'omp', cwd: tmpHome, prompt: 'Ping.' });
        assert.equal(created.status, 201, JSON.stringify(created.body));
        const routineId = text((0, test_types_js_1.record)(created.body.routine).id);
        const started = await post(`/api/routines/${routineId}/invoke`, {});
        assert.equal(started.status, 202, JSON.stringify(started.body));
        const invocationId = text((0, test_types_js_1.record)(started.body.invocation).id);
        let invocation = {};
        for (const deadline = Date.now() + 15000; Date.now() < deadline; await (0, promises_1.setTimeout)(100)) {
            invocation = (0, test_types_js_1.record)((await get(`/api/routine-invocations/${invocationId}`)).body.invocation);
            if (invocation.status !== 'starting')
                break;
        }
        assert.equal(invocation.status, 'errored', JSON.stringify(invocation));
        assert.match(text(invocation.error), /SQLiteError: Database ".*agent\.db": database is locked/, 'the routine ledger keeps the launch output');
        const log = logged.join('\n');
        assert.match(log, /Routine crash-routine invocation failed: Oh My Pi exited(?: with status 1)? during startup.*SQLite database locked/);
        assert.doesNotMatch(log, /Last output|SQLiteError|agent\.db/, 'no log line carries the output tail');
    }
    finally {
        console.error = consoleError;
        console.warn = consoleWarn;
        process.env.PI_DISH_OMP_COMMAND = `env PI_FIXTURE_HARNESS=omp ${process.execPath} ${FIXTURE}`;
    }
});
test('killPaneIfDead removes a dead pane and spares one respawned under the same id', { skip: !tmuxOk }, async (t) => {
    const socket = path.join(tmuxTmp, 'deadpane');
    t.after(() => { try {
        (0, node_child_process_1.execFileSync)('tmux', ['-S', socket, 'kill-server'], { stdio: 'ignore' });
    }
    catch { } });
    const on = (args) => (0, node_child_process_1.execFileSync)('tmux', ['-S', socket, ...args], { encoding: 'utf8' }).trim();
    on(['-f', '/dev/null', 'new-session', '-d', '-s', 'deadpane', 'sleep 60']);
    on(['set-option', '-w', '-t', 'deadpane', 'remain-on-exit', 'on']);
    const dead = on(['split-window', '-d', '-t', 'deadpane', '-P', '-F', '#{pane_id}', 'sh -c "exit 3"']);
    const revived = on(['split-window', '-d', '-t', 'deadpane', '-P', '-F', '#{pane_id}', 'sh -c "exit 4"']);
    const deadState = (pane) => on(['display-message', '-p', '-t', pane, '#{pane_dead}']);
    for (const deadline = Date.now() + 5000; deadState(dead) !== '1' || deadState(revived) !== '1'; await (0, promises_1.setTimeout)(50)) {
        assert.ok(Date.now() < deadline, 'both split panes die');
    }
    on(['respawn-pane', '-t', revived, 'sleep 60']);
    assert.equal(deadState(revived), '0');
    await tmux.killPaneIfDead(socket, dead);
    await tmux.killPaneIfDead(socket, revived);
    const panes = on(['list-panes', '-t', 'deadpane', '-F', '#{pane_id}']).split('\n');
    assert.ok(!panes.includes(dead), 'the dead pane is removed');
    assert.ok(panes.includes(revived), 'the respawned pane is left running');
});
test('a launch wrapper that exits early never starts an RPC writer beside its surviving child', { skip: !tmuxOk }, async () => {
    const id = '2026-12-06T12-00-00-wrapperexit';
    const dir = path.join(tmpHome, '.pi', 'agent', 'sessions', 'wrapperexit');
    const sessionFile = path.join(dir, `${id}.jsonl`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(sessionFile, JSON.stringify({ type: 'session', cwd: tmpHome }) + '\n');
    const rpcFixture = path.join(__dirname, 'fixtures', 'fake-rpc-pi.js');
    const startLog = path.join(tmpHome, 'wrapper-exit-rpc-starts.jsonl');
    const childFile = path.join(tmpHome, 'wrapper-exit-child.pid');
    // The wrapper detaches the real Pi (which has not registered yet) and exits 0.
    const router = `if [ "$1" = "--mode" ]; then exec ${process.execPath} ${rpcFixture} "$@"; fi; `
        + `setsid ${process.execPath} ${FIXTURE} "$@" </dev/null >/dev/null 2>&1 & echo $! > ${childFile}; sleep 0.5; exit 0`;
    process.env.PI_DISH_SPAWN_TIMEOUT_MS = '8000';
    process.env.PI_DISH_PI_COMMAND = `env PI_FIXTURE_NOREGISTER=1 PI_FIXTURE_START_LOG=${startLog} sh -c '${router}' --`;
    // The wrapper records its child's pid; the finally reads it too, so a failed assertion cannot leak the child.
    const wrapperChild = () => {
        try {
            return Number(fs.readFileSync(childFile, 'utf8')) || 0;
        }
        catch {
            return 0;
        }
    };
    try {
        const { status, body } = await post(`/api/sessions/${id}/resume`, {});
        assert.equal(status, 500, JSON.stringify(body));
        // tmux can mark the pane dead at pty EOF before it reaps the wrapper, so the status is best effort.
        assert.match(text(body.error), /Pi exited(?: with status 0)? during startup/);
        assert.doesNotMatch(text(body.error), /RPC/);
        const childPid = wrapperChild();
        assert.ok(childPid > 0, 'the wrapper recorded its child');
        assert.doesNotThrow(() => process.kill(childPid, 0), 'the wrapper child is still alive');
        assert.equal(fs.existsSync(startLog), false, 'no RPC fallback started');
        // Harness processes only: a tmux server started for this launch carries the whole argv too.
        const writers = fs.readdirSync('/proc').filter(pid => /^\d+$/.test(pid)).filter(pid => {
            try {
                const argv = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
                return argv[0] === process.execPath && argv.includes(sessionFile);
            }
            catch {
                return false;
            }
        });
        assert.deepEqual(writers, [String(childPid)], 'only the surviving child has the transcript open');
    }
    finally {
        const childPid = wrapperChild();
        if (childPid) {
            try {
                process.kill(childPid, 'SIGKILL');
            }
            catch { }
        }
        delete process.env.PI_DISH_SPAWN_TIMEOUT_MS;
        process.env.PI_DISH_PI_COMMAND = `${process.execPath} ${FIXTURE}`;
    }
});
test('alternate launch rejects incomplete claims and mismatched socket hello identity', { skip: !tmuxOk }, async () => {
    const cases = [
        ['PI_FIXTURE_INCOMPLETE_CLAIM', /did not register/i],
        ['PI_FIXTURE_HELLO_MISMATCH', /identity proof failed/i],
    ];
    for (const [flag, errorPattern] of cases) {
        const before = tmuxCmd(['list-panes', '-s', '-t', 'work', '-F', '#{pane_id}']).trim().split('\n').filter(Boolean);
        process.env.PI_DISH_OMP_COMMAND = `env PI_FIXTURE_HARNESS=omp ${flag}=1 ${process.execPath} ${FIXTURE}`;
        process.env.PI_DISH_SPAWN_TIMEOUT_MS = '400';
        try {
            const result = await post('/api/sessions/new', {
                harness: 'omp',
                target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
            });
            assert.equal(result.status, 500, JSON.stringify(result.body));
            assert.match(text(result.body.error), errorPattern);
            assert.doesNotMatch(text(result.body.error), /RPC fallback/i);
            const after = tmuxCmd(['list-panes', '-s', '-t', 'work', '-F', '#{pane_id}']).trim().split('\n').filter(Boolean);
            assert.deepEqual(after.sort(), before.sort(), `${flag} launch leaves no extra pane`);
        }
        finally {
            process.env.PI_DISH_OMP_COMMAND = `env PI_FIXTURE_HARNESS=omp ${process.execPath} ${FIXTURE}`;
            delete process.env.PI_DISH_SPAWN_TIMEOUT_MS;
        }
    }
});
function primeAgent(spawn) {
    const agent = (0, test_types_js_1.record)((0, test_types_js_1.present)(spawn.primeAgent));
    for (const field of ['daemonSocket', 'activeSessionId', 'workerInstanceId', 'sessionFile']) {
        assert.equal(typeof agent[field], 'string', `Prime launch lacks ${field}`);
    }
    return agent;
}
function recordPrimeSpawn(id, spawn, agent, paneProcess = spawn.paneProcess) {
    tmux.recordSpawn(id, {
        socket: String(spawn.socket), paneId: String(spawn.paneId),
        paneProcess: processEvidence(paneProcess), primeAgent: agent,
    });
}
function primeSessionId(agent) {
    return path.basename(String(agent.sessionFile), '.jsonl');
}
/**
 * Model a Prime TUI `/new` that happened while pi-dish was down: the daemon
 * keeps the same worker (`activeSessionId`) but reports a new transcript and
 * JSONL identity, so only the recorded spawn route key is stale.
 */
function switchPrimeSession(row) {
    const switchedNative = '2026-07-09T00-00-00-switched1';
    const sessionFile = path.join(tmpHome, '.prime', 'agent', 'sessions', `${switchedNative}.jsonl`);
    fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
    fs.writeFileSync(sessionFile, `${JSON.stringify({ type: 'session', version: 3, id: switchedNative, cwd: tmpHome })}\n`);
    row.sessionId = switchedNative;
    row.sessionFile = sessionFile;
    return encodeSessionKey('prime', (0, test_types_js_1.nativeId)(switchedNative));
}
test('Prime managed launch identifies the daemon root agent and records ownership', { skip: !tmuxOk }, async (t) => {
    const created = await post('/api/sessions/new', {
        harness: 'prime',
        target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const id = text(created.body.id);
    assert.ok(id.startsWith(SESSION_KEY_VERSION), 'Prime routes are encoded session keys');
    const spawn = (0, test_types_js_1.present)(tmux.getSpawn(id));
    const agent = primeAgent(spawn);
    const row = (0, test_types_js_1.present)(primeRow(agent.activeSessionId));
    const paneProcess = processEvidence(spawn.paneProcess);
    t.after(async () => {
        primeRows = [];
        if (await tmux.paneExists(String(spawn.socket), String(spawn.paneId))) {
            await tmux.killPane(String(spawn.socket), String(spawn.paneId));
        }
    });
    assert.equal(spawn.spawnToken, undefined, 'Prime launches carry no bridge spawn token');
    assert.equal(spawn.wrapperPath, undefined, 'Prime launches materialize no wrapper');
    assert.equal(path.resolve(String(agent.daemonSocket)), path.resolve(String(process.env.PRIME_AGENT_DAEMON_SOCKET)));
    assert.equal(row.sessionFile, agent.sessionFile, 'the recorded root owns the launch transcript');
    assert.equal(path.resolve(String(row.cwd)), path.resolve(tmpHome), 'the registered root reports the launch directory');
    assert.equal(row.workerInstanceId, agent.workerInstanceId);
    assert.equal(paneProcess.pid, row.workerPid, 'the recorded pane process is the TUI client that registered');
    assert.equal(await tmux.paneExists(String(spawn.socket), String(spawn.paneId)), true);
    const list = await get('/api/sessions?active=1');
    assert.equal((0, test_types_js_1.records)(list.body.active).find(entry => entry.id === id)?.closeMode, 'owned-agent');
});
test('Prime close stops the daemon root through kill and removes the client pane', { skip: !tmuxOk }, async (t) => {
    const created = await post('/api/sessions/new', {
        harness: 'prime', target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const id = text(created.body.id);
    const spawn = (0, test_types_js_1.present)(tmux.getSpawn(id));
    const agent = primeAgent(spawn);
    t.after(async () => {
        primeRows = [];
        if (await tmux.paneExists(String(spawn.socket), String(spawn.paneId))) {
            await tmux.killPane(String(spawn.socket), String(spawn.paneId));
        }
    });
    const killsBefore = primeKills.length;
    const closed = await post(`/api/sessions/${encodeURIComponent(id)}/close`);
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    assert.deepEqual(closed.body, { success: true });
    assert.deepEqual(primeKills.slice(killsBefore), [agent.activeSessionId], 'close stops the exact daemon root');
    assert.equal(primeRow(agent.activeSessionId), null, 'the roster no longer lists the stopped agent');
    assert.equal(await tmux.paneExists(String(spawn.socket), String(spawn.paneId)), false, 'the client pane was removed');
    assert.equal(tmux.getSpawn(id), null, 'client ownership record was removed');
});
test('Prime close refuses a manual (unrecorded) agent', { skip: !tmuxOk }, async (t) => {
    const created = await post('/api/sessions/new', {
        harness: 'prime', target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const id = text(created.body.id);
    const spawn = (0, test_types_js_1.present)(tmux.getSpawn(id));
    const agent = primeAgent(spawn);
    t.after(async () => {
        primeRows = [];
        if (await tmux.paneExists(String(spawn.socket), String(spawn.paneId))) {
            await tmux.killPane(String(spawn.socket), String(spawn.paneId));
        }
    });
    tmux.removeSpawn(id, spawn);
    const killsBefore = primeKills.length;
    const refused = await post(`/api/sessions/${encodeURIComponent(id)}/close`);
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.match(text(refused.body.error), /not launched by pi-dish/i);
    assert.equal(primeKills.length, killsBefore, 'no daemon kill was sent');
    assert.ok(primeRow(agent.activeSessionId), 'the agent keeps running');
    assert.equal(await tmux.paneExists(String(spawn.socket), String(spawn.paneId)), true);
    assert.notEqual(sessionRecovery.getControl('prime', primeSessionId(agent)).closed, true, 'refused close rolls back recovery intent');
});
test('Prime close refuses a replaced client pane', { skip: !tmuxOk }, async (t) => {
    const created = await post('/api/sessions/new', {
        harness: 'prime', target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const id = text(created.body.id);
    const spawn = (0, test_types_js_1.present)(tmux.getSpawn(id));
    const agent = primeAgent(spawn);
    t.after(async () => {
        primeRows = [];
        if (await tmux.paneExists(String(spawn.socket), String(spawn.paneId))) {
            await tmux.killPane(String(spawn.socket), String(spawn.paneId));
        }
    });
    recordPrimeSpawn(id, spawn, agent, { ...processEvidence(spawn.paneProcess), startTime: '0' });
    const killsBefore = primeKills.length;
    const refused = await post(`/api/sessions/${encodeURIComponent(id)}/close`);
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.match(text(refused.body.error), /been replaced/i);
    assert.equal(primeKills.length, killsBefore, 'a mismatched ownership record cannot stop the agent');
    assert.ok(primeRow(agent.activeSessionId), 'the agent remains alive after refused close');
    assert.equal(await tmux.paneExists(String(spawn.socket), String(spawn.paneId)), true, 'a mismatched ownership record cannot kill the current pane');
    assert.notEqual(sessionRecovery.getControl('prime', primeSessionId(agent)).closed, true);
});
async function primeLaunchFixture(t) {
    const created = await post('/api/sessions/new', {
        harness: 'prime', target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const id = text(created.body.id);
    const spawn = (0, test_types_js_1.present)(tmux.getSpawn(id));
    const agent = primeAgent(spawn);
    const row = (0, test_types_js_1.present)(primeRow(agent.activeSessionId));
    t.after(async () => {
        primeRosterTransform = rows => rows;
        primeAfterList = () => { };
        primeAfterKill = () => { };
        primeAfterRegister = () => { };
        primeKillResponseDelayMs = 0;
        primeStopMode = 'stop';
        primeProtocolVersion = 7;
        primeRows = [];
        if (await tmux.paneExists(String(spawn.socket), String(spawn.paneId))) {
            await tmux.killPane(String(spawn.socket), String(spawn.paneId));
        }
    });
    return { id, spawn, agent, row };
}
test('Prime restart replaces the daemon agent in the same pane and transcript without stopping its peer', { skip: !tmuxOk }, async (t) => {
    const { id, spawn, agent, row } = await primeLaunchFixture(t);
    const peer = await primeLaunchFixture(t);
    const location = (0, test_types_js_1.present)(await tmux.paneLocation(String(spawn.socket), String(spawn.paneId)));
    const transcript = fs.readFileSync(String(agent.sessionFile), 'utf8');
    const killsBefore = primeKills.length;
    const restart = await post(`/api/sessions/${encodeURIComponent(id)}/restart`);
    assert.equal(restart.status, 200, JSON.stringify(restart.body));
    assert.deepEqual(restart.body, { success: true, id, placement: 'tmux', paneId: spawn.paneId });
    assert.deepEqual(primeKills.slice(killsBefore), [agent.activeSessionId], 'the old root was stopped through the daemon');
    assert.equal(primeRow(agent.activeSessionId), null, 'the old agent left the roster');
    assert.ok(primeRow(peer.agent.activeSessionId), 'the other root remains alive');
    const replacementSpawn = (0, test_types_js_1.present)(tmux.getSpawn(id));
    const replacement = primeAgent(replacementSpawn);
    assert.equal(replacementSpawn.socket, spawn.socket);
    assert.equal(replacementSpawn.paneId, spawn.paneId, 'restart reuses the same pane');
    assert.notEqual(replacement.activeSessionId, agent.activeSessionId);
    assert.notEqual(replacement.workerInstanceId, agent.workerInstanceId);
    assert.equal(replacement.sessionFile, agent.sessionFile, 'restart resumes the same transcript');
    assert.notEqual(processEvidence(replacementSpawn.paneProcess).pid, processEvidence(spawn.paneProcess).pid);
    assert.deepEqual(await tmux.paneLocation(String(spawn.socket), String(spawn.paneId)), location);
    assert.ok(primeRow(replacement.activeSessionId), 'the replacement is listed in the roster');
    assert.equal(fs.readFileSync(String(agent.sessionFile), 'utf8'), transcript);
    assert.equal(await tmux.paneExists(String(peer.spawn.socket), String(peer.spawn.paneId)), true);
    assert.notEqual(sessionRecovery.getControl('prime', text(row.sessionId)).closed, true, 'restart never retires recovery intent');
});
test('Prime restart rejects unowned, replaced and drifted ownership', { skip: !tmuxOk }, async (t) => {
    const { id, spawn, agent, row } = await primeLaunchFixture(t);
    const killsBefore = primeKills.length;
    const refused = async (pattern, { paneAlive = true } = {}) => {
        const result = await post(`/api/sessions/${encodeURIComponent(id)}/restart`);
        assert.equal(result.status, 409, JSON.stringify(result.body));
        assert.match(text(result.body.error), pattern);
        assert.equal(primeKills.length, killsBefore, 'no daemon kill was sent');
        assert.ok(primeRow(agent.activeSessionId), 'the agent keeps running');
        assert.equal(await tmux.paneExists(String(spawn.socket), String(spawn.paneId)), paneAlive);
    };
    tmux.removeSpawn(id, spawn);
    await refused(/launched into a tmux pane/i);
    recordPrimeSpawn(id, spawn, agent, { ...processEvidence(spawn.paneProcess), startTime: '0' });
    await refused(/no longer proves ownership/i);
    recordPrimeSpawn(id, spawn, agent);
    primeRosterTransform = rows => rows.map(entry => ({ ...entry, workerInstanceId: 'other-worker' }));
    await refused(/no longer matches this live agent/i);
    primeRosterTransform = rows => rows.map(entry => ({ ...entry, activeSessionId: 'another-root' }));
    await refused(/no longer matches this live agent/i);
    primeRosterTransform = rows => rows;
    recordPrimeSpawn(id, spawn, { ...agent, activeSessionId: 'foreign-root' });
    await refused(/no longer matches this live agent/i);
    recordPrimeSpawn(id, spawn, agent);
    await tmux.killPane(String(spawn.socket), String(spawn.paneId));
    await refused(/no longer proves ownership/i, { paneAlive: false });
    assert.notEqual(sessionRecovery.getControl('prime', text(row.sessionId)).closed, true, 'refused restarts never touch close intent');
});
for (const mode of ['lost-response', 'hang', 'replaced-pane']) {
    test(`Prime restart ${mode} never launches a replacement after an unproved stop or pane`, { skip: !tmuxOk }, async (t) => {
        const { id, spawn, agent, row } = await primeLaunchFixture(t);
        const oldTimeout = process.env.PI_DISH_CLOSE_TIMEOUT_MS;
        process.env.PI_DISH_CLOSE_TIMEOUT_MS = '300';
        t.after(() => {
            if (oldTimeout === undefined)
                delete process.env.PI_DISH_CLOSE_TIMEOUT_MS;
            else
                process.env.PI_DISH_CLOSE_TIMEOUT_MS = oldTimeout;
        });
        if (mode === 'replaced-pane') {
            primeAfterKill = () => { tmuxCmd(['respawn-pane', '-k', '-t', String(spawn.paneId), 'sleep 3600']); };
        }
        else
            primeStopMode = mode;
        const killsBefore = primeKills.length;
        const result = await post(`/api/sessions/${encodeURIComponent(id)}/restart`);
        assert.equal(result.status, 500, JSON.stringify(result.body));
        assert.equal(primeKills.length, killsBefore + 1, 'no retry of an indeterminate stop');
        assert.equal(primeAgent((0, test_types_js_1.present)(tmux.getSpawn(id))).activeSessionId, agent.activeSessionId, 'no new launch');
        assert.equal(await tmux.paneExists(String(spawn.socket), String(spawn.paneId)), true);
        if (mode === 'hang')
            assert.ok(primeRow(agent.activeSessionId), 'no signal escalation');
        if (mode === 'replaced-pane') {
            assert.equal(result.body.stopped, true);
            assert.match(text(result.body.error), /been replaced|process changed/i);
        }
        else {
            assert.match(text(result.body.error), mode === 'lost-response' ? /connection closed/i : /did not leave the daemon roster/i);
        }
        assert.notEqual(sessionRecovery.getControl('prime', text(row.sessionId)).closed, true);
    });
}
test('Prime restart excludes competing restart, close and resume requests while replacing its agent', { skip: !tmuxOk }, async (t) => {
    const { id, spawn, agent } = await primeLaunchFixture(t);
    primeKillResponseDelayMs = 800;
    const killsBefore = primeKills.length;
    const restart = post(`/api/sessions/${encodeURIComponent(id)}/restart`);
    for (let i = 0; i < 300 && primeKills.length === killsBefore; i++)
        await (0, promises_1.setTimeout)(10);
    assert.equal(primeKills.length, killsBefore + 1, 'restart reached the daemon stop');
    for (const action of ['restart', 'close', 'resume']) {
        const result = await post(`/api/sessions/${encodeURIComponent(id)}/${action}`);
        assert.equal(result.status, 409, JSON.stringify(result.body));
        assert.match(text(result.body.error), /restart/i);
    }
    const result = await restart;
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.notEqual(primeAgent((0, test_types_js_1.present)(tmux.getSpawn(id))).activeSessionId, agent.activeSessionId);
});
test('Prime failed replacement stays inspectable and blocks a second writer even after its client exits', { skip: !tmuxOk }, async (t) => {
    const { id, spawn, agent } = await primeLaunchFixture(t);
    const oldCommand = process.env.PI_DISH_PRIME_COMMAND;
    const oldTimeout = process.env.PI_DISH_SPAWN_TIMEOUT_MS;
    // The replacement client never registers a root: the launch must report an
    // uncertain replacement instead of letting a second writer start.
    process.env.PI_DISH_PRIME_COMMAND = `env PI_FIXTURE_HARNESS=prime PI_FIXTURE_PRIME_NO_REGISTER=1 ${process.execPath} ${FIXTURE}`;
    process.env.PI_DISH_SPAWN_TIMEOUT_MS = '1500';
    t.after(() => {
        process.env.PI_DISH_PRIME_COMMAND = oldCommand;
        if (oldTimeout === undefined)
            delete process.env.PI_DISH_SPAWN_TIMEOUT_MS;
        else
            process.env.PI_DISH_SPAWN_TIMEOUT_MS = oldTimeout;
    });
    const result = await post(`/api/sessions/${encodeURIComponent(id)}/restart`);
    assert.equal(result.status, 500, JSON.stringify(result.body));
    assert.equal(result.body.stopped, true);
    assert.match(text(result.body.error), /left open for inspection/);
    assert.equal(primeRow(agent.activeSessionId), null, 'the old agent was stopped');
    assert.equal(await tmux.paneExists(String(spawn.socket), String(spawn.paneId)), true);
    await tmux.killPane(String(spawn.socket), String(spawn.paneId));
    const retry = await post(`/api/sessions/${encodeURIComponent(id)}/resume`);
    assert.equal(retry.status, 409, JSON.stringify(retry.body));
    assert.match(text(retry.body.error), /previous Prime restart/);
});
test('Prime restart rejects a replacement whose client pane changed', { skip: !tmuxOk }, async (t) => {
    const { id, spawn, agent } = await primeLaunchFixture(t);
    const originalProbe = tmux.paneProcessIdentity;
    t.after(() => { tmux.paneProcessIdentity = originalProbe; });
    tmux.paneProcessIdentity = async (socket, paneId) => {
        // The spawn record is dropped right before identification; swap the client
        // once the replacement root is already listed.
        if (paneId === spawn.paneId && socket === spawn.socket && !tmux.getSpawn(id)
            && primeRows.some(row => row.sessionFile === agent.sessionFile && row.activeSessionId !== agent.activeSessionId)) {
            tmux.paneProcessIdentity = originalProbe;
            tmuxCmd(['respawn-pane', '-k', '-t', String(paneId), 'sleep 3600']);
        }
        return originalProbe(socket, paneId);
    };
    const result = await post(`/api/sessions/${encodeURIComponent(id)}/restart`);
    assert.equal(result.status, 500, JSON.stringify(result.body));
    assert.equal(result.body.stopped, true);
    assert.match(text(result.body.error), /client pane changed/);
    assert.equal(tmux.getSpawn(id), null, 'unproved replacement receives no placement authority');
    assert.equal(await tmux.paneExists(String(spawn.socket), String(spawn.paneId)), true, 'leave client for inspection');
    assert.equal(primeRow(agent.activeSessionId), null);
});
test('Prime close follows a daemon-side /new that happened while pi-dish was down', { skip: !tmuxOk }, async (t) => {
    const { id, spawn, agent, row } = await primeLaunchFixture(t);
    const switchedId = switchPrimeSession(row);
    const killsBefore = primeKills.length;
    const closed = await post(`/api/sessions/${encodeURIComponent(switchedId)}/close`);
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    assert.deepEqual(primeKills.slice(killsBefore), [agent.activeSessionId], 'the surviving worker is still the owned one');
    assert.equal(primeRow(agent.activeSessionId), null);
    assert.equal(tmux.getSpawn(switchedId), null);
    assert.equal(tmux.getSpawn(id), null, 'the stale route key was re-keyed, not left behind');
    assert.equal(await tmux.paneExists(String(spawn.socket), String(spawn.paneId)), false);
});
test('Prime restart follows a moved route and resumes its current transcript', { skip: !tmuxOk }, async (t) => {
    const { id, spawn, agent, row } = await primeLaunchFixture(t);
    const switchedId = switchPrimeSession(row);
    const transcript = fs.readFileSync(String(row.sessionFile), 'utf8');
    const killsBefore = primeKills.length;
    const restart = await post(`/api/sessions/${encodeURIComponent(switchedId)}/restart`);
    assert.equal(restart.status, 200, JSON.stringify(restart.body));
    assert.equal(restart.body.id, switchedId, 'the replacement keeps the moved route');
    assert.deepEqual(primeKills.slice(killsBefore), [agent.activeSessionId]);
    const replacement = primeAgent((0, test_types_js_1.present)(tmux.getSpawn(switchedId)));
    assert.equal(replacement.sessionFile, row.sessionFile, 'restart resumes the current transcript');
    assert.notEqual(replacement.activeSessionId, agent.activeSessionId);
    assert.equal(tmux.getSpawn(id), null, 'the stale route key was re-keyed, not duplicated');
    assert.equal(fs.readFileSync(String(row.sessionFile), 'utf8'), transcript);
});
test('Prime close rejects drifted ownership and ambiguous roster identities', { skip: !tmuxOk }, async (t) => {
    const { id, spawn, agent, row } = await primeLaunchFixture(t);
    const killsBefore = primeKills.length;
    const refused = async (pattern) => {
        const result = await post(`/api/sessions/${encodeURIComponent(id)}/close`);
        assert.equal(result.status, 409, JSON.stringify(result.body));
        assert.match(text(result.body.error), pattern);
        assert.equal(primeKills.length, killsBefore, 'no daemon kill was sent');
        assert.ok(primeRow(agent.activeSessionId), 'the agent keeps running');
        assert.equal(await tmux.paneExists(String(spawn.socket), String(spawn.paneId)), true);
        assert.notEqual(sessionRecovery.getControl('prime', text(row.sessionId)).closed, true, 'refused close rolls back recovery intent');
    };
    const transforms = [
        [entry => ({ ...entry, workerInstanceId: 'different-worker' }), /no longer matches this live agent/i],
        [entry => ({ ...entry, activeSessionId: 'different-root' }), /no longer matches this live agent/i],
        [entry => ({ ...entry, parentActiveSessionId: 'parent-root' }), /no longer matches this live agent/i],
    ];
    for (const [transform, pattern] of transforms) {
        primeRosterTransform = rows => rows.map(transform);
        await refused(pattern);
    }
    primeRosterTransform = rows => [...rows, ...rows];
    await refused(/roster does not match/i);
    primeRosterTransform = rows => rows;
    primeAfterList = () => recordPrimeSpawn(id, spawn, { ...agent, workerInstanceId: 'changed-during-roster' });
    await refused(/no longer matches this live agent/i);
    primeAfterList = () => { };
    recordPrimeSpawn(id, spawn, agent);
    recordPrimeSpawn(id, spawn, { ...agent, daemonSocket: path.join(tmpHome, 'other-daemon.sock') });
    await refused(/daemon socket changed/i);
});
test('Prime close remains single-flight after its client exits and leaves another root alive', { skip: !tmuxOk }, async (t) => {
    const selected = await primeLaunchFixture(t);
    const other = await primeLaunchFixture(t);
    await tmux.killPane(String(selected.spawn.socket), String(selected.spawn.paneId));
    const killsBefore = primeKills.length;
    const results = await Promise.all([
        post(`/api/sessions/${encodeURIComponent(selected.id)}/close`),
        post(`/api/sessions/${encodeURIComponent(selected.id)}/close`),
    ]);
    for (const result of results)
        assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.deepEqual(primeKills.slice(killsBefore), [selected.agent.activeSessionId]);
    assert.equal(primeRow(selected.agent.activeSessionId), null);
    assert.ok(primeRow(other.agent.activeSessionId), 'the other root remains alive');
    assert.equal(await tmux.paneExists(String(other.spawn.socket), String(other.spawn.paneId)), true);
    assert.equal(tmux.getSpawn(selected.id), null);
});
for (const mode of ['lost-response', 'hang', 'replaced-pane']) {
    test(`Prime ${mode} after stop preserves closed intent and never escalates or kills a replacement pane`, { skip: !tmuxOk }, async (t) => {
        const { id, spawn, agent, row } = await primeLaunchFixture(t);
        const previousTimeout = process.env.PI_DISH_CLOSE_TIMEOUT_MS;
        process.env.PI_DISH_CLOSE_TIMEOUT_MS = '300';
        t.after(() => {
            if (previousTimeout === undefined)
                delete process.env.PI_DISH_CLOSE_TIMEOUT_MS;
            else
                process.env.PI_DISH_CLOSE_TIMEOUT_MS = previousTimeout;
        });
        if (mode === 'replaced-pane') {
            primeAfterKill = () => { tmuxCmd(['respawn-pane', '-k', '-t', String(spawn.paneId), 'sleep 3600']); };
        }
        else
            primeStopMode = mode;
        const killsBefore = primeKills.length;
        const result = await post(`/api/sessions/${encodeURIComponent(id)}/close`);
        assert.equal(result.status, 500, JSON.stringify(result.body));
        assert.match(text(result.body.error), mode === 'lost-response' ? /connection closed/i
            : mode === 'hang' ? /did not leave the daemon roster/i : /been replaced/i);
        assert.equal(primeKills.length, killsBefore + 1, 'no retry of an indeterminate stop');
        assert.equal(primeAgent((0, test_types_js_1.present)(tmux.getSpawn(id))).activeSessionId, agent.activeSessionId, 'no new launch');
        assert.equal(await tmux.paneExists(String(spawn.socket), String(spawn.paneId)), true);
        if (mode === 'hang')
            assert.ok(primeRow(agent.activeSessionId), 'no signal escalation');
        assert.equal(sessionRecovery.getControl('prime', text(row.sessionId)).closed, true);
    });
}
test('Prime new-session identification refuses an ambiguous daemon roster', { skip: !tmuxOk }, async () => {
    const panesBefore = tmuxCmd(['list-panes', '-s', '-t', 'work', '-F', '#{pane_id}']).trim().split('\n').filter(Boolean);
    // A second root appears with the launch cwd while this launch is registering:
    // pi-dish cannot tell which one it owns, so it must refuse ownership.
    primeAfterRegister = () => {
        primeRows.push({
            activeSessionId: 'ambient-root', workerInstanceId: 'ambient-worker', sessionId: 'ambient-session',
            sessionFile: path.join(tmpHome, '.prime', 'agent', 'sessions', 'ambient-session.jsonl'),
            cwd: tmpHome, runtimeKind: 'top-level', lifecycle: 'live',
            sessionActions: { steering: [], followUps: [] },
        });
    };
    try {
        const result = await post('/api/sessions/new', {
            harness: 'prime', target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
        });
        assert.equal(result.status, 409, JSON.stringify(result.body));
        assert.match(text(result.body.error), /daemon roots for one launch; refusing to select one/i);
        const panesAfter = tmuxCmd(['list-panes', '-s', '-t', 'work', '-F', '#{pane_id}']).trim().split('\n').filter(Boolean);
        assert.deepEqual(panesAfter.sort(), panesBefore.sort(), 'an unidentifiable launch leaves no pane');
    }
    finally {
        primeAfterRegister = () => { };
        primeRows = [];
    }
});
test('async tmux spawn returns a provisional operation before bridge registration', { skip: !tmuxOk }, async () => {
    process.env.PI_DISH_PI_COMMAND = `env PI_FIXTURE_REGISTER_DELAY_MS=700 ${process.execPath} ${FIXTURE}`;
    try {
        const accepted = await post('/api/sessions/new', {
            async: true,
            target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
        });
        assert.equal(accepted.status, 202, JSON.stringify(accepted.body));
        assert.ok(accepted.body.spawnId, 'a provisional spawn id is returned');
        assert.equal(accepted.body.id, undefined, 'the response does not wait for a session id');
        const initial = await get(`/api/session-spawns/${accepted.body.spawnId}`);
        assert.equal(initial.status, 202, JSON.stringify(initial.body));
        assert.equal(initial.body.status, 'starting');
        let result = initial;
        for (let i = 0; i < 20 && result.body.status === 'starting'; i++) {
            await new Promise((r) => setTimeout(r, 100));
            result = await get(`/api/session-spawns/${accepted.body.spawnId}`);
        }
        assert.equal(result.status, 200, JSON.stringify(result.body));
        assert.equal(result.body.status, 'ready');
        assert.ok(result.body.sessionId, 'registration resolves the real session id');
        assert.ok(tmux.getSpawn(text(result.body.sessionId)), 'the durable tmux placement was persisted');
    }
    finally {
        process.env.PI_DISH_PI_COMMAND = `${process.execPath} ${FIXTURE}`;
    }
});
test('async OMP spawn reports validation failure through its operation without launching', { skip: !tmuxOk }, async () => {
    const options = {
        harness: 'omp', model: 'missing/not-available',
        cwd: fs.mkdtempSync(path.join(tmpHome, 'pilot-validation-')),
        target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
    };
    const panesBefore = tmuxCmd(['list-panes', '-a', '-F', '#{pane_id}']);
    const accepted = await post('/api/sessions/new', { ...options, async: true });
    assert.equal(accepted.status, 202, JSON.stringify(accepted.body));
    let result = await get(`/api/session-spawns/${accepted.body.spawnId}`);
    // The real CLI subprocess completes independently of the parent's clock.
    // Poll its HTTP operation rather than assuming how long discovery takes.
    for (let i = 0; i < 50 && result.body.status === 'starting'; i++) {
        await new Promise(resolve => setTimeout(resolve, 100));
        result = await get(`/api/session-spawns/${accepted.body.spawnId}`);
    }
    assert.equal(result.body.status, 'error', JSON.stringify(result.body));
    assert.match(text(result.body.error), /not available from Oh My Pi/);
    assert.equal(result.body.sessionId, undefined);
    assert.equal(tmuxCmd(['list-panes', '-a', '-F', '#{pane_id}']), panesBefore, 'invalid selection never creates a pane');
    const synchronous = await post('/api/sessions/new', options);
    assert.equal(synchronous.status, 400, JSON.stringify(synchronous.body));
    assert.match(text(synchronous.body.error), /not available from Oh My Pi/);
});
test('/reload falls back to send-keys into the owning tmux pane when the bridge cannot run it', { skip: !tmuxOk }, async () => {
    const { status, body } = await post('/api/sessions/new', {
        target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
    });
    assert.equal(status, 200, JSON.stringify(body));
    const id = body.id;
    let sess = null;
    for (let i = 0; i < 10 && !sess; i++) {
        const list = await get('/api/sessions?active=1');
        sess = (0, test_types_js_1.records)(list.body.active).find((s) => s.id === id) || null;
        if (!sess)
            await new Promise((r) => setTimeout(r, 200));
    }
    assert.ok(sess, 'spawned session is active');
    // fake-pi answers run_command like an old bridge (unknown command), so the
    // server must locate the pane from the recorded spawn placement and type
    // /reload into the TUI instead of surfacing the bridge error.
    const rel = await post(`/api/sessions/${id}/command`, { message: '/reload' });
    assert.equal(rel.status, 200, JSON.stringify(rel.body));
    assert.match(text(rel.body.info), /tmux pane/i);
    // fake-pi logs its stdin (what tmux send-keys typed) next to its JSONL.
    const reg = JSON.parse(fs.readFileSync(path.join(tmpHome, '.pi', 'dish', 'sessions', `${id}.json`), 'utf8'));
    let keys = '';
    for (let i = 0; i < 20; i++) {
        try {
            keys = fs.readFileSync(`${reg.sessionFile}.keys`, 'utf8');
        }
        catch { }
        if (/\/reload/.test(keys))
            break;
        await new Promise((r) => setTimeout(r, 200));
    }
    assert.match(keys, /\/reload/, `send-keys /reload reached the pane (got: ${JSON.stringify(keys)})`);
});
test('/reload is discovered and sent into a reachable OMP tmux pane', { skip: !tmuxOk }, async () => {
    const created = await post('/api/sessions/new', {
        harness: 'omp',
        target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const spawn = tmux.getSpawn(text(created.body.id));
    assert.ok(spawn, 'pi-dish owns the OMP pane');
    const registry = fs.readdirSync(path.join(tmpHome, '.pi', 'dish', 'sessions'))
        .map(name => JSON.parse(fs.readFileSync(path.join(tmpHome, '.pi', 'dish', 'sessions', name), 'utf8')))
        .find(entry => entry.harnessId === 'omp' && entry.spawnToken === spawn.spawnToken);
    assert.ok(registry, 'matching OMP registry claim exists');
    fs.rmSync(`${registry.sessionFile}.keys`, { force: true });
    const commandsResponse = await fetch(`${base}/api/commands?sessionId=${encodeURIComponent(text(created.body.id))}`);
    assert.equal(commandsResponse.status, 200);
    const commands = (0, test_types_js_1.records)(await commandsResponse.json());
    assert.ok(commands.some(command => command.name === 'reload'), 'pane-backed reload is included in OMP command discovery');
    const result = await post(`/api/sessions/${encodeURIComponent(text(created.body.id))}/command`, { message: '/reload' });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.match(text(result.body.info), /tmux pane/i);
    let keys = '';
    for (let i = 0; i < 20; i++) {
        try {
            keys = fs.readFileSync(`${registry.sessionFile}.keys`, 'utf8');
        }
        catch { }
        if (/\/dish-reload/.test(keys))
            break;
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.match(keys, /\/dish-reload/, `send-keys /dish-reload reached the OMP pane (got: ${JSON.stringify(keys)})`);
    assert.equal(await tmux.paneExists(spawn.socket, spawn.paneId), true, 'the OMP pane remains live');
});
test('/reload reaches Prime through the daemon reload command, never pane keystrokes', { skip: !tmuxOk }, async () => {
    const created = await post('/api/sessions/new', {
        harness: 'prime',
        target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const spawn = (0, test_types_js_1.record)((0, test_types_js_1.present)(tmux.getSpawn(text(created.body.id))));
    const agent = primeAgent(spawn);
    fs.rmSync(`${agent.sessionFile}.keys`, { force: true });
    try {
        const result = await post(`/api/sessions/${encodeURIComponent(text(created.body.id))}/command`, { message: '/reload' });
        assert.equal(result.status, 200, JSON.stringify(result.body));
        assert.ok(primeSessionCommands.some(command => command.type === 'reload' && command.activeSessionId === agent.activeSessionId));
        await (0, promises_1.setTimeout)(100);
        assert.equal(fs.existsSync(`${agent.sessionFile}.keys`), false, 'no /reload keystrokes reached the Prime TUI');
        assert.equal(await tmux.paneExists(String(spawn.socket), String(spawn.paneId)), true, 'the Prime pane remains untouched');
    }
    finally {
        primeRows = [];
        if (await tmux.paneExists(String(spawn.socket), String(spawn.paneId))) {
            await tmux.killPane(String(spawn.socket), String(spawn.paneId));
        }
    }
});
test('POST /api/sessions/new rejects a socket outside the tmux tmpdir', { skip: !tmuxOk }, async () => {
    const { status, body } = await post('/api/sessions/new', {
        target: { type: 'tmux', socket: '/tmp/not-a-real-tmux.sock', tmuxSession: 'work' },
    });
    assert.equal(status, 400);
    assert.match(text(body.error), /invalid tmux socket/i);
});
test('invalid bridge socket configuration fails before tmux spawn or headless fallback', { skip: !tmuxOk }, async () => {
    const workWindows = () => tmuxCmd(['list-windows', '-t', 'work']).split('\n').filter(Boolean).length;
    const spawnExplicit = () => post('/api/sessions/new', {
        target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
    });
    const savedHome = process.env.HOME;
    const savedSocketDir = process.env.PI_DISH_SOCKET_DIR;
    const unsafeDir = path.join(tmpHome, 'shared-sockets');
    fs.mkdirSync(unsafeDir, { recursive: true, mode: 0o755 });
    fs.chmodSync(unsafeDir, 0o755);
    try {
        const cases = [
            {
                configure() { process.env.PI_DISH_SOCKET_DIR = 'relative/sockets'; },
                pattern: /PI_DISH_SOCKET_DIR must be an absolute path/,
            },
            {
                configure() { process.env.PI_DISH_SOCKET_DIR = path.join(os.tmpdir(), 'x'.repeat(120)); },
                pattern: /Unix socket path is \d+ bytes \(maximum 103\)/,
            },
            {
                configure() { process.env.PI_DISH_SOCKET_DIR = unsafeDir; },
                pattern: /mode 0755, expected 0700/,
            },
            {
                configure() {
                    delete process.env.PI_DISH_SOCKET_DIR;
                    process.env.HOME = path.join(os.tmpdir(), `long-home-${'x'.repeat(120)}`);
                },
                pattern: /Set PI_DISH_SOCKET_DIR to a short absolute directory/,
            },
        ];
        for (const { configure, pattern } of cases) {
            process.env.HOME = savedHome;
            configure();
            const before = workWindows();
            const startedAt = Date.now();
            const result = await spawnExplicit();
            assert.equal(result.status, 500, JSON.stringify(result.body));
            assert.match(text(result.body.error), pattern);
            assert.equal(workWindows(), before, 'preflight creates no tmux window');
            assert.ok(Date.now() - startedAt < 1000, 'preflight fails without registration timeout');
        }
        assert.equal(fs.statSync(unsafeDir).mode & 0o777, 0o755, 'existing shared override permissions were not mutated');
        // Older pi-dish releases created their own default socket directory with
        // the process umask (normally 0755). Preflight migrates that owned default
        // before spawning; strict no-mutation behavior applies only to overrides.
        process.env.HOME = savedHome;
        delete process.env.PI_DISH_SOCKET_DIR;
        const defaultSocketDir = path.join(String(savedHome), '.pi', 'dish', 'sockets');
        fs.mkdirSync(defaultSocketDir, { recursive: true });
        fs.chmodSync(defaultSocketDir, 0o755);
        const migrated = await spawnExplicit();
        assert.equal(migrated.status, 200, JSON.stringify(migrated.body));
        assert.equal(fs.statSync(defaultSocketDir).mode & 0o777, 0o700, 'owned default socket directory was migrated to 0700');
        // Target-less hidden dispatch must surface the same configuration error,
        // not silently launch an RPC child.
        process.env.HOME = savedHome;
        process.env.PI_DISH_SOCKET_DIR = 'relative/sockets';
        const hidden = await post('/api/sessions/new', {});
        assert.equal(hidden.status, 500, JSON.stringify(hidden.body));
        assert.match(text(hidden.body.error), /PI_DISH_SOCKET_DIR must be an absolute path/);
        // An old tmux server can retain environment values from before pi-dish
        // started. Pinning an empty value makes the validated default path match
        // the child bridge's effective path instead of inheriting a stale override.
        delete process.env.PI_DISH_SOCKET_DIR;
        tmuxCmd(['set-environment', '-g', 'PI_DISH_SOCKET_DIR', 'stale/relative/sockets']);
        const pinned = await spawnExplicit();
        assert.equal(pinned.status, 200, JSON.stringify(pinned.body));
        const entry = JSON.parse(fs.readFileSync(path.join(tmpHome, '.pi', 'dish', 'sessions', `${pinned.body.id}.json`), 'utf8'));
        const childEnv = fs.readFileSync(`/proc/${entry.pid}/environ`).toString().split('\0');
        assert.ok(childEnv.includes('PI_DISH_SOCKET_DIR='), 'child received the validated empty override');
    }
    finally {
        try {
            tmuxCmd(['set-environment', '-gu', 'PI_DISH_SOCKET_DIR']);
        }
        catch { }
        process.env.HOME = savedHome;
        if (savedSocketDir === undefined)
            delete process.env.PI_DISH_SOCKET_DIR;
        else
            process.env.PI_DISH_SOCKET_DIR = savedSocketDir;
    }
});
test('tmux child HOME is pinned to os.homedir when the server HOME is unset', { skip: !tmuxOk }, async () => {
    const savedHome = process.env.HOME;
    const savedSocketDir = process.env.PI_DISH_SOCKET_DIR;
    const savedCommand = process.env.PI_DISH_PI_COMMAND;
    const savedTimeout = process.env.PI_DISH_SPAWN_TIMEOUT_MS;
    const privateSocketDir = path.join(tmpHome, 'home-pin-sockets');
    fs.mkdirSync(privateSocketDir, { recursive: true, mode: 0o700 });
    fs.chmodSync(privateSocketDir, 0o700);
    const panes = () => new Set(tmuxCmd(['list-panes', '-s', '-t', 'work', '-F', '#{pane_id}'])
        .split('\n').filter(Boolean));
    const before = panes();
    let paneId = null;
    try {
        delete process.env.HOME;
        const expectedHome = os.homedir();
        process.env.PI_DISH_SOCKET_DIR = privateSocketDir;
        process.env.PI_DISH_SPAWN_TIMEOUT_MS = '400';
        process.env.PI_DISH_PI_COMMAND = `env PI_FIXTURE_NOREGISTER=1 ${process.execPath} ${FIXTURE}`;
        tmuxCmd(['set-environment', '-g', 'HOME', '/tmp/stale-tmux-home']);
        const result = await post('/api/sessions/new', {
            target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
        });
        assert.equal(result.status, 500, JSON.stringify(result.body));
        const added = [...panes()].filter((id) => !before.has(id));
        assert.equal(added.length, 1, 'explicit timeout left one inspectable pane');
        [paneId] = added;
        const pid = Number(tmuxCmd(['display-message', '-p', '-t', paneId, '#{pane_pid}']).trim());
        const childEnv = fs.readFileSync(`/proc/${pid}/environ`).toString().split('\0');
        assert.ok(childEnv.includes(`HOME=${expectedHome}`), `child HOME is pinned to os.homedir (${expectedHome}), not stale tmux HOME`);
    }
    finally {
        if (paneId)
            await tmux.killPane(TMUX_SOCKET, paneId).catch(() => { });
        try {
            tmuxCmd(['set-environment', '-gu', 'HOME']);
        }
        catch { }
        if (savedHome === undefined)
            delete process.env.HOME;
        else
            process.env.HOME = savedHome;
        if (savedSocketDir === undefined)
            delete process.env.PI_DISH_SOCKET_DIR;
        else
            process.env.PI_DISH_SOCKET_DIR = savedSocketDir;
        if (savedCommand === undefined)
            delete process.env.PI_DISH_PI_COMMAND;
        else
            process.env.PI_DISH_PI_COMMAND = savedCommand;
        if (savedTimeout === undefined)
            delete process.env.PI_DISH_SPAWN_TIMEOUT_MS;
        else
            process.env.PI_DISH_SPAWN_TIMEOUT_MS = savedTimeout;
    }
});
test('POST /api/sessions/:id/resume with a tmux target resumes into tmux', { skip: !tmuxOk }, async () => {
    // A historical session on disk to resume.
    const id = '2026-07-09T09-00-00-resume01';
    const dir = path.join(tmpHome, '.pi', 'agent', 'sessions', 'resumeproj');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${id}.jsonl`);
    fs.writeFileSync(file, JSON.stringify({ type: 'session', cwd: tmpHome }) + '\n');
    const { status, body } = await post(`/api/sessions/${id}/resume`, {
        target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
    });
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.id, id, 'resume keeps the original session id');
    assert.ok(tmux.getSpawn(id), 'resume placement persisted');
});
test('overlapping resume requests share the first target and launch one process', { skip: !tmuxOk }, async () => {
    const id = '2026-07-09T09-00-00-resumeflight';
    const dir = path.join(tmpHome, '.pi', 'agent', 'sessions', 'resumeflight');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.jsonl`), JSON.stringify({ type: 'session', cwd: tmpHome }) + '\n');
    const hiddenSocket = path.join(tmuxTmp, 'pi-dish');
    const paneCount = (socket, target) => {
        try {
            const args = target ? ['list-panes', '-s', '-t', target, '-F', '#{pane_id}'] : ['list-panes', '-a', '-F', '#{pane_id}'];
            return (0, node_child_process_1.execFileSync)('tmux', ['-S', socket, ...args], { encoding: 'utf8' })
                .split('\n').filter(Boolean).length;
        }
        catch {
            return 0;
        }
    };
    const workBefore = paneCount(TMUX_SOCKET, 'work');
    const hiddenBefore = paneCount(hiddenSocket);
    process.env.PI_DISH_PI_COMMAND = `env PI_FIXTURE_REGISTER_DELAY_MS=500 ${process.execPath} ${FIXTURE}`;
    try {
        // The explicit target arrives first. The overlapping target-less request
        // must wait for it rather than starting a hidden-tmux writer of its own.
        const first = post(`/api/sessions/${id}/resume`, {
            target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
        });
        await new Promise((r) => setTimeout(r, 50));
        const second = post(`/api/sessions/${id}/resume`, {});
        const [a, b] = await Promise.all([first, second]);
        assert.equal(a.status, 200, JSON.stringify(a.body));
        assert.equal(b.status, 200, JSON.stringify(b.body));
        assert.equal(a.body.id, id);
        assert.equal(b.body.id, id);
        assert.equal(b.body.alreadyActive, true);
        assert.equal(b.body.sharedResume, true, 'second caller reports the shared in-flight launch');
        assert.equal(path.resolve((0, test_types_js_1.present)(tmux.getSpawn(id)).socket), path.resolve(TMUX_SOCKET), 'the first explicit target wins deterministically');
        assert.equal(paneCount(TMUX_SOCKET, 'work'), workBefore + 1, 'exactly one explicit pane launched');
        assert.equal(paneCount(hiddenSocket), hiddenBefore, 'no hidden fallback pane launched');
    }
    finally {
        process.env.PI_DISH_PI_COMMAND = `${process.execPath} ${FIXTURE}`;
    }
});
test('explicit tmux resume timeout quarantines its pane until the writer is gone', { skip: !tmuxOk }, async () => {
    const id = '2026-07-09T09-00-00-explicit-timeout';
    const dir = path.join(tmpHome, '.pi', 'agent', 'sessions', 'explicit-timeout');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.jsonl`), JSON.stringify({ type: 'session', cwd: tmpHome }) + '\n');
    const hiddenSocket = path.join(tmuxTmp, 'pi-dish');
    const paneIds = (socket, target) => {
        try {
            const args = target ? ['list-panes', '-s', '-t', target, '-F', '#{pane_id}'] : ['list-panes', '-a', '-F', '#{pane_id}'];
            return new Set((0, node_child_process_1.execFileSync)('tmux', ['-S', socket, ...args], { encoding: 'utf8' }).split('\n').filter(Boolean));
        }
        catch {
            return new Set();
        }
    };
    const workBefore = paneIds(TMUX_SOCKET, 'work');
    const hiddenBefore = paneIds(hiddenSocket);
    const rpcFixture = path.join(__dirname, 'fixtures', 'fake-rpc-pi.js');
    const rpcStarts = path.join(tmpHome, 'explicit-timeout-rpc-starts.jsonl');
    const router = `if [ "$1" = "--mode" ]; then exec ${process.execPath} ${rpcFixture} "$@"; else exec ${process.execPath} ${FIXTURE} "$@"; fi`;
    const savedHeadless = process.env.PI_DISH_HEADLESS;
    process.env.PI_DISH_SPAWN_TIMEOUT_MS = '450';
    process.env.PI_DISH_PI_COMMAND = `env PI_FIXTURE_NOREGISTER=1 PI_FIXTURE_START_LOG=${rpcStarts} sh -c '${router}' --`;
    let paneId = null;
    let paneState = null;
    try {
        const first = await post(`/api/sessions/${id}/resume`, {
            target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
        });
        assert.equal(first.status, 500, JSON.stringify(first.body));
        assert.match(text(first.body.error), /window was left open for inspection/i);
        const added = [...paneIds(TMUX_SOCKET, 'work')].filter((candidate) => !workBefore.has(candidate));
        assert.equal(added.length, 1, 'the timed-out explicit resume left exactly one pane');
        [paneId] = added;
        paneState = await tmux.paneProcessState(TMUX_SOCKET, (0, test_types_js_1.present)(paneId));
        assert.equal(paneState.paneExists, true);
        const blocked = await post(`/api/sessions/${id}/resume`, {});
        assert.equal(blocked.status, 409, JSON.stringify(blocked.body));
        assert.match(text(blocked.body.error), /previous explicit tmux resume timed out/i);
        assert.equal(paneIds(TMUX_SOCKET, 'work').size, workBefore.size + 1, 'retry starts no second explicit pane');
        assert.equal(paneIds(hiddenSocket).size, hiddenBefore.size, 'retry starts no hidden pane');
        assert.equal(fs.existsSync(rpcStarts), false, 'retry starts no RPC writer');
        await tmux.killPane(TMUX_SOCKET, (0, test_types_js_1.present)(paneId));
        for (let i = 0; i < 30; i++) {
            const state = await tmux.paneProcessState(TMUX_SOCKET, (0, test_types_js_1.present)(paneId), {
                knownProcesses: (0, test_types_js_1.present)(paneState).knownProcesses,
            });
            if (!state.paneExists && !state.knownProcesses.length)
                break;
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        assert.equal(await tmux.paneExists(TMUX_SOCKET, paneId), false, 'inspectable pane is now gone');
        paneId = null;
        process.env.PI_DISH_HEADLESS = 'rpc';
        const resumed = await post(`/api/sessions/${id}/resume`, {});
        assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
        assert.equal(resumed.body.id, id, 'retry can launch after exact pane processes are gone');
        const starts = fs.readFileSync(rpcStarts, 'utf8').trim().split('\n').filter(Boolean);
        assert.equal(starts.length, 1, 'exactly one replacement writer launched after quarantine cleared');
        const closed = await post(`/api/sessions/${id}/close`, {});
        assert.equal(closed.status, 200, JSON.stringify(closed.body));
    }
    finally {
        if (paneId)
            await tmux.killPane(TMUX_SOCKET, paneId).catch(() => { });
        delete process.env.PI_DISH_SPAWN_TIMEOUT_MS;
        process.env.PI_DISH_PI_COMMAND = `${process.execPath} ${FIXTURE}`;
        if (savedHeadless === undefined)
            delete process.env.PI_DISH_HEADLESS;
        else
            process.env.PI_DISH_HEADLESS = savedHeadless;
    }
});
test('a registration visible at the deadline is accepted by the final scan', { skip: !tmuxOk }, async (t) => {
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    const existing = new Set(fs.readdirSync(registryDir));
    const readFile = fs.readFileSync, now = Date.now();
    let reachedDeadline = false;
    t.mock.timers.enable({ apis: ['Date'], now });
    t.mock.method(fs, 'readFileSync', (file, ...args) => {
        const value = Reflect.apply(readFile, fs, [file, ...args]);
        if (!reachedDeadline && typeof file === 'string' && path.dirname(file) === registryDir
            && !existing.has(path.basename(file)) && (0, test_types_js_1.record)(JSON.parse(String(value))).spawnToken) {
            // Simulate a claim becoming readable during the last wait, without
            // guessing the CLI's startup time or depending on the poll interval.
            reachedDeadline = true;
            t.mock.timers.setTime(now + 901);
            throw new Error('Registration is not readable until the final scan');
        }
        return value;
    });
    process.env.PI_DISH_SPAWN_TIMEOUT_MS = '900';
    try {
        const { status, body } = await post('/api/sessions/new', {
            target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
        });
        assert.equal(reachedDeadline, true);
        assert.equal(status, 200, JSON.stringify(body));
        assert.ok(tmux.getSpawn(text(body.id)), 'deadline registration retains its real tmux ownership');
    }
    finally {
        delete process.env.PI_DISH_SPAWN_TIMEOUT_MS;
    }
});
// --- Durable headless sessions: no target → hidden tmux session -------------
test('POST /api/sessions/new with no target spawns into an independent hidden tmux session', { skip: !tmuxOk }, async () => {
    const { status, body } = await post('/api/sessions/new', { model: 'anthropic/claude-opus-4' });
    assert.equal(status, 200, JSON.stringify(body));
    const spawn = (0, test_types_js_1.present)(tmux.getSpawn(text(body.id)), 'placement persisted like any tmux spawn');
    assert.equal(path.basename(spawn.socket), 'pi-dish', 'lands on the dedicated pi-dish socket');
    const loc = (0, test_types_js_1.present)(await tmux.paneLocation(spawn.socket, spawn.paneId));
    assert.ok(loc.tmuxSession, 'pane lives in a named independent session');
    assert.notEqual(loc.tmuxSession, 'headless', 'not stuck in a generic monolithic session');
    // The property the feature exists for: pi is not a child of this server
    // process, so a server restart can't take it down. (An RPC child's ppid
    // would be ours; a tmux pane's is the tmux server's.)
    const entry = JSON.parse(fs.readFileSync(path.join(tmpHome, '.pi', 'dish', 'sessions', `${body.id}.json`), 'utf8'));
    const stat = fs.readFileSync(`/proc/${entry.pid}/stat`, 'utf8');
    const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
    assert.notEqual(ppid, process.pid, 'spawned pi is not a child of the pi-dish server');
});
/** Every process's argv is world-readable on Linux; returns the argv of `rootPid` and all its descendants. */
function processTreeArgv(rootPid) {
    const children = new Map();
    for (const name of fs.readdirSync('/proc')) {
        if (!/^\d+$/.test(name))
            continue;
        try {
            const stat = fs.readFileSync(`/proc/${name}/stat`, 'utf8');
            const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
            children.set(ppid, [...(children.get(ppid) ?? []), Number(name)]);
        }
        catch { }
    }
    const argv = [];
    const queue = [rootPid];
    while (queue.length) {
        const pid = queue.shift();
        try {
            argv.push(fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' '));
        }
        catch { }
        queue.push(...(children.get(pid) ?? []));
    }
    return argv;
}
function assertNoSecretInArgv(socket, paneId, secret) {
    const tmuxOut = (...args) => (0, node_child_process_1.execFileSync)('tmux', ['-S', socket, ...args], { encoding: 'utf8' }).trim();
    assert.ok(!tmuxOut('display-message', '-p', '-t', paneId, '#{pane_start_command}').includes(secret), 'pane start command');
    const session = tmuxOut('display-message', '-p', '-t', paneId, '#{session_name}');
    assert.ok(!tmuxOut('show-environment', '-t', `=${session}`).includes(secret), 'the tmux session environment never holds it');
    if (process.platform !== 'linux')
        return;
    const server = fs.readFileSync(`/proc/${tmuxOut('display-message', '-p', '#{pid}')}/cmdline`, 'utf8').replace(/\0/g, ' ');
    assert.ok(!server.includes(secret) && !server.includes('PI_DISH_SPAWN_TOKEN='), `tmux server argv: ${server}`);
    const panes = processTreeArgv(Number(tmuxOut('display-message', '-p', '-t', paneId, '#{pane_pid}')));
    assert.ok(panes.length, 'the pane process is running');
    for (const argv of panes)
        assert.ok(!argv.includes(secret), `pane process argv: ${argv}`);
}
const paneEnvDir = path.join(tmpHome, '.pi', 'dish', 'pane-env');
const paneEnvFiles = () => fs.existsSync(paneEnvDir) ? fs.readdirSync(paneEnvDir).sort() : [];
// Writes the named variables' values (null when unset) to the output file, then stays up.
const ENV_PROBE = 'const [out, ...names] = process.argv.slice(1); require("fs").writeFileSync(out, JSON.stringify(names.map(name => process.env[name] ?? null))); setInterval(() => {}, 1000)';
const QUOTED_VALUE = 'it\'s "$HOME" `id` \\ ;\nnext';
// The pane is a separate process: poll for the file it writes.
async function readProbe(file) {
    for (let i = 0; i < 100 && !fs.existsSync(file); i++)
        await (0, promises_1.setTimeout)(50);
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}
test('pane environment reaches the pane but never tmux argv, the session environment or a sibling pane', { skip: !tmuxOk }, async (t) => {
    const socket = path.join(tmuxTmp, 'secret-env');
    t.after(() => { try {
        (0, node_child_process_1.execFileSync)('tmux', ['-S', socket, 'kill-server'], { stdio: 'ignore' });
    }
    catch { } });
    const filesBefore = paneEnvFiles();
    // A new session on a socket with no server: this tmux client starts the server, which keeps its argv.
    const token = crypto.randomBytes(16).toString('hex');
    const first = path.join(tmpHome, 'secret-env-first.json');
    const { paneId } = await tmux.spawnInTmux({
        socket, newTmuxSessionName: 'secret', cwd: tmpHome,
        command: [process.execPath, '-e', ENV_PROBE, first, 'PI_DISH_SPAWN_TOKEN', 'PI_DISH_QUOTED'],
        env: { PI_DISH_SPAWN_TOKEN: token, PI_DISH_QUOTED: QUOTED_VALUE },
    });
    assert.deepEqual(await readProbe(first), [token, QUOTED_VALUE], 'the pane gets the values exactly');
    assertNoSecretInArgv(socket, paneId, token);
    const sibling = path.join(tmpHome, 'secret-env-sibling.json');
    const { paneId: siblingPane } = await tmux.spawnInTmux({
        socket, tmuxSession: 'secret', cwd: tmpHome, command: [process.execPath, '-e', ENV_PROBE, sibling, 'PI_DISH_SPAWN_TOKEN'],
    });
    assert.deepEqual(await readProbe(sibling), [null], 'a later pane in the same session does not inherit it');
    await tmux.killPane(socket, siblingPane);
    // Aborts before dispatch leave no env file behind.
    await assert.rejects(tmux.spawnInTmux({
        socket, tmuxSession: 'secret', cwd: tmpHome, command: ['true'], env: { PI_DISH_SPAWN_TOKEN: token },
        expectedServer: { pid: 1, startTime: '0' },
    }), tmux.TmuxServerLostError);
    const original = await tmux.paneProcessIdentity(socket, paneId);
    await assert.rejects(tmux.respawnPane({
        socket, paneId, cwd: tmpHome, command: ['true'], env: { PI_DISH_SPAWN_TOKEN: token },
        expectedProcess: original,
        beforeAction: () => () => { throw new Error('ownership moved'); },
    }), /ownership moved/);
    assert.deepEqual(await tmux.paneProcessIdentity(socket, paneId), original, 'a failed final check respawns nothing');
    assert.deepEqual(paneEnvFiles(), filesBefore, 'aborted launches remove their env file');
    const restartToken = crypto.randomBytes(16).toString('hex');
    const restarted = path.join(tmpHome, 'secret-env-restarted.json');
    await tmux.respawnPane({
        socket, paneId, cwd: tmpHome,
        command: [process.execPath, '-e', ENV_PROBE, restarted, 'PI_DISH_SPAWN_TOKEN', 'PI_DISH_QUOTED'],
        env: { PI_DISH_SPAWN_TOKEN: restartToken, PI_DISH_QUOTED: QUOTED_VALUE },
        expectedProcess: original,
    });
    assert.deepEqual(await readProbe(restarted), [restartToken, QUOTED_VALUE]);
    assertNoSecretInArgv(socket, paneId, restartToken);
    assert.deepEqual(paneEnvFiles(), filesBefore, 'each pane removes its one-shot env file');
});
test('a sourced or inherited value cannot redirect or skip the env file cleanup', { skip: !tmuxOk }, async (t) => {
    const socket = path.join(tmuxTmp, 'hostile-env');
    t.after(() => { try {
        (0, node_child_process_1.execFileSync)('tmux', ['-S', socket, 'kill-server'], { stdio: 'ignore' });
    }
    catch { } });
    const filesBefore = paneEnvFiles();
    const victim = path.join(tmpHome, 'hostile-victim');
    fs.writeFileSync(victim, 'keep');
    const marker = path.join(tmpHome, 'hostile-rm-ran');
    const fakeBin = fs.mkdtempSync(path.join(tmpHome, 'hostile-bin-'));
    fs.writeFileSync(path.join(fakeBin, 'rm'), `#!/bin/sh\necho ran > ${JSON.stringify(marker)}\n`, { mode: 0o755 });
    const hostilePath = `${fakeBin}:${process.env.PATH}`;
    const out = path.join(tmpHome, 'hostile-probe.json');
    const { paneId } = await tmux.spawnInTmux({
        socket, newTmuxSessionName: 'hostile', cwd: tmpHome,
        command: [process.execPath, '-e', ENV_PROBE, out, 'f', 'PATH'],
        env: { f: victim, PATH: hostilePath },
    });
    assert.deepEqual(await readProbe(out), [victim, hostilePath], 'the values still reach the command');
    // The pane's inherited PATH is hostile too: the cleanup does not look rm up.
    (0, node_child_process_1.execFileSync)('tmux', ['-S', socket, 'set-environment', '-t', '=hostile', 'PATH', hostilePath]);
    const again = path.join(tmpHome, 'hostile-probe-again.json');
    await tmux.respawnPane({
        socket, paneId, cwd: tmpHome,
        command: [process.execPath, '-e', ENV_PROBE, again, 'f'],
        env: { f: victim },
        expectedProcess: await tmux.paneProcessIdentity(socket, paneId),
    });
    assert.deepEqual(await readProbe(again), [victim]);
    assert.equal(fs.readFileSync(victim, 'utf8'), 'keep', 'a sourced f never names the file removed');
    assert.ok(!fs.existsSync(marker), 'a sourced or inherited PATH never chooses the rm');
    assert.deepEqual(paneEnvFiles(), filesBefore, 'the env file itself was removed');
    // Names the shell treats specially (positional, read-only, startup) and NUL bytes are refused before any write.
    for (const env of [{ 1: 'x' }, { UID: '0' }, { IFS: ':' }, { _: 'x' }, { SHELLOPTS: 'xtrace' }, { BASH_ENV: victim }, { SECRET: 'top\0secret' }]) {
        await assert.rejects(tmux.spawnInTmux({ socket, tmuxSession: 'hostile', cwd: tmpHome, command: ['true'], env }), (error) => {
            const message = (0, test_types_js_1.errorMessage)(error);
            assert.match(message, /^pane environment: /);
            assert.ok(!message.includes('secret'), 'the refusal never echoes a value');
            return true;
        });
    }
    assert.deepEqual(paneEnvFiles(), filesBefore, 'refused environments write nothing');
});
test('the bootstrap runs an absolute sh and rm even when PATH has a relative entry', { skip: !tmuxOk }, async (t) => {
    const socket = path.join(tmuxTmp, 'relative-path');
    t.after(() => { try {
        (0, node_child_process_1.execFileSync)('tmux', ['-S', socket, 'kill-server'], { stdio: 'ignore' });
    }
    catch { } });
    const filesBefore = paneEnvFiles();
    // `bin/rm` and `bin/sh` exist under both the controller's cwd and the pane's cwd; none may run.
    const controllerCwd = fs.mkdtempSync(path.join(tmpHome, 'controller-cwd-'));
    const paneCwd = fs.mkdtempSync(path.join(tmpHome, 'pane-cwd-'));
    const marker = path.join(tmpHome, 'relative-bin-ran');
    for (const dir of [controllerCwd, paneCwd]) {
        fs.mkdirSync(path.join(dir, 'bin'));
        for (const name of ['rm', 'sh']) {
            fs.writeFileSync(path.join(dir, 'bin', name), `#!/bin/sh\necho ${JSON.stringify(`${dir} ${name}`)} >> ${JSON.stringify(marker)}\n`, { mode: 0o755 });
        }
    }
    const callerCwd = process.cwd();
    const callerPath = process.env.PATH;
    const out = path.join(tmpHome, 'relative-probe.json');
    let paneId;
    process.chdir(controllerCwd);
    process.env.PATH = `bin${path.delimiter}${callerPath}`;
    try {
        ({ paneId } = await tmux.spawnInTmux({
            socket, newTmuxSessionName: 'relative', cwd: paneCwd,
            command: [process.execPath, '-e', ENV_PROBE, out, 'PI_DISH_QUOTED'],
            env: { PI_DISH_QUOTED: QUOTED_VALUE },
        }));
    }
    finally {
        process.chdir(callerCwd);
        process.env.PATH = callerPath;
    }
    assert.deepEqual(await readProbe(out), [QUOTED_VALUE]);
    assert.ok(!fs.existsSync(marker), `no relative sh or rm ran: ${fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : ''}`);
    assert.deepEqual(paneEnvFiles(), filesBefore, 'the env file was removed');
    const startCommand = (0, node_child_process_1.execFileSync)('tmux', ['-S', socket, 'display-message', '-p', '-t', paneId, '#{pane_start_command}'], { encoding: 'utf8' });
    assert.doesNotMatch(startCommand, /(^|[\s'"])bin\/(rm|sh)\b/, 'the bootstrap names sh and rm by absolute path');
});
test('a pane whose env file is gone fails visibly instead of running without its environment', { skip: !tmuxOk }, async (t) => {
    const socket = path.join(tmuxTmp, 'replayed-env');
    t.after(() => { try {
        (0, node_child_process_1.execFileSync)('tmux', ['-S', socket, 'kill-server'], { stdio: 'ignore' });
    }
    catch { } });
    const out = path.join(tmpHome, 'replayed-probe.json');
    const { paneId } = await tmux.spawnInTmux({
        socket, newTmuxSessionName: 'replayed', cwd: tmpHome,
        command: [process.execPath, '-e', ENV_PROBE, out, 'PI_DISH_QUOTED'],
        env: { PI_DISH_QUOTED: QUOTED_VALUE },
    });
    assert.deepEqual(await readProbe(out), [QUOTED_VALUE]);
    fs.rmSync(out);
    // A bare respawn replays the pane's start command, whose env file was consumed.
    (0, node_child_process_1.execFileSync)('tmux', ['-S', socket, 'set-option', '-p', '-t', paneId, 'remain-on-exit', 'on']);
    (0, node_child_process_1.execFileSync)('tmux', ['-S', socket, 'respawn-pane', '-k', '-t', paneId]);
    let state = await tmux.paneCommandState(socket, paneId);
    for (let i = 0; i < 100 && state.state === 'running'; i++) {
        await (0, promises_1.setTimeout)(50);
        state = await tmux.paneCommandState(socket, paneId);
    }
    assert.equal(state.state, 'dead');
    if (state.state !== 'dead')
        return;
    assert.notEqual(state.status, 0, 'the bootstrap exits unsuccessfully');
    // The launch error shows this output: which env file the pane could not open.
    assert.match(state.output, /pi-dish-pane-env: .*pane-env\/[0-9a-f]{32}\.sh.*No such file/);
    assert.ok(!fs.existsSync(out), 'the command never ran');
});
test('the env file sweep removes only stale regular files of its own name, and refuses a linked directory', { skip: !tmuxOk }, async (t) => {
    const socket = path.join(tmuxTmp, 'sweep-env');
    t.after(() => { try {
        (0, node_child_process_1.execFileSync)('tmux', ['-S', socket, 'kill-server'], { stdio: 'ignore' });
    }
    catch { } });
    const launch = (name) => tmux.spawnInTmux({
        socket, newTmuxSessionName: name, cwd: tmpHome, command: [process.execPath, '-e', 'setInterval(() => {}, 1000)'], env: { A: '1' },
    });
    fs.mkdirSync(paneEnvDir, { recursive: true, mode: 0o700 });
    const old = Date.now() / 1000 - 2 * 60 * 60;
    const hexName = () => `${crypto.randomBytes(16).toString('hex')}.sh`;
    const stale = path.join(paneEnvDir, hexName());
    const fresh = path.join(paneEnvDir, hexName());
    const foreign = path.join(paneEnvDir, 'notes.sh');
    const outside = path.join(tmpHome, 'sweep-outside');
    const link = path.join(paneEnvDir, hexName());
    for (const file of [stale, fresh, foreign, outside])
        fs.writeFileSync(file, 'x');
    fs.symlinkSync(outside, link);
    for (const file of [stale, foreign, outside])
        fs.utimesSync(file, old, old);
    fs.lutimesSync(link, old, old);
    t.after(() => { for (const file of [fresh, foreign, outside, link])
        fs.rmSync(file, { force: true }); });
    await launch('sweep');
    assert.ok(!fs.existsSync(stale), 'a stale env file is swept');
    assert.ok(fs.existsSync(fresh) && fs.existsSync(foreign), 'fresh and differently named files stay');
    assert.ok(fs.lstatSync(link).isSymbolicLink() && fs.existsSync(outside), 'a link and its target stay');
    // A pane-env that is a link elsewhere is refused before anything is swept or written there.
    const aside = `${paneEnvDir}.real`;
    const elsewhere = fs.mkdtempSync(path.join(tmpHome, 'sweep-elsewhere-'));
    const elsewhereFile = path.join(elsewhere, hexName());
    fs.writeFileSync(elsewhereFile, 'x');
    fs.utimesSync(elsewhereFile, old, old);
    fs.renameSync(paneEnvDir, aside);
    fs.symlinkSync(elsewhere, paneEnvDir);
    try {
        await assert.rejects(launch('linked'), /pane environment directory is not a directory owned by this user/);
        assert.deepEqual(fs.readdirSync(elsewhere), [path.basename(elsewhereFile)], 'nothing swept or written through the link');
    }
    finally {
        fs.unlinkSync(paneEnvDir);
        fs.renameSync(aside, paneEnvDir);
    }
});
test('spawn placements and registry claims that hold a token are tightened to owner-only', { skip: !tmuxOk }, async () => {
    const { status, body } = await post('/api/sessions/new', {});
    assert.equal(status, 200, JSON.stringify(body));
    const spawnsFile = path.join(tmpHome, '.pi', 'dish', 'tmux-spawns.json');
    assert.equal(fs.statSync(spawnsFile).mode & 0o777, 0o600, 'placements are written owner-only');
    fs.chmodSync(spawnsFile, 0o644);
    tmux.listSpawns();
    assert.equal(fs.statSync(spawnsFile).mode & 0o777, 0o600, 'an older world-readable copy is tightened on load');
    const claimFile = path.join(tmpHome, '.pi', 'dish', 'sessions', `${text(body.id)}.json`);
    fs.chmodSync(claimFile, 0o644);
    bridgeRegistry.invalidateRegistryCache();
    assert.ok(bridgeRegistry.listRegisteredSessions().some(entry => entry.sessionId === body.id));
    assert.equal(fs.statSync(claimFile).mode & 0o777, 0o600, 'a world-readable claim is tightened on load');
});
test('a launched session gets its spawn token and command env, which no tmux or harness argv carries', { skip: !tmuxOk }, async () => {
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    const commands = { pi: process.env.PI_DISH_PI_COMMAND, omp: process.env.PI_DISH_OMP_COMMAND };
    const apiKey = crypto.randomBytes(16).toString('hex');
    // An absolute `env` wrapper with a credential, the form a configured command often takes.
    process.env.PI_DISH_PI_COMMAND = `/usr/bin/env PI_DISH_FAKE_API_KEY=${apiKey} ${process.execPath} ${FIXTURE}`;
    process.env.PI_DISH_OMP_COMMAND = `/usr/bin/env PI_FIXTURE_HARNESS=omp PI_DISH_FAKE_API_KEY=${apiKey} ${process.execPath} ${FIXTURE}`;
    try {
        for (const harness of ['pi', 'omp']) {
            const { status, body } = await post('/api/sessions/new', { harness });
            assert.equal(status, 200, JSON.stringify(body));
            const spawn = (0, test_types_js_1.present)(tmux.getSpawn(text(body.id)));
            const token = text(spawn.spawnToken);
            assert.ok(token, `${harness} spawn token recorded`);
            const claim = fs.readdirSync(registryDir).map(name => (0, test_types_js_1.record)(JSON.parse(fs.readFileSync(path.join(registryDir, name), 'utf8'))))
                .find(entry => entry.spawnToken === token);
            assert.ok(claim, `${harness} bridge registered with the token from its environment`);
            assertNoSecretInArgv(spawn.socket, spawn.paneId, token);
            assertNoSecretInArgv(spawn.socket, spawn.paneId, apiKey);
            if (process.platform === 'linux') {
                assert.ok(fs.readFileSync(`/proc/${claim.pid}/environ`, 'utf8').split('\0').includes(`PI_DISH_FAKE_API_KEY=${apiKey}`), `${harness} still receives the command's env`);
            }
        }
    }
    finally {
        process.env.PI_DISH_PI_COMMAND = commands.pi;
        process.env.PI_DISH_OMP_COMMAND = commands.omp;
    }
});
test('an OMP launch forwards the server\'s auth broker and config env, set after the tmux server started, without argv', { skip: !tmuxOk }, async () => {
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    const brokerToken = crypto.randomBytes(16).toString('hex');
    const forwarded = {
        OMP_AUTH_BROKER_URL: 'http://broker.invalid:4801',
        OMP_AUTH_BROKER_TOKEN: brokerToken,
        PI_CONFIG_FILES: path.join(tmpHome, 'omp-scope.yml'),
    };
    // The headless server must predate the variables, as pi-dish's long-lived one did in the incident.
    assert.equal((await post('/api/sessions/new', { harness: 'omp' })).status, 200);
    const saved = Object.fromEntries(Object.keys(forwarded).map(key => [key, process.env[key]]));
    Object.assign(process.env, forwarded);
    try {
        const { status, body } = await post('/api/sessions/new', { harness: 'omp' });
        assert.equal(status, 200, JSON.stringify(body));
        const spawn = (0, test_types_js_1.present)(tmux.getSpawn(text(body.id)));
        const claim = fs.readdirSync(registryDir).map(name => (0, test_types_js_1.record)(JSON.parse(fs.readFileSync(path.join(registryDir, name), 'utf8'))))
            .find(entry => entry.spawnToken === spawn.spawnToken);
        assert.ok(claim, 'omp bridge registered');
        assertNoSecretInArgv(spawn.socket, spawn.paneId, brokerToken);
        const globalEnv = (0, node_child_process_1.execFileSync)('tmux', ['-S', spawn.socket, 'show-environment', '-g'], { encoding: 'utf8' });
        assert.ok(!globalEnv.includes(brokerToken), 'the tmux server never held the token, so the pane got it from its env file');
        if (process.platform === 'linux') {
            const environ = fs.readFileSync(`/proc/${claim.pid}/environ`, 'utf8').split('\0');
            for (const [key, value] of Object.entries(forwarded))
                assert.ok(environ.includes(`${key}=${value}`), `omp receives ${key}`);
        }
    }
    finally {
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined)
                delete process.env[key];
            else
                process.env[key] = value;
        }
    }
});
test('a second headless spawn creates a separate independent session on the pi-dish server', { skip: !tmuxOk }, async () => {
    const { status, body } = await post('/api/sessions/new', {});
    assert.equal(status, 200, JSON.stringify(body));
    const spawn = (0, test_types_js_1.present)(tmux.getSpawn(text(body.id)));
    const socket = spawn.socket;
    const sessions = (0, node_child_process_1.execFileSync)('tmux', ['-S', socket, 'list-sessions', '-F', '#{session_name}'], { encoding: 'utf8' })
        .split('\n').filter(Boolean);
    assert.ok(sessions.length >= 2, `each headless spawn gets its own session (got ${sessions.length} sessions)`);
    const loc = (0, test_types_js_1.present)(await tmux.paneLocation(socket, spawn.paneId));
    assert.ok(sessions.includes(loc.tmuxSession));
});
test('the hidden pi-dish server ignores the user tmux.conf and sets the options pi-dish relies on', { skip: !tmuxOk }, async () => {
    const { status, body } = await post('/api/sessions/new', {});
    assert.equal(status, 200, JSON.stringify(body));
    const spawn = (0, test_types_js_1.present)(tmux.getSpawn(text(body.id)));
    const socket = spawn.socket;
    const tmuxOut = (...args) => (0, node_child_process_1.execFileSync)('tmux', ['-S', socket, ...args], { encoding: 'utf8' }).trim();
    const argv = fs.readFileSync(`/proc/${tmuxOut('display-message', '-p', '#{pid}')}/cmdline`, 'utf8').split('\0');
    assert.equal(argv[argv.indexOf('-f') + 1], '/dev/null', `server argv: ${argv.join(' ')}`);
    assert.equal(tmuxOut('show-options', '-gqv', '@user-conf'), '', 'the user tmux.conf was not loaded');
    assert.equal(tmuxOut('show-options', '-gv', 'history-limit'), '50000');
    assert.equal(tmuxOut('show-options', '-gv', 'mouse'), 'on');
    assert.equal(tmuxOut('show-options', '-sv', 'escape-time'), '10');
    assert.equal(tmuxOut('show-options', '-sv', 'extended-keys'), 'on');
    assert.equal(tmuxOut('display-message', '-p', '-t', spawn.paneId, '#{history_limit}'), '50000', 'agent panes get the scrollback limit');
});
test('hidden tmux timeout removes the pane before starting RPC fallback', { skip: !tmuxOk }, async () => {
    const id = '2026-07-09T09-00-00-hiddenfallback';
    const dir = path.join(tmpHome, '.pi', 'agent', 'sessions', 'hiddenfallback');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.jsonl`), JSON.stringify({ type: 'session', cwd: tmpHome }) + '\n');
    const hiddenSocket = path.join(tmuxTmp, 'pi-dish');
    const countHiddenPanes = () => (0, node_child_process_1.execFileSync)('tmux', ['-S', hiddenSocket, 'list-panes', '-a', '-F', '#{pane_id}'], { encoding: 'utf8' }).split('\n').filter(Boolean).length;
    const before = countHiddenPanes();
    const rpcFixture = path.join(__dirname, 'fixtures', 'fake-rpc-pi.js');
    const router = `if [ "$1" = "--mode" ]; then exec ${process.execPath} ${rpcFixture} "$@"; else exec ${process.execPath} ${FIXTURE} "$@"; fi`;
    const startLog = path.join(tmpHome, 'hidden-fallback-rpc-starts.jsonl');
    const survivorFile = path.join(tmpHome, 'hidden-fallback-survivor.pid');
    process.env.PI_DISH_SPAWN_TIMEOUT_MS = '450';
    process.env.PI_DISH_PI_COMMAND = `env PI_FIXTURE_NOREGISTER=1 PI_FIXTURE_SURVIVOR_FILE=${survivorFile} PI_FIXTURE_START_LOG=${startLog} sh -c '${router}' --`;
    let survivorPid = null;
    try {
        // kill-pane succeeds, but the real detached descendant survives. The
        // request must quarantine its exact process identity and refuse fallback.
        const failed = await post(`/api/sessions/${id}/resume`, {});
        assert.equal(failed.status, 500, JSON.stringify(failed.body));
        assert.match(text(failed.body.error), /refusing to start an RPC fallback/i);
        assert.match(text(failed.body.error), /pane gone.*processes still alive/i);
        assert.equal(fs.existsSync(startLog), false, 'cleanup failure starts no RPC process');
        survivorPid = Number(fs.readFileSync(survivorFile, 'utf8'));
        assert.ok(survivorPid, 'fixture descendant survived the pane');
        assert.equal(countHiddenPanes(), before, 'tmux pane is gone despite surviving descendant');
        const blockedRetry = await post(`/api/sessions/${id}/resume`, {});
        assert.equal(blockedRetry.status, 500, JSON.stringify(blockedRetry.body));
        assert.match(text(blockedRetry.body.error), /Previous hidden tmux cleanup is still incomplete/);
        assert.equal(fs.existsSync(startLog), false, 'retry launches no RPC while descendant identity is alive');
        process.kill(survivorPid, 'SIGKILL');
        // The next hidden attempt should not create another survivor: after its
        // ordinary timeout/cleanup, RPC fallback is finally safe.
        process.env.PI_DISH_PI_COMMAND = `env PI_FIXTURE_NOREGISTER=1 PI_FIXTURE_START_LOG=${startLog} sh -c '${router}' --`;
        const { status, body } = await post(`/api/sessions/${id}/resume`, {});
        assert.equal(status, 200, JSON.stringify(body));
        assert.equal(body.id, id);
        assert.equal(countHiddenPanes(), before, 'timed-out hidden pane is gone when fallback returns');
        assert.equal(tmux.getSpawn(id), null, 'timed-out placement was never persisted');
        const starts = fs.readFileSync(startLog, 'utf8').trim().split('\n').filter(Boolean);
        assert.equal(starts.length, 1, 'RPC starts once, after remembered cleanup succeeds');
        const closed = await post(`/api/sessions/${id}/close`, {});
        assert.equal(closed.status, 200, JSON.stringify(closed.body));
    }
    finally {
        if (survivorPid) {
            try {
                process.kill(survivorPid, 'SIGKILL');
            }
            catch { }
        }
        delete process.env.PI_DISH_SPAWN_TIMEOUT_MS;
        process.env.PI_DISH_PI_COMMAND = `${process.execPath} ${FIXTURE}`;
    }
});
test('pane-gone cleanup quarantine tracks surviving descendants by pid and starttime', { skip: !tmuxOk }, async () => {
    const marker = path.join(tmpHome, `survivor-${Date.now()}.pid`);
    const paneId = tmuxCmd([
        'new-window', '-d', '-t', 'work', '-P', '-F', '#{pane_id}', '--',
        process.execPath, SURVIVOR_HOST, marker,
    ]).trim();
    let survivorPid = null;
    let knownProcesses = [];
    try {
        for (let i = 0; i < 30 && !survivorPid; i++) {
            try {
                survivorPid = Number(fs.readFileSync(marker, 'utf8')) || null;
            }
            catch { }
            if (!survivorPid)
                await new Promise((resolve) => setTimeout(resolve, 50));
        }
        assert.ok(survivorPid, 'pane fixture spawned its detached descendant');
        let firstError = null;
        await assert.rejects(() => tmux.killPaneAndWait(TMUX_SOCKET, paneId, { timeout: 250 }), (error) => { firstError = (0, test_types_js_1.record)(error); return /pane gone.*processes still alive/.test((0, test_types_js_1.errorMessage)(error)); });
        assert.equal(await tmux.paneExists(TMUX_SOCKET, paneId), false, 'tmux pane is gone');
        knownProcesses = (0, test_types_js_1.records)((0, test_types_js_1.record)(firstError).remainingProcesses).map(processEvidence);
        const survivor = knownProcesses.find(identity => identity.pid === survivorPid);
        assert.match(text(survivor?.startTime), /^\d+$/, 'quarantine preserves /proc starttime');
        await assert.rejects(() => tmux.killPaneAndWait(TMUX_SOCKET, paneId, { timeout: 200, knownProcesses }), /pane gone.*processes still alive/, 'retry remains blocked even though paneProcessId is now unavailable');
        // A reused pid with a different starttime is not the quarantined writer.
        await tmux.killPaneAndWait(TMUX_SOCKET, paneId, {
            timeout: 100,
            knownProcesses: [{ pid: survivorPid, startTime: '0' }],
        });
    }
    finally {
        if (survivorPid) {
            try {
                process.kill(survivorPid, 'SIGKILL');
            }
            catch { }
        }
        if (knownProcesses.length) {
            await tmux.killPaneAndWait(TMUX_SOCKET, paneId, { timeout: 1000, knownProcesses }).catch(() => { });
        }
        fs.rmSync(marker, { force: true });
    }
});
test('POST /api/sessions/new times out (window left open) when pi never registers', { skip: !tmuxOk }, async () => {
    process.env.PI_DISH_SPAWN_TIMEOUT_MS = '2500';
    process.env.PI_DISH_PI_COMMAND = `env PI_FIXTURE_NOREGISTER=1 ${process.execPath} ${FIXTURE}`;
    const before = tmuxCmd(['list-windows', '-t', 'work']).split('\n').filter(Boolean).length;
    try {
        const { status, body } = await post('/api/sessions/new', {
            target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
        });
        assert.equal(status, 500);
        assert.match(text(body.error), /pi-dish-bridge/);
        const after = tmuxCmd(['list-windows', '-t', 'work']).split('\n').filter(Boolean).length;
        assert.ok(after > before, 'the tmux window was left open for inspection');
    }
    finally {
        delete process.env.PI_DISH_SPAWN_TIMEOUT_MS;
        process.env.PI_DISH_PI_COMMAND = `${process.execPath} ${FIXTURE}`;
    }
});
test('findPaneByPid locates a pane by process ancestry', { skip: !tmuxOk }, async () => {
    // A window whose root process is a shell with a sleeping child: the direct
    // pane_pid must match, and so must a descendant (the registered pi is
    // usually a child/grandchild of the pane's shell).
    // The trailing `:` stops sh exec-optimizing the single command — sleep must
    // stay a *child* of the pane's sh for the ancestry-walk assertion below.
    const paneId = tmuxCmd(['new-window', '-d', '-t', 'work', '-P', '-F', '#{pane_id}', '--', 'sh', '-c', 'sleep 30; :']).trim();
    const panePid = Number(tmuxCmd(['display-message', '-p', '-t', paneId, '#{pane_pid}']).trim());
    assert.ok(panePid, 'spawned pane has a root pid');
    const direct = await tmux.findPaneByPid(panePid);
    assert.equal(direct?.paneId, paneId);
    assert.equal(direct?.tmuxSession, 'work');
    // Find the sleep child of the pane's sh and resolve from it (ancestry walk).
    let childPid = null;
    for (let i = 0; i < 20 && !childPid; i++) {
        try {
            childPid = Number((0, node_child_process_1.execFileSync)('pgrep', ['-P', String(panePid)], { encoding: 'utf8' }).trim().split('\n')[0]) || null;
        }
        catch { /* child not up yet */ }
        if (!childPid)
            await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(childPid, 'the sleep child exists');
    const viaChild = await tmux.findPaneByPid(childPid);
    assert.equal(viaChild?.paneId, paneId, 'a descendant pid resolves to the same pane');
    // A pid outside any pane on this tmpdir's servers finds nothing.
    assert.equal(await tmux.findPaneByPid(1), null);
});
test('runtime location is cached per pid: a rename shows the old name within TTL', { skip: !tmuxOk }, async () => {
    // A dedicated tmux session whose pane shell becomes the registered pi pid —
    // no tmux stamp on the registry entry, so resolution goes through the
    // pid-ancestry scan (the expensive path the cache exists for).
    tmuxCmd(['new-session', '-d', '-s', 'cachesrc']);
    const panePid = Number(tmuxCmd(['display-message', '-p', '-t', 'cachesrc:0', '#{pane_pid}']).trim());
    const CACHE_ID = '2026-07-16T00-00-00-runcache1';
    const sdir = path.join(tmpHome, '.pi', 'agent', 'sessions', '--x--');
    fs.mkdirSync(sdir, { recursive: true });
    fs.writeFileSync(path.join(sdir, `${CACHE_ID}.jsonl`), JSON.stringify({ type: 'session', cwd: '/tmp', timestamp: '2026-07-16T00:00:00.000Z' }) + '\n');
    const regDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    fs.mkdirSync(regDir, { recursive: true });
    const sockStub = path.join(tmpHome, 'runtime-sock-stub');
    fs.writeFileSync(sockStub, ''); // prune only checks existence, never connects
    fs.writeFileSync(path.join(regDir, `${CACHE_ID}.json`), JSON.stringify({ sessionId: CACHE_ID, socketPath: sockStub, pid: panePid, cwd: '/tmp' }));
    await new Promise((r) => setTimeout(r, 600)); // registry scan memo TTL
    try {
        const first = await get(`/api/sessions/${CACHE_ID}/stats`);
        assert.equal(first.status, 200);
        const firstRuntime = (0, test_types_js_1.record)(first.body.runtime);
        assert.equal(firstRuntime.kind, 'tmux');
        assert.equal(firstRuntime.tmuxSession, 'cachesrc', 'pid scan finds the pane');
        // Structural cache proof: rename the tmux session, ask again — a live
        // lookup would see the new name, so the old one must have come from the
        // (sessionId, pid) cache.
        tmuxCmd(['rename-session', '-t', 'cachesrc', 'cachedst']);
        const second = await get(`/api/sessions/${CACHE_ID}/stats`);
        assert.equal((0, test_types_js_1.record)(second.body.runtime).tmuxSession, 'cachesrc', 'served from cache, not re-resolved');
    }
    finally {
        try {
            tmuxCmd(['kill-session', '-t', 'cachedst']);
        }
        catch { }
        try {
            tmuxCmd(['kill-session', '-t', 'cachesrc']);
        }
        catch { }
        fs.rmSync(path.join(regDir, `${CACHE_ID}.json`), { force: true });
    }
});
test('legacy coercible registry PID retains tmux runtime and pane discovery', { skip: !tmuxOk }, async () => {
    const sessionId = 'legacy-coercible-runtime';
    const paneId = tmuxCmd(['new-window', '-d', '-t', 'work', '-P', '-F', '#{pane_id}', '--', 'sleep', '30']).trim();
    const panePid = Number(tmuxCmd(['display-message', '-p', '-t', paneId, '#{pane_pid}']).trim());
    const registryFile = path.join(tmpHome, '.pi', 'dish', 'sessions', `${sessionId}.json`);
    const socketStub = path.join(tmpHome, 'coercible-pid-socket');
    fs.mkdirSync(path.dirname(registryFile), { recursive: true });
    fs.writeFileSync(socketStub, '');
    fs.writeFileSync(registryFile, JSON.stringify({ sessionId, socketPath: socketStub, pid: [panePid], cwd: '/tmp' }));
    bridgeRegistry.invalidateRegistryCache();
    const owner = sessionOwnership.createSessionOwnership({
        onLive() { }, onRetired() { }, readSessionTailEntry: sessionFiles.readSessionTailEntry,
    });
    try {
        const runtime = (0, test_types_js_1.present)(await owner.describeRuntime(sessionId));
        assert.equal(runtime.kind, 'tmux');
        assert.equal(runtime.tmuxSession, 'work');
        const pane = (0, test_types_js_1.present)(await owner.locatePiPane(sessionId));
        assert.equal(pane.socket, TMUX_SOCKET);
        assert.equal(pane.paneId, paneId);
    }
    finally {
        await tmux.killPane(TMUX_SOCKET, paneId);
        fs.rmSync(registryFile, { force: true });
        fs.rmSync(socketStub, { force: true });
        bridgeRegistry.invalidateRegistryCache();
    }
});
test('attachPaneArgv builds a grouped viewer; getPrefixKey reads the server prefix', { skip: !tmuxOk }, async () => {
    const paneId = (0, test_types_js_1.present)(tmuxCmd(['list-panes', '-t', 'work:0', '-F', '#{pane_id}']).trim().split('\n')[0]);
    const argv = (0, test_types_js_1.present)(await tmux.attachPaneArgv(TMUX_SOCKET, paneId));
    assert.equal(argv[0], 'tmux');
    assert.ok(argv.includes('new-session'), 'creates a session (grouped), never a bare attach');
    const t = argv.indexOf('-t');
    assert.equal(argv[t + 1], '=work', 'grouped with the owning session, exact-matched');
    assert.ok(argv.includes('destroy-unattached'), 'viewer session dies with its client');
    assert.ok(argv.filter(a => a === paneId).length >= 2, 'selects the pi window and pane');
    assert.equal(await tmux.getPrefixKey(TMUX_SOCKET), 'C-b', 'config-less server default prefix');
    assert.equal(await tmux.attachPaneArgv(TMUX_SOCKET, '%9999'), null, 'gone pane yields null');
});
test('a viewer arriving after its server died never starts a replacement that reads tmux.conf', { skip: !tmuxOk }, async (t) => {
    const socket = path.join(tmuxTmp, 'viewer');
    const conf = path.join(tmpHome, '.tmux.conf');
    const userConf = fs.readFileSync(conf, 'utf8');
    t.after(() => {
        fs.writeFileSync(conf, userConf);
        try {
            (0, node_child_process_1.execFileSync)('tmux', ['-S', socket, 'kill-server'], { stdio: 'ignore' });
        }
        catch { }
    });
    (0, node_child_process_1.execFileSync)('tmux', ['-S', socket, '-f', '/dev/null', 'new-session', '-d', '-s', 'work', 'sleep', '60']);
    const paneId = (0, node_child_process_1.execFileSync)('tmux', ['-S', socket, 'list-panes', '-t', 'work', '-F', '#{pane_id}'], { encoding: 'utf8' }).trim();
    const argv = (0, test_types_js_1.present)(await tmux.attachPaneArgv(socket, paneId));
    (0, node_child_process_1.execFileSync)('tmux', ['-S', socket, 'kill-server']);
    // Like tmux-resurrect, this config keeps any server that reads it alive with a layout.
    fs.writeFileSync(conf, 'new-session -d -s user-layout\n');
    assert.throws(() => (0, node_child_process_1.execFileSync)(argv[0], argv.slice(1), { stdio: 'ignore' }));
    assert.throws(() => (0, node_child_process_1.execFileSync)('tmux', ['-S', socket, 'list-sessions'], { stdio: 'ignore' }), 'no server was started on the socket');
});
test('tmux-spawns.json persistence and prune', async () => {
    // Persist two mappings; one is "registered", one has a dead pane.
    tmux.recordSpawn('kept-session', { socket: TMUX_SOCKET, paneId: '%999' });
    tmux.recordSpawn('gone-session', { socket: '/tmp/dead-tmux.sock', paneId: '%998' });
    assert.ok(tmux.getSpawn('kept-session'), 'mapping is readable back');
    await tmux.pruneSpawns(new Set(['kept-session']));
    assert.ok(tmux.getSpawn('kept-session'), 'registered session kept even with a bogus pane');
    assert.equal(tmux.getSpawn('gone-session'), null, 'unregistered dead-pane mapping pruned');
});
test('optional process evidence does not hide a placement from rekey or dead-pane pruning', { skip: !tmuxOk }, async () => {
    const file = path.join(tmpHome, '.pi', 'dish', 'tmux-spawns.json');
    const spawns = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    const retained = new Set(Object.keys(spawns));
    const placement = { socket: TMUX_SOCKET, paneId: '%99998', paneProcess: { pid: 123, startTime: null } };
    spawns['legacy-process-evidence'] = placement;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(spawns));
    assert.deepEqual(tmux.getSpawn('legacy-process-evidence'), placement);
    assert.equal(tmux.rekeySpawn('legacy-process-evidence', 'rekeyed-process-evidence', placement), true);
    assert.equal(tmux.getSpawn('legacy-process-evidence'), null);
    assert.deepEqual(tmux.getSpawn('rekeyed-process-evidence'), placement);
    await tmux.pruneSpawns(retained);
    assert.equal(tmux.getSpawn('rekeyed-process-evidence'), null);
});
test('prune drops unregistered malformed placement objects while preserving registered ones', async (t) => {
    const file = path.join(tmpHome, '.pi', 'dish', 'tmux-spawns.json');
    const spawns = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    const retained = new Set([...Object.keys(spawns), 'registered-malformed-placement']);
    spawns['unregistered-malformed-placement'] = { paneId: 5 };
    spawns['registered-malformed-placement'] = { paneId: 5 };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(spawns));
    t.after(() => {
        tmux.removeSpawn('unregistered-malformed-placement');
        tmux.removeSpawn('registered-malformed-placement');
    });
    await tmux.pruneSpawns(retained);
    const persisted = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(Object.hasOwn(persisted, 'unregistered-malformed-placement'), false);
    assert.deepEqual(persisted['registered-malformed-placement'], { paneId: 5 });
});
test('pruneSpawns preserves a replacement recorded while its pane probe is in flight', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-racy-prune-'));
    const binDir = path.join(dir, 'bin');
    const home = path.join(dir, 'home');
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(binDir, 'tmux'), '#!/bin/sh\nsleep 0.2\nprintf "\\n"\n', { mode: 0o755 });
    const modulePath = path.join(__dirname, '..', 'lib', 'tmux.js');
    try {
        const out = (0, node_child_process_1.execFileSync)(process.execPath, [PRUNE_DRIVER, 'replacement', modulePath], {
            encoding: 'utf8',
            env: { ...process.env, HOME: home, PATH: `${binDir}${path.delimiter}${process.env.PATH || ''}` },
        });
        const retained = JSON.parse(out);
        assert.equal(retained.socket, '/tmp/new.sock');
        assert.equal(retained.paneId, '%2');
    }
    finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
test('paneExists rejects an exit-0 empty target field and prune removes that stale placement', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-fake-tmux-'));
    const binDir = path.join(dir, 'bin');
    const home = path.join(dir, 'home');
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(home, { recursive: true });
    const fakeTmux = path.join(binDir, 'tmux');
    fs.writeFileSync(fakeTmux, '#!/bin/sh\nprintf "\\n"\n', { mode: 0o755 });
    const modulePath = path.join(__dirname, '..', 'lib', 'tmux.js');
    try {
        const out = (0, node_child_process_1.execFileSync)(process.execPath, [PRUNE_DRIVER, 'stale', modulePath], {
            encoding: 'utf8',
            env: { ...process.env, HOME: home, PATH: `${binDir}${path.delimiter}${process.env.PATH || ''}` },
        });
        assert.deepEqual(JSON.parse(out), { exists: false, retained: false });
    }
    finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
test('POST /api/sessions/new with name sets the tmux window title', { skip: !tmuxOk }, async () => {
    const { status, body } = await post('/api/sessions/new', {
        name: 'refactor-auth-flow',
        target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
    });
    assert.equal(status, 200, JSON.stringify(body));
    const spawn = tmux.getSpawn(text(body.id));
    assert.ok(spawn);
    const loc = await tmux.paneLocation(TMUX_SOCKET, spawn.paneId);
    assert.equal(loc?.windowName, 'refactor-auth-flow');
});
test('POST /api/sessions/:id/rename updates the tmux window title', { skip: !tmuxOk }, async () => {
    const { status, body } = await post('/api/sessions/new', {
        target: { type: 'tmux', socket: TMUX_SOCKET, tmuxSession: 'work' },
    });
    assert.equal(status, 200);
    const renameRes = await post(`/api/sessions/${encodeURIComponent(text(body.id))}/rename`, {
        name: 'investigate-memory-leak',
    });
    assert.equal(renameRes.status, 200);
    const spawn = (0, test_types_js_1.present)(tmux.getSpawn(text(body.id)));
    const loc = await tmux.paneLocation(TMUX_SOCKET, spawn.paneId);
    assert.equal(loc?.windowName, 'investigate-memory-leak');
});
