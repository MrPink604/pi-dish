import type { Costs, Tokens, UsageBot, UsageBotModel, UsageBotTotals, UsageBucket, UsageDay, UsageGroup, UsageSummary, UsageLimitEntry } from './shared-helper-types';
import { record, finite, text, count } from '../core/helper-values';
import { USAGE_MERGE_COST_KEYS, USAGE_MERGE_TOKEN_KEYS } from './helper-usage';
const object = (value: unknown): Record<string, unknown> => record(value) ? value : {};
function costs(value: unknown): Costs { const row = object(value); return Object.fromEntries(USAGE_MERGE_COST_KEYS.map(key => [key, finite(row[key]) ? row[key] : null])); }
function counts(value: unknown) { const row = object(value); return Object.fromEntries(USAGE_MERGE_COST_KEYS.map(key => [key, count(row[key])])); }
function tokens(value: unknown): Tokens { const row = object(value); return Object.fromEntries(USAGE_MERGE_TOKEN_KEYS.map(key => [key, count(row[key])])); }
const stringList = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const list = value.filter((item): item is string => typeof item === 'string' && item.length > 0);
  return list.length ? list : undefined;
};
function bucket(value: unknown): UsageBucket {
  const row = object(value);
  return {
    tokens: tokens(row.tokens), costs: costs(row.costs), costUnavailable: counts(row.costUnavailable), calls: count(row.calls),
    measured: count(row.measured), durationMs: count(row.durationMs), slowestMs: count(row.slowestMs),
    genOutput: count(row.genOutput), genMs: count(row.genMs),
    ttftCount: count(row.ttftCount), ttftMs: count(row.ttftMs), slowestTtftMs: count(row.slowestTtftMs),
    streamOutput: count(row.streamOutput), streamMs: count(row.streamMs), fastCalls: count(row.fastCalls),
    priced: row.priced === true, unpricedCalls: count(row.unpricedCalls),
  };
}
function botModels(value: unknown): UsageBotModel[] {
  return Array.isArray(value) ? value.flatMap((model: unknown) => record(model) && typeof model.ref === 'string'
    ? [{ ...bucket(model), calls: count(model.calls), ref: model.ref, provider: text(model.provider), model: text(model.model) }] : []) : [];
}
export function decodeUsageSummary(value: unknown, host: { hostId: string | null; label: string }): UsageSummary {
  if (!record(value)) throw new Error('Invalid usage summary');
  const groups = object(value.groups);
  const decodeGroups = (value: unknown, kind: 'providers' | 'models' | 'workspaces' | 'sessions'): UsageGroup[] => Array.isArray(value) ? value.flatMap((row: unknown) => {
    if (!record(row) || (kind === 'sessions' ? typeof row.id !== 'string' : typeof row.key !== 'string')) return [];
    const apis = stringList(row.apis), models = stringList(row.models), modelCount = count(row.modelCount);
    return [{
      ...bucket(row), key: text(row.key), id: text(row.id), name: text(row.name), workspace: text(row.workspace),
      provider: text(row.provider), model: text(row.model),
      ...(apis ? { apis } : {}), ...(models ? { models } : {}), ...(modelCount ? { modelCount } : {}),
      ...(kind === 'models' || kind === 'providers' ? {} : { host: host.hostId, hostLabel: host.label }),
    }];
  }) : [];
  // A host separates its bots only when it sends both the exact totals and the listed rows.
  const separated = Array.isArray(groups.bots) && record(value.botTotals);
  const bots: UsageBot[] | undefined = separated && Array.isArray(groups.bots) ? groups.bots.flatMap((row: unknown) => {
    if (!record(row) || typeof row.id !== 'string') return [];
    return [{ ...bucket(row), calls: count(row.calls), id: row.id, name: text(row.name) || row.id, models: botModels(row.models), host: host.hostId, hostLabel: host.label }];
  }) : undefined;
  const totalsRow = object(value.botTotals);
  const botTotals: UsageBotTotals | undefined = separated
    ? { ...bucket(totalsRow), calls: count(totalsRow.calls), botCount: count(totalsRow.botCount), models: botModels(totalsRow.models) } : undefined;
  const daily: UsageDay[] = Array.isArray(value.daily) ? value.daily.flatMap((row: unknown) => {
    if (!record(row) || typeof row.day !== 'string') return [];
    return [{ ...bucket(row), day: row.day, days: count(row.days) || 1, models: Array.isArray(row.models) ? row.models.flatMap((model: unknown) => {
      if (!record(model) || typeof model.ref !== 'string') return [];
      return [{ ref: model.ref, provider: text(model.provider), model: text(model.model), calls: count(model.calls), cost: finite(model.cost) ? model.cost : null,
        tokens: tokens(model.tokens), costUnavailable: counts(model.costUnavailable) }];
    }) : [] }];
  }) : [];
  return { range: text(value.range), sort: text(value.sort), models: Array.isArray(value.models) ? value.models.filter((value): value is string => typeof value === 'string') : null,
    totals: bucket(value.totals), groups: { providers: decodeGroups(groups.providers, 'providers'), models: decodeGroups(groups.models, 'models'), workspaces: decodeGroups(groups.workspaces, 'workspaces'), sessions: decodeGroups(groups.sessions, 'sessions'), ...(bots ? { bots } : {}) }, daily,
    ...(botTotals ? { botTotals } : {}), botsSeparated: separated,
    headlineCosts: Object.fromEntries(Object.entries(object(value.headlineCosts)).map(([key, value]) => [key, finite(value) ? value : null])),
    headlineCostsByBucket: Object.fromEntries(Object.entries(object(value.headlineCostsByBucket)).map(([key, value]) => [key, costs(value)])),
    headlineCostUnavailable: Object.fromEntries(Object.entries(object(value.headlineCostUnavailable)).map(([key, value]) => [key, count(value)])),
    unpricedModelCalls: count(value.unpricedModelCalls), indexing: value.indexing === true, discoveryTruncated: value.discoveryTruncated === true, discoverySkipped: count(value.discoverySkipped),
    monthlyBudgetUsd: finite(value.monthlyBudgetUsd) ? value.monthlyBudgetUsd : null };
}
export function decodeUsageLimits(value: unknown): NonNullable<UsageLimitEntry['payload']> {
  if (!record(value) || !Array.isArray(value.harnesses)) return { harnesses: [] };
  return { harnesses: value.harnesses.flatMap((harness: unknown) => {
    if (!record(harness)) return [];
    return [{ harness: text(harness.harness), label: text(harness.label), error: text(harness.error), reports: Array.isArray(harness.reports) ? harness.reports.flatMap((report: unknown) => {
      if (!record(report) || typeof report.provider !== 'string') return [];
      const credits = object(report.resetCredits);
      return [{ provider: report.provider, planType: text(report.planType), fetchedAt: count(report.fetchedAt), limits: Array.isArray(report.limits) ? report.limits.flatMap((limit: unknown) => {
        if (!record(limit) || typeof limit.label !== 'string' || !finite(limit.usedFraction)) return [];
        const id = typeof limit.id === 'string' && limit.id ? limit.id : undefined;
        return [{ ...(id ? { id } : {}), label: limit.label, windowLabel: text(limit.windowLabel), usedFraction: limit.usedFraction, resetsAt: finite(limit.resetsAt) ? limit.resetsAt : null }];
      }) : [], resetCredits: record(report.resetCredits) ? {
        availableCount: finite(credits.availableCount) ? credits.availableCount : null,
        credits: Array.isArray(credits.credits) ? credits.credits.flatMap((credit: unknown) => record(credit) ? [{
          title: text(credit.title) || null, expiresAt: finite(credit.expiresAt) ? credit.expiresAt : null,
          remainingCount: finite(credit.remainingCount) && credit.remainingCount > 0 ? credit.remainingCount : 1,
        }] : []) : [],
      } : null }];
    }) : [], accountsWithoutUsage: Array.isArray(harness.accountsWithoutUsage) ? harness.accountsWithoutUsage.filter((p: unknown): p is string => typeof p === 'string' && p !== '') : [] }];
  }) };
}

