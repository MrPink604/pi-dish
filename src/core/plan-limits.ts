/**
 * Weekly (7d) subscription plan-limit calibration and attribution across Anthropic,
 * OpenAI Codex, and Google Antigravity. Learns `% / notional-$` from observed meter
 * changes and conserves `Σ attributed + other + external == usedFraction`.
 */
import fs = require('node:fs');
import path = require('node:path');
import { dishDir, replaceFile, replaceFileDurably } from './dish-store';
import { finite, record as isRecord } from './helper-values';

export type PlanProvider = 'anthropic' | 'openai-codex' | 'google-antigravity';
/** Speed tier a turn was served at: OMP's `serviceTier` priority (Fast) or ultrafast; anything else is normal. */
export type PlanServiceTier = 'normal' | 'fast' | 'ultrafast';
/**
 * `cost` is standard-rate notional $; `fastCost`/`ultrafastCost` are the parts of it served at those tiers.
 * `unpricedCalls` counts turns with no known standard price (not counted as free).
 */
export interface UsageSlotBucket {
  cost: number; calls: number; rolloverCost?: number; rolloverCalls?: number; fastCost?: number; ultrafastCost?: number;
  unpricedCalls?: number;
}
export interface PlanLimitSample {
  t: number; account: string; provider: PlanProvider; limitId: string; label: string;
  u: number; r: number | null; src: 'diag' | 'cli' | 'peer'; plan?: string | null; online?: boolean;
}
export interface HostModelSlotSpend { provider: PlanProvider; model: string; slots: Readonly<Record<string, UsageSlotBucket>> }
export interface HostSessionSlotSpend {
  id: string; name: string; harnessId: string; isBot: boolean; isPrivateAggregate?: boolean;
  models: readonly HostModelSlotSpend[];
}
export interface HostPlanLimitSlice {
  hostId: string; hostLabel: string; generatedAt: number; working: boolean; indexing: boolean;
  sessions: readonly HostSessionSlotSpend[];
}
export interface UnattributedHost { hostId: string; label: string; reason: 'sleeping' | 'offline' | 'unsupported' }
export interface PlanLimitCalibration {
  status: 'calibrated' | 'learning'; fractionPerUsd: number | null; usdPerPercent: number | null;
  intervals: number; needIntervals: number; totalDelta: number; needDelta: number; scaled: boolean; scale: number;
  /** Set when a learning reset applies: the fit ignores meter ticks before this time. */
  resetAt?: number;
}
/** A learning reset for one account group (`account` + `provider`), or one of its limits when `limitId` is set. */
export interface PlanLimitReset { account: string; provider: PlanProvider; limitId: string | null; at: number }
export interface PlanLimitRow {
  id: string; name: string; hostId: string; hostLabel: string; harnessId: string;
  isBot: boolean; isPrivateAggregate?: boolean; spendUsd: number; shareOfObserved: number;
  estFraction: number | null; handoverSpendUsd: number; handoverFraction: number | null; calls: number;
  /** Standard-rate $ of Fast/Ultrafast turns (part of `spendUsd`); absent when none. */
  fastSpendUsd?: number;
}
export interface PlanLimitOtherRow {
  count: number; spendUsd: number; shareOfObserved: number; estFraction: number | null; fastSpendUsd?: number;
}
export interface PlanLimitWindowAttribution {
  account: string; provider: PlanProvider; limitId: string; label: string; planType: string | null;
  sliding: boolean; usedFraction: number; resetsAt: number | null; sampledAt: number; windowStart: number;
  /** Projected exhaustion, capped at resetsAt when the allowance should last. */
  depletesAt?: number;
  calibration: PlanLimitCalibration; observedSpendUsd: number; attributedFraction: number | null;
  externalFraction: number | null; rows: PlanLimitRow[]; otherRow: PlanLimitOtherRow | null;
  /** Standard-rate $ of Fast/Ultrafast turns in the window (part of `observedSpendUsd`). */
  fastSpendUsd: number;
  /** Standard-rate $ per 1% for this window's Fast/Ultrafast turns; null without such spend or a calibration. */
  fastUsdPerPercent: number | null;
}
export interface PlanLimitRate {
  account: string; provider: PlanProvider; limitId: string; label: string;
  fractionPerUsd: number | null; usdPerPercent: number | null; intervals: number;
  totalDelta: number; resetsAt: number | null; usedFraction: number | null;
  windowStart?: number | null; calibrated: boolean;
}
export interface PlanLimitsReport {
  generatedAt: number; indexing: boolean; windows: PlanLimitWindowAttribution[];
  rates: PlanLimitRate[]; unattributedHosts: UnattributedHost[];
}
export interface SessionPlanLimitEntry {
  provider: PlanProvider; limitId: string; label: string; calibrated: boolean;
  estimatedFraction: number | null; currentWeekFraction: number | null;
  handoverFraction: number | null; avgTurnFraction: number | null; usdPerPercent: number | null;
}

/**
 * Plan-allowance multipliers relative to Standard on the same model: Codex "Included usage" speed multipliers
 * (learn.chatgpt.com/codex/pricing#speed-multipliers, read 2026-12-11). OMP's catalog `serviceTierCost` carries the
 * same values except gpt-6.3-astra (OMP 2.5x, docs 2x). A fast turn on a model missing here has an unknown multiplier.
 */
const SPEED_MULTIPLIERS: readonly { provider: PlanProvider; model: RegExp; fast: number; ultrafast: number | null }[] = [
  { provider: 'openai-codex', model: /^gpt-6\.3-astra\b/, fast: 2, ultrafast: null },
  { provider: 'openai-codex', model: /^gpt-6\.2-(?:astra|sol)\b/, fast: 2, ultrafast: 6 },
  { provider: 'openai-codex', model: /^gpt-6\.1-sol\b/, fast: 2.5, ultrafast: 8 },
  { provider: 'openai-codex', model: /^gpt-6\.1-terra\b/, fast: 2.5, ultrafast: null },
  { provider: 'openai-codex', model: /^gpt-6-astra\b/, fast: 2.5, ultrafast: 8 },
  { provider: 'openai-codex', model: /^gpt-6-(?:sol|luna)\b/, fast: 2.5, ultrafast: null },
];

/** OMP's served (or requested) service tier string as a plan tier; null when absent. */
export function planTierOf(value: unknown): PlanServiceTier | null {
  if (value === 'priority') return 'fast';
  if (value === 'ultrafast') return 'ultrafast';
  return typeof value === 'string' && value ? 'normal' : null;
}

/** Allowance used per standard-rate $ at `tier`, relative to normal; null when unknown. */
export function planTierMultiplier(provider: unknown, model: unknown, tier: PlanServiceTier): number | null {
  if (tier === 'normal') return 1;
  const canon = canonicalPlanProvider(provider);
  const id = typeof model === 'string' ? model.toLowerCase() : '';
  return SPEED_MULTIPLIERS.find(r => r.provider === canon && r.model.test(id))?.[tier] ?? null;
}

/**
 * Quota-equivalent $ for one model's slot sums: standard $ with Fast/Ultrafast turns scaled by their multiplier.
 * `known` is false when a turn had no standard price or such a turn's multiplier is missing (counted at 1x).
 */
