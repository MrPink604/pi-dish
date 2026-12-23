import { errorMessage, readJson, type ApiRequest, type HostEndpoint } from './api-client';
import type { SelectionOwner, SessionState } from './session-state';
import { record } from '../core/helper-values';
import { viewHistory } from './view-history';
import { CARD_PING, cardDocument, cardValueText, installFramePolicy, MAX_CARD_VALUE } from './page-card-frame';

const PREFS_KEY = 'pi-dish-page-cards';
const MAX_PREFS = 200;
/** A value that changed this recently cannot be sent yet: the page must not swap it under the user's tap. */
const SETTLE_MS = 500;
const ANSWER_MS = 5_000;
const AUTO_PAUSE_MS = 10_000;

type Switch = 'auto' | 'net';
/** Switches by card, keyed `<host>~<token>`. */
type StoredSwitches = Record<string, Partial<Record<Switch, boolean>>>;
interface Card {
  readonly token: string;
  title: string;
  anchor: number | null;
  updatedAt: number;
  readonly el: HTMLElement;
  frame: HTMLIFrameElement | null;
  /** Bumped by every (re)load; an older fetch or frame is stale. */
  load: number;
  /** The height the page last asked for, before the caps. */
  height: number;
  /** False until it sits after its `anchor` message. */
  placed: boolean;
  /** Whether the frame's document answered the last ping. */
  here: boolean;
  /** What the bar shows and Send delivers. */
  value: { readonly id: string; readonly text: string; readonly at: number } | null;
  sending: boolean;
  autoPausedUntil: number;
}

const SHELL = `<div class="page-card-head"><strong class="page-card-title"></strong><span class="badge">made by the agent</span>
  <button type="button" class="btn-sm" data-page-card="full" aria-label="Open full screen">⤢</button></div>
<div class="page-card-stage"></div>
<div class="page-card-value" hidden><div>The page wants to send:</div><pre tabindex="0"></pre>
  <div class="page-card-more" hidden>↓ More below: scroll to see the whole value</div>
  <button type="button" class="btn-sm btn-primary" data-page-card="send">Send to agent</button>
  <button type="button" class="btn-sm" data-page-card="discard">Discard</button></div>
<div class="page-card-foot"><label><input type="checkbox" data-page-card="auto"> Send without asking</label>
  <label><input type="checkbox" data-page-card="net"> Internet access</label><span class="page-card-note" role="status"></span></div>`;

