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
function writeSession(host, id) {
    const dir = (0, node_path_1.join)(host.home, '.pi/agent/sessions/cap-project');
    (0, node_fs_1.mkdirSync)(dir, { recursive: true });
    const result = (entry, text) => ({ type: 'message', id: entry, timestamp: '2026-12-08T03:00:01.000Z',
        message: { role: 'toolResult', toolCallId: `call-${entry}`, toolName: 'bash', content: [{ type: 'text', text }] } });
    (0, node_fs_1.writeFileSync)((0, node_path_1.join)(dir, `${id}.jsonl`), [
        { type: 'session', version: 3, id, cwd: '/fixture/cap-project', timestamp: '2026-12-08T03:00:00.000Z' },
        result('r-cap', FULL), result('r-json', JSON_PREFIX),
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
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
    const requests = [];
    page.on('request', request => { if (request.url().includes(`/api/sessions/${id}/messages`))
        requests.push(new URL(request.url()).search); });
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
    (0, fixtures_js_1.expect)(requests.at(-1)).toBe('?limit=1&before=1&view=client');
    await page.evaluate(() => {
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { document.body.dataset.copied = text; } } });
    });
    await row.locator('.tool-output-btn').click();
    await (0, fixtures_js_1.expect)(row.locator('.tool-output-btn')).toHaveText('Copied');
    (0, fixtures_js_1.expect)(await page.evaluate(() => document.body.dataset.copied)).toBe(FULL);
    (0, fixtures_js_1.expect)(requests.filter(search => search.startsWith('?limit=1&'))).toHaveLength(1);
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
    (0, fixtures_js_1.expect)(reads.map(request => request.url().startsWith(`${fleet.peer.base}/api/sessions/${id}/messages?`))).toEqual([true]);
    (0, fixtures_js_1.expect)(await reads[0].headerValue('authorization')).toBe(`Bearer ${fleet.peer.token}`);
});
(0, fixtures_js_1.test)('a failed or retargeted full read never replaces the preview, and a retry still works', async ({ page, fleet }) => {
    const id = '2026-12-08T03-00-00-capfail1';
    writeSession(fleet.self, id);
    const replies = ['error', 'other', 'real'];
    await page.route(`${fleet.self.base}/api/sessions/${id}/messages?limit=1&**`, async (route) => {
        const reply = replies.shift();
        if (reply === 'error')
            return route.fulfill({ status: 500, json: { error: 'disk unavailable' } });
        if (reply === 'other') {
            return route.fulfill({ json: { view: 'client', messages: [{ index: 0, id: 'r-other', role: 'toolResult', toolName: 'bash', content: 'someone else' }],
                    firstIndex: 0, lastIndex: 0, totalMessages: 2, hasMore: false, session: {} } });
        }
        return route.continue();
    });
    await open(page, fleet, fleet.self, id);
    const row = result(page, 0), button = row.locator('.tool-output-btn'), pre = row.locator('.tool-result-content > pre');
    await row.locator('summary.tool-result-header').click();
    await button.click();
    await (0, fixtures_js_1.expect)(button).toHaveText(/^Failed: .*disk unavailable.* — retry$/);
    (0, fixtures_js_1.expect)(await pre.textContent()).toBe(PREVIEW);
    await button.click();
    await (0, fixtures_js_1.expect)(button).toHaveText('Failed: this output has changed; reload the session — retry');
    (0, fixtures_js_1.expect)(await pre.textContent()).toBe(PREVIEW);
    await button.click();
    await (0, fixtures_js_1.expect)(button).toHaveText('Copy full output');
    (0, fixtures_js_1.expect)(await pre.textContent()).toBe(FULL);
});
(0, fixtures_js_1.test)('leaving the session mid-read retires it; the retained preview is restored ready to retry', async ({ page, fleet }) => {
    const id = '2026-12-08T03-00-00-capstal1';
    writeSession(fleet.self, id);
    let release = () => { };
    const gate = new Promise(resolve => { release = resolve; });
    let held = 0;
    await page.route(`${fleet.self.base}/api/sessions/${id}/messages?limit=1&**`, async (route) => {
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
