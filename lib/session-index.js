// Generated from src/core/session-index.ts; edit that source and run npm run build:core.
"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.waitForReindex = exports.isReindexDeferred = exports.isReindexing = void 0;
exports.setSkillRoots = setSkillRoots;
exports.scanSessions = scanSessions;
exports.getSearchText = getSearchText;
exports.getSessionInfo = getSessionInfo;
exports.waitForCompaction = waitForCompaction;
exports.getSkillActivations = getSkillActivations;
exports.flushIndex = flushIndex;
exports.resetForTests = resetForTests;
/**
 * Persistent index of derived session data (list metadata, search text,
 * skill activations), validated by `(mtimeMs, size)` under
 * ~/.pi/dish/session-index/ so only changed files are re-parsed. Stale files
 * beyond `PI_DISH_INDEX_SYNC_BUDGET` are queued for a background build; a file
 * that only grew is extended from the appended byte range.
 */
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const dish_store_1 = require("./dish-store");
const cache_retention_1 = require("./cache-retention");
const session_metadata_1 = require("./session-metadata");
const helper_values_1 = require("./helper-values");
const session_index_data_1 = require("./session-index-data");
const session_key_1 = require("./session-key");
const session_files_js_1 = require("./session-files.js");
const session_discovery_js_1 = require("./session-discovery.js");
const session_offset_index_js_1 = require("./session-offset-index.js");
const private_sessions_js_1 = require("./private-sessions.js");
const harnesses_js_1 = require("./harnesses.js");
const agy_brain_js_1 = require("./agy-brain.js");
const skill_mining_js_1 = require("./skill-mining.js");
const harness_pricing_js_1 = require("./harness-pricing.js");
const cache_lifetime_js_1 = require("./cache-lifetime.js");
const plan_limits_js_1 = require("./plan-limits.js");
const http_boundary_1 = require("./http-boundary");
function scanContext() {
    const revisions = new Map();
    const estimators = new Map();
    return {
        cacheConfig: (0, cache_retention_1.loadCacheRetentionConfig)(),
        estimateCost(harnessId) {
            let estimate = estimators.get(harnessId);
            if (!estimate) {
                estimate = (0, harness_pricing_js_1.createUsageCostEstimator)(harnessId);
                estimators.set(harnessId, estimate);
            }
            return estimate;
        },
        harnessRevision(harnessId) {
            let revision = revisions.get(harnessId);
            if (revision === undefined) {
                revision = (0, harness_pricing_js_1.pricingRevision)(harnessId);
                revisions.set(harnessId, revision);
            }
            return revision;
        },
    };
}
function persistedFlag(value) {
    return value === undefined || value === 0 || value === 1 || value === false || value === true;
}
const SYNC_BUDGET_DEFAULT = 20;
const EXTEND_PERSIST_DEFAULT = 8 * 1024 * 1024;
// Measured ~50 ms sync indexFile stall at 8 MiB on real-shape transcripts (~102 ms dense).
const ASYNC_INDEX_DEFAULT = 8 * 1024 * 1024;
const REINDEX_CHUNK_BYTES = 512 * 1024, REINDEX_YIELD_MS = 6, REINDEX_CONCURRENCY = 2, REINDEX_RETRY_BASE_MS = 5_000;
const REINDEX_PAUSE_STEP_MS = 20, REINDEX_PAUSE_MAX_MS = 30_000, SKILL_HOLD_MAX = 64;
const FLUSH_MS = 500, FLUSH_BYTES = 1024 * 1024, AL_FLUSH_BUDGET_BYTES = 256 * 1024, COMPACT_YIELD_BYTES = 1024 * 1024;
const SEARCH_IDLE_MS = 15 * 60_000;
const COMPACT_MIN_DEAD_BYTES = 1_000_000;
// Bumping a schema version re-indexes stale entries through the bounded backlog.
const META_SCHEMA_VERSION = 18;
const TEXT_SCHEMA_VERSION = 3;
const SKILLS_SCHEMA_VERSION = 1;
// Skill dir -> SKILL.md path, to attribute reads of `references/foo.md`. A roots
// change does not re-mine indexed files; attribution catches up on next change.
let skillCtx = { roots: new Map() };
function setSkillRoots(skillFilePaths) {
    const roots = new Map();
    for (const p of skillFilePaths || []) {
        if (typeof p === 'string' && p)
            roots.set(node_path_1.default.dirname(p), p);
    }
    skillCtx = { roots };
}
function logFile(filePath, fd) {
    const { dev, ino } = node_fs_1.default.fstatSync(fd);
    return { filePath, dev, ino };
}
class TextRange {
    log;
    offset;
    bytes;
    constructor(log, offset, bytes) {
        this.log = log;
        this.offset = offset;
        this.bytes = bytes;
    }
    read(file, entry) {
        const line = readByteRange(this.log.filePath, this.offset, this.offset + this.bytes, this.log);
        const row = JSON.parse(line);
        if (!(0, helper_values_1.record)(row) || row.f !== file || row.m !== entry.mtimeMs || row.s !== entry.size ||
            (row.ver ?? 0) !== entry.version || typeof row.t !== 'string')
            throw new Error('Stale search text range');
        return row.t;
    }
}
// A typed query usually scans the same files on consecutive keystrokes. Reuse
// those decodes for the burst, not for the lifetime of the server. Dirty text
// lives on the entry itself and is never discarded by this timer.
let hotText = new WeakMap();
let idleTimer;
function clearHotText() {
    clearTimeout(idleTimer);
    idleTimer = undefined;
    hotText = new WeakMap();
}
function searchText(file, entry) {
    const text = entry.text;
    if (typeof text === 'string')
        return text;
    if (idleTimer)
        idleTimer.refresh();
    else
        idleTimer = setTimeout(clearHotText, SEARCH_IDLE_MS).unref();
    let value = hotText.get(text);
    if (value === undefined) {
        value = text.read(file, entry);
        hotText.set(text, value);
    }
    return value;
}
/** Keep only the incomplete record across reads. Decode after finding the LF
 * byte, including when a UTF-8 character straddles two reads. */
