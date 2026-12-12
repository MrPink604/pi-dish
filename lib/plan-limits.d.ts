// Generated from src/core/plan-limits.ts; edit that source and run npm run build:core.
export type PlanProvider = 'anthropic' | 'openai-codex' | 'google-antigravity';
/** Speed tier a turn was served at: OMP's `serviceTier` priority (Fast) or ultrafast; anything else is normal. */
export type PlanServiceTier = 'normal' | 'fast' | 'ultrafast';
/**
 * `cost` is standard-rate notional $; `fastCost`/`ultrafastCost` are the parts of it served at those tiers.
 * `unpricedCalls` counts turns with no known standard price (not counted as free).
 */
export interface UsageSlotBucket {
    cost: number;
    calls: number;
    rolloverCost?: number;
    rolloverCalls?: number;
    fastCost?: number;
    ultrafastCost?: number;
    unpricedCalls?: number;
}
export interface PlanLimitSample {
    t: number;
    account: string;
    provider: PlanProvider;
    limitId: string;
    label: string;
    u: number;
    r: number | null;
    src: 'diag' | 'cli' | 'peer';
    plan?: string | null;
    online?: boolean;
}
export interface HostModelSlotSpend {
    provider: PlanProvider;
    model: string;
    slots: Readonly<Record<string, UsageSlotBucket>>;
}
export interface HostSessionSlotSpend {
    id: string;
    name: string;
    harnessId: string;
    isBot: boolean;
    isPrivateAggregate?: boolean;
    models: readonly HostModelSlotSpend[];
}
export interface HostPlanLimitSlice {
    hostId: string;
    hostLabel: string;
    generatedAt: number;
    working: boolean;
    indexing: boolean;
    sessions: readonly HostSessionSlotSpend[];
}
export interface UnattributedHost {
    hostId: string;
    label: string;
    reason: 'sleeping' | 'offline' | 'unsupported';
}
export interface PlanLimitCalibration {
    status: 'calibrated' | 'learning';
    fractionPerUsd: number | null;
    usdPerPercent: number | null;
    intervals: number;
    needIntervals: number;
    totalDelta: number;
    needDelta: number;
    scaled: boolean;
    scale: number;
    /** Set when a learning reset applies: the fit ignores meter ticks before this time. */
    resetAt?: number;
}
/** A learning reset for one account group (`account` + `provider`), or one of its limits when `limitId` is set. */
export interface PlanLimitReset {
    account: string;
    provider: PlanProvider;
    limitId: string | null;
    at: number;
}
export interface PlanLimitRow {
    id: string;
    name: string;
    hostId: string;
    hostLabel: string;
    harnessId: string;
    isBot: boolean;
    isPrivateAggregate?: boolean;
    spendUsd: number;
    shareOfObserved: number;
    estFraction: number | null;
    handoverSpendUsd: number;
    handoverFraction: number | null;
    calls: number;
    /** Standard-rate $ of Fast/Ultrafast turns (part of `spendUsd`); absent when none. */
    fastSpendUsd?: number;
}
export interface PlanLimitOtherRow {
    count: number;
    spendUsd: number;
    shareOfObserved: number;
    estFraction: number | null;
    fastSpendUsd?: number;
}
export interface PlanLimitWindowAttribution {
    account: string;
    provider: PlanProvider;
    limitId: string;
    label: string;
    planType: string | null;
    sliding: boolean;
    usedFraction: number;
    resetsAt: number | null;
    sampledAt: number;
    windowStart: number;
    /** Projected exhaustion, capped at resetsAt when the allowance should last. */
    depletesAt?: number;
    calibration: PlanLimitCalibration;
    observedSpendUsd: number;
    attributedFraction: number | null;
    externalFraction: number | null;
    rows: PlanLimitRow[];
    otherRow: PlanLimitOtherRow | null;
    /** Standard-rate $ of Fast/Ultrafast turns in the window (part of `observedSpendUsd`). */
    fastSpendUsd: number;
    /** Standard-rate $ per 1% for this window's Fast/Ultrafast turns; null without such spend or a calibration. */
    fastUsdPerPercent: number | null;
}
export interface PlanLimitRate {
    account: string;
    provider: PlanProvider;
    limitId: string;
    label: string;
    fractionPerUsd: number | null;
    usdPerPercent: number | null;
    intervals: number;
    totalDelta: number;
    resetsAt: number | null;
    usedFraction: number | null;
    windowStart?: number | null;
    calibrated: boolean;
}
export interface PlanLimitsReport {
    generatedAt: number;
    indexing: boolean;
    windows: PlanLimitWindowAttribution[];
    rates: PlanLimitRate[];
    unattributedHosts: UnattributedHost[];
}
export interface SessionPlanLimitEntry {
    provider: PlanProvider;
    limitId: string;
    label: string;
    calibrated: boolean;
    estimatedFraction: number | null;
    currentWeekFraction: number | null;
    handoverFraction: number | null;
    avgTurnFraction: number | null;
    usdPerPercent: number | null;
}
/** OMP's served (or requested) service tier string as a plan tier; null when absent. */
export declare function planTierOf(value: unknown): PlanServiceTier | null;
/** Allowance used per standard-rate $ at `tier`, relative to normal; null when unknown. */
export declare function planTierMultiplier(provider: unknown, model: unknown, tier: PlanServiceTier): number | null;
/**
 * Quota-equivalent $ for one model's slot sums: standard $ with Fast/Ultrafast turns scaled by their multiplier.
 * `known` is false when a turn had no standard price or such a turn's multiplier is missing (counted at 1x).
 */
