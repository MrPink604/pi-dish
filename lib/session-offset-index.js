// Generated from src/core/session-offset-index.ts; edit that source and run npm run build:core.
"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.resetOffsetIndexCache = resetOffsetIndexCache;
exports.offsetIndexMetrics = offsetIndexMetrics;
exports.isOffsetIndexCandidate = isOffsetIndexCandidate;
exports.readSessionPageAsync = readSessionPageAsync;
exports.readSessionMessageByIdAsync = readSessionMessageByIdAsync;
exports.readLastAssistantMessageAsync = readLastAssistantMessageAsync;
exports.getCachedOffsetMessageCount = getCachedOffsetMessageCount;
/**
 * Non-blocking in-memory byte-offset & tree index for large (>16 MiB) Pi/OMP transcripts.
 * Keeps no full parsed transcript copy in memory and yields between bounded read slices so
 * cold opens, live appends, branch switches, older pages and attachment lookups never stall
 * the event loop. Smaller transcripts and agy-brain transcripts stay on session-files.ts.
 */
const node_fs_1 = __importDefault(require("node:fs"));
const node_perf_hooks_1 = require("node:perf_hooks");
const cache_retention_js_1 = require("./cache-retention.js");
const harness_pricing_js_1 = require("./harness-pricing.js");
const helper_values_js_1 = require("./helper-values.js");
const agy_brain_js_1 = require("./agy-brain.js");
const session_metadata_js_1 = require("./session-metadata.js");
const transcript_catchup_js_1 = require("./transcript-catchup.js");
const turn_error_entry_js_1 = require("./turn-error-entry.js");
const session_files_js_1 = require("./session-files.js");
const READ_CHUNK_BYTES = 512 * 1024;
const YIELD_SLICE_MS = 6;
const CHECKPOINT_STRIDE = 256;
const INDEX_CACHE_MAX_ENTRIES = 8;
const INDEX_CACHE_DEFAULT_MAX_BYTES = 64 * 1024 * 1024;
const MAX_CATCHUP_EXTENDS = 2;
const FLAG_VISIBLE = 1 << 0, FLAG_CONTINUITY = 1 << 1, FLAG_ASSISTANT = 1 << 2, FLAG_USER = 1 << 3;
const FLAG_SET_MOOD = 1 << 4, FLAG_TASK_CALL = 1 << 5, FLAG_TASK_RESULT = 1 << 6, FLAG_CONTEXT_RESET = 1 << 7;
// Strictly anchored prefix match for bulky non-task toolResult lines (majority of bytes in long
// OMP/Pi transcripts): never matches nested fields or non-canonical JSON; disabled on torn EOF lines.
const TOOL_RESULT_FAST_RE = /^\{"type":"message","id":"([A-Za-z0-9._-]+)","parentId":(null|"[A-Za-z0-9._-]+")(?:,"timestamp":"[^"\\]*")?(?:,"runtime":\{[^{}]*\})?,"message":\{"role":"toolResult"(?:,"toolCallId":"[^"\\]*")?,"toolName":"([A-Za-z0-9._-]+)"/;
const indexCache = new Map();
const inFlight = new Map();
let buildChain = Promise.resolve();
let buildCountForTest = 0;
(0, session_files_js_1.onResetCaches)(() => resetOffsetIndexCache());
function resetOffsetIndexCache() {
    indexCache.clear();
    inFlight.clear();
    buildCountForTest = 0;
}
function offsetIndexMetrics() {
    return { cachedFiles: indexCache.size, builds: buildCountForTest, inFlight: inFlight.size };
}
function envInt(name, fallback, min) {
    const n = parseInt(process.env[name] || '', 10);
    return Number.isFinite(n) && n >= min ? n : fallback;
}
function isOffsetIndexCandidate(filePath, stats) {
    const c = (0, session_files_js_1.normalizeSessionSource)(filePath);
    if (c.profileId === agy_brain_js_1.AGY_BRAIN_PROFILE_ID || (0, agy_brain_js_1.isAgyBrainTranscriptPath)(c.file))
        return false;
    let st = stats;
    if (!st) {
        try {
            st = node_fs_1.default.statSync(c.file);
        }
        catch {
            return false;
        }
    }
    return st.size > envInt('PI_DISH_OFFSET_INDEX_MIN_BYTES', session_files_js_1.MESSAGE_BUFFER_LIMIT, 0);
}
function pruneIndexCache(incomingBytes, keepFile) {
    const limit = envInt('PI_DISH_OFFSET_INDEX_MAX_BYTES', INDEX_CACHE_DEFAULT_MAX_BYTES, 1);
    let total = incomingBytes;
    for (const [k, idx] of indexCache)
        if (k !== keepFile)
            total += idx.approxBytes;
    const maxEntries = keepFile ? INDEX_CACHE_MAX_ENTRIES : INDEX_CACHE_MAX_ENTRIES - 1;
    for (const [k, idx] of indexCache) {
        if (k === keepFile)
            continue;
        if (indexCache.size <= maxEntries && total <= limit)
            break;
        total -= idx.approxBytes;
        indexCache.delete(k);
    }
}
function runSerialized(fn) {
    const next = buildChain.then(fn, fn);
    buildChain = next.then(() => undefined, () => undefined);
    return next;
}
function awaitWithAbort(promise, signal) {
    if (!signal)
        return promise;
    const abortErr = () => Object.assign(new Error('Request aborted'), { name: 'AbortError' });
    if (signal.aborted)
        return Promise.reject(abortErr());
    return new Promise((resolve, reject) => {
        const onAbort = () => reject(abortErr());
        signal.addEventListener('abort', onAbort, { once: true });
        promise.then(value => { signal.removeEventListener('abort', onAbort); resolve(value); }, error => { signal.removeEventListener('abort', onAbort); reject(error); });
    });
}
function hasToolCall(content, name) {
    return Array.isArray(content) && content.some(b => (0, helper_values_js_1.record)(b) && b.type === 'toolCall' && b.name === name);
}
function classifyAndStepLine(lineBuf, offset, allowFast, candidate, state, cacheConfig) {
    const len = lineBuf.length;
    if (!len)
        return null;
    if (allowFast && len > 512 && lineBuf[0] === 123 && lineBuf[len - 1] === 125) {
        const m = TOOL_RESULT_FAST_RE.exec(lineBuf.toString('utf8', 0, Math.min(len, 512)));
        if (m && m[3] !== 'task') {
            return { offset, length: len, flags: FLAG_VISIBLE, id: m[1], parentId: m[2] === 'null' ? null : m[2].slice(1, -1), isSession: false };
        }
    }
    let raw;
    try {
        raw = (0, session_files_js_1.parseSessionEntry)(lineBuf.toString('utf8'));
    }
    catch {
        return null;
    }
    if (!(0, helper_values_js_1.record)(raw))
        return null;
    let flags = 0;
    try {
        const prevExpiry = state.cacheExpiry;
        const expiry = (0, session_files_js_1.stepProjectionState)(raw, candidate, state, cacheConfig);
        if (raw.type === 'model_change' || raw.type === 'service_tier_change' || expiry !== null || prevExpiry !== state.cacheExpiry) {
            flags |= FLAG_CONTINUITY;
        }
        if ((0, session_metadata_js_1.isContextReset)(raw))
            flags |= FLAG_CONTINUITY | FLAG_CONTEXT_RESET;
        if (raw.type === 'message' && raw.message) {
            const m = (typeof raw.message === 'object' ? raw.message : Object(raw.message));
            if (!(m.role === 'custom' && m.display === false)) {
                flags |= FLAG_VISIBLE;
                if (m.role === 'assistant') {
                    flags |= FLAG_ASSISTANT;
                    if (hasToolCall(m.content, 'task'))
                        flags |= FLAG_TASK_CALL;
                }
                else if (m.role === 'user')
                    flags |= FLAG_USER;
                else if (m.role === 'toolResult' && m.toolName === 'task')
                    flags |= FLAG_TASK_RESULT;
                if (hasToolCall(m.content, 'set_mood'))
                    flags |= FLAG_SET_MOOD;
            }
        }
        else if (raw.type === 'custom_message') {
            if (raw.customType === 'session-message')
                flags |= FLAG_VISIBLE | FLAG_USER;
            else if (raw.customType === 'interrupted-thinking' || raw.display !== false) {
                flags |= FLAG_VISIBLE;
                if (hasToolCall(raw.content, 'set_mood'))
                    flags |= FLAG_SET_MOOD;
            }
        }
        else if (raw.type === 'custom' && raw.customType === turn_error_entry_js_1.TURN_ERROR_ENTRY_TYPE && (0, turn_error_entry_js_1.turnErrorData)(raw.data)) {
            flags |= FLAG_VISIBLE | FLAG_ASSISTANT;
        }
        else if (raw.type === 'branch_summary') {
            flags |= FLAG_VISIBLE;
        }
    }
    catch { /* Match parseMessageData try/catch semantics per line. */ }
    return { offset, length: len, flags, id: raw.id, parentId: raw.parentId, isSession: raw.type === 'session' };
}
async function scanRange(fd, startPos, endPos, baseCount, candidate, state, cacheConfig, onBatch) {
    const buf = Buffer.allocUnsafe(READ_CHUNK_BYTES);
    const out = [];
    let pos = startPos, lineStart = startPos, count = baseCount, partialLen = 0, endsNl = false;
    let partial = [];
    let sliceStart = node_perf_hooks_1.performance.now();
    while (pos < endPos) {
        const n = (0, session_files_js_1.readExact)(fd, buf, Math.min(READ_CHUNK_BYTES, endPos - pos), pos);
        if (!n)
            break;
        let start = 0;
        for (let nl = buf.indexOf(10, start); nl >= 0 && nl < n; nl = buf.indexOf(10, start)) {
            const seg = buf.subarray(start, nl);
            const lineBuf = partial.length ? Buffer.concat([...partial, seg], partialLen + seg.length) : seg;
            partial = [];
            partialLen = 0;
            const item = classifyAndStepLine(lineBuf, lineStart, true, candidate, state, cacheConfig);
            if (item) {
                if (++count % CHECKPOINT_STRIDE === 0)
                    item.checkpoint = (0, session_files_js_1.createProjectionState)(state);
                out.push(item);
            }
            lineStart = pos + nl + 1;
            start = nl + 1;
        }
        if (start < n) {
            const tail = Buffer.from(buf.subarray(start, n));
            partial.push(tail);
            partialLen += tail.length;
        }
        endsNl = start === n && n > 0 && buf[n - 1] === 10;
        pos += n;
        if (onBatch && out.length >= 256) {
            onBatch(out, state);
            out.length = 0;
        }
        if (pos < endPos && node_perf_hooks_1.performance.now() - sliceStart >= YIELD_SLICE_MS) {
            await new Promise(r => setImmediate(r));
            sliceStart = node_perf_hooks_1.performance.now();
        }
    }
    if (partialLen > 0) {
        endsNl = false;
        const lineBuf = partial.length === 1 ? partial[0] : Buffer.concat(partial, partialLen);
        const item = classifyAndStepLine(lineBuf, lineStart, false, candidate, state, cacheConfig);
        if (item)
            out.push(item);
    }
    if (onBatch && out.length) {
        onBatch(out, state);
        out.length = 0;
    }
    return { lines: out, endsNl };
}
function appendScannedLines(index, scanned, state) {
    if (index.count + scanned.length > index.capacity) {
        let cap = index.capacity;
        while (cap < index.count + scanned.length)
            cap *= 2;
        const o = new Float64Array(cap);
        o.set(index.offsets);
        index.offsets = o;
        const l = new Uint32Array(cap);
        l.set(index.lengths);
        index.lengths = l;
        const f = new Uint16Array(cap);
        f.set(index.flags);
        index.flags = f;
        index.capacity = cap;
    }
    let linearTip = index.activeValid && index.activeAtTip && !index.preTree && index.treeById.size > 0;
    let curTip = index.tipLeafId;
    for (const item of scanned) {
        const idx = index.count++;
        index.offsets[idx] = item.offset;
        index.lengths[idx] = item.length;
        index.flags[idx] = item.flags;
        index.ids.push(item.id);
        index.parentIds.push(item.parentId);
        if (item.checkpoint)
            index.checkpoints.push({ nodeIdx: idx + 1, state: item.checkpoint });
        if (item.flags & (FLAG_TASK_CALL | FLAG_TASK_RESULT))
            index.taskNodes.push(idx);
        if ((item.flags & FLAG_VISIBLE) && item.id)
            index.msgById.set(item.id, idx);
        if (!item.isSession && item.id) {
            if (item.parentId === undefined) {
                index.preTree = true;
                linearTip = false;
            }
            else {
                if (linearTip && (item.parentId !== curTip || index.treeById.has(item.id)))
                    linearTip = false;
                index.treeById.set(item.id, idx);
                curTip = item.id;
                index.tipLeafId = item.id;
            }
        }
        if (linearTip && (item.flags & FLAG_VISIBLE))
            index.activeMsgNodes.push(idx);
    }
    index.endState = state;
    if (linearTip)
        index.activeLeafId = index.tipLeafId;
    else
        index.activeValid = false;
    index.approxBytes = Math.max(4096, index.count * 256 + index.checkpoints.length * 256);
}
function resolveActiveNodes(index, leafOverride) {
    if (index.activeValid && (leafOverride === undefined ? index.activeAtTip : index.preTree || index.activeLeafId === leafOverride)) {
        return index.activeMsgNodes;
    }
    const out = [];
    if (index.preTree) {
        for (let i = 0; i < index.count; i++)
            if (index.flags[i] & FLAG_VISIBLE)
                out.push(i);
        index.activeMsgNodes = out;
        index.activeLeafId = undefined;
        index.activeAtTip = true;
        index.activeValid = true;
        return out;
    }
    let leafId = index.tipLeafId;
    if (leafOverride !== undefined) {
        if (leafOverride !== null && !index.treeById.has(leafOverride))
            throw new Error(`Session tree leaf not found: ${leafOverride}`);
        leafId = leafOverride;
    }
    let active = null;
    if (leafId === null && leafOverride === null) {
        active = new Set();
    }
    else if (leafId) {
        active = new Set();
        for (let cur = leafId; cur != null && !active.has(cur);) {
            active.add(cur);
            const nodeIdx = index.treeById.get(cur);
            cur = nodeIdx !== undefined ? index.parentIds[nodeIdx] : undefined;
        }
    }
    for (let i = 0; i < index.count; i++) {
        if (!(index.flags[i] & FLAG_VISIBLE))
            continue;
        const id = index.ids[i];
        if (active && id && !active.has(id))
            continue;
        out.push(i);
    }
    index.activeMsgNodes = out;
    index.activeLeafId = active ? leafId : undefined;
    index.activeAtTip = leafOverride === undefined || (leafId !== null && leafId === index.tipLeafId);
    index.activeValid = true;
    return out;
}
async function extendOffsetIndex(index, candidate, stats) {
    if (!index.endsNl || !index.digest || stats.dev !== index.stats.dev || stats.ino !== index.stats.ino || stats.size <= index.stats.size) {
        return false;
    }
    const fd = node_fs_1.default.openSync(index.file, 'r');
    try {
        if (!(0, session_files_js_1.anchoredDigest)(fd, index.stats.size)?.equals(index.digest))
            return false;
        const nextState = (0, session_files_js_1.createProjectionState)(index.endState);
        const { lines, endsNl } = await scanRange(fd, index.stats.size, stats.size, index.count, candidate, nextState, (0, cache_retention_js_1.loadCacheRetentionConfig)());
        const after = node_fs_1.default.fstatSync(fd);
        if (!(0, session_files_js_1.sameInodeUnchangedOrGrown)(stats, after))
            return false;
        if (!(0, session_files_js_1.sameFile)(stats, after) && !(0, session_files_js_1.anchoredDigest)(fd, index.stats.size)?.equals(index.digest))
            return false;
        let nextDigest;
        if (endsNl) {
            const d = (0, session_files_js_1.anchoredDigest)(fd, stats.size);
            if (!d || !(0, session_files_js_1.sameInodeUnchangedOrGrown)(stats, node_fs_1.default.fstatSync(fd)))
                return false;
            nextDigest = d;
        }
        appendScannedLines(index, lines, nextState);
        index.stats = stats;
        index.digest = nextDigest;
        index.endsNl = endsNl;
        return true;
    }
    finally {
        node_fs_1.default.closeSync(fd);
    }
}
async function buildOffsetIndex(candidate, variant) {
    const file = candidate.file;
    const cacheConfig = (0, cache_retention_js_1.loadCacheRetentionConfig)();
    for (let attempt = 0; attempt < 2; attempt++) {
        const stats = node_fs_1.default.statSync(file);
        const preDigest = (0, session_files_js_1.stableAnchoredDigest)(file, stats);
        if (!preDigest)
            continue;
        const cap = 1024;
        const index = {
            file, variant, stats, digest: undefined, endsNl: false,
            capacity: cap, count: 0, offsets: new Float64Array(cap), lengths: new Uint32Array(cap), flags: new Uint16Array(cap),
            ids: [], parentIds: [], treeById: new Map(), msgById: new Map(), tipLeafId: null, preTree: false,
            checkpoints: [{ nodeIdx: 0, state: (0, session_files_js_1.createProjectionState)() }], taskNodes: [], endState: (0, session_files_js_1.createProjectionState)(),
            activeValid: false, activeLeafId: undefined, activeAtTip: false, activeMsgNodes: [], approxBytes: 4096,
        };
        const fd = node_fs_1.default.openSync(file, 'r');
        const state = (0, session_files_js_1.createProjectionState)();
        let endsNl = false;
        try {
            buildCountForTest++;
            ({ endsNl } = await scanRange(fd, 0, stats.size, 0, candidate, state, cacheConfig, (batch, st) => appendScannedLines(index, batch, st)));
        }
        finally {
            node_fs_1.default.closeSync(fd);
        }
        const verified = (0, session_files_js_1.stableAnchoredDigest)(file, stats, preDigest);
        if (!verified || !(0, session_files_js_1.sameInodeUnchangedOrGrown)(stats, node_fs_1.default.statSync(file)))
            continue;
        index.endsNl = endsNl;
        index.digest = endsNl ? verified : undefined;
        index.endState = state;
        await new Promise(r => setImmediate(r));
        return index;
    }
    throw new Error(`Transcript changed during index build: ${file}`);
}
async function refreshOrBuild(candidate, variant) {
    const file = candidate.file, stats = node_fs_1.default.statSync(file);
    const existing = indexCache.get(file);
    if (existing && existing.variant === variant) {
        if ((0, session_files_js_1.sameFile)(existing.stats, stats))
            return existing;
        if (await extendOffsetIndex(existing, candidate, stats)) {
            pruneIndexCache(0, file);
            return existing;
        }
        indexCache.delete(file);
    }
    const index = await buildOffsetIndex(candidate, variant);
    // Bounded catch-up for appends that landed during the async build so nonstop writers still answer.
    for (let pass = 0; pass < MAX_CATCHUP_EXTENDS && index.endsNl && index.digest; pass++) {
        const latest = node_fs_1.default.statSync(file);
        if ((0, session_files_js_1.sameFile)(index.stats, latest) || !(await extendOffsetIndex(index, candidate, latest)))
            break;
    }
    indexCache.delete(file);
    pruneIndexCache(index.approxBytes);
    indexCache.set(file, index);
    return index;
}
async function ensureFreshIndex(filePath, signal) {
    const candidate = (0, session_files_js_1.normalizeSessionSource)(filePath), variant = (0, session_files_js_1.messageVariant)(candidate);
    const stats = node_fs_1.default.statSync(candidate.file), cached = indexCache.get(candidate.file);
    if (cached && cached.variant === variant && (0, session_files_js_1.sameFile)(cached.stats, stats)) {
        indexCache.delete(candidate.file);
        indexCache.set(candidate.file, cached);
        return cached;
    }
    const flightKey = `${candidate.file}\0${variant}`;
    let flight = inFlight.get(flightKey);
    if (!flight) {
        flight = runSerialized(() => refreshOrBuild(candidate, variant)).finally(() => {
            if (inFlight.get(flightKey) === flight)
                inFlight.delete(flightKey);
        });
        inFlight.set(flightKey, flight);
    }
    return awaitWithAbort(flight, signal);
}
function findCheckpoint(checkpoints, nodeIdx) {
    let lo = 0, hi = checkpoints.length - 1;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (checkpoints[mid].nodeIdx <= nodeIdx)
            lo = mid;
        else
            hi = mid - 1;
    }
    return checkpoints[lo];
}
function binarySearchAsc(sorted, target) {
    let lo = 0, hi = sorted.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1, v = sorted[mid];
        if (v === target)
            return mid;
        if (v < target)
            lo = mid + 1;
        else
            hi = mid - 1;
    }
    return -1;
}
async function materializeNodes(fd, index, candidate, targetNodes) {
    const out = new Map();
    if (!targetNodes.length)
        return out;
    const cacheConfig = (0, cache_retention_js_1.loadCacheRetentionConfig)(), estimateCost = (0, harness_pricing_js_1.createUsageCostEstimator)(candidate.harnessId);
    const targets = new Set(targetNodes);
    let cp = findCheckpoint(index.checkpoints, targetNodes[0]), state = (0, session_files_js_1.createProjectionState)(cp.state), cur = cp.nodeIdx;
    let sliceStart = node_perf_hooks_1.performance.now();
    for (const target of targetNodes) {
        const nextCp = findCheckpoint(index.checkpoints, target);
        if (nextCp.nodeIdx > cur) {
            cp = nextCp;
            state = (0, session_files_js_1.createProjectionState)(cp.state);
            cur = cp.nodeIdx;
        }
        for (; cur <= target; cur++) {
            const f = index.flags[cur], want = targets.has(cur);
            if (!want) {
                if (!(f & FLAG_CONTINUITY))
                    continue;
                if ((f & FLAG_CONTEXT_RESET) && !(f & FLAG_VISIBLE)) {
                    state.cacheExpiry = null;
                    continue;
                }
            }
            try {
                const len = index.lengths[cur], buf = Buffer.allocUnsafe(len);
                if ((0, session_files_js_1.readExact)(fd, buf, len, index.offsets[cur]) !== len)
                    continue;
                const { message } = (0, session_files_js_1.projectSessionEntry)((0, session_files_js_1.parseSessionEntry)(buf.toString('utf8')), candidate, state, estimateCost, cacheConfig);
                if (want && message)
                    out.set(cur, message);
            }
            catch { }
            if (node_perf_hooks_1.performance.now() - sliceStart >= YIELD_SLICE_MS) {
                await new Promise(r => setImmediate(r));
                sliceStart = node_perf_hooks_1.performance.now();
            }
        }
    }
    return out;
}
async function withValidatedRead(candidate, signal, read) {
    for (let attempt = 0; attempt < 2; attempt++) {
        const index = await ensureFreshIndex(candidate, signal);
        let fd = -1, stale = false;
        const openFd = () => {
            if (fd < 0) {
                fd = node_fs_1.default.openSync(index.file, 'r');
                if (!(0, session_files_js_1.sameInodeUnchangedOrGrown)(index.stats, node_fs_1.default.fstatSync(fd)))
                    stale = true;
            }
            return fd;
        };
        try {
            const value = await read(index, openFd);
            if (fd >= 0 && !(0, session_files_js_1.sameInodeUnchangedOrGrown)(index.stats, node_fs_1.default.fstatSync(fd)))
                stale = true;
            if (!stale)
                return value;
            indexCache.delete(index.file);
        }
        finally {
            if (fd >= 0)
                node_fs_1.default.closeSync(fd);
        }
    }
    throw new Error(`Transcript changed during indexed read: ${candidate.file}`);
}
async function readSessionPageAsync(filePath, options) {
    const candidate = (0, session_files_js_1.normalizeSessionSource)(filePath);
    return withValidatedRead(candidate, options.signal, async (index, openFd) => {
        const activeNodes = resolveActiveNodes(index, options.leafId);
        const totalMessages = activeNodes.length;
        let startIdx, endIdx, skippedRange = null;
        let catchup;
        if (options.after != null) {
            startIdx = Math.max(0, options.after + 1);
            endIdx = totalMessages - 1;
            if (options.tailLimit != null && options.tailLimit > 0) {
                const afterNode = options.after >= 0 && options.after < totalMessages ? activeNodes[options.after] : -1;
                const rawAfterId = afterNode >= 0 ? index.ids[afterNode] : undefined;
                catchup = { afterId: typeof rawAfterId === 'string' ? rawAfterId : null };
                const first = totalMessages - Math.min(300, options.tailLimit);
                if (first > startIdx) {
                    skippedRange = [startIdx, first];
                    startIdx = first;
                }
            }
        }
        else if (options.before != null) {
            endIdx = options.before - 1;
            startIdx = Math.max(0, endIdx - options.limit + 1);
        }
        else {
            endIdx = totalMessages - 1;
            startIdx = Math.max(0, endIdx - options.limit + 1);
        }
        if (startIdx > endIdx || totalMessages === 0)
            return { totalMessages, startIdx, endIdx, pageMessages: [], catchup };
        const pageNodes = activeNodes.slice(startIdx, endIdx + 1);
        const fd = openFd();
        if (skippedRange && catchup) {
            let sawAssistant = false;
            const skipTargets = [];
            for (let i = skippedRange[0]; i < skippedRange[1]; i++) {
                const n = activeNodes[i], f = index.flags[n];
                if (f & FLAG_ASSISTANT)
                    sawAssistant = true;
                if ((options.collectEchoes && (f & FLAG_USER)) || (f & FLAG_SET_MOOD))
                    skipTargets.push(n);
            }
            const skipRows = skipTargets.length ? [...(await materializeNodes(fd, index, candidate, skipTargets)).values()] : [];
            catchup.skipped = (0, transcript_catchup_js_1.catchupEffects)(skipRows, 0, skipRows.length, !!options.collectEchoes);
            if (sawAssistant)
                catchup.skipped.assistant = true;
        }
        const sparseTaskPairs = [];
        let readTargets = pageNodes;
        if (index.taskNodes.length && pageNodes.some(n => (index.flags[n] & FLAG_TASK_CALL) !== 0)) {
            const merged = new Set(pageNodes);
            for (const tn of index.taskNodes) {
                const msgIdx = binarySearchAsc(activeNodes, tn);
                if (msgIdx >= 0) {
                    sparseTaskPairs.push({ msgIdx, nodeIdx: tn });
                    merged.add(tn);
                }
            }
            readTargets = [...merged].sort((a, b) => a - b);
        }
        const projected = await materializeNodes(fd, index, candidate, readTargets);
        const pageMessages = pageNodes.flatMap(n => { const m = projected.get(n); return m ? [m] : []; });
        const sparseTaskEntries = sparseTaskPairs.length
            ? sparseTaskPairs.flatMap(({ msgIdx, nodeIdx }) => { const m = projected.get(nodeIdx); return m ? [{ msgIdx, msg: m }] : []; })
            : undefined;
        return { totalMessages, startIdx, endIdx, pageMessages, catchup, sparseTaskEntries };
    });
}
async function readSessionMessageByIdAsync(filePath, entryId, legacyIndex, signal) {
    const candidate = (0, session_files_js_1.normalizeSessionSource)(filePath);
    return withValidatedRead(candidate, signal, async (index, openFd) => {
        let nodeIdx = index.msgById.get(entryId);
        if (nodeIdx === undefined && legacyIndex != null && Number.isSafeInteger(legacyIndex) && legacyIndex >= 0) {
            nodeIdx = resolveActiveNodes(index)[legacyIndex];
        }
        return nodeIdx === undefined ? null : ((await materializeNodes(openFd(), index, candidate, [nodeIdx])).get(nodeIdx) || null);
    });
}
async function readLastAssistantMessageAsync(filePath, signal) {
    const candidate = (0, session_files_js_1.normalizeSessionSource)(filePath);
    return withValidatedRead(candidate, signal, async (index, openFd) => {
        const activeNodes = resolveActiveNodes(index);
        for (let i = activeNodes.length - 1; i >= 0; i--) {
            if (index.flags[activeNodes[i]] & FLAG_ASSISTANT) {
                return (await materializeNodes(openFd(), index, candidate, [activeNodes[i]])).get(activeNodes[i]) || null;
            }
        }
        return null;
    });
}
/** O(1) count when the offset index is warm and fresh; null otherwise. */
function getCachedOffsetMessageCount(filePath) {
    const candidate = (0, session_files_js_1.normalizeSessionSource)(filePath), cached = indexCache.get(candidate.file);
    if (!cached || cached.variant !== (0, session_files_js_1.messageVariant)(candidate))
        return null;
    let stats;
    try {
        stats = node_fs_1.default.statSync(candidate.file);
    }
    catch {
        return null;
    }
    return (0, session_files_js_1.sameFile)(cached.stats, stats) ? resolveActiveNodes(cached).length : null;
}
