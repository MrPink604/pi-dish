// Generated from src/core/plan-limits.ts; edit that source and run npm run build:core.
export type PlanProvider = 'anthropic' | 'openai-codex' | 'google-antigravity';
export interface UsageSlotBucket {
    cost: number;
    calls: number;
    rolloverCost?: number;
    rolloverCalls?: number;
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
    samples: readonly PlanLimitSample[];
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
}
export interface PlanLimitOtherRow {
    count: number;
    spendUsd: number;
    shareOfObserved: number;
    estFraction: number | null;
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
    calibration: PlanLimitCalibration;
    observedSpendUsd: number;
    attributedFraction: number | null;
    externalFraction: number | null;
    rows: PlanLimitRow[];
    otherRow: PlanLimitOtherRow | null;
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
export declare const DEFAULT_ACCOUNT = "default";
export declare const WEEK_MS: number;
export declare const SLOT_MS: number;
export declare const SLOT_RETENTION_MS: number;
export declare const DEFAULT_POLL_INTERVAL_MS: number;
export declare const FRESH_SAMPLE_SKIP_MS: number;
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
export declare function sumSlotsInRange(slots: Readonly<Record<string, UsageSlotBucket>>, fromMs: number, toMs: number): {
    cost: number;
    calls: number;
    rolloverCost: number;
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
export declare function flushPlanLimits(): void;
export declare function resetPlanLimitsForTests(): void;
export declare function calibrateLimit(rawSamples: readonly PlanLimitSample[], spendInRange: (fromMs: number, toMs: number) => number, { sliding, now }: {
    sliding: boolean;
    now: number;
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
    persistRates?: boolean;
}): PlanLimitsReport;
export declare function estimateSessionPlanLimits(models: readonly {
    provider: string;
    model: string;
    totalCostUsd: number;
    currentWeekCostUsd: number;
    handoverCostUsd: number;
}[], turns: number, rates?: readonly PlanLimitRate[]): SessionPlanLimitEntry[] | null;
/** 15-min background usage poller: runs ONLY while a session is working, with no overlap. */
export declare function createPlanLimitsPoller(ports: {
    intervalMs?: number;
    hasLocalWorking(): boolean;
    collectRemoteSlices(): Promise<{
        slices: HostPlanLimitSlice[];
        allOnline: boolean;
    }>;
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
