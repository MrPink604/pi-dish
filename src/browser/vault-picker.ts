import { ApiHttpError, errorMessage, sendJson, type ApiRequest } from './api-client';
import { VAULT_CUSTOM_FIELD_RE, VAULT_FIELDS, VAULT_ITEM_ID_RE, type VaultField } from '../core/helper-refs';
import { record } from '../core/helper-values';
import { matchPairedDevice, type VaultDeviceView, type VaultListenerView } from './vault-approvals-data';

export interface VaultPreviewFieldView { readonly field: string; readonly kind: 'text' | 'boolean'; readonly value: string }
export interface VaultSearchItemView {
  readonly id: string; readonly name: string; readonly kind: string; readonly uris: readonly string[]; readonly fields: readonly VaultField[];
  readonly username?: string; readonly folder?: string; readonly previewFields?: readonly VaultPreviewFieldView[];
}
export interface VaultPickerPick { readonly itemId: string; readonly item: string; readonly fields: readonly VaultField[]; readonly ttlSec: 3600 | 86400 | null; readonly device: VaultDeviceView }
export interface VaultPickerState { readonly listener: VaultListenerView | null; readonly hostId: string | null; readonly hostName?: string | null; readonly hostLabel?: string | null }
export interface VaultPickerController { sync(state: VaultPickerState): void; reset(): void; dispose(): void }

const isVaultField = (v: unknown): v is VaultField => typeof v === 'string' && ((VAULT_FIELDS as readonly string[]).includes(v) || VAULT_CUSTOM_FIELD_RE.test(v));
const DEVICE_KEY = (hostId: string) => `pi-dish-vault-device:${hostId}`;
const TTL_OPTIONS = [['3600', '1 hour'], ['86400', '24 hours'], ['none', 'Until I remove it']] as const;
const shortUri = (uri: string) => { try { return new URL(uri).host || uri; } catch { return uri; } };

export function defaultCheckedVaultFields(fields: readonly VaultField[]): VaultField[] {
  const checked = fields.filter(f => f === 'username' || f === 'password' || f === 'uri' || f.startsWith('field:'));
  return checked.length ? checked : fields.includes('notes') ? ['notes'] : [];
}
function decodeSearchResults(data: unknown): { results: VaultSearchItemView[]; truncated: boolean } {
  if (!record(data) || !Array.isArray(data.results)) throw new Error('Invalid search response');
  const results = data.results.flatMap((raw: unknown): VaultSearchItemView[] => {
    if (!record(raw) || typeof raw.id !== 'string' || !VAULT_ITEM_ID_RE.test(raw.id)) return [];
    const previewFields = Array.isArray(raw.previewFields) ? raw.previewFields.flatMap((pf: unknown): VaultPreviewFieldView[] => {
      if (!record(pf) || typeof pf.field !== 'string' || !VAULT_CUSTOM_FIELD_RE.test(pf.field)) return [];
      if ((pf.kind !== 'text' && pf.kind !== 'boolean') || typeof pf.value !== 'string' || !pf.value.trim()) return [];
      return [{ field: pf.field, kind: pf.kind, value: pf.value.trim() }];
    }) : [];
    const username = typeof raw.username === 'string' && raw.username.trim() ? raw.username.trim() : undefined;
    const folder = typeof raw.folder === 'string' && raw.folder.trim() ? raw.folder.trim() : undefined;
    return [{
      id: raw.id, name: typeof raw.name === 'string' ? raw.name : raw.id, kind: typeof raw.kind === 'string' ? raw.kind : '',
      uris: Array.isArray(raw.uris) ? raw.uris.filter((u): u is string => typeof u === 'string' && !!u) : [],
      fields: Array.isArray(raw.fields) ? raw.fields.filter(isVaultField) : [],
      ...(username ? { username } : {}),
      ...(folder ? { folder } : {}),
      ...(previewFields.length ? { previewFields } : {}),
    }];
  });
  return { results, truncated: data.truncated === true };
}

