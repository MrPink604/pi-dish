// Generated test/tool from test/browser/composer-draft-sync.spec.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const fixtures_js_1 = require("./fixtures.js");
const helper_values_js_1 = require("../../lib/helper-values.js");
fixtures_js_1.test.use({ liveSessions: true });
const CLIENT = { 'X-Pi-Dish-Client': '1' };
async function stored(host) {
    const body = await (await fetch(`${host.base}/api/sessions/${fixtures_js_1.ROOT}/draft`, { headers: CLIENT })).json();
    return (0, helper_values_js_1.record)(body) && typeof body.text === 'string' ? body.text : '<invalid>';
}
async function phone(browser, host, hideCapability = false) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    if (hideCapability) {
        // A host from before draft sync: its descriptor names no composerDraftsV1.
        await page.route('**/api/host', async (route) => {
            const response = await route.fetch();
            const body = await response.json();
            if ((0, helper_values_js_1.record)(body) && (0, helper_values_js_1.record)(body.capabilities))
                delete body.capabilities.composerDraftsV1;
            await route.fulfill({ response, json: body });
        });
    }
    await page.goto(`${host.base}/?openHost=${host.hostId}&openSession=${fixtures_js_1.ROOT}`);
    return page;
}
(0, fixtures_js_1.test)('a draft typed on the laptop continues on the phone, and a conflicting edit is offered, not overwritten', async ({ page, fleet, browser }) => {
    await fleet.select(fleet.self);
    await page.locator('#promptInput').fill('Started on the laptop');
    await fixtures_js_1.expect.poll(() => stored(fleet.self)).toBe('Started on the laptop');
    // Nothing typed on the phone yet: the host's draft is adopted silently.
    const mobile = await phone(browser, fleet.self);
    const phoneInput = mobile.locator('#promptInput');
    await (0, fixtures_js_1.expect)(phoneInput).toHaveValue('Started on the laptop');
    await (0, fixtures_js_1.expect)(mobile.locator('#composerNote')).toBeHidden();
    await phoneInput.fill('Started on the laptop, finished on the phone');
    await fixtures_js_1.expect.poll(() => stored(fleet.self)).toBe('Started on the laptop, finished on the phone');
    // The laptop types on top of the revision it last saw: its save is refused and the newer draft is offered.
    await page.locator('#promptInput').fill('Started on the laptop, with laptop edits');
    const note = page.locator('#composerNote');
    await (0, fixtures_js_1.expect)(note).toContainText('A newer draft was saved from another device');
    await (0, fixtures_js_1.expect)(page.locator('#promptInput')).toHaveValue('Started on the laptop, with laptop edits');
    (0, fixtures_js_1.expect)(await stored(fleet.self)).toBe('Started on the laptop, finished on the phone');
    await note.getByRole('button', { name: 'Use newer draft' }).click();
    await (0, fixtures_js_1.expect)(page.locator('#promptInput')).toHaveValue('Started on the laptop, finished on the phone');
    await (0, fixtures_js_1.expect)(note).toBeHidden();
    // "Keep mine" on the phone's next conflict makes its own text the newest draft.
    await page.locator('#promptInput').fill('Laptop wins');
    await fixtures_js_1.expect.poll(() => stored(fleet.self)).toBe('Laptop wins');
    await phoneInput.fill('Phone edit on a stale revision');
    await (0, fixtures_js_1.expect)(mobile.locator('#composerNote')).toContainText('A newer draft was saved from another device');
    await mobile.locator('#composerNote').getByRole('button', { name: 'Keep mine' }).click();
    await fixtures_js_1.expect.poll(() => stored(fleet.self)).toBe('Phone edit on a stale revision');
    // Sending from the phone clears the draft; the laptop's untouched copy empties when it comes back.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await (0, fixtures_js_1.expect)(page.locator('#promptInput')).toHaveValue('Phone edit on a stale revision');
    await mobile.locator('#btnSend').click();
    await (0, fixtures_js_1.expect)(phoneInput).toHaveValue('');
    await fixtures_js_1.expect.poll(() => stored(fleet.self)).toBe('');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await (0, fixtures_js_1.expect)(page.locator('#promptInput')).toHaveValue('');
    await mobile.context().close();
});
(0, fixtures_js_1.test)('a host without the draft route keeps drafts on the device', async ({ fleet, browser }) => {
    const mobile = await phone(browser, fleet.self, true);
    let requests = 0;
    mobile.on('request', request => { if (request.url().includes('/draft'))
        requests++; });
    await mobile.locator('#promptInput').fill('Only on this phone');
    await fixtures_js_1.expect.poll(() => mobile.evaluate(() => Object.keys(localStorage).some(key => key.startsWith('pi-dish-draft-') && localStorage.getItem(key) === 'Only on this phone'))).toBe(true);
    await mobile.waitForTimeout(2000);
    (0, fixtures_js_1.expect)(requests).toBe(0);
    (0, fixtures_js_1.expect)(await stored(fleet.self)).toBe('');
    await mobile.context().close();
});
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1kAAAAASUVORK5CYII=';
(0, fixtures_js_1.test)('tabs sharing localStorage each save only against the revision they adopted', async ({ page, fleet }) => {
    await fleet.select(fleet.self);
    const tab = await page.context().newPage();
    await tab.goto(`${fleet.self.base}/?openHost=${fleet.self.hostId}&openSession=${fixtures_js_1.ROOT}`);
    await (0, fixtures_js_1.expect)(tab.locator('#promptInput')).toHaveValue('');
    // A saves; the untouched tab adopts it on focus and never sends its own empty textarea against A's revision.
    await page.locator('#promptInput').fill('Tab A draft');
    await fixtures_js_1.expect.poll(() => stored(fleet.self)).toBe('Tab A draft');
    await tab.evaluate(() => window.dispatchEvent(new Event('focus')));
    await (0, fixtures_js_1.expect)(tab.locator('#promptInput')).toHaveValue('Tab A draft');
    await page.waitForTimeout(2000);
    (0, fixtures_js_1.expect)(await stored(fleet.self)).toBe('Tab A draft');
    // A's edit is held in flight while the other tab saves: A's stale revision gets the offer, not the host.
    const held = (0, fixtures_js_1.heldRoute)();
    await page.route('**/api/sessions/*/draft', route => route.request().method() === 'PUT' ? held.hold(route) : route.continue());
    await page.locator('#promptInput').fill('Tab A edit');
    const pending = await held.received;
    await tab.locator('#promptInput').fill('Other tab edit');
    await fixtures_js_1.expect.poll(() => stored(fleet.self)).toBe('Other tab edit');
    await pending.continue();
    await page.unroute('**/api/sessions/*/draft');
    const note = page.locator('#composerNote');
    await (0, fixtures_js_1.expect)(note).toContainText('A newer draft was saved from another device');
    await (0, fixtures_js_1.expect)(page.locator('#promptInput')).toHaveValue('Tab A edit');
    (0, fixtures_js_1.expect)(await stored(fleet.self)).toBe('Other tab edit');
    await note.getByRole('button', { name: 'Use newer draft' }).click();
    await (0, fixtures_js_1.expect)(page.locator('#promptInput')).toHaveValue('Other tab edit');
    // A staged attachment is local work: the next draft from elsewhere is offered, and Use newer draft keeps the file staged.
    await page.evaluate(png => {
        const owner = fixtureElement(fixtureApp.features.composerDrafts.key, 'composer owner');
        fixtureApp.features.composerDrafts.images.replace(owner, [{ data: png, mimeType: 'image/png' }]);
    }, PNG);
    await (0, fixtures_js_1.expect)(page.locator('.attachment-thumb')).toHaveCount(1);
    await tab.locator('#promptInput').fill('Other tab, second edit');
    await fixtures_js_1.expect.poll(() => stored(fleet.self)).toBe('Other tab, second edit');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await (0, fixtures_js_1.expect)(note).toContainText('A newer draft was saved from another device');
    await note.getByRole('button', { name: 'Use newer draft' }).click();
    await (0, fixtures_js_1.expect)(page.locator('#promptInput')).toHaveValue('Other tab, second edit');
    await (0, fixtures_js_1.expect)(page.locator('.attachment-thumb')).toHaveCount(1);
    await tab.close();
});
(0, fixtures_js_1.test)('a draft that local storage cannot hold still reaches the host when the session switches mid-debounce', async ({ page, fleet }) => {
    await fleet.select(fleet.self);
    await page.locator('#promptInput').fill('Short draft');
    await fixtures_js_1.expect.poll(() => stored(fleet.self)).toBe('Short draft');
    // The device copy goes missing and cannot be rewritten (quota): only the tab's own text is left.
    await page.evaluate(() => {
        const owner = fixtureElement(fixtureApp.features.composerDrafts.key, 'composer owner');
        const draftKey = fixtureApp.features.composerDrafts.draftKey(owner);
        localStorage.removeItem(draftKey);
        const setItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (name, value) {
            if (name === draftKey)
                throw new DOMException('quota', 'QuotaExceededError');
            setItem.call(this, name, value);
        };
    });
    const long = 'x'.repeat(50_001);
    await page.locator('#promptInput').fill(long);
    await fleet.select(fleet.self, fixtures_js_1.CHILD);
    await fixtures_js_1.expect.poll(() => stored(fleet.self), { timeout: 10_000 }).toBe(long);
    await fleet.select(fleet.self);
    await (0, fixtures_js_1.expect)(page.locator('#promptInput')).toHaveValue(long);
});
(0, fixtures_js_1.test)("another tab's staged file never strips the same literal text from this tab's draft", async ({ page, fleet }) => {
    await fleet.select(fleet.self);
    await page.locator('#promptInput').fill('quote [File #1: a.txt] verbatim');
    await fixtures_js_1.expect.poll(() => stored(fleet.self)).toBe('quote [File #1: a.txt] verbatim');
    const tab = await page.context().newPage();
    await tab.goto(`${fleet.self.base}/?openHost=${fleet.self.hostId}&openSession=${fixtures_js_1.ROOT}`);
    await (0, fixtures_js_1.expect)(tab.locator('#promptInput')).toHaveValue('quote [File #1: a.txt] verbatim');
    // The other tab's own saves are not the subject here: only its staged file's refs in shared storage are.
    await tab.route('**/api/sessions/*/draft', route => route.request().method() === 'PUT' ? route.abort() : route.continue());
    await tab.locator('#attachFileInput').setInputFiles({ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('a') });
    await fixtures_js_1.expect.poll(() => tab.evaluate(() => Object.keys(localStorage).some(key => key.startsWith('pi-dish-draft-refs-')
        && (localStorage.getItem(key) || '').includes('[File #1: a.txt]')))).toBe(true);
    await fleet.select(fleet.self, fixtures_js_1.CHILD);
    await fleet.select(fleet.self);
    await (0, fixtures_js_1.expect)(page.locator('#promptInput')).toHaveValue('quote [File #1: a.txt] verbatim');
    await page.waitForTimeout(2000);
    (0, fixtures_js_1.expect)(await stored(fleet.self)).toBe('quote [File #1: a.txt] verbatim');
    await tab.close();
});
(0, fixtures_js_1.test)('text restored from the device cache is never uploaded; the host clearing it wins until the tab edits', async ({ page, fleet }) => {
    await fleet.select(fleet.self);
    await page.locator('#promptInput').fill('Sent from another device');
    await fixtures_js_1.expect.poll(() => stored(fleet.self)).toBe('Sent from another device');
    // Another device sends it: the host's draft is cleared while this tab is not looking.
    const current = await (await fetch(`${fleet.self.base}/api/sessions/${fixtures_js_1.ROOT}/draft`, { headers: CLIENT })).json();
    const cleared = await fetch(`${fleet.self.base}/api/sessions/${fixtures_js_1.ROOT}/draft`, {
        method: 'PUT', headers: { ...CLIENT, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '', baseRev: (0, helper_values_js_1.record)(current) ? current.rev : '' }),
    });
    (0, fixtures_js_1.expect)(cleared.status).toBe(200);
    await page.goto(`${fleet.self.base}/?openHost=${fleet.self.hostId}&openSession=${fixtures_js_1.ROOT}`);
    await (0, fixtures_js_1.expect)(page.locator('#promptInput')).toHaveValue('');
    await page.waitForTimeout(2000);
    (0, fixtures_js_1.expect)(await stored(fleet.self)).toBe('');
});
