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
  /** The source resolved at creation; a legacy record carries neither (pd-7hi7). */
  harnessId?: string;
  file?: string;
  kind?: never;
}

export interface HtmlShareRecord {
  kind: 'html';
  createdAt: number;
  sessionId?: never;
}

/** The transcript a session token was created for. */
export interface SessionShareBinding {
  harnessId: string;
  file: string;
}

export interface SessionShareDto {
  kind: 'session';
  // Invalid legacy identities are returned unchanged, not silently discarded.
  sessionId: unknown;
  harnessId: unknown;
  file: unknown;
  legacy: boolean;
}

export interface HtmlShareDto {
  kind: 'html';
}

export type ShareDto = SessionShareDto | HtmlShareDto;

export interface SessionShareToken {
  token: string;
}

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

/** A live claim and discovery may spell one file differently. */
export function sameShareFile(a: string, b: string): boolean {
  if (a === b) return true;
  try { return fs.realpathSync(a) === fs.realpathSync(b); } catch { return false; }
}

// Idempotent: an existing share for the session reuses its token. A token
// bound to another transcript of that id is retired, never rebound.
export function createShare(sessionId: unknown, binding: SessionShareBinding): string {
  const canonicalId = canonicalSessionId(sessionId);
  const shares = readShares();
  for (const [token, entry] of Object.entries(shares)) {
    const row = asRecord(entry);
    if (!entry || canonical(row.sessionId) !== canonicalId) continue;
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
  const entry: SessionShareRecord = { sessionId: canonicalId, createdAt: Date.now(), ...binding };
  shares[token] = entry;
  writeShares(shares);
  return token;
}

/** Bind a legacy record to the source it was just served from. */
export function bindShare(token: string, binding: SessionShareBinding): void {
  const shares = readShares();
  const row = asRecord(shares[token]);
  if (!row.sessionId || row.harnessId !== undefined || row.file !== undefined) return;
  shares[token] = { ...row, ...binding };
  writeShares(shares);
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

// Returns whether a share existed (and was removed).
export function revokeShare(sessionId: unknown): boolean {
  sessionId = canonical(sessionId);
  const shares = readShares();
  let existed = false;
  for (const [token, entry] of Object.entries(shares)) {
    if (entry && canonical(asRecord(entry).sessionId) === sessionId) {
      delete shares[token];
      removeShareHtml(token);
      existed = true;
    }
  }
  if (existed) writeShares(shares);
  return existed;
}

export function getShare(token: string): ShareDto | null {
  const entry = asRecord(readShares()[token]);
  if (entry.kind === 'html') return { kind: 'html' };
  return entry.sessionId ? {
    kind: 'session', sessionId: canonical(entry.sessionId), harnessId: entry.harnessId, file: entry.file,
    legacy: entry.harnessId === undefined && entry.file === undefined,
  } : null;
}

export function getShareForSession(sessionId: unknown): SessionShareToken | null {
  sessionId = canonical(sessionId);
  const shares = readShares();
  for (const [token, entry] of Object.entries(shares)) {
    if (entry && canonical(asRecord(entry).sessionId) === sessionId) return { token };
  }
  return null;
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
