import { escapeHtml } from '../core/helper-format';
import { record } from '../core/helper-values';
import { countLabel, formatRelativeTime } from './helper-format';
import { afterBacks, onUserPopState, traversalBack } from './history-traversal';
import type { ApiRequest } from './api-client';
import type { BrowserHost } from './host-view';
import type { SidebarReview } from './sidebar-render';

const POLL_MS = 10_000;
/** Features this browser can answer reviews with; an entry requiring another shows "Reload pi-dish to open". */
const KNOWN_REQUIREMENTS: ReadonlySet<string> = new Set();
const HISTORY_KEY = 'piDishReviewInbox';

/** An open review with the identity captured from the host that listed it. */
export interface InboxEntry {
  readonly hostId: string | null; readonly sessionId: string; readonly reviewId: string;
  readonly sessionName: string | null; readonly title: string; readonly createdAt: number;
  readonly cards: number; readonly questions: number; readonly blocked: boolean; readonly openable: boolean;
  /** From a private session (listed only while this tab holds its host's unlock); unknown counts as private. */
  readonly private: boolean;
}
export type ReviewTarget = Pick<InboxEntry, 'hostId' | 'sessionId' | 'reviewId'>;

export function decodeInbox(value: unknown, hostId: string | null): InboxEntry[] | null {
  if (!record(value) || !Array.isArray(value.reviews)) return null;
  return value.reviews.flatMap((row: unknown): InboxEntry[] => {
    if (!record(row) || typeof row.id !== 'string' || typeof row.sessionId !== 'string' || typeof row.title !== 'string') return [];
    const requires = Array.isArray(row.requires) ? row.requires.filter((item): item is string => typeof item === 'string') : [];
    return [{
      hostId, sessionId: row.sessionId, reviewId: row.id, title: row.title,
      sessionName: typeof row.sessionName === 'string' && row.sessionName ? row.sessionName : null,
      createdAt: typeof row.createdAt === 'number' ? row.createdAt : 0,
      cards: typeof row.cards === 'number' ? row.cards : 0, questions: typeof row.questions === 'number' ? row.questions : 0,
      blocked: row.blocked === true, openable: requires.every(item => KNOWN_REQUIREMENTS.has(item)),
      private: row.private !== false,
    }];
  });
}

/** Queue order across hosts: blocked first, then oldest. */
export function compareInboxEntries(a: InboxEntry, b: InboxEntry): number {
  return Number(b.blocked) - Number(a.blocked) || a.createdAt - b.createdAt || (a.reviewId < b.reviewId ? -1 : a.reviewId > b.reviewId ? 1 : 0);
}

type InboxHost = Readonly<BrowserHost>;
interface HostInbox { readonly identity: string; etag: string | null; entries: InboxEntry[] }

/**
 * Polls `GET /api/reviews` on every pollable host advertising `reviewInboxV1`
 * and owns the counts, the badges and the inbox takeover (`.main.reviews-open`).
 * The takeover holds one history entry: Back closes it in place, and a row
 * opened from it leaves that entry beneath the deck so Back returns to the list.
 */
