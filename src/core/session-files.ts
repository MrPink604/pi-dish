/**
 * Session JSONL readers. Files run to tens of MB, so each reader caches its
 * projection by file stamp. `getSessionInfo` returns a fresh shallow copy (callers
 * overlay live usage); other readers return cached arrays — treat as immutable.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { cacheRetentionRevision, loadCacheRetentionConfig } from './cache-retention.js';
import type { CacheRetentionConfig } from './cache-retention.js';
import { cacheExpiryForMessage, hasCacheActivity, isContextReset, isHardCacheMiss, sessionInfoFromEntries } from './session-metadata.js';
import { record as isRecord } from './helper-values.js';
import { applyLearnedCacheExpiry } from './cache-lifetime.js';
import type { CacheExpiry, SessionEntries, SessionInfo } from './session-metadata.js';
import { COST_KEYS, TOKEN_KEYS } from './session-index-data.js';
import type { IndexedUsage, UsageBucket, UsageCosts, UsageTokens } from './session-index-data.js';
import { extractTextBlocks, extractTextContent } from './helper-content.js';
import { stripVaultAttachmentsContext } from './helper-refs.js';
import { createUsageCostEstimator, isPlanProvider, pricingRevision } from './harness-pricing.js';
import type { UsageCostEstimator } from './harness-pricing.js';
import { TURN_ERROR_ENTRY_TYPE, turnErrorData } from './turn-error-entry.js';
import { AGY_BRAIN_PROFILE_ID, isAgyBrainTranscriptPath, parseAgyBrainEntries } from './agy-brain.js';
import { forEachLine, linesFromEnd } from './file-lines.js';
import { canonicalPlanProvider, parseUtcSlotMs, planTierOf, SLOT_RETENTION_MS, utcSlotKey } from './plan-limits.js';
import type { PlanProvider, PlanServiceTier, UsageSlotBucket } from './plan-limits.js';

export const ROLLOVER_DRAFT_ENTRY_TYPE = 'pi-dish-rollover-draft';

export interface SessionPlanModelSpend {
  readonly provider: PlanProvider;
  readonly model: string;
  readonly totalCostUsd: number;
  readonly handoverCostUsd: number;
  /** Standard-rate $ of Fast / Ultrafast turns (parts of `totalCostUsd`). */
  readonly fastCostUsd: number;
  readonly ultrafastCostUsd: number;
  readonly slots: Readonly<Record<string, UsageSlotBucket>>;
}

export interface SessionFileProfile {
  readonly profileId?: string;
  readonly profileVersion?: number;
  readonly harnessId?: string;
}
/** File read options, not an identity or lifecycle authority. SessionSource fits. */
export interface SessionFileSource extends SessionFileProfile { readonly file: string }
export interface SanitizedUsage extends Partial<UsageTokens> {
  totalTokens?: number;
  cost?: Readonly<Partial<UsageCosts>>;
  cacheWrite1h?: number;
}
export interface AssistantGenStats {
  readonly durationMs?: number;
  readonly outputTokens?: unknown;
  readonly ttftMs?: number;
  readonly streamMs?: number;
}
/** Borrowed display projection: external payloads retain their original values. */
export interface SessionMessage extends AssistantGenStats {
  readonly id?: unknown;
  readonly role?: unknown;
  readonly content: unknown;
  readonly timestamp?: unknown;
  readonly model?: unknown;
  readonly provider?: unknown;
  readonly responseModel?: unknown;
  readonly usage?: Readonly<SanitizedUsage>;
  readonly cacheExpiry?: Readonly<CacheExpiry>;
  readonly errorMessage?: unknown;
  readonly stopReason?: unknown;
  readonly toolName?: unknown;
  readonly toolCallId?: unknown;
  readonly isError?: unknown;
  readonly customType?: unknown;
  readonly details?: unknown;
  readonly display?: unknown;
}
export interface SessionStats {
  readonly tokens: Readonly<Omit<UsageTokens, 'reasoning'>>;
  readonly reasoningTokens: number;
  readonly cost: number;
  readonly costs: Readonly<UsageCosts>;
  readonly costUnavailable: Readonly<UsageCosts>;
  readonly responseTiming: Readonly<{ measured: number; medianMs: number | null; slowestMs: number | null }>;
  readonly ttftTiming: Readonly<{ measured: number; medianMs: number | null; slowestMs: number | null }>;
  readonly userMessages: number;
  readonly assistantMessages: number;
  readonly toolCalls: number;
  readonly toolResults: number;
  readonly compactions: number;
  readonly genMs: number;
  readonly genOutput: number;
  readonly streamMs: number;
  readonly streamOutput: number;
  readonly providers: readonly string[];
  readonly apis: readonly string[];
  readonly fastCalls: number;
  readonly hardCacheMisses: number;
  readonly planModelSpends?: readonly SessionPlanModelSpend[];
}
/** Direct parser output retains malformed JSON tree ids; the index validates its leaf. */
export interface SessionSearchProjection { text: string; tree: boolean; leafId: unknown }
interface Cached<T> { stats: fs.Stats; value: T }
interface ActiveTree { ids: Set<unknown>; leafId: unknown; atTip: boolean }
interface MessageData {
  messages: SessionMessage[];
  byId: Map<unknown, SessionMessage>;
  leafId: unknown;
  atTip: boolean;
  cursor?: MessageCursor;
  /** Lazy lowercased per-message text, index-aligned with `messages` (see readSessionSearchText). */
  searchText?: string[];
}
interface ModelContinuity { provider: unknown; model: unknown }
interface MessageCursor {
  digest: Buffer;
  anchored: boolean;
  ids: Set<unknown>;
  leaf: unknown; // undefined for pre-tree files
  model: ModelContinuity;
  tiers: { value: ServiceTierContinuity };
  cacheExpiry: CacheExpiry | null;
  policies: Map<string, { raw: CacheExpiry; served: CacheExpiry | null }>;
}
interface CachedMessageData { variant: string; stats: fs.Stats; approxBytes: number; value: MessageData }
const EMPTY_FIELDS: Readonly<Record<string, unknown>> = Object.freeze({});
/** Match JS property access on JSON values, including null throwing and boxing. */
function fields(value: unknown): Record<string, unknown> {
  if (value === null || value === undefined) throw new TypeError('Cannot read properties of null or undefined');
  return (typeof value === 'object' ? value : Object(value)) as Record<string, unknown>;
}
/** Date accepts coercible JSON values at runtime, beyond its TS overloads. */
function entryDate(value: unknown): Date {
  if (typeof value === 'string' || typeof value === 'number') return new Date(value);
  return Reflect.construct(Date, [value]) as Date;
}

// Malformed operands contribute 0. Finite operands may still overflow; that is
// preserved, and the index decoder rejects persisted nonfinite projections.
function tokenAmount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

// OMP bookkeeping entries that contribute neither transcript rows nor counters.
// `custom_message` is handled separately because visible notices use it too.
const TOLERATED_NON_MESSAGE_ENTRY_TYPES = new Set([
  'custom', 'session_init', 'reset_boundary', 'mode_change', 'ttsr_injection',
  'credential_pin', 'label', 'service_tier_change',
]);

function source(candidate: string | SessionFileSource): SessionFileSource {
  return typeof candidate === 'string' ? { file: candidate, profileId: 'pi-v3', profileVersion: 1, harnessId: 'pi' } : candidate;
}
export { source as normalizeSessionSource };

export function messageVariant(candidate: SessionFileSource): string {
  return `${candidate.profileId || 'pi-v3'}\0${candidate.profileVersion ?? 1}\0${pricingRevision(candidate.harnessId)}\0cache:${cacheRetentionRevision()}`;
}

export function sameFile(left: fs.Stats, right: fs.Stats): boolean {
  return left.mtimeMs === right.mtimeMs && left.size === right.size &&
    left.ctimeMs === right.ctimeMs && left.dev === right.dev && left.ino === right.ino;
}

export function sameInodeUnchangedOrGrown(left: fs.Stats, right: fs.Stats): boolean {
  return sameFile(left, right) || (left.dev === right.dev && left.ino === right.ino && right.size > left.size);
}

// One opportunistic raw parse shared by all readers and the corpus index. WeakRef
// avoids pinning a second large transcript; GC changes work, never freshness.
let parsedFile: { file: string; profileId: string; stats: fs.Stats; entries: WeakRef<SessionEntries>; endsNl: boolean } | undefined;
export function readSessionFileEntries(file: string, stats: fs.Stats = fs.statSync(file), profileId?: string): {
  entries: SessionEntries; endsNl: boolean;
} {
  return fileEntries(file, stats, profileId);
}

function fileEntries(file: string, stats: fs.Stats, profileId?: string, bytes?: Buffer): { entries: SessionEntries; endsNl: boolean } {
  const effectiveProfile = profileId || (isAgyBrainTranscriptPath(file) ? AGY_BRAIN_PROFILE_ID : '');
  if (parsedFile?.file === file && parsedFile.profileId === effectiveProfile && sameFile(parsedFile.stats, stats)) {
    const entries = parsedFile.entries.deref();
    if (entries) return { entries, endsNl: parsedFile.endsNl };
  }
  let entries: SessionEntries;
  let endsNl: boolean;
  if (effectiveProfile === AGY_BRAIN_PROFILE_ID) {
    const content = fs.readFileSync(file, 'utf-8');
    entries = parseAgyBrainEntries(content, file);
    endsNl = content.endsWith('\n');
  } else if (bytes) {
    // Decode individual lines: a projected string must not pin the whole raw transcript.
    const parsed: unknown[] & { firstEntryOnFirstLine?: boolean } = [];
    for (let pos = 0, index = 0; pos < bytes.length; index++) {
      const nl = bytes.indexOf(10, pos);
      addSessionLine(parsed, bytes.toString('utf8', pos, nl < 0 ? bytes.length : nl), index);
      if (nl < 0) break;
      pos = nl + 1;
    }
    entries = parsed;
    endsNl = bytes.at(-1) === 10;
  } else {
    // Line by line in bounded chunks: a transcript past Node's largest string (image rows) still reads. The read stops
    // at the size `stats` recorded, which callers index by: a message appended meanwhile is read once, next time.
    const parsed: unknown[] & { firstEntryOnFirstLine?: boolean } = [];
    let last = '';
    let lines = 0;
    forEachLine(file, (line) => { last = line; addSessionLine(parsed, line, lines++); }, stats.size);
    entries = parsed;
    endsNl = lines > 1 && last === '';
  }
  parsedFile = { file, profileId: effectiveProfile, stats, entries: new WeakRef(entries), endsNl };
  return { entries, endsNl };
}