export function quotaSpend(
  provider: unknown, model: unknown, s: { cost: number; fastCost: number; ultrafastCost: number; unpricedCalls?: number },
): { usd: number; known: boolean } {
  const fast = s.fastCost > 0 ? planTierMultiplier(provider, model, 'fast') : 1;
  const ultra = s.ultrafastCost > 0 ? planTierMultiplier(provider, model, 'ultrafast') : 1;
  return {
    usd: s.cost + s.fastCost * ((fast ?? 1) - 1) + s.ultrafastCost * ((ultra ?? 1) - 1),
    known: fast != null && ultra != null && !(s.unpricedCalls && s.unpricedCalls > 0),
  };
}

export const DEFAULT_ACCOUNT = 'default';
export const WEEK_MS = 7 * 86_400_000;
export const SLOT_MS = 15 * 60_000;
export const SLOT_RETENTION_MS = 9 * 86_400_000;
export const DEFAULT_POLL_INTERVAL_MS = 15 * 60_000;
export const FRESH_SAMPLE_SKIP_MS = 14 * 60_000;

export const SAMPLE_MAX_AGE_MS = 35 * 86_400_000;
const HALF_LIFE_MS = 14 * 86_400_000;
const MIN_INTERVALS = 5;
const MIN_DELTA_TUMBLING = 0.03;
const MIN_TOTAL_TUMBLING = 0.15;
const MIN_DELTA_SLIDING = 0.002;
const MIN_TOTAL_SLIDING = 0.02;
// Must be at least 2x the 15m poll interval (+ jitter) so consecutive polls keep an anchor.
const MAX_SLIDING_SPAN_MS = 2 * DEFAULT_POLL_INTERVAL_MS + 5 * 60_000;
const RESET_SHIFT_MS = 2 * 60_000;
const RESET_CREDIT_DROP = 0.05;
const DEDUP_MS = 60_000;
export const MAX_SAMPLES = 4000;
const MAX_ROWS = 15;
const COMPACT_DEAD_BYTES = 256 * 1024;
const FLUSH_MS = 500;
const FIVE_HOURS_MS = 5 * 3_600_000;
const FIVE_HOURS_RE = /(?:^|[:_\s-])(5h|five_hour|5\s*hours?)(?:$|[:_\s-])/i;
const NON_WEEKLY_RE = /(?:^|[:_\s-])(1d|daily|1mo|monthly)(?:$|[:_\s-])/i;
const WEEKLY_RE = /(?:^|[:_\s-])(7d|seven_day|weekly|1w|7\s*days?)(?:$|[:_\s-])/i;

/** Only the hub (a host with configured remotes, or explicitly opted in) calibrates rates. */
export function isPlanLimitsHub(remoteCount: number, settings?: Record<string, unknown>): boolean {
  if (settings?.planLimitsCalibrate === true) return true;
  if (settings?.planLimitsCalibrate === false) return false;
  return remoteCount > 0;
}

export function canonicalPlanProvider(value: unknown): PlanProvider | null {
  if (typeof value !== 'string') return null;
  const p = value.trim().toLowerCase();
  if (p === 'anthropic' || p === 'claude-code') return 'anthropic';
  if (p === 'openai-codex' || p === 'google-antigravity') return p;
  return null;
}

/** True only for weekly (7d) windows; rejects 5h, daily and monthly buckets. */
export function isWeeklyLimit(limit: { id?: string | null; label?: string | null; windowId?: string | null; windowLabel?: string | null; durationMs?: number | null }): boolean {
  const fields = [limit.id, limit.windowId, limit.windowLabel, limit.label].filter((v): v is string => typeof v === 'string' && v.length > 0);
  if (fields.some(f => FIVE_HOURS_RE.test(f) || NON_WEEKLY_RE.test(f))) return false;
  if (finite(limit.durationMs)) return limit.durationMs >= 5 * 86_400_000 && limit.durationMs <= 10 * 86_400_000;
  return fields.some(f => WEEKLY_RE.test(f) || f.toLowerCase().startsWith('seven_day') || f.toLowerCase().includes(':7d'));
}

export function modelMatchesWeeklyLimit(provider: unknown, model: unknown, limitId: string, siblings: readonly string[] = []): boolean {
  const canon = canonicalPlanProvider(provider);
  const id = limitId.toLowerCase();
  const m = typeof model === 'string' ? model.toLowerCase() : '';
  if (!canon) return false;
  if (canon === 'anthropic') {
    if (!id.startsWith('anthropic:')) return false;
    if (id === 'anthropic:7d') return true;
    if (!id.startsWith('anthropic:7d:')) return true;
    const raw = id.slice('anthropic:7d:'.length);
    const q = raw === 'oi' || raw === 'overage_included' ? 'fable' : raw;
    return q.length > 0 && m.includes(q);
  }
  if (canon === 'openai-codex') {
    if (!id.startsWith('openai-codex')) return false;
    if (id.includes('spark')) return m.includes('spark');
    return siblings.some(s => s.toLowerCase().includes('spark')) ? !m.includes('spark') : true;
  }
  if (!id.includes('gemini') && !id.startsWith('google-antigravity')) return false;
  if (id.includes('argon')) return m.includes('argon');
  return siblings.some(s => s.toLowerCase().includes('argon')) ? !m.includes('argon') : true;
}

/** UTC 15-minute slot key `YYYY-MM-DDTHH:MM` (MM in 00/15/30/45). */
export function utcSlotKey(ms: number): string {
  return new Date(Math.floor(ms / SLOT_MS) * SLOT_MS).toISOString().slice(0, 16);
}

export function parseUtcSlotMs(key: string): number {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(key) ? Date.parse(`${key}:00.000Z`) : NaN;
}

/** Validate and sanitize an untrusted peer slice on ingress; drops malformed entries and spend older than 9 days. */
export function sanitizeHostPlanLimitSlice(
  raw: unknown,
  fallback: { hostId: string; hostLabel: string; now?: number },
): HostPlanLimitSlice | null {
  if (!isRecord(raw) || !Array.isArray(raw.sessions)) return null;
  const now = finite(fallback.now) ? fallback.now : Date.now();
  const cutoff = now - SLOT_RETENTION_MS;
  const sessions: HostSessionSlotSpend[] = [];
  for (const rawSess of raw.sessions) {
    if (!isRecord(rawSess) || typeof rawSess.id !== 'string' || !rawSess.id || !Array.isArray(rawSess.models)) continue;
    const models: HostModelSlotSpend[] = [];
    for (const rawModel of rawSess.models) {
      if (!isRecord(rawModel)) continue;
      const provider = canonicalPlanProvider(rawModel.provider);
      if (!provider || typeof rawModel.model !== 'string' || !isRecord(rawModel.slots)) continue;
      const slots: Record<string, UsageSlotBucket> = {};
      let hasSlot = false;
      for (const [slotKey, rawBucket] of Object.entries(rawModel.slots)) {
        const ms = parseUtcSlotMs(slotKey);
        if (!Number.isFinite(ms) || ms < cutoff || !isRecord(rawBucket)) continue;
        if (!finite(rawBucket.cost) || rawBucket.cost < 0 || !finite(rawBucket.calls) || rawBucket.calls < 0) continue;
        if (rawBucket.rolloverCost !== undefined && (!finite(rawBucket.rolloverCost) || rawBucket.rolloverCost < 0)) continue;
        if (rawBucket.rolloverCalls !== undefined && (!finite(rawBucket.rolloverCalls) || rawBucket.rolloverCalls < 0)) continue;
        const fastCost = finite(rawBucket.fastCost) && rawBucket.fastCost > 0 ? rawBucket.fastCost : 0;
        const ultrafastCost = finite(rawBucket.ultrafastCost) && rawBucket.ultrafastCost > 0 ? rawBucket.ultrafastCost : 0;
        if (fastCost + ultrafastCost > rawBucket.cost * (1 + 1e-9)) continue;
        const unpricedCalls = finite(rawBucket.unpricedCalls) && rawBucket.unpricedCalls > 0 ? rawBucket.unpricedCalls : 0;
        slots[slotKey] = {
          cost: rawBucket.cost,
          calls: rawBucket.calls,
          ...(finite(rawBucket.rolloverCost) && rawBucket.rolloverCost > 0 ? { rolloverCost: rawBucket.rolloverCost } : {}),
          ...(finite(rawBucket.rolloverCalls) && rawBucket.rolloverCalls > 0 ? { rolloverCalls: rawBucket.rolloverCalls } : {}),
          ...(fastCost ? { fastCost } : {}),
          ...(ultrafastCost ? { ultrafastCost } : {}),
          ...(unpricedCalls ? { unpricedCalls } : {}),
        };
        hasSlot = true;
      }
      if (hasSlot) models.push({ provider, model: rawModel.model, slots });
    }
    if (models.length) {
      sessions.push({
        id: rawSess.id,
        name: typeof rawSess.name === 'string' && rawSess.name ? rawSess.name : rawSess.id,
        harnessId: typeof rawSess.harnessId === 'string' ? rawSess.harnessId : '',
        isBot: rawSess.isBot === true,
        ...(rawSess.isPrivateAggregate === true ? { isPrivateAggregate: true } : {}),
        models,
      });
    }
  }
  return {
    hostId: typeof raw.hostId === 'string' && raw.hostId ? raw.hostId : fallback.hostId,
    hostLabel: typeof raw.hostLabel === 'string' && raw.hostLabel ? raw.hostLabel : fallback.hostLabel,
    generatedAt: finite(raw.generatedAt) ? raw.generatedAt : now,
    working: raw.working === true,
    indexing: raw.indexing === true,
    sessions,
  };
}