function* logLines(fd) {
    let data = Buffer.allocUnsafe(256 * 1024);
    let tail = 0, offset = 0;
    for (;;) {
        if (tail === data.length) {
            const larger = Buffer.allocUnsafe(data.length * 2);
            data.copy(larger);
            data = larger;
        }
        const n = node_fs_1.default.readSync(fd, data, tail, data.length - tail, null);
        if (!n) {
            if (tail)
                yield { line: data.toString('utf8', 0, tail), offset, bytes: tail, last: true };
            return;
        }
        const chunk = data.subarray(0, tail + n);
        let start = 0;
        for (let end = chunk.indexOf(10, tail); end >= 0; end = chunk.indexOf(10, start)) {
            yield { line: chunk.toString('utf8', start, end), offset: offset + start, bytes: end - start, last: false };
            start = end + 1;
        }
        tail = chunk.length - start;
        if (start && tail)
            chunk.copyWithin(0, start);
        offset += start;
    }
}
/** One append-only NDJSON file: load-latest-wins, buffered appends, compaction. */
class NdjsonLog {
    filePath;
    buffer = [];
    bufferedBytes = 0;
    liveBytes = 0;
    deadBytes = 0;
    onFlushed = null;
    compactRetryAt = 0;
    unterminated = false;
    constructor(filePath) {
        this.filePath = filePath;
    }
    /** Latest line per file wins; an unparseable (torn) line is counted dead.
     * When `matchStamp` is given, rows that do not match the committed meta stamp
     * (uncommitted WAL rows ahead of meta, or orphans) are skipped as dead bytes. */
    load(coldText = false, matchStamp) {
        const entries = new Map();
        let fd;
        try {
            fd = node_fs_1.default.openSync(this.filePath, 'r');
            const log = logFile(this.filePath, fd);
            for (const { line, offset, bytes, last } of logLines(fd)) {
                this.unterminated = last;
                if (!line)
                    continue;
                let obj;
                try {
                    obj = JSON.parse(line);
                }
                catch {
                    this.deadBytes += bytes;
                    continue;
                }
                if (!(0, helper_values_1.record)(obj) || typeof obj.f !== 'string') {
                    this.deadBytes += bytes;
                    continue;
                }
                const prev = entries.get(obj.f);
                const target = matchStamp?.(obj.f);
                if (matchStamp && !target) {
                    this.deadBytes += bytes;
                    continue;
                }
                if (obj.del) {
                    if (prev && target && prev.m === target.mtimeMs && prev.s === target.size) {
                        this.deadBytes += bytes;
                        continue;
                    }
                    if (prev)
                        this.deadBytes += prev._bytes;
                    entries.delete(obj.f);
                    this.deadBytes += bytes;
                }
                else {
                    if (target && (obj.m !== target.mtimeMs || obj.s !== target.size)) {
                        this.deadBytes += bytes;
                        continue;
                    }
                    if (prev)
                        this.deadBytes += prev._bytes;
                    if (coldText && typeof obj.t === 'string')
                        obj.t = new TextRange(log, offset, bytes);
                    entries.set(obj.f, { ...obj, f: obj.f, _bytes: bytes });
                }
            }
            for (const e of entries.values())
                this.liveBytes += e._bytes;
        }
        catch {
            entries.clear();
            this.deadBytes = 0;
        }
        finally {
            if (fd !== undefined)
                node_fs_1.default.closeSync(fd);
        }
        return entries;
    }
    append(obj, entry) {
        const line = JSON.stringify(obj), bytes = Buffer.byteLength(line);
        const pending = { file: (0, helper_values_1.record)(obj) && typeof obj.f === 'string' ? obj.f : '', isDel: !!((0, helper_values_1.record)(obj) && obj.del), line, bytes };
        if (entry && ('text' in entry || 'info' in entry)) {
            pending.entry = entry;
            pending.size = entry.size;
        }
        this.buffer.push(pending);
        this.bufferedBytes += bytes + 1;
        this.liveBytes += bytes;
        return bytes;
    }
    discardBuffer(failed = false) {
        if (failed) {
            for (const { entry, size } of this.buffer) {
                if (entry && 'info' in entry) {
                    entry.persistedSize = 0;
                    entry.lastAttemptSize = size;
                }
            }
        }
        this.buffer = [];
        this.bufferedBytes = 0;
    }
    flush() {
        if (!this.buffer.length)
            return true;
        const chunk = this.buffer.length === 1 ? this.buffer[0].line + '\n' : this.buffer.map(p => p.line).join('\n') + '\n';
        let fd;
        let ok = false;
        try {
            node_fs_1.default.mkdirSync(node_path_1.default.dirname(this.filePath), { recursive: true });
            fd = node_fs_1.default.openSync(this.filePath, 'a');
            const stats = node_fs_1.default.fstatSync(fd);
            const log = { filePath: this.filePath, dev: stats.dev, ino: stats.ino };
            let offset = stats.size;
            if (this.unterminated) {
                node_fs_1.default.writeFileSync(fd, '\n');
                offset++;
            }
            node_fs_1.default.writeFileSync(fd, chunk);
            this.unterminated = false;
            for (const { entry, bytes, size } of this.buffer) {
                // An in-memory extension can outrun the delayed write of its base.
                if (entry && 'text' in entry && entry.size === size)
                    entry.text = new TextRange(log, offset, bytes);
                if (entry && 'info' in entry && size !== undefined) {
                    entry.persistedSize = size;
                    entry.lastAttemptSize = undefined;
                }
                offset += bytes + 1;
            }
            this.onFlushed?.(this.buffer);
            ok = true;
            return true;
        }
        catch (e) {
            this.unterminated = true;
            console.error(`session-index: append to ${this.filePath} failed:`, (0, http_boundary_1.errorMessage)(e));
            return false;
        }
        finally {
            if (fd !== undefined)
                node_fs_1.default.closeSync(fd);
            this.discardBuffer(!ok);
        }
    }
    /** Publish new offsets only after the whole replacement is visible (used for small meta/skills logs). */
    compact(entries, encode) {
        this.flush();
        const tmp = this.filePath + '.tmp';
        let bytes = 0;
        const sizes = [];
        try {
            node_fs_1.default.mkdirSync(node_path_1.default.dirname(this.filePath), { recursive: true });
            const fd = node_fs_1.default.openSync(tmp, 'w');
            try {
                for (const [file, entry] of entries) {
                    const line = JSON.stringify(encode(file, entry));
                    const size = Buffer.byteLength(line);
                    node_fs_1.default.writeFileSync(fd, line + '\n');
                    sizes.push(size);
                    bytes += size;
                }
            }
            finally {
                node_fs_1.default.closeSync(fd);
            }
            node_fs_1.default.renameSync(tmp, this.filePath);
            let i = 0;
            for (const entry of entries.values())
                entry._bytes = sizes[i++];
            this.finishCompaction(bytes, 0);
        }
        catch (e) {
            this.failCompaction();
            try {
                node_fs_1.default.rmSync(tmp, { force: true });
            }
            catch { }
            console.error(`session-index: compact of ${this.filePath} failed:`, (0, http_boundary_1.errorMessage)(e));
        }
    }
    finishCompaction(live, dead) { this.unterminated = false; this.liveBytes = live; this.deadBytes = dead; this.compactRetryAt = 0; }
    failCompaction() { this.compactRetryAt = Math.max(this.deadBytes * 2, COMPACT_MIN_DEAD_BYTES * 2); }
    markDead(bytes) {
        this.deadBytes += bytes;
        this.liveBytes = Math.max(0, this.liveBytes - bytes);
    }
    needsCompaction() {
        return this.deadBytes > COMPACT_MIN_DEAD_BYTES && this.deadBytes > this.liveBytes &&
            this.deadBytes >= this.compactRetryAt;
    }
}
// dir -> state; dishDir() re-reads HOME per call (tests swap it).
const states = new Map();
function getState() {
    const dir = node_path_1.default.join((0, dish_store_1.dishDir)(), 'session-index');
    let st = states.get(dir);
    if (!st) {
        st = {
            dir,
            metaLog: new NdjsonLog(node_path_1.default.join(dir, 'meta.ndjson')),
            textLog: new NdjsonLog(node_path_1.default.join(dir, 'text.ndjson')),
            skillsLog: new NdjsonLog(node_path_1.default.join(dir, 'skills.ndjson')),
            meta: new Map(),
            text: new Map(),
            skills: new Map(),
            backlog: new Map(), // file -> candidate pending background indexing
            alPending: new Set(), persistQueue: new Set(), persistDone: null, persistFinish: null, textCompacting: null,
            reindexing: new Map(), reindexQueue: new Map(), reindexRunning: 0, reindexFailed: new Map(),
            flushTimer: null,
            building: false,
        };
        for (const [f, e] of st.metaLog.load()) {
            const info = decodeIndexedInfo(e.v);
            if (!info || !(0, helper_values_1.finite)(e.m) || !(0, helper_values_1.finite)(e.s) ||
                !(e.p === undefined || typeof e.p === 'string') ||
                !(e.pv === undefined || (0, helper_values_1.finite)(e.pv)) ||
                !(e.pr === undefined || typeof e.pr === 'string') ||
                !(e.cr === undefined || typeof e.cr === 'string')) {
                st.metaLog.markDead(e._bytes);
                continue;
            }
            st.meta.set(f, {
                mtimeMs: e.m, size: e.s, persistedSize: e.s, info,
                ctimeMs: (0, helper_values_1.finite)(e.c) ? e.c : undefined, dev: (0, helper_values_1.finite)(e.d) ? e.d : undefined, ino: (0, helper_values_1.finite)(e.i) ? e.i : undefined,
                version: (0, helper_values_1.finite)(e.ver) ? e.ver : 0,
                profileId: typeof e.p === 'string' ? e.p : 'pi-v3', profileVersion: (0, helper_values_1.finite)(e.pv) ? e.pv : 1,
                pricingRevision: typeof e.pr === 'string' ? e.pr : 'native',
                cacheRetentionRevision: typeof e.cr === 'string' ? e.cr : '', _bytes: e._bytes,
            });
        }
        const metaStamp = (f) => st.meta.get(f);
        for (const [f, e] of st.textLog.load(true, metaStamp)) {
            if (!(0, helper_values_1.finite)(e.m) || !(0, helper_values_1.finite)(e.s) || !(e.t instanceof TextRange) ||
                !persistedFlag(e.nl) ||
                !persistedFlag(e.tr) ||
                !(e.l === undefined || e.l === null || typeof e.l === 'string')) {
                st.textLog.markDead(e._bytes);
                continue;
            }
            st.text.set(f, {
                mtimeMs: e.m, size: e.s, text: e.t, endsNl: !!e.nl,
                version: (0, helper_values_1.finite)(e.ver) ? e.ver : 0, tree: !!e.tr,
                leafId: typeof e.l === 'string' ? e.l : null, activeLeafChecked: e.al === 1, _bytes: e._bytes,
            });
        }
        for (const [f, e] of st.skillsLog.load(false, metaStamp)) {
            const records = (0, session_index_data_1.decodeSkillRecords)(e.r);
            const state = e.st == null ? null : (0, session_index_data_1.decodeSkillState)(e.st);
            if (!(0, helper_values_1.finite)(e.m) || !(0, helper_values_1.finite)(e.s) || !records || (e.st != null && !state)) {
                st.skillsLog.markDead(e._bytes);
                continue;
            }
            st.skills.set(f, {
                mtimeMs: e.m, size: e.s, records, state,
                version: (0, helper_values_1.finite)(e.ver) ? e.ver : 0, _bytes: e._bytes,
            });
        }
        states.set(dir, st);
        if (st.textLog.needsCompaction())
            compactText(st);
        if (st.skillsLog.needsCompaction())
            compactSkills(st);
        if (st.metaLog.needsCompaction())
            compactMeta(st);
    }
    return st;
}
const encodeMeta = (f, e) => ({ f, m: e.mtimeMs, s: e.size, c: e.ctimeMs, d: e.dev, i: e.ino, ver: META_SCHEMA_VERSION, p: e.profileId, pv: e.profileVersion, pr: e.pricingRevision, cr: e.cacheRetentionRevision, v: e.info });
const encodeText = (f, e) => ({
    f, m: e.mtimeMs, s: e.size, ver: e.version,
    nl: e.endsNl ? 1 : 0, tr: e.tree ? 1 : 0, l: e.leafId || undefined,
    ...(e.activeLeafChecked ? { al: 1 } : {}),
    t: typeof e.text === 'string' ? e.text : e.text.read(f, e),
});
const encodeSkills = (f, e) => ({ f, m: e.mtimeMs, s: e.size, ver: SKILLS_SCHEMA_VERSION, st: e.state || undefined, r: e.records });
function compactMeta(st) { st.metaLog.compact(st.meta, encodeMeta); }
function compactSkills(st) { st.skillsLog.compact(st.skills, encodeSkills); }
/** Read/validate one snapshotted text row using the shared old-log fd; reuses raw bytes when unchanged. */
function readCompactedTextLine(srcFd, srcLog, file, row) {
    if (typeof row.text === 'string')
        return Buffer.from(JSON.stringify(encodeText(file, row)) + '\n');
    if (srcFd === undefined || !srcLog || row.text.log.dev !== srcLog.dev || row.text.log.ino !== srcLog.ino)
        throw new Error('Replaced search log');
    const buf = Buffer.allocUnsafe(row.text.bytes + 1);
    for (let n = 0; n < row.text.bytes;) {
        const c = node_fs_1.default.readSync(srcFd, buf, n, row.text.bytes - n, row.text.offset + n);
        if (!c)
            throw new Error('Short index read');
        n += c;
    }
    const parsed = JSON.parse(buf.toString('utf8', 0, row.text.bytes));
    if (!(0, helper_values_1.record)(parsed) || parsed.f !== file || parsed.m !== row.mtimeMs || parsed.s !== row.size ||
        (parsed.ver ?? 0) !== row.version || typeof parsed.t !== 'string')
        throw new Error('Stale search text range');
    if (!!parsed.nl === row.endsNl && !!parsed.tr === row.tree && (typeof parsed.l === 'string' ? parsed.l : null) === row.leafId &&
        (parsed.al === 1) === !!row.activeLeafChecked) {
        buf[row.text.bytes] = 10;
        return buf;
    }
    return Buffer.from(JSON.stringify(encodeText(file, { ...row, text: parsed.t })) + '\n');
}
/** Non-blocking time-sliced compaction of text.ndjson; small logs (<1 MiB live) finish synchronously in slice 0. */
function compactText(st) {
    if (st.textCompacting)
        return;
    const log = st.textLog;
    if (!log.flush())
        return;
    const snap = [...st.text.entries()].map(([file, entry]) => ({ file, entry, row: { ...entry } }));
    const tmp = log.filePath + '.tmp', delta = [];
    const onFlushed = (items) => { delta.push(...items); };
    let tmpFd, srcFd, aborted = false, cleaned = false;
    const cleanup = (rmTmp) => {
        if (cleaned)
            return;
        cleaned = true;
        if (log.onFlushed === onFlushed)
            log.onFlushed = null;
        if (tmpFd !== undefined) {
            try {
                node_fs_1.default.closeSync(tmpFd);
            }
            catch { }
            tmpFd = undefined;
        }
        if (srcFd !== undefined) {
            try {
                node_fs_1.default.closeSync(srcFd);
            }
            catch { }
            srcFd = undefined;
        }
        if (rmTmp)
            try {
                node_fs_1.default.rmSync(tmp, { force: true });
            }
            catch { }
        if (st.textCompacting === handle)
            st.textCompacting = null;
    };
    const handle = { promise: Promise.resolve(), abort: () => { aborted = true; cleanup(true); } };
    st.textCompacting = handle;
    const run = async () => {
        try {
            node_fs_1.default.mkdirSync(node_path_1.default.dirname(log.filePath), { recursive: true });
            tmpFd = node_fs_1.default.openSync(tmp, 'w');
            const newLog = logFile(log.filePath, tmpFd);
            let srcLog;
            try {
                srcFd = node_fs_1.default.openSync(log.filePath, 'r');
                srcLog = logFile(log.filePath, srcFd);
            }
            catch { }
            log.onFlushed = onFlushed;
            let offset = 0, dead = 0, sliceBytes = 0, deadline = performance.now() + REINDEX_YIELD_MS;
            const written = new Map();
            const skipped = [], compactedAl = [];
            const recordWrite = (file, bytes, isDel, entry, size) => {
                const prev = written.get(file);
                if (prev)
                    dead += prev.bytes;
                if (isDel) {
                    written.delete(file);
                    dead += bytes;
                }
                else
                    written.set(file, { entry, size, offset, bytes });
                offset += bytes + 1;
            };
            for (let i = 0; i < snap.length; i++) {
                const { file, entry, row } = snap[i];
                let lineBuf;
                try {
                    lineBuf = readCompactedTextLine(srcFd, srcLog, file, row);
                }
                catch {
                    skipped.push({ file, entry, size: row.size });
                    continue;
                }
                node_fs_1.default.writeFileSync(tmpFd, lineBuf);
                recordWrite(file, lineBuf.length - 1, false, entry, row.size);
                if (row.activeLeafChecked)
                    compactedAl.push(file);
                sliceBytes += lineBuf.length - 1;
                if (i < snap.length - 1 && sliceBytes >= COMPACT_YIELD_BYTES && performance.now() >= deadline) {
                    await new Promise(r => setImmediate(r));
                    if (aborted || states.get(st.dir) !== st) {
                        cleanup(true);
                        return;
                    }
                    sliceBytes = 0;
                    deadline = performance.now() + REINDEX_YIELD_MS;
                }
            }
            if (aborted || states.get(st.dir) !== st) {
                cleanup(true);
                return;
            }
            for (const d of delta) {
                node_fs_1.default.writeFileSync(tmpFd, d.line + '\n');
                recordWrite(d.file, d.bytes, d.isDel, d.entry && 'text' in d.entry ? d.entry : undefined, d.size);
            }
            node_fs_1.default.closeSync(tmpFd);
            tmpFd = undefined;
            if (srcFd !== undefined) {
                node_fs_1.default.closeSync(srcFd);
                srcFd = undefined;
            }
            node_fs_1.default.renameSync(tmp, log.filePath);
            let live = 0;
            for (const [file, w] of written) {
                live += w.bytes;
                const cur = st.text.get(file);
                if (!cur || cur !== w.entry)
                    continue;
                cur._bytes = w.bytes;
                if (cur.size === w.size && cur.text instanceof TextRange)
                    cur.text = new TextRange(newLog, w.offset, w.bytes);
            }
            for (const p of log.buffer) {
                const prev = written.get(p.file);
                if (prev) {
                    live -= prev.bytes;
                    dead += prev.bytes;
                    written.delete(p.file);
                }
                live += p.bytes;
            }
            for (const s of skipped) {
                const cur = st.text.get(s.file);
                if (!written.has(s.file) && cur === s.entry && cur.size === s.size)
                    st.text.delete(s.file);
            }
            for (const file of compactedAl)
                st.alPending.delete(file);
            log.finishCompaction(live, dead);
            cleanup(false);
        }
        catch (e) {
            log.failCompaction();
            cleanup(true);
            console.error(`session-index: compact of ${log.filePath} failed:`, (0, http_boundary_1.errorMessage)(e));
        }
    };
    handle.promise = run();
}
const routeIdentities = new Map();
const ROUTE_IDENTITY_CACHE_MAX = 4096;
function routeIdentity(routeId) {
    let entry = routeIdentities.get(routeId);
    if (!entry) {
        const identity = (0, session_key_1.resolveSessionRoute)(routeId);
        entry = {
            harnessId: identity.harnessId, nativeSessionId: identity.nativeSessionId,
            sessionKey: (0, session_key_1.encodeSessionKey)(identity.harnessId, identity.nativeSessionId),
            canonical: (0, session_key_1.canonicalSessionId)(routeId) === routeId,
        };
        if (routeIdentities.size >= ROUTE_IDENTITY_CACHE_MAX)
            routeIdentities.clear();
        routeIdentities.set(routeId, entry);
    }
    return entry;
}
/** Validate explicit source identity; a path alone cannot establish a profile. */
function normalize(input) {
    if (!(0, helper_values_1.record)(input) || typeof input.file !== 'string' || !input.file ||
        typeof input.profileId !== 'string' || !(0, helper_values_1.finite)(input.profileVersion) ||
        !(input.parentSession === null || typeof input.parentSession === 'string'))
        throw new TypeError('Expected explicit SessionSource');
    const identity = routeIdentity(input.routeId);
    if (identity.harnessId !== input.harnessId || identity.nativeSessionId !== input.nativeSessionId ||
        identity.sessionKey !== input.sessionKey || !identity.canonical)
        throw new TypeError('Invalid SessionSource identity');
    return input;
}
function decodeIndexedInfo(value) {
    const info = (0, session_metadata_1.decodeSessionInfo)(value);
    if (!info || !(0, helper_values_1.record)(value) || typeof value.profileId !== 'string' || !(0, helper_values_1.finite)(value.profileVersion))
        return null;
    const usage = (0, session_index_data_1.decodeUsage)(value.usage);
    if (!usage)
        return null;
    try {
        const identity = (0, session_key_1.resolveSessionRoute)(value.sessionKey);
        if (identity.harnessId !== value.harnessId || identity.nativeSessionId !== value.nativeSessionId)
            return null;
        return { ...info, ...identity, sessionKey: (0, session_key_1.encodeSessionKey)(identity.harnessId, identity.nativeSessionId),
            profileId: value.profileId, profileVersion: value.profileVersion, usage };
    }
    catch {
        return null;
    }
}
function commitFullIndex(st, candidate, stats, ctx, baseInfo, usage, search, mined, endsNl, cacheEntries, rateSamples, flushNow = false) {
    const agyBrainProbes = candidate.harnessId === 'agy' && candidate.profileId !== agy_brain_js_1.AGY_BRAIN_PROFILE_ID
        ? (0, agy_brain_js_1.readAgyBrainCacheProbeEntries)(candidate.nativeSessionId) : null;
    if (agyBrainProbes)
        (0, cache_lifetime_js_1.observeCacheLifetimeFromEntries)(agyBrainProbes.entries, agyBrainProbes.file, agy_brain_js_1.AGY_BRAIN_PROFILE_ID);
    else if (cacheEntries)
        (0, cache_lifetime_js_1.observeCacheLifetimeFromEntries)(cacheEntries, candidate.file, candidate.profileId);
    if (rateSamples.length)
        (0, plan_limits_js_1.recordPlanLimitSamples)(rateSamples);
    const info = {
        ...baseInfo, sessionKey: candidate.sessionKey, harnessId: candidate.harnessId, nativeSessionId: candidate.nativeSessionId,
        profileId: candidate.profileId, profileVersion: candidate.profileVersion, usage,
    };
    persistEntries(st, candidate.file, { mtimeMs: stats.mtimeMs, size: stats.size, persistedSize: stats.size, ctimeMs: stats.ctimeMs, dev: stats.dev, ino: stats.ino, version: META_SCHEMA_VERSION, profileId: candidate.profileId, profileVersion: candidate.profileVersion, pricingRevision: ctx.harnessRevision(candidate.harnessId), cacheRetentionRevision: ctx.cacheConfig.revision, info }, { mtimeMs: stats.mtimeMs, size: stats.size, version: TEXT_SCHEMA_VERSION, text: search.text, tree: search.tree, leafId: search.leafId, endsNl, activeLeafChecked: true }, { mtimeMs: stats.mtimeMs, size: stats.size, version: SKILLS_SCHEMA_VERSION, records: mined.records, state: mined.state }, flushNow);
    st.reindexFailed.delete(candidate.file);
    return info;
}
/** Parse one file once and update all index tables + their logs. */
function indexFile(st, candidate, stats, ctx) {
    const { entries, endsNl } = (0, session_files_js_1.readSessionFileEntries)(candidate.file, stats, candidate.profileId);
    const search = (0, session_files_js_1.buildSearchIndexFromEntries)(entries, candidate.profileId);
    (0, session_index_data_1.checkSearchLeaf)(search);
    return commitFullIndex(st, candidate, stats, ctx, (0, session_metadata_1.sessionInfoFromEntries)(entries, stats.mtime, candidate, ctx.cacheConfig), (0, session_files_js_1.buildIndexedUsageFromEntries)(entries, candidate, ctx.estimateCost(candidate.harnessId)), search, 
    // Public Pi routes stay raw ids; alternate harnesses need the encoded tuple to avoid cross-corpus clashes.
    (0, skill_mining_js_1.mineSkillsFromEntries)(entries, { sessionId: candidate.harnessId === 'pi' ? candidate.nativeSessionId : candidate.sessionKey, skillCtx }), endsNl, entries, (0, plan_limits_js_1.extractRateLimitSamples)(entries));
}
/** Detect pre-deploy OMP rows saved with an activeLeafId side entry as leafId without bumping schema versions. */
function hasStaleOmpLeaf(st, candidate, cachedText) {
    if (candidate.profileId !== 'omp-v1' || !cachedText.tree || !cachedText.leafId || cachedText.activeLeafChecked)
        return false;
    let tail;
    try {
        tail = (0, session_files_js_1.readSessionTailEntry)(candidate);
    }
    catch {
        return true;
    }
    if (!(0, helper_values_1.record)(tail) || (tail.id === cachedText.leafId && (0, session_files_js_1.entryActiveLeaf)(tail, candidate.profileId) !== tail.id))
        return true;
    cachedText.activeLeafChecked = true;
    st.alPending.add(candidate.file);
    return false;
}
function isEntryFresh(st, file, candidate, stats, ctx) {
    const cached = st.meta.get(file);
    const cachedText = st.text.get(file);
    const cachedSkills = st.skills.get(file);
    // The skills table participates in staleness; without it a pre-skills index
    // would report zero skill usage for the whole historical corpus.
    return !!(cached && cached.version === META_SCHEMA_VERSION &&
        cached.info.sessionKey === candidate.sessionKey && cached.info.nativeSessionId === candidate.nativeSessionId &&
        cached.profileId === candidate.profileId && cached.profileVersion === candidate.profileVersion &&
        cached.pricingRevision === ctx.harnessRevision(candidate.harnessId) &&
        cached.cacheRetentionRevision === ctx.cacheConfig.revision &&
        cachedText && cachedText.version === TEXT_SCHEMA_VERSION &&
        cachedSkills && cachedSkills.version === SKILLS_SCHEMA_VERSION &&
        cached.mtimeMs === stats.mtimeMs && cached.size === stats.size &&
        cached.ctimeMs === stats.ctimeMs && cached.dev === stats.dev && cached.ino === stats.ino &&
        cachedText.mtimeMs === stats.mtimeMs && cachedText.size === stats.size &&
        cachedSkills.mtimeMs === stats.mtimeMs && cachedSkills.size === stats.size &&
        !hasStaleOmpLeaf(st, candidate, cachedText));
}
/**
 * O(delta) refresh for a file that only grew along a plain chain from the
 * indexed leaf; anything else returns null so the caller re-indexes fully.
 * Persists once unsaved growth passes `PI_DISH_INDEX_PERSIST_BYTES` (8 MiB).
 */
