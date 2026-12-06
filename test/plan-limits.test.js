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
const HOUR = 3_600_000;
const DAY = 86_400_000;
const NOW = Date.parse('2026-12-06T20:00:00.000Z');
const RESET = Date.parse('2026-12-13T01:00:00.000Z');
function makeSlice(sessions, overrides = {}) {
    return {
        hostId: 'beelink', hostLabel: 'Beelink', generatedAt: NOW, working: false, indexing: false,
        sessions, samples: [], ...overrides,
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
    // 2) Antigravity sliding window ignores long decayed intervals and calibrates on <=15m bursts
    const agyStart = NOW - 5 * HOUR;
    const agySamples = [];
    const agySpends = new Map();
    // One long decayed interval (60m, u drops from 0.25 -> 0.24) must NOT break calibration or count
    agySamples.push(makeSample({ provider: 'google-antigravity', limitId: 'gemini-weekly', label: '7 days', t: agyStart, u: 0.25 }));
    agySamples.push(makeSample({ provider: 'google-antigravity', limitId: 'gemini-weekly', label: '7 days', t: agyStart + HOUR, u: 0.24 }));
    // 5 crisp 10-min bursts (+0.005 each, $2.50 spend -> B = $500)
    for (let i = 0; i < 5; i++) {
        const a = agyStart + (2 + i * 0.5) * HOUR;
        const b = a + 10 * 60_000;
        const base = 0.20 + i * 0.005;
        agySamples.push(makeSample({ provider: 'google-antigravity', limitId: 'gemini-weekly', label: '7 days', t: a, u: base }));
        agySamples.push(makeSample({ provider: 'google-antigravity', limitId: 'gemini-weekly', label: '7 days', t: b, u: base + 0.005 }));
        agySpends.set(b, 2.5);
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
test('bot rollover drafts fold into bot usage without polluting transcript, and /fork skips pre-header copies', () => {
    const dir = (0, test_env_js_1.createTestTempDir)('pi-dish-plan-');
    const mirrorFile = path.join(dir, 'bot.jsonl');
    const mirror = new bot_mirror_js_1.BotMirror(mirrorFile, { id: 'b1', cwd: '/work', name: 'Helper' });
    mirror.appendMessage(10, {
        role: 'assistant', provider: 'claude-code', model: 'claude-opus-5-5', timestamp: NOW - 2 * HOUR,
        content: [{ type: 'text', text: 'Done.' }],
        usage: { input: 1000, output: 200, cacheRead: 10_000, cacheWrite: 0, cost: { input: 0.01, output: 0.02, cacheRead: 0.01, cacheWrite: 0, total: 1.0 } },
    });
    mirror.appendRolloverDraft(10, {
        outcome: 'not-rolled-over', provider: 'claude-code', model: 'claude-opus-5-5',
        usage: { input: 500, output: 100, cacheRead: 50_000, cacheWrite: 0, cost: { input: 0.01, output: 0.01, cacheRead: 0.08, cacheWrite: 0, total: 0.25 } },
        rateLimit: { unifiedWindows: { seven_day: { utilization: 0.32, resetsAt: Math.round(RESET / 1000) } } },
    }, NOW - HOUR);
    // Reload mirror: lastEntryId must stay 10 (not perturbed by draft entry id)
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
    // /fork child skips copied ancestor messages predating header.timestamp
    const forkFile = path.join(dir, 'fork.jsonl');
    const forkTime = NOW - HOUR;
    const forkEntries = [
        { type: 'session', version: 3, id: 'fork-1', cwd: '/work', parentSession: '/sessions/parent.jsonl', timestamp: new Date(forkTime).toISOString() },
        { type: 'message', id: 'old', timestamp: new Date(forkTime - 10 * 60_000).toISOString(), message: { role: 'assistant', provider: 'anthropic', model: 'claude-opus-5-5', content: [], usage: { input: 10, output: 10, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 5.0 } } } },
        { type: 'message', id: 'new', timestamp: new Date(forkTime + 5 * 60_000).toISOString(), message: { role: 'assistant', provider: 'anthropic', model: 'claude-opus-5-5', content: [], usage: { input: 10, output: 10, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 1.5 } } } },
    ];
    fs.writeFileSync(forkFile, forkEntries.map(e => JSON.stringify(e)).join('\n') + '\n');
    const forkUsage = SF.buildIndexedUsageFromContent(fs.readFileSync(forkFile, 'utf8'));
    assert.equal(forkUsage.total.calls, 1, 'pre-fork copied message is not double-counted');
    assert.ok(Math.abs(forkUsage.total.costs.total - 1.5) < 1e-6);
    assert.equal(SF.getSessionStats(forkFile).assistantMessages, 1);
});
test('runHarnessJsonCommand SIGKILLs a subprocess that traps SIGTERM', async () => {
    const dir = (0, test_env_js_1.createTestTempDir)('pi-dish-sigkill-');
    const pidFile = path.join(dir, 'child.pid');
    const script = path.join(dir, 'stubborn.js');
    fs.writeFileSync(script, `
    const fs = require('fs');
    fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
    process.on('SIGTERM', () => {});
    setInterval(() => {}, 1000);
  `);
    const omp = (0, harnesses_js_1.getHarness)('omp');
    const prev = process.env.PI_DISH_OMP_COMMAND;
    process.env.PI_DISH_OMP_COMMAND = `"${process.execPath}" "${script}"`;
    try {
        const start = Date.now();
        await assert.rejects((0, harness_feature_commands_js_1.runHarnessJsonCommand)(omp, [], { timeoutMs: 120, killGraceMs: 120 }), /timed out|killed|SIGTERM|SIGKILL/i);
        assert.ok(Date.now() - start < 2000, 'hard deadline settled quickly');
        await new Promise(r => setTimeout(r, 80));
        const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
        assert.throws(() => process.kill(pid, 0), 'stubborn child was SIGKILLed');
    }
    finally {
        if (prev === undefined)
            delete process.env.PI_DISH_OMP_COMMAND;
        else
            process.env.PI_DISH_OMP_COMMAND = prev;
    }
});
test('background poller polls only while a session is working, never overlaps, and skips fresh providers', async () => {
    const home = (0, test_env_js_1.createTestTempDir)('pi-dish-poll-');
    const prevHome = process.env.HOME;
    process.env.HOME = home;
    (0, plan_limits_js_1.resetPlanLimitsForTests)();
    try {
        let localWorking = false, remoteWorking = false, pollCalls = 0;
        let releasePoll = null;
        const poller = (0, plan_limits_js_1.createPlanLimitsPoller)({
            intervalMs: 60_000,
            hasLocalWorking: () => localWorking,
            collectRemoteSlices: async () => ({
                slices: [makeSlice([], { working: remoteWorking, samples: [makeSample({ t: NOW - 2 * 60_000, u: 0.31 })] })],
                allOnline: true,
            }),
            buildLocalSlice: () => makeSlice([]),
            pollUsageHarnesses: async (stale) => {
                pollCalls++;
                assert.equal(stale.has('anthropic'), false, 'fresh peer sample skips redundant anthropic CLI poll');
                assert.equal(stale.has('openai-codex'), true);
                await new Promise(resolve => { releasePoll = resolve; });
                return [makeSample({ provider: 'openai-codex', limitId: 'openai-codex:primary', label: '7 days', t: NOW, u: 0.86 })];
            },
            now: () => NOW,
        });
        assert.equal(await poller.tick(), false, 'idle fleet triggers zero polls');
        assert.equal(pollCalls, 0);
        remoteWorking = true;
        const first = poller.tick();
        await new Promise(r => setImmediate(r));
        assert.equal(poller.isRunning(), true);
        assert.equal(await poller.tick(), false, 'overlapping tick is ignored while in-flight');
        releasePoll();
        assert.equal(await first, true);
        assert.equal(pollCalls, 1);
        (0, plan_limits_js_1.flushPlanLimits)();
        assert.ok((0, plan_limits_js_1.getStoredPlanLimitSamples)(NOW).some(s => s.limitId === 'openai-codex:primary'));
        poller.stop();
    }
    finally {
        (0, plan_limits_js_1.resetPlanLimitsForTests)();
        if (prevHome === undefined)
            delete process.env.HOME;
        else
            process.env.HOME = prevHome;
    }
});
test('GET /api/plan-limits never wakes sleeping deploy:true remotes and tolerates older 404 peers', async () => {
    const home = (0, test_env_js_1.createTestTempDir)('pi-dish-hub-');
    const dish = path.join(home, '.pi', 'dish');
    fs.mkdirSync(dish, { recursive: true });
    const sshLog = path.join(home, 'ssh.log');
    const fakeSsh = path.join(home, 'bin', 'ssh');
    fs.mkdirSync(path.dirname(fakeSsh), { recursive: true });
    fs.writeFileSync(fakeSsh, `#!/bin/sh\necho "$@" >> ${JSON.stringify(sshLog)}\nexit 1\n`, { mode: 0o755 });
    // Fake older peer server returning 404 on /api/plan-limits/host-slice
    const oldPeer = http.createServer((_req, res) => { res.statusCode = 404; res.end('Not found'); });
    await new Promise(resolve => oldPeer.listen(0, '127.0.0.1', resolve));
    const peerPort = oldPeer.address().port;
    fs.writeFileSync(path.join(dish, 'settings.json'), JSON.stringify({
        remotes: [
            { name: 'phone', sshDest: 'phone.invalid', deploy: true },
            { name: 'oldpeer', url: `http://127.0.0.1:${peerPort}` },
        ],
    }));
    const prevHome = process.env.HOME;
    const prevPath = process.env.PATH;
    process.env.HOME = home;
    process.env.PATH = `${path.dirname(fakeSsh)}:${prevPath || ''}`;
    (0, plan_limits_js_1.resetPlanLimitsForTests)();
    try {
        assert.equal(remoteHosts.isAwake('phone'), false, 'closed deploy:true forward is sleeping');
        const handlers = (0, feature_handlers_js_1.createFeatureHandlers)({
            catalog: { getActiveSessions: () => [] },
            ownership: {},
            findSessionSource: () => null,
            applicationRoot: process.cwd(),
            piSettingsFile: path.join(home, '.pi', 'agent', 'settings.json'),
            privateUnlocked: () => false,
        });
        let payload;
        await handlers.planLimits({ query: {}, headers: {} }, { json: (body) => { payload = body; } }, () => { });
        assert.equal(fs.existsSync(sshLog), false, 'sleeping deploy:true SSH satellite was never dialed');
        const report = payload;
        assert.deepEqual(report.unattributedHosts, [
            { hostId: 'oldpeer', label: 'oldpeer', reason: 'unsupported' },
            { hostId: 'phone', label: 'phone', reason: 'sleeping' },
        ]);
    }
    finally {
        oldPeer.close();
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
