// Generated test/tool from test/browser/fixtures.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CHILD = exports.ROOT = exports.expect = exports.test = void 0;
exports.requiredRoute = requiredRoute;
exports.heldRoute = heldRoute;
const test_1 = require("@playwright/test");
Object.defineProperty(exports, "expect", { enumerable: true, get: function () { return test_1.expect; } });
const node_child_process_1 = require("node:child_process");
const node_events_1 = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const test_env_js_1 = require("../test-env.js");
const helper_values_js_1 = require("../../lib/helper-values.js");
const browser_app_js_1 = require("../fixtures/browser-app.js");
const ROOT = '2026-09-09T00-00-00-shared-root';
exports.ROOT = ROOT;
const CHILD = '2026-09-09T00-01-00-shared-child';
exports.CHILD = CHILD;
function requiredRoute(route) {
    if (!route)
        throw new Error('Expected a held Playwright route');
    return route;
}
// Holds the next matching request so the test can change selection first.
function heldRoute() {
    let settle;
    const received = new Promise(resolve => { settle = resolve; });
    return { received, hold: route => settle(route) };
}
async function startHost(label, logs, started, liveSessions, compileCache) {
    const home = (0, test_env_js_1.createTestTempDir)('pi-dish-browser-');
    const token = `browser-fixture-${label}`;
    const stopping = { home };
    started.push(stopping); // Register before setup so partial failures also clean up.
    const dish = path.join(home, '.pi/dish');
    fs.mkdirSync(dish, { recursive: true });
    if (label === 'peer')
        fs.writeFileSync(path.join(dish, 'token'), token);
    const dir = path.join(home, '.pi/agent/sessions/project');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(path.join(home, 'tmux'));
    for (const id of [ROOT, CHILD]) {
        const header = { type: 'session', cwd: '/fixture/project', timestamp: '2026-09-09T00:00:00.000Z' };
        if (id === CHILD)
            header.parentSession = path.join(dir, `${ROOT}.jsonl`);
        fs.writeFileSync(path.join(dir, `${id}.jsonl`), [
            header,
            { type: 'message', message: { role: 'user', content: `${label} ${id === ROOT ? 'root' : 'child'} transcript` } },
        ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
    }
    const child = (0, node_child_process_1.fork)(path.join(__dirname, '../fixtures/browser-server.js'), [compileCache], {
        env: { ...(0, test_env_js_1.sanitizeTestEnv)(), HOME: home, TMUX_TMPDIR: path.join(home, 'tmux'),
            PI_DISH_INDEX_SYNC_BUDGET: '1000',
            ...(liveSessions ? { PI_DISH_TEST_LIVE_SESSION: ROOT } : {}),
            PI_DISH_OMP_COMMAND: `${process.execPath} ${path.join(__dirname, '../fixtures/fake-omp-export.js')}` },
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    stopping.child = child;
    for (const stream of [child.stdout, child.stderr]) {
        stream?.on('data', (data) => logs.push(`${label}: ${data}`));
    }
    const commands = [];
    child.on('message', (event) => {
        if (!(0, helper_values_js_1.record)(event))
            throw new Error('Browser host sent an invalid event');
        if (event.type === 'command') {
            if (!(0, helper_values_js_1.record)(event.message))
                throw new Error('Browser host sent an invalid command');
            commands.push(event.message);
        }
    });
    const emit = (event, data, entry) => child.send({ event, data, entry });
    async function killStreams() {
        const replies = (0, node_events_1.on)(child, 'message', { signal: AbortSignal.timeout(5000) });
        child.send({ control: 'kill-streams' });
        for await (const [reply] of replies) {
            if ((0, helper_values_js_1.record)(reply) && reply.type === 'streams-killed' && typeof reply.count === 'number')
                return reply.count;
        }
        throw new Error(`${label} closed before acknowledging the SSE drop`);
    }
    const base = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${label} startup timed out`)), 15000);
        const failed = (err) => { clearTimeout(timer); reject(err); };
        child.once('error', failed);
        child.once('exit', (code) => failed(new Error(`${label} exited (${code})`)));
        child.once('message', (message) => { if (!(0, helper_values_js_1.record)(message) || typeof message.base !== 'string')
            return failed(new Error(`${label} returned an invalid base URL`)); clearTimeout(timer); resolve(message.base); });
    });
    const response = await fetch(`${base}/api/host`);
    if (!response.ok)
        throw new Error(`${label} descriptor: ${response.status}`);
    const descriptor = await response.json();
    if (!(0, helper_values_js_1.record)(descriptor))
        throw new Error(`${label} descriptor is invalid`);
    if (typeof descriptor.hostId !== 'string')
        throw new Error(`${label} descriptor lacks hostId`);
    return { home, label, token, child, commands, emit, killStreams, base, hostId: descriptor.hostId };
}
async function stopHost(host) {
    const child = host.child;
    if (child && child.exitCode === null && child.signalCode === null) {
        await new Promise(resolve => {
            const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
            child.once('exit', () => { clearTimeout(timer); resolve(); });
            child.kill('SIGTERM');
        });
    }
    fs.rmSync(host.home, { recursive: true, force: true });
}
// A worker can boot the next pair while its current test drives the page.
// Each pair is handed out once; there is no reset/reuse of a running server.
function prepareFleet(liveSessions, compileCache) {
    const hosts = [], logs = [];
    const ready = Promise.all([
        startHost('self', logs, hosts, liveSessions, compileCache),
        startHost('peer', logs, hosts, liveSessions, compileCache),
    ]).then(([self, peer]) => ({ self, peer }), (error) => ({ error }));
    return { liveSessions, ready, logs, async close() { await Promise.all(hosts.map(stopHost)); } };
}
const test = test_1.test.extend({
    freshFleet: [async ({}, use) => {
            const compileCache = (0, test_env_js_1.createTestTempDir)('pi-dish-browser-');
            let spare;
            try {
                await use(async (liveSessions) => {
                    if (spare && spare.liveSessions !== liveSessions) {
                        await spare.close();
                        spare = undefined;
                    }
                    const current = spare ??= prepareFleet(liveSessions, compileCache);
                    const pair = await current.ready;
                    if ('error' in pair) {
                        await current.close();
                        spare = undefined;
                        throw new Error(`Fleet startup failed:\n${current.logs.join('')}`, { cause: pair.error });
                    }
                    spare = prepareFleet(liveSessions, compileCache);
                    return { ...pair, logs: current.logs, close: current.close };
                });
            }
            finally {
                await spare?.close();
                fs.rmSync(compileCache, { recursive: true, force: true });
            }
        }, { scope: 'worker' }],
    liveSessions: [false, { option: true }],
    instrumentApp: [true, { option: true }],
    fleet: async ({ freshFleet, page, liveSessions, instrumentApp }, use, testInfo) => {
        const { self, peer, logs, close } = await freshFleet(liveSessions);
        const errors = [];
        page.on('pageerror', (error) => errors.push(error.message));
        try {
            if (instrumentApp)
                await (0, browser_app_js_1.installFixtureApp)(page);
            // The peer reads its origin allowlist on request. Both ephemeral ports
            // can be allocated by the servers themselves before either is visited.
            fs.writeFileSync(path.join(peer.home, '.pi/dish/settings.json'), JSON.stringify({ allowedOrigins: [self.base] }));
            await page.addInitScript(({ entry, instrumentApp }) => {
                // Tests that need registry/list facts replace the list snapshot through
                // its actual writer; mutation/transcript patches deliberately cannot.
                if (instrumentApp)
                    window.fixtureSessionListPatch = (id, fields, host = fixtureApp.features.sessionState.sessionHostId(id)) => {
                        const parts = new Map();
                        for (const kind of ['active', 'previous']) {
                            for (const row of fixtureApp.features.sessionState.sessions[kind]) {
                                const key = row.host || null;
                                if (!parts.has(key))
                                    parts.set(key, { hostId: key, active: [], previous: [] });
                                const part = fixtureElement(parts.get(key), 'browser host session partition');
                                part[kind].push(row.id === id && key === (host || null) ? { ...row, ...fields } : row);
                            }
                        }
                        fixtureApp.features.sessionState.setSessionLists([...parts.values()]);
                    };
                localStorage.setItem('pi-dish-hosts', JSON.stringify([entry]));
            }, { entry: { base: peer.base, hostId: peer.hostId, label: peer.label, token: peer.token }, instrumentApp });
            await page.goto(self.base);
            await page.locator('#tabAll').click();
            await (0, test_1.expect)(page.locator(`.session-item[data-id="${ROOT}"]`)).toHaveCount(2);
            const row = (host, id = ROOT) => page.locator(`.session-item[data-id="${id}"][data-host="${host.hostId}"]`);
            const select = async (host, id = ROOT) => {
                if (instrumentApp)
                    return page.evaluate(({ id, host }) => fixtureApp.features.sessionView.select(id, { host }), { id, host: host.hostId });
                await row(host, id).click();
                await (0, test_1.expect)(row(host, id)).toHaveClass(/\bactive\b/);
            };
            await use({ self, peer, select, row });
        }
        finally {
            await close();
            if (testInfo.status !== testInfo.expectedStatus) {
                await testInfo.attach('server-output', { body: logs.join(''), contentType: 'text/plain' });
            }
        }
    },
});
exports.test = test;