/** File-stamp revalidating LRU shared by every reader. */
function statCached<T>(cache: Map<string, Cached<T>>, input: string | SessionFileSource, max: number, parse: (file: string, stats: fs.Stats, candidate: SessionFileSource, cached?: Cached<T>) => T, extraKey = ''): T {
  const candidate = source(input);
  const filePath = candidate.file;
  const cacheKey = `${filePath}\0${candidate.profileId || 'pi-v3'}\0${candidate.profileVersion ?? 1}\0${pricingRevision(candidate.harnessId)}${extraKey ? '\0' + extraKey : ''}`;
  const stats = fs.statSync(filePath);
  const cached = cache.get(cacheKey);
  if (cached && sameFile(cached.stats, stats)) {
    cache.delete(cacheKey); cache.set(cacheKey, cached);
    return cached.value;
  }
  const value = parse(filePath, stats, candidate, cached);
  cache.delete(cacheKey);
  if (cache.size >= max) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(cacheKey, { stats, value });
  return value;
}

const infoCache = new Map<string, Cached<SessionInfo>>();

export function getSessionInfo(filePath: string | SessionFileSource): SessionInfo {
  return { ...statCached(infoCache, filePath, 1000,
    (fp, stats, candidate) => sessionInfoFromEntries(readSessionFileEntries(fp, stats, candidate.profileId).entries, stats.mtime, candidate), `cache:${cacheRetentionRevision()}`) };
}

/** OMP's active leaf after `entry` (`PQ` in omp SessionTree); non-OMP profiles always advance to `entry.id`. */
export function entryActiveLeaf(entry: { readonly id?: unknown; readonly activeLeafId?: unknown }, profileId?: string): unknown {
  return profileId === 'omp-v1' && entry.activeLeafId !== undefined ? entry.activeLeafId : entry.id;
}

/** Fallback when an OMP side entry's activeLeafId does not exist in the tree (`QMe` in omp SessionTree). */
export function resolveTipLeaf(tipLeafId: unknown, lastOwnLeafId: unknown, hasId: (id: unknown) => boolean): unknown {
  return tipLeafId !== null && !hasId(tipLeafId) ? lastOwnLeafId : tipLeafId;
}

/**
 * Parent chain from the leaf (the *last* entry, or OMP's `activeLeafId`, as the
 * harness's SessionManager does on reopen) to the root; off-chain entries are
 * abandoned /tree branches. Null for pre-tree files (no parentId).
 */
function activeTree(entries: SessionEntries, leafOverride?: unknown, profileId?: string): ActiveTree | null {
  const byId = new Map<unknown, Record<string, unknown>>();
  let tipLeafId: unknown = null, lastOwnLeafId: unknown = null;
  for (const raw of entries) {
    const e = fields(raw);
    if (e.type === 'session' || !e.id) continue;
    if (e.parentId === undefined) return null; // pre-tree linear file
    byId.set(e.id, e);
    const next = entryActiveLeaf(e, profileId);
    tipLeafId = next;
    if (next === e.id) lastOwnLeafId = e.id;
  }
  tipLeafId = resolveTipLeaf(tipLeafId, lastOwnLeafId, id => byId.has(id));
  let leafId = tipLeafId;
  if (leafOverride !== undefined) {
    if (leafOverride !== null && !byId.has(leafOverride)) {
      throw new Error(`Session tree leaf not found: ${leafOverride}`);
    }
    leafId = leafOverride;
  }
  if (leafId === null && (leafOverride === null || byId.size > 0)) {
    return { ids: new Set(), leafId: null, atTip: leafId === tipLeafId };
  }
  if (!leafId) return null;
  const active = new Set<unknown>();
  let cur: unknown = leafId;
  while (cur != null && !active.has(cur)) {
    active.add(cur);
    cur = byId.get(cur)?.parentId; // missing parent (torn line) ends the walk
  }
  return { ids: active, leafId, atTip: leafId === tipLeafId };
}

// Snapcompact compaction records can carry tens of MB of base64 preserveData no
// projection uses. OMP serializes it last, so parse the prefix; else full parse.
const LARGE_COMPACTION_RECORD = 64 * 1024;
export function parseSessionEntry(line: string): unknown {
  if (line.length >= LARGE_COMPACTION_RECORD && line.startsWith('{"type":"compaction",')) {
    const preserveAt = line.indexOf(',"preserveData":');
    if (preserveAt > 0 && line.endsWith('}}')) {
      try {
        const entry: unknown = JSON.parse(line.slice(0, preserveAt) + '}');
        if (isRecord(entry) && entry.type === 'compaction' && typeof entry.id === 'string' &&
            (entry.parentId === null || typeof entry.parentId === 'string')) return entry;
      } catch {}
    }
  }
  return JSON.parse(line);
}

/** The next prompt omp predicted for its latest finished turn; `text` is null when that turn has none to offer. */
export interface PromptPrediction { readonly id: string; readonly text: string | null }
// omp's own limit: it never offers a longer prediction.
const PREDICTION_MAX_CHARS = 500;

/** Model output reduced to one plain line, under the rules omp applies before it shows a prediction. */
function predictionText(reply: string): string | null {
  // Several lines are omp's `composer.predictionAlternatives` list, most likely first.
  const lines = reply.split(/\r?\n/).filter(line => line.trim());
  for (const [index, line] of lines.entries()) {
    let text = (lines.length > 1 ? line.replace(/^\s*(?:[-*\u2022]|\d{1,2}[.)])\s+/, '') : line)
      // Invisible characters could hide text from the reader; the joiner builds emoji.
      .replace(/\s+/g, ' ').replace(/(?!\u200d)[\p{Cc}\p{Cf}]/gu, '').trim();
    text = (/^(?:"([^"]*)"|\u201c([^\u201c\u201d]*)\u201d|`([^`]*)`)$/.exec(text)?.slice(1).find(part => part !== undefined) ?? text).trim();
    if (!text || (index === 0 && lines.length > 1 && text.endsWith(':'))) continue;
    // `$$…$$` is omp's stand-in for a redacted secret.
    if (text.includes('NO_PREDICTION') || text.length > PREDICTION_MAX_CHARS || /\$\$(?:[A-Z0-9]+_)?[A-Z0-9]{4,}(?::[ULCM])?\$\$/.test(text)) return null;
    return text;
  }
  return null;
}

/**
 * omp's stored `composer-prediction` for the turn `leaf` is on (default: the leaf the file ends at); null when a
 * later message or compaction retired it, or none is stored yet. Reads backwards, no further than the last message.
 */
export function readPromptPrediction(file: string, leaf?: unknown): PromptPrediction | null {
  let beside: { parentId: unknown; prediction: PromptPrediction } | null = null;
  for (const line of linesFromEnd(file)) {
    let entry: unknown;
    try { entry = JSON.parse(line); } catch { continue; }
    if (!isRecord(entry) || typeof entry.id !== 'string' || entry.type === 'session') continue;
    // Usage of a side request hangs off its own branch and names the leaf it left active.
    if (leaf === undefined) leaf = entry.activeLeafId === undefined ? entry.id : entry.activeLeafId;
    if (beside && entry.id === leaf && entry.id === beside.parentId) return beside.prediction;
    if (entry.type === 'compaction' || entry.type === 'branch_summary' || entry.type === 'reset_boundary') return null;
    const message = entry.type === 'message' ? entry.message : entry.type === 'custom_message' ? entry : null;
    // Advisor notes and rows kept out of the model's context leave omp's prediction standing.
    if (isRecord(message) && message.excludeFromContext !== true
      && message.customType !== 'advisor' && message.customType !== 'eval-state-context') return null;
    if (entry.type === 'model_usage' && entry.purpose === 'composer-prediction') {
      const completion = isRecord(entry.completion) ? entry.completion : {};
      const offered = entry.stopReason === 'stop' && completion.offered !== false;
      const prediction: PromptPrediction = { id: entry.id, text: offered && typeof completion.reply === 'string' ? predictionText(completion.reply) : null };
      if (entry.id === leaf) return prediction;
      // A title that arrived while omp was predicting moved the leaf on. The prediction hangs beside it, off the
      // entry it was made for, and stands if the active path still leads there without a later message.
      if (entry.activeLeafId !== undefined) beside ??= { parentId: entry.parentId, prediction };
    }
    if (entry.id === leaf) leaf = entry.parentId;
  }
  return null;
}

/** One physical line of a Pi transcript; an unparsable line is skipped. */
function addSessionLine(entries: unknown[] & { firstEntryOnFirstLine?: boolean }, line: string, index: number): void {
  try {
    entries.push(parseSessionEntry(line));
    // Only physical line zero can be the header/title line.
    if (index === 0) entries.firstEntryOnFirstLine = true;
  } catch {}
}

export function parseSessionEntries(content: string): SessionEntries {
  const entries: unknown[] & { firstEntryOnFirstLine?: boolean } = [];
  content.split('\n').forEach((line, index) => addSessionLine(entries, line, index));
  return entries;
}

/** Chronological model changes only; reuse one state per pass. */
function advanceModelChange(entry: Record<string, unknown>, state: ModelContinuity, profileId: string | undefined, policy: 'display' | 'usage'): void {
  if (policy === 'display') {
    if (profileId === 'omp-v1' && typeof entry.model === 'string') {
      const slash = entry.model.indexOf('/');
      if (slash > 0) { state.provider = entry.model.slice(0, slash); state.model = entry.model.slice(slash + 1); }
      else { state.provider = entry.provider || state.provider; state.model = entry.model; }
    } else { state.provider = entry.provider || state.provider; state.model = entry.modelId || state.model; }
    return;
  }
  // Billing continuity admits strings only; OMP's empty suffix keeps the previous
  // model, unlike the display fallback.
  if (profileId === 'omp-v1') {
    const ref = typeof entry.model === 'string' ? entry.model : '';
    const slash = ref.indexOf('/');
    if (slash > 0) {
      state.provider = ref.slice(0, slash);
      state.model = ref.slice(slash + 1) || state.model;
    } else if (ref) {
      if (typeof entry.provider === 'string' && entry.provider) state.provider = entry.provider;
      state.model = ref;
    }
  } else {
    if (typeof entry.provider === 'string' && entry.provider) state.provider = entry.provider;
    if (typeof entry.modelId === 'string' && entry.modelId) state.model = entry.modelId;
  }
}

