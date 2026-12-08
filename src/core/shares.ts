/**
 * Public read-only share tokens for sessions and immutable native HTML snapshots.
 * Persistence re-reads HOME on every operation through dish-store.
 */
import crypto = require('crypto');
import fs = require('fs');
import path = require('path');
import { dishDir, readStore, replaceFile, writeStore } from './dish-store';
import { asRecord } from './wire-protocol';
import { canonicalSessionId, tryCanonicalSessionId as canonical } from './session-key';
import type { SessionId } from './contracts';

export interface SessionShareRecord {
  sessionId: SessionId;
  createdAt: number;
  /** Absent on rows from before pd-7hi7; those never serve. */
  binding: SessionShareBinding;
  kind?: never;
}

export interface HtmlShareRecord {
  kind: 'html';
  createdAt: number;
  sessionId?: never;
}

/**
 * The transcript a token was created for: its inode and header id, never its
 * pathname. Appending keeps both; a file replaced under the same name, or a
 * rewrite to a new inode (e.g. an Antigravity re-import), changes them (pd-7hi7).
 */
export interface SessionShareBinding {
  harnessId: string;
  dev: string;
  ino: string;
  headerId: string | null;
}

export interface SessionShareDto {
  kind: 'session';
  // Stored rows are external; the route compares binding to the open transcript.
  sessionId: unknown;
  binding: unknown;
}

export interface HtmlShareDto {
  kind: 'html';
}

export type ShareDto = SessionShareDto | HtmlShareDto;

const HEAD_BYTES = 64 * 1024;

// Stored rows are external; members stay unknown until the route validates them.
function readShares(): Record<string, unknown> {
  return readStore('shares.json');
}

function writeShares(shares: Record<string, unknown>): void {
  writeStore('shares.json', shares);
}

function htmlDir(): string {
  return path.join(dishDir(), 'share-html');
}

function htmlPath(token: string): string {
  return path.join(htmlDir(), `${token}.html`);
}

function removeShareHtml(token: string): void {
  try { fs.unlinkSync(htmlPath(token)); } catch {}
}

/** Identify the transcript open on fd (positional reads leave its offset at 0). */
export function transcriptBinding(fd: number, harnessId: string): SessionShareBinding {
  const st = fs.fstatSync(fd, { bigint: true });
  const head = Buffer.alloc(HEAD_BYTES);
  const lines = head.toString('utf8', 0, fs.readSync(fd, head, 0, HEAD_BYTES, 0)).split('\n');
  let headerId: string | null = null;
  for (const line of lines) {
    let entry; try { entry = asRecord(JSON.parse(line)); } catch { continue; }
    if (entry.type === 'session') { headerId = typeof entry.id === 'string' ? entry.id : null; break; }
  }
  return { harnessId, dev: String(st.dev), ino: String(st.ino), headerId };
}

export function sameBinding(current: SessionShareBinding, stored: unknown): boolean {
  const row = asRecord(stored);
  return row.harnessId === current.harnessId && row.dev === current.dev
    && row.ino === current.ino && row.headerId === current.headerId;
}

// Idempotent per transcript. Any other row for the id, legacy (unbound) or
// bound to another transcript, is retired: its bearer is never handed back.
export function createShare(sessionId: unknown, binding: SessionShareBinding): string {
  const canonicalId = canonicalSessionId(sessionId);
  const shares = readShares();
  let reused: string | null = null;
  let changed = false;
  for (const [token, entry] of Object.entries(shares)) {
    const row = asRecord(entry);
    if (canonical(row.sessionId) !== canonicalId) continue;
    if (!reused && sameBinding(binding, row.binding)) {
      reused = token;
    } else {
      delete shares[token];
      changed = true;
    }
  }
  if (!reused) {
    reused = crypto.randomBytes(16).toString('base64url');
    const entry: SessionShareRecord = { sessionId: canonicalId, createdAt: Date.now(), binding };
    shares[reused] = entry;
    changed = true;
  }
  if (changed) writeShares(shares);
  return reused;
}

export function createHtmlShare(html: string | NodeJS.ArrayBufferView): string {
  const shares = readShares();
  const token = crypto.randomBytes(16).toString('base64url');
  const entry: HtmlShareRecord = { kind: 'html', createdAt: Date.now() };
  shares[token] = entry;
  writeShares(shares);
  try {
    saveShareHtml(token, html);
  } catch (error) {
    const current = readShares();
    delete current[token];
    writeShares(current);
    removeShareHtml(token);
    throw error;
  }
  return token;
}

// The token bound to this transcript of the session, if any.
export function findShare(sessionId: unknown, binding: SessionShareBinding): string | null {
  const canonicalId = canonical(sessionId);
  for (const [token, entry] of Object.entries(readShares())) {
    const row = asRecord(entry);
    if (canonical(row.sessionId) === canonicalId && sameBinding(binding, row.binding)) return token;
  }
  return null;
}

// Removes only the token bound to this transcript; returns it.
export function revokeShare(sessionId: unknown, binding: SessionShareBinding): string | null {
  const token = findShare(sessionId, binding);
  if (!token) return null;
  const shares = readShares();
  delete shares[token];
  writeShares(shares);
  return token;
}

export function getShare(token: string): ShareDto | null {
  const entry = asRecord(readShares()[token]);
  if (entry.kind === 'html') return { kind: 'html' };
  return entry.sessionId ? { kind: 'session', sessionId: canonical(entry.sessionId), binding: entry.binding } : null;
}

// Token-derived filenames are private. Callers create/validate the token first;
// temp + rename keeps readers from seeing a partially replaced HTML snapshot.
function saveShareHtml(token: string, html: string | NodeJS.ArrayBufferView): string {
  if (!readShares()[token]) throw new Error('Unknown share token');
  const dir = htmlDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = htmlPath(token);
  replaceFile(file, html, 0o600);
  return file;
}

export function getShareHtmlPath(token: string): string | null {
  if (!readShares()[token]) return null;
  const file = htmlPath(token);
  try { return fs.statSync(file).isFile() ? file : null; } catch { return null; }
}
