// Generated test/tool from test/diagnostic-log.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const assert = require("node:assert/strict");
const node_child_process_1 = require("node:child_process");
const node_events_1 = require("node:events");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const promises_1 = require("node:timers/promises");
const test = require("node:test");
const test_env_js_1 = require("./test-env.js");
(0, test_env_js_1.applyTestEnv)();
process.env.HOME = (0, test_env_js_1.createTestTempDir)('pi-dish-test-');
const { createDiagnosticLog, startDiagnosticLog } = require('../lib/diagnostic-log');
const { watchEventLoopDelay } = require('../lib/event-loop-delay');
const remoteHosts = require('../lib/remote-hosts');
async function waitFor(predicate, label, timeout = 5000) {
    for (const deadline = Date.now() + timeout; Date.now() < deadline; await (0, promises_1.setTimeout)(10))
        if (await predicate())
            return;
    throw new Error(`timed out waiting for ${label}`);
}
const logFile = () => path.join((0, test_env_js_1.createTestTempDir)('pi-dish-test-'), 'logs', 'diagnostics.jsonl');
const read = (file) => fs.existsSync(file)
    ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
const mode = (file) => fs.statSync(file).mode & 0o777;
const loop = (ms) => ({ event: 'event-loop-delay', ms });
test('both diagnostics are recorded with their allowlisted fields, owner-only', async (t) => {
    t.mock.method(console, 'error', () => { });
    const remote = { name: 'peer', kind: 'direct', origin: 'http://127.0.0.1:1', token: 'secret' };
    const fail = (ago) => remoteHosts.noteTransportFailure(remote, 'secret http://h/?token=x', Date.now() - ago);
    fail(remoteHosts.DOWN_SPAN_MS); // Nothing is recorded before a server starts the log.
    const file = path.join(process.env.HOME, '.pi', 'dish', 'logs', 'diagnostics.jsonl');
    startDiagnosticLog();
    fail(0);
    let at = 0;
    let tick = () => { };
    watchEventLoopDelay({ now: () => at, every: (_ms, run) => { tick = run; return { unref() { } }; }, log: () => { } });
    at = 800;
    tick();
    await waitFor(() => read(file).length === 2, 'both records');
    const [host, stall] = read(file);
    for (const { time } of [host, stall])
        assert.equal(new Date(String(time)).toISOString(), time);
    assert.ok(Number(host.spanMs) >= remoteHosts.DOWN_SPAN_MS);
    assert.deepEqual(host, { time: host.time, event: 'host_down', host: 'peer', failures: 2, spanMs: host.spanMs, code: 'unreachable' });
    assert.deepEqual(stall, { time: stall.time, event: 'event-loop-delay', ms: 700 });
    assert.equal(mode(file), 0o600);
    assert.equal(mode(path.dirname(file)), 0o700);
});
test('records past a full queue are dropped, and later ones are written again', async () => {
    const file = logFile();
    const record = createDiagnosticLog(file, { maxQueued: 3 });
    for (let ms = 1; ms <= 5; ms++)
        record(loop(ms));
    await waitFor(() => read(file).length === 3, 'queued records');
    await waitFor(() => { record(loop(9)); return read(file).some(entry => entry.ms === 9); }, 'a record after the queue drained');
    assert.deepEqual(read(file).slice(0, 4).map(entry => entry.ms), [1, 2, 3, 9]);
});
test('the file rotates at its cap and keeps one old copy', async () => {
    const file = logFile();
    const record = createDiagnosticLog(file, { maxBytes: 200 });
    for (let ms = 1; ms <= 7; ms++)
        record(loop(ms));
    await waitFor(() => read(file).at(-1)?.ms === 7, 'last record');
    assert.deepEqual([`${file}.1`, file].map(name => read(name).map(entry => entry.ms)), [[5, 6], [7]]);
    for (const name of [file, `${file}.1`]) {
        assert.ok(fs.statSync(name).size <= 200);
        assert.equal(mode(name), 0o600);
    }
    assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(), ['diagnostics.jsonl', 'diagnostics.jsonl.1']);
});
test('an unusable path costs one message, and recording resumes once it is usable', async (t) => {
    const errors = t.mock.method(console, 'error', () => { });
    const cases = [
        ['unwritable directory', file => { fs.rmdirSync(path.dirname(file)); fs.chmodSync(path.dirname(path.dirname(file)), 0o500); }],
        ['symlink', file => { fs.writeFileSync(`${file}.target`, ''); fs.symlinkSync(`${file}.target`, file); }],
        ['FIFO', file => { assert.equal((0, node_child_process_1.spawnSync)('mkfifo', [file]).status, 0); }],
    ];
    for (const [name, block] of cases) {
        if (name === 'unwritable directory' && process.getuid?.() === 0)
            continue; // root ignores directory modes
        errors.mock.resetCalls();
        const file = logFile();
        fs.mkdirSync(path.dirname(file));
        block(file);
        const record = createDiagnosticLog(file, { maxQueued: 2 });
        record(loop(1));
        record(loop(2));
        await waitFor(() => errors.mock.callCount() > 0, `${name} message`);
        if (name === 'symlink')
            assert.equal(fs.readFileSync(`${file}.target`, 'utf8'), '');
        fs.chmodSync(path.dirname(path.dirname(file)), 0o700);
        fs.rmSync(file, { force: true });
        await waitFor(() => { record(loop(3)); return read(file).some(entry => entry.ms === 3); }, `${name} recovery`);
        assert.equal(errors.mock.callCount(), 1, name);
    }
});
test('a server whose log directory cannot be created starts and survives a stall', { timeout: 60_000 }, async (t) => {
    const home = (0, test_env_js_1.createTestTempDir)('pi-dish-test-');
    fs.mkdirSync(path.join(home, '.pi', 'dish'), { recursive: true });
    fs.writeFileSync(path.join(home, '.pi', 'dish', 'logs'), 'in the way');
    const probe = net.createServer().listen(0, '127.0.0.1');
    await (0, node_events_1.once)(probe, 'listening');
    const { port } = probe.address();
    probe.close();
    await (0, node_events_1.once)(probe, 'close');
    const child = (0, node_child_process_1.spawn)(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, HOME: home, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
    t.after(() => { child.kill('SIGKILL'); });
    let output = '';
    for (const stream of [child.stdout, child.stderr])
        stream.on('data', chunk => { output += chunk; });
    const base = `http://127.0.0.1:${port}`;
    await waitFor(() => fetch(`${base}/api/ready`).then(res => res.ok, () => false), 'readiness', 30_000);
    child.kill('SIGSTOP');
    await (0, promises_1.setTimeout)(900);
    child.kill('SIGCONT');
    await waitFor(() => output.includes('[diagnostics] cannot write'), 'the one message');
    assert.equal((await fetch(`${base}/api/host`)).status, 200);
    assert.equal(child.exitCode, null);
});