type ServiceTierFamily = 'openai' | 'anthropic' | 'google';
type ServiceTierContinuity = Partial<Record<ServiceTierFamily, string>> | null;

/**
 * Per-family tier map written by OMP /fast (null clears). Families mirror OMP's
 * own provider resolution; unknown providers keep the flat estimate.
 */
function advanceServiceTierChange(entry: Record<string, unknown>, tiers: { value: ServiceTierContinuity }): void {
  if (entry.type !== 'service_tier_change') return;
  const raw = entry.serviceTier;
  if (!raw || typeof raw !== 'object') { tiers.value = null; return; }
  const next: Partial<Record<ServiceTierFamily, string>> = {};
  for (const family of ['openai', 'anthropic', 'google'] as const) {
    const tier = (raw as Record<string, unknown>)[family];
    if (typeof tier === 'string' && tier) next[family] = tier;
  }
  tiers.value = Object.keys(next).length ? next : null;
}

function familyTier(provider: unknown, tiers: ServiceTierContinuity): string | undefined {
  if (!tiers) return undefined;
  if (provider === 'openai' || provider === 'openai-codex') return tiers.openai;
  if (provider === 'anthropic') return tiers.anthropic;
  if (provider === 'google' || provider === 'google-vertex') return tiers.google;
  return undefined;
}

/** Fast tiers: priority/ultrafast (ultrafast is OpenAI-only). */
function providerUnderFastTier(provider: unknown, tiers: ServiceTierContinuity): boolean {
  const tier = familyTier(provider, tiers);
  return tier === 'priority' || (tier === 'ultrafast' && (provider === 'openai' || provider === 'openai-codex'));
}

/**
 * The tier an assistant turn was served at. OMP records the served `serviceTier` on each response; entries without
 * it fall back to the /fast continuity (`service_tier_change`); unknown is normal.
 */
export function assistantPlanTier(message: Record<string, unknown>, provider: unknown, tiers: ServiceTierContinuity): PlanServiceTier {
  return planTierOf(message.serviceTier) ?? (providerUnderFastTier(provider, tiers) ? planTierOf(familyTier(provider, tiers)) : null) ?? 'normal';
}

function messageFromEntry(entry: Record<string, unknown>, candidate: SessionFileProfile | undefined,
  estimateCost: UsageCostEstimator, fallbackModel: { provider?: unknown; model?: unknown } = {}, cacheExpiry?: CacheExpiry | null, tiers: ServiceTierContinuity = null): SessionMessage | null {
  if (entry.type === 'message' && entry.message) {
    const message = fields(entry.message);
    // Hidden custom messages are model state, not transcript UI.
    if (message.role === 'custom' && message.display === false) return null;
    const usage = sanitizeUsage(message.usage);
    if (usage) {
      const estimated = messageUsageCost(candidate, message, fallbackModel, estimateCost, tiers);
      if (estimated) usage.cost = estimated;
      else delete usage.cost;
    }
    return {
      // Anchors pi's HTML export deep links (?targetId=<id>).
      id: entry.id || undefined,
      role: message.role,
      content: message.content || [],
      timestamp: message.timestamp || entry.timestamp,
      model: message.model,
      provider: message.provider || undefined,
      responseModel: message.responseModel || undefined,
      ...(cacheExpiry ? { cacheExpiry } : {}),
      usage,
      errorMessage: message.errorMessage || undefined,
      stopReason: message.stopReason || undefined,
      toolName: message.toolName || undefined,
      toolCallId: message.toolCallId || undefined,
      isError: message.isError || undefined,
      customType: message.customType || undefined,
      details: message.details || undefined,
      display: typeof message.display === 'boolean' ? message.display : undefined,
      ...assistantGenStats(entry),
    };
  }
  if (entry.type === 'custom_message') {
    if (entry.customType === 'session-message') {
      return {
        id: entry.id || undefined,
        role: 'user',
        content: [{ type: 'text', text: entry.content }],
        timestamp: entry.timestamp,
      };
    }
    // Content is private reasoning; only type/details reach the client.
    if (entry.customType === 'interrupted-thinking') {
      return {
        id: entry.id || undefined,
        role: 'custom',
        customType: entry.customType,
        content: [],
        details: entry.details || undefined,
        display: false,
        timestamp: entry.timestamp,
      };
    }
    if (entry.display === false) return null;
    return {
      id: entry.id || undefined,
      role: 'custom',
      customType: entry.customType || 'custom-message',
      content: entry.content || [],
      details: entry.details || undefined,
      display: entry.display,
      timestamp: entry.timestamp,
    };
  }
  if (entry.type === 'custom' && entry.customType === TURN_ERROR_ENTRY_TYPE) {
    const data = turnErrorData(entry.data);
    if (!data) return null;
    return {
      id: entry.id || undefined,
      role: 'assistant',
      content: [],
      timestamp: data.timestamp ?? entry.timestamp,
      model: data.model,
      provider: data.provider,
      errorMessage: data.errorMessage,
      stopReason: 'error',
    };
  }
  if (entry.type === 'branch_summary') {
    // Tree navigation injects this as context, so it is shown.
    return {
      id: entry.id || undefined,
      role: 'branchSummary',
      content: [{ type: 'text', text: entry.summary || '' }],
      timestamp: entry.timestamp,
    };
  }
  if (typeof entry.type === 'string' && TOLERATED_NON_MESSAGE_ENTRY_TYPES.has(entry.type)) return null;
  return null;
}

const searchMessageText = (role: unknown, content: unknown): string => (
  role === 'user' ? stripVaultAttachmentsContext(extractTextBlocks(content)) : extractTextContent(content)
);

export function messageSearchSlice(raw: unknown): { role: unknown; text: string } | null {
  const e = fields(raw);
  if (e.type === 'message' && e.message) {
    const m = fields(e.message);
    return m.role === 'custom' && m.display === false ? null : { role: m.role, text: searchMessageText(m.role, m.content || []).toLowerCase() };
  }
  if (e.type === 'custom_message') {
    if (e.customType === 'session-message') return { role: 'user', text: extractTextContent([{ type: 'text', text: e.content }]).toLowerCase() };
    if (e.customType === 'interrupted-thinking') return { role: 'custom', text: '' };
    return e.display === false ? null : { role: 'custom', text: extractTextContent(e.content || []).toLowerCase() };
  }
  if (e.type === 'custom' && e.customType === TURN_ERROR_ENTRY_TYPE) return turnErrorData(e.data) ? { role: 'assistant', text: '' } : null;
  if (e.type === 'branch_summary') return { role: 'branchSummary', text: extractTextContent([{ type: 'text', text: e.summary || '' }]).toLowerCase() };
  return null;
}

export interface ProjectionState {
  model: ModelContinuity;
  tiers: { value: ServiceTierContinuity };
  cacheExpiry: CacheExpiry | null;
}

export function createProjectionState(from?: ProjectionState): ProjectionState {
  return {
    model: { provider: from?.model.provider ?? null, model: from?.model.model ?? null },
    tiers: { value: from?.tiers.value ?? null },
    cacheExpiry: from?.cacheExpiry ?? null,
  };
}

export function stepProjectionState(
  entry: Record<string, unknown>,
  candidate: SessionFileProfile,
  state: ProjectionState,
  cacheConfig: CacheRetentionConfig,
): CacheExpiry | null {
  if (entry.type === 'model_change') {
    advanceModelChange(entry, state.model, candidate?.profileId, 'display');
    state.cacheExpiry = null;
  }
  advanceServiceTierChange(entry, state.tiers);
  if (isContextReset(entry)) state.cacheExpiry = null;
  const rawMessage = entry.type === 'message' && entry.message ? fields(entry.message) : null;
  if (rawMessage?.role === 'assistant') {
    const cacheMessage = {
      ...rawMessage,
      provider: rawMessage.provider ?? state.model.provider,
      model: rawMessage.model ?? state.model.model,
    };
    if (hasCacheActivity(cacheMessage)) {
      const responseCacheExpiry = cacheExpiryForMessage(cacheMessage, state.cacheExpiry, entry.timestamp, cacheConfig);
      state.cacheExpiry = responseCacheExpiry;
      return responseCacheExpiry;
    }
  }
  return null;
}

export function projectSessionEntry(
  raw: unknown,
  candidate: SessionFileProfile,
  state: ProjectionState,
  estimateCost: UsageCostEstimator,
  cacheConfig: CacheRetentionConfig,
): { entry: Record<string, unknown>; message: SessionMessage | null; responseCacheExpiry: CacheExpiry | null; served: CacheExpiry | null } {
  const entry = fields(raw);
  const responseCacheExpiry = stepProjectionState(entry, candidate, state, cacheConfig);
  const served = applyLearnedCacheExpiry(responseCacheExpiry, cacheConfig);
  const message = messageFromEntry(entry, candidate, estimateCost, state.model, served, state.tiers.value);
  return { entry, message, responseCacheExpiry, served };
}

/**
 * The stream /messages paginates over (array index is stream index), active
 * tree path only.
 */
