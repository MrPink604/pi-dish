// Generated from src/core/session-index.ts; edit that source and run npm run build:core.
"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.setSkillRoots = setSkillRoots;
exports.scanSessions = scanSessions;
exports.getSearchText = getSearchText;
exports.getSessionInfo = getSessionInfo;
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
const FLUSH_MS = 500;
const FLUSH_BYTES = 1024 * 1024;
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
        const line = JSON.stringify(obj);
        const bytes = Buffer.byteLength(line);
        const pending = { line, bytes };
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
    /** Publish new offsets only after the whole replacement is visible. */
    compact(entries, encode) {
        this.flush();
        const tmp = this.filePath + '.tmp';
        let bytes = 0;
        const sizes = [];
        try {
            node_fs_1.default.mkdirSync(node_path_1.default.dirname(this.filePath), { recursive: true });
            const fd = node_fs_1.default.openSync(tmp, 'w');
            let log;
            try {
                log = logFile(this.filePath, fd);
                for (const [file, entry] of entries) {
                    let row;
                    try {
                        row = encode(file, entry);
                    }
                    catch (error) {
                        if (!('text' in entry && entry.text instanceof TextRange))
                            throw error;
                        // A lost range is rebuildable from JSONL. Don't abort the rewrite
                        // and retry every healthy row on the next append.
                        sizes.push(0);
                        continue;
                    }
                    const line = JSON.stringify(row);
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
            let offset = 0, i = 0;
            for (const [file, entry] of entries) {
                const size = sizes[i++];
                if (!size) {
                    entries.delete(file);
                    continue;
                }
                entry._bytes = size;
                if ('text' in entry)
                    entry.text = new TextRange(log, offset, entry._bytes);
                offset += entry._bytes + 1;
            }
            this.unterminated = false;
            this.liveBytes = bytes;
            this.deadBytes = 0;
            this.compactRetryAt = 0;
        }
        catch (e) {
            this.compactRetryAt = Math.max(this.deadBytes * 2, COMPACT_MIN_DEAD_BYTES * 2);
            try {
                node_fs_1.default.rmSync(tmp, { force: true });
            }
            catch { }
            console.error(`session-index: compact of ${this.filePath} failed:`, (0, http_boundary_1.errorMessage)(e));
        }
    }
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
            metaLog: new NdjsonLog(node_path_1.default.join(dir, 'meta.ndjson')),
            textLog: new NdjsonLog(node_path_1.default.join(dir, 'text.ndjson')),
            skillsLog: new NdjsonLog(node_path_1.default.join(dir, 'skills.ndjson')),
            meta: new Map(),
            text: new Map(),
            skills: new Map(),
            backlog: new Map(), // file -> candidate pending background indexing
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
                leafId: typeof e.l === 'string' ? e.l : null, _bytes: e._bytes,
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
        if (st.textLog.needsCompaction())
            compactText(st);
        if (st.skillsLog.needsCompaction())
            compactSkills(st);
        if (st.metaLog.needsCompaction())
            compactMeta(st);
        states.set(dir, st);
    }
    return st;
}
const encodeMeta = (f, e) => ({ f, m: e.mtimeMs, s: e.size, c: e.ctimeMs, d: e.dev, i: e.ino, ver: META_SCHEMA_VERSION, p: e.profileId, pv: e.profileVersion, pr: e.pricingRevision, cr: e.cacheRetentionRevision, v: e.info });
const encodeText = (f, e) => ({
    f, m: e.mtimeMs, s: e.size, ver: e.version,
    nl: e.endsNl ? 1 : 0, tr: e.tree ? 1 : 0, l: e.leafId || undefined,
    t: typeof e.text === 'string' ? e.text : e.text.read(f, e),
});
const encodeSkills = (f, e) => ({ f, m: e.mtimeMs, s: e.size, ver: SKILLS_SCHEMA_VERSION, st: e.state || undefined, r: e.records });
function compactMeta(st) { st.metaLog.compact(st.meta, encodeMeta); }
function compactText(st) { st.textLog.compact(st.text, encodeText); }
function compactSkills(st) { st.skillsLog.compact(st.skills, encodeSkills); }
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
/** Parse one file once and update all index tables + their logs. */
function indexFile(st, candidate, stats, ctx) {
    const file = candidate.file;
    // Reuse the last raw parse if another reader just opened this file.
    const { entries, endsNl } = (0, session_files_js_1.readSessionFileEntries)(file, stats, candidate.profileId);
    const agyBrainProbes = candidate.harnessId === 'agy' && candidate.profileId !== agy_brain_js_1.AGY_BRAIN_PROFILE_ID
        ? (0, agy_brain_js_1.readAgyBrainCacheProbeEntries)(candidate.nativeSessionId)
        : null;
    if (agyBrainProbes)
        (0, cache_lifetime_js_1.observeCacheLifetimeFromEntries)(agyBrainProbes.entries, agyBrainProbes.file, agy_brain_js_1.AGY_BRAIN_PROFILE_ID);
    else
        (0, cache_lifetime_js_1.observeCacheLifetimeFromEntries)(entries, file, candidate.profileId);
    const rateSamples = (0, plan_limits_js_1.extractRateLimitSamples)(entries);
    if (rateSamples.length)
        (0, plan_limits_js_1.recordPlanLimitSamples)(rateSamples);
    const { nativeSessionId, sessionKey } = candidate;
    const info = {
        ...(0, session_metadata_1.sessionInfoFromEntries)(entries, stats.mtime, candidate, ctx.cacheConfig),
        sessionKey, harnessId: candidate.harnessId, nativeSessionId,
        profileId: candidate.profileId, profileVersion: candidate.profileVersion,
        usage: (0, session_files_js_1.buildIndexedUsageFromEntries)(entries, candidate, ctx.estimateCost(candidate.harnessId)),
    };
    const search = (0, session_files_js_1.buildSearchIndexFromEntries)(entries);
    (0, session_index_data_1.checkSearchLeaf)(search);
    const mined = (0, skill_mining_js_1.mineSkillsFromEntries)(entries, {
        // Public Pi routes stay raw ids; alternate harnesses need the encoded tuple to avoid cross-corpus clashes.
        sessionId: candidate.harnessId === 'pi' ? nativeSessionId : sessionKey,
        skillCtx,
    });
    persistEntries(st, file, { mtimeMs: stats.mtimeMs, size: stats.size, persistedSize: stats.size, ctimeMs: stats.ctimeMs, dev: stats.dev, ino: stats.ino, version: META_SCHEMA_VERSION, profileId: candidate.profileId, profileVersion: candidate.profileVersion, pricingRevision: ctx.harnessRevision(candidate.harnessId), cacheRetentionRevision: ctx.cacheConfig.revision, info }, { mtimeMs: stats.mtimeMs, size: stats.size, version: TEXT_SCHEMA_VERSION, text: search.text, tree: search.tree, leafId: search.leafId, endsNl }, { mtimeMs: stats.mtimeMs, size: stats.size, version: SKILLS_SCHEMA_VERSION, records: mined.records, state: mined.state });
    return info;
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
        cachedSkills.mtimeMs === stats.mtimeMs && cachedSkills.size === stats.size);
}
/**
 * O(delta) refresh for a file that only grew along a plain chain from the
 * indexed leaf; anything else returns null so the caller re-indexes fully.
 * Persists once unsaved growth passes `PI_DISH_INDEX_PERSIST_BYTES` (8 MiB).
 */
