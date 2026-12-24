import { escapeHtml } from '../core/helper-format';
import { SESSION_ROUTE_KEY_PREFIX, decodeRouteSessionId, decodeVaultFields, resolveSessionRefAmong, type VaultField } from '../core/helper-refs';
import { finite, record, text } from '../core/helper-values';
import { shortDisplayRef } from './bot-display';
import { formatTime } from './helper-format';

export type VaultDecision = 'approve' | 'approve-window' | 'approve-session' | 'deny';
export type VaultOriginMatchView = 'match' | 'mismatch' | 'no-origin';
export const ATTACHABLE_HARNESSES: ReadonlySet<string> = new Set(['pi', 'omp', 'agy']);
export const VAULT_KEY_ICON_HTML = '<svg class="vault-key-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7.5" cy="16" r="4.8"/><path d="M10.9 12.6 21 2.5M18 5.5l2.8 2.8M15 8.5l2.3 2.3"/></svg>';
export interface VaultDeviceView { readonly name: string; readonly fingerprint: string }
export interface VaultRequestView {
  readonly id: string; readonly device: string; readonly action: 'release' | 'create'; readonly itemId: string; readonly item: string; readonly folder: string; readonly fields: readonly string[];
  readonly origin: string; readonly topOrigin: string; readonly originMatch: VaultOriginMatchView; readonly allowWindow: boolean; readonly policyName: string;
  readonly reason: string; readonly sessionName: string; readonly sessionRef: string; readonly sessionHost: string; readonly expiresAt: number;
}
export interface VaultGrantView {
  readonly id: string; readonly device: string; readonly item: string; readonly fields: readonly string[];
  readonly sessionRef: string; readonly expiresAt: number;
}
export interface VaultAttachmentView {
  readonly id: string; readonly hostId: string; readonly sessionId: string; readonly sessionName: string; readonly device: VaultDeviceView;
  readonly itemId: string; readonly item: string; readonly fields: readonly VaultField[]; readonly createdAt: number; readonly expiresAt: number | null;
  readonly uses: number; readonly lastUsedAt: number | null;
}
export interface VaultListenerView { readonly state: 'locked' | 'ready'; readonly account: string; readonly stale: boolean; readonly devices: readonly VaultDeviceView[] }
export interface VaultOverviewView {
  readonly listener: VaultListenerView | null;
  readonly pending: readonly VaultRequestView[];
  readonly grants: readonly VaultGrantView[];
  readonly attachments: readonly VaultAttachmentView[];
}
export interface VaultSessionCandidate { readonly id: string; readonly host?: string | null; readonly hostLabel?: string }
export interface VaultSessionLike extends VaultSessionCandidate {
  readonly name?: string | null; readonly harnessId?: string | null; readonly private?: boolean;
  readonly isActive?: boolean; readonly hibernation?: unknown; readonly capabilities?: Readonly<{ readonly resume?: boolean }>;
}

const strings = (value: unknown) => Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
const decodeDevice = (v: unknown): VaultDeviceView | null =>
  record(v) && typeof v.name === 'string' && v.name && typeof v.fingerprint === 'string' && v.fingerprint ? { name: v.name, fingerprint: v.fingerprint } : null;

export function decodeVaultAttachment(v: unknown): VaultAttachmentView | null {
  if (!record(v) || typeof v.id !== 'string' || !v.id || !finite(v.createdAt)) return null;
  const device = decodeDevice(v.device), fields = decodeVaultFields(v.fields);
  const hostId = text(v.hostId), sessionId = text(v.sessionId), itemId = text(v.itemId), item = text(v.item);
  const expiresAt = v.expiresAt === null ? null : finite(v.expiresAt) ? v.expiresAt : undefined;
  const lastUsedAt = v.lastUsedAt == null ? null : finite(v.lastUsedAt) ? v.lastUsedAt : undefined;
  if (!device || !fields || !hostId || !sessionId || !itemId || !item || expiresAt === undefined || lastUsedAt === undefined) return null;
  return { id: v.id, hostId, sessionId, sessionName: text(v.sessionName), device, itemId, item, fields, createdAt: v.createdAt, expiresAt,
    uses: finite(v.uses) && Number.isInteger(v.uses) && v.uses >= 0 ? v.uses : 0, lastUsedAt };
}

function decodeOriginMatch(value: unknown, origin: string): VaultOriginMatchView {
  if (value === 'match' || value === 'mismatch' || value === 'no-origin') return value;
  return origin ? 'mismatch' : 'no-origin';
}

