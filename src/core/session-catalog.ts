import path = require('path');
import { applyLearnedCacheExpiry } from './cache-lifetime';
import type { ServedCacheExpiry } from './cache-lifetime';
import { loadCacheRetentionConfig } from './cache-retention';
import { hasPendingAskDialog } from './extension-ui-state';
import { canonicalCallerId, canonicalSessionId, encodeSessionKey, parseHostQualifiedCaller } from './session-key';
import { pathMayBePrivate, privacySnapshot } from './private-sessions';
import { record as isRecord } from './helper-values';
import { asRecord } from './wire-protocol';
import type { HarnessDescriptor, HarnessId, NativeSessionId, SessionCapabilities, SessionId, SessionIdentity } from './contracts';
import type { SessionInfo } from './session-metadata';
import type { DiscoveryCandidate, SessionSource } from './session-source';
import type { CacheRetentionConfig } from './cache-retention';
import { decodeFastModeState, LIVE_SESSION_NAME_PLACEHOLDER, type SessionFields } from './session-api';
import { AGY_BRAIN_PROFILE_ID, inspectAgyTranscriptActivity } from './agy-brain';
import { validLaunchSourceBasis, type LaunchSourceBasis } from './session-provenance';

/** Already computed by lifecycle policy; presentation advice is never an ownership proof. */
export interface CatalogAdvice {
  readonly capabilities: Readonly<SessionCapabilities>;
  readonly closeMode: HarnessDescriptor['closeMode'];
  readonly conflicted: boolean;
  readonly liveInstanceCount: number;
}
export interface CatalogLiveObservation extends Readonly<SessionIdentity> {
  /** `prime`: a root agent read from Prime's daemon roster (no bridge registry row). */
  readonly kind: 'registered' | 'rpc' | 'prime';
  /** Reported even before the JSONL exists. This is not a resolved read source. */
  readonly claimedFile: string | null;
  readonly source: SessionSource | null;
  readonly id: SessionId;
  readonly fields: Readonly<Pick<SessionFields<Date | string | number>,
    'name' | 'model' | 'thinkingLevel' | 'fastMode' | 'contextTokens' | 'contextPercent' | 'contextWindow'
    | 'messageCount' | 'lastActivity' | 'turnInProgress' | 'askPending' | 'compacting' | 'cwd'>>;
  readonly info: Readonly<SessionInfo> | null;
  readonly pid: number | null;
  readonly advice: CatalogAdvice;
}
export interface CatalogHistoryObservation {
  readonly source: DiscoveryCandidate;
  readonly info: Readonly<SessionInfo>;
  readonly liveChild: boolean;
  readonly bridge?: boolean;
  readonly advice: CatalogAdvice;
}
export interface CatalogRoutineAnnotation {
  readonly routine: string;
  readonly routineId: string;
  readonly routineInvocationId: string;
}
/** Inputs are captured for one composition, not callbacks into mutable lifecycle stores. */
export interface SessionCatalogInput {
  readonly active: readonly CatalogLiveObservation[];
  readonly history: readonly CatalogHistoryObservation[];
  /** Discovery candidates deferred by PI_DISH_INDEX_SYNC_BUDGET (never serialized by /api/sessions). */
  readonly deferred?: readonly DiscoveryCandidate[];
  readonly launchParents: ReadonlyMap<SessionId, SessionId>;
  readonly launchSourceBases?: ReadonlyMap<SessionId, LaunchSourceBasis>;
  readonly routines: ReadonlyMap<SessionId, CatalogRoutineAnnotation>;
  readonly indexing: boolean;
  readonly discoveryTruncated: boolean;
  readonly discoverySkipped: number;
  readonly activeOnly: boolean;
  /** Omit `private` rows; set for every browse surface not unlocked by the private-session PIN. */
  readonly hidePrivate?: boolean;
  /** The build's `privacySnapshot`, shared with its discovery. */
  readonly mayBePrivate?: (file: unknown) => boolean;
}
export interface SessionCatalogOptions {
  readonly harnesses: ReadonlyMap<SessionIdentity['harnessId'],
    Readonly<Pick<HarnessDescriptor, 'id' | 'label' | 'layout' | 'privateRootPath'>>>;
  /** Model-window lookup, invoked at composition time, never persisted. */
  readonly contextWindowForModel: (model: string | null | undefined) => number;
  /** Read-only probes keep path derivation in the catalog, without duplicating it in adapters. */
  readonly canonicalPath: (file: string | null) => string | null;
  readonly directoryExists: (directory: string) => boolean;
  /** One settings snapshot per catalog; individual projections may load on demand. */
  readonly cacheRetention?: CacheRetentionConfig;
  /** One privacy snapshot per catalog; individual projections classify on demand. */
  readonly mayBePrivate?: (file: unknown) => boolean;
}
/** Before JSON serialization; default API fields omitted by view=client remain explicit. */
export interface CatalogSession extends SessionFields<Date | string | number> {
  readonly id: SessionId;
  readonly sessionKey: SessionId;
  readonly nativeSessionId: SessionIdentity['nativeSessionId'];
  readonly harnessId: SessionIdentity['harnessId'];
  readonly sessionFile: string | null;
  readonly profileId?: string;
  readonly profileVersion?: number;
  readonly parentSession: string | null;
  readonly parentSessionSource: string | null;
  readonly pid?: number | null;
}
export interface SessionCatalog {
  /** Active first, then previous and any active-only children, each route appearing once. */
  readonly list: readonly CatalogSession[];
  readonly active: readonly CatalogSession[];
  readonly previous: readonly CatalogSession[];
  readonly children: readonly CatalogSession[];
  readonly byId: ReadonlyMap<SessionId, CatalogSession>;
  readonly byPath: ReadonlyMap<string, CatalogSession>;
  /** Discovery candidates deferred by PI_DISH_INDEX_SYNC_BUDGET (internal to server resolution). */
  readonly deferred: readonly DiscoveryCandidate[];
  readonly indexing: boolean;
  readonly discoveryTruncated: boolean;
  readonly discoverySkipped: number;
}