function parseMessageData(entries: SessionEntries, candidate: SessionFileProfile, leafOverride?: unknown,
  digest?: Buffer, anchored = false, previous?: MessageData, slice?: { leaf: unknown; len: number },
  skipIds?: ReadonlySet<unknown>): MessageData {
  const cacheConfig = loadCacheRetentionConfig();
  const estimateCost = createUsageCostEstimator(candidate?.harnessId);
  const tree = previous ? null : activeTree(entries, leafOverride, candidate?.profileId);
  const active = tree?.ids;
  const messages: SessionMessage[] = [];
  // Reuse private lookup/cursor collections in place on validated extends;
  // `messages` stays immutable via concat and `searchText` is omitted.
  const byId = previous ? previous.byId : new Map<unknown, SessionMessage>();
  const state = createProjectionState(previous?.cursor);
  const resolvedLeaf = previous ? leafOverride : tree?.leafId;
  const cursor: MessageCursor | undefined = digest ? {
    digest, anchored, ids: previous?.cursor ? previous.cursor.ids : new Set<unknown>(),
    leaf: resolvedLeaf, model: state.model, tiers: state.tiers, cacheExpiry: state.cacheExpiry,
    policies: previous?.cursor ? previous.cursor.policies : new Map(),
  } : undefined;
  for (const raw of entries) {
    try {
      const { entry, message, responseCacheExpiry, served } = projectSessionEntry(raw, candidate, state, estimateCost, cacheConfig);
      if (cursor && entry.type !== 'session' && entry.id) cursor.ids.add(entry.id);
      if (cursor && responseCacheExpiry && responseCacheExpiry.basis !== 'fixed') {
        cursor.policies.set(`${responseCacheExpiry.identity}\0${responseCacheExpiry.tier ?? ''}`, { raw: responseCacheExpiry, served });
      }
      if (message) {
        // Abandoned entries stay addressable so a rendered lazy image URL can't
        // change meaning after /tree navigation.
        if (entry.id) byId.set(entry.id, message);
        if ((!active || !entry.id || active.has(entry.id)) && (!skipIds || !skipIds.has(entry.id))) messages.push(message);
      }
    } catch (e) {}
    if (slice && isRecord(raw) && raw.id === slice.leaf) slice.len = (previous?.messages.length ?? 0) + messages.length;
  }
  if (cursor) cursor.cacheExpiry = state.cacheExpiry;
  return { messages: previous ? previous.messages.concat(messages) : messages, byId, leafId: resolvedLeaf, atTip: previous || !tree ? true : tree.atTip, cursor };
}

