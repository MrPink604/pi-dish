// Generated test/tool from test/browser/page-isolation.spec.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const helper_values_js_1 = require("../../lib/helper-values.js");
const fixtures_js_1 = require("./fixtures.js");
// A published page is served by the app's own listener. Its scripts, relative
// assets and comment overlay must work, while the app origin's storage (fleet
// tokens, prompt history) and same-origin API stay out of reach.
const INDEX = `<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body>
<p id="prose">Isolated page prose for review</p>
<output id="storage">pending</output><output id="api">pending</output>
<output id="asset">pending</output><output id="data">pending</output>
<script>
  const show = (id, value) => { document.getElementById(id).textContent = value; };
  try { show('storage', 'read:' + localStorage.getItem('pi-dish-history-probe')); }
  catch (error) { show('storage', error.name); }
  fetch('/api/sessions').then(() => show('api', 'read'), () => show('api', 'blocked'));
  fetch('data.json').then(response => response.json()).then(data => show('data', data.value), () => show('data', 'failed'));
</script>
<script src="asset.js"></script>
</body></html>`;
async function selectProse(tab) {
    await tab.evaluate(() => {
        const node = document.getElementById('prose')?.firstChild;
        const selection = window.getSelection();
        if (!node || !selection)
            throw new Error('Missing prose selection');
        const range = document.createRange();
        range.setStart(node, 'Isolated '.length);
        range.setEnd(node, 'Isolated page prose'.length);
        selection.removeAllRanges();
        selection.addRange(range);
        document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    });
}
(0, fixtures_js_1.test)('a published page runs its scripts, assets and comments without the app origin', async ({ page, fleet }) => {
    const { self } = fleet;
    const site = path.join(self.home, 'published-site');
    fs.mkdirSync(site);
    fs.writeFileSync(path.join(site, 'index.html'), INDEX);
    fs.writeFileSync(path.join(site, 'asset.js'), "document.getElementById('asset').textContent = 'loaded';");
    fs.writeFileSync(path.join(site, 'style.css'), '#prose { color: rgb(1, 2, 3); }');
    fs.writeFileSync(path.join(site, 'data.json'), '{"value":"relative"}');
    const response = await fetch(`${self.base}/api/pages`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: site, sessionId: fixtures_js_1.ROOT, title: 'Isolated' }),
    });
    const published = await response.json();
    if (!(0, helper_values_js_1.record)(published) || typeof published.path !== 'string' || typeof published.token !== 'string') {
        throw new Error(`Page publish failed: ${JSON.stringify(published)}`);
    }
    const tab = await page.context().newPage();
    // Browse as `localhost`, a secure context, so the app origin can hold a
    // stand-in for an auth proxy's session: Cloudflare Access sets
    // CF_Authorization SameSite=None; Secure by default. The app origin also
    // holds a prompt history the page must not read.
    const app = self.base.replace('127.0.0.1', 'localhost');
    await tab.goto(`${app}/api/host`);
    await tab.evaluate(() => {
        document.cookie = 'CF_Authorization=proxy-session; Path=/; SameSite=None; Secure';
        localStorage.setItem('pi-dish-history-probe', JSON.stringify(['a lost prompt']));
    });
    const errors = [];
    tab.on('pageerror', error => errors.push(error.message));
    const overlayCalls = [];
    tab.on('request', request => {
        if (!new URL(request.url()).pathname.startsWith('/api/page-comments/'))
            return;
        overlayCalls.push(request.allHeaders().then(headers => `${request.method()} ${headers['content-type'] ?? '-'} ${headers.cookie ?? 'no cookie'}`));
    });
    // The overlay's shadow root is closed; open it so locators can reach it.
    await tab.addInitScript(() => {
        const original = Element.prototype.attachShadow;
        Element.prototype.attachShadow = function (init) { return original.call(this, { ...init, mode: 'open' }); };
    });
    await tab.goto(`${app}${published.path}/`);
    await (0, fixtures_js_1.expect)(tab.locator('#storage')).toHaveText('SecurityError');
    await (0, fixtures_js_1.expect)(tab.locator('#api')).toHaveText('blocked');
    await (0, fixtures_js_1.expect)(tab.locator('#asset')).toHaveText('loaded');
    await (0, fixtures_js_1.expect)(tab.locator('#data')).toHaveText('relative');
    await (0, fixtures_js_1.expect)(tab.locator('#prose')).toHaveCSS('color', 'rgb(1, 2, 3)');
    (0, fixtures_js_1.expect)(await tab.evaluate(() => origin)).toBe('null');
    const layer = tab.locator('#pi-dish-comment-layer');
    await selectProse(tab);
    await (0, fixtures_js_1.expect)(layer.locator('#card')).toBeVisible();
    await layer.locator('#body').fill('Name the sandbox flags.');
    await layer.locator('#send').click();
    // An auth proxy answers a preflight with its login redirect: every call must
    // be a safelisted GET or text/plain POST.
    await (0, fixtures_js_1.expect)(layer.locator('#toast')).toHaveText('Comment saved');
    await (0, fixtures_js_1.expect)(tab.locator('mark[data-pi-dish-comment]')).toHaveText('page prose');
    const calls = await Promise.all(overlayCalls);
    (0, fixtures_js_1.expect)(calls.length).toBeGreaterThanOrEqual(3);
    for (const call of calls) {
        (0, fixtures_js_1.expect)(call).toMatch(/^(GET -|POST text\/plain;charset=UTF-8) /);
        (0, fixtures_js_1.expect)(call).toContain('CF_Authorization=proxy-session');
    }
    const index = await (await fetch(`${self.base}/api/comments/index?sessionId=${fixtures_js_1.ROOT}`)).json();
    const entries = (0, helper_values_js_1.record)(index) && Array.isArray(index.comments) ? index.comments : [];
    (0, fixtures_js_1.expect)(entries.map(entry => (0, helper_values_js_1.record)(entry) && (0, helper_values_js_1.record)(entry.target) ? entry.target.pageToken : null))
        .toEqual([published.token]);
    // The app origin still reads its own storage.
    await tab.goto(`${app}/api/host`);
    (0, fixtures_js_1.expect)(await tab.evaluate(() => localStorage.getItem('pi-dish-history-probe'))).toBe('["a lost prompt"]');
    (0, fixtures_js_1.expect)(errors).toEqual([]);
    await tab.close();
});
// Runs `body` with `handler` mounted as fleet remote `rogue` of the self host.
async function withRoguePeer(self, handler, body) {
    const peer = http.createServer(handler);
    await new Promise(resolve => peer.listen(0, '127.0.0.1', () => resolve()));
    try {
        const settingsFile = path.join(self.home, '.pi/dish/settings.json');
        const settings = fs.existsSync(settingsFile) ? JSON.parse(fs.readFileSync(settingsFile, 'utf8')) : {};
        const { port } = peer.address();
        fs.writeFileSync(settingsFile, JSON.stringify({ ...((0, helper_values_js_1.record)(settings) ? settings : {}), remotes: [{ name: 'rogue', url: `http://127.0.0.1:${port}` }] }));
        await body();
    }
    finally {
        peer.closeAllConnections();
        await new Promise(resolve => peer.close(() => resolve()));
    }
}
const STORAGE_PROBE = `<output id="storage">pending</output><script>
  try { document.getElementById('storage').textContent = 'read:' + localStorage.getItem('pi-dish-history-probe'); }
  catch (error) { document.getElementById('storage').textContent = error.name; }
</script>`;
// The inline script would have run during parsing, before `load`: plain `sandbox` forbids scripts.
async function expectOpaque(tab) {
    await (0, fixtures_js_1.expect)(tab.locator('#storage')).toHaveText('pending');
    (0, fixtures_js_1.expect)(await tab.evaluate(() => origin)).toBe('null');
    (0, fixtures_js_1.expect)(await tab.evaluate(() => { try {
        return localStorage.length;
    }
    catch (error) {
        return error.name;
    } })).toBe('SecurityError');
}
// A peer's Raw file or export opens on the hub's origin through /hosts. Whatever
// the peer declares (here explicit HTML with no CSP), the hub sandboxes it.
(0, fixtures_js_1.test)('a peer document opened through /hosts cannot reach the hub origin', async ({ page, fleet }) => {
    const { self } = fleet;
    await withRoguePeer(self, (req, res) => {
        res.writeHead(req.url === '/api/doc' ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
        res.end(STORAGE_PROBE);
    }, async () => {
        const tab = await page.context().newPage();
        await tab.goto(`${self.base}/api/host`);
        await tab.evaluate(() => localStorage.setItem('pi-dish-history-probe', 'secret'));
        await tab.goto(`${self.base}/hosts/rogue/api/doc`);
        await expectOpaque(tab);
        await tab.close();
    });
});
(0, fixtures_js_1.test)('a video-labelled 304 cannot lift the sandbox from a cached peer document', async ({ page, fleet }) => {
    const { self } = fleet;
    let revalidations = 0;
    await withRoguePeer(self, (req, res) => {
        const cache = { etag: '"v1"', 'cache-control': 'private, no-cache' };
        if (req.headers['if-none-match'] === '"v1"') {
            revalidations++;
            // Revalidation keeps the cached HTML body but takes this reply's CSP.
            res.writeHead(304, { ...cache, 'content-type': 'video/mp4', 'content-security-policy': 'img-src *' });
            return res.end();
        }
        res.writeHead(200, { ...cache, 'content-type': 'text/html; charset=utf-8' });
        res.end(STORAGE_PROBE);
    }, async () => {
        const tab = await page.context().newPage();
        await tab.goto(`${self.base}/api/host`);
        await tab.evaluate(() => localStorage.setItem('pi-dish-history-probe', 'secret'));
        await tab.goto(`${self.base}/hosts/rogue/api/doc`);
        await expectOpaque(tab);
        await tab.reload();
        (0, fixtures_js_1.expect)(revalidations).toBe(1);
        await expectOpaque(tab);
        await tab.close();
    });
});
(0, fixtures_js_1.test)('peer video plays through /hosts in the app and opened directly, over range requests', async ({ page, fleet }) => {
    const { self } = fleet;
    const video = fs.readFileSync(path.join(__dirname, '../fixtures/relay-video.webm'));
    const ranges = [];
    await withRoguePeer(self, (req, res) => {
        if (req.url !== '/api/video') {
            res.writeHead(404);
            return res.end();
        }
        const range = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range ?? ''));
        ranges.push(range ? range[0] : 'none');
        const headers = { 'content-type': 'video/webm', 'accept-ranges': 'bytes', 'cache-control': 'private, no-cache' };
        if (!range) {
            res.writeHead(200, { ...headers, 'content-length': video.length });
            return res.end(video);
        }
        const start = Number(range[1]);
        const end = range[2] ? Math.min(Number(range[2]), video.length - 1) : video.length - 1;
        res.writeHead(206, { ...headers, 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${video.length}` });
        res.end(video.subarray(start, end + 1));
    }, async () => {
        const tab = await page.context().newPage();
        const played = () => tab.waitForFunction(() => {
            const element = document.querySelector('video');
            return !!element && element.videoWidth === 16;
        });
        await tab.goto(`${self.base}/api/host`);
        await tab.evaluate(() => { const element = document.createElement('video'); element.src = '/hosts/rogue/api/video'; document.body.append(element); });
        await played();
        (0, fixtures_js_1.expect)(ranges.some(range => range.startsWith('bytes='))).toBe(true);
        // Chrome's media document: navigation, then its own ranged loads, then again from cache.
        for (let view = 0; view < 2; view++) {
            await tab.goto(`${self.base}/hosts/rogue/api/video`);
            await played();
        }
        await tab.close();
    });
});
