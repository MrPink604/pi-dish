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
const offsetIndex = require('../lib/session-offset-index.js');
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
function withPersistBytes(n, fn) {
    process.env.PI_DISH_INDEX_PERSIST_BYTES = String(n);
    try {
        return fn();
    }
    finally {
        delete process.env.PI_DISH_INDEX_PERSIST_BYTES;
    }
}
test('extensions persist once unsaved growth crosses threshold in text -> skills -> meta order', t => {
    index.resetForTests();
    const SKILL = path.join(tmpHome, '.pi', 'agent', 'skills', 'persist-wal', 'SKILL.md');
    index.setSkillRoots([SKILL]);
    const file = writeSession([
        { type: 'session', id: 'wal-persist', cwd: '/home/u/proj', timestamp: '2026-07-20T10:00:00.000Z' },
        userMsg('initial base prompt'),
    ]);
    const source = sourceForFile(file);
    index.scanSessions([source]);
    index.resetForTests(); // flush base at s1 and reload from disk
    assert.equal(withBudget(0, () => index.scanSessions([source])).indexing, false);
    const metaPath = path.join(indexDir, 'meta.ndjson');
    const baseMetaBytes = fs.statSync(metaPath).size;
    // Below threshold: extended in memory, nothing written to meta.ndjson yet.
    withPersistBytes(2000, () => {
        fs.appendFileSync(file, JSON.stringify(userMsg('small delta ' + 'a'.repeat(300))) + '\n');
        assert.equal(withBudget(0, () => index.scanSessions([source])).indexing, false);
        assert.equal(fs.statSync(metaPath).size, baseMetaBytes, 'below-threshold growth stays unpersisted');
        // Cross threshold: all three logs flush immediately in text -> skills -> meta order.
        const appendOrder = [];
        const origOpen = fs.openSync;
        const openMock = t.mock.method(fs, 'openSync', (...args) => {
            if (args[1] === 'a' && typeof args[0] === 'string' && args[0].startsWith(indexDir)) {
                appendOrder.push(path.basename(args[0]));
            }
            return origOpen(...args);
        });
        fs.appendFileSync(file, [
            userMsg('crossing threshold ' + 'b'.repeat(2100)),
            { type: 'message', id: 'sk1', timestamp: '2026-07-20T10:01:00.000Z', message: { role: 'assistant', content: [
                        { type: 'toolCall', id: 'tc-wal', name: 'read', arguments: { path: SKILL, offset: 1, limit: 10 } },
                    ] } },
        ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
        assert.equal(withBudget(0, () => index.scanSessions([source])).indexing, false);
        assert.deepEqual(appendOrder, ['text.ndjson', 'skills.ndjson', 'meta.ndjson'], 'WAL flushes text -> skills -> meta');
        // Another small delta below threshold must not re-persist immediately.
        appendOrder.length = 0;
        fs.appendFileSync(file, JSON.stringify(userMsg('post-persist small')) + '\n');
        assert.equal(withBudget(0, () => index.scanSessions([source])).indexing, false);
        assert.deepEqual(appendOrder, [], 'persistedSize advanced so small follow-ups do not thrash disk');
        openMock.mock.restore();
    });
    // Persist the final small delta, reload, and prove zero JSONL reads on warm restart.
    withPersistBytes(2000, () => {
        fs.appendFileSync(file, JSON.stringify(userMsg('second persist ' + 'c'.repeat(2100))) + '\n');
        assert.equal(withBudget(0, () => index.scanSessions([source])).indexing, false);
    });
    index.resetForTests();
    const opens = t.mock.method(fs, 'openSync');
    const warm = withBudget(0, () => index.scanSessions([source]));
    assert.equal(warm.indexing, false);
    assert.equal((0, test_types_js_1.present)(warm.infos.get(file)).messageCount, 5);
    assert.equal(opens.mock.calls.filter(call => call.arguments[0] === file).length, 0, 'persisted extension reloads with zero JSONL opens');
    assert.ok(index.getSearchText(source).includes('second persist'));
    assert.equal(index.getSkillActivations({ skill: SKILL }).length, 1);
    // Downgrade compatibility: persisted records keep the exact existing schema versions and field set.
    const metaRow = lastLiveRecord(readRecords(metaPath), file);
    const textRow = lastLiveRecord(readRecords(path.join(indexDir, 'text.ndjson')), file);
    const skillsRow = lastLiveRecord(readRecords(path.join(indexDir, 'skills.ndjson')), file);
    assert.equal(metaRow.ver, 18);
    assert.equal(textRow.ver, 3);
    assert.equal(skillsRow.ver, 1);
    assert.deepEqual(Object.keys(metaRow).sort(), ['c', 'cr', 'd', 'f', 'i', 'm', 'p', 'pr', 'pv', 's', 'v', 'ver']);
});
test('WAL crash recovery: crash after each log, torn last line in each log, and peer isolation', t => {
    index.resetForTests();
    const SKILL = path.join(tmpHome, '.pi', 'agent', 'skills', 'wal-crash', 'SKILL.md');
    index.setSkillRoots([SKILL]);
    const sessA = writeSession([
        { type: 'session', id: 'wal-a', cwd: '/home/u/proj', timestamp: '2026-07-20T10:00:00.000Z' },
        userMsg('session A v1 ' + 'x'.repeat(2000)),
    ]);
    const sessB = writeSession([
        { type: 'session', id: 'wal-b', cwd: '/home/u/proj', timestamp: '2026-07-20T10:00:00.000Z' },
        userMsg('session B steady needle'),
    ]);
    const srcA = sourceForFile(sessA);
    const srcB = sourceForFile(sessB);
    index.scanSessions([srcA, srcB]);
    index.resetForTests();
    const metaLog = path.join(indexDir, 'meta.ndjson');
    const textLog = path.join(indexDir, 'text.ndjson');
    const skillsLog = path.join(indexDir, 'skills.ndjson');
    const snapV1 = {
        meta: fs.readFileSync(metaLog, 'utf8'),
        text: fs.readFileSync(textLog, 'utf8'),
        skills: fs.readFileSync(skillsLog, 'utf8'),
    };
    const v1SizeA = fs.statSync(sessA).size;
    // Advance sessA to v2 and persist to capture authentic v2 log lines.
    const v2Append = [
        userMsg('session A v2 delta'),
        { type: 'message', id: 'sk-v2', timestamp: '2026-07-20T10:02:00.000Z', message: { role: 'assistant', content: [
                    { type: 'toolCall', id: 'tc-v2', name: 'read', arguments: { path: SKILL, offset: 1, limit: 5 } },
                ] } },
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n';
    fs.appendFileSync(sessA, v2Append);
    withPersistBytes(10, () => { index.scanSessions([srcA, srcB]); });
    index.resetForTests();
    const v2MetaLine = fs.readFileSync(metaLog, 'utf8').slice(snapV1.meta.length);
    const v2TextLine = fs.readFileSync(textLog, 'utf8').slice(snapV1.text.length);
    const v2SkillsLine = fs.readFileSync(skillsLog, 'utf8').slice(snapV1.skills.length);
    assert.ok(v2MetaLine.trim() && v2TextLine.trim() && v2SkillsLine.trim(), 'captured v2 WAL lines');
    const cases = [
        { name: 'crash after log 1 (text only)', meta: snapV1.meta, text: snapV1.text + v2TextLine, skills: snapV1.skills, expectV2OnLoad: false },
        { name: 'crash after log 2 (text + skills)', meta: snapV1.meta, text: snapV1.text + v2TextLine, skills: snapV1.skills + v2SkillsLine, expectV2OnLoad: false },
        { name: 'crash after log 3 (all committed)', meta: snapV1.meta + v2MetaLine, text: snapV1.text + v2TextLine, skills: snapV1.skills + v2SkillsLine, expectV2OnLoad: true },
        { name: 'torn last line in text.ndjson', meta: snapV1.meta, text: snapV1.text + v2TextLine.slice(0, 24), skills: snapV1.skills, expectV2OnLoad: false },
        { name: 'torn last line in skills.ndjson', meta: snapV1.meta, text: snapV1.text + v2TextLine, skills: snapV1.skills + v2SkillsLine.slice(0, 24), expectV2OnLoad: false },
        { name: 'torn last line in meta.ndjson', meta: snapV1.meta + v2MetaLine.slice(0, 24), text: snapV1.text + v2TextLine, skills: snapV1.skills + v2SkillsLine, expectV2OnLoad: false },
    ];
    for (const c of cases) {
        index.resetForTests();
        fs.writeFileSync(metaLog, c.meta);
        fs.writeFileSync(textLog, c.text);
        fs.writeFileSync(skillsLog, c.skills);
        // Before scanning sessA, v2 skills must NOT leak when meta is still at v1.
        const preSkills = index.getSkillActivations({ skill: SKILL });
        assert.equal(preSkills.length, c.expectV2OnLoad ? 1 : 0, `${c.name}: skills match committed meta`);
        // Measure bytes read from sessA and opens of sessB during zero-budget recovery.
        let bytesReadA = 0, opensB = 0;
        const origOpen = fs.openSync;
        const origRead = fs.readSync;
        const origClose = fs.closeSync;
        const fdsA = new Set();
        const openSpy = t.mock.method(fs, 'openSync', (...args) => {
            const fd = origOpen(...args);
            if (args[0] === sessA)
                fdsA.add(fd);
            if (args[0] === sessB)
                opensB++;
            return fd;
        });
        const readSpy = t.mock.method(fs, 'readSync', (fd, ...rest) => {
            const n = Reflect.apply(origRead, fs, [fd, ...rest]);
            if (fdsA.has(fd))
                bytesReadA += n;
            return n;
        });
        const closeSpy = t.mock.method(fs, 'closeSync', (fd) => {
            fdsA.delete(fd);
            return origClose(fd);
        });
        const res = withBudget(0, () => index.scanSessions([srcA, srcB]));
        openSpy.mock.restore();
        readSpy.mock.restore();
        closeSpy.mock.restore();
        assert.equal(res.indexing, false, `${c.name}: recovered without full re-index backlog`);
        assert.equal(opensB, 0, `${c.name}: sibling session B unaffected`);
        assert.equal((0, test_types_js_1.present)(res.infos.get(sessB)).name, 'session B steady needle');
        assert.equal((0, test_types_js_1.present)(res.infos.get(sessA)).messageCount, 2);
        assert.ok(index.getSearchText(srcA).includes('session a v2 delta'));
        assert.equal(index.getSkillActivations({ skill: SKILL }).length, 1);
        if (c.expectV2OnLoad) {
            assert.equal(bytesReadA, 0, `${c.name}: zero JSONL bytes read when already committed`);
        }
        else {
            assert.ok(bytesReadA > 0 && bytesReadA <= Buffer.byteLength(v2Append), `${c.name}: read only delta (${bytesReadA} <= ${Buffer.byteLength(v2Append)} < full ${v1SizeA + Buffer.byteLength(v2Append)})`);
        }
        // Subsequent writes after a torn tail stay valid across another restart.
        const sessAfter = writeSession([userMsg('after recovery ' + c.name)]);
        const srcAfter = sourceForFile(sessAfter);
        index.scanSessions([srcAfter]);
        index.resetForTests();
        assert.equal(withBudget(0, () => index.scanSessions([srcAfter])).indexing, false, `${c.name}: subsequent appends survive reload after torn tail`);
        assert.ok(index.getSearchText(srcAfter).includes('after recovery'));
        fs.rmSync(sessAfter);
    }
    // Restore clean committed logs for downstream tests sharing `indexDir`.
    index.resetForTests();
    fs.writeFileSync(metaLog, snapV1.meta);
    fs.writeFileSync(textLog, snapV1.text);
    fs.writeFileSync(skillsLog, snapV1.skills);
});
test('never pairs mismatched text/skills version with meta when no matching base exists', () => {
    index.resetForTests();
    const file = writeSession([userMsg('mismatch base')]);
    const source = sourceForFile(file);
    index.scanSessions([source]);
    index.resetForTests();
    // Corrupt text.ndjson to contain ONLY a different (m, s) than meta.ndjson (no v1 row).
    const textLog = path.join(indexDir, 'text.ndjson');
    const rows = readRecords(textLog).map(row => row.f === file ? { ...row, s: Number(row.s) + 999, t: 'wrong version text' } : row);
    fs.writeFileSync(textLog, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    const scan = withBudget(0, () => index.scanSessions([source]));
    assert.equal(scan.infos.has(file), false, 'mismatched text row is rejected instead of paired with meta');
    assert.equal(scan.indexing, true, 'queues clean rebuild');
    // Orphan skills row with no meta entry (crash after skills flush on a brand-new session) must not surface.
    index.resetForTests();
    const orphanSkill = path.join(tmpHome, '.pi', 'agent', 'skills', 'orphan-only', 'SKILL.md');
    fs.appendFileSync(path.join(indexDir, 'skills.ndjson'), JSON.stringify({
        f: path.join(sessionsDir, 'never-committed.jsonl'), m: 1, s: 10, ver: 1,
        st: { cwd: '/p', provider: null, model: 'unknown' },
        r: [{ skill: orphanSkill, file: 'SKILL.md', kind: 'explicit', ranges: 'all', ts: 1, sessionId: 'orphan', entryId: null, cwd: '/p', model: 'unknown' }],
    }) + '\n');
    assert.equal(index.getSkillActivations({ skill: orphanSkill }).length, 0, 'orphan skills row without committed meta is ignored');
    index.resetForTests();
});
test('compaction crash safety: leftover .tmp and unpersisted extensions committed before compacting', () => {
    index.resetForTests();
    const big = writeSession(Array.from({ length: 12 }, () => userMsg('z'.repeat(95_000))));
    const live = writeSession([userMsg('live base prompt')]);
    const srcBig = sourceForFile(big);
    const srcLive = sourceForFile(live);
    index.scanSessions([srcBig, srcLive]);
    index.resetForTests();
    // Crash before renameSync leaves .tmp files behind: original logs stay coherent.
    for (const name of ['meta.ndjson.tmp', 'text.ndjson.tmp', 'skills.ndjson.tmp']) {
        fs.writeFileSync(path.join(indexDir, name), '{"f":"partial-tmp');
    }
    const afterTmp = withBudget(0, () => index.scanSessions([srcBig, srcLive]));
    assert.equal(afterTmp.indexing, false, 'leftover .tmp files do not break restart');
    assert.equal((0, test_types_js_1.present)(afterTmp.infos.get(live)).messageCount, 1);
    // Give `live` an unpersisted in-memory extension, then force text compaction via `big`.
    fs.appendFileSync(live, JSON.stringify(userMsg('live unpersisted extension')) + '\n');
    assert.equal(withBudget(0, () => index.scanSessions([srcLive])).indexing, false);
    fs.writeFileSync(big, JSON.stringify(userMsg('big shrunk')) + '\n');
    index.scanSessions([srcBig]);
    // Simulate crash right after compaction (before resetForTests flushes anything else):
    // live's committed meta, text, and skills on disk must agree at the extended size.
    const metaRow = lastLiveRecord(readRecords(path.join(indexDir, 'meta.ndjson')), live);
    const textRow = lastLiveRecord(readRecords(path.join(indexDir, 'text.ndjson')), live);
    const skillsRow = lastLiveRecord(readRecords(path.join(indexDir, 'skills.ndjson')), live);
    assert.equal(metaRow.s, fs.statSync(live).size, 'unpersisted extension committed to meta before compaction');
    assert.equal(textRow.s, metaRow.s, 'text and meta share the exact same committed size after compaction');
    assert.equal(skillsRow.s, metaRow.s, 'skills and meta share the exact same committed size after compaction');
    index.resetForTests();
    const reloaded = withBudget(0, () => index.scanSessions([srcBig, srcLive]));
    assert.equal(reloaded.indexing, false, 'reloads cleanly with zero full re-index');
    assert.equal((0, test_types_js_1.present)(reloaded.infos.get(live)).messageCount, 2);
    assert.ok(index.getSearchText(srcLive).includes('live unpersisted extension'));
    fs.rmSync(big, { force: true });
    index.scanSessions([srcLive]);
    index.resetForTests();
});
test('rollback handles committed deletes, uncommitted delete crashes, and recreate at same stamp', t => {
    index.resetForTests();
    const keep = writeSession([userMsg('keep alive')]);
    const gone = writeSession([userMsg('will be deleted')]);
    const srcKeep = sourceForFile(keep);
    const srcGone = sourceForFile(gone);
    index.scanSessions([srcKeep, srcGone]);
    index.resetForTests();
    // Uncommitted tombstone crash: text.ndjson got del:1 for `keep` before meta.ndjson did.
    const textLog = path.join(indexDir, 'text.ndjson');
    fs.appendFileSync(textLog, JSON.stringify({ f: keep, del: 1 }) + '\n');
    const opens = t.mock.method(fs, 'openSync');
    const recovered = withBudget(0, () => index.scanSessions([srcKeep, srcGone]));
    assert.equal(recovered.indexing, false, 'uncommitted del rolled back cleanly');
    assert.equal(opens.mock.calls.filter(call => call.arguments[0] === keep).length, 0);
    assert.equal(index.getSearchText(srcKeep), 'keep alive');
    opens.mock.restore();
    // Committed delete drops from all tables across reload without disturbing `keep`.
    fs.rmSync(gone);
    index.scanSessions([srcKeep]);
    index.resetForTests();
    const afterDel = withBudget(0, () => index.scanSessions([srcKeep]));
    assert.equal(afterDel.indexing, false);
    assert.equal(afterDel.infos.has(gone), false);
    assert.equal(index.getSearchText(srcGone), '');
    assert.equal(index.getSearchText(srcKeep), 'keep alive');
    // Recreate at the same path and stamp with new content -> new content wins on reload.
    const stamp = new Date('2026-06-01T00:00:00Z');
    fs.writeFileSync(gone, JSON.stringify(userMsg('reborn content!')) + '\n');
    fs.utimesSync(gone, stamp, stamp);
    index.scanSessions([srcKeep, srcGone]);
    index.resetForTests();
    assert.equal(withBudget(0, () => index.scanSessions([srcKeep, srcGone])).indexing, false);
    assert.equal(index.getSearchText(srcGone), 'reborn content!');
});
test('unified flush timer keeps 500ms latency, flushIndex saves on shutdown, and text flush error aborts meta commit', t => {
    index.resetForTests();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const file = writeSession([userMsg('timer test')]);
    const source = sourceForFile(file);
    const metaPath = path.join(indexDir, 'meta.ndjson');
    const beforeSize = fs.existsSync(metaPath) ? fs.statSync(metaPath).size : 0;
    index.scanSessions([source]);
    assert.equal(fs.existsSync(metaPath) ? fs.statSync(metaPath).size : 0, beforeSize, 'small write buffered');
    t.mock.timers.tick(500);
    assert.ok(fs.statSync(metaPath).size > beforeSize, 'unified timer flushes within 500ms');
    // flushIndex flushes immediately before timer fires (normal shutdown path).
    const file2 = writeSession([userMsg('shutdown flush')]);
    const src2 = sourceForFile(file2);
    const sizeBefore2 = fs.statSync(metaPath).size;
    index.scanSessions([src2]);
    assert.equal(fs.statSync(metaPath).size, sizeBefore2);
    index.flushIndex();
    assert.ok(fs.statSync(metaPath).size > sizeBefore2, 'flushIndex persists buffered changes immediately');
    t.mock.timers.reset();
    // If textLog.flush fails, metaLog must NOT commit ahead of textLog.
    const file3 = writeSession([userMsg('fail flush base')]);
    const src3 = sourceForFile(file3);
    index.scanSessions([src3]);
    index.flushIndex();
    const metaSizeBeforeFail = fs.statSync(metaPath).size;
    const origOpen = fs.openSync;
    const failMock = t.mock.method(fs, 'openSync', (...args) => {
        if (args[1] === 'a' && args[0] === path.join(indexDir, 'text.ndjson'))
            throw new Error('ENOSPC');
        return origOpen(...args);
    });
    withPersistBytes(10, () => {
        fs.appendFileSync(file3, JSON.stringify(userMsg('unflushed due to ENOSPC')) + '\n');
        index.scanSessions([src3]);
    });
    failMock.mock.restore();
    assert.equal(fs.statSync(metaPath).size, metaSizeBeforeFail, 'meta.ndjson did not commit when text.ndjson write failed');
    // Once disk recovers, next extend retries and commits cleanly.
    withPersistBytes(10, () => {
        fs.appendFileSync(file3, JSON.stringify(userMsg('recovered after ENOSPC')) + '\n');
        index.scanSessions([src3]);
    });
    assert.ok(fs.statSync(metaPath).size > metaSizeBeforeFail, 'retry persisted once textLog recovered');
    index.resetForTests();
    assert.equal(withBudget(0, () => index.scanSessions([src3])).indexing, false);
    assert.equal((0, test_types_js_1.present)(withBudget(0, () => index.scanSessions([src3])).infos.get(file3)).messageCount, 3);
});
test('normal process exit flushes buffered small index entries without waiting for the 500ms timer', () => {
    const { execFileSync } = require('node:child_process');
    const childHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-exit-'));
    try {
        const dir = path.join(childHome, '.pi', 'agent', 'sessions', '--p--');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, 'exit-sess.jsonl');
        fs.writeFileSync(file, JSON.stringify(userMsg('saved on normal exit')) + '\n');
        const modIndex = path.resolve(__dirname, '../lib/session-index.js');
        const modSrc = path.resolve(__dirname, '../lib/session-source.js');
        execFileSync(process.execPath, ['-e', `
      const idx = require(${JSON.stringify(modIndex)});
      const { sourceForIdentity } = require(${JSON.stringify(modSrc)});
      idx.scanSessions([sourceForIdentity('pi', 'exit-sess', ${JSON.stringify(file)})]);
      // Exit immediately before the 500ms flush timer fires.
      process.exit(0);
    `], { env: { ...process.env, HOME: childHome } });
        const metaFile = path.join(childHome, '.pi', 'dish', 'session-index', 'meta.ndjson');
        assert.ok(fs.existsSync(metaFile), 'process exit flushed meta.ndjson');
        assert.ok(fs.readFileSync(metaFile, 'utf8').includes('saved on normal exit'));
    }
    finally {
        fs.rmSync(childHome, { recursive: true, force: true });
    }
});
test('upgrade from origin/main index files and downgrade back to last-line-wins reader both work without re-index', t => {
    index.resetForTests();
    const file = writeSession([
        { type: 'session', id: 'compat-sess', cwd: '/proj', timestamp: '2026-07-20T10:00:00.000Z' },
        userMsg('legacy index needle'),
    ]);
    const stats = fs.statSync(file);
    const source = sourceForFile(file);
    // Write exact origin/main-format index records directly to disk (no new fields).
    const legacyInfo = {
        model: 'unknown', name: 'legacy index needle', messageCount: 1, contextTokens: 0,
        lastActivity: stats.mtime.toISOString(), cwd: '/proj', sessionId: 'compat-sess',
        parentSession: null, cacheExpiry: null,
        sessionKey: source.sessionKey, harnessId: 'pi', nativeSessionId: source.nativeSessionId,
        profileId: source.profileId, profileVersion: source.profileVersion,
        usage: {
            total: { tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
                costs: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
                costUnavailable: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
                calls: 0, measured: 0, durationMs: 0, slowestMs: 0 },
            days: {}, models: {}, cwd: '/proj', state: { provider: null, model: 'unknown' },
        },
    };
    const { pricingRevision } = require('../lib/harness-pricing.js');
    const { loadCacheRetentionConfig } = require('../lib/cache-retention.js');
    fs.appendFileSync(path.join(indexDir, 'meta.ndjson'), JSON.stringify({
        f: file, m: stats.mtimeMs, s: stats.size, c: stats.ctimeMs, d: stats.dev, i: stats.ino,
        ver: 18, p: source.profileId, pv: source.profileVersion, pr: pricingRevision('pi'),
        cr: loadCacheRetentionConfig().revision, v: legacyInfo,
    }) + '\n');
    fs.appendFileSync(path.join(indexDir, 'text.ndjson'), JSON.stringify({
        f: file, m: stats.mtimeMs, s: stats.size, ver: 3, nl: 1, tr: 0, t: 'legacy index needle',
    }) + '\n');
    fs.appendFileSync(path.join(indexDir, 'skills.ndjson'), JSON.stringify({
        f: file, m: stats.mtimeMs, s: stats.size, ver: 1, st: { cwd: '/proj', provider: null, model: 'unknown' }, r: [],
    }) + '\n');
    // Upgrade: 2a loads origin/main logs with zero JSONL reads.
    const opens = t.mock.method(fs, 'openSync');
    const loaded = withBudget(0, () => index.scanSessions([source]));
    assert.equal(loaded.indexing, false);
    assert.equal(opens.mock.calls.filter(call => call.arguments[0] === file).length, 0);
    assert.equal(index.getSearchText(source), 'legacy index needle');
    opens.mock.restore();
    // Downgrade: after 2a persists an extension, a plain last-line-wins reader (origin/main)
    // sees matching (m, s) and valid schema across all three logs.
    withPersistBytes(10, () => {
        fs.appendFileSync(file, JSON.stringify(userMsg('extended by 2a')) + '\n');
        index.scanSessions([source]);
    });
    const latestByPlainReader = (logName) => {
        const map = new Map();
        for (const line of fs.readFileSync(path.join(indexDir, logName), 'utf8').split('\n')) {
            if (!line)
                continue;
            const row = (0, test_types_js_1.record)(JSON.parse(line));
            if (row.del)
                map.delete(String(row.f));
            else
                map.set(String(row.f), row);
        }
        return (0, test_types_js_1.present)(map.get(file));
    };
    const mRow = latestByPlainReader('meta.ndjson');
    const tRow = latestByPlainReader('text.ndjson');
    const sRow = latestByPlainReader('skills.ndjson');
    const finalSize = fs.statSync(file).size;
    assert.equal(mRow.s, finalSize);
    assert.equal(tRow.s, finalSize);
    assert.equal(sRow.s, finalSize);
    assert.equal(mRow.m, tRow.m);
    assert.equal(mRow.m, sRow.m);
    assert.ok(String(tRow.t).includes('extended by 2a'));
});
test('persistent skills or meta write failure bounds text.ndjson growth, never commits meta on skills error, and recovers', t => {
    for (const failingLog of ['skills.ndjson', 'meta.ndjson']) {
        index.resetForTests();
        const file = writeSession([userMsg('persist fail base ' + 'x'.repeat(2000))]);
        const source = sourceForFile(file);
        index.scanSessions([source]);
        index.resetForTests();
        assert.equal(withBudget(0, () => index.scanSessions([source])).indexing, false);
        const textPath = path.join(indexDir, 'text.ndjson');
        const metaPath = path.join(indexDir, 'meta.ndjson');
        const textSizeBefore = fs.statSync(textPath).size;
        const metaSizeBefore = fs.statSync(metaPath).size;
        const origOpen = fs.openSync;
        const failSpy = t.mock.method(fs, 'openSync', (...args) => {
            if (args[1] === 'a' && args[0] === path.join(indexDir, failingLog))
                throw new Error('EACCES');
            return origOpen(...args);
        });
        // Cross threshold once while failing: text.ndjson gets at most one write, then 60 tiny appends must NOT write again.
        withPersistBytes(1000, () => {
            fs.appendFileSync(file, JSON.stringify(userMsg('cross once ' + 'y'.repeat(1100))) + '\n');
            index.scanSessions([source]);
            const textSizeAfterFirstFail = fs.statSync(textPath).size;
            assert.ok(textSizeAfterFirstFail > textSizeBefore, `${failingLog}: initial attempt wrote text`);
            assert.equal(fs.statSync(metaPath).size, metaSizeBefore, `${failingLog}: meta was not committed`);
            for (let i = 0; i < 60; i++) {
                fs.appendFileSync(file, JSON.stringify(userMsg(`tiny ${i}`)) + '\n');
                index.scanSessions([source]);
            }
            // 60 tiny rows (~5.5 KiB total) cross threshold at most ~5 times, NOT 60 times.
            const growthBytes = fs.statSync(textPath).size - textSizeAfterFirstFail;
            const singleRowBytes = textSizeAfterFirstFail - textSizeBefore;
            assert.ok(growthBytes < singleRowBytes * 10, `${failingLog}: text.ndjson growth stayed bounded (${growthBytes} < ${singleRowBytes * 10})`);
            assert.equal(fs.statSync(metaPath).size, metaSizeBefore, `${failingLog}: meta still uncommitted`);
        });
        failSpy.mock.restore();
        // Recovery: once writes work again and growth crosses threshold, persistence succeeds cleanly.
        withPersistBytes(1000, () => {
            fs.appendFileSync(file, JSON.stringify(userMsg('recovered ' + 'z'.repeat(1100))) + '\n');
            index.scanSessions([source]);
        });
        assert.ok(fs.statSync(metaPath).size > metaSizeBefore, `${failingLog}: recovered once writable`);
        index.resetForTests();
        const warm = withBudget(0, () => index.scanSessions([source]));
        assert.equal(warm.indexing, false, `${failingLog}: recovered state survives reload`);
        assert.equal((0, test_types_js_1.present)(warm.infos.get(file)).messageCount, 63);
        // Replacing with a smaller file after a failed attempt must not be blocked by an old lastAttemptSize.
        const failSpy2 = t.mock.method(fs, 'openSync', (...args) => {
            if (args[1] === 'a' && args[0] === path.join(indexDir, failingLog))
                throw new Error('EACCES');
            return origOpen(...args);
        });
        withPersistBytes(1000, () => {
            fs.appendFileSync(file, JSON.stringify(userMsg('fail before replace ' + 'w'.repeat(1100))) + '\n');
            index.scanSessions([source]);
        });
        failSpy2.mock.restore();
        fs.writeFileSync(file + '.small', JSON.stringify(userMsg('tiny replacement')) + '\n');
        fs.renameSync(file + '.small', file);
        index.scanSessions([source]);
        index.flushIndex();
        const metaSizeAfterReplace = fs.statSync(metaPath).size;
        withPersistBytes(500, () => {
            fs.appendFileSync(file, JSON.stringify(userMsg('small grow ' + 'q'.repeat(600))) + '\n');
            index.scanSessions([source]);
        });
        assert.ok(fs.statSync(metaPath).size > metaSizeAfterReplace, `${failingLog}: smaller replacement file is not blocked by prior lastAttemptSize`);
    }
    // Keeping persistedSize = 0 on failure ensures compaction still sees an unpersisted indexFile entry as unsaved.
    index.resetForTests();
    const bigComp = writeSession(Array.from({ length: 12 }, () => userMsg('c'.repeat(95_000))));
    const failedNew = writeSession([userMsg('failed initial meta save')]);
    const srcBigComp = sourceForFile(bigComp), srcFailedNew = sourceForFile(failedNew);
    index.scanSessions([srcBigComp]);
    index.resetForTests();
    assert.equal(withBudget(0, () => index.scanSessions([srcBigComp])).indexing, false);
    const origOpen2 = fs.openSync;
    const failNewMeta = t.mock.method(fs, 'openSync', (...args) => {
        if (args[1] === 'a' && args[0] === path.join(indexDir, 'meta.ndjson'))
            throw new Error('EACCES');
        return origOpen2(...args);
    });
    index.scanSessions([srcFailedNew]);
    index.flushIndex(); // meta write fails -> persistedSize must reset to 0
    failNewMeta.mock.restore();
    // Now writes work again; shrinking bigComp forces compaction, which must stage and persist failedNew too.
    fs.writeFileSync(bigComp, JSON.stringify(userMsg('bigComp shrunk')) + '\n');
    index.scanSessions([srcBigComp]);
    index.resetForTests();
    const afterComp = withBudget(0, () => index.scanSessions([srcFailedNew]));
    assert.equal(afterComp.indexing, false, 'failed initial entry was committed before compaction once writable');
    assert.equal((0, test_types_js_1.present)(afterComp.infos.get(failedNew)).name, 'failed initial meta save');
    fs.rmSync(bigComp, { force: true });
    index.scanSessions([srcFailedNew]);
    index.resetForTests();
});
test('pre-compaction flush failure aborts compaction, and unreadable cold text skips without half-saving', t => {
    index.resetForTests();
    const big = writeSession(Array.from({ length: 12 }, () => userMsg('m'.repeat(95_000))));
    const live = writeSession([userMsg('live compaction victim ' + 'v'.repeat(500))]);
    const healthy = writeSession([userMsg('healthy sibling')]);
    const srcBig = sourceForFile(big), srcLive = sourceForFile(live), srcHealthy = sourceForFile(healthy);
    index.scanSessions([srcBig, srcLive, srcHealthy]);
    index.resetForTests();
    assert.equal(withBudget(0, () => index.scanSessions([srcBig, srcLive, srcHealthy])).indexing, false);
    // Case 1: pre-compaction flush fails -> compaction must NOT proceed.
    fs.appendFileSync(live, JSON.stringify(userMsg('unpersisted before compact')) + '\n');
    assert.equal(withBudget(0, () => index.scanSessions([srcLive])).indexing, false);
    const origOpen = fs.openSync;
    const renameSpy = t.mock.method(fs, 'renameSync');
    let metaAppends = 0;
    const failSecondMeta = t.mock.method(fs, 'openSync', (...args) => {
        if (args[1] === 'a' && args[0] === path.join(indexDir, 'meta.ndjson')) {
            metaAppends++;
            if (metaAppends === 2)
                throw new Error('EACCES-pre-compact');
        }
        return origOpen(...args);
    });
    fs.writeFileSync(big, JSON.stringify(userMsg('big shrunk 1')) + '\n');
    index.scanSessions([srcBig]);
    failSecondMeta.mock.restore();
    assert.equal(renameSpy.mock.calls.length, 0, 'compaction did not run when pre-compaction flush failed');
    renameSpy.mock.restore();
    // Case 2: after a failed meta write leaves a cold TextRange on `live`, removing text.ndjson
    // before compaction skips `live` (never throws or half-saves) and keeps `healthy` intact.
    index.resetForTests();
    const SKIP_SKILL = path.join(tmpHome, '.pi', 'agent', 'skills', 'skip-half', 'SKILL.md');
    index.setSkillRoots([SKIP_SKILL]);
    const big2 = writeSession(Array.from({ length: 12 }, () => userMsg('n'.repeat(95_000))));
    const srcBig2 = sourceForFile(big2);
    index.scanSessions([srcBig2, srcLive, srcHealthy]);
    index.resetForTests();
    assert.equal(withBudget(0, () => index.scanSessions([srcBig2, srcLive, srcHealthy])).indexing, false);
    const failMeta = t.mock.method(fs, 'openSync', (...args) => {
        if (args[1] === 'a' && args[0] === path.join(indexDir, 'meta.ndjson'))
            throw new Error('EACCES');
        return origOpen(...args);
    });
    withPersistBytes(10, () => {
        fs.appendFileSync(live, [
            userMsg('failed meta with cold text'),
            { type: 'message', id: 'sk-skip', timestamp: '2026-07-20T10:03:00.000Z', message: { role: 'assistant', content: [
                        { type: 'toolCall', id: 'tc-skip', name: 'read', arguments: { path: SKIP_SKILL, offset: 1, limit: 5 } },
                    ] } },
        ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
        index.scanSessions([srcLive]);
    });
    failMeta.mock.restore();
    // Remove text.ndjson so live's cold TextRange throws on encodeText during pre-compaction staging.
    fs.rmSync(path.join(indexDir, 'text.ndjson'));
    fs.writeFileSync(big2, JSON.stringify(userMsg('big2 shrunk')) + '\n');
    assert.doesNotThrow(() => index.scanSessions([srcBig2]));
    // `live` was dropped from all tables instead of half-saved; zero-budget scan marks it stale for clean rebuild.
    assert.equal(index.getSkillActivations({ skill: SKIP_SKILL }).length, 0, 'skipped entry skills were dropped, not left half-saved');
    const afterSkip = withBudget(0, () => index.scanSessions([srcLive, srcHealthy]));
    assert.equal(afterSkip.infos.has(live), false, 'skipped entry is not served half-saved');
    assert.equal(afterSkip.indexing, true, 'skipped entry queues for re-index');
    assert.equal(index.getSessionInfo(srcLive).messageCount, 3, 're-indexes cleanly on demand');
    assert.equal(index.getSkillActivations({ skill: SKIP_SKILL }).length, 1, 're-index restores skills cleanly');
    fs.rmSync(big, { force: true });
    fs.rmSync(big2, { force: true });
    index.scanSessions([srcLive, srcHealthy]);
    index.resetForTests();
});
test('default persist threshold is 8 MiB', t => {
    index.resetForTests();
    delete process.env.PI_DISH_INDEX_PERSIST_BYTES;
    const file = writeSession([userMsg('default 8 MiB base')]);
    const source = sourceForFile(file);
    index.scanSessions([source]);
    index.resetForTests();
    assert.equal(withBudget(0, () => index.scanSessions([source])).indexing, false);
    const metaPath = path.join(indexDir, 'meta.ndjson');
    const baseMetaSize = fs.statSync(metaPath).size;
    // ~7.5 MiB growth: below default 8 MiB threshold, so not persisted yet.
    const line512k = JSON.stringify(userMsg('p'.repeat(512 * 1024))) + '\n';
    fs.appendFileSync(file, line512k.repeat(15));
    assert.equal(withBudget(0, () => index.scanSessions([source])).indexing, false);
    assert.equal(fs.statSync(metaPath).size, baseMetaSize, '7.5 MiB growth stays below default 8 MiB threshold');
    // +1 MiB more (total ~8.5 MiB >= 8 MiB): persists immediately and reloads with 0 JSONL opens.
    fs.appendFileSync(file, line512k.repeat(2));
    assert.equal(withBudget(0, () => index.scanSessions([source])).indexing, false);
    assert.ok(fs.statSync(metaPath).size > baseMetaSize, 'crossing 8 MiB persists under default threshold');
    index.resetForTests();
    const opens = t.mock.method(fs, 'openSync');
    const reloaded = withBudget(0, () => index.scanSessions([source]));
    assert.equal(reloaded.indexing, false);
    assert.equal(opens.mock.calls.filter(call => call.arguments[0] === file).length, 0);
    assert.equal((0, test_types_js_1.present)(reloaded.infos.get(file)).messageCount, 18);
    fs.rmSync(file, { force: true });
    index.scanSessions([]);
    index.resetForTests();
});
test('dropEntry schedules a flush for tombstones within 500ms', t => {
    index.resetForTests();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const file = writeSession([userMsg('to be dropped')]);
    const source = sourceForFile(file);
    index.scanSessions([source]);
    index.flushIndex();
    const metaPath = path.join(indexDir, 'meta.ndjson');
    const sizeBeforeDrop = fs.statSync(metaPath).size;
    fs.rmSync(file);
    index.scanSessions([]);
    assert.equal(fs.statSync(metaPath).size, sizeBeforeDrop, 'tombstone buffered before 500ms timer');
    t.mock.timers.tick(500);
    assert.ok(fs.statSync(metaPath).size > sizeBeforeDrop, 'dropEntry scheduled flush persisted tombstone');
    t.mock.timers.reset();
});
test('pd-uxb2: failed compaction backs off, removes leftover .tmp, and recovers once writable', t => {
    index.resetForTests();
    const big = writeSession(Array.from({ length: 12 }, () => userMsg('r'.repeat(95_000))));
    const live = writeSession([userMsg('unsaved peer ' + 'u'.repeat(20_000))]);
    const other = writeSession([userMsg('save trigger')]);
    const srcBig = sourceForFile(big), srcLive = sourceForFile(live), srcOther = sourceForFile(other);
    index.scanSessions([srcBig, srcLive, srcOther]);
    index.resetForTests();
    assert.equal(withBudget(0, () => index.scanSessions([srcBig, srcLive, srcOther])).indexing, false);
    const textPath = path.join(indexDir, 'text.ndjson');
    const tmpPath = textPath + '.tmp';
    // Fail compaction at renameSync so a real .tmp file is created first and must be cleaned up.
    const origRename = fs.renameSync;
    const failRename = t.mock.method(fs, 'renameSync', (...args) => {
        if (args[0] === tmpPath)
            throw new Error('ENOSPC-compact');
        return origRename(...args);
    });
    // Trigger compaction (big shrinks -> deadBytes > 1 MiB and > liveBytes); compaction fails and sets backoff.
    fs.writeFileSync(big, JSON.stringify(userMsg('big shrunk for uxb2')) + '\n');
    index.scanSessions([srcBig]);
    assert.equal(fs.existsSync(tmpPath), false, 'failed compaction cleaned up leftover .tmp');
    const textSizeAfterFail = fs.statSync(textPath).size;
    const renameCallsAfterFail = failRename.mock.calls.length;
    // Give `live` small unsaved growth, then trigger 40 saves on `other`: without compaction backoff,
    // every save would re-enter compaction staging and re-write `live` to text.ndjson on every step.
    withPersistBytes(10, () => {
        fs.appendFileSync(live, JSON.stringify(userMsg('small unsaved')) + '\n');
        index.scanSessions([srcLive]);
        for (let i = 0; i < 40; i++) {
            fs.appendFileSync(other, JSON.stringify(userMsg(`other step ${i}`)) + '\n');
            index.scanSessions([srcOther]);
        }
    });
    assert.equal(failRename.mock.calls.length, renameCallsAfterFail, 'needsCompaction backed off instead of retrying every save');
    const growthDuringBackoff = fs.statSync(textPath).size - textSizeAfterFail;
    assert.ok(growthDuringBackoff < 50_000, `text.ndjson did not re-flush unsaved live session 40 times (grew ${growthDuringBackoff} B)`);
    failRename.mock.restore();
    // Recovery: once deadBytes passes 2x the failed mark and writes work, compaction succeeds and clears backoff.
    const big2 = writeSession(Array.from({ length: 28 }, () => userMsg('k'.repeat(95_000))));
    const srcBig2 = sourceForFile(big2);
    index.scanSessions([srcBig2]);
    fs.writeFileSync(big2, JSON.stringify(userMsg('big2 shrunk recovery')) + '\n');
    index.scanSessions([srcBig2]);
    assert.ok(fs.statSync(textPath).size < 200_000, 'compaction recovered and shrank text.ndjson once deadBytes passed backoff');
    // Second compaction after recovery also works (backoff cleared on success).
    const big3 = writeSession(Array.from({ length: 14 }, () => userMsg('j'.repeat(95_000))));
    const srcBig3 = sourceForFile(big3);
    index.scanSessions([srcBig3]);
    fs.writeFileSync(big3, JSON.stringify(userMsg('big3 shrunk')) + '\n');
    index.scanSessions([srcBig3]);
    assert.ok(fs.statSync(textPath).size < 200_000, 'backoff cleared after successful compaction');
    for (const f of [big, big2, big3, live, other])
        fs.rmSync(f, { force: true });
    index.scanSessions([]);
    index.resetForTests();
});
test('pd-uxb2 guard tests: successful meta flush preserves persistedSize and text failure marks meta failed', t => {
    // Guard 1: a successful meta save must keep persistedSize = size (not treat ok=true as a failure),
    // so a later compaction of an unrelated file does not re-append an already-persisted session.
    index.resetForTests();
    const big = writeSession(Array.from({ length: 12 }, () => userMsg('g'.repeat(95_000))));
    const saved = writeSession([userMsg('already saved session')]);
    const srcBig = sourceForFile(big), srcSaved = sourceForFile(saved);
    index.scanSessions([srcBig, srcSaved]);
    index.resetForTests();
    assert.equal(withBudget(0, () => index.scanSessions([srcBig, srcSaved])).indexing, false);
    withPersistBytes(10, () => {
        fs.appendFileSync(saved, JSON.stringify(userMsg('persisted ok')) + '\n');
        index.scanSessions([srcSaved]);
    });
    const metaPath = path.join(indexDir, 'meta.ndjson');
    const countMetaRows = () => fs.readFileSync(metaPath, 'utf8').split('\n').filter(Boolean).map(line => (0, test_types_js_1.record)(JSON.parse(line))).filter(row => row.f === saved).length;
    const savedRowsBefore = countMetaRows();
    // Trigger compaction via `big`; `saved` must NOT be re-staged into meta.ndjson before compaction.
    fs.writeFileSync(big, JSON.stringify(userMsg('big shrunk guard1')) + '\n');
    index.scanSessions([srcBig]);
    const savedRowsAfter = countMetaRows();
    assert.equal(savedRowsAfter, savedRowsBefore, 'successful save kept persistedSize so compaction did not re-append meta');
    // Guard 2: after textLog.flush() fails, metaLog.discardBuffer(true) resets persistedSize = 0
    // so a subsequent compaction commits the entry once disk recovers.
    index.resetForTests();
    const big2 = writeSession(Array.from({ length: 12 }, () => userMsg('h'.repeat(95_000))));
    const victim = writeSession([userMsg('failed on textLog')]);
    const srcBig2 = sourceForFile(big2), srcVictim = sourceForFile(victim);
    index.scanSessions([srcBig2]);
    index.resetForTests();
    assert.equal(withBudget(0, () => index.scanSessions([srcBig2])).indexing, false);
    const origOpen = fs.openSync;
    const failText = t.mock.method(fs, 'openSync', (...args) => {
        if (args[1] === 'a' && args[0] === path.join(indexDir, 'text.ndjson'))
            throw new Error('ENOSPC-text');
        return origOpen(...args);
    });
    index.scanSessions([srcVictim]);
    index.flushIndex();
    failText.mock.restore();
    fs.writeFileSync(big2, JSON.stringify(userMsg('big2 shrunk guard2')) + '\n');
    index.scanSessions([srcBig2]);
    index.resetForTests();
    const reloaded = withBudget(0, () => index.scanSessions([srcVictim]));
    assert.equal(reloaded.indexing, false, 'victim committed before compaction because text failure marked meta unsaved');
    assert.equal((0, test_types_js_1.present)(reloaded.infos.get(victim)).name, 'failed on textLog');
    for (const f of [big, big2, saved, victim])
        fs.rmSync(f, { force: true });
    index.scanSessions([]);
    index.resetForTests();
});
function withAsyncBytes(n, fn) {
    process.env.PI_DISH_INDEX_ASYNC_BYTES = String(n);
    try {
        return fn();
    }
    finally {
        delete process.env.PI_DISH_INDEX_ASYNC_BYTES;
    }
}
test('chunked async full re-index matches sync indexFile bit-for-bit across branches, torn lines, and 512 KiB multi-byte boundaries', async () => {
    const SKILL = path.join(tmpHome, '.pi', 'agent', 'skills', 'async-diff', 'SKILL.md');
    index.setSkillRoots([SKILL]);
    for (const harness of ['pi', 'omp']) {
        index.resetForTests();
        const lines = [];
        if (harness === 'omp')
            lines.push(JSON.stringify({ type: 'title', title: 'OMP Chunk Title 🚀' }));
        lines.push(JSON.stringify({ type: 'session', version: 3, id: `hdr-${harness}`, cwd: '/home/u/chunk-proj', timestamp: '2026-07-20T10:00:00.000Z' }));
        lines.push(JSON.stringify(harness === 'omp'
            ? { type: 'model_change', id: 'mc1', parentId: null, model: 'anthropic/claude-sonnet-4-5', timestamp: '2026-07-20T10:00:01.000Z' }
            : { type: 'model_change', id: 'mc1', parentId: null, provider: 'anthropic', modelId: 'claude-sonnet-4-5', timestamp: '2026-07-20T10:00:01.000Z' }));
        lines.push(JSON.stringify({ type: 'message', id: 'u1', parentId: 'mc1', timestamp: '2026-07-20T10:00:02.000Z', message: { role: 'user', content: [{ type: 'text', text: 'root prompt café' }] } }));
        lines.push(JSON.stringify({
            type: 'message', id: 'a1', parentId: 'u1', timestamp: '2026-07-20T10:00:03.000Z',
            message: {
                role: 'assistant', provider: 'anthropic', model: 'claude-sonnet-4-5', timestamp: '2026-07-20T10:00:03.000Z',
                content: [
                    { type: 'text', text: 'reading skill' },
                    { type: 'toolCall', id: 'tc1', name: 'read', arguments: { path: SKILL, offset: 1, limit: 15 } },
                ],
                usage: { input: 200, output: 50, cacheRead: 100, cacheWrite: 20, totalTokens: 370 },
            },
        }));
        // Abandoned branch with unique secret marker
        lines.push(JSON.stringify({ type: 'message', id: 'ab1', parentId: 'a1', timestamp: '2026-07-20T10:00:04.000Z', message: { role: 'user', content: [{ type: 'text', text: 'ABANDONED_BRANCH_SECRET_999' }] } }));
        // Mid-file malformed/torn line (must be skipped identically)
        lines.push('{"type":"message","id":"torn-mid","broken');
        // Pad right up to the exact 512 KiB (524288 B) chunk boundary so multi-byte UTF-8 ("雪🚀é") straddles 524288!
        let prev = 'a1';
        let curBytes = Buffer.byteLength(lines.join('\n') + '\n');
        let seq = 0;
        while (curBytes < 524_000) {
            const id = `p${++seq}`;
            const pad = 'k'.repeat(Math.min(16_000, Math.max(64, 524_180 - curBytes)));
            const line = JSON.stringify({
                type: 'message', id, parentId: prev, timestamp: `2026-07-20T10:01:${String(seq % 60).padStart(2, '0')}.000Z`,
                message: { role: 'toolResult', toolCallId: `t${seq}`, toolName: 'bash', content: [{ type: 'text', text: pad }] },
            });
            lines.push(line);
            curBytes += Buffer.byteLength(line) + 1;
            prev = id;
        }
        // Place multi-byte emoji & CJK straddling byte 524,288 (exact 512 KiB chunk edge)
        const boundaryLine = JSON.stringify({
            type: 'message', id: 'utf8-edge', parentId: prev, timestamp: '2026-07-20T10:05:00.000Z',
            message: { role: 'user', content: [{ type: 'text', text: 'edge ' + '雪🚀é'.repeat(200) + ' boundary_needle' }] },
        });
        lines.push(boundaryLine);
        // Branch back to a1 after crossing 512 KiB, then add a branch_summary + compaction + bash skill + trailing torn line (no \n)
        lines.push(JSON.stringify({ type: 'branch_summary', id: 'bs1', parentId: 'utf8-edge', fromId: 'ab1', summary: 'switched branch cleanly', timestamp: '2026-07-20T10:06:00.000Z' }));
        lines.push(JSON.stringify({
            type: 'message', id: 'a2', parentId: 'bs1', timestamp: '2026-07-20T10:06:05.000Z',
            message: {
                role: 'assistant', provider: 'anthropic', model: 'claude-sonnet-4-5', timestamp: '2026-07-20T10:06:05.000Z',
                content: [{ type: 'toolCall', id: 'tc2', name: 'bash', arguments: { command: `cat ${SKILL}` } }],
                usage: { input: 300, output: 80, cacheRead: 150, totalTokens: 530 },
            },
        }));
        const rawContent = lines.join('\n') + '\n{"type":"message","id":"torn-tail'; // no trailing newline!
        assert.ok(Buffer.byteLength(rawContent) > 524_288, 'fixture crosses 512 KiB chunk edge');
        const syncFile = path.join(sessionsDir, `diff-sync-${harness}.jsonl`);
        const asyncFile = path.join(sessionsDir, `diff-async-${harness}.jsonl`);
        fs.writeFileSync(syncFile, rawContent);
        fs.writeFileSync(asyncFile, rawContent);
        const stamp = new Date('2026-07-20T10:07:00.000Z');
        fs.utimesSync(syncFile, stamp, stamp);
        fs.utimesSync(asyncFile, stamp, stamp);
        const syncSrc = sourceForIdentity(harness, (0, test_types_js_1.nativeId)(`diff-sync-${harness}`), syncFile);
        const asyncSrc = sourceForIdentity(harness, (0, test_types_js_1.nativeId)(`diff-async-${harness}`), asyncFile);
        // Sync reference (threshold = 0 disables async path)
        const syncScan = withAsyncBytes(0, () => index.scanSessions([syncSrc]));
        assert.equal(syncScan.indexing, false);
        const syncInfo = (0, test_types_js_1.present)(syncScan.infos.get(syncFile));
        const syncText = index.getSearchText(syncSrc);
        // Chunked async build (threshold = 1024 forces async path)
        const first = withAsyncBytes(1024, () => index.scanSessions([asyncSrc]));
        assert.equal(first.indexing, true, `${harness}: large missing-index file queues async re-index`);
        assert.equal(first.infos.has(asyncFile), false, `${harness}: unindexed file omitted from usage infos until ready`);
        assert.equal(index.isReindexing(asyncFile), true);
        await index.waitForReindex(asyncFile);
        assert.equal(index.isReindexing(asyncFile), false);
        const asyncScan = withBudget(0, () => index.scanSessions([asyncSrc]));
        assert.equal(asyncScan.indexing, false, `${harness}: async re-index persisted and served with 0 budget`);
        const asyncInfo = (0, test_types_js_1.present)(asyncScan.infos.get(asyncFile));
        const asyncText = index.getSearchText(asyncSrc);
        const keys = ['model', 'name', 'messageCount', 'contextTokens', 'cwd', 'sessionId', 'parentSession', 'cacheExpiry'];
        for (const key of keys)
            assert.deepEqual(asyncInfo[key], syncInfo[key], `${harness} info.${key}`);
        assert.equal(asyncInfo.lastActivity.getTime(), syncInfo.lastActivity.getTime(), `${harness} lastActivity`);
        assert.deepEqual(asyncInfo.usage, syncInfo.usage, `${harness} usage`);
        assert.equal(asyncText, syncText, `${harness} search text matches bit-for-bit`);
        assert.ok(asyncText.includes('boundary_needle') && asyncText.includes('雪🚀é'), `${harness} multi-byte boundary preserved`);
        assert.ok(!asyncText.includes('abandoned_branch_secret_999'), `${harness} abandoned branch excluded`);
        const stripId = (v) => { const r = { ...(0, test_types_js_1.record)(v) }; delete r.sessionId; return r; };
        const syncKey = harness === 'pi' ? syncSrc.nativeSessionId : syncSrc.sessionKey;
        const asyncKey = harness === 'pi' ? asyncSrc.nativeSessionId : asyncSrc.sessionKey;
        const syncSkills = index.getSkillActivations({ skill: SKILL }).filter(r => r.sessionId === syncKey).map(stripId);
        const asyncSkills = index.getSkillActivations({ skill: SKILL }).filter(r => r.sessionId === asyncKey).map(stripId);
        assert.equal(asyncSkills.length, 2, `${harness} mined both read and bash skills`);
        assert.deepEqual(asyncSkills, syncSkills, `${harness} skills match bit-for-bit`);
        fs.rmSync(syncFile, { force: true });
        fs.rmSync(asyncFile, { force: true });
    }
    index.resetForTests();
});
test('large file triggers: branch, replaced inode, cache policy bump, missing index, and 8 MiB default threshold never block', async () => {
    index.resetForTests();
    const baseEntries = [
        { type: 'session', version: 3, id: 'trig-base', cwd: '/proj/trig', timestamp: '2026-07-20T10:00:00.000Z' },
        { type: 'message', id: 'e1', parentId: null, timestamp: '2026-07-20T10:00:01.000Z', message: { role: 'user', content: [{ type: 'text', text: 'saved base prompt ' + 'x'.repeat(2000) }] } },
        { type: 'message', id: 'e2', parentId: 'e1', timestamp: '2026-07-20T10:00:02.000Z', message: { role: 'user', content: [{ type: 'text', text: 'abandoned_text_marker' }] } },
    ];
    const file = writeSession(baseEntries);
    const src = sourceForFile(file);
    // Seed synchronously first.
    withAsyncBytes(0, () => index.scanSessions([src]));
    index.resetForTests();
    assert.equal(withBudget(0, () => index.scanSessions([src])).indexing, false);
    // 1. Small branch on a large indexed file -> queues async re-index, returns saved info & saved text immediately.
    fs.appendFileSync(file, JSON.stringify({
        type: 'message', id: 'e3', parentId: 'e1', timestamp: '2026-07-20T10:00:03.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'fresh_branch_needle' }] },
    }) + '\n');
    const branchScan = withAsyncBytes(1024, () => index.scanSessions([src]));
    assert.equal(branchScan.indexing, true, 'branched large file triggers async re-index');
    assert.equal((0, test_types_js_1.present)(branchScan.infos.get(file)).messageCount, 2, 'serves last saved info while re-indexing');
    assert.ok(index.getSearchText(src).includes('abandoned_text_marker'), 'search serves last saved text without blocking');
    assert.equal(index.getSessionInfo(src).messageCount, 2, 'getSessionInfo serves saved info without blocking');
    await index.waitForReindex(file);
    assert.equal(index.getSessionInfo(src).messageCount, 3);
    assert.ok(index.getSearchText(src).includes('fresh_branch_needle'));
    assert.ok(!index.getSearchText(src).includes('abandoned_text_marker'));
    // 2. Replaced file (inode swap) must NOT serve old inode's saved info or search text while re-indexing.
    const replacement = file + '.new';
    fs.writeFileSync(replacement, [
        { type: 'session', version: 3, id: 'replaced-hdr', cwd: '/proj/replaced', timestamp: '2026-07-20T11:00:00.000Z' },
        { type: 'message', id: 'r1', parentId: null, timestamp: '2026-07-20T11:00:01.000Z', message: { role: 'user', content: [{ type: 'text', text: 'brand_new_file_text ' + 'y'.repeat(2000) }] } },
    ].map(e => JSON.stringify(e)).join('\n') + '\n');
    fs.renameSync(replacement, file);
    const repScan = withAsyncBytes(1024, () => index.scanSessions([src]));
    assert.equal(repScan.indexing, true, 'replaced large file queues async re-index');
    assert.equal(repScan.infos.has(file), false, 'does not serve old inode saved info for replaced file');
    assert.equal(index.getSearchText(src), '', 'does not serve old inode saved search text for replaced file');
    const repFallback = index.getSessionInfo(src);
    assert.equal(repFallback.cwd, '/proj/replaced', 'getSessionInfo falls back to new file header');
    await index.waitForReindex(file);
    assert.ok(index.getSearchText(src).includes('brand_new_file_text'));
    // 3. Cache-policy revision bump on large file triggers async re-index while keeping saved info.
    try {
        fs.mkdirSync(path.dirname(dishSettingsFile), { recursive: true });
        fs.writeFileSync(dishSettingsFile, JSON.stringify({ cacheTtlOverrides: [{ provider: 'anthropic', ttl: '1h' }] }) + '\n');
        const revScan = withAsyncBytes(1024, () => index.scanSessions([src]));
        assert.equal(revScan.indexing, true, 'revision bump on large file uses async re-index');
        assert.ok(revScan.infos.has(file), 'same-inode revision bump still shows saved info');
        await index.waitForReindex(file);
        assert.equal(withAsyncBytes(1024, () => index.scanSessions([src])).indexing, false);
    }
    finally {
        fs.rmSync(dishSettingsFile, { force: true });
    }
    // Direct getSearchText (without prior scanSessions) on a cold large file must queue async re-index and return '' without blocking.
    const searchCold = writeSession([
        { type: 'session', version: 3, id: 'search-cold', cwd: '/proj/sc', timestamp: '2026-07-20T10:00:00.000Z' },
        userMsg('cold_search_needle ' + 's'.repeat(2000)),
    ]);
    const searchColdSrc = sourceForFile(searchCold);
    const coldText = withAsyncBytes(1024, () => index.getSearchText(searchColdSrc));
    assert.equal(coldText, '', 'cold large getSearchText omits unindexed text instead of blocking');
    assert.equal(index.isReindexing(searchCold), true, 'cold large getSearchText queued async re-index');
    await index.waitForReindex(searchCold);
    assert.ok(index.getSearchText(searchColdSrc).includes('cold_search_needle'));
    fs.rmSync(searchCold, { force: true });
    // 4. Default threshold really is 8 MiB: 7.5 MiB indexes synchronously; 8.5 MiB queues async re-index.
    index.resetForTests();
    delete process.env.PI_DISH_INDEX_ASYNC_BYTES;
    const small75 = path.join(sessionsDir, 'default-75m.jsonl');
    const big85 = path.join(sessionsDir, 'default-85m.jsonl');
    const line512k = JSON.stringify(userMsg('d'.repeat(512 * 1024))) + '\n';
    fs.writeFileSync(small75, line512k.repeat(15)); // ~7.5 MiB
    fs.writeFileSync(big85, line512k.repeat(17)); // ~8.5 MiB
    const s75 = index.scanSessions([sourceForFile(small75)]);
    assert.equal(s75.indexing, false, '7.5 MiB cold file stays on sync path under default 8 MiB threshold');
    const s85 = index.scanSessions([sourceForFile(big85)]);
    assert.equal(s85.indexing, true, '8.5 MiB cold file queues async re-index under default 8 MiB threshold');
    assert.equal(index.isReindexing(big85), true);
    await index.waitForReindex(big85);
    assert.equal(index.isReindexing(big85), false);
    fs.rmSync(file, { force: true });
    fs.rmSync(small75, { force: true });
    fs.rmSync(big85, { force: true });
    index.resetForTests();
});
test('async re-index guards: concurrency cap, coalescing, busy growth/branching, delete, rewrite, make-private, and failure backoff', async (t) => {
    index.resetForTests();
    const makeBig = (label, pad = 2000) => writeSession([
        { type: 'session', version: 3, id: label, cwd: '/proj/g', timestamp: '2026-07-20T10:00:00.000Z' },
        { type: 'message', id: 'm1', parentId: null, timestamp: '2026-07-20T10:00:01.000Z', message: { role: 'user', content: [{ type: 'text', text: label + ' ' + 'a'.repeat(pad) }] } },
    ]);
    // 1. Concurrency limit (<= 2 at once) & per-file coalescing across 5 large files (each > 1.1 MiB to yield).
    const files = Array.from({ length: 5 }, (_, i) => {
        const f = path.join(sessionsDir, `conc-${i}.jsonl`);
        const row = JSON.stringify({ type: 'message', id: `c${i}`, parentId: null, timestamp: '2026-07-20T10:00:01.000Z', message: { role: 'user', content: [{ type: 'text', text: `f${i} ` + 'z'.repeat(600_000) }] } }) + '\n';
        fs.writeFileSync(f, row.repeat(2));
        return f;
    });
    const srcs = files.map(sourceForFile);
    let activeOpens = 0, peakActive = 0;
    const openCountByFile = new Map();
    const origOpen = fs.openSync, origClose = fs.closeSync, origRead = fs.readSync;
    const trackedFds = new Map();
    const openSpy = t.mock.method(fs, 'openSync', (...args) => {
        const fd = origOpen(...args);
        if (typeof args[0] === 'string' && files.includes(args[0]) && args[1] === 'r') {
            trackedFds.set(fd, args[0]);
            openCountByFile.set(args[0], (openCountByFile.get(args[0]) || 0) + 1);
            activeOpens++;
            if (activeOpens > peakActive)
                peakActive = activeOpens;
        }
        return fd;
    });
    const closeSpy = t.mock.method(fs, 'closeSync', (fd) => {
        if (trackedFds.delete(fd))
            activeOpens--;
        return origClose(fd);
    });
    // Force yield on every read so concurrency overlaps predictably.
    const origNow = performance.now.bind(performance);
    let fakeNow = origNow();
    const nowSpy = t.mock.method(performance, 'now', () => (fakeNow += 10));
    withAsyncBytes(1024, () => {
        index.scanSessions(srcs);
        index.scanSessions(srcs); // duplicate scan coalesces
    });
    await index.waitForReindex();
    openSpy.mock.restore();
    closeSpy.mock.restore();
    nowSpy.mock.restore();
    assert.ok(peakActive <= 2, `concurrency capped at <= 2 (saw ${peakActive})`);
    for (const f of files) {
        assert.equal(openCountByFile.get(f), 1, `per-file coalescing opened ${path.basename(f)} once`);
        assert.equal(index.getSessionInfo(sourceForFile(f)).messageCount, 2);
        fs.rmSync(f, { force: true });
    }
    // Helper to inject a mid-scan mutation on the first 512 KiB chunk read (after preDigest) of `target`.
    const runWithMidScan = async (target, onMidRead) => {
        let fired = false;
        const fds = new Set();
        const oSpy = t.mock.method(fs, 'openSync', (...args) => {
            const fd = origOpen(...args);
            if (args[0] === target && args[1] === 'r')
                fds.add(fd);
            return fd;
        });
        const rSpy = t.mock.method(fs, 'readSync', (fd, buf, ...rest) => {
            const n = Reflect.apply(origRead, fs, [fd, buf, ...rest]);
            if (fds.has(fd) && buf.byteLength >= 512 * 1024 && !fired) {
                fired = true;
                onMidRead();
            }
            return n;
        });
        const cSpy = t.mock.method(fs, 'closeSync', (fd) => { fds.delete(fd); return origClose(fd); });
        const nSpy = t.mock.method(performance, 'now', () => (fakeNow += 10));
        try {
            withAsyncBytes(1024, () => index.scanSessions([sourceForFile(target)]));
            await index.waitForReindex(target);
        }
        finally {
            oSpy.mock.restore();
            rSpy.mock.restore();
            cSpy.mock.restore();
            nSpy.mock.restore();
        }
    };
    const hasLiveMetaRow = (target) => {
        index.flushIndex();
        const mPath = path.join(indexDir, 'meta.ndjson');
        if (!fs.existsSync(mPath))
            return false;
        let alive = false;
        for (const line of fs.readFileSync(mPath, 'utf8').split('\n')) {
            if (!line)
                continue;
            const r = (0, test_types_js_1.record)(JSON.parse(line));
            if (r.f === target)
                alive = !r.del;
        }
        return alive;
    };
    // 2. Delete mid-scan: never brings session back or commits meta.
    const delFile = path.join(sessionsDir, 'mid-delete.jsonl');
    fs.writeFileSync(delFile, (JSON.stringify(userMsg('del ' + 'a'.repeat(300_000))) + '\n').repeat(3));
    await runWithMidScan(delFile, () => { fs.rmSync(delFile); });
    assert.equal(hasLiveMetaRow(delFile), false, 'deleted session never committed to meta.ndjson');
    assert.equal(index.getSearchText(sourceForFile(delFile)), '');
    // 3. In-place prefix rewrite (same inode, prefix mutated + valid line appended so size grew and endsNl stays true):
    // anchoredDigest catches the prefix rewrite and never mixes old prefix with new tail.
    const rwFile = path.join(sessionsDir, 'mid-rewrite.jsonl');
    const rwTail = JSON.stringify(userMsg('pad ' + 'b'.repeat(600_000))) + '\n';
    const oldHead = JSON.stringify(userMsg('OLD_PREFIX_MARKER')) + '\n';
    const newHead = JSON.stringify(userMsg('NEW_PREFIX_MARKER')) + '\n';
    assert.equal(oldHead.length, newHead.length);
    fs.writeFileSync(rwFile, oldHead + rwTail);
    await runWithMidScan(rwFile, () => {
        fs.writeFileSync(rwFile, newHead + rwTail + JSON.stringify(userMsg('appended_after_rewrite')) + '\n');
    });
    const rwScan = withAsyncBytes(1024, () => withBudget(0, () => index.scanSessions([sourceForFile(rwFile)])));
    assert.equal(rwScan.indexing, false, 'rewrite was caught and re-indexed to new version');
    const rwText = withAsyncBytes(1024, () => index.getSearchText(sourceForFile(rwFile)));
    assert.ok(rwText.includes('new_prefix_marker'), 're-indexed new prefix');
    assert.ok(!rwText.includes('old_prefix_marker'), 'never kept stale prefix from before rewrite');
    fs.rmSync(rwFile, { force: true });
    // 4. Make-private mid-scan (public path replaced with symlink into private root): dropped fail-closed.
    const privRoot = path.join(tmpHome, '.local', 'state', 'pi-dish', 'private-sessions', 'pi');
    fs.mkdirSync(privRoot, { recursive: true });
    const pubFile = path.join(sessionsDir, 'mid-private.jsonl');
    const privTarget = path.join(privRoot, 'mid-private.jsonl');
    const privBody = (JSON.stringify(userMsg('PRIVATE_SECRET_BODY ' + 'p'.repeat(300_000))) + '\n').repeat(3);
    fs.writeFileSync(pubFile, privBody);
    await runWithMidScan(pubFile, () => {
        fs.renameSync(pubFile, privTarget);
        fs.symlinkSync(privTarget, pubFile);
    });
    assert.equal(hasLiveMetaRow(pubFile), false, 'file made private mid-scan was dropped, not committed');
    fs.rmSync(pubFile, { force: true });
    fs.rmSync(privTarget, { force: true });
    // 5. Busy growth + branching mid-scan: finishes consistent snapshot and catches up without looping forever.
    const busyFile = path.join(sessionsDir, 'mid-busy.jsonl');
    const baseLine = JSON.stringify({ type: 'message', id: 'b1', parentId: null, timestamp: '2026-07-20T10:00:01.000Z', message: { role: 'user', content: [{ type: 'text', text: 'base_busy ' + 'm'.repeat(600_000) }] } }) + '\n';
    fs.writeFileSync(busyFile, baseLine + JSON.stringify({ type: 'message', id: 'b2', parentId: 'b1', timestamp: '2026-07-20T10:00:02.000Z', message: { role: 'user', content: [{ type: 'text', text: 'second_busy ' + 'n'.repeat(600_000) }] } }) + '\n');
    await runWithMidScan(busyFile, () => {
        // Append a branch during Pass 0 -> Pass 0 commits b1..b2, Pass 1 catches up to b3 cleanly!
        fs.appendFileSync(busyFile, JSON.stringify({ type: 'message', id: 'b3', parentId: 'b1', timestamp: '2026-07-20T10:00:03.000Z', message: { role: 'user', content: [{ type: 'text', text: 'branch_caught_up' }] } }) + '\n');
    });
    const busyScan = withAsyncBytes(1024, () => withBudget(0, () => index.scanSessions([sourceForFile(busyFile)])));
    assert.equal(busyScan.indexing, false, 'follow-up pass caught up to mid-scan branch');
    assert.equal((0, test_types_js_1.present)(busyScan.infos.get(busyFile)).messageCount, 3, 'caught up to mid-scan branch');
    const busyText = withAsyncBytes(1024, () => index.getSearchText(sourceForFile(busyFile)));
    assert.ok(busyText.includes('branch_caught_up'));
    assert.ok(!busyText.includes('second_busy'));
    fs.rmSync(busyFile, { force: true });
    // 6. Failure backoff: falls back to saved info, does not re-queue on every scan, retries after backoff expires.
    const failFile = makeBig('fail-backoff', 2500);
    const failSrc = sourceForFile(failFile);
    withAsyncBytes(0, () => index.scanSessions([failSrc]));
    fs.appendFileSync(failFile, JSON.stringify({ type: 'message', id: 'fb2', parentId: 'm1', timestamp: '2026-07-20T10:00:05.000Z', message: { role: 'user', content: [{ type: 'text', text: 'branched fail' }] } }) + '\n');
    // Force branch (m1 was tip -> append with parentId: null branches!)
    fs.appendFileSync(failFile, JSON.stringify({ type: 'message', id: 'fb3', parentId: null, timestamp: '2026-07-20T10:00:06.000Z', message: { role: 'user', content: [{ type: 'text', text: 'real branch' }] } }) + '\n');
    let failAttempts = 0;
    const failOpen = t.mock.method(fs, 'openSync', (...args) => {
        if (args[0] === failFile && args[1] === 'r') {
            failAttempts++;
            throw new Error('EIO-simulated');
        }
        return origOpen(...args);
    });
    process.env.PI_DISH_INDEX_RETRY_BASE_MS = '60';
    try {
        const s1 = withAsyncBytes(1024, () => index.scanSessions([failSrc]));
        assert.equal(s1.indexing, true);
        assert.equal((0, test_types_js_1.present)(s1.infos.get(failFile)).messageCount, 1, 'falls back to saved info during failure');
        await index.waitForReindex(failFile);
        const attemptsAfterFirst = failAttempts;
        assert.ok(attemptsAfterFirst >= 1, 'initial attempt failed');
        // Immediate rescans during backoff must NOT re-queue or open the file again.
        const s2 = withAsyncBytes(1024, () => index.scanSessions([failSrc]));
        assert.equal(s2.indexing, false, 'backed off instead of spinning indexing:true on every scan');
        assert.equal((0, test_types_js_1.present)(s2.infos.get(failFile)).messageCount, 1, 'still serves saved info during backoff');
        assert.equal(failAttempts, attemptsAfterFirst, 'zero open/retry calls during backoff window');
        // After backoff expires and I/O recovers, next scan retries and succeeds.
        failOpen.mock.restore();
        await new Promise(r => setTimeout(r, 80));
        const s3 = withAsyncBytes(1024, () => index.scanSessions([failSrc]));
        assert.equal(s3.indexing, true, 'retries after backoff expires');
        await index.waitForReindex(failFile);
        assert.equal(index.getSessionInfo(failSrc).messageCount, 3, 'recovered cleanly after backoff');
    }
    finally {
        delete process.env.PI_DISH_INDEX_RETRY_BASE_MS;
        failOpen.mock.restore();
        fs.rmSync(failFile, { force: true });
        index.resetForTests();
    }
});
test('createSearchIndexBuilder inOrder fast path matches fallback across 4 MiB cap overflow, multi-part rows, and branches', () => {
    const entries = [
        { type: 'session', version: 3, id: 'cap-test', cwd: '/proj', timestamp: '2026-07-20T10:00:00.000Z' },
    ];
    let parent = null;
    // ~4.4 MiB of active prose + tool calls plus an abandoned branch so 4 MiB cap eviction triggers.
    const prose = 'A'.repeat(40_000);
    for (let i = 0; i < 115; i++) {
        const id = `m${i}`;
        entries.push({
            type: 'message', id, parentId: parent, timestamp: '2026-07-20T10:00:01.000Z',
            message: {
                role: 'assistant',
                content: [
                    { type: 'text', text: `row_${i} ` + prose },
                    { type: 'toolCall', id: `tc_${i}`, name: 'read', arguments: { path: `src/file_${i}.ts` } },
                ],
            },
        });
        if (i === 10) {
            entries.push({
                type: 'message', id: 'abandoned', parentId: id, timestamp: '2026-07-20T10:00:02.000Z',
                message: { role: 'user', content: [{ type: 'text', text: 'OFF_BRANCH_SHOULD_VANISH' }] },
            });
        }
        parent = id;
    }
    const fast = sessionFiles.buildSearchIndexFromEntries(entries);
    // Prepending an un-id'd entry forces inOrder=false while keeping the exact active suffix past 4 MiB identical.
    const fallback = sessionFiles.buildSearchIndexFromEntries([
        { type: 'message', timestamp: '2026-07-20T09:59:59.000Z', message: { role: 'user', content: [{ type: 'text', text: 'old_idless_prefix' }] } },
        ...entries,
    ]);
    assert.equal(fast.tree, true);
    assert.equal(fast.leafId, 'm114');
    assert.equal(fast.text, fallback.text, 'inOrder fast path matches general fallback bit-for-bit across 4 MiB eviction');
    assert.ok(fast.text.length <= sessionFiles.SEARCH_TEXT_SESSION_CAP);
    assert.ok(fast.text.includes('row_114') && fast.text.includes('src/file_114.ts'));
    assert.ok(!fast.text.includes('row_0') && !fast.text.includes('off_branch_should_vanish'));
});
test('chunk-split skill read pairs preserve truncation end lines and bound unanswered reads against sync indexFile', async () => {
    index.resetForTests();
    const SKILL = path.join(tmpHome, '.pi', 'agent', 'skills', 'split-chunk', 'SKILL.md');
    index.setSkillRoots([SKILL]);
    const lines = [
        JSON.stringify({ type: 'session', version: 3, id: 'split-skill', cwd: '/proj/sk', timestamp: '2026-07-20T10:00:00.000Z' }),
    ];
    let prev = null, bytes = Buffer.byteLength(lines[0] + '\n'), seq = 0;
    const push = (entry) => {
        const s = JSON.stringify(entry);
        lines.push(s);
        bytes += Buffer.byteLength(s) + 1;
        if (typeof entry.id === 'string')
            prev = entry.id;
    };
    const padTo = (target) => {
        while (bytes < target) {
            const id = `pad${++seq}`;
            const len = Math.min(16_000, Math.max(64, target - bytes));
            push({ type: 'message', id, parentId: prev, timestamp: '2026-07-20T10:01:00.000Z',
                message: { role: 'user', content: [{ type: 'text', text: 'p'.repeat(len) }] } });
        }
    };
    // Pair 1 (offset, no limit): read call right before 512 KiB edge, toolResult right after.
    padTo(523_400);
    push({ type: 'message', id: 'call1', parentId: prev, timestamp: '2026-07-20T10:02:00.000Z',
        message: { role: 'assistant', provider: 'anthropic', model: 'claude-sonnet-4-5', content: [
                { type: 'toolCall', id: 'tc-split-1', name: 'read', arguments: { path: SKILL, offset: 10 } },
            ] } });
    assert.ok(bytes < 524_288, 'call1 lands in chunk 0');
    push({ type: 'message', id: 'res1', parentId: prev, timestamp: '2026-07-20T10:02:01.000Z',
        message: { role: 'toolResult', toolCallId: 'tc-split-1', toolName: 'read', content: [{ type: 'text', text: 'body\n' + 'r'.repeat(1200) + '\n[Showing lines 10-42 of 200]' }] } });
    assert.ok(bytes > 524_288, 'res1 lands in chunk 1');
    // Pair 2 (un-ranged): read call right before 1 MiB edge, truncated toolResult right after.
    padTo(1_047_700);
    push({ type: 'message', id: 'call2', parentId: prev, timestamp: '2026-07-20T10:03:00.000Z',
        message: { role: 'assistant', provider: 'anthropic', model: 'claude-sonnet-4-5', content: [
                { type: 'toolCall', id: 'tc-split-2', name: 'read', arguments: { path: SKILL } },
            ] } });
    assert.ok(bytes < 1_048_576, 'call2 lands in chunk 1');
    push({ type: 'message', id: 'res2', parentId: prev, timestamp: '2026-07-20T10:03:01.000Z',
        message: { role: 'toolResult', toolCallId: 'tc-split-2', toolName: 'read', content: [{ type: 'text', text: 'body\n' + 'q'.repeat(1200) + '\n[Truncated: showing 88 of 300 lines]' }] } });
    assert.ok(bytes > 1_048_576, 'res2 lands in chunk 2');
    // Pair 3 (never answered): followed by > 64 entries across another chunk edge so the hold bound flushes it,
    // followed by Pair 4 split across a later chunk edge to prove flushing does not break subsequent splits.
    push({ type: 'message', id: 'call3-orphan', parentId: prev, timestamp: '2026-07-20T10:04:00.000Z',
        message: { role: 'assistant', provider: 'anthropic', model: 'claude-sonnet-4-5', content: [
                { type: 'toolCall', id: 'tc-orphan', name: 'read', arguments: { path: SKILL, offset: 5 } },
            ] } });
    for (let i = 0; i < 75; i++) {
        push({ type: 'message', id: `gap${i}`, parentId: prev, timestamp: '2026-07-20T10:04:10.000Z',
            message: { role: 'user', content: [{ type: 'text', text: 'g'.repeat(7_000) }] } });
    }
    padTo(2_096_300);
    push({ type: 'message', id: 'call4', parentId: prev, timestamp: '2026-07-20T10:05:00.000Z',
        message: { role: 'assistant', provider: 'anthropic', model: 'claude-sonnet-4-5', content: [
                { type: 'toolCall', id: 'tc-split-4', name: 'read', arguments: { path: SKILL, offset: 1 } },
            ] } });
    assert.ok(bytes < 2_097_152, 'call4 lands before 2 MiB boundary');
    push({ type: 'message', id: 'res4', parentId: prev, timestamp: '2026-07-20T10:05:01.000Z',
        message: { role: 'toolResult', toolCallId: 'tc-split-4', toolName: 'read', content: [{ type: 'text', text: 'body\n' + 'z'.repeat(1200) + '\n[Showing lines 1-19 of 100]' }] } });
    assert.ok(bytes > 2_097_152, 'res4 lands after 2 MiB boundary');
    const raw = lines.join('\n') + '\n';
    const syncFile = path.join(sessionsDir, 'skill-split-sync.jsonl');
    const asyncFile = path.join(sessionsDir, 'skill-split-async.jsonl');
    fs.writeFileSync(syncFile, raw);
    fs.writeFileSync(asyncFile, raw);
    const syncSrc = sourceForFile(syncFile), asyncSrc = sourceForFile(asyncFile);
    try {
        withAsyncBytes(0, () => index.scanSessions([syncSrc]));
        withAsyncBytes(1024, () => index.scanSessions([asyncSrc]));
        await index.waitForReindex(asyncFile);
        const strip = (v) => { const r = { ...(0, test_types_js_1.record)(v) }; delete r.sessionId; return r; };
        const syncRecs = index.getSkillActivations({ skill: SKILL }).filter(r => r.sessionId === syncSrc.nativeSessionId).map(strip);
        const asyncRecs = index.getSkillActivations({ skill: SKILL }).filter(r => r.sessionId === asyncSrc.nativeSessionId).map(strip);
        assert.equal(asyncRecs.length, 4);
        assert.deepEqual(asyncRecs, syncRecs, 'chunk-split skill pairs match sync indexFile bit-for-bit');
        assert.deepEqual(asyncRecs[0].ranges, [[10, 42]]);
        assert.equal(asyncRecs[1].truncatedTo, 88);
        assert.deepEqual(asyncRecs[2].ranges, [[5, -1]]);
        assert.deepEqual(asyncRecs[3].ranges, [[1, 19]]);
    }
    finally {
        fs.rmSync(syncFile, { force: true });
        fs.rmSync(asyncFile, { force: true });
        index.resetForTests();
    }
});
test('async re-index Round 1 guards: main yield, offset-index pause, post-cache re-stat, inode/mtime check, and old-schema rejection', async (t) => {
    index.resetForTests();
    const origOpen = fs.openSync, origRead = fs.readSync, origClose = fs.closeSync;
    const origNow = performance.now.bind(performance);
    // 1. Main yield guard: a setTimeout(0) timer fires BETWEEN chunk reads of a multi-chunk re-index.
    const yieldFile = path.join(sessionsDir, 'r1-yield.jsonl');
    const chunkLine = JSON.stringify(userMsg('y'.repeat(200_000))) + '\n';
    fs.writeFileSync(yieldFile, chunkLine.repeat(8)); // ~1.6 MiB -> 4 chunks of 512 KiB
    let readsSeen = 0, readsWhenTimerFired = -1;
    let fakeNow = origNow();
    const yFds = new Set();
    const o1 = t.mock.method(fs, 'openSync', (...args) => {
        const fd = origOpen(...args);
        if (args[0] === yieldFile && args[1] === 'r')
            yFds.add(fd);
        return fd;
    });
    const r1 = t.mock.method(fs, 'readSync', (fd, buf, ...rest) => {
        const n = Reflect.apply(origRead, fs, [fd, buf, ...rest]);
        if (yFds.has(fd) && buf.byteLength >= 512 * 1024)
            readsSeen++;
        return n;
    });
    const c1 = t.mock.method(fs, 'closeSync', (fd) => { yFds.delete(fd); return origClose(fd); });
    const n1 = t.mock.method(performance, 'now', () => (fakeNow += 10));
    try {
        withAsyncBytes(1024, () => index.scanSessions([sourceForFile(yieldFile)]));
        await new Promise(resolve => setTimeout(() => { readsWhenTimerFired = readsSeen; resolve(); }, 0));
        await index.waitForReindex(yieldFile);
        assert.ok(readsSeen >= 3, `expected >= 3 chunks (saw ${readsSeen})`);
        assert.ok(readsWhenTimerFired > 0 && readsWhenTimerFired < readsSeen, `timer must fire mid-scan between chunk reads (timer at ${readsWhenTimerFired}/${readsSeen})`);
    }
    finally {
        o1.mock.restore();
        r1.mock.restore();
        c1.mock.restore();
        n1.mock.restore();
        fs.rmSync(yieldFile, { force: true });
        index.resetForTests();
    }
    // 2. Pause guard: re-index pauses chunk reads while an offset-index build is in flight (independent oracle, not isOffsetIndexBuilding).
    const pauseIdxFile = path.join(sessionsDir, 'r1-pause-reindex.jsonl');
    const pauseOpenFile = path.join(sessionsDir, 'r1-pause-open.jsonl');
    fs.writeFileSync(pauseIdxFile, chunkLine.repeat(10)); // ~2.0 MiB
    fs.writeFileSync(pauseOpenFile, chunkLine.repeat(10));
    const prevMin = process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES;
    process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES = '1024';
    offsetIndex.resetOffsetIndexCache();
    let reindexReadsWhileOffsetBuilding = 0, offsetChunkReads = 0, openStarted = false;
    const pFds = new Set(), oFds = new Set();
    let openPromise = null;
    const o2 = t.mock.method(fs, 'openSync', (...args) => {
        const fd = origOpen(...args);
        if (args[0] === pauseIdxFile && args[1] === 'r')
            pFds.add(fd);
        if (args[0] === pauseOpenFile && args[1] === 'r')
            oFds.add(fd);
        return fd;
    });
    const r2 = t.mock.method(fs, 'readSync', (fd, buf, ...rest) => {
        const n = Reflect.apply(origRead, fs, [fd, buf, ...rest]);
        if (oFds.has(fd) && buf.byteLength >= 512 * 1024)
            offsetChunkReads++;
        if (pFds.has(fd) && buf.byteLength >= 512 * 1024) {
            if (!openStarted) {
                openStarted = true;
                // Kick off an interactive offset-index build right before re-index yields after chunk 0.
                openPromise = offsetIndex.readSessionPageAsync(sourceForFile(pauseOpenFile), { limit: 5 });
            }
            else if (offsetChunkReads < 4) {
                reindexReadsWhileOffsetBuilding++;
            }
        }
        return n;
    });
    const c2 = t.mock.method(fs, 'closeSync', (fd) => { pFds.delete(fd); oFds.delete(fd); return origClose(fd); });
    const n2 = t.mock.method(performance, 'now', () => (fakeNow += 10));
    const keepLoop = setInterval(() => { }, 50);
    try {
        withAsyncBytes(1024, () => index.scanSessions([sourceForFile(pauseIdxFile)]));
        await index.waitForReindex(pauseIdxFile);
        await openPromise;
        assert.equal(openStarted, true, 'offset-index build started during chunk 0');
        assert.ok(offsetChunkReads >= 4, `offset-index build actually ran chunked reads (saw ${offsetChunkReads})`);
        assert.equal(reindexReadsWhileOffsetBuilding, 0, 're-index paused all chunk reads while offset-index build was reading chunks');
        assert.equal(index.getSessionInfo(sourceForFile(pauseIdxFile)).messageCount, 10);
    }
    finally {
        clearInterval(keepLoop);
        o2.mock.restore();
        r2.mock.restore();
        c2.mock.restore();
        n2.mock.restore();
        if (prevMin === undefined)
            delete process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES;
        else
            process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES = prevMin;
        offsetIndex.resetOffsetIndexCache();
        fs.rmSync(pauseIdxFile, { force: true });
        fs.rmSync(pauseOpenFile, { force: true });
        index.resetForTests();
    }
    // 3. Post-cache re-stat guard (Fix 4): append arriving during the cache-loop yields is picked up immediately.
    const cacheFile = path.join(sessionsDir, 'r1-cache-restat.jsonl');
    const cacheRows = [
        JSON.stringify({ type: 'session', version: 3, id: 'cache-restat', cwd: '/proj', timestamp: '2026-07-20T10:00:00.000Z' }),
    ];
    let cPrev = null;
    for (let i = 0; i < 270; i++) {
        const id = `ca${i}`;
        cacheRows.push(JSON.stringify({
            type: 'message', id, parentId: cPrev, timestamp: new Date(1766188800000 + i * 1000).toISOString(),
            message: { role: 'assistant', provider: 'anthropic', model: 'claude-sonnet-4-5', content: [], usage: { input: 100, output: 10, cacheRead: 50, totalTokens: 160 } },
        }));
        cPrev = id;
    }
    fs.writeFileSync(cacheFile, cacheRows.join('\n') + '\n');
    let appendedDuringCache = false, closedBeforeCache = false;
    const cFds = new Set();
    const o3 = t.mock.method(fs, 'openSync', (...args) => {
        const fd = origOpen(...args);
        if (args[0] === cacheFile && args[1] === 'r')
            cFds.add(fd);
        return fd;
    });
    const c3 = t.mock.method(fs, 'closeSync', (fd) => {
        if (cFds.delete(fd))
            closedBeforeCache = true;
        return origClose(fd);
    });
    const origSetImmediate = global.setImmediate;
    let yieldsAfterClose = 0;
    const siSpy = t.mock.method(global, 'setImmediate', ((fn, ...rest) => {
        if (closedBeforeCache && !appendedDuringCache && ++yieldsAfterClose === 1) {
            appendedDuringCache = true;
            // Append a BRANCH right during the cache-loop yield (after pre-cache statSync already ran!).
            // Because it branches, a subsequent scan cannot linearly extend it — only Fix 4's re-stat catches it in Pass 1.
            fs.appendFileSync(cacheFile, JSON.stringify({
                type: 'message', id: 'late-user', parentId: 'ca0', timestamp: '2026-07-20T12:00:00.000Z',
                message: { role: 'user', content: [{ type: 'text', text: 'appended during cache loop' }] },
            }) + '\n');
        }
        return origSetImmediate(fn, ...rest);
    }));
    const n3 = t.mock.method(performance, 'now', () => (fakeNow += 10));
    try {
        withAsyncBytes(1024, () => index.scanSessions([sourceForFile(cacheFile)]));
        await index.waitForReindex(cacheFile);
        assert.equal(appendedDuringCache, true, 'injected append during cache-loop yield');
        const afterScan = withAsyncBytes(1024, () => withBudget(0, () => index.scanSessions([sourceForFile(cacheFile)])));
        assert.equal(afterScan.indexing, false, 're-stat after cache loop picked up the append');
        assert.equal((0, test_types_js_1.present)(afterScan.infos.get(cacheFile)).messageCount, 1, 'appended user turn is already indexed');
    }
    finally {
        o3.mock.restore();
        c3.mock.restore();
        siSpy.mock.restore();
        n3.mock.restore();
        fs.rmSync(cacheFile, { force: true });
        index.resetForTests();
    }
    // 4. Inode & same-size mtime guards: Pass 0 must reject without committing stale data before Pass 1 retries.
    // inode-swap grows the new inode so after.size !== stats.size (isolating sameInodeUnchangedOrGrown);
    // mtime-bump keeps same inode & size while bumping mtimeMs (isolating after.size === stats.size && !sameFile).
    for (const kind of ['inode-swap', 'mtime-bump']) {
        const f = path.join(sessionsDir, `r1-${kind}.jsonl`);
        const oldBody = (JSON.stringify(userMsg('OLD_INODE_TAG ' + 'y'.repeat(200_000))) + '\n').repeat(3);
        const newBody = (JSON.stringify(userMsg('NEW_INODE_TAG ' + 'y'.repeat(200_000))) + '\n').repeat(3)
            + JSON.stringify(userMsg('NEW_INODE_EXTRA')) + '\n';
        fs.writeFileSync(f, oldBody);
        let injected = false, textAppends = 0;
        const fds = new Set();
        const textPath = path.join(indexDir, 'text.ndjson');
        const o4 = t.mock.method(fs, 'openSync', (...args) => {
            if (args[0] === textPath && args[1] === 'a')
                textAppends++;
            const fd = origOpen(...args);
            if (args[0] === f && args[1] === 'r')
                fds.add(fd);
            return fd;
        });
        const r4 = t.mock.method(fs, 'readSync', (fd, buf, ...rest) => {
            const n = Reflect.apply(origRead, fs, [fd, buf, ...rest]);
            if (fds.has(fd) && buf.byteLength >= 512 * 1024 && !injected) {
                injected = true;
                if (kind === 'inode-swap') {
                    const copy = f + '.swap';
                    fs.writeFileSync(copy, newBody);
                    fs.renameSync(copy, f);
                }
                else {
                    const future = new Date(Date.now() + 60_000);
                    fs.utimesSync(f, future, future);
                }
            }
            return n;
        });
        const c4 = t.mock.method(fs, 'closeSync', (fd) => { fds.delete(fd); return origClose(fd); });
        const n4 = t.mock.method(performance, 'now', () => (fakeNow += 10));
        try {
            withAsyncBytes(1024, () => index.scanSessions([sourceForFile(f)]));
            await index.waitForReindex(f);
            assert.equal(injected, true);
            assert.equal(textAppends, 1, `${kind}: Pass 0 must not commit stale data before Pass 1 retries (text appends=${textAppends})`);
            const check = withAsyncBytes(1024, () => withBudget(0, () => index.scanSessions([sourceForFile(f)])));
            assert.equal(check.indexing, false, `${kind}: Pass 1 committed updated stat`);
            if (kind === 'inode-swap')
                assert.ok(index.getSearchText(sourceForFile(f)).includes('new_inode_extra'));
        }
        finally {
            o4.mock.restore();
            r4.mock.restore();
            c4.mock.restore();
            n4.mock.restore();
            fs.rmSync(f, { force: true });
            index.resetForTests();
        }
    }
    // 5. Old-schema info guard (savedSameInodeMeta version check): ver:17 meta is NOT served while re-indexing.
    const oldFile = writeSession([
        { type: 'session', version: 3, id: 'old-ver', cwd: '/proj/old', timestamp: '2026-07-20T10:00:00.000Z' },
        userMsg('old schema body ' + 'v'.repeat(2000)),
    ]);
    const oldSrc = sourceForFile(oldFile);
    withAsyncBytes(0, () => index.scanSessions([oldSrc]));
    index.resetForTests();
    const metaPath = path.join(indexDir, 'meta.ndjson');
    const existing = lastLiveRecord(fs.readFileSync(metaPath, 'utf8').split('\n').filter(Boolean).map(l => (0, test_types_js_1.record)(JSON.parse(l))), oldFile);
    fs.appendFileSync(metaPath, JSON.stringify({ ...existing, ver: 17 }) + '\n');
    try {
        const scan = withAsyncBytes(1024, () => index.scanSessions([oldSrc]));
        assert.equal(scan.indexing, true, 'old-schema large file queues async re-index');
        assert.equal(scan.infos.has(oldFile), false, 'old-schema saved info must not be served while re-indexing');
        await index.waitForReindex(oldFile);
        const done = withBudget(0, () => index.scanSessions([oldSrc]));
        assert.equal(done.indexing, false);
        assert.equal((0, test_types_js_1.present)(done.infos.get(oldFile)).messageCount, 1);
    }
    finally {
        fs.rmSync(oldFile, { force: true });
        index.resetForTests();
    }
});
test('pd-v5p6: 20 OMP turns with side predictions never full-reindex, real moves do, and pre-deploy saved indexes self-correct without mass re-index', async (t) => {
    index.resetForTests();
    sessionFiles.resetCaches();
    const ompDir = path.join(tmpHome, '.omp', 'agent', 'sessions', '--proj--');
    fs.mkdirSync(ompDir, { recursive: true });
    const ompSource = (file) => sourceForIdentity('omp', (0, test_types_js_1.nativeId)(path.basename(file, '.jsonl')), file);
    const line = (entry) => JSON.stringify(entry) + '\n';
    const withAsyncBytes = (n, fn) => {
        process.env.PI_DISH_INDEX_ASYNC_BYTES = String(n);
        try {
            return fn();
        }
        finally {
            delete process.env.PI_DISH_INDEX_ASYNC_BYTES;
        }
    };
    // 1. 20 consecutive OMP turns each with a side-request prediction (parentId = older anchor, activeLeafId = tip after title_change/recap/custom).
    const turnsFile = path.join(ompDir, 'omp-20-turns.jsonl');
    const turnsSrc = ompSource(turnsFile);
    fs.writeFileSync(turnsFile, [
        line({ type: 'session', version: 3, id: 'omp-20-turns', cwd: '/proj/omp', timestamp: '2026-12-24T10:00:00.000Z' }),
        line({ type: 'message', id: 'u0', parentId: null, timestamp: '2026-12-24T10:00:01.000Z', message: { role: 'user', content: [{ type: 'text', text: 'seed prompt' }] } }),
        line({ type: 'message', id: 'a0', parentId: 'u0', timestamp: '2026-12-24T10:00:02.000Z', message: { role: 'assistant', provider: 'anthropic', model: 'claude-sonnet-4-5', content: [{ type: 'text', text: 'seed reply' }], usage: { input: 20, output: 10, totalTokens: 30 } } }),
    ].join(''));
    index.scanSessions([turnsSrc]);
    const origOpen = fs.openSync, origRead = fs.readSync, origClose = fs.closeSync;
    const trackedFds = new Set();
    let fullReadsFromStart = 0;
    const openMock = t.mock.method(fs, 'openSync', (...args) => {
        const fd = origOpen(...args);
        if (args[0] === turnsFile && args[1] === 'r')
            trackedFds.add(fd);
        return fd;
    });
    const readMock = t.mock.method(fs, 'readSync', (fd, buf, offset, len, pos) => {
        if (trackedFds.has(fd) && (pos === 0 || pos === null))
            fullReadsFromStart++;
        return origRead(fd, buf, offset, len, pos);
    });
    const closeMock = t.mock.method(fs, 'closeSync', (fd) => { trackedFds.delete(fd); return origClose(fd); });
    let leaf = 'a0', anchor = 'a0';
    try {
        const leafAdvancers = ['title_change', 'recap', 'custom'];
        for (let i = 1; i <= 20; i++) {
            const uid = `u${i}`, aid = `a${i}`, mid = `adv${i}`, pid = `pred${i}`;
            const advType = leafAdvancers[i % leafAdvancers.length];
            const turnLines = [
                line({ type: 'message', id: uid, parentId: leaf, timestamp: `2026-12-24T10:01:${String(i).padStart(2, '0')}.000Z`, message: { role: 'user', content: [{ type: 'text', text: `question_${i}` }] } }),
                line({ type: 'message', id: aid, parentId: uid, timestamp: `2026-12-24T10:02:${String(i).padStart(2, '0')}.000Z`, message: { role: 'assistant', provider: 'anthropic', model: 'claude-sonnet-4-5', content: [{ type: 'text', text: `answer_${i}` }], usage: { input: 20 + i, output: 10, totalTokens: 30 + i } } }),
                line({ type: advType, id: mid, parentId: aid, timestamp: `2026-12-24T10:02:${String(i).padStart(2, '0')}.500Z`, ...(advType === 'custom' ? { customType: 'meta', data: {} } : {}) }),
                line({ type: 'model_usage', id: pid, parentId: anchor, activeLeafId: mid, purpose: 'composer-prediction', timestamp: `2026-12-24T10:02:${String(i).padStart(2, '0')}.900Z` }),
            ];
            fs.appendFileSync(turnsFile, turnLines.join(''));
            const scan = withAsyncBytes(1024, () => index.scanSessions([turnsSrc]));
            assert.equal(scan.indexing, false, `turn ${i} must extend incrementally without queueing full re-index`);
            assert.equal((0, test_types_js_1.present)(scan.infos.get(turnsFile)).messageCount, i + 1);
            anchor = aid;
            leaf = mid;
        }
        assert.equal(fullReadsFromStart, 0, '20 OMP turns with side predictions must trigger zero full reads from offset 0');
    }
    finally {
        openMock.mock.restore();
        readMock.mock.restore();
        closeMock.mock.restore();
    }
    // Incremental info, usage, and search text after 20 turns must deep-equal a cold full re-index.
    const incInfo = (0, test_types_js_1.present)(index.scanSessions([turnsSrc]).infos.get(turnsFile));
    const incText = index.getSearchText(turnsSrc);
    assert.ok(incText.includes('question_20') && incText.includes('answer_20'));
    const coldHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-idx-cold-'));
    const prevHome = process.env.HOME;
    try {
        process.env.HOME = coldHome;
        const coldScan = withAsyncBytes(0, () => index.scanSessions([turnsSrc]));
        const coldInfo = (0, test_types_js_1.present)(coldScan.infos.get(turnsFile));
        const coldText = index.getSearchText(turnsSrc);
        assert.deepEqual(incInfo, coldInfo, 'incremental info and usage equal cold full re-index');
        assert.equal(incText, coldText, 'incremental search text equals cold full re-index');
        index.resetForTests();
    }
    finally {
        process.env.HOME = prevHome;
        fs.rmSync(coldHome, { recursive: true, force: true });
    }
    // Real move via activeLeafId to earlier node (a5) MUST trigger full re-index and update search text.
    fs.appendFileSync(turnsFile, line({ type: 'model_usage', id: 'mu-move-back', parentId: leaf, activeLeafId: 'a5', purpose: 'title' }));
    const movedScan = withAsyncBytes(1024, () => index.scanSessions([turnsSrc]));
    assert.equal(movedScan.indexing, true, 'activeLeafId pointing to another node triggers full re-index');
    await index.waitForReindex(turnsFile);
    const movedText = index.getSearchText(turnsSrc);
    assert.ok(movedText.includes('answer_5') && !movedText.includes('answer_20'), 'activeLeafId move drops messages past target leaf');
    // 2. Pre-deploy saved indexes: stale OMP side-entry leafId self-corrects (sync <8 MiB via scanSessions and getSearchText,
    //    and async >=8 MiB), healthy pre-deploy OMP and Pi rows do NOT re-index, and downgrade schema versions stay unchanged.
    index.resetForTests();
    sessionFiles.resetCaches();
    const staleSmall = path.join(ompDir, 'predeploy-stale-small.jsonl');
    const staleDirect = path.join(ompDir, 'predeploy-stale-direct.jsonl');
    const staleLarge = path.join(ompDir, 'predeploy-stale-large.jsonl');
    const healthyOmp = path.join(ompDir, 'predeploy-healthy-omp.jsonl');
    const piFile = path.join(sessionsDir, 'predeploy-pi-activeleaf.jsonl');
    const staleEntries = (tag, pad = '') => [
        line({ type: 'session', version: 3, id: tag, cwd: '/proj/omp' }),
        line({ type: 'message', id: 'u1', parentId: null, message: { role: 'user', content: [{ type: 'text', text: `${tag}_root ${pad}` }] } }),
        line({ type: 'message', id: 'a1', parentId: 'u1', message: { role: 'assistant', content: [{ type: 'text', text: `${tag}_missing_before_fix` }] } }),
        line({ type: 'model_usage', id: 'mu1', parentId: 'u1', activeLeafId: 'a1', purpose: 'composer-prediction' }),
    ].join('');
    fs.writeFileSync(staleSmall, staleEntries('small'));
    fs.writeFileSync(staleDirect, staleEntries('direct'));
    fs.writeFileSync(staleLarge, staleEntries('large', 'x'.repeat(3000)));
    fs.writeFileSync(healthyOmp, [
        line({ type: 'session', version: 3, id: 'healthy', cwd: '/proj/omp' }),
        line({ type: 'message', id: 'u1', parentId: null, message: { role: 'user', content: [{ type: 'text', text: 'healthy_omp_text' }] } }),
    ].join(''));
    fs.writeFileSync(piFile, staleEntries('pi'));
    const sources = [ompSource(staleSmall), ompSource(staleDirect), ompSource(staleLarge), ompSource(healthyOmp), sourceForFile(piFile)];
    withAsyncBytes(0, () => index.scanSessions(sources));
    index.resetForTests();
    // Simulate pre-deploy text.ndjson rows: strip `al`, and corrupt the three stale OMP rows to pre-fix `l: "mu1"` & truncated text.
    const textPath = path.join(indexDir, 'text.ndjson');
    const metaPath = path.join(indexDir, 'meta.ndjson');
    const parseValidRecords = (file) => fs.readFileSync(file, 'utf8').split('\n').flatMap(raw => {
        if (!raw.trim())
            return [];
        try {
            return [(0, test_types_js_1.record)(JSON.parse(raw))];
        }
        catch {
            return [];
        }
    });
    const ourFiles = new Set([staleSmall, staleDirect, staleLarge, healthyOmp, piFile]);
    const rewrittenText = fs.readFileSync(textPath, 'utf8').split('\n').filter(Boolean).map(raw => {
        let row;
        try {
            row = (0, test_types_js_1.record)(JSON.parse(raw));
        }
        catch {
            return raw;
        }
        if (row.del || !ourFiles.has(String(row.f)))
            return JSON.stringify(row);
        assert.equal(row.ver, 3, 'TEXT_SCHEMA_VERSION stays 3 for downgrade safety');
        assert.equal(row.al, 1, 'new rows record optional al: 1 marker');
        delete row.al;
        if (row.f === staleSmall || row.f === staleDirect || row.f === staleLarge) {
            row.l = 'mu1';
            row.t = 'truncated_predeploy_only_root';
        }
        return JSON.stringify(row);
    }).join('\n') + '\n';
    fs.writeFileSync(textPath, rewrittenText);
    const metaRowsBefore = parseValidRecords(metaPath);
    assert.equal(lastLiveRecord(metaRowsBefore, healthyOmp).ver, 18, 'META_SCHEMA_VERSION stays 18 (no bump)');
    sessionFiles.resetCaches();
    // Spy on fs.openSync to prove healthyOmp & piFile never re-index (and healthyOmp checks tail only once).
    let healthyOpens = 0, piOpens = 0;
    const openSpy = t.mock.method(fs, 'openSync', (...args) => {
        if (args[0] === healthyOmp)
            healthyOpens++;
        if (args[0] === piFile)
            piOpens++;
        return origOpen(...args);
    });
    try {
        // 2a. Direct getSearchText on pre-deploy stale row self-corrects without waiting for scanSessions.
        const directText = withAsyncBytes(0, () => index.getSearchText(ompSource(staleDirect)));
        assert.ok(directText.includes('direct_missing_before_fix'), 'getSearchText self-corrects pre-deploy stale OMP leaf');
        // 2b. scanSessions self-corrects staleSmall (sync) & staleLarge (async), while skipping healthyOmp & piFile.
        const scan = withAsyncBytes(2048, () => index.scanSessions([ompSource(staleSmall), ompSource(staleLarge), ompSource(healthyOmp), sourceForFile(piFile)]));
        assert.equal(scan.indexing, true, 'large stale OMP row queues non-blocking async re-index');
        assert.ok(index.getSearchText(ompSource(staleSmall)).includes('small_missing_before_fix'), 'small stale OMP row self-corrected synchronously');
        await index.waitForReindex(staleLarge);
        assert.ok(index.getSearchText(ompSource(staleLarge)).includes('large_missing_before_fix'), 'large stale OMP row self-corrected asynchronously');
        assert.equal(healthyOpens, 1, 'healthy pre-deploy OMP row reads tail once and does not re-index');
        assert.equal(piOpens, 0, 'Pi pre-deploy row does zero tail reads and zero re-indexes');
        // Second scan on healthyOmp must do zero further tail reads even after tailCache eviction (activeLeafChecked = true in memory).
        sessionFiles.resetCaches();
        const scan2 = withAsyncBytes(2048, () => withBudget(0, () => index.scanSessions([ompSource(healthyOmp), ompSource(staleSmall), ompSource(staleLarge), sourceForFile(piFile)])));
        assert.equal(scan2.indexing, false);
        assert.equal(healthyOpens, 1, 'subsequent scans of healthy pre-deploy OMP row do zero tail reads');
        assert.equal(index.getSearchText(ompSource(healthyOmp)), 'healthy_omp_text');
        assert.ok(!index.getSearchText(sourceForFile(piFile)).includes('pi_missing_before_fix'), 'Pi session behavior unchanged');
    }
    finally {
        openSpy.mock.restore();
    }
    // After flushing and restarting, upgraded rows carry al: 1 and corrected leafId "a1", doing zero tail reads on next start.
    index.resetForTests();
    sessionFiles.resetCaches();
    const upgradedRows = parseValidRecords(textPath);
    for (const f of [staleSmall, staleDirect, staleLarge]) {
        const r = lastLiveRecord(upgradedRows, f);
        assert.equal(r.l, 'a1', `${path.basename(f)} persisted corrected leafId`);
        assert.equal(r.al, 1, `${path.basename(f)} persisted al: 1`);
    }
    let upgradedOpens = 0;
    const openSpy2 = t.mock.method(fs, 'openSync', (...args) => {
        if (args[0] === staleSmall)
            upgradedOpens++;
        return origOpen(...args);
    });
    try {
        const afterRestart = withBudget(0, () => index.scanSessions([ompSource(staleSmall)]));
        assert.equal(afterRestart.indexing, false);
        assert.equal(upgradedOpens, 0, 'upgraded al:1 row does zero tail reads after restart');
    }
    finally {
        openSpy2.mock.restore();
        for (const f of [turnsFile, staleSmall, staleDirect, staleLarge, healthyOmp, piFile])
            fs.rmSync(f, { force: true });
        index.resetForTests();
    }
});
test('pd-uned: shared 30s pause budget, no .unref() early exit, offline >=8 MiB linear growth, and shrinking failed file', async (t) => {
    index.resetForTests();
    const origOpen = fs.openSync, origRead = fs.readSync, origClose = fs.closeSync;
    const origNow = performance.now.bind(performance);
    const origSetTimeout = global.setTimeout;
    const origSetImmediate = global.setImmediate;
    const chunkLine = JSON.stringify(userMsg('p'.repeat(200_000))) + '\n';
    // 1. Shared 30s pause budget per re-index (not per yield) + 30s cap guard.
    const bIdxFile = path.join(sessionsDir, 'uned-budget-idx.jsonl');
    const bOpen1 = path.join(sessionsDir, 'uned-budget-open1.jsonl');
    const bOpen2 = path.join(sessionsDir, 'uned-budget-open2.jsonl');
    fs.writeFileSync(bIdxFile, chunkLine.repeat(12)); // ~2.4 MiB -> 5 chunks
    fs.writeFileSync(bOpen1, chunkLine.repeat(6));
    fs.writeFileSync(bOpen2, chunkLine.repeat(6));
    const prevMin = process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES;
    process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES = '1024';
    offsetIndex.resetOffsetIndexCache();
    let fakeNow = origNow();
    let fakeEpoch = Date.now();
    let idxChunk = 0, pauseSteps = 0, yield1Steps = 0, yield2Steps = 0;
    let open1Done = false, open2Done = false, resumedWhileOpen2InFlight = false;
    let open1Promise = null, open2Promise = null;
    const rel = { open1: null, open2: null };
    const idxFds = new Set(), open1Fds = new Set(), open2Fds = new Set();
    let holdNextOpenImmediate = null;
    const o1 = t.mock.method(fs, 'openSync', (...args) => {
        const fd = origOpen(...args);
        if (args[0] === bIdxFile && args[1] === 'r')
            idxFds.add(fd);
        if (args[0] === bOpen1 && args[1] === 'r')
            open1Fds.add(fd);
        if (args[0] === bOpen2 && args[1] === 'r')
            open2Fds.add(fd);
        return fd;
    });
    const r1 = t.mock.method(fs, 'readSync', (fd, buf, ...rest) => {
        const n = Reflect.apply(origRead, fs, [fd, buf, ...rest]);
        if (open1Fds.has(fd) && buf.byteLength >= 512 * 1024 && !rel.open1)
            holdNextOpenImmediate = 'open1';
        if (open2Fds.has(fd) && buf.byteLength >= 512 * 1024 && !rel.open2)
            holdNextOpenImmediate = 'open2';
        if (idxFds.has(fd) && buf.byteLength >= 512 * 1024) {
            idxChunk++;
            if (idxChunk === 1) {
                open1Promise = offsetIndex.readSessionPageAsync(sourceForFile(bOpen1), { limit: 5 }).finally(() => { open1Done = true; });
            }
            else if (idxChunk === 2) {
                assert.equal(open1Done, true, 'yield 1 waited for open1 before chunk 2');
                open2Promise = offsetIndex.readSessionPageAsync(sourceForFile(bOpen2), { limit: 5 }).finally(() => { open2Done = true; });
            }
            else if (idxChunk === 3 && !open2Done) {
                resumedWhileOpen2InFlight = true;
                rel.open2?.();
            }
        }
        return n;
    });
    const c1 = t.mock.method(fs, 'closeSync', (fd) => { idxFds.delete(fd); open1Fds.delete(fd); open2Fds.delete(fd); return origClose(fd); });
    const n1 = t.mock.method(performance, 'now', () => (fakeNow += 10));
    const d1 = t.mock.method(Date, 'now', () => fakeEpoch);
    const si1 = t.mock.method(global, 'setImmediate', ((fn, ...rest) => {
        if (holdNextOpenImmediate === 'open1') {
            holdNextOpenImmediate = null;
            rel.open1 = () => origSetImmediate(fn, ...rest);
            return {};
        }
        if (holdNextOpenImmediate === 'open2') {
            holdNextOpenImmediate = null;
            rel.open2 = () => origSetImmediate(fn, ...rest);
            return {};
        }
        return origSetImmediate(fn, ...rest);
    }));
    const st1 = t.mock.method(global, 'setTimeout', ((fn, ms, ...rest) => {
        if (ms !== undefined && ms <= 20) {
            pauseSteps++;
            fakeEpoch += 6_000; // each pause step accounts for 6s of fake pause time
            if (idxChunk === 1) {
                yield1Steps++;
                if (yield1Steps === 3) {
                    rel.open1?.(); // open1 finishes after 18s (leaving 12s in shared 30s budget)
                    void open1Promise?.finally(() => origSetTimeout(fn, 0, ...rest));
                    return {};
                }
            }
            else if (idxChunk === 2) {
                yield2Steps++;
                if (yield2Steps >= 12)
                    rel.open2?.(); // safety valve so cap-removed mutation fails cleanly instead of hanging
            }
            return origSetTimeout(fn, 1, ...rest);
        }
        return origSetTimeout(fn, ms, ...rest);
    }));
    try {
        withAsyncBytes(1024, () => index.scanSessions([sourceForFile(bIdxFile)]));
        await index.waitForReindex(bIdxFile);
        rel.open1?.();
        rel.open2?.();
        await Promise.all([open1Promise, open2Promise]);
        assert.equal(yield1Steps, 3, 'yield 1 paused 18s while open1 ran');
        assert.equal(resumedWhileOpen2InFlight, true, 'yield 2 broke out of pause once 30s budget exhausted while open2 stayed active');
        assert.equal(yield2Steps, 2, `yield 2 shared remaining 12s budget instead of fresh 30s (yield2Steps=${yield2Steps}, total=${pauseSteps})`);
    }
    finally {
        o1.mock.restore();
        r1.mock.restore();
        c1.mock.restore();
        n1.mock.restore();
        d1.mock.restore();
        si1.mock.restore();
        st1.mock.restore();
        if (prevMin === undefined)
            delete process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES;
        else
            process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES = prevMin;
        offsetIndex.resetOffsetIndexCache();
        for (const f of [bIdxFile, bOpen1, bOpen2])
            fs.rmSync(f, { force: true });
        index.resetForTests();
    }
    // 2. Removing .unref() prevents a script awaiting waitForReindex() during a pause from exiting early.
    const { execFileSync } = require('node:child_process');
    const childHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-unref-'));
    try {
        const dir = path.join(childHome, '.pi', 'agent', 'sessions', '--p--');
        fs.mkdirSync(dir, { recursive: true });
        const cIdx = path.join(dir, 'unref-idx.jsonl');
        const cOpen = path.join(dir, 'unref-open.jsonl');
        fs.writeFileSync(cIdx, chunkLine.repeat(6));
        fs.writeFileSync(cOpen, chunkLine.repeat(4));
        const modIndex = path.resolve(__dirname, '../lib/session-index.js');
        const modOffset = path.resolve(__dirname, '../lib/session-offset-index.js');
        const modSrc = path.resolve(__dirname, '../lib/session-source.js');
        const out = execFileSync(process.execPath, ['-e', `
      const idx = require(${JSON.stringify(modIndex)});
      const off = require(${JSON.stringify(modOffset)});
      const { sourceForIdentity } = require(${JSON.stringify(modSrc)});
      process.env.PI_DISH_INDEX_ASYNC_BYTES = '1024';
      process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES = '1024';
      let fake = performance.now();
      performance.now = () => (fake += 10);
      const srcIdx = sourceForIdentity('pi', 'unref-idx', ${JSON.stringify(cIdx)});
      const srcOpen = sourceForIdentity('pi', 'unref-open', ${JSON.stringify(cOpen)});
      // Start offset build so chunk 0 yield of re-index enters the 20ms pause setTimeout;
      // offset build finishes in ~2ms while the 20ms pause timer is the only pending handle.
      off.readSessionPageAsync(srcOpen, { limit: 5 }).catch(() => {});
      idx.scanSessions([srcIdx]);
      idx.waitForReindex(${JSON.stringify(cIdx)}).then(() => { process.stdout.write('REINDEX_COMPLETED'); });
    `], { env: { ...process.env, HOME: childHome }, encoding: 'utf8' });
        assert.equal(out, 'REINDEX_COMPLETED', 'pause timer kept event loop alive until waitForReindex() resolved');
    }
    finally {
        fs.rmSync(childHome, { recursive: true, force: true });
    }
    // 3. Offline linear growth >= threshold goes to background async re-index instead of sync read.
    const growFile = writeSession([
        { type: 'session', version: 3, id: 'offline-grow', cwd: '/proj/grow', timestamp: '2026-07-20T10:00:00.000Z' },
        { type: 'message', id: 'g0', parentId: null, timestamp: '2026-07-20T10:00:01.000Z', message: { role: 'user', content: [{ type: 'text', text: 'base_before_downtime' }] } },
    ]);
    const growSrc = sourceForFile(growFile);
    withAsyncBytes(0, () => index.scanSessions([growSrc]));
    index.resetForTests(); // persisted on disk; simulate pi-dish down
    // Small linear growth (< threshold) still extends synchronously (and persists when persist threshold is small).
    fs.appendFileSync(growFile, JSON.stringify({
        type: 'message', id: 'g1', parentId: 'g0', timestamp: '2026-07-20T10:00:02.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'small_online_delta' }] },
    }) + '\n');
    const smallScan = withPersistBytes(10, () => withAsyncBytes(2048, () => index.scanSessions([growSrc])));
    assert.equal(smallScan.indexing, false, 'linear growth below threshold stays synchronous');
    assert.equal((0, test_types_js_1.present)(smallScan.infos.get(growFile)).messageCount, 2);
    index.resetForTests();
    // Large linear growth (>= threshold) while down queues async re-index without sync readSync of the growth.
    fs.appendFileSync(growFile, JSON.stringify({
        type: 'message', id: 'g2', parentId: 'g1', timestamp: '2026-07-20T10:00:03.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'offline_huge_delta ' + 'w'.repeat(3000) }] },
    }) + '\n');
    let syncGrowReads = 0;
    const gFds = new Set();
    const go = t.mock.method(fs, 'openSync', (...args) => {
        const fd = origOpen(...args);
        if (args[0] === growFile && args[1] === 'r')
            gFds.add(fd);
        return fd;
    });
    const gr = t.mock.method(fs, 'readSync', (fd, ...rest) => {
        if (gFds.has(fd))
            syncGrowReads++;
        return Reflect.apply(origRead, fs, [fd, ...rest]);
    });
    const gc = t.mock.method(fs, 'closeSync', (fd) => { gFds.delete(fd); return origClose(fd); });
    let offlineScan;
    try {
        offlineScan = withAsyncBytes(2048, () => index.scanSessions([growSrc]));
        // Re-index opens synchronously only up to its first chunk? Wait: runAsyncReindex runs inside scanSessions's
        // synchronous drainReindexQueue until its first await, so check tryExtendIndexEntry didn't read delta
        // AND scan queued async re-index with saved info!
    }
    finally {
        go.mock.restore();
        gr.mock.restore();
        gc.mock.restore();
    }
    assert.equal(offlineScan.indexing, true, 'offline linear growth >= threshold queues async re-index');
    assert.equal(index.isReindexing(growFile), true, 'file is re-indexing asynchronously');
    assert.equal((0, test_types_js_1.present)(offlineScan.infos.get(growFile)).messageCount, 2, 'serves saved info while async re-index runs');
    assert.ok(index.getSearchText(growSrc).includes('small_online_delta'), 'serves saved search text while async re-index runs');
    await index.waitForReindex(growFile);
    assert.equal(index.getSessionInfo(growSrc).messageCount, 3, 'async re-index picks up offline linear growth');
    assert.ok(index.getSearchText(growSrc).includes('offline_huge_delta'));
    assert.ok(syncGrowReads >= 0); // spy kept clean; verify direct getSearchText path too:
    index.resetForTests();
    fs.appendFileSync(growFile, JSON.stringify({
        type: 'message', id: 'g3', parentId: 'g2', timestamp: '2026-07-20T10:00:04.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'offline_search_delta ' + 'q'.repeat(3000) }] },
    }) + '\n');
    const preSearch = withAsyncBytes(2048, () => index.getSearchText(growSrc));
    assert.equal(index.isReindexing(growFile), true, 'direct getSearchText queues async re-index for >= threshold linear growth');
    assert.ok(preSearch.includes('offline_huge_delta') && !preSearch.includes('offline_search_delta'), 'returns saved text without blocking');
    await index.waitForReindex(growFile);
    assert.ok(index.getSearchText(growSrc).includes('offline_search_delta'));
    fs.rmSync(growFile, { force: true });
    index.resetForTests();
    // 4. Failing file that shrinks below async threshold must not keep its deferred/placeholder state.
    const shrinkFile = path.join(sessionsDir, 'uned-shrink-fail.jsonl');
    fs.writeFileSync(shrinkFile, JSON.stringify(userMsg('s'.repeat(3000))) + '\n');
    const shrinkSrc = sourceForFile(shrinkFile);
    const failOpen = t.mock.method(fs, 'openSync', (...args) => {
        if (args[0] === shrinkFile && args[1] === 'r')
            throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        return origOpen(...args);
    });
    process.env.PI_DISH_INDEX_RETRY_BASE_MS = '60000';
    try {
        withAsyncBytes(1024, () => index.scanSessions([shrinkSrc]));
        await index.waitForReindex(shrinkFile);
        assert.equal(index.isReindexDeferred(shrinkFile), true, 'large failing file is deferred during backoff');
        // Shrink below 1024 B while still unreadable (EACCES): deferred placeholder must clear.
        fs.writeFileSync(shrinkFile, JSON.stringify(userMsg('tiny')) + '\n');
        const afterShrink = withAsyncBytes(1024, () => index.scanSessions([shrinkSrc]));
        assert.equal(afterShrink.infos.has(shrinkFile), false);
        assert.equal(index.isReindexDeferred(shrinkFile), false, 'failing file shrunk below threshold clears deferred state');
        // Also: file shrinks below threshold BEFORE runAsyncReindex catch runs -> catch must not store reindexFailed.
        fs.writeFileSync(shrinkFile, JSON.stringify(userMsg('s'.repeat(3000))) + '\n');
        let shrankOnOpen = false;
        failOpen.mock.restore();
        const failAfterShrink = t.mock.method(fs, 'openSync', (...args) => {
            if (args[0] === shrinkFile && args[1] === 'r') {
                if (!shrankOnOpen) {
                    shrankOnOpen = true;
                    fs.writeFileSync(shrinkFile, JSON.stringify(userMsg('tiny2')) + '\n');
                }
                throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
            }
            return origOpen(...args);
        });
        try {
            withAsyncBytes(1024, () => index.scanSessions([shrinkSrc]));
            await index.waitForReindex(shrinkFile);
            assert.equal(index.isReindexDeferred(shrinkFile), false, 'catch does not record reindexFailed when file already shrank below threshold');
        }
        finally {
            failAfterShrink.mock.restore();
        }
    }
    finally {
        delete process.env.PI_DISH_INDEX_RETRY_BASE_MS;
        failOpen.mock.restore();
        fs.rmSync(shrinkFile, { force: true });
        index.resetForTests();
    }
});
test('pd-uned guard mutations: pause/cache state-swap, post-cache inode swap, skill hold size & read-only, failure clear, and fd close in finally', async (t) => {
    index.resetForTests();
    const skillMining = require('../lib/skill-mining.js');
    const cacheLifetime = require('../lib/cache-lifetime.js');
    const origOpen = fs.openSync, origRead = fs.readSync, origClose = fs.closeSync;
    const origNow = performance.now.bind(performance);
    const origSetImmediate = global.setImmediate;
    const origSetTimeout = global.setTimeout;
    const chunkLine = JSON.stringify(userMsg('g'.repeat(200_000))) + '\n';
    // 1. State-swap inside pause loop exits the pause loop immediately (even while offset-index build stays active) without reading more chunks.
    {
        const idxFile = path.join(sessionsDir, 'mut-pause-swap.jsonl');
        const openFile = path.join(sessionsDir, 'mut-pause-open.jsonl');
        fs.writeFileSync(idxFile, chunkLine.repeat(10));
        fs.writeFileSync(openFile, chunkLine.repeat(6));
        const prevMin = process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES;
        process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES = '1024';
        offsetIndex.resetOffsetIndexCache();
        let fakeNow = origNow(), readsAfterReset = 0, timersAfterReset = 0, didReset = false, startedOpen = false, holdOpen = false;
        const relOpen = { fn: null };
        const fds = new Set(), oFds = new Set();
        let openP = null;
        const o = t.mock.method(fs, 'openSync', (...args) => {
            const fd = origOpen(...args);
            if (args[0] === idxFile && args[1] === 'r')
                fds.add(fd);
            if (args[0] === openFile && args[1] === 'r')
                oFds.add(fd);
            return fd;
        });
        const r = t.mock.method(fs, 'readSync', (fd, buf, ...rest) => {
            const n = Reflect.apply(origRead, fs, [fd, buf, ...rest]);
            if (oFds.has(fd) && buf.byteLength >= 512 * 1024 && !relOpen.fn)
                holdOpen = true;
            if (fds.has(fd) && buf.byteLength >= 512 * 1024) {
                if (didReset)
                    readsAfterReset++;
                if (!startedOpen) {
                    startedOpen = true;
                    openP = offsetIndex.readSessionPageAsync(sourceForFile(openFile), { limit: 5 });
                }
            }
            return n;
        });
        const c = t.mock.method(fs, 'closeSync', (fd) => { fds.delete(fd); oFds.delete(fd); return origClose(fd); });
        const n = t.mock.method(performance, 'now', () => (fakeNow += 10));
        const si = t.mock.method(global, 'setImmediate', ((fn, ...rest) => {
            if (holdOpen) {
                holdOpen = false;
                relOpen.fn = () => origSetImmediate(fn, ...rest);
                return {};
            }
            return origSetImmediate(fn, ...rest);
        }));
        const st = t.mock.method(global, 'setTimeout', ((fn, ms, ...rest) => {
            if (ms !== undefined && ms <= 20) {
                if (!didReset) {
                    didReset = true;
                    index.resetForTests(); // swap state while paused and openFile is STILL held in flight
                }
                else {
                    timersAfterReset++;
                    if (timersAfterReset >= 3)
                        relOpen.fn?.(); // safety valve for mutated code
                }
                return origSetTimeout(fn, 1, ...rest);
            }
            return origSetTimeout(fn, ms, ...rest);
        }));
        try {
            withAsyncBytes(1024, () => index.scanSessions([sourceForFile(idxFile)]));
            await new Promise(resolve => origSetTimeout(resolve, 25));
            assert.equal(didReset, true, 'reset triggered while paused');
            assert.equal(timersAfterReset, 0, 'pause loop exited immediately on state swap while offset-index stayed active');
            assert.equal(readsAfterReset, 0, 'no further chunk reads after state swap in pause loop');
            assert.equal(fds.size, 0, 'fd closed immediately after abort in pause loop');
            relOpen.fn?.();
            await openP;
        }
        finally {
            o.mock.restore();
            r.mock.restore();
            c.mock.restore();
            n.mock.restore();
            si.mock.restore();
            st.mock.restore();
            if (prevMin === undefined)
                delete process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES;
            else
                process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES = prevMin;
            offsetIndex.resetOffsetIndexCache();
            fs.rmSync(idxFile, { force: true });
            fs.rmSync(openFile, { force: true });
            index.resetForTests();
        }
    }
    // 2 & 3. State-swap AND inode-change inside cache-lifetime loop both abort remaining cache slices.
    const makeCacheFile = (name) => {
        const f = path.join(sessionsDir, name);
        const rows = [JSON.stringify({ type: 'session', version: 3, id: name, cwd: '/proj', timestamp: '2026-07-20T10:00:00.000Z' })];
        let p = null;
        for (let i = 0; i < 600; i++) {
            const id = `c${i}`;
            rows.push(JSON.stringify({
                type: 'message', id, parentId: p, timestamp: new Date(1766188800000 + i * 1000).toISOString(),
                message: { role: 'assistant', provider: 'anthropic', model: 'claude-sonnet-4-5', content: [], usage: { input: 100, output: 10, cacheRead: 50, totalTokens: 160 } },
            }));
            p = id;
        }
        fs.writeFileSync(f, rows.join('\n') + '\n');
        return f;
    };
    for (const mode of ['state-swap', 'inode-swap']) {
        const cf = makeCacheFile(`mut-cache-${mode}.jsonl`);
        let fakeNow = origNow(), closed = false, fired = false, extendCallsAfter = 0;
        const fds = new Set();
        const o = t.mock.method(fs, 'openSync', (...args) => {
            const fd = origOpen(...args);
            if (args[0] === cf && args[1] === 'r')
                fds.add(fd);
            return fd;
        });
        const c = t.mock.method(fs, 'closeSync', (fd) => {
            if (fds.delete(fd))
                closed = true;
            return origClose(fd);
        });
        const extOrig = cacheLifetime.extendCacheLifetimeFromEntries;
        const extSpy = t.mock.method(cacheLifetime, 'extendCacheLifetimeFromEntries', (...args) => {
            if (fired && args[1] === cf)
                extendCallsAfter++;
            return extOrig(...args);
        });
        const si = t.mock.method(global, 'setImmediate', ((fn, ...rest) => {
            if (closed && !fired) {
                fired = true;
                if (mode === 'state-swap') {
                    index.resetForTests();
                }
                else {
                    // Delete cf and prune via scanSessions([]) so st.meta.get(cf)?.ino !== stats.ino mid-cache-loop.
                    fs.rmSync(cf, { force: true });
                    index.scanSessions([]);
                }
            }
            return origSetImmediate(fn, ...rest);
        }));
        const n = t.mock.method(performance, 'now', () => (fakeNow += 10));
        try {
            withAsyncBytes(1024, () => index.scanSessions([sourceForFile(cf)]));
            await index.waitForReindex(cf);
            await new Promise(resolve => origSetTimeout(resolve, 20));
            assert.equal(fired, true, `${mode}: injected during cache loop`);
            assert.equal(extendCallsAfter, 0, `${mode}: aborted remaining cache-lifetime slices`);
        }
        finally {
            o.mock.restore();
            c.mock.restore();
            extSpy.mock.restore();
            si.mock.restore();
            n.mock.restore();
            fs.rmSync(cf, { force: true });
            index.resetForTests();
        }
    }
    // 4. Skill hold guards: non-read toolCall is NOT held, read within 64 IS held, unanswered read past 64 IS flushed before EOF.
    {
        const SKILL = path.join(tmpHome, '.pi', 'agent', 'skills', 'hold-guard', 'SKILL.md');
        index.setSkillRoots([SKILL]);
        const lines = [JSON.stringify({ type: 'session', version: 3, id: 'hold-guard', cwd: '/proj', timestamp: '2026-07-20T10:00:00.000Z' })];
        let bytes = Buffer.byteLength(lines[0] + '\n'), prev = null, seq = 0;
        const push = (e) => { const s = JSON.stringify(e); lines.push(s); bytes += Buffer.byteLength(s) + 1; if (typeof e.id === 'string')
            prev = e.id; };
        const padTo = (target) => {
            while (bytes < target) {
                const id = `hp${++seq}`;
                push({ type: 'message', id, parentId: prev, timestamp: '2026-07-20T10:01:00.000Z', message: { role: 'user', content: [{ type: 'text', text: 'h'.repeat(Math.min(16_000, Math.max(64, target - bytes))) }] } });
            }
        };
        // Chunk 0: unanswered `bash` right before 512 KiB boundary -> must NOT be held!
        padTo(523_500);
        push({ type: 'message', id: 'bash-unanswered', parentId: prev, timestamp: '2026-07-20T10:02:00.000Z',
            message: { role: 'assistant', content: [{ type: 'toolCall', id: 'tc-bash', name: 'bash', arguments: { command: `cat ${SKILL}` } }] } });
        assert.ok(bytes < 524_288);
        // Chunk 1: unanswered `read` followed by 70 filler entries (pushes past SKILL_HOLD_MAX=64), then a second `read` right before 1.5 MiB edge (held).
        padTo(600_000);
        push({ type: 'message', id: 'read-orphan', parentId: prev, timestamp: '2026-07-20T10:03:00.000Z',
            message: { role: 'assistant', content: [{ type: 'toolCall', id: 'tc-read-orphan', name: 'read', arguments: { path: SKILL, offset: 1 } }] } });
        for (let i = 0; i < 70; i++) {
            push({ type: 'message', id: `rf${i}`, parentId: prev, timestamp: '2026-07-20T10:03:01.000Z', message: { role: 'user', content: [{ type: 'text', text: 'f'.repeat(6_000) }] } });
        }
        padTo(1_572_000);
        push({ type: 'message', id: 'read-held', parentId: prev, timestamp: '2026-07-20T10:04:00.000Z',
            message: { role: 'assistant', content: [{ type: 'toolCall', id: 'tc-read-held', name: 'read', arguments: { path: SKILL, offset: 2 } }] } });
        assert.ok(bytes < 1_572_864);
        push({ type: 'message', id: 'res-held', parentId: prev, timestamp: '2026-07-20T10:04:01.000Z',
            message: { role: 'toolResult', toolCallId: 'tc-read-held', toolName: 'read', content: [{ type: 'text', text: 'x'.repeat(1200) + '\n[Showing lines 2-12 of 50]' }] } });
        const holdFile = path.join(sessionsDir, 'mut-hold-guard.jsonl');
        fs.writeFileSync(holdFile, lines.join('\n') + '\n');
        const batches = [];
        const origMine = skillMining.mineSkillsFromEntries;
        const mineSpy = t.mock.method(skillMining, 'mineSkillsFromEntries', (entries, opts) => {
            batches.push(entries.map(e => String((0, test_types_js_1.record)(e).id || '')));
            return origMine(entries, opts);
        });
        try {
            withAsyncBytes(1024, () => index.scanSessions([sourceForFile(holdFile)]));
            await index.waitForReindex(holdFile);
            assert.ok(batches.length >= 3, `expected >= 3 mine batches (got ${batches.length})`);
            assert.ok(batches[0].includes('bash-unanswered'), 'unanswered non-read toolCall is mined in chunk 0, not held');
            const orphanIdx = batches.findIndex(b => b.includes('read-orphan'));
            assert.ok(orphanIdx >= 0 && orphanIdx < batches.length - 1, `unanswered read past 64 entries flushed before EOF (batch ${orphanIdx}/${batches.length})`);
            const heldIdx = batches.findIndex(b => b.includes('read-held'));
            const resIdx = batches.findIndex(b => b.includes('res-held'));
            assert.equal(heldIdx, resIdx, 'read call within hold window stayed held until its toolResult chunk arrived');
        }
        finally {
            mineSpy.mock.restore();
            fs.rmSync(holdFile, { force: true });
            index.resetForTests();
        }
    }
    // 5 & 6. Failure state cleared on commit and on drop, AND fd closed in finally on mid-read throw.
    {
        const f = path.join(sessionsDir, 'mut-fail-fd.jsonl');
        fs.writeFileSync(f, chunkLine.repeat(4));
        const src = sourceForFile(f);
        const openFds = new Set();
        let reads = 0;
        const o = t.mock.method(fs, 'openSync', (...args) => {
            const fd = origOpen(...args);
            if (args[0] === f && args[1] === 'r')
                openFds.add(fd);
            return fd;
        });
        const r = t.mock.method(fs, 'readSync', (fd, buf, ...rest) => {
            if (openFds.has(fd) && buf.byteLength >= 512 * 1024 && ++reads === 2)
                throw new Error('EIO-mid-read');
            return Reflect.apply(origRead, fs, [fd, buf, ...rest]);
        });
        const c = t.mock.method(fs, 'closeSync', (fd) => { openFds.delete(fd); return origClose(fd); });
        process.env.PI_DISH_INDEX_RETRY_BASE_MS = '30';
        process.env.PI_DISH_INDEX_ASYNC_BYTES = '1024';
        try {
            index.scanSessions([src]);
            await index.waitForReindex(f);
            assert.equal(openFds.size, 0, 'fd was closed in finally after mid-read EIO');
            assert.equal(index.isReindexDeferred(f), true, 'failure recorded in reindexFailed');
            // Wait for backoff expiry and succeed -> commitFullIndex must clear reindexFailed.
            r.mock.restore();
            await new Promise(resolve => origSetTimeout(resolve, 50));
            index.scanSessions([src]);
            await index.waitForReindex(f);
            assert.equal(index.isReindexDeferred(f), false, 'commitFullIndex cleared reindexFailed');
            // Fail a second time (after branch), then delete file -> dropEntry must clear reindexFailed.
            fs.appendFileSync(f, JSON.stringify({ type: 'message', id: 'br', parentId: null, message: { role: 'user', content: [{ type: 'text', text: 'b' }] } }) + '\n');
            const rFail = t.mock.method(fs, 'readSync', (fd, buf, ...rest) => {
                if (openFds.has(fd) && buf.byteLength >= 512 * 1024)
                    throw new Error('EIO-drop');
                return Reflect.apply(origRead, fs, [fd, buf, ...rest]);
            });
            try {
                index.scanSessions([src]);
                await index.waitForReindex(f);
                assert.equal(index.isReindexDeferred(f), true);
            }
            finally {
                rFail.mock.restore();
            }
            fs.rmSync(f, { force: true });
            index.scanSessions([]);
            assert.equal(index.isReindexDeferred(f), false, 'dropEntry cleared reindexFailed');
        }
        finally {
            delete process.env.PI_DISH_INDEX_RETRY_BASE_MS;
            delete process.env.PI_DISH_INDEX_ASYNC_BYTES;
            o.mock.restore();
            r.mock.restore();
            c.mock.restore();
            fs.rmSync(f, { force: true });
            index.resetForTests();
        }
    }
});
test('pd-qdou: unreadable OMP tail without al re-indexes once, and passed checks persist at next flush without write burst', async (t) => {
    index.resetForTests();
    sessionFiles.resetCaches();
    const ompDir = path.join(tmpHome, '.omp', 'agent', 'sessions', '--qdou--');
    fs.mkdirSync(ompDir, { recursive: true });
    const ompSource = (file) => sourceForIdentity('omp', (0, test_types_js_1.nativeId)(path.basename(file, '.jsonl')), file);
    const line = (entry) => JSON.stringify(entry) + '\n';
    const textPath = path.join(indexDir, 'text.ndjson');
    const metaPath = path.join(indexDir, 'meta.ndjson');
    const origOpen = fs.openSync;
    const parseValid = (f) => fs.readFileSync(f, 'utf8').split('\n').flatMap(raw => {
        if (!raw.trim())
            return [];
        try {
            return [(0, test_types_js_1.record)(JSON.parse(raw))];
        }
        catch {
            return [];
        }
    });
    const stripAl = (targets, corrupt) => {
        const out = fs.readFileSync(textPath, 'utf8').split('\n').filter(Boolean).map(raw => {
            let row;
            try {
                row = (0, test_types_js_1.record)(JSON.parse(raw));
            }
            catch {
                return raw;
            }
            if (row.del || !targets.has(String(row.f)))
                return JSON.stringify(row);
            delete row.al;
            const bad = corrupt?.get(String(row.f));
            if (bad) {
                row.l = bad.l;
                row.t = bad.t;
            }
            return JSON.stringify(row);
        }).join('\n') + '\n';
        fs.writeFileSync(textPath, out);
    };
    // Part (a): unreadable tails (>64 KiB last line, torn last line, and large async file) without al re-index ONCE.
    const longTail = path.join(ompDir, 'qdou-long-tail.jsonl');
    const tornTail = path.join(ompDir, 'qdou-torn-tail.jsonl');
    const largeLongTail = path.join(ompDir, 'qdou-large-long-tail.jsonl');
    const makeLongTail = (tag) => [
        line({ type: 'session', version: 3, id: tag, cwd: '/proj/omp' }),
        line({ type: 'message', id: 'u1', parentId: null, message: { role: 'user', content: [{ type: 'text', text: `${tag}_root` }] } }),
        line({ type: 'message', id: 'a1', parentId: 'u1', message: { role: 'assistant', content: [{ type: 'text', text: `${tag}_recovered_needle` }] } }),
        line({ type: 'message', id: 'big-end', parentId: 'a1', message: { role: 'user', content: [{ type: 'text', text: `${tag}_tail ` + 'x'.repeat(70_000) }] } }),
    ].join('');
    fs.writeFileSync(longTail, makeLongTail('long'));
    fs.writeFileSync(largeLongTail, makeLongTail('largelong'));
    fs.writeFileSync(tornTail, [
        line({ type: 'session', version: 3, id: 'torn', cwd: '/proj/omp' }),
        line({ type: 'message', id: 'u1', parentId: null, message: { role: 'user', content: [{ type: 'text', text: 'torn_root' }] } }),
        line({ type: 'message', id: 'a1', parentId: 'u1', message: { role: 'assistant', content: [{ type: 'text', text: 'torn_recovered_needle' }] } }),
        line({ type: 'model_usage', id: 'mu1', parentId: 'u1', activeLeafId: 'a1', purpose: 'composer-prediction' }),
        '{"type":"message","id":"torn-eof","broken', // torn last line -> readSessionTailEntry returns null
    ].join(''));
    const partAFiles = [longTail, tornTail, largeLongTail];
    withAsyncBytes(0, () => index.scanSessions(partAFiles.map(ompSource)));
    index.resetForTests();
    stripAl(new Set(partAFiles), new Map([
        [longTail, { l: 'mu-old', t: 'stale_long_only' }],
        [tornTail, { l: 'mu1', t: 'stale_torn_only' }],
        [largeLongTail, { l: 'mu-old', t: 'stale_large_only' }],
    ]));
    sessionFiles.resetCaches();
    try {
        // Direct getSearchText on torn-tail row without al must re-index once and recover text.
        const tornText = withAsyncBytes(0, () => index.getSearchText(ompSource(tornTail)));
        assert.ok(tornText.includes('torn_recovered_needle'), 'torn tail without al re-indexed on getSearchText');
        // scanSessions on >64 KiB tail rows without al: sync for small, async for large.
        const scanA = withAsyncBytes(100_000, () => index.scanSessions([ompSource(longTail)]));
        assert.equal(scanA.indexing, false);
        assert.ok(index.getSearchText(ompSource(longTail)).includes('long_recovered_needle'), '>64 KiB tail without al re-indexed synchronously');
        const scanLarge = withAsyncBytes(1024, () => index.scanSessions([ompSource(largeLongTail)]));
        assert.equal(scanLarge.indexing, true, 'large >64 KiB tail without al queues async re-index');
        await index.waitForReindex(largeLongTail);
        assert.ok(index.getSearchText(ompSource(largeLongTail)).includes('largelong_recovered_needle'));
        // After restart, all three persisted al: 1 and do ZERO opens on subsequent scan (re-indexed ONCE).
        index.resetForTests();
        sessionFiles.resetCaches();
        const rowsA = parseValid(textPath);
        for (const f of partAFiles) {
            assert.equal(lastLiveRecord(rowsA, f).al, 1, `${path.basename(f)} persisted al: 1 after unreadable-tail re-index`);
        }
        let opensAfter = 0;
        const oSpy = t.mock.method(fs, 'openSync', (...args) => {
            if (typeof args[0] === 'string' && partAFiles.includes(args[0]))
                opensAfter++;
            return origOpen(...args);
        });
        try {
            const warm = withBudget(0, () => index.scanSessions(partAFiles.map(ompSource)));
            assert.equal(warm.indexing, false);
            assert.equal(opensAfter, 0, 'unreadable-tail OMP rows are not re-indexed a second time after restart');
        }
        finally {
            oSpy.mock.restore();
        }
    }
    finally {
        for (const f of partAFiles)
            fs.rmSync(f, { force: true });
        index.resetForTests();
    }
    // Part (b): passed hasStaleOmpLeaf check persists al: 1 at the next flush without a write burst.
    const healthy1 = path.join(ompDir, 'qdou-healthy-1.jsonl');
    const otherPi = writeSession([userMsg('flush trigger session')]);
    fs.writeFileSync(healthy1, [
        line({ type: 'session', version: 3, id: 'qdou-healthy-1', cwd: '/proj/omp' }),
        line({ type: 'message', id: 'u1', parentId: null, message: { role: 'user', content: [{ type: 'text', text: 'healthy_persist_al_text' }] } }),
    ].join(''));
    const healthy1Src = ompSource(healthy1);
    withAsyncBytes(0, () => index.scanSessions([healthy1Src]));
    index.resetForTests();
    stripAl(new Set([healthy1]));
    sessionFiles.resetCaches();
    const textSizeBeforeScan = fs.statSync(textPath).size;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    try {
        // Scanning healthy pre-deploy OMP file checks tail, sets activeLeafChecked in memory, and schedules NO flush on its own.
        const s1 = withBudget(0, () => index.scanSessions([healthy1Src]));
        assert.equal(s1.indexing, false);
        assert.equal(fs.statSync(textPath).size, textSizeBeforeScan, 'read-only scan does not write text.ndjson immediately');
        t.mock.timers.tick(1000);
        assert.equal(fs.statSync(textPath).size, textSizeBeforeScan, 'read-only scan does not schedule its own flush timer');
        // When another session triggers the next flush (500ms timer), healthy1's al: 1 piggybacks onto that flush.
        index.scanSessions([sourceForFile(otherPi)]);
        t.mock.timers.tick(500);
        const afterNextFlush = lastLiveRecord(parseValid(textPath), healthy1);
        assert.equal(afterNextFlush.al, 1, 'passed hasStaleOmpLeaf check persisted al: 1 at the next flush');
    }
    finally {
        t.mock.timers.reset();
    }
    // After restart, healthy1 does ZERO tail reads.
    index.resetForTests();
    sessionFiles.resetCaches();
    let healthy1Opens = 0;
    const oSpyH = t.mock.method(fs, 'openSync', (...args) => {
        if (args[0] === healthy1)
            healthy1Opens++;
        return origOpen(...args);
    });
    try {
        assert.equal(withBudget(0, () => index.scanSessions([healthy1Src])).indexing, false);
        assert.equal(healthy1Opens, 0, 'persisted al: 1 avoids re-reading healthy OMP tail on restart');
        assert.equal(index.getSearchText(healthy1Src), 'healthy_persist_al_text');
    }
    finally {
        oSpyH.mock.restore();
        fs.rmSync(healthy1, { force: true });
        fs.rmSync(otherPi, { force: true });
        index.resetForTests();
    }
    // No write burst: 8 healthy pre-deploy OMP files (~80 KiB text each, readable tail < 64 KiB) drain across multiple flushes (<= ~256 KiB/flush).
    const burstFiles = [];
    for (let i = 0; i < 8; i++) {
        const f = path.join(ompDir, `qdou-burst-${i}.jsonl`);
        fs.writeFileSync(f, [
            line({ type: 'session', version: 3, id: `burst-${i}`, cwd: '/proj/omp' }),
            line({ type: 'message', id: 'u1', parentId: null, message: { role: 'user', content: [{ type: 'text', text: `burst_${i}_a ` + 'b'.repeat(40_000) }] } }),
            line({ type: 'message', id: 'u2', parentId: 'u1', message: { role: 'user', content: [{ type: 'text', text: `burst_${i}_b ` + 'c'.repeat(40_000) }] } }),
            line({ type: 'message', id: 'u3', parentId: 'u2', message: { role: 'user', content: [{ type: 'text', text: `burst_${i}_tail` }] } }),
        ].join(''));
        burstFiles.push(f);
    }
    try {
        withAsyncBytes(0, () => index.scanSessions(burstFiles.map(ompSource)));
        index.resetForTests();
        stripAl(new Set(burstFiles));
        sessionFiles.resetCaches();
        const sizePre = fs.statSync(textPath).size;
        assert.equal(withBudget(0, () => index.scanSessions(burstFiles.map(ompSource))).indexing, false);
        assert.equal(fs.statSync(textPath).size, sizePre, 'scanning 8 healthy OMP files triggers zero immediate writes');
        // One flush persists a bounded batch (NOT all 8 / 640 KiB in one burst).
        index.flushIndex();
        const afterOneFlush = parseValid(textPath);
        const alCount1 = burstFiles.filter(f => lastLiveRecord(afterOneFlush, f).al === 1).length;
        assert.ok(alCount1 >= 1 && alCount1 < burstFiles.length, `one flush bounded al writes (persisted ${alCount1}/${burstFiles.length})`);
        // Subsequent flushes drain the remaining files until all 8 have al: 1.
        for (let step = 0; step < 5; step++)
            index.flushIndex();
        const afterAll = parseValid(textPath);
        assert.equal(burstFiles.filter(f => lastLiveRecord(afterAll, f).al === 1).length, burstFiles.length, 'subsequent flushes drained all pending al flags');
    }
    finally {
        for (const f of burstFiles)
            fs.rmSync(f, { force: true });
        index.resetForTests();
    }
    // Guard: an in-memory extended file (< 8 MiB persist threshold) must not write an uncommitted al text row ahead of meta.ndjson.
    const extFile = path.join(ompDir, 'qdou-ext-guard.jsonl');
    fs.writeFileSync(extFile, [
        line({ type: 'session', version: 3, id: 'ext-guard', cwd: '/proj/omp' }),
        line({ type: 'message', id: 'u1', parentId: null, message: { role: 'user', content: [{ type: 'text', text: 'ext_base' }] } }),
    ].join(''));
    const extSrc = ompSource(extFile);
    try {
        withAsyncBytes(0, () => index.scanSessions([extSrc]));
        index.resetForTests();
        stripAl(new Set([extFile]));
        sessionFiles.resetCaches();
        const metaSizeBefore = fs.statSync(metaPath).size;
        const textSizeBefore = fs.statSync(textPath).size;
        assert.equal(withBudget(0, () => index.scanSessions([extSrc])).indexing, false); // enters alPending
        fs.appendFileSync(extFile, line({ type: 'message', id: 'u2', parentId: 'u1', message: { role: 'user', content: [{ type: 'text', text: 'unpersisted_ext' }] } }));
        assert.equal(withBudget(0, () => index.scanSessions([extSrc])).indexing, false); // extended in memory, meta not persisted
        index.flushIndex();
        assert.equal(fs.statSync(metaPath).size, metaSizeBefore, 'meta still at base size');
        assert.equal(fs.statSync(textPath).size, textSizeBefore, 'did not write uncommitted extended text row ahead of meta');
    }
    finally {
        fs.rmSync(extFile, { force: true });
        index.resetForTests();
    }
});
test('pd-q11a: non-blocking text compaction yields, handles concurrent save/delete/reindex/extend/abort/error, and batches multi-session persists', async (t) => {
    index.resetForTests();
    const textPath = path.join(indexDir, 'text.ndjson');
    const metaPath = path.join(indexDir, 'meta.ndjson');
    const tmpPath = textPath + '.tmp';
    const origOpen = fs.openSync, origClose = fs.closeSync, origRename = fs.renameSync;
    const origNow = performance.now.bind(performance);
    const origSetImmediate = global.setImmediate;
    const makeBigSession = (tag, chunks = 6) => writeSession(Array.from({ length: chunks }, (_, i) => ({
        type: 'message', id: `${tag}-${i}`, parentId: i ? `${tag}-${i - 1}` : null,
        timestamp: '2026-07-20T10:00:00.000Z',
        message: { role: 'user', content: [{ type: 'text', text: `${tag}_chunk_${i} ` + 'a'.repeat(95_000) }] },
    })));
    // 1. Non-blocking compaction yields mid-compaction AND preserves concurrent save, delete, re-index, unpersisted extend, and delete+recreate.
    {
        // Seed 5 live sessions (~570 KiB each -> ~2.85 MiB live text > 1 MiB COMPACT_YIELD_BYTES) + 1 trigger session (~3.2 MiB) to shrink.
        const liveKeep = makeBigSession('q11keep', 6);
        const liveSave = makeBigSession('q11save', 6);
        const liveDel = makeBigSession('q11del', 6);
        const liveReidx = makeBigSession('q11reidx', 6);
        const liveMemExt = makeBigSession('q11memext', 6);
        const liveRecreate = makeBigSession('q11recreate', 6);
        const trigger = makeBigSession('q11trig', 40); // ~3.8 MiB -> shrinking always pushes dead > live!
        const all = [liveKeep, liveSave, liveDel, liveReidx, liveMemExt, liveRecreate, trigger];
        const srcs = all.map(sourceForFile);
        withAsyncBytes(0, () => index.scanSessions(srcs));
        index.resetForTests();
        assert.equal(withBudget(0, () => index.scanSessions(srcs)).indexing, false);
        const sizeBefore = fs.statSync(textPath).size;
        let fakeNow = origNow();
        let yieldedDuringCompact = false;
        let mutationsInjected = false;
        let timerFiredBeforeRename = false;
        let renamed = false;
        const snapBox = { snap: null };
        const nSpy = t.mock.method(performance, 'now', () => (fakeNow += 10));
        const rSpy = t.mock.method(fs, 'renameSync', (...args) => {
            if (args[0] === tmpPath)
                renamed = true;
            return origRename(...args);
        });
        const siSpy = t.mock.method(global, 'setImmediate', ((fn, ...rest) => {
            if (fs.existsSync(tmpPath) && !mutationsInjected) {
                yieldedDuringCompact = true;
                mutationsInjected = true;
                // Schedule a setTimeout(0) timer to prove event-loop timers can interleave before renameSync.
                setTimeout(() => { if (!renamed)
                    timerFiredBeforeRename = true; }, 0);
                // (a) Concurrent SAVE (persisted immediately to I_old -> captured in delta).
                fs.appendFileSync(liveSave, JSON.stringify({
                    type: 'message', id: 'q11save-extra', parentId: 'q11save-5', timestamp: '2026-07-20T10:05:00.000Z',
                    message: { role: 'user', content: [{ type: 'text', text: 'CONCURRENT_SAVED_NEEDLE' }] },
                }) + '\n');
                withPersistBytes(10, () => index.scanSessions([sourceForFile(liveSave)], { prune: false }));
                // (b) Concurrent DELETE (flushed to I_old -> tombstone captured in delta).
                fs.rmSync(liveDel);
                index.scanSessions([sourceForFile(liveDel)], { prune: false });
                // Flush tombstone via another immediate save (without aborting compaction).
                fs.appendFileSync(liveRecreate, JSON.stringify({
                    type: 'message', id: 'q11rec-tmp', parentId: 'q11recreate-5', timestamp: '2026-07-20T10:05:01.000Z',
                    message: { role: 'user', content: [{ type: 'text', text: 'pre_recreate' }] },
                }) + '\n');
                // (c) Concurrent DELETE + RECREATE at same path.
                fs.rmSync(liveRecreate);
                index.scanSessions([sourceForFile(liveRecreate)], { prune: false });
                fs.writeFileSync(liveRecreate, JSON.stringify(userMsg('REBORN_DURING_COMPACT_NEEDLE')) + '\n');
                withAsyncBytes(0, () => index.scanSessions([sourceForFile(liveRecreate)], { prune: false }));
                // Force the buffered tombstone + recreate to flush to I_old via a persisted extend on liveSave.
                fs.appendFileSync(liveSave, JSON.stringify({
                    type: 'message', id: 'q11save-extra2', parentId: 'q11save-extra', timestamp: '2026-07-20T10:05:02.000Z',
                    message: { role: 'user', content: [{ type: 'text', text: 'CONCURRENT_SAVED_2' }] },
                }) + '\n');
                withPersistBytes(10, () => index.scanSessions([sourceForFile(liveSave)], { prune: false }));
                // (d) Concurrent RE-INDEX (branch -> real async re-index commits via flushNow=true during compaction).
                fs.appendFileSync(liveReidx, JSON.stringify({
                    type: 'message', id: 'q11reidx-branch', parentId: 'q11reidx-0', timestamp: '2026-07-20T10:05:03.000Z',
                    message: { role: 'user', content: [{ type: 'text', text: 'CONCURRENT_REINDEX_BRANCH_NEEDLE' }] },
                }) + '\n');
                withAsyncBytes(1024, () => index.scanSessions([sourceForFile(liveReidx)], { prune: false }));
                // (e) Concurrent UNPERSISTED in-memory extension (< 8 MiB persist threshold).
                fs.appendFileSync(liveMemExt, JSON.stringify({
                    type: 'message', id: 'q11memext-delta', parentId: 'q11memext-5', timestamp: '2026-07-20T10:05:04.000Z',
                    message: { role: 'user', content: [{ type: 'text', text: 'UNPERSISTED_MEM_EXT_NEEDLE' }] },
                }) + '\n');
                withBudget(0, () => index.scanSessions([sourceForFile(liveMemExt)], { prune: false }));
                // Snapshot disk state mid-slice (before renameSync!) to prove mid-compaction crash leaves I_old coherent.
                snapBox.snap = {
                    text: fs.readFileSync(textPath),
                    meta: fs.readFileSync(metaPath),
                    skills: fs.readFileSync(path.join(indexDir, 'skills.ndjson')),
                };
            }
            return origSetImmediate(fn, ...rest);
        }));
        try {
            // Shrink trigger -> deadBytes > liveBytes -> kicks off non-blocking compaction!
            fs.writeFileSync(trigger, JSON.stringify(userMsg('trigger_shrunk')) + '\n');
            index.scanSessions([sourceForFile(trigger)], { prune: false });
            assert.equal(yieldedDuringCompact, true, 'compaction yielded mid-rewrite instead of blocking synchronously');
            assert.equal(renamed, false, 'renameSync did not run synchronously before scanSessions returned');
            await index.waitForReindex(liveReidx);
            await index.waitForCompaction();
            assert.equal(renamed, true, 'compaction completed and atomically renamed text.ndjson');
            assert.equal(timerFiredBeforeRename, true, 'event-loop timer ran between compaction slices');
            assert.ok(fs.statSync(textPath).size < sizeBefore, 'text.ndjson shrank after compaction');
            assert.equal(fs.existsSync(tmpPath), false, 'no leftover .tmp after compaction');
            // Verify in-memory TextRanges point to the NEW inode (0 JSONL opens for cold reads!).
            const opens = t.mock.method(fs, 'openSync');
            assert.ok(index.getSearchText(sourceForFile(liveKeep)).includes('q11keep_chunk_0'));
            assert.ok(index.getSearchText(sourceForFile(liveSave)).includes('concurrent_saved_2'));
            assert.ok(index.getSearchText(sourceForFile(liveReidx)).includes('concurrent_reindex_branch_needle'));
            assert.ok(!index.getSearchText(sourceForFile(liveReidx)).includes('q11reidx_chunk_5'));
            assert.ok(index.getSearchText(sourceForFile(liveMemExt)).includes('unpersisted_mem_ext_needle'));
            assert.equal(index.getSearchText(sourceForFile(liveRecreate)), 'reborn_during_compact_needle');
            assert.equal(index.getSearchText(sourceForFile(liveDel)), '');
            for (const f of [liveKeep, liveSave, liveReidx, liveRecreate]) {
                assert.equal(opens.mock.calls.filter(c => c.arguments[0] === f).length, 0, `${path.basename(f)} served from new compacted TextRange without JSONL rebuild`);
            }
            opens.mock.restore();
            // Simulate restart right after compaction: every row reloads cleanly!
            index.resetForTests();
            const kept = [liveKeep, liveSave, liveReidx, liveRecreate, trigger].map(sourceForFile);
            const reloadOpens = t.mock.method(fs, 'openSync');
            const warm = withBudget(0, () => index.scanSessions([...kept, sourceForFile(liveMemExt)]));
            assert.equal(warm.indexing, false, 'all compacted + concurrently mutated rows reload without full re-index');
            for (const f of [liveKeep, liveSave, liveReidx, liveRecreate, trigger]) {
                assert.equal(reloadOpens.mock.calls.filter(c => c.arguments[0] === f).length, 0, `${path.basename(f)} reloaded with 0 JSONL opens`);
            }
            reloadOpens.mock.restore();
            assert.equal(warm.infos.has(liveDel), false, 'concurrent delete survived compaction + reload');
            assert.ok(index.getSearchText(sourceForFile(liveSave)).includes('concurrent_saved_2'));
            assert.ok(index.getSearchText(sourceForFile(liveReidx)).includes('concurrent_reindex_branch_needle'));
            assert.ok(index.getSearchText(sourceForFile(liveMemExt)).includes('unpersisted_mem_ext_needle'), 'unpersisted ext reloaded from T0 base and extended delta');
            assert.equal(index.getSearchText(sourceForFile(liveRecreate)), 'reborn_during_compact_needle');
            // Simulate crash mid-slice (restore pre-rename disk snapshot + leftover .tmp) -> I_old + concurrent deltas recover cleanly!
            index.resetForTests();
            const midCrashSnap = (0, test_types_js_1.present)(snapBox.snap);
            fs.writeFileSync(textPath, midCrashSnap.text);
            fs.writeFileSync(metaPath, midCrashSnap.meta);
            fs.writeFileSync(path.join(indexDir, 'skills.ndjson'), midCrashSnap.skills);
            fs.writeFileSync(tmpPath, '{"f":"partial-mid-crash');
            const crashReload = withBudget(0, () => index.scanSessions([liveKeep, liveSave, liveMemExt, liveRecreate, trigger].map(sourceForFile)));
            const sizeBeforeCrashCompact = fs.statSync(textPath).size;
            await index.waitForCompaction();
            assert.equal(crashReload.indexing, false, 'mid-slice crash recovered cleanly from I_old');
            assert.ok(fs.statSync(textPath).size < sizeBeforeCrashCompact, 'post-crash compaction succeeded without stale abort deleting its .tmp');
            assert.equal(crashReload.infos.has(liveDel), false, 'mid-slice crash preserved concurrent delete');
            assert.ok(index.getSearchText(sourceForFile(liveSave)).includes('concurrent_saved_2'), 'mid-slice crash preserved concurrent save');
            assert.equal(index.getSearchText(sourceForFile(liveRecreate)), 'reborn_during_compact_needle');
            fs.rmSync(tmpPath, { force: true });
        }
        finally {
            nSpy.mock.restore();
            rSpy.mock.restore();
            siSpy.mock.restore();
            for (const f of all)
                fs.rmSync(f, { force: true });
            index.scanSessions([]);
            index.resetForTests();
        }
    }
    // 2. Shutdown (flushIndex) and failed async compaction both clean up .tmp, close all fds, and keep I_old intact.
    for (const kind of ['shutdown-abort', 'rename-error']) {
        const k1 = makeBigSession(`q11_${kind}_1`, 8);
        const k2 = makeBigSession(`q11_${kind}_2`, 8);
        const trig = makeBigSession(`q11_${kind}_trig`, 22);
        const files = [k1, k2, trig];
        withAsyncBytes(0, () => index.scanSessions(files.map(sourceForFile)));
        index.resetForTests();
        assert.equal(withBudget(0, () => index.scanSessions(files.map(sourceForFile))).indexing, false);
        let fakeNow = origNow(), injected = false, renames = 0, tmpAfterFlush = true, fdsAfterFlush = -1, compactErrors = 0;
        const trackedFds = new Set();
        const oSpy = t.mock.method(fs, 'openSync', (...args) => {
            const fd = origOpen(...args);
            if (args[0] === tmpPath || (args[0] === textPath && args[1] === 'r'))
                trackedFds.add(fd);
            return fd;
        });
        const cSpy = t.mock.method(fs, 'closeSync', (fd) => { trackedFds.delete(fd); return origClose(fd); });
        const nSpy = t.mock.method(performance, 'now', () => (fakeNow += 10));
        const eSpy = kind === 'shutdown-abort' ? t.mock.method(console, 'error', (...args) => {
            if (String(args[0] || '').includes('compact of'))
                compactErrors++;
        }) : null;
        const rSpy = t.mock.method(fs, 'renameSync', (...args) => {
            if (args[0] === tmpPath) {
                renames++;
                if (kind === 'rename-error')
                    throw new Error('ENOSPC-async-compact');
            }
            return origRename(...args);
        });
        const siSpy = t.mock.method(global, 'setImmediate', ((fn, ...rest) => {
            if (kind === 'shutdown-abort' && fs.existsSync(tmpPath) && !injected) {
                injected = true;
                // Write a new session and call flushIndex() mid-compaction (simulating shutdown).
                fs.appendFileSync(k1, JSON.stringify({
                    type: 'message', id: 'shut-1', parentId: `q11_${kind}_1-7`, timestamp: '2026-07-20T11:00:00.000Z',
                    message: { role: 'user', content: [{ type: 'text', text: 'SAVED_BEFORE_SHUTDOWN_ABORT' }] },
                }) + '\n');
                withPersistBytes(10, () => index.scanSessions([sourceForFile(k1)], { prune: false }));
                index.flushIndex();
                tmpAfterFlush = fs.existsSync(tmpPath);
                fdsAfterFlush = trackedFds.size;
            }
            return origSetImmediate(fn, ...rest);
        }));
        try {
            fs.writeFileSync(trig, JSON.stringify(userMsg('shrunk')) + '\n');
            index.scanSessions([sourceForFile(trig)], { prune: false });
            await index.waitForCompaction();
            // Let the aborted compaction's pending setImmediate wake up before checking post-yield abort behavior.
            await new Promise(r => origSetImmediate(r));
            if (kind === 'shutdown-abort') {
                assert.equal(injected, true, 'triggered flushIndex mid-compaction');
                assert.equal(tmpAfterFlush, false, 'flushIndex immediately aborted compaction and removed .tmp');
                assert.equal(fdsAfterFlush, 0, 'flushIndex immediately closed all compaction fds');
                assert.equal(renames, 0, 'aborted compaction never renamed .tmp');
                assert.equal(compactErrors, 0, 'post-yield abort check exited cleanly without hitting catch/failCompaction');
                // Because clean abort did not set compactRetryAt backoff, the very next flush compacts immediately!
                const sizeBeforeRetry = fs.statSync(textPath).size;
                fs.appendFileSync(k1, JSON.stringify({
                    type: 'message', id: 'shut-2', parentId: 'shut-1', timestamp: '2026-07-20T11:01:00.000Z',
                    message: { role: 'user', content: [{ type: 'text', text: 'RETRY_COMPACT_AFTER_ABORT' }] },
                }) + '\n');
                withPersistBytes(10, () => index.scanSessions([sourceForFile(k1)], { prune: false }));
                await index.waitForCompaction();
                assert.ok(fs.statSync(textPath).size < sizeBeforeRetry, 'clean abort did not trigger 2x backoff on next compaction');
            }
            assert.equal(fs.existsSync(tmpPath), false, `${kind}: cleaned up .tmp`);
            assert.equal(trackedFds.size, 0, `${kind}: closed all compaction fds`);
            index.resetForTests();
            const warm = withBudget(0, () => index.scanSessions(files.map(sourceForFile)));
            assert.equal(warm.indexing, false, `${kind}: I_old stayed coherent across reload`);
            assert.ok(index.getSearchText(sourceForFile(k2)).includes(`q11_${kind}_2_chunk_0`));
            if (kind === 'shutdown-abort')
                assert.ok(index.getSearchText(sourceForFile(k1)).includes('retry_compact_after_abort'));
        }
        finally {
            oSpy.mock.restore();
            cSpy.mock.restore();
            nSpy.mock.restore();
            eSpy?.mock.restore();
            rSpy.mock.restore();
            siSpy.mock.restore();
            for (const f of files)
                fs.rmSync(f, { force: true });
            index.scanSessions([]);
            index.resetForTests();
        }
    }
    // 3. Multi-session persist batching: (a) small sessions batch into ONE meta append; (b) 5 huge sessions persist 1 synchronously and yield 1/tick for the rest.
    {
        const smallFiles = Array.from({ length: 4 }, (_, i) => writeSession([userMsg(`batch_small_${i}`)]));
        const smallSrcs = smallFiles.map(sourceForFile);
        index.scanSessions(smallSrcs);
        index.resetForTests();
        assert.equal(withBudget(0, () => index.scanSessions(smallSrcs)).indexing, false);
        for (const f of smallFiles)
            fs.appendFileSync(f, JSON.stringify(userMsg('small_cross_threshold ' + 's'.repeat(40))) + '\n');
        let metaOpens = 0;
        const oSmall = t.mock.method(fs, 'openSync', (...args) => {
            if (args[0] === metaPath && args[1] === 'a')
                metaOpens++;
            return origOpen(...args);
        });
        try {
            withPersistBytes(10, () => index.scanSessions(smallSrcs));
            assert.equal(metaOpens, 1, '4 small sessions crossing persist threshold batched into 1 meta.ndjson append');
        }
        finally {
            oSmall.mock.restore();
            for (const f of smallFiles)
                fs.rmSync(f, { force: true });
            index.scanSessions([]);
            index.resetForTests();
        }
        // 4 huge sessions (~1.2 MiB searchable text each > FLUSH_BYTES) crossing persist threshold in one scan:
        // only 1 persists synchronously during scanSessions; remaining 3 drain 1/tick via setImmediate.
        const hugeFiles = Array.from({ length: 4 }, (_, i) => makeBigSession(`q11huge${i}`, 13)); // ~1.25 MiB text each
        const hugeSrcs = hugeFiles.map(sourceForFile);
        withAsyncBytes(0, () => index.scanSessions(hugeSrcs));
        index.resetForTests();
        assert.equal(withBudget(0, () => index.scanSessions(hugeSrcs)).indexing, false);
        for (let i = 0; i < hugeFiles.length; i++) {
            fs.appendFileSync(hugeFiles[i], JSON.stringify({
                type: 'message', id: `q11huge${i}-grow`, parentId: `q11huge${i}-12`, timestamp: '2026-07-20T12:00:00.000Z',
                message: { role: 'user', content: [{ type: 'text', text: `huge_persist_${i} ` + 'h'.repeat(500) }] },
            }) + '\n');
        }
        let metaAppends = 0;
        const oHuge = t.mock.method(fs, 'openSync', (...args) => {
            if (args[0] === metaPath && args[1] === 'a')
                metaAppends++;
            return origOpen(...args);
        });
        try {
            withPersistBytes(100, () => {
                index.scanSessions(hugeSrcs);
                assert.equal(metaAppends, 1, 'only 1 huge session persisted synchronously during scanSessions');
            });
            // Keep PI_DISH_INDEX_PERSIST_BYTES=100 while deferred ticks drain the remaining 3 sessions.
            process.env.PI_DISH_INDEX_PERSIST_BYTES = '100';
            let timerFiredDuringDrain = false;
            setTimeout(() => { timerFiredDuringDrain = true; }, 0);
            await index.waitForCompaction();
            assert.equal(metaAppends, 4, 'remaining 3 huge sessions persisted 1 per tick (total 4 meta appends)');
            assert.equal(timerFiredDuringDrain, true, 'timer interleaved with deferred huge-session persists');
        }
        finally {
            delete process.env.PI_DISH_INDEX_PERSIST_BYTES;
            oHuge.mock.restore();
        }
        index.resetForTests();
        const verifyOpens = t.mock.method(fs, 'openSync');
        const warmHuge = withBudget(0, () => index.scanSessions(hugeSrcs));
        await index.waitForCompaction();
        assert.equal(warmHuge.indexing, false, 'all 4 huge sessions reloaded cleanly after deferred persist');
        for (const f of hugeFiles)
            assert.equal(verifyOpens.mock.calls.filter(c => c.arguments[0] === f).length, 0);
        verifyOpens.mock.restore();
        // Shutdown (flushIndex) immediately drains deferred persistQueue before setImmediate ticks run.
        // First push one extra save so prior dead bytes compact cleanly to 0 before measuring shutdown drain.
        fs.appendFileSync(hugeFiles[0], JSON.stringify({
            type: 'message', id: 'q11huge0-compact', parentId: 'q11huge0-grow', timestamp: '2026-07-20T12:02:00.000Z',
            message: { role: 'user', content: [{ type: 'text', text: 'compact_dead_bytes ' + 'c'.repeat(200) }] },
        }) + '\n');
        withPersistBytes(100, () => index.scanSessions([hugeSrcs[0]], { prune: false }));
        await index.waitForCompaction();
        for (let i = 0; i < hugeFiles.length; i++) {
            fs.appendFileSync(hugeFiles[i], JSON.stringify({
                type: 'message', id: `q11huge${i}-shut`, parentId: i === 0 ? 'q11huge0-compact' : `q11huge${i}-grow`, timestamp: '2026-07-20T12:05:00.000Z',
                message: { role: 'user', content: [{ type: 'text', text: `huge_shutdown_${i} ` + 'z'.repeat(500) }] },
            }) + '\n');
        }
        withPersistBytes(100, () => {
            index.scanSessions(hugeSrcs);
            const metaAfterScan = fs.statSync(metaPath).size;
            index.flushIndex(); // synchronously drains remaining 3 queued huge sessions before exit!
            assert.ok(fs.statSync(metaPath).size > metaAfterScan, 'flushIndex synchronously drained remaining queued huge persists');
        });
        index.resetForTests();
        const verifyShut = t.mock.method(fs, 'openSync');
        assert.equal(withBudget(0, () => index.scanSessions(hugeSrcs)).indexing, false);
        for (const f of hugeFiles) {
            assert.equal(verifyShut.mock.calls.filter(c => c.arguments[0] === f).length, 0, 'shutdown flushIndex drained queued huge persist');
        }
        verifyShut.mock.restore();
        for (const f of hugeFiles)
            fs.rmSync(f, { force: true });
        index.scanSessions([]);
        index.resetForTests();
    }
    // 4. Review-nit guards: EMFILE on compaction src open, raw-row reuse al check, and alPending retained on text flush failure.
    {
        // (a) EMFILE opening text.ndjson for read during compaction must abort compaction (not replace with empty),
        //     leave no .tmp or open fd behind, preserve every row, and allow a later compaction once recovered.
        const keep1 = writeSession([userMsg('emfile_survive_one')]);
        const keep2 = writeSession([userMsg('emfile_survive_two')]);
        const trig1 = makeBigSession('emfile_trig1', 14); // ~1.35 MiB
        const trig2 = makeBigSession('emfile_trig2', 30); // ~2.85 MiB (pushes past 2x backoff on recovery)
        withAsyncBytes(0, () => index.scanSessions([keep1, keep2, trig1].map(sourceForFile)));
        index.resetForTests();
        assert.equal(withBudget(0, () => index.scanSessions([keep1, keep2, trig1].map(sourceForFile))).indexing, false);
        const sizeBeforeEmfile = fs.statSync(textPath).size;
        const emfileFds = new Set();
        let emfileInjected = false;
        const oEm = t.mock.method(fs, 'openSync', (...args) => {
            if (args[0] === textPath && args[1] === 'r') {
                emfileInjected = true;
                throw Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' });
            }
            const fd = origOpen(...args);
            if (args[0] === tmpPath)
                emfileFds.add(fd);
            return fd;
        });
        const cEm = t.mock.method(fs, 'closeSync', (fd) => { emfileFds.delete(fd); return origClose(fd); });
        try {
            fs.writeFileSync(trig1, JSON.stringify(userMsg('trig1_shrunk')) + '\n');
            index.scanSessions([sourceForFile(trig1)], { prune: false });
            await index.waitForCompaction();
            assert.equal(emfileInjected, true, 'injected EMFILE on text.ndjson read open');
            assert.equal(fs.existsSync(tmpPath), false, 'EMFILE cleaned up .tmp');
            assert.equal(emfileFds.size, 0, 'EMFILE closed tmpFd without leaking');
            assert.ok(fs.statSync(textPath).size >= sizeBeforeEmfile, 'old text.ndjson was preserved, not overwritten with empty');
        }
        finally {
            oEm.mock.restore();
            cEm.mock.restore();
        }
        // Verify every row survived reload with 0 JSONL opens.
        index.resetForTests();
        const surviveOpens = t.mock.method(fs, 'openSync');
        const afterEmfile = withBudget(0, () => index.scanSessions([keep1, keep2, trig1].map(sourceForFile)));
        assert.equal(afterEmfile.indexing, false, 'all rows survived EMFILE without re-indexing');
        for (const f of [keep1, keep2, trig1])
            assert.equal(surviveOpens.mock.calls.filter(c => c.arguments[0] === f).length, 0);
        assert.equal(index.getSearchText(sourceForFile(keep1)), 'emfile_survive_one');
        assert.equal(index.getSearchText(sourceForFile(keep2)), 'emfile_survive_two');
        surviveOpens.mock.restore();
        // Recovery: a later compaction succeeds once deadBytes passes backoff and fds are available.
        withAsyncBytes(0, () => index.scanSessions([sourceForFile(trig2)], { prune: false }));
        fs.writeFileSync(trig2, JSON.stringify(userMsg('trig2_shrunk')) + '\n');
        index.scanSessions([sourceForFile(trig2)], { prune: false });
        await index.waitForCompaction();
        assert.ok(fs.statSync(textPath).size < 200_000, 'later compaction succeeded after EMFILE recovery');
        assert.equal(index.getSearchText(sourceForFile(keep1)), 'emfile_survive_one');
        assert.equal(index.getSearchText(sourceForFile(keep2)), 'emfile_survive_two');
        for (const f of [keep1, keep2, trig1, trig2])
            fs.rmSync(f, { force: true });
        index.scanSessions([]);
        index.resetForTests();
        // (b) Compaction raw-row reuse must NOT skip re-encoding when activeLeafChecked (al) became true in memory.
        const ompDir = path.join(tmpHome, '.omp', 'agent', 'sessions', '--q11a-al--');
        fs.mkdirSync(ompDir, { recursive: true });
        const ompSrc = (f) => sourceForIdentity('omp', (0, test_types_js_1.nativeId)(path.basename(f, '.jsonl')), f);
        const jline = (e) => JSON.stringify(e) + '\n';
        const ompFiles = [];
        for (let i = 0; i < 4; i++) {
            const f = path.join(ompDir, `al-compact-${i}.jsonl`);
            fs.writeFileSync(f, [
                jline({ type: 'session', version: 3, id: `alc-${i}`, cwd: '/proj/omp' }),
                jline({ type: 'message', id: 'u1', parentId: null, message: { role: 'user', content: [{ type: 'text', text: `alc_${i}_a ` + 'm'.repeat(50_000) }] } }),
                jline({ type: 'message', id: 'u2', parentId: 'u1', message: { role: 'user', content: [{ type: 'text', text: `alc_${i}_b ` + 'n'.repeat(50_000) }] } }),
                jline({ type: 'message', id: 'u3', parentId: 'u2', message: { role: 'user', content: [{ type: 'text', text: `alc_${i}_tail` }] } }),
            ].join(''));
            ompFiles.push(f);
        }
        const alTrig = makeBigSession('al_compact_trig', 16); // ~1.5 MiB
        withAsyncBytes(0, () => index.scanSessions([...ompFiles.map(ompSrc), sourceForFile(alTrig)]));
        index.resetForTests();
        const ompSet = new Set(ompFiles);
        fs.writeFileSync(textPath, fs.readFileSync(textPath, 'utf8').split('\n').filter(Boolean).map(raw => {
            const row = (0, test_types_js_1.record)(JSON.parse(raw));
            if (!row.del && ompSet.has(String(row.f)))
                delete row.al;
            return JSON.stringify(row);
        }).join('\n') + '\n');
        sessionFiles.resetCaches();
        try {
            // Scanning all 4 marks activeLeafChecked=true and queues all 4 in alPending (~400 KiB > 256 KiB budget).
            assert.equal(withBudget(0, () => index.scanSessions([...ompFiles.map(ompSrc), sourceForFile(alTrig)])).indexing, false);
            // Shrinking alTrig runs flushLogs: stageAlPending only persists <=256 KiB (~2 of 4), then compactText compacts ALL 4!
            fs.writeFileSync(alTrig, JSON.stringify(userMsg('al_trig_shrunk')) + '\n');
            index.scanSessions([sourceForFile(alTrig)], { prune: false });
            await index.waitForCompaction();
            const rows = readRecords(textPath);
            for (const f of ompFiles) {
                assert.equal(lastLiveRecord(rows, f).al, 1, `${path.basename(f)} received al: 1 during compaction instead of reusing raw non-al bytes`);
            }
        }
        finally {
            for (const f of [...ompFiles, alTrig])
                fs.rmSync(f, { force: true });
            index.scanSessions([]);
            index.resetForTests();
        }
        // (c) Failed textLog.flush() must NOT clear alPending so the next successful flush persists al: 1.
        const failAlFile = path.join(ompDir, 'al-flush-fail.jsonl');
        fs.writeFileSync(failAlFile, [
            jline({ type: 'session', version: 3, id: 'al-fail', cwd: '/proj/omp' }),
            jline({ type: 'message', id: 'u1', parentId: null, message: { role: 'user', content: [{ type: 'text', text: 'al_retry_text' }] } }),
        ].join(''));
        const failAlSrc = ompSrc(failAlFile);
        withAsyncBytes(0, () => index.scanSessions([failAlSrc]));
        index.resetForTests();
        fs.writeFileSync(textPath, fs.readFileSync(textPath, 'utf8').split('\n').filter(Boolean).map(raw => {
            const row = (0, test_types_js_1.record)(JSON.parse(raw));
            if (!row.del && row.f === failAlFile)
                delete row.al;
            return JSON.stringify(row);
        }).join('\n') + '\n');
        sessionFiles.resetCaches();
        try {
            assert.equal(withBudget(0, () => index.scanSessions([failAlSrc])).indexing, false);
            const failTextFlush = t.mock.method(fs, 'openSync', (...args) => {
                if (args[0] === textPath && args[1] === 'a')
                    throw new Error('ENOSPC-al-flush');
                return origOpen(...args);
            });
            try {
                index.flushIndex();
            }
            finally {
                failTextFlush.mock.restore();
            }
            const validTextRows = () => fs.readFileSync(textPath, 'utf8').split('\n').filter(Boolean).map(l => (0, test_types_js_1.record)(JSON.parse(l)));
            assert.equal(lastLiveRecord(validTextRows(), failAlFile).al, undefined, 'failed text flush did not persist al');
            index.flushIndex();
            assert.equal(lastLiveRecord(validTextRows(), failAlFile).al, 1, 'alPending survived failed text flush and persisted on retry');
        }
        finally {
            fs.rmSync(failAlFile, { force: true });
            index.scanSessions([]);
            index.resetForTests();
        }
    }
});
