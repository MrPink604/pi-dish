// Generated test/tool from test/browser/transcript.spec.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
const fixtures_js_1 = require("./fixtures.js");
async function setup(page, fleet) {
    await fleet.select(fleet.self);
    await page.evaluate(({ self, peer }) => {
        window.transcriptReplies = [];
        window.transcriptHosts = { [self.hostId]: { base: self.base }, [peer.hostId]: { base: peer.base } };
        window.ownedTranscript = PiDishBrowser.createTranscript({ document, sessionState: fixtureApp.features.sessionState,
            request: (host, path, init) => new Promise(resolve => window.transcriptReplies.push({ host, path, init, resolve })), host: id => id ? window.transcriptHosts[id] ?? null : null,
            renderMessage: value => fixtureApp.features.messageRenderer.message(value), finalize: (root, options) => fixtureApp.ports.transcriptController.finalize(root, options), closeSearch() { }, cancelStreaming() { },
            mood: (description, face) => fixtureApp.features.moodController.set(description, face), updateMood: messages => fixtureApp.features.moodController.fromMessages(messages), pinned: () => false, scroll() { }, jump() { }, consumeEcho() { },
        });
    }, { self: { hostId: fleet.self.hostId, base: fleet.self.base }, peer: { hostId: fleet.peer.hostId, base: fleet.peer.base } });
}
const baseline = { messages: [{ role: 'user', index: 10, content: 'baseline' }], firstIndex: 10, lastIndex: 10, totalMessages: 11, hasMore: true };
async function reply(page, index, data, status = 200) { await page.evaluate(({ index, data, status }) => fixtureElement(window.transcriptReplies[index], `transcript reply ${index}`).resolve(new Response(JSON.stringify(data), { status })), { index, data, status }); }
async function initial(page) { await page.evaluate(() => { window.transcriptLoad = window.ownedTranscript.load(); }); await reply(page, 0, baseline); await page.evaluate(() => window.transcriptLoad); }
(0, fixtures_js_1.test)('phone header keeps the live name and model on an empty transcript and a delayed after page', async ({ page, fleet }) => {
    await setup(page, fleet);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
        window.fixtureSessionListPatch(fixtureCurrentSession().id, { isActive: true, name: 'Image retries', model: 'test/fake-model' });
        window.transcriptLoad = window.ownedTranscript.load();
    });
    const empty = { messages: [], totalMessages: 0, firstIndex: null, lastIndex: null, hasMore: false };
    await reply(page, 0, { ...empty, session: { isActive: true, name: null, model: 'unknown' } });
    await page.evaluate(() => window.transcriptLoad);
    await (0, fixtures_js_1.expect)(page.locator('#sessionName')).toHaveText('Image retries');
    await (0, fixtures_js_1.expect)(page.locator('#sessionModel')).toContainText('fake-model');
    await page.evaluate(() => { window.transcriptLoad = window.ownedTranscript.load(); });
    await reply(page, 1, baseline);
    await page.evaluate(() => window.transcriptLoad);
    await page.evaluate(() => {
        window.oldCatchup = window.ownedTranscript.catchup();
        fixtureApp.features.sessionState.patchSession(fixtureCurrentSession().id, { name: 'Renamed', model: 'test/other-model' });
    });
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.transcriptReplies[2]?.path)).toContain('after=10');
    await reply(page, 2, { ...empty, totalMessages: 11, session: { isActive: true, name: 'Image retries', model: 'test/fake-model', contextPercent: 42 } });
    await page.evaluate(() => window.oldCatchup);
    await (0, fixtures_js_1.expect)(page.locator('#sessionName')).toHaveText('Renamed');
    await (0, fixtures_js_1.expect)(page.locator('#sessionModel')).toContainText('other-model');
    await (0, fixtures_js_1.expect)(page.locator('#sessionContext')).toHaveText('42%');
});
(0, fixtures_js_1.test)('overlapping tail loads on one selection keep only the newest response', async ({ page, fleet }) => {
    await setup(page, fleet);
    await page.evaluate(() => { window.oldTail = window.ownedTranscript.load(); window.newTail = window.ownedTranscript.load(); });
    await reply(page, 1, { ...baseline, messages: [{ role: 'user', index: 10, content: 'new tail' }] });
    await page.evaluate(() => window.newTail);
    await reply(page, 0, { ...baseline, messages: [{ role: 'user', index: 10, content: 'old tail' }] });
    await page.evaluate(() => window.oldTail);
    await (0, fixtures_js_1.expect)(page.locator('#messages')).toContainText('new tail');
    await (0, fixtures_js_1.expect)(page.locator('#messages')).not.toContainText('old tail');
});
(0, fixtures_js_1.test)('a second older-page request joins the page already loading', async ({ page, fleet }) => {
    await setup(page, fleet);
    await initial(page);
    await page.evaluate(() => {
        window.firstPage = window.ownedTranscript.loadOlder();
        window.joinedPage = window.ownedTranscript.loadOlder();
        window.joinedSettled = false;
        void window.joinedPage.then(() => { window.joinedSettled = true; });
    });
    // The join must not issue a second page request, and must not report a
    // completed page while that request is still open.
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.transcriptReplies.length)).toBe(2);
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.joinedSettled)).toBe(false);
    await reply(page, 1, { messages: [{ role: 'user', index: 5, content: 'joined older page' }], firstIndex: 5, hasMore: false });
    await page.evaluate(() => Promise.all([window.firstPage, window.joinedPage]));
    (0, fixtures_js_1.expect)(await page.evaluate(() => ({ settled: window.joinedSettled, oldest: window.ownedTranscript.oldestIndex, loading: window.ownedTranscript.loadingOlder }))).toEqual({ settled: true, oldest: 5, loading: false });
    await (0, fixtures_js_1.expect)(page.locator('#messages')).toContainText('joined older page');
});
(0, fixtures_js_1.test)('an old older-page finalizer cannot release the replacement transcript paging request', async ({ page, fleet }) => {
    await setup(page, fleet);
    await initial(page);
    await page.evaluate(() => { window.oldPage = window.ownedTranscript.loadOlder(); window.newTail = window.ownedTranscript.load(); });
    await reply(page, 2, baseline);
    await page.evaluate(() => window.newTail);
    await page.evaluate(() => { window.newPage = window.ownedTranscript.loadOlder(); });
    await reply(page, 1, { messages: [], hasMore: false });
    await page.evaluate(() => window.oldPage);
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.ownedTranscript.loadingOlder)).toBe(true);
    await reply(page, 3, { messages: [{ role: 'user', index: 5, content: 'older page' }], firstIndex: 5, hasMore: false });
    await page.evaluate(() => window.newPage);
    (0, fixtures_js_1.expect)(await page.evaluate(() => ({ loading: window.ownedTranscript.loadingOlder, oldest: window.ownedTranscript.oldestIndex }))).toEqual({ loading: false, oldest: 5 });
});
(0, fixtures_js_1.test)('out-of-order catchup cannot regress the cursor or blank the retained final answer', async ({ page, fleet }) => {
    await setup(page, fleet);
    await initial(page);
    await page.evaluate(() => { fixtureElement(document.getElementById('messages'), "document.getElementById('messages')").insertAdjacentHTML('beforeend', fixtureApp.features.messageRenderer.assistant({ role: 'assistant', content: 'retained answer' }, '')); window.oldCatchup = window.ownedTranscript.catchup(); window.newCatchup = window.ownedTranscript.catchup(); });
    await reply(page, 2, { messages: [{ role: 'toolResult', index: 11, content: 'tool done' }], lastIndex: 11, totalMessages: 12 });
    await page.evaluate(() => window.newCatchup);
    await reply(page, 1, { messages: [{ role: 'assistant', index: 9, content: 'old answer' }], lastIndex: 9, totalMessages: 10 });
    await page.evaluate(() => window.oldCatchup);
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.ownedTranscript.lastIndex)).toBe(11);
    await (0, fixtures_js_1.expect)(page.locator('#messages')).toContainText('retained answer');
    await (0, fixtures_js_1.expect)(page.locator('#messages')).not.toContainText('old answer');
    await page.evaluate(() => { window.finalCatchup = window.ownedTranscript.catchup(); });
    await reply(page, 3, { messages: [{ role: 'assistant', index: 12, content: 'authoritative answer' }], lastIndex: 12, totalMessages: 13 });
    await page.evaluate(() => window.finalCatchup);
    await (0, fixtures_js_1.expect)(page.locator('#messages')).not.toContainText('retained answer');
    await (0, fixtures_js_1.expect)(page.locator('#messages')).toContainText('authoritative answer');
});
(0, fixtures_js_1.test)('a mid-turn wake catchup keeps replayed tools and the new streaming answer after missed history', async ({ page, fleet }) => {
    await setup(page, fleet);
    await initial(page);
    await page.evaluate(() => {
        window.newCatchup = window.ownedTranscript.catchup(undefined, true);
        fixtureApp.features.liveToolsController.append({ toolCallId: 'wake-read', toolName: 'read', args: { path: 'notes' } });
        fixtureApp.features.streamingRenderer.render({ role: 'assistant', content: [{ type: 'text', text: 'still writing' }] });
    });
    await reply(page, 1, { messages: [{ role: 'assistant', index: 11, content: 'finished while asleep' }], lastIndex: 11 });
    await page.evaluate(() => window.newCatchup);
    await (0, fixtures_js_1.expect)(page.locator('#messages [data-msg-index="11"] ~ [data-tool-call-id="wake-read"]')).toBeVisible();
    await (0, fixtures_js_1.expect)(page.locator('#messages [data-msg-index="11"] ~ [data-streaming="true"]')).toContainText('still writing');
});
(0, fixtures_js_1.test)('cached DOM keeps host identity, node state and endpoint ownership', async ({ page, fleet }) => {
    await setup(page, fleet);
    await initial(page);
    const result = await page.evaluate(({ id, self, peer }) => {
        const root = fixtureElement(document.getElementById('messages'), '#messages');
        const node = fixtureElement(root.querySelector('[data-msg-index]'), 'message node');
        node.dataset.retained = 'yes';
        window.ownedTranscript.stash();
        fixtureApp.features.sessionState.advanceSelection();
        fixtureApp.features.sessionState.setCurrentSession(id, peer);
        const wrongHost = window.ownedTranscript.restore(id);
        fixtureApp.features.sessionState.advanceSelection();
        fixtureApp.features.sessionState.setCurrentSession(id, self);
        const restored = window.ownedTranscript.restore(id), same = root.querySelector('[data-msg-index]') === node;
        window.ownedTranscript.stash();
        fixtureElement(window.transcriptHosts[self], 'self transcript host').base += '/changed';
        const wrongEndpoint = window.ownedTranscript.restore(id);
        return { wrongHost, restored, same, wrongEndpoint };
    }, { id: fixtures_js_1.ROOT, self: fleet.self.hostId, peer: fleet.peer.hostId });
    (0, fixtures_js_1.expect)(result).toEqual({ wrongHost: false, restored: true, same: true, wrongEndpoint: false });
});
(0, fixtures_js_1.test)('retained cache trims old messages and enforces session and age limits', async ({ page, fleet }) => {
    void fleet;
    const result = await page.evaluate(() => {
        const cache = PiDishBrowser.createTranscriptCache(document), root = document.createElement('div');
        root.innerHTML = Array.from({ length: 350 }, (_, index) => `<div data-msg-index="${index}">${index}</div>`).join('');
        cache.stash('self many', '', { oldestIndex: 0, lastIndex: 349, hasOlder: false, total: 350 }, root);
        const restored = cache.restore('self many', '', root);
        if (restored === null)
            throw new Error('Missing restored');
        const trimmed = { count: root.children.length, first: restored.oldestIndex, more: restored.hasOlder };
        for (let i = 0; i < 6; i++) {
            root.innerHTML = '<div data-msg-index="0">x</div>';
            cache.stash('self ' + i, '', { oldestIndex: 0, lastIndex: 0, hasOlder: false, total: 1 }, root);
        }
        const evicted = !cache.restore('self 0', '', root), count = cache.size, now = Date.now;
        let expired;
        try {
            Date.now = () => now() + 16 * 60 * 1000;
            expired = !cache.restore('self 5', '', root);
        }
        finally {
            Date.now = now;
        }
        return { trimmed, evicted, count, expired };
    });
    (0, fixtures_js_1.expect)(result).toEqual({ trimmed: { count: 300, first: 50, more: true }, evicted: true, count: 5, expired: true });
});
(0, fixtures_js_1.test)('replaced paging buttons and disposed requests cannot mutate the current transcript', async ({ page, fleet }) => {
    await setup(page, fleet);
    await initial(page);
    await page.evaluate(() => { window.oldPagingButton = document.querySelector('.load-older-btn'); window.newTail = window.ownedTranscript.load(); });
    await reply(page, 1, baseline);
    await page.evaluate(() => window.newTail);
    await page.evaluate(() => fixtureElement(window.oldPagingButton, 'old paging button').click());
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.transcriptReplies.length)).toBe(2);
    await page.evaluate(() => { window.retiredTail = window.ownedTranscript.load(); window.ownedTranscript.dispose(); fixtureElement(document.getElementById('messages'), "document.getElementById('messages')").textContent = 'after disposal'; });
    await reply(page, 2, baseline);
    await page.evaluate(() => window.retiredTail);
    await (0, fixtures_js_1.expect)(page.locator('#messages')).toHaveText('after disposal');
});
(0, fixtures_js_1.test)('transcript HTTP failures render literal text and leave paging unavailable', async ({ page, fleet }) => {
    await setup(page, fleet);
    await page.evaluate(() => { window.failedTail = window.ownedTranscript.load(); });
    await reply(page, 0, { error: '<img src=x onerror=alert(1)>' }, 500);
    await page.evaluate(() => window.failedTail);
    await (0, fixtures_js_1.expect)(page.locator('#messages .error')).toContainText('<img');
    await (0, fixtures_js_1.expect)(page.locator('#messages img')).toHaveCount(0);
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.ownedTranscript.hasOlder)).toBe(false);
});
(0, fixtures_js_1.test)('loaded empty assistant rows never become gaps or visible thinking groups', async ({ page, fleet }) => {
    await setup(page, fleet);
    const messages = Array.from({ length: 74 }, (_, index) => {
        if (index === 0 || index === 73)
            return { index, role: 'toolResult', toolName: 'bash', content: `result ${index}` };
        if (index === 45)
            return { index, role: 'custom', customType: 'async-result', content: '', details: { jobs: [{ jobId: 'completed' }] } };
        return { index, role: 'assistant', content: [] };
    });
    await page.evaluate(() => { window.transcriptLoad = window.ownedTranscript.load(); });
    await reply(page, 0, { messages: messages.slice(50), firstIndex: 50, lastIndex: 73, totalMessages: 74, hasMore: true });
    await page.evaluate(() => window.transcriptLoad);
    await page.evaluate(() => { window.oldPage = window.ownedTranscript.loadOlder(); });
    await reply(page, 1, { messages: messages.slice(0, 50), firstIndex: 0, lastIndex: 49, totalMessages: 74, hasMore: false });
    await page.evaluate(() => window.oldPage);
    await (0, fixtures_js_1.expect)(page.locator('#messages .transcript-gap')).toHaveCount(0);
    const restored = await page.evaluate(id => {
        window.ownedTranscript.stash();
        return window.ownedTranscript.restore(id);
    }, fixtures_js_1.ROOT);
    (0, fixtures_js_1.expect)(restored).toBe(true);
    await (0, fixtures_js_1.expect)(page.locator('#messages .transcript-gap')).toHaveCount(0);
    await (0, fixtures_js_1.expect)(page.locator('#messages > details.tool-group')).toHaveCount(2);
    await (0, fixtures_js_1.expect)(page.locator('#messages .tool-group-label')).toHaveText(['1 tool use', '1 tool use']);
    await page.locator('#messages > details.tool-group > summary').first().click();
    await (0, fixtures_js_1.expect)(page.locator('#messages [data-msg-index="0"]')).toBeVisible();
    await (0, fixtures_js_1.expect)(page.locator('#messages [data-msg-index="1"]')).toBeHidden();
    await (0, fixtures_js_1.expect)(page.locator('#messages .message.assistant')).toHaveCount(0);
    await page.evaluate(() => { window.newCatchup = window.ownedTranscript.catchup(); });
    await reply(page, 2, { messages: [
            { index: 74, role: 'assistant', content: [] },
            { index: 75, role: 'user', content: 'next prompt' },
            { index: 76, role: 'assistant', content: [] },
            { index: 77, role: 'user', content: 'another prompt' },
        ], firstIndex: 74, lastIndex: 77, totalMessages: 78 });
    await page.evaluate(() => window.newCatchup);
    await page.evaluate(id => { window.ownedTranscript.stash(); window.ownedTranscript.restore(id); }, fixtures_js_1.ROOT);
    await (0, fixtures_js_1.expect)(page.locator('#messages .transcript-gap')).toHaveCount(0);
    await (0, fixtures_js_1.expect)(page.locator('#messages > details.tool-group')).toHaveCount(2);
    await (0, fixtures_js_1.expect)(page.locator('#messages [data-msg-index="75"]')).toHaveText(/next prompt/);
    await (0, fixtures_js_1.expect)(page.locator('#messages [data-msg-index="77"]')).toHaveText(/another prompt/);
    (0, fixtures_js_1.expect)(await page.evaluate(() => ({
        indices: Array.from(document.querySelectorAll('#messages [data-msg-index]'), node => Number(node.dataset.msgIndex)),
        oldest: window.ownedTranscript.oldestIndex, last: window.ownedTranscript.lastIndex,
    }))).toEqual({ indices: Array.from({ length: 78 }, (_, index) => index), oldest: 0, last: 77 });
});
(0, fixtures_js_1.test)('deep windows preserve gaps, grouped nodes and the live cursor across host-qualified restoration', async ({ page, fleet }) => {
    await fleet.select(fleet.self);
    const result = await page.evaluate(async ({ id, self, peer }) => {
        const requests = [], root = fixtureElement(document.getElementById('messages'), 'messages');
        const waitForMessage = (index) => new Promise(resolve => {
            const observer = new MutationObserver(() => {
                if (root.querySelector(`[data-msg-index="${index}"]`)) {
                    observer.disconnect();
                    resolve();
                }
            });
            observer.observe(root, { childList: true, subtree: true });
        });
        let live = false;
        const transcript = PiDishBrowser.createTranscript({ ...fixtureApp.ports.transcriptController, scroll() { }, jump() { },
            request: async (_host, path) => {
                requests.push(path);
                const query = new URL(path, location.origin).searchParams, after = query.get('after');
                const end = after == null ? Number(query.get('before') || 20000) : 20001;
                const start = after == null ? Math.max(0, end - 50) : Number(after) + 1;
                return new Response(JSON.stringify({
                    messages: Array.from({ length: Math.max(0, end - start) }, (_, offset) => ({ index: start + offset,
                        role: start + offset === 10 || start + offset === 19950 ? 'toolResult' : 'user', content: `message ${start + offset}` })),
                    firstIndex: start, lastIndex: end - 1, totalMessages: live ? 20001 : 20000, hasMore: start > 0,
                }));
            },
        });
        try {
            await transcript.load();
            const tail = fixtureElement(root.querySelector('[data-msg-index="19999"]'), 'retained tail');
            await transcript.ensureMessage(10, () => true);
            const hit = fixtureElement(root.querySelector('[data-msg-index="10"]'), 'deep hit');
            const group = fixtureDetails(hit.closest('details.tool-group'), 'hit group');
            group.open = true;
            const deep = { requests: requests.length - 1, mounted: root.querySelectorAll('[data-msg-index]').length,
                oldest: transcript.oldestIndex, last: transcript.lastIndex, gap: root.querySelector('.transcript-gap span')?.textContent };
            transcript.retire();
            transcript.stash();
            fixtureApp.features.sessionState.advanceSelection();
            fixtureApp.features.sessionState.setCurrentSession(id, peer);
            const wrongHost = transcript.restore(id);
            fixtureApp.features.sessionState.advanceSelection();
            fixtureApp.features.sessionState.setCurrentSession(id, self);
            const restored = transcript.restore(id);
            live = true;
            await transcript.catchup();
            const retained = { wrongHost, restored, hit: root.querySelector('[data-msg-index="10"]') === hit,
                group: root.querySelector('[data-msg-index="10"]')?.closest('details.tool-group') === group, open: group.open,
                tail: root.querySelector('[data-msg-index="19999"]') === tail, last: transcript.lastIndex, catchup: requests.at(-1) };
            const newerLoaded = waitForMessage(99);
            fixtureElement(root.querySelector('.transcript-gap [data-direction="newer"]'), 'newer gap control').click();
            await newerLoaded;
            const newer = { first: !!root.querySelector('[data-msg-index="50"]'), last: !!root.querySelector('[data-msg-index="99"]') };
            const olderLoaded = waitForMessage(19900);
            fixtureElement(root.querySelector('.transcript-gap [data-direction="older"]'), 'older gap control').click();
            await olderLoaded;
            const indices = Array.from(root.querySelectorAll('[data-msg-index]'), node => Number(node.dataset.msgIndex));
            return { deep, retained, newer, older: !!root.querySelector('[data-msg-index="19900"]'),
                sortedUnique: indices.every((index, i) => i === 0 || index > indices[i - 1]), last: transcript.lastIndex };
        }
        finally {
            transcript.dispose();
        }
    }, { id: fixtures_js_1.ROOT, self: fleet.self.hostId, peer: fleet.peer.hostId });
    (0, fixtures_js_1.expect)(result.deep).toEqual({ requests: 1, mounted: 100, oldest: 0, last: 19999, gap: '19900 messages not loaded' });
    (0, fixtures_js_1.expect)(result.retained).toEqual({ wrongHost: false, restored: true, hit: true, group: true, open: true, tail: true, last: 20000,
        catchup: fixtures_js_1.expect.stringContaining(`/api/sessions/${fixtures_js_1.ROOT}/messages?after=19999&`) });
    (0, fixtures_js_1.expect)(result.newer).toEqual({ first: true, last: true });
    (0, fixtures_js_1.expect)(result.older).toBe(true);
    (0, fixtures_js_1.expect)(result.sortedUnique).toBe(true);
    (0, fixtures_js_1.expect)(result.last).toBe(20000);
});
(0, fixtures_js_1.test)('an older page racing a targeted window remains chronological and deduplicates overlap', async ({ page, fleet }) => {
    await setup(page, fleet);
    await page.evaluate(() => { window.transcriptLoad = window.ownedTranscript.load(); });
    await reply(page, 0, { messages: [{ index: 100, role: 'user', content: 'tail' }], firstIndex: 100, lastIndex: 100, totalMessages: 101, hasMore: true });
    await page.evaluate(() => window.transcriptLoad);
    await page.evaluate(() => { window.oldPage = window.ownedTranscript.loadOlder(); window.newPage = window.ownedTranscript.ensureMessage(10, () => true); });
    await reply(page, 2, { messages: Array.from({ length: 50 }, (_, index) => ({ index, role: 'user', content: `hit context ${index}` })), firstIndex: 0, lastIndex: 49 });
    await page.evaluate(() => window.newPage);
    await page.evaluate(() => { window.newPage = window.ownedTranscript.ensureMessage(75, () => true); });
    await reply(page, 3, { messages: Array.from({ length: 50 }, (_, offset) => ({ index: offset + 51, role: 'user', content: `overlap ${offset + 51}` })), firstIndex: 51, lastIndex: 100 });
    await page.evaluate(() => window.newPage);
    await reply(page, 1, { messages: Array.from({ length: 50 }, (_, offset) => ({ index: offset + 50, role: 'user', content: `older ${offset + 50}` })), firstIndex: 50, lastIndex: 99, hasMore: true });
    await page.evaluate(() => window.oldPage);
    (0, fixtures_js_1.expect)(await page.evaluate(() => ({
        indices: Array.from(document.querySelectorAll('#messages [data-msg-index]'), node => Number(node.dataset.msgIndex)),
        oldest: window.ownedTranscript.oldestIndex, last: window.ownedTranscript.lastIndex,
    }))).toEqual({ indices: Array.from({ length: 101 }, (_, index) => index), oldest: 0, last: 100 });
});
(0, fixtures_js_1.test)('live catchup fills a search window ahead of the live cursor without reordering or duplicating messages', async ({ page, fleet }) => {
    await setup(page, fleet);
    await page.evaluate(() => { window.transcriptLoad = window.ownedTranscript.load(); });
    await reply(page, 0, { messages: [{ index: 100, role: 'user', content: 'tail' }], firstIndex: 100, lastIndex: 100, totalMessages: 101, hasMore: true });
    await page.evaluate(() => window.transcriptLoad);
    await page.evaluate(() => { window.newPage = window.ownedTranscript.ensureMessage(200, () => true); });
    const hit = { index: 200, role: 'assistant', content: 'already mounted answer' };
    await reply(page, 1, { messages: [...Array.from({ length: 49 }, (_, offset) => ({ index: offset + 151, role: 'user', content: `new hit context ${offset + 151}` })), hit], firstIndex: 151, lastIndex: 200, totalMessages: 211 });
    await page.evaluate(() => window.newPage);
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.ownedTranscript.lastIndex)).toBe(100);
    const offset = await page.evaluate(() => {
        const root = fixtureElement(document.getElementById('messages'), 'messages');
        // Filling the gap replaces one bar above the reader with 50 messages.
        root.style.overflowAnchor = 'none';
        const reader = fixtureElement(root.querySelector('[data-msg-index="161"]'), 'reader');
        root.scrollTop += reader.getBoundingClientRect().top - root.getBoundingClientRect().top + 5;
        root.insertAdjacentHTML('beforeend', fixtureApp.features.messageRenderer.assistant({ role: 'assistant', content: 'still awaiting persistence' }, ''));
        window.newCatchup = window.ownedTranscript.catchup();
        return reader.getBoundingClientRect().top;
    });
    (0, fixtures_js_1.expect)(await page.evaluate(() => fixtureElement(window.transcriptReplies[2], 'live catchup').path)).toContain(`/api/sessions/${fixtures_js_1.ROOT}/messages?after=100&`);
    await reply(page, 2, { messages: Array.from({ length: 110 }, (_, offset) => offset + 101 === hit.index ? hit : { index: offset + 101, role: 'user', content: `live output ${offset + 101}` }), firstIndex: 101, lastIndex: 210, totalMessages: 211 });
    await page.evaluate(() => window.newCatchup);
    const current = await page.locator('#messages [data-msg-index="161"]').evaluate(el => el.getBoundingClientRect().top);
    (0, fixtures_js_1.expect)(Math.abs(current - offset)).toBeLessThan(2);
    await (0, fixtures_js_1.expect)(page.locator('#messages .message.assistant:not([data-msg-index])')).toContainText('still awaiting persistence');
    (0, fixtures_js_1.expect)(await page.evaluate(() => ({
        indices: Array.from(document.querySelectorAll('#messages [data-msg-index]'), node => Number(node.dataset.msgIndex)),
        last: window.ownedTranscript.lastIndex, gaps: document.querySelectorAll('#messages .transcript-gap').length,
    }))).toEqual({ indices: Array.from({ length: 111 }, (_, index) => index + 100), last: 210, gaps: 0 });
});
(0, fixtures_js_1.test)('filling a sparse tool gap merges groups without replacing retained details or their open state', async ({ page, fleet }) => {
    await fleet.select(fleet.self);
    const result = await page.evaluate(async () => {
        const root = fixtureElement(document.getElementById('messages'), 'messages');
        const transcript = PiDishBrowser.createTranscript({ ...fixtureApp.ports.transcriptController, scroll() { }, jump() { },
            request: async (_host, path) => {
                const end = Number(new URL(path, location.origin).searchParams.get('before') || 120), start = Math.max(0, end - 50);
                return new Response(JSON.stringify({ messages: Array.from({ length: end - start }, (_, offset) => ({
                        index: start + offset, role: 'toolResult', toolName: 'read', content: `tool result ${start + offset}`,
                    })), firstIndex: start, lastIndex: end - 1, totalMessages: 120, hasMore: start > 0 }));
            },
        });
        try {
            await transcript.load();
            const tail = fixtureDetails(root.querySelector('details.tool-group'), 'tail group');
            await transcript.ensureMessage(10, () => true);
            const hit = fixtureElement(root.querySelector('[data-msg-index="10"]'), 'tool hit');
            fixtureDetails(hit.closest('details.tool-group'), 'hit group').open = true;
            const before = root.querySelectorAll(':scope > details.tool-group').length;
            const filled = new Promise(resolve => {
                const observer = new MutationObserver(() => {
                    if (!root.querySelector('.transcript-gap')) {
                        observer.disconnect();
                        resolve();
                    }
                });
                observer.observe(root, { childList: true, subtree: true });
            });
            fixtureElement(root.querySelector('.transcript-gap [data-direction="newer"]'), 'gap control').click();
            await filled;
            return { before, groups: root.querySelectorAll(':scope > details.tool-group').length, gaps: root.querySelectorAll('.transcript-gap').length,
                sameTail: root.querySelector('details.tool-group') === tail, sameHit: root.querySelector('[data-msg-index="10"]') === hit,
                open: tail.open, indices: Array.from(root.querySelectorAll('[data-msg-index]'), node => Number(node.dataset.msgIndex)) };
        }
        finally {
            transcript.dispose();
        }
    });
    (0, fixtures_js_1.expect)(result).toEqual({ before: 2, groups: 1, gaps: 0, sameTail: true, sameHit: true, open: true,
        indices: Array.from({ length: 120 }, (_, index) => index) });
});
(0, fixtures_js_1.test)('repeated older pages stay bounded and evicted messages remain reachable', async ({ page, fleet }) => {
    await fleet.select(fleet.self);
    const result = await page.evaluate(async () => {
        const root = fixtureElement(document.getElementById('messages'), 'messages');
        const transcript = PiDishBrowser.createTranscript({ ...fixtureApp.ports.transcriptController, scroll() { }, jump() { },
            request: async (_host, path) => {
                const end = Number(new URL(path, location.origin).searchParams.get('before') || 900), start = Math.max(0, end - 50);
                return new Response(JSON.stringify({ messages: Array.from({ length: Math.max(0, end - start) }, (_, offset) => ({
                        index: start + offset, role: 'user', content: `message ${start + offset}`
                    })),
                    firstIndex: start, lastIndex: end - 1, totalMessages: 900, hasMore: start > 0 }));
            },
        });
        const mounted = () => root.querySelectorAll('[data-msg-index]').length;
        const indices = () => Array.from(root.querySelectorAll('[data-msg-index]'), node => Number(node.dataset.msgIndex));
        try {
            await transcript.load();
            const initialMounted = mounted(), initialOldest = transcript.oldestIndex ?? -1;
            let peak = initialMounted;
            for (let i = 0; i < 9; i++) {
                await transcript.loadOlder();
                peak = Math.max(peak, mounted());
            }
            const bounded = { mounted: mounted(), oldest: transcript.oldestIndex ?? -1, gaps: root.querySelectorAll('.transcript-gap').length,
                sorted: indices().every((index, i, all) => i === 0 || index > all[i - 1]) };
            // A message bounded out of the middle is re-fetched by index, not lost.
            await transcript.ensureMessage(700, () => true);
            return { initialMounted, initialOldest, peak, bounded, reloaded: !!root.querySelector('[data-msg-index="700"]'), reloadMounted: mounted() };
        }
        finally {
            transcript.dispose();
        }
    });
    (0, fixtures_js_1.expect)(result.initialMounted).toBe(50);
    (0, fixtures_js_1.expect)(result.initialOldest).toBe(850);
    (0, fixtures_js_1.expect)(result.peak).toBeLessThanOrEqual(300);
    (0, fixtures_js_1.expect)(result.bounded.mounted).toBeLessThanOrEqual(300);
    (0, fixtures_js_1.expect)(result.bounded.oldest).toBeLessThan(result.initialOldest);
    (0, fixtures_js_1.expect)(result.bounded.sorted).toBe(true);
    (0, fixtures_js_1.expect)(result.bounded.gaps).toBeLessThanOrEqual(1);
    (0, fixtures_js_1.expect)(result.reloaded).toBe(true);
    (0, fixtures_js_1.expect)(result.reloadMounted).toBeLessThanOrEqual(300);
});
(0, fixtures_js_1.test)('phone catch-up gets only the retained peer tail, reconciles the gap and pages both edges', async ({ page, fleet }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const file = (0, node_path_1.join)(fleet.peer.home, '.pi/agent/sessions/project', `${fixtures_js_1.ROOT}.jsonl`);
    const append = (first, count) => (0, node_fs_1.appendFileSync)(file, Array.from({ length: count }, (_, offset) => {
        const index = first + offset;
        const message = index === 330 ? { role: 'user', content: [{ type: 'text', text: 'my prompt' }, { type: 'image', data: 'AAAA' }] }
            : index === 500 ? { role: 'assistant', content: [{ type: 'toolCall', name: 'set_mood', arguments: { label: 'Focused', mood: ':)' } }] }
                : { role: 'assistant', content: `**Update ${index}**` };
        return JSON.stringify({ type: 'message', id: `row-${index}`, message }) + '\n';
    }).join(''));
    append(1, 73);
    await fleet.select(fleet.peer);
    const pending = await page.evaluate(() => {
        const root = fixtureElement(document.getElementById('messages'), 'messages');
        root.scrollTop = 800;
        return fixtureApp.features.promptDelivery.add(sessionRefKey(fixtureCurrentSession()), 'my prompt', null);
    });
    append(74, 1000);
    const response = page.waitForResponse(r => r.url().startsWith(`${fleet.peer.base}/api/sessions/${fixtures_js_1.ROOT}/messages?after=73`));
    const result = await page.evaluate(async (pending) => {
        const root = fixtureElement(document.getElementById('messages'), 'messages');
        const indexed = () => Array.from(root.querySelectorAll('[data-msg-index]'));
        const reader = fixtureElement(indexed().find(el => el.getBoundingClientRect().bottom > root.getBoundingClientRect().top), 'reader');
        const offset = reader.getBoundingClientRect().top;
        await fixtureApp.features.transcriptController.catchup();
        return { anchored: reader.isConnected && Math.abs(reader.getBoundingClientRect().top - offset) < 2,
            pending: fixtureApp.features.promptDelivery.has(pending), last: fixtureApp.features.transcriptController.lastIndex,
            mood: document.getElementById('moodIndicator')?.textContent, count: indexed().length };
    }, pending);
    const wire = await (await response).json();
    (0, fixtures_js_1.expect)(wire.messages).toHaveLength(250);
    (0, fixtures_js_1.expect)(wire.firstIndex).toBe(824);
    (0, fixtures_js_1.expect)(result).toEqual({ anchored: true, pending: false, last: 1073, mood: 'focused :)', count: 300 });
    await (0, fixtures_js_1.expect)(page.locator('.transcript-gap span')).toHaveText('750 messages not loaded');
    await page.locator('.transcript-gap [data-direction="newer"]').click();
    await (0, fixtures_js_1.expect)(page.locator('[data-msg-index="74"]')).toContainText('Update 74');
    const older = page.locator('.transcript-gap [data-direction="older"]').last();
    const target = Number(await older.getAttribute('data-before')) - 1;
    await older.click();
    await (0, fixtures_js_1.expect)(page.locator(`[data-msg-index="${target}"]`)).toContainText(`Update ${target}`);
    append(1074, 1);
    await page.evaluate(() => fixtureApp.features.transcriptController.catchup());
    await (0, fixtures_js_1.expect)(page.locator('[data-msg-index="1074"]')).toContainText('Update 1074');
    (0, fixtures_js_1.expect)(await page.evaluate(() => fixtureApp.features.transcriptController.lastIndex)).toBe(1074);
});
(0, fixtures_js_1.test)('a delayed catch-up preserves the next turn, then replaces it with the persisted answer', async ({ page, fleet }) => {
    await setup(page, fleet);
    await initial(page);
    await page.evaluate(() => {
        window.oldCatchup = window.ownedTranscript.catchup();
        fixtureApp.features.liveToolsController.append({ toolCallId: 'next-read', toolName: 'read', args: { path: 'notes' } });
        fixtureApp.features.streamingRenderer.render({ role: 'assistant', content: 'writing the next answer' });
    });
    await reply(page, 1, { messages: [{ index: 11, role: 'assistant', content: 'previous' }], lastIndex: 11 });
    await page.evaluate(() => window.oldCatchup);
    await (0, fixtures_js_1.expect)(page.locator('[data-msg-index="11"] ~ [data-tool-call-id="next-read"]')).toBeVisible();
    await (0, fixtures_js_1.expect)(page.locator('[data-msg-index="11"] ~ [data-streaming="true"]')).toContainText('writing the next answer');
    await page.evaluate(() => { window.newCatchup = window.ownedTranscript.catchup(); });
    await reply(page, 2, { messages: [{ index: 12, role: 'assistant', content: 'final answer' }], lastIndex: 12 });
    await page.evaluate(() => window.newCatchup);
    await (0, fixtures_js_1.expect)(page.locator('#messages [data-streaming], #messages .live-tool-panel')).toHaveCount(0);
    await (0, fixtures_js_1.expect)(page.locator('[data-msg-index="12"]')).toContainText('final answer');
});
(0, fixtures_js_1.test)('a prompt arriving during catch-up does not keep completed tool panels alive', async ({ page, fleet }) => {
    await setup(page, fleet);
    await initial(page);
    await page.evaluate(() => {
        fixtureApp.features.liveToolsController.append({ toolCallId: 'old-read', toolName: 'read', args: { path: 'notes' } });
        window.newCatchup = window.ownedTranscript.catchup();
        const root = fixtureElement(document.getElementById('messages'), 'messages');
        root.insertAdjacentHTML('beforeend', fixtureApp.features.messageRenderer.user({ role: 'user', content: 'next prompt' }, ''));
    });
    await (0, fixtures_js_1.expect)(page.locator('#messages .live-tool-panel')).toHaveCount(1);
    await reply(page, 1, { messages: [{ index: 11, role: 'toolResult', content: 'done' }], lastIndex: 11 });
    await page.evaluate(() => window.newCatchup);
    await (0, fixtures_js_1.expect)(page.locator('#messages .live-tool-panel')).toHaveCount(0);
    await (0, fixtures_js_1.expect)(page.locator('#messages .message.user:not([data-msg-index])')).toContainText('next prompt');
});
(0, fixtures_js_1.test)('a rewritten cursor reloads instead of joining different histories', async ({ page, fleet }) => {
    await setup(page, fleet);
    await page.evaluate(() => { window.transcriptLoad = window.ownedTranscript.load(); });
    await reply(page, 0, { ...baseline, messages: [{ ...baseline.messages[0], id: 'original' }] });
    await page.evaluate(() => window.transcriptLoad);
    await page.evaluate(() => { window.oldCatchup = window.ownedTranscript.catchup(); });
    await reply(page, 1, { messages: [], totalMessages: 11, catchup: { afterId: 'replacement' } });
    await fixtures_js_1.expect.poll(() => page.evaluate(() => window.transcriptReplies.length)).toBe(3);
    await reply(page, 2, { ...baseline, messages: [{ index: 10, role: 'user', id: 'replacement', content: 'rewritten' }] });
    await page.evaluate(() => window.oldCatchup);
    await (0, fixtures_js_1.expect)(page.locator('#messages')).toContainText('rewritten');
    await (0, fixtures_js_1.expect)(page.locator('#messages')).not.toContainText('baseline');
});
(0, fixtures_js_1.test)('switching hosts while a catch-up is pending retires its rows and skipped mood', async ({ page, fleet }) => {
    await setup(page, fleet);
    await initial(page);
    await page.evaluate(() => { window.oldCatchup = window.ownedTranscript.catchup(); });
    await fleet.select(fleet.peer);
    await reply(page, 1, { messages: [{ index: 999, role: 'user', content: 'stale tail' }], lastIndex: 999,
        catchup: { skipped: { mood: { description: 'stale', face: '' } } } });
    await page.evaluate(() => window.oldCatchup);
    await (0, fixtures_js_1.expect)(page.locator('#messages')).toContainText('peer root transcript');
    await (0, fixtures_js_1.expect)(page.locator('#messages')).not.toContainText('stale tail');
    await (0, fixtures_js_1.expect)(page.locator('#moodIndicator')).toHaveCount(0);
});
(0, fixtures_js_1.test)('a large live catch-up stays bounded and keeps the tail for a scrolled-away reader', async ({ page, fleet }) => {
    await fleet.select(fleet.self);
    const result = await page.evaluate(async () => {
        const root = fixtureElement(document.getElementById('messages'), 'messages');
        let jumps = 0;
        const rendered = [];
        const transcript = PiDishBrowser.createTranscript({ ...fixtureApp.ports.transcriptController, scroll() { }, jump() { jumps++; }, pinned: () => false,
            renderMessage(message) {
                if (message.index != null && message.index >= 900)
                    rendered.push(message.index);
                return fixtureApp.ports.transcriptController.renderMessage(message);
            },
            request: async (_host, path) => {
                const params = new URL(path, location.origin).searchParams, after = params.get('after');
                if (after != null) {
                    const start = Number(after) + 1;
                    // A pre-tailLimit server returns all rows, regardless of the requested budget.
                    return new Response(JSON.stringify({ messages: Array.from({ length: 1000 }, (_, offset) => {
                            const index = start + offset;
                            if (offset === 40)
                                return { index, role: 'user', content: 'pending prompt' };
                            if (offset === 41)
                                return { index, role: 'assistant', content: [{ type: 'toolCall', name: 'set_mood', arguments: { description: 'Reading' } }] };
                            return { index, role: 'user', content: `live ${index}` };
                        }),
                        firstIndex: start, lastIndex: start + 999, totalMessages: start + 1000 }));
                }
                const end = Number(params.get('before') || 900), start = Math.max(0, end - 50);
                return new Response(JSON.stringify({ messages: Array.from({ length: end - start }, (_, offset) => ({ index: start + offset, role: 'user', content: `message ${start + offset}` })),
                    firstIndex: start, lastIndex: end - 1, totalMessages: 900, hasMore: start > 0 }));
            },
        });
        const mounted = () => root.querySelectorAll('[data-msg-index]').length;
        const indices = () => Array.from(root.querySelectorAll('[data-msg-index]'), node => Number(node.dataset.msgIndex));
        try {
            await transcript.load();
            for (let i = 0; i < 6; i++)
                await transcript.loadOlder();
            root.scrollTop = 0; // the reader left the bottom before live output arrived
            const beforeMounted = mounted();
            const pending = fixtureApp.features.promptDelivery.add(sessionRefKey(fixtureCurrentSession()), 'pending prompt', null);
            await transcript.catchup();
            const bounded = { mounted: mounted(), last: transcript.lastIndex ?? -1, jumps, tail: !!root.querySelector('[data-msg-index="1899"]'),
                pending: fixtureApp.features.promptDelivery.has(pending), mood: document.getElementById('moodIndicator')?.textContent,
                rendered, retained: indices().filter(index => index >= 900),
                sorted: indices().every((index, i, all) => i === 0 || index > all[i - 1]) };
            await transcript.ensureMessage(725, () => true);
            return { beforeMounted, bounded, reloaded: !!root.querySelector('[data-msg-index="725"]'), reloadMounted: mounted() };
        }
        finally {
            transcript.dispose();
        }
    });
    (0, fixtures_js_1.expect)(result.beforeMounted).toBeLessThanOrEqual(300);
    (0, fixtures_js_1.expect)(result.bounded.mounted).toBeLessThanOrEqual(300);
    (0, fixtures_js_1.expect)(result.bounded.last).toBe(1899);
    (0, fixtures_js_1.expect)(result.bounded.pending).toBe(false);
    (0, fixtures_js_1.expect)(result.bounded.mood).toBe('reading');
    (0, fixtures_js_1.expect)(result.bounded.rendered).toEqual(result.bounded.retained);
    (0, fixtures_js_1.expect)(result.bounded.tail).toBe(true);
    (0, fixtures_js_1.expect)(result.bounded.sorted).toBe(true);
    (0, fixtures_js_1.expect)(result.bounded.jumps).toBeGreaterThan(0);
    (0, fixtures_js_1.expect)(result.reloaded).toBe(true);
    (0, fixtures_js_1.expect)(result.reloadMounted).toBeLessThanOrEqual(300);
});
(0, fixtures_js_1.test)('a search hit bounded away reloads, stays protected, and keeps the viewport anchored', async ({ page, fleet }) => {
    await fleet.select(fleet.self);
    const result = await page.evaluate(async () => {
        const root = fixtureElement(document.getElementById('messages'), 'messages');
        const transcript = PiDishBrowser.createTranscript({ ...fixtureApp.ports.transcriptController, scroll() { }, jump() { },
            request: async (_host, path) => {
                const end = Number(new URL(path, location.origin).searchParams.get('before') || 900), start = Math.max(0, end - 50);
                return new Response(JSON.stringify({ messages: Array.from({ length: Math.max(0, end - start) }, (_, offset) => ({
                        index: start + offset, role: 'user', content: `message ${start + offset}`
                    })),
                    firstIndex: start, lastIndex: end - 1, totalMessages: 900, hasMore: start > 0 }));
            },
        });
        const mounted = () => root.querySelectorAll('[data-msg-index]').length;
        const visible = () => Array.from(root.querySelectorAll('[data-msg-index]')).find(node => node.getBoundingClientRect().bottom > root.getBoundingClientRect().top) || null;
        try {
            await transcript.load();
            for (let i = 0; i < 7; i++)
                await transcript.loadOlder();
            await transcript.ensureMessage(700, () => true);
            const hit = fixtureElement(root.querySelector('[data-msg-index="700"]'), 'search hit');
            const anchor = fixtureElement(visible(), 'visible anchor'), offset = anchor.getBoundingClientRect().top;
            await transcript.loadOlder();
            return { present: root.querySelector('[data-msg-index="700"]') === hit,
                anchored: anchor.isConnected && Math.abs(anchor.getBoundingClientRect().top - offset) < 2,
                mounted: mounted(), oldest: transcript.oldestIndex ?? -1,
                sorted: Array.from(root.querySelectorAll('[data-msg-index]'), node => Number(node.dataset.msgIndex)).every((index, i, all) => i === 0 || index > all[i - 1]) };
        }
        finally {
            transcript.dispose();
        }
    });
    (0, fixtures_js_1.expect)(result.present).toBe(true);
    (0, fixtures_js_1.expect)(result.anchored).toBe(true);
    (0, fixtures_js_1.expect)(result.mounted).toBeLessThanOrEqual(300);
    (0, fixtures_js_1.expect)(result.sorted).toBe(true);
});
(0, fixtures_js_1.test)('an oversize tool group cannot defeat the bound and is split at the gap', async ({ page, fleet }) => {
    await fleet.select(fleet.self);
    const before = await page.evaluate(async () => {
        const root = fixtureElement(document.getElementById('messages'), 'messages');
        const transcript = PiDishBrowser.createTranscript({ ...fixtureApp.ports.transcriptController, scroll() { }, jump() { },
            request: async (_host, path) => {
                const end = Number(new URL(path, location.origin).searchParams.get('before') || 900), start = Math.max(0, end - 50);
                return new Response(JSON.stringify({ messages: Array.from({ length: Math.max(0, end - start) }, (_, offset) => ({
                        index: start + offset, role: 'toolResult', toolName: 'read', content: `tool result ${start + offset}`
                    })),
                    firstIndex: start, lastIndex: end - 1, totalMessages: 900, hasMore: start > 0 }));
            },
        });
        await transcript.load();
        for (let i = 0; i < 8; i++)
            await transcript.loadOlder();
        Reflect.set(window, 'disposeBoundedTranscript', () => transcript.dispose());
        const groups = Array.from(root.querySelectorAll(':scope > details.tool-group'));
        const control = fixtureElement(root.querySelector('.transcript-gap [data-direction="newer"]'), 'gap control');
        const target = Number(control.dataset.before) - 1;
        control.click();
        return { mounted: root.querySelectorAll('[data-msg-index]').length, groups: groups.length, gaps: root.querySelectorAll('.transcript-gap').length,
            contiguous: groups.every(group => {
                const ids = Array.from(group.querySelectorAll('[data-msg-index]'), node => Number(node.dataset.msgIndex));
                return ids.every((id, i) => i === 0 || id === ids[i - 1] + 1);
            }), target };
    });
    const target = page.locator(`#messages [data-msg-index="${before.target}"]`);
    await (0, fixtures_js_1.expect)(target).toBeAttached();
    await page.locator(`#messages > details.tool-group:has([data-msg-index="${before.target}"]) > summary`).click();
    await (0, fixtures_js_1.expect)(target).toBeVisible();
    await (0, fixtures_js_1.expect)(target).toContainText(`tool result ${before.target}`);
    const after = await page.evaluate((target) => {
        const root = fixtureElement(document.getElementById('messages'), 'messages');
        const dispose = Reflect.get(window, 'disposeBoundedTranscript');
        const result = { loaded: !!root.querySelector(`[data-msg-index="${target}"]`), mounted: root.querySelectorAll('[data-msg-index]').length };
        dispose?.();
        Reflect.deleteProperty(window, 'disposeBoundedTranscript');
        return result;
    }, before.target);
    (0, fixtures_js_1.expect)(before.mounted).toBeLessThanOrEqual(300);
    (0, fixtures_js_1.expect)(before.groups).toBeGreaterThan(1);
    (0, fixtures_js_1.expect)(before.contiguous).toBe(true);
    (0, fixtures_js_1.expect)(before.gaps).toBeGreaterThan(0);
    (0, fixtures_js_1.expect)(after.loaded).toBe(true);
    (0, fixtures_js_1.expect)(after.mounted).toBeLessThanOrEqual(300);
});
(0, fixtures_js_1.test)('retained cache enforces node, character and total budgets', async ({ page, fleet }) => {
    void fleet;
    const result = await page.evaluate(() => {
        const cache = PiDishBrowser.createTranscriptCache(document), root = document.createElement('div');
        const stash = (key, count, padding, nested) => {
            root.innerHTML = Array.from({ length: count }, (_, index) => `<div data-msg-index="${index}">${padding}${nested ? `<span>${'<i></i>'.repeat(nested)}</span>` : ''}</div>`).join('');
            cache.stash(key, '', { oldestIndex: 0, lastIndex: count - 1, hasOlder: false, total: count }, root);
        };
        stash('heavy characters', 120, 'x'.repeat(20000), 0);
        const charactersEntry = cache.restore('heavy characters', '', root);
        const characters = root.textContent?.length || 0;
        stash('heavy nodes', 350, 'x', 8);
        const nodesEntry = cache.restore('heavy nodes', '', root);
        const nodes = root.querySelectorAll('*').length, oldest = nodesEntry?.oldestIndex ?? -1;
        cache.clear();
        for (let i = 0; i < 5; i++)
            stash(`entry ${i}`, 350, 'x', 8);
        const size = cache.size, retainedRestores = cache.restore('entry 4', '', root) !== null;
        return { characters, charactersOldest: charactersEntry?.oldestIndex ?? -1, nodes, oldest, size, retainedRestores };
    });
    (0, fixtures_js_1.expect)(result.characters).toBeLessThanOrEqual(1_000_000);
    (0, fixtures_js_1.expect)(result.charactersOldest).toBeGreaterThan(0);
    (0, fixtures_js_1.expect)(result.nodes).toBeLessThanOrEqual(2000);
    (0, fixtures_js_1.expect)(result.oldest).toBeGreaterThan(0);
    (0, fixtures_js_1.expect)(result.size).toBeLessThanOrEqual(4);
    (0, fixtures_js_1.expect)(result.retainedRestores).toBe(true);
});
(0, fixtures_js_1.test)('retained cache refuses oversized entries and counts inline attribute payload', async ({ page, fleet }) => {
    void fleet;
    const result = await page.evaluate(() => {
        const cache = PiDishBrowser.createTranscriptCache(document), host = document.createElement('div');
        host.innerHTML = `<div data-msg-index="0">m<span>${'<i></i>'.repeat(2500)}</span></div>`;
        const original = host.children.length;
        cache.stash('huge', '', { oldestIndex: 0, lastIndex: 0, hasOlder: false, total: 1 }, host);
        const hugeSingle = { restored: cache.restore('huge', '', host) !== null, size: cache.size, children: host.children.length, original };
        cache.clear();
        const image = (size) => `data:image/png;base64,${'A'.repeat(size)}`;
        host.innerHTML = `<div data-msg-index="0">tiny</div><div data-msg-index="1"><img src="${image(600000)}" alt="one"></div><div data-msg-index="2"><img src="${image(600000)}" alt="two"></div>`;
        cache.stash('images', '', { oldestIndex: 0, lastIndex: 2, hasOlder: false, total: 3 }, host);
        const entry = cache.restore('images', '', host);
        const imagePayload = { oldest: entry?.oldestIndex ?? -1, children: host.children.length };
        cache.clear();
        const stash = (key) => {
            host.innerHTML = Array.from({ length: 350 }, (_, index) => `<div data-msg-index="${index}">x<span>${'<i></i>'.repeat(8)}</span></div>`).join('');
            cache.stash(key, '', { oldestIndex: 0, lastIndex: 349, hasOlder: false, total: 350 }, host);
        };
        for (const key of ['a', 'b', 'c', 'd'])
            stash(key);
        const afterFour = cache.size;
        cache.restore('a', '', host);
        stash('e');
        return { hugeSingle, imagePayload, afterFour, afterFive: cache.size };
    });
    (0, fixtures_js_1.expect)(result.hugeSingle).toEqual({ restored: false, size: 0, children: 1, original: 1 });
    (0, fixtures_js_1.expect)(result.imagePayload).toEqual({ oldest: 2, children: 1 });
    (0, fixtures_js_1.expect)(result.afterFour).toBe(4);
    (0, fixtures_js_1.expect)(result.afterFive).toBe(5);
});
(0, fixtures_js_1.test)('retained cache preserves the reader anchor across a leading trim', async ({ page, fleet }) => {
    void fleet;
    const result = await page.evaluate(() => {
        const cache = PiDishBrowser.createTranscriptCache(document), host = document.createElement('div');
        host.style.cssText = 'height:200px;overflow:auto';
        document.body.append(host);
        host.innerHTML = Array.from({ length: 300 }, (_, index) => `<div data-msg-index="${index}" style="height:10px;margin-bottom:7px">m${index}<span>${'<i></i>'.repeat(8)}</span></div>`).join('');
        host.scrollTop = host.scrollHeight - host.clientHeight;
        const top = host.getBoundingClientRect().top;
        const anchor = Array.from(host.querySelectorAll('[data-msg-index]')).find(node => node.getBoundingClientRect().bottom > top) || null;
        const offset = anchor ? anchor.getBoundingClientRect().top - top : 0, before = host.scrollTop;
        cache.stash('scroll', '', { oldestIndex: 0, lastIndex: 299, hasOlder: false, total: 300 }, host);
        const entry = cache.restore('scroll', '', host);
        const after = { before, shifted: host.scrollTop !== before, anchor: !!anchor && anchor.isConnected,
            stable: !!anchor && Math.abs(anchor.getBoundingClientRect().top - top - offset) < 2, oldest: entry?.oldestIndex ?? -1 };
        host.remove();
        return after;
    });
    (0, fixtures_js_1.expect)(result.shifted).toBe(true);
    (0, fixtures_js_1.expect)(result.anchor).toBe(true);
    (0, fixtures_js_1.expect)(result.stable).toBe(true);
    (0, fixtures_js_1.expect)(result.oldest).toBeGreaterThan(0);
});
for (const change of ['query', 'host', 'selection', 'endpoint', 'token']) {
    (0, fixtures_js_1.test)(`a deep window cannot commit after its ${change} owner changes`, async ({ page, fleet }) => {
        await setup(page, fleet);
        await initial(page);
        const result = await page.evaluate(async ({ change, id, peer }) => {
            let current = true;
            const flight = window.ownedTranscript.ensureMessage(0, () => current);
            if (change === 'query')
                current = false;
            else if (change === 'host') {
                fixtureApp.features.sessionState.advanceSelection();
                fixtureApp.features.sessionState.setCurrentSession(id, peer);
            }
            else if (change === 'selection')
                fixtureApp.features.sessionState.advanceSelection();
            else {
                const host = fixtureElement(window.transcriptHosts[fixtureCurrentSession().host || ''], 'endpoint');
                if (change === 'endpoint')
                    host.base += '/changed';
                else
                    Object.assign(host, { token: 'changed-token' });
            }
            fixtureElement(window.transcriptReplies[1], 'deep request').resolve(new Response(JSON.stringify({
                messages: [{ index: 0, role: 'user', content: 'stale deep result' }], firstIndex: 0, lastIndex: 0, totalMessages: 11,
            })));
            await flight;
            return { stale: !!document.querySelector('#messages [data-msg-index="0"]'), oldest: window.ownedTranscript.oldestIndex, last: window.ownedTranscript.lastIndex };
        }, { change, id: fixtures_js_1.ROOT, peer: fleet.peer.hostId });
        (0, fixtures_js_1.expect)(result).toEqual({ stale: false, oldest: 10, last: 10 });
    });
}
(0, fixtures_js_1.test)('new client confirms ?view=client when returned and falls back cleanly on old servers omitting view', async ({ page, fleet }) => {
    await page.route(`${fleet.self.base}/api/sessions/${fixtures_js_1.ROOT}/messages?**`, route => route.fulfill({
        json: {
            messages: [{ index: 0, id: 'old-1', role: 'toolResult', toolName: 'read', content: [{ type: 'text', text: 'legacy full output' }] }],
            firstIndex: 0, lastIndex: 0, totalMessages: 1, hasMore: false, session: {},
        },
    }));
    await fleet.select(fleet.self);
    const views = await page.evaluate(() => ({
        unconfirmed: PiDishBrowser.decodeTranscriptPage({ messages: [], session: {} }).view ?? null,
        confirmed: PiDishBrowser.decodeTranscriptPage({ view: 'client', messages: [], session: {} }).view ?? null,
    }));
    (0, fixtures_js_1.expect)(views).toEqual({ unconfirmed: null, confirmed: 'client' });
    await page.locator('#messages details.tool-group > summary').click();
    await (0, fixtures_js_1.expect)(page.locator('#messages .message.tool-result[data-msg-index="0"]')).toContainText('legacy full output');
});
(0, fixtures_js_1.test)('?view=client preserves codemode write path and truncation notices on long wait and multi-cell eval results', async ({ page, fleet }) => {
    const sessionId = '2026-12-08T02-00-00-projf301';
    const sessionDir = (0, node_path_1.join)(fleet.self.home, '.pi/agent/sessions/proj-f3');
    const sessionFile = (0, node_path_1.join)(sessionDir, `${sessionId}.jsonl`);
    const longWaitOut = 'W'.repeat(8500);
    const longEvalOut = 'E'.repeat(8500);
    const longWriteArgsJson = JSON.stringify({ content: 'P'.repeat(700), path: 'src/patch.ts' });
    const longWriteArgsObj = { content: 'Q'.repeat(700), path: 'src/second.ts' };
    (0, node_fs_1.mkdirSync)(sessionDir, { recursive: true });
    (0, node_fs_1.writeFileSync)(sessionFile, [
        { type: 'session', version: 3, id: sessionId, cwd: '/fixture/proj-f3', timestamp: '2026-12-08T02:00:00.000Z' },
        {
            type: 'message', id: 'm-cm', timestamp: '2026-12-08T02:00:01.000Z',
            message: {
                role: 'toolResult', toolCallId: 'c-cm', toolName: 'codemode',
                content: [{ type: 'text', text: 'Script completed (0.3s)\ndone' }],
                details: {
                    calls: [
                        { id: 1, name: 'write', args: longWriteArgsJson, status: 'ok', durationMs: 12 },
                        { id: 2, name: 'write', args: longWriteArgsObj, status: 'ok', durationMs: 9 },
                    ],
                    callsTruncated: true,
                    unusedMeta: 'drop',
                },
            },
        },
        {
            type: 'message', id: 'm-wait', timestamp: '2026-12-08T02:00:02.000Z',
            message: {
                role: 'toolResult', toolCallId: 'c-wait', toolName: 'wait',
                content: [{ type: 'text', text: 'wait done' }],
                details: { jobs: [{ id: 'job-1', type: 'bash', status: 'completed', label: 'tests', durationMs: 400, exitCode: 0, resultText: longWaitOut }] },
            },
        },
        {
            type: 'message', id: 'm-eval', timestamp: '2026-12-08T02:00:03.000Z',
            message: {
                role: 'toolResult', toolCallId: 'c-eval', toolName: 'eval',
                content: [{ type: 'text', text: 'eval done' }],
                details: {
                    cells: [
                        { index: 0, title: 'prep', language: 'python', status: 'complete', exitCode: 0, durationMs: 10, code: 'x = 1', output: 'ok' },
                        { index: 1, title: 'dump', language: 'python', status: 'complete', exitCode: 0, durationMs: 25, code: 'print(big)', output: longEvalOut },
                    ],
                },
            },
        },
    ].map(e => JSON.stringify(e)).join('\n') + '\n');
    try {
        let sawClientView = false;
        page.on('response', res => {
            if (res.url().includes(`/api/sessions/${sessionId}/messages`) && res.url().includes('view=client'))
                sawClientView = true;
        });
        await page.reload();
        await page.locator('#tabAll').click();
        await (0, fixtures_js_1.expect)(fleet.row(fleet.self, sessionId)).toBeVisible();
        await fleet.select(fleet.self, sessionId);
        await page.locator('#messages details.tool-group > summary').click();
        const cmMsg = page.locator('#messages .message.tool-result[data-msg-index="0"]');
        await (0, fixtures_js_1.expect)(cmMsg.locator('.tool-result-header')).toContainText('2+ calls');
        await cmMsg.locator('summary.tool-result-header').click();
        const cmTexts = await cmMsg.locator('.eval-event-text').allTextContents();
        (0, fixtures_js_1.expect)(cmTexts).toEqual(['src/patch.ts', 'src/second.ts']);
        const waitMsg = page.locator('#messages .message.tool-result[data-msg-index="1"]');
        await waitMsg.locator('summary.tool-result-header').click();
        (0, fixtures_js_1.expect)(await waitMsg.locator('.wait-job-output').textContent()).toBe('W'.repeat(8000) + ' … (truncated)');
        const evalMsg = page.locator('#messages .message.tool-result[data-msg-index="2"]');
        await evalMsg.locator('summary.tool-result-header').click();
        await (0, fixtures_js_1.expect)(evalMsg).toContainText('print(big)');
        (0, fixtures_js_1.expect)(await evalMsg.locator('.eval-cell-output').nth(1).textContent()).toBe('E'.repeat(8000) + ' … (truncated)');
        (0, fixtures_js_1.expect)(sawClientView).toBe(true);
    }
    finally {
        (0, node_fs_1.rmSync)(sessionFile, { force: true });
    }
});
(0, fixtures_js_1.test)('OMP empty active branch shows a plain note only when saved entries exist, never while loading, for new sessions, errors, or locked private sessions (pd-qdou)', async ({ page, fleet }) => {
    const NOTE = 'This session’s current branch is empty. Its earlier messages are still saved.';
    const ompDir = (0, node_path_1.join)(fleet.self.home, '.omp/agent/sessions/proj-empty-branch');
    const privateOmpDir = (0, node_path_1.join)(fleet.self.home, '.local/state/pi-dish/private-sessions/omp');
    const emptyId = '2026-12-24T01-00-00-omp-empty-branch';
    const freshId = '2026-12-24T01-01-00-omp-fresh-session';
    const privateId = '2026-12-24T01-02-00-omp-private-empty';
    const routeFor = (id) => `~sk1_${Buffer.from(JSON.stringify(['omp', id])).toString('base64url')}`;
    const emptyRoute = routeFor(emptyId);
    const freshRoute = routeFor(freshId);
    const privateRoute = routeFor(privateId);
    (0, node_fs_1.mkdirSync)(ompDir, { recursive: true });
    (0, node_fs_1.mkdirSync)(privateOmpDir, { recursive: true });
    const emptyFile = (0, node_path_1.join)(ompDir, `${emptyId}.jsonl`);
    const freshFile = (0, node_path_1.join)(ompDir, `${freshId}.jsonl`);
    const privateFile = (0, node_path_1.join)(privateOmpDir, `${privateId}.jsonl`);
    const emptyBranchLines = [
        { type: 'session', version: 3, id: emptyId, cwd: '/fixture/omp-empty', timestamp: '2026-12-24T01:00:00.000Z' },
        { type: 'message', id: 'u1', parentId: null, timestamp: '2026-12-24T01:00:01.000Z', message: { role: 'user', content: [{ type: 'text', text: 'earlier question' }] } },
        { type: 'message', id: 'a1', parentId: 'u1', timestamp: '2026-12-24T01:00:02.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'earlier answer' }] } },
        { type: 'model_usage', id: 'mu1', parentId: 'a1', timestamp: '2026-12-24T01:00:03.000Z', purpose: 'composer-prediction', activeLeafId: null },
    ].map(e => JSON.stringify(e)).join('\n') + '\n';
    (0, node_fs_1.writeFileSync)(emptyFile, emptyBranchLines);
    (0, node_fs_1.writeFileSync)(freshFile, [
        { type: 'session', version: 3, id: freshId, cwd: '/fixture/omp-empty', timestamp: '2026-12-24T01:01:00.000Z' },
        { type: 'model_change', id: 'mc1', parentId: null, timestamp: '2026-12-24T01:01:01.000Z', model: 'test/fake-model' },
    ].map(e => JSON.stringify(e)).join('\n') + '\n');
    (0, node_fs_1.writeFileSync)(privateFile, emptyBranchLines.replace(emptyId, privateId));
    try {
        // Locked private empty-branch session must return 404 without leaking emptyBranch.
        const lockedRes = await fetch(`${fleet.self.base}/api/sessions/${encodeURIComponent(privateRoute)}/messages?limit=50&view=client`);
        (0, fixtures_js_1.expect)(lockedRes.status).toBe(404);
        (0, fixtures_js_1.expect)(await lockedRes.json()).toEqual({ error: 'Session not found' });
        await page.reload();
        await page.locator('#tabAll').click();
        await (0, fixtures_js_1.expect)(fleet.row(fleet.self, emptyRoute)).toBeVisible();
        await (0, fixtures_js_1.expect)(fleet.row(fleet.self, freshRoute)).toBeVisible();
        // While loading: shows Loading..., never the empty-branch note.
        let releaseMessages;
        const heldMessages = new Promise(resolve => { releaseMessages = resolve; });
        const messagesPattern = `${fleet.self.base}/api/sessions/${encodeURIComponent(emptyRoute)}/messages?*`;
        await page.route(messagesPattern, async (route) => {
            await heldMessages;
            await route.continue();
        });
        const selectPending = fleet.select(fleet.self, emptyRoute);
        await (0, fixtures_js_1.expect)(page.locator('#messages .loading')).toHaveText('Loading...');
        await (0, fixtures_js_1.expect)(page.locator('#messages')).not.toContainText(NOTE);
        releaseMessages();
        await selectPending;
        await page.unroute(messagesPattern);
        // Loaded empty active branch with saved entries: shows plain note.
        await (0, fixtures_js_1.expect)(page.locator('#messages .empty-branch-state')).toHaveText(NOTE);
        await (0, fixtures_js_1.expect)(page.locator('#messages')).not.toContainText('No messages yet');
        // Brand-new session without messages: shows "No messages yet", never empty-branch note.
        await fleet.select(fleet.self, freshRoute);
        await (0, fixtures_js_1.expect)(page.locator('#messages .empty-state')).toHaveText('No messages yet');
        await (0, fixtures_js_1.expect)(page.locator('#messages .empty-branch-state')).toHaveCount(0);
        // HTTP error (e.g. 500): shows error state, never empty-branch note.
        await page.route(messagesPattern, route => route.fulfill({ status: 500, json: { error: 'disk error' } }));
        await fleet.select(fleet.self, emptyRoute);
        await (0, fixtures_js_1.expect)(page.locator('#messages .error')).toHaveText('Couldn’t load messages. Retrying…');
        await (0, fixtures_js_1.expect)(page.locator('#messages')).not.toContainText(NOTE);
        await page.unroute(messagesPattern);
        // Locked private session 404 in transcript view: shows error, never empty-branch note.
        await page.route(messagesPattern, route => route.fulfill({ status: 404, json: { error: 'Session not found' } }));
        await fleet.select(fleet.self, emptyRoute);
        await (0, fixtures_js_1.expect)(page.locator('#messages .error')).toContainText('Session not found');
        await (0, fixtures_js_1.expect)(page.locator('#messages')).not.toContainText(NOTE);
        await page.unroute(messagesPattern);
        // Old server without emptyBranch field: falls back cleanly to "No messages yet".
        await page.route(messagesPattern, route => route.fulfill({
            json: { messages: [], totalMessages: 0, firstIndex: null, lastIndex: null, hasMore: false, session: { isActive: false } },
        }));
        await fleet.select(fleet.self, emptyRoute);
        await (0, fixtures_js_1.expect)(page.locator('#messages .empty-state')).toHaveText('No messages yet');
        await (0, fixtures_js_1.expect)(page.locator('#messages .empty-branch-state')).toHaveCount(0);
        await page.unroute(messagesPattern);
    }
    finally {
        (0, node_fs_1.rmSync)(emptyFile, { force: true });
        (0, node_fs_1.rmSync)(freshFile, { force: true });
        (0, node_fs_1.rmSync)(privateFile, { force: true });
    }
});
fixtures_js_1.test.describe('live empty-branch clear on arrival', () => {
    fixtures_js_1.test.use({ liveSessions: true });
    (0, fixtures_js_1.test)('arriving live user, streaming, assistant, and custom messages remove the empty-branch note (pd-qdou)', async ({ page, fleet }) => {
        const NOTE = 'This session’s current branch is empty. Its earlier messages are still saved.';
        const emptyReply = {
            messages: [], totalMessages: 0, firstIndex: null, lastIndex: null, hasMore: false,
            emptyBranch: true, session: { isActive: true },
        };
        await page.route(`${fleet.self.base}/api/sessions/${fixtures_js_1.ROOT}/messages?*`, route => route.fulfill({ json: emptyReply }));
        const streamReady = page.waitForResponse(r => r.url().includes(`/api/sessions/${fixtures_js_1.ROOT}/stream`));
        await fleet.select(fleet.self);
        await streamReady;
        await (0, fixtures_js_1.expect)(page.locator('#messages .empty-branch-state')).toHaveText(NOTE);
        // 1. Live user message_end (e.g. TUI/steer prompt) clears the empty-branch note.
        fleet.self.emit('message_end', { message: { role: 'user', timestamp: 1001, content: [{ type: 'text', text: 'from tui' }] } });
        await (0, fixtures_js_1.expect)(page.locator('#messages .message.user')).toContainText('from tui');
        await (0, fixtures_js_1.expect)(page.locator('#messages .empty-state')).toHaveCount(0);
        // 2. Streaming assistant message_update clears the empty-branch note.
        await page.evaluate(() => fixtureApp.features.transcriptController.render([], true));
        await (0, fixtures_js_1.expect)(page.locator('#messages .empty-branch-state')).toHaveText(NOTE);
        fleet.self.emit('message_update', { message: { role: 'assistant', timestamp: 1002, content: [{ type: 'text', text: 'streaming chunk' }] } });
        await (0, fixtures_js_1.expect)(page.locator('#messages [data-streaming="true"]')).toContainText('streaming chunk');
        await (0, fixtures_js_1.expect)(page.locator('#messages .empty-state')).toHaveCount(0);
        // 3. Direct assistant message_end without a prior streaming bubble clears the empty-branch note.
        await page.evaluate(() => {
            fixtureApp.features.streamingRenderer.cancel();
            fixtureApp.features.transcriptController.render([], true);
        });
        await (0, fixtures_js_1.expect)(page.locator('#messages .empty-branch-state')).toHaveText(NOTE);
        fleet.self.emit('message_end', { message: { role: 'assistant', timestamp: 1003, content: [{ type: 'text', text: 'direct reply' }] } });
        await (0, fixtures_js_1.expect)(page.locator('#messages .message.assistant')).toContainText('direct reply');
        await (0, fixtures_js_1.expect)(page.locator('#messages .empty-state')).toHaveCount(0);
        // 4. Live custom message_end clears the empty-branch note.
        await page.evaluate(() => fixtureApp.features.transcriptController.render([], true));
        await (0, fixtures_js_1.expect)(page.locator('#messages .empty-branch-state')).toHaveText(NOTE);
        fleet.self.emit('message_end', { message: { role: 'custom', customType: 'notice', timestamp: 1004, content: 'live custom notice' } });
        await (0, fixtures_js_1.expect)(page.locator('#messages .custom-message')).toContainText('live custom notice');
        await (0, fixtures_js_1.expect)(page.locator('#messages .empty-state')).toHaveCount(0);
    });
});