type LiveFields = CatalogLiveObservation['fields'];
interface ObservationContext {
  readonly nativeSessionId: NativeSessionId;
  readonly source: SessionSource | null;
  readonly info: Readonly<SessionInfo> | null;
  readonly advice: CatalogAdvice;
}
interface RegisteredContext extends ObservationContext { readonly harnessId: HarnessId; }
const string = (value: unknown): string | null => typeof value === 'string' ? value : null;
const number = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const timestamp = (value: unknown): Date | string | number | undefined =>
  typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))
    || (value instanceof Date && Number.isFinite(value.getTime())) ? value : undefined;

function modelRef(value: unknown): string | null {
  if (typeof value === 'string') return value || null;
  const model = asRecord(value);
  const provider = string(model.provider);
  const id = string(model.id) || string(model.modelId);
  return provider && id ? `${provider}/${id}` : null;
}

function observation(kind: CatalogLiveObservation['kind'], harnessId: HarnessId, claimedFile: string | null,
  fields: LiveFields, pid: number | null, context: ObservationContext): CatalogLiveObservation {
  const key = encodeSessionKey(harnessId, context.nativeSessionId);
  const id = canonicalSessionId(key);
  const source = context.source;
  if (source && (source.harnessId !== harnessId || source.nativeSessionId !== context.nativeSessionId
      || source.sessionKey !== key || source.routeId !== id || source.file !== claimedFile)) {
    throw new TypeError('Live session source does not match its captured identity and file claim');
  }
  return { kind, harnessId, nativeSessionId: context.nativeSessionId, claimedFile, source, id,
    fields, pid, info: context.info, advice: context.advice };
}

/** Validate only the registry fields consumed by the catalog. Group selection,
 * conflicts and lifecycle advice remain with the registry/policy adapter. */
