// Generated test/tool from test/browser-usage-view.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const browser_vm_js_1 = require("./browser-vm.js");
const test_types_js_1 = require("./test-types.js");
const test = require("node:test");
const assert = require("node:assert/strict");
const timers = new Map();
let nextTimer = 0;
const context = (0, browser_vm_js_1.loadSharedHelpers)((0, browser_vm_js_1.browserSandbox)({ setTimeout: (fn) => { timers.set(++nextTimer, fn); return nextTimer; }, clearTimeout: (id) => timers.delete(id) }));
const { decodeUsageSummary, decodeUsageLimits, decodePlanLimits, estimateSessionPlanLimitsFromRates, formatCostPlanLimits, decodeCacheLifetimes, cacheLifetimeStatus, cacheLifetimesHtml, formatGap } = context.PiDishBrowser;
const plain = (value) => JSON.parse(JSON.stringify(value));
test('usage decoding preserves unavailable prices and qualifies even a single answering host', () => {
    const data = decodeUsageSummary({ totals: { calls: 2, tokens: { input: 50, output: 'wrong' }, costs: { input: 0.2, total: null }, costUnavailable: { total: 1 } }, groups: { sessions: [null, { id: 7 }, { id: 'same', host: 'forged', name: 'Name' }], workspaces: [{ key: '/project' }] } }, { hostId: 'peer', label: 'Peer' });
    const totals = (0, test_types_js_1.present)(data.totals), costs = (0, test_types_js_1.present)(totals.costs), tokens = (0, test_types_js_1.present)(totals.tokens);
    assert.equal(costs.total, null);
    assert.equal(costs.input, 0.2);
    assert.equal(tokens.input, 50);
    assert.equal(tokens.output, 0);
    assert.equal((0, test_types_js_1.present)(totals.costUnavailable).total, 1);
    const groups = (0, test_types_js_1.present)(data.groups), sessions = (0, test_types_js_1.present)(groups.sessions), workspaces = (0, test_types_js_1.present)(groups.workspaces);
    assert.equal(sessions.length, 1);
    assert.equal((0, test_types_js_1.present)(sessions[0]).host, 'peer');
    assert.equal((0, test_types_js_1.present)(workspaces[0]).hostLabel, 'Peer');
    assert.throws(() => decodeUsageSummary(null, { hostId: null, label: 'Self' }), /Invalid usage summary/);
});
test('bot usage decodes per host and merges exact totals across hosts; older servers send none', () => {
    const bot = (id, cost) => ({ id, name: 'Bot ' + id, calls: 1, costs: { total: cost }, models: [{ ref: 'p/opus', provider: 'p', model: 'opus', calls: 1, costs: { total: cost } }, { ref: 7 }] });
    // Each host's totals cover bots its listed rows leave out: 30 rows from a host with 31 bots, say.
    const host = (id, rows, extra) => ({
        groups: { bots: Array.from({ length: rows }, (_, i) => bot(`${id}${i}`, 1)) },
        botTotals: { calls: rows + extra, botCount: rows + extra, costs: { total: rows + extra }, models: [{ ref: 'p/opus', provider: 'p', model: 'opus', calls: rows + extra, costs: { total: rows + extra } }] },
    });
    const hub = decodeUsageSummary({ ...host('a', 1, 0), groups: { bots: [bot('a0', 1), { name: 'no id' }] } }, { hostId: 'hub', label: 'Hub' });
    const hubBots = (0, test_types_js_1.present)((0, test_types_js_1.present)(hub.groups).bots);
    assert.equal(hubBots.length, 1, 'a row without an id is dropped');
    assert.equal((0, test_types_js_1.present)(hubBots[0]).host, 'hub');
    assert.deepEqual(plain((0, test_types_js_1.present)(hubBots[0]).models.map(m => m.ref)), ['p/opus']);
    assert.equal(hub.botsSeparated, true);
    const old = decodeUsageSummary({ groups: { sessions: [] } }, { hostId: 'old', label: 'Old' });
    assert.equal((0, test_types_js_1.present)(old.groups).bots, undefined, 'an older server reports no bot group');
    assert.equal(old.botsSeparated, false);
    const peerA = decodeUsageSummary(host('b', 30, 1), { hostId: 'peerA', label: 'A' });
    const peerB = decodeUsageSummary(host('c', 30, 0), { hostId: 'peerB', label: 'B' });
    const merged = (0, test_types_js_1.present)(context.PiDishHelpers.mergeUsageSummaries([{ hostId: 'peerA', summary: peerA }, { hostId: 'peerB', summary: peerB }]));
    assert.equal((0, test_types_js_1.present)(merged.groups?.bots).length, 50, 'merged rows are capped');
    const totals = (0, test_types_js_1.present)(merged.botTotals);
    assert.equal(totals.costs?.total, 61, 'the merged subtotal sums each host\'s exact totals, not its rows');
    assert.equal(totals.botCount, 61);
    assert.deepEqual(plain(totals.models.map(m => [m.ref, m.calls])), [['p/opus', 61]]);
    assert.equal(merged.botsSeparated, true, 'every answering host separates its bots');
    const mixed = (0, test_types_js_1.present)(context.PiDishHelpers.mergeUsageSummaries([{ hostId: 'old', summary: old }, { hostId: 'peerB', summary: decodeUsageSummary({ groups: { bots: [] }, botTotals: { calls: 0, botCount: 0, models: [] } }, { hostId: 'peerB', label: 'B' }) }]));
    assert.equal(mixed.botsSeparated, false, 'an older host keeps the Sessions title');
    assert.equal((0, test_types_js_1.present)(context.PiDishHelpers.mergeUsageSummaries([{ hostId: 'old', summary: old }, { hostId: 'x', summary: old }])).groups?.bots, undefined);
});
test('usage limits discard malformed reports and fractions', () => {
    const data = decodeUsageLimits({ harnesses: [null, { harness: 'omp', reports: [{ provider: 'service', limits: [{ label: 'bad', usedFraction: '0.5' }, { label: 'good', usedFraction: 0.5, resetsAt: null }] }] }] });
    const harness = (0, test_types_js_1.present)((0, test_types_js_1.present)(data.harnesses)[0]), report = (0, test_types_js_1.present)((0, test_types_js_1.present)(harness.reports)[0]);
    assert.deepEqual(plain(report.limits), [{ label: 'good', windowLabel: '', usedFraction: 0.5, resetsAt: null }]);
});
test('cache lifetimes decode defensively and explain the first failing gate', () => {
    const probes = { total: 30, hits: 30, misses: 0, maxHitGapMs: 900_000, minMissGapMs: null, lastAt: 5 };
    const rows = decodeCacheLifetimes({ identities: [
            null, { model: 7, probes },
            { api: 'x', provider: 'zai', model: 'glm<b>', tier: null, source: 'none', effective: null, probes,
                gates: [{ id: 'support', pass: true, value: 30, need: 20 }, { id: 'cold', pass: false, value: 0, need: 3 }, { id: 'bogus', pass: false }],
                points: [[30_000, 1], [-1, 1], ['x', 0], [900_000, 1]] },
            { api: 'y', provider: 'openai', model: 'gpt', source: 'learned', effective: { retentionMs: 1_260_000, retention: '~21m', basis: 'learned' },
                fit: { active: true, ttlMs: 1_260_000, alpha: 80, beta: -5.6, priorTtlMs: 600_000, stats: { observations: 43.2, warmHitRate: 1 } },
                gates: [], probes: { ...probes, misses: 11 }, points: [] },
        ] });
    assert.equal(rows.length, 2, 'malformed identities dropped');
    const unknown = (0, test_types_js_1.present)(rows[0]), learned = (0, test_types_js_1.present)(rows[1]);
    assert.equal(unknown.gates.length, 2, 'unknown gate ids dropped');
    assert.deepEqual(plain(unknown.points), [[30_000, 1], [900_000, 1]]);
    const status = cacheLifetimeStatus(unknown);
    assert.equal(status.label, 'Learning');
    assert.equal(status.detail, 'Never seen cold · warm after 15m · no countdown yet');
    assert.equal(cacheLifetimeStatus(learned).detail, '43 probes · 100% warm inside');
    assert.equal(formatGap(45_000), '45s');
    assert.equal(formatGap(7_200_000), '2h');
    const html = cacheLifetimesHtml([{ hostKey: 'h1', hostLabel: 'one', rows }], { hostKey: null, open: new Set([learned.key]) });
    assert.ok(html.includes('glm&lt;b&gt;') && !html.includes('glm<b>'), 'model names are escaped');
    assert.ok(html.includes('cl-detail'), 'the open row expands');
    assert.ok(!html.includes('data-cl-host'), 'a single host shows no picker');
    assert.equal(cacheLifetimesHtml([{ hostKey: 'h1', hostLabel: 'one', rows: [] }], { hostKey: null, open: new Set() }), '');
});
test('disposing the fan-out queue retires both pending and subsequent renders', () => {
    let renders = 0;
    const states = ['ok', 'pending'];
    const queue = context.PiDishHelpers.createFanoutRenderQueue(states, () => renders++);
    queue();
    assert.equal(timers.size, 1);
    queue.dispose();
    assert.equal(timers.size, 0);
    states[1] = 'ok';
    queue();
    assert.equal(renders, 0);
    assert.equal(timers.size, 0);
});
test('plan-limit breakdown renders weekly bars only, handover share, external remainder and degrades cleanly without planLimits', () => {
    const now = Date.parse('2026-12-06T20:00:00.000Z'), reset = Date.parse('2026-12-13T01:00:00.000Z');
    const entries = [{
            hostLabel: 'Beelink',
            payload: {
                harnesses: [{
                        harness: 'omp',
                        reports: [{
                                provider: 'anthropic',
                                limits: [
                                    { id: 'anthropic:5h', label: 'Claude 5 Hour', windowLabel: '5 hours', usedFraction: 0.4, resetsAt: now + 7_200_000 },
                                    { id: 'anthropic:7d', label: 'Claude 7 Day', windowLabel: '7 days', usedFraction: 0.31, resetsAt: reset },
                                ],
                            }],
                    }],
            },
        }];
    const oldHtml = context.PiDishHelpers.usageLimitsHtml(entries, { now });
    assert.ok(oldHtml.includes('Claude 7 Day') && !oldHtml.includes('Estimated breakdown'));
    const planLimits = (0, test_types_js_1.present)(decodePlanLimits({
        generatedAt: now, indexing: false,
        unattributedHosts: [{ hostId: 'phone', label: 'phone', reason: 'sleeping' }],
        rates: [{ provider: 'anthropic', limitId: 'anthropic:7d', label: 'Claude 7 Day', fractionPerUsd: 0.001, usdPerPercent: 10, usedFraction: 0.31, calibrated: true }],
        windows: [{
                account: 'default', provider: 'anthropic', limitId: 'anthropic:7d', label: 'Claude 7 Day', planType: null,
                sliding: false, usedFraction: 0.31, resetsAt: reset, sampledAt: now,
                calibration: { status: 'calibrated', fractionPerUsd: 0.001, usdPerPercent: 10, intervals: 12, needIntervals: 5, scaled: false },
                observedSpendUsd: 150, attributedFraction: 0.15, externalFraction: 0.16,
                rows: [{
                        id: 'bot~b1', name: 'Ops Bot', hostId: 'beelink', hostLabel: 'Beelink', harnessId: 'bot', isBot: true,
                        spendUsd: 150, shareOfObserved: 1, estFraction: 0.15, handoverSpendUsd: 15, handoverFraction: 0.015, calls: 40,
                    }],
                otherRow: null,
            }],
    }));
    const html = context.PiDishHelpers.usageLimitsHtml(entries, { now, planLimits, openBreakdowns: new Set(['default:anthropic:anthropic:7d']) });
    assert.equal((html.match(/Estimated breakdown/g) || []).length, 1, 'breakdown attaches to weekly bar only, never 5h');
    assert.ok(html.includes('incl. 1.5% handover'));
    assert.ok(html.includes('External / unattributed'));
    assert.ok(html.includes('phone sleeping'));
    assert.ok(!html.includes('plan-limit-fast') && !html.includes('fast ~$'), 'an older server without tier fields shows no fast spend');
    assert.equal(formatCostPlanLimits(planLimits.rates, 'claude-code', 'claude-opus-5-5', 2.5), '~0.25% of Claude 7 Day');
    const clamped = (0, test_types_js_1.present)(estimateSessionPlanLimitsFromRates([{ provider: 'claude-code', model: 'claude-opus-5-5', totalCostUsd: 2500, currentWeekCostUsd: 800, handoverCostUsd: 500, currentWeekHandoverCostUsd: 400, totalQuotaCostUsd: 2500, currentWeekQuotaCostUsd: 800 }], 10, planLimits.rates));
    assert.equal(clamped[0].currentWeekFraction, 0.31, 'browser helper clamps currentWeekFraction to window usedFraction');
    assert.equal(clamped[0].handoverFraction, 0.31, 'browser helper clamps handoverFraction to currentWeekFraction');
    const quota = (0, test_types_js_1.present)(estimateSessionPlanLimitsFromRates([{ provider: 'claude-code', model: 'claude-opus-5-5', totalCostUsd: 10, currentWeekCostUsd: 10, handoverCostUsd: 0, currentWeekHandoverCostUsd: 0, totalQuotaCostUsd: 20, currentWeekQuotaCostUsd: 20 }], 1, planLimits.rates));
    assert.equal(quota[0].currentWeekFraction, 0.02, 'rates apply to quota-equivalent $');
    const codexWindow = {
        account: 'default', provider: 'openai-codex', limitId: 'openai-codex:primary', label: '7 days', planType: null,
        sliding: false, usedFraction: 0.4, resetsAt: reset, sampledAt: now,
        calibration: { status: 'calibrated', fractionPerUsd: 0.001, usdPerPercent: 10, intervals: 8, needIntervals: 5, scaled: false },
        observedSpendUsd: 100, attributedFraction: 0.15, externalFraction: 0.25, fastSpendUsd: 60, fastUsdPerPercent: 5,
        rows: [
            { id: 'f', name: 'Astra fast', hostId: 'beelink', hostLabel: 'Beelink', harnessId: 'omp', isBot: false, spendUsd: 50, shareOfObserved: 0.67, estFraction: 0.1, handoverSpendUsd: 0, handoverFraction: null, calls: 9, fastSpendUsd: 50 },
            { id: 'm', name: 'Mixed', hostId: 'beelink', hostLabel: 'Beelink', harnessId: 'omp', isBot: false, spendUsd: 50, shareOfObserved: 0.33, estFraction: 0.06, handoverSpendUsd: 0, handoverFraction: null, calls: 9, fastSpendUsd: 10 },
        ],
        otherRow: null,
    };
    const codexHtml = context.PiDishHelpers.usageLimitsHtml([{ hostLabel: 'Beelink', payload: { harnesses: [{ harness: 'omp', reports: [{
                                provider: 'openai-codex', limits: [{ id: 'openai-codex:primary', label: '7 days', windowLabel: '7 days', usedFraction: 0.4, resetsAt: reset }],
                            }] }] } }], { now, planLimits: (0, test_types_js_1.present)(decodePlanLimits({ generatedAt: now, indexing: false, unattributedHosts: [], rates: [], windows: [codexWindow] })) });
    assert.ok(codexHtml.includes('~$10.00/1% · fast ~$5.00/1% · 8 intervals'), 'normal and fast $/% are labelled apart');
    assert.ok(codexHtml.includes('<span class="plan-limit-fast">fast</span>'), 'an all-Fast session is tagged');
    assert.ok(codexHtml.includes('<span class="plan-limit-fast">fast ~$10.00</span>'), 'a mixed session names its Fast spend');
});
test('a provider with a passive weekly window from another host is not also listed as "no usage data"', () => {
    const now = Date.parse('2026-12-06T20:00:00.000Z');
    const entries = [{ hostLabel: 'Beelink', payload: { harnesses: [{ harness: 'omp', reports: [], accountsWithoutUsage: ['anthropic', 'opencode-go'] }] } }];
    const planLimits = (0, test_types_js_1.present)(decodePlanLimits({
        generatedAt: now, indexing: false, unattributedHosts: [], rates: [],
        windows: [{
                account: 'default', provider: 'anthropic', limitId: 'anthropic:7d', label: 'Claude 7 Day', planType: null,
                sliding: false, usedFraction: 0.2, resetsAt: now + 86_400_000, sampledAt: now,
                calibration: { status: 'learning', fractionPerUsd: null, usdPerPercent: null, intervals: 1, needIntervals: 5, scaled: false },
                observedSpendUsd: 0, attributedFraction: null, externalFraction: null, rows: [], otherRow: null,
            }],
    }));
    const html = context.PiDishHelpers.usageLimitsHtml(entries, { now, planLimits });
    assert.ok(html.includes('20% used'), 'the passive window renders');
    assert.equal((html.match(/no usage data/g) || []).length, 1);
    assert.ok(html.includes('opencode-go <small>no usage data</small>'));
    assert.ok(!html.includes('anthropic <small>no usage data</small>'));
});
