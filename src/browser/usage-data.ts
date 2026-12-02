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
        return [{ label: limit.label, windowLabel: text(limit.windowLabel), usedFraction: limit.usedFraction, resetsAt: finite(limit.resetsAt) ? limit.resetsAt : null }];
      }) : [], resetCredits: record(report.resetCredits) ? {
        availableCount: finite(credits.availableCount) ? credits.availableCount : null,
        credits: Array.isArray(credits.credits) ? credits.credits.flatMap((credit: unknown) => record(credit) ? [{
          title: text(credit.title) || null, expiresAt: finite(credit.expiresAt) ? credit.expiresAt : null,
          remainingCount: finite(credit.remainingCount) && credit.remainingCount > 0 ? credit.remainingCount : 1,
        }] : []) : [],
      } : null }];
    }) : [] }];
  }) };
}
