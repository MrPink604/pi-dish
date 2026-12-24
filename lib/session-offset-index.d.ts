// Generated from src/core/session-offset-index.ts; edit that source and run npm run build:core.
/**
 * Non-blocking in-memory byte-offset & tree index for large (>16 MiB) Pi/OMP transcripts.
 * Keeps no full parsed transcript copy in memory and yields between bounded read slices so
 * cold opens, live appends, branch switches, older pages and attachment lookups never stall
 * the event loop. Smaller transcripts and agy-brain transcripts stay on session-files.ts.
 */
import fs from 'node:fs';
import type { CatchupEffects } from './transcript-catchup.js';
import type { SessionFileSource, SessionMessage, SessionStats } from './session-files.js';
export interface IndexedSearchResult {
    readonly matches: readonly {
        readonly index: number;
        readonly role: unknown;
    }[];
    readonly totalMessages: number;
}
export interface IndexedPageOptions {
    leafId?: unknown;
    limit: number;
    before?: number | null;
    after?: number | null;
    tailLimit?: number | null;
    collectEchoes?: boolean;
    signal?: AbortSignal;
}
export interface IndexedPageResult {
    readonly totalMessages: number;
    readonly startIdx: number;
    readonly endIdx: number;
    readonly pageMessages: readonly SessionMessage[];
    readonly emptyBranch?: boolean;
    readonly catchup?: {
        afterId: string | null;
        skipped?: CatchupEffects;
    };
    readonly sparseTaskEntries?: readonly {
        readonly msgIdx: number;
        readonly msg: SessionMessage;
    }[];
}
export declare function resetOffsetIndexCache(): void;
export declare const isOffsetIndexBuilding: () => boolean;
export declare function offsetIndexMetrics(): {
    cachedFiles: number;
    builds: number;
    inFlight: number;
    slowParseFiles: number;
    searchTextCacheFiles: number;
    searchCacheHits: number;
    statsCacheHits: number;
};
export declare function isOffsetIndexCandidate(filePath: string | SessionFileSource, stats?: fs.Stats): boolean;
export declare function readSessionPageAsync(filePath: string | SessionFileSource, options: IndexedPageOptions): Promise<IndexedPageResult>;
export declare function readSessionMessageByIdAsync(filePath: string | SessionFileSource, entryId: unknown, legacyIndex?: number | null, signal?: AbortSignal): Promise<SessionMessage | null>;
/** Scans backwards from the tip for the last assistant row with visible text (bounded), matching assistantPreview. */
export declare function readLastAssistantMessageAsync(filePath: string | SessionFileSource, signal?: AbortSignal): Promise<SessionMessage | null>;
/** Non-blocking active message count; refreshes/extends the offset index rather than falling back to sync parse. */
export declare function readSessionMessageCountAsync(filePath: string | SessionFileSource, signal?: AbortSignal): Promise<number>;
/** O(1) count when the offset index is warm and fresh; null otherwise. */
export declare function getCachedOffsetMessageCount(filePath: string | SessionFileSource): number | null;
/** Non-blocking session stats using offset-index flag bits and the shared stats accumulator. */
export declare function readSessionStatsAsync(filePath: string | SessionFileSource, signal?: AbortSignal): Promise<Readonly<SessionStats>>;
/** Non-blocking chunked in-session search over active messages, backed by a size-bounded text cache for repeat queries. */
export declare function searchSessionMessagesAsync(filePath: string | SessionFileSource, tokens: readonly string[], mode: 'message' | 'any', signal?: AbortSignal): Promise<IndexedSearchResult>;
