// Generated from src/core/plan-limits.ts; edit that source and run npm run build:core.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MAX_SAMPLES = exports.SAMPLE_MAX_AGE_MS = exports.FRESH_SAMPLE_SKIP_MS = exports.DEFAULT_POLL_INTERVAL_MS = exports.SLOT_RETENTION_MS = exports.SLOT_MS = exports.WEEK_MS = exports.DEFAULT_ACCOUNT = void 0;
exports.planTierOf = planTierOf;
exports.planTierMultiplier = planTierMultiplier;
exports.quotaSpend = quotaSpend;
exports.isPlanLimitsHub = isPlanLimitsHub;
exports.canonicalPlanProvider = canonicalPlanProvider;
exports.isWeeklyLimit = isWeeklyLimit;
exports.modelMatchesWeeklyLimit = modelMatchesWeeklyLimit;
exports.utcSlotKey = utcSlotKey;
exports.parseUtcSlotMs = parseUtcSlotMs;
exports.sanitizeHostPlanLimitSlice = sanitizeHostPlanLimitSlice;
exports.sumSlotsInRange = sumSlotsInRange;
exports.extractRateLimitSamples = extractRateLimitSamples;
exports.extractUsageLimitsSamples = extractUsageLimitsSamples;
exports.recordPlanLimitSamples = recordPlanLimitSamples;
exports.getStoredPlanLimitSamples = getStoredPlanLimitSamples;
exports.getCachedPlanLimitRates = getCachedPlanLimitRates;
exports.getPlanLimitResets = getPlanLimitResets;
exports.planLimitResetCutoff = planLimitResetCutoff;
exports.resetPlanLimitLearning = resetPlanLimitLearning;
exports.flushPlanLimits = flushPlanLimits;
exports.resetPlanLimitsForTests = resetPlanLimitsForTests;
exports.projectUsageReport = projectUsageReport;
exports.calibrateLimit = calibrateLimit;
exports.attributeWindow = attributeWindow;
exports.computePlanLimits = computePlanLimits;
exports.estimateSessionPlanLimits = estimateSessionPlanLimits;
exports.createPlanLimitsPoller = createPlanLimitsPoller;
/**
 * Weekly (7d) subscription plan-limit calibration and attribution across Anthropic,
 * OpenAI Codex, and Google Antigravity. Learns `% / notional-$` from observed meter
 * changes and conserves `Σ attributed + other + external == usedFraction`.
 */
const fs = require("node:fs");
const path = require("node:path");
const dish_store_1 = require("./dish-store");
const helper_values_1 = require("./helper-values");
/**
 * Plan-allowance multipliers relative to Standard on the same model: Codex "Included usage" speed multipliers
 * (learn.chatgpt.com/codex/pricing#speed-multipliers, read 2026-12-11). OMP's catalog `serviceTierCost` carries the
 * same values except gpt-6.3-astra (OMP 2.5x, docs 2x). A fast turn on a model missing here has an unknown multiplier.
 */
const SPEED_MULTIPLIERS = [
    { provider: 'openai-codex', model: /^gpt-6\.3-astra\b/, fast: 2, ultrafast: null },
    { provider: 'openai-codex', model: /^gpt-6\.2-(?:astra|sol)\b/, fast: 2, ultrafast: 6 },
    { provider: 'openai-codex', model: /^gpt-6\.1-sol\b/, fast: 2.5, ultrafast: 8 },
    { provider: 'openai-codex', model: /^gpt-6\.1-terra\b/, fast: 2.5, ultrafast: null },
    { provider: 'openai-codex', model: /^gpt-6-astra\b/, fast: 2.5, ultrafast: 8 },
    { provider: 'openai-codex', model: /^gpt-6-(?:sol|luna)\b/, fast: 2.5, ultrafast: null },
];
/** OMP's served (or requested) service tier string as a plan tier; null when absent. */
function planTierOf(value) {
    if (value === 'priority')
        return 'fast';
    if (value === 'ultrafast')
        return 'ultrafast';
    return typeof value === 'string' && value ? 'normal' : null;
}
/** Allowance used per standard-rate $ at `tier`, relative to normal; null when unknown. */
function planTierMultiplier(provider, model, tier) {
    if (tier === 'normal')
        return 1;
    const canon = canonicalPlanProvider(provider);
    const id = typeof model === 'string' ? model.toLowerCase() : '';
    return SPEED_MULTIPLIERS.find(r => r.provider === canon && r.model.test(id))?.[tier] ?? null;
}
/**
 * Quota-equivalent $ for one model's slot sums: standard $ with Fast/Ultrafast turns scaled by their multiplier.
 * `known` is false when a turn had no standard price or such a turn's multiplier is missing (counted at 1x).
 */
