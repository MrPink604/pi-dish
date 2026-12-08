// Generated from src/core/bridge-session.ts; edit that source and run npm run build:core.
"use strict";
/**
 * Connector for pi-dish-bridge sockets, discovered via the registry at
 * ~/.pi/dish/sessions/. Entries whose socket is unreachable are discarded.
 */
const fs = require("fs");
const net = require("net");
const path = require("path");
const events_1 = require("events");
const util_1 = require("util");
const dish_store_1 = require("./dish-store");
const line_splitter_1 = require("./line-splitter");
const pending_requests_1 = require("./pending-requests");
const wire_protocol_1 = require("./wire-protocol");
const helper_values_1 = require("./helper-values");
const process_identity_1 = require("./process-identity");
const running_tool_calls_1 = require("./running-tool-calls");
const extension_ui_state_1 = require("./extension-ui-state");
const harnesses_1 = require("./harnesses");
const private_sessions_1 = require("./private-sessions");
const session_key_1 = require("./session-key");
function isRegistryEntry(value) {
    return (0, helper_values_1.record)(value) && (0, session_key_1.validSessionId)(value.sessionId)
        && typeof value.socketPath === 'string' && value.socketPath.length > 0;
}
function requireNativeId(value) {
    if (!(0, session_key_1.validSessionId)(value))
        throw new TypeError('Invalid bridge session identity');
    return value;
}
/**
 * Deltas for a closed/replaced chat, stale turn or finished turn are dropped —
 * the next `side_chat` snapshot is authoritative.
 */
function withSideChatDelta(state, input) {
    const data = (0, wire_protocol_1.asRecord)(input);
    if (!state || data.chatId !== state.id || typeof data.turnId !== 'string' || typeof data.delta !== 'string')
        return state;
    const turn = state.turns[state.turns.length - 1];
    // Only the last turn may be running (wire invariant).
    if (!turn || turn.id !== data.turnId || turn.status !== 'running')
        return state;
    const updated = { ...turn, answer: turn.answer + data.delta, updatedAt: Date.now() };
    return { ...state, turns: [...state.turns.slice(0, -1), updated] };
}
const REGISTRY_DIR = path.join((0, dish_store_1.dishDir)(), 'sessions');
function ensureDirs() {
    try {
        fs.mkdirSync(REGISTRY_DIR, { recursive: true });
    }
    catch { }
}
/**
 * Stale entries (dead pid or missing socket) are pruned on read. Memoized
 * briefly: routes scan 2-4 times per request, and the TTL still sees a new/ended
 * session within one poll tick.
 */
let registryCache = null;
const REGISTRY_CACHE_MS = 500;
function listRegisteredSessions() {
    if (registryCache && Date.now() - registryCache.at < REGISTRY_CACHE_MS) {
        return registryCache.entries;
    }
    const entries = scanRegistry();
    registryCache = { at: Date.now(), entries };
    return entries;
}
// For server-caused changes (closing a session): the client re-fetches at once,
// and a memoized scan would still show the session as live.
function invalidateRegistryCache() {
    registryCache = null;
}
function hasOwn(entry, key) {
    return Object.prototype.hasOwnProperty.call(entry || {}, key);
}
function registryHarnessId(input) {
    const entry = (0, wire_protocol_1.asRecord)(input);
    return (0, wire_protocol_1.asRecord)(entry.wrapper).harnessId || entry.harnessId || 'pi';
}
// Wrapper hosts (OMP, …) embed pi's extension API, so the stock pi-dish-bridge
// also loads there and registers the wrapper's session a second time as plain
// pi, duplicating the row and thrashing the file-keyed session index. The
// wrapper claim is authoritative; the duplicate is hidden, not pruned (its live
// bridge would rewrite it). Config roots (not just sessions dirs) cover profile
// trees like ~/.omp/profiles/<p>/agent/sessions.
const FOREIGN_CONFIG_ROOTS = (0, harnesses_1.listHarnesses)()
    .filter((descriptor) => descriptor.id !== 'pi')
    .flatMap((descriptor) => {
    const roots = [];
    try {
        // rootPath is <configRoot>/<agent>/sessions.
        roots.push(path.dirname(path.dirname(descriptor.rootPath())));
    }
    catch { /* Unresolvable host config leaves the pid/file check. */ }
    // A private root is directly a sessions directory, not a config tree.
    const privateRoot = (0, private_sessions_1.privateRootFor)(descriptor);
    if (privateRoot)
        roots.push(privateRoot);
    return roots;
})
    .filter((root) => root !== path.sep);
