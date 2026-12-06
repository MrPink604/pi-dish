/**
 * Weekly (7d) subscription plan-limit calibration and attribution across Anthropic,
 * OpenAI Codex, and Google Antigravity. Learns `% / notional-$` from observed meter
 * changes and conserves `Σ attributed + other + external == usedFraction`.
 */
import fs = require('node:fs');
import path = require('node:path');
import { dishDir, replaceFile } from './dish-store';
import { finite, record as isRecord } from './helper-values';

export type PlanProvider = 'anthropic' | 'openai-codex' | 'google-antigravity';
export interface UsageSlotBucket { cost: number; calls: number; rolloverCost?: number; rolloverCalls?: number }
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
  sessions: readonly HostSessionSlotSpend[]; samples: readonly PlanLimitSample[];
}
export interface UnattributedHost { hostId: string; label: string; reason: 'sleeping' | 'offline' | 'unsupported' }
export interface PlanLimitCalibration {
  status: 'calibrated' | 'learning'; fractionPerUsd: number | null; usdPerPercent: number | null;
  intervals: number; needIntervals: number; totalDelta: number; needDelta: number; scaled: boolean; scale: number;
}
export interface PlanLimitRow {
  id: string; name: string; hostId: string; hostLabel: string; harnessId: string;
  isBot: boolean; isPrivateAggregate?: boolean; spendUsd: number; shareOfObserved: number;
  estFraction: number | null; handoverSpendUsd: number; handoverFraction: number | null; calls: number;
}
export interface PlanLimitOtherRow { count: number; spendUsd: number; shareOfObserved: number; estFraction: number | null }
export interface PlanLimitWindowAttribution {
  account: string; provider: PlanProvider; limitId: string; label: string; planType: string | null;
  sliding: boolean; usedFraction: number; resetsAt: number | null; sampledAt: number; windowStart: number;
  calibration: PlanLimitCalibration; observedSpendUsd: number; attributedFraction: number | null;
  externalFraction: number | null; rows: PlanLimitRow[]; otherRow: PlanLimitOtherRow | null;
}
export interface PlanLimitRate {
  account: string; provider: PlanProvider; limitId: string; label: string;
  fractionPerUsd: number | null; usdPerPercent: number | null; intervals: number;
  totalDelta: number; resetsAt: number | null; usedFraction: number | null; calibrated: boolean;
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

export const DEFAULT_ACCOUNT = 'default';
export const WEEK_MS = 7 * 86_400_000;
export const SLOT_MS = 15 * 60_000;
export const SLOT_RETENTION_MS = 9 * 86_400_000;
export const DEFAULT_POLL_INTERVAL_MS = 15 * 60_000;
export const FRESH_SAMPLE_SKIP_MS = 14 * 60_000;

const SAMPLE_MAX_AGE_MS = 35 * 86_400_000;
const HALF_LIFE_MS = 14 * 86_400_000;
const MIN_INTERVALS = 5;
const MIN_DELTA_TUMBLING = 0.03;
const MIN_TOTAL_TUMBLING = 0.15;
const MIN_DELTA_SLIDING = 0.002;
const MIN_TOTAL_SLIDING = 0.02;
const MAX_SLIDING_SPAN_MS = 15 * 60_000;
const RESET_SHIFT_MS = 2 * 60_000;
const RESET_CREDIT_DROP = 0.05;
const DEDUP_MS = 60_000;
const MAX_SAMPLES = 4000;
const MAX_ROWS = 15;
const COMPACT_DEAD_BYTES = 256 * 1024;
const FLUSH_MS = 500;
const NON_WEEKLY_RE = /(?:^|[:_\s-])(5h|five_hour|5\s*hours?|1d|daily|1mo|monthly)(?:$|[:_\s-])/i;
const WEEKLY_RE = /(?:^|[:_\s-])(7d|seven_day|weekly|1w|7\s*days?)(?:$|[:_\s-])/i;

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
  if (fields.some(f => NON_WEEKLY_RE.test(f))) return false;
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

export function sumSlotsInRange(slots: Readonly<Record<string, UsageSlotBucket>>, fromMs: number, toMs: number): { cost: number; calls: number; rolloverCost: number } {
  let cost = 0, calls = 0, rolloverCost = 0;
  if (!(toMs > fromMs)) return { cost, calls, rolloverCost };
  for (const [key, b] of Object.entries(slots)) {
    const start = parseUtcSlotMs(key);
    if (!Number.isFinite(start)) continue;
    const overlap = Math.min(toMs, start + SLOT_MS) - Math.max(fromMs, start);
    if (overlap <= 0) continue;
    const w = overlap / SLOT_MS;
    if (finite(b.cost) && b.cost > 0) cost += b.cost * w;
    if (finite(b.calls) && b.calls > 0) calls += b.calls * w;
    if (finite(b.rolloverCost) && b.rolloverCost > 0) rolloverCost += b.rolloverCost * w;
  }
  return { cost, calls, rolloverCost };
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
        const limitId = id || (provider === 'google-antigravity' ? 'gemini-weekly' : `${provider}:7d`);
        out.push({ t: fetchedAt, account: DEFAULT_ACCOUNT, provider, limitId, label, u: raw.usedFraction, r: normalizeResetMs(raw.resetsAt), src: 'cli', ...(plan ? { plan } : {}), ...(options.online === false ? { online: false } : {}) });
      }
    }
  }
  return out;
}