function registeredSessionObservation(value: unknown, context: RegisteredContext): CatalogLiveObservation {
  if (!isRecord(value)) throw new TypeError('Invalid registered session observation');
  const usage = asRecord(value.contextUsage);
  return observation('registered', context.harnessId, string(value.sessionFile), {
    name: string(value.name), model: string(value.model), thinkingLevel: string(value.thinkingLevel),
    fastMode: decodeFastModeState(value.fastMode) ?? null,
    contextTokens: number(usage.tokens), contextPercent: number(usage.percent),
    contextWindow: number(usage.contextWindow), lastActivity: timestamp(value.updatedAt),
    turnInProgress: value.turnInProgress === true, askPending: value.askPending === true, compacting: value.compacting === true,
    cwd: string(value.cwd),
  }, number(value.pid) ?? null, context);
}

/** RPC state and model objects enter as unknown, not as a handwritten signature
 * asserting that another module already validated their presentation fields. */
function rpcSessionObservation(value: unknown, context: ObservationContext): CatalogLiveObservation {
  if (!isRecord(value)) throw new TypeError('Invalid RPC session observation');
  const state = asRecord(value.state);
  const usage = asRecord(asRecord(value.lastStats).contextUsage);
  return observation('rpc', 'pi', string(value.sessionFile) || string(state.sessionFile), {
    name: string(state.sessionName) || string(state.name),
    model: modelRef(state.model) || modelRef(value.model), thinkingLevel: string(state.thinkingLevel),
    contextTokens: number(usage.tokens), contextPercent: number(usage.percent),
    contextWindow: number(usage.contextWindow) || number(asRecord(state.model).contextWindow),
    messageCount: number(state.messageCount), lastActivity: timestamp(value.lastActivityAt),
    turnInProgress: value.turnInProgress === true, askPending: hasPendingAskDialog(value.extUIState), compacting: value.compacting === true,
    cwd: string(value.cwd),
  }, number(asRecord(value.proc).pid) ?? null, context);
}

/** A live Prime daemon root: the roster supplies identity, model, activity and
 * busy state, while the transcript (when it exists) supplies history counters.
 * Only root agents reach here; RLM children stay silent helper semantics. */
function primeSessionObservation(value: unknown, context: ObservationContext): CatalogLiveObservation {
  if (!isRecord(value)) throw new TypeError('Invalid Prime daemon session observation');
  const state = asRecord(value.state);
  const usage = asRecord(asRecord(value.lastStats).contextUsage);
  return observation('prime', 'prime', string(value.sessionFile), {
    name: string(state.sessionName) || string(state.name),
    model: modelRef(state.model), thinkingLevel: string(state.thinkingLevel),
    contextTokens: number(usage.tokens), contextPercent: number(usage.percent), contextWindow: number(usage.contextWindow),
    lastActivity: timestamp(value.lastActivityAt),
    turnInProgress: value.turnInProgress === true, askPending: false, compacting: value.compacting === true,
    cwd: string(value.cwd),
  }, number(asRecord(value.summary).workerPid) ?? null, context);
}

/** Validate advisory store snapshots without migrating or granting authority to
 * those stores. Invalid records are ignored individually. */
function decodeLaunchParents(value: unknown): ReadonlyMap<SessionId, SessionId> {
  const parents = new Map<SessionId, SessionId>();
  if (!isRecord(value)) return parents;
  for (const [child, raw] of Object.entries(value)) {
    if (!isRecord(raw)) continue;
    try { parents.set(canonicalSessionId(child), canonicalCallerId(raw.sourceSessionId)); } catch { /* Invalid hint. */ }
  }
  return parents;
}
function decodeLaunchSourceBases(value: unknown): ReadonlyMap<SessionId, LaunchSourceBasis> {
  const bases = new Map<SessionId, LaunchSourceBasis>();
  if (!isRecord(value)) return bases;
  for (const [child, raw] of Object.entries(value)) {
    if (!isRecord(raw) || !validLaunchSourceBasis(raw.sourceBasis)) continue;
    try { bases.set(canonicalSessionId(child), raw.sourceBasis); } catch { /* Invalid hint. */ }
  }
  return bases;
}
function decodeRoutineAnnotations(value: unknown): ReadonlyMap<SessionId, CatalogRoutineAnnotation> {
  const routines = new Map<SessionId, CatalogRoutineAnnotation>();
  if (!(value instanceof Map)) return routines;
  for (const [sessionId, raw] of value as Map<unknown, unknown>) {
    if (!isRecord(raw) || typeof raw.routineName !== 'string'
        || typeof raw.routineId !== 'string' || typeof raw.id !== 'string') continue;
    try {
      routines.set(canonicalSessionId(sessionId), {
        routine: raw.routineName, routineId: raw.routineId, routineInvocationId: raw.id,
      });
    } catch { /* Invalid hint. */ }
  }
  return routines;
}