/** Stable search-and-pick control mounted once inside the vault panel or new-session form. */
export function createVaultPicker(options: {
  root: HTMLElement; request: ApiRequest; storage?: Pick<Storage, 'getItem' | 'setItem'>;
  actionLabel: string; heading?: string; onPick: (pick: VaultPickerPick) => void | Promise<void>;
}): VaultPickerController {
  const doc = options.root.ownerDocument, lifetime = new AbortController(), sig = { signal: lifetime.signal };
  const mk = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, content?: string) => {
    const node = doc.createElement(tag); if (cls) node.className = cls; if (content !== undefined) node.textContent = content; return node;
  };
  const wrap = mk('div', 'vault-picker'), form = mk('form', 'vault-search-form');
  const searchInput = mk('input', 'vault-search-input'), findBtn = mk('button', 'btn-small vault-find-btn', 'Find');
  searchInput.type = 'search'; searchInput.placeholder = 'Search name or site'; searchInput.autocomplete = 'off'; searchInput.spellcheck = false;
  searchInput.setAttribute('aria-label', 'Search vault items'); findBtn.type = 'submit';
  form.append(searchInput, findBtn);
  const deviceRow = mk('label', 'vault-device-row'), deviceSelect = mk('select', 'vault-device-select');
  deviceRow.hidden = true; deviceSelect.setAttribute('aria-label', 'Paired device for this host');
  deviceRow.append(mk('span', undefined, 'Paired device for this host'), deviceSelect);
  const statusEl = mk('p', 'vault-picker-status'), resultsEl = mk('div', 'vault-results');
  statusEl.setAttribute('role', 'status'); statusEl.hidden = true;
  if (options.heading) wrap.append(mk('h4', undefined, options.heading));
  wrap.append(form, deviceRow, statusEl, resultsEl); options.root.replaceChildren(wrap);

  let state: VaultPickerState = { listener: null, hostId: null }, autoDevice: VaultDeviceView | null = null;
  let deviceListSig = '', searching = false, searchSeq = 0, disposed = false;
  const syncPickButtons: (() => void)[] = [];
  const isReady = () => !!state.listener && !state.listener.stale && state.listener.state === 'ready';
  const setStatus = (msg: string, warn = false) => { statusEl.textContent = msg; statusEl.hidden = !msg; statusEl.classList.toggle('warn', warn); };
  const currentDevice = (): VaultDeviceView | null =>
    autoDevice ?? (state.listener?.devices ?? []).find(d => d.fingerprint === deviceSelect.value) ?? null;
  const clearResults = () => { resultsEl.replaceChildren(); syncPickButtons.length = 0; };
  function updateControls(): void {
    const ready = isReady(); searchInput.disabled = !ready; findBtn.disabled = !ready || searching; findBtn.textContent = searching ? 'Finding…' : 'Find';
    for (const fn of syncPickButtons) fn();
  }
  function renderResults(items: readonly VaultSearchItemView[]): void {
    clearResults();
    let openRow: { body: HTMLElement; head: HTMLButtonElement; caret: HTMLElement } | null = null;
    const setOpen = (el: { body: HTMLElement; head: HTMLButtonElement; caret: HTMLElement }, open: boolean) => {
      el.body.hidden = !open; el.head.setAttribute('aria-expanded', open ? 'true' : 'false'); el.caret.textContent = open ? '▾' : '▸';
    };
    for (const item of items) {
      const row = mk('div', 'vault-result'), head = mk('button', 'vault-result-head'), caret = mk('span', 'vault-result-caret', '▸');
      const label = mk('span', 'vault-result-label'), host = item.uris[0] ? shortUri(item.uris[0]) : '';
      const sub = item.username && host ? `${item.username} · ${host}` : item.username || host || item.kind;
      row.dataset.vaultItemId = item.id; head.type = 'button'; head.setAttribute('aria-expanded', 'false');
      label.append(mk('strong', 'vault-result-name', item.name));
      if (sub) label.append(mk('span', 'vault-result-sub', sub));
      head.append(caret, label);
      const body = mk('div', 'vault-result-body'), fieldsWrap = mk('div', 'vault-field-list'), checked = new Set(defaultCheckedVaultFields(item.fields));
      const previewByField = new Map((item.previewFields ?? []).map(pf => [pf.field, pf] as const));
      body.hidden = true;
      if (item.folder) body.append(mk('div', 'vault-result-folder', `Folder: ${item.folder}`));
      const boxes = item.fields.map(field => {
        const opt = mk('label', 'vault-field-opt'), cb = mk('input'); cb.type = 'checkbox'; cb.value = field; cb.checked = checked.has(field);
        opt.append(cb, mk('span', 'vault-field-name', field));
        const preview = previewByField.get(field);
        if (preview) { opt.classList.add('has-val'); opt.append(mk('span', 'vault-field-val', preview.value)); }
        fieldsWrap.append(opt); return cb;
      });
      if (!boxes.length) fieldsWrap.append(mk('span', 'vault-empty', 'No attachable fields.'));
      const controls = mk('div', 'vault-result-controls'), ttlLabel = mk('label', 'vault-ttl-label'), ttlSelect = mk('select', 'vault-ttl-select');
      ttlSelect.setAttribute('aria-label', 'Keep for');
      ttlSelect.append(...TTL_OPTIONS.map(([val, label]) => { const o = mk('option', undefined, label); o.value = val; o.selected = val === '86400'; return o; }));
      ttlLabel.append(mk('span', undefined, 'Keep for'), ttlSelect);
      const pickBtn = mk('button', 'btn-small btn-primary vault-pick-btn', options.actionLabel); pickBtn.type = 'button';
      const syncPickBtn = () => { pickBtn.disabled = !isReady() || !boxes.some(cb => cb.checked) || !currentDevice(); };
      syncPickButtons.push(syncPickBtn); fieldsWrap.addEventListener('change', syncPickBtn, sig); syncPickBtn();
      controls.append(ttlLabel, pickBtn); body.append(fieldsWrap, controls);
      const entry = { body, head, caret };
      head.addEventListener('click', () => {
        const opening = Boolean(body.hidden);
        if (opening && openRow && openRow !== entry) setOpen(openRow, false);
        setOpen(entry, opening); openRow = opening ? entry : null; if (opening) syncPickBtn();
      }, sig);
      pickBtn.addEventListener('click', () => {
        const fields = boxes.filter(cb => cb.checked).map(cb => cb.value as VaultField), device = currentDevice();
        if (!fields.length || !device) { if (!device) setStatus('No paired device reported by the vault listener.', true); return; }
        const ttlSec = ttlSelect.value === '3600' ? 3600 : ttlSelect.value === '86400' ? 86400 : null;
        pickBtn.disabled = true; setStatus('');
        void Promise.resolve(options.onPick({ itemId: item.id, item: item.name, fields, ttlSec, device })).then(() => {
          if (!disposed) {
            const active = doc.activeElement, free = !active || active === doc.body || body.contains(active);
            setOpen(entry, false); if (openRow === entry) openRow = null;
            if (free) head.focus();
          }
        }, caught => { if (!disposed) setStatus(`Attach failed: ${errorMessage(caught)}`, true); }).finally(() => { if (!disposed) syncPickBtn(); });
      }, sig);
      row.append(head, body); resultsEl.append(row);
    }
  }
  form.addEventListener('submit', event => {
    event.preventDefault(); if (disposed || searching || !isReady()) return;
    const seq = ++searchSeq; searching = true; clearResults(); setStatus(''); updateControls();
    void sendJson(options.request, null, '/api/vault/items/search', { text: searchInput.value.trim() }, 'POST', { timeoutMs: 45_000 }).then(data => {
      if (disposed || seq !== searchSeq) return;
      const { results, truncated } = decodeSearchResults(data); renderResults(results);
      setStatus(!results.length ? 'Nothing found.' : truncated ? 'Showing first 100 items. Narrow your search to see more.' : '');
    }, caught => {
      if (disposed || seq !== searchSeq) return;
      const st = caught instanceof ApiHttpError ? caught.status : 0, detail = errorMessage(caught);
      setStatus(st === 409 ? 'Vault locked: unlock it in the listener’s tmux window.'
        : st === 503 ? "Vault listener offline. Approvals and attached items can't release credentials until it is back."
        : st === 429 ? 'A vault search is already running. Try again shortly.'
        : st === 404 ? 'Update pi-dish on this host to attach credentials'
        : /^vault search failed/i.test(detail) ? detail : `Vault search failed: ${detail}`, true);
    }).finally(() => { if (!disposed && seq === searchSeq) { searching = false; updateControls(); } });
  }, sig);
  deviceSelect.addEventListener('change', () => {
    if (state.hostId && deviceSelect.value) { try { options.storage?.setItem(DEVICE_KEY(state.hostId), deviceSelect.value); } catch {} }
    updateControls();
  }, sig);

  return {
    sync(next: VaultPickerState): void {
      if (disposed) return;
      const hostChanged = next.hostId !== state.hostId; state = next;
      if (next.listener?.state === 'locked') { searchSeq++; searching = false; clearResults(); }
      const devices = next.listener?.devices ?? [];
      autoDevice = matchPairedDevice({ name: next.hostName, label: next.hostLabel }, devices);
      deviceRow.hidden = !!autoDevice || !devices.length;
      if (!deviceRow.hidden) {
        const listSig = `${next.hostId || ''}\0${devices.map(d => `${d.fingerprint}:${d.name}`).join('\0')}`;
        if (listSig !== deviceListSig || hostChanged) {
          deviceListSig = listSig; let saved = '';
          if (next.hostId) { try { saved = options.storage?.getItem(DEVICE_KEY(next.hostId)) || ''; } catch {} }
          const chosen = !hostChanged && devices.some(d => d.fingerprint === deviceSelect.value) ? deviceSelect.value
            : devices.some(d => d.fingerprint === saved) ? saved : devices.length === 1 ? devices[0]!.fingerprint : '';
          const opts = devices.map(d => { const o = mk('option', undefined, d.name); o.value = d.fingerprint; o.selected = d.fingerprint === chosen; return o; });
          if (!chosen) { const p = mk('option', undefined, 'Choose device…'); p.value = ''; p.selected = true; opts.unshift(p); }
          deviceSelect.replaceChildren(...opts);
        }
      }
      updateControls();
    },
    reset(): void { searchSeq++; searching = false; searchInput.value = ''; clearResults(); setStatus(''); updateControls(); },
    dispose(): void { if (!disposed) { disposed = true; searchSeq++; lifetime.abort(); wrap.remove(); } },
  };
}