export interface PlanLimitRowView {
  readonly id: string; readonly name: string; readonly hostId: string; readonly hostLabel: string;
  readonly harnessId: string; readonly isBot: boolean; readonly isPrivateAggregate?: boolean;
  readonly spendUsd: number; readonly shareOfObserved: number; readonly estFraction: number | null;
  readonly handoverSpendUsd: number; readonly handoverFraction: number | null; readonly calls: number;
  /** Standard-rate $ of Fast/Ultrafast turns; 0 from older servers. */
  readonly fastSpendUsd: number;
}
export interface PlanLimitWindowView {
  readonly account: string; readonly provider: string; readonly limitId: string; readonly label: string;
  readonly planType: string | null; readonly sliding: boolean; readonly usedFraction: number;
  readonly resetsAt: number | null; readonly sampledAt: number;
  readonly calibration: {
    readonly status: 'calibrated' | 'learning'; readonly fractionPerUsd: number | null; readonly usdPerPercent: number | null;
    readonly intervals: number; readonly needIntervals: number; readonly scaled: boolean;
    /** Learning restarted at this time (a user reset); older ticks are not fitted. */
    readonly resetAt: number | null;
  };
  readonly observedSpendUsd: number; readonly attributedFraction: number | null; readonly externalFraction: number | null;
  readonly rows: readonly PlanLimitRowView[];
  readonly otherRow: { readonly count: number; readonly spendUsd: number; readonly shareOfObserved: number; readonly estFraction: number | null; readonly fastSpendUsd: number } | null;
  /** Standard-rate $ per 1% for Fast/Ultrafast turns; null when absent (older server or no such spend). */
  readonly fastUsdPerPercent: number | null;
}
export interface PlanLimitRateView {
  readonly provider: string; readonly limitId: string; readonly label: string;
  readonly fractionPerUsd: number | null; readonly usdPerPercent: number | null;
  readonly usedFraction: number | null; readonly calibrated: boolean;
}
export interface SessionPlanModelSpendView {
  readonly provider: string; readonly model: string; readonly totalCostUsd: number;
  readonly currentWeekCostUsd: number; readonly handoverCostUsd: number;
  readonly currentWeekHandoverCostUsd: number;
  /** Allowance-equivalent $ (Fast/Ultrafast turns scaled), what rates apply to. */
  readonly totalQuotaCostUsd: number; readonly currentWeekQuotaCostUsd: number;
}
export interface SessionPlanLimitEstimateView {
  readonly provider: string; readonly limitId: string; readonly label: string; readonly calibrated: boolean;
  readonly estimatedFraction: number | null; readonly currentWeekFraction: number | null;
  readonly handoverFraction: number | null; readonly avgTurnFraction: number | null; readonly usdPerPercent: number | null;
}
export interface UnattributedHostView { readonly hostId: string; readonly label: string; readonly reason: 'sleeping' | 'offline' | 'unsupported' }
export interface PlanLimitsView {
  readonly generatedAt: number; readonly indexing: boolean;
  readonly windows: readonly PlanLimitWindowView[]; readonly rates: readonly PlanLimitRateView[];
  readonly unattributedHosts: readonly UnattributedHostView[];
}

