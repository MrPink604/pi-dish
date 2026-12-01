// Generated test/tool from test/browser-view-history.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const browser_vm_js_1 = require("./browser-vm.js");
const test = require("node:test");
const assert = require("node:assert/strict");
const { viewHistory } = (0, browser_vm_js_1.loadBrowser)({ setTimeout, clearTimeout });
/** A window whose History mirrors the browser's: pushState truncates forward entries; back() lands later, on `land()`. */
function fakeWindow(initial = null) {
    const target = new EventTarget();
    const entries = [initial];
    let index = 0;
    let queued = 0;
    const go = (delta) => { index += delta; target.dispatchEvent(new Event('popstate')); };
    const history = {
        get state() { return entries[index]; },
        get length() { return entries.length; },
        pushState(state) { entries.splice(index + 1); entries.push(structuredClone(state)); index += 1; },
        replaceState(state) { entries[index] = structuredClone(state); },
        back() { if (index > 0)
            queued += 1; },
    };
    const win = { history, location: { href: 'https://dish.test/' }, addEventListener: target.addEventListener.bind(target) };
    const land = () => { for (; queued; queued -= 1)
        go(-1); };
    return { win, history, land, userBack: () => go(-1), userForward: () => go(1) };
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
test('a covered inbox entry is adopted again on Back, and only one this boot pushed', () => {
    const { win, history, userBack, userForward } = fakeWindow();
    const inbox = viewHistory(win).layer('piDishReviewInbox');
    inbox.push(() => true);
    const token = inbox.token;
    assert.match(String(token), /^[a-z0-9]+:1$/);
    inbox.cover();
    assert.equal(history.length, 3);
    assert.equal(history.state, null);
    assert.equal(inbox.token, null);
    userBack();
    assert.equal(inbox.adopt(), true);
    assert.equal(inbox.token, token);
    userBack();
    assert.equal(inbox.adopt(), false);
    userForward();
    history.replaceState({ piDishReviewInbox: 'other-boot:1' });
    assert.equal(inbox.adopt(), false);
});
test('a previous boot\'s tags are stripped on start; other state stays', () => {
    const { win, history } = fakeWindow({ piDishReviewInbox: 'old:2', piDishReviewLightbox: 3, scroll: 40 });
    viewHistory(win);
    assert.equal(JSON.stringify(history.state), '{"scroll":40}');
});