interface StoreState {
  file: string; ratesFile: string; samples: Map<string, PlanLimitSample[]>; rates: PlanLimitRate[] | null;
  buffer: string[]; flushTimer: NodeJS.Timeout | null; deadBytes: number; liveBytes: number;
}
const stores = new Map<string, StoreState>();
const keyOf = (s: Pick<PlanLimitSample, 'account' | 'provider' | 'limitId'>) => `${s.account}\0${s.provider}\0${s.limitId}`;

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

function getStore(): StoreState {
  const dir = dishDir();
  let st = stores.get(dir);
  if (st) return st;
  st = {
    file: path.join(dir, 'plan-limits.ndjson'), ratesFile: path.join(dir, 'plan-limits-rates.json'),
    samples: new Map(), rates: null, buffer: [], flushTimer: null, deadBytes: 0, liveBytes: 0,
  };
  try {
    for (const line of fs.readFileSync(st.file, 'utf8').split('\n')) {
      if (!line) continue;
      let sample: PlanLimitSample | null = null;
      try { sample = parseSample(JSON.parse(line)); } catch {}
      if (!sample) { st.deadBytes += line.length; continue; }
      const k = keyOf(sample);
      const list = st.samples.get(k) || (st.samples.set(k, []), st.samples.get(k)!);
      if (isDuplicate(list, sample)) { st.deadBytes += line.length; continue; }
      list.push(sample);
      st.liveBytes += line.length;
    }
    for (const list of st.samples.values()) list.sort((a, b) => a.t - b.t);
  } catch {}
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(st.ratesFile, 'utf8'));
    if (Array.isArray(raw)) {
      st.rates = raw.filter((v): v is PlanLimitRate => isRecord(v) && canonicalPlanProvider(v.provider) !== null && typeof v.limitId === 'string' && typeof v.calibrated === 'boolean');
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
    const kept = list.filter(s => s.t >= cutoff).slice(-MAX_SAMPLES);
    if (!kept.length) { st.samples.delete(k); continue; }
    st.samples.set(k, kept);
    for (const s of kept) { const line = JSON.stringify(s); lines.push(line); live += line.length; }
  }
  try { replaceFile(st.file, lines.length ? lines.join('\n') + '\n' : '', 0o600); st.liveBytes = live; st.deadBytes = 0; } catch {}
}

