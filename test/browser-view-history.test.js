// Generated test/tool from test/browser-view-history.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const browser_vm_js_1 = require("./browser-vm.js");
const test = require("node:test");
const assert = require("node:assert/strict");
const { viewHistory, parseReviewRoute, reviewRouteUrl } = (0, browser_vm_js_1.loadBrowser)({ setTimeout, clearTimeout, URLSearchParams });
/** A window whose History mirrors the browser's: pushState truncates forward entries; back() lands later, on `land()`. */
function fakeWindow(initial = null) {
    const target = new EventTarget();
    const entries = [initial];
    const urls = ['https://dish.test/'];
    let index = 0;
    let queued = 0;
    const go = (delta) => { index += delta; target.dispatchEvent(new Event('popstate')); };
    const history = {
        get state() { return entries[index]; },
        get length() { return entries.length; },
        pushState(state, _title, url) {
            entries.splice(index + 1);
            urls.splice(index + 1);
            entries.push(structuredClone(state));
            urls.push(url);
            index += 1;
        },
        replaceState(state, _title, url) { entries[index] = structuredClone(state); urls[index] = url; },
        back() { if (index > 0)
            queued += 1; },
    };
    const win = { history, location: { get href() { return urls[index]; } }, addEventListener: target.addEventListener.bind(target) };
    const land = () => { for (; queued; queued -= 1)
        go(-1); };
    return { win, history, land, userBack: () => go(-1), userForward: () => go(1), url: () => urls[index], backs: () => queued };
}
test('closing the lightbox and reopening it in one tick: the push waits for the Back, which no surface sees as the user\'s', () => {
    const { win, history, land, userBack } = fakeWindow();
    const views = viewHistory(win);
    assert.equal(viewHistory(win), views);
    const lightbox = views.layer('piDishReviewLightbox');
    const userPops = [];
    views.onUserPopState(() => userPops.push(history.state));
    lightbox.push(() => true);
    assert.equal(JSON.stringify(history.state), '{"piDishReviewLightbox":1}');
    lightbox.pop();
    lightbox.push(() => true);
    assert.equal(lightbox.token, null);
    land();
    assert.equal(history.length, 2);
    assert.equal(JSON.stringify(history.state), '{"piDishReviewLightbox":2}');
    assert.equal(lightbox.current(), true);
    assert.deepEqual(userPops, []);
    userBack();
    assert.equal(userPops.length, 1);
    assert.equal(lightbox.current(), false);
});
test('a reopen closed again before the earlier Back lands pushes nothing', () => {
    const { win, history, land } = fakeWindow();
    const lightbox = viewHistory(win).layer('piDishReviewLightbox');
    let open = true;
    lightbox.push(() => open);
    lightbox.pop();
    lightbox.push(() => open);
    open = false;
    land();
    assert.equal(history.state, null);
    assert.equal(history.length, 2);
    assert.equal(lightbox.token, null);
});
test('the review view above the inbox: Back hands the entry to the inbox, its URL moves in place, and closing both in one tick goes Back twice in turn', () => {
    const { win, history, land, userBack, userForward, url, backs } = fakeWindow();
    const views = viewHistory(win);
    const inbox = views.layer('piDishReviewInbox'), review = views.layer('piDishReviewView');
    inbox.push(() => true);
    assert.match(String(inbox.token), /^[a-z0-9]+:1$/);
    review.push(() => true, () => 'https://dish.test/?review=h~rv_0000000000000001');
    assert.equal(url(), 'https://dish.test/?review=h~rv_0000000000000001');
    review.replace('https://dish.test/?review=h~rv_0000000000000002');
    assert.equal(history.length, 3);
    assert.equal(url(), 'https://dish.test/?review=h~rv_0000000000000002');
    // The view's entry copies the inbox tag, so Back from it lands on the list, which adopts its own entry.
    userBack();
    assert.equal(review.current(), false);
    review.release();
    assert.equal(url(), 'https://dish.test/');
    assert.equal(inbox.current(), true);
    userForward();
    assert.equal(review.adopt(), true);
    // Both close: the inbox's Back waits for the view's to land instead of being lost in it.
    review.pop();
    inbox.pop();
    assert.equal(backs(), 1);
    land();
    assert.equal(backs(), 0);
    assert.equal(history.state, null);
    assert.equal(url(), 'https://dish.test/');
    assert.equal(inbox.adopt(), false);
});
test('a previous boot\'s tags are stripped on start; other state stays', () => {
    const { win, history } = fakeWindow({ piDishReviewInbox: 'old:2', piDishReviewView: 'old:3', piDishReviewLightbox: 3, scroll: 40 });
    viewHistory(win);
    assert.equal(JSON.stringify(history.state), '{"scroll":40}');
});
test('a review URL names only a review known public, and a cold open reads back only well-formed ids', () => {
    const id = 'rv_0123456789abcdef';
    assert.equal(reviewRouteUrl('/', { host: 'beelink', sessionId: 's1', reviewId: id, private: true }), '/');
    assert.equal(reviewRouteUrl('/', null), '/');
    const url = reviewRouteUrl('/', { host: 'beelink', sessionId: 's1', reviewId: id, private: false });
    assert.equal(url, `/?review=beelink~${id}`);
    assert.equal(JSON.stringify(parseReviewRoute(url.slice(1))), JSON.stringify({ host: 'beelink', sessionId: null, reviewId: id, private: false }));
    assert.equal(JSON.stringify(parseReviewRoute(`?review=${id}`)), JSON.stringify({ host: null, sessionId: null, reviewId: id, private: false }));
    assert.equal(parseReviewRoute('?review=beelink~../api/x'), null);
    assert.equal(parseReviewRoute('?openSession=x'), null);
});
