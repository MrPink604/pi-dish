import { errorMessage, jsonResponse, type ApiRequest, type HostEndpoint } from './api-client';
import { classifyOriginError, type OriginFailure } from './origin-reachability';
import type { SessionState, SelectionOwner } from './session-state';
import { decodeRenderMessage, type RenderMessage } from './message-data';
import { decodeSessionTranscriptPatch, type SessionTranscriptPatch } from '../core/session-api';
import { record, finite } from '../core/helper-values';
import { sessionRefKey } from './helper-identity';
import { escapeHtml } from '../core/helper-format';
import { createTranscriptCache } from './transcript-cache';
import type { TranscriptCursors } from './transcript-cache';
import { splitToolGroupRanges } from './message-groups';
import { pauseAndUnloadVideos } from './video-player';
export interface TranscriptPage {
  readonly messages: readonly RenderMessage[];
  readonly session: Readonly<SessionTranscriptPatch>;
  readonly firstIndex: number | null;
  readonly lastIndex: number | null;
  readonly hasMore: boolean;
  readonly totalMessages: number | null;
  readonly view?: 'client';
}
const cursor = (value: unknown) => finite(value) && Number.isInteger(value) && value >= 0 ? value : null;
export function decodeTranscriptPage(value: unknown): TranscriptPage {
  if (!record(value) || !Array.isArray(value.messages)) throw new Error('Invalid transcript page');
  const session = record(value.session) ? decodeSessionTranscriptPatch(value.session) : {};
  const projected = value.view === 'client';
  return {
    messages: value.messages.map(message => decodeRenderMessage(message, { projected })),
    session, firstIndex: cursor(value.firstIndex), lastIndex: cursor(value.lastIndex),
    hasMore: value.hasMore === true, totalMessages: cursor(value.totalMessages),
    ...(projected ? { view: 'client' as const } : {}),
  };
}
export function decodeToolOutputResponse(value: unknown): { readonly text: string; readonly lines: number; readonly chars: number } {
  if (!record(value) || typeof value.text !== 'string') throw new Error('Invalid tool output response');
  return { text: value.text, lines: finite(value.lines) && value.lines >= 0 ? value.lines : value.text.split('\n').length, chars: finite(value.chars) && value.chars >= 0 ? value.chars : value.text.length };
}
const isAbortError = (error: unknown) => error instanceof Error && error.name === 'AbortError';
/** Shared on-demand full-output expansion + copy guard for capped plain-text tool results. */
export function createToolOutputController(options: {
  container: HTMLElement; request: ApiRequest; copy?: (text: string) => Promise<unknown>; status?: (message: string, type?: string) => void;
  highlight?: (root: HTMLElement) => void; signal: AbortSignal;
  capture: () => { endpoint: Readonly<HostEndpoint>; stillCurrent: () => boolean; track?: (controller: AbortController) => () => void } | null;
}) {
  const { container } = options, cached = new WeakMap<HTMLElement, string>(), flights = new WeakMap<HTMLElement, Promise<string>>();
  async function fetchFull(el: HTMLElement, isCurrent?: () => boolean): Promise<string | null> {
    if (!el.isConnected || !container.contains(el)) return null;
    if (el.dataset.outputCapped !== '1') return el.querySelector<HTMLElement>('.tool-result-content > pre')?.textContent ?? '';
    const ctx = options.capture(); if (!ctx) return null;
    const hit = cached.get(el);
    if (hit !== undefined) return !ctx.stillCurrent() || (isCurrent && !isCurrent()) ? null : hit;
    let flight = flights.get(el);
    if (!flight) {
      const url = el.dataset.outputUrl; if (!url || !url.startsWith('/api/sessions/')) return null;
      const controller = new AbortController(), untrack = ctx.track?.(controller);
      flight = (async () => {
        try {
          const response = await options.request(ctx.endpoint, url, { signal: controller.signal });
          const decoded = decodeToolOutputResponse(await jsonResponse(response, `Tool output request failed (${response.status})`));
          cached.set(el, decoded.text); return decoded.text;
        } finally { untrack?.(); if (flights.get(el) === flight) flights.delete(el); }
      })();
      flights.set(el, flight);
    }
    const text = await flight;
    return !ctx.stillCurrent() || (isCurrent && !isCurrent()) || !el.isConnected || !container.contains(el) ? null : text;
  }
  async function expand(el: HTMLElement, isCurrent?: () => boolean): Promise<string | null> {
    if (!el.isConnected || !container.contains(el)) return null;
    if (el.dataset.outputCapped !== '1') return el.querySelector<HTMLElement>('.tool-result-content > pre')?.textContent ?? '';
    const fullBtn = el.querySelector<HTMLButtonElement>('.tool-result-full-btn'), origLabel = fullBtn?.textContent || 'Show full output';
    if (fullBtn) { fullBtn.disabled = true; fullBtn.textContent = 'Loading…'; }
    try {
      const text = await fetchFull(el, isCurrent);
      if (text === null) { if (fullBtn && el.dataset.outputCapped === '1') { fullBtn.disabled = false; fullBtn.textContent = origLabel; } return null; }
      const pre = el.querySelector<HTMLElement>('.tool-result-content > pre');
      if (pre) { pre.textContent = text; delete pre.dataset.videosEnhanced; }
      delete el.dataset.outputCapped; delete el.dataset.outputUrl; cached.delete(el);
      fullBtn?.remove(); options.highlight?.(el);
      return text;
    } catch (error) {
      if (fullBtn && el.dataset.outputCapped === '1') { fullBtn.disabled = false; fullBtn.textContent = origLabel; }
      if (!isAbortError(error)) options.status?.('Failed to load full output: ' + errorMessage(error), 'error');
      return null;
    }
  }
  async function copyOutput(el: HTMLElement, btn: HTMLButtonElement): Promise<void> {
    if (!options.copy || btn.disabled) return;
    const ctx = options.capture(); if (!ctx) return;
    const origLabel = btn.textContent || 'Copy'; btn.disabled = true;
    try {
      const text = el.dataset.outputCapped === '1'
        ? (btn.textContent = 'Loading…', await fetchFull(el, ctx.stillCurrent))
        : (el.querySelector<HTMLElement>('.tool-result-content > pre')?.textContent ?? '');
      if (text === null || !ctx.stillCurrent() || !el.isConnected || !container.contains(el)) return;
      await options.copy(text);
      if (!ctx.stillCurrent() || !btn.isConnected) return;
      btn.textContent = 'Copied'; setTimeout(() => { if (btn.isConnected) btn.textContent = origLabel; }, 1200);
    } catch (error) {
      if (ctx.stillCurrent() && !isAbortError(error)) options.status?.('Copy failed: ' + errorMessage(error), 'error');
    } finally { btn.disabled = false; if (btn.textContent === 'Loading…') btn.textContent = origLabel; }
  }
  container.addEventListener('click', event => {
    if (!(event.target instanceof Element)) return;
    const fullBtn = event.target.closest<HTMLButtonElement>('.tool-result-full-btn');
    if (fullBtn && container.contains(fullBtn)) { const msgEl = fullBtn.closest<HTMLElement>('.message.tool-result'); if (msgEl && container.contains(msgEl)) void expand(msgEl); return; }
    const copyBtn = event.target.closest<HTMLButtonElement>('.tool-result-copy-btn');
    if (copyBtn && container.contains(copyBtn)) { const msgEl = copyBtn.closest<HTMLElement>('.message.tool-result'); if (msgEl && container.contains(msgEl)) void copyOutput(msgEl, copyBtn); }
  }, { signal: options.signal });
  return { expand };
}
/** The selected transcript owns its paging cursors, endpoint, requests and retained DOM. */
export function createTranscript(options: {
  document: Document; sessionState: SessionState; request: ApiRequest; host: (id: string | null) => HostEndpoint | null;
  renderMessage: (message: RenderMessage) => string; finalize: (root: HTMLElement, options?: { stripLive?: boolean; inserted?: readonly HTMLElement[] }) => void;
  closeSearch: () => void; cancelStreaming: () => void; mood: (description: string, face: string) => void; updateMood: (messages: readonly RenderMessage[]) => void;
  pinned: (root: HTMLElement) => boolean; scroll: (root: HTMLElement) => void; jump: (root: HTMLElement) => void;
  consumeEcho: (id: string, content: unknown) => void;
  originFailure?: (failure: OriginFailure | null) => void;
  copy?: (text: string) => Promise<unknown>;
  status?: (message: string, type?: string) => void;
  highlight?: (root: HTMLElement) => void;
}) {
  const { document, sessionState } = options, container = document.getElementById('messages')!;
  const cache = createTranscriptCache(document), requests = new Set<AbortController>();
  const lifecycle = new AbortController();
  /** Retained indexed messages, and the context kept around the reader or a search hit. */
  const MAX_ACTIVE = 300, ACTIVE_CONTEXT = 25;
  let disposed = false, generation = 0, catchupSequence = 0, seekSequence = 0, older: symbol | null = null, olderFlight: Promise<void> | null = null, barEvents = new AbortController();
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let protectedRange: { start: number; end: number } | null = null;
  let cursors: TranscriptCursors = { oldestIndex: null, lastIndex: null, hasOlder: false, total: 0 };
  let loaded: { key: string; base: string } | null = null;
  interface Owner { selection: SelectionOwner; endpoint: Readonly<HostEndpoint>; generation: number }
  const windowFlights = new Map<number, { owner: Owner; done: Promise<TranscriptPage> }>();
  function capture(selection = sessionState.captureSelection()): Owner | null {
    if (disposed || !selection || !sessionState.ownsSelection(selection)) return null;
    const endpoint = options.host(selection.host); return endpoint ? { selection, endpoint: Object.freeze({ ...endpoint }), generation } : null;
  }
  const owns = (owner: Owner) => {
    const endpoint = options.host(owner.selection.host);
    return !disposed && owner.generation === generation && sessionState.ownsSelection(owner.selection)
      && endpoint?.base === owner.endpoint.base && (endpoint.token || '') === (owner.endpoint.token || '');
  };
  function retire() {
    generation++; catchupSequence++; older = null; olderFlight = null; protectedRange = null; windowFlights.clear(); barEvents.abort();
    for (const request of requests) request.abort();
    requests.clear();
    if (retryTimer !== undefined) {
      clearTimeout(retryTimer);
      retryTimer = undefined;
      options.originFailure?.(null);
    }
  }
  function reset() { retire(); loaded = null; cursors = { oldestIndex: null, lastIndex: null, hasOlder: false, total: 0 }; }
  async function page(owner: Owner, suffix: string) {
    const endpoint = options.host(owner.selection.host); if (!owns(owner) || !endpoint) throw new Error('Transcript ownership changed');
    const controller = new AbortController(); requests.add(controller);
    const query = suffix ? `${suffix}&view=client` : 'view=client';
    try {
      const response = await options.request({ ...owner.endpoint, token: endpoint.token }, `/api/sessions/${encodeURIComponent(owner.selection.id)}/messages?${query}`, { signal: controller.signal });
      return decodeTranscriptPage(await jsonResponse(response, `Transcript request failed (${response.status})`));
    } finally { requests.delete(controller); }
  }
  const toolOutputs = createToolOutputController({
    container, request: options.request, copy: options.copy, status: options.status, highlight: options.highlight,
    signal: lifecycle.signal,
    capture() {
      const owner = capture();
      if (!owner) return null;
      return {
        endpoint: owner.endpoint,
        stillCurrent: () => owns(owner),
        track: controller => { requests.add(controller); return () => { requests.delete(controller); }; },
      };
    },
  });
  function barHtml() { return cursors.hasOlder ? `<div class="load-older-bar" id="loadOlderBar"><button class="load-older-btn">Load older messages (${cursors.oldestIndex ?? 0} earlier)</button></div>` : ''; }
  function bindBar() {
    barEvents.abort(); barEvents = new AbortController(); const owner = capture(), button = container.querySelector<HTMLButtonElement>('#loadOlderBar .load-older-btn');
    if (!owner) return;
    if (button) button.addEventListener('click', () => { if (owns(owner) && button.isConnected && container.contains(button)) void loadOlder(); }, { signal: barEvents.signal });
    for (const gap of container.querySelectorAll<HTMLElement>('.transcript-gap')) {
      for (const control of gap.querySelectorAll<HTMLButtonElement>('[data-before]')) control.addEventListener('click', () => {
        if (owns(owner) && container.contains(gap)) void loadGap(owner, gap, Number(control.dataset.before), control.dataset.direction === 'newer');
      }, { signal: barEvents.signal });
    }
  }
  function topLevel(node: HTMLElement): HTMLElement {
    while (node.parentElement && node.parentElement !== container) node = node.parentElement;
    return node;
  }
  /** Hidden rows still own their stream index: paging, dedup and eviction must not mistake them for unfetched history. */
  function renderMessage(message: RenderMessage) {
    const html = options.renderMessage(message);
    return html || (message.index != null ? `<span hidden data-msg-index="${escapeHtml(message.index)}"></span>` : '');
  }
  /** Parse rendered HTML as one fragment so callers learn exactly which subtrees were inserted and can scope post-render work to them. */
  function insertHtml(html: string, before: HTMLElement | null): HTMLElement[] {
    const template = document.createElement('template'); template.innerHTML = html;
    const nodes = Array.from(template.content.children) as HTMLElement[];
    if (before) container.insertBefore(template.content, before); else container.appendChild(template.content);
    return nodes;
  }
  /** Keeps the oldest pages, live tail and reader/search context; evicted messages become reloadable gaps. */
  function boundActive() {
    const indexed = Array.from(container.querySelectorAll<HTMLElement>('[data-msg-index]'));
    if (indexed.length <= MAX_ACTIVE) return false;
    const top = container.getBoundingClientRect().top, anchor = indexed.find(node => !node.hidden && node.getBoundingClientRect().bottom > top) || null;
    const ranges: { start: number; end: number }[] = [], center = Number(anchor?.dataset.msgIndex);
    if (Number.isFinite(center)) ranges.push({ start: center - ACTIVE_CONTEXT, end: center + ACTIVE_CONTEXT });
    if (protectedRange) ranges.push(protectedRange);
    const within = (node: HTMLElement) => { const index = Number(node.dataset.msgIndex); return ranges.some(range => index >= range.start && index <= range.end); };
    // The non-tail budget grows one contiguous window outward from the reader, so eviction leaves at most one internal gap.
    const keep = new Set(indexed.filter(within)), budget = Math.max(0, MAX_ACTIVE - keep.size), headQuota = Math.ceil(budget / 2);
    const pivot = Number.isFinite(center) ? center : protectedRange ? (protectedRange.start + protectedRange.end) / 2 : Number(indexed[0]!.dataset.msgIndex);
    const nearest = indexed.filter(node => !keep.has(node)).sort((a, b) => Math.abs(Number(a.dataset.msgIndex) - pivot) - Math.abs(Number(b.dataset.msgIndex) - pivot));
    for (const node of nearest.slice(0, headQuota)) keep.add(node);
    let tail = 0;
    for (let i = indexed.length - 1; i >= 0 && tail < budget - headQuota; i--) { const node = indexed[i]!; if (!keep.has(node)) { keep.add(node); tail++; } }
    const offset = anchor?.getBoundingClientRect().top ?? null;
    for (const node of indexed) if (!keep.has(node)) node.remove();
    container.querySelectorAll('details.tool-group').forEach(group => { if (!group.querySelector('[data-msg-index]')) group.remove(); });
    splitToolGroupRanges(container);
    if (anchor?.isConnected && offset != null) container.scrollTop += anchor.getBoundingClientRect().top - offset;
    let oldest: number | null = null;
    for (const node of container.querySelectorAll<HTMLElement>('[data-msg-index]')) {
      const index = Number.parseInt(node.dataset.msgIndex || '', 10);
      if (Number.isFinite(index) && (oldest == null || index < oldest)) oldest = index;
    }
    cursors.oldestIndex = oldest; cursors.hasOlder = oldest != null && oldest > 0;
    return true;
  }
  /** Gaps are real group boundaries, not invented contiguous transcript history. */
  function refreshPaging() {
    container.querySelectorAll('#loadOlderBar, .transcript-gap').forEach(node => node.remove());
    container.insertAdjacentHTML('afterbegin', barHtml());
    let previous: number | null = null;
    for (const node of container.querySelectorAll<HTMLElement>('[data-msg-index]')) {
      const index = Number(node.dataset.msgIndex);
      if (previous != null && index > previous + 1) {
        const start = previous + 1, end = index, gap = document.createElement('div');
        gap.className = 'load-older-bar transcript-gap';
        gap.innerHTML = `<span>${end - start} messages not loaded</span> <button class="load-older-btn" data-direction="newer" data-before="${Math.min(start + 50, end)}">Load newer messages</button> <button class="load-older-btn" data-direction="older" data-before="${end}">Load older messages</button>`;
        topLevel(node).before(gap);
      }
      previous = index;
    }
    bindBar();
  }
  /** Insert only the missing portion; move neither retained nodes nor the live tail. */
  function insertWindow(messages: readonly RenderMessage[], stripLive = false) {
    const indexed = Array.from(container.querySelectorAll<HTMLElement>('[data-msg-index]'));
    const existing = new Set(indexed.map(node => Number(node.dataset.msgIndex)));
    const fresh = messages.filter(message => message.index == null || !existing.has(message.index));
    let next = 0, anchor: HTMLElement | null = null, html = '', inserted: HTMLElement[] = [];
    const flush = () => {
      if (!html) return;
      inserted.push(...insertHtml(html, anchor));
      html = '';
    };
    for (const message of fresh) {
      const index = message.index;
      while (index != null && next < indexed.length && Number(indexed[next]!.dataset.msgIndex) < index) next++;
      const target = index != null && next < indexed.length ? topLevel(indexed[next]!) : null;
      if (target !== anchor) { flush(); anchor = target; }
      html += renderMessage(message);
      if (index != null) cursors.oldestIndex = Math.min(cursors.oldestIndex ?? index, index);
    }
    flush();
    cursors.hasOlder = cursors.oldestIndex != null && cursors.oldestIndex > 0;
    boundActive();
    refreshPaging(); options.finalize(container, { stripLive, inserted: inserted.filter(node => node.isConnected) });
  }
  async function loadGap(owner: Owner, gap: HTMLElement, before: number, newer: boolean) {
    if (gap.dataset.loading) return;
    gap.dataset.loading = 'true';
    gap.querySelectorAll<HTMLButtonElement>('button').forEach(button => { button.disabled = true; });
    const anchor = newer ? gap.previousElementSibling : gap.nextElementSibling, offset = anchor?.getBoundingClientRect().top ?? 0;
    const retained = anchor instanceof HTMLElement && anchor.matches('[data-msg-index]') ? anchor : anchor?.querySelector<HTMLElement>('[data-msg-index]');
    try {
      const data = await page(owner, 'limit=50&before=' + before);
      if (!owns(owner) || !container.contains(gap)) return;
      const indices = data.messages.map(message => message.index).filter((value): value is number => value != null);
      if (indices.length) protectedRange = { start: Math.min(...indices) - ACTIVE_CONTEXT, end: Math.max(...indices) + ACTIVE_CONTEXT };
      insertWindow(data.messages); protectedRange = null;
      if (retained?.isConnected && container.contains(retained)) container.scrollTop += topLevel(retained).getBoundingClientRect().top - offset;
    } catch (error) {
      if (owns(owner) && container.contains(gap)) {
        const label = gap.querySelector('span');
        if (label) label.textContent = `Failed: ${errorMessage(error)} — retry`;
      }
    } finally {
      delete gap.dataset.loading;
      gap.querySelectorAll<HTMLButtonElement>('button').forEach(button => { button.disabled = false; });
    }
  }
  async function ensureMessage(index: number, isCurrent: () => boolean): Promise<void> {
    const sequence = ++seekSequence, owner = capture();
    if (!owner || !loaded || loaded.key !== sessionRefKey(owner.selection) || loaded.base !== owner.endpoint.base
      || !isCurrent() || !Number.isSafeInteger(index) || index < 0
      || container.querySelector(`[data-msg-index="${index}"]`)) return;
    // The existing API slices before projection. One bounded window works at
    // any depth, while lastIndex continues to describe the retained live tail.
    const before = Math.min(Math.max(cursors.total, index + 1), Math.max(50, index + 26));
    let flight = windowFlights.get(before);
    if (!flight || !owns(flight.owner)) {
      const done = page(owner, 'limit=50&before=' + before).finally(() => {
        if (windowFlights.get(before)?.done === done) windowFlights.delete(before);
      });
      flight = { owner, done }; windowFlights.set(before, flight);
    }
    const data = await flight.done;
    if (!owns(owner) || sequence !== seekSequence || !isCurrent()
      || !data.messages.some(message => message.index === index)) return;
    const indices = data.messages.map(message => message.index).filter((value): value is number => value != null);
    if (indices.length) protectedRange = { start: Math.min(...indices) - ACTIVE_CONTEXT, end: Math.max(...indices) + ACTIVE_CONTEXT };
    insertWindow(data.messages); protectedRange = null;
  }
  function stash() {
    const selected = sessionState.currentSession; if (disposed || !selected || !loaded || loaded.key !== sessionRefKey(selected)) return;
    pauseAndUnloadVideos(container);
    cache.stash(loaded.key, loaded.base, cursors, container);
  }
  function restore(id: string) {
    const owner = capture(); if (!owner || owner.selection.id !== id) return false;
    const key = sessionRefKey(owner.selection), entry = cache.restore(key, owner.endpoint.base, container); if (!entry) return false;
    cursors = { oldestIndex: entry.oldestIndex, lastIndex: entry.lastIndex, hasOlder: entry.hasOlder, total: entry.total }; loaded = { key, base: owner.endpoint.base };
    options.mood(entry.moodDescription, entry.moodFace); refreshPaging(); options.jump(container); return true;
  }
  function render(messages: readonly RenderMessage[]) {
    if (disposed) return; options.updateMood(messages);
    if (!messages.length) { container.innerHTML = '<div class="empty-state" style="padding: 48px;"><p style="color: var(--text-muted);">No messages yet</p></div>'; barEvents.abort(); return; }
    container.innerHTML = barHtml() + messages.map(renderMessage).join(''); bindBar(); options.finalize(container); options.scroll(container);
  }
  async function load(selection = sessionState.captureSelection()) {
    if (!capture(selection)) return; retire(); const owner = capture(selection); if (!owner) return;
    options.cancelStreaming(); options.closeSearch();
    if (restore(owner.selection.id)) { await catchup(selection); return; }
    loaded = null; container.innerHTML = '<div class="loading">Loading...</div>'; cursors = { oldestIndex: null, lastIndex: null, hasOlder: false, total: 0 }; options.mood('', '');
    await loadTail(owner, 0);
  }
  async function loadTail(owner: Owner, failures: number) {
    try {
      const data = await page(owner, 'limit=50'); if (!owns(owner)) return;
      sessionState.mergeCurrentSession(owner.selection, data.session); loaded = { key: sessionRefKey(owner.selection), base: owner.endpoint.base };
      cursors = { oldestIndex: data.firstIndex, lastIndex: data.lastIndex, hasOlder: data.hasMore, total: data.totalMessages || 0 }; render(data.messages);
      if (retryTimer !== undefined) {
        retryTimer = undefined;
        options.originFailure?.(null);
      }
    } catch (error) {
      if (!owns(owner)) return;
      const failure = owner.endpoint.base === '' && options.originFailure && classifyOriginError(error);
      if (failure) {
        options.originFailure?.(failure);
        container.innerHTML = '<div class="error">Couldn’t load messages. Retrying…</div>';
        retryTimer = setTimeout(() => {
          if (owns(owner)) void loadTail(owner, failures + 1);
        }, Math.min(3000 * 2 ** failures, 30000));
      } else {
        if (retryTimer !== undefined) {
          retryTimer = undefined;
          options.originFailure?.(null);
        }
        container.innerHTML = `<div class="error">Failed to load messages: ${escapeHtml(errorMessage(error))}</div>`;
      }
    }
  }
  async function loadOlder() {
    // Concurrent consumers join the existing request; the original operation
    // keeps its selection owner and applies the page under its own guards.
    const owner = capture(); if (!owner) return;
    if (olderFlight) return olderFlight;
    if (!cursors.hasOlder || cursors.oldestIndex == null) return;
    const operation = Symbol('older'), before = cursors.oldestIndex; older = operation;
    const flight: Promise<void> = fetchOlderPage(owner, operation, before).finally(() => {
      if (older === operation) older = null;
      if (olderFlight === flight) olderFlight = null;
    });
    olderFlight = flight;
    return flight;
  }
  async function fetchOlderPage(owner: Owner, operation: symbol, before: number) {
    const bar = container.querySelector<HTMLElement>('#loadOlderBar'), button = bar?.querySelector<HTMLElement>('.load-older-btn'); if (button) button.textContent = 'Loading...';
    const anchor = container.querySelector<HTMLElement>(':scope > .message, :scope > details.tool-group'), offset = anchor?.getBoundingClientRect().top || 0;
    try {
      const data = await page(owner, 'limit=50&before=' + before); if (!owns(owner) || older !== operation) return;
      if (data.messages.length) {
        insertWindow(data.messages);
        if (!document.getElementById('moodIndicator')) options.updateMood(data.messages);
        if (anchor?.isConnected && container.contains(anchor)) container.scrollTop += anchor.getBoundingClientRect().top - offset;
      } else if (cursors.oldestIndex === before) { cursors.hasOlder = false; container.querySelector('#loadOlderBar')?.remove(); bindBar(); }
    } catch (error) { if (owns(owner) && older === operation && button?.isConnected) button.textContent = `Failed: ${errorMessage(error)} — retry`; }
  }
  async function catchup(selection = sessionState.captureSelection(), preserveLive = false): Promise<void> {
    const owner = capture(selection); if (!owner) return;
    if (cursors.lastIndex == null) { if (retryTimer === undefined) return load(selection); return; }
    const sequence = ++catchupSequence, after = cursors.lastIndex;
    try {
      const data = await page(owner, 'after=' + after); if (!owns(owner) || sequence !== catchupSequence) return;
      sessionState.mergeCurrentSession(owner.selection, data.session); if (data.totalMessages != null) cursors.total = data.totalMessages;
      if (!data.messages.length) return;
      const indexed = container.querySelectorAll<HTMLElement>('[data-msg-index]');
      const existing = new Set(Array.from(indexed, el => Number.parseInt(el.dataset.msgIndex || '', 10)));
      const fresh = data.messages.filter(message => message.index == null || !existing.has(message.index));
      for (const message of fresh) if (message.role === 'user') options.consumeEcho(owner.selection.id, message.content);
      options.updateMood(fresh);
      if (!fresh.length) { if (data.lastIndex != null) cursors.lastIndex = Math.max(cursors.lastIndex ?? 0, data.lastIndex); return; }
      const pinned = options.pinned(container), assistant = fresh.some(message => message.role === 'assistant');
      container.querySelectorAll<HTMLElement>('.message:not([data-msg-index])').forEach(el => {
        if ((preserveLive && el.dataset.streaming === 'true') || (el.classList.contains('assistant') && !assistant)) return;
        el.remove();
      });
      // A search can find output newer than the last SSE catch-up. Fill that
      // sparse window chronologically, but keep the normal live append cheap.
      if (Number(indexed[indexed.length - 1]?.dataset.msgIndex) > after) insertWindow(fresh, !preserveLive);
      else {
        const liveTail = preserveLive ? container.querySelector<HTMLElement>(':scope > [data-streaming="true"], :scope > .live-tool-panel') : null;
        const inserted = insertHtml(fresh.map(renderMessage).join(''), liveTail);
        if (boundActive()) refreshPaging();
        options.finalize(container, { stripLive: !preserveLive, inserted: inserted.filter(node => node.isConnected) });
      }
      if (data.lastIndex != null) cursors.lastIndex = Math.max(cursors.lastIndex ?? 0, data.lastIndex);
      if (pinned) options.scroll(container); else options.jump(container);
    } catch (error) { if (owns(owner) && sequence === catchupSequence) console.error('fetchNewMessagesSince failed:', error); }
  }
  return { load, loadOlder, ensureMessage, catchup, render, stash, restore, reset, retire, barHtml, expandToolOutput: toolOutputs.expand, maybeOlder(root: HTMLElement | null) { if (root && root.scrollTop <= 200) void loadOlder(); },
    deleteCached: (key: string) => cache.delete(key), retainedRoots: cache.roots, pruneCache: cache.prune,
    get oldestIndex() { return cursors.oldestIndex; }, get lastIndex() { return cursors.lastIndex; }, get hasOlder() { return cursors.hasOlder; }, get total() { return cursors.total; }, get loadingOlder() { return !!older; },
    dispose() { if (disposed) return; lifecycle.abort(); retire(); disposed = true; cache.clear(); loaded = null; } };
}