const NON_WEEKLY_RE = /(?:^|[:_\s-])(5h|five_hour|5\s*hours?|1d|daily|1mo|monthly)(?:$|[:_\s-])/i;
const WEEKLY_RE = /(?:^|[:_\s-])(7d|seven_day|weekly|1w|7\s*days?)(?:$|[:_\s-])/i;
export function canonicalPlanProviderView(provider: unknown): string | null {
  if (typeof provider !== 'string') return null;
  const p = provider.trim().toLowerCase();
  return p === 'anthropic' || p === 'claude-code' ? 'anthropic' : (p === 'openai-codex' || p === 'google-antigravity' ? p : null);
}
export function isWeeklyLimitView(limit: { id?: string; label?: string; windowLabel?: string }): boolean {
  const fields = [limit.id, limit.windowLabel, limit.label].filter((v): v is string => typeof v === 'string' && v.length > 0);
  return !fields.some(f => NON_WEEKLY_RE.test(f)) && fields.some(f => WEEKLY_RE.test(f) || f.toLowerCase().includes(':7d'));
}
export function formatPlanLimitPct(fraction: number): string {
  const pct = Math.max(0, fraction * 100);
  return pct === 0 ? '~0%' : pct < 0.005 ? '<0.01%' : `~${pct.toFixed(pct >= 10 ? 1 : 2)}%`;
}
export function formatHandoverPct(fraction: number): string {
  const pct = Math.max(0, fraction * 100);
  return pct < 0.05 ? '<0.1%' : `${pct.toFixed(1)}%`;
}

