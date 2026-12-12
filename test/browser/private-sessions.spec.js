// Generated test/tool from test/browser/private-sessions.spec.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const fixtures_js_1 = require("./fixtures.js");
/** Every PIN-carrying request the page sends, to whichever host, directly or through a hub's `/hosts/:name/api` relay. */
function recordPinRequests(page) {
    const sent = [];
    page.on('request', request => {
        const url = new URL(request.url());
        if (!/^(?:\/hosts\/[^/]+)?\/api\/private-sessions\/(?:unlock|pin)$/.test(url.pathname))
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
    await page.locator('#privatePinNew').fill('1111');
    await (0, fixtures_js_1.expect)(hostPick.locator('option')).toHaveText([/^.+ \(this host\)$/, `${peer.label} (${new URL(peer.base).host})`]);
    await hostPick.selectOption(peer.base);
    // PINs typed for one host are never carried to another.
    await (0, fixtures_js_1.expect)(page.locator('#privatePinCurrent')).toHaveValue('');
    await (0, fixtures_js_1.expect)(page.locator('#privatePinNew')).toHaveValue('');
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
    await page.locator('#privateUnlockPin').fill('9999');
    await unlockHost.selectOption(peer.base);
    await (0, fixtures_js_1.expect)(page.locator('#privateUnlockPin')).toHaveValue('');
    await unlockHost.selectOption({ index: 0 });
    await page.locator('#privateUnlockPin').fill('4321');
    await page.locator('#privateUnlockForm button[type="submit"]').click();
    await (0, fixtures_js_1.expect)(eye).toHaveAttribute('aria-pressed', 'true');
    (0, fixtures_js_1.expect)(sent.slice(1)).toEqual([{ origin: new URL(self.base).origin, path: '/api/private-sessions/unlock', body: { pin: '4321' } }]);
    // The eye then offers the hosts still locked, beside hiding them all.
    await eye.click();
    await (0, fixtures_js_1.expect)(unlockHost.locator('option')).toHaveCount(1);
    await (0, fixtures_js_1.expect)(unlockHost).toHaveValue(peer.base);
    // Even alone, a host other than this one is named.
    await (0, fixtures_js_1.expect)(unlockHost).toBeVisible();
    await (0, fixtures_js_1.expect)(page.locator('#privateUnlockHide')).toBeVisible();
    await (0, fixtures_js_1.expect)(page.locator('#privateUnlockHide')).toHaveText('Hide on all hosts and reload');
    // Hide sits on its own row and leaves the PIN field its width.
    (0, fixtures_js_1.expect)((await page.locator('#privateUnlockPin').boundingBox())?.width).toBeGreaterThan(200);
    await page.locator('#privateUnlockPin').fill('5678');
    await page.locator('#privateUnlockForm button[type="submit"]').click();
    await (0, fixtures_js_1.expect)(page.locator('#privateUnlockModal')).toBeHidden();
    (0, fixtures_js_1.expect)(sent.slice(2)).toEqual([{ origin: new URL(peer.base).origin, path: '/api/private-sessions/unlock', body: { pin: '5678' } }]);
    // Every host unlocked: the eye hides them all again in one click.
    await Promise.all([page.waitForEvent('load'), eye.click()]);
    await (0, fixtures_js_1.expect)(eye).toHaveAttribute('aria-pressed', 'false');
    (0, fixtures_js_1.expect)(sent).toHaveLength(3);
});
(0, fixtures_js_1.test)('Unlock from a review asks only that review\u2019s host: a host that is gone opens no PIN prompt', async ({ page, fleet }) => {
    const { self } = fleet;
    const sent = recordPinRequests(page);
    await page.goto(`${self.base}/?review=0f0e0d0c-0b0a-4908-8706-050403020100~rv_0123456789abcdef`);
    const unlock = page.locator('.review-view [data-review-view="unlock"]');
    await (0, fixtures_js_1.expect)(unlock).toBeVisible();
    await unlock.click();
    await (0, fixtures_js_1.expect)(page.locator('.ext-ui-toast')).toContainText('0f0e0d0c-0b0a-4908-8706-050403020100 unavailable');
    await (0, fixtures_js_1.expect)(page.locator('#privateUnlockModal')).toBeHidden();
    (0, fixtures_js_1.expect)(sent).toEqual([]);
});
(0, fixtures_js_1.test)('a redirect never carries the PIN onward: the unlock fails instead of following it', async ({ page, fleet }) => {
    const { self, peer } = fleet;
    const sent = recordPinRequests(page);
    await page.route(`${self.base}/api/private-sessions/unlock`, route => route.fulfill({ status: 307, headers: { Location: `${peer.base}/api/private-sessions/unlock` } }));
    await page.locator('#btnPrivateSessions').click();
    await page.locator('#privateUnlockPin').fill('4321');
    await page.locator('#privateUnlockForm button[type="submit"]').click();
    await (0, fixtures_js_1.expect)(page.locator('#privateUnlockStatus')).not.toHaveText(/^(?:Unlocking…)?$/);
    await (0, fixtures_js_1.expect)(page.locator('#btnPrivateSessions')).toHaveAttribute('aria-pressed', 'false');
    (0, fixtures_js_1.expect)(sent.map(request => request.origin)).toEqual([new URL(self.base).origin]);
});
