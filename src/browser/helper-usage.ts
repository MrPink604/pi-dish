import type { CostKey, TokenKey, Costs, UsageBucket, MergedUsage, MergedUsageModel, UsageDay, UsageGroup, UsageSummary, HostUsageSummary, UsageLimitEntry, HostUsageLimit, UsageResetCredit, UsageBot, UsageBotModel } from './shared-helper-types';
import { finite } from '../core/helper-values';
import { escapeHtml } from '../core/helper-format';
import { USAGE_COST_KEYS, addUsage, addUsageTokens, addUsageCosts, addUsageUnavailable, addUsageCount, addKnownUsageCost, compareUsageBuckets, compareUsageModels } from '../core/helper-usage-math';
import { canonicalPlanProviderView, formatHandoverPct, formatPlanLimitPct, isWeeklyLimitView, type PlanLimitsView, type PlanLimitWindowView, type UnattributedHostView } from './usage-data';
export { addUsage as addMergedUsage, usageDisplayTokens, compareUsageBuckets, USAGE_COST_KEYS as USAGE_MERGE_COST_KEYS, USAGE_TOKEN_KEYS as USAGE_MERGE_TOKEN_KEYS } from '../core/helper-usage-math';

// costUnavailable counts calls omitted from the cost subtotal; the renderer
// marks those partial estimates rather than presenting them as complete or free.
/**
 * Coalesce a burst of healthy fan-out responses into one complete render.
 * If a peer is genuinely slow, the delayed call still publishes the useful
 * partial result; the final settlement always renders synchronously.
 */
export function createFanoutRenderQueue(states: readonly string[], render: () => void, delayMs = 100) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const queue = () => {
    if (disposed) return;
    clearTimeout(timer);
    if (states.every(state => state !== 'pending')) render();
    else timer = setTimeout(render, delayMs);
  };
  return Object.assign(queue, { dispose() { disposed = true; clearTimeout(timer); } });
}


export function emptyTokens(): Record<TokenKey, number> { return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 }; }


export function emptyCosts(): Record<CostKey, number> { return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }; }


export function emptyMergedUsage(): MergedUsage {
  return {
    tokens: emptyTokens(),
    costs: emptyCosts(),
    costUnavailable: emptyCosts(),
    calls: 0, measured: 0, durationMs: 0, slowestMs: 0,
  };
}


export function pricedUsageFields<T extends UsageBucket>(bucket: T) {
  bucket.unpricedCalls = bucket.costUnavailable?.total || 0;
  bucket.priced = !bucket.unpricedCalls;
  return bucket;
}


/** Known spend that cannot be assigned to a component. Older session entries
 * may record only cost.total; mixed-version fleet payloads can do the same.
 * Returning the remainder keeps bucket charts and shares equal to the total. */
export function usageUnattributedCost(costs?: Costs | null) {
  if (!finite(costs?.total)) return 0;
  const attributed = (['input', 'output', 'cacheRead', 'cacheWrite'] as const)
    .reduce((sum, key) => sum + (finite(costs[key]) ? costs[key] : 0), 0);
  return Math.max(0, costs.total - attributed);
}

/**
 * Workspace paths and session ids are only unique within a host; model refs
 * merge across hosts. A single payload passes through untouched.
 * Accepted approximation: each host truncates groups to its top 20, so the
 * merged tail may under-count; totals and daily series are exact.
 */
