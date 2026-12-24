/**
 * Non-blocking in-memory byte-offset & tree index for large (>16 MiB) Pi/OMP transcripts.
 * Keeps no full parsed transcript copy in memory and yields between bounded read slices so
 * cold opens, live appends, branch switches, older pages and attachment lookups never stall
 * the event loop. Smaller transcripts and agy-brain transcripts stay on session-files.ts.
 */
import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import { loadCacheRetentionConfig } from './cache-retention.js';
import type { CacheRetentionConfig } from './cache-retention.js';
import { createUsageCostEstimator } from './harness-pricing.js';
import { record as isRecord } from './helper-values.js';
import { AGY_BRAIN_PROFILE_ID, isAgyBrainTranscriptPath } from './agy-brain.js';
import { isContextReset } from './session-metadata.js';
import { catchupEffects } from './transcript-catchup.js';
import type { CatchupEffects } from './transcript-catchup.js';
import { TURN_ERROR_ENTRY_TYPE, turnErrorData } from './turn-error-entry.js';
import {
  MESSAGE_BUFFER_LIMIT, ROLLOVER_DRAFT_ENTRY_TYPE, anchoredDigest, createProjectionState,
  createSessionStatsAccumulator, entryActiveLeaf, messageSearchSlice, messageVariant,
  normalizeSessionSource, onResetCaches, parseSessionEntry, projectSessionEntry, readExact,
  resolveTipLeaf, sameFile, sameInodeUnchangedOrGrown, stableAnchoredDigest, stepProjectionState,
} from './session-files.js';
import type { ProjectionState, SessionFileSource, SessionMessage, SessionStats } from './session-files.js';

const READ_CHUNK_BYTES = 512 * 1024;
const YIELD_SLICE_MS = 6;
const CHECKPOINT_STRIDE = 256;
const INDEX_CACHE_MAX_ENTRIES = 8;
const INDEX_CACHE_DEFAULT_MAX_BYTES = 64 * 1024 * 1024;
const MAX_CATCHUP_EXTENDS = 2;
const SEARCH_TEXT_CACHE_MAX_ENTRIES = 4;
const SEARCH_TEXT_CACHE_DEFAULT_MAX_BYTES = 256 * 1024 * 1024;
const SEARCH_TEXT_CACHE_OVERSIZE_CAP = 768 * 1024 * 1024;
const SEARCH_TEXT_CACHE_IDLE_MS = 2 * 60_000;
const NON_LATIN1_RE = /[\u0100-\uffff]/;

const FLAG_VISIBLE = 1 << 0, FLAG_CONTINUITY = 1 << 1, FLAG_ASSISTANT = 1 << 2, FLAG_USER = 1 << 3;
const FLAG_SET_MOOD = 1 << 4, FLAG_TASK_CALL = 1 << 5, FLAG_TASK_RESULT = 1 << 6, FLAG_CONTEXT_RESET = 1 << 7;
const FLAG_STATS_USER = 1 << 8, FLAG_STATS_TOOL_RES = 1 << 9, FLAG_STATS_COMPACT = 1 << 10, FLAG_STATS_READ = 1 << 11;