export function recordPlanLimitSamples(samples: readonly PlanLimitSample[], now = Date.now()): number {
  if (!samples.length) return 0;
  const st = getStore();
  let added = 0;
  for (const raw of samples) {
    const s = parseSample(raw);
    if (!s) continue;
    const k = keyOf(s);
    const list = st.samples.get(k) || (st.samples.set(k, []), st.samples.get(k)!);
    if (isDuplicate(list, s)) continue;
    list.push(s);
    if (list.length > 1 && list[list.length - 2].t > s.t) list.sort((a, b) => a.t - b.t);
    if (list.length > MAX_SAMPLES) { list.splice(0, list.length - MAX_SAMPLES); st.deadBytes += 120; }
    const line = JSON.stringify(s);
    st.buffer.push(line);
    st.liveBytes += line.length;
    added++;
  }
  if (added && !st.flushTimer) { st.flushTimer = setTimeout(() => flushStore(st), FLUSH_MS); st.flushTimer.unref?.(); }
  if (st.deadBytes > COMPACT_DEAD_BYTES && st.deadBytes > st.liveBytes) compactStore(st, now);
  return added;
}

export function getStoredPlanLimitSamples(now = Date.now()): PlanLimitSample[] {
  const cutoff = now - SAMPLE_MAX_AGE_MS;
  return [...getStore().samples.values()].flatMap(list => list.filter(s => s.t >= cutoff));
}

export function getCachedPlanLimitRates(): PlanLimitRate[] { return getStore().rates ?? []; }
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

function isNewEpoch(prev: PlanLimitSample, next: PlanLimitSample, sliding: boolean): boolean {
  return (prev.r != null && next.r != null && next.r - prev.r > RESET_SHIFT_MS)
    || (prev.r != null && next.t > prev.r + 60_000)
    || (!sliding && next.u < prev.u - RESET_CREDIT_DROP);
}

export function calibrateLimit(
  rawSamples: readonly PlanLimitSample[],
  spendInRange: (fromMs: number, toMs: number) => number,
  { sliding, now }: { sliding: boolean; now: number },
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
      if (sliding && cur.t - anchor.t > MAX_SLIDING_SPAN_MS && anchor.u > 0.001) { anchor = cur; continue; }
      const du = cur.u - anchor.u;
      if (!sliding && du < -0.015) { anchor = cur; continue; }
      if (du < minStep) continue;
      if (cur.online !== false && anchor.online !== false) {
        const spend = spendInRange(anchor.t, cur.t);
        const budget = spend > 0.001 ? spend / du : 0;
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
      totalDelta, needDelta, scaled: false, scale: 1,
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
    isPrivateAggregate?: boolean; spendUsd: number; handoverSpendUsd: number; calls: number;
  }[] = [];
  for (const slice of slices) {
    for (const sess of Array.isArray(slice.sessions) ? slice.sessions : []) {
      let spendUsd = 0, handoverSpendUsd = 0, calls = 0;
      for (const m of Array.isArray(sess.models) ? sess.models : []) {
        if (!isRecord(m.slots) || !modelMatchesWeeklyLimit(m.provider, m.model, limitId, siblingLimitIds)) continue;
        const s = sumSlotsInRange(m.slots, windowStart, now);
        spendUsd += s.cost; handoverSpendUsd += s.rolloverCost; calls += s.calls;
      }
      if (spendUsd > 0 || calls > 0) {
        rawRows.push({
          id: sess.id, name: sess.name, hostId: slice.hostId, hostLabel: slice.hostLabel,
          harnessId: sess.harnessId, isBot: sess.isBot,
          ...(sess.isPrivateAggregate ? { isPrivateAggregate: true } : {}),
          spendUsd, handoverSpendUsd, calls: Math.round(calls),
        });
      }
    }
  }
  rawRows.sort((a, b) => b.spendUsd - a.spendUsd || b.calls - a.calls);
  const observedSpendUsd = rawRows.reduce((s, r) => s + r.spendUsd, 0);
  const k = input.calibration.fractionPerUsd;
  let scale = 1, scaled = false, attributedFraction: number | null = null, externalFraction: number | null = null;
  if (k != null) {
    const rawTotal = observedSpendUsd * k;
    if (rawTotal > usedFraction && rawTotal > 0) { scale = usedFraction / rawTotal; scaled = true; }
    attributedFraction = Math.min(usedFraction, rawTotal * scale);
    externalFraction = Math.max(0, usedFraction - attributedFraction);
  }
  const toRow = (r: typeof rawRows[number]): PlanLimitRow => ({
    ...r, shareOfObserved: observedSpendUsd > 0 ? r.spendUsd / observedSpendUsd : 0,
    estFraction: k != null ? r.spendUsd * k * scale : null,
    handoverFraction: k != null && r.handoverSpendUsd > 0 ? r.handoverSpendUsd * k * scale : null,
  });
  const rest = rawRows.slice(MAX_ROWS);
  const restSpend = rest.reduce((s, r) => s + r.spendUsd, 0);
  return {
    account: input.account, provider, limitId, label: input.label, planType: input.planType,
    sliding: input.sliding, usedFraction, resetsAt: input.resetsAt, sampledAt: input.sampledAt, windowStart,
    calibration: { ...input.calibration, scaled, scale }, observedSpendUsd, attributedFraction, externalFraction,
    rows: rawRows.slice(0, MAX_ROWS).map(toRow),
    otherRow: rest.length ? { count: rest.length, spendUsd: restSpend, shareOfObserved: observedSpendUsd > 0 ? restSpend / observedSpendUsd : 0, estFraction: k != null ? restSpend * k * scale : null } : null,
  };
}

