import fs = require('node:fs');
import path = require('node:path');
import zlib = require('node:zlib');
import type { Page, Route } from '@playwright/test';
import { record as isRecord } from '../../lib/helper-values.js';
import { test, expect, ROOT, requiredRoute } from './fixtures.js';
import type { BrowserHost } from './fixtures.js';

test.use({ instrumentApp: false, liveSessions: true });

const EXTRA = '2026-09-09T00-07-00-idle-extra';

function makePng(): Buffer {
  const width = 120, height = 80, stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height, 0x60);
  for (let y = 0; y < height; y++) raw[y * stride] = 0;
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type, 'ascii'), data])), 0);
    return Buffer.concat([len, Buffer.from(type, 'ascii'), data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function writeSession(host: BrowserHost, id: string, cwd: string): void {
  fs.writeFileSync(path.join(host.home, '.pi/agent/sessions/project', `${id}.jsonl`), [
    { type: 'session', cwd, timestamp: '2026-09-09T00:00:00.000Z' },
    { type: 'message', message: { role: 'user', content: `${id} prompt` } },
    { type: 'message', message: { role: 'assistant', content: `${id} reply` } },
  ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
}

async function createReview(host: BrowserHost, sessionId: string, spec: Record<string, unknown>, headers: Record<string, string> = {}): Promise<string> {
  const res = await fetch(`${host.base}/api/sessions/${encodeURIComponent(sessionId)}/reviews`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Pi-Dish-Client': '1', Authorization: `Bearer ${host.token}`, ...headers },
    body: JSON.stringify(spec),
  });
  const body: unknown = await res.json();
  if (!res.ok || !isRecord(body) || !isRecord(body.review) || typeof body.review.id !== 'string') {
    throw new Error(`Review creation failed (${res.status}): ${JSON.stringify(body)}`);
  }
  return body.review.id;
}

/** Screenshots in the session's uploads directory, where a deck may cite them. */
function seedShots(host: BrowserHost, count: number): { src: string; label: string }[] {
  const dir = path.join(host.home, '.pi/dish/uploads', `pi-${ROOT}`);
  fs.mkdirSync(dir, { recursive: true });
  return Array.from({ length: count }, (_, index) => {
    const src = path.join(dir, `shot-${index}.png`);
    fs.writeFileSync(src, makePng());
    return { src, label: `Shot ${index}` };
  });
}

const card = (context: string, questions = 1, media: unknown[] = [], prompt = 'Pick') => ({
  id: 'c1', title: 'Pick', context, media,
  questions: Array.from({ length: questions }, (_, index) => ({
    id: `q${index}`, type: 'choice', prompt: `${prompt} ${index}`, default: 'a',
    options: ['a', 'b', 'c', 'd', 'e', 'f'].slice(0, questions > 1 ? 6 : 2).map(value => ({ value, label: `Option ${value.toUpperCase()}` })),
  })),
});

/** The deck's top relative to the transcript viewport's top. */
function deckOffset(page: Page, reviewId: string): Promise<number | null> {
  return page.evaluate(id => {
    const deck = document.querySelector(`.review-deck[data-review-id="${id}"]`);
    const messages = document.getElementById('messages');
    return deck && messages ? Math.round(deck.getBoundingClientRect().top - messages.getBoundingClientRect().top) : null;
  }, reviewId);
}

test('phone inbox: Back from a tapped deck returns to the list, a lightbox close cannot pop it, and the header badge survives inactive sessions', async ({ page, fleet }) => {
  const { self, peer } = fleet;
  writeSession(self, EXTRA, self.home);
  const local = await createReview(self, ROOT, { title: 'Local: pick a shot', cards: [card('Look at the shot.', 1, seedShots(self, 1))] });
  await createReview(peer, ROOT, { title: 'Peer: confirm deploy', cards: [card('Deploy?')] });

  // A sentinel entry before the app: a Back too many lands on it, not on a closed window.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${self.base}/manifest.webmanifest`);
  await page.goto(self.base);
  const inbox = page.locator('#reviewInboxView');
  const rows = inbox.locator('.review-inbox-row');
  const emptyBadge = page.locator('#emptyState .review-inbox-btn .review-inbox-badge');
  await expect(emptyBadge).toHaveText('2');
  await page.locator('#emptyState .review-inbox-btn').click();
  await expect(inbox).toBeVisible();
  await expect(rows.locator('.review-inbox-row-title')).toHaveText(['Local: pick a shot', 'Peer: confirm deploy']);
  await expect(page.locator(`[data-review-inbox-key^="${peer.hostId}:"]`)).toBeVisible();

  // Row → deck → Back → the list again → Back → the app, never the sentinel.
  await rows.filter({ hasText: 'Local: pick a shot' }).click();
  const deck = page.locator(`.review-deck[data-review-id="${local}"]`);
  await expect(inbox).toBeHidden();
  await expect(deck).toBeInViewport();
  await page.goBack();
  await expect(inbox).toBeVisible();
  await expect(page).toHaveURL(`${self.base}/`);
  await page.goBack();
  await expect(inbox).toBeHidden();
  await expect(page).toHaveURL(`${self.base}/`);
  await expect(deck).toBeVisible();

  // Closing the lightbox and opening the inbox in one tick: the lightbox's Back lands first and leaves the inbox open.
  await deck.locator('.review-shot-btn[data-card-index="0"][data-shot-index="0"]').click();
  const lightbox = page.locator('.lightbox-overlay.review-lightbox');
  await expect(lightbox).toBeVisible();
  await expect.poll(() => page.evaluate(() => typeof (history.state as Record<string, unknown> | null)?.piDishReviewLightbox)).toBe('number');
  await page.evaluate(() => {
    const close = document.querySelector<HTMLButtonElement>('.review-lightbox-close');
    const open = document.querySelector<HTMLButtonElement>('.session-header > .review-inbox-phone');
    if (!close || !open) throw new Error('Missing lightbox close or header inbox button');
    close.click();
    open.click();
  });
  await expect.poll(() => page.evaluate(() => typeof (history.state as Record<string, unknown> | null)?.piDishReviewInbox)).toBe('string');
  await expect(lightbox).toHaveCount(0);
  await expect(inbox).toBeVisible();
  await page.goBack();
  await expect(inbox).toBeHidden();
  await expect(page).toHaveURL(`${self.base}/`);

  // A warm row tap whose host lookup is still out when the user goes Back: the restored inbox stays,
  // the late lookup selects nothing, and the next Back closes the inbox inside the app.
  let lookup: ((route: Route) => void) | null = null;
  const lookupHeld = new Promise<Route>(resolve => { lookup = resolve; });
  const listUrl = (url: URL) => url.href.startsWith(self.base) && url.pathname === '/api/sessions';
  const holdList = (route: Route) => {
    const hold = lookup;
    lookup = null;
    if (hold) hold(route); else void route.continue();
  };
  await page.locator('.session-header > .review-inbox-phone').click();
  await expect(inbox).toBeVisible();
  await page.route(listUrl, holdList);
  await rows.filter({ hasText: 'Local: pick a shot' }).click();
  await expect(inbox).toBeHidden();
  const held = await lookupHeld;
  await page.goBack();
  await expect(inbox).toBeVisible();
  const answered = page.waitForResponse(response => response.request() === held.request());
  await held.continue();
  await answered;
  await page.unroute(listUrl, holdList);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 100))));
  await expect(inbox).toBeVisible();
  await page.goBack();
  await expect(inbox).toBeHidden();
  await expect(page).toHaveURL(`${self.base}/`);

  // Answering removes the row and lowers the count.
  const headerBadge = page.locator('.session-header > .review-inbox-phone .review-inbox-badge');
  await expect(headerBadge).toHaveText('2');
  await deck.locator('[data-review-action="submit"]').first().click();
  await expect(headerBadge).toHaveText('1');
  await page.locator('.session-header > .review-inbox-phone').click();
  await expect(rows.locator('.review-inbox-row-title')).toHaveText(['Peer: confirm deploy']);
  await page.goBack();
  await expect(inbox).toBeHidden();

  // An inactive session hides its actions; the fleet-wide badge stays.
  await page.getByRole('button', { name: 'Open session list' }).first().click();
  await page.locator('#tabAll').click();
  await page.locator(`.session-item[data-id="${EXTRA}"][data-host="${self.hostId}"]`).click();
  await expect(page.locator('#sessionName')).toContainText('idle-extra');
  await expect(page.locator('.session-actions')).toBeHidden();
  await expect(headerBadge).toBeVisible();
  await expect(headerBadge).toHaveText('1');
});

