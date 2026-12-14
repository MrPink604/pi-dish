// Generated from src/core/session-api.ts; edit that source and run npm run build:core.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.LIVE_SESSION_NAME_PLACEHOLDER = void 0;
exports.parseFastModeValue = parseFastModeValue;
exports.decodeFastModeState = decodeFastModeState;
exports.decodeSessionRow = decodeSessionRow;
exports.decodeSessionMutationPatch = decodeSessionMutationPatch;
exports.decodeSessionActivityPatch = decodeSessionActivityPatch;
exports.decodeSessionTranscriptPatch = decodeSessionTranscriptPatch;
exports.decodeSessionMetadata = decodeSessionMetadata;
exports.decodeSessionList = decodeSessionList;
exports.sessionForClient = sessionForClient;
exports.normalizeModels = normalizeModels;
exports.decodeModelCatalog = decodeModelCatalog;
exports.decodeMutationResult = decodeMutationResult;
exports.decodeThinkingResult = decodeThinkingResult;
exports.decodeFastModeResult = decodeFastModeResult;
exports.decodeEnabledModelsResult = decodeEnabledModelsResult;
exports.thinkingResult = thinkingResult;
exports.turnEnd = turnEnd;
const helper_values_1 = require("./helper-values");
exports.LIVE_SESSION_NAME_PLACEHOLDER = 'New Session';
function parseFastModeValue(value) {
    if (typeof value === 'boolean')
        return value ? 'fast' : 'off';
    if (value === 'off' || value === 'fast' || value === 'ultrafast')
        return value;
    return null;
}
/** Own, enumerable data property: `__proto__` from the wire must stay ordinary data. */
function define(target, key, value) {
    Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true });
}
function text(value) { return typeof value === 'string' && value.length > 0; }
function invalid(kind) { throw new Error(`Invalid ${kind} response`); }
const optionalString = (value) => typeof value === 'string' ? value : undefined;
const nullableString = (value) => value === null ? null : optionalString(value);
const optionalNumber = (value) => (0, helper_values_1.finite)(value) ? value : undefined;
const optionalBoolean = (value) => typeof value === 'boolean' ? value : undefined;
function decodeFastModeState(value) {
    if (!(0, helper_values_1.record)(value) || typeof value.available !== 'boolean' ||
        typeof value.enabled !== 'boolean' || typeof value.active !== 'boolean')
        return undefined;
    const mode = value.mode === 'off' || value.mode === 'fast' || value.mode === 'ultrafast'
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
const optionalCacheExpiry = (value) => {
    if (value === null)
        return null;
    if (!(0, helper_values_1.record)(value) || !(0, helper_values_1.finite)(value.refreshedAt) || !(0, helper_values_1.finite)(value.expiresAt) || !(0, helper_values_1.finite)(value.retentionMs) ||
        typeof value.retention !== 'string' || !['fixed', 'minimum', 'estimate', 'learned'].includes(String(value.basis)))
        return undefined;
    return { refreshedAt: value.refreshedAt, expiresAt: value.expiresAt, retentionMs: value.retentionMs,
        retention: value.retention, basis: value.basis };
};
const optionalHibernation = (value) => {
    if (value === null)
        return null;
    if (!(0, helper_values_1.record)(value) || typeof value.hibernatedAt !== 'string' || typeof value.reason !== 'string' || !(0, helper_values_1.finite)(value.freedBytes)
        || !Array.isArray(value.discarded) || !value.discarded.every(item => typeof item === 'string'))
        return undefined;
    return { hibernatedAt: value.hibernatedAt, reason: value.reason, freedBytes: value.freedBytes, discarded: [...value.discarded] };
};
const fieldDecoders = {
    name: nullableString, model: nullableString, thinkingLevel: nullableString, fastMode: decodeFastModeState,
    harnessId: optionalString, harnessLabel: optionalString, capabilities: decodeCapabilities,
    isActive: optionalBoolean, closeMode: optionalString, conflicted: optionalBoolean,
    liveInstanceCount: optionalNumber, contextPercent: optionalNumber, contextTokens: optionalNumber,
    contextWindow: optionalNumber, cacheExpiry: optionalCacheExpiry,
    messageCount: optionalNumber,
    lastActivity: value => value === null || typeof value === 'string' || (0, helper_values_1.finite)(value) ? value : undefined,
    turnInProgress: optionalBoolean, askPending: optionalBoolean, compacting: optionalBoolean, cwd: nullableString,
    subagentLive: optionalBoolean, parentId: nullableString, parentSource: nullableString,
    parentLaunchBasis: nullableString,
    familyParentId: nullableString, routine: optionalString, routineId: optionalString,
    routineInvocationId: optionalString, searchSnippet: optionalString, searchScore: optionalNumber,
    hibernation: optionalHibernation, private: optionalBoolean,
    cuOwnerId: optionalString, cuDesktopAccessLost: optionalBoolean, cuDesktopChecking: optionalBoolean,
};
function decodeCapabilities(value) {
    if (value === undefined)
        return undefined;
    if (!(0, helper_values_1.record)(value))
        return invalid('session capabilities');
    const capabilities = {};
    for (const [key, enabled] of Object.entries(value)) {
        if (typeof enabled !== 'boolean')
            return invalid('session capabilities');
        define(capabilities, key, enabled);
    }
    return capabilities;
}
function decodeFields(value) {
    const fields = {};
    for (const key of Object.keys(fieldDecoders)) {
        if (!Object.hasOwn(value, key))
            continue;
        const decoded = fieldDecoders[key](value[key]);
        if (decoded !== undefined)
            define(fields, key, decoded);
    }
    return fields;
}
/**
 * Browser ingress with fatal control checks; malformed presentation fields are
 * omitted, never smuggled into extras. Accepts serialized wire timestamps.
 */
function decodeSessionRow(value) {
    if (!(0, helper_values_1.record)(value) || !Object.hasOwn(value, 'id'))
        return invalid('session');
    validateSessionControls(value);
    const wire = value;
    const extras = {};
    for (const [key, extra] of Object.entries(wire)) {
        if (key === 'id' || key === 'host' || key === 'hostLabel' || Object.hasOwn(fieldDecoders, key))
            continue;
        define(extras, key, extra);
    }
    return { id: wire.id, fields: decodeFields(wire), extras };
}
function decodePatch(value, keys) {
    if (!(0, helper_values_1.record)(value))
        return invalid('session patch');
    // Every selected property is optional; values enter only through its decoder.
    const patch = {};
    for (const key of keys) {
        if (!Object.hasOwn(value, key) || value[key] === undefined)
            continue;
        const decoded = fieldDecoders[key](value[key]);
        if (decoded === undefined)
            return invalid('session patch');
        define(patch, key, decoded);
    }
    return patch;
}
function decodeSessionMutationPatch(value) {
    return decodePatch(value, ['name', 'model', 'thinkingLevel', 'fastMode']);
}
function decodeSessionActivityPatch(value) {
    return decodePatch(value, ['turnInProgress', 'askPending', 'compacting']);
}
function decodeSessionTranscriptPatch(value) {
    return decodePatch(value, ['name', 'model', 'cwd', 'messageCount', 'contextTokens', 'contextWindow', 'contextPercent', 'cacheExpiry', 'lastActivity', 'isActive']);
}
function validateSessionControls(value) {
    if (!(0, helper_values_1.record)(value) || !text(value.id))
        return invalid('session');
    for (const key of ['name', 'model', 'thinkingLevel']) {
        if (value[key] !== undefined && value[key] !== null && typeof value[key] !== 'string')
            return invalid('session');
    }
    if (value.harnessId !== undefined && !text(value.harnessId))
        return invalid('session');
    if (value.isActive !== undefined && typeof value.isActive !== 'boolean')
        return invalid('session');
}
function decodeSessionMetadata(value) {
    validateSessionControls(value);
    const capabilities = decodeCapabilities(value.capabilities);
    // The checks establish every named property; extras are deliberately unknown.
    return { ...value, ...(capabilities ? { capabilities } : {}) };
}
function decodeSessionList(value) {
    if (!(0, helper_values_1.record)(value) || !Array.isArray(value.active) || !Array.isArray(value.previous)
        || (value.children !== undefined && !Array.isArray(value.children)))
        return invalid('session list');
    return { active: value.active.map(decodeSessionRow), previous: value.previous.map(decodeSessionRow),
        ...(Array.isArray(value.children) ? { children: value.children.map(decodeSessionRow) } : {}),
        ...(typeof value.indexing === 'boolean' ? { indexing: value.indexing } : {}),
        ...(typeof value.discoveryTruncated === 'boolean' ? { discoveryTruncated: value.discoveryTruncated } : {}),
        ...((0, helper_values_1.finite)(value.discoverySkipped) ? { discoverySkipped: value.discoverySkipped } : {}) };
}
function sessionForClient(session) {
    // Wire projection only: Date values stay until JSON serialization.
    const { sessionKey, nativeSessionId, profileId, profileVersion, sessionFile, parentSession, parentSessionSource, pid, ...client } = session;
    return client;
}
function pricing(value) {
    if (!(0, helper_values_1.record)(value) || !(0, helper_values_1.finite)(value.input) || !(0, helper_values_1.finite)(value.output))
        return null;
    return { input: value.input, output: value.output,
        ...((0, helper_values_1.finite)(value.cacheRead) ? { cacheRead: value.cacheRead } : {}),
        ...((0, helper_values_1.finite)(value.cacheWrite) ? { cacheWrite: value.cacheWrite } : {}) };
}
// 'persistent' is OMP's model-gated 24-hour task mode (Codex gpt-6.3-astra).
const THINKING_LEVELS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'persistent']);
/** Harness model discovery accepts native refs/records, then projects API rows. */
function normalizeModels(value) {
    if (!Array.isArray(value))
        return [];
    return value.flatMap((item) => {
        if (typeof item === 'string') {
            const slash = item.indexOf('/');
            if (slash <= 0 || slash === item.length - 1)
                return [];
            const provider = item.slice(0, slash), id = item.slice(slash + 1);
            return [{ id, provider, name: id, selector: item, contextWindow: 0,
                    thinking: null, pricing: null, free: false }];
        }
        if (!(0, helper_values_1.record)(item))
            return [];
        const id = item.id || item.modelId;
        if (!text(id) || !text(item.provider))
            return [];
        const cost = pricing(item.pricing || item.cost);
        // OMP's live registry carries the same ladder as `models --json`, nested
        // under thinking.efforts (effort, budget and adaptive modes alike).
        const thinking = (0, helper_values_1.record)(item.thinking) ? item.thinking.efforts : item.thinking;
        return [{ id, provider: item.provider, name: text(item.name) ? item.name : id,
                selector: text(item.selector) ? item.selector : `${item.provider}/${id}`,
                contextWindow: (0, helper_values_1.finite)(item.contextWindow) ? item.contextWindow : 0,
                reasoning: typeof item.reasoning === 'boolean' ? item.reasoning : undefined,
                thinking: Array.isArray(thinking) ? thinking.filter((level) => typeof level === 'string' && THINKING_LEVELS.has(level)) : null,
                pricing: cost, free: !!cost && cost.input === 0 && cost.output === 0 }];
    });
}
/** Decode API/catalog-cache rows, preserving extra metadata and optional legacy fields. */
function decodeModelCatalog(value) {
    if (!Array.isArray(value))
        return invalid('model catalog');
    return value.map((item) => {
        if (!(0, helper_values_1.record)(item) || !text(item.id) || !text(item.provider))
            return invalid('model catalog');
        if (item.enabled !== undefined && typeof item.enabled !== 'boolean')
            return invalid('model catalog');
        if (item.selector !== undefined && item.selector !== null && typeof item.selector !== 'string')
            return invalid('model catalog');
        const model = normalizeModels([item])[0];
        return { ...item, ...model, ...(item.enabled === undefined ? {} : { enabled: item.enabled }) };
    });
}
function decodeMutationResult(value) {
    if (!(0, helper_values_1.record)(value) || value.success !== true)
        return invalid('mutation');
    return { ...value, success: true };
}
function decodeThinkingResult(value) {
    const result = decodeMutationResult(value);
    if (!text(result.level))
        return invalid('thinking');
    return { ...result, level: result.level };
}
function decodeFastModeResult(value) {
    const result = decodeMutationResult(value);
    return { ...result, fastMode: decodeFastModeState(result.fastMode) ?? null };
}
function decodeEnabledModelsResult(value) {
    const result = decodeMutationResult(value);
    if (result.enabledModels !== null && (!Array.isArray(result.enabledModels) || !result.enabledModels.every(text)))
        return invalid('enabled models');
    return { ...result, enabledModels: result.enabledModels === null ? null : [...result.enabledModels] };
}
/** A harness can acknowledge the mutation without reporting a usable level. */
function thinkingResult(value, requested) {
    return { success: true, level: (0, helper_values_1.record)(value) && text(value.level) ? value.level : requested };
}
/**
 * How `message`, the newest of a transcript, ended its turn, or null when the turn goes on. Only an assistant message
 * ends a turn; a tool result, a notice (custom, developer, system), a summary or a user prompt never does. `error` and
 * `aborted` end it whatever the message holds. Otherwise a message with a tool call goes on to run it (Pi runs every
 * call a message holds, even under `stop` or `length`), as does `toolUse` or any other unfinished stop reason. `length`
 * ends the turn; `stop` ends it with text, or, once the session is not `busy`, without: agy closes a turn that ended on
 * a tool call with a usage-only shell (shown as "(no text)"). A message with no stop reason ends it only with text, so
 * a thinking-only or usage-only shell does not. Pi, OMP and agy mirrors share this shape.
 */
function turnEnd(message, busy) {
    if (!(0, helper_values_1.record)(message) || message.role !== 'assistant')
        return null;
    const reason = message.stopReason;
    if (reason === 'error' || reason === 'aborted')
        return reason;
    const blocks = Array.isArray(message.content) ? message.content : [];
    if (blocks.some(block => (0, helper_values_1.record)(block) && (block.type === 'toolCall' || block.type === 'tool_use')))
        return null;
    if (reason === 'length')
        return reason;
    const said = typeof message.content === 'string'
        ? message.content.trim() !== ''
        : blocks.some(block => (0, helper_values_1.record)(block) && block.type === 'text' && text(block.text) && block.text.trim() !== '');
    if (reason === 'stop')
        return said || !busy ? 'stop' : null;
    return (reason === undefined || reason === null || reason === '') && said ? 'stop' : null;
}
