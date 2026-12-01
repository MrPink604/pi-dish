// Generated test/tool from test/browser-review-drafts.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const browser_vm_js_1 = require("./browser-vm.js");
const test = require("node:test");
const assert = require("node:assert/strict");
const { createReviewDraftStore, decodeClientReview } = (0, browser_vm_js_1.loadBrowser)();
const review = decodeClientReview({
    id: 'rv_1', sessionId: 'sess-1', title: 'Pick', status: 'open',
    cards: [{ id: 'c1', title: 'Card', context: '', questions: [{ id: 'q', type: 'choice', prompt: 'Pick', default: 'a', options: [{ value: 'a' }, { value: 'b' }] }] }],
});
assert.ok(review);
const KEY = 'pi-dish-review-draft:host-a sess-1:rv_1';
const DAY = 24 * 60 * 60 * 1000;
/** A Storage double that records every call. */
function fakeStorage(seed = {}) {
    const data = new Map(Object.entries(seed));
    const calls = [];
    return {
        data, calls,
        get length() { calls.push('length'); return data.size; },
        key(index) { calls.push('key'); return [...data.keys()][index] ?? null; },
        getItem(key) { calls.push(`get ${key}`); return data.get(key) ?? null; },
        setItem(key, value) { calls.push(`set ${key}`); data.set(key, value); },
        removeItem(key) { calls.push(`remove ${key}`); data.delete(key); },
    };
}
const owner = (isPrivate = false) => ({ hostId: 'host-a', sessionId: 'sess-1', isPrivate: () => isPrivate });
/** What a fresh store (a reload) reads back for the review. */
const storedValue = (storage) => createReviewDraftStore({ storage, legacy: null, now: () => 1000 }).load(owner(), review).answers.q.value;
test('two deck instances on one review edit one draft, so a flush from either never writes back an older copy', () => {
    const storage = fakeStorage();
    const store = createReviewDraftStore({ storage, legacy: null, now: () => 1000 });
    const inline = store.load(owner(), review);
    const page = store.load(owner(), review);
    assert.equal(inline, page);
    page.answers.q.value = 'b';
    store.save(owner(), review, page);
    // The inline instance's pagehide flush saves what it holds: the same object, with the page's answer.
    store.save(owner(), review, inline);
    assert.equal(storedValue(storage), 'b');
});
test('a private session draft stays in memory and never touches either storage', () => {
    const storage = fakeStorage();
    const legacy = fakeStorage();
    const store = createReviewDraftStore({ storage, legacy, now: () => 1000 });
    storage.calls.length = 0;
    const draft = store.load(owner(true), review);
    draft.answers.q.value = 'b';
    store.save(owner(true), review, draft);
    assert.equal(store.load(owner(true), review).answers.q.value, 'b');
    store.clear(owner(true), review.id);
    assert.deepEqual([...storage.calls, ...legacy.calls], []);
    assert.equal(store.load(owner(true), review).answers.q.value, 'a');
});
test('an older build\'s sessionStorage draft is read, then moved to localStorage on the next save; closing clears both', () => {
    const legacy = fakeStorage({ [KEY]: JSON.stringify({ answers: { q: { value: 'b' } } }) });
    const storage = fakeStorage();
    const store = createReviewDraftStore({ storage, legacy, now: () => 1000 });
    const draft = store.load(owner(), review);
    assert.equal(draft.answers.q.value, 'b');
    store.save(owner(), review, draft);
    assert.equal(legacy.data.has(KEY), false);
    assert.equal(JSON.parse(storage.data.get(KEY)).savedAt, 1000);
    legacy.data.set(KEY, '{}');
    store.clear(owner(), review.id);
    assert.equal(storage.data.has(KEY), false);
    assert.equal(legacy.data.has(KEY), false);
});
test('drafts untouched for 30 days or unreadable are pruned at start; other keys and fresh drafts stay', () => {
    const now = 100 * DAY;
    const storage = fakeStorage({
        'pi-dish-review-draft:h s:old': JSON.stringify({ savedAt: now - 31 * DAY }),
        'pi-dish-review-draft:h s:bad': '{',
        'pi-dish-review-draft:h s:fresh': JSON.stringify({ savedAt: now - 29 * DAY }),
        'pi-dish-session': 'h s',
    });
    createReviewDraftStore({ storage, legacy: null, now: () => now });
    assert.deepEqual([...storage.data.keys()].sort(), ['pi-dish-review-draft:h s:fresh', 'pi-dish-session']);
});
