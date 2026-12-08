// Generated from src/core/shares.ts; edit that source and run npm run build:core.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.sameShareFile = sameShareFile;
exports.createShare = createShare;
exports.bindShare = bindShare;
exports.createHtmlShare = createHtmlShare;
exports.revokeShare = revokeShare;
exports.getShare = getShare;
exports.getShareForSession = getShareForSession;
exports.getShareHtmlPath = getShareHtmlPath;
/**
 * Public read-only share tokens for sessions and immutable native HTML snapshots.
 * Persistence re-reads HOME on every operation through dish-store.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const dish_store_1 = require("./dish-store");
const wire_protocol_1 = require("./wire-protocol");
const session_key_1 = require("./session-key");
// Stored rows are external; members stay unknown until the route validates them.
function readShares() {
    return (0, dish_store_1.readStore)('shares.json');
}
function writeShares(shares) {
    (0, dish_store_1.writeStore)('shares.json', shares);
}
function htmlDir() {
    return path.join((0, dish_store_1.dishDir)(), 'share-html');
}
function htmlPath(token) {
    return path.join(htmlDir(), `${token}.html`);
}
function removeShareHtml(token) {
    try {
        fs.unlinkSync(htmlPath(token));
    }
    catch { }
}
/** A live claim and discovery may spell one file differently. */
function sameShareFile(a, b) {
    if (a === b)
        return true;
    try {
        return fs.realpathSync(a) === fs.realpathSync(b);
    }
    catch {
        return false;
    }
}
// Idempotent: an existing share for the session reuses its token. A token
// bound to another transcript of that id is retired, never rebound.
function createShare(sessionId, binding) {
    const canonicalId = (0, session_key_1.canonicalSessionId)(sessionId);
    const shares = readShares();
    for (const [token, entry] of Object.entries(shares)) {
        const row = (0, wire_protocol_1.asRecord)(entry);
        if (!entry || (0, session_key_1.tryCanonicalSessionId)(row.sessionId) !== canonicalId)
            continue;
        if ((row.harnessId !== undefined || row.file !== undefined) && (row.harnessId !== binding.harnessId
            || typeof row.file !== 'string' || !sameShareFile(row.file, binding.file))) {
            delete shares[token];
            continue;
        }
        shares[token] = { ...row, sessionId: canonicalId, ...binding };
        writeShares(shares);
        return token;
    }
    const token = crypto.randomBytes(16).toString('base64url');
    const entry = { sessionId: canonicalId, createdAt: Date.now(), ...binding };
    shares[token] = entry;
    writeShares(shares);
    return token;
}
/** Bind a legacy record to the source it was just served from. */
function bindShare(token, binding) {
    const shares = readShares();
    const row = (0, wire_protocol_1.asRecord)(shares[token]);
    if (!row.sessionId || row.harnessId !== undefined || row.file !== undefined)
        return;
    shares[token] = { ...row, ...binding };
    writeShares(shares);
}
function createHtmlShare(html) {
    const shares = readShares();
    const token = crypto.randomBytes(16).toString('base64url');
    const entry = { kind: 'html', createdAt: Date.now() };
    shares[token] = entry;
    writeShares(shares);
    try {
        saveShareHtml(token, html);
    }
    catch (error) {
        const current = readShares();
        delete current[token];
        writeShares(current);
        removeShareHtml(token);
        throw error;
    }
    return token;
}
// Returns whether a share existed (and was removed).
function revokeShare(sessionId) {
    sessionId = (0, session_key_1.tryCanonicalSessionId)(sessionId);
    const shares = readShares();
    let existed = false;
    for (const [token, entry] of Object.entries(shares)) {
        if (entry && (0, session_key_1.tryCanonicalSessionId)((0, wire_protocol_1.asRecord)(entry).sessionId) === sessionId) {
            delete shares[token];
            removeShareHtml(token);
            existed = true;
        }
    }
    if (existed)
        writeShares(shares);
    return existed;
}
function getShare(token) {
    const entry = (0, wire_protocol_1.asRecord)(readShares()[token]);
    if (entry.kind === 'html')
        return { kind: 'html' };
    return entry.sessionId ? {
        kind: 'session', sessionId: (0, session_key_1.tryCanonicalSessionId)(entry.sessionId), harnessId: entry.harnessId, file: entry.file,
        legacy: entry.harnessId === undefined && entry.file === undefined,
    } : null;
}
function getShareForSession(sessionId) {
    sessionId = (0, session_key_1.tryCanonicalSessionId)(sessionId);
    const shares = readShares();
    for (const [token, entry] of Object.entries(shares)) {
        if (entry && (0, session_key_1.tryCanonicalSessionId)((0, wire_protocol_1.asRecord)(entry).sessionId) === sessionId)
            return { token };
    }
    return null;
}
// Token-derived filenames are private. Callers create/validate the token first;
// temp + rename keeps readers from seeing a partially replaced HTML snapshot.
function saveShareHtml(token, html) {
    if (!readShares()[token])
        throw new Error('Unknown share token');
    const dir = htmlDir();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = htmlPath(token);
    (0, dish_store_1.replaceFile)(file, html, 0o600);
    return file;
}
function getShareHtmlPath(token) {
    if (!readShares()[token])
        return null;
    const file = htmlPath(token);
    try {
        return fs.statSync(file).isFile() ? file : null;
    }
    catch {
        return null;
    }
}
