// Generated test/tool from test/browser/host-polls.spec.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const fixtures_js_1 = require("./fixtures.js");
(0, fixtures_js_1.test)('a retired peer poll cannot mark the host blocked after a newer poll succeeds', async ({ page, fleet }) => {
    let releaseOld;
    const oldRequested = new Promise(resolve => { releaseOld = resolve; });
    await page.route(`${fleet.peer.base}/api/sessions?**`, route => {
        const query = new URL(route.request().url()).searchParams.get('q');
        if (query === 'old-poll') {
            if (!releaseOld)
                throw new Error('Old poll resolver not initialized');
            releaseOld(route);
            return;
        }
        if (query === 'new-poll')
            return route.fulfill({ json: {
                    active: [], previous: [{ id: fixtures_js_1.ROOT, name: 'new peer result', harnessId: 'pi' }],
                } });
        return route.continue();
    });
    await page.evaluate(() => { window.__oldHostPoll = fixtureApp.features.sidebarLists.load('old-poll', { withPrevious: true }); });
    const oldRoute = await oldRequested;
    await page.evaluate(() => fixtureApp.features.sidebarLists.load('new-poll', { withPrevious: true }));
    await (0, fixtures_js_1.expect)(fleet.row(fleet.peer)).toContainText('new peer result');
    await oldRoute.fulfill({ status: 401, json: { error: 'retired request' } });
    await page.evaluate(() => window.__oldHostPoll);
    (0, fixtures_js_1.expect)(await page.evaluate(id => fixtureApp.features.hostConnections.stateOf(fixtureApp.ports.appModels.host(id)), fleet.peer.hostId)).toBe('reachable');
    (0, fixtures_js_1.expect)(await page.evaluate(() => fixtureApp.features.sidebarLists.queriedFor)).toBe('new-poll');
    await (0, fixtures_js_1.expect)(fleet.row(fleet.peer)).toContainText('new peer result');
});
(0, fixtures_js_1.test)('saved peer restoration does not wait for a slow local list', async ({ page, fleet }) => {
    await fleet.select(fleet.peer);
    const held = [];
    await page.route(`${fleet.self.base}/api/sessions?**`, route => { held.push(route); });
    try {
        await page.reload();
        await (0, fixtures_js_1.expect)(page.locator('#messages')).toContainText('peer root transcript');
    }
    finally {
        await page.unroute(`${fleet.self.base}/api/sessions?**`);
        await Promise.all(held.map(route => route.continue().catch(() => { })));
    }
});
(0, fixtures_js_1.test)('startup restores the local saved transcript while peer identity and lists are held', async ({ page, fleet }) => {
    await fleet.select(fleet.self);
    const held = [];
    await page.route(`${fleet.peer.base}/api/host`, route => { held.push(route); });
    await page.route(`${fleet.peer.base}/api/sessions?**`, route => { held.push(route); });
    try {
        await page.reload();
        await (0, fixtures_js_1.expect)(page.locator('#messages')).toContainText('self root transcript');
        (0, fixtures_js_1.expect)(held.length).toBeGreaterThan(0);
    }
    finally {
        await page.unroute(`${fleet.peer.base}/api/host`);
        await page.unroute(`${fleet.peer.base}/api/sessions?**`);
        await Promise.all(held.map(route => route.continue().catch(() => { })));
    }
});
(0, fixtures_js_1.test)('healthy search results finish locally while the pending peer stays identified', async ({ page, fleet }) => {
    let release;
    const held = new Promise(resolve => { release = resolve; });
    await page.route(`${fleet.peer.base}/api/sessions?**`, route => {
        if (new URL(route.request().url()).searchParams.get('q') === 'root') {
            release?.(route);
            return;
        }
        return route.continue();
    });
    await page.locator('#filterInput').fill('root');
    const peerRequest = await held;
    try {
        await (0, fixtures_js_1.expect)(fleet.row(fleet.self)).toBeVisible();
        await (0, fixtures_js_1.expect)(page.locator('.sidebar-filter')).not.toHaveClass(/\bsearching\b/);
        await (0, fixtures_js_1.expect)(page.locator('.sidebar-host-progress')).toContainText('peer');
        const listTop = await page.locator('#sessionList').evaluate(node => node.getBoundingClientRect().top);
        // A periodic refresh joins the pending search without retiring its progress.
        await page.evaluate(() => { void fixtureApp.features.sidebarLists.refresh(); });
        await (0, fixtures_js_1.expect)(page.locator('.sidebar-host-progress')).toContainText('peer');
        await peerRequest.fulfill({ json: { active: [], previous: [{ id: fixtures_js_1.ROOT, name: 'late peer root', harnessId: 'pi' }] } });
        await (0, fixtures_js_1.expect)(fleet.row(fleet.peer)).toContainText('late peer root');
        await (0, fixtures_js_1.expect)(page.locator('.sidebar-host-progress')).toBeHidden();
        (0, fixtures_js_1.expect)(await page.locator('#sessionList').evaluate(node => node.getBoundingClientRect().top)).toBe(listTop);
    }
    finally {
        await page.unroute(`${fleet.peer.base}/api/sessions?**`);
        await peerRequest.abort().catch(() => { });
    }
});
(0, fixtures_js_1.test)('background polling leaves cached rows and sidebar geometry undisturbed', async ({ page, fleet }) => {
    await (0, fixtures_js_1.expect)(page.locator('.sidebar-host-progress')).toBeHidden();
    const listTop = await page.locator('#sessionList').evaluate(node => node.getBoundingClientRect().top);
    const selfRow = await fleet.row(fleet.self).elementHandle();
    let release;
    const held = new Promise(resolve => { release = resolve; });
    await page.route(`${fleet.peer.base}/api/sessions?**`, route => { release?.(route); });
    await page.evaluate(() => { void fixtureApp.features.sidebarLists.refresh(); });
    const peerRequest = await held;
    try {
        await (0, fixtures_js_1.expect)(page.locator('.sidebar-host-progress')).toBeHidden();
        await (0, fixtures_js_1.expect)(fleet.row(fleet.self)).toBeVisible();
        await (0, fixtures_js_1.expect)(fleet.row(fleet.peer)).toBeVisible();
        (0, fixtures_js_1.expect)(await page.locator('#sessionList').evaluate(node => node.getBoundingClientRect().top)).toBe(listTop);
        await peerRequest.fulfill({ json: { active: [], previous: [{ id: fixtures_js_1.ROOT, name: 'refreshed peer root', harnessId: 'pi' }] } });
        await (0, fixtures_js_1.expect)(fleet.row(fleet.peer)).toContainText('refreshed peer root');
        await (0, fixtures_js_1.expect)(page.locator('.sidebar-host-progress')).toBeHidden();
        (0, fixtures_js_1.expect)(await page.locator('#sessionList').evaluate(node => node.getBoundingClientRect().top)).toBe(listTop);
        (0, fixtures_js_1.expect)(await selfRow?.evaluate(node => node.isConnected)).toBe(true);
    }
    finally {
        await page.unroute(`${fleet.peer.base}/api/sessions?**`);
        await peerRequest.abort().catch(() => { });
        await selfRow?.dispose();
    }
});
(0, fixtures_js_1.test)('an unchanged poll repaints nothing in the session list', async ({ page, fleet }) => {
    await (0, fixtures_js_1.expect)(fleet.row(fleet.self)).toBeVisible();
    const mutations = await page.evaluate(async () => {
        const list = document.getElementById('sessionList');
        if (!list)
            throw new Error('Missing session list');
        const refresh = async () => {
            await fixtureApp.features.sidebarLists.refresh();
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        };
        await refresh(); // settle indexing and host health so the observed poll is a true repeat
        let count = 0;
        const observer = new MutationObserver(records => { count += records.length; });
        observer.observe(list, { childList: true, subtree: true, characterData: true, attributes: true });
        await refresh();
        observer.disconnect();
        return count;
    });
    (0, fixtures_js_1.expect)(mutations).toBe(0);
});
(0, fixtures_js_1.test)('background polling stops while the document is hidden and resumes on return', async ({ page, fleet }) => {
    // Speed the 10s sidebar poll up so the pause/resume is observable without a
    // real wait; no other timer in the app runs on that period.
    await page.addInitScript(() => {
        const realSetInterval = window.setInterval.bind(window);
        window.setInterval = ((handler, timeout, ...args) => realSetInterval(handler, timeout === 10000 ? 200 : timeout, ...args));
    });
    await page.reload();
    const polls = [];
    await page.route(`${fleet.self.base}/api/sessions?**`, route => { polls.push(route.request().url()); return route.continue(); });
    await fixtures_js_1.expect.poll(() => polls.length).toBeGreaterThan(1);
    // The page-reported visibility is a DOM-backed flag so the app's own getter
    // and listener stay the only code path exercised.
    await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true,
            get: () => document.documentElement.hasAttribute('data-fixture-hidden') });
    });
    const setHidden = (value) => page.evaluate(visible => {
        document.documentElement.toggleAttribute('data-fixture-hidden', visible);
        document.dispatchEvent(new Event('visibilitychange'));
    }, value);
    await setHidden(true);
    await page.waitForTimeout(200);
    const paused = polls.length;
    await page.waitForTimeout(800);
    (0, fixtures_js_1.expect)(polls.length).toBe(paused);
    await setHidden(false);
    await fixtures_js_1.expect.poll(() => polls.length).toBeGreaterThan(paused);
});
fixtures_js_1.test.describe('hidden-tab pause and boot dedup', () => {
    fixtures_js_1.test.use({ liveSessions: true });
    (0, fixtures_js_1.test)('hidden live session makes zero lineage/poll requests and refreshes once on becoming visible', async ({ page, fleet }) => {
        await page.clock.install();
        const lineagePath = `/api/sessions/${fixtures_js_1.ROOT}/lineage`;
        const initialLineage = page.waitForResponse(r => r.url().startsWith(`${fleet.self.base}${lineagePath}`));
        const initialStream = page.waitForResponse(r => r.url().startsWith(`${fleet.self.base}/api/sessions/${fixtures_js_1.ROOT}/stream`));
        await fleet.select(fleet.self);
        await Promise.all([initialLineage, initialStream]);
        await page.clock.runFor(50);
        await page.evaluate(() => {
            Object.defineProperty(document, 'hidden', { configurable: true, get: () => document.documentElement.hasAttribute('data-fixture-hidden') });
            Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => document.documentElement.hasAttribute('data-fixture-hidden') ? 'hidden' : 'visible' });
        });
        const setHidden = (hidden) => page.evaluate(value => {
            document.documentElement.toggleAttribute('data-fixture-hidden', value);
            document.dispatchEvent(new Event('visibilitychange'));
        }, hidden);
        const hiddenRequests = [];
        const onHiddenReq = (req) => {
            if (req.url().startsWith(`${fleet.self.base}/api/`))
                hiddenRequests.push(new URL(req.url()).pathname + new URL(req.url()).search);
        };
        await setHidden(true);
        await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 200);
        page.on('request', onHiddenReq);
        // Advance across multiple 3s vault, 4s lineage, and 10s sidebar/review poll intervals,
        // yielding real Node I/O ticks so any leaked fetch flushes to Playwright's request listener.
        for (let i = 0; i < 6; i++) {
            await page.clock.runFor(4_200);
            await new Promise(resolve => setTimeout(resolve, 30));
        }
        page.off('request', onHiddenReq);
        (0, fixtures_js_1.expect)(hiddenRequests).toEqual([]);
        const visibleRequests = [];
        const onVisibleReq = (req) => {
            if (req.url().startsWith(`${fleet.self.base}/api/`))
                visibleRequests.push(new URL(req.url()).pathname + new URL(req.url()).search);
        };
        page.on('request', onVisibleReq);
        const resumeLineage = page.waitForResponse(r => r.url().startsWith(`${fleet.self.base}${lineagePath}`), { timeout: 1500 });
        await setHidden(false);
        await resumeLineage;
        // Short settle well below the 4s lineage cadence: exactly one immediate refresh.
        await page.clock.runFor(500);
        await new Promise(resolve => setTimeout(resolve, 50));
        (0, fixtures_js_1.expect)(visibleRequests.filter(p => p === lineagePath)).toHaveLength(1);
        (0, fixtures_js_1.expect)(visibleRequests.filter(p => p.startsWith('/api/sessions?'))).toHaveLength(1);
        (0, fixtures_js_1.expect)(visibleRequests.filter(p => p === '/api/reviews')).toHaveLength(1);
        // Normal 4s cadence resumes after becoming visible.
        const nextLineage = page.waitForResponse(r => r.url().startsWith(`${fleet.self.base}${lineagePath}`), { timeout: 1500 });
        await page.clock.runFor(4_100);
        await nextLineage;
        page.off('request', onVisibleReq);
        (0, fixtures_js_1.expect)(visibleRequests.filter(p => p === lineagePath)).toHaveLength(2);
    });
    (0, fixtures_js_1.test)('boot and saved live-session restore make no duplicate requests and parallelize bootstrap', async ({ page, fleet }) => {
        await page.evaluate(({ id, host }) => { localStorage.setItem('pi-dish-session', `${host} ${id}`); }, { id: fixtures_js_1.ROOT, host: fleet.self.hostId });
        const selfCounts = new Map();
        let peerIdentityCalls = 0;
        const onReq = (req) => {
            const url = new URL(req.url());
            if (url.origin === fleet.self.base && url.pathname.startsWith('/api/')) {
                const key = url.pathname + url.search;
                selfCounts.set(key, (selfCounts.get(key) ?? 0) + 1);
            }
            else if (url.origin === fleet.peer.base && url.pathname === '/api/host') {
                peerIdentityCalls += 1;
            }
        };
        page.on('request', onReq);
        const streamOpen = page.waitForResponse(r => r.url().startsWith(`${fleet.self.base}/api/sessions/${fixtures_js_1.ROOT}/stream`));
        await page.reload({ waitUntil: 'domcontentloaded' });
        await (0, fixtures_js_1.expect)(page.locator('#messages')).toContainText('self root transcript');
        await streamOpen;
        // Wait past the SSE init event so any duplicate /reviews or /messages?after= would have fired.
        await page.waitForTimeout(500);
        page.off('request', onReq);
        (0, fixtures_js_1.expect)(selfCounts.get('/api/host')).toBe(1);
        (0, fixtures_js_1.expect)(selfCounts.get('/api/hosts')).toBe(1);
        (0, fixtures_js_1.expect)(selfCounts.get('/api/config')).toBe(1);
        (0, fixtures_js_1.expect)(selfCounts.get('/api/themes')).toBe(1);
        (0, fixtures_js_1.expect)(selfCounts.get('/api/settings')).toBe(1);
        (0, fixtures_js_1.expect)(selfCounts.get('/api/vault')).toBe(1);
        (0, fixtures_js_1.expect)(selfCounts.get('/api/reviews')).toBe(1);
        (0, fixtures_js_1.expect)(selfCounts.get(`/api/sessions/${fixtures_js_1.ROOT}/messages?limit=50&view=client&outputCap=1`)).toBe(1);
        (0, fixtures_js_1.expect)(peerIdentityCalls).toBe(1);
        // Parallel bootstrap: /api/hosts, /config, /themes, /settings, /vault start while /api/host is held,
        // while /api/sessions waits for self identity before publishing.
        let heldIdentity = null;
        const beforeIdentity = [];
        await page.route(`${fleet.self.base}/api/host`, route => { heldIdentity = route; });
        const recordEarly = (req) => {
            const url = new URL(req.url());
            if (url.origin === fleet.self.base && url.pathname.startsWith('/api/'))
                beforeIdentity.push(url.pathname);
        };
        page.on('request', recordEarly);
        try {
            await page.reload({ waitUntil: 'domcontentloaded' });
            for (const path of ['/api/hosts', '/api/config', '/api/themes', '/api/settings', '/api/vault']) {
                await fixtures_js_1.expect.poll(() => beforeIdentity.includes(path)).toBe(true);
            }
            (0, fixtures_js_1.expect)(beforeIdentity.includes('/api/sessions')).toBe(false);
        }
        finally {
            page.off('request', recordEarly);
            await page.unroute(`${fleet.self.base}/api/host`);
            await heldIdentity?.continue().catch(() => { });
        }
    });
    (0, fixtures_js_1.test)('message persisted between initial transcript GET and SSE connect appears via initial catch-up', async ({ page, fleet }) => {
        let heldStream = null;
        await page.route(`${fleet.self.base}/api/sessions/${fixtures_js_1.ROOT}/stream*`, route => { heldStream = route; });
        try {
            await fleet.select(fleet.self);
            await fixtures_js_1.expect.poll(() => !!heldStream).toBe(true);
            await (0, fixtures_js_1.expect)(page.locator('#messages')).toContainText('self root transcript');
            await (0, fixtures_js_1.expect)(page.locator('#messages')).not.toContainText('gap-persisted message');
            // Append directly to JSONL while the session is idle and before SSE subscribes.
            fleet.self.emit('', {}, { type: 'message', message: { role: 'assistant', content: 'gap-persisted message' } });
            const streamRoute = heldStream;
            heldStream = null;
            await page.unroute(`${fleet.self.base}/api/sessions/${fixtures_js_1.ROOT}/stream*`);
            await streamRoute?.continue();
            await (0, fixtures_js_1.expect)(page.locator('#messages')).toContainText('gap-persisted message');
        }
        finally {
            await page.unroute(`${fleet.self.base}/api/sessions/${fixtures_js_1.ROOT}/stream*`);
            await heldStream?.continue().catch(() => { });
        }
    });
    (0, fixtures_js_1.test)('review created between initial inline reviews GET and SSE connect shows its deck', async ({ page, fleet }) => {
        let heldStream = null;
        await page.route(`${fleet.self.base}/api/sessions/${fixtures_js_1.ROOT}/stream*`, route => { heldStream = route; });
        const initialReviews = page.waitForResponse(r => r.url().startsWith(`${fleet.self.base}/api/sessions/${fixtures_js_1.ROOT}/reviews`));
        try {
            await fleet.select(fleet.self);
            await initialReviews;
            await fixtures_js_1.expect.poll(() => !!heldStream).toBe(true);
            await (0, fixtures_js_1.expect)(page.locator('#messages .review-deck')).toHaveCount(0);
            // Open a review after the initial snapshot finished and before SSE connects.
            const res = await fetch(`${fleet.self.base}/api/sessions/${encodeURIComponent(fixtures_js_1.ROOT)}/reviews`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Pi-Dish-Client': '1' },
                body: JSON.stringify({
                    title: 'Gap review deck',
                    cards: [{
                            id: 'c1', title: 'Confirm', context: 'Created in the handoff gap.',
                            questions: [{ id: 'q0', type: 'choice', prompt: 'Ship?', default: 'a', options: [{ value: 'a', label: 'Yes' }, { value: 'b', label: 'No' }] }],
                        }],
                }),
            });
            (0, fixtures_js_1.expect)(res.ok).toBe(true);
            const streamRoute = heldStream;
            heldStream = null;
            await page.unroute(`${fleet.self.base}/api/sessions/${fixtures_js_1.ROOT}/stream*`);
            await streamRoute?.continue();
            await (0, fixtures_js_1.expect)(page.locator('#messages .review-deck')).toContainText('Gap review deck');
        }
        finally {
            await page.unroute(`${fleet.self.base}/api/sessions/${fixtures_js_1.ROOT}/stream*`);
            await heldStream?.continue().catch(() => { });
        }
    });
});
