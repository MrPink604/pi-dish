// Generated test/tool from test/browser/sidebar-lists.spec.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const fixtures_js_1 = require("./fixtures.js");
async function setup(page) {
    await page.evaluate(() => {
        fixtureApp.features.sidebarQuery.dispose();
        fixtureApp.features.sidebarLists.dispose();
        window.queryLog = { loads: [], invalidations: 0, busy: [], render: 0, search: 0, alerts: [] };
        window.queryStore = new Map();
        window.queryReplies = [];
        window.queryEndpoint = { base: 'http://self', token: 'current' };
        window.customQuery = PiDishBrowser.createSidebarQuery({ document,
            storage: { getItem: key => window.queryStore.get(key) || null, setItem: (key, value) => window.queryStore.set(key, value) },
            request: (host, path, init) => new Promise(resolve => window.queryReplies.push({ host, path, init, resolve })), host: () => window.queryEndpoint,
            render: () => window.queryLog.render++, reload: async (query) => { window.queryLog.loads.push(query || ''); }, queriedFor: () => '',
            invalidateLists: () => window.queryLog.invalidations++, busy: value => window.queryLog.busy.push(value),
            searchChanged: () => window.queryLog.search++, openSearch() { }, prompt: () => 'Saved', alert: text => window.queryLog.alerts.push(text),
        });
        window.customQuery.mount();
    });
}
(0, fixtures_js_1.test)('query typing invalidates old polls before debounce and switching tabs retires the pending timer', async ({ page, fleet }) => {
    await setup(page);
    await page.locator('#filterInput').fill('first');
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.queryLog.invalidations)).toBe(1);
    await page.locator('#filterInput').fill('second');
    await page.locator('#tabAll').click();
    await page.waitForTimeout(400);
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.queryLog.loads)).toEqual(['second']);
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.customQuery.tab)).toBe('all');
});
(0, fixtures_js_1.test)('a late scope read cannot replace a newer saved definition', async ({ page, fleet }) => {
    await setup(page);
    await page.evaluate(() => { window.oldFilterRead = window.customQuery.loadFilters(); window.newFilterWrite = window.customQuery.persistFilters([{ name: 'New', query: '-old' }]); });
    await page.evaluate(() => window.queryReplies[1].resolve(new Response(JSON.stringify({ savedFilters: [{ name: 'New', query: '-old' }] }))));
    await page.evaluate(() => window.newFilterWrite);
    await page.evaluate(() => window.queryReplies[0].resolve(new Response(JSON.stringify({ savedFilters: [{ name: 'Old', query: 'old' }] }))));
    await page.evaluate(() => window.oldFilterRead);
    await (0, fixtures_js_1.expect)(page.locator('#scopeChips')).toContainText('New');
    await (0, fixtures_js_1.expect)(page.locator('#scopeChips')).not.toContainText('Old');
});
(0, fixtures_js_1.test)('saving a scope cancels its absorbed query and retired chips cannot toggle a replacement', async ({ page, fleet }) => {
    await setup(page);
    await page.locator('#filterInput').fill('needle');
    await page.evaluate(() => { window.saveScope = window.customQuery.saveCurrent(); });
    await page.evaluate(() => window.queryReplies[0].resolve(new Response(JSON.stringify({ savedFilters: [{ name: 'Saved', query: 'needle' }] }))));
    await page.evaluate(() => window.saveScope);
    await page.waitForTimeout(400);
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.queryLog.loads)).toEqual([]);
    await page.evaluate(() => { window.oldScopeButton = document.querySelector('#scopeChips .scope-chip'); window.customQuery.setFilters([{ name: 'Saved', query: 'replacement' }]); window.customQuery.renderChips(); fixtureElement(window.oldScopeButton, 'old scope button').click(); });
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.customQuery.scope())).toBe('replacement');
});
(0, fixtures_js_1.test)('changed settings endpoint and disposal retire late results and input controls', async ({ page, fleet }) => {
    await setup(page);
    await page.evaluate(() => { window.oldScopeRead = window.customQuery.loadFilters(); window.queryEndpoint = { base: 'http://new' }; window.queryReplies[0].resolve(new Response(JSON.stringify({ savedFilters: [{ name: 'Wrong host', query: 'x' }] }))); });
    await page.evaluate(() => window.oldScopeRead);
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.customQuery.filters)).toEqual([]);
    await page.locator('#filterInput').fill('pending');
    await page.evaluate(() => { window.customQuery.dispose(); window.queryLog.loads = []; });
    await page.locator('#filterInput').fill('after-dispose');
    await page.waitForTimeout(400);
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.queryLog.loads)).toEqual([]);
});
(0, fixtures_js_1.test)('retired query polls cannot mark a host blocked during the next debounce window', async ({ page, fleet }) => {
    await setup(page);
    const result = await page.evaluate(async () => {
        const state = PiDishBrowser.createSessionState({ getSelfHostId: () => 'self', getHostLabel: id => id, onListsChanged() { }, onCurrentChanged() { } });
        const store = { getItem: () => null, setItem() { } }, activity = PiDishBrowser.createSidebarActivity({ document, storage: store, sessionState: state });
        const events = [], hosts = [{ hostId: 'self', base: '', self: true }];
        let finish;
        const lists = PiDishBrowser.createSidebarLists({ document, sessionState: state, activity, hosts: () => hosts, pollable: () => hosts, selfId: () => 'self', query: () => 'new', all: () => true,
            refreshFleet() { }, connection: (_host, event) => events.push(event), request: () => new Promise(resolve => { finish = resolve; }) });
        const pending = lists.load('old');
        lists.invalidate();
        if (!finish)
            throw new Error('List response resolver unavailable');
        finish(new Response('{}', { status: 401 }));
        await pending;
        const result = { events, queried: lists.queriedFor, active: state.sessions.active };
        lists.dispose();
        return result;
    });
    (0, fixtures_js_1.expect)(result).toEqual({ events: [], queried: '', active: [] });
});
(0, fixtures_js_1.test)('list disposal retires indexing refreshes and late host data without clearing another owner', async ({ page, fleet }) => {
    await setup(page);
    await page.evaluate(async () => {
        const state = PiDishBrowser.createSessionState({ getSelfHostId: () => 'self', getHostLabel: id => id, onListsChanged() { }, onCurrentChanged() { } });
        const activity = PiDishBrowser.createSidebarActivity({ document, storage: { getItem: () => null, setItem() { } }, sessionState: state });
        const hosts = [{ hostId: 'self', base: '', self: true }];
        window.listCalls = 0;
        window.listRefreshes = 0;
        window.customLists = PiDishBrowser.createSidebarLists({ document, sessionState: state, activity, hosts: () => hosts, pollable: () => hosts, selfId: () => 'self', query: () => '', all: () => true,
            refreshFleet: () => window.listRefreshes++, connection() { }, request: async () => { window.listCalls++; return new Response(JSON.stringify({ active: [], previous: [], indexing: true })); } });
        await window.customLists.load();
        window.customLists.mount();
        window.customLists.dispose();
    });
    await page.waitForTimeout(1200);
    (0, fixtures_js_1.expect)(await page.evaluate(() => ({ calls: window.listCalls, refreshes: window.listRefreshes }))).toEqual({ calls: 1, refreshes: 0 });
});
(0, fixtures_js_1.test)('seen markers migrate and prune only within the owning host', async ({ page, fleet }) => {
    await setup(page);
    const result = await page.evaluate(() => {
        const storage = new Map([['pi-dish-seen', JSON.stringify({ bare: 'old', 'peer same': 'peer-at', bad: {} })]]);
        const state = PiDishBrowser.createSessionState({ getSelfHostId: () => 'self', getHostLabel: id => id, onListsChanged() { }, onCurrentChanged() { } });
        const activity = PiDishBrowser.createSidebarActivity({ document, storage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) }, sessionState: state });
        activity.migrate('self');
        activity.prune('self', []);
        activity.mark({ id: 'new', host: 'self' }, 'new-at');
        return JSON.parse(storage.get('pi-dish-seen') || '{}');
    });
    (0, fixtures_js_1.expect)(result).toEqual({ 'peer same': 'peer-at', 'self new': 'new-at' });
});
(0, fixtures_js_1.test)('sidebar magnifier opens the current filter through its owned click binding', async ({ page, fleet }) => {
    await page.locator('#filterInput').fill('button query');
    await page.locator('.filter-search-btn').click();
    (0, fixtures_js_1.expect)(await page.evaluate(() => fixtureApp.features.searchViewController.isOpen())).toBe(true);
    (0, fixtures_js_1.expect)(await page.locator('#searchViewInput').inputValue()).toBe('button query');
    await page.evaluate(() => fixtureApp.features.searchViewController.close());
    await page.locator('#filterInput').fill('');
    await page.locator('.filter-search-btn').click();
    (0, fixtures_js_1.expect)(await page.locator('#searchViewInput').inputValue()).toBe('button query');
});
(0, fixtures_js_1.test)('All-tab background 10s polls send the full view=client fetch as on main and pick up history-only changes', async ({ page, fleet }) => {
    await page.clock.install();
    await setup(page);
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 200);
    const initial = await page.evaluate(async () => {
        const state = PiDishBrowser.createSessionState({ getSelfHostId: () => 'self', getHostLabel: id => id, onListsChanged() { }, onCurrentChanged() { } });
        const activity = PiDishBrowser.createSidebarActivity({ document, storage: { getItem: () => null, setItem() { } }, sessionState: state });
        const hosts = [{ hostId: 'self', base: '', self: true, key: 'self' }];
        const paths = [];
        let historyRows = [{ id: 'hist-1', name: 'Historical 1', isActive: false, cwd: '/repo' }];
        const lists = PiDishBrowser.createSidebarLists({
            document, sessionState: state, activity, hosts: () => hosts, pollable: () => hosts, selfId: () => 'self',
            query: () => '', all: () => true, refreshFleet() { }, connection() { },
            request: async (_host, path) => {
                paths.push(path);
                return new Response(JSON.stringify({ active: [], previous: historyRows, indexing: false }));
            },
        });
        const w = window;
        w.__bgPollLists = lists;
        w.__bgPollPaths = paths;
        w.__bgPollState = state;
        w.__addCliHistory = () => {
            historyRows = [
                { id: 'cli-new', name: 'Short-lived CLI run', isActive: false, cwd: '/repo' },
                { id: 'hist-1', name: 'Historical 1 renamed', isActive: false, cwd: '/repo' },
            ];
        };
        await lists.load();
        lists.mount();
        return { paths: [...paths], prevIds: state.sessions.previous.map(s => s.id) };
    });
    (0, fixtures_js_1.expect)(initial).toEqual({ paths: ['/api/sessions?view=client'], prevIds: ['hist-1'] });
    // History-only changes (short-lived CLI session never seen active + rename) appear on the very next 10s poll.
    await page.evaluate(() => window.__addCliHistory());
    await page.clock.runFor(10_000);
    await fixtures_js_1.expect.poll(() => page.evaluate(() => window.__bgPollPaths.length)).toBe(2);
    const afterTick = await page.evaluate(() => ({
        paths: [...window.__bgPollPaths],
        prev: window.__bgPollState.sessions.previous.map(s => [s.id, s.name]),
    }));
    (0, fixtures_js_1.expect)(afterTick).toEqual({
        paths: ['/api/sessions?view=client', '/api/sessions?view=client'],
        prev: [['cli-new', 'Short-lived CLI run'], ['hist-1', 'Historical 1 renamed']],
    });
    await page.evaluate(() => window.__bgPollLists.dispose());
});
