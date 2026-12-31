// Generated from src/core/relay-handlers.ts; edit that source and run npm run build:core.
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
exports.CU_PROXY_RESPONSE_TIMEOUT_MS = void 0;
exports.namesVaultBridgeRoute = namesVaultBridgeRoute;
exports.namesAlertsRoute = namesAlertsRoute;
exports.namesPageForms = namesPageForms;
exports.namesCuRoute = namesCuRoute;
exports.inspectOmpModelsRelayPath = inspectOmpModelsRelayPath;
exports.namesOmpModelsRoute = namesOmpModelsRoute;
exports.buildHubCuReadHeaders = buildHubCuReadHeaders;
exports.buildHubCuSpacesHttpHeaders = buildHubCuSpacesHttpHeaders;
exports.buildHubCuWsHeaders = buildHubCuWsHeaders;
exports.encodedAssetPath = encodedAssetPath;
exports.relayFirstResponse = relayFirstResponse;
exports.createRelayHandlers = createRelayHandlers;
const path = require("path");
const hostIdentity = require("./host-identity");
const remoteHosts = __importStar(require("./remote-hosts"));
const access_handlers_1 = require("./access-handlers");
const artifact_isolation_1 = require("./artifact-isolation");
const cu_handlers_1 = require("./cu-handlers");
const helper_values_1 = require("./helper-values");
const wire_protocol_1 = require("./wire-protocol");
const page_forms_1 = require("./page-forms");
const private_access_1 = require("./private-access");
const reviews_1 = require("./reviews");
/**
 * Matches any `/hosts/:name/api` suffix that a downstream hop could interpret
 * as a `/api/vault/bridge` route (case-insensitively, after repeated percent
 * decoding, backslash conversion, duplicate-slash collapse, and dot-segment
 * normalization). Undecodable paths fail closed as a match.
 */
function namesVaultBridgeRoute(rawPath) {
    const pathname = rawPath.split('?')[0];
    let decoded = pathname;
    for (let round = 0; round < 3; round++) {
        let next;
        try {
            next = decodeURIComponent(decoded);
        }
        catch {
            return true;
        }
        if (next === decoded)
            break;
        decoded = next;
    }
    const slashed = decoded.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
    const normRoot = path.posix.normalize(slashed.startsWith('/') ? slashed : `/${slashed}`).toLowerCase();
    const normApi = path.posix.normalize(`/api/${slashed.replace(/^\/+/, '')}`).toLowerCase();
    return /^\/(?:api\/)?vault\/bridge(?:\/|$)/.test(normRoot)
        || /^\/(?:api\/)?vault\/bridge(?:\/|$)/.test(normApi)
        || /^\/hosts\/[^/]+\/(?:api\/)?vault\/bridge(?:\/|$)/.test(normRoot);
}
/**
 * Matches any `/hosts/:name/api` suffix that a downstream hop could interpret
 * as a `/api/alerts` route (case-insensitively, after repeated percent
 * decoding, backslash conversion, duplicate-slash collapse, and dot-segment
 * normalization). Undecodable paths fail closed as a match.
 */
function namesAlertsRoute(rawPath) {
    const pathname = rawPath.split('?')[0];
    let decoded = pathname;
    for (let round = 0; round < 3; round++) {
        let next;
        try {
            next = decodeURIComponent(decoded);
        }
        catch {
            return true;
        }
        if (next === decoded)
            break;
        decoded = next;
    }
    const slashed = decoded.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
    const normRoot = path.posix.normalize(slashed.startsWith('/') ? slashed : `/${slashed}`).toLowerCase();
    const normApi = path.posix.normalize(`/api/${slashed.replace(/^\/+/, '')}`).toLowerCase();
    return /^\/(?:api\/)?alerts(?:\/|$)/.test(normRoot)
        || /^\/(?:api\/)?alerts(?:\/|$)/.test(normApi)
        || /^\/hosts\/[^/]+\/(?:api\/)?alerts(?:\/|$)/.test(normRoot);
}
/**
 * Whether a generic-proxy path reaches the owner's page-form routes as any
 * hop could read it: Express matches routes case-insensitively, and a
 * normalizing proxy may decode (repeatedly), turn backslashes into slashes and
 * collapse repeated slashes. An undecodable path is treated as a match.
 */
function namesPageForms(path) {
    let decoded = path;
    for (let round = 0; round < 3; round++) {
        let next;
        try {
            next = decodeURIComponent(decoded);
        }
        catch {
            return true;
        }
        if (next === decoded)
            break;
        decoded = next;
    }
    return /(?:^|\/)page-forms(?:\/|$)/.test(decoded.replace(/\\/g, '/').replace(/\/{2,}/g, '/').toLowerCase());
}
/**
 * Matches any `/hosts/:name/api` suffix that a downstream hop could interpret
 * as a `/api/cu` route (case-insensitively, after repeated percent decoding,
 * backslash conversion, duplicate-slash collapse, and dot-segment normalization)
 * so CU requests never bypass the hub's header allowlist, CSRF guard, Spaces
 * route allowlist, or `/api/cu/fill/*` block. Undecodable paths fail closed.
 */
function namesCuRoute(reqPath) {
    const pathname = reqPath.split('?')[0];
    let decoded = pathname;
    for (let round = 0; round < 3; round++) {
        let next;
        try {
            next = decodeURIComponent(decoded);
        }
        catch {
            return true;
        }
        if (next === decoded)
            break;
        decoded = next;
    }
    const slashed = decoded.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
    const normRoot = path.posix.normalize(slashed.startsWith('/') ? slashed : `/${slashed}`).toLowerCase();
    const normApi = path.posix.normalize(`/api/${slashed.replace(/^\/+/, '')}`).toLowerCase();
    return /^\/(?:api\/)?cu(?:\/|$)/.test(normRoot)
        || /^\/(?:api\/)?cu(?:\/|$)/.test(normApi)
        || /^\/hosts\/[^/]+\/(?:api\/)?cu(?:\/|$)/.test(normRoot);
}
const DOT_SEGMENT_RE = /(?:^|[\\/])\.\.?(?:[\\/]|$)/;
const ENCODED_DOT_OR_SEP_RE = /%(?:2e|2f|5c)/i;
/**
 * Classifies a `/hosts/:name/` or `/hosts/:name/api` path against local-only `/omp-models` routes:
 * - `'reject_400'` when the path contains dot segments or encoded `%2e`/`%2f`/`%5c`
 *   (any case) and matches `omp-models` after decoding and normalisation (or fails decoding);
 * - `'block_501'` when the decoded, normalised path targets `/omp-models`;
 * - `'ok'` otherwise.
 */
