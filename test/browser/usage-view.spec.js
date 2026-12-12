// Generated test/tool from test/browser/usage-view.spec.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const fixtures_js_1 = require("./fixtures.js");
const bucket = { calls: 2, measured: 2, durationMs: 6000, slowestMs: 4000, tokens: { input: 20, output: 10, cacheRead: 20, cacheWrite: 10 }, costs: { total: 0.5, input: 0.3, output: 0.2 } };
const summary = (range = '30', indexing = false) => ({ range, indexing, totals: bucket, groups: {
        models: [{ ...bucket, key: 'fixture/model', provider: 'fixture', model: 'model' }],
        sessions: [{ ...bucket, id: fixtures_js_1.ROOT, name: 'Shared usage session', workspace: '/fixture/project' }], workspaces: [],
    }, daily: ['2026-09-08', '2026-09-09'].map(day => ({ ...bucket, day, models: [{ ref: 'fixture/model', model: 'model', cost: 0.5, calls: 2 }] })) });
const limits = (label, usedFraction = 0.25) => ({ harnesses: [{ harness: 'omp', reports: [{ provider: label, limits: [{ label: 'Weekly', usedFraction }] }] }] });
async function mockSummary(page, indexing = false) {
    await page.route('**/api/usage-summary?*', (route) => route.fulfill({ json: summary(new URL(route.request().url()).searchParams.get('days') ?? undefined, indexing) }));
}
(0, fixtures_js_1.test)('limits load once per open and late responses cannot enter the reopened view', async ({ page, fleet }) => {
    await mockSummary(page, true);
    let summaryReads = 0;
    page.on('request', request => { if (request.url().includes('/api/usage-summary?'))
        summaryReads++; });
    await page.evaluate(() => {
        window.limitReads = 0;
        const original = fixtureApp.features.usageController;
        original.dispose();
        const source = fixtureElement(fixtureApp.ports.hostDiscovery.hosts()[0], 'usage host');
        const host = Object.freeze({
            base: source.base, token: source.token, hostId: source.hostId,
            label: typeof source.label === 'string' ? source.label : null,
            name: typeof source.name === 'string' ? source.name : null,
            self: source.self === true, capabilities: { usageLimits: true },
        });
        window.testUsage = PiDishBrowser.createUsageView({ root: fixtureElement(document.querySelector('.main'), '.main'), storage: localStorage,
            hosts: () => [host], allHosts: () => [host], isBlocked: () => false, host: () => host, fleetReady: async () => { }, multiHost: () => false,
            connection: () => { }, closeOtherViews: () => { }, selectSession: async () => { }, findSession: () => true, loadHostPrevious: async () => { },
            request: async (endpoint, url, options) => {
                if (!url.startsWith('/api/usage-limits'))
                    return fixtureApp.features.apiTransport.request(endpoint, url, options);
                window.limitReads++;
                if (window.limitReads === 1) {
                    const response = new Response('{}', { status: 200 });
                    Object.defineProperty(response, 'json', { value: () => new Promise(resolve => { window.finishOldLimits = resolve; }) });
                    return response;
                }
                return new Response(JSON.stringify({ harnesses: [{ reports: [{ provider: 'new-provider', limits: [{ label: 'Weekly', usedFraction: 0.25 }] }] }] }), { status: 200, headers: { 'content-type': 'application/json' } });
            },
        });
        window.testUsage.open();
    });
    await (0, fixtures_js_1.expect)(page.locator('.usage-kpis')).toBeVisible();
    await page.locator('[data-range="7"]').click();
    await (0, fixtures_js_1.expect)(page.locator('[data-range="7"]')).toHaveClass(/active/);
    const polled = summaryReads;
    await fixtures_js_1.expect.poll(() => summaryReads).toBeGreaterThan(polled + 1);
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.limitReads), 'range changes and indexing polls never refetch limits').toBe(1);
    await page.locator('[data-usage-tab="limits"]').click();
    await (0, fixtures_js_1.expect)(page.locator('#usageViewBody')).toContainText('Loading subscription limits');
    await page.evaluate(() => { window.testUsage.close(); window.testUsage.open(); });
    await (0, fixtures_js_1.expect)(page.locator('#usageViewBody')).toContainText('new-provider');
    await page.evaluate(payload => window.finishOldLimits(payload), limits('old-provider'));
    await (0, fixtures_js_1.expect)(page.locator('#usageViewBody')).not.toContainText('old-provider');
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.limitReads)).toBe(2);
    await page.locator('[data-usage-tab="usage"]').click();
    await (0, fixtures_js_1.expect)(page.locator('[data-range="7"]')).toHaveClass(/active/);
});
(0, fixtures_js_1.test)('same-label limits retain both providers in fleet order and qualify only differing windows', async ({ page, fleet }) => {
    await mockSummary(page);
    await page.route(`${fleet.self.base}/api/host`, async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...await response.json(), label: fleet.peer.label } });
    });
    await page.reload();
    await page.locator('#tabAll').click();
    await (0, fixtures_js_1.expect)(fleet.row(fleet.peer)).toBeVisible();
    const self = (0, fixtures_js_1.heldRoute)(), peer = (0, fixtures_js_1.heldRoute)();
    await page.route(`${fleet.self.base}/api/usage-limits`, self.hold);
    await page.route(`${fleet.peer.base}/api/usage-limits`, peer.hold);
    await page.locator('[title="Usage and spend"]').click();
    await page.locator('#usageTabLimits').click();
    const body = page.locator('#usageViewBody');
    const report = (provider, usedFraction) => ({ harnesses: [{ harness: 'omp', reports: [
                    { provider, limits: [{ label: 'Weekly', usedFraction }] },
                    { provider: 'shared', limits: [{ label: 'Weekly', usedFraction }, { label: 'Daily', usedFraction: 0.5 }] },
                ] }] });
    const peerLabel = `peer (${fleet.peer.hostId.slice(0, 8)})`, selfLabel = `peer (${fleet.self.hostId.slice(0, 8)})`;
    await (await peer.received).fulfill({ json: report('openai-codex', 0.12) });
    await (0, fixtures_js_1.expect)(body).toContainText('12% used');
    await (0, fixtures_js_1.expect)(body.getByRole('status')).toContainText(selfLabel);
    await (await self.received).fulfill({ json: report('anthropic', 0.84) });
    await (0, fixtures_js_1.expect)(body.locator('.usage-limits-provider-name')).toHaveText(['anthropic', 'shared', 'openai-codex']);
    await (0, fixtures_js_1.expect)(body.locator('.usage-limit-row small')).toHaveText(['84% used', `84% used · ${selfLabel}`, `12% used · ${peerLabel}`, '50% used', '12% used']);
    await (0, fixtures_js_1.expect)(body.getByRole('status')).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    const refreshed = (0, fixtures_js_1.heldRoute)();
    await page.route(`${fleet.peer.base}/api/usage-limits`, refreshed.hold);
    await page.route(`${fleet.self.base}/api/usage-limits`, route => route.fulfill({ json: limits('anthropic', 0.86) }));
    await page.locator('#usageView [title="Refresh"]').click();
    await (0, fixtures_js_1.expect)(body).toContainText('86% used');
    await (0, fixtures_js_1.expect)(body).toContainText('12% used');
    await (0, fixtures_js_1.expect)(body.getByRole('status')).toContainText(/Last report: .*:\d\d/);
    await (await refreshed.received).fulfill({ status: 503, body: 'private upstream detail' });
    await (0, fixtures_js_1.expect)(body.getByRole('status')).toHaveText(`Could not load limits: ${peerLabel} (HTTP 503)`);
    await (0, fixtures_js_1.expect)(body).not.toContainText('12% used');
    await (0, fixtures_js_1.expect)(body).toContainText('86% used');
    (0, fixtures_js_1.expect)(await body.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});
