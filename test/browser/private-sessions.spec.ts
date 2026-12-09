import type { Page } from '@playwright/test';
import { test, expect } from './fixtures.js';

interface PinRequest { origin: string; path: string; body: unknown }

/** Every PIN-carrying request the page sends, to whichever host. */
function recordPinRequests(page: Page): PinRequest[] {
  const sent: PinRequest[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname !== '/api/private-sessions/unlock' && url.pathname !== '/api/private-sessions/pin') return;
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
  await hostPick.selectOption(peer.base);
  // A current PIN typed for one host is never carried to another.
  await expect(page.locator('#privatePinCurrent')).toHaveValue('');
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
  await page.locator('#privateUnlockPin').fill('4321');
  await page.locator('#privateUnlockForm button[type="submit"]').click();
  await expect(eye).toHaveAttribute('aria-pressed', 'true');
  expect(sent.slice(1)).toEqual([{ origin: new URL(self.base).origin, path: '/api/private-sessions/unlock', body: { pin: '4321' } }]);

  // The eye then offers the hosts still locked, beside hiding them all.
  await eye.click();
  await expect(unlockHost.locator('option')).toHaveCount(1);
  await expect(unlockHost).toHaveValue(peer.base);
  await expect(page.locator('#privateUnlockHide')).toBeVisible();
  await page.locator('#privateUnlockPin').fill('5678');
  await page.locator('#privateUnlockForm button[type="submit"]').click();
  await expect(page.locator('#privateUnlockModal')).toBeHidden();
  expect(sent.slice(2)).toEqual([{ origin: new URL(peer.base).origin, path: '/api/private-sessions/unlock', body: { pin: '5678' } }]);

  // Every host unlocked: the eye hides them all again in one click.
  await Promise.all([page.waitForEvent('load'), eye.click()]);
  await expect(eye).toHaveAttribute('aria-pressed', 'false');
  expect(sent).toHaveLength(3);
});

export {};