export function mergeUsageSummaries(list?: readonly (UsageSummary | HostUsageSummary)[] | null) {
  const items: readonly (UsageSummary | HostUsageSummary)[] = Array.isArray(list) ? list : [];
  const entries: HostUsageSummary[] = items
    .map(item => (item && typeof item === 'object' && 'summary' in item && item.summary ? item : { summary: item }))
    .filter((item): item is HostUsageSummary => !!item.summary && typeof item.summary === 'object');
  if (!entries.length) return null;
  if (entries.length === 1) return entries[0].summary;

  const first = entries[0].summary;
  const sort = first.sort === 'tokens' ? 'tokens' : 'cost';
  const totals = emptyMergedUsage();
  let unpricedModelCalls = 0;
  const headlineKeys = new Set<string>();
  const headlineCosts: Record<string, number> = Object.create(null), headlineCostUnavailable: Record<string, number> = Object.create(null);
  const headlineCostsByBucket: Record<string, Record<CostKey, number>> = Object.create(null);
  const days = new Map<string, { bucket: MergedUsage; models: Map<string, MergedUsageModel> }>();          // day -> { bucket, models: Map(ref -> row) }
  const providers = new Map<string, UsageGroup & MergedUsage & { _apis: Set<string>; _models: Set<string> }>(); // provider -> bucket
  const models = new Map<string, UsageGroup & MergedUsage & { _apis: Set<string> }>();        // ref -> bucket
  const workspaces = new Map<string, UsageGroup & MergedUsage>();    // host + cwd -> bucket
  const sessionRows = new Map<string, UsageGroup & MergedUsage>();   // host + id -> row
  let indexing = false, discoveryTruncated = false, discoverySkipped = 0;
  // Bots live on one host each. Exact totals merge from each host's own pre-cap totals, never from listed rows;
  // a host whose server predates bot usage sends none (its bots stay among sessions).
  let bots: UsageBot[] | null = null, botTotals: (MergedUsage & { botCount: number }) | null = null;
  const botModels = new Map<string, MergedUsage & UsageBotModel>();
  let botsSeparated = true;
  let monthlyBudgetUsd: number | null = null;

  for (const { summary, hostId = null, hostLabel = null } of entries) {
    addUsage(totals, summary.totals);
    unpricedModelCalls += summary.unpricedModelCalls || 0;
    for (const [key, value] of Object.entries(summary.headlineCosts || {})) {
      headlineKeys.add(key);
      headlineCostUnavailable[key] = addUsageCount(headlineCostUnavailable[key], summary.headlineCostUnavailable?.[key]);
      if (finite(value)) {
        headlineCosts[key] = addKnownUsageCost(headlineCosts[key], value);
      }
    }
    for (const [key, costs] of Object.entries(summary.headlineCostsByBucket || {})) {
      headlineKeys.add(key);
      const row = headlineCostsByBucket[key] ||
        (headlineCostsByBucket[key] = emptyCosts());
      for (const k of USAGE_COST_KEYS) if (finite(costs?.[k])) row[k] += costs[k];
    }
    for (const day of summary.daily || []) {
      if (!day || !day.day) continue;
      let slot = days.get(day.day);
      if (!slot) { slot = { bucket: emptyMergedUsage(), models: new Map() }; days.set(day.day, slot); }
      addUsage(slot.bucket, day);
      for (const model of day.models || []) {
        if (!model || !model.ref) continue;
        let row = slot.models.get(model.ref);
        if (!row) {
          row = {
            ref: model.ref, provider: model.provider, model: model.model, calls: 0, cost: 0,
            costUnavailable: emptyCosts(),
            tokens: emptyTokens(),
          };
          slot.models.set(model.ref, row);
        }
        row.calls += model.calls || 0;
        addUsageTokens(row.tokens, model.tokens);
        for (const k of USAGE_COST_KEYS) row.costUnavailable[k] = addUsageCount(row.costUnavailable[k], model.costUnavailable?.[k]);
        row.cost = addKnownUsageCost(row.cost, model.cost);
      }
    }
    const hostProviders = summary.groups?.providers;
    if (hostProviders?.length) {
      for (const bucket of hostProviders) {
        if (!bucket || !bucket.key) continue;
        let row = providers.get(bucket.key);
        if (!row) {
          row = { key: bucket.key, provider: bucket.provider || bucket.key, ...emptyMergedUsage(), _apis: new Set(), _models: new Set() };
          providers.set(bucket.key, row);
        }
        addUsage(row, bucket);
        for (const api of bucket.apis || []) row._apis.add(api);
        for (const ref of bucket.models || []) row._models.add(ref);
      }
    }
    for (const bucket of summary.groups?.models || []) {
      if (!bucket || !bucket.key) continue;
      let row = models.get(bucket.key);
      if (!row) {
        row = { key: bucket.key, provider: bucket.provider, model: bucket.model, ...emptyMergedUsage(), _apis: new Set() };
        models.set(bucket.key, row);
      }
      addUsage(row, bucket);
      for (const api of bucket.apis || []) row._apis.add(api);
      if (!hostProviders?.length) {
        const pKey = bucket.provider || 'unknown';
        let prov = providers.get(pKey);
        if (!prov) {
          prov = { key: pKey, provider: pKey, ...emptyMergedUsage(), _apis: new Set(), _models: new Set() };
          providers.set(pKey, prov);
        }
        addUsage(prov, bucket);
        for (const api of bucket.apis || []) prov._apis.add(api);
        prov._models.add(bucket.key);
      }
    }
    for (const bucket of summary.groups?.workspaces || []) {
      if (!bucket || bucket.key == null) continue;
      // The same path on two machines is two workspaces - never fold them.
      const key = hostId + ' ' + bucket.key;
      let row = workspaces.get(key);
      if (!row) {
        row = { key: bucket.key, host: hostId, hostLabel, ...emptyMergedUsage() };
        workspaces.set(key, row);
      }
      addUsage(row, bucket);
    }
    for (const bucket of summary.groups?.sessions || []) {
      if (!bucket || bucket.id == null) continue;
      const key = hostId + ' ' + bucket.id;
      let row = sessionRows.get(key);
      if (!row) {
        row = { ...bucket, host: hostId, hostLabel, ...emptyMergedUsage() };
        sessionRows.set(key, row);
      }
      addUsage(row, bucket);
    }
    if (summary.groups?.bots) (bots ||= []).push(...summary.groups.bots);
    if (summary.botTotals) {
      botTotals ||= { ...emptyMergedUsage(), botCount: 0 };
      addUsage(botTotals, summary.botTotals);
      botTotals.botCount += summary.botTotals.botCount;
      for (const model of summary.botTotals.models) {
        let row = botModels.get(model.ref);
        if (!row) { row = { ...emptyMergedUsage(), ref: model.ref, provider: model.provider, model: model.model }; botModels.set(model.ref, row); }
        addUsage(row, model);
      }
    }
    if (!summary.botsSeparated) botsSeparated = false;
    if (summary.indexing) indexing = true;
    if (summary.discoveryTruncated) discoveryTruncated = true;
    discoverySkipped += Number(summary.discoverySkipped) || 0;
    if (monthlyBudgetUsd == null && summary.monthlyBudgetUsd != null) monthlyBudgetUsd = summary.monthlyBudgetUsd;
  }

  pricedUsageFields(totals);
  totals.unpricedCalls = unpricedModelCalls;
  const daily = [...days.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([day, slot]) => ({
      day,
      ...slot.bucket,
      models: [...slot.models.values()].sort(compareUsageModels),
    }));
  const rank = <T extends MergedUsage>(rows: T[]) => rows.map(pricedUsageFields)
    .sort((a, b) => compareUsageBuckets(a, b, sort)).slice(0, 20);

  const finalizeModels = [...models.values()].map(({ _apis, ...rest }) => ({
    ...rest,
    ...(_apis.size ? { apis: [..._apis].sort() } : {}),
  }));
  const finalizeProviders = [...providers.values()].map(({ _apis, _models, ...rest }) => ({
    ...rest,
    ...(_apis.size ? { apis: [..._apis].sort() } : {}),
    ...(_models.size ? { models: [..._models], modelCount: _models.size } : {}),
  }));

  return {
    range: first.range,
    sort: first.sort,
    models: first.models || null,
    totals,
    groups: {
      providers: rank(finalizeProviders),
      models: rank(finalizeModels),
      workspaces: rank([...workspaces.values()]),
      sessions: rank([...sessionRows.values()]),
      ...(bots ? { bots: bots.sort((a, b) => compareUsageBuckets(a, b, sort)).slice(0, 50) } : {}),
    },
    ...(botTotals ? { botTotals: { ...pricedUsageFields(botTotals), models: [...botModels.values()].map(pricedUsageFields).sort((a, b) => compareUsageBuckets(a, b, sort)) } } : {}),
    botsSeparated,
    headlineCosts: Object.fromEntries([...headlineKeys].map(k => [k, headlineCosts[k] ?? null])),
    headlineCostsByBucket: Object.fromEntries([...headlineKeys].map(k => [k, headlineCostsByBucket[k] || null])),
    headlineCostUnavailable: Object.fromEntries([...headlineKeys].map(k => [k, headlineCostUnavailable[k] || 0])),
    daily,
    unpricedModelCalls,
    indexing,
    discoveryTruncated,
    discoverySkipped,
    monthlyBudgetUsd,
  };
}

