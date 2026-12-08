import { ApiHttpError, type HostEndpoint, type RequestOptions } from './api-client';
import type { SessionList } from '../core/session-api';
import { hostKeyOf } from './host-connections';
import type { ConnectionHost, HostConnectionEvent } from './host-connections';
import type { SessionEntry, SessionLists } from './session-state';
import { sessionEntryFromRow } from './session-state';

export type SessionHost = Readonly<HostEndpoint & Pick<ConnectionHost, 'key' | 'hostId' | 'self'>>;
export interface HostSessionLoaderOptions {
  requestList: (host: SessionHost, path: string, options: RequestOptions) => Promise<SessionList>;
  currentSequence: () => number;
  stripHostQuery: (query: string | undefined) => string;
  onConnection: (host: SessionHost, event: HostConnectionEvent) => void;
  onIndexing: () => void;
  beforePublish: (host: SessionHost, lists: SessionLists, wireQuery: string) => void;
  /** The host's own fresh answer (never a cached replay), stamped at its request's start: the sessions it named, and whether it is its complete catalog. */
  onAnswer: (host: SessionHost, ids: readonly string[], complete: boolean, startedAt: number) => void;
  onPublish: (query?: string) => void;
  onError: (host: SessionHost, error: unknown) => void;
  /** Fired when an active-only poll notices a previously live session left `active` while history is cached. */
  onActiveClosed?: (host: SessionHost) => void;
}

interface RequestOwner { sequence: number; query: string }
interface Inflight {
  host: SessionHost;
  owner: RequestOwner;
  promise: Promise<void>;
  wireQuery: string;
  withPrevious: boolean;
}

/** A fresh row over its cached copy: a public row omits `private`, so it never keeps a cached `true`. */
function overlay(cached: SessionEntry, fresh: SessionEntry): SessionEntry {
  const merged: { -readonly [K in keyof SessionEntry]: SessionEntry[K] } = { ...cached, ...fresh };
  if (fresh.private === undefined) delete merged.private;
  return merged;
}

/** An active-only poll refreshes live children without losing historical rows. */
export function mergeLiveSubagents(previous: readonly SessionEntry[], children?: readonly SessionEntry[]): readonly SessionEntry[] {
  const fresh = new Map((children || []).map(session => [session.id, session]));
  const merged = (previous || []).map(session => {
    const live = fresh.get(session.id);
    if (live) { fresh.delete(session.id); return overlay(session, live); }
    return session.subagentLive ? { ...session, subagentLive: false } : session;
  });
  for (const session of fresh.values()) merged.push(session);
  return merged;
}

/** Preserve advisory family hints until a full historical scan can resolve them. */
function mergeActiveHints(active: readonly SessionEntry[], previousActive: readonly SessionEntry[]): readonly SessionEntry[] {
  const prior = new Map(previousActive.map(session => [session.id, session]));
  return active.map(session => {
    const old = prior.get(session.id);
    if (!old) return session;
    const preserveParent = !session.parentId && old.parentId;
    const preserveFamily = !session.familyParentId && old.familyParentId;
    return preserveParent || preserveFamily
      ? {
          ...session,
          ...(preserveParent ? { parentId: old.parentId, parentSource: old.parentSource } : {}),
          ...(preserveFamily ? { familyParentId: old.familyParentId } : {}),
        }
      : session;
  });
}