function quotaSpend(provider, model, s) {
    const fast = s.fastCost > 0 ? planTierMultiplier(provider, model, 'fast') : 1;
    const ultra = s.ultrafastCost > 0 ? planTierMultiplier(provider, model, 'ultrafast') : 1;
    return {
        usd: s.cost + s.fastCost * ((fast ?? 1) - 1) + s.ultrafastCost * ((ultra ?? 1) - 1),
        known: fast != null && ultra != null && !(s.unpricedCalls && s.unpricedCalls > 0),
    };
}
exports.DEFAULT_ACCOUNT = 'default';
exports.WEEK_MS = 7 * 86_400_000;
exports.SLOT_MS = 15 * 60_000;
exports.SLOT_RETENTION_MS = 9 * 86_400_000;
exports.DEFAULT_POLL_INTERVAL_MS = 15 * 60_000;
exports.FRESH_SAMPLE_SKIP_MS = 14 * 60_000;
exports.SAMPLE_MAX_AGE_MS = 35 * 86_400_000;
const HALF_LIFE_MS = 14 * 86_400_000;
const MIN_INTERVALS = 5;
const MIN_DELTA_TUMBLING = 0.03;
const MIN_TOTAL_TUMBLING = 0.15;
const MIN_DELTA_SLIDING = 0.002;
const MIN_TOTAL_SLIDING = 0.02;
// Must be at least 2x the 15m poll interval (+ jitter) so consecutive polls keep an anchor.
const MAX_SLIDING_SPAN_MS = 2 * exports.DEFAULT_POLL_INTERVAL_MS + 5 * 60_000;
const RESET_SHIFT_MS = 2 * 60_000;
const RESET_CREDIT_DROP = 0.05;
const DEDUP_MS = 60_000;
exports.MAX_SAMPLES = 4000;
const MAX_ROWS = 15;
const COMPACT_DEAD_BYTES = 256 * 1024;
const FLUSH_MS = 500;
const FIVE_HOURS_MS = 5 * 3_600_000;
const FIVE_HOURS_RE = /(?:^|[:_\s-])(5h|five_hour|5\s*hours?)(?:$|[:_\s-])/i;
const NON_WEEKLY_RE = /(?:^|[:_\s-])(1d|daily|1mo|monthly)(?:$|[:_\s-])/i;
const WEEKLY_RE = /(?:^|[:_\s-])(7d|seven_day|weekly|1w|7\s*days?)(?:$|[:_\s-])/i;
/** Only the hub (a host with configured remotes, or explicitly opted in) calibrates rates. */
function isPlanLimitsHub(remoteCount, settings) {
    if (settings?.planLimitsCalibrate === true)
        return true;
    if (settings?.planLimitsCalibrate === false)
        return false;
    return remoteCount > 0;
}
function canonicalPlanProvider(value) {
    if (typeof value !== 'string')
        return null;
    const p = value.trim().toLowerCase();
    if (p === 'anthropic' || p === 'claude-code')
        return 'anthropic';
    if (p === 'openai-codex' || p === 'google-antigravity')
        return p;
    return null;
}
/** True only for weekly (7d) windows; rejects 5h, daily and monthly buckets. */
function isWeeklyLimit(limit) {
    const fields = [limit.id, limit.windowId, limit.windowLabel, limit.label].filter((v) => typeof v === 'string' && v.length > 0);
    if (fields.some(f => FIVE_HOURS_RE.test(f) || NON_WEEKLY_RE.test(f)))
        return false;
    if ((0, helper_values_1.finite)(limit.durationMs))
        return limit.durationMs >= 5 * 86_400_000 && limit.durationMs <= 10 * 86_400_000;
    return fields.some(f => WEEKLY_RE.test(f) || f.toLowerCase().startsWith('seven_day') || f.toLowerCase().includes(':7d'));
}
function modelMatchesWeeklyLimit(provider, model, limitId, siblings = []) {
    const canon = canonicalPlanProvider(provider);
    const id = limitId.toLowerCase();
    const m = typeof model === 'string' ? model.toLowerCase() : '';
    if (!canon)
        return false;
    if (canon === 'anthropic') {
        if (!id.startsWith('anthropic:'))
            return false;
        if (id === 'anthropic:7d')
            return true;
        if (!id.startsWith('anthropic:7d:'))
            return true;
        const raw = id.slice('anthropic:7d:'.length);
        const q = raw === 'oi' || raw === 'overage_included' ? 'fable' : raw;
        return q.length > 0 && m.includes(q);
    }
    if (canon === 'openai-codex') {
        if (!id.startsWith('openai-codex'))
            return false;
        if (id.includes('spark'))
            return m.includes('spark');
        return siblings.some(s => s.toLowerCase().includes('spark')) ? !m.includes('spark') : true;
    }
    if (!id.includes('gemini') && !id.startsWith('google-antigravity'))
        return false;
    if (id.includes('argon'))
        return m.includes('argon');
    return siblings.some(s => s.toLowerCase().includes('argon')) ? !m.includes('argon') : true;
}
/** UTC 15-minute slot key `YYYY-MM-DDTHH:MM` (MM in 00/15/30/45). */
function utcSlotKey(ms) {
    return new Date(Math.floor(ms / exports.SLOT_MS) * exports.SLOT_MS).toISOString().slice(0, 16);
}
function parseUtcSlotMs(key) {
    return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(key) ? Date.parse(`${key}:00.000Z`) : NaN;
}
/** Validate and sanitize an untrusted peer slice on ingress; drops malformed entries and spend older than 9 days. */
function sanitizeHostPlanLimitSlice(raw, fallback) {
    if (!(0, helper_values_1.record)(raw) || !Array.isArray(raw.sessions))
        return null;
    const now = (0, helper_values_1.finite)(fallback.now) ? fallback.now : Date.now();
    const cutoff = now - exports.SLOT_RETENTION_MS;
    const sessions = [];
    for (const rawSess of raw.sessions) {
        if (!(0, helper_values_1.record)(rawSess) || typeof rawSess.id !== 'string' || !rawSess.id || !Array.isArray(rawSess.models))
            continue;
        const models = [];
        for (const rawModel of rawSess.models) {
            if (!(0, helper_values_1.record)(rawModel))
                continue;
            const provider = canonicalPlanProvider(rawModel.provider);
            if (!provider || typeof rawModel.model !== 'string' || !(0, helper_values_1.record)(rawModel.slots))
                continue;
            const slots = {};
            let hasSlot = false;
            for (const [slotKey, rawBucket] of Object.entries(rawModel.slots)) {
                const ms = parseUtcSlotMs(slotKey);
                if (!Number.isFinite(ms) || ms < cutoff || !(0, helper_values_1.record)(rawBucket))
                    continue;
                if (!(0, helper_values_1.finite)(rawBucket.cost) || rawBucket.cost < 0 || !(0, helper_values_1.finite)(rawBucket.calls) || rawBucket.calls < 0)
                    continue;
                if (rawBucket.rolloverCost !== undefined && (!(0, helper_values_1.finite)(rawBucket.rolloverCost) || rawBucket.rolloverCost < 0))
                    continue;
                if (rawBucket.rolloverCalls !== undefined && (!(0, helper_values_1.finite)(rawBucket.rolloverCalls) || rawBucket.rolloverCalls < 0))
                    continue;
                const fastCost = (0, helper_values_1.finite)(rawBucket.fastCost) && rawBucket.fastCost > 0 ? rawBucket.fastCost : 0;
                const ultrafastCost = (0, helper_values_1.finite)(rawBucket.ultrafastCost) && rawBucket.ultrafastCost > 0 ? rawBucket.ultrafastCost : 0;
                if (fastCost + ultrafastCost > rawBucket.cost * (1 + 1e-9))
                    continue;
                const unpricedCalls = (0, helper_values_1.finite)(rawBucket.unpricedCalls) && rawBucket.unpricedCalls > 0 ? rawBucket.unpricedCalls : 0;
                slots[slotKey] = {
                    cost: rawBucket.cost,
                    calls: rawBucket.calls,
                    ...((0, helper_values_1.finite)(rawBucket.rolloverCost) && rawBucket.rolloverCost > 0 ? { rolloverCost: rawBucket.rolloverCost } : {}),
                    ...((0, helper_values_1.finite)(rawBucket.rolloverCalls) && rawBucket.rolloverCalls > 0 ? { rolloverCalls: rawBucket.rolloverCalls } : {}),
                    ...(fastCost ? { fastCost } : {}),
                    ...(ultrafastCost ? { ultrafastCost } : {}),
                    ...(unpricedCalls ? { unpricedCalls } : {}),
                };
                hasSlot = true;
            }
            if (hasSlot)
                models.push({ provider, model: rawModel.model, slots });
        }
        if (models.length) {
            sessions.push({
                id: rawSess.id,
                name: typeof rawSess.name === 'string' && rawSess.name ? rawSess.name : rawSess.id,
                harnessId: typeof rawSess.harnessId === 'string' ? rawSess.harnessId : '',
                isBot: rawSess.isBot === true,
                ...(rawSess.isPrivateAggregate === true ? { isPrivateAggregate: true } : {}),
                models,
            });
        }
    }
    return {
        hostId: typeof raw.hostId === 'string' && raw.hostId ? raw.hostId : fallback.hostId,
        hostLabel: typeof raw.hostLabel === 'string' && raw.hostLabel ? raw.hostLabel : fallback.hostLabel,
        generatedAt: (0, helper_values_1.finite)(raw.generatedAt) ? raw.generatedAt : now,
        working: raw.working === true,
        indexing: raw.indexing === true,
        sessions,
    };
}
function sumSlotsInRange(slots, fromMs, toMs) {
    let cost = 0, calls = 0, rolloverCost = 0, fastCost = 0, ultrafastCost = 0, unpricedCalls = 0;
    if (!(toMs > fromMs) || !(0, helper_values_1.record)(slots))
        return { cost, calls, rolloverCost, fastCost, ultrafastCost, unpricedCalls };
    for (const [key, b] of Object.entries(slots)) {
        if (!(0, helper_values_1.record)(b))
            continue;
        const start = parseUtcSlotMs(key);
        if (!Number.isFinite(start))
            continue;
        const overlap = Math.min(toMs, start + exports.SLOT_MS) - Math.max(fromMs, start);
        if (overlap <= 0)
            continue;
        const w = overlap / exports.SLOT_MS;
        if ((0, helper_values_1.finite)(b.cost) && b.cost > 0)
            cost += b.cost * w;
        if ((0, helper_values_1.finite)(b.calls) && b.calls > 0)
            calls += b.calls * w;
        if ((0, helper_values_1.finite)(b.rolloverCost) && b.rolloverCost > 0)
            rolloverCost += b.rolloverCost * w;
        if ((0, helper_values_1.finite)(b.fastCost) && b.fastCost > 0)
            fastCost += b.fastCost * w;
        if ((0, helper_values_1.finite)(b.ultrafastCost) && b.ultrafastCost > 0)
            ultrafastCost += b.ultrafastCost * w;
        if ((0, helper_values_1.finite)(b.unpricedCalls) && b.unpricedCalls > 0)
            unpricedCalls += b.unpricedCalls * w;
    }
    return { cost, calls, rolloverCost, fastCost, ultrafastCost, unpricedCalls };
}
function normalizeResetMs(raw) {
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? Math.round(n < 1e12 ? n * 1000 : n) : null;
}
function mapClaudeWindowKey(windowKey) {
    const k = windowKey.toLowerCase();
    if (!k.startsWith('seven_day'))
        return null;
    if (k === 'seven_day')
        return { limitId: 'anthropic:7d', label: 'Claude 7 Day' };
    const suffix = k.slice('seven_day_'.length);
    if (!suffix)
        return null;
    if (suffix === 'fable' || suffix === 'oi' || suffix === 'overage_included')
        return { limitId: 'anthropic:7d:fable', label: 'Claude 7 Day (Fable)' };
    return { limitId: `anthropic:7d:${suffix}`, label: `Claude 7 Day (${suffix[0].toUpperCase()}${suffix.slice(1)})` };
}
function samplesFromRateLimit(detail, ts) {
    const out = [];
    const windows = (0, helper_values_1.record)(detail.unifiedWindows) ? detail.unifiedWindows : null;
    if (windows) {
        for (const [key, raw] of Object.entries(windows)) {
            const mapped = mapClaudeWindowKey(key);
            if (!mapped || !(0, helper_values_1.record)(raw))
                continue;
            const u = Number(raw.utilization);
            if (Number.isFinite(u) && u >= 0 && u <= 2) {
                out.push({ t: ts, account: exports.DEFAULT_ACCOUNT, provider: 'anthropic', limitId: mapped.limitId, label: mapped.label, u, r: normalizeResetMs(raw.resetsAt ?? detail.resetsAt), src: 'diag' });
            }
        }
        return out;
    }
    const mapped = typeof detail.rateLimitType === 'string' ? mapClaudeWindowKey(detail.rateLimitType) : null;
    const u = Number(detail.utilization);
    if (mapped && Number.isFinite(u) && u >= 0 && u <= 2) {
        out.push({ t: ts, account: exports.DEFAULT_ACCOUNT, provider: 'anthropic', limitId: mapped.limitId, label: mapped.label, u, r: normalizeResetMs(detail.resetsAt), src: 'diag' });
    }
    return out;
}
/** Passively harvest weekly claude-code.rate-limit diagnostics during indexing. */
function extractRateLimitSamples(entries) {
    const out = [];
    for (const raw of entries) {
        if (!(0, helper_values_1.record)(raw))
            continue;
        const entryTs = typeof raw.timestamp === 'number' ? raw.timestamp : typeof raw.timestamp === 'string' ? Date.parse(raw.timestamp) : NaN;
        if (raw.type === 'message' && (0, helper_values_1.record)(raw.message) && raw.message.role === 'assistant') {
            for (const d of Array.isArray(raw.message.diagnostics) ? raw.message.diagnostics : []) {
                if (!(0, helper_values_1.record)(d) || d.type !== 'claude-code.rate-limit' || !(0, helper_values_1.record)(d.details))
                    continue;
                const ts = (0, helper_values_1.finite)(d.timestamp) ? d.timestamp : ((0, helper_values_1.finite)(entryTs) ? entryTs : Number(raw.message.timestamp));
                if ((0, helper_values_1.finite)(ts) && ts > 0)
                    out.push(...samplesFromRateLimit(d.details, ts));
            }
        }
        else if (raw.type === 'custom' && raw.customType === 'pi-dish-rollover-draft' && (0, helper_values_1.record)(raw.data) && (0, helper_values_1.record)(raw.data.rateLimit) && (0, helper_values_1.finite)(entryTs) && entryTs > 0) {
            out.push(...samplesFromRateLimit(raw.data.rateLimit, entryTs));
        }
    }
    return out;
}
function weeklyLimitId(provider, id) {
    return id || (provider === 'google-antigravity' ? 'gemini-weekly' : `${provider}:7d`);
}
/** Extract weekly samples from normalized `/api/usage-limits` harness results. */
function extractUsageLimitsSamples(harnesses, options = {}) {
    const now = (0, helper_values_1.finite)(options.now) ? options.now : Date.now();
    const out = [];
    for (const h of harnesses) {
        if (!(0, helper_values_1.record)(h) || !Array.isArray(h.reports))
            continue;
        for (const report of h.reports) {
            if (!(0, helper_values_1.record)(report) || !Array.isArray(report.limits))
                continue;
            const provider = canonicalPlanProvider(report.provider);
            if (!provider)
                continue;
            const fetchedAt = (0, helper_values_1.finite)(report.fetchedAt) && report.fetchedAt > 0 ? report.fetchedAt : now;
            const plan = typeof report.planType === 'string' && report.planType ? report.planType : null;
            for (const raw of report.limits) {
                if (!(0, helper_values_1.record)(raw) || !(0, helper_values_1.finite)(raw.usedFraction) || raw.usedFraction < 0 || raw.usedFraction > 2)
                    continue;
                const id = typeof raw.id === 'string' && raw.id ? raw.id : null;
                const label = typeof raw.label === 'string' && raw.label ? raw.label : (id || 'Weekly');
                const windowLabel = typeof raw.windowLabel === 'string' ? raw.windowLabel : null;
                const durationMs = (0, helper_values_1.finite)(raw.durationMs) ? raw.durationMs : null;
                if (!isWeeklyLimit({ id, label, windowLabel, durationMs }))
                    continue;
                const limitId = weeklyLimitId(provider, id);
                out.push({ t: fetchedAt, account: exports.DEFAULT_ACCOUNT, provider, limitId, label, u: raw.usedFraction, r: normalizeResetMs(raw.resetsAt), src: 'cli', ...(plan ? { plan } : {}), ...(options.online === false ? { online: false } : {}) });
            }
        }
    }
    return out;
}
const stores = new Map();
const keyOf = (s) => `${s.account}\0${s.provider}\0${s.limitId}`;
const lineBytes = (line) => Buffer.byteLength(line, 'utf8') + 1;
function parseSample(value) {
    if (!(0, helper_values_1.record)(value))
        return null;
    const provider = canonicalPlanProvider(value.provider);
    if (!provider || !(0, helper_values_1.finite)(value.t) || value.t <= 0 || !(0, helper_values_1.finite)(value.u) || value.u < 0 || value.u > 2)
        return null;
    if (typeof value.limitId !== 'string' || !value.limitId)
        return null;
    const label = typeof value.label === 'string' && value.label ? value.label : value.limitId;
    if (!isWeeklyLimit({ id: value.limitId, label }))
        return null;
    const src = value.src === 'diag' || value.src === 'cli' || value.src === 'peer' ? value.src : 'cli';
    return {
        t: Math.round(value.t), account: typeof value.account === 'string' && value.account ? value.account : exports.DEFAULT_ACCOUNT,
        provider, limitId: value.limitId, label, u: value.u, r: value.r == null ? null : normalizeResetMs(value.r), src,
        ...(typeof value.plan === 'string' && value.plan ? { plan: value.plan } : {}),
        ...(value.online === false ? { online: false } : {}),
    };
}
function isDuplicate(list, c) {
    const uKey = Math.round(c.u * 10_000);
    for (let i = list.length - 1; i >= 0; i--) {
        const p = list[i];
        if (Math.abs(p.t - c.t) <= DEDUP_MS && Math.round(p.u * 10_000) === uKey
            && (p.r === c.r || (p.r != null && c.r != null && Math.abs(p.r - c.r) <= RESET_SHIFT_MS)))
            return true;
        if (c.t - p.t > DEDUP_MS)
            break;
    }
    return false;
}
function isDuplicateStored(list, c) {
    const uKey = Math.round(c.u * 10_000);
    for (let i = list.length - 1; i >= 0; i--) {
        const p = list[i].sample;
        if (Math.abs(p.t - c.t) <= DEDUP_MS && Math.round(p.u * 10_000) === uKey
            && (p.r === c.r || (p.r != null && c.r != null && Math.abs(p.r - c.r) <= RESET_SHIFT_MS)))
            return true;
        if (c.t - p.t > DEDUP_MS)
            break;
    }
    return false;
}
function getStore(now = Date.now()) {
    const dir = (0, dish_store_1.dishDir)();
    let st = stores.get(dir);
    if (st)
        return st;
    st = {
        file: path.join(dir, 'plan-limits.ndjson'), ratesFile: path.join(dir, 'plan-limits-rates.json'),
        resetsFile: path.join(dir, 'plan-limits-resets.json'),
        samples: new Map(), rates: null, resets: [], buffer: [], flushTimer: null, deadBytes: 0, liveBytes: 0,
    };
    let dropped = false;
    let loadedFile = false;
    try {
        const content = fs.readFileSync(st.file, 'utf8');
        loadedFile = true;
        const cutoff = now - exports.SAMPLE_MAX_AGE_MS;
        for (const line of content.split('\n')) {
            if (!line)
                continue;
            const bytes = lineBytes(line);
            let sample = null;
            try {
                sample = parseSample(JSON.parse(line));
            }
            catch { }
            if (!sample || sample.t < cutoff) {
                st.deadBytes += bytes;
                dropped = true;
                continue;
            }
            const k = keyOf(sample);
            const list = st.samples.get(k) || (st.samples.set(k, []), st.samples.get(k));
            list.push({ sample, bytes });
        }
        for (const [k, list] of st.samples) {
            list.sort((a, b) => a.sample.t - b.sample.t);
            const deduped = [];
            for (const item of list) {
                if (isDuplicateStored(deduped, item.sample)) {
                    st.deadBytes += item.bytes;
                    dropped = true;
                    continue;
                }
                deduped.push(item);
            }
            if (deduped.length > exports.MAX_SAMPLES) {
                const evicted = deduped.splice(0, deduped.length - exports.MAX_SAMPLES);
                for (const item of evicted)
                    st.deadBytes += item.bytes;
                dropped = true;
            }
            if (!deduped.length) {
                st.samples.delete(k);
                continue;
            }
            st.samples.set(k, deduped);
            for (const item of deduped)
                st.liveBytes += item.bytes;
        }
    }
    catch { }
    if (loadedFile && dropped)
        compactStore(st, now);
    try {
        const raw = JSON.parse(fs.readFileSync(st.ratesFile, 'utf8'));
        if (Array.isArray(raw)) {
            st.rates = raw.filter((v) => (0, helper_values_1.record)(v) && canonicalPlanProvider(v.provider) !== null && typeof v.limitId === 'string' && typeof v.calibrated === 'boolean');
        }
    }
    catch { }
    try {
        const raw = JSON.parse(fs.readFileSync(st.resetsFile, 'utf8'));
        for (const v of (0, helper_values_1.record)(raw) && Array.isArray(raw.resets) ? raw.resets : []) {
            const provider = (0, helper_values_1.record)(v) ? canonicalPlanProvider(v.provider) : null;
            if (!(0, helper_values_1.record)(v) || !provider || typeof v.account !== 'string' || !v.account || !(0, helper_values_1.finite)(v.at) || v.at < now - exports.SAMPLE_MAX_AGE_MS)
                continue;
            if (v.limitId !== null && (typeof v.limitId !== 'string' || !v.limitId))
                continue;
            st.resets.push({ account: v.account, provider, limitId: v.limitId, at: v.at });
        }
    }
    catch { }
    stores.set(dir, st);
    return st;
}
function flushStore(st) {
    if (st.flushTimer) {
        clearTimeout(st.flushTimer);
        st.flushTimer = null;
    }
    if (!st.buffer.length)
        return;
    const chunk = st.buffer.join('\n') + '\n';
    st.buffer = [];
    try {
        fs.mkdirSync(path.dirname(st.file), { recursive: true });
        fs.appendFileSync(st.file, chunk, { mode: 0o600 });
    }
    catch { }
}
function compactStore(st, now) {
    flushStore(st);
    const cutoff = now - exports.SAMPLE_MAX_AGE_MS;
    const lines = [];
    let live = 0;
    for (const [k, list] of st.samples) {
        const kept = list.filter(item => item.sample.t >= cutoff).slice(-exports.MAX_SAMPLES);
        if (!kept.length) {
            st.samples.delete(k);
            continue;
        }
        const rewritten = [];
        for (const item of kept) {
            const line = JSON.stringify(item.sample);
            const bytes = lineBytes(line);
            lines.push(line);
            rewritten.push({ sample: item.sample, bytes });
            live += bytes;
        }
        st.samples.set(k, rewritten);
    }
    try {
        (0, dish_store_1.replaceFile)(st.file, lines.length ? lines.join('\n') + '\n' : '', 0o600);
        st.liveBytes = live;
        st.deadBytes = 0;
    }
    catch { }
}
function recordPlanLimitSamples(samples, now = Date.now()) {
    if (!samples.length)
        return 0;
    const st = getStore(now);
    const cutoff = now - exports.SAMPLE_MAX_AGE_MS;
    let added = 0;
    for (const raw of samples) {
        const s = parseSample(raw);
        if (!s || s.t < cutoff)
            continue;
        const k = keyOf(s);
        const list = st.samples.get(k) || (st.samples.set(k, []), st.samples.get(k));
        let expired = 0;
        while (expired < list.length && list[expired].sample.t < cutoff)
            expired++;
        if (expired > 0) {
            for (const item of list.splice(0, expired)) {
                st.deadBytes += item.bytes;
                st.liveBytes = Math.max(0, st.liveBytes - item.bytes);
            }
        }
        if (isDuplicateStored(list, s))
            continue;
        const line = JSON.stringify(s);
        const bytes = lineBytes(line);
        list.push({ sample: s, bytes });
        if (list.length > 1 && list[list.length - 2].sample.t > s.t)
            list.sort((a, b) => a.sample.t - b.sample.t);
        st.buffer.push(line);
        st.liveBytes += bytes;
        if (list.length > exports.MAX_SAMPLES) {
            for (const item of list.splice(0, list.length - exports.MAX_SAMPLES)) {
                st.deadBytes += item.bytes;
                st.liveBytes = Math.max(0, st.liveBytes - item.bytes);
            }
        }
        added++;
    }
    if (added && !st.flushTimer) {
        st.flushTimer = setTimeout(() => flushStore(st), FLUSH_MS);
        st.flushTimer.unref?.();
    }
    if (st.deadBytes > COMPACT_DEAD_BYTES && st.deadBytes > st.liveBytes)
        compactStore(st, now);
    return added;
}
function getStoredPlanLimitSamples(now = Date.now()) {
    const cutoff = now - exports.SAMPLE_MAX_AGE_MS;
    return [...getStore(now).samples.values()].flatMap(list => list.filter(item => item.sample.t >= cutoff).map(item => item.sample));
}
function getCachedPlanLimitRates() { return getStore().rates ?? []; }
function getPlanLimitResets() { return [...getStore().resets]; }
/**
 * The time before which meter ticks are ignored for this limit (0 when never reset). A marker older than the sample
 * horizon hides nothing still stored, so it no longer applies.
 */
