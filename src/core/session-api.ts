import { finite, record } from './helper-values';

export const LIVE_SESSION_NAME_PLACEHOLDER = 'New Session';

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

export function parseFastModeValue(value: unknown): FastModeValue | null {
  if (typeof value === 'boolean') return value ? 'fast' : 'off';
  if (value === 'off' || value === 'fast' || value === 'ultrafast') return value;
  return null;
}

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
export interface SessionMetadata extends Record<string, unknown>,
  Pick<SessionFields, 'name' | 'model' | 'harnessId' | 'thinkingLevel' | 'isActive' | 'capabilities'> {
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
export type SessionTranscriptPatch = Pick<SessionFields,
  'name' | 'model' | 'cwd' | 'messageCount' | 'contextTokens' | 'contextWindow' | 'contextPercent' | 'cacheExpiry' | 'lastActivity' | 'isActive'>;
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
export interface ModelChangeRequest { modelId: string }
export interface ThinkingChangeRequest { level: string }
export interface EnabledModelsRequest { enabledIds: string[] | null }
export interface MutationResult extends Record<string, unknown> { success: true }
export interface ThinkingResult extends MutationResult { level: string }
export interface FastModeResult extends MutationResult { fastMode: FastModeState | null }
export interface EnabledModelsResult extends MutationResult { enabledModels: string[] | null }

/** Own, enumerable data property: `__proto__` from the wire must stay ordinary data. */
function define(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true });
}
function text(value: unknown): value is string { return typeof value === 'string' && value.length > 0; }
function invalid(kind: string): never { throw new Error(`Invalid ${kind} response`); }

type FieldDecoders = { [K in keyof Required<SessionFields>]: (value: unknown) => SessionFields[K] };
const optionalString = (value: unknown) => typeof value === 'string' ? value : undefined;
const nullableString = (value: unknown) => value === null ? null : optionalString(value);
const optionalNumber = (value: unknown) => finite(value) ? value : undefined;
const optionalBoolean = (value: unknown) => typeof value === 'boolean' ? value : undefined;
export function decodeFastModeState(value: unknown): FastModeState | undefined {
  if (!record(value) || typeof value.available !== 'boolean' ||
      typeof value.enabled !== 'boolean' || typeof value.active !== 'boolean') return undefined;
  const mode: FastModeValue = value.mode === 'off' || value.mode === 'fast' || value.mode === 'ultrafast'
    ? value.mode
    : (value.enabled ? 'fast' : 'off');
  const ultrafastAvailable = typeof value.ultrafastAvailable === 'boolean'
    ? value.ultrafastAvailable
    : mode === 'ultrafast';
  return {
    available: value.available,
    enabled: value.enabled,
    active: value.active,
    mode,
    ultrafastAvailable,
  };
}
const optionalCacheExpiry = (value: unknown): CacheExpiryProjection | null | undefined => {
  if (value === null) return null;
  if (!record(value) || !finite(value.refreshedAt) || !finite(value.expiresAt) || !finite(value.retentionMs) ||
      typeof value.retention !== 'string' || !['fixed', 'minimum', 'estimate', 'learned'].includes(String(value.basis))) return undefined;
  return { refreshedAt: value.refreshedAt, expiresAt: value.expiresAt, retentionMs: value.retentionMs,
    retention: value.retention, basis: value.basis as CacheExpiryBasis };
};
const optionalHibernation = (value: unknown): HibernationState | null | undefined => {
  if (value === null) return null;
  if (!record(value) || typeof value.hibernatedAt !== 'string' || typeof value.reason !== 'string' || !finite(value.freedBytes)
      || !Array.isArray(value.discarded) || !value.discarded.every(item => typeof item === 'string')) return undefined;
  return { hibernatedAt: value.hibernatedAt, reason: value.reason, freedBytes: value.freedBytes, discarded: [...value.discarded] };
};
const fieldDecoders: FieldDecoders = {
  name: nullableString, model: nullableString, thinkingLevel: nullableString, fastMode: decodeFastModeState,
  harnessId: optionalString, harnessLabel: optionalString, capabilities: decodeCapabilities,
  isActive: optionalBoolean, closeMode: optionalString, conflicted: optionalBoolean,
  liveInstanceCount: optionalNumber, contextPercent: optionalNumber, contextTokens: optionalNumber,
  contextWindow: optionalNumber, cacheExpiry: optionalCacheExpiry,
  messageCount: optionalNumber,
  lastActivity: value => value === null || typeof value === 'string' || finite(value) ? value : undefined,
  turnInProgress: optionalBoolean, askPending: optionalBoolean, compacting: optionalBoolean, cwd: nullableString,
  subagentLive: optionalBoolean, parentId: nullableString, parentSource: nullableString,
  parentLaunchBasis: nullableString,
  familyParentId: nullableString, routine: optionalString, routineId: optionalString,
  routineInvocationId: optionalString, searchSnippet: optionalString, searchScore: optionalNumber,
  hibernation: optionalHibernation, private: optionalBoolean,
  cuOwnerId: optionalString, cuDesktopAccessLost: optionalBoolean, cuDesktopChecking: optionalBoolean,
};
function decodeCapabilities(value: unknown): SessionFields['capabilities'] {
  if (value === undefined) return undefined;
  if (!record(value)) return invalid('session capabilities');
  const capabilities: Record<string, boolean> = {};
  for (const [key, enabled] of Object.entries(value)) {
    if (typeof enabled !== 'boolean') return invalid('session capabilities');
    define(capabilities, key, enabled);
  }
  return capabilities;
}
function decodeFields(value: Record<string, unknown>): SessionFields {
  const fields: SessionFields = {};
  for (const key of Object.keys(fieldDecoders) as (keyof SessionFields)[]) {
    if (!Object.hasOwn(value, key)) continue;
    const decoded = fieldDecoders[key](value[key]);
    if (decoded !== undefined) define(fields as Record<string, unknown>, key, decoded);
  }
  return fields;
}
/**
 * Browser ingress with fatal control checks; malformed presentation fields are
 * omitted, never smuggled into extras. Accepts serialized wire timestamps.
 */
