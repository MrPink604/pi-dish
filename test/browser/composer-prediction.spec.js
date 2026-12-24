// Generated test/tool from test/browser/composer-prediction.spec.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const fixtures_js_1 = require("./fixtures.js");
fixtures_js_1.test.use({ liveSessions: true });
/** Delivers the server's event on the page's real stream. */
async function predict(page, id, text) {
    await page.waitForFunction(() => fixtureApp.features.messageStreamController.source?.readyState === EventSource.OPEN);
    await page.evaluate(data => {
        fixtureElement(fixtureApp.features.messageStreamController.source, 'session stream').dispatchEvent(new MessageEvent('prompt_prediction', { data }));
    }, JSON.stringify({ id, text }));
}
const sends = (host) => host.commands.filter(({ command }) => ['prompt', 'steer', 'follow_up', 'command'].includes(String(command)));
(0, fixtures_js_1.test)('a tap or → puts the prediction in the composer as plain text and never sends it', async ({ page, fleet }) => {
    await fleet.select(fleet.self);
    const row = page.locator('#composerPrediction'), input = page.locator('#promptInput');
    await predict(page, 'p0', 'x'.repeat(501));
    await (0, fixtures_js_1.expect)(row).toBeHidden();
    const text = 'Run the <img src=x onerror=alert(1)> tests', status = page.locator('#composerPredictionStatus');
    await (0, fixtures_js_1.expect)(status).toHaveText('');
    await predict(page, 'p1', text);
    await (0, fixtures_js_1.expect)(status).toContainText('Press Right Arrow');
    await (0, fixtures_js_1.expect)(row.locator('.composer-prediction-text')).toHaveText(text);
    await (0, fixtures_js_1.expect)(row.locator('img')).toHaveCount(0);
    await row.click();
    await (0, fixtures_js_1.expect)(input).toHaveValue(text);
    await (0, fixtures_js_1.expect)(input).toBeFocused();
    await (0, fixtures_js_1.expect)(row).toBeHidden();
    await fixtures_js_1.expect.poll(() => page.evaluate(() => localStorage.getItem(fixtureApp.features.composerDrafts.draftKey(fixtureElement(fixtureApp.features.composerDrafts.key, 'composer key'))))).toBe(text);
    await input.fill('');
    await (0, fixtures_js_1.expect)(row).toBeVisible();
    await (0, fixtures_js_1.expect)(status).toHaveText('');
    await input.press('Tab');
    await (0, fixtures_js_1.expect)(input).not.toBeFocused();
    await (0, fixtures_js_1.expect)(input).toHaveValue('');
    await input.press('ArrowRight');
    await (0, fixtures_js_1.expect)(input).toHaveValue(text);
    // The user's own Enter is the only send; an earlier one would have arrived before it.
    await input.press('Enter');
    await (0, fixtures_js_1.expect)(input).toHaveValue('');
    await fixtures_js_1.expect.poll(() => sends(fleet.self).length).toBeGreaterThan(0);
    (0, fixtures_js_1.expect)(sends(fleet.self)).toHaveLength(1);
});
(0, fixtures_js_1.test)('Enter held on the suggestion accepts it once; only a fresh Enter sends', async ({ page, fleet }) => {
    await fleet.select(fleet.self);
    const row = page.locator('#composerPrediction'), input = page.locator('#promptInput');
    await predict(page, 'p1', 'Run the tests');
    await row.focus();
    await page.keyboard.down('Enter');
    await (0, fixtures_js_1.expect)(input).toBeFocused();
    for (let repeat = 0; repeat < 3; repeat++)
        await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await (0, fixtures_js_1.expect)(input).toHaveValue('Run the tests');
    // Shift+Enter still writes newlines, held or not.
    await page.keyboard.down('Shift');
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await page.keyboard.up('Shift');
    await (0, fixtures_js_1.expect)(input).toHaveValue('Run the tests\n\n');
    (0, fixtures_js_1.expect)(sends(fleet.self)).toEqual([]);
    await input.press('Enter');
    await (0, fixtures_js_1.expect)(input).toHaveValue('');
    await fixtures_js_1.expect.poll(() => sends(fleet.self).length).toBeGreaterThan(0);
    (0, fixtures_js_1.expect)(sends(fleet.self)).toHaveLength(1);
});
(0, fixtures_js_1.test)('a lost or ended stream withdraws the prediction until the next one replays it', async ({ page, fleet }) => {
    await fleet.select(fleet.self);
    const row = page.locator('#composerPrediction'), status = page.locator('#composerPredictionStatus');
    await predict(page, 'p1', 'Run the tests');
    await (0, fixtures_js_1.expect)(row).toBeVisible();
    const lost = await page.evaluateHandle(() => fixtureApp.features.messageStreamController.source);
    (0, fixtures_js_1.expect)(await fleet.self.killStreams()).toBe(1);
    await (0, fixtures_js_1.expect)(row).toBeHidden();
    // The whole next turn is missed, and it left no prediction to replay.
    fleet.self.emit('turn_start', {});
    fleet.self.emit('agent_end', {});
    await page.waitForFunction(lost => {
        const source = fixtureApp.features.messageStreamController.source;
        return source !== lost && source?.readyState === EventSource.OPEN;
    }, lost);
    await (0, fixtures_js_1.expect)(row).toBeHidden();
    (0, fixtures_js_1.expect)(await page.evaluate(() => fixtureApp.features.composerPrediction.accept())).toBe(false);
    await predict(page, 'p1', 'Run the tests');
    await (0, fixtures_js_1.expect)(row).toBeVisible(); // a plain reconnect's replay
    await (0, fixtures_js_1.expect)(status).toHaveText('');
    for (const event of ['session_ended', 'stream_error']) {
        await page.evaluate(event => {
            fixtureElement(fixtureApp.features.messageStreamController.source, 'session stream').dispatchEvent(new MessageEvent(event, { data: '{}' }));
        }, event);
        await (0, fixtures_js_1.expect)(row).toBeHidden();
        (0, fixtures_js_1.expect)(await page.evaluate(() => fixtureApp.features.composerPrediction.accept())).toBe(false);
        await page.evaluate(() => { void fixtureApp.features.messageStreamController.start(); });
        await predict(page, 'p1', 'Run the tests');
        await (0, fixtures_js_1.expect)(row).toBeVisible();
    }
    // Something sent while disconnected spends it all the same.
    await page.evaluate(() => {
        fixtureApp.features.messageStreamController.stop();
        fixtureApp.features.composerPrediction.sent();
        void fixtureApp.features.messageStreamController.start();
    });
    await predict(page, 'p1', 'Run the tests');
    await (0, fixtures_js_1.expect)(row).toBeHidden();
});
(0, fixtures_js_1.test)('a send spends only the prediction of the session it went to', async ({ page, fleet }) => {
    const row = page.locator('#composerPrediction'), input = page.locator('#promptInput');
    const send = async (host) => {
        await input.fill('Something else');
        await input.press('Enter');
        await fixtures_js_1.expect.poll(() => sends(host).length).toBe(1);
        host.emit('turn_start', {});
        host.emit('agent_end', {});
        await fixtures_js_1.expect.poll(() => page.evaluate(() => fixtureApp.features.sessionActivity.turn)).toBe(false);
    };
    await fleet.select(fleet.self);
    await predict(page, 'p1', 'Run the tests');
    await (0, fixtures_js_1.expect)(row).toBeVisible();
    await fleet.select(fleet.peer);
    await (0, fixtures_js_1.expect)(row).toBeHidden();
    await send(fleet.peer);
    await fleet.select(fleet.self);
    await predict(page, 'p1', 'Run the tests');
    await (0, fixtures_js_1.expect)(row).toBeVisible();
    await send(fleet.self);
    await fleet.select(fleet.peer);
    await predict(page, 'p2', 'Commit it');
    await (0, fixtures_js_1.expect)(row).toBeVisible();
    await fleet.select(fleet.self);
    await predict(page, 'p1', 'Run the tests');
    await (0, fixtures_js_1.expect)(row).toBeHidden();
});
(0, fixtures_js_1.test)('typed text, a draft or an attachment is never replaced', async ({ page, fleet }) => {
    await fleet.select(fleet.self);
    const row = page.locator('#composerPrediction'), input = page.locator('#promptInput');
    await input.fill('ab');
    await predict(page, 'p1', 'Run the tests');
    await (0, fixtures_js_1.expect)(row).toBeHidden();
    await input.press('Home');
    await input.press('ArrowRight');
    (0, fixtures_js_1.expect)(await page.evaluate(() => fixtureApp.features.composerPrediction.accept())).toBe(false);
    await (0, fixtures_js_1.expect)(input).toHaveValue('ab');
    await input.fill('');
    await (0, fixtures_js_1.expect)(row).toBeVisible();
    await page.evaluate(() => { fixtureApp.features.composerDrafts.images.replace(fixtureElement(fixtureApp.features.composerDrafts.key, 'composer key'), [{ data: 'iVBORw0KGgo=', mimeType: 'image/png' }]); });
    (0, fixtures_js_1.expect)(await page.evaluate(() => fixtureApp.features.composerPrediction.accept())).toBe(false);
    await (0, fixtures_js_1.expect)(input).toHaveValue('');
    await (0, fixtures_js_1.expect)(row).toBeHidden();
});
(0, fixtures_js_1.test)('a new turn, a send or another session drops the prediction, and a late one is ignored', async ({ page, fleet }) => {
    await fleet.select(fleet.self);
    const row = page.locator('#composerPrediction'), input = page.locator('#promptInput');
    await predict(page, 'p1', 'Run the tests');
    await (0, fixtures_js_1.expect)(row).toBeVisible();
    fleet.self.emit('turn_start', {});
    await (0, fixtures_js_1.expect)(row).toBeHidden();
    await predict(page, 'p1', 'Run the tests');
    await (0, fixtures_js_1.expect)(row).toBeHidden();
    fleet.self.emit('agent_end', {});
    await fixtures_js_1.expect.poll(() => page.evaluate(() => fixtureApp.features.sessionActivity.turn)).toBe(false);
    await (0, fixtures_js_1.expect)(row).toBeHidden();
    await predict(page, 'p2', 'Commit it');
    await (0, fixtures_js_1.expect)(row).toBeVisible();
    await input.fill('Something else');
    await input.press('Enter');
    await fixtures_js_1.expect.poll(() => sends(fleet.self).length).toBe(1);
    fleet.self.emit('turn_start', {});
    fleet.self.emit('agent_end', {});
    await fixtures_js_1.expect.poll(() => page.evaluate(() => fixtureApp.features.sessionActivity.turn)).toBe(false);
    await predict(page, 'p2', 'Commit it');
    await (0, fixtures_js_1.expect)(row).toBeHidden(); // a reconnect replays it
    await predict(page, 'p3', 'Push it');
    await (0, fixtures_js_1.expect)(row).toBeVisible();
    const owner = await page.evaluate(() => fixtureElement(fixtureApp.features.sessionState.captureSelection(), 'self owner'));
    await fleet.select(fleet.peer);
    await (0, fixtures_js_1.expect)(row).toBeHidden();
    await page.evaluate(owner => { fixtureApp.features.composerPrediction.offer({ id: 'p4', text: 'Meant for self' }, owner); }, owner);
    await (0, fixtures_js_1.expect)(row).toBeHidden();
    await (0, fixtures_js_1.expect)(input).toHaveValue('');
    await predict(page, 'p5', 'Peer prompt');
    await (0, fixtures_js_1.expect)(row).toContainText('Peer prompt');
    (0, fixtures_js_1.expect)(sends(fleet.peer)).toEqual([]);
});
(0, fixtures_js_1.test)('a long prediction stays inside a phone-width composer', async ({ page, fleet }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await fleet.select(fleet.self, fixtures_js_1.ROOT);
    await predict(page, 'p1', 'word '.repeat(99).trim());
    const box = await page.locator('#composerPrediction').boundingBox();
    if (!box)
        throw new Error('Missing prediction row');
    (0, fixtures_js_1.expect)(box.x).toBeGreaterThanOrEqual(0);
    (0, fixtures_js_1.expect)(box.x + box.width).toBeLessThanOrEqual(390);
    (0, fixtures_js_1.expect)(box.height).toBeGreaterThanOrEqual(44);
    (0, fixtures_js_1.expect)(box.height).toBeLessThan(70);
    await (0, fixtures_js_1.expect)(page.locator('#composerPrediction')).toHaveCSS('font-size', '14px');
});
