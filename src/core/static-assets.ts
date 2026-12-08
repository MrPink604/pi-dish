/**
 * Verified-hash immutable static caching and async in-memory Brotli/Gzip serving for `public/`.
 * - Single-snapshot invariant: `immutable` is ONLY ever granted by `serve`, which hashes and serves
 *   the exact same in-memory byte snapshot (for br, gzip, and identity, including small files and woff2).
 * - Everything handled by `express.static` fallback (Range, preconditions other than If-None-Match,
 *   dotfiles, other extensions) NEVER receives `immutable`, and non-2xx/304 responses (e.g. 412/416)
 *   always receive `Cache-Control: no-store` with no asset `ETag`.
 * - HTML (`/` / `*.html`) and `/sw.js` always get `no-store`, even with a matching `?v=`.
 * - `?v=` uniqueness is parsed from the raw URL query string (bypassing Express parameter truncation).
 * - Cold async libuv Brotli-9 / Gzip-6 jobs are bounded by a global concurrency semaphore (default 2).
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
export interface RawVersionParam { readonly present: boolean; readonly value: string | null }
export interface StaticAssetOptions {
  /** Max concurrent cold compression jobs across distinct files (default 2). */
  readonly maxConcurrentCompressions?: number;
  /** Test hook invoked right before an async disk read on cache-hit snapshot loading. */
  readonly beforeRead?: (filePath: string) => void | Promise<void>;
}

export const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
export const NO_STORE_CACHE_CONTROL = 'no-store';
export const REVALIDATE_CACHE_CONTROL = 'public, max-age=0';
export const STATIC_BROTLI_QUALITY = 9;
export const STATIC_GZIP_LEVEL = 6;
export const DEFAULT_MAX_CONCURRENT_COMPRESSIONS = 2;

const HEX_16_RE = /^[0-9a-f]{16}$/;
const SERVED_EXT_RE = /\.(?:html|css|js|svg|woff2)$/i;
const HASHABLE_EXT_RE = /\.(?:css|js|svg|woff2)$/i;
const COMPRESSIBLE_EXT_RE = /\.(?:html|css|js|svg)$/i;
const COMPRESS_MIN_BYTES = 1024n;
const Q_VALUE_RE = /^q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/i;
const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=UTF-8', '.css': 'text/css; charset=UTF-8',
  '.js': 'application/javascript; charset=UTF-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
};
const brotliCompress = promisify(zlib.brotliCompress);
const gzipCompress = promisify(zlib.gzip);

interface StaticFileEntry {
  readonly filePath: string; readonly ino: bigint; readonly size: bigint;
  readonly mtimeNs: bigint; readonly ctimeNs: bigint; readonly sha16: string;
  br?: Buffer; gz?: Buffer;
  brInFlight?: Promise<{ body: Buffer; sha16: string }>;
  gzInFlight?: Promise<{ body: Buffer; sha16: string }>;
}

export function sha16Of(raw: Buffer): string {
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);
}

/** Parse `?v=` uniqueness directly from the raw URL query string (no Express param-limit truncation). */
export function parseRawVersionParam(rawUrl: string | undefined): RawVersionParam {
  if (!rawUrl) return { present: false, value: null };
  const qAt = rawUrl.indexOf('?');
  if (qAt < 0) return { present: false, value: null };
  const hashAt = rawUrl.indexOf('#', qAt + 1);
  const query = hashAt >= 0 ? rawUrl.slice(qAt + 1, hashAt) : rawUrl.slice(qAt + 1);
  let found: string | null = null, count = 0;
  for (const part of query.split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    let key: string;
    try { key = decodeURIComponent((eq >= 0 ? part.slice(0, eq) : part).replace(/\+/g, ' ')); } catch { continue; }
    if (key !== 'v') continue;
    if (++count > 1) return { present: true, value: null };
    try { found = decodeURIComponent((eq >= 0 ? part.slice(eq + 1) : '').replace(/\+/g, ' ')); }
    catch { return { present: true, value: null }; }
  }
  return count === 1 ? { present: true, value: found } : { present: false, value: null };
}

/** RFC 9110 Accept-Encoding negotiation preferring `br` > `gzip` on equal q > 0; deflate-only returns null (identity). */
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

