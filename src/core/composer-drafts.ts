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
import crypto = require('node:crypto');
import fs = require('node:fs');
import path = require('node:path');
import { dishDir, replaceFileDurably } from './dish-store';
import { record } from './helper-values';
import type { ApplicationRequest, ApplicationResponse, RouteHandler } from './http-boundary';
import { errorMessage, requestBody } from './http-boundary';
import { REVIEW_CLIENT_HEADER, REVIEW_CLIENT_VALUE } from './reviews';
import { canonicalSessionId } from './session-key';

export const COMPOSER_DRAFTS_CAPABILITY = 'composerDraftsV1';
/** UTF-8 bytes of draft text; larger saves answer 413 and the draft stays on the device. */
export const MAX_DRAFT_BYTES = 64 * 1024;
const PRUNE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

export interface StoredDraft { text: string; rev: string; updatedAt: number | null }
const NONE: StoredDraft = { text: '', rev: '', updatedAt: null };

export interface ComposerDraftPorts {
  sessionKnown(id: string): boolean;
  sessionPrivate(id: string): boolean;
}

function storeDir(): string { return path.join(dishDir(), 'drafts'); }
function storeFile(sessionId: string): string {
  return path.join(storeDir(), `${crypto.createHash('sha256').update(sessionId).digest('hex').slice(0, 32)}.json`);
}

/** The stored draft; an unreadable or foreign file reads as none (a draft is a convenience, never authority). */
export function readDraft(sessionId: string): StoredDraft {
  try {
    const data: unknown = JSON.parse(fs.readFileSync(storeFile(sessionId), 'utf8'));
    if (record(data) && data.sessionId === sessionId && typeof data.text === 'string' && typeof data.rev === 'string'
      && typeof data.updatedAt === 'number') return { text: data.text, rev: data.rev, updatedAt: data.updatedAt };
  } catch {}
  return NONE;
}

function removeDraft(sessionId: string): void {
  try { fs.unlinkSync(storeFile(sessionId)); } catch {}
}

export function createComposerDraftHandlers(ports: ComposerDraftPorts): {
  get: RouteHandler; put: RouteHandler;
  /** An accepted prompt equal to the stored draft clears it (a sender whose page predates draft sync). */
  clearIfSent(sessionId: string, message: unknown): void;
  removeSession(sessionId: string): void;
  /** Drops drafts untouched for 30 days. */
  prune(now?: number): void;
} {
  /** The canonical id this request may use, or null once it has answered. */
  function admit(req: ApplicationRequest, res: ApplicationResponse): string | null {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.headers[REVIEW_CLIENT_HEADER] !== REVIEW_CLIENT_VALUE) {
      res.status(403).json({ error: 'X-Pi-Dish-Client: 1 header is required' });
      return null;
    }
    let sessionId: string;
    try { sessionId = canonicalSessionId(req.params.id); } catch {
      res.status(400).json({ error: 'Invalid session ID' });
      return null;
    }
    if (!ports.sessionKnown(req.params.id)) { res.status(404).json({ error: 'Session not found' }); return null; }
    if (ports.sessionPrivate(sessionId)) {
      res.status(403).json({ error: 'Private session drafts stay on the device' });
      return null;
    }
    return sessionId;
  }

  const get: RouteHandler = (req, res) => {
    const sessionId = admit(req, res);
    if (sessionId) res.json(readDraft(sessionId));
  };

  const put: RouteHandler = (req, res) => {
    const sessionId = admit(req, res);
    if (!sessionId) return;
    const { text, baseRev } = requestBody(req);
    if (typeof text !== 'string' || typeof baseRev !== 'string') {
      res.status(400).json({ error: 'text and baseRev must be strings' });
      return;
    }
    if (Buffer.byteLength(text, 'utf8') > MAX_DRAFT_BYTES) {
      res.status(413).json({ error: `Drafts are limited to ${MAX_DRAFT_BYTES} bytes` });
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
      const next: StoredDraft = { text, rev: crypto.randomBytes(9).toString('base64url'), updatedAt: Date.now() };
      fs.mkdirSync(storeDir(), { recursive: true, mode: 0o700 });
      replaceFileDurably(storeFile(sessionId), JSON.stringify({ sessionId, ...next }) + '\n');
      res.json(next);
    } catch (error) {
      res.status(500).json({ error: errorMessage(error) });
    }
  };

  function clearIfSent(sessionId: string, message: unknown): void {
    if (typeof message !== 'string' || !message.trim()) return;
    let id: string;
    try { id = canonicalSessionId(sessionId); } catch { return; }
    const stored = readDraft(id);
    if (stored.rev && stored.text.trim() === message.trim()) removeDraft(id);
  }

  function removeSession(sessionId: string): void {
    try { removeDraft(canonicalSessionId(sessionId)); } catch {}
  }

  function prune(now = Date.now()): void {
    let names: string[];
    try { names = fs.readdirSync(storeDir()); } catch { return; }
    for (const name of names) {
      const file = path.join(storeDir(), name);
      try { if (now - fs.statSync(file).mtimeMs > PRUNE_AFTER_MS) fs.unlinkSync(file); } catch {}
    }
  }

  return { get, put, clearIfSent, removeSession, prune };
}
