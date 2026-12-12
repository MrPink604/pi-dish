// Generated test/tool from test/session-index.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * Unit tests for lib/session-index.js — the persistent (mtimeMs, size) index
 * behind the historical session scan and server-side list search.
 *
 * The structural persistence proof used throughout: scans with
 * PI_DISH_INDEX_SYNC_BUDGET=0 are forbidden from parsing anything
 * synchronously, so any entry they serve can only have come from the
 * persisted NDJSON (or a finished background build).
 *
 * Run with: npm test
 */
const test = require("node:test");
const test_types_js_1 = require("./test-types.js");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-idx-'));
process.env.HOME = tmpHome;
const index = require('../lib/session-index.js');
const sessionFiles = require('../lib/session-files.js');
const { sourceForIdentity } = require('../lib/session-source.js');
function sourceForFile(file) {
    return sourceForIdentity('pi', (0, test_types_js_1.nativeId)(path.basename(file, '.jsonl')), file);
}
const sessionsDir = path.join(tmpHome, '.pi', 'agent', 'sessions', '--proj--');
fs.mkdirSync(sessionsDir, { recursive: true });
const indexDir = path.join(tmpHome, '.pi', 'dish', 'session-index');
const dishSettingsFile = path.join(tmpHome, '.pi', 'dish', 'settings.json');
test.after(() => {
    index.resetForTests();
    fs.rmSync(tmpHome, { recursive: true, force: true });
});
let fileSeq = 0;
function writeSession(entries) {
    const file = path.join(sessionsDir, `sess-${fileSeq++}.jsonl`);
    fs.writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
    return file;
}
const userMsg = (text) => ({ type: 'message', message: { role: 'user', content: [{ type: 'text', text }], timestamp: '2026-07-01T10:00:00.000Z' } });
function withBudget(n, fn) {
    process.env.PI_DISH_INDEX_SYNC_BUDGET = String(n);
    try {
        return fn();
    }
    finally {
        delete process.env.PI_DISH_INDEX_SYNC_BUDGET;
    }
}
async function waitFor(cond, what, ms = 2000) {
    const deadline = Date.now() + ms;
    while (!cond()) {
        assert.ok(Date.now() < deadline, `timed out waiting for ${what}`);
        await new Promise(resolve => setTimeout(resolve, 10));
    }
}
const messageText = (message) => String((0, test_types_js_1.record)((0, test_types_js_1.present)((0, test_types_js_1.records)((0, test_types_js_1.record)(message).content)[0])).text ?? '').toLowerCase();
const readRecords = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map(line => (0, test_types_js_1.record)(JSON.parse(line)));
function lastLiveRecord(values, file) {
    for (let index = values.length - 1; index >= 0; index--) {
        const value = values[index];
        if (value && value.f === file && !value.del)
            return value;
    }
    throw new Error(`Missing persisted record for ${file}`);
}
test('scanSessions indexes files and revalidates on append', () => {
    const file = writeSession([userMsg('first question')]);
    let { infos, indexing } = index.scanSessions([sourceForFile(file)]);
    assert.equal(indexing, false);
    assert.equal((0, test_types_js_1.present)(infos.get(file)).messageCount, 1);
    assert.equal((0, test_types_js_1.present)(infos.get(file)).name, 'first question');
    fs.appendFileSync(file, JSON.stringify(userMsg('second question')) + '\n');
    ({ infos } = index.scanSessions([sourceForFile(file)]));
    assert.equal((0, test_types_js_1.present)(infos.get(file)).messageCount, 2, 'appended file re-indexed');
});
test('cache TTL settings invalidate indexed expiry without a session append', () => {
    const startedAt = Date.parse('2026-07-01T10:00:00.000Z');
    const file = writeSession([
        userMsg('cache policy'),
        { type: 'message', message: {
                role: 'assistant', provider: 'anthropic', model: 'claude-sonnet-4-5',
                timestamp: startedAt, content: [], usage: { input: 5, cacheWrite: 20 },
            } },
    ]);
    const source = sourceForFile(file);
    assert.equal((0, test_types_js_1.present)((0, test_types_js_1.present)(index.scanSessions([source]).infos.get(file)).cacheExpiry).retention, '5m');
    try {
        fs.mkdirSync(path.dirname(dishSettingsFile), { recursive: true });
        fs.writeFileSync(dishSettingsFile, JSON.stringify({
            cacheTtlOverrides: [{ provider: 'anthropic', ttl: '1h' }],
        }) + '\n');
        const updated = (0, test_types_js_1.present)(index.scanSessions([source]).infos.get(file));
        assert.equal((0, test_types_js_1.present)(updated.cacheExpiry).retention, '1h');
        assert.equal((0, test_types_js_1.present)(updated.cacheExpiry).expiresAt, startedAt + 60 * 60_000);
    }
    finally {
        fs.rmSync(dishSettingsFile, { force: true });
    }
});
test('OMP candidates retain their combined model in indexed usage', () => {
    const file = writeSession([
        { type: 'title', title: 'OMP usage' },
        { type: 'session', id: 'omp-usage', cwd: '/omp' },
        { type: 'model_change', model: 'anthropic/claude-omp' },
        { type: 'message', timestamp: '2026-07-01T10:00:02.000Z', message: {
                role: 'assistant', content: [], usage: { input: 5, output: 2 },
            } },
    ]);
    const candidate = sourceForIdentity('omp', (0, test_types_js_1.nativeId)('omp-usage'), file);
    const { infos, indexing } = index.scanSessions([candidate]);
    assert.equal(indexing, false);
    const usage = (0, test_types_js_1.present)(infos.get(file)).usage;
    assert.ok(usage.models['anthropic/claude-omp']);
    assert.equal(usage.models['unknown/unknown'], undefined);
});
test('index persists: a zero-budget scan after state reset still serves entries', () => {
    const file = writeSession([
        { type: 'session', id: 'persisted-core-id', cwd: '/proj', parentSession: '/sessions/native-parent.jsonl' },
        userMsg('persisted needle'),
    ]);
    index.scanSessions([sourceForFile(file)]);
    index.resetForTests(); // flushes logs, drops all in-memory state
    assert.ok(fs.existsSync(path.join(indexDir, 'meta.ndjson')), 'meta log written');
    assert.ok(fs.existsSync(path.join(indexDir, 'text.ndjson')), 'text log written');
    const { infos, indexing } = withBudget(0, () => index.scanSessions([sourceForFile(file)]));
    assert.equal(indexing, false, 'nothing left to index after reload');
    assert.equal((0, test_types_js_1.present)(infos.get(file)).messageCount, 1, 'served from disk, not re-parsed');
    assert.equal((0, test_types_js_1.present)(infos.get(file)).sessionId, 'persisted-core-id', 'core header id persisted');
    assert.equal((0, test_types_js_1.present)(infos.get(file)).parentSession, '/sessions/native-parent.jsonl', 'native lineage persisted');
    assert.ok((0, test_types_js_1.present)(infos.get(file)).lastActivity instanceof Date, 'lastActivity revived as Date');
    assert.ok(index.getSearchText(sourceForFile(file)).includes('persisted needle'), 'search text survived too');
});
test('a warm catalog leaves prose on disk; searches reuse it only until idle', t => {
    const one = sourceForFile(writeSession([userMsg('find this café')]));
    const two = sourceForFile(writeSession([userMsg('other file')]));
    index.scanSessions([one, two]);
    index.resetForTests();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const log = path.join(indexDir, 'text.ndjson');
    const opens = t.mock.method(fs, 'openSync');
    const reads = (file) => opens.mock.calls.filter(call => call.arguments[0] === file).length;
    assert.equal(withBudget(0, () => index.scanSessions([one, two])).indexing, false);
    const replay = reads(log);
    assert.equal(index.getSessionInfo(one).messageCount, 1);
    assert.equal(reads(log), replay);
    assert.equal(index.getSearchText(one), 'find this café');
    assert.equal(reads(log), replay + 1, 'only the requested text was loaded');
    t.mock.timers.tick(14 * 60_000);
    assert.equal(index.getSearchText(one), 'find this café');
    assert.equal(reads(log), replay + 1, 'repeated searches share the decoded row');
    t.mock.timers.tick(15 * 60_000);
    assert.equal(index.getSearchText(one), 'find this café');
    assert.equal(reads(log), replay + 2, 'idle search text was released');
    assert.equal(reads(one.file), 0, 'cold search did not reparse the session');
    index.resetForTests();
});
test('replay preserves multi-byte ranges through compaction and separates new rows from torn tails', () => {
    const a = sourceForFile(writeSession([userMsg('résumé')]));
    const b = sourceForFile(writeSession([userMsg('second needle')]));
    index.scanSessions([a, b]);
    index.resetForTests();
    const log = path.join(indexDir, 'text.ndjson');
    const rows = readRecords(log);
    const large = { ...lastLiveRecord(rows, a.file), t: '漢'.repeat(190_000) + ' lumière' };
    const second = lastLiveRecord(rows, b.file);
    // Force a replay-time rewrite with different byte offsets for both live rows.
    fs.appendFileSync(log, [large, large, large, second].map(row => JSON.stringify(row)).join('\n') + '\n');
    assert.equal(withBudget(0, () => index.scanSessions([a, b])).indexing, false);
    assert.equal(index.getSearchText(a), large.t, 'served the compacted range, not a JSONL rebuild');
    assert.equal(index.getSearchText(b), 'second needle');
    index.resetForTests();
    assert.equal(readRecords(log).filter(row => row.f === a.file).length, 1);
    fs.appendFileSync(log, '{"f":"torn');
    const c = sourceForFile(writeSession([userMsg('after torn tail')]));
    index.scanSessions([c]);
    index.resetForTests();
    assert.equal(withBudget(0, () => index.scanSessions([c])).indexing, false);
    assert.equal(index.getSearchText(c), 'after torn tail');
    // Remove the synthetic large row and malformed line before other log fixtures.
    index.resetForTests();
    fs.writeFileSync(log, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
});
test('a replaced text log cannot supply a different row at a cached offset', () => {
    const source = sourceForFile(writeSession([userMsg('genuine')]));
    index.scanSessions([source]);
    index.resetForTests();
    const log = path.join(indexDir, 'text.ndjson');
    assert.equal(withBudget(0, () => index.scanSessions([source])).indexing, false);
    fs.writeFileSync(log + '.new', fs.readFileSync(log, 'utf8').replace('"t":"genuine"', '"t":"invalid"'));
    fs.renameSync(log + '.new', log);
    assert.equal(index.getSearchText(source), 'genuine');
});
test('compaction skips a lost range and retains the following searchable rows', t => {
    const lost = sourceForFile(writeSession([userMsg('lost range')]));
    const kept = sourceForFile(writeSession([userMsg('kept range')]));
    const big = sourceForFile(writeSession(Array.from({ length: 12 }, () => userMsg('x'.repeat(95_000)))));
    index.scanSessions([lost, kept, big]);
    index.resetForTests();
    const log = path.join(indexDir, 'text.ndjson');
    assert.equal(withBudget(0, () => index.scanSessions([lost, kept, big])).indexing, false);
    // Make just one range unreadable after replay, then retire >1 MB to force compaction.
    fs.writeFileSync(log, fs.readFileSync(log, 'utf8').replace('"t":"lost range"', '"t":null        '));
    fs.writeFileSync(big.file, JSON.stringify(userMsg('small now')) + '\n');
    index.scanSessions([big]);
    const rows = readRecords(log);
    assert.ok(!rows.some(row => row.f === lost.file));
    assert.equal(lastLiveRecord(rows, kept.file).t, 'kept range');
    assert.equal(index.getSearchText(kept), 'kept range');
    const warm = withBudget(0, () => index.scanSessions([lost, kept]));
    assert.equal(warm.infos.has(lost.file), false, 'the discarded range cannot satisfy an in-memory scan');
    assert.ok(warm.infos.has(kept.file));
    const opens = t.mock.method(fs, 'openSync');
    assert.equal(index.getSearchText(lost), 'lost range', 'rebuilds from JSONL');
    assert.equal(opens.mock.calls.filter(call => call.arguments[0] === lost.file).length, 1);
    index.resetForTests();
    assert.equal(withBudget(0, () => index.scanSessions([lost, kept, big])).indexing, false);
});
test('a delayed flush cannot discard an unlogged append; cold extensions survive idle', t => {
    index.resetForTests();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const base = sourceForFile(writeSession([userMsg('base')]));
    const cold = sourceForFile(writeSession([userMsg('cold')]));
    index.scanSessions([base, cold]);
    fs.appendFileSync(base.file, JSON.stringify(userMsg('early')) + '\n');
    assert.equal(withBudget(0, () => index.scanSessions([base])).indexing, false);
    const opens = t.mock.method(fs, 'openSync');
    t.mock.timers.tick(1000);
    fs.appendFileSync(cold.file, JSON.stringify(userMsg('late')) + '\n');
    assert.equal(withBudget(0, () => index.scanSessions([cold])).indexing, false);
    t.mock.timers.tick(16 * 60_000);
    assert.equal(index.getSearchText(base), 'base early');
    assert.equal(opens.mock.calls.some(call => call.arguments[0] === base.file), false, 'flush retained the extended base');
    assert.equal(index.getSearchText(cold), 'cold late');
    index.resetForTests();
});
test('versionless metadata is queued for reindex instead of being served stale', async () => {
    const file = writeSession([
        userMsg('fresh metadata'),
        { type: 'message', timestamp: '2026-07-01T10:00:02.000Z', message: {
                role: 'assistant', content: [], usage: { output: 5, cost: { total: 0.01 } },
            } },
    ]);
    const stats = fs.statSync(file);
    index.resetForTests();
    fs.mkdirSync(indexDir, { recursive: true });
    fs.appendFileSync(path.join(indexDir, 'meta.ndjson'), JSON.stringify({
        f: file, m: stats.mtimeMs, s: stats.size,
        v: { name: 'stale metadata', messageCount: 999, lastActivity: '2020-01-01T00:00:00.000Z' },
    }) + '\n');
    const first = withBudget(0, () => index.scanSessions([sourceForFile(file)]));
    assert.equal(first.infos.has(file), false, 'old schema is not served as current telemetry');
    assert.equal(first.indexing, true);
    await waitFor(() => withBudget(0, () => index.scanSessions([sourceForFile(file)])).indexing === false, 'schema migration reindex');
    const fresh = (0, test_types_js_1.present)(withBudget(0, () => index.scanSessions([sourceForFile(file)])).infos.get(file));
    assert.equal(fresh.name, 'fresh metadata');
    assert.equal(fresh.messageCount, 1);
    assert.equal(fresh.usage.total.costs.total, 0.01);
});
test('schema-3 zero-filled usage migrates through the bounded reindex backlog', async () => {
    const file = writeSession([
        userMsg('cost availability source'),
        { type: 'message', timestamp: '2026-07-01T10:00:02.000Z', message: {
                role: 'assistant', provider: 'test', model: 'total-only', content: [],
                usage: { input: 5, output: 2, cost: { total: 0.25 } },
            } },
    ]);
    const stats = fs.statSync(file);
    index.resetForTests();
    fs.mkdirSync(indexDir, { recursive: true });
    fs.appendFileSync(path.join(indexDir, 'meta.ndjson'), JSON.stringify({
        f: file, m: stats.mtimeMs, s: stats.size, ver: 3,
        v: {
            name: 'stale zero-filled metadata', messageCount: 1, lastActivity: '2026-07-01T10:00:02.000Z',
            usage: { total: { calls: 1, costs: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.25 } } },
        },
    }) + '\n');
    fs.appendFileSync(path.join(indexDir, 'text.ndjson'), JSON.stringify({
        f: file, m: stats.mtimeMs, s: stats.size, ver: 1, nl: 1, t: 'cost availability source',
    }) + '\n');
    const first = withBudget(0, () => index.scanSessions([sourceForFile(file)]));
    assert.equal(first.infos.has(file), false, 'schema-3 metadata is never served with false zeros');
    assert.equal(first.indexing, true, 'migration honors the synchronous reindex budget');
    await waitFor(() => withBudget(0, () => index.scanSessions([sourceForFile(file)])).indexing === false, 'cost availability schema migration');
    const fresh = (0, test_types_js_1.present)(withBudget(0, () => index.scanSessions([sourceForFile(file)])).infos.get(file));
    assert.deepEqual(fresh.usage.total.costs, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.25 });
    assert.deepEqual(fresh.usage.total.costUnavailable, { input: 1, output: 1, cacheRead: 1, cacheWrite: 1, total: 0 });
    index.resetForTests();
    const persisted = withBudget(0, () => index.scanSessions([sourceForFile(file)]));
    assert.equal(persisted.indexing, false, 'rebuilt current-schema metadata persists');
    assert.equal((0, test_types_js_1.present)(persisted.infos.get(file)).usage.total.costs.input, 0);
});
test('schema-5 ZAI plan usage is reindexed instead of remaining falsely free', async () => {
    const file = writeSession([
        userMsg('zai cost source'),
        { type: 'message', timestamp: '2026-07-01T10:00:02.000Z', message: {
                role: 'assistant', provider: 'zai', model: 'glm-5.2', content: [],
                usage: { input: 400, output: 38, totalTokens: 438,
                    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            } },
    ]);
    const stats = fs.statSync(file);
    index.resetForTests();
    fs.mkdirSync(indexDir, { recursive: true });
    fs.appendFileSync(path.join(indexDir, 'meta.ndjson'), JSON.stringify({
        f: file, m: stats.mtimeMs, s: stats.size, ver: 5,
        v: {
            name: 'stale free ZAI usage', messageCount: 1, lastActivity: '2026-07-01T10:00:02.000Z',
            usage: { total: { calls: 1, costs: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } },
        },
    }) + '\n');
    fs.appendFileSync(path.join(indexDir, 'text.ndjson'), JSON.stringify({
        f: file, m: stats.mtimeMs, s: stats.size, ver: 1, nl: 1, t: 'zai cost source',
    }) + '\n');
    const first = withBudget(0, () => index.scanSessions([sourceForFile(file)]));
    assert.equal(first.infos.has(file), false, 'schema-5 false-zero telemetry is not served');
    assert.equal(first.indexing, true);
    await waitFor(() => withBudget(0, () => index.scanSessions([sourceForFile(file)])).indexing === false, 'ZAI pricing schema migration');
    const fresh = (0, test_types_js_1.present)(withBudget(0, () => index.scanSessions([sourceForFile(file)])).infos.get(file));
    assert.equal(fresh.usage.total.costs.total, 0);
    assert.equal(fresh.usage.total.costUnavailable.total, 1);
});
test('versionless search text migrates through the bounded indexing backlog', async () => {
    const file = writeSession([userMsg('fresh searchable text')]);
    const stats = fs.statSync(file);
    index.resetForTests();
    fs.mkdirSync(indexDir, { recursive: true });
    fs.appendFileSync(path.join(indexDir, 'meta.ndjson'), JSON.stringify({
        f: file, m: stats.mtimeMs, s: stats.size, ver: 4,
        v: { name: 'fresh searchable text', messageCount: 1, lastActivity: '2026-07-01T10:00:00.000Z' },
    }) + '\n');
    fs.appendFileSync(path.join(indexDir, 'text.ndjson'), JSON.stringify({
        f: file, m: stats.mtimeMs, s: stats.size, nl: 1, t: 'stale schema text',
    }) + '\n');
    const first = withBudget(0, () => index.scanSessions([sourceForFile(file)]));
    assert.equal(first.infos.has(file), false, 'old text schema is not paired with current metadata');
    assert.equal(first.indexing, true, 'migration honors the zero synchronous budget');
    await waitFor(() => withBudget(0, () => index.scanSessions([sourceForFile(file)])).indexing === false, 'search schema migration reindex');
    const text = index.getSearchText(sourceForFile(file));
    assert.ok(text.includes('fresh searchable text'));
    assert.ok(!text.includes('stale schema text'));
});
test('zero sync budget queues a backlog that the background build drains', async () => {
    const files = [writeSession([userMsg('aaa')]), writeSession([userMsg('bbb')])];
    const first = withBudget(0, () => index.scanSessions(files.map(sourceForFile)));
    assert.equal(first.infos.size, 0, 'nothing indexed synchronously');
    assert.equal(first.indexing, true);
    await waitFor(() => withBudget(0, () => index.scanSessions(files.map(sourceForFile))).indexing === false, 'background build to drain');
    const { infos } = withBudget(0, () => index.scanSessions(files.map(sourceForFile)));
    assert.equal(infos.size, 2, 'background build indexed the backlog');
});
test('a queued file appended before its build is indexed once at its current size', async () => {
    const file = writeSession([userMsg('queued first')]);
    const source = sourceForFile(file);
    assert.equal(withBudget(0, () => index.scanSessions([source])).indexing, true);
    fs.appendFileSync(file, JSON.stringify(userMsg('queued second')) + '\n');
    await new Promise(resolve => setImmediate(resolve));
    const result = withBudget(0, () => index.scanSessions([source]));
    assert.equal(result.indexing, false);
    assert.equal((0, test_types_js_1.present)(result.infos.get(file)).messageCount, 2, 'the append must not be counted again from a stale queued size');
});
test('replacing an indexed file cannot reuse or extend the previous inode', () => {
    const file = writeSession([userMsg('old text')]);
    const stamp = new Date('2026-01-01T00:00:00Z');
    fs.utimesSync(file, stamp, stamp);
    const source = sourceForFile(file);
    assert.ok(index.getSearchText(source).includes('old text'));
    fs.writeFileSync(file + '.new', JSON.stringify(userMsg('new text')) + '\n');
    fs.utimesSync(file + '.new', stamp, stamp);
    fs.renameSync(file + '.new', file);
    assert.ok(index.getSearchText(source).includes('new text'));
    assert.ok(!index.getSearchText(source).includes('old text'));
    fs.writeFileSync(file + '.new', [userMsg('replacement with larger content'), userMsg('another turn')].map(entry => JSON.stringify(entry)).join('\n') + '\n');
    fs.renameSync(file + '.new', file);
    assert.equal(index.getSessionInfo(source).messageCount, 2);
    assert.ok(!index.getSearchText(source).includes('new text'));
});
test('sync budget bounds per-scan parsing; the rest lands via the builder', async () => {
    const files = Array.from({ length: 5 }, (_, i) => writeSession([userMsg(`msg ${i}`)]));
    const first = withBudget(2, () => index.scanSessions(files.map(sourceForFile)));
    assert.equal(first.infos.size, 2, 'exactly budget files parsed in-line');
    assert.equal(first.indexing, true);
    await waitFor(() => withBudget(0, () => index.scanSessions(files.map(sourceForFile))).indexing === false, 'builder to finish the remaining files');
    assert.equal(withBudget(0, () => index.scanSessions(files.map(sourceForFile))).infos.size, 5);
});
test('getSearchText extends from the appended byte range', () => {
    const file = writeSession([userMsg('alpha bravo')]);
    assert.ok(index.getSearchText(sourceForFile(file)).includes('alpha bravo'));
    fs.appendFileSync(file, JSON.stringify(userMsg('charlie delta')) + '\n');
    const text = index.getSearchText(sourceForFile(file));
    assert.ok(text.includes('alpha bravo'), 'old text kept');
    assert.ok(text.includes('charlie delta'), 'appended text searchable immediately');
    // A rewritten (shrunk) file falls back to a full re-index.
    fs.writeFileSync(file, JSON.stringify(userMsg('echo only')) + '\n');
    const rewritten = index.getSearchText(sourceForFile(file));
    assert.ok(rewritten.includes('echo only'));
    assert.ok(!rewritten.includes('charlie'), 'stale text dropped on rewrite');
    assert.equal(index.getSearchText(sourceForFile(path.join(sessionsDir, 'missing.jsonl'))), '', 'missing file degrades to empty');
});
test('the byte-range extension honors the session text cap, keeping the newest', () => {
    const big = 'y'.repeat(99_000);
    const entries = [];
    for (let i = 0; i < 45; i++)
        entries.push(userMsg(`cap${i} ${big}`));
    const file = writeSession(entries);
    const built = index.getSearchText(sourceForFile(file));
    assert.ok(built.length <= sessionFiles.SEARCH_TEXT_SESSION_CAP);
    assert.ok(!built.includes('cap0 '), 'the oldest text was evicted at build time');
    fs.appendFileSync(file, JSON.stringify(userMsg('overflow_marker_zulu')) + '\n');
    const extended = index.getSearchText(sourceForFile(file));
    assert.ok(extended.length <= sessionFiles.SEARCH_TEXT_SESSION_CAP, 'a streaming append cannot grow the text past the cap one delta at a time');
    assert.ok(extended.includes('overflow_marker_zulu'), 'the appended (newest) turn is searchable; overflow evicts old text instead');
    // Drop the cap-sized entry so later tests' live-size expectations for the
    // shared text log hold.
    fs.rmSync(file);
    index.scanSessions([]);
});
test('a pre-v2 text entry is re-indexed to pick up tool-call args', () => {
    const file = writeSession([
        userMsg('plain prose'),
        { type: 'message', message: { role: 'assistant', content: [
                    { type: 'toolCall', id: 't1', name: 'bash',
                        arguments: { command: 'grep migration_needle lib/x.js' } },
                ] } },
    ]);
    assert.ok(index.getSearchText(sourceForFile(file)).includes('migration_needle'));
    index.resetForTests(); // flush the logs so the downgrade below edits real state
    // Rewrite this file's persisted text entry as a v1 line: no tool-call text,
    // old schema version. The next scan must treat it as stale and re-derive.
    const textLog = path.join(indexDir, 'text.ndjson');
    fs.writeFileSync(textLog, fs.readFileSync(textLog, 'utf-8').split('\n').map(line => {
        if (!line || !line.includes(JSON.stringify(file)))
            return line;
        const obj = JSON.parse(line);
        obj.ver = 1;
        obj.t = 'plain prose';
        return JSON.stringify(obj);
    }).join('\n'));
    index.resetForTests();
    withBudget(1, () => index.scanSessions([sourceForFile(file)]));
    assert.ok(index.getSearchText(sourceForFile(file)).includes('migration_needle'), 'the stale-version entry was rebuilt with the v2 extraction');
});
test('getSearchText rebuilds when an append changes the active tree branch', () => {
    const treeMsg = (id, parentId, role, text) => ({
        type: 'message', id, parentId,
        message: { role, content: [{ type: 'text', text }] },
    });
    const file = writeSession([
        { type: 'session', version: 3, id: 'session-tree', cwd: '/p' },
        treeMsg('e1', null, 'user', 'root prompt'),
        treeMsg('e2', 'e1', 'assistant', 'root answer'),
        treeMsg('e3', 'e2', 'user', 'SECRET_ABANDONED prompt'),
        treeMsg('e4', 'e3', 'assistant', 'SECRET_ABANDONED answer'),
    ]);
    assert.ok(index.getSearchText(sourceForFile(file)).includes('secret_abandoned'), 'the original leaf is searchable before navigation');
    fs.appendFileSync(file, [
        { type: 'branch_summary', id: 'bs1', parentId: 'e2', fromId: 'e2', summary: 'tried another route' },
        treeMsg('e5', 'bs1', 'user', 'authoritative retry'),
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
    const text = index.getSearchText(sourceForFile(file));
    const transcript = sessionFiles.readSessionMessages(file)
        .map(messageText);
    assert.ok(!text.includes('secret_abandoned'), 'abandoned branch text is discarded');
    assert.ok(transcript.every((part) => text.includes(part)), `indexed text agrees with the active transcript: ${transcript.join(', ')}`);
    index.resetForTests();
    const persisted = withBudget(0, () => index.scanSessions([sourceForFile(file)]));
    assert.equal(persisted.indexing, false, 'rebuilt branch-aware text was persisted');
    assert.ok(!index.getSearchText(sourceForFile(file)).includes('secret_abandoned'));
});
test('partial scans leave unrelated files alone; a corpus scan persists their tombstones', t => {
    const live = sourceForFile(writeSession([userMsg('live')]));
    const gone = sourceForFile(writeSession([userMsg('historical')]));
    index.scanSessions([live, gone]);
    fs.unlinkSync(gone.file);
    const exists = t.mock.method(fs, 'existsSync');
    assert.ok(index.scanSessions([live], { prune: false }).infos.has(live.file));
    assert.equal(exists.mock.calls.some(call => call.arguments[0] === gone.file), false);
    index.scanSessions([live]);
    index.resetForTests();
    for (const table of ['meta', 'text', 'skills']) {
        const rows = readRecords(path.join(indexDir, `${table}.ndjson`));
        assert.equal(rows.filter(row => row.f === gone.file).at(-1)?.del, 1, table);
    }
});
test('deleted session files are dropped from the index', () => {
    const file = writeSession([userMsg('doomed')]);
    index.scanSessions([sourceForFile(file)]);
    fs.rmSync(file);
    const { infos } = index.scanSessions([]);
    assert.ok(!infos.has(file));
    index.resetForTests();
    const after = withBudget(0, () => index.scanSessions([]));
    assert.equal(after.infos.size, 0);
    assert.equal(index.getSearchText(sourceForFile(file)), '', 'tombstone survived the reload');
});
test('log compaction keeps the text log near its live size', () => {
    // ~50KB of searchable text per index pass; re-index enough times that dead
    // lines cross the compaction threshold (dead > 1MB and dead > live).
    const big = Array.from({ length: 100 }, (_, i) => userMsg(`filler ${i} ` + 'y'.repeat(480)));
    const file = writeSession(big);
    index.scanSessions([sourceForFile(file)]);
    for (let i = 0; i < 45; i++) {
        fs.appendFileSync(file, JSON.stringify(userMsg(`update ${i}`)) + '\n');
        index.scanSessions([sourceForFile(file)]);
    }
    index.resetForTests(); // flush pending appends
    const logSize = fs.statSync(path.join(indexDir, 'text.ndjson')).size;
    assert.ok(logSize < 500_000, `text log should be compacted near one live entry (~50KB), got ${logSize}`);
    // And the compacted log still round-trips.
    const { infos } = withBudget(0, () => index.scanSessions([sourceForFile(file)]));
    assert.equal((0, test_types_js_1.present)(infos.get(file)).messageCount, 145);
});
test('skills.ndjson persists: a zero-budget scan serves mined activations from disk', () => {
    const SKILL = path.join(tmpHome, '.pi', 'agent', 'skills', 'demo', 'SKILL.md');
    index.setSkillRoots([SKILL]);
    const file = writeSession([
        { type: 'session', cwd: '/home/u/proj', timestamp: '2026-07-20T10:00:00.000Z' },
        { type: 'model_change', provider: 'anthropic', modelId: 'claude-x' },
        { type: 'message', id: 'r1', timestamp: '2026-07-20T10:00:01.000Z', message: { role: 'assistant', content: [
                    { type: 'toolCall', id: 'tc1', name: 'read', arguments: { path: SKILL, offset: 1, limit: 30 } },
                ] } },
    ]);
    index.scanSessions([sourceForFile(file)]);
    index.resetForTests(); // flush + drop in-memory state
    assert.ok(fs.existsSync(path.join(indexDir, 'skills.ndjson')), 'skills log written');
    // Zero-budget scan can't parse JSONL — records must come from disk.
    const { indexing } = withBudget(0, () => index.scanSessions([sourceForFile(file)]));
    assert.equal(indexing, false, 'nothing left to index after reload');
    const recs = index.getSkillActivations({ skill: SKILL });
    assert.equal(recs.length, 1, 'activation served from persisted skills.ndjson');
    assert.equal(recs[0].kind, 'read');
    assert.deepEqual(recs[0].ranges, [[1, 30]]);
    assert.equal(recs[0].model, 'anthropic/claude-x');
    // Filters honored against the persisted records.
    assert.equal(index.getSkillActivations({ skill: SKILL, kind: 'targeted' }).length, 0);
    assert.equal(index.getSkillActivations({ skill: SKILL, cwd: '/home/u/proj' }).length, 1);
    assert.equal(index.getSkillActivations({ skill: SKILL, sinceMs: Date.parse('2027-01-01') }).length, 0);
});
test('append extension matches a full re-index (meta, usage, text, skills)', () => {
    // The O(delta) extension (tryExtendIndexEntry) must be observationally
    // identical to throwing the index away and re-parsing the whole file.
    const SKILL = path.join(tmpHome, '.pi', 'agent', 'skills', 'eq', 'SKILL.md');
    index.setSkillRoots([SKILL]);
    const base = [
        { type: 'session', id: 'sess-eq', cwd: '/home/u/proj', timestamp: '2026-07-01T09:00:00.000Z' },
        { type: 'model_change', provider: 'anthropic', modelId: 'claude-a' },
        userMsg('base question'),
        { type: 'message', timestamp: '2026-07-01T10:00:02.000Z', message: {
                role: 'assistant', content: [{ type: 'text', text: 'base answer' }],
                usage: { input: 100, output: 20, cacheRead: 5, totalTokens: 12000 },
            } },
    ];
    const delta = [
        { type: 'model_change', provider: 'openai', modelId: 'gpt-b' },
        userMsg('appended question'),
        { type: 'message', timestamp: '2026-07-02T11:00:00.000Z', message: {
                role: 'assistant', content: [{ type: 'text', text: 'appended answer' }],
                usage: { input: 50, output: 9, totalTokens: 15000 },
            } },
        { type: 'message', timestamp: '2026-07-02T11:00:01.000Z', message: {
                role: 'assistant', content: [
                    { type: 'toolCall', id: 'tc9', name: 'read', arguments: { path: SKILL, offset: 2, limit: 8 } },
                ],
                usage: { input: 1, output: 1, totalTokens: 15100 },
            } },
    ];
    const fileA = writeSession(base);
    index.scanSessions([sourceForFile(fileA)]);
    fs.appendFileSync(fileA, delta.map(e => JSON.stringify(e)).join('\n') + '\n');
    // Structural proof this went through the extension: a zero-budget scan is
    // forbidden from re-parsing the file synchronously.
    const extended = withBudget(0, () => index.scanSessions([sourceForFile(fileA)]));
    assert.equal(extended.indexing, false, 'appended file served without sync budget');
    const extInfo = (0, test_types_js_1.present)(extended.infos.get(fileA));
    const fileB = writeSession([...base, ...delta]);
    const fullInfo = (0, test_types_js_1.present)(index.scanSessions([sourceForFile(fileB)]).infos.get(fileB));
    const comparableKeys = ['model', 'name', 'messageCount', 'contextTokens', 'cwd', 'sessionId', 'parentSession'];
    for (const key of comparableKeys) {
        assert.deepEqual(extInfo[key], fullInfo[key], `info.${key} matches full re-index`);
    }
    assert.deepEqual(extInfo.usage, fullInfo.usage, 'usage (totals, days, models, continuity state) matches');
    assert.equal(index.getSearchText(sourceForFile(fileA)), index.getSearchText(sourceForFile(fileB)), 'search text matches');
    const stripSession = (value) => { const row = (0, test_types_js_1.record)(value); const rest = { ...row }; delete rest.sessionId; return rest; };
    const recsA = index.getSkillActivations({ skill: SKILL }).filter((value) => (0, test_types_js_1.record)(value).sessionId === path.basename(fileA, '.jsonl'));
    const recsB = index.getSkillActivations({ skill: SKILL }).filter((value) => (0, test_types_js_1.record)(value).sessionId === path.basename(fileB, '.jsonl'));
    assert.equal(recsA.length, 1, 'appended skill activation mined through the extension');
    assert.deepEqual(recsA.map(stripSession), recsB.map(stripSession), 'skill records match full re-index');
});
test('getSessionInfo serves the session-files shape and extends on append', () => {
    const file = writeSession([
        { type: 'session', id: 'sess-info', cwd: '/home/u/proj' },
        { type: 'model_change', provider: 'anthropic', modelId: 'claude-a' },
        userMsg('first'),
    ]);
    const before = index.getSessionInfo(sourceForFile(file));
    assert.deepEqual(before, sessionFiles.getSessionInfo(file), 'matches session-files on first index');
    fs.appendFileSync(file, JSON.stringify(userMsg('second')) + '\n');
    const after = index.getSessionInfo(sourceForFile(file));
    assert.deepEqual(after, sessionFiles.getSessionInfo(file), 'matches session-files after append');
    assert.equal(after.messageCount, before.messageCount + 1);
    // Index-internal fields must not leak into API responses that spread info.
    for (const internal of ['usage', 'sessionKey', 'harnessId', 'nativeSessionId', 'profileId', 'profileVersion']) {
        assert.ok(!(internal in after), `${internal} stripped from public info`);
    }
    assert.throws(() => index.getSessionInfo(sourceForFile(path.join(sessionsDir, 'missing.jsonl'))), 'unreadable file throws like session-files.getSessionInfo');
});
test('an index populated before skills mining re-mines its files (upgrade path)', () => {
    // A pre-skills pi-dish build left meta/text current but no skills entries.
    // The staleness check must treat those files as stale, or a machine with an
    // existing index reports zero skill usage for its whole historical corpus.
    const SKILL = path.join(tmpHome, '.pi', 'agent', 'skills', 'demo', 'SKILL.md');
    const file = writeSession([
        { type: 'session', cwd: '/home/u/proj', timestamp: '2026-07-20T10:00:00.000Z' },
        { type: 'message', id: 'r1', timestamp: '2026-07-20T10:00:01.000Z', message: { role: 'assistant', content: [
                    { type: 'toolCall', id: 'tc1', name: 'read', arguments: { path: SKILL, offset: 5, limit: 10 } },
                ] } },
    ]);
    index.scanSessions([sourceForFile(file)]);
    index.resetForTests(); // flush everything to disk
    // Simulate the pre-skills index: meta/text logs exist, skills log doesn't.
    fs.rmSync(path.join(indexDir, 'skills.ndjson'));
    // Budgeted scan: meta/text are current, but the missing skills entry makes
    // the file stale, so it re-parses and re-mines.
    const { indexing } = index.scanSessions([sourceForFile(file)]);
    assert.equal(indexing, false);
    const recs = index.getSkillActivations({ skill: SKILL });
    assert.equal(recs.length, 1, 'historical file was re-mined despite current meta/text');
    assert.deepEqual((0, test_types_js_1.record)((0, test_types_js_1.present)(recs[0])).ranges, [[5, 14]]);
});
test('index APIs require explicit sources and never infer generic-file identity', () => {
    const file = writeSession([{ type: 'session', id: 'header-id' }, userMsg('source owned')]);
    const invalidSource = file;
    // Deliberate runtime-boundary probes: invalid values never enter typed callers.
    assert.throws(() => Reflect.apply(index.scanSessions, index, [[invalidSource]]), /SessionSource/);
    assert.throws(() => Reflect.apply(index.getSessionInfo, index, [invalidSource]), /SessionSource/);
    assert.throws(() => Reflect.apply(index.getSearchText, index, [invalidSource]), /SessionSource/);
    const source = sourceForIdentity('pi', (0, test_types_js_1.nativeId)('resolved-identity'), file);
    const info = (0, test_types_js_1.present)(index.scanSessions([source]).infos.get(file));
    assert.equal(info.nativeSessionId, 'resolved-identity');
    assert.equal(info.sessionId, 'header-id', 'header provenance never replaces resolved identity');
});
test('memoized route identity still rejects a mismatched source', () => {
    const file = writeSession([userMsg('identity guard needle')]);
    const source = sourceForFile(file);
    index.scanSessions([source]);
    assert.ok(index.getSearchText(source).includes('identity guard needle'), 'valid source served');
    // The route -> identity resolution is cached (one list search resolves the
    // same route once per session); the per-call field validation must survive
    // that cache: a source whose declared identity disagrees with its route is
    // still rejected, and the valid route stays served afterwards.
    for (const [label, mutated] of [
        ['sessionKey', { ...source, sessionKey: (0, test_types_js_1.routeId)('pi:other') }],
        ['nativeSessionId', { ...source, nativeSessionId: (0, test_types_js_1.nativeId)('other') }],
        ['harnessId', { ...source, harnessId: (0, test_types_js_1.harnessId)('omp') }],
        ['routeId', { ...source, routeId: (0, test_types_js_1.routeId)('pi:other') }],
    ]) {
        assert.throws(() => Reflect.apply(index.getSearchText, index, [mutated]), /Invalid SessionSource identity/, `${label} mismatch rejected`);
    }
    assert.ok(index.getSearchText(source).includes('identity guard needle'), 'cache is not poisoned by the rejected probes');
});
test('invalid current-schema metadata is stale and rebuilt through the bounded backlog', async () => {
    const file = writeSession([userMsg('validated rebuild')]);
    const source = sourceForFile(file);
    index.scanSessions([source]);
    index.resetForTests();
    const log = path.join(indexDir, 'meta.ndjson');
    const persisted = readRecords(log);
    const valid = lastLiveRecord(persisted, file);
    const validValue = (0, test_types_js_1.record)(valid.v);
    fs.appendFileSync(log, JSON.stringify({ ...valid, v: { ...validValue, name: { malformed: true } } }) + '\n');
    const stale = withBudget(0, () => index.scanSessions([source]));
    assert.equal(stale.infos.has(file), false);
    assert.equal(stale.indexing, true);
    await waitFor(() => !withBudget(0, () => index.scanSessions([source])).indexing, 'metadata validation rebuild');
    assert.equal(index.getSessionInfo(source).name, 'validated rebuild');
});
test('persisted numeric activity and missing legacy continuity preserve warm reads', () => {
    const file = writeSession([userMsg('legacy values')]);
    const source = sourceForFile(file);
    const initial = (0, test_types_js_1.present)(index.scanSessions([source]).infos.get(file));
    index.resetForTests();
    const log = path.join(indexDir, 'meta.ndjson');
    const persisted = readRecords(log);
    const valid = lastLiveRecord(persisted, file), validValue = (0, test_types_js_1.record)(valid.v);
    const legacyUsage = { ...(0, test_types_js_1.record)(validValue.usage) };
    delete legacyUsage.state;
    fs.appendFileSync(log, JSON.stringify({ ...valid, v: {
            ...validValue, name: '', contextTokens: 0, lastActivity: 0, usage: legacyUsage,
        } }) + '\n');
    const warm = withBudget(0, () => index.scanSessions([source]));
    assert.equal(warm.indexing, false);
    const info = (0, test_types_js_1.present)(warm.infos.get(file));
    assert.equal(info.name, '');
    assert.equal(info.lastActivity.getTime(), 0);
    assert.equal(info.contextTokens, 0);
    assert.deepEqual(info.usage.total, initial.usage.total, 'cost availability and usage preserved');
    const copy = index.getSessionInfo(source);
    copy.name = 'local overlay';
    assert.equal(index.getSessionInfo(source).name, '', 'single-file reads remain shallow copies');
    assert.strictEqual((0, test_types_js_1.present)(index.scanSessions([source]).infos.get(file)), info, 'scan metadata remains borrowed');
});
test('malformed consumed persisted usage buckets rebuild instead of entering a warm scan', async () => {
    const file = writeSession([
        userMsg('usage bucket rebuild'),
        { type: 'message', message: { role: 'assistant', provider: 'test', model: 'model',
                content: [], usage: { input: 3, output: 2 } } },
    ]);
    const source = sourceForFile(file);
    index.scanSessions([source]);
    index.resetForTests();
    const log = path.join(indexDir, 'meta.ndjson');
    const persisted = readRecords(log);
    const valid = lastLiveRecord(persisted, file);
    const mutations = [
        usage => { (0, test_types_js_1.record)((0, test_types_js_1.record)((0, test_types_js_1.record)(usage).total).tokens).input = '3'; },
        usage => { (0, test_types_js_1.record)((0, test_types_js_1.record)((0, test_types_js_1.record)(usage).total).costs).total = null; },
        usage => { (0, test_types_js_1.record)((0, test_types_js_1.record)((0, test_types_js_1.record)(usage).total).costUnavailable).input = {}; },
        usage => { (0, test_types_js_1.record)((0, test_types_js_1.record)(usage).total).measured = '0'; },
        usage => { (0, test_types_js_1.record)((0, test_types_js_1.record)((0, test_types_js_1.record)(usage).days).unknown).durationMs = false; },
        usage => { (0, test_types_js_1.record)((0, test_types_js_1.record)((0, test_types_js_1.record)((0, test_types_js_1.record)(usage).days).unknown).tokens).output = null; },
        usage => { (0, test_types_js_1.record)((0, test_types_js_1.record)((0, test_types_js_1.record)(usage).models)['test/model']).provider = 42; },
        usage => { (0, test_types_js_1.record)((0, test_types_js_1.record)((0, test_types_js_1.record)((0, test_types_js_1.record)((0, test_types_js_1.record)(usage).models)['test/model']).days).unknown).costs = []; },
        usage => { (0, test_types_js_1.record)((0, test_types_js_1.record)((0, test_types_js_1.record)(usage).models)['test/model']).calls = '1'; },
        usage => { (0, test_types_js_1.record)((0, test_types_js_1.record)((0, test_types_js_1.record)((0, test_types_js_1.record)((0, test_types_js_1.record)((0, test_types_js_1.record)(usage).models)['test/model']).days).unknown).costUnavailable).total = '1'; },
    ];
    for (const mutate of mutations) {
        const broken = structuredClone(valid), brokenValue = (0, test_types_js_1.record)(broken.v);
        mutate((0, test_types_js_1.record)(brokenValue.usage));
        fs.appendFileSync(log, JSON.stringify(broken) + '\n');
        const stale = withBudget(0, () => index.scanSessions([source]));
        assert.equal(stale.infos.has(file), false, 'malformed consumed fields cannot be served as warm usage');
        assert.equal(stale.indexing, true);
        await waitFor(() => !withBudget(0, () => index.scanSessions([source])).indexing, 'usage bucket rebuild');
        const rebuilt = (0, test_types_js_1.present)(index.scanSessions([source]).infos.get(file)).usage;
        assert.equal(rebuilt.total.tokens.input, 3);
        assert.equal(rebuilt.total.calls, 1);
        index.resetForTests();
    }
});
test('persisted sparse day and model buckets retain omitted zero fields on warm reads', () => {
    const file = writeSession([userMsg('sparse usage')]);
    const source = sourceForFile(file);
    index.scanSessions([source]);
    index.resetForTests();
    const log = path.join(indexDir, 'meta.ndjson');
    const persisted = readRecords(log);
    const valid = lastLiveRecord(persisted, file), validValue = (0, test_types_js_1.record)(valid.v), persistedUsage = (0, test_types_js_1.record)(validValue.usage);
    (0, test_types_js_1.record)(persistedUsage.days).unknown = { calls: 1, tokens: { output: 2 }, costs: { total: 0 } };
    (0, test_types_js_1.record)(persistedUsage.models)['test/model'] = { provider: 'test', model: 'model', days: { unknown: {} } };
    delete persistedUsage.state;
    fs.appendFileSync(log, JSON.stringify(valid) + '\n');
    const warm = withBudget(0, () => index.scanSessions([source]));
    assert.equal(warm.indexing, false);
    const usage = (0, test_types_js_1.present)(warm.infos.get(file)).usage;
    assert.deepEqual(usage.days.unknown, { calls: 1, tokens: { output: 2 }, costs: { total: 0 } });
    assert.deepEqual(usage.models['test/model'], { provider: 'test', model: 'model', days: { unknown: {} } });
    assert.equal(Object.hasOwn(usage, 'state'), false);
});
test('persisted invalid search/skills continuity is stale without a schema bump', async () => {
    const file = writeSession([userMsg('continuity rebuild')]);
    const source = sourceForFile(file);
    index.scanSessions([source]);
    index.resetForTests();
    const log = path.join(indexDir, 'skills.ndjson');
    const persisted = readRecords(log);
    const valid = lastLiveRecord(persisted, file);
    assert.equal(valid.ver, 1);
    fs.appendFileSync(log, JSON.stringify({ ...valid, st: { cwd: null, provider: null, model: 12 } }) + '\n');
    const stale = withBudget(0, () => index.scanSessions([source]));
    assert.equal(stale.infos.has(file), false);
    assert.equal(stale.indexing, true);
    await waitFor(() => !withBudget(0, () => index.scanSessions([source])).indexing, 'continuity rebuild');
    assert.equal(index.getSessionInfo(source).name, 'continuity rebuild');
});
const indexedHarnesses = ['pi', 'omp'];
for (const harnessId of indexedHarnesses) {
    test(`${harnessId} malformed metadata preserves indexed usage and skill continuity on full reads and append`, () => {
        const cwd = path.join(tmpHome, 'malformed-continuity', harnessId);
        const skill = path.join(cwd, 'demo', 'SKILL.md');
        const valid = [
            { type: 'session', id: 'header-continuity', cwd },
            { type: 'model_change', provider: 'openai', modelId: 'gpt-known', model: 'openai/gpt-known' },
            userMsg('keep the readable session'),
            { type: 'message', message: { role: 'assistant', provider: 'openai', model: 'gpt-known',
                    content: [], usage: { input: 2, output: 1 } } },
        ];
        const malformed = [
            { type: 'session', cwd: 123 },
            { type: 'model_change', provider: 456, modelId: 789, model: 789 },
            { type: 'message', id: 123, message: { role: 'assistant', provider: 456, model: 789, responseModel: [],
                    content: [{ type: 'toolCall', name: 'read', arguments: { path: 'demo/SKILL.md' } }],
                    usage: { input: 3, output: 2 } } },
        ];
        const file = writeSession([...valid, ...malformed]);
        const source = sourceForIdentity(harnessId, (0, test_types_js_1.nativeId)(path.basename(file, '.jsonl')), file);
        const first = index.scanSessions([source]);
        assert.equal(first.indexing, false);
        const info = (0, test_types_js_1.present)(first.infos.get(file));
        assert.ok(info, 'malformed presentation values do not drop an otherwise readable session');
        assert.equal(info.cwd, cwd);
        assert.equal(info.model, harnessId === 'omp' ? 'openai/gpt-known' : 'gpt-known');
        assert.equal(info.usage.cwd, cwd);
        assert.deepEqual(info.usage.state, { provider: 'openai', model: 'gpt-known' });
        assert.deepEqual(Object.keys(info.usage.models), ['openai/gpt-known']);
        assert.equal(info.usage.total.calls, 2, 'valid usage still contributes');
        const identity = harnessId === 'pi' ? source.nativeSessionId : source.sessionKey;
        const activations = () => index.getSkillActivations({ skill }).filter((value) => (0, test_types_js_1.record)(value).sessionId === identity);
        assert.equal(activations().length, 1, 'relative skill read keeps its valid cwd');
        assert.equal((0, test_types_js_1.record)((0, test_types_js_1.present)(activations()[0])).model, 'openai/gpt-known');
        assert.equal((0, test_types_js_1.record)((0, test_types_js_1.present)(activations()[0])).entryId, null, 'malformed entry provenance does not drop a valid skill read');
        fs.appendFileSync(file, malformed.map(entry => JSON.stringify(entry)).join('\n') + '\n');
        const extended = withBudget(0, () => index.scanSessions([source]));
        assert.equal(extended.indexing, false, 'malformed metadata does not force a full-file rebuild on append');
        const next = (0, test_types_js_1.present)(extended.infos.get(file));
        assert.equal(next.cwd, cwd);
        assert.equal(next.usage.cwd, cwd);
        assert.deepEqual(next.usage.state, { provider: 'openai', model: 'gpt-known' });
        assert.equal(next.usage.total.calls, 3);
        assert.equal(activations().length, 2);
        assert.ok(activations().every((value) => { const row = (0, test_types_js_1.record)(value); return row.cwd === cwd && row.model === 'openai/gpt-known'; }));
    });
}
test('existing agy sessions cached under legacy native pricingRevision backfill with API rate card', async () => {
    const file = writeSession([
        { type: 'session', version: 3, id: 'agy-backfill-1', cwd: '/tmp/agy-backfill', timestamp: '2026-11-18T10:00:00.000Z' },
        { type: 'model_change', provider: 'google-antigravity', modelId: 'gemini-4-neon', timestamp: '2026-11-18T10:00:01.000Z' },
        userMsg('backfill agy usage'),
        { type: 'message', timestamp: '2026-11-18T10:00:05.000Z', message: {
                role: 'assistant', provider: 'google-antigravity', model: 'gemini-4-neon', content: [],
                usage: { input: 1_000_000, output: 500_000, cacheRead: 2_000_000, cacheWrite: 0, totalTokens: 3_500_000 },
            } },
    ]);
    const source = sourceForIdentity('agy', (0, test_types_js_1.nativeId)('agy-backfill-1'), file);
    const first = index.scanSessions([source]);
    assert.equal(first.indexing, false);
    const initial = (0, test_types_js_1.present)(first.infos.get(file));
    assert.equal(initial.usage.total.costs.total, 10.8);
    assert.equal(initial.usage.total.costUnavailable.total, 0);
    // Rewrite the persisted meta row to simulate a pre-rate-card index entry
    // (`pr: 'native'`, zeroed costs, unavailable count = 1).
    index.resetForTests();
    const metaPath = path.join(indexDir, 'meta.ndjson');
    const existing = lastLiveRecord(readRecords(metaPath), file);
    const existingInfo = (0, test_types_js_1.record)(existing.v);
    const staleUsage = (0, test_types_js_1.record)(existingInfo.usage);
    const staleTotal = (0, test_types_js_1.record)(staleUsage.total);
    fs.appendFileSync(metaPath, JSON.stringify({
        ...existing,
        pr: 'native',
        v: {
            ...existingInfo,
            usage: {
                ...staleUsage,
                total: {
                    ...staleTotal,
                    costs: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
                    costUnavailable: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1, total: 1 },
                },
            },
        },
    }) + '\n');
    const stale = withBudget(0, () => index.scanSessions([source]));
    assert.equal(stale.infos.has(file), false, 'stale native-revision agy metadata is not served with $0');
    assert.equal(stale.indexing, true, 'backfill queues through the bounded background indexer');
    await waitFor(() => !withBudget(0, () => index.scanSessions([source])).indexing, 'agy API pricing backfill');
    const backfilled = (0, test_types_js_1.present)(withBudget(0, () => index.scanSessions([source])).infos.get(file));
    assert.equal(backfilled.usage.total.costs.total, 10.8);
    assert.equal(backfilled.usage.total.costUnavailable.total, 0);
    assert.equal(backfilled.usage.models['google-antigravity/gemini-4-neon']?.costs?.total, 10.8);
});