export function sumSlotsInRange(slots: Readonly<Record<string, unknown>>, fromMs: number, toMs: number): {
  cost: number; calls: number; rolloverCost: number; fastCost: number; ultrafastCost: number; unpricedCalls: number;
} {
  let cost = 0, calls = 0, rolloverCost = 0, fastCost = 0, ultrafastCost = 0, unpricedCalls = 0;
  if (!(toMs > fromMs) || !isRecord(slots)) return { cost, calls, rolloverCost, fastCost, ultrafastCost, unpricedCalls };
  for (const [key, b] of Object.entries(slots)) {
    if (!isRecord(b)) continue;
    const start = parseUtcSlotMs(key);
    if (!Number.isFinite(start)) continue;
    const overlap = Math.min(toMs, start + SLOT_MS) - Math.max(fromMs, start);
    if (overlap <= 0) continue;
    const w = overlap / SLOT_MS;
    if (finite(b.cost) && b.cost > 0) cost += b.cost * w;
    if (finite(b.calls) && b.calls > 0) calls += b.calls * w;
    if (finite(b.rolloverCost) && b.rolloverCost > 0) rolloverCost += b.rolloverCost * w;
    if (finite(b.fastCost) && b.fastCost > 0) fastCost += b.fastCost * w;
    if (finite(b.ultrafastCost) && b.ultrafastCost > 0) ultrafastCost += b.ultrafastCost * w;
    if (finite(b.unpricedCalls) && b.unpricedCalls > 0) unpricedCalls += b.unpricedCalls * w;
  }
  return { cost, calls, rolloverCost, fastCost, ultrafastCost, unpricedCalls };
}

function normalizeResetMs(raw: unknown): number | null {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.round(n < 1e12 ? n * 1000 : n) : null;
}

function mapClaudeWindowKey(windowKey: string): { limitId: string; label: string } | null {
  const k = windowKey.toLowerCase();
  if (!k.startsWith('seven_day')) return null;
  if (k === 'seven_day') return { limitId: 'anthropic:7d', label: 'Claude 7 Day' };
  const suffix = k.slice('seven_day_'.length);
  if (!suffix) return null;
  if (suffix === 'fable' || suffix === 'oi' || suffix === 'overage_included') return { limitId: 'anthropic:7d:fable', label: 'Claude 7 Day (Fable)' };
  return { limitId: `anthropic:7d:${suffix}`, label: `Claude 7 Day (${suffix[0].toUpperCase()}${suffix.slice(1)})` };
}

function samplesFromRateLimit(detail: Record<string, unknown>, ts: number): PlanLimitSample[] {
  const out: PlanLimitSample[] = [];
  const windows = isRecord(detail.unifiedWindows) ? detail.unifiedWindows : null;
  if (windows) {
    for (const [key, raw] of Object.entries(windows)) {
      const mapped = mapClaudeWindowKey(key);
      if (!mapped || !isRecord(raw)) continue;
      const u = Number(raw.utilization);
      if (Number.isFinite(u) && u >= 0 && u <= 2) {
        out.push({ t: ts, account: DEFAULT_ACCOUNT, provider: 'anthropic', limitId: mapped.limitId, label: mapped.label, u, r: normalizeResetMs(raw.resetsAt ?? detail.resetsAt), src: 'diag' });
      }
    }
    return out;
  }
  const mapped = typeof detail.rateLimitType === 'string' ? mapClaudeWindowKey(detail.rateLimitType) : null;
  const u = Number(detail.utilization);
  if (mapped && Number.isFinite(u) && u >= 0 && u <= 2) {
    out.push({ t: ts, account: DEFAULT_ACCOUNT, provider: 'anthropic', limitId: mapped.limitId, label: mapped.label, u, r: normalizeResetMs(detail.resetsAt), src: 'diag' });
  }
  return out;
}

/** Passively harvest weekly claude-code.rate-limit diagnostics during indexing. */
export function extractRateLimitSamples(entries: readonly unknown[]): PlanLimitSample[] {
  const out: PlanLimitSample[] = [];
  for (const raw of entries) {
    if (!isRecord(raw)) continue;
    const entryTs = typeof raw.timestamp === 'number' ? raw.timestamp : typeof raw.timestamp === 'string' ? Date.parse(raw.timestamp) : NaN;
    if (raw.type === 'message' && isRecord(raw.message) && raw.message.role === 'assistant') {
      for (const d of Array.isArray(raw.message.diagnostics) ? raw.message.diagnostics : []) {
        if (!isRecord(d) || d.type !== 'claude-code.rate-limit' || !isRecord(d.details)) continue;
        const ts = finite(d.timestamp) ? d.timestamp : (finite(entryTs) ? entryTs : Number(raw.message.timestamp));
        if (finite(ts) && ts > 0) out.push(...samplesFromRateLimit(d.details, ts));
      }
    } else if (raw.type === 'custom' && raw.customType === 'pi-dish-rollover-draft' && isRecord(raw.data) && isRecord(raw.data.rateLimit) && finite(entryTs) && entryTs > 0) {
      out.push(...samplesFromRateLimit(raw.data.rateLimit, entryTs));
    }
  }
  return out;
}

function weeklyLimitId(provider: PlanProvider, id: string | null): string {
  return id || (provider === 'google-antigravity' ? 'gemini-weekly' : `${provider}:7d`);
}