function underAnyRoot(file, roots) {
    if (typeof file !== 'string' || !path.isAbsolute(file))
        return false;
    const resolved = path.resolve(file);
    return roots.some((root) => resolved === root || resolved.startsWith(root + path.sep));
}
function withoutWrappedPiClaims(entries) {
    const wrapped = new Set();
    for (const entry of entries) {
        if (registryHarnessId(entry) === 'pi' || !entry.sessionFile)
            continue;
        wrapped.add(`${Number(entry.pid)}\0${entry.sessionFile}`);
    }
    return entries.filter((entry) => {
        if (registryHarnessId(entry) !== 'pi')
            return true;
        if (!entry.sessionFile)
            return true;
        if (wrapped.has(`${Number(entry.pid)}\0${entry.sessionFile}`))
            return false;
        // A pi claim inside another harness's config tree is the stock bridge in that
        // wrapper, even with no competing wrapper claim (manually launched wrapper).
        return !underAnyRoot(entry.sessionFile, FOREIGN_CONFIG_ROOTS);
    });
}
// Unversioned claims are accepted for upstream Pi only. Other harnesses must
// publish the full protocol-v2 claim, which their socket re-proves in hello.
function validRegistryClaimShape(input) {
    const entry = (0, wire_protocol_1.asRecord)(input);
    const wrapper = (0, wire_protocol_1.asRecord)(entry.wrapper);
    const harnessId = registryHarnessId(entry);
    if (harnessId === 'pi')
        return true;
    return Number(entry?.protocolVersion) >= 2
        && wrapper.harnessId === harnessId
        && entry?.harnessId === harnessId
        && typeof wrapper.name === 'string'
        && wrapper.name.length > 0
        && typeof wrapper.wrapperVersion === 'string'
        && wrapper.wrapperVersion.length > 0
        && typeof entry?.nativeSessionId === 'string'
        && entry.nativeSessionId.length > 0
        && entry.nativeSessionId === entry.sessionId
        && typeof entry?.bridgeInstanceId === 'string'
        && entry.bridgeInstanceId.length > 0
        && entry.bridgeInstanceId === entry.instanceId
        && typeof entry?.sessionFile === 'string'
        && entry.sessionFile.length > 0
        && typeof entry?.socketPath === 'string'
        && entry.socketPath.length > 0
        && typeof entry.pid === 'number' && Number.isInteger(entry.pid)
        && entry.pid > 1
        && hasOwn(entry, 'startTime')
        && !!entry.capabilities
        && typeof entry.capabilities === 'object'
        && !Array.isArray(entry.capabilities)
        && hasOwn(entry, 'spawnToken')
        && (entry.spawnToken === null
            || (typeof entry.spawnToken === 'string' && entry.spawnToken.length > 0));
}
function sameRegistryClaim(left, right) {
    if (!(0, helper_values_1.record)(left) || !(0, helper_values_1.record)(right))
        return false;
    const leftBridgeId = left.bridgeInstanceId || left.instanceId || null;
    const rightBridgeId = right.bridgeInstanceId || right.instanceId || null;
    return left.sessionId === right.sessionId
        && left.socketPath === right.socketPath
        && Number(left.pid) === Number(right.pid)
        && hasOwn(left, 'startTime') === hasOwn(right, 'startTime')
        && (!hasOwn(left, 'startTime') || String(left.startTime) === String(right.startTime))
        && leftBridgeId === rightBridgeId
        && registryHarnessId(left) === registryHarnessId(right)
        && (left.nativeSessionId || left.sessionId) === (right.nativeSessionId || right.sessionId)
        && Number(left.protocolVersion || 1) === Number(right.protocolVersion || 1)
        && left.sessionFile === right.sessionFile
        && (0, util_1.isDeepStrictEqual)(left.wrapper || null, right.wrapper || null)
        && (0, util_1.isDeepStrictEqual)(left.capabilities || null, right.capabilities || null)
        && left.waitsForSettled === right.waitsForSettled
        && hasOwn(left, 'spawnToken') === hasOwn(right, 'spawnToken')
        && (!hasOwn(left, 'spawnToken') || left.spawnToken === right.spawnToken);
}
/**
 * Re-reads before unlinking so a stale scan can't erase a new bridge's claim for
 * the same session. The socket is left alone: a replacement bridge may have bound it.
 */
