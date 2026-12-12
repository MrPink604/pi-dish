import { escapeHtml } from '../core/helper-format';
import { countLabel } from './helper-format';
import { record } from '../core/helper-values';
import { classifyOriginError, type OriginFailure } from './origin-reachability';
import { ApiHttpError, errorMessage, readJson, responseError, sameEndpoint, type ApiRequest, type HostEndpoint } from './api-client';
import { viewHistory } from './view-history';
import type { DraftOwner, ReviewDraftStore, SessionPrivacy } from './review-drafts';
import type { SelectionOwner, SessionState } from './session-state';
import {
  buildSubmitAnswers, decodeClientReview, decodeReviewList, firstMissingRequired, MAX_REVIEW_DOC_BYTES, readTextCapped, sectionAnswered, withReviewModes,
  MAX_REJECT_REASON, REVIEW_CLIENT_HEADER, REVIEW_CLIENT_VALUE, reviewDelivery, reviewDeliveryLabel, reviewReceiptSummary,
  type ClientReview, type DraftAnswer, type ReviewCard, type ReviewMedia, type ReviewQuestion, type ReviewDraft, type ReviewStatus, reviewFeaturesKnown,
} from './review-deck-data';

export interface ReviewSessionRef { readonly id: string; readonly host: string | null }
/**
 * A deck to scroll to: `generation` binds it to one selection (the one an inbox or notification tap
 * just started), so an older transcript of the same session never consumes it. A cold start, which
 * selects later, names only the session.
 */
export interface ReviewRevealTarget { readonly host: string | null; readonly sessionId: string; readonly reviewId: string; readonly generation?: number }
/**
 * The captured owner an `explicit` instance shows, whichever session is selected: one review on one host.
 * `sessionId` is null when only the review id is known (a cold-open URL); the review's own session then applies.
 */
export interface ReviewOwner { readonly host: string | null; readonly sessionId: string | null; readonly reviewId: string }

interface ActiveOwner {
  readonly selection: SelectionOwner;
  readonly endpoint: Readonly<HostEndpoint>;
}

interface LightboxShot {
  readonly src: string | null;
  readonly load?: () => Promise<string | null>;
  readonly label: string;
  readonly alt: string;
}

interface LightboxState {
  readonly reviewId: string;
  readonly overlay: HTMLElement;
  readonly events: AbortController;
}

const DISMISS_ARM_MS = 4000;
let deckInstances = 0;
/** A submit, reject or dismiss in flight; shared by every deck instance under `${host}~${reviewId}`. */
export type ReviewPending = Map<string, { readonly action: 'submit' | 'reject' | 'dismiss' }>;
const STATUS_RANK: Record<ReviewStatus, number> = {
  open: 0,
  cancelled: 1,
  dismissed: 2,
  rejected: 2,
  submitted: 2,
};
const DELIVERY_RANK: Record<string, number> = {
  pending: 0,
  delivering: 1,
  uncertain: 2,
  failed: 2,
  delivered: 3,
};

function isForwardReviewUpdate(existing: ClientReview | undefined, incoming: ClientReview): boolean {
  if (!existing) return true;
  if (STATUS_RANK[incoming.status] < STATUS_RANK[existing.status]) return false;
  if (STATUS_RANK[incoming.status] > STATUS_RANK[existing.status]) return true;
  if (existing.updatedAt !== null && incoming.updatedAt !== null && incoming.updatedAt < existing.updatedAt) {
    return false;
  }
  if (existing.status === incoming.status) {
    const curDelivery = reviewDelivery(existing);
    const nextDelivery = reviewDelivery(incoming);
    if (curDelivery || nextDelivery) {
      const curRank = DELIVERY_RANK[curDelivery?.state ?? ''] ?? -1;
      const nextRank = DELIVERY_RANK[nextDelivery?.state ?? ''] ?? -1;
      if (nextRank < curRank) return false;
      if (nextRank > curRank) return true;
      const curAt = curDelivery?.at ?? existing.submission?.submittedAt ?? existing.resolution?.resolvedAt ?? 0;
      const nextAt = nextDelivery?.at ?? incoming.submission?.submittedAt ?? incoming.resolution?.resolvedAt ?? 0;
      if (nextAt < curAt) return false;
    }
  }
  return true;
}

function sameOwner(left: ActiveOwner | null, right: ActiveOwner): boolean {
  return !!left
    && left.selection.id === right.selection.id
    && left.selection.host === right.selection.host
    && left.selection.generation === right.selection.generation
    && sameEndpoint(left.endpoint, right.endpoint);
}

/**
 * Staged review decks: the selected session's, inline in the transcript (`#messages` by
 * default), or one explicit owner's review on a page (the review view). One card at a time
 * inline, preselected recommended defaults, lazy shots with lightbox navigation, Focus-mode
 * visibility, and automatic collapse to a 1-line receipt on submission. Drafts live in the
 * shared `drafts` store; the lightbox's history entry in `view-history.ts`.
 */