/** Extract weekly samples from normalized `/api/usage-limits` harness results. */
export function extractUsageLimitsSamples(harnesses: readonly unknown[], options: { now?: number; online?: boolean } = {}): PlanLimitSample[] {
  const now = finite(options.now) ? options.now : Date.now();
  const out: PlanLimitSample[] = [];
  for (const h of harnesses) {
    if (!isRecord(h) || !Array.isArray(h.reports)) continue;
    for (const report of h.reports) {
      if (!isRecord(report) || !Array.isArray(report.limits)) continue;
      const provider = canonicalPlanProvider(report.provider);
      if (!provider) continue;
      const fetchedAt = finite(report.fetchedAt) && report.fetchedAt > 0 ? report.fetchedAt : now;
      const plan = typeof report.planType === 'string' && report.planType ? report.planType : null;
      for (const raw of report.limits) {
        if (!isRecord(raw) || !finite(raw.usedFraction) || raw.usedFraction < 0 || raw.usedFraction > 2) continue;
        const id = typeof raw.id === 'string' && raw.id ? raw.id : null;
        const label = typeof raw.label === 'string' && raw.label ? raw.label : (id || 'Weekly');
        const windowLabel = typeof raw.windowLabel === 'string' ? raw.windowLabel : null;
        const durationMs = finite(raw.durationMs) ? raw.durationMs : null;
        if (!isWeeklyLimit({ id, label, windowLabel, durationMs })) continue;
        const limitId = weeklyLimitId(provider, id);
        out.push({ t: fetchedAt, account: DEFAULT_ACCOUNT, provider, limitId, label, u: raw.usedFraction, r: normalizeResetMs(raw.resetsAt), src: 'cli', ...(plan ? { plan } : {}), ...(options.online === false ? { online: false } : {}) });
      }
    }
  }
  return out;
}

interface StoredSample { sample: PlanLimitSample; bytes: number }
interface StoreState {
  file: string; ratesFile: string; resetsFile: string; samples: Map<string, StoredSample[]>; rates: PlanLimitRate[] | null;
  resets: PlanLimitReset[]; buffer: string[]; flushTimer: NodeJS.Timeout | null; deadBytes: number; liveBytes: number;
}
const stores = new Map<string, StoreState>();
const keyOf = (s: Pick<PlanLimitSample, 'account' | 'provider' | 'limitId'>) => `${s.account}\0${s.provider}\0${s.limitId}`;
const lineBytes = (line: string) => Buffer.byteLength(line, 'utf8') + 1;

function parseSample(value: unknown): PlanLimitSample | null {
  if (!isRecord(value)) return null;
  const provider = canonicalPlanProvider(value.provider);
  if (!provider || !finite(value.t) || value.t <= 0 || !finite(value.u) || value.u < 0 || value.u > 2) return null;
  if (typeof value.limitId !== 'string' || !value.limitId) return null;
  const label = typeof value.label === 'string' && value.label ? value.label : value.limitId;
  if (!isWeeklyLimit({ id: value.limitId, label })) return null;
  const src = value.src === 'diag' || value.src === 'cli' || value.src === 'peer' ? value.src : 'cli';
  return {
    t: Math.round(value.t), account: typeof value.account === 'string' && value.account ? value.account : DEFAULT_ACCOUNT,
    provider, limitId: value.limitId, label, u: value.u, r: value.r == null ? null : normalizeResetMs(value.r), src,
    ...(typeof value.plan === 'string' && value.plan ? { plan: value.plan } : {}),
    ...(value.online === false ? { online: false } : {}),
  };
}

function isDuplicate(list: readonly PlanLimitSample[], c: PlanLimitSample): boolean {
  const uKey = Math.round(c.u * 10_000);
  for (let i = list.length - 1; i >= 0; i--) {
    const p = list[i];
    if (Math.abs(p.t - c.t) <= DEDUP_MS && Math.round(p.u * 10_000) === uKey
      && (p.r === c.r || (p.r != null && c.r != null && Math.abs(p.r - c.r) <= RESET_SHIFT_MS))) return true;
    if (c.t - p.t > DEDUP_MS) break;
  }
  return false;
}

function isDuplicateStored(list: readonly StoredSample[], c: PlanLimitSample): boolean {
  const uKey = Math.round(c.u * 10_000);
  for (let i = list.length - 1; i >= 0; i--) {
    const p = list[i].sample;
    if (Math.abs(p.t - c.t) <= DEDUP_MS && Math.round(p.u * 10_000) === uKey
      && (p.r === c.r || (p.r != null && c.r != null && Math.abs(p.r - c.r) <= RESET_SHIFT_MS))) return true;
    if (c.t - p.t > DEDUP_MS) break;
  }
  return false;
}

function getStore(now = Date.now()): StoreState {
  const dir = dishDir();
  let st = stores.get(dir);
  if (st) return st;
  st = {
    file: path.join(dir, 'plan-limits.ndjson'), ratesFile: path.join(dir, 'plan-limits-rates.json'),
    resetsFile: path.join(dir, 'plan-limits-resets.json'),
    samples: new Map(), rates: null, resets: [], buffer: [], flushTimer: null, deadBytes: 0, liveBytes: 0,
  };
  let dropped = false;
  let loadedFile = false;
  try {
    const content = fs.readFileSync(st.file, 'utf8');
    loadedFile = true;
    const cutoff = now - SAMPLE_MAX_AGE_MS;
    for (const line of content.split('\n')) {
      if (!line) continue;
      const bytes = lineBytes(line);
      let sample: PlanLimitSample | null = null;
      try { sample = parseSample(JSON.parse(line)); } catch {}
      if (!sample || sample.t < cutoff) { st.deadBytes += bytes; dropped = true; continue; }
      const k = keyOf(sample);
      const list = st.samples.get(k) || (st.samples.set(k, []), st.samples.get(k)!);
      list.push({ sample, bytes });
    }
    for (const [k, list] of st.samples) {
      list.sort((a, b) => a.sample.t - b.sample.t);
      const deduped: StoredSample[] = [];
      for (const item of list) {
        if (isDuplicateStored(deduped, item.sample)) { st.deadBytes += item.bytes; dropped = true; continue; }
        deduped.push(item);
      }
      if (deduped.length > MAX_SAMPLES) {
        const evicted = deduped.splice(0, deduped.length - MAX_SAMPLES);
        for (const item of evicted) st.deadBytes += item.bytes;
        dropped = true;
      }
      if (!deduped.length) { st.samples.delete(k); continue; }
      st.samples.set(k, deduped);
      for (const item of deduped) st.liveBytes += item.bytes;
    }
  } catch {}
  if (loadedFile && dropped) compactStore(st, now);
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(st.ratesFile, 'utf8'));
    if (Array.isArray(raw)) {
      st.rates = raw.filter((v): v is PlanLimitRate => isRecord(v) && canonicalPlanProvider(v.provider) !== null && typeof v.limitId === 'string' && typeof v.calibrated === 'boolean');
    }
  } catch {}
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(st.resetsFile, 'utf8'));
    for (const v of isRecord(raw) && Array.isArray(raw.resets) ? raw.resets : []) {
      const provider = isRecord(v) ? canonicalPlanProvider(v.provider) : null;
      if (!isRecord(v) || !provider || typeof v.account !== 'string' || !v.account || !finite(v.at) || v.at < now - SAMPLE_MAX_AGE_MS) continue;
      if (v.limitId !== null && (typeof v.limitId !== 'string' || !v.limitId)) continue;
      st.resets.push({ account: v.account, provider, limitId: v.limitId, at: v.at });
    }
  } catch {}
  stores.set(dir, st);
  return st;
}

