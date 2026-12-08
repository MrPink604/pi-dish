// Generated from src/core/session-read-handlers.ts; edit that source and run npm run build:core.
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
exports.CLIENT_TOOL_OUTPUT_CAP = void 0;
exports.pairTaskCallsInMemory = pairTaskCallsInMemory;
exports.createSessionReadHandlers = createSessionReadHandlers;
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const bridge_session_1 = require("./bridge-session");
const prime_daemon_1 = require("./prime-daemon");
const harnesses_1 = require("./harnesses");
const wire_protocol_1 = require("./wire-protocol");
const helper_values_1 = require("./helper-values");
const live_sessions_1 = require("./live-sessions");
const http_boundary_1 = require("./http-boundary");
const helper_content_js_1 = require("./helper-content.js");
const helper_media_1 = require("./helper-media");
const range_response_1 = require("./range-response");
const helper_tree_1 = require("./helper-tree");
const harness_pricing_1 = require("./harness-pricing");
const piSDK = __importStar(require("./pi-sdk"));
const session_catalog_1 = require("./session-catalog");
const session_discovery_1 = require("./session-discovery");
const tool_event_stream_1 = require("./tool-event-stream");
const session_files_1 = require("./session-files");
const plan_limits_1 = require("./plan-limits");
const dish_store_1 = require("./dish-store");
const remoteHosts = __importStar(require("./remote-hosts"));
const session_ownership_1 = require("./session-ownership");
const VALID_ENTRY_ID_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,198}[A-Za-z0-9])?$/;
const BLOB_REF_RE = /^blob:sha256:([0-9a-f]{64})$/;
/** Plain-text toolResult cap under `?view=client` (strictly above the UI's 2,000-char `<pre>` preview). */
exports.CLIENT_TOOL_OUTPUT_CAP = 2048;
const CLIENT_EVAL_EVENT_LIMIT = 100;
const UNCAPPED_TOOL_NAMES = new Set(['spawn_worker', 'codemode', 'wait', 'eval']);
const UNIFIED_DIFF_RE = /(?:^|\n)(?:diff --git |--- [^\n]+\n\+\+\+ )/;
const IPYTHON_RESULT_RE = /^BashResult\(exit_code=-?\d+,\s*output=(['"])/;
const CLIENT_THINKING_DROP_KEYS = new Set(['thinkingSignature', 'signature', 'encrypted_content']);
function isStructuredOrDiffToolText(text) {
    const trimmed = text.trim();
    if (IPYTHON_RESULT_RE.test(trimmed) || UNIFIED_DIFF_RE.test(text))
        return true;
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
        try {
            const parsed = JSON.parse(trimmed);
            return parsed !== null && typeof parsed === 'object';
        }
        catch { }
    }
    return false;
}
function shouldCapToolResultText(message, fullText) {
    if (message.role !== 'toolResult' || fullText.length <= exports.CLIENT_TOOL_OUTPUT_CAP)
        return false;
    if (typeof message.toolName === 'string' && UNCAPPED_TOOL_NAMES.has(message.toolName))
        return false;
    if (Array.isArray(message.content) && message.content.some(v => { const t = (0, wire_protocol_1.asRecord)(v).type; return t === 'image' || t === 'video'; }))
        return false;
    return !isStructuredOrDiffToolText(fullText);
}
function capToolResultContent(content, fullText) {
    const code = fullText.charCodeAt(exports.CLIENT_TOOL_OUTPUT_CAP - 1);
    const prefix = fullText.slice(0, code >= 0xd800 && code <= 0xdbff ? exports.CLIENT_TOOL_OUTPUT_CAP - 1 : exports.CLIENT_TOOL_OUTPUT_CAP);
    if (typeof content === 'string')
        return prefix;
    if (!Array.isArray(content))
        return content;
    const out = [];
    let inserted = false;
    for (const value of content) {
        if (typeof value === 'string' || ((0, helper_values_1.record)(value) && value.type === 'text')) {
            if (!inserted) {
                out.push({ type: 'text', text: prefix });
                inserted = true;
            }
            continue;
        }
        out.push(value);
    }
    return inserted ? out : [{ type: 'text', text: prefix }, ...out];
}
function stripClientBlockKeys(block, keys) {
    if (!Object.keys(block).some(key => keys.has(key)))
        return null;
    const out = {};
    for (const [key, value] of Object.entries(block))
        if (!keys.has(key))
            out[key] = value;
    return out;
}
/** Normalize provider-suffixed toolCallIds (`call_X|fc_Y` -> `call_X`). */
function normalizeTaskToolCallId(id) {
    const pipe = id.indexOf('|');
    return pipe > 0 ? id.slice(0, pipe) : id;
}
/**
 * Pair task toolCall occurrences to their matching toolResult message index in
 * chronological order, purely in memory (zero filesystem reads).
 * - Matches exact IDs first and provider-normalized IDs (`call_X` <-> `call_X|fc_Y`).
 * - A reused ID in a later turn pairs only with its own occurrence and never relinks
 *   an earlier card.
 * - Fails closed on ambiguity (duplicate open calls sharing a raw/normalized ID, or
 *   multiple toolResults claiming the same call occurrence).
 */
function pairTaskCallsInMemory(messages) {
    const pairs = new Map();
    const pending = [];
    const recentPairedByRaw = new Map();
    const recentPairedByNorm = new Map();
    const poisonedNorms = new Set();
    for (let msgIdx = 0; msgIdx < messages.length; msgIdx++) {
        const msg = messages[msgIdx];
        if (msg.role === 'assistant' && Array.isArray(msg.content)) {
            for (let blockIdx = 0; blockIdx < msg.content.length; blockIdx++) {
                const block = (0, wire_protocol_1.asRecord)(msg.content[blockIdx]);
                if (block.type !== 'toolCall' || block.name !== 'task' || typeof block.id !== 'string' || !block.id)
                    continue;
                const rawId = block.id;
                const normId = normalizeTaskToolCallId(rawId);
                // Only start a clean pairing scope for this normalized ID if no earlier
                // call sharing it is still awaiting a result.
                if (!pending.some(c => c.normId === normId)) {
                    recentPairedByNorm.delete(normId);
                    poisonedNorms.delete(normId);
                }
                recentPairedByRaw.delete(rawId);
                pending.push({ callKey: `${msgIdx}:${blockIdx}`, rawId, normId });
            }
            continue;
        }
        if (msg.role !== 'toolResult' || msg.toolName !== 'task' || typeof msg.toolCallId !== 'string' || !msg.toolCallId) {
            continue;
        }
        const resRaw = msg.toolCallId;
        const resNorm = normalizeTaskToolCallId(resRaw);
        const resHasPipe = resRaw.includes('|');
        const exactMatches = pending.filter(c => c.rawId === resRaw);
        // Normalize `call_X|fc_Y` <-> `call_X` ONLY when exactly one side is bare; two different suffixes never match.
        const compatMatches = pending.filter(c => c.rawId === resRaw || (c.normId === resNorm && resHasPipe !== c.rawId.includes('|')));
        if (exactMatches.length === 1 && (resHasPipe || compatMatches.length === 1) && !poisonedNorms.has(resNorm)) {
            const matched = exactMatches[0];
            pending.splice(pending.indexOf(matched), 1);
            pairs.set(matched.callKey, msgIdx);
            recentPairedByRaw.set(matched.rawId, matched.callKey);
            recentPairedByNorm.set(resNorm, matched.callKey);
            continue;
        }
        if (exactMatches.length === 0 && compatMatches.length === 1 && !poisonedNorms.has(resNorm)) {
            const matched = compatMatches[0];
            pending.splice(pending.indexOf(matched), 1);
            pairs.set(matched.callKey, msgIdx);
            recentPairedByRaw.set(matched.rawId, matched.callKey);
            recentPairedByNorm.set(resNorm, matched.callKey);
            continue;
        }
        if (exactMatches.length > 1 || compatMatches.length > 1) {
            for (let i = pending.length - 1; i >= 0; i--) {
                const c = pending[i];
                if (c.rawId === resRaw || (c.normId === resNorm && resHasPipe !== c.rawId.includes('|'))) {
                    pending.splice(i, 1);
                }
            }
            poisonedNorms.add(resNorm);
            const prevNormKey = recentPairedByNorm.get(resNorm);
            if (prevNormKey) {
                pairs.delete(prevNormKey);
                recentPairedByNorm.delete(resNorm);
            }
            continue;
        }
        // A second toolResult with no matching pending call invalidates the already-paired call for this ID.
        const prevRawKey = recentPairedByRaw.get(resRaw);
        if (prevRawKey) {
            pairs.delete(prevRawKey);
            recentPairedByRaw.delete(resRaw);
        }
        if (!resHasPipe && compatMatches.length === 0) {
            const prevNormKey = recentPairedByNorm.get(resNorm);
            if (prevNormKey) {
                pairs.delete(prevNormKey);
                recentPairedByNorm.delete(resNorm);
                poisonedNorms.add(resNorm);
            }
        }
    }
    return pairs;
}
/** Copy only the projected image/video blocks and verified task subagent links; never mutate the borrowed parser cache. */
function messageForClient(sessionId, message, index, taskProjection, clientView = false) {
    let content = message.content;
    let contentChanged = false;
    const resourceId = typeof message.id === 'string' && VALID_ENTRY_ID_RE.test(message.id)
        ? message.id : String(index);
    if (Array.isArray(message.content)) {
        content = message.content.map((value, blockIndex) => {
            const block = (0, wire_protocol_1.asRecord)(value);
            if (block.type === 'image' && typeof block.data === 'string' && block.data) {
                contentChanged = true;
                const { data: _data, ...metadata } = block;
                return {
                    ...metadata,
                    mimeType: block.mimeType || 'image/png',
                    url: `/api/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(resourceId)}/images/${blockIndex}`,
                };
            }
            if (block.type === 'video' && typeof block.data === 'string' && block.data) {
                contentChanged = true;
                const { data: _data, ...metadata } = block;
                return {
                    ...metadata,
                    mimeType: (0, helper_media_1.isVideoMimeType)(block.mimeType) ? block.mimeType : 'video/mp4',
                    url: `/api/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(resourceId)}/media/${blockIndex}`,
                };
            }
            if (clientView && block.type === 'thinking') {
                const trimmed = stripClientBlockKeys(block, CLIENT_THINKING_DROP_KEYS);
                if (trimmed) {
                    contentChanged = true;
                    return trimmed;
                }
            }
            if (block.type === 'toolCall') {
                const cleaned = (0, tool_event_stream_1.stripUntrustedTaskCallBlock)(block);
                let base = cleaned || block;
                let blockChanged = !!cleaned;
                if (clientView && Object.prototype.hasOwnProperty.call(base, 'partialJson')) {
                    const { partialJson: _partialJson, ...rest } = base;
                    base = rest;
                    blockChanged = true;
                }
                const verified = block.name === 'task' ? taskProjection?.forCall(index, blockIndex) : undefined;
                if (verified?.length) {
                    contentChanged = true;
                    return { ...base, taskSubagents: verified };
                }
                if (blockChanged) {
                    // Strip any persisted/untrusted taskSubagents or route fields from raw JSONL blocks.
                    contentChanged = true;
                    return base;
                }
            }
            return value;
        });
    }
    let outputTruncated;
    if (clientView && message.role === 'toolResult') {
        const fullText = (0, helper_content_js_1.extractTextContent)(message.content);
        if (shouldCapToolResultText(message, fullText)) {
            content = capToolResultContent(content, fullText);
            contentChanged = true;
            outputTruncated = {
                lines: fullText.split('\n').length,
                chars: fullText.length,
                url: `/api/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(resourceId)}/output`,
            };
        }
    }
    let details = message.details;
    let detailsChanged = false;
    if (message.role === 'toolResult') {
        if (message.toolName === 'task') {
            const verified = taskProjection?.forResult(index);
            const rawDetails = (0, helper_values_1.record)(message.details) ? message.details : null;
            const hasRawSubagents = !!(rawDetails && Object.prototype.hasOwnProperty.call(rawDetails, 'subagents'));
            if (clientView) {
                detailsChanged = true;
                details = verified?.length ? { subagents: verified } : undefined;
            }
            else if (verified?.length) {
                detailsChanged = true;
                details = { ...(rawDetails || {}), subagents: verified };
            }
            else if (hasRawSubagents) {
                // Strip any persisted/untrusted details.subagents when the server produced no verified entries.
                detailsChanged = true;
                const { subagents: _stripped, ...rest } = rawDetails;
                details = rest;
            }
        }
        else if (clientView && message.details !== undefined) {
            detailsChanged = true;
            details = (0, tool_event_stream_1.projectToolDetails)(message.toolName, message.details, {
                includeEvalCode: true,
                evalEventLimit: CLIENT_EVAL_EVENT_LIMIT,
            });
        }
    }
    return {
        ...message,
        ...(contentChanged ? { content } : {}),
        ...(detailsChanged ? { details } : {}),
        ...(outputTruncated ? { outputTruncated } : {}),
        index,
    };
}
function imageBlockBytes(session, data) {
    const ref = BLOB_REF_RE.exec(data);
    if (!ref)
        return Buffer.from(data, 'base64');
    const blobsPath = (0, harnesses_1.getHarness)(session.harnessId)?.blobsPath?.();
    if (!blobsPath)
        return null;
    try {
        return fs.readFileSync(path.join(blobsPath, ref[1]));
    }
    catch {
        return null;
    }
}
/**
 * Prime's `get_session_tree` answers `{ flatNodes: [{ entry }], leafId }`; the
 * browser expects pi's projected node shape, built from the daemon's in-memory
 * entries because the file can lag the leaf.
 */
function primeSessionTree(value) {
    const source = (0, wire_protocol_1.asRecord)(value);
    const flatNodes = Array.isArray(source.flatNodes) ? source.flatNodes : [];
    const byId = new Map();
    const ordered = [];
    for (const flat of flatNodes) {
        const entry = (0, wire_protocol_1.asRecord)((0, wire_protocol_1.asRecord)(flat).entry);
        if (typeof entry.id !== 'string' || !entry.id || byId.has(entry.id))
            continue;
        const label = (0, wire_protocol_1.asRecord)(flat).label;
        const node = { entry, label: typeof label === 'string' && label ? label : null, children: [] };
        byId.set(entry.id, node);
        ordered.push(node);
    }
    const roots = [];
    for (const node of ordered) {
        const parent = typeof node.entry.parentId === 'string' ? byId.get(node.entry.parentId) : undefined;
        (parent ? parent.children : roots).push(node);
    }
    const leafId = typeof source.leafId === 'string' && byId.has(source.leafId) ? source.leafId : null;
    const activePathIds = (0, helper_tree_1.collectActivePath)(leafId, id => {
        const parentId = byId.get(id)?.entry.parentId;
        return typeof parentId === 'string' ? parentId : null;
    });
    const preview = (content) => (0, helper_content_js_1.extractTextContent)(content).replace(/[\n\t]/g, ' ').trim().slice(0, 120);
    const nodes = [];
    // Same flattening as pi's getSessionTree: depth grows only at branch points.
    (0, helper_tree_1.walkBranchTree)(roots, (node, depth) => {
        const entry = node.entry;
        const id = String(entry.id);
        const result = {
            id, parentId: typeof entry.parentId === 'string' ? entry.parentId : null,
            type: entry.type, timestamp: String(entry.timestamp ?? ''),
            depth, active: activePathIds.has(id), isLeaf: id === leafId, label: node.label, childCount: node.children.length,
        };
        if (entry.type === 'message') {
            const message = (0, wire_protocol_1.asRecord)(entry.message);
            result.role = typeof message.role === 'string' ? message.role : undefined;
            if (message.role === 'user' || message.role === 'assistant')
                result.text = preview(message.content);
            if (message.role === 'assistant') {
                result.model = typeof message.model === 'string' ? message.model : undefined;
                result.stopReason = typeof message.stopReason === 'string' ? message.stopReason : undefined;
                result.errorMessage = typeof message.errorMessage === 'string' ? message.errorMessage : undefined;
                result.toolCalls = Array.isArray(message.content) ? message.content.flatMap((block) => {
                    const call = (0, wire_protocol_1.asRecord)(block);
                    return call.type === 'toolCall' && typeof call.id === 'string'
                        ? [{ id: call.id, name: String(call.name ?? ''), args: (0, helper_content_js_1.getToolSummary)(String(call.name ?? ''), call.arguments) }]
                        : [];
                }) : [];
            }
            else if (message.role === 'toolResult') {
                result.toolName = typeof message.toolName === 'string' ? message.toolName : undefined;
                result.toolCallId = typeof message.toolCallId === 'string' ? message.toolCallId : undefined;
                result.isError = message.isError === true;
            }
        }
        else if (entry.type === 'compaction') {
            result.tokensBefore = typeof entry.tokensBefore === 'number' ? entry.tokensBefore : undefined;
        }
        else if (entry.type === 'model_change') {
            result.modelId = typeof entry.modelId === 'string' ? entry.modelId : undefined;
            result.provider = typeof entry.provider === 'string' ? entry.provider : undefined;
        }
        else if (entry.type === 'branch_summary') {
            result.summary = typeof entry.summary === 'string' ? entry.summary.slice(0, 120) : undefined;
        }
        nodes.push(result);
        return node.children;
    });
    return { nodes, leafId, activePathIds: [...activePathIds] };
}
/** Leaf-only tree read, falling back to the full tree for older bridges. */
async function liveTreeLeafId(session) {
    if (!session.treeLeafUnsupported) {
        try {
            const result = await session.readTreeLeaf();
            return ((0, helper_values_1.record)(result) ? result.leafId : undefined) ?? null;
        }
        catch (error) {
            if (!/unknown command/i.test((0, http_boundary_1.errorMessage)(error)))
                throw error;
            // Remember per connection: a reconnect may be a newer extension.
            session.treeLeafUnsupported = true;
        }
    }
    const result = await session.readTree();
    return ((0, helper_values_1.record)(result) ? result.leafId : undefined) ?? null;
}
function createSessionReadHandlers({ ownership, catalog, findSessionSource }) {
    const { liveSessionHistoryPending, getRegisteredSession, getRPCSession, getLiveSession, describeRuntime } = ownership;
    /** Any transport: bridge registry, pi-dish RPC child, Prime daemon root. */
    function isLive(sessionId) {
        return !!getRegisteredSession(sessionId) || !!getRPCSession(sessionId)?.alive
            || !!(0, live_sessions_1.primeLiveSession)(sessionId);
    }
    /** Live context usage, whichever backend reports it (roster beats transport stats). */
    function getLiveContextUsage(sessionId) {
        const registered = getRegisteredSession(sessionId);
        if (registered?.contextUsage)
            return registered.contextUsage;
        const stats = getRPCSession(sessionId)?.lastStats;
        if (stats != null)
            return ((0, helper_values_1.record)(stats) && stats.contextUsage) || null;
        const primeStats = (0, live_sessions_1.primeLiveSession)(sessionId)?.lastStats;
        return (0, helper_values_1.record)(primeStats) ? primeStats.contextUsage || null : null;
    }
    async function getOmpShareSnapshot(session) {
        if (session.profileId !== 'omp-v1')
            return undefined;
        const registered = getRegisteredSession(session.routeId);
        if ((0, wire_protocol_1.asRecord)(registered?.capabilities).shareSnapshot !== true)
            return undefined;
        try {
            const live = await getLiveSession(session.routeId);
            if (!(live instanceof bridge_session_1.BridgeSession) || !(0, session_ownership_1.liveSessionSupports)(live, 'shareSnapshot'))
                return undefined;
            return await live.getShareSnapshot();
        }
        catch {
            // A native export remains useful when the live-only snapshot is unavailable.
            return undefined;
        }
    }
    async function exportSessionHtml(session, outputPath, { shareSnapshot, snapshotResolved = false } = {}) {
        if (!snapshotResolved)
            shareSnapshot = await getOmpShareSnapshot(session);
        return piSDK.exportSessionHtml(session.file, outputPath, session.profileId, { shareSnapshot });
    }
    function serveMessageMediaBlock(req, res, allowVideo) {
        const messageId = req.params.messageId;
        const blockIndex = Number(req.params.blockIndex);
        if (!VALID_ENTRY_ID_RE.test(messageId) || !Number.isInteger(blockIndex) || blockIndex < 0) {
            res.status(400).json({ error: allowVideo ? 'valid message id and media index required' : 'valid message id and image index required' });
            return;
        }
        const session = findSessionSource(req.params.id);
        if (!session) {
            res.status(404).json({ error: 'Session not found' });
            return;
        }
        let message = (0, session_files_1.readSessionMessageById)(session, messageId);
        if (!message && /^\d+$/.test(messageId)) {
            const legacyIndex = Number(messageId);
            if (Number.isSafeInteger(legacyIndex))
                message = (0, session_files_1.readSessionMessages)(session)[legacyIndex];
        }
        const content = message?.content;
        const block = (0, wire_protocol_1.asRecord)(content == null ? undefined : Reflect.get(Object(content), String(blockIndex)));
        const isImage = block.type === 'image';
        const isVideo = allowVideo && block.type === 'video';
        if ((!isImage && !isVideo) || typeof block.data !== 'string' || !block.data) {
            res.status(404).json({ error: allowVideo ? 'Media not found' : 'Image not found' });
            return;
        }
        const bytes = imageBlockBytes(session, block.data);
        if (!bytes) {
            res.status(404).json({ error: allowVideo ? 'Media not found' : 'Image not found' });
            return;
        }
        const mimeType = isVideo
            ? ((0, helper_media_1.isVideoMimeType)(block.mimeType) ? block.mimeType.trim().toLowerCase() : 'video/mp4')
            : (typeof block.mimeType === 'string' && /^image\/[A-Za-z0-9.+-]+$/.test(block.mimeType)
                ? block.mimeType : 'image/png');
        res.setHeader('Cache-Control', 'private, no-cache');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        // An SVG opened as a page would run its scripts on pi-dish's origin; sandboxed it still shows in an <img>.
        if (/^image\/svg/i.test(mimeType))
            res.setHeader('Content-Security-Policy', 'sandbox');
        if (isVideo) {
            (0, range_response_1.sendRangedBuffer)(req, res, bytes, { mimeType });
            return;
        }
        res.type(mimeType).send(bytes);
    }
    async function readMessagesForSession(source, sessionId, isActive) {
        if (source.harnessId === 'omp' && isActive) {
            try {
                const sess = await getLiveSession(sessionId);
                if (sess instanceof bridge_session_1.BridgeSession && (0, session_ownership_1.liveSessionSupports)(sess, 'treeRead')) {
                    return (0, session_files_1.readSessionMessagesAtLeaf)(source, await liveTreeLeafId(sess));
                }
            }
            catch {
                // History stays readable when the captured bridge disappears.
            }
        }
        return (0, session_files_1.readSessionMessages)(source);
    }
    const image = (req, res) => serveMessageMediaBlock(req, res, false);
    const media = (req, res) => serveMessageMediaBlock(req, res, true);
    const output = async (req, res) => {
        try {
            const messageId = req.params.messageId;
            if (!VALID_ENTRY_ID_RE.test(messageId)) {
                res.status(400).json({ error: 'valid message id required' });
                return;
            }
            const sessionId = req.params.id;
            const source = findSessionSource(sessionId);
            if (!source) {
                res.status(404).json({ error: 'Session not found' });
                return;
            }
            let message = (0, session_files_1.readSessionMessageById)(source, messageId);
            if (!message) {
                const active = isLive(sessionId), isNumeric = /^\d+$/.test(messageId);
                if (isNumeric || (source.harnessId === 'omp' && active)) {
                    const all = await readMessagesForSession(source, sessionId, active);
                    message = all.find(m => m.id === messageId) || (isNumeric && Number.isSafeInteger(Number(messageId)) ? all[Number(messageId)] : null) || null;
                }
            }
            if (!message || message.role !== 'toolResult') {
                res.status(404).json({ error: 'Tool output not found' });
                return;
            }
            const text = (0, helper_content_js_1.extractTextContent)(message.content);
            res.setHeader('Cache-Control', 'private, no-store');
            res.json({ text, lines: text.split('\n').length, chars: text.length });
        }
        catch (error) {
            res.status(500).json({ error: (0, http_boundary_1.errorMessage)(error) });
        }
    };
    const messages = async (req, res) => {
        const sessionId = req.params.id;
        const clientView = req.query.view === 'client';
        const viewField = clientView ? { view: 'client' } : {};
        const isActive = isLive(sessionId);
        const source = findSessionSource(sessionId);
        if (!source) {
            res.json({ ...viewField, messages: [], session: { id: sessionId, isActive }, totalMessages: 0,
                firstIndex: null, lastIndex: null, hasMore: false });
            return;
        }
        // Pricing is optional response metadata, never a transcript dependency.
        if (source.harnessId === 'pi' || source.harnessId === 'omp')
            void (0, harness_pricing_1.refreshHarnessPricing)(source.harnessId);
        const cursor = (value) => {
            const n = parseInt(String(value), 10);
            return Number.isFinite(n) ? n : null;
        };
        const limit = Math.max(1, Math.min(500, parseInt(String(req.query.limit), 10) || 50));
        const before = req.query.before != null ? cursor(req.query.before) : null;
        const after = req.query.after != null ? cursor(req.query.after) : null;
        const routeId = source.routeId;
        const identity = (0, session_ownership_1.sessionIdentityFields)(source.harnessId, source.nativeSessionId);
        const info = { ...catalog.parseSessionFile(source) };
        const label = (0, session_catalog_1.subsessionLabel)(source);
        if (label)
            info.name = label;
        const liveUsage = (0, wire_protocol_1.asRecord)(getLiveContextUsage(sessionId));
        if (liveUsage.tokens != null)
            info.contextTokens = liveUsage.tokens;
        if (liveUsage.percent != null)
            info.contextPercent = Math.round(Number(liveUsage.percent) * 10) / 10;
        if (liveUsage.contextWindow)
            info.contextWindow = liveUsage.contextWindow;
        const all = await readMessagesForSession(source, sessionId, isActive);
        const totalMessages = all.length;
        let startIdx, endIdx;
        if (after != null) {
            startIdx = Math.max(0, after + 1);
            endIdx = totalMessages - 1;
        }
        else if (before != null) {
            endIdx = before - 1;
            startIdx = Math.max(0, endIdx - limit + 1);
        }
        else {
            endIdx = totalMessages - 1;
            startIdx = Math.max(0, endIdx - limit + 1);
        }
        if (startIdx > endIdx || totalMessages === 0) {
            res.json({ ...viewField, messages: [], session: { ...identity, isActive, ...info }, totalMessages,
                firstIndex: null, lastIndex: null, hasMore: startIdx > 0 && totalMessages > 0 });
            return;
        }
        const pageMessages = all.slice(startIdx, endIdx + 1);
        const descriptor = (0, harnesses_1.getHarness)(source.harnessId);
        let taskProjection;
        if (descriptor?.nestedSubsessions && source.file.endsWith('.jsonl')) {
            const hasTaskCallInPage = pageMessages.some(m => m.role === 'assistant' && Array.isArray(m.content)
                && m.content.some(block => (0, helper_values_1.record)(block) && block.type === 'toolCall' && block.name === 'task'));
            const hasTaskResultInPage = pageMessages.some(m => m.role === 'toolResult' && m.toolName === 'task');
            if (hasTaskCallInPage || hasTaskResultInPage) {
                // Pure in-memory occurrence pairing (zero filesystem work for off-page invocations).
                const pairedResultByCall = hasTaskCallInPage ? pairTaskCallsInMemory(all) : null;
                // Lazily builds at most ONE authoritative discovery snapshot for the whole page request.
                const resolveAgent = (0, session_discovery_1.createNestedSubsessionResolver)({
                    descriptor,
                    snapshotTtlMs: 0,
                    live: route => ownership.liveSourceObservations(route),
                }).forParentFrame(source.file);
                const resolvedByMsgIdx = new Map();
                const resolveResultMsg = (msgIdx) => {
                    const cached = resolvedByMsgIdx.get(msgIdx);
                    if (cached)
                        return cached;
                    const msg = all[msgIdx];
                    const subagents = msg && msg.role === 'toolResult' && msg.toolName === 'task'
                        ? (0, tool_event_stream_1.extractTaskSubagents)(msg.details, resolveAgent, { allowProjectedSubagents: false })
                        : [];
                    resolvedByMsgIdx.set(msgIdx, subagents);
                    return subagents;
                };
                taskProjection = {
                    forCall(msgIdx, blockIdx) {
                        const resIdx = pairedResultByCall?.get(`${msgIdx}:${blockIdx}`);
                        return resIdx !== undefined ? resolveResultMsg(resIdx) : undefined;
                    },
                    forResult(msgIdx) {
                        return resolveResultMsg(msgIdx);
                    },
                };
            }
        }
        const slice = pageMessages.map((m, i) => messageForClient(routeId, m, startIdx + i, taskProjection, clientView));
        res.json({ ...viewField, messages: slice, session: { ...identity, isActive, ...info }, totalMessages,
            firstIndex: startIdx, lastIndex: endIdx, hasMore: startIdx > 0 });
    };
    const search = (req, res) => {
        const rawQuery = req.query.q || '';
        // Express permits structured query values; those fail like a string method call would.
        if (typeof rawQuery !== 'string')
            throw new TypeError('query.trim is not a function');
        const query = rawQuery.trim().toLowerCase();
        if (!query) {
            res.json({ matches: [], totalMessages: 0 });
            return;
        }
        const mode = String(req.query.mode || 'message');
        if (mode !== 'message' && mode !== 'any') {
            res.status(400).json({ error: 'mode must be message or any' });
            return;
        }
        const source = findSessionSource(req.params.id);
        if (!source) {
            res.status(404).json({ error: 'Session not found' });
            return;
        }
        const tokens = query.split(/\s+/).filter(Boolean);
        // Per-message text is memoized with the parsed messages, so a repeat search
        // over an unchanged session only scans strings.
        const { messages: all, texts } = (0, session_files_1.readSessionSearchText)(source);
        const matches = [];
        for (let i = 0; i < all.length; i++) {
            const text = texts[i] || '';
            const matched = mode === 'any' ? tokens.some(t => text.includes(t)) : tokens.every(t => text.includes(t));
            if (text && matched)
                matches.push({ index: i, role: all[i].role });
        }
        res.json({ matches, totalMessages: all.length });
    };
    const stats = async (req, res) => {
        const sessionId = req.params.id;
        try {
            const source = findSessionSource(sessionId);
            if (!source) {
                if (liveSessionHistoryPending(sessionId)) {
                    res.status(409).json({ error: 'Session has no persisted history yet' });
                    return;
                }
                res.status(404).json({ error: 'Session not found' });
                return;
            }
            if (source.harnessId === 'pi' || source.harnessId === 'omp')
                await (0, harness_pricing_1.refreshHarnessPricing)(source.harnessId);
            const { tokens, reasoningTokens, hardCacheMisses, cost, costs, costUnavailable, responseTiming, ttftTiming, userMessages, assistantMessages, toolCalls, toolResults, compactions, genMs, genOutput, streamMs, streamOutput, providers, apis, fastCalls, planModelSpends, } = (0, session_files_1.getSessionStats)(source);
            const now = Date.now();
            const planModelSpendsWire = planModelSpends?.length
                ? planModelSpends.map(m => {
                    const week = (0, plan_limits_1.sumSlotsInRange)(m.slots, now - plan_limits_1.WEEK_MS, now);
                    return {
                        provider: m.provider,
                        model: m.model,
                        totalCostUsd: m.totalCostUsd,
                        currentWeekCostUsd: week.cost,
                        handoverCostUsd: m.handoverCostUsd,
                        currentWeekHandoverCostUsd: week.rolloverCost,
                    };
                })
                : null;
            const isHub = (0, plan_limits_1.isPlanLimitsHub)(remoteHosts.listRemotes().length, (0, dish_store_1.readDishSettings)());
            const planLimit = isHub && planModelSpends?.length
                ? (0, plan_limits_1.estimateSessionPlanLimits)(planModelSpends.map((m, i) => ({
                    ...planModelSpendsWire[i],
                    slots: m.slots,
                })), Math.max(1, userMessages || assistantMessages), undefined, now)
                : null;
            const reg = getRegisteredSession(sessionId);
            const contextUsage = getLiveContextUsage(sessionId);
            const info = catalog.parseSessionFile(source);
            res.json({
                sessionFile: source.file,
                sessionId: source.routeId,
                ...(0, session_ownership_1.sessionIdentityFields)(source.harnessId, source.nativeSessionId),
                runtime: await describeRuntime(sessionId),
                cwd: reg?.cwd || info.cwd || null,
                model: reg?.model || info.model || null,
                thinkingLevel: reg?.thinkingLevel || null,
                userMessages, assistantMessages, toolCalls, toolResults, compactions,
                totalMessages: userMessages + assistantMessages + toolResults,
                tokens: { ...tokens, total: tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite },
                cost, costs, costUnavailable, reasoningTokens, hardCacheMisses,
                responseTiming, ttftTiming, genMs, genOutput, streamMs, streamOutput, providers, apis, fastCalls,
                ...(planLimit ? { planLimit } : {}),
                ...(planModelSpendsWire ? { planModelSpends: planModelSpendsWire } : {}),
                contextUsage: contextUsage || {
                    tokens: info.contextTokens || null,
                    contextWindow: info.contextWindow,
                    percent: info.contextPercent ?? null,
                },
            });
        }
        catch (error) {
            res.status(500).json({ error: (0, http_boundary_1.errorMessage)(error) });
        }
    };
    const tree = async (req, res) => {
        try {
            const identity = (0, session_ownership_1.routeIdentity)(req.params.id);
            if (!identity) {
                res.status(400).json({ error: 'Invalid session ID' });
                return;
            }
            if (identity.harnessId === 'omp') {
                // Resolve before connecting: a definitive socket failure can prune registry state.
                const source = findSessionSource(req.params.id);
                let sess;
                try {
                    sess = await getLiveSession(req.params.id);
                }
                catch {
                    if (!source) {
                        res.status(404).json({ error: 'Session not found' });
                        return;
                    }
                    res.status(409).json({ error: 'This Oh My Pi session has no reachable live bridge for tree reads.' });
                    return;
                }
                if (!sess) {
                    if (!source) {
                        res.status(404).json({ error: 'Session not found' });
                        return;
                    }
                    res.status(409).json({ error: 'Reading the tree of an inactive Oh My Pi session is not supported.' });
                    return;
                }
                if (!(0, session_ownership_1.liveSessionSupports)(sess, 'treeRead')) {
                    res.status(409).json({ error: 'This Oh My Pi session does not advertise live tree reads.' });
                    return;
                }
                if (!(sess instanceof bridge_session_1.BridgeSession)) {
                    res.status(409).json({ error: 'This Oh My Pi session has no live bridge connection for tree reads.' });
                    return;
                }
                try {
                    res.json(await sess.readTree());
                    return;
                }
                catch (error) {
                    const message = (0, http_boundary_1.errorMessage)(error);
                    if (/unknown command/i.test(message)) {
                        res.status(409).json({ error: 'The Oh My Pi session is running an older pi-dish bridge; reload or restart it to enable tree reads.' });
                        return;
                    }
                    if (/unavailable|does not expose/i.test(message)) {
                        res.status(409).json({ error: message });
                        return;
                    }
                    throw error;
                }
            }
            if (identity.harnessId === 'prime') {
                // The daemon is the only authority on the live leaf; map its flat Pi
                // entries into the projected node shape the tree UI consumes.
                let sess = null;
                try {
                    sess = await getLiveSession(req.params.id);
                }
                catch {
                    sess = null;
                }
                if (!(sess instanceof prime_daemon_1.PrimeDaemonSession)) {
                    res.status(409).json({ error: 'Reading the tree of an inactive Prime Agent session is not supported.' });
                    return;
                }
                if (!(0, session_ownership_1.liveSessionSupports)(sess, 'treeRead')) {
                    res.status(409).json({ error: 'This Prime Agent session does not support live tree reads.' });
                    return;
                }
                res.json(primeSessionTree(await sess.readTree()));
                return;
            }
            if (identity.harnessId === 'agy') {
                res.status(409).json({ error: 'Antigravity sessions have no pi-dish session tree; agy owns its transcript and ACP exposes no tree.' });
                return;
            }
            if (identity.harnessId !== 'pi') {
                res.status(409).json({ error: 'Session tree reads are not supported for this harness.' });
                return;
            }
            const source = findSessionSource(req.params.id);
            if (!source) {
                res.status(404).json({ error: 'Session not found' });
                return;
            }
            res.json(await piSDK.getSessionTree(source.file));
        }
        catch (error) {
            res.status(500).json({ error: (0, http_boundary_1.errorMessage)(error) });
        }
    };
    const exportHandler = async (req, res) => {
        try {
            const source = findSessionSource(req.params.id);
            if (!source) {
                if (liveSessionHistoryPending(req.params.id)) {
                    res.status(409).json({ error: 'Session has no persisted history yet' });
                    return;
                }
                res.status(404).json({ error: 'Session not found' });
                return;
            }
            if (source.harnessId !== 'pi' && source.harnessId !== 'omp' && source.harnessId !== 'agy') {
                res.status(409).json({ error: 'HTML export is only supported for Pi, OMP, and Antigravity sessions.' });
                return;
            }
            const outPath = path.join(os.tmpdir(), `pi-dish-export-${req.params.id.slice(-12)}.html`);
            const htmlPath = await exportSessionHtml(source, outPath);
            const downloadName = source.profileId === 'agy-brain-v1'
                ? `${source.nativeSessionId}.html`
                : path.basename(source.file, '.jsonl') + '.html';
            res.download(htmlPath, downloadName);
        }
        catch (error) {
            res.status(500).json({ error: (0, http_boundary_1.errorMessage)(error) });
        }
    };
    return { image, media, output, messages, search, stats, tree, export: exportHandler, exportSessionHtml, getOmpShareSnapshot };
}