// API boundary: copy only documented counters and cost components.
export function sanitizeUsage(usage: unknown): SanitizedUsage | undefined {
  if (!usage || typeof usage !== 'object') return undefined;
  const raw = fields(usage);
  const out: SanitizedUsage = {};
  for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'cacheWrite1h', 'reasoning', 'totalTokens'] as const) {
    const value = raw[key];
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
  }
  if (raw.cost && typeof raw.cost === 'object') {
    const rawCost = fields(raw.cost);
    const cost: Partial<UsageCosts> = {};
    for (const key of COST_KEYS) {
      const value = rawCost[key];
      if (typeof value === 'number' && Number.isFinite(value)) cost[key] = value;
    }
    if (Object.keys(cost).length) out.cost = cost;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Single-step API call span: `message.timestamp` (request start) → `entry.timestamp` (append). */
function assistantStepDurationMs(entry: Record<string, unknown>): number | undefined {
  const m = fields(entry.message);
  if (m.role !== 'assistant') return undefined;
  const start = m.timestamp;
  const end = entry.timestamp ? entryDate(entry.timestamp).getTime() : NaN;
  if (typeof start !== 'number' || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) return undefined;
  return end - start;
}

/** Per-step TTFT (`message.ttft` in ms, recorded natively by OMP and by ACP / Pi bridge). */
function assistantStepTtftMs(entry: Record<string, unknown>, stepMs?: number): number | undefined {
  const m = fields(entry.message);
  if (m.role !== 'assistant') return undefined;
  const raw = m.ttft;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return undefined;
  const rounded = Math.round(raw);
  return stepMs !== undefined ? Math.min(stepMs, rounded) : rounded;
}

/**
 * Generation timing paired with `message.usage.output`. Harnesses that report
 * cumulative turn usage only on the closing segment (ACP) stamp `turnDurationMs`
 * (and `turnTtftMs`) with the sum of the turn's model-step spans so effective
 * and post-TTFT streaming speeds match the token scope.
 */
function assistantGenStats(entry: Record<string, unknown>): AssistantGenStats {
  const m = fields(entry.message);
  if (m.role !== 'assistant') return {};
  const stepMs = assistantStepDurationMs(entry);
  const stepTtftMs = assistantStepTtftMs(entry, stepMs);
  const turnMs = typeof m.turnDurationMs === 'number' && Number.isFinite(m.turnDurationMs) && m.turnDurationMs > 0
    ? m.turnDurationMs
    : undefined;
  const turnTtftMs = typeof m.turnTtftMs === 'number' && Number.isFinite(m.turnTtftMs) && m.turnTtftMs >= 0
    ? Math.round(m.turnTtftMs)
    : undefined;
  const durationMs = turnMs ?? stepMs;
  if (!durationMs) {
    return stepTtftMs !== undefined ? { ttftMs: stepTtftMs } : {};
  }
  const ttftMs = stepTtftMs ?? (turnTtftMs !== undefined ? Math.min(durationMs, turnTtftMs) : undefined);
  const ttftSpan = turnMs !== undefined ? (turnTtftMs ?? stepTtftMs) : stepTtftMs;
  const streamMs = ttftSpan !== undefined && durationMs > ttftSpan ? durationMs - ttftSpan : undefined;
  return {
    durationMs,
    outputTokens: fields(m.usage ?? EMPTY_FIELDS).output || 0,
    ...(ttftMs !== undefined ? { ttftMs } : {}),
    ...(streamMs ? { streamMs } : {}),
  };
}

// Keyed by transcript path (at most one full parse per file, never per leafId)
// and bounded by entry count and approximate retained bytes (one oversize entry exempt).
const messagesCache = new Map<string, CachedMessageData>();
const MESSAGES_CACHE_MAX_ENTRIES = 8;
const MESSAGES_CACHE_DEFAULT_MAX_BYTES = 256 * 1024 * 1024;
// Bound temporary full/delta read buffers so large transcripts stay on bounded reads.
export const MESSAGE_BUFFER_LIMIT = 16 * 1024 * 1024;
const ANCHOR_EDGE = 64 * 1024, ANCHOR_SLICE = 4 * 1024, ANCHOR_SLICES = 16;

// Measured retained heap is ~1.05x–1.26x file size (~1.7x with lowercased searchText);
// 1.3x keeps two ~70 MiB sessions inside 256 MiB while bounding total heap well under 4 GiB.
function approxMessageBytes(size: number, withSearch = false): number {
  return Math.max(1024, Math.round(size * (withSearch ? 1.7 : 1.3)));
}

function pruneMessagesCache(incoming: number, skipFile?: string): void {
  const env = parseInt(process.env.PI_DISH_MESSAGES_CACHE_MAX_BYTES || '', 10);
  const limit = Number.isFinite(env) && env > 0 ? env : MESSAGES_CACHE_DEFAULT_MAX_BYTES;
  const maxEntries = skipFile ? MESSAGES_CACHE_MAX_ENTRIES : MESSAGES_CACHE_MAX_ENTRIES - 1;
  const incomingOversize = skipFile ? (messagesCache.get(skipFile)?.approxBytes ?? 0) > limit : incoming > limit;
  // Exempt at most one oversize (> limit) entry from the shared byte budget so reading
  // ordinary sessions does not evict a giant transcript; a newer oversize entry replaces it.
  let normalBytes = !skipFile && incoming <= limit ? incoming : 0;
  for (const [k, e] of messagesCache) {
    if (e.approxBytes > limit) {
      if (k !== skipFile && incomingOversize) messagesCache.delete(k);
    } else normalBytes += e.approxBytes;
  }
  // Evict oldest normal entries first (for both shared budget and entry count);
  // evict the exempt oversize entry only if no normal entry remains to satisfy count.
  for (const [k, e] of messagesCache) {
    if (k === skipFile || e.approxBytes > limit) continue;
    if (messagesCache.size <= maxEntries && normalBytes <= limit) break;
    normalBytes -= e.approxBytes;
    messagesCache.delete(k);
  }
  if (messagesCache.size > maxEntries) {
    for (const k of messagesCache.keys()) {
      if (k === skipFile) continue;
      if (messagesCache.size <= maxEntries) break;
      messagesCache.delete(k);
    }
  }
}

export function readExact(fd: number, buf: Buffer, len: number, pos: number): number {
  let off = 0, n = 0;
  while (off < len && (n = fs.readSync(fd, buf, off, len - off, pos + off)) > 0) off += n;
  return off;
}

// Bounded prefix fingerprint (>16 MiB): size + head/tail 64 KiB + 16x4 KiB interior (~192 KiB).
export function anchoredDigest(fd: number, size: number): Buffer | undefined {
  const hash = createHash('sha1').update(String(size));
  const buf = Buffer.allocUnsafe(ANCHOR_EDGE);
  const slice = (off: number, len: number) => readExact(fd, buf, len, off) === len && (hash.update(buf.subarray(0, len)), true);
  if (size <= 0 || !slice(0, Math.min(ANCHOR_EDGE, size))) return;
  for (let i = 1; i <= ANCHOR_SLICES; i++) {
    const off = Math.floor((size * i) / (ANCHOR_SLICES + 1));
    if (!slice(off, Math.min(ANCHOR_SLICE, size - off))) return;
  }
  const tail = Math.max(0, size - ANCHOR_EDGE);
  return slice(tail, size - tail) ? hash.digest() : undefined;
}

export function stableAnchoredDigest(file: string, stats: fs.Stats, expected?: Buffer): Buffer | undefined {
  const fd = fs.openSync(file, 'r');
  try {
    const d = sameInodeUnchangedOrGrown(stats, fs.fstatSync(fd)) ? anchoredDigest(fd, stats.size) : undefined;
    return d && (!expected || d.equals(expected)) && sameInodeUnchangedOrGrown(stats, fs.fstatSync(fd)) ? d : undefined;
  } finally { fs.closeSync(fd); }
}

function readTailDelta(file: string, stats: fs.Stats, old: CachedMessageData): { delta: Buffer; digest: Buffer } | undefined {
  const deltaSize = stats.size - old.stats.size;
  if (!old.value.cursor?.anchored || old.stats.dev !== stats.dev || old.stats.ino !== stats.ino ||
      deltaSize <= 0 || deltaSize > MESSAGE_BUFFER_LIMIT) return;
  const fd = fs.openSync(file, 'r');
  try {
    if (!anchoredDigest(fd, old.stats.size)?.equals(old.value.cursor.digest)) return;
    const delta = Buffer.allocUnsafe(deltaSize);
    if (readExact(fd, delta, deltaSize, old.stats.size) !== deltaSize || delta.at(-1) !== 10) return;
    const after = fs.fstatSync(fd);
    if (!sameInodeUnchangedOrGrown(stats, after)) return;
    if (!sameFile(stats, after) && !anchoredDigest(fd, old.stats.size)?.equals(old.value.cursor.digest)) return;
    const digest = anchoredDigest(fd, stats.size);
    return digest && sameInodeUnchangedOrGrown(stats, fs.fstatSync(fd)) ? { delta, digest } : undefined;
  } finally { fs.closeSync(fd); }
}

function extendMessages(delta: Buffer, digest: Buffer, anchored: boolean, candidate: SessionFileSource, previous: MessageData,
  leafOverride?: unknown, view?: { sliceLen?: number }): MessageData | undefined {
  const cursor = previous.cursor;
  if (!cursor || !delta.length || delta.at(-1) !== 10) return;
  let leaf = cursor.leaf;
  const entries: unknown[] = [], ids = new Set<string>(), sideIds = new Set<string>();
  for (let pos = 0; pos < delta.length - 1;) {
    const nl = delta.indexOf(10, pos), end = nl < 0 || nl >= delta.length - 1 ? delta.length - 1 : nl;
    let e: unknown;
    try { e = parseSessionEntry(delta.toString('utf8', pos, end)); } catch { return; }
    pos = end + 1;
    if (!isRecord(e) || typeof e.type !== 'string' || e.type === 'session') return;
    if (e.type === 'message' && e.message !== undefined && !isRecord(e.message)) return;
    const next = entryActiveLeaf(e, candidate.profileId);
    const isSide = next !== e.id;
    if (isSide ? (e.parentId === undefined || leaf === undefined || next !== leaf) : e.parentId !== leaf) return;
    if (e.id !== undefined || leaf !== undefined) {
      if (typeof e.id !== 'string' || !e.id || cursor.ids.has(e.id) || ids.has(e.id)) return;
      ids.add(e.id);
      if (isSide) sideIds.add(e.id);
      else if (leaf !== undefined) leaf = e.id;
    }
    entries.push(e);
  }
  if (!entries.length) return;
  const lagging = leafOverride !== undefined && leafOverride !== leaf;
  if (lagging && (cursor.leaf === undefined || (leafOverride !== cursor.leaf && !(typeof leafOverride === 'string' && ids.has(leafOverride) && !sideIds.has(leafOverride))))) return;
  // Learned expiry can change without a settings revision. A full parse would
  // reprice those earlier rows too; don't reuse them if their policy moved.
  for (const { raw, served } of cursor.policies.values()) {
    const now = applyLearnedCacheExpiry(raw);
    if (now?.basis !== served?.basis || now?.retentionMs !== served?.retentionMs || now?.retention !== served?.retention) return;
  }
  const slice = lagging ? { leaf: leafOverride, len: previous.messages.length } : undefined;
  const extended = parseMessageData(entries, candidate, leaf, digest, anchored, previous, slice, sideIds.size ? sideIds : undefined);
  if (slice && view) view.sliceLen = slice.len;
  return extended;
}

function loadMessageData(file: string, stats: fs.Stats, candidate: SessionFileSource, leafOverride: unknown,
  old: CachedMessageData | undefined, release: () => void, view: { sliceLen?: number }): MessageData {
  if (candidate.profileId === AGY_BRAIN_PROFILE_ID || isAgyBrainTranscriptPath(file)) {
    old = undefined; release();
    return parseMessageData(readSessionFileEntries(file, stats, candidate.profileId).entries, candidate, leafOverride);
  }
  if (old && sameFile(old.stats, stats)) {
    const { digest, anchored } = old.value.cursor ?? {};
    old = undefined; release();
    return parseMessageData(readSessionFileEntries(file, stats, candidate.profileId).entries, candidate, leafOverride, digest, anchored);
  }
  if (stats.size > MESSAGE_BUFFER_LIMIT) {
    const tail = old && readTailDelta(file, stats, old);
    const extended = tail && extendMessages(tail.delta, tail.digest, true, candidate, old!.value, leafOverride, view);
    if (extended) return extended;
    old = undefined; release();
    // Parse stops at stats.size, so a pure append during the parse keeps a valid prefix digest.
    const preDigest = stableAnchoredDigest(file, stats);
    const { entries, endsNl } = readSessionFileEntries(file, stats, candidate.profileId);
    const digest = endsNl && preDigest ? stableAnchoredDigest(file, stats, preDigest) : undefined;
    return parseMessageData(entries, candidate, leafOverride, digest, true);
  }
  const fd = fs.openSync(file, 'r');
  let bytes: Buffer, stable: boolean;
  try {
    bytes = Buffer.allocUnsafe(stats.size);
    const pos = readExact(fd, bytes, stats.size, 0);
    if (pos < bytes.length) bytes = bytes.subarray(0, pos);
    stable = pos === stats.size && sameFile(stats, fs.fstatSync(fd));
  } finally { fs.closeSync(fd); }

  let digest: Buffer | undefined;
  if (stable && bytes.at(-1) === 10) {
    // Same-inode growth is not proof of append. SHA-1 detects prefix changes;
    // the digest is not an identity or authorization check.
    const hash = createHash('sha1');
    if (old?.value.cursor && !old.value.cursor.anchored && old.stats.dev === stats.dev && old.stats.ino === stats.ino && old.stats.size < stats.size) {
      hash.update(bytes.subarray(0, old.stats.size));
      const matches = hash.copy().digest().equals(old.value.cursor.digest);
      const delta = bytes.subarray(old.stats.size);
      digest = hash.update(delta).digest();
      if (matches) {
        const extended = extendMessages(delta, digest, false, candidate, old.value, leafOverride, view);
        if (extended) return extended;
      }
    } else digest = hash.update(bytes).digest();
  }
  old = undefined; release();
  // Same bytes for hashing and parsing, including malformed or non-linear deltas.
  return parseMessageData(fileEntries(file, stats, candidate.profileId, bytes).entries, candidate, leafOverride, digest, false);
}

function messageData(filePath: string | SessionFileSource, leafOverride?: unknown, anyLeaf = false): MessageData {
  const candidate = source(filePath);
  const file = candidate.file;
  const variant = messageVariant(candidate);
  const stats = fs.statSync(file);
  let cached = messagesCache.get(file);
  if (cached && cached.variant === variant && sameFile(cached.stats, stats) &&
      (anyLeaf || (leafOverride === undefined ? cached.value.atTip : cached.value.leafId === leafOverride))) {
    messagesCache.delete(file);
    messagesCache.set(file, cached);
    return cached.value;
  }
  const incomingBytes = approxMessageBytes(stats.size);
  let prev = cached?.variant === variant ? cached : undefined;
  cached = undefined;
  const release = () => {
    prev = undefined;
    messagesCache.delete(file);
    pruneMessagesCache(incomingBytes);
    if (parsedFile?.file === file && !sameFile(parsedFile.stats, stats)) parsedFile = undefined;
  };
  const view: { sliceLen?: number } = {};
  const value = loadMessageData(file, stats, candidate, leafOverride, prev, release, view);
  messagesCache.delete(file);
  pruneMessagesCache(incomingBytes);
  messagesCache.set(file, { variant, stats, approxBytes: incomingBytes, value });
  return view.sliceLen !== undefined ? { ...value, messages: value.messages.slice(0, view.sliceLen) } : value;
}

export function readSessionMessages(filePath: string | SessionFileSource): readonly SessionMessage[] {
  // Sized above the client's 5-session retention (lazy images, warm-restore).
  return messageData(filePath).messages;
}

// A live OMP session can move its leaf without a JSONL anchor, so the bridge
// decides the branch. Shares the single per-file cache entry so advancing
// leaves extend in place instead of pinning one full parse per leaf.
export function readSessionMessagesAtLeaf(filePath: string | SessionFileSource, leafId: unknown): readonly SessionMessage[] {
  return readSessionBranch(filePath, leafId).messages;
}

export function readSessionBranch(filePath: string | SessionFileSource, leafId?: unknown): {
  readonly messages: readonly SessionMessage[];
  readonly emptyBranch: boolean;
} {
  const data = messageData(filePath, leafId);
  return { messages: data.messages, emptyBranch: data.messages.length === 0 && data.byId.size > 0 };
}

export function readSessionMessageById(filePath: string | SessionFileSource, entryId: unknown): SessionMessage | null {
  return messageData(filePath, undefined, true).byId.get(entryId) || null;
}

/**
 * Lowercased text index-aligned with readSessionMessages, memoized on the shared
 * cache entry so both come from one revalidation.
 */
export function readSessionSearchText(filePath: string | SessionFileSource): {
  readonly messages: readonly SessionMessage[]; readonly texts: readonly string[];
} {
  const candidate = source(filePath);
  const data = messageData(candidate);
  if (!data.searchText) {
    data.searchText = data.messages.map(message => searchMessageText(message.role, message.content).toLowerCase());
    const cached = messagesCache.get(candidate.file);
    if (cached?.value === data) {
      cached.approxBytes = approxMessageBytes(cached.stats.size, true);
      pruneMessagesCache(0, candidate.file);
    }
  }
  return { messages: data.messages, texts: data.searchText };
}

/**
 * Prose cap only stops one giant paste eating the budget; tool results are
 * low-recall dumps. Session-cap overflow drops the *oldest* text.
 */
const SEARCH_TEXT_PROSE_CAP = 100_000;
const SEARCH_TEXT_TOOL_RESULT_CAP = 500;
const SEARCH_TEXT_TOOL_CALL_CAP = 300;
export const SEARCH_TEXT_SESSION_CAP = 4_000_000;

// High-recall args (paths, commands, URLs) go first so bulky args (oldText)
// can't crowd them out of the per-call cap.
const TOOL_ARG_PRIORITY = new Set([
  'path', 'file_path', 'filename', 'file', 'cwd', 'command', 'cmd',
  'url', 'pattern', 'query',
]);

// Copy slices shorter than the parent so V8 SlicedStrings don't pin giant tool outputs.
const unpinSlice = (s: string, cap: number): string => (s.length > cap ? Buffer.from(s.slice(0, cap)).toString() : s);

function toolCallSearchText(block: Record<string, unknown>): string {
  const first: unknown[] = [block.name || ''];
  const rest: string[] = [];
  if (block.arguments && typeof block.arguments === 'object') {
    for (const [key, value] of Object.entries(block.arguments)) {
      if (typeof value !== 'string' || !value) continue;
      (TOOL_ARG_PRIORITY.has(key) ? first : rest).push(value);
    }
  }
  return unpinSlice(first.concat(rest).join(' '), SEARCH_TEXT_TOOL_CALL_CAP);
}

/** Searchable text fragments for one parsed entry, independent of branch filtering. */
function searchTextPartsForEntry(raw: unknown): string[] {
  const out: string[] = [];
  try {
    const entry = fields(raw);
    const message = entry.message ? fields(entry.message) : null;
    if (entry.type === 'message' && message &&
        !(message.role === 'custom' && message.display === false)) {
      const m = message;
      const cap = m.role === 'toolResult' ? SEARCH_TEXT_TOOL_RESULT_CAP : SEARCH_TEXT_PROSE_CAP;
      const text = searchMessageText(m.role, m.content);
      if (text) out.push(unpinSlice(text, cap));
      // Tool calls hold the best recall keys (paths, commands), which never
      // reach a text block.
      if (Array.isArray(m.content)) {
        for (const rawBlock of m.content) {
          const block = rawBlock ? fields(rawBlock) : null;
          if (block && block.type === 'toolCall') {
            const part = toolCallSearchText(block);
            if (part) out.push(part);
          }
        }
      }
    }
    if (entry.type === 'custom_message' && entry.content &&
        (entry.customType === 'session-message' ||
         (entry.customType !== 'interrupted-thinking' && entry.display !== false))) {
      const part = unpinSlice(extractTextContent(entry.content), SEARCH_TEXT_PROSE_CAP);
      if (part) out.push(part);
    }
    if (entry.type === 'branch_summary' && typeof entry.summary === 'string' && entry.summary) {
      out.push(unpinSlice(entry.summary, SEARCH_TEXT_PROSE_CAP));
    }
  } catch (e) {}
  return out;
}

/** Streaming search-text accumulator shared by sync, delta, and chunked full indexing. */
export function createSearchIndexBuilder(trackTree = true, profileId?: string) {
  let isTree = trackTree, inOrder = trackTree, hasTreeEntry = false, tipLeafId: unknown = null, lastOwnLeafId: unknown = null;
  const byId = new Map<unknown, { p: unknown; t: string | string[] | null }>();
  const rows: { id: unknown; t: string | string[] }[] = [];
  return {
    add(raw: unknown): void {
      const parts = searchTextPartsForEntry(raw);
      const t = parts.length === 0 ? null : parts.length === 1 ? parts[0]! : parts;
      let id: unknown = null;
      if (trackTree) {
        const entry = fields(raw);
        id = entry.id || null;
        if (entry.type !== 'session' && entry.id) {
          if (entry.parentId === undefined) isTree = false;
          else if (isTree) {
            if (byId.has(entry.id) || (entry.parentId !== null && !byId.has(entry.parentId))) inOrder = false;
            byId.set(entry.id, { p: entry.parentId, t });
            hasTreeEntry = true;
            const next = entryActiveLeaf(entry, profileId);
            tipLeafId = next;
            if (next === entry.id) lastOwnLeafId = entry.id;
          }
        } else if (t) inOrder = false;
      }
      if (t) rows.push({ id, t });
    },
    finish(): SessionSearchProjection {
      const kept: string[] = []; let total = 0;
      const take = (t: string | string[] | null): boolean => {
        if (!t) return true;
        const list = typeof t === 'string' ? [t] : t;
        for (let j = list.length - 1; j >= 0; j--) {
          if (kept.length && total + list[j]!.length + 1 > SEARCH_TEXT_SESSION_CAP) return false;
          kept.push(list[j]!); total += list[j]!.length + 1;
        }
        return true;
      };
      const tree = !!(isTree && hasTreeEntry);
      const leafId = tree ? resolveTipLeaf(tipLeafId, lastOwnLeafId, id => byId.has(id)) : null;
      if (tree && inOrder) {
        for (let cur: unknown = leafId; cur != null;) { const n = byId.get(cur); if (!n || !take(n.t)) break; cur = n.p; }
      } else {
        const active = tree ? new Set<unknown>() : null;
        if (active) for (let cur: unknown = leafId; cur != null && !active.has(cur); cur = byId.get(cur)?.p) active.add(cur);
        for (let i = rows.length - 1; i >= 0; i--) {
          if ((!active || !rows[i]!.id || active.has(rows[i]!.id)) && !take(rows[i]!.t)) break;
        }
      }
      return { text: kept.reverse().join(' ').toLowerCase(), tree, leafId };
    },
  };
}

export function buildSearchTextFromContent(content: string, profileId?: string): string {
  return buildSearchIndexFromEntries(parseSessionEntries(content), profileId).text;
}

export function buildSearchIndexFromEntries(entries: SessionEntries, profileId?: string): SessionSearchProjection {
  const builder = createSearchIndexBuilder(true, profileId);
  for (const raw of entries) builder.add(raw);
  return builder.finish();
}

export function extendSearchIndexFromEntries(entries: SessionEntries, tree: boolean, leafId: string | null, profileId?: string): SessionSearchProjection | null {
  let nextLeafId: unknown = leafId;
  const activeEntries: unknown[] = [];
  if (tree) {
    for (const raw of entries) {
      const entry = fields(raw);
      if (entry.type === 'session' || !entry.id) { activeEntries.push(raw); continue; }
      if (entry.parentId === undefined) return null;
      const next = entryActiveLeaf(entry, profileId);
      if (next !== entry.id) {
        if (next !== nextLeafId) return null;
        continue;
      }
      if (entry.parentId !== nextLeafId) return null;
      nextLeafId = entry.id;
      activeEntries.push(raw);
    }
  } else if (entries.some(raw => {
    const entry = fields(raw);
    return entry.type !== 'session' && entry.id && entry.parentId !== undefined;
  })) {
    // A linear index has no tree anchor: rebuild once on transition to tree format.
    return null;
  }
  const builder = createSearchIndexBuilder(false);
  for (const raw of tree ? activeEntries : entries) builder.add(raw);
  return { text: builder.finish().text, tree, leafId: nextLeafId };
}

const statsCache = new Map<string, Cached<SessionStats>>();

const emptyCosts = (): UsageCosts => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 });

