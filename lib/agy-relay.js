#!/usr/bin/env node
// Generated from src/core/agy-relay.ts; edit that source and run npm run build:core.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseRelayArgs = parseRelayArgs;
/**
 * Antigravity bridge relay: one per `agy` session, launched by pi-dish into the
 * session's tmux pane. It owns the `agy acp` stdio child (through AcpSession),
 * keeps the Pi-format mirror and the raw sidecar, publishes the bridge registry
 * claim, and serves pi-dish's bridge socket protocol. Because the pane — not a
 * server child — owns the ACP state, a pi-dish restart reconnects to a turn
 * that is still running instead of losing it.
 *
 * Usage:
 *   agy-relay new --cwd <dir> [--model <id>] [--thinking <level>]
 *   agy-relay resume <mirror.jsonl> [--model <id>] [--thinking <level>] [--observed-model <id>]
 *
 * A resume restores the model and level the mirror records as chosen; `--model`
 * and `--thinking` override them, and `--observed-model` (a restart's running
 * model) applies only when the mirror records no choice.
 *
 * `PI_DISH_AGY_COMMAND` still names the agy binary (a shell-style command line);
 * `PI_DISH_SPAWN_TOKEN` correlates this claim with the launch that started it; the relay
 * takes it out of its environment, so the agy child and its tools never see it.
 * Nothing here reads agy tokens or injects prompt text.
 */
