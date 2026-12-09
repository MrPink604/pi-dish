import type { Page } from '@playwright/test';
import type { BrowserHost } from './fixtures.js';
import { test, expect, ROOT } from './fixtures.js';

test.use({ liveSessions: true });

const BOT = { id: 'bot-fixture', name: 'Fleet', status: 'active', parentId: null, model: 'fixture/model', sessionId: ROOT };

/**
 * Serves the live ROOT on `host` as a `harness` session. Either way the host advertises bots and lists one bot whose
 * chat route is ROOT, so only the session's harness decides whether the bot menu applies.
 */
async function serve(page: Page, host: BrowserHost, harness: string) {
  await page.route(`${host.base}/api/host`, async route => {
    const response = await route.fetch();
    const body = await response.json() as { capabilities?: Record<string, unknown> };
    await route.fulfill({ response, json: { ...body, capabilities: { ...body.capabilities, bots: true } } });
  });
  await page.route(`${host.base}/api/bots`, route => route.fulfill({ json: { bots: [BOT] } }));
  await page.route(`${host.base}/api/bots/${BOT.id}/context-notes`, route => route.fulfill({ json: { notebook: '## Tasks\n- fixture' } }));
  await page.route(`${host.base}/api/sessions?*`, async route => {
    const response = await route.fetch();
    const body = await response.json() as Record<string, unknown>;
    for (const key of ['active', 'previous']) {
      const rows = Array.isArray(body[key]) ? body[key] as Record<string, unknown>[] : [];
      body[key] = rows.map(row => row.id === ROOT ? { ...row, harnessId: harness } : row);
    }
    await route.fulfill({ response, json: body });
  });
  await page.route(`${host.base}/api/harnesses`, route => route.fulfill({ json: { harnesses: [
    { id: 'pi', label: 'Pi', available: true },
    { id: 'omp', label: 'Oh My Pi', available: true, pilotConfig: { agents: true } },
  ] } }));
  await page.reload();
  // Select only once the list carries the harness: a selection made from an earlier list keeps it until the next poll.
  await expect.poll(() => page.evaluate(({ id, hostId }) => fixtureApp.features.sessionState.sessions.active
    .find(row => row.id === id && row.host === hostId)?.harnessId, { id: ROOT, hostId: host.hostId })).toBe(harness);
}

/** What has keyboard focus, as a comparable string. */
const focused = (page: Page) => page.evaluate(() => {
  const el = document.activeElement;
  return !el || el === document.body ? 'body' : el.id || el.outerHTML.slice(0, 120);
});

test('a live bot chat: the cog panel opens context notes, a status update closes the chip menu, Tab continues from the chip', async ({ page, fleet }) => {
  await serve(page, fleet.self, 'bot');
  await fleet.select(fleet.self);
  const chip = page.locator('#sessionHarness[data-bot-menu]');
  const menu = page.getByRole('menu', { name: 'Fleet bot' });
  await expect(chip).toBeVisible();

  await page.locator('#btnPanel').click();
  await page.locator('#controlPanel').getByRole('button', { name: 'Context notes' }).click();
  await expect(page.locator('#botNotesTitle')).toHaveText('Fleet · Context notes');
  await expect(page.locator('#botNotesBody')).toHaveText('## Tasks\n- fixture');
  await page.keyboard.press('Escape');
  await expect(page.locator('#botNotesBody')).toBeHidden();

  // A redraw with the same data (a list poll) keeps the menu; a status update on the same bot closes it.
  await chip.click();
  await expect(menu.getByRole('menuitem', { name: 'Edit bot' })).toBeFocused();
  await page.evaluate(({ id, host }) => window.fixtureSessionListPatch(id, {}, host), { id: ROOT, host: fleet.self.hostId });
  await expect(menu).toBeVisible();
  await expect(chip).toHaveAttribute('aria-expanded', 'true');
  await page.evaluate(({ id, host }) => window.fixtureSessionListPatch(id, { turnInProgress: true }, host), { id: ROOT, host: fleet.self.hostId });
  await expect(menu).toBeHidden();
  await expect(chip).toBeFocused();
  await expect(chip).toHaveAttribute('aria-expanded', 'false');

  // Tab and Shift+Tab from the open menu land where they would from the chip, never on <body>.
  await chip.focus();
  await page.keyboard.press('Tab');
  const next = await focused(page);
  await chip.focus();
  await page.keyboard.press('Shift+Tab');
  const previous = await focused(page);
  expect([next, previous]).not.toContain('body');
  for (const [key, expected] of [['Tab', next], ['Shift+Tab', previous]] as const) {
    await chip.focus();
    await page.keyboard.press('Enter');
    await expect(menu.getByRole('menuitem', { name: 'Edit bot' })).toBeFocused();
    await page.keyboard.press(key);
    await expect(menu).toBeHidden();
    expect(await focused(page)).toBe(expected);
  }
});

test('a configurable non-bot chip opens its harness settings, not the bot menu', async ({ page, fleet }) => {
  await page.route('**/api/harnesses/omp/config?*', route => route.fulfill({ json: { defaultModel: null, globalModelRoles: {}, modelRoles: {} } }));
  await page.route('**/api/harnesses/omp/agents?*', route => route.fulfill({ json: { agents: [], globalSettings: {}, settings: {} } }));
  await page.route('**/api/harnesses/omp/settings?*', route => route.fulfill({ json: { tabs: [], settings: [] } }));
  await serve(page, fleet.self, 'omp');
  await fleet.select(fleet.self);
  const chip = page.locator('#sessionHarness');
  await expect(chip).toHaveClass(/\bclickable\b/);
  await expect(chip).not.toHaveAttribute('data-bot-menu', /.*/);
  await expect.poll(() => page.locator('#cpBotNotesRow').evaluate(el => (el as HTMLElement).style.display)).toBe('none');
  await chip.click();
  await expect(page.locator('#harnessSettingsModal')).toBeVisible();
  await expect(page.getByRole('menu')).toHaveCount(0);
});

test('a refused bot command keeps its reason above the composer until a command succeeds', async ({ page, fleet }) => {
  const guidance = "Bots use pi's credentials (~/.pi/agent/auth.json) on tycho. Run `pi auth login openai-codex` there, then /retry.";
  let answer: { status: number; json: Record<string, unknown> } = { status: 409, json: { error: guidance } };
  await page.route(`${fleet.self.base}/api/sessions/*/command`, route => route.fulfill(answer));
  await serve(page, fleet.self, 'bot');
  await fleet.select(fleet.self);
  const input = page.locator('#promptInput');
  const note = page.locator('#composerNote');
  await input.fill('/login');
  await input.press('Enter');
  await expect(note).toBeVisible();
  await expect(note).toContainText(`/login: ${guidance}`);
  answer = { status: 200, json: { success: true, info: 'Retrying the last request' } };
  await input.fill('/retry');
  await input.press('Enter');
  await expect(note).toBeHidden();
  await expect(page.locator('#status')).toHaveText('Retrying the last request');
});
