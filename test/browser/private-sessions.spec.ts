import type { Page } from '@playwright/test';
import { test, expect } from './fixtures.js';

interface PinRequest { origin: string; path: string; body: unknown }

/** Every PIN-carrying request the page sends, to whichever host, directly or through a hub's `/hosts/:name/api` relay. */
function recordPinRequests(page: Page): PinRequest[] {
  const sent: PinRequest[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (!/^(?:\/hosts\/[^/]+)?\/api\/private-sessions\/(?:unlock|pin)$/.test(url.pathname)) return;
    sent.push({ origin: url.origin, path: url.pathname, body: JSON.parse(request.postData() || 'null') });
  });
  return sent;
}

test('a PIN goes only to the host it is for: setting, unlocking and unlocking a second host each reach one host', async ({ page, fleet }) => {
  const { self, peer } = fleet;
  const set = await fetch(`${self.base}/api/private-sessions/pin`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: '4321' }) });
  expect(set.status).toBe(200);
  const sent = recordPinRequests(page);

  // Settings saves to the chosen host only.
  await page.locator('.global-settings-btn').click();
  const hostPick = page.locator('#privatePinHost');
  await expect(hostPick.locator('option')).toHaveCount(2);
  await expect(page.locator('#privatePinStatus')).toHaveText('PIN set.');
  await page.locator('#privatePinCurrent').fill('4321');
  await page.locator('#privatePinNew').fill('1111');
  await expect(hostPick.locator('option')).toHaveText([/^.+ \(this host\)$/, `${peer.label} (${new URL(peer.base).host})`]);
  await hostPick.selectOption(peer.base);
  // PINs typed for one host are never carried to another.
  await expect(page.locator('#privatePinCurrent')).toHaveValue('');
  await expect(page.locator('#privatePinNew')).toHaveValue('');
  await expect(page.locator('#privatePinStatus')).toHaveText('No PIN set yet.');
  await page.locator('#privatePinNew').fill('5678');
  await page.locator('#privatePinSave').click();
  await expect(page.locator('#privatePinStatus')).toContainText('PIN saved');
  expect(sent).toEqual([{ origin: new URL(peer.base).origin, path: '/api/private-sessions/pin', body: { pin: '5678' } }]);
  await page.keyboard.press('Escape');

  // Unlocking asks one host, the serving one first.
  const eye = page.locator('#btnPrivateSessions');
  await eye.click();
  const unlockHost = page.locator('#privateUnlockHost');
  await expect(unlockHost.locator('option')).toHaveCount(2);
  await expect(page.locator('#privateUnlockHide')).toBeHidden();
  await page.locator('#privateUnlockPin').fill('9999');
  await unlockHost.selectOption(peer.base);
  await expect(page.locator('#privateUnlockPin')).toHaveValue('');
  await unlockHost.selectOption({ index: 0 });
  await page.locator('#privateUnlockPin').fill('4321');
  await page.locator('#privateUnlockForm button[type="submit"]').click();
  await expect(eye).toHaveAttribute('aria-pressed', 'true');
  expect(sent.slice(1)).toEqual([{ origin: new URL(self.base).origin, path: '/api/private-sessions/unlock', body: { pin: '4321' } }]);

  // The eye then offers the hosts still locked, beside hiding them all.
  await eye.click();
  await expect(unlockHost.locator('option')).toHaveCount(1);
  await expect(unlockHost).toHaveValue(peer.base);
  // Even alone, a host other than this one is named.
  await expect(unlockHost).toBeVisible();
  await expect(page.locator('#privateUnlockHide')).toBeVisible();
  await expect(page.locator('#privateUnlockHide')).toHaveText('Hide on all hosts and reload');
  // Hide sits on its own row and leaves the PIN field its width.
  expect((await page.locator('#privateUnlockPin').boundingBox())?.width).toBeGreaterThan(200);
  await page.locator('#privateUnlockPin').fill('5678');
  await page.locator('#privateUnlockForm button[type="submit"]').click();
  await expect(page.locator('#privateUnlockModal')).toBeHidden();
  expect(sent.slice(2)).toEqual([{ origin: new URL(peer.base).origin, path: '/api/private-sessions/unlock', body: { pin: '5678' } }]);

  // Every host unlocked: the eye hides them all again in one click.
  await Promise.all([page.waitForEvent('load'), eye.click()]);
  await expect(eye).toHaveAttribute('aria-pressed', 'false');
  expect(sent).toHaveLength(3);
});

test('Unlock from a review asks only that review\u2019s host: a host that is gone opens no PIN prompt', async ({ page, fleet }) => {
  const { self } = fleet;
  const sent = recordPinRequests(page);
  await page.goto(`${self.base}/?review=0f0e0d0c-0b0a-4908-8706-050403020100~rv_0123456789abcdef`);
  const unlock = page.locator('.review-view [data-review-view="unlock"]');
  await expect(unlock).toBeVisible();
  await unlock.click();
  await expect(page.locator('.ext-ui-toast')).toContainText('0f0e0d0c-0b0a-4908-8706-050403020100 unavailable');
  await expect(page.locator('#privateUnlockModal')).toBeHidden();
  expect(sent).toEqual([]);
});

test('a redirect never carries the PIN onward: the unlock fails instead of following it', async ({ page, fleet }) => {
  const { self, peer } = fleet;
  const sent = recordPinRequests(page);
  await page.route(`${self.base}/api/private-sessions/unlock`, route => route.fulfill({ status: 307, headers: { Location: `${peer.base}/api/private-sessions/unlock` } }));
  await page.locator('#btnPrivateSessions').click();
  await page.locator('#privateUnlockPin').fill('4321');
  await page.locator('#privateUnlockForm button[type="submit"]').click();
  await expect(page.locator('#privateUnlockStatus')).not.toHaveText(/^(?:Unlocking…)?$/);
  await expect(page.locator('#btnPrivateSessions')).toHaveAttribute('aria-pressed', 'false');
  expect(sent.map(request => request.origin)).toEqual([new URL(self.base).origin]);
});

export {};
