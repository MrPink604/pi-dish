// Generated from src/core/session-files.ts; edit that source and run npm run build:core.
import fs from 'node:fs';
import type { CacheRetentionConfig } from './cache-retention.js';
import type { CacheExpiry, SessionEntries, SessionInfo } from './session-metadata.js';
import type { IndexedUsage, UsageCosts, UsageTokens } from './session-index-data.js';
import type { UsageCostEstimator } from './harness-pricing.js';
import type { PlanProvider, PlanServiceTier, UsageSlotBucket } from './plan-limits.js';
export declare const ROLLOVER_DRAFT_ENTRY_TYPE = "pi-dish-rollover-draft";
export interface SessionPlanModelSpend {
    readonly provider: PlanProvider;
    readonly model: string;
    readonly totalCostUsd: number;
    readonly handoverCostUsd: number;
    /** Standard-rate $ of Fast / Ultrafast turns (parts of `totalCostUsd`). */
    readonly fastCostUsd: number;
    readonly ultrafastCostUsd: number;
    readonly slots: Readonly<Record<string, UsageSlotBucket>>;
}
export interface SessionFileProfile {
    readonly profileId?: string;
    readonly profileVersion?: number;
    readonly harnessId?: string;
}
/** File read options, not an identity or lifecycle authority. SessionSource fits. */
export interface SessionFileSource extends SessionFileProfile {
    readonly file: string;
}
export interface SanitizedUsage extends Partial<UsageTokens> {
    totalTokens?: number;
    cost?: Readonly<Partial<UsageCosts>>;
    cacheWrite1h?: number;
}
export interface AssistantGenStats {
    readonly durationMs?: number;
    readonly outputTokens?: unknown;
    readonly ttftMs?: number;
    readonly streamMs?: number;
}
/** Borrowed display projection: external payloads retain their original values. */
export interface SessionMessage extends AssistantGenStats {
    readonly id?: unknown;
    readonly role?: unknown;
    readonly content: unknown;
    readonly timestamp?: unknown;
    readonly model?: unknown;
    readonly provider?: unknown;
    readonly responseModel?: unknown;
    readonly usage?: Readonly<SanitizedUsage>;
    readonly cacheExpiry?: Readonly<CacheExpiry>;
    readonly errorMessage?: unknown;
    readonly stopReason?: unknown;
    readonly toolName?: unknown;
    readonly toolCallId?: unknown;
    readonly isError?: unknown;
    readonly customType?: unknown;
    readonly details?: unknown;
    readonly display?: unknown;
}
export interface SessionStats {
    readonly tokens: Readonly<Omit<UsageTokens, 'reasoning'>>;
    readonly reasoningTokens: number;
    readonly cost: number;
    readonly costs: Readonly<UsageCosts>;
    readonly costUnavailable: Readonly<UsageCosts>;
    readonly responseTiming: Readonly<{
        measured: number;
        medianMs: number | null;
        slowestMs: number | null;
    }>;
    readonly ttftTiming: Readonly<{
        measured: number;
        medianMs: number | null;
        slowestMs: number | null;
    }>;
    readonly userMessages: number;
    readonly assistantMessages: number;
    readonly toolCalls: number;
    readonly toolResults: number;
    readonly compactions: number;
    readonly genMs: number;
    readonly genOutput: number;
    readonly streamMs: number;
    readonly streamOutput: number;
    readonly providers: readonly string[];
    readonly apis: readonly string[];
    readonly fastCalls: number;
    readonly hardCacheMisses: number;
    readonly planModelSpends?: readonly SessionPlanModelSpend[];
}
/** Direct parser output retains malformed JSON tree ids; the index validates its leaf. */
export interface SessionSearchProjection {
    text: string;
    tree: boolean;
    leafId: unknown;
}
interface ModelContinuity {
    provider: unknown;
    model: unknown;
}
declare function source(candidate: string | SessionFileSource): SessionFileSource;
export { source as normalizeSessionSource };
export declare function messageVariant(candidate: SessionFileSource): string;
export declare function sameFile(left: fs.Stats, right: fs.Stats): boolean;
export declare function sameInodeUnchangedOrGrown(left: fs.Stats, right: fs.Stats): boolean;
export declare function readSessionFileEntries(file: string, stats?: fs.Stats, profileId?: string): {
    entries: SessionEntries;
    endsNl: boolean;
};
export declare function getSessionInfo(filePath: string | SessionFileSource): SessionInfo;
/** OMP's active leaf after `entry` (`PQ` in omp SessionTree); non-OMP profiles always advance to `entry.id`. */
export declare function entryActiveLeaf(entry: {
    readonly id?: unknown;
    readonly activeLeafId?: unknown;
}, profileId?: string): unknown;
/** Fallback when an OMP side entry's activeLeafId does not exist in the tree (`QMe` in omp SessionTree). */
export declare function resolveTipLeaf(tipLeafId: unknown, lastOwnLeafId: unknown, hasId: (id: unknown) => boolean): unknown;
export declare function parseSessionEntry(line: string): unknown;
/** The next prompt omp predicted for its latest finished turn; `text` is null when that turn has none to offer. */
export interface PromptPrediction {
    readonly id: string;
    readonly text: string | null;
}
/**
 * omp's stored `composer-prediction` for the turn `leaf` is on (default: the leaf the file ends at); null when a
 * later message or compaction retired it, or none is stored yet. Reads backwards, no further than the last message.
 */
