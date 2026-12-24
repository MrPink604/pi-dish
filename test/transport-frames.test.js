// Generated tool from test/transport-frames.test.ts; edit that source and run npm run build:tools.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const node_child_process_1 = require("node:child_process");
const node_events_1 = require("node:events");
const node_stream_1 = require("node:stream");
const promises_1 = require("node:timers/promises");
const wire_protocol_js_1 = require("../lib/wire-protocol.js");
const helper_values_js_1 = require("../lib/helper-values.js");
const session_stream_handler_js_1 = require("../lib/session-stream-handler.js");
const stream_delta_js_1 = require("../lib/stream-delta.js");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-frames-'));
process.env.HOME = tmp;
const { BridgeSession } = require('../lib/bridge-session.js');
const { RPCSession } = require('../lib/rpc-session.js');
const { processIdentity } = require('../lib/process-identity.js');
const { validSessionId } = require('../lib/session-key.js');
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
function rpcFixture(t) {
    const stdin = new node_stream_1.PassThrough();
    const stdout = new node_stream_1.PassThrough();
    const stderr = new node_stream_1.PassThrough();
    const stdio = [stdin, stdout, stderr, null, null];
    // Native process/event methods, but no child is spawned or killed by this fixture.
    const proc = Object.assign(new node_child_process_1.ChildProcess(), { pid: process.pid, stdin, stdout, stderr, stdio });
    const id = 'fixture';
    assert.ok(validSessionId(id));
    const session = new RPCSession(id, proc);
    t.after(() => {
        proc.emit('exit', 0);
        for (const stream of [proc.stdin, proc.stdout, proc.stderr])
            stream.destroy();
    });
    return { session, proc };
}
test('transport decoders reject malformed envelopes without interpreting payloads', () => {
    for (const value of [null, undefined, 3, true, 'text', [], {}, { type: 42 }, { type: '' }]) {
        assert.equal((0, wire_protocol_js_1.decodeRPCFrame)(value), null);
        assert.equal((0, wire_protocol_js_1.decodeBridgeFrame)(value), null);
    }
    for (const response of [
        { type: 'response', id: 1 },
        { type: 'response', id: 1, success: 'true' },
        { type: 'response', id: {}, success: true },
        { type: 'response', id: Infinity, success: true },
        { type: 'response', id: 1, success: false, error: {} },
    ]) {
        assert.equal((0, wire_protocol_js_1.decodeRPCFrame)(response), null);
        assert.equal((0, wire_protocol_js_1.decodeBridgeFrame)(response), null);
    }
});
test('response correlation retains numeric/string ids and unknown payloads', () => {
    for (const id of [1, '1', null, undefined]) {
        const response = { type: 'response', id, success: true, data: ['feature-specific'] };
        for (const decode of [wire_protocol_js_1.decodeRPCFrame, wire_protocol_js_1.decodeBridgeFrame]) {
            const frame = decode(response);
            assert.ok(frame && frame.kind === 'response');
            assert.equal(frame.response, response, 'decoding must not rewrite the wire payload');
        }
    }
});
test('unknown agent events remain forwardable and hello decoding grants no ownership', () => {
    const rpc = { type: 'future_event', custom: { value: 123 } };
    assert.deepEqual((0, wire_protocol_js_1.decodeRPCFrame)(rpc), { kind: 'event', event: 'future_event', data: rpc });
    const data = ['opaque', null];
    assert.deepEqual((0, wire_protocol_js_1.decodeBridgeFrame)({ type: 'event', event: 'future_event', data }), { kind: 'event', event: 'future_event', data });
    const hello = { type: 'hello', sessionId: 'unproven' };
    assert.deepEqual((0, wire_protocol_js_1.decodeBridgeFrame)(hello), { kind: 'hello', hello });
    for (const event of [null, 12, {}, ''])
        assert.equal((0, wire_protocol_js_1.decodeBridgeFrame)({ type: 'event', event }), null);
});
test('bridge socket ignores bad frames and continues through a valid response and event', async (t) => {
    const socketPath = path.join(tmp, 'bridge.sock');
    const clients = new Set();
    const server = net.createServer(sock => {
        clients.add(sock);
        sock.on('error', () => { });
        sock.on('data', (chunk) => {
            const command = JSON.parse(chunk.toString());
            assert.ok((0, helper_values_js_1.record)(command));
            const frames = [null, [], { type: 'event', event: 17 },
                { type: 'response', id: command.id, success: 'true', data: 'invalid' },
                { type: 'response', id: command.id, success: true, data: 'valid' },
                { type: 'event', event: 'future_event', data: { preserved: true } }];
            sock.write(frames.map(frame => JSON.stringify(frame)).join('\n') + '\n');
        });
    });
    t.after(async () => {
        for (const sock of clients)
            sock.destroy();
        await new Promise(resolve => server.close(() => resolve()));
    });
    await new Promise(resolve => server.listen(socketPath, resolve));
    const id = 'test';
    assert.ok(validSessionId(id));
    const session = new BridgeSession({ sessionId: id, socketPath, pid: process.pid });
    t.after(() => session.close());
    await session.connect();
    const events = [];
    session.on('future_event', data => events.push(data));
    const forwarded = new Promise(resolve => session.once('future_event', resolve));
    assert.equal(await session.send('test', {}, { timeout: 1000 }), 'valid');
    await forwarded;
    assert.deepEqual(events, [{ preserved: true }]);
    assert.equal(session.alive, true);
});
test('RPC stdio ignores bad response status and still forwards subsequent agent events', async (t) => {
    const { session, proc } = rpcFixture(t);
    const events = [];
    session.on('future_event', data => events.push(data));
    const response = session.send('test', {}, { timeout: 1000 });
    const commandBytes = proc.stdin.read();
    assert.ok(Buffer.isBuffer(commandBytes));
    const command = JSON.parse(commandBytes.toString());
    assert.ok((0, helper_values_js_1.record)(command));
    const event = { type: 'future_event', preserved: true };
    const frames = [null, [], { type: 'response', id: command.id, success: 'true', data: 'invalid' },
        { type: 'response', id: command.id, success: true, data: 'valid' }, event];
    proc.stdout.write(frames.map(frame => JSON.stringify(frame)).join('\n') + '\n');
    assert.equal(await response, 'valid');
    assert.deepEqual(events, [event]);
    assert.equal(session.alive, true);
});
test('RPC reconstructs text, thinking and tool-call deltas without mutating prior snapshots', (t) => {
    const { session } = rpcFixture(t);
    const snapshots = [];
    session.on('message_update', data => {
        assert.ok((0, helper_values_js_1.record)(data) && (0, helper_values_js_1.record)(data.message));
        snapshots.push(data.message);
    });
    const start = { role: 'assistant', content: [], timestamp: 123, customMetadata: { kept: true } };
    session._handleMessage({ type: 'message_start', message: start });
    const update = (event) => session._handleMessage({ type: 'message_update', assistantMessageEvent: event });
    update({ type: 'text_start', contentIndex: 0 });
    update({ type: 'text_delta', contentIndex: 0, delta: 'hello' });
    update({ type: 'text_delta', contentIndex: 0, delta: ' world' });
    update({ type: 'text_end', contentIndex: 0, content: 'hello world!' });
    update({ type: 'thinking_start', contentIndex: 1 });
    update({ type: 'thinking_delta', contentIndex: 1, delta: 'reasoning' });
    update({ type: 'thinking_end', contentIndex: 1, content: 'reasoning complete' });
    const tool = { type: 'toolCall', id: 't1', name: 'Read', arguments: { path: 'README.md' } };
    update({ type: 'toolcall_end', contentIndex: 2, toolCall: tool });
    const content = [
        { type: 'text', text: 'hello world!' },
        { type: 'thinking', thinking: 'reasoning complete' }, tool,
    ];
    assert.deepEqual(snapshots.at(-1), { ...start, content });
    assert.deepEqual(start.content, [], 'wire message_start remains untouched');
    const firstSnapshot = snapshots[0];
    assert.ok(firstSnapshot && Array.isArray(firstSnapshot.content));
    const firstBlock = firstSnapshot.content[0];
    assert.ok((0, helper_values_js_1.record)(firstBlock));
    assert.equal(firstBlock.text, '', 'later deltas cannot mutate already emitted snapshots');
    for (const event of [
        { type: 'text_delta', contentIndex: -1, delta: 'bad' },
        { type: 'text_delta', contentIndex: '__proto__', delta: 'bad' },
        { type: 'text_delta', contentIndex: 0, delta: {} },
        { type: 'thinking_end', contentIndex: 1, content: [] },
    ])
        update(event);
    assert.deepEqual(snapshots.at(-1)?.content, content, 'malformed delta fields do not corrupt the snapshot');
    const final = { ...start, content, stopReason: 'stop', usage: { totalTokens: 10 } };
    update({ type: 'done', message: final });
    assert.deepEqual(snapshots.at(-1), final);
    const error = { ...final, stopReason: 'error', errorMessage: 'provider stopped' };
    update({ type: 'error', error });
    assert.deepEqual(snapshots.at(-1), error);
    session._handleMessage({ type: 'message_end', message: error });
    assert.equal(session.streamingAssistantMessage, null);
});
test('RPC recovery observation retains fail-closed handling of null bridge claims', (t) => {
    const { session } = rpcFixture(t);
    session.sessionFile = path.join(tmp, 'session.jsonl');
    const dir = path.join(tmp, '.pi', 'dish', 'sessions');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'invalid.json');
    fs.writeFileSync(file, 'null');
    try {
        assert.throws(() => session._canObserveRecovery(), TypeError);
    }
    finally {
        fs.rmSync(file);
    }
});
test('RPC recovery observation preserves coercible process proof and sticky bridge ownership', (t) => {
    const { session } = rpcFixture(t);
    session.sessionFile = path.join(tmp, 'session.jsonl');
    const identity = processIdentity(process.pid);
    assert.ok(identity);
    const dir = path.join(tmp, '.pi', 'dish', 'sessions');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'owned.json');
    fs.writeFileSync(file, JSON.stringify({
        recoveryObservation: true, harnessId: 'pi', sessionFile: session.sessionFile,
        pid: String(identity.pid), startTime: Number(identity.startTime),
    }));
    try {
        assert.equal(session._canObserveRecovery(), false);
        assert.equal(session.recoveryBridgeOwned, true);
    }
    finally {
        fs.rmSync(file);
    }
    assert.equal(session._canObserveRecovery(), false, 'removing the bridge claim must not transfer recovery ownership');
});
function createMockSse(query = {}) {
    const req = Object.assign(new node_events_1.EventEmitter(), {
        params: { id: 'stream-delta-session' },
        query,
        destroyed: false,
    });
    const chunks = [];
    const res = Object.assign(new node_events_1.EventEmitter(), {
        destroyed: false,
        writableEnded: false,
        setHeader() { },
        write(chunk) { chunks.push(chunk); return true; },
        flush() { },
        end() { this.writableEnded = true; return this; },
    });
    const frames = () => chunks.join('').split('\n\n').flatMap(raw => {
        let event = '';
        let dataText = '';
        for (const line of raw.split('\n')) {
            if (line.startsWith('event: '))
                event = line.slice(7);
            else if (line.startsWith('data: '))
                dataText = line.slice(6);
        }
        if (!event)
            return [];
        return [{ event, data: dataText ? JSON.parse(dataText) : null }];
    });
    const close = () => { req.destroyed = true; req.emit('close'); };
    return { req: req, res: res, frames, close };
}
function createFakeLiveSession() {
    const emitter = new node_events_1.EventEmitter();
    return Object.assign(emitter, {
        turnInProgress: false,
        compacting: false,
        runningToolCalls: new Map(),
        extUIState: null,
    });
}
test('session stream sends omp\'s stored prediction once per finished turn and on reconnect, never a retired one', async (t) => {
    const file = path.join(tmp, 'prediction.jsonl');
    const append = (...entries) => fs.appendFileSync(file, entries.map(entry => JSON.stringify(entry) + '\n').join(''));
    const message = (id, parentId, role) => ({ type: 'message', id, parentId, message: { role, content: [] } });
    const predicted = (id, parentId, reply) => ({ type: 'model_usage', id, parentId, purpose: 'composer-prediction', stopReason: 'stop', completion: { reply, offered: true } });
    append({ type: 'session', id: 's' }, message('u1', null, 'user'), message('a1', 'u1', 'assistant'));
    const id = 'predicting';
    assert.ok(validSessionId(id));
    let leaf = 'a1', gate = Promise.resolve();
    const bridge = (harnessId) => {
        const live = new BridgeSession({ sessionId: id, socketPath: path.join(tmp, 'none.sock'), pid: process.pid, harnessId, sessionFile: file });
        live.readTreeLeaf = async () => { const leafId = leaf; await gate; return { leafId }; };
        return live;
    };
    const open = async (live) => {
        const sse = createMockSse({});
        t.after(sse.close);
        await (0, session_stream_handler_js_1.createSessionStreamHandler)({
            getLiveSession: async () => live, viewers: new Map(), heartbeatMs: 0, predictionPollMs: 5, privateUnlocked: () => true, mayBePrivate: () => false,
        })(sse.req, sse.res, () => { });
        return () => sse.frames().filter(frame => frame.event === 'prompt_prediction').map(frame => frame.data);
    };
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
    const settle = async () => {
        for (let poll = 0; poll < 4; poll++) {
            t.mock.timers.tick(5);
            await (0, promises_1.setImmediate)();
        }
    };
    const omp = bridge('omp');
    const predictions = await open(omp);
    omp.emit('agent_end', {});
    await settle();
    assert.deepEqual(predictions(), [], 'nothing before omp stores one');
    append(predicted('p1', 'a1', 'run the tests'));
    leaf = 'p1';
    await settle();
    assert.deepEqual(predictions(), [{ id: 'p1', text: 'run the tests' }]);
    assert.deepEqual((await open(omp))(), [], 'the connect replay is not synchronous');
    const reconnected = await open(omp), pi = await open(bridge('pi'));
    await settle();
    assert.deepEqual(reconnected(), [{ id: 'p1', text: 'run the tests' }]);
    assert.deepEqual(pi(), [], 'other harnesses have no such entry');
    leaf = 'u1'; // omp's /tree moved the leaf without writing it
    const moved = await open(omp);
    await settle();
    assert.deepEqual(moved(), []);
    append(message('u2', 'p1', 'user'), message('a2', 'u2', 'assistant'));
    leaf = 'a2';
    const late = await open(omp);
    omp.emit('agent_end', {});
    omp.turnInProgress = true;
    omp.emit('turn_start', {});
    append(predicted('p2', 'a2', 'too late'));
    leaf = 'p2';
    await settle();
    assert.deepEqual(late(), [], 'a new turn retires the lookup');
    assert.equal(predictions().length, 1);
    // A lookup still waiting for the leaf when the next turn runs, whose messages are not in the file yet.
    omp.turnInProgress = false;
    const standing = await open(omp);
    await settle();
    assert.deepEqual(standing(), [{ id: 'p2', text: 'too late' }]);
    for (const ends of [['turn_end'], ['turn_end', 'agent_end']]) {
        leaf = 'p2';
        let resolve = () => { };
        gate = new Promise(done => { resolve = done; });
        const raced = await open(omp);
        await settle();
        leaf = 'a3';
        gate = Promise.resolve();
        omp.turnInProgress = true;
        omp.emit('turn_start', {});
        omp.turnInProgress = false;
        for (const event of ends)
            omp.emit(event, {});
        resolve();
        await settle();
        assert.deepEqual(raced(), [], `the old lookup is void after ${ends.join(', ')}`);
    }
    append(message('u3', 'p2', 'user'), message('a3', 'u3', 'assistant'), predicted('p3', 'a3', 'NO_PREDICTION'));
    leaf = 'p3';
    const declined = await open(omp);
    await settle();
    assert.deepEqual(declined(), [], 'a turn missed while disconnected, answered with no prediction, replays none');
});
test('session stream handler sends byte-identical full frames to old clients without delta=1', async () => {
    const live = createFakeLiveSession();
    const handler = (0, session_stream_handler_js_1.createSessionStreamHandler)({
        getLiveSession: async () => live,
        viewers: new Map(),
        heartbeatMs: 0,
        privateUnlocked: () => true, mayBePrivate: () => false,
    });
    const sse = createMockSse({});
    await handler(sse.req, sse.res, () => { });
    try {
        const init = sse.frames().find(f => f.event === 'init');
        assert.deepEqual(init?.data, { turnInProgress: false, compacting: false }, 'old client init carries no delta field');
        const msg1 = { role: 'assistant', timestamp: 100, content: [{ type: 'text', text: 'Hello' }] };
        const msg2 = { role: 'assistant', timestamp: 100, content: [{ type: 'text', text: 'Hello world' }] };
        live.emit('message_update', { message: msg1 });
        await new Promise(r => setTimeout(r, 65));
        live.emit('message_update', { message: msg2 });
        await new Promise(r => setTimeout(r, 65));
        const updates = sse.frames().filter(f => f.event === 'message_update');
        const deltas = sse.frames().filter(f => f.event === 'message_delta');
        assert.equal(deltas.length, 0);
        assert.deepEqual(updates.map(u => u.data), [{ message: msg1 }, { message: msg2 }]);
    }
    finally {
        sse.close();
    }
});
test('session stream handler ?delta=1 negotiates, reconstructs multi-block/unicode/emoji, and falls back on non-append/toolCall/envelope edits', async () => {
    const live = createFakeLiveSession();
    const handler = (0, session_stream_handler_js_1.createSessionStreamHandler)({
        getLiveSession: async () => live,
        viewers: new Map(),
        heartbeatMs: 0,
        privateUnlocked: () => true, mayBePrivate: () => false,
    });
    const sse = createMockSse({ delta: '1' });
    await handler(sse.req, sse.res, () => { });
    try {
        const init = sse.frames().find(f => f.event === 'init');
        assert.deepEqual(init?.data, { turnInProgress: false, compacting: false, delta: 1 });
        // Emit snapshots separated past the 50ms coalesce window; verify wire reconstruction matches exact source.
        const steps = [
            {
                label: 'base with Devanagari + split high surrogate',
                msg: { role: 'assistant', timestamp: 100, model: 'm1', content: [{ type: 'thinking', thinking: 'Plan नम' }, { type: 'text', text: 'Hi \uD83D' }] },
                expectedEvent: 'message_update', expectDeltaMeta: true,
            },
            {
                label: 'append low surrogate + ZWJ emoji + Devanagari completion',
                msg: { role: 'assistant', timestamp: 100, model: 'm1', content: [{ type: 'thinking', thinking: 'Plan नमस्ते' }, { type: 'text', text: 'Hi \uD83D\uDE80 🚀 👨‍👩‍👧‍👦' }] },
                expectedEvent: 'message_delta',
            },
            {
                label: 'append new trailing text block',
                msg: { role: 'assistant', timestamp: 100, model: 'm1', content: [{ type: 'thinking', thinking: 'Plan नमस्ते' }, { type: 'text', text: 'Hi \uD83D\uDE80 🚀 👨‍👩‍👧‍👦' }, { type: 'text', text: 'Block 2' }] },
                expectedEvent: 'message_delta',
            },
            {
                label: 'non-append mid-stream rewrite (same block count, longer text) forces full frame with new base',
                msg: { role: 'assistant', timestamp: 100, model: 'm1', content: [{ type: 'thinking', thinking: 'Revised plan longer' }, { type: 'text', text: 'Hi \uD83D\uDE80 🚀 👨‍👩‍👧‍👦' }, { type: 'text', text: 'Block 2' }] },
                expectedEvent: 'message_update', expectDeltaMeta: true,
            },
            {
                label: 'block removal mid-stream forces full frame with new base',
                msg: { role: 'assistant', timestamp: 100, model: 'm1', content: [{ type: 'thinking', thinking: 'Revised' }, { type: 'text', text: 'Hi \uD83D\uDE80 🚀 👨‍👩‍👧‍👦' }] },
                expectedEvent: 'message_update', expectDeltaMeta: true,
            },
            {
                label: 'append after rewrite resumes delta on new base',
                msg: { role: 'assistant', timestamp: 100, model: 'm1', content: [{ type: 'thinking', thinking: 'Revised plan' }, { type: 'text', text: 'Hi \uD83D\uDE80 🚀 👨‍👩‍👧‍👦!' }] },
                expectedEvent: 'message_delta',
            },
            {
                label: 'toolCall block forces full frame without delta meta',
                msg: { role: 'assistant', timestamp: 100, model: 'm1', content: [{ type: 'thinking', thinking: 'Revised plan' }, { type: 'toolCall', id: 'tc1', name: 'bash', arguments: { command: 'ls' } }] },
                expectedEvent: 'message_update', expectDeltaMeta: false,
            },
            {
                label: 'new envelope timestamp starts fresh base',
                msg: { role: 'assistant', timestamp: 200, model: 'm1', content: [{ type: 'text', text: 'Second msg' }] },
                expectedEvent: 'message_update', expectDeltaMeta: true,
            },
            {
                label: 'envelope change on append-compatible text still forces full frame with new base',
                msg: { role: 'assistant', timestamp: 201, model: 'm1', content: [{ type: 'text', text: 'Second msg extended' }] },
                expectedEvent: 'message_update', expectDeltaMeta: true,
            },
        ];
        let curBlocks = null;
        let curBase = 0;
        let curSeq = 0;
        let seenCount = sse.frames().length;
        for (const step of steps) {
            live.emit('message_update', { message: step.msg });
            await new Promise(r => setTimeout(r, 65));
            const all = sse.frames();
            const emitted = all.slice(seenCount);
            seenCount = all.length;
            assert.equal(emitted.length, 1, `${step.label}: expected 1 frame`);
            const frame = emitted[0];
            assert.equal(frame.event, step.expectedEvent, `${step.label}: event mismatch`);
            assert.ok((0, helper_values_js_1.record)(frame.data));
            if (frame.event === 'message_update') {
                assert.deepEqual(frame.data.message, step.msg);
                if (step.expectDeltaMeta) {
                    const meta = (0, stream_delta_js_1.decodeDeltaBaseMeta)(frame.data.delta);
                    assert.ok(meta, `${step.label}: expected valid delta base meta`);
                    assert.ok(meta.base > curBase, `${step.label}: base id must advance`);
                    curBase = meta.base;
                    curSeq = 0;
                    curBlocks = (0, stream_delta_js_1.extractDeltaBlocks)(frame.data.message);
                    assert.ok(curBlocks);
                    const integrity = (0, stream_delta_js_1.deltaBlocksIntegrity)(curBlocks);
                    assert.equal(integrity.len, meta.len);
                    assert.equal(integrity.hash, meta.hash);
                }
                else {
                    assert.equal(frame.data.delta, undefined, `${step.label}: toolCall frame must not advertise delta meta`);
                    curBlocks = null;
                }
            }
            else {
                const parsed = (0, stream_delta_js_1.decodeDeltaFrame)(frame.data);
                assert.ok(parsed, `${step.label}: expected valid delta frame`);
                assert.equal(parsed.base, curBase);
                assert.equal(parsed.seq, curSeq + 1);
                assert.ok(curBlocks);
                const applied = (0, stream_delta_js_1.applyDeltaPatches)(curBlocks, parsed);
                assert.ok(applied, `${step.label}: delta patch application failed`);
                curBlocks = applied;
                curSeq = parsed.seq;
                assert.deepEqual(curBlocks, (0, stream_delta_js_1.extractDeltaBlocks)(step.msg), `${step.label}: reconstructed blocks must match exactly`);
            }
        }
    }
    finally {
        sse.close();
    }
});
test('applyDeltaPatches rejects corrupted checksum, length, block type, and out-of-bounds index without mutating base', () => {
    const base = [{ type: 'text', text: 'hello' }];
    const next = [{ type: 'text', text: 'hello world' }];
    const good = (0, stream_delta_js_1.deltaBlocksIntegrity)(next);
    assert.deepEqual((0, stream_delta_js_1.applyDeltaPatches)(base, { base: 1, seq: 1, len: good.len, hash: good.hash, blocks: [{ i: 0, type: 'text', append: ' world' }] }), next);
    assert.equal((0, stream_delta_js_1.applyDeltaPatches)(base, { base: 1, seq: 1, len: good.len, hash: '00000000', blocks: [{ i: 0, type: 'text', append: ' world' }] }), null);
    assert.equal((0, stream_delta_js_1.applyDeltaPatches)(base, { base: 1, seq: 1, len: good.len + 1, hash: good.hash, blocks: [{ i: 0, type: 'text', append: ' world' }] }), null);
    assert.equal((0, stream_delta_js_1.applyDeltaPatches)(base, { base: 1, seq: 1, len: good.len, hash: good.hash, blocks: [{ i: 0, type: 'thinking', append: ' world' }] }), null);
    assert.equal((0, stream_delta_js_1.applyDeltaPatches)(base, { base: 1, seq: 1, len: good.len, hash: good.hash, blocks: [{ i: 5, type: 'text', append: ' world' }] }), null);
    assert.deepEqual(base, [{ type: 'text', text: 'hello' }], 'failed patches must never mutate the base blocks');
    // Fixed-width UTF-16 hashing must distinguish byte-boundary collisions (0x0141,0x0042 vs 0x0041,0x4201).
    const a = (0, stream_delta_js_1.deltaBlocksIntegrity)([{ type: 'text', text: 'ŁB' }]);
    const b = (0, stream_delta_js_1.deltaBlocksIntegrity)([{ type: 'text', text: 'A䈁' }]);
    assert.equal(a.len, b.len);
    assert.notEqual(a.hash, b.hash, 'fixed-width UTF-16 hashing must separate ŁB from A䈁');
});
test('session_switch discards any pending coalesced message_update for both legacy and delta streams', async () => {
    for (const query of [{}, { delta: '1' }]) {
        const live = createFakeLiveSession();
        const handler = (0, session_stream_handler_js_1.createSessionStreamHandler)({
            getLiveSession: async () => live,
            viewers: new Map(),
            heartbeatMs: 0,
            privateUnlocked: () => true, mayBePrivate: () => false,
        });
        const sse = createMockSse(query);
        await handler(sse.req, sse.res, () => { });
        try {
            // First update flushes immediately and arms the 50ms coalesce window.
            live.emit('message_update', { message: { role: 'assistant', timestamp: 1, content: [{ type: 'text', text: 'initial' }] } });
            // Second update is queued pending inside the coalesce window, then superseded by session_switch.
            live.emit('message_update', { message: { role: 'assistant', timestamp: 1, content: [{ type: 'text', text: 'initial STALE_PRE_SWITCH' }] } });
            live.emit('session_switch', { sessionId: 'next-session', previousSessionId: 'prev-session' });
            await new Promise(r => setTimeout(r, 80));
            const frames = sse.frames();
            const switchIdx = frames.findIndex(f => f.event === 'session_switch');
            assert.ok(switchIdx >= 0, `expected session_switch frame for query=${JSON.stringify(query)}`);
            const afterSwitch = frames.slice(switchIdx + 1);
            assert.deepEqual(afterSwitch, [], `pending pre-switch update must not flush after session_switch for query=${JSON.stringify(query)}`);
        }
        finally {
            sse.close();
        }
    }
});