export function decodeSessionRow(value: unknown): SessionRow {
  if (!record(value) || !Object.hasOwn(value, 'id')) return invalid('session');
  validateSessionControls(value);
  const wire = value;
  const extras: Record<string, unknown> = {};
  for (const [key, extra] of Object.entries(wire)) {
    if (key === 'id' || key === 'host' || key === 'hostLabel' || Object.hasOwn(fieldDecoders, key)) continue;
    define(extras, key, extra);
  }
  return { id: wire.id, fields: decodeFields(wire), extras };
}
function decodePatch<K extends keyof SessionFields>(value: unknown, keys: readonly K[]): Pick<SessionFields, K> {
  if (!record(value)) return invalid('session patch');
  // Every selected property is optional; values enter only through its decoder.
  const patch = {} as Pick<SessionFields, K>;
  for (const key of keys) {
    if (!Object.hasOwn(value, key) || value[key] === undefined) continue;
    const decoded = fieldDecoders[key](value[key]);
    if (decoded === undefined) return invalid('session patch');
    define(patch as Record<string, unknown>, key, decoded);
  }
  return patch;
}
export function decodeSessionMutationPatch(value: unknown): SessionMutationPatch {
  return decodePatch(value, ['name', 'model', 'thinkingLevel', 'fastMode']);
}
export function decodeSessionActivityPatch(value: unknown): SessionActivityPatch {
  return decodePatch(value, ['turnInProgress', 'askPending', 'compacting']);
}
export function decodeSessionTranscriptPatch(value: unknown): SessionTranscriptPatch {
  return decodePatch(value, ['name', 'model', 'cwd', 'messageCount', 'contextTokens', 'contextWindow', 'contextPercent', 'cacheExpiry', 'lastActivity', 'isActive']);
}

function validateSessionControls(value: unknown): asserts value is Record<string, unknown> & { id: string } {
  if (!record(value) || !text(value.id)) return invalid('session');
  for (const key of ['name', 'model', 'thinkingLevel']) {
    if (value[key] !== undefined && value[key] !== null && typeof value[key] !== 'string') return invalid('session');
  }
  if (value.harnessId !== undefined && !text(value.harnessId)) return invalid('session');
  if (value.isActive !== undefined && typeof value.isActive !== 'boolean') return invalid('session');
}

export function decodeSessionMetadata(value: unknown): SessionMetadata {
  validateSessionControls(value);
  const capabilities = decodeCapabilities(value.capabilities);
  // The checks establish every named property; extras are deliberately unknown.
  return { ...value, ...(capabilities ? { capabilities } : {}) } as SessionMetadata;
}

export function decodeSessionList(value: unknown): SessionList {
  if (!record(value) || !Array.isArray(value.active) || !Array.isArray(value.previous)
      || (value.children !== undefined && !Array.isArray(value.children))) return invalid('session list');
  return { active: value.active.map(decodeSessionRow), previous: value.previous.map(decodeSessionRow),
    ...(Array.isArray(value.children) ? { children: value.children.map(decodeSessionRow) } : {}),
    ...(typeof value.indexing === 'boolean' ? { indexing: value.indexing } : {}),
    ...(typeof value.discoveryTruncated === 'boolean' ? { discoveryTruncated: value.discoveryTruncated } : {}),
    ...(finite(value.discoverySkipped) ? { discoverySkipped: value.discoverySkipped } : {}) };
}

/** Client projection; full API rows retain provenance. */
type ClientPrivateField = 'sessionKey' | 'nativeSessionId' | 'profileId' | 'profileVersion'
  | 'sessionFile' | 'parentSession' | 'parentSessionSource' | 'pid';