function inspectOmpModelsRelayPath(rawPath) {
    const pathname = rawPath.split('?')[0];
    let suspicious = DOT_SEGMENT_RE.test(pathname) || ENCODED_DOT_OR_SEP_RE.test(pathname);
    let decoded = pathname;
    for (let round = 0; round < 3; round++) {
        let next;
        try {
            next = decodeURIComponent(decoded);
        }
        catch {
            return 'reject_400';
        }
        if (next === decoded)
            break;
        if (DOT_SEGMENT_RE.test(next) || ENCODED_DOT_OR_SEP_RE.test(next))
            suspicious = true;
        decoded = next;
    }
    const slashed = decoded.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
    const normRoot = path.posix.normalize(slashed.startsWith('/') ? slashed : `/${slashed}`).toLowerCase();
    const normApi = path.posix.normalize(`/api/${slashed.replace(/^\/+/, '')}`).toLowerCase();
    const matches = /^\/(?:api\/)?omp-models(?:\/|$)/.test(normRoot)
        || /^\/(?:api\/)?omp-models(?:\/|$)/.test(normApi)
        || /^\/hosts\/[^/]+\/(?:api\/)?omp-models(?:\/|$)/.test(normRoot);
    if (matches) {
        return suspicious ? 'reject_400' : 'block_501';
    }
    return 'ok';
}
/** Matches `/omp-models` routes, which are strictly local-host only (never proxied to peers). */
function namesOmpModelsRoute(reqPath) {
    return inspectOmpModelsRelayPath(reqPath) !== 'ok';
}
const HUB_CU_READ_HEADERS = [
    'accept',
    'accept-language',
    'cache-control',
    'last-event-id',
    'user-agent',
];
// The WebSocket handshake for CU media; Connection is set downstream.
const HUB_WS_HEADERS = [
    'upgrade',
    'sec-websocket-key',
    'sec-websocket-version',
    'sec-websocket-protocol',
];
// A terminal also carries the peer's PIN unlock (CU media never does).
const HUB_TERMINAL_WS_HEADERS = [...HUB_WS_HEADERS, private_access_1.PRIVATE_UNLOCK_HEADER];
// The generic /hosts/:name/api relay forwards only what peer routes read, so the
// hub's cookies, Cf-Access-*, forwarded-identity headers and Authorization (the
// peer bearer replaces it downstream) never reach a peer.
const HUB_API_RELAY_HEADERS = [
    'accept', 'accept-encoding', 'content-type', 'content-length', 'content-encoding',
    'if-none-match', 'if-modified-since', 'range', 'if-range', 'last-event-id',
    private_access_1.PRIVATE_UNLOCK_HEADER,
    reviews_1.REVIEW_CLIENT_HEADER,
    'x-pi-dish-session-id', 'x-pi-dish-session-source',
];
const HUB_CU_RESPONSE_HEADERS = {
    json: ['content-type', 'content-length', 'cache-control'],
    sse: ['content-type', 'content-length', 'cache-control', 'x-accel-buffering'],
    'grpc-web': ['content-type', 'content-length', 'cache-control', 'grpc-status', 'grpc-message', 'grpc-encoding', 'grpc-status-details-bin'],
};
// The only peer headers a relayed WebSocket handshake (terminal or CU media) returns.
const HUB_WS_RESPONSE_HEADERS = new Set([
    'upgrade',
    'connection',
    'sec-websocket-accept',
    'sec-websocket-protocol',
]);
function mimeEssence(header) {
    const raw = Array.isArray(header) ? header[0] : header;
    if (typeof raw !== 'string')
        return '';
    return raw.split(';')[0].trim().toLowerCase();
}
function isAllowedCuResponse(kind, status, contentType) {
    if (!Number.isInteger(status) || status < 200 || status >= 600)
        return false;
    if (status >= 300 && status < 400)
        return false;
    const mime = mimeEssence(contentType);
    if (kind === 'json')
        return mime === 'application/json';
    if (kind === 'sse') {
        if (status === 200)
            return mime === 'text/event-stream';
        return status >= 400 && mime === 'application/json';
    }
    const isGrpcWeb = mime === 'application/grpc-web'
        || mime === 'application/grpc-web+proto'
        || mime === 'application/grpc-web-text'
        || mime === 'application/grpc-web-text+proto';
    if (status === 200)
        return isGrpcWeb;
    return status >= 400 && (isGrpcWeb || mime === 'application/json');
}
function copyAllowlistedCuResponseHeaders(peerRes, res, kind) {
    const nominated = (0, cu_handlers_1.connectionNominatedHeaders)(peerRes.headers.connection);
    for (const name of HUB_CU_RESPONSE_HEADERS[kind]) {
        if (nominated.has(name))
            continue;
        const value = peerRes.headers[name];
        if (value !== undefined)
            res.setHeader(name, value);
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
}
function allowlistHeaders(incoming, allowed, options = {}) {
    const nominated = (0, cu_handlers_1.connectionNominatedHeaders)(incoming.connection);
    if (options.keepUpgradeToken)
        nominated.delete('upgrade');
    const out = {};
    for (const name of allowed) {
        if (nominated.has(name))
            continue;
        const value = incoming[name];
        if (value !== undefined)
            out[name] = value;
    }
    return out;
}
/** Strict hub->guest header allowlist for CU control-plane GET/SSE requests. */
function buildHubCuReadHeaders(incoming) {
    return {
        ...allowlistHeaders(incoming, HUB_CU_READ_HEADERS),
        'accept-encoding': 'identity',
    };
}
/** Strict hub->guest header allowlist for CU Spaces gRPC-Web POST requests. */
function buildHubCuSpacesHttpHeaders(incoming) {
    return {
        ...allowlistHeaders(incoming, cu_handlers_1.ALLOWED_SPACES_REQUEST_HEADERS),
        'accept-encoding': 'identity',
    };
}
/** Strict hub->guest header allowlist for CU `/media` WebSocket upgrades. */
function buildHubCuWsHeaders(incoming) {
    return allowlistHeaders(incoming, HUB_WS_HEADERS, { keepUpgradeToken: true });
}
/**
 * A page asset path (already decoded by Express) re-encoded segment by segment
 * for the owner, or null when a hop could read it as different path
 * structure. Redundant separators collapse, as they do when the owner serves
 * the file itself. A segment is refused when it, or any further decode of it,
 * is a dot segment, holds a control character, decodes to a separator, or has
 * a dot part between backslashes (some hops treat `\` as `/`). Literal `%` and
 * `\` names otherwise pass, encoded.
 */
function encodedAssetPath(rest) {
    if (rest === '' || rest === '/')
        return rest;
    if (!rest.startsWith('/'))
        return null;
    const segments = rest.slice(1).split('/').filter(segment => segment !== '');
    if (segments.some(unsafeSegment))
        return null;
    const trailing = rest.endsWith('/') && segments.length ? '/' : '';
    return `/${segments.map(encodeURIComponent).join('/')}${trailing}`;
}
function unsafeSegment(segment) {
    let reading = segment;
    for (let round = 0; round < 4; round++) {
        if (/[\u0000-\u001f\u007f]/.test(reading) || (round > 0 && reading.includes('/')))
            return true;
        if (reading.split('\\').some(part => part === '.' || part === '..'))
            return true;
        let next;
        try {
            next = decodeURIComponent(reading);
        }
        catch {
            return false;
        }
        if (next === reading)
            return false;
        reading = next;
    }
    return true;
}
const PROXY_TERMINAL_PATH_RE = /^\/hosts\/([^/]+)\/api\/sessions\/[^/]+\/terminal$/;
const PROXY_CU_SPACES_PATH_RE = /^\/hosts\/([^/]+)\/api\/cu\/spaces(\/.*)$/;
const PROXY_RESPONSE_TIMEOUT_MS = 10_000;
// Hub CU relay headroom over guest spaces proxy (10s) and broker (8s).
exports.CU_PROXY_RESPONSE_TIMEOUT_MS = 15_000;
const MAX_CU_MUTATION_BODY_BYTES = 64 * 1024;
const CU_READ_PATHS = new Set(['/cu/status', '/cu/stream', '/cu/audit']);
const CU_MUTATION_PATHS = new Set(['/cu/takeover', '/cu/heartbeat', '/cu/release', '/cu/viewer/ticket']);
const HOSTS_PROBE_DEADLINE_MS = 3000;
// Peer response headers a relayed HTTP reply may carry to the browser. Anything
// else (Set-Cookie, Location, HSTS, CORS, hop-by-hop) would act on this hub's
// origin, so it is dropped and the hub's own headers apply.
const RELAY_RESPONSE_HEADERS = [
    // Body framing and range/video reads (model-view-data reads Content-Range/Length).
    'content-type', 'content-length', 'content-encoding', 'content-range', 'accept-ranges',
    // Revalidation and downloads (review inbox ETag, export Content-Disposition).
    'etag', 'last-modified', 'cache-control', 'vary', 'content-disposition',
    // SSE buffering hint and a 405's method list.
    'x-accel-buffering', 'allow',
    // Restrictions the peer puts on its own document (a raw SVG file, a
    // file-rendered page): they only narrow what that response may do.
    'content-security-policy', 'referrer-policy',
];
// Lists that accumulate: the hub's CORS `Vary: Origin` and its own CSP survive the peer's.
const RELAY_APPENDED_HEADERS = { vary: true, 'content-security-policy': true };
// The one reply a relayed API call opens unsandboxed: a full 200 to a GET whose
// type is a single video/* (Chrome leaves a sandboxed video document unloaded,
// and a video runs no script). A 304 or 206 is never exempt: revalidation keeps
// the cached body and type but takes the new CSP. A comma could smuggle a second
// type past this (Fetch reads the last), so none is allowed.
const UNSANDBOXED_RELAY_TYPE = /^video\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;
// The request promise includes SSH setup, so deadlines arm only once it yields a
// request; any response clears both the socket inactivity timeout and response
// deadline for good (idle SSE streams included). During a large upload, the
// upstream socket's native inactivity timeout counts real kernel I/O so actively
// draining uploads stay alive while stalled uploads and post-finish hangs time out.
function relayFirstResponse(opening, timeoutMs, send, respond, onFailure, classifyError) {
    let settled = false;
    const fail = (reason) => {
        if (settled)
            return;
        settled = true;
        onFailure(reason);
    };
    const error = (cause) => fail(classifyError ? classifyError(cause) : undefined);
    opening.then((upstream) => {
        let setupTimer = null;
        let responseTimer = null;
        let activeSocket = null;
        let connectHandler = null;
        const clearSetupTimer = () => {
            if (setupTimer !== null) {
                clearTimeout(setupTimer);
                setupTimer = null;
            }
        };
        const clearResponseTimer = () => {
            if (responseTimer !== null) {
                clearTimeout(responseTimer);
                responseTimer = null;
            }
        };
        const clearSocketTimeout = () => {
            if (!activeSocket)
                return;
            activeSocket.removeListener('timeout', onTimeout);
            if (connectHandler) {
                activeSocket.removeListener('connect', connectHandler);
                connectHandler = null;
            }
            if (typeof activeSocket.setTimeout === 'function')
                activeSocket.setTimeout(0);
            activeSocket = null;
        };
        const disarm = () => {
            clearSetupTimer();
            clearResponseTimer();
            clearSocketTimeout();
        };
        const onTimeout = () => {
            if (settled)
                return;
            disarm();
            try {
                upstream.destroy();
            }
            catch { }
            fail('timeout');
        };
        const armResponseDeadline = () => {
            if (settled || responseTimer !== null)
                return;
            responseTimer = setTimeout(onTimeout, timeoutMs);
        };
        const attachSocket = (socket) => {
            if (settled || activeSocket === socket)
                return;
            clearSocketTimeout();
            activeSocket = socket;
            if (typeof socket.setTimeout === 'function') {
                socket.setTimeout(timeoutMs);
                socket.on('timeout', onTimeout);
                if (!socket.connecting) {
                    clearSetupTimer();
                    clearResponseTimer();
                    if (upstream.writableFinished)
                        armResponseDeadline();
                }
                else {
                    clearResponseTimer();
                    connectHandler = () => {
                        connectHandler = null;
                        if (settled)
                            return;
                        clearSetupTimer();
                        if (upstream.writableFinished)
                            armResponseDeadline();
                    };
                    socket.once('connect', connectHandler);
                }
            }
        };
        setupTimer = setTimeout(onTimeout, timeoutMs);
        if (upstream.socket)
            attachSocket(upstream.socket);
        else
            upstream.once('socket', attachSocket);
        upstream.once('finish', () => {
            if (settled)
                return;
            if (activeSocket && !activeSocket.connecting)
                armResponseDeadline();
        });
        upstream.on('error', (cause) => { disarm(); error(cause); });
        upstream.once('close', disarm);
        upstream.on('response', (peerRes) => {
            disarm();
            if (settled)
                return peerRes.resume();
            settled = true;
            respond(peerRes);
        });
        send(upstream);
    }).catch(error);
}
// Riding out a short pause (an event-loop stall, a Tailscale path switch) inside
// the caller's time limit: a connection not open after CONNECT_TIMEOUT_MS is
// redialed, a refused one after REDIAL_SPACING_MS. No dial starts with less than
// CONNECT_TIMEOUT_MS of the limit left.
const CONNECT_TIMEOUT_MS = 3000;
const REDIAL_SPACING_MS = 1000;
const MAX_DIALS = 4;
// A gateway's own answer says nothing about the host behind it.
const GATEWAY_STATUSES = new Set([502, 503, 504]);
// Reads known to change nothing on the host, spelled as pi-dish clients spell
// them. Any other path, however close, is sent once. Left out on purpose: `diff`
// (each read retires the last snapshot), `diff/patch` (renews it), `host/health`
// (moves the CPU sample), `tree` (may migrate the file), `files` (builds an index).
const REPEATABLE_READ_RE = /^\/api\/(?:host|search|session-spawns\/[^/?]+|sessions(?:\/resolve|\/[^/?]+\/(?:messages(?:\/[^/?]+\/(?:images|media)\/[^/?]+)?|stats|lineage|related|artifacts|search|file(?:\/content)?))?)(?:\?|$)/;
const isRead = (method) => method === 'GET' || method === 'HEAD';
/**
 * One relayed request, redialed while its connection never opened. After that
 * only a repeatable request gets another try: one duplicate for its last
 * CONNECT_TIMEOUT_MS, beside the first, whichever answers first winning. Every
 * attempt feeds the host's reachability. The returned function drops the
 * request when its client left.
 */
function relayToHost(remote, relay) {
    const { timeoutMs, repeatable } = relay;
    const live = new Set();
    // A host already down gets one try per backoff slot, not a full ride-out.
    const maxDials = remoteHosts.isDown(remote) ? 1 : MAX_DIALS;
    let dials = 0;
    let begunAt = 0;
    let sent = false;
    let settled = false;
    let nextDial;
    let deadline;
    let lastReason;
    const timedOut = () => Object.assign(new Error('relay timeout'), { code: 'ETIMEDOUT' });
    const settle = () => {
        settled = true;
        clearTimeout(nextDial);
        clearTimeout(deadline);
        for (const upstream of live)
            upstream.destroy();
        live.clear();
    };
    const dialAt = (at) => {
        if (dials >= maxDials || at - begunAt > timeoutMs - CONNECT_TIMEOUT_MS || remoteHosts.isDown(remote))
            return false;
        clearTimeout(nextDial);
        nextDial = setTimeout(redial, at - Date.now());
        return true;
    };
    // The host may have been marked down, removed or repointed while this waited.
    // A replacement endpoint never receives a request meant for the old one.
    const redial = () => {
        if (!remoteHosts.isDown(remote) && remoteHosts.getRemote(remote.name) === remote) {
            dial();
            return;
        }
        if (live.size)
            return;
        settle();
        relay.onFailure(lastReason, sent);
    };
    function dial() {
        dials++;
        const startedAt = Date.now();
        let request = null;
        let opened = false;
        let connectTimer;
        relayFirstResponse(remoteHosts.request(remote, {
            method: relay.method, path: relay.path, headers: relay.headers, freshConnection: !repeatable,
        }), timeoutMs, (upstream) => {
            if (settled) {
                upstream.destroy();
                return;
            }
            request = upstream;
            live.add(upstream);
            // The clock starts here: an ssh forward's own setup has its own limits.
            if (!begunAt) {
                begunAt = Date.now();
                if (repeatable)
                    deadline = setTimeout(() => { for (const one of live)
                        one.destroy(timedOut()); }, timeoutMs);
            }
            connectTimer = setTimeout(() => upstream.destroy(timedOut()), CONNECT_TIMEOUT_MS);
            const open = () => {
                clearTimeout(connectTimer);
                if (settled || upstream.destroyed)
                    return;
                opened = sent = true;
                relay.send(upstream);
                const duplicateAt = begunAt + timeoutMs - CONNECT_TIMEOUT_MS;
                if (repeatable && live.size === 1 && duplicateAt > Date.now())
                    dialAt(duplicateAt);
            };
            const onSocket = (socket) => { if (socket.connecting)
                socket.once('connect', open);
            else
                open(); };
            if (upstream.socket)
                onSocket(upstream.socket);
            else
                upstream.once('socket', onSocket);
        }, (peerRes) => {
            if (!GATEWAY_STATUSES.has(peerRes.statusCode ?? 0))
                remoteHosts.noteTransportSuccess(remote);
            if (settled) {
                peerRes.destroy();
                return;
            }
            live.delete(request);
            settle();
            relay.respond(peerRes);
        }, (reason) => {
            clearTimeout(connectTimer);
            if (settled)
                return;
            if (request)
                live.delete(request);
            lastReason = reason;
            remoteHosts.noteTransportFailure(remote, reason, startedAt);
            // Failed ssh setup keeps its own backoff; a write that went out may have run.
            const retry = request !== null && (!opened || repeatable)
                && dialAt(Math.max(Date.now(), startedAt + REDIAL_SPACING_MS));
            if (retry || live.size)
                return;
            settle();
            relay.onFailure(reason, sent);
        }, remoteHosts.errorCode);
    }
    dial();
    return ({ evenIfSent } = { evenIfSent: false }) => { if (!settled && (evenIfSent || repeatable || !sent))
        settle(); };
}
function hostFailureBody(remote, method, reason, sent) {
    return sent && !isRead(method)
        ? {
            error: `Host ${remote.name} did not answer in time or dropped the connection, and the outcome of this request is unknown, so it was not sent again. Check ${remote.name} before repeating it.`,
            host: remote.name, reason, outcome: 'unknown',
        }
        : { error: `Host ${remote.name} is unreachable`, host: remote.name, reason };
}
/**
 * Copies the allowlisted peer response headers. `routeLocation` is the one
 * redirect target the caller relays (the owner's own path, identical on this
 * host); any other Location is dropped.
 */
function copyRelayResponseHeaders(peerRes, res, routeLocation) {
    const nominated = (0, cu_handlers_1.connectionNominatedHeaders)(peerRes.headers.connection);
    for (const name of RELAY_RESPONSE_HEADERS) {
        const value = peerRes.headers[name];
        if (value === undefined || nominated.has(name))
            continue;
        if (RELAY_APPENDED_HEADERS[name] === true)
            res.append(name, value);
        else
            res.setHeader(name, value);
    }
    if (routeLocation !== undefined && peerRes.headers.location === routeLocation)
        res.setHeader('Location', routeLocation);
    // The declared type is the only one the browser may act on.
    res.setHeader('X-Content-Type-Options', 'nosniff');
}
// The race keeps one wedged peer from holding the fleet list open.
function boundedProbe(remote) {
    return Promise.race([
        remoteHosts.probe(remote).catch(() => ({ reachable: false })),
        new Promise((resolve) => setTimeout(() => resolve({ reachable: false, error: 'timeout' }), HOSTS_PROBE_DEADLINE_MS).unref()),
    ]);
}
function createRelayHandlers(ports) {
    const { fleetArtifacts } = ports;
    const proxyResponseTimeoutMs = ports.proxyResponseTimeoutMs ?? PROXY_RESPONSE_TIMEOUT_MS;
    const cuProxyResponseTimeoutMs = ports.cuProxyResponseTimeoutMs ?? exports.CU_PROXY_RESPONSE_TIMEOUT_MS;
    const checkCuMutationIngress = ports.checkCuMutationIngress
        ?? ((req, res) => (0, access_handlers_1.checkCuMutationIngressRequest)(req, res));
    // A ticket this hub minted (for any purpose) is its own credential; a peer must
    // not receive one it could replay here. Peer and CU media tickets (unknown to
    // this hub) and every other parameter pass unchanged.
    function withoutHubTickets(pathAndQuery) {
        const at = pathAndQuery.indexOf('?');
        if (at < 0 || !ports.ownTicket)
            return pathAndQuery;
        const params = new URLSearchParams(pathAndQuery.slice(at + 1));
        const tickets = params.getAll('ticket');
        const kept = tickets.filter(ticket => !ports.ownTicket(ticket));
        if (kept.length === tickets.length)
            return pathAndQuery;
        params.delete('ticket');
        for (const ticket of kept)
            params.append('ticket', ticket);
        const query = params.toString();
        return pathAndQuery.slice(0, at) + (query ? `?${query}` : '');
    }
    const rawApi = (req, res) => {
        const remote = remoteHosts.getRemote(req.params.name);
        // Bare 404: the fleet map is not a discovery surface.
        if (!remote)
            return res.status(404).type('text/plain').send('Not found');
        // The vault bridge belongs to the host's own listener; it is never a fleet route.
        if (namesVaultBridgeRoute(req.originalUrl || '') || namesVaultBridgeRoute(req.url) || namesVaultBridgeRoute(req.path)) {
            return res.status(404).type('text/plain').send('Not found');
        }
        // Alert intake belongs to the hub's own listener with its dedicated token; it is never a fleet route.
        if (namesAlertsRoute(req.originalUrl || '') || namesAlertsRoute(req.url) || namesAlertsRoute(req.path)) {
            return res.status(404).type('text/plain').send('Not found');
        }
        // Page forms are owner-only: only this host's dedicated relay (behind its
        // same-origin check) may carry them, never the generic API proxy.
        if (namesPageForms(req.path)) {
            return res.status(403).json({ error: 'page forms are answered through /api/page-forms on this host, not the /hosts proxy' });
        }
        // OMP model allow-list management is local-host only (no peer proxying).
        const ompDecision = [
            inspectOmpModelsRelayPath(req.originalUrl || ''),
            inspectOmpModelsRelayPath(req.url),
            inspectOmpModelsRelayPath(req.path),
        ];
        if (ompDecision.includes('reject_400')) {
            return res.status(400).json({ error: 'Invalid path' });
        }
        if (ompDecision.includes('block_501')) {
            return res.status(501).json({ available: false, error: 'unavailable', message: 'OMP model allow-list management is only available on the local host.' });
        }
        // Computer-use routes use strict header allowlists, ingress CSRF checks,
        // vendored local viewer assets, and allowlisted Spaces RPC routes.
        if (namesCuRoute(req.originalUrl || '') || namesCuRoute(req.url) || namesCuRoute(req.path)) {
            return handleCuRelay(remote, req, res);
        }
        proxyToRemote(remote, req, res, fleetArtifactHook(remote, req));
    };
    function handleCuRelay(remote, req, res) {
        const rawUrl = req.url || '/';
        const queryAt = rawUrl.indexOf('?');
        const rawPath = queryAt >= 0 ? rawUrl.slice(0, queryAt) : rawUrl;
        const search = queryAt >= 0 ? rawUrl.slice(queryAt) : '';
        if (rawPath === '/cu/spaces' || rawPath.startsWith('/cu/spaces/')) {
            const suffix = rawPath.slice('/cu/spaces'.length) + search;
            if (!suffix.startsWith('/')) {
                res.status(404).type('text/plain').send('Not found');
                return;
            }
            const safe = (0, cu_handlers_1.sanitizeSpacesPath)(suffix);
            if (!safe) {
                res.status(400).type('text/plain').send('Bad request');
                return;
            }
            // Serve pinned vendored cua-spacesd v0.17.7 viewer assets from the hub
            // directly so guest-supplied HTML/JS never enters the dish origin.
            if ((0, cu_handlers_1.serveVendoredCuViewer)(req, res, safe))
                return;
            const routeKind = (0, cu_handlers_1.classifySpacesHttpRoute)(safe.pathname);
            if (!routeKind) {
                res.status(404).type('text/plain').send('Not found');
                return;
            }
            if (req.method !== 'POST') {
                res.status(405).type('text/plain').send('Method not allowed');
                return;
            }
            const headers = buildHubCuSpacesHttpHeaders(req.headers);
            proxyToRemote(remote, req, res, null, {
                path: `/api/cu/spaces${safe.pathname}${safe.search}`,
                headers,
                timeoutMs: cuProxyResponseTimeoutMs,
                cuResponseKind: 'grpc-web',
            });
            return;
        }
        if (CU_READ_PATHS.has(rawPath)) {
            if (req.method !== 'GET' && req.method !== 'HEAD') {
                res.status(405).type('text/plain').send('Method not allowed');
                return;
            }
            const headers = buildHubCuReadHeaders(req.headers);
            proxyToRemote(remote, req, res, null, {
                path: withoutHubTickets(`/api${rawPath}${search}`),
                headers,
                timeoutMs: cuProxyResponseTimeoutMs,
                cuResponseKind: rawPath === '/cu/stream' ? 'sse' : 'json',
            });
            return;
        }
        if (CU_MUTATION_PATHS.has(rawPath)) {
            if (req.method !== 'POST') {
                res.status(405).type('text/plain').send('Method not allowed');
                return;
            }
            // Enforce browser Origin / Fetch Metadata and JSON Content-Type at hub
            // ingress BEFORE remoteHosts.request strips Origin.
            if (!checkCuMutationIngress(req, res))
                return;
            const chunks = [];
            let totalBytes = 0;
            let done = false;
            req.on('data', (chunk) => {
                if (done)
                    return;
                totalBytes += chunk.length;
                if (totalBytes > MAX_CU_MUTATION_BODY_BYTES) {
                    done = true;
                    res.status(413).json({ error: 'Computer-use request body too large' });
                    req.resume();
                    return;
                }
                chunks.push(chunk);
            });
            req.on('aborted', () => { done = true; });
            req.on('error', () => {
                if (done)
                    return;
                done = true;
                if (!res.headersSent)
                    res.status(400).json({ error: 'Invalid request body' });
            });
            req.on('end', () => {
                if (done)
                    return;
                done = true;
                const text = Buffer.concat(chunks).toString('utf8').trim();
                let parsed;
                try {
                    parsed = text ? JSON.parse(text) : null;
                }
                catch {
                    res.status(400).json({ error: 'Expected a valid JSON object body' });
                    return;
                }
                if (!(0, helper_values_1.record)(parsed)) {
                    res.status(400).json({ error: 'Expected a JSON object body' });
                    return;
                }
                // Forward the already-validated JSON text directly with its UTF-8 byte
                // length (no second JSON.stringify, avoiding recursion throws in callbacks).
                const nominated = (0, cu_handlers_1.connectionNominatedHeaders)(req.headers.connection);
                const headers = {
                    accept: 'application/json',
                    'accept-encoding': 'identity',
                    'content-type': 'application/json',
                    'content-length': String(Buffer.byteLength(text, 'utf8')),
                };
                if (!nominated.has('user-agent') && req.headers['user-agent'] !== undefined) {
                    headers['user-agent'] = req.headers['user-agent'];
                }
                proxyToRemote(remote, req, res, null, {
                    path: `/api${rawPath}${search}`,
                    headers,
                    timeoutMs: cuProxyResponseTimeoutMs,
                    bodyPayload: text,
                    cuResponseKind: 'json',
                });
            });
            return;
        }
        res.status(404).type('text/plain').send('Not found');
    }
    function proxyToRemote(remote, req, res, hook = null, override = {}) {
        // A peer known down answers instantly: a sleeping tailscale machine
        // black-holes the connect and would cost a connect timeout.
        const known = remoteHosts.reachability(remote);
        if (known && !known.reachable) {
            res.status(502).json(hostFailureBody(remote, req.method, known.error || 'unreachable', false));
            return;
        }
        // A hooked response is parsed, not relayed byte for byte, so it must be uncompressed.
        const baseHeaders = override.headers ?? allowlistHeaders(req.headers, HUB_API_RELAY_HEADERS);
        const headers = hook ? { ...baseHeaders, 'accept-encoding': 'identity' } : baseHeaders;
        const targetPath = override.path ?? withoutHubTickets(`/api${req.url}`);
        const timeoutMs = override.timeoutMs ?? proxyResponseTimeoutMs;
        // A request with a body is consumed by its first send, so it goes out once.
        const repeatable = isRead(req.method) && REPEATABLE_READ_RE.test(targetPath)
            && req.headers['transfer-encoding'] === undefined && !Number(req.headers['content-length'] ?? 0);
        const cancel = relayToHost(remote, {
            method: req.method, path: targetPath, headers, timeoutMs, repeatable,
            send: (upstream) => {
                if (override.bodyPayload !== undefined) {
                    upstream.end(override.bodyPayload);
                }
                else if (repeatable) {
                    upstream.end();
                }
                else {
                    req.on('aborted', () => { try {
                        upstream.destroy();
                    }
                    catch { } });
                    req.pipe(upstream);
                }
            },
            respond: (peerRes) => {
                if (override.cuResponseKind) {
                    const statusCode = peerRes.statusCode ?? 0;
                    if (!isAllowedCuResponse(override.cuResponseKind, statusCode, peerRes.headers['content-type'])) {
                        peerRes.resume();
                        try {
                            peerRes.destroy();
                        }
                        catch { }
                        res.setHeader('X-Content-Type-Options', 'nosniff');
                        res.status(502).json({ error: 'Unexpected response type or redirect from computer-use host' });
                        return;
                    }
                    res.status(statusCode);
                    copyAllowlistedCuResponseHeaders(peerRes, res, override.cuResponseKind);
                    if (override.cuResponseKind === 'sse' && statusCode === 200)
                        res.flushHeaders();
                    peerRes.pipe(res);
                    res.on('close', () => { try {
                        peerRes.destroy();
                    }
                    catch { } });
                    return;
                }
                res.status(peerRes.statusCode);
                copyRelayResponseHeaders(peerRes, res);
                // Any document the peer returns (Raw view, export, an HTML or SVG
                // body) opens on this hub's origin: give it an opaque one.
                const type = peerRes.headers['content-type'];
                const essence = typeof type === 'string' && !type.includes(',') ? type.split(';')[0].trim().toLowerCase() : '';
                const fullVideo = req.method === 'GET' && peerRes.statusCode === 200 && UNSANDBOXED_RELAY_TYPE.test(essence);
                if (!fullVideo)
                    res.append('Content-Security-Policy', 'sandbox');
                if (hook && String(peerRes.headers['content-type'] || '').includes('application/json')) {
                    // The body may be rewritten, changing its length.
                    res.removeHeader('Content-Length');
                    return relayHookedJson(peerRes, res, hook);
                }
                // Content-Encoding passes through (compression already excludes
                // /hosts/*), so event streams arrive as the peer wrote them.
                if (String(peerRes.headers['content-type'] || '').startsWith('text/event-stream'))
                    res.flushHeaders();
                peerRes.pipe(res);
                res.on('close', () => { try {
                    peerRes.destroy();
                }
                catch { } });
            },
            onFailure: (reason, sent) => { res.status(502).json(hostFailureBody(remote, req.method, reason, sent)); },
        });
        // A half-uploaded body is cut; a whole request already sent runs on without its client.
        req.on('aborted', () => cancel({ evenIfSent: true }));
        // A computer-use body was read before this, so only 'close' tells that its client left.
        res.on('close', () => cancel());
    }
    // The only buffered exception to the byte-relay rule: small JSON creation/revocation replies.
    const FLEET_ARTIFACT_BODY_LIMIT = 64 * 1024;
    const PROXY_SHARE_PATH_RE = /^\/sessions\/[^/]+\/share$/;
    const PROXY_PAGE_TOKEN_PATH_RE = /^\/pages\/([^/]+)$/;
    const PUBLIC_ARTIFACT_TIMEOUT_MS = 10_000;
    // Allowlist so the hub's origin/credentials never leak into a peer's logs.
    const PUBLIC_FORWARD_HEADERS = ['accept', 'accept-language', 'range', 'if-range', 'if-none-match', 'if-modified-since', 'user-agent'];
    // Set by a hub fronting this page from a listener with no /api (see serveFleetArtifact).
    const PAGE_COMMENTS_HEADER = 'x-pi-dish-page-comments';
    // Marks every hub→peer public-artifact request; the receiver answers from its
    // local registry only, bounding mutually-remote fleets to one hop. Never copied
    // from the client request.
    const ARTIFACT_HOP_HEADER = 'x-pi-dish-artifact-hop';
    // Discovery bounds: negative cache against refresh storms, shared in-flight
    // lookups, and a global cap on outbound traffic an anonymous listener can cause.
    const DISCOVERY_NEGATIVE_TTL_MS = 30_000;
    const DISCOVERY_NEGATIVE_CAP = 1000;
    const DISCOVERY_CONCURRENCY = 16;
    const discoveryAbsent = new Map();
    const discoveryInFlight = new Map();
    /** null when no public base is configured (client builds it). */
    function publicUrlFor(publicPath) {
        const base = ports.publicBaseUrl();
        return base ? base.replace(/\/+$/, '') + publicPath : null;
    }
    function fleetArtifactPayload(token, kind) {
        const publicPath = kind === 'share' ? `/share/${token}` : `/page/${token}`;
        return { token, path: publicPath, url: publicUrlFor(publicPath) };
    }
    /**
     * A peer minting a share/page through this hub records where the token lives
     * and answers with the hub's public URL: the peer's PI_DISH_SHARE_BASE_URL may
     * describe a front door this reader lacks.
     */
    function fleetArtifactHook(remote, req) {
        const reqPath = req.url.split('?')[0];
        const isShare = PROXY_SHARE_PATH_RE.test(reqPath);
        const pageTokenMatch = PROXY_PAGE_TOKEN_PATH_RE.exec(reqPath);
        // /shares/import: an OMP share is a snapshot the peer minted, fronted like any other.
        if (req.method === 'POST' && (isShare || reqPath === '/shares/import' || reqPath === '/pages')) {
            const kind = reqPath === '/pages' ? 'page' : 'share';
            return (status, body) => {
                if (status < 200 || status >= 300)
                    return body;
                if (!body || typeof body !== 'object' || !fleetArtifacts.record((0, wire_protocol_1.asRecord)(body).token, remote.name, kind))
                    return body;
                return { ...body, ...fleetArtifactPayload((0, wire_protocol_1.asRecord)(body).token, kind) };
            };
        }
        if (req.method === 'DELETE' && (isShare || pageTokenMatch)) {
            // A page revoke names its token in the path; a share revoke reports it in
            // the body (when it doesn't, the serving path's 404 prune is the backstop).
            const pathToken = pageTokenMatch ? decodeURIComponent(pageTokenMatch[1]) : null;
            return (status, body) => {
                if (status < 200 || status >= 300)
                    return body;
                const token = pathToken || (body && typeof (0, wire_protocol_1.asRecord)(body).token === 'string' ? (0, wire_protocol_1.asRecord)(body).token : null);
                if (token)
                    fleetArtifacts.remove(token, remote.name);
                return body;
            };
        }
        return null;
    }
    function relayHookedJson(peerRes, res, hook) {
        let raw = '';
        let relaying = false;
        peerRes.setEncoding('utf8');
        peerRes.on('data', (chunk) => {
            if (relaying)
                return void res.write(chunk);
            raw += chunk;
            // Too large for an artifact reply: stop interpreting and relay.
            if (raw.length > FLEET_ARTIFACT_BODY_LIMIT) {
                relaying = true;
                res.write(raw);
                raw = '';
            }
        });
        peerRes.on('error', () => { try {
            res.end();
        }
        catch { } });
        peerRes.on('end', () => {
            if (relaying)
                return res.end();
            let body;
            try {
                body = JSON.parse(raw);
            }
            catch {
                return res.end(raw);
            }
            let out = body;
            try {
                out = hook(peerRes.statusCode, body);
            }
            catch {
                out = body;
            }
            res.end(JSON.stringify(out === undefined ? body : out));
        });
        res.on('close', () => { try {
            peerRes.destroy();
        }
        catch { } });
    }
    // Another peer can hold the whole response open across a settings edit.
    // Publish only current snapshots, without extending the fleet deadline.
    async function probeFleet() {
        const results = new Map();
        await Promise.all(remoteHosts.listRemotes().map(async (remote) => {
            results.set(remote, await boundedProbe(remote));
        }));
        return remoteHosts.listRemotes().map(remote => [remote, results.get(remote) ?? remoteHosts.reachability(remote) ?? { reachable: false }]);
    }
    /** Fleet-map membership is the authorization: only known remotes are probed. */
    async function findRemoteByHostId(hostId) {
        for (const [remote, probe] of await probeFleet()) {
            if (probe.reachable && probe.descriptor.hostId === hostId)
                return remote;
        }
        return null;
    }
    // A peer's agent publishes locally, then asks the hub (via its own server's
    // proxy) to front it, so it never needs the hub's address or credential.
    const registerArtifact = async (req, res, next) => {
        const { token, kind, hostId } = (0, wire_protocol_1.asRecord)(req.body);
        if (!fleetArtifacts.isValidToken(token)) {
            return res.status(400).json({ error: 'token required (base64url, max 128 characters)' });
        }
        if (!fleetArtifacts.isValidKind(kind)) {
            return res.status(400).json({ error: 'kind must be "share" or "page"' });
        }
        if (typeof hostId !== 'string' || !hostId || hostId.length > 256) {
            return res.status(400).json({ error: 'hostId required' });
        }
        if (hostId === hostIdentity.getHostId()) {
            return res.status(404).json({ error: 'hostId is this host, not one of its configured remotes' });
        }
        let remote;
        try {
            remote = await findRemoteByHostId(hostId);
        }
        catch (err) {
            return next(err);
        }
        if (!remote) {
            return res.status(404).json({ error: 'no configured, reachable remote has that hostId' });
        }
        if (!fleetArtifacts.record(token, remote.name, kind)) {
            return res.status(400).json({ error: 'artifact could not be recorded' });
        }
        res.json({ ...fleetArtifactPayload(token, kind), host: remote.name });
    };
    const listArtifacts = (_req, res) => {
        const artifacts = [];
        for (const [host, entries] of Object.entries(fleetArtifacts.listByHost())) {
            for (const entry of entries)
                artifacts.push({ ...entry, host, ...fleetArtifactPayload(entry.token, entry.kind) });
        }
        artifacts.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        res.json({ artifacts });
    };
    const removeArtifact = (req, res) => {
        // Only ends public reachability through this hub; the owner revokes the
        // artifact. The tombstone stops rediscovery until the artifact is re-created.
        res.json({ revoked: fleetArtifacts.suppress(req.params.token) });
    };
    function knownAbsent(key) {
        const expires = discoveryAbsent.get(key);
        if (expires === undefined)
            return false;
        if (expires > Date.now())
            return true;
        discoveryAbsent.delete(key);
        return false;
    }
    function rememberAbsent(key) {
        discoveryAbsent.delete(key);
        discoveryAbsent.set(key, Date.now() + DISCOVERY_NEGATIVE_TTL_MS);
        // Map iteration is insertion order: first key is oldest.
        while (discoveryAbsent.size > DISCOVERY_NEGATIVE_CAP) {
            const oldest = discoveryAbsent.keys().next().value;
            if (oldest === undefined)
                break;
            discoveryAbsent.delete(oldest);
        }
    }
    /**
     * HEADs the token's document on each remote (any 2xx/3xx claims it). Tokens are
     * ≥128-bit random capabilities, only fleet-map members are contacted, and the
     * hop header keeps it to one hop.
     */
    function discoverOwner(token, kind) {
        const key = `${kind}:${token}`;
        const joined = discoveryInFlight.get(key);
        if (joined)
            return joined;
        if (knownAbsent(key))
            return Promise.resolve(null);
        const remotes = remoteHosts.listRemotes();
        // No fleet, no traffic: the single-host invariant.
        if (remotes.length === 0)
            return Promise.resolve(null);
        // Over the cap: not-found without probing or caching — the token may exist.
        if (discoveryInFlight.size >= DISCOVERY_CONCURRENCY)
            return Promise.resolve(null);
        const discovery = new Promise((resolve) => {
            const docPath = kind === 'share' ? `/share/${token}` : `/page/${token}`;
            let pending = 0;
            let claimed = false;
            let definite = true;
            let probed = 0;
            const settle = () => {
                if (claimed || --pending > 0)
                    return;
                if (probed > 0 && definite)
                    rememberAbsent(key);
                resolve(null);
            };
            for (const remote of remotes) {
                // Skip known-down peers; one may own the token, so nothing is cached.
                const known = remoteHosts.reachability(remote);
                if (known && !known.reachable) {
                    definite = false;
                    continue;
                }
                pending++;
                probed++;
                const startedAt = Date.now();
                relayFirstResponse(remoteHosts.request(remote, {
                    method: 'HEAD',
                    path: docPath,
                    headers: { 'accept-encoding': 'identity', [ARTIFACT_HOP_HEADER]: '1' },
                }), PUBLIC_ARTIFACT_TIMEOUT_MS, (upstream) => upstream.end(), (peerRes) => {
                    peerRes.resume();
                    const status = peerRes.statusCode || 0;
                    if (!GATEWAY_STATUSES.has(status))
                        remoteHosts.noteTransportSuccess(remote);
                    if (status >= 200 && status < 400 && !claimed) {
                        claimed = true;
                        // A concurrent explicit unmap wins over discovery.
                        if (fleetArtifacts.isSuppressed(token))
                            return resolve(null);
                        return resolve(fleetArtifacts.record(token, remote.name, kind));
                    }
                    settle();
                }, (reason) => {
                    remoteHosts.noteTransportFailure(remote, reason, startedAt);
                    definite = false;
                    settle();
                }, remoteHosts.errorCode);
            }
            if (pending === 0)
                resolve(null);
        }).finally(() => { discoveryInFlight.delete(key); });
        discoveryInFlight.set(key, discovery);
        return discovery;
    }
    /**
     * Fallback for a /share or /page token this host doesn't own. Unmapped
     * (suppressed) tokens and hub hop requests 404 without contacting anybody.
     */
    function serveFleetArtifact(req, res, kind, { annotate = true } = {}) {
        const token = req.params.token;
        const notFound = () => { if (!res.headersSent)
            res.status(404).type('text/plain').send('Not found'); };
        // Another hub asking: the local registry, already checked, is the whole answer.
        if (req.headers[ARTIFACT_HOP_HEADER] !== undefined)
            return notFound();
        if (!fleetArtifacts.isValidToken(token))
            return notFound();
        const mapping = fleetArtifacts.get(token);
        if (mapping) {
            if (mapping.kind !== kind)
                return notFound();
            return relayMapped(req, res, kind, annotate, token, mapping, notFound);
        }
        if (fleetArtifacts.isSuppressed(token))
            return notFound();
        discoverOwner(token, kind).then((found) => {
            if (!found || found.kind !== kind)
                return notFound();
            relayMapped(req, res, kind, annotate, token, found, notFound);
        }, notFound);
    }
    function relayMapped(req, res, kind, annotate, token, mapping, notFound) {
        const remote = remoteHosts.getRemote(mapping.host);
        if (!remote)
            return notFound();
        const rawRest = kind === 'page' ? (req.params[0] || (req.path.endsWith('/') ? '/' : '')) : '';
        // Rebuilt from validated, re-encoded segments: a path a normalizing proxy
        // could resolve elsewhere never leaves this host with the owner's credential.
        const rest = encodedAssetPath(rawRest);
        if (rest === null)
            return notFound();
        const documentRequest = kind === 'share' || rest === '' || rest === '/';
        const queryAt = req.originalUrl.indexOf('?');
        const query = queryAt >= 0 ? req.originalUrl.slice(queryAt) : '';
        const peerPath = kind === 'share' ? `/share/${token}${query}` : `/page/${token}${rest}${query}`;
        const headers = { 'accept-encoding': 'identity', [ARTIFACT_HOP_HEADER]: '1' };
        for (const name of PUBLIC_FORWARD_HEADERS) {
            if (req.headers[name] !== undefined)
                headers[name] = req.headers[name];
        }
        // The overlay's calls are relative and need /api; ask the owner to skip
        // injection so this listener serves raw HTML as it does for local pages.
        if (kind === 'page' && !annotate)
            headers[PAGE_COMMENTS_HEADER] = 'off';
        // This front serves pi-dish's /forms view, so the owner may link its form there.
        if (kind === 'page' && annotate)
            headers['x-pi-dish-forms'] = '1';
        relayFirstResponse(remoteHosts.request(remote, { method: req.method === 'HEAD' ? 'HEAD' : 'GET', path: peerPath, headers }), PUBLIC_ARTIFACT_TIMEOUT_MS, (upstream) => upstream.end(), (peerRes) => {
            if (peerRes.statusCode === 404) {
                // Only the token's own document proves a revoke (a missing asset is the
                // page's own 404). A single-file page 404s `/page/t/` while `/page/t`
                // lives, so verify the bare form before pruning and redirect there.
                peerRes.resume();
                if (!documentRequest)
                    return notFound();
                if (kind === 'page' && rest === '/') {
                    return relayFirstResponse(remoteHosts.request(remote, { method: 'GET', path: `/page/${token}`, headers }), PUBLIC_ARTIFACT_TIMEOUT_MS, (check) => check.end(), (checkRes) => {
                        checkRes.resume();
                        if (checkRes.statusCode === 404) {
                            fleetArtifacts.remove(token, mapping.host);
                            return notFound();
                        }
                        res.redirect(302, `/page/${token}${query}`);
                    }, notFound, null);
                }
                fleetArtifacts.remove(token, mapping.host);
                return notFound();
            }
            res.status(peerRes.statusCode);
            // A directory page's bare token redirects to its slash form, the same path here.
            copyRelayResponseHeaders(peerRes, res, kind === 'page' && rest === '' ? `/page/${token}/` : undefined);
            (0, artifact_isolation_1.isolateArtifact)(res, kind);
            peerRes.pipe(res);
            res.on('close', () => { try {
                peerRes.destroy();
            }
            catch { } });
        }, () => { res.status(502).type('text/plain').send('Host unavailable'); }, null);
    }
    const hosts = async (_req, res, next) => {
        let probes;
        try {
            probes = await probeFleet();
        }
        catch (err) {
            return next(err);
        }
        const hosts = [{
                self: true,
                name: null,
                base: '',
                ...ports.hostDescriptor(),
                reachable: true,
            }];
        for (const [remote, probe] of probes) {
            const entry = {
                name: remote.name, base: `/hosts/${remote.name}`, kind: remote.kind,
                reachable: probe.reachable,
                ...(probe.reachable || remoteHosts.isDown(remote) ? {} : { unconfirmed: true }),
            };
            if (probe.reachable && probe.descriptor) {
                entry.hostId = probe.descriptor.hostId;
                entry.label = probe.descriptor.label || remote.name;
                entry.version = probe.descriptor.version;
                entry.capabilities = probe.descriptor.capabilities;
            }
            else {
                entry.error = ('error' in probe && probe.error) || 'unreachable';
            }
            hosts.push(entry);
        }
        res.json({ hosts });
    };
    // Feedback on a fronted page belongs to the owner host whose agent reads it.
    // The owner URL is built from route params alone (never a request suffix).
    // `capability`: what the owner must advertise first (an older host gets a 404).
    function ownerPageRelay(build, bodyLimit, capability = null) {
        return (req, res, next) => {
            const token = req.params.token;
            // Another hub's relayed call: answered from this host's own pages only.
            if (req.headers[ARTIFACT_HOP_HEADER] !== undefined)
                return next();
            if (!fleetArtifacts.isValidToken(token) || ports.localPageExists(token))
                return next();
            const peerPath = build(req, token);
            if (peerPath === null)
                return res.status(404).json({ error: 'not found' });
            const relay = (mapping) => {
                const remote = mapping?.kind === 'page' ? remoteHosts.getRemote(mapping.host) : null;
                if (!remote)
                    return next();
                if (!capability)
                    return proxyToPageOwner(remote, req, res, peerPath, bodyLimit);
                void remoteHosts.probe(remote).then((probe) => {
                    if (!probe.reachable || remoteHosts.getRemote(remote.name) !== remote) {
                        return res.status(502).json({ error: `Host ${remote.name} is unreachable`, host: remote.name });
                    }
                    if (probe.descriptor?.capabilities?.[capability] !== true) {
                        return res.status(404).json({ error: `Host ${remote.name} runs a pi-dish that cannot take form answers`, host: remote.name });
                    }
                    proxyToPageOwner(remote, req, res, peerPath, bodyLimit);
                }).catch(next);
            };
            const mapping = fleetArtifacts.get(token);
            if (mapping || fleetArtifacts.isSuppressed(token))
                return relay(mapping);
            // A form view opened straight from a link: find the page's host first.
            discoverOwner(token, 'page').then(relay, () => next());
        };
    }
    // Ids are opaque tokens; anything else is refused here rather than relayed.
    const COMMENT_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
    const segment = (value, pattern) => typeof value === 'string' && pattern.test(value) ? value : null;
    // Comment replies keep their long-standing limit, counted in UTF-16 units as
    // it always was (a long CJK quote and comment fit); the form budget is bytes.
    const COMMENT_BODY_LIMIT = { max: FLEET_ARTIFACT_BODY_LIMIT, count: chunk => chunk.length };
    const FORM_BODY_LIMIT = { max: page_forms_1.PAGE_FORMS_RELAY_LIMIT, count: chunk => Buffer.byteLength(chunk) };
    const pageComments = route => ownerPageRelay((req, token) => {
        const base = `/api/page-comments/${encodeURIComponent(token)}`;
        if (route === 'list')
            return base;
        const id = segment(req.params.id, COMMENT_ID_RE);
        return id && `${base}/${id}${route === 'delete' ? '/delete' : ''}`;
    }, COMMENT_BODY_LIMIT);
    // A form's spec, answers and receipts are budgeted under this (src/core/page-forms.ts).
    const pageForms = route => ownerPageRelay((req, token) => {
        const base = `/api/page-forms/${encodeURIComponent(token)}`;
        if (route === 'receipt') {
            const id = segment(req.params.id, page_forms_1.SUBMISSION_ID_RE);
            return id && `${base}/receipts/${id}`;
        }
        if (req.query.submission === undefined)
            return base;
        const submission = segment(req.query.submission, page_forms_1.SUBMISSION_ID_RE);
        return submission && `${base}?submission=${submission}`;
    }, FORM_BODY_LIMIT, page_forms_1.PAGE_FORMS_CAPABILITY);
    // Small JSON both ways with the body already parsed by express: the same
    // buffered exception as artifact creation replies. A body cut short is a 502,
    // never a truncated or empty success.
    function proxyToPageOwner(remote, req, res, peerPath, bodyLimit) {
        const payload = req.method === 'GET' || req.method === 'HEAD' ? null : JSON.stringify(req.body ?? {});
        const headers = {
            accept: 'application/json', 'accept-encoding': 'identity', [ARTIFACT_HOP_HEADER]: '1', [page_forms_1.FORM_CLIENT_HEADER]: 'relay',
        };
        if (payload !== null) {
            headers['content-type'] = 'application/json';
            headers['content-length'] = String(Buffer.byteLength(payload));
        }
        const cancel = relayToHost(remote, {
            method: req.method, path: peerPath, headers, timeoutMs: proxyResponseTimeoutMs, repeatable: payload === null,
            send: (upstream) => {
                if (payload !== null)
                    upstream.write(payload);
                upstream.end();
            },
            respond: (peerRes) => {
                let raw = '';
                let size = 0;
                let done = false;
                const fail = (error) => {
                    if (done)
                        return;
                    done = true;
                    peerRes.destroy();
                    if (!res.headersSent)
                        res.status(502).json({ error: `Host ${remote.name} ${error}`, host: remote.name });
                };
                peerRes.setEncoding('utf8');
                peerRes.on('data', (chunk) => {
                    if (done)
                        return;
                    raw += chunk;
                    size += bodyLimit.count(chunk);
                    if (size > bodyLimit.max)
                        fail('returned an oversized page response');
                });
                peerRes.on('aborted', () => fail('sent an incomplete response'));
                peerRes.on('error', () => fail('sent an incomplete response'));
                peerRes.on('end', () => {
                    if (done)
                        return;
                    if (!peerRes.complete || (!raw && req.method !== 'HEAD'))
                        return fail('sent an incomplete response');
                    done = true;
                    if (req.method === 'HEAD') {
                        // The owner's metadata for the body it would send.
                        res.status(peerRes.statusCode);
                        for (const name of ['content-type', 'content-length', 'cache-control']) {
                            const value = peerRes.headers[name];
                            if (value !== undefined)
                                res.setHeader(name, value);
                        }
                        res.end();
                        return;
                    }
                    res.status(peerRes.statusCode).type('application/json').send(raw);
                });
            },
            onFailure: (reason, sent) => { res.status(502).json(hostFailureBody(remote, req.method, reason, sent)); },
        });
        res.on('close', () => cancel());
    }
    // Works even when this host's terminal or computer-use feature is off: the
    // PTY or cua-spacesd lives on the peer.
    const upgrade = (req, socket, head, url) => {
        const terminalMatch = PROXY_TERMINAL_PATH_RE.exec(url.pathname);
        const cuSpacesMatch = terminalMatch ? null : PROXY_CU_SPACES_PATH_RE.exec(url.pathname);
        const hostName = terminalMatch?.[1] ?? cuSpacesMatch?.[1];
        if (!hostName)
            return false;
        const remote = remoteHosts.getRemote(hostName);
        if (!remote) {
            socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
            socket.destroy();
            return true;
        }
        let cuUpgradeOverride;
        if (cuSpacesMatch) {
            const rawPrefix = `/hosts/${hostName}/api/cu/spaces`;
            const rawUrl = req.url || '';
            const safe = rawUrl.startsWith(`${rawPrefix}/`) ? (0, cu_handlers_1.sanitizeSpacesPath)(rawUrl.slice(rawPrefix.length)) : null;
            if (!safe) {
                socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
                socket.destroy();
                return true;
            }
            if (!(0, cu_handlers_1.isAllowedSpacesWsPath)(safe.pathname)) {
                socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
                socket.destroy();
                return true;
            }
            if (!(0, cu_handlers_1.validateWebSocketHandshake)(req)) {
                socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
                socket.destroy();
                return true;
            }
            // Allowlist CU WS headers at the hub so browser cookies and Cf-Access-*
            // identity headers never reach the sandbox; remoteHosts attaches peer bearer.
            cuUpgradeOverride = {
                headers: buildHubCuWsHeaders(req.headers),
                peerPath: withoutHubTickets(`/api/cu/spaces${safe.pathname}${safe.search}`),
                cuWs: true,
            };
        }
        // This host's gate, applied by hand; the peer's own credential is attached
        // downstream, never the caller's.
        if (!ports.upgradeAuthorized(req, url)) {
            socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
            socket.destroy();
            return true;
        }
        proxyUpgrade(remote, req, socket, head, url, cuUpgradeOverride);
        return true;
    };
    function proxyUpgrade(remote, req, socket, head, url, override) {
        const teardown = () => { try {
            socket.destroy();
        }
        catch { } };
        const peerPath = override?.peerPath
            ?? withoutHubTickets(url.pathname.slice(`/hosts/${remote.name}`.length) + url.search);
        const headers = override?.headers ?? allowlistHeaders(req.headers, HUB_TERMINAL_WS_HEADERS, { keepUpgradeToken: true });
        remoteHosts.request(remote, { method: 'GET', path: peerPath, headers, upgrade: true })
            .then((upstream) => {
            upstream.on('error', teardown);
            socket.on('error', teardown);
            // A client hanging up mid-handshake must not leave a half-open peer request.
            socket.once('close', () => { try {
                upstream.destroy();
            }
            catch { } });
            upstream.on('upgrade', (peerRes, peerSocket, peerHead) => {
                if (override?.cuWs && peerRes.statusCode !== 101) {
                    try {
                        peerSocket.destroy();
                    }
                    catch { }
                    socket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
                    teardown();
                    return;
                }
                const lines = [`HTTP/1.1 ${peerRes.statusCode} ${peerRes.statusMessage || 'Switching Protocols'}`];
                for (const [key, value] of Object.entries(peerRes.headers)) {
                    if (!HUB_WS_RESPONSE_HEADERS.has(key.toLowerCase()))
                        continue;
                    for (const one of Array.isArray(value) ? value : [value]) {
                        if (one === undefined || /[\r\n]/.test(one))
                            continue;
                        lines.push(`${key}: ${one}`);
                    }
                }
                socket.write(`${lines.join('\r\n')}\r\n\r\n`);
                if (peerHead && peerHead.length)
                    socket.write(peerHead);
                if (head && head.length)
                    peerSocket.write(head);
                peerSocket.on('error', teardown);
                peerSocket.on('close', teardown);
                socket.on('close', () => { try {
                    peerSocket.destroy();
                }
                catch { } });
                socket.pipe(peerSocket);
                peerSocket.pipe(socket);
            });
            // Peer refused the handshake: relay its status, not a dead socket.
            upstream.on('response', (peerRes) => {
                peerRes.resume();
                const status = peerRes.statusCode ?? 502;
                if (override?.cuWs && status >= 300 && status < 400) {
                    socket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
                }
                else {
                    socket.write(`HTTP/1.1 ${status} ${peerRes.statusMessage || ''}\r\n\r\n`);
                }
                socket.destroy();
            });
            upstream.end();
        })
            .catch(() => {
            try {
                socket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
            }
            catch { }
            teardown();
        });
    }
    return { rawApi, registerArtifact, listArtifacts, removeArtifact, hosts, pageComments, pageForms, publicArtifacts: { serve: serveFleetArtifact }, upgrade };
}