function tryExtendIndexEntry(st, candidate, stats, ctx, persistBatch) {
    if (candidate.profileId === agy_brain_js_1.AGY_BRAIN_PROFILE_ID)
        return null;
    const file = candidate.file;
    const meta = st.meta.get(file), text = st.text.get(file), skills = st.skills.get(file);
    if (!meta || !text || !skills)
        return null;
    if (meta.version !== META_SCHEMA_VERSION || text.version !== TEXT_SCHEMA_VERSION ||
        skills.version !== SKILLS_SCHEMA_VERSION)
        return null;
    if (meta.info.sessionKey !== candidate.sessionKey || meta.info.nativeSessionId !== candidate.nativeSessionId)
        return null;
    if (meta.profileId !== candidate.profileId || meta.profileVersion !== candidate.profileVersion)
        return null;
    if (meta.pricingRevision !== ctx.harnessRevision(candidate.harnessId))
        return null;
    if (meta.cacheRetentionRevision !== ctx.cacheConfig.revision)
        return null;
    // The three tables are written together; extend only from a coherent base.
    if (meta.mtimeMs !== text.mtimeMs || meta.size !== text.size ||
        meta.mtimeMs !== skills.mtimeMs || meta.size !== skills.size)
        return null;
    if (!(stats.size > meta.size) || !text.endsNl)
        return null;
    const asyncThreshold = asyncIndexBytes();
    if (asyncThreshold > 0 && stats.size - meta.size >= asyncThreshold)
        return null;
    if (meta.dev !== stats.dev || meta.ino !== stats.ino)
        return null; // replaced, not appended
    // Continuity state (running provider/model/cwd) is required to accumulate a delta.
    if (!meta.info?.usage?.state || !skills.state)
        return null;
    let delta, entries, extension;
    try {
        delta = readByteRange(file, meta.size, stats.size);
        entries = (0, session_files_js_1.parseSessionEntries)(delta);
        extension = (0, session_files_js_1.extendSearchIndexFromEntries)(entries, text.tree, text.leafId, candidate.profileId);
        if (!extension)
            return null;
        (0, session_index_data_1.checkSearchLeaf)(extension);
        // An extension stays in memory until threshold, so retain its base even for a text-free delta.
        if (typeof text.text !== 'string')
            text.text = hotText.get(text.text) ?? text.text.read(file, text);
    }
    catch {
        return null;
    }
    try {
        (0, session_metadata_1.extendSessionInfoFromEntries)(meta.info, entries, stats.mtime, candidate, ctx.cacheConfig);
        const agyBrainProbes = candidate.harnessId === 'agy' && candidate.profileId !== agy_brain_js_1.AGY_BRAIN_PROFILE_ID
            ? (0, agy_brain_js_1.readAgyBrainCacheProbeEntries)(candidate.nativeSessionId)
            : null;
        if (agyBrainProbes)
            (0, cache_lifetime_js_1.observeCacheLifetimeFromEntries)(agyBrainProbes.entries, agyBrainProbes.file, agy_brain_js_1.AGY_BRAIN_PROFILE_ID);
        else
            (0, cache_lifetime_js_1.extendCacheLifetimeFromEntries)(entries, file, candidate.profileId);
        const rateSamples = (0, plan_limits_js_1.extractRateLimitSamples)(entries);
        if (rateSamples.length)
            (0, plan_limits_js_1.recordPlanLimitSamples)(rateSamples);
        (0, session_files_js_1.extendIndexedUsageFromEntries)(meta.info.usage, entries, candidate, ctx.estimateCost(candidate.harnessId));
        const mined = (0, skill_mining_js_1.mineSkillsFromEntries)(entries, {
            sessionId: candidate.harnessId === 'pi' ? meta.info.nativeSessionId : meta.info.sessionKey,
            skillCtx,
            initialState: skills.state,
        });
        if (mined.records.length)
            skills.records = skills.records.concat(mined.records);
        skills.state = mined.state;
    }
    catch {
        // A half-applied extension must not survive; the next scan rebuilds it.
        dropEntry(st, file);
        return null;
    }
    // Honor the same total-text bound as a full build, evicting oldest text first.
    if (extension.text) {
        const next = text.text ? text.text + ' ' + extension.text : extension.text;
        text.text = next.length > session_files_js_1.SEARCH_TEXT_SESSION_CAP
            ? next.slice(next.length - session_files_js_1.SEARCH_TEXT_SESSION_CAP) : next;
    }
    text.endsNl = delta.endsWith('\n');
    text.tree = extension.tree;
    text.leafId = extension.leafId;
    text.activeLeafChecked = true;
    meta.ctimeMs = stats.ctimeMs;
    for (const entry of [meta, text, skills]) {
        entry.mtimeMs = stats.mtimeMs;
        entry.size = stats.size;
    }
    const threshold = extendPersistBytes();
    const baseSize = Math.max(meta.persistedSize ?? 0, meta.lastAttemptSize ?? 0);
    if (threshold > 0 && stats.size - baseSize >= threshold) {
        if (!persistBatch)
            persistEntries(st, file, meta, text, skills, true);
        else if (persistBatch.bytes > 0 && persistBatch.bytes + (typeof text.text === 'string' ? text.text.length : (text._bytes || 0)) > FLUSH_BYTES)
            st.persistQueue.add(file);
        else {
            stagePersistRow(st, file, meta, text, skills);
            persistBatch.bytes += text._bytes || 0;
            persistBatch.dirty = true;
        }
    }
    return meta.info;
}
function setEntry(map, log, file, entry, encode) {
    const prev = map.get(file);
    if (prev)
        log.markDead(prev._bytes || 0);
    entry._bytes = log.append(encode(file, entry), entry);
    map.set(file, entry);
}
/** Flush order: text -> skills -> meta (commit marker). */
function flushOrder(st, onTextFlushed) {
    if (!st.textLog.flush()) {
        st.skillsLog.discardBuffer();
        st.metaLog.discardBuffer(true);
        return false;
    }
    onTextFlushed?.();
    if (!st.skillsLog.flush()) {
        st.metaLog.discardBuffer(true);
        return false;
    }
    return st.metaLog.flush();
}
/** Piggyback a bounded batch of passed OMP al:1 checks onto the next flush without a write burst. */
function stageAlPending(st) {
    if (!st.alPending.size)
        return [];
    const staged = [];
    let bytes = 0;
    for (const file of [...st.alPending]) {
        const meta = st.meta.get(file), text = st.text.get(file);
        if (!meta || !text || !text.activeLeafChecked || meta.size !== meta.persistedSize ||
            text.size !== meta.size || text.mtimeMs !== meta.mtimeMs) {
            st.alPending.delete(file);
            continue;
        }
        const est = text._bytes || 0;
        if (staged.length > 0 && bytes + est > AL_FLUSH_BUDGET_BYTES)
            break;
        let row;
        try {
            row = encodeText(file, text);
        }
        catch {
            st.alPending.delete(file);
            continue;
        }
        setEntry(st.text, st.textLog, file, text, () => row);
        staged.push(file);
        bytes += text._bytes || 0;
    }
    return staged;
}
function flushLogs(st, allowCompact = true) {
    if (st.flushTimer) {
        clearTimeout(st.flushTimer);
        st.flushTimer = null;
    }
    const stagedAl = stageAlPending(st);
    if (!flushOrder(st, () => { for (const f of stagedAl)
        st.alPending.delete(f); }))
        return false;
    const needText = allowCompact && !st.textCompacting && st.textLog.needsCompaction();
    const needSkills = allowCompact && st.skillsLog.needsCompaction();
    const needMeta = allowCompact && st.metaLog.needsCompaction();
    if (needText || needSkills || needMeta) {
        // Commit unpersisted in-memory extensions before single-log compaction overwrites their base.
        let staged = false;
        for (const [file, meta] of st.meta) {
            if (meta.size === meta.persistedSize)
                continue;
            const text = st.text.get(file), skills = st.skills.get(file);
            if (!text || !skills)
                continue;
            let textRow, skillsRow, metaRow;
            try {
                textRow = encodeText(file, text);
                skillsRow = encodeSkills(file, skills);
                metaRow = encodeMeta(file, meta);
            }
            catch {
                for (const [m, l] of [[st.text, st.textLog], [st.skills, st.skillsLog], [st.meta, st.metaLog]]) {
                    const prev = m.get(file);
                    if (prev) {
                        m.delete(file);
                        l.markDead(prev._bytes || 0);
                    }
                }
                continue;
            }
            setEntry(st.text, st.textLog, file, text, () => textRow);
            setEntry(st.skills, st.skillsLog, file, skills, () => skillsRow);
            setEntry(st.meta, st.metaLog, file, meta, () => metaRow);
            staged = true;
        }
        if (staged && !flushOrder(st))
            return false;
        if (needText && st.textLog.needsCompaction())
            compactText(st);
        if (needSkills && st.skillsLog.needsCompaction())
            compactSkills(st);
        if (needMeta && st.metaLog.needsCompaction())
            compactMeta(st);
    }
    return true;
}
function scheduleFlush(st) {
    const buffered = st.textLog.bufferedBytes + st.skillsLog.bufferedBytes + st.metaLog.bufferedBytes;
    if (buffered > FLUSH_BYTES || (!st.textCompacting && st.textLog.needsCompaction()) || st.skillsLog.needsCompaction() || st.metaLog.needsCompaction()) {
        flushLogs(st);
    }
    else if (buffered > 0 && !st.flushTimer) {
        st.flushTimer = setTimeout(() => flushLogs(st), FLUSH_MS).unref();
    }
}
function stagePersistRow(st, file, meta, text, skills) {
    st.persistQueue.delete(file);
    st.alPending.delete(file);
    setEntry(st.text, st.textLog, file, text, encodeText);
    setEntry(st.skills, st.skillsLog, file, skills, encodeSkills);
    setEntry(st.meta, st.metaLog, file, meta, encodeMeta);
}
function persistEntries(st, file, meta, text, skills, flushNow = false) {
    stagePersistRow(st, file, meta, text, skills);
    if (flushNow)
        flushLogs(st);
    else
        scheduleFlush(st);
}
function dropEntry(st, file) {
    for (const [map, log] of [[st.text, st.textLog], [st.skills, st.skillsLog], [st.meta, st.metaLog]]) {
        const prev = map.get(file);
        if (!prev)
            continue;
        map.delete(file);
        log.markDead(prev._bytes || 0);
        log.append({ f: file, del: 1 });
    }
    scheduleFlush(st);
    st.backlog.delete(file);
    st.alPending.delete(file);
    st.persistQueue.delete(file);
    st.reindexFailed.delete(file);
    (0, cache_lifetime_js_1.forgetCacheLifetimeFile)(file);
}
function stageQueuedPersist(st, file, threshold) {
    const meta = st.meta.get(file), text = st.text.get(file), skills = st.skills.get(file);
    const base = meta ? Math.max(meta.persistedSize ?? 0, meta.lastAttemptSize ?? 0) : 0;
    if (!meta || !text || !skills || threshold <= 0 || meta.size - base < threshold)
        return false;
    stagePersistRow(st, file, meta, text, skills);
    return true;
}
/** Drain deferred multi-session >=8 MiB saves one file per tick so requests interleave freely. */
function kickPersist(st) {
    if (st.persistDone || !st.persistQueue.size)
        return;
    let done;
    st.persistDone = new Promise(r => { done = r; });
    st.persistFinish = () => { st.persistDone = null; st.persistFinish = null; done(); };
    const step = () => {
        if (states.get(st.dir) !== st || !st.persistQueue.size) {
            st.persistFinish?.();
            return;
        }
        const file = st.persistQueue.values().next().value;
        st.persistQueue.delete(file);
        if (stageQueuedPersist(st, file, extendPersistBytes()))
            flushLogs(st);
        if (st.persistQueue.size)
            setImmediate(step);
        else
            st.persistFinish?.();
    };
    setImmediate(step);
}
function drainPersistQueue(st) {
    if (!st.persistQueue.size)
        return;
    const threshold = extendPersistBytes(), files = [...st.persistQueue];
    st.persistQueue.clear();
    for (const file of files)
        stageQueuedPersist(st, file, threshold);
    st.persistFinish?.();
}
function envInt(name, fallback, nonNeg = true) {
    const n = parseInt(process.env[name] || '', 10);
    return Number.isFinite(n) && (!nonNeg || n >= 0) ? n : fallback;
}
const syncBudget = () => envInt('PI_DISH_INDEX_SYNC_BUDGET', SYNC_BUDGET_DEFAULT, false);
const extendPersistBytes = () => envInt('PI_DISH_INDEX_PERSIST_BYTES', EXTEND_PERSIST_DEFAULT);
const asyncIndexBytes = () => envInt('PI_DISH_INDEX_ASYNC_BYTES', ASYNC_INDEX_DEFAULT);
const reindexRetryBaseMs = () => envInt('PI_DISH_INDEX_RETRY_BASE_MS', REINDEX_RETRY_BASE_MS);
const checkPrivateState = (file) => { try {
    return (0, private_sessions_js_1.pathMayBePrivate)(file, (0, harnesses_js_1.listHarnesses)());
}
catch {
    return null;
} };
const isLargeIndexCandidate = (c, stats) => { const t = asyncIndexBytes(); return t > 0 && stats.size >= t && c.profileId !== agy_brain_js_1.AGY_BRAIN_PROFILE_ID; };
const publicSessionInfo = ({ usage: _u, sessionKey: _k, harnessId: _h, nativeSessionId: _n, profileId: _p, profileVersion: _v, ...pub }) => pub;
/** Last saved current-schema info for the SAME inode (never serve a replaced file's old metadata). */
function savedSameInodeMeta(st, c, stats) {
    const s = st.meta.get(c.file);
    return s && s.version === META_SCHEMA_VERSION && s.info.sessionKey === c.sessionKey &&
        s.info.nativeSessionId === c.nativeSessionId && s.dev === stats.dev && s.ino === stats.ino ? s : null;
}
function fallbackSessionInfo(c, stats) {
    const h = (0, session_discovery_js_1.readSessionHeader)(c.file, c.profileId);
    return { model: 'unknown', name: null, messageCount: 0, contextTokens: 0, lastActivity: stats.mtime, cwd: h?.cwd || null, sessionId: h?.id || c.nativeSessionId, parentSession: c.parentSession || h?.parentSession || null, cacheExpiry: null };
}
function collectCacheEntry(out, raw, profileId, modelRef) {
    if (!(0, helper_values_1.record)(raw))
        return;
    if (raw.type === 'compaction' || (raw.type === 'custom_message' && raw.customType === 'bot-context-window')) {
        out.push({ type: raw.type, customType: raw.customType });
    }
    else if (raw.type === 'model_change') {
        const m = profileId === 'omp-v1' ? raw.model : raw.modelId;
        if (typeof m === 'string' && m)
            modelRef.cur = m;
    }
    else if (raw.type === 'message' && (0, helper_values_1.record)(raw.message) && raw.message.role === 'assistant' && (0, helper_values_1.record)(raw.message.usage)) {
        const m = raw.message;
        out.push({ type: 'message', timestamp: raw.timestamp, message: { role: 'assistant', timestamp: m.timestamp, model: m.model ?? modelRef.cur ?? undefined, provider: m.provider, api: m.api, usage: m.usage } });
    }
}
/** Yield to the event loop and pause while an interactive offset-index build is in flight (shared 30 s budget per re-index). */
async function yieldReindex(active, pauseBudget) {
    await new Promise(r => setImmediate(r));
    if (!active() || pauseBudget.left <= 0 || !(0, session_offset_index_js_1.isOffsetIndexBuilding)())
        return active();
    const started = Date.now();
    while (active() && (0, session_offset_index_js_1.isOffsetIndexBuilding)()) {
        const elapsed = Math.max(0, Date.now() - started);
        if (elapsed >= pauseBudget.left)
            break;
        await new Promise(r => setTimeout(r, Math.min(REINDEX_PAUSE_STEP_MS, pauseBudget.left - elapsed)));
    }
    pauseBudget.left = Math.max(0, pauseBudget.left - Math.max(0, Date.now() - started));
    return active();
}
/** First unanswered `read` toolCall within the last SKILL_HOLD_MAX entries so split call/result pairs keep truncation info. */
function skillHoldCut(batch) {
    const answered = new Set();
    for (const e of batch) {
        const m = (0, helper_values_1.record)(e) && e.type === 'message' && (0, helper_values_1.record)(e.message) ? e.message : null;
        if (m?.role === 'toolResult' && m.toolCallId != null)
            answered.add(m.toolCallId);
    }
    for (let i = Math.max(0, batch.length - SKILL_HOLD_MAX); i < batch.length; i++) {
        const e = batch[i], m = (0, helper_values_1.record)(e) && e.type === 'message' && (0, helper_values_1.record)(e.message) ? e.message : null;
        if (m?.role === 'assistant' && Array.isArray(m.content) &&
            m.content.some(b => (0, helper_values_1.record)(b) && b.type === 'toolCall' && b.name === 'read' && b.id != null && !answered.has(b.id)))
            return i;
    }
    return batch.length;
}
async function forEachChunkedEntries(fd, endPos, onChunk, active, pauseBudget) {
    const buf = Buffer.allocUnsafe(REINDEX_CHUNK_BYTES);
    let pos = 0, lineIndex = 0, lastByte = -1, deadline = performance.now() + REINDEX_YIELD_MS, partial = [];
    const pushLine = (chunk, line) => {
        const idx = lineIndex++;
        try {
            chunk.push((0, session_files_js_1.parseSessionEntry)(line));
            if (idx === 0)
                chunk.firstEntryOnFirstLine = true;
        }
        catch { }
    };
    while (pos < endPos) {
        const n = node_fs_1.default.readSync(fd, buf, 0, Math.min(REINDEX_CHUNK_BYTES, endPos - pos), pos);
        if (!n)
            throw new Error('Short index read');
        lastByte = buf[n - 1];
        pos += n;
        const chunk = [];
        let start = 0;
        for (let nl = buf.indexOf(10, 0); nl >= 0 && nl < n; nl = buf.indexOf(10, start)) {
            const line = partial.length ? Buffer.concat([...partial, buf.subarray(start, nl)]).toString('utf8') : buf.toString('utf8', start, nl);
            partial = [];
            pushLine(chunk, line);
            start = nl + 1;
        }
        if (start < n)
            partial.push(Buffer.from(buf.subarray(start, n)));
        if (chunk.length)
            onChunk(chunk);
        if (pos < endPos && performance.now() >= deadline) {
            if (!await yieldReindex(active, pauseBudget))
                return null;
            deadline = performance.now() + REINDEX_YIELD_MS;
        }
    }
    if (partial.length) {
        const tail = [];
        pushLine(tail, Buffer.concat(partial).toString('utf8'));
        if (tail.length)
            onChunk(tail);
    }
    return lastByte === 10;
}
/** Chunked non-blocking full re-index over one consistent snapshot, then at most one follow-up catch-up pass. */
async function runAsyncReindex(st, candidate) {
    const file = candidate.file;
    const active = () => states.get(st.dir) === st;
    const skillSessionId = candidate.harnessId === 'pi' ? candidate.nativeSessionId : candidate.sessionKey;
    const wasPrivate = checkPrivateState(file);
    if (wasPrivate === null) {
        dropEntry(st, file);
        return;
    }
    const pauseBudget = { left: REINDEX_PAUSE_MAX_MS };
    for (let pass = 0; pass < 2; pass++) {
        if (!active())
            return;
        let fd, stats;
        try {
            const ctx = scanContext();
            try {
                fd = node_fs_1.default.openSync(file, 'r');
            }
            catch (e) {
                if (e?.code === 'ENOENT') {
                    dropEntry(st, file);
                    return;
                }
                throw e;
            }
            stats = node_fs_1.default.fstatSync(fd);
            if (isEntryFresh(st, file, candidate, stats, ctx)) {
                st.reindexFailed.delete(file);
                return;
            }
            const preDigest = (0, session_files_js_1.anchoredDigest)(fd, stats.size), est = ctx.estimateCost(candidate.harnessId);
            const usage = (0, session_files_js_1.buildIndexedUsageFromEntries)([], candidate, est), searchBuilder = (0, session_files_js_1.createSearchIndexBuilder)(true, candidate.profileId);
            let builtInfo = null, skillState = null, pendingSkill = [];
            const records = [], rateSamples = [], cacheEntries = [];
            const cacheModel = { cur: null };
            const mineBatch = (batch, flush = false) => {
                if (!batch.length)
                    return;
                const cut = flush ? batch.length : skillHoldCut(batch);
                if (cut > 0) {
                    const mined = (0, skill_mining_js_1.mineSkillsFromEntries)(cut === batch.length ? batch : batch.slice(0, cut), { sessionId: skillSessionId, skillCtx, initialState: skillState });
                    if (mined.records.length)
                        records.push(...mined.records);
                    skillState = mined.state;
                }
                pendingSkill = cut < batch.length ? batch.slice(cut) : [];
            };
            const endsNl = await forEachChunkedEntries(fd, stats.size, chunk => {
                builtInfo = builtInfo
                    ? (0, session_metadata_1.extendSessionInfoFromEntries)(builtInfo, chunk, stats.mtime, candidate, ctx.cacheConfig)
                    : (0, session_metadata_1.sessionInfoFromEntries)(chunk, stats.mtime, candidate, ctx.cacheConfig);
                (0, session_files_js_1.extendIndexedUsageFromEntries)(usage, chunk, candidate, est);
                mineBatch(pendingSkill.length ? pendingSkill.concat(chunk) : chunk);
                rateSamples.push(...(0, plan_limits_js_1.extractRateLimitSamples)(chunk));
                for (const raw of chunk) {
                    collectCacheEntry(cacheEntries, raw, candidate.profileId, cacheModel);
                    searchBuilder.add(raw);
                }
            }, active, pauseBudget);
            if (endsNl === null)
                return;
            mineBatch(pendingSkill, true);
            const search = searchBuilder.finish();
            (0, session_index_data_1.checkSearchLeaf)(search);
            if (!await yieldReindex(active, pauseBudget))
                return;
            // Validate path, inode, prefix digest, and privacy AFTER the last await before commit (pins inode).
            let after = null;
            try {
                after = node_fs_1.default.statSync(file);
            }
            catch { }
            const postDigest = (0, session_files_js_1.anchoredDigest)(fd, stats.size);
            const prefixIntact = !!preDigest && !!postDigest && preDigest.equals(postDigest);
            node_fs_1.default.closeSync(fd);
            fd = undefined;
            if (!active())
                return;
            const nowPrivate = checkPrivateState(file);
            if (!after || nowPrivate === null || (!wasPrivate && nowPrivate)) {
                dropEntry(st, file);
                return;
            }
            if (!prefixIntact || !(0, session_files_js_1.sameInodeUnchangedOrGrown)(stats, after)) {
                dropEntry(st, file);
                continue;
            }
            commitFullIndex(st, candidate, stats, ctx, builtInfo || (0, session_metadata_1.sessionInfoFromEntries)([], stats.mtime, candidate, ctx.cacheConfig), usage, search, { records, state: skillState || (0, skill_mining_js_1.mineSkillsFromEntries)([], { sessionId: skillSessionId, skillCtx }).state }, endsNl, candidate.harnessId === 'agy' ? cacheEntries : null, rateSamples, true);
            if (candidate.harnessId !== 'agy') {
                let dl = performance.now() + REINDEX_YIELD_MS;
                for (let i = 0; i < cacheEntries.length || i === 0; i += 256) {
                    const sl = cacheEntries.slice(i, i + 256);
                    if (i === 0)
                        (0, cache_lifetime_js_1.observeCacheLifetimeFromEntries)(sl, file, candidate.profileId);
                    else
                        (0, cache_lifetime_js_1.extendCacheLifetimeFromEntries)(sl, file, candidate.profileId);
                    if (i + 256 < cacheEntries.length && performance.now() >= dl) {
                        if (!await yieldReindex(active, pauseBudget) || st.meta.get(file)?.ino !== stats.ino)
                            return;
                        dl = performance.now() + REINDEX_YIELD_MS;
                    }
                }
            }
            (0, cache_lifetime_js_1.flushCacheLifetime)();
            (0, plan_limits_js_1.flushPlanLimits)();
            try {
                after = node_fs_1.default.statSync(file);
            }
            catch {
                dropEntry(st, file);
                return;
            }
            if ((0, session_files_js_1.sameFile)(stats, after) ||
                ((0, session_files_js_1.sameInodeUnchangedOrGrown)(stats, after) && tryExtendIndexEntry(st, candidate, after, scanContext())))
                return;
        }
        catch (error) {
            let curStats = stats;
            if (!curStats)
                try {
                    curStats = node_fs_1.default.statSync(file);
                }
                catch { }
            if (curStats && !isLargeIndexCandidate(candidate, curStats)) {
                st.reindexFailed.delete(file);
            }
            else {
                const count = (st.reindexFailed.get(file)?.count || 0) + 1;
                st.reindexFailed.set(file, {
                    until: Date.now() + reindexRetryBaseMs() * (2 ** Math.min(count - 1, 5)), count,
                    mtimeMs: curStats?.mtimeMs ?? -1, size: curStats?.size ?? -1,
                });
            }
            console.error(`session-index: async re-index of ${file} failed:`, (0, http_boundary_1.errorMessage)(error));
            return;
        }
        finally {
            if (fd !== undefined)
                try {
                    node_fs_1.default.closeSync(fd);
                }
                catch { }
        }
    }
}
function drainReindexQueue(st) {
    while (st.reindexRunning < REINDEX_CONCURRENCY && st.reindexQueue.size > 0) {
        const [file, job] = st.reindexQueue.entries().next().value;
        st.reindexQueue.delete(file);
        st.reindexRunning++;
        const flight = st.reindexing.get(file);
        runAsyncReindex(st, job.candidate).finally(() => {
            st.reindexRunning--;
            if (st.reindexing.get(file) === flight)
                st.reindexing.delete(file);
            job.done();
            drainReindexQueue(st);
        }).catch(() => { });
    }
}
function isReindexBackedOff(st, file, stats) {
    const fail = st.reindexFailed.get(file);
    return !!(fail && fail.mtimeMs === stats.mtimeMs && fail.size === stats.size && Date.now() < fail.until);
}
function enqueueAsyncReindex(st, candidate, stats) {
    const file = candidate.file;
    if (st.reindexing.has(file)) {
        const q = st.reindexQueue.get(file);
        if (q)
            q.candidate = candidate;
        return;
    }
    if (isReindexBackedOff(st, file, stats))
        return;
    st.backlog.delete(file);
    let done;
    const flight = new Promise(r => { done = r; });
    flight.catch(() => { });
    st.reindexing.set(file, flight);
    st.reindexQueue.set(file, { candidate, done });
    drainReindexQueue(st);
}
/** Resolve via fresh entry, O(delta) extend, or non-blocking large-file async re-index; null means small-file sync build. */
function resolveOrQueueLarge(st, candidate, stats, ctx, persistBatch) {
    const file = candidate.file;
    if (isEntryFresh(st, file, candidate, stats, ctx)) {
        st.reindexFailed.delete(file);
        return { info: st.meta.get(file).info };
    }
    if (!st.reindexing.has(file)) {
        if (!isLargeIndexCandidate(candidate, stats)) {
            st.reindexFailed.delete(file);
            const extended = tryExtendIndexEntry(st, candidate, stats, ctx, persistBatch);
            return extended ? { info: extended } : null;
        }
        if (!isReindexBackedOff(st, file, stats)) {
            const extended = tryExtendIndexEntry(st, candidate, stats, ctx, persistBatch);
            if (extended) {
                st.reindexFailed.delete(file);
                return { info: extended };
            }
        }
    }
    enqueueAsyncReindex(st, candidate, stats);
    return { info: savedSameInodeMeta(st, candidate, stats)?.info ?? null };
}
/** Drain the backlog one file per tick so requests interleave freely. */
function kickBuilder(st) {
    if (st.building || !st.backlog.size)
        return;
    st.building = true;
    const step = () => {
        const next = st.backlog.entries().next();
        if (next.done) {
            st.building = false;
            (0, cache_lifetime_js_1.flushCacheLifetime)();
            (0, plan_limits_js_1.flushPlanLimits)();
            return;
        }
        const [file, candidate] = next.value;
        st.backlog.delete(file);
        try {
            const stats = node_fs_1.default.statSync(file);
            const ctx = scanContext();
            if (!resolveOrQueueLarge(st, candidate, stats, ctx))
                indexFile(st, candidate, stats, ctx);
        }
        catch { } // vanished/unreadable: skip
        setImmediate(step);
    };
    setImmediate(step);
}
/**
 * Files missing from `infos` are queued for background indexing, so `indexing`
 * means "a backlog remains". Only corpus scans sweep unrelated files for tombstones.
 */
