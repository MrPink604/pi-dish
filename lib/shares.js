// Generated from src/core/shares.ts; edit that source and run npm run build:core.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.transcriptBinding = transcriptBinding;
exports.sameBinding = sameBinding;
exports.createShare = createShare;
exports.createHtmlShare = createHtmlShare;
exports.findShare = findShare;
exports.revokeShare = revokeShare;
exports.getShare = getShare;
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
const HEAD_BYTES = 64 * 1024;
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
/** Identify the transcript open on fd (positional reads leave its offset at 0). */
function transcriptBinding(fd, harnessId) {
    const st = fs.fstatSync(fd, { bigint: true });
    const head = Buffer.alloc(HEAD_BYTES);
    const lines = head.toString('utf8', 0, fs.readSync(fd, head, 0, HEAD_BYTES, 0)).split('\n');
    let headerId = null;
    for (const line of lines) {
        let entry;
        try {
            entry = (0, wire_protocol_1.asRecord)(JSON.parse(line));
        }
        catch {
            continue;
        }
        if (entry.type === 'session') {
            headerId = typeof entry.id === 'string' ? entry.id : null;
            break;
        }
    }
    return { harnessId, dev: String(st.dev), ino: String(st.ino), headerId };
}
function sameBinding(current, stored) {
    const row = (0, wire_protocol_1.asRecord)(stored);
    return row.harnessId === current.harnessId && row.dev === current.dev
        && row.ino === current.ino && row.headerId === current.headerId;
}
// Idempotent per transcript. Any other row for the id, legacy (unbound) or
// bound to another transcript, is retired: its bearer is never handed back.
function createShare(sessionId, binding) {
    const canonicalId = (0, session_key_1.canonicalSessionId)(sessionId);
    const shares = readShares();
    let reused = null;
    let changed = false;
    for (const [token, entry] of Object.entries(shares)) {
        const row = (0, wire_protocol_1.asRecord)(entry);
        if ((0, session_key_1.tryCanonicalSessionId)(row.sessionId) !== canonicalId)
            continue;
        if (!reused && sameBinding(binding, row.binding)) {
            reused = token;
        }
        else {
            delete shares[token];
            changed = true;
        }
    }
    if (!reused) {
        reused = crypto.randomBytes(16).toString('base64url');
        const entry = { sessionId: canonicalId, createdAt: Date.now(), binding };
        shares[reused] = entry;
        changed = true;
    }
    if (changed)
        writeShares(shares);
    return reused;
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
// The token bound to this transcript of the session, if any.
function findShare(sessionId, binding) {
    const canonicalId = (0, session_key_1.tryCanonicalSessionId)(sessionId);
    for (const [token, entry] of Object.entries(readShares())) {
        const row = (0, wire_protocol_1.asRecord)(entry);
        if ((0, session_key_1.tryCanonicalSessionId)(row.sessionId) === canonicalId && sameBinding(binding, row.binding))
            return token;
    }
    return null;
}
// Removes only the token bound to this transcript; returns it.
function revokeShare(sessionId, binding) {
    const token = findShare(sessionId, binding);
    if (!token)
        return null;
    const shares = readShares();
    delete shares[token];
    writeShares(shares);
    return token;
}
function getShare(token) {
    const entry = (0, wire_protocol_1.asRecord)(readShares()[token]);
    if (entry.kind === 'html')
        return { kind: 'html' };
    return entry.sessionId ? { kind: 'session', sessionId: (0, session_key_1.tryCanonicalSessionId)(entry.sessionId), binding: entry.binding } : null;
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