export declare function quotaSpend(provider: unknown, model: unknown, s: {
    cost: number;
    fastCost: number;
    ultrafastCost: number;
    unpricedCalls?: number;
}): {
    usd: number;
    known: boolean;
};
export declare const DEFAULT_ACCOUNT = "default";
export declare const WEEK_MS: number;
export declare const SLOT_MS: number;
export declare const SLOT_RETENTION_MS: number;
export declare const DEFAULT_POLL_INTERVAL_MS: number;
export declare const FRESH_SAMPLE_SKIP_MS: number;
export declare const SAMPLE_MAX_AGE_MS: number;
export declare const MAX_SAMPLES = 4000;
/** Only the hub (a host with configured remotes, or explicitly opted in) calibrates rates. */
export declare function isPlanLimitsHub(remoteCount: number, settings?: Record<string, unknown>): boolean;
export declare function canonicalPlanProvider(value: unknown): PlanProvider | null;
/** True only for weekly (7d) windows; rejects 5h, daily and monthly buckets. */
export declare function isWeeklyLimit(limit: {
    id?: string | null;
    label?: string | null;
    windowId?: string | null;
    windowLabel?: string | null;
    durationMs?: number | null;
}): boolean;
export declare function modelMatchesWeeklyLimit(provider: unknown, model: unknown, limitId: string, siblings?: readonly string[]): boolean;
/** UTC 15-minute slot key `YYYY-MM-DDTHH:MM` (MM in 00/15/30/45). */
export declare function utcSlotKey(ms: number): string;
export declare function parseUtcSlotMs(key: string): number;
/** Validate and sanitize an untrusted peer slice on ingress; drops malformed entries and spend older than 9 days. */
export declare function sanitizeHostPlanLimitSlice(raw: unknown, fallback: {
    hostId: string;
    hostLabel: string;
    now?: number;
}): HostPlanLimitSlice | null;
export declare function sumSlotsInRange(slots: Readonly<Record<string, unknown>>, fromMs: number, toMs: number): {
    cost: number;
    calls: number;
    rolloverCost: number;
    fastCost: number;
    ultrafastCost: number;
    unpricedCalls: number;
};
/** Passively harvest weekly claude-code.rate-limit diagnostics during indexing. */
export declare function extractRateLimitSamples(entries: readonly unknown[]): PlanLimitSample[];
/** Extract weekly samples from normalized `/api/usage-limits` harness results. */
export declare function extractUsageLimitsSamples(harnesses: readonly unknown[], options?: {
    now?: number;
    online?: boolean;
}): PlanLimitSample[];
export declare function recordPlanLimitSamples(samples: readonly PlanLimitSample[], now?: number): number;
export declare function getStoredPlanLimitSamples(now?: number): PlanLimitSample[];
export declare function getCachedPlanLimitRates(): PlanLimitRate[];
export declare function getPlanLimitResets(): PlanLimitReset[];
/**
 * The time before which meter ticks are ignored for this limit (0 when never reset). A marker older than the sample
 * horizon hides nothing still stored, so it no longer applies.
 */
