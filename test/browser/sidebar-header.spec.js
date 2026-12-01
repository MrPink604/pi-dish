// Generated test/tool from test/browser/sidebar-header.spec.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const fixtures_js_1 = require("./fixtures.js");
(0, fixtures_js_1.test)('the wordmark stays on one line and no sidebar control overflows at 220, 280 and the maximum width', async ({ page, fleet }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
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
            document.getElementById('btnVault').style.display = '';
            const vaultBadge = document.getElementById('vaultBadge');
            vaultBadge.style.display = '';
            vaultBadge.textContent = '3';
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
                .filter(element => element.getClientRects().length > 0);
            const label = (element) => element.id || element.getAttribute('aria-label') || element.className;
            const overflow = controls.filter(element => {
                const rect = element.getBoundingClientRect();
                return rect.left < bounds.left - 0.5 || rect.right > bounds.right + 0.5;
            }).map(label);
            // Siblings in one row must not overlap either.
            for (const row of ['.sidebar-header', '.sidebar-header-actions', '.sidebar-filter', '.sidebar-dock']) {
                const items = Array.from(document.querySelector(row).children).filter(element => element.getClientRects().length > 0);
                for (let index = 1; index < items.length; index++) {
                    if (items[index].getBoundingClientRect().left < items[index - 1].getBoundingClientRect().right - 0.5)
                        overflow.push(`${label(items[index])} overlaps ${label(items[index - 1])}`);
                }
            }
            const truncated = Array.from(document.querySelectorAll('.sidebar-dock .btn-icon > span'))
                .filter(span => span.scrollWidth > span.clientWidth).map(span => span.textContent || '');
            return { lines: tops.length, wordmarkClipped: h1.scrollWidth > h1.clientWidth, overflow, truncated };
        }, width);
        (0, fixtures_js_1.expect)(layout, `sidebar at ${width}px`).toEqual({ lines: 1, wordmarkClipped: false, overflow: [], truncated: [] });
    }
});
(0, fixtures_js_1.test)('the phone top bar shows Vault while a request waits, and ☰ marks shown private sessions', async ({ page, fleet }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await fleet.select(fleet.self);
    const vault = page.locator('.session-header > .vault-phone');
    await (0, fixtures_js_1.expect)(vault).toBeHidden();
    const expiresAt = Date.now() + 180_000;
    await page.route('**/api/vault', route => route.fulfill({ json: {
            listener: { state: 'ready', account: 'operator@example.com', stale: false },
            pending: [{ id: 'vault-req-1', device: { name: 'desktop', fingerprint: 'ab'.repeat(32) }, action: 'release', itemId: 'bw-1', item: 'Acme',
                    folderId: null, folder: null, fields: ['password'], origin: null, topOrigin: null, originMatch: 'no-origin', allowWindow: true,
                    policyName: null, policyResult: null, reason: 'sign in', session: null, expiresAt }],
            grants: [],
        } }));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await (0, fixtures_js_1.expect)(vault).toBeVisible();
    await (0, fixtures_js_1.expect)(vault.locator('.vault-badge')).toHaveText('1');
    // The arrival toast sits over the top bar; the button is what stays once it is dismissed.
    await page.locator('.ext-ui-toast-close').click();
    await vault.click();
    await (0, fixtures_js_1.expect)(page.locator('.vault-panel')).toBeVisible();
    await vault.click();
    await (0, fixtures_js_1.expect)(page.locator('.vault-panel')).toBeHidden();
    const menu = page.locator('.header-menu-btn');
    (0, fixtures_js_1.expect)(await menu.evaluate(element => getComputedStyle(element, '::after').content)).toBe('none');
    await page.route('**/api/private-sessions/unlock', route => route.fulfill({ json: { token: 'fixture-unlock' } }));
    await menu.click();
    const drawerControl = page.locator('#btnPrivateSessions');
    (0, fixtures_js_1.expect)(await drawerControl.boundingBox()).toMatchObject({ width: 44, height: 44 });
    await drawerControl.click();
    await page.locator('#privateUnlockPin').fill('4321');
    await page.locator('#privateUnlockForm button[type="submit"]').click();
    await (0, fixtures_js_1.expect)(drawerControl).toHaveAttribute('aria-pressed', 'true');
    (0, fixtures_js_1.expect)(await menu.evaluate(element => getComputedStyle(element, '::after').content)).not.toBe('none');
});