(0, fixtures_js_1.test)('failed limits are distinct from empty results on a phone and refresh clears errors', async ({ page, fleet }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockSummary(page);
    let fail = true;
    await page.route('**/api/usage-limits', route => route.fulfill(fail
        ? { status: 503, body: 'upstream detail' } : { json: { harnesses: [] } }));
    await page.evaluate(() => fixtureApp.features.usageController.open());
    await page.locator('#usageTabLimits').click();
    const body = page.locator('#usageViewBody');
    await (0, fixtures_js_1.expect)(body.locator('.usage-limits-error')).toHaveText([/Could not load limits: .* \(HTTP 503\)/, 'Could not load limits: peer (HTTP 503)']);
    await (0, fixtures_js_1.expect)(body).not.toContainText('No subscription limits');
    await (0, fixtures_js_1.expect)(body).not.toContainText('upstream detail');
    (0, fixtures_js_1.expect)(await body.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    if (process.env.PI_DISH_SHOT)
        await page.screenshot({ path: process.env.PI_DISH_SHOT });
    fail = false;
    await page.locator('#usageView [title="Refresh"]').click();
    await (0, fixtures_js_1.expect)(body).toHaveText('No subscription limits reported.');
});
(0, fixtures_js_1.test)('limits keep blocked peers distinct from network and invalid responses', async ({ page, fleet }) => {
    await mockSummary(page);
    let peerReads = 0;
    const first = (0, fixtures_js_1.heldRoute)();
    await page.route(`${fleet.peer.base}/api/usage-limits`, route => { peerReads++; first.hold(route); });
    await page.route(`${fleet.self.base}/api/usage-limits`, route => route.abort());
    await page.evaluate(() => fixtureApp.features.usageController.open());
    await (0, fixtures_js_1.expect)(page.locator('.usage-kpis')).toBeVisible();
    await page.locator('#usageTabLimits').click();
    const body = page.locator('#usageViewBody');
    await (await first.received).fulfill({ status: 401, body: 'authorization failed' });
    await (0, fixtures_js_1.expect)(body.locator('.usage-limits-error')).toHaveText([/Could not load limits:/, 'Could not load limits: peer (token required)']);
    const retry = (0, fixtures_js_1.heldRoute)();
    await page.route(`${fleet.self.base}/api/usage-limits`, retry.hold);
    await page.locator('#usageView [title="Refresh"]').click();
    await (0, fixtures_js_1.expect)(body).toContainText('Loading subscription limits');
    await (await retry.received).fulfill({ json: { error: 'invalid envelope' } });
    await (0, fixtures_js_1.expect)(body.locator('.usage-limits-error')).toHaveCount(2);
    await (0, fixtures_js_1.expect)(body).toContainText('peer (token required)');
    (0, fixtures_js_1.expect)(peerReads).toBe(1);
});
for (const change of ['route', 'token'])
    (0, fixtures_js_1.test)(`limits ignore a late report when the host ${change} changes`, async ({ page, fleet }) => {
        await mockSummary(page);
        const peer = (0, fixtures_js_1.heldRoute)();
        await page.route(`${fleet.peer.base}/api/usage-limits`, peer.hold);
        await page.route(`${fleet.self.base}/api/usage-limits`, route => route.fulfill({ json: limits('local') }));
        await page.evaluate(() => fixtureApp.features.usageController.open());
        await page.locator('#usageTabLimits').click();
        const body = page.locator('#usageViewBody');
        await (0, fixtures_js_1.expect)(body).toContainText('local');
        const pending = await peer.received;
        await page.evaluate(change => {
            const directory = fixtureApp.features.hostDirectory;
            directory.replaceCatalog(directory.catalog.map(entry => change === 'route'
                ? { ...entry, base: '/hosts/studio' } : { ...entry, token: 'new-token' }));
        }, change);
        await pending.fulfill({ json: limits('retired-provider') });
        await (0, fixtures_js_1.expect)(body).toContainText('Host changed: peer. Refresh limits.');
        await (0, fixtures_js_1.expect)(body).not.toContainText('retired-provider');
        await (0, fixtures_js_1.expect)(body).toContainText('local');
    });
(0, fixtures_js_1.test)('refresh keeps a provider badge only while the same credentials own the reading', async ({ page, fleet }) => {
    await mockSummary(page);
    const url = `${fleet.peer.base}/api/usage-limits`;
    await page.route(`${fleet.self.base}/api/usage-limits`, route => route.fulfill({ json: { harnesses: [] } }));
    await page.route(url, route => route.fulfill({ json: limits('fixture', 0.84) }));
    await page.evaluate(() => fixtureApp.features.usageController.open());
    const badges = page.locator('.usage-provider-badges');
    const refresh = page.locator('#usageView [title="Refresh"]');
    await (0, fixtures_js_1.expect)(badges).toContainText('84% Weekly quota');
    const same = (0, fixtures_js_1.heldRoute)();
    await page.route(url, same.hold);
    await refresh.click();
    const pending = await same.received;
    await (0, fixtures_js_1.expect)(badges).toContainText('84% Weekly quota');
    await pending.fulfill({ json: limits('fixture', 0.86) });
    await (0, fixtures_js_1.expect)(badges).toContainText('86% Weekly quota');
    await page.locator('#usageTabLimits').click();
    const body = page.locator('#usageViewBody');
    await (0, fixtures_js_1.expect)(body).toContainText('86% used');
    await page.evaluate(id => fixtureApp.features.hostDirectory.setToken(id, 'replacement-token'), fleet.peer.hostId);
    const changed = (0, fixtures_js_1.heldRoute)();
    await page.route(url, changed.hold);
    await refresh.click();
    const replacement = await changed.received;
    await (0, fixtures_js_1.expect)(body).toContainText('Loading subscription limits: peer');
    await (0, fixtures_js_1.expect)(body).not.toContainText('86% used');
    await (0, fixtures_js_1.expect)(body).not.toContainText('Last report');
    await replacement.fulfill({ json: limits('fixture', 0.12) });
    await (0, fixtures_js_1.expect)(body).toContainText('12% used');
});
(0, fixtures_js_1.test)('older hosts without the limits capability are not queried', async ({ page, fleet }) => {
    let reads = 0;
    await page.route('**/api/host', async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { hostId: (await response.json()).hostId, capabilities: {} } });
    });
    await page.route('**/api/usage-limits', route => { reads++; return route.abort(); });
    await page.reload();
    await page.locator('#tabAll').click();
    await (0, fixtures_js_1.expect)(fleet.row(fleet.peer)).toBeVisible();
    await page.locator('[title="Usage and spend"]').click();
    await page.locator('#usageTabLimits').click();
    await (0, fixtures_js_1.expect)(page.locator('#usageViewBody')).toHaveText('No connected host supports subscription limits.');
    (0, fixtures_js_1.expect)(reads).toBe(0);
});
(0, fixtures_js_1.test)('limits responses leave the active usage chart mounted', async ({ page, fleet }) => {
    await mockSummary(page);
    const pending = [];
    await page.route('**/api/usage-limits', route => { pending.push(route); });
    await page.evaluate(() => fixtureApp.features.usageController.open());
    await (0, fixtures_js_1.expect)(page.locator('#usageChart svg')).toBeVisible();
    await fixtures_js_1.expect.poll(() => pending.length).toBeGreaterThan(0);
    await page.evaluate(() => { window.oldUsageBar = document.querySelector('#usageChart svg'); });
    for (const route of pending)
        await route.fulfill({ json: limits('delayed-provider') });
    await page.waitForLoadState('networkidle');
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.oldUsageBar === document.querySelector('#usageChart svg'))).toBe(true);
    await page.locator('[data-usage-tab="limits"]').click();
    await (0, fixtures_js_1.expect)(page.locator('#usageViewBody')).toContainText('delayed-provider');
});
(0, fixtures_js_1.test)('usage subtabs show scoped cache and response timings', async ({ page, fleet }) => {
    await mockSummary(page);
    await page.route('**/api/cache-lifetimes', route => route.fulfill({ json: { identities: [{
                    api: 'fixture', provider: 'fixture', model: 'retained-model', source: 'builtin',
                    effective: { retentionMs: 300000, retention: '5m', basis: 'estimate' },
                    probes: { total: 2, hits: 1, misses: 1, maxHitGapMs: 60000, minMissGapMs: 600000, lastAt: 1 },
                    gates: [{ id: 'support', pass: false, value: 2, need: 30 }],
                    points: [[60000, 1], [600000, 0]],
                }] } }));
    await page.evaluate(() => fixtureApp.features.usageController.open());
    await (0, fixtures_js_1.expect)(page.locator('#usageChart svg')).toBeVisible();
    await (0, fixtures_js_1.expect)(page.locator('.cache-lifetimes')).toHaveCount(0);
    await page.locator('[data-usage-tab="cache"]').click();
    await (0, fixtures_js_1.expect)(page.locator('#usageViewBody')).toContainText('40% of prompt tokens cached');
    await (0, fixtures_js_1.expect)(page.locator('#usageViewBody')).toContainText('3.0s average · 4.0s slowest');
    await (0, fixtures_js_1.expect)(page.locator('#usageViewBody')).toContainText('Cache lookup time isn’t measured separately.');
    await (0, fixtures_js_1.expect)(page.locator('.cache-lifetimes')).toContainText('retained-model');
    await page.locator('.cl-row').first().click();
    await (0, fixtures_js_1.expect)(page.locator('.cl-detail')).toContainText('Probes in window');
    await (0, fixtures_js_1.expect)(page.locator('#usageChart')).toHaveCount(0);
    await page.locator('[data-usage-tab="limits"]').click();
    await (0, fixtures_js_1.expect)(page.locator('#usageViewBody')).toContainText('fakeprov');
    await (0, fixtures_js_1.expect)(page.locator('.usage-kpis')).toHaveCount(0);
    await page.locator('[data-usage-tab="usage"]').click();
    await (0, fixtures_js_1.expect)(page.locator('#usageChart svg')).toBeVisible();
    await (0, fixtures_js_1.expect)(page.locator('.cache-lifetimes')).toHaveCount(0);
    await (0, fixtures_js_1.expect)(page.locator('[data-usage-tab="usage"]')).toHaveAttribute('aria-selected', 'true');
    await page.locator('[data-usage-tab="usage"]').press('ArrowRight');
    await (0, fixtures_js_1.expect)(page.locator('[data-usage-tab="cache"]')).toBeFocused();
    await (0, fixtures_js_1.expect)(page.locator('[data-usage-tab="cache"]')).toHaveAttribute('aria-selected', 'true');
});
(0, fixtures_js_1.test)('usage partial rows navigate to the peer that answered despite a same-id self session', async ({ page, fleet }) => {
    let pending;
    await page.route('**/api/usage-summary?*', route => {
        if (new URL(route.request().url()).origin === fleet.self.base) {
            pending = route;
            return;
        }
        return route.fulfill({ json: summary() });
    });
    await fleet.select(fleet.self);
    await page.evaluate(() => fixtureApp.features.usageController.open());
    await (0, fixtures_js_1.expect)(page.locator('.usage-row[data-session-id]')).toHaveCount(1);
    await (0, fixtures_js_1.expect)(page.locator('.usage-row[data-session-id]')).toHaveAttribute('data-session-host', fleet.peer.hostId);
    await page.locator('.usage-row[data-session-id]').click();
    await (0, fixtures_js_1.expect)(fleet.row(fleet.peer)).toHaveClass(/\bactive\b/);
    await (0, fixtures_js_1.requiredRoute)(pending).fulfill({ json: summary() });
    await (0, fixtures_js_1.expect)(page.locator('.main')).not.toHaveClass(/usage-open/);
});
(0, fixtures_js_1.test)('bots list by model from exact totals, open stopped bots from the Active view, and fit a phone', async ({ page, fleet }) => {
    const model = (key, cost) => ({ ...bucket, ref: key, provider: key.split('/')[0], model: key.split('/')[1], costs: { total: cost } });
    // The first bot is a stopped session on the peer (the fixture's CHILD); the second resolves nowhere.
    const bots = [
        { ...bucket, id: fixtures_js_1.CHILD, name: 'Opus-heavy bot with a long name that must wrap', costs: { total: 9.5 }, models: [model('claude-code/claude-opus-5-5', 9), model('openai-codex/gpt-6.2-sol', 0.5)] },
        { ...bucket, id: 'bot~ops-bot', name: 'ops bot', costs: { total: 0.2 }, models: [model('openai-codex/gpt-6.2-sol', 0.2)] },
    ];
    const botTotals = { ...bucket, calls: 120, botCount: 51, costs: { total: 60 }, models: [model('claude-code/claude-opus-5-5', 55), model('openai-codex/gpt-6.2-sol', 5)] };
    let selfSeparates = false;
    await page.route('**/api/usage-summary?*', route => {
        const own = new URL(route.request().url()).origin === fleet.self.base;
        const base = summary();
        if (own)
            return route.fulfill({ json: selfSeparates ? { ...base, groups: { ...base.groups, bots: [] }, botTotals: { ...bucket, calls: 0, botCount: 0, costs: { total: 0 }, models: [] } } : base });
        return route.fulfill({ json: { ...base, totals: { ...bucket, calls: 200, costs: { total: 100 } }, groups: { ...base.groups, sessions: [], bots }, botTotals } });
    });
    // A fresh page opens on the Active tab and has never loaded stopped sessions: the bot is not known yet.
    await page.reload();
    await (0, fixtures_js_1.expect)(page.locator('#tabActive')).toHaveClass(/active/);
    await fixtures_js_1.expect.poll(() => page.evaluate(() => fixtureApp.features.sessionState.sessions.active.length + fixtureApp.features.sessionState.sessions.previous.length)).toBe(0);
    await page.waitForLoadState('networkidle');
    (0, fixtures_js_1.expect)(await page.evaluate(({ id, host }) => !!fixtureApp.features.sessionState.findSession(id, host), { id: fixtures_js_1.CHILD, host: fleet.peer.hostId })).toBe(false);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => fixtureApp.features.usageController.open());
    const section = page.locator('.usage-bots');
    await (0, fixtures_js_1.expect)(section.locator('button.usage-bar-row[data-session-id]')).toHaveCount(2);
    await (0, fixtures_js_1.expect)(section.locator('.usage-bar-row').first()).toHaveAttribute('data-session-host', fleet.peer.hostId);
    await (0, fixtures_js_1.expect)(section.locator('.usage-bot-model')).toHaveCount(2);
    await (0, fixtures_js_1.expect)(section).toContainText('~$60.00', { useInnerText: true });
    await (0, fixtures_js_1.expect)(section).toContainText('60% of estimated spend');
    await (0, fixtures_js_1.expect)(section.locator('[data-bots-capped]')).toHaveText('Top 2 of 51 bots');
    // The self host predates bot usage: the session list keeps its title and the subtotal is partial.
    await (0, fixtures_js_1.expect)(section.locator('[data-bots-partial]')).toHaveCount(1);
    await (0, fixtures_js_1.expect)(page.locator('.usage-section h4', { hasText: 'Interactive sessions' })).toHaveCount(0);
    (0, fixtures_js_1.expect)(await page.locator('#usageViewBody').evaluate(body => body.scrollWidth <= body.clientWidth)).toBe(true);
    selfSeparates = true;
    await page.locator('[data-range="7"]').click();
    await (0, fixtures_js_1.expect)(page.locator('.usage-section h4', { hasText: 'Interactive sessions' })).toHaveCount(1);
    await (0, fixtures_js_1.expect)(section.locator('[data-bots-partial]')).toHaveCount(0);
    // A native button: Enter opens the stopped bot, resolved on its host before Usage closes.
    await section.locator('.usage-bar-row').first().focus();
    await page.keyboard.press('Enter');
    await (0, fixtures_js_1.expect)(page.locator('.main')).not.toHaveClass(/usage-open/);
    await fixtures_js_1.expect.poll(() => page.evaluate(() => fixtureApp.features.sessionState.captureSelection())).toMatchObject({ id: fixtures_js_1.CHILD, host: fleet.peer.hostId });
    await (0, fixtures_js_1.expect)(page.locator('#messages')).toContainText('peer child transcript');
    // A bot no host can resolve leaves Usage open rather than closing onto nothing.
    await page.evaluate(() => fixtureApp.features.usageController.open());
    await section.locator('.usage-bar-row').nth(1).click();
    await page.waitForLoadState('networkidle');
    await (0, fixtures_js_1.expect)(page.locator('.main')).toHaveClass(/usage-open/);
});
(0, fixtures_js_1.test)('usage replaced chart and model actions retire along with closed session rows', async ({ page, fleet }) => {
    await mockSummary(page);
    await page.evaluate(() => fixtureApp.features.usageController.open());
    await (0, fixtures_js_1.expect)(page.locator('#usageChart .usage-col')).toHaveCount(2);
    await page.evaluate(() => {
        window.oldUsageBar = document.querySelector('#usageChart .usage-col');
        window.oldUsageModel = document.querySelector('[data-model-ref]');
    });
    await page.locator('[data-stack="buckets"]').click();
    await page.evaluate(() => {
        fixtureElement(window.oldUsageBar, 'old usage bar').dispatchEvent(new MouseEvent('click', { bubbles: true }));
        fixtureElement(window.oldUsageModel, 'old usage model').click();
    });
    await (0, fixtures_js_1.expect)(page.locator('.usage-day-detail')).toHaveCount(0);
    await (0, fixtures_js_1.expect)(page.locator('.usage-filter-note')).toHaveCount(0);
    await page.locator('#usageChart .usage-col').first().click();
    await (0, fixtures_js_1.expect)(page.locator('.usage-day-detail')).toBeVisible();
    await page.evaluate(() => {
        window.oldDayClose = document.querySelector('[data-close-day]');
        window.oldUsageSession = document.querySelector('.usage-row[data-session-id]');
        fixtureApp.features.usageController.close();
        fixtureElement(window.oldDayClose, 'old day close').click();
        fixtureElement(window.oldUsageSession, 'old usage session').click();
    });
    await (0, fixtures_js_1.expect)(page.locator('.main')).not.toHaveClass(/usage-open/);
    await (0, fixtures_js_1.expect)(page.locator('.session-item.active')).toHaveCount(0);
});
(0, fixtures_js_1.test)('usage disposal stops indexing, resize and retained controls', async ({ page, fleet }) => {
    await page.clock.install();
    let reads = 0;
    await page.route('**/api/usage-summary?*', route => { reads++; return route.fulfill({ json: summary('30', true) }); });
    await page.evaluate(() => fixtureApp.features.usageController.open());
    await (0, fixtures_js_1.expect)(page.locator('.usage-kpis')).toBeVisible();
    await page.evaluate(() => {
        window.oldRange = document.querySelector('[data-range="all"]');
        window.dispatchEvent(new Event('resize'));
        fixtureApp.features.usageController.dispose();
        fixtureElement(window.oldRange, 'old usage range').click();
        window.dispatchEvent(new Event('resize'));
    });
    const before = reads;
    await page.clock.runFor(2000);
    (0, fixtures_js_1.expect)(reads).toBe(before);
    await (0, fixtures_js_1.expect)(page.locator('.main')).not.toHaveClass(/usage-open/);
    await (0, fixtures_js_1.expect)(page.locator('#usageTooltip')).toHaveCount(0);
});
(0, fixtures_js_1.test)('providers section surfaces TTFT, effective and streaming tok/s, protocol/plan/TTL metadata, and filters by provider', async ({ page, fleet }) => {
    void fleet;
    const providerBucket = {
        ...bucket,
        genOutput: 300, genMs: 10000, streamOutput: 300, streamMs: 6000,
        ttftCount: 2, ttftMs: 4000, slowestTtftMs: 2500, fastCalls: 1,
    };
    const requestedModels = [];
    await page.route('**/api/usage-summary?*', route => {
        const url = new URL(route.request().url());
        requestedModels.push(url.searchParams.get('models'));
        return route.fulfill({ json: {
                range: '30', indexing: false, totals: providerBucket,
                groups: {
                    providers: [{ ...providerBucket, key: 'google-antigravity', provider: 'google-antigravity', apis: ['acp'], models: ['google-antigravity/gemini-4-carbon'], modelCount: 1 }],
                    models: [{ ...providerBucket, key: 'google-antigravity/gemini-4-carbon', provider: 'google-antigravity', model: 'gemini-4-carbon', apis: ['acp'] }],
                    workspaces: [], sessions: [],
                },
                daily: ['2026-09-08', '2026-09-09'].map(day => ({ ...providerBucket, day, models: [{ ref: 'google-antigravity/gemini-4-carbon', provider: 'google-antigravity', model: 'gemini-4-carbon', cost: 0.5, calls: 2 }] })),
            } });
    });
    await page.route('**/api/usage-limits', route => route.fulfill({ json: {
            harnesses: [{ harness: 'agy', label: 'Antigravity', reports: [{
                            provider: 'google-antigravity', planType: 'Google AI Ultra',
                            limits: [{ label: '5 hours', windowLabel: '5 hours', usedFraction: 0.15 }],
                        }] }],
        } }));
    await page.route('**/api/cache-lifetimes', route => route.fulfill({ json: { identities: [{
                    api: 'acp', provider: 'google-antigravity', model: 'gemini-4-carbon', source: 'builtin',
                    effective: { retentionMs: 300000, retention: '5m', basis: 'estimate' },
                    probes: { total: 2, hits: 1, misses: 1, maxHitGapMs: 60000, minMissGapMs: 600000, lastAt: 1 },
                    gates: [{ id: 'support', pass: false, value: 2, need: 30 }],
                    points: [[60000, 1], [600000, 0]],
                }] } }));
    await page.evaluate(() => fixtureApp.features.usageController.open());
    const providerRow = page.locator('.usage-provider-row');
    await (0, fixtures_js_1.expect)(providerRow).toContainText('google-antigravity');
    await (0, fixtures_js_1.expect)(providerRow).toContainText('Google AI Ultra · ACP · 1 model · 2 fast calls · 5m TTL · 15% 5 hours quota');
    await (0, fixtures_js_1.expect)(providerRow).toContainText('30 tok/s (50 tok/s stream) · 2.0s TTFT');
    await (0, fixtures_js_1.expect)(page.locator('.usage-perf-line')).toContainText('Effective 30 tok/s · Streaming 50 tok/s · TTFT 2.0s avg');
    await providerRow.click();
    await fixtures_js_1.expect.poll(() => requestedModels.includes('google-antigravity/gemini-4-carbon')).toBe(true);
});
(0, fixtures_js_1.test)('weekly plan-limit breakdown fits 390x844 mobile, excludes 5h bars, and surfaces estimates in stats and response details', async ({ page, fleet }) => {
    await mockSummary(page);
    const now = Date.now(), reset = now + 5 * 86_400_000;
    await page.route('**/api/usage-limits', route => route.fulfill({ json: {
            harnesses: [
                { harness: 'omp', label: 'OMP', reports: [
                        { provider: 'anthropic', limits: [
                                { id: 'anthropic:5h', label: 'Claude 5 Hour', windowLabel: '5 hours', usedFraction: 0.2, resetsAt: now + 7_200_000, depletesAt: now + 7_200_000 },
                                { id: 'anthropic:7d', label: 'Claude 7 Day', windowLabel: '7 days', usedFraction: 0.31, resetsAt: reset, depletesAt: reset },
                            ] },
                        { provider: 'openai-codex', planType: 'pro', limits: [
                                { id: 'openai-codex:primary', label: '7 days', windowLabel: '7 days', usedFraction: 0.86, resetsAt: reset, depletesAt: now + 8 * 3_600_000 },
                            ] },
                    ] },
                { harness: 'agy', label: 'Antigravity', reports: [
                        { provider: 'google-antigravity', planType: 'Google AI Ultra', limits: [
                                { id: 'gemini-5h', label: '5 hours', windowLabel: '5 hours', usedFraction: 0.05, resetsAt: now + 7_200_000 },
                                { id: 'gemini-weekly', label: '7 days', windowLabel: '7 days', usedFraction: 0.12, resetsAt: reset },
                            ] },
                    ] },
            ],
        } }));
    await page.route('**/api/plan-limits', route => route.fulfill({ json: {
            generatedAt: now, indexing: false,
            unattributedHosts: [{ hostId: 'phone', label: 'phone', reason: 'sleeping' }],
            rates: [
                { provider: 'anthropic', limitId: 'anthropic:7d', label: 'Claude 7 Day', fractionPerUsd: 0.001, usdPerPercent: 10, usedFraction: 0.31, calibrated: true },
                { provider: 'openai-codex', limitId: 'openai-codex:primary', label: '7 days', fractionPerUsd: 0.003, usdPerPercent: 3.33, usedFraction: 0.86, calibrated: true },
                { provider: 'google-antigravity', limitId: 'gemini-weekly', label: '7 days', fractionPerUsd: 0.002, usdPerPercent: 5, usedFraction: 0.12, calibrated: false },
            ],
            windows: [
                {
                    account: 'default', provider: 'anthropic', limitId: 'anthropic:7d', label: 'Claude 7 Day', planType: null,
                    sliding: false, usedFraction: 0.31, resetsAt: reset, sampledAt: now,
                    calibration: { status: 'calibrated', fractionPerUsd: 0.001, usdPerPercent: 10, intervals: 14, needIntervals: 5, scaled: false },
                    observedSpendUsd: 185, attributedFraction: 0.185, externalFraction: 0.125,
                    rows: [
                        { id: fixtures_js_1.CHILD, name: 'Ops Bot with a long descriptive name that truncates cleanly', hostId: fleet.peer.hostId, hostLabel: 'Peer', harnessId: 'bot', isBot: true, spendUsd: 145, shareOfObserved: 0.78, estFraction: 0.145, handoverSpendUsd: 12, handoverFraction: 0.012, calls: 88 },
                        { id: fixtures_js_1.ROOT, name: 'Shared usage session', hostId: fleet.self.hostId, hostLabel: 'Self', harnessId: 'pi', isBot: false, spendUsd: 40, shareOfObserved: 0.22, estFraction: 0.04, handoverSpendUsd: 0, handoverFraction: null, calls: 15 },
                    ],
                    otherRow: null,
                },
                {
                    account: 'default', provider: 'openai-codex', limitId: 'openai-codex:primary', label: '7 days', planType: 'pro',
                    sliding: false, usedFraction: 0.86, resetsAt: reset, sampledAt: now,
                    calibration: { status: 'calibrated', fractionPerUsd: 0.003, usdPerPercent: 3.33, intervals: 8, needIntervals: 5, scaled: false },
                    observedSpendUsd: 150, attributedFraction: 0.33, externalFraction: 0.53, fastSpendUsd: 70, fastUsdPerPercent: 1.67,
                    rows: [
                        { id: fixtures_js_1.ROOT, name: 'Codex refactor session', hostId: fleet.self.hostId, hostLabel: 'Self', harnessId: 'omp', isBot: false, spendUsd: 110, shareOfObserved: 0.6, estFraction: 0.2, handoverSpendUsd: 0, handoverFraction: null, calls: 52, fastSpendUsd: 30 },
                        { id: fixtures_js_1.CHILD, name: 'Astra fast-mode worker with a long descriptive name', hostId: fleet.peer.hostId, hostLabel: 'Peer', harnessId: 'bot', isBot: true, spendUsd: 40, shareOfObserved: 0.4, estFraction: 0.13, handoverSpendUsd: 6, handoverFraction: 0.01, calls: 20, fastSpendUsd: 40 },
                    ],
                    otherRow: null,
                },
                {
                    account: 'default', provider: 'google-antigravity', limitId: 'gemini-weekly', label: '7 days', planType: 'Google AI Ultra',
                    sliding: true, usedFraction: 0.12, resetsAt: reset, sampledAt: now,
                    calibration: { status: 'learning', fractionPerUsd: null, usdPerPercent: null, intervals: 2, needIntervals: 5, scaled: false },
                    observedSpendUsd: 18, attributedFraction: null, externalFraction: null,
                    rows: [{ id: fixtures_js_1.ROOT, name: 'Gemini design pass', hostId: fleet.self.hostId, hostLabel: 'Self', harnessId: 'agy', isBot: false, spendUsd: 18, shareOfObserved: 1, estFraction: null, handoverSpendUsd: 0, handoverFraction: null, calls: 9 }],
                    otherRow: null,
                },
            ],
        } }));
    await page.route('**/api/sessions/*/stats', route => route.fulfill({ json: {
            model: 'claude-opus-5-5', providers: ['claude-code'], apis: ['anthropic-messages'],
            userMessages: 10, assistantMessages: 10, toolCalls: 4, compactions: 0,
            tokens: { input: 5000, output: 2000, cacheRead: 90000, cacheWrite: 12000 },
            cost: 2450, costs: { input: 50, output: 400, cacheRead: 1000, cacheWrite: 1000, total: 2450 },
            planLimit: [{ provider: 'anthropic', limitId: 'anthropic:7d', label: 'Claude 7 Day', calibrated: true, estimatedFraction: 2.45, currentWeekFraction: 0.0245, handoverFraction: 0.0024, avgTurnFraction: 0.00245, usdPerPercent: 10 }],
        } }));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => fixtureApp.features.usageController.open());
    await page.locator('[data-usage-tab="limits"]').click();
    await (0, fixtures_js_1.expect)(page.locator('.plan-limit-breakdown')).toHaveCount(3);
    const localTime = await page.evaluate(ms => new Date(ms).toLocaleString(undefined, {
        weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }), now + 8 * 3_600_000);
    await (0, fixtures_js_1.expect)(page.locator('.usage-limit-eta')).toHaveText(['lasts to reset', 'lasts to reset', `runs out ~${localTime}`]);
    await (0, fixtures_js_1.expect)(page.locator('.usage-limits-provider', { hasText: 'google-antigravity' }).locator('.usage-limit-eta')).toHaveCount(0);
    (0, fixtures_js_1.expect)(await page.locator('.usage-limit-head').evaluateAll(rows => rows.every(row => row.scrollWidth <= row.clientWidth))).toBe(true);
    await page.screenshot({ path: fixtures_js_1.test.info().outputPath('limits-depletion-390.png') });
    await page.locator('.plan-limit-breakdown .plan-limit-summary').first().click();
    const first = page.locator('.plan-limit-breakdown').first();
    await (0, fixtures_js_1.expect)(first).toContainText('incl. 1.2% handover');
    await (0, fixtures_js_1.expect)(first).toContainText('External / unattributed');
    await (0, fixtures_js_1.expect)(first).toContainText('phone sleeping');
    await (0, fixtures_js_1.expect)(first).toContainText('~14.5%');
    await (0, fixtures_js_1.expect)(page.locator('.plan-limit-breakdown').nth(2)).toContainText('Learning… (2/5 intervals)');
    await (0, fixtures_js_1.expect)(page.locator('.plan-limit-breakdown').nth(2)).toContainText('100% of observed spend');
    const codexBreakdown = page.locator('.plan-limit-breakdown').nth(1);
    await codexBreakdown.locator('.plan-limit-summary').click();
    await (0, fixtures_js_1.expect)(codexBreakdown.locator('.plan-limit-meta')).toHaveText('~$3.33/1% · fast ~$1.67/1% · 8 intervals');
    await (0, fixtures_js_1.expect)(codexBreakdown.locator('.plan-limit-fast')).toHaveText(['fast ~$30.00', 'fast']);
    await (0, fixtures_js_1.expect)(codexBreakdown.locator('.plan-limit-row-sub').nth(1)).toHaveText('fast · Peer · bot · incl. 1.0% handover');
    (0, fixtures_js_1.expect)(await codexBreakdown.locator('.plan-limit-row-btn').evaluateAll(rows => rows.every(row => row.scrollWidth <= row.clientWidth))).toBe(true);
    (0, fixtures_js_1.expect)(await page.locator('#usageViewBody').evaluate(body => body.scrollWidth <= body.clientWidth)).toBe(true);
    await page.screenshot({ path: fixtures_js_1.test.info().outputPath('plan-limits-fast-390.png') });
    // Click a session row from the breakdown -> closes Usage and opens that session; check stats leads with this-week figure (S3)
    await first.locator('[data-pl-session-id]').nth(1).click();
    await (0, fixtures_js_1.expect)(page.locator('.main')).not.toHaveClass(/usage-open/);
    await page.evaluate(() => fixtureApp.features.sessionInfo.openStats());
    await (0, fixtures_js_1.expect)(page.locator('#statsBody')).toContainText('Estimated weekly limit');
    await (0, fixtures_js_1.expect)(page.locator('#statsBody')).toContainText('~2.45% of Claude 7 Day this week');
    await (0, fixtures_js_1.expect)(page.locator('#statsBody')).toContainText('incl. 0.2% handover');
    await page.evaluate(() => fixtureApp.features.sessionInfo.closeStats());
    // Response details popup shows ~X.XX% for an assistant response
    await page.evaluate(() => {
        const html = fixtureApp.features.responseDetailsController.button({
            role: 'assistant', provider: 'claude-code', model: 'claude-opus-5-5', durationMs: 4200, outputTokens: 320,
            usage: { input: 200, output: 320, cacheRead: 25000, cacheWrite: 1200, cost: { input: 0.01, output: 0.12, cacheRead: 0.05, cacheWrite: 0.07, total: 0.25 } },
        });
        const host = document.createElement('div');
        host.innerHTML = html;
        const btn = host.querySelector('.message-metadata-btn');
        document.body.appendChild(btn);
        btn.click();
        btn.remove();
    });
    await (0, fixtures_js_1.expect)(page.locator('#responseDetailsBody')).toContainText('Estimated weekly limit');
    await (0, fixtures_js_1.expect)(page.locator('#responseDetailsBody')).toContainText('~0.03% of Claude 7 Day');
});
(0, fixtures_js_1.test)('accounts without usage render as one "no usage data" row per provider, not duplicating providers with usage', async ({ page, fleet }) => {
    void fleet;
    await mockSummary(page);
    await page.route('**/api/usage-limits', route => route.fulfill({ json: { harnesses: [{
                    harness: 'omp', label: 'OMP', accountsWithoutUsage: ['opencode-go', 'anthropic', 'opencode-go'],
                    reports: [{ provider: 'anthropic', limits: [{ label: '7 days', windowLabel: '7 days', usedFraction: 0.3 }] }],
                }] } }));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => fixtureApp.features.usageController.open());
    await page.locator('[data-usage-tab="limits"]').click();
    const noData = page.locator('.usage-limits-no-data');
    await (0, fixtures_js_1.expect)(noData).toHaveCount(1);
    await (0, fixtures_js_1.expect)(noData).toHaveText('opencode-go no usage data');
    await (0, fixtures_js_1.expect)(noData.locator('.usage-limit-track')).toHaveCount(0);
    await (0, fixtures_js_1.expect)(page.locator('.usage-limits-provider-name', { hasText: 'anthropic' })).toHaveCount(1);
    (0, fixtures_js_1.expect)(await page.locator('#usageViewBody').evaluate(body => body.scrollWidth <= body.clientWidth)).toBe(true);
    if (process.env.PI_DISH_SHOT)
        await page.screenshot({ path: process.env.PI_DISH_SHOT });
});
(0, fixtures_js_1.test)('empty plan-limit rates are cached by timestamp across repeated Response Details opens (S4)', async ({ page, fleet }) => {
    void fleet;
    let planLimitFetches = 0;
    await page.route('**/api/plan-limits', route => {
        planLimitFetches++;
        return route.fulfill({ json: { generatedAt: Date.now(), indexing: false, windows: [], rates: [], unattributedHosts: [] } });
    });
    await page.reload();
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => {
        const html = fixtureApp.features.responseDetailsController.button({
            role: 'assistant', provider: 'claude-code', model: 'claude-opus-5-5', durationMs: 1200, outputTokens: 100,
            usage: { input: 100, output: 100, cacheRead: 0, cacheWrite: 0, cost: { input: 0.01, output: 0.02, cacheRead: 0, cacheWrite: 0, total: 0.03 } },
        });
        const host = document.createElement('div');
        host.innerHTML = html;
        const btn = host.querySelector('.message-metadata-btn');
        btn.id = 'test-resp-btn';
        document.body.appendChild(btn);
        btn.click();
    });
    await fixtures_js_1.expect.poll(() => planLimitFetches).toBe(1);
    await page.evaluate(() => {
        fixtureApp.features.responseDetailsController.close();
        const btn = document.getElementById('test-resp-btn');
        btn.click();
        btn.remove();
    });
    await page.waitForTimeout(100);
    (0, fixtures_js_1.expect)(planLimitFetches).toBe(1);
});
(0, fixtures_js_1.test)('Reset learning confirms, posts one account group to the hub, shows learning again, and explains an older hub', async ({ page, fleet }) => {
    void fleet;
    await mockSummary(page);
    const now = Date.now(), reset = now + 5 * 86_400_000;
    await page.route('**/api/host', async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        body.capabilities = { ...body.capabilities, planLimitsHub: true, planLimitsReset: true };
        await route.fulfill({ response, json: body });
    });
    await page.route('**/api/usage-limits', route => route.fulfill({ json: { harnesses: [{ harness: 'omp', label: 'OMP', reports: [
                        { provider: 'openai-codex', planType: 'pro', limits: [{ id: 'openai-codex:primary', label: '7 days', windowLabel: '7 days', usedFraction: 0.4, resetsAt: reset }] },
                    ] }] } }));
    let resetAt = null;
    const codexWindow = () => ({
        account: 'default', provider: 'openai-codex', limitId: 'openai-codex:primary', label: '7 days', planType: 'pro',
        sliding: false, usedFraction: 0.4, resetsAt: reset, sampledAt: now,
        calibration: resetAt == null
            ? { status: 'calibrated', fractionPerUsd: 0.003, usdPerPercent: 3.33, intervals: 8, needIntervals: 5, scaled: false }
            : { status: 'learning', fractionPerUsd: null, usdPerPercent: null, intervals: 0, needIntervals: 5, scaled: false, resetAt },
        observedSpendUsd: 50, attributedFraction: null, externalFraction: null,
        rows: [{ id: fixtures_js_1.ROOT, name: 'Codex session', hostId: '', hostLabel: '', harnessId: 'omp', isBot: false, spendUsd: 50, shareOfObserved: 1, estFraction: null, handoverSpendUsd: 0, handoverFraction: null, calls: 9 }],
        otherRow: null,
    });
    await page.route('**/api/plan-limits', route => route.fulfill({ json: { generatedAt: now, indexing: false, unattributedHosts: [], rates: [], windows: [codexWindow()] } }));
    const posts = [];
    let resetStatus = 200;
    await page.route('**/api/plan-limits/reset', route => {
        posts.push({ body: route.request().postDataJSON(), client: route.request().headers()['x-pi-dish-client'] });
        if (resetStatus !== 200)
            return route.fulfill({ status: resetStatus, contentType: 'text/html', body: 'Cannot POST /api/plan-limits/reset' });
        resetAt = Date.now();
        return route.fulfill({ json: { ok: true, reset: { account: 'default', provider: 'openai-codex', limitId: null, at: resetAt } } });
    });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => fixtureApp.features.usageController.open());
    await page.locator('[data-usage-tab="limits"]').click();
    const breakdown = page.locator('.plan-limit-breakdown');
    await breakdown.locator('.plan-limit-summary').click();
    await breakdown.getByRole('button', { name: 'Relearn openai-codex estimates' }).click();
    await (0, fixtures_js_1.expect)(breakdown).toContainText('Reset all openai-codex estimates?');
    await (0, fixtures_js_1.expect)(breakdown).toContainText('This does not reset quota.');
    (0, fixtures_js_1.expect)(await page.locator('#usageViewBody').evaluate(body => body.scrollWidth <= body.clientWidth)).toBe(true);
    await breakdown.getByRole('button', { name: 'Cancel' }).click();
    await (0, fixtures_js_1.expect)(breakdown.getByRole('button', { name: 'Relearn openai-codex estimates' })).toBeVisible();
    (0, fixtures_js_1.expect)(posts).toHaveLength(0);
    await breakdown.getByRole('button', { name: 'Relearn openai-codex estimates' }).click();
    await breakdown.getByRole('button', { name: 'Reset estimates', exact: true }).click();
    await (0, fixtures_js_1.expect)(breakdown).toContainText('Learning restarted for openai-codex');
    await (0, fixtures_js_1.expect)(breakdown.locator('.plan-limit-meta')).toContainText('Learning… (0/5 intervals) · reset');
    (0, fixtures_js_1.expect)(posts).toEqual([{ body: { accountGroup: 'openai-codex' }, client: '1' }]);
    if (process.env.PI_DISH_SHOT)
        await page.screenshot({ path: process.env.PI_DISH_SHOT });
    // A hub from before resets answers 404: the control explains instead of failing silently.
    resetStatus = 404;
    await breakdown.getByRole('button', { name: 'Relearn openai-codex estimates' }).click();
    await breakdown.getByRole('button', { name: 'Reset estimates', exact: true }).click();
    await (0, fixtures_js_1.expect)(breakdown.locator('.plan-limit-note-error')).toContainText('cannot reset plan-limit learning');
    await (0, fixtures_js_1.expect)(breakdown.getByRole('button', { name: 'Relearn openai-codex estimates' })).toBeVisible();
    (0, fixtures_js_1.expect)(errors).toEqual([]);
});