test('inbox taps reveal the tapped deck (cold, warm, pinned tail), and polls keep row focus', async ({ page, fleet }) => {
  const { self, peer } = fleet;
  await page.setViewportSize({ width: 1100, height: 600 });
  const context = 'Enough context to make this deck taller than half of the transcript viewport. '.repeat(6).trim();
  const prompt = 'A long prompt that wraps across several lines so each question takes real height in the card. '.repeat(3).trim();
  const shots = seedShots(self, 4);
  const one = await createReview(self, ROOT, { title: 'Deck one', cards: [card(context, 3, shots, prompt)] });
  const two = await createReview(self, ROOT, { title: 'Deck two', cards: [card(context, 3, shots, prompt)] });
  const inbox = page.locator('#reviewInboxView');
  const rowFor = (title: string) => inbox.locator('.review-inbox-row').filter({ hasText: title });
  const tap = async (title: string) => {
    await page.locator('#btnReviewInbox').click();
    await expect(inbox).toBeVisible();
    await rowFor(title).click();
    await expect(inbox).toBeHidden();
  };
  const atTop = async (id: string) => {
    const offset = await deckOffset(page, id);
    return offset !== null && offset >= -8 && offset <= 120;
  };
  // Lands there and stays: later renders (transcript catch-up, tail following) must not move it off.
  const revealed = async (id: string) => {
    await expect.poll(() => atTop(id), { timeout: 8000 }).toBe(true);
    await page.waitForTimeout(400);
    expect(await atTop(id)).toBe(true);
  };
  const followTail = () => page.evaluate(() => {
    const messages = document.getElementById('messages');
    if (!messages) throw new Error('No transcript');
    messages.scrollTop = messages.scrollHeight;
    messages.dispatchEvent(new Event('scroll'));
  });

  // Cold: the transcript loads following its tail, which would otherwise pull the view to the first open deck.
  await tap('Deck two');
  await revealed(two);
  const fits = await page.evaluate(ids => {
    const messages = document.getElementById('messages');
    const heights = ids.map(id => document.querySelector(`.review-deck[data-review-id="${id}"]`)?.getBoundingClientRect().height ?? 0);
    return messages ? heights.every(height => height > messages.clientHeight / 2) : true;
  }, [one, two]);
  expect(fits, 'both decks cannot share one viewport').toBe(true);
  // Warm, with the transcript following its tail: each tap binds to the selection it starts.
  await followTail();
  await tap('Deck one');
  await revealed(one);
  await followTail();
  await tap('Deck two');
  await revealed(two);

  // A poll that adds a row leaves the focused, unchanged row's node (and focus) in place.
  await page.locator('#btnReviewInbox').click();
  await rowFor('Deck one').focus();
  await page.evaluate(() => document.activeElement?.setAttribute('data-focus-probe', '1'));
  await createReview(peer, ROOT, { title: 'Peer arrives', cards: [card('New.')] });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(rowFor('Peer arrives')).toBeVisible();
  expect(await page.evaluate(() => document.activeElement?.getAttribute('data-focus-probe'))).toBe('1');
});