export declare function planLimitResetCutoff(resets: readonly PlanLimitReset[], key: Pick<PlanLimitSample, 'account' | 'provider' | 'limitId'>, now?: number): number;
/**
 * Restart learning for one account group (or one of its limits) from `now`. Samples stay on disk; the fit ignores
 * ticks before the marker. Throws when the marker cannot be persisted, so a caller never reports a reset that a
 * restart would forget.
 */
export declare function resetPlanLimitLearning(scope: Omit<PlanLimitReset, 'at'>, now?: number): PlanLimitReset;
export declare function flushPlanLimits(): void;
export declare function resetPlanLimitsForTests(): void;
export declare function projectUsageReport(report: {
    provider: string;
    planType: string | null;
    fetchedAt: number | null;
    limits: readonly {
        id: string | null;
        label: string;
        windowLabel: string | null;
        durationMs?: number;
        usedFraction: number;
        resetsAt: number | null;
        depletesAt?: number;
    }[];
}, now?: number): void;
/**
 * `spendInRange` returns quota-equivalent $ (`quotaSpend`), or null for an interval holding unpriced turns or
 * Fast/Ultrafast spend whose multiplier is unknown; such intervals are left out so they cannot shift the normal-mode $/%.
 */
export declare function calibrateLimit(rawSamples: readonly PlanLimitSample[], spendInRange: (fromMs: number, toMs: number) => number | null, { sliding, now, since }: {
    sliding: boolean;
    now: number;
    since?: number;
}): {
    calibration: PlanLimitCalibration;
    currentEpochStart: number;
};
export declare function attributeWindow(input: {
    account: string;
    provider: PlanProvider;
    limitId: string;
    label: string;
    planType: string | null;
    sliding: boolean;
    usedFraction: number;
    resetsAt: number | null;
    sampledAt: number;
    windowStart: number;
    now: number;
    calibration: PlanLimitCalibration;
    slices: readonly HostPlanLimitSlice[];
    siblingLimitIds: readonly string[];
}): PlanLimitWindowAttribution;
export declare function computePlanLimits(input: {
    slices: readonly HostPlanLimitSlice[];
    samples: readonly PlanLimitSample[];
    now?: number;
    unattributedHosts?: readonly UnattributedHost[];
    calibrate?: boolean;
    cacheRates?: boolean;
    persistRates?: boolean;
    /** Learning resets (`getPlanLimitResets()`); ticks before a matching marker are left out of the fit. */
    resets?: readonly PlanLimitReset[];
}): PlanLimitsReport;
export declare function estimateSessionPlanLimits(models: readonly {
    provider: string;
    model: string;
    totalCostUsd: number;
    currentWeekCostUsd: number;
    handoverCostUsd: number;
    currentWeekHandoverCostUsd?: number;
    slots?: Readonly<Record<string, UsageSlotBucket>>;
}[], turns: number, rates?: readonly PlanLimitRate[], now?: number): SessionPlanLimitEntry[] | null;
/** 15-min background usage poller: runs ONLY while a session is working, with no overlap. */
export declare function createPlanLimitsPoller(ports: {
    intervalMs?: number;
    enabled?: () => boolean;
    hasLocalWorking(): boolean;
    hasRemoteWorking?(): boolean;
    collectRemoteSlices(): Promise<{
        slices: HostPlanLimitSlice[];
        allOnline: boolean;
    }>;
    onRemoteSlices?(slices: readonly HostPlanLimitSlice[]): void;
    buildLocalSlice(): HostPlanLimitSlice;
    pollUsageHarnesses(staleProviders: ReadonlySet<PlanProvider>): Promise<PlanLimitSample[]>;
    now?: () => number;
    log?: (message: string) => void;
}): {
    start(): void;
    stop(): void;
    tick: () => Promise<boolean>;
    isRunning: () => boolean;
};