// randomUUID needs a secure context; plain-http LAN hosts have only getRandomValues.
const randomId = () => [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join('');

/**
 * The selected session's page cards, inline in `#messages`. Each page runs in
 * its own sandboxed frame; the value bar and both switches are pi-dish's own
 * controls outside it. The switches live in this browser's storage, so neither
 * the page nor an agent calling the API can turn one on.
 */
export function createPageCards(options: {
  document: Document; window: Window; sessionState: SessionState; storage: Pick<Storage, 'getItem' | 'setItem'>;
  request: ApiRequest; host: (id: string | null) => HostEndpoint | null;
  /** False only when the host is known to lack `pageCardsV1`. */
  supports: (host: HostEndpoint) => boolean;
  pinned: (container: HTMLElement) => boolean; scroll: (container: HTMLElement) => void;
}) {
  const { document, window: win, sessionState } = options;
  const container = document.getElementById('messages')!;
  const cards = new Map<string, Card>();
  let owner: SelectionOwner | null = null;
  let full: { card: Card; scrollTop: number } | null = null;
  let listRequest = 0, listShown = 0;
  installFramePolicy(document, win.location.origin);
  const layer = viewHistory(win).layer('piDishPageCard');
  viewHistory(win).onUserPopState(() => { if (full && !layer.current()) closeFull(); });
  const near = new IntersectionObserver(entries => {
    for (const { isIntersecting, target } of entries) {
      const card = isIntersecting ? cards.get((target as HTMLElement).dataset.token || '') : undefined;
      if (card) { near.unobserve(target); void loadFrame(card); }
    }
  }, { root: container, rootMargin: '600px' });

  const part = <T extends HTMLElement = HTMLElement>(card: Card, selector: string) => card.el.querySelector<T>(selector)!;
  const note = (card: Card, text: string) => { part(card, '.page-card-note').textContent = text; };

  function prefs(): StoredSwitches {
    try { const value: unknown = JSON.parse(options.storage.getItem(PREFS_KEY) || '{}'); return record(value) ? value as StoredSwitches : {}; } catch { return {}; }
  }
  const prefKey = (card: Card) => `${owner?.host ?? ''}~${card.token}`;
  const isOn = (card: Card, name: Switch) => prefs()[prefKey(card)]?.[name] === true;
  function setSwitch(card: Card, name: Switch, on: boolean): void {
    const { [prefKey(card)]: current, ...rest } = prefs();
    try {
      options.storage.setItem(PREFS_KEY, JSON.stringify(Object.fromEntries(
        [...Object.entries(rest), [prefKey(card), { ...current, [name]: on }]].slice(-MAX_PREFS))));
    } catch {}
    part<HTMLInputElement>(card, `[data-page-card="${name}"]`).checked = isOn(card, name);
    if (name === 'net') void loadFrame(card);
  }

  /** A request to the owning session's card routes, or null once another session was selected. */
  async function call(path: string, init?: Parameters<ApiRequest>[2]): Promise<{ ok: boolean; status: number; data: Record<string, unknown> } | null> {
    const captured = owner, endpoint = captured && options.host(captured.host);
    if (!captured || !endpoint) return null;
    const response = await options.request(endpoint, `/api/sessions/${encodeURIComponent(captured.id)}/cards${path}`, init);
    const data = await readJson(response);
    return owner === captured ? { ok: response.ok, status: response.status, data: record(data) ? data : {} } : null;
  }

  // ---- the frame ----

  function fail(card: Card, text: string): void {
    card.load++;
    card.frame = null;
    const message = document.createElement('p'), retry = document.createElement('button');
    message.textContent = text;
    retry.type = 'button'; retry.className = 'btn-sm'; retry.dataset.pageCard = 'reload'; retry.textContent = 'Try again';
    part(card, '.page-card-stage').replaceChildren(message, retry);
  }

  async function loadFrame(card: Card): Promise<void> {
    const load = ++card.load, stage = part(card, '.page-card-stage');
    setValue(card, null);
    note(card, '');
    card.frame = null;
    stage.textContent = 'Loading…';
    let html: unknown, problem = 'pi-dish could not load this page';
    try {
      const reply = await call(`/${encodeURIComponent(card.token)}`);
      if (reply?.ok) html = reply.data.html;
      else if (typeof reply?.data.error === 'string') problem = reply.data.error;
    } catch (error) { problem = `${problem}: ${errorMessage(error)}`; }
    if (card.load !== load || cards.get(card.token) !== card) return;
    if (typeof html !== 'string') return fail(card, problem);
    const frame = document.createElement('iframe');
    // Never allow-same-origin. allow-forms only lets a page handle its own submit events; the policy forbids sending one.
    frame.setAttribute('sandbox', 'allow-scripts allow-forms');
    frame.referrerPolicy = 'no-referrer';
    frame.title = card.title;
    frame.addEventListener('load', () => {
      card.here = false;
      frame.contentWindow?.postMessage(CARD_PING, '*');
      setTimeout(() => { if (card.frame === frame && frame.isConnected && !card.here) fail(card, 'The page left its card or did not load'); }, ANSWER_MS);
    });
    frame.srcdoc = cardDocument(html, isOn(card, 'net'));
    card.frame = frame;
    stage.replaceChildren(frame);
  }

  function setHeight(card: Card, height: number): void {
    card.height = height;
    const next = `${Math.round(Math.min(Math.max(height, 60), 560, win.innerHeight * 0.7))}px`;
    if (!card.frame || card.frame.style.height === next) return;
    const pinned = options.pinned(container);
    card.frame.style.height = next;
    if (pinned) options.scroll(container);
  }

  win.addEventListener('resize', () => { for (const card of cards.values()) { if (card.height) setHeight(card, card.height); syncBar(card); } });

  // Only the frame's own window names its card; its message carries no identity.
  win.addEventListener('message', event => {
    const card = event.source && [...cards.values()].find(item => item.frame?.contentWindow === event.source);
    const data: unknown = event.data;
    if (!card || event.origin !== 'null' || !record(data) || data.piDishCard !== 1) return;
    if (data.type === 'here') card.here = true;
    else if (data.type === 'height' && typeof data.height === 'number' && Number.isFinite(data.height)) setHeight(card, data.height);
    else if (data.type === 'escape') { if (full?.card === card) closeFull(); }
    else if (data.type === 'send') {
      // `pi.send` leaves out a JSON that is too large.
      const text = typeof data.json === 'string' && data.json.length <= MAX_CARD_VALUE ? cardValueText(data.json) : null;
      if (text === null) { setValue(card, null); return note(card, 'The page\'s value is too large'); }
      setValue(card, { id: randomId(), text, at: Date.now() });
      // A page that sends by itself on load would repeat at every reload, so automatic sending waits for the user's first touch.
      // The page reports that touch, so this is a courtesy, not a guard: the switch and the server's rate limit are what bound it.
      if (data.touched === true && isOn(card, 'auto') && Date.now() > card.autoPausedUntil) void send(card, true);
    }
  });

  // ---- the value bar ----

  function setValue(card: Card, value: Card['value']): void {
    card.value = value;
    if (value) {
      const pre = part(card, '.page-card-value pre');
      if (pre.textContent !== value.text) { pre.textContent = value.text; pre.scrollTop = 0; }
      note(card, '');
      setTimeout(() => syncBar(card), SETTLE_MS);
    }
    syncBar(card);
  }
  const settled = (card: Card) => !!card.value && Date.now() - card.value.at >= SETTLE_MS;
  function syncBar(card: Card): void {
    part(card, '.page-card-value').hidden = !card.value;
    part<HTMLButtonElement>(card, '[data-page-card="send"]').disabled = card.sending || !settled(card);
    const pre = part(card, '.page-card-value pre');
    part(card, '.page-card-more').hidden = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 2;
  }

  async function send(card: Card, auto: boolean): Promise<void> {
    const value = card.value;
    if (!value || card.sending) return;
    card.sending = true;
    syncBar(card);
    note(card, 'Sending…');
    let text = '', done = false, retryId = value.id, unclear = '';
    try {
      const reply = await call(`/${encodeURIComponent(card.token)}/send`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Pi-Dish-Client': '1' },
        body: JSON.stringify({ id: value.id, value: value.text, auto }),
      });
      if (!reply) return;
      const { state, error } = reply.data, reason = typeof error === 'string' ? error : `HTTP ${reply.status}`;
      done = reply.ok && (state === 'delivered' || state === 'uncertain');
      if (done) text = state === 'delivered' ? 'Sent to the agent ✓' : `Sent, but not confirmed: ${reason}`;
      // A refusal sent nothing, so the next try is a new send.
      else if (reply.ok ? state === 'failed' : reply.status < 500 && typeof error === 'string') { text = `Not sent: ${reason}`; retryId = randomId(); }
      // Lost, cut off or a proxy's own: the same id asks for the outcome.
      else unclear = reason;
      if (reply.status === 429) card.autoPausedUntil = Date.now() + AUTO_PAUSE_MS;
    } catch (error) { unclear = errorMessage(error); }
    finally { card.sending = false; }
    const current = card.value === value;
    if (unclear) text = `No clear answer (${unclear}).${current ? ' Send again to check; it is never sent twice.' : ''}`;
    if (current) setValue(card, done ? null : { ...value, id: retryId });
    else syncBar(card);
    note(card, current ? text : `Earlier value: ${text}`);
  }

  // ---- full screen ----

  // The frame never moves in the DOM, which would reload it: the card itself covers the screen, in the top layer where there is one.
  function openFull(card: Card): void {
    const { el } = card, scrollTop = container.scrollTop;
    el.classList.add('is-full');
    if (win.getComputedStyle(el).position !== 'fixed') { el.classList.remove('is-full'); return note(card, 'Reload pi-dish to open full screen'); }
    full = { card, scrollTop };
    el.popover = 'manual';
    el.showPopover?.();
    syncFullButton(card);
    layer.push(() => full?.card === card);
  }
  function closeFull(): boolean {
    if (!full) return false;
    const { card, scrollTop } = full;
    full = null;
    if (card.el.isConnected) card.el.hidePopover?.();
    card.el.removeAttribute('popover');
    card.el.classList.remove('is-full');
    container.scrollTop = scrollTop;
    syncFullButton(card);
    if (layer.current()) layer.pop(); else layer.release();
    if (!card.placed) { sync(); card.el.scrollIntoView({ block: 'nearest' }); }
    return true;
  }
  function syncFullButton(card: Card): void {
    const button = part(card, '[data-page-card="full"]'), open = full?.card === card;
    button.textContent = open ? '✕ Close' : '⤢';
    button.setAttribute('aria-label', open ? 'Close full screen' : 'Open full screen');
    syncBar(card);
  }

  // ---- the cards ----

  function create(token: string): Card {
    const el = document.createElement('section');
    el.className = 'page-card';
    el.dataset.token = token;
    el.innerHTML = SHELL;
    const card: Card = {
      token, title: '', anchor: null, updatedAt: -1, el, frame: null, load: 0, height: 0, placed: false, here: false, value: null, sending: false, autoPausedUntil: 0,
    };
    for (const name of ['auto', 'net'] as const) part<HTMLInputElement>(card, `[data-page-card="${name}"]`).checked = isOn(card, name);
    part(card, '.page-card-value pre').addEventListener('scroll', () => syncBar(card));
    el.addEventListener('click', event => {
      const action = event.target instanceof Element ? event.target.closest<HTMLElement>('button[data-page-card]')?.dataset.pageCard : null;
      if (action === 'full') { if (full?.card === card) closeFull(); else openFull(card); }
      else if (action === 'send' && settled(card)) void send(card, false);
      else if (action === 'discard') setValue(card, null);
      else if (action === 'reload') void loadFrame(card);
    });
    el.addEventListener('change', event => {
      const input = event.target instanceof HTMLInputElement ? event.target : null, name = input?.dataset.pageCard;
      if (input && (name === 'auto' || name === 'net')) setSwitch(card, name, input.checked);
    });
    return card;
  }

  /** Puts new, republished and detached cards after their message. One already in place, or open full screen, stays: moving a frame can reload its page. */
  function sync(root: HTMLElement | null = container): void {
    if (root !== container || !owner || !sessionState.ownsSelection(owner)) return;
    for (const card of cards.values()) {
      if (card.el.parentElement === container && (card.placed || full?.card === card)) continue;
      const first = container.querySelector<HTMLElement>('[data-msg-index]');
      const exact = card.anchor === null ? null : container.querySelector(`[data-msg-index="${card.anchor}"]`);
      // Anchored in history that is not loaded: it appears when that page is.
      if (!exact && card.anchor !== null && first && card.anchor < Number(first.dataset.msgIndex)) { card.el.remove(); continue; }
      let after: Element | null = exact;
      while (after?.parentElement && after.parentElement !== container) after = after.parentElement;
      while (after?.nextElementSibling?.matches('.review-deck, .page-card') && after.nextElementSibling !== card.el) after = after.nextElementSibling;
      const pinned = options.pinned(container);
      const before = after ? after.nextSibling : null;
      // moveBefore (Chrome 133) keeps the page running.
      if (before !== card.el) {
        if (container.moveBefore && card.el.parentElement === container) container.moveBefore(card.el, before);
        else container.insertBefore(card.el, before);
      }
      card.placed = true;
      if (!card.load) near.observe(card.el);
      if (pinned) options.scroll(container);
    }
  }

  function clear(): void {
    closeFull();
    near.disconnect();
    for (const card of cards.values()) card.el.remove();
    cards.clear();
    owner = null;
  }

  /** Reads the selected session's cards: on selection, on every stream connect and on `page_cards`. */
  async function load(selection: SelectionOwner | null = sessionState.captureSelection()): Promise<void> {
    if (!selection || !sessionState.ownsSelection(selection)) return;
    if (owner?.id !== selection.id || owner.host !== selection.host || !sessionState.ownsSelection(owner)) { clear(); owner = selection; }
    const endpoint = options.host(selection.host);
    if (!endpoint || !options.supports(endpoint)) return;
    // A host from before cards answers 404; an unreachable one is read again at the next connect.
    const request = ++listRequest, reply = await call('').catch(() => null);
    // An answer older than the one shown would take newer cards away.
    if (!reply?.ok || !Array.isArray(reply.data.cards) || request < listShown) return;
    listShown = request;
    const listed = new Set<string>();
    for (const row of reply.data.cards) {
      if (!record(row) || typeof row.token !== 'string' || typeof row.updatedAt !== 'number') continue;
      listed.add(row.token);
      const card = cards.get(row.token) ?? create(row.token);
      cards.set(row.token, card);
      if (row.updatedAt <= card.updatedAt) continue;
      // Published again: the card moves to where the agent is now, once the user closes full screen.
      card.placed = false;
      card.anchor = typeof row.anchorMessageIndex === 'number' ? row.anchorMessageIndex : null;
      card.updatedAt = row.updatedAt;
      card.title = (typeof row.title === 'string' && row.title) || 'Untitled page';
      part(card, '.page-card-title').textContent = card.title;
      if (card.load) void loadFrame(card);
    }
    for (const card of cards.values()) if (!listed.has(card.token)) { setValue(card, null); fail(card, 'This page is no longer published'); }
    sync();
  }

  return { load, sync, clear, closeFull };
}
