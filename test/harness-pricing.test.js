// Generated tool from test/harness-pricing.test.ts; edit that source and run npm run build:tools.
'use strict';
Object.defineProperty(exports, "__esModule", { value: true });
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const childProcess = require("node:child_process");
const node_stream_1 = require("node:stream");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-pricing-'));
process.env.HOME = tmp;
const fixture = path.join(__dirname, 'fixtures', 'fake-omp-models.js');
process.env.PI_DISH_OMP_COMMAND = `env OMP_FIXTURE=1 ${process.execPath} ${fixture}`;
const piSDK = require('../lib/pi-sdk.js');
const pricing = require('../lib/harness-pricing.js');
const sessionFiles = require('../lib/session-files.js');
test.after(() => {
    delete process.env.PI_DISH_OMP_COMMAND;
    fs.rmSync(tmp, { recursive: true, force: true });
});
test('OMP catalog command is cached, persisted, and prices tokens including cache reads', async () => {
    const snapshot = await pricing.refreshHarnessPricing('omp', { force: true, now: 1_000_000 });
    assert.ok(snapshot);
    const cost = pricing.estimateUsageCost('omp', 'zai', 'glm-4.7-flash', {
        input: 1_000_000, output: 500_000, cacheRead: 2_000_000, cacheWrite: 250_000,
    });
    assert.deepEqual(cost, { input: 0.6, output: 1.1, cacheRead: 0.22, cacheWrite: 0.2, total: 2.12 });
    assert.equal(pricing.estimateUsageCost('omp', 'zai', 'unknown', { input: 10 }), undefined);
    assert.equal(pricing.estimateUsageCost('pi', 'zai', 'glm-4.7-flash', { input: 1_000_000 }), undefined, 'Pi never reads the OMP catalog');
    assert.ok(fs.existsSync(path.join(tmp, '.pi', 'dish', 'pricing', 'omp.json')));
});
test('Pi registry rates are cached and backfill zero-cost JSONL usage', async (t) => {
    process.env.HOME = tmp;
    pricing.resetForTests();
    let loads = 0;
    t.mock.method(piSDK, 'getPricingModels', async () => {
        loads++;
        return [
            { provider: 'zai', id: 'glm-5.2', cost: { input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0 } },
            { provider: 'zai', id: 'glm-5.3', cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
        ];
    });
    const snapshot = await pricing.refreshHarnessPricing('pi', { force: true, now: 2_000_000 });
    assert.ok(snapshot);
    await pricing.refreshHarnessPricing('pi', { now: 2_000_001 });
    assert.equal(loads, 1, 'a fresh persisted rate card avoids another registry load');
    assert.ok(fs.existsSync(path.join(tmp, '.pi', 'dish', 'pricing', 'pi.json')));
    assert.deepEqual(pricing.estimateUsageCost('pi', 'zai', 'glm-5.2', {
        input: 1_000_000, output: 500_000, cacheRead: 2_000_000, cacheWrite: 250_000,
    }), { input: 1.4, output: 2.2, cacheRead: 0.52, cacheWrite: 0, total: 4.12 });
    assert.equal(pricing.estimateUsageCost('pi', 'zai', 'glm-5.3', { input: 1_000_000 }), undefined, 'zero-rate ZAI subscription entries remain unpriced rather than free');
    const candidate = { harnessId: 'pi', profileId: 'pi-v1', profileVersion: 1 };
    const content = [
        { type: 'message', message: { role: 'assistant', provider: 'zai', model: 'glm-5.2', content: [], usage: {
                    input: 1_000_000, output: 500_000, cacheRead: 2_000_000, cacheWrite: 250_000,
                    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
                } } },
        { type: 'message', message: { role: 'assistant', provider: 'zai', model: 'glm-5.3', content: [], usage: {
                    input: 100, output: 10, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
                } } },
    ].map(value => JSON.stringify(value)).join('\n') + '\n';
    const usage = sessionFiles.buildIndexedUsageFromContent(content, candidate);
    assert.ok(usage.models['zai/glm-5.3'].costs);
    assert.ok(usage.models['zai/glm-5.3'].costUnavailable);
    assert.equal(usage.total.costs.total, 4.12);
    assert.equal(usage.total.costUnavailable.total, 1);
    assert.equal(usage.models['zai/glm-5.3'].costs.total, 0);
    assert.equal(usage.models['zai/glm-5.3'].costUnavailable.total, 1);
    const file = path.join(tmp, 'pi-usage.jsonl');
    fs.writeFileSync(file, content);
    const messages = sessionFiles.readSessionMessages({ ...candidate, file }).filter(message => message.role === 'assistant');
    assert.ok(messages[0]?.usage?.cost);
    assert.equal(messages[0].usage.cost.total, 4.12);
    assert.ok(messages[1]?.usage);
    assert.equal(messages[1].usage.cost, undefined);
});
test('OMP catalog uses valid JSON already printed when the command times out', async (t) => {
    const timeoutHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-pricing-timeout-'));
    t.after(() => {
        process.env.HOME = tmp;
        pricing.resetForTests();
        fs.rmSync(timeoutHome, { recursive: true, force: true });
    });
    process.env.HOME = timeoutHome;
    pricing.resetForTests();
    t.mock.method(childProcess, 'spawn', () => {
        const fake = new childProcess.ChildProcess();
        const stdout = new node_stream_1.PassThrough();
        const stderr = new node_stream_1.PassThrough();
        const stdin = new node_stream_1.PassThrough();
        Object.assign(fake, { stdout, stderr, stdin, kill: () => true });
        process.nextTick(() => {
            stdout.end(JSON.stringify({ models: [{
                        provider: 'anthropic', id: 'claude-test', cost: { input: 1, output: 2 },
                    }] }));
            stderr.end();
            fake.emit('close', null, 'SIGTERM');
        });
        return fake;
    });
    const snapshot = await pricing.refreshHarnessPricing('omp', { force: true });
    assert.ok(snapshot);
    assert.ok(snapshot.models[0]);
    assert.equal(snapshot.models[0].id, 'claude-test');
    const estimated = pricing.estimateUsageCost('omp', 'anthropic', 'claude-test', {
        input: 1_000_000, output: 1_000_000,
    });
    assert.ok(estimated);
    assert.equal(estimated.total, 3);
});
test('stale last-known OMP catalog survives refresh failure; missing catalog stays unpriced', async (t) => {
    pricing.resetForTests();
    process.env.PI_DISH_OMP_COMMAND = path.join(tmp, 'missing-omp');
    const stale = await pricing.refreshHarnessPricing('omp', {
        now: 1_000_000 + pricing.CATALOG_MAX_AGE_MS + 1,
    });
    assert.ok(stale, 'a failed stale refresh retains the persisted snapshot');
    const combined = pricing.estimateUsageCost('omp', null, 'zai/glm-4.7-flash', { input: 10 });
    assert.ok(combined);
    assert.ok(Number.isFinite(combined.total), 'combined OMP selectors match provider/id catalog keys');
    const missingHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-pricing-missing-'));
    t.after(() => {
        process.env.HOME = tmp;
        pricing.resetForTests();
        fs.rmSync(missingHome, { recursive: true, force: true });
    });
    process.env.HOME = missingHome;
    pricing.resetForTests();
    assert.equal(await pricing.refreshHarnessPricing('omp', { force: true }), null);
    assert.equal(pricing.estimateUsageCost('omp', 'zai', 'glm-4.7-flash', { input: 10 }), undefined);
});
test('OMP session usage is catalog-priced while unknown models remain unavailable', async () => {
    process.env.HOME = tmp;
    pricing.resetForTests();
    const candidate = { harnessId: 'omp', profileId: 'omp-v1', profileVersion: 1 };
    const content = [
        { type: 'model_change', model: 'zai/glm-4.7-flash' },
        { type: 'message', message: { role: 'assistant', content: [], usage: {
                    input: 1_000_000, output: 500_000, cacheRead: 2_000_000, cacheWrite: 250_000,
                    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
                } } },
        { type: 'model_change', model: 'zai/not-in-catalog' },
        { type: 'message', message: { role: 'assistant', content: [], usage: { input: 10, output: 2 } } },
    ].map(value => JSON.stringify(value)).join('\n') + '\n';
    const usage = sessionFiles.buildIndexedUsageFromContent(content, candidate);
    assert.ok(usage.models['zai/glm-4.7-flash'].costs);
    assert.ok(usage.models['zai/glm-4.7-flash'].costUnavailable);
    assert.ok(usage.models['zai/not-in-catalog'].costs);
    assert.ok(usage.models['zai/not-in-catalog'].costUnavailable);
    assert.equal(usage.models['zai/glm-4.7-flash'].costs.total, 2.12);
    assert.equal(usage.models['zai/glm-4.7-flash'].costUnavailable.total, 0);
    assert.equal(usage.models['zai/not-in-catalog'].costs.total, 0);
    assert.equal(usage.models['zai/not-in-catalog'].costUnavailable.total, 1);
    const file = path.join(tmp, 'omp-usage.jsonl');
    fs.writeFileSync(file, content);
    const source = { ...candidate, file };
    const messages = sessionFiles.readSessionMessages(source).filter(message => message.role === 'assistant');
    assert.ok(messages[0]?.usage?.cost);
    assert.equal(messages[0].usage.cost.total, 2.12, 'per-response details use the OMP estimate');
    assert.ok(messages[1]?.usage);
    assert.equal(messages[1].usage.cost, undefined, 'unknown per-response models do not become free');
    const stats = sessionFiles.getSessionStats(source);
    assert.equal(stats.cost, 2.12, 'known subtotal survives an unknown call');
    assert.equal(stats.costUnavailable.total, 1);
});
test('OMP subscription-plan zero rates stay unpriced while free tiers remain free', () => {
    const planHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-pricing-plan-'));
    process.env.HOME = planHome;
    pricing.resetForTests();
    try {
        fs.mkdirSync(path.join(planHome, '.pi', 'dish', 'pricing'), { recursive: true });
        fs.writeFileSync(path.join(planHome, '.pi', 'dish', 'pricing', 'omp.json'), JSON.stringify({
            updatedAt: 1, models: [
                { provider: 'kimi-code', id: 'k3', cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
                { provider: 'google-antigravity', id: 'gemini-3.7-flash', cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
                { provider: 'opencode-zen', id: 'mimo-v2.5-free', cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
                { provider: 'kimi-code', id: 'k3-priced', cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 0 } },
            ],
        }) + '\n');
        assert.equal(pricing.estimateUsageCost('omp', 'kimi-code', 'k3', { input: 1_000_000 }), undefined, 'zero-rate Kimi subscription entries are unpriced, not free');
        assert.equal(pricing.estimateUsageCost('omp', 'google-antigravity', 'gemini-3.7-flash', { input: 1_000_000 }), undefined, 'zero-rate Antigravity subscription entries are unpriced, not free');
        assert.deepEqual(pricing.estimateUsageCost('omp', 'opencode-zen', 'mimo-v2.5-free', { input: 1_000_000 }), { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, 'genuinely free tiers keep their authoritative $0');
        const pricedPlan = pricing.estimateUsageCost('omp', 'kimi-code', 'k3-priced', { input: 1_000_000 });
        assert.ok(pricedPlan);
        assert.equal(pricedPlan.total, 3, 'a rate-card override prices the same provider normally');
        const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
        const candidate = { harnessId: 'omp', profileId: 'omp-v1', profileVersion: 1 };
        const content = [
            { type: 'message', message: { role: 'assistant', provider: 'kimi-code', model: 'k3', content: [],
                    usage: { input: 100, output: 10, cost: zeroCost } } },
            { type: 'message', message: { role: 'assistant', provider: 'opencode-zen', model: 'mimo-v2.5-free', content: [],
                    usage: { input: 100, output: 10, cost: zeroCost } } },
        ].map(value => JSON.stringify(value)).join('\n') + '\n';
        const usage = sessionFiles.buildIndexedUsageFromContent(content, candidate);
        assert.ok(usage.models['kimi-code/k3'].costs);
        assert.ok(usage.models['kimi-code/k3'].costUnavailable);
        assert.ok(usage.models['opencode-zen/mimo-v2.5-free'].costs);
        assert.ok(usage.models['opencode-zen/mimo-v2.5-free'].costUnavailable);
        assert.equal(usage.models['kimi-code/k3'].costs.total, 0);
        assert.equal(usage.models['kimi-code/k3'].costUnavailable.total, 1, 'plan-reported zeros count as unavailable, not free');
        assert.equal(usage.models['opencode-zen/mimo-v2.5-free'].costs.total, 0);
        assert.equal(usage.models['opencode-zen/mimo-v2.5-free'].costUnavailable.total, 0);
        const file = path.join(planHome, 'omp-plan.jsonl');
        fs.writeFileSync(file, content);
        const messages = sessionFiles.readSessionMessages({ ...candidate, file })
            .filter(message => message.role === 'assistant');
        assert.ok(messages[0]?.usage);
        assert.equal(messages[0].usage.cost, undefined, 'plan session messages show no fake $0 cost');
        assert.ok(messages[1]?.usage);
        assert.deepEqual(messages[1].usage.cost, zeroCost, 'free-tier messages keep their reported $0');
    }
    finally {
        process.env.HOME = tmp;
        pricing.resetForTests();
        fs.rmSync(planHome, { recursive: true, force: true });
    }
});
test('OMP session usage keeps recorded costs when catalog pricing is unavailable', () => {
    const missingHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-pricing-recorded-'));
    process.env.HOME = missingHome;
    pricing.resetForTests();
    try {
        const candidate = { harnessId: 'omp', profileId: 'omp-v1', profileVersion: 1 };
        const recorded = { input: 0.1, output: 0.2, cacheRead: 0.03, cacheWrite: 0.04, total: 0.37 };
        const content = JSON.stringify({ type: 'message', message: {
                role: 'assistant', provider: 'anthropic', model: 'claude-recorded', content: [],
                usage: { input: 10, output: 5, cost: recorded },
            } }) + '\n';
        const usage = sessionFiles.buildIndexedUsageFromContent(content, candidate);
        assert.deepEqual(usage.total.costs, recorded);
        const file = path.join(missingHome, 'omp-recorded.jsonl');
        fs.writeFileSync(file, content);
        const messages = sessionFiles.readSessionMessages({ ...candidate, file });
        assert.ok(messages[0]?.usage);
        assert.deepEqual(messages[0].usage.cost, recorded);
        assert.equal(sessionFiles.getSessionStats({ ...candidate, file }).cost, recorded.total);
    }
    finally {
        process.env.HOME = tmp;
        pricing.resetForTests();
        fs.rmSync(missingHome, { recursive: true, force: true });
    }
});
test('OMP models.yml rate card prices dead ids and beats catalog rows', () => {
    const cardHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-pricing-card-'));
    process.env.HOME = cardHome;
    pricing.resetForTests();
    try {
        fs.mkdirSync(path.join(cardHome, '.pi', 'dish', 'pricing'), { recursive: true });
        fs.mkdirSync(path.join(cardHome, '.omp', 'agent'), { recursive: true });
        fs.writeFileSync(path.join(cardHome, '.pi', 'dish', 'pricing', 'omp.json'), JSON.stringify({
            updatedAt: 1, models: [
                { provider: 'zai', id: 'glm-4.7-flash', cost: { input: 0.6, output: 2.2, cacheRead: 0.11, cacheWrite: 0.8 } },
            ],
        }) + '\n');
        const modelsYml = path.join(cardHome, '.omp', 'agent', 'models.yml');
        fs.writeFileSync(modelsYml, [
            'providers:',
            '  google-antigravity:',
            '    modelOverrides:',
            '      gemini-3.7-flash-tiered:',
            '        cost: { input: 0.75, output: 3.75, cacheRead: 0.075, cacheWrite: 0 }',
            '  zai:',
            '    modelOverrides:',
            '      glm-4.7-flash:',
            '        cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0 }',
            '',
        ].join('\n'));
        const overrideOnly = pricing.estimateUsageCost('omp', 'google-antigravity', 'gemini-3.7-flash-tiered', { input: 1_000_000, output: 1_000_000 });
        assert.ok(overrideOnly);
        assert.equal(overrideOnly.total, 4.5, 'an override-only id OMP drops from its catalog still prices');
        const overridden = pricing.estimateUsageCost('omp', 'zai', 'glm-4.7-flash', { input: 1_000_000, output: 1_000_000 });
        assert.ok(overridden);
        assert.equal(overridden.total, 3, 'a user rate-card row wins over the catalog row');
        const revision = pricing.pricingRevision('omp');
        assert.notEqual(revision, 'missing');
        // Editing the rate card must shift the pricing revision so indexed
        // sessions re-price through the normal mismatch path.
        fs.writeFileSync(modelsYml, fs.readFileSync(modelsYml, 'utf8').replace('input: 0.75', 'input: 0.95'));
        assert.notEqual(pricing.pricingRevision('omp'), revision, 'rate-card edits shift the pricing revision');
        // A broken file degrades to no overrides rather than breaking pricing.
        fs.writeFileSync(modelsYml, 'providers: [unclosed\n');
        const fallback = pricing.estimateUsageCost('omp', 'zai', 'glm-4.7-flash', { input: 1_000_000, output: 1_000_000 });
        assert.ok(fallback);
        assert.ok(Math.abs(fallback.total - 2.8) < 1e-9, 'broken models.yml falls back to the plain catalog');
    }
    finally {
        process.env.HOME = tmp;
        pricing.resetForTests();
        fs.rmSync(cardHome, { recursive: true, force: true });
    }
});
test('operation estimators preserve rate precedence and reprice cached transcripts after a rate-card replacement', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-pricing-operation-'));
    process.env.HOME = home;
    pricing.resetForTests();
    try {
        const catalog = path.join(home, '.pi', 'dish', 'pricing');
        const modelFile = path.join(home, '.omp', 'agent', 'models.yml');
        fs.mkdirSync(catalog, { recursive: true });
        fs.mkdirSync(path.dirname(modelFile), { recursive: true });
        const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
        const providers = ['zai', 'zai-coding-cn', 'kimi-code', 'google-antigravity', 'openai-codex', 'opencode-zen'];
        const models = [
            { provider: 'fixture', id: 'priced', cost: { input: 1, output: 3 } },
            { provider: 'fixture', id: 'priced', cost: { input: 99, output: 99 } },
            { provider: 'fixture', id: 'partial', cost: { input: 4, output: 6 } },
            ...providers.map(provider => ({ provider, id: 'zero', cost: zero })),
        ];
        for (const harness of ['pi', 'omp'])
            fs.writeFileSync(path.join(catalog, `${harness}.json`), JSON.stringify({ updatedAt: 1, models }));
        const override = 'providers:\n  fixture:\n    modelOverrides:\n      priced:\n        cost: { input: 2, output: 3 }\n';
        fs.writeFileSync(modelFile, override);
        const stamp = new Date('2026-01-01T00:00:00Z');
        fs.utimesSync(modelFile, stamp, stamp);
        const omp = pricing.createUsageCostEstimator('omp');
        const pi = pricing.createUsageCostEstimator('pi');
        assert.equal(omp('ignored', 'fixture/priced', { input: 1_000_000 })?.total, 2);
        assert.equal(pi('fixture', 'priced', { input: 1_000_000 })?.total, 1, 'first duplicate catalog selector wins');
        assert.equal(omp('fixture', 'partial', { input: 1_000_000, cacheRead: 1 }), undefined);
        assert.equal(omp('fixture', 'partial', { input: 1_000_000 })?.total, 4);
        assert.equal(omp('fixture', 'missing', { input: 1 }), undefined);
        assert.equal(pricing.createUsageCostEstimator('prime')('fixture', 'priced', { input: 1 }), undefined);
        for (const provider of providers) {
            assert.equal(omp(provider, 'zero', { input: 1 })?.total, provider === 'opencode-zen' ? 0 : undefined);
            assert.equal(pi(provider, 'zero', { input: 1 })?.total, provider.startsWith('zai') || provider === 'openai-codex' ? undefined : 0);
        }
        const file = path.join(home, 'pricing.jsonl');
        fs.writeFileSync(file, JSON.stringify({ type: 'message', message: {
                role: 'assistant', provider: 'fixture', model: 'priced', content: [],
                usage: { input: 1_000_000, cost: { total: 91 } },
            } }) + '\n');
        const source = { file, harnessId: 'omp', profileId: 'omp-v1' };
        assert.equal(sessionFiles.readSessionMessages(source)[0].usage?.cost?.total, 2);
        const revision = pricing.pricingRevision('omp');
        fs.writeFileSync(modelFile + '.new', override.replace('input: 2', 'input: 7'));
        fs.utimesSync(modelFile + '.new', stamp, stamp);
        fs.renameSync(modelFile + '.new', modelFile);
        assert.notEqual(pricing.pricingRevision('omp'), revision);
        assert.equal(pricing.createUsageCostEstimator('omp')('fixture', 'priced', { input: 1_000_000 })?.total, 7);
        assert.equal(sessionFiles.getSessionStats(source).cost, 7);
        assert.equal(sessionFiles.readSessionMessages(source)[0].usage?.cost?.total, 7);
        fs.unlinkSync(modelFile);
        assert.equal(sessionFiles.getSessionStats(source).cost, 1, 'removing the override restores the catalog');
    }
    finally {
        process.env.HOME = tmp;
        pricing.resetForTests();
        sessionFiles.resetCaches();
        fs.rmSync(home, { recursive: true, force: true });
    }
});
test('agy uses API-equivalent rate card, strips brain thinking-level suffixes, and honors agy.json overrides', async () => {
    const agyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-pricing-agy-'));
    process.env.HOME = agyHome;
    pricing.resetForTests();
    sessionFiles.resetCaches();
    try {
        const baseRevision = pricing.pricingRevision('agy');
        assert.notEqual(baseRevision, 'native', 'agy pricing revision shifts off legacy native');
        assert.notEqual(baseRevision, 'missing');
        const neon = pricing.estimateUsageCost('agy', 'google-antigravity', 'gemini-4-neon', {
            input: 1_000_000, output: 500_000, cacheRead: 2_000_000, cacheWrite: 0,
        });
        assert.deepEqual(neon, { input: 3, output: 7.5, cacheRead: 0.3, cacheWrite: 0, total: 10.8 });
        const carbonBrain = pricing.estimateUsageCost('agy', 'google-antigravity', 'gemini-4-carbon-high', {
            input: 1_000_000, output: 500_000, cacheRead: 1_000_000,
        });
        assert.deepEqual(carbonBrain, { input: 2, output: 5, cacheRead: 0.1, cacheWrite: 0, total: 7.1 }, 'brain transcript thinking-level suffixes fall back to their base Gemini API rates');
        const flashBrain = pricing.estimateUsageCost('agy', 'google-antigravity', 'gemini-3.8-flash-low', {
            input: 1_000_000, output: 1_000_000, cacheRead: 1_000_000,
        });
        assert.deepEqual(flashBrain, { input: 0.75, output: 3.75, cacheRead: 0.075, cacheWrite: 0, total: 4.575 });
        assert.equal(pricing.estimateUsageCost('agy', 'google-antigravity', 'gemini-unknown-future', { input: 100 }), undefined, 'unknown agy models remain unpriced rather than free');
        const snapshot = await pricing.refreshHarnessPricing('agy', { now: 1234 });
        assert.ok(snapshot);
        assert.equal(snapshot.revision, baseRevision);
        assert.equal(fs.existsSync(path.join(agyHome, '.pi', 'dish', 'pricing', 'agy.json')), false, 'refreshHarnessPricing("agy") does not create or overwrite a user agy.json override file');
        // End-to-end session usage/messages/stats estimation on agy-v1 transcripts
        // (including zero-usage intermediate toolUse steps and unknown models).
        const candidate = { harnessId: 'agy', profileId: 'agy-v1', profileVersion: 1 };
        const content = [
            { type: 'model_change', provider: 'google-antigravity', modelId: 'gemini-4-carbon' },
            { type: 'message', message: { role: 'assistant', provider: 'google-antigravity', model: 'gemini-4-carbon', content: [], stopReason: 'toolUse' } },
            { type: 'message', message: { role: 'assistant', provider: 'google-antigravity', model: 'gemini-4-carbon', content: [],
                    usage: { input: 1_000_000, output: 200_000, cacheRead: 10_000_000, cacheWrite: 0, reasoning: 50_000, totalTokens: 11_200_000 } } },
            { type: 'message', message: { role: 'assistant', provider: 'google-antigravity', model: 'gemini-4-neon-xhigh', content: [],
                    usage: { input: 1_000_000, output: 100_000, cacheRead: 0, cacheWrite: 0, totalTokens: 1_100_000 } } },
            { type: 'message', message: { role: 'assistant', provider: 'google-antigravity', model: 'gemini-unknown', content: [],
                    usage: { input: 100, output: 10, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } },
        ].map(value => JSON.stringify(value)).join('\n') + '\n';
        const indexed = sessionFiles.buildIndexedUsageFromContent(content, candidate);
        assert.equal(indexed.models['google-antigravity/gemini-4-carbon'].costs?.total, 5);
        assert.equal(indexed.models['google-antigravity/gemini-4-carbon'].costUnavailable?.total, 0);
        assert.equal(indexed.models['google-antigravity/gemini-4-neon-xhigh'].costs?.total, 4.5);
        assert.equal(indexed.models['google-antigravity/gemini-4-neon-xhigh'].costUnavailable?.total, 0);
        assert.equal(indexed.models['google-antigravity/gemini-unknown'].costs?.total, 0);
        assert.equal(indexed.models['google-antigravity/gemini-unknown'].costUnavailable?.total, 1, 'unknown zero-cost google-antigravity rows stay unpriced, not $0 free');
        assert.equal(indexed.total.costs.total, 9.5);
        assert.equal(indexed.total.costUnavailable.total, 1);
        const file = path.join(agyHome, 'agy-usage.jsonl');
        fs.writeFileSync(file, content);
        const source = { ...candidate, file };
        assert.equal(sessionFiles.getSessionStats(source).cost, 9.5);
        const msgs = sessionFiles.readSessionMessages(source).filter(m => m.role === 'assistant');
        assert.equal(msgs[1]?.usage?.cost?.total, 5);
        assert.equal(msgs[2]?.usage?.cost?.total, 4.5);
        assert.equal(msgs[3]?.usage?.cost, undefined);
        // Optional user override file `~/.pi/dish/pricing/agy.json` beats built-in
        // rates (including for suffixed brain ids) and busts pricingRevision('agy').
        const agyOverrideFile = path.join(agyHome, '.pi', 'dish', 'pricing', 'agy.json');
        fs.mkdirSync(path.dirname(agyOverrideFile), { recursive: true });
        fs.writeFileSync(agyOverrideFile, JSON.stringify({
            models: [
                { provider: 'google-antigravity', id: 'gemini-4-carbon', cost: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 0 } },
                { provider: 'google-antigravity', id: 'gemini-4-neon-xhigh', cost: { input: 6, output: 30, cacheRead: 0.3, cacheWrite: 0 } },
            ],
        }) + '\n');
        const overrideRevision = pricing.pricingRevision('agy');
        assert.notEqual(overrideRevision, baseRevision);
        assert.equal(pricing.estimateUsageCost('agy', 'google-antigravity', 'gemini-4-carbon-medium', { input: 1_000_000 })?.total, 4, 'base override beats built-in rate for suffixed brain ids too');
        assert.equal(pricing.estimateUsageCost('agy', 'google-antigravity', 'gemini-4-neon-xhigh', { input: 1_000_000 })?.total, 6, 'exact suffixed override beats base rate');
        assert.equal(sessionFiles.getSessionStats(source).cost, 19);
        // Malformed agy.json degrades cleanly to the built-in API rate card.
        fs.writeFileSync(agyOverrideFile, '{broken');
        assert.equal(pricing.pricingRevision('agy'), baseRevision);
        assert.equal(sessionFiles.getSessionStats(source).cost, 9.5);
    }
    finally {
        process.env.HOME = tmp;
        pricing.resetForTests();
        sessionFiles.resetCaches();
        fs.rmSync(agyHome, { recursive: true, force: true });
    }
});
