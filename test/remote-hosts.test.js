// Generated test/tool from test/remote-hosts.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * Fleet config, reachability and the /hosts/<name> reverse proxy.
 *
 * Two real pi-dish servers: a **peer** (own temp HOME, fixture JSONL, its own
 * bearer token) and a **hub** whose settings.json names the peer. Like
 * test/host-auth.test.js these boot as child processes, because the token and
 * the listening port are resolved at startup.
 *
 * A third "echo" peer is a plain http server that reflects what it received —
 * that is how the header rules (caller's Authorization stripped, peer's
 * attached, body streamed unparsed) are asserted directly rather than by
 * outcome.
 *
 * ssh transports are unit-tested on lib/remote-hosts.js exports; CI has no
 * ssh peer to forward to.
 *
 * Run with: npm test
 */
const test = require("node:test");
const test_types_js_1 = require("./test-types.js");
const childProcess = require("node:child_process");
const node_stream_1 = require("node:stream");
const assert = require("node:assert");
const node_child_process_1 = require("node:child_process");
const node_events_1 = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const sse_reader_js_1 = require("./sse-reader.js");
const session_stream_handler_js_1 = require("../lib/session-stream-handler.js");
const SERVER = path.join(__dirname, '..', 'server.js');
const packageData = require('../package.json');
const PKG_VERSION = (0, test_types_js_1.record)(packageData).version;
if (typeof PKG_VERSION !== 'string')
    throw new Error('Package version is unavailable');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PEER_TOKEN = 'peer-token-abcdefghijklmnop';
const HUB_TOKEN = 'hub-token-0123456789abcdef';
const ECHO_TOKEN = 'echo-token-zyxwvutsrqponm';
const PEER_SESSION_ID = '2026-08-22T09-00-00-peerfix1';
const children = [];
const closables = [];
test.after(() => {
    for (const child of children) {
        try {
            child.kill('SIGKILL');
        }
        catch { }
    }
    for (const server of closables) {
        try {
            server.close();
        }
        catch { }
    }
});
function makeHome() {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-fleet-'));
    fs.mkdirSync(path.join(home, '.pi', 'agent', 'sessions'), { recursive: true });
    fs.mkdirSync(path.join(home, '.pi', 'dish'), { recursive: true });
    return home;
}
function writeFixtureSession(home) {
    const dir = path.join(home, '.pi', 'agent', 'sessions', '--home-user-peerproj--');
    fs.mkdirSync(dir, { recursive: true });
    const entries = [
        { type: 'session', cwd: '/home/user/peerproj', timestamp: '2026-08-22T09:00:00.000Z' },
        { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'peer fixture prompt' }], timestamp: '2026-08-22T09:00:01.000Z' } },
        { type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'peer fixture reply' }], timestamp: '2026-08-22T09:00:02.000Z' } },
    ];
    fs.writeFileSync(path.join(dir, `${PEER_SESSION_ID}.jsonl`), entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
}
function writeSettings(home, settings) {
    fs.writeFileSync(path.join(home, '.pi', 'dish', 'settings.json'), JSON.stringify(settings));
}
function freePort() {
    return new Promise((resolve, reject) => {
        const probe = net.createServer();
        probe.once('error', reject);
        probe.listen(0, '127.0.0.1', () => {
            const address = probe.address();
            if (!address || typeof address === 'string')
                return reject(new Error('Port probe lacks TCP address'));
            probe.close(error => error ? reject(error) : resolve(address.port));
        });
    });
}
/**
 * Reserve an ephemeral loopback TCP port via bind() without listen() so no
 * parallel test can reuse it while connect() still gets ECONNREFUSED. Falls
 * back to freePort() only if python3 is unavailable (node:net cannot bind a
 * TCP socket without calling listen()).
 */
