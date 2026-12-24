import { ApiHttpError, errorMessage, sendJson, type ApiRequest } from './api-client';
import type { VaultAttachmentHint } from '../core/helper-refs';
import { record } from '../core/helper-values';
import { hostDisplayLabel } from './helper-identity';
import { canAttach, cleanSessionName, decodeVaultAttachment, decodeVaultOverview, vaultAllowSessionTarget, vaultCardsHtml, vaultOtherAttachmentsHtml, vaultPanelHtml, vaultRequestSession } from './vault-approvals-data';
import type { VaultAttachmentView, VaultListenerView, VaultOverviewView, VaultRequestView, VaultSessionLike } from './vault-approvals-data';
import { createVaultPicker, type VaultPickerController, type VaultPickerPick } from './vault-picker';
import { countLabel } from './helper-format';

const POLL_MS = 3000;
/** A host without the feature (404) or without a listener; check back rarely. */
const ABSENT_POLL_MS = 30000;

export interface VaultHostInfo { readonly hostId?: string | null; readonly self?: boolean; readonly base?: string; readonly name?: string | null; readonly label?: string | null }
export interface VaultApprovalsController {
  mount(): void;
  render(): void;
  togglePanel(anchor?: HTMLElement | null): void;
  closePanel(): void;
  isPanelOpen(): boolean;
  /** A vault notification was opened: show its session, or the panel when it has none. */
  open(requestId?: string | null): void;
  listener(): VaultListenerView | null;
  hintsFor(session: VaultSessionLike | null | undefined): readonly VaultAttachmentHint[];
  attachToSession(target: { readonly hostId: string; readonly sessionId: string; readonly sessionName?: string | null }, pick: VaultPickerPick, init?: { readonly timeoutMs?: number }): Promise<VaultAttachmentView>;
}

/**
 * Vault approvals live on the front-door host (the page's own origin), where
 * the listener runs. Cards dock in the requesting session's view; other views get a toast.
 */