export function decodeVaultOverview(value: unknown): VaultOverviewView {
  if (!record(value) || !Array.isArray(value.pending) || !Array.isArray(value.grants)) throw new Error('Invalid vault response');
  const rawListener = record(value.listener) ? value.listener : null, state = rawListener?.state;
  const devices = rawListener && Array.isArray(rawListener.devices) ? rawListener.devices.flatMap(e => { const d = decodeDevice(e); return d ? [d] : []; }) : [];
  const listener: VaultListenerView | null = rawListener && (state === 'locked' || state === 'ready')
    ? { state, account: text(rawListener.account), stale: rawListener.stale === true, devices } : null;
  const pending = value.pending.flatMap((entry: unknown) => {
    if (!record(entry) || typeof entry.id !== 'string' || !entry.id || !finite(entry.expiresAt)) return [];
    const session = record(entry.session) ? entry.session : {};
    const action = entry.action === 'create' ? 'create' : 'release';
    const origin = text(entry.origin);
    const topOrigin = text(entry.topOrigin);
    // Old servers omit allowWindow (default true on release); new servers send explicit false when policy forbids windows.
    const allowWindow = action !== 'create' && (entry.allowWindow === undefined || entry.allowWindow === true);
    return [{
      id: entry.id, device: record(entry.device) ? text(entry.device.name) : '', action,
      itemId: text(entry.itemId), item: text(entry.item), folder: text(entry.folder), fields: strings(entry.fields),
      origin, topOrigin, originMatch: decodeOriginMatch(entry.originMatch, origin), allowWindow, policyName: text(entry.policyName),
      reason: text(entry.reason), sessionName: text(session.name), sessionRef: text(session.ref), sessionHost: text(session.host),
      expiresAt: entry.expiresAt,
    } satisfies VaultRequestView];
  });
  const grants = value.grants.flatMap((entry: unknown) => record(entry) && typeof entry.id === 'string' && entry.id && finite(entry.expiresAt) ? [{
    id: entry.id, device: record(entry.device) ? text(entry.device.name) : '', item: text(entry.item), fields: strings(entry.fields),
    sessionRef: text(entry.sessionRef), expiresAt: entry.expiresAt,
  }] : []);
  const attachments = Array.isArray(value.attachments) ? value.attachments.flatMap(e => { const a = decodeVaultAttachment(e); return a ? [a] : []; }) : [];
  return { listener, pending, grants, attachments };
}

export const isAttachableHarness = (harnessId?: string | null): boolean => ATTACHABLE_HARNESSES.has(harnessId || 'pi');
export function canAttach(session: VaultSessionLike | null | undefined, listener: VaultListenerView | null | undefined): boolean {
  return !!listener && !!session && session.private !== true && isAttachableHarness(session.harnessId)
    && (session.isActive === true || !!session.hibernation || session.capabilities?.resume !== false);
}
export function matchPairedDevice(host: { readonly name?: string | null; readonly label?: string | null } | null | undefined, devices: readonly VaultDeviceView[]): VaultDeviceView | null {
  const names = new Set([host?.name, host?.label].map(v => (typeof v === 'string' ? v.trim().toLowerCase() : '')).filter(Boolean));
  const matches = names.size ? devices.filter(d => names.has(d.name.trim().toLowerCase())) : [];
  return matches.length === 1 ? matches[0]! : null;
}

// eslint-disable-next-line no-control-regex
export const cleanSessionName = (name?: string | null): string => (name || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 200);
export function vaultAllowSessionTarget(
  request: Pick<VaultRequestView, 'allowWindow' | 'itemId' | 'originMatch' | 'sessionRef' | 'sessionHost'>,
  sessions: readonly VaultSessionLike[], listener: VaultListenerView | null | undefined,
  resolveHostId: (session: VaultSessionLike) => string | null, supportsHost: (hostId: string | null | undefined) => boolean,
): { readonly hostId: string; readonly sessionId: string; readonly sessionName: string } | null {
  const claimed = request.sessionRef.slice(request.sessionRef.lastIndexOf('/') + 1);
  if (!request.allowWindow || !request.itemId || request.originMatch === 'mismatch' || claimed.length <= 8) return null;
  const session = vaultRequestSession(request, sessions);
  const hostId = session && canAttach(session, listener) ? resolveHostId(session) : null;
  if (!session || !hostId || !supportsHost(hostId) || !supportsHost(null)) return null;
  const nativeId = session.id.startsWith(SESSION_ROUTE_KEY_PREFIX) ? decodeRouteSessionId(session.id)?.nativeSessionId : session.id;
  return nativeId === claimed ? { hostId, sessionId: session.id, sessionName: cleanSessionName(session.name) } : null;
}

