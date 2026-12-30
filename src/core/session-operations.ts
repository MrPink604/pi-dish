import fs = require('fs');
import path = require('path');
import crypto = require('crypto');
import { setTimeout as delay } from 'timers/promises';
import type { BridgeRegistryEntry, ProcessIdentity } from './contracts';
import { BridgeSession, invalidateRegistryCache, listRegisteredSessions, pruneRegisteredSession } from './bridge-session';
import { getHarness, registry as harnessRegistry } from './harnesses';
import { resumeTarget } from './private-sessions';
import { formatModelRef } from './helper-models';
import { record } from './helper-values';
import { carryLogSummary, errorMessage, errorStatus } from './http-boundary';
import { getPrimeDaemon } from './prime-daemon';
import { processIdentityAlive } from './process-identity';
import { canonicalSessionId } from './session-key';
import { decodeFastModeState, type FastModeState, type FastModeValue } from './session-api';
import { sourceForIdentity } from './session-source';
import type { SessionSource } from './session-source';
import { LifecycleInterruption, OwnershipRefusal, liveSessionSupports, recoveryRouteId, registryIdentity, routeIdentity, routeSessionId, sameProcessIdentity, sameTranscriptFile, validateRecoveryRecord } from './session-ownership';
import type { BeforeLifecycleAction, LiveSession, SessionOwnership } from './session-ownership';
import { cleanupProcesses } from './session-launch';
import type { CleanupEvidence, HarnessLaunchTarget, LaunchOutcome, ResumeUncertainty, SessionLaunch } from './session-launch';
import {
  CuBrokerUnavailableError,
  CuLeaseCheckingError,
  CuSeatBusyError,
  CuTransferUnavailableError,
  cuBrokerUnavailableResponseFields,
  type CuBrokerCapabilities,
} from './cu-agent-leases';
import * as recoveryStore from './session-recovery';
import type { RecoveryControl, RecoveryRecord } from './session-recovery';
import {
  prepareSessionWorktreeForLaunch,
  rollbackSessionWorktree,
  type PreparedWorktree,
  type PreparedWorktreeForLaunch,
  type WorktreeRequest,
} from './session-worktree';
import * as tmux from './tmux';

export interface ActiveSessionObservation {
  id: string;
  harnessId: unknown;
  sessionFile?: unknown;
}

export interface SessionOperationObservations {
  ownership: SessionOwnership;
  launch: SessionLaunch;
  /** Catalog and transcript observations only; admission belongs to this owner. */
  getActiveSessions(): readonly ActiveSessionObservation[];
  readSessionCwd(source: SessionSource): unknown;
  recordLaunchProvenance(sessionId: string, sourceSessionId: string, operationId: string, sourceBasis?: string | null): void;
  /** Invoked after a session is explicitly closed or hibernated so external leases release/cancel cleanly. */
  onSessionStopped?(sessionId: string): Promise<void> | void;
  /** Checks whether a Slice-2 capable CU broker manages omp sessions on this host (throws 503 if configured broker is unreachable). */
  cuCheckSlice2?(): Promise<boolean>;
  /** Probes Slice-2 and Slice-2b capabilities before restart (preferred over `cuCheckSlice2` when provided). */
  cuCheckCapabilities?(): Promise<CuBrokerCapabilities>;
  /** True when the session currently holds a transferable authenticated CU lease. */
  cuCanTransferSession?(sessionId: string): boolean;
  /** True while startup reconciliation is still verifying this session's CU lease (`checking` state). */
  cuIsChecking?(sessionId: string): boolean;
}

export interface CreateSessionOptions {
  harness?: unknown;
  name?: string | null;
  model?: unknown;
  thinking?: unknown;
  fastMode?: FastModeValue | null;
  cwd?: unknown;
  target?: HarnessLaunchTarget | null;
  sourceSessionId?: string | null;
  sourceBasis?: string | null;
  /** HTTP `private` flag; only harnesses with a private root support it. */
  private?: boolean;
  /** Optional git worktree to create on this host before launching the session inside it. */
  worktree?: WorktreeRequest;
  /** Launch environment overrides (server-internal; never taken from HTTP input). */
  env?: Readonly<Record<string, string>>;
}

export interface CreateSessionResult {
  id: string;
  worktree?: PreparedWorktree;
  fastMode?: FastModeState | null;
}

export interface ResumeSessionOptions {
  model?: unknown;
  target?: HarnessLaunchTarget | null;
  recovery?: RecoveryRecord | null;
  /** Bind headless tmux launch to one exact already-running server (-N, no server creation, no RPC fallback). */
  expectedTmuxServer?: ProcessIdentity | null;
}

export interface ResumeSessionResult {
  success: true;
  id: string;
  alreadyActive?: true;
  sharedResume?: true;
}

export type SessionSpawnOperation =
  | { status: 'starting'; createdAt: number }
  | { status: 'ready'; createdAt: number; sessionId: string; worktree?: PreparedWorktree; fastMode?: FastModeState | null }
  | {
    status: 'error';
    createdAt: number;
    error: string;
    code?: string;
    httpStatus?: number;
    state?: string | null;
    epoch?: number | null;
    holder?: Record<string, unknown> | null;
    retryable?: boolean;
    brokerCode?: string;
    applied?: boolean | 'unknown';
    uncertain?: true;
    retryAfterMs?: number;
  };

interface CloseIntentState {
  preserve: boolean;
  stopped: boolean;
}

interface OperationFailure {
  status: number;
  error: string;
  cause?: unknown;
  /** Prime close exposes this separately from its HTTP body. */
  closeIntent?: CloseIntentState;
  /** Prime restart exposes uncertain stop in its body, not close-only metadata. */
  reportStopUncertain?: true;
}

export interface NoActionOutcome extends OperationFailure { kind: 'no-action'; }
export interface StoppedOutcome {
  kind: 'stopped';
  replacement?: { id: string; placement: 'rpc' | 'tmux'; paneId?: string };
}
export interface StopUncertainOutcome extends OperationFailure { kind: 'stop-uncertain'; }
export interface CleanupFailedOutcome extends OperationFailure { kind: 'cleanup-failed'; stopped: boolean; }
export interface ReplacementNotReadyOutcome extends OperationFailure { kind: 'replacement-not-ready'; stopped: true; }
export type SessionOperationOutcome = NoActionOutcome | StoppedOutcome | StopUncertainOutcome | CleanupFailedOutcome | ReplacementNotReadyOutcome;

export interface SessionOperationBody {
  success?: true;
  error?: string;
  code?: string;
  retryable?: boolean;
  brokerCode?: string;
  applied?: boolean | 'unknown';
  uncertain?: true;
  retryAfterMs?: number;
  state?: string | null;
  epoch?: number | null;
  holder?: Record<string, unknown> | null;
  id?: string;
  placement?: 'rpc' | 'tmux';
  paneId?: string;
  stopped?: true;
  stopUncertain?: true;
}
export interface SessionOperationResponse {
  status: number;
  body: SessionOperationBody;
  preserveCloseIntent?: boolean;
  stopped?: boolean;
}

