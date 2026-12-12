// Generated from src/core/session-api.ts; edit that source and run npm run build:core.
export declare const LIVE_SESSION_NAME_PLACEHOLDER = "New Session";
export type CacheExpiryBasis = 'fixed' | 'minimum' | 'estimate' | 'learned';
export interface CacheExpiryProjection {
    readonly refreshedAt: number;
    readonly expiresAt: number;
    readonly retentionMs: number;
    readonly retention: string;
    readonly basis: CacheExpiryBasis;
}
export type FastModeValue = 'off' | 'fast' | 'ultrafast';
/** OMP fast mode (/fast priority or /ultrafast service tier) on the live model. */
export interface FastModeState {
    readonly available: boolean;
    readonly enabled: boolean;
    readonly active: boolean;
    readonly mode: FastModeValue;
    readonly ultrafastAvailable: boolean;
}
export declare function parseFastModeValue(value: unknown): FastModeValue | null;
/** Why and when pi-dish stopped an idle agent under memory pressure; a message resumes it. */
export interface HibernationState {
    readonly hibernatedAt: string;
    readonly reason: string;
    readonly freedBytes: number;
    readonly discarded: readonly string[];
}
/** Closed first-party metadata. Identity and opaque extras are separate owners. */
export interface SessionFields<Timestamp = string | number> {
    name?: string | null;
    model?: string | null;
    harnessId?: string;
    harnessLabel?: string;
    thinkingLevel?: string | null;
    fastMode?: FastModeState | null;
    isActive?: boolean;
    capabilities?: Partial<Record<string, boolean>>;
    closeMode?: string;
    conflicted?: boolean;
    liveInstanceCount?: number;
    contextPercent?: number;
    contextTokens?: number;
    contextWindow?: number;
    cacheExpiry?: CacheExpiryProjection | null;
    messageCount?: number;
    lastActivity?: Timestamp | null;
    turnInProgress?: boolean;
    askPending?: boolean;
    compacting?: boolean;
    cwd?: string | null;
    subagentLive?: boolean;
    parentId?: string | null;
    parentSource?: string | null;
    parentLaunchBasis?: string | null;
    familyParentId?: string | null;
    routine?: string;
    routineId?: string;
    routineInvocationId?: string;
    searchSnippet?: string;
    searchScore?: number;
    hibernation?: HibernationState | null;
    /** Transcript lives in the harness's private root, outside fleet backups. */
    private?: boolean;
    /** Opaque computer-use agent lease owner ID for exact per-session UI matching (never a private route). */
    cuOwnerId?: string;
    /** True when a CU-host session lost desktop access (e.g. unredeemed lease across pi-dish restart or expired lease) and must restart to regain it. */
    cuDesktopAccessLost?: boolean;
    /** True while startup reconciliation is still verifying this session's CU lease after a pi-dish restart. */
    cuDesktopChecking?: boolean;
}
/** Legacy wire helper compatibility; authoritative browser state uses SessionRow. */
export interface SessionMetadata extends Record<string, unknown>, Pick<SessionFields, 'name' | 'model' | 'harnessId' | 'thinkingLevel' | 'isActive' | 'capabilities'> {
    id: string;
}
/** A decoded row, before the answering endpoint stamps browser host identity. */
export interface SessionRow {
    readonly id: string;
    readonly fields: Readonly<SessionFields>;
    readonly extras: Readonly<Record<string, unknown>>;
}
export type SessionMutationPatch = Pick<SessionFields, 'name' | 'model' | 'thinkingLevel' | 'fastMode'>;
export type SessionActivityPatch = Pick<SessionFields, 'turnInProgress' | 'askPending' | 'compacting'>;
export type SessionTranscriptPatch = Pick<SessionFields, 'name' | 'model' | 'cwd' | 'messageCount' | 'contextTokens' | 'contextWindow' | 'contextPercent' | 'cacheExpiry' | 'lastActivity' | 'isActive'>;
export interface SessionList {
    active: SessionRow[];
    previous: SessionRow[];
    children?: SessionRow[];
    indexing?: boolean;
    discoveryTruncated?: boolean;
    discoverySkipped?: number;
}
export interface ModelPricing {
    input: number;
    output: number;
    cacheRead?: number;
    cacheWrite?: number;
}
export interface CatalogModel extends Record<string, unknown> {
    id: string;
    provider: string;
    name: string;
    selector?: string | null;
    contextWindow: number;
    reasoning?: boolean;
    thinking?: string[] | null;
    pricing: ModelPricing | null;
    free: boolean;
    enabled?: boolean;
}
export interface ModelChangeRequest {
    modelId: string;
}
export interface ThinkingChangeRequest {
    level: string;
}
export interface EnabledModelsRequest {
    enabledIds: string[] | null;
}
export interface MutationResult extends Record<string, unknown> {
    success: true;
}
export interface ThinkingResult extends MutationResult {
    level: string;
}
export interface FastModeResult extends MutationResult {
    fastMode: FastModeState | null;
}
export interface EnabledModelsResult extends MutationResult {
    enabledModels: string[] | null;
}
export declare function decodeFastModeState(value: unknown): FastModeState | undefined;
/**
 * Browser ingress with fatal control checks; malformed presentation fields are
 * omitted, never smuggled into extras. Accepts serialized wire timestamps.
 */
