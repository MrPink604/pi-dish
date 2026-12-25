// Generated test/tool from test/session-files.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * Unit tests for lib/session-files.js — the JSONL parsers behind session
 * listing, message pagination, and list search, plus their mtime/size caches.
 *
 * Run with: npm test
 */
const test = require("node:test");
const test_types_js_1 = require("./test-types.js");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const cache_lifetime_js_1 = require("../lib/cache-lifetime.js");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-sf-'));
test.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
// Hermetic pricing: statCached defaults sessions to the pi harness, whose
// catalog estimate reads ~/.pi/dish/pricing/pi.json — the host's real rate
// card drifts (upstream catalogs now carry real zai API rates) and used to
// re-price these fixtures. Pin HOME and seed the scenario under test: ZAI
// Coding Plan entries with deliberate zero rates (unpriced, never free),
// every other selector missing from the catalog.
process.env.HOME = tmpDir;
fs.mkdirSync(path.join(tmpDir, '.pi', 'dish', 'pricing'), { recursive: true });
fs.writeFileSync(path.join(tmpDir, '.pi', 'dish', 'pricing', 'pi.json'), JSON.stringify({
    updatedAt: Date.now(),
    models: [
        ...['glm-4.7', 'glm-5.2', 'glm-5.2-highspeed'].map(id => ({
            provider: 'zai', id, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        })),
        // Priced row for the service-tier cost test: flat 0.45 per the usage below.
        { provider: 'anthropic', id: 'claude-tiered', cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } },
    ],
}) + '\n');
const dishSettingsFile = path.join(tmpDir, '.pi', 'dish', 'settings.json');
const SF = require('../lib/session-files.js');
let fileSeq = 0;
function writeSession(entries) {
    const file = path.join(tmpDir, `session-${fileSeq++}.jsonl`);
    fs.writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
    return file;
}
const userMsg = (text, timestamp) => ({ type: 'message', message: { role: 'user', content: [{ type: 'text', text }], timestamp } });
const assistantMsg = (text, usage) => ({ type: 'message', message: { role: 'assistant', content: [{ type: 'text', text }], usage } });
const messageText = (message) => (0, test_types_js_1.record)((0, test_types_js_1.present)((0, test_types_js_1.records)((0, test_types_js_1.record)(message).content)[0])).text;
test('getSessionInfo derives metadata from the JSONL stream', () => {
    const file = writeSession([
        { type: 'session', id: 'core-session-id', cwd: '/home/user/proj', parentSession: '/sessions/parent.jsonl', timestamp: '2026-07-01T10:00:00.000Z' },
        { type: 'model_change', modelId: 'old-model' },
        userMsg('first question that is quite long and definitely over forty characters'),
        assistantMsg('answer', { totalTokens: 500 }),
        { type: 'model_change', modelId: 'new-model' },
        userMsg('second question'),
        assistantMsg('answer 2', { totalTokens: 900 }),
        'not json at all',
    ]);
    const info = SF.getSessionInfo(file);
    assert.equal(info.cwd, '/home/user/proj');
    assert.equal(info.sessionId, 'core-session-id');
    assert.equal(info.parentSession, '/sessions/parent.jsonl');
    assert.equal(info.model, 'new-model', 'last model_change wins');
    assert.equal(info.messageCount, 2, 'counts user messages only');
    assert.equal(info.contextTokens, 900, 'latest assistant usage wins');
    assert.equal(info.name, 'first question that is quite long and de...', 'first user message, truncated');
    assert.ok(info.lastActivity instanceof Date);
});
test('getSessionInfo ignores malformed native lineage metadata', () => {
    const file = writeSession([{ type: 'session', id: 42, cwd: '/x', parentSession: { path: '/bad' } }]);
    const info = SF.getSessionInfo(file);
    assert.equal(info.sessionId, null);
    assert.equal(info.parentSession, null);
});
test('only the physical first-line SessionHeader supplies native lineage', () => {
    const file = writeSession([
        { type: 'session', id: 'header-id', cwd: '/x', parentSession: '/good-parent.jsonl' },
        { type: 'session', id: 'later-id', parentSession: '/wrong-parent.jsonl' },
    ]);
    const info = SF.getSessionInfo(file);
    assert.equal(info.sessionId, 'header-id');
    assert.equal(info.parentSession, '/good-parent.jsonl');
    const leadingBlank = path.join(tmpDir, `session-${fileSeq++}.jsonl`);
    fs.writeFileSync(leadingBlank, '\n' + JSON.stringify({
        type: 'session', id: 'not-a-header', cwd: '/x', parentSession: '/wrong-parent.jsonl',
    }) + '\n');
    const malformed = SF.getSessionInfo(leadingBlank);
    assert.equal(malformed.sessionId, null);
    assert.equal(malformed.parentSession, null);
});
test('getSessionInfo prefers explicit names and resets tokens on compaction', () => {
    const file = writeSession([
        userMsg('hello'),
        assistantMsg('hi', { totalTokens: 12000 }),
        { type: 'session_info', name: 'first name' },
        { type: 'session_info', name: 'renamed' },
        { type: 'compaction', tokensBefore: 12000 },
    ]);
    const info = SF.getSessionInfo(file);
    assert.equal(info.name, 'renamed', 'latest session_info wins over first message');
    assert.equal(info.contextTokens, 0, 'compaction resets the running token count');
});
test('getSessionInfo uses custom_message as a name fallback', () => {
    const file = writeSession([
        { type: 'custom_message', customType: 'session-message', content: 'kickoff note' },
        assistantMsg('ok', { totalTokens: 10 }),
    ]);
    assert.equal(SF.getSessionInfo(file).name, 'kickoff note');
});
test('getSessionInfo cache revalidates on append and returns safe copies', () => {
    const file = writeSession([userMsg('one')]);
    const first = SF.getSessionInfo(file);
    assert.equal(first.messageCount, 1);
    // Mutating a returned copy must not poison the cache.
    first.messageCount = 999;
    assert.equal(SF.getSessionInfo(file).messageCount, 1);
    fs.appendFileSync(file, JSON.stringify(userMsg('two')) + '\n');
    assert.equal(SF.getSessionInfo(file).messageCount, 2, 'size/mtime change invalidates');
});
test('readSessionMessages returns the displayable stream in order', () => {
    const file = writeSession([
        { type: 'session', cwd: '/x' },
        userMsg('q', '2026-07-01T10:00:00.000Z'),
        { type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', id: 't1', name: 'Bash', arguments: { command: 'ls' } }] } },
        { type: 'message', message: { role: 'toolResult', toolName: 'Bash', toolCallId: 't1', isError: true, content: [{ type: 'text', text: 'out' }] } },
        { type: 'custom_message', customType: 'session-message', content: 'injected' },
        { type: 'custom_message', customType: 'other', content: 'not displayable' },
        assistantMsg('done'),
    ]);
    const all = SF.readSessionMessages(file);
    assert.deepEqual(all.map((message) => message.role), ['user', 'assistant', 'toolResult', 'user', 'custom', 'assistant']);
    assert.equal((0, test_types_js_1.record)((0, test_types_js_1.present)((0, test_types_js_1.records)((0, test_types_js_1.record)((0, test_types_js_1.present)(all[3])).content)[0])).text, 'injected', 'session-message custom entries render as user messages');
    assert.equal((0, test_types_js_1.record)((0, test_types_js_1.present)(all[4])).customType, 'other', 'unknown visible custom entries get a generic row');
    // The client renders tool name + error state from these message-level
    // fields, so the display stream must carry them through.
    const toolResult = all[2];
    assert.equal(toolResult.toolName, 'Bash');
    assert.equal(toolResult.toolCallId, 't1');
    assert.equal(toolResult.isError, true);
    // Plain messages don't grow spurious tool fields.
    assert.equal(all[1].toolName, undefined, 'non-toolResult messages have no toolName');
});
test('readSessionSearchText memoizes lowercased per-message text aligned with the stream', () => {
    const file = writeSession([
        { type: 'session', cwd: '/x' },
        userMsg('Alpha Needle'),
        assistantMsg('second ALPHA'),
        { type: 'message', message: { role: 'user', content: [{ type: 'image', data: 'aGk=', mimeType: 'image/png' }] } },
    ]);
    const { messages, texts: text } = SF.readSessionSearchText(file);
    assert.equal(text.length, messages.length, 'index-aligned with readSessionMessages');
    assert.equal(text[0], 'alpha needle');
    assert.equal(text[1], 'second alpha');
    assert.equal(text[2], '', 'a message without text searches as empty');
    assert.equal(SF.readSessionSearchText(file).texts, text, 'a repeat read reuses the memoized array');
    // A grown file re-parses, and the memo is rebuilt with its new messages —
    // a search after an append must not match against the old stream.
    fs.appendFileSync(file, JSON.stringify(userMsg('third alpha')) + '\n');
    const { messages: grown, texts: grownText } = SF.readSessionSearchText(file);
    assert.equal(grown.length, 4);
    assert.equal(grownText.length, 4);
    assert.equal(grownText[3], 'third alpha');
    assert.notEqual(grownText, text, 'the stale memo does not survive revalidation');
    assert.deepEqual(messages.map(message => message.role), ['user', 'assistant', 'user']);
    assert.deepEqual(text, ['alpha needle', 'second alpha', '']);
});
test('shared raw parses retain profile and branch semantics and revalidate replaced or truncated files', () => {
    const header = { type: 'session', id: 'shared-parse', cwd: '/fixture' };
    const a = { type: 'message', id: 'a', parentId: null, message: { role: 'user', content: 'alpha' } };
    const b = { type: 'message', id: 'b', parentId: 'a', message: { role: 'user', content: 'bravo' } };
    const file = writeSession([{ type: 'title', title: 'OMP title' }, header, a, b]);
    const stamp = new Date('2026-01-01T00:00:00Z');
    fs.utimesSync(file, stamp, stamp);
    const omp = { file, profileId: 'omp-v1', harnessId: 'omp' };
    assert.equal(SF.getSessionInfo(omp).name, 'OMP title');
    assert.equal(SF.getSessionInfo(file).name, 'alpha', 'raw reuse must not reuse a different profile projection');
    assert.deepEqual(SF.readSessionMessages(omp).map(message => message.content), ['alpha', 'bravo']);
    assert.deepEqual(SF.readSessionMessagesAtLeaf(omp, 'a').map(message => message.content), ['alpha']);
    assert.equal(SF.getSessionStats(omp).userMessages, 2, 'whole-file stats include every branch');
    fs.writeFileSync(file + '.new', fs.readFileSync(file, 'utf8').replace('alpha', 'delta'));
    fs.utimesSync(file + '.new', stamp, stamp);
    fs.renameSync(file + '.new', file);
    assert.deepEqual(SF.readSessionSearchText(omp).texts, ['delta', 'bravo'], 'same-size/mtime replacement invalidates raw and display caches');
    const c = { type: 'message', id: 'c', parentId: 'a', message: { role: 'user', content: 'charlie' } };
    fs.appendFileSync(file, JSON.stringify(c) + '\n');
    assert.deepEqual(SF.readSessionSearchText(omp).texts, ['delta', 'charlie']);
    assert.equal(SF.getSessionStats(omp).userMessages, 3);
    fs.writeFileSync(file, JSON.stringify(header) + '\n' + JSON.stringify(a) + '\n');
    assert.deepEqual(SF.readSessionSearchText(omp).texts, ['alpha']);
    assert.equal(SF.getSessionStats(omp).userMessages, 1);
});
test('warm transcript projections match cold reads through appends, tree edits and rewrites', () => {
    const row = (id, parentId, text = id) => ({ ...userMsg(text), id, parentId });
    const line = (entry) => JSON.stringify(entry) + '\n';
    const file = writeSession([row('a', null, 'first')]);
    const retained = SF.readSessionSearchText(file);
    const compare = (why) => {
        const copy = path.join(tmpDir, `fresh-${fileSeq++}.jsonl`);
        fs.copyFileSync(file, copy);
        assert.deepStrictEqual(SF.readSessionSearchText(file), SF.readSessionSearchText(copy), why);
        assert.deepStrictEqual(SF.readSessionMessageById(file, 'b'), SF.readSessionMessageById(copy, 'b'), why);
        assert.deepStrictEqual(SF.getSessionStats(file), SF.getSessionStats(copy), why);
        assert.deepStrictEqual(retained.texts, ['first']);
        assert.deepStrictEqual(retained.messages.map(messageText), ['first']);
    };
    const append = (why, ...rows) => {
        fs.appendFileSync(file, rows.map(line).join(''));
        compare(why);
    };
    append('linear', row('b', 'a'));
    append('multiple', row('c', 'b'), row('d', 'c', '雪'));
    append('branch switch', row('fork', 'a'));
    append('compaction', { type: 'compaction', id: 'compact', parentId: 'fork', summary: 'summary' });
    append('label and reset', { type: 'label', id: 'label', parentId: 'compact' }, { type: 'reset_boundary', id: 'reset', parentId: 'label' });
    append('reused off-branch id', row('b', 'reset'));
    append('new header', { type: 'session', id: 'header' });
    const torn = line(row('next', 'b'));
    fs.appendFileSync(file, torn.slice(0, -12));
    compare('partial line');
    fs.appendFileSync(file, torn.slice(-12));
    compare('completed line');
    fs.appendFileSync(file, 'broken json\n' + line(row('after', 'next')));
    compare('malformed record before valid row');
    fs.writeFileSync(file, line(row('a', null, 'fresh')));
    compare('truncated');
    fs.writeFileSync(file, line(row('a', null, 'other')) + line(row('b', 'a')));
    compare('rewritten prefix, same inode, valid append at old offset');
    fs.writeFileSync(file + '.new', line(row('a', null, 'inode')) + line(row('b', 'a')) + line(row('c', 'b')));
    fs.renameSync(file + '.new', file);
    compare('replaced inode');
});
test('display extension retains model, tier and cache-expiry continuity', () => {
    const file = writeSession([
        { type: 'model_change', modelId: 'claude-sonnet-4-5', provider: 'anthropic' },
        { type: 'service_tier_change', serviceTier: { anthropic: 'priority' } },
        { ...assistantMsg('first', { cacheWrite: 100, cacheWrite1h: 100 }), timestamp: '2026-07-01T10:00:00Z' },
    ]);
    SF.readSessionMessages(file);
    fs.appendFileSync(file, JSON.stringify({ ...assistantMsg('second', { cacheRead: 90, cost: { total: 2 } }),
        timestamp: '2026-07-01T10:10:00Z' }) + '\n');
    fs.copyFileSync(file, file + '.cold');
    assert.deepStrictEqual(SF.readSessionMessages(file), SF.readSessionMessages(file + '.cold'));
});
test('OMP reads the transcript once and reuses prefix rows only on a linear append', t => {
    const row = { ...userMsg('first'), id: 'a', parentId: null };
    const file = writeSession([row]);
    const source = { file, profileId: 'omp-v1', harnessId: 'omp' };
    const open = t.mock.method(fs, 'openSync'), read = t.mock.method(fs, 'readSync');
    const readOnce = () => {
        open.mock.resetCalls();
        read.mock.resetCalls();
        const rows = SF.readSessionMessages(source);
        const opens = open.mock.calls.filter(call => call.arguments[0] === file);
        assert.equal(opens.length, 1);
        assert.equal(read.mock.calls.filter(call => call.arguments[0] === opens[0].result).length, 1);
        return rows;
    };
    const cold = readOnce();
    fs.appendFileSync(file, JSON.stringify({ ...userMsg('second'), id: 'b', parentId: 'a' }) + '\n');
    const extended = readOnce();
    assert.strictEqual(extended[0], cold[0], 'a full reparse would replace the prefix row');
    assert.deepStrictEqual(extended.map(messageText), ['first', 'second']);
    fs.appendFileSync(file, JSON.stringify({ type: 'custom_message', id: 'n', parentId: 'b', content: 'notice' }) + '\n');
    const fallback = readOnce();
    fs.copyFileSync(file, file + '.cold');
    assert.deepStrictEqual(fallback, SF.readSessionMessages({ ...source, file: file + '.cold' }));
});
test('a learned policy change between appends reprojects previously served expiry', () => {
    let timestamp = Date.now() - 2 * 24 * 60 * 60_000;
    const probe = (warm) => ({ type: 'message', timestamp, message: {
            role: 'assistant', api: 'openai-responses', provider: 'openai', model: 'append-policy-test',
            content: [], usage: { cacheRead: warm ? 90 : 0, cacheWrite: warm ? 10 : 100 },
        } });
    const probes = [probe(false)];
    const file = writeSession(probes);
    const first = SF.readSessionMessages(file)[0];
    fs.appendFileSync(file, JSON.stringify(userMsg('before learning')) + '\n');
    assert.strictEqual(SF.readSessionMessages(file)[0], first);
    assert.equal(first.cacheExpiry?.basis, 'estimate');
    for (let i = 0; i < 40; i++) {
        timestamp += [8, 32, 14, 50][i % 4] * 60_000;
        probes.push(probe(i % 2 === 0));
    }
    (0, cache_lifetime_js_1.observeCacheLifetimeFromEntries)(probes, file + '.training');
    fs.appendFileSync(file, JSON.stringify(userMsg('after learning')) + '\n');
    const refreshed = SF.readSessionMessages(file);
    assert.equal(refreshed[0].cacheExpiry?.basis, 'learned');
    assert.equal(first.cacheExpiry?.basis, 'estimate', 'retained row is immutable');
    fs.copyFileSync(file, file + '.cold');
    assert.deepStrictEqual(refreshed, SF.readSessionMessages(file + '.cold'));
});
test('growing brain transcripts still use the brain projection', () => {
    const step = (i) => ({ step_index: i, source: 'USER_EXPLICIT', type: 'USER_INPUT',
        status: 'DONE', created_at: '2026-11-19T10:00:00Z', content: `step ${i}` });
    const file = writeSession([step(0)]);
    const brain = { file, profileId: 'agy-brain-v1', harnessId: 'agy' };
    SF.readSessionMessages(brain);
    fs.appendFileSync(file, JSON.stringify(step(1)) + '\n');
    fs.copyFileSync(file, file + '.cold');
    const actual = SF.readSessionMessages(brain);
    assert.deepStrictEqual(actual, SF.readSessionMessages({ ...brain, file: file + '.cold' }));
    assert.equal(actual.filter(m => m.role === 'user').length, 2);
});
test('live leaf appends share one cache entry and respect the byte budget', t => {
    SF.resetCaches();
    const anchor = writeSession([{ ...userMsg('keep'), id: 'a0', parentId: null }]);
    const live = writeSession([{ ...userMsg('m0'), id: 'm0', parentId: null }]);
    const omp = { file: live, profileId: 'omp-v1', harnessId: 'omp' };
    SF.readSessionMessages(anchor);
    const cold = SF.readSessionMessagesAtLeaf(omp, 'm0');
    const open = t.mock.method(fs, 'openSync');
    for (let i = 1; i <= 12; i++) {
        fs.appendFileSync(live, JSON.stringify({ ...userMsg(`m${i}`), id: `m${i}`, parentId: `m${i - 1}` }) + '\n');
        const rows = SF.readSessionMessagesAtLeaf(omp, `m${i}`);
        assert.strictEqual(rows[0], cold[0], `step ${i} must extend without a full parse`);
        assert.equal(rows.length, i + 1);
    }
    open.mock.resetCalls();
    assert.equal(SF.readSessionMessages(omp).length, 13);
    assert.equal(SF.readSessionMessages(anchor).length, 1);
    assert.equal(open.mock.calls.filter(c => c.arguments[0] === anchor || c.arguments[0] === live).length, 0);
    const prevLimit = process.env.PI_DISH_MESSAGES_CACHE_MAX_BYTES;
    process.env.PI_DISH_MESSAGES_CACHE_MAX_BYTES = '12000';
    try {
        SF.resetCaches();
        // 1.3x estimate: two ~4 KiB files (~5.2 KiB each = ~10.4 KiB) fit together, and
        // one oversize (~15 KiB -> ~19.5 KiB > 12 KiB) entry is exempt until replaced.
        const big1 = writeSession([{ ...userMsg('a'.repeat(15_000)), id: 'o1', parentId: null }]);
        const big2 = writeSession([{ ...userMsg('b'.repeat(15_000)), id: 'o2', parentId: null }]);
        const n1 = writeSession([{ ...userMsg('x'.repeat(4000)), id: 'n1', parentId: null }]);
        const n2 = writeSession([{ ...userMsg('y'.repeat(4000)), id: 'n2', parentId: null }]);
        const n3 = writeSession([{ ...userMsg('z'.repeat(4000)), id: 'n3', parentId: null }]);
        SF.readSessionMessages(big1);
        SF.readSessionMessages(n1);
        SF.readSessionMessages(n2);
        open.mock.resetCalls();
        SF.readSessionMessages(big1);
        SF.readSessionMessages(n1);
        SF.readSessionMessages(n2);
        assert.equal(open.mock.calls.filter(c => [big1, n1, n2].includes(String(c.arguments[0]))).length, 0, 'one oversize and two budget-fitting files coexist');
        // Shared normal budget: adding a 3rd ~5.2 KiB file exceeds 12 KiB and evicts oldest normal (n1), keeping big1.
        SF.readSessionMessages(n3);
        open.mock.resetCalls();
        SF.readSessionMessages(big1);
        SF.readSessionMessages(n2);
        SF.readSessionMessages(n3);
        assert.equal(open.mock.calls.filter(c => [big1, n2, n3].includes(String(c.arguments[0]))).length, 0, 'shared budget keeps big1 and newest normal files');
        SF.readSessionMessages(n1);
        assert.ok(open.mock.calls.filter(c => c.arguments[0] === n1).length > 0, 'shared budget evicted oldest normal file');
        // Entry-count cap (8): 8 tiny normal sessions evict oldest normal (t0), not the exempt oversize big1.
        SF.resetCaches();
        const tiny = Array.from({ length: 8 }, (_, i) => writeSession([{ ...userMsg(`t${i}`), id: `t${i}`, parentId: null }]));
        SF.readSessionMessages(big1);
        for (const f of tiny)
            SF.readSessionMessages(f);
        open.mock.resetCalls();
        SF.readSessionMessages(big1);
        for (const f of tiny.slice(1))
            SF.readSessionMessages(f);
        assert.equal(open.mock.calls.filter(c => c.arguments[0] === big1 || tiny.slice(1).includes(String(c.arguments[0]))).length, 0, 'count cap evicts normal before oversize');
        SF.readSessionMessages(tiny[0]);
        assert.ok(open.mock.calls.filter(c => c.arguments[0] === tiny[0]).length > 0, 'oldest tiny normal file was evicted at 8-entry cap');
        SF.resetCaches();
        SF.readSessionMessages(big1);
        SF.readSessionMessages(n1);
        SF.readSessionMessages(n2);
        SF.readSessionMessages(big2);
        open.mock.resetCalls();
        SF.readSessionMessages(big2);
        SF.readSessionMessages(n1);
        SF.readSessionMessages(n2);
        assert.equal(open.mock.calls.filter(c => [big2, n1, n2].includes(String(c.arguments[0]))).length, 0, 'new oversize keeps normal files warm');
        SF.readSessionMessages(big1);
        assert.ok(open.mock.calls.filter(c => c.arguments[0] === big1).length > 0, 'new oversize evicted old oversize');
        // release() must evict before parseMessageData runs (even if the parse throws).
        assert.throws(() => SF.readSessionMessagesAtLeaf(big2, 'missing'), /leaf not found/);
        open.mock.resetCalls();
        SF.readSessionMessages(big1);
        assert.ok(open.mock.calls.filter(c => c.arguments[0] === big1).length > 0, 'release() evicted old oversize before failing parse');
    }
    finally {
        if (prevLimit === undefined)
            delete process.env.PI_DISH_MESSAGES_CACHE_MAX_BYTES;
        else
            process.env.PI_DISH_MESSAGES_CACHE_MAX_BYTES = prevLimit;
    }
});
test('lagging live leaf extends cache to tip while slicing rows; older leaf falls back', t => {
    const row = (id, parentId, text = id) => ({ ...userMsg(text), id, parentId });
    const file = writeSession([row('m1', null), row('m2', 'm1')]);
    const omp = { file, profileId: 'omp-v1', harnessId: 'omp' };
    const cold = SF.readSessionMessagesAtLeaf(omp, 'm2');
    const open = t.mock.method(fs, 'openSync');
    fs.appendFileSync(file, [
        { type: 'custom', customType: 'tool_execution_start', id: 'm3', parentId: 'm2', data: {} },
        row('m4', 'm3'), row('m5', 'm4'),
    ].map(e => JSON.stringify(e) + '\n').join(''));
    const atOld = SF.readSessionMessagesAtLeaf(omp, 'm2');
    assert.strictEqual(atOld[0], cold[0], 'lagging at old leaf extends without full parse');
    assert.deepStrictEqual(atOld.map(m => m.id), ['m1', 'm2']);
    open.mock.resetCalls();
    assert.deepStrictEqual(SF.readSessionMessagesAtLeaf(omp, 'm5').map(m => m.id), ['m1', 'm2', 'm4', 'm5']);
    assert.equal(open.mock.calls.filter(c => c.arguments[0] === file).length, 0, 'cache already advanced to tip');
    fs.appendFileSync(file, [row('m6', 'm5'), { type: 'mode_change', id: 'm7', parentId: 'm6', mode: 'normal' }, row('m8', 'm7')].map(e => JSON.stringify(e) + '\n').join(''));
    const atMid = SF.readSessionMessagesAtLeaf(omp, 'm7');
    assert.strictEqual(atMid[0], cold[0], 'lagging at intermediate non-message leaf extends without full parse');
    assert.deepStrictEqual(atMid.map(m => m.id), ['m1', 'm2', 'm4', 'm5', 'm6']);
    open.mock.resetCalls();
    assert.equal(SF.readSessionMessages(omp).length, 6);
    assert.equal(open.mock.calls.filter(c => c.arguments[0] === file).length, 0);
    fs.appendFileSync(file, JSON.stringify(row('m9', 'm8')) + '\n');
    const older = SF.readSessionMessagesAtLeaf(omp, 'm1');
    assert.deepStrictEqual(older.map(m => m.id), ['m1'], 'leaf older than cached leaf must not serve newer rows');
});
test('busy cold parse, concurrent rewrite guard, and interior/tail digest samples past 16 MiB', t => {
    const file = path.join(tmpDir, `large-guards-${fileSeq++}.jsonl`);
    const payload = 'a'.repeat(100_000);
    const lines = Array.from({ length: 170 }, (_, i) => JSON.stringify({ ...userMsg(i === 0 ? 'hello-0 ' + payload : payload), id: `l${i}`, parentId: i ? `l${i - 1}` : null }));
    fs.writeFileSync(file, lines.join('\n') + '\n');
    const src = { file, profileId: 'omp-v1', harnessId: 'omp' };
    const compare = (actual, leaf, why) => {
        const copy = file + '.cold';
        fs.copyFileSync(file, copy);
        try {
            assert.deepStrictEqual(actual, SF.readSessionMessagesAtLeaf({ ...src, file: copy }, leaf), why);
        }
        finally {
            fs.rmSync(copy, { force: true });
        }
    };
    const origRead = fs.readSync;
    try {
        // 1. Append during cold >16 MiB parse still produces an extendable digest.
        let injected = false;
        fs.readSync = ((...args) => {
            const n = origRead(...args);
            if (!injected && n === 1024 * 1024) {
                injected = true;
                fs.appendFileSync(file, JSON.stringify({ ...userMsg('during-cold'), id: 'c1', parentId: 'l169' }) + '\n');
            }
            return n;
        });
        const cold = SF.readSessionMessagesAtLeaf(src, 'l169');
        fs.readSync = origRead;
        assert.ok(injected);
        assert.equal(cold.length, 170);
        const read = t.mock.method(fs, 'readSync');
        const extended = SF.readSessionMessagesAtLeaf(src, 'c1');
        const bytesRead = read.mock.calls.reduce((sum, c) => sum + Number(c.result || 0), 0);
        read.mock.restore();
        assert.strictEqual(extended[0], cold[0], 'append during cold parse must stay extendable');
        assert.ok(bytesRead < 512 * 1024, `expected bounded delta read, got ${bytesRead}`);
        compare(extended, 'c1', 'append during cold parse');
        // 2. Interior sample, tail sample, and length-changing mid-file edit all force full parse.
        const size = fs.statSync(file).size;
        const patch = (off, marker) => {
            const fd = fs.openSync(file, 'r+');
            try {
                fs.writeSync(fd, Buffer.from(marker), 0, marker.length, off);
            }
            finally {
                fs.closeSync(fd);
            }
        };
        patch(Math.floor(size / 17) + 500, 'MIDEDIT');
        fs.appendFileSync(file, JSON.stringify({ ...userMsg('after-mid'), id: 'c2', parentId: 'c1' }) + '\n');
        const afterMid = SF.readSessionMessagesAtLeaf(src, 'c2');
        assert.ok(afterMid.some(m => String(messageText(m)).includes('MIDEDIT')), 'interior sample detects mid-file edit');
        compare(afterMid, 'c2', 'interior sample edit');
        patch(fs.statSync(file).size - 1000, 'TAILEDT');
        fs.appendFileSync(file, JSON.stringify({ ...userMsg('after-tail'), id: 'c3', parentId: 'c2' }) + '\n');
        const afterTail = SF.readSessionMessagesAtLeaf(src, 'c3');
        assert.ok(afterTail.some(m => String(messageText(m)).includes('TAILEDT')), 'tail sample detects tail edit');
        compare(afterTail, 'c3', 'tail sample edit');
        const buf = fs.readFileSync(file);
        const midNl = buf.indexOf(10, Math.floor(buf.length / 2));
        const midLine = JSON.stringify({ ...userMsg('inserted-mid'), id: 'c_ins', parentId: 'l85' }) + '\n';
        fs.writeFileSync(file, Buffer.concat([buf.subarray(0, midNl + 1), Buffer.from(midLine), buf.subarray(midNl + 1),
            Buffer.from(JSON.stringify({ ...userMsg('after-len'), id: 'c4', parentId: 'c3' }) + '\n')]));
        compare(SF.readSessionMessagesAtLeaf(src, 'c4'), 'c4', 'length-changing mid-file edit');
        // 3. Prefix rewrite PLUS growth during a cold parse must fail the before/after digest comparison.
        SF.resetCaches();
        const headOff = fs.readFileSync(file, 'utf8').indexOf('hello-0');
        let mutated = false;
        fs.readSync = ((...args) => {
            const n = origRead(...args);
            if (!mutated && n === 1024 * 1024) {
                mutated = true;
                patch(headOff, 'mutat-0');
                fs.appendFileSync(file, JSON.stringify({ ...userMsg('during-mut'), id: 'c5', parentId: 'c4' }) + '\n');
            }
            return n;
        });
        const stale = SF.readSessionMessagesAtLeaf(src, 'c4');
        fs.readSync = origRead;
        assert.ok(mutated && String(messageText(stale[0])).startsWith('hello-0'));
        const refreshed = SF.readSessionMessagesAtLeaf(src, 'c5');
        assert.ok(String(messageText(refreshed[0])).startsWith('mutat-0'), 'before/after digest check rejects prefix rewrite + append during cold parse');
        compare(refreshed, 'c5', 'concurrent rewrite + append during cold parse');
        // 3b. Same-size rewrite of an unsampled interior byte during cold parse: digest matches,
        // so only sameInodeUnchangedOrGrown rejects storing a stale cursor.
        SF.resetCaches();
        const unsampledOff = 120_000; // past head 64 KiB, well before interior sample #1 (~1 MiB)
        let unsampledMut = false;
        fs.readSync = ((...args) => {
            const n = origRead(...args);
            if (!unsampledMut && n === 1024 * 1024) {
                unsampledMut = true;
                patch(unsampledOff, 'UNSMPLD');
            }
            return n;
        });
        const staleUnsampled = SF.readSessionMessagesAtLeaf(src, 'c5');
        fs.readSync = origRead;
        assert.ok(unsampledMut && !String(messageText(staleUnsampled[1])).includes('UNSMPLD'));
        fs.appendFileSync(file, JSON.stringify({ ...userMsg('after-unsampled'), id: 'c6', parentId: 'c5' }) + '\n');
        const afterUnsampled = SF.readSessionMessagesAtLeaf(src, 'c6');
        assert.ok(String(messageText(afterUnsampled[1])).includes('UNSMPLD'), 'sameInodeUnchangedOrGrown rejects same-size rewrite during cold parse');
        compare(afterUnsampled, 'c6', 'same-size unsampled rewrite during cold parse');
        // 3c. Inode swap and truncation during cold parse both force fresh reads (no stale cursor).
        SF.resetCaches();
        const swappedPath = file + '.swap';
        fs.copyFileSync(file, swappedPath);
        const swapFd = fs.openSync(swappedPath, 'r+');
        try {
            fs.writeSync(swapFd, Buffer.from('SWAPPED'), 0, 7, unsampledOff);
        }
        finally {
            fs.closeSync(swapFd);
        }
        let swapped = false;
        fs.readSync = ((...args) => {
            const n = origRead(...args);
            if (!swapped && n === 1024 * 1024) {
                swapped = true;
                fs.renameSync(swappedPath, file);
            }
            return n;
        });
        SF.readSessionMessagesAtLeaf(src, 'c6');
        fs.readSync = origRead;
        assert.ok(swapped);
        const afterSwap = SF.readSessionMessagesAtLeaf(src, 'c6');
        assert.ok(String(messageText(afterSwap[1])).includes('SWAPPED'), 'inode swap during cold parse invalidates cache');
        // 4. >16 MiB release() evicts prior oversize entry before streaming parse starts.
        const prevLim = process.env.PI_DISH_MESSAGES_CACHE_MAX_BYTES;
        process.env.PI_DISH_MESSAGES_CACHE_MAX_BYTES = '8000';
        try {
            SF.resetCaches();
            const other = writeSession([{ ...userMsg('z'.repeat(15_000)), id: 'ov', parentId: null }]);
            SF.readSessionMessages(other);
            const open = t.mock.method(fs, 'openSync');
            assert.throws(() => SF.readSessionMessagesAtLeaf(src, 'missing'), /leaf not found/);
            open.mock.resetCalls();
            SF.readSessionMessages(other);
            assert.ok(open.mock.calls.filter(c => c.arguments[0] === other).length > 0, '>16 MiB release() evicted old oversize before failing parse');
        }
        finally {
            if (prevLim === undefined)
                delete process.env.PI_DISH_MESSAGES_CACHE_MAX_BYTES;
            else
                process.env.PI_DISH_MESSAGES_CACHE_MAX_BYTES = prevLim;
        }
        // 5. Truncation during cold >16 MiB parse falls back to fresh parse (no stale cursor).
        SF.resetCaches();
        let truncated = false;
        fs.readSync = ((...args) => {
            const n = origRead(...args);
            if (!truncated && n === 1024 * 1024) {
                truncated = true;
                fs.truncateSync(file, 500_000);
            }
            return n;
        });
        SF.readSessionMessages(src);
        fs.readSync = origRead;
        assert.ok(truncated);
        assert.ok(SF.readSessionMessages(src).length < 10, 'truncation during cold parse falls back to fresh parse');
    }
    finally {
        fs.readSync = origRead;
        fs.rmSync(file, { force: true });
        fs.rmSync(file + '.swap', { force: true });
    }
});
test('incremental append works past 16 MiB and falls back on rewrites, branches, and torn lines', t => {
    const file = path.join(tmpDir, `large-${fileSeq++}.jsonl`);
    const payload = 'a'.repeat(100_000);
    const lines = Array.from({ length: 170 }, (_, i) => JSON.stringify({ ...userMsg(i === 0 ? 'hello-0 ' + payload : payload), id: `l${i}`, parentId: i ? `l${i - 1}` : null }));
    fs.writeFileSync(file, lines.join('\n') + '\n');
    const src = { file, profileId: 'omp-v1', harnessId: 'omp' };
    const compare = (actual, leaf, why) => {
        const copy = file + '.cold';
        fs.copyFileSync(file, copy);
        try {
            const coldSrc = { ...src, file: copy };
            assert.deepStrictEqual(actual, leaf ? SF.readSessionMessagesAtLeaf(coldSrc, leaf) : SF.readSessionMessages(coldSrc), why);
        }
        finally {
            fs.rmSync(copy, { force: true });
        }
    };
    try {
        const cold = SF.readSessionMessagesAtLeaf(src, 'l169');
        const read = t.mock.method(fs, 'readSync');
        fs.appendFileSync(file, [
            { type: 'custom', customType: 'tool_execution_start', id: 'e1', parentId: 'l169', data: { tool: 'bash' } },
            { ...userMsg('tool-out'), id: 'e2', parentId: 'e1' },
            { type: 'compaction', id: 'e3', parentId: 'e2', summary: 'compacted' },
            { ...assistantMsg('done'), id: 'e4', parentId: 'e3' },
        ].map(r => JSON.stringify(r) + '\n').join(''));
        const extended = SF.readSessionMessagesAtLeaf(src, 'e4');
        const bytesRead = read.mock.calls.reduce((n, c) => n + Number(c.result || 0), 0);
        assert.strictEqual(extended[0], cold[0], 'must extend past 16 MiB without full parse');
        assert.ok(bytesRead < 512 * 1024, `expected bounded anchor+delta read, got ${bytesRead} bytes`);
        compare(extended, 'e4', 'large linear append');
        const torn = JSON.stringify({ ...userMsg('torn'), id: 'e5', parentId: 'e4' }) + '\n';
        fs.appendFileSync(file, torn.slice(0, -10));
        compare(SF.readSessionMessages(src), undefined, 'large partial line');
        fs.appendFileSync(file, torn.slice(-10));
        compare(SF.readSessionMessagesAtLeaf(src, 'e5'), 'e5', 'large completed line');
        fs.appendFileSync(file, JSON.stringify({ ...userMsg('fork'), id: 'e6', parentId: 'l168' }) + '\n');
        compare(SF.readSessionMessagesAtLeaf(src, 'e6'), 'e6', 'large branch switch');
        const off = fs.readFileSync(file, 'utf8').indexOf('hello-0');
        const fd = fs.openSync(file, 'r+');
        try {
            fs.writeSync(fd, Buffer.from('world-0'), 0, 7, off);
        }
        finally {
            fs.closeSync(fd);
        }
        const sameSize = SF.readSessionMessagesAtLeaf(src, 'e6');
        assert.ok(String(messageText(sameSize[0])).startsWith('world-0'));
        compare(sameSize, 'e6', 'large same-size rewrite');
        const fd2 = fs.openSync(file, 'r+');
        try {
            fs.writeSync(fd2, Buffer.from('again-0'), 0, 7, off);
        }
        finally {
            fs.closeSync(fd2);
        }
        fs.appendFileSync(file, JSON.stringify({ ...userMsg('after-edit'), id: 'e7', parentId: 'e6' }) + '\n');
        const growingRewrite = SF.readSessionMessagesAtLeaf(src, 'e7');
        assert.ok(String(messageText(growingRewrite[0])).startsWith('again-0'));
        compare(growingRewrite, 'e7', 'large growing rewrite');
        fs.truncateSync(file, 1000);
        compare(SF.readSessionMessages(src), undefined, 'large truncation');
    }
    finally {
        fs.rmSync(file, { force: true });
    }
});
test('live leaf incremental projections match cold parses across omp and pi formats', () => {
    const row = (id, parentId, text = id) => ({ ...userMsg(text), id, parentId });
    const line = (entry) => JSON.stringify(entry) + '\n';
    for (const profile of [{ profileId: 'omp-v1', harnessId: 'omp' }, { profileId: 'pi-v3', harnessId: 'pi' }]) {
        const file = writeSession([
            { type: 'session', id: `s-${profile.harnessId}`, cwd: '/fixture' },
            row('m1', null, 'hello'),
            { ...assistantMsg('a1', { cacheWrite: 100 }), id: 'm2', parentId: 'm1', timestamp: '2026-07-01T10:00:00Z' },
        ]);
        const src = { file, ...profile };
        const check = (leaf, why) => {
            const actual = leaf ? SF.readSessionMessagesAtLeaf(src, leaf) : SF.readSessionMessages(src);
            const copy = path.join(tmpDir, `cold-${fileSeq++}.jsonl`);
            fs.copyFileSync(file, copy);
            const coldSrc = { file: copy, ...profile };
            assert.deepStrictEqual(actual, leaf ? SF.readSessionMessagesAtLeaf(coldSrc, leaf) : SF.readSessionMessages(coldSrc), `${profile.harnessId}: ${why}`);
            assert.deepStrictEqual(SF.readSessionMessages(src), SF.readSessionMessages(coldSrc), `${profile.harnessId}: ${why} (tip)`);
            return actual;
        };
        const base = check('m2', 'initial');
        fs.appendFileSync(file, [
            { type: 'custom', customType: 'tool_execution_start', id: 'm3', parentId: 'm2', data: {} },
            { type: 'mode_change', id: 'm4', parentId: 'm3', mode: 'normal' },
            row('m5', 'm4', 'step'),
            { type: 'compaction', id: 'm6', parentId: 'm5', summary: 'compact' },
            { ...assistantMsg('after-compact', { cacheRead: 90 }), id: 'm7', parentId: 'm6', timestamp: '2026-07-01T10:02:00Z' },
        ].map(line).join(''));
        assert.strictEqual(check('m7', 'append + compaction')[0], base[0]);
        fs.appendFileSync(file, line(row('b1', 'm2', 'branch')));
        check('b1', 'branch switch');
        const torn = line(row('b2', 'b1', 'partial'));
        fs.appendFileSync(file, torn.slice(0, -10));
        check(undefined, 'partial last line');
        fs.appendFileSync(file, torn.slice(-10));
        const done = check('b2', 'completed last line');
        fs.appendFileSync(file, line(row('b3', 'b2', 'resumed')));
        assert.strictEqual(check('b3', 'resumed')[0], done[0]);
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('hello', 'world'));
        check('b3', 'same-size rewrite');
        fs.writeFileSync(file, line({ type: 'session', id: `s-${profile.harnessId}`, cwd: '/fixture' }) + line(row('m1', null, 'hello')));
        check('m1', 'truncation');
    }
});
test('OMP entry tolerance renders async/interruption/unknown custom rows without leaking hidden state', () => {
    const file = path.join(__dirname, 'fixtures', 'omp-entry-tolerance.jsonl');
    const source = { file, profileId: 'omp-v1', profileVersion: 1, harnessId: 'omp' };
    const info = SF.getSessionInfo(source);
    assert.equal(info.name, 'OMP tolerance fixture');
    assert.equal(info.messageCount, 1, 'bookkeeping and custom entries do not inflate user-message counts');
    assert.equal(info.cwd, '/tmp/omp-tolerance');
    const messages = SF.readSessionMessages(source);
    assert.deepEqual(messages.map((message) => [message.role, message.customType]), [
        ['user', undefined],
        ['assistant', undefined],
        ['custom', 'interrupted-thinking'],
        ['custom', 'async-result'],
        ['custom', 'future-notice'],
    ]);
    assert.deepEqual((0, test_types_js_1.record)((0, test_types_js_1.present)(messages[1])).content, [], 'empty aborted assistant messages remain parseable');
    assert.deepEqual((0, test_types_js_1.record)((0, test_types_js_1.present)(messages[2])).content, [], 'interrupted reasoning is projected only as a marker');
    const jobs = (0, test_types_js_1.records)((0, test_types_js_1.record)((0, test_types_js_1.record)((0, test_types_js_1.present)(messages[3])).details).jobs);
    assert.equal((0, test_types_js_1.record)((0, test_types_js_1.present)(jobs[0])).jobId, 'bg_123');
    assert.equal((0, test_types_js_1.record)((0, test_types_js_1.present)(messages[4])).content, 'A future visible OMP notice', 'unknown visible custom types get a generic row');
    const search = SF.buildSearchTextFromContent(fs.readFileSync(file, 'utf8'));
    assert.ok(search.includes('background job bg_123'));
    assert.ok(search.includes('future visible omp notice'));
    assert.ok(!search.includes('private interrupted reasoning'));
    assert.ok(!search.includes('private internal state'));
    const stats = SF.getSessionStats(source);
    assert.equal(stats.userMessages, 1);
    assert.equal(stats.assistantMessages, 1, 'empty assistant is counted once; tolerance entries are not');
    assert.equal(stats.toolCalls, 0);
    assert.equal(stats.toolResults, 0);
});
test('readSessionMessages carries entry ids and assistant generation stats', () => {
    const file = writeSession([
        { type: 'session', cwd: '/x' },
        { type: 'message', id: 'u1', timestamp: '2026-07-01T10:00:00.000Z',
            message: { role: 'user', content: [{ type: 'text', text: 'q' }], timestamp: Date.parse('2026-07-01T10:00:00.000Z') } },
        // start = message.timestamp (ms epoch), end = entry timestamp → 5s.
        { type: 'message', id: 'a1', timestamp: '2026-07-01T10:00:05.000Z',
            message: { role: 'assistant', content: [{ type: 'text', text: 'ans' }],
                timestamp: Date.parse('2026-07-01T10:00:00.000Z'), usage: { output: 100 } } },
        // No message-level start timestamp — no duration, no absurd tok/s.
        { type: 'message', id: 'a2', timestamp: '2026-07-01T10:00:06.000Z',
            message: { role: 'assistant', content: [{ type: 'text', text: 'x' }], usage: { output: 10 } } },
    ]);
    const all = SF.readSessionMessages(file);
    assert.equal(all[0].id, 'u1');
    assert.equal(all[0].durationMs, undefined, 'user messages carry no generation stats');
    assert.equal(all[1].id, 'a1');
    assert.equal(all[1].durationMs, 5000);
    assert.equal(all[1].outputTokens, 100);
    assert.equal(all[2].durationMs, undefined, 'missing start timestamp yields no duration');
});
test('readSessionMessages shows a recorded turn error the harness did not persist', () => {
    const refusal = 'Refusal (cyber): This request triggered restrictions on violative cyber content.';
    const file = writeSession([
        { type: 'session', cwd: '/x' },
        { type: 'message', id: 'u1', parentId: null, timestamp: '2026-07-01T10:00:00.000Z',
            message: { role: 'user', content: [{ type: 'text', text: 'q' }] } },
        { type: 'custom', id: 'e1', parentId: 'u1', timestamp: '2026-07-01T10:00:03.000Z', customType: 'pi-dish-turn-error',
            data: { errorMessage: refusal, provider: 'anthropic', model: 'claude-opus-5-5', timestamp: Date.parse('2026-07-01T10:00:01.000Z') } },
        { type: 'custom', id: 'e2', parentId: 'e1', timestamp: '2026-07-01T10:00:04.000Z', customType: 'pi-dish-turn-error', data: {} },
    ]);
    const all = SF.readSessionMessages(file);
    assert.equal(all.length, 2, 'an entry without an error message is not a transcript row');
    assert.deepEqual(all[1], {
        id: 'e1', role: 'assistant', content: [], timestamp: Date.parse('2026-07-01T10:00:01.000Z'),
        model: 'claude-opus-5-5', provider: 'anthropic', errorMessage: refusal, stopReason: 'error',
    });
});
test('cache telemetry preserves retention, refreshes expiry, and counts hard misses', () => {
    const firstStart = Date.parse('2026-07-01T10:00:00.000Z');
    const secondStart = Date.parse('2026-07-01T10:10:00.000Z');
    const file = writeSession([
        { type: 'session', cwd: '/cache' },
        { type: 'model_change', provider: 'anthropic', modelId: 'claude-sonnet-4-5' },
        { type: 'message', timestamp: '2026-07-01T10:00:05.000Z', message: {
                role: 'assistant', api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-4-5',
                timestamp: firstStart, content: [], usage: { input: 20, cacheRead: 0, cacheWrite: 100, cacheWrite1h: 100 },
            } },
        { type: 'message', timestamp: '2026-07-01T10:10:05.000Z', message: {
                role: 'assistant', api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-4-5',
                timestamp: secondStart, content: [], usage: { input: 5, cacheRead: 90, cacheWrite: 10 },
            } },
    ]);
    const messages = SF.readSessionMessages(file);
    assert.equal((0, test_types_js_1.present)(messages[0].usage).cacheWrite1h, 100);
    assert.equal((0, test_types_js_1.present)(messages[0].cacheExpiry).retention, '1h');
    assert.equal((0, test_types_js_1.present)(messages[0].cacheExpiry).expiresAt, firstStart + 60 * 60_000);
    assert.equal((0, test_types_js_1.present)(messages[1].cacheExpiry).expiresAt, secondStart + 60 * 60_000, 'a cache hit carries the earlier retention policy forward');
    assert.equal(SF.getSessionStats(file).hardCacheMisses, 1, 'only a write with no cache reads is a provider-confirmed hard miss');
    assert.equal((0, test_types_js_1.present)(SF.getSessionInfo(file).cacheExpiry).expiresAt, secondStart + 60 * 60_000);
});
test('cache TTL policy supports built-in model slugs and live provider overrides', () => {
    const startedAt = Date.parse('2026-07-01T10:00:00.000Z');
    const deepseek = writeSession([
        { type: 'session', cwd: '/cache' },
        { type: 'message', message: {
                role: 'assistant', provider: 'opencode-go', model: 'deepseek-r1', timestamp: startedAt,
                content: [], usage: { input: 20, cacheWrite: 100 },
            } },
    ]);
    const builtIn = (0, test_types_js_1.present)(SF.readSessionMessages(deepseek)[0].cacheExpiry);
    assert.equal(builtIn.retention, '24h');
    assert.equal(builtIn.basis, 'minimum');
    const anthropic = writeSession([
        { type: 'session', cwd: '/cache' },
        { type: 'message', message: {
                role: 'assistant', provider: 'anthropic', model: 'claude-sonnet-4-5', timestamp: startedAt,
                content: [], usage: { input: 20, cacheWrite: 100 },
            } },
    ]);
    assert.equal((0, test_types_js_1.present)(SF.readSessionMessages(anthropic)[0].cacheExpiry).retention, '5m');
    fs.writeFileSync(dishSettingsFile, JSON.stringify({ cacheTtlOverrides: [
            { model: 'opencode-go/deepseek-*', ttl: '2d', basis: 'minimum' },
            { provider: 'opencode-go', ttl: '1h' },
            { provider: 'anthropic', ttl: '1h' },
            { provider: 'openai', ttl: '1h' },
            { provider: 'ignored', ttl: 'forever' },
        ] }) + '\n');
    assert.equal((0, test_types_js_1.present)(SF.readSessionMessages(deepseek)[0].cacheExpiry).retention, '2d', 'model override replaces the built-in without touching the session file');
    assert.equal((0, test_types_js_1.present)(SF.readSessionMessages(anthropic)[0].cacheExpiry).retention, '1h', 'provider override invalidates the cached projection');
    assert.equal((0, test_types_js_1.present)(SF.getSessionInfo(anthropic).cacheExpiry).expiresAt, startedAt + 60 * 60_000);
    fs.rmSync(dishSettingsFile);
});
test('google-antigravity Gemini sessions project ~5m cache warmth on implicit cache turns and mid-turn toolUse steps', () => {
    const t0 = Date.parse('2026-07-01T10:00:00.000Z');
    const t1 = Date.parse('2026-07-01T10:03:00.000Z');
    const file = writeSession([
        { type: 'session', cwd: '/agy' },
        { type: 'model_change', provider: 'google-antigravity', modelId: 'gemini-4-carbon' },
        { type: 'message', timestamp: '2026-07-01T10:00:05.000Z', message: {
                role: 'assistant', provider: 'google-antigravity', model: 'gemini-4-carbon', timestamp: t0,
                content: [], stopReason: 'stop', usage: { input: 18_000, output: 120, cacheRead: 0, cacheWrite: 0, totalTokens: 18_120 },
            } },
        { type: 'message', timestamp: '2026-07-01T10:03:05.000Z', message: {
                role: 'assistant', provider: 'google-antigravity', model: 'gemini-4-carbon', timestamp: t1,
                content: [{ type: 'toolCall', id: 'c1', name: 'bash', arguments: { command: 'ls' } }],
                stopReason: 'toolUse',
            } },
    ]);
    const messages = SF.readSessionMessages(file);
    assert.equal((0, test_types_js_1.present)(messages[0].cacheExpiry).retention, '~5m');
    assert.equal((0, test_types_js_1.present)(messages[0].cacheExpiry).basis, 'estimate');
    assert.equal((0, test_types_js_1.present)(messages[0].cacheExpiry).expiresAt, t0 + 5 * 60_000);
    const info = SF.getSessionInfo(file);
    assert.equal((0, test_types_js_1.present)(info.cacheExpiry).retention, '~5m');
    assert.equal((0, test_types_js_1.present)(info.cacheExpiry).expiresAt, t1 + 5 * 60_000, 'usage-less agy toolUse steps keep cache warmth refreshed mid-turn');
});
test('sanitizeUsage preserves missing and explicit-zero cost components', () => {
    assert.deepEqual(SF.sanitizeUsage({
        input: 12,
        cacheWrite1h: 8,
        providerRaw: 'private',
        cost: { total: 0.25, providerRaw: 99 },
    }), { input: 12, cacheWrite1h: 8, cost: { total: 0.25 } }, 'total-only data does not acquire zero components');
    assert.deepEqual(SF.sanitizeUsage({
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    }), {
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    }, 'explicit free pricing remains known numeric zero');
    assert.equal(SF.sanitizeUsage({ cost: { input: NaN } }), undefined, 'an empty sanitized cost object is omitted rather than implying availability');
});
test('readSessionMessages cache revalidates on append and survives LRU pressure', () => {
    const file = writeSession([userMsg('a')]);
    assert.equal(SF.readSessionMessages(file).length, 1);
    fs.appendFileSync(file, JSON.stringify(assistantMsg('b')) + '\n');
    assert.equal(SF.readSessionMessages(file).length, 2);
    // Push well past the LRU capacity, then re-read the first file.
    for (let i = 0; i < 8; i++)
        SF.readSessionMessages(writeSession([userMsg(`filler ${i}`)]));
    assert.equal(SF.readSessionMessages(file).length, 2, 'evicted entries re-parse correctly');
});
test('readSessionMessages follows the active tree path, not file order', () => {
    // A /tree branch: e3/e4 are abandoned, the last entry (pi's leaf on
    // reopen) anchors the new branch at e2 and carries the follow-up turn.
    const tmsg = (id, parentId, role, text) => ({
        type: 'message', id, parentId,
        message: { role, content: [{ type: 'text', text }] },
    });
    const file = writeSession([
        { type: 'session', version: 3, id: 'sess', cwd: '/p', timestamp: '2026-07-01T10:00:00.000Z' },
        tmsg('e1', null, 'user', 'first prompt'),
        tmsg('e2', 'e1', 'assistant', 'first answer'),
        tmsg('e3', 'e2', 'user', 'abandoned prompt'),
        tmsg('e4', 'e3', 'assistant', 'abandoned answer'),
        { type: 'branch_summary', id: 'bs1', parentId: 'e2', fromId: 'e2', summary: 'tried X' },
        tmsg('e5', 'bs1', 'user', 'retry prompt'),
    ]);
    const texts = SF.readSessionMessages(file).map(messageText);
    assert.deepEqual(texts, ['first prompt', 'first answer', 'tried X', 'retry prompt'], 'abandoned branch entries do not render; active path keeps file order');
});
test('readSessionMessagesAtLeaf follows a live leaf that is not the last JSONL entry', () => {
    const tmsg = (id, parentId, role, text) => ({
        type: 'message', id, parentId,
        message: { role, content: [{ type: 'text', text }] },
    });
    const file = writeSession([
        tmsg('e1', null, 'user', 'root'),
        tmsg('e2', 'e1', 'assistant', 'shared answer'),
        tmsg('e3', 'e2', 'user', 'abandoned prompt'),
        tmsg('e4', 'e3', 'assistant', 'physical tip'),
    ]);
    const selected = SF.readSessionMessagesAtLeaf(file, 'e2');
    assert.deepEqual(selected.map(messageText), ['root', 'shared answer']);
    assert.deepEqual(SF.readSessionMessages(file).map(messageText), ['root', 'shared answer', 'abandoned prompt', 'physical tip'], 'ordinary reads keep deriving the leaf from the physical file tip');
    assert.throws(() => SF.readSessionMessagesAtLeaf(file, 'missing'), /Session tree leaf not found: missing/);
});
test('large snapcompact archives are projected without retaining frame payloads', () => {
    const archiveMarker = 'snap-frame-marker-';
    const entries = [
        { type: 'session', version: 3, id: 'snap-session', cwd: '/p' },
        { type: 'message', id: 'u1', parentId: null, message: {
                role: 'user', content: [{ type: 'text', text: 'before snap' }],
            } },
        { type: 'message', id: 'a1', parentId: 'u1', message: {
                role: 'assistant', content: [{ type: 'text', text: 'before answer' }],
                usage: { input: 10, output: 2, cost: { total: 0.1 } },
            } },
        { type: 'compaction', id: 'c1', parentId: 'a1', timestamp: '2026-08-19T10:00:00.000Z',
            summary: 'snapcompact archive', shortSummary: 'snap archive',
            firstKeptEntryId: 'u1', tokensBefore: 150000,
            details: { kind: 'snapcompact' }, fromExtension: false,
            preserveData: { snapcompact: { frames: [{ data: archiveMarker + 'x'.repeat(70 * 1024) }] } } },
        { type: 'message', id: 'u2', parentId: 'c1', message: {
                role: 'user', content: [{ type: 'text', text: 'after snap' }],
            } },
    ];
    const content = entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n';
    const parsed = SF.parseSessionEntries(content);
    const compact = parsed.find((entry) => (0, test_types_js_1.record)(entry).type === 'compaction');
    assert.deepEqual(compact, {
        type: 'compaction', id: 'c1', parentId: 'a1', timestamp: '2026-08-19T10:00:00.000Z',
        summary: 'snapcompact archive', shortSummary: 'snap archive',
        firstKeptEntryId: 'u1', tokensBefore: 150000,
        details: { kind: 'snapcompact' }, fromExtension: false,
    }, 'all semantic compaction fields survive without retaining base64 archive frames');
    assert.ok(!JSON.stringify(parsed).includes(archiveMarker));
    const file = path.join(tmpDir, `session-${fileSeq++}.jsonl`);
    fs.writeFileSync(file, content);
    assert.deepEqual(SF.readSessionMessagesAtLeaf(file, 'u2').map(messageText), ['before snap', 'before answer', 'after snap']);
    assert.equal(SF.getSessionInfo(file).contextTokens, 0, 'the projected compaction still resets context');
    assert.equal(SF.getSessionStats(file).assistantMessages, 1, 'stats skip the archive and retain messages');
    assert.equal(SF.getSessionStats(file).compactions, 1, 'a projected large compaction record is still counted');
    assert.ok(!SF.buildSearchTextFromContent(content).includes(archiveMarker));
    const unusual = JSON.stringify({
        type: 'compaction', id: 'unusual', parentId: null,
        preserveData: { custom: archiveMarker + 'y'.repeat(70 * 1024) },
        summary: 'field serialized after preserveData', tokensBefore: 42,
    });
    const unusualCompact = (0, test_types_js_1.record)((0, test_types_js_1.present)(SF.parseSessionEntries(unusual)[0]));
    assert.equal(unusualCompact.summary, 'field serialized after preserveData');
    assert.ok(String((0, test_types_js_1.record)(unusualCompact.preserveData).custom).startsWith(archiveMarker), 'nonstandard field order falls back to full JSON parsing');
});
test('getSessionStats counts compaction entries', () => {
    const file = writeSession([
        { type: 'session', cwd: '/x' },
        userMsg('one'),
        assistantMsg('a'),
        { type: 'compaction', tokensBefore: 120000, summary: 'first' },
        userMsg('two'),
        assistantMsg('b'),
        { type: 'compaction', tokensBefore: 130000, summary: 'second' },
    ]);
    const stats = SF.getSessionStats(file);
    assert.equal(stats.compactions, 2);
    assert.equal(stats.userMessages, 2, 'compactions are not messages');
    assert.equal(SF.getSessionStats(writeSession([userMsg('none')])).compactions, 0);
});
test('readSessionMessages keeps every entry when the leaf is the last message', () => {
    const tmsg = (id, parentId, role, text) => ({
        type: 'message', id, parentId,
        message: { role, content: [{ type: 'text', text }] },
    });
    const file = writeSession([
        tmsg('e1', null, 'user', 'one'),
        tmsg('e2', 'e1', 'assistant', 'two'),
    ]);
    assert.equal(SF.readSessionMessages(file).length, 2);
});
test('readSessionMessages treats pre-tree files (no parentId) as linear', () => {
    // Legacy shorthand entries have ids but no tree data — nothing may be
    // dropped just because a parent chain cannot be built.
    const file = writeSession([
        { type: 'message', id: 'a1', message: { role: 'user', content: [{ type: 'text', text: 'one' }] } },
        { type: 'message', id: 'a2', message: { role: 'assistant', content: [{ type: 'text', text: 'two' }] } },
        userMsg('three'),
    ]);
    assert.equal(SF.readSessionMessages(file).length, 3);
});
test('buildSearchTextFromContent lowercases and caps message text', () => {
    const content = [
        userMsg('Find The NEEDLE here'),
        assistantMsg('HAYSTACK reply ' + 'x'.repeat(101_000)),
        { type: 'message', message: { role: 'toolResult', toolName: 'bash',
                content: [{ type: 'text', text: 'BUILD OUTPUT ' + 'r'.repeat(600) }] } },
        { type: 'custom_message', customType: 'session-message', content: 'Injected NOTE' },
        { type: 'custom_message', customType: 'internal', content: 'PRIVATE MARKER', display: false },
        'not json',
    ].map(e => typeof e === 'string' ? e : JSON.stringify(e)).join('\n') + '\n';
    const text = SF.buildSearchTextFromContent(content);
    assert.ok(text.includes('the needle'));
    assert.ok(text.includes('haystack'));
    assert.ok(text.includes('injected note'));
    // The 100K cap keeps the message's first 100_000 chars: the 15-char
    // "HAYSTACK reply " prefix plus 99_985 of the x's.
    assert.ok(text.includes('x'.repeat(99_985)), 'long pasted prose stays searchable');
    assert.ok(!text.includes('x'.repeat(99_986)), 'prose capped at 100k chars per message');
    assert.ok(text.includes('build output'));
    assert.ok(!text.includes('r'.repeat(501)), 'tool results stay capped at 500 chars');
    assert.ok(!text.includes('private marker'), 'non-transcript custom entries are excluded');
});
test('buildSearchTextFromContent indexes tool-call names and string args', () => {
    const content = [
        userMsg('start'),
        { type: 'message', message: { role: 'assistant', content: [
                    { type: 'toolCall', id: 't1', name: 'bash',
                        arguments: { command: 'grep RECALL_KEY lib/session-index.js' } },
                    { type: 'toolCall', id: 't2', name: 'edit',
                        arguments: { oldText: 'Q'.repeat(400), path: '/repo/DEEP-Needle.md', count: 3 } },
                ] } },
    ].map(e => JSON.stringify(e)).join('\n') + '\n';
    const text = SF.buildSearchTextFromContent(content);
    assert.ok(text.includes('grep recall_key lib/session-index.js'), 'bash command lines are indexed');
    assert.ok(text.includes('/repo/deep-needle.md'), 'path args outrank bulky args inside the per-call cap');
    assert.ok(!text.includes('q'.repeat(400)), 'the per-call cap truncated the bulky arg');
});
test('buildSearchTextFromContent bounds a whole session\'s text, keeping the newest', () => {
    const entries = [];
    for (let i = 0; i < 50; i++)
        entries.push(userMsg(`msg${i} ` + 'y'.repeat(99_000)));
    const content = entries.map(e => JSON.stringify(e)).join('\n') + '\n';
    const text = SF.buildSearchTextFromContent(content);
    assert.ok(text.length <= SF.SEARCH_TEXT_SESSION_CAP);
    assert.ok(text.includes('msg49'), 'the newest turns survive — they are the recall targets');
    assert.ok(!text.includes('msg0 '), 'overflow evicts the oldest text');
});
test('getSessionStats aggregates usage and revalidates on append', () => {
    const file = writeSession([
        { type: 'session', cwd: '/x' },
        userMsg('q'),
        { type: 'message', message: { role: 'assistant', content: [
                    { type: 'toolCall', id: 't1', name: 'Bash', arguments: {} },
                    { type: 'toolCall', id: 't2', name: 'Read', arguments: {} },
                ], usage: { input: 100, output: 50, cacheRead: 400, cacheWrite: 20, reasoning: 12,
                    cost: { input: 0.1, output: 0.3, cacheRead: 0.02, cacheWrite: 0.08, total: 0.5 } } } },
        { type: 'message', message: { role: 'toolResult', toolName: 'Bash', content: [] } },
        assistantMsg('done', { input: 10, output: 5,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }),
    ]);
    const stats = SF.getSessionStats(file);
    assert.deepEqual(stats.tokens, { input: 110, output: 55, cacheRead: 400, cacheWrite: 20 });
    assert.equal(stats.cost, 0.5);
    assert.deepEqual(stats.costs, { input: 0.1, output: 0.3, cacheRead: 0.02, cacheWrite: 0.08, total: 0.5 });
    assert.deepEqual(stats.costUnavailable, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 });
    assert.equal(stats.reasoningTokens, 12);
    assert.equal(stats.userMessages, 1);
    assert.equal(stats.assistantMessages, 2);
    assert.equal(stats.toolCalls, 2);
    assert.equal(stats.toolResults, 1);
    fs.appendFileSync(file, JSON.stringify(userMsg('another')) + '\n');
    assert.equal(SF.getSessionStats(file).userMessages, 2, 'size/mtime change invalidates');
});
test('getSessionStats preserves known component subtotals and unavailable counts', () => {
    const file = writeSession([
        assistantMsg('total only', { cost: { total: 0.4 } }),
        assistantMsg('partial', { cost: { input: 0.1, total: 0.2 } }),
        assistantMsg('explicit free', {
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        }),
    ]);
    const stats = SF.getSessionStats(file);
    assert.ok(Math.abs(stats.cost - 0.6) < 1e-9, 'a total remains known when every call reports total');
    assert.equal(stats.costs.input, 0.1);
    assert.equal(stats.costs.output, 0);
    assert.equal(stats.costs.cacheRead, 0);
    assert.equal(stats.costs.cacheWrite, 0);
    assert.ok(Math.abs(stats.costs.total - 0.6) < 1e-9);
    assert.deepEqual(stats.costUnavailable, {
        input: 1, output: 2, cacheRead: 2, cacheWrite: 2, total: 0,
    });
    fs.appendFileSync(file, JSON.stringify(assistantMsg('missing total', { cost: { input: 0.3 } })) + '\n');
    const mixed = SF.getSessionStats(file);
    assert.ok(Math.abs(mixed.costs.total - 0.6) < 1e-9, 'an unavailable call does not destroy the known subtotal');
    assert.equal(mixed.costUnavailable.total, 1);
});
test('getSessionStats sums generation time over measurable assistant messages only', () => {
    const file = writeSession([
        { type: 'message', timestamp: '2026-07-01T10:00:10.000Z', message: { role: 'assistant',
                content: [], timestamp: Date.parse('2026-07-01T10:00:00.000Z'), usage: { output: 200 } } },
        { type: 'message', timestamp: '2026-07-01T10:00:15.000Z', message: { role: 'assistant',
                content: [], timestamp: Date.parse('2026-07-01T10:00:10.000Z'), usage: { output: 100 } } },
        assistantMsg('no timing', { output: 50 }), // timestampless — excluded from both sums
    ]);
    const stats = SF.getSessionStats(file);
    assert.equal(stats.genMs, 15000);
    assert.equal(stats.genOutput, 300, 'unmeasurable output does not dilute the average');
    assert.equal(stats.tokens.output, 350, 'token totals still count everything');
    assert.deepEqual(stats.responseTiming, { measured: 2, medianMs: 7500, slowestMs: 10000 });
});
test('turnDurationMs pairs cumulative turn usage with multi-step LLM time without double counting per-step latencies', () => {
    const file = writeSession([
        { type: 'message', timestamp: '2026-07-01T10:00:10.000Z', message: { role: 'assistant',
                stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'c1', name: 'read', arguments: {} }],
                timestamp: Date.parse('2026-07-01T10:00:00.000Z') } },
        { type: 'message', timestamp: '2026-07-01T10:00:55.000Z', message: { role: 'assistant',
                stopReason: 'stop', content: [{ type: 'text', text: 'Done.' }],
                timestamp: Date.parse('2026-07-01T10:00:50.000Z'),
                turnDurationMs: 15000, usage: { output: 300 } } },
    ]);
    const messages = SF.readSessionMessages(file);
    assert.equal(messages[0].durationMs, 10000, 'intermediate step keeps its own step latency');
    assert.equal(messages[1].durationMs, 15000, 'closing message uses turnDurationMs so tok/s covers all 300 tokens (20 tok/s, not 60 tok/s)');
    const stats = SF.getSessionStats(file);
    assert.equal(stats.genMs, 15000, 'genMs counts the 15s turn once');
    assert.equal(stats.genOutput, 300);
    assert.deepEqual(stats.responseTiming, { measured: 2, medianMs: 7500, slowestMs: 10000 });
    const indexed = SF.buildIndexedUsageFromContent(fs.readFileSync(file, 'utf8'));
    assert.equal(indexed.total.measured, 2);
    assert.equal(indexed.total.durationMs, 15000, 'per-step durations sum to 15s without double counting');
});
test('TTFT, post-TTFT streaming speed, API wire family, and fast-tier counts project into session stats and indexed usage', () => {
    const file = writeSession([
        { type: 'service_tier_change', serviceTier: { anthropic: 'priority' } },
        { type: 'message', timestamp: '2026-07-01T10:00:10.000Z', message: {
                role: 'assistant', provider: 'anthropic', model: 'claude-sonnet-4-6', api: 'anthropic-messages',
                content: [], timestamp: Date.parse('2026-07-01T10:00:00.000Z'), ttft: 2000,
                usage: { input: 500, output: 400 },
            } },
        { type: 'service_tier_change', serviceTier: null },
        { type: 'message', timestamp: '2026-07-01T10:00:25.000Z', message: {
                role: 'assistant', provider: 'openai', model: 'gpt-5', api: 'openai-responses',
                content: [], timestamp: Date.parse('2026-07-01T10:00:10.000Z'), ttft: 5000,
                usage: { input: 300, output: 500 },
            } },
    ]);
    const messages = SF.readSessionMessages(file);
    assert.equal(messages[0].ttftMs, 2000);
    assert.equal(messages[0].streamMs, 8000);
    assert.equal(messages[1].ttftMs, 5000);
    assert.equal(messages[1].streamMs, 10000);
    const stats = SF.getSessionStats(file);
    assert.deepEqual(stats.ttftTiming, { measured: 2, medianMs: 3500, slowestMs: 5000 });
    assert.equal(stats.streamMs, 18000);
    assert.equal(stats.streamOutput, 900);
    assert.deepEqual(stats.providers, ['anthropic', 'openai']);
    assert.deepEqual(stats.apis, ['anthropic-messages', 'openai-responses']);
    assert.equal(stats.fastCalls, 1);
    const indexed = SF.buildIndexedUsageFromContent(fs.readFileSync(file, 'utf8'));
    assert.equal(indexed.total.ttftCount, 2);
    assert.equal(indexed.total.ttftMs, 7000);
    assert.equal(indexed.total.slowestTtftMs, 5000);
    assert.equal(indexed.total.streamMs, 18000);
    assert.equal(indexed.total.streamOutput, 900);
    assert.equal(indexed.total.genMs, 25000);
    assert.equal(indexed.total.genOutput, 900);
    assert.equal(indexed.total.fastCalls, 1);
    assert.deepEqual(indexed.models['anthropic/claude-sonnet-4-6'].apis, ['anthropic-messages']);
    assert.deepEqual(indexed.models['openai/gpt-5'].apis, ['openai-responses']);
});
test('an engaged fast tier prices turns by the reported tier cost, not the flat estimate', () => {
    // OMP's service_tier_change carries the per-family tier map /fast writes.
    // Under an engaged tier OMP scales its own persisted usage cost (the
    // multiplier is account-specific and never reaches `models --json`), so
    // pi-dish must prefer that reported cost; once the tier clears, the flat
    // catalog estimate outranks the same embedded cost again.
    const usage = { input: 100000, output: 10000 };
    const file = writeSession([
        { type: 'service_tier_change', serviceTier: { anthropic: 'priority' } },
        { type: 'message', message: { role: 'assistant', provider: 'anthropic', model: 'claude-tiered',
                content: [], usage: { ...usage, cost: { input: 1.2, output: 4.5, cacheRead: 0, cacheWrite: 0, total: 5.7 } } } },
        { type: 'service_tier_change', serviceTier: null },
        { type: 'message', message: { role: 'assistant', provider: 'anthropic', model: 'claude-tiered',
                content: [], usage: { ...usage, cost: { input: 1.2, output: 4.5, cacheRead: 0, cacheWrite: 0, total: 5.7 } } } },
    ]);
    const stats = SF.getSessionStats(file);
    // Flat estimate per turn: 100k×$3/M + 10k×$15/M = 0.45.
    assert.ok(Math.abs(stats.cost - (5.7 + 0.45)) < 1e-9, `tiered turn keeps its reported cost, cleared turn re-estimates: ${stats.cost}`);
    const indexed = SF.buildIndexedUsageFromEntries(SF.parseSessionEntries(fs.readFileSync(file, 'utf8')), { harnessId: 'pi' });
    assert.ok(Math.abs(indexed.total.costs.total - (5.7 + 0.45)) < 1e-9, 'usage view prices the same way');
    assert.equal(indexed.state?.serviceTier, undefined, 'a cleared tier does not persist into incremental state');
    const engaged = SF.buildIndexedUsageFromContent([{ type: 'service_tier_change', serviceTier: { anthropic: 'priority' } }].map(e => JSON.stringify(e)).join('\n') + '\n');
    assert.deepEqual(engaged.state?.serviceTier, { anthropic: 'priority' }, 'an engaged tier survives into the incremental-usage state');
});
test('indexed usage groups local days and model changes without retaining message content', () => {
    const content = [
        { type: 'session', cwd: '/workspace/alpha' },
        { type: 'model_change', provider: 'anthropic', modelId: 'fallback-model' },
        { type: 'message', timestamp: '2026-07-01T10:00:03.000Z', message: {
                role: 'assistant', content: [{ type: 'text', text: 'large text that is not indexed into usage' }],
                timestamp: Date.parse('2026-07-01T10:00:01.000Z'),
                usage: { input: 10, output: 4, reasoning: 2, cost: { output: 0.04, total: 0.04 } },
            } },
        { type: 'message', timestamp: '2026-07-02T11:00:05.000Z', message: {
                role: 'assistant', provider: 'openai', model: 'selected-router', responseModel: 'routed-model', content: [],
                timestamp: Date.parse('2026-07-02T11:00:01.000Z'),
                usage: { input: 20, output: 8, cacheRead: 30, cost: { input: 0.02, total: 0.08 } },
            } },
        { type: 'message', message: { role: 'assistant', content: [], usage: { output: 1, cost: { total: 0.01 } } } },
    ].map(e => JSON.stringify(e)).join('\n') + '\n';
    const usage = SF.buildIndexedUsageFromContent(content);
    assert.equal(usage.cwd, '/workspace/alpha');
    assert.equal(usage.total.calls, 3);
    assert.equal(usage.total.tokens.output, 13);
    assert.equal(usage.total.tokens.reasoning, 2);
    assert.equal(usage.total.costs.total, 0.13);
    assert.deepEqual(usage.total.costs, {
        input: 0.02, output: 0.04, cacheRead: 0, cacheWrite: 0, total: 0.13,
    });
    assert.deepEqual(usage.total.costUnavailable, {
        input: 2, output: 2, cacheRead: 3, cacheWrite: 3, total: 0,
    });
    assert.equal(usage.total.measured, 2);
    assert.equal(usage.total.durationMs, 6000);
    assert.equal(usage.total.slowestMs, 4000);
    assert.equal(usage.days['2026-07-01'].calls, 1);
    assert.equal(usage.days['2026-07-02'].calls, 1);
    assert.equal(usage.days.unknown.calls, 1);
    assert.equal(usage.models['anthropic/fallback-model'].calls, 2, 'model_change is the fallback');
    assert.equal(usage.models['openai/routed-model'].calls, 1, 'concrete response model overrides the selected model and fallback');
    assert.equal(usage.models['openai/selected-router'], undefined);
    assert.equal('content' in usage.total, false);
});
test('indexed usage keeps all-known and explicit-zero costs numeric', () => {
    const content = [
        assistantMsg('priced', { cost: { input: 0.1, output: 0.2, cacheRead: 0.03, cacheWrite: 0.04, total: 0.37 } }),
        assistantMsg('free', { cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }),
    ].map(e => JSON.stringify(e)).join('\n') + '\n';
    const usage = SF.buildIndexedUsageFromContent(content);
    assert.deepEqual(usage.total.costs, { input: 0.1, output: 0.2, cacheRead: 0.03, cacheWrite: 0.04, total: 0.37 });
    assert.deepEqual(usage.total.costUnavailable, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 });
});
test('indexed usage treats ZAI plan zeros as unpriced and drops empty failed retries', () => {
    const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
    const content = [
        { type: 'message', message: { role: 'assistant', provider: 'zai', model: 'glm-5.2',
                stopReason: 'stop', content: [], usage: { input: 400, output: 38, reasoning: 12,
                    totalTokens: 438, cost: zeroCost } } },
        { type: 'message', message: { role: 'assistant', provider: 'zai', model: 'glm-5.2-highspeed',
                stopReason: 'error', content: [], usage: { input: 0, output: 0, totalTokens: 0,
                    cost: zeroCost } } },
    ].map(e => JSON.stringify(e)).join('\n') + '\n';
    const usage = SF.buildIndexedUsageFromContent(content);
    assert.equal(usage.total.calls, 1, 'zero-token provider retries are not usage calls');
    assert.equal(usage.total.tokens.output, 38);
    assert.deepEqual(usage.total.costs, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 });
    assert.deepEqual(usage.total.costUnavailable, { input: 1, output: 1, cacheRead: 1, cacheWrite: 1, total: 1 });
    assert.equal(usage.models['zai/glm-5.2'].calls, 1);
    assert.equal(usage.models['zai/glm-5.2-highspeed'], undefined);
});
test('malformed raw counters contribute no tokens while retry and cost policies retain raw usage', () => {
    const entries = [
        { type: 'session', cwd: '/mixed' },
        { type: 'model_change', provider: 'test', modelId: 'selected' },
        { type: 'message', timestamp: '2026-07-01T10:00:02.000Z', message: {
                role: 'assistant', timestamp: Date.parse('2026-07-01T10:00:01.000Z'),
                content: [], stopReason: 'error', responseModel: 'billed',
                usage: { input: '8', output: { tokens: 9 }, cacheRead: null,
                    cacheWrite: 'nonfinite-counter', reasoning: [5], cost: { total: 0.5 } },
            } },
        { type: 'message', message: { role: 'assistant', content: [], stopReason: 'error',
                usage: { input: '7' } } },
        { type: 'message', message: { role: 'assistant', content: [], stopReason: 'error',
                usage: { input: null, output: false } } },
        { type: 'message', message: { role: 'assistant', content: [],
                usage: { input: -2.5, output: 1.25, cacheRead: 4, cacheWrite: -0.5, reasoning: 2.75 } } },
        { type: 'message', timestamp: '2026-07-01T10:00:05.000Z', message: {
                role: 'assistant', timestamp: Date.parse('2026-07-01T10:00:03.000Z'), content: [],
                usage: { input: 3, output: 2, cacheRead: 1, cacheWrite: 1, reasoning: 1 },
            } },
    ];
    const lines = entries.map(entry => JSON.stringify(entry).replace('"nonfinite-counter"', '1e309'));
    const file = path.join(tmpDir, `session-${fileSeq++}.jsonl`);
    fs.writeFileSync(file, lines.join('\n') + '\n');
    const stats = SF.getSessionStats(file);
    assert.deepEqual(stats.tokens, { input: 0.5, output: 3.25, cacheRead: 5, cacheWrite: 0.5 });
    assert.equal(stats.reasoningTokens, 3.75, 'finite fractional and negative amounts remain valid');
    assert.equal(stats.assistantMessages, 5, 'stats still count empty retries');
    assert.equal(stats.costs.total, 0.5, 'original reported cost survives malformed counters');
    assert.equal(stats.costUnavailable.total, 4);
    assert.equal(stats.genOutput, 2);
    assert.equal(stats.genMs, 3000, 'raw output truthiness still selects measured timing');
    const parsed = SF.parseSessionEntries(lines.join('\n'));
    const usage = SF.buildIndexedUsageFromEntries(parsed);
    assert.deepEqual(usage.total.tokens, { ...stats.tokens, reasoning: 3.75 });
    assert.equal(usage.total.calls, 4, 'raw coercible retry input still counts but contributes no amount');
    assert.equal(usage.total.costs.total, 0.5);
    assert.equal(usage.total.costUnavailable.total, 3);
    assert.equal(usage.models['test/billed'].calls, 1, 'response-model billing remains separate');
    const extended = SF.buildIndexedUsageFromEntries(SF.parseSessionEntries(lines.slice(0, 3).join('\n')));
    assert.strictEqual(SF.extendIndexedUsageFromEntries(extended, SF.parseSessionEntries(lines.slice(3).join('\n'))), extended, 'delta mutates the same borrowed usage');
    assert.deepEqual(extended, usage, 'full and delta projections use the same operand policy');
    const rawUsage = (0, test_types_js_1.record)((0, test_types_js_1.record)((0, test_types_js_1.present)(parsed[2])).message);
    const rawCounters = (0, test_types_js_1.record)(rawUsage.usage);
    assert.equal(rawCounters.input, '8', 'raw usage is not rewritten');
    assert.equal(rawCounters.cacheWrite, Infinity);
});
test('OMP chronology keeps billing continuity separate from display identity and retries', () => {
    const entries = [
        { type: 'session', cwd: '/chronology' },
        { type: 'model_change', model: 'provider/selected' },
        { type: 'message', message: { role: 'assistant', model: 'alias', responseModel: 'billed',
                content: [], usage: { output: 2, cost: { total: 0.5 } } } },
        { type: 'model_change', model: 'provider/' },
        { type: 'message', message: { role: 'assistant', content: [], usage: { output: 3 } } },
        { type: 'model_change', model: 42, modelId: 'display-only', provider: 7 },
        { type: 'message', message: { role: 'assistant', content: [], stopReason: 'error', usage: { output: 0 } } },
    ];
    const profile = { profileId: 'omp-v1', harnessId: 'omp' };
    const file = writeSession(entries);
    const messages = SF.readSessionMessages({ file, ...profile });
    assert.equal(messages[0].model, 'alias');
    assert.equal(messages[0].responseModel, 'billed');
    assert.equal(messages[1].model, undefined, 'chronology is not display identity');
    const stats = SF.getSessionStats({ file, ...profile });
    assert.equal(stats.assistantMessages, 3, 'stats count empty failed retries');
    const usage = SF.buildIndexedUsageFromEntries(entries, profile);
    assert.equal(usage.total.calls, 2);
    assert.equal((0, test_types_js_1.present)((0, test_types_js_1.present)(usage.models['provider/billed']).tokens).output, 2);
    assert.equal((0, test_types_js_1.present)((0, test_types_js_1.present)(usage.models['provider/selected']).tokens).output, 3);
    assert.deepEqual(usage.state, { provider: 'provider', model: 'selected' });
    const delta = SF.buildIndexedUsageFromEntries(entries.slice(0, 3), profile);
    SF.extendIndexedUsageFromEntries(delta, entries.slice(3), profile);
    assert.deepEqual(delta, usage);
});
test('session stats do not present ZAI Coding Plan usage as free', () => {
    const file = writeSession([
        { type: 'message', message: { role: 'assistant', provider: 'zai', model: 'glm-4.7',
                content: [], usage: { input: 387, output: 11, totalTokens: 398,
                    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } },
    ]);
    const stats = SF.getSessionStats(file);
    assert.equal(stats.cost, 0);
    assert.deepEqual(stats.costUnavailable, { input: 1, output: 1, cacheRead: 1, cacheWrite: 1, total: 1 });
});
test('readSessionCwd reads the header line without loading the file', () => {
    const file = writeSession([
        { type: 'session', cwd: '/home/user/proj' },
        userMsg('x'.repeat(50000)), // bulk that a full read would pay for
    ]);
    assert.equal(SF.readSessionCwd(file), '/home/user/proj');
    assert.equal(SF.readSessionCwd(path.join(tmpDir, 'missing.jsonl')), null);
    const noCwd = writeSession([userMsg('no header')]);
    assert.equal(SF.readSessionCwd(noCwd), null);
});
test('decodeDirToCwd reverses pi session-dir naming', () => {
    const { decodeDirToCwd } = require('../lib/session-catalog.js');
    assert.equal(decodeDirToCwd('--home-user-proj--'), '/home/user/proj');
    assert.equal(decodeDirToCwd('--home-user--'), '/home/user');
});
test('typed metadata accumulation narrows malformed known fields without promoting later headers', () => {
    const { sessionInfoFromEntries, extendSessionInfoFromEntries } = require('../lib/session-metadata.js');
    const entries = SF.parseSessionEntries([
        { type: 'session', id: 'first', cwd: '/valid', parentSession: '/parent' },
        { type: 'model_change', modelId: 'valid-model' },
        { type: 'session_info', name: 'valid-name' },
        { type: 'session', id: 'later', cwd: { bad: true }, parentSession: '/wrong' },
        { type: 'model_change', modelId: 42 },
        { type: 'session_info', name: ['bad'], sessionName: { bad: true } },
        { type: 'message', message: { role: 'assistant', usage: { totalTokens: '123' } } },
    ].map((entry) => JSON.stringify(entry)).join('\n'));
    const info = sessionInfoFromEntries(entries, new Date(0));
    assert.deepEqual(info, { model: 'valid-model', name: 'valid-name', messageCount: 0,
        contextTokens: 0, lastActivity: new Date(0), cwd: '/valid', sessionId: 'first', parentSession: '/parent', cacheExpiry: null });
    const delta = SF.parseSessionEntries(JSON.stringify({ type: 'session', id: 'delta-header', parentSession: '/delta' }));
    assert.strictEqual(extendSessionInfoFromEntries(info, delta, new Date(1000)), info);
    assert.equal(info.sessionId, 'first');
    assert.equal(info.parentSession, '/parent');
    assert.equal(info.lastActivity.getTime(), 1000);
});
test('omp prompt predictions: only the standing one of the active leaf, as one safe line', () => {
    const file = path.join(tmpDir, 'prediction.jsonl');
    const user = { type: 'message', id: 'u', parentId: null, message: { role: 'user', content: 'hi' } };
    const answer = { type: 'message', id: 'a', parentId: 'u', message: { role: 'assistant', content: [] } };
    const predicted = (reply, fields = {}, completion = {}) => ({
        type: 'model_usage', id: 'p', parentId: 'a', purpose: 'composer-prediction', stopReason: 'stop', completion: { reply, offered: true, ...completion }, ...fields
    });
    const read = (entries, leaf) => {
        fs.writeFileSync(file, [{ type: 'session', id: 's' }, user, answer, ...entries].map(entry => JSON.stringify(entry)).join('\n') + '\n');
        return SF.readPromptPrediction(file, leaf);
    };
    const text = (reply) => read([predicted(reply)])?.text;
    const standing = { id: 'p', text: 'run the tests' };
    assert.equal(read([]), null);
    assert.deepEqual(read([predicted('run the tests')]), standing);
    // A title request that ends later hangs off another branch and leaves the leaf alone.
    const title = { type: 'model_usage', id: 't', parentId: 'u', purpose: 'title-fork', activeLeafId: 'p' };
    assert.deepEqual(read([predicted('run the tests'), title]), standing);
    assert.deepEqual(read([predicted('run the tests'), { type: 'custom', id: 'c', parentId: 'p' }]), standing);
    assert.deepEqual(read([predicted('run the tests'), { type: 'custom_message', id: 'n', parentId: 'p', customType: 'stats', excludeFromContext: true }]), standing);
    // The first turn's title often lands while omp is predicting: the prediction then hangs beside it, off the answer.
    const titled = { type: 'title_change', id: 'c', parentId: 'a' }, besideTitle = predicted('run the tests', { activeLeafId: 'c' });
    assert.deepEqual(read([titled, besideTitle]), standing);
    assert.deepEqual(read([titled, besideTitle], 'c'), standing);
    assert.deepEqual(read([titled, besideTitle, { type: 'custom', id: 'd', parentId: 'c' }], 'd'), standing);
    assert.equal(read([titled, besideTitle], 'u'), null);
    assert.equal(read([titled, besideTitle, { type: 'message', id: 'u2', parentId: 'c', message: { role: 'user', content: 'no' } }]), null);
    // Made for the answer, but the active path has gone on to another one.
    assert.equal(read([{ type: 'message', id: 'a2', parentId: 'a', message: { role: 'assistant', content: [] } }, { ...titled, parentId: 'a2' }, besideTitle]), null);
    // Retired: a later message, a compaction, or omp's leaf moved away by /tree.
    assert.equal(read([predicted('run the tests'), { type: 'message', id: 'u2', parentId: 'p', message: { role: 'user', content: 'no' } }]), null);
    assert.equal(read([predicted('run the tests'), { type: 'compaction', id: 'k', parentId: 'p' }]), null);
    assert.equal(read([predicted('run the tests')], 'u'), null);
    assert.deepEqual(read([predicted('run the tests')], 'p'), standing);
    // Answered without an offer: the turn is settled, there is nothing to show.
    for (const declined of [predicted('NO_PREDICTION', {}, { offered: false }), predicted('run it', { stopReason: 'aborted' }), predicted(undefined)]) {
        assert.equal(read([declined], 'p')?.text, null);
    }
    assert.equal(text('NO_PREDICTION'), null);
    assert.equal(text('x'.repeat(500)), 'x'.repeat(500));
    assert.equal(text('x'.repeat(501)), null);
    assert.equal(text('use $$SEC_AB12$$ now'), null);
    assert.equal(text('"commit  and\tpush"'), 'commit and push');
    assert.equal(text('ok\u202e\u0007 \u{1f468}\u200d\u{1f469}'), 'ok \u{1f468}\u200d\u{1f469}');
    assert.equal(text('Options:\n1. commit it\n2. add a test'), 'commit it');
});
test('a transcript read stops at the size its stats recorded: a message appended during the read is not counted', () => {
    const file = path.join(tmpDir, 'appended-during-read.jsonl');
    const line = (entry) => JSON.stringify(entry) + '\n';
    fs.writeFileSync(file, line({ type: 'session', version: 3, id: 'appended', cwd: '/w', timestamp: '2026-11-22T00:00:00.000Z' })
        // Longer than one read chunk, so the read goes on after the append.
        + line({ type: 'message', id: 'big', parentId: null, timestamp: '2026-11-22T00:00:01.000Z', message: { role: 'user', content: 'x'.repeat(1_500_000) } })
        + line({ type: 'message', id: 'small', parentId: 'big', timestamp: '2026-11-22T00:00:02.000Z', message: { role: 'user', content: 'y' } }));
    const stats = fs.statSync(file);
    const readSync = fs.readSync;
    let reads = 0;
    fs.readSync = ((...args) => {
        const read = readSync(...args);
        if (++reads === 1)
            fs.appendFileSync(file, line({ type: 'message', id: 'late', parentId: 'small', timestamp: '2026-11-22T00:00:03.000Z', message: { role: 'user', content: 'z' } }));
        return read;
    });
    let ids = [];
    let endsNl = false;
    try {
        const read = SF.readSessionFileEntries(file, stats);
        ids = read.entries.map(entry => (0, test_types_js_1.record)(entry).id);
        endsNl = read.endsNl;
    }
    finally {
        fs.readSync = readSync;
    }
    assert.ok(reads > 1, 'the append came after the first chunk');
    assert.deepEqual(ids, ['appended', 'big', 'small']);
    assert.equal(endsNl, true);
});
test('pd-v5p6: OMP activeLeafId side entries preserve active messages, incremental extend, and search text', () => {
    const { sessionInfoFromEntries, extendSessionInfoFromEntries } = require('../lib/session-metadata.js');
    const line = (entry) => JSON.stringify(entry) + '\n';
    const ompProfile = { profileId: 'omp-v1', harnessId: 'omp' };
    const piProfile = { profileId: 'pi-v3', harnessId: 'pi' };
    const agyProfile = { profileId: 'acp-v1', harnessId: 'agy' };
    const u = (id, parentId, text, extra = {}) => ({ type: 'message', id, parentId, timestamp: '2026-12-24T10:00:00.000Z', message: { role: 'user', content: [{ type: 'text', text }] }, ...extra });
    const a = (id, parentId, text, extra = {}) => ({ type: 'message', id, parentId, timestamp: '2026-12-24T10:00:01.000Z', message: { role: 'assistant', provider: 'anthropic', model: 'claude-tiered', content: [{ type: 'text', text }], usage: { input: 10, output: 5, totalTokens: 15 } }, ...extra });
    const sideUsage = (id, parentId, activeLeafId, purpose = 'composer-prediction') => ({ type: 'model_usage', id, parentId, timestamp: '2026-12-24T10:00:02.000Z', purpose, activeLeafId });
    const sampling = (id, parentId, activeLeafId) => ({ type: 'sampling_change', id, parentId, timestamp: '2026-12-24T10:00:02.000Z', activeLeafId });
    // 1. Side entry last, in the middle, several in a row, followed by normal message;
    //    plus title_change, recap, and custom advancing leaf while side request was in flight;
    //    plus appendMessageToBranch (visible message with activeLeafId) and sampling_change.
    const file = path.join(tmpDir, 'pd-v5p6-omp-chain.jsonl');
    const ompSrc = { file, ...ompProfile };
    const base = [
        { type: 'session', version: 3, id: 'omp-chain', cwd: '/tmp' },
        u('u1', null, 'turn one question'),
        a('a1', 'u1', 'turn one answer'),
        { type: 'title_change', id: 'tc1', parentId: 'a1', title: 'Named session' },
    ];
    fs.writeFileSync(file, base.map(line).join(''));
    SF.resetCaches();
    const m0 = SF.readSessionMessages(ompSrc);
    assert.deepEqual(m0.map(m => m.id), ['u1', 'a1']);
    // Append side entry (prediction anchored to a1 while title_change moved leaf to tc1), plus sampling_change, plus off-branch message.
    const delta1 = [
        sideUsage('mu1', 'a1', 'tc1'),
        sampling('sc1', 'a1', 'tc1'),
        u('branch-msg', 'u1', 'off-branch note', { activeLeafId: 'tc1' }),
    ];
    fs.appendFileSync(file, delta1.map(line).join(''));
    const m1 = SF.readSessionMessages(ompSrc);
    assert.deepEqual(m1.map(m => m.id), ['u1', 'a1'], 'side entries at EOF must not hide messages or enter active stream');
    assert.strictEqual(m1[0], m0[0], 'same-leaf side entries must extend incrementally without full re-parse');
    assert.equal(SF.readSessionMessageById(ompSrc, 'branch-msg')?.id, 'branch-msg', 'off-branch appendMessageToBranch remains addressable by id');
    // Append recap + side entry, custom + several side entries in a row, then a normal user/assistant turn.
    const delta2 = [
        { type: 'recap', id: 'rc1', parentId: 'tc1' },
        sideUsage('mu2', 'a1', 'rc1', 'title'),
        { type: 'custom', id: 'cu1', parentId: 'rc1', customType: 'meta', data: {} },
        sideUsage('mu3', 'a1', 'cu1', 'task-label'),
        sideUsage('mu4', 'rc1', 'cu1', 'auto-thinking'),
        u('u2', 'cu1', 'turn two question'),
        a('a2', 'u2', 'turn two answer'),
        sideUsage('mu5', 'u2', 'a2'),
    ];
    fs.appendFileSync(file, delta2.map(line).join(''));
    const m2 = SF.readSessionMessages(ompSrc);
    assert.deepEqual(m2.map(m => m.id), ['u1', 'a1', 'u2', 'a2']);
    assert.strictEqual(m2[0], m0[0], 'title_change/recap/custom + side entries + normal messages extend incrementally');
    // Verify lagging leafOverride on extendMessages: on-chain leaf slices cleanly; side-entry leafOverride in the same delta falls back to full parse.
    fs.appendFileSync(file, [
        u('u3', 'a2', 'turn three'),
        sideUsage('mu6', 'a2', 'u3'),
        a('a3', 'u3', 'answer three'),
    ].map(line).join(''));
    const lagOnChain = SF.readSessionMessagesAtLeaf(ompSrc, 'u3');
    assert.deepEqual(lagOnChain.map(m => m.id), ['u1', 'a1', 'u2', 'a2', 'u3']);
    assert.strictEqual(lagOnChain[0], m0[0], 'lagging on-chain leaf slices extended cache');
    const lagSide = SF.readSessionMessagesAtLeaf(ompSrc, 'branch-msg');
    assert.deepEqual(lagSide.map(m => m.id), ['u1', 'branch-msg'], 'explicit side-entry leafOverride walks that side branch');
    // Re-warm at tip, then append a delta containing a side message and immediately ask for that side message as leafOverride.
    SF.readSessionMessages(ompSrc);
    fs.appendFileSync(file, [
        u('same-delta-side', 'u1', 'side in delta', { activeLeafId: 'a3' }),
        u('u4', 'a3', 'turn four'),
    ].map(line).join(''));
    assert.deepEqual(SF.readSessionMessagesAtLeaf(ompSrc, 'same-delta-side').map(m => m.id), ['u1', 'same-delta-side'], 'side-entry leafOverride in same delta must not slice active chain');
    // Cold vs incremental equality across messages, search text, info, and usage.
    const allEntries = SF.parseSessionEntries(fs.readFileSync(file, 'utf8'));
    SF.resetCaches();
    const coldMessages = SF.readSessionMessages(ompSrc);
    assert.deepEqual(coldMessages.map(m => m.id), ['u1', 'a1', 'u2', 'a2', 'u3', 'a3', 'u4']);
    const coldSearch = SF.buildSearchIndexFromEntries(allEntries, 'omp-v1');
    assert.equal(coldSearch.leafId, 'u4');
    assert.ok(coldSearch.text.includes('turn one answer') && coldSearch.text.includes('turn four'));
    assert.ok(!coldSearch.text.includes('off-branch note') && !coldSearch.text.includes('side in delta'), 'off-branch appendMessageToBranch text excluded from active search text');
    const split = base.length;
    const baseSearch = SF.buildSearchIndexFromEntries(allEntries.slice(0, split), 'omp-v1');
    const extSearch = SF.extendSearchIndexFromEntries(allEntries.slice(split), baseSearch.tree, baseSearch.leafId, 'omp-v1');
    assert.ok(extSearch, 'incremental search extension succeeds across side entries');
    assert.equal(extSearch.leafId, coldSearch.leafId);
    assert.equal([baseSearch.text, extSearch.text].filter(Boolean).join(' '), coldSearch.text);
    const coldInfo = sessionInfoFromEntries(allEntries, new Date(1000), ompSrc);
    const incInfo = sessionInfoFromEntries(allEntries.slice(0, split), new Date(0), ompSrc);
    extendSessionInfoFromEntries(incInfo, allEntries.slice(split), new Date(1000), ompSrc);
    assert.deepEqual(incInfo, coldInfo);
    const coldUsage = SF.buildIndexedUsageFromEntries(allEntries, ompSrc);
    const incUsage = SF.buildIndexedUsageFromEntries(allEntries.slice(0, split), ompSrc);
    SF.extendIndexedUsageFromEntries(incUsage, allEntries.slice(split), ompSrc);
    assert.deepEqual(incUsage, coldUsage);
    // 2. OMP activeLeafId edge cases: null, unknown, abandoned branch move, later entry, real branch.
    const edgeFile = path.join(tmpDir, 'pd-v5p6-omp-edges.jsonl');
    const edgeSrc = { file: edgeFile, ...ompProfile };
    const writeAndRead = (entries) => {
        SF.resetCaches();
        fs.writeFileSync(edgeFile, entries.map(line).join(''));
        return {
            ids: SF.readSessionMessages(edgeSrc).map(m => m.id),
            search: SF.buildSearchIndexFromEntries(entries, 'omp-v1'),
        };
    };
    // activeLeafId: null -> empty active branch (0 messages, empty search text); new root entry recovers.
    const nullLeaf = writeAndRead([u('u1', null, 'first'), sideUsage('mu1', 'u1', null)]);
    assert.deepEqual(nullLeaf.ids, []);
    assert.equal(nullLeaf.search.tree, true);
    assert.equal(nullLeaf.search.leafId, null);
    assert.equal(nullLeaf.search.text, '');
    fs.appendFileSync(edgeFile, line(u('u2', null, 'restarted root')));
    assert.deepEqual(SF.readSessionMessages(edgeSrc).map(m => m.id), ['u2']);
    assert.deepEqual(SF.extendSearchIndexFromEntries([u('u2', null, 'restarted root')], true, null, 'omp-v1'), { text: 'restarted root', tree: true, leafId: 'u2' });
    // activeLeafId unknown -> falls back to lastOwnLeafId (or null/empty if none).
    const unknownWithOwn = writeAndRead([u('u1', null, 'keep'), a('a1', 'u1', 'still here'), sideUsage('mu1', 'u1', 'missing-id')]);
    assert.deepEqual(unknownWithOwn.ids, ['u1', 'a1']);
    assert.equal(unknownWithOwn.search.leafId, 'a1');
    const unknownOnly = writeAndRead([sideUsage('mu1', null, 'missing-id')]);
    assert.deepEqual(unknownOnly.ids, []);
    assert.equal(unknownOnly.search.leafId, null);
    // activeLeafId pointing to an earlier/abandoned branch -> real move (bails out of incremental extend).
    const abandonedEntries = [
        u('root', null, 'root'),
        a('b1', 'root', 'branch one'),
        a('b2', 'root', 'branch two'),
    ];
    const beforeMove = writeAndRead(abandonedEntries);
    assert.deepEqual(beforeMove.ids, ['root', 'b2']);
    const moveEntry = sideUsage('mu-move', 'b2', 'b1');
    fs.appendFileSync(edgeFile, line(moveEntry));
    const afterMove = SF.readSessionMessages(edgeSrc);
    assert.deepEqual(afterMove.map(m => m.id), ['root', 'b1'], 'activeLeafId move switches to abandoned branch b1');
    assert.equal(SF.extendSearchIndexFromEntries([moveEntry], true, 'b2', 'omp-v1'), null, 'activeLeafId move triggers full search re-index');
    const moveSearch = SF.buildSearchIndexFromEntries([...abandonedEntries, moveEntry], 'omp-v1');
    assert.equal(moveSearch.leafId, 'b1');
    assert.ok(moveSearch.text.includes('branch one') && !moveSearch.text.includes('branch two'));
    // activeLeafId pointing to a later entry: absent falls back to lastOwnLeafId; present later advances normally.
    const laterEntries = [u('u1', null, 'start'), sideUsage('mu-later', 'u1', 'u2'), u('u2', 'u1', 'arrived')];
    const withLater = writeAndRead(laterEntries);
    assert.deepEqual(withLater.ids, ['u1', 'u2']);
    assert.equal(withLater.search.leafId, 'u2');
    // Real branch (no activeLeafId) still behaves as a branch and rejects incremental search extend.
    const realBranch = writeAndRead([u('root', null, 'root'), a('b1', 'root', 'first'), a('b2', 'root', 'second')]);
    assert.deepEqual(realBranch.ids, ['root', 'b2']);
    assert.equal(SF.extendSearchIndexFromEntries([a('b2', 'root', 'second')], true, 'b1', 'omp-v1'), null);
    // Side entry missing parentId (undefined) in extendMessages must bail to full parse (pre-tree linear), matching cold activeTree.
    const noParentBefore = SF.readSessionMessages(edgeSrc);
    assert.deepEqual(noParentBefore.map(m => m.id), ['root', 'b2']);
    fs.appendFileSync(edgeFile, line({ type: 'message', id: 'side-no-parent', activeLeafId: 'b2', message: { role: 'user', content: [{ type: 'text', text: 'pre-tree trigger' }] } }));
    const noParentAfter = SF.readSessionMessages(edgeSrc);
    assert.deepEqual(noParentAfter.map(m => m.id), ['root', 'b1', 'b2', 'side-no-parent'], 'side entry without parentId must trigger full pre-tree parse rather than incrementally skipping');
    SF.resetCaches();
    assert.deepEqual(SF.readSessionMessages(edgeSrc).map(m => m.id), noParentAfter.map(m => m.id));
    // 3. Non-OMP profiles (pi, agy) ignore activeLeafId and remain completely unchanged.
    const piFile = path.join(tmpDir, 'pd-v5p6-pi-unchanged.jsonl');
    const piEntries = [
        { type: 'session', version: 3, id: 'pi-s', cwd: '/tmp' },
        u('u1', null, 'pi root'),
        a('a1', 'u1', 'pi answer'),
        sideUsage('mu1', 'u1', 'a1'),
    ];
    fs.writeFileSync(piFile, piEntries.map(line).join(''));
    for (const prof of [piProfile, agyProfile]) {
        SF.resetCaches();
        assert.deepEqual(SF.readSessionMessages({ file: piFile, ...prof }).map(m => m.id), ['u1'], `${prof.profileId} must treat last entry as leaf, ignoring OMP activeLeafId`);
        const piSearch = SF.buildSearchIndexFromEntries(piEntries, prof.profileId);
        assert.equal(piSearch.leafId, 'mu1');
        assert.equal(SF.extendSearchIndexFromEntries([sideUsage('mu1', 'u1', 'a1')], true, 'a1', prof.profileId), null);
    }
});
test('search indexing and in-session search strip trailing <vault-attachments> from user messages without losing user prose', () => {
    const { appendVaultAttachmentsContext } = require('../lib/helper-refs.js');
    const attached = appendVaultAttachmentsContext('can i start playing while u set it up?', [
        { item: 'bw-secret-1', name: 'fleet-sudo-desktop', fields: ['password'] },
    ]);
    const unclosed = 'Explain <vault-attachments>\nwhy unclosed prose stays searchable';
    const assistantMention = 'The <vault-attachments>\nblock is documented here\n</vault-attachments>';
    const entries = [
        { type: 'session', version: 3, id: 'vault-search-test', cwd: '/tmp' },
        { type: 'message', id: 'u1', parentId: null, message: { role: 'user', content: [{ type: 'text', text: attached }] } },
        { type: 'message', id: 'u2', parentId: 'u1', message: { role: 'user', content: [{ type: 'text', text: unclosed }] } },
        { type: 'message', id: 'a1', parentId: 'u2', message: { role: 'assistant', content: [{ type: 'text', text: assistantMention }] } },
    ];
    const file = writeSession(entries.slice(1));
    const { texts } = SF.readSessionSearchText(file);
    assert.equal(texts[0], 'can i start playing while u set it up?');
    assert.ok(!texts[0].includes('fleet-sudo-desktop'));
    assert.ok(!texts[0].includes('vault-attachments'));
    assert.equal(texts[1], unclosed.toLowerCase());
    assert.equal(texts[2], assistantMention.toLowerCase());
    const slice = SF.messageSearchSlice(entries[1]);
    assert.equal(slice?.text, 'can i start playing while u set it up?');
    const fullText = SF.buildSearchTextFromContent(entries.map(e => JSON.stringify(e)).join('\n') + '\n');
    assert.ok(fullText.includes('can i start playing while u set it up?'));
    assert.ok(!fullText.includes('fleet-sudo-desktop'));
    assert.ok(!fullText.includes('pre-approved'));
    assert.ok(fullText.includes('why unclosed prose stays searchable'));
});