// Plan providers report zero costs meaning unpriced, not free. Explicit zeros
// from other providers stay authoritative.
function reportedCost(harnessId: string | undefined, provider: unknown, usage: unknown): Partial<UsageCosts> | undefined {
  const cost = fields(usage ?? EMPTY_FIELDS).cost;
  const rawCost = cost ? fields(cost) : null;
  if (isPlanProvider(harnessId, provider) &&
      rawCost && COST_KEYS.every(key => rawCost[key] === 0)) return undefined;
  if (!cost || typeof cost !== 'object') return undefined;
  const sanitized: Partial<UsageCosts> = {};
  for (const key of COST_KEYS) {
    const value = rawCost?.[key];
    if (typeof value === 'number' && Number.isFinite(value)) sanitized[key] = value;
  }
  return Object.keys(sanitized).length ? sanitized : undefined;
}

function usageCost(candidate: SessionFileProfile | undefined, provider: unknown, model: unknown, usage: unknown, estimateCost: UsageCostEstimator, preferReported = false): Partial<UsageCosts> | undefined {
  const estimated = estimateCost(provider, model, usage);
  // Under a fast tier OMP scales its persisted cost by an account-specific
  // multiplier (never in `models --json`), so reported cost outranks the estimate.
  if (preferReported) return reportedCost(candidate?.harnessId, provider, usage) ?? estimated;
  return estimated || reportedCost(candidate?.harnessId, provider, usage);
}

/** Prices the raw selected/response identity without rewriting it. */
function messageUsageCost(candidate: SessionFileProfile | undefined, message: Record<string, unknown>, fallback: { provider?: unknown; model?: unknown }, estimateCost: UsageCostEstimator, tiers: ServiceTierContinuity = null): Partial<UsageCosts> | undefined {
  const provider = message.provider || fallback.provider;
  return usageCost(candidate, provider,
    message.responseModel || message.model || fallback.model, message.usage, estimateCost,
    providerUnderFastTier(provider, tiers));
}

function isEmptyFailedUsage(message: Record<string, unknown>): boolean {
  if (message?.stopReason !== 'error') return false;
  const usage = message.usage;
  const raw = usage ? fields(usage) : null;
  const cost = raw?.cost ? fields(raw.cost) : null;
  return !raw || (
    !['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning', 'totalTokens'].some(key => Number(raw[key]) > 0) &&
    (!cost || COST_KEYS.every(key => !cost[key]))
  );
}

/**
 * A missing price increments a parallel count (partial-estimate marker) rather
 * than destroying the subtotal. Explicit zero stays authoritative.
 */
function addReportedCosts(bucket: UsageBucket, cost: Partial<UsageCosts> | undefined): void {
  bucket.costs ||= emptyCosts();
  bucket.costUnavailable ||= emptyCosts();
  for (const key of COST_KEYS) {
    const value = cost?.[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      const previous = bucket.costs[key];
      bucket.costs[key] = (typeof previous === 'number' && Number.isFinite(previous) ? previous : 0) + value;
    } else {
      bucket.costUnavailable[key] = Number(bucket.costUnavailable[key]) + 1;
    }
  }
}

/**
 * Standard-rate cost of a turn for plan slots: the rate-card estimate, else the reported cost of a normal-tier turn.
 * Null when unknown, including a Fast/Ultrafast turn priced only by its reported cost (OMP has already applied its
 * tier multiplier there), and a zero reported total from a subscription provider (a plan turn, not a free one).
 */
function planStandardCost(candidate: SessionFileProfile | undefined, provider: unknown, model: unknown, usage: unknown,
  estimateCost: UsageCostEstimator, tier: PlanServiceTier): number | null {
  const estimated = estimateCost(provider, model, usage);
  if (estimated) return estimated.total;
  if (tier !== 'normal') return null;
  const total = reportedCost(candidate?.harnessId, provider, usage)?.total;
  if (typeof total !== 'number' || !Number.isFinite(total)) return null;
  if (total === 0 && (canonicalPlanProvider(provider) || isPlanProvider(candidate?.harnessId, provider))) return null;
  return total;
}

