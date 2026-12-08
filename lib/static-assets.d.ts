// Generated from src/core/static-assets.ts; edit that source and run npm run build:core.
import type { ServerResponse } from 'http';
import type { TransportHandler } from './access-handlers';
export type StaticEncoding = 'br' | 'gzip';
export interface RawVersionParam {
    readonly present: boolean;
    readonly value: string | null;
}
export interface StaticAssetOptions {
    /** Max concurrent cold compression jobs across distinct files (default 2). */
    readonly maxConcurrentCompressions?: number;
    /** Test hook invoked right before an async disk read on cache-hit snapshot loading. */
    readonly beforeRead?: (filePath: string) => void | Promise<void>;
}
export declare const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";
export declare const NO_STORE_CACHE_CONTROL = "no-store";
export declare const REVALIDATE_CACHE_CONTROL = "public, max-age=0";
export declare const STATIC_BROTLI_QUALITY = 9;
export declare const STATIC_GZIP_LEVEL = 6;
export declare const DEFAULT_MAX_CONCURRENT_COMPRESSIONS = 2;
export declare function sha16Of(raw: Buffer): string;
/** Parse `?v=` uniqueness directly from the raw URL query string (no Express param-limit truncation). */
export declare function parseRawVersionParam(rawUrl: string | undefined): RawVersionParam;
/** RFC 9110 Accept-Encoding negotiation preferring `br` > `gzip` on equal q > 0; deflate-only returns null (identity). */
export declare function negotiateStaticEncoding(header: string | string[] | undefined): StaticEncoding | null;
/** Decide `Cache-Control` for a verified byte snapshot; fails closed to `no-store` on skew. */
export declare function staticCacheControl(filePath: string, version: RawVersionParam, snapshotSha16: string | null): string | null;
/** RFC 9110 weak comparison for `If-None-Match`. */
export declare function ifNoneMatchMatches(header: string | string[] | undefined, etag: string): boolean;
export declare function createStaticAssetMiddleware(publicRoot: string, options?: StaticAssetOptions): {
    serve: TransportHandler;
    fallbackErrorGuard: TransportHandler;
    fallbackSetHeaders(res: ServerResponse, filePath: string): void;
};
