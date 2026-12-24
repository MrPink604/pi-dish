/**
 * Durable store of Bitwarden items pre-approved for specific sessions.
 * Stores metadata only (never secrets) in `~/.pi/dish/vault/attachments.json`
 * (0600, atomic). Memory is the truth after startup so a removal whose disk
 * save fails never resurrects on the next request or poll.
 */
import crypto = require('crypto');
import fs = require('fs');
import path = require('path');
import dishStore = require('./dish-store');
import sessionKey = require('./session-key');
import { VAULT_FIELDS, VAULT_ITEM_ID_RE, decodeVaultFields, type VaultField } from './helper-refs';
import { asRecord } from './wire-protocol';

export const VAULT_ATTACHMENTS_FILE = 'attachments.json';
export const VAULT_ATTACHMENTS_CAPABILITY = 'vaultAttachmentsV1';
export const MAX_VAULT_ATTACHMENTS = 100;
export const ATTACHABLE_HARNESSES: ReadonlySet<string> = new Set(['pi', 'omp', 'agy']);
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const FINGERPRINT_RE = /^[0-9a-fA-F]{8,128}$/;

export interface VaultAttachment {
  readonly id: string; readonly hostId: string; readonly sessionId: string; readonly nativeId: string;
  readonly sessionName: string | null; readonly device: { readonly name: string; readonly fingerprint: string };
  readonly itemId: string; readonly item: string; readonly fields: readonly VaultField[];
  readonly createdAt: number; readonly expiresAt: number | null; uses: number; lastUsedAt: number | null;
}
export type VaultAttachmentInput = Omit<VaultAttachment, 'id' | 'uses' | 'lastUsedAt'>;
export interface DecodedAttachRequest {
  readonly hostId: string; readonly sessionId: string; readonly nativeId: string; readonly sessionName: string | null;
  readonly fingerprint: string; readonly itemId: string; readonly item: string; readonly fields: readonly VaultField[];
  readonly ttlSec: 3600 | 86400 | null;
}
export interface VaultAttachmentMatchQuery {
  readonly fingerprint: string; readonly nativeId: string; readonly itemId: string; readonly fields: readonly VaultField[];
}
export type AttachmentResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly status: 400 | 404 | 409 | 500; readonly error: string };
export interface VaultAttachmentsStore {
  list(): readonly VaultAttachment[];
  canFit(nativeId: string, fingerprint: string, itemId: string): boolean;
  attach(input: VaultAttachmentInput, options?: { readonly merge?: boolean }): AttachmentResult<VaultAttachment>;
  remove(id: string): AttachmentResult<VaultAttachment>;
  match(query: VaultAttachmentMatchQuery): VaultAttachment | null;
  recordUse(id: string, at: number): void;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const cleanText = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s && s.length <= max && !CONTROL_CHAR_RE.test(s) ? s : null;
};
const clone = (e: VaultAttachment): VaultAttachment => ({ ...e, device: { ...e.device }, fields: [...e.fields] });
const keyOf = (nativeId: string, fp: string, itemId: string): string => `${fp}\0${nativeId}\0${itemId}`;