export function computePlanLimits(input: {
  slices: readonly HostPlanLimitSlice[]; samples: readonly PlanLimitSample[];
  now?: number; unattributedHosts?: readonly UnattributedHost[]; persistRates?: boolean;
}): PlanLimitsReport {
  const now = finite(input.now) ? input.now : Date.now();
  const byKey = new Map<string, PlanLimitSample[]>();
  for (const raw of [...input.samples, ...input.slices.flatMap(s => Array.isArray(s.samples) ? s.samples : [])]) {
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
    const sliding = latest.provider === 'google-antigravity';
    const siblingLimitIds = limitIdsByProvider.get(latest.provider) ?? [];
    const spendInRange = (fromMs: number, toMs: number) => {
      let sum = 0;
      for (const slice of input.slices) for (const sess of Array.isArray(slice.sessions) ? slice.sessions : []) {
        for (const m of Array.isArray(sess.models) ? sess.models : []) {
          if (isRecord(m.slots) && modelMatchesWeeklyLimit(m.provider, m.model, latest.limitId, siblingLimitIds)) sum += sumSlotsInRange(m.slots, fromMs, toMs).cost;
        }
      }
      return sum;
    };
    const { calibration, currentEpochStart } = calibrateLimit(list, spendInRange, { sliding, now });
    const planType = [...list].reverse().find(s => s.plan)?.plan ?? null;
    windows.push(attributeWindow({
      account: latest.account, provider: latest.provider, limitId: latest.limitId, label: latest.label, planType,
      sliding, usedFraction: latest.u, resetsAt: latest.r, sampledAt: latest.t, windowStart: currentEpochStart,
      now, calibration, slices: input.slices, siblingLimitIds,
    }));
    rates.push({
      account: latest.account, provider: latest.provider, limitId: latest.limitId, label: latest.label,
      fractionPerUsd: calibration.fractionPerUsd, usdPerPercent: calibration.usdPerPercent,
      intervals: calibration.intervals, totalDelta: calibration.totalDelta,
      resetsAt: latest.r, usedFraction: latest.u, calibrated: calibration.status === 'calibrated',
    });
  }
  windows.sort((a, b) => a.provider.localeCompare(b.provider) || a.limitId.localeCompare(b.limitId));
  rates.sort((a, b) => a.provider.localeCompare(b.provider) || a.limitId.localeCompare(b.limitId));
  if (input.persistRates) {
    const st = getStore();
    st.rates = rates;
    try { replaceFile(st.ratesFile, JSON.stringify(rates) + '\n', 0o600); } catch {}
  }
  return { generatedAt: now, indexing: input.slices.some(s => s.indexing), windows, rates, unattributedHosts: [...(input.unattributedHosts ?? [])] };
}