/** A null `costTotal` (unknown standard price) is counted in `unpricedCalls`, which keeps that slot out of the fit. */
function recordPlanSlot(
  slots: Record<string, UsageSlotBucket>,
  tsMs: number,
  costTotal: number | null,
  isRollover: boolean,
  tier: PlanServiceTier = 'normal',
): void {
  if (!Number.isFinite(tsMs)) return;
  const key = utcSlotKey(tsMs);
  const slot = slots[key] ||= { cost: 0, calls: 0 };
  slot.calls += 1;
  if (costTotal == null) slot.unpricedCalls = (slot.unpricedCalls || 0) + 1;
  else if (Number.isFinite(costTotal) && costTotal > 0) {
    slot.cost += costTotal;
    if (tier === 'fast') slot.fastCost = (slot.fastCost || 0) + costTotal;
    else if (tier === 'ultrafast') slot.ultrafastCost = (slot.ultrafastCost || 0) + costTotal;
  }
  if (isRollover) {
    slot.rolloverCalls = (slot.rolloverCalls || 0) + 1;
    if (costTotal != null && Number.isFinite(costTotal) && costTotal > 0) slot.rolloverCost = (slot.rolloverCost || 0) + costTotal;
  }
}

function prunePlanSlots(slots: Record<string, UsageSlotBucket>): void {
  let newest = -Infinity;
  for (const key of Object.keys(slots)) {
    const ms = parseUtcSlotMs(key);
    if (Number.isFinite(ms) && ms > newest) newest = ms;
  }
  if (!Number.isFinite(newest)) return;
  const cutoff = newest - SLOT_RETENTION_MS;
  for (const key of Object.keys(slots)) {
    const ms = parseUtcSlotMs(key);
    if (!Number.isFinite(ms) || ms < cutoff) delete slots[key];
  }
}

function rolloverDraftFromEntry(e: Record<string, unknown>): { provider: string | null; model: string | null; usage: Record<string, unknown> } | null {
  if (e.type !== 'custom' || e.customType !== ROLLOVER_DRAFT_ENTRY_TYPE || !isRecord(e.data) || !isRecord(e.data.usage)) return null;
  const provider = typeof e.data.provider === 'string' && e.data.provider ? e.data.provider : null;
  const model = typeof e.data.model === 'string' && e.data.model ? e.data.model : null;
  return { provider, model, usage: e.data.usage };
}

export interface SessionStatsAccumulator {
  addEntry(raw: unknown): void;
  addCounts(counts: { userMessages?: number; toolResults?: number; compactions?: number }): void;
  finish(): SessionStats;
}

/** Shared stats accumulator used by both sync getSessionStats and indexed readSessionStatsAsync. */
export function createSessionStatsAccumulator(candidate: SessionFileProfile = {}): SessionStatsAccumulator {
  const estimateCost = createUsageCostEstimator(candidate.harnessId);
  const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const costBucket = { costs: emptyCosts(), costUnavailable: emptyCosts() };
  let reasoningTokens = 0, hardCacheMisses = 0;
  let userMessages = 0, assistantMessages = 0, toolCalls = 0, toolResults = 0, compactions = 0;
  // Sums only measurable messages so speed is not diluted.
  let genMs = 0, genOutput = 0, streamMs = 0, streamOutput = 0, fastCalls = 0;
  const responseDurations: number[] = [];
  const ttftDurations: number[] = [];
  const providers = new Set<string>();
  const apis = new Set<string>();
  const model: ModelContinuity = { provider: null, model: null };
  const tiers: { value: ServiceTierContinuity } = { value: null };
  type PlanSpendRow = { -readonly [K in keyof SessionPlanModelSpend]: K extends 'slots' ? Record<string, UsageSlotBucket> : SessionPlanModelSpend[K] };
  const planSpends = new Map<string, PlanSpendRow>();
  const addPlanSpend = (provider: unknown, modelId: unknown, costTotal: number | null, tsMs: number, isRollover: boolean, tier: PlanServiceTier = 'normal') => {
    const canon = canonicalPlanProvider(provider);
    if (!canon) return;
    const mid = typeof modelId === 'string' && modelId ? modelId : 'unknown';
    const key = `${canon}/${mid}`;
    let row = planSpends.get(key);
    if (!row) { row = { provider: canon, model: mid, totalCostUsd: 0, handoverCostUsd: 0, fastCostUsd: 0, ultrafastCostUsd: 0, slots: {} }; planSpends.set(key, row); }
    const amount = typeof costTotal === 'number' && Number.isFinite(costTotal) && costTotal > 0 ? costTotal : 0;
    row.totalCostUsd += amount;
    if (isRollover) row.handoverCostUsd += amount;
    if (tier === 'fast') row.fastCostUsd += amount;
    else if (tier === 'ultrafast') row.ultrafastCostUsd += amount;
    recordPlanSlot(row.slots, tsMs, costTotal == null ? null : amount, isRollover, tier);
  };
  return {
    addCounts(counts) {
      if (counts.userMessages) userMessages += counts.userMessages;
      if (counts.toolResults) toolResults += counts.toolResults;
      if (counts.compactions) compactions += counts.compactions;
    },
    addEntry(raw) {
      const entry = fields(raw);
      if (entry.type === 'model_change') advanceModelChange(entry, model, candidate.profileId, 'display');
      advanceServiceTierChange(entry, tiers);
      const draft = rolloverDraftFromEntry(entry);
      if (draft) {
        const p = draft.provider || (typeof model.provider === 'string' ? model.provider : null);
        const mid = draft.model || (typeof model.model === 'string' ? model.model : 'unknown');
        const u = draft.usage;
        tokens.input += tokenAmount(u.input);
        tokens.output += tokenAmount(u.output);
        tokens.cacheRead += tokenAmount(u.cacheRead);
        tokens.cacheWrite += tokenAmount(u.cacheWrite);
        reasoningTokens += tokenAmount(u.reasoning);
        const c = usageCost(candidate, p, mid, u, estimateCost, false);
        addReportedCosts(costBucket, c);
        addPlanSpend(p, mid, c?.total ?? null, entryDate(entry.timestamp).getTime(), true);
        return;
      }
      if (entry.type === 'compaction') { compactions++; return; }
      if (entry.type !== 'message' || !entry.message) return;
      const m = fields(entry.message);
      if (m.role === 'user') userMessages++;
      else if (m.role === 'toolResult') toolResults++;
      else if (m.role === 'assistant') {
        const tsMs = entryDate(entry.timestamp || m.timestamp).getTime();
        assistantMessages++;
        if (Array.isArray(m.content)) toolCalls += m.content.filter(c => fields(c).type === 'toolCall').length;
        const provider = typeof m.provider === 'string' && m.provider
          ? m.provider
          : (typeof model.provider === 'string' && model.provider ? model.provider : null);
        if (provider && providers.size < 16) providers.add(provider);
        const api = assistantApiName(m, provider);
        if (api && apis.size < 16) apis.add(api);
        if (providerUnderFastTier(provider, tiers.value)) fastCalls++;
        const u = m.usage ? fields(m.usage) : null;
        if (u) {
          tokens.input += tokenAmount(u.input);
          tokens.output += tokenAmount(u.output);
          tokens.cacheRead += tokenAmount(u.cacheRead);
          tokens.cacheWrite += tokenAmount(u.cacheWrite);
          reasoningTokens += tokenAmount(u.reasoning);
          if (isHardCacheMiss(u)) hardCacheMisses++;
        }
        const c = messageUsageCost(candidate, m, model, estimateCost, tiers.value);
        addReportedCosts(costBucket, c);
        const planModel = m.responseModel || m.model || model.model;
        const tier = assistantPlanTier(m, provider, tiers.value);
        addPlanSpend(provider, planModel, planStandardCost(candidate, provider, planModel, m.usage, estimateCost, tier), tsMs, false, tier);
        const gen = assistantGenStats(entry);
        const out = tokenAmount(gen.outputTokens);
        if (gen.durationMs && gen.outputTokens) {
          genMs += gen.durationMs;
          genOutput += out;
        }
        if (gen.streamMs && out) {
          streamMs += gen.streamMs;
          streamOutput += out;
        }
        const stepMs = assistantStepDurationMs(entry);
        if (stepMs) responseDurations.push(stepMs);
        const stepTtft = assistantStepTtftMs(entry, stepMs);
        if (stepTtft !== undefined) ttftDurations.push(stepTtft);
      }
    },
    finish() {
      for (const row of planSpends.values()) prunePlanSlots(row.slots);
      const responseTiming = summarizeDurations(responseDurations);
      const ttftTiming = summarizeDurations(ttftDurations);
      const { costs, costUnavailable } = costBucket;
      return {
        tokens, reasoningTokens, hardCacheMisses, cost: costs.total, costs, costUnavailable,
        responseTiming, ttftTiming, userMessages, assistantMessages, toolCalls, toolResults, compactions,
        genMs, genOutput, streamMs, streamOutput, providers: [...providers], apis: [...apis], fastCalls,
        ...(planSpends.size ? { planModelSpends: [...planSpends.values()] } : {}),
      };
    },
  };
}

function computeSessionStats(filePath: string, stats: fs.Stats, candidate: SessionFileProfile = {}): SessionStats {
  const acc = createSessionStatsAccumulator(candidate);
  for (const raw of readSessionFileEntries(filePath, stats, candidate.profileId).entries) acc.addEntry(raw);
  return acc.finish();
}

/** Derived during the same read as metadata/text. */

function summarizeDurations(samples: number[]): { measured: number; medianMs: number | null; slowestMs: number | null } {
  samples.sort((a, b) => a - b);
  const n = samples.length;
  const mid = Math.floor(n / 2);
  return {
    measured: n,
    medianMs: n ? (n % 2 ? samples[mid] : (samples[mid - 1] + samples[mid]) / 2) : null,
    slowestMs: n ? samples[n - 1] : null,
  };
}

function assistantApiName(message: Record<string, unknown>, provider: string | null): string {
  if (typeof message.api === 'string' && message.api) return message.api;
  if (provider === 'google-antigravity') return 'acp';
  return '';
}
export function buildIndexedUsageFromContent(content: string, candidate: SessionFileProfile = {}): IndexedUsage {
  return buildIndexedUsageFromEntries(parseSessionEntries(content), candidate);
}

