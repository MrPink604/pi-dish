import { readJson, type ApiRequest, type HostTarget } from './api-client';
import { record } from '../core/helper-values';
import { REVIEW_CLIENT_HEADER, REVIEW_CLIENT_VALUE } from './review-deck-data';

/** A session's draft as its host stores it; `rev` is '' while none is stored. */
export interface RemoteDraft { readonly text: string; readonly rev: string; readonly updatedAt: number | null }
export interface DraftSyncPorts {
  request: ApiRequest;
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  /** Where an owner's draft syncs; null keeps it on this device (no session yet, private, or an older host). */
  target(owner: string): { host: HostTarget; sessionId: string } | null;
  /** The owner's current draft, attachment tokens removed and trimmed: attachments stay on the device. */
  local(owner: string): string;
  visible(): string | null;
  /** Puts another device's draft in place of the owner's, on screen or not. */
  replace(owner: string, text: string): void;
  offer(text: string, actions: readonly { label: string; run(): void }[]): number;
  hideOffer(id: number): void;
  /** Whether that offer is still on screen (another note can replace it). */
  offerShown(id: number): boolean;
}
export interface DraftSync {
  load(owner: string | null): Promise<void>;
  schedule(owner: string): void;
  flush(): void;
  dispose(): void;
}

const SAVE_DELAY_MS = 1200;
const META_PREFIX = 'pi-dish-draft-sync-';
const HEADERS = { 'Content-Type': 'application/json', [REVIEW_CLIENT_HEADER]: REVIEW_CLIENT_VALUE };

export function decodeRemoteDraft(value: unknown): RemoteDraft | null {
  if (!record(value) || typeof value.text !== 'string' || typeof value.rev !== 'string') return null;
  return { text: value.text, rev: value.rev, updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : null };
}

/**
 * Last write wins under a revision: each save names the revision this device last saw, and a host holding another
 * one answers 409 with it. Another device's draft replaces this one silently only when this device has nothing of
 * its own since that revision; otherwise the composer note offers it and typed text is never overwritten. One queue
 * per owner keeps loads and saves in order, so a device never conflicts with its own earlier save.
 */
export function createDraftSync(ports: DraftSyncPorts): DraftSync {
  const timers = new Map<string, ReturnType<typeof setTimeout>>(), queues = new Map<string, Promise<void>>();
  let offered: { owner: string; id: number } | null = null, disposed = false;
  function synced(owner: string): RemoteDraft {
    try { return decodeRemoteDraft(JSON.parse(ports.storage.getItem(META_PREFIX + owner) || 'null')) ?? { text: '', rev: '', updatedAt: null }; }
    catch { return { text: '', rev: '', updatedAt: null }; }
  }
  function remember(owner: string, draft: RemoteDraft) {
    try {
      if (draft.rev) ports.storage.setItem(META_PREFIX + owner, JSON.stringify({ text: draft.text, rev: draft.rev }));
      else ports.storage.removeItem(META_PREFIX + owner);
    } catch {}
  }
  function retireOffer() { if (offered) ports.hideOffer(offered.id); offered = null; }
  function enqueue(owner: string, task: () => Promise<void>) {
    const next = (queues.get(owner) ?? Promise.resolve()).then(task).catch(() => {});
    queues.set(owner, next);
    void next.then(() => { if (queues.get(owner) === next) queues.delete(owner); });
    return next;
  }
  function reconcile(owner: string, server: RemoteDraft) {
    const base = synced(owner), local = ports.local(owner);
    if (server.rev === base.rev) { if (local !== base.text) schedule(owner); return; }
    if (local === server.text) { remember(owner, server); return; }
    if (local === base.text || !local) { remember(owner, server); ports.replace(owner, server.text); return; }
    // Cleared or sent elsewhere while this device has text of its own: keep it, as the newer draft.
    if (!server.text) { remember(owner, server); schedule(owner); return; }
    if (ports.visible() !== owner) return;
    retireOffer();
    const at = server.updatedAt ? ` at ${new Date(server.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '';
    const id = ports.offer(`A newer draft was saved from another device${at}.`, [
      { label: 'Use it', run: () => { offered = null; remember(owner, server); ports.replace(owner, server.text); } },
      { label: 'Keep mine', run: () => { offered = null; remember(owner, server); void save(owner); } },
    ]);
    offered = id ? { owner, id } : null;
  }
  async function put(owner: string, keepalive: boolean) {
    const target = ports.target(owner);
    if (disposed || !target || (offered?.owner === owner && ports.offerShown(offered.id))) return;
    const base = synced(owner), text = ports.local(owner);
    if (text === base.text) return;
    const response = await ports.request(target.host, `/api/sessions/${encodeURIComponent(target.sessionId)}/draft`,
      { method: 'PUT', headers: HEADERS, body: JSON.stringify({ text, baseRev: base.rev }), keepalive });
    const body = await readJson(response);
    if (response.ok) { const saved = decodeRemoteDraft(body); if (saved) remember(owner, saved); }
    else if (response.status === 409 && record(body) && body.conflict === true) {
      const current = decodeRemoteDraft(body.draft);
      if (current) reconcile(owner, current);
    }
  }
  function save(owner: string, keepalive = false) {
    clearTimeout(timers.get(owner));
    timers.delete(owner);
    return enqueue(owner, () => put(owner, keepalive));
  }
  function schedule(owner: string) {
    if (disposed || !ports.target(owner)) return;
    clearTimeout(timers.get(owner));
    timers.set(owner, setTimeout(() => { timers.delete(owner); void save(owner); }, SAVE_DELAY_MS));
  }
  /** Reads the host's draft for an owner just shown (or shown again) and reconciles it with this device's. */
  function load(owner: string | null) {
    if (offered && offered.owner !== owner) retireOffer();
    const target = owner ? ports.target(owner) : null;
    if (disposed || !owner || !target) return Promise.resolve();
    return enqueue(owner, async () => {
      const response = await ports.request(target.host, `/api/sessions/${encodeURIComponent(target.sessionId)}/draft`, { headers: HEADERS });
      const draft = response.ok ? decodeRemoteDraft(await readJson(response)) : null;
      if (draft && !disposed) reconcile(owner, draft);
    });
  }
  return {
    load, schedule,
    /** Sends every pending save now (page hide, same-window navigation). */
    flush() { for (const owner of [...timers.keys()]) void save(owner, true); },
    dispose() { disposed = true; for (const timer of timers.values()) clearTimeout(timer); timers.clear(); retireOffer(); },
  };
}