function flushStore(st: StoreState): void {
  if (st.flushTimer) { clearTimeout(st.flushTimer); st.flushTimer = null; }
  if (!st.buffer.length) return;
  const chunk = st.buffer.join('\n') + '\n';
  st.buffer = [];
  try { fs.mkdirSync(path.dirname(st.file), { recursive: true }); fs.appendFileSync(st.file, chunk, { mode: 0o600 }); } catch {}
}

function compactStore(st: StoreState, now: number): void {
  flushStore(st);
  const cutoff = now - SAMPLE_MAX_AGE_MS;
  const lines: string[] = [];
  let live = 0;
  for (const [k, list] of st.samples) {
    const kept = list.filter(item => item.sample.t >= cutoff).slice(-MAX_SAMPLES);
    if (!kept.length) { st.samples.delete(k); continue; }
    const rewritten: StoredSample[] = [];
    for (const item of kept) {
      const line = JSON.stringify(item.sample);
      const bytes = lineBytes(line);
      lines.push(line);
      rewritten.push({ sample: item.sample, bytes });
      live += bytes;
    }
    st.samples.set(k, rewritten);
  }
  try { replaceFile(st.file, lines.length ? lines.join('\n') + '\n' : '', 0o600); st.liveBytes = live; st.deadBytes = 0; } catch {}
}

export function recordPlanLimitSamples(samples: readonly PlanLimitSample[], now = Date.now()): number {
  if (!samples.length) return 0;
  const st = getStore(now);
  const cutoff = now - SAMPLE_MAX_AGE_MS;
  let added = 0;
  for (const raw of samples) {
    const s = parseSample(raw);
    if (!s || s.t < cutoff) continue;
    const k = keyOf(s);
    const list = st.samples.get(k) || (st.samples.set(k, []), st.samples.get(k)!);
    let expired = 0;
    while (expired < list.length && list[expired].sample.t < cutoff) expired++;
    if (expired > 0) {
      for (const item of list.splice(0, expired)) {
        st.deadBytes += item.bytes;
        st.liveBytes = Math.max(0, st.liveBytes - item.bytes);
      }
    }
    if (isDuplicateStored(list, s)) continue;
    const line = JSON.stringify(s);
    const bytes = lineBytes(line);
    list.push({ sample: s, bytes });
    if (list.length > 1 && list[list.length - 2].sample.t > s.t) list.sort((a, b) => a.sample.t - b.sample.t);
    st.buffer.push(line);
    st.liveBytes += bytes;
    if (list.length > MAX_SAMPLES) {
      for (const item of list.splice(0, list.length - MAX_SAMPLES)) {
        st.deadBytes += item.bytes;
        st.liveBytes = Math.max(0, st.liveBytes - item.bytes);
      }
    }
    added++;
  }
  if (added && !st.flushTimer) { st.flushTimer = setTimeout(() => flushStore(st), FLUSH_MS); st.flushTimer.unref?.(); }
  if (st.deadBytes > COMPACT_DEAD_BYTES && st.deadBytes > st.liveBytes) compactStore(st, now);
  return added;
}

export function getStoredPlanLimitSamples(now = Date.now()): PlanLimitSample[] {
  const cutoff = now - SAMPLE_MAX_AGE_MS;
  return [...getStore(now).samples.values()].flatMap(list => list.filter(item => item.sample.t >= cutoff).map(item => item.sample));
}

export function getCachedPlanLimitRates(): PlanLimitRate[] { return getStore().rates ?? []; }

export function getPlanLimitResets(): PlanLimitReset[] { return [...getStore().resets]; }

/**
 * The time before which meter ticks are ignored for this limit (0 when never reset). A marker older than the sample
 * horizon hides nothing still stored, so it no longer applies.
 */
export function planLimitResetCutoff(
  resets: readonly PlanLimitReset[], key: Pick<PlanLimitSample, 'account' | 'provider' | 'limitId'>, now = Date.now(),
): number {
  let at = 0;
  for (const r of resets) {
    if (r.at >= now - SAMPLE_MAX_AGE_MS && r.account === key.account && r.provider === key.provider
      && (r.limitId === null || r.limitId === key.limitId)) at = Math.max(at, r.at);
  }
  return at;
}

/**
 * Restart learning for one account group (or one of its limits) from `now`. Samples stay on disk; the fit ignores
 * ticks before the marker. Throws when the marker cannot be persisted, so a caller never reports a reset that a
 * restart would forget.
 */
export function resetPlanLimitLearning(scope: Omit<PlanLimitReset, 'at'>, now = Date.now()): PlanLimitReset {
  const st = getStore(now);
  const reset: PlanLimitReset = { ...scope, at: now };
  // A group reset supersedes its limits' markers; markers older than the sample horizon no longer hide anything.
  const kept = st.resets.filter(r => r.at >= now - SAMPLE_MAX_AGE_MS
    && !(r.account === scope.account && r.provider === scope.provider && (scope.limitId === null || r.limitId === scope.limitId)));
  const next = [...kept, reset];
  fs.mkdirSync(path.dirname(st.resetsFile), { recursive: true });
  replaceFileDurably(st.resetsFile, JSON.stringify({ version: 1, resets: next }) + '\n');
  st.resets = next;
  if (st.rates) {
    st.rates = st.rates.map(r => r.account === scope.account && r.provider === scope.provider && (scope.limitId === null || r.limitId === scope.limitId)
      ? { ...r, fractionPerUsd: null, usdPerPercent: null, intervals: 0, totalDelta: 0, calibrated: false }
      : r);
    try { replaceFile(st.ratesFile, JSON.stringify(st.rates) + '\n', 0o600); } catch {}
  }
  return reset;
}
export function flushPlanLimits(): void { for (const st of stores.values()) flushStore(st); }
export function resetPlanLimitsForTests(): void { for (const st of stores.values()) flushStore(st); stores.clear(); }

function weightedPercentile(points: readonly { value: number; weight: number }[], p: number): number | null {
  if (!points.length) return null;
  const sorted = [...points].sort((a, b) => a.value - b.value);
  const total = sorted.reduce((s, item) => s + item.weight, 0);
  if (!(total > 0)) return null;
  let acc = 0;
  for (const item of sorted) { acc += item.weight; if (acc >= total * p) return item.value; }
  return sorted[sorted.length - 1].value;
}

type MeterReading = Pick<PlanLimitSample, 't' | 'u' | 'r' | 'plan'>;

function isNewEpoch(prev: MeterReading, next: MeterReading, sliding: boolean): boolean {
  // Sliding windows (Antigravity) decay continuously and shift resetsAt; never reset calibration epochs on r.
  if (sliding) return false;
  return (prev.r != null && next.r != null && next.r - prev.r > RESET_SHIFT_MS)
    || (prev.r != null && next.t > prev.r + 60_000)
    || next.u < prev.u - RESET_CREDIT_DROP;
}

