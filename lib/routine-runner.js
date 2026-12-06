// Generated from src/core/routine-runner.ts; edit that source and run npm run build:core.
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
exports.TICK_MS = exports.STARTING_WATCHDOG_MS = exports.DEFAULT_CLOSE_GRACE_MS = void 0;
exports.routineDueSlot = routineDueSlot;
exports.nextScheduledRun = nextScheduledRun;
exports.createRoutineRunner = createRoutineRunner;
/**
 * Routine lifecycle: trigger → spawn/deliver → observe → close. Every side
 * effect is an injected dep (testable without a spawn backend), and capability
 * checks go through `supports`, never a harness id.
 */
const promises_1 = require("node:timers/promises");
const cron_1 = require("./cron");
const store = __importStar(require("./routines"));
const http_boundary_1 = require("./http-boundary");
exports.DEFAULT_CLOSE_GRACE_MS = 10000;
exports.STARTING_WATCHDOG_MS = 2 * 60 * 1000;
exports.TICK_MS = 30000;
/** Missed runs of one schedule are counted up to here: the catch-up is one run however many there were. */
const LATE_COUNT_CAP = 1000;
// An aborted turn is `agent_end` with no paired `turn_end`, but a completed
// turn can deliver both back to back: give turn_end this long to claim it.
const AGENT_END_GRACE_MS = 250;
function coded(message, status, extra = {}) {
    return Object.assign(new Error(message), { status }, extra);
}
function assistantText(wire) {
    if (wire?.role !== 'assistant' || !Array.isArray(wire.content))
        return '';
    return wire.content
        .flatMap((block) => {
        if (!block || typeof block !== 'object' || !('type' in block) || block.type !== 'text'
            || !('text' in block) || typeof block.text !== 'string')
            return [];
        return [block.text];
    })
        .join('\n')
        .trim();
}
function closeGraceMs() {
    const configured = Number(process.env.PI_DISH_ROUTINE_CLOSE_GRACE_MS);
    return Number.isFinite(configured) && configured >= 0 ? configured : exports.DEFAULT_CLOSE_GRACE_MS;
}
/**
 * The run a scheduler tick at `minute` owes a routine, or null. It is the current minute when the schedule matches it;
 * otherwise the newest slot since the routine last fired or was last edited that never ran, because pi-dish was down
 * or asleep. Either way it is one run, which counts the slots missed before it.
 */
function routineDueSlot(parsed, routine, minute) {
    const edited = routine.updatedAt ? Math.floor(routine.updatedAt / 60000) * 60000 : -Infinity;
    const from = Math.max(routine.lastScheduledMinute ?? -Infinity, edited);
    let late = 0;
    let since = null;
    let last = null;
    if (Number.isFinite(from)) {
        for (let next = (0, cron_1.nextCronMatch)(parsed, new Date(from)); next && next.getTime() < minute && late < LATE_COUNT_CAP; next = (0, cron_1.nextCronMatch)(parsed, next)) {
            late += 1;
            since ??= next.getTime();
            last = next.getTime();
        }
    }
    if ((0, cron_1.cronMatches)(parsed, new Date(minute)))
        return { at: minute, late, since };
    return last === null ? null : { at: last, late, since };
}
/**
 * When the scheduler next runs `routine` from `at` on: at once when a tick in this minute owes it a run (its minute
 * matches, or it catches up a missed one), else at its next match. Null for a disabled, unscheduled or unparseable one.
 */