export function decodeAttachRequest(body: unknown): AttachmentResult<DecodedAttachRequest> {
  const input = asRecord(body);
  const hostId = cleanText(input.hostId, 128);
  if (!hostId) return { ok: false, status: 400, error: 'hostId is required' };
  let identity: ReturnType<typeof sessionKey.resolveSessionRoute>, sessionId: string;
  try { identity = sessionKey.resolveSessionRoute(input.sessionId); sessionId = sessionKey.canonicalSessionId(input.sessionId); }
  catch { return { ok: false, status: 400, error: 'Invalid sessionId' }; }
  if (!ATTACHABLE_HARNESSES.has(identity.harnessId)) return { ok: false, status: 400, error: `Harness "${identity.harnessId}" does not support vault attachments` };
  if (identity.nativeSessionId.length <= 8) return { ok: false, status: 400, error: 'Session id must be longer than 8 characters' };
  const sessionName = input.sessionName === undefined || input.sessionName === null || input.sessionName === '' ? null : cleanText(input.sessionName, 200);
  if (input.sessionName !== undefined && input.sessionName !== null && input.sessionName !== '' && !sessionName) {
    return { ok: false, status: 400, error: 'sessionName must be a short single-line string' };
  }
  const fingerprint = typeof input.device === 'string' && FINGERPRINT_RE.test(input.device) ? input.device.toLowerCase() : null;
  if (!fingerprint) return { ok: false, status: 400, error: 'device must be a hex fingerprint' };
  const itemId = typeof input.itemId === 'string' && VAULT_ITEM_ID_RE.test(input.itemId) ? input.itemId : null;
  if (!itemId) return { ok: false, status: 400, error: 'itemId must be 1-128 safe characters' };
  const item = cleanText(input.item, 256);
  if (!item) return { ok: false, status: 400, error: 'item is required' };
  const fields = decodeVaultFields(input.fields);
  if (!fields) return { ok: false, status: 400, error: `fields must be distinct values from: ${VAULT_FIELDS.join(', ')}, field:<name>` };
  if (input.ttlSec !== 3600 && input.ttlSec !== 86400 && input.ttlSec !== null) return { ok: false, status: 400, error: 'ttlSec must be 3600, 86400, or null' };
  return { ok: true, value: { hostId, sessionId, nativeId: identity.nativeSessionId, sessionName, fingerprint, itemId, item, fields, ttlSec: input.ttlSec } };
}

function decodeStored(raw: unknown): VaultAttachment | null {
  if (!isObj(raw)) return null;
  const dev = asRecord(raw.device), devName = cleanText(dev.name, 64);
  const parsed = decodeAttachRequest({ ...raw, device: dev.fingerprint, ttlSec: null });
  const id = cleanText(raw.id, 64);
  if (!id || !devName || !parsed.ok || raw.sessionId !== parsed.value.sessionId || raw.nativeId !== parsed.value.nativeId) return null;
  if (typeof raw.createdAt !== 'number' || !Number.isFinite(raw.createdAt)) return null;
  if (raw.expiresAt !== null && (typeof raw.expiresAt !== 'number' || !Number.isFinite(raw.expiresAt))) return null;
  if (typeof raw.uses !== 'number' || !Number.isInteger(raw.uses) || raw.uses < 0) return null;
  if (raw.lastUsedAt !== null && (typeof raw.lastUsedAt !== 'number' || !Number.isFinite(raw.lastUsedAt))) return null;
  const { hostId, sessionId, nativeId, sessionName, fingerprint, itemId, item, fields } = parsed.value;
  return {
    id, hostId, sessionId, nativeId, sessionName, device: { name: devName, fingerprint }, itemId, item, fields,
    createdAt: raw.createdAt, expiresAt: raw.expiresAt, uses: raw.uses, lastUsedAt: raw.lastUsedAt,
  };
}

