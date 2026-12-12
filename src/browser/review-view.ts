import { viewHistory } from './view-history';
import type { createReviewDecks, ReviewOwner, ReviewSessionRef } from './review-deck';
import { reviewDelivery, reviewDeliveryLabel, type ClientReview } from './review-deck-data';
import type { InboxEntry } from './review-inbox';

type ReviewDecks = ReturnType<typeof createReviewDecks>;
/** A review to show; `private` is false only once the inbox lists this exact review as public, the one case the URL may name it. */
export interface ReviewViewTarget extends ReviewOwner { readonly private: boolean }

const ROUTE_PARAM = 'review';
const REVIEW_ID_RE = /^rv_[0-9a-f]{16}$/;

/** The address of a shown review: `?review=<hostId>~<rv_id>` when known public, else the bare path (nothing identifying). */
export function reviewRouteUrl(pathname: string, target: ReviewViewTarget | null): string {
  if (!target || target.private) return pathname;
  const value = target.host ? `${target.host}~${target.reviewId}` : target.reviewId;
  return `${pathname}?${ROUTE_PARAM}=${encodeURIComponent(value)}`;
}

/**
 * A cold-open URL's review (reload, a link, Back from a reference page). A URL proves nothing about
 * privacy: the review starts redacted until the inbox lists it public. `?review=<rv_id>` names the serving host.
 */
export function parseReviewRoute(search: string): ReviewOwner | null {
  const value = new URLSearchParams(search).get(ROUTE_PARAM);
  if (!value) return null;
  const at = value.lastIndexOf('~');
  const reviewId = value.slice(at + 1);
  return REVIEW_ID_RE.test(reviewId) ? { host: at > 0 ? value.slice(0, at) : null, sessionId: null, reviewId } : null;
}

const fromEntry = (entry: InboxEntry): ReviewViewTarget =>
  ({ host: entry.hostId, sessionId: entry.sessionId, reviewId: entry.reviewId, private: entry.private });
const sameReview = (entry: InboxEntry, target: ReviewOwner) => entry.reviewId === target.reviewId && entry.hostId === target.host;

/**
 * The full-screen review view (`.main.review-view-open`): one review on one page, rendered by
 * its own explicit-owner deck instance (sharing the draft store), walked as a queue in the inbox's
 * order. It holds one history entry above whatever it opened over (the inbox, the chat); moving
 * through the queue rewrites that entry's URL, so Back always closes the view.
 */