export function createVaultApprovals(options: {
  document: Document; window: Window; request: ApiRequest; storage?: Pick<Storage, 'getItem' | 'setItem'>;
  sessions: () => readonly VaultSessionLike[];
  current: () => VaultSessionLike | null;
  selfHostId: () => string | null; host: (id: string | null | undefined) => VaultHostInfo | null;
  supportsHost: (hostId: string | null | undefined) => boolean;
  reveal: (id: string, host: string | null) => void;
  toast: (message: string, open: () => void) => void;
  onChanged?: () => void;
}): VaultApprovalsController {
  const { document, window } = options;
  let panel: HTMLElement | null = null, liveTop: HTMLElement | null = null, pickerHost: HTMLElement | null = null, liveBottom: HTMLElement | null = null;
  let picker: VaultPickerController | null = null, pickerKey: string | null = null, lastTopHtml = '', lastBottomHtml = '';
  let panelAnchor: HTMLElement | null = null, mutationSeq = 0;
  let view: VaultOverviewView | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let polling = false;
  let panelOpen = false;
  let notice = '';
  let seen = new Set<string>();
  let pendingOpen: string | null = null;
  const busy = new Set<string>();

  const sessionOf = (request: VaultRequestView) => vaultRequestSession(request, options.sessions());
  const sessionHostId = (session: Pick<VaultSessionLike, 'host'> | null | undefined) => session?.host || options.selfHostId() || null;
  const allowTargetOf = (request: VaultRequestView) => vaultAllowSessionTarget(request, options.sessions(), view?.listener, sessionHostId, options.supportsHost);
  const allowSessionIds = (requests: readonly VaultRequestView[]) => new Set(requests.filter(r => allowTargetOf(r) !== null).map(r => r.id));
  const dropPicker = () => { picker?.dispose(); picker = null; pickerKey = null; if (pickerHost) { pickerHost.replaceChildren(); pickerHost.hidden = true; } };
  const liveAttachments = (now = Date.now()) => (view?.attachments ?? []).filter(att => att.expiresAt === null || att.expiresAt > now);
  const forSession = (session: VaultSessionLike | null | undefined, now = Date.now()) => {
    if (!session || session.private === true) return [];
    const hostId = sessionHostId(session);
    return hostId ? liveAttachments(now).filter(att => att.sessionId === session.id && att.hostId === hostId) : [];
  };
  const updateHostLabel = (session: VaultSessionLike | null) => {
    const hostId = sessionHostId(session);
    if (!hostId || !options.supportsHost(hostId)) return hostDisplayLabel(options.host(hostId)) || session?.hostLabel || 'this host';
    return options.supportsHost(null) ? null : (hostDisplayLabel(options.host(null)) || 'this host');
  };

  function isCurrent(request: VaultRequestView): boolean {
    const session = sessionOf(request), current = options.current();
    return !!session && !!current && session.id === current.id && (session.host || null) === (current.host || null);
  }

  function reveal(request: VaultRequestView): boolean {
    const session = sessionOf(request);
    if (!session) return false;
    options.reveal(session.id, session.host || null);
    return true;
  }

  function positionPanel(): void {
    if (!panel) return;
    const r = panelAnchor?.id === 'btnComposerVault' && panelAnchor.isConnected && panelAnchor.offsetParent !== null
      ? (panelAnchor.closest('.composer-box') ?? panelAnchor).getBoundingClientRect() : null;
    const vv = window.visualViewport, vvTop = vv?.offsetTop ?? 0, vvHeight = vv?.height ?? window.innerHeight, vvBottom = vvTop + vvHeight;
    if (r && r.width > 0) {
      const mobile = window.innerWidth <= 768, anchorTop = Math.min(r.top, vvBottom), above = Math.round(anchorTop - vvTop - 16);
      panel.style.left = mobile ? '' : `${Math.max(16, Math.min(Math.round(r.left), window.innerWidth - 396))}px`;
      panel.style.right = mobile ? '' : 'auto';
      if (above < 120) {
        panel.style.top = `${Math.round(vvTop + 8)}px`; panel.style.bottom = 'auto';
        panel.style.maxHeight = `${Math.max(80, Math.round(vvHeight - 16))}px`;
      } else {
        panel.style.top = 'auto'; panel.style.bottom = `${Math.max(8, Math.round(window.innerHeight - anchorTop + 8))}px`;
        panel.style.maxHeight = `${Math.min(above, mobile ? 560 : 620)}px`;
      }
    } else {
      panel.style.top = ''; panel.style.bottom = ''; panel.style.left = ''; panel.style.right = '';
      panel.style.maxHeight = window.innerWidth <= 768 && vv ? `${Math.max(140, Math.round(vvHeight - 64))}px` : '';
    }
  }
  function focusPanelFallback(): void {
    const active = document.activeElement;
    if (active && active !== document.body) return;
    (liveTop?.querySelector<HTMLElement>('[data-vault-remove]:not(:disabled)')
      ?? (!pickerHost?.hidden ? pickerHost?.querySelector<HTMLElement>('.vault-search-input:not(:disabled)') : null)
      ?? liveTop?.querySelector<HTMLElement>('[data-vault-action="close"]'))?.focus();
  }
  function showPanel(open: boolean, restoreFocus = false): void {
    const prevAnchor = panelAnchor, active = document.activeElement;
    const free = !active || active === document.body || !!panel?.contains(active);
    panelOpen = open;
    notice = '';
    if (!open) { dropPicker(); lastTopHtml = ''; lastBottomHtml = ''; panelAnchor = null; }
    render();
    if (!open && restoreFocus && free) {
      const composerBtn = document.getElementById('btnComposerVault');
      const fallback = prevAnchor?.isConnected && prevAnchor.offsetParent !== null ? prevAnchor
        : composerBtn?.offsetParent !== null ? composerBtn : document.getElementById('btnVault');
      fallback?.focus();
    }
  }

  /** New pending requests outside the selected session raise one toast each. */
  function announce(): void {
    if (!view) return;
    const next = new Set(view.pending.map(request => request.id));
    for (const request of view.pending) {
      if (seen.has(request.id) || isCurrent(request)) continue;
      const who = request.sessionName || request.sessionRef || request.device;
      options.toast(`Vault approval: ${who} · ${request.item}`, () => { if (!reveal(request)) showPanel(true); });
    }
    seen = next;
  }

  function renderDock(): void {
    const mine = view?.pending.filter(isCurrent) ?? [];
    let dock = document.getElementById('vaultSessionDock');
    if (!mine.length) { dock?.remove(); return; }
    if (!dock) {
      const inputArea = document.querySelector('.input-area');
      if (!inputArea) return;
      dock = document.createElement('div');
      dock.id = 'vaultSessionDock';
      dock.className = 'vault-dock';
      dock.addEventListener('click', onClick);
      inputArea.insertBefore(dock, document.getElementById('attachmentStrip'));
    }
    dock.innerHTML = vaultCardsHtml(mine, { now: Date.now(), busy, inSession: true, allowSessionIds: allowSessionIds(mine) });
  }

  function render(): void {
    const now = Date.now();
    const button = document.getElementById('btnVault');
    const badge = document.getElementById('vaultBadge');
    const present = !!view && (!!view.listener || view.pending.length > 0 || view.grants.length > 0 || view.attachments.length > 0);
    if (button) {
      button.style.display = present ? '' : 'none';
      button.classList.toggle('vault-waiting', !!view?.pending.length);
    }
    if (badge) {
      const count = view?.pending.length || view?.grants.length || 0;
      badge.textContent = count ? String(count) : '';
      badge.style.display = count ? '' : 'none';
    }
    // Phone top-bar buttons: only while a request waits, like the Reviews button.
    const pending = view?.pending.length ?? 0;
    for (const phone of Array.from(document.querySelectorAll<HTMLElement>('[data-vault-button="waiting"]'))) {
      phone.hidden = pending === 0;
      phone.title = pending ? `${countLabel(pending, 'vault request')} waiting` : 'Vault approvals';
      const count = phone.querySelector('.vault-badge');
      if (count) count.textContent = pending ? String(pending) : '';
    }
    const current = options.current(), eligible = canAttach(current, view?.listener), mine = eligible ? forSession(current, now) : [];
    const label = mine.length ? `Vault: ${countLabel(mine.length, 'item')} attached` : 'Attach vault credentials', expanded = panelOpen ? 'true' : 'false';
    const vaultBtn = document.getElementById('btnComposerVault'), vaultCount = document.getElementById('composerVaultCount');
    if (vaultBtn) { vaultBtn.hidden = !eligible; vaultBtn.title = label; vaultBtn.setAttribute('aria-label', label); vaultBtn.setAttribute('aria-expanded', expanded); vaultBtn.classList.toggle('active', mine.length > 0); }
    if (vaultCount) { vaultCount.textContent = mine.length ? String(mine.length) : ''; vaultCount.hidden = mine.length === 0; }
    renderDock();
    if (!panel || !liveTop || !pickerHost || !liveBottom) return;
    if (!panelOpen || !view) { panel.hidden = true; dropPicker(); return; }
    panel.hidden = false;
    positionPanel();
    const updateHost = eligible ? updateHostLabel(current) : null, curHostId = sessionHostId(current);
    const topHtml = vaultPanelHtml(view, { now, busy, notice, canAttach: eligible, updateHost, sessionAttachments: mine, allowSessionIds: allowSessionIds(view.pending) });
    if (topHtml !== lastTopHtml) { liveTop.innerHTML = topHtml; lastTopHtml = topHtml; }
    const nextKey = eligible && !updateHost && current && curHostId ? `${curHostId}\0${current.id}` : null;
    if (nextKey !== pickerKey) {
      dropPicker(); pickerKey = nextKey;
      if (nextKey && current && curHostId) {
        const target = { hostId: curHostId, sessionId: current.id, sessionName: current.name };
        picker = createVaultPicker({ root: pickerHost, request: options.request, storage: options.storage, actionLabel: 'Attach', heading: 'Attach an item', onPick: async pick => { await attachToSession(target, pick); } });
      }
    }
    if (picker) {
      const hostInfo = options.host(curHostId);
      pickerHost.hidden = false;
      picker.sync({ listener: view.listener, hostId: curHostId, hostName: hostInfo?.name, hostLabel: hostDisplayLabel(hostInfo) || current?.hostLabel });
    } else pickerHost.hidden = true;
    const mineIds = new Set(mine.map(att => att.id)), others = liveAttachments(now).filter(att => !mineIds.has(att.id));
    const otherOpen = liveBottom.querySelector<HTMLDetailsElement>('.vault-other')?.open ?? false;
    const bottomHtml = vaultOtherAttachmentsHtml(others, { now, busy, collapsible: eligible, open: otherOpen });
    if (bottomHtml !== lastBottomHtml) { liveBottom.innerHTML = bottomHtml; lastBottomHtml = bottomHtml; }
  }

  function schedule(delay: number): void {
    clearTimeout(timer);
    if (document.visibilityState === 'visible') timer = setTimeout(() => { void poll(); }, delay);
  }

  async function poll(): Promise<void> {
    if (polling) return;
    polling = true;
    const seq = mutationSeq;
    let delay = POLL_MS;
    try {
      const response = await options.request(null, '/api/vault', { timeoutMs: 10000 });
      if (response.status === 404) {
        if (seq === mutationSeq) { view = null; delay = ABSENT_POLL_MS; }
      } else if (response.ok) {
        const nextView = decodeVaultOverview(await response.json());
        if (seq === mutationSeq) {
          view = nextView;
          // No listener has ever reported here: nothing can arrive soon.
          if (!view.listener && !view.pending.length && !view.attachments.length) delay = ABSENT_POLL_MS;
        }
      }
    } catch {
      // Transient: keep the last view; the next poll retries.
    } finally {
      polling = false;
    }
    if (pendingOpen !== null && view) {
      const wanted = pendingOpen;
      pendingOpen = null;
      const request = view.pending.find(entry => entry.id === wanted);
      if (!request || !reveal(request)) panelOpen = true;
    }
    announce();
    render();
    options.onChanged?.();
    schedule(delay);
  }

  async function attachToSession(
    target: { readonly hostId: string; readonly sessionId: string; readonly sessionName?: string | null },
    pick: VaultPickerPick, init?: { readonly timeoutMs?: number },
  ): Promise<VaultAttachmentView> {
    const sessionName = cleanSessionName(target.sessionName);
    const data = await sendJson(options.request, null, '/api/vault/attachments', {
      hostId: target.hostId, sessionId: target.sessionId, ...(sessionName ? { sessionName } : {}),
      device: pick.device.fingerprint, itemId: pick.itemId, item: pick.item, fields: pick.fields, ttlSec: pick.ttlSec,
    }, 'POST', { timeoutMs: init?.timeoutMs ?? 15_000 });
    const created = record(data) ? decodeVaultAttachment(data.attachment) : null;
    if (!created) throw new Error('Invalid attachment response');
    mutationSeq++;
    if (view) {
      const rest = view.attachments.filter(att => att.id !== created.id && !(att.hostId === created.hostId && att.sessionId === created.sessionId && att.itemId === created.itemId && att.device.fingerprint === created.device.fingerprint));
      view = { ...view, attachments: [...rest, created] };
    }
    render();
    return created;
  }

  async function act(path: string, body: unknown, method: string, id: string, label = 'Vault action'): Promise<boolean> {
    busy.add(id);
    notice = '';
    render();
    try {
      await sendJson(options.request, null, path, body, method);
      return true;
    } catch (error) {
      notice = error instanceof ApiHttpError && error.status === 409 && label === 'Vault action' ? 'That request was already decided or expired.'
        : `${label} failed: ${errorMessage(error)}`;
      if (!panelOpen) options.toast(notice, () => showPanel(true));
      return false;
    } finally {
      busy.delete(id);
    }
  }

  function onClick(event: Event): void {
    const target = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('button') : null;
    if (!target || target.disabled) return;
    const decision = target.dataset.vaultDecision;
    const card = target.closest<HTMLElement>('[data-vault-request]');
    if (decision && card?.dataset.vaultRequest) {
      const id = card.dataset.vaultRequest;
      if (busy.has(id)) return;
      const target = decision === 'approve-session' ? (() => { const r = view?.pending.find(entry => entry.id === id); return r ? allowTargetOf(r) : null; })() : null;
      if (decision === 'approve-session' && !target) return;
      const body = target ? { decision, hostId: target.hostId, sessionId: target.sessionId, ...(target.sessionName ? { sessionName: target.sessionName } : {}) } : { decision };
      void act(`/api/vault/requests/${encodeURIComponent(id)}/decision`, body, 'POST', id).then(ok => {
        if (ok) { mutationSeq++; if (view) view = { ...view, pending: view.pending.filter(entry => entry.id !== id) }; }
        render(); return poll();
      });
    } else if (target.dataset.vaultRevoke) {
      const id = target.dataset.vaultRevoke;
      void act(`/api/vault/grants/${encodeURIComponent(id)}`, {}, 'DELETE', id).then(() => poll());
    } else if (target.dataset.vaultRemove) {
      const id = target.dataset.vaultRemove;
      void act(`/api/vault/attachments/${encodeURIComponent(id)}`, {}, 'DELETE', id, 'Remove').then(ok => {
        if (ok) { mutationSeq++; if (view) view = { ...view, attachments: view.attachments.filter(att => att.id !== id) }; }
        render(); if (panelOpen) focusPanelFallback(); return poll();
      });
    } else if (target.dataset.vaultOpen) {
      const request = view?.pending.find(entry => entry.id === target.dataset.vaultOpen);
      if (request && reveal(request)) showPanel(false);
      else notice = 'That session is not in the loaded session lists.';
      render();
    } else if (target.dataset.vaultAction === 'close') {
      showPanel(false, true);
    }
  }

  return {
    mount(): void {
      panel = document.createElement('aside');
      panel.className = 'vault-panel';
      panel.setAttribute('aria-label', 'Vault');
      panel.hidden = true;
      liveTop = document.createElement('div'); liveTop.className = 'vault-panel-live'; liveTop.setAttribute('aria-live', 'polite');
      pickerHost = document.createElement('div'); pickerHost.className = 'vault-panel-picker'; pickerHost.hidden = true;
      liveBottom = document.createElement('div'); liveBottom.className = 'vault-panel-other';
      panel.append(liveTop, pickerHost, liveBottom);
      panel.addEventListener('click', onClick);
      document.body.appendChild(panel);
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void poll(); else clearTimeout(timer); });
      window.addEventListener('focus', () => { void poll(); });
      const reposition = () => { if (panelOpen) positionPanel(); };
      window.addEventListener('resize', reposition);
      window.visualViewport?.addEventListener('resize', reposition);
      window.visualViewport?.addEventListener('scroll', reposition);
      const box = document.querySelector('.composer-box');
      if (box && typeof ResizeObserver === 'function') new ResizeObserver(reposition).observe(box);
      void poll();
    },
    render,
    togglePanel(anchor?: HTMLElement | null): void {
      if (panelOpen && anchor && panelAnchor && anchor !== panelAnchor) { panelAnchor = anchor; render(); return; }
      panelAnchor = !panelOpen ? (anchor ?? null) : panelAnchor;
      showPanel(!panelOpen, panelOpen);
      if (panelOpen) void poll();
    },
    closePanel(): void { showPanel(false, true); },
    isPanelOpen(): boolean { return panelOpen && !!view; },
    open(requestId?: string | null): void {
      pendingOpen = requestId || '';
      void poll();
    },
    listener(): VaultListenerView | null { return view?.listener ?? null; },
    hintsFor(session: VaultSessionLike | null | undefined): readonly VaultAttachmentHint[] {
      return forSession(session).map(att => ({ item: att.itemId, name: att.item, fields: att.fields, ...(att.expiresAt !== null ? { until: new Date(att.expiresAt).toISOString() } : {}) }));
    },
    attachToSession,
  };
}