function scanSessions(files, { prune = true } = {}) {
    const st = getState();
    const infos = new Map();
    const seen = prune ? new Set() : null;
    let budget = syncBudget();
    const ctx = scanContext();
    const persistBatch = { bytes: 0, dirty: false };
    for (const input of files) {
        const candidate = normalize(input);
        const file = candidate.file;
        seen?.add(file);
        let stats;
        try {
            stats = node_fs_1.default.statSync(file);
        }
        catch {
            dropEntry(st, file);
            continue;
        }
        const hit = resolveOrQueueLarge(st, candidate, stats, ctx, persistBatch);
        if (hit) {
            st.backlog.delete(file);
            if (hit.info)
                infos.set(file, hit.info);
            continue;
        }
        if (budget > 0) {
            budget--;
            st.backlog.delete(file);
            try {
                infos.set(file, indexFile(st, candidate, stats, ctx));
            }
            catch { }
        }
        else {
            st.backlog.set(file, candidate);
        }
    }
    // Drop entries for files deleted on disk; absent-from-`files` but existing is fine.
    if (seen)
        for (const file of st.meta.keys()) {
            if (!seen.has(file) && !node_fs_1.default.existsSync(file))
                dropEntry(st, file);
        }
    if (persistBatch.dirty)
        flushLogs(st);
    kickPersist(st);
    kickBuilder(st);
    (0, cache_lifetime_js_1.flushCacheLifetime)();
    (0, plan_limits_js_1.flushPlanLimits)();
    return { infos, indexing: st.backlog.size > 0 || st.reindexing.size > 0 };
}
/** '' when the file is unreadable or a large file is awaiting its initial async re-index. */
function getSearchText(input) {
    const candidate = normalize(input);
    const file = candidate.file;
    const st = getState();
    const cached = st.text.get(file);
    const meta = st.meta.get(file);
    let stats;
    st.backlog.delete(file); // this demand read owns the refresh
    try {
        stats = node_fs_1.default.statSync(file);
    }
    catch {
        return '';
    }
    const sameInodeText = () => { try {
        return cached && savedSameInodeMeta(st, candidate, stats) ? searchText(file, cached) : '';
    }
    catch {
        return '';
    } };
    if (cached && cached.version === TEXT_SCHEMA_VERSION && meta &&
        meta.info.sessionKey === candidate.sessionKey && meta.info.nativeSessionId === candidate.nativeSessionId &&
        meta.profileId === candidate.profileId && meta.profileVersion === candidate.profileVersion &&
        meta.ctimeMs === stats.ctimeMs && meta.dev === stats.dev && meta.ino === stats.ino &&
        cached.mtimeMs === stats.mtimeMs && cached.size === stats.size && !hasStaleOmpLeaf(st, candidate, cached)) {
        try {
            return searchText(file, cached);
        }
        catch {
            st.text.delete(file); /* Log removed/replaced: rebuild. */
        }
    }
    if (st.reindexing.has(file))
        return sameInodeText();
    if (!isLargeIndexCandidate(candidate, stats))
        st.reindexFailed.delete(file);
    else if (isReindexBackedOff(st, file, stats))
        return sameInodeText();
    // Freshness inputs are loaded only by the rebuild paths below: a fresh entry
    // would otherwise stat settings.json and re-hash the pricing catalog.
    const ctx = scanContext();
    try {
        if (tryExtendIndexEntry(st, candidate, stats, ctx)) {
            st.reindexFailed.delete(file);
            return searchText(file, st.text.get(file));
        }
        if (isLargeIndexCandidate(candidate, stats)) {
            enqueueAsyncReindex(st, candidate, stats);
            return sameInodeText();
        }
        indexFile(st, candidate, stats, ctx);
        return searchText(file, st.text.get(file));
    }
    catch {
        return '';
    }
}
/** Throws when the file is unreadable. Large stale files queue an async re-index and return saved/header info. */
function getSessionInfo(input) {
    const candidate = normalize(input);
    const st = getState(), ctx = scanContext(), stats = node_fs_1.default.statSync(candidate.file);
    const hit = resolveOrQueueLarge(st, candidate, stats, ctx);
    st.backlog.delete(candidate.file);
    if (hit)
        return hit.info ? publicSessionInfo(hit.info) : fallbackSessionInfo(candidate, stats);
    return publicSessionInfo(indexFile(st, candidate, stats, ctx));
}
const isReindexing = (file) => file ? getState().reindexing.has(file) : getState().reindexing.size > 0;
exports.isReindexing = isReindexing;
const isReindexDeferred = (file) => { const st = getState(); return st.reindexing.has(file) || st.reindexFailed.has(file); };
exports.isReindexDeferred = isReindexDeferred;
const waitForReindex = (file) => file ? (getState().reindexing.get(file) ?? Promise.resolve()) : Promise.all(getState().reindexing.values()).then(() => { });
exports.waitForReindex = waitForReindex;
async function waitForCompaction() {
    const st = getState();
    while (st.persistDone || st.textCompacting) {
        if (st.persistDone)
            await st.persistDone;
        if (st.textCompacting)
            await st.textCompacting.promise;
    }
}
function readByteRange(file, start, end, generation) {
    const fd = node_fs_1.default.openSync(file, 'r');
    try {
        if (generation) {
            const stats = node_fs_1.default.fstatSync(fd);
            if (stats.dev !== generation.dev || stats.ino !== generation.ino)
                throw new Error('Replaced search log');
        }
        const buf = Buffer.allocUnsafe(end - start);
        let n = 0;
        while (n < buf.length) {
            const count = node_fs_1.default.readSync(fd, buf, n, buf.length - n, start + n);
            if (!count)
                throw new Error('Short index read');
            n += count;
        }
        return buf.toString('utf-8');
    }
    finally {
        node_fs_1.default.closeSync(fd);
    }
}
/**
 * Filtered skill-activation records from the in-memory index only; files
 * still in the backlog are absent.
 */