/**
 * Readable model name from a model id (provider stripped): drops
 * bedrock-style vendor prefixes ("us.anthropic."), trailing wire-format
 * versions ("-v1:0"), and trailing release-date stamps ("-20250929",
 * "-2024-11-20", "@20250219"). Display form only — keep the full ref in a
 * title attribute so nothing is hidden.
 */
export function shortModelName(model: unknown) {
  if (!model) return 'unknown';
  let name = String(model);
  const slash = name.lastIndexOf('/');
  if (slash >= 0) name = name.slice(slash + 1);
  name = name.replace(/^(?:[a-z]{2,3}\.)?(?:anthropic|amazon|meta|mistral|cohere|ai21|google|deepseek|qwen)\./, '');
  name = name.replace(/-v\d+:\d+$/, ''); // bedrock wire format only — "-v4" is a real model name
  name = name.replace(/[-@](?:20\d{6}|20\d{2}-\d{2}-\d{2})$/, '');
  return name || String(model);
}

/**
 * Clean axis ticks for a positive maximum: ~`target` steps on a
 * 1/2/2.5/5×10^k grid, ascending from 0; `top` is the last tick (≥ max).
 */
export function niceTicks(max: number, target = 4) {
  if (!finite(max) || max <= 0) return { step: 1, top: 1, ticks: [0, 1] };
  const rawStep = max / target;
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  let step = 10 * mag;
  for (const m of [1, 2, 2.5, 5]) { if (rawStep <= m * mag) { step = m * mag; break; } }
  const ticks = [];
  const top = Math.ceil(max / step - 1e-9) * step;
  for (let i = 0; i * step <= top + step / 2; i++) ticks.push(Math.round(i * step * 1e9) / 1e9);
  return { step, top: ticks[ticks.length - 1], ticks };
}