export function createReviewView(options: {
  document: Document; window: Window; main: HTMLElement;
  /** The view's deck instance: explicit owner, page layout, rendering into `root`. */
  decks: (root: HTMLElement, answered: (review: ClientReview, elsewhere: boolean) => void) => ReviewDecks;
  queue: () => readonly InboxEntry[]; refreshQueue: () => Promise<void>; fleetReady: () => Promise<void>;
  /** The serving host's id: a review named without a host is that host's, under the id every other surface uses. */
  selfHostId: () => string | null;
  requester: (host: string | null, sessionId: string) => string | null;
  /** Whether this tab holds the host's private-session unlock. */
  unlocked: (host: string | null) => boolean;
  /** Ask for the PIN of the host the shown review belongs to. */
  unlock: (host: string | null) => void;
  openSession: (host: string | null, sessionId: string, reviewId: string) => void;
  /** No takeover stylesheet (a script newer than its CSS): show the review some other way, never nothing. */
  fallback: (target: ReviewOwner) => void;
  closeOtherViews: () => void;
  /** The view closed: other deck instances render again from the shared drafts. */
  closed: () => void;
  followDelivery: ReviewDecks['followDelivery'];
}) {
  const { document, window: win } = options;
  const layer = viewHistory(win).layer('piDishReviewView');
  const view = document.createElement('div');
  view.className = 'review-view';
  // Hidden by attribute too: a stylesheet older than this script never shows it closed.
  view.hidden = true;
  view.setAttribute('role', 'region');
  view.setAttribute('aria-label', 'Review');
  view.innerHTML = `<div class="search-view-header review-view-header">
      <button type="button" class="btn-icon" data-review-view="close" title="Close (Esc)" aria-label="Close review">✕</button>
      <button type="button" class="btn-icon" data-review-view="prev" aria-label="Previous review">‹</button>
      <span class="review-view-position" aria-live="polite"></span>
      <button type="button" class="btn-icon" data-review-view="next" aria-label="Next review">›</button>
      <button type="button" class="review-view-requester" data-review-view="requester" hidden></button>
    </div>
    <div class="review-view-note" hidden><p></p><button type="button" class="btn btn-sm" data-review-view="unlock" hidden>Unlock private sessions</button></div>
    <div class="search-view-body review-view-body"></div>`;
  // A row in the pane, not a floating toast over the next screen's controls.
  const receipt = document.createElement('div');
  receipt.className = 'review-status';
  receipt.setAttribute('role', 'status');
  receipt.hidden = true;
  options.main.append(view, receipt);
  const part = <T extends HTMLElement>(selector: string) => view.querySelector<T>(selector)!;
  const body = part<HTMLElement>('.review-view-body'), note = part<HTMLElement>('.review-view-note');
  const position = part<HTMLElement>('.review-view-position'), requester = part<HTMLButtonElement>('[data-review-view="requester"]');
  const prev = part<HTMLButtonElement>('[data-review-view="prev"]'), next = part<HTMLButtonElement>('[data-review-view="next"]');
  const unlockButton = part<HTMLButtonElement>('[data-review-view="unlock"]');
  const decks = options.decks(body, answered);
  let target: ReviewViewTarget | null = null;
  // Bumped by every navigation: a load that finishes later belongs to a review no longer shown.
  let loads = 0;
  // The shown review answered under this tab's current credentials: only then may the header name its requester.
  let authorized = false;
  // Where the shown review last sat in the queue, so Next from an answered (unlisted) one moves on from there.
  let anchor = 0;

  const isOpen = () => options.main.classList.contains('review-view-open');
  const url = () => reviewRouteUrl(win.location.pathname, target);
  // Entries needing a feature this build lacks cannot be shown: the queue skips them.
  const queue = () => options.queue().filter(entry => entry.openable);
  const sessionOf = (shown: ReviewViewTarget) => shown.sessionId ?? decks.get(shown.reviewId)?.sessionId ?? null;
  const canonical = (shown: ReviewViewTarget): ReviewViewTarget => shown.host === null && options.selfHostId() ? { ...shown, host: options.selfHostId() } : shown;

  function neighbour(delta: 1 | -1): InboxEntry | undefined {
    const list = queue();
    const at = target ? list.findIndex(entry => sameReview(entry, target!)) : -1;
    if (at >= 0) return list[at + delta];
    return delta > 0 ? list[Math.min(anchor, list.length - 1)] : list[anchor - 1];
  }

  function renderHeader(): void {
    const list = queue();
    const at = target ? list.findIndex(entry => sameReview(entry, target!)) : -1;
    const listed = list[at];
    if (at >= 0) anchor = at;
    // Privacy follows the exact listing both ways; anything unlisted keeps what it had (redacted unless confirmed).
    if (target && listed && target.private !== listed.private) {
      target = { ...target, private: listed.private };
      layer.replace(url());
    }
    position.textContent = at >= 0 ? `${at + 1} of ${list.length}` : list.length ? `${list.length} waiting` : '';
    prev.disabled = !neighbour(-1);
    next.disabled = !neighbour(1);
    const sessionId = target && (authorized || listed) ? sessionOf(target) : null;
    requester.hidden = !sessionId;
    requester.textContent = sessionId ? listed?.sessionName || options.requester(target!.host, sessionId) || 'Open session' : '';
  }

  function setNote(text: string, offerUnlock = false): void {
    note.hidden = !text;
    note.querySelector('p')!.textContent = text;
    unlockButton.hidden = !offerUnlock;
  }

  /** Shows `next` in place, redacted until listed public: the deck instance takes it as its new owner, whichever session is selected. */
  function show(next: ReviewOwner): void {
    decks.flushDrafts();
    let shown = canonical({ ...next, private: true });
    target = shown;
    authorized = false;
    const generation = ++loads;
    decks.clear();
    body.textContent = '';
    setNote('');
    renderHeader();
    layer.replace(url());
    void (async () => {
      // A cold open names a peer, or no host, before the fleet is known.
      await options.fleetReady();
      if (generation !== loads) return;
      shown = target = canonical(target!);
      renderHeader();
      const loaded = await decks.load(shown);
      if (generation !== loads) return;
      authorized = loaded;
      const locked = !options.unlocked(shown.host);
      if (!loaded) setNote(locked ? 'This review is not available. If it belongs to a private session, unlock private sessions first.' : 'This review is not available.', locked);
      renderHeader();
    })();
  }

  function open(shown: ReviewOwner): void {
    clearReceipt();
    if (!isOpen()) {
      options.main.classList.add('review-view-open');
      view.hidden = false;
      // A stylesheet older than this script has no takeover: the app shows the review another way.
      if (win.getComputedStyle(view).display !== 'flex') {
        options.main.classList.remove('review-view-open');
        view.hidden = true;
        options.fallback(shown);
        return;
      }
      options.main.classList.remove('review-view-open');
      options.closeOtherViews();
      options.main.classList.add('review-view-open');
    }
    show(shown);
    // One entry above whatever the view opened over; held already when moving to another review.
    layer.push(isOpen, url);
  }

  /** Programmatic closes pop the view's own entry (after its lightbox's), so one Back never lands twice. */
  function close(fromPopState = false, keepReceipt = false): void {
    if (!keepReceipt) clearReceipt();
    if (!isOpen()) return;
    decks.flushDrafts();
    options.main.classList.remove('review-view-open');
    view.hidden = true;
    loads += 1;
    target = null;
    authorized = false;
    decks.clear();
    body.textContent = '';
    if (fromPopState) layer.release(); else layer.pop();
    options.closed();
  }

  function step(delta: 1 | -1): void {
    const entry = neighbour(delta);
    if (entry) { clearReceipt(); show(fromEntry(entry)); }
  }

  let receiptOwner: AbortController | null = null;
  function clearReceipt(): void {
    receiptOwner?.abort();
    receiptOwner = null;
    receipt.hidden = true;
    receipt.textContent = '';
  }

  function showReceipt(host: string | null, review: ClientReview, elsewhere: boolean): void {
    clearReceipt();
    receiptOwner = new AbortController();
    const { signal } = receiptOwner;
    const action = elsewhere ? 'Already closed elsewhere' : review.status === 'submitted' ? 'Submitted'
      : review.status === 'rejected' ? 'Rejected' : 'Dismissed';
    function render(current: ClientReview): boolean {
      const state = !elsewhere && reviewDelivery(current)?.state;
      receipt.hidden = false;
      receipt.textContent = state ? `${action} · ${reviewDeliveryLabel(state)}` : action;
      receipt.classList.toggle('warn', state === 'failed' || state === 'uncertain');
      return state === 'pending' || state === 'delivering';
    }

    const pending = render(review);
    let expiry = win.setTimeout(clearReceipt, pending ? 30_000 : 6000);
    signal.addEventListener('abort', () => win.clearTimeout(expiry), { once: true });
    if (pending) options.followDelivery(host, review, signal, next => {
      render(next);
      win.clearTimeout(expiry);
      expiry = win.setTimeout(clearReceipt, 6000);
    });
  }

  /** Submitted, rejected or dismissed here: say so, then move on or close if nothing is waiting. */
  function answered(review: ClientReview, elsewhere: boolean): void {
    const done = target;
    if (!done || review.id !== done.reviewId) return;
    const before = queue();
    const at = before.findIndex(entry => sameReview(entry, done));
    showReceipt(done.host, review, elsewhere);
    const generation = loads;
    void options.refreshQueue().then(() => {
      // The user moved on or closed while the refresh was in flight: theirs wins.
      if (generation !== loads || !isOpen()) return;
      const list = queue();
      // The first review after the answered one that is still waiting, else the first waiting at all.
      const following = before.slice(at + 1).map(fromEntry).map(entry => list.find(item => sameReview(item, entry))).find(Boolean)
        ?? list.find(item => !sameReview(item, done));
      if (following) show(fromEntry(following));
      else close(false, true);
    });
  }

  view.addEventListener('click', event => {
    const action = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-review-view]')?.dataset.reviewView : undefined;
    if (action === 'close') close();
    else if (action === 'prev') step(-1);
    else if (action === 'next') step(1);
    else if (action === 'unlock') options.unlock(target?.host ?? null);
    else if (action === 'requester' && target) {
      const shown = target, sessionId = sessionOf(shown);
      if (!sessionId) return;
      close();
      options.openSession(shown.host, sessionId, shown.reviewId);
    }
  });
  // A programmatic Back landing is not the user's; a user Back off the view's entry closes it.
  viewHistory(win).onUserPopState(() => { if (isOpen() && !layer.current()) close(true); });
  decks.mount();

  return {
    open, close, isOpen, clearReceipt,
    closeLightbox: () => decks.closeLightbox(),
    applyUpdate: (payload: unknown, session: ReviewSessionRef) => decks.applyUpdate(payload, session),
    /** Saves fields edited without an input event (pagehide, leaving for a companion page). */
    flushDrafts: () => decks.flushDrafts(),
    /** Another surface's send settled: its review is editable (or answered) here again. */
    sync: () => { if (isOpen()) decks.sync(); },
    /** The inbox list changed: renumber, follow the review's listed privacy, restore its draft, refetch one answered elsewhere. */
    queueChanged(): void {
      if (!isOpen()) return;
      const listed = target ? queue().some(entry => sameReview(entry, target!)) : true;
      if (target && !listed) void decks.load(target);
      renderHeader();
      // An inbox verdict may now make the review's session known public: a saved draft hydrates.
      decks.sync();
    },
    /** This tab's unlock changed: a review refused while locked may show now. */
    reload(): void { if (isOpen() && target) show(target); },
  };
}
