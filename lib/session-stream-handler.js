// Generated from src/core/session-stream-handler.ts; edit that source and run npm run build:core.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createSessionStreamHandler = createSessionStreamHandler;
const fs = require("fs");
const bridge_session_1 = require("./bridge-session");
const prime_daemon_1 = require("./prime-daemon");
const harnesses_1 = require("./harnesses");
const http_boundary_1 = require("./http-boundary");
const session_key_1 = require("./session-key");
const session_discovery_1 = require("./session-discovery");
const session_ownership_1 = require("./session-ownership");
const session_read_handlers_1 = require("./session-read-handlers");
const session_files_1 = require("./session-files");
const tool_event_stream_1 = require("./tool-event-stream");
const helper_values_1 = require("./helper-values");
const stream_delta_1 = require("./stream-delta");
const reviews_1 = require("./reviews");
function extensionUIPayload(value) {
    return (0, helper_values_1.record)(value) ? value : {};
}
// Deltas carry the full message so far; coalescing keeps slow (phone) links from flooding.
const MESSAGE_UPDATE_COALESCE_MS = 50;
const SIDE_CHAT_COALESCE_MS = 100;
// Below reverse-proxy idle read timeouts (Cloudflare ~100s, nginx 60s) and mobile NAT timeouts.
const DEFAULT_HEARTBEAT_MS = 25_000;
// Bridges before pd-tzro (no `switchFirst` capability) project the destination's
// widgets and statuses just before announcing a switch; a locked reader holds them this long.
const LOCKED_UI_HOLD_MS = 250;
const PREDICTION_POLL_MS = 1000;
// omp's longest offered `composer.predictionTimeoutMs` is 60s.
const PREDICTION_WAIT_MS = 65_000;
function createSessionStreamHandler(ports) {
    const heartbeatMs = ports.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
    return async (req, res) => {
        const sessionId = req.params.id;
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.write(': connected\n\n');
        res.flush?.();
        const write = (event, data) => {
            // A stream ended mid-dispatch (retired reader) drops every later frame.
            if (res.writableEnded || res.destroyed)
                return;
            res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
            // Flush every frame so a reconnecting phone renders without waiting for the next event.
            res.flush?.();
        };
        // A locked reader's held widgets/statuses (pd-tzro). While anything is held,
        // every later frame queues behind it in order and never releases it early;
        // only the timer flushes the queue, and retirement discards it.
        let held = [];
        let heldTimer = null;
        const dropHeld = () => {
            if (heldTimer) {
                clearTimeout(heldTimer);
                heldTimer = null;
            }
            const frames = held;
            held = [];
            return frames;
        };
        const send = (event, data) => {
            if (held.length)
                held.push([event, data]);
            else
                write(event, data);
        };
        const hold = (data) => {
            held.push(['extension_ui_request', data]);
            heldTimer ??= setTimeout(() => { for (const [event, frame] of dropHeld())
                write(event, frame); }, LOCKED_UI_HOLD_MS);
        };
        let session = await ports.getLiveSession(sessionId).catch((error) => (0, http_boundary_1.errorMessage)(error));
        if ((!session || typeof session === 'string') && ports.isRestarting?.(sessionId)) {
            await Promise.race([
                ports.waitForRestart?.(sessionId) ?? Promise.resolve(),
                new Promise(resolve => { res.once('close', resolve); }),
            ]);
            if (res.destroyed || res.writableEnded)
                return res.end();
            session = await ports.getLiveSession(sessionId).catch((error) => (0, http_boundary_1.errorMessage)(error));
        }
        if (!session || typeof session === 'string') {
            send('stream_error', { error: typeof session === 'string' ? session : 'Session not active' });
            return res.end();
        }
        // A stream that closed during the await above has already emitted 'close'.
        if (req.destroyed || res.destroyed)
            return res.end();
        // The gate authorized the route as it was; the transport may have moved
        // during the await. A locked reader attaches only to that route, proved public (pd-tzro).
        const locked = !ports.privateUnlocked(req);
        if (locked) {
            const current = (0, session_ownership_1.liveSessionRouteId)(session);
            if (!current || (0, session_key_1.canonicalSessionId)(current) !== (0, session_key_1.canonicalSessionId)(sessionId) || ports.mayBePrivate(current, session.sessionFile)) {
                send('stream_error', { error: 'Session not active' });
                return res.end();
            }
        }
        const viewerKey = (0, session_key_1.canonicalSessionId)(sessionId);
        ports.viewers.set(viewerKey, (ports.viewers.get(viewerKey) || 0) + 1);
        req.on('close', () => {
            const remaining = (ports.viewers.get(viewerKey) || 1) - 1;
            if (remaining)
                ports.viewers.set(viewerKey, remaining);
            else
                ports.viewers.delete(viewerKey);
        });
        const nestedResolvers = new Map();
        const resolveTaskSubagentsFrame = () => {
            let parentFile = null;
            let descriptor = null;
            if (session instanceof bridge_session_1.BridgeSession && typeof session.sessionFile === 'string' && session.sessionFile) {
                descriptor = (0, harnesses_1.getHarness)(session.harnessId);
                if (descriptor?.nestedSubsessions)
                    parentFile = session.sessionFile;
            }
            if (!parentFile) {
                const source = ports.findSessionSource?.(sessionId);
                if (source) {
                    descriptor = (0, harnesses_1.getHarness)(source.harnessId);
                    if (descriptor?.nestedSubsessions)
                        parentFile = source.file;
                }
            }
            if (!parentFile || !descriptor?.nestedSubsessions)
                return () => null;
            let resolver = nestedResolvers.get(descriptor.id);
            if (!resolver) {
                resolver = (0, session_discovery_1.createNestedSubsessionResolver)({
                    descriptor,
                    snapshotTtlMs: 2000,
                    live: ports.liveSourceObservations,
                });
                nestedResolvers.set(descriptor.id, resolver);
            }
            return resolver.forParentFrame(parentFile);
        };
        const toolEvents = (0, tool_event_stream_1.createToolEventStream)(send, undefined, { resolveTaskSubagentsFrame });
        const messageForStream = (message) => {
            if (!(0, helper_values_1.record)(message))
                return message;
            if (message.role === 'assistant')
                return (0, tool_event_stream_1.sanitizeAssistantTaskBlocks)(message);
            if (message.role !== 'custom')
                return message;
            // interrupted-thinking is hidden reasoning; the client only needs its marker.
            if (message.customType === 'interrupted-thinking')
                return { ...message, content: [] };
            return message.display === false ? null : message;
        };
        const sideChatOf = () => 'sideChat' in session ? session.sideChat ?? null : null;
        const clientSupportsDelta = req.query?.delta === '1';
        send('init', clientSupportsDelta
            ? { turnInProgress: !!session.turnInProgress, compacting: !!session.compacting, delta: 1 }
            : { turnInProgress: !!session.turnInProgress, compacting: !!session.compacting });
        const offs = [];
        const sub = (event, fn) => {
            const remove = session instanceof bridge_session_1.BridgeSession ? session.on(event, fn) : session.on(event, fn);
            offs.push(typeof remove === 'function' ? remove : () => {
                if (session instanceof bridge_session_1.BridgeSession)
                    session.off(event, fn);
                else
                    session.off(event, fn);
            });
        };
        let deltaBaseId = 0, deltaSeq = 0;
        let lastDeltaEnvelope = null, lastDeltaBlocks = null;
        const resetDeltaState = () => { deltaSeq = 0; lastDeltaEnvelope = null; lastDeltaBlocks = null; };
        // omp announces a predicted next prompt nowhere but in the transcript, a moment after the run ends.
        let predictionTimer = null;
        let predictionWatch = 0;
        const stopPrediction = () => {
            predictionWatch++;
            if (predictionTimer) {
                clearTimeout(predictionTimer);
                predictionTimer = null;
            }
        };
        const watchPrediction = (delayMs) => {
            stopPrediction();
            if (!(session instanceof bridge_session_1.BridgeSession) || (0, harnesses_1.getHarness)(session.harnessId)?.profileId !== 'omp-v1')
                return;
            const live = session, file = live.sessionFile, watch = predictionWatch, until = Date.now() + PREDICTION_WAIT_MS;
            if (typeof file !== 'string' || !file)
                return;
            let seen = '';
            const check = async () => {
                predictionTimer = null;
                let found = null;
                try {
                    const stats = fs.statSync(file), stamp = `${stats.size}:${stats.mtimeMs}`;
                    // omp's /tree moves the leaf without writing it, so a stored prediction counts only from the live one.
                    if (stamp !== seen && (0, session_files_1.readPromptPrediction)(file))
                        found = (0, session_files_1.readPromptPrediction)(file, await (0, session_read_handlers_1.liveTreeLeafId)(live));
                    seen = stamp;
                }
                catch { /* Not written yet, or the bridge is reconnecting: look again. */ }
                if (watch !== predictionWatch || live.turnInProgress || live.sessionFile !== file)
                    return;
                if (found) {
                    if (found.text)
                        send('prompt_prediction', found);
                    return;
                }
                if (Date.now() < until)
                    predictionTimer = setTimeout(() => { void check(); }, ports.predictionPollMs ?? PREDICTION_POLL_MS);
            };
            predictionTimer = setTimeout(() => { void check(); }, delayMs);
        };
        sub('turn_start', () => { stopPrediction(); resetDeltaState(); send('turn_start', {}); });
        sub('message_start', () => resetDeltaState());
        let pendingUpdate = null;
        let updateTimer = null;
        const flushUpdate = () => {
            updateTimer = null;
            if (!pendingUpdate)
                return;
            const msg = pendingUpdate;
            pendingUpdate = null;
            if (clientSupportsDelta) {
                const nextBlocks = (0, stream_delta_1.extractDeltaBlocks)(msg);
                const envelope = (0, stream_delta_1.assistantEnvelopeSignature)(msg);
                if (nextBlocks && envelope !== null) {
                    const patches = lastDeltaBlocks && lastDeltaEnvelope === envelope
                        ? (0, stream_delta_1.computeDeltaPatches)(lastDeltaBlocks, nextBlocks)
                        : null;
                    if (patches) {
                        if (patches.length) {
                            const integrity = (0, stream_delta_1.deltaBlocksIntegrity)(nextBlocks);
                            deltaSeq += 1;
                            lastDeltaBlocks = nextBlocks;
                            send('message_delta', { base: deltaBaseId, seq: deltaSeq, len: integrity.len, hash: integrity.hash, blocks: patches });
                            updateTimer = setTimeout(flushUpdate, MESSAGE_UPDATE_COALESCE_MS);
                        }
                        return;
                    }
                    const integrity = (0, stream_delta_1.deltaBlocksIntegrity)(nextBlocks);
                    deltaBaseId += 1;
                    deltaSeq = 0;
                    lastDeltaEnvelope = envelope;
                    lastDeltaBlocks = nextBlocks;
                    send('message_update', { message: msg, delta: { base: deltaBaseId, seq: 0, len: integrity.len, hash: integrity.hash } });
                    updateTimer = setTimeout(flushUpdate, MESSAGE_UPDATE_COALESCE_MS);
                    return;
                }
                resetDeltaState();
            }
            send('message_update', { message: msg });
            updateTimer = setTimeout(flushUpdate, MESSAGE_UPDATE_COALESCE_MS);
        };
        // A delta flushed after turn_end/session_ended would leave a ghost streaming bubble.
        const clearPendingUpdate = () => {
            pendingUpdate = null;
            resetDeltaState();
            if (updateTimer) {
                clearTimeout(updateTimer);
                updateTimer = null;
            }
        };
        sub('message_update', (data) => {
            const message = messageForStream((0, helper_values_1.record)(data) ? data.message : undefined);
            if (!message)
                return;
            pendingUpdate = message;
            if (!updateTimer)
                flushUpdate();
        });
        sub('turn_end', () => { clearPendingUpdate(); toolEvents.push('turn_end', {}); });
        // Aborted/errored turns can end without a paired turn_end.
        sub('agent_end', () => { clearPendingUpdate(); toolEvents.push('agent_end', {}); watchPrediction(ports.predictionPollMs ?? PREDICTION_POLL_MS); });
        // Modern Pi may retry, compact or drain queued messages after agent_end.
        // Expose its final-idle boundary so clients need not infer it from timing.
        sub('agent_settled', (data) => send('agent_settled', data || {}));
        sub('message_end', (data) => {
            const message = messageForStream((0, helper_values_1.record)(data) ? data.message : undefined);
            const role = (0, helper_values_1.record)(message) ? message.role : undefined;
            if (role !== 'assistant' && role !== 'user' && role !== 'custom')
                return;
            // Only an assistant bubble supersedes a pending delta.
            if (role === 'assistant')
                clearPendingUpdate();
            send('message_end', { message });
        });
        sub('session_tree', (data) => send('session_tree', data || {}));
        // Clients on the old route learn which route now owns the same pane. A
        // locked reader is retired, before any destination frame, on any
        // transition not proved public; its reconnect goes through the gate (pd-tzro).
        const retire = () => { release(); res.end(); };
        sub('session_switch', (data) => {
            const routed = (0, session_ownership_1.sessionSwitchRouteData)(session, data);
            const file = (0, helper_values_1.record)(data) ? data.sessionFile : undefined;
            const moved = !!routed && (routed.sessionId !== routed.previousSessionId
                || file !== ((0, helper_values_1.record)(data) ? data.previousSessionFile : undefined));
            if (locked && (!routed || (moved && ports.mayBePrivate(routed.sessionId, file))))
                return retire();
            if (moved) {
                // Discard any coalesced update from the outgoing session before announcing the switch.
                clearPendingUpdate();
                stopPrediction();
                toolEvents.clear();
                send('session_switch', routed);
            }
        });
        // BridgeSession reports a switch to an id it cannot adopt without emitting session_switch.
        sub('session_switch_rejected', () => { if (locked)
            retire(); });
        sub('tool_execution_start', (data) => toolEvents.push('tool_execution_start', data));
        sub('tool_execution_update', (data) => toolEvents.push('tool_execution_update', data));
        sub('tool_execution_end', (data) => toolEvents.push('tool_execution_end', data));
        // Subscribe before snapshotting so no call is missed; the client dedupes repeated starts by toolCallId.
        for (const [toolCallId, call] of session.runningToolCalls || []) {
            const common = { toolCallId, toolName: call.toolName, args: call.args, startedAt: call.startedAt };
            toolEvents.push('tool_execution_start', common);
            if (call.lastPartialResult != null) {
                toolEvents.push('tool_execution_update', { ...common, partialResult: call.lastPartialResult });
            }
        }
        // setWidget/setStatus re-fire unchanged every tick (and on bridge replay);
        // skip exact repeats by content, since the request id changes every emission.
        const lastExtensionUI = new Map();
        const extensionUISignature = (payload) => JSON.stringify([payload.widgetLines, payload.widgetPlacement, payload.statusText]);
        const extensionUIKey = (payload) => `${String(payload.method)}:${String(payload.widgetKey || payload.statusKey || 'default')}`;
        const replayDialogs = session.extUIState
            ? [...session.extUIState.dialogs.values()].filter((data) => session.turnInProgress || extensionUIPayload(data).method === 'auth')
            : [];
        sub('extension_ui_request', (data) => {
            const payload = extensionUIPayload(data);
            // `forced` marks a deliberate re-broadcast (/dish-push).
            if (data && !payload.forced && (payload.method === 'setWidget' || payload.method === 'setStatus')) {
                const key = extensionUIKey(payload);
                const signature = extensionUISignature(payload);
                if (lastExtensionUI.get(key) === signature)
                    return;
                lastExtensionUI.set(key, signature);
            }
            // Bridges advertising switchFirst never project a destination before announcing it.
            if (locked && (payload.method === 'setWidget' || payload.method === 'setStatus')
                && !(session instanceof bridge_session_1.BridgeSession && session.capabilities.switchFirst === true))
                hold(data);
            else
                send('extension_ui_request', data);
        });
        sub('extension_ui_resolved', (data) => send('extension_ui_resolved', data));
        // Dialogs replay only mid-turn; a login step belongs to a live login, which runs while idle.
        if (session.extUIState) {
            const { widgets, statuses } = session.extUIState;
            for (const data of [...widgets.values(), ...statuses.values(), ...replayDialogs]) {
                const payload = extensionUIPayload(data);
                if (payload.method === 'setWidget' || payload.method === 'setStatus') {
                    lastExtensionUI.set(extensionUIKey(payload), extensionUISignature(payload));
                }
                send('extension_ui_request', data);
            }
        }
        // Sent after the replay burst so the client can prune dialogs answered elsewhere.
        send('extension_ui_state', {
            dialogs: replayDialogs.map((data) => extensionUIPayload(data).id).filter(Boolean),
        });
        // RPCSessions have no queueState.
        const queueState = 'queueState' in session ? session.queueState : undefined;
        if (queueState)
            send('queue_update', queueState);
        sub('queue_update', (data) => send('queue_update', data));
        // Clients consume whole side-chat snapshots: structural ones go out
        // immediately; deltas are reduced into state and sent as one delayed snapshot.
        let sideChatTimer = null;
        const clearSideChatTimer = () => {
            if (sideChatTimer) {
                clearTimeout(sideChatTimer);
                sideChatTimer = null;
            }
        };
        sub('side_chat', () => {
            clearSideChatTimer();
            send('side_chat', { sideChat: sideChatOf() });
        });
        sub('side_chat_delta', () => {
            if (sideChatTimer)
                return;
            sideChatTimer = setTimeout(() => {
                sideChatTimer = null;
                send('side_chat', { sideChat: sideChatOf() });
            }, SIDE_CHAT_COALESCE_MS);
        });
        if (session instanceof bridge_session_1.BridgeSession)
            send('side_chat', { sideChat: session.sideChat ?? null });
        // A reload or reconnect gets the standing prediction again.
        if (!session.turnInProgress && !session.compacting)
            watchPrediction(0);
        sub('compaction_start', (data) => { stopPrediction(); send('compaction_start', data); });
        sub('compaction_end', (data) => send('compaction_end', data));
        sub('auto_retry_start', (data) => send('auto_retry_start', data));
        sub('auto_retry_end', (data) => send('auto_retry_end', data));
        if (ports.reviewUpdates) {
            offs.push(ports.reviewUpdates(sessionId, data => send('review_updated', data), { full: (0, reviews_1.requestsFullReviews)(req.query?.modes) }));
        }
        if (ports.cardUpdates)
            offs.push(ports.cardUpdates(sessionId, () => send('page_cards', {})));
        let heartbeat = null;
        const stopHeartbeat = () => {
            if (heartbeat) {
                clearInterval(heartbeat);
                heartbeat = null;
            }
        };
        if (heartbeatMs > 0) {
            heartbeat = setInterval(() => {
                if (req.destroyed || res.destroyed || res.writableEnded) {
                    stopHeartbeat();
                    return;
                }
                res.write('event: keepalive\ndata: {}\n\n');
                res.flush?.();
            }, heartbeatMs);
            heartbeat.unref();
        }
        const onClose = () => {
            stopHeartbeat();
            stopPrediction();
            clearPendingUpdate();
            clearSideChatTimer();
            toolEvents.clear();
            if (ports.isRestarting?.(sessionId)) {
                // Close without `session_ended` so EventSource automatically reconnects to the replacement relay.
                res.end();
                return;
            }
            send('session_ended', {});
        };
        // Bridge and Prime events are application-level close; RPC and owned ACP
        // children report their stdio exit instead.
        if (session instanceof bridge_session_1.BridgeSession || session instanceof prime_daemon_1.PrimeDaemonSession) {
            const remove = session instanceof bridge_session_1.BridgeSession ? session.once('close', onClose) : session.once('close', onClose);
            offs.push(typeof remove === 'function' ? remove : () => session.off('close', onClose));
        }
        else {
            sub('exit', onClose);
        }
        let released = false;
        const release = () => {
            if (released)
                return;
            released = true;
            stopHeartbeat();
            stopPrediction();
            clearPendingUpdate();
            clearSideChatTimer();
            toolEvents.clear();
            dropHeld();
            for (const off of offs) {
                try {
                    off();
                }
                catch { }
            }
        };
        req.on('close', release);
    };
}
