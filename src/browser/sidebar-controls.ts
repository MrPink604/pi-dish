import type { SessionState, SessionEntry, SelectionOwner } from './session-state';
import { errorMessage, sendJson, type ApiRequest, type HostEndpoint } from './api-client';
import { sessionKey, sessionRefKey, parseSessionKey } from './helper-identity';
import { buildSessionFamilies, resolveParentKey, sessionFamilyParentId } from './helper-sessions';
import { escapeHtml } from '../core/helper-format';
import type { SessionFamily } from './shared-helper-types';
import { INITIAL_HOST_RENDER_LIMIT, type SidebarProjection } from './sidebar-render';
import { BOT_CLOSED_PREFIX, botClosedKey, botCollapseKey, findBotRevealPath, type SidebarBot } from './bots';

const INITIAL_ALL_RENDER_LIMIT = 24;
const ALL_RENDER_BATCH_SIZE = 24;
const MAX_SAVED_MODES = 8;
const SCROLL_PREFETCH_PX = 250;

/** Sidebar preferences and row actions own their DOM, timers and captured host endpoints. */
export function createSidebarControls(options: {
  document: Document; storage: Pick<Storage, 'getItem' | 'setItem'>; sessionState: SessionState; request: ApiRequest;
  host: (id: string | null) => HostEndpoint | null; render: () => void; closeSidebar: () => void;
  select: (id: string, host: string | null) => void; pending: (id: string) => void; create: (cwd: string, host: string | null) => void;
  refresh: () => Promise<unknown>;
  finishClose: (id: string, host: string | null, owner: SelectionOwner | null) => Promise<unknown>;
  ref: (session: SessionEntry) => string; copy: (text: string) => Promise<unknown>; status: (message: string, type?: string) => void;
  bots?: () => readonly SidebarBot[]; botsHostId?: () => string | null; selfHostId?: () => string | null;
  /** A pending-review child row was tapped: open that review where it can be answered. */
  openReview?: (target: { hostId: string | null; sessionId: string; reviewId: string }) => void;
}) {
  const { document, storage, sessionState } = options, window = document.defaultView!;
  const list = document.getElementById('sessionList')!;
  const lifetime = new AbortController();
  let disposed = false, mounted = false;
  function read(key: string): string[] { try { const value: unknown = JSON.parse(storage.getItem(key) || '[]'); return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []; } catch { return []; } }
  function write(key: string, value: Iterable<string>) { try { storage.setItem(key, JSON.stringify([...value])); } catch {} }
  const collapsed = new Set(read('pi-dish-collapsed-groups')), expanded = new Set(read('pi-dish-expanded-session-families'));
  let pinned = read('pi-dish-pinned-sessions');
  const render = () => { if (!disposed) options.render(); };
  let layout = '', renderedRows = new Map<string, { html: string; element: HTMLElement }>();
  const rowKeys = new WeakMap<Element, string>();
  let lastProjection: SidebarProjection | null = null;
  let lastMode: string | undefined | null = null;
  interface ModeScrollState { scrollTop: number; renderLimit: number; hostLimits: Map<string, number> }
  const modeState = new Map<string, ModeScrollState>();
  let activeLimit = INITIAL_ALL_RENDER_LIMIT, hostLimits = new Map<string, number>(), hasMore = false, loadMorePending = false, suppressAutoLoad = false;
  let pendingScrollKey: string | null = null, restoreTarget: { mode: string; scrollTop: number; renderLimit: number } | null = null;
  let restoreFrame: number | null = null, scrollCheckFrame: number | null = null;
  let sentinelObserver: IntersectionObserver | null = null, observedSentinel: Element | null = null;
  function cancelRestore() { restoreTarget = null; loadMorePending = false; if (restoreFrame !== null) { window.cancelAnimationFrame(restoreFrame); restoreFrame = null; } }
  function saveModeState(mode: string) {
    modeState.delete(mode);
    modeState.set(mode, { scrollTop: list.scrollTop, renderLimit: activeLimit, hostLimits: new Map(hostLimits) });
    if (modeState.size > MAX_SAVED_MODES) { const oldest = modeState.keys().next().value; if (oldest !== undefined) modeState.delete(oldest); }
  }
  const modeQuery = (mode: string | null | undefined) => (mode ? mode.split('\0')[2] ?? '' : '');
  function renderLimitFor(mode: string): number {
    if (mode === lastMode) return activeLimit;
    if (lastMode && modeQuery(lastMode) !== modeQuery(mode)) return INITIAL_ALL_RENDER_LIMIT;
    const saved = modeState.get(mode);
    return saved ? Math.min(saved.renderLimit, INITIAL_ALL_RENDER_LIMIT) : INITIAL_ALL_RENDER_LIMIT;
  }
  function hostRenderLimitsFor(mode: string): ReadonlyMap<string, number> | undefined {
    if (mode !== lastMode && lastMode && modeQuery(lastMode) !== modeQuery(mode)) return undefined;
    const map = mode === lastMode ? hostLimits : modeState.get(mode)?.hostLimits;
    return map?.size ? map : undefined;
  }
  function loadMore() { if (!disposed && hasMore && !loadMorePending && !suppressAutoLoad) { loadMorePending = true; activeLimit += ALL_RENDER_BATCH_SIZE; render(); } }
  function syncSentinel() {
    const sentinel = hasMore ? list.querySelector('.sidebar-scroll-sentinel') : null;
    if (!sentinel) { if (observedSentinel && sentinelObserver) sentinelObserver.unobserve(observedSentinel); observedSentinel = null; return; }
    if (!sentinelObserver && typeof window.IntersectionObserver === 'function') {
      sentinelObserver = new window.IntersectionObserver(entries => {
        if (!disposed && hasMore && entries.some(entry => entry.isIntersecting)) loadMore();
      }, { root: list, rootMargin: `${SCROLL_PREFETCH_PX}px 0px` });
    }
    if (sentinelObserver && observedSentinel !== sentinel) {
      if (observedSentinel) sentinelObserver.unobserve(observedSentinel);
      sentinelObserver.observe(sentinel); observedSentinel = sentinel;
    }
  }
  function scrollPendingTarget() {
    if (!pendingScrollKey) return;
    const element = renderedRows.get(JSON.stringify([pendingScrollKey, 0]))?.element;
    if (!element?.isConnected) return;
    const listRect = list.getBoundingClientRect(), rect = element.getBoundingClientRect();
    if (listRect.height > 0 && (rect.bottom <= listRect.top || rect.top >= listRect.bottom)) {
      // Jumping to a far-down revealed row lands next to the sentinel; suppress its initial fire so intervening rows stay unrendered.
      suppressAutoLoad = true;
      element.scrollIntoView({ block: 'nearest' });
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => { suppressAutoLoad = false; }));
    }
    pendingScrollKey = null;
  }
  interface ToggleAnchor { top: number; find: () => HTMLElement | undefined }
  let toggleAnchor: ToggleAnchor | null = null;
  function pinToggle(control: HTMLElement, find: () => HTMLElement | undefined) {
    toggleAnchor = { top: control.getBoundingClientRect().top - list.getBoundingClientRect().top, find };
  }
  function syncAttributes(target: Element, source: Element) {
    for (const { name } of Array.from(target.attributes)) {
      if (!source.hasAttribute(name)) target.removeAttribute(name);
    }
    for (const { name, value } of Array.from(source.attributes)) {
      if (target.getAttribute(name) !== value) target.setAttribute(name, value);
    }
  }
  function reconcileKey(el: Element): { key: string; leaf: boolean } | null {
    if (el.tagName === 'TEMPLATE' && el.hasAttribute('data-sidebar-row')) return null;
    const classes = el.classList;
    if (classes.contains('session-family-root')) {
      const key = el.getAttribute('data-family-key');
      return key ? { key: 'fam:' + key, leaf: false } : null;
    }
    if (classes.contains('session-family-child')) {
      const first = el.firstElementChild;
      const rowKey = first?.getAttribute('data-sidebar-row') || (first ? rowKeys.get(first) : undefined);
      return rowKey ? { key: 'fam-child:' + rowKey, leaf: false } : null;
    }
    if (classes.contains('session-family-children')) return { key: 'fam-children', leaf: false };
    if (classes.contains('host-section')) {
      const header = el.firstElementChild;
      const key = header?.classList.contains('host-section-header') ? header.getAttribute('data-host-section') : null;
      return key ? { key: 'host:' + key, leaf: false } : null;
    }
    if (classes.contains('host-section-body')) return { key: 'host-body', leaf: false };
    if (classes.contains('host-section-header')) {
      const key = el.getAttribute('data-host-section');
      return key ? { key: 'hdr:host:' + key, leaf: true } : null;
    }
    if (classes.contains('session-segment')) {
      if (classes.contains('pinned-segment')) return { key: 'seg:pinned', leaf: false };
      if (classes.contains('starting-segment')) return { key: 'seg:starting', leaf: false };
      if (classes.contains('ranked-segment')) return { key: 'seg:ranked', leaf: false };
      const header = el.firstElementChild;
      const key = header?.classList.contains('workspace-group-header') ? header.getAttribute('data-cwd') : null;
      return key ? { key: 'seg:' + key, leaf: false } : null;
    }
    if (classes.contains('workspace-group-header')) {
      const key = el.getAttribute('data-cwd');
      if (key) return { key: 'hdr:ws:' + key, leaf: true };
      if (classes.contains('pinned-header')) return { key: 'hdr:pinned', leaf: true };
      if (classes.contains('starting-header')) return { key: 'hdr:starting', leaf: true };
      return null;
    }
    if (classes.contains('workspace-children')) return { key: 'ws-children', leaf: false };
    if (classes.contains('bots-segment')) return { key: 'bots-segment', leaf: false };
    if (classes.contains('bots-header')) return { key: 'hdr:bots', leaf: true };
    if (classes.contains('bot-branch')) {
      const key = el.getAttribute('data-bot-branch');
      return key ? { key: 'bot-branch:' + key, leaf: false } : null;
    }
    if (classes.contains('bot-node')) {
      const key = el.getAttribute('data-bot-id');
      return key ? { key: 'bot-node:' + key, leaf: false } : null;
    }
    if (classes.contains('bot-children')) {
      const key = el.getAttribute('data-bot-children');
      return key ? { key: 'bot-children:' + key, leaf: false } : null;
    }
    if (classes.contains('bot-worker-node')) {
      const family = el.firstElementChild;
      const key = family?.getAttribute('data-family-key');
      return key ? { key: 'bot-worker:' + key, leaf: false } : null;
    }
    if (classes.contains('bot-closed-workers')) {
      const key = el.getAttribute('data-bot-closed-group');
      return key ? { key: 'hdr:bot-closed:' + key, leaf: true } : null;
    }
    if (classes.contains('bot-closed-list')) return { key: 'bot-closed-list', leaf: false };
    if (classes.contains('sidebar-review-row')) {
      const id = el.getAttribute('data-review-id');
      return id ? { key: `rev:${(el.getAttribute('data-review-host') || '').toLowerCase()}:${id}`, leaf: true } : null;
    }
    if (classes.contains('bot-item')) return { key: 'bot-stopped', leaf: true };
    if (classes.contains('starting')) {
      const key = el.getAttribute('data-spawn-id');
      return key ? { key: 'spawn:' + key, leaf: true } : null;
    }
    if (classes.contains('indexing-note')) return { key: 'indexing-note', leaf: true };
    if (classes.contains('empty-session')) return { key: 'empty-session', leaf: true };
    if (classes.contains('host-section-empty')) return { key: 'host-section-empty', leaf: true };
    if (classes.contains('host-offline-note')) return { key: 'host-offline:' + (el.textContent || ''), leaf: true };
    if (classes.contains('scope-hidden-note')) return { key: 'scope-hidden:' + (el.textContent || ''), leaf: true };
    if (classes.contains('sidebar-scroll-sentinel')) return { key: 'scroll-sentinel', leaf: true };
    if (classes.contains('sidebar-load-more-host')) {
      const key = el.getAttribute('data-host-more');
      return key ? { key: 'host-more:' + key, leaf: true } : null;
    }
    return null;
  }
  function liveChildKey(el: Element): string | null {
    const rowKey = rowKeys.get(el);
    if (rowKey !== undefined) return 'row:' + rowKey;
    return reconcileKey(el)?.key ?? null;
  }
  function hydrateSlots(node: ParentNode, next: ReadonlyMap<string, { html: string; element: HTMLElement }>) {
    for (const slot of Array.from(node.querySelectorAll<HTMLElement>('[data-sidebar-row]'))) {
      slot.replaceWith(next.get(slot.dataset.sidebarRow!)!.element);
    }
  }
  /** Reconcile sidebar containers and rows in place so unchanged sections and cards stay attached. */
  function reconcileChildren(
    parent: Element,
    desiredParent: ParentNode,
    next: ReadonlyMap<string, { html: string; element: HTMLElement }>,
    prev: ReadonlyMap<string, { html: string; element: HTMLElement }>,
  ) {
    const liveByKey = new Map<string, Element>();
    for (const child of Array.from(parent.children)) {
      const info = reconcileKey(child);
      if (info && !liveByKey.has(info.key)) liveByKey.set(info.key, child);
    }
    const desiredList = Array.from(desiredParent.children);
    const desiredKeys = new Set<string>();
    for (const desired of desiredList) {
      const rowKey = desired.tagName === 'TEMPLATE' ? desired.getAttribute('data-sidebar-row') : null;
      if (rowKey !== null) desiredKeys.add('row:' + rowKey);
      else {
        const info = reconcileKey(desired);
        if (info) desiredKeys.add(info.key);
      }
    }
    let cursor: Element | null = parent.firstElementChild;
    const dropRemovedCursor = () => {
      while (cursor) {
        const key = liveChildKey(cursor);
        if (key !== null && desiredKeys.has(key)) break;
        const following = cursor.nextElementSibling;
        cursor.remove();
        cursor = following;
      }
    };
    for (const desired of desiredList) {
      dropRemovedCursor();
      const rowKey = desired.tagName === 'TEMPLATE' ? desired.getAttribute('data-sidebar-row') : null;
      if (rowKey !== null) {
        const rowEl = next.get(rowKey)!.element;
        if (rowEl === cursor) {
          cursor = cursor.nextElementSibling;
        } else if (cursor && cursor === prev.get(rowKey)?.element) {
          cursor.replaceWith(rowEl);
          cursor = rowEl.nextElementSibling;
        } else {
          parent.insertBefore(rowEl, cursor);
        }
        continue;
      }
      const info = reconcileKey(desired);
      const existing = info ? liveByKey.get(info.key) : undefined;
      if (existing && info && existing.parentElement === parent) {
        liveByKey.delete(info.key);
        if (existing === cursor) cursor = cursor.nextElementSibling;
        else parent.insertBefore(existing, cursor);
        syncAttributes(existing, desired);
        if (info.leaf) {
          if (existing.innerHTML !== desired.innerHTML) existing.innerHTML = desired.innerHTML;
        } else {
          reconcileChildren(existing, desired, next, prev);
        }
      } else {
        hydrateSlots(desired, next);
        parent.insertBefore(desired, cursor);
      }
    }
    while (cursor) {
      const following = cursor.nextElementSibling;
      cursor.remove();
      cursor = following;
    }
  }
  /** Keep unchanged cards and containers alive, preserving scroll position and viewport anchoring. */
  function updateList(projection: SidebarProjection) {
    if (disposed || drag) return false;
    // An unchanged poll hands back the very projection it rendered last time
    // (the renderer's memo), so there is nothing to compare row by row.
    if (projection === lastProjection) { loadMorePending = false; toggleAnchor = null; scrollPendingTarget(); return false; }
    lastProjection = projection;
    loadMorePending = false;
    const structureChanged = layout !== projection.layout;
    const changed = projection.rows.filter(row => renderedRows.get(row.key)?.html !== row.html);
    if (!structureChanged && !changed.length) {
      lastMode = projection.mode;
      hasMore = !!projection.hasMore;
      toggleAnchor = null;
      scrollPendingTarget();
      syncSentinel();
      return false;
    }
    const pinnedToggle = toggleAnchor;
    toggleAnchor = null;
    closeMenu();
    const focused = document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ? document.activeElement : null;
    let focusKey: string | null = null;
    if (focused) for (const [key, row] of renderedRows) if (row.element.contains(focused)) { focusKey = key; break; }
    const focusSelector = focused && ['.session-pin-btn', '.session-close-btn', '.bot-tree-toggle', '.session-family-toggle', '.bot-edit-btn', '.bot-retire-btn'].find(selector => focused.matches(selector));
    const focusedBotToggle = focused?.matches('.bot-tree-toggle') ? focused.dataset.botToggle || null : null;
    const focusedBotClosed = focused?.matches('.bot-closed-toggle') ? focused.dataset.botClosed || null : null;
    const template = document.createElement('template');
    template.innerHTML = changed.map(row => row.html).join('');
    const elements = Array.from(template.content.children) as HTMLElement[];
    const replacements = new Map(changed.map((row, index) => [row.key, { html: row.html, element: elements[index] }]));
    const next = new Map<string, { html: string; element: HTMLElement }>();
    for (const row of projection.rows) next.set(row.key, replacements.get(row.key) || renderedRows.get(row.key)!);
    const nextMode = projection.mode;
    const preserveScroll = lastMode !== null && nextMode === lastMode;
    let restoreScrollNow = 0;
    if (lastMode !== null && lastMode !== undefined && nextMode !== lastMode) {
      const queryChanged = modeQuery(lastMode) !== modeQuery(nextMode);
      cancelRestore();
      if (queryChanged) {
        if (nextMode) modeState.delete(nextMode);
        activeLimit = INITIAL_ALL_RENDER_LIMIT;
        hostLimits = new Map();
      } else {
        saveModeState(lastMode);
        const saved = nextMode ? modeState.get(nextMode) : undefined;
        hostLimits = saved ? new Map(saved.hostLimits) : new Map();
        if (saved && saved.renderLimit > INITIAL_ALL_RENDER_LIMIT) {
          activeLimit = INITIAL_ALL_RENDER_LIMIT;
          restoreTarget = { mode: nextMode!, scrollTop: saved.scrollTop, renderLimit: saved.renderLimit };
        } else {
          activeLimit = saved?.renderLimit ?? INITIAL_ALL_RENDER_LIMIT;
          restoreScrollNow = saved?.scrollTop ?? 0;
        }
      }
    }
    const savedScrollTop = preserveScroll ? list.scrollTop : 0;
    let anchorCandidates: { key: string; top: number }[] = [];
    const headerAnchors: { attr: 'data-cwd' | 'data-host-section' | 'data-bot-id'; value: string; top: number }[] = [];
    if (savedScrollTop > 0) {
      const listTop = list.getBoundingClientRect().top, listBottom = listTop + list.clientHeight;
      let aboveAnchor: { key: string; top: number } | null = null;
      let firstVisibleKey: string | null = null;
      for (const [key, row] of renderedRows) {
        if (!row.element.isConnected) continue;
        const rect = row.element.getBoundingClientRect();
        if (!rect.height) continue;
        if (rect.bottom <= listTop) {
          if (next.has(key)) aboveAnchor = { key, top: rect.top - listTop };
          continue;
        }
        if (rect.top >= listBottom) break;
        if (firstVisibleKey === null) firstVisibleKey = key;
        if (next.has(key)) anchorCandidates.push({ key, top: rect.top - listTop });
      }
      if (firstVisibleKey !== null && aboveAnchor && !next.has(firstVisibleKey)) {
        anchorCandidates = [aboveAnchor, ...anchorCandidates];
      }
      if (!anchorCandidates.length) {
        for (const el of Array.from(list.querySelectorAll<HTMLElement>('.workspace-group-header[data-cwd], .host-section-header[data-host-section], .bot-node[data-bot-id]'))) {
          const rect = el.getBoundingClientRect();
          if (!rect.height || rect.bottom <= listTop) continue;
          if (rect.top >= listBottom) break;
          const attr = el.hasAttribute('data-cwd') ? 'data-cwd' : el.hasAttribute('data-host-section') ? 'data-host-section' : 'data-bot-id';
          const value = el.getAttribute(attr);
          if (value) headerAnchors.push({ attr, value, top: rect.top - listTop });
        }
        if (!headerAnchors.length && aboveAnchor) anchorCandidates = [aboveAnchor];
      }
    }
    if (structureChanged) {
      template.innerHTML = projection.layout;
      if (list.childElementCount === 0) {
        hydrateSlots(template.content, next);
        list.append(template.content);
      } else {
        reconcileChildren(list, template.content, next, renderedRows);
      }
    } else {
      for (const [key, row] of replacements) renderedRows.get(key)!.element.replaceWith(row.element);
    }
    for (const [key, row] of replacements) rowKeys.set(row.element, key);
    layout = projection.layout; renderedRows = next; lastMode = nextMode; hasMore = !!projection.hasMore;
    let appliedRestore = false;
    if (restoreScrollNow > 0) { list.scrollTop = restoreScrollNow; appliedRestore = true; }
    else if (restoreTarget && nextMode === restoreTarget.mode) {
      if (activeLimit >= restoreTarget.renderLimit || !hasMore) {
        list.scrollTop = restoreTarget.scrollTop;
        restoreTarget = null;
        appliedRestore = true;
      } else if (restoreFrame === null) restoreFrame = window.requestAnimationFrame(() => {
        restoreFrame = null;
        if (!disposed && restoreTarget && lastMode === restoreTarget.mode) { activeLimit = Math.min(restoreTarget.renderLimit, activeLimit + ALL_RENDER_BATCH_SIZE); render(); }
      });
    } else if (!preserveScroll) list.scrollTop = 0;
    if (!appliedRestore && savedScrollTop > 0) {
      if (list.scrollTop !== savedScrollTop) list.scrollTop = savedScrollTop;
      const nextListTop = list.getBoundingClientRect().top;
      let bestDelta: number | null = null;
      if (pinnedToggle) {
        const element = pinnedToggle.find();
        if (element?.isConnected) {
          const rect = element.getBoundingClientRect();
          if (rect.height) bestDelta = (rect.top - nextListTop) - pinnedToggle.top;
        }
      }
      if (bestDelta === null) {
        for (const candidate of anchorCandidates) {
          const element = renderedRows.get(candidate.key)?.element;
          if (!element?.isConnected) continue;
          const rect = element.getBoundingClientRect();
          if (!rect.height) continue;
          const delta = (rect.top - nextListTop) - candidate.top;
          if (bestDelta === null || Math.abs(delta) < Math.abs(bestDelta)) {
            bestDelta = delta;
            if (Math.abs(bestDelta) < 0.5) break;
          }
        }
      }
      if (bestDelta === null && headerAnchors.length) {
        const headers = Array.from(list.querySelectorAll<HTMLElement>('.workspace-group-header[data-cwd], .host-section-header[data-host-section], .bot-node[data-bot-id]'));
        for (const candidate of headerAnchors) {
          const element = headers.find(el => el.getAttribute(candidate.attr) === candidate.value);
          if (!element) continue;
          const rect = element.getBoundingClientRect();
          if (!rect.height) continue;
          const delta = (rect.top - nextListTop) - candidate.top;
          if (bestDelta === null || Math.abs(delta) < Math.abs(bestDelta)) {
            bestDelta = delta;
            if (Math.abs(bestDelta) < 0.5) break;
          }
        }
      }
      if (bestDelta !== null && Math.abs(bestDelta) >= 0.5) {
        list.scrollTop = Math.max(0, list.scrollTop + bestDelta);
      }
    }
    if (focusKey && focusSelector && document.activeElement !== focused) {
      renderedRows.get(focusKey)?.element.querySelector<HTMLElement>(focusSelector)?.focus({ preventScroll: true });
    } else if (focusedBotToggle && document.activeElement !== focused) {
      Array.from(list.querySelectorAll<HTMLElement>('.bot-tree-toggle')).find(button => button.dataset.botToggle === focusedBotToggle)?.focus({ preventScroll: true });
    } else if (focusedBotClosed && document.activeElement !== focused) {
      Array.from(list.querySelectorAll<HTMLElement>('.bot-closed-toggle')).find(button => button.dataset.botClosed === focusedBotClosed)?.focus({ preventScroll: true });
    } else if (focused?.matches('.workspace-new-btn') && document.activeElement !== focused) {
      Array.from(list.querySelectorAll<HTMLElement>('.workspace-new-btn')).find(button =>
        button.dataset.path === focused.dataset.path && button.dataset.host === focused.dataset.host)?.focus({ preventScroll: true });
    }
    if (!restoreTarget) scrollPendingTarget();
    syncSentinel();
    return true;
  }
  function savePins() { write('pi-dish-pinned-sessions', pinned); }
  function saveExpanded() { write('pi-dish-expanded-session-families', expanded); }
  function reloadPreferences() {
    if (disposed) return;
    pinned = read('pi-dish-pinned-sessions'); expanded.clear(); for (const key of read('pi-dish-expanded-session-families')) expanded.add(key);
    collapsed.clear(); for (const key of read('pi-dish-collapsed-groups')) collapsed.add(key);
  }
  function migrate(host: string) {
    if (disposed) return;
    const qualify = (key: string) => parseSessionKey(key).hostId === null ? sessionKey(host, key) : key;
    pinned = pinned.map(qualify); savePins();
    const next = [...expanded].map(key => key.startsWith(BOT_CLOSED_PREFIX) ? key : qualify(key));
    expanded.clear(); for (const key of next) expanded.add(key); saveExpanded();
  }
  function toggleGroup(key: string) { if (disposed) return; if (collapsed.has(key)) collapsed.delete(key); else collapsed.add(key); write('pi-dish-collapsed-groups', collapsed); render(); }
  function toggleBotClosed(botId: string) {
    if (disposed) return; const key = botClosedKey(botId); if (expanded.has(key)) expanded.delete(key); else expanded.add(key); saveExpanded(); render();
  }
  function toggleFamily(id: string, host = sessionState.sessionHostId(id)) {
    if (disposed) return; const key = sessionKey(host, id); if (expanded.has(key)) expanded.delete(key); else expanded.add(key); saveExpanded(); render();
  }
  const sessions = () => [...sessionState.sessions.active, ...sessionState.sessions.previous];
  let rootLists: SessionState['sessions'] | null = null, rootMap = new Map<string, string>();
  function familyRoots() {
    // List replacement is the only writer of lineage/cwd. Activity and name
    // patches retain the list object and cannot change family membership.
    if (rootLists === sessionState.sessions) return rootMap;
    const rows = sessions(), map = new Map<string, string>();
    const linked = rows.filter(row => !!sessionFamilyParentId(row));
    if (linked.length) {
      const hostByLower = new Map<string, string>();
      const byKey = new Map<string, SessionEntry>();
      for (const row of rows) {
        if (row.host) {
          const lower = row.host.toLowerCase();
          if (!hostByLower.has(lower)) hostByLower.set(lower, row.host);
        }
        byKey.set(sessionRefKey(row), row);
      }
      const needed = new Set<string>();
      for (const row of linked) {
        let cur: SessionEntry | undefined = row;
        while (cur) {
          const key = sessionRefKey(cur);
          if (needed.has(key)) break;
          needed.add(key);
          const parent = resolveParentKey(cur.host, sessionFamilyParentId(cur), hostByLower);
          cur = parent ? byKey.get(parent) : undefined;
        }
      }
      const subset = [...needed].map(key => byKey.get(key)!);
      const roots = buildSessionFamilies(subset);
      const visit = (node: SessionFamily<SessionEntry>, root: string) => { map.set(sessionRefKey(node.session), root); for (const child of node.children) visit(child, root); };
      for (const root of roots) visit(root, sessionRefKey(root.session));
      for (const [member, visibleRoot] of map) {
        let canonical = visibleRoot, cursor = byKey.get(visibleRoot); const seen = new Set([canonical]);
        while (cursor) {
          const parent = resolveParentKey(cursor.host, sessionFamilyParentId(cursor), hostByLower);
          if (!parent || seen.has(parent)) break;
          canonical = parent; seen.add(canonical); cursor = byKey.get(canonical);
        }
        if (canonical === member) map.delete(member);
        else map.set(member, canonical);
      }
    }
    rootLists = sessionState.sessions; rootMap = map;
    return map;
  }
  function reveal(id: string, host = sessionState.sessionHostId(id)) {
    if (disposed) return;
    const all = sessions(), key = sessionKey(host, id);
    pendingScrollKey = key;
    const botList = options.bots?.() ?? [];
    if (botList.length) {
      const botPath = findBotRevealPath(botList, all, key, options.botsHostId?.() ?? options.selfHostId?.() ?? null);
      if (botPath) {
        let collapsedChanged = false, expandedChanged = false;
        for (const botId of botPath.expandBots) {
          if (collapsed.delete(botCollapseKey(botId))) collapsedChanged = true;
        }
        if (botPath.expandClosedBot) {
          const closedKey = botClosedKey(botPath.expandClosedBot);
          if (!expanded.has(closedKey)) { expanded.add(closedKey); expandedChanged = true; }
        }
        for (const familyKey of botPath.expandFamilies) {
          if (!expanded.has(familyKey)) { expanded.add(familyKey); expandedChanged = true; }
        }
        if (collapsedChanged) write('pi-dish-collapsed-groups', collapsed);
        if (expandedChanged) saveExpanded();
        return;
      }
    }
    const roots = buildSessionFamilies(all);
    function find(node: SessionFamily<SessionEntry>, ancestors: string[]): string[] | null {
      if (sessionRefKey(node.session) === key) return ancestors;
      for (const child of node.children) { const found = find(child, [...ancestors, sessionRefKey(node.session)]); if (found) return found; }
      return null;
    }
    for (const root of roots) { const ancestors = find(root, []); if (ancestors) { for (const ancestor of ancestors) expanded.add(ancestor); saveExpanded(); return; } }
  }
  function togglePin(id: string, displayedRoot = id, members = [id], host = sessionState.sessionHostId(id)) {
    if (disposed) return;
    const roots = familyRoots(), key = sessionKey(host, id), canonical = roots.get(key) || key;
    const toKey = (value: string) => parseSessionKey(value).hostId !== null ? value : sessionKey(host, value);
    const aliases = new Set(members.map(toKey)); aliases.add(toKey(displayedRoot));
    for (const [member, root] of roots) if (root === canonical) aliases.add(member);
    const visible = new Set(Array.from(list.querySelectorAll<HTMLElement>('.session-item[data-id]')).map(row => sessionKey(row.dataset.host, row.dataset.id)));
    for (const member of aliases) {
      const { hostId, sessionId } = parseSessionKey(member), row = sessionState.findSession(sessionId, hostId);
      const parentKey = resolveParentKey(hostId, sessionFamilyParentId(row));
      if (parentKey && !visible.has(parentKey)) aliases.add(parentKey);
    }
    const wasPinned = pinned.some(pin => aliases.has(pin)); pinned = pinned.filter(pin => !aliases.has(pin)); if (!wasPinned) pinned.push(canonical);
    savePins(); render();
  }
  interface Close { id: string; host: string | null; key: string; endpoint: Readonly<HostEndpoint>; owner: SelectionOwner | null; generation: number }
  let confirm: Close | null = null, busy: Close | null = null, confirmTimer: ReturnType<typeof setTimeout> | null = null;
  function captureClose(id: string, host: string | null): Close | null {
    const endpoint = options.host(host); return disposed || !endpoint ? null : { id, host, key: sessionKey(host, id), endpoint: Object.freeze({ ...endpoint }), owner: sessionState.captureSelection(), generation: sessionState.selectionGeneration };
  }
  const endpoint = (entry: Close) => { const current = options.host(entry.host); return !disposed && current && current.base === entry.endpoint.base ? { ...entry.endpoint, token: current.token } : null; };
  const ownsFeedback = (entry: Close) => entry.owner ? sessionState.ownsSelection(entry.owner) : sessionState.selectionGeneration === entry.generation && !sessionState.currentSession;
  function clearConfirm() { if (confirmTimer) clearTimeout(confirmTimer); confirmTimer = null; confirm = null; }
  async function performClose(id: string, host = sessionState.sessionHostId(id), captured?: Close) {
    if (disposed || busy) return; const entry = captured || captureClose(id, host); if (!entry) return;
    const target = endpoint(entry); if (!target) { clearConfirm(); render(); return; }
    clearConfirm(); busy = entry; render();
    try {
      await sendJson(options.request, target, `/api/sessions/${encodeURIComponent(id)}/close`, undefined);
      if (busy !== entry || !endpoint(entry)) return;
      busy = null;
      if (!entry.owner && !ownsFeedback(entry)) await options.refresh();
      else await options.finishClose(id, host, entry.owner);
    } catch (error) {
      if (busy !== entry || !endpoint(entry)) return;
      if (ownsFeedback(entry)) options.status('Close failed: ' + errorMessage(error), 'error');
    } finally { if (busy === entry) busy = null; render(); }
  }
  function closeClick(id: string, host = sessionState.sessionHostId(id)) {
    if (disposed || busy) return; const key = sessionKey(host, id);
    if (confirm?.key === key && endpoint(confirm)) { void performClose(id, host, confirm); return; }
    clearConfirm(); confirm = captureClose(id, host); if (!confirm) return;
    const entry = confirm; confirmTimer = setTimeout(() => { if (confirm !== entry || disposed) return; clearConfirm(); render(); }, 3000); render();
  }
  let menu: HTMLElement | null = null, menuOwner: symbol | null = null, menuEvents = new AbortController();
  const menuTimers = new Set<ReturnType<typeof setTimeout>>();
  function later(callback: () => void, ms: number) { const timer = setTimeout(() => { menuTimers.delete(timer); if (!disposed) callback(); }, ms); menuTimers.add(timer); }
  function closeMenu() { menuOwner = null; menuEvents.abort(); for (const timer of menuTimers) clearTimeout(timer); menuTimers.clear(); if (menu) menu.style.display = 'none'; }
  function openMenu(session: SessionEntry, x: number, y: number) {
    if (disposed) return; closeMenu();
    if (!menu) { menu = document.createElement('div'); menu.id = 'sessionMenu'; menu.className = 'context-menu'; document.body.append(menu); }
    const el = menu, owner = Symbol('menu'); menuOwner = owner; menuEvents = new AbortController(); const { signal } = menuEvents;
    const current = () => !disposed && menuOwner === owner && !signal.aborted && el.isConnected;
    const ref = options.ref(session);
    el.innerHTML = [['Copy session ref', ref, ref], ['Copy session id', session.id, '']].map(([label, value, preview]) => `<button type="button" class="context-menu-item" data-copy="${escapeHtml(value)}"><span class="context-menu-label">${escapeHtml(label)}</span>${preview ? `<span class="context-menu-value">${escapeHtml(preview)}</span>` : ''}</button>`).join('');
    el.style.display = 'block'; el.style.left = '0px'; el.style.top = '0px';
    el.style.left = `${Math.max(8, Math.min(x, window.innerWidth - el.offsetWidth - 8))}px`; el.style.top = `${Math.max(8, Math.min(y, window.innerHeight - el.offsetHeight - 8))}px`;
    for (const item of Array.from(el.querySelectorAll<HTMLElement>('.context-menu-item'))) {
      const value = item.dataset.copy || '';
      item.addEventListener('click', () => {
        if (!current() || !el.contains(item)) return;
        void options.copy(value).then(() => {
          if (!current() || !el.contains(item)) return;
          const label = item.querySelector('.context-menu-label'); if (label) label.textContent = 'Copied'; item.classList.add('copied');
          later(() => { if (current()) closeMenu(); }, 700);
        }, () => { if (current()) { closeMenu(); options.status('Copy failed (clipboard blocked)', 'error'); } });
      }, { signal });
    }
    document.addEventListener('scroll', closeMenu, { capture: true, signal }); window.addEventListener('resize', closeMenu, { signal });
    later(() => { if (!current()) return; document.addEventListener('click', event => {
      if (current() && event.target instanceof Node && document.body.contains(event.target) && !el.contains(event.target)) closeMenu();
    }, { signal }); }, 0);
  }
  interface Drag { pointer: number; family: HTMLElement; segment: HTMLElement; events: AbortController }
  let drag: Drag | null = null;
  function finishDrag(entry: Drag, save: boolean) {
    if (drag !== entry) return; drag = null; entry.events.abort(); entry.family.classList.remove('dragging');
    if (save && !disposed && list.contains(entry.segment) && entry.segment.contains(entry.family)) {
      pinned = Array.from(entry.segment.children).filter((el): el is HTMLElement => el instanceof HTMLElement && el.classList.contains('session-family-root')).map(el => el.dataset.familyKey || '').filter(Boolean); savePins();
    }
    render();
  }
  function mount() {
    if (disposed || mounted) return; mounted = true; const { signal } = lifetime;
    list.addEventListener('scroll', () => {
      if (disposed || !hasMore || scrollCheckFrame !== null) return;
      scrollCheckFrame = window.requestAnimationFrame(() => {
        scrollCheckFrame = null;
        if (!disposed && hasMore && list.clientHeight > 0 && list.scrollHeight - list.scrollTop - list.clientHeight < SCROLL_PREFETCH_PX) loadMore();
      });
    }, { passive: true, signal });
    for (const eventName of ['wheel', 'touchstart', 'pointerdown'] as const) {
      list.addEventListener(eventName, () => { cancelRestore(); suppressAutoLoad = false; }, { passive: true, signal });
    }
    list.addEventListener('pointerdown', event => {
      if (drag || !(event.target instanceof Element)) return;
      const handle = event.target.closest('.session-drag-handle'), family = handle?.closest<HTMLElement>('.session-family-root'), segment = family?.parentElement;
      if (!family || !segment?.classList.contains('pinned-segment') || !list.contains(segment)) return;
      event.preventDefault(); const entry: Drag = { pointer: event.pointerId, family, segment, events: new AbortController() }; drag = entry; family.classList.add('dragging');
      const signal = entry.events.signal;
      document.addEventListener('pointermove', move => {
        if (drag !== entry || move.pointerId !== entry.pointer || !list.contains(segment)) return;
        const siblings = Array.from(segment.children).filter(el => el.classList.contains('session-family-root') && el !== family);
        const next = siblings.find(sib => { const rect = sib.getBoundingClientRect(); return move.clientY < rect.top + rect.height / 2; });
        if (next) segment.insertBefore(family, next); else segment.appendChild(family);
      }, { signal });
      document.addEventListener('pointerup', up => { if (up.pointerId === entry.pointer) finishDrag(entry, true); }, { signal });
      document.addEventListener('pointercancel', cancel => { if (cancel.pointerId === entry.pointer) finishDrag(entry, true); }, { signal });
    }, { signal });
    function openReviewRow(row: HTMLElement) {
      const { reviewHost, reviewSession, reviewId } = row.dataset;
      if (row.classList.contains('stale') || !reviewSession || !reviewId) return;
      options.openReview?.({ hostId: reviewHost || null, sessionId: reviewSession, reviewId });
      if (window.innerWidth <= 768) options.closeSidebar();
    }
    list.addEventListener('keydown', event => {
      const row = event.target instanceof HTMLElement && event.target.matches('.sidebar-review-row') ? event.target : null;
      if (row && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); openReviewRow(row); }
    }, { signal });
    list.addEventListener('click', event => {
      if (!(event.target instanceof Element) || !list.contains(event.target)) return;
      const target = event.target, item = target.closest<HTMLElement>('.session-item'), id = item?.dataset.id, host = item?.dataset.host || null;
      const reviewRow = target.closest<HTMLElement>('.sidebar-review-row');
      if (reviewRow) { openReviewRow(reviewRow); return; }
      const botToggle = target.closest<HTMLElement>('.bot-tree-toggle');
      if (botToggle) {
        const value = botToggle.dataset.botToggle;
        if (value) {
          pinToggle(botToggle, () => Array.from(list.querySelectorAll<HTMLElement>('.bot-tree-toggle[data-bot-toggle]')).find(el => el.dataset.botToggle === value));
          toggleGroup(botCollapseKey(value));
        }
        return;
      }
      const botClosedToggle = target.closest<HTMLElement>('.bot-closed-toggle');
      if (botClosedToggle) {
        const value = botClosedToggle.dataset.botClosed;
        if (value) {
          pinToggle(botClosedToggle, () => Array.from(list.querySelectorAll<HTMLElement>('.bot-closed-toggle[data-bot-closed]')).find(el => el.dataset.botClosed === value));
          toggleBotClosed(value);
        }
        return;
      }
      const familyToggle = target.closest<HTMLElement>('.session-family-toggle');
      if (familyToggle) {
        const value = familyToggle.dataset.familyId;
        if (value) {
          pinToggle(familyToggle, () => Array.from(list.querySelectorAll<HTMLElement>('.session-family-toggle[data-family-id]')).find(el =>
            el.dataset.familyId === value && (el.closest<HTMLElement>('.session-item')?.dataset.host || null) === host));
          toggleFamily(value, host);
        }
        return;
      }
      if (target.closest('.session-pin-btn')) {
        if (id && item && !item.closest('.bots-segment') && sessionState.findSession(id, host)?.harnessId !== 'bot') {
          const family = item.closest<HTMLElement>('.session-family-root');
          const members = family
            ? Array.from(family.querySelectorAll<HTMLElement>('.session-item[data-id]'))
                .map(row => sessionKey(row.dataset.host || null, row.dataset.id!))
                .filter(Boolean)
            : [sessionKey(host, id)];
          togglePin(id, family?.dataset.familyKey || sessionKey(host, id), members, host);
        }
        return;
      }
      if (target.closest('.session-close-btn')) { event.stopPropagation(); if (id) closeClick(id, host); return; }
      if (target.closest('.session-drag-handle')) return;
      const moreHostBtn = target.closest<HTMLElement>('.sidebar-load-more-host');
      if (moreHostBtn) {
        const hostKey = moreHostBtn.dataset.hostMore;
        if (hostKey) {
          hostLimits.set(hostKey, (hostLimits.get(hostKey) ?? INITIAL_HOST_RENDER_LIMIT) + ALL_RENDER_BATCH_SIZE);
          render();
        }
        return;
      }
      const newButton = target.closest<HTMLElement>('.workspace-new-btn'); if (newButton) { if (newButton.dataset.path) options.create(newButton.dataset.path, newButton.dataset.host || null); return; }
      const hostHeader = target.closest<HTMLElement>('.host-section-header');
      if (hostHeader) {
        const value = hostHeader.dataset.hostSection;
        if (value) {
          pinToggle(hostHeader, () => Array.from(list.querySelectorAll<HTMLElement>('.host-section-header[data-host-section]')).find(el => el.dataset.hostSection === value));
          toggleGroup(value);
        }
        return;
      }
      const header = target.closest<HTMLElement>('.workspace-group-header');
      if (header) {
        const value = header.dataset.cwd;
        if (value) {
          pinToggle(header, () => Array.from(list.querySelectorAll<HTMLElement>('.workspace-group-header[data-cwd]')).find(el => el.dataset.cwd === value));
          toggleGroup(value);
        }
        return;
      }
      if (!item) return;
      if (item.classList.contains('starting')) { if (item.dataset.spawnId) options.pending(item.dataset.spawnId); }
      else if (id) options.select(id, host);
      if (window.innerWidth <= 768) options.closeSidebar();
    }, { signal });
    list.addEventListener('contextmenu', event => {
      if (!(event.target instanceof Element)) return; const item = event.target.closest<HTMLElement>('.session-item[data-id]'); if (!item || !list.contains(item)) return;
      const session = sessionState.findSession(item.dataset.id, item.dataset.host || null); if (!session) return;
      event.preventDefault(); openMenu(session, event.clientX, event.clientY);
    }, { signal });
  }
  function dispose() { if (disposed) return; disposed = true; lifetime.abort(); cancelRestore(); if (scrollCheckFrame !== null) { window.cancelAnimationFrame(scrollCheckFrame); scrollCheckFrame = null; } sentinelObserver?.disconnect(); sentinelObserver = null; observedSentinel = null; modeState.clear(); hostLimits.clear(); hasMore = false; pendingScrollKey = null; clearConfirm(); busy = null; closeMenu(); menu?.remove(); menu = null; if (drag) finishDrag(drag, false); layout = ''; renderedRows.clear(); lastProjection = null; lastMode = null; toggleAnchor = null; rootMap.clear(); rootLists = null; }
  return { mount, dispose, updateList, migrate, reloadPreferences, toggleGroup, toggleFamily, familyRoots, reveal, togglePin, closeClick, performClose, openMenu, closeMenu, renderLimitFor, hostRenderLimitsFor,
    get menuOpen() { return !!menuOwner; }, get dragging() { return !!drag; }, get closeConfirm() { return confirm?.key || null; }, get closeBusy() { return busy?.key || null; },
    get collapsed(): ReadonlySet<string> { return collapsed; }, get expanded(): ReadonlySet<string> { return expanded; }, get pinned(): readonly string[] { return pinned; },
    get pendingScrollKey() { return pendingScrollKey; } };
}