export function sessionForClient<T extends SessionFields<Date | string | number> & { id: string }>(session: T): Omit<T, ClientPrivateField> {
  // Wire projection only: Date values stay until JSON serialization.
  const { sessionKey, nativeSessionId, profileId, profileVersion, sessionFile,
    parentSession, parentSessionSource, pid, ...client } = session as T & Partial<Record<ClientPrivateField, unknown>>;
  return client;
}

function pricing(value: unknown): ModelPricing | null {
  if (!record(value) || !finite(value.input) || !finite(value.output)) return null;
  return { input: value.input, output: value.output,
    ...(finite(value.cacheRead) ? { cacheRead: value.cacheRead } : {}),
    ...(finite(value.cacheWrite) ? { cacheWrite: value.cacheWrite } : {}) };
}
// 'persistent' is OMP's model-gated 24-hour task mode (Codex gpt-6.3-astra).
const THINKING_LEVELS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'persistent']);

/** Harness model discovery accepts native refs/records, then projects API rows. */
export function normalizeModels(value: unknown): CatalogModel[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown): CatalogModel[] => {
    if (typeof item === 'string') {
      const slash = item.indexOf('/');
      if (slash <= 0 || slash === item.length - 1) return [];
      const provider = item.slice(0, slash), id = item.slice(slash + 1);
      return [{ id, provider, name: id, selector: item, contextWindow: 0,
        thinking: null, pricing: null, free: false }];
    }
    if (!record(item)) return [];
    const id = item.id || item.modelId;
    if (!text(id) || !text(item.provider)) return [];
    const cost = pricing(item.pricing || item.cost);
    // OMP's live registry carries the same ladder as `models --json`, nested
    // under thinking.efforts (effort, budget and adaptive modes alike).
    const thinking = record(item.thinking) ? item.thinking.efforts : item.thinking;
    return [{ id, provider: item.provider, name: text(item.name) ? item.name : id,
      selector: text(item.selector) ? item.selector : `${item.provider}/${id}`,
      contextWindow: finite(item.contextWindow) ? item.contextWindow : 0,
      reasoning: typeof item.reasoning === 'boolean' ? item.reasoning : undefined,
      thinking: Array.isArray(thinking) ? thinking.filter((level): level is string =>
        typeof level === 'string' && THINKING_LEVELS.has(level)) : null,
      pricing: cost, free: !!cost && cost.input === 0 && cost.output === 0 }];
  });
}

/** Decode API/catalog-cache rows, preserving extra metadata and optional legacy fields. */
export function decodeModelCatalog(value: unknown): CatalogModel[] {
  if (!Array.isArray(value)) return invalid('model catalog');
  return value.map((item: unknown) => {
    if (!record(item) || !text(item.id) || !text(item.provider)) return invalid('model catalog');
    if (item.enabled !== undefined && typeof item.enabled !== 'boolean') return invalid('model catalog');
    if (item.selector !== undefined && item.selector !== null && typeof item.selector !== 'string') return invalid('model catalog');
    const model = normalizeModels([item])[0]!;
    return { ...item, ...model, ...(item.enabled === undefined ? {} : { enabled: item.enabled }) };
  });
}

export function decodeMutationResult(value: unknown): MutationResult {
  if (!record(value) || value.success !== true) return invalid('mutation');
  return { ...value, success: true };
}
export function decodeThinkingResult(value: unknown): ThinkingResult {
  const result = decodeMutationResult(value);
  if (!text(result.level)) return invalid('thinking');
  return { ...result, level: result.level };
}
export function decodeFastModeResult(value: unknown): FastModeResult {
  const result = decodeMutationResult(value);
  return { ...result, fastMode: decodeFastModeState(result.fastMode) ?? null };
}
export function decodeEnabledModelsResult(value: unknown): EnabledModelsResult {
  const result = decodeMutationResult(value);
  if (result.enabledModels !== null && (!Array.isArray(result.enabledModels) || !result.enabledModels.every(text))) return invalid('enabled models');
  return { ...result, enabledModels: result.enabledModels === null ? null : [...result.enabledModels] as string[] };
}

/** A harness can acknowledge the mutation without reporting a usable level. */
export function thinkingResult(value: unknown, requested: string): ThinkingResult {
  return { success: true, level: record(value) && text(value.level) ? value.level : requested };
}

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
export function turnEnd(message: unknown, busy: boolean): TurnEnd | null {
  if (!record(message) || message.role !== 'assistant') return null;
  const reason = message.stopReason;
  if (reason === 'error' || reason === 'aborted') return reason;
  const blocks: unknown[] = Array.isArray(message.content) ? message.content : [];
  if (blocks.some(block => record(block) && (block.type === 'toolCall' || block.type === 'tool_use'))) return null;
  if (reason === 'length') return reason;
  const said = typeof message.content === 'string'
    ? message.content.trim() !== ''
    : blocks.some(block => record(block) && block.type === 'text' && text(block.text) && block.text.trim() !== '');
  if (reason === 'stop') return said || !busy ? 'stop' : null;
  return (reason === undefined || reason === null || reason === '') && said ? 'stop' : null;
}
