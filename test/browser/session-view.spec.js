// Generated test/tool from test/browser/session-view.spec.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const fixtures_js_1 = require("./fixtures.js");
(0, fixtures_js_1.test)('late resume-model options cannot replace the picker for a newly selected host', async ({ page, fleet }) => {
    await fleet.select(fleet.self);
    await page.evaluate(() => {
        window.fixtureSessionListPatch(fixtureCurrentSession().id, { harnessId: 'omp' });
        const original = fixtureApp.features.apiTransport.request;
        fixtureApp.features.apiTransport.request = (host, path, init) => path.startsWith('/api/models') ? new Promise(resolve => { window.finishResumeModels = resolve; }) : original(host, path, init);
        window.oldResumeModels = fixtureApp.features.sessionResume.load(fixtureCurrentSession());
    });
    await fleet.select(fleet.peer);
    await page.evaluate(() => { window.finishResumeModels(new Response(JSON.stringify([{ provider: 'fixture', id: 'old' }]))); return window.oldResumeModels; });
    await (0, fixtures_js_1.expect)(page.locator('#resumeModelWrap')).toBeHidden();
    await (0, fixtures_js_1.expect)(page.locator('#resumeModelSelect')).not.toContainText('fixture/old');
});
(0, fixtures_js_1.test)('resume serializes a captured target and cannot navigate the replacement selection', async ({ page, fleet }) => {
    await fleet.select(fleet.self);
    await page.evaluate(() => {
        window.resumeCalls = [];
        window.resumeNavigations = [];
        window.resumeStatuses = [];
        window.ownedResume = PiDishBrowser.createSessionResume({ document, sessionState: fixtureApp.features.sessionState, endpoint: () => ({ base: 'http://captured' }), target: () => ({ type: 'tmux', socket: 'fixture', tmuxSession: 'captured' }),
            request: (...args) => new Promise(resolve => window.resumeCalls.push({ args, resolve })), refresh: async () => { }, select: (...args) => window.resumeNavigations.push(args), status: (...args) => window.resumeStatuses.push(args) });
        window.resumeFirst = window.ownedResume.resume();
        void window.ownedResume.resume();
    });
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.resumeCalls.length)).toBe(1);
    (0, fixtures_js_1.expect)(await page.evaluate(() => {
        const call = fixtureElement(window.resumeCalls[0], 'resume call');
        const body = call.args[2]?.body;
        if (typeof body !== 'string')
            throw new Error('Resume call lacks JSON body');
        return JSON.parse(body);
    })).toEqual({ target: { type: 'tmux', socket: 'fixture', tmuxSession: 'captured' } });
    await fleet.select(fleet.peer);
    await page.evaluate(id => { fixtureElement(window.resumeCalls[0], 'resume call').resolve(new Response(JSON.stringify({ id }))); return window.resumeFirst; }, fixtures_js_1.ROOT);
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.resumeNavigations)).toEqual([]);
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.resumeStatuses.length)).toBe(1);
});
(0, fixtures_js_1.test)('resume disposal retires late response effects and changed endpoints retire picker data', async ({ page, fleet }) => {
    await fleet.select(fleet.self);
    await page.evaluate(() => {
        window.fixtureSessionListPatch(fixtureCurrentSession().id, { harnessId: 'omp' });
        window.resumeEndpoint = { base: 'http://original' };
        window.resumeResponses = [];
        window.resumeEffects = [];
        window.ownedResume = PiDishBrowser.createSessionResume({ document, sessionState: fixtureApp.features.sessionState, endpoint: () => window.resumeEndpoint, target: () => null,
            request: (...args) => new Promise(resolve => window.resumeResponses.push({ args, resolve })), refresh: async () => window.resumeEffects.push('refresh'), select: () => window.resumeEffects.push('select'), status() { } });
        window.oldPicker = window.ownedResume.load(fixtureCurrentSession());
        window.resumeEndpoint = { base: 'http://new' };
        fixtureElement(window.resumeResponses[0], 'resume response').resolve(new Response(JSON.stringify([{ provider: 'fixture', id: 'old' }])));
    });
    await page.evaluate(() => window.oldPicker);
    await (0, fixtures_js_1.expect)(page.locator('#resumeModelSelect')).not.toContainText('fixture/old');
    await page.evaluate(id => { window.disposedResume = window.ownedResume.resume(); window.ownedResume.dispose(); fixtureElement(window.resumeResponses[1], 'disposed resume response').resolve(new Response(JSON.stringify({ id }))); return window.disposedResume; }, fixtures_js_1.ROOT);
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.resumeEffects)).toEqual([]);
});
(0, fixtures_js_1.test)('list ingress omits malformed presentation fields before header rendering and escapes names', async ({ page, fleet }) => {
    await page.route(`${fleet.self.base}/api/sessions?**`, route => route.fulfill({ json: {
            active: [], previous: [{ id: fixtures_js_1.ROOT, name: '<img src=x>', model: null, cwd: {}, contextPercent: {}, contextTokens: 'not numeric', turnInProgress: 1 }],
        } }));
    await page.evaluate(() => fixtureApp.features.sidebarLists.load(undefined, { withPrevious: true }));
    // Inspect the list before transcript metadata legitimately refreshes the header.
    (0, fixtures_js_1.expect)(await page.evaluate(({ id, host }) => {
        const row = fixtureElement(fixtureApp.features.sessionState.findSession(id, host), 'session row');
        return { cwd: row.cwd, contextPercent: row.contextPercent, contextTokens: row.contextTokens, turnInProgress: row.turnInProgress };
    }, { id: fixtures_js_1.ROOT, host: fleet.self.hostId })).toEqual({ cwd: undefined, contextPercent: undefined, contextTokens: undefined, turnInProgress: undefined });
    await page.route(`${fleet.self.base}/api/sessions/${fixtures_js_1.ROOT}/messages?**`, route => route.fulfill({ json: { messages: [], session: {} } }));
    await fleet.select(fleet.self);
    await (0, fixtures_js_1.expect)(page.locator('#sessionName')).toHaveText('<img src=x>');
    await (0, fixtures_js_1.expect)(page.locator('#sessionName img')).toHaveCount(0);
    await (0, fixtures_js_1.expect)(page.locator('#sessionContext')).toHaveText('0%');
});
(0, fixtures_js_1.test)('composer cache countdown aligns with context and becomes a cold-cache glyph after expiry', async ({ page, fleet }) => {
    await page.evaluate(({ id, host }) => window.fixtureSessionListPatch(id, { isActive: true }, host), { id: fixtures_js_1.ROOT, host: fleet.self.hostId });
    await fleet.select(fleet.self);
    await page.evaluate(() => window.fixtureSessionListPatch(fixtureCurrentSession().id, { cacheExpiry: {
            refreshedAt: Date.now(), expiresAt: Date.now() + 4 * 60_000, retentionMs: 5 * 60_000,
            retention: '5m', basis: 'fixed', identity: 'fixture',
        } }));
    await (0, fixtures_js_1.expect)(page.locator('#sessionCache')).toBeVisible();
    await (0, fixtures_js_1.expect)(page.locator('#sessionCache')).toHaveText(/^~4m$/);
    await (0, fixtures_js_1.expect)(page.locator('#sessionCache')).toHaveClass(/\bwarning\b/);
    const centers = await page.locator('#sessionCache, #sessionContext').evaluateAll(elements => elements.map(element => { const box = element.getBoundingClientRect(); return box.top + box.height / 2; }));
    (0, fixtures_js_1.expect)(Math.abs(centers[0] - centers[1])).toBeLessThanOrEqual(1);
    await page.evaluate(() => window.fixtureSessionListPatch(fixtureCurrentSession().id, { cacheExpiry: {
            refreshedAt: Date.now() - 6 * 60_000, expiresAt: Date.now() - 60_000, retentionMs: 5 * 60_000,
            retention: '5m', basis: 'fixed', identity: 'fixture',
        } }));
    await (0, fixtures_js_1.expect)(page.locator('#sessionCache')).toHaveText('❄');
    await (0, fixtures_js_1.expect)(page.locator('#sessionCache')).toHaveClass(/\bcold\b/);
    await (0, fixtures_js_1.expect)(page.locator('#sessionCache')).toHaveAttribute('aria-label', /Cache likely cold/);
});
(0, fixtures_js_1.test)('the composer fast-mode bolt follows live state: hidden when ineligible, filled when enabled', async ({ page, fleet }) => {
    await page.evaluate(({ id, host }) => window.fixtureSessionListPatch(id, { isActive: true }, host), { id: fixtures_js_1.ROOT, host: fleet.self.hostId });
    await fleet.select(fleet.self);
    // The fixture session is Pi: no service-tier control, so no bolt.
    await (0, fixtures_js_1.expect)(page.locator('#sessionFast')).toBeHidden();
    await page.evaluate(() => window.fixtureSessionListPatch(fixtureCurrentSession().id, {
        harnessId: 'omp', isActive: true,
        capabilities: { ...fixtureCurrentSession().capabilities, fastMode: true },
        fastMode: { available: true, enabled: false, active: false, mode: 'off', ultrafastAvailable: true },
    }));
    await (0, fixtures_js_1.expect)(page.locator('#sessionFast')).toBeVisible();
    await (0, fixtures_js_1.expect)(page.locator('#sessionFast')).not.toHaveClass(/\bon\b/);
    await (0, fixtures_js_1.expect)(page.locator('#sessionFast')).not.toHaveClass(/\bultra\b/);
    await (0, fixtures_js_1.expect)(page.locator('#sessionFast')).toHaveAttribute('aria-pressed', 'false');
    await (0, fixtures_js_1.expect)(page.locator('#sessionFast')).toHaveAttribute('title', /Fast mode off \(click to enable\)/);
    await page.evaluate(() => window.fixtureSessionListPatch(fixtureCurrentSession().id, { fastMode: { available: true, enabled: true, active: true, mode: 'fast', ultrafastAvailable: true } }));
    await (0, fixtures_js_1.expect)(page.locator('#sessionFast')).toHaveClass(/\bon\b/);
    await (0, fixtures_js_1.expect)(page.locator('#sessionFast')).not.toHaveClass(/\bultra\b/);
    await (0, fixtures_js_1.expect)(page.locator('#sessionFast')).toHaveAttribute('aria-pressed', 'true');
    await (0, fixtures_js_1.expect)(page.locator('#sessionFast')).toHaveAttribute('title', /priority service tier.*click to switch to ultrafast/);
    await page.evaluate(() => window.fixtureSessionListPatch(fixtureCurrentSession().id, { fastMode: { available: true, enabled: true, active: true, mode: 'ultrafast', ultrafastAvailable: true } }));
    await (0, fixtures_js_1.expect)(page.locator('#sessionFast')).toHaveClass(/\bon\b/);
    await (0, fixtures_js_1.expect)(page.locator('#sessionFast')).toHaveClass(/\bultra\b/);
    await (0, fixtures_js_1.expect)(page.locator('#sessionFast')).toHaveAttribute('aria-pressed', 'true');
    await (0, fixtures_js_1.expect)(page.locator('#sessionFast')).toHaveAttribute('title', /ultrafast service tier.*click to disable/);
    // A model change to an ineligible one withdraws the toggle entirely.
    await page.evaluate(() => window.fixtureSessionListPatch(fixtureCurrentSession().id, { fastMode: { available: false, enabled: false, active: false, mode: 'off', ultrafastAvailable: false } }));
    await (0, fixtures_js_1.expect)(page.locator('#sessionFast')).toBeHidden();
});
(0, fixtures_js_1.test)('restored same-host tool panels retain their node and duration after a new selection generation', async ({ page, fleet }) => {
    await fleet.select(fleet.self);
    await page.evaluate(() => {
        fixtureApp.features.liveToolsController.append({ toolCallId: 'cached-tool', toolName: 'Bash', startedAt: Date.now() - 1000 });
        window.cachedTool = document.querySelector('[data-tool-call-id="cached-tool"]');
        const tool = fixtureElement(window.cachedTool, 'cached tool');
        tool.open = true;
        tool.remove();
        fixtureApp.features.liveToolsController.clear(fixtureElement(document.getElementById('messages'), '#messages'));
        fixtureApp.features.sessionState.advanceSelection();
        fixtureElement(document.getElementById('messages'), '#messages').append(tool);
        fixtureApp.features.liveToolsController.update({ toolCallId: 'cached-tool', partialResult: { content: [{ type: 'text', text: 'restored output' }] } });
    });
    await (0, fixtures_js_1.expect)(page.locator('[data-tool-call-id="cached-tool"]')).toHaveCount(1);
    (0, fixtures_js_1.expect)(await page.evaluate(() => document.querySelector('[data-tool-call-id="cached-tool"]') === window.cachedTool)).toBe(true);
    await page.evaluate(() => fixtureApp.features.liveToolsController.finish({ toolCallId: 'cached-tool', result: { content: [{ type: 'text', text: 'done' }] } }));
    await (0, fixtures_js_1.expect)(page.locator('[data-tool-call-id="cached-tool"]')).toHaveCount(1);
    await (0, fixtures_js_1.expect)(page.locator('[data-tool-call-id="cached-tool"] .duration')).toContainText(/./);
});
(0, fixtures_js_1.test)('a transcript with math paints before the KaTeX bundle arrives', async ({ page, fleet }) => {
    let script = null, styles = null;
    await page.route('**/vendor/katex.min.js*', route => { script = route; });
    await page.route('**/vendor/katex.min.css*', route => { styles = route; });
    await page.route(`${fleet.self.base}/api/sessions/${fixtures_js_1.ROOT}/messages?**`, route => route.fulfill({ json: { messages: [{ role: 'assistant', index: 0, content: 'answer $x$ here' }], session: {} } }));
    await page.evaluate(({ id, host }) => fixtureApp.features.sessionView.select(id, { host, forceTranscriptReload: true }), { id: fixtures_js_1.ROOT, host: fleet.self.hostId });
    // Selecting must not gate the transcript on the math assets it requested.
    await (0, fixtures_js_1.expect)(page.locator('#messages')).toContainText('here');
    await (0, fixtures_js_1.expect)(page.locator('#messages .math-pending')).toHaveCount(1);
    await fixtures_js_1.expect.poll(() => !!script && !!styles).toBe(true);
});
fixtures_js_1.test.describe('selection retirement', () => {
    fixtures_js_1.test.use({ liveSessions: true });
    (0, fixtures_js_1.test)('unknown real and provisional targets preserve the selected view and its live ownership', async ({ page, fleet }) => {
        await fleet.select(fleet.self);
        await fixtures_js_1.expect.poll(() => page.evaluate(() => fixtureApp.features.messageStreamController.source?.readyState)).toBe(1);
        await page.locator('#promptInput').fill('Keep this composer');
        await page.evaluate(async () => {
            fixtureApp.features.sessionSearch.open();
            await fixtureApp.features.sessionSearch.run('self');
        });
        await (0, fixtures_js_1.expect)(page.locator('mark.search-mark')).toHaveText('self');
        const result = await page.evaluate(async ({ id, host }) => {
            const { sessionState, sessionView, messageStreamController } = fixtureApp.features;
            const owner = fixtureElement(sessionState.captureSelection(), 'selection owner'), source = messageStreamController.source;
            const node = document.querySelector('#messages [data-msg-index]');
            await sessionView.select('missing-session', { host });
            await sessionView.select(id, { host: 'missing-host' });
            sessionView.pending('missing-spawn');
            return {
                owned: sessionState.ownsSelection(owner),
                sameStream: messageStreamController.source === source,
                sameNode: document.querySelector('#messages [data-msg-index]') === node,
                host: fixtureElement(sessionState.currentSession, 'current session').host,
            };
        }, { id: fixtures_js_1.ROOT, host: fleet.self.hostId });
        (0, fixtures_js_1.expect)(result).toEqual({ owned: true, sameStream: true, sameNode: true, host: fleet.self.hostId });
        await (0, fixtures_js_1.expect)(page.locator('#promptInput')).toHaveValue('Keep this composer');
        await (0, fixtures_js_1.expect)(page.locator('#searchBar')).toBeVisible();
        await (0, fixtures_js_1.expect)(page.locator('mark.search-mark')).toHaveText('self');
    });
    (0, fixtures_js_1.test)('provisional retirement stashes clean transcript nodes and drafts without clearing the old session activity', async ({ page, fleet }) => {
        await fleet.select(fleet.self);
        await fixtures_js_1.expect.poll(() => page.evaluate(() => fixtureApp.features.messageStreamController.source?.readyState)).toBe(1);
        await page.locator('#promptInput').fill('Original real draft');
        await page.evaluate(async () => {
            fixtureApp.features.sessionSearch.open();
            await fixtureApp.features.sessionSearch.run('self');
            window.retainedSelectionMessage = document.querySelector('#messages [data-msg-index]');
        });
        await (0, fixtures_js_1.expect)(page.locator('mark.search-mark')).toHaveText('self');
        let status;
        await page.route(`${fleet.self.base}/api/sessions/new`, route => route.fulfill({ json: { spawnId: 'retirement-operation' } }));
        await page.route(`${fleet.self.base}/api/session-spawns/retirement-operation`, route => { status = route; });
        // Register a real provisional operation without navigating yet. The
        // retirement snapshot below is synchronous: a later catalog refresh may
        // legitimately replace the old session's observed activity.
        const spawnId = await page.evaluate(host => fixtureApp.features.newSessionController.submit({
            cwd: '/fixture/project', host, ownsView: () => false,
        }), fleet.self.hostId);
        await fixtures_js_1.expect.poll(() => !!status).toBe(true);
        (0, fixtures_js_1.expect)(await page.evaluate(({ id, host, spawnId }) => {
            const { sessionState, sessionView, sessionActivity, messageStreamController } = fixtureApp.features;
            sessionActivity.setCompacting(true);
            sessionActivity.setTurn(true);
            sessionView.pending(spawnId);
            const old = fixtureElement(sessionState.findSession(id, host), 'retired session');
            const retained = fixtureElement(window.retainedSelectionMessage, 'retained selection message');
            return {
                selected: sessionState.currentSession,
                stream: messageStreamController.source,
                turn: sessionActivity.turn,
                compacting: sessionActivity.compacting,
                oldTurn: old.turnInProgress,
                oldCompacting: old.compacting,
                retainedMarks: retained.querySelectorAll('mark.search-mark').length,
                retainedCurrent: retained.classList.contains('search-current'),
            };
        }, { id: fixtures_js_1.ROOT, host: fleet.self.hostId, spawnId })).toEqual({
            selected: null, stream: null, turn: false, compacting: false,
            oldTurn: true, oldCompacting: true, retainedMarks: 0, retainedCurrent: false,
        });
        await page.locator('#promptInput').fill('Separate provisional draft');
        await fleet.select(fleet.self);
        await (0, fixtures_js_1.expect)(page.locator('#promptInput')).toHaveValue('Original real draft');
        (0, fixtures_js_1.expect)(await page.evaluate(() => document.querySelector('#messages [data-msg-index]') === window.retainedSelectionMessage)).toBe(true);
        await (0, fixtures_js_1.expect)(page.locator('mark.search-mark')).toHaveCount(0);
        await page.evaluate(id => fixtureApp.features.sessionView.pending(id), spawnId);
        await (0, fixtures_js_1.expect)(page.locator('#promptInput')).toHaveValue('Separate provisional draft');
        await (0, fixtures_js_1.expect)(page.locator('#btnSend')).toBeDisabled();
        await (0, fixtures_js_1.requiredRoute)(status).fulfill({ json: { status: 'error', error: 'Fixture ends pending operation' } });
        await (0, fixtures_js_1.expect)(page.locator('#sessionName')).toHaveText('Session failed to start');
    });
});