export function decodePlanLimits(value: unknown): PlanLimitsView | null {
  if (!record(value) || !Array.isArray(value.windows)) return null;
  const num = (v: unknown) => finite(v) ? v : null;
  const windows: PlanLimitWindowView[] = value.windows.flatMap((raw: unknown): PlanLimitWindowView[] => {
    if (!record(raw) || typeof raw.provider !== 'string' || typeof raw.limitId !== 'string' || !finite(raw.usedFraction)) return [];
    const cal = object(raw.calibration), other = record(raw.otherRow) ? raw.otherRow : null;
    const rows: PlanLimitRowView[] = Array.isArray(raw.rows) ? raw.rows.flatMap((row: unknown): PlanLimitRowView[] => {
      if (!record(row) || typeof row.id !== 'string' || !finite(row.spendUsd)) return [];
      return [{
        id: row.id, name: text(row.name) || row.id, hostId: text(row.hostId), hostLabel: text(row.hostLabel),
        harnessId: text(row.harnessId), isBot: row.isBot === true, ...(row.isPrivateAggregate === true ? { isPrivateAggregate: true } : {}),
        spendUsd: row.spendUsd, shareOfObserved: finite(row.shareOfObserved) ? row.shareOfObserved : 0,
        estFraction: num(row.estFraction), handoverSpendUsd: finite(row.handoverSpendUsd) ? row.handoverSpendUsd : 0,
        handoverFraction: num(row.handoverFraction), calls: count(row.calls),
        fastSpendUsd: finite(row.fastSpendUsd) && row.fastSpendUsd > 0 ? row.fastSpendUsd : 0,
      }];
    }) : [];
    return [{
      account: text(raw.account) || 'default', provider: raw.provider, limitId: raw.limitId, label: text(raw.label) || raw.limitId,
      planType: text(raw.planType) || null, sliding: raw.sliding === true, usedFraction: raw.usedFraction,
      resetsAt: num(raw.resetsAt), sampledAt: count(raw.sampledAt),
      calibration: { status: cal.status === 'calibrated' ? 'calibrated' : 'learning', fractionPerUsd: num(cal.fractionPerUsd), usdPerPercent: num(cal.usdPerPercent), intervals: count(cal.intervals), needIntervals: count(cal.needIntervals) || 5, scaled: cal.scaled === true, resetAt: finite(cal.resetAt) && cal.resetAt > 0 ? cal.resetAt : null },
      observedSpendUsd: finite(raw.observedSpendUsd) ? raw.observedSpendUsd : 0,
      attributedFraction: num(raw.attributedFraction), externalFraction: num(raw.externalFraction), rows,
      otherRow: other && finite(other.spendUsd) ? { count: count(other.count), spendUsd: other.spendUsd, shareOfObserved: finite(other.shareOfObserved) ? other.shareOfObserved : 0, estFraction: num(other.estFraction), fastSpendUsd: finite(other.fastSpendUsd) && other.fastSpendUsd > 0 ? other.fastSpendUsd : 0 } : null,
      fastUsdPerPercent: finite(raw.fastUsdPerPercent) && raw.fastUsdPerPercent > 0 ? raw.fastUsdPerPercent : null,
    }];
  });
  const rates: PlanLimitRateView[] = Array.isArray(value.rates) ? value.rates.flatMap((raw: unknown): PlanLimitRateView[] =>
    record(raw) && typeof raw.provider === 'string' && typeof raw.limitId === 'string'
      ? [{ provider: raw.provider, limitId: raw.limitId, label: text(raw.label) || raw.limitId, fractionPerUsd: num(raw.fractionPerUsd), usdPerPercent: num(raw.usdPerPercent), usedFraction: num(raw.usedFraction), calibrated: raw.calibrated === true }] : []) : [];
  const unattributedHosts: UnattributedHostView[] = Array.isArray(value.unattributedHosts) ? value.unattributedHosts.flatMap((raw: unknown): UnattributedHostView[] =>
    record(raw) && typeof raw.label === 'string' && raw.label
      ? [{ hostId: text(raw.hostId), label: raw.label, reason: raw.reason === 'sleeping' || raw.reason === 'unsupported' ? raw.reason : 'offline' }] : []) : [];
  return { generatedAt: count(value.generatedAt), indexing: value.indexing === true, windows, rates, unattributedHosts };
}