// A meter delta already includes speed tiers and external clients. Use the oldest
// observation in this epoch, not the most recent (often rounded flat) poll.
function estimateDepletion(
  latest: MeterReading, now: number, duration: number,
  history: readonly (PlanLimitSample | StoredSample)[] | undefined, sliding: boolean,
): number | undefined {
  const { r: reset, u: used, t } = latest;
  if (reset == null || reset <= now || t > now || !(used > 0 && used < 1)) return;
  const start = (sliding ? t : reset) - duration;
  if (t < start) return;
  let anchor: MeterReading | undefined;
  let canUseWindowStart = !sliding;
  if (history) for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i];
    const sample = 'sample' in entry ? entry.sample : entry;
    if (sample.t >= t) continue;
    if (sample.t < start) break;
    if (isNewEpoch(sample, anchor ?? latest, sliding)
      || (sample.plan && latest.plan && sample.plan !== latest.plan)
      || (!sliding && sample.r != null && Math.abs(sample.r - reset) > RESET_SHIFT_MS)) {
      // A credit or plan change invalidates the nominal window's zero baseline.
      canUseWindowStart = false;
      break;
    }
    anchor = sample;
  }
  // A single reading can still anchor a fixed window at zero. A sliding
  // window's reset moves with usage, so it needs an observed net increase.
  if (anchor && t - anchor.t < DEDUP_MS) anchor = undefined;
  if (!anchor && !canUseWindowStart) return;
  // Include idle time since the last meter tick in this window's average.
  const elapsed = now - (anchor?.t ?? start);
  const delta = used - (anchor?.u ?? 0);
  if (elapsed < DEDUP_MS || delta < 0.0001) return;
  return Math.min(reset, now + Math.round((1 - used) * elapsed / delta));
}

// Project each CLI row on its owning host, before fleet deduplication. A
// different account on the hub may have the same provider and limit id.
export function projectUsageReport(report: {
  provider: string; planType: string | null; fetchedAt: number | null;
  limits: readonly {
    id: string | null; label: string; windowLabel: string | null; durationMs?: number;
    usedFraction: number; resetsAt: number | null; depletesAt?: number;
  }[];
}, now = Date.now()): void {
  const provider = canonicalPlanProvider(report.provider);
  const t = report.fetchedAt || now;
  for (const limit of report.limits) {
    const weekly = isWeeklyLimit(limit);
    if (!weekly && !(limit.durationMs != null ? limit.durationMs === FIVE_HOURS_MS
      : FIVE_HOURS_RE.test(`${limit.id} ${limit.windowLabel} ${limit.label}`))) continue;
    const history = weekly && provider ? getStore(now).samples.get(keyOf({
      account: DEFAULT_ACCOUNT, provider, limitId: weeklyLimitId(provider, limit.id),
    })) : undefined;
    limit.resetsAt = normalizeResetMs(limit.resetsAt);
    const eta = estimateDepletion({ t, u: limit.usedFraction, r: limit.resetsAt, plan: report.planType },
      now, limit.durationMs ?? (weekly ? WEEK_MS : FIVE_HOURS_MS), history, provider === 'google-antigravity');
    if (eta != null) limit.depletesAt = eta;
  }
}

/**
 * `spendInRange` returns quota-equivalent $ (`quotaSpend`), or null for an interval holding unpriced turns or
 * Fast/Ultrafast spend whose multiplier is unknown; such intervals are left out so they cannot shift the normal-mode $/%.
 */
export function calibrateLimit(
  rawSamples: readonly PlanLimitSample[],
  spendInRange: (fromMs: number, toMs: number) => number | null,
  { sliding, now, since = 0 }: { sliding: boolean; now: number; since?: number },
): { calibration: PlanLimitCalibration; currentEpochStart: number } {
  const samples = [...rawSamples].sort((a, b) => a.t - b.t);
  const needDelta = sliding ? MIN_TOTAL_SLIDING : MIN_TOTAL_TUMBLING;
  const minStep = sliding ? MIN_DELTA_SLIDING : MIN_DELTA_TUMBLING;
  const latest = samples[samples.length - 1];
  let currentEpochStart = sliding ? now - WEEK_MS : (latest?.r != null ? latest.r - WEEK_MS : now - WEEK_MS);
  const points: { value: number; weight: number; du: number }[] = [];
  if (samples.length >= 2) {
    let anchor = samples[0];
    for (let i = 1; i < samples.length; i++) {
      const cur = samples[i];
      if (isNewEpoch(anchor, cur, sliding)) {
        const creditDrop = !sliding && cur.u < anchor.u - RESET_CREDIT_DROP
          && (anchor.r == null || cur.r == null || Math.abs(cur.r - anchor.r) <= RESET_SHIFT_MS);
        currentEpochStart = sliding ? now - WEEK_MS : (creditDrop ? cur.t : (cur.r != null ? cur.r - WEEK_MS : cur.t));
        anchor = cur;
        continue;
      }
      if (cur.t <= anchor.t) continue;
      // A learning reset: epochs still track the meter, but no interval starting before the reset is fitted.
      if (anchor.t < since) { anchor = cur; continue; }
      if (sliding && cur.t - anchor.t > MAX_SLIDING_SPAN_MS && anchor.u > 0.001) { anchor = cur; continue; }
      const du = cur.u - anchor.u;
      if (sliding && du < 0) { anchor = cur; continue; }
      if (!sliding && du < -0.015) { anchor = cur; continue; }
      if (du < minStep) continue;
      if (cur.online !== false && anchor.online !== false) {
        const spend = spendInRange(anchor.t, cur.t);
        const budget = spend != null && spend > 0.001 ? spend / du : 0;
        if (budget >= 1 && budget <= 1_000_000) {
          points.push({ value: budget, weight: du * Math.pow(2, -Math.max(0, now - cur.t) / HALF_LIFE_MS), du });
        }
      }
      anchor = cur;
    }
  }
  const intervals = points.length;
  const totalDelta = points.reduce((s, pt) => s + pt.du, 0);
  const bHat = intervals >= MIN_INTERVALS && totalDelta >= needDelta ? weightedPercentile(points, 0.75) : null;
  const fractionPerUsd = bHat && bHat > 0 ? 1 / bHat : null;
  return {
    calibration: {
      status: fractionPerUsd != null ? 'calibrated' : 'learning', fractionPerUsd,
      usdPerPercent: bHat != null ? bHat / 100 : null, intervals, needIntervals: MIN_INTERVALS,
      totalDelta, needDelta, scaled: false, scale: 1, ...(since > 0 ? { resetAt: since } : {}),
    },
    currentEpochStart,
  };
}