export const USAGE_MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];


export const USAGE_WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "2026-07-12" → "Jul 12" ('short') or "Sat, Jul 12, 2026" ('long'). Locale-free. */
export function formatUsageDay(day: unknown, style = 'short') {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
  if (!m) return String(day || '');
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const label = `${USAGE_MONTH_NAMES[mo - 1] || m[2]} ${d}`;
  if (style !== 'long') return label;
  return `${USAGE_WEEKDAY_NAMES[new Date(y, mo - 1, d, 12).getDay()]}, ${label}, ${y}`;
}

/**
 * Fold a long daily usage series into week buckets (chart bars and their
 * 2px gaps stop reading past ~90 marks). Chunks of 7 anchored at the END so
 * the newest bucket always ends today; the oldest may be partial. Model rows
 * merge by ref. Entries keep the daily shape plus `days` (bucket span);
 * `day` is the bucket's first day.
 */
export function aggregateUsageWeekly(daily: readonly UsageDay[]) {
  const out = [];
  for (let end = daily.length; end > 0; end -= 7) {
    const chunk = daily.slice(Math.max(0, end - 7), end);
    const models = new Map<string, MergedUsageModel>();
    const agg: UsageDay & { calls: number; tokens: Record<TokenKey, number>; costs: Record<CostKey, number>; costUnavailable: Record<CostKey, number>; models: MergedUsageModel[] } = {
      day: chunk[0].day, days: chunk.length, calls: 0,
      tokens: emptyTokens(),
      costs: emptyCosts(),
      costUnavailable: emptyCosts(),
      models: [],
    };
    for (const d of chunk) {
      agg.calls += d.calls || 0;
      addUsageTokens(agg.tokens, d.tokens);
      addUsageCosts(agg.costs, d.costs);
      addUsageUnavailable(agg.costUnavailable, d.costUnavailable);
      if (d.measured) agg.measured = (agg.measured || 0) + d.measured;
      if (d.durationMs) agg.durationMs = (agg.durationMs || 0) + d.durationMs;
      if (d.slowestMs) agg.slowestMs = Math.max(agg.slowestMs || 0, d.slowestMs);
      if (d.genOutput) agg.genOutput = (agg.genOutput || 0) + d.genOutput;
      if (d.genMs) agg.genMs = (agg.genMs || 0) + d.genMs;
      if (d.ttftCount) agg.ttftCount = (agg.ttftCount || 0) + d.ttftCount;
      if (d.ttftMs) agg.ttftMs = (agg.ttftMs || 0) + d.ttftMs;
      if (d.slowestTtftMs) agg.slowestTtftMs = Math.max(agg.slowestTtftMs || 0, d.slowestTtftMs);
      if (d.streamOutput) agg.streamOutput = (agg.streamOutput || 0) + d.streamOutput;
      if (d.streamMs) agg.streamMs = (agg.streamMs || 0) + d.streamMs;
      if (d.fastCalls) agg.fastCalls = (agg.fastCalls || 0) + d.fastCalls;
      for (const dm of d.models || []) {
        const t = models.get(dm.ref) || { ref: dm.ref, provider: dm.provider, model: dm.model, calls: 0, cost: 0, costUnavailable: { total: 0 }, tokens: emptyTokens() };
        t.calls += dm.calls || 0;
        t.costUnavailable.total = addUsageCount(t.costUnavailable.total, dm.costUnavailable?.total);
        t.cost = addKnownUsageCost(t.cost, dm.cost);
        addUsageTokens(t.tokens, dm.tokens);
        models.set(dm.ref, t);
      }
    }
    agg.models = [...models.values()].sort(compareUsageModels);
    out.unshift(agg);
  }
  return out;
}

/**
 * Compact future-reset text for a usage-limit window: "in 5d 3h", "in 42m",
 * "now" once the reset time has passed. `now` is injectable for tests.
 */
export function formatLimitReset(resetsAt: unknown, now = Date.now()) {
  const ms = Number(resetsAt) - now;
  if (!finite(ms) || ms <= 0) return 'now';
  const mins = Math.ceil(ms / 60000);
  if (mins < 60) return `in ${mins}m`;
  const h = Math.floor(mins / 60), m = mins % 60;
  if (h < 24) return m ? `in ${h}h ${m}m` : `in ${h}h`;
  const d = Math.floor(h / 24), rh = h % 24;
  return rh ? `in ${d}d ${rh}h` : `in ${d}d`;
}