// Strictly anchored prefix match for bulky non-task toolResult lines (majority of bytes in long
// OMP/Pi transcripts): never matches nested fields or non-canonical JSON; disabled on torn EOF lines.
const TOOL_RESULT_FAST_RE = /^\{"type":"message","id":"([A-Za-z0-9._-]+)","parentId":(null|"[A-Za-z0-9._-]+")(?:,"timestamp":"[^"\\]*")?(?:,"runtime":\{[^{}]*\})?,"message":\{"role":"toolResult"(?:,"toolCallId":"[^"\\]*")?,"toolName":"([A-Za-z0-9._-]+)"/;

interface Checkpoint { nodeIdx: number; state: ProjectionState }
interface ScannedLine {
  offset: number; length: number; flags: number; id: unknown; parentId: unknown;
  isSession: boolean; activeLeafId?: unknown; checkpoint?: ProjectionState;
}
interface OffsetIndex {
  file: string; variant: string; stats: fs.Stats; digest: Buffer | undefined; endsNl: boolean;
  cachedStats?: { stats: fs.Stats; value: SessionStats };
  capacity: number; count: number; offsets: Float64Array; lengths: Uint32Array; flags: Uint16Array;
  ids: unknown[]; parentIds: unknown[]; treeById: Map<unknown, number>; msgById: Map<unknown, number>;
  tipLeafId: unknown; lastOwnLeafId: unknown; preTree: boolean; checkpoints: Checkpoint[]; taskNodes: number[];
  endState: ProjectionState; activeValid: boolean; activeLeafId: unknown; activeAtTip: boolean;
  activeMsgNodes: number[]; approxBytes: number;
}
interface CachedSearchText {
  stats: fs.Stats; profileId: string; leafId: unknown; roles: unknown[]; texts: string[]; bytes: number; expiresAt: number;
}
export interface IndexedSearchResult {
  readonly matches: readonly { readonly index: number; readonly role: unknown }[];
  readonly totalMessages: number;
}

export interface IndexedPageOptions {
  leafId?: unknown; limit: number; before?: number | null; after?: number | null;
  tailLimit?: number | null; collectEchoes?: boolean; signal?: AbortSignal;
}
export interface IndexedPageResult {
  readonly totalMessages: number; readonly startIdx: number; readonly endIdx: number;
  readonly pageMessages: readonly SessionMessage[];
  readonly emptyBranch?: boolean;
  readonly catchup?: { afterId: string | null; skipped?: CatchupEffects };
  readonly sparseTaskEntries?: readonly { readonly msgIdx: number; readonly msg: SessionMessage }[];
}

interface InFlightBuild { promise: Promise<OffsetIndex>; waiters: number; skipped: boolean }
class StaleIndexReadError extends Error {}

const MAX_ASSISTANT_PREVIEW_SCAN = 64;
const SLOW_PARSE_FILES_MAX = 64;
const indexCache = new Map<string, OffsetIndex>();
const searchTextCache = new Map<string, CachedSearchText>();
const inFlight = new Map<string, InFlightBuild>();
const slowParseFiles = new Set<string>();
let searchIdleTimer: NodeJS.Timeout | undefined;
let searchAccumulating = false;
let buildChain: Promise<void> = Promise.resolve();
let buildCountForTest = 0, searchCacheHitsForTest = 0, statsCacheHitsForTest = 0;

onResetCaches(() => resetOffsetIndexCache());

export function resetOffsetIndexCache(): void {
  indexCache.clear();
  searchTextCache.clear();
  clearTimeout(searchIdleTimer);
  searchIdleTimer = undefined;
  inFlight.clear();
  slowParseFiles.clear();
  buildCountForTest = 0; searchCacheHitsForTest = 0; statsCacheHitsForTest = 0;
}

export const isOffsetIndexBuilding = (): boolean => inFlight.size > 0;

export function offsetIndexMetrics() {
  return {
    cachedFiles: indexCache.size, builds: buildCountForTest, inFlight: inFlight.size, slowParseFiles: slowParseFiles.size,
    searchTextCacheFiles: searchTextCache.size, searchCacheHits: searchCacheHitsForTest, statsCacheHits: statsCacheHitsForTest,
  };
}

const abortError = () => Object.assign(new Error('Request aborted'), { name: 'AbortError' });

async function yieldSlice(signal?: AbortSignal): Promise<number> {
  if (signal?.aborted) throw abortError();
  await new Promise<void>(r => setImmediate(r));
  if (signal?.aborted) throw abortError();
  return performance.now();
}

function searchTextBudget(): { limit: number; maxSingle: number } {
  const env = parseInt(process.env.PI_DISH_SEARCH_TEXT_CACHE_MAX_BYTES || '', 10);
  if (!Number.isFinite(env) || env < 0) return { limit: SEARCH_TEXT_CACHE_DEFAULT_MAX_BYTES, maxSingle: SEARCH_TEXT_CACHE_OVERSIZE_CAP };
  const over = parseInt(process.env.PI_DISH_SEARCH_TEXT_CACHE_OVERSIZE_BYTES || '', 10);
  return { limit: env, maxSingle: Number.isFinite(over) && over >= env ? over : env };
}

const searchIdleMs = () => envInt('PI_DISH_SEARCH_TEXT_CACHE_IDLE_MS', SEARCH_TEXT_CACHE_IDLE_MS, 1);

function scheduleSearchExpiry(): void {
  clearTimeout(searchIdleTimer); searchIdleTimer = undefined;
  const now = Date.now();
  let next = Infinity;
  for (const [k, e] of searchTextCache) {
    if (e.expiresAt <= now) searchTextCache.delete(k);
    else if (e.expiresAt < next) next = e.expiresAt;
  }
  if (Number.isFinite(next)) searchIdleTimer = setTimeout(scheduleSearchExpiry, Math.min(2 ** 31 - 1, Math.max(1, next - now))).unref();
}

function putSearchTextCache(file: string, entry: CachedSearchText): void {
  const { limit, maxSingle } = searchTextBudget();
  if (limit === 0 || entry.bytes > maxSingle) return;
  searchTextCache.delete(file);
  const incomingOversize = entry.bytes > limit;
  let normalBytes = incomingOversize ? 0 : entry.bytes;
  for (const [k, e] of searchTextCache) {
    if (e.bytes > limit) { if (incomingOversize) searchTextCache.delete(k); }
    else normalBytes += e.bytes;
  }
  const maxOthers = SEARCH_TEXT_CACHE_MAX_ENTRIES - 1;
  for (const [k, e] of searchTextCache) {
    if (e.bytes > limit) continue;
    if (searchTextCache.size <= maxOthers && normalBytes <= limit) break;
    normalBytes -= e.bytes; searchTextCache.delete(k);
  }
  for (const k of searchTextCache.keys()) { if (searchTextCache.size <= maxOthers) break; searchTextCache.delete(k); }
  entry.expiresAt = Date.now() + searchIdleMs();
  searchTextCache.set(file, entry);
  scheduleSearchExpiry();
}

function markSlowParse(file: string): void {
  slowParseFiles.delete(file);
  if (slowParseFiles.size >= SLOW_PARSE_FILES_MAX) slowParseFiles.delete(slowParseFiles.values().next().value!);
  slowParseFiles.add(file);
}

function envInt(name: string, fallback: number, min: number): number {
  const n = parseInt(process.env[name] || '', 10);
  return Number.isFinite(n) && n >= min ? n : fallback;
}

export function isOffsetIndexCandidate(filePath: string | SessionFileSource, stats?: fs.Stats): boolean {
  const c = normalizeSessionSource(filePath);
  if (c.profileId === AGY_BRAIN_PROFILE_ID || isAgyBrainTranscriptPath(c.file)) return false;
  let st = stats;
  if (!st) { try { st = fs.statSync(c.file); } catch { return false; } }
  return st.size > envInt('PI_DISH_OFFSET_INDEX_MIN_BYTES', MESSAGE_BUFFER_LIMIT, 0);
}

function pruneIndexCache(incomingBytes: number, keepFile?: string): void {
  const limit = envInt('PI_DISH_OFFSET_INDEX_MAX_BYTES', INDEX_CACHE_DEFAULT_MAX_BYTES, 1);
  let total = incomingBytes;
  for (const [k, idx] of indexCache) if (k !== keepFile) total += idx.approxBytes;
  const maxEntries = keepFile ? INDEX_CACHE_MAX_ENTRIES : INDEX_CACHE_MAX_ENTRIES - 1;
  for (const [k, idx] of indexCache) {
    if (k === keepFile) continue;
    if (indexCache.size <= maxEntries && total <= limit) break;
    total -= idx.approxBytes;
    indexCache.delete(k);
  }
}

function runSerialized<T>(fn: () => Promise<T>): Promise<T> {
  const next = buildChain.then(fn, fn);
  buildChain = next.then(() => undefined, () => undefined);
  return next;
}

function awaitFlightEntry(entry: InFlightBuild, signal?: AbortSignal): Promise<OffsetIndex> {
  if (signal?.aborted) return Promise.reject(abortError());
  entry.waiters++;
  let released = false;
  const release = () => { if (!released) { released = true; entry.waiters = Math.max(0, entry.waiters - 1); } };
  if (!signal) return entry.promise.finally(release);
  return new Promise<OffsetIndex>((resolve, reject) => {
    const onAbort = () => { release(); reject(abortError()); };
    signal.addEventListener('abort', onAbort, { once: true });
    entry.promise.then(
      value => { signal.removeEventListener('abort', onAbort); release(); resolve(value); },
      error => { signal.removeEventListener('abort', onAbort); release(); reject(error); },
    );
  });
}

function hasToolCall(content: unknown, name: string): boolean {
  return Array.isArray(content) && content.some(b => isRecord(b) && b.type === 'toolCall' && b.name === name);
}

function matchFastToolResult(lineBuf: Buffer): RegExpExecArray | null {
  const len = lineBuf.length;
  if (len <= 512 || lineBuf[0] !== 123 || lineBuf[len - 1] !== 125) return null;
  const m = TOOL_RESULT_FAST_RE.exec(lineBuf.toString('utf8', 0, Math.min(len, 512)));
  if (!m || m[3] === 'task') return null;
  const after = Buffer.byteLength(m[0]);
  return lineBuf.indexOf('"parentId":', after) < 0 && lineBuf.indexOf('"activeLeafId":', Math.max(after, len - 256)) < 0 ? m : null;
}

function classifyAndStepLine(
  lineBuf: Buffer, offset: number, allowFast: boolean,
  candidate: SessionFileSource, state: ProjectionState, cacheConfig: CacheRetentionConfig,
  onFastFooled?: () => void,
): ScannedLine | null {
  const len = lineBuf.length;
  if (!len) return null;
  if (allowFast) {
    const m = matchFastToolResult(lineBuf);
    if (m) return { offset, length: len, flags: FLAG_VISIBLE | FLAG_STATS_TOOL_RES, id: m[1], parentId: m[2] === 'null' ? null : m[2].slice(1, -1), isSession: false };
  }
  let raw: unknown;
  try { raw = parseSessionEntry(lineBuf.toString('utf8')); }
  catch { if (onFastFooled && matchFastToolResult(lineBuf)) onFastFooled(); return null; }
  if (!isRecord(raw)) return null;
  let flags = 0;
  if (raw.type === 'compaction') flags |= FLAG_STATS_COMPACT;
  else if (raw.type === 'model_change' || raw.type === 'service_tier_change' ||
      (raw.type === 'custom' && raw.customType === ROLLOVER_DRAFT_ENTRY_TYPE)) flags |= FLAG_STATS_READ;
  else if (raw.type === 'message' && isRecord(raw.message)) {
    if (raw.message.role === 'user') flags |= FLAG_STATS_USER;
    else if (raw.message.role === 'toolResult') flags |= FLAG_STATS_TOOL_RES;
    else if (raw.message.role === 'assistant') flags |= FLAG_STATS_READ;
  }
  try {
    const prevExpiry = state.cacheExpiry;
    const expiry = stepProjectionState(raw, candidate, state, cacheConfig);
    if (raw.type === 'model_change' || raw.type === 'service_tier_change' || expiry !== null || prevExpiry !== state.cacheExpiry) {
      flags |= FLAG_CONTINUITY;
    }
    if (isContextReset(raw)) flags |= FLAG_CONTINUITY | FLAG_CONTEXT_RESET;
    if (raw.type === 'message' && raw.message) {
      const m = (typeof raw.message === 'object' ? raw.message : Object(raw.message)) as Record<string, unknown>;
      if (!(m.role === 'custom' && m.display === false)) {
        flags |= FLAG_VISIBLE;
        if (m.role === 'assistant') {
          flags |= FLAG_ASSISTANT;
          if (hasToolCall(m.content, 'task')) flags |= FLAG_TASK_CALL;
        } else if (m.role === 'user') flags |= FLAG_USER;
        else if (m.role === 'toolResult' && m.toolName === 'task') flags |= FLAG_TASK_RESULT;
        if (hasToolCall(m.content, 'set_mood')) flags |= FLAG_SET_MOOD;
      }
    } else if (raw.type === 'custom_message') {
      if (raw.customType === 'session-message') flags |= FLAG_VISIBLE | FLAG_USER;
      else if (raw.customType === 'interrupted-thinking' || raw.display !== false) {
        flags |= FLAG_VISIBLE;
        if (hasToolCall(raw.content, 'set_mood')) flags |= FLAG_SET_MOOD;
      }
    } else if (raw.type === 'custom' && raw.customType === TURN_ERROR_ENTRY_TYPE && turnErrorData(raw.data)) {
      flags |= FLAG_VISIBLE | FLAG_ASSISTANT;
    } else if (raw.type === 'branch_summary') {
      flags |= FLAG_VISIBLE;
    }
  } catch { /* Match parseMessageData try/catch semantics per line. */ }
  const out: ScannedLine = { offset, length: len, flags, id: raw.id, parentId: raw.parentId, isSession: raw.type === 'session' };
  if (raw.activeLeafId !== undefined) out.activeLeafId = raw.activeLeafId;
  return out;
}

async function scanRange(
  fd: number, startPos: number, endPos: number, baseCount: number,
  candidate: SessionFileSource, state: ProjectionState, cacheConfig: CacheRetentionConfig,
  allowFast: boolean,
  onBatch?: (batch: readonly ScannedLine[], state: ProjectionState) => void,
): Promise<{ lines: ScannedLine[]; endsNl: boolean; fastFooled: number }> {
  const buf = Buffer.allocUnsafe(READ_CHUNK_BYTES);
  const out: ScannedLine[] = [];
  let pos = startPos, lineStart = startPos, count = baseCount, partialLen = 0, endsNl = false, fastFooled = 0;
  let partial: Buffer[] = [];
  let sliceStart = performance.now();
  const trackFooled = allowFast ? undefined : () => { fastFooled++; };

  while (pos < endPos) {
    const n = readExact(fd, buf, Math.min(READ_CHUNK_BYTES, endPos - pos), pos);
    if (!n) break;
    let start = 0;
    for (let nl = buf.indexOf(10, start); nl >= 0 && nl < n; nl = buf.indexOf(10, start)) {
      const seg = buf.subarray(start, nl);
      const lineBuf = partial.length ? Buffer.concat([...partial, seg], partialLen + seg.length) : seg;
      partial = []; partialLen = 0;
      const item = classifyAndStepLine(lineBuf, lineStart, allowFast, candidate, state, cacheConfig, trackFooled);
      if (item) {
        if (++count % CHECKPOINT_STRIDE === 0) item.checkpoint = createProjectionState(state);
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
    if (onBatch && out.length >= 256) { onBatch(out, state); out.length = 0; }
    if (pos < endPos && performance.now() - sliceStart >= YIELD_SLICE_MS) {
      await new Promise<void>(r => setImmediate(r));
      sliceStart = performance.now();
    }
  }
  if (partialLen > 0) {
    endsNl = false;
    const lineBuf = partial.length === 1 ? partial[0]! : Buffer.concat(partial, partialLen);
    const item = classifyAndStepLine(lineBuf, lineStart, false, candidate, state, cacheConfig, trackFooled);
    if (item) out.push(item);
  }
  if (onBatch && out.length) { onBatch(out, state); out.length = 0; }
  return { lines: out, endsNl, fastFooled };
}

function appendScannedLines(index: OffsetIndex, scanned: readonly ScannedLine[], state: ProjectionState, profileId?: string): void {
  if (index.count + scanned.length > index.capacity) {
    let cap = index.capacity;
    while (cap < index.count + scanned.length) cap *= 2;
    const o = new Float64Array(cap); o.set(index.offsets); index.offsets = o;
    const l = new Uint32Array(cap); l.set(index.lengths); index.lengths = l;
    const f = new Uint16Array(cap); f.set(index.flags); index.flags = f;
    index.capacity = cap;
  }
  let linearTip = index.activeValid && index.activeAtTip && !index.preTree && index.treeById.size > 0 && index.tipLeafId === index.activeLeafId;
  let curTip = index.tipLeafId;
  for (const item of scanned) {
    const idx = index.count++;
    index.offsets[idx] = item.offset; index.lengths[idx] = item.length; index.flags[idx] = item.flags;
    index.ids.push(item.id); index.parentIds.push(item.parentId);
    if (item.checkpoint) index.checkpoints.push({ nodeIdx: idx + 1, state: item.checkpoint });
    if (item.flags & (FLAG_TASK_CALL | FLAG_TASK_RESULT)) index.taskNodes.push(idx);
    if ((item.flags & FLAG_VISIBLE) && item.id) index.msgById.set(item.id, idx);
    let sideSameLeaf = false;
    if (!item.isSession && item.id) {
      if (item.parentId === undefined) {
        index.preTree = true; linearTip = false;
      } else {
        const next = entryActiveLeaf(item, profileId);
        sideSameLeaf = next !== item.id && next === curTip;
        if (linearTip && (index.treeById.has(item.id) || (!sideSameLeaf && (next !== item.id || item.parentId !== curTip)))) linearTip = false;
        index.treeById.set(item.id, idx);
        curTip = next;
        index.tipLeafId = next;
        if (next === item.id) index.lastOwnLeafId = item.id;
      }
    }
    if (linearTip && !sideSameLeaf && (item.flags & FLAG_VISIBLE)) index.activeMsgNodes.push(idx);
  }
  index.endState = state;
  if (linearTip) index.activeLeafId = index.tipLeafId;
  else index.activeValid = false;
  index.approxBytes = Math.max(4096, index.count * 256 + index.checkpoints.length * 256);
}

function resolveActiveNodes(index: OffsetIndex, leafOverride?: unknown): number[] {
  if (index.activeValid && (leafOverride === undefined ? index.activeAtTip : index.preTree || index.activeLeafId === leafOverride)) {
    return index.activeMsgNodes;
  }
  const out: number[] = [];
  if (index.preTree) {
    for (let i = 0; i < index.count; i++) if (index.flags[i]! & FLAG_VISIBLE) out.push(i);
    index.activeMsgNodes = out; index.activeLeafId = undefined; index.activeAtTip = true; index.activeValid = true;
    return out;
  }
  const resolvedTip = resolveTipLeaf(index.tipLeafId, index.lastOwnLeafId, id => index.treeById.has(id));
  let leafId: unknown = resolvedTip;
  if (leafOverride !== undefined) {
    if (leafOverride !== null && !index.treeById.has(leafOverride)) throw new Error(`Session tree leaf not found: ${leafOverride}`);
    leafId = leafOverride;
  }
  let active: Set<unknown> | null = null;
  if (leafId === null && (leafOverride === null || index.treeById.size > 0)) {
    active = new Set();
  } else if (leafId) {
    active = new Set();
    for (let cur: unknown = leafId; cur != null && !active.has(cur); ) {
      active.add(cur);
      const nodeIdx = index.treeById.get(cur);
      cur = nodeIdx !== undefined ? index.parentIds[nodeIdx] : undefined;
    }
  }
  for (let i = 0; i < index.count; i++) {
    if (!(index.flags[i]! & FLAG_VISIBLE)) continue;
    const id = index.ids[i];
    if (active && id && !active.has(id)) continue;
    out.push(i);
  }
  index.activeMsgNodes = out;
  index.activeLeafId = active ? leafId : undefined;
  index.activeAtTip = leafOverride === undefined || leafId === resolvedTip;
  index.activeValid = true;
  return out;
}

async function extendOffsetIndex(index: OffsetIndex, candidate: SessionFileSource, stats: fs.Stats): Promise<boolean> {
  if (!index.endsNl || !index.digest || stats.dev !== index.stats.dev || stats.ino !== index.stats.ino || stats.size <= index.stats.size) {
    return false;
  }
  const fd = fs.openSync(index.file, 'r');
  try {
    if (!anchoredDigest(fd, index.stats.size)?.equals(index.digest)) return false;
    const nextState = createProjectionState(index.endState);
    const { lines, endsNl } = await scanRange(fd, index.stats.size, stats.size, index.count, candidate, nextState, loadCacheRetentionConfig(), !slowParseFiles.has(index.file));
    const after = fs.fstatSync(fd);
    if (!sameInodeUnchangedOrGrown(stats, after)) return false;
    if (!sameFile(stats, after) && !anchoredDigest(fd, index.stats.size)?.equals(index.digest)) return false;
    let nextDigest: Buffer | undefined;
    if (endsNl) {
      const d = anchoredDigest(fd, stats.size);
      if (!d || !sameInodeUnchangedOrGrown(stats, fs.fstatSync(fd))) return false;
      nextDigest = d;
    }
    appendScannedLines(index, lines, nextState, candidate.profileId);
    index.stats = stats; index.digest = nextDigest; index.endsNl = endsNl; index.cachedStats = undefined;
    searchTextCache.delete(index.file);
    return true;
  } finally { fs.closeSync(fd); }
}

async function buildOffsetIndex(candidate: SessionFileSource, variant: string): Promise<OffsetIndex> {
  const file = candidate.file;
  const cacheConfig = loadCacheRetentionConfig();
  for (let attempt = 0; attempt < 2; attempt++) {
    const stats = fs.statSync(file);
    const preDigest = stableAnchoredDigest(file, stats);
    if (!preDigest) continue;
    const cap = 1024;
    const index: OffsetIndex = {
      file, variant, stats, digest: undefined, endsNl: false,
      capacity: cap, count: 0, offsets: new Float64Array(cap), lengths: new Uint32Array(cap), flags: new Uint16Array(cap),
      ids: [], parentIds: [], treeById: new Map(), msgById: new Map(), tipLeafId: null, lastOwnLeafId: null, preTree: false,
      checkpoints: [{ nodeIdx: 0, state: createProjectionState() }], taskNodes: [], endState: createProjectionState(),
      activeValid: false, activeLeafId: undefined, activeAtTip: false, activeMsgNodes: [], approxBytes: 4096,
    };
    const fd = fs.openSync(file, 'r');
    const state = createProjectionState();
    const allowFast = !slowParseFiles.has(file);
    let endsNl = false, fastFooled = 0;
    try {
      buildCountForTest++;
      ({ endsNl, fastFooled } = await scanRange(fd, 0, stats.size, 0, candidate, state, cacheConfig, allowFast, (batch, st) => appendScannedLines(index, batch, st, candidate.profileId)));
    } finally { fs.closeSync(fd); }
    const verified = stableAnchoredDigest(file, stats, preDigest);
    if (!verified || !sameInodeUnchangedOrGrown(stats, fs.statSync(file))) continue;
    // Healthy file that only hit a transient mid-read rewrite auto-clears slow mode.
    if (!allowFast && fastFooled === 0) slowParseFiles.delete(file);
    index.endsNl = endsNl;
    index.digest = endsNl ? verified : undefined;
    index.endState = state;
    await new Promise<void>(r => setImmediate(r));
    return index;
  }
  throw new Error(`Transcript changed during index build: ${file}`);
}

async function refreshOrBuild(candidate: SessionFileSource, variant: string): Promise<OffsetIndex> {
  const file = candidate.file, stats = fs.statSync(file);
  const existing = indexCache.get(file);
  if (existing && existing.variant === variant) {
    if (sameFile(existing.stats, stats)) return existing;
    if (existing.stats.dev !== stats.dev || existing.stats.ino !== stats.ino) slowParseFiles.delete(file);
    if (await extendOffsetIndex(existing, candidate, stats)) { pruneIndexCache(0, file); return existing; }
    indexCache.delete(file);
    searchTextCache.delete(file);
  }
  const index = await buildOffsetIndex(candidate, variant);
  // Bounded catch-up for appends that landed during the async build so nonstop writers still answer.
  for (let pass = 0; pass < MAX_CATCHUP_EXTENDS && index.endsNl && index.digest; pass++) {
    const latest = fs.statSync(file);
    if (sameFile(index.stats, latest) || !(await extendOffsetIndex(index, candidate, latest))) break;
  }
  indexCache.delete(file);
  pruneIndexCache(index.approxBytes);
  indexCache.set(file, index);
  return index;
}

async function ensureFreshIndex(filePath: string | SessionFileSource, signal?: AbortSignal): Promise<OffsetIndex> {
  const candidate = normalizeSessionSource(filePath), variant = messageVariant(candidate);
  const entryStats = fs.statSync(candidate.file);
  for (let pass = 0; pass < 2; pass++) {
    const stats = pass === 0 ? entryStats : fs.statSync(candidate.file);
    const cached = indexCache.get(candidate.file);
    if (cached && cached.variant === variant && sameFile(cached.stats, stats)) {
      indexCache.delete(candidate.file); indexCache.set(candidate.file, cached);
      return cached;
    }
    if (signal?.aborted) throw Object.assign(new Error('Request aborted'), { name: 'AbortError' });
    const flightKey = `${candidate.file}\0${variant}`;
    let flight = inFlight.get(flightKey);
    if (!flight || flight.skipped) {
      const rec: InFlightBuild = { waiters: 0, skipped: false, promise: undefined as unknown as Promise<OffsetIndex> };
      rec.promise = runSerialized(async () => {
        if (rec.waiters === 0) {
          rec.skipped = true;
          if (inFlight.get(flightKey) === rec) inFlight.delete(flightKey);
          throw Object.assign(new Error('Build abandoned'), { name: 'AbortError' });
        }
        return refreshOrBuild(candidate, variant);
      }).finally(() => {
        if (inFlight.get(flightKey) === rec) inFlight.delete(flightKey);
      });
      // Prevent unhandledRejection if every waiter disconnects before a build fails; active waiters still see errors.
      rec.promise.catch(() => {});
      inFlight.set(flightKey, rec);
      flight = rec;
    }
    const index = await awaitFlightEntry(flight, signal);
    // If we joined an older refresh that finished behind the file size seen at entry, catch up once more.
    if (pass === 0 && index.stats.dev === entryStats.dev && index.stats.ino === entryStats.ino && index.stats.size < entryStats.size) {
      continue;
    }
    return index;
  }
  throw new Error(`Transcript refresh did not settle: ${candidate.file}`);
}

function findCheckpoint(checkpoints: readonly Checkpoint[], nodeIdx: number): Checkpoint {
  let lo = 0, hi = checkpoints.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (checkpoints[mid]!.nodeIdx <= nodeIdx) lo = mid; else hi = mid - 1; }
  return checkpoints[lo]!;
}

function binarySearchAsc(sorted: readonly number[], target: number): number {
  let lo = 0, hi = sorted.length - 1;
  while (lo <= hi) { const mid = (lo + hi) >> 1, v = sorted[mid]!; if (v === target) return mid; if (v < target) lo = mid + 1; else hi = mid - 1; }
  return -1;
}

async function materializeNodes(fd: number, index: OffsetIndex, candidate: SessionFileSource, targetNodes: readonly number[]): Promise<Map<number, SessionMessage>> {
  const out = new Map<number, SessionMessage>();
  if (!targetNodes.length) return out;
  const cacheConfig = loadCacheRetentionConfig(), estimateCost = createUsageCostEstimator(candidate.harnessId);
  const targets = new Set(targetNodes);
  let cp = findCheckpoint(index.checkpoints, targetNodes[0]!), state = createProjectionState(cp.state), cur = cp.nodeIdx;
  let sliceStart = performance.now();
  for (const target of targetNodes) {
    const nextCp = findCheckpoint(index.checkpoints, target);
    if (nextCp.nodeIdx > cur) { cp = nextCp; state = createProjectionState(cp.state); cur = cp.nodeIdx; }
    for (; cur <= target; cur++) {
      const f = index.flags[cur]!, want = targets.has(cur);
      if (!want) {
        if (!(f & FLAG_CONTINUITY)) continue;
        if ((f & FLAG_CONTEXT_RESET) && !(f & FLAG_VISIBLE)) { state.cacheExpiry = null; continue; }
      }
      const len = index.lengths[cur]!, buf = Buffer.allocUnsafe(len);
      if (readExact(fd, buf, len, index.offsets[cur]!) !== len) throw new StaleIndexReadError('Short read');
      let raw: unknown;
      try { raw = parseSessionEntry(buf.toString('utf8')); }
      catch { throw new StaleIndexReadError('Corrupt row at offset'); }
      if (!isRecord(raw) || raw.id !== index.ids[cur]) throw new StaleIndexReadError('Row id mismatch');
      try {
        const { message } = projectSessionEntry(raw, candidate, state, estimateCost, cacheConfig);
        if (want) {
          if (!message) throw new StaleIndexReadError('Visible row disappeared');
          out.set(cur, message);
        }
      } catch (error) {
        if (error instanceof StaleIndexReadError) throw error;
      }
      if (performance.now() - sliceStart >= YIELD_SLICE_MS) {
        await new Promise<void>(r => setImmediate(r));
        sliceStart = performance.now();
      }
    }
  }
  return out;
}

async function withValidatedRead<T>(
  candidate: SessionFileSource, signal: AbortSignal | undefined,
  read: (index: OffsetIndex, openFd: () => number) => Promise<T>,
  onValid?: (index: OffsetIndex, value: T) => void,
): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (signal?.aborted) throw abortError();
    const index = await ensureFreshIndex(candidate, signal);
    if (signal?.aborted) throw abortError();
    const snapStats = index.stats, snapDigest = index.digest;
    let fd = -1, stale = false;
    const isStaleFd = (f: number) => {
      const st = fs.fstatSync(f);
      if (!sameInodeUnchangedOrGrown(snapStats, st)) return true;
      return !sameFile(snapStats, st) && (!snapDigest || !anchoredDigest(f, snapStats.size)?.equals(snapDigest));
    };
    const openFd = () => {
      if (fd < 0) {
        fd = fs.openSync(index.file, 'r');
        if (isStaleFd(fd)) stale = true;
      }
      return fd;
    };
    try {
      const value = await read(index, openFd);
      if (fd >= 0 && isStaleFd(fd)) stale = true;
      if (!stale) { onValid?.(index, value); return value; }
      indexCache.delete(index.file);
      searchTextCache.delete(index.file);
    } catch (error) {
      if (error instanceof StaleIndexReadError) {
        markSlowParse(index.file); indexCache.delete(index.file); searchTextCache.delete(index.file); continue;
      }
      throw error;
    } finally { if (fd >= 0) fs.closeSync(fd); }
  }
  throw new Error(`Transcript changed during indexed read: ${candidate.file}`);
}

