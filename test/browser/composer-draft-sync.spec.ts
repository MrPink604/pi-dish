import type { Browser, Page } from '@playwright/test';
import { test, expect, ROOT, type BrowserHost } from './fixtures.js';
import { record } from '../../lib/helper-values.js';
test.use({ liveSessions: true });

const CLIENT = { 'X-Pi-Dish-Client': '1' };
async function stored(host: BrowserHost): Promise<string> {
  const body: unknown = await (await fetch(`${host.base}/api/sessions/${ROOT}/draft`, { headers: CLIENT })).json();
  return record(body) && typeof body.text === 'string' ? body.text : '<invalid>';
}
async function phone(browser: Browser, host: BrowserHost, hideCapability = false): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  if (hideCapability) {
    // A host from before draft sync: its descriptor names no composerDraftsV1.
    await page.route('**/api/host', async route => {
      const response = await route.fetch();
      const body: unknown = await response.json();
      if (record(body) && record(body.capabilities)) delete body.capabilities.composerDraftsV1;
      await route.fulfill({ response, json: body });
    });
  }
  await page.goto(`${host.base}/?openHost=${host.hostId}&openSession=${ROOT}`);
  return page;
}

test('a draft typed on the laptop continues on the phone, and a conflicting edit is offered, not overwritten', async ({ page, fleet, browser }) => {
  await fleet.select(fleet.self);
  await page.locator('#promptInput').fill('Started on the laptop');
  await expect.poll(() => stored(fleet.self)).toBe('Started on the laptop');

  // Nothing typed on the phone yet: the host's draft is adopted silently.
  const mobile = await phone(browser, fleet.self);
  const phoneInput = mobile.locator('#promptInput');
  await expect(phoneInput).toHaveValue('Started on the laptop');
  await expect(mobile.locator('#composerNote')).toBeHidden();
  await phoneInput.fill('Started on the laptop, finished on the phone');
  await expect.poll(() => stored(fleet.self)).toBe('Started on the laptop, finished on the phone');

  // The laptop types on top of the revision it last saw: its save is refused and the newer draft is offered.
  await page.locator('#promptInput').fill('Started on the laptop, with laptop edits');
  const note = page.locator('#composerNote');
  await expect(note).toContainText('A newer draft was saved from another device');
  await expect(page.locator('#promptInput')).toHaveValue('Started on the laptop, with laptop edits');
  expect(await stored(fleet.self)).toBe('Started on the laptop, finished on the phone');
  await note.getByRole('button', { name: 'Use it' }).click();
  await expect(page.locator('#promptInput')).toHaveValue('Started on the laptop, finished on the phone');
  await expect(note).toBeHidden();

  // "Keep mine" on the phone's next conflict makes its own text the newest draft.
  await page.locator('#promptInput').fill('Laptop wins');
  await expect.poll(() => stored(fleet.self)).toBe('Laptop wins');
  await phoneInput.fill('Phone edit on a stale revision');
  await expect(mobile.locator('#composerNote')).toContainText('A newer draft was saved from another device');
  await mobile.locator('#composerNote').getByRole('button', { name: 'Keep mine' }).click();
  await expect.poll(() => stored(fleet.self)).toBe('Phone edit on a stale revision');

  // Sending from the phone clears the draft; the laptop's untouched copy empties when it comes back.
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('#promptInput')).toHaveValue('Phone edit on a stale revision');
  await mobile.locator('#btnSend').click();
  await expect(phoneInput).toHaveValue('');
  await expect.poll(() => stored(fleet.self)).toBe('');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('#promptInput')).toHaveValue('');
  await mobile.context().close();
});

test('a host without the draft route keeps drafts on the device', async ({ fleet, browser }) => {
  const mobile = await phone(browser, fleet.self, true);
  let requests = 0;
  mobile.on('request', request => { if (request.url().includes('/draft')) requests++; });
  await mobile.locator('#promptInput').fill('Only on this phone');
  await expect.poll(() => mobile.evaluate(() => Object.keys(localStorage).some(key => key.startsWith('pi-dish-draft-') && localStorage.getItem(key) === 'Only on this phone'))).toBe(true);
  await mobile.waitForTimeout(2000);
  expect(requests).toBe(0);
  expect(await stored(fleet.self)).toBe('');
  await mobile.context().close();
});
