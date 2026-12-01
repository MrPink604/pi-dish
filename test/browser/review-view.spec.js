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
    const id = await createReview(self, fixtures_js_1.ROOT, { title: 'Cold deck', cards: [choiceCard('k1', 'Cold card')] });
    await page.goto(self.base);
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
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(self.base);
    const unlock = async () => {
        await page.locator('#privateUnlockPin').fill('4321');
        await page.locator('#privateUnlockForm button[type="submit"]').click();
    };
    // Locked: even its id in a URL shows nothing but the way to unlock.
    await page.goto(`${self.base}/?review=${self.hostId}~${secret}`);
    const view = page.locator('.review-view');
    await (0, fixtures_js_1.expect)(view.locator('.review-view-note')).toContainText('unlock private sessions');
    await (0, fixtures_js_1.expect)(view).not.toContainText('salary');
    await view.locator('[data-review-view="unlock"]').click();
    await unlock();
    await (0, fixtures_js_1.expect)(view.locator(`.review-deck[data-review-id="${secret}"]`)).toBeVisible();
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
});