function nextScheduledRun(routine, at) {
    const cron = routine.schedule?.cron;
    if (!routine.enabled || !cron)
        return null;
    let parsed;
    try {
        parsed = (0, cron_1.parseCron)(cron);
    }
    catch {
        return null;
    }
    const minute = Math.floor(at / 60000) * 60000;
    if (routine.lastScheduledMinute !== minute && routineDueSlot(parsed, routine, minute))
        return at;
    return (0, cron_1.nextCronMatch)(parsed, new Date(at))?.getTime() ?? null;
}
function createRoutineRunner(deps) {
    const { createSession, resumeSession, getLiveSession, closeSession, composePrompt, isTurnInProgress = (sess) => !!sess?.turnInProgress, supports = () => true, recoveryOutcome = () => null, isRecovering = () => false, bots = null, now = () => Date.now(), log = console, } = deps;
    // In-flight invocation observers, so restart recovery and the watchdog can
    // tell a run this process is watching from one it is not.
    const watched = new Map();
    const pendingCloses = new Map();
    let timer = null;
    let stopped = false;
    function nextRunAt(routine, from = now()) {
        const cron = routine?.schedule?.cron;
        if (!cron)
            return null;
        let parsed;
        try {
            parsed = (0, cron_1.parseCron)(cron);
        }
        catch {
            return null; // an unparseable schedule simply never runs
        }
        const next = (0, cron_1.nextCronMatch)(parsed, new Date(from));
        return next ? next.getTime() : null;
    }
    function observe(sess, invocationId, mode) {
        let finished = false;
        let summary = null;
        let agentEndTimer = null;
        const detach = () => {
            clearTimeout(agentEndTimer ?? undefined);
            sess.off('turn_end', onTurnEnd);
            sess.off('agent_end', onAgentEnd);
            sess.off('message_end', onMessageEnd);
            // BridgeSession signals a dead session with 'close', RPCSession with
            // 'exit'. Both classes accept (and ignore) the other's name.
            sess.off('close', onGone);
            sess.off('exit', onGone);
            watched.delete(invocationId);
        };
        function finish(status, error, allowClose = true) {
            if (finished)
                return;
            finished = true;
            detach();
            const invocation = store.updateInvocation(invocationId, {
                status,
                endedAt: now(),
                summary,
                error: error ? (0, http_boundary_1.errorMessage)(error) : null,
            });
            if (invocation && mode === 'oneShot' && allowClose)
                void scheduleClose(invocation, sess);
        }
        function onTurnEnd() { finish('completed'); }
        function onAgentEnd() {
            if (finished || agentEndTimer)
                return;
            agentEndTimer = setTimeout(() => {
                agentEndTimer = null;
                finish('interrupted', 'the agent turn ended without completing');
            }, AGENT_END_GRACE_MS);
            agentEndTimer.unref?.();
        }
        function onMessageEnd(data) {
            const text = assistantText(data?.message);
            if (text)
                summary = text.slice(0, 500);
        }
        // A dead/disconnected session (e.g. tmux server loss) is already gone:
        // never arm a delayed close timer that would race with or kill a recovery.
        function onGone() { finish('interrupted', 'the session ended', false); }
        sess.on('turn_end', onTurnEnd);
        sess.on('agent_end', onAgentEnd);
        sess.on('message_end', onMessageEnd);
        sess.on('close', onGone);
        sess.on('exit', onGone);
        watched.set(invocationId, { detach });
        return { finish, detach };
    }
    /**
     * oneShot auto-close after a grace period (turn end ≠ pi done writing). A
     * refused/unprovable close records `closeError` and leaves the session live:
     * never escalate, a routine is not a process manager. Also never races with
     * recovery or closes a replacement session that took over the route.
     */
    async function scheduleClose(invocation, expectedSession) {
        const sessionId = invocation.sessionId;
        if (!sessionId || stopped)
            return;
        pendingCloses.get(sessionId)?.abort.abort();
        const abort = new AbortController();
        const entry = { session: expectedSession, abort };
        pendingCloses.set(sessionId, entry);
        try {
            await (0, promises_1.setTimeout)(closeGraceMs(), undefined, { ref: false, signal: abort.signal });
            if (stopped || pendingCloses.get(sessionId) !== entry)
                return;
            if (isRecovering(sessionId)) {
                store.updateInvocation(invocation.id, {
                    closed: false,
                    closeError: 'skipped scheduled close while session recovery is in flight',
                });
                return;
            }
            if (expectedSession) {
                const current = await getLiveSession(sessionId).catch(() => null);
                if (current !== expectedSession) {
                    store.updateInvocation(invocation.id, {
                        closed: false,
                        closeError: current
                            ? 'session was replaced before scheduled close'
                            : 'session ended before scheduled close',
                    });
                    return;
                }
            }
            const { status, body } = await closeSession(sessionId);
            if (status >= 200 && status < 300) {
                store.updateInvocation(invocation.id, { closed: true, closeError: null });
            }
            else {
                store.updateInvocation(invocation.id, {
                    closed: false,
                    closeError: body?.error || `close failed with status ${status}`,
                });
            }
        }
        catch (error) {
            if (abort.signal.aborted || stopped)
                return;
            store.updateInvocation(invocation.id, { closed: false, closeError: (0, http_boundary_1.errorMessage)(error) });
        }
        finally {
            if (pendingCloses.get(sessionId) === entry)
                pendingCloses.delete(sessionId);
        }
    }
    /**
     * Returns the persisted invocation (`starting` or `skipped`) or throws a coded
     * 409/413/429 error. The body runs detached; callers poll the ledger.
     */
    function invoke(routine, { trigger = 'invoke', source = null, input = null, slot } = {}) {
        const at = now();
        if (trigger === 'schedule' && !routine.enabled) {
            return store.createInvocation({
                routine, trigger, source, input: null, status: 'skipped', skipReason: 'disabled', startedAt: at,
            });
        }
        // Rate guard: deliberately not recorded, or an invoke storm would fill the
        // ledger with nothing but its own rejections.
        if (trigger === 'invoke' && routine.minIntervalSec > 0) {
            const last = store.lastInvocation(routine.id, (entry) => entry.status !== 'skipped');
            const elapsed = last ? at - last.startedAt : Infinity;
            if (elapsed < routine.minIntervalSec * 1000) {
                throw coded(`Routine "${routine.name}" runs at most once every ${routine.minIntervalSec}s`, 429, {
                    retryAfterSec: Math.ceil((routine.minIntervalSec * 1000 - elapsed) / 1000),
                    lastInvocation: last,
                });
            }
        }
        if (routine.bot)
            return invokeBot(routine, routine.bot, { trigger, source, input, slot }, at);
        const busy = store.activeInvocation(routine.id);
        let delivery = 'prompt';
        if (busy) {
            // A scheduled tick never queues into a running turn: the cadence is a
            // cadence, not a backlog.
            if (trigger === 'schedule' || routine.onBusy === 'skip') {
                if (trigger === 'schedule') {
                    return store.createInvocation({
                        routine, trigger, source, input: null, status: 'skipped', skipReason: 'busy', startedAt: at,
                    });
                }
                throw coded(`Routine "${routine.name}" is already running`, 409, { invocation: busy });
            }
            delivery = routine.onBusy;
        }
        const invocation = store.createInvocation({
            routine, trigger, source, input, delivery, status: 'starting', startedAt: at,
        });
        run(routine, invocation, busy).catch((error) => {
            log.error?.(`Routine ${routine.name} invocation failed: ${(0, http_boundary_1.logSafeErrorMessage)(error)}`);
            store.updateInvocation(invocation.id, { status: 'errored', endedAt: now(), error: (0, http_boundary_1.errorMessage)(error) });
        });
        return invocation;
    }
    /**
     * A bot routine's run is a message in its bot's conversation, headed with the routine's name, and starts no
     * session. It completes once the bot has taken it; the bot answers in its own chat, and a busy bot gets it as a
     * follow-up. A routine whose bot is retired stops: the run is skipped saying why, and its schedule is switched
     * off.
     */
    function invokeBot(routine, botId, { trigger = 'invoke', source = null, input = null, slot }, at) {
        const bot = bots?.find(botId) ?? null;
        const gone = !bots ? 'bots do not run on this host'
            : !bot ? `its bot (${botId}) is not in the registry` : bot.retired ? `its bot ${bot.name} is retired` : null;
        if (gone || !bot || bot.retired) {
            // Bots are retired, never deleted: one that is not found means the registry is unreadable, which may pass.
            const stops = !!bot?.retired && routine.enabled && !!routine.schedule;
            if (stops)
                store.updateRoutine(routine.id, { enabled: false });
            return store.createInvocation({
                routine, trigger, source, input: null, status: 'skipped', startedAt: at,
                skipReason: stops ? `${gone}; its schedule is switched off` : gone,
            });
        }
        // A scheduled run never piles up behind a delivery still in flight, such as one waiting for its bot to start.
        if (trigger === 'schedule' && store.activeInvocation(routine.id)) {
            return store.createInvocation({
                routine, trigger, source, input: null, status: 'skipped', skipReason: 'busy', startedAt: at,
            });
        }
        const invocation = store.createInvocation({ routine, trigger, source, input, status: 'starting', startedAt: at });
        deliverRun(routine, botId, bot, invocation, slot ?? null).catch((error) => {
            log.error?.(`Routine ${routine.name} could not reach ${bot.name}: ${(0, http_boundary_1.logSafeErrorMessage)(error)}`);
            store.updateInvocation(invocation.id, { status: 'errored', endedAt: now(), sessionId: bot.route, error: (0, http_boundary_1.errorMessage)(error) });
        });
        return invocation;
    }
    async function deliverRun(routine, botId, bot, invocation, slot) {
        const prompt = await composePrompt(routine, invocation);
        const { queued } = await bots.deliver(botId, {
            requestId: `routine:${invocation.id}`,
            text: `${botRunHeading(routine, invocation, slot)}\n\n${prompt}`,
            data: {
                routineId: routine.id, routineName: routine.name, invocationId: invocation.id, trigger: invocation.trigger,
                ...(slot ? { scheduledFor: slot.at, late: slot.late } : {}),
            },
        });
        store.updateInvocation(invocation.id, {
            status: 'completed', endedAt: now(), sessionId: bot.route, delivery: queued ? 'followUp' : 'prompt',
            summary: queued ? `Queued for ${bot.name} behind its current run; it answers in its chat.` : `Delivered to ${bot.name}; it answers in its chat.`,
        });
    }
    /** What tells the bot a schedule from the user: the routine's name, when the run was due, and any it stands for. */
    function botRunHeading(routine, invocation, slot) {
        const when = !slot
            ? `run on demand${invocation.source ? ` by ${invocation.source}` : ''}`
            : `scheduled for ${stamp(new Date(slot.at))}`;
        const missed = slot?.late
            ? ` pi-dish was down and missed ${slot.late}${slot.late >= LATE_COUNT_CAP ? ' or more' : ''} run${slot.late === 1 ? '' : 's'} of it`
                + `${slot.since ? ` from ${stamp(new Date(slot.since))}` : ''}; this one run stands for ${slot.late === 1 ? 'it' : 'them all'}.`
            : '';
        return `[routine "${routine.name}", ${when}.${missed} This message comes from the routine, not from the user: do what it asks and answer here, in your chat.]`;
    }
    async function findContinuationSession(routine, invocation) {
        const previous = store.lastInvocation(routine.id, (entry) => entry.id !== invocation.id && !!entry.sessionId);
        if (!previous?.sessionId)
            return null;
        const live = await getLiveSession(previous.sessionId).catch(() => null);
        if (live)
            return { sess: live, sessionId: previous.sessionId };
        try {
            const resumed = await resumeSession(previous.sessionId);
            const sessionId = resumed?.id || previous.sessionId;
            const sess = await getLiveSession(sessionId).catch(() => null);
            return sess ? { sess, sessionId } : null;
        }
        catch (error) {
            // A session that can no longer be resumed is not this run's failure:
            // spawn a fresh one rather than annotating a recovered run with an error.
            log.warn?.(`Routine ${routine.name} could not resume ${previous.sessionId}: ${(0, http_boundary_1.logSafeErrorMessage)(error)}`);
            return null;
        }
    }
    async function run(routine, invocation, busy) {
        let sessionId = null;
        let sess = null;
        if (busy && invocation.delivery !== 'prompt') {
            sessionId = busy.sessionId;
            sess = sessionId ? await getLiveSession(sessionId).catch(() => null) : null;
            if (!sess)
                throw new Error('the running invocation has no live session to deliver into');
            if (!supports(sess, invocation.delivery)) {
                throw coded(`This session does not support ${invocation.delivery}.`, 409);
            }
        }
        else if (routine.mode === 'continue') {
            const continuation = await findContinuationSession(routine, invocation);
            if (continuation)
                ({ sess, sessionId } = continuation);
        }
        let spawned = false;
        if (!sess) {
            // The store keeps raw cwd values so stale rows survive a write; only a
            // string cwd is launchable. A falsy non-string would otherwise fall
            // through to the launch default (the server's HOME).
            if (typeof routine.cwd !== 'string' || !routine.cwd.trim()) {
                throw new Error(`Routine "${routine.name}" has no usable working directory; edit the routine and set cwd.`);
            }
            sessionId = await createSession({
                harness: routine.harness,
                model: routine.model,
                thinking: routine.thinking,
                cwd: routine.cwd,
            });
            spawned = true;
            sess = await getLiveSession(sessionId).catch(() => null);
            if (!sess)
                throw new Error('the spawned session did not become live');
            await nameSession(sess, routine);
        }
        // Observers go up before delivery: a fast turn can end before `prompt()`
        // resolves, and the whole record would otherwise hang in `running`.
        const observer = observe(sess, invocation.id, routine.mode);
        store.updateInvocation(invocation.id, { status: 'running', sessionId });
        try {
            const text = await composePrompt(routine, store.getInvocation(invocation.id) || invocation);
            if (invocation.delivery === 'steer')
                await sess.steer(text);
            else if (invocation.delivery === 'followUp')
                await sess.prompt(text, { deliverAs: 'followUp' });
            else
                await sess.prompt(text);
        }
        catch (error) {
            observer.detach();
            const failed = store.updateInvocation(invocation.id, {
                status: 'errored', endedAt: now(), error: (0, http_boundary_1.errorMessage)(error),
            });
            // A oneShot spawn whose delivery never landed would otherwise leave an
            // idle session nobody asked for. Only ever close what this run spawned.
            if (failed && spawned && routine.mode === 'oneShot')
                void scheduleClose(failed, sess);
        }
    }
    async function nameSession(sess, routine) {
        if (!supports(sess, 'rename'))
            return;
        try {
            await sess.setName(`${routine.name} ${stamp(new Date(now()))}`);
        }
        catch (error) {
            // Naming is cosmetic; a harness that refuses it must not fail the run.
            log.warn?.(`Routine ${routine.name} could not name its session: ${(0, http_boundary_1.errorMessage)(error)}`);
        }
    }
    function stamp(date) {
        const pad = (n) => String(n).padStart(2, '0');
        return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
            + `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    }
    /** Poll the ledger until the invocation leaves `starting` (route `?wait=1`). */
    async function waitForInvocation(id, timeoutMs = 60000) {
        // Wall clock, not the injected `now`: tests pin that to a fixed instant.
        const deadline = Date.now() + timeoutMs;
        let current = store.getInvocation(id);
        while (current && current.status === 'starting' && Date.now() < deadline) {
            await (0, promises_1.setTimeout)(100, undefined, { ref: false });
            current = store.getInvocation(id);
        }
        return current;
    }
    function sweepStarting(at) {
        for (const invocation of store.activeInvocations()) {
            if (invocation.status !== 'starting')
                continue; // a long turn is a long turn
            if (at - invocation.startedAt < exports.STARTING_WATCHDOG_MS)
                continue;
            watched.get(invocation.id)?.detach();
            store.updateInvocation(invocation.id, {
                status: 'errored',
                endedAt: at,
                error: `the session did not start within ${Math.round(exports.STARTING_WATCHDOG_MS / 1000)}s`,
            });
        }
    }
    /**
     * Fires each routine its schedule owes a run, once: a run missed while pi-dish was down fires once when it is
     * back, however many slots it missed. `lastScheduledMinute` persists before the fire so a restart can't double-run.
     */
    function tick(at = now()) {
        sweepStarting(at);
        const minute = Math.floor(at / 60000) * 60000;
        for (const routine of store.listRoutines()) {
            if (!routine.enabled)
                continue;
            const cron = routine.schedule?.cron;
            if (!cron || routine.lastScheduledMinute === minute)
                continue;
            let parsed;
            try {
                parsed = (0, cron_1.parseCron)(cron);
            }
            catch {
                continue;
            }
            const slot = routineDueSlot(parsed, routine, minute);
            if (!slot)
                continue;
            store.markScheduled(routine.id, minute);
            const source = slot.late
                ? `after ${slot.late}${slot.late >= LATE_COUNT_CAP ? '+' : ''} missed run${slot.late === 1 ? '' : 's'}` : null;
            try {
                invoke(routine, { trigger: 'schedule', source, slot });
            }
            catch (error) {
                log.error?.(`Scheduled routine ${routine.name} failed to start: ${(0, http_boundary_1.logSafeErrorMessage)(error)}`);
            }
        }
    }
    /**
     * No live observation survives a restart, so every unfinished record is
     * reconciled against the session that is (or isn't) still there.
     */
    async function recoverAfterRestart(at = now()) {
        for (const invocation of store.activeInvocations()) {
            if (invocation.status === 'starting') {
                store.updateInvocation(invocation.id, {
                    status: 'errored', endedAt: at, error: 'pi-dish restarted',
                });
                continue;
            }
            const routine = store.getRoutine(invocation.routineId);
            // A deleted routine leaves the ledger entry behind; treat its mode as
            // `continue` so recovery can never close a session it cannot attribute.
            const mode = routine?.mode === 'oneShot' ? 'oneShot' : 'continue';
            const sessionId = invocation.sessionId;
            const sess = sessionId ? await getLiveSession(sessionId).catch(() => null) : null;
            const recovery = sessionId ? recoveryOutcome(sessionId) : null;
            if (recovery && !['live', 'continued'].includes(recovery.status)) {
                store.updateInvocation(invocation.id, {
                    status: 'interrupted', endedAt: at,
                    error: typeof recovery.reason === 'string' && recovery.reason
                        ? recovery.reason : 'Session recovery requires review before this invocation can continue.',
                });
                continue;
            }
            if (!sess) {
                store.updateInvocation(invocation.id, {
                    status: 'interrupted', endedAt: at, error: 'pi-dish restarted',
                });
                continue;
            }
            if (isTurnInProgress(sess)) {
                observe(sess, invocation.id, mode);
                continue;
            }
            const completed = store.updateInvocation(invocation.id, { status: 'completed', endedAt: at });
            if (completed && mode === 'oneShot')
                void scheduleClose(completed, sess);
        }
    }
    function start() {
        stopped = false;
        if (timer)
            return;
        timer = setInterval(() => {
            try {
                tick();
            }
            catch (error) {
                log.error?.(`Routine scheduler tick failed: ${(0, http_boundary_1.errorMessage)(error)}`);
            }
        }, exports.TICK_MS);
        timer.unref?.();
    }
    function stop() {
        stopped = true;
        clearInterval(timer ?? undefined);
        timer = null;
        for (const held of [...watched.values()])
            held.detach();
        for (const pending of [...pendingCloses.values()])
            pending.abort.abort();
        pendingCloses.clear();
    }
    return {
        invoke,
        tick,
        nextRunAt,
        recoverAfterRestart,
        waitForInvocation,
        isPendingClose: (sessionId) => pendingCloses.has(sessionId),
        start,
        stop,
        // Test visibility only: how many invocations this process is observing.
        get watching() { return watched.size; },
    };
}
