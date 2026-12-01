// Generated test/tool from test/browser/review-inbox.spec.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const test_1 = require("@playwright/test");
const node_child_process_1 = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test_env_js_1 = require("../test-env.js");
const helper_values_js_1 = require("../../lib/helper-values.js");
const HUB_LIVE = '2026-12-01T00-01-00-hub-live';
const DESK_LIVE = '2026-12-01T00-02-00-desk-live';
const CLIENT = { 'Content-Type': 'application/json', 'X-Pi-Dish-Client': '1' };
const deck = (title) => ({
    title,
    cards: [{ id: 'c1', title: 'Pick', context: 'One short paragraph.', questions: [{ id: 'q', type: 'choice', prompt: 'Pick one', options: ['a', 'b'], default: 'a' }] }],
});
async function startHost(label, settings, liveSessionId, started, logs) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), `pi-dish-inbox-${label}-`));
    const entry = { home };
    started.push(entry);
    const dish = path.join(home, '.pi/dish');
    fs.mkdirSync(dish, { recursive: true });
    fs.mkdirSync(path.join(home, 'tmux'), { recursive: true });
    fs.writeFileSync(path.join(dish, 'settings.json'), JSON.stringify({ hostLabel: label, ...settings }));
    const sessionDir = path.join(home, '.pi/agent/sessions/project');
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(path.join(sessionDir, `${liveSessionId}.jsonl`), [
        { type: 'session', cwd: `/fixture/${label}`, timestamp: '2026-12-01T00:00:00.000Z' },
        { type: 'message', message: { role: 'user', content: `${label} prompt` } },
    ].map(line => JSON.stringify(line)).join('\n') + '\n');
    const child = (0, node_child_process_1.fork)(path.join(__dirname, '../fixtures/browser-server.js'), [], {
        env: {
            ...(0, test_env_js_1.sanitizeTestEnv)(), HOME: home, TMUX_TMPDIR: path.join(home, 'tmux'),
            PI_DISH_BOTS: 'off', PI_DISH_INDEX_SYNC_BUDGET: '1000', PI_DISH_TEST_LIVE_SESSION: liveSessionId,
        },
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    entry.child = child;
    for (const stream of [child.stdout, child.stderr])
        stream?.on('data', (chunk) => logs.push(`${label}: ${chunk}`));
    const base = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${label} startup timed out`)), 15000);
        child.once('exit', code => { clearTimeout(timer); reject(new Error(`${label} exited (${code})`)); });
        child.once('message', (message) => {
            clearTimeout(timer);
            if ((0, helper_values_js_1.record)(message) && typeof message.base === 'string')
                resolve(message.base);
            else
                reject(new Error(`${label} invalid base`));
        });
    });
    const descriptor = await (await fetch(`${base}/api/host`)).json();
    if (!(0, helper_values_js_1.record)(descriptor) || typeof descriptor.hostId !== 'string')
        throw new Error(`${label} descriptor lacks hostId`);
    return { home, base, localhostBase: `http://localhost:${new URL(base).port}`, hostId: descriptor.hostId };
}
async function stopHosts(started) {
    await Promise.all(started.map(async ({ child, home }) => {
        if (child && child.exitCode === null && child.signalCode === null) {
            await new Promise(resolve => {
                const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
                child.once('exit', () => { clearTimeout(timer); resolve(); });
                child.kill('SIGTERM');
            });
        }
        fs.rmSync(home, { recursive: true, force: true });
    }));
}
async function post(url, body) {
    const res = await fetch(url, { method: 'POST', headers: CLIENT, body: JSON.stringify(body) });
    const payload = await res.json();
    if (!res.ok || !(0, helper_values_js_1.record)(payload))
        throw new Error(`POST ${url} failed (${res.status}): ${JSON.stringify(payload)}`);
    return payload;
}
async function createReview(base, sessionId, title) {
    const payload = await post(`${base}/api/sessions/${encodeURIComponent(sessionId)}/reviews`, deck(title));
    if (!(0, helper_values_js_1.record)(payload.review) || typeof payload.review.id !== 'string')
        throw new Error('review id missing');
    return payload.review.id;
}
(0, test_1.test)('review inbox on a phone: fleet counts, per-bot chips, child rows, in-app Back, and answered rows leave', async ({ page }, testInfo) => {
    const started = [];
    const logs = [];
    try {
        const hub = await startHost('beelink', { bots: true }, HUB_LIVE, started, logs);
        const fleetList = await (await fetch(`${hub.base}/api/bots`)).json();
        const fleet = (0, helper_values_js_1.record)(fleetList) && Array.isArray(fleetList.bots) ? fleetList.bots.find(bot => (0, helper_values_js_1.record)(bot) && bot.name === 'Fleet') : null;
        if (!(0, helper_values_js_1.record)(fleet) || typeof fleet.id !== 'string' || typeof fleet.sessionId !== 'string')
            throw new Error('Fleet bot missing');
        await fetch(`${hub.base}/api/bots`, { method: 'POST', headers: CLIENT, body: JSON.stringify({ name: 'Scout', identity: 'You are Scout.' }) });
        const listed = await (await fetch(`${hub.base}/api/bots`)).json();
        const scout = (0, helper_values_js_1.record)(listed) && Array.isArray(listed.bots) ? listed.bots.find(bot => (0, helper_values_js_1.record)(bot) && bot.name === 'Scout') : null;
        if (!(0, helper_values_js_1.record)(scout) || typeof scout.id !== 'string' || typeof scout.sessionId !== 'string')
            throw new Error('Scout bot missing');
        // A bot's route is known once its session mirror exists.
        const mirrors = path.join(hub.home, '.pi/dish/bots/sessions');
        fs.mkdirSync(mirrors, { recursive: true });
        for (const id of [fleet.id, scout.id]) {
            const file = path.join(mirrors, `${id}.jsonl`);
            if (!fs.existsSync(file))
                fs.writeFileSync(file, JSON.stringify({ type: 'session', version: 3, id, cwd: hub.home, timestamp: '2026-12-01T00:00:00.000Z' }) + '\n');
        }
        const desktop = await startHost('desktop', { remotes: [{ name: 'beelink', url: hub.base }] }, DESK_LIVE, started, logs);
        await createReview(hub.base, fleet.sessionId, 'Fleet: pick a parser');
        await createReview(hub.base, scout.sessionId, 'Scout: approve the plan');
        await createReview(hub.base, fleet.sessionId, 'Blocked: Fleet needs the key');
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(desktop.localhostBase);
        // The phone badge shows on the empty state without opening the drawer.
        const emptyBadge = page.locator('#emptyState .review-inbox-btn .review-inbox-badge');
        await (0, test_1.expect)(emptyBadge).toBeVisible();
        await (0, test_1.expect)(emptyBadge).toHaveText('3');
        await (0, test_1.expect)(page.locator('.sidebar')).not.toHaveClass(/\bopen\b/);
        await page.getByRole('button', { name: 'Open session list' }).first().click();
        await (0, test_1.expect)(page.locator('#btnReviewInbox .review-inbox-badge')).toHaveText('3');
        await (0, test_1.expect)(page.locator('.bots-header .review-count-chip')).toHaveText('◆ 3');
        await (0, test_1.expect)(page.locator(`.bot-node[data-bot-id="${fleet.id}"] .review-count-chip`)).toHaveText('◆ 2');
        await (0, test_1.expect)(page.locator(`.bot-node[data-bot-id="${scout.id}"] .review-count-chip`)).toHaveText('◆ 1');
        // Child rows sit under their owning bot, and are not session rows.
        await (0, test_1.expect)(page.locator(`.bot-node[data-bot-id="${fleet.id}"] .sidebar-review-row`)).toHaveCount(2);
        await (0, test_1.expect)(page.locator(`.bot-node[data-bot-id="${scout.id}"] .sidebar-review-row`)).toHaveCount(1);
        await (0, test_1.expect)(page.locator('.sidebar-review-row.session-item')).toHaveCount(0);
        // Reviews on a live peer session and a live local session.
        const peerReview = await createReview(hub.base, HUB_LIVE, 'Peer: confirm deploy');
        const localReview = await createReview(desktop.base, DESK_LIVE, 'Local: choose a name');
        // The inbox: full screen, blocked first, then oldest; opening refreshes at once.
        await page.locator('#btnReviewInbox').click();
        const inbox = page.locator('#reviewInboxView');
        await (0, test_1.expect)(inbox).toBeVisible();
        const rows = inbox.locator('.review-inbox-row .review-inbox-row-title');
        await (0, test_1.expect)(rows).toHaveText([
            'BlockedBlocked: Fleet needs the key', 'Fleet: pick a parser', 'Scout: approve the plan', 'Peer: confirm deploy', 'Local: choose a name',
        ]);
        // Back closes the takeover and stays in the app.
        await page.goBack();
        await (0, test_1.expect)(inbox).toBeHidden();
        await (0, test_1.expect)(page).toHaveURL(`${desktop.localhostBase}/`);
        await (0, test_1.expect)(page.locator('#emptyState')).toBeVisible();
        await (0, test_1.expect)(emptyBadge).toHaveText('5');
        // Child rows under the peer and local live sessions; the peer one keyed by the peer host.
        await page.getByRole('button', { name: 'Open session list' }).first().click();
        const peerRow = page.locator(`.sidebar-review-row[data-review-id="${peerReview}"]`);
        await (0, test_1.expect)(peerRow).toHaveAttribute('data-review-host', hub.hostId);
        (0, test_1.expect)(await peerRow.evaluate((row, id) => row.previousElementSibling?.matches(`.session-item[data-id="${id}"]`), HUB_LIVE)).toBe(true);
        const localRow = page.locator(`.sidebar-review-row[data-review-id="${localReview}"]`);
        (0, test_1.expect)(await localRow.evaluate((row, id) => row.previousElementSibling?.matches(`.session-item[data-id="${id}"]`), DESK_LIVE)).toBe(true);
        // Tapping the row opens its session at the deck; answering removes the row and lowers the counts.
        await localRow.click();
        const localDeck = page.locator(`.review-deck[data-review-id="${localReview}"]`);
        await (0, test_1.expect)(localDeck).toBeInViewport();
        const headerBadge = page.locator('.session-header .review-inbox-btn .review-inbox-badge');
        await (0, test_1.expect)(headerBadge).toBeVisible();
        await (0, test_1.expect)(headerBadge).toHaveText('5');
        await localDeck.locator('[data-review-action="submit"]').first().click();
        await (0, test_1.expect)(headerBadge).toHaveText('4');
        await (0, test_1.expect)(localRow).toHaveCount(0);
        // Back from a session-opened inbox also stays put.
        await page.locator('.session-header .review-inbox-btn').click();
        await (0, test_1.expect)(inbox).toBeVisible();
        await (0, test_1.expect)(rows).toHaveCount(4);
        await page.goBack();
        await (0, test_1.expect)(inbox).toBeHidden();
        await (0, test_1.expect)(page).toHaveURL(`${desktop.localhostBase}/`);
        await (0, test_1.expect)(page.locator('#sessionView')).toBeVisible();
    }
    finally {
        await stopHosts(started);
        if (testInfo.status !== testInfo.expectedStatus)
            await testInfo.attach('server-output', { body: logs.join(''), contentType: 'text/plain' });
    }
});
