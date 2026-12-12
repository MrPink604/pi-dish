import type { SessionFields, SessionRow, SessionMutationPatch, SessionActivityPatch, SessionTranscriptPatch } from '../core/session-api';
import { decodeSessionMutationPatch, decodeSessionActivityPatch, decodeSessionTranscriptPatch, LIVE_SESSION_NAME_PLACEHOLDER } from '../core/session-api';

/** Browser list/selection identity and writes. No DOM or transport. */
export interface SessionEntry extends Readonly<Omit<SessionFields, 'capabilities'>> {
  readonly id: string;
  readonly host?: string | null;
  readonly hostLabel?: string;
  readonly capabilities?: Readonly<NonNullable<SessionFields['capabilities']>>;
  readonly extras?: Readonly<Record<string, unknown>>;
}
/** Flatten validated fields once; opaque metadata never participates in writes. */
export function sessionEntryFromRow(row: SessionRow): SessionEntry {
  return { ...row.fields, id: row.id, extras: row.extras };
}
export interface SessionLists { readonly active: readonly SessionEntry[]; readonly previous: readonly SessionEntry[] }
export interface HostSessionLists { readonly hostId?: string | null; readonly active?: readonly SessionEntry[]; readonly previous?: readonly SessionEntry[] }
type MutableSessionEntry = { -readonly [K in keyof SessionEntry]: SessionEntry[K] };
interface MutableSessionLists { active: MutableSessionEntry[]; previous: MutableSessionEntry[] }

function isHostSessionListsArray(next: HostSessionLists | readonly HostSessionLists[]): next is readonly HostSessionLists[] {
  return Array.isArray(next);
}
export type SelectionOwner = Readonly<{ id: string; host: string | null; generation: number }>;
export interface SessionStateOptions {
  getSelfHostId: () => string | null;
  getHostLabel: (host: string | null) => string | null;
  onListsChanged: () => void;
  onCurrentChanged: () => void;
}

