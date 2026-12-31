// Generated from src/core/session-catalog-runtime.ts; edit that source and run npm run build:core.
import { type PrimeDaemonSession } from './prime-daemon';
import type { SessionOwnership } from './session-ownership';
import type { BridgeRegistryEntry } from './contracts';
import type { SessionInfo } from './session-metadata';
import type { DiscoveryCandidate, SessionSource } from './session-source';
import type { CatalogAdvice, CatalogSession, SessionCatalog, SessionCatalogOptions } from './session-catalog';
import type { AvailableModel } from './pi-sdk';
import type { CatalogModel } from './session-api';
import type { ServedCacheExpiry } from './cache-lifetime';
export interface CatalogRuntimePorts {
    ownership: SessionOwnership;
    /** Roster-discovered Prime roots attach their lifecycle listeners here. */
    onPrimeSession?(session: PrimeDaemonSession): void;
}
export type SessionFileInfo = SessionInfo & {
    contextWindow: number;
    contextPercent: number;
    cacheExpiry: ServedCacheExpiry | null;
};
export interface CatalogRuntime {
    readonly options: SessionCatalogOptions;
    /**
     * Private rows stay hidden unless `includePrivate` (a PIN-unlocked request). `fresh` walks the stores again: a
     * lookup that picks which session a ref means must not miss one written since the shared walk.
     */
    buildSessionCatalog(options?: {
        activeOnly?: boolean;
        includePrivate?: boolean;
        fresh?: boolean;
    }): SessionCatalog;
    /**
     * One session by its exact route id, without a corpus walk; null when only a catalog can answer. The walk it reads
     * may be old, so it cannot vouch for a short ref: another session may own it by now.
     */
    resolveExactSession(id: string, includePrivate: boolean): CatalogSession | null;
    getActiveSessions(registered?: readonly BridgeRegistryEntry[]): readonly CatalogSession[];
    enumerateSessionCandidates(excludeIds?: ReadonlySet<string>): DiscoveryCandidate[];
    filterSessionsByQuery(list: readonly CatalogSession[], query: string): Promise<readonly CatalogSession[]>;
    resolveRefInCatalog(catalog: SessionCatalog, ref: unknown, exactOnly?: boolean): {
        session: CatalogSession | null;
        matches: CatalogSession[];
    };
    parseSessionFile(source: SessionSource): SessionFileInfo;
    getSessionModels(sessionId: string): Promise<CatalogModel[] | null>;
    refreshPrimeRoster(): Promise<void>;
    getContextWindow(modelId: string | null | undefined): number;
    getModelsCache(): {
        models: AvailableModel[] | null;
        time: number;
    };
    /** Also invalidates the context-window memo. */
    setModelsCache(models: AvailableModel[]): void;
}
export declare function canonicalSessionPath(file: string | null): string | null;
/** Cheap header+stat metadata for a deferred candidate while full indexing is queued. */
export declare function lightweightSessionInfo(source: DiscoveryCandidate): SessionInfo;
export declare function historicalAdvice(source: SessionSource, liveChild?: boolean): CatalogAdvice;
export declare function visitSearchRows<T>(rows: readonly T[], visit: (row: T) => void): Promise<void>;
export declare function createCatalogRuntime(ports: CatalogRuntimePorts): CatalogRuntime;
