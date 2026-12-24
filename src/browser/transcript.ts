import { errorMessage, jsonResponse, type ApiRequest, type HostEndpoint } from './api-client';
import { classifyOriginError, type OriginFailure } from './origin-reachability';
import type { SessionState, SelectionOwner } from './session-state';
import { decodeRenderMessage, type RenderMessage } from './message-data';
import { decodeSessionTranscriptPatch, type SessionTranscriptPatch } from '../core/session-api';
import { record, finite } from '../core/helper-values';
import { extractTextContent } from '../core/helper-content';
import { catchupEffects } from '../core/transcript-catchup';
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
  readonly emptyBranch?: boolean;
  readonly view?: 'client';
}
const cursor = (value: unknown) => finite(value) && Number.isInteger(value) && value >= 0 ? value : null;
export function decodeTranscriptPage(value: unknown): TranscriptPage {
  if (!record(value) || !Array.isArray(value.messages)) throw new Error('Invalid transcript page');
  const session = record(value.session) ? decodeSessionTranscriptPatch(value.session) : {};
  const view = value.view === 'client' ? 'client' as const : undefined;
  return {
    messages: value.messages.map(message => decodeRenderMessage(message)),
    session, firstIndex: cursor(value.firstIndex), lastIndex: cursor(value.lastIndex),
    hasMore: value.hasMore === true, totalMessages: cursor(value.totalMessages),
    ...(value.emptyBranch === true ? { emptyBranch: true as const } : {}),
    ...(view ? { view } : {}),
  };
}
/** The selected transcript owns its paging cursors, endpoint, requests and retained DOM. */
export function createTranscript(options: {
  document: Document; sessionState: SessionState; request: ApiRequest; host: (id: string | null) => HostEndpoint | null;
  renderMessage: (message: RenderMessage) => string; finalize: (root: HTMLElement, options?: { stripLive?: boolean; inserted?: readonly HTMLElement[] }) => void;
  closeSearch: () => void; cancelStreaming: () => void; mood: (description: string, face: string) => void; updateMood: (messages: readonly RenderMessage[]) => void;
  pinned: (root: HTMLElement) => boolean; scroll: (root: HTMLElement) => void; jump: (root: HTMLElement) => void;
  consumeEcho: (id: string, content: unknown) => void;
  hasPendingEcho?: (id: string) => boolean;
  originFailure?: (failure: OriginFailure | null) => void;
  copy?: (text: string) => Promise<unknown>;
}) {
  const { document, sessionState } = options, container = document.getElementById('messages')!;
  const cache = createTranscriptCache(document), requests = new Set<AbortController>(), lifecycle = new AbortController();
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
  /** Transcript pages cap long plain tool output; the full read of one capped result omits `outputCap`. */
  async function page(owner: Owner, suffix: string, capOutput = true, route = owner.selection.id) {
    return decodeTranscriptPage(await requestPage(owner, suffix, capOutput, route));
  }
  async function requestPage(owner: Owner, suffix: string, capOutput = true, route = owner.selection.id) {
    const endpoint = options.host(owner.selection.host); if (!owns(owner) || !endpoint) throw new Error('Transcript ownership changed');
    const controller = new AbortController(); requests.add(controller);
    const query = `${suffix ? suffix + '&' : ''}view=client${capOutput ? '&outputCap=1' : ''}`;
    try {
      const response = await options.request({ ...owner.endpoint, token: endpoint.token }, `/api/sessions/${encodeURIComponent(route)}/messages?${query}`, { signal: controller.signal });
      return await jsonResponse(response, `Transcript request failed (${response.status})`);
    } finally { requests.delete(controller); }
  }
  /** `~sk1_` keys resolve exactly; a legacy Pi id may prefix-match another file, so the full read sends its encoded alias. */
  const exactRoute = (id: string) => id.startsWith('~sk1_') ? id
    : `~sk1_${btoa(JSON.stringify(['pi', id])).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
  /**
   * Replaces a capped preview with the full text, read from the exact session on the endpoint that rendered the
   * transcript and accepted only if it reproduces the rendered entry id, preview, capped prefix and counts. Once
   * shown, the text lives in the transcript DOM (and its cache budget) and the button copies it within the click.
   */
  async function showFullOutput(button: HTMLButtonElement) {
    const message = button.closest<HTMLElement>('.message.tool-result[data-msg-index]'), pre = message?.querySelector<HTMLElement>('.tool-result-content > pre');
    const owner = capture(), index = Number(message?.dataset.msgIndex), entryId = button.dataset.entryId, label = button.textContent;
    if (!owner || !message || !pre || !entryId || !Number.isSafeInteger(index) || index < 0) return;
    if (button.dataset.copy) {
      options.copy?.(pre.textContent || '').then(() => { button.textContent = 'Copied'; }, () => { button.textContent = 'Copy failed — retry'; });
      return;
    }
    // These rows came from the endpoint that rendered them; a replaced endpoint reloads before anything is read.
    if (!loaded || loaded.key !== sessionRefKey(owner.selection) || loaded.base !== owner.endpoint.base) { void load(owner.selection); return; }
    const lines = Number(button.dataset.capLines), chars = Number(button.dataset.capChars);
    let next = label;
    const reason = button.nextElementSibling;
    if (reason) reason.textContent = '';
    button.disabled = true; button.textContent = 'Loading…';
    try {
      const prefix: unknown = JSON.parse(button.dataset.capPrefix || 'null');
      const data = await page(owner, `limit=1&before=${index + 1}`, false, exactRoute(owner.selection.id));
      if (!owns(owner) || !container.contains(button)) return;
      const full = data.messages.find(row => row.index === index);
      const text = full?.role === 'toolResult' && full.id === entryId && !full.outputCap ? extractTextContent(full.content) : null, changed = 'this output has changed; reload the session';
      if (text === null) throw new Error(changed);
      let count = 1;
      for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) count++;
      if (typeof prefix !== 'string' || text.length !== chars || count !== lines || !text.startsWith(prefix)) throw new Error(changed);
      pre.textContent = text;
      // Players for video paths past the preview; the ones it already found stay.
      delete pre.dataset.videosEnhanced; options.finalize(container, { stripLive: false, inserted: [message] });
      button.dataset.copy = '1'; next = 'Copy full output';
    } catch (error) {
      if (owns(owner) && container.contains(button)) {
        next = 'Retry loading';
        if (reason) reason.textContent = ' ' + errorMessage(error);
      }
    } finally { button.disabled = false; button.textContent = next; }
  }
  container.addEventListener('click', event => {
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('.tool-output-btn') : null;
    if (button && container.contains(button) && !button.disabled) void showFullOutput(button);
  }, { signal: lifecycle.signal });
  function barHtml() { return cursors.hasOlder ? `<div class="load-older-bar" id="loadOlderBar"><button class="load-older-btn">Load older messages (${cursors.oldestIndex ?? 0} earlier)</button><span></span></div>` : ''; }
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
  function readerAnchor(indexed: readonly HTMLElement[]) {
    const top = container.getBoundingClientRect().top;
    return indexed.find(node => !node.hidden && node.getBoundingClientRect().bottom > top);
  }
  /** Keeps the oldest pages, live tail and reader/search context; evicted messages become reloadable gaps. */
  function boundActive(reader?: HTMLElement) {
    const indexed = Array.from(container.querySelectorAll<HTMLElement>('[data-msg-index]'));
    if (indexed.length <= MAX_ACTIVE) return false;
    const anchor = reader ?? readerAnchor(indexed);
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
  function insertWindow(messages: readonly RenderMessage[], catchup?: {
    stripLive: boolean; liveTail: HTMLElement | null; indexed: HTMLElement[]; existing: ReadonlySet<number>; contiguous: boolean; reader?: HTMLElement;
  }) {
    const indexed = catchup?.indexed ?? Array.from(container.querySelectorAll<HTMLElement>('[data-msg-index]'));
    const existing = catchup?.existing ?? new Set(indexed.map(node => Number(node.dataset.msgIndex)));
    let next = 0, anchor: HTMLElement | null = null, html = '', inserted: HTMLElement[] = [];
    const flush = () => {
      if (!html) return;
      inserted.push(...insertHtml(html, anchor));
      html = '';
    };
    for (const message of messages) {
      const index = message.index;
      if (index != null && existing.has(index)) continue;
      while (index != null && next < indexed.length && Number(indexed[next]!.dataset.msgIndex) < index) next++;
      const target = index != null && next < indexed.length ? topLevel(indexed[next]!) : catchup?.liveTail ?? null;
      if (target !== anchor) { flush(); anchor = target; }
      html += renderMessage(message);
      if (index != null) cursors.oldestIndex = Math.min(cursors.oldestIndex ?? index, index);
    }
    flush();
    cursors.hasOlder = cursors.oldestIndex != null && cursors.oldestIndex > 0;
    if (boundActive(catchup?.reader) || !catchup?.contiguous) refreshPaging();
    options.finalize(container, { stripLive: catchup?.stripLive ?? false, inserted: inserted.filter(node => node.isConnected) });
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
        if (label) label.textContent = `Couldn’t load messages: ${errorMessage(error)}`;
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
    cursors = { oldestIndex: entry.oldestIndex, lastIndex: entry.lastIndex, lastId: entry.lastId, hasOlder: entry.hasOlder, total: entry.total }; loaded = { key, base: owner.endpoint.base };
    options.mood(entry.moodDescription, entry.moodFace); refreshPaging(); options.jump(container); return true;
  }
  function render(messages: readonly RenderMessage[], emptyBranch = false) {
    if (disposed) return; options.updateMood(messages);
    if (!messages.length) {
      container.innerHTML = emptyBranch
        ? '<div class="empty-state empty-branch-state" style="padding: 48px 24px; text-align: center;"><p style="color: var(--text-muted); max-width: 36ch; line-height: 1.5;">This session’s current branch is empty. Its earlier messages are still saved.</p></div>'
        : '<div class="empty-state" style="padding: 48px;"><p style="color: var(--text-muted);">No messages yet</p></div>';
      barEvents.abort();
      return;
    }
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
      cursors = { oldestIndex: data.firstIndex, lastIndex: data.lastIndex, lastId: data.messages.at(-1)?.id, hasOlder: data.hasMore, total: data.totalMessages || 0 }; render(data.messages, data.emptyBranch === true);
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
  /** Rows from one endpoint never mix with another's: once the session's endpoint moves, paging reloads instead. */
  function endpointMoved(owner: Owner) {
    if (!loaded || loaded.key !== sessionRefKey(owner.selection) || loaded.base === owner.endpoint.base) return false;
    void load(owner.selection); return true;
  }
  async function loadOlder() {
    // Concurrent consumers join the existing request; the original operation
    // keeps its selection owner and applies the page under its own guards.
    const owner = capture(); if (!owner || endpointMoved(owner)) return;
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
    const bar = container.querySelector<HTMLElement>('#loadOlderBar'), button = bar?.querySelector<HTMLElement>('.load-older-btn');
    if (button) button.textContent = 'Loading…';
    if (button?.nextElementSibling) button.nextElementSibling.textContent = '';
    const anchor = container.querySelector<HTMLElement>(':scope > .message, :scope > details.tool-group'), offset = anchor?.getBoundingClientRect().top || 0;
    try {
      const data = await page(owner, 'limit=50&before=' + before); if (!owns(owner) || older !== operation) return;
      if (data.messages.length) {
        insertWindow(data.messages);
        if (!document.getElementById('moodIndicator')) options.updateMood(data.messages);
        if (anchor?.isConnected && container.contains(anchor)) container.scrollTop += anchor.getBoundingClientRect().top - offset;
      } else if (cursors.oldestIndex === before) { cursors.hasOlder = false; container.querySelector('#loadOlderBar')?.remove(); bindBar(); }
    } catch (error) {
      if (owns(owner) && older === operation && button?.isConnected) {
        button.textContent = 'Retry loading';
        if (button.nextElementSibling) button.nextElementSibling.textContent = ' ' + errorMessage(error);
      }
    }
  }
  // Fill unused slots; on overflow keep at least half for the reader. The
  // rest is an explicit, bidirectionally pageable gap, not a pending drain.
  const tailBudget = (mounted: number) => Math.max(MAX_ACTIVE / 2, MAX_ACTIVE - mounted);
  function applySkipped(id: string, effects: unknown) {
    if (!record(effects)) return false;
    if (Array.isArray(effects.echoes)) {
      for (const text of effects.echoes) if (typeof text === 'string') options.consumeEcho(id, text);
    }
    const mood = effects.mood;
    if (record(mood) && typeof mood.description === 'string' && typeof mood.face === 'string') options.mood(mood.description, mood.face);
    return effects.assistant === true;
  }
  async function catchup(selection = sessionState.captureSelection(), preserveLive = false): Promise<void> {
    const owner = capture(selection); if (!owner) return;
    if (cursors.lastIndex == null) { if (retryTimer === undefined) return load(selection); return; }
    if (endpointMoved(owner)) return;
    const sequence = ++catchupSequence, after = cursors.lastIndex, id = owner.selection.id;
    const limit = tailBudget(container.querySelectorAll('[data-msg-index]').length);
    const echoes = options.hasPendingEcho?.(id) ?? true;
    const liveSelector = ':scope > .message:not([data-msg-index]), :scope > .live-tool-panel';
    const priorLive = new Set(container.querySelectorAll<HTMLElement>(liveSelector));
    try {
      const raw = await requestPage(owner, `after=${after}&tailLimit=${limit}${echoes ? '&echoes=1' : ''}`);
      if (!owns(owner) || sequence !== catchupSequence) return;
      if (!record(raw) || !Array.isArray(raw.messages)) throw new Error('Invalid transcript page');
      const meta = record(raw.catchup) ? raw.catchup : null;
      if ((cursor(raw.totalMessages) ?? Infinity) <= after || (meta && cursors.lastId && meta.afterId !== cursors.lastId)) {
        cache.delete(sessionRefKey(owner.selection));
        return load(owner.selection);
      }
      // Older hosts ignore tailLimit. Paging/search may also have filled slots
      // during the fetch. Cut before decoding content, tool details or Markdown.
      const indexed = Array.from(container.querySelectorAll<HTMLElement>('[data-msg-index]'));
      const drop = raw.messages.length - tailBudget(indexed.length);
      const data = decodeTranscriptPage(drop > 0 ? { ...raw, messages: raw.messages.slice(drop) } : raw);
      sessionState.mergeCurrentSession(owner.selection, data.session);
      if (data.totalMessages != null) cursors.total = data.totalMessages;
      if (!data.messages.length) return;
      const existing = new Set(indexed.map(node => Number(node.dataset.msgIndex)));
      let assistant = applySkipped(id, meta?.skipped);
      if (drop > 0) assistant = applySkipped(id, catchupEffects(raw.messages, 0, drop, echoes)) || assistant;
      for (const message of data.messages) {
        if (message.role === 'user') options.consumeEcho(id, message.content);
        if (message.role === 'assistant' && (message.index == null || !existing.has(message.index))) assistant = true;
      }
      options.updateMood(data.messages);
      const pinned = options.pinned(container);
      const first = data.messages[0]!.index, last = data.lastIndex;
      const contiguous = first === after + 1 && Number(indexed.at(-1)?.dataset.msgIndex) === after;
      const reader = !pinned && (!contiguous || indexed.length + data.messages.length > MAX_ACTIVE) ? readerAnchor(indexed) : undefined;
      const offset = reader?.getBoundingClientRect().top;
      // A new turn may have started while this snapshot was in flight. Only
      // reconcile bubbles already present when it was requested.
      let liveTail: HTMLElement | null = null;
      for (const el of container.querySelectorAll<HTMLElement>(liveSelector)) {
        const arrived = !priorLive.has(el);
        const active = el.dataset.streaming === 'true' || el.classList.contains('live-tool-panel');
        if (arrived && active) preserveLive = true;
        if (arrived || (preserveLive && active)) {
          liveTail ??= el;
        } else if (el.classList.contains('message') && (assistant || !el.classList.contains('assistant'))) el.remove();
      }
      // Protect the whole admitted tail during eviction, including overlapping
      // search hits. It is at most half the budget when eviction is needed.
      if (first != null && last != null) protectedRange = { start: first, end: last };
      try { insertWindow(data.messages, { indexed, existing, stripLive: !preserveLive, liveTail, contiguous, reader }); }
      finally { protectedRange = null; }
      if (last != null && last > after) { cursors.lastIndex = last; cursors.lastId = data.messages.at(-1)?.id; }
      if (reader?.isConnected && offset != null) container.scrollTop += reader.getBoundingClientRect().top - offset;
      if (pinned) options.scroll(container); else options.jump(container);
    } catch (error) { if (owns(owner) && sequence === catchupSequence) console.error('fetchNewMessagesSince failed:', error); }
  }
  return { load, loadOlder, ensureMessage, catchup, render, stash, restore, reset, retire, barHtml, maybeOlder(root: HTMLElement | null) { if (root && root.scrollTop <= 200) void loadOlder(); },
    deleteCached: (key: string) => cache.delete(key), retainedRoots: cache.roots, pruneCache: cache.prune,
    get oldestIndex() { return cursors.oldestIndex; }, get lastIndex() { return cursors.lastIndex; }, get hasOlder() { return cursors.hasOlder; }, get total() { return cursors.total; }, get loadingOlder() { return !!older; },
    dispose() { if (disposed) return; lifecycle.abort(); retire(); disposed = true; cache.clear(); loaded = null; } };
}