/** PIN 4321 on self, one private review and one public review. */
async function seedPrivateReview(self: BrowserHost): Promise<void> {
  const pin = await fetch(`${self.base}/api/private-sessions/pin`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: '4321' }) });
  expect(pin.status).toBe(200);
  const unlocked: unknown = await (await fetch(`${self.base}/api/private-sessions/unlock`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: '4321' }),
  })).json();
  const unlockToken = isRecord(unlocked) && typeof unlocked.token === 'string' ? unlocked.token : '';
  expect(unlockToken).not.toBe('');
  const privateId = '2026-09-09T00-05-00-private01';
  const privateDir = path.join(self.home, '.local', 'state', 'pi-dish', 'private-sessions', 'pi');
  fs.mkdirSync(privateDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(privateDir, `${privateId}.jsonl`), [
    { type: 'session', cwd: self.home, timestamp: '2026-09-09T00:05:00.000Z' },
    { type: 'message', message: { role: 'user', content: 'Private prompt' } },
  ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
  await createReview(self, privateId, { title: 'Private: salary bands', cards: [card('Secret.')] }, { 'x-pi-dish-private-unlock': unlockToken });
  await createReview(self, ROOT, { title: 'Public: pick a name', cards: [card('Names.')] });
}

async function unlockInUi(page: Page): Promise<void> {
  await page.locator('#btnPrivateSessions').click();
  await page.locator('#privateUnlockPin').fill('4321');
  await page.locator('#privateUnlockForm button[type="submit"]').click();
}

test('a PIN change the host accepted revokes this tab\u2019s unlock even when Settings closed before the answer', async ({ page, fleet }) => {
  const { self } = fleet;
  await seedPrivateReview(self);
  await page.reload();
  const badge = page.locator('#btnReviewInbox .review-inbox-badge');
  const privateTitle = page.getByText('Private: salary bands');
  await unlockInUi(page);
  await expect(badge).toHaveText('2');

  // The host applies the change; its answer reaches the page only after Settings is closed.
  let applied!: (route: Route) => void;
  const held = new Promise<Route>(resolve => { applied = resolve; });
  await page.route(url => url.href.startsWith(self.base) && url.pathname === '/api/private-sessions/pin', async route => {
    if (route.request().method() === 'PUT') applied(route); else await route.continue();
  });
  await page.locator('.global-settings-btn').click();
  await page.locator('#privatePinCurrent').fill('4321');
  await page.locator('#privatePinNew').fill('987654');
  await page.locator('#privatePinSave').click();
  const route = await held;
  const accepted = await route.fetch();
  expect(accepted.status()).toBe(200);
  await page.locator('#settingsModal [data-app-click="closeSettingsModal"]').click();
  await expect(page.locator('#settingsModal')).toBeHidden();

  const unlockedPolls: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/reviews' && request.headers()['x-pi-dish-private-unlock']) unlockedPolls.push(request.url());
  });
  await route.fulfill({ response: accepted });
  await expect(privateTitle).toHaveCount(0);
  await expect(badge).toHaveText('1');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForResponse(response => new URL(response.url()).pathname === '/api/reviews');
  expect(unlockedPolls, 'no poll after the change carries the revoked token').toEqual([]);
  await expect(privateTitle).toHaveCount(0);
});