function planLimitResetCutoff(resets, key, now = Date.now()) {
    let at = 0;
    for (const r of resets) {
        if (r.at >= now - exports.SAMPLE_MAX_AGE_MS && r.account === key.account && r.provider === key.provider
            && (r.limitId === null || r.limitId === key.limitId))
            at = Math.max(at, r.at);
    }
    return at;
}
/**
 * Restart learning for one account group (or one of its limits) from `now`. Samples stay on disk; the fit ignores
 * ticks before the marker. Throws when the marker cannot be persisted, so a caller never reports a reset that a
 * restart would forget.
 */
function resetPlanLimitLearning(scope, now = Date.now()) {
    const st = getStore(now);
    const reset = { ...scope, at: now };
    // A group reset supersedes its limits' markers; markers older than the sample horizon no longer hide anything.
    const kept = st.resets.filter(r => r.at >= now - exports.SAMPLE_MAX_AGE_MS
        && !(r.account === scope.account && r.provider === scope.provider && (scope.limitId === null || r.limitId === scope.limitId)));
    const next = [...kept, reset];
    fs.mkdirSync(path.dirname(st.resetsFile), { recursive: true });
    (0, dish_store_1.replaceFileDurably)(st.resetsFile, JSON.stringify({ version: 1, resets: next }) + '\n');
    st.resets = next;
    if (st.rates) {
        st.rates = st.rates.map(r => r.account === scope.account && r.provider === scope.provider && (scope.limitId === null || r.limitId === scope.limitId)
            ? { ...r, fractionPerUsd: null, usdPerPercent: null, intervals: 0, totalDelta: 0, calibrated: false }
            : r);
        try {
            (0, dish_store_1.replaceFile)(st.ratesFile, JSON.stringify(st.rates) + '\n', 0o600);
        }
        catch { }
    }
    return reset;
}
function flushPlanLimits() { for (const st of stores.values())
    flushStore(st); }
