import { record } from '../core/helper-values';
import { sessionKey } from './helper-identity';
import { hydrateDraft, initialDraft, type ClientReview, type ReviewDraft } from './review-deck-data';

const PREFIX = 'pi-dish-review-draft:';
/** A draft untouched this long belongs to a review closed where this browser never saw it. */
const STALE_MS = 30 * 24 * 60 * 60 * 1000;

type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

/** Whose review a draft answers; `isPrivate` is asked only when storage would be touched. */
export interface DraftOwner { readonly hostId: string | null; readonly sessionId: string; isPrivate(): boolean }

export interface ReviewDraftStore {
  /** The one draft object for this review: every deck instance edits the same object. */
  load(owner: DraftOwner, review: ClientReview): ReviewDraft;
  save(owner: DraftOwner, review: ClientReview, draft: ReviewDraft): void;
  clear(owner: DraftOwner, reviewId: string): void;
}

function browserStorage(name: 'localStorage' | 'sessionStorage'): DraftStorage | null {
  try { return globalThis[name] ?? null; } catch { return null; }
}

/**
 * Review answers shared by every deck instance. A non-private draft persists in
 * localStorage, so it survives leaving the PWA; one sessionStorage kept under the
 * same key (older builds) is still read, and moved on the next save. A private
 * session's draft never leaves memory.
 */
export function createReviewDraftStore(options: { storage?: DraftStorage | null; legacy?: DraftStorage | null; now?: () => number } = {}): ReviewDraftStore {
  const storage = options.storage === undefined ? browserStorage('localStorage') : options.storage;
  const legacy = options.legacy === undefined ? browserStorage('sessionStorage') : options.legacy;
  const now = options.now ?? Date.now;
  const memory = new Map<string, ReviewDraft>();
  const keyOf = (owner: DraftOwner, reviewId: string) => `${PREFIX}${sessionKey(owner.hostId, owner.sessionId)}:${reviewId}`;

  function read(store: DraftStorage | null, key: string): unknown {
    try { const raw = store?.getItem(key); return raw ? JSON.parse(raw) : null; } catch { return null; }
  }

  try {
    const stale: string[] = [];
    for (let i = 0; storage && i < storage.length; i++) {
      const key = storage.key(i);
      if (!key?.startsWith(PREFIX)) continue;
      const saved = read(storage, key);
      if (!record(saved) || typeof saved.savedAt !== 'number' || now() - saved.savedAt > STALE_MS) stale.push(key);
    }
    for (const key of stale) storage?.removeItem(key);
  } catch {}

  return {
    load(owner, review) {
      const key = keyOf(owner, review.id);
      const known = memory.get(key);
      if (known) return known;
      const saved = owner.isPrivate() ? null : read(storage, key) ?? read(legacy, key);
      const draft = saved ? hydrateDraft(review, saved) : initialDraft(review);
      memory.set(key, draft);
      return draft;
    },
    save(owner, review, draft) {
      const key = keyOf(owner, review.id);
      memory.set(key, draft);
      if (owner.isPrivate()) return;
      try {
        storage?.setItem(key, JSON.stringify({ ...draft, savedAt: now() }));
        legacy?.removeItem(key);
      } catch {}
    },
    clear(owner, reviewId) {
      const key = keyOf(owner, reviewId);
      memory.delete(key);
      if (owner.isPrivate()) return;
      for (const store of [storage, legacy]) { try { store?.removeItem(key); } catch {} }
    },
  };
}
