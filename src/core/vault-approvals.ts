/**
 * Operator approval of each Bitwarden item an agent asks for. The unlocked
 * `bw` session lives in the Agent Access listener; pi-dish records decisions
 * and never sees a secret. Pending requests and grants stay in memory on
 * purpose (a restart forgets them); per-device policies are read from
 * `~/.pi/dish/vault/policies.json` and every request/decision is appended to
 * `~/.pi/dish/vault-audit.ndjson` (0600).
 * The bridge requires a loopback peer plus `~/.pi/dish/vault/bridge.token`;
 * the model is cooperative (any agent with this UID could read the token).
 */
import crypto = require('crypto');
import fs = require('fs');
import path = require('path');
import dishStore = require('./dish-store');
import {
  VAULT_CUSTOM_FIELD_RE, VAULT_FIELDS, decodeVaultFieldList, decodeVaultFields, shortSessionRef, type VaultField,
} from './helper-refs';
import { MAX_VAULT_ATTACHMENTS, VAULT_ATTACHMENTS_FILE, createVaultAttachments, decodeAttachRequest, type DecodedAttachRequest, type VaultAttachment } from './vault-attachments';
import { decodeVaultSearchPayload, type VaultSearchReply, type VaultSearchResult } from './vault-search';
import { asRecord } from './wire-protocol';
import type { NextFunction, Request, Response } from 'express';
import type { PushPayload } from './push-notifications';

export { VAULT_FIELDS, VAULT_ATTACHMENTS_FILE, decodeVaultFields as decodeFields, type VaultField, type VaultAttachment };
const CUSTOM_FIELD_RE = VAULT_CUSTOM_FIELD_RE;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
export const BRIDGE_HEADER = 'x-pi-dish-vault-bridge';
export const GRANT_WINDOW_MS = 15 * 60 * 1000;
export const SESSION_ATTACH_TTL_SEC = 86400;
export const LISTENER_STALE_MS = 45 * 1000;
export const BRIDGE_SEARCH_POLL_MS = 25 * 1000;
export const BRIDGE_SEARCH_TIMEOUT_MS = 15 * 1000;
export const MAX_REQUEST_LIFETIME_MS = 10 * 60 * 1000;
export const RECENT_LIMIT = 20;
export const VAULT_POLICY_FILE = 'policies.json';
export const VAULT_ENROLLED_FILE = 'enrolled.json';
export const VAULT_AUDIT_FILE = 'vault-audit.ndjson';
export const VAULT_SEARCH_AUDIT_FILE = 'vault-search-audit.ndjson';
export const VAULT_AUDIT_MAX_BYTES = 1024 * 1024;
export const VAULT_AUDIT_READ_MAX_BYTES = 2 * 1024 * 1024;
const AUDIT_READ_CHUNK_BYTES = 64 * 1024;
const AUDIT_DEFAULT_LIMIT = 100;
const AUDIT_MAX_LIMIT = 500;
const AUDIT_MAX_FIELDS = 64;
const MAX_ITEM_URIS = 64;
const MAX_URI_CHARS = 2048;
const MAX_ORIGIN_CHARS = 512;
const MAX_SESSION_REF_CHARS = 320;
const PUSH_BODY_CHARS = 180;
const ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const FINGERPRINT_RE = /^[0-9a-fA-F]{8,128}$/;
const POLICY_FINGERPRINT_RE = /^[0-9a-fA-F]{64}$/;
const POLICY_KEYS = new Set(['name', 'allowFolder', 'allowFolderId', 'allowedFields', 'allowWindow', 'allowCreate', 'requireOriginMatch']);

export interface VaultDevice { readonly name: string; readonly fingerprint: string }
export interface VaultSessionClaim { readonly ref: string; readonly name: string | null; readonly host: string | null }
export type VaultRequestStatus = 'pending' | 'approved' | 'denied' | 'expired';
export type VaultDecision = 'approve' | 'approve-window' | 'approve-session' | 'deny';
/** `release` hands existing fields to one command; `create` adds one login with a listener-generated password. */
export type VaultAction = 'release' | 'create' | 'search';
export type VaultOriginMatch = 'match' | 'mismatch' | 'no-origin';
export type VaultAuditEvent = 'request' | 'decision' | 'search';
export type VaultAuditActor = 'listener' | 'policy' | 'grant' | 'attachment' | 'operator' | 'timeout';
export type VaultSearchPath = 'bridge' | 'cli' | 'none';

export interface VaultDevicePolicy {
  readonly name?: string;
  readonly allowFolder?: string;
  readonly allowFolderId?: string;
  readonly allowedFields?: readonly VaultField[];
  readonly allowWindow?: boolean;
  readonly allowCreate?: boolean;
  readonly requireOriginMatch?: boolean;
}

export interface VaultAuditEntry {
  readonly ts: string;
  readonly event: VaultAuditEvent;
  readonly requestId: string;
  readonly action: VaultAction;
  readonly deviceFingerprint: string;
  readonly deviceName: string;
  readonly itemId: string | null;
  readonly itemName: string;
  readonly fields: readonly VaultField[];
  readonly folderId: string | null;
  readonly folder: string | null;
  readonly origin: string | null;
  readonly originMatch: VaultOriginMatch;
  readonly decision: string;
  readonly by: VaultAuditActor;
  readonly policyResult: string;
  readonly policyName: string | null;
  readonly sessionRef?: string;
  readonly resultCount?: number;
  readonly searchPath?: VaultSearchPath;
}

export interface VaultAuditQuery {
  readonly limit?: number;
  readonly device?: string;
  readonly decision?: string;
  readonly maxBytes?: number;
}

export interface VaultRequest {
  readonly id: string;
  readonly device: VaultDevice;
  readonly action: VaultAction;
  /** The existing item's Bitwarden id when reported by the listener; null for old listeners or `create`. */
  readonly itemId: string | null;
  /** The existing item's name, or the new login's name. */
  readonly item: string;
  /** The requested fields, or for `create` the fields the new login will have. */
  readonly fields: readonly VaultField[];
  /** The item's Bitwarden folder id when reported by the listener; enforced by id when present in policy. */
  readonly folderId: string | null;
  /** The item's folder name (display when folderId is enforced; exact untrimmed match otherwise) or destination folder (for `create`). */
  readonly folder: string | null;
  /** Optional target origin (`scheme://host[:port]`) for origin-checked requests. */
  readonly origin: string | null;
  /** Optional top-level page origin when the target form lives inside a cross-origin frame. */
  readonly topOrigin: string | null;
  /** Whether `origin` matched an `https:` stored URI of the item. */
  readonly originMatch: VaultOriginMatch;
  /** False for `create` or when device policy disables 15-minute windows. */
  readonly allowWindow: boolean;
  /** Device policy name when a policy entry governs this device; null when unrestricted. */
  readonly policyName: string | null;
  /** Policy verdict recorded when the request was admitted (`default` or `allowed`). */
  readonly policyResult: string;
  /** Requester-claimed; shown as such. */
  readonly reason: string | null;
  /** Requester-claimed; shown as such. */
  readonly session: VaultSessionClaim | null;
  readonly createdAt: number;
  readonly expiresAt: number;
  status: VaultRequestStatus;
  decidedAt: number | null;
  /** Approved by a grant rather than a decision. */
  auto: boolean;
  grantId: string | null;
}

export interface VaultGrant {
  readonly id: string;
  readonly device: VaultDevice;
  readonly itemId: string | null;
  readonly item: string;
  readonly fields: readonly VaultField[];
  readonly sessionRef: string | null;
  readonly origin: string | null;
  readonly createdAt: number;
  readonly expiresAt: number;
}

export interface VaultListenerStatus {
  readonly state: 'locked' | 'ready';
  readonly account: string | null;
  readonly devices: readonly VaultDevice[];
  readonly updatedAt: number;
}

export interface VaultOverview {
  readonly listener: (VaultListenerStatus & { readonly stale: boolean }) | null;
  readonly pending: readonly VaultRequest[];
  readonly recent: readonly VaultRequest[];
  readonly grants: readonly VaultGrant[];
  readonly attachments: readonly VaultAttachment[];
}

type Failure = { readonly ok: false; readonly status: 400 | 403 | 404 | 409 | 429 | 500 | 502 | 503; readonly error: string };
type Result<T> = { readonly ok: true; readonly value: T } | Failure;

export interface VaultApprovalPorts {
  /** Called once when a request becomes pending (never for grant auto-approvals or policy refusals). */
  notify(request: VaultRequest): void;
  now?(): number;
  policyFile?(): string;
  enrolledFile?(): string;
  auditFile?(): string;
  searchAuditFile?(): string;
  auditMaxBytes?: number;
  attachmentsFile?(): string;
  isPrivateSession?(sessionId: string): boolean;
  searchItems?(text: string): Promise<VaultSearchResult>;
  bridgeSearchPollMs?: number;
  bridgeSearchTimeoutMs?: number;
}

