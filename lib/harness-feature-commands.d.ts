// Generated from src/core/harness-feature-commands.ts; edit that source and run npm run build:core.
import type { HarnessDescriptor } from './contracts';
import { type CatalogModel } from './session-api';
export declare const MODELS_CACHE_TTL = 60000;
export declare function harnessCommandAvailable(descriptor: HarnessDescriptor): boolean;
/** Run the configured harness, preserving its cwd, environment and extensions. */
export declare function runHarnessJsonCommand(descriptor: HarnessDescriptor, commandArgs: string[], { cwd, acceptCompleteJson, timeoutMs, killGraceMs }?: {
    cwd?: unknown;
    acceptCompleteJson?: boolean;
    timeoutMs?: number;
    killGraceMs?: number;
}): Promise<unknown>;
/** Plain-text variant for CLI listings that have no JSON form; colour stays off. */
export declare function runHarnessTextCommand(descriptor: HarnessDescriptor, commandArgs: string[], { cwd }?: {
    cwd?: unknown;
}): Promise<string>;
/** Shared raw catalog: pricing and interactive discovery must not start two CLIs. */
export declare function runHarnessModelCatalog(descriptor: HarnessDescriptor, { cwd, force }?: {
    cwd?: unknown;
    force?: boolean;
}): Promise<unknown>;
/**
 * `agy models` prints tab-separated `<id>\t<label>` rows after a banner line.
 * ACP sessions pick a base model plus a `thought_level`, so `<base>-<level>`
 * rows collapse into one entry carrying that ladder. Only Gemini is offered:
 * agy's Claude/GPT rows are account models the ACP transport never serves.
 */
export declare function parseAgyModelList(text: string): CatalogModel[];
export declare function runHarnessModelCommand(descriptor: HarnessDescriptor, options?: {
    cwd?: unknown;
}): Promise<CatalogModel[]>;
/** Older live registries can omit thinking ladders; missing catalog stays partial. */
export declare function withCatalogThinkingLevels(models: CatalogModel[], descriptor: HarnessDescriptor | null, options?: {
    cwd?: unknown;
}): Promise<CatalogModel[]>;
