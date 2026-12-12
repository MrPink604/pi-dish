export interface WorkspaceNode<T> { label: string; path: string; sessions: readonly T[] | null; children: WorkspaceNode<T>[]; count: number; order: number }
export interface WorkspaceBranch<T> { label: string; path: string; sessions: readonly T[] | null; children: Map<string, WorkspaceBranch<T>>; order: number }
export interface SessionFamily<T> { session: T; children: SessionFamily<T>[]; activity: number; size: number; order: number; bridge?: boolean }
export interface Relation { readonly kind?: string | null }
export interface RuntimeInfo { readonly kind?: string; readonly pid?: number | null; readonly server?: string | null; readonly tmuxSession?: string | null; readonly windowIndex?: number | null; readonly windowName?: string | null }
export interface ResponseMetadata {
  readonly usage?: { readonly output?: number; readonly cost?: { readonly total?: number | null } };
  readonly outputTokens?: number;
  readonly durationMs?: number;
  readonly ttftMs?: number;
  readonly streamMs?: number;
  readonly pricingKnown?: boolean;
}
export type CostKey = 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'total';
export type TokenKey = 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'reasoning';
export type Costs = Partial<Record<CostKey, number | null>>;
export type Tokens = Partial<Record<TokenKey, number>>;
export interface UsageBucket {
  tokens?: Tokens;
  costs?: Costs;
  costUnavailable?: Partial<Record<CostKey, number>>;
  calls?: number;
  measured?: number;
  durationMs?: number;
  slowestMs?: number;
  genOutput?: number;
  genMs?: number;
  ttftCount?: number;
  ttftMs?: number;
  slowestTtftMs?: number;
  streamOutput?: number;
  streamMs?: number;
  fastCalls?: number;
  priced?: boolean;
  unpricedCalls?: number;
}
export interface MergedUsage extends UsageBucket {
  tokens: Record<TokenKey, number>;
  costs: Record<CostKey, number>;
  costUnavailable: Record<CostKey, number>;
  calls: number;
  measured: number;
  durationMs: number;
  slowestMs: number;
}
export interface UsageModel { ref: string; provider?: string; model?: string; calls?: number; cost?: number | null; costUnavailable?: Partial<Record<CostKey, number>>; tokens?: Tokens }
export interface MergedUsageModel extends UsageModel { calls: number; cost: number; costUnavailable: Partial<Record<CostKey, number>>; tokens: Record<TokenKey, number> }
export interface UsageDay extends UsageBucket { day: string; days?: number; models?: readonly UsageModel[] }
export interface UsageGroup extends UsageBucket {
  name?: string;
  workspace?: string;
  key?: string;
  id?: string;
  provider?: string;
  model?: string;
  apis?: readonly string[];
  models?: readonly string[];
  modelCount?: number;
  host?: string | null;
  hostLabel?: string | null;
}
export interface UsageBotModel extends UsageBucket { ref: string; provider?: string; model?: string; calls: number }
/** A bot's own model calls, from its host; `models` breaks them down by model ref. */
export interface UsageBot extends UsageBucket {
  id: string;
  name: string;
  calls: number;
  models: readonly UsageBotModel[];
  host?: string | null;
  hostLabel?: string | null;
}
/** Exact bot usage, summed before the listed rows are capped; `botCount` bots could be listed. */
export interface UsageBotTotals extends UsageBucket {
  calls: number;
  botCount: number;
  models: readonly UsageBotModel[];
}
export interface UsageSummary {
  range?: string;
  sort?: string;
  models?: readonly string[] | null;
  totals?: UsageBucket;
  groups?: {
    providers?: readonly UsageGroup[];
    models?: readonly UsageGroup[];
    workspaces?: readonly UsageGroup[];
    sessions?: readonly UsageGroup[];
    /** Absent from servers that predate bot usage (their bots appear among sessions). */
    bots?: readonly UsageBot[];
  };
  daily?: readonly UsageDay[];
  /** Present when at least one answering host separates its bots from sessions. */
  botTotals?: UsageBotTotals;
  /** Every answering host separated its bots (otherwise some bots remain among sessions). */
  botsSeparated?: boolean;
  headlineCosts?: Readonly<Record<string, number | null>>;
  headlineCostsByBucket?: Readonly<Record<string, Costs | null>>;
  headlineCostUnavailable?: Readonly<Record<string, number>>;
  unpricedModelCalls?: number;
  indexing?: boolean;
  discoveryTruncated?: boolean;
  discoverySkipped?: number;
  monthlyBudgetUsd?: number | null;
}
export interface HostUsageSummary { readonly hostId?: string | null; readonly hostLabel?: string | null; readonly summary: UsageSummary }
export interface UsageLimit {
  readonly id?: string; readonly label: string; readonly windowLabel?: string;
  readonly usedFraction: number; readonly resetsAt?: number | null; readonly depletesAt?: number | null;
}
export interface UsageResetCredit { readonly title?: string | null; readonly expiresAt?: number | null; readonly remainingCount?: number }
export interface UsageResetCredits { readonly availableCount?: number | null; readonly credits?: readonly UsageResetCredit[] }
export interface UsageLimitReport { readonly provider: string; readonly planType?: string | null; readonly fetchedAt?: number; readonly limits?: readonly UsageLimit[]; readonly resetCredits?: UsageResetCredits | null }
export interface UsageLimitEntry {
  readonly hostId?: string | null;
  readonly hostLabel: string;
  readonly payload?: { readonly harnesses?: readonly { readonly harness?: string; readonly label?: string; readonly error?: string; readonly reports?: readonly UsageLimitReport[]; readonly accountsWithoutUsage?: readonly string[] }[] };
}
export interface HostUsageLimit extends UsageLimit { planType: string | null; fetchedAt: number; hostLabel: string; hostId?: string | null }
