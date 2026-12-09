// Generated from src/core/composer-drafts.ts; edit that source and run npm run build:core.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MAX_DRAFT_BYTES = exports.COMPOSER_DRAFTS_CAPABILITY = void 0;
exports.readDraft = readDraft;
exports.createComposerDraftHandlers = createComposerDraftHandlers;
/**
 * Unsent composer text, kept on the host that owns the session so a prompt
 * started on one device or pi-dish UI can be finished on another. One 0600
 * file per session under `~/.pi/dish/drafts/`, named by a hash of the
 * canonical id. A write is a compare-and-set on `rev` (an opaque random token,
 * '' while no draft is stored), so a device never overwrites a draft it has
 * not seen; the 409 carries the stored draft for the client to offer.
 * Private sessions are refused even when unlocked: their text stays on the
 * device, out of `~/.pi/dish`.
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const dish_store_1 = require("./dish-store");
const helper_values_1 = require("./helper-values");
const http_boundary_1 = require("./http-boundary");
const reviews_1 = require("./reviews");
const session_key_1 = require("./session-key");
exports.COMPOSER_DRAFTS_CAPABILITY = 'composerDraftsV1';
/** UTF-8 bytes of draft text; larger saves answer 413 and the draft stays on the device. */
exports.MAX_DRAFT_BYTES = 64 * 1024;
const PRUNE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
const NONE = { text: '', rev: '', updatedAt: null };
function storeDir() { return path.join((0, dish_store_1.dishDir)(), 'drafts'); }
function storeFile(sessionId) {
    return path.join(storeDir(), `${crypto.createHash('sha256').update(sessionId).digest('hex').slice(0, 32)}.json`);
}
/** The stored draft; an unreadable or foreign file reads as none (a draft is a convenience, never authority). */
function readDraft(sessionId) {
    try {
        const data = JSON.parse(fs.readFileSync(storeFile(sessionId), 'utf8'));
        if ((0, helper_values_1.record)(data) && data.sessionId === sessionId && typeof data.text === 'string' && typeof data.rev === 'string'
            && typeof data.updatedAt === 'number')
            return { text: data.text, rev: data.rev, updatedAt: data.updatedAt };
    }
    catch { }
    return NONE;
}
function removeDraft(sessionId) {
    try {
        fs.unlinkSync(storeFile(sessionId));
    }
    catch { }
}
function createComposerDraftHandlers(ports) {
    /** The canonical id this request may use, or null once it has answered. */
    function admit(req, res) {
        res.setHeader('Cache-Control', 'private, no-store');
        if (req.headers[reviews_1.REVIEW_CLIENT_HEADER] !== reviews_1.REVIEW_CLIENT_VALUE) {
            res.status(403).json({ error: 'X-Pi-Dish-Client: 1 header is required' });
            return null;
        }
        let sessionId;
        try {
            sessionId = (0, session_key_1.canonicalSessionId)(req.params.id);
        }
        catch {
            res.status(400).json({ error: 'Invalid session ID' });
            return null;
        }
        if (!ports.sessionKnown(req.params.id)) {
            res.status(404).json({ error: 'Session not found' });
            return null;
        }
        if (ports.sessionPrivate(sessionId)) {
            res.status(403).json({ error: 'Private session drafts stay on the device' });
            return null;
        }
        return sessionId;
    }
    const get = (req, res) => {
        const sessionId = admit(req, res);
        if (sessionId)
            res.json(readDraft(sessionId));
    };
    const put = (req, res) => {
        const sessionId = admit(req, res);
        if (!sessionId)
            return;
        const { text, baseRev } = (0, http_boundary_1.requestBody)(req);
        if (typeof text !== 'string' || typeof baseRev !== 'string') {
            res.status(400).json({ error: 'text and baseRev must be strings' });
            return;
        }
        if (Buffer.byteLength(text, 'utf8') > exports.MAX_DRAFT_BYTES) {
            res.status(413).json({ error: `Drafts are limited to ${exports.MAX_DRAFT_BYTES} bytes` });
            return;
        }
        const current = readDraft(sessionId);
        if (current.rev !== baseRev) {
            res.status(409).json({ error: 'The draft changed on another device', conflict: true, draft: current });
            return;
        }
        try {
            if (!text.trim()) {
                removeDraft(sessionId);
                res.json(NONE);
                return;
            }
            const next = { text, rev: crypto.randomBytes(9).toString('base64url'), updatedAt: Date.now() };
            fs.mkdirSync(storeDir(), { recursive: true, mode: 0o700 });
            (0, dish_store_1.replaceFileDurably)(storeFile(sessionId), JSON.stringify({ sessionId, ...next }) + '\n');
            res.json(next);
        }
        catch (error) {
            res.status(500).json({ error: (0, http_boundary_1.errorMessage)(error) });
        }
    };
    function clearIfSent(sessionId, message) {
        if (typeof message !== 'string' || !message.trim())
            return;
        let id;
        try {
            id = (0, session_key_1.canonicalSessionId)(sessionId);
        }
        catch {
            return;
        }
        const stored = readDraft(id);
        if (stored.rev && stored.text.trim() === message.trim())
            removeDraft(id);
    }
    function removeSession(sessionId) {
        try {
            removeDraft((0, session_key_1.canonicalSessionId)(sessionId));
        }
        catch { }
    }
    function prune(now = Date.now()) {
        let names;
        try {
            names = fs.readdirSync(storeDir());
        }
        catch {
            return;
        }
        for (const name of names) {
            const file = path.join(storeDir(), name);
            try {
                if (now - fs.statSync(file).mtimeMs > PRUNE_AFTER_MS)
                    fs.unlinkSync(file);
            }
            catch { }
        }
    }
    return { get, put, clearIfSent, removeSession, prune };
}
