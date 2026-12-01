import { escapeHtml } from '../core/helper-format';
import { record } from '../core/helper-values';
import { countLabel, formatRelativeTime } from './helper-format';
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
 * The takeover holds one history entry so Back closes it instead of leaving the app.
 */
export function createReviewInbox(options: {
  document: Document; window: Window; request: ApiRequest; root: HTMLElement;
  hosts: () => readonly InboxHost[]; supports: (host: InboxHost) => boolean; fleetReady: () => Promise<void>;
  sessionName: (hostId: string | null, sessionId: string) => string | null;
  hostLabel: (hostId: string | null) => string; multiHost: () => boolean;
  closeOtherViews: () => void; open: (target: ReviewTarget) => void; changed: () => void;
}) {
  const { document, window } = options;
  const byHost = new Map<string, HostInbox>();
  const bootId = Math.random().toString(36).slice(2);
  let entries: InboxEntry[] = [];
  let signature = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  let flight: Promise<void> | null = null;
  let again = false;
  let started = false;
  let historyToken: string | null = null;
  let historySeq = 0;
  let pendingBack = false;
  let deferredPush = false;
  let badgeCount = -1;

  const identityOf = (host: InboxHost) => JSON.stringify([host.hostId, host.base, host.token || '']);
  const isOpen = () => options.root.classList.contains('reviews-open');

  async function pollHost(host: InboxHost): Promise<void> {
    const identity = identityOf(host);
    const known = byHost.get(identity);
    const headers: Record<string, string> = known?.etag ? { 'If-None-Match': known.etag } : {};
    try {
      // no-store keeps the HTTP cache out of the way so a 304 reaches this code and the ETag stays ours.
      const response = await options.request(host, '/api/reviews', { headers, cache: 'no-store', timeoutMs: 10_000 });
      if (response.status === 304 && known) return;
      if (response.status === 404) { byHost.delete(identity); return; }
      if (!response.ok) return;
      const decoded = decodeInbox(await response.json().catch(() => null), host.hostId || null);
      if (decoded) byHost.set(identity, { identity, etag: response.headers.get('ETag'), entries: decoded });
    } catch {
      // Unreachable for now: keep what it last reported; the next poll retries.
    }
  }

  async function pollAll(): Promise<void> {
    if (!started) { started = true; await options.fleetReady(); }
    const hosts = options.hosts().filter(host => (host.self || host.hostId) && options.supports(host));
    const live = new Set(hosts.map(identityOf));
    for (const identity of [...byHost.keys()]) if (!live.has(identity)) byHost.delete(identity);
    await Promise.all(hosts.map(pollHost));
    for (const identity of [...byHost.keys()]) if (!live.has(identity)) byHost.delete(identity);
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
    if (count === badgeCount) return;
    badgeCount = count;
    const nav = window.navigator as Navigator & { setAppBadge?: (count?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    if (count && nav.setAppBadge) nav.setAppBadge(count).catch(() => {});
    else if (!count && nav.clearAppBadge) nav.clearAppBadge().catch(() => {});
  }

  function renderList(): void {
    const body = document.getElementById('reviewInboxBody');
    const total = document.getElementById('reviewInboxCount');
    if (total) total.textContent = entries.length ? String(entries.length) : '';
    if (!body) return;
    const silent = options.hosts().filter(host => !options.supports(host));
    const rows = entries.map((entry, index) => {
      const who = entry.sessionName || options.sessionName(entry.hostId, entry.sessionId) || 'Session';
      const where = options.multiHost() ? ` · ${escapeHtml(options.hostLabel(entry.hostId))}` : '';
      const counts = `${countLabel(entry.cards, 'card')} · ${countLabel(entry.questions, 'question')}`;
      return `<button type="button" class="review-inbox-row${entry.blocked ? ' blocked' : ''}" data-review-inbox-index="${index}"${entry.openable ? '' : ' disabled'}>`
        + `<span class="review-inbox-row-title">${entry.blocked ? '<span class="review-inbox-chip">Blocked</span>' : ''}${escapeHtml(entry.title)}</span>`
        + `<span class="review-inbox-row-meta">${escapeHtml(who)}${where} · ${escapeHtml(formatRelativeTime(entry.createdAt))} · ${counts}</span>`
        + (entry.openable ? '' : '<span class="review-inbox-row-meta">Reload pi-dish to open</span>')
        + '</button>';
    }).join('');
    const footer = silent.length
      ? `<p class="review-inbox-note">Not reporting (older pi-dish): ${silent.map(host => escapeHtml(options.hostLabel(host.hostId || null))).join(', ')}</p>` : '';
    body.innerHTML = (rows || '<p class="review-inbox-empty">Nothing waiting.</p>') + footer;
  }

  function pushEntry(): void {
    try {
      historyToken = `${bootId}:${++historySeq}`;
      const prev = record(window.history.state) ? window.history.state : {};
      window.history.pushState({ ...prev, [HISTORY_KEY]: historyToken }, '', window.location.href);
    } catch { historyToken = null; }
  }

  function open(): void {
    if (isOpen()) return;
    options.closeOtherViews();
    options.root.classList.add('reviews-open');
    renderList();
    // Reopened before the previous close's history.back() landed: push once it has, or Back would pop the new entry.
    if (pendingBack) deferredPush = true; else pushEntry();
    void refresh();
  }

  /** Programmatic closes pop the takeover's own history entry, so Back never needs a second press. */
  function close(fromPopState = false): void {
    if (!isOpen()) return;
    options.root.classList.remove('reviews-open');
    const token = historyToken;
    historyToken = null;
    const state: unknown = window.history.state;
    if (!fromPopState && token && record(state) && state[HISTORY_KEY] === token) {
      pendingBack = true;
      try { window.history.back(); } catch { pendingBack = false; }
    }
  }

  function onBodyClick(event: Event): void {
    const row = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[data-review-inbox-index]') : null;
    const entry = row && !row.disabled ? entries[Number(row.dataset.reviewInboxIndex)] : undefined;
    if (!entry) return;
    close();
    options.open(entry);
  }

  function mount(): void {
    // A reload while open leaves this boot's predecessor's entry behind: it is no longer a takeover.
    const state: unknown = window.history.state;
    if (record(state) && HISTORY_KEY in state) {
      const next: Record<string, unknown> = { ...state };
      delete next[HISTORY_KEY];
      try { window.history.replaceState(Object.keys(next).length ? next : null, '', window.location.href); } catch {}
    }
    window.addEventListener('popstate', () => {
      if (pendingBack) {
        pendingBack = false;
        if (deferredPush) { deferredPush = false; if (isOpen()) pushEntry(); }
        return;
      }
      const current: unknown = window.history.state;
      if (isOpen() && !(record(current) && current[HISTORY_KEY] === historyToken)) close(true);
    });
    document.getElementById('reviewInboxBody')?.addEventListener('click', onBodyClick);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void refresh(); else clearTimeout(timer); });
    renderBadges();
    void refresh();
  }

  return {
    mount, open, close, isOpen, refresh,
    /** Drops every ETag (a PIN unlock or lock changes what the hosts may show) and polls again. */
    reset(): void { for (const inbox of byHost.values()) inbox.etag = null; void refresh(); },
    sidebar(): SidebarReview[] {
      return entries.map(({ hostId, sessionId, reviewId, title, blocked, openable }) => ({ hostId, sessionId, reviewId, title, blocked, openable }));
    },
  };
}
