// Generated test/tool from test/browser/sidebar-header.spec.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const fixtures_js_1 = require("./fixtures.js");
const PHONE = { width: 390, height: 844 };
async function routePendingVault(page) {
    const expiresAt = Date.now() + 180_000;
    await page.route('**/api/vault', route => route.fulfill({ json: {
            listener: { state: 'ready', account: 'operator@example.com', stale: false },
            pending: [{ id: 'vault-req-1', device: { name: 'desktop', fingerprint: 'ab'.repeat(32) }, action: 'release', itemId: 'bw-1', item: 'Acme',
                    folderId: null, folder: null, fields: ['password'], origin: null, topOrigin: null, originMatch: 'no-origin', allowWindow: true,
                    policyName: null, policyResult: null, reason: 'sign in', session: null, expiresAt }],
            grants: [],
        } }));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
}
/** The pip as painted: its colour, its opacity, and whether it hit-tests inside its own ☰. */
function pipOf(menu) {
    return menu.evaluate(button => {
        const after = getComputedStyle(button, '::after');
        if (after.content === 'none')
            return null;
        const probe = document.createElement('i');
        probe.style.background = 'var(--cyan)';
        document.body.append(probe);
        const cyan = getComputedStyle(probe).backgroundColor;
        probe.remove();
        const rect = button.getBoundingClientRect(), size = parseFloat(after.width);
        const x = rect.right - parseFloat(after.right) - size / 2, y = rect.top + parseFloat(after.top) + size / 2;
        return { cyan: after.backgroundColor === cyan, opacity: after.opacity, visibility: after.visibility, size,
            anchored: getComputedStyle(button).position !== 'static', hit: document.elementFromPoint(x, y)?.closest('.menu-btn') === button };
    });
}
(0, fixtures_js_1.test)('the wordmark stays on one line and no sidebar control overflows at 220, 280 and the maximum width', async ({ page, fleet }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await routePendingVault(page);
    await (0, fixtures_js_1.expect)(page.locator('#btnVault')).toBeVisible();
    for (const width of [220, 280, 720]) {
        const layout = await page.evaluate((width) => {
            const sidebar = document.getElementById('sidebar');
            sidebar.style.width = `${width}px`;
            // Worst case: every gated header control and badge showing, plus Routines.
            const reviews = document.getElementById('btnReviewInbox');
            reviews.hidden = false;
            const reviewBadge = reviews.querySelector('.review-inbox-badge');
            reviewBadge.hidden = false;
            reviewBadge.textContent = '12';
            document.getElementById('btnRoutines').style.display = '';
            const h1 = document.querySelector('.sidebar-header h1');
            const range = document.createRange();
            range.selectNodeContents(h1);
            const half = parseFloat(getComputedStyle(h1).fontSize) / 2;
            const tops = [];
            for (const rect of Array.from(range.getClientRects()))
                if (!tops.some(top => Math.abs(top - rect.bottom) < half))
                    tops.push(rect.bottom);
            const bounds = sidebar.getBoundingClientRect();
            const controls = Array.from(document.querySelectorAll('.sidebar-header h1, .sidebar-header-actions > *, .sidebar-filter > *, .sidebar-dock > *'))
                .filter(element => element.checkVisibility());
            const label = (element) => element.id || element.getAttribute('aria-label') || element.tagName.toLowerCase();
            const overflow = controls.filter(element => {
                const rect = element.getBoundingClientRect();
                return rect.left < bounds.left - 0.5 || rect.right > bounds.right + 0.5;
            }).map(label);
            // Siblings in one row must not overlap either.
            for (const row of ['.sidebar-header', '.sidebar-header-actions', '.sidebar-filter', '.sidebar-dock']) {
                const items = Array.from(document.querySelector(row).children).filter(element => element.checkVisibility());
                for (let index = 1; index < items.length; index++) {
                    if (items[index].getBoundingClientRect().left < items[index - 1].getBoundingClientRect().right - 0.5)
                        overflow.push(`${label(items[index])} overlaps ${label(items[index - 1])}`);
                }
            }
            const truncated = Array.from(document.querySelectorAll('.sidebar-dock .btn-icon > span'))
                .filter(span => span.scrollWidth > span.clientWidth).map(span => span.textContent || '');
            return { visible: controls.map(label), lines: tops.length, wordmarkClipped: h1.scrollWidth > h1.clientWidth, overflow, truncated };
        }, width);
        (0, fixtures_js_1.expect)(layout, `sidebar at ${width}px`).toEqual({
            visible: ['h1', 'btnReviewInbox', 'btnVault', 'btnPrivateSessions', 'filterInput', 'Search all sessions', 'Refresh sessions', 'viewToggle',
                'Usage and spend', 'btnFleet', 'btnRoutines', 'Skills', 'Settings'],
            lines: 1, wordmarkClipped: false, overflow: [], truncated: [],
        });
    }
    // The accent follows the open view, not just aria-current.
    const accented = () => page.evaluate(() => {
        const probe = document.createElement('i');
        probe.style.color = 'var(--accent)';
        document.body.append(probe);
        const accent = getComputedStyle(probe).color;
        probe.remove();
        return Array.from(document.querySelectorAll('.sidebar-dock .btn-icon')).filter(button => getComputedStyle(button).color === accent).map(button => button.getAttribute('aria-label'));
    });
    await page.locator('#btnFleet').click();
    await (0, fixtures_js_1.expect)(page.locator('.sidebar-dock [aria-current="page"]')).toHaveCount(1);
    await (0, fixtures_js_1.expect)(page.locator('#btnFleet')).toHaveAttribute('aria-current', 'page');
    await fixtures_js_1.expect.poll(accented).toEqual(['Fleet']);
    await page.locator('.sidebar-dock [data-app-click="openUsageView"]').click();
    await (0, fixtures_js_1.expect)(page.locator('.sidebar-dock [aria-current="page"]')).toHaveAttribute('data-app-click', 'openUsageView');
    await fixtures_js_1.expect.poll(accented).toEqual(['Usage and spend']);
});
(0, fixtures_js_1.test)('the phone top bar shows Vault while a request waits, and ☰ marks shown private sessions until relocked', async ({ page, fleet }) => {
    await page.setViewportSize(PHONE);
    await fleet.select(fleet.self);
    const vault = page.locator('.session-header > .vault-phone');
    await (0, fixtures_js_1.expect)(vault).toBeHidden();
    await routePendingVault(page);
    await (0, fixtures_js_1.expect)(vault).toBeVisible();
    await (0, fixtures_js_1.expect)(vault.locator('.vault-badge')).toHaveText('1');
    await (0, fixtures_js_1.expect)(vault).toHaveAccessibleDescription('1 vault request waiting');
    // The arrival toast sits over the top bar; the button is what stays once it is dismissed.
    await page.locator('.ext-ui-toast-close').click();
    await vault.click();
    await (0, fixtures_js_1.expect)(page.locator('.vault-panel')).toBeVisible();
    await vault.click();
    await (0, fixtures_js_1.expect)(page.locator('.vault-panel')).toBeHidden();
    const sessionMenu = page.locator('.header-menu-btn');
    (0, fixtures_js_1.expect)(await pipOf(sessionMenu)).toBeNull();
    await page.route('**/api/private-sessions/unlock', route => route.fulfill({ json: { token: 'fixture-unlock' } }));
    await page.route('**/api/private-sessions/lock', route => route.fulfill({ json: { ok: true } }));
    await sessionMenu.click();
    const privateButton = page.locator('#btnPrivateSessions');
    (0, fixtures_js_1.expect)(await privateButton.boundingBox()).toMatchObject({ width: 44, height: 44 });
    await privateButton.click();
    await page.locator('#privateUnlockPin').fill('4321');
    await page.locator('#privateUnlockForm button[type="submit"]').click();
    await (0, fixtures_js_1.expect)(privateButton).toHaveAttribute('aria-pressed', 'true');
    // With the drawer closed, the session's own ☰ shows the pip.
    await page.locator('#sidebarOverlay').click({ position: { x: 370, y: 400 } });
    await fixtures_js_1.expect.poll(() => pipOf(sessionMenu)).toEqual({ cyan: true, opacity: '1', visibility: 'visible', size: 8, anchored: true, hit: true });
    // A takeover's ☰ carries it too, once the drawer has slid away again.
    await sessionMenu.click();
    await page.locator('#btnFleet').click();
    const fleetMenu = page.locator('.fleet-view .menu-btn');
    await (0, fixtures_js_1.expect)(fleetMenu).toBeVisible();
    await fixtures_js_1.expect.poll(() => pipOf(fleetMenu)).toEqual({ cyan: true, opacity: '1', visibility: 'visible', size: 8, anchored: true, hit: true });
    // Relocking reloads the page; the pip goes with the unlock. The peer is still locked, so the eye offers it beside Hide.
    await fleetMenu.click();
    await privateButton.click();
    await Promise.all([page.waitForEvent('load'), page.locator('#privateUnlockHide').click()]);
    await (0, fixtures_js_1.expect)(privateButton).toHaveAttribute('aria-pressed', 'false');
    const menu = page.locator('.menu-btn:visible').first();
    await (0, fixtures_js_1.expect)(menu).toBeVisible();
    (0, fixtures_js_1.expect)(await pipOf(menu)).toBeNull();
});
/** The pre-dock header as shipped in 9dcfd0ba, frozen: nine buttons, Refresh last, no compact class. */
const PRE_DOCK_HEADER = `<div class="sidebar-header">
  <h1><span class="wordmark-pi">π</span>-dish</h1>
  <div class="sidebar-header-actions">
    <button class="btn-icon" data-app-click="openUsageView" title="Usage and spend" aria-label="Usage and spend"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 20v-8M12 20V5M19 20v-5"/><path d="M3 20h18"/></svg></button>
    <button class="btn-icon" data-app-click="openSkillsView" title="Skills" aria-label="Skills"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 7c-1.6-1.6-3.9-2.5-6-2.5H3v13h3c2.1 0 4.4.9 6 2.5 1.6-1.6 3.9-2.5 6-2.5h3v-13h-3c-2.1 0-4.4.9-6 2.5z"/><path d="M12 7v13"/></svg></button>
    <button class="btn-icon" id="btnRoutines" style="display:none" data-app-click="openRoutinesView" title="Routines" aria-label="Routines"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7.5V12l3 1.8"/></svg></button>
    <button class="btn-icon review-inbox-btn" id="btnReviewInbox" hidden data-review-inbox-button="supported" data-app-click="openReviewInbox" title="Reviews" aria-label="Reviews"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 13h5l1.5 3h5L16 13h5"/><path d="M5.5 5h13L21 13v6H3v-6z"/></svg><span class="review-inbox-badge" hidden></span></button>
    <button class="btn-icon vault-btn" id="btnVault" style="display:none" data-app-click="toggleVaultPanel" title="Vault approvals" aria-label="Vault approvals"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg><span class="vault-badge" id="vaultBadge" style="display:none"></span></button>
    <button class="btn-icon" id="btnFleet" data-app-click="openFleetView" title="Fleet" aria-label="Fleet"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v13"/><path d="M12 4l6.5 10H12"/><path d="M12 7l-5 7h5"/><path d="M3 17h18l-2.5 3.5h-13z"/></svg></button>
    <button class="btn-icon private-sessions-btn" id="btnPrivateSessions" data-app-click="togglePrivateSessions" title="Show private sessions (PIN)" aria-label="Private sessions" aria-pressed="false"><svg class="private-eye-off" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3l18 18"/><path d="M10.6 5.1A9.8 9.8 0 0 1 12 5c6 0 9.5 7 9.5 7a17 17 0 0 1-3 3.8M6.6 6.6C3.9 8.4 2.5 12 2.5 12s3.5 7 9.5 7a9.4 9.4 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg><svg class="private-eye" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 12S6 5 12 5s9.5 7 9.5 7-3.5 7-9.5 7S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/></svg></button>
    <button class="btn-icon global-settings-btn" data-app-click="openSettingsModal" title="Settings" aria-label="Settings">⚙</button>
    <button class="btn-icon" data-app-click="refreshSessions" title="Refresh"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12a9 9 0 11-2.636-6.364"/><path d="M21 3v6h-6"/></svg></button>
  </div>
</div>
`;
/** The current shell with the frozen pre-dock header: no views dock, no filter-row Refresh, no phone Vault. */
function preDockShell(html) {
    const header = /<div class="sidebar-header sidebar-header-compact">[\s\S]*?(?=<div class="sidebar-tabs">)/.exec(html);
    const dock = /<nav class="sidebar-dock"[\s\S]*?<\/nav>/.exec(html);
    const refresh = /<button class="btn-icon filter-refresh-btn"[\s\S]*?<\/button>/.exec(html);
    if (!header || !dock || !refresh)
        throw new Error('The current shell lacks the compact header, the views dock or the filter-row Refresh');
    return html.replace(header[0], PRE_DOCK_HEADER).replace(dock[0], '').replace(refresh[0], '')
        .replace(/<div class="empty-alerts">([\s\S]*?)<\/div>/, '$1')
        .replace(/<button class="btn-icon vault-btn vault-waiting vault-phone"[\s\S]*?<\/button>/g, '');
}
fixtures_js_1.test.describe('a cached pre-dock page served the current stylesheet and script', () => {
    fixtures_js_1.test.use({ hasTouch: true });
    (0, fixtures_js_1.test)('taps reach ☰, Refresh and Settings on a phone', async ({ page, fleet }) => {
        await page.route(url => url.pathname === '/', async (route) => {
            const response = await route.fetch();
            await route.fulfill({ response, body: preDockShell(await response.text()) });
        });
        await page.setViewportSize(PHONE);
        await page.reload();
        await (0, fixtures_js_1.expect)(page.locator('.sidebar-dock')).toHaveCount(0);
        await (0, fixtures_js_1.expect)(page.locator('.sidebar-header-actions > .btn-icon')).toHaveCount(9);
        const center = async (locator) => {
            const box = (await locator.boundingBox());
            return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        };
        const menu = page.locator('.menu-btn:visible').first();
        await (0, fixtures_js_1.expect)(menu).toBeVisible();
        const tapMenu = await center(menu);
        await page.touchscreen.tap(tapMenu.x, tapMenu.y);
        await (0, fixtures_js_1.expect)(page.locator('#sidebar')).toHaveClass(/\bopen\b/);
        await (0, fixtures_js_1.expect)(page.locator('#privateUnlockModal')).toBeHidden();
        // Measure Settings once the drawer has finished sliding in.
        await fixtures_js_1.expect.poll(() => page.locator('#sidebar').evaluate(element => element.getBoundingClientRect().left)).toBe(0);
        // Refresh is the last header button, as shipped; its tap reloads the session list.
        const refresh = page.locator('.sidebar-header-actions > [data-app-click="refreshSessions"]');
        await (0, fixtures_js_1.expect)(refresh).toBeVisible();
        await (0, fixtures_js_1.expect)(page.locator('.sidebar-header-actions > .btn-icon').last()).toHaveAttribute('data-app-click', 'refreshSessions');
        const tapRefresh = await center(refresh);
        (0, fixtures_js_1.expect)(tapRefresh.x).toBeLessThan(PHONE.width);
        const listRequest = page.waitForRequest(request => new URL(request.url()).pathname === '/api/sessions', { timeout: 5000 });
        await page.touchscreen.tap(tapRefresh.x, tapRefresh.y);
        await listRequest;
        const settings = page.locator('.global-settings-btn');
        await (0, fixtures_js_1.expect)(settings).toBeVisible();
        const tapSettings = await center(settings);
        (0, fixtures_js_1.expect)(tapSettings.x).toBeLessThan(PHONE.width);
        await page.touchscreen.tap(tapSettings.x, tapSettings.y);
        await (0, fixtures_js_1.expect)(page.locator('#settingsModal')).toBeVisible();
    });
});
