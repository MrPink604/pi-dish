import { errorMessage, responseError, sameCapturedHost, type ApiRequest, type HostEndpoint } from './api-client';
import type { HostConnectionEvent } from './host-connections';
import { requiredElement } from './dom';
import type { HelperHost } from '../core/helper-types';
import type { Costs, Tokens, UsageBucket, UsageModel, UsageDay, UsageGroup, UsageSummary, HostUsageSummary, UsageLimitEntry, UsageLimitReport } from './shared-helper-types';
import { escapeHtml } from '../core/helper-format';
import { countLabel, formatEstimatedCost, formatUsageCost, formatTokens, formatCacheStat, formatLatency, formatTokSpeed, shortCwd } from './helper-format';
import { hostDisplayLabel } from './helper-identity';
import { mergeUsageSummaries, mergeUsageLimits, addMergedUsage, emptyMergedUsage, createFanoutRenderQueue, aggregateUsageWeekly, niceTicks, formatUsageDay, usageUnattributedCost, usageLimitsHtml, shortModelName, type PlanLimitResetState } from './helper-usage';
import { finite } from '../core/helper-values';
import { usageDisplayTokens } from '../core/helper-usage-math';
import { decodeUsageSummary, decodeUsageLimits, decodePlanLimits, type PlanLimitsView, type PlanLimitRateView } from './usage-data';
import { decodeCacheLifetimes, cacheLifetimesHtml } from './cache-lifetimes';
import type { CacheLifetimeHost } from './cache-lifetimes';
export type UsageHost = Readonly<HostEndpoint & HelperHost & { hostId: string | null }>;
export type UsageMetric = 'cost' | 'tokens' | 'calls';
export type UsageRange = '1' | '7' | '30' | 'all';
type LimitObservation = { payload: NonNullable<UsageLimitEntry['payload']>; observedAt: number };
type LimitResult = { state: 'pending'; previous?: LimitObservation }
  | { state: 'ok'; observation: LimitObservation }
  | { state: 'failed'; reason: string }
  | { state: 'blocked' };
