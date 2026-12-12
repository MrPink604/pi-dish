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
const STANDALONE_AND_SHADOW_INIT = () => {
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
};
/** Opens a fresh browsing context with history.length === 1 (matching a PWA launch / deep link). */
async function openStandaloneWindow(opener, url) {
    const context = opener.context();
    const opened = context.waitForEvent('page');
    await opener.evaluate(target => { window.open(target, '_blank', 'noopener'); }, url);
    const tab = await opened;
    await tab.setViewportSize({ width: 390, height: 844 });
    await tab.waitForLoadState('load');
    return tab;
}
(0, fixtures_js_1.test)('mobile PWA review exit: lightbox history & rapid-reopen race, companion/form Back never pushes, pagehide flushes drafts, and desktop hides Back', async ({ page, fleet }) => {
    const { self } = fleet;
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const { workDir, shotsDir } = seedSession(self);
    const compDir = path.join(workDir, 'companion');
    fs.mkdirSync(compDir, { recursive: true });
    fs.writeFileSync(path.join(compDir, 'index.html'), `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body{font-family:sans-serif;background:#002b36;color:#93a1a1;padding:16px}a{color:#268bd2}</style></head>
    <body><h1>Companion Review Sheet</h1><p><a id="jumpSection" href="#section-2">Jump to section 2</a></p>
    <div style="height:600px"></div><h2 id="section-2">Section 2</h2><p>Details for review.</p>
    <script type="application/pi-dish-form">${JSON.stringify({
        title: 'Companion sign-off',
        fields: [{ id: 'ok', type: 'choice', label: 'Ship?', default: 'yes', options: ['yes', 'no'] }],
    })}</script></body></html>`);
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
                questions: [
                    {
                        id: 'pick',
                        type: 'choice',
                        prompt: 'Pick one',
                        default: 'a',
                        options: [{ value: 'a', label: 'Option A' }, { value: 'b', label: 'Option B' }],
                    },
                    {
                        id: 'note_q',
                        type: 'text',
                        prompt: 'Quick note',
                    },
                ],
            }],
    });
    // Launch a true standalone PWA context (viewport 390x844, history.length === 1).
    const pwaContext = await page.context().browser().newContext({ viewport: { width: 390, height: 844 } });
    await pwaContext.addInitScript(STANDALONE_AND_SHADOW_INIT);
    const launcher = await pwaContext.newPage();
    const shotDir = process.env.REVIEW_EXIT_SCREENSHOT_DIR;
    try {
        await launcher.goto(self.base);
        const tab = await openStandaloneWindow(launcher, self.base);
        tab.on('pageerror', error => errors.push(error.message));
        (0, fixtures_js_1.expect)(await tab.evaluate(() => history.length)).toBe(1);
        await tab.getByRole('button', { name: 'Open session list' }).click();
        await tab.locator(`.session-item[data-id="${fixtures_js_1.ROOT}"][data-host="${self.hostId}"]`).click();
        const deckEl = tab.locator(`.review-deck[data-review-id="${deck.id}"]`);
        await (0, fixtures_js_1.expect)(deckEl).toBeVisible();
        await (0, fixtures_js_1.expect)(deckEl).toHaveClass(/\bis-open\b/);
        // Edit review choice & note.
        await deckEl.locator('.review-option[data-question-id="pick"][data-value="b"]').click();
        await deckEl.locator('textarea[data-question-id="note_q"]').fill('keep my review draft');
        // 1. Lightbox: >=44x44 close button, history back closes without leaving `/`, and rapid close+reopen race stays open.
        await deckEl.locator('.review-shot-btn[data-card-index="0"][data-shot-index="0"]').click();
        const lightbox = tab.locator('.lightbox-overlay.review-lightbox');
        await (0, fixtures_js_1.expect)(lightbox).toBeVisible();
        const lbClose = lightbox.getByRole('button', { name: 'Close image' });
        const lbBox = await lbClose.boundingBox();
        (0, fixtures_js_1.expect)(lbBox && lbBox.width >= 44 && lbBox.height >= 44, 'lightbox close >= 44x44').toBe(true);
        (0, fixtures_js_1.expect)(lbBox && lbBox.y + lbBox.height <= 844 && lbBox.x + lbBox.width <= 390, 'lightbox close in viewport').toBe(true);
        if (shotDir) {
            fs.mkdirSync(shotDir, { recursive: true });
            await tab.screenshot({ path: path.join(shotDir, 'fixed-lightbox-390x844.png') });
        }
        await lbClose.click();
        await (0, fixtures_js_1.expect)(lightbox).toHaveCount(0);
        await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}/`);
        // Lightbox history back closes overlay and stays on `/`.
        await deckEl.locator('.review-shot-btn[data-card-index="0"][data-shot-index="0"]').click();
        await (0, fixtures_js_1.expect)(lightbox).toBeVisible();
        await tab.goBack();
        await (0, fixtures_js_1.expect)(lightbox).toHaveCount(0);
        await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}/`);
        await (0, fixtures_js_1.expect)(deckEl).toHaveClass(/\bis-open\b/);
        // Lightbox rapid close+reopen race: clicking ✕ and reopening another shot in the SAME tick
        // (before async history.back() popstate arrives) must NOT immediately close the reopened lightbox.
        await deckEl.locator('.review-shot-btn[data-card-index="0"][data-shot-index="0"]').click();
        await (0, fixtures_js_1.expect)(lightbox).toBeVisible();
        await tab.evaluate(() => {
            const close = document.querySelector('.review-lightbox-close');
            const shot2 = document.querySelector('.review-shot-btn[data-card-index="0"][data-shot-index="1"]');
            if (!close || !shot2)
                throw new Error('Missing lightbox close or shot 2 button');
            close.click();
            shot2.click();
        });
        // Wait for the deferred pushState to settle after the stale popstate.
        await fixtures_js_1.expect.poll(() => tab.evaluate(() => {
            const s = history.state;
            return typeof s?.piDishReviewLightbox === 'number';
        })).toBe(true);
        await (0, fixtures_js_1.expect)(lightbox).toBeVisible();
        await (0, fixtures_js_1.expect)(lightbox.locator('.review-lightbox-counter')).toHaveText('2 / 2');
        await tab.goBack();
        await (0, fixtures_js_1.expect)(lightbox).toHaveCount(0);
        await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}/`);
        // 2. Composer draft typed immediately (< 300ms debounce) before tapping `Full ↗` is flushed and survives return.
        await tab.locator('#promptInput').fill('unsaved composer text right before tap');
        let popupOpened = false;
        const onPopup = () => { popupOpened = true; };
        pwaContext.on('page', onPopup);
        await deckEl.locator('.review-page-link').click();
        await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}${companion.path}/`);
        pwaContext.off('page', onPopup);
        (0, fixtures_js_1.expect)(popupOpened, 'mobile PWA opens non-private companion page in-window').toBe(false);
        const historyAfterOpen = await tab.evaluate(() => history.length);
        (0, fixtures_js_1.expect)(historyAfterOpen).toBe(2);
        const backBtn = tab.locator('#pi-dish-comment-layer #back');
        await (0, fixtures_js_1.expect)(backBtn).toBeVisible();
        const backBox = await backBtn.boundingBox();
        (0, fixtures_js_1.expect)(backBox && backBox.height >= 44 && backBox.width >= 44, 'companion back button >= 44px').toBe(true);
        if (shotDir) {
            await tab.screenshot({ path: path.join(shotDir, 'fixed-companion-page-390x844.png') });
        }
        // Tap `← Back`: calls history.back() (never pushes), restores chat with both composer & review drafts intact.
        await backBtn.click();
        await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}/`);
        await (0, fixtures_js_1.expect)(deckEl).toBeVisible();
        await (0, fixtures_js_1.expect)(deckEl).toHaveClass(/\bis-open\b/);
        await (0, fixtures_js_1.expect)(deckEl.locator('.review-option[data-question-id="pick"][data-value="b"]')).toHaveAttribute('aria-pressed', 'true');
        await (0, fixtures_js_1.expect)(deckEl.locator('textarea[data-question-id="note_q"]')).toHaveValue('keep my review draft');
        await (0, fixtures_js_1.expect)(tab.locator('#promptInput')).toHaveValue('unsaved composer text right before tap');
        // Second round trip: history.length must NOT grow, and a following goBack() must NOT return to /page.
        await deckEl.locator('.review-page-link').click();
        await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}${companion.path}/`);
        (0, fixtures_js_1.expect)(await tab.evaluate(() => history.length)).toBe(historyAfterOpen);
        await backBtn.click();
        await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}/`);
        (0, fixtures_js_1.expect)(await tab.evaluate(() => history.length)).toBe(historyAfterOpen);
        const backAfterReturn = await tab.goBack();
        (0, fixtures_js_1.expect)(backAfterReturn).toBeNull();
        (0, fixtures_js_1.expect)(tab.url()).toBe(`${self.base}/`);
        // 3. Companion page -> #hash -> Back -> Back returns to `/`, history does not grow, following goBack() stays off /page.
        await deckEl.locator('.review-page-link').click();
        await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}${companion.path}/`);
        await tab.locator('#jumpSection').click();
        await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}${companion.path}/#section-2`);
        await backBtn.click();
        await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}${companion.path}/`);
        await backBtn.click();
        await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}/`);
        (0, fixtures_js_1.expect)(await tab.goBack()).toBeNull();
        (0, fixtures_js_1.expect)(tab.url()).toBe(`${self.base}/`);
        // 4. Companion page -> "Answer in pi-dish" (/forms) -> Back -> /page -> Back -> `/`, following goBack() never returns to /forms or /page.
        await deckEl.locator('.review-page-link').click();
        await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}${companion.path}/`);
        await tab.locator('a[data-pi-dish-answer]').click();
        await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}/forms/${companion.token}`);
        const formBack = tab.locator('.pdf-app-nav .pdf-back');
        await (0, fixtures_js_1.expect)(formBack).toBeVisible();
        const formBackBox = await formBack.boundingBox();
        (0, fixtures_js_1.expect)(formBackBox && formBackBox.height >= 44, 'forms back button >= 44px').toBe(true);
        if (shotDir) {
            await tab.screenshot({ path: path.join(shotDir, 'fixed-forms-390x844.png') });
        }
        await formBack.click();
        await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}${companion.path}/`);
        await backBtn.click();
        await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}/`);
        (0, fixtures_js_1.expect)(await tab.goBack()).toBeNull();
        (0, fixtures_js_1.expect)(tab.url()).toBe(`${self.base}/`);
        // 5. Android Back (`goBack()`) directly from companion page returns to `/` with review still open.
        await deckEl.locator('.review-page-link').click();
        await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}${companion.path}/`);
        await tab.goBack();
        await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}/`);
        await (0, fixtures_js_1.expect)(deckEl).toBeVisible();
        await (0, fixtures_js_1.expect)(deckEl).toHaveClass(/\bis-open\b/);
        await tab.close();
    }
    finally {
        await pwaContext.close();
    }
    // 6. Desktop parity: `Full ↗` opens a new tab, `#back` and `.pdf-back` are HIDDEN on desktop, and Escape closes lightbox cleanly.
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.addInitScript(() => {
        const origShadow = Element.prototype.attachShadow;
        Element.prototype.attachShadow = function (init) {
            return origShadow.call(this, { ...init, mode: 'open' });
        };
    });
    await fleet.row(self, fixtures_js_1.ROOT).click();
    const desktopDeck = page.locator(`.review-deck[data-review-id="${deck.id}"]`);
    await (0, fixtures_js_1.expect)(desktopDeck).toBeVisible();
    const [desktopPopup] = await Promise.all([
        page.context().waitForEvent('page'),
        desktopDeck.locator('.review-page-link').click(),
    ]);
    await desktopPopup.waitForLoadState('load');
    await (0, fixtures_js_1.expect)(desktopPopup).toHaveURL(`${self.base}${companion.path}/`);
    await (0, fixtures_js_1.expect)(desktopPopup.locator('#pi-dish-comment-layer #back')).toBeHidden();
    await desktopPopup.locator('a[data-pi-dish-answer]').click();
    await (0, fixtures_js_1.expect)(desktopPopup).toHaveURL(`${self.base}/forms/${companion.token}`);
    await (0, fixtures_js_1.expect)(desktopPopup.locator('.pdf-app-nav .pdf-back')).toBeHidden();
    await desktopPopup.close();
    // Reloading while the lightbox is open strips stale piDishReviewLightbox state so
    // reopening after reload (lightboxHistorySeq === 1) + Back does not collide on token 1.
    await desktopDeck.locator('.review-shot-btn[data-card-index="0"][data-shot-index="0"]').click();
    await (0, fixtures_js_1.expect)(page.locator('.lightbox-overlay.review-lightbox')).toBeVisible();
    (0, fixtures_js_1.expect)(await page.evaluate(() => history.state?.piDishReviewLightbox)).toBe(1);
    await page.reload();
    await (0, fixtures_js_1.expect)(desktopDeck).toBeVisible();
    await (0, fixtures_js_1.expect)(page.locator('.lightbox-overlay.review-lightbox')).toHaveCount(0);
    (0, fixtures_js_1.expect)(await page.evaluate(() => {
        const s = history.state;
        return s && 'piDishReviewLightbox' in s;
    })).toBeFalsy();
    await desktopDeck.locator('.review-shot-btn[data-card-index="0"][data-shot-index="0"]').click();
    await (0, fixtures_js_1.expect)(page.locator('.lightbox-overlay.review-lightbox')).toBeVisible();
    await page.goBack();
    await (0, fixtures_js_1.expect)(page.locator('.lightbox-overlay.review-lightbox')).toHaveCount(0);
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
(0, fixtures_js_1.test)('cold deep links replace to `/` without pushing, peer /hosts/<name> companion back works, and private sessions keep target=_blank', async ({ page, fleet }) => {
    const { self, peer } = fleet;
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    fs.writeFileSync(path.join(self.home, '.pi/dish/settings.json'), JSON.stringify({
        remotes: [{ name: 'remote', url: peer.base, token: peer.token }],
    }));
    const { workDir } = seedSession(self);
    const { workDir: peerWork } = seedSession(peer);
    const compDir = path.join(workDir, 'cold-companion');
    fs.mkdirSync(compDir, { recursive: true });
    fs.writeFileSync(path.join(compDir, 'index.html'), `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>
    <h1>Cold companion</h1><script type="application/pi-dish-form">${JSON.stringify({
        title: 'Cold form',
        fields: [{ id: 'ok', type: 'choice', label: 'Ok?', default: 'yes', options: ['yes', 'no'] }],
    })}</script></body></html>`);
    const coldComp = await publishPage(self.base, { path: compDir, sessionId: fixtures_js_1.ROOT, title: 'Cold companion' });
    const selfDeck = await createReview(self.base, fixtures_js_1.ROOT, {
        title: 'Local pending deck',
        companionPage: coldComp.path,
        cards: [{
                id: 'c1',
                title: 'Step 1',
                context: 'Pending review.',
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
    // Use a clean standalone context (no direct-peer localStorage entry, so peer goes through `/hosts/remote`).
    const pwaContext = await page.context().browser().newContext({ viewport: { width: 390, height: 844 } });
    await pwaContext.addInitScript(STANDALONE_AND_SHADOW_INIT);
    const launcher = await pwaContext.newPage();
    try {
        await launcher.goto(self.base);
        // 1. Cold deep link straight to `/page/<token>/` (history.length === 1, empty localStorage) -> `← Back` replaces with `/` (home).
        const coldPageTab = await openStandaloneWindow(launcher, `${self.base}${coldComp.path}/`);
        coldPageTab.on('pageerror', error => errors.push(error.message));
        (0, fixtures_js_1.expect)(await coldPageTab.evaluate(() => history.length)).toBe(1);
        const coldBack = coldPageTab.locator('#pi-dish-comment-layer #back');
        await (0, fixtures_js_1.expect)(coldBack).toBeVisible();
        await coldBack.click();
        await (0, fixtures_js_1.expect)(coldPageTab).toHaveURL(`${self.base}/`);
        await (0, fixtures_js_1.expect)(coldPageTab.locator('#emptyState')).toBeVisible();
        (0, fixtures_js_1.expect)(await coldPageTab.evaluate(() => history.length)).toBe(1);
        (0, fixtures_js_1.expect)(await coldPageTab.goBack()).toBeNull();
        await coldPageTab.close();
        // 2. Cold deep link to `/forms/<token>` (history.length === 1) with saved session in localStorage -> `← Back` replaces with `/` and restores chat.
        await launcher.evaluate(({ hostId, id }) => localStorage.setItem('pi-dish-session', `${hostId} ${id}`), { hostId: self.hostId, id: fixtures_js_1.ROOT });
        const coldFormTab = await openStandaloneWindow(launcher, `${self.base}/forms/${coldComp.token}`);
        coldFormTab.on('pageerror', error => errors.push(error.message));
        (0, fixtures_js_1.expect)(await coldFormTab.evaluate(() => history.length)).toBe(1);
        await (0, fixtures_js_1.expect)(coldFormTab.locator('.pdf-app-nav .pdf-back')).toBeVisible();
        await coldFormTab.locator('.pdf-app-nav .pdf-back').click();
        await (0, fixtures_js_1.expect)(coldFormTab).toHaveURL(`${self.base}/`);
        await (0, fixtures_js_1.expect)(coldFormTab.locator(`.review-deck[data-review-id="${selfDeck.id}"]`)).toBeVisible();
        (0, fixtures_js_1.expect)(await coldFormTab.evaluate(() => history.length)).toBe(1);
        (0, fixtures_js_1.expect)(await coldFormTab.goBack()).toBeNull();
        // Error state on `/forms/<missing>` still offers `← Back`.
        const errFormTab = await openStandaloneWindow(launcher, `${self.base}/forms/missing-token-12345`);
        await (0, fixtures_js_1.expect)(errFormTab.locator('.pdf-error')).toBeVisible();
        await (0, fixtures_js_1.expect)(errFormTab.locator('.pdf-error')).toContainText('Form unavailable.');
        await (0, fixtures_js_1.expect)(errFormTab.locator('.pdf-app-nav .pdf-back')).toBeVisible();
        await errFormTab.close();
        await coldFormTab.close();
        // 3. Peer `/hosts/remote` proxied review companion page: in-window open + Back/goBack returns to hub chat with review open.
        await launcher.evaluate(() => localStorage.removeItem('pi-dish-session'));
        const peerTab = await openStandaloneWindow(launcher, self.base);
        peerTab.on('pageerror', error => errors.push(error.message));
        await peerTab.getByRole('button', { name: 'Open session list' }).click();
        await peerTab.locator('#tabAll').click();
        const peerRow = peerTab.locator(`.session-item[data-id="${fixtures_js_1.ROOT}"][data-host="${peer.hostId}"]`);
        await (0, fixtures_js_1.expect)(peerRow).toBeVisible();
        await peerRow.click();
        const peerDeckEl = peerTab.locator(`.review-deck[data-review-id="${peerDeck.id}"]`);
        await (0, fixtures_js_1.expect)(peerDeckEl).toBeVisible();
        await peerDeckEl.locator('.review-page-link').click();
        await (0, fixtures_js_1.expect)(peerTab).toHaveURL(`${self.base}${peerComp.path}/`);
        await peerTab.locator('#pi-dish-comment-layer #back').click();
        await (0, fixtures_js_1.expect)(peerTab).toHaveURL(`${self.base}/`);
        await (0, fixtures_js_1.expect)(peerDeckEl).toBeVisible();
        await (0, fixtures_js_1.expect)(peerDeckEl).toHaveClass(/\bis-open\b/);
        (0, fixtures_js_1.expect)(await peerTab.goBack()).toBeNull();
        await peerTab.close();
        // 4. Private session keeps `target="_blank"` on mobile so in-memory PIN unlock and private review draft are not unloaded.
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
        const privComp = await publishPage(self.base, { path: privCompDir, sessionId: privId, title: 'Private companion' }, { 'x-pi-dish-private-unlock': unlockToken });
        const privDeck = await createReview(self.base, privId, {
            title: 'Private pending deck',
            companionPage: privComp.path,
            cards: [{
                    id: 'c1',
                    title: 'Private step',
                    context: 'Draft stays in memory.',
                    questions: [{ id: 'p', type: 'choice', prompt: 'Pick', default: 'a', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }],
                }],
        }, { 'x-pi-dish-private-unlock': unlockToken });
        await launcher.evaluate(() => localStorage.removeItem('pi-dish-session'));
        const privTab = await openStandaloneWindow(launcher, self.base);
        privTab.on('pageerror', error => errors.push(error.message));
        await privTab.locator('.empty-menu-btn').click();
        await privTab.locator('#btnPrivateSessions').click();
        await privTab.locator('#privateUnlockPin').fill('4321');
        await privTab.locator('#privateUnlockForm button[type="submit"]').click();
        await privTab.locator('#tabAll').click();
        await privTab.locator(`.session-item[data-id="${privId}"]`).click();
        const privDeckEl = privTab.locator(`.review-deck[data-review-id="${privDeck.id}"]`);
        await (0, fixtures_js_1.expect)(privDeckEl).toBeVisible();
        await privDeckEl.locator('.review-option[data-question-id="p"][data-value="b"]').click();
        const [privPopup] = await Promise.all([
            pwaContext.waitForEvent('page'),
            privDeckEl.locator('.review-page-link').click(),
        ]);
        await (0, fixtures_js_1.expect)(privPopup).toHaveURL(`${self.base}${privComp.path}/`);
        await privPopup.close();
        // Parent tab stayed alive on `/` with private session unlocked and in-memory draft intact.
        await (0, fixtures_js_1.expect)(privTab).toHaveURL(`${self.base}/`);
        await (0, fixtures_js_1.expect)(privDeckEl.locator('.review-option[data-question-id="p"][data-value="b"]')).toHaveAttribute('aria-pressed', 'true');
        await privTab.close();
    }
    finally {
        await pwaContext.close();
    }
    (0, fixtures_js_1.expect)(errors).toEqual([]);
});