export declare function readPromptPrediction(file: string, leaf?: unknown): PromptPrediction | null;
export declare function parseSessionEntries(content: string): SessionEntries;
type ServiceTierFamily = 'openai' | 'anthropic' | 'google';
type ServiceTierContinuity = Partial<Record<ServiceTierFamily, string>> | null;
/**
 * The tier an assistant turn was served at. OMP records the served `serviceTier` on each response; entries without
 * it fall back to the /fast continuity (`service_tier_change`); unknown is normal.
 */
export declare function assistantPlanTier(message: Record<string, unknown>, provider: unknown, tiers: ServiceTierContinuity): PlanServiceTier;
export declare function messageSearchSlice(raw: unknown): {
    role: unknown;
    text: string;
} | null;
export interface ProjectionState {
    model: ModelContinuity;
    tiers: {
        value: ServiceTierContinuity;
    };
    cacheExpiry: CacheExpiry | null;
}
export declare function createProjectionState(from?: ProjectionState): ProjectionState;
export declare function stepProjectionState(entry: Record<string, unknown>, candidate: SessionFileProfile, state: ProjectionState, cacheConfig: CacheRetentionConfig): CacheExpiry | null;
export declare function projectSessionEntry(raw: unknown, candidate: SessionFileProfile, state: ProjectionState, estimateCost: UsageCostEstimator, cacheConfig: CacheRetentionConfig): {
    entry: Record<string, unknown>;
    message: SessionMessage | null;
    responseCacheExpiry: CacheExpiry | null;
    served: CacheExpiry | null;
};
export declare function sanitizeUsage(usage: unknown): SanitizedUsage | undefined;
export declare const MESSAGE_BUFFER_LIMIT: number;
export declare function readExact(fd: number, buf: Buffer, len: number, pos: number): number;
export declare function anchoredDigest(fd: number, size: number): Buffer | undefined;
export declare function stableAnchoredDigest(file: string, stats: fs.Stats, expected?: Buffer): Buffer | undefined;
export declare function readSessionMessages(filePath: string | SessionFileSource): readonly SessionMessage[];
export declare function readSessionMessagesAtLeaf(filePath: string | SessionFileSource, leafId: unknown): readonly SessionMessage[];
export declare function readSessionBranch(filePath: string | SessionFileSource, leafId?: unknown): {
    readonly messages: readonly SessionMessage[];
    readonly emptyBranch: boolean;
};
export declare function readSessionMessageById(filePath: string | SessionFileSource, entryId: unknown): SessionMessage | null;
/**
 * Lowercased text index-aligned with readSessionMessages, memoized on the shared
 * cache entry so both come from one revalidation.
 */
export declare function readSessionSearchText(filePath: string | SessionFileSource): {
    readonly messages: readonly SessionMessage[];
    readonly texts: readonly string[];
};
export declare const SEARCH_TEXT_SESSION_CAP = 4000000;
/** Streaming search-text accumulator shared by sync, delta, and chunked full indexing. */
export declare function createSearchIndexBuilder(trackTree?: boolean, profileId?: string): {
    add(raw: unknown): void;
    finish(): SessionSearchProjection;
};
export declare function buildSearchTextFromContent(content: string, profileId?: string): string;
export declare function buildSearchIndexFromEntries(entries: SessionEntries, profileId?: string): SessionSearchProjection;
export declare function extendSearchIndexFromEntries(entries: SessionEntries, tree: boolean, leafId: string | null, profileId?: string): SessionSearchProjection | null;
export interface SessionStatsAccumulator {
    addEntry(raw: unknown): void;
    addCounts(counts: {
        userMessages?: number;
        toolResults?: number;
        compactions?: number;
    }): void;
    finish(): SessionStats;
}
/** Shared stats accumulator used by both sync getSessionStats and indexed readSessionStatsAsync. */
export declare function createSessionStatsAccumulator(candidate?: SessionFileProfile): SessionStatsAccumulator;
export declare function buildIndexedUsageFromContent(content: string, candidate?: SessionFileProfile): IndexedUsage;
export declare function buildIndexedUsageFromEntries(entries: SessionEntries, candidate?: SessionFileProfile, estimateCost?: UsageCostEstimator): IndexedUsage;
/** O(delta) for append-only files; requires `state` and mutates `usage`. */
export declare function extendIndexedUsageFromEntries(usage: IndexedUsage, entries: SessionEntries, candidate?: SessionFileProfile, estimateCost?: UsageCostEstimator): IndexedUsage;
export declare function getSessionStats(filePath: string | SessionFileSource): Readonly<SessionStats>;
/** Bounded header read; null when unreadable/absent. */
export declare function readSessionCwd(filePath: string | SessionFileSource): unknown;
/**
 * Bounded tail read: harnesses stamp a terminal entry on dispose. Null ("not
 * finished") when no complete line. Never grep the whole file for a marker: a
 * transcript may discuss it, and a revived session appends past its exit entry.
 */
export declare function readSessionTailEntry(input: string | SessionFileSource): unknown;
export declare function onResetCaches(hook: () => void): void;
/** Test hook: fixtures rewritten in place are re-read. */
export declare function resetCaches(): void;