function resetPlanLimitsForTests() { for (const st of stores.values())
    flushStore(st); stores.clear(); }
function weightedPercentile(points, p) {
    if (!points.length)
        return null;
    const sorted = [...points].sort((a, b) => a.value - b.value);
    const total = sorted.reduce((s, item) => s + item.weight, 0);
    if (!(total > 0))
        return null;
    let acc = 0;
    for (const item of sorted) {
        acc += item.weight;
        if (acc >= total * p)
            return item.value;
    }
    return sorted[sorted.length - 1].value;
}
function isNewEpoch(prev, next, sliding) {
    // Sliding windows (Antigravity) decay continuously and shift resetsAt; never reset calibration epochs on r.
    if (sliding)
        return false;
    return (prev.r != null && next.r != null && next.r - prev.r > RESET_SHIFT_MS)
        || (prev.r != null && next.t > prev.r + 60_000)
        || next.u < prev.u - RESET_CREDIT_DROP;
}
// A meter delta already includes speed tiers and external clients. Use the oldest
// observation in this epoch, not the most recent (often rounded flat) poll.
function estimateDepletion(latest, now, duration, history, sliding) {
    const { r: reset, u: used, t } = latest;
    if (reset == null || reset <= now || t > now || !(used > 0 && used < 1))
        return;
    const start = (sliding ? t : reset) - duration;
    if (t < start)
        return;
    let anchor;
    let canUseWindowStart = !sliding;
    if (history)
        for (let i = history.length - 1; i >= 0; i--) {
            const entry = history[i];
            const sample = 'sample' in entry ? entry.sample : entry;
            if (sample.t >= t)
                continue;
            if (sample.t < start)
                break;
            if (isNewEpoch(sample, anchor ?? latest, sliding)
                || (sample.plan && latest.plan && sample.plan !== latest.plan)
                || (!sliding && sample.r != null && Math.abs(sample.r - reset) > RESET_SHIFT_MS)) {
                // A credit or plan change invalidates the nominal window's zero baseline.
                canUseWindowStart = false;
                break;
            }
            anchor = sample;
        }
    // A single reading can still anchor a fixed window at zero. A sliding
    // window's reset moves with usage, so it needs an observed net increase.
    if (anchor && t - anchor.t < DEDUP_MS)
        anchor = undefined;
    if (!anchor && !canUseWindowStart)
        return;
    // Include idle time since the last meter tick in this window's average.
    const elapsed = now - (anchor?.t ?? start);
    const delta = used - (anchor?.u ?? 0);
    if (elapsed < DEDUP_MS || delta < 0.0001)
        return;
    return Math.min(reset, now + Math.round((1 - used) * elapsed / delta));
}
// Project each CLI row on its owning host, before fleet deduplication. A
// different account on the hub may have the same provider and limit id.
function projectUsageReport(report, now = Date.now()) {
    const provider = canonicalPlanProvider(report.provider);
    const t = report.fetchedAt || now;
    for (const limit of report.limits) {
        const weekly = isWeeklyLimit(limit);
        if (!weekly && !(limit.durationMs != null ? limit.durationMs === FIVE_HOURS_MS
            : FIVE_HOURS_RE.test(`${limit.id} ${limit.windowLabel} ${limit.label}`)))
            continue;
        const history = weekly && provider ? getStore(now).samples.get(keyOf({
            account: exports.DEFAULT_ACCOUNT, provider, limitId: weeklyLimitId(provider, limit.id),
        })) : undefined;
        limit.resetsAt = normalizeResetMs(limit.resetsAt);
        const eta = estimateDepletion({ t, u: limit.usedFraction, r: limit.resetsAt, plan: report.planType }, now, limit.durationMs ?? (weekly ? exports.WEEK_MS : FIVE_HOURS_MS), history, provider === 'google-antigravity');
        if (eta != null)
            limit.depletesAt = eta;
    }
}
/**
 * `spendInRange` returns quota-equivalent $ (`quotaSpend`), or null for an interval holding unpriced turns or
 * Fast/Ultrafast spend whose multiplier is unknown; such intervals are left out so they cannot shift the normal-mode $/%.
 */