export interface VaultBridgeSearchJob { readonly id: string; readonly text: string }

export type VaultBridgePollResult = VaultBridgeSearchJob | null | 'evicted';

export interface VaultApprovals {
  overview(): VaultOverview;
  reportStatus(body: unknown): Result<VaultListenerStatus>;
  createRequest(body: unknown): Result<VaultRequest>;
  requestStatus(id: string): Result<VaultRequest>;
  abandon(id: string): Result<VaultRequest>;
  decide(id: string, decision: unknown, target?: unknown): Result<VaultRequest>;
  revokeGrant(id: string): Result<VaultGrant>;
  attach(body: unknown): Result<VaultAttachment>;
  removeAttachment(id: string): Result<VaultAttachment>;
  searchItems(body: unknown): Promise<Result<VaultSearchReply>>;
  pullBridgeSearch(onAbort?: (cancel: () => void) => void): Promise<VaultBridgePollResult>;
  completeBridgeSearch(id: string, body: unknown): Result<void>;
  audit(query?: VaultAuditQuery): readonly VaultAuditEntry[];
}

function fail(status: Failure['status'], error: string): Failure { return { ok: false, status, error }; }

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function boundedString(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text && text.length <= max ? text : null;
}

function cleanString(value: unknown, max: number): string | null {
  const text = boundedString(value, max);
  return text && !CONTROL_CHAR_RE.test(text) ? text : null;
}

/** Single-line non-blank string with NO trimming (preserves exact folder names and ids). */
function exactCleanString(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  if (!value.trim() || value.length > max || CONTROL_CHAR_RE.test(value)) return null;
  return value;
}

function optionalString(value: unknown, max: number): string | null | undefined {
  if (value === undefined || value === null || value === '') return null;
  return boundedString(value, max) ?? undefined;
}

function optionalCleanString(value: unknown, max: number): string | null | undefined {
  if (value === undefined || value === null || value === '') return null;
  return cleanString(value, max) ?? undefined;
}

function optionalExactCleanString(value: unknown, max: number): string | null | undefined {
  if (value === undefined || value === null || value === '') return null;
  return exactCleanString(value, max) ?? undefined;
}

function defaultPolicyFile(): string {
  return path.join(dishStore.dishDir(), 'vault', VAULT_POLICY_FILE);
}

function defaultEnrolledFile(policyPath: string): string {
  return path.join(path.dirname(policyPath), VAULT_ENROLLED_FILE);
}

function defaultAuditFile(): string {
  return path.join(dishStore.dishDir(), VAULT_AUDIT_FILE);
}

function decodeDevice(value: unknown): VaultDevice | null {
  const device = asRecord(value);
  const name = boundedString(device.name, 64);
  const fingerprint = typeof device.fingerprint === 'string' && FINGERPRINT_RE.test(device.fingerprint) ? device.fingerprint.toLowerCase() : null;
  return name && fingerprint ? { name, fingerprint } : null;
}