export function attributeWindow(input: {
  account: string; provider: PlanProvider; limitId: string; label: string; planType: string | null;
  sliding: boolean; usedFraction: number; resetsAt: number | null; sampledAt: number; windowStart: number;
  now: number; calibration: PlanLimitCalibration; slices: readonly HostPlanLimitSlice[]; siblingLimitIds: readonly string[];
}): PlanLimitWindowAttribution {
  const { slices, provider, limitId, siblingLimitIds, windowStart, now, usedFraction } = input;
  const rawRows: {
    id: string; name: string; hostId: string; hostLabel: string; harnessId: string; isBot: boolean;
    isPrivateAggregate?: boolean; spendUsd: number; handoverSpendUsd: number; calls: number; fastSpendUsd: number; quotaUsd: number;
  }[] = [];
  // Known-multiplier Fast/Ultrafast spend, at standard rate and quota-equivalent, for the window's fast $/%.
  let fastStdUsd = 0, fastQuotaUsd = 0;
  for (const slice of slices) {
    if (!isRecord(slice)) continue;
    for (const sess of Array.isArray(slice.sessions) ? slice.sessions : []) {
      if (!isRecord(sess) || typeof sess.id !== 'string' || !sess.id) continue;
      let spendUsd = 0, handoverSpendUsd = 0, calls = 0, fastSpendUsd = 0, quotaUsd = 0;
      for (const m of Array.isArray(sess.models) ? sess.models : []) {
        if (!isRecord(m) || !isRecord(m.slots) || !modelMatchesWeeklyLimit(m.provider, m.model, limitId, siblingLimitIds)) continue;
        const s = sumSlotsInRange(m.slots, windowStart, now);
        const q = quotaSpend(m.provider, m.model, s);
        const fast = s.fastCost + s.ultrafastCost;
        spendUsd += s.cost; handoverSpendUsd += s.rolloverCost; calls += s.calls; fastSpendUsd += fast; quotaUsd += q.usd;
        if (q.known && fast > 0) { fastStdUsd += fast; fastQuotaUsd += q.usd - (s.cost - fast); }
      }
      if (spendUsd > 0 || calls > 0) {
        rawRows.push({
          id: sess.id, name: typeof sess.name === 'string' && sess.name ? sess.name : sess.id,
          hostId: typeof slice.hostId === 'string' ? slice.hostId : '',
          hostLabel: typeof slice.hostLabel === 'string' ? slice.hostLabel : '',
          harnessId: typeof sess.harnessId === 'string' ? sess.harnessId : '', isBot: sess.isBot === true,
          ...(sess.isPrivateAggregate === true ? { isPrivateAggregate: true } : {}),
          spendUsd, handoverSpendUsd, calls: Math.round(calls), fastSpendUsd, quotaUsd,
        });
      }
    }
  }
  rawRows.sort((a, b) => b.quotaUsd - a.quotaUsd || b.calls - a.calls);
  const observedSpendUsd = rawRows.reduce((s, r) => s + r.spendUsd, 0);
  const observedQuotaUsd = rawRows.reduce((s, r) => s + r.quotaUsd, 0);
  const windowFastUsd = rawRows.reduce((s, r) => s + r.fastSpendUsd, 0);
  const k = input.calibration.fractionPerUsd;
  let scale = 1, scaled = false, attributedFraction: number | null = null, externalFraction: number | null = null;
  if (k != null) {
    const rawTotal = observedQuotaUsd * k;
    if (rawTotal > usedFraction && rawTotal > 0) { scale = usedFraction / rawTotal; scaled = true; }
    attributedFraction = Math.min(usedFraction, rawTotal * scale);
    externalFraction = Math.max(0, usedFraction - attributedFraction);
  }
  const toRow = ({ quotaUsd, fastSpendUsd, ...r }: typeof rawRows[number]): PlanLimitRow => ({
    ...r, shareOfObserved: observedQuotaUsd > 0 ? quotaUsd / observedQuotaUsd : 0,
    estFraction: k != null ? quotaUsd * k * scale : null,
    handoverFraction: k != null && r.handoverSpendUsd > 0 ? r.handoverSpendUsd * k * scale : null,
    ...(fastSpendUsd > 0 ? { fastSpendUsd } : {}),
  });
  const rest = rawRows.slice(MAX_ROWS);
  const restSpend = rest.reduce((s, r) => s + r.spendUsd, 0);
  const restQuota = rest.reduce((s, r) => s + r.quotaUsd, 0);
  const restFast = rest.reduce((s, r) => s + r.fastSpendUsd, 0);
  const usdPerPercent = input.calibration.usdPerPercent;
  return {
    account: input.account, provider, limitId, label: input.label, planType: input.planType,
    sliding: input.sliding, usedFraction, resetsAt: input.resetsAt, sampledAt: input.sampledAt, windowStart,
    calibration: { ...input.calibration, scaled, scale }, observedSpendUsd, attributedFraction, externalFraction,
    rows: rawRows.slice(0, MAX_ROWS).map(toRow),
    otherRow: rest.length ? {
      count: rest.length, spendUsd: restSpend, shareOfObserved: observedQuotaUsd > 0 ? restQuota / observedQuotaUsd : 0,
      estFraction: k != null ? restQuota * k * scale : null, ...(restFast > 0 ? { fastSpendUsd: restFast } : {}),
    } : null,
    fastSpendUsd: windowFastUsd,
    fastUsdPerPercent: usdPerPercent != null && fastQuotaUsd > 0 ? usdPerPercent * fastStdUsd / fastQuotaUsd : null,
  };
}

export function computePlanLimits(input: {
  slices: readonly HostPlanLimitSlice[]; samples: readonly PlanLimitSample[];
  now?: number; unattributedHosts?: readonly UnattributedHost[];
  calibrate?: boolean; cacheRates?: boolean; persistRates?: boolean;
  /** Learning resets (`getPlanLimitResets()`); ticks before a matching marker are left out of the fit. */
  resets?: readonly PlanLimitReset[];
}): PlanLimitsReport {
  const now = finite(input.now) ? input.now : Date.now();
  const allowCalibrate = input.calibrate !== false;
  const byKey = new Map<string, PlanLimitSample[]>();
  for (const raw of input.samples) {
    const s = parseSample(raw);
    if (!s || now - s.t > SAMPLE_MAX_AGE_MS) continue;
    const k = keyOf(s);
    (byKey.get(k) || (byKey.set(k, []), byKey.get(k)!)).push(s);
  }
  const limitIdsByProvider = new Map<PlanProvider, string[]>();
  for (const list of byKey.values()) {
    list.sort((a, b) => a.t - b.t);
    const deduped: PlanLimitSample[] = [];
    for (const s of list) if (!isDuplicate(deduped, s)) deduped.push(s);
    list.splice(0, list.length, ...deduped);
    if (list.length) {
      const ids = limitIdsByProvider.get(list[0].provider) || (limitIdsByProvider.set(list[0].provider, []), limitIdsByProvider.get(list[0].provider)!);
      if (!ids.includes(list[0].limitId)) ids.push(list[0].limitId);
    }
  }
  const windows: PlanLimitWindowAttribution[] = [];
  const rates: PlanLimitRate[] = [];
  for (const list of byKey.values()) {
    if (!list.length) continue;
    const latest = list[list.length - 1];
    // Drop windows whose last sample is more than a week old (stale bar).
    if (now - latest.t > WEEK_MS) continue;
    const sliding = latest.provider === 'google-antigravity';
    const siblingLimitIds = limitIdsByProvider.get(latest.provider) ?? [];
    const spendInRange = (fromMs: number, toMs: number): number | null => {
      let sum = 0;
      for (const slice of input.slices) {
        if (!isRecord(slice)) continue;
        for (const sess of Array.isArray(slice.sessions) ? slice.sessions : []) {
          if (!isRecord(sess)) continue;
          for (const m of Array.isArray(sess.models) ? sess.models : []) {
            if (isRecord(m) && isRecord(m.slots) && modelMatchesWeeklyLimit(m.provider, m.model, latest.limitId, siblingLimitIds)) {
              const q = quotaSpend(m.provider, m.model, sumSlotsInRange(m.slots, fromMs, toMs));
              if (!q.known) return null;
              sum += q.usd;
            }
          }
        }
      }
      return sum;
    };
    const needDelta = sliding ? MIN_TOTAL_SLIDING : MIN_TOTAL_TUMBLING;
    const { calibration, currentEpochStart } = allowCalibrate
      ? calibrateLimit(list, spendInRange, { sliding, now, since: planLimitResetCutoff(input.resets ?? [], latest, now) })
      : {
        calibration: {
          status: 'learning' as const, fractionPerUsd: null, usdPerPercent: null,
          intervals: 0, needIntervals: MIN_INTERVALS, totalDelta: 0, needDelta, scaled: false, scale: 1,
        },
        currentEpochStart: sliding ? now - WEEK_MS : (latest.r != null ? latest.r - WEEK_MS : now - WEEK_MS),
      };
    // If the stored reset time has already passed, treat the window as reset.
    const pastReset = latest.r != null && latest.r <= now;
    const usedFraction = pastReset ? 0 : latest.u;
    const windowStart = pastReset ? latest.r! : currentEpochStart;
    const resetsAt = pastReset ? null : latest.r;
    const planType = [...list].reverse().find(s => s.plan)?.plan ?? null;
    const window = attributeWindow({
      account: latest.account, provider: latest.provider, limitId: latest.limitId, label: latest.label, planType,
      sliding, usedFraction, resetsAt, sampledAt: latest.t, windowStart,
      now, calibration, slices: input.slices, siblingLimitIds,
    });
    const eta = estimateDepletion(latest, now, WEEK_MS, list, sliding);
    if (eta != null) window.depletesAt = eta;
    windows.push(window);
    rates.push({
      account: latest.account, provider: latest.provider, limitId: latest.limitId, label: latest.label,
      fractionPerUsd: calibration.fractionPerUsd, usdPerPercent: calibration.usdPerPercent,
      intervals: calibration.intervals, totalDelta: calibration.totalDelta,
      resetsAt, usedFraction, windowStart, calibrated: calibration.status === 'calibrated',
    });
  }
  windows.sort((a, b) => a.provider.localeCompare(b.provider) || a.limitId.localeCompare(b.limitId));
  rates.sort((a, b) => a.provider.localeCompare(b.provider) || a.limitId.localeCompare(b.limitId));
  if (allowCalibrate && (input.persistRates || input.cacheRates)) {
    const st = getStore(now);
    st.rates = rates;
    if (input.persistRates) {
      try { replaceFile(st.ratesFile, JSON.stringify(rates) + '\n', 0o600); } catch {}
    }
  }
  return { generatedAt: now, indexing: input.slices.some(s => isRecord(s) && s.indexing === true), windows, rates, unattributedHosts: [...(input.unattributedHosts ?? [])] };
}