function tryExtendIndexEntry(st, candidate, stats, ctx) {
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
    if (meta.dev !== stats.dev || meta.ino !== stats.ino)
        return null; // replaced, not appended
    // Continuity state (running provider/model/cwd) is required to accumulate a delta.
    if (!meta.info?.usage?.state || !skills.state)
        return null;
    let delta, entries, extension;
    try {
        delta = readByteRange(file, meta.size, stats.size);
        entries = (0, session_files_js_1.parseSessionEntries)(delta);
        extension = (0, session_files_js_1.extendSearchIndexFromEntries)(entries, text.tree, text.leafId);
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
    meta.ctimeMs = stats.ctimeMs;
    for (const entry of [meta, text, skills]) {
        entry.mtimeMs = stats.mtimeMs;
        entry.size = stats.size;
    }
    const threshold = extendPersistBytes();
    const baseSize = Math.max(meta.persistedSize ?? 0, meta.lastAttemptSize ?? 0);
    if (threshold > 0 && stats.size - baseSize >= threshold) {
        persistEntries(st, file, meta, text, skills, true);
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
function flushOrder(st) {
    if (!st.textLog.flush()) {
        st.skillsLog.discardBuffer();
        st.metaLog.discardBuffer(true);
        return false;
    }
    if (!st.skillsLog.flush()) {
        st.metaLog.discardBuffer(true);
        return false;
    }
    return st.metaLog.flush();
}
function flushLogs(st) {
    if (st.flushTimer) {
        clearTimeout(st.flushTimer);
        st.flushTimer = null;
    }
    if (!flushOrder(st))
        return false;
    if (st.textLog.needsCompaction() || st.skillsLog.needsCompaction() || st.metaLog.needsCompaction()) {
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
        if (st.textLog.needsCompaction())
            compactText(st);
        if (st.skillsLog.needsCompaction())
            compactSkills(st);
        if (st.metaLog.needsCompaction())
            compactMeta(st);
    }
    return true;
}
function scheduleFlush(st) {
    const buffered = st.textLog.bufferedBytes + st.skillsLog.bufferedBytes + st.metaLog.bufferedBytes;
    if (buffered > FLUSH_BYTES || st.textLog.needsCompaction() || st.skillsLog.needsCompaction() || st.metaLog.needsCompaction()) {
        flushLogs(st);
    }
    else if (buffered > 0 && !st.flushTimer) {
        st.flushTimer = setTimeout(() => flushLogs(st), FLUSH_MS).unref();
    }
}
function persistEntries(st, file, meta, text, skills, flushNow = false) {
    setEntry(st.text, st.textLog, file, text, encodeText);
    setEntry(st.skills, st.skillsLog, file, skills, encodeSkills);
    setEntry(st.meta, st.metaLog, file, meta, encodeMeta);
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
    (0, cache_lifetime_js_1.forgetCacheLifetimeFile)(file);
}
function syncBudget() {
    const n = parseInt(process.env.PI_DISH_INDEX_SYNC_BUDGET || '', 10);
    return Number.isFinite(n) ? n : SYNC_BUDGET_DEFAULT;
}
function extendPersistBytes() {
    const n = parseInt(process.env.PI_DISH_INDEX_PERSIST_BYTES || '', 10);
    return Number.isFinite(n) && n >= 0 ? n : EXTEND_PERSIST_DEFAULT;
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
            if (!isEntryFresh(st, file, candidate, stats, ctx) &&
                !tryExtendIndexEntry(st, candidate, stats, ctx))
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
        if (isEntryFresh(st, file, candidate, stats, ctx)) {
            st.backlog.delete(file); // a stale queue entry for a file we just served
            infos.set(file, st.meta.get(file).info);
            continue;
        }
        // An append-only growth extends in O(delta) instead of consuming sync budget.
        const extended = tryExtendIndexEntry(st, candidate, stats, ctx);
        if (extended) {
            st.backlog.delete(file);
            infos.set(file, extended);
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
    kickBuilder(st);
    (0, cache_lifetime_js_1.flushCacheLifetime)();
    (0, plan_limits_js_1.flushPlanLimits)();
    return { infos, indexing: st.backlog.size > 0 };
}
/** '' when the file is unreadable. */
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
    if (cached && cached.version === TEXT_SCHEMA_VERSION && meta &&
        meta.info.sessionKey === candidate.sessionKey && meta.info.nativeSessionId === candidate.nativeSessionId &&
        meta.profileId === candidate.profileId && meta.profileVersion === candidate.profileVersion &&
        meta.ctimeMs === stats.ctimeMs && meta.dev === stats.dev && meta.ino === stats.ino &&
        cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
        try {
            return searchText(file, cached);
        }
        catch { /* Log removed or replaced: rebuild from JSONL. */ }
    }
    // Freshness inputs are loaded only by the rebuild paths below: a fresh entry
    // would otherwise stat settings.json and re-hash the pricing catalog.
    const ctx = scanContext();
    try {
        if (!tryExtendIndexEntry(st, candidate, stats, ctx))
            indexFile(st, candidate, stats, ctx);
        return searchText(file, st.text.get(file));
    }
    catch {
        return '';
    }
}
/** Throws when the file is unreadable. */
function getSessionInfo(input) {
    const candidate = normalize(input);
    const st = getState();
    const ctx = scanContext();
    const stats = node_fs_1.default.statSync(candidate.file);
    let info;
    if (isEntryFresh(st, candidate.file, candidate, stats, ctx)) {
        info = st.meta.get(candidate.file).info;
    }
    else {
        info = tryExtendIndexEntry(st, candidate, stats, ctx) || indexFile(st, candidate, stats, ctx);
    }
    st.backlog.delete(candidate.file); // just indexed/served; a queued rebuild is stale
    // Strip index-internal fields so callers see the plain session-files shape.
    const { usage, sessionKey, harnessId, nativeSessionId, profileId, profileVersion, ...pub } = info;
    return pub;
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
/** Flush pending index writes in WAL order (text -> skills -> meta). */
function flushIndex() {
    for (const st of states.values())
        flushLogs(st);
}
process.on('exit', flushIndex);
/** Test hook: flush pending appends and forget in-memory state. */
function resetForTests() {
    clearHotText();
    for (const st of states.values()) {
        st.backlog.clear();
        flushLogs(st);
    }
    states.clear();
}
