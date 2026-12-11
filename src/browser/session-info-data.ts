import type { Costs, Tokens, RuntimeInfo, CostKey } from './shared-helper-types';
import type { SessionPlanModelSpendView } from './usage-data';
import { record, finite, text, count } from '../core/helper-values';
import { USAGE_MERGE_COST_KEYS, USAGE_MERGE_TOKEN_KEYS } from './helper-usage';
export interface SessionPlanLimit {
  readonly provider: string;
  readonly limitId: string;
  readonly label: string;
  readonly calibrated: boolean;
  readonly estimatedFraction: number | null;
  readonly currentWeekFraction: number | null;
  readonly handoverFraction: number | null;
  readonly avgTurnFraction: number | null;
  readonly usdPerPercent: number | null;
}
export interface SessionStats {
  readonly model: string; readonly thinkingLevel: string; readonly cwd: string; readonly sessionFile: string;
  readonly userMessages: number; readonly assistantMessages: number; readonly toolCalls: number; readonly compactions: number; readonly hardCacheMisses: number;
  readonly genOutput: number; readonly genMs: number; readonly streamOutput: number; readonly streamMs: number; readonly reasoningTokens: number; readonly cost: number | null;
  readonly providers: readonly string[]; readonly apis: readonly string[]; readonly fastCalls: number;
  readonly contextUsage: { readonly tokens: number | null; readonly contextWindow: number | null; readonly percent: number | null };
  readonly responseTiming: { readonly measured: number; readonly medianMs: number; readonly slowestMs: number };
  readonly ttftTiming: { readonly measured: number; readonly medianMs: number; readonly slowestMs: number };
  readonly costs: Costs; readonly costUnavailable: Readonly<Record<CostKey, number>>; readonly tokens: Tokens; readonly runtime: RuntimeInfo | null;
  readonly planLimit?: readonly SessionPlanLimit[];
  readonly planModelSpends?: readonly SessionPlanModelSpendView[];
}
export interface PublishedPage { readonly token: string; readonly path: string; readonly url: string; readonly title: string; readonly root: string; readonly missing: boolean; readonly createdAt: number }
export interface SessionShare { readonly path: string; readonly url: string }
export interface BrainArtifact {
  readonly name: string; readonly path: string; readonly kind: 'markdown' | 'html' | 'image' | 'video';
  readonly size: number; readonly updatedAt: string; readonly summary: string;
  readonly requestFeedback: boolean; readonly artifactType: string;
}
const nullable = (value: unknown) => finite(value) ? value : null;
const object = (value: unknown) => record(value) ? value : {};
const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.length > 0) : [];
export function decodeSessionStats(value: unknown): SessionStats {
  if (!record(value)) throw new Error('Invalid session stats');
  if (typeof value.error === 'string' && value.error) throw new Error(value.error);
  const context = object(value.contextUsage), timing = object(value.responseTiming), ttft = object(value.ttftTiming), costs = object(value.costs), unavailable = object(value.costUnavailable), tokens = object(value.tokens), runtime = object(value.runtime);
  const planLimit: SessionPlanLimit[] | undefined = Array.isArray(value.planLimit)
    ? value.planLimit.flatMap((raw: unknown): SessionPlanLimit[] => {
      if (!record(raw) || typeof raw.provider !== 'string' || typeof raw.limitId !== 'string') return [];
      return [{
        provider: raw.provider, limitId: raw.limitId, label: text(raw.label) || raw.limitId,
        calibrated: raw.calibrated === true, estimatedFraction: nullable(raw.estimatedFraction),
        currentWeekFraction: nullable(raw.currentWeekFraction), handoverFraction: nullable(raw.handoverFraction),
        avgTurnFraction: nullable(raw.avgTurnFraction), usdPerPercent: nullable(raw.usdPerPercent),
      }];
    }) : undefined;
  const planModelSpends: SessionPlanModelSpendView[] | undefined = Array.isArray(value.planModelSpends)
    ? value.planModelSpends.flatMap((raw: unknown): SessionPlanModelSpendView[] => {
      if (!record(raw) || typeof raw.provider !== 'string' || typeof raw.model !== 'string') return [];
      const totalCostUsd = finite(raw.totalCostUsd) && raw.totalCostUsd >= 0 ? raw.totalCostUsd : 0;
      const currentWeekCostUsd = finite(raw.currentWeekCostUsd) && raw.currentWeekCostUsd >= 0 ? raw.currentWeekCostUsd : 0;
      const handoverCostUsd = finite(raw.handoverCostUsd) && raw.handoverCostUsd >= 0 ? raw.handoverCostUsd : 0;
      const currentWeekHandoverCostUsd = finite(raw.currentWeekHandoverCostUsd) && raw.currentWeekHandoverCostUsd >= 0
        ? raw.currentWeekHandoverCostUsd : Math.min(handoverCostUsd, currentWeekCostUsd);
      // Older servers send no quota-equivalent cost; their spend is treated as normal tier.
      const totalQuotaCostUsd = finite(raw.totalQuotaCostUsd) && raw.totalQuotaCostUsd >= 0 ? raw.totalQuotaCostUsd : totalCostUsd;
      const currentWeekQuotaCostUsd = finite(raw.currentWeekQuotaCostUsd) && raw.currentWeekQuotaCostUsd >= 0 ? raw.currentWeekQuotaCostUsd : currentWeekCostUsd;
      return [{ provider: raw.provider, model: raw.model, totalCostUsd, currentWeekCostUsd, handoverCostUsd, currentWeekHandoverCostUsd, totalQuotaCostUsd, currentWeekQuotaCostUsd }];
    }) : undefined;
  return { model: text(value.model), thinkingLevel: text(value.thinkingLevel), cwd: text(value.cwd), sessionFile: text(value.sessionFile),
    userMessages: count(value.userMessages), assistantMessages: count(value.assistantMessages), toolCalls: count(value.toolCalls), compactions: count(value.compactions), hardCacheMisses: count(value.hardCacheMisses),
    genOutput: count(value.genOutput), genMs: count(value.genMs), streamOutput: count(value.streamOutput), streamMs: count(value.streamMs),
    reasoningTokens: count(value.reasoningTokens), cost: nullable(value.cost),
    providers: strings(value.providers), apis: strings(value.apis), fastCalls: count(value.fastCalls),
    contextUsage: { tokens: nullable(context.tokens), contextWindow: nullable(context.contextWindow), percent: nullable(context.percent) },
    responseTiming: { measured: count(timing.measured), medianMs: count(timing.medianMs), slowestMs: count(timing.slowestMs) },
    ttftTiming: { measured: count(ttft.measured), medianMs: count(ttft.medianMs), slowestMs: count(ttft.slowestMs) },
    costs: Object.fromEntries(USAGE_MERGE_COST_KEYS.map(key => [key, nullable(costs[key])])), costUnavailable: Object.fromEntries(USAGE_MERGE_COST_KEYS.map(key => [key, count(unavailable[key])])) as Record<CostKey, number>, tokens: Object.fromEntries(USAGE_MERGE_TOKEN_KEYS.map(key => [key, count(tokens[key])])),
    runtime: typeof runtime.kind === 'string' ? { kind: runtime.kind, pid: nullable(runtime.pid), server: text(runtime.server), tmuxSession: text(runtime.tmuxSession), windowIndex: nullable(runtime.windowIndex), windowName: text(runtime.windowName) } : null,
    ...(planLimit?.length ? { planLimit } : {}),
    ...(planModelSpends?.length ? { planModelSpends } : {}) };
}
export function decodeSessionShare(value: unknown): SessionShare | null {
  if (!record(value) || value.error) return null;
  const path = text(value.path), url = text(value.url); return path || url ? { path, url } : null;
}
export function decodePublishedPages(value: unknown): PublishedPage[] {
  return Array.isArray(value) ? value.flatMap((page: unknown) => record(page) && typeof page.token === 'string' && typeof page.root === 'string' && (typeof page.path === 'string' || typeof page.url === 'string')
    ? [{ token: page.token, root: page.root, path: text(page.path), url: text(page.url), title: text(page.title), missing: page.missing === true, createdAt: count(page.createdAt) }] : []) : [];
}
export function decodeBrainArtifacts(value: unknown): BrainArtifact[] {
  const list = record(value) && Array.isArray(value.artifacts) ? value.artifacts : Array.isArray(value) ? value : [];
  return list.flatMap((item: unknown): BrainArtifact[] => {
    if (!record(item) || typeof item.path !== 'string' || !item.path) return [];
    const kind = item.kind === 'html' || item.kind === 'image' || item.kind === 'video' ? item.kind : 'markdown';
    return [{
      name: text(item.name) || item.path.split('/').pop() || 'artifact',
      path: item.path,
      kind,
      size: count(item.size),
      updatedAt: text(item.updatedAt),
      summary: text(item.summary),
      requestFeedback: item.requestFeedback === true,
      artifactType: text(item.artifactType),
    }];
  });
}
