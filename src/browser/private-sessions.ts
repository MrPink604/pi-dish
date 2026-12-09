import { errorMessage, jsonResponse, sendJson, type ApiRequest, type HostEndpoint } from './api-client';
import { requiredElement } from './dom';
import { record } from '../core/helper-values';

/** EventSource/WebSocket cannot set the `X-Pi-Dish-Private-Unlock` header; matches src/core/private-access.ts. */
const PRIVATE_UNLOCK_QUERY = 'privateUnlock';
const PIN_PATTERN = /^\d{4,12}$/;
/** The host the PIN was last accepted by (its id, never the PIN), offered first next time. */
const LAST_HOST_KEY = 'pi-dish-private-host';

interface PrivateHost extends HostEndpoint { readonly key: string; readonly hostId: string | null }

export interface PrivateSessions {
  /** This host's unlock token; memory only, so a reload locks every host again. */
  token(base: string): string | null;
  /** `url` plus the unlock query parameter, for EventSource/WebSocket URLs that cannot carry headers. */
  withUnlock(url: string, base: string): string;
  /** Prompt for the PIN of one locked host (`base` first when given); with every host unlocked, revoke and reload. */
  toggle(base?: string): void;
  close(): void;
  isOpen(): boolean;
  renderSettings(container: HTMLElement, signal: AbortSignal): void;
}

/**
 * Private sessions are hidden by every host until a PIN unlocks them. Each
 * host keeps its own PIN hash and mints its own token, so a PIN is only ever
 * sent to the one host the user picked: any other host that received it could
 * replay it against a host that shares the PIN.
 */
