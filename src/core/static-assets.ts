/**
 * Verified-hash immutable static caching and async in-memory Brotli/Gzip serving for `public/`.
 * - HTML (`/` / `*.html`) and `/sw.js` always get `no-store`, even with a matching `?v=`.
 * - `.js`/`.css`/`.svg`/`.woff2` get `immutable` only when `?v=<16-hex>` equals current disk SHA-256[:16].
 * - Missing or mismatched `?v=` on `.js`/`.css` (or mismatched `?v=` on `.svg`/`.woff2`) serves current
 *   bytes with `no-store` (never 404, never caching wrong bytes under an old hash).
 * - Metadata + compressed buffers are keyed by `(ino, size, mtimeNs, ctimeNs)` from fd `fstat`+read,
 *   and async re-reads re-verify `sha16`. Async libuv Brotli-9 / Gzip-6 avoids event-loop stalls.
 */
import crypto = require('crypto');
import fs = require('fs');
import path = require('path');
import { promisify } from 'util';
import zlib = require('zlib');
import type express = require('express');
import type { ServerResponse } from 'http';
import type { TransportHandler } from './access-handlers';

export type StaticEncoding = 'br' | 'gzip';
export const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
export const NO_STORE_CACHE_CONTROL = 'no-store';
export const REVALIDATE_CACHE_CONTROL = 'public, max-age=0';
export const STATIC_BROTLI_QUALITY = 9;
export const STATIC_GZIP_LEVEL = 6;

const HEX_16_RE = /^[0-9a-f]{16}$/;
const HASHABLE_EXT_RE = /\.(?:css|js|svg|woff2)$/i;
const COMPRESSIBLE_EXT_RE = /\.(?:html|css|js|svg)$/i;
const COMPRESS_MIN_BYTES = 1024n;
const Q_VALUE_RE = /^q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/i;
const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=UTF-8', '.css': 'text/css; charset=UTF-8',
  '.js': 'application/javascript; charset=UTF-8', '.svg': 'image/svg+xml',
};
const brotliCompress = promisify(zlib.brotliCompress);
const gzipCompress = promisify(zlib.gzip);

interface StaticFileEntry {
  readonly filePath: string; readonly ino: bigint; readonly size: bigint;
  readonly mtimeNs: bigint; readonly ctimeNs: bigint; readonly sha16: string;
  br?: Buffer; gz?: Buffer; brInFlight?: Promise<Buffer | null>; gzInFlight?: Promise<Buffer | null>;
}

export function sha16Of(raw: Buffer): string {
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);
}

/** RFC 9110 Accept-Encoding negotiation preferring `br` > `gzip` on equal q > 0. */
export function negotiateStaticEncoding(header: string | string[] | undefined): StaticEncoding | null {
  const raw = Array.isArray(header) ? header.join(',') : header;
  if (!raw) return null;
  const weights: Partial<Record<'br' | 'gzip' | 'identity' | '*', number>> = {};
  for (const part of raw.split(',')) {
    const tokens = part.split(';').map(t => t.trim()).filter(Boolean);
    if (!tokens.length) continue;
    const coding = tokens[0]!.toLowerCase();
    if (coding !== 'br' && coding !== 'gzip' && coding !== 'identity' && coding !== '*') continue;
    let q = 1, valid = true;
    for (let i = 1; i < tokens.length; i++) {
      const m = Q_VALUE_RE.exec(tokens[i]!);
      if (m) { q = Number(m[1]); break; }
      if (/^q\s*=/i.test(tokens[i]!)) { valid = false; break; }
    }
    if (valid && (weights[coding] === undefined || q > weights[coding]!)) weights[coding] = q;
  }
  const wBr = weights.br ?? weights['*'] ?? 0;
  const wGzip = weights.gzip ?? weights['*'] ?? 0;
  const best = wBr > 0 && wBr >= wGzip ? { encoding: 'br' as const, q: wBr }
    : wGzip > 0 ? { encoding: 'gzip' as const, q: wGzip } : null;
  if (!best || (weights.identity !== undefined && weights.identity > best.q)) return null;
  return best.encoding;
}

/** Decide `Cache-Control` for a `public/` file; fails closed to `no-store` on skew. */
export function staticCacheControl(filePath: string, versionQuery: unknown, currentSha16: string | null): string | null {
  const base = path.basename(filePath).toLowerCase();
  const ext = path.extname(filePath).toLowerCase();
  if (base === 'sw.js' || ext === '.html') return NO_STORE_CACHE_CONTROL;
  if (!HASHABLE_EXT_RE.test(filePath)) return null;
  if (typeof versionQuery === 'string' && HEX_16_RE.test(versionQuery) && currentSha16 !== null && versionQuery === currentSha16) {
    return IMMUTABLE_CACHE_CONTROL;
  }
  return versionQuery !== undefined || ext === '.css' || ext === '.js' ? NO_STORE_CACHE_CONTROL : null;
}