function calibrateLimit(rawSamples, spendInRange, { sliding, now, since = 0 }) {
    const samples = [...rawSamples].sort((a, b) => a.t - b.t);
    const needDelta = sliding ? MIN_TOTAL_SLIDING : MIN_TOTAL_TUMBLING;
    const minStep = sliding ? MIN_DELTA_SLIDING : MIN_DELTA_TUMBLING;
    const latest = samples[samples.length - 1];
    let currentEpochStart = sliding ? now - exports.WEEK_MS : (latest?.r != null ? latest.r - exports.WEEK_MS : now - exports.WEEK_MS);
    const points = [];
    if (samples.length >= 2) {
        let anchor = samples[0];
        for (let i = 1; i < samples.length; i++) {
            const cur = samples[i];
            if (isNewEpoch(anchor, cur, sliding)) {
                const creditDrop = !sliding && cur.u < anchor.u - RESET_CREDIT_DROP
                    && (anchor.r == null || cur.r == null || Math.abs(cur.r - anchor.r) <= RESET_SHIFT_MS);
                currentEpochStart = sliding ? now - exports.WEEK_MS : (creditDrop ? cur.t : (cur.r != null ? cur.r - exports.WEEK_MS : cur.t));
                anchor = cur;
                continue;
            }
            if (cur.t <= anchor.t)
                continue;
            // A learning reset: epochs still track the meter, but no interval starting before the reset is fitted.
            if (anchor.t < since) {
                anchor = cur;
                continue;
            }
            if (sliding && cur.t - anchor.t > MAX_SLIDING_SPAN_MS && anchor.u > 0.001) {
                anchor = cur;
                continue;
            }
            const du = cur.u - anchor.u;
            if (sliding && du < 0) {
                anchor = cur;
                continue;
            }
            if (!sliding && du < -0.015) {
                anchor = cur;
                continue;
            }
            if (du < minStep)
                continue;
            if (cur.online !== false && anchor.online !== false) {
                const spend = spendInRange(anchor.t, cur.t);
                const budget = spend != null && spend > 0.001 ? spend / du : 0;
                if (budget >= 1 && budget <= 1_000_000) {
                    points.push({ value: budget, weight: du * Math.pow(2, -Math.max(0, now - cur.t) / HALF_LIFE_MS), du });
                }
            }
            anchor = cur;
        }
    }
    const intervals = points.length;
    const totalDelta = points.reduce((s, pt) => s + pt.du, 0);
    const bHat = intervals >= MIN_INTERVALS && totalDelta >= needDelta ? weightedPercentile(points, 0.75) : null;
    const fractionPerUsd = bHat && bHat > 0 ? 1 / bHat : null;
    return {
        calibration: {
            status: fractionPerUsd != null ? 'calibrated' : 'learning', fractionPerUsd,
            usdPerPercent: bHat != null ? bHat / 100 : null, intervals, needIntervals: MIN_INTERVALS,
            totalDelta, needDelta, scaled: false, scale: 1, ...(since > 0 ? { resetAt: since } : {}),
        },
        currentEpochStart,
    };
}
function attributeWindow(input) {
    const { slices, provider, limitId, siblingLimitIds, windowStart, now, usedFraction } = input;
    const rawRows = [];
    // Known-multiplier Fast/Ultrafast spend, at standard rate and quota-equivalent, for the window's fast $/%.
    let fastStdUsd = 0, fastQuotaUsd = 0;
    for (const slice of slices) {
        if (!(0, helper_values_1.record)(slice))
            continue;
        for (const sess of Array.isArray(slice.sessions) ? slice.sessions : []) {
            if (!(0, helper_values_1.record)(sess) || typeof sess.id !== 'string' || !sess.id)
                continue;
            let spendUsd = 0, handoverSpendUsd = 0, calls = 0, fastSpendUsd = 0, quotaUsd = 0;
            for (const m of Array.isArray(sess.models) ? sess.models : []) {
                if (!(0, helper_values_1.record)(m) || !(0, helper_values_1.record)(m.slots) || !modelMatchesWeeklyLimit(m.provider, m.model, limitId, siblingLimitIds))
                    continue;
                const s = sumSlotsInRange(m.slots, windowStart, now);
                const q = quotaSpend(m.provider, m.model, s);
                const fast = s.fastCost + s.ultrafastCost;
                spendUsd += s.cost;
                handoverSpendUsd += s.rolloverCost;
                calls += s.calls;
                fastSpendUsd += fast;
                quotaUsd += q.usd;
                if (q.known && fast > 0) {
                    fastStdUsd += fast;
                    fastQuotaUsd += q.usd - (s.cost - fast);
                }
            }
            if (spendUsd > 0 || calls > 0) {
                rawRows.push({
                    id: sess.id, name: typeof sess.name === 'string' && sess.name ? sess.name : sess.id,
                    hostId: typeof slice.hostId === 'string' ? slice.hostId : '',
                    hostLabel: typeof slice.hostLabel === 'string' ? slice.hostLabel : '',
                    harnessId: typeof sess.harnessId === 'string' ? sess.harnessId : '', isBot: sess.isBot === true,
                    ...(sess.isPrivateAggregate === true ? { isPrivateAggregate: true } : {}),
                    spendUsd, handoverSpendUsd, calls: Math.round(calls), fastSpendUsd, quotaUsd,
                });
            }
        }
    }
    rawRows.sort((a, b) => b.quotaUsd - a.quotaUsd || b.calls - a.calls);
    const observedSpendUsd = rawRows.reduce((s, r) => s + r.spendUsd, 0);
    const observedQuotaUsd = rawRows.reduce((s, r) => s + r.quotaUsd, 0);
    const windowFastUsd = rawRows.reduce((s, r) => s + r.fastSpendUsd, 0);
    const k = input.calibration.fractionPerUsd;
    let scale = 1, scaled = false, attributedFraction = null, externalFraction = null;
    if (k != null) {
        const rawTotal = observedQuotaUsd * k;
        if (rawTotal > usedFraction && rawTotal > 0) {
            scale = usedFraction / rawTotal;
            scaled = true;
        }
        attributedFraction = Math.min(usedFraction, rawTotal * scale);
        externalFraction = Math.max(0, usedFraction - attributedFraction);
    }
    const toRow = ({ quotaUsd, fastSpendUsd, ...r }) => ({
        ...r, shareOfObserved: observedQuotaUsd > 0 ? quotaUsd / observedQuotaUsd : 0,
        estFraction: k != null ? quotaUsd * k * scale : null,
        handoverFraction: k != null && r.handoverSpendUsd > 0 ? r.handoverSpendUsd * k * scale : null,
        ...(fastSpendUsd > 0 ? { fastSpendUsd } : {}),
    });
    const rest = rawRows.slice(MAX_ROWS);
    const restSpend = rest.reduce((s, r) => s + r.spendUsd, 0);
    const restQuota = rest.reduce((s, r) => s + r.quotaUsd, 0);
    const restFast = rest.reduce((s, r) => s + r.fastSpendUsd, 0);
    const usdPerPercent = input.calibration.usdPerPercent;
    return {
        account: input.account, provider, limitId, label: input.label, planType: input.planType,
        sliding: input.sliding, usedFraction, resetsAt: input.resetsAt, sampledAt: input.sampledAt, windowStart,
        calibration: { ...input.calibration, scaled, scale }, observedSpendUsd, attributedFraction, externalFraction,
        rows: rawRows.slice(0, MAX_ROWS).map(toRow),
        otherRow: rest.length ? {
            count: rest.length, spendUsd: restSpend, shareOfObserved: observedQuotaUsd > 0 ? restQuota / observedQuotaUsd : 0,
            estFraction: k != null ? restQuota * k * scale : null, ...(restFast > 0 ? { fastSpendUsd: restFast } : {}),
        } : null,
        fastSpendUsd: windowFastUsd,
        fastUsdPerPercent: usdPerPercent != null && fastQuotaUsd > 0 ? usdPerPercent * fastStdUsd / fastQuotaUsd : null,
    };
}
function computePlanLimits(input) {
    const now = (0, helper_values_1.finite)(input.now) ? input.now : Date.now();
    const allowCalibrate = input.calibrate !== false;
    const byKey = new Map();
    for (const raw of input.samples) {
        const s = parseSample(raw);
        if (!s || now - s.t > exports.SAMPLE_MAX_AGE_MS)
            continue;
        const k = keyOf(s);
        (byKey.get(k) || (byKey.set(k, []), byKey.get(k))).push(s);
    }
    const limitIdsByProvider = new Map();
    for (const list of byKey.values()) {
        list.sort((a, b) => a.t - b.t);
        const deduped = [];
        for (const s of list)
            if (!isDuplicate(deduped, s))
                deduped.push(s);
        list.splice(0, list.length, ...deduped);
        if (list.length) {
            const ids = limitIdsByProvider.get(list[0].provider) || (limitIdsByProvider.set(list[0].provider, []), limitIdsByProvider.get(list[0].provider));
            if (!ids.includes(list[0].limitId))
                ids.push(list[0].limitId);
        }
    }
    const windows = [];
    const rates = [];
    for (const list of byKey.values()) {
        if (!list.length)
            continue;
        const latest = list[list.length - 1];
        // Drop windows whose last sample is more than a week old (stale bar).
        if (now - latest.t > exports.WEEK_MS)
            continue;
        const sliding = latest.provider === 'google-antigravity';
        const siblingLimitIds = limitIdsByProvider.get(latest.provider) ?? [];
        const spendInRange = (fromMs, toMs) => {
            let sum = 0;
            for (const slice of input.slices) {
                if (!(0, helper_values_1.record)(slice))
                    continue;
                for (const sess of Array.isArray(slice.sessions) ? slice.sessions : []) {
                    if (!(0, helper_values_1.record)(sess))
                        continue;
                    for (const m of Array.isArray(sess.models) ? sess.models : []) {
                        if ((0, helper_values_1.record)(m) && (0, helper_values_1.record)(m.slots) && modelMatchesWeeklyLimit(m.provider, m.model, latest.limitId, siblingLimitIds)) {
                            const q = quotaSpend(m.provider, m.model, sumSlotsInRange(m.slots, fromMs, toMs));
                            if (!q.known)
                                return null;
                            sum += q.usd;
                        }
                    }
                }
            }
            return sum;
        };
        const needDelta = sliding ? MIN_TOTAL_SLIDING : MIN_TOTAL_TUMBLING;
        const { calibration, currentEpochStart } = allowCalibrate
            ? calibrateLimit(list, spendInRange, { sliding, now, since: planLimitResetCutoff(input.resets ?? [], latest, now) })
            : {
                calibration: {
                    status: 'learning', fractionPerUsd: null, usdPerPercent: null,
                    intervals: 0, needIntervals: MIN_INTERVALS, totalDelta: 0, needDelta, scaled: false, scale: 1,
                },
                currentEpochStart: sliding ? now - exports.WEEK_MS : (latest.r != null ? latest.r - exports.WEEK_MS : now - exports.WEEK_MS),
            };
        // If the stored reset time has already passed, treat the window as reset.
        const pastReset = latest.r != null && latest.r <= now;
        const usedFraction = pastReset ? 0 : latest.u;
        const windowStart = pastReset ? latest.r : currentEpochStart;
        const resetsAt = pastReset ? null : latest.r;
        const planType = [...list].reverse().find(s => s.plan)?.plan ?? null;
        const window = attributeWindow({
            account: latest.account, provider: latest.provider, limitId: latest.limitId, label: latest.label, planType,
            sliding, usedFraction, resetsAt, sampledAt: latest.t, windowStart,
            now, calibration, slices: input.slices, siblingLimitIds,
        });
        const eta = estimateDepletion(latest, now, exports.WEEK_MS, list, sliding);
        if (eta != null)
            window.depletesAt = eta;
        windows.push(window);
        rates.push({
            account: latest.account, provider: latest.provider, limitId: latest.limitId, label: latest.label,
            fractionPerUsd: calibration.fractionPerUsd, usdPerPercent: calibration.usdPerPercent,
            intervals: calibration.intervals, totalDelta: calibration.totalDelta,
            resetsAt, usedFraction, windowStart, calibrated: calibration.status === 'calibrated',
        });
    }
    windows.sort((a, b) => a.provider.localeCompare(b.provider) || a.limitId.localeCompare(b.limitId));
    rates.sort((a, b) => a.provider.localeCompare(b.provider) || a.limitId.localeCompare(b.limitId));
    if (allowCalibrate && (input.persistRates || input.cacheRates)) {
        const st = getStore(now);
        st.rates = rates;
        if (input.persistRates) {
            try {
                (0, dish_store_1.replaceFile)(st.ratesFile, JSON.stringify(rates) + '\n', 0o600);
            }
            catch { }
        }
    }
    return { generatedAt: now, indexing: input.slices.some(s => (0, helper_values_1.record)(s) && s.indexing === true), windows, rates, unattributedHosts: [...(input.unattributedHosts ?? [])] };
}
function estimateSessionPlanLimits(models, turns, rates = getCachedPlanLimitRates(), now = Date.now()) {
    if (!rates.length || !models.length)
        return null;
    const byProvider = new Map();
    for (const r of rates)
        (byProvider.get(r.provider) || (byProvider.set(r.provider, []), byProvider.get(r.provider))).push(r.limitId);
    const out = [];
    for (const rate of rates) {
        const siblings = byProvider.get(rate.provider) ?? [];
        const weekStart = (0, helper_values_1.finite)(rate.windowStart) ? rate.windowStart : (now - exports.WEEK_MS);
        let totalCost = 0, weekCost = 0, weekHandoverCost = 0, matched = false;
        for (const m of models) {
            if (!modelMatchesWeeklyLimit(m.provider, m.model, rate.limitId, siblings))
                continue;
            matched = true;
            totalCost += m.totalCostUsd;
            if (m.slots) {
                const range = sumSlotsInRange(m.slots, weekStart, now);
                weekCost += quotaSpend(m.provider, m.model, range).usd;
                weekHandoverCost += range.rolloverCost;
            }
            else {
                weekCost += m.currentWeekCostUsd;
                weekHandoverCost += (0, helper_values_1.finite)(m.currentWeekHandoverCostUsd) ? m.currentWeekHandoverCostUsd : Math.min(m.handoverCostUsd, m.currentWeekCostUsd);
            }
        }
        if (!matched)
            continue;
        const k = rate.fractionPerUsd;
        const rawWeek = k != null ? weekCost * k : null;
        const currentWeekFraction = rawWeek != null
            ? ((0, helper_values_1.finite)(rate.usedFraction) ? Math.min(rate.usedFraction, rawWeek) : rawWeek)
            : null;
        const rawHandover = k != null && weekHandoverCost > 0 ? weekHandoverCost * k : null;
        const handoverFraction = rawHandover != null
            ? (currentWeekFraction != null ? Math.min(currentWeekFraction, rawHandover) : rawHandover)
            : null;
        out.push({
            provider: rate.provider, limitId: rate.limitId, label: rate.label, calibrated: rate.calibrated && k != null,
            estimatedFraction: k != null ? totalCost * k : null, currentWeekFraction, handoverFraction,
            avgTurnFraction: k != null && turns > 0 ? (totalCost * k) / turns : null, usdPerPercent: rate.usdPerPercent,
        });
    }
    return out.length ? out : null;
}
/** 15-min background usage poller: runs ONLY while a session is working, with no overlap. */
function createPlanLimitsPoller(ports) {
    const intervalMs = ports.intervalMs ?? exports.DEFAULT_POLL_INTERVAL_MS;
    const now = ports.now ?? (() => Date.now());
    let timer = null;
    let inFlight = null;
    let stopped = false;
    function tick() {
        if (stopped || inFlight)
            return Promise.resolve(false);
        // Assign inFlight before any port runs so a synchronous throw inside a port cannot wedge the poller.
        const run = Promise.resolve().then(async () => {
            try {
                if (ports.enabled && !ports.enabled())
                    return false;
                // Check local working first, then hub-held remote work state; never pull peer slices when idle.
                if (!ports.hasLocalWorking() && !ports.hasRemoteWorking?.())
                    return false;
                const ts = now();
                const existing = getStoredPlanLimitSamples(ts);
                const stale = new Set();
                for (const p of ['anthropic', 'openai-codex', 'google-antigravity']) {
                    const newest = existing.filter(s => s.provider === p).reduce((m, s) => Math.max(m, s.t), 0);
                    if (ts - newest >= exports.FRESH_SAMPLE_SKIP_MS)
                        stale.add(p);
                }
                const remote = await ports.collectRemoteSlices();
                ports.onRemoteSlices?.(remote.slices);
                if (stale.size) {
                    const fresh = await ports.pollUsageHarnesses(stale);
                    recordPlanLimitSamples(remote.allOnline ? fresh : fresh.map(s => ({ ...s, online: false })), now());
                }
                computePlanLimits({
                    slices: [ports.buildLocalSlice(), ...remote.slices],
                    samples: getStoredPlanLimitSamples(now()),
                    now: now(),
                    calibrate: true,
                    persistRates: true,
                    resets: getPlanLimitResets(),
                });
                return true;
            }
            catch (error) {
                ports.log?.(`plan-limits poll failed: ${error instanceof Error ? error.message : String(error)}`);
                return false;
            }
            finally {
                inFlight = null;
            }
        });
        inFlight = run;
        return run;
    }
    return {
        start() { if (!stopped && !timer) {
            timer = setInterval(() => { void tick(); }, intervalMs);
            timer.unref?.();
        } },
        stop() { stopped = true; if (timer) {
            clearTimeout(timer);
            timer = null;
        } flushPlanLimits(); },
        tick,
        isRunning: () => inFlight !== null,
    };
}