function pruneRegisteredSession(entry) {
    invalidateRegistryCache();
    if (!(0, helper_values_1.record)(entry) || typeof entry.sessionId !== 'string' || !entry.sessionId || path.basename(entry.sessionId) !== entry.sessionId)
        return false;
    const file = typeof entry._registryPath === 'string' && entry._registryPath
        ? entry._registryPath : path.join(REGISTRY_DIR, `${entry.sessionId}.json`);
    let current;
    try {
        current = JSON.parse(fs.readFileSync(file, 'utf8'));
    }
    catch {
        return false;
    }
    if (!sameRegistryClaim(entry, current))
        return false;
    try {
        fs.unlinkSync(file);
        return true;
    }
    catch {
        return false;
    }
}
// These errors prove no connectable listener. Timeouts are excluded: a wedged but
// live bridge must not lose its claim to a lower-priority transport.
function pruneUnreachableRegisteredSession(entry, error) {
    const code = (0, wire_protocol_1.asRecord)(error).code;
    if (typeof code !== 'string' || !['ENOENT', 'ECONNREFUSED', 'ENOTSOCK'].includes(code))
        return false;
    return pruneRegisteredSession(entry);
}
function pruneMalformedRegistryEntry(file, inspected) {
    try {
        const current = JSON.parse(fs.readFileSync(file, 'utf-8'));
        if (!(0, util_1.isDeepStrictEqual)(current, inspected))
            return false;
        fs.unlinkSync(file);
        return true;
    }
    catch {
        return false;
    }
}
function scanRegistry() {
    ensureDirs();
    const out = [];
    let entries;
    try {
        entries = fs.readdirSync(REGISTRY_DIR);
    }
    catch {
        return out;
    }
    for (const name of entries) {
        if (!name.endsWith('.json'))
            continue;
        const file = path.join(REGISTRY_DIR, name);
        let entry;
        try {
            entry = JSON.parse(fs.readFileSync(file, 'utf-8'));
        }
        catch {
            continue;
        }
        if (!isRegistryEntry(entry) || !validRegistryClaimShape(entry)) {
            pruneMalformedRegistryEntry(file, entry);
            continue;
        }
        Object.defineProperty(entry, '_registryPath', { value: file });
        // Claims carry spawn tokens; tighten a copy an older bridge or relay wrote 0644.
        try {
            if (fs.statSync(file).mode & 0o077)
                fs.chmodSync(file, 0o600);
        }
        catch { }
        if (!fs.existsSync(entry.socketPath)) {
            pruneRegisteredSession(entry);
            continue;
        }
        if (hasOwn(entry, 'startTime')) {
            const identity = (0, process_identity_1.processIdentity)(Number(entry.pid));
            if (!identity || identity.startTime !== String(entry.startTime)) {
                pruneRegisteredSession(entry);
                continue;
            }
        }
        else if (entry.pid && !pidAlive(entry.pid)) {
            // v1 bridges publish no birth marker; destroying one still requires a handshake.
            pruneRegisteredSession(entry);
            continue;
        }
        out.push(entry);
    }
    return withoutWrappedPiClaims(out);
}
function pidAlive(pid) {
    try {
        process.kill(Number(pid), 0);
        return true;
    }
    catch (e) {
        return (0, wire_protocol_1.asRecord)(e).code === 'EPERM';
    }
}
function getRegisteredSession(sessionId) {
    const matches = listRegisteredSessions().filter(e => e.sessionId === sessionId);
    const pi = matches.filter(e => !e.protocolVersion || ((0, wire_protocol_1.asRecord)(e.wrapper).harnessId || e.harnessId) === 'pi');
    // Raw-id lookup is Pi-only; other harnesses must use (harnessId, nativeSessionId)
    // or an exact claim so a colliding native id can't hijack a Pi route.
    return pi.length === 1 ? pi[0] : null;
}
function getRegisteredSessionByNativeId(harnessId, nativeSessionId) {
    const matches = listRegisteredSessions().filter(e => registryHarnessId(e) === harnessId
        && (e.nativeSessionId || e.sessionId) === nativeSessionId);
    return matches.length === 1 ? matches[0] : null;
}
function getRegisteredSessionByClaim(claim) {
    return listRegisteredSessions().find(e => sameRegistryClaim(e, claim)) || null;
}
function refreshRegisteredSession(sessionId) {
    invalidateRegistryCache();
    return getRegisteredSession(sessionId);
}
/** A live bridge socket with the prompt/abort/model surface RPCSession exposes. */
class BridgeSession extends events_1.EventEmitter {
    constructor(registryEntry) {
        super();
        if (!isRegistryEntry(registryEntry))
            throw new TypeError('Invalid bridge registry entry');
        this.id = registryEntry.sessionId;
        this.protocolVersion = registryEntry.protocolVersion || 1;
        this.wrapper = registryEntry.wrapper || null;
        this.harnessId = registryHarnessId(registryEntry);
        this.nativeSessionId = requireNativeId(registryEntry.nativeSessionId || registryEntry.sessionId);
        this.bridgeInstanceId = registryEntry.bridgeInstanceId || registryEntry.instanceId || null;
        this.capabilities = (0, wire_protocol_1.asRecord)(registryEntry.capabilities);
        this.registryClaim = registryEntry;
        this.sessionFile = registryEntry.sessionFile;
        this.cwd = registryEntry.cwd;
        this.pid = registryEntry.pid;
        this.startTime = registryEntry.startTime;
        this.socketPath = registryEntry.socketPath;
        this.name = registryEntry.name || null;
        this.model = registryEntry.model || null;
        this.turnInProgress = !!registryEntry.turnInProgress;
        this.waitsForSettled = registryEntry.waitsForSettled === true;
        this.compacting = !!registryEntry.compacting;
        this.queueState = null;
        this.sideChat = null;
        this.runningToolCalls = new Map();
        // Populated inside _handle() before connect() resolves, so replayed bridge
        // state can't outrun server-side listeners on the first socket.
        this.extUIState = (0, extension_ui_state_1.createExtensionUIState)();
        this.alive = false;
        this.sock = null;
        this._nextId = 1;
        this._pending = new pending_requests_1.PendingRequests({ refusals: true });
        this.hello = null;
    }
    connect() {
        this.hello = null;
        return new Promise((resolve, reject) => {
            const sock = net.createConnection(this.socketPath);
            this.sock = sock;
            let settled = false;
            const requiresHelloProof = Number(this.registryClaim?.protocolVersion) >= 2;
            const cleanupConnectListeners = () => {
                clearTimeout(connectTimer);
                this.off('hello', onHello);
                this.off('protocol_error', onProtocolError);
            };
            const succeed = () => {
                if (settled)
                    return;
                settled = true;
                cleanupConnectListeners();
                resolve(this);
            };
            const fail = (error) => {
                if (settled)
                    return;
                settled = true;
                cleanupConnectListeners();
                reject(error);
            };
            const onHello = () => succeed();
            const onProtocolError = (error) => fail(error);
            if (requiresHelloProof) {
                this.once('hello', onHello);
                this.once('protocol_error', onProtocolError);
            }
            // A socket that never accepts (wedged pi) would hang every route; v2
            // sessions must also prove via hello that the socket matches the claim.
            const connectTimer = setTimeout(() => {
                if (!settled) {
                    fail(new Error('bridge connect timeout'));
                    sock.destroy();
                }
            }, 5000);
            sock.on('connect', () => {
                this.alive = true;
                if (!requiresHelloProof)
                    succeed();
            });
            sock.on('error', (err) => {
                this.alive = false;
                fail(err);
                // An unlistened 'error' would throw and crash the server; the following
                // 'close' drives cleanup anyway.
                if (this.listenerCount('error'))
                    this.emit('error', err);
            });
            sock.on('close', () => {
                this.alive = false;
                this._pending.failAll(new Error('socket closed'));
                this.emit('close');
            });
            sock.on('data', (0, line_splitter_1.createJsonLineSplitter)((msg) => { this._handle(msg); }));
        });
    }
    /** v1 claims predate claim-bound identity; v2 claims are immutable and proved by hello. */
    get legacyClaim() {
        return Number(this.registryClaim.protocolVersion || 1) < 2;
    }
    _validateV2Hello(msg) {
        if (this.legacyClaim)
            return null;
        const claim = this.registryClaim;
        const mismatch = !validRegistryClaimShape(claim)
            || !validRegistryClaimShape(msg)
            || !sameRegistryClaim(msg, claim);
        if (!mismatch)
            return null;
        const error = new Error('bridge hello does not match the selected registry claim');
        error.code = 'EPROTO';
        return error;
    }
    _handle(input) {
        const frame = (0, wire_protocol_1.decodeBridgeFrame)(input);
        if (!frame)
            return;
        // A v2 socket must prove the claim before any event mutates it or replay
        // state, or a pre-hello switch could rewrite what hello is compared against.
        if (frame.kind !== 'hello' && !this.legacyClaim && !this.hello)
            return;
        if (frame.kind === 'hello') {
            const msg = frame.hello;
            const protocolError = this._validateV2Hello(msg);
            if (protocolError) {
                this.emit('protocol_error', protocolError);
                try {
                    this.sock?.destroy();
                }
                catch { }
                return;
            }
            const nextNativeId = msg.nativeSessionId || msg.sessionId || this.nativeSessionId;
            if (!(0, session_key_1.validSessionId)(nextNativeId)) {
                const error = Object.assign(new Error('bridge hello has an invalid native session id'), { code: 'EPROTO' });
                this.emit('protocol_error', error);
                try {
                    this.sock?.destroy();
                }
                catch { }
                return;
            }
            this.hello = msg;
            // Only v1 bridges may refresh identity from hello.
            if (this.legacyClaim) {
                this.protocolVersion = msg.protocolVersion || this.protocolVersion;
                this.wrapper = msg.wrapper || this.wrapper;
                this.harnessId = (0, wire_protocol_1.asRecord)(msg.wrapper).harnessId || msg.harnessId || this.harnessId;
                this.nativeSessionId = nextNativeId;
                this.bridgeInstanceId = msg.bridgeInstanceId || msg.instanceId || this.bridgeInstanceId;
                if ((0, helper_values_1.record)(msg.capabilities))
                    this.capabilities = msg.capabilities;
            }
            this.turnInProgress = !!msg.turnInProgress;
            this.waitsForSettled = msg.waitsForSettled === true || this.waitsForSettled;
            this.compacting = !!msg.compacting;
            if (msg.model)
                this.model = msg.model;
            if (msg.name)
                this.name = msg.name;
            if (msg.contextUsage)
                this.contextUsage = msg.contextUsage;
            if (msg.fastMode !== undefined)
                this.fastMode = msg.fastMode;
            // Replayed by the SSE route to (re)connecting clients: the bridge only sends
            // hello once, when our socket connects.
            this.queueState = msg.queue || null;
            this.sideChat = (0, wire_protocol_1.decodeSideChat)(msg.sideChat);
            this.emit('hello', msg);
            return;
        }
        if (frame.kind === 'response') {
            const msg = frame.response;
            this._pending.settle(msg.id, msg.success, msg.data, msg.error ?? undefined);
            return;
        }
        if (frame.kind === 'event') {
            const ev = frame.event;
            const data = (0, wire_protocol_1.asRecord)(frame.data);
            const switchedId = ev === 'session_switch' && (0, session_key_1.validSessionId)(data.sessionId) ? data.sessionId : null;
            // An identity-less switch only clears replay state; never adopt a malformed id,
            // but tell readers the bridge moved somewhere unroutable (pd-tzro).
            if (ev === 'session_switch' && data.sessionId && !switchedId) {
                this.emit('session_switch_rejected', frame.data);
                return;
            }
            (0, running_tool_calls_1.trackRunningToolCalls)(this.runningToolCalls, ev, {
                toolCallId: typeof data.toolCallId === 'string' ? data.toolCallId : undefined,
                toolName: typeof data.toolName === 'string' ? data.toolName : undefined,
                startedAt: typeof data.startedAt === 'number' || typeof data.startedAt === 'string' ? data.startedAt : undefined,
                args: data.args, partialResult: data.partialResult,
            });
            if (ev === 'agent_start' || ev === 'turn_start')
                this.turnInProgress = true;
            else if (ev === 'agent_settled')
                this.turnInProgress = false;
            else if ((ev === 'turn_end' || ev === 'agent_end') && !this.waitsForSettled)
                this.turnInProgress = false;
            else if (ev === 'compaction_start')
                this.compacting = true;
            else if (ev === 'compaction_end')
                this.compacting = false;
            else if (ev === 'queue_update')
                this.queueState = frame.data;
            else if (ev === 'side_chat')
                this.sideChat = (0, wire_protocol_1.decodeSideChat)(data.sideChat);
            else if (ev === 'side_chat_delta')
                this.sideChat = withSideChatDelta(this.sideChat, frame.data);
            if (ev === 'session_switch') {
                // Clear session-owned live state before listeners re-key; identity is
                // updated after emit so listeners can still use the previous native id.
                this.turnInProgress = false;
                this.compacting = false;
                this.queueState = null;
                this.sideChat = null;
                this.runningToolCalls.clear();
            }
            (0, extension_ui_state_1.reduceExtensionUIState)(this.extUIState, ev, frame.data);
            this.emit(ev, frame.data);
            if (switchedId) {
                this.id = switchedId;
                this.nativeSessionId = switchedId;
                if (data.sessionFile)
                    this.sessionFile = data.sessionFile;
                if (data.cwd)
                    this.cwd = data.cwd;
                // The pool validates reused connections against the route's claim, so
                // adopt the new identity or the next request closes this healthy socket.
                if (this.registryClaim) {
                    this.registryClaim.sessionId = switchedId;
                    this.registryClaim.nativeSessionId = data.sessionId;
                    if (data.sessionFile)
                        this.registryClaim.sessionFile = data.sessionFile;
                    if (data.cwd)
                        this.registryClaim.cwd = data.cwd;
                }
            }
        }
    }
    waitForHello({ timeout = 2000 } = {}) {
        if (this.hello)
            return Promise.resolve(this.hello);
        if (!this.alive)
            return Promise.reject(new Error('bridge disconnected before hello'));
        return new Promise((resolve, reject) => {
            let timer;
            const cleanup = () => {
                clearTimeout(timer);
                this.off('hello', onHello);
                this.off('close', onClose);
            };
            const onHello = (hello) => {
                if (!(0, helper_values_1.record)(hello))
                    return;
                cleanup();
                resolve(hello);
            };
            const onClose = () => { cleanup(); reject(new Error('bridge disconnected before hello')); };
            this.once('hello', onHello);
            this.once('close', onClose);
            timer = setTimeout(() => {
                cleanup();
                reject(new Error(`bridge hello timed out after ${timeout}ms`));
            }, timeout);
        });
    }
    // Without a timeout a wedged extension host leaves the HTTP request hanging.
    send(command, params = {}, { timeout = 30000 } = {}) {
        if (this.bounceExecuting && !command.startsWith('get_')
            && !['guarded_reload', 'tree_read', 'tree_leaf', 'share_snapshot'].includes(command)) {
            return Promise.reject(new Error('A safe bulk operation is executing; wait for its result.'));
        }
        if (!this.alive || !this.sock)
            return Promise.reject(new Error('not connected'));
        const id = this._nextId++;
        const promise = this._pending.track(id, { timeout, label: `bridge ${command}` });
        try {
            this.sock.write(JSON.stringify({ id, command, ...params }) + '\n');
        }
        catch (e) {
            this._pending.fail(id, e);
        }
        // Lets OMP tree commands place an explicit queued barrier before a host action.
        return Object.assign(promise, { requestId: id });
    }
    prompt(message, opts = {}) {
        const params = { message };
        if (opts.deliverAs)
            params.deliverAs = opts.deliverAs;
        if (opts.images?.length)
            params.images = opts.images;
        return this.send('prompt', params, { timeout: 120000 });
    }
    /**
     * Input for a session that may be mid-turn (form answers): the bridge
     * decides at admission, a follow-up during a turn, else a prompt, and
     * answers `{ queued, admitted }`. Null when this bridge predates the mode.
     */
    promptOrFollowUp(message) {
        if (this.capabilities.followUpIfBusy !== true)
            return null;
        return this.send('prompt', { message, deliverAs: 'followUpIfBusy' }, { timeout: 120000 });
    }
    steer(message, opts = {}) {
        const params = { message };
        if (opts.images?.length)
            params.images = opts.images;
        return this.send('steer', params);
    }
    abort() { return this.send('abort'); }
    compact(instructions) { return this.send('compact', { instructions }); }
    cancelQueued(kind, index, text) { return this.send('cancel_queued', { kind, index, text }); }
    setModel(provider, modelId) { return this.send('set_model', { model: `${provider}/${modelId}` }); }
    setName(name) { return this.send('set_session_name', { name }); }
    getCommands() { return this.send('get_commands'); }
    getAvailableModels() { return this.send('get_available_models'); }
    getShareSnapshot() { return this.send('share_snapshot'); }
    setThinkingLevel(level) { return this.send('set_thinking_level', { level }); }
    setFastMode(target) {
        const mode = typeof target === 'boolean' ? (target ? 'fast' : 'off') : target;
        // Omit `enabled` for ultrafast so older bridges reject rather than silently falling back to priority.
        return this.send('set_fast_mode', mode === 'ultrafast' ? { mode } : { mode, enabled: mode === 'fast' });
    }
    // The answer streams via `side_chat` / `side_chat_delta`, so the default timeout suffices.
    sideChatAsk(question, chatId) {
        return this.send('side_chat_ask', chatId ? { question, chatId } : { question });
    }
    sideChatCancel(chatId) { return this.send('side_chat_cancel', { chatId }); }
    sideChatClose(chatId) { return this.send('side_chat_close', { chatId }); }
    runCommand(message, deliverAs) {
        return this.send('run_command', { message, deliverAs });
    }
    readTree() { return this.send('tree_read', {}, { timeout: 10000 }); }
    // Bridges without tree_leaf answer "unknown command"; callers fall back to readTree().
    readTreeLeaf() { return this.send('tree_leaf', {}, { timeout: 10000 }); }
    // Branch summaries are a full LLM call: long timeout.
    navigateTree(targetId, opts = {}) {
        const params = { targetId };
        if (opts.summarize)
            params.summarize = true;
        if (opts.customInstructions)
            params.customInstructions = opts.customInstructions;
        if (opts.label)
            params.label = opts.label;
        return this.send('navigate_tree', params, { timeout: 180000 });
    }
    treeNavigate(targetId, opts = {}) {
        const params = { targetId };
        if (opts.summarize)
            params.summarize = true;
        return this.send('tree_navigate', params, { timeout: 180000 });
    }
    branchTree(targetId) {
        return this.send('branch', { targetId }, { timeout: 180000 });
    }
    respondExtensionUI(requestId, response) { return this.send('extension_ui_response', { requestId, ...response }); }
    close() {
        this.alive = false;
        if (this.sock) {
            try {
                this.sock.end();
            }
            catch { }
            this.sock = null;
        }
    }
}
// One connection per exact registry claim, reused while anything subscribes.
const connections = new Map();
function connectionKey(entry) {
    return entry.bridgeInstanceId || entry.instanceId
        ? `${registryHarnessId(entry)}:${entry.bridgeInstanceId || entry.instanceId}`
        : `v1:${entry.sessionId}:${entry.socketPath}`;
}
async function getBridgeSession(sessionId) {
    const entry = typeof sessionId === 'object' ? getRegisteredSessionByClaim(sessionId) : getRegisteredSession(sessionId);
    if (!entry)
        throw new Error(`session ${typeof sessionId === 'string' ? sessionId : 'claim'} not registered or ambiguous`);
    const key = connectionKey(entry);
    let promise = connections.get(key);
    if (promise) {
        const sess = await promise;
        if (sess.alive && sameRegistryClaim(sess.registryClaim, entry))
            return sess;
        if (sess.alive)
            sess.close();
        connections.delete(key);
    }
    const sess = new BridgeSession(entry);
    promise = sess.connect().then(() => sess);
    connections.set(key, promise);
    promise.catch(() => {
        if (connections.get(key) === promise)
            connections.delete(key);
    });
    sess.on('close', () => {
        if (connections.get(key) === promise)
            connections.delete(key);
    });
    return promise;
}
module.exports = {
    REGISTRY_DIR,
    listRegisteredSessions,
    invalidateRegistryCache,
    getRegisteredSession,
    getRegisteredSessionByNativeId,
    getRegisteredSessionByClaim,
    refreshRegisteredSession,
    validRegistryClaimShape,
    sameRegistryClaim,
    pruneRegisteredSession,
    pruneUnreachableRegisteredSession,
    getBridgeSession,
    BridgeSession,
    pidAlive,
    processIdentity: process_identity_1.processIdentity,
    processIdentityAlive: process_identity_1.processIdentityAlive,
};
