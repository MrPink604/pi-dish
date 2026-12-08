import { createSessionApi, type ApiRequest } from './api-client';
import type { SessionState, HostSessionLists, SessionEntry } from './session-state';
import { createHostSessionLoader } from './host-session-loader';
import type { SessionHost } from './host-session-loader';
import type { HostConnectionEvent } from './host-connections';
import { hostKeyOf } from './host-connections';
import type { HelperHost } from '../core/helper-types';
import { stripQueryField } from '../core/helper-query';
import { hostDisplayLabel } from './helper-identity';
import { queryHosts } from './search-data';
import type { createSidebarActivity } from './sidebar-activity';
import { classifyOriginError, type OriginFailure } from './origin-reachability';
export type SidebarListHost = SessionHost & HelperHost;
const HISTORY_POLL_MAX_AGE_MS = 60_000;
/** Fan-out, polling and indexing timers share the current sidebar query generation. */
export function createSidebarLists(options: {
  document: Document; request: ApiRequest; sessionState: SessionState; activity: ReturnType<typeof createSidebarActivity>;
  hosts: () => readonly SidebarListHost[]; pollable: () => readonly SidebarListHost[]; selfId: () => string | null;
  query: () => string; all: () => boolean; refreshFleet: () => void; connection: (host: SessionHost, event: HostConnectionEvent) => void;
  origin?: { request: ApiRequest; showFailure: (failure: OriginFailure | null) => void };
  askBlocked?: (session: SessionEntry, host: string | null) => void;
}) {
  const { document, sessionState } = options, api = createSessionApi(options.request);
  const originApi = options.origin && createSessionApi(options.origin.request);
  let loadedSelf = false, selfFailures = 0, retrySelfAt = 0;
  let disposed = false, mounted = false, sequence = 0, indexing = false, queriedFor = '';
  let indexingTimer: ReturnType<typeof setTimeout> | null = null, pollTimer: ReturnType<typeof setInterval> | null = null;
  let progress: HTMLElement | null = null;
  const pendingHosts = new Map<string, SidebarListHost>();
  function renderProgress() {
    if (!progress) {
      const filter = document.querySelector('.sidebar-filter');
      if (!filter) return;
      progress = document.createElement('div');
      progress.className = 'sidebar-host-progress';
      progress.setAttribute('role', 'status');
      filter.after(progress);
    }
    const names = [...pendingHosts.values()].map(hostDisplayLabel);
    const text = names.length ? `Loading: ${names.join(', ')}` : '';
    if (progress.textContent !== text) progress.textContent = text;
    progress.title = text;
    progress.style.visibility = names.length ? 'visible' : 'hidden';
  }
  function busy(value: boolean) { if (!disposed) document.querySelector('.sidebar-filter')?.classList.toggle('searching', value); }
  const loader = createHostSessionLoader({
    requestList: (host, path, init) => (host.self && originApi ? originApi : api).list(host, path, init),
    currentSequence: () => sequence, stripHostQuery: query => stripQueryField(query, 'host'),
    onConnection: (host, event) => {
      if (disposed) return;
      if (host.self && options.origin) {
        if (event === 'success') {
          loadedSelf = true;
          selfFailures = retrySelfAt = 0;
          options.origin.showFailure(null);
        } else {
          selfFailures++;
          retrySelfAt = Date.now() + Math.min(5000 * 2 ** (selfFailures - 1), 60000);
          const failure = event === 'blocked' ? 'auth' : classifyOriginError(event.error) ?? 'server';
          if (!loadedSelf || selfFailures >= 2) options.origin.showFailure(failure);
        }
      }
      options.connection(host, event);
    },
    // Hidden tabs skip it; the visibility refresh re-reads the indexing bit.
    onIndexing: () => { if (disposed || indexingTimer) return; indexingTimer = setTimeout(() => { indexingTimer = null; if (document.hidden) return; void refresh(true); }, 1000); },
    beforePublish: (host, next, wireQuery) => {
      if (disposed) return; const hostId = host.hostId || null, selected = sessionState.currentSession;
      if (selected && !document.hidden && (selected.host || null) === hostId) { const fresh = next.active.find(row => row.id === selected.id) || next.previous.find(row => row.id === selected.id); if (fresh) options.activity.mark(selected, fresh.lastActivity); }
      if (!wireQuery) options.activity.prune(hostId, next.active);
    },
    onAnswer: (host, ids, complete, startedAt) => { if (!disposed) sessionState.noteAnswer(host.hostId || null, ids, complete, startedAt); },
    onPublish: query => { if (disposed) return; if (query !== undefined) queriedFor = query; publish(); },
    onError: (host, error) => { if (!disposed && host.self) console.error('Failed to load sessions:', error); },
    onActiveClosed: host => {
      if (disposed || !options.all() || options.query()) return;
      const key = hostKeyOf(host);
      const target = options.pollable().find(entry => hostKeyOf(entry) === key);
      if (target) void loadOne(target, undefined, true, sequence, true);
    },
  });
  // Toast only on false → true; rows that drop out re-arm.
  let askPendingSeen = new Set<string>();
  function noteAskBlocked(parts: readonly HostSessionLists[]) {
    const now = new Set<string>();
    const selected = sessionState.currentSession;
    for (const part of parts) {
      const hostId = part.hostId || null;
      for (const row of part.active || []) {
        if (!row.askPending) continue;
        const key = `${hostId || ''}\n${row.id}`;
        now.add(key);
        // The selected session already shows the ask dialog itself.
        if (!askPendingSeen.has(key) && !(selected && selected.id === row.id && (selected.host || null) === hostId)) options.askBlocked?.(row, hostId);
      }
    }
    askPendingSeen = now;
  }
  function publish() {
    if (disposed) return; indexing = loader.isIndexing(); const parts: HostSessionLists[] = [], hosts: SessionHost[] = [];
    for (const host of options.hosts()) {
      const cache = loader.getCache(host);
      if (cache) { hosts.push(host); parts.push({ hostId: host.hostId || null, ...cache }); }
    }
    const published = sessionState.setSessionLists(parts.length ? parts : [{ hostId: options.selfId(), active: [], previous: [] }]);
    hosts.forEach((host, index) => loader.retainPublished(host, published[index]));
    noteAskBlocked(parts);
  }
  async function loadOne(host: SidebarListHost, query: string | undefined, withPrevious: boolean, current: number, background = false) {
    const key = hostKeyOf(host);
    if (!background) {
      pendingHosts.set(key, host);
      renderProgress();
    }
    try { await loader.load(host, query, withPrevious, current); }
    finally {
      if (!background && !disposed && current === sequence && pendingHosts.get(key) === host) {
        pendingHosts.delete(key);
        renderProgress();
      }
    }
  }
  async function load(query?: string, { withPrevious = options.all(), background = false, respectBackoff = false, reuseFreshHistory = false } = {}) {
    if (disposed) return;
    const current = background ? sequence : ++sequence;
    if (!background) { busy(false); pendingHosts.clear(); }
    const pollable = options.pollable();
    const hosts = queryHosts(pollable, query || '').filter(host => host.self || host.hostId);
    // Even a peer-only search needs an origin check to recover the banner.
    if (respectBackoff && options.origin && !hosts.some(host => host.self)) {
      const self = pollable.find(host => host.self);
      if (self) hosts.push(self);
    }
    renderProgress();
    await Promise.allSettled(hosts.map(host => {
      if (respectBackoff && host.self && Date.now() < retrySelfAt) return;
      const hostWithPrevious = withPrevious && !(reuseFreshHistory && !query && !indexing && loader.hasFreshHistory(host, HISTORY_POLL_MAX_AGE_MS));
      return loadOne(host, query, hostWithPrevious, current, background);
    }));
  }
  /** Readiness is host-local; a slow peer or history scan must not hold a spawn. */
  async function loadHost(hostId: string | null, withPrevious = false, query?: string) {
    if (disposed) return;
    const host = queryHosts(options.pollable(), query || '').find(host => hostId ? host.hostId === hostId : host.self);
    if (host) await loadOne(host, query, withPrevious, sequence);
  }
  function invalidate() { sequence++; loader.retireRequests(); pendingHosts.clear(); renderProgress(); }
  function refresh(respectBackoff = false) { if (disposed) return Promise.resolve(); options.refreshFleet(); return load(options.query() || undefined, { background: true, respectBackoff }); }
  function startPoll() {
    clearInterval(pollTimer ?? undefined);
    pollTimer = null;
    if (disposed || document.hidden) return;
    pollTimer = setInterval(() => {
      if (document.hidden) return;
      options.refreshFleet();
      void load(options.query() || undefined, { background: true, respectBackoff: true, reuseFreshHistory: true });
    }, 10000);
  }
  function onVisibilityChange() {
    if (disposed) return;
    if (document.hidden) { clearInterval(pollTimer ?? undefined); clearTimeout(indexingTimer ?? undefined); pollTimer = indexingTimer = null; return; }
    startPoll();
  }
  // Hidden documents pause background polls; visibility resume triggers one refresh in app.ts and re-arms the interval.
  function mount() {
    if (disposed || mounted) return;
    mounted = true;
    startPoll();
    document.addEventListener?.('visibilitychange', onVisibilityChange);
  }
  function dispose() { if (disposed) return; busy(false); disposed = true; document.removeEventListener?.('visibilitychange', onVisibilityChange); sequence++; clearInterval(pollTimer ?? undefined); clearTimeout(indexingTimer ?? undefined); pollTimer = indexingTimer = null; loader.prune(new Set()); pendingHosts.clear(); progress?.remove(); progress = null; }
  renderProgress();
  return { loader, load, loadHost, refresh: () => refresh(), publish, busy, invalidate, mount, dispose, get indexing() { return indexing; }, get queriedFor() { return queriedFor; } };
}
