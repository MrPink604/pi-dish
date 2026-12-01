// Generated test/tool from test/browser/review-view.spec.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const fs = require("node:fs");
const path = require("node:path");
const helper_values_js_1 = require("../../lib/helper-values.js");
const fixtures_js_1 = require("./fixtures.js");
fixtures_js_1.test.use({ instrumentApp: false, liveSessions: true });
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
const choiceCard = (id, title) => ({
    id, title, context: `${title} context.`,
    questions: [{ id: `${id}_q`, type: 'choice', prompt: `${title}?`, default: 'a', options: [{ value: 'a', label: 'Option A' }, { value: 'b', label: 'Option B' }] }],
});
const textCard = { id: 'notes', title: 'Notes', context: 'Anything to add.', questions: [{ id: 'notes_q', type: 'text', prompt: 'Your notes' }] };
const EXTRA = '2026-09-09T00-07-00-idle-extra';
/** A session on disk that is not in the Active sidebar. */
function writeSession(host, id) {
    fs.writeFileSync(path.join(host.home, '.pi/agent/sessions/project', `${id}.jsonl`), [
        { type: 'session', cwd: host.home, timestamp: '2026-09-09T00:00:00.000Z' },
        { type: 'message', message: { role: 'user', content: `${id} prompt` } },
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
}
/** A PIN, one private session with a review, created while unlocked. */
async function seedPrivate(self) {
    const pin = await fetch(`${self.base}/api/private-sessions/pin`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: '4321' }) });
    (0, fixtures_js_1.expect)(pin.status).toBe(200);
    const unlocked = await (await fetch(`${self.base}/api/private-sessions/unlock`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: '4321' }),
    })).json();
    const unlockToken = (0, helper_values_js_1.record)(unlocked) && typeof unlocked.token === 'string' ? unlocked.token : '';
    const privateId = '2026-09-09T00-05-00-private01';
    const privateDir = path.join(self.home, '.local', 'state', 'pi-dish', 'private-sessions', 'pi');
    fs.mkdirSync(privateDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(privateDir, `${privateId}.jsonl`), [
        { type: 'session', cwd: self.home, timestamp: '2026-09-09T00:05:00.000Z' },
        { type: 'message', message: { role: 'user', content: 'Private prompt' } },
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
    const secret = await createReview(self, privateId, { title: 'Private: salary bands', cards: [choiceCard('p1', 'Secret card')] }, { 'x-pi-dish-private-unlock': unlockToken });
    return { secret, privateId };
}
async function unlockInUi(page) {
    await page.locator('#privateUnlockPin').fill('4321');
    await page.locator('#privateUnlockForm button[type="submit"]').click();
}
/** `Promise.withResolvers`, which this program's lib (pre-ES2024) does not declare. */
function deferred() {
    let resolve;
    const promise = new Promise(settle => { resolve = settle; });
    return { promise, resolve };
}
/** A PWA launch: `display-mode: standalone`, in a fresh browsing context whose history starts at length 1. */
async function openStandalone(opener, url) {
    await opener.context().addInitScript(() => {
        const original = window.matchMedia.bind(window);
        window.matchMedia = (query) => query === '(display-mode: standalone)'
            ? { matches: true, media: query, onchange: null, addListener() { }, removeListener() { }, addEventListener() { }, removeEventListener() { }, dispatchEvent: () => false }
            : original(query);
    });
    const opened = opener.context().waitForEvent('page');
    await opener.evaluate(target => { window.open(target, '_blank', 'noopener'); }, url);
    const tab = await opened;
    await tab.setViewportSize({ width: 390, height: 844 });
    await tab.waitForLoadState('load');
    return tab;
}
(0, fixtures_js_1.test)('phone PWA: inbox → review → next → Back → Back stays in the app; drafts move between view and inline deck; Open ⤤, submit and auto-advance through a peer deck to "All caught up"', async ({ page, fleet }) => {
    const { self, peer } = fleet;
    const deckA = await createReview(self, fixtures_js_1.ROOT, { title: 'Deck A', cards: [textCard, choiceCard('a2', 'Second card')] });
    const deckB = await createReview(self, fixtures_js_1.ROOT, { title: 'Deck B', cards: [choiceCard('b1', 'Only card')] });
    const deckC = await createReview(peer, fixtures_js_1.ROOT, { title: 'Peer deck C', cards: [choiceCard('c1', 'Peer card')] });
    await page.goto(self.base);
    const tab = await openStandalone(page, self.base);
    (0, fixtures_js_1.expect)(await tab.evaluate(() => history.length)).toBe(1);
    const errors = [];
    tab.on('pageerror', error => errors.push(error.message));
    const inbox = tab.locator('#reviewInboxView');
    const view = tab.locator('.review-view');
    const position = view.locator('.review-view-position');
    const viewDeck = (id) => view.locator(`.review-deck[data-review-id="${id}"]`);
    await tab.locator('#emptyState .review-inbox-btn').click();
    await (0, fixtures_js_1.expect)(inbox.locator('.review-inbox-row')).toHaveCount(3);
    await inbox.locator('.review-inbox-row').filter({ hasText: 'Deck A' }).click();
    await (0, fixtures_js_1.expect)(position).toHaveText('1 of 3');
    // Every card on one page, none stepped away.
    await (0, fixtures_js_1.expect)(viewDeck(deckA).locator('.review-card:visible')).toHaveCount(2);
    await (0, fixtures_js_1.expect)(viewDeck(deckA).locator('.review-card-title')).toHaveText(['Notes', 'Second card']);
    await viewDeck(deckA).locator('textarea[data-question-id="notes_q"]').fill('typed in the view');
    await view.locator('[data-review-view="next"]').click();
    await (0, fixtures_js_1.expect)(position).toHaveText('2 of 3');
    await (0, fixtures_js_1.expect)(viewDeck(deckB)).toBeVisible();
    await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}/?review=${self.hostId}~${deckB}`);
    // Next rewrites the view's entry: the app, the inbox and the view.
    (0, fixtures_js_1.expect)(await tab.evaluate(() => history.length)).toBe(3);
    await tab.goBack();
    await (0, fixtures_js_1.expect)(view).toBeHidden();
    await (0, fixtures_js_1.expect)(inbox).toBeVisible();
    await tab.goBack();
    await (0, fixtures_js_1.expect)(inbox).toBeHidden();
    await (0, fixtures_js_1.expect)(tab.locator('#emptyState')).toBeVisible();
    await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}/`);
    (0, fixtures_js_1.expect)(await tab.goBack()).toBeNull();
    await (0, fixtures_js_1.expect)(tab.locator('#emptyState')).toBeVisible();
    // The draft typed in the view is the inline deck's draft.
    await tab.locator('#emptyState .review-inbox-btn').click();
    await inbox.locator('.review-inbox-row').filter({ hasText: 'Deck A' }).click();
    await (0, fixtures_js_1.expect)(viewDeck(deckA).locator('textarea[data-question-id="notes_q"]')).toHaveValue('typed in the view');
    await view.locator('[data-review-view="requester"]').click();
    const inline = tab.locator(`#messages .review-deck[data-review-id="${deckA}"]`);
    await (0, fixtures_js_1.expect)(inline.locator('textarea[data-question-id="notes_q"]')).toHaveValue('typed in the view');
    // Open ⤤ on the inline deck; an edit there shows in the view, then Submit moves through the queue.
    await inline.locator('textarea[data-question-id="notes_q"]').fill('typed inline');
    await inline.locator('[data-review-action="open-view"]').click();
    await (0, fixtures_js_1.expect)(viewDeck(deckA).locator('textarea[data-question-id="notes_q"]')).toHaveValue('typed inline');
    await viewDeck(deckA).locator('[data-review-action="submit"]').click();
    await (0, fixtures_js_1.expect)(tab.locator('.ext-ui-toast').filter({ hasText: 'Sent to' }).first()).toBeVisible();
    await (0, fixtures_js_1.expect)(viewDeck(deckB)).toBeVisible();
    await (0, fixtures_js_1.expect)(position).toHaveText('1 of 2');
    await viewDeck(deckB).locator('[data-review-action="submit"]').click();
    // The peer's deck answers through its own host, whichever session is selected.
    await (0, fixtures_js_1.expect)(viewDeck(deckC)).toBeVisible();
    await viewDeck(deckC).locator('[data-review-action="submit"]').click();
    await (0, fixtures_js_1.expect)(view.locator('.review-view-note')).toHaveText(/All caught up/);
    await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}/`);
    await tab.goBack();
    await (0, fixtures_js_1.expect)(view).toBeHidden();
    await (0, fixtures_js_1.expect)(inline).toHaveClass(/is-submitted/);
    const answered = await (await fetch(`${peer.base}/api/sessions/${fixtures_js_1.ROOT}/reviews/${deckC}`, { headers: { Authorization: `Bearer ${peer.token}` } })).json();
    (0, fixtures_js_1.expect)((0, helper_values_js_1.record)(answered) && (0, helper_values_js_1.record)(answered.review) ? answered.review.status : null).toBe('submitted');
    (0, fixtures_js_1.expect)(errors).toEqual([]);
});
(0, fixtures_js_1.test)('cold opens: a review URL and a notification tap each open the review above the app, and Back or ✕ stays in it', async ({ page, fleet }) => {
    const { self } = fleet;
    const id = await createReview(self, fixtures_js_1.ROOT, { title: 'Cold deck', cards: [textCard, choiceCard('k1', 'Cold card')] });
    const later = await createReview(self, fixtures_js_1.ROOT, { title: 'Later deck', cards: [choiceCard('l1', 'Later card')] });
    await page.goto(self.base);
    // The short form names the serving host: one identity for the queue, the URL and the draft.
    const short = await openStandalone(page, `${self.base}/?review=${id}`);
    const position = short.locator('.review-view-position');
    const notes = short.locator(`.review-view .review-deck[data-review-id="${id}"] textarea[data-question-id="notes_q"]`);
    await (0, fixtures_js_1.expect)(position).toHaveText('1 of 2');
    await (0, fixtures_js_1.expect)(short).toHaveURL(`${self.base}/?review=${self.hostId}~${id}`);
    await notes.fill('typed on a short URL');
    await short.locator('[data-review-view="next"]').click();
    await (0, fixtures_js_1.expect)(position).toHaveText('2 of 2');
    await (0, fixtures_js_1.expect)(short.locator(`.review-view .review-deck[data-review-id="${later}"]`)).toBeVisible();
    await short.locator('[data-review-view="prev"]').click();
    await (0, fixtures_js_1.expect)(position).toHaveText('1 of 2');
    await (0, fixtures_js_1.expect)(notes).toHaveValue('typed on a short URL');
    await short.close();
    const cold = await openStandalone(page, `${self.base}/?review=${self.hostId}~${id}`);
    await (0, fixtures_js_1.expect)(cold.locator(`.review-view .review-deck[data-review-id="${id}"]`)).toBeVisible();
    await (0, fixtures_js_1.expect)(cold).toHaveURL(`${self.base}/?review=${self.hostId}~${id}`);
    (0, fixtures_js_1.expect)(await cold.evaluate(() => history.length)).toBe(2);
    await cold.goBack();
    await (0, fixtures_js_1.expect)(cold.locator('.review-view')).toBeHidden();
    await (0, fixtures_js_1.expect)(cold).toHaveURL(`${self.base}/`);
    (0, fixtures_js_1.expect)(await cold.goBack()).toBeNull();
    await (0, fixtures_js_1.expect)(cold.locator('#emptyState')).toBeVisible();
    await cold.close();
    const closed = await openStandalone(page, `${self.base}/?review=${self.hostId}~${id}`);
    await closed.locator('.review-view [data-review-view="close"]').click();
    await (0, fixtures_js_1.expect)(closed.locator('.review-view')).toBeHidden();
    await (0, fixtures_js_1.expect)(closed).toHaveURL(`${self.base}/`);
    await closed.close();
    // A notification click on a cold PWA names host, session and review; Back lands on the bare app, not outside it.
    const pushed = await openStandalone(page, `${self.base}/?openHost=${self.hostId}&openSession=${fixtures_js_1.ROOT}&openReview=${id}`);
    await (0, fixtures_js_1.expect)(pushed.locator(`.review-view .review-deck[data-review-id="${id}"]`)).toBeVisible();
    await pushed.goBack();
    await (0, fixtures_js_1.expect)(pushed.locator('.review-view')).toBeHidden();
    await (0, fixtures_js_1.expect)(pushed.locator('#emptyState')).toBeVisible();
    (0, fixtures_js_1.expect)(await pushed.goBack()).toBeNull();
});
(0, fixtures_js_1.test)('a private review is PIN-gated and never named in the URL', async ({ page, fleet }) => {
    const { self } = fleet;
    const { secret, privateId } = await seedPrivate(self);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(self.base);
    // Locked: even its id in a URL shows nothing but the way to unlock, and the URL drops it.
    await page.goto(`${self.base}/?review=${self.hostId}~${secret}`);
    const view = page.locator('.review-view');
    await (0, fixtures_js_1.expect)(view.locator('.review-view-note')).toContainText('unlock private sessions');
    await (0, fixtures_js_1.expect)(page).toHaveURL(`${self.base}/`);
    await (0, fixtures_js_1.expect)(view).not.toContainText('salary');
    await view.locator('[data-review-view="unlock"]').click();
    await unlockInUi(page);
    await (0, fixtures_js_1.expect)(view.locator(`.review-deck[data-review-id="${secret}"]`)).toBeVisible();
    await (0, fixtures_js_1.expect)(page).toHaveURL(`${self.base}/`);
    await view.locator('[data-review-view="close"]').click();
    // Unlocked, from the inbox: the review shows, and neither the URL nor the entry's state identifies it.
    await page.locator('#emptyState .review-inbox-btn').click();
    await page.locator('#reviewInboxView .review-inbox-row').filter({ hasText: 'Private: salary bands' }).click();
    await (0, fixtures_js_1.expect)(view.locator(`.review-deck[data-review-id="${secret}"]`)).toBeVisible();
    await (0, fixtures_js_1.expect)(page).toHaveURL(`${self.base}/`);
    const state = await page.evaluate(() => JSON.stringify(history.state));
    (0, fixtures_js_1.expect)(state).not.toContain(secret);
    (0, fixtures_js_1.expect)(state).not.toContain(privateId);
    (0, fixtures_js_1.expect)(state).toMatch(/piDishReviewView/);
    // An id no listing confirms stays out of the URL too.
    await page.goto(`${self.base}/?review=${self.hostId}~rv_0123456789abcdef`);
    await (0, fixtures_js_1.expect)(view.locator('.review-view-note')).toContainText('not available');
    await (0, fixtures_js_1.expect)(page).toHaveURL(`${self.base}/`);
    await view.locator('[data-review-view="close"]').click();
});
(0, fixtures_js_1.test)('a PIN change hides a private review\u2019s requester at once, while the sidebar refresh is still held', async ({ page, fleet }) => {
    const { self } = fleet;
    const { secret } = await seedPrivate(self);
    await page.goto(self.base);
    await page.locator('#btnPrivateSessions').click();
    await unlockInUi(page);
    await page.locator('#btnReviewInbox').click();
    await page.locator('#reviewInboxView .review-inbox-row').filter({ hasText: 'Private: salary bands' }).click();
    const view = page.locator('.review-view');
    const requester = view.locator('[data-review-view="requester"]');
    await (0, fixtures_js_1.expect)(view.locator(`.review-deck[data-review-id="${secret}"]`)).toBeVisible();
    await (0, fixtures_js_1.expect)(requester).toBeVisible();
    const name = (await requester.textContent()) || '';
    (0, fixtures_js_1.expect)(name).not.toBe('');
    // The sidebar keeps the private session (and its name) until its refresh answers.
    const gate = deferred();
    await page.route(url => url.pathname === '/api/sessions', async (route) => { await gate.promise; await route.continue(); });
    await page.locator('.global-settings-btn').click();
    await page.locator('#privatePinCurrent').fill('4321');
    await page.locator('#privatePinNew').fill('987654');
    await page.locator('#privatePinSave').click();
    await (0, fixtures_js_1.expect)(page.locator('#privatePinStatus')).toContainText('PIN saved');
    await (0, fixtures_js_1.expect)(requester).toBeHidden();
    await (0, fixtures_js_1.expect)(view).not.toContainText(name);
    await (0, fixtures_js_1.expect)(view).not.toContainText('salary');
    await (0, fixtures_js_1.expect)(view.locator('.review-view-note')).toContainText('not available');
    gate.resolve();
});
(0, fixtures_js_1.test)('an inactive public session keeps its draft across a reload, and a send-back reason survives ‹ ›', async ({ page, fleet }) => {
    const { self } = fleet;
    writeSession(self, EXTRA);
    const idle = await createReview(self, EXTRA, { title: 'Idle deck', cards: [textCard] });
    const other = await createReview(self, fixtures_js_1.ROOT, { title: 'Other deck', cards: [choiceCard('o1', 'Other card')] });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(self.base);
    const view = page.locator('.review-view');
    const deck = view.locator(`.review-deck[data-review-id="${idle}"]`);
    const notes = deck.locator('textarea[data-question-id="notes_q"]');
    await page.locator('#emptyState .review-inbox-btn').click();
    await page.locator('#reviewInboxView .review-inbox-row').filter({ hasText: 'Idle deck' }).click();
    await (0, fixtures_js_1.expect)(view.locator('.review-view-position')).toHaveText('1 of 2');
    await notes.fill('kept across a reload');
    await (0, fixtures_js_1.expect)(page).toHaveURL(`${self.base}/?review=${self.hostId}~${idle}`);
    await page.reload();
    await (0, fixtures_js_1.expect)(notes).toHaveValue('kept across a reload');
    // An edit made before a delayed public verdict is the draft that persists, not the older saved one.
    let hold = deferred();
    await page.route(url => url.pathname === '/api/reviews', async (poll) => { const gate = hold; if (gate)
        await gate.promise; await poll.continue(); });
    await page.reload();
    await (0, fixtures_js_1.expect)(page).toHaveURL(`${self.base}/`);
    await (0, fixtures_js_1.expect)(notes).toBeVisible();
    await notes.fill('edited before the verdict');
    const released = hold;
    hold = null;
    released.resolve();
    await (0, fixtures_js_1.expect)(page).toHaveURL(`${self.base}/?review=${self.hostId}~${idle}`);
    await page.reload();
    await (0, fixtures_js_1.expect)(notes).toHaveValue('edited before the verdict');
    await deck.locator('[data-review-action="open-reject"]').click();
    await deck.locator('textarea[data-review-input="reject-reason"]').fill('not this week');
    await view.locator('[data-review-view="next"]').click();
    await (0, fixtures_js_1.expect)(view.locator(`.review-deck[data-review-id="${other}"]`)).toBeVisible();
    await view.locator('[data-review-view="prev"]').click();
    await (0, fixtures_js_1.expect)(deck.locator('textarea[data-review-input="reject-reason"]')).toHaveValue('not this week');
});
(0, fixtures_js_1.test)('a send in flight leaves the other surface read-only, even after a close and reopen; a held inbox refresh never moves a user who moved on or closed', async ({ page, fleet }) => {
    const { self } = fleet;
    const held = await createReview(self, fixtures_js_1.ROOT, { title: 'Held deck', cards: [textCard] });
    const first = await createReview(self, fixtures_js_1.ROOT, { title: 'First deck', cards: [choiceCard('f1', 'First card')] });
    const middle = await createReview(self, fixtures_js_1.ROOT, { title: 'Middle deck', cards: [choiceCard('m1', 'Middle card')] });
    const last = await createReview(self, fixtures_js_1.ROOT, { title: 'Last deck', cards: [choiceCard('z1', 'Last card')] });
    await page.goto(self.base);
    await page.locator(`.session-item[data-id="${fixtures_js_1.ROOT}"]`).first().click();
    const inline = page.locator(`#messages .review-deck[data-review-id="${held}"]`);
    const view = page.locator('.review-view');
    const viewDeck = (id) => view.locator(`.review-deck[data-review-id="${id}"]`);
    await inline.locator('textarea[data-question-id="notes_q"]').fill('the first answer');
    const submit = deferred();
    await page.route(url => url.pathname.endsWith(`/reviews/${held}/submit`), route => submit.resolve(route));
    await inline.locator('[data-review-action="submit"]').click();
    const route = await submit.promise;
    for (let round = 0; round < 2; round++) {
        await inline.locator('[data-review-action="open-view"]').click();
        await (0, fixtures_js_1.expect)(viewDeck(held).locator('textarea[data-question-id="notes_q"]')).toBeDisabled();
        await (0, fixtures_js_1.expect)(viewDeck(held).locator('[data-review-action="submit"]')).toBeDisabled();
        await view.locator('[data-review-view="close"]').click();
    }
    await route.continue();
    await (0, fixtures_js_1.expect)(inline).toHaveClass(/is-submitted/);
    const answered = await (await fetch(`${self.base}/api/sessions/${fixtures_js_1.ROOT}/reviews/${held}`, { headers: { Authorization: `Bearer ${self.token}` } })).json();
    (0, fixtures_js_1.expect)(JSON.stringify((0, helper_values_js_1.record)(answered) && (0, helper_values_js_1.record)(answered.review) ? answered.review.submission : null)).toContain('the first answer');
    // Hold the inbox refresh an answer starts; the user's own move wins over its late landing.
    let gate = null;
    await page.route(url => url.pathname === '/api/reviews', async (poll) => { if (gate)
        await gate.promise; await poll.continue(); });
    const badge = page.locator('#btnReviewInbox .review-inbox-badge');
    /** Lets the held poll answer and waits until its list is published (the badge counts it). */
    const landRefresh = async (waiting) => {
        const opened = gate;
        gate = null;
        opened?.resolve();
        await (0, fixtures_js_1.expect)(badge).toHaveText(waiting);
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 50))));
    };
    await page.locator('#btnReviewInbox').click();
    await page.locator('#reviewInboxView .review-inbox-row').filter({ hasText: 'Middle deck' }).click();
    await (0, fixtures_js_1.expect)(view.locator('.review-view-position')).toHaveText('2 of 3');
    gate = deferred();
    await viewDeck(middle).locator('[data-review-action="submit"]').click();
    await (0, fixtures_js_1.expect)(viewDeck(middle)).toHaveClass(/is-submitted/);
    await view.locator('[data-review-view="prev"]').click();
    // Still held: the answered review is listed, so the queue has not moved yet.
    await (0, fixtures_js_1.expect)(view.locator('.review-view-position')).toHaveText('1 of 3');
    await (0, fixtures_js_1.expect)(viewDeck(first)).toBeVisible();
    await landRefresh('2');
    await (0, fixtures_js_1.expect)(view.locator('.review-view-position')).toHaveText('1 of 2');
    await (0, fixtures_js_1.expect)(viewDeck(first)).toBeVisible();
    await (0, fixtures_js_1.expect)(viewDeck(last)).toHaveCount(0);
    gate = deferred();
    await viewDeck(first).locator('[data-review-action="submit"]').click();
    await (0, fixtures_js_1.expect)(viewDeck(first)).toHaveClass(/is-submitted/);
    await view.locator('[data-review-view="close"]').click();
    await landRefresh('1');
    await (0, fixtures_js_1.expect)(view).toBeHidden();
});
(0, fixtures_js_1.test)('without the takeover stylesheet a review opens inline, and a cold link opens the inbox with a note', async ({ page, fleet }) => {
    const { self } = fleet;
    const id = await createReview(self, fixtures_js_1.ROOT, { title: 'Inline fallback', cards: [choiceCard('i1', 'Fallback card')] });
    await page.goto(self.base);
    await page.addStyleTag({ content: '.main.review-view-open .review-view { display: block; }' });
    await page.locator('#btnReviewInbox').click();
    await page.locator('#reviewInboxView .review-inbox-row').filter({ hasText: 'Inline fallback' }).click();
    await (0, fixtures_js_1.expect)(page.locator(`#messages .review-deck[data-review-id="${id}"]`)).toBeVisible();
    await (0, fixtures_js_1.expect)(page.locator('.review-view')).toBeHidden();
    await (0, fixtures_js_1.expect)(page.locator('#reviewInboxView')).toBeHidden();
    // A cold link with such a stylesheet says why it shows no review, never nothing (the inbox opens, unless the
    // saved session's restore replaces it).
    await page.route(url => url.pathname === '/style.css', async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, body: `${await response.text()}\n.main.review-view-open .review-view { display: block; }` });
    });
    await page.goto(`${self.base}/?review=${self.hostId}~${id}`);
    await (0, fixtures_js_1.expect)(page.locator('.ext-ui-toast').filter({ hasText: 'Reload pi-dish to open this review' })).toBeVisible();
    await (0, fixtures_js_1.expect)(page.locator('.review-view')).toBeHidden();
});
(0, fixtures_js_1.test)('a send-back the server finds already answered says so instead of claiming it was sent', async ({ page, fleet }) => {
    const { self } = fleet;
    const id = await createReview(self, fixtures_js_1.ROOT, { title: 'Raced deck', cards: [choiceCard('r1', 'Raced card')] });
    await page.goto(self.base);
    await page.locator('#btnReviewInbox').click();
    await page.locator('#reviewInboxView .review-inbox-row').filter({ hasText: 'Raced deck' }).click();
    const deck = page.locator(`.review-view .review-deck[data-review-id="${id}"]`);
    await deck.locator('[data-review-action="open-reject"]').click();
    // Another surface dismisses it just before this send-back reaches the host.
    await page.route(url => url.pathname.endsWith(`/reviews/${id}/reject`), async (route) => {
        const dismissed = await fetch(`${self.base}/api/sessions/${fixtures_js_1.ROOT}/reviews/${id}/dismiss`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Pi-Dish-Client': '1', Authorization: `Bearer ${self.token}` },
            body: JSON.stringify({ resolutionId: 'res_elsewhere01' }),
        });
        (0, fixtures_js_1.expect)(dismissed.ok).toBe(true);
        await route.continue();
    });
    await deck.locator('[data-review-action="confirm-reject"]').click();
    await (0, fixtures_js_1.expect)(page.locator('.ext-ui-toast').filter({ hasText: 'Already answered elsewhere' })).toBeVisible();
    await (0, fixtures_js_1.expect)(page.locator('.ext-ui-toast').filter({ hasText: 'Sent back' })).toHaveCount(0);
});