export function buildIndexedUsageFromEntries(entries: SessionEntries, candidate: SessionFileProfile = {},
  estimateCost: UsageCostEstimator = createUsageCostEstimator(candidate.harnessId)): IndexedUsage {
  const usage: IndexedUsage = {
    total: { tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 }, costs: emptyCosts(), costUnavailable: emptyCosts(), calls: 0, measured: 0, durationMs: 0, slowestMs: 0 },
    days: {}, models: {}, cwd: null,
    // Persisted so appended ranges accumulate without re-reading earlier entries.
    state: { provider: null, model: 'unknown' },
  };
  return accumulateIndexedUsage(usage, entries, candidate, estimateCost);
}

/** O(delta) for append-only files; requires `state` and mutates `usage`. */
export function extendIndexedUsageFromEntries(usage: IndexedUsage, entries: SessionEntries, candidate: SessionFileProfile = {},
  estimateCost: UsageCostEstimator = createUsageCostEstimator(candidate.harnessId)): IndexedUsage {
  return accumulateIndexedUsage(usage, entries, candidate, estimateCost);
}

function accumulateIndexedUsage(usage: IndexedUsage, entries: SessionEntries, candidate: SessionFileProfile, estimateCost: UsageCostEstimator): IndexedUsage {
  const profileId = candidate.profileId || 'pi-v3';
  const { total, days, models } = usage;
  const model = { provider: usage.state?.provider ?? null, model: usage.state?.model ?? 'unknown' };
  const tiers: { value: ServiceTierContinuity } = { value: usage.state?.serviceTier ?? null };
  let cwd = usage.cwd ?? null;
  const touchedSlotModels = new Set<string>();
  const add = (
    bucket: UsageBucket,
    u: Record<string, unknown> & { cost?: Partial<UsageCosts> },
    duration: number,
    genPairMs: number,
    genPairOut: number,
    stepTtft: number | undefined,
    streamPairMs: number,
    streamPairOut: number,
    fast: boolean,
  ) => {
    bucket.calls = (bucket.calls || 0) + 1;
    bucket.tokens ||= { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 };
    for (const k of TOKEN_KEYS) {
      if (Object.hasOwn(bucket.tokens, k)) bucket.tokens[k] = Number(bucket.tokens[k]) + tokenAmount(u[k]);
    }
    addReportedCosts(bucket, u?.cost);
    if (duration) { bucket.measured = (bucket.measured || 0) + 1; bucket.durationMs = (bucket.durationMs || 0) + duration; bucket.slowestMs = Math.max(bucket.slowestMs || 0, duration); }
    if (genPairMs && genPairOut) { bucket.genMs = (bucket.genMs || 0) + genPairMs; bucket.genOutput = (bucket.genOutput || 0) + genPairOut; }
    if (stepTtft !== undefined) { bucket.ttftCount = (bucket.ttftCount || 0) + 1; bucket.ttftMs = (bucket.ttftMs || 0) + stepTtft; bucket.slowestTtftMs = Math.max(bucket.slowestTtftMs || 0, stepTtft); }
    if (streamPairMs && streamPairOut) { bucket.streamMs = (bucket.streamMs || 0) + streamPairMs; bucket.streamOutput = (bucket.streamOutput || 0) + streamPairOut; }
    if (fast) bucket.fastCalls = (bucket.fastCalls || 0) + 1;
  };
  for (const raw of entries) {
    const e = fields(raw);
    if (e.type === 'session' && typeof e.cwd === 'string' && e.cwd) cwd = e.cwd;
    if (e.type === 'model_change') advanceModelChange(e, model, profileId, 'usage');
    advanceServiceTierChange(e, tiers);
    const draft = rolloverDraftFromEntry(e);
    if (draft) {
      const p = draft.provider || model.provider || 'unknown';
      const mid = draft.model || model.model || 'unknown';
      const ref = `${p}/${mid}`;
      const ts = entryDate(e.timestamp);
      const tsMs = ts.getTime();
      const day = Number.isFinite(tsMs) ? `${ts.getFullYear()}-${String(ts.getMonth() + 1).padStart(2, '0')}-${String(ts.getDate()).padStart(2, '0')}` : 'unknown';
      const cost = usageCost(candidate, p, mid, draft.usage, estimateCost, false);
      const u = { ...draft.usage, cost };
      add(total, u, 0, 0, 0, undefined, 0, 0, false);
      add(days[day] ||= {}, u, 0, 0, 0, undefined, 0, 0, false);
      const modelBucket = models[ref] ||= { provider: p, model: mid, days: {} };
      add(modelBucket, u, 0, 0, 0, undefined, 0, 0, false);
      add(modelBucket.days[day] ||= {}, u, 0, 0, 0, undefined, 0, 0, false);
      if (canonicalPlanProvider(p) && Number.isFinite(tsMs)) {
        recordPlanSlot(modelBucket.slots ||= {}, tsMs, cost?.total ?? null, true);
        touchedSlotModels.add(ref);
      }
      continue;
    }
    const message = e.type === 'message' && fields(e.message ?? EMPTY_FIELDS);
    const m = message && message.role === 'assistant' ? message : null;
    if (!m) continue;
    // A retry's rejected attempt with no tokens and no cost is not usage.
    if (isEmptyFailedUsage(m)) continue;
    const ts = entryDate(e.timestamp || m.timestamp);
    const tsMs = ts.getTime();
    const p = (typeof m.provider === 'string' && m.provider) || model.provider || 'unknown';
    // Routed models (OpenRouter `auto`) bill under the concrete response model.
    const mid = (typeof m.responseModel === 'string' && m.responseModel)
      || (typeof m.model === 'string' && m.model) || model.model || 'unknown';
    const ref = `${p}/${mid}`;
    const day = Number.isFinite(tsMs) ? `${ts.getFullYear()}-${String(ts.getMonth() + 1).padStart(2, '0')}-${String(ts.getDate()).padStart(2, '0')}` : 'unknown';
    const stepMs = assistantStepDurationMs(e);
    const duration = stepMs || 0;
    const stepTtft = assistantStepTtftMs(e, stepMs);
    const gen = assistantGenStats(e);
    const out = tokenAmount(gen.outputTokens);
    const genPairMs = gen.durationMs && out ? gen.durationMs : 0;
    const genPairOut = genPairMs ? out : 0;
    const streamPairMs = gen.streamMs && out ? gen.streamMs : 0;
    const streamPairOut = streamPairMs ? out : 0;
    const fast = providerUnderFastTier(p, tiers.value);
    const api = assistantApiName(m, p);
    const cost = usageCost(candidate, p, mid, m.usage, estimateCost, fast);
    const u = { ...fields(m.usage ?? EMPTY_FIELDS), cost };
    add(total, u, duration, genPairMs, genPairOut, stepTtft, streamPairMs, streamPairOut, fast);
    add(days[day] ||= {}, u, duration, genPairMs, genPairOut, stepTtft, streamPairMs, streamPairOut, fast);
    const modelBucket = models[ref] ||= { provider: p, model: mid, days: {} };
    if (api && (!modelBucket.apis || (!modelBucket.apis.includes(api) && modelBucket.apis.length < 8))) {
      (modelBucket.apis ||= []).push(api);
    }
    add(modelBucket, u, duration, genPairMs, genPairOut, stepTtft, streamPairMs, streamPairOut, fast);
    add(modelBucket.days[day] ||= {}, u, duration, genPairMs, genPairOut, stepTtft, streamPairMs, streamPairOut, fast);
    if (canonicalPlanProvider(p) && Number.isFinite(tsMs)) {
      const tier = assistantPlanTier(m, p, tiers.value);
      recordPlanSlot(modelBucket.slots ||= {}, tsMs, planStandardCost(candidate, p, mid, m.usage, estimateCost, tier), false, tier);
      touchedSlotModels.add(ref);
    }
  }
  for (const ref of touchedSlotModels) {
    const slots = models[ref]?.slots;
    if (slots) prunePlanSlots(slots);
  }
  usage.cwd = cwd;
  usage.state = { provider: model.provider, model: model.model, ...(tiers.value ? { serviceTier: tiers.value } : {}) };
  return usage;
}

export function getSessionStats(filePath: string | SessionFileSource): Readonly<SessionStats> {
  return statCached(statsCache, filePath, 200, computeSessionStats);
}

/** Bounded header read; null when unreadable/absent. */
export function readSessionCwd(filePath: string | SessionFileSource): unknown {
  const candidate = source(filePath);
  filePath = candidate.file;
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(8192);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const lines = buf.toString('utf8', 0, n).split('\n');
    for (const line of lines) {
      const entry = fields(JSON.parse(line));
      if (entry.type === 'session') return entry.cwd || null;
      if (candidate.profileId !== 'omp-v1') break;
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
  }
}

const tailCache = new Map<string, Cached<unknown>>();
const TAIL_BYTES = 64 * 1024;

/**
 * Bounded tail read: harnesses stamp a terminal entry on dispose. Null ("not
 * finished") when no complete line. Never grep the whole file for a marker: a
 * transcript may discuss it, and a revived session appends past its exit entry.
 */
export function readSessionTailEntry(input: string | SessionFileSource): unknown {
  return statCached(tailCache, input, 500, (filePath, stats) => {
    if (!stats.size) return null;
    let fd;
    try {
      fd = fs.openSync(filePath, 'r');
      const length = Math.min(TAIL_BYTES, stats.size);
      const buf = Buffer.alloc(length);
      const n = fs.readSync(fd, buf, 0, length, stats.size - length);
      const lines = buf.toString('utf8', 0, n).split('\n');
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
      const last = lines[lines.length - 1];
      return last && last.startsWith('{') ? JSON.parse(last) : null;
    } catch {
      return null;
    } finally {
      if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
    }
  });
}

const cacheResetHooks: (() => void)[] = [];
export function onResetCaches(hook: () => void): void { cacheResetHooks.push(hook); }

/** Test hook: fixtures rewritten in place are re-read. */
export function resetCaches(): void {
  infoCache.clear();
  messagesCache.clear();
  statsCache.clear();
  tailCache.clear();
  parsedFile = undefined;
  for (const hook of cacheResetHooks) hook();
}

