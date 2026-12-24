// Generated test/tool from test/session-offset-index.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * Differential fuzzer and guard tests for lib/session-offset-index.js.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const cache_lifetime_js_1 = require("../lib/cache-lifetime.js");
const transcript_catchup_js_1 = require("../lib/transcript-catchup.js");
const session_read_handlers_js_1 = require("../lib/session-read-handlers.js");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-oi-'));
test.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
process.env.HOME = tmpDir;
fs.mkdirSync(path.join(tmpDir, '.pi', 'dish', 'pricing'), { recursive: true });
// Seed both pi and omp snapshots so fire-and-forget refreshHarnessPricing() in handler tests never races later assertions.
for (const harness of ['pi', 'omp']) {
    fs.writeFileSync(path.join(tmpDir, '.pi', 'dish', 'pricing', `${harness}.json`), JSON.stringify({
        updatedAt: Date.now(),
        models: [{ provider: 'anthropic', id: 'claude-tiered', cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } }],
    }) + '\n');
}
const SF = require('../lib/session-files.js');
const OI = require('../lib/session-offset-index.js');
function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
function makeSource(file, omp) {
    return omp
        ? { file, profileId: 'omp-v1', profileVersion: 1, harnessId: 'omp' }
        : { file, profileId: 'pi-v3', profileVersion: 1, harnessId: 'pi' };
}
function jline(entry) {
    return JSON.stringify(entry) + '\n';
}
async function assertFullParity(src, leafIds, lookupIds) {
    for (const leafId of leafIds) {
        const ref = leafId === undefined ? SF.readSessionMessages(src) : SF.readSessionMessagesAtLeaf(src, leafId);
        for (const opts of [
            { limit: 15 },
            { limit: 12, before: Math.max(0, Math.floor(ref.length / 2)) },
            { limit: 5, before: 0 },
            { limit: 50, after: Math.max(0, ref.length - 40), tailLimit: 7, collectEchoes: true },
            { limit: 50, after: Math.max(0, ref.length - 1), tailLimit: 5, collectEchoes: false },
        ]) {
            const got = await OI.readSessionPageAsync(src, { ...opts, leafId });
            assert.equal(got.totalMessages, ref.length);
            let startIdx, endIdx;
            let expectedCatchup;
            if (opts.after != null) {
                startIdx = Math.max(0, opts.after + 1);
                endIdx = ref.length - 1;
                if (opts.tailLimit != null && opts.tailLimit > 0) {
                    const aid = ref[opts.after]?.id;
                    expectedCatchup = { afterId: typeof aid === 'string' ? aid : null };
                    const first = ref.length - Math.min(300, opts.tailLimit);
                    if (first > startIdx) {
                        expectedCatchup.skipped = (0, transcript_catchup_js_1.catchupEffects)(ref, startIdx, first, !!opts.collectEchoes);
                        startIdx = first;
                    }
                }
            }
            else if (opts.before != null) {
                endIdx = opts.before - 1;
                startIdx = Math.max(0, endIdx - opts.limit + 1);
            }
            else {
                endIdx = ref.length - 1;
                startIdx = Math.max(0, endIdx - opts.limit + 1);
            }
            const expectedSlice = startIdx <= endIdx && ref.length > 0 ? ref.slice(startIdx, endIdx + 1) : [];
            assert.equal(got.startIdx, startIdx);
            assert.equal(got.endIdx, endIdx);
            assert.deepEqual(got.pageMessages, expectedSlice);
            assert.deepEqual(got.catchup, expectedCatchup);
            if (got.sparseTaskEntries) {
                const refPairs = (0, session_read_handlers_js_1.pairTaskCallsInMemory)(ref);
                const sparsePairs = (0, session_read_handlers_js_1.pairTaskCallsInMemory)(ref.map((m, i) => got.sparseTaskEntries.find(e => e.msgIdx === i)?.msg ?? { role: 'user', content: [] }));
                for (let i = startIdx; i <= endIdx; i++) {
                    for (const [k, v] of refPairs)
                        if (k.startsWith(`${i}:`))
                            assert.equal(sparsePairs.get(k), v);
                }
            }
        }
    }
    const tipRef = SF.readSessionMessages(src);
    assert.equal(OI.getCachedOffsetMessageCount(src), tipRef.length);
    for (const id of lookupIds) {
        assert.deepEqual(await OI.readSessionMessageByIdAsync(src, id), SF.readSessionMessageById(src, id));
    }
    assert.deepEqual(await OI.readSessionMessageByIdAsync(src, '999999', 0), tipRef[0] ?? null);
    const hasText = (m) => {
        if (m.role !== 'assistant')
            return false;
        if (typeof m.content === 'string')
            return m.content.trim().length > 0;
        return Array.isArray(m.content) && m.content.some(p => typeof p === 'object' && p !== null
            && p.type === 'text' && typeof p.text === 'string'
            && p.text.trim().length > 0);
    };
    const expectedLastAsst = [...tipRef].reverse().find(hasText) ?? null;
    assert.deepEqual(await OI.readLastAssistantMessageAsync(src), expectedLastAsst);
}
test('differential fuzzer: omp-v1 and pi-v3 parity across checkpoints, chunks, branches, compactions, rewrites and torn lines', async () => {
    for (const omp of [true, false]) {
        SF.resetCaches();
        const rng = mulberry32(omp ? 0xC0FFEE1 : 0xBEEF2);
        const file = path.join(tmpDir, `fuzz-${omp ? 'omp' : 'pi'}.jsonl`);
        const src = makeSource(file, omp);
        let seq = 0, ts = Date.parse('2026-12-01T00:00:00.000Z');
        const allIds = [];
        let tip = null;
        const nextTs = () => new Date((ts += 45_000)).toISOString();
        const mkEntry = (parent, forcedKind) => {
            const id = `e${++seq}`, kind = forcedKind ?? Math.floor(rng() * 12);
            const t = nextTs();
            let obj;
            if (kind === 0) {
                obj = { type: 'message', id, parentId: parent, timestamp: t, message: { role: 'user', content: [{ type: 'text', text: `prompt 雪🚀 ${seq}` }] } };
            }
            else if (kind === 1) {
                const hasTask = seq % 19 === 0, hasMood = seq % 23 === 0;
                const content = [{ type: 'text', text: `reply ${seq}` }];
                if (hasTask)
                    content.push({ type: 'toolCall', id: `tc_${seq}`, name: 'task', arguments: { prompt: 'sub' } });
                if (hasMood)
                    content.push({ type: 'toolCall', id: `md_${seq}`, name: 'set_mood', arguments: { description: `mood-${seq}`, kaomoji: ':-)' } });
                obj = {
                    type: 'message', id, parentId: parent, timestamp: t,
                    message: { role: 'assistant', provider: 'anthropic', model: 'claude-tiered', content,
                        usage: { input: 200, output: 50, cacheRead: 1000, cacheWrite: 300, totalTokens: 1550 } },
                };
            }
            else if (kind === 2) {
                // Bulky >512B toolResult triggers TOOL_RESULT_FAST_RE; task toolResult must NOT bypass taskNodes.
                const isTask = seq % 13 === 0;
                const pad = '雪'.repeat(240) + '🚀'.repeat(40);
                obj = {
                    type: 'message', id, parentId: parent, timestamp: t,
                    message: { role: 'toolResult', toolCallId: `tc_${seq - 1}`, toolName: isTask ? 'task' : 'bash',
                        content: [{ type: 'text', text: `out ${seq} ${pad}` }],
                        ...(isTask ? { details: { results: [{ id: `agent_${seq}` }] } } : {}) },
                };
            }
            else if (kind === 3) {
                obj = omp
                    ? { type: 'model_change', id, parentId: parent, timestamp: t, model: seq % 2 ? 'anthropic/claude-tiered' : 'openai/gpt-5' }
                    : { type: 'model_change', id, parentId: parent, timestamp: t, provider: 'anthropic', modelId: 'claude-tiered' };
            }
            else if (kind === 4) {
                obj = { type: 'service_tier_change', id, parentId: parent, timestamp: t, serviceTier: seq % 2 ? { anthropic: 'priority' } : null };
            }
            else if (kind === 5) {
                // Include a >64 KiB snapcompact preserveData compaction on seq % 3 === 0.
                obj = { type: 'compaction', id, parentId: parent, timestamp: t, summary: `sum ${seq}`,
                    ...(seq % 3 === 0 ? { preserveData: { blob: 'A'.repeat(70_000) } } : {}) };
            }
            else if (kind === 6) {
                obj = { type: 'custom_message', id, parentId: parent, timestamp: t, customType: 'session-message', content: `echo ${seq}` };
            }
            else if (kind === 7) {
                obj = { type: 'custom_message', id, parentId: parent, timestamp: t, customType: 'interrupted-thinking', details: { reason: 'esc' } };
            }
            else if (kind === 8) {
                obj = { type: 'custom_message', id, parentId: parent, timestamp: t, customType: 'note', display: seq % 2 === 0, content: [{ type: 'text', text: `c${seq}` }] };
            }
            else if (kind === 9) {
                obj = { type: 'custom', id, parentId: parent, timestamp: t, customType: 'pi-dish-turn-error', data: { errorMessage: `err ${seq}`, model: 'claude-tiered', provider: 'anthropic' } };
            }
            else if (kind === 10) {
                obj = { type: 'branch_summary', id, parentId: parent, timestamp: t, summary: `branch ${seq}` };
            }
            else {
                obj = { type: 'message', id, parentId: parent, timestamp: t, message: { role: 'custom', display: false, content: 'hidden' } };
            }
            allIds.push(id);
            tip = id;
            return jline(obj);
        };
        // Build >540 KiB initial file with multi-byte UTF-8 straddling the 512 KiB READ_CHUNK_BYTES edge and >256 entries.
        const lines = [jline({ type: 'session', version: 3, id: `s-${omp}`, cwd: '/tmp', timestamp: nextTs() })];
        let bytes = Buffer.byteLength(lines[0]);
        while (seq < 320 || bytes < 530 * 1024) {
            const parent = seq > 60 && seq % 70 === 0 ? allIds[Math.floor(rng() * (allIds.length - 5))] : tip;
            const l = mkEntry(parent, seq === 120 ? 5 : undefined);
            lines.push(l);
            bytes += Buffer.byteLength(l);
            if (seq === 150)
                lines.push('{malformed json line\n');
        }
        // Place multi-byte UTF-8 characters directly across the exact 512 KiB chunk boundary.
        const prefix = lines.join('');
        const preLen = Buffer.byteLength(prefix);
        const chunkEdge = Math.ceil(preLen / (512 * 1024)) * 512 * 1024;
        const fillerNeed = Math.max(0, chunkEdge - preLen - 120);
        const straddle = jline({
            type: 'message', id: `e${++seq}`, parentId: tip, timestamp: nextTs(),
            message: { role: 'user', content: [{ type: 'text', text: 'a'.repeat(fillerNeed) + '雪🚀雪🚀雪🚀'.repeat(25) }] },
        });
        allIds.push(`e${seq}`);
        tip = `e${seq}`;
        fs.writeFileSync(file, prefix + straddle);
        const branchLeaf = allIds[40];
        const abandonedId = allIds[65];
        const laggingLeaf = allIds[allIds.length - 4];
        await assertFullParity(src, [undefined, tip, laggingLeaf, branchLeaf, null], [tip, abandonedId, allIds[0], 'missing']);
        // Guard: branch switches and lagging-leaf reads must NOT rebuild the index.
        assert.equal(OI.offsetIndexMetrics().builds, 1);
        // Linear appends extend incrementally without rebuilding.
        let extra = '';
        for (let i = 0; i < 12; i++)
            extra += mkEntry(tip);
        fs.appendFileSync(file, extra);
        await assertFullParity(src, [undefined, allIds[allIds.length - 2], branchLeaf], [tip, abandonedId]);
        assert.equal(OI.offsetIndexMetrics().builds, 1);
        // Reused off-branch id + branch append in delta: still extends and matches full parse.
        const reusedLine = jline({
            type: 'message', id: abandonedId, parentId: branchLeaf, timestamp: nextTs(),
            message: { role: 'user', content: [{ type: 'text', text: 'reused-branch' }] },
        });
        tip = abandonedId;
        fs.appendFileSync(file, reusedLine);
        await assertFullParity(src, [undefined, branchLeaf, laggingLeaf], [abandonedId, tip]);
        assert.equal(OI.offsetIndexMetrics().builds, 1);
        // Learned cache-expiry drift is reprojected fresh on read without rebuilding.
        (0, cache_lifetime_js_1.observeCacheLifetimeFromEntries)([
            { type: 'message', timestamp: nextTs(), message: { role: 'assistant', provider: 'anthropic', model: 'claude-tiered',
                    usage: { input: 100, output: 10, cacheWrite: 500, cacheRead: 0 } } },
            { type: 'message', timestamp: new Date(ts + 3_600_000).toISOString(), message: { role: 'assistant', provider: 'anthropic', model: 'claude-tiered',
                    usage: { input: 100, output: 10, cacheRead: 500, cacheWrite: 0 } } },
        ], file, src.profileId);
        await assertFullParity(src, [undefined], [tip]);
        // Torn last line (no trailing newline), then completed line.
        const tornEntry = jline({ type: 'message', id: `e${++seq}`, parentId: tip, timestamp: nextTs(), message: { role: 'user', content: 'completed' } });
        const splitAt = Math.floor(tornEntry.length / 2);
        fs.appendFileSync(file, tornEntry.slice(0, splitAt));
        await assertFullParity(src, [undefined], [tip]);
        fs.appendFileSync(file, tornEntry.slice(splitAt));
        allIds.push(`e${seq}`);
        tip = `e${seq}`;
        await assertFullParity(src, [undefined], [tip]);
        // Same-size rewrite, truncation, and inode swap each discard the stale index and match full parse.
        const curBuf = fs.readFileSync(file);
        const sameSize = Buffer.from(curBuf);
        const idxPrompt = sameSize.indexOf('prompt ');
        assert.ok(idxPrompt > 0);
        sameSize.write('PROMPT ', idxPrompt);
        fs.writeFileSync(file, sameSize);
        await assertFullParity(src, [undefined], [allIds[0], tip]);
        const truncLines = curBuf.toString('utf8').split('\n').slice(0, 60).join('\n') + '\n';
        fs.writeFileSync(file, truncLines);
        await assertFullParity(src, [undefined], [allIds[0]]);
        const swapTmp = `${file}.swap`;
        fs.writeFileSync(swapTmp, curBuf);
        fs.renameSync(swapTmp, file);
        await assertFullParity(src, [undefined, branchLeaf], [tip, abandonedId]);
    }
});
test('pre-tree files, unknown leaf errors, bulky task toolResult guard, and agy-brain exclusion', async () => {
    SF.resetCaches();
    const prevMin = process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES;
    process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES = '0';
    try {
        // agy-brain is never an offset-index candidate.
        const agyFile = path.join(tmpDir, 'agy.jsonl');
        fs.writeFileSync(agyFile, jline({ type: 'message', id: 'a1', parentId: null, message: { role: 'user', content: 'x' } }));
        assert.equal(OI.isOffsetIndexCandidate({ file: agyFile, profileId: 'agy-brain-v1', profileVersion: 1, harnessId: 'agy' }), false);
        // Pre-tree linear file (no parentId): leafOverride is ignored like activeTree.
        const preFile = path.join(tmpDir, 'pretree.jsonl');
        fs.writeFileSync(preFile, [
            jline({ type: 'message', id: 'p1', message: { role: 'user', content: 'one' } }),
            jline({ type: 'message', id: 'p2', message: { role: 'assistant', content: [{ type: 'text', text: 'two' }] } }),
        ].join(''));
        const preSrc = makeSource(preFile, false);
        const prePage = await OI.readSessionPageAsync(preSrc, { limit: 10, leafId: 'nonexistent' });
        assert.deepEqual(prePage.pageMessages, SF.readSessionMessagesAtLeaf(preSrc, 'nonexistent'));
        // Guard: bulky (>512B) task toolResult must NOT be fast-skipped past taskNodes.
        const taskFile = path.join(tmpDir, 'bulky-task.jsonl');
        fs.writeFileSync(taskFile, [
            jline({ type: 'session', version: 3, id: 't1', cwd: '/tmp' }),
            jline({ type: 'message', id: 'c1', parentId: null, message: { role: 'assistant', content: [{ type: 'toolCall', id: 'call_1', name: 'task', arguments: {} }] } }),
            jline({ type: 'message', id: 'r1', parentId: 'c1', message: { role: 'toolResult', toolCallId: 'call_1', toolName: 'task',
                    content: [{ type: 'text', text: 'x'.repeat(900) }], details: { results: [{ id: 'sub_1' }] } } }),
        ].join(''));
        const taskSrc = makeSource(taskFile, true);
        const taskPage = await OI.readSessionPageAsync(taskSrc, { limit: 1, before: 1 });
        assert.equal(taskPage.sparseTaskEntries?.length, 2, 'bulky task toolResult must stay indexed in taskNodes');
        await assert.rejects(() => OI.readSessionPageAsync(taskSrc, { limit: 10, leafId: 'no-such-leaf' }), /Session tree leaf not found/);
    }
    finally {
        if (prevMin === undefined)
            delete process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES;
        else
            process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES = prevMin;
    }
});
test('coalescing, serialization, failed-build recovery, abort cancellation, busy appends, mid-build rewrite guard, and cache bounds', async () => {
    SF.resetCaches();
    const makeBig = (name, n) => {
        const f = path.join(tmpDir, name);
        let out = jline({ type: 'session', version: 3, id: name, cwd: '/tmp' });
        let prev = null;
        const pad = 'z'.repeat(1200);
        for (let i = 1; i <= n; i++) {
            const id = `m${i}`;
            out += jline({ type: 'message', id, parentId: prev, message: { role: i % 2 ? 'user' : 'toolResult', toolName: 'bash', content: [{ type: 'text', text: pad }] } });
            prev = id;
        }
        fs.writeFileSync(f, out);
        return { file: f, lastId: `m${n}` };
    };
    // 1. Coalescing: 8 concurrent cold opens trigger exactly 1 build and match full parse.
    const f1 = makeBig('coal-1.jsonl', 700);
    const src1 = makeSource(f1.file, true);
    const results = await Promise.all(Array.from({ length: 8 }, () => OI.readSessionPageAsync(src1, { limit: 10 })));
    assert.equal(OI.offsetIndexMetrics().builds, 1);
    assert.equal(OI.offsetIndexMetrics().inFlight, 0);
    const ref1 = SF.readSessionMessages(src1);
    for (const r of results)
        assert.deepEqual(r.pageMessages, ref1.slice(-10));
    // 2. Serialization across two distinct files + AbortSignal cancellation without leaking waiters.
    SF.resetCaches();
    const f2 = makeBig('coal-2.jsonl', 900);
    const src2 = makeSource(f2.file, true);
    const ac = new AbortController();
    const fdFile = new Map();
    const scanOrder = [];
    const origOpen = fs.openSync, origClose = fs.closeSync, origRead = fs.readSync;
    fs.openSync = ((...args) => {
        const fd = Reflect.apply(origOpen, fs, args);
        if (args[0] === f1.file || args[0] === f2.file)
            fdFile.set(fd, args[0]);
        return fd;
    });
    fs.closeSync = ((fd) => { fdFile.delete(fd); return origClose(fd); });
    fs.readSync = ((...args) => {
        const file = fdFile.get(args[0]);
        if (file && typeof args[3] === 'number' && args[3] > 64 * 1024) {
            scanOrder.push(file);
            // Force scanRange to hit its 6ms yield budget so an unserialized sibling would interleave.
            if (args[4] === 0) {
                const end = Date.now() + 8;
                while (Date.now() < end) { }
            }
        }
        return Reflect.apply(origRead, fs, args);
    });
    try {
        const pAborted = OI.readSessionPageAsync(src1, { limit: 5, signal: ac.signal });
        const pSibling = OI.readSessionPageAsync(src1, { limit: 5 });
        const pSecond = OI.readSessionPageAsync(src2, { limit: 5 });
        ac.abort();
        await assert.rejects(() => pAborted, (e) => e instanceof Error && e.name === 'AbortError');
        const [sibRes, secRes] = await Promise.all([pSibling, pSecond]);
        assert.equal(sibRes.totalMessages, 700);
        assert.equal(secRes.totalMessages, 900);
        assert.equal(OI.offsetIndexMetrics().inFlight, 0);
        let transitions = 0;
        for (let i = 1; i < scanOrder.length; i++)
            if (scanOrder[i] !== scanOrder[i - 1])
                transitions++;
        assert.ok(scanOrder.length >= 4 && transitions === 1, `expected serialized builds without interleaving, got ${scanOrder.length} reads, ${transitions} switches`);
    }
    finally {
        fs.openSync = origOpen;
        fs.closeSync = origClose;
        fs.readSync = origRead;
    }
    // 3. Failed build rejects all waiters cleanly and recovers on subsequent call.
    const missingFile = path.join(tmpDir, 'transient-missing.jsonl');
    const missingSrc = makeSource(missingFile, true);
    await Promise.all([
        assert.rejects(() => OI.readSessionPageAsync(missingSrc, { limit: 5 })),
        assert.rejects(() => OI.readSessionPageAsync(missingSrc, { limit: 5 })),
    ]);
    assert.equal(OI.offsetIndexMetrics().inFlight, 0);
    fs.writeFileSync(missingFile, jline({ type: 'message', id: 'ok1', parentId: null, message: { role: 'user', content: 'recovered' } }));
    const rec = await OI.readSessionPageAsync(missingSrc, { limit: 5 });
    assert.equal(rec.totalMessages, 1);
    // 4. Busy appends during first build finish cleanly and extend without rebuilding.
    SF.resetCaches();
    const busy = makeBig('busy.jsonl', 1200);
    const busySrc = makeSource(busy.file, true);
    let busyId = 1200, prevId = busy.lastId;
    const origReadSync = fs.readSync;
    let injected = 0;
    fs.readSync = ((...args) => {
        const n = Reflect.apply(origReadSync, fs, args);
        if (injected < 3 && typeof args[4] === 'number' && args[4] >= 512 * 1024) {
            injected++;
            const id = `m${++busyId}`;
            fs.appendFileSync(busy.file, jline({ type: 'message', id, parentId: prevId, message: { role: 'user', content: 'live' } }));
            prevId = id;
        }
        return n;
    });
    try {
        const page = await OI.readSessionPageAsync(busySrc, { limit: 10 });
        assert.ok(injected > 0, 'append landed during scan');
        assert.equal(page.totalMessages, busyId);
        assert.equal(OI.offsetIndexMetrics().builds, 1);
    }
    finally {
        fs.readSync = origReadSync;
    }
    // 5. Prefix rewrite + append during build is rejected by before/after digest guard and retried cleanly.
    SF.resetCaches();
    const rew = makeBig('rewrite-mid.jsonl', 900);
    const rewSrc = makeSource(rew.file, true);
    let rewrote = false;
    fs.readSync = ((...args) => {
        const n = Reflect.apply(origReadSync, fs, args);
        if (!rewrote && args[3] === 512 * 1024 && args[4] === 512 * 1024) {
            rewrote = true;
            const buf = fs.readFileSync(rew.file);
            const pos = buf.indexOf('rewrite-mid.jsonl');
            assert.ok(pos > 0);
            const fd = fs.openSync(rew.file, 'r+');
            try {
                fs.writeSync(fd, Buffer.from('REWRITE-MID.JSONL'), 0, 17, pos);
            }
            finally {
                fs.closeSync(fd);
            }
            fs.appendFileSync(rew.file, jline({ type: 'message', id: 'm901', parentId: rew.lastId, message: { role: 'user', content: 'after-rew' } }));
        }
        return n;
    });
    try {
        const afterRew = await OI.readSessionPageAsync(rewSrc, { limit: 10 });
        assert.equal(rewrote, true);
        assert.equal(OI.offsetIndexMetrics().builds, 2, 'mid-build prefix rewrite must force a clean retry');
        assert.deepEqual(afterRew.pageMessages, SF.readSessionMessages(rewSrc).slice(-10));
    }
    finally {
        fs.readSync = origReadSync;
    }
    // 6. Byte-budget eviction bounds cachedFiles under PI_DISH_OFFSET_INDEX_MAX_BYTES.
    SF.resetCaches();
    const prevMax = process.env.PI_DISH_OFFSET_INDEX_MAX_BYTES;
    process.env.PI_DISH_OFFSET_INDEX_MAX_BYTES = '250000';
    try {
        await OI.readSessionPageAsync(src1, { limit: 5 });
        await OI.readSessionPageAsync(src2, { limit: 5 });
        await OI.readSessionPageAsync(rewSrc, { limit: 5 });
        assert.ok(OI.offsetIndexMetrics().cachedFiles <= 2, 'byte cap must evict older offset indexes');
    }
    finally {
        if (prevMax === undefined)
            delete process.env.PI_DISH_OFFSET_INDEX_MAX_BYTES;
        else
            process.env.PI_DISH_OFFSET_INDEX_MAX_BYTES = prevMax;
    }
});
test('review findings 3-6, 9-10 and mutation guards: unhandledRejection, stale rewrite, preview scan-back, joined torn line, catchup join, abandoned queue, prefix extend, fd close, yields, cache limits and threshold', async () => {
    const makeSized = (name, n, padLen = 1200) => {
        const f = path.join(tmpDir, name);
        let out = jline({ type: 'session', version: 3, id: name, cwd: '/tmp' });
        let prev = null;
        const pad = 'q'.repeat(padLen);
        for (let i = 1; i <= n; i++) {
            const id = `r${i}`;
            out += jline({ type: 'message', id, parentId: prev, message: { role: i % 2 ? 'user' : 'toolResult', toolName: 'bash', content: [{ type: 'text', text: `${id}:${pad}` }] } });
            prev = id;
        }
        fs.writeFileSync(f, out);
        return { file: f, lastId: `r${n}` };
    };
    // Finding 3: build failing after its sole waiter aborted must never emit unhandledRejection.
    SF.resetCaches();
    const crashFile = makeSized('f3-crash.jsonl', 900);
    const crashSrc = makeSource(crashFile.file, true);
    const unhandled = [];
    const onUnhandled = (err) => unhandled.push(err);
    process.on('unhandledRejection', onUnhandled);
    const ac3 = new AbortController();
    const origRead = fs.readSync;
    fs.readSync = ((...args) => {
        if (args[3] === 512 * 1024 && args[4] === 0) {
            const end = Date.now() + 8;
            while (Date.now() < end) { }
            setImmediate(() => { ac3.abort(); fs.rmSync(crashFile.file, { force: true }); });
        }
        return Reflect.apply(origRead, fs, args);
    });
    try {
        await assert.rejects(() => OI.readSessionPageAsync(crashSrc, { limit: 5, signal: ac3.signal }), /Request aborted/);
        await new Promise(r => setTimeout(r, 40));
        assert.equal(unhandled.length, 0, 'abandoned failing build must not raise unhandledRejection');
        assert.equal(OI.offsetIndexMetrics().inFlight, 0);
    }
    finally {
        fs.readSync = origRead;
        process.off('unhandledRejection', onUnhandled);
    }
    // Finding 4: in-place rewrite to a larger size mid-read must retry cleanly (never drop rows), and error if persistent.
    SF.resetCaches();
    const rewBig = makeSized('f4-inplace.jsonl', 40, 100);
    const rewBigSrc = makeSource(rewBig.file, true);
    await OI.readSessionPageAsync(rewBigSrc, { limit: 10 }); // warm index
    let shifted = false;
    fs.readSync = ((...args) => {
        if (!shifted && typeof args[4] === 'number' && args[4] > 0 && typeof args[3] === 'number' && args[3] < 4096) {
            shifted = true;
            // Rewrite same inode in place to a LARGER size with shifted offsets & different ids.
            let grown = jline({ type: 'session', version: 3, id: 'f4-inplace-shifted-header', cwd: '/tmp/shifted' });
            let prev = null;
            for (let i = 1; i <= 50; i++) {
                const id = `s${i}`;
                grown += jline({ type: 'message', id, parentId: prev, message: { role: 'user', content: [{ type: 'text', text: `shifted-${i}-${'X'.repeat(140)}` }] } });
                prev = id;
            }
            const fd = fs.openSync(rewBig.file, 'r+');
            try {
                fs.writeSync(fd, grown, 0, 'utf8');
            }
            finally {
                fs.closeSync(fd);
            }
        }
        return Reflect.apply(origRead, fs, args);
    });
    try {
        const page = await OI.readSessionPageAsync(rewBigSrc, { limit: 20 });
        assert.equal(shifted, true);
        assert.equal(page.totalMessages, 50);
        assert.equal(page.pageMessages.length, 20, 'never return a silently truncated page');
        assert.deepEqual(page.pageMessages, SF.readSessionMessages(rewBigSrc).slice(-20));
    }
    finally {
        fs.readSync = origRead;
    }
    // Persistent mid-read corruption across all 3 attempts throws rather than returning partial rows.
    let persistCount = 0;
    fs.readSync = ((...args) => {
        if (typeof args[4] === 'number' && args[4] > 0 && typeof args[3] === 'number' && args[3] < 500) {
            persistCount++;
            return 0; // force short read on every materialize attempt without breaking anchoredDigest
        }
        return Reflect.apply(origRead, fs, args);
    });
    try {
        await assert.rejects(() => OI.readSessionPageAsync(rewBigSrc, { limit: 5 }), /Transcript changed during indexed read/);
        assert.ok(persistCount >= 3);
    }
    finally {
        fs.readSync = origRead;
    }
    // Finding 5: readLastAssistantMessageAsync scans back past tool-only / thinking-only / error assistant rows (bounded at 64).
    SF.resetCaches();
    const prevFile = path.join(tmpDir, 'f5-preview.jsonl');
    const prevSrc = makeSource(prevFile, true);
    fs.writeFileSync(prevFile, [
        jline({ type: 'session', version: 3, id: 'f5', cwd: '/tmp' }),
        jline({ type: 'message', id: 'a1', parentId: null, message: { role: 'assistant', content: [{ type: 'text', text: 'Real summary text' }] } }),
        jline({ type: 'message', id: 'a2', parentId: 'a1', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'tc1', name: 'bash', arguments: {} }] } }),
        jline({ type: 'message', id: 'a3', parentId: 'a2', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm' }] } }),
        jline({ type: 'custom', id: 'a4', parentId: 'a3', customType: 'pi-dish-turn-error', data: { errorMessage: 'aborted' } }),
    ].join(''));
    const previewMsg = await OI.readLastAssistantMessageAsync(prevSrc);
    assert.equal(previewMsg?.id, 'a1');
    // Bound: >64 non-text trailing assistant rows stops scanning cleanly and returns null.
    let tailOnly = '';
    let lp = 'a4';
    for (let i = 0; i < 66; i++) {
        const id = `nt${i}`;
        tailOnly += jline({ type: 'message', id, parentId: lp, message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'quiet' }] } });
        lp = id;
    }
    fs.appendFileSync(prevFile, tailOnly);
    assert.equal(await OI.readLastAssistantMessageAsync(prevSrc), null);
    // Finding 6: torn >512B toolResult line joined to another entry on the active branch must fall back to slow parse and be skipped.
    SF.resetCaches();
    const tornJoinFile = path.join(tmpDir, 'f6-joined.jsonl');
    const tornJoinSrc = makeSource(tornJoinFile, true);
    const tornPrefix = `{"type":"message","id":"t1","parentId":"u1","message":{"role":"toolResult","toolCallId":"c1","toolName":"bash","content":"${'a'.repeat(600)}`;
    const joinedNext = JSON.stringify({ type: 'message', id: 't2', parentId: 't1', message: { role: 'user', content: 'glued' } });
    fs.writeFileSync(tornJoinFile, [
        jline({ type: 'session', version: 3, id: 'f6', cwd: '/tmp' }),
        jline({ type: 'message', id: 'u1', parentId: null, message: { role: 'user', content: 'first' } }),
        `${tornPrefix}${joinedNext}\n`,
        jline({ type: 'message', id: 'u2', parentId: 't1', message: { role: 'user', content: 'second' } }),
    ].join(''));
    const ref6 = SF.readSessionMessages(tornJoinSrc);
    const got6 = await OI.readSessionPageAsync(tornJoinSrc, { limit: 10 });
    assert.equal(ref6.length, 1);
    assert.equal(got6.totalMessages, 1);
    assert.deepEqual(got6.pageMessages, ref6);
    // Finding 9: waiter joining a warm-index large extend behind entryStats.size refreshes once more.
    SF.resetCaches();
    const f9 = makeSized('f9-join.jsonl', 20, 120);
    const src9 = makeSource(f9.file, true);
    await OI.readSessionPageAsync(src9, { limit: 5 });
    const initSize9 = fs.statSync(f9.file).size;
    let bigDelta9 = '', prev9 = f9.lastId;
    for (let i = 21; i <= 620; i++) {
        const id = `r${i}`;
        bigDelta9 += jline({ type: 'message', id, parentId: prev9, message: { role: 'toolResult', toolCallId: `c${i}`, toolName: 'bash', content: [{ type: 'text', text: 'q'.repeat(1200) }] } });
        prev9 = id;
    }
    fs.appendFileSync(f9.file, bigDelta9);
    let pLate;
    let appended9 = false;
    fs.readSync = ((...args) => {
        const n = Reflect.apply(origRead, fs, args);
        if (!appended9 && args[3] === 512 * 1024 && args[4] === initSize9) {
            const end = Date.now() + 8;
            while (Date.now() < end) { }
            appended9 = true;
            fs.appendFileSync(f9.file, jline({ type: 'message', id: 'r621', parentId: prev9, message: { role: 'user', content: 'joined-late' } }));
            pLate = OI.readSessionPageAsync(src9, { limit: 5 });
        }
        return n;
    });
    try {
        await OI.readSessionPageAsync(src9, { limit: 5 });
        assert.equal(appended9, true);
        const resB = await pLate;
        assert.equal(resB.totalMessages, 621);
        assert.equal(resB.pageMessages.at(-1)?.id, 'r621');
    }
    finally {
        fs.readSync = origRead;
    }
    // Finding 10: queued build with no waiters left is skipped without reading disk; late joiner never strands.
    SF.resetCaches();
    const qA = makeSized('f10-a.jsonl', 900);
    const qB = makeSized('f10-b.jsonl', 900);
    const qC = makeSized('f10-c.jsonl', 900);
    const srcA = makeSource(qA.file, true), srcB = makeSource(qB.file, true), srcC = makeSource(qC.file, true);
    const acB = new AbortController(), acC = new AbortController();
    fs.readSync = ((...args) => {
        if (args[3] === 512 * 1024 && args[4] === 0) {
            const end = Date.now() + 8;
            while (Date.now() < end) { }
        }
        return Reflect.apply(origRead, fs, args);
    });
    try {
        const pA = OI.readSessionPageAsync(srcA, { limit: 5 });
        const pB = OI.readSessionPageAsync(srcB, { limit: 5, signal: acB.signal });
        const pC1 = OI.readSessionPageAsync(srcC, { limit: 5, signal: acC.signal });
        const pC2 = OI.readSessionPageAsync(srcC, { limit: 5 }); // joins C before A finishes
        acB.abort(); // B now has 0 waiters -> must be skipped!
        acC.abort(); // C still has pC2 -> must NOT be skipped!
        await assert.rejects(() => pB, /Request aborted/);
        await assert.rejects(() => pC1, /Request aborted/);
        const [rA, rC] = await Promise.all([pA, pC2]);
        assert.equal(rA.totalMessages, 900);
        assert.equal(rC.totalMessages, 900);
        assert.equal(OI.offsetIndexMetrics().builds, 2, 'abandoned B must be skipped while A and C build');
        // Subsequent reader for B after skip must succeed cleanly.
        const rBAfter = await OI.readSessionPageAsync(srcB, { limit: 5 });
        assert.equal(rBAfter.totalMessages, 900);
        assert.equal(OI.offsetIndexMetrics().builds, 3);
    }
    finally {
        fs.readSync = origRead;
    }
    // Mutation guard: prefix check when extending (grow file + mutate earlier prefix on same inode -> MUST rebuild, not extend).
    SF.resetCaches();
    const extFile = makeSized('m-prefix-ext.jsonl', 20, 120);
    const extSrc = makeSource(extFile.file, true);
    await OI.readSessionPageAsync(extSrc, { limit: 5 });
    assert.equal(OI.offsetIndexMetrics().builds, 1);
    const extBuf = fs.readFileSync(extFile.file);
    const pPos = extBuf.indexOf('r1:');
    assert.ok(pPos > 0);
    const wfd = fs.openSync(extFile.file, 'r+');
    try {
        fs.writeSync(wfd, Buffer.from('R1:'), 0, 3, pPos);
    }
    finally {
        fs.closeSync(wfd);
    }
    fs.appendFileSync(extFile.file, jline({ type: 'message', id: 'r21', parentId: extFile.lastId, message: { role: 'user', content: 'tail' } }));
    const afterExtMut = await OI.readSessionPageAsync(extSrc, { limit: 5, before: 5 });
    assert.equal(OI.offsetIndexMetrics().builds, 2, 'mutated prefix during growth must reject extend and rebuild');
    assert.deepEqual(afterExtMut.pageMessages, SF.readSessionMessages(extSrc).slice(0, 5));
    // Mutation guards: pre-read & post-read stale checks + fd leak check (every opened fd is closed).
    SF.resetCaches();
    const fdFile = makeSized('m-fd-stale.jsonl', 30, 80);
    const fdSrc = makeSource(fdFile.file, true);
    await OI.readSessionPageAsync(fdSrc, { limit: 5 });
    const openFds = new Set();
    const origOpen = fs.openSync, origClose = fs.closeSync;
    let preSwapDone = false, postSwapDone = false;
    fs.openSync = ((...args) => {
        if (!preSwapDone && args[0] === fdFile.file && args[1] === 'r') {
            preSwapDone = true;
            // Swap inode right before openFd opens it (pre-read stale check).
            const tmp = `${fdFile.file}.pre`;
            fs.writeFileSync(tmp, fs.readFileSync(fdFile.file) + jline({ type: 'message', id: 'r31', parentId: fdFile.lastId, message: { role: 'user', content: 'pre' } }));
            fs.renameSync(tmp, fdFile.file);
        }
        const fd = Reflect.apply(origOpen, fs, args);
        if (args[0] === fdFile.file)
            openFds.add(fd);
        return fd;
    });
    fs.closeSync = ((fd) => { openFds.delete(fd); return origClose(fd); });
    try {
        const rPre = await OI.readSessionPageAsync(fdSrc, { limit: 5 });
        assert.equal(rPre.totalMessages, 31);
        assert.equal(openFds.size, 0, 'all fds closed after pre-read stale retry');
    }
    finally {
        fs.openSync = origOpen;
        fs.closeSync = origClose;
    }
    // Post-read stale check: swap inode AFTER materialize reads the row, before withValidatedRead returns.
    fs.openSync = ((...args) => {
        const fd = Reflect.apply(origOpen, fs, args);
        if (args[0] === fdFile.file)
            openFds.add(fd);
        return fd;
    });
    fs.closeSync = ((fd) => { openFds.delete(fd); return origClose(fd); });
    fs.readSync = ((...args) => {
        const n = Reflect.apply(origRead, fs, args);
        if (!postSwapDone && openFds.has(args[0]) && typeof args[3] === 'number' && args[3] < 4096) {
            postSwapDone = true;
            const tmp = `${fdFile.file}.post`;
            fs.writeFileSync(tmp, fs.readFileSync(fdFile.file) + jline({ type: 'message', id: 'r32', parentId: 'r31', message: { role: 'user', content: 'post' } }));
            fs.renameSync(tmp, fdFile.file);
        }
        return n;
    });
    try {
        const rPost = await OI.readSessionPageAsync(fdSrc, { limit: 1 });
        assert.equal(postSwapDone, true);
        assert.equal(rPost.totalMessages, 32);
        assert.equal(openFds.size, 0, 'all fds closed after post-read stale retry');
    }
    finally {
        fs.openSync = origOpen;
        fs.closeSync = origClose;
        fs.readSync = origRead;
    }
    // Mutation guard: yielding during BOTH scans and materializeNodes reads.
    SF.resetCaches();
    const yFile = makeSized('m-yield.jsonl', 900);
    const ySrc = makeSource(yFile.file, true);
    let scanTicks = 0, readTicks = 0;
    let spinOnRead = false;
    fs.readSync = ((...args) => {
        if (!spinOnRead && args[3] === 512 * 1024 && args[4] === 0) {
            const end = Date.now() + 8;
            while (Date.now() < end) { }
        }
        if (spinOnRead && typeof args[3] === 'number' && args[3] < 4096) {
            const end = Date.now() + 4;
            while (Date.now() < end) { }
        }
        return Reflect.apply(origRead, fs, args);
    });
    try {
        let scanActive = true;
        const bumpScan = () => { if (scanActive) {
            scanTicks++;
            setImmediate(bumpScan);
        } };
        setImmediate(bumpScan);
        await OI.readSessionPageAsync(ySrc, { limit: 1 });
        scanActive = false;
        assert.ok(scanTicks >= 1, 'scanRange must yield to the event loop');
        spinOnRead = true;
        let readActive = true;
        const bumpRead = () => { if (readActive) {
            readTicks++;
            setImmediate(bumpRead);
        } };
        setImmediate(bumpRead);
        await OI.readSessionPageAsync(ySrc, { limit: 4 });
        readActive = false;
        assert.ok(readTicks >= 1, 'materializeNodes must yield to the event loop');
    }
    finally {
        fs.readSync = origRead;
    }
    // Mutation guards: 8-entry LRU cap, pricing variant invalidation, and default 16 MiB threshold.
    SF.resetCaches();
    const prevMax8 = process.env.PI_DISH_OFFSET_INDEX_MAX_BYTES;
    process.env.PI_DISH_OFFSET_INDEX_MAX_BYTES = String(100 * 1024 * 1024);
    try {
        for (let i = 0; i < 9; i++) {
            const f = path.join(tmpDir, `lru8-${i}.jsonl`);
            fs.writeFileSync(f, jline({ type: 'message', id: 'u1', parentId: null, message: { role: 'user', content: `f${i}` } }));
            await OI.readSessionPageAsync(makeSource(f, false), { limit: 5 });
        }
        assert.equal(OI.offsetIndexMetrics().cachedFiles, 8, 'cache must enforce 8-entry limit');
    }
    finally {
        if (prevMax8 === undefined)
            delete process.env.PI_DISH_OFFSET_INDEX_MAX_BYTES;
        else
            process.env.PI_DISH_OFFSET_INDEX_MAX_BYTES = prevMax8;
    }
    // Pricing variant invalidation.
    SF.resetCaches();
    const HP = require('../lib/harness-pricing.js');
    const prFile = path.join(tmpDir, 'm-pricing.jsonl');
    fs.writeFileSync(prFile, jline({ type: 'message', id: 'p1', parentId: null, message: { role: 'assistant', provider: 'anthropic', model: 'claude-tiered', content: 'hi', usage: { input: 1000, output: 100, totalTokens: 1100 } } }));
    const prSrc = makeSource(prFile, false);
    await OI.readSessionPageAsync(prSrc, { limit: 5 });
    assert.equal(OI.offsetIndexMetrics().builds, 1);
    const pricingFile = path.join(tmpDir, '.pi', 'dish', 'pricing', 'pi.json');
    const prevPricing = fs.readFileSync(pricingFile, 'utf8');
    try {
        fs.writeFileSync(pricingFile, JSON.stringify({ updatedAt: Date.now(), models: [{ provider: 'anthropic', id: 'claude-tiered', cost: { input: 6, output: 30, cacheRead: 0.6, cacheWrite: 7.5 } }] }) + '\n');
        HP.resetForTests();
        await OI.readSessionPageAsync(prSrc, { limit: 5 });
        assert.equal(OI.offsetIndexMetrics().builds, 2, 'pricing revision change must invalidate cached offset index');
    }
    finally {
        fs.writeFileSync(pricingFile, prevPricing);
        HP.resetForTests();
    }
    // Default 16 MiB threshold (sparse files, <1ms).
    const prevMin16 = process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES;
    delete process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES;
    const exact16 = path.join(tmpDir, 'exact-16m.jsonl'), over16 = path.join(tmpDir, 'over-16m.jsonl');
    try {
        fs.writeFileSync(exact16, '');
        fs.truncateSync(exact16, 16 * 1024 * 1024);
        fs.writeFileSync(over16, '');
        fs.truncateSync(over16, 16 * 1024 * 1024 + 1);
        assert.equal(OI.isOffsetIndexCandidate(makeSource(exact16, true)), false);
        assert.equal(OI.isOffsetIndexCandidate(makeSource(over16, true)), true);
    }
    finally {
        fs.rmSync(exact16, { force: true });
        fs.rmSync(over16, { force: true });
        if (prevMin16 !== undefined)
            process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES = prevMin16;
    }
    // Mutation guard: live tree leaf and unknown-leaf fallback in createSessionReadHandlers.
    const { createSessionReadHandlers } = require('../lib/session-read-handlers.js');
    const { BridgeSession } = require('../lib/bridge-session.js');
    const treeFile = path.join(tmpDir, 'm-live-leaf.jsonl');
    fs.writeFileSync(treeFile, [
        jline({ type: 'session', version: 3, id: 'live-leaf-test', cwd: '/tmp' }),
        jline({ type: 'message', id: 'root', parentId: null, message: { role: 'user', content: 'root' } }),
        jline({ type: 'message', id: 'b1', parentId: 'root', message: { role: 'assistant', content: [{ type: 'text', text: 'branch-1' }] } }),
        jline({ type: 'message', id: 'b2', parentId: 'root', message: { role: 'assistant', content: [{ type: 'text', text: 'branch-2' }] } }),
    ].join(''));
    let reportedLeaf = 'b1';
    const fakeBridge = Object.create(BridgeSession.prototype);
    fakeBridge.capabilities = { treeRead: true };
    fakeBridge.readTreeLeaf = async () => ({ leafId: reportedLeaf });
    const fakeSource = { file: treeFile, profileId: 'omp-v1', profileVersion: 1, harnessId: 'omp', nativeSessionId: 'live-leaf-test', routeId: 'omp-live-leaf', sessionKey: 'omp-live-leaf', parentSession: null };
    const handlers = createSessionReadHandlers({
        ownership: {
            liveSessionHistoryPending: () => false,
            getRegisteredSession: () => ({ id: 'omp-live-leaf', capabilities: { treeRead: true } }),
            getRPCSession: () => undefined,
            getLiveSession: async () => fakeBridge,
            describeRuntime: () => ({}),
            liveSourceObservations: () => [],
        },
        catalog: { parseSessionFile: () => ({ name: 'live', model: null, cwd: '/tmp' }) },
        findSessionSource: () => fakeSource,
    });
    const callMessages = async () => {
        let statusCode = 200, body = {};
        const listeners = new Map();
        const res = {
            writableEnded: false,
            on(ev, fn) { listeners.set(ev, [...(listeners.get(ev) || []), fn]); },
            off(ev, fn) { listeners.set(ev, (listeners.get(ev) || []).filter(f => f !== fn)); },
            status(c) { statusCode = c; return res; },
            json(b) { body = b; res.writableEnded = true; },
        };
        await handlers.messages({ params: { id: 'omp-live-leaf' }, query: { limit: '50', view: 'client' } }, res, (() => { }));
        return { statusCode, body };
    };
    const prevMinLive = process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES;
    process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES = '0';
    SF.resetCaches();
    try {
        const rBranch = await callMessages();
        assert.equal(rBranch.statusCode, 200);
        assert.deepEqual(rBranch.body.messages.map(m => m.id), ['root', 'b1'], 'handler uses live leaf b1');
        reportedLeaf = 'nonexistent-leaf';
        const rFallback = await callMessages();
        assert.equal(rFallback.statusCode, 200);
        assert.deepEqual(rFallback.body.messages.map(m => m.id), ['root', 'b2'], 'unknown live leaf falls back to file tip b2');
    }
    finally {
        if (prevMinLive === undefined)
            delete process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES;
        else
            process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES = prevMinLive;
        SF.resetCaches();
    }
});
test('post-await handler guards: throwing privacy checks, moved file during wait, and re-reading stored pages/reviews', async () => {
    const { createSessionReadHandlers } = require('../lib/session-read-handlers.js');
    const { createPublicationHandlers } = require('../lib/publication-handlers.js');
    const { createReviewHandlers } = require('../lib/review-handlers.js');
    const pagesMod = require('../lib/pages.js');
    const reviewsMod = require('../lib/reviews.js');
    const makeRes = () => {
        let statusCode = 200, body = {};
        const res = {
            writableEnded: false, headersSent: false,
            on() { }, off() { }, setHeader() { return res; },
            status(c) { statusCode = c; return res; },
            json(b) { body = b; res.writableEnded = true; res.headersSent = true; return res; },
            end() { res.writableEnded = true; res.headersSent = true; return res; },
        };
        return { res, out: () => ({ statusCode, body }) };
    };
    // 1. Messages: throwing privateRefused OR moved session file during wait both fail closed with 404.
    const fA = path.join(tmpDir, 'guard-move-a.jsonl'), fB = path.join(tmpDir, 'guard-move-b.jsonl');
    const line1 = jline({ type: 'session', version: 3, id: 'gm1', cwd: '/tmp' }) + jline({ type: 'message', id: 'm1', parentId: null, message: { role: 'user', content: 'hi' } });
    fs.writeFileSync(fA, line1);
    fs.writeFileSync(fB, line1);
    const srcA = { file: fA, profileId: 'pi-v3', profileVersion: 1, harnessId: 'pi', nativeSessionId: '2026-12-24T12-00-00-guard001', routeId: '2026-12-24T12-00-00-guard001', sessionKey: '2026-12-24T12-00-00-guard001', parentSession: null };
    const srcB = { ...srcA, file: fB };
    let mode = 'throw-privacy';
    let lookups = 0;
    const readHandlers = createSessionReadHandlers({
        ownership: { liveSessionHistoryPending: () => false, getRegisteredSession: () => undefined, getRPCSession: () => undefined, getLiveSession: async () => null, describeRuntime: () => ({}), liveSourceObservations: () => [] },
        catalog: { parseSessionFile: () => ({ name: 'g', model: null, cwd: '/tmp' }) },
        findSessionSource: () => (mode === 'moved-file' && ++lookups > 1 ? srcB : srcA),
        privateRefused: () => { if (mode === 'throw-privacy')
            throw new Error('privacy store unreadable'); return false; },
    });
    const prevMin = process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES;
    process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES = '0';
    SF.resetCaches();
    try {
        const rThrow = makeRes();
        await readHandlers.messages({ params: { id: srcA.routeId }, query: { limit: '5', view: 'client' } }, rThrow.res, (() => { }));
        assert.equal(rThrow.out().statusCode, 404, 'messages must refuse with 404 when privacy check throws');
        mode = 'moved-file';
        lookups = 0;
        const rMove = makeRes();
        await readHandlers.messages({ params: { id: srcA.routeId }, query: { limit: '5', view: 'client' } }, rMove.res, (() => { }));
        assert.equal(rMove.out().statusCode, 404, 'messages must refuse with 404 when session file path changed during wait');
    }
    finally {
        if (prevMin === undefined)
            delete process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES;
        else
            process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES = prevMin;
        SF.resetCaches();
    }
    // 2. Publish (card): throwing sessionIsPrivate fails closed (private: true), and stored pages are re-read after await.
    const cardHtml = path.join(tmpDir, 'guard-card.html');
    fs.writeFileSync(cardHtml, '<!doctype html><p>c</p>');
    const sid = srcA.routeId;
    let pubThrowPrivacy = true;
    let onCardAwait = null;
    const pubHandlers = createPublicationHandlers({
        ownership: { getRegisteredSession: () => undefined, getRPCSession: () => undefined },
        catalog: { enumerateSessionCandidates: () => [srcA] },
        findSessionSource: () => srcA,
        reads: {}, relay: {}, resourceRoot: tmpDir,
        deliverMessage: async () => null,
        sessionIsPrivate: () => { if (pubThrowPrivacy)
            throw new Error('privacy failed'); return false; },
        privateRefused: () => false,
        lastMessageIndex: async () => { await new Promise(r => setImmediate(r)); onCardAwait?.(); return 7; },
        cardsChanged: () => { },
        cardIsPrivate: () => false,
        cardRefused: () => false,
    });
    const pub1 = makeRes();
    await pubHandlers.createPage({ body: { path: cardHtml, sessionId: sid, card: true } }, pub1.res, (() => { }));
    assert.equal(pub1.out().statusCode, 200);
    assert.equal(pub1.out().body.card.private, true, 'publish must mark card private when sessionIsPrivate throws');
    pagesMod.revokePage(String(pub1.out().body.token));
    pubThrowPrivacy = false;
    onCardAwait = () => {
        // Concurrent private card created for the same root while createPage awaited lastMessageIndex.
        pagesMod.createPage({ root: cardHtml, title: null, sessionId: sid, renderer: null, formRecipient: null, card: { sessionId: sid, anchor: 0, at: 1, private: true } });
    };
    const pub2 = makeRes();
    await pubHandlers.createPage({ body: { path: cardHtml, sessionId: sid, card: true } }, pub2.res, (() => { }));
    assert.equal(pub2.out().statusCode, 200);
    assert.equal(pub2.out().body.card.private, true, 'publish must re-read stored pages after await so concurrent private card sticky flag is kept');
    pagesMod.revokePage(String(pub2.out().body.token));
    // 3. Review: throwing privateRefused refuses with 404, and stored reviews are re-read after await (no lost write).
    const revSid = '2026-12-24T12-00-01-revgd001';
    const validDeck = { title: 'Guard', wait: false, cards: [{ id: 'c1', title: 'C1', context: 'ctx', questions: [{ id: 'q1', type: 'approve', prompt: 'ok?' }] }] };
    let revThrowPrivacy = true;
    let onRevAwait = null;
    const revHandlers = createReviewHandlers({
        sessionKnown: () => true,
        privateRefused: () => { if (revThrowPrivacy)
            throw new Error('privacy failed'); return false; },
        sessionCwd: () => tmpDir,
        resolveSessionFile: async () => null,
        pageExists: () => false,
        lastMessageIndex: async () => { await new Promise(r => setImmediate(r)); onRevAwait?.(); return 9; },
        deliverMessage: async () => null,
        log: () => { },
    });
    const rev1 = makeRes();
    await revHandlers.create({ params: { id: revSid }, headers: { 'x-pi-dish-client': '1' }, body: validDeck }, rev1.res, (() => { }));
    assert.equal(rev1.out().statusCode, 404, 'review create must refuse with 404 when privateRefused throws');
    revThrowPrivacy = false;
    const concurrent = {
        id: reviewsMod.newReviewId(), sessionId: revSid, createdAt: 1, anchorMessageIndex: 1,
        spec: reviewsMod.validateReviewSpec(validDeck).spec,
        media: [], assets: [], status: 'open', submission: null,
    };
    onRevAwait = () => { reviewsMod.writeReviews(revSid, [concurrent]); };
    const rev2 = makeRes();
    await revHandlers.create({ params: { id: revSid }, headers: { 'x-pi-dish-client': '1' }, body: validDeck }, rev2.res, (() => { }));
    assert.equal(rev2.out().statusCode, 201);
    assert.equal(reviewsMod.readReviews(revSid).length, 2, 'review create must re-read stored reviews after await and keep concurrent writes');
});
test('pd-8zc6: damaged toolResult cut off at "}" falls back to slow parse for rebuild and later extends, while healthy files auto-clear', async () => {
    SF.resetCaches();
    const dmgFile = path.join(tmpDir, 'pd-8zc6-damaged.jsonl');
    const dmgSrc = makeSource(dmgFile, true);
    const badRow = (id, parentId) => `{"type":"message","id":"${id}","parentId":"${parentId}","message":{"role":"toolResult","toolCallId":"tc_${id}","toolName":"bash","content":[{"type":"text","text":"${'z'.repeat(600)}"}\n`;
    // Writer carried on from the damaged row (u2.parentId = 'bad1').
    fs.writeFileSync(dmgFile, [
        jline({ type: 'session', version: 3, id: 'pd-8zc6', cwd: '/tmp' }),
        jline({ type: 'message', id: 'u1', parentId: null, message: { role: 'user', content: 'before' } }),
        badRow('bad1', 'u1'),
        jline({ type: 'message', id: 'u2', parentId: 'bad1', message: { role: 'user', content: 'after-damaged' } }),
    ].join(''));
    const ref1 = SF.readSessionMessages(dmgSrc);
    const got1 = await OI.readSessionPageAsync(dmgSrc, { limit: 10 });
    assert.deepEqual(got1.pageMessages, ref1);
    assert.equal(got1.totalMessages, ref1.length);
    assert.equal(OI.offsetIndexMetrics().builds, 2, 'StaleIndexReadError rebuilds with slow parse');
    assert.equal(OI.offsetIndexMetrics().slowParseFiles, 1, 'damaged file stays marked slow');
    // Later append with a second damaged toolResult + continuation must extend with slow parse (no rebuild, no 500).
    fs.appendFileSync(dmgFile, badRow('bad2', 'u2') + jline({ type: 'message', id: 'u3', parentId: 'bad2', message: { role: 'user', content: 'after-second-damaged' } }));
    const ref2 = SF.readSessionMessages(dmgSrc);
    const got2 = await OI.readSessionPageAsync(dmgSrc, { limit: 10 });
    assert.deepEqual(got2.pageMessages, ref2);
    assert.equal(got2.totalMessages, ref2.length);
    assert.equal(OI.offsetIndexMetrics().builds, 2, 'slow flag applies during extend without triggering a rebuild');
    // Healthy file hitting a transient mid-read rewrite auto-clears slowParseFiles once slow rebuild finds 0 fastFooled lines.
    SF.resetCaches();
    const healthyFile = path.join(tmpDir, 'pd-8zc6-healthy.jsonl');
    const healthySrc = makeSource(healthyFile, true);
    let out = jline({ type: 'session', version: 3, id: 'healthy', cwd: '/tmp' });
    let prev = null;
    for (let i = 1; i <= 20; i++) {
        const id = `h${i}`;
        out += jline({ type: 'message', id, parentId: prev, message: { role: 'user', content: `row-${i}-${'x'.repeat(80)}` } });
        prev = id;
    }
    fs.writeFileSync(healthyFile, out);
    await OI.readSessionPageAsync(healthySrc, { limit: 5 });
    const origRead = fs.readSync;
    let shifted = false;
    fs.readSync = ((...args) => {
        if (!shifted && typeof args[4] === 'number' && args[4] > 0 && typeof args[3] === 'number' && args[3] < 4096) {
            shifted = true;
            let grown = jline({ type: 'session', version: 3, id: 'healthy-rewritten', cwd: '/tmp/rew' });
            let p = null;
            for (let i = 1; i <= 25; i++) {
                const id = `n${i}`;
                grown += jline({ type: 'message', id, parentId: p, message: { role: 'user', content: `shifted-${i}-${'y'.repeat(120)}` } });
                p = id;
            }
            const wfd = fs.openSync(healthyFile, 'r+');
            try {
                fs.writeSync(wfd, grown, 0, 'utf8');
            }
            finally {
                fs.closeSync(wfd);
            }
        }
        return Reflect.apply(origRead, fs, args);
    });
    try {
        const res = await OI.readSessionPageAsync(healthySrc, { limit: 5 });
        assert.equal(shifted, true);
        assert.equal(res.totalMessages, 25);
        assert.equal(OI.offsetIndexMetrics().slowParseFiles, 0, 'healthy file must auto-clear slowParseFiles after transient rewrite');
    }
    finally {
        fs.readSync = origRead;
    }
});
test('pd-v5p6: offset index & HTTP /messages preserve OMP activeLeafId across small, >16 MiB, inactive, and live sessions', async () => {
    const { createSessionReadHandlers } = require('../lib/session-read-handlers.js');
    const { BridgeSession } = require('../lib/bridge-session.js');
    const u = (id, parentId, text, extra = {}) => jline({ type: 'message', id, parentId, message: { role: 'user', content: [{ type: 'text', text }] }, ...extra });
    const a = (id, parentId, text, extra = {}) => jline({ type: 'message', id, parentId, message: { role: 'assistant', provider: 'anthropic', model: 'claude-tiered', content: [{ type: 'text', text }], usage: { input: 10, output: 5, totalTokens: 15 } }, ...extra });
    const sideUsage = (id, parentId, activeLeafId, purpose = 'composer-prediction') => jline({ type: 'model_usage', id, parentId, purpose, activeLeafId });
    const sampling = (id, parentId, activeLeafId) => jline({ type: 'sampling_change', id, parentId, activeLeafId });
    const bulkyToolBranch = (id, parentId, activeLeafId) => jline({ type: 'message', id, parentId, message: { role: 'toolResult', toolCallId: `tc_${id}`, toolName: 'bash', content: [{ type: 'text', text: 'b'.repeat(700) }] }, activeLeafId });
    // 1. Offset-index direct + warm extend + fast-path bulky toolResult guard + real move without rebuild + Pi unchanged.
    const prevMin = process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES;
    process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES = '0';
    try {
        SF.resetCaches();
        const file = path.join(tmpDir, 'pd-v5p6-oi.jsonl');
        const src = makeSource(file, true);
        fs.writeFileSync(file, [
            jline({ type: 'session', version: 3, id: 'pd-v5p6-oi', cwd: '/tmp' }),
            u('u1', null, 'turn 1'),
            a('a1', 'u1', 'reply 1'),
            jline({ type: 'title_change', id: 'tc1', parentId: 'a1' }),
            sideUsage('mu1', 'a1', 'tc1'),
        ].join(''));
        await assertFullParity(src, [undefined, 'a1', 'tc1'], ['u1', 'a1']);
        assert.equal(OI.offsetIndexMetrics().builds, 1);
        // Append bulky toolResult with activeLeafId FIRST and read immediately so fast-path must reject it.
        fs.appendFileSync(file, bulkyToolBranch('tb1', 'u1', 'tc1'));
        const afterBulky = await OI.readSessionPageAsync(src, { limit: 20 });
        assert.deepEqual(afterBulky.pageMessages.map(m => m.id), ['u1', 'a1'], 'bulky toolResult with activeLeafId must bypass fast path and preserve leaf');
        assert.equal(OI.offsetIndexMetrics().builds, 1);
        // Append sampling_change, recap/custom + side entries, then normal turn.
        fs.appendFileSync(file, [
            sampling('sc1', 'a1', 'tc1'),
            jline({ type: 'recap', id: 'rc1', parentId: 'tc1' }),
            sideUsage('mu2', 'a1', 'rc1', 'title'),
            jline({ type: 'custom', id: 'cu1', parentId: 'rc1', customType: 'meta', data: {} }),
            sideUsage('mu3', 'a1', 'cu1', 'task-label'),
            sideUsage('mu4', 'rc1', 'cu1', 'auto-thinking'),
            u('u2', 'cu1', 'turn 2'),
            a('a2', 'u2', 'reply 2'),
            sideUsage('mu5', 'u2', 'a2'),
        ].join(''));
        const page2 = await OI.readSessionPageAsync(src, { limit: 20 });
        assert.deepEqual(page2.pageMessages.map(m => m.id), ['u1', 'a1', 'u2', 'a2']);
        assert.equal(OI.offsetIndexMetrics().builds, 1, 'warm side entries + normal appends extend without rebuilding offset index');
        await assertFullParity(src, [undefined, 'u2', 'tb1'], ['u1', 'a2', 'tb1']);
        // Real move via activeLeafId to earlier node a1 -> switches branch without rebuilding offset index.
        fs.appendFileSync(file, sideUsage('mu-move', 'a2', 'a1'));
        const moved = await OI.readSessionPageAsync(src, { limit: 20 });
        assert.deepEqual(moved.pageMessages.map(m => m.id), ['u1', 'a1']);
        assert.equal(OI.offsetIndexMetrics().builds, 1, 'activeLeafId branch move recomputes active path without rebuild');
        await assertFullParity(src, [undefined, 'a2'], ['u1', 'a1']);
        // activeLeafId: null -> empty branch; then new root entry recovers.
        fs.appendFileSync(file, sideUsage('mu-null', 'a1', null));
        const empty = await OI.readSessionPageAsync(src, { limit: 20 });
        assert.equal(empty.totalMessages, 0);
        assert.deepEqual(empty.pageMessages, []);
        await assertFullParity(src, [undefined, null, 'a1'], ['u1']);
        fs.appendFileSync(file, u('u3', null, 'new root'));
        assert.deepEqual((await OI.readSessionPageAsync(src, { limit: 20 })).pageMessages.map(m => m.id), ['u3']);
        // Unknown activeLeafId falls back to lastOwnLeafId (u3), and a subsequent entry anchored at the missing id must not keep u3 on its chain; a real branch still branches.
        fs.appendFileSync(file, sideUsage('mu-unknown', 'u3', 'no-such-id'));
        assert.deepEqual((await OI.readSessionPageAsync(src, { limit: 20 })).pageMessages.map(m => m.id), ['u3']);
        fs.appendFileSync(file, u('u4', 'no-such-id', 'orphan root'));
        assert.deepEqual((await OI.readSessionPageAsync(src, { limit: 20 })).pageMessages.map(m => m.id), ['u4']);
        await assertFullParity(src, [undefined], ['u3', 'u4']);
        fs.appendFileSync(file, a('b-real', 'u1', 'real branch'));
        assert.deepEqual((await OI.readSessionPageAsync(src, { limit: 20 })).pageMessages.map(m => m.id), ['u1', 'b-real']);
        await assertFullParity(src, [undefined], ['u1', 'b-real']);
        // Pi profile stays unchanged (ignores activeLeafId, last entry is leaf).
        const piFile = path.join(tmpDir, 'pd-v5p6-oi-pi.jsonl');
        const piSrc = makeSource(piFile, false);
        fs.writeFileSync(piFile, [
            jline({ type: 'session', version: 3, id: 'pd-v5p6-oi-pi', cwd: '/tmp' }),
            u('u1', null, 'pi 1'),
            a('a1', 'u1', 'pi 2'),
            sideUsage('mu1', 'u1', 'a1'),
        ].join(''));
        const piPage = await OI.readSessionPageAsync(piSrc, { limit: 20 });
        assert.deepEqual(piPage.pageMessages.map(m => m.id), ['u1']);
        await assertFullParity(piSrc, [undefined], ['u1']);
    }
    finally {
        if (prevMin === undefined)
            delete process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES;
        else
            process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES = prevMin;
    }
    // 2. HTTP /messages cases on the real 16 MiB threshold: small (<16 MiB) and large (>16 MiB),
    //    each across inactive, live with treeRead, and live without treeRead.
    const prevMinHttp = process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES;
    delete process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES;
    const smallFile = path.join(tmpDir, 'pd-v5p6-http-small.jsonl');
    const largeFile = path.join(tmpDir, 'pd-v5p6-http-large.jsonl');
    try {
        const tailRows = [
            u('u-last', 'anchor', 'visible question'),
            a('a-last', 'u-last', 'visible answer'),
            jline({ type: 'title_change', id: 'tc-last', parentId: 'a-last' }),
            sideUsage('mu-last', 'anchor', 'tc-last'),
        ].join('');
        fs.writeFileSync(smallFile, [
            jline({ type: 'session', version: 3, id: 'http-small', cwd: '/tmp' }),
            u('anchor', null, 'opening'),
            tailRows,
        ].join(''));
        // Build an actual >16 MiB transcript so default isOffsetIndexCandidate() takes the offset-index path.
        const padChunk = 'p'.repeat(16_800);
        const fd = fs.openSync(largeFile, 'w');
        try {
            fs.writeSync(fd, jline({ type: 'session', version: 3, id: 'http-large', cwd: '/tmp' }));
            let prev = null;
            for (let i = 0; i < 1010; i++) {
                const id = i === 1009 ? 'anchor' : `pad${i}`;
                fs.writeSync(fd, jline({ type: 'message', id, parentId: prev, message: { role: 'toolResult', toolCallId: `tc${i}`, toolName: 'bash', content: [{ type: 'text', text: padChunk }] } }));
                prev = id;
            }
            fs.writeSync(fd, tailRows);
        }
        finally {
            fs.closeSync(fd);
        }
        assert.equal(OI.isOffsetIndexCandidate(makeSource(smallFile, true)), false, 'small fixture uses sync session-files path');
        assert.equal(OI.isOffsetIndexCandidate(makeSource(largeFile, true)), true, 'large fixture (>16 MiB) uses offset-index path');
        for (const [label, filePath, expectedTotal] of [['small', smallFile, 3], ['large', largeFile, 1012]]) {
            for (const mode of ['inactive', 'live-with-treeRead', 'live-without-treeRead']) {
                SF.resetCaches();
                const fakeBridge = Object.create(BridgeSession.prototype);
                fakeBridge.capabilities = { treeRead: mode === 'live-with-treeRead' };
                fakeBridge.readTreeLeaf = async () => ({ leafId: 'tc-last' });
                const source = { file: filePath, profileId: 'omp-v1', profileVersion: 1, harnessId: 'omp', nativeSessionId: `omp-${label}`, routeId: `omp-${label}`, sessionKey: `omp-${label}`, parentSession: null };
                const handlers = createSessionReadHandlers({
                    ownership: {
                        liveSessionHistoryPending: () => false,
                        getRegisteredSession: () => mode === 'inactive' ? undefined : { id: source.routeId, capabilities: { treeRead: mode === 'live-with-treeRead' } },
                        getRPCSession: () => undefined,
                        getLiveSession: async () => mode === 'inactive' ? null : fakeBridge,
                        describeRuntime: () => ({}),
                        liveSourceObservations: () => [],
                    },
                    catalog: { parseSessionFile: () => ({ name: label, model: null, cwd: '/tmp' }) },
                    findSessionSource: () => source,
                });
                let statusCode = 200, body = {};
                const res = {
                    writableEnded: false, on() { }, off() { },
                    status(c) { statusCode = c; return res; },
                    json(b) { body = b; res.writableEnded = true; },
                };
                await handlers.messages({ params: { id: source.routeId }, query: { limit: '5', view: 'client' } }, res, (() => { }));
                assert.equal(statusCode, 200, `${label}/${mode} status: ${JSON.stringify(body)}`);
                assert.equal(body.totalMessages, expectedTotal, `${label}/${mode} totalMessages must include messages after anchor`);
                const tailIds = body.messages.slice(-3).map(m => m.id);
                assert.deepEqual(tailIds, ['anchor', 'u-last', 'a-last'], `${label}/${mode} must not drop messages after side-entry anchor`);
            }
        }
    }
    finally {
        fs.rmSync(smallFile, { force: true });
        fs.rmSync(largeFile, { force: true });
        if (prevMinHttp === undefined)
            delete process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES;
        else
            process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES = prevMinHttp;
        SF.resetCaches();
    }
});