/** The `<host label>/<short ref>` claim resolves only to a unique session on a host with that label. */
export function vaultRequestSession<T extends VaultSessionCandidate>(request: Pick<VaultRequestView, 'sessionRef' | 'sessionHost'>, sessions: readonly T[]): T | null {
  if (!request.sessionRef) return null;
  const slash = request.sessionRef.indexOf('/');
  const label = (slash > 0 ? request.sessionRef.slice(0, slash) : request.sessionHost).toLowerCase();
  const short = slash > 0 ? request.sessionRef.slice(slash + 1) : request.sessionRef;
  const onHost = label ? sessions.filter(session => (session.hostLabel || '').toLowerCase() === label) : sessions;
  return resolveSessionRefAmong(onHost, short).session;
}

function remaining(until: number, now: number): string {
  const seconds = Math.max(0, Math.round((until - now) / 1000));
  return seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${seconds}s`;
}

/** The listener line explains why an approval would not release anything. */
export function vaultListenerText(listener: Pick<VaultListenerView, 'state' | 'account' | 'stale'> | null): string {
  if (!listener || listener.stale) return "Vault listener offline. Approvals and attached items can't release credentials until it is back.";
  if (listener.state === 'locked') return 'Vault locked: unlock it in the listener’s tmux window.';
  return listener.account ? `Vault ready (${listener.account})` : 'Vault ready';
}

function originMatchBadge(match: VaultOriginMatchView): string {
  if (match === 'match') return '<span class="vault-match vault-match-exact" data-vault-origin-match="match">exact match</span>';
  if (match === 'mismatch') return '<span class="vault-match vault-match-mismatch" data-vault-origin-match="mismatch">mismatch</span>';
  return '<span class="vault-match vault-match-none" data-vault-origin-match="no-origin">no origin</span>';
}

/** Every agent-supplied string is escaped; session and reason are labelled as the agent's own claims. A create or no-window policy opens no window. */
export function vaultCardsHtml(requests: readonly VaultRequestView[], options: { readonly now: number; readonly busy: ReadonlySet<string>; readonly inSession: boolean; readonly allowSessionIds?: ReadonlySet<string> }): string {
  return requests.map(request => {
    const disabled = options.busy.has(request.id) ? ' disabled' : '';
    const session = request.sessionName || shortDisplayRef(request.sessionRef);
    const sessionLine = !options.inSession && session
      ? `<dt>Session <small>(reported)</small></dt><dd><button class="vault-link" data-vault-open="${escapeHtml(request.id)}">${escapeHtml(session)} ↗</button></dd>` : '';
    const create = request.action === 'create';
    const folderLine = request.folder ? `<dt>Folder</dt><dd>${escapeHtml(request.folder)}</dd>` : '';
    const policyLine = request.policyName ? `<dt>Policy</dt><dd><span class="vault-policy" data-vault-policy="${escapeHtml(request.policyName)}">${escapeHtml(request.policyName)}</span></dd>` : '';
    const originLine = !create || request.origin
      ? `<dt>Origin</dt><dd class="vault-origin-row">${request.origin ? `<span class="vault-origin">${escapeHtml(request.origin)}</span>` : ''}${originMatchBadge(request.originMatch)}</dd>` : '';
    const topOriginLine = request.origin && request.topOrigin && request.topOrigin !== request.origin
      ? `<dt>Top page</dt><dd class="vault-origin vault-top-origin">${escapeHtml(request.topOrigin)}</dd>` : '';
    return `<article class="vault-card" data-vault-request="${escapeHtml(request.id)}">
      <header><strong>${create ? 'Create' : 'Access'} ${escapeHtml(request.item)}</strong><span class="vault-fields">${escapeHtml(request.fields.join(', '))}</span></header>
      <dl>
        ${folderLine}
        ${create ? '<dt>Password</dt><dd>generated by the listener</dd>' : ''}
        <dt>Device</dt><dd>${escapeHtml(request.device)}</dd>
        ${policyLine}
        ${originLine}
        ${topOriginLine}
        ${sessionLine}
        ${request.reason ? `<dt>Reason <small>(reported)</small></dt><dd>${escapeHtml(request.reason)}</dd>` : ''}
        <dt>Expires</dt><dd>in ${escapeHtml(remaining(request.expiresAt, options.now))}</dd>
      </dl>
      <div class="vault-actions">
        <button class="btn-small vault-approve" data-vault-decision="approve"${disabled}>Approve once</button>
        ${request.allowWindow ? `<button class="btn-small" data-vault-decision="approve-window"${disabled}>Allow for 15 min</button>` : ''}
        ${options.allowSessionIds?.has(request.id) ? `<button class="btn-small" data-vault-decision="approve-session"${disabled}>Allow for this session (24 h)</button>` : ''}
        <button class="btn-small vault-deny" data-vault-decision="deny"${disabled}>Deny</button>
      </div>
    </article>`;
  }).join('');
}

function attachmentExpiryText(expiresAt: number | null, now: number): string {
  if (expiresAt === null) return 'until removed';
  const mins = Math.ceil((expiresAt - now) / 60_000);
  return mins <= 0 ? 'expired' : mins >= 60 ? `${Math.floor(mins / 60)}h left` : `${mins}m left`;
}
function attachmentListHtml(items: readonly VaultAttachmentView[], options: { readonly now: number; readonly busy: ReadonlySet<string>; readonly showSession: boolean }): string {
  return `<ul class="vault-attachments">${items.map(att => {
    const usage = att.uses > 0 ? `used ${att.uses}×${att.lastUsedAt ? `, last ${formatTime(att.lastUsedAt)}` : ''}` : 'not used yet';
    const where = options.showSession ? [att.sessionName || shortDisplayRef(att.sessionId), att.device.name].filter(Boolean).join(' · ') : '';
    return `<li data-vault-attachment="${escapeHtml(att.id)}"><div class="vault-att-info"><strong>${escapeHtml(att.item)}</strong><small>${escapeHtml(`${att.fields.join(', ')} · ${attachmentExpiryText(att.expiresAt, options.now)}`)}</small><small>${escapeHtml(where ? `${where} · ${usage}` : usage)}</small></div>
      <button type="button" class="btn-small" data-vault-remove="${escapeHtml(att.id)}" aria-label="Remove ${escapeHtml(att.item)}"${options.busy.has(att.id) ? ' disabled' : ''}>Remove</button></li>`;
  }).join('')}</ul>`;
}
export function vaultPanelHtml(view: VaultOverviewView, options: { readonly now: number; readonly busy: ReadonlySet<string>; readonly notice: string; readonly canAttach?: boolean; readonly updateHost?: string | null; readonly sessionAttachments?: readonly VaultAttachmentView[]; readonly allowSessionIds?: ReadonlySet<string> }): string {
  const grants = view.grants.length ? `<h4>Active approvals</h4><ul class="vault-grants">${view.grants.map(grant =>
    `<li><span>${escapeHtml(grant.item)} <small>${escapeHtml([grant.fields.join(', '), grant.device, shortDisplayRef(grant.sessionRef), `${remaining(grant.expiresAt, options.now)} left`].filter(Boolean).join(' · '))}</small></span>
      <button class="btn-small" data-vault-revoke="${escapeHtml(grant.id)}">Revoke</button></li>`).join('')}</ul>` : '';
  const mine = options.sessionAttachments ?? [];
  const thisSession = options.canAttach ? `<h4>This session</h4>${options.updateHost ? `<p class="vault-empty">Update pi-dish on ${escapeHtml(options.updateHost)} to attach credentials</p>`
    : mine.length ? attachmentListHtml(mine, { now: options.now, busy: options.busy, showSession: false }) : '<p class="vault-empty">No items attached.</p>'}` : '';
  return `<div class="vault-head"><strong>${VAULT_KEY_ICON_HTML}Vault</strong><button class="btn-icon" data-vault-action="close" aria-label="Close vault panel">✕</button></div>
    <p class="vault-status${view.listener?.state === 'ready' && !view.listener.stale ? '' : ' warn'}">${escapeHtml(vaultListenerText(view.listener))}</p>
    ${view.pending.length ? vaultCardsHtml(view.pending, { ...options, inSession: false }) : (options.canAttach ? '' : '<p class="vault-empty">No pending requests.</p>')}
    ${grants}
    ${thisSession}
    ${options.notice ? `<p class="vault-notice">${escapeHtml(options.notice)}</p>` : ''}`;
}
export function vaultOtherAttachmentsHtml(items: readonly VaultAttachmentView[], options: { readonly now: number; readonly busy: ReadonlySet<string>; readonly collapsible: boolean; readonly open: boolean }): string {
  if (!items.length) return '';
  const list = attachmentListHtml(items, { now: options.now, busy: options.busy, showSession: true });
  return options.collapsible ? `<details class="vault-other"${options.open ? ' open' : ''}><summary>Other sessions (${items.length})</summary>${list}</details>` : `<h4>Attached to sessions (${items.length})</h4>${list}`;
}
