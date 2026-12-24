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
fs.writeFileSync(path.join(tmpDir, '.pi', 'dish', 'pricing', 'pi.json'), JSON.stringify({
    updatedAt: Date.now(),
    models: [{ provider: 'anthropic', id: 'claude-tiered', cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } }],
}) + '\n');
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
    const expectedLastAsst = [...tipRef].reverse().find(m => m.role === 'assistant') ?? null;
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