/**
 * Context derivation stays read-time: model catalogs warm after indexing, and
 * a stored 'unknown' cache-expiry anchor must never reach a client.
 */
function withSessionContext<T extends Readonly<SessionInfo>>(info: T,
  contextWindowForModel: SessionCatalogOptions['contextWindowForModel'],
  cacheRetention?: SessionCatalogOptions['cacheRetention']): T & { contextWindow: number; contextPercent: number; cacheExpiry: ServedCacheExpiry | null } {
  const contextWindow = contextWindowForModel(info.model);
  const contextPercent = info.contextTokens > 0 ? Math.min(100, Math.floor(info.contextTokens / contextWindow * 100)) : 0;
  return { ...info, contextWindow, contextPercent, cacheExpiry: applyLearnedCacheExpiry(info.cacheExpiry, cacheRetention) };
}

function subsessionLabel(source: SessionSource | null): string | null {
  if (!source?.parentSession) return null;
  if (source.profileId === AGY_BRAIN_PROFILE_ID) return null;
  const handle = path.basename(source.file, '.jsonl');
  return handle === 'session' || handle === 'transcript' ? null : handle;
}
function identityFields(harnessId: HarnessId, nativeSessionId: NativeSessionId, options: SessionCatalogOptions) {
  const harness = options.harnesses.get(harnessId);
  if (!harness) throw new TypeError('Unknown catalog harness');
  const sessionKey = encodeSessionKey(harnessId, nativeSessionId);
  return { id: canonicalSessionId(sessionKey), sessionKey, harnessId, nativeSessionId, harnessLabel: harness.label };
}

function buildActiveSession(live: CatalogLiveObservation, options: SessionCatalogOptions): CatalogSession {
  const fields = live.fields;
  // Roster rows (bridge registry, Prime daemon) carry current name/model/busy
  // state; RPC children report their own state object instead.
  const registered = live.kind === 'registered' || live.kind === 'prime';
  const info = live.info ? withSessionContext(live.info, options.contextWindowForModel, options.cacheRetention) : null;
  const model = registered ? fields.model || info?.model : fields.model;
  const percent = registered ? fields.contextPercent ?? info?.contextPercent : fields.contextPercent;
  const parentSession = live.info?.parentSession || (registered ? live.source?.parentSession : null) || null;
  // A bridge may claim a transcript in another harness's private root, or one that cannot be placed.
  const isPrivate = mayBePrivate(options, live.claimedFile || live.source?.file);
  return {
    ...identityFields(live.harnessId, live.nativeSessionId, options),
    capabilities: { ...live.advice.capabilities }, closeMode: live.advice.closeMode,
    conflicted: live.advice.conflicted, liveInstanceCount: live.advice.liveInstanceCount || 1,
    name: (registered ? fields.name || info?.name : fields.name) || LIVE_SESSION_NAME_PLACEHOLDER,
    model: model || 'unknown', contextPercent: percent == null ? 0 : Math.round(percent * 10) / 10,
    contextTokens: (registered ? fields.contextTokens ?? info?.contextTokens : fields.contextTokens) ?? 0,
    contextWindow: (registered ? fields.contextWindow || options.contextWindowForModel(model) : fields.contextWindow) || 0,
    cacheExpiry: info?.cacheExpiry ?? null,
    thinkingLevel: fields.thinkingLevel || null,
    fastMode: registered ? fields.fastMode ?? null : null,
    messageCount: (registered ? info?.messageCount : fields.messageCount) || 0,
    lastActivity: registered ? info?.lastActivity || fields.lastActivity || new Date(0) : fields.lastActivity,
    isActive: true, turnInProgress: fields.turnInProgress === true, askPending: fields.askPending === true, compacting: fields.compacting === true,
    cwd: (registered ? fields.cwd || info?.cwd : fields.cwd) || null,
    sessionFile: live.claimedFile || null,
    parentSession,
    parentSessionSource: registered && !live.info?.parentSession && live.source?.parentSession ? 'omp-subsession-layout' : null,
    pid: live.pid || null,
    ...(isPrivate ? { private: true } : {}),
  };
}

