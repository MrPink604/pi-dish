// Generated test/tool from test/browser/review-mobile-exit.spec.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const helper_values_js_1 = require("../../lib/helper-values.js");
const fixtures_js_1 = require("./fixtures.js");
fixtures_js_1.test.use({ instrumentApp: false, liveSessions: true });
const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++)
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        table[n] = c >>> 0;
    }
    return table;
})();
function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++)
        c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const tag = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
    return Buffer.concat([len, tag, data, crc]);
}
function makeShotPng(rgb) {
    const width = 240, height = 150, stride = 1 + width * 3;
    const raw = Buffer.alloc(stride * height);
    for (let y = 0; y < height; y++) {
        const row = y * stride;
        raw[row] = 0;
        for (let x = 0; x < width; x++) {
            const off = row + 1 + x * 3;
            raw[off] = rgb[0];
            raw[off + 1] = rgb[1];
            raw[off + 2] = rgb[2];
        }
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', zlib.deflateSync(raw)),
        pngChunk('IEND', Buffer.alloc(0)),
    ]);
}
function seedSession(host) {
    const workDir = path.join(host.home, 'work');
    const shotsDir = path.join(host.home, '.pi/dish/uploads', `pi-${fixtures_js_1.ROOT}`);
    fs.mkdirSync(workDir, { recursive: true });
    fs.mkdirSync(shotsDir, { recursive: true });
    fs.writeFileSync(path.join(shotsDir, 'shot-a.png'), makeShotPng([22, 110, 180]));
    fs.writeFileSync(path.join(shotsDir, 'shot-b.png'), makeShotPng([32, 145, 130]));
    const sessionPath = path.join(host.home, '.pi/agent/sessions/project', `${fixtures_js_1.ROOT}.jsonl`);
    fs.writeFileSync(sessionPath, [
        { type: 'session', cwd: workDir, timestamp: '2026-09-09T00:00:00.000Z' },
        { type: 'message', message: { role: 'user', content: 'Please stage the visual review.' } },
        { type: 'message', message: { role: 'assistant', content: 'Review deck staged below.' } },
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
    return { workDir, shotsDir };
}
async function createReview(base, sessionId, spec, headers = {}) {
    const res = await fetch(`${base}/api/sessions/${encodeURIComponent(sessionId)}/reviews`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Pi-Dish-Client': '1', ...headers },
        body: JSON.stringify(spec),
    });
    const body = await res.json();
    if (!res.ok || !(0, helper_values_js_1.record)(body) || !(0, helper_values_js_1.record)(body.review) || typeof body.review.id !== 'string') {
        throw new Error(`Review creation failed (${res.status}): ${JSON.stringify(body)}`);
    }
    return { id: body.review.id };
}
async function publishPage(base, payload, headers = {}) {
    const res = await fetch(`${base}/api/pages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(payload),
    });
    const body = await res.json();
    if (!res.ok || !(0, helper_values_js_1.record)(body) || typeof body.path !== 'string' || typeof body.token !== 'string') {
        throw new Error(`Page publish failed (${res.status}): ${JSON.stringify(body)}`);
    }
    return { path: body.path, token: body.token };
}
async function emulateStandaloneAndOpenShadow(page) {
    await page.addInitScript(() => {
        const origMatchMedia = window.matchMedia.bind(window);
        window.matchMedia = (query) => {
            if (query === '(display-mode: standalone)') {
                return {
                    matches: true,
                    media: query,
                    onchange: null,
                    addListener() { },
                    removeListener() { },
                    addEventListener() { },
                    removeEventListener() { },
                    dispatchEvent() { return false; },
                };
            }
            return origMatchMedia(query);
        };
        const origShadow = Element.prototype.attachShadow;
        Element.prototype.attachShadow = function (init) {
            return origShadow.call(this, { ...init, mode: 'open' });
        };
    });
}
async function openShadowOnly(page) {
    await page.addInitScript(() => {
        const origShadow = Element.prototype.attachShadow;
        Element.prototype.attachShadow = function (init) {
            return origShadow.call(this, { ...init, mode: 'open' });
        };
    });
}
(0, fixtures_js_1.test)('mobile PWA review exit: companion page and shot lightbox close control, history back, in-page anchor escape, and desktop parity', async ({ page, fleet }) => {
    const { self } = fleet;
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const { workDir, shotsDir } = seedSession(self);
    const compDir = path.join(workDir, 'companion');
    fs.mkdirSync(compDir, { recursive: true });
    fs.writeFileSync(path.join(compDir, 'index.html'), `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body{font-family:sans-serif;background:#002b36;color:#93a1a1;padding:16px}a{color:#268bd2}</style></head>
    <body><h1>Companion Review Sheet</h1><p><a id="jumpSection" href="#section-2">Jump to section 2</a></p>
    <div style="height:600px"></div><h2 id="section-2">Section 2</h2><p>Details for review.</p></body></html>`);
    const companion = await publishPage(self.base, { path: compDir, sessionId: fixtures_js_1.ROOT, title: 'Companion Review Sheet' });
    const deck = await createReview(self.base, fixtures_js_1.ROOT, {
        title: 'Mobile exit check',
        companionPage: companion.path,
        cards: [{
                id: 'c1',
                title: 'Visual check',
                context: 'Inspect shots and the companion page.',
                media: [
                    { src: path.join(shotsDir, 'shot-a.png'), label: 'Shot A' },
                    { src: path.join(shotsDir, 'shot-b.png'), label: 'Shot B' },
                ],
                questions: [{
                        id: 'pick',
                        type: 'choice',
                        prompt: 'Pick one',
                        default: 'a',
                        options: [{ value: 'a', label: 'Option A' }, { value: 'b', label: 'Option B' }],
                    }],
            }],
    });
    // Use a clean mobile standalone PWA tab at 390x844.
    const tab = await page.context().newPage();
    tab.on('pageerror', error => errors.push(error.message));
    const shotDir = process.env.REVIEW_EXIT_SCREENSHOT_DIR;
    try {
        await emulateStandaloneAndOpenShadow(tab);
        await tab.setViewportSize({ width: 390, height: 844 });
        await tab.goto(self.base);
        await tab.getByRole('button', { name: 'Open session list' }).click();
        await tab.locator(`.session-item[data-id="${fixtures_js_1.ROOT}"][data-host="${self.hostId}"]`).click();
        const deckEl = tab.locator(`.review-deck[data-review-id="${deck.id}"]`);
        await (0, fixtures_js_1.expect)(deckEl).toBeVisible();
        await (0, fixtures_js_1.expect)(deckEl).toHaveClass(/\bis-open\b/);
        // Edit draft so we verify exit never answers/dismisses or loses draft.
        await deckEl.locator('.review-option[data-question-id="pick"][data-value="b"]').click();
        await (0, fixtures_js_1.expect)(deckEl.locator('.review-option[data-question-id="pick"][data-value="b"]')).toHaveAttribute('aria-pressed', 'true');
        // 1. Review shot lightbox: close control is >=44px and returns to chat with review still pending.
        await deckEl.locator('.review-shot-btn[data-card-index="0"][data-shot-index="0"]').click();
        const lightbox = tab.locator('.lightbox-overlay.review-lightbox');
        await (0, fixtures_js_1.expect)(lightbox).toBeVisible();
        const lbClose = lightbox.getByRole('button', { name: 'Close image' });
        const lbBox = await lbClose.boundingBox();
        (0, fixtures_js_1.expect)(lbBox && lbBox.width >= 44 && lbBox.height >= 44, 'lightbox close button >= 44x44 at 390px').toBe(true);
        (0, fixtures_js_1.expect)(lbBox && lbBox.y + lbBox.height <= 844 && lbBox.x + lbBox.width <= 390, 'lightbox close inside viewport').toBe(true);
        if (shotDir) {
            fs.mkdirSync(shotDir, { recursive: true });
            await tab.screenshot({ path: path.join(shotDir, 'fixed-lightbox-390x844.png') });
        }
        await lbClose.click();
        await (0, fixtures_js_1.expect)(lightbox).toHaveCount(0);
        await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}/`);
        await (0, fixtures_js_1.expect)(deckEl).toHaveClass(/\bis-open\b/);
        await (0, fixtures_js_1.expect)(deckEl.locator('.review-option[data-question-id="pick"][data-value="b"]')).toHaveAttribute('aria-pressed', 'true');
        // 2. Review shot lightbox -> history back (Android back) closes lightbox and stays in the app at `/`.
        await deckEl.locator('.review-shot-btn[data-card-index="0"][data-shot-index="0"]').click();
        await (0, fixtures_js_1.expect)(lightbox).toBeVisible();
        await tab.goBack();
        await (0, fixtures_js_1.expect)(lightbox).toHaveCount(0);
        await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}/`);
        await (0, fixtures_js_1.expect)(deckEl).toBeVisible();
        await (0, fixtures_js_1.expect)(deckEl).toHaveClass(/\bis-open\b/);
        // 3. Companion page (`Full ↗`) opens in-window on mobile PWA, shows a thumb-reachable `← Back` control,
        // and tapping it returns to the chat with the review still pending and draft intact.
        let popupOpened = false;
        const onPopup = () => { popupOpened = true; };
        tab.context().on('page', onPopup);
        await deckEl.locator('.review-page-link').click();
        await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}${companion.path}/`);
        tab.context().off('page', onPopup);
        (0, fixtures_js_1.expect)(popupOpened, 'mobile PWA opens same-origin companion page in-window, not target=_blank').toBe(false);
        const backBtn = tab.locator('#pi-dish-comment-layer #back');
        await (0, fixtures_js_1.expect)(backBtn).toBeVisible();
        await (0, fixtures_js_1.expect)(backBtn).toHaveAttribute('aria-label', 'Back to chat');
        const backBox = await backBtn.boundingBox();
        (0, fixtures_js_1.expect)(backBox && backBox.height >= 44 && backBox.width >= 44, 'companion back control >= 44px').toBe(true);
        (0, fixtures_js_1.expect)(backBox && backBox.x >= 0 && backBox.y >= 0 && backBox.x + backBox.width <= 390 && backBox.y + backBox.height <= 844, 'back control inside 390x844 viewport').toBe(true);
        if (shotDir) {
            await tab.screenshot({ path: path.join(shotDir, 'fixed-companion-page-390x844.png') });
        }
        await backBtn.click();
        await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}/`);
        await (0, fixtures_js_1.expect)(deckEl).toBeVisible();
        await (0, fixtures_js_1.expect)(deckEl).toHaveClass(/\bis-open\b/);
        await (0, fixtures_js_1.expect)(deckEl.locator('.review-option[data-question-id="pick"][data-value="b"]')).toHaveAttribute('aria-pressed', 'true');
        // 4. Companion page -> Android history back (`page.goBack()`) returns to `/` (still in the app!).
        await deckEl.locator('.review-page-link').click();
        await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}${companion.path}/`);
        await tab.goBack();
        await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}/`);
        await (0, fixtures_js_1.expect)(deckEl).toBeVisible();
        await (0, fixtures_js_1.expect)(deckEl).toHaveClass(/\bis-open\b/);
        await (0, fixtures_js_1.expect)(deckEl.locator('.review-option[data-question-id="pick"][data-value="b"]')).toHaveAttribute('aria-pressed', 'true');
        // 5. Clicking an in-page hash anchor on the companion page does not trap `← Back` in an in-page step.
        await deckEl.locator('.review-page-link').click();
        await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}${companion.path}/`);
        await tab.locator('#jumpSection').click();
        await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}${companion.path}/#section-2`);
        await backBtn.click();
        await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}/`);
        await (0, fixtures_js_1.expect)(deckEl).toBeVisible();
        await (0, fixtures_js_1.expect)(deckEl).toHaveClass(/\bis-open\b/);
    }
    finally {
        await tab.close();
    }
    // 6. Desktop parity: `Full ↗` still opens a new tab at desktop width, and Escape closes lightbox cleanly.
    await page.setViewportSize({ width: 1280, height: 800 });
    await fleet.row(self, fixtures_js_1.ROOT).click();
    const desktopDeck = page.locator(`.review-deck[data-review-id="${deck.id}"]`);
    await (0, fixtures_js_1.expect)(desktopDeck).toBeVisible();
    const [desktopPopup] = await Promise.all([
        page.context().waitForEvent('page'),
        desktopDeck.locator('.review-page-link').click(),
    ]);
    await (0, fixtures_js_1.expect)(desktopPopup).toHaveURL(`${self.base}${companion.path}/`);
    await desktopPopup.close();
    await desktopDeck.locator('.review-shot-btn[data-card-index="0"][data-shot-index="0"]').click();
    await (0, fixtures_js_1.expect)(page.locator('.lightbox-overlay.review-lightbox')).toBeVisible();
    await page.keyboard.press('Escape');
    await (0, fixtures_js_1.expect)(page.locator('.lightbox-overlay.review-lightbox')).toHaveCount(0);
    await fixtures_js_1.expect.poll(() => page.evaluate(() => {
        const s = history.state;
        return s && 'piDishReviewLightbox' in s;
    })).toBeFalsy();
    (0, fixtures_js_1.expect)(errors).toEqual([]);
});
(0, fixtures_js_1.test)('cold deep links, forms, rendered file pages, peer /hosts/<name> relay, private PIN fail-closed, and version skew', async ({ page, fleet }) => {
    const { self, peer } = fleet;
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    // Register `peer` as hub-proxied `/hosts/remote` on `self`.
    fs.writeFileSync(path.join(self.home, '.pi/dish/settings.json'), JSON.stringify({
        remotes: [{ name: 'remote', url: peer.base, token: peer.token }],
    }));
    const { workDir } = seedSession(self);
    const { workDir: peerWork } = seedSession(peer);
    const compDir = path.join(workDir, 'cold-companion');
    fs.mkdirSync(compDir, { recursive: true });
    fs.writeFileSync(path.join(compDir, 'index.html'), '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><h1>Cold companion</h1></body></html>');
    const coldComp = await publishPage(self.base, { path: compDir, sessionId: fixtures_js_1.ROOT, title: 'Cold companion' });
    const formDir = path.join(workDir, 'form-review');
    fs.mkdirSync(formDir, { recursive: true });
    fs.writeFileSync(path.join(formDir, 'index.html'), `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>
    <h1>Form review</h1><script type="application/pi-dish-form">${JSON.stringify({
        title: 'Quick sign-off',
        fields: [{ id: 'ok', type: 'choice', label: 'Ship?', default: 'yes', options: ['yes', 'no'] }],
    })}</script></body></html>`);
    const formPage = await publishPage(self.base, { path: formDir, sessionId: fixtures_js_1.ROOT, title: 'Form review' });
    const mdFile = path.join(workDir, 'review-report.md');
    fs.writeFileSync(mdFile, '# Review Report\n\nRendered file page for mobile check.');
    const filePage = await publishPage(self.base, { path: mdFile, sessionId: fixtures_js_1.ROOT, title: 'Review Report', renderer: 'file' });
    const selfDeck = await createReview(self.base, fixtures_js_1.ROOT, {
        title: 'Local pending deck',
        companionPage: coldComp.path,
        cards: [{
                id: 'c1',
                title: 'Step 1',
                context: 'Pending review in local session.',
                questions: [{ id: 'ok', type: 'approve', prompt: 'Approve?', default: 'approve' }],
            }],
    });
    const peerCompDir = path.join(peerWork, 'peer-companion');
    fs.mkdirSync(peerCompDir, { recursive: true });
    fs.writeFileSync(path.join(peerCompDir, 'index.html'), '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><h1>Peer companion</h1></body></html>');
    const peerComp = await publishPage(peer.base, { path: peerCompDir, sessionId: fixtures_js_1.ROOT, title: 'Peer companion' }, { Authorization: `Bearer ${peer.token}` });
    const peerDeck = await createReview(peer.base, fixtures_js_1.ROOT, {
        title: 'Peer pending deck',
        companionPage: peerComp.path,
        cards: [{
                id: 'c1',
                title: 'Peer card',
                context: 'Lives on remote peer.',
                questions: [{ id: 'ok', type: 'approve', prompt: 'Approve peer?', default: 'approve' }],
            }],
    }, { Authorization: `Bearer ${peer.token}` });
    // Clear saved session & direct-peer list so fresh tabs start truly cold and use hub `/hosts/remote`.
    await page.evaluate(() => {
        localStorage.removeItem('pi-dish-hosts');
        localStorage.removeItem('pi-dish-session');
    });
    const shotDir = process.env.REVIEW_EXIT_SCREENSHOT_DIR;
    // 1. Cold deep link straight to `/page/<token>/` (no prior history, empty localStorage) -> `← Back` opens owning session.
    const coldTab = await page.context().newPage();
    coldTab.on('pageerror', error => errors.push(error.message));
    try {
        await openShadowOnly(coldTab);
        await coldTab.setViewportSize({ width: 390, height: 844 });
        await coldTab.goto(`${self.base}${coldComp.path}/`);
        const backBtn = coldTab.locator('#pi-dish-comment-layer #back');
        await (0, fixtures_js_1.expect)(backBtn).toBeVisible();
        await backBtn.click();
        await (0, fixtures_js_1.expect)(coldTab).toHaveURL(`${self.base}/`);
        await (0, fixtures_js_1.expect)(coldTab.locator(`.review-deck[data-review-id="${selfDeck.id}"]`)).toBeVisible();
        await (0, fixtures_js_1.expect)(coldTab.locator(`.review-deck[data-review-id="${selfDeck.id}"]`)).toHaveClass(/\bis-open\b/);
    }
    finally {
        await coldTab.close();
    }
    // 2. Cold deep link to `/forms/<token>` AND `/page` -> `Answer in pi-dish` -> `/forms` -> `← Back` goes directly to chat (no loop).
    await page.evaluate(() => localStorage.removeItem('pi-dish-session'));
    const formTab = await page.context().newPage();
    formTab.on('pageerror', error => errors.push(error.message));
    try {
        await formTab.setViewportSize({ width: 390, height: 844 });
        await formTab.goto(`${self.base}/forms/${formPage.token}`);
        const formBack = formTab.locator('.pdf-app-nav .pdf-back');
        await (0, fixtures_js_1.expect)(formBack).toBeVisible();
        const formBackBox = await formBack.boundingBox();
        (0, fixtures_js_1.expect)(formBackBox && formBackBox.height >= 44, 'forms back button >= 44px').toBe(true);
        if (shotDir) {
            fs.mkdirSync(shotDir, { recursive: true });
            await formTab.screenshot({ path: path.join(shotDir, 'fixed-forms-390x844.png') });
        }
        await formBack.click();
        await (0, fixtures_js_1.expect)(formTab).toHaveURL(`${self.base}/`);
        await (0, fixtures_js_1.expect)(formTab.locator(`.review-deck[data-review-id="${selfDeck.id}"]`)).toBeVisible();
        // Also test `/page/<token>/` -> `Answer in pi-dish` -> `/forms/<token>` -> `← Back` escapes straight to `/`.
        await formTab.goto(`${self.base}${formPage.path}/`);
        await formTab.locator('a[data-pi-dish-answer]').click();
        await (0, fixtures_js_1.expect)(formTab).toHaveURL(`${self.base}/forms/${formPage.token}`);
        await formTab.locator('.pdf-app-nav .pdf-back').click();
        await (0, fixtures_js_1.expect)(formTab).toHaveURL(`${self.base}/`);
        // Error state on `/forms/<missing>` still provides a working `← Back` control.
        await formTab.goto(`${self.base}/forms/missing-token-12345`);
        await (0, fixtures_js_1.expect)(formTab.locator('.pdf-error')).toBeVisible();
        await (0, fixtures_js_1.expect)(formTab.locator('.pdf-app-nav .pdf-back')).toBeVisible();
    }
    finally {
        await formTab.close();
    }
    // 3. Rendered file page `/page/<fileToken>` shows `← Back` for owner (and omits it for public anonymous view).
    await page.evaluate(() => localStorage.removeItem('pi-dish-session'));
    const fileTab = await page.context().newPage();
    fileTab.on('pageerror', error => errors.push(error.message));
    try {
        await fileTab.setViewportSize({ width: 390, height: 844 });
        await fileTab.goto(`${self.base}${filePage.path}`);
        const fileBack = fileTab.locator('.file-view-header .file-view-back');
        await (0, fixtures_js_1.expect)(fileBack).toBeVisible();
        const fileBackBox = await fileBack.boundingBox();
        (0, fixtures_js_1.expect)(fileBackBox && fileBackBox.height >= 44, 'file page back button >= 44px').toBe(true);
        if (shotDir) {
            fs.mkdirSync(shotDir, { recursive: true });
            await fileTab.screenshot({ path: path.join(shotDir, 'fixed-file-page-390x844.png') });
        }
        await fileBack.click();
        await (0, fixtures_js_1.expect)(fileTab).toHaveURL(`${self.base}/`);
        await (0, fixtures_js_1.expect)(fileTab.locator(`.review-deck[data-review-id="${selfDeck.id}"]`)).toBeVisible();
    }
    finally {
        await fileTab.close();
    }
    const publicFileHtml = await (await fetch(`${self.base}${filePage.path}`, {
        headers: { 'x-pi-dish-page-comments': 'off' },
    })).text();
    (0, fixtures_js_1.expect)(publicFileHtml).not.toContain('file-view-back');
    // 4. Peer `/hosts/remote` proxied review companion page: mobile in-window Back AND cold deep-link resolution.
    await page.evaluate(() => localStorage.removeItem('pi-dish-session'));
    const peerTab = await page.context().newPage();
    peerTab.on('pageerror', error => errors.push(error.message));
    try {
        await emulateStandaloneAndOpenShadow(peerTab);
        await peerTab.setViewportSize({ width: 390, height: 844 });
        // Cold deep-link to peer page served through hub -> `← Back` resolves peer session via hub relay!
        await peerTab.goto(`${self.base}${peerComp.path}/`);
        const peerBack = peerTab.locator('#pi-dish-comment-layer #back');
        await (0, fixtures_js_1.expect)(peerBack).toBeVisible();
        await peerBack.click();
        await (0, fixtures_js_1.expect)(peerTab).toHaveURL(`${self.base}/`);
        const peerDeckEl = peerTab.locator(`.review-deck[data-review-id="${peerDeck.id}"]`);
        await (0, fixtures_js_1.expect)(peerDeckEl).toBeVisible();
        await (0, fixtures_js_1.expect)(peerDeckEl).toHaveClass(/\bis-open\b/);
        // From peer chat, tapping `Full ↗` opens in-window and `goBack()` returns to hub chat with peer review still open.
        await peerDeckEl.locator('.review-page-link').click();
        await (0, fixtures_js_1.expect)(peerTab).toHaveURL(`${self.base}${peerComp.path}/`);
        await peerTab.goBack();
        await (0, fixtures_js_1.expect)(peerTab).toHaveURL(`${self.base}/`);
        await (0, fixtures_js_1.expect)(peerDeckEl).toBeVisible();
        await (0, fixtures_js_1.expect)(peerDeckEl).toHaveClass(/\bis-open\b/);
    }
    finally {
        await peerTab.close();
    }
    // 5. Private session fail-closed: locked private page returns 404 on `/api/pages/:token/return`.
    await fetch(`${self.base}/api/private-sessions/pin`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: '4321' }),
    });
    const unlockBody = await (await fetch(`${self.base}/api/private-sessions/unlock`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: '4321' }),
    })).json();
    const unlockToken = (0, helper_values_js_1.record)(unlockBody) && typeof unlockBody.token === 'string' ? unlockBody.token : '';
    const privId = '2026-09-09T00-06-00-privpage1';
    const privDir = path.join(self.home, '.local', 'state', 'pi-dish', 'private-sessions', 'pi');
    fs.mkdirSync(privDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(privDir, `${privId}.jsonl`), JSON.stringify({ type: 'session', cwd: workDir, timestamp: '2026-09-09T00:06:00.000Z' }) + '\n');
    const privCompDir = path.join(workDir, 'priv-comp');
    fs.mkdirSync(privCompDir, { recursive: true });
    fs.writeFileSync(path.join(privCompDir, 'index.html'), '<!doctype html><html><body>Private companion</body></html>');
    const privPage = await publishPage(self.base, { path: privCompDir, sessionId: privId, title: 'Private companion' }, { 'x-pi-dish-private-unlock': unlockToken });
    const lockedReturn = await fetch(`${self.base}/api/pages/${privPage.token}/return`);
    (0, fixtures_js_1.expect)(lockedReturn.status).toBe(404);
    // 6. Version skew: new browser `/?fromPage=...` against an older server answering 404 degrades safely to home.
    await page.evaluate(() => localStorage.removeItem('pi-dish-session'));
    const skewTab = await page.context().newPage();
    skewTab.on('pageerror', error => errors.push(error.message));
    try {
        await skewTab.setViewportSize({ width: 390, height: 844 });
        await skewTab.route('**/api/pages/*/return', route => route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'Not found' }) }));
        await skewTab.goto(`${self.base}/?fromPage=${coldComp.token}`);
        await (0, fixtures_js_1.expect)(skewTab).toHaveURL(`${self.base}/`);
        await (0, fixtures_js_1.expect)(skewTab.locator('#emptyState')).toBeVisible();
    }
    finally {
        await skewTab.close();
    }
    (0, fixtures_js_1.expect)(errors).toEqual([]);
});