export function estimateSessionPlanLimits(
  models: readonly {
    provider: string; model: string; totalCostUsd: number; currentWeekCostUsd: number; handoverCostUsd: number;
    currentWeekHandoverCostUsd?: number; slots?: Readonly<Record<string, UsageSlotBucket>>;
  }[],
  turns: number,
  rates: readonly PlanLimitRate[] = getCachedPlanLimitRates(),
  now = Date.now(),
): SessionPlanLimitEntry[] | null {
  if (!rates.length || !models.length) return null;
  const byProvider = new Map<PlanProvider, string[]>();
  for (const r of rates) (byProvider.get(r.provider) || (byProvider.set(r.provider, []), byProvider.get(r.provider)!)).push(r.limitId);
  const out: SessionPlanLimitEntry[] = [];
  for (const rate of rates) {
    const siblings = byProvider.get(rate.provider) ?? [];
    const weekStart = finite(rate.windowStart) ? rate.windowStart : (now - WEEK_MS);
    let totalCost = 0, weekCost = 0, weekHandoverCost = 0, matched = false;
    for (const m of models) {
      if (!modelMatchesWeeklyLimit(m.provider, m.model, rate.limitId, siblings)) continue;
      matched = true;
      totalCost += m.totalCostUsd;
      if (m.slots) {
        const range = sumSlotsInRange(m.slots, weekStart, now);
        weekCost += quotaSpend(m.provider, m.model, range).usd;
        weekHandoverCost += range.rolloverCost;
      } else {
        weekCost += m.currentWeekCostUsd;
        weekHandoverCost += finite(m.currentWeekHandoverCostUsd) ? m.currentWeekHandoverCostUsd : Math.min(m.handoverCostUsd, m.currentWeekCostUsd);
      }
    }
    if (!matched) continue;
    const k = rate.fractionPerUsd;
    const rawWeek = k != null ? weekCost * k : null;
    const currentWeekFraction = rawWeek != null
      ? (finite(rate.usedFraction) ? Math.min(rate.usedFraction, rawWeek) : rawWeek)
      : null;
    const rawHandover = k != null && weekHandoverCost > 0 ? weekHandoverCost * k : null;
    const handoverFraction = rawHandover != null
      ? (currentWeekFraction != null ? Math.min(currentWeekFraction, rawHandover) : rawHandover)
      : null;
    out.push({
      provider: rate.provider, limitId: rate.limitId, label: rate.label, calibrated: rate.calibrated && k != null,
      estimatedFraction: k != null ? totalCost * k : null, currentWeekFraction, handoverFraction,
      avgTurnFraction: k != null && turns > 0 ? (totalCost * k) / turns : null, usdPerPercent: rate.usdPerPercent,
    });
  }
  return out.length ? out : null;
}

/** 15-min background usage poller: runs ONLY while a session is working, with no overlap. */
export function createPlanLimitsPoller(ports: {
  intervalMs?: number;
  enabled?: () => boolean;
  hasLocalWorking(): boolean;
  hasRemoteWorking?(): boolean;
  collectRemoteSlices(): Promise<{ slices: HostPlanLimitSlice[]; allOnline: boolean }>;
  onRemoteSlices?(slices: readonly HostPlanLimitSlice[]): void;
  buildLocalSlice(): HostPlanLimitSlice;
  pollUsageHarnesses(staleProviders: ReadonlySet<PlanProvider>): Promise<PlanLimitSample[]>;
  now?: () => number; log?: (message: string) => void;
}) {
  const intervalMs = ports.intervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const now = ports.now ?? (() => Date.now());
  let timer: NodeJS.Timeout | null = null;
  let inFlight: Promise<boolean> | null = null;
  let stopped = false;
  function tick(): Promise<boolean> {
    if (stopped || inFlight) return Promise.resolve(false);
    // Assign inFlight before any port runs so a synchronous throw inside a port cannot wedge the poller.
    const run = Promise.resolve().then(async (): Promise<boolean> => {
      try {
        if (ports.enabled && !ports.enabled()) return false;
        // Check local working first, then hub-held remote work state; never pull peer slices when idle.
        if (!ports.hasLocalWorking() && !ports.hasRemoteWorking?.()) return false;
        const ts = now();
        const existing = getStoredPlanLimitSamples(ts);
        const stale = new Set<PlanProvider>();
        for (const p of ['anthropic', 'openai-codex', 'google-antigravity'] as const) {
          const newest = existing.filter(s => s.provider === p).reduce((m, s) => Math.max(m, s.t), 0);
          if (ts - newest >= FRESH_SAMPLE_SKIP_MS) stale.add(p);
        }
        const remote = await ports.collectRemoteSlices();
        ports.onRemoteSlices?.(remote.slices);
        if (stale.size) {
          const fresh = await ports.pollUsageHarnesses(stale);
          recordPlanLimitSamples(remote.allOnline ? fresh : fresh.map(s => ({ ...s, online: false })), now());
        }
        computePlanLimits({
          slices: [ports.buildLocalSlice(), ...remote.slices],
          samples: getStoredPlanLimitSamples(now()),
          now: now(),
          calibrate: true,
          persistRates: true,
          resets: getPlanLimitResets(),
        });
        return true;
      } catch (error) {
        ports.log?.(`plan-limits poll failed: ${error instanceof Error ? error.message : String(error)}`);
        return false;
      } finally { inFlight = null; }
    });
    inFlight = run;
    return run;
  }
  return {
    start() { if (!stopped && !timer) { timer = setInterval(() => { void tick(); }, intervalMs); timer.unref?.(); } },
    stop() { stopped = true; if (timer) { clearTimeout(timer); timer = null; } flushPlanLimits(); },
    tick,
    isRunning: () => inFlight !== null,
  };
}