/** Decide `Cache-Control` for a verified byte snapshot; fails closed to `no-store` on skew. */
export function staticCacheControl(filePath: string, version: RawVersionParam, snapshotSha16: string | null): string | null {
  const base = path.basename(filePath).toLowerCase();
  const ext = path.extname(filePath).toLowerCase();
  if (base === 'sw.js' || ext === '.html') return NO_STORE_CACHE_CONTROL;
  if (!HASHABLE_EXT_RE.test(filePath)) return null;
  if (version.present && version.value !== null && HEX_16_RE.test(version.value)
    && snapshotSha16 !== null && version.value === snapshotSha16) {
    return IMMUTABLE_CACHE_CONTROL;
  }
  return version.present || ext === '.css' || ext === '.js' ? NO_STORE_CACHE_CONTROL : null;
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

export function createStaticAssetMiddleware(publicRoot: string, options: StaticAssetOptions = {}): {
  serve: TransportHandler;
  fallbackErrorGuard: TransportHandler;
  fallbackSetHeaders(res: ServerResponse, filePath: string): void;
} {
  const resolvedRoot = path.resolve(publicRoot);
  const realRoot = (() => { try { return fs.realpathSync(resolvedRoot); } catch { return resolvedRoot; } })();
  const maxConcurrent = Math.max(1, options.maxConcurrentCompressions ?? DEFAULT_MAX_CONCURRENT_COMPRESSIONS);
  const cache = new Map<string, StaticFileEntry>();

  let activeCompressions = 0;
  const waitQueue: Array<() => void> = [];
  const acquireSlot = (): Promise<void> => activeCompressions < maxConcurrent
    ? (activeCompressions++, Promise.resolve())
    : new Promise(resolve => waitQueue.push(() => { activeCompressions++; resolve(); }));
  const releaseSlot = () => { activeCompressions--; waitQueue.shift()?.(); };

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

  async function readFreshSnapshot(entry: StaticFileEntry, initialRaw?: Buffer): Promise<{ raw: Buffer; sha16: string }> {
    if (initialRaw) return { raw: initialRaw, sha16: entry.sha16 };
    if (options.beforeRead) await options.beforeRead(entry.filePath);
    const raw = await fs.promises.readFile(entry.filePath);
    const actualSha = sha16Of(raw);
    if (actualSha !== entry.sha16 && cache.get(entry.filePath) === entry) cache.delete(entry.filePath);
    return { raw, sha16: actualSha };
  }

  function compressSnapshot(entry: StaticFileEntry, encoding: StaticEncoding, initialRaw?: Buffer): Promise<{ body: Buffer; sha16: string }> {
    const cached = encoding === 'br' ? entry.br : entry.gz;
    if (cached) return Promise.resolve({ body: cached, sha16: entry.sha16 });
    const inFlight = encoding === 'br' ? entry.brInFlight : entry.gzInFlight;
    if (inFlight) return inFlight;
    const task = (async () => {
      const { raw, sha16 } = await readFreshSnapshot(entry, initialRaw);
      await acquireSlot();
      let buf: Buffer;
      try {
        buf = encoding === 'br'
          ? await brotliCompress(raw, { params: {
              [zlib.constants.BROTLI_PARAM_QUALITY]: STATIC_BROTLI_QUALITY,
              [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
              [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
            } })
          : await gzipCompress(raw, { level: STATIC_GZIP_LEVEL });
      } finally { releaseSlot(); }
      if (sha16 === entry.sha16) {
        if (encoding === 'br') entry.br = buf; else entry.gz = buf;
      }
      return { body: buf, sha16 };
    })().finally(() => { if (encoding === 'br') entry.brInFlight = undefined; else entry.gzInFlight = undefined; });
    if (encoding === 'br') entry.brInFlight = task; else entry.gzInFlight = task;
    return task;
  }

  const serve: TransportHandler = (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.path.startsWith('/api/') || req.path.startsWith('/hosts/')) return next();
    // Range and preconditions other than If-None-Match fall back to express.static (never immutable).
    if (req.headers.range || req.headers['if-match'] || req.headers['if-unmodified-since']
      || req.headers['if-range'] || (req.headers['if-modified-since'] && !req.headers['if-none-match'])) {
      return next();
    }
    const relPath = req.path === '/' ? '/index.html' : req.path;
    let decoded: string;
    try { decoded = decodeURIComponent(relPath); } catch { return next(); }
    if (!decoded.startsWith('/') || decoded.includes('\0') || decoded.includes('\\')) return next();
    if (decoded.split('/').some(seg => seg.startsWith('.'))) return next();
    if (!SERVED_EXT_RE.test(decoded)) return next();
    const resolved = path.resolve(resolvedRoot, '.' + decoded);
    if (!resolved.startsWith(resolvedRoot + path.sep)) return next();
    const hit = statPublicFile(resolved);
    if (!hit) return next();

    const { entry, raw } = hit;
    const rawV = parseRawVersionParam(req.originalUrl || req.url);
    const isCompressible = COMPRESSIBLE_EXT_RE.test(decoded);
    const encoding: StaticEncoding | null = isCompressible && entry.size >= COMPRESS_MIN_BYTES
      ? negotiateStaticEncoding(req.headers['accept-encoding']) : null;

    const resolveBody = encoding
      ? compressSnapshot(entry, encoding, raw)
      : readFreshSnapshot(entry, raw).then(snap => ({ body: snap.raw, sha16: snap.sha16 }));

    void resolveBody.then(({ body, sha16 }) => {
      if (res.headersSent || res.destroyed || res.writableEnded) return;
      const cc = staticCacheControl(resolved, rawV, sha16) ?? REVALIDATE_CACHE_CONTROL;
      const etag = `W/"${sha16}-${encoding ?? 'id'}"`;
      if (ifNoneMatchMatches(req.headers['if-none-match'], etag)) {
        res.setHeader('Cache-Control', cc);
        if (isCompressible) res.vary('Accept-Encoding');
        res.setHeader('ETag', etag);
        res.status(304).end();
        return;
      }
      const ext = path.extname(resolved).toLowerCase();
      res.setHeader('Cache-Control', cc);
      res.setHeader('Content-Type', CONTENT_TYPES[ext] || 'application/octet-stream');
      if (encoding) res.setHeader('Content-Encoding', encoding);
      else res.setHeader('Accept-Ranges', 'bytes');
      if (isCompressible) res.vary('Accept-Encoding');
      res.setHeader('ETag', etag);
      res.setHeader('Content-Length', String(body.length));
      if (req.method === 'HEAD') res.end(); else res.end(body);
    }, () => { if (!res.headersSent && !res.destroyed && !res.writableEnded) next(); });
  };

  // Error-header guard mounted right before express.static for static (non-/api, non-/hosts)
  // GET/HEAD requests: ensures 404 misses, 412, and 416 never cache or leak an asset ETag.
  const fallbackErrorGuard: TransportHandler = (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.path === '/api' || req.path.startsWith('/api/') || req.path === '/hosts' || req.path.startsWith('/hosts/')) return next();
    const origWriteHead = res.writeHead.bind(res);
    res.writeHead = ((statusCode: number, ...args: unknown[]) => {
      res.writeHead = origWriteHead;
      if (statusCode < 200 || (statusCode >= 300 && statusCode !== 304)) {
        res.setHeader('Cache-Control', NO_STORE_CACHE_CONTROL);
        res.removeHeader('ETag');
      }
      return (origWriteHead as (...a: unknown[]) => typeof res)(statusCode, ...args);
    }) as typeof res.writeHead;
    next();
  };

  // Fallback for express.static (Range, If-Match, other conditionals/types): NEVER grants immutable.
  function fallbackSetHeaders(res: ServerResponse, filePath: string): void {
    const expressRes = res as express.Response;
    const rawV = parseRawVersionParam(expressRes.req?.originalUrl || expressRes.req?.url);
    if (/\.(?:html|css|js)$/i.test(filePath) || rawV.present) {
      res.setHeader('Cache-Control', NO_STORE_CACHE_CONTROL);
    }
    if (COMPRESSIBLE_EXT_RE.test(filePath)) expressRes.vary('Accept-Encoding');
  }

  return { serve, fallbackErrorGuard, fallbackSetHeaders };
}