/** Fallback cwd from pi's session dir naming (--home-user-proj-- → /home/user/proj). */
function decodeDirToCwd(dirName: string): string {
  const decoded = dirName.replace(/^--/, '').replace(/--$/, '');
  return '/' + decoded.replace(/-/g, '/');
}

function projectHistory(source: SessionSource, raw: Readonly<SessionInfo>, advice: CatalogAdvice,
  options: SessionCatalogOptions, liveChild: boolean, dirName?: string): CatalogSession {
  const info = withSessionContext(raw, options.contextWindowForModel, options.cacheRetention);
  let cwd = info.cwd;
  if (!cwd && dirName !== undefined && source.harnessId === 'pi' && options.harnesses.get('pi')?.layout === 'nested') {
    const decoded = decodeDirToCwd(dirName);
    cwd = options.directoryExists(decoded) ? decoded : null;
  }
  const isAgyBrain = source.profileId === AGY_BRAIN_PROFILE_ID;
  const agyWorking = liveChild && isAgyBrain ? inspectAgyTranscriptActivity(source.nativeSessionId).working : false;
  const parentSession = isAgyBrain
    ? (source.parentSession || info.parentSession || null)
    : (info.parentSession || source.parentSession || null);
  return {
    ...identityFields(source.harnessId, source.nativeSessionId, options),
    capabilities: { ...advice.capabilities, ...(liveChild ? { resume: false } : {}) }, closeMode: advice.closeMode,
    profileId: source.profileId, profileVersion: source.profileVersion,
    name: subsessionLabel(source) || info.name || source.nativeSessionId.slice(0, 8),
    model: info.model || 'unknown', contextPercent: info.contextPercent || 0, contextTokens: info.contextTokens || 0,
    cacheExpiry: info.cacheExpiry, messageCount: info.messageCount || 0, lastActivity: info.lastActivity, isActive: false,
    ...(liveChild ? { subagentLive: true } : {}),
    ...(agyWorking ? { turnInProgress: true } : {}),
    cwd, sessionFile: source.file, parentSession,
    parentSessionSource: isAgyBrain && parentSession
      ? 'agy-brain-subagent'
      : (!info.parentSession && source.parentSession ? 'omp-subsession-layout' : null),
    ...(mayBePrivate(options, source.file) ? { private: true } : {}),
  };
}
function buildSourceSession(source: SessionSource, info: Readonly<SessionInfo>, advice: CatalogAdvice,
  options: SessionCatalogOptions): CatalogSession {
  return projectHistory(source, info, advice, options, false);
}
function buildHistoricalSession(history: CatalogHistoryObservation, options: SessionCatalogOptions,
  projection: { cwdFallback?: boolean } = {}): CatalogSession {
  return projectHistory(history.source, history.info, history.advice, options, history.liveChild,
    projection.cwdFallback === false ? undefined : history.source.dirName);
}

function activityTime(session: CatalogSession): number {
  const value = session.lastActivity;
  return value instanceof Date ? value.getTime() : value === undefined ? NaN : new Date(value ?? 0).getTime();
}

const mayBePrivate = (options: SessionCatalogOptions, file: unknown) =>
  options.mayBePrivate ? options.mayBePrivate(file) : pathMayBePrivate(file, options.harnesses.values());

