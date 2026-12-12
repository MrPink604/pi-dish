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
  /**
   * The text this tab last showed or committed for the owner, never read back from storage, with this tab's staged
   * attachment tokens removed (attachments stay on the device); null when it has none.
   */
  text(owner: string): string | null;
  /**
   * The owner's text came from this device's storage at load and has no input-event edit since: it is never
   * uploaded. The host's draft replaces it unless typing or attachments are pending and, when the host has none,
   * only if this device's save had reached the host (it was sent or cleared elsewhere, not a never-synced draft).
   */
  cached(owner: string): boolean;
  /** Typing not yet committed, or attachments staged or preparing: local work another device's draft must not replace silently. */
  pending(owner: string): boolean;
  visible(): string | null;
  /** Puts another device's draft in place of the owner's; staged attachments stay staged. */
  replace(owner: string, text: string): void;
  offer(text: string, actions: readonly { label: string; run(): void }[]): number;
  hideOffer(id: number): void;
  /** Whether that offer is still on screen (another note can replace it). */
  offerShown(id: number): boolean;
}
export interface DraftSync {
  /** Records committed text for an owner and saves it soon. */
  changed(owner: string): void;
  load(owner: string | null): Promise<void>;
  /** A `storage` event: another tab saved a draft, so the shown one is read again. */
  storageChanged(key: string | null): void;
  flush(): void;
  dispose(): void;
}

const SAVE_DELAY_MS = 1200;
/** Written after each save so sibling tabs reconcile, and set while this device's copy is stored on the host; never a baseline. */
const SAVED_PREFIX = 'pi-dish-draft-saved-';
const HEADERS = { 'Content-Type': 'application/json', [REVIEW_CLIENT_HEADER]: REVIEW_CLIENT_VALUE };

export function decodeRemoteDraft(value: unknown): RemoteDraft | null {
  if (!record(value) || typeof value.text !== 'string' || typeof value.rev !== 'string') return null;
  return { text: value.text, rev: value.rev, updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : null };
}

/**
 * Last write wins under a revision. Each tab keeps, in memory, the revision and text it adopted for an owner (its
 * baseline); a save names that revision, and a host holding another one answers 409 with it. Another device's
 * draft replaces this tab's silently only when the tab has done nothing since its baseline (or, before one exists,
 * shows nothing at all); otherwise the composer note offers it. A save is sent only from text this tab committed and
 * only against a baseline it loaded, so neither a storage miss nor a sibling tab's revision can clear the host's
 * draft. One queue per owner keeps loads and saves in order.
 */
export function createDraftSync(ports: DraftSyncPorts): DraftSync {
  const timers = new Map<string, ReturnType<typeof setTimeout>>(), queues = new Map<string, Promise<void>>();
  const baselines = new Map<string, RemoteDraft>();
  let offered: { owner: string; rev: string; id: number } | null = null, disposed = false;
  function retireOffer() { if (offered) ports.hideOffer(offered.id); offered = null; }
  /** This tab's text; whitespace-only reads as empty. */
  function local(owner: string): string | null {
    const text = ports.text(owner);
    return text === null ? null : text.trim() ? text : '';
  }
  function enqueue(owner: string, task: () => Promise<void>) {
    const next = (queues.get(owner) ?? Promise.resolve()).then(task).catch(() => {});
    queues.set(owner, next);
    void next.then(() => { if (queues.get(owner) === next) queues.delete(owner); });
    return next;
  }
  function adopt(owner: string, server: RemoteDraft) {
    baselines.set(owner, server);
    if (offered?.owner === owner) retireOffer();
  }
  function reconcile(owner: string, server: RemoteDraft) {
    if (offered?.owner === owner && offered.rev !== server.rev) retireOffer();
    const text = local(owner), base = baselines.get(owner);
    if (text === null) return;
    if (ports.cached(owner)) {
      let reachedHost = false;
      try { reachedHost = !!ports.storage.getItem(SAVED_PREFIX + owner); } catch {}
      if (!ports.pending(owner) && (server.rev || reachedHost)) { adopt(owner, server); if (text !== server.text) ports.replace(owner, server.text); }
      return;
    }
    if (base && server.rev === base.rev) { if (text !== base.text) schedule(owner); return; }
    if (text === server.text) { adopt(owner, server); return; }
    const untouched = !ports.pending(owner) && (base ? text === base.text : !text);
    if (untouched) { adopt(owner, server); ports.replace(owner, server.text); return; }
    // Nothing stored, or cleared/sent elsewhere, while this tab has text of its own: its text becomes the draft.
    if (!server.rev) { adopt(owner, server); schedule(owner); return; }
    if (ports.visible() !== owner || offered?.rev === server.rev) return;
    retireOffer();
    const at = server.updatedAt ? ` at ${new Date(server.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '';
    const id = ports.offer(`A newer draft was saved from another device${at}.`, [
      { label: 'Use newer draft', run: () => { offered = null; baselines.set(owner, server); ports.replace(owner, server.text); } },
      { label: 'Keep mine', run: () => { offered = null; baselines.set(owner, server); void save(owner); } },
    ]);
    offered = id ? { owner, rev: server.rev, id } : null;
  }
  const path = (sessionId: string) => `/api/sessions/${encodeURIComponent(sessionId)}/draft`;
  async function fetchAndReconcile(owner: string, target: { host: HostTarget; sessionId: string }) {
    const response = await ports.request(target.host, path(target.sessionId), { headers: HEADERS });
    const draft = response.ok ? decodeRemoteDraft(await readJson(response)) : null;
    if (draft && !disposed) reconcile(owner, draft);
  }
  async function put(owner: string, keepalive: boolean) {
    const target = ports.target(owner);
    if (disposed || !target || ports.cached(owner) || (offered?.owner === owner && ports.offerShown(offered.id))) return;
    const base = baselines.get(owner);
    // No revision seen in this tab yet: read it first; reconciling saves if this tab's text is newer.
    if (!base) { await fetchAndReconcile(owner, target); return; }
    const text = local(owner);
    if (text === null || text === base.text) return;
    const response = await ports.request(target.host, path(target.sessionId),
      { method: 'PUT', headers: HEADERS, body: JSON.stringify({ text, baseRev: base.rev }), keepalive });
    const body = await readJson(response);
    if (response.ok) {
      const saved = decodeRemoteDraft(body);
      if (!saved) return;
      baselines.set(owner, saved);
      try {
        if (saved.rev) ports.storage.setItem(SAVED_PREFIX + owner, saved.rev);
        else ports.storage.removeItem(SAVED_PREFIX + owner);
      } catch {}
    } else if (response.status === 409 && record(body) && body.conflict === true) {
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
  /** Reads the host's draft for an owner just shown (or shown again) and reconciles it with this tab's. */
  function load(owner: string | null) {
    if (offered && offered.owner !== owner) retireOffer();
    const target = owner ? ports.target(owner) : null;
    if (disposed || !owner || !target) return Promise.resolve();
    return enqueue(owner, () => fetchAndReconcile(owner, target));
  }
  return {
    changed: schedule, load,
    storageChanged(key) {
      const owner = ports.visible();
      if (owner && key === SAVED_PREFIX + owner) void load(owner);
    },
    /** Sends every pending save now (page hide, same-window navigation). */
    flush() { for (const owner of [...timers.keys()]) void save(owner, true); },
    dispose() { disposed = true; for (const timer of timers.values()) clearTimeout(timer); timers.clear(); retireOffer(); },
  };
}