/**
 * Fleet hosts often share provider accounts, so rows that agree (within
 * tolerances; exact equality would split on fetch-time drift) collapse to one
 * and only disagreeing rows carry host labels. A planType mismatch means
 * different accounts. Reset credits dedupe by title+expiry.
 */
export function mergeUsageLimits(entries: readonly UsageLimitEntry[] | null | undefined, { fractionTolerance = 0.02, resetToleranceMs = 15 * 60000 } = {}) {
  const providers = new Map<string, { provider: string; planTypes: Set<string>; groups: Map<string, { rows: HostUsageLimit[] }>; credits: Map<string, { credit: UsageResetCredit; hosts: Map<string, string> }>; availableCount: number | null }>();
  // Standalone helper callers predating fleet identity supply only labels.
  const hostKey = (row: Pick<UsageLimitEntry, 'hostId' | 'hostLabel'>) => row.hostId ?? row.hostLabel;
  const errors: { hostLabel: string; harnessLabel: string | undefined; error: string }[] = [];
  const withoutUsage = new Set<string>();
  for (const entry of entries || []) {
    for (const h of entry?.payload?.harnesses || []) {
      if (h.error) { errors.push({ hostLabel: entry.hostLabel, harnessLabel: h.label || h.harness, error: h.error }); continue; }
      for (const provider of h.accountsWithoutUsage || []) withoutUsage.add(provider);
      for (const report of h.reports || []) {
        let prov = providers.get(report.provider);
        if (!prov) providers.set(report.provider, prov = { provider: report.provider, planTypes: new Set(), groups: new Map(), credits: new Map(), availableCount: null });
        if (report.planType) prov.planTypes.add(report.planType);
        for (const credit of report.resetCredits?.credits || []) {
          const key = `${credit.title || ''}\u0000${credit.expiresAt ?? ''}`;
          let merged = prov.credits.get(key);
          if (!merged) prov.credits.set(key, merged = { credit, hosts: new Map() });
          merged.hosts.set(hostKey(entry), entry.hostLabel);
        }
        const available = report.resetCredits?.availableCount;
        if (available != null) prov.availableCount = Math.max(prov.availableCount ?? 0, available);
        for (const limit of report.limits || []) {
          const key = `${limit.label}${limit.windowLabel || ''}`;
          let group = prov.groups.get(key);
          if (!group) prov.groups.set(key, group = { rows: [] });
          group.rows.push({
            ...limit, planType: report.planType || null,
            fetchedAt: report.fetchedAt || 0, hostId: entry.hostId, hostLabel: entry.hostLabel,
          });
        }
      }
    }
  }
  const equivalent = (a: HostUsageLimit, b: HostUsageLimit) =>
    a.planType === b.planType
    && Math.abs(a.usedFraction - b.usedFraction) <= fractionTolerance
    && (a.resetsAt == null && b.resetsAt == null
      || (a.resetsAt != null && b.resetsAt != null && Math.abs(a.resetsAt - b.resetsAt) <= resetToleranceMs));
  const reports = [...providers.values()].map(prov => {
    const hostCount = new Set([...prov.groups.values()].flatMap(g => g.rows.map(hostKey))).size;
    const qualifier = (hosts: Map<string, string>) => hosts.size >= hostCount ? null : [...hosts.values()].sort();
    const limits = [...prov.groups.values()].flatMap(group => {
      // Freshest first; each row joins the first cluster whose representative
      // it agrees with, else founds its own.
      const clusters: { rep: HostUsageLimit; hosts: Map<string, string>; depletesAt?: number | null }[] = [];
      for (const row of [...group.rows].sort((a, b) => b.fetchedAt - a.fetchedAt)) {
        let cluster = clusters.find(c => equivalent(c.rep, row));
        if (!cluster) clusters.push(cluster = { rep: row, hosts: new Map() });
        cluster.hosts.set(hostKey(row), row.hostLabel);
        // The freshest host may predate forecasts. Keep the first one in this cluster.
        cluster.depletesAt ??= row.depletesAt;
      }
      return clusters.map(c => ({ ...c.rep, depletesAt: c.depletesAt, hosts: qualifier(c.hosts) }));
    });
    return {
      provider: prov.provider,
      planType: prov.planTypes.size === 1 ? [...prov.planTypes][0] : null,
      limits,
      resetCredits: [...prov.credits.values()]
        .map(({ credit, hosts }) => ({ ...credit, hosts: qualifier(hosts) }))
        .sort((a, b) => (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity)),
      availableCount: prov.availableCount,
    };
  }).filter(p => p.limits.length);
  // A provider any host reported usage for already has its rows.
  const noUsage = [...withoutUsage].filter(provider => !reports.some(r => r.provider === provider)).sort();
  return { reports, errors, noUsage };
}