/** RFC 9110 weak comparison for `If-None-Match`. */
export function ifNoneMatchMatches(header: string | string[] | undefined, etag: string): boolean {
  const raw = Array.isArray(header) ? header.join(',') : header;
  if (!raw) return false;
  const target = etag.replace(/^W\//, '');
  return raw.split(',').some(part => {
    const candidate = part.trim();
    return candidate === '*' || candidate.replace(/^W\//, '') === target;
  });
}

export function createStaticAssetMiddleware(publicRoot: string): {
  compressed: TransportHandler;
  setHeaders(res: ServerResponse, filePath: string): void;
} {
  const resolvedRoot = path.resolve(publicRoot);
  const realRoot = (() => { try { return fs.realpathSync(resolvedRoot); } catch { return resolvedRoot; } })();
  const cache = new Map<string, StaticFileEntry>();

  function statPublicFile(filePath: string): { entry: StaticFileEntry; raw?: Buffer } | null {
    let st: fs.BigIntStats;
    try { st = fs.statSync(filePath, { bigint: true }); } catch { cache.delete(filePath); return null; }
    if (!st.isFile()) { cache.delete(filePath); return null; }
    const cached = cache.get(filePath);
    if (cached && cached.ino === st.ino && cached.size === st.size
      && cached.mtimeNs === st.mtimeNs && cached.ctimeNs === st.ctimeNs) {
      return { entry: cached };
    }
    try {
      if (!fs.realpathSync(filePath).startsWith(realRoot + path.sep)) { cache.delete(filePath); return null; }
    } catch { cache.delete(filePath); return null; }
    let fd: number | null = null;
    try {
      fd = fs.openSync(filePath, 'r');
      const fst = fs.fstatSync(fd, { bigint: true });
      if (!fst.isFile()) { cache.delete(filePath); return null; }
      const raw = fs.readFileSync(fd);
      const entry: StaticFileEntry = {
        filePath, ino: fst.ino, size: fst.size, mtimeNs: fst.mtimeNs, ctimeNs: fst.ctimeNs, sha16: sha16Of(raw),
      };
      cache.set(filePath, entry);
      return { entry, raw };
    } catch { cache.delete(filePath); return null; } finally { if (fd !== null) try { fs.closeSync(fd); } catch {} }
  }

  function compressEntry(entry: StaticFileEntry, encoding: StaticEncoding, initialRaw?: Buffer): Promise<Buffer | null> {
    const cached = encoding === 'br' ? entry.br : entry.gz;
    if (cached) return Promise.resolve(cached);
    const inFlight = encoding === 'br' ? entry.brInFlight : entry.gzInFlight;
    if (inFlight) return inFlight;
    const task = (async (): Promise<Buffer | null> => {
      let raw = initialRaw;
      if (!raw) {
        raw = await fs.promises.readFile(entry.filePath);
        if (sha16Of(raw) !== entry.sha16) {
          if (cache.get(entry.filePath) === entry) cache.delete(entry.filePath);
          return null;
        }
      }
      const buf = encoding === 'br'
        ? await brotliCompress(raw, { params: {
            [zlib.constants.BROTLI_PARAM_QUALITY]: STATIC_BROTLI_QUALITY,
            [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
            [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
          } })
        : await gzipCompress(raw, { level: STATIC_GZIP_LEVEL });
      if (encoding === 'br') entry.br = buf; else entry.gz = buf;
      return buf;
    })().finally(() => { if (encoding === 'br') entry.brInFlight = undefined; else entry.gzInFlight = undefined; });
    if (encoding === 'br') entry.brInFlight = task; else entry.gzInFlight = task;
    return task;
  }

  const compressed: TransportHandler = (req, res, next) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || req.headers.range) return next();
    const encoding = negotiateStaticEncoding(req.headers['accept-encoding']);
    if (!encoding) return next();
    const relPath = req.path === '/' ? '/index.html' : req.path;
    let decoded: string;
    try { decoded = decodeURIComponent(relPath); } catch { return next(); }
    if (!decoded.startsWith('/') || decoded.includes('\0') || !COMPRESSIBLE_EXT_RE.test(decoded)) return next();
    const resolved = path.resolve(resolvedRoot, '.' + decoded);
    if (!resolved.startsWith(resolvedRoot + path.sep)) return next();
    const hit = statPublicFile(resolved);
    if (!hit || hit.entry.size < COMPRESS_MIN_BYTES) return next();

    const { entry, raw } = hit;
    const cc = staticCacheControl(resolved, req.query?.v, entry.sha16) ?? REVALIDATE_CACHE_CONTROL;
    const etag = `W/"${entry.sha16}-${encoding}"`;
    if (ifNoneMatchMatches(req.headers['if-none-match'], etag)) {
      res.setHeader('Cache-Control', cc); res.vary('Accept-Encoding'); res.setHeader('ETag', etag);
      res.status(304).end();
      return;
    }
    void compressEntry(entry, encoding, raw).then(buf => {
      if (res.headersSent || res.destroyed || res.writableEnded) return;
      if (!buf) { next(); return; }
      const ext = path.extname(resolved).toLowerCase();
      res.setHeader('Cache-Control', cc);
      res.setHeader('Content-Type', CONTENT_TYPES[ext] || 'application/octet-stream');
      res.setHeader('Content-Encoding', encoding);
      res.vary('Accept-Encoding');
      res.setHeader('ETag', etag);
      res.setHeader('Content-Length', String(buf.length));
      if (req.method === 'HEAD') res.end(); else res.end(buf);
    }, () => { if (!res.headersSent && !res.destroyed && !res.writableEnded) next(); });
  };

  function setHeaders(res: ServerResponse, filePath: string): void {
    const expressRes = res as express.Response;
    const sha16 = HASHABLE_EXT_RE.test(filePath) ? (statPublicFile(filePath)?.entry.sha16 ?? null) : null;
    const cc = staticCacheControl(filePath, expressRes.req?.query?.v, sha16);
    if (cc) res.setHeader('Cache-Control', cc);
    if (COMPRESSIBLE_EXT_RE.test(filePath)) expressRes.vary('Accept-Encoding');
  }

  return { compressed, setHeaders };
}