export function createPrivateSessions(options: {
  document: Document; request: ApiRequest; storage: Pick<Storage, 'getItem' | 'setItem'>;
  hosts: () => readonly Readonly<PrivateHost>[]; label: (host: Readonly<PrivateHost>) => string;
  /** Reload the session lists once rows may have appeared. */
  refresh: () => unknown; reload: () => void;
  /** A PIN change revoked this tab's unlock: private views must not outlive it. */
  revoked: () => void;
}): PrivateSessions {
  const element = requiredElement(options.document, 'private sessions');
  const tokens = new Map<string, string>();
  const modal = element('privateUnlockModal'), form = element('privateUnlockForm');
  const input = element('privateUnlockPin') as HTMLInputElement, status = element('privateUnlockStatus');
  const button = element('btnPrivateSessions');
  // Built here rather than in index.html, so a cached page from before host-specific unlock still gets them.
  const hostSelect = options.document.createElement('select');
  hostSelect.id = 'privateUnlockHost'; hostSelect.className = 'private-unlock-host'; hostSelect.setAttribute('aria-label', 'Host');
  const hide = options.document.createElement('button');
  hide.type = 'button'; hide.id = 'privateUnlockHide'; hide.className = 'btn'; hide.textContent = 'Hide private sessions';
  form.prepend(hostSelect); status.before(hide);
  let busy = false;

  const lockedHosts = () => options.hosts().filter(host => !tokens.has(host.base));
  function hostOptions(select: HTMLSelectElement, hosts: readonly Readonly<PrivateHost>[], chosen: Readonly<PrivateHost> | undefined): void {
    select.replaceChildren(...hosts.map(host => {
      const option = options.document.createElement('option');
      option.value = host.base; option.textContent = options.label(host); option.selected = host === chosen;
      return option;
    }));
  }
  function isOpen() { return modal.style.display !== 'none'; }
  function close() { modal.style.display = 'none'; input.value = ''; status.textContent = ''; }
  function open(prefer?: string) {
    const locked = lockedHosts(), last = options.storage.getItem(LAST_HOST_KEY);
    hostOptions(hostSelect, locked, locked.find(host => host.base === prefer) ?? locked.find(host => (host.hostId ?? host.base) === last) ?? locked[0]);
    // Even one remaining candidate is named in a fleet: the user sees which host receives the PIN.
    hostSelect.style.display = options.hosts().length > 1 ? '' : 'none';
    hide.style.display = tokens.size ? '' : 'none';
    input.value = ''; status.textContent = ''; modal.style.display = 'flex'; input.focus();
  }
  function renderButton() {
    const unlocked = tokens.size > 0;
    button.classList.toggle('unlocked', unlocked);
    button.title = !unlocked ? 'Show private sessions (PIN)'
      : lockedHosts().length ? 'Private sessions shown: click to hide them or unlock another host' : 'Private sessions shown: click to hide them';
    button.setAttribute('aria-pressed', String(unlocked));
  }

  async function unlock(host: Readonly<PrivateHost>, pin: string): Promise<void> {
    try {
      const data = await sendJson(options.request, host, '/api/private-sessions/unlock', { pin });
      if (!record(data) || typeof data.token !== 'string' || !data.token) throw new Error('Invalid unlock response');
      tokens.set(host.base, data.token);
    } catch (error) { status.textContent = errorMessage(error); return; }
    options.storage.setItem(LAST_HOST_KEY, host.hostId ?? host.base);
    renderButton(); close(); void options.refresh();
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (busy) return;
    const pin = input.value.trim();
    if (!PIN_PATTERN.test(pin)) { status.textContent = 'The PIN is 4–12 digits.'; return; }
    const host = lockedHosts().find(candidate => candidate.base === hostSelect.value);
    if (!host) { status.textContent = options.hosts().length ? 'Choose a host.' : 'No host accepts a private-session PIN.'; return; }
    busy = true; status.textContent = 'Unlocking…';
    void unlock(host, pin).finally(() => { busy = false; });
  });
  hide.addEventListener('click', () => { close(); void lock(); });

  // Locking reloads: retained private views, streams and drafts must not outlive the gate.
  async function lock(): Promise<void> {
    // The transport still attaches each host's own token to its lock request.
    const unlocked = options.hosts().filter(host => tokens.has(host.base));
    await Promise.allSettled(unlocked.map(host => options.request(host, '/api/private-sessions/lock', { method: 'POST' })));
    tokens.clear();
    options.reload();
  }

  modal.addEventListener('click', event => { if (event.target === modal) close(); });
  modal.querySelector('[data-private-close]')?.addEventListener('click', close);
  renderButton();

  function renderSettings(container: HTMLElement, signal: AbortSignal): void {
    const hosts = options.hosts();
    if (!hosts.length) { container.innerHTML = ''; return; }
    container.innerHTML = `<div class="preference-row private-pin-row"><label><strong>Private sessions PIN</strong><small>Enforced by each host: private sessions stay out of lists, search and the API until the PIN is entered from the sidebar. ${hosts.length > 1 ? 'Each host has its own PIN, and only the host chosen here receives it' : 'Saving applies to this host'}; changing a PIN needs the current one.</small></label>
      <div class="private-pin-fields"><select id="privatePinHost" aria-label="Host" style="display:none"></select><input type="password" id="privatePinCurrent" inputmode="numeric" autocomplete="off" placeholder="Current PIN" aria-label="Current PIN" style="display:none">
      <input type="password" id="privatePinNew" inputmode="numeric" autocomplete="new-password" placeholder="New PIN (4–12 digits)" aria-label="New PIN">
      <button class="btn-small" id="privatePinSave">Save PIN</button></div><small id="privatePinStatus"></small></div>`;
    const hostPick = container.querySelector<HTMLSelectElement>('#privatePinHost')!;
    const current = container.querySelector<HTMLInputElement>('#privatePinCurrent')!, next = container.querySelector<HTMLInputElement>('#privatePinNew')!;
    const save = container.querySelector<HTMLButtonElement>('#privatePinSave')!, pinStatus = container.querySelector<HTMLElement>('#privatePinStatus')!;
    hostOptions(hostPick, hosts, hosts[0]);
    if (hosts.length > 1) hostPick.style.display = '';
    const pinSet = new Map<string, boolean>();
    let saved = false;
    const selected = () => hosts.find(host => host.base === hostPick.value) ?? hosts[0];
    function showState(): void {
      const set = pinSet.get(selected().base);
      current.style.display = set ? '' : 'none';
      pinStatus.textContent = set === undefined ? '' : set ? 'PIN set.' : 'No PIN set yet.';
    }
    for (const host of hosts) {
      void options.request(host, '/api/private-sessions').then(jsonResponse).then(data => {
        if (!pinSet.has(host.base)) pinSet.set(host.base, record(data) && data.pinSet === true);
        // A late read never replaces a save's own outcome.
        if (!signal.aborted && !saved && selected() === host) showState();
      }, () => undefined);
    }
    // A PIN typed for one host must never be saved to another.
    hostPick.addEventListener('change', () => { current.value = ''; next.value = ''; showState(); }, { signal });
    save.addEventListener('click', async () => {
      const pin = next.value.trim();
      if (!PIN_PATTERN.test(pin)) { pinStatus.textContent = 'The PIN is 4–12 digits.'; return; }
      const host = selected(), currentPin = current.value.trim() || undefined;
      saved = true;
      save.disabled = true; pinStatus.textContent = 'Saving…';
      let failure: string | null = null;
      try { await sendJson(options.request, host, '/api/private-sessions/pin', { pin, currentPin }, 'PUT'); } catch (error) { failure = errorMessage(error); }
      // A host that accepted the PIN revoked this tab's unlock there whether or not Settings is still open:
      // drop its token and revoke private views regardless; only the Settings DOM updates need the modal.
      if (!failure && tokens.delete(host.base)) { renderButton(); options.revoked(); }
      if (signal.aborted) return;
      save.disabled = false;
      if (failure) { pinStatus.textContent = failure; return; }
      pinSet.set(host.base, true); current.value = ''; next.value = ''; showState();
      pinStatus.textContent = 'PIN saved. Enter it from the sidebar to show private sessions.';
    }, { signal });
  }

  return {
    token: base => tokens.get(base) ?? null,
    withUnlock(url, base) {
      const token = tokens.get(base);
      return token ? `${url}${url.includes('?') ? '&' : '?'}${PRIVATE_UNLOCK_QUERY}=${encodeURIComponent(token)}` : url;
    },
    toggle(base) { if (tokens.size && !lockedHosts().length) void lock(); else open(base); },
    close, isOpen, renderSettings,
  };
}
