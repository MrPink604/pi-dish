import { sessionKey } from './helper-identity';
import { hydrateDraft, initialDraft, type ClientReview, type ReviewDraft } from './review-deck-data';
import type { InboxEntry } from './review-inbox';
import type { SessionState } from './session-state';

type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** `unlisted`: its host named it, then a complete catalog it began later omits it (hidden as private while locked, or gone). */
export type SessionPrivacy = 'public' | 'private' | 'unlisted' | 'unknown';

/**
 * The one host-qualified privacy verdict for review drafts and media. Stated private (a sidebar row,
 * the selection, an inbox entry) beats everything; an observed disappearance beats public evidence its host
 * has not repeated since; only then does a listing make the session public. An inbox entry that does not
 * state its privacy is no evidence.
 */
export function reviewSessionPrivacy(state: SessionState, inbox: readonly Pick<InboxEntry, 'hostId' | 'sessionId' | 'private' | 'privacyKnown'>[],
  selfHostId: string | null, hostId: string | null, sessionId: string): SessionPrivacy {
  const host = hostId || selfHostId;
  const current = state.currentSession;
  const rows = [state.findSession(sessionId, host), current?.id === sessionId && (current.host || selfHostId) === host ? current : undefined];
  const entries = inbox.filter(entry => entry.privacyKnown && entry.sessionId === sessionId && (entry.hostId || selfHostId) === host);
  if (rows.some(row => row?.private === true) || entries.some(entry => entry.private)) return 'private';
  if (state.isUnlisted(host, sessionId)) return 'unlisted';
  return rows.some(Boolean) || entries.length ? 'public' : 'unknown';
}

/** Whose review a draft answers; `isPublic` must be true only for a session known not to be private, and is asked at every write. */
export interface DraftOwner { readonly hostId: string | null; readonly sessionId: string; isPublic(): boolean }

export interface ReviewDraftStore {
  /** The one draft object for this review: every deck instance edits the same object. */
  load(owner: DraftOwner, review: ClientReview): ReviewDraft;
  save(owner: DraftOwner, review: ClientReview, draft: ReviewDraft): void;
  clear(owner: DraftOwner, reviewId: string): void;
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
  const keyOf = (owner: DraftOwner, reviewId: string) => `pi-dish-review-draft:${sessionKey(owner.hostId, owner.sessionId)}:${reviewId}`;
  // Every storage write asks the owner at that moment: a private or unresolved session is never written.
  const write = (owner: DraftOwner, key: string, draft: ReviewDraft) => {
    if (owner.isPublic()) try { storage?.setItem(key, JSON.stringify(draft)); } catch {}
  };
  return {
    load(owner, review) {
      const key = keyOf(owner, review.id);
      const known = memory.get(key);
      const isPublic = owner.isPublic();
      if (known && isPublic && unsaved.has(known)) {
        unsaved.delete(known);
        write(owner, key, known);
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
      write(owner, key, draft);
    },
    clear(owner, reviewId) {
      const key = keyOf(owner, reviewId);
      memory.delete(key);
      // Removing writes nothing, so it runs for every owner, as before.
      try { storage?.removeItem(key); } catch {}
    },
  };
}
