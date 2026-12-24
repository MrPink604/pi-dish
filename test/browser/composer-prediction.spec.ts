import type { Page } from '@playwright/test';
import { test, expect, ROOT } from './fixtures.js';
import type { BrowserHost } from './fixtures.js';
test.use({ liveSessions: true });

/** Delivers the server's event on the page's real stream. */
async function predict(page: Page, id: string, text: string) {
  await page.waitForFunction(() => fixtureApp.features.messageStreamController.source?.readyState === EventSource.OPEN);
  await page.evaluate(data => {
    fixtureElement(fixtureApp.features.messageStreamController.source, 'session stream').dispatchEvent(new MessageEvent('prompt_prediction', { data }));
  }, JSON.stringify({ id, text }));
}
const sends = (host: BrowserHost) => host.commands.filter(({ command }) => ['prompt', 'steer', 'follow_up', 'command'].includes(String(command)));

test('a tap or → puts the prediction in the composer as plain text and never sends it', async ({ page, fleet }) => {
  await fleet.select(fleet.self);
  const row = page.locator('#composerPrediction'), input = page.locator('#promptInput');
  await expect(row).toBeHidden();
  const text = 'Run the <img src=x onerror=alert(1)> tests';
  await predict(page, 'p1', text);
  await expect(row.locator('.composer-prediction-text')).toHaveText(text);
  await expect(row.locator('img')).toHaveCount(0);
  await row.click();
  await expect(input).toHaveValue(text); await expect(input).toBeFocused(); await expect(row).toBeHidden();
  await expect.poll(() => page.evaluate(() => localStorage.getItem(fixtureApp.features.composerDrafts.draftKey(fixtureElement(fixtureApp.features.composerDrafts.key, 'composer key'))))).toBe(text);

  await input.fill(''); await expect(row).toBeVisible();
  await input.press('Tab'); await expect(input).not.toBeFocused(); await expect(input).toHaveValue('');
  await input.press('ArrowRight'); await expect(input).toHaveValue(text);
  // The user's own Enter is the only send; an earlier one would have arrived before it.
  await input.press('Enter'); await expect(input).toHaveValue('');
  await expect.poll(() => sends(fleet.self).length).toBeGreaterThan(0);
  expect(sends(fleet.self)).toHaveLength(1);
});

test('typed text, a draft or an attachment is never replaced', async ({ page, fleet }) => {
  await fleet.select(fleet.self);
  const row = page.locator('#composerPrediction'), input = page.locator('#promptInput');
  await input.fill('ab');
  await predict(page, 'p1', 'Run the tests');
  await expect(row).toBeHidden();
  await input.press('Home'); await input.press('ArrowRight');
  expect(await page.evaluate(() => fixtureApp.features.composerPrediction.accept())).toBe(false);
  await expect(input).toHaveValue('ab');
  await input.fill(''); await expect(row).toBeVisible();
  await page.evaluate(() => { fixtureApp.features.composerDrafts.images.replace(fixtureElement(fixtureApp.features.composerDrafts.key, 'composer key'), [{ data: 'iVBORw0KGgo=', mimeType: 'image/png' }]); });
  expect(await page.evaluate(() => fixtureApp.features.composerPrediction.accept())).toBe(false);
  await expect(input).toHaveValue(''); await expect(row).toBeHidden();
});

test('a new turn, a send or another session drops the prediction, and a late one is ignored', async ({ page, fleet }) => {
  await fleet.select(fleet.self);
  const row = page.locator('#composerPrediction'), input = page.locator('#promptInput');
  await predict(page, 'p1', 'Run the tests'); await expect(row).toBeVisible();
  fleet.self.emit('turn_start', {}); await expect(row).toBeHidden();
  await predict(page, 'p1', 'Run the tests'); await expect(row).toBeHidden();
  fleet.self.emit('agent_end', {});
  await expect.poll(() => page.evaluate(() => fixtureApp.features.sessionActivity.turn)).toBe(false);
  await expect(row).toBeHidden();

  await predict(page, 'p2', 'Commit it'); await expect(row).toBeVisible();
  await input.fill('Something else'); await input.press('Enter');
  await expect.poll(() => sends(fleet.self).length).toBe(1);
  fleet.self.emit('turn_start', {}); fleet.self.emit('agent_end', {});
  await expect.poll(() => page.evaluate(() => fixtureApp.features.sessionActivity.turn)).toBe(false);
  await predict(page, 'p2', 'Commit it'); await expect(row).toBeHidden(); // a reconnect replays it
  await predict(page, 'p3', 'Push it'); await expect(row).toBeVisible();

  const owner = await page.evaluate(() => fixtureElement(fixtureApp.features.sessionState.captureSelection(), 'self owner'));
  await fleet.select(fleet.peer); await expect(row).toBeHidden();
  await page.evaluate(owner => { fixtureApp.features.composerPrediction.offer({ id: 'p4', text: 'Meant for self' }, owner); }, owner);
  await expect(row).toBeHidden(); await expect(input).toHaveValue('');
  await predict(page, 'p5', 'Peer prompt'); await expect(row).toContainText('Peer prompt');
  expect(sends(fleet.peer)).toEqual([]);
});

test('a long prediction stays inside a phone-width composer', async ({ page, fleet }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fleet.select(fleet.self, ROOT); await predict(page, 'p1', 'word '.repeat(99).trim());
  const box = await page.locator('#composerPrediction').boundingBox();
  if (!box) throw new Error('Missing prediction row');
  expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(box.height).toBeGreaterThanOrEqual(44); expect(box.height).toBeLessThan(70);
});

export {};