function sameFieldList(a: readonly VaultField[], b: readonly VaultField[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function decodeSession(value: unknown): VaultSessionClaim | null | undefined {
  if (value === undefined || value === null) return null;
  const session = asRecord(value);
  const ref = boundedString(session.ref, MAX_SESSION_REF_CHARS);
  const name = optionalString(session.name, 200);
  const host = optionalString(session.host, 100);
  if (!ref || name === undefined || host === undefined) return undefined;
  return { ref, name, host };
}

function decodeItemUris(value: unknown): readonly string[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_ITEM_URIS) return null;
  const uris: string[] = [];
  for (const entry of value) {
    const uri = cleanString(entry, MAX_URI_CHARS);
    if (!uri) return null;
    uris.push(uri);
  }
  return uris;
}

/** Parses a bare `http(s)://host[:port]` origin (no path, query, hash, userinfo, or wildcard authority). */
export function parseOrigin(raw: string): { readonly origin: string; readonly https: boolean } | null {
  if (!raw || raw.length > MAX_ORIGIN_CHARS || /[\u0000-\u0020\u007f]/.test(raw)) return null;
  if (!/^https?:\/\//i.test(raw) || raw.includes('?') || raw.includes('#') || raw.includes('@') || raw.includes('\\') || raw.includes('*') || /%2a/i.test(raw)) return null;
  let parsed: URL;
  try { parsed = new URL(raw); } catch { return null; }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  if (parsed.pathname !== '/' || !parsed.hostname || parsed.hostname.includes('*') || parsed.origin === 'null') return null;
  const afterScheme = raw.slice(parsed.protocol.length + 2);
  if (afterScheme.includes('/')) return null;
  return { origin: parsed.origin, https: parsed.protocol === 'https:' };
}

/** Extracts the exact `https:` origin of a stored Bitwarden URI; non-https, any userinfo (including empty `@`), wildcard authorities, or unparseable URIs yield null. */
export function httpsOriginOfUri(raw: string): string | null {
  if (!raw || raw.length > MAX_URI_CHARS || CONTROL_CHAR_RE.test(raw)) return null;
  const trimmed = raw.trim();
  if (!/^https:\/\//i.test(trimmed)) return null;
  const afterScheme = trimmed.slice('https://'.length);
  const authorityEnd = afterScheme.search(/[/?#\\]/);
  const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd);
  if (!authority || authority.includes('@') || authority.includes('*') || /%2a/i.test(authority)) return null;
  let parsed: URL;
  try { parsed = new URL(trimmed); } catch { return null; }
  if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.hostname.includes('*') || parsed.username || parsed.password || parsed.origin === 'null') return null;
  return parsed.origin;
}

/** Exact scheme+host+port (`https` only) match between a parsed request origin and an item's stored URIs. */
export function evaluateOriginMatch(
  origin: { readonly origin: string; readonly https: boolean } | null,
  itemUris: readonly string[],
): VaultOriginMatch {
  if (!origin) return 'no-origin';
  if (!origin.https || !itemUris.length) return 'mismatch';
  for (const uri of itemUris) {
    if (httpsOriginOfUri(uri) === origin.origin) return 'match';
  }
  return 'mismatch';
}

export type VaultPolicyLoadResult =
  | { readonly ok: true; readonly missing: boolean; readonly policies: ReadonlyMap<string, VaultDevicePolicy> }
  | { readonly ok: false; readonly error: string };

export type VaultEnrolledLoadResult =
  | { readonly state: 'ok'; readonly fingerprints: ReadonlySet<string> }
  | { readonly state: 'missing' }
  | { readonly state: 'error'; readonly error: string };

export type VaultPolicyResolution =
  | { readonly state: 'policy'; readonly policy: VaultDevicePolicy }
  | { readonly state: 'legacy' }
  | { readonly state: 'refused'; readonly policyResult: 'policy_config_error' | 'policy_missing_enrolled'; readonly error: string };

/** Writes `enrolled.json` atomically with strict 0600 permissions before rename. */
function persistEnrolledFingerprints(file: string, fingerprints: Iterable<string>): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const sorted = [...new Set(fingerprints)].sort();
  const payload = `${JSON.stringify({ fingerprints: sorted }, null, 2)}\n`;
  try {
    if ((fs.statSync(file).mode & 0o777) === 0o600 && fs.readFileSync(file, 'utf8') === payload) return;
  } catch {}
  const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    const fd = fs.openSync(tmp, 'wx', 0o600);
    try {
      fs.fchmodSync(fd, 0o600);
      fs.writeFileSync(fd, payload);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
    dishStore.syncDirectory(dir);
  } finally {
    try { fs.unlinkSync(tmp); } catch {}
  }
}

export function loadEnrolledFingerprints(file: string): VaultEnrolledLoadResult {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (isPlainObject(error) && error.code === 'ENOENT') return { state: 'missing' };
    return { state: 'error', error: `Could not read enrolled devices file: ${error instanceof Error ? error.message : String(error)}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { state: 'error', error: 'Enrolled devices file is not valid JSON' };
  }
  if (!isPlainObject(parsed) || !Array.isArray(parsed.fingerprints)) {
    return { state: 'error', error: 'Enrolled devices file must contain a "fingerprints" array' };
  }
  const fingerprints = new Set<string>();
  for (const raw of parsed.fingerprints) {
    if (typeof raw !== 'string' || !POLICY_FINGERPRINT_RE.test(raw)) {
      return { state: 'error', error: 'Enrolled devices file contains an invalid fingerprint' };
    }
    fingerprints.add(raw.toLowerCase());
  }
  return { state: 'ok', fingerprints };
}

/**
 * Loads per-device policies from `policies.json`. Policy keys must be 64-char
 * hex fingerprints (32-byte ids), normalized lowercase. On every successful
 * load of an existing policy file, persists the enrolled fingerprint set to
 * `enrolled.json` (0600, atomic).
 */
export function loadVaultPolicies(
  file: string = defaultPolicyFile(),
  enrolledPath: string | null = defaultEnrolledFile(file),
): VaultPolicyLoadResult {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (isPlainObject(error) && error.code === 'ENOENT') return { ok: true, missing: true, policies: new Map() };
    return { ok: false, error: `Could not read vault policies: ${error instanceof Error ? error.message : String(error)}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: 'Vault policy file is not valid JSON' };
  }
  if (!isPlainObject(parsed)) return { ok: false, error: 'Vault policy file must be a JSON object' };
  const topKeys = Object.keys(parsed);
  if (topKeys.length !== 1 || topKeys[0] !== 'devices' || !isPlainObject(parsed.devices)) {
    return { ok: false, error: 'Vault policy file must contain only a "devices" object' };
  }
  const policies = new Map<string, VaultDevicePolicy>();
  for (const [rawKey, rawEntry] of Object.entries(parsed.devices)) {
    if (!POLICY_FINGERPRINT_RE.test(rawKey)) {
      return { ok: false, error: `Invalid device fingerprint key in vault policies (must be 64 hex chars): ${rawKey}` };
    }
    const fingerprint = rawKey.toLowerCase();
    if (policies.has(fingerprint)) return { ok: false, error: `Duplicate device fingerprint in vault policies: ${fingerprint}` };
    if (!isPlainObject(rawEntry)) return { ok: false, error: `Policy for ${fingerprint} must be an object` };
    for (const key of Object.keys(rawEntry)) {
      if (!POLICY_KEYS.has(key)) return { ok: false, error: `Unknown policy key "${key}" for ${fingerprint}` };
    }
    let name: string | undefined;
    if (rawEntry.name !== undefined) {
      const value = cleanString(rawEntry.name, 64);
      if (!value) return { ok: false, error: `Invalid "name" in policy for ${fingerprint}` };
      name = value;
    }
    let allowFolder: string | undefined;
    if (rawEntry.allowFolder !== undefined) {
      const value = exactCleanString(rawEntry.allowFolder, 256);
      if (!value) return { ok: false, error: `Invalid "allowFolder" in policy for ${fingerprint}` };
      allowFolder = value;
    }
    let allowFolderId: string | undefined;
    if (rawEntry.allowFolderId !== undefined) {
      const value = exactCleanString(rawEntry.allowFolderId, 128);
      if (!value) return { ok: false, error: `Invalid "allowFolderId" in policy for ${fingerprint}` };
      allowFolderId = value;
    }
    let allowedFields: readonly VaultField[] | undefined;
    if (rawEntry.allowedFields !== undefined) {
      if (!Array.isArray(rawEntry.allowedFields)) return { ok: false, error: `Invalid "allowedFields" in policy for ${fingerprint}` };
      const fields = decodeVaultFieldList(rawEntry.allowedFields);
      if (!fields) return { ok: false, error: `Invalid field entry in "allowedFields" for ${fingerprint}` };
      allowedFields = fields;
    }
    let allowWindow: boolean | undefined;
    if (rawEntry.allowWindow !== undefined) {
      if (typeof rawEntry.allowWindow !== 'boolean') return { ok: false, error: `Invalid "allowWindow" in policy for ${fingerprint}` };
      allowWindow = rawEntry.allowWindow;
    }
    let allowCreate: boolean | undefined;
    if (rawEntry.allowCreate !== undefined) {
      if (typeof rawEntry.allowCreate !== 'boolean') return { ok: false, error: `Invalid "allowCreate" in policy for ${fingerprint}` };
      allowCreate = rawEntry.allowCreate;
    }
    let requireOriginMatch: boolean | undefined;
    if (rawEntry.requireOriginMatch !== undefined) {
      if (typeof rawEntry.requireOriginMatch !== 'boolean') return { ok: false, error: `Invalid "requireOriginMatch" in policy for ${fingerprint}` };
      requireOriginMatch = rawEntry.requireOriginMatch;
    }
    policies.set(fingerprint, {
      ...(name !== undefined ? { name } : {}),
      ...(allowFolder !== undefined ? { allowFolder } : {}),
      ...(allowFolderId !== undefined ? { allowFolderId } : {}),
      ...(allowedFields !== undefined ? { allowedFields } : {}),
      ...(allowWindow !== undefined ? { allowWindow } : {}),
      ...(allowCreate !== undefined ? { allowCreate } : {}),
      ...(requireOriginMatch !== undefined ? { requireOriginMatch } : {}),
    });
  }
  if (enrolledPath !== null) {
    try {
      persistEnrolledFingerprints(enrolledPath, policies.keys());
    } catch (error) {
      console.error(`[vault] could not persist enrolled devices: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { ok: true, missing: false, policies };
}

/**
 * Resolves effective policy authority for one device fingerprint:
 * - Valid `policies.json`: enforces the device's entry (or legacy if unlisted).
 * - Missing or malformed `policies.json`: refuses any fingerprint present in
 *   `enrolled.json` (or already admitted under a policy), while never-enrolled
 *   devices keep the legacy path.
 * - Missing `policies.json` + unreadable `enrolled.json`: logs and falls back to legacy.
 */
export function resolveDevicePolicy(
  fingerprint: string,
  policyPath: string = defaultPolicyFile(),
  enrolledPath: string = defaultEnrolledFile(policyPath),
  knownRestricted = false,
): VaultPolicyResolution {
  const normalized = fingerprint.toLowerCase();
  const loaded = loadVaultPolicies(policyPath, enrolledPath);
  if (loaded.ok) {
    if (!loaded.missing) {
      const policy = loaded.policies.get(normalized);
      return policy ? { state: 'policy', policy } : { state: 'legacy' };
    }
    const enrolled = loadEnrolledFingerprints(enrolledPath);
    if (enrolled.state === 'ok') {
      if (enrolled.fingerprints.has(normalized) || knownRestricted) {
        return {
          state: 'refused',
          policyResult: 'policy_missing_enrolled',
          error: 'Vault policy file is missing for an enrolled device; refusing request',
        };
      }
      return { state: 'legacy' };
    }
    if (enrolled.state === 'error') {
      console.error(`[vault] unreadable enrolled.json with missing policies.json: ${enrolled.error}`);
    }
    if (knownRestricted) {
      return {
        state: 'refused',
        policyResult: 'policy_missing_enrolled',
        error: 'Vault policy file is missing for an enrolled device; refusing request',
      };
    }
    return { state: 'legacy' };
  }

  // policies.json exists but is malformed or unreadable.
  const enrolled = loadEnrolledFingerprints(enrolledPath);
  console.error(`[vault] invalid policies.json: ${loaded.error}`);
  if (enrolled.state === 'ok') {
    if (enrolled.fingerprints.has(normalized) || knownRestricted) {
      return {
        state: 'refused',
        policyResult: 'policy_config_error',
        error: 'Vault policy configuration is invalid for an enrolled device; refusing request',
      };
    }
    return { state: 'legacy' };
  }
  if (enrolled.state === 'missing') {
    if (knownRestricted) {
      return {
        state: 'refused',
        policyResult: 'policy_config_error',
        error: 'Vault policy configuration is invalid for an enrolled device; refusing request',
      };
    }
    return { state: 'legacy' };
  }
  console.error(`[vault] unreadable enrolled.json while policies.json is invalid: ${enrolled.error}`);
  return {
    state: 'refused',
    policyResult: 'policy_config_error',
    error: 'Vault policy configuration and enrollment list are unreadable; refusing request',
  };
}

interface PolicyEvaluationInput {
  readonly action: VaultAction;
  readonly folderId: string | null;
  readonly folder: string | null;
  readonly fields: readonly VaultField[];
  readonly parsedOrigin: { readonly origin: string; readonly https: boolean } | null;
  readonly itemUris: readonly string[];
  readonly originMatch: VaultOriginMatch;
}

type PolicyEvaluation =
  | { readonly ok: true; readonly policyName: string | null; readonly policyResult: 'default' | 'allowed'; readonly allowWindow: boolean }
  | { readonly ok: false; readonly policyName: string; readonly policyResult: string; readonly error: string };

function evaluateDevicePolicy(
  policy: VaultDevicePolicy | undefined,
  input: PolicyEvaluationInput,
): PolicyEvaluation {
  if (!policy) {
    return { ok: true, policyName: null, policyResult: 'default', allowWindow: input.action === 'release' };
  }
  const policyName = policy.name ?? 'restricted';
  if (input.action === 'create' && policy.allowCreate === false) {
    return { ok: false, policyName, policyResult: 'denied:create_not_allowed', error: 'Policy refuses item creation for this device' };
  }
  if (policy.allowFolderId !== undefined) {
    // Enforced strictly by Bitwarden folder id; folder name is display-only.
    if (input.folderId !== policy.allowFolderId) {
      return {
        ok: false,
        policyName,
        policyResult: 'denied:folder_not_allowed',
        error: 'Policy allows only items in the configured folder id',
      };
    }
  } else if (policy.allowFolder !== undefined && input.folder !== policy.allowFolder) {
    return {
      ok: false,
      policyName,
      policyResult: 'denied:folder_not_allowed',
      error: `Policy allows only items in folder "${policy.allowFolder}"`,
    };
  }
  if (policy.allowedFields !== undefined) {
    const allowed = new Set<VaultField>(policy.allowedFields);
    const disallowed = input.fields.filter(field => !allowed.has(field));
    if (disallowed.length) {
      return {
        ok: false,
        policyName,
        policyResult: 'denied:field_not_allowed',
        error: `Policy refuses requested field(s): ${disallowed.join(', ')}`,
      };
    }
  }
  if (policy.requireOriginMatch === true) {
    if (!input.parsedOrigin) {
      return { ok: false, policyName, policyResult: 'denied:origin_required', error: 'Policy requires a request origin' };
    }
    if (!input.parsedOrigin.https) {
      return { ok: false, policyName, policyResult: 'denied:origin_not_https', error: 'Policy requires an https origin' };
    }
    if (!input.itemUris.length) {
      return { ok: false, policyName, policyResult: 'denied:item_has_no_uri', error: 'Policy refuses items with no stored URI' };
    }
    if (input.originMatch !== 'match') {
      return { ok: false, policyName, policyResult: 'denied:origin_mismatch', error: 'Request origin does not match any stored https URI of the item' };
    }
  }
  return {
    ok: true,
    policyName,
    policyResult: 'allowed',
    allowWindow: input.action === 'release' && policy.allowWindow !== false,
  };
}

function truncateString(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

function truncateOptionalString(value: string | null, max: number): string | null {
  return value === null ? null : truncateString(value, max);
}

function projectAuditFields(fields: readonly VaultField[]): readonly VaultField[] {
  return fields.slice(0, AUDIT_MAX_FIELDS).map(field => truncateString(field, 136) as VaultField);
}

/** Projects and bounds an audit entry to the strict non-secret allowlist. */
function projectAuditEntry(entry: VaultAuditEntry): VaultAuditEntry {
  return {
    ts: truncateString(entry.ts, 64),
    event: entry.event,
    requestId: truncateString(entry.requestId, 64),
    action: entry.action,
    deviceFingerprint: truncateString(entry.deviceFingerprint, 128),
    deviceName: truncateString(entry.deviceName, 64),
    itemId: truncateOptionalString(entry.itemId, 128),
    itemName: truncateString(entry.itemName, 256),
    fields: projectAuditFields(entry.fields),
    folderId: truncateOptionalString(entry.folderId, 128),
    folder: truncateOptionalString(entry.folder, 256),
    origin: truncateOptionalString(entry.origin, MAX_ORIGIN_CHARS),
    originMatch: entry.originMatch,
    decision: truncateString(entry.decision, 64),
    by: entry.by,
    policyResult: truncateString(entry.policyResult, 128),
    policyName: truncateOptionalString(entry.policyName, 64),
    ...(entry.sessionRef ? { sessionRef: truncateString(entry.sessionRef, MAX_SESSION_REF_CHARS) } : {}),
    ...(typeof entry.resultCount === 'number' && Number.isInteger(entry.resultCount) && entry.resultCount >= 0 ? { resultCount: entry.resultCount } : {}),
    ...(entry.searchPath === 'bridge' || entry.searchPath === 'cli' || entry.searchPath === 'none' ? { searchPath: entry.searchPath } : {}),
  };
}

const VALID_AUDIT_ACTORS = new Set<VaultAuditActor>(['listener', 'policy', 'grant', 'attachment', 'operator', 'timeout']);

/** Projects a parsed JSON record from disk through the exact same allowlist and bounds used on write. */
function projectAuditEntryFromUnknown(raw: unknown): VaultAuditEntry | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.ts !== 'string' || typeof raw.requestId !== 'string' || typeof raw.decision !== 'string') return null;
  if (raw.event !== 'request' && raw.event !== 'decision' && raw.event !== 'search') return null;
  if (raw.action !== 'release' && raw.action !== 'create' && raw.action !== 'search') return null;
  if (typeof raw.deviceFingerprint !== 'string' || typeof raw.deviceName !== 'string' || typeof raw.itemName !== 'string') return null;
  if (!Array.isArray(raw.fields)) return null;
  const fields: VaultField[] = [];
  for (const field of raw.fields.slice(0, AUDIT_MAX_FIELDS)) {
    if (typeof field !== 'string') continue;
    if (VAULT_FIELDS.includes(field as typeof VAULT_FIELDS[number]) || CUSTOM_FIELD_RE.test(field)) {
      fields.push(truncateString(field, 136) as VaultField);
    }
  }
  const originMatch: VaultOriginMatch = raw.originMatch === 'match' || raw.originMatch === 'mismatch' || raw.originMatch === 'no-origin'
    ? raw.originMatch
    : 'no-origin';
  if (typeof raw.by !== 'string' || !VALID_AUDIT_ACTORS.has(raw.by as VaultAuditActor)) return null;
  if (typeof raw.policyResult !== 'string') return null;
  return projectAuditEntry({
    ts: raw.ts,
    event: raw.event,
    requestId: raw.requestId,
    action: raw.action,
    deviceFingerprint: raw.deviceFingerprint,
    deviceName: raw.deviceName,
    itemId: typeof raw.itemId === 'string' ? raw.itemId : null,
    itemName: raw.itemName,
    fields,
    folderId: typeof raw.folderId === 'string' ? raw.folderId : null,
    folder: typeof raw.folder === 'string' ? raw.folder : null,
    origin: typeof raw.origin === 'string' ? raw.origin : null,
    originMatch,
    decision: raw.decision,
    by: raw.by as VaultAuditActor,
    policyResult: raw.policyResult,
    policyName: typeof raw.policyName === 'string' ? raw.policyName : null,
    ...(typeof raw.sessionRef === 'string' && raw.sessionRef ? { sessionRef: raw.sessionRef } : {}),
    ...(typeof raw.resultCount === 'number' && Number.isInteger(raw.resultCount) && raw.resultCount >= 0 ? { resultCount: raw.resultCount } : {}),
    ...(raw.searchPath === 'bridge' || raw.searchPath === 'cli' || raw.searchPath === 'none' ? { searchPath: raw.searchPath } : {}),
  });
}

/**
 * Appends one projected, bounded secret-free audit line (0600), rotating to `.1`
 * against the projected post-append size. If rotation fails while the file would
 * exceed `maxBytes`, refuses to append, logs the error, and throws.
 */
function appendVaultAudit(file: string, entry: VaultAuditEntry, maxBytes: number): void {
  const line = `${JSON.stringify(projectAuditEntry(entry))}\n`;
  const lineBytes = Buffer.byteLength(line, 'utf8');
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  let currentSize = 0;
  try {
    currentSize = fs.statSync(file).size;
  } catch (error) {
    if (!isPlainObject(error) || error.code !== 'ENOENT') throw error;
  }
  if (currentSize > 0 && currentSize + lineBytes > maxBytes) {
    try {
      fs.renameSync(file, `${file}.1`);
      fs.chmodSync(`${file}.1`, 0o600);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      console.error(`[vault] audit rotate failed while over cap: ${detail}`);
      throw new Error(`Vault audit rotation failed while over size cap: ${detail}`);
    }
  }
  const fd = fs.openSync(file, 'a', 0o600);
  try {
    fs.fchmodSync(fd, 0o600);
    fs.writeSync(fd, line);
  } finally {
    fs.closeSync(fd);
  }
}

function collectAuditTailFromFile(
  file: string,
  budgetBytes: number,
  limit: number,
  filter: { readonly device?: string; readonly decision?: string },
  out: VaultAuditEntry[],
): number {
  if (budgetBytes <= 0 || out.length >= limit) return budgetBytes;
  let fd: number;
  try {
    fd = fs.openSync(file, 'r');
  } catch (error) {
    if (isPlainObject(error) && error.code === 'ENOENT') return budgetBytes;
    throw error;
  }
  try {
    const size = fs.fstatSync(fd).size;
    if (size <= 0) return budgetBytes;
    const stopAt = Math.max(0, size - budgetBytes);
    let pos = size;
    let carry: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    let remaining = budgetBytes;

    const acceptLine = (rawLine: Buffer): void => {
      const trimmed = rawLine.toString('utf8').trim();
      if (!trimmed) return;
      try {
        const projected = projectAuditEntryFromUnknown(JSON.parse(trimmed));
        if (!projected) return;
        if (filter.device && projected.deviceFingerprint !== filter.device) return;
        if (filter.decision && projected.decision !== filter.decision) return;
        out.push(projected);
      } catch {
        // Ignore a corrupt or truncated line rather than failing the whole read.
      }
    };

    while (pos > stopAt && out.length < limit) {
      const readSize = Math.min(AUDIT_READ_CHUNK_BYTES, pos - stopAt);
      pos -= readSize;
      const buf = Buffer.allocUnsafe(readSize);
      const bytesRead = fs.readSync(fd, buf, 0, readSize, pos);
      remaining -= bytesRead;
      const slice = bytesRead === readSize ? buf : buf.subarray(0, bytesRead);
      const combined = carry.length ? Buffer.concat([slice, carry]) : slice;
      let lineEnd = combined.length;
      let idx = lineEnd > 0 ? combined.lastIndexOf(0x0a, lineEnd - 1) : -1;
      while (idx !== -1) {
        acceptLine(combined.subarray(idx + 1, lineEnd));
        if (out.length >= limit) return Math.max(0, remaining);
        lineEnd = idx;
        idx = lineEnd > 0 ? combined.lastIndexOf(0x0a, lineEnd - 1) : -1;
      }
      carry = combined.subarray(0, lineEnd);
    }
    // Emit leading line only if we reached byte 0 without cutting mid-line at the byte budget.
    if (pos === 0 && stopAt === 0 && carry.length && out.length < limit) {
      acceptLine(carry);
    }
    return Math.max(0, remaining);
  } finally {
    fs.closeSync(fd);
  }
}

/** Tail-reads newest-first audit entries within a bounded byte budget (~2 MiB default), stopping once `limit` is reached. */
export function readVaultAudit(file: string = defaultAuditFile(), query: VaultAuditQuery = {}): readonly VaultAuditEntry[] {
  const limit = Math.min(AUDIT_MAX_LIMIT, Math.max(1, Number.isInteger(query.limit) ? query.limit! : AUDIT_DEFAULT_LIMIT));
  const budget = Math.max(1, Number.isInteger(query.maxBytes) ? query.maxBytes! : VAULT_AUDIT_READ_MAX_BYTES);
  const filter = { device: query.device?.toLowerCase(), decision: query.decision };
  const entries: VaultAuditEntry[] = [];
  const remaining = collectAuditTailFromFile(file, budget, limit, filter, entries);
  if (entries.length < limit && remaining > 0) {
    collectAuditTailFromFile(`${file}.1`, remaining, limit, filter, entries);
  }
  return entries;
}

function shortRefDisplay(ref: string): string {
  const slash = ref.lastIndexOf('/');
  const id = slash > 0 ? ref.slice(slash + 1) : ref;
  const short = shortSessionRef(id);
  return slash > 0 ? `${ref.slice(0, slash)}/${short}` : short;
}

/** Notification for a pending request; the reason is the agent's claim, so it follows the facts. */
export function vaultPushPayload(request: VaultRequest): Omit<PushPayload, 'hostId'> {
  const who = request.session?.name || (request.session?.ref ? shortRefDisplay(request.session.ref) : undefined);
  const lead = who ? `${who} on ${request.device.name}` : request.device.name;
  let body = request.action === 'create'
    ? `${lead} wants to create ${request.item} in ${request.folder} (${request.fields.join(', ')})`
    : `${lead} wants ${request.item} (${request.fields.join(', ')})`;
  if (request.origin) {
    const topSuffix = request.topOrigin && request.topOrigin !== request.origin ? ` (page ${request.topOrigin})` : '';
    const badge = request.originMatch === 'match' ? ' [origin matched]' : request.originMatch === 'mismatch' ? ' [origin mismatch]' : '';
    body += ` on ${request.origin}${topSuffix}${badge}`;
  }
  if (request.reason) body += ` — ${request.reason}`;
  if (body.length > PUSH_BODY_CHARS) body = `${body.slice(0, PUSH_BODY_CHARS - 1)}…`;
  return { kind: 'vault', title: request.action === 'create' ? 'Vault create request' : 'Vault request', body, sessionId: null, tag: `vault:${request.id}`, vaultRequestId: request.id };
}

export function createVaultApprovals(ports: VaultApprovalPorts): VaultApprovals {
  const now = ports.now || Date.now;
  const policyFile = ports.policyFile || defaultPolicyFile;
  const enrolledFile = ports.enrolledFile || (() => defaultEnrolledFile(policyFile()));
  const auditFile = ports.auditFile || defaultAuditFile;
  const searchAuditFile = ports.searchAuditFile || (() => path.join(path.dirname(auditFile()), VAULT_SEARCH_AUDIT_FILE));
  const auditMaxBytes = ports.auditMaxBytes ?? VAULT_AUDIT_MAX_BYTES;
  const attachments = createVaultAttachments({
    file: ports.attachmentsFile || (() => path.join(path.dirname(policyFile()), VAULT_ATTACHMENTS_FILE)),
    now,
  });
  const requests = new Map<string, VaultRequest>();
  const requestMeta = new Map<string, PolicyEvaluationInput>();
  const grants = new Map<string, VaultGrant>();
  const bridgeSearchPollMs = ports.bridgeSearchPollMs ?? BRIDGE_SEARCH_POLL_MS;
  const bridgeSearchTimeoutMs = ports.bridgeSearchTimeoutMs ?? BRIDGE_SEARCH_TIMEOUT_MS;
  let listener: VaultListenerStatus | null = null;
  let listenerBridgeSearch = false;
  let bridgeSearchSeenAt = 0;
  let pendingSearch: {
    readonly id: string; readonly text: string; pickedUp: boolean;
    readonly resolve: (result: Result<VaultSearchReply>) => void; readonly timer: ReturnType<typeof setTimeout>;
  } | null = null;
  let searchWaiter: {
    readonly deliver: (job: VaultBridgePollResult) => void; readonly timer: ReturnType<typeof setTimeout>;
  } | null = null;

  function settlePendingSearch(result: Result<VaultSearchReply>): void {
    if (!pendingSearch) return;
    const current = pendingSearch;
    pendingSearch = null;
    clearTimeout(current.timer);
    current.resolve(result);
  }
  function clearSearchWaiter(job: VaultBridgePollResult): void {
    if (!searchWaiter) return;
    const current = searchWaiter;
    searchWaiter = null;
    clearTimeout(current.timer);
    current.deliver(job);
  }

  // Prime enrolled.json on startup if a valid policies.json already exists.
  loadVaultPolicies(policyFile(), enrolledFile());

  function recordAuditStrict(entry: Omit<VaultAuditEntry, 'ts'>, at: number): { readonly ok: true } | { readonly ok: false; readonly error: string } {
    try {
      appendVaultAudit(auditFile(), { ts: new Date(at).toISOString(), ...entry }, auditMaxBytes);
      return { ok: true };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      console.error(`[vault] audit write failed: ${detail}`);
      return { ok: false, error: detail };
    }
  }

  function recordAuditBestEffort(entry: Omit<VaultAuditEntry, 'ts'>, at: number): void {
    recordAuditStrict(entry, at);
  }

  function requestAuditBase(request: VaultRequest): Omit<VaultAuditEntry, 'ts' | 'event' | 'decision' | 'by'> {
    return {
      requestId: request.id,
      action: request.action,
      deviceFingerprint: request.device.fingerprint,
      deviceName: request.device.name,
      itemId: request.itemId,
      itemName: request.item,
      fields: request.fields,
      folderId: request.folderId,
      folder: request.folder,
      origin: request.origin,
      originMatch: request.originMatch,
      policyResult: request.policyResult,
      policyName: request.policyName,
    };
  }

  function settle(request: VaultRequest, status: Exclude<VaultRequestStatus, 'pending'>, at: number): void {
    request.status = status;
    request.decidedAt = at;
  }

  /** Expires overdue requests and grants, and trims decided history. */
  function sweep(): void {
    const at = now();
    for (const request of requests.values()) {
      if (request.status === 'pending' && request.expiresAt <= at) {
        settle(request, 'expired', at);
        recordAuditBestEffort({ ...requestAuditBase(request), event: 'decision', decision: 'expired', by: 'timeout' }, at);
      }
    }
    for (const grant of grants.values()) if (grant.expiresAt <= at) grants.delete(grant.id);
    const decided = [...requests.values()].filter(request => request.status !== 'pending')
      .sort((a, b) => (b.decidedAt ?? 0) - (a.decidedAt ?? 0));
    for (const stale of decided.slice(RECENT_LIMIT)) {
      requests.delete(stale.id);
      requestMeta.delete(stale.id);
    }
  }

  function find(id: string): Result<VaultRequest> {
    sweep();
    const request = requests.get(id);
    return request ? { ok: true, value: request } : fail(404, 'Unknown vault request');
  }

  return {
    overview() {
      sweep();
      const all = [...requests.values()];
      const projectPending = (request: VaultRequest): VaultRequest => {
        if (!request.allowWindow) return request;
        // Re-check current policy so the UI never offers a window the server would reject.
        const resolved = resolveDevicePolicy(request.device.fingerprint, policyFile(), enrolledFile(), request.policyName !== null);
        if (resolved.state === 'refused') return { ...request, allowWindow: false };
        if (resolved.state === 'policy') {
          const meta = requestMeta.get(request.id);
          const verdict = meta ? evaluateDevicePolicy(resolved.policy, meta) : null;
          if (!verdict || !verdict.ok || !verdict.allowWindow) return { ...request, allowWindow: false };
        }
        return request;
      };
      return {
        listener: listener ? { ...listener, stale: now() - listener.updatedAt > LISTENER_STALE_MS } : null,
        pending: all.filter(request => request.status === 'pending').sort((a, b) => a.createdAt - b.createdAt).map(projectPending),
        recent: all.filter(request => request.status !== 'pending').sort((a, b) => (b.decidedAt ?? 0) - (a.decidedAt ?? 0)),
        grants: [...grants.values()].sort((a, b) => a.expiresAt - b.expiresAt),
        attachments: attachments.list(),
      };
    },

    reportStatus(body) {
      const status = asRecord(body);
      const state = status.state;
      if (state !== 'locked' && state !== 'ready') return fail(400, "state must be 'locked' or 'ready'");
      const account = optionalString(status.account, 200);
      if (account === undefined) return fail(400, 'account must be a short string');
      const rawDevices = status.devices ?? [];
      if (!Array.isArray(rawDevices) || rawDevices.length > 64) return fail(400, 'devices must be a list');
      const devices = rawDevices.map(decodeDevice);
      if (devices.some(device => !device)) return fail(400, 'each device needs a name and a hex fingerprint');
      listener = { state, account, devices: devices as VaultDevice[], updatedAt: now() };
      listenerBridgeSearch = status.bridgeSearch === true;
      if (state === 'locked') settlePendingSearch(fail(409, 'Vault is locked'));
      return { ok: true, value: listener };
    },

    createRequest(body) {
      sweep();
      const input = asRecord(body);
      const id = typeof input.id === 'string' && ID_RE.test(input.id) ? input.id : null;
      if (!id) return fail(400, 'id must be 8-64 letters, digits or dashes');
      if (requests.has(id)) return fail(409, 'Duplicate vault request id');
      const device = decodeDevice(input.device);
      if (!device) return fail(400, 'device needs a name and a hex fingerprint');
      const action = input.action ?? 'release';
      if (action !== 'release' && action !== 'create') return fail(400, "action must be 'release' or 'create'");
      const item = boundedString(input.item, 256);
      if (!item) return fail(400, 'item is required');
      const itemId = optionalCleanString(input.itemId, 128);
      if (itemId === undefined) return fail(400, 'itemId must be a short single-line string');
      const folderId = optionalExactCleanString(input.folderId, 128);
      if (folderId === undefined) return fail(400, 'folderId must be a short single-line string');
      const folder = action === 'create'
        ? exactCleanString(input.folder, 256)
        : optionalExactCleanString(input.folder, 256);
      if (action === 'create' && !folder) return fail(400, 'a create names its folder');
      if (folder === undefined) return fail(400, 'folder must be a short single-line string');
      const fields = decodeVaultFields(input.fields);
      if (!fields) return fail(400, `fields must be distinct values from: ${VAULT_FIELDS.join(', ')}, field:<name>`);
      const rawOrigin = optionalCleanString(input.origin, MAX_ORIGIN_CHARS);
      if (rawOrigin === undefined) return fail(400, 'origin must be a bare http(s) origin (scheme://host[:port])');
      const parsedOrigin = rawOrigin ? parseOrigin(rawOrigin) : null;
      if (rawOrigin && !parsedOrigin) return fail(400, 'origin must be a bare http(s) origin (scheme://host[:port])');
      const rawTopOrigin = optionalCleanString(input.topOrigin, MAX_ORIGIN_CHARS);
      if (rawTopOrigin === undefined) return fail(400, 'topOrigin must be a bare http(s) origin (scheme://host[:port])');
      const parsedTopOrigin = rawTopOrigin ? parseOrigin(rawTopOrigin) : null;
      if (rawTopOrigin && !parsedTopOrigin) return fail(400, 'topOrigin must be a bare http(s) origin (scheme://host[:port])');
      const itemUris = decodeItemUris(input.itemUris);
      if (!itemUris) return fail(400, 'itemUris must be an array of up to 64 URI strings');
      const reason = optionalString(input.reason, 500);
      if (reason === undefined) return fail(400, 'reason must be at most 500 characters');
      const session = decodeSession(input.session);
      if (session === undefined) return fail(400, 'session needs a ref (name and host optional)');
      const at = now();
      const expiresAt = typeof input.expiresAt === 'number' && Number.isFinite(input.expiresAt) ? input.expiresAt : NaN;
      if (!(expiresAt > at)) return fail(400, 'expiresAt must be a future epoch-millisecond time');

      const origin = parsedOrigin?.origin ?? null;
      const topOrigin = parsedTopOrigin?.origin ?? null;
      const originMatch = evaluateOriginMatch(parsedOrigin, itemUris);
      const evalMeta: PolicyEvaluationInput = { action, folderId, folder, fields, parsedOrigin, itemUris, originMatch };
      const resolved = resolveDevicePolicy(device.fingerprint, policyFile(), enrolledFile(), false);
      if (resolved.state === 'refused') {
        recordAuditBestEffort({
          event: 'request',
          requestId: id,
          action,
          deviceFingerprint: device.fingerprint,
          deviceName: device.name,
          itemId,
          itemName: item,
          fields,
          folderId,
          folder,
          origin,
          originMatch,
          decision: 'refused',
          by: 'policy',
          policyResult: resolved.policyResult,
          policyName: null,
        }, at);
        return fail(500, resolved.error);
      }

      const policy = resolved.state === 'policy' ? resolved.policy : undefined;
      const verdict = evaluateDevicePolicy(policy, evalMeta);
      if (!verdict.ok) {
        recordAuditBestEffort({
          event: 'request',
          requestId: id,
          action,
          deviceFingerprint: device.fingerprint,
          deviceName: device.name,
          itemId,
          itemName: item,
          fields,
          folderId,
          folder,
          origin,
          originMatch,
          decision: 'refused',
          by: 'policy',
          policyResult: verdict.policyResult,
          policyName: verdict.policyName,
        }, at);
        return fail(403, verdict.error);
      }

      const request: VaultRequest = {
        id,
        device,
        action,
        itemId,
        item,
        fields,
        folderId,
        folder,
        origin,
        topOrigin,
        originMatch,
        allowWindow: verdict.allowWindow,
        policyName: verdict.policyName,
        policyResult: verdict.policyResult,
        reason,
        session,
        createdAt: at,
        expiresAt: Math.min(expiresAt, at + MAX_REQUEST_LIFETIME_MS),
        status: 'pending',
        decidedAt: null,
        auto: false,
        grantId: null,
      };
      // Attachments match first (device + full native id > 8 chars + itemId + field subset,
      // never on origin mismatch); grants cover exact session/item/fields/origin.
      const claimed = session ? session.ref.slice(session.ref.lastIndexOf('/') + 1) : null;
      const attachment = request.allowWindow && itemId !== null && claimed && claimed.length > 8 && originMatch !== 'mismatch'
        ? attachments.match({ fingerprint: device.fingerprint, nativeId: claimed, itemId, fields }) : null;
      const grant = !attachment && request.allowWindow ? [...grants.values()].find(candidate => candidate.device.fingerprint === device.fingerprint
        && (itemId !== null ? candidate.itemId === itemId : (candidate.itemId === null && candidate.item === item))
        && sameFieldList(candidate.fields, fields)
        && candidate.sessionRef === (session?.ref ?? null)
        && candidate.origin === origin) : undefined;
      const matched = attachment ?? grant;
      if (matched) {
        // Audit MUST be written before publishing an auto-approval.
        const written = recordAuditStrict({
          ...requestAuditBase(request), event: 'request', decision: 'approved',
          by: attachment ? 'attachment' : 'grant',
          ...(attachment && session ? { sessionRef: session.ref } : {}),
        }, at);
        if (!written.ok) return fail(500, 'Could not write vault audit record; refusing auto-approval');
        settle(request, 'approved', at);
        request.auto = true;
        request.grantId = matched.id;
        requests.set(id, request);
        requestMeta.set(id, evalMeta);
        if (attachment) attachments.recordUse(attachment.id, at);
      } else {
        requests.set(id, request);
        requestMeta.set(id, evalMeta);
        recordAuditBestEffort({ ...requestAuditBase(request), event: 'request', decision: 'pending', by: 'listener' }, at);
        ports.notify(request);
      }
      return { ok: true, value: request };
    },

    requestStatus: find,

    abandon(id) {
      const found = find(id);
      if (found.ok && found.value.status === 'pending') {
        const at = now();
        settle(found.value, 'expired', at);
        recordAuditBestEffort({ ...requestAuditBase(found.value), event: 'decision', decision: 'abandoned', by: 'listener' }, at);
      }
      return found;
    },

    decide(id, decision, target) {
      if (decision !== 'approve' && decision !== 'approve-window' && decision !== 'approve-session' && decision !== 'deny') {
        return fail(400, "decision must be 'approve', 'approve-window', 'approve-session' or 'deny'");
      }
      const found = find(id);
      if (!found.ok) return found;
      const request = found.value;
      if (request.status !== 'pending') return fail(409, `This request is already ${request.status}`);

      // Deny must always work, even if policy is unreadable or audit write fails.
      if (decision === 'deny') {
        const at = now();
        settle(request, 'denied', at);
        recordAuditBestEffort({ ...requestAuditBase(request), event: 'decision', decision: 'denied', by: 'operator' }, at);
        return { ok: true, value: request };
      }

      const standing = decision === 'approve-window' || decision === 'approve-session';
      if (standing && request.action === 'create') {
        return fail(400, 'A create is approved once; it opens no window');
      }

      const at = now();
      const meta = requestMeta.get(request.id);
      if (!meta) return fail(500, 'Missing immutable request metadata; refusing approval');

      // Reload policy and re-evaluate the FULL policy before approve, approve-window, and approve-session.
      const resolved = resolveDevicePolicy(request.device.fingerprint, policyFile(), enrolledFile(), request.policyName !== null);
      if (resolved.state === 'refused') {
        recordAuditBestEffort({
          ...requestAuditBase(request),
          event: 'decision',
          decision: 'refused',
          by: 'policy',
          policyResult: resolved.policyResult,
        }, at);
        return fail(500, resolved.error);
      }
      const currentPolicy = resolved.state === 'policy' ? resolved.policy : undefined;
      const verdict = evaluateDevicePolicy(currentPolicy, meta);
      if (!verdict.ok) {
        recordAuditBestEffort({
          ...requestAuditBase(request),
          event: 'decision',
          decision: 'refused',
          by: 'policy',
          policyResult: verdict.policyResult,
          policyName: verdict.policyName,
        }, at);
        return fail(403, verdict.error);
      }
      if (standing && (!request.allowWindow || !verdict.allowWindow)) {
        recordAuditBestEffort({
          ...requestAuditBase(request),
          event: 'decision',
          decision: 'window-refused',
          by: 'policy',
          policyResult: 'denied:window_not_allowed',
          policyName: verdict.policyName ?? request.policyName ?? 'restricted',
        }, at);
        return fail(400, 'Window approvals are disabled by policy for this device');
      }

      let sessionAttach: DecodedAttachRequest | null = null;
      if (decision === 'approve-session') {
        if (resolved.state === 'legacy' && (!loadVaultPolicies(policyFile(), null).ok || loadEnrolledFingerprints(enrolledFile()).state === 'error')) return fail(403, 'Vault policy configuration is invalid; refusing attachment');
        if (request.originMatch === 'mismatch' || CONTROL_CHAR_RE.test(request.device.name)) return fail(400, 'Request cannot be attached to a session');
        const body = asRecord(target);
        const parsed = decodeAttachRequest({ hostId: body.hostId, sessionId: body.sessionId, sessionName: body.sessionName, device: request.device.fingerprint, itemId: request.itemId, item: request.item, fields: request.fields, ttlSec: SESSION_ATTACH_TTL_SEC });
        if (!parsed.ok) return parsed;
        const claimed = request.session ? request.session.ref.slice(request.session.ref.lastIndexOf('/') + 1) : '';
        if (claimed.length <= 8 || parsed.value.nativeId !== claimed) return fail(400, 'Session does not match the request');
        if (ports.isPrivateSession?.(parsed.value.sessionId)) return fail(403, 'Private sessions cannot hold vault attachments');
        if (!attachments.canFit(parsed.value.nativeId, request.device.fingerprint, parsed.value.itemId)) return fail(400, `At most ${MAX_VAULT_ATTACHMENTS} vault attachments are allowed`);
        sessionAttach = parsed.value;
      }

      // Write audit BEFORE saving an attachment or publishing a positive decision; refuse (500) on failure.
      const written = recordAuditStrict({
        ...requestAuditBase(request),
        event: 'decision',
        decision: decision === 'approve-window' ? 'approved-window' : sessionAttach ? 'approved-session' : 'approved',
        by: 'operator',
        ...(sessionAttach && request.session ? { sessionRef: request.session.ref } : {}),
        policyResult: verdict.policyResult,
        policyName: verdict.policyName,
      }, at);
      if (!written.ok) {
        return fail(500, 'Could not write vault audit record; refusing approval');
      }

      let savedAttachment: VaultAttachment | null = null;
      if (sessionAttach) {
        const { hostId, sessionId, nativeId, sessionName, itemId, item, fields } = sessionAttach;
        const saved = attachments.attach({ hostId, sessionId, nativeId, sessionName, device: request.device, itemId, item, fields, createdAt: at, expiresAt: at + SESSION_ATTACH_TTL_SEC * 1000 }, { merge: true });
        if (!saved.ok) return fail(saved.status, saved.error);
        savedAttachment = saved.value;
      }

      settle(request, 'approved', at);
      if (savedAttachment) request.grantId = savedAttachment.id;
      else if (decision === 'approve-window') {
        const grant: VaultGrant = {
          id: crypto.randomUUID(),
          device: request.device,
          itemId: request.itemId,
          item: request.item,
          fields: request.fields,
          sessionRef: request.session?.ref ?? null,
          origin: request.origin,
          createdAt: at,
          expiresAt: at + GRANT_WINDOW_MS,
        };
        grants.set(grant.id, grant);
        request.grantId = grant.id;
      }
      return { ok: true, value: request };
    },

    revokeGrant(id) {
      sweep();
      const grant = grants.get(id);
      if (!grant) return fail(404, 'Unknown vault grant');
      grants.delete(id);
      return { ok: true, value: grant };
    },

    attach(body) {
      const parsed = decodeAttachRequest(body);
      if (!parsed.ok) return parsed;
      const { hostId, sessionId, nativeId, sessionName, fingerprint, itemId, item, fields, ttlSec } = parsed.value;
      if (ports.isPrivateSession?.(sessionId)) return fail(403, 'Private sessions cannot hold vault attachments');
      const resolved = resolveDevicePolicy(fingerprint, policyFile(), enrolledFile(), false);
      if (resolved.state === 'refused') return fail(403, resolved.error);
      if (resolved.state === 'legacy' && (!loadVaultPolicies(policyFile(), null).ok || loadEnrolledFingerprints(enrolledFile()).state === 'error')) {
        return fail(403, 'Vault policy configuration is invalid; refusing attachment');
      }
      if (resolved.state === 'policy') {
        if (resolved.policy.allowWindow === false) return fail(403, 'Policy disables standing approvals for this device');
        if (resolved.policy.allowedFields !== undefined) {
          const allowed = new Set<VaultField>(resolved.policy.allowedFields);
          const disallowed = fields.filter(field => !allowed.has(field));
          if (disallowed.length) return fail(403, `Policy refuses field(s): ${disallowed.join(', ')}`);
        }
      }
      const pinned = listener?.devices.find(candidate => candidate.fingerprint === fingerprint);
      if (!pinned) return fail(409, 'Unknown paired device');
      const at = now();
      return attachments.attach({
        hostId, sessionId, nativeId, sessionName, device: pinned, itemId, item, fields,
        createdAt: at, expiresAt: ttlSec === null ? null : at + ttlSec * 1000,
      });
    },

    removeAttachment(id) { return attachments.remove(id); },

    async searchItems(body) {
      const searchId = crypto.randomUUID();
      const finish = (searchPath: VaultSearchPath, result: Result<VaultSearchReply>): Result<VaultSearchReply> => {
        if (!result.ok && (result.status === 400 || result.status === 429)) return result;
        try {
          appendVaultAudit(searchAuditFile(), {
            ts: new Date(now()).toISOString(), event: 'search', requestId: searchId, action: 'search',
            deviceFingerprint: '', deviceName: '', itemId: null, itemName: '', fields: [],
            folderId: null, folder: null, origin: null, originMatch: 'no-origin',
            decision: result.ok ? 'ok' : `error:${result.status}`, by: 'operator',
            policyResult: 'search', policyName: null,
            resultCount: result.ok ? result.value.results.length : 0, searchPath,
          }, auditMaxBytes);
        } catch (error) {
          console.error(`[vault] search audit write failed: ${error instanceof Error ? error.message : String(error)}`);
        }
        return result;
      };
      const input = asRecord(body);
      if (typeof input.text !== 'string' || input.text.length > 200 || CONTROL_CHAR_RE.test(input.text)) {
        return finish('none', fail(400, 'text must be a string of 0-200 characters without control characters'));
      }
      if (!listener || now() - listener.updatedAt > LISTENER_STALE_MS) return finish('none', fail(503, 'Vault listener is offline'));
      if (listener.state === 'locked') return finish('none', fail(409, 'Vault is locked'));
      const useBridge = searchWaiter !== null
        || (listenerBridgeSearch && (bridgeSearchSeenAt === 0 || now() - bridgeSearchSeenAt <= LISTENER_STALE_MS));
      if (useBridge) {
        if (pendingSearch) return finish('bridge', fail(429, 'A vault search is already running'));
        const text = input.text;
        const result = await new Promise<Result<VaultSearchReply>>(resolve => {
          const timer = setTimeout(() => {
            if (pendingSearch?.id === searchId) {
              console.error('[vault] bridge search timed out');
              settlePendingSearch(fail(502, 'search timed out'));
            }
          }, bridgeSearchTimeoutMs);
          timer.unref?.();
          pendingSearch = { id: searchId, text, pickedUp: false, resolve, timer };
          if (searchWaiter) {
            pendingSearch.pickedUp = true;
            clearSearchWaiter({ id: searchId, text });
          }
        });
        return finish('bridge', result);
      }
      if (!ports.searchItems) return finish('none', fail(503, 'Vault search is unavailable'));
      return finish('cli', await ports.searchItems(input.text));
    },

    pullBridgeSearch(onAbort) {
      bridgeSearchSeenAt = now();
      if (pendingSearch && !pendingSearch.pickedUp) {
        pendingSearch.pickedUp = true;
        return Promise.resolve({ id: pendingSearch.id, text: pendingSearch.text });
      }
      if (searchWaiter) clearSearchWaiter('evicted');
      return new Promise<VaultBridgePollResult>(resolve => {
        const waiter = {
          deliver: resolve,
          timer: setTimeout(() => { if (searchWaiter === waiter) clearSearchWaiter(null); }, bridgeSearchPollMs),
        };
        waiter.timer.unref?.();
        searchWaiter = waiter;
        onAbort?.(() => { if (searchWaiter === waiter) clearSearchWaiter(null); });
      });
    },

    completeBridgeSearch(id, body) {
      if (!pendingSearch || pendingSearch.id !== id) return fail(404, 'Unknown vault search');
      const input = asRecord(body);
      if (input.ok === false) {
        const status = input.status === 409 ? 409 : 502;
        const error = cleanString(input.error, 300) || (status === 409 ? 'Vault is locked' : 'Vault search failed');
        settlePendingSearch(fail(status, error));
        return { ok: true, value: undefined };
      }
      const decoded = decodeVaultSearchPayload(input, true);
      if (!decoded) {
        console.error('[vault] bridge search returned invalid payload');
        settlePendingSearch(fail(502, 'Vault search returned invalid JSON'));
        return fail(400, 'Invalid vault search payload');
      }
      settlePendingSearch({ ok: true, value: decoded });
      return { ok: true, value: undefined };
    },

    audit(query) {
      return readVaultAudit(auditFile(), query);
    },
  };
}

/** The listener's bridge credential, created 0600 on first use (exclusive, so racing first uses agree). */
function readBridgeToken(): string {
  const file = path.join(dishStore.dishDir(), 'vault', 'bridge.token');
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    fs.writeFileSync(file, `${crypto.randomBytes(32).toString('hex')}\n`, { mode: 0o600, flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  return fs.readFileSync(file, 'utf8').trim();
}

const LOOPBACK: Record<string, true> = { '127.0.0.1': true, '::1': true, '::ffff:127.0.0.1': true };

type VaultHandler = (req: Request<{ id: string }>, res: Response) => void;

export interface VaultHandlers {
  /** Loopback peer and bridge token, ahead of every bridge route. */
  bridgeGate(req: Request, res: Response, next: NextFunction): void;
  bridgeStatus: VaultHandler;
  bridgeCreate: VaultHandler;
  bridgeGet: VaultHandler;
  bridgeAbandon: VaultHandler;
  bridgeSearchNext: VaultHandler;
  bridgeSearchReply: VaultHandler;
  overview: VaultHandler;
  audit: VaultHandler;
  searchItems: VaultHandler;
  attach: VaultHandler;
  removeAttachment: VaultHandler;
  decide: VaultHandler;
  revokeGrant: VaultHandler;
}

export function createVaultHandlers(vault: VaultApprovals, token: () => string = readBridgeToken): VaultHandlers {
  function reply<T>(res: Response, result: Result<T>, send: (value: T) => void): void {
    if (result.ok) send(result.value);
    else res.status(result.status).json({ error: result.error });
  }
  return {
    bridgeGate(req, res, next) {
      let expectedText = '';
      try {
        expectedText = token().trim();
      } catch {
        res.status(403).json({ error: 'The vault bridge accepts only the local listener' });
        return;
      }
      const given = Buffer.from(req.get(BRIDGE_HEADER) || '');
      const expected = Buffer.from(expectedText);
      const tokenOk = expected.length > 0 && given.length === expected.length && crypto.timingSafeEqual(given, expected);
      if (LOOPBACK[req.socket.remoteAddress || ''] !== true || !tokenOk) {
        res.status(403).json({ error: 'The vault bridge accepts only the local listener' });
        return;
      }
      next();
    },
    bridgeStatus: (req, res) => reply(res, vault.reportStatus(req.body), () => res.status(204).end()),
    bridgeCreate: (req, res) => reply(res, vault.createRequest(req.body), request => res.status(201).json({ status: request.status })),
    bridgeGet: (req, res) => reply(res, vault.requestStatus(req.params.id), request => res.json({ status: request.status })),
    bridgeAbandon: (req, res) => reply(res, vault.abandon(req.params.id), () => res.status(204).end()),
    bridgeSearchNext(_req, res) {
      res.setHeader('Cache-Control', 'private, no-store');
      void vault.pullBridgeSearch(cancel => { res.on('close', () => { if (!res.writableEnded) cancel(); }); }).then(job => {
        if (res.writableEnded) return;
        if (job === 'evicted') res.status(409).json({ error: 'Superseded by another listener poll' });
        else if (job) res.json(job);
        else res.status(204).end();
      });
    },
    bridgeSearchReply: (req, res) => reply(res, vault.completeBridgeSearch(req.params.id, req.body), () => res.status(204).end()),
    overview: (_req, res) => { res.json(vault.overview()); },
    audit(req, res) {
      res.setHeader('Cache-Control', 'private, no-store');
      let limit: number | undefined;
      if (req.query.limit !== undefined) {
        if (typeof req.query.limit !== 'string' || !/^\d+$/.test(req.query.limit)) {
          res.status(400).json({ error: 'limit must be a positive integer' });
          return;
        }
        limit = Math.min(AUDIT_MAX_LIMIT, Math.max(1, Number(req.query.limit)));
      }
      let device: string | undefined;
      if (req.query.device !== undefined && req.query.device !== '') {
        if (typeof req.query.device !== 'string' || !FINGERPRINT_RE.test(req.query.device)) {
          res.status(400).json({ error: 'device must be a hex fingerprint' });
          return;
        }
        device = req.query.device.toLowerCase();
      }
      let decision: string | undefined;
      if (req.query.decision !== undefined && req.query.decision !== '') {
        const cleaned = cleanString(req.query.decision, 64);
        if (!cleaned) {
          res.status(400).json({ error: 'decision must be a short string' });
          return;
        }
        decision = cleaned;
      }
      res.json({ entries: vault.audit({ limit, device, decision }) });
    },
    decide: (req, res) => reply(res, vault.decide(req.params.id, asRecord(req.body).decision, req.body), request => res.json({ request })),
    revokeGrant: (req, res) => reply(res, vault.revokeGrant(req.params.id), () => res.status(204).end()),
    searchItems(req, res) {
      res.setHeader('Cache-Control', 'private, no-store');
      void vault.searchItems(req.body).then(
        result => reply(res, result, value => res.json(value)),
        () => res.status(502).json({ error: 'Vault search failed' }),
      );
    },
    attach: (req, res) => reply(res, vault.attach(req.body), attachment => res.status(201).json({ attachment })),
    removeAttachment: (req, res) => reply(res, vault.removeAttachment(req.params.id), () => res.status(204).end()),
  };
}
