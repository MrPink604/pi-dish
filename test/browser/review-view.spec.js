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
    return { secret, privateId, unlockToken };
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
(0, fixtures_js_1.test)('phone PWA: inbox → review → next → Back → Back stays in the app; drafts move between view and inline deck; Open ⤤, submit and auto-advance through a peer deck back to chat', async ({ page, fleet }) => {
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
    await (0, fixtures_js_1.expect)(tab.locator('.review-status')).toContainText('Submitted');
    await (0, fixtures_js_1.expect)(viewDeck(deckB)).toBeVisible();
    await (0, fixtures_js_1.expect)(position).toHaveText('1 of 2');
    await view.getByRole('button', { name: 'Close review', exact: true }).click({ trial: true, timeout: 1500 });
    await viewDeck(deckB).locator('[data-review-action="submit"]').click();
    // The peer's deck answers through its own host, whichever session is selected.
    await (0, fixtures_js_1.expect)(viewDeck(deckC)).toBeVisible();
    await viewDeck(deckC).locator('[data-review-action="submit"]').click();
    await (0, fixtures_js_1.expect)(view).toBeHidden();
    await (0, fixtures_js_1.expect)(tab).toHaveURL(`${self.base}/`);
    await (0, fixtures_js_1.expect)(inline).toBeVisible();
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
    await (0, fixtures_js_1.expect)(view.locator('.review-view-note')).toContainText('Review unavailable.');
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
    await (0, fixtures_js_1.expect)(view.locator('.review-view-note')).toContainText('Review unavailable.');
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
    // The peer has a session with the same id: pick this host's, whichever the sidebar lists first.
    await page.locator(`.session-item[data-id="${fixtures_js_1.ROOT}"][data-host="${self.hostId}"]`).click();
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
(0, fixtures_js_1.test)('a peer receipt stays pending until the waiter takes the answer after auto-close', async ({ page, fleet }) => {
    const { self, peer } = fleet;
    const id = await createReview(peer, fixtures_js_1.ROOT, { title: 'Peer question', wait: true, cards: [textCard] });
    await page.goto(`${self.base}/?review=${peer.hostId}~${id}`);
    const receipt = page.locator('.review-status');
    const posts = [];
    page.on('request', request => { if (request.method() === 'POST' && request.url().includes(`/reviews/${id}/`))
        posts.push(request.url()); });
    await page.locator('.review-view [data-review-action="submit"]').click();
    await (0, fixtures_js_1.expect)(page.locator('.review-view')).toBeHidden();
    await (0, fixtures_js_1.expect)(receipt).toHaveText('Submitted · Delivery pending');
    await (0, fixtures_js_1.expect)(page.locator('.ext-ui-toast')).toHaveCount(0);
    const url = `${peer.base}/api/sessions/${fixtures_js_1.ROOT}/reviews/${id}`;
    const waiter = await fetch(`${url}/wait?timeout=5`, { headers: { Authorization: `Bearer ${peer.token}`, 'X-Pi-Dish-Client': '1' } });
    (0, fixtures_js_1.expect)(waiter.ok).toBe(true);
    await waiter.json();
    await (0, fixtures_js_1.expect)(receipt).toHaveText('Submitted · Sent');
    (0, fixtures_js_1.expect)(posts).toEqual([`${url}/submit?modes=full`]);
});
(0, fixtures_js_1.test)('a stopped requester reports delivery failure in the view and inline without a stream', async ({ page, fleet }) => {
    const { self } = fleet;
    writeSession(self, EXTRA);
    const id = await createReview(self, EXTRA, { title: 'Stopped requester', wait: false, cards: [textCard] });
    await page.goto(`${self.base}/?review=${id}`);
    await page.locator('.review-view [data-review-action="submit"]').click();
    await (0, fixtures_js_1.expect)(page.locator('.review-status')).toHaveText('Submitted · Delivery failed');
    const second = await createReview(self, EXTRA, { title: 'Another question', wait: false, cards: [textCard] });
    await page.locator('#tabAll').click();
    await fleet.row(self, EXTRA).click();
    const inline = page.locator(`#messages [data-review-id="${second}"]`);
    await inline.locator('[data-review-action="open-reject"]').click();
    await inline.locator('[data-review-action="confirm-reject"]').click();
    await (0, fixtures_js_1.expect)(inline.locator('.review-delivery-badge')).toHaveText('Delivery failed');
});
for (const width of [390, 1440])
    (0, fixtures_js_1.test)(`review receipt leaves Usage tabs and Close immediately clickable at ${width}px`, async ({ page, fleet }) => {
        const { self } = fleet;
        const id = await createReview(self, fixtures_js_1.ROOT, { title: 'Cache image thumbnails on slow connections', cards: [choiceCard('speed', 'Cache images')] });
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await page.goto(`${self.base}/?review=${id}`);
        await page.locator('.review-view [data-value="b"]').click();
        await page.locator('.review-view [data-review-action="submit"]').click();
        await (0, fixtures_js_1.expect)(page.locator('.review-status')).toHaveText('Submitted · Delivery pending');
        await (0, fixtures_js_1.expect)(page.locator('.review-view')).toBeHidden();
        if (width === 390)
            await page.locator('.empty-menu-btn').click({ timeout: 1500 });
        await page.locator('[data-app-click="openUsageView"]').click({ timeout: 1500 });
        await (0, fixtures_js_1.expect)(page.locator('.review-status')).toBeHidden();
        await page.locator('#usageTabLimits').click({ timeout: 1500 });
        await page.locator('[data-app-click="closeUsageView"]').click({ timeout: 1500 });
        await (0, fixtures_js_1.expect)(page.locator('#usageView')).toBeHidden();
    });
(0, fixtures_js_1.test)('a send-back the server finds already answered says so instead of claiming it was sent', async ({ page, fleet }) => {
    const { self } = fleet;
    const id = await createReview(self, fixtures_js_1.ROOT, { title: 'Raced deck', cards: [choiceCard('r1', 'Raced card')] });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(self.base);
    await page.locator('#emptyState .review-inbox-btn').click();
    const inbox = page.locator('#reviewInboxView');
    await inbox.locator('.review-inbox-row').filter({ hasText: 'Raced deck' }).click();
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
    const receipt = page.locator('.review-status');
    await (0, fixtures_js_1.expect)(receipt).toHaveText('Already closed elsewhere');
    await (0, fixtures_js_1.expect)(page.locator('.review-view')).toBeHidden();
    await (0, fixtures_js_1.expect)(inbox.locator('.review-inbox-empty')).toHaveText('No pending reviews reported.');
    await (0, fixtures_js_1.expect)(inbox).toBeVisible();
    await (0, fixtures_js_1.expect)(page).toHaveURL(`${self.base}/`);
    await inbox.getByRole('button', { name: 'Close reviews' }).click({ timeout: 1500 });
    await (0, fixtures_js_1.expect)(receipt).toBeHidden();
    await (0, fixtures_js_1.expect)(page.locator('#emptyState')).toBeVisible();
});
const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
(0, fixtures_js_1.test)('a full review: a stub in the chat and a Full row in the inbox; the page has its summary, section strip, shot grid, documents read up to 256 KiB and an unknown-kind row; a peer\u2019s document reads through its host', async ({ page, fleet }) => {
    const { self, peer } = fleet;
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    // The root session's uploads hold its shots and notes; a published page holds an oversized log.
    const uploads = path.join(self.home, '.pi/dish/uploads', `pi-${fixtures_js_1.ROOT}`);
    const work = path.join(self.home, 'work');
    fs.mkdirSync(uploads, { recursive: true });
    fs.mkdirSync(work, { recursive: true });
    for (let index = 0; index < 6; index++)
        fs.writeFileSync(path.join(uploads, `s${index}.png`), PNG_1PX);
    fs.writeFileSync(path.join(uploads, 'notes.md'), '# Tuning notes\n\nArcs cut from 9 to 5. See [the log](https://example.test/log).\n');
    fs.writeFileSync(path.join(work, 'big.md'), `# Raw log\n\n${'x'.repeat(300 * 1024)}\nTAIL-MARKER\n`);
    fs.writeFileSync(path.join(work, 'index.html'), '<!doctype html><title>Spells log</title>');
    const published = await fetch(`${self.base}/api/pages`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${self.token}` },
        body: JSON.stringify({ path: work, sessionId: fixtures_js_1.ROOT, title: 'Spells log' }),
    });
    const pageBody = await published.json();
    const pagePath = (0, helper_values_js_1.record)(pageBody) && typeof pageBody.path === 'string' ? pageBody.path.replace(/\/$/, '') : '';
    (0, fixtures_js_1.expect)(pagePath).toMatch(/^\/page\//);
    const id = await createReview(self, fixtures_js_1.ROOT, {
        mode: 'full', title: 'Spells pass 5', summary: 'Pass 5 reworks chain lightning. Keep or fix each spell, and pick the cue.',
        cards: [
            { id: 'look', title: 'Look', context: 'Six angles of the chain.', media: Array.from({ length: 6 }, (_, index) => ({ src: path.join(uploads, `s${index}.png`), label: `Angle ${index + 1}` })) },
            { id: 'notes', title: 'Notes', context: 'Read the notes.', media: [{ src: path.join(uploads, 'notes.md'), label: 'Tuning notes' }, { src: `${pagePath}/big.md`, label: 'Raw log' }],
                questions: [{ id: 'ship', type: 'approve', prompt: 'Ship chain lightning?', default: 'approve' }] },
            { id: 'cue', title: 'Cue', context: 'Two ready cues.', questions: [{ id: 'cue_q', type: 'choice', prompt: 'Which cue?', options: [{ value: 'chime', label: 'Chime' }, { value: 'pulse', label: 'Pulse' }] }] },
        ],
    });
    // A later server's exhibit kind reaches this build as a file row.
    await page.route(url => url.pathname === `/api/reviews/${id}`, async (route) => {
        // A lookup the page superseded (and aborted) has nothing to rewrite.
        const response = await route.fetch().catch(() => null);
        if (!response)
            return route.abort().catch(() => { });
        const body = await response.json();
        if ((0, helper_values_js_1.record)(body) && (0, helper_values_js_1.record)(body.review) && Array.isArray(body.review.cards) && (0, helper_values_js_1.record)(body.review.cards[0]) && Array.isArray(body.review.cards[0].media)) {
            body.review.cards[0].media.push({ id: 'clip', kind: 'video', label: 'Chain clip', group: null, url: `${pagePath}/clip.mp4`, asset: null, alt: null });
        }
        await route.fulfill({ response, json: body });
    });
    const peerUploads = path.join(peer.home, '.pi/dish/uploads', `pi-${fixtures_js_1.ROOT}`);
    fs.mkdirSync(peerUploads, { recursive: true });
    fs.writeFileSync(path.join(peerUploads, 'peer.md'), '# Peer notes\n\nServed by the peer.\n');
    const peerId = await createReview(peer, fixtures_js_1.ROOT, {
        mode: 'full', title: 'Peer full review', summary: 'One document from the peer.',
        cards: [{ id: 'doc', title: 'Doc', context: 'Read it.', media: [{ src: path.join(peerUploads, 'peer.md'), label: 'Peer notes' }],
                questions: [{ id: 'peer_ok', type: 'approve', prompt: 'Fine?', default: 'approve' }] }],
    });
    await page.goto(self.base);
    await page.locator(`.session-item[data-id="${fixtures_js_1.ROOT}"][data-host="${self.hostId}"]`).click();
    const inline = page.locator(`#messages .review-deck[data-review-id="${id}"]`);
    await (0, fixtures_js_1.expect)(inline.locator('.review-full-chip')).toHaveText('Full review');
    await (0, fixtures_js_1.expect)(inline.locator('.review-full-counts')).toHaveText('3 sections · 8 exhibits · 2 questions');
    await (0, fixtures_js_1.expect)(inline.locator('.review-card')).toHaveCount(0);
    await page.locator('#btnReviewInbox').click();
    const row = page.locator('#reviewInboxView .review-inbox-row').filter({ hasText: 'Spells pass 5' });
    await (0, fixtures_js_1.expect)(row.locator('.review-full-chip')).toHaveText('Full');
    await (0, fixtures_js_1.expect)(row).toContainText('3 sections · 8 exhibits · 2 questions');
    await (0, fixtures_js_1.expect)(row.locator('.review-inbox-summary')).toContainText('Pass 5 reworks chain lightning');
    await page.locator('#reviewInboxView .review-inbox-close').click();
    await inline.locator('[data-review-action="open-view"]').click();
    const deck = page.locator(`.review-view .review-deck[data-review-id="${id}"]`);
    await (0, fixtures_js_1.expect)(deck.locator('.review-summary')).toContainText('Keep or fix each spell');
    const chips = deck.locator('.review-section-chip');
    await (0, fixtures_js_1.expect)(chips).toHaveText(['Look', 'Notes ✓', 'Cue']);
    await (0, fixtures_js_1.expect)(deck.locator('.review-media-grid .review-shot')).toHaveCount(6);
    await (0, fixtures_js_1.expect)(deck.locator('.review-file-row')).toContainText('Chain clip');
    await (0, fixtures_js_1.expect)(deck.locator('.review-file-row a')).toHaveCount(0);
    await chips.filter({ hasText: 'Cue' }).click();
    await (0, fixtures_js_1.expect)(deck.locator('.review-card[data-card-index="2"] .review-card-title')).toBeInViewport();
    const notes = deck.locator('details.review-doc').filter({ hasText: 'Tuning notes' });
    await notes.locator('summary').click();
    await (0, fixtures_js_1.expect)(notes.locator('.review-doc-body h1')).toHaveText('Tuning notes');
    await (0, fixtures_js_1.expect)(notes.locator('.review-doc-body a')).toHaveAttribute('target', '_blank');
    const log = deck.locator('details.review-doc').filter({ hasText: 'Raw log' });
    await log.locator('summary').click();
    await (0, fixtures_js_1.expect)(log.locator('.review-doc-note')).toHaveText('Shown up to 256 KiB; the rest was not loaded.');
    await (0, fixtures_js_1.expect)(log).not.toContainText('TAIL-MARKER');
    // Answering re-renders the page: the strip marks the section, and the open documents stay open.
    await deck.locator('[data-question-id="cue_q"] [data-value="pulse"]').click();
    await (0, fixtures_js_1.expect)(chips).toHaveText(['Look', 'Notes ✓', 'Cue ✓']);
    await (0, fixtures_js_1.expect)(notes.locator('.review-doc-body h1')).toBeVisible();
    await deck.locator('[data-review-action="submit"]').click();
    await (0, fixtures_js_1.expect)(page.locator('.review-status')).toContainText('Submitted');
    // The queue moves on to the peer's review: its document reads from the peer itself, the review's owning host.
    const peerReads = [];
    page.on('request', request => { if (request.url().includes(`/reviews/${peerId}/media/`))
        peerReads.push(request.url()); });
    const peerDeck = page.locator(`.review-view .review-deck[data-review-id="${peerId}"]`);
    const peerDoc = peerDeck.locator('details.review-doc');
    await peerDoc.locator('summary').click();
    await (0, fixtures_js_1.expect)(peerDoc.locator('.review-doc-body h1')).toHaveText('Peer notes');
    (0, fixtures_js_1.expect)(peerReads).toEqual([`${peer.base}/api/sessions/${fixtures_js_1.ROOT}/reviews/${peerId}/media/0`]);
    await peerDeck.locator('[data-review-action="submit"]').click();
    await (0, fixtures_js_1.expect)(page.locator('.review-view')).toBeHidden();
    await (0, fixtures_js_1.expect)(inline).toBeVisible();
    const answered = await (await fetch(`${self.base}/api/sessions/${fixtures_js_1.ROOT}/reviews/${id}`, { headers: { Authorization: `Bearer ${self.token}` } })).json();
    const result = (0, helper_values_js_1.record)(answered) && (0, helper_values_js_1.record)(answered.result) ? answered.result : null;
    (0, fixtures_js_1.expect)(result && (0, helper_values_js_1.record)(result.answers) ? result.answers.cue_q : null).toEqual(fixtures_js_1.expect.objectContaining({ value: 'pulse' }));
    (0, fixtures_js_1.expect)(errors).toEqual([]);
});
(0, fixtures_js_1.test)('an exhibit kind this build cannot show is named only: no link, and no URL carrying the tab\u2019s unlock is rendered or opened', async ({ page, fleet }) => {
    const { self } = fleet;
    await seedPrivate(self);
    const uploads = path.join(self.home, '.pi/dish/uploads', `pi-${fixtures_js_1.ROOT}`);
    fs.mkdirSync(uploads, { recursive: true });
    fs.writeFileSync(path.join(uploads, 'shot.png'), PNG_1PX);
    const id = await createReview(self, fixtures_js_1.ROOT, {
        mode: 'full', title: 'Clip review', summary: 'One shot and a clip.',
        cards: [{ id: 'look', title: 'Look', context: 'The shot.', media: [{ src: path.join(uploads, 'shot.png'), label: 'Shot' }],
                questions: [{ id: 'ok', type: 'approve', prompt: 'Fine?', default: 'approve' }] }],
    });
    // A later server's kind, served from this host's asset slot like any local exhibit.
    await page.route(url => url.pathname === `/api/reviews/${id}`, async (route) => {
        const response = await route.fetch().catch(() => null);
        if (!response)
            return route.abort().catch(() => { });
        const body = await response.json();
        if ((0, helper_values_js_1.record)(body) && (0, helper_values_js_1.record)(body.review) && Array.isArray(body.review.cards) && (0, helper_values_js_1.record)(body.review.cards[0]) && Array.isArray(body.review.cards[0].media)) {
            body.review.cards[0].media.push({ id: 'clip', kind: 'video', label: 'Chain clip', group: null, url: null, asset: 0, alt: null });
        }
        await route.fulfill({ response, json: body });
    });
    const unlockedRequests = [];
    page.on('request', request => { if (request.url().includes('privateUnlock') && request.isNavigationRequest())
        unlockedRequests.push(request.url()); });
    const popups = [];
    page.on('popup', popup => popups.push(popup.url()));
    await page.goto(self.base);
    await page.locator('#btnPrivateSessions').click();
    await unlockInUi(page);
    await page.locator('#btnReviewInbox').click();
    await page.locator('#reviewInboxView .review-inbox-row').filter({ hasText: 'Clip review' }).click();
    const deck = page.locator(`.review-view .review-deck[data-review-id="${id}"]`);
    const row = deck.locator('.review-file-row');
    await (0, fixtures_js_1.expect)(row).toContainText('Chain clip');
    await (0, fixtures_js_1.expect)(row).toContainText('video');
    await (0, fixtures_js_1.expect)(row.locator('a, [href], [src]')).toHaveCount(0);
    await row.click();
    await (0, fixtures_js_1.expect)(page.locator('[href*="privateUnlock"]')).toHaveCount(0);
    (0, fixtures_js_1.expect)(unlockedRequests).toEqual([]);
    (0, fixtures_js_1.expect)(popups).toEqual([]);
});
(0, fixtures_js_1.test)('review images never carry the tab\u2019s unlock: a public review\u2019s shots are plain URLs, a private one\u2019s one revocable blob for grid and lightbox', async ({ page, fleet }) => {
    const { self } = fleet;
    const { privateId, unlockToken } = await seedPrivate(self);
    const shotReview = async (sessionId, title, headers = {}) => {
        const uploads = path.join(self.home, '.pi/dish/uploads', `pi-${sessionId}`);
        fs.mkdirSync(uploads, { recursive: true });
        fs.writeFileSync(path.join(uploads, 'shot.png'), PNG_1PX);
        return createReview(self, sessionId, {
            mode: 'full', title, summary: 'One shot.',
            cards: [{ id: 'look', title: 'Look', context: 'The shot.', media: [{ src: path.join(uploads, 'shot.png'), label: 'Shot' }],
                    questions: [{ id: 'ok', type: 'approve', prompt: 'Fine?', default: 'approve' }] }],
        }, headers);
    };
    const publicId = await shotReview(fixtures_js_1.ROOT, 'Public shot review');
    const privateReview = await shotReview(privateId, 'Private shot review', { 'x-pi-dish-private-unlock': unlockToken });
    const unlockedImages = [];
    page.on('request', request => { if (request.url().includes('privateUnlock=') && request.resourceType() === 'image')
        unlockedImages.push(request.url()); });
    await page.goto(self.base);
    await page.locator('#btnPrivateSessions').click();
    await unlockInUi(page);
    await page.evaluate(() => {
        const revoked = [];
        Reflect.set(window, '__revokedBlobUrls', revoked);
        const original = URL.revokeObjectURL.bind(URL);
        URL.revokeObjectURL = (url) => { revoked.push(url); original(url); };
    });
    const lightbox = page.locator('.lightbox-overlay.review-lightbox img.review-lightbox-img');
    const shots = async (id, title) => {
        await page.locator('#btnReviewInbox').click();
        await page.locator('#reviewInboxView .review-inbox-row').filter({ hasText: title }).click();
        const deck = page.locator(`.review-view .review-deck[data-review-id="${id}"]`);
        const grid = deck.locator('img.review-shot-img');
        await fixtures_js_1.expect.poll(() => grid.evaluate(img => img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0)).toBe(true);
        await deck.locator('.review-shot-btn[data-card-index="0"][data-shot-index="0"]').click();
        await fixtures_js_1.expect.poll(() => lightbox.evaluate(img => img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0)).toBe(true);
        const found = { grid: await grid.getAttribute('src') ?? '', lightbox: await lightbox.getAttribute('src') ?? '' };
        (0, fixtures_js_1.expect)(await page.evaluate(() => [document.documentElement.outerHTML, location.href].some(text => text.includes('privateUnlock=')))).toBe(false);
        await page.keyboard.press('Escape');
        await (0, fixtures_js_1.expect)(lightbox).toHaveCount(0);
        await page.locator('.review-view [data-review-view="close"]').click();
        return found;
    };
    const publicShots = await shots(publicId, 'Public shot review');
    (0, fixtures_js_1.expect)(publicShots.grid).toMatch(/\/media\/0$/);
    (0, fixtures_js_1.expect)(publicShots.lightbox).toBe(publicShots.grid);
    const privateShots = await shots(privateReview, 'Private shot review');
    (0, fixtures_js_1.expect)(privateShots.grid).toMatch(/^blob:/);
    (0, fixtures_js_1.expect)(privateShots.lightbox).toBe(privateShots.grid);
    await fixtures_js_1.expect.poll(() => page.evaluate(() => Reflect.get(window, '__revokedBlobUrls'))).toContain(privateShots.grid);
    (0, fixtures_js_1.expect)(unlockedImages).toEqual([]);
});
/** Selects an idle public session with a text review in the transcript and types into it. */
async function typeIdleDraft(page, self, text) {
    writeSession(self, EXTRA);
    const id = await createReview(self, EXTRA, { title: 'Idle deck', cards: [textCard] });
    await page.locator('#tabAll').click();
    await page.locator(`.session-item[data-id="${EXTRA}"]`).click();
    const notes = page.locator(`#messages .review-deck[data-review-id="${id}"] textarea[data-question-id="notes_q"]`);
    await notes.fill(text);
    await fixtures_js_1.expect.poll(() => storedDrafts(page)).toEqual([fixtures_js_1.expect.stringContaining(text)]);
    return notes;
}
/** Every stored review draft for EXTRA, as `key=value`. */
function storedDrafts(page) {
    return page.evaluate(id => Object.keys(sessionStorage).filter(key => key.startsWith('pi-dish-review-draft:') && key.includes(id))
        .map(key => `${key}=${sessionStorage.getItem(key) ?? ''}`), EXTRA);
}
function movePrivate(self, id) {
    const privateDir = path.join(self.home, '.local', 'state', 'pi-dish', 'private-sessions', 'pi');
    fs.mkdirSync(privateDir, { recursive: true, mode: 0o700 });
    fs.renameSync(path.join(self.home, '.pi/agent/sessions/project', `${id}.jsonl`), path.join(privateDir, `${id}.jsonl`));
}
/** Polls the inbox (and sidebar) now, as a returning tab does. */
const poll = (page) => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
/** EXTRA has stored drafts, and every one holds `text`. */
const storedHolds = async (page, text) => {
    const entries = await storedDrafts(page);
    return entries.length > 0 && entries.every(entry => entry.includes(text));
};
(0, fixtures_js_1.test)('a complete list that stops naming a session outranks the inbox\u2019s stale public entry: later text stays in memory', async ({ page, fleet }) => {
    const { self } = fleet;
    await seedPrivate(self);
    const notes = await typeIdleDraft(page, self, 'typed while listed');
    await poll(page);
    await (0, fixtures_js_1.expect)(page.locator('#btnReviewInbox .review-inbox-badge')).toHaveText('1');
    // The inbox keeps its public entry: every later poll fails.
    await page.route(url => url.pathname === '/api/reviews', route => route.abort());
    movePrivate(self, EXTRA);
    await page.locator('#tabAll').click();
    await (0, fixtures_js_1.expect)(page.locator(`.session-item[data-id="${EXTRA}"]`)).toHaveCount(0);
    await notes.fill('typed after the miss');
    await (0, fixtures_js_1.expect)(notes).toHaveValue('typed after the miss');
    (0, fixtures_js_1.expect)(await storedHolds(page, 'typed while listed')).toBe(true);
});
(0, fixtures_js_1.test)('the inbox stating a session private outranks its stale public sidebar row: later text stays in memory, also across a PIN lock', async ({ page, fleet }) => {
    const { self } = fleet;
    await seedPrivate(self);
    await page.locator('#btnPrivateSessions').click();
    await unlockInUi(page);
    const notes = await typeIdleDraft(page, self, 'typed while public');
    // The sidebar keeps its public row: every later list poll fails.
    const lists = (url) => url.pathname === '/api/sessions';
    await page.route(lists, route => route.abort());
    movePrivate(self, EXTRA);
    const answered = page.waitForResponse(response => new URL(response.url()).pathname === '/api/reviews' && response.status() === 200);
    await poll(page);
    await answered;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 50))));
    await notes.fill('typed once private');
    (0, fixtures_js_1.expect)(await storedHolds(page, 'typed while public')).toBe(true);
    await page.unroute(lists);
    await page.locator('#btnPrivateSessions').click();
    await Promise.all([page.waitForNavigation(), page.locator('#privateUnlockHide').click()]);
    (0, fixtures_js_1.expect)(await page.evaluate(() => Object.values(sessionStorage).some(value => value.includes('typed once private')))).toBe(false);
});
(0, fixtures_js_1.test)('a public session created after the last complete list is not missing from it: its draft persists across a reload', async ({ page, fleet }) => {
    // The fixture loaded the All tab: that complete list predates the session.
    await page.locator('#tabActive').click();
    writeSession(fleet.self, EXTRA);
    const id = await createReview(fleet.self, EXTRA, { title: 'Idle deck', cards: [textCard] });
    await poll(page);
    await page.locator('#btnReviewInbox').click();
    await page.locator('#reviewInboxView .review-inbox-row').filter({ hasText: 'Idle deck' }).click();
    const notes = page.locator(`.review-view .review-deck[data-review-id="${id}"] textarea[data-question-id="notes_q"]`);
    await notes.fill('typed after the list');
    await fixtures_js_1.expect.poll(() => storedDrafts(page)).toEqual([fixtures_js_1.expect.stringContaining('typed after the list')]);
    await page.reload();
    await (0, fixtures_js_1.expect)(notes).toHaveValue('typed after the list');
});
(0, fixtures_js_1.test)('a PIN change with a private session open reloads: its decoded shot does not outlive the unlock', async ({ page, fleet }) => {
    const { self } = fleet;
    const { privateId, unlockToken } = await seedPrivate(self);
    const uploads = path.join(self.home, '.pi/dish/uploads', `pi-${privateId}`);
    fs.mkdirSync(uploads, { recursive: true });
    fs.writeFileSync(path.join(uploads, 'shot.png'), PNG_1PX);
    const id = await createReview(self, privateId, { title: 'Private shot', cards: [{ id: 'look', title: 'Look', context: 'The shot.',
                media: [{ src: path.join(uploads, 'shot.png'), label: 'Shot' }], questions: [{ id: 'ok', type: 'approve', prompt: 'Fine?', default: 'approve' }] }] }, { 'x-pi-dish-private-unlock': unlockToken });
    await page.locator('#btnPrivateSessions').click();
    await unlockInUi(page);
    await page.locator('#tabAll').click();
    await page.locator(`.session-item[data-id="${privateId}"]`).click();
    const shot = page.locator(`#messages .review-deck[data-review-id="${id}"] img.review-shot-img`);
    await fixtures_js_1.expect.poll(() => shot.evaluate(img => img instanceof HTMLImageElement && img.src.startsWith('blob:') && img.naturalWidth > 0)).toBe(true);
    await page.locator('.global-settings-btn').click();
    await page.locator('#privatePinCurrent').fill('4321');
    await page.locator('#privatePinNew').fill('987654');
    await Promise.all([page.waitForNavigation(), page.locator('#privatePinSave').click()]);
    await (0, fixtures_js_1.expect)(page.locator('img[src^="blob:"]')).toHaveCount(0);
    await (0, fixtures_js_1.expect)(page.locator(`.review-deck[data-review-id="${id}"]`)).toHaveCount(0);
});
