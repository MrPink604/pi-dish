import type { Page, Route } from '@playwright/test';
import { test, expect, requiredRoute } from './fixtures.js';

const health = (platform: string, live = 0) => ({
  sampledAt: '2026-09-26T00:00:00.000Z', uptimeSec: 3 * 3600, platform, arch: 'x64',
  cpu: { cores: 8, model: 'fixture', utilization: 0.42, windowMs: 10_000, load: [1.5, 1.25, 1] },
  memory: { totalBytes: 16 * 1024 ** 3, availableBytes: 4 * 1024 ** 3 },
  disk: { path: '~', totalBytes: 100 * 1024 ** 3, availableBytes: 5 * 1024 ** 3 },
  sessions: { live, working: 0, waiting: 0, subagents: 0, byHarness: {} },
});
const openFleet = (page: Page) => page.evaluate(() => fixtureApp.features.fleetController.open());
const peerCard = (page: Page) => page.locator('.fleet-host').filter({ hasText: 'peer' });

test('opening Fleet renders one card per host with its own capacity meters', async ({ page, fleet }) => {
  const reads: string[] = [];
  page.on('request', request => { if (request.url().endsWith('/api/host/health')) reads.push(new URL(request.url()).origin); });
  await openFleet(page);
  await expect(page.locator('.main')).toHaveClass(/fleet-open/);
  await expect(page.locator('#fleetHosts .fleet-host')).toHaveCount(2);
  for (const card of await page.locator('#fleetHosts .fleet-host').all()) {
    await expect.poll(() => card.locator('.fleet-meter').count()).toBeGreaterThanOrEqual(3);
    await expect(card.locator('.fleet-meter[role="meter"]').first()).toHaveAttribute('aria-label', 'CPU');
    await expect(card.locator('.fleet-sessions')).toContainText('live');
  }
  await expect(page.locator('.fleet-host').filter({ hasText: 'this server' })).toHaveCount(1);
  // Each host answers for itself: one read per capable host per open.
  expect(reads.sort()).toEqual([fleet.self.base, fleet.peer.base].sort());
  // Fleet-wide controls moved out of Settings and live below the cards.
  await expect(page.locator('#fleetConnections #addHostBase')).toBeVisible();
  await expect(page.locator('#fleetView #openBounceAgents')).toBeVisible();
  await expect(page.locator('#fleetView #recoveryPreferences #recoveryMode')).toBeAttached();
});

test('working count opens search for working sessions on that host', async ({ page, fleet }) => {
  const sample = health('peer-os', 2);
  await page.route(`${fleet.peer.base}/api/host/health`, route => route.fulfill({
    json: { ...sample, sessions: { ...sample.sessions, working: 1 } },
  }));
  const searches: { origin: string; query: string | null }[] = [];
  await page.route('**/api/search?*', route => {
    const url = new URL(route.request().url());
    searches.push({ origin: url.origin, query: url.searchParams.get('q') });
    return route.fulfill({ json: {
      results: [{ id: 'working-session', name: 'Peer job', isActive: true, turnInProgress: true }], total: 1,
    } });
  });
  await openFleet(page);
  await peerCard(page).getByRole('button', { name: '1 working' }).press('Enter');
  await expect(page.locator('.main')).not.toHaveClass(/fleet-open/);
  await expect(page.locator('.main')).toHaveClass(/search-open/);
  await expect(page.locator('#searchViewInput')).toHaveValue(`host:"=${fleet.peer.hostId}" is:working`);
  await expect(page.locator('#searchFacetHost option:checked')).toHaveText('peer');
  const results = page.locator('.search-result');
  await expect(results).toHaveCount(1);
  await expect(results).toHaveAttribute('data-host', fleet.peer.hostId);
  await expect(results).toContainText('Peer job');
  expect(searches).toEqual([{ origin: fleet.peer.base, query: 'is:working' }]);
});