export function estimateSessionPlanLimits(
  models: readonly { provider: string; model: string; totalCostUsd: number; currentWeekCostUsd: number; handoverCostUsd: number }[],
  turns: number,
  rates: readonly PlanLimitRate[] = getCachedPlanLimitRates(),
): SessionPlanLimitEntry[] | null {
  if (!rates.length || !models.length) return null;
  const byProvider = new Map<PlanProvider, string[]>();
  for (const r of rates) (byProvider.get(r.provider) || (byProvider.set(r.provider, []), byProvider.get(r.provider)!)).push(r.limitId);
  const out: SessionPlanLimitEntry[] = [];
  for (const rate of rates) {
    const siblings = byProvider.get(rate.provider) ?? [];
    let totalCost = 0, weekCost = 0, handoverCost = 0, matched = false;
    for (const m of models) {
      if (!modelMatchesWeeklyLimit(m.provider, m.model, rate.limitId, siblings)) continue;
      matched = true; totalCost += m.totalCostUsd; weekCost += m.currentWeekCostUsd; handoverCost += m.handoverCostUsd;
    }
    if (!matched) continue;
    const k = rate.fractionPerUsd;
    out.push({
      provider: rate.provider, limitId: rate.limitId, label: rate.label, calibrated: rate.calibrated && k != null,
      estimatedFraction: k != null ? totalCost * k : null, currentWeekFraction: k != null ? weekCost * k : null,
      handoverFraction: k != null && handoverCost > 0 ? handoverCost * k : null,
      avgTurnFraction: k != null && turns > 0 ? (totalCost * k) / turns : null, usdPerPercent: rate.usdPerPercent,
    });
  }
  return out.length ? out : null;
}

/** 15-min background usage poller: runs ONLY while a session is working, with no overlap. */
export function createPlanLimitsPoller(ports: {
  intervalMs?: number; hasLocalWorking(): boolean;
  collectRemoteSlices(): Promise<{ slices: HostPlanLimitSlice[]; allOnline: boolean }>;
  buildLocalSlice(): HostPlanLimitSlice;
  pollUsageHarnesses(staleProviders: ReadonlySet<PlanProvider>): Promise<PlanLimitSample[]>;
  now?: () => number; log?: (message: string) => void;
}) {
  const intervalMs = ports.intervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const now = ports.now ?? (() => Date.now());
  let timer: NodeJS.Timeout | null = null;
  let inFlight: Promise<boolean> | null = null;
  let stopped = false;
  async function tick(): Promise<boolean> {
    if (stopped || inFlight) return false;
    inFlight = (async () => {
      try {
        const localWorking = ports.hasLocalWorking();
        const remote = await ports.collectRemoteSlices();
        if (!localWorking && !remote.slices.some(s => s.working)) return false;
        const ts = now();
        const peerSamples = remote.slices.flatMap(s => s.samples);
        if (peerSamples.length) recordPlanLimitSamples(peerSamples, ts);
        const existing = getStoredPlanLimitSamples(ts);
        const stale = new Set<PlanProvider>();
        for (const p of ['anthropic', 'openai-codex', 'google-antigravity'] as const) {
          const newest = existing.filter(s => s.provider === p).reduce((m, s) => Math.max(m, s.t), 0);
          if (ts - newest >= FRESH_SAMPLE_SKIP_MS) stale.add(p);
        }
        if (stale.size) {
          const fresh = await ports.pollUsageHarnesses(stale);
          recordPlanLimitSamples(remote.allOnline ? fresh : fresh.map(s => ({ ...s, online: false })), now());
        }
        computePlanLimits({ slices: [ports.buildLocalSlice(), ...remote.slices], samples: getStoredPlanLimitSamples(now()), now: now(), persistRates: true });
        return true;
      } catch (error) {
        ports.log?.(`plan-limits poll failed: ${error instanceof Error ? error.message : String(error)}`);
        return false;
      } finally { inFlight = null; }
    })();
    return inFlight;
  }
  return {
    start() { if (!stopped && !timer) { timer = setInterval(() => { void tick(); }, intervalMs); timer.unref?.(); } },
    stop() { stopped = true; if (timer) { clearTimeout(timer); timer = null; } flushPlanLimits(); },
    tick,
    isRunning: () => inFlight !== null,
  };
}
