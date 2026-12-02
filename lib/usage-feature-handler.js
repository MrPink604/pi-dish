// Generated from src/core/usage-feature-handler.ts; edit that source and run npm run build:core.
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
exports.createUsageSummaryHandler = createUsageSummaryHandler;
const dish_store_1 = require("./dish-store");
const session_discovery_1 = require("./session-discovery");
const harness_pricing_1 = require("./harness-pricing");
const sessionIndex = __importStar(require("./session-index"));
const helper_usage_math_1 = require("./helper-usage-math");
const MAX_BOT_ROWS = 50;
const emptyUsage = () => ({
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
    costs: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    costUnavailable: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    calls: 0, measured: 0, durationMs: 0, slowestMs: 0,
});
function localDay(offset = 0) {
    const d = new Date();
    d.setHours(12, 0, 0, 0);
    d.setDate(d.getDate() - offset);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
/** Private sessions count toward totals; their rows stay hidden unless the request is unlocked. */
function createUsageSummaryHandler(privateUnlocked) {
    return async (req, res) => {
        const showPrivate = privateUnlocked(req);
        const range = String(req.query.days || '30');
        if (!['1', '7', '30', 'all'].includes(range))
            return res.status(400).json({ error: 'days must be 1, 7, 30, or all' });
        const sort = String(req.query.sort || 'cost');
        if (!['cost', 'tokens'].includes(sort))
            return res.status(400).json({ error: 'sort must be cost or tokens' });
        // Model filter must apply server-side: groups are truncated to the top 20
        // and only per-session usage.models buckets can rebuild subset totals.
        // groups.models stays unfiltered (facet list); headline KPIs stay global.
        const modelsRaw = req.query.models == null ? '' : String(req.query.models);
        if (modelsRaw.length > 4000)
            return res.status(400).json({ error: 'models filter too long' });
        const modelRefs = modelsRaw.split(',').map(s => s.trim()).filter(Boolean);
        if (modelRefs.length > 100)
            return res.status(400).json({ error: 'models filter lists too many models' });
        const modelFilter = modelRefs.length ? new Set(modelRefs) : null;
        await Promise.all(['pi', 'omp'].map(harnessId => (0, harness_pricing_1.refreshHarnessPricing)(harnessId)));
        const discovery = (0, session_discovery_1.discoverHarnessSessions)();
        const candidates = discovery.candidates;
        const scan = sessionIndex.scanSessions(candidates);
        const cutoff = range === 'all' ? null : localDay(Number(range) - 1);
        const totals = emptyUsage(), byProvider = new Map(), byModel = new Map(), byWorkspace = new Map(), bySession = new Map();
        const bots = [];
        const botTotals = emptyUsage(), botModelTotals = new Map();
        const dailyMap = new Map(), dailyModels = new Map();
        const headlineUsage = { today: emptyUsage(), days7: emptyUsage(), days30: emptyUsage(), all: emptyUsage(), month: emptyUsage() };
        const now = new Date(), monthPrefix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-`;
        for (const c of candidates) {
            const info = scan.infos.get(c.file);
            if (!info?.usage)
                continue;
            const usage = info.usage;
            const selected = emptyUsage();
            // Bots are listed apart from interactive sessions: by bot, then by model.
            const botModels = c.harnessId === 'bot' ? [] : null;
            for (const [day, bucket] of Object.entries(usage.days || {})) {
                const dated = day !== 'unknown';
                (0, helper_usage_math_1.addUsage)(headlineUsage.all, bucket);
                if (dated && day === localDay())
                    (0, helper_usage_math_1.addUsage)(headlineUsage.today, bucket);
                if (dated && day >= localDay(6))
                    (0, helper_usage_math_1.addUsage)(headlineUsage.days7, bucket);
                if (dated && day >= localDay(29))
                    (0, helper_usage_math_1.addUsage)(headlineUsage.days30, bucket);
                if (dated)
                    (0, helper_usage_math_1.addUsage)(dailyMap.get(day) || (dailyMap.set(day, emptyUsage()), dailyMap.get(day)), bucket);
                if (dated && day.startsWith(monthPrefix))
                    (0, helper_usage_math_1.addUsage)(headlineUsage.month, bucket);
                // Under a model filter the session's selected usage is rebuilt from its
                // per-model buckets below; the day buckets can't be split by model.
                if (!modelFilter && (!cutoff || (dated && day >= cutoff)))
                    (0, helper_usage_math_1.addUsage)(selected, bucket);
            }
            for (const [ref, bucket] of Object.entries(usage.models || {})) {
                const modelSelected = emptyUsage();
                if (bucket.days)
                    for (const [day, part] of Object.entries(bucket.days)) {
                        if (day !== 'unknown') {
                            const dayModels = dailyModels.get(day) || (dailyModels.set(day, new Map()), dailyModels.get(day));
                            (0, helper_usage_math_1.addUsage)(dayModels.get(ref) || (dayModels.set(ref, { provider: bucket.provider, model: bucket.model, ...emptyUsage() }), dayModels.get(ref)), part);
                        }
                        if (!cutoff || (day !== 'unknown' && day >= cutoff))
                            (0, helper_usage_math_1.addUsage)(modelSelected, part);
                    }
                else if (!cutoff)
                    (0, helper_usage_math_1.addUsage)(modelSelected, bucket); // pre-days bucket
                if (modelSelected.calls) {
                    let modelRow = byModel.get(ref);
                    if (!modelRow) {
                        modelRow = { ...emptyUsage(), provider: bucket.provider, model: bucket.model };
                        byModel.set(ref, modelRow);
                    }
                    (0, helper_usage_math_1.addUsage)(modelRow, modelSelected);
                    for (const api of bucket.apis || []) {
                        if (!modelRow.apis?.includes(api) && (modelRow.apis?.length || 0) < 8)
                            (modelRow.apis ||= []).push(api);
                    }
                    if (modelFilter?.has(ref))
                        (0, helper_usage_math_1.addUsage)(selected, modelSelected);
                    if (botModels && (!modelFilter || modelFilter.has(ref)))
                        botModels.push({ ref, provider: bucket.provider, model: bucket.model, ...modelSelected });
                }
            }
            (0, helper_usage_math_1.addUsage)(totals, selected);
            if (selected.calls && botModels) {
                // Exact bot totals, private bots included as in the overall totals; only listed rows are capped.
                (0, helper_usage_math_1.addUsage)(botTotals, selected);
                for (const m of botModels)
                    (0, helper_usage_math_1.addUsage)(botModelTotals.get(m.ref) || (botModelTotals.set(m.ref, { ...emptyUsage(), ref: m.ref, provider: m.provider, model: m.model }), botModelTotals.get(m.ref)), m);
                if (showPrivate || !c.private)
                    bots.push({ id: c.routeId, sessionKey: c.sessionKey, nativeSessionId: c.nativeSessionId, name: info.name || c.nativeSessionId, ...selected, models: botModels });
            }
            else if (selected.calls && (showPrivate || !c.private)) {
                (0, helper_usage_math_1.addUsage)(byWorkspace.get(info.cwd || usage.cwd || '(unknown)') || (byWorkspace.set(info.cwd || usage.cwd || '(unknown)', emptyUsage()), byWorkspace.get(info.cwd || usage.cwd || '(unknown)')), selected);
                const routeId = c.routeId;
                bySession.set(routeId, {
                    id: routeId,
                    sessionKey: c.sessionKey,
                    harnessId: c.harnessId,
                    nativeSessionId: c.nativeSessionId,
                    name: info.name || c.nativeSessionId,
                    workspace: info.cwd || usage.cwd || null,
                    ...selected,
                });
            }
        }
        let unpricedModelCalls = 0;
        for (const [ref, b] of byModel) {
            b.priced = !b.costUnavailable.total;
            b.unpricedCalls = b.costUnavailable.total;
            b.apis?.sort();
            // The bottom-of-view notice reflects the filtered totals; the facet list
            // keeps every model's own unavailable annotation.
            if (!modelFilter || modelFilter.has(ref))
                unpricedModelCalls += b.unpricedCalls;
            const providerKey = b.provider || 'unknown';
            let prov = byProvider.get(providerKey);
            if (!prov) {
                prov = { ...emptyUsage(), provider: providerKey, apis: [], models: [], modelCount: 0 };
                byProvider.set(providerKey, prov);
            }
            (0, helper_usage_math_1.addUsage)(prov, b);
            for (const api of b.apis || []) {
                if (!prov.apis.includes(api) && prov.apis.length < 8)
                    prov.apis.push(api);
            }
            prov.modelCount++;
            if (prov.models.length < 40)
                prov.models.push(ref);
        }
        for (const prov of byProvider.values()) {
            prov.priced = !prov.costUnavailable.total;
            prov.unpricedCalls = prov.costUnavailable.total;
            prov.apis.sort();
        }
        for (const bucket of [...byWorkspace.values(), ...bySession.values(), ...bots, ...bots.flatMap(bot => bot.models), botTotals, ...botModelTotals.values()]) {
            bucket.priced = !bucket.costUnavailable.total;
            bucket.unpricedCalls = bucket.costUnavailable.total;
        }
        totals.unpricedCalls = unpricedModelCalls;
        // Rank by displayed tokens (excluding reasoning), or known cost then calls.
        const compare = (a, b) => (0, helper_usage_math_1.compareUsageBuckets)(a, b, sort);
        const top = (map) => [...map.entries()].map(([key, value]) => ({ key, ...value })).sort(compare).slice(0, 20);
        for (const bot of bots)
            bot.models.sort(compare);
        // Daily series spans the requested range ('all': earliest dated usage,
        // capped at a year), each day with a per-model breakdown for stacking.
        const DAILY_SPAN_CAP = 365;
        let spanDays = range === 'all' ? 1 : Number(range);
        if (range === 'all') {
            let earliest = null;
            if (modelFilter) {
                for (const [day, models] of dailyModels) {
                    if ((!earliest || day < earliest) && [...models.keys()].some(ref => modelFilter.has(ref)))
                        earliest = day;
                }
            }
            else
                for (const day of dailyMap.keys())
                    if (!earliest || day < earliest)
                        earliest = day;
            if (earliest) {
                const [y, m, d] = earliest.split('-').map(Number);
                const start = new Date(y, m - 1, d, 12), today = new Date();
                today.setHours(12, 0, 0, 0);
                spanDays = Math.min(DAILY_SPAN_CAP, Math.max(1, Math.round((today.getTime() - start.getTime()) / 86400000) + 1));
            }
        }
        const daily = Array.from({ length: spanDays }, (_, i) => {
            const day = localDay(spanDays - 1 - i);
            const dayEntries = [...(dailyModels.get(day)?.entries() || [])]
                .filter(([ref]) => !modelFilter || modelFilter.has(ref));
            const models = dayEntries
                .map(([ref, b]) => ({ ref, provider: b.provider, model: b.model, calls: b.calls, cost: b.costs.total, costUnavailable: b.costUnavailable, tokens: b.tokens }))
                .sort(helper_usage_math_1.compareUsageModels);
            if (!modelFilter)
                return { day, ...(dailyMap.get(day) || emptyUsage()), models };
            const dayTotal = emptyUsage();
            for (const [, b] of dayEntries)
                (0, helper_usage_math_1.addUsage)(dayTotal, b);
            return { day, ...dayTotal, models };
        });
        const headlineCosts = Object.fromEntries(Object.entries(headlineUsage).map(([key, bucket]) => [key, bucket.costs.total]));
        // Per-component twins of the headline scalars for client-side KPI pivots.
        const headlineCostsByBucket = Object.fromEntries(Object.entries(headlineUsage).map(([key, bucket]) => [key, bucket.costs]));
        const headlineCostUnavailable = Object.fromEntries(Object.entries(headlineUsage).map(([key, bucket]) => [key, bucket.costUnavailable.total]));
        // `botTotals` is exact; `groups.bots` lists at most MAX_BOT_ROWS of the `botCount` listable bots.
        const botSummary = { ...botTotals, botCount: bots.length, models: [...botModelTotals.values()].sort(compare) };
        res.json({ range, sort, models: modelFilter ? [...modelFilter] : null, totals, groups: { providers: top(byProvider), models: top(byModel), workspaces: top(byWorkspace), sessions: [...bySession.values()].sort(compare).slice(0, 20), bots: bots.sort(compare).slice(0, MAX_BOT_ROWS) }, botTotals: botSummary, headlineCosts, headlineCostsByBucket, headlineCostUnavailable, daily, unpricedModelCalls, indexing: scan.indexing, discoveryTruncated: discovery.truncated, discoverySkipped: discovery.skipped, monthlyBudgetUsd: (0, dish_store_1.readDishSettings)().monthlyBudgetUsd ?? null });
    };
}
