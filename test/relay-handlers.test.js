// Generated test/tool from test/relay-handlers.test.ts; edit that source and run npm run build:tests.
"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * Relay first-response timeout and upload inactivity handling
 * (lib/relay-handlers.js).
 *
 * Run with: npm test -- test/relay-handlers.test.js
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const node_events_1 = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const node_stream_1 = require("node:stream");
const access_handlers_1 = require("../lib/access-handlers");
const fleetArtifacts = __importStar(require("../lib/fleet-artifacts"));
const remoteHosts = __importStar(require("../lib/remote-hosts"));
const relay_handlers_1 = require("../lib/relay-handlers");
class StubSocket extends node_events_1.EventEmitter {
    connecting;
    timeoutCalls = [];
    constructor(connecting = false) {
        super();
        this.connecting = connecting;
    }
    setTimeout(ms) {
        this.timeoutCalls.push(ms);
        return this;
    }
}
class StubUpstream extends node_stream_1.Writable {
    socket = null;
    destroyedByCaller = false;
    constructor() {
        super({ autoDestroy: false });
    }
    _write(_chunk, _encoding, callback) {
        callback();
    }
    destroy(error) {
        this.destroyedByCaller = true;
        return super.destroy(error);
    }
    asClientRequest() {
        return this;
    }
}
function makeFakePeerResponse(statusCode = 200) {
    const response = node_stream_1.Readable.from([]);
    response.statusCode = statusCode;
    response.headers = {};
    return response;
}
async function listen(t, server) {
    // closeAllConnections misses upgraded sockets, which would hold close() open.
    const sockets = new Set();
    server.on('connection', (socket) => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
    await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve()));
    t.after(() => new Promise((resolve) => {
        server.closeAllConnections?.();
        for (const socket of sockets)
            socket.destroy();
        server.close(() => resolve());
    }));
    return server.address().port;
}
async function mountRawApi(t, proxyResponseTimeoutMs) {
    const handlers = (0, relay_handlers_1.createRelayHandlers)({
        fleetArtifacts,
        localPageExists: () => false,
        publicBaseUrl: () => undefined,
        hostDescriptor: () => ({ hostId: '00000000-0000-4000-8000-000000000001', label: 'hub', version: '1.0.0', capabilities: {} }),
        upgradeAuthorized: () => false,
        proxyResponseTimeoutMs,
    });
    const app = express();
    // The hub's own headers, as its CORS middleware (Vary) or a future policy (CSP) would set them first.
    app.use((_req, res, next) => { res.setHeader('Vary', 'Origin'); res.setHeader('Content-Security-Policy', HUB_CSP); next(); });
    app.use('/hosts/:name/api', handlers.rawApi);
    app.get('/api/page-comments/:token', handlers.pageComments('list'));
    app.post('/api/page-comments/:token/:id', express.json(), handlers.pageComments('item'));
    const server = http.createServer(app);
    const port = await listen(t, server);
    return `http://127.0.0.1:${port}`;
}
function bindDirectPeer(t, name, peerPort) {
    const remote = { name, kind: 'direct', origin: `http://127.0.0.1:${peerPort}`, token: null };
    t.mock.method(remoteHosts, 'getRemote', (candidate) => (candidate === remote.name ? remote : null));
    t.mock.method(remoteHosts, 'reachability', () => null);
    const noteFailure = t.mock.method(remoteHosts, 'noteTransportFailure', () => { });
    return { remote, noteFailure };
}
test('relayFirstResponse enforces setup, socket-inactivity, and first-response deadlines with a mock clock and clears socket timeout on response', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    // 1. Setup deadline fires when no socket connects within timeoutMs.
    {
        const upstream = new StubUpstream();
        let failure = null;
        (0, relay_handlers_1.relayFirstResponse)(Promise.resolve(upstream.asClientRequest()), 100, () => { }, () => assert.fail('unexpected response'), (reason) => { failure = reason; }, null);
        await Promise.resolve();
        t.mock.timers.tick(99);
        assert.equal(failure, null);
        t.mock.timers.tick(1);
        assert.equal(failure, 'timeout');
        assert.equal(upstream.destroyedByCaller, true);
    }
    // 2. Connecting socket keeps setup deadline until connect, then starts a fresh first-response deadline after finish.
    {
        const upstream = new StubUpstream();
        const socket = new StubSocket(true);
        let failure = null;
        (0, relay_handlers_1.relayFirstResponse)(Promise.resolve(upstream.asClientRequest()), 100, (req) => {
            upstream.socket = socket;
            req.emit('socket', socket);
            req.end();
        }, () => assert.fail('unexpected response'), (reason) => { failure = reason; }, null);
        await new Promise(resolve => process.nextTick(resolve));
        assert.equal(upstream.writableFinished, true);
        assert.deepEqual(socket.timeoutCalls, [100]);
        // Connect succeeds at 60ms: setup timer clears and first-response timer gets a fresh 100ms.
        t.mock.timers.tick(60);
        socket.connecting = false;
        socket.emit('connect');
        t.mock.timers.tick(99);
        assert.equal(failure, null, 'first-response deadline must start fresh after connect');
        t.mock.timers.tick(1);
        assert.equal(failure, 'timeout');
        assert.equal(upstream.destroyedByCaller, true);
        assert.deepEqual(socket.timeoutCalls, [100, 0]);
        assert.equal(socket.listenerCount('timeout'), 0);
    }
    // 2b. Connect before finish: first-response deadline starts on finish, not connect.
    {
        const upstream = new StubUpstream();
        const socket = new StubSocket(true);
        let failure = null;
        (0, relay_handlers_1.relayFirstResponse)(Promise.resolve(upstream.asClientRequest()), 100, (req) => {
            upstream.socket = socket;
            req.emit('socket', socket);
        }, () => assert.fail('unexpected response'), (reason) => { failure = reason; }, null);
        await new Promise(resolve => process.nextTick(resolve));
        t.mock.timers.tick(40);
        socket.connecting = false;
        socket.emit('connect');
        // Still uploading: setup timer cleared, response timer not armed yet.
        t.mock.timers.tick(90);
        assert.equal(failure, null);
        upstream.end();
        await new Promise(resolve => process.nextTick(resolve));
        t.mock.timers.tick(99);
        assert.equal(failure, null, 'first-response deadline runs full timeoutMs after finish');
        t.mock.timers.tick(1);
        assert.equal(failure, 'timeout');
        assert.equal(upstream.destroyedByCaller, true);
    }
    // 3. Reused keep-alive socket arms socket timeout immediately and disarms cleanly on response.
    {
        const upstream = new StubUpstream();
        const reused = new StubSocket(false);
        let responded = false;
        (0, relay_handlers_1.relayFirstResponse)(Promise.resolve(upstream.asClientRequest()), 120, (req) => {
            upstream.socket = reused;
            req.emit('socket', reused);
            req.end();
        }, () => { responded = true; }, (reason) => assert.fail(`unexpected failure: ${String(reason)}`), null);
        await Promise.resolve();
        assert.deepEqual(reused.timeoutCalls, [120]);
        t.mock.timers.tick(50);
        upstream.emit('response', makeFakePeerResponse(200));
        assert.equal(responded, true);
        assert.deepEqual(reused.timeoutCalls, [120, 0], 'socket timeout must be cleared on response');
        assert.equal(reused.listenerCount('timeout'), 0, 'timeout listener must be removed on response');
        // Advancing far past timeoutMs after response must not destroy the upstream or socket.
        t.mock.timers.tick(500);
        assert.equal(upstream.destroyedByCaller, false);
    }
});
test('proxyToRemote survives a slow streaming upload over a real loopback socket without 502 or tripping noteTransportFailure', async (t) => {
    const timeoutMs = 150;
    const peer = http.createServer((req, res) => {
        let bytes = 0;
        req.on('data', (chunk) => { bytes += chunk.length; });
        req.on('end', () => {
            setTimeout(() => {
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ ok: true, bytes }));
            }, 40);
        });
    });
    const peerPort = await listen(t, peer);
    const base = await mountRawApi(t, timeoutMs);
    const { noteFailure } = bindDirectPeer(t, 'slow-stream-peer', peerPort);
    const chunks = 10;
    const chunkSize = 8 * 1024;
    const totalBytes = chunks * chunkSize;
    const started = Date.now();
    const reply = await new Promise((resolve, reject) => {
        const req = http.request(`${base}/hosts/slow-stream-peer/api/sessions/s1/uploads`, {
            method: 'POST',
            headers: { 'content-type': 'application/octet-stream', 'content-length': totalBytes },
        }, (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (c) => { body += c; });
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
        });
        req.on('error', reject);
        const payloadChunk = Buffer.alloc(chunkSize, 0x61);
        let sent = 0;
        const iv = setInterval(() => {
            req.write(payloadChunk);
            sent++;
            if (sent >= chunks) {
                clearInterval(iv);
                req.end();
            }
        }, 45);
        t.after(() => clearInterval(iv));
    });
    const elapsed = Date.now() - started;
    assert.equal(reply.status, 200, reply.body);
    assert.deepEqual(JSON.parse(reply.body), { ok: true, bytes: totalBytes });
    assert.ok(elapsed >= timeoutMs * 2.5, `upload should span well past timeoutMs (${elapsed}ms)`);
    assert.equal(noteFailure.mock.callCount(), 0);
});
test('proxyToRemote survives a real TCP backpressured slow-draining upload without 502 or tripping noteTransportFailure', async (t) => {
    const timeoutMs = 180;
    const totalBytes = 12 * 1024 * 1024;
    const tailFlushThreshold = totalBytes - 4 * 1024 * 1024;
    const timers = [];
    t.after(() => { for (const timer of timers)
        clearInterval(timer); });
    const peer = http.createServer((req, res) => {
        let bytes = 0;
        let drainingFast = false;
        req.pause();
        const iv = setInterval(() => {
            if (drainingFast)
                return;
            const chunk = req.read(256 * 1024);
            if (chunk) {
                bytes += chunk.length;
                if (bytes >= tailFlushThreshold) {
                    drainingFast = true;
                    clearInterval(iv);
                    req.on('data', (rest) => { bytes += rest.length; });
                    req.resume();
                }
            }
        }, 20);
        timers.push(iv);
        req.on('close', () => clearInterval(iv));
        req.on('end', () => {
            clearInterval(iv);
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: true, bytes }));
        });
    });
    const peerPort = await listen(t, peer);
    const base = await mountRawApi(t, timeoutMs);
    const { noteFailure } = bindDirectPeer(t, 'slow-drain-peer', peerPort);
    const started = Date.now();
    const reply = await new Promise((resolve, reject) => {
        const req = http.request(`${base}/hosts/slow-drain-peer/api/sessions/s1/uploads`, {
            method: 'POST',
            headers: { 'content-type': 'application/octet-stream', 'content-length': totalBytes },
        }, (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (c) => { body += c; });
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body, drains }));
        });
        req.on('error', reject);
        const chunk = Buffer.alloc(64 * 1024, 0x62);
        let remaining = totalBytes / chunk.length;
        let drains = 0;
        const pump = () => {
            while (remaining > 0) {
                remaining--;
                if (!req.write(chunk)) {
                    drains++;
                    req.once('drain', pump);
                    return;
                }
            }
            req.end();
        };
        pump();
    });
    const elapsed = Date.now() - started;
    assert.equal(reply.status, 200, reply.body);
    assert.deepEqual(JSON.parse(reply.body), { ok: true, bytes: totalBytes });
    assert.ok(reply.drains >= 1, `expected real TCP backpressure drains, got ${reply.drains}`);
    assert.ok(elapsed >= timeoutMs * 2, `draining upload should outlast 2x timeoutMs (${elapsed}ms)`);
    assert.equal(noteFailure.mock.callCount(), 0);
});
test('proxyToRemote returns 502 and records transport timeout when an upload stalls mid-stream', async (t) => {
    const timeoutMs = 120;
    const peer = http.createServer((req) => {
        req.resume();
    });
    const peerPort = await listen(t, peer);
    const base = await mountRawApi(t, timeoutMs);
    const { remote, noteFailure } = bindDirectPeer(t, 'stall-peer', peerPort);
    const reply = await new Promise((resolve, reject) => {
        const req = http.request(`${base}/hosts/stall-peer/api/sessions/s1/uploads`, {
            method: 'POST',
            headers: { 'content-type': 'application/octet-stream', 'content-length': 65_536 },
        }, (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (c) => { body += c; });
            res.on('end', () => {
                req.destroy();
                resolve({ status: res.statusCode ?? 0, body });
            });
        });
        req.on('error', (err) => {
            if (err.code === 'ECONNRESET')
                return;
            reject(err);
        });
        // Write one small chunk, then stall forever without ending the upload.
        req.write(Buffer.alloc(1024, 0x63));
    });
    const json = JSON.parse(reply.body);
    assert.equal(reply.status, 502);
    assert.equal(json.host, 'stall-peer');
    assert.equal(json.reason, 'timeout');
    assert.equal(noteFailure.mock.callCount(), 1);
    assert.deepEqual(noteFailure.mock.calls[0].arguments.slice(0, 2), [remote, 'timeout']);
});
test('proxyToRemote returns 502 and records transport timeout when the peer hangs after upload finishes', async (t) => {
    const timeoutMs = 120;
    const peer = http.createServer((req) => {
        req.resume();
        // Never respond after receiving the body.
    });
    const peerPort = await listen(t, peer);
    const base = await mountRawApi(t, timeoutMs);
    const { remote, noteFailure } = bindDirectPeer(t, 'hang-peer', peerPort);
    const response = await fetch(`${base}/hosts/hang-peer/api/sessions/s1/uploads`, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: 'hello',
    });
    const json = await response.json();
    assert.equal(response.status, 502);
    assert.equal(json.host, 'hang-peer');
    assert.equal(json.reason, 'timeout');
    assert.equal(noteFailure.mock.callCount(), 1);
    assert.deepEqual(noteFailure.mock.calls[0].arguments.slice(0, 2), [remote, 'timeout']);
});
/** Sockets to `port` that stay unopened, retransmitting their SYN each second, until `pauseEnds`. */
function pausedNetwork(t, port, pauseEnds) {
    let dials = 0;
    t.mock.method(remoteHosts, 'request', async (_remote, options) => http.request({
        host: '127.0.0.1', port, method: options.method, path: options.path, headers: options.headers,
        createConnection: () => {
            dials++;
            const socket = new net.Socket();
            Object.assign(socket, { connecting: true });
            const syn = setInterval(() => {
                if (Date.now() < pauseEnds)
                    return;
                clearInterval(syn);
                socket.connect(port, '127.0.0.1');
            }, 1000);
            socket.once('close', () => clearInterval(syn));
            return socket;
        },
    }));
    return () => dials;
}
test('a read and a spawn both ride out a 6.5s network pause, and the spawn arrives once', { timeout: 60_000 }, async (t) => {
    const seen = [];
    const peerPort = await listen(t, http.createServer((req, res) => {
        let body = '';
        req.on('data', (chunk) => { body += chunk; });
        req.on('end', () => { seen.push(`${req.method} ${body}`); res.end('{}'); });
    }));
    const base = await mountRawApi(t, 10_000);
    const { noteFailure } = bindDirectPeer(t, 'pause-peer', peerPort);
    const dials = pausedNetwork(t, peerPort, Date.now() + 6500);
    const [list, spawn] = await Promise.all([
        fetch(`${base}/hosts/pause-peer/api/sessions`),
        fetch(`${base}/hosts/pause-peer/api/sessions/new`, { method: 'POST', body: 'spawn' }),
    ]);
    assert.deepEqual([list.status, spawn.status], [200, 200]);
    assert.deepEqual(seen.sort(), ['GET ', 'POST spawn']);
    assert.ok(dials() > 2, 'unopened connections were redialed');
    assert.ok(noteFailure.mock.callCount() >= 2);
});
test('a host that never opens a connection is reported inside the relay limit, on one dial once down', { timeout: 60_000 }, async (t) => {
    const base = await mountRawApi(t, 10_000);
    bindDirectPeer(t, 'dead-peer', 1);
    const dials = pausedNetwork(t, 1, Infinity);
    const post = async () => {
        const response = await fetch(`${base}/hosts/dead-peer/api/sessions/new`, { method: 'POST', body: 'spawn' });
        return { status: response.status, body: await response.json() };
    };
    const never = { status: 502, body: { error: 'Host dead-peer is unreachable', host: 'dead-peer', reason: 'timeout' } };
    const started = Date.now();
    assert.deepEqual(await post(), never, 'never sent, so the outcome is known');
    assert.equal(dials(), 3);
    assert.ok(Date.now() - started < 15_000);
    t.mock.method(remoteHosts, 'isDown', () => true);
    assert.deepEqual(await post(), never);
    assert.equal(dials(), 4);
});
test('once its connection opened, a silent or dropped write is sent once with an unknown outcome while a read is repeated', { timeout: 60_000 }, async (t) => {
    const seen = {};
    const peerPort = await listen(t, http.createServer((req, res) => {
        const key = `${req.method} ${req.url}`;
        seen[key] = (seen[key] ?? 0) + 1;
        req.resume();
        if (/dropped|wait/i.test(req.url ?? '') && seen[key] === 1) {
            req.socket.destroy();
            return;
        }
        if (req.method === 'GET' && seen[key] > 1)
            res.end('{}');
    }));
    const base = await mountRawApi(t, 6000);
    bindDirectPeer(t, 'lossy-peer', peerPort);
    const call = async (method, path) => {
        const response = await fetch(`${base}/hosts/lossy-peer/api/${path}`, method === 'POST' ? { method, body: 'spawn' } : { method });
        return { status: response.status, body: await response.json() };
    };
    // Express serves the variants as the same route; an unlisted spelling is never repeated.
    const once = ['wait', 'wait/', 'Wait?timeout=1'].map(end => `sessions/s/reviews/r/${end}`)
        .concat('sessions/dropped/messages/', 'sessions/dropped/diff', 'sessions/dropped/tree', 'dropped');
    const [silentRead, droppedRead, silentWrite, droppedWrite, ...singles] = await Promise.all([
        call('GET', 'sessions/silent/messages?limit=1'), call('GET', 'sessions/dropped/messages'),
        call('POST', 'sessions/silent/messages'), call('POST', 'sessions/dropped/messages'),
        ...once.map(path => call('GET', path)),
    ]);
    assert.equal(silentRead.status, 200);
    assert.equal(droppedRead.status, 200);
    for (const [write, reason] of [[silentWrite, 'timeout'], [droppedWrite, 'connection_lost']]) {
        assert.equal(write.status, 502);
        assert.equal(write.body.reason, reason);
        assert.equal(write.body.outcome, 'unknown');
        assert.match(String(write.body.error), /outcome of this request is unknown, so it was not sent again/);
    }
    assert.deepEqual(singles.map(single => single.status), once.map(() => 502));
    assert.deepEqual(seen, {
        'GET /api/sessions/silent/messages?limit=1': 2, 'GET /api/sessions/dropped/messages': 2,
        'POST /api/sessions/silent/messages': 1, 'POST /api/sessions/dropped/messages': 1,
        ...Object.fromEntries(once.map(path => [`GET /api/${path}`, 1])),
    });
});
test('a waiting redial is dropped as never sent once the host is down, removed or repointed', async (t) => {
    let hits = 0;
    const peerPort = await listen(t, http.createServer((_req, res) => { hits++; res.end('{}'); }));
    const base = await mountRawApi(t, 10_000);
    const { remote } = bindDirectPeer(t, 'moved-peer', peerPort);
    const changes = [
        () => t.mock.method(remoteHosts, 'isDown', () => true),
        () => t.mock.method(remoteHosts, 'getRemote', () => null),
        () => t.mock.method(remoteHosts, 'getRemote', () => ({ ...remote })),
    ];
    for (const change of changes) {
        // The first dial is refused, so the redial waits a second; the change lands in between.
        let dials = 0;
        let applied;
        const request = t.mock.method(remoteHosts, 'request', async (_remote, options) => {
            const upstream = http.request({ host: '127.0.0.1', port: ++dials === 1 ? 1 : peerPort, method: options.method, path: options.path });
            upstream.once('close', () => { applied ??= change(); });
            return upstream;
        });
        const response = await fetch(`${base}/hosts/moved-peer/api/sessions/new`, { method: 'POST', body: 'spawn' });
        assert.deepEqual([response.status, await response.json()], [502, {
                error: 'Host moved-peer is unreachable', host: 'moved-peer', reason: 'connection_refused',
            }]);
        assert.deepEqual([dials, hits], [1, 0]);
        applied?.mock.restore();
        request.mock.restore();
    }
});
test('a read slow to connect still ends inside the relay limit, before a write given its full answer window', { timeout: 60_000 }, async (t) => {
    const peerPort = await listen(t, http.createServer(req => { req.resume(); }));
    const base = await mountRawApi(t, 4000);
    bindDirectPeer(t, 'slow-peer', peerPort);
    pausedNetwork(t, peerPort, Date.now() + 1500);
    const [write, read] = await Promise.all(['POST', 'GET'].map(async (method) => {
        const response = await fetch(`${base}/hosts/slow-peer/api/sessions`, method === 'POST' ? { method, body: 'spawn' } : { method });
        assert.equal(response.status, 502);
        return Date.now();
    }));
    // The connection opens at about 2 s: the read ends at 4 s, the write at 6 s.
    assert.ok(write - read > 1000, `the read ended ${write - read}ms before the write`);
});
test('a client that leaves ends its read or half-sent upload on the peer without blaming the host', { timeout: 60_000 }, async (t) => {
    const arrived = new node_events_1.EventEmitter();
    let hits = 0;
    const peerPort = await listen(t, http.createServer(req => {
        hits++;
        req.resume();
        req.on('error', () => { });
        req.socket.once('close', () => arrived.emit('gone'));
        arrived.emit('request');
    }));
    const base = await mountRawApi(t, 20_000);
    const { noteFailure } = bindDirectPeer(t, 'quit-peer', peerPort);
    t.mock.method(fleetArtifacts, 'get', () => ({ host: 'quit-peer', kind: 'page' }));
    const cases = [
        ['/hosts/quit-peer/api/sessions/s/messages', {}],
        ['/api/page-comments/abcdefghijklmnopqrstuvwx', {}],
        ['/hosts/quit-peer/api/sessions/s/uploads', { method: 'POST', headers: { 'content-length': 65_536 } }],
    ];
    for (const [path, options] of cases) {
        const request = (0, node_events_1.once)(arrived, 'request');
        const client = http.request(base + path, options);
        client.on('error', () => { });
        if (options.method)
            client.write('part');
        else
            client.end();
        await request;
        // Well short of the relay's own 20 s limit, which would also end it.
        const gone = (0, node_events_1.once)(arrived, 'gone', { signal: AbortSignal.timeout(10_000) });
        client.destroy();
        await gone;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.deepEqual([hits, noteFailure.mock.callCount()], [cases.length, 0]);
});
test('a client that leaves before the connection opens has its write dropped, and the host is not blamed', async (t) => {
    let hits = 0;
    const peerPort = await listen(t, http.createServer((_req, res) => { hits++; res.end('{}'); }));
    const base = await mountRawApi(t, 10_000);
    const { noteFailure } = bindDirectPeer(t, 'left-peer', peerPort);
    t.mock.method(fleetArtifacts, 'get', () => ({ host: 'left-peer', kind: 'page' }));
    const dials = pausedNetwork(t, peerPort, Date.now() + 1500);
    const writes = ['/hosts/left-peer/api/sessions/new', '/hosts/left-peer/api/cu/release', '/api/page-comments/abcdefghijklmnopqrstuvwx/c1'];
    await Promise.all(writes.map(path => assert.rejects(fetch(base + path, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(300),
    }))));
    await new Promise(resolve => setTimeout(resolve, 2500));
    assert.deepEqual([dials(), hits, noteFailure.mock.callCount()], [writes.length, 0, 0]);
});
test('proxyToRemote clears the upstream socket inactivity timeout once response headers arrive (idle SSE survives)', async (t) => {
    const timeoutMs = 100;
    const peer = http.createServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        res.flushHeaders();
        // Stay completely silent for 2.5x timeoutMs before emitting an SSE event.
        setTimeout(() => {
            res.write('data: alive\n\n');
            res.end();
        }, timeoutMs * 2.5);
    });
    const peerPort = await listen(t, peer);
    const base = await mountRawApi(t, timeoutMs);
    const { noteFailure } = bindDirectPeer(t, 'sse-peer', peerPort);
    const response = await fetch(`${base}/hosts/sse-peer/api/sessions/s1/stream`);
    const text = await response.text();
    assert.equal(response.status, 200);
    assert.match(text, /data: alive/);
    assert.equal(noteFailure.mock.callCount(), 0);
});
test('namesVaultBridgeRoute blocks case, encoded, slash, and traversal variants, and proxy strips bridge header', async (t) => {
    for (const blocked of [
        '/vault/bridge',
        '/vault/bridge/status',
        '/VAULT/BRIDGE/status',
        '/Vault/Bridge/requests',
        '/vault/%62ridge/requests',
        '/vault/%2562ridge/requests',
        '/vault//bridge/status',
        '/vault\\bridge/status',
        '/foo/../vault/bridge/status',
        '/%2e%2e/api/vault/bridge/status',
        '/hosts/peer/api/VAULT/bridge/status',
        '/vault/%zz',
    ]) {
        assert.equal((0, relay_handlers_1.namesVaultBridgeRoute)(blocked), true, blocked);
    }
    for (const allowed of ['/vault', '/vault/audit', '/vault/requests/r1/decision', '/vault/bridge-other']) {
        assert.equal((0, relay_handlers_1.namesVaultBridgeRoute)(allowed), false, allowed);
    }
    let seenBridgeHeader = 'not-called';
    const peer = http.createServer((req, res) => {
        seenBridgeHeader = req.headers['x-pi-dish-vault-bridge'];
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
    });
    const peerPort = await listen(t, peer);
    const base = await mountRawApi(t, 1000);
    bindDirectPeer(t, 'vault-peer', peerPort);
    for (const encodedPath of [
        '/hosts/vault-peer/api/VAULT/BRIDGE/status',
        '/hosts/vault-peer/api/vault/%62ridge/status',
        '/hosts/vault-peer/api/vault//bridge/status',
        '/hosts/vault-peer/api/foo/../vault/bridge/status',
    ]) {
        const blocked = await fetch(`${base}${encodedPath}`, {
            method: 'POST',
            headers: { 'X-Pi-Dish-Vault-Bridge': 'local-secret-token' },
        });
        assert.equal(blocked.status, 404, encodedPath);
    }
    assert.equal(seenBridgeHeader, 'not-called', 'blocked bridge paths never reach peer');
    // Allowed fleet route strips X-Pi-Dish-Vault-Bridge before forwarding to peer.
    const ok = await fetch(`${base}/hosts/vault-peer/api/vault`, {
        headers: { 'X-Pi-Dish-Vault-Bridge': 'local-secret-token' },
    });
    assert.equal(ok.status, 200);
    assert.equal(seenBridgeHeader, undefined, 'vault bridge header must never be forwarded across relay hops');
});
test('namesCuRoute normalizes dot segments, encodings, and host prefixes so /api/cu/fill/* traversal variants 404', async (t) => {
    for (const matched of [
        '/cu/fill/pending',
        '/CU/FILL/pending',
        '/%63u/fill/pending',
        '/foo/../cu/fill/pending',
        '/./cu/fill/execute',
        '/%2e%2e/api/cu/fill/pending',
        '/foo/..%2fcu/fill/cancel',
        '/hosts/cu-sandbox/api/foo/../cu/fill/pending',
        '/cu\\fill/pending',
        '/cu/%zz',
    ]) {
        assert.equal((0, relay_handlers_1.namesCuRoute)(matched), true, matched);
    }
    for (const unmatched of ['/sessions/123', '/cu-other/fill/pending', '/vault/cu']) {
        assert.equal((0, relay_handlers_1.namesCuRoute)(unmatched), false, unmatched);
    }
    let peerHit = false;
    const peer = http.createServer((_req, res) => {
        peerHit = true;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
    });
    const peerPort = await listen(t, peer);
    const base = await mountRawApi(t, 1000);
    bindDirectPeer(t, 'cu-peer', peerPort);
    for (const variant of [
        '/hosts/cu-peer/api/cu/fill/pending',
        '/hosts/cu-peer/api/foo/../cu/fill/pending',
        '/hosts/cu-peer/api/./cu/fill/pending',
        '/hosts/cu-peer/api/foo/..%2fcu/fill/pending',
        '/hosts/cu-peer/api/%2e%2e/api/cu/fill/pending',
    ]) {
        const res = await fetch(`${base}${variant}`);
        assert.equal(res.status, 404, variant);
    }
    assert.equal(peerHit, false, 'blocked CU fill traversal variants must never reach peer');
});
test('namesAlertsRoute blocks case, encoded, slash, and traversal variants from peer proxying', async (t) => {
    for (const blocked of [
        '/alerts',
        '/ALERTS',
        '/alerts/',
        '/%61lerts',
        '/%2561lerts',
        '//alerts',
        '/foo/../alerts',
        '/%2e%2e/api/alerts',
        '/hosts/peer/api/alerts',
        '/alerts/%zz',
    ]) {
        assert.equal((0, relay_handlers_1.namesAlertsRoute)(blocked), true, blocked);
    }
    for (const allowed of ['/sessions', '/alerts-other', '/vault/alerts']) {
        assert.equal((0, relay_handlers_1.namesAlertsRoute)(allowed), false, allowed);
    }
    let peerHit = false;
    const peer = http.createServer((_req, res) => {
        peerHit = true;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
    });
    const peerPort = await listen(t, peer);
    const base = await mountRawApi(t, 1000);
    bindDirectPeer(t, 'alerts-peer', peerPort);
    for (const variant of [
        '/hosts/alerts-peer/api/alerts',
        '/hosts/alerts-peer/api/ALERTS',
        '/hosts/alerts-peer/api/%61lerts',
        '/hosts/alerts-peer/api/foo/../alerts',
    ]) {
        const res = await fetch(`${base}${variant}`, { method: 'POST' });
        assert.equal(res.status, 404, variant);
    }
    assert.equal(peerHit, false, 'blocked alerts paths must never reach peer');
});
// --- response headers the browser receives through the relay ---------------
// Headers Node/Express add on the hub itself, not copied from the peer.
const HUB_OWN_HEADERS = new Set(['date', 'connection', 'keep-alive', 'transfer-encoding', 'x-powered-by']);
const relayedNames = (headers) => Object.keys(headers).filter(name => !HUB_OWN_HEADERS.has(name)).sort();
const HUB_CSP = "frame-ancestors 'self'";
// Everything here would act on the hub's origin if it reached the browser.
const HOSTILE_RESPONSE_HEADERS = {
    'set-cookie': ['hub_session=peer; Path=/', 'other=1; Path=/'],
    location: 'https://evil.example/steal',
    'strict-transport-security': 'max-age=31536000; includeSubDomains',
    'access-control-allow-origin': '*',
    'access-control-allow-credentials': 'true',
    'clear-site-data': '"*"',
    refresh: '0; url=https://evil.example/',
    link: '<https://evil.example/x.js>; rel=preload; as=script',
    'x-frame-options': 'ALLOWALL',
    'x-pi-dish-injected': '1',
};
function rawRequest(url) {
    return new Promise((resolve, reject) => {
        http.get(url, (res) => { res.resume(); res.once('end', () => resolve(res)); }).on('error', reject);
    });
}
test('the /hosts API relay passes only allowlisted response headers and sandboxes every document', async (t) => {
    const peer = http.createServer((req, res) => {
        if (req.url === '/api/video') {
            res.writeHead(206, {
                ...HOSTILE_RESPONSE_HEADERS,
                'content-type': 'video/mp4', 'content-length': '4', 'content-range': 'bytes 0-3/10', 'accept-ranges': 'bytes',
                etag: '"v1"', 'last-modified': 'Tue, 08 Dec 2026 00:00:00 GMT', 'cache-control': 'private, no-cache', vary: 'Range',
                'content-disposition': 'attachment; filename="clip.mp4"', 'referrer-policy': 'no-referrer',
            });
            return res.end('abcd');
        }
        if (req.url === '/api/full-video') {
            res.writeHead(200, { 'content-type': 'video/webm', 'content-length': '4' });
            return res.end('abcd');
        }
        // Revalidation keeps the cached body and type but takes this reply's CSP.
        if (req.url === '/api/revalidated') {
            res.writeHead(304, { 'content-type': 'video/mp4', etag: '"v1"', 'content-security-policy': 'img-src *' });
            return res.end();
        }
        if (req.url === '/api/stream') {
            res.writeHead(200, { ...HOSTILE_RESPONSE_HEADERS, 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' });
            return res.end('data: {}\n\n');
        }
        // A Raw view of a peer file: explicit HTML, no CSP, no nosniff.
        if (req.url === '/api/doc') {
            res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
            return res.end('<script>localStorage.length</script>');
        }
        if (req.url === '/api/svg') {
            res.writeHead(200, { 'content-type': 'image/svg+xml', 'content-security-policy': "default-src 'none'; sandbox", 'x-content-type-options': 'nosniff' });
            return res.end('<svg xmlns="http://www.w3.org/2000/svg"/>');
        }
        // Fetch's MIME parse splits on commas and takes the last type, so this is
        // HTML to a browser even though everything before the first `;` reads as video.
        if (req.url === '/api/smuggled') {
            res.writeHead(200, { 'content-type': 'video/mp4; codecs=avc1, text/html' });
            return res.end('<p>x</p>');
        }
        // A redirect the peer issues is never followed on the hub's origin.
        res.writeHead(302, { ...HOSTILE_RESPONSE_HEADERS, location: '/api/elsewhere', 'content-length': '0' });
        res.end();
    });
    const peerPort = await listen(t, peer);
    const base = await mountRawApi(t, 2000);
    bindDirectPeer(t, 'peer', peerPort);
    // Only a full 200 video opens unsandboxed (Chrome leaves a sandboxed video
    // document unloaded); a range or a revalidation is never exempt.
    const fullVideo = await rawRequest(`${base}/hosts/peer/api/full-video`);
    assert.equal(fullVideo.statusCode, 200);
    assert.equal(fullVideo.headers['content-security-policy'], HUB_CSP);
    assert.equal(fullVideo.headers['x-content-type-options'], 'nosniff', 'the hub adds nosniff the peer left out');
    const revalidated = await rawRequest(`${base}/hosts/peer/api/revalidated`);
    assert.equal(revalidated.statusCode, 304);
    assert.equal(revalidated.headers['content-security-policy'], `${HUB_CSP}, img-src *, sandbox`);
    const video = await rawRequest(`${base}/hosts/peer/api/video`);
    assert.equal(video.statusCode, 206);
    assert.deepEqual(relayedNames(video.headers), [
        'accept-ranges', 'cache-control', 'content-disposition', 'content-length', 'content-range', 'content-security-policy',
        'content-type', 'etag', 'last-modified', 'referrer-policy', 'vary', 'x-content-type-options',
    ]);
    assert.equal(video.headers['content-range'], 'bytes 0-3/10');
    assert.equal(video.headers.etag, '"v1"');
    assert.equal(video.headers['content-disposition'], 'attachment; filename="clip.mp4"');
    assert.equal(video.headers['content-security-policy'], `${HUB_CSP}, sandbox`);
    assert.equal(video.headers['x-content-type-options'], 'nosniff');
    assert.equal(video.headers.vary, 'Origin, Range', 'the hub\'s own Vary survives the peer\'s');
    const doc = await rawRequest(`${base}/hosts/peer/api/doc`);
    assert.equal(doc.headers['content-security-policy'], `${HUB_CSP}, sandbox`, 'a peer HTML document opens with an opaque origin');
    assert.equal(doc.headers['x-content-type-options'], 'nosniff');
    const svg = await rawRequest(`${base}/hosts/peer/api/svg`);
    assert.equal(svg.headers['content-security-policy'], `${HUB_CSP}, default-src 'none'; sandbox, sandbox`, 'policies accumulate, none replaced');
    const smuggled = await rawRequest(`${base}/hosts/peer/api/smuggled`);
    assert.equal(smuggled.headers['content-security-policy'], `${HUB_CSP}, sandbox`);
    const stream = await rawRequest(`${base}/hosts/peer/api/stream`);
    assert.equal(stream.statusCode, 200);
    assert.deepEqual(relayedNames(stream.headers), ['cache-control', 'content-security-policy', 'content-type', 'vary', 'x-accel-buffering', 'x-content-type-options']);
    const redirect = await rawRequest(`${base}/hosts/peer/api/redirect`);
    assert.equal(redirect.statusCode, 302);
    assert.deepEqual(relayedNames(redirect.headers), ['content-length', 'content-security-policy', 'vary', 'x-content-type-options']);
});
test('the public artifact relay keeps only the owner\'s own slash redirect and still sandboxes the page', async (t) => {
    const peer = http.createServer((req, res) => {
        const extra = { ...HOSTILE_RESPONSE_HEADERS, 'content-length': '0' };
        if (req.url === '/page/tokA')
            return res.writeHead(302, { ...extra, location: '/page/tokA/' }).end();
        if (req.url === '/page/tokB')
            return res.writeHead(302, { ...extra, location: 'https://evil.example/page/tokB/' }).end();
        if (req.url === '/page/tokA/sub')
            return res.writeHead(302, { ...extra, location: '/page/tokA/' }).end();
        res.writeHead(200, { ...HOSTILE_RESPONSE_HEADERS, 'content-type': 'text/html', 'content-security-policy': "default-src 'none'" });
        res.end('<p>page</p>');
    });
    const peerPort = await listen(t, peer);
    bindDirectPeer(t, 'peer', peerPort);
    const mapped = new Set(['tokA', 'tokB']);
    const store = {
        ...fleetArtifacts,
        get: (token) => (typeof token === 'string' && mapped.has(token) ? { host: 'peer', kind: 'page', createdAt: null } : null),
        isSuppressed: () => false,
        remove: () => false,
    };
    const handlers = (0, relay_handlers_1.createRelayHandlers)({
        fleetArtifacts: store,
        localPageExists: () => false,
        publicBaseUrl: () => undefined,
        hostDescriptor: () => ({ hostId: '00000000-0000-4000-8000-000000000001', label: 'hub', version: '1.0.0', capabilities: {} }),
        upgradeAuthorized: () => false,
    });
    const app = express();
    app.use((_req, res, next) => { res.setHeader('Content-Security-Policy', HUB_CSP); next(); });
    app.get('/page/:token', (req, res) => handlers.publicArtifacts.serve(req, res, 'page'));
    // As publication-handlers' pageAsset does: the rest with its leading slash.
    app.get('/page/:token/*', (req, res) => {
        const params = req.params;
        params[0] = `/${params[0] || ''}`;
        handlers.publicArtifacts.serve(req, res, 'page');
    });
    const base = `http://127.0.0.1:${await listen(t, http.createServer(app))}`;
    const own = await rawRequest(`${base}/page/tokA`);
    assert.equal(own.statusCode, 302);
    assert.equal(own.headers.location, '/page/tokA/');
    assert.equal(own.headers['set-cookie'], undefined);
    for (const pathname of ['/page/tokB', '/page/tokA/sub']) {
        const other = await rawRequest(`${base}${pathname}`);
        assert.equal(other.statusCode, 302, pathname);
        assert.equal(other.headers.location, undefined, `${pathname}: a peer Location other than its own slash form is dropped`);
    }
    const page = await rawRequest(`${base}/page/tokA/`);
    assert.equal(page.statusCode, 200);
    assert.deepEqual(relayedNames(page.headers), ['access-control-allow-origin', 'content-security-policy', 'content-type', 'x-content-type-options']);
    assert.equal(page.headers['access-control-allow-origin'], '*', 'the hub\'s own page CORS, not the peer\'s');
    assert.equal(page.headers['x-content-type-options'], 'nosniff', 'the hub adds nosniff the peer left out');
    assert.match(String(page.headers['content-security-policy']), /^frame-ancestors 'self', default-src 'none', sandbox allow-scripts/);
});
function startFakeTerminalPeer(t) {
    const peer = http.createServer((_req, res) => { res.writeHead(404).end(); });
    peer.on('upgrade', (_req, socket) => {
        socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
            + 'Sec-WebSocket-Accept: peer-accept\r\nSet-Cookie: hub_session=peer; Path=/\r\n'
            + 'Strict-Transport-Security: max-age=31536000\r\nX-Pi-Dish-Injected: 1\r\n\r\n');
        socket.on('error', () => { });
    });
    return listen(t, peer);
}
async function mountUpgradeRelay(t, upgradeAuthorized) {
    const handlers = (0, relay_handlers_1.createRelayHandlers)({
        fleetArtifacts,
        localPageExists: () => false,
        publicBaseUrl: () => undefined,
        hostDescriptor: () => ({ hostId: '00000000-0000-4000-8000-000000000001', label: 'hub', version: '1.0.0', capabilities: {} }),
        upgradeAuthorized,
    });
    const hub = http.createServer((_req, res) => { res.writeHead(404).end(); });
    hub.on('upgrade', (req, socket, head) => {
        if (!handlers.upgrade(req, socket, head, new URL(req.url || '/', 'http://localhost')))
            socket.destroy();
    });
    return listen(t, hub);
}
function terminalUpgrade(port, headers = {}) {
    return new Promise((resolve, reject) => {
        const req = http.request({
            hostname: '127.0.0.1', port, path: '/hosts/peer/api/sessions/s1/terminal',
            headers: {
                Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13',
                'Sec-WebSocket-Key': Buffer.from('0123456789abcdef').toString('base64'), ...headers,
            },
        });
        req.on('response', (res) => { res.resume(); resolve({ status: res.statusCode ?? 0, headers: res.headers }); });
        req.on('upgrade', (res, socket) => { socket.destroy(); resolve({ status: 101, headers: res.headers }); });
        req.on('error', reject);
        req.end();
    });
}
test('a relayed terminal 101 carries only the WebSocket handshake headers', async (t) => {
    bindDirectPeer(t, 'peer', await startFakeTerminalPeer(t));
    const hubPort = await mountUpgradeRelay(t, () => true);
    const upgraded = await terminalUpgrade(hubPort);
    assert.equal(upgraded.status, 101);
    assert.deepEqual(Object.keys(upgraded.headers).sort(), ['connection', 'sec-websocket-accept', 'upgrade']);
    assert.equal(upgraded.headers['sec-websocket-accept'], 'peer-accept');
});
test('without a token, a relayed WebSocket upgrade still refuses a cross-site Origin', async (t) => {
    const previousHome = process.env.HOME;
    const previousToken = process.env.PI_DISH_TOKEN;
    const previousPublic = process.env.PI_DISH_PUBLIC_ORIGINS;
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-relay-origin-'));
    process.env.HOME = home;
    delete process.env.PI_DISH_TOKEN;
    // A tunnel's TLS-terminating front door: the browser's origin is not the Host the hub sees.
    process.env.PI_DISH_PUBLIC_ORIGINS = 'https://pi.example.com';
    t.after(() => {
        if (previousHome === undefined)
            delete process.env.HOME;
        else
            process.env.HOME = previousHome;
        if (previousToken !== undefined)
            process.env.PI_DISH_TOKEN = previousToken;
        if (previousPublic === undefined)
            delete process.env.PI_DISH_PUBLIC_ORIGINS;
        else
            process.env.PI_DISH_PUBLIC_ORIGINS = previousPublic;
        fs.rmSync(home, { recursive: true, force: true });
    });
    const access = (0, access_handlers_1.createAccessHandlers)({
        version: '1.0.0', readDishSettings: () => ({}), sttAvailable: () => false,
        usageLimitsAvailable: () => false, botsAvailable: () => false, knowledgeAvailable: () => false,
    });
    assert.equal(access.hasAuthToken(), false);
    bindDirectPeer(t, 'peer', await startFakeTerminalPeer(t));
    const hubPort = await mountUpgradeRelay(t, access.upgradeAuthorized);
    // The same-origin app (behind a tunnel or on the tailnet, Host names it) and non-browser clients pass.
    assert.equal((await terminalUpgrade(hubPort)).status, 101);
    assert.equal((await terminalUpgrade(hubPort, { Origin: `http://127.0.0.1:${hubPort}` })).status, 101);
    assert.equal((await terminalUpgrade(hubPort, { Host: 'dish.example', Origin: 'https://dish.example' })).status, 101);
    // Host is the local listener (127.0.0.1:<port>), Origin the configured public front door.
    assert.equal((await terminalUpgrade(hubPort, { Origin: 'https://pi.example.com' })).status, 101);
    assert.equal((await terminalUpgrade(hubPort, { Origin: 'https://other.example.com' })).status, 401);
    // An auth proxy's cookie would ride along on a cross-site page's WebSocket.
    assert.equal((await terminalUpgrade(hubPort, { Origin: 'https://evil.example' })).status, 401);
    assert.equal((await terminalUpgrade(hubPort, { Origin: 'null' })).status, 401);
    assert.equal(access.bearerUpgradeAuthorized({ headers: { origin: 'https://evil.example', host: 'dish.example' } }), false);
    assert.equal(access.bearerUpgradeAuthorized({ headers: { origin: 'https://dish.example', host: 'dish.example' } }), true);
});
