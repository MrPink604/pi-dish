// Generated from src/core/session-index-data.ts; edit that source and run npm run build:core.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.COST_KEYS = exports.TOKEN_KEYS = void 0;
exports.checkSearchLeaf = checkSearchLeaf;
exports.decodeUsage = decodeUsage;
exports.decodeSkillState = decodeSkillState;
exports.decodeSkillRecords = decodeSkillRecords;
/** Persisted index projections and their consumed disk-ingress validation. */
const helper_values_1 = require("./helper-values");
/** Only tree identity remains untrusted after the typed parser's search projection. */
function checkSearchLeaf(value) {
    if (value.leafId !== null && typeof value.leafId !== 'string')
        throw new TypeError('Invalid search projection');
}
function nullableString(value) { return value === null || typeof value === 'string'; }
function usageState(value) {
    return (0, helper_values_1.record)(value) && nullableString(value.provider) && typeof value.model === 'string' &&
        (value.serviceTier === undefined || (0, helper_values_1.record)(value.serviceTier) &&
            Object.entries(value.serviceTier).every(([family, tier]) => ['openai', 'anthropic', 'google'].includes(family) && typeof tier === 'string'));
}
exports.TOKEN_KEYS = ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning'];
exports.COST_KEYS = ['input', 'output', 'cacheRead', 'cacheWrite', 'total'];
const COUNTER_KEYS = ['calls', 'measured', 'durationMs', 'slowestMs'];
const OPTIONAL_COUNTER_KEYS = [
    'genOutput', 'genMs', 'ttftCount', 'ttftMs', 'slowestTtftMs', 'streamOutput', 'streamMs', 'fastCalls',
];
function numericFields(value, keys, required) {
    return (0, helper_values_1.record)(value) && keys.every(key => (!required && value[key] === undefined) || (0, helper_values_1.finite)(value[key]));
}
function usageBucket(value) {
    return (0, helper_values_1.record)(value) &&
        COUNTER_KEYS.every(key => value[key] === undefined || (0, helper_values_1.finite)(value[key])) &&
        OPTIONAL_COUNTER_KEYS.every(key => value[key] === undefined || (0, helper_values_1.finite)(value[key])) &&
        (value.tokens === undefined || numericFields(value.tokens, exports.TOKEN_KEYS, false)) &&
        (value.costs === undefined || numericFields(value.costs, exports.COST_KEYS, false)) &&
        (value.costUnavailable === undefined || numericFields(value.costUnavailable, exports.COST_KEYS, false));
}
function usageTotal(value) {
    return (0, helper_values_1.record)(value) && numericFields(value, COUNTER_KEYS, true) &&
        OPTIONAL_COUNTER_KEYS.every(key => value[key] === undefined || (0, helper_values_1.finite)(value[key])) &&
        numericFields(value.tokens, exports.TOKEN_KEYS, true) &&
        numericFields(value.costs, exports.COST_KEYS, true) &&
        numericFields(value.costUnavailable, exports.COST_KEYS, true);
}
function usageDays(value) {
    return (0, helper_values_1.record)(value) && Object.values(value).every(usageBucket);
}
function usageSlotBucket(value) {
    return (0, helper_values_1.record)(value) && (0, helper_values_1.finite)(value.cost) && (0, helper_values_1.finite)(value.calls) &&
        (value.rolloverCost === undefined || (0, helper_values_1.finite)(value.rolloverCost)) &&
        (value.rolloverCalls === undefined || (0, helper_values_1.finite)(value.rolloverCalls)) &&
        (value.fastCost === undefined || (0, helper_values_1.finite)(value.fastCost)) &&
        (value.ultrafastCost === undefined || (0, helper_values_1.finite)(value.ultrafastCost)) &&
        (value.unpricedCalls === undefined || (0, helper_values_1.finite)(value.unpricedCalls));
}
function usageModel(value) {
    return (0, helper_values_1.record)(value) && usageBucket(value) &&
        typeof value.provider === 'string' && typeof value.model === 'string' &&
        (value.apis === undefined || (Array.isArray(value.apis) && value.apis.every(api => typeof api === 'string'))) &&
        (value.slots === undefined || ((0, helper_values_1.record)(value.slots) && Object.values(value.slots).every(usageSlotBucket))) &&
        usageDays(value.days);
}
function indexedUsage(value) {
    return (0, helper_values_1.record)(value) && usageTotal(value.total) && usageDays(value.days) && (0, helper_values_1.record)(value.models) &&
        Object.values(value.models).every(usageModel) && nullableString(value.cwd) &&
        (value.state === undefined || usageState(value.state));
}
function decodeUsage(value) {
    // Retain absent legacy continuity and sparse day/model counters without
    // filling zeroes or copying the persisted buckets. Only state permits delta reads.
    return indexedUsage(value) ? value : null;
}
function decodeSkillState(value) {
    if (!(0, helper_values_1.record)(value) || !nullableString(value.cwd) || !usageState(value))
        return null;
    return { cwd: value.cwd, provider: value.provider, model: value.model };
}
function skillActivation(value) {
    if (!(0, helper_values_1.record)(value) || typeof value.skill !== 'string' || typeof value.file !== 'string' ||
        !(value.kind === 'read' || value.kind === 'targeted' || value.kind === 'explicit') ||
        !nullableString(value.sessionId) || !nullableString(value.entryId) || !nullableString(value.cwd) ||
        typeof value.model !== 'string' || !(value.ts === null || (0, helper_values_1.finite)(value.ts)) ||
        !(value.truncatedTo === undefined || (0, helper_values_1.finite)(value.truncatedTo)))
        return false;
    return value.ranges === null || value.ranges === 'all' ||
        (Array.isArray(value.ranges) && value.ranges.every(range => Array.isArray(range) && range.length === 2 && (0, helper_values_1.finite)(range[0]) && (0, helper_values_1.finite)(range[1])));
}
function decodeSkillRecords(value) {
    return Array.isArray(value) && value.every(skillActivation) ? value : null;
}