export function createVaultAttachments(ports: { file(): string; now(): number }): VaultAttachmentsStore {
  const byId = new Map<string, VaultAttachment>();
  function loadOnce(): void {
    let text: string;
    try { text = fs.readFileSync(ports.file(), 'utf8'); }
    catch (error) {
      if (!isObj(error) || error.code !== 'ENOENT') console.error(`[vault] could not read attachments file: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { console.error('[vault] ignoring malformed attachments file: invalid JSON'); return; }
    if (!isObj(parsed) || parsed.version !== 1 || !Array.isArray(parsed.attachments) || parsed.attachments.length > MAX_VAULT_ATTACHMENTS) {
      console.error('[vault] ignoring malformed attachments file: invalid envelope'); return;
    }
    const loaded: VaultAttachment[] = [], seenIds = new Set<string>(), seenKeys = new Set<string>();
    for (const raw of parsed.attachments) {
      const entry = decodeStored(raw), key = entry ? keyOf(entry.nativeId, entry.device.fingerprint, entry.itemId) : '';
      if (!entry || seenIds.has(entry.id) || seenKeys.has(key)) { console.error('[vault] ignoring malformed attachments file: invalid entry'); return; }
      seenIds.add(entry.id); seenKeys.add(key); loaded.push(entry);
    }
    const at = ports.now();
    for (const entry of loaded) if (entry.expiresAt === null || entry.expiresAt > at) byId.set(entry.id, entry);
  }
  function save(list: readonly VaultAttachment[]): void {
    const file = ports.file();
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    dishStore.replaceFileDurably(file, `${JSON.stringify({ version: 1, attachments: list }, null, 2)}\n`);
  }
  function sweep(): void {
    const at = ports.now();
    for (const [id, entry] of byId) if (entry.expiresAt !== null && entry.expiresAt <= at) byId.delete(id);
  }
  const findByKey = (nativeId: string, fp: string, itemId: string) => {
    const key = keyOf(nativeId, fp, itemId);
    return [...byId.values()].find(c => keyOf(c.nativeId, c.device.fingerprint, c.itemId) === key);
  };
  loadOnce();

  return {
    list() { sweep(); return [...byId.values()].map(clone); },
    canFit(nativeId, fingerprint, itemId) { sweep(); return !!findByKey(nativeId, fingerprint, itemId) || byId.size < MAX_VAULT_ATTACHMENTS; },
    attach(input, options) {
      sweep();
      const existing = findByKey(input.nativeId, input.device.fingerprint, input.itemId);
      if (!existing && byId.size >= MAX_VAULT_ATTACHMENTS) return { ok: false, status: 409, error: `At most ${MAX_VAULT_ATTACHMENTS} vault attachments are allowed` };
      const merge = options?.merge === true && !!existing;
      const fields = merge ? (decodeVaultFields([...new Set([...existing.fields, ...input.fields])]) ?? [...input.fields]) : [...input.fields];
      const expiresAt = merge ? (existing.expiresAt === null || input.expiresAt === null ? null : Math.max(existing.expiresAt, input.expiresAt)) : input.expiresAt;
      const next: VaultAttachment = {
        id: merge ? existing.id : crypto.randomUUID(), ...input, sessionName: input.sessionName ?? (merge ? existing.sessionName : null),
        device: { ...input.device }, fields, expiresAt, uses: merge ? existing.uses : 0, lastUsedAt: merge ? existing.lastUsedAt : null,
      };
      const candidateList = [...byId.values()].filter(entry => entry.id !== existing?.id).concat(next);
      try { save(candidateList); }
      catch (error) { console.error(`[vault] could not save attachments: ${error instanceof Error ? error.message : String(error)}`); return { ok: false, status: 500, error: 'Could not save vault attachment' }; }
      if (existing) byId.delete(existing.id);
      byId.set(next.id, next);
      return { ok: true, value: clone(next) };
    },
    remove(id) {
      sweep();
      const existing = byId.get(id);
      if (!existing) return { ok: false, status: 404, error: 'Unknown vault attachment' };
      byId.delete(id);
      try { save([...byId.values()]); }
      catch (error) { console.error(`[vault] could not save attachments after removal: ${error instanceof Error ? error.message : String(error)}`); return { ok: false, status: 500, error: 'Removed from memory, but could not save vault attachments; it may return after a restart' }; }
      return { ok: true, value: clone(existing) };
    },
    match(query) {
      sweep();
      if (query.nativeId.length <= 8 || !query.fields.length) return null;
      const targetKey = keyOf(query.nativeId, query.fingerprint, query.itemId);
      for (const entry of byId.values()) {
        if (keyOf(entry.nativeId, entry.device.fingerprint, entry.itemId) === targetKey && query.fields.every(f => entry.fields.includes(f))) return clone(entry);
      }
      return null;
    },
    recordUse(id, at) {
      const entry = byId.get(id);
      if (!entry) return;
      entry.uses += 1; entry.lastUsedAt = at;
      try { save([...byId.values()]); }
      catch (error) { console.error(`[vault] could not persist attachment use count: ${error instanceof Error ? error.message : String(error)}`); }
    },
  };
}