function rateMatchesModel(rate: PlanLimitRateView, siblings: readonly string[], provider: string, model: unknown): boolean {
  const canon = canonicalPlanProviderView(provider);
  if (!canon || rate.provider !== canon) return false;
  const id = rate.limitId.toLowerCase();
  const m = typeof model === 'string' ? model.toLowerCase() : '';
  if (canon === 'anthropic') {
    if (!id.startsWith('anthropic:7d:')) return true;
    const q = id.slice('anthropic:7d:'.length);
    return m.includes(q === 'oi' || q === 'overage_included' ? 'fable' : q);
  }
  const tag = canon === 'openai-codex' ? 'spark' : 'argon';
  return id.includes(tag) ? m.includes(tag) : (siblings.some(s => s.includes(tag)) ? !m.includes(tag) : true);
}

export function estimateSessionPlanLimitsFromRates(
  models: readonly SessionPlanModelSpendView[],
  turns: number,
  rates: readonly PlanLimitRateView[],
): SessionPlanLimitEstimateView[] | null {
  if (!models.length || !rates.length) return null;
  const byProvider = new Map<string, string[]>();
  for (const r of rates) (byProvider.get(r.provider) || (byProvider.set(r.provider, []), byProvider.get(r.provider)!)).push(r.limitId.toLowerCase());
  const out: SessionPlanLimitEstimateView[] = [];
  for (const rate of rates) {
    const siblings = byProvider.get(rate.provider) ?? [];
    let totalCost = 0, weekCost = 0, weekHandover = 0, matched = false;
    for (const m of models) {
      if (!rateMatchesModel(rate, siblings, m.provider, m.model)) continue;
      matched = true;
      totalCost += m.totalQuotaCostUsd;
      weekCost += m.currentWeekQuotaCostUsd;
      weekHandover += m.currentWeekHandoverCostUsd;
    }
    if (!matched) continue;
    const k = rate.fractionPerUsd;
    const rawWeek = k != null ? weekCost * k : null;
    const currentWeekFraction = rawWeek != null
      ? (rate.usedFraction != null ? Math.min(rate.usedFraction, rawWeek) : rawWeek)
      : null;
    const rawHandover = k != null && weekHandover > 0 ? weekHandover * k : null;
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

export function formatCostPlanLimits(rates: readonly PlanLimitRateView[], provider: unknown, model: unknown, costUsd: number | null | undefined): string | null {
  const canon = canonicalPlanProviderView(provider);
  const provRates = canon ? rates.filter(r => r.provider === canon) : [];
  if (!provRates.length) return null;
  const siblings = provRates.map(r => r.limitId.toLowerCase());
  const parts = provRates.filter(r => rateMatchesModel(r, siblings, canon!, model)).flatMap(r => r.calibrated && r.fractionPerUsd != null && finite(costUsd) && costUsd >= 0
    ? [`${formatPlanLimitPct(costUsd * r.fractionPerUsd)} of ${r.label}`]
    : (!r.calibrated ? [`${r.label}: learning…`] : []));
  return parts.length ? parts.join(' · ') : null;
}