/** Wire compatibility is separate from whether a destructive action actually completed. */
function sessionOperationResponse(outcome: SessionOperationOutcome): SessionOperationResponse {
  if (outcome.kind === 'stopped') {
    return { status: 200, body: { success: true, ...outcome.replacement } };
  }
  const response: SessionOperationResponse = { status: outcome.status, body: { error: outcome.error } };
  if (outcome.cause instanceof CuSeatBusyError) {
    response.body.code = outcome.cause.code;
    response.body.state = outcome.cause.state;
    response.body.epoch = outcome.cause.epoch;
    response.body.holder = outcome.cause.holder;
  } else if (outcome.cause instanceof CuBrokerUnavailableError) {
    Object.assign(response.body, cuBrokerUnavailableResponseFields(outcome.cause));
  } else if (outcome.cause instanceof CuLeaseCheckingError) {
    response.body.code = outcome.cause.code;
    response.body.retryable = outcome.cause.retryable;
  }
  if (outcome.kind === 'replacement-not-ready') response.body.stopped = true;
  if (outcome.reportStopUncertain) {
    if (outcome.closeIntent?.preserve) response.body.stopUncertain = true;
  } else if (outcome.closeIntent) {
    response.preserveCloseIntent = outcome.closeIntent.preserve;
    response.stopped = outcome.closeIntent.stopped;
  }
  return response;
}

export class SessionOperationError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** Bulk actions capture a tmux pane or daemon worker. */
export type BounceLiveSession = LiveSession;

export interface SessionOperations {
  createSession(options: CreateSessionOptions): Promise<string>;
  createSessionWithDetails(options: CreateSessionOptions): Promise<CreateSessionResult>;
  startSessionSpawn(options: CreateSessionOptions): string;
  getSessionSpawn(spawnId: string): SessionSpawnOperation | undefined;
  recordSessionLaunch(sessionId: string, sourceSessionId: string, operationId?: string, sourceBasis?: string | null): string | null;
  resumeSessionById(requestedId: unknown, options?: ResumeSessionOptions): Promise<ResumeSessionResult>;
  probeRecoveryLive(record: RecoveryRecord): Promise<LiveSession | null>;
  closeSession(sessionId: unknown, options?: { beforeAction?: BeforeLifecycleAction | null }): Promise<SessionOperationOutcome>;
  closeSessionById(sessionId: unknown, options?: { beforeAction?: BeforeLifecycleAction | null }): Promise<SessionOperationResponse>;
  restartSession(sessionId: string, options?: { beforeAction?: BeforeLifecycleAction | null }): Promise<SessionOperationOutcome>;
  restartSessionById(sessionId: string, options?: { beforeAction?: BeforeLifecycleAction | null }): Promise<SessionOperationResponse>;
  /** Graceful stop that keeps recovery intent and resumability; never an explicit close. */
  hibernateSession(sessionId: string, options: { beforeAction: BeforeLifecycleAction }): Promise<SessionOperationOutcome>;
  /** Execution exclusion is intentionally not resume/close/restart admission. */
  beginBounceAction(canonicalRoute: string, live: BounceLiveSession): void;
  endBounceAction(canonicalRoute: string, live: BounceLiveSession): void;
  waitBounceActionUnlock(requestedId: string): Promise<void>;
  admitHttpAction(requestedId: string, method: string): SessionOperationResponse | null;
}

function filePath(value: unknown): string {
  if (typeof value !== 'string') throw new TypeError('Session file must be a string');
  return value;
}
function observedCwd(value: unknown): string | undefined {
  if (!value) return undefined;
  if (typeof value !== 'string') throw new TypeError('Session cwd must be a string');
  return value;
}
function observedText(value: unknown): string | undefined {
  if (!value) return undefined;
  if (typeof value !== 'string') throw new TypeError('Session metadata must be a string');
  return value;
}
function savedProcessAlive(value: unknown): boolean {
  return record(value) && processIdentityAlive({ pid: Number(value.pid), startTime: String(value.startTime) });
}
function noAction(status: number, error: string, cause?: unknown): NoActionOutcome {
  return { kind: 'no-action', status, error, cause };
}

