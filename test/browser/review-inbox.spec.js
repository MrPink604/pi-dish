// Generated test/tool from test/browser/review-inbox.spec.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const helper_values_js_1 = require("../../lib/helper-values.js");
const fixtures_js_1 = require("./fixtures.js");
fixtures_js_1.test.use({ instrumentApp: false, liveSessions: true });
const EXTRA = '2026-09-09T00-07-00-idle-extra';
function makePng() {
    const width = 120, height = 80, stride = 1 + width * 3;
    const raw = Buffer.alloc(stride * height, 0x60);
    for (let y = 0; y < height; y++)
        raw[y * stride] = 0;
    const chunk = (type, data) => {
        const len = Buffer.alloc(4);
        len.writeUInt32BE(data.length, 0);
        const crc = Buffer.alloc(4);
        crc.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type, 'ascii'), data])), 0);
        return Buffer.concat([len, Buffer.from(type, 'ascii'), data, crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function writeSession(host, id, cwd) {
    fs.writeFileSync(path.join(host.home, '.pi/agent/sessions/project', `${id}.jsonl`), [
        { type: 'session', cwd, timestamp: '2026-09-09T00:00:00.000Z' },
        { type: 'message', message: { role: 'user', content: `${id} prompt` } },
        { type: 'message', message: { role: 'assistant', content: `${id} reply` } },
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
}
async function createReview(host, sessionId, spec, headers = {}) {
    const res = await fetch(`${host.base}/api/sessions/${encodeURIComponent(sessionId)}/reviews`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Pi-Dish-Client': '1', Authorization: `Bearer ${host.token}`, ...headers },
        body: JSON.stringify(spec),
    });
    const body = await res.json();
    if (!res.ok || !(0, helper_values_js_1.record)(body) || !(0, helper_values_js_1.record)(body.review) || typeof body.review.id !== 'string') {
        throw new Error(`Review creation failed (${res.status}): ${JSON.stringify(body)}`);
    }
    return body.review.id;
}
/** Screenshots in the session's uploads directory, where a deck may cite them. */
function seedShots(host, count) {
    const dir = path.join(host.home, '.pi/dish/uploads', `pi-${fixtures_js_1.ROOT}`);
    fs.mkdirSync(dir, { recursive: true });
    return Array.from({ length: count }, (_, index) => {
        const src = path.join(dir, `shot-${index}.png`);
        fs.writeFileSync(src, makePng());
        return { src, label: `Shot ${index}` };
    });
}
const card = (context, questions = 1, media = [], prompt = 'Pick') => ({
    id: 'c1', title: 'Pick', context, media,
    questions: Array.from({ length: questions }, (_, index) => ({
        id: `q${index}`, type: 'choice', prompt: `${prompt} ${index}`, default: 'a',
        options: ['a', 'b', 'c', 'd', 'e', 'f'].slice(0, questions > 1 ? 6 : 2).map(value => ({ value, label: `Option ${value.toUpperCase()}` })),
    })),
});
/** The deck's top relative to the transcript viewport's top. */
function deckOffset(page, reviewId) {
    return page.evaluate(id => {
        const deck = document.querySelector(`.review-deck[data-review-id="${id}"]`);
        const messages = document.getElementById('messages');
        return deck && messages ? Math.round(deck.getBoundingClientRect().top - messages.getBoundingClientRect().top) : null;
    }, reviewId);
}
(0, fixtures_js_1.test)('phone inbox: Back from a tapped deck returns to the list, a lightbox close cannot pop it, and the header badge survives inactive sessions', async ({ page, fleet }) => {
    const { self, peer } = fleet;
    writeSession(self, EXTRA, self.home);
    const local = await createReview(self, fixtures_js_1.ROOT, { title: 'Local: pick a shot', cards: [card('Look at the shot.', 1, seedShots(self, 1))] });
    await createReview(peer, fixtures_js_1.ROOT, { title: 'Peer: confirm deploy', cards: [card('Deploy?')] });
    // A sentinel entry before the app: a Back too many lands on it, not on a closed window.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${self.base}/manifest.webmanifest`);
    await page.goto(self.base);
    const inbox = page.locator('#reviewInboxView');
    const rows = inbox.locator('.review-inbox-row');
    const emptyBadge = page.locator('#emptyState .review-inbox-btn .review-inbox-badge');
    await (0, fixtures_js_1.expect)(emptyBadge).toHaveText('2');
    await page.locator('#emptyState .review-inbox-btn').click();
    await (0, fixtures_js_1.expect)(inbox).toBeVisible();
    await (0, fixtures_js_1.expect)(rows.locator('.review-inbox-row-title')).toHaveText(['Local: pick a shot', 'Peer: confirm deploy']);
    await (0, fixtures_js_1.expect)(page.locator(`[data-review-inbox-key^="${peer.hostId}:"]`)).toBeVisible();
    // Row → deck → Back → the list again → Back → the app, never the sentinel.
    await rows.filter({ hasText: 'Local: pick a shot' }).click();
    const deck = page.locator(`.review-deck[data-review-id="${local}"]`);
    await (0, fixtures_js_1.expect)(inbox).toBeHidden();
    await (0, fixtures_js_1.expect)(deck).toBeInViewport();
    await page.goBack();
    await (0, fixtures_js_1.expect)(inbox).toBeVisible();
    await (0, fixtures_js_1.expect)(page).toHaveURL(`${self.base}/`);
    await page.goBack();
    await (0, fixtures_js_1.expect)(inbox).toBeHidden();
    await (0, fixtures_js_1.expect)(page).toHaveURL(`${self.base}/`);
    await (0, fixtures_js_1.expect)(deck).toBeVisible();
    // Closing the lightbox and opening the inbox in one tick: the lightbox's Back lands first and leaves the inbox open.
    await deck.locator('.review-shot-btn[data-card-index="0"][data-shot-index="0"]').click();
    const lightbox = page.locator('.lightbox-overlay.review-lightbox');
    await (0, fixtures_js_1.expect)(lightbox).toBeVisible();
    await fixtures_js_1.expect.poll(() => page.evaluate(() => typeof history.state?.piDishReviewLightbox)).toBe('number');
    await page.evaluate(() => {
        const close = document.querySelector('.review-lightbox-close');
        const open = document.querySelector('.session-header > .review-inbox-phone');
        if (!close || !open)
            throw new Error('Missing lightbox close or header inbox button');
        close.click();
        open.click();
    });
    await fixtures_js_1.expect.poll(() => page.evaluate(() => typeof history.state?.piDishReviewInbox)).toBe('string');
    await (0, fixtures_js_1.expect)(lightbox).toHaveCount(0);
    await (0, fixtures_js_1.expect)(inbox).toBeVisible();
    await page.goBack();
    await (0, fixtures_js_1.expect)(inbox).toBeHidden();
    await (0, fixtures_js_1.expect)(page).toHaveURL(`${self.base}/`);
    // A warm row tap whose host lookup is still out when the user goes Back: the restored inbox stays,
    // the late lookup selects nothing, and the next Back closes the inbox inside the app.
    let lookup = null;
    const lookupHeld = new Promise(resolve => { lookup = resolve; });
    const listUrl = (url) => url.href.startsWith(self.base) && url.pathname === '/api/sessions';
    const holdList = (route) => {
        const hold = lookup;
        lookup = null;
        if (hold)
            hold(route);
        else
            void route.continue();
    };
    await page.locator('.session-header > .review-inbox-phone').click();
    await (0, fixtures_js_1.expect)(inbox).toBeVisible();
    await page.route(listUrl, holdList);
    await rows.filter({ hasText: 'Local: pick a shot' }).click();
    await (0, fixtures_js_1.expect)(inbox).toBeHidden();
    const held = await lookupHeld;
    await page.goBack();
    await (0, fixtures_js_1.expect)(inbox).toBeVisible();
    const answered = page.waitForResponse(response => response.request() === held.request());
    await held.continue();
    await answered;
    await page.unroute(listUrl, holdList);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 100))));
    await (0, fixtures_js_1.expect)(inbox).toBeVisible();
    await page.goBack();
    await (0, fixtures_js_1.expect)(inbox).toBeHidden();
    await (0, fixtures_js_1.expect)(page).toHaveURL(`${self.base}/`);
    // Answering removes the row and lowers the count.
    const headerBadge = page.locator('.session-header > .review-inbox-phone .review-inbox-badge');
    await (0, fixtures_js_1.expect)(headerBadge).toHaveText('2');
    await deck.locator('[data-review-action="submit"]').first().click();
    await (0, fixtures_js_1.expect)(headerBadge).toHaveText('1');
    await page.locator('.session-header > .review-inbox-phone').click();
    await (0, fixtures_js_1.expect)(rows.locator('.review-inbox-row-title')).toHaveText(['Peer: confirm deploy']);
    await page.goBack();
    await (0, fixtures_js_1.expect)(inbox).toBeHidden();
    // An inactive session hides its actions; the fleet-wide badge stays.
    await page.getByRole('button', { name: 'Open session list' }).first().click();
    await page.locator('#tabAll').click();
    await page.locator(`.session-item[data-id="${EXTRA}"][data-host="${self.hostId}"]`).click();
    await (0, fixtures_js_1.expect)(page.locator('#sessionName')).toContainText('idle-extra');
    await (0, fixtures_js_1.expect)(page.locator('.session-actions')).toBeHidden();
    await (0, fixtures_js_1.expect)(headerBadge).toBeVisible();
    await (0, fixtures_js_1.expect)(headerBadge).toHaveText('1');
});
(0, fixtures_js_1.test)('inbox taps reveal the tapped deck (cold, warm, pinned tail), and polls keep row focus', async ({ page, fleet }) => {
    const { self, peer } = fleet;
    await page.setViewportSize({ width: 1100, height: 600 });
    const context = 'Enough context to make this deck taller than half of the transcript viewport. '.repeat(6).trim();
    const prompt = 'A long prompt that wraps across several lines so each question takes real height in the card. '.repeat(3).trim();
    const shots = seedShots(self, 4);
    const one = await createReview(self, fixtures_js_1.ROOT, { title: 'Deck one', cards: [card(context, 3, shots, prompt)] });
    const two = await createReview(self, fixtures_js_1.ROOT, { title: 'Deck two', cards: [card(context, 3, shots, prompt)] });
    const inbox = page.locator('#reviewInboxView');
    const rowFor = (title) => inbox.locator('.review-inbox-row').filter({ hasText: title });
    const tap = async (title) => {
        await page.locator('#btnReviewInbox').click();
        await (0, fixtures_js_1.expect)(inbox).toBeVisible();
        await rowFor(title).click();
        await (0, fixtures_js_1.expect)(inbox).toBeHidden();
    };
    const atTop = async (id) => {
        const offset = await deckOffset(page, id);
        return offset !== null && offset >= -8 && offset <= 120;
    };
    // Lands there and stays: later renders (transcript catch-up, tail following) must not move it off.
    const revealed = async (id) => {
        await fixtures_js_1.expect.poll(() => atTop(id), { timeout: 8000 }).toBe(true);
        await page.waitForTimeout(400);
        (0, fixtures_js_1.expect)(await atTop(id)).toBe(true);
    };
    const followTail = () => page.evaluate(() => {
        const messages = document.getElementById('messages');
        if (!messages)
            throw new Error('No transcript');
        messages.scrollTop = messages.scrollHeight;
        messages.dispatchEvent(new Event('scroll'));
    });
    // Cold: the transcript loads following its tail, which would otherwise pull the view to the first open deck.
    await tap('Deck two');
    await revealed(two);
    const fits = await page.evaluate(ids => {
        const messages = document.getElementById('messages');
        const heights = ids.map(id => document.querySelector(`.review-deck[data-review-id="${id}"]`)?.getBoundingClientRect().height ?? 0);
        return messages ? heights.every(height => height > messages.clientHeight / 2) : true;
    }, [one, two]);
    (0, fixtures_js_1.expect)(fits, 'both decks cannot share one viewport').toBe(true);
    // Warm, with the transcript following its tail: each tap binds to the selection it starts.
    await followTail();
    await tap('Deck one');
    await revealed(one);
    await followTail();
    await tap('Deck two');
    await revealed(two);
    // A poll that adds a row leaves the focused, unchanged row's node (and focus) in place.
    await page.locator('#btnReviewInbox').click();
    await rowFor('Deck one').focus();
    await page.evaluate(() => document.activeElement?.setAttribute('data-focus-probe', '1'));
    await createReview(peer, fixtures_js_1.ROOT, { title: 'Peer arrives', cards: [card('New.')] });
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await (0, fixtures_js_1.expect)(rowFor('Peer arrives')).toBeVisible();
    (0, fixtures_js_1.expect)(await page.evaluate(() => document.activeElement?.getAttribute('data-focus-probe'))).toBe('1');
});
/** PIN 4321 on self, one private review and one public review. */
async function seedPrivateReview(self) {
    const pin = await fetch(`${self.base}/api/private-sessions/pin`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: '4321' }) });
    (0, fixtures_js_1.expect)(pin.status).toBe(200);
    const unlocked = await (await fetch(`${self.base}/api/private-sessions/unlock`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: '4321' }),
    })).json();
    const unlockToken = (0, helper_values_js_1.record)(unlocked) && typeof unlocked.token === 'string' ? unlocked.token : '';
    (0, fixtures_js_1.expect)(unlockToken).not.toBe('');
    const privateId = '2026-09-09T00-05-00-private01';
    const privateDir = path.join(self.home, '.local', 'state', 'pi-dish', 'private-sessions', 'pi');
    fs.mkdirSync(privateDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(privateDir, `${privateId}.jsonl`), [
        { type: 'session', cwd: self.home, timestamp: '2026-09-09T00:05:00.000Z' },
        { type: 'message', message: { role: 'user', content: 'Private prompt' } },
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
    await createReview(self, privateId, { title: 'Private: salary bands', cards: [card('Secret.')] }, { 'x-pi-dish-private-unlock': unlockToken });
    await createReview(self, fixtures_js_1.ROOT, { title: 'Public: pick a name', cards: [card('Names.')] });
}
async function unlockInUi(page) {
    await page.locator('#btnPrivateSessions').click();
    await page.locator('#privateUnlockPin').fill('4321');
    await page.locator('#privateUnlockForm button[type="submit"]').click();
}
(0, fixtures_js_1.test)('a PIN change the host accepted revokes this tab\u2019s unlock even when Settings closed before the answer', async ({ page, fleet }) => {
    const { self } = fleet;
    await seedPrivateReview(self);
    await page.reload();
    const badge = page.locator('#btnReviewInbox .review-inbox-badge');
    const privateTitle = page.getByText('Private: salary bands');
    await unlockInUi(page);
    await (0, fixtures_js_1.expect)(badge).toHaveText('2');
    // The host applies the change; its answer reaches the page only after Settings is closed.
    let applied;
    const held = new Promise(resolve => { applied = resolve; });
    await page.route(url => url.href.startsWith(self.base) && url.pathname === '/api/private-sessions/pin', async (route) => {
        if (route.request().method() === 'PUT')
            applied(route);
        else
            await route.continue();
    });
    await page.locator('.global-settings-btn').click();
    await page.locator('#privatePinCurrent').fill('4321');
    await page.locator('#privatePinNew').fill('987654');
    await page.locator('#privatePinSave').click();
    const route = await held;
    const accepted = await route.fetch();
    (0, fixtures_js_1.expect)(accepted.status()).toBe(200);
    await page.locator('#settingsModal [data-app-click="closeSettingsModal"]').click();
    await (0, fixtures_js_1.expect)(page.locator('#settingsModal')).toBeHidden();
    const unlockedPolls = [];
    page.on('request', request => {
        if (new URL(request.url()).pathname === '/api/reviews' && request.headers()['x-pi-dish-private-unlock'])
            unlockedPolls.push(request.url());
    });
    await route.fulfill({ response: accepted });
    await (0, fixtures_js_1.expect)(privateTitle).toHaveCount(0);
    await (0, fixtures_js_1.expect)(badge).toHaveText('1');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForResponse(response => new URL(response.url()).pathname === '/api/reviews');
    (0, fixtures_js_1.expect)(unlockedPolls, 'no poll after the change carries the revoked token').toEqual([]);
    await (0, fixtures_js_1.expect)(privateTitle).toHaveCount(0);
});
(0, fixtures_js_1.test)('private reviews: the launcher badge counts public ones only, and a PIN change drops private titles at once, even from a late answer', async ({ page, fleet }) => {
    const { self } = fleet;
    await seedPrivateReview(self);
    await page.addInitScript(() => {
        const badges = [];
        Reflect.set(window, '__launcherBadges', badges);
        Object.defineProperty(Navigator.prototype, 'setAppBadge', { configurable: true, value: (count) => { badges.push(count ?? -1); return Promise.resolve(); } });
        Object.defineProperty(Navigator.prototype, 'clearAppBadge', { configurable: true, value: () => { badges.push(0); return Promise.resolve(); } });
    });
    await page.reload();
    const badge = page.locator('#btnReviewInbox .review-inbox-badge');
    const privateTitle = page.getByText('Private: salary bands');
    await (0, fixtures_js_1.expect)(badge).toHaveText('1');
    await unlockInUi(page);
    await (0, fixtures_js_1.expect)(badge).toHaveText('2');
    await page.locator('#btnReviewInbox').click();
    await (0, fixtures_js_1.expect)(privateTitle).toBeVisible();
    const launcher = () => page.evaluate(() => Reflect.get(window, '__launcherBadges'));
    // Set once from the first answer; unlocking adds a private review and neither clears nor raises it.
    (0, fixtures_js_1.expect)(await launcher()).toEqual([1]);
    // Hold the next unlocked poll; fetch its (private) answer for a late delivery.
    let hold = null;
    const held = new Promise(resolve => { hold = resolve; });
    await page.route(url => url.pathname === '/api/reviews', route => {
        const unlockedPoll = !!route.request().headers()['x-pi-dish-private-unlock'];
        if (hold && unlockedPoll) {
            const settle = hold;
            hold = null;
            settle(route);
            return;
        }
        void route.continue();
    });
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    const route = (0, fixtures_js_1.requiredRoute)(await held);
    const headers = { ...route.request().headers() };
    delete headers['if-none-match'];
    const stale = await route.fetch({ headers });
    (0, fixtures_js_1.expect)(await stale.text()).toContain('Private: salary bands');
    // Changing the PIN revokes this tab's unlock: the private title leaves at once.
    await page.locator('.global-settings-btn').click();
    await page.locator('#privatePinCurrent').fill('4321');
    await page.locator('#privatePinNew').fill('987654');
    await page.locator('#privatePinSave').click();
    await (0, fixtures_js_1.expect)(page.locator('#privatePinStatus')).toContainText('PIN saved');
    await (0, fixtures_js_1.expect)(privateTitle).toHaveCount(0);
    // Nothing is listed until a poll under the new credentials answers (the held one still blocks it).
    await (0, fixtures_js_1.expect)(badge).toBeHidden();
    // The held answer arrives late: discarded, and the next poll settles on public only.
    const repoll = page.waitForResponse(response => new URL(response.url()).pathname === '/api/reviews' && response.request() !== route.request());
    await route.fulfill({ response: stale });
    await repoll;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 50))));
    await (0, fixtures_js_1.expect)(privateTitle).toHaveCount(0);
    await (0, fixtures_js_1.expect)(badge).toHaveText('1');
    (0, fixtures_js_1.expect)(await launcher()).toEqual([1]);
});
