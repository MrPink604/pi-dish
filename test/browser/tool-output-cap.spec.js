// Generated test/tool from test/browser/tool-output-cap.spec.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
const fixtures_js_1 = require("./fixtures.js");
const numbered = (count, label) => Array.from({ length: count }, (_, i) => `${label}-${String(i + 1).padStart(3, '0')}: ${'payload_'.repeat(3)}`).join('\n');
const FULL = numbered(120, 'cap-line');
const JSON_PREFIX = `{"a":1}${' '.repeat(2100)}tail is plain text`;
const PREVIEW = `${FULL.slice(0, 2000)} … (truncated)`;
/** The full read names a legacy Pi id by its exact `~sk1_` key. */
const exact = (id) => `~sk1_${Buffer.from(JSON.stringify(['pi', id])).toString('base64url')}`;
function writeSession(host, id, texts = [FULL, JSON_PREFIX]) {
    const dir = (0, node_path_1.join)(host.home, '.pi/agent/sessions/cap-project');
    (0, node_fs_1.mkdirSync)(dir, { recursive: true });
    const result = (entry, text) => ({ type: 'message', id: entry, timestamp: '2026-12-08T03:00:01.000Z',
        message: { role: 'toolResult', toolCallId: `call-${entry}`, toolName: 'bash', content: [{ type: 'text', text }] } });
    (0, node_fs_1.writeFileSync)((0, node_path_1.join)(dir, `${id}.jsonl`), [
        { type: 'session', version: 3, id, cwd: '/fixture/cap-project', timestamp: '2026-12-08T03:00:00.000Z' },
        ...texts.map((text, i) => result(i ? `r-${i}` : 'r-cap', text)),
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
}
/** Serves the peer from another base and points its catalog entry there, as a re-added or edited host would. */
async function moveEndpoint(page, fleet, moved) {
    await page.route(`${moved}/**`, async (route) => {
        // A reload may retire the request it just made; a relay of a cancelled request is not a failure.
        try {
            await route.fulfill({ response: await route.fetch({ url: route.request().url().replace(moved, fleet.peer.base) }) });
        }
        catch {
            await route.abort().catch(() => { });
        }
    });
    await page.evaluate(({ hostId, moved }) => {
        const directory = fixtureApp.features.hostDirectory;
        directory.replaceCatalog(directory.catalog.map(entry => entry.hostId === hostId ? { ...entry, base: moved } : entry));
    }, { hostId: fleet.peer.hostId, moved });
}
async function open(page, fleet, host, id) {
    await page.reload();
    await page.locator('#tabAll').click();
    await (0, fixtures_js_1.expect)(fleet.row(host, id)).toBeVisible();
    await fleet.select(host, id);
    await page.locator('#messages details.tool-group > summary').click();
}
const result = (page, index) => page.locator(`#messages .message.tool-result[data-msg-index="${index}"]`);
const isFullRead = (request) => /\/messages\?limit=1&before=\d+&view=client$/.test(request.url());
(0, fixtures_js_1.test)('a capped result renders as the uncapped one, then shows and copies the bound full text', async ({ page, fleet }) => {
    const id = '2026-12-08T03-00-00-capview1';
    writeSession(fleet.self, id);
    // An older server ignores outputCap: the same page, uncapped, must render identically apart from the button.
    let oldServer = true;
    await page.route(`${fleet.self.base}/api/sessions/${id}/messages?**`, route => {
        const url = new URL(route.request().url());
        if (oldServer)
            url.searchParams.delete('outputCap');
        return route.continue({ url: url.toString() });
    });
    const html = () => page.evaluate(() => Array.from(document.querySelectorAll('#messages .message.tool-result'), node => {
        const copy = node.cloneNode(true);
        copy.querySelectorAll('.tool-output-cap').forEach(bar => bar.remove());
        return copy.outerHTML;
    }));
    await open(page, fleet, fleet.self, id);
    await (0, fixtures_js_1.expect)(result(page, 0).locator('.tool-result-header')).toContainText('120 lines');
    await (0, fixtures_js_1.expect)(page.locator('#messages .tool-output-btn')).toHaveCount(0);
    const uncapped = await html();
    oldServer = false;
    const requests = [], fullPaths = [];
    page.on('request', request => {
        if (request.url().includes(`/api/sessions/${id}/messages`))
            requests.push(new URL(request.url()).search);
        if (isFullRead(request))
            fullPaths.push(new URL(request.url()).pathname);
    });
    await open(page, fleet, fleet.self, id);
    await (0, fixtures_js_1.expect)(page.locator('#messages .tool-output-btn')).toHaveCount(2);
    (0, fixtures_js_1.expect)(await html()).toEqual(uncapped);
    // The tail page and any live catch-up both request the cap.
    (0, fixtures_js_1.expect)(requests[0]).toBe('?limit=50&view=client&outputCap=1');
    (0, fixtures_js_1.expect)(requests.every(search => search.endsWith('&view=client&outputCap=1'))).toBe(true);
    // A prefix that happens to parse as JSON is still the plain preview: no formatter sees it.
    await result(page, 1).locator('summary.tool-result-header').click();
    await (0, fixtures_js_1.expect)(result(page, 1).locator('pre.tool-code')).toHaveCount(0);
    await (0, fixtures_js_1.expect)(result(page, 1).locator('.tool-output-btn')).toHaveText('Show full output (1 lines)');
    const row = result(page, 0);
    await row.locator('summary.tool-result-header').click();
    (0, fixtures_js_1.expect)(await row.locator('.tool-result-content > pre').textContent()).toBe(PREVIEW);
    await row.locator('.tool-output-btn').click();
    await (0, fixtures_js_1.expect)(row.locator('.tool-output-btn')).toHaveText('Copy full output');
    (0, fixtures_js_1.expect)(await row.locator('.tool-result-content > pre').textContent()).toBe(FULL);
    (0, fixtures_js_1.expect)(fullPaths).toEqual([`/api/sessions/${exact(id)}/messages`]);
    await page.evaluate(() => {
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { document.body.dataset.copied = text; } } });
    });
    await row.locator('.tool-output-btn').click();
    await (0, fixtures_js_1.expect)(row.locator('.tool-output-btn')).toHaveText('Copied');
    (0, fixtures_js_1.expect)(await page.evaluate(() => document.body.dataset.copied)).toBe(FULL);
    (0, fixtures_js_1.expect)(fullPaths).toHaveLength(1);
});
(0, fixtures_js_1.test)('the full read goes to the owning peer with its credential', async ({ page, fleet }) => {
    const id = '2026-12-08T03-00-00-cappeer1';
    writeSession(fleet.peer, id);
    const reads = [];
    page.on('request', request => { if (isFullRead(request))
        reads.push(request); });
    await open(page, fleet, fleet.peer, id);
    const row = result(page, 0);
    await row.locator('summary.tool-result-header').click();
    await row.locator('.tool-output-btn').click();
    await (0, fixtures_js_1.expect)(row.locator('.tool-output-btn')).toHaveText('Copy full output');
    (0, fixtures_js_1.expect)(await row.locator('.tool-result-content > pre').textContent()).toBe(FULL);
    (0, fixtures_js_1.expect)(reads.map(request => request.url().startsWith(`${fleet.peer.base}/api/sessions/${exact(id)}/messages?`))).toEqual([true]);
    (0, fixtures_js_1.expect)(await reads[0].headerValue('authorization')).toBe(`Bearer ${fleet.peer.token}`);
});
(0, fixtures_js_1.test)('a failed, retargeted or same-id replaced full read never replaces the preview, and a retry still works', async ({ page, fleet }) => {
    const id = '2026-12-08T03-00-00-capfail1';
    writeSession(fleet.self, id);
    const at = (index, c) => FULL.slice(0, index) + c + FULL.slice(index + 1);
    // Same entry id each time: a changed preview, capped-prefix tail, line count or length.
    const replaced = { preview: at(100, 'Z'), tail: at(2010, 'Z'), lines: at(FULL.length - 5, '\n'), chars: `${FULL}x` };
    const replies = ['error', 'other', 'preview', 'tail', 'lines', 'chars', 'real'];
    const row0 = (id, content) => ({ json: { view: 'client', messages: [{ index: 0, id, role: 'toolResult', toolName: 'bash', content }],
            firstIndex: 0, lastIndex: 0, totalMessages: 2, hasMore: false, session: {} } });
    await page.route(`${fleet.self.base}/api/sessions/${exact(id)}/messages?limit=1&**`, async (route) => {
        const reply = replies.shift();
        if (reply === 'error')
            return route.fulfill({ status: 500, json: { error: 'disk unavailable' } });
        if (reply === 'other')
            return route.fulfill(row0('r-other', 'someone else'));
        if (reply && reply in replaced)
            return route.fulfill(row0('r-cap', replaced[reply]));
        return route.continue();
    });
    await open(page, fleet, fleet.self, id);
    const row = result(page, 0), button = row.locator('.tool-output-btn'), pre = row.locator('.tool-result-content > pre');
    await row.locator('summary.tool-result-header').click();
    await button.click();
    await (0, fixtures_js_1.expect)(button).toHaveText('Retry loading');
    await (0, fixtures_js_1.expect)(button.locator('+ span')).toContainText('disk unavailable');
    (0, fixtures_js_1.expect)(await pre.textContent()).toBe(PREVIEW);
    for (const reply of ['other', 'preview', 'tail', 'lines', 'chars']) {
        await button.click();
        await (0, fixtures_js_1.expect)(button, reply).toHaveText('Retry loading');
        await (0, fixtures_js_1.expect)(button.locator('+ span'), reply).toHaveText('this output has changed; reload the session');
        (0, fixtures_js_1.expect)(await pre.textContent(), reply).toBe(PREVIEW);
        await fixtures_js_1.expect.poll(() => replies[0], reply).not.toBe(reply);
    }
    await button.click();
    await (0, fixtures_js_1.expect)(button).toHaveText('Copy full output');
    (0, fixtures_js_1.expect)(await pre.textContent()).toBe(FULL);
});
(0, fixtures_js_1.test)('a host endpoint replaced after render reloads the transcript before any full read', async ({ page, fleet }) => {
    const id = '2026-12-08T03-00-00-capmove1';
    writeSession(fleet.peer, id);
    const moved = 'http://cap-moved.test:9';
    const reads = [], tails = [];
    page.on('request', request => {
        if (isFullRead(request))
            reads.push(request.url());
        else if (request.url().includes('/messages?limit=50&'))
            tails.push(request.url());
    });
    await open(page, fleet, fleet.peer, id);
    const row = result(page, 0);
    await row.locator('summary.tool-result-header').click();
    await moveEndpoint(page, fleet, moved);
    tails.length = 0;
    await row.locator('.tool-output-btn').click();
    await fixtures_js_1.expect.poll(() => tails).toEqual([fixtures_js_1.expect.stringMatching(new RegExp(`^${moved}/api/sessions/${id}/messages\\?limit=50&`))]);
    (0, fixtures_js_1.expect)(reads).toEqual([]);
    // The reloaded rows belong to the new endpoint, which serves the full read.
    await page.locator('#messages details.tool-group > summary').click();
    await row.locator('summary.tool-result-header').click();
    await row.locator('.tool-output-btn').click();
    await (0, fixtures_js_1.expect)(row.locator('.tool-output-btn')).toHaveText('Copy full output');
    (0, fixtures_js_1.expect)(reads.map(url => url.startsWith(`${moved}/api/sessions/${exact(id)}/messages?`))).toEqual([true]);
});
(0, fixtures_js_1.test)('older pages and catch-up reload from a replaced endpoint instead of mixing its rows in', async ({ page, fleet }) => {
    const id = '2026-12-08T03-00-00-cappage1';
    writeSession(fleet.peer, id, Array.from({ length: 60 }, (_, i) => `row ${i}`));
    const moved = [];
    page.on('request', request => {
        const url = new URL(request.url());
        if (url.host.startsWith('cap-moved') && url.pathname.endsWith('/messages'))
            moved.push(url.host + url.search);
    });
    await open(page, fleet, fleet.peer, id);
    await moveEndpoint(page, fleet, 'http://cap-moved1.test:9');
    const tail = (host) => `${host}?limit=50&view=client&outputCap=1`;
    await page.evaluate(() => fixtureApp.features.transcriptController.loadOlder());
    await fixtures_js_1.expect.poll(() => moved).toContain(tail('cap-moved1.test:9'));
    await (0, fixtures_js_1.expect)(page.locator('#messages [data-msg-index="59"]')).toHaveCount(1);
    await moveEndpoint(page, fleet, 'http://cap-moved2.test:9');
    await page.evaluate(() => fixtureApp.features.transcriptController.catchup());
    await fixtures_js_1.expect.poll(() => moved).toContain(tail('cap-moved2.test:9'));
    await (0, fixtures_js_1.expect)(page.locator('#messages [data-msg-index="59"]')).toHaveCount(1);
    // Only whole reloads reached the new endpoints: no older page or catch-up was appended to the old rows.
    (0, fixtures_js_1.expect)(moved.filter(search => !search.endsWith('?limit=50&view=client&outputCap=1'))).toEqual([]);
});
(0, fixtures_js_1.test)('unchanged output with a leading blank line, CRLF or a lone CR near the prefix end still expands', async ({ page, fleet }) => {
    const id = '2026-12-08T03-00-00-capeol01';
    const texts = [`\n${FULL}`, FULL.replace(/\n/g, '\r\n'), `${FULL.slice(0, 2010)}\r${FULL.slice(2011)}`];
    writeSession(fleet.self, id, texts);
    await open(page, fleet, fleet.self, id);
    await page.setViewportSize({ width: 390, height: 844 });
    for (const [index, text] of texts.entries()) {
        const row = result(page, index), button = row.locator('.tool-output-btn');
        await row.locator('summary.tool-result-header').click();
        await button.click();
        await (0, fixtures_js_1.expect)(button, `row ${index}`).toHaveText('Copy full output');
        (0, fixtures_js_1.expect)(await row.locator('.tool-result-content > pre').evaluate(node => node.textContent), `row ${index}`).toBe(text);
    }
});
(0, fixtures_js_1.test)('expanding finds video paths past the preview and keeps the players it already had', async ({ page, fleet }) => {
    const id = '2026-12-08T03-00-00-capvid01';
    const lines = FULL.split('\n');
    writeSession(fleet.self, id, [[`see clips/early.mp4`, ...lines.slice(1, -1), `then clips/late.mp4`].join('\n')]);
    await page.route('**/file/content?**', route => route.fulfill({ status: 200, contentType: 'video/mp4', body: '' }));
    await open(page, fleet, fleet.self, id);
    const row = result(page, 0), players = row.locator('.msg-videos > .video-player[data-video-inferred]');
    await row.locator('summary.tool-result-header').click();
    await (0, fixtures_js_1.expect)(players).toHaveCount(1);
    await players.first().evaluate(node => { node.dataset.kept = '1'; });
    await row.locator('.tool-output-btn').click();
    await (0, fixtures_js_1.expect)(row.locator('.tool-output-btn')).toHaveText('Copy full output');
    await (0, fixtures_js_1.expect)(players).toHaveCount(2);
    (0, fixtures_js_1.expect)(await players.evaluateAll(nodes => nodes.map(node => [node.dataset.kept ?? '', node.dataset.videoName]))).toEqual([['1', 'early.mp4'], ['', 'late.mp4']]);
});
(0, fixtures_js_1.test)('leaving the session mid-read retires it; the retained preview is restored ready to retry', async ({ page, fleet }) => {
    const id = '2026-12-08T03-00-00-capstal1';
    writeSession(fleet.self, id);
    let release = () => { };
    const gate = new Promise(resolve => { release = resolve; });
    let held = 0;
    await page.route(`${fleet.self.base}/api/sessions/${exact(id)}/messages?limit=1&**`, async (route) => {
        if (held++ === 0) {
            await gate;
            return route.fulfill({ json: { view: 'client', messages: [{ index: 0, id: 'r-cap', role: 'toolResult', toolName: 'bash', content: 'STALE FULL TEXT' }],
                    firstIndex: 0, lastIndex: 0, totalMessages: 2, hasMore: false, session: {} } }).catch(() => { });
        }
        return route.continue();
    });
    await open(page, fleet, fleet.self, id);
    const row = result(page, 0), button = row.locator('.tool-output-btn');
    await row.locator('summary.tool-result-header').click();
    await button.click();
    await (0, fixtures_js_1.expect)(button).toHaveText('Loading…');
    await fleet.select(fleet.self);
    release();
    await fleet.select(fleet.self, id);
    await (0, fixtures_js_1.expect)(button).toHaveText('Show full output (120 lines)');
    await (0, fixtures_js_1.expect)(button).toBeEnabled();
    (0, fixtures_js_1.expect)(await row.locator('.tool-result-content > pre').textContent()).toBe(PREVIEW);
    await button.click();
    await (0, fixtures_js_1.expect)(button).toHaveText('Copy full output');
    (0, fixtures_js_1.expect)(await row.locator('.tool-result-content > pre').textContent()).toBe(FULL);
});
(0, fixtures_js_1.test)('the full-output control is a 44px tap target that fits and works on a 390x844 touch screen', async ({ page, fleet }) => {
    const id = '2026-12-08T03-00-00-capphon1';
    writeSession(fleet.self, id);
    await open(page, fleet, fleet.self, id);
    await page.setViewportSize({ width: 390, height: 844 });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'hover', value: 'none' }, { name: 'pointer', value: 'coarse' }] });
    (0, fixtures_js_1.expect)(await page.evaluate(() => matchMedia('(hover: none)').matches)).toBe(true);
    const row = result(page, 0), button = row.locator('.tool-output-btn');
    await row.locator('summary.tool-result-header').click();
    const box = await button.boundingBox();
    (0, fixtures_js_1.expect)(box && box.height).toBeGreaterThanOrEqual(44);
    (0, fixtures_js_1.expect)(box && box.x + box.width).toBeLessThanOrEqual(390);
    await button.click();
    await (0, fixtures_js_1.expect)(button).toHaveText('Copy full output');
    (0, fixtures_js_1.expect)(await row.locator('.tool-result-content > pre').textContent()).toBe(FULL);
    (0, fixtures_js_1.expect)(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