test('a held health response retires with its view and cannot overwrite the reopened view', async ({ page, fleet }) => {
  const held: Route[] = [];
  await page.route(`${fleet.peer.base}/api/host/health`, route => { held.push(route); });
  await openFleet(page);
  await expect.poll(() => held.length).toBe(1);
  await expect(peerCard(page)).toContainText('Loading');
  await page.evaluate(() => fixtureApp.ports.appBindings.actions.closeFleetView(new Event('click'), document.body));
  await expect(page.locator('.main')).not.toHaveClass(/fleet-open/);
  await openFleet(page);
  await expect.poll(() => held.length).toBe(2);
  await held[1].fulfill({ json: health('current-os', 7) });
  await expect(peerCard(page)).toContainText('current-os');
  await expect(peerCard(page).locator('.fleet-sessions')).toContainText('7 live');
  const retired = page.waitForEvent('requestfinished', request => request === held[0].request());
  await requiredRoute(held[0]).fulfill({ json: health('retired-os', 99) });
  await retired;
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50)));
  await expect(peerCard(page)).toContainText('current-os');
  await expect(peerCard(page)).not.toContainText('retired-os');
  await expect(peerCard(page).locator('.fleet-sessions')).not.toContainText('99');
});

test('a response arriving after close does not render and polling stops with the view', async ({ page, fleet }) => {
  await page.clock.install();
  const held: Route[] = [];
  let selfReads = 0;
  await page.route(`${fleet.peer.base}/api/host/health`, route => { held.push(route); });
  await page.route(`${fleet.self.base}/api/host/health`, route => { selfReads++; return route.fulfill({ json: health('self-os') }); });
  await openFleet(page);
  await expect.poll(() => held.length).toBe(1);
  await expect(page.locator('.fleet-host').filter({ hasText: 'this server' })).toContainText('self-os');
  await page.keyboard.press('Escape');
  await expect(page.locator('.main')).not.toHaveClass(/fleet-open/);
  const retired = page.waitForEvent('requestfinished', request => request === held[0].request());
  await requiredRoute(held[0]).fulfill({ json: health('late-os') });
  await retired;
  await expect(page.locator('#fleetHosts')).not.toContainText('late-os');
  const readsAtClose = selfReads;
  await page.clock.runFor(35_000);
  expect(selfReads).toBe(readsAtClose);
  expect(held).toHaveLength(1);
});

test('an open Fleet view polls each host while visible', async ({ page, fleet }) => {
  await page.clock.install();
  let peerReads = 0, selfReads = 0;
  await page.route(`${fleet.peer.base}/api/host/health`, route => { peerReads++; return route.fulfill({ json: health(`peer-os-${peerReads}`) }); });
  await page.route(`${fleet.self.base}/api/host/health`, route => { selfReads++; return route.fulfill({ json: health(`self-os-${selfReads}`) }); });
  await openFleet(page);
  // The next poll is scheduled once every host of this load has settled.
  await expect(peerCard(page)).toContainText('peer-os-1');
  await expect(page.locator('.fleet-host').filter({ hasText: 'this server' })).toContainText('self-os-1');
  await page.clock.runFor(10_500);
  await expect(peerCard(page)).toContainText('peer-os-2');
  await expect(page.locator('.fleet-host').filter({ hasText: 'this server' })).toContainText('self-os-2');
  expect([peerReads, selfReads]).toEqual([2, 2]);
  await page.evaluate(() => fixtureApp.features.fleetController.close());
  await page.clock.runFor(35_000);
  expect([peerReads, selfReads]).toEqual([2, 2]);
});

