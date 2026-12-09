// Generated test/tool from test/browser/private-sessions.spec.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const fixtures_js_1 = require("./fixtures.js");
/** Every PIN-carrying request the page sends, to whichever host. */
function recordPinRequests(page) {
    const sent = [];
    page.on('request', request => {
        const url = new URL(request.url());
        if (url.pathname !== '/api/private-sessions/unlock' && url.pathname !== '/api/private-sessions/pin')
            return;
        sent.push({ origin: url.origin, path: url.pathname, body: JSON.parse(request.postData() || 'null') });
    });
    return sent;
}
(0, fixtures_js_1.test)('a PIN goes only to the host it is for: setting, unlocking and unlocking a second host each reach one host', async ({ page, fleet }) => {
    const { self, peer } = fleet;
    const set = await fetch(`${self.base}/api/private-sessions/pin`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: '4321' }) });
    (0, fixtures_js_1.expect)(set.status).toBe(200);
    const sent = recordPinRequests(page);
    // Settings saves to the chosen host only.
    await page.locator('.global-settings-btn').click();
    const hostPick = page.locator('#privatePinHost');
    await (0, fixtures_js_1.expect)(hostPick.locator('option')).toHaveCount(2);
    await (0, fixtures_js_1.expect)(page.locator('#privatePinStatus')).toHaveText('PIN set.');
    await page.locator('#privatePinCurrent').fill('4321');
    await hostPick.selectOption(peer.base);
    // A current PIN typed for one host is never carried to another.
    await (0, fixtures_js_1.expect)(page.locator('#privatePinCurrent')).toHaveValue('');
    await (0, fixtures_js_1.expect)(page.locator('#privatePinStatus')).toHaveText('No PIN set yet.');
    await page.locator('#privatePinNew').fill('5678');
    await page.locator('#privatePinSave').click();
    await (0, fixtures_js_1.expect)(page.locator('#privatePinStatus')).toContainText('PIN saved');
    (0, fixtures_js_1.expect)(sent).toEqual([{ origin: new URL(peer.base).origin, path: '/api/private-sessions/pin', body: { pin: '5678' } }]);
    await page.keyboard.press('Escape');
    // Unlocking asks one host, the serving one first.
    const eye = page.locator('#btnPrivateSessions');
    await eye.click();
    const unlockHost = page.locator('#privateUnlockHost');
    await (0, fixtures_js_1.expect)(unlockHost.locator('option')).toHaveCount(2);
    await (0, fixtures_js_1.expect)(page.locator('#privateUnlockHide')).toBeHidden();
    await page.locator('#privateUnlockPin').fill('4321');
    await page.locator('#privateUnlockForm button[type="submit"]').click();
    await (0, fixtures_js_1.expect)(eye).toHaveAttribute('aria-pressed', 'true');
    (0, fixtures_js_1.expect)(sent.slice(1)).toEqual([{ origin: new URL(self.base).origin, path: '/api/private-sessions/unlock', body: { pin: '4321' } }]);
    // The eye then offers the hosts still locked, beside hiding them all.
    await eye.click();
    await (0, fixtures_js_1.expect)(unlockHost.locator('option')).toHaveCount(1);
    await (0, fixtures_js_1.expect)(unlockHost).toHaveValue(peer.base);
    await (0, fixtures_js_1.expect)(page.locator('#privateUnlockHide')).toBeVisible();
    await page.locator('#privateUnlockPin').fill('5678');
    await page.locator('#privateUnlockForm button[type="submit"]').click();
    await (0, fixtures_js_1.expect)(page.locator('#privateUnlockModal')).toBeHidden();
    (0, fixtures_js_1.expect)(sent.slice(2)).toEqual([{ origin: new URL(peer.base).origin, path: '/api/private-sessions/unlock', body: { pin: '5678' } }]);
    // Every host unlocked: the eye hides them all again in one click.
    await Promise.all([page.waitForEvent('load'), eye.click()]);
    await (0, fixtures_js_1.expect)(eye).toHaveAttribute('aria-pressed', 'false');
    (0, fixtures_js_1.expect)(sent).toHaveLength(3);
});
