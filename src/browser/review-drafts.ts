import { sessionKey } from './helper-identity';
import { hydrateDraft, initialDraft, type ClientReview, type ReviewDraft } from './review-deck-data';

type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;
const DRAFT_PREFIX = 'pi-dish-review-draft:';

/** Whose review a draft answers; `isPublic` must be true only for a session known not to be private. */
export interface DraftOwner { readonly hostId: string | null; readonly sessionId: string; isPublic(): boolean }

export interface ReviewDraftStore {
  /** The one draft object for this review: every deck instance edits the same object. */
  load(owner: DraftOwner, review: ClientReview): ReviewDraft;
  save(owner: DraftOwner, review: ClientReview, draft: ReviewDraft): void;
  clear(owner: DraftOwner, reviewId: string): void;
  /** Drops the stored copies of these sessions' drafts (by `sessionKey`); their in-memory drafts stay. */
  purge(sessionKeys: ReadonlySet<string>): void;
}

/**
 * Review answers shared by every deck instance in this tab. A known-public session's
 * draft is kept in sessionStorage under `pi-dish-review-draft:<sessionKey>:<reviewId>`;
 * any other (private, or not yet resolved) stays in memory and is never written.
 */
export function createReviewDraftStore(storage: DraftStorage | null = (() => { try { return sessionStorage; } catch { return null; } })()): ReviewDraftStore {
  const memory = new Map<string, ReviewDraft>();
  // Drafts made while their owner was not known public and never edited: storage was not read
  // for them, so a load once the owner is known public still restores a saved draft over one.
  const unread = new WeakSet<ReviewDraft>();
  // Drafts edited while their owner was not known public: newer than storage, written on the
  // first load that knows the owner public.
  const unsaved = new WeakSet<ReviewDraft>();
  const keyOf = (owner: DraftOwner, reviewId: string) => `${DRAFT_PREFIX}${sessionKey(owner.hostId, owner.sessionId)}:${reviewId}`;
  const write = (key: string, draft: ReviewDraft) => { try { storage?.setItem(key, JSON.stringify(draft)); } catch {} };
  return {
    load(owner, review) {
      const key = keyOf(owner, review.id);
      const known = memory.get(key);
      const isPublic = owner.isPublic();
      if (known && isPublic && unsaved.has(known)) {
        unsaved.delete(known);
        write(key, known);
        return known;
      }
      if (known && !(isPublic && unread.has(known))) return known;
      let saved: unknown = null;
      if (isPublic) {
        try { const raw = storage?.getItem(key); if (raw) saved = JSON.parse(raw); } catch {}
      }
      if (known && !saved) { unread.delete(known); return known; }
      const draft = saved ? hydrateDraft(review, saved) : initialDraft(review);
      if (!isPublic) unread.add(draft);
      memory.set(key, draft);
      return draft;
    },
    save(owner, review, draft) {
      const key = keyOf(owner, review.id);
      memory.set(key, draft);
      unread.delete(draft);
      if (!owner.isPublic()) { unsaved.add(draft); return; }
      unsaved.delete(draft);
      write(key, draft);
    },
    clear(owner, reviewId) {
      const key = keyOf(owner, reviewId);
      memory.delete(key);
      // Removing writes nothing, so it runs for every owner, as before.
      try { storage?.removeItem(key); } catch {}
    },
    purge(sessionKeys) {
      if (!storage || !sessionKeys.size) return;
      try {
        const stale: string[] = [];
        for (let index = 0; index < storage.length; index++) {
          const key = storage.key(index);
          // Review ids hold no `:`, so the session key is everything between the prefix and the last one.
          if (key?.startsWith(DRAFT_PREFIX) && sessionKeys.has(key.slice(DRAFT_PREFIX.length, key.lastIndexOf(':')))) stale.push(key);
        }
        for (const key of stale) storage.removeItem(key);
      } catch {}
    },
  };
}