export function createReviewInbox(options: {
  document: Document; window: Window; request: ApiRequest; root: HTMLElement;
  hosts: () => readonly InboxHost[]; supports: (host: InboxHost) => boolean; fleetReady: () => Promise<void>;
  sessionName: (hostId: string | null, sessionId: string) => string | null;
  hostLabel: (hostId: string | null) => string; multiHost: () => boolean;
  closeOtherViews: () => void; changed: () => void;
  /** Opens a tapped row's session; `current()` turns false once the user navigates (Back, the inbox again), so a late lookup must not select. */
  open: (target: ReviewTarget, current: () => boolean) => void;
}) {
  const { document, window } = options;
  const byHost = new Map<string, HostInbox>();
  const rowHtml = new WeakMap<Element, string>();
  const bootId = Math.random().toString(36).slice(2);
  let entries: InboxEntry[] = [];
  let signature = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  let flight: Promise<void> | null = null;
  let again = false;
  let started = false;
  // Bumped when this tab's unlock credentials change: answers to earlier requests are discarded.
  let credentials = 0;
  let historyToken: string | null = null;
  let historySeq = 0;
  let launcherCount = -1;
  // Bumped by every row tap and every user navigation: a row's lookup that finishes later than either is stale.
  let rowNavigation = 0;
  // Until a poll answers (at boot, and after credentials change) the list says nothing about public reviews: the OS badge waits.
  let launcherHeld = true;

  const identityOf = (host: InboxHost) => JSON.stringify([host.hostId, host.base, host.token || '']);
  const keyOf = (entry: ReviewTarget) => `${entry.hostId ?? ''}:${entry.reviewId}`;
  const isOpen = () => options.root.classList.contains('reviews-open');

  async function pollHost(host: InboxHost, generation: number): Promise<void> {
    const identity = identityOf(host);
    const known = byHost.get(identity);
    const headers: Record<string, string> = known?.etag ? { 'If-None-Match': known.etag } : {};
    try {
      // no-store keeps the HTTP cache out of the way so a 304 reaches this code and the ETag stays ours.
      const response = await options.request(host, '/api/reviews', { headers, cache: 'no-store', timeoutMs: 10_000 });
      if (generation !== credentials || (response.status === 304 && known)) return;
      if (response.status === 404) { byHost.delete(identity); return; }
      if (!response.ok) return;
      const decoded = decodeInbox(await response.json().catch(() => null), host.hostId || null);
      if (decoded && generation === credentials) byHost.set(identity, { identity, etag: response.headers.get('ETag'), entries: decoded });
    } catch {
      // Unreachable for now: keep what it last reported; the next poll retries.
    }
  }

  async function pollAll(): Promise<void> {
    if (!started) { started = true; await options.fleetReady(); }
    const generation = credentials;
    const hosts = options.hosts().filter(host => (host.self || host.hostId) && options.supports(host));
    const live = new Set(hosts.map(identityOf));
    await Promise.all(hosts.map(host => pollHost(host, generation)));
    // reset() already cleared and published; this round's answers were dropped.
    if (generation !== credentials) return;
    for (const identity of [...byHost.keys()]) if (!live.has(identity)) byHost.delete(identity);
    launcherHeld = false;
    publish();
  }

  /** Polls every host now (coalesced); the ETag keeps an unchanged host to a 304. */
  function refresh(): Promise<void> {
    if (flight) { again = true; return flight; }
    clearTimeout(timer);
    flight = pollAll().finally(() => {
      flight = null;
      if (again) { again = false; void refresh(); return; }
      if (document.visibilityState === 'visible') timer = setTimeout(() => { void refresh(); }, POLL_MS);
    });
    return flight;
  }

  function publish(): void {
    entries = [...byHost.values()].flatMap(inbox => inbox.entries).sort(compareInboxEntries);
    const next = JSON.stringify(entries);
    renderBadges();
    if (isOpen()) renderList();
    if (next === signature) return;
    signature = next;
    options.changed();
  }

  function renderBadges(): void {
    const count = entries.length;
    const supported = options.hosts().some(options.supports);
    for (const button of Array.from(document.querySelectorAll<HTMLElement>('[data-review-inbox-button]'))) {
      // Phone buttons appear only with something waiting; the desktop one whenever a host can report.
      button.hidden = button.dataset.reviewInboxButton === 'waiting' ? count === 0 : !supported;
      button.title = count ? `${countLabel(count, 'review')} waiting` : 'Reviews';
      const badge = button.querySelector<HTMLElement>('.review-inbox-badge');
      if (badge) { badge.textContent = count ? String(count) : ''; badge.hidden = count === 0; }
    }
    // The launcher badge outlives this tab and is shared with locked windows: it counts public reviews only.
    if (launcherHeld) return;
    const launcher = entries.reduce((sum, entry) => entry.private ? sum : sum + 1, 0);
    if (launcher === launcherCount) return;
    launcherCount = launcher;
    const nav = window.navigator as Navigator & { setAppBadge?: (count?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    if (launcher && nav.setAppBadge) nav.setAppBadge(launcher).catch(() => {});
    else if (!launcher && nav.clearAppBadge) nav.clearAppBadge().catch(() => {});
  }

  function entryHtml(entry: InboxEntry, key: string): string {
    const who = entry.sessionName || options.sessionName(entry.hostId, entry.sessionId) || 'Session';
    const where = options.multiHost() ? ` · ${escapeHtml(options.hostLabel(entry.hostId))}` : '';
    const counts = `${countLabel(entry.cards, 'card')} · ${countLabel(entry.questions, 'question')}`;
    return `<button type="button" class="review-inbox-row${entry.blocked ? ' blocked' : ''}" data-review-inbox-key="${escapeHtml(key)}"${entry.openable ? '' : ' disabled'}>`
      + `<span class="review-inbox-row-title">${entry.blocked ? '<span class="review-inbox-chip">Blocked</span>' : ''}${escapeHtml(entry.title)}</span>`
      + `<span class="review-inbox-row-meta">${escapeHtml(who)}${where} · ${escapeHtml(formatRelativeTime(entry.createdAt))} · ${counts}</span>`
      + (entry.openable ? '' : '<span class="review-inbox-row-meta">Reload pi-dish to open</span>')
      + '</button>';
  }

  /** Keyed in place: a row whose markup is unchanged keeps its node, so a poll never drops keyboard focus. */
  function renderList(): void {
    const body = document.getElementById('reviewInboxBody');
    const total = document.getElementById('reviewInboxCount');
    if (total) total.textContent = entries.length ? String(entries.length) : '';
    if (!body) return;
    const wanted = entries.map(entry => { const key = keyOf(entry); return { key, html: entryHtml(entry, key) }; });
    if (!wanted.length) wanted.push({ key: 'empty', html: '<p class="review-inbox-empty" data-review-inbox-key="empty">Nothing waiting.</p>' });
    const silent = options.hosts().filter(host => !options.supports(host));
    if (silent.length) {
      const labels = silent.map(host => escapeHtml(options.hostLabel(host.hostId || null))).join(', ');
      wanted.push({ key: 'silent', html: `<p class="review-inbox-note" data-review-inbox-key="silent">Not reporting (older pi-dish): ${labels}</p>` });
    }
    const live = new Map<string, Element>();
    for (const child of Array.from(body.children)) {
      const key = child.getAttribute('data-review-inbox-key');
      if (key !== null && rowHtml.get(child) !== undefined) live.set(key, child);
    }
    const focused = document.activeElement instanceof Element && body.contains(document.activeElement)
      ? document.activeElement.closest('[data-review-inbox-key]')?.getAttribute('data-review-inbox-key') ?? null : null;
    const kept = new Set<Element>();
    let cursor = body.firstElementChild;
    for (const { key, html } of wanted) {
      let node = live.get(key);
      if (!node || rowHtml.get(node) !== html) {
        const template = document.createElement('template');
        template.innerHTML = html;
        node = template.content.firstElementChild!;
        rowHtml.set(node, html);
      }
      kept.add(node);
      if (node === cursor) cursor = node.nextElementSibling;
      else body.insertBefore(node, cursor);
    }
    for (const child of Array.from(body.children)) if (!kept.has(child)) child.remove();
    // A focused row whose text changed (its age) was replaced: focus its successor.
    if (focused && !body.contains(document.activeElement)) {
      body.querySelector<HTMLElement>(`[data-review-inbox-key="${CSS.escape(focused)}"]`)?.focus();
    }
  }

  function stateToken(): string | null {
    const state: unknown = window.history.state;
    return record(state) && typeof state[HISTORY_KEY] === 'string' ? state[HISTORY_KEY] : null;
  }

  function stateWithoutToken(): Record<string, unknown> | null {
    const state: unknown = window.history.state;
    if (!record(state)) return null;
    const next: Record<string, unknown> = { ...state };
    delete next[HISTORY_KEY];
    return Object.keys(next).length ? next : null;
  }

  function show(): void {
    rowNavigation += 1;
    options.closeOtherViews();
    options.root.classList.add('reviews-open');
    renderList();
    void refresh();
  }

  function open(): void {
    if (isOpen()) return;
    show();
    historyToken = null;
    // Pushed once any earlier programmatic Back (a closed lightbox's, a closed inbox's) has landed, or it would pop this entry.
    afterBacks(window, () => {
      if (!isOpen() || historyToken) return;
      const token = `${bootId}:${++historySeq}`;
      try {
        const prev = record(window.history.state) ? window.history.state : {};
        window.history.pushState({ ...prev, [HISTORY_KEY]: token }, '', window.location.href);
        historyToken = token;
      } catch {}
    });
  }

  /** Programmatic closes pop the takeover's own history entry, so Back never needs a second press. */
  function close(fromPopState = false): void {
    if (!isOpen()) return;
    options.root.classList.remove('reviews-open');
    const token = historyToken;
    historyToken = null;
    if (!fromPopState && token && stateToken() === token) traversalBack(window);
  }

  /** A row leaves the inbox entry beneath the deck: Back from the deck returns to the list, Back again closes it. */
  function openRow(entry: InboxEntry): void {
    const token = historyToken;
    options.root.classList.remove('reviews-open');
    historyToken = null;
    if (token && stateToken() === token) {
      try { window.history.pushState(stateWithoutToken(), '', window.location.href); } catch {}
    }
    const navigation = ++rowNavigation;
    options.open(entry, () => navigation === rowNavigation);
  }

  function onBodyClick(event: Event): void {
    const row = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('button[data-review-inbox-key]') : null;
    const key = row && !row.disabled ? row.dataset.reviewInboxKey : undefined;
    const entry = key ? entries.find(item => keyOf(item) === key) : undefined;
    if (entry) openRow(entry);
  }

  function mount(): void {
    // A reload while open leaves the previous boot's entry behind: it is no longer a takeover.
    if (stateToken() !== null) {
      try { window.history.replaceState(stateWithoutToken(), '', window.location.href); } catch {}
    }
    // A programmatic Back (the inbox's own close, a lightbox's) landing is not the user's navigation.
    onUserPopState(window, () => {
      rowNavigation += 1;
      const token = stateToken();
      // Back from a deck opened here (or Forward onto the list): the inbox again.
      if (token?.startsWith(`${bootId}:`)) {
        historyToken = token;
        if (!isOpen()) show();
        return;
      }
      if (isOpen()) close(true);
    });
    document.getElementById('reviewInboxBody')?.addEventListener('click', onBodyClick);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void refresh(); else clearTimeout(timer); });
    renderBadges();
    void refresh();
  }

  return {
    mount, open, close, isOpen, refresh,
    /**
     * This tab's unlock credentials changed (PIN unlock or PIN change): forget every
     * listed review and ETag at once, discard answers to earlier requests, and poll again.
     */
    reset(): void {
      credentials += 1;
      launcherHeld = true;
      byHost.clear();
      publish();
      void refresh();
    },
    sidebar(): SidebarReview[] {
      return entries.map(({ hostId, sessionId, reviewId, title, blocked, openable }) => ({ hostId, sessionId, reviewId, title, blocked, openable }));
    },
  };
}
