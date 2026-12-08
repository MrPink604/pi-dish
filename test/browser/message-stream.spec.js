// Generated test/tool from test/browser/message-stream.spec.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
const fixtures_js_1 = require("./fixtures.js");
async function setup(page, fleet) {
    await fleet.select(fleet.self);
    await page.evaluate(() => {
        fixtureApp.features.messageStreamController.stop();
        window.streamSources = [];
        window.streamTickets = [];
        window.streamLoads = [];
        window.streamSelections = [];
        window.streamStatus = [];
        window.streamOriginFailures = [];
        window.streamProbes = [];
        window.streamEndpoint = { base: 'http://original', token: 'fixture-token' };
        window.ownedStream = PiDishBrowser.createMessageStream({ document, sessionState: fixtureApp.features.sessionState, endpoint: () => window.streamEndpoint,
            ticket: () => new Promise((resolve, reject) => window.streamTickets.push({ resolve, reject })),
            originFailure: failure => { window.streamOriginFailures.push(failure); },
            probeOrigin: () => new Promise(resolve => { window.streamProbes.push(resolve); }),
            source: url => {
                class FixtureSource extends EventTarget {
                    url;
                    CONNECTING = 0;
                    OPEN = 1;
                    CLOSED = 2;
                    onerror = null;
                    onmessage = null;
                    onopen = null;
                    readyState = this.CONNECTING;
                    withCredentials = false;
                    constructor(url) {
                        super();
                        this.url = url;
                    }
                    close() { this.readyState = this.CLOSED; }
                    addEventListener(type, listener, options) {
                        Reflect.apply(EventTarget.prototype.addEventListener, this, [type, listener, options]);
                    }
                    removeEventListener(type, listener, options) {
                        Reflect.apply(EventTarget.prototype.removeEventListener, this, [type, listener, options]);
                    }
                }
                const source = new FixtureSource(url);
                window.streamSources.push(source);
                return source;
            },
            activity: fixtureApp.features.sessionActivity, renderer: fixtureApp.features.messageRenderer, streaming: fixtureApp.features.streamingRenderer, tools: fixtureApp.features.liveToolsController, delivery: fixtureApp.features.promptDelivery, extensionUI: fixtureApp.features.extensionUI, sideChat: { apply() { } },
            status: (...args) => { window.streamStatus.push(args); }, catchup() { }, refresh() { }, artifacts() { }, pinned: () => false, follow: () => false, scroll() { }, jump() { }, highlight() { },
            select: (...args) => { window.streamSelections.push(args); }, deleteCached() { }, loadSessions: () => new Promise(resolve => { window.streamLoads.push(resolve); }),
        });
        window.emitOwnedStream = (index, type, value) => fixtureElement(window.streamSources[index], `stream source ${index}`).dispatchEvent(new MessageEvent(type, { data: JSON.stringify(value) }));
    });
}
(0, fixtures_js_1.test)('only the newest ticket request may open a stream for the same selection', async ({ page, fleet }) => {
    await setup(page, fleet);
    await page.evaluate(() => { window.firstStreamStart = window.ownedStream.start(); window.secondStreamStart = window.ownedStream.start(); fixtureElement(window.streamTickets[1], 'second stream ticket').resolve('second'); });
    await page.evaluate(() => window.secondStreamStart);
    await page.evaluate(() => { fixtureElement(window.streamTickets[0], 'first stream ticket').resolve('first'); return window.firstStreamStart; });
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.streamSources.map(source => source.url))).toEqual([`http://original/api/sessions/${fixtures_js_1.ROOT}/stream?modes=full&delta=1&ticket=second`]);
});
(0, fixtures_js_1.test)('endpoint changes and disposal retire pending stream tickets', async ({ page, fleet }) => {
    await setup(page, fleet);
    await page.evaluate(() => { window.oldEndpointStart = window.ownedStream.start(); window.streamEndpoint = { base: 'http://new', token: 'fixture-new' }; fixtureElement(window.streamTickets[0], 'old stream ticket').resolve('old'); });
    await page.evaluate(() => window.oldEndpointStart);
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.streamSources.length)).toBe(0);
    await page.evaluate(() => { window.disposedStreamStart = window.ownedStream.start(); window.ownedStream.dispose(); fixtureElement(window.streamTickets[1], 'disposed stream ticket').reject(new Error('late')); return window.disposedStreamStart; });
    (0, fixtures_js_1.expect)(await page.evaluate(() => ({ sources: window.streamSources.length, status: window.streamStatus }))).toEqual({ sources: 0, status: [] });
});
(0, fixtures_js_1.test)('retired stream events cannot change turn state or schedule a reconnect', async ({ page, fleet }) => {
    await setup(page, fleet);
    await page.clock.install();
    await page.evaluate(() => {
        window.streamEndpoint.token = null;
        window.ownedStream.start();
        window.ownedStream.stop();
        window.emitOwnedStream(0, 'turn_start', {});
        const source = fixtureElement(window.streamSources[0], 'retired stream');
        fixtureElement(source.onerror, 'retired stream error').call(source, new Event('error'));
    });
    (0, fixtures_js_1.expect)(await page.evaluate(() => fixtureApp.features.sessionActivity.turn)).toBe(false);
    await page.clock.runFor(3100);
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.streamSources.length)).toBe(1);
});
(0, fixtures_js_1.test)('duplicate closed-stream errors own only one reconnect timer', async ({ page, fleet }) => {
    await setup(page, fleet);
    await page.clock.install();
    await page.evaluate(() => {
        window.streamEndpoint.token = null;
        window.ownedStream.start();
        const source = fixtureElement(window.streamSources[0], 'stream source');
        source.close();
        const onerror = fixtureElement(source.onerror, 'stream error');
        onerror.call(source, new Event('error'));
        onerror.call(source, new Event('error'));
    });
    await page.clock.runFor(3100);
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.streamSources.length)).toBe(2);
    await page.evaluate(() => window.ownedStream.dispose());
});
(0, fixtures_js_1.test)('duplicate completed messages and late updates cannot resurrect a streaming bubble', async ({ page, fleet }) => {
    await setup(page, fleet);
    await page.evaluate(() => {
        window.streamEndpoint.token = null;
        window.ownedStream.start();
        const message = { role: 'assistant', timestamp: 10, content: [{ type: 'text', text: 'completed stream answer' }] };
        window.emitOwnedStream(0, 'message_end', { message });
        window.emitOwnedStream(0, 'message_end', { message: { ...message, usage: { input: 10 } } });
        window.emitOwnedStream(0, 'message_update', { message });
    });
    await (0, fixtures_js_1.expect)(page.locator('#messages .message.assistant')).toHaveCount(1);
    await (0, fixtures_js_1.expect)(page.locator('#messages [data-streaming="true"]')).toHaveCount(0);
    (0, fixtures_js_1.expect)(await page.evaluate(() => fixtureApp.features.sessionActivity.turn)).toBe(false);
});
(0, fixtures_js_1.test)('the newest session-switch event owns delayed list navigation', async ({ page, fleet }) => {
    await setup(page, fleet);
    await page.evaluate(child => {
        const host = fixtureCurrentSession().host;
        const previous = [...fixtureApp.features.sessionState.sessions.previous, { id: 'newer-transcript', host }];
        fixtureApp.features.sessionState.setSessionLists([...new Set(previous.map(row => row.host))].map(hostId => ({
            hostId, previous: previous.filter(row => row.host === hostId),
        })));
        window.streamEndpoint.token = null;
        window.ownedStream.start();
        window.emitOwnedStream(0, 'session_switch', { sessionId: child });
        window.emitOwnedStream(0, 'session_switch', { sessionId: 'newer-transcript' });
        fixtureElement(window.streamLoads[1], 'newer stream load')();
    }, fixtures_js_1.CHILD);
    await page.evaluate(() => fixtureElement(window.streamLoads[0], 'older stream load')());
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.streamSelections.map(entry => entry[0]))).toEqual(['newer-transcript']);
});
(0, fixtures_js_1.test)('an established stream reconnects quietly once after a transient drop and pauses retries while hidden', async ({ page, fleet }) => {
    await setup(page, fleet);
    await page.clock.install();
    await page.evaluate(() => {
        window.streamEndpoint.token = null;
        window.ownedStream.start();
        const first = fixtureElement(window.streamSources[0], 'first stream');
        fixtureElement(first.onopen, 'stream open').call(first, new Event('open'));
        window.streamStatus.length = 0;
        fixtureElement(first.onerror, 'transient drop').call(first, new Event('error'));
    });
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.streamStatus)).toEqual([]);
    await page.clock.runFor(1100);
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.streamSources.length)).toBe(2);
    // A second failure before the replacement opens surfaces the disconnect status and clears on stop().
    await page.evaluate(() => {
        const second = fixtureElement(window.streamSources[1], 'second stream');
        fixtureElement(second.onerror, 'reconnect failure').call(second, new Event('error'));
    });
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.streamStatus)).toEqual([['Stream disconnected', 'error']]);
    await page.evaluate(() => window.ownedStream.stop());
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.streamStatus)).toEqual([['Stream disconnected', 'error'], ['']]);
    // Backgrounded tabs close a dropped stream without flashing an error or looping retries.
    await page.evaluate(() => {
        window.streamStatus.length = 0;
        window.ownedStream.start();
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
        const third = fixtureElement(window.streamSources[2], 'third stream');
        fixtureElement(third.onerror, 'hidden drop').call(third, new Event('error'));
    });
    await page.clock.runFor(10_000);
    (0, fixtures_js_1.expect)(await page.evaluate(() => ({ sources: window.streamSources.length, status: window.streamStatus }))).toEqual({ sources: 3, status: [] });
    await page.evaluate(() => {
        Reflect.deleteProperty(document, 'hidden');
        window.ownedStream.dispose();
    });
});
(0, fixtures_js_1.test)('a slow origin probe landing after the stream reopens does not report a stale failure', async ({ page, fleet }) => {
    await setup(page, fleet);
    await page.clock.install();
    await page.evaluate(() => {
        window.streamEndpoint = { base: '', token: null };
        window.ownedStream.start();
        const first = fixtureElement(window.streamSources[0], 'first stream');
        fixtureElement(first.onerror, 'first failure').call(first, new Event('error'));
    });
    await page.clock.runFor(3_000);
    await page.evaluate(() => {
        const second = fixtureElement(window.streamSources[1], 'second stream');
        fixtureElement(second.onerror, 'second failure').call(second, new Event('error'));
    });
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.streamProbes.length)).toBe(1);
    // Stream reconnects and opens before the slow probe settles.
    await page.clock.runFor(6_000);
    await page.evaluate(() => {
        const third = fixtureElement(window.streamSources[2], 'third stream');
        fixtureElement(third.onopen, 'stream reopen').call(third, new Event('open'));
        fixtureElement(window.streamProbes[0], 'slow probe')('auth');
    });
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.streamOriginFailures)).toEqual([null]);
    await page.evaluate(() => window.ownedStream.dispose());
});
// Chromium writes DevToolsActivePort asynchronously after launchServer's pipe handshake completes.
async function readDevToolsPort(profile, exited) {
    const file = (0, node_path_1.join)(profile, 'DevToolsActivePort');
    const deadline = Date.now() + 5_000;
    for (;;) {
        try {
            const port = (0, node_fs_1.readFileSync)(file, 'utf8').split('\n')[0]?.trim() ?? '';
            if (/^\d+$/.test(port))
                return port;
        }
        catch (error) {
            if (error.code !== 'ENOENT')
                throw error;
        }
        if (exited())
            throw new Error(`Chromium exited before writing ${file}`);
        if (Date.now() >= deadline)
            throw new Error(`Timed out waiting for ${file}`);
        await new Promise(resolve => setTimeout(resolve, 20));
    }
}
// Playwright normally forces focus, in which case Chromium acknowledges
// Page.setWebLifecycleState without actually freezing the renderer.
const wakeTest = fixtures_js_1.test.extend({
    page: async ({ playwright, launchOptions }, use) => {
        const server = await playwright.chromium.launchServer({ ...launchOptions, args: [...launchOptions.args ?? [], '--remote-debugging-port=0'] });
        try {
            const proc = server.process();
            const profile = proc.spawnargs.find(arg => arg.startsWith('--user-data-dir=')).slice('--user-data-dir='.length);
            const port = await readDevToolsPort(profile, () => proc.exitCode !== null || proc.signalCode !== null);
            const browser = await playwright.chromium.connectOverCDP(`http://127.0.0.1:${port}`, { noDefaults: true });
            try {
                await use(await browser.contexts()[0].newPage());
            }
            finally {
                await browser.close();
            }
        }
        finally {
            await server.close();
        }
    },
});
wakeTest.describe('production wake recovery', () => {
    wakeTest.use({ instrumentApp: false, liveSessions: true });
    for (const signal of ['visibilitychange', 'pageshow', 'resume', 'online']) {
        wakeTest(`recovers missed and live messages on ${signal}`, async ({ page, fleet }) => {
            const host = signal === 'visibilitychange' ? fleet.peer : fleet.self;
            const path = `${host.base}/api/sessions/${fixtures_js_1.ROOT}`;
            const initial = page.waitForResponse(r => r.url().startsWith(`${path}/messages?after=`));
            await fleet.select(host);
            await initial;
            let opens = 0, catchups = 0, navigations = 0;
            page.on('request', r => {
                if (r.url().startsWith(`${path}/stream`))
                    opens++;
                if (r.url().startsWith(`${path}/messages?after=`))
                    catchups++;
            });
            page.on('framenavigated', f => { if (f === page.mainFrame())
                navigations++; });
            const cdp = await page.context().newCDPSession(page);
            if (signal === 'resume') {
                await page.evaluate(() => {
                    document.addEventListener('freeze', () => { document.documentElement.dataset.froze = 'yes'; }, { once: true });
                });
                // Model elapsed wall time without running background timers.
                await page.clock.setFixedTime(new Date(Date.now() + 120_000));
                await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
            }
            else {
                await page.evaluate(kind => {
                    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
                    document.dispatchEvent(new Event('visibilitychange'));
                    if (kind === 'pageshow')
                        window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
                    // Observe the app parking its native source, not just TCP close on the server.
                    const close = EventSource.prototype.close;
                    EventSource.prototype.close = function () { close.call(this); document.documentElement.dataset.parked = 'yes'; };
                }, signal);
            }
            (0, fixtures_js_1.expect)(await host.killStreams()).toBe(1);
            if (signal !== 'resume')
                await page.waitForFunction(() => document.documentElement.dataset.parked === 'yes');
            if (host === fleet.peer)
                host.emit('turn_start', {}); // catch up before this turn ends
            host.emit('', {}, { type: 'message', message: { role: 'user', content: 'written during sleep' } });
            if (signal === 'resume') {
                await cdp.send('Page.setWebLifecycleState', { state: 'active' });
                (0, fixtures_js_1.expect)(await page.evaluate(() => document.documentElement.dataset.froze)).toBe('yes');
            }
            else {
                await page.evaluate(kind => {
                    Reflect.deleteProperty(document, 'hidden');
                    if (kind === 'visibilitychange')
                        document.dispatchEvent(new Event(kind));
                    else if (kind === 'pageshow')
                        window.dispatchEvent(new PageTransitionEvent(kind, { persisted: true }));
                    else
                        window.dispatchEvent(new Event('online'));
                    if (kind === 'visibilitychange')
                        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
                }, signal);
            }
            await (0, fixtures_js_1.expect)(page.locator('#messages')).toContainText('written during sleep');
            host.emit('message_end', { message: { role: 'assistant', content: [{ type: 'text', text: 'streaming after wake' }] } });
            await (0, fixtures_js_1.expect)(page.locator('#messages')).toContainText('streaming after wake');
            await (0, fixtures_js_1.expect)(fleet.row(host)).toHaveClass(/\bactive\b/);
            (0, fixtures_js_1.expect)({ opens, catchups, navigations }).toEqual({ opens: 1, catchups: 1, navigations: 0 });
            await cdp.detach();
        });
    }
});
(0, fixtures_js_1.test)('stop() preserves status written by other components and by terminal stream_error / session_ended events', async ({ page, fleet }) => {
    await setup(page, fleet);
    // 1. When status writes to #status and another component overwrites it, stop() must not wipe #status.
    await page.evaluate(() => {
        const statusEl = fixtureElement(document.getElementById('status'), '#status');
        window.streamStatus.length = 0;
        const domStream = PiDishBrowser.createMessageStream({
            document,
            sessionState: fixtureApp.features.sessionState,
            endpoint: () => ({ base: 'http://original', token: null }),
            ticket: () => Promise.resolve('t'),
            source: url => {
                const s = new EventTarget();
                Object.assign(s, { url, readyState: 0, close() { this.readyState = 2; } });
                window.streamSources.push(s);
                return s;
            },
            activity: fixtureApp.features.sessionActivity,
            renderer: fixtureApp.features.messageRenderer,
            streaming: fixtureApp.features.streamingRenderer,
            tools: fixtureApp.features.liveToolsController,
            delivery: fixtureApp.features.promptDelivery,
            extensionUI: fixtureApp.features.extensionUI,
            sideChat: { apply() { } },
            status: (msg, type) => {
                statusEl.textContent = msg;
                window.streamStatus.push([msg, type]);
            },
            catchup() { }, refresh() { }, artifacts() { }, pinned: () => false, follow: () => false,
            scroll() { }, jump() { }, highlight() { }, select() { }, deleteCached() { },
            loadSessions: () => Promise.resolve(),
        });
        domStream.start();
        const first = window.streamSources.at(-1);
        first.onerror?.call(first, new Event('error'));
        // Another component updates #status after the stream error.
        statusEl.textContent = 'Model changed';
        domStream.stop();
        // 2. stream_error and session_ended arriving while activeErrorStatus is set must not have their status wiped by stop().
        domStream.start();
        const errSource = window.streamSources.at(-1);
        errSource.onerror?.call(errSource, new Event('error'));
        // Re-starting on the same selection uses disconnect() (keeping activeErrorStatus set) until the replacement opens.
        domStream.start();
        const second = window.streamSources.at(-1);
        second.dispatchEvent(new MessageEvent('stream_error', { data: JSON.stringify({ error: 'Session not active' }) }));
        window.streamStatus.push(['after-stream-error', statusEl.textContent]);
        domStream.start();
        const errSource2 = window.streamSources.at(-1);
        errSource2.onerror?.call(errSource2, new Event('error'));
        domStream.start();
        const third = window.streamSources.at(-1);
        third.dispatchEvent(new MessageEvent('session_ended', { data: '{}' }));
        window.streamStatus.push(['after-session-ended', statusEl.textContent]);
        domStream.dispose();
    });
    const statusLog = await page.evaluate(() => window.streamStatus);
    (0, fixtures_js_1.expect)(await page.locator('#status').textContent()).toBe('Session ended');
    (0, fixtures_js_1.expect)(statusLog).toContainEqual(['after-stream-error', 'Session not active']);
    (0, fixtures_js_1.expect)(statusLog).toContainEqual(['after-session-ended', 'Session ended']);
    (0, fixtures_js_1.expect)(statusLog.filter(entry => entry[0] === '')).toEqual([]);
});
(0, fixtures_js_1.test)('new client handles old server without delta support and rejects unconfirmed message_delta', async ({ page, fleet }) => {
    await setup(page, fleet);
    await page.evaluate(() => {
        window.streamEndpoint.token = null;
        window.ownedStream.start();
        // Old server ignores ?delta=1 and omits `delta` in init.
        window.emitOwnedStream(0, 'init', { turnInProgress: true, compacting: false });
        window.emitOwnedStream(0, 'message_update', {
            message: {
                role: 'assistant', timestamp: 10,
                content: [{ type: 'thinking', thinking: 'old server thought' }, { type: 'text', text: 'old server full reply' }],
            },
        });
    });
    await (0, fixtures_js_1.expect)(page.locator('#messages [data-streaming="true"] .thinking-text')).toHaveText('old server thought');
    await (0, fixtures_js_1.expect)(page.locator('#messages [data-streaming="true"] .markdown-body')).toContainText('old server full reply');
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.streamSources.length)).toBe(1);
    // Even if a proxy/server emits delta metadata + matching message_delta without confirming delta:1 in init,
    // the client must reject the unconfirmed delta, render no garbage, and trigger resync.
    await page.evaluate(() => {
        const integrity = (blocks) => {
            let hash = 0x811c9dc5, len = 0;
            const mix = (v) => { hash ^= v & 0xff; hash = Math.imul(hash, 0x01000193); };
            mix(blocks.length);
            for (const b of blocks) {
                mix(0x1f);
                mix(b.type === 'text' ? 1 : 2);
                const n = b.text.length;
                len += n;
                mix(n);
                mix(n >>> 8);
                mix(n >>> 16);
                for (let j = 0; j < n; j++) {
                    const c = b.text.charCodeAt(j);
                    mix(c);
                    mix(c >>> 8);
                }
            }
            return { len, hash: (hash >>> 0).toString(16).padStart(8, '0') };
        };
        const b0 = [{ type: 'thinking', text: 'old server thought' }, { type: 'text', text: 'old server full reply' }];
        const b1 = [{ type: 'thinking', text: 'old server thought' }, { type: 'text', text: 'old server full reply UNCONFIRMED_GARBAGE' }];
        window.emitOwnedStream(0, 'message_update', {
            message: { role: 'assistant', timestamp: 10, content: [{ type: 'thinking', thinking: b0[0].text }, { type: 'text', text: b0[1].text }] },
            delta: { base: 1, seq: 0, ...integrity(b0) },
        });
        window.emitOwnedStream(0, 'message_delta', {
            base: 1, seq: 1, ...integrity(b1),
            blocks: [{ i: 1, type: 'text', append: ' UNCONFIRMED_GARBAGE' }],
        });
    });
    await (0, fixtures_js_1.expect)(page.locator('#messages [data-streaming="true"] .markdown-body')).not.toContainText('UNCONFIRMED_GARBAGE');
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.streamSources.length)).toBe(2);
    await page.evaluate(() => window.ownedStream.dispose());
});
(0, fixtures_js_1.test)('client reconstructs multi-block/unicode deltas, resyncs on mismatch, and disables delta on repeated mismatch', async ({ page, fleet }) => {
    await setup(page, fleet);
    await page.evaluate(() => {
        window.streamEndpoint.token = null;
        window.ownedStream.start();
        window.emitOwnedStream(0, 'init', { turnInProgress: true, compacting: false, delta: 1 });
        // Compute exact FNV-1a integrity via a matching helper check from the base + delta frames.
        const integrity = (blocks) => {
            let hash = 0x811c9dc5, len = 0;
            const mix = (v) => { hash ^= v & 0xff; hash = Math.imul(hash, 0x01000193); };
            mix(blocks.length);
            for (const b of blocks) {
                mix(0x1f);
                mix(b.type === 'text' ? 1 : 2);
                const n = b.text.length;
                len += n;
                mix(n);
                mix(n >>> 8);
                mix(n >>> 16);
                for (let j = 0; j < n; j++) {
                    const c = b.text.charCodeAt(j);
                    mix(c);
                    mix(c >>> 8);
                }
            }
            return { len, hash: (hash >>> 0).toString(16).padStart(8, '0') };
        };
        const b0 = [{ type: 'thinking', text: 'Step नम' }, { type: 'text', text: 'Launch \uD83D' }];
        const i0 = integrity(b0);
        window.emitOwnedStream(0, 'message_update', {
            message: { role: 'assistant', timestamp: 20, content: [{ type: 'thinking', thinking: b0[0].text }, { type: 'text', text: b0[1].text }] },
            delta: { base: 1, seq: 0, ...i0 },
        });
        const b1 = [{ type: 'thinking', text: 'Step नमस्ते' }, { type: 'text', text: 'Launch \uD83D\uDE80 👨‍👩‍👧‍👦' }];
        const i1 = integrity(b1);
        window.emitOwnedStream(0, 'message_delta', {
            base: 1, seq: 1, ...i1,
            blocks: [
                { i: 0, type: 'thinking', append: 'स्ते' },
                { i: 1, type: 'text', append: '\uDE80 👨‍👩‍👧‍👦' },
            ],
        });
    });
    await (0, fixtures_js_1.expect)(page.locator('#messages [data-streaming="true"] .thinking-text')).toHaveText('Step नमस्ते');
    await (0, fixtures_js_1.expect)(page.locator('#messages [data-streaming="true"] .markdown-body')).toContainText('Launch 🚀 👨‍👩‍👧‍👦');
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.streamSources.length)).toBe(1);
    // 1st mismatch (exact matching length, bad checksum): never renders garbage and reconnects once still requesting delta=1.
    await page.evaluate(() => {
        const append = ' BAD_CHECKSUM';
        const exactLen = 'Step नमस्ते'.length + 'Launch \uD83D\uDE80 👨‍👩‍👧‍👦'.length + append.length;
        window.emitOwnedStream(0, 'message_delta', {
            base: 1, seq: 2, len: exactLen, hash: '00000000',
            blocks: [{ i: 1, type: 'text', append }],
        });
    });
    await (0, fixtures_js_1.expect)(page.locator('#messages [data-streaming="true"] .markdown-body')).not.toContainText('BAD_CHECKSUM');
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.streamSources.map(s => s.url))).toEqual([
        `http://original/api/sessions/${fixtures_js_1.ROOT}/stream?modes=full&delta=1`,
        `http://original/api/sessions/${fixtures_js_1.ROOT}/stream?modes=full&delta=1`,
    ]);
    // 2nd mismatch occurs AFTER a valid delta succeeds on the reconnected stream:
    // mismatch count is per-selection (not reset by one good patch), so the 2nd mismatch disables delta=1.
    await page.evaluate(() => {
        const integrity = (blocks) => {
            let hash = 0x811c9dc5, len = 0;
            const mix = (v) => { hash ^= v & 0xff; hash = Math.imul(hash, 0x01000193); };
            mix(blocks.length);
            for (const b of blocks) {
                mix(0x1f);
                mix(b.type === 'text' ? 1 : 2);
                const n = b.text.length;
                len += n;
                mix(n);
                mix(n >>> 8);
                mix(n >>> 16);
                for (let j = 0; j < n; j++) {
                    const c = b.text.charCodeAt(j);
                    mix(c);
                    mix(c >>> 8);
                }
            }
            return { len, hash: (hash >>> 0).toString(16).padStart(8, '0') };
        };
        window.emitOwnedStream(1, 'init', { turnInProgress: true, compacting: false, delta: 1 });
        const r0 = [{ type: 'text', text: 'Recovered' }];
        const r1 = [{ type: 'text', text: 'Recovered ok' }];
        window.emitOwnedStream(1, 'message_update', {
            message: { role: 'assistant', timestamp: 21, content: [{ type: 'text', text: r0[0].text }] },
            delta: { base: 1, seq: 0, ...integrity(r0) },
        });
        window.emitOwnedStream(1, 'message_delta', {
            base: 1, seq: 1, ...integrity(r1),
            blocks: [{ i: 0, type: 'text', append: ' ok' }],
        });
    });
    await (0, fixtures_js_1.expect)(page.locator('#messages [data-streaming="true"]')).toContainText('Recovered ok');
    await page.evaluate(() => {
        window.emitOwnedStream(1, 'message_delta', {
            base: 1, seq: 9, len: 5, hash: '00000000',
            blocks: [{ i: 0, type: 'text', append: 'GAP' }],
        });
    });
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.streamSources.map(s => s.url))).toEqual([
        `http://original/api/sessions/${fixtures_js_1.ROOT}/stream?modes=full&delta=1`,
        `http://original/api/sessions/${fixtures_js_1.ROOT}/stream?modes=full&delta=1`,
        `http://original/api/sessions/${fixtures_js_1.ROOT}/stream?modes=full`,
    ]);
    // Once deltaDisabled, unsolicited message_delta frames (even if init still says delta: 1) are ignored without reconnecting.
    await page.evaluate(() => {
        window.emitOwnedStream(2, 'init', { turnInProgress: true, compacting: false, delta: 1 });
        window.emitOwnedStream(2, 'message_delta', {
            base: 1, seq: 1, len: 5, hash: '00000000',
            blocks: [{ i: 0, type: 'text', append: 'UNSOLICITED_AFTER_DISABLE' }],
        });
    });
    await (0, fixtures_js_1.expect)(page.locator('#messages [data-streaming="true"]')).not.toContainText('UNSOLICITED_AFTER_DISABLE');
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.streamSources.length)).toBe(3);
    await page.evaluate(() => window.ownedStream.dispose());
});
(0, fixtures_js_1.test)('deduplicated message_update render still installs validated delta base for subsequent appends', async ({ page, fleet }) => {
    await setup(page, fleet);
    await page.evaluate(() => {
        const integrity = (blocks) => {
            let hash = 0x811c9dc5, len = 0;
            const mix = (v) => { hash ^= v & 0xff; hash = Math.imul(hash, 0x01000193); };
            mix(blocks.length);
            for (const b of blocks) {
                mix(0x1f);
                mix(b.type === 'text' ? 1 : 2);
                const n = b.text.length;
                len += n;
                mix(n);
                mix(n >>> 8);
                mix(n >>> 16);
                for (let j = 0; j < n; j++) {
                    const c = b.text.charCodeAt(j);
                    mix(c);
                    mix(c >>> 8);
                }
            }
            return { len, hash: (hash >>> 0).toString(16).padStart(8, '0') };
        };
        window.streamEndpoint.token = null;
        window.ownedStream.start();
        window.emitOwnedStream(0, 'init', { turnInProgress: true, compacting: false, delta: 1 });
        window.emitOwnedStream(0, 'message_end', {
            message: { role: 'assistant', timestamp: 30, content: [{ type: 'text', text: 'Hello' }] },
        });
        const b0 = [{ type: 'text', text: 'Hello' }];
        const b1 = [{ type: 'text', text: 'Hello there' }];
        // Fresh base equal to the ended message suppresses the duplicate paint, yet installs the delta base.
        window.emitOwnedStream(0, 'message_update', {
            message: { role: 'assistant', timestamp: 30, content: [{ type: 'text', text: 'Hello' }] },
            delta: { base: 2, seq: 0, ...integrity(b0) },
        });
        window.emitOwnedStream(0, 'message_delta', {
            base: 2, seq: 1, ...integrity(b1),
            blocks: [{ i: 0, type: 'text', append: ' there' }],
        });
    });
    await (0, fixtures_js_1.expect)(page.locator('#messages [data-streaming="true"] .markdown-body')).toContainText('Hello there');
    (0, fixtures_js_1.expect)(await page.evaluate(() => window.streamSources.length)).toBe(1);
    await page.evaluate(() => window.ownedStream.dispose());
});
fixtures_js_1.test.describe('live SSE delta streaming and mid-stream reconnect', () => {
    fixtures_js_1.test.use({ instrumentApp: false, liveSessions: true });
    (0, fixtures_js_1.test)('streams deltas end-to-end, falls back on rewrite/toolCall, resyncs mid-stream reconnect, and matches persisted output', async ({ page, fleet }) => {
        const streamRes = page.waitForResponse(r => r.url().includes(`/api/sessions/${fixtures_js_1.ROOT}/stream`));
        const initCatchup = page.waitForResponse(r => r.url().includes(`/api/sessions/${fixtures_js_1.ROOT}/messages`) && new URL(r.url()).searchParams.has('after'));
        await fleet.select(fleet.self);
        const [res] = await Promise.all([streamRes, initCatchup]);
        (0, fixtures_js_1.expect)(new URL(res.url()).searchParams.get('delta')).toBe('1');
        const waitCoalesce = () => page.waitForTimeout(80);
        fleet.self.emit('turn_start', {});
        fleet.self.emit('message_update', {
            message: { role: 'assistant', timestamp: 500, content: [{ type: 'thinking', thinking: 'Checking ' }, { type: 'text', text: 'Part 1 नम' }] },
        });
        await (0, fixtures_js_1.expect)(page.locator('#messages [data-streaming="true"] .markdown-body')).toContainText('Part 1 नम');
        await waitCoalesce();
        // Append across both blocks + emoji.
        fleet.self.emit('message_update', {
            message: { role: 'assistant', timestamp: 500, content: [{ type: 'thinking', thinking: 'Checking files' }, { type: 'text', text: 'Part 1 नमस्ते 🚀' }] },
        });
        await (0, fixtures_js_1.expect)(page.locator('#messages [data-streaming="true"] .thinking-text')).toHaveText('Checking files');
        await (0, fixtures_js_1.expect)(page.locator('#messages [data-streaming="true"] .markdown-body')).toContainText('Part 1 नमस्ते 🚀');
        await waitCoalesce();
        // Non-append rewrite forces full frame.
        fleet.self.emit('message_update', {
            message: { role: 'assistant', timestamp: 500, content: [{ type: 'thinking', thinking: 'Updated plan' }, { type: 'text', text: 'Rewritten 🚀' }] },
        });
        await (0, fixtures_js_1.expect)(page.locator('#messages [data-streaming="true"] .thinking-text')).toHaveText('Updated plan');
        await (0, fixtures_js_1.expect)(page.locator('#messages [data-streaming="true"] .markdown-body')).toContainText('Rewritten 🚀');
        await waitCoalesce();
        // Mid-stream SSE disconnect + reconnect resyncs cleanly and accepts fresh base + subsequent delta.
        const reconnect = page.waitForResponse(r => r.url().includes(`/api/sessions/${fixtures_js_1.ROOT}/stream`));
        const reconnectInit = page.waitForResponse(r => r.url().includes(`/api/sessions/${fixtures_js_1.ROOT}/reviews`));
        (0, fixtures_js_1.expect)(await fleet.self.killStreams()).toBe(1);
        await Promise.all([reconnect, reconnectInit]);
        fleet.self.emit('message_update', {
            message: { role: 'assistant', timestamp: 500, content: [{ type: 'thinking', thinking: 'Updated plan' }, { type: 'text', text: 'Rewritten 🚀 after reconnect' }] },
        });
        await (0, fixtures_js_1.expect)(page.locator('#messages [data-streaming="true"] .markdown-body')).toContainText('Rewritten 🚀 after reconnect');
        await waitCoalesce();
        const finalMsg = {
            role: 'assistant', timestamp: 500,
            content: [
                { type: 'thinking', thinking: 'Updated plan' },
                { type: 'text', text: 'Rewritten 🚀 after reconnect — done!' },
                { type: 'toolCall', id: 'tc-live', name: 'Read', arguments: { path: 'README.md' } },
            ],
        };
        fleet.self.emit('message_update', { message: finalMsg });
        await (0, fixtures_js_1.expect)(page.locator('#messages [data-streaming="true"] .tool-call-name')).toHaveText('Read');
        await waitCoalesce();
        fleet.self.emit('message_end', { message: finalMsg }, { type: 'message', message: finalMsg });
        fleet.self.emit('turn_end', {});
        await (0, fixtures_js_1.expect)(page.locator('#messages [data-streaming="true"]')).toHaveCount(0);
        await (0, fixtures_js_1.expect)(page.locator('#messages .message.assistant')).toHaveCount(1);
        await (0, fixtures_js_1.expect)(page.locator('#messages .message.assistant .thinking-text')).toHaveText('Updated plan');
        await (0, fixtures_js_1.expect)(page.locator('#messages .message.assistant .markdown-body')).toContainText('Rewritten 🚀 after reconnect — done!');
        await (0, fixtures_js_1.expect)(page.locator('#messages .message.assistant .tool-call-name')).toHaveText('Read');
    });
});