export function createReviewDecks(options: {
  document: Document;
  sessionState: SessionState;
  /** One store for every instance, so two decks on one review edit one draft object. */
  drafts: ReviewDraftStore;
  /** Where the decks render; the transcript by default. */
  root?: () => HTMLElement | null;
  /** `page`: every card on one scrolling page with a sticky Submit bar (the review view). */
  layout?: 'inline' | 'page';
  /** Shows the `ReviewOwner` passed to `load`, never the selected session; `applyUpdate` accepts only that review. */
  explicit?: boolean;
  /** Inline only: the deck's "Open ⤤" opens the review view on it (which decides what its URL may name). */
  openView?: (target: ReviewOwner) => void;
  /** A submit, reject or dismiss from this instance closed the review; `elsewhere` when another surface already had. */
  answered?: (review: ClientReview, elsewhere: boolean) => void;
  /** Shared by every instance: while one surface sends a review, every other shows it read-only. */
  pending?: ReviewPending;
  /** The one privacy verdict (`reviewSessionPrivacy`): drafts persist and shots load by URL only for `public`. */
  privacy: (hostId: string | null, sessionId: string) => SessionPrivacy;
  request: ApiRequest;
  host: (id: string | null) => HostEndpoint | null;
  /** Whether the host is known to lack `reviewsV1` (returns false only when definitely absent). */
  supports?: (host: HostEndpoint) => boolean;
  /** Whether the host advertises `reviewsDismissV1` (fail-closed: false hides Reject/Dismiss). */
  supportsDismiss?: (host: HostEndpoint) => boolean;
  /** Builds a browser-loadable URL for session-scoped media (includes peer `/hosts/<name>`; never a credential). */
  mediaUrl: (hostId: string | null, apiPath: string) => string;
  /** Whether this tab holds the host's private unlock: a not-known-public session's shots then load as blobs over the header. */
  privateUnlocked?: (endpoint: HostEndpoint) => boolean;
  /** Builds a browser-loadable URL for `/page/<token>...` paths or `https://` URLs. */
  pageUrl: (hostId: string | null, rawUrl: string) => string;
  markdown: (text: string) => string;
  originFailure?: (failure: OriginFailure | null) => void;
  pinned?: (container: HTMLElement) => boolean;
  scroll?: (container: HTMLElement) => void;
  /** A submit, reject or dismiss on this host's review finished (accepted, refused or failed). */
  settled?: (hostId: string | null) => void;
  /** The serving host's id, so a reveal target naming it matches a selection that names no host. */
  selfHostId?: () => string | null;
  /** Stops following the transcript tail, so a revealed deck keeps the viewport. */
  unpin?: () => void;
}) {
  const { document, sessionState } = options;
  const root = options.root ?? (() => document.getElementById('messages'));
  const layout = options.layout ?? 'inline';
  const explicit = options.explicit === true;
  // Explicit owners are this instance's own selections: each load of a new review is a new generation.
  let explicitGeneration = 0;
  let focusId: string | null = null;
  const win = document.defaultView;
  const history = win ? viewHistory(win) : null;
  const lightboxEntry = history?.layer('piDishReviewLightbox') ?? null;
  let disposed = false;
  let sessionAbort: AbortController | null = null;
  let activeOwner: ActiveOwner | null = null;
  const reviewsById = new Map<string, ClientReview>();
  const renderedKeys = new Map<string, string>();
  const mediaBlobs = new Map<string, { url: string; reviewId: string }>();
  const mediaLoads = new Map<string, Promise<string | null>>();
  const expandedReceipts = new Set<string>();
  // Document exhibits, keyed `${reviewId}:${card}:${media}`: rendered bodies, loads in flight, and the rows left open.
  const docBodies = new Map<string, string>();
  const docLoads = new Set<string>();
  const openDocs = new Set<string>();
  const submitting: ReviewPending = options.pending ?? new Map();
  const busyKey = (hostId: string | null, reviewId: string) => `${hostId ?? ''}~${reviewId}`;
  const busyAction = (reviewId: string, hostId = activeOwner?.selection.host ?? null) => submitting.get(busyKey(hostId, reviewId))?.action ?? null;
  // Field ids are this instance's own: a label never targets a hidden deck's field.
  const idScope = `review${++deckInstances}`;
  const rejectOpen = new Set<string>();
  let dismissArmedId: string | null = null;
  let dismissArmTimer: ReturnType<typeof setTimeout> | null = null;
  const errors = new Map<string, string>();
  let jumpBarEl: HTMLButtonElement | null = null;
  let scrollFrame: number | null = null;
  let lightbox: LightboxState | null = null;
  // A deck to scroll to once the named selection's decks render (inbox and notification taps); expires unanswered.
  let pendingReveal: (ReviewRevealTarget & { until: number }) | null = null;
  const domEvents = new AbortController();

  function canDismissForOwner(owner: ActiveOwner | null): boolean {
    return !!owner && !!options.supportsDismiss?.(owner.endpoint);
  }

  function syncDismissButton(reviewId: string, armed: boolean): void {
    const container = root();
    const deck = container ? deckElement(container, reviewId) : null;
    const btn = deck?.querySelector<HTMLButtonElement>('[data-review-action="dismiss"]');
    if (btn) {
      btn.classList.toggle('armed', armed);
      btn.setAttribute('aria-pressed', armed ? 'true' : 'false');
      if (busyAction(reviewId) !== 'dismiss') {
        btn.textContent = armed ? 'Dismiss? Tap again' : 'Dismiss';
      }
    }
    const review = reviewsById.get(reviewId);
    if (review && activeOwner) {
      renderedKeys.set(reviewId, deckRenderKey(activeOwner.selection.host, review));
    }
  }

  function disarmDismiss(updateDom = true): void {
    const prevId = dismissArmedId;
    if (dismissArmTimer !== null) {
      clearTimeout(dismissArmTimer);
      dismissArmTimer = null;
    }
    dismissArmedId = null;
    if (updateDom && prevId) syncDismissButton(prevId, false);
  }

  function clearTransientDeckState(reviewId: string): void {
    rejectOpen.delete(reviewId);
    if (dismissArmedId === reviewId) disarmDismiss(false);
  }

  /** Persisted, and shot URLs plain, only when the shared verdict says public. */
  function isPublicSession(hostId: string | null, sessionId: string): boolean {
    return options.privacy(hostId, sessionId) === 'public';
  }

  function draftOwner(hostId: string | null, sessionId: string): DraftOwner {
    return { hostId, sessionId, isPublic: () => isPublicSession(hostId, sessionId) };
  }

  /** The value each review field held when the draft last took it (snapshotted after render, or typed); later DOM changes are the user's. */
  const syncedFields = new WeakMap<Element, string>();
  const draftIds = new WeakMap<ReviewDraft, number>();
  let draftSerial = 0;

  /** Copies one field into the draft; false when it names no answer. */
  function writeField(draft: ReviewDraft, input: HTMLInputElement | HTMLTextAreaElement): boolean {
    const kind = input.dataset.reviewInput;
    const entry = draft.answers[input.dataset.questionId || ''];
    if (kind === 'reject-reason') draft.rejectReason = input.value;
    else if (!entry) return false;
    else if (kind === 'text') entry.value = input.value;
    else if (kind === 'note') entry.note = input.value;
    else if (kind === 'other') entry.other = input.value;
    else return false;
    syncedFields.set(input, input.value);
    return true;
  }

  function loadDraft(hostId: string | null, review: ClientReview): ReviewDraft {
    return options.drafts.load(draftOwner(hostId, review.sessionId), review);
  }

  function saveDraft(hostId: string | null, review: ClientReview, draft: ReviewDraft): void {
    options.drafts.save(draftOwner(hostId, review.sessionId), review, draft);
  }

  function clearDraft(hostId: string | null, reviewId: string, sessionId: string): void {
    options.drafts.clear(draftOwner(hostId, sessionId), reviewId);
  }

  /** A selected-session owner lives while its selection does; an explicit one while it is this instance's latest load. */
  function owns(owner: ActiveOwner): boolean {
    if (disposed || !(explicit ? activeOwner?.selection === owner.selection : sessionState.ownsSelection(owner.selection))) return false;
    return sameEndpoint(options.host(owner.selection.host), owner.endpoint);
  }

  /** Credentials never ride in a URL: a token host's shots, and a not-known-public session's while unlocked, load as blobs. */
  function needsAuthMedia(owner: ActiveOwner | null, sessionId: string): boolean {
    if (!owner) return false;
    if (owner.endpoint.token) return true;
    return !!options.privateUnlocked?.(owner.endpoint) && !isPublicSession(owner.selection.host, sessionId);
  }

  function mediaCacheKey(reviewId: string, asset: number): string {
    return `${reviewId}:${asset}`;
  }

  function revokeReviewMedia(reviewId: string): void {
    if (lightbox?.reviewId === reviewId) closeLightbox();
    for (const [key, entry] of [...mediaBlobs.entries()]) {
      if (entry.reviewId !== reviewId) continue;
      try { URL.revokeObjectURL(entry.url); } catch {}
      mediaBlobs.delete(key);
    }
    for (const key of [...mediaLoads.keys()]) {
      if (key.startsWith(`${reviewId}:`)) mediaLoads.delete(key);
    }
    for (const keys of [docBodies, openDocs]) {
      for (const key of [...keys.keys()]) if (key.startsWith(`${reviewId}:`)) keys.delete(key);
    }
  }

  function revokeAllMedia(): void {
    closeLightbox();
    for (const entry of mediaBlobs.values()) {
      try { URL.revokeObjectURL(entry.url); } catch {}
    }
    mediaBlobs.clear();
    mediaLoads.clear();
    docBodies.clear();
    openDocs.clear();
  }

  function ensureAuthMedia(owner: ActiveOwner, reviewId: string, sessionId: string, asset: number): Promise<string | null> {
    const key = mediaCacheKey(reviewId, asset);
    const cached = mediaBlobs.get(key);
    if (cached) return Promise.resolve(cached.url);
    const pending = mediaLoads.get(key);
    if (pending) return pending;
    const signal = sessionAbort?.signal;
    const promise: Promise<string | null> = (async () => {
      try {
        const apiPath = `/api/sessions/${encodeURIComponent(sessionId)}/reviews/${encodeURIComponent(reviewId)}/media/${asset}`;
        const response = await options.request(owner.endpoint, apiPath, signal ? { signal } : {});
        if (!response.ok) return null;
        const blob = await response.blob();
        if (disposed || !owns(owner) || !sameOwner(activeOwner, owner) || reviewsById.get(reviewId)?.status !== 'open') {
          return null;
        }
        const url = URL.createObjectURL(blob);
        const prev = mediaBlobs.get(key);
        if (prev) { try { URL.revokeObjectURL(prev.url); } catch {} }
        mediaBlobs.set(key, { url, reviewId });
        const container = root();
        if (container) {
          for (const img of container.querySelectorAll<HTMLImageElement>(`img[data-review-media-key="${CSS.escape(key)}"]`)) {
            if (img.src !== url) img.src = url;
          }
        }
        return url;
      } catch {
        return null;
      }
    })();
    mediaLoads.set(key, promise);
    void promise.finally(() => {
      if (mediaLoads.get(key) === promise) mediaLoads.delete(key);
    });
    return promise;
  }

  // Blob-loaded shots: in the review view only those near the viewport, as `loading="lazy"` would.
  let mediaObserver: IntersectionObserver | null = null;
  const visibleLoads = new WeakMap<Element, () => void>();

  function loadWhenVisible(img: HTMLImageElement, load: () => void): void {
    if (typeof IntersectionObserver === 'undefined') { load(); return; }
    mediaObserver ??= new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        mediaObserver?.unobserve(entry.target);
        const pending = visibleLoads.get(entry.target);
        visibleLoads.delete(entry.target);
        pending?.();
      }
    }, { rootMargin: '400px 0px' });
    visibleLoads.set(img, load);
    mediaObserver.observe(img);
  }

  function hydrateAuthMedia(owner: ActiveOwner, review: ClientReview, cardIndex: number, deck: HTMLElement): void {
    // An inline full review is a stub: its exhibits load only in the review view.
    if (!needsAuthMedia(owner, review.sessionId) || review.status !== 'open' || (layout !== 'page' && review.mode === 'full')) return;
    if (layout === 'page') {
      // A page shows every card at once: each shot reads when it nears the viewport.
      for (const img of Array.from(deck.querySelectorAll<HTMLImageElement>('img[data-review-media-key]'))) {
        const key = img.dataset.reviewMediaKey ?? '';
        const asset = Number(key.slice(review.id.length + 1));
        if (!key.startsWith(`${review.id}:`) || !Number.isSafeInteger(asset) || mediaBlobs.has(key)) continue;
        loadWhenVisible(img, () => { void ensureAuthMedia(owner, review.id, review.sessionId, asset); });
      }
      return;
    }
    for (const item of review.cards[cardIndex]?.media ?? []) {
      if (item.asset !== null && item.kind === 'image') void ensureAuthMedia(owner, review.id, review.sessionId, item.asset);
    }
  }

  const docKey = (reviewId: string, cardIndex: number, mediaIndex: number) => `${reviewId}:${cardIndex}:${mediaIndex}`;

  /** Rendered markdown whose links open beside the app: following one never navigates it away (with its unlock and drafts). */
  function docHtml(text: string, truncated: boolean): string {
    const template = document.createElement('template');
    template.innerHTML = options.markdown(text);
    for (const link of Array.from(template.content.querySelectorAll('a[href]'))) {
      link.setAttribute('target', '_blank');
      link.setAttribute('rel', 'noopener noreferrer');
    }
    const note = truncated ? `<p class="review-doc-note">Shown up to ${MAX_REVIEW_DOC_BYTES / 1024} KiB; the rest was not loaded.</p>` : '';
    return template.innerHTML + note;
  }

  /** Reads an opened document once, up to the size cap, from the owner's host; a failure is shown, not kept, so reopening retries. */
  async function loadDoc(owner: ActiveOwner, review: ClientReview, cardIndex: number, mediaIndex: number): Promise<void> {
    const key = docKey(review.id, cardIndex, mediaIndex);
    const item = review.cards[cardIndex]?.media[mediaIndex];
    if (!item || item.kind !== 'doc' || docBodies.has(key) || docLoads.has(key)) return;
    docLoads.add(key);
    const signal = sessionAbort?.signal;
    let html: string, keep = false;
    try {
      const response = item.asset !== null
        ? await options.request(owner.endpoint, `/api/sessions/${encodeURIComponent(review.sessionId)}/reviews/${encodeURIComponent(review.id)}/media/${item.asset}`, signal ? { signal } : {})
        : await fetch(options.pageUrl(owner.selection.host, item.url ?? ''), signal ? { signal } : {});
      if (response.ok) {
        const { text, truncated } = await readTextCapped(response);
        html = docHtml(text, truncated);
        keep = true;
      } else {
        html = `<p class="review-doc-note">Could not load this document (HTTP ${response.status}).</p>`;
      }
    } catch (error) {
      html = `<p class="review-doc-note">Could not load this document: ${escapeHtml(errorMessage(error))}</p>`;
    } finally {
      docLoads.delete(key);
    }
    if (disposed || !owns(owner) || !sameOwner(activeOwner, owner)) return;
    if (keep) docBodies.set(key, html);
    const body = root()?.querySelector(`[data-review-doc="${CSS.escape(key)}"] .review-doc-body`);
    if (body) body.innerHTML = html;
  }

  function handleDocToggle(event: Event): void {
    const details = event.target instanceof HTMLDetailsElement ? event.target : null;
    const key = details?.dataset.reviewDoc;
    if (!details || !key || disposed || !activeOwner || !owns(activeOwner)) return;
    if (!details.open) { openDocs.delete(key); return; }
    openDocs.add(key);
    const review = reviewsById.get(details.closest<HTMLElement>('.review-deck')?.dataset.reviewId || '');
    if (review) void loadDoc(activeOwner, review, Number(details.dataset.cardIndex), Number(details.dataset.mediaIndex));
  }

  function renderExhibitRowHtml(review: ClientReview, item: ReviewMedia, cardIndex: number, mediaIndex: number): string {
    const label = escapeHtml(item.label || (item.kind === 'doc' ? 'Document' : 'File'));
    if (item.kind === 'doc') {
      const key = docKey(review.id, cardIndex, mediaIndex);
      return `<details class="review-doc" data-review-doc="${escapeHtml(key)}" data-card-index="${cardIndex}" data-media-index="${mediaIndex}"${openDocs.has(key) ? ' open' : ''}>
        <summary class="review-doc-summary">${label} <span class="review-exhibit-kind">document</span></summary>
        <div class="review-doc-body markdown-body">${docBodies.get(key) ?? '<p class="review-doc-note">Loading…</p>'}</div>
      </details>`;
    }
    // A kind this build cannot show (a later server's): its name and kind only, never a link.
    return `<div class="review-file-row"><span class="review-file-label">${label}</span> <span class="review-exhibit-kind">${escapeHtml(item.kind)}</span></div>`;
  }

  /** A private (or unknown) session's reference page keeps `target=_blank`: leaving the app would drop its unlock and drafts. */
  function pageLinkHtml(hostId: string | null, review: ClientReview): string {
    if (!review.companionPage) return '';
    const hidden = isPublicSession(hostId, review.sessionId) ? '' : ' data-review-private="1"';
    return `<a class="review-page-link" href="${escapeHtml(options.pageUrl(hostId, review.companionPage))}" target="_blank" rel="noopener noreferrer"${hidden}>Page ↗</a>`;
  }

  /** A full review in the chat: never a stepper, only what it is and the way into the review view. */
  function renderFullStubHtml(hostId: string | null, review: ClientReview): string {
    const exhibits = review.cards.reduce((sum, card) => sum + card.media.length, 0);
    const questions = review.cards.reduce((sum, card) => sum + card.questions.length, 0);
    const counts = `${countLabel(review.cards.length, 'section')} · ${countLabel(exhibits, 'exhibit')} · ${countLabel(questions, 'question')}`;
    return `<div class="review-head">
      <div class="review-head-top">
        <span class="review-icon open" aria-hidden="true">◆</span>
        <span class="review-title">${escapeHtml(review.title)}</span>
        ${pageLinkHtml(hostId, review)}
      </div>
    </div>
    <div class="review-body review-full-stub">
      <span class="review-full-chip">Full review</span>
      ${review.summary ? `<p class="review-summary">${escapeHtml(review.summary)}</p>` : ''}
      <p class="review-full-counts">${counts}</p>
      ${options.openView ? '<button type="button" class="btn btn-primary review-open-full" data-review-action="open-view">Open review</button>'
        : '<p class="review-full-counts">Open it from the review inbox.</p>'}
    </div>`;
  }

  function shotUrl(hostId: string | null, review: ClientReview, media: ReviewMedia): string | null {
    if (media.asset !== null) {
      return options.mediaUrl(hostId, `/api/sessions/${encodeURIComponent(review.sessionId)}/reviews/${encodeURIComponent(review.id)}/media/${media.asset}`);
    }
    if (media.url) return options.pageUrl(hostId, media.url);
    return null;
  }

  function closeLightbox(opts: { fromPopState?: boolean; reopening?: boolean } = {}): boolean {
    if (!lightbox) return false;
    const current = lightbox;
    lightbox = null;
    current.events.abort();
    current.overlay.remove();
    // A reopen keeps the entry; a Back already left it; any other close pops it.
    if (opts.fromPopState || disposed) lightboxEntry?.release();
    else if (!opts.reopening) lightboxEntry?.pop();
    return true;
  }

  function openLightbox(reviewId: string, shots: readonly LightboxShot[], startIndex: number): void {
    if (disposed || !shots.length) return;
    if (lightbox) closeLightbox({ reopening: true });
    let index = Math.max(0, Math.min(startIndex, shots.length - 1));
    const events = new AbortController();
    const overlay = document.createElement('div');
    overlay.className = 'lightbox-overlay review-lightbox';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-label', 'Review image preview');

    const stage = document.createElement('div');
    stage.className = 'review-lightbox-stage';
    const image = document.createElement('img');
    image.className = 'review-lightbox-img';
    const bar = document.createElement('div');
    bar.className = 'review-lightbox-bar';
    const caption = document.createElement('span');
    caption.className = 'review-lightbox-caption';
    const nav = document.createElement('div');
    nav.className = 'review-lightbox-nav';
    const prev = document.createElement('button');
    prev.type = 'button';
    prev.className = 'btn btn-sm review-lightbox-btn';
    prev.setAttribute('aria-label', 'Previous image');
    prev.textContent = '‹';
    const counter = document.createElement('span');
    counter.className = 'review-lightbox-counter';
    const next = document.createElement('button');
    next.type = 'button';
    next.className = 'btn btn-sm review-lightbox-btn';
    next.setAttribute('aria-label', 'Next image');
    next.textContent = '›';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'btn btn-sm review-lightbox-btn review-lightbox-close';
    closeBtn.setAttribute('aria-label', 'Close image');
    closeBtn.textContent = '✕';

    const paint = () => {
      const targetIndex = index;
      const current = shots[targetIndex]!;
      image.alt = current.alt;
      caption.textContent = current.label || current.alt || '';
      counter.textContent = `${targetIndex + 1} / ${shots.length}`;
      prev.disabled = targetIndex <= 0;
      next.disabled = targetIndex >= shots.length - 1;
      if (current.src) {
        image.src = current.src;
      } else {
        image.removeAttribute('src');
        if (current.load) {
          void current.load().then(resolved => {
            if (resolved && overlay.isConnected && index === targetIndex) image.src = resolved;
          });
        }
      }
    };
    const step = (delta: number) => {
      const target = index + delta;
      if (target < 0 || target >= shots.length) return;
      index = target;
      paint();
    };

    if (shots.length > 1) nav.append(prev, counter, next);
    nav.append(closeBtn);
    bar.append(caption, nav);
    stage.append(image, bar);
    overlay.append(stage);
    paint();

    prev.addEventListener('click', e => { e.stopPropagation(); step(-1); }, { signal: events.signal });
    next.addEventListener('click', e => { e.stopPropagation(); step(1); }, { signal: events.signal });
    closeBtn.addEventListener('click', e => { e.stopPropagation(); closeLightbox(); }, { signal: events.signal });
    stage.addEventListener('click', e => { if (e.target === stage) closeLightbox(); }, { signal: events.signal });
    overlay.addEventListener('click', e => { if (e.target === overlay) closeLightbox(); }, { signal: events.signal });
    document.addEventListener('keydown', e => {
      if (!overlay.isConnected) { closeLightbox(); return; }
      if (e.key === 'Escape') { e.preventDefault(); closeLightbox(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
    }, { signal: events.signal });

    // Horizontal swipe on touch screens.
    let touchX: number | null = null;
    overlay.addEventListener('touchstart', e => { touchX = e.touches[0]?.clientX ?? null; }, { passive: true, signal: events.signal });
    overlay.addEventListener('touchend', e => {
      if (touchX === null) return;
      const dx = (e.changedTouches[0]?.clientX ?? touchX) - touchX;
      touchX = null;
      if (Math.abs(dx) >= 40) step(dx < 0 ? 1 : -1);
    }, { passive: true, signal: events.signal });

    const opened: LightboxState = { reviewId, overlay, events };
    lightbox = opened;
    // A reopen waits for an earlier close's async Back (this surface's or another's), or that Back would pop it.
    lightboxEntry?.push(() => !disposed && lightbox === opened);
    document.body.append(overlay);
  }

  function renderMediaHtml(hostId: string | null, review: ClientReview, card: ReviewCard, cardIndex: number): string {
    if (!card.media.length) return '';
    // Shot indexes count images only: the lightbox pages through the same list.
    const images = card.media.filter(item => item.kind === 'image');
    const single = images.length === 1;
    const authMedia = needsAuthMedia(activeOwner, review.sessionId);
    const shots = images.map((item, shotIndex) => {
      const label = item.label || '';
      const alt = item.alt || item.label || `Shot ${shotIndex + 1}`;
      if (item.asset !== null && authMedia) {
        const key = mediaCacheKey(review.id, item.asset);
        const cached = mediaBlobs.get(key)?.url ?? null;
        return `<figure class="review-shot">
          <button type="button" class="review-shot-btn" data-review-action="lightbox" data-card-index="${cardIndex}" data-shot-index="${shotIndex}" aria-label="${escapeHtml(`Zoom ${alt}`)}">
            <img class="review-shot-img" data-review-media-key="${escapeHtml(key)}"${cached ? ` src="${escapeHtml(cached)}"` : ''} alt="${escapeHtml(alt)}" loading="lazy" decoding="async">
          </button>
          ${label ? `<figcaption class="review-shot-label">${escapeHtml(label)}</figcaption>` : ''}
        </figure>`;
      }
      const src = shotUrl(hostId, review, item);
      if (!src) return '';
      return `<figure class="review-shot">
        <button type="button" class="review-shot-btn" data-review-action="lightbox" data-card-index="${cardIndex}" data-shot-index="${shotIndex}" aria-label="${escapeHtml(`Zoom ${alt}`)}">
          <img class="review-shot-img" src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" loading="lazy" decoding="async">
        </button>
        ${label ? `<figcaption class="review-shot-label">${escapeHtml(label)}</figcaption>` : ''}
      </figure>`;
    }).filter(Boolean).join('');
    // A full review's page shows up to 12 shots as a grid (the strip's classes stay, for a stylesheet without the grid).
    const grid = layout === 'page' && review.mode === 'full' ? ' review-media-grid' : '';
    const shotsHtml = shots ? `<div class="${single ? 'review-media review-media-single' : `review-media review-media-strip${grid}`}">${shots}</div>` : '';
    const rows = card.media.map((item, mediaIndex) => item.kind === 'image' ? '' : renderExhibitRowHtml(review, item, cardIndex, mediaIndex)).join('');
    return shotsHtml + rows;
  }

  function renderQuestionHtml(reviewId: string, question: ReviewQuestion, answer: DraftAnswer, disabled: boolean): string {
    const dis = disabled ? ' disabled' : '';
    const whyHtml = 'why' in question && question.why
      ? `<div class="review-question-why">${escapeHtml(question.why)}</div>` : '';

    if (question.type === 'choice' || question.type === 'multi') {
      const isMulti = question.type === 'multi';
      const selectedValues = isMulti ? (Array.isArray(answer.value) ? answer.value : []) : [];
      const defaultValues = isMulti ? (Array.isArray(question.default) ? question.default : []) : [];
      const optionsHtml = question.options.map(option => {
        const selected = isMulti ? selectedValues.includes(option.value) : answer.value === option.value;
        const isDefault = isMulti ? defaultValues.includes(option.value) : question.default === option.value;
        const marker = isMulti ? (selected ? '☑' : '☐') : (selected ? '●' : '○');
        return `<button type="button" class="ext-ui-dialog-option ext-ui-ask-option review-option${selected ? ' selected' : ''}"
          data-review-action="${isMulti ? 'toggle-multi' : 'pick-choice'}" data-question-id="${escapeHtml(question.id)}" data-value="${escapeHtml(option.value)}"
          aria-pressed="${selected ? 'true' : 'false'}"${dis}>
          <span class="ext-ui-ask-marker" aria-hidden="true">${marker}</span>
          <span class="ext-ui-ask-option-copy">
            <span class="ext-ui-ask-option-label">${escapeHtml(option.label)}${isDefault ? '<span class="ext-ui-ask-recommended">Recommended</span>' : ''}</span>
            ${option.description ? `<span class="ext-ui-ask-option-description">${escapeHtml(option.description)}</span>` : ''}
          </span>
        </button>`;
      }).join('');
      const disclosureLabel = question.allowOther
        ? (answer.noteOpen ? '− Hide other / note' : '+ Other / add note')
        : (answer.noteOpen ? '− Hide note' : '+ Add note');
      const notePanel = `<div class="review-disclosure" ${answer.noteOpen ? '' : 'hidden'}>
        ${question.allowOther ? `<label class="review-field-label">Other / punt<input type="text" class="review-input" data-review-input="other" data-question-id="${escapeHtml(question.id)}" value="${escapeHtml(answer.other)}" placeholder="Suggest another option or punt…"${dis}></label>` : ''}
        <label class="review-field-label">Note (optional)<input type="text" class="review-input" data-review-input="note" data-question-id="${escapeHtml(question.id)}" value="${escapeHtml(answer.note)}" placeholder="Extra detail for the agent…"${dis}></label>
      </div>`;
      return `<div class="review-question" data-question-id="${escapeHtml(question.id)}">
        <div class="review-question-prompt">${escapeHtml(question.prompt)}</div>
        ${whyHtml}
        <div class="review-options" role="${isMulti ? 'group' : 'radiogroup'}" aria-label="${escapeHtml(question.prompt)}">${optionsHtml}</div>
        <button type="button" class="review-disclosure-toggle" data-review-action="toggle-note" data-question-id="${escapeHtml(question.id)}" aria-expanded="${answer.noteOpen ? 'true' : 'false'}"${dis}>${disclosureLabel}</button>
        ${notePanel}
      </div>`;
    }

    if (question.type === 'approve') {
      const renderChoice = (val: 'approve' | 'revise', label: string) => {
        const selected = answer.value === val;
        const isDefault = question.default === val;
        return `<button type="button" class="ext-ui-dialog-option ext-ui-ask-option review-option review-approve-btn${selected ? ' selected' : ''}"
          data-review-action="pick-approve" data-question-id="${escapeHtml(question.id)}" data-value="${val}"
          aria-pressed="${selected ? 'true' : 'false'}"${dis}>
          <span class="ext-ui-ask-marker" aria-hidden="true">${selected ? '●' : '○'}</span>
          <span class="ext-ui-ask-option-copy">
            <span class="ext-ui-ask-option-label">${escapeHtml(label)}${isDefault ? '<span class="ext-ui-ask-recommended">Recommended</span>' : ''}</span>
          </span>
        </button>`;
      };
      const disclosureLabel = answer.noteOpen ? '− Hide note' : '+ Add note';
      return `<div class="review-question" data-question-id="${escapeHtml(question.id)}">
        <div class="review-question-prompt">${escapeHtml(question.prompt)}</div>
        ${whyHtml}
        <div class="review-approve-row" role="radiogroup" aria-label="${escapeHtml(question.prompt)}">
          ${renderChoice('approve', question.approveLabel)}
          ${renderChoice('revise', question.reviseLabel)}
        </div>
        <button type="button" class="review-disclosure-toggle" data-review-action="toggle-note" data-question-id="${escapeHtml(question.id)}" aria-expanded="${answer.noteOpen ? 'true' : 'false'}"${dis}>${disclosureLabel}</button>
        <div class="review-disclosure" ${answer.noteOpen ? '' : 'hidden'}>
          <label class="review-field-label">Note (optional)<input type="text" class="review-input" data-review-input="note" data-question-id="${escapeHtml(question.id)}" value="${escapeHtml(answer.note)}" placeholder="Changes or notes…"${dis}></label>
        </div>
      </div>`;
    }

    if (question.type !== 'text') return '';
    // Text question
    const value = typeof answer.value === 'string' ? answer.value : '';
    return `<div class="review-question" data-question-id="${escapeHtml(question.id)}">
      <label class="review-question-prompt" for="${idScope}-${escapeHtml(reviewId)}-${escapeHtml(question.id)}">${escapeHtml(question.prompt)}${question.required ? ' <span class="review-required-tag">required</span>' : ''}</label>
      <textarea id="${idScope}-${escapeHtml(reviewId)}-${escapeHtml(question.id)}" class="review-textarea" rows="2" data-review-input="text" data-question-id="${escapeHtml(question.id)}" placeholder="${escapeHtml(question.placeholder || 'Write a short answer…')}"${dis}>${escapeHtml(value)}</textarea>
    </div>`;
  }

  function deliveryBadgeHtml(review: ClientReview): string {
    const delivery = reviewDelivery(review);
    if (!delivery) return '';
    const { state } = delivery;
    const tone = state === 'delivered' ? '' : state === 'pending' || state === 'delivering' ? ' pending' : ' warn';
    const title = delivery.error ? ` title="${escapeHtml(delivery.error)}"` : '';
    return `<span class="badge review-delivery-badge${tone}"${title}>${reviewDeliveryLabel(state)}</span>`;
  }

  function renderReceiptBodyHtml(review: ClientReview): string {
    const submission = review.submission;
    if (!submission) return '';
    const rows: string[] = [];
    for (const card of review.cards) {
      for (const question of card.questions) {
        const answer = submission.answers[question.id];
        if (!answer) continue;
        const valText = answer.value === null
          ? (answer.other ? '' : '(no answer)')
          : Array.isArray(answer.value) ? (answer.value.length ? answer.value.join(', ') : '(none)') : answer.value;
        const tag = answer.default ? '<span class="review-receipt-tag">default</span>'
          : submission.changed.includes(question.id) ? '<span class="review-receipt-tag changed">changed</span>' : '';
        const parts: string[] = [];
        if (valText) parts.push(`<span>${escapeHtml(valText)}</span>`);
        if (answer.other) parts.push(`<span class="review-receipt-other">other: ${escapeHtml(answer.other)}</span>`);
        if (answer.note) parts.push(`<span class="review-receipt-note">note: ${escapeHtml(answer.note)}</span>`);
        rows.push(`<div class="review-receipt-row"><dt>${escapeHtml(question.prompt)}${tag}</dt><dd>${parts.join(' ')}</dd></div>`);
      }
    }
    const deliveryNote = submission.delivery.error
      ? `<div class="review-receipt-delivery-note">${escapeHtml(submission.delivery.error)}</div>` : '';
    return `<div class="review-receipt-body"><dl class="review-receipt-list">${rows.join('')}</dl>${deliveryNote}</div>`;
  }

  function renderDeckInnerHtml(hostId: string | null, review: ClientReview): string {
    if (review.status === 'cancelled') {
      return `<div class="review-receipt-line">
        <span class="review-icon muted" aria-hidden="true">✕</span>
        <span class="review-receipt-title">Review withdrawn · ${escapeHtml(review.title)}</span>
      </div>`;
    }

    if (review.status === 'rejected' || review.status === 'dismissed') {
      const isRejected = review.status === 'rejected';
      const reason = isRejected ? (review.resolution?.reason || '') : '';
      const deliveryError = review.resolution?.delivery.error || '';
      const pageLink = pageLinkHtml(hostId, review);
      return `<div class="review-receipt-line">
        <span class="review-icon ${isRejected ? 'rejected' : 'muted'}" aria-hidden="true">${isRejected ? '✕' : '–'}</span>
        <span class="review-receipt-copy">
          <span class="review-receipt-title">${isRejected ? 'Rejected' : 'Dismissed'} · ${escapeHtml(review.title)}</span>
          ${isRejected
            ? (reason ? `<span class="review-receipt-reason">${escapeHtml(reason)}</span>` : '<span class="review-receipt-meta">No answers sent</span>')
            : '<span class="review-receipt-meta">Declined to answer</span>'}
        </span>
        ${deliveryBadgeHtml(review)}
        ${pageLink}
      </div>
      ${deliveryError ? `<div class="review-receipt-delivery-note review-receipt-delivery-inline">${escapeHtml(deliveryError)}</div>` : ''}`;
    }

    // A review needing a feature this page lacks has cards it could not decode: its receipt would count none.
    if (!reviewFeaturesKnown(review.requires)) {
      return `<div class="review-receipt-line">
        <span class="review-icon ${review.status === 'submitted' ? 'done' : 'open'}" aria-hidden="true">${review.status === 'submitted' ? '✓' : '◆'}</span>
        <span class="review-receipt-copy"><span class="review-receipt-title">${escapeHtml(review.title)}</span>
        <span class="review-receipt-meta">Reload pi-dish to ${review.status === 'submitted' ? 'see' : 'open'} this review</span></span>
      </div>`;
    }

    if (review.status === 'submitted') {
      const open = expandedReceipts.has(review.id);
      const pageLink = pageLinkHtml(hostId, review);
      return `<div class="review-receipt-line">
        <span class="review-icon done" aria-hidden="true">✓</span>
        <span class="review-receipt-copy">
          <span class="review-receipt-title">Submitted · ${escapeHtml(review.title)}</span>
          <span class="review-receipt-meta">${escapeHtml(reviewReceiptSummary(review))}</span>
        </span>
        ${deliveryBadgeHtml(review)}
        ${pageLink}
        <button type="button" class="btn btn-sm review-toggle-receipt" data-review-action="toggle-receipt" aria-expanded="${open ? 'true' : 'false'}">${open ? 'Hide' : 'Show'}</button>
      </div>
      ${open ? renderReceiptBodyHtml(review) : ''}`;
    }

    const page = layout === 'page';
    if (review.mode === 'full' && !page) return renderFullStubHtml(hostId, review);
    const draft = loadDraft(hostId, review);
    const pendingAction = busyAction(review.id, hostId);
    const busy = pendingAction !== null;
    const error = errors.get(review.id) || '';
    const total = review.cards.length;
    const current = Math.max(0, Math.min(draft.cardIndex, total - 1));
    draft.cardIndex = current;
    const card = review.cards[current]!;
    const canDismiss = canDismissForOwner(activeOwner);
    const isRejectOpen = canDismiss && rejectOpen.has(review.id);
    const isDismissArmed = canDismiss && dismissArmedId === review.id;
    const rejectReason = draft.rejectReason ?? '';
    const pageLink = pageLinkHtml(hostId, review);
    const openView = options.openView && !page
      ? `<button type="button" class="btn btn-sm review-open-view" data-review-action="open-view" title="Open full screen">Open ⤤</button>` : '';
    const dots = total > 1 && !page
      ? `<div class="review-dots" role="tablist" aria-label="Review cards">${review.cards.map((item, idx) =>
        `<button type="button" class="review-dot${idx === current ? ' active' : idx < current ? ' visited' : ''}" role="tab" aria-selected="${idx === current ? 'true' : 'false'}" data-review-action="jump-card" data-card-index="${idx}" title="${escapeHtml(`Card ${idx + 1}: ${item.title}`)}" aria-label="${escapeHtml(`Card ${idx + 1} of ${total}: ${item.title}`)}"${busy ? ' disabled' : ''}></button>`).join('')}</div>`
      : '';

    const cardsHtml = review.cards.map((item, idx) => {
      const hiddenAttr = page || idx === current ? '' : ' hidden';
      const questionsHtml = item.questions.map(q => renderQuestionHtml(review.id, q, draft.answers[q.id]!, busy)).join('');
      return `<div class="review-card" data-card-index="${idx}"${hiddenAttr}>
        ${page ? `<h3 class="review-card-title">${escapeHtml(item.title)}</h3>` : ''}
        <div class="review-context markdown-body">${options.markdown(item.context)}</div>
        ${renderMediaHtml(hostId, review, item, idx)}
        <div class="review-questions">${questionsHtml}</div>
      </div>`;
    }).join('');

    // A page has no stepping: every card shows and Submit is always there.
    const isFirst = page || current === 0;
    const isLast = page || current === total - 1;
    const canQuickSubmit = !isLast && !firstMissingRequired(review, draft);

    // A full review's page: its summary, and a strip of its sections (direct child of the deck, so it can stay in view while scrolling).
    const full = page && review.mode === 'full';
    const sectionsHtml = full && total > 1
      ? `<nav class="review-sections" aria-label="Sections">${review.cards.map((item, idx) => {
        const done = sectionAnswered(item, draft);
        return `<button type="button" class="btn btn-sm review-section-chip${done ? ' done' : ''}" data-review-action="jump-section" data-card-index="${idx}">${escapeHtml(item.title)}<span class="review-section-mark" aria-hidden="true">${done ? ' ✓' : ''}</span></button>`;
      }).join('')}</nav>` : '';

    return `<div class="review-head">
      <div class="review-head-top">
        <span class="review-icon open" aria-hidden="true">◆</span>
        <span class="review-title">${escapeHtml(review.title)}</span>
        ${pageLink}
        ${openView}
      </div>
      ${page ? (full && review.summary ? `<p class="review-summary">${escapeHtml(review.summary)}</p>` : '') : `<div class="review-step-row">
        ${dots}
        <span class="review-step-label">${total > 1 ? `Card ${current + 1} of ${total}: ` : ''}${escapeHtml(card.title)}</span>
      </div>`}
    </div>
    ${sectionsHtml}
    <div class="review-body">${cardsHtml}</div>
    ${error ? `<div class="review-error" role="alert">${escapeHtml(error)}</div>` : ''}
    <div class="review-foot">
      <div class="review-foot-main">
        ${!isFirst ? `<button type="button" class="btn btn-sm review-back-btn" data-review-action="prev-card"${busy ? ' disabled' : ''}>← Back</button>` : '<span></span>'}
        <div class="review-foot-right">
          ${canQuickSubmit ? `<button type="button" class="btn btn-sm" data-review-action="submit"${busy ? ' disabled' : ''}>${pendingAction === 'submit' ? 'Sending…' : 'Accept defaults'}</button>` : ''}
          ${!isLast
            ? `<button type="button" class="btn btn-sm btn-primary" data-review-action="next-card"${busy ? ' disabled' : ''}>Next →</button>`
            : `<button type="button" class="btn btn-sm btn-primary" data-review-action="submit"${busy ? ' disabled' : ''}>${pendingAction === 'submit' ? 'Sending…' : 'Submit'}</button>`}
        </div>
      </div>
      ${canDismiss ? `<div class="review-foot-secondary">
        <button type="button" class="btn btn-sm review-secondary-btn review-dismiss-btn${isDismissArmed ? ' armed' : ''}" data-review-action="dismiss" aria-pressed="${isDismissArmed ? 'true' : 'false'}"${busy ? ' disabled' : ''}>${pendingAction === 'dismiss' ? 'Dismissing…' : isDismissArmed ? 'Dismiss? Tap again' : 'Dismiss'}</button>
        <button type="button" class="btn btn-sm review-secondary-btn review-reject-btn${isRejectOpen ? ' active' : ''}" data-review-action="open-reject" aria-expanded="${isRejectOpen ? 'true' : 'false'}"${busy ? ' disabled' : ''}>Reject…</button>
      </div>` : ''}
      ${isRejectOpen ? `<div class="review-reject-panel">
        <label class="review-reject-label" for="${idScope}-reject-${escapeHtml(review.id)}">
          <span>Reject proposal — optional reason</span>
          <span class="review-reject-count" data-review-reject-count="${escapeHtml(review.id)}">${rejectReason.length}/${MAX_REJECT_REASON}</span>
        </label>
        <textarea id="${idScope}-reject-${escapeHtml(review.id)}" class="review-textarea review-reject-input" rows="2" maxlength="${MAX_REJECT_REASON}" data-review-input="reject-reason" placeholder="Why not? (optional, max ${MAX_REJECT_REASON} chars)…"${busy ? ' disabled' : ''}>${escapeHtml(rejectReason)}</textarea>
        <div class="review-reject-actions">
          <button type="button" class="btn btn-sm review-secondary-btn" data-review-action="cancel-reject"${busy ? ' disabled' : ''}>Cancel</button>
          <button type="button" class="btn btn-sm review-danger-btn" data-review-action="confirm-reject"${busy ? ' disabled' : ''}>${pendingAction === 'reject' ? 'Rejecting…' : 'Confirm reject'}</button>
        </div>
      </div>` : ''}
    </div>`;
  }

  function deckElement(container: HTMLElement, reviewId: string): HTMLElement | null {
    for (const child of Array.from(container.children)) {
      if (child instanceof HTMLElement && child.classList.contains('review-deck') && child.dataset.reviewId === reviewId) return child;
    }
    return null;
  }

  function topLevel(container: HTMLElement, node: Element): HTMLElement {
    let cur: Element = node;
    while (cur.parentElement && cur.parentElement !== container) cur = cur.parentElement;
    return cur as HTMLElement;
  }

  function placeDeck(container: HTMLElement, el: HTMLElement, review: ClientReview): boolean {
    const indexed = Array.from(container.querySelectorAll<HTMLElement>('[data-msg-index]'));
    if (review.anchorMessageIndex !== null && indexed.length) {
      const exact = container.querySelector<HTMLElement>(`[data-msg-index="${review.anchorMessageIndex}"]`);
      if (exact) {
        let anchor: Element = topLevel(container, exact);
        // Keep multiple decks anchored to the same message in creation order.
        while (anchor.nextElementSibling?.classList.contains('review-deck') && anchor.nextElementSibling !== el) {
          const siblingId = (anchor.nextElementSibling as HTMLElement).dataset.reviewId || '';
          const sibling = reviewsById.get(siblingId);
          if (!sibling || sibling.anchorMessageIndex !== review.anchorMessageIndex || sibling.createdAt > review.createdAt) break;
          anchor = anchor.nextElementSibling;
        }
        if (el.previousElementSibling !== anchor) anchor.after(el);
        return true;
      }
      const indices = indexed.map(node => Number.parseInt(node.dataset.msgIndex || '', 10)).filter(Number.isFinite);
      const oldest = indices.length ? Math.min(...indices) : null;
      // Non-open reviews anchored in unloaded older history wait until that window is paged in.
      if (review.status !== 'open' && oldest !== null && review.anchorMessageIndex < oldest) {
        el.remove();
        return false;
      }
    }
    if (el.parentElement !== container) container.appendChild(el);
    return true;
  }

  function deckRenderKey(hostId: string | null, review: ClientReview): string {
    if (review.status === 'cancelled') return `cancelled|${review.title}`;
    if (review.status === 'rejected' || review.status === 'dismissed') {
      return JSON.stringify([
        review.status, hostId ?? '', review.title, review.companionPage ?? '',
        review.resolution?.id ?? '', review.resolution?.reason ?? '',
        review.resolution?.delivery.state ?? '', review.resolution?.delivery.error ?? '',
      ]);
    }
    if (review.status === 'submitted') {
      return JSON.stringify([
        'submitted', hostId ?? '', review.title, review.companionPage ?? '',
        review.submission?.id ?? '', review.submission?.delivery.state ?? '', review.submission?.delivery.error ?? '',
        expandedReceipts.has(review.id),
      ]);
    }
    const draft = loadDraft(hostId, review);
    // Text values stay out of the key (typing never re-renders), but a draft the store replaced (restored
    // once its session became known public) is a new object: its values render.
    let draftId = draftIds.get(draft);
    if (draftId === undefined) draftIds.set(draft, draftId = ++draftSerial);
    const questionState = review.cards.flatMap(card => card.questions.map(question => {
      const entry = draft.answers[question.id];
      if (!entry || question.type === 'text') return [question.id];
      return [question.id, entry.value, entry.noteOpen];
    }));
    const canDismiss = canDismissForOwner(activeOwner);
    return JSON.stringify([
      'open', hostId ?? '', draftId, review.title, review.companionPage ?? '', review.cards.length, needsAuthMedia(activeOwner, review.sessionId),
      draft.cardIndex, busyAction(review.id, hostId) ?? '', errors.get(review.id) ?? '',
      canDismiss, canDismiss && rejectOpen.has(review.id), canDismiss && dismissArmedId === review.id,
      questionState,
    ]);
  }

  function renderOne(container: HTMLElement, review: ClientReview, force = false): void {
    const owner = activeOwner;
    const hostId = owner?.selection.host ?? null;
    let el = deckElement(container, review.id);
    const created = !el;
    if (!el) {
      el = document.createElement('section');
      el.className = 'review-deck';
      el.dataset.layout = layout;
      el.dataset.reviewId = review.id;
      el.setAttribute('aria-label', `Review: ${review.title}`);
    }
    el.dataset.reviewStatus = review.status;
    el.classList.toggle('is-open', review.status === 'open');
    el.classList.toggle('is-submitted', review.status === 'submitted');
    el.classList.toggle('is-rejected', review.status === 'rejected');
    el.classList.toggle('is-dismissed', review.status === 'dismissed');
    el.classList.toggle('is-cancelled', review.status === 'cancelled');
    if (!placeDeck(container, el, review)) {
      renderedKeys.delete(review.id);
      revokeReviewMedia(review.id);
      return;
    }
    if (review.status !== 'open') revokeReviewMedia(review.id);
    const key = deckRenderKey(hostId, review);
    if (!force && !created && el.childElementCount > 0 && renderedKeys.get(review.id) === key) {
      return;
    }
    // A re-render keeps where the section strip was scrolled and the documents as shown (math and code already hydrated).
    const stripLeft = el.querySelector('.review-sections')?.scrollLeft ?? 0;
    const shownDocs = new Map<string, Element>();
    for (const body of Array.from(el.querySelectorAll('details.review-doc > .review-doc-body'))) {
      const docId = body.parentElement?.dataset.reviewDoc;
      if (docId && docBodies.has(docId)) shownDocs.set(docId, body);
    }
    if (mediaObserver) for (const img of Array.from(el.querySelectorAll('img[data-review-media-key]'))) mediaObserver.unobserve(img);
    el.innerHTML = renderDeckInnerHtml(hostId, review);
    for (const [docId, body] of shownDocs) el.querySelector(`details.review-doc[data-review-doc="${CSS.escape(docId)}"] > .review-doc-body`)?.replaceWith(body);
    if (stripLeft) { const strip = el.querySelector('.review-sections'); if (strip) strip.scrollLeft = stripLeft; }
    for (const input of el.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[data-review-input]')) syncedFields.set(input, input.value);
    renderedKeys.set(review.id, key);
    if (owner && review.status === 'open') {
      const draft = loadDraft(hostId, review);
      hydrateAuthMedia(owner, review, draft.cardIndex, el);
      // A document left open across a re-render whose read failed or never ran reads again.
      for (const details of Array.from(el.querySelectorAll<HTMLDetailsElement>('details.review-doc[open]'))) {
        void loadDoc(owner, review, Number(details.dataset.cardIndex), Number(details.dataset.mediaIndex));
      }
    }
  }

  function syncJumpBar(): void {
    if (disposed || layout === 'page') return;
    const container = root();
    const openReviews = [...reviewsById.values()].filter(review => review.status === 'open');
    if (!container || !openReviews.length || !activeOwner || !owns(activeOwner)) {
      jumpBarEl?.remove();
      jumpBarEl = null;
      return;
    }
    const target = openReviews[0]!;
    const deck = deckElement(container, target.id);
    if (!deck) {
      jumpBarEl?.remove();
      jumpBarEl = null;
      return;
    }
    const viewRect = container.getBoundingClientRect();
    const deckRect = deck.getBoundingClientRect();
    const visible = viewRect.height > 0 && deckRect.bottom > viewRect.top + 24 && deckRect.top < viewRect.bottom - 24;
    if (visible) {
      jumpBarEl?.remove();
      jumpBarEl = null;
      return;
    }
    const inputArea = document.querySelector<HTMLElement>('.input-area');
    if (!inputArea) return;
    if (!jumpBarEl || !jumpBarEl.isConnected) {
      jumpBarEl = document.createElement('button');
      jumpBarEl.type = 'button';
      jumpBarEl.className = 'review-jump-bar';
      jumpBarEl.addEventListener('click', () => {
        const currentOpen = [...reviewsById.values()].find(review => review.status === 'open');
        if (!currentOpen) return;
        const msgRoot = root();
        const el = msgRoot ? deckElement(msgRoot, currentOpen.id) : null;
        el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }, { signal: domEvents.signal });
      inputArea.insertBefore(jumpBarEl, inputArea.firstChild);
    }
    const draft = loadDraft(activeOwner.selection.host, target);
    const arrow = deckRect.top < viewRect.top ? '↑' : '↓';
    const progress = target.cards.length > 1 && target.mode !== 'full' ? ` (${draft.cardIndex + 1}/${target.cards.length})` : '';
    jumpBarEl.textContent = `◆ Review open: ${target.title}${progress} · Jump ${arrow}`;
  }

  function scheduleJumpBar(): void {
    if (scrollFrame !== null) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = null;
      syncJumpBar();
    });
  }

  /** Renders the decks; true when a pending reveal scrolled one into view (it owns the viewport). */
  function sync(container: HTMLElement | null = root()): boolean {
    if (disposed || !container || container !== root()) return false;
    if (!activeOwner || !owns(activeOwner)) return false;
    const validIds = new Set(reviewsById.keys());
    for (const child of Array.from(container.children)) {
      if (child instanceof HTMLElement && child.classList.contains('review-deck')) {
        const id = child.dataset.reviewId || '';
        if (!validIds.has(id)) {
          child.remove();
          renderedKeys.delete(id);
          if (id) revokeReviewMedia(id);
        }
      }
    }
    const ordered = [...reviewsById.values()].sort((a, b) => a.createdAt - b.createdAt);
    for (const review of ordered) renderOne(container, review);
    syncJumpBar();
    return revealPending(container);
  }

  function revealPending(container: HTMLElement): boolean {
    const target = pendingReveal;
    if (!target || !activeOwner) return false;
    if (Date.now() > target.until) { pendingReveal = null; return false; }
    const { selection } = activeOwner;
    if (target.generation !== undefined) {
      if (selection.generation < target.generation) return false;
      // A newer selection superseded the tap, or the tapped session never got selected.
      if (selection.generation > target.generation || selection.id !== target.sessionId) { pendingReveal = null; return false; }
    } else {
      const self = options.selfHostId?.() ?? null;
      if (selection.id !== target.sessionId || (selection.host || self) !== (target.host || self)) return false;
    }
    const el = deckElement(container, target.reviewId);
    if (!el) return false;
    pendingReveal = null;
    options.unpin?.();
    el.scrollIntoView({ block: 'start' });
    // Renders later in this frame (transcript catch-up, shots taking their height) must not move it off.
    document.defaultView?.requestAnimationFrame(() => {
      if (activeOwner?.selection === selection && el.isConnected) el.scrollIntoView({ block: 'start' });
    });
    return true;
  }

  function reveal(target: ReviewRevealTarget): void {
    pendingReveal = { ...target, until: Date.now() + 30_000 };
    sync();
  }

  // Auto-advance can leave the requester off screen; inactive sessions also
  // have no event stream. Read the receipt only, never POST again or claim /wait.
  function followDelivery(host: string | null, review: ClientReview, signal: AbortSignal, settled?: (review: ClientReview) => void): void {
    if (signal.aborted) return;
    const state = reviewDelivery(review)?.state;
    if (state !== 'pending' && state !== 'delivering') return;
    const endpoint = options.host(host);
    if (!endpoint) return;
    const captured = { ...endpoint };
    const path = withReviewModes(`/api/sessions/${encodeURIComponent(review.sessionId)}/reviews/${encodeURIComponent(review.id)}`);
    const controller = new AbortController();
    const current = () => !signal.aborted && !controller.signal.aborted && sameEndpoint(options.host(host), captured);
    let timer: number;
    const expiry = setTimeout(stop, 30_000);
    function stop(): void {
      signal.removeEventListener('abort', stop);
      controller.abort();
      clearTimeout(expiry);
      clearTimeout(timer);
    }
    async function refresh(): Promise<void> {
      if (!current()) return stop();
      let data: unknown;
      try {
        const response = await options.request(captured, path, { signal: controller.signal });
        if (!response.ok) return stop();
        data = await readJson(response);
      } catch {
        // A failed read says nothing about delivery. Keep the last confirmed state.
        return stop();
      }
      if (!current()) return stop();
      const next = decodeClientReview(record(data) ? data.review : null);
      if (!next || next.id !== review.id || next.sessionId !== review.sessionId || next.status !== review.status
        || next.submission?.id !== review.submission?.id || next.resolution?.id !== review.resolution?.id) return stop();
      const delivery = reviewDelivery(next);
      if (delivery && delivery.state !== 'pending' && delivery.state !== 'delivering') {
        stop();
        settled?.(next);
        applyReview(next, { host, id: review.sessionId });
        return;
      }
      timer = window.setTimeout(refresh, 3000);
    }
    signal.addEventListener('abort', stop, { once: true });
    timer = window.setTimeout(refresh, 500);
  }

  /** A submit, reject or dismiss closed the review (accepted, or already closed elsewhere). */
  function closedHere(captured: ActiveOwner, review: ClientReview, updated: ClientReview, elsewhere = false): void {
    clearDraft(captured.selection.host, review.id, review.sessionId);
    clearTransientDeckState(review.id);
    errors.delete(review.id);
    if (isForwardReviewUpdate(reviewsById.get(updated.id), updated)) reviewsById.set(updated.id, updated);
    // The stream may already have confirmed (or failed) delivery before the 202 arrived.
    const latest = reviewsById.get(updated.id)!;
    options.answered?.(latest, elsewhere);
    if (!explicit && !sessionState.currentSession?.isActive && sessionAbort) {
      followDelivery(captured.selection.host, latest, sessionAbort.signal);
    }
  }

  async function submitReview(reviewId: string): Promise<void> {
    if (disposed || !activeOwner || !owns(activeOwner) || busyAction(reviewId)) return;
    const review = reviewsById.get(reviewId);
    if (!review || review.status !== 'open') return;
    const captured = activeOwner;
    const draft = loadDraft(captured.selection.host, review);
    const missing = firstMissingRequired(review, draft);
    if (missing) {
      draft.cardIndex = missing.cardIndex;
      saveDraft(captured.selection.host, review, draft);
      errors.set(reviewId, missing.message);
      sync();
      // A page shows every card: bring the unanswered one into view.
      if (layout === 'page') root()?.querySelector(`.review-deck[data-review-id="${CSS.escape(reviewId)}"] .review-card[data-card-index="${missing.cardIndex}"]`)?.scrollIntoView({ block: 'start' });
      return;
    }

    // Persist submissionId before sending (including untouched "Accept defaults") so reload retries stay idempotent.
    saveDraft(captured.selection.host, review, draft);
    disarmDismiss();
    errors.delete(reviewId);
    const key = busyKey(captured.selection.host, reviewId), pending = { action: 'submit' } as const;
    submitting.set(key, pending);
    sync();
    try {
      const response = await options.request(
        captured.endpoint,
        withReviewModes(`/api/sessions/${encodeURIComponent(review.sessionId)}/reviews/${encodeURIComponent(review.id)}/submit`),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', [REVIEW_CLIENT_HEADER]: REVIEW_CLIENT_VALUE },
          body: JSON.stringify({ submissionId: draft.submissionId, answers: buildSubmitAnswers(review, draft) }),
        },
      );
      const data = await readJson(response);
      if (!owns(captured)) return;
      if (response.ok) {
        const updated = decodeClientReview(record(data) ? data.review : null);
        if (!updated) {
          errors.set(reviewId, 'Unexpected response from server — your draft is saved; retry or reload.');
          return;
        }
        closedHere(captured, review, updated);
        return;
      }
      if (response.status === 409 && record(data)) {
        const serverReview = decodeClientReview(data.review);
        if (serverReview && serverReview.status !== 'open') {
          closedHere(captured, review, serverReview, true);
          return;
        }
      }
      if (response.status === 401 || response.status === 403) {
        if (captured.endpoint.base === '') options.originFailure?.('auth');
        const detail = responseError(response, data, '');
        errors.set(reviewId, detail && !/HTTP 40[13]/.test(detail)
          ? `${detail} (your draft is saved)`
          : 'Sign-in expired — reload to sign in; your draft is saved.');
        return;
      }
      errors.set(reviewId, responseError(response, data, `Could not submit review (HTTP ${response.status})`));
    } catch (error) {
      if (!owns(captured)) return;
      const originFailure = captured.endpoint.base === '' ? classifyOriginError(error) : null;
      if (originFailure === 'auth') {
        options.originFailure?.('auth');
        errors.set(reviewId, 'Sign-in expired — reload to sign in; your draft is saved.');
      } else if (error instanceof ApiHttpError && (error.status === 401 || error.status === 403)) {
        errors.set(reviewId, 'Sign-in expired — reload to sign in; your draft is saved.');
      } else {
        errors.set(reviewId, `Could not submit review: ${errorMessage(error)}`);
      }
    } finally {
      if (submitting.get(key) === pending) submitting.delete(key);
      options.settled?.(captured.selection.host);
      if (owns(captured)) sync();
    }
  }

  async function resolveReview(reviewId: string, action: 'reject' | 'dismiss'): Promise<void> {
    if (disposed || !activeOwner || !owns(activeOwner) || busyAction(reviewId)) return;
    if (!canDismissForOwner(activeOwner)) return;
    const review = reviewsById.get(reviewId);
    if (!review || review.status !== 'open') return;
    const captured = activeOwner;
    const draft = loadDraft(captured.selection.host, review);
    const reason = action === 'reject' ? (draft.rejectReason ?? '').trim() : '';
    if (action === 'reject' && reason.length > MAX_REJECT_REASON) {
      errors.set(reviewId, `Reason is ${reason.length} characters; max is ${MAX_REJECT_REASON}.`);
      sync();
      return;
    }

    // Persist resolutionId before sending so reload retries stay idempotent.
    saveDraft(captured.selection.host, review, draft);
    disarmDismiss();
    errors.delete(reviewId);
    const key = busyKey(captured.selection.host, reviewId), pending = { action };
    submitting.set(key, pending);
    sync();
    const verb = action === 'reject' ? 'reject' : 'dismiss';
    const payload = action === 'reject'
      ? { resolutionId: draft.resolutionId, ...(reason ? { reason } : {}) }
      : { resolutionId: draft.resolutionId };
    try {
      const response = await options.request(
        captured.endpoint,
        withReviewModes(`/api/sessions/${encodeURIComponent(review.sessionId)}/reviews/${encodeURIComponent(review.id)}/${action}`),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', [REVIEW_CLIENT_HEADER]: REVIEW_CLIENT_VALUE },
          body: JSON.stringify(payload),
        },
      );
      const data = await readJson(response);
      if (!owns(captured)) return;
      if (response.ok) {
        const updated = decodeClientReview(record(data) ? data.review : null);
        if (!updated) {
          errors.set(reviewId, 'Unexpected response from server — retry or reload.');
          return;
        }
        closedHere(captured, review, updated);
        return;
      }
      if (response.status === 409 && record(data)) {
        const serverReview = decodeClientReview(data.review);
        if (serverReview && serverReview.status !== 'open') {
          closedHere(captured, review, serverReview, true);
          return;
        }
      }
      if (response.status === 401 || response.status === 403) {
        if (captured.endpoint.base === '') options.originFailure?.('auth');
        const detail = responseError(response, data, '');
        errors.set(reviewId, detail && !/HTTP 40[13]/.test(detail)
          ? detail
          : 'Sign-in expired — reload to sign in.');
        return;
      }
      errors.set(reviewId, responseError(response, data, `Could not ${verb} review (HTTP ${response.status})`));
    } catch (error) {
      if (!owns(captured)) return;
      const originFailure = captured.endpoint.base === '' ? classifyOriginError(error) : null;
      if (originFailure === 'auth') {
        options.originFailure?.('auth');
        errors.set(reviewId, 'Sign-in expired — reload to sign in.');
      } else if (error instanceof ApiHttpError && (error.status === 401 || error.status === 403)) {
        errors.set(reviewId, 'Sign-in expired — reload to sign in.');
      } else {
        errors.set(reviewId, `Could not ${verb} review: ${errorMessage(error)}`);
      }
    } finally {
      if (submitting.get(key) === pending) submitting.delete(key);
      options.settled?.(captured.selection.host);
      if (owns(captured)) sync();
    }
  }

  function handleContainerClick(event: MouseEvent): void {
    if (disposed || !activeOwner || !owns(activeOwner)) return;
    const target = event.target instanceof Element ? event.target : null;
    const actionEl = target?.closest<HTMLElement>('[data-review-action]');
    const deck = target?.closest<HTMLElement>('.review-deck');
    if (!actionEl || !deck) return;
    const reviewId = deck.dataset.reviewId || '';
    const review = reviewsById.get(reviewId);
    if (!review) return;
    const action = actionEl.dataset.reviewAction;

    if (action === 'toggle-receipt') {
      if (expandedReceipts.has(reviewId)) expandedReceipts.delete(reviewId);
      else expandedReceipts.add(reviewId);
      renderOne(root()!, review);
      return;
    }

    if (action === 'lightbox') {
      const cardIndex = Number(actionEl.dataset.cardIndex);
      const shotIndex = Number(actionEl.dataset.shotIndex);
      const card = review.cards[cardIndex];
      if (!card) return;
      const owner = activeOwner;
      const authMedia = needsAuthMedia(owner, review.sessionId);
      const shots: LightboxShot[] = card.media.filter(item => item.kind === 'image').flatMap<LightboxShot>((item, idx) => {
        const label = item.label || '';
        const alt = item.alt || item.label || `Shot ${idx + 1}`;
        if (item.asset !== null && authMedia) {
          const cached = mediaBlobs.get(mediaCacheKey(review.id, item.asset))?.url ?? null;
          return [{
            src: cached,
            load: () => ensureAuthMedia(owner, review.id, review.sessionId, item.asset!),
            label,
            alt,
          }];
        }
        const src = shotUrl(owner.selection.host, review, item);
        return src ? [{ src, label, alt }] : [];
      });
      if (shots.length) openLightbox(review.id, shots, Number.isFinite(shotIndex) ? shotIndex : 0);
      return;
    }

    if (action === 'open-view') {
      if (review.status !== 'open' || !options.openView) return;
      flushDrafts();
      options.openView({ host: activeOwner.selection.host, sessionId: review.sessionId, reviewId });
      return;
    }

    if (action === 'jump-section') {
      deck.querySelector(`.review-card[data-card-index="${Number(actionEl.dataset.cardIndex)}"]`)?.scrollIntoView({ block: 'start' });
      return;
    }

    if (review.status !== 'open' || busyAction(reviewId)) return;
    const hostId = activeOwner.selection.host;
    const draft = loadDraft(hostId, review);
    const questionId = actionEl.dataset.questionId || '';
    const entry = questionId ? draft.answers[questionId] : undefined;

    if (action === 'dismiss') {
      if (!canDismissForOwner(activeOwner)) return;
      if (dismissArmedId === reviewId) {
        disarmDismiss(true);
        void resolveReview(reviewId, 'dismiss');
        return;
      }
      const captured = activeOwner;
      disarmDismiss(true);
      const hadReject = rejectOpen.delete(reviewId);
      const hadError = errors.delete(reviewId);
      dismissArmedId = reviewId;
      dismissArmTimer = setTimeout(() => {
        if (dismissArmedId !== reviewId) return;
        disarmDismiss(!disposed && owns(captured));
      }, DISMISS_ARM_MS);
      if (hadError) deck.querySelector('.review-error')?.remove();
      if (hadReject) {
        deck.querySelector('.review-reject-panel')?.remove();
        const rejectBtn = deck.querySelector<HTMLButtonElement>('[data-review-action="open-reject"]');
        if (rejectBtn) {
          rejectBtn.classList.remove('active');
          rejectBtn.setAttribute('aria-expanded', 'false');
        }
      }
      // Update label, class and aria-pressed in place so keyboard focus stays on Dismiss.
      syncDismissButton(reviewId, true);
      return;
    }

    if (action === 'open-reject') {
      if (!canDismissForOwner(activeOwner)) return;
      disarmDismiss();
      errors.delete(reviewId);
      const opening = !rejectOpen.has(reviewId);
      if (opening) rejectOpen.add(reviewId);
      else rejectOpen.delete(reviewId);
      const container = root()!;
      renderOne(container, review);
      if (opening) {
        const updatedDeck = deckElement(container, reviewId);
        const input = updatedDeck?.querySelector<HTMLTextAreaElement>('textarea[data-review-input="reject-reason"]');
        input?.focus();
      }
      return;
    }

    if (action === 'cancel-reject') {
      rejectOpen.delete(reviewId);
      errors.delete(reviewId);
      if (draft.rejectReason) { delete draft.rejectReason; saveDraft(hostId, review, draft); }
      renderOne(root()!, review);
      return;
    }

    if (action === 'confirm-reject') {
      if (!canDismissForOwner(activeOwner)) return;
      void resolveReview(reviewId, 'reject');
      return;
    }

    if (dismissArmedId !== null) disarmDismiss();

    if (action === 'pick-choice' && entry) {
      entry.value = actionEl.dataset.value ?? null;
      errors.delete(reviewId);
      saveDraft(hostId, review, draft);
      renderOne(root()!, review);
    } else if (action === 'toggle-multi' && entry) {
      const value = actionEl.dataset.value ?? '';
      const list = Array.isArray(entry.value) ? [...entry.value] : [];
      const at = list.indexOf(value);
      if (at >= 0) list.splice(at, 1);
      else list.push(value);
      entry.value = list;
      errors.delete(reviewId);
      saveDraft(hostId, review, draft);
      renderOne(root()!, review);
    } else if (action === 'pick-approve' && entry) {
      const val = actionEl.dataset.value;
      if (val === 'approve' || val === 'revise') entry.value = val;
      errors.delete(reviewId);
      saveDraft(hostId, review, draft);
      renderOne(root()!, review);
    } else if (action === 'toggle-note' && entry) {
      entry.noteOpen = !entry.noteOpen;
      saveDraft(hostId, review, draft);
      const container = root()!;
      renderOne(container, review);
      // Focus the newly revealed field ONLY when the user explicitly tapped the disclosure.
      if (entry.noteOpen) {
        const updatedDeck = deckElement(container, reviewId);
        const input = updatedDeck?.querySelector<HTMLInputElement>(`.review-question[data-question-id="${CSS.escape(questionId)}"] .review-disclosure input`);
        input?.focus();
      }
    } else if (action === 'prev-card') {
      if (draft.cardIndex > 0) {
        draft.cardIndex -= 1;
        errors.delete(reviewId);
        saveDraft(hostId, review, draft);
        const container = root()!;
        renderOne(container, review);
        revealDeckTop(container, reviewId);
        syncJumpBar();
      }
    } else if (action === 'next-card') {
      const missing = firstMissingRequired(review, draft, draft.cardIndex);
      if (missing) {
        errors.set(reviewId, missing.message);
        renderOne(root()!, review);
        return;
      }
      if (draft.cardIndex < review.cards.length - 1) {
        draft.cardIndex += 1;
        errors.delete(reviewId);
        saveDraft(hostId, review, draft);
        const container = root()!;
        renderOne(container, review);
        revealDeckTop(container, reviewId);
        syncJumpBar();
      }
    } else if (action === 'jump-card') {
      const targetIndex = Number(actionEl.dataset.cardIndex);
      if (Number.isInteger(targetIndex) && targetIndex >= 0 && targetIndex < review.cards.length) {
        draft.cardIndex = targetIndex;
        errors.delete(reviewId);
        saveDraft(hostId, review, draft);
        const container = root()!;
        renderOne(container, review);
        revealDeckTop(container, reviewId);
        syncJumpBar();
      }
    } else if (action === 'submit') {
      void submitReview(reviewId);
    }
  }

  function revealDeckTop(container: HTMLElement, reviewId: string): void {
    const el = deckElement(container, reviewId);
    if (!el) return;
    const viewRect = container.getBoundingClientRect();
    const deckRect = el.getBoundingClientRect();
    if (deckRect.top < viewRect.top) el.scrollIntoView({ block: 'nearest' });
  }

  function handleContainerInput(event: Event): void {
    if (disposed || !activeOwner || !owns(activeOwner)) return;
    const input = event.target;
    if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) return;
    const kind = input.dataset.reviewInput;
    const deck = input.closest<HTMLElement>('.review-deck');
    if (!kind || !deck) return;
    const reviewId = deck.dataset.reviewId || '';
    const review = reviewsById.get(reviewId);
    if (!review || review.status !== 'open') return;
    const draft = loadDraft(activeOwner.selection.host, review);
    if (!writeField(draft, input)) return;
    saveDraft(activeOwner.selection.host, review, draft);
    // Typing never re-renders: the section strip follows the answer in place.
    const cardIndex = review.cards.findIndex(card => card.questions.some(question => question.id === input.dataset.questionId));
    const chip = cardIndex >= 0 ? deck.querySelector<HTMLElement>(`.review-section-chip[data-card-index="${cardIndex}"]`) : null;
    if (chip) {
      const done = sectionAnswered(review.cards[cardIndex]!, draft);
      chip.classList.toggle('done', done);
      const mark = chip.querySelector('.review-section-mark');
      if (mark) mark.textContent = done ? ' ✓' : '';
    }
    if (kind === 'reject-reason') {
      const counter = deck.querySelector<HTMLElement>(`[data-review-reject-count="${CSS.escape(reviewId)}"]`);
      if (counter) counter.textContent = `${input.value.length}/${MAX_REJECT_REASON}`;
    }
    if (errors.delete(reviewId)) {
      deck.querySelector('.review-error')?.remove();
      renderedKeys.set(reviewId, deckRenderKey(activeOwner.selection.host, review));
    }
  }

  function mount(): void {
    // A programmatic Back (this lightbox's or another surface's) landing is not the user leaving the lightbox.
    history?.onUserPopState(() => {
      if (!disposed && lightbox && lightboxEntry?.token != null && !lightboxEntry.current()) closeLightbox({ fromPopState: true });
    }, { signal: domEvents.signal });
    const container = root();
    if (!container) return;
    container.addEventListener('click', handleContainerClick, { signal: domEvents.signal });
    container.addEventListener('input', handleContainerInput, { signal: domEvents.signal });
    // `toggle` does not bubble: a document row opening reads its file.
    container.addEventListener('toggle', handleDocToggle, { capture: true, signal: domEvents.signal });
    container.addEventListener('scroll', scheduleJumpBar, { passive: true, signal: domEvents.signal });
  }

  function resetSessionState(): void {
    sessionAbort?.abort();
    sessionAbort = null;
    activeOwner = null;
    disarmDismiss(false);
    reviewsById.clear();
    renderedKeys.clear();
    expandedReceipts.clear();
    // In-flight sends stay pending (shared): they settle and clear themselves.
    rejectOpen.clear();
    errors.clear();
    jumpBarEl?.remove();
    jumpBarEl = null;
    revokeAllMedia();
  }

  function clear(): void {
    resetSessionState();
  }

  /**
   * Fetches and forward-merges the owner's reviews: the selected session's list or, for an explicit
   * instance, the one review a `ReviewOwner` names (by id, on its host). True once that answer merged;
   * false when superseded, absent, refused (a locked private session's review is a 404) or failed.
   */
  async function load(target: SelectionOwner | ReviewOwner | null = explicit ? null : sessionState.captureSelection()): Promise<boolean> {
    if (disposed || !target) return false;
    let selection: SelectionOwner;
    if ('reviewId' in target) {
      if (!explicit) return false;
      // Reloading the shown review keeps its owner (and an in-flight submit); another review is a new owner.
      const same = activeOwner && focusId === target.reviewId && activeOwner.selection.host === target.host;
      selection = same ? activeOwner!.selection : Object.freeze({ id: target.sessionId ?? '', host: target.host, generation: ++explicitGeneration });
      focusId = target.reviewId;
    } else {
      if (explicit || !sessionState.ownsSelection(target)) return false;
      selection = target;
    }
    const endpoint = options.host(selection.host);
    if (!endpoint) return false;
    const frozen = Object.freeze({ ...endpoint });
    const incomingOwner: ActiveOwner = { selection, endpoint: frozen };
    const isSameSession = sameOwner(activeOwner, incomingOwner);
    if (!isSameSession) {
      resetSessionState();
      activeOwner = incomingOwner;
      sessionAbort = new AbortController();
    } else if (!sessionAbort) {
      sessionAbort = new AbortController();
    }
    const owner = activeOwner!;
    const signal = sessionAbort.signal;

    if (options.supports && !options.supports(frozen)) {
      sync();
      return false;
    }

    try {
      const path = withReviewModes(explicit ? `/api/reviews/${encodeURIComponent(focusId ?? '')}` : `/api/sessions/${encodeURIComponent(selection.id)}/reviews`);
      const response = await options.request(frozen, path, { signal });
      if (!owns(owner) || !sameOwner(activeOwner, owner)) return false;
      // Older pi-dish host without reviewsV1 answers 404: degrade silently. An explicit review is gone or locked.
      if (response.status === 404) {
        if (explicit) reviewsById.clear();
        sync();
        return false;
      }
      const data = await readJson(response);
      if (!owns(owner) || !sameOwner(activeOwner, owner) || !response.ok) return false;
      const fetched = explicit
        ? [decodeClientReview(record(data) ? data.review : null)].filter((review): review is ClientReview =>
          !!review && review.id === focusId && (!selection.id || review.sessionId === selection.id))
        : decodeReviewList(data);
      if (explicit && !fetched.length) return false;
      const container = root();
      const wasPinned = container && options.pinned ? options.pinned(container) : false;
      let hasNewOpen = false;
      for (const review of fetched) {
        const existing = reviewsById.get(review.id);
        if (!isForwardReviewUpdate(existing, review)) continue;
        const wasNew = !existing;
        reviewsById.set(review.id, review);
        if (review.status === 'open') {
          if (wasNew) hasNewOpen = true;
          // A send-back reason typed before (here or in another instance) reopens its panel.
          if (wasNew && loadDraft(selection.host, review).rejectReason) rejectOpen.add(review.id);
        } else {
          clearDraft(selection.host, review.id, review.sessionId);
          clearTransientDeckState(review.id);
          revokeReviewMedia(review.id);
          if (!explicit && !sessionState.currentSession?.isActive && (!existing || existing.status === 'open')) {
            followDelivery(selection.host, review, signal);
          }
        }
      }
      // A deck revealed by a tap keeps the viewport; only otherwise does a new open deck pull it down.
      const revealed = sync(container);
      if (!revealed && hasNewOpen && container && wasPinned) {
        scrollToOpenDeck(container);
        syncJumpBar();
      }
      return true;
    } catch (error) {
      if (!owns(owner) || !sameOwner(activeOwner, owner)) return false;
      const failure = frozen.base === '' ? classifyOriginError(error) : null;
      if (failure === 'auth') options.originFailure?.('auth');
      return false;
    }
  }

  function scrollToOpenDeck(container: HTMLElement): void {
    const firstOpen = [...reviewsById.values()].find(item => item.status === 'open');
    const openEl = firstOpen ? deckElement(container, firstOpen.id) : null;
    if (openEl && openEl.offsetHeight > container.clientHeight - 24) {
      openEl.scrollIntoView({ block: 'start' });
    } else {
      options.scroll?.(container);
    }
  }

  function applyUpdate(payload: unknown, session: ReviewSessionRef): void {
    const review = decodeClientReview(record(payload) ? payload.review : null);
    if (review) applyReview(review, session);
  }

  function applyReview(review: ClientReview, session: ReviewSessionRef): void {
    if (disposed) return;
    if (explicit) {
      // Only the shown review, from its own host and session.
      if (!activeOwner || !owns(activeOwner) || review.id !== focusId || activeOwner.selection.host !== session.host || review.sessionId !== session.id) return;
    } else {
      const current = sessionState.currentSession;
      if (!current || current.id !== session.id || (current.host || null) !== session.host) return;
    }
    if (!activeOwner || !owns(activeOwner)) {
      const endpoint = options.host(session.host);
      const captured = sessionState.captureSelection();
      if (!endpoint || !captured) return;
      activeOwner = { selection: captured, endpoint: Object.freeze({ ...endpoint }) };
      if (!sessionAbort) sessionAbort = new AbortController();
    }
    const existing = reviewsById.get(review.id);
    const wasNew = !existing;
    if (!isForwardReviewUpdate(existing, review)) return;
    reviewsById.set(review.id, review);
    if (review.status !== 'open') {
      clearDraft(session.host, review.id, review.sessionId);
      clearTransientDeckState(review.id);
      revokeReviewMedia(review.id);
    }
    const container = root();
    const wasPinned = container && options.pinned ? options.pinned(container) : false;
    const revealed = sync(container);
    if (!revealed && wasNew && review.status === 'open' && container && wasPinned) {
      scrollToOpenDeck(container);
      syncJumpBar();
    }
  }

  /**
   * Saves fields changed without an input event reaching the draft (pagehide, leaving
   * for a companion page). Only those: an idle deck's DOM is not newer than the shared
   * draft, so it neither overwrites another deck's answer nor recreates a cleared key.
   */
  function flushDrafts(): void {
    if (disposed || !activeOwner || !owns(activeOwner)) return;
    const hostId = activeOwner.selection.host;
    const container = root();
    if (!container) return;
    for (const review of reviewsById.values()) {
      const deck = review.status === 'open' ? deckElement(container, review.id) : null;
      const edited = deck ? Array.from(deck.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[data-review-input]'))
        .filter(input => syncedFields.has(input) && input.value !== syncedFields.get(input)) : [];
      if (!edited.length) continue;
      const draft = loadDraft(hostId, review);
      if (edited.map(input => writeField(draft, input)).includes(true)) saveDraft(hostId, review, draft);
    }
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    if (scrollFrame !== null) cancelAnimationFrame(scrollFrame);
    mediaObserver?.disconnect();
    mediaObserver = null;
    domEvents.abort();
    clear();
  }

  return {
    mount, clear, load, sync, applyUpdate, followDelivery, flushDrafts, reveal, closeLightbox: () => closeLightbox(), dispose,
    get: (reviewId: string): ClientReview | undefined => reviewsById.get(reviewId),
    /** Renders every deck again from the shared drafts (another instance edited them). */
    rerender(): void { renderedKeys.clear(); sync(); },
  };
}