export function createSessionOperations(observations: SessionOperationObservations): SessionOperations {
  const { ownership, launch } = observations;
  const closeFlights = new Map<string, Promise<SessionOperationOutcome>>();
  const restartFlights = new Set<string>();
  // Canonical-file single-flight and quarantine outlive route aliases, but not a server process.
  const resumeFlights = new Map<string, Promise<ResumeSessionResult>>();
  const failedResumeCleanups = new Map<string, CleanupEvidence>();
  const uncertainExplicitResumes = new Map<string, ResumeUncertainty>();
  const sessionSpawnOperations = new Map<string, SessionSpawnOperation>();
  const bounceActionLocks = new Set<string>();
  const SESSION_SPAWN_RESULT_TTL_MS = 5 * 60 * 1000;

  function findSessionSource(sessionId: unknown): SessionSource | null {
    return ownership.sessionSources.resolve({ route: sessionId, exact: false, live: ownership.liveSourceObservations(sessionId) });
  }

  async function rollbackFailedWorktreeLaunch(prepared: PreparedWorktreeForLaunch, cause: unknown): Promise<never> {
    const rollbackError = await rollbackSessionWorktree(prepared);
    if (rollbackError) {
      const suffix = ` (worktree rollback failed for branch "${prepared.worktree.branch}" at ${prepared.worktree.path}: ${rollbackError})`;
      throw carryLogSummary(cause, new SessionOperationError(errorStatus(cause, 500), `${errorMessage(cause)}${suffix}`), suffix);
    }
    throw cause;
  }

  async function createSessionWithDetails({ harness = 'pi', name, model, thinking, fastMode, cwd, target, private: privateSession = false, worktree, env }: CreateSessionOptions): Promise<CreateSessionResult> {
    const descriptor = getHarness(harness);
    if (!descriptor) throw new SessionOperationError(400, `Unknown harness: ${harness}`);
    if (descriptor.managed) throw new SessionOperationError(400, `${descriptor.label} sessions are started by pi-dish, not as new sessions.`);
    if (privateSession && !descriptor.privateRootPath) {
      throw new SessionOperationError(400, `${descriptor.label} does not support private sessions.`);
    }
    if (fastMode && fastMode !== 'off' && descriptor.id !== 'omp') {
      throw new SessionOperationError(400, `${descriptor.label} does not support fast mode.`);
    }
    // Mirror launchNewSession's early agy-name rejection here so prepareSessionWorktree
    // never creates a worktree and branch for a launch that will immediately refuse.
    if (descriptor.id === 'agy' && name) {
      throw new SessionOperationError(400, `${descriptor.label} does not support naming a new session; it sets the title after the first prompt.`);
    }
    const prepared = worktree ? await prepareSessionWorktreeForLaunch(cwd, worktree) : undefined;
    const preparedWorktree = prepared?.worktree;
    const launchCwd = preparedWorktree ? preparedWorktree.path : cwd;
    let outcome: LaunchOutcome;
    try {
      outcome = await launch.launchNewSession({ descriptor, name, model, thinking, cwd: launchCwd, target, private: privateSession, ...(env ? { env } : {}) });
    } catch (error) {
      if (prepared) await rollbackFailedWorktreeLaunch(prepared, error);
      throw error;
    }
    if (outcome.kind !== 'ready') {
      if (prepared) {
        if (outcome.kind === 'fallback-forbidden' || outcome.kind === 'fallback-permitted') {
          await rollbackFailedWorktreeLaunch(prepared, outcome.error);
        }
        const suffix = ` (worktree kept at ${prepared.worktree.path} (branch ${prepared.worktree.branch}); launch may still be running)`;
        throw carryLogSummary(outcome.error, new SessionOperationError(
          errorStatus(outcome.error, outcome.status),
          `${errorMessage(outcome.error)}${suffix}`,
        ), suffix);
      }
      throw outcome.error;
    }
    const id = outcome.id;
    // Naming and fast-mode selection happen after registration. A post-launch
    // error must not imply launch never happened.
    if (name) {
      const session = await ownership.getLiveSession(id);
      if (!session || !liveSessionSupports(session, 'rename')) {
        throw new SessionOperationError(409, `${descriptor.label} does not support naming new sessions.`);
      }
      await session.setName(name);
    }
    let appliedFastMode: FastModeState | null | undefined;
    if (fastMode && fastMode !== 'off') {
      const session = await ownership.getLiveSession(id);
      if (!(session instanceof BridgeSession) || !liveSessionSupports(session, 'fastMode')) {
        throw new SessionOperationError(409, `${descriptor.label} does not support fast mode.`);
      }
      const data = await session.setFastMode(fastMode);
      appliedFastMode = record(data) ? (decodeFastModeState(data.fastMode) ?? null) : null;
    }
    return {
      id,
      ...(preparedWorktree ? { worktree: preparedWorktree } : {}),
      ...(appliedFastMode !== undefined ? { fastMode: appliedFastMode } : {}),
    };
  }

  async function createSession(options: CreateSessionOptions): Promise<string> {
    return (await createSessionWithDetails(options)).id;
  }

  function recordSessionLaunch(
    sessionId: string,
    sourceSessionId: string,
    operationId = crypto.randomUUID(),
    sourceBasis?: string | null,
  ): string | null {
    try {
      observations.recordLaunchProvenance(sessionId, sourceSessionId, operationId, sourceBasis);
      return operationId;
    } catch (error) {
      console.warn(`Failed to record session launch provenance: ${errorMessage(error)}`);
      return null;
    }
  }

  function startSessionSpawn(options: CreateSessionOptions): string {
    const spawnId = crypto.randomUUID();
    const createdAt = Date.now();
    let operation: SessionSpawnOperation = { status: 'starting', createdAt };
    sessionSpawnOperations.set(spawnId, operation);
    Promise.resolve()
      .then(async () => {
        // Pilot discovery shells out to the harness CLI (seconds cold), so it runs
        // after the 202; a bad selection surfaces as a spawn error.
        const descriptor = getHarness(options.harness || 'pi');
        if (!descriptor) throw new SessionOperationError(400, `Unknown harness: ${options.harness}`);
        try { await launch.validateHarnessPilotSelection(descriptor, { model: options.model, thinking: options.thinking, cwd: options.cwd }); }
        catch (error) { throw new SessionOperationError(errorStatus(error, 500), errorMessage(error)); }
        return createSessionWithDetails(options);
      })
      .then(({ id: sessionId, worktree, fastMode }) => {
        if (options.sourceSessionId) recordSessionLaunch(sessionId, options.sourceSessionId, spawnId, options.sourceBasis);
        operation = {
          status: 'ready',
          createdAt,
          sessionId,
          ...(worktree ? { worktree } : {}),
          ...(fastMode !== undefined ? { fastMode } : {}),
        };
        sessionSpawnOperations.set(spawnId, operation);
      })
      .catch(error => {
        console.error('Failed to create session:', error);
        if (error instanceof CuSeatBusyError) {
          operation = {
            status: 'error',
            createdAt,
            error: error.message,
            code: error.code,
            httpStatus: error.status,
            state: error.state,
            epoch: error.epoch,
            holder: error.holder,
          };
        } else if (error instanceof CuBrokerUnavailableError) {
          operation = {
            status: 'error',
            createdAt,
            error: error.message,
            httpStatus: error.status,
            ...cuBrokerUnavailableResponseFields(error),
          };
        } else {
          const status = errorStatus(error, 500);
          operation = {
            status: 'error',
            createdAt,
            error: errorMessage(error),
            ...(status !== 500 ? { httpStatus: status } : {}),
          };
        }
        sessionSpawnOperations.set(spawnId, operation);
      })
      .finally(() => {
        const timer = setTimeout(() => {
          if (sessionSpawnOperations.get(spawnId) === operation) sessionSpawnOperations.delete(spawnId);
        }, SESSION_SPAWN_RESULT_TTL_MS);
        timer.unref();
      });
    return spawnId;
  }

  async function performSessionClose(sessionId: string, { beforeAction = null, keepPrimePane = false }: { beforeAction?: BeforeLifecycleAction | null; keepPrimePane?: boolean } = {}): Promise<SessionOperationOutcome> {
    const route = routeIdentity(sessionId);
    if (!route) return noAction(400, 'Invalid session ID');
    const descriptor = getHarness(route.harnessId);
    if (!descriptor || descriptor.closeMode === 'unsupported') {
      return noAction(409, `Closing ${descriptor?.label || route.harnessId} sessions is not supported; close the owning tmux client directly.`);
    }
    if (descriptor.closeMode === 'owned-pane') {
      let capture;
      try {
        capture = await ownership.captureOwnedPaneClose(routeSessionId(route.harnessId, route.nativeSessionId), descriptor);
        // The guard's async half precedes the last synchronous ownership proof.
        const finalCheck = beforeAction ? await beforeAction() : null;
        ownership.revalidateOwnedPaneClose(capture);
        finalCheck?.();
      } catch (error) {
        if (error instanceof OwnershipRefusal) return noAction(error.status, error.message, error);
        throw error;
      }
      const { sessionId: routeId, placement: spawn, registry, agentProcess } = capture;
      let stopped = false;
      try {
        await tmux.killPaneAndWait(spawn.socket, spawn.paneId, {
          timeout: Number(process.env.PI_DISH_CLOSE_TIMEOUT_MS) || 10000, knownProcesses: [agentProcess],
        });
        stopped = true;
        tmux.removeSpawn(routeId, spawn);
        pruneRegisteredSession(registry);
        try { await observations.onSessionStopped?.(routeId); } catch {}
        return { kind: 'stopped' };
      } catch (error) {
        return { kind: 'cleanup-failed', stopped, status: 500, error: `Failed to close the owned ${descriptor.label} pane: ${errorMessage(error)}`, cause: error };
      }
    }
    if (descriptor.closeMode === 'owned-agent') {
      let capture;
      try {
        capture = await ownership.capturePrimeClose(routeSessionId(route.harnessId, route.nativeSessionId), descriptor);
      } catch (error) {
        if (error instanceof OwnershipRefusal) return noAction(error.status, error.message, error);
        throw error;
      }
      const { sessionId: routeId, placement: spawn } = capture;
      let stopped = false;
      try {
        await capture.daemon.stop(capture.agent,
          () => ownership.preparePrimeClose(capture, keepPrimePane, beforeAction),
          { timeout: Number(process.env.PI_DISH_CLOSE_TIMEOUT_MS) || 10000 });
        stopped = true;
        // A restart keeps the spawn record: the respawn replaces it in place.
        if (keepPrimePane) return { kind: 'stopped' };
        if (await ownership.checkPrimeClosePane(capture, keepPrimePane)) {
          await tmux.killPane(spawn.socket, spawn.paneId);
          const deadline = Date.now() + 3000;
          while (Date.now() < deadline && await tmux.paneExists(spawn.socket, spawn.paneId)) await delay(100);
          if (await tmux.paneExists(spawn.socket, spawn.paneId)) throw new Error(`${descriptor.label} stopped, but its client pane did not exit`);
        }
        tmux.removeSpawn(routeId, spawn);
        return { kind: 'stopped' };
      } catch (error) {
        if (error instanceof LifecycleInterruption) throw error;
        const preserve = stopped || (record(error) && error.stopRequested === true);
        const failure: OperationFailure = {
          status: preserve ? 500 : 409, error: `Failed to stop ${descriptor.label}: ${errorMessage(error)}`, cause: error,
          closeIntent: { preserve, stopped },
        };
        if (stopped) return { ...failure, kind: 'cleanup-failed', stopped: true };
        return preserve ? { ...failure, kind: 'stop-uncertain' } : { ...failure, kind: 'no-action' };
      }
    }
    const rpcCapture = ownership.captureRpcClose(sessionId);
    let registry = rpcCapture?.registry || ownership.getRegisteredSession(sessionId);
    let exited: () => boolean;
    if (rpcCapture) {
      const { rpc } = rpcCapture;
      if (beforeAction) {
        const finalCheck = await beforeAction();
        finalCheck();
      }
      rpc.kill();
      // An owned child can remain a zombie: the exit-driven flag, not kill(pid, 0), proves exit.
      exited = () => !rpc.alive;
    } else if (registry?.pid) {
      let proof;
      try {
        const capture = await ownership.captureLogicalClose(sessionId, registry);
        const finalCheck = beforeAction ? await beforeAction() : null;
        proof = ownership.revalidateLogicalClose(capture);
        finalCheck?.();
      } catch (error) {
        if (error instanceof OwnershipRefusal) return noAction(error.status, error.message, error);
        throw error;
      }
      registry = proof.registry;
      const identity = proof.process;
      try { process.kill(Number(registry.pid), 'SIGTERM'); }
      catch (error) {
        if (!record(error) || error.code !== 'ESRCH') return noAction(500, `Failed to signal pi (pid ${registry.pid}): ${errorMessage(error)}`, error);
      }
      exited = () => !processIdentityAlive(identity);
    } else return noAction(404, 'Session not active');

    const timeoutMs = Number(process.env.PI_DISH_CLOSE_TIMEOUT_MS) || 10000;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (exited()) {
        if (registry) pruneRegisteredSession(registry);
        else invalidateRegistryCache();
        return { kind: 'stopped' };
      }
      await delay(150);
    }
    return { kind: 'stop-uncertain', status: 500, error: `pi did not exit within ${Math.round(timeoutMs / 1000)}s — it may be stuck; check the process directly` };
  }

  /** Registers the close/hibernate flight so concurrent callers cannot signal twice. */
  async function withCloseFlight(id: string, action: () => Promise<SessionOperationOutcome>): Promise<SessionOperationOutcome> {
    const flight = Promise.resolve().then(action);
    closeFlights.set(id, flight);
    try { return await flight; }
    finally { if (closeFlights.get(id) === flight) closeFlights.delete(id); }
  }

  async function closeSession(
    sessionId: unknown,
    { beforeAction = null }: { beforeAction?: BeforeLifecycleAction | null } = {},
  ): Promise<SessionOperationOutcome> {
    const identity = routeIdentity(sessionId);
    if (!identity) return noAction(400, 'Invalid session ID');
    const id = routeSessionId(identity.harnessId, identity.nativeSessionId);
    if (restartFlights.has(id)) return noAction(409, 'The session is being restarted.');
    const existing = closeFlights.get(id);
    if (existing) return beforeAction ? noAction(409, 'The session is already being closed.') : existing;
    return withCloseFlight(id, async () => {
      let previous: RecoveryControl | undefined;
      let result: SessionOperationOutcome | undefined;
      // Hold HTTP prompt/steer/follow-up admission while an idle-guarded close verifies live state and stops the session.
      const lockedForGuard = !!beforeAction && !bounceActionLocks.has(id);
      if (lockedForGuard) bounceActionLocks.add(id);
      try {
        previous = recoveryStore.getControl(identity.harnessId, identity.nativeSessionId);
        // Only explicit close retires recovery intent, durably before effects.
        recoveryStore.patchControl(identity.harnessId, identity.nativeSessionId, { closed: true });
        result = await performSessionClose(id, { beforeAction });
        if (result.kind !== 'stopped' && !result.closeIntent?.preserve) {
          recoveryStore.patchControl(identity.harnessId, identity.nativeSessionId, { closed: previous.closed });
        }
        return result;
      } catch (error) {
        if (previous) {
          try { recoveryStore.patchControl(identity.harnessId, identity.nativeSessionId, { closed: previous.closed }); }
          catch (rollbackError) { console.error(`Recovery close-intent rollback failed: ${errorMessage(rollbackError)}`); }
        }
        if (error instanceof LifecycleInterruption) {
          return noAction(409, error.message, error);
        }
        if (result?.kind === 'cleanup-failed') {
          return { kind: 'cleanup-failed', stopped: result.stopped, status: 500, error: errorMessage(error), cause: error };
        }
        if (result?.kind === 'stop-uncertain') {
          return { kind: 'stop-uncertain', status: 500, error: errorMessage(error), cause: error };
        }
        return noAction(500, errorMessage(error), error);
      } finally {
        if (lockedForGuard) {
          bounceActionLocks.delete(id);
          const waiters = bounceUnlockWaiters.get(id);
          if (waiters) {
            bounceUnlockWaiters.delete(id);
            for (const wake of waiters) wake();
          }
        }
      }
    });
  }

  async function hibernateSession(sessionId: string, { beforeAction }: { beforeAction: BeforeLifecycleAction }): Promise<SessionOperationOutcome> {
    const identity = routeIdentity(sessionId);
    if (!identity) return noAction(400, 'Invalid session ID');
    const id = routeSessionId(identity.harnessId, identity.nativeSessionId);
    if (restartFlights.has(id) || closeFlights.has(id)) return noAction(409, 'The session is already being restarted or closed.');
    // Recovery intent is untouched: the transcript stays resumable.
    return withCloseFlight(id, () => performSessionClose(id, { beforeAction }));
  }

  /** A live Prime root for this route, from the polled daemon roster cache. */
  function primeRootFor(sessionId: unknown): { sessionFile?: string } | null {
    const identity = routeIdentity(sessionId);
    return identity?.harnessId === 'prime' ? getPrimeDaemon().byNativeId(identity.nativeSessionId) : null;
  }
  function sessionIsActive(sessionId: string): boolean {
    return !!primeRootFor(sessionId)
      || !!ownership.getRegisteredSession(sessionId) || !!ownership.getRPCSession(sessionId)?.alive;
  }
  /** A timed-out tmux placement keeps blocking another writer until its pane or process is gone. */
  function rememberUncertainPlacement(sessionFile: string, outcome: LaunchOutcome): void {
    if (outcome.kind === 'explicit-uncertain' || outcome.kind === 'detached-replacement-uncertain') {
      uncertainExplicitResumes.set(sessionFile, outcome.placement);
    }
  }
  function clearResumeQuarantines(sessionFile: string): void {
    failedResumeCleanups.delete(sessionFile);
    uncertainExplicitResumes.delete(sessionFile);
  }
  function activeSessionClearsQuarantine(sessionId: unknown): boolean {
    const registered = ownership.getRegisteredSession(sessionId);
    const rpc = ownership.getRPCSession(sessionId);
    const prime = primeRootFor(sessionId);
    if (!registered && !rpc?.alive && !prime) return false;
    const activeFile = registered?.sessionFile || rpc?.sessionFile || rpc?.state?.sessionFile || prime?.sessionFile;
    if (activeFile) {
      try { clearResumeQuarantines(fs.realpathSync(filePath(activeFile))); } catch {}
    }
    return true;
  }

  function assertNoConflictingWriter(sessionId: string, sessionFile: string): void {
    if (restartFlights.has(sessionId)) throw new SessionOperationError(409, 'The session is being restarted; refusing another writer.');
    for (const entry of listRegisteredSessions()) {
      const identity = registryIdentity(entry);
      const sameId = identity && routeSessionId(identity.harnessId, identity.nativeSessionId) === sessionId;
      let sameFile = false;
      try { sameFile = !!entry.sessionFile && fs.realpathSync(filePath(entry.sessionFile)) === sessionFile; } catch {}
      if (sameId || sameFile) throw new SessionOperationError(409, 'A live or conflicting bridge claims this transcript; refusing to start another writer.');
    }
    const identity = routeIdentity(sessionId);
    if (!identity) return;
    if (getHarness(identity.harnessId)?.liveTransport === 'prime-daemon') {
      for (const root of getPrimeDaemon().list()) {
        if (routeSessionId('prime', root.nativeSessionId) === sessionId || sameTranscriptFile(root.sessionFile, sessionFile)) {
          throw new SessionOperationError(409, 'A live Prime agent claims this transcript; refusing to start another writer.');
        }
      }
    }
    const boot = recoveryStore.bootId();
    const control = recoveryStore.getControl(identity.harnessId, identity.nativeSessionId);
    const launch = control.attempt?.launch;
    const savedLaunch = record(launch) ? launch : null;
    if (savedLaunch && (!boot || !savedLaunch.bootId || savedLaunch.bootId === boot)
        && (savedLaunch.uncertain || savedProcessAlive(savedLaunch))) {
      throw new SessionOperationError(409, 'A previous recovery launch may still own this transcript; refusing another writer.');
    }
    const observation = recoveryStore.readRecord(identity.harnessId, identity.nativeSessionId);
    if (observation && (!boot || !observation.bootId || observation.bootId === boot)
        && processIdentityAlive({ pid: observation.pid, startTime: observation.startTime ?? undefined })) {
      throw new SessionOperationError(409, 'The observed process is still alive without a reachable bridge; refusing another writer.');
    }
  }

  async function resumeSessionById(requestedId: unknown, { model, target, recovery = null, expectedTmuxServer = null }: ResumeSessionOptions = {}): Promise<ResumeSessionResult> {
    const requestedRoute = routeIdentity(requestedId);
    if (requestedRoute && restartFlights.has(routeSessionId(requestedRoute.harnessId, requestedRoute.nativeSessionId))) {
      throw new SessionOperationError(409, 'The session is being restarted; no second writer was launched.');
    }
    if (model !== undefined && (typeof model !== 'string' || !model.trim())) {
      throw new SessionOperationError(400, 'Model must be a non-empty string');
    }
    invalidateRegistryCache();
    // A successful owner lookup already requires a string route; preserve its original alias bytes.
    if (activeSessionClearsQuarantine(requestedId) && typeof requestedId === 'string') return { success: true, id: requestedId, alreadyActive: true };
    const sessionSource = recovery ? validateRecoveryRecord(recovery) : findSessionSource(requestedId);
    if (!sessionSource) throw new SessionOperationError(404, 'Session file not found');
    const descriptor = getHarness(sessionSource.harnessId);
    if (!descriptor) throw new TypeError('Unknown harness descriptor');
    if (model && descriptor.id !== 'omp' && !recovery) {
      throw new SessionOperationError(400, 'Resume model overrides are currently supported only for Oh My Pi sessions.');
    }
    let sessionFile: string;
    let sessionDir: string | null;
    // Privacy is decided on the path as found, before canonicalizing it; the canonical path names the writer.
    try { ({ file: sessionFile, sessionDir } = resumeTarget(descriptor, sessionSource.file, Object.values(harnessRegistry))); }
    catch { throw new SessionOperationError(404, 'Session file not found'); }
    const sessionId = routeSessionId(sessionSource.harnessId, sessionSource.nativeSessionId);
    if (restartFlights.has(sessionId)) throw new SessionOperationError(409, 'The session is being restarted.');
    const existingFlight = resumeFlights.get(sessionFile);
    if (existingFlight) {
      const result = await existingFlight;
      invalidateRegistryCache();
      if (!sessionIsActive(result.id)) throw new SessionOperationError(500, 'The concurrent resume completed, but the session is no longer active');
      return { success: true, id: result.id, alreadyActive: true, sharedResume: true };
    }

    const flight = Promise.resolve().then(async (): Promise<ResumeSessionResult> => {
      invalidateRegistryCache();
      if (activeSessionClearsQuarantine(sessionId)) return { success: true, id: sessionId, alreadyActive: true };
      assertNoConflictingWriter(sessionId, sessionFile);
      if (ownership.liveSubsessionCandidates(observations.getActiveSessions()).some(candidate => candidate.routeId === sessionId)) {
        throw new SessionOperationError(409, 'This session is a subagent still loaded in its parent session; its parent owns the transcript. Close or finish the parent session before resuming it.');
      }
      const uncertainExplicit = uncertainExplicitResumes.get(sessionFile);
      if (uncertainExplicit) {
        const state = await tmux.paneProcessState(uncertainExplicit.socket, uncertainExplicit.paneId,
          { knownProcesses: uncertainExplicit.knownProcesses });
        if (!uncertainExplicit.detachedWorker && !state.paneExists && !state.knownProcesses.length) {
          if (uncertainExplicitResumes.get(sessionFile) === uncertainExplicit) uncertainExplicitResumes.delete(sessionFile);
        } else {
          uncertainExplicitResumes.set(sessionFile, { ...uncertainExplicit, knownProcesses: state.knownProcesses });
          invalidateRegistryCache();
          if (activeSessionClearsQuarantine(sessionId)) return { success: true, id: sessionId, alreadyActive: true };
          if (uncertainExplicit.detachedWorker) {
            throw new SessionOperationError(409, 'A previous Prime restart did not prove its replacement worker; inspect the Prime daemon and client pane before retrying. No second writer was launched.');
          }
          throw new SessionOperationError(409, `A previous explicit tmux resume timed out and its pane/process is still present (${uncertainExplicit.paneId}); refusing to launch another process against this session file. Inspect or close that tmux pane before retrying.`);
        }
      }
      const failedCleanup = failedResumeCleanups.get(sessionFile);
      if (failedCleanup) {
        const expectedServer = failedCleanup.serverProcess ?? null;
        const expectedPane = failedCleanup.paneProcess ?? null;
        const currentServer = expectedServer ? await tmux.serverIdentity(failedCleanup.socket) : null;
        const sameServer = !!expectedServer && sameProcessIdentity(currentServer, expectedServer);
        const currentPane = sameServer && expectedPane
          ? await tmux.paneProcessIdentity(failedCleanup.socket, failedCleanup.paneId)
          : null;
        const samePane = sameServer && !!expectedPane && sameProcessIdentity(currentPane, expectedPane);

        if (samePane) {
          // Only kill the saved pane when both the original tmux server identity
          // and original pane birth are proved.
          try {
            await tmux.killPaneAndWait(failedCleanup.socket, failedCleanup.paneId, {
              knownProcesses: failedCleanup.knownProcesses,
              timeout: failedCleanup.timeout,
              expectedServer,
              expectedPaneProcess: expectedPane,
            });
            if (failedResumeCleanups.get(sessionFile) === failedCleanup) failedResumeCleanups.delete(sessionFile);
            invalidateRegistryCache();
          } catch (cleanupError) {
            const remaining = cleanupProcesses(cleanupError);
            if (remaining) failedResumeCleanups.set(sessionFile, { ...failedCleanup, knownProcesses: remaining });
            throw new SessionOperationError(500, `Previous hidden tmux cleanup is still incomplete; refusing to resume another process against this session file: ${errorMessage(cleanupError)}`);
          }
        } else {
          // Never kill a pane whose original server + pane birth cannot both be proved.
          // Observe/wait only on saved writer births and keep quarantine when in doubt.
          const liveSaved = () => failedCleanup.knownProcesses.filter(processIdentityAlive);
          const deadline = Date.now() + failedCleanup.timeout;
          while (liveSaved().length && Date.now() < deadline) {
            await delay(100);
          }
          const remaining = liveSaved();
          if (remaining.length) {
            failedResumeCleanups.set(sessionFile, { ...failedCleanup, knownProcesses: remaining });
            const ids = remaining.map(proc => `${proc.pid}@${proc.startTime}`).join(', ');
            throw new SessionOperationError(
              500,
              `Previous hidden tmux cleanup is still incomplete; refusing to resume another process against this session file (processes still alive: ${ids})`,
            );
          }
          const paneStillExists = sameServer ? await tmux.paneExists(failedCleanup.socket, failedCleanup.paneId) : true;
          if (sameServer && !paneStillExists && failedCleanup.knownProcesses.length > 0) {
            if (failedResumeCleanups.get(sessionFile) === failedCleanup) failedResumeCleanups.delete(sessionFile);
            invalidateRegistryCache();
          } else {
            throw new SessionOperationError(
              500,
              `Previous hidden tmux cleanup is still incomplete; refusing to kill unverified pane (${failedCleanup.paneId}) or launch another writer against this session file.`,
            );
          }
        }
      }
      let cwd = recovery ? recovery.cwd : observedCwd(observations.readSessionCwd({ ...sessionSource, file: sessionFile }));
      if (!recovery && cwd && !fs.existsSync(cwd)) {
        console.warn(`Session cwd ${cwd} doesn't exist, using HOME`);
        cwd = process.env.HOME;
      }
      const thinking = recovery && ['pi', 'omp'].includes(descriptor.id) ? recovery.thinkingLevel ?? undefined : undefined;
      await launch.validateHarnessPilotSelection(descriptor, { model, thinking, cwd });
      // Validation and quarantine cleanup may await for seconds; repeat the final guards.
      invalidateRegistryCache();
      if (activeSessionClearsQuarantine(sessionId)) return { success: true, id: sessionId, alreadyActive: true };
      assertNoConflictingWriter(sessionId, sessionFile);
      if (expectedTmuxServer) {
        const currentServer = await tmux.serverIdentity(tmux.headlessTmuxSocket());
        if (!sameProcessIdentity(currentServer, expectedTmuxServer)) {
          throw new tmux.TmuxServerLostError(`expected tmux server pid ${expectedTmuxServer.pid} is no longer running`, true);
        }
      }
      let previousLaunch: unknown;
      if (recovery) {
        validateRecoveryRecord(recovery);
        const control = recoveryStore.getControl(recovery.harnessId, recovery.nativeSessionId);
        if (control.closed || control.excluded) throw new SessionOperationError(409, 'Recovery was closed or excluded before launch.');
        previousLaunch = control.attempt?.launch;
        recoveryStore.patchControl(recovery.harnessId, recovery.nativeSessionId, {
          attempt: { ...control.attempt, launch: { bootId: recoveryStore.bootId(), uncertain: true } },
        });
      }
      // R/L is asymmetric: close never checks this file flight, and an already-active R may return above.
      const rollbackRecoveryLaunch = () => {
        if (!recovery) return;
        const currentControl = recoveryStore.getControl(recovery.harnessId, recovery.nativeSessionId);
        recoveryStore.patchControl(recovery.harnessId, recovery.nativeSessionId, {
          attempt: { ...currentControl.attempt, launch: previousLaunch ?? null },
        });
      };
      if (closeFlights.has(sessionId)) {
        rollbackRecoveryLaunch();
        throw new SessionOperationError(409, 'The session is being closed; retry after close completes.');
      }
      const outcome = await launch.launchResumedSession({
        descriptor, sessionFile, sessionDir, sessionId, cwd, name: recovery?.name || null, target, model, thinking, expectedTmuxServer,
      });
      if (outcome.kind !== 'ready') {
        if (outcome.error instanceof tmux.TmuxServerLostError) {
          if (outcome.error.beforeSpawn) rollbackRecoveryLaunch();
          throw outcome.error;
        }
        if (outcome.error instanceof CuSeatBusyError || outcome.error instanceof CuBrokerUnavailableError) {
          rollbackRecoveryLaunch();
          throw outcome.error;
        }
        if (outcome.kind === 'cleanup-incomplete') failedResumeCleanups.set(sessionFile, outcome.cleanup);
        else if (target?.type === 'tmux') rememberUncertainPlacement(sessionFile, outcome);
        throw outcome.error;
      }
      if (outcome.id !== sessionId) throw new SessionOperationError(409, 'The resumed harness registered a different session identity; inspect the running process.');
      if (!recovery) recoveryStore.patchControl(descriptor.id, sessionSource.nativeSessionId, { closed: false });
      return { success: true, id: outcome.id };
    });
    resumeFlights.set(sessionFile, flight);
    try { return await flight; }
    finally { if (resumeFlights.get(sessionFile) === flight) resumeFlights.delete(sessionFile); }
  }

  async function probeRecoveryLive(record: RecoveryRecord): Promise<LiveSession | null> {
    const id = recoveryRouteId(record);
    invalidateRegistryCache();
    const session = await ownership.getLiveSession(id);
    if (!session) {
      assertNoConflictingWriter(id, record.sessionFile);
      return null;
    }
    const file = session.sessionFile || (session instanceof BridgeSession ? undefined : session.state?.sessionFile)
      || ownership.getRegisteredSession(id)?.sessionFile;
    if (!file || fs.realpathSync(filePath(file)) !== fs.realpathSync(record.sessionFile)) {
      throw new SessionOperationError(409, 'The live session claims a different transcript; historical recovery is refused.');
    }
    if (session instanceof BridgeSession) await session.waitForHello({ timeout: 2000 });
    return session;
  }

  async function restartSession(requestedId: string, { beforeAction = null }: { beforeAction?: BeforeLifecycleAction | null } = {}): Promise<SessionOperationOutcome> {
    const route = routeIdentity(requestedId);
    if (!route) return noAction(400, 'Invalid session ID');
    const sessionId = routeSessionId(route.harnessId, route.nativeSessionId);
    const descriptor = getHarness(route.harnessId);
    if (!descriptor || descriptor.closeMode === 'unsupported') return noAction(409, `${descriptor?.label || route.harnessId} does not support agent restart.`);
    if (restartFlights.has(sessionId) || closeFlights.has(sessionId)) return noAction(409, 'The session is already being restarted or closed.');
    const activeFile = ownership.getRPCSession(sessionId)?.sessionFile
      || ownership.getRegisteredSession(sessionId)?.sessionFile;
    if (activeFile) {
      try {
        if (resumeFlights.has(fs.realpathSync(filePath(activeFile)))) return noAction(409, 'The session is still being resumed.');
      } catch {}
    }
    restartFlights.add(sessionId);
    try {
      const rpc = ownership.getRPCSession(sessionId);
      if (rpc?.alive) {
        const sourceFile = rpc.sessionFile || rpc.state?.sessionFile;
        let sessionFile: string;
        let sessionDir: string | null;
        try { ({ file: sessionFile, sessionDir } = resumeTarget(descriptor, filePath(sourceFile), Object.values(harnessRegistry))); }
        catch { return noAction(409, 'The active RPC session has no resumable session file.'); }
        const cwd = rpc.cwd && fs.existsSync(rpc.cwd) ? rpc.cwd : process.env.HOME;
        // A restart never retires recovery intent and must retain its original backend.
        const closed = await performSessionClose(sessionId, { beforeAction });
        if (closed.kind !== 'stopped') return closed;
        try {
          const replacement = await launch.resumeRpcSession({ sessionFile, sessionDir, cwd });
          if (replacement.kind !== 'ready') throw replacement.error;
          return { kind: 'stopped', replacement: { id: replacement.id, placement: 'rpc' } };
        } catch (error) {
          console.error('Failed to restart RPC session:', error);
          return { kind: 'replacement-not-ready', stopped: true, status: 500, error: `The agent stopped, but its RPC replacement failed to start: ${errorMessage(error)}`, cause: error };
        }
      }

      let restartCapture;
      try { restartCapture = await ownership.capturePaneRestart(sessionId, descriptor); }
      catch (error) {
        if (error instanceof OwnershipRefusal) return noAction(error.status, error.message, error);
        throw error;
      }
      const spawn = restartCapture.placement;
      let registry: BridgeRegistryEntry | null = restartCapture.kind === 'pane-restart' ? restartCapture.registry : null;
      let sessionFile: string;
      let sessionDir: string | null = null;
      let cwd: string | undefined;
      let resumeModel: string | undefined;
      let windowName: string | null;
      if (restartCapture.kind === 'prime-restart') {
        sessionFile = restartCapture.sessionFile;
        const agentCwd = restartCapture.summary.cwd;
        cwd = agentCwd && fs.existsSync(agentCwd) ? agentCwd : process.env.HOME;
        resumeModel = formatModelRef(restartCapture.summary.model) || undefined;
        windowName = restartCapture.summary.sessionName;
      } else {
        const bridgeRegistry = restartCapture.registry;
        let sessionSource: SessionSource | null | undefined;
        try {
          sessionSource = bridgeRegistry.sessionFile
            ? sourceForIdentity(route.harnessId, route.nativeSessionId, filePath(bridgeRegistry.sessionFile))
            : findSessionSource(sessionId);
        } catch {}
        try { ({ file: sessionFile, sessionDir } = resumeTarget(descriptor, filePath(sessionSource?.file || bridgeRegistry.sessionFile), Object.values(harnessRegistry))); }
        catch { return noAction(409, 'The active agent has no resumable session file.'); }
        cwd = observedCwd(observations.readSessionCwd(sourceForIdentity(route.harnessId, route.nativeSessionId, sessionFile)));
        if (!cwd || !fs.existsSync(cwd)) cwd = process.env.HOME;
        resumeModel = observedText(bridgeRegistry.model) || undefined;
        windowName = observedText(bridgeRegistry.name) || null;
        registry = bridgeRegistry;
      }
      if (restartCapture.kind === 'pane-restart') {
        try {
          const proved = await ownership.preparePaneRestart(restartCapture);
          registry = ownership.revalidatePaneRestart(restartCapture, proved);
        } catch (error) {
          if (error instanceof OwnershipRefusal) return noAction(error.status, error.message, error);
          throw error;
        }
      }
      // Refuse restart while startup reconciliation is still checking this session's CU lease;
      // never fall through to a destructive fresh restart while status is 'checking'.
      if (restartCapture.kind === 'pane-restart' && descriptor.id === 'omp' && observations.cuIsChecking?.(sessionId)) {
        const err = new CuLeaseCheckingError();
        return noAction(err.status, err.message, err);
      }
      // Probe CU capabilities ONCE before touching the pane (P1-1 & P1-4).
      // - Slice 2b (`bind_transfer`) with an authenticated active/displaced lease:
      //   transfer the lease atomically in place across `tmux respawn-pane -k`.
      // - Old Slice-2 broker (no `bind_transfer`) or non-transferable session (e.g. `access_lost`):
      //   stop old pane, release/cancel lease, and run a fresh acquire+claim+bind launch.
      let cuCaps: CuBrokerCapabilities = { slice2: false, bindTransfer: false, ownerMatch: false, leaseRenew: false };
      if (restartCapture.kind === 'pane-restart' && descriptor.id === 'omp') {
        if (observations.cuCheckCapabilities) {
          try {
            cuCaps = await observations.cuCheckCapabilities();
          } catch (error) {
            return noAction(errorStatus(error, 503), `The agent was not restarted: ${errorMessage(error)}`, error);
          }
        } else if (observations.cuCheckSlice2) {
          try {
            cuCaps = { slice2: await observations.cuCheckSlice2(), bindTransfer: false, ownerMatch: false, leaseRenew: false };
          } catch (error) {
            return noAction(errorStatus(error, 503), `The agent was not restarted: ${errorMessage(error)}`, error);
          }
        }
        if (observations.cuIsChecking?.(sessionId)) {
          const err = new CuLeaseCheckingError();
          return noAction(err.status, err.message, err);
        }
      }
      let workerStopped = false;
      const runFreshCuRestart = async (): Promise<SessionOperationOutcome> => {
        if (observations.cuIsChecking?.(sessionId)) {
          const err = new CuLeaseCheckingError();
          return noAction(err.status, err.message, err);
        }
        const isHeadless = path.resolve(spawn.socket) === path.resolve(tmux.headlessTmuxSocket());
        const prevLocation = isHeadless ? null : await tmux.paneLocation(spawn.socket, spawn.paneId).catch(() => null);
        const stopped = await performSessionClose(sessionId, { beforeAction });
        if (stopped.kind !== 'stopped') return stopped;
        workerStopped = true;
        let launchTarget: HarnessLaunchTarget | null = null;
        if (!isHeadless && prevLocation?.tmuxSession) {
          const exists = await tmux.hasSession(spawn.socket, prevLocation.tmuxSession).catch(() => false);
          launchTarget = exists
            ? { type: 'tmux', socket: spawn.socket, tmuxSession: prevLocation.tmuxSession }
            : { type: 'tmux', socket: spawn.socket, newTmuxSession: prevLocation.tmuxSession };
        }
        const outcome = await launch.launchResumedSession({
          descriptor,
          sessionFile,
          sessionDir,
          sessionId,
          cwd,
          name: windowName,
          target: launchTarget,
          model: resumeModel,
          cuSlice2: true,
        });
        if (outcome.kind !== 'ready') {
          if (outcome.kind === 'cleanup-incomplete') failedResumeCleanups.set(sessionFile, outcome.cleanup);
          else rememberUncertainPlacement(sessionFile, outcome);
          throw outcome.error;
        }
        return {
          kind: 'stopped',
          replacement: {
            id: outcome.id,
            placement: 'tmux',
            paneId: tmux.getSpawn(outcome.id)?.paneId,
          },
        };
      };

      try {
        const tryBindTransfer = restartCapture.kind === 'pane-restart'
          && descriptor.id === 'omp'
          && cuCaps.slice2
          && cuCaps.bindTransfer
          && (observations.cuCanTransferSession?.(sessionId) === true);

        if (tryBindTransfer) {
          const pane = record(spawn.paneProcess) ? spawn.paneProcess : null;
          const outcome = await launch.spawnHarnessInTmux({
            descriptor,
            target: { socket: spawn.socket },
            args: descriptor.argv.resume({ file: sessionFile, model: resumeModel, sessionDir }),
            cwd,
            name: windowName,
            hidden: path.resolve(spawn.socket) === path.resolve(tmux.headlessTmuxSocket()),
            cuSlice2: true,
            cuBindTransfer: true,
            restartPane: {
              sessionId, paneId: spawn.paneId,
              paneProcess: pane ? { pid: Number(pane.pid), startTime: String(pane.startTime) } : null,
              spawn, registry,
              beforeAction,
            },
          });
          if (outcome.kind === 'ready') {
            return { kind: 'stopped', replacement: { id: outcome.id, placement: 'tmux', paneId: spawn.paneId } };
          }
          if (outcome.error instanceof CuTransferUnavailableError) {
            // Lease became non-transferable before touching the pane; fall back to fresh CU restart
            // unless reconcile is checking.
            return await runFreshCuRestart();
          }
          if (outcome.kind === 'cleanup-incomplete') failedResumeCleanups.set(sessionFile, outcome.cleanup);
          else rememberUncertainPlacement(sessionFile, outcome);
          throw outcome.error;
        }

        if (cuCaps.slice2) {
          return await runFreshCuRestart();
        }
        let beforeRespawn: BeforeLifecycleAction | null = beforeAction;
        if (restartCapture.kind === 'prime-restart') {
          const stopped = await performSessionClose(sessionId, {
            keepPrimePane: true,
            beforeAction: () => ownership.preparePrimeRestartStop(restartCapture, beforeAction),
          });
          if (stopped.kind !== 'stopped') return { ...stopped, reportStopUncertain: true };
          workerStopped = true;
          beforeRespawn = () => ownership.preparePrimeReplacement(restartCapture, sessionFile);
        }
        const pane = record(spawn.paneProcess) ? spawn.paneProcess : null;
        const outcome = await launch.spawnHarnessInTmux({
          descriptor,
          target: { socket: spawn.socket },
          args: descriptor.argv.resume({
            file: sessionFile, sessionDir, ...(descriptor.id === 'agy' ? { observedModel: resumeModel } : { model: resumeModel }),
          }),
          cwd,
          name: windowName,
          hidden: path.resolve(spawn.socket) === path.resolve(tmux.headlessTmuxSocket()),
          cuSlice2: false,
          restartPane: {
            sessionId, paneId: spawn.paneId,
            paneProcess: pane ? { pid: Number(pane.pid), startTime: String(pane.startTime) } : null,
            spawn, registry,
            beforeAction: beforeRespawn,
          },
        });
        if (outcome.kind !== 'ready') {
          if (outcome.kind === 'cleanup-incomplete') failedResumeCleanups.set(sessionFile, outcome.cleanup);
          else rememberUncertainPlacement(sessionFile, outcome);
          throw outcome.error;
        }
        return { kind: 'stopped', replacement: { id: outcome.id, placement: 'tmux', paneId: spawn.paneId } };
      } catch (error) {
        if (error instanceof LifecycleInterruption) throw error;
        console.error('Failed to restart tmux session:', error);
        const currentPaneProcess = await tmux.paneProcessIdentity(spawn.socket, spawn.paneId);
        const replaced = workerStopped || !sameProcessIdentity(currentPaneProcess, spawn.paneProcess);
        if (replaced) return {
          kind: 'replacement-not-ready', stopped: true, status: errorStatus(error, 500),
          error: `The agent stopped, but its replacement failed to become ready: ${errorMessage(error)}`, cause: error,
        };
        return noAction(errorStatus(error, 500), `The agent was not restarted: ${errorMessage(error)}`, error);
      }
    } finally { restartFlights.delete(sessionId); }
  }

  const bounceUnlockWaiters = new Map<string, Set<() => void>>();
  function beginBounceAction(canonicalRoute: string, live: BounceLiveSession): void {
    bounceActionLocks.add(canonicalRoute);
    live.bounceExecuting = true;
  }
  function endBounceAction(canonicalRoute: string, live: BounceLiveSession): void {
    bounceActionLocks.delete(canonicalRoute);
    live.bounceExecuting = false;
    const waiters = bounceUnlockWaiters.get(canonicalRoute);
    if (waiters) {
      bounceUnlockWaiters.delete(canonicalRoute);
      for (const wake of waiters) wake();
    }
  }
  function waitBounceActionUnlock(requestedId: string): Promise<void> {
    let id: string;
    try { id = canonicalSessionId(requestedId); } catch { return Promise.resolve(); }
    if (!bounceActionLocks.has(id)) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let waiters = bounceUnlockWaiters.get(id);
      if (!waiters) {
        waiters = new Set();
        bounceUnlockWaiters.set(id, waiters);
      }
      waiters.add(resolve);
    });
  }
  function admitHttpAction(requestedId: string, method: string): SessionOperationResponse | null {
    let id: string;
    try { id = canonicalSessionId(requestedId); } catch { return null; }
    if (method !== 'GET' && method !== 'HEAD' && bounceActionLocks.has(id)) {
      return sessionOperationResponse(noAction(409, 'A safe bulk operation is executing for this session; wait for its result.'));
    }
    return null;
  }

  return {
    createSession, createSessionWithDetails, startSessionSpawn, getSessionSpawn: spawnId => sessionSpawnOperations.get(spawnId), recordSessionLaunch,
    resumeSessionById, probeRecoveryLive, closeSession, restartSession, hibernateSession,
    closeSessionById: async (sessionId, options) => sessionOperationResponse(await closeSession(sessionId, options)),
    restartSessionById: async (sessionId, options) => sessionOperationResponse(await restartSession(sessionId, options)),
    beginBounceAction, endBounceAction, waitBounceActionUnlock, admitHttpAction,
  };
}