function composeSessionCatalog(input: SessionCatalogInput, options: SessionCatalogOptions): SessionCatalog {
  options = { ...options, cacheRetention: options.cacheRetention ?? loadCacheRetentionConfig(),
    mayBePrivate: input.mayBePrivate ?? privacySnapshot(options.harnesses.values()) };
  const active: CatalogSession[] = [], previous: CatalogSession[] = [], children: CatalogSession[] = [];
  const seen = new Set<SessionId>();
  // A registered row owns the logical session even when the RPC snapshot was
  // collected first. Conflicted rows remain visible; advice already disables control.
  for (const kind of ['registered', 'prime', 'rpc'] as const) {
    for (const live of input.active) {
      if (live.kind !== kind || seen.has(live.id)) continue;
      const row = buildActiveSession(live, options);
      if (input.hidePrivate && row.private) continue;
      seen.add(row.id); active.push(row);
    }
  }
  for (const history of input.history) {
    if (seen.has(history.source.routeId) || (input.activeOnly && !history.liveChild && !history.bridge)) continue;
    const row = buildHistoricalSession(history, options, { cwdFallback: !input.activeOnly });
    if (input.hidePrivate && row.private) continue;
    seen.add(row.id);
    (input.activeOnly && history.liveChild ? children : previous).push(row);
  }
  active.sort((a, b) => activityTime(b) - activityTime(a));
  previous.sort((a, b) => activityTime(b) - activityTime(a));
  const list = [...active, ...previous, ...children];
  const byId = new Map(list.map(session => [session.id, session]));
  const byPath = new Map<string, CatalogSession>();
  for (const session of list) {
    const canonical = options.canonicalPath(session.sessionFile);
    if (canonical) byPath.set(canonical, session);
  }
  for (const session of list) {
    let nativeParent: SessionId | null = null;
    if (session.parentSession && session.sessionFile) {
      const parentFile = path.isAbsolute(session.parentSession) ? session.parentSession
        : path.resolve(path.dirname(session.sessionFile), session.parentSession);
      const canonical = options.canonicalPath(parentFile);
      nativeParent = canonical ? byPath.get(canonical)?.id || null : null;
    }
    const launchParent = input.launchParents.get(session.id) || null;
    const parentId = nativeParent || launchParent;
    const resolvedParentId = parentId && parentId !== session.id ? parentId : null;
    session.parentId = resolvedParentId;
    session.parentSource = nativeParent ? session.parentSessionSource || 'pi-session-header'
      : launchParent ? 'pi-dish-launch' : null;
    if (session.parentSource === 'pi-dish-launch') {
      const basis = input.launchSourceBases?.get(session.id);
      if (basis) session.parentLaunchBasis = basis;
    }
    const parent = resolvedParentId ? byId.get(resolvedParentId) : undefined;
    const allowUnresolvedFamily = input.activeOnly || !!(resolvedParentId && parseHostQualifiedCaller(resolvedParentId));
    session.familyParentId = parent ? parent.id : (allowUnresolvedFamily ? resolvedParentId : null);
    const routine = input.routines.get(session.id);
    if (routine) {
      session.routine = routine.routine;
      session.routineId = routine.routineId;
      session.routineInvocationId = routine.routineInvocationId;
    }
  }
  const deferred = (input.deferred || []).filter(candidate => !seen.has(candidate.routeId)
    && (!input.hidePrivate || !(candidate.private || mayBePrivate(options, candidate.file))));
  return { list, active, previous, children, byId, byPath, deferred,
    indexing: input.indexing, discoveryTruncated: input.discoveryTruncated, discoverySkipped: input.discoverySkipped };
}

export = {
  registeredSessionObservation, rpcSessionObservation, primeSessionObservation, decodeLaunchParents, decodeLaunchSourceBases,
  decodeRoutineAnnotations, withSessionContext, subsessionLabel, buildActiveSession, buildSourceSession, buildHistoricalSession,
  composeSessionCatalog, decodeDirToCwd,
};