export async function readSessionPageAsync(filePath: string | SessionFileSource, options: IndexedPageOptions): Promise<IndexedPageResult> {
  const candidate = normalizeSessionSource(filePath);
  return withValidatedRead(candidate, options.signal, async (index, openFd) => {
    const activeNodes = resolveActiveNodes(index, options.leafId);
    const totalMessages = activeNodes.length;
    let startIdx: number, endIdx: number, skippedRange: [number, number] | null = null;
    let catchup: { afterId: string | null; skipped?: CatchupEffects } | undefined;
    if (options.after != null) {
      startIdx = Math.max(0, options.after + 1); endIdx = totalMessages - 1;
      if (options.tailLimit != null && options.tailLimit > 0) {
        const afterNode = options.after >= 0 && options.after < totalMessages ? activeNodes[options.after]! : -1;
        const rawAfterId = afterNode >= 0 ? index.ids[afterNode] : undefined;
        catchup = { afterId: typeof rawAfterId === 'string' ? rawAfterId : null };
        const first = totalMessages - Math.min(300, options.tailLimit);
        if (first > startIdx) { skippedRange = [startIdx, first]; startIdx = first; }
      }
    } else if (options.before != null) {
      endIdx = options.before - 1; startIdx = Math.max(0, endIdx - options.limit + 1);
    } else {
      endIdx = totalMessages - 1; startIdx = Math.max(0, endIdx - options.limit + 1);
    }
    if (startIdx > endIdx || totalMessages === 0) {
      return {
        totalMessages, startIdx, endIdx, pageMessages: [], catchup,
        ...(totalMessages === 0 && index.msgById.size > 0 ? { emptyBranch: true as const } : {}),
      };
    }
    const pageNodes = activeNodes.slice(startIdx, endIdx + 1);
    const fd = openFd();
    if (skippedRange && catchup) {
      let sawAssistant = false;
      const skipTargets: number[] = [];
      for (let i = skippedRange[0]; i < skippedRange[1]; i++) {
        const n = activeNodes[i]!, f = index.flags[n]!;
        if (f & FLAG_ASSISTANT) sawAssistant = true;
        if ((options.collectEchoes && (f & FLAG_USER)) || (f & FLAG_SET_MOOD)) skipTargets.push(n);
      }
      const skipRows = skipTargets.length ? [...(await materializeNodes(fd, index, candidate, skipTargets)).values()] : [];
      catchup.skipped = catchupEffects(skipRows, 0, skipRows.length, !!options.collectEchoes);
      if (sawAssistant) catchup.skipped.assistant = true;
    }
    const sparseTaskPairs: { msgIdx: number; nodeIdx: number }[] = [];
    let readTargets = pageNodes;
    if (index.taskNodes.length && pageNodes.some(n => (index.flags[n]! & FLAG_TASK_CALL) !== 0)) {
      const merged = new Set<number>(pageNodes);
      for (const tn of index.taskNodes) {
        const msgIdx = binarySearchAsc(activeNodes, tn);
        if (msgIdx >= 0) { sparseTaskPairs.push({ msgIdx, nodeIdx: tn }); merged.add(tn); }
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

export async function readSessionMessageByIdAsync(
  filePath: string | SessionFileSource, entryId: unknown, legacyIndex?: number | null, signal?: AbortSignal,
): Promise<SessionMessage | null> {
  const candidate = normalizeSessionSource(filePath);
  return withValidatedRead(candidate, signal, async (index, openFd) => {
    let nodeIdx = index.msgById.get(entryId);
    if (nodeIdx === undefined && legacyIndex != null && Number.isSafeInteger(legacyIndex) && legacyIndex >= 0) {
      nodeIdx = resolveActiveNodes(index)[legacyIndex];
    }
    return nodeIdx === undefined ? null : ((await materializeNodes(openFd(), index, candidate, [nodeIdx])).get(nodeIdx) || null);
  });
}

function hasNonEmptyText(message: SessionMessage): boolean {
  if (typeof message.content === 'string') return message.content.trim().length > 0;
  if (!Array.isArray(message.content)) return false;
  return message.content.some(p => isRecord(p) && p.type === 'text' && typeof p.text === 'string' && p.text.trim().length > 0);
}

/** Scans backwards from the tip for the last assistant row with visible text (bounded), matching assistantPreview. */
export async function readLastAssistantMessageAsync(filePath: string | SessionFileSource, signal?: AbortSignal): Promise<SessionMessage | null> {
  const candidate = normalizeSessionSource(filePath);
  return withValidatedRead(candidate, signal, async (index, openFd) => {
    const activeNodes = resolveActiveNodes(index);
    const assistantNodes: number[] = [];
    for (let i = activeNodes.length - 1; i >= 0 && assistantNodes.length < MAX_ASSISTANT_PREVIEW_SCAN; i--) {
      if (index.flags[activeNodes[i]!]! & FLAG_ASSISTANT) assistantNodes.push(activeNodes[i]!);
    }
    if (!assistantNodes.length) return null;
    const fd = openFd();
    for (let pos = 0; pos < assistantNodes.length; ) {
      const step = pos === 0 ? 1 : 8;
      const batch = assistantNodes.slice(pos, pos + step).reverse();
      pos += step;
      const projected = await materializeNodes(fd, index, candidate, batch);
      for (let i = batch.length - 1; i >= 0; i--) {
        const msg = projected.get(batch[i]!);
        if (msg && hasNonEmptyText(msg)) return msg;
      }
    }
    return null;
  });
}

/** Non-blocking active message count; refreshes/extends the offset index rather than falling back to sync parse. */
export async function readSessionMessageCountAsync(filePath: string | SessionFileSource, signal?: AbortSignal): Promise<number> {
  const index = await ensureFreshIndex(filePath, signal);
  return resolveActiveNodes(index).length;
}

/** O(1) count when the offset index is warm and fresh; null otherwise. */
export function getCachedOffsetMessageCount(filePath: string | SessionFileSource): number | null {
  const candidate = normalizeSessionSource(filePath), cached = indexCache.get(candidate.file);
  if (!cached || cached.variant !== messageVariant(candidate)) return null;
  let stats: fs.Stats;
  try { stats = fs.statSync(candidate.file); } catch { return null; }
  return sameFile(cached.stats, stats) ? resolveActiveNodes(cached).length : null;
}

function parseIndexedRow(lineBuf: Buffer, expectedId: unknown): Record<string, unknown> {
  let raw: unknown;
  try { raw = parseSessionEntry(lineBuf.toString('utf8')); }
  catch { throw new StaleIndexReadError('Corrupt row at offset'); }
  if (!isRecord(raw) || raw.id !== expectedId) throw new StaleIndexReadError('Row id mismatch');
  return raw;
}

/** Non-blocking session stats using offset-index flag bits and the shared stats accumulator. */
export async function readSessionStatsAsync(filePath: string | SessionFileSource, signal?: AbortSignal): Promise<Readonly<SessionStats>> {
  const candidate = normalizeSessionSource(filePath);
  let snapStats: fs.Stats | undefined;
  return withValidatedRead(candidate, signal, async (index, openFd) => {
    snapStats = index.stats;
    if (index.cachedStats && sameFile(index.cachedStats.stats, snapStats)) { statsCacheHitsForTest++; return index.cachedStats.value; }
    const acc = createSessionStatsAccumulator(candidate), count = index.count;
    let userMessages = 0, toolResults = 0, compactions = 0, fd = -1, sliceStart = performance.now();
    for (let i = 0; i < count; i++) {
      const f = index.flags[i]!;
      if (f & FLAG_STATS_USER) userMessages++;
      else if (f & FLAG_STATS_TOOL_RES) toolResults++;
      else if (f & FLAG_STATS_COMPACT) compactions++;
      else if (f & FLAG_STATS_READ) {
        if (fd < 0) fd = openFd();
        const len = index.lengths[i]!, buf = Buffer.allocUnsafe(len);
        if (readExact(fd, buf, len, index.offsets[i]!) !== len) throw new StaleIndexReadError('Short read');
        acc.addEntry(parseIndexedRow(buf, index.ids[i]));
      }
      if ((i & 31) === 31 && performance.now() - sliceStart >= YIELD_SLICE_MS) sliceStart = await yieldSlice(signal);
    }
    acc.addCounts({ userMessages, toolResults, compactions });
    return acc.finish();
  }, (index, value) => { if (snapStats && sameFile(index.stats, snapStats)) index.cachedStats = { stats: snapStats, value }; });
}

const matchesSearchTokens = (text: string, tokens: readonly string[], mode: 'message' | 'any'): boolean =>
  !!text && (mode === 'any' ? tokens.some(t => text.includes(t)) : tokens.every(t => text.includes(t)));

/** Non-blocking chunked in-session search over active messages, backed by a size-bounded text cache for repeat queries. */
export async function searchSessionMessagesAsync(
  filePath: string | SessionFileSource, tokens: readonly string[], mode: 'message' | 'any', signal?: AbortSignal,
): Promise<IndexedSearchResult> {
  const candidate = normalizeSessionSource(filePath), profileId = candidate.profileId || 'pi-v3';
  let pendingCache: CachedSearchText | undefined;
  return withValidatedRead(candidate, signal, async (index, openFd) => {
    pendingCache = undefined;
    const activeNodes = resolveActiveNodes(index), totalMessages = activeNodes.length;
    const snapStats = index.stats, snapLeafId = index.activeLeafId;
    if (totalMessages === 0 || !tokens.length) return { matches: [], totalMessages };
    const cached = searchTextCache.get(index.file);
    if (cached && cached.expiresAt > Date.now() && sameFile(cached.stats, snapStats) && cached.profileId === profileId &&
        cached.leafId === snapLeafId && cached.texts.length === totalMessages) {
      cached.expiresAt = Date.now() + searchIdleMs();
      searchTextCache.delete(index.file); searchTextCache.set(index.file, cached);
      scheduleSearchExpiry(); searchCacheHitsForTest++;
      const matches: { index: number; role: unknown }[] = [];
      let sliceStart = performance.now();
      for (let i = 0; i < totalMessages; i++) {
        if (matchesSearchTokens(cached.texts[i]!, tokens, mode)) matches.push({ index: i, role: cached.roles[i] });
        if ((i & 31) === 31 && performance.now() - sliceStart >= YIELD_SLICE_MS) sliceStart = await yieldSlice(signal);
      }
      return { matches, totalMessages };
    }
    if (cached && (cached.expiresAt <= Date.now() || !sameFile(cached.stats, snapStats))) searchTextCache.delete(index.file);
    const fd = openFd(), { maxSingle } = searchTextBudget(), chunkBuf = Buffer.allocUnsafe(READ_CHUNK_BYTES);
    let canCache = maxSingle > 0 && !searchAccumulating, cacheBytes = 0, chunkStart = 0, chunkEnd = 0, sliceStart = performance.now();
    const ownsAccumulator = canCache;
    if (ownsAccumulator) searchAccumulating = true;
    let roles: unknown[] | null = canCache ? [] : null, texts: string[] | null = canCache ? [] : null;
    const matches: { index: number; role: unknown }[] = [];
    try {
      for (let i = 0; i < totalMessages; i++) {
        const nodeIdx = activeNodes[i]!, off = index.offsets[nodeIdx]!, len = index.lengths[nodeIdx]!;
        let lineBuf: Buffer;
        if (off >= chunkStart && off + len <= chunkEnd) {
          lineBuf = chunkBuf.subarray(off - chunkStart, off - chunkStart + len);
        } else if (len <= READ_CHUNK_BYTES) {
          const n = readExact(fd, chunkBuf, Math.min(READ_CHUNK_BYTES, snapStats.size - off), off);
          if (n < len) throw new StaleIndexReadError('Short read');
          chunkStart = off; chunkEnd = off + n; lineBuf = chunkBuf.subarray(0, len);
        } else {
          lineBuf = Buffer.allocUnsafe(len);
          if (readExact(fd, lineBuf, len, off) !== len) throw new StaleIndexReadError('Short read');
        }
        const slice = messageSearchSlice(parseIndexedRow(lineBuf, index.ids[nodeIdx]));
        if (!slice) throw new StaleIndexReadError('Visible row disappeared');
        if (matchesSearchTokens(slice.text, tokens, mode)) matches.push({ index: i, role: slice.role });
        if (canCache) {
          cacheBytes += (NON_LATIN1_RE.test(slice.text) ? slice.text.length * 2 : slice.text.length) + 32;
          if (cacheBytes > maxSingle) { canCache = false; roles = null; texts = null; }
          else { roles!.push(slice.role); texts!.push(slice.text); }
        }
        if (((i & 15) === 15 || len > 32768) && performance.now() - sliceStart >= YIELD_SLICE_MS) sliceStart = await yieldSlice(signal);
      }
      if (canCache && roles && texts) {
        pendingCache = { stats: snapStats, profileId, leafId: snapLeafId, roles, texts, bytes: cacheBytes, expiresAt: 0 };
      }
      return { matches, totalMessages };
    } finally { if (ownsAccumulator) searchAccumulating = false; }
  }, index => { if (pendingCache && sameFile(index.stats, pendingCache.stats)) putSearchTextCache(index.file, pendingCache); });
}