export function createSessionState(options: SessionStateOptions) {
  let sessions: MutableSessionLists = { active: [], previous: [] };
  let currentSession: MutableSessionEntry | null = null;
  // Host-qualified visibility from fresh host answers only (never a republished cache), stamped when each
  // request started: each host's newest complete catalog, and the newest answer from it naming each session.
  const catalogs = new Map<string, number>(), sightings = new Map<string, number>();
  const hostKey = (host: string | null | undefined) => host || options.getSelfHostId() || '';
  const publishedRows = new WeakMap<SessionEntry, MutableSessionEntry>();
  let generation = 0;

  /**
   * A qualified miss never falls back to another host. Unqualified lookup
   * prefers the selected host, otherwise it requires an unambiguous identity.
   */
  function findSession(id?: string | null, host?: string | null): SessionEntry | undefined {
    if (!host && currentSession && currentSession.id === id) host = currentSession.host;
    let found: SessionEntry | undefined;
    for (const list of [sessions.active, sessions.previous]) {
      for (const session of list) {
        if (session.id !== id || (host && (session.host || null) !== host)) continue;
        if (found && (found.host || null) !== (session.host || null)) return undefined;
        // Active-only polls can retain a previous row for the same identity.
        if (!found) found = session;
      }
    }
    return found;
  }

  function sessionHostId(id?: string | null) {
    if (id && currentSession?.id === id && currentSession.host) return currentSession.host;
    return findSession(id)?.host || options.getSelfHostId();
  }

  /** Labels refresh on each write because a host can be relabelled while its sessions stay. */
  function stampSessionHost(session: MutableSessionEntry, hostId = options.getSelfHostId()) {
    session.host = hostId || null;
    const label = options.getHostLabel(session.host);
    if (label) session.hostLabel = label;
    else delete session.hostLabel;
    return session;
  }

  /** Detach external row/capability aliases once; only this store's views are borrowed. */
  function publishSession(session: SessionEntry, hostId = options.getSelfHostId()): MutableSessionEntry {
    const owned = publishedRows.get(session);
    if (owned && owned.host === (hostId || null)) return stampSessionHost(owned, hostId);
    const copy: MutableSessionEntry = { ...session };
    if (session.capabilities) copy.capabilities = { ...session.capabilities };
    stampSessionHost(copy, hostId);
    publishedRows.set(copy, copy);
    return copy;
  }

  function setSessionLists(next: HostSessionLists, hostId?: string | null): SessionLists;
  function setSessionLists(next: readonly HostSessionLists[]): readonly SessionLists[];
  function setSessionLists(next: HostSessionLists | readonly HostSessionLists[], hostId = options.getSelfHostId()): SessionLists | readonly SessionLists[] {
    const fanout = isHostSessionListsArray(next);
    const parts = fanout ? next : [{ hostId, active: next.active, previous: next.previous }];
    const merged: MutableSessionLists = { active: [], previous: [] };
    const published: SessionLists[] = [];
    for (const part of parts) {
      const lists: MutableSessionLists = { active: [], previous: [] };
      for (const session of part.active || []) {
        const row = publishSession(session, part.hostId);
        lists.active.push(row); merged.active.push(row);
      }
      for (const session of part.previous || []) {
        const row = publishSession(session, part.hostId);
        lists.previous.push(row); merged.previous.push(row);
      }
      published.push(lists);
    }
    sessions = merged;
    if (currentSession) {
      const fresh = findSession(currentSession.id, currentSession.host);
      if (fresh) {
        const mergedCurrent: MutableSessionEntry = { ...currentSession, ...fresh };
        // CU lease-status fields are omitted by /api/sessions when absent/false;
        // clear stale CU flags on authoritative list refresh so badges never stick.
        if (fresh.cuOwnerId === undefined) delete mergedCurrent.cuOwnerId;
        if (fresh.cuDesktopAccessLost === undefined) delete mergedCurrent.cuDesktopAccessLost;
        if (fresh.cuDesktopChecking === undefined) delete mergedCurrent.cuDesktopChecking;
        // A public row omits `private`: a fresh row without it clears an old `true`.
        if (fresh.private === undefined) delete mergedCurrent.private;
        currentSession = mergedCurrent;
      }
    }
    options.onListsChanged();
    options.onCurrentChanged();
    return fanout ? published : merged;
  }

  /** Returns a detached copy; the caller owns invalidation, view reset and rendering. */
  function setCurrentSession(id: string | null, host?: string | null): SessionEntry | null {
    const entry = findSession(id, host);
    currentSession = entry ? stampSessionHost({ ...entry }, entry.host || options.getSelfHostId()) : null;
    return currentSession;
  }

  /** One fresh answer from a host (a session list or its inbox), stamped `at` its request's start. */
  function noteAnswer(host: string | null | undefined, ids: readonly string[], complete: boolean, at: number): void {
    const key = hostKey(host);
    for (const id of ids) sightings.set(`${key}\n${id}`, Math.max(at, sightings.get(`${key}\n${id}`) ?? at));
    if (complete) catalogs.set(key, Math.max(at, catalogs.get(key) ?? at));
  }

  /**
   * An observed disappearance: the host named the session in an answer, and a complete catalog it began
   * later omits it (hidden as private, or gone). A session the host never named is unknown, not unlisted.
   */
  function isUnlisted(host: string | null | undefined, id: string): boolean {
    const key = hostKey(host), catalog = catalogs.get(key), seen = sightings.get(`${key}\n${id}`);
    return catalog !== undefined && seen !== undefined && seen < catalog;
  }

  /**
   * Ensure a single on-demand resolved session (e.g. a closed worker opened from
   * an agent-ref card while on the Active tab) exists in the session lists before
   * selecting it, without fetching the full historical catalog.
   */
  function ensureSession(session: SessionEntry, hostId = options.getSelfHostId()): SessionEntry {
    const targetHost = hostId || session.host || options.getSelfHostId();
    const existing = findSession(session.id, targetHost);
    if (existing) return existing;
    const row = publishSession(session, targetHost);
    if (row.isActive) sessions.active.push(row);
    else sessions.previous.push(row);
    options.onListsChanged();
    return row;
  }

  function applyPatch(id: string, patch: SessionMutationPatch | SessionActivityPatch, host: string | null) {
    const matches = (session: SessionEntry | null) => session !== null && session.id === id && (session.host || null) === (host || null);
    for (const list of [sessions.active, sessions.previous]) {
      const session = list.find(matches);
      if (session) stampSessionHost(Object.assign(session, patch), session.host || options.getSelfHostId());
    }
    if (matches(currentSession) && currentSession) stampSessionHost(Object.assign(currentSession, patch), currentSession.host || options.getSelfHostId());
    options.onListsChanged();
    if (matches(currentSession)) options.onCurrentChanged();
  }

  function patchSession(id: string, patch: SessionMutationPatch, host = sessionHostId(id)) {
    applyPatch(id, decodeSessionMutationPatch(patch), host);
  }

  function patchSessionActivity(id: string, patch: SessionActivityPatch, host = sessionHostId(id)) {
    applyPatch(id, decodeSessionActivityPatch(patch), host);
  }

  /**
   * Transcript metadata refreshes the header only. Registry-aware list fields
   * retain their own source of truth, and wire fields cannot change identity.
   */
  function mergeCurrentSession(owner: SelectionOwner | null | undefined, fields: SessionTranscriptPatch | null | undefined) {
    if (!fields || !ownsSelection(owner) || !currentSession) return;
    const patch = decodeSessionTranscriptPatch(fields);
    // A live list or mutation knows the current choice; JSONL may still describe
    // the previous turn. Only fill gaps, including the catalog's placeholders.
    // An explicit empty name is a clear. Once inactive, the file owns both fields.
    if (currentSession.isActive && patch.isActive !== false) {
      if (!patch.name || (currentSession.name != null && currentSession.name !== LIVE_SESSION_NAME_PLACEHOLDER)) delete patch.name;
      if (!patch.model || patch.model === 'unknown' || (currentSession.model && currentSession.model !== 'unknown')) delete patch.model;
    }
    Object.assign(currentSession, patch);
    stampSessionHost(currentSession, currentSession.host || options.getSelfHostId());
    options.onCurrentChanged();
  }

  // Invalidate before the view reset: an id alone can't prove async work still owns the pane.
  function advanceSelection() { generation += 1; }

  function captureSelection(): SelectionOwner | null {
    return currentSession
      ? Object.freeze({ id: currentSession.id, host: currentSession.host || null, generation })
      : null;
  }

  function ownsSelection(owner: SelectionOwner | null | undefined) {
    return !!owner && !!currentSession && owner.id === currentSession.id
      && owner.host === (currentSession.host || null) && owner.generation === generation;
  }

  return {
    get sessions(): SessionLists { return sessions; },
    get currentSession(): SessionEntry | null { return currentSession; },
    get selectionGeneration() { return generation; },
    findSession, sessionHostId, setSessionLists, setCurrentSession, ensureSession, noteAnswer, isUnlisted,
    patchSession, patchSessionActivity, mergeCurrentSession, advanceSelection,
    captureSelection, ownsSelection,
  };
}

export type SessionState = ReturnType<typeof createSessionState>;
