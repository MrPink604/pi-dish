// Generated from src/core/vault-attachments.ts; edit that source and run npm run build:core.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ATTACHABLE_HARNESSES = exports.MAX_VAULT_ATTACHMENTS = exports.VAULT_ATTACHMENTS_CAPABILITY = exports.VAULT_ATTACHMENTS_FILE = void 0;
exports.decodeAttachRequest = decodeAttachRequest;
exports.createVaultAttachments = createVaultAttachments;
/**
 * Durable store of Bitwarden items pre-approved for specific sessions.
 * Stores metadata only (never secrets) in `~/.pi/dish/vault/attachments.json`
 * (0600, atomic). Memory is the truth after startup so a removal whose disk
 * save fails never resurrects on the next request or poll.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const dishStore = require("./dish-store");
const sessionKey = require("./session-key");
const helper_refs_1 = require("./helper-refs");
const wire_protocol_1 = require("./wire-protocol");
exports.VAULT_ATTACHMENTS_FILE = 'attachments.json';
exports.VAULT_ATTACHMENTS_CAPABILITY = 'vaultAttachmentsV1';
exports.MAX_VAULT_ATTACHMENTS = 100;
exports.ATTACHABLE_HARNESSES = new Set(['pi', 'omp', 'agy']);
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const FINGERPRINT_RE = /^[0-9a-fA-F]{8,128}$/;
const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const cleanText = (v, max) => {
    if (typeof v !== 'string')
        return null;
    const s = v.trim();
    return s && s.length <= max && !CONTROL_CHAR_RE.test(s) ? s : null;
};
const clone = (e) => ({ ...e, device: { ...e.device }, fields: [...e.fields] });
const keyOf = (nativeId, fp, itemId) => `${fp}\0${nativeId}\0${itemId}`;
function decodeAttachRequest(body) {
    const input = (0, wire_protocol_1.asRecord)(body);
    const hostId = cleanText(input.hostId, 128);
    if (!hostId)
        return { ok: false, status: 400, error: 'hostId is required' };
    let identity, sessionId;
    try {
        identity = sessionKey.resolveSessionRoute(input.sessionId);
        sessionId = sessionKey.canonicalSessionId(input.sessionId);
    }
    catch {
        return { ok: false, status: 400, error: 'Invalid sessionId' };
    }
    if (!exports.ATTACHABLE_HARNESSES.has(identity.harnessId))
        return { ok: false, status: 400, error: `Harness "${identity.harnessId}" does not support vault attachments` };
    if (identity.nativeSessionId.length <= 8)
        return { ok: false, status: 400, error: 'Session id must be longer than 8 characters' };
    const sessionName = input.sessionName === undefined || input.sessionName === null || input.sessionName === '' ? null : cleanText(input.sessionName, 200);
    if (input.sessionName !== undefined && input.sessionName !== null && input.sessionName !== '' && !sessionName) {
        return { ok: false, status: 400, error: 'sessionName must be a short single-line string' };
    }
    const fingerprint = typeof input.device === 'string' && FINGERPRINT_RE.test(input.device) ? input.device.toLowerCase() : null;
    if (!fingerprint)
        return { ok: false, status: 400, error: 'device must be a hex fingerprint' };
    const itemId = typeof input.itemId === 'string' && helper_refs_1.VAULT_ITEM_ID_RE.test(input.itemId) ? input.itemId : null;
    if (!itemId)
        return { ok: false, status: 400, error: 'itemId must be 1-128 safe characters' };
    const item = cleanText(input.item, 256);
    if (!item)
        return { ok: false, status: 400, error: 'item is required' };
    const fields = (0, helper_refs_1.decodeVaultFields)(input.fields);
    if (!fields)
        return { ok: false, status: 400, error: `fields must be distinct values from: ${helper_refs_1.VAULT_FIELDS.join(', ')}, field:<name>` };
    if (input.ttlSec !== 3600 && input.ttlSec !== 86400 && input.ttlSec !== null)
        return { ok: false, status: 400, error: 'ttlSec must be 3600, 86400, or null' };
    return { ok: true, value: { hostId, sessionId, nativeId: identity.nativeSessionId, sessionName, fingerprint, itemId, item, fields, ttlSec: input.ttlSec } };
}
function decodeStored(raw) {
    if (!isObj(raw))
        return null;
    const dev = (0, wire_protocol_1.asRecord)(raw.device), devName = cleanText(dev.name, 64);
    const parsed = decodeAttachRequest({ ...raw, device: dev.fingerprint, ttlSec: null });
    const id = cleanText(raw.id, 64);
    if (!id || !devName || !parsed.ok || raw.sessionId !== parsed.value.sessionId || raw.nativeId !== parsed.value.nativeId)
        return null;
    if (typeof raw.createdAt !== 'number' || !Number.isFinite(raw.createdAt))
        return null;
    if (raw.expiresAt !== null && (typeof raw.expiresAt !== 'number' || !Number.isFinite(raw.expiresAt)))
        return null;
    if (typeof raw.uses !== 'number' || !Number.isInteger(raw.uses) || raw.uses < 0)
        return null;
    if (raw.lastUsedAt !== null && (typeof raw.lastUsedAt !== 'number' || !Number.isFinite(raw.lastUsedAt)))
        return null;
    const { hostId, sessionId, nativeId, sessionName, fingerprint, itemId, item, fields } = parsed.value;
    return {
        id, hostId, sessionId, nativeId, sessionName, device: { name: devName, fingerprint }, itemId, item, fields,
        createdAt: raw.createdAt, expiresAt: raw.expiresAt, uses: raw.uses, lastUsedAt: raw.lastUsedAt,
    };
}
function createVaultAttachments(ports) {
    const byId = new Map();
    function loadOnce() {
        let text;
        try {
            text = fs.readFileSync(ports.file(), 'utf8');
        }
        catch (error) {
            if (!isObj(error) || error.code !== 'ENOENT')
                console.error(`[vault] could not read attachments file: ${error instanceof Error ? error.message : String(error)}`);
            return;
        }
        let parsed;
        try {
            parsed = JSON.parse(text);
        }
        catch {
            console.error('[vault] ignoring malformed attachments file: invalid JSON');
            return;
        }
        if (!isObj(parsed) || parsed.version !== 1 || !Array.isArray(parsed.attachments) || parsed.attachments.length > exports.MAX_VAULT_ATTACHMENTS) {
            console.error('[vault] ignoring malformed attachments file: invalid envelope');
            return;
        }
        const loaded = [], seenIds = new Set(), seenKeys = new Set();
        for (const raw of parsed.attachments) {
            const entry = decodeStored(raw), key = entry ? keyOf(entry.nativeId, entry.device.fingerprint, entry.itemId) : '';
            if (!entry || seenIds.has(entry.id) || seenKeys.has(key)) {
                console.error('[vault] ignoring malformed attachments file: invalid entry');
                return;
            }
            seenIds.add(entry.id);
            seenKeys.add(key);
            loaded.push(entry);
        }
        const at = ports.now();
        for (const entry of loaded)
            if (entry.expiresAt === null || entry.expiresAt > at)
                byId.set(entry.id, entry);
    }
    function save(list) {
        const file = ports.file();
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        dishStore.replaceFileDurably(file, `${JSON.stringify({ version: 1, attachments: list }, null, 2)}\n`);
    }
    function sweep() {
        const at = ports.now();
        for (const [id, entry] of byId)
            if (entry.expiresAt !== null && entry.expiresAt <= at)
                byId.delete(id);
    }
    const findByKey = (nativeId, fp, itemId) => {
        const key = keyOf(nativeId, fp, itemId);
        return [...byId.values()].find(c => keyOf(c.nativeId, c.device.fingerprint, c.itemId) === key);
    };
    loadOnce();
    return {
        list() { sweep(); return [...byId.values()].map(clone); },
        canFit(nativeId, fingerprint, itemId) { sweep(); return !!findByKey(nativeId, fingerprint, itemId) || byId.size < exports.MAX_VAULT_ATTACHMENTS; },
        attach(input, options) {
            sweep();
            const existing = findByKey(input.nativeId, input.device.fingerprint, input.itemId);
            if (!existing && byId.size >= exports.MAX_VAULT_ATTACHMENTS)
                return { ok: false, status: 409, error: `At most ${exports.MAX_VAULT_ATTACHMENTS} vault attachments are allowed` };
            const merge = options?.merge === true && !!existing;
            const fields = merge ? ((0, helper_refs_1.decodeVaultFields)([...new Set([...existing.fields, ...input.fields])]) ?? [...input.fields]) : [...input.fields];
            const expiresAt = merge ? (existing.expiresAt === null || input.expiresAt === null ? null : Math.max(existing.expiresAt, input.expiresAt)) : input.expiresAt;
            const next = {
                id: merge ? existing.id : crypto.randomUUID(), ...input, sessionName: input.sessionName ?? (merge ? existing.sessionName : null),
                device: { ...input.device }, fields, expiresAt, uses: merge ? existing.uses : 0, lastUsedAt: merge ? existing.lastUsedAt : null,
            };
            const candidateList = [...byId.values()].filter(entry => entry.id !== existing?.id).concat(next);
            try {
                save(candidateList);
            }
            catch (error) {
                console.error(`[vault] could not save attachments: ${error instanceof Error ? error.message : String(error)}`);
                return { ok: false, status: 500, error: 'Could not save vault attachment' };
            }
            if (existing)
                byId.delete(existing.id);
            byId.set(next.id, next);
            return { ok: true, value: clone(next) };
        },
        remove(id) {
            sweep();
            const existing = byId.get(id);
            if (!existing)
                return { ok: false, status: 404, error: 'Unknown vault attachment' };
            byId.delete(id);
            try {
                save([...byId.values()]);
            }
            catch (error) {
                console.error(`[vault] could not save attachments after removal: ${error instanceof Error ? error.message : String(error)}`);
                return { ok: false, status: 500, error: 'Removed from memory, but could not save vault attachments; it may return after a restart' };
            }
            return { ok: true, value: clone(existing) };
        },
        match(query) {
            sweep();
            if (query.nativeId.length <= 8 || !query.fields.length)
                return null;
            const targetKey = keyOf(query.nativeId, query.fingerprint, query.itemId);
            for (const entry of byId.values()) {
                if (keyOf(entry.nativeId, entry.device.fingerprint, entry.itemId) === targetKey && query.fields.every(f => entry.fields.includes(f)))
                    return clone(entry);
            }
            return null;
        },
        recordUse(id, at) {
            const entry = byId.get(id);
            if (!entry)
                return;
            entry.uses += 1;
            entry.lastUsedAt = at;
            try {
                save([...byId.values()]);
            }
            catch (error) {
                console.error(`[vault] could not persist attachment use count: ${error instanceof Error ? error.message : String(error)}`);
            }
        },
    };
}
