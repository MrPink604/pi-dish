// Generated from src/core/feature-handlers.ts; edit that source and run npm run build:core.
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
exports.createFeatureHandlers = createFeatureHandlers;
const http_boundary_1 = require("./http-boundary");
const dish_store_1 = require("./dish-store");
const wire_protocol_1 = require("./wire-protocol");
const harnessSettings = __importStar(require("./harness-feature-settings"));
const stt = __importStar(require("./stt"));
const recovery_runner_1 = require("./recovery-runner");
const message_hold_1 = require("./message-hold");
const session_hibernation_1 = require("./session-hibernation");
const harnesses_1 = require("./harnesses");
const harness_feature_commands_1 = require("./harness-feature-commands");
const acp_session_1 = require("./acp-session");
const acp_transcript_1 = require("./acp-transcript");
const usage_feature_handler_1 = require("./usage-feature-handler");
const cache_lifetime_1 = require("./cache-lifetime");
const skill_feature_handlers_1 = require("./skill-feature-handlers");
const model_feature_handlers_1 = require("./model-feature-handlers");
const hostIdentity = __importStar(require("./host-identity"));
const remoteHosts = __importStar(require("./remote-hosts"));
const session_discovery_1 = require("./session-discovery");
const sessionIndex = __importStar(require("./session-index"));
const plan_limits_1 = require("./plan-limits");
const reviews_1 = require("./reviews");
function sanitizeSavedFilters(value) {
    if (!Array.isArray(value) || value.length > 50)
        return null;
    const out = [];
    const seen = new Set();
    for (const item of value) {
        const f = item && typeof item === 'object' ? item : {};
        const name = typeof f.name === 'string' ? f.name.trim() : '';
        const query = typeof f.query === 'string' ? f.query.trim() : '';
        if (!name || !query || name.length > 60 || query.length > 500 || seen.has(name))
            return null;
        seen.add(name);
        out.push({ name, query });
    }
    return out;
}
// Allowlist, never redaction: secrets cannot enter the client projection.
function settingsForClient(settings) {
    return {
        monthlyBudgetUsd: settings.monthlyBudgetUsd ?? null,
        savedFilters: sanitizeSavedFilters(settings.savedFilters) || [],
        recoveryMode: (0, recovery_runner_1.recoveryMode)(settings.recoveryMode),
        messageHoldWindowMs: (0, message_hold_1.messageHoldWindowMs)(settings),
        hibernation: (0, session_hibernation_1.hibernationMode)(settings.hibernation),
    };
}
function normalizeUsageLimit(value) {
    if (!value || typeof value !== 'object')
        return null;
    const limit = (0, wire_protocol_1.asRecord)(value);
    const amount = (0, wire_protocol_1.asRecord)(limit.amount);
    const window = (0, wire_protocol_1.asRecord)(limit.window);
    const usedFraction = Number(amount.usedFraction);
    if (typeof limit.label !== 'string' || !Number.isFinite(usedFraction))
        return null;
    const resetsAt = Number(window.resetsAt);
    const durationMs = Number(window.durationMs);
    return {
        id: typeof limit.id === 'string' ? limit.id : null,
        label: limit.label.slice(0, 120),
        windowLabel: typeof window.label === 'string' ? window.label.slice(0, 60) : null,
        resetsAt: Number.isFinite(resetsAt) ? resetsAt : null,
        ...(Number.isFinite(durationMs) ? { durationMs } : {}),
        usedFraction,
        unit: typeof amount.unit === 'string' ? amount.unit.slice(0, 30) : null,
        status: typeof limit.status === 'string' ? limit.status.slice(0, 30) : null,
    };
}
// Usage-limit reset credits ("resets available"): only unused grants, with
// the display fields — upstream ids/programs/limit maps stay off the wire.
function normalizeResetCredits(value) {
    if (!value || typeof value !== 'object')
        return null;
    const raw = (0, wire_protocol_1.asRecord)(value);
    const credits = (Array.isArray(raw.credits) ? raw.credits : []).flatMap(item => {
        const credit = (0, wire_protocol_1.asRecord)(item);
        if (credit.status !== undefined && credit.status !== 'available')
            return [];
        const expiresAt = Date.parse(String(credit.expiresAt));
        const remainingCount = Number(credit.remainingCount);
        return [{
                title: typeof credit.title === 'string' ? credit.title.slice(0, 160) : null,
                expiresAt: Number.isFinite(expiresAt) ? expiresAt : null,
                remainingCount: Number.isInteger(remainingCount) && remainingCount > 0 ? remainingCount : 1,
            }];
    });
    const availableCount = Number(raw.availableCount);
    if (!credits.length && !(availableCount > 0))
        return null;
    return { availableCount: Number.isInteger(availableCount) && availableCount >= 0 ? availableCount : null, credits };
}
const REMOTE_SLICE_TIMEOUT_MS = 5_000;
const MAX_REMOTE_SLICE_BYTES = 4 * 1024 * 1024;
function fetchRemoteHostSlice(remote) {
    return new Promise(resolve => {
        let settled = false;
        let req = null;
        const finish = (result) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            if (req) {
                try {
                    req.destroy();
                }
                catch { }
            }
            resolve(result);
        };
        const timer = setTimeout(() => finish({ slice: null, reason: 'offline' }), REMOTE_SLICE_TIMEOUT_MS);
        timer.unref?.();
        void (async () => {
            try {
                req = await remoteHosts.request(remote, {
                    method: 'GET', path: '/api/plan-limits/host-slice', headers: { accept: 'application/json' },
                });
            }
            catch {
                return finish({ slice: null, reason: 'offline' });
            }
            if (settled) {
                req.on('error', () => { });
                req.destroy();
                return;
            }
            req.on('error', () => finish({ slice: null, reason: 'offline' }));
            req.on('response', res => {
                if (res.statusCode === 404 || res.statusCode === 405 || res.statusCode === 501) {
                    res.resume();
                    return finish({ slice: null, reason: 'unsupported' });
                }
                if (res.statusCode !== 200) {
                    res.resume();
                    return finish({ slice: null, reason: 'offline' });
                }
                let body = '';
                res.setEncoding('utf8');
                res.on('data', (chunk) => {
                    body += chunk;
                    if (body.length > MAX_REMOTE_SLICE_BYTES) {
                        res.destroy();
                        finish({ slice: null, reason: 'offline' });
                    }
                });
                res.on('error', () => finish({ slice: null, reason: 'offline' }));
                res.on('end', () => {
                    try {
                        const parsed = JSON.parse(body);
                        const slice = (0, plan_limits_1.sanitizeHostPlanLimitSlice)(parsed, { hostId: remote.name, hostLabel: remote.name });
                        if (!slice)
                            return finish({ slice: null, reason: 'unsupported' });
                        finish({ slice });
                    }
                    catch {
                        finish({ slice: null, reason: 'offline' });
                    }
                });
            });
            req.end();
        })();
    });
}
function createFeatureHandlers(ports) {
    // Shared per-harness in-flight map between GET /api/usage-limits and the background poller so only one CLI runs per harness at a time.
    const usageHarnessInFlight = new Map();
    function runUsageHarness(d) {
        const existing = usageHarnessInFlight.get(d.id);
        if (existing)
            return existing;
        const run = (async () => {
            try {
                const parsed = await (0, harness_feature_commands_1.runHarnessJsonCommand)(d, d.argv.usage, { timeoutMs: 20_000, killGraceMs: 2_000 });
                if (d.id === 'agy') {
                    const reports = (0, acp_transcript_1.normalizeAgyUsageReports)(parsed, { planType: (0, acp_session_1.readAgyPlanTier)(), fetchedAt: Date.now() });
                    for (const report of reports)
                        (0, plan_limits_1.projectUsageReport)(report);
                    return { harness: d.id, label: d.label, reports };
                }
                if (parsed === null || parsed === undefined)
                    throw new TypeError(`Cannot read properties of ${parsed} (reading 'reports')`);
                const rawReports = (0, wire_protocol_1.asRecord)(parsed).reports;
                // Even redacted upstream reports can contain account IDs/emails.
                const reports = (Array.isArray(rawReports) ? rawReports : []).map(value => {
                    const report = (0, wire_protocol_1.asRecord)(value);
                    const metadata = (0, wire_protocol_1.asRecord)(report.metadata);
                    return {
                        provider: String(report.provider || 'unknown').slice(0, 60),
                        fetchedAt: Number.isFinite(Number(report.fetchedAt)) ? Number(report.fetchedAt) : null,
                        planType: typeof metadata.planType === 'string' ? metadata.planType.slice(0, 40) : null,
                        limits: (Array.isArray(report.limits) ? report.limits : []).map(normalizeUsageLimit).filter(limit => limit !== null),
                        resetCredits: normalizeResetCredits(report.resetCredits),
                    };
                }).filter(report => report.limits.length);
                for (const report of reports)
                    (0, plan_limits_1.projectUsageReport)(report);
                // Credentialed accounts omp could not fetch usage for; only the provider name reaches the wire.
                const rawWithout = (0, wire_protocol_1.asRecord)(parsed).accountsWithoutUsage;
                const accountsWithoutUsage = [...new Set((Array.isArray(rawWithout) ? rawWithout : [])
                        .map(value => (0, wire_protocol_1.asRecord)(value).provider).filter((p) => typeof p === 'string' && p !== '').map(p => p.slice(0, 60)))];
                return { harness: d.id, label: d.label, reports, ...(accountsWithoutUsage.length ? { accountsWithoutUsage } : {}) };
            }
            catch (e) {
                return { harness: d.id, label: d.label, error: (0, wire_protocol_1.asRecord)(e).message };
            }
        })().finally(() => { usageHarnessInFlight.delete(d.id); });
        usageHarnessInFlight.set(d.id, run);
        return run;
    }
    async function runUsageLimitsHarnesses(filter) {
        const harnesses = (0, harnesses_1.listHarnesses)().filter(d => d.argv.usage && (0, harness_feature_commands_1.harnessCommandAvailable)(d) && (!filter || filter(d.id)));
        return Promise.all(harnesses.map(runUsageHarness));
    }
    /** True when no awake remote is offline or lacking plan-limits support; sleeping deploy:true satellites never wake or fail this check. */
    async function awakeRemotesOnline() {
        const remotes = remoteHosts.listRemotes();
        if (!remotes.length)
            return true;
        const checks = await Promise.all(remotes.map(async (remote) => {
            if (!remoteHosts.isAwake(remote))
                return true;
            const cached = remoteHosts.reachability(remote);
            const probe = cached ?? await remoteHosts.probe(remote).catch(() => ({ reachable: false }));
            return probe.reachable && probe.descriptor?.capabilities?.planLimits === true;
        }));
        return checks.every(Boolean);
    }
    const usageLimits = async (_req, res) => {
        try {
            const [results, allOnline] = await Promise.all([
                runUsageLimitsHarnesses(),
                awakeRemotesOnline(),
            ]);
            const weeklySamples = (0, plan_limits_1.extractUsageLimitsSamples)(results, { online: allOnline });
            if (weeklySamples.length) {
                (0, plan_limits_1.recordPlanLimitSamples)(weeklySamples);
                (0, plan_limits_1.flushPlanLimits)();
            }
            res.json({ generatedAt: Date.now(), harnesses: results });
        }
        catch (e) {
            res.status(500).json({ error: (0, http_boundary_1.errorMessage)(e) });
        }
    };
    function buildLocalPlanLimitSlice(showPrivate) {
        const now = Date.now();
        const cutoff = now - plan_limits_1.SLOT_RETENTION_MS;
        const discovery = (0, session_discovery_1.discoverHarnessSessions)();
        const scan = sessionIndex.scanSessions(discovery.candidates);
        const sessions = [];
        const privateModels = new Map();
        for (const c of discovery.candidates) {
            const info = scan.infos.get(c.file);
            if (!info?.usage?.models)
                continue;
            const models = [];
            for (const bucket of Object.values(info.usage.models)) {
                const provider = (0, plan_limits_1.canonicalPlanProvider)(bucket.provider);
                if (!provider || !bucket.slots)
                    continue;
                const recent = {};
                let hasAny = false;
                for (const [slotKey, slot] of Object.entries(bucket.slots)) {
                    const ms = (0, plan_limits_1.parseUtcSlotMs)(slotKey);
                    if (!Number.isFinite(ms) || ms < cutoff)
                        continue;
                    recent[slotKey] = slot;
                    hasAny = true;
                }
                if (!hasAny)
                    continue;
                if (c.private && !showPrivate) {
                    const mKey = `${provider}/${bucket.model}`;
                    let agg = privateModels.get(mKey);
                    if (!agg) {
                        agg = { provider, model: bucket.model, slots: {} };
                        privateModels.set(mKey, agg);
                    }
                    for (const [slotKey, slot] of Object.entries(recent)) {
                        const cur = agg.slots[slotKey] ||= { cost: 0, calls: 0 };
                        cur.cost += slot.cost;
                        cur.calls += slot.calls;
                        if (slot.rolloverCost)
                            cur.rolloverCost = (cur.rolloverCost || 0) + slot.rolloverCost;
                        if (slot.rolloverCalls)
                            cur.rolloverCalls = (cur.rolloverCalls || 0) + slot.rolloverCalls;
                        if (slot.fastCost)
                            cur.fastCost = (cur.fastCost || 0) + slot.fastCost;
                        if (slot.ultrafastCost)
                            cur.ultrafastCost = (cur.ultrafastCost || 0) + slot.ultrafastCost;
                        if (slot.unpricedCalls)
                            cur.unpricedCalls = (cur.unpricedCalls || 0) + slot.unpricedCalls;
                    }
                }
                else {
                    models.push({ provider, model: bucket.model, slots: recent });
                }
            }
            if (models.length) {
                sessions.push({
                    id: c.routeId,
                    name: info.name || c.nativeSessionId,
                    harnessId: c.harnessId,
                    isBot: c.harnessId === 'bot',
                    models,
                });
            }
        }
        if (privateModels.size) {
            sessions.push({
                id: '__private__',
                name: 'Private sessions',
                harnessId: 'private',
                isBot: false,
                isPrivateAggregate: true,
                models: [...privateModels.values()],
            });
        }
        const working = ports.catalog.getActiveSessions().some(s => s.turnInProgress === true || s.compacting === true);
        return {
            hostId: hostIdentity.getHostId(),
            hostLabel: hostIdentity.getHostLabel((0, dish_store_1.readDishSettings)()),
            generatedAt: now,
            working,
            indexing: scan.indexing,
            sessions,
        };
    }
    async function collectAwakeRemoteSlices() {
        const remotes = remoteHosts.listRemotes();
        const slices = [];
        const unattributedHosts = [];
        await Promise.all(remotes.map(async (remote) => {
            // Never dial a sleeping deploy:true SSH satellite (phone/laptop) from plan-limits.
            if (!remoteHosts.isAwake(remote)) {
                unattributedHosts.push({ hostId: remote.name, label: remote.name, reason: 'sleeping' });
                return;
            }
            const result = await fetchRemoteHostSlice(remote);
            if (result.slice) {
                if (result.slice.working)
                    remoteHosts.noteRemoteWorking(remote);
                slices.push(result.slice);
            }
            else {
                unattributedHosts.push({ hostId: remote.name, label: remote.name, reason: result.reason ?? 'offline' });
            }
        }));
        unattributedHosts.sort((a, b) => a.label.localeCompare(b.label));
        // Sleeping deploy:true satellites are idle by definition and never poison calibration online-ness.
        const allOnline = !unattributedHosts.some(h => h.reason === 'offline' || h.reason === 'unsupported');
        return { slices, unattributedHosts, allOnline };
    }
    const planLimitsHostSlice = (req, res) => {
        try {
            res.json(buildLocalPlanLimitSlice(ports.privateUnlocked(req)));
        }
        catch (e) {
            res.status(500).json({ error: (0, http_boundary_1.errorMessage)(e) });
        }
    };
    const planLimits = async (req, res) => {
        try {
            const ownSlice = buildLocalPlanLimitSlice(ports.privateUnlocked(req));
            const remote = await collectAwakeRemoteSlices();
            const calibrate = (0, plan_limits_1.isPlanLimitsHub)(remoteHosts.listRemotes().length, (0, dish_store_1.readDishSettings)());
            const report = (0, plan_limits_1.computePlanLimits)({
                slices: [ownSlice, ...remote.slices],
                samples: (0, plan_limits_1.getStoredPlanLimitSamples)(),
                unattributedHosts: remote.unattributedHosts,
                calibrate,
                cacheRates: calibrate,
                persistRates: false,
                resets: (0, plan_limits_1.getPlanLimitResets)(),
            });
            res.json(report);
        }
        catch (e) {
            res.status(500).json({ error: (0, http_boundary_1.errorMessage)(e) });
        }
    };
    // Restart learning for one account group (account + provider), or one of its weekly limits, from now. The samples
    // stay on disk; only the fit ignores ticks before the marker. Only the hub learns, so only the hub resets.
    const planLimitsReset = (req, res) => {
        try {
            res.setHeader('Cache-Control', 'private, no-store');
            if (req.headers[reviews_1.REVIEW_CLIENT_HEADER] !== reviews_1.REVIEW_CLIENT_VALUE) {
                res.status(403).json({ error: 'X-Pi-Dish-Client: 1 header is required' });
                return;
            }
            if (!(0, plan_limits_1.isPlanLimitsHub)(remoteHosts.listRemotes().length, (0, dish_store_1.readDishSettings)())) {
                res.status(409).json({ error: 'this host does not learn plan-limit estimates; reset on the hub' });
                return;
            }
            const body = (0, http_boundary_1.requestBody)(req);
            const provider = (0, plan_limits_1.canonicalPlanProvider)(body.accountGroup);
            if (!provider) {
                res.status(400).json({ error: 'accountGroup must be one of anthropic, openai-codex, google-antigravity' });
                return;
            }
            const samples = (0, plan_limits_1.getStoredPlanLimitSamples)();
            const account = body.account === undefined ? plan_limits_1.DEFAULT_ACCOUNT : body.account;
            if (typeof account !== 'string' || (account !== plan_limits_1.DEFAULT_ACCOUNT && !samples.some(s => s.account === account && s.provider === provider))) {
                res.status(400).json({ error: 'unknown account for this accountGroup' });
                return;
            }
            const limitId = body.limitId == null ? null : body.limitId;
            if (limitId !== null && (typeof limitId !== 'string'
                || !samples.some(s => s.account === account && s.provider === provider && s.limitId === limitId))) {
                res.status(400).json({ error: `unknown limitId for ${provider}` });
                return;
            }
            res.json({ ok: true, reset: (0, plan_limits_1.resetPlanLimitLearning)({ account, provider, limitId }) });
        }
        catch (e) {
            res.status(500).json({ error: (0, http_boundary_1.errorMessage)(e) });
        }
    };
    const pollEnvMs = Number(process.env.PI_DISH_PLAN_LIMITS_POLL_MS);
    const pollIntervalMs = Number.isFinite(pollEnvMs) && pollEnvMs >= 1000 ? pollEnvMs : plan_limits_1.DEFAULT_POLL_INTERVAL_MS;
    const planLimitsPoller = (0, plan_limits_1.createPlanLimitsPoller)({
        intervalMs: pollIntervalMs,
        enabled: () => (0, plan_limits_1.isPlanLimitsHub)(remoteHosts.listRemotes().length, (0, dish_store_1.readDishSettings)()),
        hasLocalWorking: () => ports.catalog.getActiveSessions().some(s => s.turnInProgress === true || s.compacting === true),
        hasRemoteWorking: () => remoteHosts.hasRecentRemoteWork(pollIntervalMs + 60_000),
        collectRemoteSlices: async () => {
            const remote = await collectAwakeRemoteSlices();
            return { slices: remote.slices, allOnline: remote.allOnline };
        },
        buildLocalSlice: () => buildLocalPlanLimitSlice(false),
        pollUsageHarnesses: async (staleProviders) => {
            const filter = (harnessId) => {
                if (harnessId === 'agy')
                    return staleProviders.has('google-antigravity');
                if (harnessId === 'omp')
                    return staleProviders.has('anthropic') || staleProviders.has('openai-codex');
                return false;
            };
            const results = await runUsageLimitsHarnesses(filter);
            return (0, plan_limits_1.extractUsageLimitsSamples)(results);
        },
        log: message => console.error(`[plan-limits] ${message}`),
    });
    // Learned provider cache TTLs: this host's own probe window and fits. The
    // store is populated by the session indexer; reading it never reindexes.
    const cacheLifetimes = (_req, res) => {
        res.json({ generatedAt: Date.now(), identities: (0, cache_lifetime_1.cacheLifetimeReport)() });
    };
    const settings = (_req, res) => res.json(settingsForClient((0, dish_store_1.readDishSettings)()));
    const updateSettings = (req, res) => {
        const body = (0, http_boundary_1.requestBody)(req);
        const settings = (0, dish_store_1.readDishSettings)();
        if ('monthlyBudgetUsd' in body) {
            const value = body.monthlyBudgetUsd;
            if (value !== null && (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1_000_000))
                return res.status(400).json({ error: 'monthlyBudgetUsd must be null or a positive number at most 1000000' });
            if (value === null)
                delete settings.monthlyBudgetUsd;
            else
                settings.monthlyBudgetUsd = value;
        }
        if ('savedFilters' in body) {
            const filters = sanitizeSavedFilters(body.savedFilters);
            if (!filters)
                return res.status(400).json({ error: 'savedFilters must be up to 50 { name, query } entries with unique non-empty names (≤60 chars) and queries (≤500 chars)' });
            if (filters.length === 0)
                delete settings.savedFilters;
            else
                settings.savedFilters = filters;
        }
        if ('recoveryMode' in body) {
            if (body.recoveryMode !== 'off' && body.recoveryMode !== 'restore' && body.recoveryMode !== 'continue') {
                return res.status(400).json({ error: 'recoveryMode must be off, restore, or continue' });
            }
            settings.recoveryMode = body.recoveryMode;
        }
        if ('messageHoldWindowMs' in body) {
            const value = body.messageHoldWindowMs;
            if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > message_hold_1.MAX_MESSAGE_HOLD_WINDOW_MS) {
                return res.status(400).json({ error: 'messageHoldWindowMs must be an integer between 0 and 86400000' });
            }
            settings.messageHoldWindowMs = value;
        }
        if ('hibernation' in body) {
            if (body.hibernation !== 'pressure' && body.hibernation !== 'off') {
                return res.status(400).json({ error: 'hibernation must be pressure or off' });
            }
            settings.hibernation = body.hibernation;
        }
        try {
            (0, dish_store_1.writeDishSettings)(settings);
            res.json(settingsForClient(settings));
        }
        catch (e) {
            res.status(500).json({ error: (0, http_boundary_1.errorMessage)(e) });
        }
    };
    const transcribe = async (req, res) => {
        const config = stt.resolveSttConfig((0, dish_store_1.readDishSettings)());
        if (!config)
            return res.status(503).json({ error: 'Speech-to-text is not configured on this host' });
        // Type before body: the local raw parser claims audio/* and video/webm only.
        const contentType = req.headers['content-type'] || '';
        if (!stt.sttFilename(contentType)) {
            return res.status(415).json({ error: `unsupported audio type ${stt.baseMimeType(contentType) || 'unknown'}` });
        }
        if (!Buffer.isBuffer(req.body) || req.body.length === 0)
            return res.status(400).json({ error: 'audio body required' });
        try {
            const { text } = await stt.transcribe(config, { bytes: req.body, contentType });
            res.json({ text });
        }
        catch (e) {
            const error = e && typeof e === 'object' ? e : {};
            res.status(typeof error.status === 'number' && error.status ? error.status : 502).json({ error: error.message });
        }
    };
    return {
        usageSummary: (0, usage_feature_handler_1.createUsageSummaryHandler)(ports.privateUnlocked),
        ...(0, skill_feature_handlers_1.createSkillFeatureHandlers)(ports),
        ...(0, model_feature_handlers_1.createModelFeatureHandlers)(ports),
        usageLimits,
        planLimits,
        planLimitsHostSlice,
        planLimitsReset,
        planLimitsPoller,
        cacheLifetimes,
        settings,
        updateSettings,
        harnesses: harnessSettings.harnesses,
        harnessConfig: harnessSettings.harnessConfig,
        updateModelRoles: harnessSettings.updateModelRoles,
        harnessAgents: harnessSettings.harnessAgents,
        updateHarnessAgents: harnessSettings.updateHarnessAgents,
        listHarnessSettings: harnessSettings.listHarnessSettings,
        updateHarnessSettings: harnessSettings.updateHarnessSettings,
        transcribe,
    };
}