function formatUsdShort(value: number): string {
  if (!finite(value) || value <= 0) return '~$0';
  return value < 0.01 ? `~$${value.toFixed(4)}` : `~$${value.toFixed(2)}`;
}

function matchWeeklyWindow(
  provider: string,
  limit: { id?: string; label: string; windowLabel?: string },
  windows: readonly PlanLimitWindowView[],
): PlanLimitWindowView | null {
  const canon = canonicalPlanProviderView(provider);
  if (!canon || !isWeeklyLimitView(limit)) return null;
  const prov = windows.filter(w => w.provider === canon);
  if (!prov.length) return null;
  if (limit.id) {
    const exact = prov.find(w => w.limitId === limit.id);
    if (exact) return exact;
  }
  const text = `${limit.id || ''} ${limit.label}`.toLowerCase();
  for (const tag of ['fable', 'opus', 'sonnet', 'haiku', 'spark', 'argon']) {
    if (text.includes(tag)) return prov.find(w => w.limitId.toLowerCase().includes(tag)) || null;
  }
  return prov.find(w => w.limitId === `${canon}:7d` || w.limitId === 'openai-codex:primary' || w.limitId === 'gemini-weekly') || prov[0] || null;
}

/** Reset-learning control state; null/absent when the hub does not offer resets (older server). */
export interface PlanLimitResetState {
  /** Account group (`account:provider`) awaiting confirmation. */
  readonly armed: string | null;
  readonly busy: string | null;
  readonly notice: { readonly group: string; readonly text: string; readonly error: boolean } | null;
}

function planLimitResetHtml(win: PlanLimitWindowView, state: PlanLimitResetState): string {
  const group = `${win.account}:${win.provider}`;
  const name = win.account === 'default' ? win.provider : group;
  const notice = state.notice?.group === group
    ? `<div class="plan-limit-note${state.notice.error ? ' plan-limit-note-error' : ''}" role="status">${escapeHtml(state.notice.text)}</div>` : '';
  if (state.armed !== group) {
    return `${notice}<div class="plan-limit-reset"><span class="plan-limit-row-sub">Plan changed? Relearn ${escapeHtml(name)} from now.</span><button type="button" class="plan-limit-reset-btn" data-pl-reset="${escapeHtml(group)}">Reset learning</button></div>`;
  }
  const busy = state.busy === group;
  return `${notice}<div class="plan-limit-reset plan-limit-reset-armed"><span class="plan-limit-row-sub">Forget every learned ${escapeHtml(name)} estimate? Stored meter ticks stay on disk but are no longer fitted.</span><span class="plan-limit-reset-actions"><button type="button" class="plan-limit-reset-btn" data-pl-reset-cancel="${escapeHtml(group)}"${busy ? ' disabled' : ''}>Cancel</button><button type="button" class="plan-limit-reset-btn plan-limit-reset-confirm" data-pl-reset-confirm="${escapeHtml(group)}"${busy ? ' disabled' : ''}>${busy ? 'Resetting…' : 'Reset'}</button></span></div>`;
}