test('an open Fleet view pauses polling while hidden and refreshes once immediately on visible', async ({ page, fleet }) => {
  await page.clock.install();
  let peerReads = 0, selfReads = 0;
  await page.route(`${fleet.peer.base}/api/host/health`, route => { peerReads++; return route.fulfill({ json: health(`peer-os-${peerReads}`) }); });
  await page.route(`${fleet.self.base}/api/host/health`, route => { selfReads++; return route.fulfill({ json: health(`self-os-${selfReads}`) }); });
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => document.documentElement.hasAttribute('data-fixture-hidden') });
  });
  await openFleet(page);
  await expect(peerCard(page)).toContainText('peer-os-1');
  expect([peerReads, selfReads]).toEqual([1, 1]);

  await page.evaluate(() => {
    document.documentElement.setAttribute('data-fixture-hidden', '1');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 200);
  for (let i = 0; i < 3; i++) {
    await page.clock.runFor(10_500);
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  expect([peerReads, selfReads]).toEqual([1, 1]);

  await page.evaluate(() => {
    document.documentElement.removeAttribute('data-fixture-hidden');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(peerCard(page)).toContainText('peer-os-2');
  await page.clock.runFor(500);
  expect([peerReads, selfReads]).toEqual([2, 2]);
  await page.clock.runFor(10_500);
  await expect(peerCard(page)).toContainText('peer-os-3');
  expect([peerReads, selfReads]).toEqual([3, 3]);
});

test('Settings links to Fleet, which replaces the modal, and Escape closes Fleet', async ({ page, fleet }) => {
  await page.evaluate(() => fixtureApp.features.displayPreferences.open());
  await expect(page.locator('#settingsModal')).toBeVisible();
  // Fleet-wide controls no longer render inside the Settings modal.
  await expect(page.locator('#settingsModal #addHostBase')).toHaveCount(0);
  await expect(page.locator('#settingsModal #bounceView')).toHaveCount(0);
  await expect(page.locator('#settingsModal #recoveryPreferences')).toHaveCount(0);
  await page.locator('#settingsOpenFleet').click();
  await expect(page.locator('#settingsModal')).toBeHidden();
  await expect(page.locator('.main')).toHaveClass(/fleet-open/);
  await expect(page.locator('#fleetHosts .fleet-host')).toHaveCount(2);
  await page.locator('body').press('Escape');
  await expect(page.locator('.main')).not.toHaveClass(/fleet-open/);
  await page.locator('#btnFleet').click();
  await expect(page.locator('.main')).toHaveClass(/fleet-open/);
});

test('Fleet cards render all partitions and GPUs while falling back cleanly for legacy peers', async ({ page, fleet }) => {
  const GB = 1024 ** 3;
  await page.route(`${fleet.self.base}/api/host/health`, route => route.fulfill({ json: health('legacy-os', 1) }));
  await page.route(`${fleet.peer.base}/api/host/health`, route => route.fulfill({
    json: {
      ...health('gpu-os', 2),
      disks: [
        { path: '/', fsType: 'ext4', totalBytes: 500 * GB, availableBytes: 250 * GB },
        { path: '/boot/efi', fsType: 'vfat', totalBytes: 1 * GB, availableBytes: 0.9 * GB },
        { path: '/mnt/models', fsType: 'xfs', totalBytes: 4000 * GB, availableBytes: 200 * GB },
      ],
      gpus: [
        { name: 'NVIDIA RTX 4090', utilization: 0.62, memory: { totalBytes: 24 * GB, availableBytes: 2 * GB }, temperatureC: 66 },
        { name: 'NVIDIA RTX 4090', utilization: 0.14, memory: { totalBytes: 24 * GB, availableBytes: 20 * GB }, temperatureC: 41 },
      ],
    },
  }));
  await openFleet(page);
  const selfCard = page.locator('.fleet-host').filter({ hasText: 'this server' });
  await expect(selfCard.locator('.fleet-meter[role="meter"]')).toHaveCount(3);
  await expect(selfCard.locator('.fleet-meter[aria-label="Disk ~"]')).toBeVisible();

  const peer = peerCard(page);
  // CPU + Memory + 2*(GPU + VRAM) + 3 partitions = 9 meters
  await expect(peer.locator('.fleet-meter[role="meter"]')).toHaveCount(9);
  await expect(peer.locator('.fleet-meter[aria-label="GPU 0"]')).toContainText('62% · 66°C · NVIDIA RTX 4090');
  await expect(peer.locator('.fleet-meter[aria-label="VRAM 0"]')).toHaveAttribute('data-level', 'crit');
  await expect(peer.locator('.fleet-meter[aria-label="GPU 1"]')).toContainText('14% · 41°C · NVIDIA RTX 4090');
  await expect(peer.locator('.fleet-meter[aria-label="Disk /"]')).toContainText('/ · 250 GB / 500 GB');
  await expect(peer.locator('.fleet-meter[aria-label="Disk /boot/efi"]')).toBeVisible();
  await expect(peer.locator('.fleet-meter[aria-label="Disk /mnt/models"]')).toHaveAttribute('data-level', 'crit');
});

export {};
