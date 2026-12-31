import type { Route } from '@playwright/test';
import { test, expect } from './fixtures.js';

test('workspace buttons retain their owning host and are retired on host change or close', async ({ page, fleet }) => {
  await page.evaluate(() => fixtureApp.features.newSessionController.open({ cwd: '/initial' }));
  await expect(page.locator('#nsWorkspaces button')).not.toHaveCount(0);
  await page.evaluate(() => { window.oldWorkspaceButton = document.querySelector<HTMLElement>('#nsWorkspaces button'); });
  await page.selectOption('#nsHostSelect', fleet.peer.hostId);
  await page.fill('#newSessionCwd', '/peer-manual');
  await page.evaluate(() => fixtureElement(window.oldWorkspaceButton, 'old workspace button').click());
  await expect(page.locator('#newSessionCwd')).toHaveValue('/peer-manual');
  await page.evaluate(() => { window.peerWorkspaceButton = document.querySelector<HTMLElement>('#nsWorkspaces button'); fixtureApp.features.newSessionController.close(); });
  await page.evaluate(() => fixtureElement(window.peerWorkspaceButton, 'peer workspace button').click());
  await expect(page.locator('#newSessionCwd')).toHaveValue('/peer-manual');
});

test('a host the hub has never heard from is not offered as a launch destination', async ({ page, fleet }) => {
  await page.route(`${fleet.self.base}/api/hosts`, async route => {
    const { hosts } = await (await route.fetch()).json() as { hosts: unknown[] };
    // The row the server sends while the first probes fail: no hostId to launch on.
    await route.fulfill({ json: { hosts: [...hosts,
      { name: 'paused', base: '/hosts/paused', kind: 'direct', reachable: false, unconfirmed: true, error: 'timeout' }] } });
  });
  await page.route(`${fleet.self.base}/hosts/paused/**`, route => route.fulfill({ status: 502, json: { error: 'Host paused is unreachable' } }));
  await page.reload();
  await expect.poll(() => page.evaluate(() => fixtureApp.features.hostDirectory.effectiveHosts().map(host => host.base))).toContain('/hosts/paused');
  await page.evaluate(() => fixtureApp.features.newSessionController.open({ cwd: '/initial' }));
  await expect(page.locator('#nsHostSelect option')).toHaveCount(2);
  expect(await page.locator('#nsHostSelect option').evaluateAll(options => options.map(option => (option as HTMLOptionElement).value)))
    .toEqual([fleet.self.hostId, fleet.peer.hostId]);
});

test('disposing the form retires late harness results, debounce callbacks and input listeners', async ({ page, fleet }) => {
  const reads: Route[] = [];
  let modelReads = 0;
  await page.clock.install();
  await page.route('**/api/harnesses', route => { reads.push(route); });
  await page.route('**/api/models*', route => { modelReads++; return route.continue(); });
  await page.evaluate(() => fixtureApp.features.newSessionController.open({ cwd: '/dispose' }));
  await expect.poll(() => reads.length).toBe(1);
  await page.evaluate(() => {
    window.disposedHarnessRead = fixtureApp.features.newSessionController.harnesses.load();
  });
  // Only the latest explicit load may settle, matching discovery sequence ownership.
  await expect.poll(() => reads.length).toBe(2);
  const beforeModels = modelReads;
  const before = await page.locator('#nsHarnessSelect').innerHTML();
  await page.evaluate(() => {
    fixtureApp.features.newSessionController.scheduleRefresh();
    fixtureApp.features.newSessionController.dispose();
    fixtureApp.features.newSessionController.open({ cwd: '/must-not-open' });
  });
  for (const read of reads) await read.fulfill({ json: { harnesses: [{ id: 'new-harness', available: true }] } });
  await page.evaluate(() => window.disposedHarnessRead);
  await expect(page.locator('.main')).not.toHaveClass(/new-session-open/);
  expect(await page.locator('#nsHarnessSelect').innerHTML()).toBe(before);
  await page.evaluate(() => {
    const cwd = fixtureInput(document.getElementById('newSessionCwd'), '#newSessionCwd');
    cwd.dispatchEvent(new Event('focus')); cwd.dispatchEvent(new Event('input'));
  });
  await page.clock.runFor(1000);
  expect(modelReads).toBe(beforeModels);
  await expect(page.locator('#cwdDropdown')).toBeHidden();
  await expect(page.locator('#newSessionCwd')).toHaveValue('/dispose');
});


test('a closed-form view token stops owning asynchronous work after disposal', async ({ page, fleet }) => {
  const owns = await page.evaluate(() => {
    fixtureApp.features.newSessionController.close();
    const owns = fixtureApp.features.newSessionController.captureView();
    const before = owns();
    const message = fixtureElement(document.getElementById('nsError'), "document.getElementById('nsError')").textContent;
    fixtureApp.features.newSessionController.dispose();
    fixtureApp.features.newSessionController.error('must-not-write');
    return { before, after: owns(), message, current: fixtureElement(document.getElementById('nsError'), "document.getElementById('nsError')").textContent };
  });
  expect(owns.before).toBe(true);
  expect(owns.after).toBe(false);
  expect(owns.current).toBe(owns.message);
});

export {};
