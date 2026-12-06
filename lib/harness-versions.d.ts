// Generated from src/core/harness-versions.ts; edit that source and run npm run build:core.
/** Versions the fake agents and protocol captures were verified against, per harness. */
export declare const STATIC_VERIFIED_VERSIONS: Readonly<Record<string, readonly string[]>>;
/**
 * Extension UI status key carrying the notice. Browsers render it on the
 * harness chip; older browsers show it as an ordinary status line.
 */
export declare const HARNESS_VERSION_STATUS_KEY = "harness-version";
export interface ObservedVersion {
    readonly version: string;
    readonly at: string;
    readonly via: string;
}
export declare function observedHarnessVersions(harness: string): ObservedVersion[];
export declare function harnessVersionVerified(harness: string, version: string): boolean;
/**
 * Records `version` of `harness` as seen working on this host: `added`,
 * `known` when it already was, or `busy` when another writer held the lock
 * past LOCK_WAIT_MS (logged; the next good turn records it). `via` says who
 * vouched: `turn` or `cli`.
 */
export declare function recordHarnessVersionOk(harness: string, version: string, via?: string): Promise<'added' | 'known' | 'busy'>;
/** The notice for an unverified version, or null when there is nothing to say. */
export declare function unverifiedVersionNotice(harness: string, label: string, version: string | null): string | null;
