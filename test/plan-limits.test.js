// Generated test/tool from test/plan-limits.test.ts; edit that source and run npm run build:tests.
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
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const test_env_js_1 = require("./test-env.js");
const plan_limits_js_1 = require("../lib/plan-limits.js");
const bot_mirror_js_1 = require("../lib/bot-mirror.js");
const SF = __importStar(require("../lib/session-files.js"));
const remoteHosts = __importStar(require("../lib/remote-hosts.js"));
const harness_feature_commands_js_1 = require("../lib/harness-feature-commands.js");
const harnesses_js_1 = require("../lib/harnesses.js");
const feature_handlers_js_1 = require("../lib/feature-handlers.js");
const harness_pricing_js_1 = require("../lib/harness-pricing.js");
const HOUR = 3_600_000;
const DAY = 86_400_000;
const NOW = Date.parse('2026-12-06T20:00:00.000Z');
const RESET = Date.parse('2026-12-13T01:00:00.000Z');
function makeSlice(sessions, overrides = {}) {
    return {
        hostId: 'beelink', hostLabel: 'Beelink', generatedAt: NOW, working: false, indexing: false,
        sessions, ...overrides,
    };
}
function makeSample(overrides) {
    return {
        account: plan_limits_js_1.DEFAULT_ACCOUNT, provider: 'anthropic', limitId: 'anthropic:7d', label: 'Claude 7 Day',
        r: RESET, src: 'cli', ...overrides,
    };
}
test('weekly-only filtering excludes 5h windows and non-target providers; per-model buckets match cleanly', () => {
    assert.equal((0, plan_limits_js_1.isWeeklyLimit)({ id: 'anthropic:7d', label: 'Claude 7 Day', durationMs: plan_limits_js_1.WEEK_MS }), true);
    assert.equal((0, plan_limits_js_1.isWeeklyLimit)({ id: 'anthropic:7d:fable', label: 'Claude 7 Day (Fable)', durationMs: plan_limits_js_1.WEEK_MS }), true);
    assert.equal((0, plan_limits_js_1.isWeeklyLimit)({ id: 'openai-codex:primary', label: '7 days', windowLabel: '7 days', durationMs: plan_limits_js_1.WEEK_MS }), true);
    assert.equal((0, plan_limits_js_1.isWeeklyLimit)({ id: 'gemini-weekly', label: '7 days', windowLabel: '7 days' }), true);
    assert.equal((0, plan_limits_js_1.isWeeklyLimit)({ id: 'anthropic:5h', label: 'Claude 5 Hour', durationMs: 5 * HOUR }), false);
    assert.equal((0, plan_limits_js_1.isWeeklyLimit)({ id: 'gemini-5h', label: '5 hours', windowLabel: '5 hours' }), false);
    assert.equal((0, plan_limits_js_1.isWeeklyLimit)({ id: 'zai:features:zread:1mo', label: 'Monthly', durationMs: 30 * DAY }), false);
    // Per-model weekly bucket routing
    assert.equal((0, plan_limits_js_1.modelMatchesWeeklyLimit)('claude-code', 'claude-opus-5-5', 'anthropic:7d'), true);
    assert.equal((0, plan_limits_js_1.modelMatchesWeeklyLimit)('anthropic', 'claude-fable-1', 'anthropic:7d:fable'), true);
    assert.equal((0, plan_limits_js_1.modelMatchesWeeklyLimit)('claude-code', 'claude-opus-5-5', 'anthropic:7d:fable'), false);
    assert.equal((0, plan_limits_js_1.modelMatchesWeeklyLimit)('openai-codex', 'gpt-6-spark', 'openai-codex:primary', ['openai-codex:primary', 'openai-codex:spark:7d']), false);
    assert.equal((0, plan_limits_js_1.modelMatchesWeeklyLimit)('openai-codex', 'gpt-6-spark', 'openai-codex:spark:7d', ['openai-codex:primary', 'openai-codex:spark:7d']), true);
    assert.equal((0, plan_limits_js_1.modelMatchesWeeklyLimit)('google-antigravity', 'gemini-4-argon', 'gemini-argon-wtu-weekly', ['gemini-weekly', 'gemini-argon-wtu-weekly']), true);
    assert.equal((0, plan_limits_js_1.modelMatchesWeeklyLimit)('google-antigravity', 'gemini-4-argon', 'gemini-weekly', ['gemini-weekly', 'gemini-argon-wtu-weekly']), false);
    // Diagnostic & CLI extraction: skips 5h and non-target providers, normalizes Unix seconds resetsAt
    const diagSamples = (0, plan_limits_js_1.extractRateLimitSamples)([{
            type: 'message', timestamp: NOW,
            message: {
                role: 'assistant', diagnostics: [{
                        type: 'claude-code.rate-limit', timestamp: NOW,
                        details: {
                            unifiedWindows: {
                                five_hour: { utilization: 0.4, resetsAt: 1796600000 },
                                seven_day: { utilization: 0.31, resetsAt: 1797037200 },
                                seven_day_oi: { utilization: 0.51, resetsAt: 1797037200 },
                            },
                        },
                    }],
            },
        }]);
    assert.equal(diagSamples.length, 2);
    assert.deepEqual(diagSamples.map(s => [s.limitId, s.u, s.r]), [
        ['anthropic:7d', 0.31, 1797037200_000],
        ['anthropic:7d:fable', 0.51, 1797037200_000],
    ]);
    const cliSamples = (0, plan_limits_js_1.extractUsageLimitsSamples)([{
            harness: 'omp', reports: [
                { provider: 'zai', limits: [{ id: 'zai:tokens:5h', label: '5 Hours', usedFraction: 0.1 }] },
                { provider: 'openai-codex', planType: 'pro', fetchedAt: NOW, limits: [
                        { id: 'openai-codex:5h', label: '5 hours', usedFraction: 0.2, durationMs: 5 * HOUR },
                        { id: 'openai-codex:primary', label: '7 days', windowLabel: '7 days', durationMs: plan_limits_js_1.WEEK_MS, usedFraction: 0.86, resetsAt: RESET },
                    ] },
            ],
        }]);
    assert.equal(cliSamples.length, 1);
    assert.equal(cliSamples[0].provider, 'openai-codex');
    assert.equal(cliSamples[0].limitId, 'openai-codex:primary');
});
test('depletion uses the whole current meter epoch, independently of spend calibration', () => {
    const eta = (...samples) => (0, plan_limits_js_1.computePlanLimits)({ samples, now: NOW, slices: [], calibrate: false }).windows[0].depletesAt;
    const start = NOW - 2 * DAY, r = start + plan_limits_js_1.WEEK_MS;
    const first = makeSample({ t: start + DAY, u: 0.25, r });
    const current = makeSample({ t: NOW, u: 0.5, r });
    assert.equal(eta(makeSample({ t: start - HOUR, u: 0.9, r: start }), first, makeSample({ t: NOW - HOUR, u: 0.5, r }), current), NOW + 2 * DAY, 'steady burn despite a flat last hour');
    assert.equal(eta(makeSample({ t: start + HOUR, u: 0.7, r }), { ...first, u: 0.1 }, current), NOW + 30 * HOUR, 'a redeemed credit discards pre-drop samples');
    const creditReset = NOW + 2 * DAY;
    assert.equal(eta(makeSample({ t: NOW - 2 * HOUR, u: 0.9, r: creditReset }), makeSample({ t: NOW, u: 0.3, r: creditReset })), undefined, 'a first post-credit reading cannot use the preceding five days');
    assert.equal(eta({ ...first, r: r + HOUR }, current), undefined, 'a different reset invalidates the zero baseline');
    assert.equal(eta(first, { ...current, t: NOW - 12 * HOUR }), NOW + 2 * DAY, 'idle hours count in the average');
    assert.equal(eta({ ...first, plan: 'pro' }, { ...current, plan: 'max' }), undefined, 'do not measure across plans');
    assert.equal(eta({ ...first, u: 0.45 }, current), r, 'capped at reset');
    assert.equal(eta({ ...first, u: 0.5 }, current), undefined, 'flat meter is not a fallback');
    assert.equal(eta({ ...first, u: 0.499999 }, current), undefined, 'negligible gain');
    assert.equal(eta(current), NOW + 2 * DAY, 'one sample uses the known window start');
    assert.equal(eta({ ...current, u: 0 }), undefined);
    assert.equal(eta({ ...current, u: 1 }), undefined);
    assert.equal(eta({ ...current, r: NOW }), undefined);
    assert.equal(eta({ ...current, r: null }), undefined);
    assert.equal(eta({ ...current, r: NOW + plan_limits_js_1.WEEK_MS - 1000 }), undefined, 'not enough elapsed time');
    const gemini = { ...current, provider: 'google-antigravity', limitId: 'gemini-weekly' };
    assert.equal(eta(gemini), undefined, 'a moving reset cannot anchor one reading');
    assert.equal(eta({ ...gemini, t: NOW - DAY, r: r - DAY, u: 0.25 }, gemini), NOW + 2 * DAY);
    assert.equal(eta({ ...gemini, t: NOW - 5 * DAY, u: 0.3 }, { ...gemini, u: 0.8 }), NOW + 2 * DAY, 'sliding history extends back a week from the reading, not the upcoming reset');
    assert.equal(eta({ ...gemini, t: NOW - plan_limits_js_1.WEEK_MS - 6 * HOUR, u: 0.3 }, { ...gemini, t: NOW - 12 * HOUR, u: 0.8 }), NOW + (plan_limits_js_1.WEEK_MS + 6 * HOUR) * 0.4, 'a stale sliding meter selects history at sample time but averages through now');
    assert.equal(eta({ ...gemini, t: NOW - plan_limits_js_1.WEEK_MS - HOUR, u: 0.25 }, gemini), undefined, 'older sliding readings are excluded');
});
test('five-hour forecasts use elapsed window time without collecting weekly samples', () => {
    const limit = { id: 'provider:5h', windowLabel: '5 hours', label: 'Requests', resetsAt: NOW + 3 * HOUR };
    const report = {
        provider: 'provider', fetchedAt: NOW, planType: null, limits: [
            { ...limit, usedFraction: 0.8 }, { ...limit, usedFraction: 0.4 }, { ...limit, usedFraction: 0 },
            { ...limit, id: 'daily', windowLabel: 'daily', usedFraction: 0.8 },
            { ...limit, resetsAt: limit.resetsAt / 1000, usedFraction: 0.8 },
        ],
    };
    (0, plan_limits_js_1.projectUsageReport)(report, NOW);
    assert.deepEqual(report.limits.map(l => l.depletesAt), [NOW + HOUR / 2, NOW + 3 * HOUR, undefined, undefined, NOW + HOUR / 2]);
    assert.equal(report.limits[4].resetsAt, limit.resetsAt, 'the countdown and forecast both use milliseconds');
});
test('calibration handles resets, reset-credit drops, Antigravity sliding decay, external skew and conservation', () => {
    // 1) Scheduled reset + mid-epoch reset-credit drop + external skew resistance
    const t0 = NOW - 48 * HOUR;
    const oldReset = RESET - plan_limits_js_1.WEEK_MS;
    const spendByEnd = new Map();
    // True budget = $1000 / 100% ($10 / 1%). Inject 4 clean intervals + 2 noisy external intervals ($20 / 4%).
    const samples = [
        makeSample({ t: t0, u: 0.80, r: oldReset }),
        makeSample({ t: t0 + 2 * HOUR, u: 0.84, r: oldReset }), // clean: +0.04, spend $40 -> B=1000
        // Scheduled reset
        makeSample({ t: t0 + 5 * HOUR, u: 0.02, r: RESET }),
        makeSample({ t: t0 + 7 * HOUR, u: 0.06, r: RESET }), // external skew: +0.04, spend $12 -> B=300
        makeSample({ t: t0 + 9 * HOUR, u: 0.10, r: RESET }), // clean: +0.04, spend $40 -> B=1000
        // Mid-epoch reset-credit redemption (same resetsAt, drop > 0.05)
        makeSample({ t: t0 + 11 * HOUR, u: 0.01, r: RESET }),
        makeSample({ t: t0 + 13 * HOUR, u: 0.05, r: RESET }), // clean: +0.04, spend $40 -> B=1000
        makeSample({ t: t0 + 15 * HOUR, u: 0.09, r: RESET }), // external skew: +0.04, spend $16 -> B=400
        makeSample({ t: t0 + 17 * HOUR, u: 0.13, r: RESET }), // clean: +0.04, spend $42 -> B=1050
    ];
    spendByEnd.set(t0 + 2 * HOUR, 40);
    spendByEnd.set(t0 + 7 * HOUR, 12);
    spendByEnd.set(t0 + 9 * HOUR, 40);
    spendByEnd.set(t0 + 13 * HOUR, 40);
    spendByEnd.set(t0 + 15 * HOUR, 16);
    spendByEnd.set(t0 + 17 * HOUR, 42);
    const { calibration, currentEpochStart } = (0, plan_limits_js_1.calibrateLimit)(samples, (_a, b) => spendByEnd.get(b) ?? 0, { sliding: false, now: NOW });
    assert.equal(calibration.status, 'calibrated');
    assert.equal(calibration.intervals, 6);
    assert.equal(currentEpochStart, t0 + 11 * HOUR, 'reset-credit drop starts sub-epoch at drop timestamp');
    assert.ok(calibration.usdPerPercent >= 9.5 && calibration.usdPerPercent <= 10.6, `weighted 75th percentile resists external left-skew (got $${calibration.usdPerPercent}/1%)`);
    // 2) Antigravity sliding window ignores long decayed intervals and calibrates on 15m+5s polls with moving resetsAt (S1)
    const agyStart = NOW - 5 * HOUR;
    const agySamples = [];
    const agySpends = new Map();
    const stepMs = 15 * 60_000 + 5_000;
    // One long decayed interval (60m, u drops from 0.25 -> 0.24) must NOT break calibration or count
    agySamples.push(makeSample({ provider: 'google-antigravity', limitId: 'gemini-weekly', label: '7 days', t: agyStart, u: 0.25, r: RESET }));
    agySamples.push(makeSample({ provider: 'google-antigravity', limitId: 'gemini-weekly', label: '7 days', t: agyStart + HOUR, u: 0.24, r: RESET + HOUR }));
    // 6 consecutive 15m + 5s polls (+0.005 each, $2.50 spend -> B = $500) where resetsAt moves forward on every poll
    const agyBurstStart = agyStart + 2 * HOUR;
    for (let i = 0; i <= 5; i++) {
        const t = agyBurstStart + i * stepMs;
        const movingReset = RESET + (i + 2) * stepMs;
        agySamples.push(makeSample({ provider: 'google-antigravity', limitId: 'gemini-weekly', label: '7 days', t, u: 0.20 + i * 0.005, r: movingReset }));
        if (i > 0)
            agySpends.set(t, 2.5);
    }
    const agyCal = (0, plan_limits_js_1.calibrateLimit)(agySamples, (_a, b) => agySpends.get(b) ?? 0, { sliding: true, now: NOW });
    assert.equal(agyCal.calibration.status, 'calibrated');
    assert.equal(agyCal.calibration.intervals, 5);
    assert.ok(Math.abs(agyCal.calibration.usdPerPercent - 5) < 0.2);
    // 3) Conservation invariant: Σ rows + other + external == usedFraction, never over-attributes
    const slot = (0, plan_limits_js_1.utcSlotKey)(NOW - HOUR);
    const manySessions = Array.from({ length: 18 }, (_, i) => ({
        id: `s-${i}`, name: `Session ${i}`, harnessId: i === 0 ? 'bot' : 'pi', isBot: i === 0,
        models: [{ provider: 'anthropic', model: 'claude-opus-5-5', slots: {
                    [slot]: { cost: 10, calls: 2, ...(i === 0 ? { rolloverCost: 2, rolloverCalls: 1 } : {}) },
                } }],
    }));
    const slice = makeSlice(manySessions);
    const under = (0, plan_limits_js_1.attributeWindow)({
        account: plan_limits_js_1.DEFAULT_ACCOUNT, provider: 'anthropic', limitId: 'anthropic:7d', label: 'Claude 7 Day',
        planType: null, sliding: false, usedFraction: 0.30, resetsAt: RESET, sampledAt: NOW,
        windowStart: NOW - 2 * DAY, now: NOW, calibration, slices: [slice], siblingLimitIds: ['anthropic:7d'],
    });
    const sumRows = under.rows.reduce((s, r) => s + (r.estFraction ?? 0), 0);
    const sumAll = sumRows + (under.otherRow?.estFraction ?? 0) + (under.externalFraction ?? 0);
    assert.ok(Math.abs(sumAll - 0.30) < 1e-9, 'conserves exact meter total');
    assert.equal(under.rows.length, 15);
    assert.equal(under.otherRow?.count, 3);
    assert.ok(under.externalFraction > 0.10, 'unattributed remainder is explicit');
    assert.ok(under.rows[0].handoverFraction > 0, 'bot handover share is surfaced');
    // Over-prediction clamps down to usedFraction (never over-attributes)
    const over = (0, plan_limits_js_1.attributeWindow)({
        account: plan_limits_js_1.DEFAULT_ACCOUNT, provider: 'anthropic', limitId: 'anthropic:7d', label: 'Claude 7 Day',
        planType: null, sliding: false, usedFraction: 0.05, resetsAt: RESET, sampledAt: NOW,
        windowStart: NOW - 2 * DAY, now: NOW, calibration, slices: [slice], siblingLimitIds: ['anthropic:7d'],
    });
    assert.equal(over.calibration.scaled, true);
    assert.equal(over.externalFraction, 0);
    const overSum = over.rows.reduce((s, r) => s + (r.estFraction ?? 0), 0) + (over.otherRow?.estFraction ?? 0);
    assert.ok(Math.abs(overSum - 0.05) < 1e-9, 'scaled rows sum to exact usedFraction');
});
test('bot rollover drafts fold into bot usage without polluting transcript or lastEntryId', () => {
    const dir = (0, test_env_js_1.createTestTempDir)('pi-dish-plan-');
    const mirrorFile = path.join(dir, 'bot.jsonl');
    const mirror = new bot_mirror_js_1.BotMirror(mirrorFile, { id: 'b1', cwd: '/work', name: 'Helper' });
    mirror.appendMessage(10, {
        role: 'assistant', provider: 'claude-code', model: 'claude-opus-5-5', timestamp: NOW - 2 * HOUR,
        content: [{ type: 'text', text: 'Done.' }],
        usage: { input: 1000, output: 200, cacheRead: 10_000, cacheWrite: 0, cost: { input: 0.01, output: 0.02, cacheRead: 0.01, cacheWrite: 0, total: 1.0 } },
    });
    // S6: use head (3) strictly below lastEntryId (10) so a `bot-3-...` prefix would regress lastEntryId to 3.
    mirror.appendRolloverDraft(3, {
        outcome: 'not-rolled-over', provider: 'claude-code', model: 'claude-opus-5-5',
        usage: { input: 500, output: 100, cacheRead: 50_000, cacheWrite: 0, cost: { input: 0.01, output: 0.01, cacheRead: 0.08, cacheWrite: 0, total: 0.25 } },
        rateLimit: { unifiedWindows: { seven_day: { utilization: 0.32, resetsAt: Math.round(RESET / 1000) } } },
    }, NOW - HOUR);
    assert.equal(new bot_mirror_js_1.BotMirror(mirrorFile, { id: 'b1', cwd: '/work', name: 'Helper' }).lastEntryId, 10);
    assert.equal(SF.readSessionMessages(mirrorFile).length, 1, 'hidden rollover draft never appears in transcript');
    const entries = SF.parseSessionEntries(fs.readFileSync(mirrorFile, 'utf8'));
    const usage = SF.buildIndexedUsageFromEntries(entries, { harnessId: 'bot' });
    assert.equal(usage.total.calls, 2);
    assert.ok(Math.abs(usage.total.costs.total - 1.25) < 1e-6);
    const slotBucket = Object.values(usage.models['claude-code/claude-opus-5-5'].slots ?? {}).find(s => (s.rolloverCost ?? 0) > 0);
    assert.ok(slotBucket && Math.abs((slotBucket.rolloverCost ?? 0) - 0.25) < 1e-6);
    assert.equal((0, plan_limits_js_1.extractRateLimitSamples)(entries).length, 1, 'draft rateLimit is harvested passively');
    const stats = SF.getSessionStats({ file: mirrorFile, harnessId: 'bot' });
    assert.ok(Math.abs(stats.cost - 1.25) < 1e-6);
    assert.ok(Math.abs((stats.planModelSpends?.[0]?.handoverCostUsd ?? 0) - 0.25) < 1e-6);
});
test('runHarnessJsonCommand SIGKILLs a SIGTERM-trapping process group including grandchildren', { timeout: 5_000 }, async () => {
    const dir = (0, test_env_js_1.createTestTempDir)('pi-dish-sigkill-');
    const pidFile = path.join(dir, 'child.pid');
    const grandFile = path.join(dir, 'grandchild.pid');
    const script = path.join(dir, 'stubborn.js');
    fs.writeFileSync(script, `
    const fs = require('fs');
    const { spawn } = require('child_process');
    fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
    const grand = spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);'], { stdio: 'ignore' });
    fs.writeFileSync(${JSON.stringify(grandFile)}, String(grand.pid));
    process.on('SIGTERM', () => {});
    setInterval(() => {}, 1000);
  `);
    const omp = (0, harnesses_js_1.getHarness)('omp');
    const prev = process.env.PI_DISH_OMP_COMMAND;
    process.env.PI_DISH_OMP_COMMAND = `"${process.execPath}" "${script}"`;
    const killPid = (file, group = false) => {
        try {
            const pid = Number(fs.readFileSync(file, 'utf8').trim());
            if (Number.isInteger(pid) && pid > 0) {
                if (group && process.platform !== 'win32') {
                    try {
                        process.kill(-pid, 'SIGKILL');
                    }
                    catch { }
                }
                try {
                    process.kill(pid, 'SIGKILL');
                }
                catch { }
            }
        }
        catch { }
    };
    try {
        const start = Date.now();
        await assert.rejects((0, harness_feature_commands_js_1.runHarnessJsonCommand)(omp, [], { timeoutMs: 250, killGraceMs: 150 }), /timed out|killed|SIGTERM|SIGKILL/i);
        assert.ok(Date.now() - start < 2500, 'hard deadline settled quickly');
        await new Promise(r => setTimeout(r, 80));
        const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
        const grandPid = Number(fs.readFileSync(grandFile, 'utf8').trim());
        assert.throws(() => process.kill(pid, 0), 'stubborn child was SIGKILLed');
        assert.throws(() => process.kill(grandPid, 0), 'grandchild in detached process group was SIGKILLed');
    }
    finally {
        killPid(pidFile, true);
        killPid(grandFile, false);
        if (prev === undefined)
            delete process.env.PI_DISH_OMP_COMMAND;
        else
            process.env.PI_DISH_OMP_COMMAND = prev;
    }
});
test('background poller checks working before pulling slices, never overlaps, handles sync throws, and skips fresh providers', { timeout: 5_000 }, async () => {
    const home = (0, test_env_js_1.createTestTempDir)('pi-dish-poll-');
    const prevHome = process.env.HOME;
    process.env.HOME = home;
    (0, plan_limits_js_1.resetPlanLimitsForTests)();
    const pendingReleases = [];
    let poller = null;
    try {
        // Seed a fresh anthropic sample locally (no peer sample shipping).
        (0, plan_limits_js_1.recordPlanLimitSamples)([makeSample({ t: NOW - 2 * 60_000, u: 0.31 })], NOW);
        let localWorking = false, remoteWorking = false, throwOnLocal = false;
        let sliceCalls = 0, pollCalls = 0, blockFirstPoll = false;
        const logs = [];
        poller = (0, plan_limits_js_1.createPlanLimitsPoller)({
            intervalMs: 60_000,
            hasLocalWorking: () => { if (throwOnLocal)
                throw new Error('sync boom'); return localWorking; },
            hasRemoteWorking: () => remoteWorking,
            collectRemoteSlices: async () => {
                sliceCalls++;
                return { slices: [makeSlice([], { working: remoteWorking })], allOnline: true };
            },
            buildLocalSlice: () => makeSlice([]),
            pollUsageHarnesses: async (stale) => {
                const call = ++pollCalls;
                assert.equal(stale.has('anthropic'), false, 'fresh local sample skips redundant anthropic CLI poll');
                assert.equal(stale.has('openai-codex'), true);
                if (blockFirstPoll && call === 1) {
                    await new Promise(resolve => { pendingReleases.push(resolve); });
                }
                return [makeSample({ provider: 'openai-codex', limitId: 'openai-codex:primary', label: '7 days', t: NOW, u: 0.86 })];
            },
            now: () => NOW,
            log: msg => logs.push(msg),
        });
        // B3: Idle tick must pull ZERO remote slices and trigger ZERO CLI polls (and never hang if mutated).
        assert.equal(await poller.tick(), false, 'idle fleet triggers zero polls');
        assert.equal(sliceCalls, 0, 'idle poller never pulls remote slices');
        assert.equal(pollCalls, 0);
        // Nit 1: synchronous throw inside hasLocalWorking must not wedge inFlight.
        throwOnLocal = true;
        assert.equal(await poller.tick(), false);
        assert.equal(poller.isRunning(), false, 'inFlight clears after sync throw');
        assert.ok(logs.some(m => m.includes('sync boom')));
        throwOnLocal = false;
        // Working via hub-held remote work state: polls once, ignores overlapping tick without hanging.
        remoteWorking = true;
        blockFirstPoll = true;
        const first = poller.tick();
        await new Promise(r => setTimeout(r, 20));
        assert.equal(poller.isRunning(), true);
        assert.equal(await poller.tick(), false, 'overlapping tick is ignored while in-flight');
        assert.equal(pollCalls, 1, 'second tick never started a concurrent poll');
        pendingReleases.splice(0).forEach(fn => fn());
        assert.equal(await first, true);
        assert.equal(sliceCalls, 1, 'slices pulled once after work was detected');
        assert.equal(pollCalls, 1);
        (0, plan_limits_js_1.flushPlanLimits)();
        assert.ok((0, plan_limits_js_1.getStoredPlanLimitSamples)(NOW).some(s => s.limitId === 'openai-codex:primary'));
    }
    finally {
        pendingReleases.splice(0).forEach(fn => fn());
        poller?.stop();
        (0, plan_limits_js_1.resetPlanLimitsForTests)();
        if (prevHome === undefined)
            delete process.env.HOME;
        else
            process.env.HOME = prevHome;
    }
});
test('GET /api/plan-limits handles malformed slices, returns 500 on errors, never wakes sleeping remotes, and never writes rates on GET', { timeout: 5_000 }, async () => {
    const home = (0, test_env_js_1.createTestTempDir)('pi-dish-hub-');
    const dish = path.join(home, '.pi', 'dish');
    fs.mkdirSync(dish, { recursive: true });
    const sshLog = path.join(home, 'ssh.log');
    const fakeSsh = path.join(home, 'bin', 'ssh');
    fs.mkdirSync(path.dirname(fakeSsh), { recursive: true });
    fs.writeFileSync(fakeSsh, `#!/bin/sh\necho "$@" >> ${JSON.stringify(sshLog)}\nexit 1\n`, { mode: 0o755 });
    // Fake older peer returning 404 on /api/plan-limits/host-slice
    const oldPeer = http.createServer((_req, res) => { res.statusCode = 404; res.end('Not found'); });
    await new Promise(resolve => oldPeer.listen(0, '127.0.0.1', resolve));
    const oldPort = oldPeer.address().port;
    // Fake malformed peer returning null sessions/models/slots + one valid slot + one >9d old slot
    const validSlot = (0, plan_limits_js_1.utcSlotKey)(Date.now() - HOUR);
    const oldSlot = (0, plan_limits_js_1.utcSlotKey)(Date.now() - plan_limits_js_1.SLOT_RETENTION_MS - DAY);
    const dirtyPeer = http.createServer((_req, res) => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({
            hostId: 'dirty', hostLabel: 'Dirty', generatedAt: Date.now(), working: false, indexing: false,
            sessions: [
                null,
                { id: '', models: [] },
                {
                    id: 'good-sess', name: 'Valid', harnessId: 'omp', isBot: false,
                    models: [
                        null,
                        { provider: 'anthropic', model: 'claude-opus-5-5', slots: { [validSlot]: null, '2026-12-06T12:15': { cost: 'bad', calls: 1 }, [oldSlot]: { cost: 99, calls: 5 } } },
                        { provider: 'anthropic', model: 'claude-opus-5-5', slots: { [validSlot]: { cost: 12.5, calls: 3 }, [oldSlot]: { cost: 88, calls: 2 } } },
                    ],
                },
            ],
        }));
    });
    await new Promise(resolve => dirtyPeer.listen(0, '127.0.0.1', resolve));
    const dirtyPort = dirtyPeer.address().port;
    fs.writeFileSync(path.join(dish, 'settings.json'), JSON.stringify({
        remotes: [
            { name: 'phone', sshDest: 'phone.invalid', deploy: true },
            { name: 'oldpeer', url: `http://127.0.0.1:${oldPort}` },
            { name: 'dirtypeer', url: `http://127.0.0.1:${dirtyPort}` },
        ],
    }));
    const prevHome = process.env.HOME;
    const prevPath = process.env.PATH;
    process.env.HOME = home;
    process.env.PATH = `${path.dirname(fakeSsh)}:${prevPath || ''}`;
    (0, plan_limits_js_1.resetPlanLimitsForTests)();
    try {
        // Seed a live recent sample so /api/plan-limits runs full attribution over the dirty peer slice.
        const now = Date.now();
        (0, plan_limits_js_1.recordPlanLimitSamples)([makeSample({ t: now - 5 * 60_000, u: 0.25, r: now + 5 * DAY })], now);
        assert.equal(remoteHosts.isAwake('phone'), false, 'closed deploy:true forward is sleeping');
        let throwCatalog = false;
        const handlers = (0, feature_handlers_js_1.createFeatureHandlers)({
            catalog: { getActiveSessions: () => { if (throwCatalog)
                    throw new Error('catalog boom'); return []; } },
            ownership: {},
            findSessionSource: () => null,
            applicationRoot: process.cwd(),
            piSettingsFile: path.join(home, '.pi', 'agent', 'settings.json'),
            privateUnlocked: () => false,
        });
        let payload;
        await handlers.planLimits({ query: {}, headers: {} }, { json: (body) => { payload = body; } }, () => { });
        assert.equal(fs.existsSync(sshLog), false, 'sleeping deploy:true SSH satellite was never dialed');
        assert.equal(fs.existsSync(path.join(dish, 'plan-limits-rates.json')), false, 'S4: GET /api/plan-limits never writes rates file');
        const report = payload;
        assert.deepEqual(report.unattributedHosts, [
            { hostId: 'oldpeer', label: 'oldpeer', reason: 'unsupported' },
            { hostId: 'phone', label: 'phone', reason: 'sleeping' },
        ]);
        assert.equal(report.windows.length, 1);
        assert.equal(report.windows[0].rows.length, 1, 'malformed peer entries dropped while valid session survived');
        assert.equal(report.windows[0].rows[0].id, 'good-sess');
        assert.ok(Math.abs(report.windows[0].rows[0].spendUsd - 12.5) < 1e-6, '9-day bound dropped >9d slot on ingress');
        // Host slice endpoint ships spend only (no samples property)
        let sliceBody;
        handlers.planLimitsHostSlice({ query: {}, headers: {} }, { json: (body) => { sliceBody = body; } }, () => { });
        assert.equal('samples' in sliceBody, false, 'B3: host-slice never ships samples');
        // B1: both handlers catch exceptions and return 500 JSON instead of unhandled rejections
        throwCatalog = true;
        let status1 = 0, errBody1;
        await handlers.planLimits({ query: {}, headers: {} }, { status: (c) => ({ json: (b) => { status1 = c; errBody1 = b; } }) }, () => { });
        assert.equal(status1, 500);
        assert.match(String(errBody1.error), /catalog boom/);
        let status2 = 0, errBody2;
        handlers.planLimitsHostSlice({ query: {}, headers: {} }, { status: (c) => ({ json: (b) => { status2 = c; errBody2 = b; } }) }, () => { });
        assert.equal(status2, 500);
        assert.match(String(errBody2.error), /catalog boom/);
    }
    finally {
        oldPeer.close();
        dirtyPeer.close();
        (0, plan_limits_js_1.resetPlanLimitsForTests)();
        if (prevHome === undefined)
            delete process.env.HOME;
        else
            process.env.HOME = prevHome;
        if (prevPath === undefined)
            delete process.env.PATH;
        else
            process.env.PATH = prevPath;
    }
});
test('B1: computePlanLimits and sanitizeHostPlanLimitSlice tolerate null sessions, models, and slot buckets', () => {
    const validSlot = (0, plan_limits_js_1.utcSlotKey)(NOW - HOUR);
    const dirty = {
        hostId: 'peer', hostLabel: 'Peer', generatedAt: NOW, working: false, indexing: false,
        sessions: [
            null,
            { id: 's1', name: 'S1', harnessId: 'pi', isBot: false, models: [
                    null,
                    { provider: 'anthropic', model: 'claude-opus-5-5', slots: { [validSlot]: null, '2026-12-06T12:15': { cost: Number.NaN, calls: 1 }, [(0, plan_limits_js_1.utcSlotKey)(NOW - 30 * 60_000)]: { cost: 5, calls: 2 } } },
                ] },
        ],
    };
    const sanitized = (0, plan_limits_js_1.sanitizeHostPlanLimitSlice)(dirty, { hostId: 'peer', hostLabel: 'Peer', now: NOW });
    assert.ok(sanitized);
    assert.equal(sanitized.sessions.length, 1);
    assert.equal(Object.keys(sanitized.sessions[0].models[0].slots).length, 1);
    // Direct call with unvalidated dirty slice must not throw either
    const report = (0, plan_limits_js_1.computePlanLimits)({
        slices: [dirty],
        samples: [makeSample({ t: NOW - 5 * 60_000, u: 0.2 })],
        now: NOW,
    });
    assert.equal(report.windows.length, 1);
    assert.ok(Math.abs(report.windows[0].observedSpendUsd - 5) < 1e-6);
});
test('B2: sample store rejects old samples on record, compacts expired/over-cap files on load, and bounds growth', () => {
    const home = (0, test_env_js_1.createTestTempDir)('pi-dish-plret-');
    const prevHome = process.env.HOME;
    process.env.HOME = home;
    (0, plan_limits_js_1.resetPlanLimitsForTests)();
    try {
        const file = path.join(home, '.pi', 'dish', 'plan-limits.ndjson');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        // Reject samples older than SAMPLE_MAX_AGE_MS on record
        assert.equal((0, plan_limits_js_1.recordPlanLimitSamples)([makeSample({ t: NOW - plan_limits_js_1.SAMPLE_MAX_AGE_MS - HOUR, u: 0.1 })], NOW), 0);
        assert.equal((0, plan_limits_js_1.getStoredPlanLimitSamples)(NOW).length, 0);
        // Seed an on-disk file with 50 expired lines + (MAX_SAMPLES + 40) fresh lines -> load drops expired, caps at MAX_SAMPLES, compacts on disk
        const seedLines = [];
        for (let i = 0; i < 50; i++) {
            seedLines.push(JSON.stringify(makeSample({ t: NOW - plan_limits_js_1.SAMPLE_MAX_AGE_MS - (i + 1) * HOUR, u: 0.1 + (i % 10) * 0.01 })));
        }
        for (let i = 0; i < plan_limits_js_1.MAX_SAMPLES + 40; i++) {
            seedLines.push(JSON.stringify(makeSample({ t: NOW - (plan_limits_js_1.MAX_SAMPLES + 40 - i) * 2 * 60_000, u: (i % 100) / 100 })));
        }
        fs.writeFileSync(file, seedLines.join('\n') + '\n');
        const sizeBefore = fs.statSync(file).size;
        (0, plan_limits_js_1.resetPlanLimitsForTests)();
        const loaded = (0, plan_limits_js_1.getStoredPlanLimitSamples)(NOW);
        assert.equal(loaded.length, plan_limits_js_1.MAX_SAMPLES, 'load caps per-key samples at MAX_SAMPLES and drops expired');
        const diskLinesAfterLoad = fs.readFileSync(file, 'utf8').trim().split('\n');
        assert.equal(diskLinesAfterLoad.length, plan_limits_js_1.MAX_SAMPLES, 'load compacts file immediately when expired/excess lines were dropped');
        assert.ok(fs.statSync(file).size < sizeBefore, 'file shrank on compaction');
        // Advance time by 40 days and record new samples across many evictions -> real dead-byte accounting triggers compaction
        const future = NOW + 40 * DAY;
        for (let i = 0; i < plan_limits_js_1.MAX_SAMPLES + 500; i++) {
            (0, plan_limits_js_1.recordPlanLimitSamples)([makeSample({ t: future - (plan_limits_js_1.MAX_SAMPLES + 500 - i) * 2 * 60_000, u: (i % 100) / 100 })], future);
        }
        (0, plan_limits_js_1.flushPlanLimits)();
        const finalSize = fs.statSync(file).size;
        assert.ok(finalSize < 2 * 1024 * 1024, `file stays bounded after eviction/expiration (got ${finalSize} bytes)`);
    }
    finally {
        (0, plan_limits_js_1.resetPlanLimitsForTests)();
        if (prevHome === undefined)
            delete process.env.HOME;
        else
            process.env.HOME = prevHome;
    }
});
test('S2 & Nit 3: sleeping remotes stay online, offline/unsupported remotes mark samples offline, and poller shares usage CLI flight', { timeout: 5_000 }, async () => {
    const home = (0, test_env_js_1.createTestTempDir)('pi-dish-s2n3-');
    const dish = path.join(home, '.pi', 'dish');
    fs.mkdirSync(dish, { recursive: true });
    const runsFile = path.join(home, 'omp-runs.log');
    const fakeOmp = path.join(home, 'fake-omp.js');
    const now = Date.now();
    fs.writeFileSync(fakeOmp, `
    const fs = require('fs');
    fs.appendFileSync(${JSON.stringify(runsFile)}, String(process.pid) + '\\n');
    setTimeout(() => {
      process.stdout.write(JSON.stringify({
        reports: [{
          provider: 'anthropic', fetchedAt: ${now},
          limits: [{ id: 'anthropic:7d', label: 'Claude 7 Day', window: { label: '7 days', durationMs: ${plan_limits_js_1.WEEK_MS}, resetsAt: ${now + 5 * DAY} }, amount: { usedFraction: 0.42 } }],
        }],
      }));
    }, 120);
  `);
    // Case 1: Only a sleeping deploy:true remote -> allOnline MUST be true (sample has no online: false)
    // AND concurrent /api/usage-limits + poller.tick() invoke fakeOmp only ONCE.
    fs.writeFileSync(path.join(dish, 'settings.json'), JSON.stringify({
        remotes: [{ name: 'phone', sshDest: 'phone.invalid', deploy: true }],
    }));
    const prevHome = process.env.HOME;
    const prevOmp = process.env.PI_DISH_OMP_COMMAND;
    const prevAgy = process.env.PI_DISH_AGY_COMMAND;
    process.env.HOME = home;
    process.env.PI_DISH_OMP_COMMAND = `"${process.execPath}" "${fakeOmp}"`;
    process.env.PI_DISH_AGY_COMMAND = '/nonexistent/agy';
    (0, plan_limits_js_1.resetPlanLimitsForTests)();
    try {
        const handlers = (0, feature_handlers_js_1.createFeatureHandlers)({
            catalog: { getActiveSessions: () => [{ turnInProgress: true }] },
            ownership: {},
            findSessionSource: () => null,
            applicationRoot: process.cwd(),
            piSettingsFile: path.join(home, '.pi', 'agent', 'settings.json'),
            privateUnlocked: () => false,
        });
        let resBody;
        await Promise.all([
            handlers.usageLimits({ query: {}, headers: {} }, { json: (b) => { resBody = b; } }, () => { }),
            handlers.planLimitsPoller.tick(),
        ]);
        assert.ok(resBody);
        const { harnesses } = resBody;
        assert.ok(Math.abs(harnesses[0].reports[0].limits[0].depletesAt - (now + 2 * DAY * 0.58 / 0.42)) < 5000);
        const runCount = fs.readFileSync(runsFile, 'utf8').trim().split('\n').filter(Boolean).length;
        assert.equal(runCount, 1, 'Nit 3: concurrent /api/usage-limits and poller share one in-flight omp run');
        const samples = (0, plan_limits_js_1.getStoredPlanLimitSamples)(now + 1000);
        assert.equal(samples.length, 1);
        assert.notEqual(samples[0].online, false, 'S2: sleeping remote does not mark sample offline');
        // Case 2: Add an unsupported awake peer (returns /api/host without planLimits capability) -> /api/usage-limits marks sample online: false
        const oldPeer = http.createServer((_req, res) => {
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ hostId: 'old-peer', label: 'Old', version: '0.1', capabilities: {} }));
        });
        await new Promise(resolve => oldPeer.listen(0, '127.0.0.1', resolve));
        const oldPort = oldPeer.address().port;
        try {
            fs.writeFileSync(path.join(dish, 'settings.json'), JSON.stringify({
                remotes: [
                    { name: 'phone', sshDest: 'phone.invalid', deploy: true },
                    { name: 'legacy', url: `http://127.0.0.1:${oldPort}` },
                ],
            }));
            // Wipe stored samples so the new sample isn't deduped against the earlier one.
            fs.rmSync(path.join(dish, 'plan-limits.ndjson'), { force: true });
            (0, plan_limits_js_1.resetPlanLimitsForTests)();
            await handlers.usageLimits({ query: {}, headers: {} }, { json: () => { } }, () => { });
            const offlineSamples = (0, plan_limits_js_1.getStoredPlanLimitSamples)(now + 1000);
            assert.equal(offlineSamples.length, 1);
            assert.equal(offlineSamples[0].online, false, 'S2: unsupported awake remote marks /api/usage-limits sample online: false');
        }
        finally {
            oldPeer.close();
        }
    }
    finally {
        try {
            for (const line of fs.readFileSync(runsFile, 'utf8').trim().split('\n')) {
                const pid = Number(line.trim());
                if (Number.isInteger(pid) && pid > 0) {
                    if (process.platform !== 'win32') {
                        try {
                            process.kill(-pid, 'SIGKILL');
                        }
                        catch { }
                    }
                    try {
                        process.kill(pid, 'SIGKILL');
                    }
                    catch { }
                }
            }
        }
        catch { }
        (0, plan_limits_js_1.resetPlanLimitsForTests)();
        if (prevHome === undefined)
            delete process.env.HOME;
        else
            process.env.HOME = prevHome;
        if (prevOmp === undefined)
            delete process.env.PI_DISH_OMP_COMMAND;
        else
            process.env.PI_DISH_OMP_COMMAND = prevOmp;
        if (prevAgy === undefined)
            delete process.env.PI_DISH_AGY_COMMAND;
        else
            process.env.PI_DISH_AGY_COMMAND = prevAgy;
    }
});
test('S3 & S7: non-hub skips calibration, past reset zeroes bar, stale >7d windows drop, and currentWeekFraction clamps', () => {
    const t0 = NOW - 12 * HOUR;
    const slots = {};
    const samples = [];
    for (let i = 0; i <= 6; i++) {
        const t = t0 + i * HOUR;
        samples.push(makeSample({ t, u: 0.04 * i }));
        if (i > 0)
            slots[(0, plan_limits_js_1.utcSlotKey)(t - 30 * 60_000)] = { cost: 40, calls: 2 };
    }
    const slice = makeSlice([{
            id: 's1', name: 'Work', harnessId: 'omp', isBot: false,
            models: [{ provider: 'anthropic', model: 'claude-opus-5-5', slots }],
        }]);
    // S3: calibrate: false (non-hub) stays learning with null rate
    const nonHub = (0, plan_limits_js_1.computePlanLimits)({ slices: [slice], samples, now: NOW, calibrate: false });
    assert.equal(nonHub.windows[0].calibration.status, 'learning');
    assert.equal(nonHub.windows[0].calibration.fractionPerUsd, null);
    assert.equal(nonHub.rates[0].calibrated, false);
    // S7a: stored reset time in the past -> treated as reset (used = 0, windowStart = old reset)
    const pastReset = NOW - 2 * HOUR;
    const pastSamples = samples.map(s => ({ ...s, r: pastReset }));
    const afterReset = (0, plan_limits_js_1.computePlanLimits)({ slices: [slice], samples: pastSamples, now: NOW });
    assert.equal(afterReset.windows.length, 1);
    assert.equal(afterReset.windows[0].usedFraction, 0);
    assert.equal(afterReset.windows[0].windowStart, pastReset);
    assert.equal(afterReset.windows[0].resetsAt, null);
    // S7b: window last sampled > 7 days ago -> dropped completely
    const staleSamples = samples.map(s => ({ ...s, t: s.t - 8 * DAY }));
    const staleReport = (0, plan_limits_js_1.computePlanLimits)({ slices: [slice], samples: staleSamples, now: NOW });
    assert.equal(staleReport.windows.length, 0, 'windows last sampled >7d ago are dropped');
    assert.equal(staleReport.rates.length, 0);
    // S3: clamp currentWeekFraction to window's usedFraction
    const clamped = (0, plan_limits_js_1.estimateSessionPlanLimits)([{ provider: 'claude-code', model: 'claude-opus-5-5', totalCostUsd: 2500, currentWeekCostUsd: 800, handoverCostUsd: 400 }], 20, [{ account: 'default', provider: 'anthropic', limitId: 'anthropic:7d', label: 'Claude 7 Day', fractionPerUsd: 0.001, usdPerPercent: 10, intervals: 12, totalDelta: 0.5, resetsAt: RESET, usedFraction: 0.31, calibrated: true }]);
    assert.ok(clamped);
    assert.equal(clamped[0].currentWeekFraction, 0.31, 'currentWeekFraction clamps to window usedFraction');
    assert.equal(clamped[0].handoverFraction, 0.31, 'handoverFraction clamps to currentWeekFraction');
    assert.ok((clamped[0].estimatedFraction ?? 0) > 2, 'lifetime remains unclamped for reference');
});
test('sample store deduplicates, persists across reloads, and computePlanLimits persists calibrated rates', () => {
    const home = (0, test_env_js_1.createTestTempDir)('pi-dish-plstore-');
    const prevHome = process.env.HOME;
    process.env.HOME = home;
    (0, plan_limits_js_1.resetPlanLimitsForTests)();
    try {
        const t0 = NOW - 12 * HOUR;
        const slots = {};
        const samples = [];
        for (let i = 0; i <= 6; i++) {
            const t = t0 + i * HOUR;
            samples.push(makeSample({ limitId: 'anthropic:7d:fable', label: 'Claude 7 Day (Fable)', t, u: 0.04 * i }));
            if (i > 0)
                slots[(0, plan_limits_js_1.utcSlotKey)(t - 30 * 60_000)] = { cost: 24, calls: 2 };
        }
        assert.equal((0, plan_limits_js_1.recordPlanLimitSamples)(samples, NOW), 7);
        assert.equal((0, plan_limits_js_1.recordPlanLimitSamples)([samples[0]], NOW), 0, 'duplicate within 60s is ignored');
        (0, plan_limits_js_1.flushPlanLimits)();
        (0, plan_limits_js_1.resetPlanLimitsForTests)();
        const reloaded = (0, plan_limits_js_1.getStoredPlanLimitSamples)(NOW);
        assert.equal(reloaded.length, 7);
        const slice = makeSlice([{
                id: 's-fable', name: 'Fable run', harnessId: 'omp', isBot: false,
                models: [{ provider: 'anthropic', model: 'claude-fable-1', slots }],
            }]);
        const report = (0, plan_limits_js_1.computePlanLimits)({ slices: [slice], samples: reloaded, now: NOW, persistRates: true });
        assert.equal(report.windows.length, 1);
        assert.equal(report.windows[0].calibration.status, 'calibrated');
        assert.ok(Math.abs((report.windows[0].calibration.usdPerPercent ?? 0) - 6) < 0.5);
        (0, plan_limits_js_1.resetPlanLimitsForTests)();
        assert.equal((0, plan_limits_js_1.getCachedPlanLimitRates)()[0]?.limitId, 'anthropic:7d:fable', 'persisted rates survive restart');
    }
    finally {
        (0, plan_limits_js_1.resetPlanLimitsForTests)();
        if (prevHome === undefined)
            delete process.env.HOME;
        else
            process.env.HOME = prevHome;
    }
});
test('session stats helper estimates total, current-week, per-turn, and handover fractions', () => {
    const sessionEst = (0, plan_limits_js_1.estimateSessionPlanLimits)([{ provider: 'claude-code', model: 'claude-opus-5-5', totalCostUsd: 25, currentWeekCostUsd: 10, handoverCostUsd: 2.5 }], 10, [{ account: 'default', provider: 'anthropic', limitId: 'anthropic:7d', label: 'Claude 7 Day', fractionPerUsd: 0.001, usdPerPercent: 10, intervals: 12, totalDelta: 0.5, resetsAt: RESET, usedFraction: 0.31, calibrated: true }]);
    assert.ok(sessionEst);
    assert.ok(Math.abs((sessionEst[0].estimatedFraction ?? 0) - 0.025) < 1e-9);
    assert.ok(Math.abs((sessionEst[0].currentWeekFraction ?? 0) - 0.010) < 1e-9);
    assert.ok(Math.abs((sessionEst[0].handoverFraction ?? 0) - 0.0025) < 1e-9);
    assert.ok(Math.abs((sessionEst[0].avgTurnFraction ?? 0) - 0.0025) < 1e-9);
});
const codex = (overrides) => makeSample({ provider: 'openai-codex', limitId: 'openai-codex:primary', label: '7 days', ...overrides });
test('a learning reset leaves earlier meter ticks and spend out of the fit but keeps the epoch', () => {
    const t0 = NOW - 20 * HOUR;
    const since = t0 + 6.5 * HOUR;
    const samples = Array.from({ length: 13 }, (_, i) => codex({ t: t0 + i * HOUR, u: 0.04 * i }));
    // Before the plan change one percent cost $30; after it, $10.
    const spend = (from, to) => (to - from) / HOUR * (to <= since ? 120 : 40);
    const before = (0, plan_limits_js_1.calibrateLimit)(samples, spend, { sliding: false, now: NOW });
    assert.equal(before.calibration.intervals, 12);
    assert.equal(before.calibration.resetAt, undefined);
    assert.ok((before.calibration.usdPerPercent ?? 0) > 20, 'old budget dominates without a reset');
    const fromMs = [];
    const after = (0, plan_limits_js_1.calibrateLimit)(samples, (from, to) => { fromMs.push(from); return spend(from, to); }, { sliding: false, now: NOW, since });
    assert.equal(after.calibration.intervals, 5, 'only intervals anchored at or after the reset are fitted');
    assert.ok(fromMs.every(t => t >= since), 'no spend before the reset is queried');
    assert.equal(after.calibration.status, 'calibrated');
    assert.ok(Math.abs((after.calibration.usdPerPercent ?? 0) - 10) < 0.5);
    assert.equal(after.calibration.resetAt, since);
    assert.equal(after.currentEpochStart, before.currentEpochStart, 'epoch tracking still sees every tick');
    const fresh = (0, plan_limits_js_1.calibrateLimit)(samples, spend, { sliding: false, now: NOW, since: t0 + 8.5 * HOUR });
    assert.equal(fresh.calibration.status, 'learning', 'too few post-reset intervals relearn from scratch');
    assert.equal(fresh.calibration.intervals, 3);
});
test('resetPlanLimitLearning persists a marker across restarts, keeps samples, and relearns only that group', () => {
    const home = (0, test_env_js_1.createTestTempDir)('pi-dish-plreset-');
    const prevHome = process.env.HOME;
    process.env.HOME = home;
    (0, plan_limits_js_1.resetPlanLimitsForTests)();
    try {
        const t0 = NOW - 20 * HOUR;
        const resetAt = t0 + 6.5 * HOUR;
        const codexSlots = {};
        const claudeSlots = {};
        const before = [];
        for (let i = 0; i <= 6; i++) {
            const t = t0 + i * HOUR;
            before.push(codex({ t, u: 0.04 * i }), makeSample({ t, u: 0.04 * i }));
            if (i > 0) {
                codexSlots[(0, plan_limits_js_1.utcSlotKey)(t - 30 * 60_000)] = { cost: 120, calls: 2 };
                claudeSlots[(0, plan_limits_js_1.utcSlotKey)(t - 30 * 60_000)] = { cost: 40, calls: 2 };
            }
        }
        (0, plan_limits_js_1.recordPlanLimitSamples)(before, resetAt);
        const slice = () => makeSlice([
            { id: 's-codex', name: 'Codex', harnessId: 'omp', isBot: false, models: [{ provider: 'openai-codex', model: 'gpt-6.3-astra', slots: codexSlots }] },
            { id: 's-claude', name: 'Claude', harnessId: 'omp', isBot: false, models: [{ provider: 'anthropic', model: 'claude-opus-5-5', slots: claudeSlots }] },
        ]);
        const learned = (0, plan_limits_js_1.computePlanLimits)({ slices: [slice()], samples: (0, plan_limits_js_1.getStoredPlanLimitSamples)(resetAt), now: resetAt, persistRates: true, resets: (0, plan_limits_js_1.getPlanLimitResets)() });
        assert.deepEqual(learned.windows.map(w => w.calibration.status), ['calibrated', 'calibrated']);
        (0, plan_limits_js_1.resetPlanLimitLearning)({ account: plan_limits_js_1.DEFAULT_ACCOUNT, provider: 'openai-codex', limitId: 'openai-codex:primary' }, resetAt - 1000);
        const marker = (0, plan_limits_js_1.resetPlanLimitLearning)({ account: plan_limits_js_1.DEFAULT_ACCOUNT, provider: 'openai-codex', limitId: null }, resetAt);
        assert.deepEqual((0, plan_limits_js_1.getPlanLimitResets)(), [marker], 'a group reset supersedes its limit markers');
        const cached = (0, plan_limits_js_1.getCachedPlanLimitRates)();
        assert.equal(cached.find(r => r.provider === 'openai-codex')?.calibrated, false, 'session estimates stop using the old factor at once');
        assert.equal(cached.find(r => r.provider === 'anthropic')?.calibrated, true, 'other groups keep learning');
        (0, plan_limits_js_1.flushPlanLimits)();
        (0, plan_limits_js_1.resetPlanLimitsForTests)(); // restart
        assert.deepEqual((0, plan_limits_js_1.getPlanLimitResets)(), [marker], 'the marker survives a restart');
        assert.equal((0, plan_limits_js_1.getCachedPlanLimitRates)().find(r => r.provider === 'openai-codex')?.calibrated, false);
        assert.equal((0, plan_limits_js_1.getStoredPlanLimitSamples)(resetAt).length, 14, 'no sample is deleted');
        const report = (0, plan_limits_js_1.computePlanLimits)({ slices: [slice()], samples: (0, plan_limits_js_1.getStoredPlanLimitSamples)(resetAt), now: resetAt, resets: (0, plan_limits_js_1.getPlanLimitResets)() });
        const codexWin = report.windows.find(w => w.provider === 'openai-codex');
        assert.equal(codexWin.calibration.status, 'learning');
        assert.equal(codexWin.calibration.intervals, 0);
        assert.equal(codexWin.calibration.resetAt, resetAt);
        assert.ok(Math.abs(codexWin.usedFraction - 0.24) < 1e-9, 'the current bar still shows the meter');
        assert.equal(report.windows.find(w => w.provider === 'anthropic').calibration.status, 'calibrated');
        // New ticks after the reset relearn the new budget ($10 / 1%).
        const after = [];
        for (let i = 7; i <= 13; i++) {
            const t = t0 + i * HOUR;
            after.push(codex({ t, u: 0.04 * i }));
            codexSlots[(0, plan_limits_js_1.utcSlotKey)(t - 30 * 60_000)] = { cost: 40, calls: 2 };
        }
        (0, plan_limits_js_1.recordPlanLimitSamples)(after, NOW);
        const relearned = (0, plan_limits_js_1.computePlanLimits)({ slices: [slice()], samples: (0, plan_limits_js_1.getStoredPlanLimitSamples)(NOW), now: NOW, resets: (0, plan_limits_js_1.getPlanLimitResets)() });
        const cal = relearned.windows.find(w => w.provider === 'openai-codex').calibration;
        assert.equal(cal.status, 'calibrated');
        assert.ok(Math.abs((cal.usdPerPercent ?? 0) - 10) < 0.5, `relearned $${cal.usdPerPercent}/1%`);
    }
    finally {
        (0, plan_limits_js_1.resetPlanLimitsForTests)();
        if (prevHome === undefined)
            delete process.env.HOME;
        else
            process.env.HOME = prevHome;
    }
});
test('reset markers older than the sample horizon expire at load and in the fit', () => {
    const home = (0, test_env_js_1.createTestTempDir)('pi-dish-plreset-old-');
    const prevHome = process.env.HOME;
    process.env.HOME = home;
    (0, plan_limits_js_1.resetPlanLimitsForTests)();
    try {
        const expired = { account: plan_limits_js_1.DEFAULT_ACCOUNT, provider: 'openai-codex', limitId: null, at: NOW - plan_limits_js_1.SAMPLE_MAX_AGE_MS - HOUR };
        const live = { ...expired, at: NOW - 2 * DAY };
        const key = { account: plan_limits_js_1.DEFAULT_ACCOUNT, provider: 'openai-codex', limitId: 'openai-codex:primary' };
        assert.equal((0, plan_limits_js_1.planLimitResetCutoff)([expired], key, NOW), 0);
        assert.equal((0, plan_limits_js_1.planLimitResetCutoff)([expired, live], key, NOW), live.at);
        const report = (0, plan_limits_js_1.computePlanLimits)({ slices: [], samples: [codex({ t: NOW - HOUR, u: 0.2 })], now: NOW, resets: [expired] });
        assert.equal(report.windows[0].calibration.resetAt, undefined, 'an expired marker no longer shows "· reset <date>"');
        const dish = path.join(home, '.pi', 'dish');
        fs.mkdirSync(dish, { recursive: true });
        const oldAt = Date.now() - plan_limits_js_1.SAMPLE_MAX_AGE_MS - HOUR, freshAt = Date.now() - HOUR;
        fs.writeFileSync(path.join(dish, 'plan-limits-resets.json'), JSON.stringify({ version: 1, resets: [{ ...expired, at: oldAt }, { ...live, at: freshAt }] }));
        assert.deepEqual((0, plan_limits_js_1.getPlanLimitResets)().map(r => r.at), [freshAt], 'expired markers are dropped on load');
    }
    finally {
        (0, plan_limits_js_1.resetPlanLimitsForTests)();
        if (prevHome === undefined)
            delete process.env.HOME;
        else
            process.env.HOME = prevHome;
    }
});
test('assistant turns record their served tier; reported-only Fast/Ultrafast cost is unpriced', () => {
    const none = null;
    assert.equal(SF.assistantPlanTier({ serviceTier: 'priority' }, 'openai-codex', none), 'fast');
    assert.equal(SF.assistantPlanTier({ serviceTier: 'ultrafast' }, 'openai-codex', none), 'ultrafast');
    assert.equal(SF.assistantPlanTier({ serviceTier: 'default' }, 'openai-codex', { openai: 'priority' }), 'normal', 'the served tier outranks the requested /fast setting');
    assert.equal(SF.assistantPlanTier({}, 'openai-codex', { openai: 'ultrafast' }), 'ultrafast', 'older entries use /fast continuity');
    assert.equal(SF.assistantPlanTier({}, 'anthropic', { anthropic: 'ultrafast' }), 'normal', 'ultrafast is OpenAI-only');
    assert.equal(SF.assistantPlanTier({}, 'openai-codex', { anthropic: 'priority' }), 'normal');
    assert.equal(SF.assistantPlanTier({}, 'openai-codex', none), 'normal', 'unknown is normal');
    const ts = NOW - HOUR;
    const turn = (serviceTier, total) => ({
        type: 'message', timestamp: new Date(ts).toISOString(),
        message: { role: 'assistant', provider: 'openai-codex', model: 'gpt-6.3-astra', content: [], ...(serviceTier ? { serviceTier } : {}),
            usage: { input: 1000, output: 10, cost: { input: total, output: 0, cacheRead: 0, cacheWrite: 0, total } } },
    });
    const content = [
        turn('default', 1), turn('priority', 2),
        { type: 'service_tier_change', timestamp: new Date(ts).toISOString(), serviceTier: { openai: 'ultrafast' } },
        turn(undefined, 4),
    ].map(e => JSON.stringify(e)).join('\n') + '\n';
    const usage = SF.buildIndexedUsageFromContent(content);
    // No estimator: the normal turn keeps its reported cost, while a Fast/Ultrafast reported cost already carries the
    // harness multiplier, so those turns are unpriced rather than scaled again.
    assert.deepEqual(usage.models['openai-codex/gpt-6.3-astra'].slots?.[(0, plan_limits_js_1.utcSlotKey)(ts)], { cost: 1, calls: 3, unpricedCalls: 2 });
    // A normal-tier subscription turn with an unknown model and only a zero reported total is unpriced, not free.
    const zeroTotal = SF.buildIndexedUsageFromContent(JSON.stringify({
        type: 'message', timestamp: new Date(ts).toISOString(),
        message: { role: 'assistant', provider: 'openai-codex', model: 'gpt-9-nova', content: [], usage: { input: 1000, output: 10, cost: { total: 0 } } },
    }) + '\n');
    assert.deepEqual(zeroTotal.models['openai-codex/gpt-9-nova'].slots?.[(0, plan_limits_js_1.utcSlotKey)(ts)], { cost: 0, calls: 1, unpricedCalls: 1 });
});
test('Fast spend is converted to quota-equivalent $, so mixing it in leaves the normal-mode $/% unchanged', () => {
    // True normal budget $10 per 1%; Codex Fast on gpt-6.3-astra draws 2x the allowance per standard $.
    const t0 = NOW - 10 * HOUR;
    const run = (fastPerInterval, fastModel = 'gpt-6.3-astra') => {
        const samples = [];
        const normalSlots = {};
        const fastSlots = {};
        let u = 0.1;
        samples.push(codex({ t: t0, u }));
        fastPerInterval.forEach((fast, i) => {
            const normal = 30 + 7 * i;
            const slot = (0, plan_limits_js_1.utcSlotKey)(t0 + i * HOUR + 15 * 60_000);
            normalSlots[slot] = { cost: normal, calls: 3 };
            if (fast > 0)
                fastSlots[slot] = { cost: fast, calls: 2, fastCost: fast };
            u += (normal + 2 * fast) / 1000;
            samples.push(codex({ t: t0 + (i + 1) * HOUR, u }));
        });
        const slice = makeSlice([
            { id: 'normal', name: 'Normal', harnessId: 'omp', isBot: false, models: [{ provider: 'openai-codex', model: 'gpt-6.3-astra', slots: normalSlots }] },
            ...(Object.keys(fastSlots).length ? [{ id: 'fast', name: 'Fast', harnessId: 'omp', isBot: false, models: [{ provider: 'openai-codex', model: fastModel, slots: fastSlots }] }] : []),
        ]);
        return (0, plan_limits_js_1.computePlanLimits)({ slices: [slice], samples, now: NOW, calibrate: true }).windows[0];
    };
    const normalOnly = run([0, 0, 0, 0, 0, 0, 0, 0]);
    assert.equal(normalOnly.calibration.status, 'calibrated');
    assert.ok(Math.abs((normalOnly.calibration.usdPerPercent ?? 0) - 10) < 1e-9);
    assert.equal(normalOnly.fastSpendUsd, 0);
    assert.equal(normalOnly.fastUsdPerPercent, null);
    assert.equal(normalOnly.rows[0].fastSpendUsd, undefined);
    const mixed = run([0, 40, 5, 0, 80, 12, 0, 25]);
    assert.equal(mixed.calibration.intervals, normalOnly.calibration.intervals);
    assert.ok(Math.abs((mixed.calibration.usdPerPercent ?? 0) - 10) < 1e-9, `normal $/% must match normal-only data (got ${mixed.calibration.usdPerPercent})`);
    assert.ok(Math.abs((mixed.fastUsdPerPercent ?? 0) - 5) < 1e-9, 'Fast buys half the standard $ per 1%');
    assert.equal(mixed.fastSpendUsd, 162);
    const fastRow = mixed.rows.find(r => r.id === 'fast');
    const normalRow = mixed.rows.find(r => r.id === 'normal');
    assert.equal(fastRow.fastSpendUsd, 162);
    assert.equal(fastRow.spendUsd, 162, 'spend stays at the standard rate');
    assert.ok(Math.abs((fastRow.estFraction ?? 0) - 0.324) < 1e-9, 'its share of the meter counts 2x');
    assert.ok(Math.abs((normalRow.estFraction ?? 0) - normalRow.spendUsd / 1000) < 1e-9);
    // A Fast model with no documented multiplier: those intervals are left out rather than skewing the fit.
    const unknown = run([0, 40, 5, 0, 80, 12, 0, 25], 'gpt-9-nova');
    assert.equal(unknown.calibration.intervals, 3);
    assert.equal(unknown.calibration.status, 'learning', 'three clean intervals are not enough to calibrate');
    const unknownMore = run([0, 0, 0, 0, 0, 0, 40, 25], 'gpt-9-nova');
    assert.equal(unknownMore.calibration.intervals, 6);
    assert.ok(Math.abs((unknownMore.calibration.usdPerPercent ?? 0) - 10) < 1e-9);
    assert.equal(unknownMore.fastUsdPerPercent, null, 'no Fast $/% without a multiplier');
    assert.equal(unknownMore.rows.find(r => r.id === 'fast').fastSpendUsd, 65);
});
test('Fast spend crosses peers and the session estimate at its allowance multiplier', () => {
    const slot = (0, plan_limits_js_1.utcSlotKey)(NOW - HOUR);
    const peer = (0, plan_limits_js_1.sanitizeHostPlanLimitSlice)({ sessions: [{ id: 's', models: [
                    { provider: 'openai-codex', model: 'gpt-6.1-sol', slots: { [slot]: { cost: 10, calls: 1, fastCost: 4, ultrafastCost: 2 } } },
                    { provider: 'openai-codex', model: 'gpt-6.2-sol', slots: { [slot]: { cost: 1, calls: 1, fastCost: 3 } } },
                ] }] }, { hostId: 'peer', hostLabel: 'Peer', now: NOW });
    assert.deepEqual(peer?.sessions[0].models.map(m => m.slots[slot]), [{ cost: 10, calls: 1, fastCost: 4, ultrafastCost: 2 }]);
    const rate = { account: 'default', provider: 'openai-codex', limitId: 'openai-codex:primary', label: '7 days', fractionPerUsd: 0.001, usdPerPercent: 10, intervals: 8, totalDelta: 0.5, resetsAt: RESET, usedFraction: 0.9, windowStart: NOW - DAY, calibrated: true };
    const est = (0, plan_limits_js_1.estimateSessionPlanLimits)([{ provider: 'openai-codex', model: 'gpt-6.1-sol', totalCostUsd: 30, currentWeekCostUsd: 30, handoverCostUsd: 0, slots: peer.sessions[0].models[0].slots }], 1, [rate], NOW);
    // 4 normal + 4 Fast x2.5 + 2 Ultrafast x8 = 30 quota-equivalent $.
    assert.ok(Math.abs((est?.[0].currentWeekFraction ?? 0) - 0.030) < 1e-9);
    assert.ok(Math.abs((est?.[0].estimatedFraction ?? 0) - 0.030) < 1e-9);
});
test('zero-cost OMP Fast Astra turns are priced at the standard rate; unpriced turns stay out of the fit', () => {
    const home = (0, test_env_js_1.createTestTempDir)('pi-dish-plfast-');
    const prevHome = process.env.HOME;
    process.env.HOME = home;
    (0, harness_pricing_js_1.resetForTests)();
    try {
        const ts = NOW - HOUR;
        // OMP writes Codex plan turns with an all-zero cost; Astra 6.3 is zero-rated in its catalog too.
        const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
        const turn = (model, serviceTier, usage) => JSON.stringify({
            type: 'message', timestamp: new Date(ts).toISOString(),
            message: { role: 'assistant', provider: 'openai-codex', model, serviceTier, content: [], usage },
        });
        const content = [
            turn('gpt-6.3-astra', 'priority', { input: 100_000, output: 10_000, cacheRead: 1_000_000, cacheWrite: 0, cost: zero }),
            turn('gpt-6.3-astra', 'default', { input: 50_000, output: 0, cacheRead: 0, cacheWrite: 0, cost: zero }),
            turn('gpt-9-nova', 'default', { input: 1000, output: 10, cacheRead: 0, cacheWrite: 0, cost: zero }),
            // A Fast turn priced only by OMP's reported cost already carries OMP's multiplier: unknown, not counted twice.
            turn('gpt-9-nova', 'priority', { input: 1000, output: 10, cacheRead: 0, cacheWrite: 0, cost: { ...zero, input: 5, total: 5 } }),
        ].join('\n') + '\n';
        const candidate = { harnessId: 'omp', profileId: 'omp-v1', profileVersion: 1 };
        const usage = SF.buildIndexedUsageFromContent(content, candidate);
        const slot = (0, plan_limits_js_1.utcSlotKey)(ts);
        // $8/M input, $40/M output, $0.40/M cached: 0.8 + 0.4 + 0.4 Fast, then 0.4 normal.
        const astra = usage.models['openai-codex/gpt-6.3-astra'].slots[slot];
        assert.ok(Math.abs(astra.cost - 2) < 1e-9 && Math.abs((astra.fastCost ?? 0) - 1.6) < 1e-9, JSON.stringify(astra));
        assert.equal(astra.unpricedCalls, undefined);
        assert.deepEqual(usage.models['openai-codex/gpt-9-nova'].slots[slot], { cost: 0, calls: 2, unpricedCalls: 2 });
        const astraQuota = (0, plan_limits_js_1.quotaSpend)('openai-codex', 'gpt-6.3-astra', (0, plan_limits_js_1.sumSlotsInRange)(usage.models['openai-codex/gpt-6.3-astra'].slots, ts - HOUR, ts + HOUR));
        assert.ok(astraQuota.known && Math.abs(astraQuota.usd - 3.6) < 1e-9, 'Fast Astra counts 2x toward the allowance');
        const file = path.join(home, 'astra.jsonl');
        fs.writeFileSync(file, content);
        const spends = SF.getSessionStats({ ...candidate, file }).planModelSpends ?? [];
        const astraSpend = spends.find(m => m.model === 'gpt-6.3-astra');
        assert.ok(Math.abs(astraSpend.totalCostUsd - 2) < 1e-9 && Math.abs(astraSpend.fastCostUsd - 1.6) < 1e-9);
        assert.equal(spends.find(m => m.model === 'gpt-9-nova').slots[slot].unpricedCalls, 2);
    }
    finally {
        (0, harness_pricing_js_1.resetForTests)();
        if (prevHome === undefined)
            delete process.env.HOME;
        else
            process.env.HOME = prevHome;
    }
    // An interval holding an unpriced turn is excluded from the fit instead of being read as free.
    const t0 = NOW - 8 * HOUR;
    const samples = [];
    const slots = {};
    for (let i = 0; i <= 7; i++) {
        samples.push(codex({ t: t0 + i * HOUR, u: 0.1 + 0.04 * i }));
        if (i < 7)
            slots[(0, plan_limits_js_1.utcSlotKey)(t0 + i * HOUR + 15 * 60_000)] = { cost: 40, calls: 2, ...(i === 3 ? { unpricedCalls: 1 } : {}) };
    }
    const win = (0, plan_limits_js_1.computePlanLimits)({ slices: [makeSlice([{ id: 's', name: 'S', harnessId: 'omp', isBot: false, models: [{ provider: 'openai-codex', model: 'gpt-6.3-astra', slots }] }])], samples, now: NOW }).windows[0];
    assert.equal(win.calibration.intervals, 6);
    assert.ok(Math.abs((win.calibration.usdPerPercent ?? 0) - 10) < 1e-9);
});