function planLimitBreakdownHtml(
  win: PlanLimitWindowView,
  unattributedHosts: readonly UnattributedHostView[],
  options: { open: boolean; multiHost: boolean; reset: PlanLimitResetState | null },
): string {
  const cal = win.calibration;
  const calibrated = cal.status === 'calibrated';
  const since = cal.resetAt != null ? ` · reset ${new Date(cal.resetAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}` : '';
  const fastRate = calibrated && win.fastUsdPerPercent != null ? ` · fast ${formatUsdShort(win.fastUsdPerPercent)}/1%` : '';
  const meta = (calibrated && cal.usdPerPercent != null
    ? `${formatUsdShort(cal.usdPerPercent)}/1%${fastRate} · ${cal.intervals} intervals${cal.scaled ? ' · capped' : ''}`
    : `Learning… (${cal.intervals}/${cal.needIntervals} intervals)`) + since;
  // Fast tag: whole-row Fast spend reads "fast"; a mix names the Fast part.
  const fastTag = (spendUsd: number, fastUsd: number) => fastUsd > 0
    ? `<span class="plan-limit-fast">${escapeHtml(fastUsd >= spendUsd * 0.995 ? 'fast' : `fast ${formatUsdShort(fastUsd)}`)}</span>` : '';
  const rowsHtml = win.rows.map(row => {
    const subParts: string[] = [];
    if (options.multiHost && row.hostLabel && !row.isPrivateAggregate) subParts.push(row.hostLabel);
    if (row.isBot) subParts.push('bot');
    if (row.handoverSpendUsd > 0) {
      subParts.push(row.handoverFraction != null
        ? `incl. ${formatHandoverPct(row.handoverFraction)} handover`
        : `incl. ${formatUsdShort(row.handoverSpendUsd)} handover`);
    }
    const tag = fastTag(row.spendUsd, row.fastSpendUsd);
    const sub = subParts.length || tag ? `<span class="plan-limit-row-sub">${tag}${escapeHtml((tag && subParts.length ? ' · ' : '') + subParts.join(' · '))}</span>` : '';
    const primary = row.estFraction != null
      ? formatPlanLimitPct(row.estFraction)
      : `${Math.round(row.shareOfObserved * 100)}% share`;
    const val = `<span class="plan-limit-row-val"><strong>${escapeHtml(primary)}</strong><small>${escapeHtml(formatUsdShort(row.spendUsd))}</small></span>`;
    const inner = `<span class="plan-limit-row-main"><span class="plan-limit-row-name">${escapeHtml(row.name)}</span>${sub}</span>${val}`;
    if (row.isPrivateAggregate) return `<div class="plan-limit-row plan-limit-row-muted">${inner}</div>`;
    return `<button type="button" class="plan-limit-row plan-limit-row-btn" data-pl-session-id="${escapeHtml(row.id)}" data-pl-session-host="${escapeHtml(row.hostId)}">${inner}</button>`;
  }).join('');
  const otherTag = win.otherRow ? fastTag(win.otherRow.spendUsd, win.otherRow.fastSpendUsd) : '';
  const otherHtml = win.otherRow ? `<div class="plan-limit-row plan-limit-row-muted"><span class="plan-limit-row-main"><span class="plan-limit-row-name">Other sessions (${win.otherRow.count})</span>${otherTag ? `<span class="plan-limit-row-sub">${otherTag}</span>` : ''}</span><span class="plan-limit-row-val"><strong>${escapeHtml(win.otherRow.estFraction != null ? formatPlanLimitPct(win.otherRow.estFraction) : `${Math.round(win.otherRow.shareOfObserved * 100)}% share`)}</strong><small>${escapeHtml(formatUsdShort(win.otherRow.spendUsd))}</small></span></div>` : '';
  const hostHints = unattributedHosts.map(h => `${h.label} ${h.reason}`).join(', ');
  const extSub = hostHints ? `other clients or ${hostHints}` : 'other clients or unindexed hosts';
  const extVal = calibrated && win.externalFraction != null
    ? `<strong>${escapeHtml(formatPlanLimitPct(win.externalFraction))}</strong>`
    : '<small>pending calibration</small>';
  const externalHtml = `<div class="plan-limit-row plan-limit-row-external"><span class="plan-limit-row-main"><span class="plan-limit-row-name">External / unattributed</span><span class="plan-limit-row-sub">${escapeHtml(extSub)}</span></span><span class="plan-limit-row-val">${extVal}</span></div>`;
  const emptyNote = !win.rows.length ? '<div class="plan-limit-note">No indexed spend in this weekly window yet.</div>' : '';
  const key = `${win.account}:${win.provider}:${win.limitId}`;
  const resetHtml = options.reset ? planLimitResetHtml(win, options.reset) : '';
  return `<details class="plan-limit-breakdown" data-pl-key="${escapeHtml(key)}"${options.open ? ' open' : ''}><summary class="plan-limit-summary"><span class="plan-limit-toggle">Estimated breakdown</span><span class="plan-limit-meta">${escapeHtml(meta)}</span></summary><div class="plan-limit-body">${rowsHtml}${otherHtml}${emptyNote}${externalHtml}${resetHtml}</div></details>`;
}

function depletionHtml(eta: number | null | undefined, reset: number | null | undefined, now: number): string {
  if (!finite(eta) || !finite(reset) || eta <= now || reset <= now) return '';
  const label = eta >= reset ? 'lasts to reset' : `runs out ~${new Date(eta).toLocaleString(undefined, {
    weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  })}`;
  return `<small class="usage-limit-eta${eta < reset ? ' warn' : ''}">${escapeHtml(label)}</small>`;
}

