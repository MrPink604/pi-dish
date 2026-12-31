// Generated test/tool from test/skill-sessions-fleet.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * Fleet awareness in the peer-sessions skill. The CLI reaches the fleet only
 * through its own server's /hosts/<name> proxy, so these tests drive the real
 * CLI against a real hub that knows a real peer. The peer holds a token only
 * the hub knows: reaching the peer's sessions proves one env var suffices.
 */
const test = require("node:test");
const test_types_js_1 = require("./test-types.js");
const assert = require("node:assert");
const node_child_process_1 = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const node_util_1 = require("node:util");
const execFileAsync = (0, node_util_1.promisify)(node_child_process_1.execFile);
const SERVER = path.join(__dirname, '..', 'server.js');
const CLI = path.join(__dirname, '..', 'skills', 'pi-dish-sessions', 'scripts', 'pi-dish-sessions.js');
const HUB_TOKEN = 'hub-token-fleet-skill-0123456789';
const PEER_TOKEN = 'peer-token-fleet-skill-abcdefghij';
const PEER_SESSION_ID = '2026-08-22T11-00-00-peerskill1';
const children = [];
test.after(() => {
    for (const child of children) {
        try {
            child.kill('SIGKILL');
        }
        catch { }
    }
});
function makeHome() {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-skill-fleet-'));
    fs.mkdirSync(path.join(home, '.pi', 'agent', 'sessions'), { recursive: true });
    fs.mkdirSync(path.join(home, '.pi', 'dish'), { recursive: true });
    return home;
}
function writeFixtureSession(home) {
    const dir = path.join(home, '.pi', 'agent', 'sessions', '--home-user-peerproj--');
    fs.mkdirSync(dir, { recursive: true });
    const entries = [
        { type: 'session', cwd: '/home/user/peerproj', timestamp: '2026-08-22T11:00:00.000Z' },
        { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'peer fixture prompt' }], timestamp: '2026-08-22T11:00:01.000Z' } },
        { type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'peer fixture reply' }], timestamp: '2026-08-22T11:00:02.000Z' } },
    ];
    fs.writeFileSync(path.join(dir, `${PEER_SESSION_ID}.jsonl`), entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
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
        const fallback = () => {
            if (settled)
                return;
            settled = true;
            try {
                holder.kill('SIGKILL');
            }
            catch { }
            freePort().then(resolve, reject);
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
            resolve(Number(line));
        });
    });
}
// freePort() releases its probe before the child binds, so a parallel test
// server can take the port first: this child then dies with EADDRINUSE while
// readiness polling reaches the other server. The label proves whose /api/host
// answered; a mismatch retries on a fresh port.
async function boot(home, label) {
    for (let attempt = 1;; attempt++) {
        const booted = await bootOnce(home, label);
        if (booted)
            return booted;
        if (attempt >= 5)
            throw new Error(`could not bind a free port for ${label}`);
    }
}
async function bootOnce(home, label) {
    const port = await freePort();
    const env = { ...process.env, HOME: home, PORT: String(port) };
    // The runner's own environment must not decide what the child requires.
    delete env.PI_DISH_TOKEN;
    delete env.PI_DISH_TERMINAL;
    delete env.PI_DISH_SHARE_PORT;
    env.TMUX_TMPDIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-skill-fleet-tmux-'));
    const child = (0, node_child_process_1.spawn)(process.execPath, [SERVER], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(child);
    let stderr = '';
    child.stderr.on('data', (b) => { stderr += b; });
    child.stdout.resume();
    const base = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 30_000;
    for (;;) {
        if (child.exitCode !== null)
            throw new Error(`server exited (${child.exitCode}): ${stderr}`);
        try {
            const res = await fetch(`${base}/api/host`);
            if (res.ok) {
                if ((0, test_types_js_1.record)(await res.json()).label === label)
                    break;
                child.kill('SIGKILL');
                return null;
            }
        }
        catch { }
        if (Date.now() > deadline)
            throw new Error(`server did not come up: ${stderr}`);
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    return { base, port, child, home };
}
let hub;
let peer;
let downPort;
function runCli(args, options = {}) {
    const { url, token = HUB_TOKEN, home = hub.home } = options;
    const env = { ...process.env, HOME: home, PI_DISH_URL: url || hub.base, PI_DISH_SESSION_ID: 'caller-session' };
    if (token)
        env.PI_DISH_TOKEN = token;
    else
        delete env.PI_DISH_TOKEN;
    return execFileAsync(process.execPath, [CLI, ...args], { env });
}
test.before(async () => {
    const peerHome = makeHome();
    writeFixtureSession(peerHome);
    fs.writeFileSync(path.join(peerHome, '.pi', 'dish', 'token'), `${PEER_TOKEN}\n`);
    fs.writeFileSync(path.join(peerHome, '.pi', 'dish', 'settings.json'), JSON.stringify({ hostLabel: 'tycho' }));
    peer = await boot(peerHome, 'tycho');
    downPort = await reserveRefusedPort();
    const hubHome = makeHome();
    fs.writeFileSync(path.join(hubHome, '.pi', 'dish', 'token'), `${HUB_TOKEN}\n`);
    fs.writeFileSync(path.join(hubHome, '.pi', 'dish', 'settings.json'), JSON.stringify({
        hostLabel: 'hub',
        remotes: [
            { name: 'peer', url: `http://127.0.0.1:${peer.port}`, token: PEER_TOKEN },
            { name: 'down', url: `http://127.0.0.1:${downPort}` },
        ],
    }));
    hub = await boot(hubHome, 'hub');
});
test('hosts lists self and every remote, with reachability and capabilities', async () => {
    const { stdout } = await runCli(['hosts']);
    const lines = stdout.trim().split('\n');
    const self = (0, test_types_js_1.present)(lines[0]), peerLine = (0, test_types_js_1.present)(lines[1]), downLine = (0, test_types_js_1.present)(lines[2]);
    assert.match(self, /^\(self\)\treachable\thub\t/, 'this host comes first and is marked');
    assert.match(self, /sessions/, 'capabilities an agent can act on are listed');
    const peerFields = peerLine.split('\t');
    assert.deepEqual(peerFields.slice(0, 3), ['peer', 'reachable', 'tycho']);
    assert.match(String(peerFields[3]), /sessions/);
    // An unreachable host is listed with its classified reason, not hidden.
    const downFields = downLine.split('\t');
    assert.equal(downFields[0], 'down');
    assert.match(downFields[1], /^(?:unconfirmed|unreachable):connection_refused$/);
    assert.equal(downFields[3], '-', 'nothing is claimed for a host that did not answer');
    assert.match((0, test_types_js_1.present)(lines.at(-1)), /^# Add --host <name>/);
    const parsed = (0, test_types_js_1.record)(JSON.parse((await runCli(['hosts', '--json'])).stdout));
    const hosts = (0, test_types_js_1.records)(parsed.hosts);
    assert.deepEqual(hosts.map(host => host.name), [null, 'peer', 'down']);
    assert.equal((0, test_types_js_1.present)(hosts[0]).self, true);
});
test('--host routes a session command to that host, default stays local', async () => {
    const remote = await runCli(['list', '--host', 'peer']);
    assert.match(remote.stdout, new RegExp(`^${PEER_SESSION_ID}\\tinactive\\t`, 'm'), "the peer's own sessions came back");
    // The same command without --host is the local server, as before.
    const local = await runCli(['list']);
    assert.equal(local.stdout.includes(PEER_SESSION_ID), false);
    // Session-scoped routes compose behind the prefix too.
    const shown = (0, test_types_js_1.record)(JSON.parse((await runCli(['show', PEER_SESSION_ID, '--limit', '5', '--host', 'peer'])).stdout));
    assert.equal((0, test_types_js_1.record)(shown.session).id, PEER_SESSION_ID);
    const messages = (0, test_types_js_1.records)(shown.messages), final = (0, test_types_js_1.present)(messages.at(-1));
    assert.equal((0, test_types_js_1.record)((0, test_types_js_1.present)((0, test_types_js_1.records)(final.content)[0])).text, 'peer fixture reply');
    const searched = await runCli(['search', 'peer fixture', '--host', 'peer']);
    assert.match(searched.stdout, new RegExp(PEER_SESSION_ID));
});
test('an unknown host names the fleet instead of leaking a bare 404', async () => {
    await assert.rejects(runCli(['list', '--host', 'nope']), (error) => {
        const stderr = String((0, test_types_js_1.record)(error).stderr ?? '');
        assert.match(stderr, /unknown host "nope"/);
        assert.match(stderr, /known: peer, down/);
        assert.match(stderr, /run 'hosts'/);
        return true;
    });
    // A 404 from a host that *is* configured stays the host's own error.
    await assert.rejects(runCli(['related', 'no-such-session', '--host', 'peer']), (error) => {
        assert.equal(/unknown host/.test(String((0, test_types_js_1.record)(error).stderr ?? '')), false);
        return true;
    });
});
test('PI_DISH_TOKEN is what gets the CLI through a token-gated server', async () => {
    // The hub is closed to anyone without its token…
    assert.equal((await fetch(`${hub.base}/api/hosts`)).status, 401);
    assert.equal((await fetch(`${hub.base}/hosts/peer/api/sessions`)).status, 401);
    // …and the CLI carrying it reaches both the hub and, through it, the peer —
    // whose own token the CLI never sees.
    assert.match((await runCli(['hosts'])).stdout, /^\(self\)/);
    assert.match((await runCli(['list', '--host', 'peer'])).stdout, new RegExp(PEER_SESSION_ID));
    await assert.rejects(runCli(['hosts'], { token: null }), (error) => { assert.match(String((0, test_types_js_1.record)(error).stderr ?? ''), /Unauthorized/); return true; });
});
// A live spawn needs a real pi, so a reflecting server stands in for the hub
// and the spawn body the CLI builds is read directly, locally and behind
// /hosts/peer.
const CALLER_HOST_ID = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
function callerHome() {
    const home = makeHome();
    fs.writeFileSync(path.join(home, '.pi', 'dish', 'host-id'), `${CALLER_HOST_ID}\n`);
    return home;
}
function fakeHub({ rejectProvenance }) {
    const requests = [];
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', (chunk) => chunks.push(chunk));
        req.on('end', () => {
            let body = null;
            try {
                body = (0, test_types_js_1.record)(JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'));
            }
            catch { }
            requests.push({ url: req.url, body, caller: req.headers['x-pi-dish-session-id'] });
            res.setHeader('Content-Type', 'application/json');
            // Deliberately not the caller's host: the CLI must not borrow the id of
            // whichever server it happens to be talking to.
            if (req.url === '/api/host')
                return res.end(JSON.stringify({ hostId: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa', label: 'local', capabilities: {} }));
            const route = (req.url ?? '').replace(/^\/hosts\/peer/, '');
            if (route === '/api/sessions/new') {
                if (rejectProvenance && body?.requestedBySessionId) {
                    res.statusCode = 400;
                    return res.end(JSON.stringify({ error: 'requestedBySessionId must identify an existing session' }));
                }
                res.statusCode = 202;
                return res.end(JSON.stringify({ success: true, pending: true, spawnId: 'spawn-1' }));
            }
            if (route === '/api/session-spawns/spawn-1')
                return res.end(JSON.stringify({ status: 'ready', sessionId: 'peer-new-1' }));
            res.statusCode = 404;
            res.end(JSON.stringify({ error: 'not found' }));
        });
    });
    return { server, requests };
}
async function listenFakeHub(t, options) {
    const { server, requests } = fakeHub(options);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
    const address = server.address();
    if (!address || typeof address === 'string')
        throw new Error('Fake hub lacks TCP address');
    return { url: `http://127.0.0.1:${address.port}`, requests };
}
test('a cross-host spawn attributes the caller host-qualified', async (t) => {
    const { url, requests } = await listenFakeHub(t, { rejectProvenance: false });
    const spawned = await runCli(['spawn', '--host', 'peer', '--cwd', '/work', '--json'], { url, token: null, home: callerHome() });
    const result = (0, test_types_js_1.record)(JSON.parse(spawned.stdout));
    assert.equal(result.sessionId, 'peer-new-1');
    assert.equal(result.host, 'peer');
    const create = (0, test_types_js_1.present)(requests.find(request => request.url === '/hosts/peer/api/sessions/new'));
    const body = (0, test_types_js_1.present)(create.body);
    // Same advisory fields as a local spawn; the host id only says whose
    // session id this is.
    assert.equal(body.requestedBySessionId, `${CALLER_HOST_ID}:caller-session`);
    assert.equal(create.caller, body.requestedBySessionId);
    assert.equal(body.cwd, '/work');
});
test('a spawn through PI_DISH_URL pointing at another host still names the caller host', async (t) => {
    // No --host: the server at PI_DISH_URL may be another fleet host's, which
    // could never resolve a bare id from this machine.
    const { url, requests } = await listenFakeHub(t, { rejectProvenance: false });
    const spawned = await runCli(['spawn', '--json'], { url, token: null, home: callerHome() });
    assert.equal((0, test_types_js_1.record)(JSON.parse(spawned.stdout)).sessionId, 'peer-new-1');
    const create = (0, test_types_js_1.present)(requests.find(request => request.url === '/api/sessions/new'));
    assert.equal((0, test_types_js_1.present)(create.body).requestedBySessionId, `${CALLER_HOST_ID}:caller-session`);
});
test('a peer that refuses the provenance still gets the session spawned', async (t) => {
    const { url, requests } = await listenFakeHub(t, { rejectProvenance: true });
    const spawned = await runCli(['spawn', '--host', 'peer', '--json'], { url, token: null, home: callerHome() });
    assert.equal((0, test_types_js_1.record)(JSON.parse(spawned.stdout)).sessionId, 'peer-new-1');
    assert.match(spawned.stderr, /did not accept launch provenance/);
    const creates = requests.filter(request => request.url === '/hosts/peer/api/sessions/new');
    assert.equal(creates.length, 2);
    // Provenance is advisory: dropped, never fatal, and never re-invented.
    assert.equal((0, test_types_js_1.present)((0, test_types_js_1.present)(creates[1]).body).requestedBySessionId, undefined);
});
