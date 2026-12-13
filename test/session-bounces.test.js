// Generated tool from test/session-bounces.test.ts; edit that source and run npm run build:tools.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const test = require("node:test");
const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const session_bounces_1 = require("../lib/session-bounces");
const session_discovery_1 = require("../lib/session-discovery");
const bridge_session_1 = require("../lib/bridge-session");
const session_ownership_1 = require("../lib/session-ownership");
const session_key_1 = require("../lib/session-key");
const tmux = require("../lib/tmux");
function deferred() {
    let resolve;
    const promise = new Promise(r => { resolve = r; });
    assert.ok(resolve);
    return { promise, resolve };
}
function fixture(overrides = {}) {
    const runtime = { generation: 1, blockers: ['Working'], eligible: true };
    const actions = [];
    const scheduler = (0, session_bounces_1.createSessionBounces)({
        catalog: () => [{ id: 'parent', name: 'Parent', harnessId: 'omp' }],
        capture: () => ({ generation: runtime.generation }),
        inspect: async (authority) => authority.generation === runtime.generation
            ? { eligible: runtime.eligible, reason: 'Ownership lost', blockers: runtime.blockers }
            : { eligible: false, reason: 'Runtime replaced', blockers: [] },
        execute: async (authority) => { actions.push(authority.generation); return { replacementId: 'replacement' }; },
        ...overrides,
    });
    return { scheduler, runtime, actions };
}
test('waiting targets execute only once after blockers clear; duplicates and unknown IDs grant no authority', async () => {
    const { scheduler, runtime, actions } = fixture();
    const first = scheduler.enqueue('restart', ['parent']);
    const duplicate = scheduler.enqueue('reload', ['parent', 'unknown']);
    assert.deepEqual(duplicate.targets.map(t => t.status), ['skipped', 'skipped']);
    await scheduler.tick();
    assert.deepEqual(actions, []);
    const waiting = (await scheduler.list()).find(op => op.id === first.id);
    assert.ok(waiting);
    const reason = waiting.targets[0].reason;
    assert.ok(typeof reason === 'string');
    assert.match(reason, /Working/);
    runtime.blockers = [];
    await scheduler.tick();
    await scheduler.tick();
    assert.deepEqual(actions, [1]);
    const completed = (await scheduler.list()).find(op => op.id === first.id);
    assert.ok(completed);
    const result = completed.targets[0];
    assert.equal(result.status, 'completed');
    assert.equal(result.replacementId, 'replacement');
});
test('each target is reported once when it ends, with its outcome and reason', async () => {
    const ended = [];
    const { scheduler, runtime } = fixture({ settled: target => ended.push(target) });
    const first = scheduler.enqueue('restart', ['parent']);
    await scheduler.tick();
    assert.deepEqual(ended, [], 'a waiting target is not reported');
    runtime.blockers = [];
    await scheduler.tick();
    await scheduler.tick();
    assert.deepEqual(ended, [{ sessionId: 'parent', name: 'Parent', harnessId: 'omp', status: 'completed', reason: null, replacementId: 'replacement' }]);
    scheduler.cancel(first.id);
    runtime.blockers = ['Working'];
    const second = scheduler.enqueue('restart', ['parent']);
    scheduler.cancel(second.id);
    assert.deepEqual(ended.slice(1), [{ sessionId: 'parent', name: 'Parent', harnessId: 'omp', status: 'cancelled', reason: 'Cancelled before execution.' }]);
});
test('replaced runtime and revoked ownership are skipped, never inherited by queued work', async () => {
    const { scheduler, runtime, actions } = fixture();
    scheduler.enqueue('restart', ['parent']);
    runtime.generation++;
    runtime.blockers = [];
    await scheduler.tick();
    assert.equal((await scheduler.list())[0].targets[0].status, 'skipped');
    scheduler.enqueue('restart', ['parent']);
    runtime.eligible = false;
    await scheduler.tick();
    assert.equal((await scheduler.list())[0].targets[0].status, 'skipped');
    assert.deepEqual(actions, []);
});
test('cancel wins while safety inspection is awaiting, but never interrupts executing work', async () => {
    const inspection = deferred();
    const started = deferred();
    const finish = deferred();
    let executeCount = 0;
    const { scheduler } = fixture({
        inspect: () => inspection.promise,
        execute: async () => { executeCount++; started.resolve(); await finish.promise; },
    });
    const first = scheduler.enqueue('restart', ['parent']);
    const tick = scheduler.tick();
    const cancelled = scheduler.cancel(first.id);
    assert.ok(cancelled);
    assert.equal(cancelled.targets[0].status, 'cancelled');
    inspection.resolve({ eligible: true, blockers: [] });
    await tick;
    assert.equal(executeCount, 0);
    const second = scheduler.enqueue('restart', ['parent']);
    const secondTick = scheduler.tick();
    await started.promise;
    const executing = scheduler.cancel(second.id);
    assert.ok(executing);
    assert.equal(executing.targets[0].status, 'executing');
    const concurrentTick = scheduler.tick();
    finish.resolve();
    await Promise.all([secondTick, concurrentTick]);
    assert.equal(executeCount, 1);
});
test('failures are terminal without duplicate retries; explicit pre-action busy refusal returns to waiting', async () => {
    let attempts = 0;
    const { scheduler, runtime } = fixture({ execute: async () => {
            attempts++;
            if (attempts === 1)
                return { waiting: true, reason: 'New turn arrived' };
            throw new Error('Replacement failed to register');
        } });
    runtime.blockers = [];
    scheduler.enqueue('restart', ['parent']);
    await scheduler.tick();
    assert.equal((await scheduler.list())[0].targets[0].status, 'waiting');
    await scheduler.tick();
    await scheduler.tick();
    assert.equal(attempts, 2);
    assert.equal((await scheduler.list())[0].targets[0].status, 'failed');
});
test('operation retention is bounded without evicting pending authority', async () => {
    const { scheduler, runtime } = fixture({ maxOperations: 2 });
    scheduler.enqueue('restart', ['parent']);
    scheduler.enqueue('restart', ['unknown']);
    scheduler.enqueue('restart', ['other']);
    assert.equal((await scheduler.list()).length, 2);
    runtime.blockers = [];
    await scheduler.tick();
    scheduler.enqueue('restart', ['parent']);
    assert.equal((await scheduler.list()).length, 2);
    assert.throws(() => scheduler.enqueue('force', ['parent']), /mode/);
});
test('unknown activity, dialogs mid-turn, queued input and background jobs all block idle safety', () => {
    const sessionId = 'parent';
    assert.ok((0, session_key_1.validSessionId)(sessionId));
    const live = new bridge_session_1.BridgeSession({ sessionId, socketPath: '/unused-lifecycle' });
    live.alive = true;
    live.turnInProgress = false;
    live.compacting = false;
    const state = { turnInProgress: false, compacting: false,
        lifecycle: { idle: true, pendingMessages: false, pendingDialogs: 0, backgroundWork: false } };
    assert.deepEqual((0, session_bounces_1.lifecycleBlockers)(state, live), []);
    assert.match((0, session_bounces_1.lifecycleBlockers)({}, live).join(' '), /unknown/);
    const blocked = (0, session_bounces_1.lifecycleBlockers)({ ...state, turnInProgress: true,
        lifecycle: { idle: false, pendingMessages: true, pendingDialogs: 1, backgroundWork: true } }, live).join(' ');
    for (const reason of [/turn/, /queued input/, /dialogs/, /background/])
        assert.match(blocked, reason);
});
function productionFixture(t) {
    const sessionId = 'parent';
    assert.ok((0, session_key_1.validSessionId)(sessionId));
    const claim = { sessionId, socketPath: '/unused-original', sessionFile: '/parent.jsonl',
        harnessId: 'pi', pid: 42, startTime: '100', bridgeInstanceId: 'original', capabilities: { guardedReload: true } };
    const paneProcess = { pid: 41, startTime: '90' };
    const live = new bridge_session_1.BridgeSession(claim);
    live.alive = true;
    const state = { turnInProgress: false, compacting: false,
        lifecycle: { idle: true, pendingMessages: false, pendingDialogs: 0, backgroundWork: false } };
    const actions = [];
    const authority = { sessionId: 'parent', harnessId: 'pi', sessionFile: claim.sessionFile, rpc: null, reg: claim,
        spawn: { socket: '/unused-tmux', paneId: '%1', paneProcess } };
    t.mock.method(tmux, 'paneProcessIdentity', async () => paneProcess);
    t.mock.method(live, 'send', async (command) => {
        if (command === 'get_state')
            return state;
        assert.equal(command, 'guarded_reload');
        actions.push('reload');
        return {};
    });
    const ownership = {
        captureBounceAuthority: () => authority,
        bounceIdentityFailure: () => null,
        getLiveSession: async () => live,
        refreshRegisteredSession: () => claim,
    };
    const operations = {
        beginBounceAction: (_id, session) => { session.bounceExecuting = true; },
        endBounceAction: (_id, session) => { session.bounceExecuting = false; },
        restartSession: async (_id, options) => {
            assert.ok(options?.beforeAction);
            const guard = await options.beforeAction();
            guard();
            actions.push('restart');
            return { kind: 'stopped', replacement: { id: 'replacement', placement: 'tmux' } };
        },
        hibernateSession: async (_id, options) => {
            const guard = await options.beforeAction();
            guard();
            actions.push('hibernate');
            return { kind: 'stopped' };
        },
    };
    const scheduler = (0, session_bounces_1.createSessionBounceRuntime)({
        operations, ownership, catalog: () => [{ id: 'parent', name: 'Parent', harnessId: 'pi' }],
    });
    t.after(() => scheduler.stop());
    return { scheduler, ownership, operations, live, state, claim, actions };
}
test('hibernation stops only through the shared final guard and is not a bulk mode', async (t) => {
    const { scheduler, operations, ownership, state, actions } = productionFixture(t);
    const lifecycle = (0, session_bounces_1.createSessionLifecycleActions)({ operations, ownership });
    const authority = lifecycle.capture({ id: 'parent', harnessId: 'pi' });
    assert.ok(authority);
    const inspected = await lifecycle.inspect(authority, 'hibernate');
    assert.deepEqual(inspected.blockers, []);
    // A turn that starts after inspection is caught at the stop boundary.
    state.turnInProgress = true;
    await assert.rejects(lifecycle.execute(authority, 'hibernate', inspected), (error) => error instanceof session_ownership_1.LifecycleInterruption && error.disposition === 'waiting');
    assert.deepEqual(actions, []);
    state.turnInProgress = false;
    await lifecycle.execute(authority, 'hibernate', inspected);
    assert.deepEqual(actions, ['hibernate']);
    assert.throws(() => scheduler.enqueue('hibernate', ['parent']), /reload or restart/);
});
test('production safety rejects transient activity during inspection even when the reply is idle', async (t) => {
    const { scheduler, live, state, actions } = productionFixture(t);
    const reading = deferred();
    const reply = deferred();
    const send = t.mock.method(live, 'send', async () => { reading.resolve(); return reply.promise; });
    const queued = scheduler.enqueue('restart', ['parent']);
    const tick = scheduler.tick();
    await reading.promise;
    live.emit('message_start', {});
    reply.resolve(state);
    await tick;
    assert.equal((await scheduler.list())[0].targets[0].status, 'waiting');
    assert.deepEqual(actions, []);
    assert.equal(Object.hasOwn(queued.targets[0], 'authority'), false);
    send.mock.restore();
    await scheduler.tick();
    assert.deepEqual(actions, ['restart']);
});
test('production execution rechecks activity after the last await and releases execution exclusion on waiting', async (t) => {
    const { scheduler, operations, live, actions } = productionFixture(t);
    const prepared = deferred();
    const proceed = deferred();
    const restart = t.mock.method(operations, 'restartSession', async (_id, options) => {
        assert.ok(options?.beforeAction);
        const guard = await options.beforeAction();
        prepared.resolve();
        await proceed.promise;
        guard();
        actions.push('unsafe restart');
        return { kind: 'stopped' };
    });
    scheduler.enqueue('restart', ['parent']);
    const tick = scheduler.tick();
    await prepared.promise;
    live.emit('queue_update', {});
    proceed.resolve();
    await tick;
    assert.equal((await scheduler.list())[0].targets[0].status, 'waiting');
    assert.equal(live.bounceExecuting, false);
    assert.deepEqual(actions, []);
    restart.mock.restore();
    await scheduler.tick();
    assert.deepEqual(actions, ['restart']);
    assert.equal((await scheduler.list())[0].targets[0].status, 'completed');
});
test('production restart distinguishes pre-action refusal from a stopped replacement with the same status', async (t) => {
    const { scheduler, operations } = productionFixture(t);
    t.mock.method(operations, 'restartSession', async () => ({ kind: 'no-action', status: 409, error: 'Ownership changed' }));
    scheduler.enqueue('restart', ['parent']);
    await scheduler.tick();
    assert.equal((await scheduler.list())[0].targets[0].status, 'skipped');
    t.mock.method(operations, 'restartSession', async () => ({
        kind: 'replacement-not-ready', stopped: true, status: 409, error: 'Replacement identity changed',
    }));
    scheduler.enqueue('restart', ['parent']);
    await scheduler.tick();
    await scheduler.tick();
    assert.equal((await scheduler.list())[0].targets[0].status, 'failed');
});
test('guarded reload completes only after a new connected claim on the captured process and transcript', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { scheduler, ownership, live, claim, actions } = productionFixture(t);
    let observed = claim;
    let connected = live;
    let polled = deferred();
    t.mock.method(ownership, 'refreshRegisteredSession', () => { polled.resolve(); return observed; });
    t.mock.method(ownership, 'getLiveSession', async () => connected);
    const operation = scheduler.enqueue('reload', ['parent']);
    const tick = scheduler.tick();
    await polled.promise;
    const initialCancellation = scheduler.cancel(operation.id);
    assert.ok(initialCancellation);
    assert.equal(initialCancellation.targets[0].status, 'executing');
    observed = { ...claim, bridgeInstanceId: 'replacement', socketPath: '/unused-replacement', startTime: '101' };
    connected = new bridge_session_1.BridgeSession(observed);
    connected.alive = true;
    polled = deferred();
    t.mock.timers.tick(100);
    await polled.promise;
    const wrongProcessCancellation = scheduler.cancel(operation.id);
    assert.ok(wrongProcessCancellation);
    assert.equal(wrongProcessCancellation.targets[0].status, 'executing');
    observed = { ...observed, startTime: claim.startTime, sessionFile: '/other.jsonl' };
    connected = new bridge_session_1.BridgeSession(observed);
    connected.alive = true;
    polled = deferred();
    t.mock.timers.tick(100);
    await polled.promise;
    const wrongTranscriptCancellation = scheduler.cancel(operation.id);
    assert.ok(wrongTranscriptCancellation);
    assert.equal(wrongTranscriptCancellation.targets[0].status, 'executing');
    observed = { ...observed, sessionFile: claim.sessionFile };
    connected = new bridge_session_1.BridgeSession(observed);
    // A fresh registry entry alone is not completion; its transport must be connected.
    polled = deferred();
    t.mock.timers.tick(100);
    await polled.promise;
    const disconnectedCancellation = scheduler.cancel(operation.id);
    assert.ok(disconnectedCancellation);
    assert.equal(disconnectedCancellation.targets[0].status, 'executing');
    await Promise.resolve();
    connected.alive = true;
    t.mock.timers.tick(100);
    await tick;
    assert.deepEqual(actions, ['reload']);
    assert.equal((await scheduler.list())[0].targets[0].status, 'completed');
    assert.equal(live.bounceExecuting, false);
});
test('unconfirmed guarded reload is terminal and is never redispatched', async (t) => {
    const { scheduler, ownership, claim, actions, live } = productionFixture(t);
    let now = 1000;
    t.mock.method(Date, 'now', () => now);
    t.mock.method(ownership, 'refreshRegisteredSession', () => { now += 15000; return claim; });
    scheduler.enqueue('reload', ['parent']);
    await scheduler.tick();
    await scheduler.tick();
    assert.equal((await scheduler.list())[0].targets[0].status, 'failed');
    assert.deepEqual(actions, ['reload']);
    assert.equal(live.bounceExecuting, false);
});
function treeFixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dish-bounce-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const write = (relative, id, exited = false) => {
        const file = path.join(dir, relative);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify({ type: 'session', id }) + '\n'
            + (exited ? JSON.stringify({ type: 'custom', customType: 'session_exit' }) + '\n' : ''));
        return file;
    };
    return { dir, write, parent: write('parent.jsonl', 'parent') };
}
test('all OMP descendants must exit, including idle children and grandchildren beneath exited children', t => {
    const { parent, write } = treeFixture(t);
    write('parent/Child.jsonl', 'child', true);
    const grandchild = write('parent/Child/Grandchild.jsonl', 'grandchild');
    let proof = (0, session_discovery_1.inspectSubsessionExits)(parent);
    assert.equal(proof.complete, true);
    assert.match(proof.blockers.join(' '), /Grandchild/);
    fs.appendFileSync(grandchild, JSON.stringify({ type: 'custom', customType: 'session_exit' }) + '\n');
    assert.deepEqual((0, session_discovery_1.inspectSubsessionExits)(parent), { complete: true, blockers: [] });
    fs.appendFileSync(grandchild, JSON.stringify({ type: 'message', message: { role: 'assistant', content: 'revived' } }) + '\n');
    assert.match((0, session_discovery_1.inspectSubsessionExits)(parent).blockers.join(' '), /Grandchild/);
});
test('incomplete descendant discovery fails closed on caps, malformed headers, orphan directories and symlinks', t => {
    const { parent, write, dir } = treeFixture(t);
    write('parent/Child.jsonl', 'child', true);
    write('parent/Child/Grandchild.jsonl', 'grandchild', true);
    assert.equal((0, session_discovery_1.inspectSubsessionExits)(parent, { maxDepth: 1 }).complete, false);
    assert.equal((0, session_discovery_1.inspectSubsessionExits)(parent, { maxFiles: 1 }).complete, false);
    assert.equal((0, session_discovery_1.inspectSubsessionExits)(parent, { maxEntries: 1 }).complete, false);
    fs.writeFileSync(path.join(dir, 'parent', 'Broken.jsonl'), '{broken\n');
    assert.equal((0, session_discovery_1.inspectSubsessionExits)(parent).complete, false);
    fs.unlinkSync(path.join(dir, 'parent', 'Broken.jsonl'));
    fs.unlinkSync(path.join(dir, 'parent', 'Child.jsonl'));
    assert.equal((0, session_discovery_1.inspectSubsessionExits)(parent).complete, false);
    write('parent/Child.jsonl', 'child', true);
    fs.symlinkSync(path.join(dir, 'parent', 'Child'), path.join(dir, 'parent', 'Linked'));
    assert.equal((0, session_discovery_1.inspectSubsessionExits)(parent).complete, false);
    fs.unlinkSync(parent);
    assert.equal((0, session_discovery_1.inspectSubsessionExits)(parent).complete, false);
});
test('ordinary artifact directories do not invent child sessions but cannot conceal live nested transcripts', t => {
    const { parent, write, dir } = treeFixture(t);
    fs.mkdirSync(path.join(dir, 'parent', 'report', 'assets'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'parent', 'report', 'assets', 'style.css'), 'body {}');
    assert.deepEqual((0, session_discovery_1.inspectSubsessionExits)(parent), { complete: true, blockers: [] });
    write('parent/report/Worker.jsonl', 'worker');
    const proof = (0, session_discovery_1.inspectSubsessionExits)(parent);
    assert.equal(proof.complete, false);
    assert.match(proof.blockers.join(' '), /Worker/);
});
test('OMP changes.jsonl change log is not a descendant transcript, but cannot hide live or unreadable children', t => {
    const { parent, write, dir } = treeFixture(t);
    const changeLog = path.join(dir, 'parent', 'changes.jsonl');
    write('parent/Worker.jsonl', 'worker', true);
    // OMP's edit log: change records, never a session header; a record can exceed the 16 KiB header window.
    fs.writeFileSync(changeLog, [
        { type: 'change', at: 1, agent: 'Main', tool: 'edit', path: '/gone/worktree/a.py', edit: 'x'.repeat(20000) },
        { type: 'call', at: 2 },
        { type: 'commit', at: 3 },
    ].map(record => JSON.stringify(record)).join('\n') + '\n');
    assert.deepEqual((0, session_discovery_1.inspectSubsessionExits)(parent), { complete: true, blockers: [] });
    fs.writeFileSync(changeLog, '');
    assert.deepEqual((0, session_discovery_1.inspectSubsessionExits)(parent), { complete: true, blockers: [] });
    // A header-bearing changes.jsonl still needs the transcript exit proof.
    write('parent/changes.jsonl', 'changes-transcript');
    assert.match((0, session_discovery_1.inspectSubsessionExits)(parent).blockers.join(' '), /Waiting for changes\.jsonl to exit/);
    // A live child beside the change log still blocks close.
    fs.writeFileSync(changeLog, JSON.stringify({ type: 'change', at: 1 }) + '\n');
    write('parent/Worker.jsonl', 'worker');
    const proof = (0, session_discovery_1.inspectSubsessionExits)(parent);
    assert.equal(proof.complete, true);
    assert.match(proof.blockers.join(' '), /Waiting for Worker\.jsonl to exit/);
    // An unreadable change log is unknown, not evidence that nothing is live.
    write('parent/Worker.jsonl', 'worker', true);
    if (process.getuid?.() !== 0) {
        fs.chmodSync(changeLog, 0o000);
        const unreadable = (0, session_discovery_1.inspectSubsessionExits)(parent);
        assert.equal(unreadable.complete, false);
        assert.match(unreadable.blockers.join(' '), /Cannot inspect changes\.jsonl/);
    }
});
test('a header-bearing changes.jsonl never passes on failed, cached-failed or oversized header reads', t => {
    const { parent, write, dir } = treeFixture(t);
    const changeLog = write('parent/changes.jsonl', 'changes-transcript');
    const blocked = () => {
        const proof = (0, session_discovery_1.inspectSubsessionExits)(parent);
        assert.ok(proof.blockers.length > 0, `close must stay refused: ${JSON.stringify(proof)}`);
        return proof;
    };
    const realReadSync = fs.readSync;
    const failChangeLogReads = () => {
        const { ino } = fs.statSync(changeLog);
        return t.mock.method(fs, 'readSync', (fd, ...args) => {
            if (fs.fstatSync(fd).ino === ino)
                throw Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' });
            return Reflect.apply(realReadSync, fs, [fd, ...args]);
        });
    };
    // Read failure during the lifecycle proof is unknown.
    let failing = failChangeLogReads();
    assert.match(blocked().blockers.join(' '), /Cannot inspect changes\.jsonl: EIO/);
    failing.mock.restore();
    // A failed header read cached as "no header" is not evidence once reads recover.
    failing = failChangeLogReads();
    assert.equal((0, session_discovery_1.readSessionHeader)(changeLog, 'omp-v1'), null);
    failing.mock.restore();
    assert.equal(blocked().complete, false);
    // A valid header line beyond the 16 KiB header window is not a change log.
    fs.writeFileSync(path.join(dir, 'parent', 'changes.jsonl'), JSON.stringify({ type: 'session', id: 'changes-oversized', pad: 'x'.repeat(20000) }) + '\n');
    blocked();
});
test('a FIFO named changes.jsonl is refused without blocking', { timeout: 10_000 }, t => {
    const { parent, dir } = treeFixture(t);
    fs.mkdirSync(path.join(dir, 'parent'));
    try {
        childProcess.execFileSync('mkfifo', [path.join(dir, 'parent', 'changes.jsonl')], { stdio: 'ignore' });
    }
    catch {
        t.skip('mkfifo is unavailable');
        return;
    }
    const proof = (0, session_discovery_1.inspectSubsessionExits)(parent);
    assert.equal(proof.complete, false);
    assert.match(proof.blockers.join(' '), /Cannot inspect changes\.jsonl: not a regular file/);
});
test('createIdleCloseGuard blocks busy, queued, compacting, background-working, held-message, transient-activity and unknown states, and allows idle close', async (t) => {
    const sessionId = 'parent';
    assert.ok((0, session_key_1.validSessionId)(sessionId));
    const claim = {
        sessionId, socketPath: '/unused-idle-close', sessionFile: '/parent.jsonl',
        harnessId: 'pi', pid: 42, startTime: '100', bridgeInstanceId: 'orig',
    };
    let live = new bridge_session_1.BridgeSession(claim);
    live.alive = true;
    let held = false;
    let state = {
        turnInProgress: false,
        compacting: false,
        lifecycle: { idle: true, pendingMessages: false, pendingDialogs: 0, backgroundWork: false },
    };
    t.mock.method(live, 'send', async (command) => {
        assert.equal(command, 'get_state');
        return state;
    });
    const guardFactory = (0, session_bounces_1.createIdleCloseGuard)({
        ownership: {
            getLiveSession: async () => live,
            getRegisteredSession: () => claim,
            getRPCSession: () => null,
        },
        hasHeldMessages: () => held,
    });
    const runGuard = async () => {
        const finalCheck = await guardFactory(sessionId)();
        finalCheck();
    };
    // Idle session passes cleanly.
    await runGuard();
    // Busy turn, compaction, queued input, background work, held messages -> refused as busy.
    const busyCases = [
        ['turn in progress', () => { state = { turnInProgress: true, compacting: false, lifecycle: { idle: false, pendingMessages: false, pendingDialogs: 0, backgroundWork: false } }; }, /^Session is busy:.*turn/],
        ['compacting', () => { state = { turnInProgress: false, compacting: true, lifecycle: { idle: true, pendingMessages: false, pendingDialogs: 0, backgroundWork: false } }; }, /^Session is busy:.*compaction/],
        ['queued input', () => { state = { turnInProgress: false, compacting: false, lifecycle: { idle: true, pendingMessages: true, pendingDialogs: 0, backgroundWork: false } }; }, /^Session is busy:.*queued input/],
        ['background work', () => { state = { turnInProgress: false, compacting: false, lifecycle: { idle: true, pendingMessages: false, pendingDialogs: 0, backgroundWork: true } }; }, /^Session is busy:.*background work/],
        ['held peer messages', () => { state = { turnInProgress: false, compacting: false, lifecycle: { idle: true, pendingMessages: false, pendingDialogs: 0, backgroundWork: false } }; held = true; }, /^Session is busy:.*held peer messages/],
    ];
    for (const [label, setup, pattern] of busyCases) {
        held = false;
        setup();
        await assert.rejects(runGuard, (error) => error instanceof session_ownership_1.LifecycleInterruption && pattern.test(error.message), label);
    }
    // Activity arriving between get_state and the synchronous stop-boundary check is caught.
    held = false;
    state = { turnInProgress: false, compacting: false, lifecycle: { idle: true, pendingMessages: false, pendingDialogs: 0, backgroundWork: false } };
    const prepared = await guardFactory(sessionId)();
    live.emit('turn_start', {});
    assert.throws(() => prepared(), (error) => error instanceof session_ownership_1.LifecycleInterruption && /^Session is busy:.*New activity arrived/.test(error.message));
    // Older bridge without lifecycle payload fails closed as unknown/unverifiable.
    state = { turnInProgress: false, compacting: false };
    await assert.rejects(runGuard, (error) => error instanceof session_ownership_1.LifecycleInterruption && /Live safety state is unknown/.test(error.message));
    // Disconnected / missing live session fails closed as unverifiable.
    live = null;
    await assert.rejects(runGuard, (error) => error instanceof session_ownership_1.LifecycleInterruption && /Live safety state is unverifiable/.test(error.message));
});
test('createIdleCloseGuard closes an idle OMP session whose artifact folder holds its change log, and refuses live descendants', async (t) => {
    const { parent, write } = treeFixture(t);
    write('parent/Worker.jsonl', 'worker', true);
    fs.writeFileSync(path.join(path.dirname(parent), 'parent', 'changes.jsonl'), JSON.stringify({ type: 'change', at: 1, agent: 'Main', tool: 'edit', path: '/deleted/worktree/file.rs' }) + '\n');
    const sessionId = 'parent';
    assert.ok((0, session_key_1.validSessionId)(sessionId));
    const claim = {
        sessionId, socketPath: '/unused-idle-close', sessionFile: parent,
        harnessId: 'omp', pid: 42, startTime: '100', bridgeInstanceId: 'orig',
    };
    const live = new bridge_session_1.BridgeSession(claim);
    live.alive = true;
    t.mock.method(live, 'send', async () => ({
        turnInProgress: false,
        compacting: false,
        lifecycle: { idle: true, pendingMessages: false, pendingDialogs: 0, backgroundWork: false },
    }));
    const guard = (0, session_bounces_1.createIdleCloseGuard)({
        ownership: { getLiveSession: async () => live, getRegisteredSession: () => claim, getRPCSession: () => null },
    });
    const runGuard = async () => (await guard(sessionId)())();
    await runGuard();
    write('parent/Worker.jsonl', 'worker');
    await assert.rejects(runGuard, (error) => error instanceof session_ownership_1.LifecycleInterruption
        && /^Session is busy:.*Waiting for Worker\.jsonl to exit/.test(error.message));
});
