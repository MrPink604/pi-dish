import type { ComposerAttachment } from './composer-images';
import { createComposerImages } from './composer-images';
import { decodeDraftRefs, insertTokensAtSelection, removeTokensFromText, rewriteTokensInText } from './composer-refs';
import { createDraftSync, type DraftSyncPorts } from './composer-draft-sync';
import { pushPromptHistory } from './helper-format';
export function mergeComposerText(existing: string, restored: string) { const current = existing.trim(); return !current || current === restored ? restored : `${existing}\n\n${restored}`; }
const HISTORY_PREFIX = 'pi-dish-history-', HISTORY_LIMIT = 50;
const DRAFT_REFS_PREFIX = 'pi-dish-draft-refs-';
export function promptHistoryOwner(storageKey: string | null) { return storageKey && storageKey.length > HISTORY_PREFIX.length && storageKey.startsWith(HISTORY_PREFIX) ? storageKey.slice(HISTORY_PREFIX.length) : null; }
export function decodePromptHistory(raw: string | null): string[] {
  try { const value: unknown = JSON.parse(raw || '[]'); return Array.isArray(value) ? value.filter((value: unknown): value is string => typeof value === 'string').slice(-HISTORY_LIMIT) : []; } catch { return []; }
}
/** Every non-empty sent-prompt history stored on this device, prompts oldest first. */
export function storedPromptHistories(storage: Pick<Storage, 'length' | 'key' | 'getItem'>) {
  const rows: { owner: string; prompts: string[] }[] = [];
  try {
    for (let i = 0; i < storage.length; i++) {
      const owner = promptHistoryOwner(storage.key(i)); if (!owner) continue;
      const prompts = decodePromptHistory(storage.getItem(HISTORY_PREFIX + owner)); if (prompts.length) rows.push({ owner, prompts });
    }
  } catch {}
  return rows;
}
export function createComposerDrafts(options: {
  document: Document; storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>; keyForSession: (id: string) => string;
  currentSessionId: () => string | null; autosize: (input: HTMLTextAreaElement) => void; status: (text: string, type?: string) => void;
  isBotTarget?: (owner: string) => boolean; historyChanged?: () => void; attachmentsChanged?: () => void; showNote?: (text: string) => void;
  /** Syncs drafts with the session's host; omitted, drafts stay on this device. */
  remote?: Pick<DraftSyncPorts, 'request' | 'target' | 'offer' | 'hideOffer' | 'offerShown'>;
}) {
  const { document, storage } = options;
  let key: string | null = null, dirty = false, waitPending = false, history: string[] = [], historyIndex = -1, historyStash = '', timer: ReturnType<typeof setTimeout> | null = null, generation = 0, disposed = false;
  const input = () => document.getElementById('promptInput') as HTMLTextAreaElement;
  /** The text this tab last showed or committed per owner: what a switch, flush or sync uses, never a storage read-back. */
  const snapshots = new Map<string, string>();
  /** Owners whose shown text came from this device's storage at load, with no input-event edit since: never uploaded. */
  const cached = new Set<string>();
  /** The composer's own text: a history preview is not the draft until an input event commits it. */
  const committed = () => historyIndex === -1 ? input().value : historyStash;
  function ownerKey(id: string) { return id.startsWith('spawn:') || id.includes(' ') ? id : options.keyForSession(id); }
  function draftKey(id: string) { return 'pi-dish-draft-' + ownerKey(id); }
  function draftRefsKey(id: string) { return DRAFT_REFS_PREFIX + ownerKey(id); }
  function historyKey(id: string) { return HISTORY_PREFIX + ownerKey(id); }
  function read(name: string) { try { return storage.getItem(name) || ''; } catch { return ''; } }
  function readHistory(id: string): string[] { return decodePromptHistory(read(historyKey(id))); }
  function writeRefs(id: string | null | undefined, tokens: readonly string[]) {
    if (disposed || !id) return;
    const unique = [...new Set(tokens.filter(token => token.length > 0))];
    try {
      if (unique.length) storage.setItem(draftRefsKey(id), JSON.stringify(unique));
      else storage.removeItem(draftRefsKey(id));
    } catch {}
  }
  function changed() { if (!disposed) options.historyChanged?.(); }
  function cancelTimer() { if (timer !== null) clearTimeout(timer); timer = null; }
  function write(id: string | null | undefined, value: string) {
    if (disposed || !id) return; const owner = ownerKey(id);
    try { if (value.trim()) storage.setItem(draftKey(owner), value); else storage.removeItem(draftKey(owner)); } catch {}
    snapshots.set(owner, value);
    writeRefs(owner, images.tokens(owner));
    sync?.changed(owner);
  }
  function syncSendDisabled() {
    if (disposed) return;
    const preparing = !!key && images.isPreparing(key);
    const btnSend = document.getElementById('btnSend') as HTMLButtonElement | null;
    if (btnSend) {
      btnSend.disabled = waitPending || preparing;
      btnSend.title = waitPending ? 'Available when connected'
        : preparing ? 'Preparing attachments…' : 'Send';
    }
    const btnSteer = document.getElementById('btnSteer') as HTMLButtonElement | null;
    if (btnSteer) {
      btnSteer.disabled = preparing;
      btnSteer.title = preparing ? 'Preparing attachments…' : 'Steer current turn (Ctrl+Enter)';
    }
    const btnFollowUp = document.getElementById('btnFollowUp') as HTMLButtonElement | null;
    if (btnFollowUp) {
      btnFollowUp.disabled = preparing;
      btnFollowUp.title = preparing ? 'Preparing attachments…' : 'Queue follow-up after this turn';
    }
  }
  function insertTokensIntoInput(el: HTMLTextAreaElement, tokens: readonly string[]) {
    const result = insertTokensAtSelection(el.value, el.selectionStart, el.selectionEnd, tokens);
    if (document.activeElement === el && typeof document.execCommand === 'function') {
      el.setSelectionRange(result.start, result.end);
      try { document.execCommand('insertText', false, result.inserted); } catch {}
    }
    if (el.value !== result.value) {
      el.value = result.value;
      try { el.setSelectionRange(result.caret, result.caret); } catch {}
    }
    options.autosize(el);
  }
  const images = createComposerImages({
    document, owner: () => key, isBotTarget: options.isBotTarget, status: options.status,
    onAdded(owner, tokens) {
      if (disposed || !tokens.length) return;
      if (key === owner) {
        const el = input();
        if (el) {
          insertTokensIntoInput(el, tokens);
          historyIndex = -1; cancelTimer(); dirty = false;
          write(owner, el.value);
          return;
        }
      } else {
        const saved = snapshots.get(owner) ?? read(draftKey(owner));
        const result = insertTokensAtSelection(saved, saved.length, saved.length, tokens);
        write(owner, result.value);
        return;
      }
      writeRefs(owner, images.tokens(owner));
    },
    onRemoved(owner, token) {
      if (disposed) return;
      if (token && key === owner) {
        const el = input();
        if (el) {
          const result = removeTokensFromText(el.value, [token], el.selectionStart ?? el.value.length);
          if (result.removed > 0) {
            el.value = result.value;
            try { el.setSelectionRange(result.caret, result.caret); } catch {}
            options.autosize(el);
          }
          cancelTimer(); dirty = false;
          write(owner, el.value);
          return;
        }
      } else if (token) {
        const saved = snapshots.get(owner) ?? read(draftKey(owner));
        const result = removeTokensFromText(saved, [token]);
        write(owner, result.value);
        return;
      }
      writeRefs(owner, images.tokens(owner));
    },
    onStateChanged(owner) {
      if (disposed) return;
      writeRefs(owner, images.tokens(owner));
      syncSendDisabled();
      options.attachmentsChanged?.();
    },
  });
  const sync = options.remote ? createDraftSync({
    ...options.remote, storage, visible: () => key,
    text: owner => { const text = snapshots.get(owner); return text === undefined ? null : removeTokensFromText(text, images.tokens(owner)).value; },
    cached: owner => cached.has(owner),
    pending: owner => (key === owner && dirty) || images.stored(owner).length > 0 || images.isPreparing(owner),
    replace(owner, text) {
      cached.delete(owner); write(owner, text);
      if (key !== owner) return;
      cancelTimer(); dirty = false; historyIndex = -1; historyStash = ''; const el = input(); el.value = text; options.autosize(el);
    },
  }) : null;
  function stash() {
    cancelTimer(); generation++; if (!key) return;
    if (dirty) write(key, committed()); key = null; dirty = false; images.render(); syncSendDisabled(); changed();
  }
  function clear() {
    cancelTimer(); generation++;
    if (key) { images.discard(key); try { storage.removeItem(draftRefsKey(key)); } catch {} }
    key = null; dirty = false; input().value = ''; input().style.height = ''; images.render(); syncSendDisabled(); changed();
  }
  function waiting(value: boolean) {
    waitPending = value;
    input().placeholder = value ? 'Draft a message…' : 'Message the agent';
    syncSendDisabled();
  }
  function flush() {
    if (disposed) return;
    if (key && dirty) { cancelTimer(); write(key, committed()); dirty = false; }
    sync?.flush();
  }
  function saveSoon() {
    if (disposed) return; cancelTimer(); const owner = key, version = generation; dirty = true; if (owner) cached.delete(owner);
    timer = setTimeout(() => { timer = null; if (disposed || !owner || key !== owner || generation !== version) return; write(owner, committed()); dirty = false; }, 300);
  }
  function clearDraft(id: string | null = key) {
    if (disposed || !id) return; const owner = ownerKey(id);
    if (key === owner) { cancelTimer(); dirty = false; }
    try { storage.removeItem(draftKey(owner)); storage.removeItem(draftRefsKey(owner)); } catch {}
    // An explicit clear (a send): the one way this tab's empty text reaches the host.
    snapshots.set(owner, ''); cached.delete(owner);
    sync?.changed(owner);
  }
  function restore(id: string | null = options.currentSessionId()) {
    if (disposed || !id) return; const owner = ownerKey(id);
    if (key && dirty) write(key, committed()); cancelTimer(); key = owner; dirty = false; generation++;
    // Persisted refs belong to the persisted text: an in-memory snapshot keeps its literal text.
    const snapshot = snapshots.get(owner);
    let draft = snapshot ?? read(draftKey(owner));
    if (snapshot === undefined && draft.trim()) cached.add(owner);
    const savedRefs = snapshot === undefined ? decodeDraftRefs(read(draftRefsKey(owner))) : [];
    if (!images.stored(owner).length && !images.isPreparing(owner) && savedRefs.length) {
      draft = removeTokensFromText(draft, savedRefs).value;
      write(owner, draft);
      options.showNote?.('Attachments were cleared on reload; re-attach if needed.');
    }
    input().value = draft; snapshots.set(owner, draft); images.render(); syncSendDisabled(); options.autosize(input()); historyIndex = -1; historyStash = ''; history = readHistory(owner); changed();
    void sync?.load(owner);
  }
  function record(message: string, id: string | null = key, opts?: { replaceLast?: string }): boolean {
    if (disposed || !id) return false; const owner = ownerKey(id);
    const currentHistory = key === owner ? history : readHistory(owner);
    const base = opts?.replaceLast && currentHistory.at(-1) === opts.replaceLast
      ? currentHistory.slice(0, -1)
      : currentHistory;
    const trimmed = message.trim();
    const inserted = !!trimmed && base.at(-1) !== trimmed;
    const next = pushPromptHistory(base, message, HISTORY_LIMIT);
    if (key === owner) { history = next; historyIndex = -1; }
    try { storage.setItem(historyKey(owner), JSON.stringify(next)); } catch {}
    changed();
    return inserted;
  }
  function unrecord(expectedLast: string, id: string | null = key) {
    if (disposed || !id || !expectedLast) return; const owner = ownerKey(id);
    const currentHistory = key === owner ? history : readHistory(owner);
    if (currentHistory.at(-1) !== expectedLast) return;
    const next = currentHistory.slice(0, -1);
    if (key === owner) { history = next; historyIndex = -1; }
    try { if (next.length) storage.setItem(historyKey(owner), JSON.stringify(next)); else storage.removeItem(historyKey(owner)); } catch {}
    changed();
  }
  /** Sent prompts of one owner, oldest first; the visible owner reads its live list. */
  function prompts(id: string | null = key) { if (disposed || !id) return []; const owner = ownerKey(id); return key === owner ? [...history] : readHistory(owner); }
  function clearHistory(id: string) {
    if (disposed || !id) return; const owner = ownerKey(id);
    if (key === owner) { history = []; historyIndex = -1; historyStash = ''; }
    try { storage.removeItem(historyKey(owner)); } catch {}
    changed();
  }
  function migrate(from: string, to: string) {
    if (disposed) return; from = ownerKey(from); to = ownerKey(to); if (from === to) return;
    if (key === from && dirty) { cancelTimer(); write(from, committed()); dirty = false; }
    const rawSource = snapshots.get(from) ?? read(draftKey(from)), destination = snapshots.get(to) ?? read(draftKey(to));
    snapshots.delete(from);
    const fromRefs = decodeDraftRefs(read(draftRefsKey(from))), toRefs = decodeDraftRefs(read(draftRefsKey(to)));
    try { storage.removeItem(draftKey(from)); storage.removeItem(draftRefsKey(from)); } catch {}
    const remapped = images.migrate(from, to);
    const source = rawSource && remapped.size ? rewriteTokensInText(rawSource, remapped).value : rawSource;
    if (source) {
      const merged = mergeComposerText(key === to ? input().value : destination, source); write(to, merged);
      if (key === to) { input().value = merged; dirty = false; options.autosize(input()); }
    }
    const liveTokens = images.tokens(to);
    writeRefs(to, liveTokens.length ? liveTokens : [...toRefs, ...fromRefs]);
  }
  function restorePayload(id: string, message: string, attachments: readonly ComposerAttachment[] | null) {
    if (disposed || !id) return; const owner = ownerKey(id);
    let restored = message;
    if (attachments?.length) {
      const { remapped } = images.append(owner, attachments);
      if (restored && remapped.size) restored = rewriteTokensInText(restored, remapped).value;
    }
    const saved = snapshots.get(owner) ?? read(draftKey(owner));
    write(owner, restored ? mergeComposerText(saved, restored) : saved);
    if (key === owner && restored) { input().value = mergeComposerText(input().value, restored); input().dispatchEvent(new Event('input', { bubbles: true })); input().focus(); }
  }
  /** Hands text to an owner whose draft is empty (a branch's returned prompt); typing done meanwhile wins. */
  function writeIfEmpty(id: string, text: string) {
    if (disposed || !id) return; const owner = ownerKey(id);
    if (key === owner) {
      if (committed().trim()) return;
      cancelTimer(); dirty = false; historyIndex = -1; historyStash = '';
      input().value = text; options.autosize(input());
    } else if ((snapshots.get(owner) ?? read(draftKey(owner))).trim()) return;
    cached.delete(owner); write(owner, text);
  }
  function navigate(direction: number, target: HTMLTextAreaElement = input()) {
    if (disposed || !key || !history.length || target !== input()) return false;
    if (direction < 0) { if (historyIndex === -1) { historyStash = target.value; historyIndex = history.length - 1; } else if (historyIndex > 0) historyIndex--; else return true; }
    else { historyIndex++; if (historyIndex >= history.length) historyIndex = -1; }
    const value = historyIndex === -1 ? historyStash : history[historyIndex]!; target.value = value; target.setSelectionRange(value.length, value.length); options.autosize(target); return true;
  }
  return { images, ownerKey, draftKey, draftRefsKey, historyKey, write, writeIfEmpty, stash, flush, clear, waiting, saveSoon, clearDraft, restore, record, unrecord, prompts, clearHistory, migrate, restorePayload, navigate,
    exitHistory() { historyIndex = -1; }, get key() { return key; }, get historyIndex() { return historyIndex; },
    /** Reads the shown session's draft again (the page became visible). */
    refresh() { if (!disposed) void sync?.load(key); },
    /** A `storage` event from a sibling tab. */
    storageChanged(storageKey: string | null) { if (!disposed) sync?.storageChanged(storageKey); },
    dispose() { stash(); disposed = true; sync?.dispose(); images.dispose(); },
  };
}