/** Returns '' when there is nothing to show, so the section vanishes on hosts without a supporting harness. */
export function usageLimitsHtml(
  entries: readonly UsageLimitEntry[] | null | undefined,
  { now = Date.now(), planLimits = null, openBreakdowns = null, multiHost = false, planReset = null }: {
    now?: number; planLimits?: PlanLimitsView | null; openBreakdowns?: ReadonlySet<string> | null; multiHost?: boolean;
    planReset?: PlanLimitResetState | null;
  } = {},
) {
  const { reports, errors, noUsage } = mergeUsageLimits(entries);
  const windows = planLimits?.windows || [], unattributedHosts = planLimits?.unattributedHosts || [];
  const matchedKeys = new Set<string>();
  const barHtml = ({ label, usedFraction, resetsAt, depletesAt }: Pick<HostUsageLimit, 'label' | 'usedFraction' | 'resetsAt' | 'depletesAt'>,
    hosts: readonly string[] | null, win: PlanLimitWindowView | null) => {
    const pct = Math.min(100, Math.max(0, usedFraction * 100));
    const cls = pct >= 100 ? ' over' : pct >= 80 ? ' warn' : '';
    const reset = resetsAt ? ` · resets ${formatLimitReset(resetsAt, now)}` : '';
    const host = hosts ? ` · ${escapeHtml(hosts.join(', '))}` : '';
    const key = win ? `${win.account}:${win.provider}:${win.limitId}` : '';
    if (key) matchedKeys.add(key);
    const breakdown = win ? planLimitBreakdownHtml(win, unattributedHosts, { open: openBreakdowns?.has(key) === true, multiHost, reset: planReset }) : '';
    const eta = depletionHtml(depletesAt, resetsAt, now);
    return `<div class="usage-limit-row"><div class="usage-limit-head"><span>${escapeHtml(label)}</span><small>${Math.round(usedFraction * 100)}% used${escapeHtml(reset)}${host}</small>${eta}</div><div class="usage-limit-track"><div class="usage-limit-fill${cls}" style="width:${pct.toFixed(1)}%"></div></div>${breakdown}</div>`;
  };
  const body = reports.map(report => {
    const rows = report.limits.map(limit =>
      barHtml(limit, limit.hosts, matchWeeklyWindow(report.provider, limit, windows))).join('');
    const plan = report.planType ? ` <small>${escapeHtml(report.planType)}</small>` : '';
    // Listed credits are authoritative (and age out client-side); the bare
    // upstream count only stands in when no grants were itemized.
    const credits = report.resetCredits.filter(credit => credit.expiresAt == null || credit.expiresAt > now);
    const available = report.resetCredits.length
      ? credits.reduce((sum, credit) => sum + (credit.remainingCount ?? 1), 0)
      : report.availableCount ?? 0;
    const resets = available ? `<div class="usage-limit-resets"><div class="usage-limit-head"><span>Resets available</span><small>${available}</small></div>${credits.map(credit => {
      const count = (credit.remainingCount ?? 1) > 1 ? `${credit.remainingCount}× ` : '';
      const expires = credit.expiresAt != null
        ? `expires ${formatLimitReset(credit.expiresAt, now)} · ${new Date(credit.expiresAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`
        : 'no expiry reported';
      const host = credit.hosts ? ` · ${credit.hosts.join(', ')}` : '';
      return `<div class="usage-limit-head usage-reset-credit"><span>${escapeHtml(count + (credit.title || 'Usage-limit reset'))}</span><small>${escapeHtml(expires + host)}</small></div>`;
    }).join('')}</div>` : '';
    return `<div class="usage-limits-provider"><div class="usage-limits-provider-name">${escapeHtml(report.provider)}${plan}</div>${rows}${resets}</div>`;
  }).join('');
  // Passive weekly windows (e.g. claude-code diagnostics on a host without omp CLI).
  const passive = new Map<string, PlanLimitWindowView[]>();
  for (const w of windows) if (!matchedKeys.has(`${w.account}:${w.provider}:${w.limitId}`)) (passive.get(w.provider) || (passive.set(w.provider, []), passive.get(w.provider)!)).push(w);
  const passiveBody = [...passive.entries()].map(([provider, list]) => {
    const plan = list[0]?.planType ? ` <small>${escapeHtml(list[0].planType)}</small>` : '';
    return `<div class="usage-limits-provider"><div class="usage-limits-provider-name">${escapeHtml(provider)}${plan}</div>${list.map(w => barHtml(w, null, w)).join('')}</div>`;
  }).join('');
  // Passive weekly windows also count as usage for their provider.
  const noUsageBody = noUsage.filter(provider => !passive.has(provider)).map(provider =>
    `<div class="usage-limits-provider usage-limits-no-data"><div class="usage-limits-provider-name">${escapeHtml(provider)} <small>no usage data</small></div></div>`).join('');
  if (!reports.length && !passive.size && !errors.length && !noUsageBody) return '';
  const errHtml = errors.map(e =>
    `<div class="usage-limits-error">${escapeHtml(e.harnessLabel)} on ${escapeHtml(e.hostLabel)}: ${escapeHtml(e.error)}</div>`).join('');
  return `<section class="usage-section usage-limits"><h4>Subscription limits <span class="usage-hint">reported by the harness CLI — quota, not spend</span></h4>${body}${passiveBody}${noUsageBody}${errHtml}</section>`;
}