export declare function decodeSessionRow(value: unknown): SessionRow;
export declare function decodeSessionMutationPatch(value: unknown): SessionMutationPatch;
export declare function decodeSessionActivityPatch(value: unknown): SessionActivityPatch;
export declare function decodeSessionTranscriptPatch(value: unknown): SessionTranscriptPatch;
export declare function decodeSessionMetadata(value: unknown): SessionMetadata;
export declare function decodeSessionList(value: unknown): SessionList;
/** Client projection; full API rows retain provenance. */
type ClientPrivateField = 'sessionKey' | 'nativeSessionId' | 'profileId' | 'profileVersion' | 'sessionFile' | 'parentSession' | 'parentSessionSource' | 'pid';
export declare function sessionForClient<T extends SessionFields<Date | string | number> & {
    id: string;
}>(session: T): Omit<T, ClientPrivateField>;
/** Harness model discovery accepts native refs/records, then projects API rows. */
export declare function normalizeModels(value: unknown): CatalogModel[];
/** Decode API/catalog-cache rows, preserving extra metadata and optional legacy fields. */
export declare function decodeModelCatalog(value: unknown): CatalogModel[];
export declare function decodeMutationResult(value: unknown): MutationResult;
export declare function decodeThinkingResult(value: unknown): ThinkingResult;
export declare function decodeFastModeResult(value: unknown): FastModeResult;
export declare function decodeEnabledModelsResult(value: unknown): EnabledModelsResult;
/** A harness can acknowledge the mutation without reporting a usable level. */
export declare function thinkingResult(value: unknown, requested: string): ThinkingResult;
/** How an assistant message ended its session's turn, in Pi's stop reason vocabulary. */
export type TurnEnd = 'stop' | 'length' | 'error' | 'aborted';
/**
 * How `message`, the newest of a transcript, ended its turn, or null when the turn goes on. Only an assistant message
 * ends a turn; a tool result, a notice (custom, developer, system), a summary or a user prompt never does. `error` and
 * `aborted` end it whatever the message holds. Otherwise a message with a tool call goes on to run it (Pi runs every
 * call a message holds, even under `stop` or `length`), as does `toolUse` or any other unfinished stop reason. `length`
 * ends the turn; `stop` ends it with text, or, once the session is not `busy`, without: agy closes a turn that ended on
 * a tool call with a usage-only shell (shown as "(no text)"). A message with no stop reason ends it only with text, so
 * a thinking-only or usage-only shell does not. Pi, OMP and agy mirrors share this shape.
 */
export declare function turnEnd(message: unknown, busy: boolean): TurnEnd | null;
export {};