function getSkillActivations(filter = {}) {
    const st = getState();
    const { skill, sinceMs, cwd, kind } = filter;
    const out = [];
    for (const entry of st.skills.values()) {
        for (const r of entry.records) {
            if (skill && r.skill !== skill)
                continue;
            if (kind && r.kind !== kind)
                continue;
            if (cwd && r.cwd !== cwd)
                continue;
            if (sinceMs != null && !((0, helper_values_1.finite)(r.ts) && r.ts >= sinceMs))
                continue;
            out.push(r);
        }
    }
    return out;
}
/** Flush pending index writes in WAL order (text -> skills -> meta); aborts in-flight compaction cleanly. */
function flushIndex() {
    for (const st of states.values()) {
        st.textCompacting?.abort();
        drainPersistQueue(st);
        flushLogs(st, false);
    }
}
process.on('exit', flushIndex);
/** Test hook: flush pending appends and forget in-memory state. */
function resetForTests() {
    clearHotText();
    for (const st of states.values()) {
        st.textCompacting?.abort();
        st.backlog.clear();
        for (const job of st.reindexQueue.values())
            job.done();
        st.reindexQueue.clear();
        st.reindexing.clear();
        st.reindexFailed.clear();
        drainPersistQueue(st);
        flushLogs(st, false);
    }
    states.clear();
}
