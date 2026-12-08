import type { Page, Route } from '@playwright/test';
import { test, expect, ROOT } from './fixtures.js';
import type { FleetFixture } from './fixtures.js';
test.use({ liveSessions: true });

/** The fixture's root session as an Antigravity session, now and on every list poll. */
async function asAgy(page: Page) {
  const patch = async (route: Route) => {
    const response = await route.fetch();
    const body: unknown = await response.json();
    if (body && typeof body === 'object') {
      for (const list of [Reflect.get(body, 'active'), Reflect.get(body, 'previous')]) {
        if (!Array.isArray(list)) continue;
        for (const item of list) if (item && item.id === ROOT) Object.assign(item, { harnessId: 'agy', harnessLabel: 'Antigravity' });
      }
    }
    await route.fulfill({ response, json: body });
  };
  await page.route('**/api/sessions', patch);
  await page.route('**/api/sessions?*', patch);
  await page.evaluate(root => window.fixtureSessionListPatch(root, { harnessId: 'agy', harnessLabel: 'Antigravity' }), ROOT);
}

async function emitStatus(page: Page, fleet: FleetFixture, statusKey: string, statusText: string) {
  fleet.self.emit('extension_ui_request', { type: 'extension_ui_request', id: `${statusKey}-x`, method: 'setStatus', statusKey, statusText });
  await page.waitForTimeout(0);
}

const TEXT = 'Antigravity 1.5.22 is unverified (tested with 1.5.10, 1.5.13)';

for (const statusKey of ['harness-version', 'agy-version']) {
  test(`a ${statusKey} notice is one ⚠ on the harness chip, not a header line, on a phone`, async ({ page, fleet }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await asAgy(page);
    await fleet.select(fleet.self);
    const chip = page.locator('#sessionHarness');
    await expect(chip).toBeVisible();
    // The header's last row is the lineage link, filled in when the root's lineage arrives after selection.
    await expect(page.locator('#sessionRelations')).toContainText('Subagents · 1');
    const before = await page.locator('.session-header').boundingBox();

    await emitStatus(page, fleet, statusKey, TEXT);
    const warn = chip.locator('.harness-version-warn');
    await expect(warn).toBeVisible();
    await expect(warn).toHaveAttribute('title', TEXT);
    await expect(page.locator('#extUiStatuses')).toBeHidden();
    const after = await page.locator('.session-header').boundingBox();
    expect(after?.height).toBe(before?.height);
    const box = await warn.boundingBox(), chipBox = await chip.boundingBox();
    expect(box && chipBox && box.y >= chipBox.y && box.y + box.height <= chipBox.y + chipBox.height + 1).toBe(true);

    // Tapping the glyph shows the text without opening harness settings.
    await warn.click();
    await expect(page.locator('.ext-ui-toast.warning')).toContainText(TEXT);
    await expect(page.locator('#harnessSettingsModal')).toBeHidden();

    // An unrelated status still uses the strip; clearing the notice removes the glyph.
    await emitStatus(page, fleet, 'other', 'Other status');
    await expect(page.locator('#extUiStatuses')).toBeVisible();
    await emitStatus(page, fleet, statusKey, '');
    await expect(warn).toHaveCount(0);
  });
}

export {};