interface LimitSlot { host: UsageHost; hostLabel: string; result: LimitResult }
interface UsageChart { readonly buckets: readonly UsageDay[]; readonly seriesRefs: readonly string[]; readonly metric: UsageMetric; readonly activeModelCount: number; readonly stack: 'models' | 'buckets' }
export function createUsageView(options: {
  root: HTMLElement; request: ApiRequest; storage: Pick<Storage, 'getItem' | 'setItem'>;
  fleetReady: () => Promise<unknown>; hosts: () => readonly UsageHost[]; host: (id: string | null) => UsageHost | null;
  allHosts: () => readonly UsageHost[]; isBlocked: (host: UsageHost) => boolean;
  multiHost: () => boolean; closeOtherViews: () => void;
  connection: (host: UsageHost, event: HostConnectionEvent) => void;
  selectSession: (id: string, options: { host: string | null }) => Promise<unknown>;
  /** Whether the session list holds this host-qualified session; `loadHostPrevious` adds that host's stopped and retired ones. */
  findSession: (id: string, host: string | null) => boolean;
  loadHostPrevious: (host: string | null) => Promise<unknown>;
  onPlanLimitRates?: (rates: readonly PlanLimitRateView[]) => void;
}) {
  const document = options.root.ownerDocument, window = document.defaultView!;
  const localStorage = options.storage, isMultiHost = options.multiHost;
  const element = requiredElement(document, 'usage');
  let disposed = false, dataSequence = 0;
  let bodyEvents = new AbortController(), chartEvents = new AbortController(), detailEvents = new AbortController(), providerEvents = new AbortController();
  const events = new AbortController();
  let renderGeneration = 0;
  let renderQueue: ReturnType<typeof createFanoutRenderQueue> | null = null;
  let usageRange: UsageRange = '30', usageTimer: ReturnType<typeof setTimeout> | undefined;
  let usageTab: 'usage' | 'cache' | 'limits' = 'usage';
  let usageData: UsageSummary | null = null, usageChart: UsageChart | null = null, usageSelectedDay: string | null = null;
  let usageHostErrors: string[] = [], usageHostPending: string[] = [], usageError: string | null = null;
  let usageFetchSeq = 0, limitsFetchSeq = 0, planLimitsSeq = 0, usageNavigation = 0;
  let limitSlots = new Map<string, LimitSlot>(), awaitingFleet = false;
  let planLimitsData: PlanLimitsView | null = null;
  // The hub that answered planLimitsData; resets go to it, and only when it advertises them.
  let planLimitsHost: UsageHost | null = null;
  let planReset: PlanLimitResetState = { armed: null, busy: null, notice: null };
  const planLimitsOpen = new Set<string>();
  // Cache-lifetime selection outlives refetches; it is view memory only.
  let cacheLifetimeHosts: CacheLifetimeHost[] = [], cacheLifetimeHostKey: string | null = null;
  const cacheLifetimeOpen = new Set<string>();
  let cacheLifetimeEvents = new AbortController();
  let usageSort: 'cost' | 'tokens' = localStorage.getItem('pi-dish-usage-sort') === 'tokens' ? 'tokens' : 'cost';
  let usageStack: 'buckets' | 'models' = localStorage.getItem('pi-dish-usage-stack') === 'buckets' ? 'buckets' : 'models';
  const usageModelFilter = new Set<string>();
  function sameHost(host: UsageHost): boolean {
    return sameCapturedHost(options.host(host.hostId), host);
  }
  function retireRender(): void { renderGeneration++; bodyEvents.abort(); chartEvents.abort(); detailEvents.abort(); providerEvents.abort(); cacheLifetimeEvents.abort(); hideUsageTooltip(); }
  // Chart series colors are the --chart-N theme tokens: the range's top five
  // models take slots 1–5 and the rest fold into "other".
  const USAGE_RANGES = [['1', 'Today'], ['7', '7 days'], ['30', '30 days'], ['all', 'All time']];
  const USAGE_RANGE_LABELS: Readonly<Record<string, string>> = { 1: 'today', 7: 'the last 7 days', 30: 'the last 30 days', all: 'all time' };
  function usageRangesHtml() {
    return USAGE_RANGES.map(([value, label]) =>
      `<button class="usage-range-btn${usageRange === value ? ' active' : ''}" data-range="${value}">${label}</button>`).join('');
  }
  /** Range buttons appear in two panes; a range switch outside the active pane is ignored. */
  function wireRangeButtons(body: HTMLElement, owns: () => boolean) {
    body.querySelectorAll<HTMLElement>('[data-range]').forEach(button => button.addEventListener('click', () => {
      const range = button.dataset.range;
      if (owns() && (range === '1' || range === '7' || range === '30' || range === 'all')) setUsageRange(range);
    }, { signal: bodyEvents.signal }));
  }

  function isUsageViewOpen() {
    return !disposed && options.root.classList.contains('usage-open');
  }
  function setUsageTab(tab: typeof usageTab) {
    if (!isUsageViewOpen() || usageTab === tab) return;
    usageTab = tab;
    retireRender();
    element('usageViewBody').scrollTop = 0;
    options.root.querySelectorAll<HTMLButtonElement>('[data-usage-tab]').forEach(button => {
      const active = button.dataset.usageTab === tab;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
    });
    element('usageViewBody').setAttribute('aria-labelledby', `usageTab${tab === 'cache' ? 'Cache' : tab === 'limits' ? 'Limits' : 'Usage'}`);
    renderActiveTab();
  }
  options.root.querySelectorAll<HTMLButtonElement>('[data-usage-tab]').forEach(button => {
    button.tabIndex = button.dataset.usageTab === 'usage' ? 0 : -1;
    button.addEventListener('click', () => {
      const tab = button.dataset.usageTab;
      if (tab === 'usage' || tab === 'cache' || tab === 'limits') setUsageTab(tab);
    }, { signal: events.signal });
    button.addEventListener('keydown', event => {
      const tabs = ['usage', 'cache', 'limits'] as const;
      const index = tabs.indexOf(usageTab);
      const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length
        : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length
          : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1;
      if (next < 0) return;
      event.preventDefault();
      setUsageTab(tabs[next]);
      options.root.querySelector<HTMLElement>(`[data-usage-tab="${tabs[next]}"]`)?.focus();
    }, { signal: events.signal });
  });

  function openUsageView() {
    if (disposed) return;
    options.closeOtherViews();
    if (isUsageViewOpen()) return;
    options.root.classList.add('usage-open');
    refreshUsageView();
  }
  function refreshUsageView() {
    if (!isUsageViewOpen()) return;
    void loadPlanLimits();
    void loadUsageLimits();
    void loadUsageView();
  }

  function closeUsageView() {
    if (disposed) return;
    usageFetchSeq++; limitsFetchSeq++; planLimitsSeq++; usageNavigation++; retireRender(); renderQueue?.dispose(); renderQueue = null;
    if (!planReset.busy) planReset = { armed: null, busy: null, notice: null };
    clearTimeout(usageResizeTimer);
    options.root.classList.remove('usage-open');
    clearTimeout(usageTimer); usageTimer = undefined;
    hideUsageTooltip();
  }

  function setUsageRange(range: UsageRange) {
    if (!isUsageViewOpen()) return;
    usageRange = range;
    usageSelectedDay = null;
    loadUsageView();
  }

  // Re-ranks the breakdowns server-side: the groups arrive truncated to the top 20.
  function setUsageSort(sort: 'cost' | 'tokens') {
    if (!isUsageViewOpen()) return;
    if (usageSort === sort) return;
    usageSort = sort;
    localStorage.setItem('pi-dish-usage-sort', sort);
    loadUsageView();
  }
  function setUsageStack(stack: 'models' | 'buckets') {
    if (!isUsageViewOpen()) return;
    if (usageStack === stack) return;
    usageStack = stack;
    localStorage.setItem('pi-dish-usage-stack', stack);
    if (usageData) renderUsageView(usageData);
  }

  // Applied server-side: the groups arrive pre-truncated, so a filter refetches.
  function usageModelsKey() { return [...usageModelFilter].join(','); }
  function toggleUsageModelFilter(ref: string) {
    if (!isUsageViewOpen()) return;
    if (usageModelFilter.has(ref)) usageModelFilter.delete(ref);
    else usageModelFilter.add(ref);
    loadUsageView();
  }
  function toggleUsageProviderFilter(refs: readonly string[]) {
    if (!isUsageViewOpen() || !refs.length) return;
    const allSelected = refs.every(ref => usageModelFilter.has(ref));
    for (const ref of refs) {
      if (allSelected) usageModelFilter.delete(ref);
      else usageModelFilter.add(ref);
    }
    loadUsageView();
  }
  function clearUsageModelFilter() {
    if (!isUsageViewOpen()) return;
    if (!usageModelFilter.size) return;
    usageModelFilter.clear();
    loadUsageView();
  }

  // Only the Limits pane shows previous readings, with their observation time.
  // Never carry a reading across a route or credential change.
  function limitEntries(includePrevious: boolean): UsageLimitEntry[] {
    const entries: UsageLimitEntry[] = [];
    if (awaitingFleet) return entries;
    for (const { host, hostLabel, result } of limitSlots.values()) {
      const reading = result.state === 'ok' ? result.observation
        : includePrevious && result.state === 'pending' ? result.previous : null;
      if (reading && sameHost(host)) entries.push({ hostId: host.hostId ?? host.base, hostLabel, payload: reading.payload });
    }
    return entries;
  }

  async function fetchLimits(host: UsageHost): Promise<LimitResult> {
    try {
      const response = await options.request(host, '/api/usage-limits', { timeoutMs: 20000 });
      if (response.status === 401) return { state: 'blocked' };
      if (!response.ok) return { state: 'failed', reason: `HTTP ${response.status}` };
      const payload = decodeUsageLimits(await response.json());
      return { state: 'ok', observation: { payload, observedAt: Date.now() } };
    } catch {
      return { state: 'failed', reason: '' };
    }
  }

  // One CLI read per pollable host on open/Refresh. Seed every slot before
  // dispatch so neither completion order nor duplicate labels can change owners.
  async function loadUsageLimits(): Promise<void> {
    const fetchSeq = ++limitsFetchSeq;
    const stale = () => fetchSeq !== limitsFetchSeq || !isUsageViewOpen();
    const publish = () => {
      if (usageTab === 'limits') renderLimitsTab();
      else if (usageTab === 'usage') renderProvidersSlot();
    };
    awaitingFleet = true;
    if (usageTab === 'limits') renderLimitsTab();
    await options.fleetReady();
    if (stale()) return;
    awaitingFleet = false;
    const pollable = new Set(options.hosts().map(host => host.hostId ?? host.base));
    const slots = new Map<string, LimitSlot>();
    const labels = new Map<string, number>(), prefixes = new Map<string, number>();
    for (const host of options.allHosts()) {
      if (!host.capabilities?.usageLimits) continue;
      const key = host.hostId ?? host.base;
      const hostLabel = hostDisplayLabel(host);
      labels.set(hostLabel, (labels.get(hostLabel) || 0) + 1);
      const prefix = key.slice(0, 8);
      prefixes.set(prefix, (prefixes.get(prefix) || 0) + 1);
      const old = limitSlots.get(key);
      const prior = old && sameCapturedHost(host, old.host) ? old.result : null;
      const previous = prior?.state === 'ok' ? prior.observation : prior?.state === 'pending' ? prior.previous : undefined;
      const result: LimitResult = pollable.has(key) ? { state: 'pending', previous }
        : options.isBlocked(host) ? { state: 'blocked' } : { state: 'failed', reason: 'offline' };
      slots.set(key, { host: Object.freeze({ ...host }), hostLabel, result });
    }
    for (const [key, slot] of slots) {
      if (labels.get(slot.hostLabel) === 1) continue;
      const prefix = key.slice(0, 8);
      slot.hostLabel += ` (${prefixes.get(prefix) === 1 ? prefix || 'self' : key})`;
    }
    limitSlots = slots;
    publish();
    const pending = [...slots.values()].filter(slot => slot.result.state === 'pending');
    await Promise.all(pending.map(async slot => {
      const result = await fetchLimits(slot.host);
      if (stale()) return;
      if (sameHost(slot.host)) {
        slot.result = result;
        if (result.state === 'blocked') options.connection(slot.host, 'blocked');
      }
      publish();
    }));
    if (!stale() && pending.length) void loadPlanLimits();
  }
  async function loadPlanLimits(): Promise<void> {
    const fetchSeq = ++planLimitsSeq;
    const stale = () => fetchSeq !== planLimitsSeq || !isUsageViewOpen();
    await options.fleetReady();
    if (stale()) return;
    const capable = options.hosts().filter(host => host.capabilities?.planLimits);
    const target = capable.find(host => host.self && host.capabilities?.planLimitsHub)
      || capable.find(host => host.capabilities?.planLimitsHub)
      || capable.find(host => host.self)
      || capable[0];
    if (!target) { planLimitsData = null; planLimitsHost = null; return; }
    const captured = Object.freeze({ ...target });
    try {
      const response = await options.request(captured, '/api/plan-limits', { timeoutMs: 20000 });
      if (response.status === 401) { if (sameHost(captured)) options.connection(captured, 'blocked'); return; }
      const data: unknown = await response.json();
      if (!response.ok || stale() || !sameHost(captured)) return;
      const decoded = decodePlanLimits(data);
      if (!decoded) return;
      planLimitsData = decoded;
      planLimitsHost = captured;
      options.onPlanLimitRates?.(decoded.rates);
      if (usageTab === 'limits') renderLimitsTab();
    } catch { /* Supplementary: plan limits degrade cleanly on older or offline hosts. */ }
  }
  async function resetPlanLearning(group: string): Promise<void> {
    const host = planLimitsHost;
    const split = group.lastIndexOf(':');
    if (!host || split <= 0 || planReset.busy) return;
    const account = group.slice(0, split), provider = group.slice(split + 1);
    const seq = planLimitsSeq;
    planReset = { armed: group, busy: group, notice: null };
    renderLimitsTab();
    let notice: PlanLimitResetState['notice'];
    try {
      const response = await options.request(host, '/api/plan-limits/reset', {
        method: 'POST', timeoutMs: 20000,
        headers: { 'Content-Type': 'application/json', 'X-Pi-Dish-Client': '1' },
        body: JSON.stringify({ accountGroup: provider, ...(account === 'default' ? {} : { account }) }),
      });
      const data: unknown = await response.json().catch(() => null);
      if (response.ok) notice = { group, text: `Learning restarted for ${provider}; estimates return after new meter ticks.`, error: false };
      else if (response.status === 404) notice = { group, text: 'This pi-dish host cannot reset plan-limit learning; update it first.', error: true };
      else notice = { group, text: `Reset failed: ${data && typeof data === 'object' && 'error' in data && typeof data.error === 'string' ? data.error : `HTTP ${response.status}`}`, error: true };
    } catch (error) {
      notice = { group, text: `Reset failed: ${error instanceof Error ? error.message : String(error)}`, error: true };
    }
    // A closed or refreshed view drops the answer; the reset itself already landed on the hub.
    if (disposed || !isUsageViewOpen() || seq !== planLimitsSeq) {
      planReset = { armed: null, busy: null, notice: null };
      if (!disposed) renderLimitsTab();
      return;
    }
    planReset = { armed: null, busy: null, notice };
    renderLimitsTab();
    if (!notice.error) void loadPlanLimits();
  }
  // Learned cache lifetimes are per host and range-independent, so they ride
  // their own capability-gated fan-out and never redraw the chart.
  async function loadCacheLifetimes(fetchSeq: number): Promise<void> {
    const stale = () => fetchSeq !== usageFetchSeq || !isUsageViewOpen();
    await options.fleetReady();
    if (stale()) return;
    const hosts = options.hosts().filter(host => host.capabilities?.cacheLifetimes).map(host => Object.freeze({ ...host }));
    const results = new Map<string, CacheLifetimeHost>();
    await Promise.all(hosts.map(async host => {
      try {
        const response = await options.request(host, '/api/cache-lifetimes', { timeoutMs: 20000 });
        if (response.status === 401) { if (sameHost(host)) options.connection(host, 'blocked'); return; }
        const data: unknown = await response.json();
        if (!response.ok || stale() || !sameHost(host)) return;
        const hostKey = host.hostId || host.base;
        results.set(hostKey, { hostKey, hostLabel: hostDisplayLabel(host), rows: decodeCacheLifetimes(data) });
      } catch { /* Supplementary: an unavailable host contributes no rows. */ }
      if (stale()) return;
      // Fleet order (self first), not arrival order, so the default host is stable.
      cacheLifetimeHosts = hosts.map(host => results.get(host.hostId || host.base)).filter((host): host is CacheLifetimeHost => !!host);
      renderCacheLifetimes();
      if (usageTab === 'usage') renderProvidersSlot();
    }));
  }
  function renderCacheLifetimes(): void {
    const holder = document.getElementById('usageCacheLifetimes');
    if (!holder || !isUsageViewOpen()) return;
    cacheLifetimeEvents.abort(); cacheLifetimeEvents = new AbortController();
    const listener = { signal: cacheLifetimeEvents.signal };
    holder.innerHTML = cacheLifetimesHtml(cacheLifetimeHosts, { hostKey: cacheLifetimeHostKey, open: cacheLifetimeOpen });
    holder.querySelectorAll<HTMLElement>('[data-cl-host]').forEach(button => button.addEventListener('click', () => {
      cacheLifetimeHostKey = button.dataset.clHost || null; cacheLifetimeOpen.clear(); renderCacheLifetimes();
    }, listener));
    holder.querySelectorAll<HTMLElement>('[data-cl-key]').forEach(row => {
      const toggle = () => {
        const key = decodeURIComponent(row.dataset.clKey || '');
        if (cacheLifetimeOpen.has(key)) cacheLifetimeOpen.delete(key); else cacheLifetimeOpen.add(key);
        renderCacheLifetimes();
        document.querySelector<HTMLElement>(`#usageCacheLifetimes [data-cl-key="${CSS.escape(row.dataset.clKey || '')}"]`)?.focus({ preventScroll: true });
      };
      row.addEventListener('click', toggle, listener);
      row.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(); } }, listener);
    });
  }
  async function loadUsageView(): Promise<void> {
    if (!isUsageViewOpen()) return;
    const fetchSeq = ++usageFetchSeq;
    clearTimeout(usageTimer); renderQueue?.dispose(); renderQueue = null;
    usageError = null;
    void loadCacheLifetimes(fetchSeq);
    const range = usageRange, sort = usageSort, models = usageModelsKey();
    const stale = () => fetchSeq !== usageFetchSeq || range !== usageRange || sort !== usageSort || models !== usageModelsKey() || !isUsageViewOpen();
    const body = element('usageViewBody');
    if (usageTab !== 'limits') {
      if (body.childElementCount) body.classList.add('usage-refreshing');
      else body.innerHTML = '<div class="usage-state">Loading estimated usage…</div>';
    }
    try {
      await options.fleetReady(); if (stale()) return;
      const url = '/api/usage-summary?days=' + range + '&sort=' + sort + (models ? '&models=' + encodeURIComponent(models) : '');
      const hosts = options.hosts().map(host => Object.freeze({ ...host }));
      const status: ('pending' | 'ok' | 'error')[] = hosts.map(() => 'pending');
      const entries: (HostUsageSummary | undefined)[] = new Array(hosts.length), reasons: unknown[] = new Array(hosts.length);
      let indexing = false, rendered = false;
      const render = () => {
        if (stale()) return;
        const ok = entries.filter((entry, i): entry is HostUsageSummary => status[i] === 'ok' && !!entry);
        const data = mergeUsageSummaries(ok); if (!data) return;
        usageHostErrors = hosts.filter((_, i) => status[i] === 'error').map(hostDisplayLabel);
        usageHostPending = hosts.filter((_, i) => status[i] === 'pending').map(hostDisplayLabel);
        usageData = data; dataSequence = fetchSeq; rendered = true; indexing = data.indexing === true;
        if (usageTab !== 'limits') renderActiveTab();
      };
      const queueRender = renderQueue = createFanoutRenderQueue(status, render);
      await Promise.all(hosts.map(async (host, i) => {
        try {
          const response = await options.request(host, url, { timeoutMs: 20000 });
          if (response.status === 401) { if (sameHost(host)) options.connection(host, 'blocked'); throw new Error('needs a token'); }
          const data: unknown = await response.json();
          if (!sameHost(host)) throw new Error('host connection changed');
          if (!response.ok) throw new Error(responseError(response, data));
          entries[i] = { hostId: host.hostId, hostLabel: hostDisplayLabel(host), summary: decodeUsageSummary(data, { hostId: host.hostId, label: hostDisplayLabel(host) }) };
          status[i] = 'ok'; options.connection(host, 'success');
        } catch (error) { status[i] = 'error'; reasons[i] = error; if (!host.self && sameHost(host)) options.connection(host, { type: 'failure', error }); }
        queueRender();
      }));
      if (!status.some(state => state === 'ok')) throw reasons.find(Boolean) || new Error('no hosts answered');
      if (stale() || !rendered) return;
      if (indexing) usageTimer = setTimeout(() => { if (!stale()) void loadUsageView(); }, 1000);
    } catch (error) {
      if (stale()) return;
      usageError = errorMessage(error);
      if (usageTab !== 'limits') renderActiveTab();
    }
  }

  function usageMetricValue(bucket: UsageBucket, metric: UsageMetric) {
    if (metric === 'cost') return finite(bucket.costs?.total) ? bucket.costs.total : 0;
    if (metric === 'tokens') return usageDisplayTokens(bucket.tokens);
    return bucket.calls || 0;
  }
  const USAGE_METRIC_LABELS: Readonly<Record<UsageMetric, string>> = { cost: 'Estimated spend', tokens: 'Tokens', calls: 'Calls' };
  const USAGE_COST_BUCKETS = [
    ['input', 'Read', 'c1'],
    ['cacheRead', 'Cached read', 'c2'],
    ['output', 'Output', 'c3'],
    ['cacheWrite', 'Cache write', 'c4'],
  ] as const;
  // Null when nothing is priced, so callers fall back to the total-only display.
  function usageCostBreakdown(costs?: Costs | null) {
    if (!costs || !finite(costs.total)) return null;
    const parts = USAGE_COST_BUCKETS.map(([key, label]) => `${label} ${formatEstimatedCost(costs[key])}`);
    const unattributed = usageUnattributedCost(costs);
    if (unattributed > 1e-12) parts.push(`Unattributed ${formatEstimatedCost(unattributed)}`);
    return parts.join(' · ');
  }
  function usageModelValue(m: Pick<UsageModel, 'cost' | 'tokens' | 'calls'>, metric: UsageMetric) {
    if (metric === 'cost') return finite(m.cost) ? m.cost : 0;
    if (metric === 'tokens') return usageDisplayTokens(m.tokens);
    return m.calls || 0;
  }
  function usageGroupValue(group: UsageBucket, metric: UsageMetric) {
    return usageModelValue({ cost: group.costs?.total, calls: group.calls, tokens: group.tokens }, metric);
  }
  function usageSlot(ref: string | undefined) {
    const index = (usageChart?.seriesRefs || []).indexOf(ref || '');
    return index >= 0 ? `s${index + 1}` : 'sother';
  }
  // "1.2M in / 800k out · 92% cached"; the share is cacheRead over the prompt side.
  function usageTokensDetail(tokens?: Tokens) {
    const t = tokens || {};
    const parts = [`${formatTokens(t.input)} in / ${formatTokens(t.output)} out`];
    const prompt = (t.input || 0) + (t.cacheRead || 0) + (t.cacheWrite || 0);
    if (prompt > 0 && (t.cacheRead || 0) > 0) parts.push(`${Math.round((t.cacheRead || 0) / prompt * 100)}% cached`);
    return parts.join(' · ');
  }
  function bucketPerfParts(b?: UsageBucket | null, opts: { stream?: boolean; response?: boolean } = {}) {
    if (!b) return [];
    const parts: string[] = [];
    const eff = formatTokSpeed(b.genOutput, b.genMs);
    const stream = opts.stream ? formatTokSpeed(b.streamOutput, b.streamMs) : null;
    if (eff) parts.push(stream && stream !== eff ? `${eff} (${stream} stream)` : eff);
    else if (stream) parts.push(`${stream} stream`);
    if (b.ttftCount) parts.push(`${formatLatency((b.ttftMs || 0) / b.ttftCount)} TTFT`);
    if (opts.response && b.measured) parts.push(`${formatLatency((b.durationMs || 0) / b.measured)} avg`);
    return parts;
  }
  function bucketPerfTooltip(b?: UsageBucket | null) {
    if (!b) return null;
    const parts: string[] = [];
    const eff = formatTokSpeed(b.genOutput, b.genMs);
    const stream = formatTokSpeed(b.streamOutput, b.streamMs);
    if (eff) parts.push(`Effective ${eff}`);
    if (stream) parts.push(`Streaming ${stream}`);
    if (b.ttftCount) {
      parts.push(`TTFT ${formatLatency((b.ttftMs || 0) / b.ttftCount)} avg · ${formatLatency(b.slowestTtftMs || 0)} slowest (${b.ttftCount} measured)`);
    }
    if (b.measured) {
      parts.push(`Response ${formatLatency((b.durationMs || 0) / b.measured)} avg · ${formatLatency(b.slowestMs || 0)} slowest (${b.measured} measured)`);
    }
    return parts.length ? parts.join(' · ') : null;
  }
  function shortApiLabel(api: string): string {
    switch (api) {
      case 'anthropic-messages': return 'messages';
      case 'openai-responses': return 'responses';
      case 'openai-codex-responses': return 'codex-responses';
      case 'azure-openai-responses': return 'azure-responses';
      case 'openai-completions': return 'completions';
      case 'google-generative-ai': return 'gemini-api';
      case 'google-vertex': return 'vertex';
      case 'bedrock-converse-stream': return 'bedrock';
      case 'mistral-conversations': return 'conversations';
      case 'acp': return 'ACP';
      default: return api;
    }
  }

  function renderActiveTab() {
    if (!isUsageViewOpen()) return;
    if (usageTab === 'limits') { renderLimitsTab(); return; }
    if (usageError) {
      retireRender();
      const body = element('usageViewBody');
      body.classList.remove('usage-refreshing');
      body.innerHTML = `<div class="usage-state">Could not load usage: ${escapeHtml(usageError)}</div>`;
      return;
    }
    if (!usageData || dataSequence !== usageFetchSeq) {
      element('usageViewBody').innerHTML = '<div class="usage-state">Loading estimated usage…</div>';
      return;
    }
    if (usageTab === 'cache') { renderCacheTab(usageData); return; }
    renderUsageView(usageData);
  }

  function renderLimitsTab() {
    if (!isUsageViewOpen() || usageTab !== 'limits') return;
    retireRender(); bodyEvents = new AbortController();
    const generation = renderGeneration;
    const owns = () => generation === renderGeneration && isUsageViewOpen();
    const listener = { signal: bodyEvents.signal };
    const body = element('usageViewBody');
    body.classList.remove('usage-refreshing');
    const notices: string[] = [];
    if (awaitingFleet) notices.push('<div class="usage-state">Loading subscription limits…</div>');
    else for (const { host, hostLabel, result } of limitSlots.values()) {
      if (!sameHost(host)) {
        notices.push('<div class="usage-notice">Host changed. Refresh limits.</div>');
        continue;
      }
      if (result.state === 'ok') continue;
      const label = escapeHtml(hostLabel);
      if (result.state === 'pending') {
        const time = result.previous?.payload.harnesses?.length && result.previous.observedAt;
        const previous = time ? ` Last report: ${new Date(time).toLocaleString()}.` : '';
        notices.push(`<div class="usage-notice">Loading subscription limits: ${label}…${escapeHtml(previous)}</div>`);
      } else {
        const reason = result.state === 'blocked' ? 'token required' : result.reason;
        notices.push(`<div class="usage-limits-error">Could not load limits: ${label}${reason ? ` (${escapeHtml(reason)})` : ''}</div>`);
      }
    }
    const entries = limitEntries(true);
    const limits = usageLimitsHtml(entries, {
      planLimits: planLimitsHost && sameHost(planLimitsHost) ? planLimitsData : null, openBreakdowns: planLimitsOpen, multiHost: isMultiHost(),
      planReset: planLimitsHost?.capabilities?.planLimitsReset ? planReset : null,
    });
    body.innerHTML = (notices.length ? `<div role="status">${notices.join('')}</div>` : '') + limits
      || `<div class="usage-state">${entries.length ? 'No subscription limits reported.' : 'No connected host supports subscription limits.'}</div>`;
    body.querySelectorAll<HTMLButtonElement>('[data-pl-reset]').forEach(button => button.addEventListener('click', () => {
      if (!owns() || planReset.busy) return;
      const key = button.closest<HTMLElement>('.plan-limit-breakdown')?.dataset.plKey;
      planReset = { armed: button.dataset.plReset || null, busy: null, notice: null };
      renderLimitsTab();
      // Every breakdown of the group arms; focus stays in the one the user clicked.
      const breakdown = [...body.querySelectorAll<HTMLElement>('.plan-limit-breakdown[data-pl-key]')].find(el => el.dataset.plKey === key);
      breakdown?.querySelector<HTMLButtonElement>('[data-pl-reset-confirm]')?.focus();
    }, listener));
    body.querySelectorAll<HTMLButtonElement>('[data-pl-reset-cancel]').forEach(button => button.addEventListener('click', () => {
      if (!owns() || planReset.busy) return;
      planReset = { armed: null, busy: null, notice: null };
      renderLimitsTab();
    }, listener));
    body.querySelectorAll<HTMLButtonElement>('[data-pl-reset-confirm]').forEach(button => button.addEventListener('click', () => {
      const group = button.dataset.plResetConfirm;
      if (owns() && group) void resetPlanLearning(group);
    }, listener));
    body.querySelectorAll<HTMLDetailsElement>('.plan-limit-breakdown[data-pl-key]').forEach(details => {
      const key = details.dataset.plKey;
      if (!key) return;
      details.addEventListener('toggle', () => {
        if (!owns()) return;
        if (details.open) planLimitsOpen.add(key); else planLimitsOpen.delete(key);
      }, listener);
    });
    body.querySelectorAll<HTMLElement>('[data-pl-session-id]').forEach(row => {
      const id = row.dataset.plSessionId;
      const rawHost = row.dataset.plSessionHost || null;
      const endpoint = options.host(rawHost) || options.hosts().find(h => h.hostId === rawHost || h.name === rawHost) || null;
      const captured = endpoint ? Object.freeze({ ...endpoint }) : null;
      row.addEventListener('click', () => {
        if (owns() && id && captured && sameHost(captured)) {
          void openUsageSession(id, captured.hostId, captured);
        }
      }, listener);
    });
  }

  function renderCacheTab(d: UsageSummary) {
    if (!isUsageViewOpen() || usageTab !== 'cache') return;
    retireRender(); bodyEvents = new AbortController();
    const generation = renderGeneration;
    const body = element('usageViewBody'), totals = d.totals || {};
    body.classList.remove('usage-refreshing');
    const prompt = (tokens?: Tokens) => (tokens?.input || 0) + (tokens?.cacheRead || 0) + (tokens?.cacheWrite || 0);
    const timing = (bucket: UsageBucket) => {
      if (!bucket.measured && !bucket.ttftCount) return 'No response timings recorded';
      const parts: string[] = [];
      const eff = formatTokSpeed(bucket.genOutput, bucket.genMs);
      if (eff) parts.push(eff);
      if (bucket.ttftCount) parts.push(`${((bucket.ttftMs || 0) / bucket.ttftCount / 1000).toFixed(1)}s TTFT`);
      if (bucket.measured) {
        parts.push(`${((bucket.durationMs || 0) / bucket.measured / 1000).toFixed(1)}s average`, `${((bucket.slowestMs || 0) / 1000).toFixed(1)}s slowest`, `${bucket.measured} measured`);
      }
      return parts.join(' · ');
    };
    const rows = (d.groups?.models || [])
      .filter(model => !usageModelFilter.size || usageModelFilter.has(model.key || ''))
      .map(model => `<div class="usage-row">
        <span class="usage-row-name">${escapeHtml(shortModelName(model.model || model.key))}<small>${escapeHtml(model.provider || '')}</small></span>
        <span class="usage-row-meta">${formatCacheStat(model.tokens?.cacheRead, model.tokens?.cacheWrite, model.tokens?.input)} · ${timing(model)}</span>
      </div>`).join('');
    body.innerHTML = `<div class="usage-ranges">${usageRangesHtml()}</div>
      ${d.indexing ? '<div class="usage-notice">History is indexing; totals will refresh…</div>' : ''}
      ${usageHostErrors.length ? `<div class="usage-notice">Not counted: ${escapeHtml(usageHostErrors.join(', '))} did not answer.</div>` : ''}
      ${usageHostPending.length ? `<div class="usage-notice">Still counting ${escapeHtml(usageHostPending.join(', '))}…</div>` : ''}
      <div class="usage-total-line"><strong>${formatTokens(totals.tokens?.cacheRead)} cached read</strong> · ${formatTokens(totals.tokens?.cacheWrite)} cache write · ${prompt(totals.tokens) ? Math.round((totals.tokens?.cacheRead || 0) / prompt(totals.tokens) * 100) : 0}% prompt cache hit</div>
      <div class="usage-token-line">${formatTokens(totals.tokens?.input)} uncached input · ${timing(totals)}</div>
      <div class="usage-notice">Response timings include generation and overhead, not just prompt-cache lookup. The index does not record cache lookup latency separately.</div>
      ${usageModelFilter.size ? '<div class="usage-filter-note">Model filter from Usage applies here.</div>' : ''}
      <section class="usage-section"><h4>By model</h4>${rows || '<small class="usage-empty">No usage in this range.</small>'}</section>
      <div id="usageCacheLifetimes"></div>`;
    wireRangeButtons(body, () => generation === renderGeneration);
    renderCacheLifetimes();
  }

  function renderUsageView(d: UsageSummary) {
    if (!isUsageViewOpen() || usageTab !== 'usage') return;
    retireRender(); bodyEvents = new AbortController();
    const generation = renderGeneration;
    const owns = () => generation === renderGeneration && isUsageViewOpen();
    const listener = { signal: bodyEvents.signal };
    const body = element('usageViewBody');
    body.classList.remove('usage-refreshing');
    const t = d.totals || {}, h = d.headlineCosts || {};
    const hu = d.headlineCostUnavailable || {};
    const budget = d.monthlyBudgetUsd;

    const hbb = d.headlineCostsByBucket || {};
    const kpis = [['Today', 'today'], ['Last 7 days', 'days7'], ['Last 30 days', 'days30'], ['This month', 'month']]
      .map(([label, key]) => {
        const title = [usageCostBreakdown(hbb[key]),
          hu[key] ? `${hu[key]} unpriced calls are omitted from this estimate` : null].filter(Boolean).join('\n');
        return `<div class="usage-kpi"${title ? ` title="${escapeHtml(title)}"` : ''}><small>${label}</small><strong>${formatUsageCost(h[key], hu[key])}</strong></div>`;
      }).join('');

    let budgetHtml = '';
    if (budget) {
      if (finite(h.month)) {
        const pct = Math.min(100, h.month / budget * 100);
        const cls = pct >= 100 ? ' over' : pct >= 80 ? ' warn' : '';
        const partial = hu.month ? ` · ${hu.month} unpriced calls omitted` : '';
        budgetHtml = `<div class="usage-budget${cls}"><div class="usage-budget-track"><div class="usage-budget-fill" style="width:${pct.toFixed(1)}%"></div></div><small>${formatUsageCost(h.month, hu.month)} of ~$${Number(budget).toFixed(2)} monthly budget${partial}${pct >= 100 ? ' — over budget' : ''}</small></div>`;
      }
      else {
        budgetHtml = `<div class="usage-budget"><small>Budget tracking unavailable${hu.month ? ` — ${hu.month} calls have unavailable pricing` : ''}.</small></div>`;
      }
    }

    const perfSummary = bucketPerfTooltip(t);
    const summary = `<div class="usage-total-line"><strong>${formatUsageCost(t.costs?.total, t.costUnavailable?.total)}</strong> · ${t.calls || 0} calls · ${formatTokens(usageDisplayTokens(t.tokens))} tokens in ${USAGE_RANGE_LABELS[d.range || ''] || 'the selected range'}</div>` +
      `<div class="usage-token-line">${formatTokens(t.tokens?.input)} in · ${formatTokens(t.tokens?.output)} out · cache ${formatCacheStat(t.tokens?.cacheRead, t.tokens?.cacheWrite, t.tokens?.input)}</div>` +
      (perfSummary ? `<div class="usage-perf-line">${escapeHtml(perfSummary)}</div>` : '');
    const filterNote = usageModelFilter.size
      ? `<div class="usage-filter-note">Filtered to ${[...usageModelFilter].map(r => `<b title="${escapeHtml(r)}">${escapeHtml(shortModelName(r))}</b>`).join(', ')}<button class="usage-range-btn" data-clear-models>✕ clear</button></div>`
      : '';

    // One metric drives the chart, tooltip, day detail and breakdown bars alike.
    const metric = usageSort === 'tokens' ? 'tokens' : finite(t.costs?.total) && t.costs.total > 0 ? 'cost' : 'calls';
    const sortCtl = `<span class="usage-sort"><small>Show</small>${[['cost', 'Cost'], ['tokens', 'Tokens']]
      .map(([v, l]) => `<button class="usage-range-btn${usageSort === v ? ' active' : ''}" data-sort="${v}">${l}</button>`).join('')}</span>`;
    // Series slots follow the range's top active models so chart, legend and
    // model-share agree on colors.
    const activeModels = (d.groups?.models || []).filter(m => !usageModelFilter.size || usageModelFilter.has(m.key || ''));
    const daily = d.daily || [];
    const buckets = daily.length > 90 ? aggregateUsageWeekly(daily) : daily;
    const seriesRefs = activeModels.slice(0, 5).map(m => m.key || '');
    usageChart = { buckets, seriesRefs, metric, activeModelCount: activeModels.length, stack: metric === 'cost' ? usageStack : 'models' };
    const showChart = d.range !== '1' && buckets.length > 1 && (t.calls || 0) > 0;
    // Bucket stacking only exists for spend; a token/call stack would be a second metric.
    const stackCtl = showChart && metric === 'cost'
      ? `<span class="usage-sort"><small>Stack</small>${[['models', 'Models'], ['buckets', 'Cost buckets']]
        .map(([v, l]) => `<button class="usage-range-btn${usageChart?.stack === v ? ' active' : ''}" data-stack="${v}">${l}</button>`).join('')}</span>`
      : '';
    const chartSection = showChart
      ? `<section class="usage-section"><h4>${USAGE_METRIC_LABELS[metric]} per ${buckets === daily ? 'day' : 'week'}</h4><div class="usage-chart" id="usageChart"></div></section>`
      : '';
    if (d.range === '1' && daily.length) usageSelectedDay = daily[daily.length - 1].day;

    body.innerHTML = `
      <div class="usage-kpis">${kpis}</div>
      ${budgetHtml}
      ${d.indexing ? '<div class="usage-notice">History is indexing; totals will refresh…</div>' : ''}
      ${usageHostErrors.length ? `<div class="usage-notice">Not counted: ${escapeHtml(usageHostErrors.join(', '))} did not answer.</div>` : ''}
      ${usageHostPending.length ? `<div class="usage-notice">Still counting ${escapeHtml(usageHostPending.join(', '))}…</div>` : ''}
      <div class="usage-ranges">${usageRangesHtml()}${sortCtl}${stackCtl}</div>
      ${(t.calls || 0) === 0 ? '<div class="usage-state">No usage in this range.</div>' : summary}
      ${filterNote}
      ${usageBucketShareHtml(t)}
      ${chartSection}
      <div id="usageDayDetail"></div>
      <div id="usageProvidersSlot"></div>
      ${usageModelShareHtml(d, metric)}
      ${usageBotsHtml(d, metric)}
      <div class="usage-columns">
        ${usageGroupListHtml('Workspaces', d.groups?.workspaces, 'workspace', metric)}
        ${usageGroupListHtml(d.botsSeparated ? 'Interactive sessions' : 'Sessions', d.groups?.sessions, 'session', metric)}
      </div>
      ${d.unpricedModelCalls ? `<div class="usage-notice">* Known priced usage only; ${countLabel(d.unpricedModelCalls, 'call')} ${d.unpricedModelCalls === 1 ? 'has' : 'have'} unavailable pricing and ${d.unpricedModelCalls === 1 ? 'is' : 'are'} omitted.</div>` : ''}
    `;
    wireRangeButtons(body, owns);
    body.querySelectorAll<HTMLElement>('[data-sort]').forEach(button => button.addEventListener('click', () => {
      const sort = button.dataset.sort; if (owns() && (sort === 'cost' || sort === 'tokens')) setUsageSort(sort);
    }, listener));
    body.querySelectorAll<HTMLElement>('[data-stack]').forEach(button => button.addEventListener('click', () => {
      const stack = button.dataset.stack; if (owns() && (stack === 'models' || stack === 'buckets')) setUsageStack(stack);
    }, listener));
    body.querySelector('[data-clear-models]')?.addEventListener('click', () => { if (owns()) clearUsageModelFilter(); }, listener);
    body.querySelectorAll<HTMLElement>('[data-model-ref]').forEach(row => {
      const ref = row.dataset.modelRef;
      const activate = () => { if (owns() && ref) toggleUsageModelFilter(ref); };
      row.addEventListener('click', activate, listener);
      row.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); activate(); } }, listener);
    });
    body.querySelectorAll<HTMLElement>('[data-session-id]').forEach(row => {
      const id = row.dataset.sessionId, host = row.dataset.sessionHost || null;
      const endpoint = options.host(host); const captured = endpoint ? Object.freeze({ ...endpoint }) : null;
      row.addEventListener('click', () => {
        if (owns() && id && captured && sameHost(captured)) void openUsageSession(id, host, captured);
      }, listener);
    });
    if (showChart) drawUsageChart();
    renderProvidersSlot();
    renderUsageDayDetail();
  }

  /**
   * A stopped or retired session (a bot, say) is listed only once previous sessions load: resolve it on its
   * own host before leaving Usage, and stay in Usage when it cannot be found.
   */
  async function openUsageSession(id: string, host: string | null, captured: UsageHost): Promise<void> {
    const navigation = ++usageNavigation;
    if (!options.findSession(id, host)) await options.loadHostPrevious(host);
    if (disposed || navigation !== usageNavigation || !isUsageViewOpen() || !sameHost(captured) || !options.findSession(id, host)) return;
    closeUsageView(); void options.selectSession(id, { host });
  }

  // Geometry uses the holder's live width; resize redraws rather than scaling a stale viewBox.
  function drawUsageChart() {
    if (!isUsageViewOpen()) return;
    chartEvents.abort(); chartEvents = new AbortController();
    const generation = renderGeneration;
    const owns = () => generation === renderGeneration && isUsageViewOpen();
    const holder = document.getElementById('usageChart');
    if (!holder || !usageChart) return;
    const { buckets, seriesRefs, metric } = usageChart;
    const stackBuckets = usageChart.stack === 'buckets';
    const width = Math.max(280, holder.clientWidth || 0);
    const max = Math.max(...buckets.map(b => usageMetricValue(b, metric)));
    const { step, top, ticks } = niceTicks(max);
    const dec = (String(step).split('.')[1] || '').length;
    const fmtTick = (v: number) => metric === 'cost' ? (v === 0 ? '$0' : '$' + v.toFixed(dec)) : formatTokens(v);

    const yLabelW = Math.max(...ticks.map(v => fmtTick(v).length)) * 6.5 + 12;
    const margin = { top: 8, right: 4, bottom: 22, left: Math.ceil(yLabelW) };
    const plotH = 170;
    const height = margin.top + plotH + margin.bottom;
    const plotW = Math.max(60, width - margin.left - margin.right);
    const n = buckets.length;
    const band = plotW / n;
    const barW = Math.max(2, Math.min(24, band - 2));
    const yFor = (v: number) => margin.top + plotH - (top > 0 ? v / top * plotH : 0);

    const parts = [];
    for (const v of ticks) {
      const y = yFor(v);
      if (v > 0) parts.push(`<line class="grid" x1="${margin.left}" x2="${margin.left + plotW}" y1="${y}" y2="${y}"/>`);
      parts.push(`<text class="tick" x="${margin.left - 6}" y="${y + 3}" text-anchor="end">${fmtTick(v)}</text>`);
    }
    parts.push(`<line class="axis" x1="${margin.left}" x2="${margin.left + plotW}" y1="${yFor(0)}" y2="${yFor(0)}"/>`);
    const stride = Math.max(1, Math.ceil(n / Math.max(3, Math.floor(plotW / 80))));
    for (let i = 0; i < n; i++) {
      if ((n - 1 - i) % stride !== 0) continue;
      const x = margin.left + band * (i + 0.5);
      parts.push(`<text class="tick" x="${x}" y="${margin.top + plotH + 15}" text-anchor="middle">${formatUsageDay(buckets[i].day)}</text>`);
    }

    let anyOther = false;
    for (let i = 0; i < n; i++) {
      const b = buckets[i];
      const total = usageMetricValue(b, metric);
      const segs = [];
      if (stackBuckets) {
        USAGE_COST_BUCKETS.forEach(([key, , cls]) => {
          const v = finite(b.costs?.[key]) ? b.costs[key] : 0;
          if (v > 0) segs.push({ cls, v });
        });
        // Older recordings can carry a total with no component split.
        const unattributed = usageUnattributedCost(b.costs);
        if (unattributed > 1e-12) {
          segs.push({ cls: 'sother', v: unattributed });
          anyOther = true;
        }
      } else {
        const byRef = new Map((b.models || []).map(m => [m.ref, m]));
        let known = 0;
        seriesRefs.forEach((ref, s) => {
          const model = byRef.get(ref);
          const v = model ? usageModelValue(model, metric) : 0;
          known += v;
          if (v > 0) segs.push({ cls: 's' + (s + 1), v });
        });
        const other = Math.max(0, total - known);
        if (other > 0) { segs.push({ cls: 'sother', v: other }); anyOther = true; }
      }

      const x = margin.left + band * i + (band - barW) / 2;
      const label = ((b.days || 1) > 1 ? `Week of ${formatUsageDay(b.day)}` : formatUsageDay(b.day, 'long')) + ': ' +
        (metric === 'cost' ? formatUsageCost(b.costs?.total, b.costUnavailable?.total)
          : metric === 'tokens' ? `${formatTokens(usageDisplayTokens(b.tokens))} tokens`
          : `${b.calls} calls`);
      const seg = [];
      let cursor = yFor(0);
      for (let sI = 0; sI < segs.length; sI++) {
        const hPx = top > 0 ? segs[sI].v / top * plotH : 0;
        if (hPx <= 0) continue;
        const isTop = sI === segs.length - 1;
        const drawH = Math.max(0.75, hPx - (isTop ? 0 : 2));
        const yTop = cursor - hPx;
        if (isTop) {
          const r = Math.min(3, barW / 2, drawH);
          seg.push(`<path class="seg ${segs[sI].cls}" d="M${x},${(yTop + drawH).toFixed(1)} V${(yTop + r).toFixed(1)} Q${x},${yTop.toFixed(1)} ${x + r},${yTop.toFixed(1)} H${(x + barW - r).toFixed(1)} Q${x + barW},${yTop.toFixed(1)} ${x + barW},${(yTop + r).toFixed(1)} V${(yTop + drawH).toFixed(1)} Z"/>`);
        } else {
          seg.push(`<rect class="seg ${segs[sI].cls}" x="${x}" y="${yTop.toFixed(1)}" width="${barW.toFixed(1)}" height="${drawH.toFixed(1)}"/>`);
        }
        cursor = yTop;
      }
      parts.push(`<g class="usage-col${b.day === usageSelectedDay ? ' selected' : ''}" data-i="${i}" tabindex="0" role="button" aria-label="${escapeHtml(label)}"><rect class="hit" x="${margin.left + band * i}" y="${margin.top}" width="${band.toFixed(2)}" height="${plotH}"/>${seg.join('')}</g>`);
    }

    const legendItems = stackBuckets
      ? USAGE_COST_BUCKETS.map(([, label, cls]) => `<span class="usage-legend-item"><i class="swatch ${cls}"></i>${escapeHtml(label)}</span>`)
      : seriesRefs.map((ref, i) =>
        `<span class="usage-legend-item" title="${escapeHtml(ref)}"><i class="swatch s${i + 1}"></i>${escapeHtml(shortModelName(ref))}</span>`);
    if (stackBuckets && anyOther)
      legendItems.push('<span class="usage-legend-item"><i class="swatch sother"></i>Unattributed</span>');
    else if (!stackBuckets && (anyOther || usageChart.activeModelCount > seriesRefs.length))
      legendItems.push('<span class="usage-legend-item"><i class="swatch sother"></i>other</span>');

    holder.innerHTML = `<svg width="${width}" height="${height}" role="img" aria-label="${USAGE_METRIC_LABELS[metric]} per ${(buckets[0]?.days || 1) > 1 ? 'week' : 'day'}">${parts.join('')}</svg>` +
      (legendItems.length > 1 ? `<div class="usage-legend">${legendItems.join('')}</div>` : '');

    const listener = { signal: chartEvents.signal };
    const column = (event: Event) => event.target instanceof Element ? event.target.closest<SVGElement>('.usage-col') : null;
    holder.addEventListener('pointermove', event => {
      if (!owns()) return; const g = column(event), bucket = g ? buckets[Number(g.dataset.i)] : null;
      if (!bucket) { hideUsageTooltip(); return; } showUsageTooltip(bucket, event);
    }, listener);
    holder.addEventListener('pointerleave', () => { if (owns()) hideUsageTooltip(); }, listener);
    const activate = (event: Event) => { const g = column(event), bucket = g ? buckets[Number(g.dataset.i)] : null; if (owns() && bucket) toggleUsageDay(bucket.day); };
    holder.addEventListener('click', activate, listener);
    holder.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); activate(event); } }, listener);

  }

  function toggleUsageDay(day: string | null) {
    if (!isUsageViewOpen()) return;
    usageSelectedDay = usageSelectedDay === day ? null : day;
    document.querySelectorAll<SVGElement>('#usageChart .usage-col').forEach(g => {
      g.classList.toggle('selected', usageChart?.buckets[Number(g.dataset.i)]?.day === usageSelectedDay);
    });
    renderUsageDayDetail();
  }

  function renderUsageDayDetail() {
    if (!isUsageViewOpen()) return;
    detailEvents.abort(); detailEvents = new AbortController();
    const generation = renderGeneration, day = usageSelectedDay;
    const holder = document.getElementById('usageDayDetail');
    if (!holder) return;
    const bucket = usageChart?.buckets?.find(b => b.day === usageSelectedDay)
      || (usageData?.range === '1' ? usageData.daily?.[usageData.daily.length - 1] : null);
    if (!bucket || !usageSelectedDay) { holder.innerHTML = ''; return; }
    const metric = usageChart?.metric || 'cost';
    const title = (bucket.days || 1) > 1
      ? `Week of ${formatUsageDay(bucket.day)} <small>· ${bucket.days} days</small>`
      : formatUsageDay(bucket.day, 'long');
    const tok = bucket.tokens || {};
    const effSpeed = formatTokSpeed(bucket.genOutput, bucket.genMs);
    const streamSpeed = formatTokSpeed(bucket.streamOutput, bucket.streamMs);
    const avgTtft = bucket.ttftCount ? formatLatency((bucket.ttftMs || 0) / bucket.ttftCount) : null;
    const stats = [
      ['Estimated spend', formatUsageCost(bucket.costs?.total, bucket.costUnavailable?.total)],
      ['Calls', String(bucket.calls || 0)],
      ['Tokens in / out', `${formatTokens(tok.input)} / ${formatTokens(tok.output)}`],
      ['Cache', formatCacheStat(tok.cacheRead, tok.cacheWrite, tok.input)],
      ...(effSpeed ? [['Effective speed', streamSpeed && streamSpeed !== effSpeed ? `${effSpeed} (${streamSpeed} stream)` : effSpeed]] : []),
      ...(avgTtft ? [['Avg TTFT', avgTtft]] : []),
      ...(finite(bucket.costs?.total)
        ? [
            ...USAGE_COST_BUCKETS.map(([key, label]) => [label, formatEstimatedCost(bucket.costs?.[key])]),
            ...(usageUnattributedCost(bucket.costs) > 1e-12
              ? [['Unattributed', formatEstimatedCost(usageUnattributedCost(bucket.costs))]] : []),
          ]
        : []),
    ].map(([k, v]) => `<div><small>${k}</small><strong>${v}</strong></div>`).join('');
    const rows = (bucket.models || []).map(m => {
      const meta = [`${m.calls} calls`, `${formatTokens(usageDisplayTokens(m.tokens))} tok`];
      if (usageDisplayTokens(m.tokens) > 0) meta.push(usageTokensDetail(m.tokens));
      if (metric === 'cost') meta.push(formatUsageCost(m.cost, m.costUnavailable?.total));
      return `
      <div class="usage-row" title="${escapeHtml(m.ref)}">
        <i class="swatch ${usageSlot(m.ref)}"></i>
        <span class="usage-row-name">${escapeHtml(shortModelName(m.model || m.ref))}<small>${escapeHtml(m.provider || '')}</small></span>
        <span class="usage-row-meta">${meta.join(' · ')}</span>
      </div>`;
    }).join('');
    holder.innerHTML = `<section class="usage-day-detail">
      <div class="usage-day-detail-header"><h4>${title}</h4><button class="btn-icon" title="Close details" data-close-day>✕</button></div>
      <div class="usage-day-stats">${stats}</div>
      ${rows || '<small class="usage-empty">No usage this day.</small>'}
    </section>`;
    holder.querySelector('[data-close-day]')?.addEventListener('click', () => { if (generation === renderGeneration && day === usageSelectedDay) toggleUsageDay(day); }, { signal: detailEvents.signal });
  }

  function providerMetadata(provider: string, limitReport: Pick<UsageLimitReport, 'planType' | 'limits'> | undefined) {
    const planType = limitReport?.planType || null;
    let quota: string | null = null;
    if (limitReport?.limits?.length) {
      const top = limitReport.limits.reduce((a, b) => b.usedFraction > a.usedFraction ? b : a);
      quota = `${Math.round(top.usedFraction * 100)}% ${top.windowLabel || top.label} quota`;
    }
    const ttls = new Set<string>();
    for (const host of cacheLifetimeHosts) {
      for (const row of host.rows) {
        if (row.provider === provider && row.effective?.retention) ttls.add(row.effective.retention);
      }
    }
    return { planType, quota, ttl: ttls.size ? `${[...ttls].join('/')} TTL` : null };
  }

  function deriveProvidersFromModels(models: readonly UsageGroup[] | undefined): UsageGroup[] {
    const map = new Map<string, UsageGroup & ReturnType<typeof emptyMergedUsage> & { _apis: Set<string>; _models: Set<string> }>();
    for (const m of models || []) {
      const key = m.provider || 'unknown';
      let row = map.get(key);
      if (!row) {
        row = { key, provider: key, ...emptyMergedUsage(), _apis: new Set(), _models: new Set() };
        map.set(key, row);
      }
      addMergedUsage(row, m);
      for (const api of m.apis || []) row._apis.add(api);
      if (m.key) row._models.add(m.key);
    }
    return [...map.values()].map(({ _apis, _models, ...rest }) => ({
      ...rest,
      unpricedCalls: rest.costUnavailable.total,
      priced: !rest.costUnavailable.total,
      ...(_apis.size ? { apis: [..._apis].sort() } : {}),
      ...(_models.size ? { models: [..._models], modelCount: _models.size } : {}),
    }));
  }

  function usageProvidersHtml(d: UsageSummary, metric: UsageMetric) {
    const providers = d.groups?.providers?.length ? d.groups.providers : deriveProvidersFromModels(d.groups?.models);
    if (!providers.length) return '';
    const filtered = usageModelFilter.size > 0;
    const refsFor = (p: UsageGroup): string[] => p.models?.length
      ? [...p.models]
      : (d.groups?.models || []).filter(m => (m.provider || 'unknown') === (p.provider || p.key || 'unknown')).flatMap(m => m.key ? [m.key] : []);
    const isOn = (refs: readonly string[]) => !filtered || refs.some(ref => usageModelFilter.has(ref));
    const val = (p: UsageGroup) => usageGroupValue(p, metric);
    const active = providers.filter(p => isOn(refsFor(p)));
    const total = active.reduce((s, p) => s + val(p), 0);
    const maxV = Math.max(1e-9, ...providers.map(val));
    const { reports } = mergeUsageLimits(limitEntries(false));
    const rows = providers.map(p => {
      const name = p.provider || p.key || 'unknown';
      const refs = refsFor(p);
      const on = isOn(refs);
      const share = on && total > 0 ? val(p) / total : 0;
      const pct = share > 0 ? (share * 100 < 1 ? (share * 100).toFixed(1) : Math.round(share * 100)) + '%' : '—';
      const extra = providerMetadata(name, reports.find(report => report.provider === name));
      const badges: string[] = [];
      if (extra.planType) badges.push(extra.planType);
      if (p.apis?.length) badges.push(p.apis.map(shortApiLabel).join(', '));
      const modelCount = p.modelCount || refs.length;
      if (modelCount > 0) badges.push(countLabel(modelCount, 'model'));
      if (p.fastCalls) badges.push(countLabel(p.fastCalls, 'fast call'));
      if (extra.ttl) badges.push(extra.ttl);
      if (extra.quota) badges.push(extra.quota);
      const perf = bucketPerfParts(p, { stream: true, response: true });
      const spend = `${formatUsageCost(p.costs?.total, p.unpricedCalls)}${p.unpricedCalls ? ` · ${p.unpricedCalls} unpriced` : ''}`;
      const detail = usageDisplayTokens(p.tokens) > 0 ? ` · ${usageTokensDetail(p.tokens)}` : '';
      const perfMeta = perf.length ? ` · ${perf.join(' · ')}` : '';
      const tooltip = [
        name,
        refs.length ? `Models: ${refs.map(shortModelName).join(', ')}` : null,
        bucketPerfTooltip(p),
        usageCostBreakdown(p.costs),
      ].filter(Boolean).join('\n');
      const canToggle = refs.length > 0;
      const toggleAttrs = canToggle
        ? ` data-provider-models="${escapeHtml(refs.join(','))}" role="button" tabindex="0" aria-pressed="${on}"`
        : '';
      return `<div class="usage-row usage-bar-row usage-provider-row${canToggle ? ` model-toggle${filtered ? (on ? ' on' : ' off') : ''}` : ''}"${toggleAttrs} title="${escapeHtml(tooltip)}${canToggle ? ' — click to toggle provider filter' : ''}">
        <span class="usage-row-name"><strong>${escapeHtml(name)}</strong>${badges.length ? `<small class="usage-provider-badges">${escapeHtml(badges.join(' · '))}</small>` : ''}</span>
        <span class="usage-row-meta">${pct} · ${p.calls || 0} calls${perfMeta} · ${formatTokens(usageDisplayTokens(p.tokens))} tok${detail} · ${escapeHtml(spend)}</span>
        <span class="usage-row-bar" style="width:${(val(p) / maxV * 100).toFixed(1)}%"></span>
      </div>`;
    }).join('');
    return `<section class="usage-section"><h4>Providers <small class="usage-hint">click to filter</small></h4>${rows}</section>`;
  }

  function renderProvidersSlot() {
    if (!isUsageViewOpen() || usageTab !== 'usage' || !usageData) return;
    const holder = document.getElementById('usageProvidersSlot');
    if (!holder) return;
    providerEvents.abort(); providerEvents = new AbortController();
    const generation = renderGeneration;
    const owns = () => generation === renderGeneration && isUsageViewOpen() && usageTab === 'usage';
    const listener = { signal: providerEvents.signal };
    const metric = usageChart?.metric || 'cost';
    holder.innerHTML = usageProvidersHtml(usageData, metric);
    holder.querySelectorAll<HTMLElement>('[data-provider-models]').forEach(row => {
      const refs = (row.dataset.providerModels || '').split(',').filter(Boolean);
      const activate = () => { if (owns() && refs.length) toggleUsageProviderFilter(refs); };
      row.addEventListener('click', activate, listener);
      row.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); activate(); } }, listener);
    });
  }

  // Follows the model filter through `totals`; unpriced calls stay out of the
  // bar and are named in the heading, like the total line's `*`.
  function usageBucketShareHtml(t: UsageBucket) {
    if (!finite(t.costs?.total) || t.costs.total <= 0) return '';
    const total = t.costs.total, unpriced = t.costUnavailable?.total || 0;
    const segs = [], legend = [];
    for (const [key, label, cls] of USAGE_COST_BUCKETS) {
      const v = finite(t.costs[key]) ? t.costs[key] : 0;
      const share = v / total;
      if (share > 0.004) segs.push(`<span class="${cls}" style="flex-grow:${(share * 1000).toFixed(1)}" title="${escapeHtml(label)}"></span>`);
      legend.push(`<span class="usage-legend-item"><i class="swatch ${cls}"></i>${escapeHtml(label)} <b>${formatEstimatedCost(v)}</b> <small>${Math.round(share * 100)}%</small></span>`);
    }
    const unattributed = usageUnattributedCost(t.costs);
    if (unattributed > 1e-12) {
      const share = unattributed / total;
      if (share > 0.004) segs.push(`<span class="sother" style="flex-grow:${(share * 1000).toFixed(1)}" title="Unattributed"></span>`);
      legend.push(`<span class="usage-legend-item"><i class="swatch sother"></i>Unattributed <b>${formatEstimatedCost(unattributed)}</b> <small>${Math.round(share * 100)}%</small></span>`);
    }
    return `<section class="usage-section"><h4>Spend by bucket${unpriced ? ` <small class="usage-hint">${countLabel(unpriced, 'unpriced call')} omitted</small>` : ''}</h4>
      <div class="usage-share-bar">${segs.join('')}</div>
      <div class="usage-legend">${legend.join('')}</div></section>`;
  }

  // The per-model table doubles as the chart's WCAG twin and as the filter's
  // facet control: it is never filtered, selected rows keep their slot color.
  function usageModelShareHtml(d: UsageSummary, metric: UsageMetric) {
    const models = d.groups?.models || [];
    const filtered = usageModelFilter.size > 0;
    if (!models.length && !filtered) return '';
    const isOn = (ref: string | undefined) => !filtered || usageModelFilter.has(ref || '');
    const val = (m: UsageGroup) => usageGroupValue(m, metric);
    const active = models.filter(m => isOn(m.key));
    const total = active.reduce((s, m) => s + val(m), 0);
    const segs = [];
    active.slice(0, 5).forEach(m => {
      const share = total > 0 ? val(m) / total : 0;
      if (share > 0.004) segs.push(`<span class="${usageSlot(m.key)}" style="flex-grow:${(share * 1000).toFixed(1)}" title="${escapeHtml(shortModelName(m.key))}"></span>`);
    });
    const restShare = total > 0 ? active.slice(5).reduce((s, m) => s + val(m), 0) / total : 0;
    if (restShare > 0.004) segs.push(`<span class="sother" style="flex-grow:${(restShare * 1000).toFixed(1)}" title="other models"></span>`);
    const rowHtml = (m: UsageGroup, on: boolean) => {
      const share = on && total > 0 ? val(m) / total : 0;
      const pct = share > 0 ? (share * 100 < 1 ? (share * 100).toFixed(1) : Math.round(share * 100)) + '%' : '—';
      const spend = `${formatUsageCost(m.costs?.total, m.unpricedCalls)}${m.unpricedCalls ? ` · ${m.unpricedCalls} unpriced` : ''}`;
      const detail = usageDisplayTokens(m.tokens) > 0 ? ` · ${usageTokensDetail(m.tokens)}` : '';
      const perf = bucketPerfParts(m);
      const perfMeta = perf.length ? ` · ${perf.join(' · ')}` : '';
      const breakdown = usageCostBreakdown(m.costs);
      const perfTip = bucketPerfTooltip(m);
      return `<div class="usage-row model-toggle${filtered ? (on ? ' on' : ' off') : ''}" data-model-ref="${escapeHtml(m.key)}" role="button" tabindex="0" aria-pressed="${on}" title="${escapeHtml([m.key, perfTip, breakdown].filter(Boolean).join('\n'))} — click to toggle model filter">
        <i class="swatch ${on ? usageSlot(m.key) : 'soff'}"></i>
        <span class="usage-row-name">${escapeHtml(shortModelName(m.model || m.key))}<small>${escapeHtml(m.provider || '')}</small></span>
        <span class="usage-row-meta">${pct} · ${m.calls} calls${perfMeta} · ${formatTokens(usageDisplayTokens(m.tokens))} tok${detail} · ${escapeHtml(spend)}</span>
      </div>`;
    };
    const rows = models.map(m => rowHtml(m, isOn(m.key))).join('');
    // Selected refs with no usage in this range still get a row, or a range
    // switch could strand a filter with nothing visible to untoggle.
    const missing = [...usageModelFilter].filter(ref => !models.some(m => m.key === ref))
      .map(ref => rowHtml({ key: ref, calls: 0, tokens: {}, costs: { total: 0 } }, true)).join('');
    return `<section class="usage-section"><h4>Models <small class="usage-hint">click to filter</small></h4>
      ${segs.length ? `<div class="usage-share-bar">${segs.join('')}</div>` : ''}
      ${rows}${missing}</section>`;
  }

  // Single-hue micro-bars (share of the largest entry): magnitude, not identity.
  function usageGroupListHtml(title: string, rows: readonly UsageGroup[] | undefined, kind: 'workspace' | 'session', metric: UsageMetric) {
    const list = (rows || []).slice(0, 12);
    const val = (x: UsageGroup) => usageGroupValue(x, metric);
    const maxV = Math.max(1e-9, ...list.map(val));
    const items = list.map(x => {
      const name = kind === 'workspace' ? shortCwd(x.key) : (x.name || x.id);
      const sub = kind === 'session' && x.workspace ? shortCwd(x.workspace) : '';
      const spend = `${formatUsageCost(x.costs?.total, x.unpricedCalls)}${x.unpricedCalls ? ` · ${x.unpricedCalls} unpriced` : ''}`;
      const attrs = kind === 'session'
        ? ` data-session-id="${escapeHtml(x.id)}"${x.host ? ` data-session-host="${escapeHtml(x.host)}"` : ''} role="button" tabindex="0"`
        : '';
      // The same path on two machines is two different rows.
      const hostTag = isMultiHost() && x.hostLabel ? `<small class="usage-row-host">${escapeHtml(x.hostLabel)}</small>` : '';
      const detail = usageDisplayTokens(x.tokens) > 0 ? ` · ${usageTokensDetail(x.tokens)}` : '';
      const breakdown = usageCostBreakdown(x.costs);
      return `<div class="usage-row usage-bar-row${kind === 'session' ? ' clickable' : ''}"${attrs} title="${escapeHtml([x.key || x.name || x.id, breakdown].filter(Boolean).join('\n'))}">
        <span class="usage-row-name">${escapeHtml(name)}${sub ? `<small>${escapeHtml(sub)}</small>` : ''}${hostTag}</span>
        <span class="usage-row-meta">${x.calls} calls · ${formatTokens(usageDisplayTokens(x.tokens))} tok${detail} · ${escapeHtml(spend)}</span>
        <span class="usage-row-bar" style="width:${(val(x) / maxV * 100).toFixed(1)}%"></span>
      </div>`;
    }).join('');
    return `<section class="usage-section"><h4>${title}</h4>${items || '<small class="usage-empty">No usage in this range.</small>'}</section>`;
  }

  /**
   * Bots' own model calls, by bot and then by model. They count toward the totals above and are absent
   * from Workspaces and Sessions, so nothing is listed twice. The subtotal and model split are each
   * host's exact pre-cap totals; only the rows are capped. Hidden when no host reports bot usage.
   */
  function usageBotsHtml(d: UsageSummary, metric: UsageMetric) {
    const all = d.botTotals, bots = d.groups?.bots || [];
    if (!all?.calls) return '';
    const whole = usageGroupValue(d.totals || {}, metric);
    const share = whole > 0 ? Math.min(100, Math.round(usageGroupValue(all, metric) / whole * 100)) : 0;
    const spend = (b: UsageBucket) => `${formatUsageCost(b.costs?.total, b.costUnavailable?.total)}${b.costUnavailable?.total ? ` · ${b.costUnavailable.total} unpriced` : ''}`;
    const byModel = all.models.map(m => `${escapeHtml(shortModelName(m.model || m.ref))} ${escapeHtml(spend(m))} (${countLabel(m.calls, 'call')})`).join(' · ');
    const maxV = Math.max(1e-9, ...bots.map(bot => usageGroupValue(bot, metric)));
    const rows = bots.map(bot => {
      const only = bot.models.length === 1 ? bot.models[0] : null;
      const hostTag = isMultiHost() && bot.hostLabel ? `<small class="usage-row-host">${escapeHtml(bot.hostLabel)}</small>` : '';
      const detail = usageDisplayTokens(bot.tokens) > 0 ? ` · ${usageTokensDetail(bot.tokens)}` : '';
      const modelRows = only ? '' : bot.models.map(m => `<div class="usage-row usage-bot-model" title="${escapeHtml([m.ref, usageCostBreakdown(m.costs)].filter(Boolean).join('\n'))}">
        <span class="usage-row-name">${escapeHtml(shortModelName(m.model || m.ref))}<small>${escapeHtml(m.provider || '')}</small></span>
        <span class="usage-row-meta">${m.calls} calls · ${formatTokens(usageDisplayTokens(m.tokens))} tok · ${escapeHtml(spend(m))}</span>
      </div>`).join('');
      return `<button type="button" class="usage-row usage-bar-row usage-row-button clickable" data-session-id="${escapeHtml(bot.id)}"${bot.host ? ` data-session-host="${escapeHtml(bot.host)}"` : ''} title="${escapeHtml([bot.name, usageCostBreakdown(bot.costs)].filter(Boolean).join('\n'))}">
        <span class="usage-row-name">${escapeHtml(bot.name)}${only ? `<small>${escapeHtml(shortModelName(only.model || only.ref))}</small>` : ''}${hostTag}</span>
        <span class="usage-row-meta">${bot.calls} calls · ${formatTokens(usageDisplayTokens(bot.tokens))} tok${detail} · ${escapeHtml(spend(bot))}</span>
        <span class="usage-row-bar" style="width:${(usageGroupValue(bot, metric) / maxV * 100).toFixed(1)}%"></span>
      </button>${modelRows}`;
    }).join('');
    const capped = all.botCount > bots.length ? `<h4 data-bots-capped>Top ${bots.length} of ${all.botCount} bots</h4>` : '';
    const partial = d.botsSeparated ? '' : '<div class="usage-notice" data-bots-partial>Partial: some hosts list their bots among sessions.</div>';
    return `<section class="usage-section usage-bots"><h4>Bots <small class="usage-hint">their own model calls; workers they start are listed as sessions</small></h4>
      <div class="usage-token-line"><strong>${escapeHtml(spend(all))}</strong> · ${countLabel(all.calls, 'call')} · ${formatTokens(usageDisplayTokens(all.tokens))} tok · ${share}% of ${USAGE_METRIC_LABELS[metric].toLowerCase()} in range</div>
      ${partial}
      <div class="usage-token-line">${byModel}</div>
      ${capped}
      ${rows}</section>`;
  }

  function ensureUsageTooltip() {
    let el = document.getElementById('usageTooltip');
    if (!el) {
      el = document.createElement('div');
      el.id = 'usageTooltip';
      el.className = 'usage-tooltip';
      document.body.appendChild(el);
    }
    return el;
  }

  // Every series at that X; built with textContent because model names are untrusted.
  function showUsageTooltip(bucket: UsageDay, e: PointerEvent) {
    if (!bucket) return;
    const el = ensureUsageTooltip();
    el.replaceChildren();
    const metric = usageChart?.metric || 'cost';
    const head = document.createElement('div');
    head.className = 'tt-day';
    head.textContent = (bucket.days || 1) > 1 ? `Week of ${formatUsageDay(bucket.day)} · ${bucket.days} days` : formatUsageDay(bucket.day, 'long');
    const total = document.createElement('div');
    total.className = 'tt-total';
    total.textContent = metric === 'cost' ? `${formatUsageCost(bucket.costs?.total, bucket.costUnavailable?.total)} · ${bucket.calls || 0} calls`
      : metric === 'tokens' ? `${formatTokens(usageDisplayTokens(bucket.tokens))} tokens · ${bucket.calls || 0} calls`
      : `${bucket.calls} calls`;
    el.append(head, total);
    const rows: [string, string, number][] = [];
    if (usageChart?.stack === 'buckets' && metric === 'cost') {
      USAGE_COST_BUCKETS.forEach(([key, label, cls]) => {
        rows.push([cls, label, finite(bucket.costs?.[key]) ? bucket.costs[key] : 0]);
      });
      const unattributed = usageUnattributedCost(bucket.costs);
      if (unattributed > 1e-12) rows.push(['sother', 'Unattributed', unattributed]);
    } else {
      const seriesRefs = usageChart?.seriesRefs || [];
      const byRef = new Map((bucket.models || []).map(m => [m.ref, m]));
      seriesRefs.forEach((ref, i) => {
        const m = byRef.get(ref);
        if (m) rows.push(['s' + (i + 1), shortModelName(ref), usageModelValue(m, metric)]);
      });
      let otherV = 0, extra = 0;
      for (const m of bucket.models || []) {
        if (!seriesRefs.includes(m.ref)) { otherV += usageModelValue(m, metric); extra++; }
      }
      if (extra) rows.push(['sother', `other (${countLabel(extra, 'model')})`, otherV]);
    }
    for (const [cls, name, v] of rows) {
      const row = document.createElement('div');
      row.className = 'tt-row';
      const key = document.createElement('i');
      key.className = 'tt-key ' + cls;
      const value = document.createElement('strong');
      value.textContent = metric === 'cost' ? formatEstimatedCost(v) : metric === 'tokens' ? formatTokens(v) : String(v);
      const label = document.createElement('span');
      label.textContent = name;
      row.append(key, value, label);
      el.appendChild(row);
    }
    el.style.display = 'block';
    const pad = 12, r = el.getBoundingClientRect();
    let x = e.clientX + pad;
    if (x + r.width > window.innerWidth - 8) x = Math.max(8, e.clientX - r.width - pad);
    let y = e.clientY - r.height - pad;
    if (y < 8) y = e.clientY + pad;
    el.style.left = x + 'px';
    el.style.top = y + 'px';
  }

  function hideUsageTooltip() {
    const el = document.getElementById('usageTooltip');
    if (el) el.style.display = 'none';
  }

  let usageResizeTimer: ReturnType<typeof setTimeout> | undefined;
  window.addEventListener('resize', () => {
    if (!isUsageViewOpen()) return;
    clearTimeout(usageResizeTimer);
    usageResizeTimer = setTimeout(drawUsageChart, 150);
  }, { signal: events.signal });



  return { open: openUsageView, close: closeUsageView, isOpen: isUsageViewOpen, load: refreshUsageView,
    setRange: setUsageRange, setSort: setUsageSort, setStack: setUsageStack,
    get data() { return usageData as Readonly<UsageSummary> | null; }, get chart() { return usageChart; },
    dispose() { closeUsageView(); events.abort(); document.getElementById('usageTooltip')?.remove(); disposed = true; },
  };
}
