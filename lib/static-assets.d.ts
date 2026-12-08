// Generated from src/core/static-assets.ts; edit that source and run npm run build:core.
import type { ServerResponse } from 'http';
import type { TransportHandler } from './access-handlers';
export type StaticEncoding = 'br' | 'gzip';
export declare const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";
export declare const NO_STORE_CACHE_CONTROL = "no-store";
export declare const REVALIDATE_CACHE_CONTROL = "public, max-age=0";
export declare const STATIC_BROTLI_QUALITY = 9;
export declare const STATIC_GZIP_LEVEL = 6;
export declare function sha16Of(raw: Buffer): string;
/** RFC 9110 Accept-Encoding negotiation preferring `br` > `gzip` on equal q > 0. */
export declare function negotiateStaticEncoding(header: string | string[] | undefined): StaticEncoding | null;
/** Decide `Cache-Control` for a `public/` file; fails closed to `no-store` on skew. */
export declare function staticCacheControl(filePath: string, versionQuery: unknown, currentSha16: string | null): string | null;
/** RFC 9110 weak comparison for `If-None-Match`. */
export declare function ifNoneMatchMatches(header: string | string[] | undefined, etag: string): boolean;
export declare function createStaticAssetMiddleware(publicRoot: string): {
    compressed: TransportHandler;
    setHeaders(res: ServerResponse, filePath: string): void;
};