const fs = require("fs");
const net = require("net");
const path = require("path");
const crypto = require("crypto");
const events_1 = require("events");
const promises_1 = require("timers/promises");
const acp_session_1 = require("./acp-session");
const acp_transcript_1 = require("./acp-transcript");
const agy_brain_1 = require("./agy-brain");
const session_capabilities_1 = require("./session-capabilities");
const dish_store_1 = require("./dish-store");
const harnesses_1 = require("./harnesses");
const process_identity_1 = require("./process-identity");
const extension_ui_state_1 = require("./extension-ui-state");
const wire_protocol_1 = require("./wire-protocol");
const helper_values_1 = require("./helper-values");
const session_recovery_1 = require("./session-recovery");
const http_boundary_1 = require("./http-boundary");
const relay_socket_1 = require("./relay-socket");
const agy_start_log_1 = require("./agy-start-log");
const REGISTRY_DIR = path.join((0, dish_store_1.dishDir)(), 'sessions');
/** This launch's token, for the claim only: taken before agy is spawned, so it never inherits it. */
const SPAWN_TOKEN = (0, relay_socket_1.takeSpawnToken)();
/** This launch's start log, named by pi-dish, which deletes it once it accepts the claim. */
const START_LOG = (0, agy_start_log_1.openAgyStartLog)(process.env[agy_start_log_1.AGY_START_LOG_ENV]);
delete process.env[agy_start_log_1.AGY_START_LOG_ENV];
/** AcpSession events fanned out to every connected pi-dish socket. */
const BRIDGE_EVENTS = [
    'agent_start', 'turn_start', 'message_start', 'message_update', 'message_end',
    'tool_execution_start', 'tool_execution_update', 'tool_execution_end',
    'turn_end', 'agent_end', 'extension_ui_request',
];
/** Boundaries after which the registry claim is refreshed. */
const CLAIM_BOUNDARIES = {
    agent_start: true, turn_start: true, message_end: true, turn_end: true, agent_end: true,
    extension_ui_request: true,
};
// A closed pane (close, hibernation, user kill) breaks the pty; logging must
// never turn that into an uncaught stream error that keeps the relay alive.
process.stdout.on('error', () => { });
process.stderr.on('error', () => { });
function log(line) {
    try {
        process.stdout.write(`[agy-relay] ${line}\n`);
    }
    catch { }
}
function optionValue(args, index, flag) {
    const value = args[index];
    if (value === undefined || value.startsWith('--'))
        throw new Error(`${flag} requires a value`);
    return value;
}
function resolveRelative(file) {
    try {
        return fs.realpathSync.native(file);
    }
    catch {
        return process.cwd() + path.sep + file;
    }
}
function parseRelayArgs(argv) {
    const [mode, ...rest] = argv;
    let options;
    if (mode === 'new')
        options = { mode };
    else if (mode === 'resume') {
        if (!rest[0] || rest[0].startsWith('--'))
            throw new Error('resume requires a mirror path');
        // The claim must name a placeable transcript: a relative path resolves here,
        // following symlinks before `..` as the open will; a missing file stays
        // anchored at this cwd without folding `..` lexically.
        options = { mode, file: path.isAbsolute(rest[0]) ? rest[0] : resolveRelative(rest[0]) };
        rest.shift();
    }
    else {
        throw new Error('usage: agy-relay new --cwd <dir> | agy-relay resume <mirror.jsonl>');
    }
    for (let index = 0; index < rest.length; index++) {
        const flag = rest[index];
        const equals = flag.indexOf('=');
        const name = equals > 0 ? flag.slice(0, equals) : flag;
        const inline = equals > 0 ? flag.slice(equals + 1) : null;
        const read = () => inline ?? optionValue(rest, ++index, name);
        if (name === '--cwd')
            options.cwd = read();
        else if (name === '--model')
            options.model = read();
        else if (name === '--thinking')
            options.thinking = read();
        else if (name === '--observed-model')
            options.observedModel = read();
        else
            throw new Error(`unknown relay argument: ${flag}`);
    }
    if (options.mode === 'new' && !options.cwd)
        options.cwd = process.cwd();
    return options;
}
/** `PI_DISH_AGY_COMMAND` is a command line; AcpSession appends the ACP argv. */
function agyChildLaunch() {
    const parsed = (0, harnesses_1.parseLaunchWords)(process.env.PI_DISH_AGY_COMMAND || 'agy');
    const words = parsed.words.length ? parsed.words : ['agy'];
    return { command: words[0], args: words.slice(1), env: parsed.env };
}
async function main() {
    const options = parseRelayArgs(process.argv.slice(2));
    const child = agyChildLaunch();
    const relayInstanceId = crypto.randomUUID();
    const relayProcess = (0, process_identity_1.processIdentity)(process.pid);
    if (!relayProcess)
        throw new Error('Cannot read this process birth identity; refusing to publish a stale claim');
    START_LOG?.trace('step', `relay pid ${process.pid} starting (${options.mode})`);
    let session;
    if (options.mode === 'new') {
        session = await (0, acp_session_1.createAcpSession)({
            cwd: options.cwd || process.cwd(),
            model: options.model ?? null,
            thinking: options.thinking ?? null,
            ...child,
            trace: START_LOG?.trace,
        });
    }
    else {
        session = await (0, acp_session_1.resumeAcpSession)(options.file, {
            model: options.model ?? null,
            thinking: options.thinking ?? null,
            observedModel: options.observedModel ?? null,
            ...child,
            trace: START_LOG?.trace,
        });
    }
    START_LOG?.trace('step', 'Antigravity session is up; binding the bridge socket');
    const clients = new Set();
    let server = null;
    let socketPath = '';
    let socketIno = null;
    let socketReady = false;
    let shuttingDown = false;
    let sideChat = null;
    let sideChatAcpId = null;
    let sideChatAcpOwner = null;
    let sideTurn = null;
    function broadcastSideChat() {
        broadcast({ type: 'event', event: 'side_chat', data: { sideChat } });
    }
    function currentSideChat(chatId) {
        return typeof chatId === 'string' && sideChat && sideChat.id === chatId ? sideChat : null;
    }
    function sideChatTurnOf(chat, turnId) {
        return chat?.turns.find(turn => turn.id === turnId);
    }
    function abortSideTurn() {
        if (!sideTurn)
            return;
        const { controller } = sideTurn;
        sideTurn = null;
        try {
            controller.abort();
        }
        catch { }
    }
    function releaseSideAcpSession() {
        const oldId = sideChatAcpId;
        sideChatAcpId = null;
        sideChatAcpOwner = null;
        if (oldId)
            void session.closeSideSession(oldId);
    }
    async function runSideChatTurn(chatId, turnId, question) {
        const chat = currentSideChat(chatId);
        if (!chat)
            return;
        const turn = sideChatTurnOf(chat, turnId);
        if (!turn || turn.status !== 'running')
            return;
        const controller = new AbortController();
        sideTurn = { chatId, turnId, controller };
        const isCurrent = () => sideTurn?.chatId === chatId && sideTurn.turnId === turnId;
        try {
            let acpId = sideChatAcpOwner === chatId ? sideChatAcpId : null;
            if (!acpId) {
                acpId = await session.openSideSession();
                if (!isCurrent()) {
                    void session.closeSideSession(acpId);
                    return;
                }
                sideChatAcpId = acpId;
                sideChatAcpOwner = chatId;
            }
            const answer = await session.promptSideSession(acpId, question, {
                signal: controller.signal,
                onTextDelta: (delta) => {
                    if (!isCurrent() || !delta)
                        return;
                    const live = sideChatTurnOf(currentSideChat(chatId), turnId);
                    if (!live || live.status !== 'running')
                        return;
                    live.answer += delta;
                    live.updatedAt = Date.now();
                    broadcast({ type: 'event', event: 'side_chat_delta', data: { chatId, turnId, delta } });
                },
            });
            if (!isCurrent())
                return;
            sideTurn = null;
            const settled = sideChatTurnOf(currentSideChat(chatId), turnId);
            if (!settled)
                return;
            if (answer)
                settled.answer = answer;
            settled.status = 'complete';
            settled.updatedAt = Date.now();
            broadcastSideChat();
        }
        catch (error) {
            if (!isCurrent())
                return;
            sideTurn = null;
            const failed = sideChatTurnOf(currentSideChat(chatId), turnId);
            if (!failed)
                return;
            failed.status = 'error';
            failed.error = (0, http_boundary_1.errorMessage)(error);
            failed.updatedAt = Date.now();
            broadcastSideChat();
        }
    }
    function askSideChat(question, chatId) {
        const q = typeof question === 'string' ? question.trim() : '';
        if (!q)
            return { ok: false, error: 'usage: /btw <question>' };
        let chat;
        if (chatId === undefined || chatId === null || chatId === '') {
            abortSideTurn();
            releaseSideAcpSession();
            chat = { id: crypto.randomUUID(), createdAt: Date.now(), turns: [] };
            sideChat = chat;
        }
        else {
            const existing = currentSideChat(chatId);
            if (!existing)
                return { ok: false, error: 'That side chat was closed.' };
            if (existing.turns.some(turn => turn.status === 'running')) {
                return { ok: false, error: 'The side chat is still answering; stop it or wait.' };
            }
            chat = existing;
        }
        const now = Date.now();
        const turn = {
            id: crypto.randomUUID(), question: q, answer: '', status: 'running', startedAt: now, updatedAt: now,
        };
        chat.turns.push(turn);
        broadcastSideChat();
        queueMicrotask(() => { void runSideChatTurn(chat.id, turn.id, q); });
        return { ok: true };
    }
    function cancelSideChat(chatId) {
        const chat = currentSideChat(chatId);
        if (!chat || !sideTurn || sideTurn.chatId !== chat.id)
            return;
        const turn = sideChatTurnOf(chat, sideTurn.turnId);
        abortSideTurn();
        if (turn && turn.status === 'running') {
            turn.status = 'cancelled';
            turn.updatedAt = Date.now();
        }
        broadcastSideChat();
    }
    function closeSideChat(chatId) {
        const chat = currentSideChat(chatId);
        if (!chat)
            return;
        abortSideTurn();
        releaseSideAcpSession();
        sideChat = null;
        broadcastSideChat();
    }
    const wrapper = Object.freeze({
        harnessId: 'agy', name: 'pi-dish-agy-relay', wrapperVersion: (0, relay_socket_1.relayWrapperVersion)(),
        eventProfile: 'agy-v1',
    });
    function contextUsageSnapshot() {
        const usage = (0, wire_protocol_1.asRecord)((0, wire_protocol_1.asRecord)(session.lastStats).contextUsage);
        const tokens = typeof usage.tokens === 'number' && Number.isFinite(usage.tokens) ? usage.tokens : null;
        const contextWindow = typeof usage.contextWindow === 'number' && Number.isFinite(usage.contextWindow) ? usage.contextWindow : null;
        const percent = typeof usage.percent === 'number' && Number.isFinite(usage.percent) ? usage.percent : null;
        if (tokens === null && contextWindow === null)
            return null;
        return { tokens, contextWindow, percent };
    }
    function modelSnapshot() {
        const model = (0, wire_protocol_1.asRecord)(session.state.model);
        const id = typeof model.id === 'string' && model.id ? model.id : null;
        const provider = typeof model.provider === 'string' && model.provider ? model.provider : acp_transcript_1.AGY_PROVIDER;
        return id ? `${provider}/${id}` : null;
    }
    /** Set by the last assistant `message_end`; the observer's agent_end needs it. */
    let lastAssistantMessage = null;
    function recoverySnapshot() {
        if (!session.sessionFile || !session.cwd)
            return null;
        const state = (0, wire_protocol_1.asRecord)(session.state);
        return {
            harnessId: 'agy', nativeSessionId: session.id, sessionFile: session.sessionFile, cwd: session.cwd,
            name: typeof state.name === 'string' && state.name ? state.name : null,
            model: modelSnapshot(),
            thinkingLevel: typeof state.thinkingLevel === 'string' && state.thinkingLevel ? state.thinkingLevel : null,
            pid: process.pid, startTime: relayProcess.startTime, instanceId: relayInstanceId,
        };
    }
    // The relay owns the agy process, so it publishes the same lifecycle
    // observations the Pi/OMP bridge extensions write inside their hosts.
    const recovery = (0, session_recovery_1.createSessionObserver)({ snapshot: recoverySnapshot });
    recovery.initialize();
    /** Registry/hello claim: identity fields are immutable for this relay. */
    function claim() {
        const state = (0, wire_protocol_1.asRecord)(session.state);
        const name = typeof state.name === 'string' && state.name ? state.name : null;
        const thinkingLevel = typeof state.thinkingLevel === 'string' && state.thinkingLevel ? state.thinkingLevel : null;
        return {
            protocolVersion: 2,
            wrapper,
            harnessId: 'agy',
            bridgeInstanceId: relayInstanceId,
            instanceId: relayInstanceId,
            nativeSessionId: session.id,
            sessionId: session.id,
            capabilities: session_capabilities_1.AGY_ACP_CAPABILITIES,
            sessionFile: session.sessionFile,
            cwd: session.cwd,
            pid: process.pid,
            startTime: relayProcess.startTime,
            socketPath,
            name,
            model: modelSnapshot(),
            thinkingLevel,
            contextUsage: contextUsageSnapshot(),
            turnInProgress: session.turnInProgress === true,
            askPending: session.extUIState.dialogs.size > 0,
            compacting: false,
            spawnToken: SPAWN_TOKEN,
        };
    }
    function lifecycleSnapshot() {
        const pendingDialogs = session.extUIState.dialogs.size;
        const backgroundWork = session.hasActiveToolWork || (0, agy_brain_1.hasActiveAgyBrainWork)(session.id);
        return {
            idle: !session.turnInProgress && pendingDialogs === 0 && !backgroundWork,
            pendingMessages: false,
            pendingDialogs,
            backgroundWork,
        };
    }
    function runningToolsSnapshot() {
        const out = [];
        for (const [toolCallId, call] of session.runningToolCalls) {
            out.push({ toolCallId, toolName: call.toolName, args: call.args, startedAt: call.startedAt });
        }
        return out;
    }
    function writeClaim() {
        if (!socketReady)
            return;
        try {
            fs.mkdirSync(REGISTRY_DIR, { recursive: true });
            // Close authorization can read while a lifecycle event refreshes the
            // claim. Replace atomically so it never mistakes a truncated JSON file
            // for a vanished live bridge and refuses the owned pane with 409.
            // Owner-only: the claim carries the launch's spawn token.
            (0, dish_store_1.replaceFile)(path.join(REGISTRY_DIR, `${session.id}.json`), JSON.stringify({ ...claim(), updatedAt: new Date().toISOString() }, null, 2), 0o600);
            // The claim mirrors the lifecycle fields; name/model/thinking changes are
            // metadata and are recorded with the same observation.
            recovery.event('metadata');
        }
        catch (error) {
            log(`claim write failed: ${(0, http_boundary_1.errorMessage)(error)}`);
        }
    }
    function send(sock, frame) {
        try {
            sock.write(JSON.stringify(frame) + '\n');
        }
        catch { }
    }
    function broadcast(frame) {
        const line = JSON.stringify(frame) + '\n';
        for (const client of clients) {
            try {
                client.write(line);
            }
            catch { }
        }
    }
    function replayExtensionUI(sock) {
        const ui = session.extUIState;
        for (const request of [...ui.widgets.values(), ...ui.statuses.values(), ...ui.dialogs.values()]) {
            send(sock, { type: 'event', event: 'extension_ui_request', data: request });
        }
    }
    function replayRunningTools(sock) {
        for (const [toolCallId, call] of session.runningToolCalls) {
            const common = { toolCallId, toolName: call.toolName, args: call.args, startedAt: call.startedAt };
            send(sock, { type: 'event', event: 'tool_execution_start', data: common });
            if (call.lastPartialResult != null) {
                send(sock, { type: 'event', event: 'tool_execution_update', data: { ...common, partialResult: call.lastPartialResult } });
            }
        }
    }
    function respond(sock, cmd, success, data, error) {
        send(sock, {
            type: 'response', id: cmd.id ?? null, command: cmd.command, success,
            ...(data === undefined ? {} : { data }),
            ...(error ? { error } : {}),
        });
    }
    function splitCommand(message) {
        const space = message.indexOf(' ');
        return {
            name: (space === -1 ? message.slice(1) : message.slice(1, space)).trim(),
            args: space === -1 ? '' : message.slice(space + 1).trim(),
        };
    }
    /** `/model`, `/thinking` and `/abort` are ACP requests; agy's own commands are prompt text. */
    async function runCommand(message) {
        const { name, args } = splitCommand(message);
        if (name === 'abort') {
            await session.abort();
            return { info: 'Aborted' };
        }
        if (name === 'btw') {
            const asked = askSideChat(args);
            if (!asked.ok)
                throw new Error(asked.error);
            return { sideChat };
        }
        if (name === 'tasks')
            return { info: 'Open the Tasks view in pi-dish to inspect background tasks and plans.' };
        if (name === 'agents')
            return { info: 'Open the Subagents view in pi-dish to inspect subagents.' };
        if (name === 'swarm' && /^board(?:\s|$)/i.test(args)) {
            return { info: 'Open the Swarm view in pi-dish to watch the live board.' };
        }
        if (name === 'thinking') {
            if (!args)
                throw new Error('usage: /thinking <level>');
            await session.setThinkingLevel(args);
            return { info: `Thinking level: ${args}` };
        }
        if (name === 'model') {
            if (!args)
                throw new Error('usage: /model <provider/model-id>');
            const slash = args.indexOf('/');
            await session.setModel(slash > 0 ? args.slice(0, slash) : acp_transcript_1.AGY_PROVIDER, slash > 0 ? args.slice(slash + 1) : args);
            return { info: `Model set to ${args}` };
        }
        const listed = (0, wire_protocol_1.asRecord)(await session.getCommands());
        const known = Array.isArray(listed.commands)
            ? listed.commands.flatMap(row => (0, helper_values_1.record)(row) && typeof row.name === 'string' ? [row.name] : [])
            : [];
        if (!known.includes(name))
            throw new Error(`unknown or unsupported command: /${name}`);
        await session.prompt(message);
        return {};
    }
    async function handleCommand(cmd, sock) {
        try {
            switch (cmd.command) {
                case 'ping':
                    respond(sock, cmd, true, { pong: true });
                    return;
                case 'get_state':
                    respond(sock, cmd, true, {
                        ...claim(),
                        lifecycle: lifecycleSnapshot(),
                        plan: session.getPlan(),
                        runningTools: runningToolsSnapshot(),
                        sideChat,
                    });
                    return;
                case 'side_chat_ask': {
                    const asked = askSideChat(cmd.question, cmd.chatId);
                    if (!asked.ok)
                        return respond(sock, cmd, false, undefined, asked.error);
                    respond(sock, cmd, true, { sideChat });
                    return;
                }
                case 'side_chat_cancel':
                    cancelSideChat(cmd.chatId);
                    respond(sock, cmd, true, { sideChat });
                    return;
                case 'side_chat_close':
                    closeSideChat(cmd.chatId);
                    respond(sock, cmd, true, { sideChat });
                    return;
                case 'prompt':
                case 'steer': {
                    const message = typeof cmd.message === 'string' ? cmd.message : '';
                    const images = Array.isArray(cmd.images)
                        ? cmd.images.filter(image => (0, helper_values_1.record)(image) && typeof image.data === 'string' && image.data.length > 0)
                        : [];
                    if (!message && !images.length)
                        return respond(sock, cmd, false, undefined, 'message required');
                    const opts = images.length ? { images } : {};
                    await (cmd.command === 'steer' ? session.steer(message, opts) : session.prompt(message, opts));
                    writeClaim();
                    respond(sock, cmd, true, { queued: false });
                    return;
                }
                case 'abort':
                    await session.abort();
                    writeClaim();
                    respond(sock, cmd, true);
                    return;
                case 'set_model': {
                    const requested = typeof cmd.model === 'string' && cmd.model ? cmd.model
                        : typeof cmd.provider === 'string' && typeof cmd.modelId === 'string' ? `${cmd.provider}/${cmd.modelId}` : '';
                    if (!requested)
                        return respond(sock, cmd, false, undefined, 'model required');
                    const slash = requested.indexOf('/');
                    await session.setModel(slash > 0 ? requested.slice(0, slash) : acp_transcript_1.AGY_PROVIDER, slash > 0 ? requested.slice(slash + 1) : requested);
                    writeClaim();
                    respond(sock, cmd, true, { model: modelSnapshot() });
                    return;
                }
                case 'set_thinking_level':
                    if (typeof cmd.level !== 'string' || !cmd.level) {
                        return respond(sock, cmd, false, undefined, 'level required');
                    }
                    await session.setThinkingLevel(cmd.level);
                    writeClaim();
                    respond(sock, cmd, true, { level: cmd.level });
                    return;
                case 'get_available_models':
                    respond(sock, cmd, true, await session.getAvailableModels());
                    return;
                case 'get_commands': {
                    const base = (0, wire_protocol_1.asRecord)(await session.getCommands());
                    const rows = Array.isArray(base.commands) ? [...base.commands] : [];
                    const names = new Set(rows.flatMap(row => (0, helper_values_1.record)(row) && typeof row.name === 'string' ? [row.name] : []));
                    const extras = [
                        { name: 'swarm board', description: 'Open the live Swarm board and worker roster in pi-dish.' },
                        { name: 'tasks', description: 'Open background tasks, live logs, subagents, and plan progress in pi-dish.' },
                        { name: 'agents', description: 'Open the Subagents family view in pi-dish.' },
                    ];
                    for (const extra of extras) {
                        if (!names.has(extra.name))
                            rows.push(extra);
                    }
                    respond(sock, cmd, true, { commands: rows });
                    return;
                }
                case 'run_command': {
                    if (typeof cmd.message !== 'string' || !cmd.message.startsWith('/')) {
                        return respond(sock, cmd, false, undefined, 'message must start with /');
                    }
                    const result = (0, wire_protocol_1.asRecord)(await runCommand(cmd.message));
                    writeClaim();
                    respond(sock, cmd, true, Object.keys(result).length ? result : undefined);
                    return;
                }
                case 'extension_ui_response': {
                    const requestId = String(cmd.requestId ?? '');
                    if (!requestId || !session.extUIState.dialogs.has(requestId)) {
                        return respond(sock, cmd, false, undefined, `no pending dialog with id ${requestId}`);
                    }
                    await session.respondExtensionUI(requestId, cmd);
                    (0, extension_ui_state_1.removeExtensionUIDialog)(session.extUIState, requestId);
                    broadcast({ type: 'event', event: 'extension_ui_resolved', data: { id: requestId, source: 'pi-dish' } });
                    writeClaim();
                    respond(sock, cmd, true);
                    return;
                }
                default:
                    respond(sock, cmd, false, undefined, `unsupported command ${String(cmd.command)}`);
            }
        }
        catch (error) {
            respond(sock, cmd, false, undefined, (0, http_boundary_1.errorMessage)(error));
        }
    }
    function handleClient(sock) {
        clients.add(sock);
        sock.on('close', () => clients.delete(sock));
        sock.on('error', () => { });
        let buffer = '';
        sock.on('data', (chunk) => {
            buffer += chunk.toString('utf8');
            let newline = buffer.indexOf('\n');
            while (newline >= 0) {
                const line = buffer.slice(0, newline).trim();
                buffer = buffer.slice(newline + 1);
                newline = buffer.indexOf('\n');
                if (!line)
                    continue;
                let cmd;
                try {
                    cmd = JSON.parse(line);
                }
                catch {
                    respond(sock, {}, false, undefined, 'invalid JSON frame');
                    continue;
                }
                if (!(0, helper_values_1.record)(cmd)) {
                    respond(sock, {}, false, undefined, 'invalid command frame');
                    continue;
                }
                void handleCommand(cmd, sock);
            }
        });
        send(sock, { type: 'hello', ...claim(), lifecycle: lifecycleSnapshot(), sideChat });
        replayExtensionUI(sock);
        replayRunningTools(sock);
    }
    function unlinkOwnedClaim() {
        const file = path.join(REGISTRY_DIR, `${session.id}.json`);
        try {
            const current = JSON.parse(fs.readFileSync(file, 'utf8'));
            if ((0, helper_values_1.record)(current) && current.instanceId === relayInstanceId)
                fs.unlinkSync(file);
        }
        catch { }
    }
    /** Never unlink a socket a replacement relay already bound at the same path. */
    function unlinkOwnedSocket() {
        if (!socketPath)
            return;
        try {
            if (socketIno !== null && fs.statSync(socketPath).ino !== socketIno)
                return;
            fs.unlinkSync(socketPath);
        }
        catch { }
    }
    async function shutdown(reason, code, agentExited = false) {
        if (shuttingDown)
            return;
        shuttingDown = true;
        abortSideTurn();
        releaseSideAcpSession();
        // A stuck ACP close must not keep a dead pane's relay alive forever.
        setTimeout(() => { process.exit(code); }, 5000).unref();
        log(`stopping: ${reason}`);
        for (const client of clients) {
            try {
                client.destroy();
            }
            catch { }
        }
        clients.clear();
        if (server) {
            try {
                server.close();
            }
            catch { }
        }
        socketReady = false;
        // Retire the claim and socket before the possibly slow ACP close, so a
        // restart's replacement relay cannot inherit either path.
        unlinkOwnedClaim();
        unlinkOwnedSocket();
        const wasAlive = session.alive;
        // `close()` makes agy exit, and its exit handler appends the open assistant
        // segment to the mirror: partial text survives a stop or a relay fault.
        try {
            await session.close();
        }
        catch { }
        if (agentExited) {
            // Re-checkpoint the transcript the agent left behind; the interrupted
            // turn keeps its identity, so recovery may continue from that state.
            recovery.event('metadata');
            await (0, promises_1.setTimeout)(0);
        }
        else if (wasAlive) {
            // A signal stopped the whole session, not the agent alone: review it.
            recovery.event('shutdown');
        }
        recovery.dispose();
        process.exit(code);
    }
    for (const event of BRIDGE_EVENTS) {
        session.on(event, (data) => {
            broadcast({ type: 'event', event, data });
            if (event === 'message_end') {
                const message = (0, wire_protocol_1.asRecord)(data).message;
                if ((0, helper_values_1.record)(message) && message.role === 'assistant')
                    lastAssistantMessage = message;
                recovery.event('message_end', data);
            }
            else if (event === 'agent_end') {
                // Pi/OMP hosts hand agent_end the finished messages; agy has no such
                // payload, but the last assistant message carries its stop reason.
                recovery.event('agent_end', { messages: lastAssistantMessage ? [lastAssistantMessage] : [] });
                lastAssistantMessage = null;
            }
            else {
                recovery.event(event, data);
            }
            if (Object.hasOwn(CLAIM_BOUNDARIES, event))
                writeClaim();
        });
    }
    session.on('exit', (data) => {
        void shutdown(`agy exited with code ${String((0, wire_protocol_1.asRecord)(data).code)}`, 1, true);
    });
    for (const signal of ['SIGTERM', 'SIGHUP', 'SIGINT']) {
        process.on(signal, () => { void shutdown(signal, 0); });
    }
    // A relay fault must still flush the open segment and retire its claim.
    for (const failure of ['uncaughtException', 'unhandledRejection']) {
        process.on(failure, (error) => {
            log(`${failure}: ${(0, http_boundary_1.errorMessage)(error)}`);
            void shutdown(failure, 1);
        });
    }
    socketPath = (0, relay_socket_1.relaySocketPath)(session.id);
    fs.mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o700 });
    try {
        fs.unlinkSync(socketPath);
    }
    catch { }
    server = net.createServer(handleClient);
    // `events.once` also rejects when the listener emits 'error' before binding.
    const listening = (0, events_1.once)(server, 'listening');
    server.listen(socketPath);
    try {
        await listening;
    }
    catch (error) {
        throw new Error(`Cannot bind bridge socket ${socketPath}: ${(0, http_boundary_1.errorMessage)(error)}`);
    }
    fs.chmodSync(socketPath, 0o600);
    socketIno = fs.statSync(socketPath).ino;
    socketReady = true;
    writeClaim();
    START_LOG?.finish(`claim published; relay listening on ${socketPath}`);
    log(`Antigravity session ${session.id} relay listening on ${socketPath}`);
}
// Loaded only as the pane command; `require` (tests) gets the argument parser alone.
if (require.main === module) {
    void main().catch((error) => {
        log(`failed to start: ${(0, http_boundary_1.errorMessage)(error)}`);
        START_LOG?.trace('exit', `relay failed to start (exit status 1): ${(0, agy_start_log_1.describeStartError)(error)}`);
        process.exit(1);
    });
}
