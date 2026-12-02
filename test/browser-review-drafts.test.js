// Generated test/tool from test/browser-review-drafts.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const browser_vm_js_1 = require("./browser-vm.js");
const test = require("node:test");
const assert = require("node:assert/strict");
const { createReviewDraftStore, createSessionState, decodeClientReview, reviewSessionPrivacy } = (0, browser_vm_js_1.loadBrowser)();
const review = decodeClientReview({
    id: 'rv_1', sessionId: 'sess-1', title: 'Pick', status: 'open',
    cards: [{ id: 'c1', title: 'Card', context: '', questions: [{ id: 'q', type: 'choice', prompt: 'Pick', default: 'a', options: [{ value: 'a' }, { value: 'b' }] }] }],
});
assert.ok(review);
/** A Storage double that records every call. */
function fakeStorage() {
    const data = new Map();
    const calls = [];
    return {
        data, calls,
        getItem(key) { calls.push(`get ${key}`); return data.get(key) ?? null; },
        setItem(key, value) { calls.push(`set ${key}`); data.set(key, value); },
        removeItem(key) { calls.push(`remove ${key}`); data.delete(key); },
        key(index) { return [...data.keys()][index] ?? null; },
        get length() { return data.size; },
    };
}
const owner = (isPublic) => ({ hostId: 'host-a', sessionId: 'sess-1', isPublic: () => isPublic });
test('a known-public draft is one shared object, kept under the existing sessionStorage key and read back after a reload', () => {
    const storage = fakeStorage();
    const store = createReviewDraftStore(storage);
    const draft = store.load(owner(true), review);
    assert.equal(store.load(owner(true), review), draft);
    draft.answers.q.value = 'b';
    store.save(owner(true), review, draft);
    assert.deepEqual([...storage.data.keys()], ['pi-dish-review-draft:host-a sess-1:rv_1']);
    assert.equal(createReviewDraftStore(storage).load(owner(true), review).answers.q.value, 'b');
});
test('a private or unresolved session draft stays in memory: storage is never read or written', () => {
    const storage = fakeStorage();
    storage.data.set('pi-dish-review-draft:host-a sess-1:rv_1', JSON.stringify({ answers: { q: { value: 'b' } } }));
    const store = createReviewDraftStore(storage);
    const draft = store.load(owner(false), review);
    assert.equal(draft.answers.q.value, 'a');
    draft.answers.q.value = 'b';
    store.save(owner(false), review, draft);
    assert.equal(store.load(owner(false), review).answers.q.value, 'b');
    assert.deepEqual(storage.calls, []);
});
test('a draft made before its session is known public gives way to the saved one once it is, unless edited first', () => {
    const storage = fakeStorage();
    storage.data.set('pi-dish-review-draft:host-a sess-1:rv_1', JSON.stringify({ answers: { q: { value: 'b' } } }));
    const store = createReviewDraftStore(storage);
    assert.equal(store.load(owner(false), review).answers.q.value, 'a');
    assert.equal(store.load(owner(true), review).answers.q.value, 'b');
    // Edited while unresolved: the user's newer answer wins over the stored one.
    const other = createReviewDraftStore(storage);
    const edited = other.load(owner(false), review);
    other.save(owner(false), review, edited);
    assert.equal(other.load(owner(true), review), edited);
    assert.equal(edited.answers.q.value, 'a');
    // The first load that knows the owner public writes that newer draft, so a reload restores it.
    assert.equal(createReviewDraftStore(storage).load(owner(true), review).answers.q.value, 'a');
});
test('a purge drops only the stored drafts whose session it names, bot ids included, and leaves the shared draft in memory', () => {
    const storage = fakeStorage();
    const store = createReviewDraftStore(storage);
    const draft = store.load(owner(true), review);
    draft.answers.q.value = 'b';
    store.save(owner(true), review, draft);
    const bot = { hostId: 'host-a', sessionId: 'pi:bot:7', isPublic: () => true };
    store.save(bot, review, store.load(bot, review));
    storage.data.set('pi-dish-review-draft:host-a sess-10:rv_1', '{}');
    storage.data.set('pi-dish-other:host-a sess-1:rv_1', '{}');
    const named = [];
    store.purge((hostId, sessionId) => { named.push(`${hostId} ${sessionId}`); return sessionId !== 'sess-10'; });
    assert.deepEqual(named.sort(), ['host-a pi:bot:7', 'host-a sess-1', 'host-a sess-10']);
    assert.deepEqual([...storage.data.keys()].sort(), ['pi-dish-other:host-a sess-1:rv_1', 'pi-dish-review-draft:host-a sess-10:rv_1']);
    assert.equal(store.load(owner(false), review), draft);
    assert.equal(draft.answers.q.value, 'b');
});
test('one privacy verdict: stated private and an authoritative miss each beat stale public evidence, in either order', () => {
    const state = createSessionState({ getSelfHostId: () => 'self', getHostLabel: () => null, onListsChanged() { }, onCurrentChanged() { } });
    const verdict = (inbox, id = 'one') => reviewSessionPrivacy(state, inbox, 'self', 'self', id);
    const listedPublic = { hostId: 'self', sessionId: 'one', private: false, privacyKnown: true };
    // A stale public sidebar row, then the inbox states private.
    state.setSessionLists([{ hostId: 'self', active: [{ id: 'one' }] }]);
    state.noteAnswer('self', ['one'], false);
    assert.equal(verdict([]), 'public');
    assert.equal(verdict([{ ...listedPublic, private: true }]), 'private');
    // A stale public inbox entry, then the host's complete catalog omits the session (the row is retained).
    state.setCurrentSession('one', 'self');
    state.noteAnswer('self', [], true);
    assert.equal(verdict([listedPublic]), 'unlisted');
    // An older host that does not state privacy is no evidence either way.
    assert.equal(verdict([{ ...listedPublic, sessionId: 'three', private: true, privacyKnown: false }], 'three'), 'unlisted');
    state.noteAnswer('self', ['one', 'three'], true);
    assert.equal(verdict([{ ...listedPublic, sessionId: 'three', private: true, privacyKnown: false }], 'three'), 'unknown');
    // A selection made before the serving host was identified still answers to that host's catalog.
    let self = null;
    const early = createSessionState({ getSelfHostId: () => self, getHostLabel: () => null, onListsChanged() { }, onCurrentChanged() { } });
    early.setSessionLists({ active: [{ id: 'four' }] });
    early.setCurrentSession('four');
    self = 'self';
    early.noteAnswer('self', [], true);
    assert.equal(reviewSessionPrivacy(early, [], self, early.currentSession?.host ?? null, 'four'), 'unlisted');
});
