// Generated from src/core/session-operations.ts; edit that source and run npm run build:core.
"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.SessionOperationError = void 0;
exports.createSessionOperations = createSessionOperations;
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const promises_1 = require("timers/promises");
const bridge_session_1 = require("./bridge-session");
const harnesses_1 = require("./harnesses");
const private_sessions_1 = require("./private-sessions");
const helper_models_1 = require("./helper-models");
const helper_values_1 = require("./helper-values");
const http_boundary_1 = require("./http-boundary");
const prime_daemon_1 = require("./prime-daemon");
const process_identity_1 = require("./process-identity");
const session_key_1 = require("./session-key");
const session_api_1 = require("./session-api");
const session_source_1 = require("./session-source");
const session_ownership_1 = require("./session-ownership");
const session_launch_1 = require("./session-launch");
const cu_agent_leases_1 = require("./cu-agent-leases");
const recoveryStore = __importStar(require("./session-recovery"));
const session_worktree_1 = require("./session-worktree");
const tmux = __importStar(require("./tmux"));
/** Wire compatibility is separate from whether a destructive action actually completed. */
function sessionOperationResponse(outcome) {
    if (outcome.kind === 'stopped') {
        return { status: 200, body: { success: true, ...outcome.replacement } };
    }
    const response = { status: outcome.status, body: { error: outcome.error } };
    if (outcome.cause instanceof cu_agent_leases_1.CuSeatBusyError) {
        response.body.code = outcome.cause.code;
        response.body.state = outcome.cause.state;
        response.body.epoch = outcome.cause.epoch;
        response.body.holder = outcome.cause.holder;
    }
    else if (outcome.cause instanceof cu_agent_leases_1.CuBrokerUnavailableError) {
        Object.assign(response.body, (0, cu_agent_leases_1.cuBrokerUnavailableResponseFields)(outcome.cause));
    }
    else if (outcome.cause instanceof cu_agent_leases_1.CuLeaseCheckingError) {
        response.body.code = outcome.cause.code;
        response.body.retryable = outcome.cause.retryable;
    }
    if (outcome.kind === 'replacement-not-ready')
        response.body.stopped = true;
    if (outcome.reportStopUncertain) {
        if (outcome.closeIntent?.preserve)
            response.body.stopUncertain = true;
    }
    else if (outcome.closeIntent) {
        response.preserveCloseIntent = outcome.closeIntent.preserve;
        response.stopped = outcome.closeIntent.stopped;
    }
    return response;
}
class SessionOperationError extends Error {
    status;
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}
exports.SessionOperationError = SessionOperationError;
function filePath(value) {
    if (typeof value !== 'string')
        throw new TypeError('Session file must be a string');
    return value;
}
function observedCwd(value) {
    if (!value)
        return undefined;
    if (typeof value !== 'string')
        throw new TypeError('Session cwd must be a string');
    return value;
}
function observedText(value) {
    if (!value)
        return undefined;
    if (typeof value !== 'string')
        throw new TypeError('Session metadata must be a string');
    return value;
}
function savedProcessAlive(value) {
    return (0, helper_values_1.record)(value) && (0, process_identity_1.processIdentityAlive)({ pid: Number(value.pid), startTime: String(value.startTime) });
}
function noAction(status, error, cause) {
    return { kind: 'no-action', status, error, cause };
}
function createSessionOperations(observations) {
    const { ownership, launch } = observations;
    const closeFlights = new Map();
    const restartFlights = new Set();
    // Canonical-file single-flight and quarantine outlive route aliases, but not a server process.
    const resumeFlights = new Map();
    const failedResumeCleanups = new Map();
    const uncertainExplicitResumes = new Map();
    const sessionSpawnOperations = new Map();
    const bounceActionLocks = new Set();
    const SESSION_SPAWN_RESULT_TTL_MS = 5 * 60 * 1000;
    function findSessionSource(sessionId) {
        return ownership.sessionSources.resolve({ route: sessionId, exact: false, live: ownership.liveSourceObservations(sessionId) });
    }
    async function rollbackFailedWorktreeLaunch(prepared, cause) {
        const rollbackError = await (0, session_worktree_1.rollbackSessionWorktree)(prepared);
        if (rollbackError) {
            const suffix = ` (worktree rollback failed for branch "${prepared.worktree.branch}" at ${prepared.worktree.path}: ${rollbackError})`;
            throw (0, http_boundary_1.carryLogSummary)(cause, new SessionOperationError((0, http_boundary_1.errorStatus)(cause, 500), `${(0, http_boundary_1.errorMessage)(cause)}${suffix}`), suffix);
        }
        throw cause;
    }
    async function createSessionWithDetails({ harness = 'pi', name, model, thinking, fastMode, cwd, target, private: privateSession = false, worktree, env }) {
        const descriptor = (0, harnesses_1.getHarness)(harness);
        if (!descriptor)
            throw new SessionOperationError(400, `Unknown harness: ${harness}`);
        if (descriptor.managed)
            throw new SessionOperationError(400, `${descriptor.label} sessions are started by pi-dish, not as new sessions.`);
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
        const prepared = worktree ? await (0, session_worktree_1.prepareSessionWorktreeForLaunch)(cwd, worktree) : undefined;
        const preparedWorktree = prepared?.worktree;
        const launchCwd = preparedWorktree ? preparedWorktree.path : cwd;
        let outcome;
        try {
            outcome = await launch.launchNewSession({ descriptor, name, model, thinking, cwd: launchCwd, target, private: privateSession, ...(env ? { env } : {}) });
        }
        catch (error) {
            if (prepared)
                await rollbackFailedWorktreeLaunch(prepared, error);
            throw error;
        }
        if (outcome.kind !== 'ready') {
            if (prepared) {
                if (outcome.kind === 'fallback-forbidden' || outcome.kind === 'fallback-permitted') {
                    await rollbackFailedWorktreeLaunch(prepared, outcome.error);
                }
                const suffix = ` (worktree kept at ${prepared.worktree.path} (branch ${prepared.worktree.branch}); launch may still be running)`;
                throw (0, http_boundary_1.carryLogSummary)(outcome.error, new SessionOperationError((0, http_boundary_1.errorStatus)(outcome.error, outcome.status), `${(0, http_boundary_1.errorMessage)(outcome.error)}${suffix}`), suffix);
            }
            throw outcome.error;
        }
        const id = outcome.id;
        // Naming and fast-mode selection happen after registration. A post-launch
        // error must not imply launch never happened.
        if (name) {
            const session = await ownership.getLiveSession(id);
            if (!session || !(0, session_ownership_1.liveSessionSupports)(session, 'rename')) {
                throw new SessionOperationError(409, `${descriptor.label} does not support naming new sessions.`);
            }
            await session.setName(name);
        }
        let appliedFastMode;
        if (fastMode && fastMode !== 'off') {
            const session = await ownership.getLiveSession(id);
            if (!(session instanceof bridge_session_1.BridgeSession) || !(0, session_ownership_1.liveSessionSupports)(session, 'fastMode')) {
                throw new SessionOperationError(409, `${descriptor.label} does not support fast mode.`);
            }
            const data = await session.setFastMode(fastMode);
            appliedFastMode = (0, helper_values_1.record)(data) ? ((0, session_api_1.decodeFastModeState)(data.fastMode) ?? null) : null;
        }
        return {
            id,
            ...(preparedWorktree ? { worktree: preparedWorktree } : {}),
            ...(appliedFastMode !== undefined ? { fastMode: appliedFastMode } : {}),
        };
    }
    async function createSession(options) {
        return (await createSessionWithDetails(options)).id;
    }
    function recordSessionLaunch(sessionId, sourceSessionId, operationId = crypto.randomUUID(), sourceBasis) {
        try {
            observations.recordLaunchProvenance(sessionId, sourceSessionId, operationId, sourceBasis);
            return operationId;
        }
        catch (error) {
            console.warn(`Failed to record session launch provenance: ${(0, http_boundary_1.errorMessage)(error)}`);
            return null;
        }
    }
    function startSessionSpawn(options) {
        const spawnId = crypto.randomUUID();
        const createdAt = Date.now();
        let operation = { status: 'starting', createdAt };
        sessionSpawnOperations.set(spawnId, operation);
        Promise.resolve()
            .then(async () => {
            // Pilot discovery shells out to the harness CLI (seconds cold), so it runs
            // after the 202; a bad selection surfaces as a spawn error.
            const descriptor = (0, harnesses_1.getHarness)(options.harness || 'pi');
            if (!descriptor)
                throw new SessionOperationError(400, `Unknown harness: ${options.harness}`);
            try {
                await launch.validateHarnessPilotSelection(descriptor, { model: options.model, thinking: options.thinking, cwd: options.cwd });
            }
            catch (error) {
                throw new SessionOperationError((0, http_boundary_1.errorStatus)(error, 500), (0, http_boundary_1.errorMessage)(error));
            }
            return createSessionWithDetails(options);
        })
            .then(({ id: sessionId, worktree, fastMode }) => {
            if (options.sourceSessionId)
                recordSessionLaunch(sessionId, options.sourceSessionId, spawnId, options.sourceBasis);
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
            if (error instanceof cu_agent_leases_1.CuSeatBusyError) {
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
            }
            else if (error instanceof cu_agent_leases_1.CuBrokerUnavailableError) {
                operation = {
                    status: 'error',
                    createdAt,
                    error: error.message,
                    httpStatus: error.status,
                    ...(0, cu_agent_leases_1.cuBrokerUnavailableResponseFields)(error),
                };
            }
            else {
                const status = (0, http_boundary_1.errorStatus)(error, 500);
                operation = {
                    status: 'error',
                    createdAt,
                    error: (0, http_boundary_1.errorMessage)(error),
                    ...(status !== 500 ? { httpStatus: status } : {}),
                };
            }
            sessionSpawnOperations.set(spawnId, operation);
        })
            .finally(() => {
            const timer = setTimeout(() => {
                if (sessionSpawnOperations.get(spawnId) === operation)
                    sessionSpawnOperations.delete(spawnId);
            }, SESSION_SPAWN_RESULT_TTL_MS);
            timer.unref();
        });
        return spawnId;
    }
    async function performSessionClose(sessionId, { beforeAction = null, keepPrimePane = false } = {}) {
        const route = (0, session_ownership_1.routeIdentity)(sessionId);
        if (!route)
            return noAction(400, 'Invalid session ID');
        const descriptor = (0, harnesses_1.getHarness)(route.harnessId);
        if (!descriptor || descriptor.closeMode === 'unsupported') {
            return noAction(409, `Closing ${descriptor?.label || route.harnessId} sessions is not supported; close the owning tmux client directly.`);
        }
        if (descriptor.closeMode === 'owned-pane') {
            let capture;
            try {
                capture = await ownership.captureOwnedPaneClose((0, session_ownership_1.routeSessionId)(route.harnessId, route.nativeSessionId), descriptor);
                // The guard's async half precedes the last synchronous ownership proof.
                const finalCheck = beforeAction ? await beforeAction() : null;
                ownership.revalidateOwnedPaneClose(capture);
                finalCheck?.();
            }
            catch (error) {
                if (error instanceof session_ownership_1.OwnershipRefusal)
                    return noAction(error.status, error.message, error);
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
                (0, bridge_session_1.pruneRegisteredSession)(registry);
                try {
                    await observations.onSessionStopped?.(routeId);
                }
                catch { }
                return { kind: 'stopped' };
            }
            catch (error) {
                return { kind: 'cleanup-failed', stopped, status: 500, error: `Failed to close the owned ${descriptor.label} pane: ${(0, http_boundary_1.errorMessage)(error)}`, cause: error };
            }
        }
        if (descriptor.closeMode === 'owned-agent') {
            let capture;
            try {
                capture = await ownership.capturePrimeClose((0, session_ownership_1.routeSessionId)(route.harnessId, route.nativeSessionId), descriptor);
            }
            catch (error) {
                if (error instanceof session_ownership_1.OwnershipRefusal)
                    return noAction(error.status, error.message, error);
                throw error;
            }
            const { sessionId: routeId, placement: spawn } = capture;
            let stopped = false;
            try {
                await capture.daemon.stop(capture.agent, () => ownership.preparePrimeClose(capture, keepPrimePane, beforeAction), { timeout: Number(process.env.PI_DISH_CLOSE_TIMEOUT_MS) || 10000 });
                stopped = true;
                // A restart keeps the spawn record: the respawn replaces it in place.
                if (keepPrimePane)
                    return { kind: 'stopped' };
                if (await ownership.checkPrimeClosePane(capture, keepPrimePane)) {
                    await tmux.killPane(spawn.socket, spawn.paneId);
                    const deadline = Date.now() + 3000;
                    while (Date.now() < deadline && await tmux.paneExists(spawn.socket, spawn.paneId))
                        await (0, promises_1.setTimeout)(100);
                    if (await tmux.paneExists(spawn.socket, spawn.paneId))
                        throw new Error(`${descriptor.label} stopped, but its client pane did not exit`);
                }
                tmux.removeSpawn(routeId, spawn);
                return { kind: 'stopped' };
            }
            catch (error) {
                if (error instanceof session_ownership_1.LifecycleInterruption)
                    throw error;
                const preserve = stopped || ((0, helper_values_1.record)(error) && error.stopRequested === true);
                const failure = {
                    status: preserve ? 500 : 409, error: `Failed to stop ${descriptor.label}: ${(0, http_boundary_1.errorMessage)(error)}`, cause: error,
                    closeIntent: { preserve, stopped },
                };
                if (stopped)
                    return { ...failure, kind: 'cleanup-failed', stopped: true };
                return preserve ? { ...failure, kind: 'stop-uncertain' } : { ...failure, kind: 'no-action' };
            }
        }
        const rpcCapture = ownership.captureRpcClose(sessionId);
        let registry = rpcCapture?.registry || ownership.getRegisteredSession(sessionId);
        let exited;
        if (rpcCapture) {
            const { rpc } = rpcCapture;
            if (beforeAction) {
                const finalCheck = await beforeAction();
                finalCheck();
            }
            rpc.kill();
            // An owned child can remain a zombie: the exit-driven flag, not kill(pid, 0), proves exit.
            exited = () => !rpc.alive;
        }
        else if (registry?.pid) {
            let proof;
            try {
                const capture = await ownership.captureLogicalClose(sessionId, registry);
                const finalCheck = beforeAction ? await beforeAction() : null;
                proof = ownership.revalidateLogicalClose(capture);
                finalCheck?.();
            }
            catch (error) {
                if (error instanceof session_ownership_1.OwnershipRefusal)
                    return noAction(error.status, error.message, error);
                throw error;
            }
            registry = proof.registry;
            const identity = proof.process;
            try {
                process.kill(Number(registry.pid), 'SIGTERM');
            }
            catch (error) {
                if (!(0, helper_values_1.record)(error) || error.code !== 'ESRCH')
                    return noAction(500, `Failed to signal pi (pid ${registry.pid}): ${(0, http_boundary_1.errorMessage)(error)}`, error);
            }
            exited = () => !(0, process_identity_1.processIdentityAlive)(identity);
        }
        else
            return noAction(404, 'Session not active');
        const timeoutMs = Number(process.env.PI_DISH_CLOSE_TIMEOUT_MS) || 10000;
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            if (exited()) {
                if (registry)
                    (0, bridge_session_1.pruneRegisteredSession)(registry);
                else
                    (0, bridge_session_1.invalidateRegistryCache)();
                return { kind: 'stopped' };
            }
            await (0, promises_1.setTimeout)(150);
        }
        return { kind: 'stop-uncertain', status: 500, error: `pi did not exit within ${Math.round(timeoutMs / 1000)}s — it may be stuck; check the process directly` };
    }
    /** Registers the close/hibernate flight so concurrent callers cannot signal twice. */
    async function withCloseFlight(id, action) {
        const flight = Promise.resolve().then(action);
        closeFlights.set(id, flight);
        try {
            return await flight;
        }
        finally {
            if (closeFlights.get(id) === flight)
                closeFlights.delete(id);
        }
    }
    async function closeSession(sessionId, { beforeAction = null } = {}) {
        const identity = (0, session_ownership_1.routeIdentity)(sessionId);
        if (!identity)
            return noAction(400, 'Invalid session ID');
        const id = (0, session_ownership_1.routeSessionId)(identity.harnessId, identity.nativeSessionId);
        if (restartFlights.has(id))
            return noAction(409, 'The session is being restarted.');
        const existing = closeFlights.get(id);
        if (existing)
            return beforeAction ? noAction(409, 'The session is already being closed.') : existing;
        return withCloseFlight(id, async () => {
            let previous;
            let result;
            // Hold HTTP prompt/steer/follow-up admission while an idle-guarded close verifies live state and stops the session.
            const lockedForGuard = !!beforeAction && !bounceActionLocks.has(id);
            if (lockedForGuard)
                bounceActionLocks.add(id);
            try {
                previous = recoveryStore.getControl(identity.harnessId, identity.nativeSessionId);
                // Only explicit close retires recovery intent, durably before effects.
                recoveryStore.patchControl(identity.harnessId, identity.nativeSessionId, { closed: true });
                result = await performSessionClose(id, { beforeAction });
                if (result.kind !== 'stopped' && !result.closeIntent?.preserve) {
                    recoveryStore.patchControl(identity.harnessId, identity.nativeSessionId, { closed: previous.closed });
                }
                return result;
            }
            catch (error) {
                if (previous) {
                    try {
                        recoveryStore.patchControl(identity.harnessId, identity.nativeSessionId, { closed: previous.closed });
                    }
                    catch (rollbackError) {
                        console.error(`Recovery close-intent rollback failed: ${(0, http_boundary_1.errorMessage)(rollbackError)}`);
                    }
                }
                if (error instanceof session_ownership_1.LifecycleInterruption) {
                    return noAction(409, error.message, error);
                }
                if (result?.kind === 'cleanup-failed') {
                    return { kind: 'cleanup-failed', stopped: result.stopped, status: 500, error: (0, http_boundary_1.errorMessage)(error), cause: error };
                }
                if (result?.kind === 'stop-uncertain') {
                    return { kind: 'stop-uncertain', status: 500, error: (0, http_boundary_1.errorMessage)(error), cause: error };
                }
                return noAction(500, (0, http_boundary_1.errorMessage)(error), error);
            }
            finally {
                if (lockedForGuard) {
                    bounceActionLocks.delete(id);
                    const waiters = bounceUnlockWaiters.get(id);
                    if (waiters) {
                        bounceUnlockWaiters.delete(id);
                        for (const wake of waiters)
                            wake();
                    }
                }
            }
        });
    }
    async function hibernateSession(sessionId, { beforeAction }) {
        const identity = (0, session_ownership_1.routeIdentity)(sessionId);
        if (!identity)
            return noAction(400, 'Invalid session ID');
        const id = (0, session_ownership_1.routeSessionId)(identity.harnessId, identity.nativeSessionId);
        if (restartFlights.has(id) || closeFlights.has(id))
            return noAction(409, 'The session is already being restarted or closed.');
        // Recovery intent is untouched: the transcript stays resumable.
        return withCloseFlight(id, () => performSessionClose(id, { beforeAction }));
    }
    /** A live Prime root for this route, from the polled daemon roster cache. */
    function primeRootFor(sessionId) {
        const identity = (0, session_ownership_1.routeIdentity)(sessionId);
        return identity?.harnessId === 'prime' ? (0, prime_daemon_1.getPrimeDaemon)().byNativeId(identity.nativeSessionId) : null;
    }
    function sessionIsActive(sessionId) {
        return !!primeRootFor(sessionId)
            || !!ownership.getRegisteredSession(sessionId) || !!ownership.getRPCSession(sessionId)?.alive;
    }
    /** A timed-out tmux placement keeps blocking another writer until its pane or process is gone. */
    function rememberUncertainPlacement(sessionFile, outcome) {
        if (outcome.kind === 'explicit-uncertain' || outcome.kind === 'detached-replacement-uncertain') {
            uncertainExplicitResumes.set(sessionFile, outcome.placement);
        }
    }
    function clearResumeQuarantines(sessionFile) {
        failedResumeCleanups.delete(sessionFile);
        uncertainExplicitResumes.delete(sessionFile);
    }
    function activeSessionClearsQuarantine(sessionId) {
        const registered = ownership.getRegisteredSession(sessionId);
        const rpc = ownership.getRPCSession(sessionId);
        const prime = primeRootFor(sessionId);
        if (!registered && !rpc?.alive && !prime)
            return false;
        const activeFile = registered?.sessionFile || rpc?.sessionFile || rpc?.state?.sessionFile || prime?.sessionFile;
        if (activeFile) {
            try {
                clearResumeQuarantines(fs.realpathSync(filePath(activeFile)));
            }
            catch { }
        }
        return true;
    }
    function assertNoConflictingWriter(sessionId, sessionFile) {
        if (restartFlights.has(sessionId))
            throw new SessionOperationError(409, 'The session is being restarted; refusing another writer.');
        for (const entry of (0, bridge_session_1.listRegisteredSessions)()) {
            const identity = (0, session_ownership_1.registryIdentity)(entry);
            const sameId = identity && (0, session_ownership_1.routeSessionId)(identity.harnessId, identity.nativeSessionId) === sessionId;
            let sameFile = false;
            try {
                sameFile = !!entry.sessionFile && fs.realpathSync(filePath(entry.sessionFile)) === sessionFile;
            }
            catch { }
            if (sameId || sameFile)
                throw new SessionOperationError(409, 'A live or conflicting bridge claims this transcript; refusing to start another writer.');
        }
        const identity = (0, session_ownership_1.routeIdentity)(sessionId);
        if (!identity)
            return;
        if ((0, harnesses_1.getHarness)(identity.harnessId)?.liveTransport === 'prime-daemon') {
            for (const root of (0, prime_daemon_1.getPrimeDaemon)().list()) {
                if ((0, session_ownership_1.routeSessionId)('prime', root.nativeSessionId) === sessionId || (0, session_ownership_1.sameTranscriptFile)(root.sessionFile, sessionFile)) {
                    throw new SessionOperationError(409, 'A live Prime agent claims this transcript; refusing to start another writer.');
                }
            }
        }
        const boot = recoveryStore.bootId();
        const control = recoveryStore.getControl(identity.harnessId, identity.nativeSessionId);
        const launch = control.attempt?.launch;
        const savedLaunch = (0, helper_values_1.record)(launch) ? launch : null;
        if (savedLaunch && (!boot || !savedLaunch.bootId || savedLaunch.bootId === boot)
            && (savedLaunch.uncertain || savedProcessAlive(savedLaunch))) {
            throw new SessionOperationError(409, 'A previous recovery launch may still own this transcript; refusing another writer.');
        }
        const observation = recoveryStore.readRecord(identity.harnessId, identity.nativeSessionId);
        if (observation && (!boot || !observation.bootId || observation.bootId === boot)
            && (0, process_identity_1.processIdentityAlive)({ pid: observation.pid, startTime: observation.startTime ?? undefined })) {
            throw new SessionOperationError(409, 'The observed process is still alive without a reachable bridge; refusing another writer.');
        }
    }
    async function resumeSessionById(requestedId, { model, target, recovery = null, expectedTmuxServer = null } = {}) {
        const requestedRoute = (0, session_ownership_1.routeIdentity)(requestedId);
        if (requestedRoute && restartFlights.has((0, session_ownership_1.routeSessionId)(requestedRoute.harnessId, requestedRoute.nativeSessionId))) {
            throw new SessionOperationError(409, 'The session is being restarted; no second writer was launched.');
        }
        if (model !== undefined && (typeof model !== 'string' || !model.trim())) {
            throw new SessionOperationError(400, 'Model must be a non-empty string');
        }
        (0, bridge_session_1.invalidateRegistryCache)();
        // A successful owner lookup already requires a string route; preserve its original alias bytes.
        if (activeSessionClearsQuarantine(requestedId) && typeof requestedId === 'string')
            return { success: true, id: requestedId, alreadyActive: true };
        const sessionSource = recovery ? (0, session_ownership_1.validateRecoveryRecord)(recovery) : findSessionSource(requestedId);
        if (!sessionSource)
            throw new SessionOperationError(404, 'Session file not found');
        const descriptor = (0, harnesses_1.getHarness)(sessionSource.harnessId);
        if (!descriptor)
            throw new TypeError('Unknown harness descriptor');
        if (model && descriptor.id !== 'omp' && !recovery) {
            throw new SessionOperationError(400, 'Resume model overrides are currently supported only for Oh My Pi sessions.');
        }
        let sessionFile;
        let sessionDir;
        // Privacy is decided on the path as found, before canonicalizing it; the canonical path names the writer.
        try {
            ({ file: sessionFile, sessionDir } = (0, private_sessions_1.resumeTarget)(descriptor, sessionSource.file, Object.values(harnesses_1.registry)));
        }
        catch {
            throw new SessionOperationError(404, 'Session file not found');
        }
        const sessionId = (0, session_ownership_1.routeSessionId)(sessionSource.harnessId, sessionSource.nativeSessionId);
        if (restartFlights.has(sessionId))
            throw new SessionOperationError(409, 'The session is being restarted.');
        const existingFlight = resumeFlights.get(sessionFile);
        if (existingFlight) {
            const result = await existingFlight;
            (0, bridge_session_1.invalidateRegistryCache)();
            if (!sessionIsActive(result.id))
                throw new SessionOperationError(500, 'The concurrent resume completed, but the session is no longer active');
            return { success: true, id: result.id, alreadyActive: true, sharedResume: true };
        }
        const flight = Promise.resolve().then(async () => {
            (0, bridge_session_1.invalidateRegistryCache)();
            if (activeSessionClearsQuarantine(sessionId))
                return { success: true, id: sessionId, alreadyActive: true };
            assertNoConflictingWriter(sessionId, sessionFile);
            if (ownership.liveSubsessionCandidates(observations.getActiveSessions()).some(candidate => candidate.routeId === sessionId)) {
                throw new SessionOperationError(409, 'This session is a subagent still loaded in its parent session; its parent owns the transcript. Close or finish the parent session before resuming it.');
            }
            const uncertainExplicit = uncertainExplicitResumes.get(sessionFile);
            if (uncertainExplicit) {
                const state = await tmux.paneProcessState(uncertainExplicit.socket, uncertainExplicit.paneId, { knownProcesses: uncertainExplicit.knownProcesses });
                if (!uncertainExplicit.detachedWorker && !state.paneExists && !state.knownProcesses.length) {
                    if (uncertainExplicitResumes.get(sessionFile) === uncertainExplicit)
                        uncertainExplicitResumes.delete(sessionFile);
                }
                else {
                    uncertainExplicitResumes.set(sessionFile, { ...uncertainExplicit, knownProcesses: state.knownProcesses });
                    (0, bridge_session_1.invalidateRegistryCache)();
                    if (activeSessionClearsQuarantine(sessionId))
                        return { success: true, id: sessionId, alreadyActive: true };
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
                const sameServer = !!expectedServer && (0, session_ownership_1.sameProcessIdentity)(currentServer, expectedServer);
                const currentPane = sameServer && expectedPane
                    ? await tmux.paneProcessIdentity(failedCleanup.socket, failedCleanup.paneId)
                    : null;
                const samePane = sameServer && !!expectedPane && (0, session_ownership_1.sameProcessIdentity)(currentPane, expectedPane);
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
                        if (failedResumeCleanups.get(sessionFile) === failedCleanup)
                            failedResumeCleanups.delete(sessionFile);
                        (0, bridge_session_1.invalidateRegistryCache)();
                    }
                    catch (cleanupError) {
                        const remaining = (0, session_launch_1.cleanupProcesses)(cleanupError);
                        if (remaining)
                            failedResumeCleanups.set(sessionFile, { ...failedCleanup, knownProcesses: remaining });
                        throw new SessionOperationError(500, `Previous hidden tmux cleanup is still incomplete; refusing to resume another process against this session file: ${(0, http_boundary_1.errorMessage)(cleanupError)}`);
                    }
                }
                else {
                    // Never kill a pane whose original server + pane birth cannot both be proved.
                    // Observe/wait only on saved writer births and keep quarantine when in doubt.
                    const liveSaved = () => failedCleanup.knownProcesses.filter(process_identity_1.processIdentityAlive);
                    const deadline = Date.now() + failedCleanup.timeout;
                    while (liveSaved().length && Date.now() < deadline) {
                        await (0, promises_1.setTimeout)(100);
                    }
                    const remaining = liveSaved();
                    if (remaining.length) {
                        failedResumeCleanups.set(sessionFile, { ...failedCleanup, knownProcesses: remaining });
                        const ids = remaining.map(proc => `${proc.pid}@${proc.startTime}`).join(', ');
                        throw new SessionOperationError(500, `Previous hidden tmux cleanup is still incomplete; refusing to resume another process against this session file (processes still alive: ${ids})`);
                    }
                    const paneStillExists = sameServer ? await tmux.paneExists(failedCleanup.socket, failedCleanup.paneId) : true;
                    if (sameServer && !paneStillExists && failedCleanup.knownProcesses.length > 0) {
                        if (failedResumeCleanups.get(sessionFile) === failedCleanup)
                            failedResumeCleanups.delete(sessionFile);
                        (0, bridge_session_1.invalidateRegistryCache)();
                    }
                    else {
                        throw new SessionOperationError(500, `Previous hidden tmux cleanup is still incomplete; refusing to kill unverified pane (${failedCleanup.paneId}) or launch another writer against this session file.`);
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
            (0, bridge_session_1.invalidateRegistryCache)();
            if (activeSessionClearsQuarantine(sessionId))
                return { success: true, id: sessionId, alreadyActive: true };
            assertNoConflictingWriter(sessionId, sessionFile);
            if (expectedTmuxServer) {
                const currentServer = await tmux.serverIdentity(tmux.headlessTmuxSocket());
                if (!(0, session_ownership_1.sameProcessIdentity)(currentServer, expectedTmuxServer)) {
                    throw new tmux.TmuxServerLostError(`expected tmux server pid ${expectedTmuxServer.pid} is no longer running`, true);
                }
            }
            let previousLaunch;
            if (recovery) {
                (0, session_ownership_1.validateRecoveryRecord)(recovery);
                const control = recoveryStore.getControl(recovery.harnessId, recovery.nativeSessionId);
                if (control.closed || control.excluded)
                    throw new SessionOperationError(409, 'Recovery was closed or excluded before launch.');
                previousLaunch = control.attempt?.launch;
                recoveryStore.patchControl(recovery.harnessId, recovery.nativeSessionId, {
                    attempt: { ...control.attempt, launch: { bootId: recoveryStore.bootId(), uncertain: true } },
                });
            }
            // R/L is asymmetric: close never checks this file flight, and an already-active R may return above.
            const rollbackRecoveryLaunch = () => {
                if (!recovery)
                    return;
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
                    if (outcome.error.beforeSpawn)
                        rollbackRecoveryLaunch();
                    throw outcome.error;
                }
                if (outcome.error instanceof cu_agent_leases_1.CuSeatBusyError || outcome.error instanceof cu_agent_leases_1.CuBrokerUnavailableError) {
                    rollbackRecoveryLaunch();
                    throw outcome.error;
                }
                if (outcome.kind === 'cleanup-incomplete')
                    failedResumeCleanups.set(sessionFile, outcome.cleanup);
                else if (target?.type === 'tmux')
                    rememberUncertainPlacement(sessionFile, outcome);
                throw outcome.error;
            }
            if (outcome.id !== sessionId)
                throw new SessionOperationError(409, 'The resumed harness registered a different session identity; inspect the running process.');
            if (!recovery)
                recoveryStore.patchControl(descriptor.id, sessionSource.nativeSessionId, { closed: false });
            return { success: true, id: outcome.id };
        });
        resumeFlights.set(sessionFile, flight);
        try {
            return await flight;
        }
        finally {
            if (resumeFlights.get(sessionFile) === flight)
                resumeFlights.delete(sessionFile);
        }
    }
    async function probeRecoveryLive(record) {
        const id = (0, session_ownership_1.recoveryRouteId)(record);
        (0, bridge_session_1.invalidateRegistryCache)();
        const session = await ownership.getLiveSession(id);
        if (!session) {
            assertNoConflictingWriter(id, record.sessionFile);
            return null;
        }
        const file = session.sessionFile || (session instanceof bridge_session_1.BridgeSession ? undefined : session.state?.sessionFile)
            || ownership.getRegisteredSession(id)?.sessionFile;
        if (!file || fs.realpathSync(filePath(file)) !== fs.realpathSync(record.sessionFile)) {
            throw new SessionOperationError(409, 'The live session claims a different transcript; historical recovery is refused.');
        }
        if (session instanceof bridge_session_1.BridgeSession)
            await session.waitForHello({ timeout: 2000 });
        return session;
    }
    async function restartSession(requestedId, { beforeAction = null } = {}) {
        const route = (0, session_ownership_1.routeIdentity)(requestedId);
        if (!route)
            return noAction(400, 'Invalid session ID');
        const sessionId = (0, session_ownership_1.routeSessionId)(route.harnessId, route.nativeSessionId);
        const descriptor = (0, harnesses_1.getHarness)(route.harnessId);
        if (!descriptor || descriptor.closeMode === 'unsupported')
            return noAction(409, `${descriptor?.label || route.harnessId} does not support agent restart.`);
        if (restartFlights.has(sessionId) || closeFlights.has(sessionId))
            return noAction(409, 'The session is already being restarted or closed.');
        const activeFile = ownership.getRPCSession(sessionId)?.sessionFile
            || ownership.getRegisteredSession(sessionId)?.sessionFile;
        if (activeFile) {
            try {
                if (resumeFlights.has(fs.realpathSync(filePath(activeFile))))
                    return noAction(409, 'The session is still being resumed.');
            }
            catch { }
        }
        restartFlights.add(sessionId);
        try {
            const rpc = ownership.getRPCSession(sessionId);
            if (rpc?.alive) {
                const sourceFile = rpc.sessionFile || rpc.state?.sessionFile;
                let sessionFile;
                let sessionDir;
                try {
                    ({ file: sessionFile, sessionDir } = (0, private_sessions_1.resumeTarget)(descriptor, filePath(sourceFile), Object.values(harnesses_1.registry)));
                }
                catch {
                    return noAction(409, 'The active RPC session has no resumable session file.');
                }
                const cwd = rpc.cwd && fs.existsSync(rpc.cwd) ? rpc.cwd : process.env.HOME;
                // A restart never retires recovery intent and must retain its original backend.
                const closed = await performSessionClose(sessionId, { beforeAction });
                if (closed.kind !== 'stopped')
                    return closed;
                try {
                    const replacement = await launch.resumeRpcSession({ sessionFile, sessionDir, cwd });
                    if (replacement.kind !== 'ready')
                        throw replacement.error;
                    return { kind: 'stopped', replacement: { id: replacement.id, placement: 'rpc' } };
                }
                catch (error) {
                    console.error('Failed to restart RPC session:', error);
                    return { kind: 'replacement-not-ready', stopped: true, status: 500, error: `The agent stopped, but its RPC replacement failed to start: ${(0, http_boundary_1.errorMessage)(error)}`, cause: error };
                }
            }
            let restartCapture;
            try {
                restartCapture = await ownership.capturePaneRestart(sessionId, descriptor);
            }
            catch (error) {
                if (error instanceof session_ownership_1.OwnershipRefusal)
                    return noAction(error.status, error.message, error);
                throw error;
            }
            const spawn = restartCapture.placement;
            let registry = restartCapture.kind === 'pane-restart' ? restartCapture.registry : null;
            let sessionFile;
            let sessionDir = null;
            let cwd;
            let resumeModel;
            let windowName;
            if (restartCapture.kind === 'prime-restart') {
                sessionFile = restartCapture.sessionFile;
                const agentCwd = restartCapture.summary.cwd;
                cwd = agentCwd && fs.existsSync(agentCwd) ? agentCwd : process.env.HOME;
                resumeModel = (0, helper_models_1.formatModelRef)(restartCapture.summary.model) || undefined;
                windowName = restartCapture.summary.sessionName;
            }
            else {
                const bridgeRegistry = restartCapture.registry;
                let sessionSource;
                try {
                    sessionSource = bridgeRegistry.sessionFile
                        ? (0, session_source_1.sourceForIdentity)(route.harnessId, route.nativeSessionId, filePath(bridgeRegistry.sessionFile))
                        : findSessionSource(sessionId);
                }
                catch { }
                try {
                    ({ file: sessionFile, sessionDir } = (0, private_sessions_1.resumeTarget)(descriptor, filePath(sessionSource?.file || bridgeRegistry.sessionFile), Object.values(harnesses_1.registry)));
                }
                catch {
                    return noAction(409, 'The active agent has no resumable session file.');
                }
                cwd = observedCwd(observations.readSessionCwd((0, session_source_1.sourceForIdentity)(route.harnessId, route.nativeSessionId, sessionFile)));
                if (!cwd || !fs.existsSync(cwd))
                    cwd = process.env.HOME;
                resumeModel = observedText(bridgeRegistry.model) || undefined;
                windowName = observedText(bridgeRegistry.name) || null;
                registry = bridgeRegistry;
            }
            if (restartCapture.kind === 'pane-restart') {
                try {
                    const proved = await ownership.preparePaneRestart(restartCapture);
                    registry = ownership.revalidatePaneRestart(restartCapture, proved);
                }
                catch (error) {
                    if (error instanceof session_ownership_1.OwnershipRefusal)
                        return noAction(error.status, error.message, error);
                    throw error;
                }
            }
            // Refuse restart while startup reconciliation is still checking this session's CU lease;
            // never fall through to a destructive fresh restart while status is 'checking'.
            if (restartCapture.kind === 'pane-restart' && descriptor.id === 'omp' && observations.cuIsChecking?.(sessionId)) {
                const err = new cu_agent_leases_1.CuLeaseCheckingError();
                return noAction(err.status, err.message, err);
            }
            // Probe CU capabilities ONCE before touching the pane (P1-1 & P1-4).
            // - Slice 2b (`bind_transfer`) with an authenticated active/displaced lease:
            //   transfer the lease atomically in place across `tmux respawn-pane -k`.
            // - Old Slice-2 broker (no `bind_transfer`) or non-transferable session (e.g. `access_lost`):
            //   stop old pane, release/cancel lease, and run a fresh acquire+claim+bind launch.
            let cuCaps = { slice2: false, bindTransfer: false, ownerMatch: false, leaseRenew: false };
            if (restartCapture.kind === 'pane-restart' && descriptor.id === 'omp') {
                if (observations.cuCheckCapabilities) {
                    try {
                        cuCaps = await observations.cuCheckCapabilities();
                    }
                    catch (error) {
                        return noAction((0, http_boundary_1.errorStatus)(error, 503), `The agent was not restarted: ${(0, http_boundary_1.errorMessage)(error)}`, error);
                    }
                }
                else if (observations.cuCheckSlice2) {
                    try {
                        cuCaps = { slice2: await observations.cuCheckSlice2(), bindTransfer: false, ownerMatch: false, leaseRenew: false };
                    }
                    catch (error) {
                        return noAction((0, http_boundary_1.errorStatus)(error, 503), `The agent was not restarted: ${(0, http_boundary_1.errorMessage)(error)}`, error);
                    }
                }
                if (observations.cuIsChecking?.(sessionId)) {
                    const err = new cu_agent_leases_1.CuLeaseCheckingError();
                    return noAction(err.status, err.message, err);
                }
            }
            let workerStopped = false;
            const runFreshCuRestart = async () => {
                if (observations.cuIsChecking?.(sessionId)) {
                    const err = new cu_agent_leases_1.CuLeaseCheckingError();
                    return noAction(err.status, err.message, err);
                }
                const isHeadless = path.resolve(spawn.socket) === path.resolve(tmux.headlessTmuxSocket());
                const prevLocation = isHeadless ? null : await tmux.paneLocation(spawn.socket, spawn.paneId).catch(() => null);
                const stopped = await performSessionClose(sessionId, { beforeAction });
                if (stopped.kind !== 'stopped')
                    return stopped;
                workerStopped = true;
                let launchTarget = null;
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
                    if (outcome.kind === 'cleanup-incomplete')
                        failedResumeCleanups.set(sessionFile, outcome.cleanup);
                    else
                        rememberUncertainPlacement(sessionFile, outcome);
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
                    const pane = (0, helper_values_1.record)(spawn.paneProcess) ? spawn.paneProcess : null;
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
                    if (outcome.error instanceof cu_agent_leases_1.CuTransferUnavailableError) {
                        // Lease became non-transferable before touching the pane; fall back to fresh CU restart
                        // unless reconcile is checking.
                        return await runFreshCuRestart();
                    }
                    if (outcome.kind === 'cleanup-incomplete')
                        failedResumeCleanups.set(sessionFile, outcome.cleanup);
                    else
                        rememberUncertainPlacement(sessionFile, outcome);
                    throw outcome.error;
                }
                if (cuCaps.slice2) {
                    return await runFreshCuRestart();
                }
                let beforeRespawn = beforeAction;
                if (restartCapture.kind === 'prime-restart') {
                    const stopped = await performSessionClose(sessionId, {
                        keepPrimePane: true,
                        beforeAction: () => ownership.preparePrimeRestartStop(restartCapture, beforeAction),
                    });
                    if (stopped.kind !== 'stopped')
                        return { ...stopped, reportStopUncertain: true };
                    workerStopped = true;
                    beforeRespawn = () => ownership.preparePrimeReplacement(restartCapture, sessionFile);
                }
                const pane = (0, helper_values_1.record)(spawn.paneProcess) ? spawn.paneProcess : null;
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
                    if (outcome.kind === 'cleanup-incomplete')
                        failedResumeCleanups.set(sessionFile, outcome.cleanup);
                    else
                        rememberUncertainPlacement(sessionFile, outcome);
                    throw outcome.error;
                }
                return { kind: 'stopped', replacement: { id: outcome.id, placement: 'tmux', paneId: spawn.paneId } };
            }
            catch (error) {
                if (error instanceof session_ownership_1.LifecycleInterruption)
                    throw error;
                console.error('Failed to restart tmux session:', error);
                const currentPaneProcess = await tmux.paneProcessIdentity(spawn.socket, spawn.paneId);
                const replaced = workerStopped || !(0, session_ownership_1.sameProcessIdentity)(currentPaneProcess, spawn.paneProcess);
                if (replaced)
                    return {
                        kind: 'replacement-not-ready', stopped: true, status: (0, http_boundary_1.errorStatus)(error, 500),
                        error: `The agent stopped, but its replacement failed to become ready: ${(0, http_boundary_1.errorMessage)(error)}`, cause: error,
                    };
                return noAction((0, http_boundary_1.errorStatus)(error, 500), `The agent was not restarted: ${(0, http_boundary_1.errorMessage)(error)}`, error);
            }
        }
        finally {
            restartFlights.delete(sessionId);
        }
    }
    const bounceUnlockWaiters = new Map();
    function beginBounceAction(canonicalRoute, live) {
        bounceActionLocks.add(canonicalRoute);
        live.bounceExecuting = true;
    }
    function endBounceAction(canonicalRoute, live) {
        bounceActionLocks.delete(canonicalRoute);
        live.bounceExecuting = false;
        const waiters = bounceUnlockWaiters.get(canonicalRoute);
        if (waiters) {
            bounceUnlockWaiters.delete(canonicalRoute);
            for (const wake of waiters)
                wake();
        }
    }
    function waitBounceActionUnlock(requestedId) {
        let id;
        try {
            id = (0, session_key_1.canonicalSessionId)(requestedId);
        }
        catch {
            return Promise.resolve();
        }
        if (!bounceActionLocks.has(id))
            return Promise.resolve();
        return new Promise((resolve) => {
            let waiters = bounceUnlockWaiters.get(id);
            if (!waiters) {
                waiters = new Set();
                bounceUnlockWaiters.set(id, waiters);
            }
            waiters.add(resolve);
        });
    }
    function admitHttpAction(requestedId, method) {
        let id;
        try {
            id = (0, session_key_1.canonicalSessionId)(requestedId);
        }
        catch {
            return null;
        }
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
