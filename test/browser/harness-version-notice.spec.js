// Generated test/tool from test/browser/harness-version-notice.spec.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const fixtures_js_1 = require("./fixtures.js");
fixtures_js_1.test.use({ liveSessions: true });
/** The fixture's root session as an Antigravity session, now and on every list poll. */
async function asAgy(page) {
    const patch = async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        if (body && typeof body === 'object') {
            for (const list of [Reflect.get(body, 'active'), Reflect.get(body, 'previous')]) {
                if (!Array.isArray(list))
                    continue;
                for (const item of list)
                    if (item && item.id === fixtures_js_1.ROOT)
                        Object.assign(item, { harnessId: 'agy', harnessLabel: 'Antigravity' });
            }
        }
        await route.fulfill({ response, json: body });
    };
    await page.route('**/api/sessions', patch);
    await page.route('**/api/sessions?*', patch);
    await page.evaluate(root => window.fixtureSessionListPatch(root, { harnessId: 'agy', harnessLabel: 'Antigravity' }), fixtures_js_1.ROOT);
}
async function emitStatus(page, fleet, statusKey, statusText) {
    fleet.self.emit('extension_ui_request', { type: 'extension_ui_request', id: `${statusKey}-x`, method: 'setStatus', statusKey, statusText });
    await page.waitForTimeout(0);
}
const TEXT = 'Antigravity 1.5.22 is unverified (tested with 1.5.10, 1.5.13)';
for (const statusKey of ['harness-version', 'agy-version']) {
    (0, fixtures_js_1.test)(`a ${statusKey} notice is one ⚠ on the harness chip, not a header line, on a phone`, async ({ page, fleet }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await asAgy(page);
        await fleet.select(fleet.self);
        const chip = page.locator('#sessionHarness');
        await (0, fixtures_js_1.expect)(chip).toBeVisible();
        // The header's last row is the lineage link, filled in when the root's lineage arrives after selection.
        await (0, fixtures_js_1.expect)(page.locator('#sessionRelations')).toContainText('Subagents · 1');
        const before = await page.locator('.session-header').boundingBox();
        await emitStatus(page, fleet, statusKey, TEXT);
        const warn = chip.locator('.harness-version-warn');
        await (0, fixtures_js_1.expect)(warn).toBeVisible();
        await (0, fixtures_js_1.expect)(warn).toHaveAttribute('title', TEXT);
        await (0, fixtures_js_1.expect)(page.locator('#extUiStatuses')).toBeHidden();
        const after = await page.locator('.session-header').boundingBox();
        (0, fixtures_js_1.expect)(after?.height).toBe(before?.height);
        const box = await warn.boundingBox(), chipBox = await chip.boundingBox();
        (0, fixtures_js_1.expect)(box && chipBox && box.y >= chipBox.y && box.y + box.height <= chipBox.y + chipBox.height + 1).toBe(true);
        // Tapping the glyph shows the text without opening harness settings.
        await warn.click();
        await (0, fixtures_js_1.expect)(page.locator('.ext-ui-toast.warning')).toContainText(TEXT);
        await (0, fixtures_js_1.expect)(page.locator('#harnessSettingsModal')).toBeHidden();
        // An unrelated status still uses the strip; clearing the notice removes the glyph.
        await emitStatus(page, fleet, 'other', 'Other status');
        await (0, fixtures_js_1.expect)(page.locator('#extUiStatuses')).toBeVisible();
        await emitStatus(page, fleet, statusKey, '');
        await (0, fixtures_js_1.expect)(warn).toHaveCount(0);
    });
}