function reserveRefusedPort() {
    return new Promise((resolve, reject) => {
        const holder = (0, node_child_process_1.spawn)('python3', [
            '-c',
            'import socket, sys; s = socket.socket(socket.AF_INET, socket.SOCK_STREAM); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1], flush=True); sys.stdin.read()',
        ], { stdio: ['pipe', 'pipe', 'pipe'] });
        holder.stdin.on('error', () => { });
        holder.stderr.resume();
        let stdout = '';
        let settled = false;
        const release = () => new Promise(done => {
            if (holder.exitCode !== null || holder.signalCode !== null)
                return done();
            holder.once('exit', () => done());
            try {
                holder.stdin.end();
            }
            catch { }
            try {
                holder.kill('SIGTERM');
            }
            catch { }
        });
        const fallback = () => {
            if (settled)
                return;
            settled = true;
            try {
                holder.kill('SIGKILL');
            }
            catch { }
            freePort().then(port => resolve({ port, release: async () => { } }), reject);
        };
        holder.once('error', fallback);
        holder.once('exit', fallback);
        holder.stdout.setEncoding('utf8');
        holder.stdout.on('data', (chunk) => {
            if (settled)
                return;
            stdout += chunk;
            const newline = stdout.indexOf('\n');
            if (newline === -1)
                return;
            const line = stdout.slice(0, newline).trim();
            if (!/^\d+$/.test(line))
                return fallback();
            settled = true;
            children.push(holder);
            resolve({ port: Number(line), release });
        });
    });
}
function listenHttp(server, port = 0) {
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
            server.off('error', reject);
            const address = server.address();
            if (!address || typeof address === 'string')
                return reject(new Error('HTTP server lacks TCP address'));
            resolve(address.port);
        });
    });
}
async function boot(home, extraEnv = {}) {
    const port = await freePort();
    const env = { ...process.env, HOME: home, PORT: String(port) };
    // The runner's own environment must not decide what the child advertises.
    delete env.PI_DISH_TOKEN;
    delete env.PI_DISH_TERMINAL;
    delete env.PI_DISH_SHARE_PORT;
    env.TMUX_TMPDIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-fleet-tmux-'));
    Object.assign(env, extraEnv);
    const child = (0, node_child_process_1.spawn)(process.execPath, [SERVER], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(child);
    let stderr = '';
    if (!child.stderr || !child.stdout)
        throw new Error('Server child missing captured output');
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.stdout.resume();
    const base = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 30_000;
    for (;;) {
        if (child.exitCode !== null)
            throw new Error(`server exited (${child.exitCode}): ${stderr}`);
        try {
            const res = await fetch(`${base}/api/host`);
            if (res.ok) {
                await res.json();
                break;
            }
        }
        catch { }
        if (Date.now() > deadline)
            throw new Error(`server did not come up: ${stderr}`);
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    return { base, port, child, home };
}
const authed = (token, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);
    return { ...init, headers };
};
// --- lib/remote-hosts.js unit tests --------------------------------------
const remoteHosts = require('../lib/remote-hosts');
function withHome(settings, fn) {
    const home = makeHome();
    writeSettings(home, settings);
    const previous = process.env.HOME;
    process.env.HOME = home;
    try {
        return fn(home);
    }
    finally {
        process.env.HOME = previous;
    }
}
test('remotes are validated on load and bad entries are skipped, never thrown', () => {
    withHome({
        remotes: [
            { name: 'peer', url: 'http://10.0.0.4:3333', token: 'tok' },
            { name: 'work', sshDest: 'work-jump' },
            { name: 'work2', sshDest: 'user@box', remotePort: 4444 },
            // Every one of these becomes a path segment or a request target, so
            // each is rejected rather than sanitized.
            { name: 'Peer', url: 'http://10.0.0.5:3333' }, // uppercase
            { name: '-lead', url: 'http://10.0.0.5:3333' }, // leading dash
            { name: 'has/slash', url: 'http://10.0.0.5:3333' },
            { name: 'x'.repeat(33), url: 'http://10.0.0.5:3333' },
            { name: 'ftp', url: 'ftp://10.0.0.5' },
            { name: 'garbage', url: 'not a url' },
            { name: 'empty', url: '' },
            { name: 'neither' },
            { name: 'badport', sshDest: 'box', remotePort: 0 },
            { name: 'strport', sshDest: 'box', remotePort: 'nope' },
            'not-an-object',
            null,
            // A later duplicate never displaces the first entry.
            { name: 'peer', url: 'http://evil.example' },
        ],
    }, () => {
        const remotes = remoteHosts.listRemotes();
        assert.deepEqual(remotes.map((remote) => (0, test_types_js_1.record)(remote).name), ['peer', 'work', 'work2']);
        assert.deepEqual(remotes[0], { name: 'peer', kind: 'direct', origin: 'http://10.0.0.4:3333', token: 'tok' });
        assert.equal((0, test_types_js_1.record)(remotes[1]).kind, 'ssh');
        assert.equal((0, test_types_js_1.record)(remotes[1]).remotePort, 3333, 'remotePort defaults to 3333');
        assert.equal((0, test_types_js_1.record)(remotes[2]).remotePort, 4444);
        assert.equal((0, test_types_js_1.record)(remoteHosts.getRemote('peer')).origin, 'http://10.0.0.4:3333');
        assert.equal(remoteHosts.getRemote('nope'), null);
        assert.equal(remoteHosts.getRemote('../../etc'), null);
    });
    // A settings file that isn't there, or isn't JSON, is simply no fleet.
    withHome({}, () => assert.deepEqual(remoteHosts.listRemotes(), []));
    const home = makeHome();
    fs.writeFileSync(path.join(home, '.pi', 'dish', 'settings.json'), '{ broken');
    const previous = process.env.HOME;
    process.env.HOME = home;
    try {
        assert.deepEqual(remoteHosts.listRemotes(), []);
    }
    finally {
        process.env.HOME = previous;
    }
});
test('ssh forwards land on a per-remote socket under the dish run dir', () => {
    withHome({ remotes: [{ name: 'work', sshDest: 'user@box', remotePort: 4321 }] }, (home) => {
        const socketPath = remoteHosts.socketPathFor('work');
        assert.equal(socketPath, path.join(home, '.pi', 'dish', 'run', 'work.sock'));
        assert.equal(remoteHosts.runDir(), path.join(home, '.pi', 'dish', 'run'));
        // argv array, never a shell string (lib/tmux.js rules).
        const work = (0, test_types_js_1.present)(remoteHosts.getRemote('work'));
        if (!('sshDest' in work))
            throw new Error('Expected SSH remote fixture');
        assert.deepEqual(remoteHosts.sshArgv(work), [
            '-N',
            '-o', 'BatchMode=yes',
            '-o', 'ExitOnForwardFailure=yes',
            '-o', 'ServerAliveInterval=15',
            '-o', 'ServerAliveCountMax=3',
            '-L', `${socketPath}:127.0.0.1:4321`,
            'user@box',
        ]);
    });
    // A peer bound to a tailnet/LAN IP instead of loopback: the forward's far
    // end must match the peer's actual bind address.
    withHome({ remotes: [{ name: 'bee', sshDest: 'bee', remoteHost: '100.70.163.97' }] }, () => {
        const bee = (0, test_types_js_1.present)(remoteHosts.getRemote('bee'));
        if (!('sshDest' in bee))
            throw new Error('Expected SSH remote fixture');
        const argv = remoteHosts.sshArgv(bee);
        assert.equal(argv[argv.length - 2], `${remoteHosts.socketPathFor('bee')}:100.70.163.97:3333`);
    });
    withHome({ remotes: [{ name: 'bad', sshDest: 'bee', remoteHost: 'evil host' }] }, () => {
        assert.equal(remoteHosts.getRemote('bad'), null);
    });
});
test('a deployed remote forwards to its own loopback host and runs it as the session command', () => {
    // The hub starts the far host itself: it binds loopback and accepts only the
    // per-session token, so a configured interface or token must not leak in.
    withHome({ remotes: [{ name: 'phone', sshDest: 'phone', deploy: true, remoteHost: '100.70.163.97', token: 'stale', remotePort: 3390 }] }, () => {
        const phone = (0, test_types_js_1.present)(remoteHosts.getRemote('phone'));
        if (!('sshDest' in phone))
            throw new Error('Expected SSH remote fixture');
        assert.equal(phone.deploy, true);
        assert.equal(phone.remoteHost, '127.0.0.1');
        assert.equal(phone.token, null);
        const argv = remoteHosts.sshArgv(phone, remoteHosts.socketPathFor('phone'), 'launch');
        assert.equal(argv[0], '-T');
        assert.equal(argv.includes('-N'), false);
        assert.deepEqual(argv.slice(-3), [`${remoteHosts.socketPathFor('phone')}:127.0.0.1:3390`, 'phone', 'launch']);
    });
});
test('the Termux launch env exports TMUX_TMPDIR inside the Termux branch', () => {
    // On Termux /tmp is not writable, so tmux's default /tmp/tmux-<uid> socket
    // dir fails (EACCES mkdir) when the deployed host spawns agent sessions in
    // tmux. The launch env must point TMUX_TMPDIR at the writable Termux tmp,
    // after TMPDIR is set, and stay inside the Termux branch.
    const script = remoteHosts.hostLaunchScript('deadbeefdeadbeefdeadbeef', 3390);
    const termuxIf = script.indexOf('if [ -d /data/data/com.termux/files/usr ]; then');
    assert.ok(termuxIf >= 0, 'launch script carries the Termux branch');
    const tmpdirSet = script.indexOf(': "${TMPDIR:=$PREFIX/tmp}"');
    const tmuxExport = script.indexOf(': "${TMUX_TMPDIR:=$TMPDIR}"; export PREFIX TMPDIR TMUX_TMPDIR;');
    const pathCase = script.indexOf('case ":$PATH:"');
    assert.ok(tmpdirSet > termuxIf, 'TMPDIR defaults inside the branch');
    assert.ok(tmuxExport > tmpdirSet && tmuxExport < pathCase, 'TMUX_TMPDIR exports after TMPDIR, inside the branch');
});
test('ssh diagnostics are classified, never echoed', () => {
    const cases = [
        ['user@box: Permission denied (publickey).', 'ssh_auth_failed'],
        ['ssh: Could not resolve hostname box: Name or service not known', 'ssh_dns_failed'],
        ['ssh: connect to host box port 22: Connection refused', 'ssh_connection_refused'],
        ['ssh: connect to host box port 22: Connection timed out', 'ssh_timeout'],
        ['unix_listener: cannot bind to path: /run/work.sock', 'ssh_forward_failed'],
        ['Host key verification failed.', 'ssh_host_key_failed'],
        ['something nobody has seen before', 'ssh_failed'],
    ];
    for (const [stderr, code] of cases) {
        const classified = remoteHosts.classifySshStderr(stderr);
        assert.equal(classified, code);
        // ssh stderr carries host names, key paths and auth detail: the class is
        // all that may ever escape this module.
        assert.equal(classified.includes(stderr), false);
    }
});
test('probing an unconfigured name reports unknown_host without a request', async () => {
    await withHome({}, async () => {
        const result = await remoteHosts.probe('nobody');
        assert.equal(result.reachable, false);
        if (result.reachable)
            throw new Error('unknown host unexpectedly reachable');
        assert.equal(result.error, 'unknown_host');
    });
});
// --- reachability breaker -------------------------------------------------
//
// A sleeping tailscale peer black-holes the TCP connect instead of refusing
// it, so every proxied request would otherwise burn the whole first-byte
// timer. The cached probe result is what lets the proxy answer instantly, and
// the proxy's own failed dials feed the same cache.
async function withHomeAsync(settings, fn) {
    const home = makeHome();
    writeSettings(home, settings);
    const previous = process.env.HOME;
    process.env.HOME = home;
    try {
        return await fn(home);
    }
    finally {
        process.env.HOME = previous;
    }
}
/** Runs fn with Date.now() advanceable, so ladder slots need no real waiting. */
async function withFakeClock(fn) {
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    try {
        return await fn((milliseconds) => { now += milliseconds; });
    }
    finally {
        Date.now = realNow;
    }
}
/** Two failed attempts far enough apart to confirm the host down. */
function failAcrossSpan(target, code) {
    remoteHosts.noteTransportFailure(target, code, Date.now() - remoteHosts.DOWN_SPAN_MS);
    remoteHosts.noteTransportFailure(target, code);
}
/** The slot the breaker is currently holding, i.e. which ladder rung it is on. */
function heldSlot(name) {
    const state = remoteHosts.reachability(name);
    return state ? state.until - state.at : null;
}
test('reachability() is a pure cache read that expires on the ladder', async () => {
    await withHomeAsync({ remotes: [{ name: 'peer', url: 'http://127.0.0.1:1/' }] }, async () => {
        await withFakeClock(async (advance) => {
            // Nothing has been probed or dialed yet: no opinion, and asking for one
            // must not dial.
            assert.equal(remoteHosts.reachability('peer'), null);
            assert.equal(remoteHosts.reachability('nobody'), null);
            failAcrossSpan('peer', 'timeout');
            const down = (0, test_types_js_1.present)(remoteHosts.reachability('peer'));
            assert.equal(down.reachable, false);
            if (down.reachable)
                throw new Error('failed peer unexpectedly reachable');
            assert.equal(down.error, 'timeout');
            assert.equal(down.until - down.at, remoteHosts.BACKOFF_LADDER[0]);
            advance(remoteHosts.BACKOFF_LADDER[0] - 1);
            assert.equal((0, test_types_js_1.present)(remoteHosts.reachability('peer')).reachable, false);
            // Past the slot the breaker simply stops answering: the next request
            // dials for real, which is the whole recovery mechanism.
            advance(2);
            assert.equal(remoteHosts.reachability('peer'), null);
            remoteHosts.noteTransportFailure('peer', 'connection_refused');
            assert.equal(heldSlot('peer'), remoteHosts.BACKOFF_LADDER[1], 'a second failure climbs a rung');
        });
    });
});
test('a flapping peer climbs the ladder; only sustained health resets it', async () => {
    const up = http.createServer((req, res) => {
        if (req.url !== '/api/host') {
            res.writeHead(404);
            return res.end();
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ hostId: '11111111-2222-3333-4444-555555555555', label: 'flapper', version: PKG_VERSION, capabilities: {} }));
    });
    closables.push(up);
    const port = await listenHttp(up);
    await withHomeAsync({ remotes: [{ name: 'flapper', url: `http://127.0.0.1:${port}` }] }, async () => {
        await withFakeClock(async (advance) => {
            failAcrossSpan('flapper', 'timeout');
            remoteHosts.noteTransportFailure('flapper', 'timeout');
            assert.equal(heldSlot('flapper'), remoteHosts.BACKOFF_LADDER[1]);
            assert.equal((await remoteHosts.probe('flapper', { force: true })).reachable, true);
            advance(1000);
            assert.equal((await remoteHosts.probe('flapper', { force: true })).reachable, true);
            // Up for one second, then down again: the ladder must remember.
            advance(remoteHosts.DOWN_SPAN_MS);
            failAcrossSpan('flapper', 'timeout');
            assert.equal(heldSlot('flapper'), remoteHosts.BACKOFF_LADDER[2], 'a brief recovery must not forgive the failures');
            assert.equal((await remoteHosts.probe('flapper', { force: true })).reachable, true);
            advance(remoteHosts.STABLE_RESET_MS + 1000);
            assert.equal((await remoteHosts.probe('flapper', { force: true })).reachable, true);
            advance(remoteHosts.DOWN_SPAN_MS);
            failAcrossSpan('flapper', 'timeout');
            assert.equal(heldSlot('flapper'), remoteHosts.BACKOFF_LADDER[0], 'sustained health starts the ladder over');
        });
    });
});
test('a host is marked down only by failures spanning the window with no success between', async (t) => {
    const lines = [];
    t.mock.method(console, 'error', (line) => { lines.push(String(line)); });
    await withHomeAsync({ remotes: [{ name: 'span', url: 'http://127.0.0.1:1/' }] }, async () => {
        await withFakeClock(async (advance) => {
            const isOpen = () => remoteHosts.reachability('span') === null && !remoteHosts.isDown('span');
            // One timeout, then a burst lost together, whatever each one's own limit.
            const burst = Date.now();
            remoteHosts.noteTransportFailure('span', 'timeout', burst);
            assert.ok(isOpen(), 'a single timeout');
            advance(15_000);
            for (let i = 0; i < 5; i++)
                remoteHosts.noteTransportFailure('span', 'timeout', burst);
            assert.ok(isOpen(), 'concurrent failures are one event');
            // A success clears the streak, and an attempt begun before it proves nothing.
            remoteHosts.noteTransportSuccess('span');
            remoteHosts.noteTransportFailure('span', 'timeout', burst);
            advance(1);
            remoteHosts.noteTransportFailure('span', 'timeout');
            advance(remoteHosts.DOWN_SPAN_MS - 1);
            remoteHosts.noteTransportFailure('span', 'timeout');
            assert.ok(isOpen(), 'just short of the span');
            assert.deepEqual(lines, []);
            advance(1);
            remoteHosts.noteTransportFailure('span', 'secret http://host/?token=x');
            assert.equal((0, test_types_js_1.present)(remoteHosts.reachability('span')).reachable, false);
            advance(remoteHosts.BACKOFF_LADDER[0]);
            assert.equal(remoteHosts.reachability('span'), null);
            assert.ok(remoteHosts.isDown('span'), 'an expired slot is not a recovery');
            remoteHosts.noteTransportSuccess('span');
            assert.ok(isOpen());
            assert.deepEqual(lines.map(line => JSON.parse(line.replace(/^\[hosts\] /, ''))), [
                { event: 'host_down', host: 'span', failures: 3, spanMs: 8000, code: 'unreachable' },
                { event: 'host_up', host: 'span', failures: 3, spanMs: 11_000, code: 'unreachable' },
            ]);
        });
    });
});
test('a silent host keeps its last descriptor through a pause, is confirmed down without traffic, and recovers', { timeout: 60_000 }, async () => {
    let silent = false;
    const server = http.createServer((_req, res) => { if (!silent)
        res.end(JSON.stringify({ hostId: 'pausing' })); });
    closables.push(server);
    await withHomeAsync({ remotes: [{ name: 'pausing', url: `http://127.0.0.1:${await listenHttp(server)}` }] }, async () => {
        assert.equal((await remoteHosts.probe('pausing')).reachable, true);
        silent = true;
        const started = Date.now();
        assert.equal((await remoteHosts.probe('pausing', { force: true })).reachable, true, 'one lost probe');
        // No further traffic: the hub confirms on its own.
        while (!remoteHosts.isDown('pausing') && Date.now() - started < 40_000)
            await new Promise(resolve => setTimeout(resolve, 50));
        const took = Date.now() - started;
        assert.ok(took >= remoteHosts.DOWN_SPAN_MS && took < 30_000, `confirmed down after ${took}ms`);
        assert.equal((await remoteHosts.probe('pausing')).reachable, false);
        silent = false;
        assert.equal((await remoteHosts.probe('pausing', { force: true })).reachable, true);
        assert.equal(remoteHosts.isDown('pausing'), false);
    });
});
test('equivalent endpoints share probes, but a credential change retires even a late proxy failure', async () => {
    let calls = 0;
    const server = http.createServer((req, res) => {
        calls++;
        if (req.headers.authorization !== `Bearer ${PEER_TOKEN}`)
            return res.writeHead(401).end();
        res.end(JSON.stringify({ hostId: 'authorized' }));
    });
    closables.push(server);
    const url = `http://127.0.0.1:${await listenHttp(server)}`;
    const original = { name: 'lab', url, token: PEER_TOKEN };
    await withHomeAsync({ remotes: [original] }, async (home) => {
        const old = (0, test_types_js_1.present)(remoteHosts.getRemote('lab'));
        const first = remoteHosts.probe(old);
        writeSettings(home, { remotes: [{ ...original, url: `${url}/ignored`, token: ` ${PEER_TOKEN} ` }] });
        const second = remoteHosts.probe('lab');
        assert.equal((await first).reachable, true);
        assert.equal((await second).reachable, true);
        assert.equal(calls, 1);
        writeSettings(home, { remotes: [{ ...original, token: ECHO_TOKEN }] });
        const denied = await remoteHosts.probe('lab');
        assert.equal(denied.reachable, false);
        assert.equal('error' in denied && denied.error, 'unauthorized');
        writeSettings(home, { remotes: [original] });
        assert.equal((await remoteHosts.probe('lab')).reachable, true);
        failAcrossSpan(old, 'timeout');
        const detached = { ...old, token: ECHO_TOKEN };
        failAcrossSpan(detached, 'timeout');
        assert.equal(remoteHosts.reachability(detached)?.reachable, false);
        assert.equal((await remoteHosts.probe('lab')).reachable, true);
        assert.equal(calls, 3, 'neither a late failure nor a detached object can evict the replacement probe');
    });
});
test('a new SSH destination, bind address, port or deployment starts with a fresh breaker', async (t) => {
    await withHomeAsync({}, async (home) => {
        const ssh = { sshDest: 'first', remotePort: 8123 };
        for (const endpoint of [
            { url: 'http://127.0.0.1:8123' }, ssh, { ...ssh, sshDest: 'second' },
            { ...ssh, sshDest: 'second', remoteHost: '100.64.1.2' },
            { ...ssh, sshDest: 'second', remoteHost: '100.64.1.2', remotePort: 8124 },
            ssh, { ...ssh, deploy: true },
        ]) {
            writeSettings(home, { remotes: [{ name: 'lab', ...endpoint }] });
            assert.equal(remoteHosts.reachability('lab'), null);
            failAcrossSpan('lab', 'timeout');
            assert.equal(heldSlot('lab'), remoteHosts.BACKOFF_LADDER[0]);
        }
        writeSettings(home, { remotes: [] });
        assert.equal(remoteHosts.getRemote('lab'), null);
        writeSettings(home, { remotes: [{ name: 'lab', ...ssh, deploy: true }] });
        assert.equal(remoteHosts.reachability('lab'), null);
        // Keep old connections alive after unlink, and deliver the old child's
        // exit after replacement. Real ssh can drain or exit in either order.
        const sockets = [];
        const point = (sshDest, deploy = false) => writeSettings(home, { remotes: [{ name: 'lab', ...ssh, sshDest, deploy }] });
        let fail = false;
        t.mock.method(childProcess, 'spawn', (_command, args) => {
            const child = new node_events_1.EventEmitter();
            const dest = args.at(-1);
            if (fail)
                process.nextTick(() => child.emit('exit', 255));
            else {
                const server = http.createServer((_req, res) => res.end(dest));
                sockets.push(server);
                server.listen(remoteHosts.socketPathFor('lab'));
            }
            return Object.assign(child, {
                stderr: new node_stream_1.PassThrough(),
                kill: () => process.nextTick(() => child.emit('exit', null, 'SIGTERM')),
            });
        });
        const readPeer = async () => {
            const req = await remoteHosts.request('lab');
            const response = node_events_1.EventEmitter.once(req, 'response');
            req.end();
            const [res] = await response;
            assert.ok(res instanceof http.IncomingMessage);
            let body = '';
            for await (const chunk of res)
                body += chunk;
            return body;
        };
        try {
            point('first');
            assert.equal(await readPeer(), 'first');
            point('second', true);
            assert.equal(remoteHosts.isAwake('lab'), false, 'the old forward cannot wake a different satellite');
            point('first');
            const opening = remoteHosts.request('lab').then(req => {
                req.on('error', () => { });
                req.destroy();
            });
            point('second');
            const next = readPeer();
            await assert.rejects(opening, /ssh_failed/, 'a closed forward cannot open a request on the replacement socket');
            assert.equal(await next, 'second', 'an idle keep-alive connection must not follow the alias');
            await withFakeClock(async (advance) => {
                fail = true;
                point('third');
                await assert.rejects(readPeer(), /ssh_failed/);
                advance(remoteHosts.BACKOFF_LADDER[0] + 1);
                fail = false;
                assert.equal(await readPeer(), 'third', 'the closed child exit does not add a failure');
                fail = true;
                point('fourth');
                await assert.rejects(readPeer(), /ssh_failed/);
                point('fifth');
                await assert.rejects(readPeer(), /ssh_failed/);
                advance(remoteHosts.BACKOFF_LADDER[0] + 1);
                fail = false;
                assert.equal(await readPeer(), 'fifth', 'a different destination restarts the forward ladder');
            });
        }
        finally {
            remoteHosts.shutdown();
            for (const server of sockets) {
                server.closeAllConnections();
                server.close();
            }
        }
    });
});
test('repointing an alias retires warm and pending descriptors for listing, routing and form admission', { timeout: 15_000 }, async () => {
    const home = makeHome();
    const token = 'RepointFormToken000001';
    let hold = false;
    const capable = JSON.stringify({ hostId: 'A', capabilities: { pageFormsV2: true } });
    const formCalls = [];
    const a = http.createServer((req, res) => {
        if (req.url === `/api/page-forms/${token}`)
            formCalls.push('A');
        if (!hold || req.url !== '/api/host')
            res.end(capable);
    });
    const b = http.createServer((req, res) => {
        if (req.url === `/api/page-forms/${token}`)
            formCalls.push('B');
        res.end(JSON.stringify({ hostId: 'B', capabilities: {} }));
    });
    closables.push(a, b);
    const portA = await listenHttp(a);
    const portB = await listenHttp(b);
    const point = (port) => writeSettings(home, { remotes: [{ name: 'lab', url: `http://127.0.0.1:${port}` }] });
    point(portA);
    const { base } = await boot(home);
    const listed = async () => {
        const rows = (0, test_types_js_1.records)((0, test_types_js_1.record)(await (await fetch(`${base}/api/hosts`)).json()).hosts);
        return (0, test_types_js_1.present)(rows.find(row => row.name === 'lab'));
    };
    const post = (route, body) => fetch(`${base}/api/${route}`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'X-Pi-Dish-Form-Client': 'cli' },
        body: JSON.stringify(body),
    });
    const register = () => post('fleet-artifacts', { token, kind: 'page', hostId: 'A' });
    assert.equal((await listed()).hostId, 'A');
    assert.equal((await register()).status, 200);
    point(portB);
    assert.equal((await listed()).hostId, 'B');
    assert.equal((0, test_types_js_1.record)(await (await fetch(`${base}/hosts/lab/api/host`)).json()).hostId, 'B');
    assert.equal((await register()).status, 404, 'B cannot be recorded as A');
    hold = true;
    point(portA);
    const pending = node_events_1.EventEmitter.once(a, 'request');
    const earlier = listed();
    const [, held] = await pending;
    assert.ok(held instanceof http.ServerResponse);
    point(portB);
    try {
        assert.equal((await listed()).hostId, 'B', 'B does not join the held probe of A');
    }
    finally {
        held.end(capable);
    }
    assert.equal((await earlier).hostId, 'B', 'the older fleet response cannot publish A');
    assert.equal((await listed()).hostId, 'B');
    const answer = await post(`page-forms/${token}`, { answers: {} });
    assert.equal(answer.status, 404);
    assert.match(String((0, test_types_js_1.record)(await answer.json()).error), /cannot take form answers/);
    assert.deepEqual(formCalls, []);
    point(portA);
    const probing = node_events_1.EventEmitter.once(a, 'request');
    const submitting = post(`page-forms/${token}`, { answers: {} });
    const [req, probe] = await probing;
    assert.equal(req.url, '/api/host');
    point(portB);
    probe.end(capable);
    assert.equal((await submitting).status, 502);
    assert.deepEqual(formCalls, [], 'neither host receives an answer admitted against a retired endpoint');
});
// --- fleet over real servers ---------------------------------------------
let hub; // no token: the everyday loopback/tailnet posture
let peer;
let echo; // in-process reflector, registered as a second remote
let echoPort = 0;
let downPort = 0; // nothing listens here
let echoUpgrade = null;
const echoUrls = [];
test('boot a peer, an echo peer and a hub that knows about them', async () => {
    const peerHome = makeHome();
    writeFixtureSession(peerHome);
    fs.writeFileSync(path.join(peerHome, '.pi', 'dish', 'token'), `${PEER_TOKEN}\n`);
    writeSettings(peerHome, { hostLabel: 'tycho' });
    peer = await boot(peerHome, { PI_DISH_TERMINAL: '1' });
    const echoServer = http.createServer((req, res) => {
        if (req.url === '/api/host') {
            res.writeHead(200, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({
                hostId: '11111111-1111-4111-8111-111111111111',
                label: 'echo', version: '9.9.9', capabilities: { sessions: true, terminal: true },
            }));
        }
        echoUrls.push(req.url);
        const chunks = [];
        req.on('data', (chunk) => { chunks.push(chunk); });
        req.on('end', () => {
            const bytes = Buffer.concat(chunks);
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ url: req.url, method: req.method, headers: req.headers, body: bytes.toString('utf8'), raw: bytes.toString('base64') }));
        });
    });
    // Records a terminal handshake's headers, then refuses it.
    echoServer.on('upgrade', (req, socket) => {
        echoUpgrade = { url: req.url, headers: req.headers };
        socket.end('HTTP/1.1 418 Teapot\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
    });
    closables.push(echoServer);
    echoPort = await listenHttp(echoServer);
    echo = echoServer;
    downPort = (await reserveRefusedPort()).port;
    const hubHome = makeHome();
    writeSettings(hubHome, {
        hostLabel: 'hub',
        remotes: [
            { name: 'peer', url: `http://127.0.0.1:${peer.port}`, token: PEER_TOKEN },
            { name: 'echo', url: `http://127.0.0.1:${echoPort}`, token: ECHO_TOKEN },
            { name: 'down', url: `http://127.0.0.1:${downPort}` },
        ],
    });
    hub = await boot(hubHome);
});
test('GET /api/hosts lists self first, then every configured remote', async () => {
    const started = Date.now();
    const responseBody = (0, test_types_js_1.record)(await (await fetch(`${hub.base}/api/hosts`)).json());
    const hosts = (0, test_types_js_1.records)(responseBody.hosts);
    assert.ok(Date.now() - started < 3500, 'the fleet list must not wait on a dead peer');
    const self = (0, test_types_js_1.present)(hosts[0]);
    assert.equal(self.self, true);
    assert.equal(self.name, null);
    assert.equal(self.base, '');
    assert.equal(self.reachable, true);
    assert.match(String(self.hostId), UUID_RE);
    assert.equal(self.label, 'hub');
    assert.equal(self.version, PKG_VERSION);
    assert.equal((0, test_types_js_1.record)(self.capabilities).sessions, true);
    assert.deepEqual(hosts.slice(1).map(host => host.name), ['peer', 'echo', 'down']);
    const peerDescriptor = (0, test_types_js_1.record)(await (await fetch(`${peer.base}/api/host`)).json());
    const entry = (0, test_types_js_1.present)(hosts.find(host => host.name === 'peer'));
    assert.equal(entry.base, '/hosts/peer');
    assert.equal(entry.kind, 'direct');
    assert.equal(entry.reachable, true);
    assert.equal(entry.hostId, peerDescriptor.hostId);
    assert.notEqual(entry.hostId, self.hostId);
    assert.equal(entry.label, 'tycho');
    assert.equal(entry.version, PKG_VERSION);
    assert.deepEqual(entry.capabilities, peerDescriptor.capabilities);
    assert.equal(entry.error, undefined);
    // An unreachable peer is reported, with a classified reason and no raw
    // socket/ssh text.
    const down = (0, test_types_js_1.present)(hosts.find(host => host.name === 'down'));
    assert.equal(down.reachable, false);
    assert.equal(down.unconfirmed, true, 'one failure right after boot is not down');
    assert.equal(down.hostId, undefined);
    assert.match(String(down.error), /^[a-z_]+$/);
    assert.equal(down.error, 'connection_refused');
});
test('the proxy reaches the peer with the peer\'s own credential', async () => {
    // The peer is closed to anyone who does not hold its token…
    const direct = await fetch(`${peer.base}/api/sessions`);
    assert.equal(direct.status, 401);
    // …and the hub, holding it, re-serves the peer's sessions under /hosts.
    const proxied = await fetch(`${hub.base}/hosts/peer/api/sessions`);
    assert.equal(proxied.status, 200);
    const body = (0, test_types_js_1.record)(await proxied.json());
    assert.ok((0, test_types_js_1.records)(body.previous).some(session => session.id === PEER_SESSION_ID), 'the peer\'s fixture session should be listed');
    // The peer's own session list is what came back, not the hub's (empty) one.
    const local = (0, test_types_js_1.record)(await (await fetch(`${hub.base}/api/sessions`)).json());
    assert.equal((0, test_types_js_1.records)(local.previous).some(session => session.id === PEER_SESSION_ID), false);
    // Sub-paths and query strings survive the hop.
    const messages = await fetch(`${hub.base}/hosts/peer/api/sessions/${PEER_SESSION_ID}/messages?limit=1`);
    assert.equal(messages.status, 200);
    const page = (0, test_types_js_1.record)(await messages.json());
    assert.equal((0, test_types_js_1.records)(page.messages).length, 1);
});
test('proxied ?view=client projection works end-to-end through /hosts/peer while preserving legacy default shape', async () => {
    const relayTrimId = '2026-12-08T01-00-00-relaytr1';
    const relayFile = path.join(peer.home, '.pi', 'agent', 'sessions', '--tmp--', `${relayTrimId}.jsonl`);
    const longPeerOutput = Array.from({ length: 90 }, (_, i) => `peer-output-${i}: ${'q'.repeat(40)}`).join('\n');
    fs.mkdirSync(path.dirname(relayFile), { recursive: true });
    fs.writeFileSync(relayFile, [
        { type: 'session', version: 3, id: relayTrimId, cwd: '/tmp', timestamp: '2026-12-08T01:00:00.000Z' },
        {
            type: 'message', id: 'peer-a1', timestamp: '2026-12-08T01:00:01.000Z',
            message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm', thinkingSignature: 'sig-peer' }, { type: 'toolCall', id: 'c1', name: 'read', arguments: { path: 'a.ts' }, partialJson: '{}' }] },
        },
        {
            type: 'message', id: 'peer-r1', timestamp: '2026-12-08T01:00:02.000Z',
            message: { role: 'toolResult', toolCallId: 'c1', toolName: 'read', content: [{ type: 'text', text: 'peer file text' }], details: { raw: 'drop-on-client' } },
        },
        {
            type: 'message', id: 'peer-r2', timestamp: '2026-12-08T01:00:03.000Z',
            message: { role: 'toolResult', toolCallId: 'c2', toolName: 'bash', content: [{ type: 'text', text: longPeerOutput }] },
        },
    ].map(e => JSON.stringify(e)).join('\n') + '\n');
    try {
        // Old client through relay (no view=client): full unprojected shape.
        const fullPage = (0, test_types_js_1.record)(await (await fetch(`${hub.base}/hosts/peer/api/sessions/${relayTrimId}/messages?limit=10`)).json());
        assert.equal(fullPage.view, undefined);
        assert.equal((0, test_types_js_1.records)((0, test_types_js_1.present)((0, test_types_js_1.records)(fullPage.messages)[0]).content)[0]?.thinkingSignature, 'sig-peer');
        assert.equal((0, test_types_js_1.record)((0, test_types_js_1.present)((0, test_types_js_1.records)(fullPage.messages)[1]).details).raw, 'drop-on-client');
        // New client through relay (?view=client): confirmed projection strips signatures/partialJson/unused details.
        const clientPage = (0, test_types_js_1.record)(await (await fetch(`${hub.base}/hosts/peer/api/sessions/${relayTrimId}/messages?limit=10&view=client`)).json());
        assert.equal(clientPage.view, 'client');
        const asstBlocks = (0, test_types_js_1.records)((0, test_types_js_1.present)((0, test_types_js_1.records)(clientPage.messages)[0]).content);
        assert.equal(asstBlocks[0]?.thinkingSignature, undefined);
        assert.equal(asstBlocks[1]?.partialJson, undefined);
        const resultRow = (0, test_types_js_1.present)((0, test_types_js_1.records)(clientPage.messages)[1]);
        assert.equal(resultRow.details, undefined);
        assert.equal((0, test_types_js_1.records)(resultRow.content)[0]?.text, 'peer file text');
        // Capped page and the browser's one-message full read both cross the relay unchanged.
        const cappedPage = (0, test_types_js_1.record)(await (await fetch(`${hub.base}/hosts/peer/api/sessions/${relayTrimId}/messages?limit=10&view=client&outputCap=1`)).json());
        const capped = (0, test_types_js_1.present)((0, test_types_js_1.records)(cappedPage.messages)[2]);
        assert.deepEqual(capped.outputCap, { lines: 90, chars: longPeerOutput.length });
        assert.equal(String((0, test_types_js_1.records)(capped.content)[0]?.text).length, 2048);
        const fullRead = (0, test_types_js_1.record)(await (await fetch(`${hub.base}/hosts/peer/api/sessions/${relayTrimId}/messages?limit=1&before=3&view=client`)).json());
        assert.deepEqual((0, test_types_js_1.records)(fullRead.messages).map(m => [m.id, (0, test_types_js_1.records)(m.content)[0]?.text, m.outputCap]), [['peer-r2', longPeerOutput, undefined]]);
    }
    finally {
        fs.rmSync(relayFile, { force: true });
    }
});
test('a proxied upload outlasting the first-response timer streams into the peer\'s session uploads', async () => {
    // Eleven chunks 1.1s apart, ~11s of real time (the timer runs in the hub child
    // process, out of reach of fake clocks): the peer answers only after the last
    // byte, past the hub's 10s first-response timer, which body progress must keep restarting.
    const chunks = Array.from({ length: 11 }, (_, index) => `line ${index}\n`);
    const content = chunks.join('');
    const reply = await new Promise((resolve, reject) => {
        const req = http.request(`${hub.base}/hosts/peer/api/sessions/${PEER_SESSION_ID}/uploads?name=${encodeURIComponent('../notes v1.txt')}&type=text%2Fplain`, {
            method: 'POST', headers: { 'content-type': 'application/octet-stream', 'content-length': Buffer.byteLength(content) },
        }, (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => { body += chunk; });
            res.on('end', () => resolve({ status: res.statusCode || 0, body }));
        });
        req.on('error', reject);
        let sent = 0;
        const next = () => {
            req.write(chunks[sent++]);
            if (sent === chunks.length)
                req.end();
            else
                setTimeout(next, 1100);
        };
        next();
    });
    assert.equal(reply.status, 200, reply.body);
    const stored = (0, test_types_js_1.record)(JSON.parse(reply.body));
    const uploads = path.join(peer.home, '.pi', 'dish', 'uploads', `pi-${PEER_SESSION_ID}`);
    assert.equal(path.dirname(path.dirname(String(stored.path))), uploads);
    assert.equal(path.basename(String(stored.path)), 'notes v1.txt');
    assert.equal(fs.readFileSync(String(stored.path), 'utf8'), content);
    assert.equal(stored.reference, `[Attached file: ${String(stored.path)} (original name "../notes v1.txt", text/plain, ${content.length} B)]`);
});
// The hub's own cookies and auth-proxy identity, which a peer must never see.
const HUB_IDENTITY_HEADERS = {
    Authorization: 'Bearer caller-secret',
    Origin: 'https://dash.example',
    Cookie: 'CF_Authorization=hub-session-jwt',
    'Cf-Access-Jwt-Assertion': 'hub-session-jwt',
    'Cf-Access-Authenticated-User-Email': 'owner@example.com',
    'Cf-Connecting-Ip': '203.0.113.7',
    'X-Forwarded-For': '203.0.113.7',
    'X-Forwarded-Host': 'dash.example',
    'X-Forwarded-Proto': 'https',
    'X-Real-Ip': '203.0.113.7',
    'X-Custom': 'dropped',
};
test('proxied requests carry the peer token and only allowlisted caller headers', async () => {
    const body = JSON.stringify({ message: 'hello from the hub' });
    const res = await fetch(`${hub.base}/hosts/echo/api/sessions/abc/prompt?x=1`, {
        method: 'POST',
        headers: {
            ...HUB_IDENTITY_HEADERS,
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'Accept-Encoding': 'identity',
            'If-None-Match': '"etag-1"',
            'X-Pi-Dish-Private-Unlock': 'peer-unlock-token',
            'X-Pi-Dish-Client': '1',
            'X-Pi-Dish-Session-Id': 'caller-session',
        },
        body,
    });
    assert.equal(res.status, 200);
    const seen = (0, test_types_js_1.record)(await res.json());
    assert.equal(seen.method, 'POST');
    assert.equal(seen.url, '/api/sessions/abc/prompt?x=1');
    const { host, connection, ...headers } = (0, test_types_js_1.record)(seen.headers);
    assert.equal(host, `127.0.0.1:${echoPort}`);
    assert.ok(connection === undefined || connection === 'keep-alive' || connection === 'close', String(connection));
    assert.deepEqual(headers, {
        accept: 'application/json',
        'accept-encoding': 'identity',
        authorization: `Bearer ${ECHO_TOKEN}`,
        'content-length': String(Buffer.byteLength(body)),
        'content-type': 'application/json',
        'if-none-match': '"etag-1"',
        'x-pi-dish-client': '1',
        'x-pi-dish-private-unlock': 'peer-unlock-token',
        'x-pi-dish-session-id': 'caller-session',
    });
    // The body reached the peer as bytes: nothing parsed or re-serialized it.
    assert.equal(seen.body, body);
});
test('a compressed request body reaches the peer with its Content-Encoding', async () => {
    const body = JSON.stringify({ message: 'compressed hello' });
    const res = await fetch(`${hub.base}/hosts/echo/api/sessions/abc/prompt`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }, body: zlib.gzipSync(body),
    });
    const seen = (0, test_types_js_1.record)(await res.json());
    assert.equal((0, test_types_js_1.record)(seen.headers)['content-encoding'], 'gzip');
    assert.equal(zlib.gunzipSync(Buffer.from(String(seen.raw), 'base64')).toString('utf8'), body);
});
/** A WebSocket handshake through `base`; resolves the status the client sees. */
function upgradeThrough(base, pathAndQuery, headers = {}) {
    return new Promise((resolve, reject) => {
        const url = new URL(base + pathAndQuery);
        const req = http.request({
            hostname: url.hostname, port: url.port, path: url.pathname + url.search,
            headers: {
                Connection: 'Upgrade', Upgrade: 'websocket',
                'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': Buffer.from('0123456789abcdef').toString('base64'),
                ...headers,
            },
        });
        req.on('response', response => { response.resume(); resolve(response.statusCode ?? 0); });
        req.on('upgrade', (_response, socket) => { socket.destroy(); resolve(101); });
        req.on('error', reject);
        req.end();
    });
}
test('a proxied terminal handshake carries only the WebSocket headers, the peer unlock and the peer token', async () => {
    echoUpgrade = null;
    // The hub's own page opens it (a cross-site Origin is refused at the hub); the peer still sees none.
    const status = await upgradeThrough(hub.base, '/hosts/echo/api/sessions/abc/terminal?privateUnlock=peer-unlock-token', { ...HUB_IDENTITY_HEADERS, Origin: hub.base, 'X-Pi-Dish-Private-Unlock': 'peer-unlock-token' });
    assert.equal(status, 418);
    const { host, ...headers } = (0, test_types_js_1.record)((0, test_types_js_1.present)(echoUpgrade).headers);
    assert.equal(host, `127.0.0.1:${echoPort}`);
    assert.deepEqual(headers, {
        authorization: `Bearer ${ECHO_TOKEN}`,
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-key': Buffer.from('0123456789abcdef').toString('base64'),
        'sec-websocket-version': '13',
        'x-pi-dish-private-unlock': 'peer-unlock-token',
    });
});
test('a gated hub strips every ticket it minted, whatever its purpose, from session SSE, CU SSE and terminal URLs, keeping the peer\'s', async () => {
    const home = makeHome();
    writeSettings(home, { remotes: [{ name: 'echo', url: `http://127.0.0.1:${echoPort}`, token: ECHO_TOKEN }] });
    fs.writeFileSync(path.join(home, '.pi', 'dish', 'token'), `${HUB_TOKEN}\n`);
    const gated = await boot(home);
    const mint = async (purpose) => String((0, test_types_js_1.record)(await (await fetch(`${gated.base}/api/auth/ticket`, {
        method: 'POST', headers: { Authorization: `Bearer ${HUB_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ purpose }),
    })).json()).ticket);
    const stream = await mint('stream');
    const terminal = await mint('terminal');
    echoUrls.length = 0;
    await (await fetch(`${gated.base}/hosts/echo/api/sessions/abc/stream?privateUnlock=U&ticket=${stream}&delta=1`)).arrayBuffer();
    await (await fetch(`${gated.base}/hosts/echo/api/cu/stream?ticket=${stream}&privateUnlock=U`)).arrayBuffer();
    // A live ticket minted for the other purpose is still the hub's own credential.
    await (await fetch(`${gated.base}/hosts/echo/api/sessions/abc/stream?ticket=${terminal}&delta=1`, {
        headers: { Authorization: `Bearer ${HUB_TOKEN}` },
    })).arrayBuffer();
    assert.deepEqual(echoUrls, ['/api/sessions/abc/stream?privateUnlock=U&delta=1', '/api/cu/stream?privateUnlock=U', '/api/sessions/abc/stream?delta=1']);
    echoUpgrade = null;
    assert.equal(await upgradeThrough(gated.base, `/hosts/echo/api/sessions/abc/terminal?ticket=${terminal}&privateUnlock=U&ticket=${stream}&ticket=peer-ticket`), 418);
    assert.equal((0, test_types_js_1.present)(echoUpgrade).url, '/api/sessions/abc/terminal?privateUnlock=U&ticket=peer-ticket');
});
test('unknown and malformed host names are bare 404s; peer statuses pass through', async () => {
    for (const name of ['nobody', 'PEER', '-peer', 'peer.evil', 'x'.repeat(40)]) {
        const res = await fetch(`${hub.base}/hosts/${name}/api/sessions`);
        assert.equal(res.status, 404, name);
        assert.equal((await res.text()).includes('Cannot GET'), false, 'the fleet map is not a discovery surface');
    }
    // Encoded traversal never resolves to a configured name either.
    assert.equal((await fetch(`${hub.base}/hosts/..%2Fpeer/api/sessions`)).status, 404);
    // A route the peer doesn't have answers with the *peer's* 404, not the hub's.
    const missing = await fetch(`${hub.base}/hosts/peer/api/definitely-not-a-route`);
    assert.equal(missing.status, 404);
    assert.match(await missing.text(), /Cannot GET/);
    // A validation error keeps the peer's status and body.
    const bad = await fetch(`${hub.base}/hosts/peer/api/usage-summary?days=nonsense`);
    assert.equal(bad.status, 400);
    assert.match(String((0, test_types_js_1.record)(await bad.json()).error), /days must be/);
});
test('a proxied event stream arrives identity-encoded and unbuffered', async () => {
    const res = await fetch(`${hub.base}/hosts/peer/api/sessions/nope/stream`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/);
    // The peer excluded it from compression; the hub must not add any of its
    // own (the /hosts/* compression exclusion), or SSE buffers.
    assert.equal(res.headers.get('content-encoding'), null);
    assert.match(await res.text(), /stream_error/);
});
test('an unreachable peer fails fast instead of hanging', async () => {
    const started = Date.now();
    const res = await fetch(`${hub.base}/hosts/down/api/sessions`);
    assert.equal(res.status, 502);
    assert.ok(Date.now() - started < 5000, 'a refused connection must not wait on a timeout');
    const body = (0, test_types_js_1.record)(await res.json());
    assert.match(String(body.error), /down/);
    assert.equal(body.reason, 'connection_refused');
});
test('a proxied terminal upgrade is spliced through to the peer', async (t) => {
    const capabilities = (0, test_types_js_1.record)((0, test_types_js_1.record)(await (await fetch(`${peer.base}/api/host`)).json()).capabilities);
    if (!capabilities.terminal)
        return t.skip('node-pty unavailable on the peer');
    // The hub itself has no terminal: a proxied PTY lives on the peer.
    const hubCapabilities = (0, test_types_js_1.record)((0, test_types_js_1.record)(await (await fetch(`${hub.base}/api/host`)).json()).capabilities);
    assert.equal('terminal' in hubCapabilities, false);
    const upgrade = (urlString, headers = {}) => new Promise((resolve, reject) => {
        const url = new URL(urlString);
        const req = http.request({
            hostname: url.hostname, port: url.port, path: url.pathname + url.search,
            headers: {
                Connection: 'Upgrade', Upgrade: 'websocket',
                'Sec-WebSocket-Version': '13',
                'Sec-WebSocket-Key': Buffer.from('0123456789abcdef').toString('base64'),
                ...headers,
            },
        });
        req.on('response', response => { response.resume(); resolve(response.statusCode ?? 0); });
        req.on('upgrade', (_response, socket) => { socket.destroy(); resolve(101); });
        req.on('error', reject);
        req.end();
    });
    // The peer answers 404 for a session it doesn't know — which is proof the
    // handshake reached the peer's own terminal handler through the splice.
    assert.equal(await upgrade(`${hub.base}/hosts/peer/api/sessions/nope/terminal`), 404);
    // A known session upgrades all the way to 101.
    assert.equal(await upgrade(`${hub.base}/hosts/peer/api/sessions/${PEER_SESSION_ID}/terminal`), 101);
    // Unknown host names never open a socket.
    assert.equal(await upgrade(`${hub.base}/hosts/nobody/api/sessions/nope/terminal`), 404);
});
// --- ssh transport --------------------------------------------------------
/** A PATH whose `ssh` is test/fixtures/fake-ssh.js. */
function fakeSshPath() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-fleet-bin-'));
    const script = `#!/bin/sh\nexec ${process.execPath} ${path.join(__dirname, 'fixtures', 'fake-ssh.js')} "$@"\n`;
    fs.writeFileSync(path.join(dir, 'ssh'), script, { mode: 0o755 });
    return `${dir}:${process.env.PATH}`;
}
test('repointing a live SSH alias probes and routes through the new forward', async () => {
    const a = http.createServer((_req, res) => res.end(JSON.stringify({ hostId: 'first' })));
    const b = http.createServer((_req, res) => res.end(JSON.stringify({ hostId: 'second' })));
    closables.push(a, b);
    const ports = [await listenHttp(a), await listenHttp(b)];
    const home = makeHome();
    const tunnel = await boot(home, { PATH: fakeSshPath() });
    try {
        for (const [index, hostId] of ['first', 'second'].entries()) {
            writeSettings(home, { remotes: [{ name: 'work', sshDest: 'user@box', remotePort: ports[index] }] });
            const body = (0, test_types_js_1.record)(await (await fetch(`${tunnel.base}/api/hosts`)).json());
            assert.equal((0, test_types_js_1.records)(body.hosts).find(row => row.name === 'work')?.hostId, hostId);
            const routed = await fetch(`${tunnel.base}/hosts/work/api/host`);
            assert.equal((0, test_types_js_1.record)(await routed.json()).hostId, hostId);
        }
    }
    finally {
        const exited = node_events_1.EventEmitter.once(tunnel.child, 'exit');
        tunnel.child.kill('SIGTERM');
        await exited;
    }
});
const shutdownSignals = [['SIGTERM', 143], ['SIGINT', 130]];
for (const [signal, exitCode] of shutdownSignals) {
    test(`the ssh transport forwards through a socket and cleans up on ${signal}`, async () => {
        const home = makeHome();
        writeSettings(home, {
            // remotePort is the peer's port on the far side of the (fake) hop.
            remotes: [{ name: 'work', sshDest: 'user@box', remotePort: peer.port, token: PEER_TOKEN }],
        });
        const sshHub = await boot(home, { PATH: fakeSshPath() });
        const socketPath = path.join(home, '.pi', 'dish', 'run', 'work.sock');
        // Forwards are lazy: nothing is spawned until the first request needs one.
        assert.equal(fs.existsSync(socketPath), false);
        const hostBody = (0, test_types_js_1.record)(await (await fetch(`${sshHub.base}/api/hosts`)).json());
        const hosts = (0, test_types_js_1.records)(hostBody.hosts);
        const work = (0, test_types_js_1.present)(hosts.find(host => host.name === 'work'));
        assert.equal(work.kind, 'ssh');
        assert.equal(work.reachable, true);
        assert.equal(work.label, 'tycho');
        assert.ok(fs.existsSync(socketPath), 'the forward listens on the per-remote socket');
        assert.equal(fs.statSync(path.dirname(socketPath)).mode & 0o777, 0o700, 'the run dir is not readable by other users');
        const proxied = await fetch(`${sshHub.base}/hosts/work/api/sessions`);
        assert.equal(proxied.status, 200);
        assert.ok((0, test_types_js_1.records)((0, test_types_js_1.record)(await proxied.json()).previous).some(session => session.id === PEER_SESSION_ID));
        // The forward is a child of the server and goes down with it.
        const exited = new Promise(resolve => sshHub.child.once('exit', code => resolve(code)));
        sshHub.child.kill(signal);
        assert.equal(await exited, exitCode);
        const deadline = Date.now() + 5000;
        while (fs.existsSync(socketPath) && Date.now() < deadline)
            await new Promise((r) => setTimeout(r, 50));
        assert.equal(fs.existsSync(socketPath), false, 'the ssh child must not outlive the server');
    });
}
test('a failing ssh forward is reported as a class, never as its stderr', async () => {
    const home = makeHome();
    writeSettings(home, { remotes: [{ name: 'work', sshDest: 'user@box' }] });
    const sshHub = await boot(home, { PATH: fakeSshPath(), PI_DISH_FAKE_SSH_FAIL: '1' });
    const hostBody = (0, test_types_js_1.record)(await (await fetch(`${sshHub.base}/api/hosts`)).json());
    const hosts = (0, test_types_js_1.records)(hostBody.hosts);
    const work = (0, test_types_js_1.present)(hosts.find(host => host.name === 'work'));
    assert.equal(work.reachable, false);
    assert.equal(work.unconfirmed, true);
    assert.equal(work.error, 'ssh_auth_failed');
    const proxied = await fetch(`${sshHub.base}/hosts/work/api/sessions`);
    assert.equal(proxied.status, 502);
    const body = (0, test_types_js_1.record)(await proxied.json());
    assert.equal(/publickey|Permission denied/.test(JSON.stringify(body)), false);
});
test('a probe whose deadline passes before a slow forward opens neither throws nor leaks an error', async () => {
    const home = makeHome();
    // Nothing is ever sent: both requests are destroyed before the splice dials.
    writeSettings(home, { remotes: [{ name: 'slow', sshDest: 'slow', remotePort: 9 }] });
    const previous = { HOME: process.env.HOME, PATH: process.env.PATH, delay: process.env.PI_DISH_FAKE_SSH_LISTEN_DELAY_MS };
    // The forward socket appears after the 2.5s probe deadline but within the 8s forward deadline.
    Object.assign(process.env, { HOME: home, PATH: fakeSshPath(), PI_DISH_FAKE_SSH_LISTEN_DELAY_MS: '3500' });
    try {
        const result = await remoteHosts.probe('slow', { force: true });
        assert.deepEqual([result.reachable, 'error' in result && result.error], [false, 'timeout']);
        // The late request is destroyed as soon as the forward opens; an 'error'
        // with no listener there would crash this process (it once crashed hubs).
        const late = await remoteHosts.request('slow');
        late.on('error', () => { });
        late.destroy();
        await new Promise(resolve => setImmediate(resolve));
    }
    finally {
        remoteHosts.shutdown();
        process.env.HOME = previous.HOME;
        process.env.PATH = previous.PATH;
        if (previous.delay === undefined)
            delete process.env.PI_DISH_FAKE_SSH_LISTEN_DELAY_MS;
        else
            process.env.PI_DISH_FAKE_SSH_LISTEN_DELAY_MS = previous.delay;
    }
});
/** Polls the hub until its `name` remote is reachable; returns that host row. */
async function reachableRemote(hub, name, timeoutMs = 60_000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const hosts = (0, test_types_js_1.records)((0, test_types_js_1.record)(await (await fetch(`${hub.base}/api/hosts`)).json()).hosts);
        const row = hosts.find(host => host.name === name);
        if (row?.reachable === true)
            return row;
        if (Date.now() > deadline)
            throw new Error(`remote ${name} never became reachable: ${JSON.stringify(row)}`);
        await new Promise(resolve => setTimeout(resolve, 500));
    }
}
test('a deployed host is uploaded once, gated by its session token and ends with the hub', async (t) => {
    if ((0, node_child_process_1.spawnSync)('tmux', ['-V']).status !== 0)
        return t.skip('tmux is not installed');
    const home = makeHome();
    const phone = makeHome();
    writeSettings(phone, { hostLabel: 'fakephone' });
    // Outside the kernel's ephemeral range: a port the far host binds seconds from
    // now must not be handed meanwhile to another suite's port-0 probe.
    let phonePort = 0;
    while (!phonePort) {
        const candidate = 20_000 + Math.floor(Math.random() * 10_000);
        const probe = net.createServer();
        if (await new Promise(resolve => { probe.once('error', () => resolve(false)); probe.listen(candidate, '127.0.0.1', () => resolve(true)); }))
            phonePort = candidate;
        await new Promise(resolve => probe.close(() => resolve()));
    }
    writeSettings(home, { remotes: [{ name: 'phone', sshDest: 'phone', deploy: true, remotePort: phonePort }] });
    const sshLog = path.join(home, 'ssh.log');
    const env = { PATH: fakeSshPath(), PI_DISH_FAKE_SSH_HOME: phone, PI_DISH_FAKE_SSH_LOG: sshLog };
    const hub = await boot(home, env);
    const row = await reachableRemote(hub, 'phone');
    assert.equal(row.label, 'fakephone');
    const hostDir = path.join(phone, '.pi', 'dish', 'host');
    const bundles = fs.readdirSync(hostDir).filter(name => /^[0-9a-f]{24}$/.test(name));
    assert.equal(bundles.length, 1);
    assert.ok(fs.existsSync(path.join(hostDir, bundles[0], '.complete')));
    assert.equal(fs.readFileSync(path.join(phone, '.pi', 'dish', 'vapid.json'), 'utf8'), fs.readFileSync(path.join(home, '.pi', 'dish', 'vapid.json'), 'utf8'), 'the far side signs pushes with the hub key');
    assert.equal(fs.realpathSync(path.join(phone, '.pi', 'agent', 'extensions', 'pi-dish-bridge')), fs.realpathSync(path.join(hostDir, bundles[0], 'extensions', 'pi-dish-bridge')), 'pi discovers the bundled bridge');
    // Anything else on the far machine's loopback (another Android app) is refused.
    assert.equal((await fetch(`http://127.0.0.1:${phonePort}/api/sessions`)).status, 401);
    assert.equal((await fetch(`${hub.base}/hosts/phone/api/sessions`)).status, 200);
    // The host lives exactly as long as the hub's ssh session.
    const hostPid = Number(fs.readFileSync(path.join(hostDir, 'host.pid'), 'utf8'));
    const exited = new Promise(resolve => hub.child.once('exit', () => resolve()));
    hub.child.kill('SIGTERM');
    await exited;
    const deadline = Date.now() + 10_000;
    while (fs.existsSync(`/proc/${hostPid}`) && Date.now() < deadline)
        await new Promise((r) => setTimeout(r, 100));
    assert.equal(fs.existsSync(`/proc/${hostPid}`), false, 'the deployed host must not outlive its ssh session');
    // A new hub session restarts it without uploading the unchanged bundle again.
    const again = await boot(home, env);
    await reachableRemote(again, 'phone');
    const uploads = fs.readFileSync(sshLog, 'utf8').split('\n').filter(line => line.includes('.incoming-'));
    assert.equal(uploads.length, 1);
});
/**
 * A PATH whose `ssh` listens on the requested `-L` unix socket, splices to the
 * local test HTTP server and announces readiness like a deployed pi-dish host.
 */
function fakeDeployedSshPath() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-deploy-ssh-bin-'));
    const helper = path.join(dir, 'fake-deploy-ssh.js');
    fs.writeFileSync(helper, [
        'const fs = require("node:fs");',
        'const net = require("node:net");',
        'const args = process.argv.slice(2);',
        'const idx = args.indexOf("-L");',
        'const spec = idx >= 0 ? args[idx + 1] : "";',
        'const match = /^(.+):127\\.0\\.0\\.1:(\\d+)$/.exec(spec);',
        'if (!match) process.exit(1);',
        'const [, sock, port] = match;',
        'const server = net.createServer((client) => {',
        '  const upstream = net.connect(Number(port), "127.0.0.1");',
        '  const drop = () => { client.destroy(); upstream.destroy(); };',
        '  client.on("error", drop);',
        '  upstream.on("error", drop);',
        '  client.pipe(upstream);',
        '  upstream.pipe(client);',
        '});',
        'server.listen(sock, () => {',
        '  process.stdout.write(`pi-dish running at http://127.0.0.1:${port}\\n`);',
        '});',
        'process.stdin.resume();',
        'const bye = () => { try { fs.unlinkSync(sock); } catch {} process.exit(0); };',
        'process.on("SIGTERM", bye);',
        'process.on("SIGINT", bye);',
        'process.stdin.on("end", bye);',
        '',
    ].join('\n'));
    fs.writeFileSync(path.join(dir, 'ssh'), `#!/bin/sh\nexec ${process.execPath} ${helper} "$@"\n`, { mode: 0o755 });
    return `${dir}:${process.env.PATH}`;
}
async function waitUntil(predicate, timeoutMs = 5000) {
    const deadline = performance.now() + timeoutMs;
    while (performance.now() < deadline) {
        if (predicate())
            return true;
        await new Promise(resolve => setTimeout(resolve, 25));
    }
    return predicate();
}
async function withDeployIdleFixture(t, remoteName, fn) {
    const sseResponses = new Set();
    const upgradeSockets = new Set();
    let sessionsChecks = 0;
    let pendingSessionsGate = null;
    const server = http.createServer((req, res) => {
        if (req.url === '/api/sessions') {
            sessionsChecks++;
            const reply = () => {
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ active: [], previous: [] }));
            };
            if (pendingSessionsGate) {
                const gate = pendingSessionsGate;
                pendingSessionsGate = null;
                gate.arrived();
                void gate.release.then(reply);
            }
            else {
                reply();
            }
            return;
        }
        if (req.url === '/api/stream') {
            res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
            res.write(': open\n\n');
            sseResponses.add(res);
            res.on('close', () => sseResponses.delete(res));
            return;
        }
        if (req.url === '/api/drop-before-response') {
            req.socket.destroy();
            return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
    });
    server.on('upgrade', (_req, socket) => {
        const netSocket = socket;
        upgradeSockets.add(netSocket);
        netSocket.on('close', () => upgradeSockets.delete(netSocket));
        netSocket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    });
    const port = await listenHttp(server);
    const home = makeHome();
    writeSettings(home, { remotes: [{ name: remoteName, sshDest: remoteName, deploy: true, remotePort: port }] });
    const previous = { HOME: process.env.HOME, PATH: process.env.PATH };
    process.env.HOME = home;
    process.env.PATH = fakeDeployedSshPath();
    // Mock only setInterval + Date so real setTimeout polls and local socket I/O run immediately.
    t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
    const fixture = {
        remoteName,
        socketPath: remoteHosts.socketPathFor(remoteName),
        sessionsChecks: () => sessionsChecks,
        sseResponses,
        upgradeSockets,
        gateNextSessionsCheck() {
            let arrived;
            let release;
            const arrivedPromise = new Promise(resolve => { arrived = resolve; });
            const releasePromise = new Promise(resolve => { release = resolve; });
            pendingSessionsGate = { arrived, release: releasePromise };
            return arrivedPromise.then(() => release);
        },
    };
    try {
        await fn(fixture);
    }
    finally {
        for (const res of sseResponses) {
            try {
                res.destroy();
            }
            catch { }
        }
        for (const sock of upgradeSockets) {
            try {
                sock.destroy();
            }
            catch { }
        }
        remoteHosts.shutdown();
        t.mock.timers.reset();
        server.closeAllConnections();
        await new Promise(resolve => server.close(() => resolve()));
        process.env.HOME = previous.HOME;
        process.env.PATH = previous.PATH;
    }
}
test('an open SSE stream keeps a deployed ssh forward alive past the idle timeout and cleans up once closed', async (t) => {
    await withDeployIdleFixture(t, 'deploy-sse', async (fx) => {
        const req = await remoteHosts.request(fx.remoteName, { method: 'GET', path: '/api/stream' });
        const responsePromise = new Promise((resolve, reject) => {
            req.on('response', resolve);
            req.on('error', reject);
        });
        req.end();
        const res = await responsePromise;
        assert.equal(res.statusCode, 200);
        res.setEncoding('utf8');
        let received = '';
        res.on('data', (chunk) => { received += chunk; });
        assert.equal(await waitUntil(() => received.includes(': open\n\n')), true, 'initial SSE comment arrives without losing paused chunks');
        assert.equal(fs.existsSync(fx.socketPath), true);
        // Advance well past DEPLOY_IDLE_MS with no new requests started.
        t.mock.timers.tick(remoteHosts.DEPLOY_IDLE_MS + 5 * 60_000);
        await new Promise(resolve => setTimeout(resolve, 50));
        assert.equal(fs.existsSync(fx.socketPath), true, 'open SSE stream keeps the deployed forward alive');
        assert.equal(fx.sessionsChecks(), 0, 'idle timer skips hostBusy while a stream is open');
        // Heartbeat traffic still flows over the live tunnel after 15 idle minutes.
        for (const serverRes of fx.sseResponses)
            serverRes.write('data: still-alive\n\n');
        assert.equal(await waitUntil(() => received.includes('data: still-alive\n\n')), true);
        // Close the stream and verify lastUse refreshes on close (a full idle window follows).
        const closed = new Promise(resolve => res.once('close', resolve));
        for (const serverRes of fx.sseResponses)
            serverRes.end();
        await closed;
        t.mock.timers.tick(remoteHosts.DEPLOY_IDLE_MS - 60_000);
        await new Promise(resolve => setTimeout(resolve, 50));
        assert.equal(fs.existsSync(fx.socketPath), true, 'forward stays up until DEPLOY_IDLE_MS after the stream closes');
        t.mock.timers.tick(2 * 60_000);
        assert.equal(await waitUntil(() => !fs.existsSync(fx.socketPath)), true, 'forward closes once idle after the stream ends');
        assert.ok(fx.sessionsChecks() >= 1, 'idle teardown checks hostBusy once connections reach zero');
    });
});
test('an upgraded WebSocket keeps a deployed ssh forward alive past the idle timeout and cleans up once closed', async (t) => {
    await withDeployIdleFixture(t, 'deploy-ws', async (fx) => {
        const req = await remoteHosts.request(fx.remoteName, {
            method: 'GET', path: '/api/terminal', headers: { upgrade: 'websocket' }, upgrade: true,
        });
        const upgraded = new Promise((resolve, reject) => {
            req.on('upgrade', (_res, socket) => resolve(socket));
            req.on('error', reject);
        });
        const reqClosed = new Promise(resolve => {
            if (req.closed)
                resolve();
            else
                req.once('close', resolve);
        });
        req.end();
        const clientSocket = await upgraded;
        // ClientRequest closes immediately after upgrade; the upgraded socket owns the connection count.
        await reqClosed;
        let received = '';
        clientSocket.setEncoding('utf8');
        clientSocket.on('data', (chunk) => { received += chunk; });
        t.mock.timers.tick(remoteHosts.DEPLOY_IDLE_MS + 5 * 60_000);
        await new Promise(resolve => setTimeout(resolve, 50));
        assert.equal(fs.existsSync(fx.socketPath), true, 'open upgraded socket keeps the deployed forward alive');
        assert.equal(fx.sessionsChecks(), 0);
        for (const serverSocket of fx.upgradeSockets)
            serverSocket.write('pong');
        assert.equal(await waitUntil(() => received.includes('pong')), true);
        const socketClosed = new Promise(resolve => clientSocket.once('close', resolve));
        clientSocket.destroy();
        await socketClosed;
        t.mock.timers.tick(remoteHosts.DEPLOY_IDLE_MS + 60_000);
        assert.equal(await waitUntil(() => !fs.existsSync(fx.socketPath)), true, 'forward closes once idle after the upgraded socket closes');
        assert.ok(fx.sessionsChecks() >= 1);
    });
});
test('pre-response failures and in-flight hostBusy races neither leak connections nor kill active streams', async (t) => {
    await withDeployIdleFixture(t, 'deploy-leak', async (fx) => {
        // Normal completed request boots the forward and returns activeConnections to 0.
        const okReq = await remoteHosts.request(fx.remoteName, { method: 'GET', path: '/api/ok' });
        await new Promise((resolve, reject) => {
            okReq.on('error', reject);
            okReq.on('response', (res) => {
                res.resume();
                res.once('end', resolve);
            });
            okReq.end();
        });
        // Server dropping the socket before sending headers must release activeConnections.
        const droppedReq = await remoteHosts.request(fx.remoteName, { method: 'GET', path: '/api/drop-before-response' });
        await new Promise(resolve => {
            droppedReq.on('error', () => { });
            droppedReq.once('close', resolve);
            droppedReq.end();
        });
        // Destroying a request before end() must release activeConnections.
        const abortedReq = await remoteHosts.request(fx.remoteName, { method: 'GET', path: '/api/ok' });
        await new Promise(resolve => {
            abortedReq.on('error', () => { });
            abortedReq.once('close', resolve);
            abortedReq.destroy();
        });
        // Race: idleTimer begins hostBusy(), and an SSE stream opens before hostBusy() finishes.
        const releaseGatePromise = fx.gateNextSessionsCheck();
        t.mock.timers.tick(remoteHosts.DEPLOY_IDLE_MS + 60_000);
        const releaseSessionsCheck = await releaseGatePromise;
        const sseReq = await remoteHosts.request(fx.remoteName, { method: 'GET', path: '/api/stream' });
        const sseRes = await new Promise((resolve, reject) => {
            sseReq.on('response', resolve);
            sseReq.on('error', reject);
            sseReq.end();
        });
        sseRes.resume();
        // Let hostBusy() resolve false now that a new stream is open: forward must stay alive.
        releaseSessionsCheck();
        await new Promise(resolve => setTimeout(resolve, 50));
        assert.equal(fs.existsSync(fx.socketPath), true, 'hostBusy() resolving after a new connection opened must not close the forward');
        // Close the stream and confirm activeConnections returns to 0 and idle teardown succeeds.
        const sseClosed = new Promise(resolve => sseRes.once('close', resolve));
        sseRes.destroy();
        await sseClosed;
        t.mock.timers.tick(remoteHosts.DEPLOY_IDLE_MS + 60_000);
        assert.equal(await waitUntil(() => !fs.existsSync(fx.socketPath)), true, 'forward cleans up cleanly with zero leaked connection count');
    });
});
// --- hub-side auth over the proxy ----------------------------------------
test('a hub token gates /hosts/* exactly like /api/*', async () => {
    const home = makeHome();
    writeSettings(home, {
        remotes: [{ name: 'peer', url: `http://127.0.0.1:${peer.port}`, token: PEER_TOKEN }],
    });
    fs.writeFileSync(path.join(home, '.pi', 'dish', 'token'), `${HUB_TOKEN}\n`);
    const gated = await boot(home);
    assert.equal((await fetch(`${gated.base}/api/hosts`)).status, 401);
    assert.equal((await fetch(`${gated.base}/hosts/peer/api/sessions`)).status, 401);
    assert.equal((await fetch(`${gated.base}/hosts/peer/api/sessions`, authed('wrong'))).status, 401);
    // The gate runs before the fleet lookup: an unknown host is still 401.
    assert.equal((await fetch(`${gated.base}/hosts/nobody/api/sessions`)).status, 401);
    // The hub's token opens the proxy — and the *peer's* token is what the peer
    // sees, so the hub credential never travels (it would 401 there).
    const ok = await fetch(`${gated.base}/hosts/peer/api/sessions`, authed(HUB_TOKEN));
    assert.equal(ok.status, 200);
    assert.ok((0, test_types_js_1.records)((0, test_types_js_1.record)(await ok.json()).previous).some(session => session.id === PEER_SESSION_ID));
    assert.equal((await fetch(`${peer.base}/api/sessions`, authed(HUB_TOKEN))).status, 401);
    const hostBody = (0, test_types_js_1.record)(await (await fetch(`${gated.base}/api/hosts`, authed(HUB_TOKEN))).json());
    const hosts = (0, test_types_js_1.records)(hostBody.hosts);
    assert.equal((0, test_types_js_1.present)(hosts.find(host => host.name === 'peer')).reachable, true);
    // EventSource can't send a header, so the hub's own ticket opens the
    // proxied stream route — and only that route.
    const ticketBody = (0, test_types_js_1.record)(await (await fetch(`${gated.base}/api/auth/ticket`, authed(HUB_TOKEN, {
        method: 'POST',
        headers: { Authorization: `Bearer ${HUB_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ purpose: 'stream' }),
    }))).json());
    const ticket = String(ticketBody.ticket);
    const stream = await fetch(`${gated.base}/hosts/peer/api/sessions/nope/stream?ticket=${ticket}`);
    assert.equal(stream.status, 200);
    assert.match(stream.headers.get('content-type') ?? '', /text\/event-stream/);
    assert.equal(stream.headers.get('content-encoding'), null);
    assert.equal((await fetch(`${gated.base}/hosts/peer/api/sessions?ticket=${ticket}`)).status, 401);
    assert.equal((await fetch(`${gated.base}/hosts/peer/api/sessions/nope/stream?ticket=not-a-ticket`)).status, 401);
});
test('a failed request leaves the peer open, and a restarting peer is ridden out', async () => {
    // Its own hub, so the failure streak is exactly what this test put there.
    // Hold the port bound without listen() until the peer actually comes up so
    // neither breakerHub nor parallel tests can steal it before the first dial.
    const flap = await reserveRefusedPort();
    const port = flap.port;
    const home = makeHome();
    writeSettings(home, { remotes: [{ name: 'flap', url: `http://127.0.0.1:${port}` }] });
    const breakerHub = await boot(home);
    const first = await fetch(`${breakerHub.base}/hosts/flap/api/sessions`);
    assert.equal(first.status, 502);
    const body = (0, test_types_js_1.record)(await first.json());
    assert.equal(body.host, 'flap');
    assert.equal(body.reason, 'connection_refused');
    // Sent while the peer still refuses: it is dialed again once the peer listens.
    const riding = fetch(`${breakerHub.base}/hosts/flap/api/sessions/new`, { method: 'POST', body: 'spawn' });
    await new Promise(resolve => setTimeout(resolve, 200));
    await flap.release();
    let spawns = 0;
    const peerUp = http.createServer((req, res) => {
        if (req.method === 'POST')
            spawns++;
        res.writeHead(200, { 'content-type': 'application/json' });
        // The hub's own confirmation probe must see a pi-dish, or it marks the host down.
        res.end(JSON.stringify(req.url === '/api/host' ? { hostId: 'flap' } : { awake: true }));
    });
    closables.push(peerUp);
    await listenHttp(peerUp, port);
    assert.equal((await riding).status, 200);
    assert.equal(spawns, 1);
    const recovered = await fetch(`${breakerHub.base}/hosts/flap/api/sessions`);
    assert.equal(recovered.status, 200);
    assert.deepEqual(await recovered.json(), { awake: true });
});
test('after a hub restart a host that misses its first probe is listed as unconfirmed until it is really down', { timeout: 60_000 }, async () => {
    const peer = http.createServer((req, res) => { if (req.url !== '/api/host')
        res.end('{}'); });
    closables.push(peer);
    const home = makeHome();
    writeSettings(home, { remotes: [{ name: 'fresh', url: `http://127.0.0.1:${await listenHttp(peer)}` }] });
    const freshHub = await boot(home);
    const row = async () => {
        const hosts = (0, test_types_js_1.records)((0, test_types_js_1.record)(await (await fetch(`${freshHub.base}/api/hosts`)).json()).hosts);
        return (0, test_types_js_1.present)(hosts.find(host => host.name === 'fresh'));
    };
    const listing = row();
    assert.equal((await fetch(`${freshHub.base}/hosts/fresh/api/sessions`)).status, 200);
    assert.deepEqual(await listing, {
        name: 'fresh', base: '/hosts/fresh', kind: 'direct', reachable: false, unconfirmed: true, error: 'timeout',
    });
    const deadline = Date.now() + 40_000;
    let last = await row();
    while (last.unconfirmed && Date.now() < deadline)
        last = await row();
    assert.equal(last.reachable, false);
    assert.equal(last.unconfirmed, undefined);
});
test('peer-proxied SSE streams forward ?delta=1 to new peers and degrade cleanly for old peers', async () => {
    // 1. New peer running createSessionStreamHandler behind the hub proxy.
    const live = Object.assign(new node_events_1.EventEmitter(), {
        turnInProgress: true, compacting: false, runningToolCalls: new Map(), extUIState: null,
    });
    const streamHandler = (0, session_stream_handler_js_1.createSessionStreamHandler)({
        getLiveSession: async () => live,
        viewers: new Map(),
        heartbeatMs: 0,
        privateUnlocked: () => true, mayBePrivate: () => false,
    });
    const seenUrls = [];
    const newPeer = http.createServer((req, res) => {
        seenUrls.push(req.url || '');
        const parsed = new URL(req.url || '/', 'http://127.0.0.1');
        const routeReq = Object.assign(req, {
            params: { id: 'proxied-sess' },
            query: Object.fromEntries(parsed.searchParams.entries()),
        });
        const routeRes = Object.assign(res, {
            flush() { },
            status(code) { res.statusCode = code; return routeRes; },
            json(body) { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)); return routeRes; },
        });
        void streamHandler(routeReq, routeRes, () => { });
    });
    closables.push(newPeer);
    const newPeerPort = await listenHttp(newPeer);
    // 2. Simulated older peer that ignores ?delta=1 and only emits full message_update frames.
    const oldPeerSeenUrls = [];
    const oldPeer = http.createServer((req, res) => {
        oldPeerSeenUrls.push(req.url || '');
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        res.write('event: init\ndata: {"turnInProgress":true,"compacting":false}\n\n');
        res.write('event: message_update\ndata: {"message":{"role":"assistant","content":[{"type":"text","text":"legacy full frame"}]}}\n\n');
        res.end();
    });
    closables.push(oldPeer);
    const oldPeerPort = await listenHttp(oldPeer);
    const home = makeHome();
    writeSettings(home, {
        remotes: [
            { name: 'delta-peer', url: `http://127.0.0.1:${newPeerPort}` },
            { name: 'legacy-peer', url: `http://127.0.0.1:${oldPeerPort}` },
        ],
    });
    const proxyHub = await boot(home);
    const reader = (0, sse_reader_js_1.sseReader)(`${proxyHub.base}/hosts/delta-peer/api/sessions/proxied-sess/stream?modes=full&delta=1`);
    try {
        const init = await reader.waitFor(e => e.event === 'init');
        assert.deepEqual(init.data, { turnInProgress: true, compacting: false, delta: 1 });
        assert.equal(seenUrls[0], '/api/sessions/proxied-sess/stream?modes=full&delta=1');
        live.emit('message_update', { message: { role: 'assistant', timestamp: 1, content: [{ type: 'text', text: 'proxied ' }] } });
        const baseEv = await reader.waitFor(e => e.event === 'message_update');
        assert.equal((0, test_types_js_1.record)((0, test_types_js_1.record)(baseEv.data).delta).seq, 0);
        await new Promise(r => setTimeout(r, 65));
        live.emit('message_update', { message: { role: 'assistant', timestamp: 1, content: [{ type: 'text', text: 'proxied delta works!' }] } });
        const deltaEv = await reader.waitFor(e => e.event === 'message_delta');
        const deltaBody = (0, test_types_js_1.record)(deltaEv.data);
        assert.equal(deltaBody.seq, 1);
        assert.deepEqual(deltaBody.blocks, [{ i: 0, type: 'text', append: 'delta works!' }]);
    }
    finally {
        reader.close();
    }
    const legacyReader = (0, sse_reader_js_1.sseReader)(`${proxyHub.base}/hosts/legacy-peer/api/sessions/proxied-sess/stream?modes=full&delta=1`);
    try {
        const legacyInit = await legacyReader.waitFor(e => e.event === 'init');
        assert.equal((0, test_types_js_1.record)(legacyInit.data).delta, undefined);
        const legacyUpdate = await legacyReader.waitFor(e => e.event === 'message_update');
        assert.equal(oldPeerSeenUrls[0], '/api/sessions/proxied-sess/stream?modes=full&delta=1');
        assert.deepEqual(legacyUpdate.data, { message: { role: 'assistant', content: [{ type: 'text', text: 'legacy full frame' }] } });
    }
    finally {
        legacyReader.close();
    }
});
test('hub relay preserves Content-Encoding, Vary, Cache-Control, ETag, and Content-Length without double-compression', async () => {
    const zlib = require('node:zlib');
    const payload = Buffer.from('export const relayed = "' + 'abc12345'.repeat(200) + '";\n');
    const brPayload = zlib.brotliCompressSync(payload);
    const peer = http.createServer((req, res) => {
        const parsed = new URL(req.url || '/', 'http://127.0.0.1');
        if (parsed.pathname === '/api/cache-test') {
            const matched = parsed.searchParams.get('v') === '0123456789abcdef';
            const wantsBr = /\bbr\b/i.test(String(req.headers['accept-encoding'] || ''));
            const body = wantsBr ? brPayload : payload;
            res.writeHead(200, {
                'content-type': 'application/javascript; charset=UTF-8',
                'cache-control': matched ? 'public, max-age=31536000, immutable' : 'no-store',
                ...(wantsBr ? { 'content-encoding': 'br' } : {}),
                vary: 'Accept-Encoding',
                etag: matched ? 'W/"0123456789abcdef-br"' : 'W/"0123456789abcdef-id"',
                'content-length': String(body.length),
            });
            res.end(body);
            return;
        }
        res.writeHead(404);
        res.end('not found');
    });
    closables.push(peer);
    const peerPort = await listenHttp(peer);
    const home = makeHome();
    writeSettings(home, { remotes: [{ name: 'cache-peer', url: `http://127.0.0.1:${peerPort}` }] });
    const proxyHub = await boot(home);
    const rawRelay = (urlPath, headers) => new Promise((resolve, reject) => {
        const req = http.get(`${proxyHub.base}${urlPath}`, { headers }, res => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
        });
        req.on('error', reject);
    });
    const matchedRes = await rawRelay('/hosts/cache-peer/api/cache-test?v=0123456789abcdef', { 'Accept-Encoding': 'br, gzip' });
    assert.equal(matchedRes.status, 200);
    assert.equal(matchedRes.headers['content-encoding'], 'br');
    assert.equal(matchedRes.headers['cache-control'], 'public, max-age=31536000, immutable');
    assert.match(String(matchedRes.headers.vary || ''), /Accept-Encoding/i);
    assert.equal(matchedRes.headers.etag, 'W/"0123456789abcdef-br"');
    assert.equal(Number(matchedRes.headers['content-length']), brPayload.length);
    assert.deepEqual(zlib.brotliDecompressSync(matchedRes.body), payload);
    const mismatchedRes = await rawRelay('/hosts/cache-peer/api/cache-test?v=fedcba9876543210', { 'Accept-Encoding': 'identity' });
    assert.equal(mismatchedRes.status, 200);
    assert.equal(mismatchedRes.headers['content-encoding'], undefined);
    assert.equal(mismatchedRes.headers['cache-control'], 'no-store');
    assert.match(String(mismatchedRes.headers.vary || ''), /Accept-Encoding/i);
    assert.deepEqual(mismatchedRes.body, payload);
});