test('private reviews: the launcher badge counts public ones only, and a PIN change drops private titles at once, even from a late answer', async ({ page, fleet }) => {
  const { self } = fleet;
  await seedPrivateReview(self);

  await page.addInitScript(() => {
    const badges: number[] = [];
    Reflect.set(window, '__launcherBadges', badges);
    Object.defineProperty(Navigator.prototype, 'setAppBadge', { configurable: true, value: (count?: number) => { badges.push(count ?? -1); return Promise.resolve(); } });
    Object.defineProperty(Navigator.prototype, 'clearAppBadge', { configurable: true, value: () => { badges.push(0); return Promise.resolve(); } });
  });
  await page.reload();
  const badge = page.locator('#btnReviewInbox .review-inbox-badge');
  const privateTitle = page.getByText('Private: salary bands');
  await expect(badge).toHaveText('1');

  await unlockInUi(page);
  await expect(badge).toHaveText('2');
  await page.locator('#btnReviewInbox').click();
  await expect(privateTitle).toBeVisible();
  const launcher = () => page.evaluate(() => Reflect.get(window, '__launcherBadges') as number[]);
  // Set once from the first answer; unlocking adds a private review and neither clears nor raises it.
  expect(await launcher()).toEqual([1]);

  // Hold the next unlocked poll; fetch its (private) answer for a late delivery.
  let hold: ((route: Route) => void) | null = null;
  const held = new Promise<Route>(resolve => { hold = resolve; });
  await page.route(url => url.pathname === '/api/reviews', route => {
    const unlockedPoll = !!route.request().headers()['x-pi-dish-private-unlock'];
    if (hold && unlockedPoll) { const settle = hold; hold = null; settle(route); return; }
    void route.continue();
  });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const route = requiredRoute(await held);
  const headers = { ...route.request().headers() };
  delete headers['if-none-match'];
  const stale = await route.fetch({ headers });
  expect(await stale.text()).toContain('Private: salary bands');

  // Changing the PIN revokes this tab's unlock: the private title leaves at once.
  await page.locator('.global-settings-btn').click();
  await page.locator('#privatePinCurrent').fill('4321');
  await page.locator('#privatePinNew').fill('987654');
  await page.locator('#privatePinSave').click();
  await expect(page.locator('#privatePinStatus')).toContainText('PIN saved');
  await expect(privateTitle).toHaveCount(0);
  // Nothing is listed until a poll under the new credentials answers (the held one still blocks it).
  await expect(badge).toBeHidden();

  // The held answer arrives late: discarded, and the next poll settles on public only.
  const repoll = page.waitForResponse(response => new URL(response.url()).pathname === '/api/reviews' && response.request() !== route.request());
  await route.fulfill({ response: stale });
  await repoll;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 50))));
  await expect(privateTitle).toHaveCount(0);
  await expect(badge).toHaveText('1');
  expect(await launcher()).toEqual([1]);
});

export {};