/** Per-host requests and cached rows; the app owns fan-out and view effects. */
export function createHostSessionLoader(options: HostSessionLoaderOptions) {
  const caches = new Map<string, SessionLists>();
  const owners = new Map<string, RequestOwner>();
  const inflight = new Map<string, Inflight>();
  const indexing = new Map<string, boolean>();
  const historyLoadedAt = new Map<string, number>();

  function load(host: SessionHost, query: string | undefined, withPrevious: boolean, sequence: number): Promise<void> {
    // Capture identity and routing before the first await, including callers
    // whose catalog entry is later relabelled, identified or edited.
    const target = Object.freeze({ ...host });
    const key = hostKeyOf(target);
    const wireQuery = options.stripHostQuery(query);
    const pending = inflight.get(key);
    if (pending && pending.wireQuery === wireQuery && pending.withPrevious === withPrevious
        && pending.host.base === target.base && pending.host.token === target.token
        && pending.host.hostId === target.hostId) {
      // The newest fan-out adopts this request. Replacing its owner would
      // invalidate the very response the joiner is waiting to publish.
      pending.owner.sequence = sequence;
      pending.owner.query = query || '';
      return pending.promise;
    }
    const owner = { sequence, query: query || '' };
    owners.set(key, owner);
    const promise = run(target, key, wireQuery, withPrevious, owner).finally(() => {
      if (inflight.get(key)?.promise === promise) inflight.delete(key);
    });
    inflight.set(key, { host: target, owner, promise, wireQuery, withPrevious });
    return promise;
  }

  async function run(host: SessionHost, key: string, wireQuery: string, withPrevious: boolean, owner: RequestOwner): Promise<void> {
    const startedAt = Date.now();
    try {
      const params = new URLSearchParams();
      if (wireQuery) params.set('q', wireQuery);
      if (!withPrevious) params.set('active', '1');
      params.set('view', 'client');
      const data = await options.requestList(host, '/api/sessions?' + params.toString(), { timeoutMs: 20000 });
      // Object identity survives counter reuse after a host is removed and
      // re-added. Retired requests cannot overwrite a newer observation.
      if (owners.get(key) !== owner) return;
      options.onConnection(host, 'success');
      if (owner.sequence !== options.currentSequence()) return;
      const cached = caches.get(key) || { active: [], previous: [] };
      if (withPrevious) {
        indexing.set(key, !!data.indexing);
        if (data.indexing) options.onIndexing();
      }
      const active = data.active.map(sessionEntryFromRow);
      let nextPrevious: readonly SessionEntry[];
      let activeClosed = false;
      if (withPrevious) {
        nextPrevious = data.previous.map(sessionEntryFromRow);
        if (!wireQuery && !data.indexing) historyLoadedAt.set(key, startedAt);
        else historyLoadedAt.delete(key);
      } else {
        if (wireQuery) historyLoadedAt.delete(key);
        nextPrevious = mergeLiveSubagents(cached.previous, data.children?.map(sessionEntryFromRow));
        if (data.previous?.length) {
          const bridges = new Map(data.previous.map(raw => {
            const row = sessionEntryFromRow(raw);
            return [row.id, row];
          }));
          const updated = nextPrevious.map(session => {
            const bridge = bridges.get(session.id);
            if (!bridge) return session;
            bridges.delete(session.id);
            return overlay(session, bridge);
          });
          for (const bridge of bridges.values()) updated.push(bridge);
          nextPrevious = updated;
        }
        // A resumed bridge moves into `active`; drop its stale closed copy so search doesn't duplicate it.
        const activeIds = new Set(active.map(session => session.id));
        if (activeIds.size) nextPrevious = nextPrevious.filter(session => !activeIds.has(session.id));
        activeClosed = !wireQuery && historyLoadedAt.has(key)
          && cached.active.some(session => !activeIds.has(session.id));
      }
      const next: SessionLists = {
        active: withPrevious ? active : mergeActiveHints(active, cached.active),
        previous: nextPrevious,
      };
      // Unread bookkeeping must finish before the state writer renders rows.
      options.beforePublish(host, next, wireQuery);
      // Complete: every session, unfiltered, with the index caught up and nothing cut off.
      options.onAnswer(host, [...data.active, ...data.previous ?? [], ...data.children ?? []].map(row => row.id),
        withPrevious && !wireQuery && !data.indexing && !data.discoveryTruncated, startedAt);
      caches.set(key, next);
      options.onPublish(owner.query);
      if (activeClosed) options.onActiveClosed?.(host);
    } catch (error) {
      if (owners.get(key) !== owner) return;
      if (error instanceof ApiHttpError && error.status === 401) {
        historyLoadedAt.delete(key);
        options.onConnection(host, 'blocked');
        options.onPublish();
        return;
      }
      options.onConnection(host, { type: 'failure', error });
      options.onError(host, error);
      // Existing cached rows remain available, including peers that failed.
      if (owner.sequence === options.currentSequence()) options.onPublish();
    }
  }

  function getCache(host: SessionHost): SessionLists | undefined { return caches.get(hostKeyOf(host)); }
  /** Borrow state-owned rows so acknowledged patches survive failed/partial replay. */
  function retainPublished(host: SessionHost, lists: SessionLists): void { caches.set(hostKeyOf(host), lists); }
  function isIndexing(): boolean { return [...indexing.values()].some(Boolean); }
  function hasFreshHistory(host: SessionHost, maxAgeMs: number): boolean {
    const key = hostKeyOf(host);
    const loadedAt = historyLoadedAt.get(key);
    return loadedAt !== undefined && caches.has(key) && Date.now() - loadedAt < maxAgeMs;
  }
  function prune(liveKeys: ReadonlySet<string>): void {
    for (const map of [caches, owners, inflight, indexing, historyLoadedAt]) {
      for (const key of map.keys()) if (!liveKeys.has(key)) map.delete(key);
    }
  }

  return { load, getCache, retainPublished, isIndexing, hasFreshHistory, prune, retireRequests() { owners.clear(); inflight.clear(); } };
}
