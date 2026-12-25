// Generated test/tool from test/browser/vault-approvals.spec.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
const fixtures_js_1 = require("./fixtures.js");
const PHONE_VIEWPORT = { width: 390, height: 844 };
const DESKTOP_VIEWPORT = { width: 1280, height: 800 };
function buildOverview(expiresAt, session) {
    return {
        listener: { state: 'ready', account: 'operator@example.com', stale: false },
        pending: [
            {
                id: 'vault-req-cu-1',
                device: { name: 'cu-sandbox-proxy', fingerprint: 'cc'.repeat(32) },
                action: 'release',
                itemId: 'bw-acme-1',
                item: 'Acme Portal',
                folderId: 'folder-cu-1',
                folder: 'cu-sandbox',
                fields: ['username', 'password'],
                origin: 'https://portal.acme.com',
                topOrigin: 'https://www.acme.com',
                originMatch: 'match',
                allowWindow: false,
                policyName: 'cu-sandbox',
                policyResult: 'allowed',
                reason: 'sign in to check order',
                session: session ? { ref: session.ref, name: 'CU Task', host: session.host } : null,
                expiresAt,
            },
            {
                id: 'vault-req-legacy-1',
                device: { name: 'desktop', fingerprint: 'ab'.repeat(32) },
                action: 'release',
                item: 'fleet-sudo-desktop',
                folder: null,
                fields: ['password'],
                origin: null,
                originMatch: 'no-origin',
                allowWindow: true,
                policyName: null,
                policyResult: 'default',
                reason: 'install package',
                session: null,
                expiresAt,
            },
            {
                id: 'vault-req-mismatch-1',
                device: { name: 'desktop', fingerprint: 'ab'.repeat(32) },
                action: 'release',
                item: 'Unrestricted Origin Test',
                folder: null,
                fields: ['password'],
                origin: 'https://other.example',
                topOrigin: 'https://other.example',
                originMatch: 'mismatch',
                allowWindow: true,
                policyName: null,
                policyResult: 'default',
                reason: null,
                session: null,
                expiresAt,
            },
        ],
        recent: [],
        grants: [],
    };
}
async function openVaultPanel(page, overview) {
    await page.route('**/api/vault', route => route.fulfill({ json: overview }));
    await page.evaluate(() => fixtureApp.features.vaultApprovals.open(''));
    await (0, fixtures_js_1.expect)(page.locator('.vault-panel')).toBeVisible();
}
(0, fixtures_js_1.test)('approval cards render origin, match badges, policy name, and window gating cleanly at phone width (390x844)', async ({ page, fleet }) => {
    await page.setViewportSize(PHONE_VIEWPORT);
    const overview = buildOverview(Date.now() + 180_000);
    const decisions = [];
    await page.route(`${fleet.self.base}/api/vault/requests/*/decision`, async (route) => {
        const body = JSON.parse(route.request().postData() || '{}');
        decisions.push({ url: new URL(route.request().url()).pathname, decision: body.decision });
        await route.fulfill({ json: { request: { id: 'vault-req-cu-1', status: 'approved' } } });
    });
    await openVaultPanel(page, overview);
    const cuCard = page.locator('.vault-panel .vault-card[data-vault-request="vault-req-cu-1"]');
    await (0, fixtures_js_1.expect)(cuCard).toBeVisible();
    await (0, fixtures_js_1.expect)(cuCard.locator('.vault-policy')).toHaveText('cu-sandbox');
    await (0, fixtures_js_1.expect)(cuCard.locator('.vault-origin').first()).toHaveText('https://portal.acme.com');
    await (0, fixtures_js_1.expect)(cuCard.locator('.vault-top-origin')).toHaveText('https://www.acme.com');
    await (0, fixtures_js_1.expect)(cuCard.locator('[data-vault-origin-match="match"]')).toHaveText('exact match');
    await (0, fixtures_js_1.expect)(cuCard.locator('[data-vault-decision="approve"]')).toBeVisible();
    await (0, fixtures_js_1.expect)(cuCard.locator('[data-vault-decision="deny"]')).toBeVisible();
    await (0, fixtures_js_1.expect)(cuCard.locator('[data-vault-decision="approve-window"]')).toHaveCount(0);
    const legacyCard = page.locator('.vault-panel .vault-card[data-vault-request="vault-req-legacy-1"]');
    await (0, fixtures_js_1.expect)(legacyCard.locator('[data-vault-origin-match="no-origin"]')).toHaveText('no origin');
    await (0, fixtures_js_1.expect)(legacyCard.locator('.vault-policy')).toHaveCount(0);
    await (0, fixtures_js_1.expect)(legacyCard.locator('[data-vault-decision="approve-window"]')).toBeVisible();
    const mismatchCard = page.locator('.vault-panel .vault-card[data-vault-request="vault-req-mismatch-1"]');
    await (0, fixtures_js_1.expect)(mismatchCard.locator('.vault-origin')).toHaveText('https://other.example');
    await (0, fixtures_js_1.expect)(mismatchCard.locator('.vault-top-origin')).toHaveCount(0);
    await (0, fixtures_js_1.expect)(mismatchCard.locator('[data-vault-origin-match="mismatch"]')).toHaveText('mismatch');
    const panelMetrics = await page.locator('.vault-panel').evaluate(el => {
        const rect = el.getBoundingClientRect();
        return {
            left: rect.left,
            right: rect.right,
            viewportWidth: window.innerWidth,
            overflowX: el.scrollWidth - el.clientWidth,
        };
    });
    (0, fixtures_js_1.expect)(panelMetrics.left).toBeGreaterThanOrEqual(0);
    (0, fixtures_js_1.expect)(panelMetrics.right).toBeLessThanOrEqual(panelMetrics.viewportWidth);
    (0, fixtures_js_1.expect)(panelMetrics.overflowX).toBeLessThanOrEqual(1);
    await cuCard.locator('[data-vault-decision="approve"]').click();
    await fixtures_js_1.expect.poll(() => decisions.length).toBe(1);
    (0, fixtures_js_1.expect)(decisions[0]).toEqual({ url: '/api/vault/requests/vault-req-cu-1/decision', decision: 'approve' });
});
fixtures_js_1.test.describe('desktop approval cards (1280x800)', () => {
    fixtures_js_1.test.use({ liveSessions: true });
    (0, fixtures_js_1.test)('approval cards render policy badge, origin match, docked card, and server error feedback on desktop', async ({ page, fleet }) => {
        await page.setViewportSize(DESKTOP_VIEWPORT);
        await fleet.select(fleet.self, fixtures_js_1.ROOT);
        const selfHostLabel = await page.evaluate((id) => {
            const all = [...fixtureApp.features.sessionState.sessions.active, ...fixtureApp.features.sessionState.sessions.previous];
            const match = all.find(entry => entry.id === id && (entry.host || null) === (fixtureApp.features.sessionState.currentSession?.host || null));
            return match?.hostLabel || '';
        }, fixtures_js_1.ROOT);
        const overview = buildOverview(Date.now() + 180_000, {
            ref: selfHostLabel ? `${selfHostLabel}/${fixtures_js_1.ROOT}` : fixtures_js_1.ROOT,
            host: selfHostLabel || null,
        });
        await page.route(`${fleet.self.base}/api/vault`, route => route.fulfill({ json: overview }));
        await page.route(`${fleet.self.base}/api/vault/requests/vault-req-legacy-1/decision`, route => route.fulfill({ status: 400, json: { error: 'Window approvals are disabled by policy for this device' } }));
        await page.evaluate(() => fixtureApp.features.vaultApprovals.open(''));
        const panel = page.locator('.vault-panel');
        await (0, fixtures_js_1.expect)(panel).toBeVisible();
        // The session-linked CU request also docks above the composer without a window button.
        const dockedCard = page.locator('#vaultSessionDock .vault-card[data-vault-request="vault-req-cu-1"]');
        await (0, fixtures_js_1.expect)(dockedCard).toBeVisible();
        await (0, fixtures_js_1.expect)(dockedCard.locator('.vault-policy')).toHaveText('cu-sandbox');
        await (0, fixtures_js_1.expect)(dockedCard.locator('.vault-origin').first()).toHaveText('https://portal.acme.com');
        await (0, fixtures_js_1.expect)(dockedCard.locator('.vault-top-origin')).toHaveText('https://www.acme.com');
        await (0, fixtures_js_1.expect)(dockedCard.locator('[data-vault-origin-match="match"]')).toHaveText('exact match');
        await (0, fixtures_js_1.expect)(dockedCard.locator('[data-vault-decision="approve-window"]')).toHaveCount(0);
        // Panel also renders the legacy no-origin card and mismatch badge cleanly at desktop width.
        const mismatchCard = panel.locator('.vault-card[data-vault-request="vault-req-mismatch-1"]');
        await (0, fixtures_js_1.expect)(mismatchCard.locator('.vault-origin')).toHaveText('https://other.example');
        await (0, fixtures_js_1.expect)(mismatchCard.locator('[data-vault-origin-match="mismatch"]')).toHaveText('mismatch');
        // If the server rejects a window decision (e.g. policy tightened after load), the panel surfaces the server error.
        await panel.locator('.vault-card[data-vault-request="vault-req-legacy-1"] [data-vault-decision="approve-window"]').click();
        await (0, fixtures_js_1.expect)(panel.locator('.vault-notice')).toContainText('Window approvals are disabled by policy for this device');
    });
});
const SELF_DEVICE = { name: 'self-host', fingerprint: 'aa'.repeat(32) };
const PEER_DEVICE = { name: 'peer', fingerprint: 'bb'.repeat(32) };
const FAKE_ITEMS = [
    { id: 'bw-reg-1', name: 'Container Registry', kind: 'login', uris: ['https://ghcr.io/v2'], fields: ['username', 'password', 'uri', 'totp', 'notes', 'field:api_token'] },
    { id: 'bw-note-1', name: 'Deploy Key Note', kind: 'note', uris: [], fields: ['notes'] },
    { id: 'bw-xss-1', name: '<b>Evil</b><img src=x onerror=alert(1)>', kind: 'login', uris: ['https://evil.example'], fields: ['password'] },
];
fixtures_js_1.test.describe('session vault attachments UI (desktop 1280x800)', () => {
    fixtures_js_1.test.use({ liveSessions: true });
    (0, fixtures_js_1.test)('attach flow, field defaults, 3 s poll stability, hints on prompt/steer/follow-up, XSS escaping, device select, and remove', async ({ page, fleet }) => {
        await page.setViewportSize(DESKTOP_VIEWPORT);
        await fleet.select(fleet.self, fixtures_js_1.ROOT);
        const selfLabel = await page.evaluate(() => fixtureApp.features.hostDirectory.self.label || 'self');
        const devices = [{ name: selfLabel, fingerprint: SELF_DEVICE.fingerprint }, PEER_DEVICE];
        const attachments = [{
                id: 'att-other-1', hostId: fleet.peer.hostId, sessionId: '2026-09-09T00-01-00-shared-child', nativeId: '2026-09-09T00-01-00-shared-child',
                sessionName: 'Other Peer Session', device: PEER_DEVICE, itemId: 'bw-other', item: 'Other Host Secret', fields: ['password'],
                createdAt: Date.now() - 3600_000, expiresAt: Date.now() + 7_200_000, uses: 1, lastUsedAt: Date.now() - 300_000,
            }];
        let overviewCalls = 0;
        const searchBodies = [];
        const attachBodies = [];
        const removedIds = [];
        const sendRequests = [];
        await page.route(`${fleet.self.base}/api/vault`, route => {
            overviewCalls++;
            return route.fulfill({ json: { listener: { state: 'ready', account: 'op@example.com', stale: false, devices }, pending: [], recent: [], grants: [], attachments } });
        });
        await page.route(`${fleet.self.base}/api/vault/items/search`, route => {
            const body = JSON.parse(route.request().postData() || '{}');
            searchBodies.push({ url: route.request().url(), body });
            return route.fulfill({ json: { results: FAKE_ITEMS, truncated: false } });
        });
        await page.route(`${fleet.self.base}/api/vault/attachments`, route => {
            const body = JSON.parse(route.request().postData() || '{}');
            attachBodies.push(body);
            const dev = devices.find(d => d.fingerprint === body.device) || devices[0];
            const created = {
                id: `att-${attachBodies.length}`, hostId: String(body.hostId), sessionId: String(body.sessionId), nativeId: String(body.sessionId),
                sessionName: typeof body.sessionName === 'string' ? body.sessionName : null, device: dev,
                itemId: String(body.itemId), item: String(body.item), fields: body.fields,
                createdAt: Date.now(), expiresAt: typeof body.ttlSec === 'number' ? Date.now() + body.ttlSec * 1000 : null, uses: 0, lastUsedAt: null,
            };
            attachments.push(created);
            return route.fulfill({ status: 201, json: { attachment: created } });
        });
        await page.route(`${fleet.self.base}/api/vault/attachments/*`, route => {
            const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop() || '');
            removedIds.push(id);
            const idx = attachments.findIndex(a => a.id === id);
            if (idx >= 0)
                attachments.splice(idx, 1);
            return route.fulfill({ status: 204, body: '' });
        });
        await page.route(`${fleet.self.base}/api/sessions/${fixtures_js_1.ROOT}/*`, async (route) => {
            const pathname = new URL(route.request().url()).pathname;
            if (pathname.endsWith('/prompt') || pathname.endsWith('/steer')) {
                sendRequests.push({ path: pathname, body: JSON.parse(route.request().postData() || '{}') });
                return route.fulfill({ json: { ok: true } });
            }
            return route.continue();
        });
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        // Header key button and mobile Vault chip are gone; composer key sits beside paperclip and mic.
        await (0, fixtures_js_1.expect)(page.locator('#btnSessionVault, #sessionVaultBadge, #sessionVaultChip')).toHaveCount(0);
        const vaultBtn = page.locator('#btnComposerVault');
        await (0, fixtures_js_1.expect)(vaultBtn).toBeVisible();
        await (0, fixtures_js_1.expect)(vaultBtn).toHaveAttribute('aria-label', 'Attach vault credentials');
        const placement = await page.evaluate(() => {
            const btn = document.getElementById('btnComposerVault'), attach = document.getElementById('btnAttach'), mic = document.getElementById('btnMic');
            const tools = document.querySelector('.composer-tools');
            const bs = getComputedStyle(btn), as = getComputedStyle(attach);
            const bSvg = btn.querySelector('svg'), aSvg = attach.querySelector('svg');
            return {
                inTools: tools.contains(btn), afterMic: mic.nextElementSibling === btn,
                sameSize: Math.round(btn.getBoundingClientRect().width) === Math.round(attach.getBoundingClientRect().width)
                    && Math.round(btn.getBoundingClientRect().height) === Math.round(attach.getBoundingClientRect().height),
                sameSvg: Math.round(bSvg.getBoundingClientRect().width) === Math.round(aSvg.getBoundingClientRect().width)
                    && bSvg.getAttribute('stroke-width') === aSvg.getAttribute('stroke-width') && bSvg.getAttribute('fill') === 'none',
                sameChrome: bs.color === as.color && bs.backgroundColor === as.backgroundColor && bs.borderColor === as.borderColor,
            };
        });
        (0, fixtures_js_1.expect)(placement).toEqual({ inTools: true, afterMic: true, sameSize: true, sameSvg: true, sameChrome: true });
        await vaultBtn.click();
        const panel = page.locator('.vault-panel');
        await (0, fixtures_js_1.expect)(panel).toBeVisible();
        await (0, fixtures_js_1.expect)(panel.locator('.vault-head svg.vault-key-icon')).toHaveAttribute('width', '13');
        await (0, fixtures_js_1.expect)(panel.locator('.vault-head svg.vault-key-icon')).toHaveAttribute('height', '13');
        // Desktop panel opened from the composer key sits just above the composer, left-aligned with it, and never covers typing.
        const desktopPos = await page.evaluate(() => {
            const p = document.querySelector('.vault-panel');
            const pr = p.getBoundingClientRect();
            const box = document.querySelector('.composer-box').getBoundingClientRect();
            return {
                panelTop: pr.top, panelBottom: pr.bottom, panelLeft: pr.left, boxTop: box.top, boxLeft: box.left, bottom: p.style.bottom,
                panelZ: Number(getComputedStyle(p).zIndex),
                keyX: document.querySelector('#btnComposerVault svg').getBoundingClientRect().x,
            };
        });
        (0, fixtures_js_1.expect)(desktopPos.panelTop).toBeGreaterThanOrEqual(8);
        (0, fixtures_js_1.expect)(desktopPos.panelBottom).toBeLessThanOrEqual(desktopPos.boxTop);
        (0, fixtures_js_1.expect)(Math.abs(desktopPos.panelLeft - desktopPos.boxLeft)).toBeLessThanOrEqual(2);
        (0, fixtures_js_1.expect)(desktopPos.bottom).toMatch(/^\d+px$/);
        // Autocomplete dropdown stacks above the open vault panel (z-index 340 > 330).
        const acZ = await page.evaluate(() => {
            const el = document.createElement('div');
            el.className = 'autocomplete-dropdown';
            document.querySelector('.input-area').appendChild(el);
            const z = Number(getComputedStyle(el).zIndex);
            el.remove();
            return z;
        });
        (0, fixtures_js_1.expect)(acZ).toBeGreaterThan(desktopPos.panelZ);
        // ResizeObserver moves the panel when composer grows without an `input` event (e.g., draft restore / history recall).
        await page.evaluate(() => {
            const ta = document.getElementById('promptInput');
            ta.style.height = '130px';
        });
        await fixtures_js_1.expect.poll(() => page.evaluate(() => {
            const pr = document.querySelector('.vault-panel').getBoundingClientRect();
            const br = document.querySelector('.composer-box').getBoundingClientRect();
            return pr.bottom <= br.top;
        })).toBe(true);
        await page.evaluate(() => { document.getElementById('promptInput').style.height = ''; });
        // Short viewports (1280x300 and 844x220): panel stays on screen with close button visible.
        for (const [w, h, mustClearComposer] of [[1280, 300, true], [844, 220, false]]) {
            await page.setViewportSize({ width: w, height: h });
            await page.evaluate(() => window.dispatchEvent(new Event('resize')));
            const shortPos = await page.evaluate(() => {
                const pr = document.querySelector('.vault-panel').getBoundingClientRect();
                const closeTop = document.querySelector('.vault-panel [data-vault-action="close"]').getBoundingClientRect().top;
                const boxTop = document.querySelector('.composer-box').getBoundingClientRect().top;
                return { top: pr.top, bottom: pr.bottom, closeTop, boxTop };
            });
            (0, fixtures_js_1.expect)(shortPos.top, `panel top on screen at ${w}x${h}`).toBeGreaterThanOrEqual(0);
            (0, fixtures_js_1.expect)(shortPos.closeTop, `close button on screen at ${w}x${h}`).toBeGreaterThanOrEqual(0);
            if (mustClearComposer)
                (0, fixtures_js_1.expect)(shortPos.bottom, `clears composer at ${w}x${h}`).toBeLessThanOrEqual(shortPos.boxTop);
        }
        await page.setViewportSize(DESKTOP_VIEWPORT);
        await page.evaluate(() => window.dispatchEvent(new Event('resize')));
        await (0, fixtures_js_1.expect)(panel).toContainText('This session');
        await (0, fixtures_js_1.expect)(panel).toContainText('No items attached.');
        await (0, fixtures_js_1.expect)(panel.locator('.vault-other summary')).toHaveText('Other sessions (1)');
        // Typing never fires search per keystroke; submitting uses POST body, never URL/storage.
        const searchInput = panel.locator('.vault-search-input');
        await searchInput.fill('registry-secret-query');
        (0, fixtures_js_1.expect)(searchBodies).toHaveLength(0);
        await searchInput.press('Enter');
        await fixtures_js_1.expect.poll(() => searchBodies.length).toBe(1);
        (0, fixtures_js_1.expect)(searchBodies[0].url).not.toContain('registry-secret-query');
        (0, fixtures_js_1.expect)(searchBodies[0].body).toEqual({ text: 'registry-secret-query' });
        const leaked = await page.evaluate(() => JSON.stringify({ ls: { ...localStorage }, ss: { ...sessionStorage } }).includes('registry-secret-query'));
        (0, fixtures_js_1.expect)(leaked).toBe(false);
        // Login defaults: username, password, uri, field:api_token ticked; totp & notes unticked; 24h preselected.
        const regRow = panel.locator('.vault-result[data-vault-item-id="bw-reg-1"]');
        await regRow.locator('.vault-result-head').click();
        await (0, fixtures_js_1.expect)(regRow.locator('input[value="username"]')).toBeChecked();
        await (0, fixtures_js_1.expect)(regRow.locator('input[value="password"]')).toBeChecked();
        await (0, fixtures_js_1.expect)(regRow.locator('input[value="uri"]')).toBeChecked();
        await (0, fixtures_js_1.expect)(regRow.locator('input[value="field:api_token"]')).toBeChecked();
        await (0, fixtures_js_1.expect)(regRow.locator('input[value="totp"]')).not.toBeChecked();
        await (0, fixtures_js_1.expect)(regRow.locator('input[value="notes"]')).not.toBeChecked();
        await (0, fixtures_js_1.expect)(regRow.locator('.vault-ttl-select')).toHaveValue('86400');
        // Secure note defaults: notes starts ticked.
        const noteRow = panel.locator('.vault-result[data-vault-item-id="bw-note-1"]');
        await noteRow.locator('.vault-result-head').click();
        await (0, fixtures_js_1.expect)(noteRow.locator('input[value="notes"]')).toBeChecked();
        // 3 s poll stability: typing, ticked checkbox, focus, and scroll survive a poll untouched.
        await regRow.locator('.vault-result-head').click();
        await regRow.locator('input[value="totp"]').check();
        await searchInput.fill('keep-this-draft');
        await searchInput.focus();
        const beforeCalls = overviewCalls;
        attachments[0].uses = 2; // forces liveBottom update during poll
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await fixtures_js_1.expect.poll(() => overviewCalls).toBeGreaterThan(beforeCalls);
        await (0, fixtures_js_1.expect)(searchInput).toHaveValue('keep-this-draft');
        (0, fixtures_js_1.expect)(await page.evaluate(() => document.activeElement?.className)).toContain('vault-search-input');
        await (0, fixtures_js_1.expect)(regRow.locator('input[value="totp"]')).toBeChecked();
        // Attach hostile-named item to verify XSS safety, focus staying in panel, stable key icon x, AND immediate local view update.
        const xssRow = panel.locator('.vault-result[data-vault-item-id="bw-xss-1"]');
        await xssRow.locator('.vault-result-head').click();
        await xssRow.locator('.vault-pick-btn').click();
        await (0, fixtures_js_1.expect)(page.locator('#composerVaultCount')).toHaveText('1');
        const keyXAfter = await page.evaluate(() => document.querySelector('#btnComposerVault svg').getBoundingClientRect().x);
        (0, fixtures_js_1.expect)(Math.abs(keyXAfter - desktopPos.keyX)).toBeLessThanOrEqual(0.2);
        await (0, fixtures_js_1.expect)(vaultBtn).toHaveAttribute('aria-label', 'Vault: 1 item attached');
        await (0, fixtures_js_1.expect)(vaultBtn).toHaveClass(/\bactive\b/);
        (0, fixtures_js_1.expect)(await page.evaluate(() => document.querySelector('.vault-panel')?.contains(document.activeElement))).toBe(true);
        const sessionAtts = panel.locator('.vault-panel-live .vault-attachments');
        await (0, fixtures_js_1.expect)(sessionAtts).toContainText('<b>Evil</b><img src=x onerror=alert(1)>');
        (0, fixtures_js_1.expect)(await panel.locator('img').count()).toBe(0);
        // Also attach Container Registry; verify count updates to 2 and use-count / last-used renders after poll.
        await regRow.locator('.vault-result-head').click();
        await regRow.locator('.vault-pick-btn').click();
        await (0, fixtures_js_1.expect)(page.locator('#composerVaultCount')).toHaveText('2');
        await (0, fixtures_js_1.expect)(vaultBtn).toHaveAttribute('aria-label', 'Vault: 2 items attached');
        attachments[attachments.length - 1].uses = 3;
        attachments[attachments.length - 1].lastUsedAt = Date.now() - 120_000;
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await (0, fixtures_js_1.expect)(sessionAtts).toContainText('used 3×, last');
        // Escape closes panel on desktop and returns focus to the composer key button.
        await page.keyboard.press('Escape');
        await (0, fixtures_js_1.expect)(panel).toBeHidden();
        (0, fixtures_js_1.expect)(await page.evaluate(() => document.activeElement?.id)).toBe('btnComposerVault');
        // Send prompt, steer, and follow-up: all still carry `vault` hints for the agent, while message bubbles show no vault chips or empty chip rows.
        await page.locator('#promptInput').fill('Check registry');
        await page.locator('#promptInput').press('Enter');
        await fixtures_js_1.expect.poll(() => sendRequests.length).toBe(1);
        (0, fixtures_js_1.expect)(sendRequests[0].path).toContain('/prompt');
        (0, fixtures_js_1.expect)(Array.isArray(sendRequests[0].body.vault)).toBe(true);
        (0, fixtures_js_1.expect)(sendRequests[0].body.vault.map(v => v.item)).toEqual(['bw-xss-1', 'bw-reg-1']);
        const optimisticBubble = page.locator('#messages .message.user').last();
        await (0, fixtures_js_1.expect)(optimisticBubble.locator('.user-content')).toHaveText('Check registry');
        await (0, fixtures_js_1.expect)(optimisticBubble.locator('.vault-msg-chip')).toHaveCount(0);
        await (0, fixtures_js_1.expect)(optimisticBubble.locator('.session-ref-chips')).toHaveCount(0);
        await (0, fixtures_js_1.expect)(optimisticBubble.locator('svg.vault-key-icon')).toHaveCount(0);
        (0, fixtures_js_1.expect)(await page.locator('#messages img').count()).toBe(0);
        await page.evaluate(() => fixtureApp.features.sessionActivity.setTurn(true));
        await page.locator('#promptInput').fill('Steer with secret');
        await page.locator('#btnSteer').click();
        await fixtures_js_1.expect.poll(() => sendRequests.length).toBe(2);
        (0, fixtures_js_1.expect)(sendRequests[1].path).toContain('/steer');
        (0, fixtures_js_1.expect)(sendRequests[1].body.vault.length).toBe(2);
        await page.locator('#promptInput').fill('Follow up with secret');
        await page.locator('#btnFollowUp').click();
        await fixtures_js_1.expect.poll(() => sendRequests.length).toBe(3);
        (0, fixtures_js_1.expect)(sendRequests[2].body.deliverAs).toBe('followUp');
        (0, fixtures_js_1.expect)(sendRequests[2].body.vault.length).toBe(2);
        // Persisted <vault-attachments> block strips silently: only the user's text renders, with no chip, gap or empty row.
        const realHead = 'The operator pre-approved these Bitwarden items for this session.';
        const rendered = await page.evaluate((head) => fixtureApp.features.messageRenderer.user({
            role: 'user',
            content: `Run deploy\n\n<vault-attachments>\n${head}\n- {"item":"bw-reg-1","name":"<b>Prod</b>","fields":["password"]}\n</vault-attachments>`,
        }, '12:00', ''), realHead);
        (0, fixtures_js_1.expect)(rendered).toContain('Run deploy');
        (0, fixtures_js_1.expect)(rendered).not.toContain('Prod');
        (0, fixtures_js_1.expect)(rendered).not.toContain('vault-msg-chip');
        (0, fixtures_js_1.expect)(rendered).not.toContain('vault-key-icon');
        (0, fixtures_js_1.expect)(rendered).not.toContain('session-ref-chips');
        (0, fixtures_js_1.expect)(rendered).not.toContain('<vault-attachments>');
        // Combined <session-refs> + <vault-attachments> renders only the #ref chip and no vault chip.
        const withRefAndVault = await page.evaluate((head) => fixtureApp.features.messageRenderer.user({
            role: 'user',
            content: `Check #aaaa1111\n\n<session-refs>\npreamble\n- ref=aaaa1111 | name=Other work\n</session-refs>\n\n<vault-attachments>\n${head}\n- {"item":"bw-reg-1","name":"Prod","fields":["password"]}\n</vault-attachments>`,
        }, '12:01', ''), realHead);
        (0, fixtures_js_1.expect)(withRefAndVault).toContain('Check #aaaa1111');
        (0, fixtures_js_1.expect)(withRefAndVault).toContain('session-ref-chip');
        (0, fixtures_js_1.expect)(withRefAndVault).toContain('Other work');
        (0, fixtures_js_1.expect)(withRefAndVault).not.toContain('vault-msg-chip');
        (0, fixtures_js_1.expect)(withRefAndVault).not.toContain('Prod');
        (0, fixtures_js_1.expect)(withRefAndVault).not.toContain('<vault-attachments>');
        // Image-only message with <vault-attachments> renders only the image, with no empty markdown or chip row.
        const imageOnly = await page.evaluate((head) => fixtureApp.features.messageRenderer.user({
            role: 'user',
            content: [
                { type: 'text', text: `<vault-attachments>\n${head}\n- {"item":"bw-reg-1","name":"Prod","fields":["password"]}\n</vault-attachments>` },
                { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
            ],
        }, '12:02', ''), realHead);
        (0, fixtures_js_1.expect)(imageOnly).toContain('msg-images');
        (0, fixtures_js_1.expect)(imageOnly).not.toContain('markdown-body');
        (0, fixtures_js_1.expect)(imageOnly).not.toContain('session-ref-chips');
        (0, fixtures_js_1.expect)(imageOnly).not.toContain('<vault-attachments>');
        // User-typed unclosed or complete <vault-attachments> prose without the real preamble is never lost.
        const userUnclosed = await page.evaluate(() => fixtureApp.features.messageRenderer.user({
            role: 'user',
            content: 'Explain <vault-attachments>\nwhy this tag is unclosed here',
        }, '12:03', ''));
        (0, fixtures_js_1.expect)(userUnclosed).toContain('Explain');
        (0, fixtures_js_1.expect)(userUnclosed).toContain('why this tag is unclosed here');
        const userComplete = await page.evaluate(() => fixtureApp.features.messageRenderer.user({
            role: 'user',
            content: 'Example block:\n<vault-attachments>\nnot a real header\n</vault-attachments>',
        }, '12:04', ''));
        (0, fixtures_js_1.expect)(userComplete).toContain('Example block:');
        (0, fixtures_js_1.expect)(userComplete).toContain('not a real header');
        // Remove both attachments -> focus stays inside panel, count drops to 0, and next prompt omits `vault`.
        await vaultBtn.click();
        await sessionAtts.locator('button[data-vault-remove]').first().click();
        await (0, fixtures_js_1.expect)(page.locator('#composerVaultCount')).toHaveText('1');
        (0, fixtures_js_1.expect)(await page.evaluate(() => document.querySelector('.vault-panel')?.contains(document.activeElement))).toBe(true);
        await sessionAtts.locator('button[data-vault-remove]').first().click();
        await (0, fixtures_js_1.expect)(page.locator('#composerVaultCount')).toBeHidden();
        await (0, fixtures_js_1.expect)(vaultBtn).not.toHaveClass(/\bactive\b/);
        (0, fixtures_js_1.expect)(await page.evaluate(() => document.querySelector('.vault-panel')?.contains(document.activeElement))).toBe(true);
        (0, fixtures_js_1.expect)(removedIds).toHaveLength(2);
        await page.keyboard.press('Escape');
        (0, fixtures_js_1.expect)(await page.evaluate(() => document.activeElement?.id)).toBe('btnComposerVault');
        await page.evaluate(() => fixtureApp.features.sessionActivity.setTurn(false));
        await page.locator('#promptInput').fill('No secrets now');
        await page.locator('#promptInput').press('Enter');
        await fixtures_js_1.expect.poll(() => sendRequests.length).toBe(4);
        (0, fixtures_js_1.expect)(sendRequests[3].body.vault).toBeUndefined();
    });
    (0, fixtures_js_1.test)('wrong-session guard, stale-poll race on attach/remove, and sessionName sanitization (multiline + >200 chars)', async ({ page, fleet }) => {
        await page.setViewportSize(DESKTOP_VIEWPORT);
        await fleet.select(fleet.self, fixtures_js_1.ROOT);
        const selfLabel = await page.evaluate(() => fixtureApp.features.hostDirectory.self.label || 'self');
        const devices = [{ name: selfLabel, fingerprint: SELF_DEVICE.fingerprint }, PEER_DEVICE];
        const attachments = [];
        const attachBodies = [];
        let heldPoll = null;
        await page.route(`${fleet.self.base}/api/vault`, route => {
            if (heldPoll) {
                const h = heldPoll;
                heldPoll = null;
                h.hold(route);
                return;
            }
            return route.fulfill({ json: { listener: { state: 'ready', account: 'op@example.com', stale: false, devices }, pending: [], recent: [], grants: [], attachments } });
        });
        await page.route(`${fleet.self.base}/api/vault/items/search`, route => route.fulfill({ json: { results: [FAKE_ITEMS[0]], truncated: false } }));
        await page.route(`${fleet.self.base}/api/vault/attachments`, route => {
            const body = JSON.parse(route.request().postData() || '{}');
            attachBodies.push(body);
            const dev = devices.find(d => d.fingerprint === body.device) || devices[0];
            const created = {
                id: `att-guard-${attachBodies.length}`, hostId: String(body.hostId), sessionId: String(body.sessionId), nativeId: String(body.sessionId),
                sessionName: typeof body.sessionName === 'string' ? body.sessionName : null, device: dev,
                itemId: String(body.itemId), item: String(body.item), fields: body.fields,
                createdAt: Date.now(), expiresAt: Date.now() + 86400_000, uses: 0, lastUsedAt: null,
            };
            attachments.push(created);
            return route.fulfill({ status: 201, json: { attachment: created } });
        });
        await page.route(`${fleet.self.base}/api/vault/attachments/*`, route => {
            const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop() || '');
            const idx = attachments.findIndex(a => a.id === id);
            if (idx >= 0)
                attachments.splice(idx, 1);
            return route.fulfill({ status: 204, body: '' });
        });
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await (0, fixtures_js_1.expect)(page.locator('#btnComposerVault')).toBeVisible();
        // 1. sessionName with line breaks and >200 chars is sanitized before POST /api/vault/attachments.
        const dirtyName = `First line\nSecond line\t${'a'.repeat(230)}`;
        await page.evaluate(({ id, host, name }) => {
            window.fixtureSessionListPatch(id, { name }, host);
        }, { id: fixtures_js_1.ROOT, host: fleet.self.hostId, name: dirtyName });
        await page.locator('#btnComposerVault').click();
        const panel = page.locator('.vault-panel');
        await panel.locator('.vault-find-btn').click();
        await panel.locator('.vault-result-head').first().click();
        // 2. Stale poll started BEFORE attach must not wipe the newly attached item when it returns.
        const attachHold = (0, fixtures_js_1.heldRoute)();
        heldPoll = attachHold;
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        const staleAttachPoll = await attachHold.received;
        await panel.locator('.vault-pick-btn').first().click();
        await (0, fixtures_js_1.expect)(page.locator('#composerVaultCount')).toHaveText('1');
        const postedName = String(attachBodies[0].sessionName || '');
        (0, fixtures_js_1.expect)(postedName.length).toBe(200);
        (0, fixtures_js_1.expect)([...postedName].some(ch => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)).toBe(false);
        (0, fixtures_js_1.expect)(postedName.startsWith('First line Second line ')).toBe(true);
        await staleAttachPoll.fulfill({ json: { listener: { state: 'ready', account: 'op@example.com', stale: false, devices }, pending: [], recent: [], grants: [], attachments: [] } });
        await page.waitForTimeout(150);
        // Assert immediately (no 5 s retry that could mask a wipe healed by the next 3 s poll).
        (0, fixtures_js_1.expect)(await page.evaluate(() => ({
            badge: document.getElementById('composerVaultCount')?.textContent,
            badgeHidden: document.getElementById('composerVaultCount')?.hidden,
            hints: fixtureApp.features.vaultApprovals.hintsFor(fixtureCurrentSession()).length,
        }))).toEqual({ badge: '1', badgeHidden: false, hints: 1 });
        // 3. With panel STILL OPEN, switch session to self/CHILD, then switch host to peer/ROOT.
        await fleet.select(fleet.self, fixtures_js_1.CHILD);
        await (0, fixtures_js_1.expect)(panel).toBeVisible();
        await (0, fixtures_js_1.expect)(panel).toContainText('No items attached.');
        await panel.locator('.vault-find-btn').click();
        await panel.locator('.vault-result-head').first().click();
        await panel.locator('.vault-pick-btn').first().click();
        await fixtures_js_1.expect.poll(() => attachBodies.length).toBe(2);
        (0, fixtures_js_1.expect)(attachBodies[1].sessionId).toBe(fixtures_js_1.CHILD);
        (0, fixtures_js_1.expect)(attachBodies[1].hostId).toBe(fleet.self.hostId);
        // Same sessionId (ROOT) on another host (peer) must show NO attachment from self/ROOT.
        await fleet.select(fleet.peer, fixtures_js_1.ROOT);
        await (0, fixtures_js_1.expect)(panel).toBeVisible();
        await (0, fixtures_js_1.expect)(page.locator('#composerVaultCount')).toBeHidden();
        await (0, fixtures_js_1.expect)(panel).toContainText('No items attached.');
        (0, fixtures_js_1.expect)(await page.evaluate(() => fixtureApp.features.vaultApprovals.hintsFor(fixtureCurrentSession()).length)).toBe(0);
        await panel.locator('.vault-find-btn').click();
        await panel.locator('.vault-result-head').first().click();
        await panel.locator('.vault-pick-btn').first().click();
        await fixtures_js_1.expect.poll(() => attachBodies.length).toBe(3);
        (0, fixtures_js_1.expect)(attachBodies[2].sessionId).toBe(fixtures_js_1.ROOT);
        (0, fixtures_js_1.expect)(attachBodies[2].hostId).toBe(fleet.peer.hostId);
        // 4. Stale poll started BEFORE remove must not resurrect the removed item when it returns.
        const snapshotWithPeerAtt = [...attachments];
        const removeHold = (0, fixtures_js_1.heldRoute)();
        heldPoll = removeHold;
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        const staleRemovePoll = await removeHold.received;
        await panel.locator('.vault-panel-live button[data-vault-remove]').first().click();
        await (0, fixtures_js_1.expect)(page.locator('#composerVaultCount')).toBeHidden();
        await staleRemovePoll.fulfill({ json: { listener: { state: 'ready', account: 'op@example.com', stale: false, devices }, pending: [], recent: [], grants: [], attachments: snapshotWithPeerAtt } });
        await page.waitForTimeout(150);
        // Assert immediately so a 3 s follow-up poll cannot mask a stale resurrection.
        (0, fixtures_js_1.expect)(await page.evaluate(() => ({
            badgeHidden: document.getElementById('composerVaultCount')?.hidden,
            hints: fixtureApp.features.vaultApprovals.hintsFor(fixtureCurrentSession()).length,
        }))).toEqual({ badgeHidden: true, hints: 0 });
    });
    (0, fixtures_js_1.test)('focus is never stolen from typing after Attach, Remove, or panel close, and hidden anchor falls back to default position', async ({ page, fleet }) => {
        await page.setViewportSize(DESKTOP_VIEWPORT);
        await fleet.select(fleet.self, fixtures_js_1.ROOT);
        const selfLabel = await page.evaluate(() => fixtureApp.features.hostDirectory.self.label || 'self');
        const devices = [{ name: selfLabel, fingerprint: SELF_DEVICE.fingerprint }];
        const attachments = [];
        let heldAttach = null;
        let heldRemove = null;
        await page.route(`${fleet.self.base}/api/vault`, route => route.fulfill({
            json: { listener: { state: 'ready', account: 'op@example.com', stale: false, devices }, pending: [], recent: [], grants: [], attachments },
        }));
        await page.route(`${fleet.self.base}/api/vault/items/search`, route => route.fulfill({ json: { results: [FAKE_ITEMS[0]], truncated: false } }));
        await page.route(`${fleet.self.base}/api/vault/attachments`, route => {
            if (heldAttach) {
                const h = heldAttach;
                heldAttach = null;
                h.hold(route);
                return;
            }
            return route.fulfill({ status: 400, json: { error: 'unexpected' } });
        });
        await page.route(`${fleet.self.base}/api/vault/attachments/*`, route => {
            if (heldRemove) {
                const h = heldRemove;
                heldRemove = null;
                h.hold(route);
                return;
            }
            return route.fulfill({ status: 204, body: '' });
        });
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await page.locator('#btnComposerVault').click();
        const panel = page.locator('.vault-panel');
        await panel.locator('.vault-find-btn').click();
        await panel.locator('.vault-result-head').first().click();
        // 1. After Attach: user moves to composer while POST is in flight; typing must continue uninterrupted.
        const attachWait = (0, fixtures_js_1.heldRoute)();
        heldAttach = attachWait;
        await panel.locator('.vault-pick-btn').first().click();
        const attachReq = await attachWait.received;
        const composer = page.locator('#promptInput');
        await composer.click();
        await composer.type('hello ');
        const created = {
            id: 'att-focus-1', hostId: fleet.self.hostId, sessionId: fixtures_js_1.ROOT, nativeId: fixtures_js_1.ROOT, sessionName: 'Live',
            device: devices[0], itemId: FAKE_ITEMS[0].id, item: FAKE_ITEMS[0].name, fields: ['password'],
            createdAt: Date.now(), expiresAt: Date.now() + 86400_000, uses: 0, lastUsedAt: null,
        };
        attachments.push(created);
        await attachReq.fulfill({ status: 201, json: { attachment: created } });
        await (0, fixtures_js_1.expect)(page.locator('#composerVaultCount')).toHaveText('1');
        await page.keyboard.type('world');
        (0, fixtures_js_1.expect)(await page.evaluate(() => document.activeElement?.id)).toBe('promptInput');
        await (0, fixtures_js_1.expect)(composer).toHaveValue('hello world');
        // 2. After Remove: user moves to composer while DELETE is in flight; typing must continue uninterrupted.
        const removeWait = (0, fixtures_js_1.heldRoute)();
        heldRemove = removeWait;
        await panel.locator('button[data-vault-remove="att-focus-1"]').click();
        const removeReq = await removeWait.received;
        await composer.click();
        await page.keyboard.type(' keep');
        attachments.length = 0;
        await removeReq.fulfill({ status: 204, body: '' });
        await (0, fixtures_js_1.expect)(page.locator('#composerVaultCount')).toBeHidden();
        await page.keyboard.type(' typing');
        (0, fixtures_js_1.expect)(await page.evaluate(() => document.activeElement?.id)).toBe('promptInput');
        await (0, fixtures_js_1.expect)(composer).toHaveValue('hello world keep typing');
        // 3. On close: Escape while typing in composer closes panel WITHOUT pulling focus away from composer or losing text.
        await page.keyboard.press('Escape');
        await (0, fixtures_js_1.expect)(panel).toBeHidden();
        await page.keyboard.type(' done');
        (0, fixtures_js_1.expect)(await page.evaluate(() => document.activeElement?.id)).toBe('promptInput');
        await (0, fixtures_js_1.expect)(composer).toHaveValue('hello world keep typing done');
        // 4. Opening New session while panel is open falls back to default top-left position (anchor hidden).
        await page.locator('#btnComposerVault').click();
        await (0, fixtures_js_1.expect)(panel).toBeVisible();
        await page.locator('[data-app-click="openNewSessionView"]').click();
        await page.evaluate(() => fixtureApp.features.vaultApprovals.render());
        const fallbackPos = await page.evaluate(() => {
            const p = document.querySelector('.vault-panel');
            return { left: Math.round(p.getBoundingClientRect().left), top: Math.round(p.getBoundingClientRect().top), maxHeight: p.style.maxHeight };
        });
        (0, fixtures_js_1.expect)(fallbackPos).toEqual({ left: 16, top: 56, maxHeight: '' });
    });
    (0, fixtures_js_1.test)('gates: private, unsupported harness, hibernated/resumable/non-resumable, old host, peer routing, and error states', async ({ page, fleet }) => {
        await page.setViewportSize(DESKTOP_VIEWPORT);
        await fleet.select(fleet.self, fixtures_js_1.ROOT);
        const devices = [{ name: 'unmatched-device', fingerprint: 'cc'.repeat(32) }, PEER_DEVICE];
        let listenerState = {
            state: 'ready', account: 'op@example.com', stale: false, devices,
        };
        const attachments = [{
                id: 'att-lock-1', hostId: fleet.self.hostId, sessionId: fixtures_js_1.ROOT, nativeId: fixtures_js_1.ROOT, sessionName: 'Live',
                device: devices[0], itemId: 'bw-1', item: 'Locked Test Item', fields: ['password'],
                createdAt: Date.now() - 1000, expiresAt: Date.now() + 3600_000, uses: 0, lastUsedAt: null,
            }];
        let searchMode = 'empty';
        let attachFail = false;
        let removeFail = false;
        const attachPosts = [];
        await page.route(`${fleet.self.base}/api/vault`, route => route.fulfill({
            json: { listener: listenerState, pending: [], recent: [], grants: [], attachments },
        }));
        await page.route(`${fleet.self.base}/api/vault/items/search`, route => {
            if (searchMode === 'fail')
                return route.fulfill({ status: 502, json: { error: 'relay unreachable' } });
            if (searchMode === 'empty')
                return route.fulfill({ json: { results: [], truncated: false } });
            return route.fulfill({ json: { results: [FAKE_ITEMS[0]], truncated: false } });
        });
        await page.route(`${fleet.self.base}/api/vault/attachments`, route => {
            const body = JSON.parse(route.request().postData() || '{}');
            attachPosts.push({ origin: new URL(route.request().url()).origin, body });
            if (attachFail)
                return route.fulfill({ status: 403, json: { error: 'Policy disables standing approvals for this device' } });
            const created = {
                id: `att-new-${attachPosts.length}`, hostId: String(body.hostId), sessionId: String(body.sessionId), nativeId: String(body.sessionId),
                sessionName: null, device: PEER_DEVICE, itemId: String(body.itemId), item: String(body.item), fields: body.fields,
                createdAt: Date.now(), expiresAt: null, uses: 0, lastUsedAt: null,
            };
            attachments.push(created);
            return route.fulfill({ status: 201, json: { attachment: created } });
        });
        await page.route(`${fleet.self.base}/api/vault/attachments/*`, route => {
            if (removeFail)
                return route.fulfill({ status: 500, json: { error: 'save failed' } });
            return route.fulfill({ status: 204, body: '' });
        });
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        // Unmatched host + multiple devices starts on "Choose device…" with Attach disabled until chosen.
        await page.locator('#btnComposerVault').click();
        const panel = page.locator('.vault-panel');
        await (0, fixtures_js_1.expect)(panel.locator('.vault-device-row')).toBeVisible();
        await (0, fixtures_js_1.expect)(panel.locator('.vault-device-select')).toHaveValue('');
        await (0, fixtures_js_1.expect)(panel.locator('.vault-device-select option').first()).toHaveText('Choose device…');
        searchMode = 'ok';
        await panel.locator('.vault-find-btn').click();
        await panel.locator('.vault-result-head').first().click();
        await (0, fixtures_js_1.expect)(panel.locator('.vault-pick-btn').first()).toBeDisabled();
        await panel.locator('.vault-device-select').selectOption(PEER_DEVICE.fingerprint);
        await (0, fixtures_js_1.expect)(panel.locator('.vault-pick-btn').first()).toBeEnabled();
        (0, fixtures_js_1.expect)(await page.evaluate(id => localStorage.getItem(`pi-dish-vault-device:${id}`), fleet.self.hostId)).toBe(PEER_DEVICE.fingerprint);
        // Nothing found, search failed, attach failed, remove failed.
        searchMode = 'empty';
        await panel.locator('.vault-find-btn').click();
        await (0, fixtures_js_1.expect)(panel.locator('.vault-picker-status')).toHaveText('Nothing found.');
        searchMode = 'fail';
        await panel.locator('.vault-find-btn').click();
        await (0, fixtures_js_1.expect)(panel.locator('.vault-picker-status')).toHaveText('Vault search failed: relay unreachable');
        searchMode = 'ok';
        attachFail = true;
        await panel.locator('.vault-find-btn').click();
        await panel.locator('.vault-result-head').first().click();
        await panel.locator('.vault-pick-btn').first().click();
        await (0, fixtures_js_1.expect)(panel.locator('.vault-picker-status')).toContainText('Attach failed: Policy disables standing approvals for this device');
        removeFail = true;
        await panel.locator('button[data-vault-remove="att-lock-1"]').click();
        await (0, fixtures_js_1.expect)(panel.locator('.vault-notice')).toContainText('Remove failed: save failed');
        // Vault locked & listener offline: clear status, search disabled, attachment still listed & removable.
        listenerState = { ...listenerState, state: 'locked' };
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await (0, fixtures_js_1.expect)(panel.locator('.vault-status')).toContainText('Vault locked');
        await (0, fixtures_js_1.expect)(panel.locator('.vault-search-input')).toBeDisabled();
        await (0, fixtures_js_1.expect)(panel.locator('button[data-vault-remove="att-lock-1"]')).toBeEnabled();
        listenerState = { ...listenerState, state: 'ready', stale: true };
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await (0, fixtures_js_1.expect)(panel.locator('.vault-status')).toContainText('Vault listener offline');
        await (0, fixtures_js_1.expect)(panel.locator('.vault-search-input')).toBeDisabled();
        await (0, fixtures_js_1.expect)(panel.locator('button[data-vault-remove="att-lock-1"]')).toBeEnabled();
        listenerState = { ...listenerState, state: 'ready', stale: false };
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await page.keyboard.press('Escape');
        // Hibernated session keeps composer so composer key is visible; closed resumable session has no composer,
        // so sidebar lock button still opens "This session"; non-resumable hides it everywhere.
        const CHILD_ID = '2026-09-09T00-01-00-shared-child';
        await page.evaluate(({ id, host }) => {
            window.fixtureSessionListPatch(id, { isActive: false, hibernation: { hibernatedAt: Date.now() - 60_000, reason: 'memory pressure', freedBytes: 512 * 1024 * 1024, discarded: [] } }, host);
            return fixtureApp.features.sessionView.select(id, { host });
        }, { id: CHILD_ID, host: fleet.self.hostId });
        await (0, fixtures_js_1.expect)(page.locator('.session-actions')).toBeHidden();
        await (0, fixtures_js_1.expect)(page.locator('#btnComposerVault')).toBeVisible();
        await page.evaluate(({ id, host }) => {
            window.fixtureSessionListPatch(id, { isActive: false, hibernation: undefined, capabilities: { resume: true } }, host);
            return fixtureApp.features.sessionView.select(id, { host });
        }, { id: CHILD_ID, host: fleet.self.hostId });
        await (0, fixtures_js_1.expect)(page.locator('#btnComposerVault')).toBeHidden();
        await page.locator('#btnVault').click();
        await (0, fixtures_js_1.expect)(panel).toContainText('This session');
        await (0, fixtures_js_1.expect)(panel.locator('.vault-picker')).toBeVisible();
        await page.keyboard.press('Escape');
        await page.evaluate(({ id, host }) => {
            window.fixtureSessionListPatch(id, { isActive: false, hibernation: undefined, capabilities: { resume: false } }, host);
            return fixtureApp.features.sessionView.select(id, { host });
        }, { id: CHILD_ID, host: fleet.self.hostId });
        await (0, fixtures_js_1.expect)(page.locator('#btnComposerVault')).toBeHidden();
        await page.locator('#btnVault').click();
        await (0, fixtures_js_1.expect)(panel).not.toContainText('This session');
        await (0, fixtures_js_1.expect)(panel.locator('.vault-picker')).toHaveCount(0);
        await page.keyboard.press('Escape');
        // Private session: button hidden, hints empty, AND sidebar lock button shows NO picker or "This session".
        await page.evaluate(({ id, host }) => {
            window.fixtureSessionListPatch(id, { isActive: true, private: true, capabilities: { resume: true } }, host);
            return fixtureApp.features.sessionView.select(id, { host });
        }, { id: fixtures_js_1.ROOT, host: fleet.self.hostId });
        await (0, fixtures_js_1.expect)(page.locator('#btnComposerVault')).toBeHidden();
        (0, fixtures_js_1.expect)(await page.evaluate(() => fixtureApp.features.vaultApprovals.hintsFor(fixtureCurrentSession()).length)).toBe(0);
        // Sidebar lock button opens panel top-left (today's position), NOT above composer.
        await page.locator('#btnVault').click();
        await (0, fixtures_js_1.expect)(panel).toBeVisible();
        (0, fixtures_js_1.expect)((await panel.boundingBox()).x).toBeLessThanOrEqual(24);
        (0, fixtures_js_1.expect)((await panel.boundingBox()).y).toBeLessThanOrEqual(64);
        await (0, fixtures_js_1.expect)(panel).not.toContainText('This session');
        await (0, fixtures_js_1.expect)(panel.locator('.vault-picker')).toHaveCount(0);
        await page.keyboard.press('Escape');
        // Unsupported harness (prime, bot): hidden everywhere including sidebar lock button.
        for (const harnessId of ['prime', 'bot']) {
            await page.evaluate(({ id, host, harnessId }) => {
                window.fixtureSessionListPatch(id, { isActive: true, private: false, harnessId }, host);
                return fixtureApp.features.sessionView.select(id, { host });
            }, { id: fixtures_js_1.ROOT, host: fleet.self.hostId, harnessId });
            await (0, fixtures_js_1.expect)(page.locator('#btnComposerVault')).toBeHidden();
            await page.locator('#btnVault').click();
            await (0, fixtures_js_1.expect)(panel).not.toContainText('This session');
            await (0, fixtures_js_1.expect)(panel.locator('.vault-picker')).toHaveCount(0);
            await page.keyboard.press('Escape');
        }
        // Peer host routing: posts to front-door origin with peer hostId and auto-matches `peer` device.
        attachFail = false;
        await fleet.select(fleet.peer, fixtures_js_1.ROOT);
        await (0, fixtures_js_1.expect)(page.locator('#btnComposerVault')).toBeVisible();
        await page.locator('#btnComposerVault').click();
        await (0, fixtures_js_1.expect)(panel.locator('.vault-device-row')).toBeHidden();
        await panel.locator('.vault-find-btn').click();
        await panel.locator('.vault-result-head').first().click();
        await panel.locator('.vault-pick-btn').first().click();
        await fixtures_js_1.expect.poll(() => attachPosts.length).toBe(2);
        (0, fixtures_js_1.expect)(attachPosts[1].origin).toBe(new URL(fleet.self.base).origin);
        (0, fixtures_js_1.expect)(attachPosts[1].body.hostId).toBe(fleet.peer.hostId);
        (0, fixtures_js_1.expect)(attachPosts[1].body.device).toBe(PEER_DEVICE.fingerprint);
        await page.keyboard.press('Escape');
        // Hub-proxied peer (/hosts/peer): attach STILL posts to front-door /api/vault/attachments with peer hostId.
        (0, node_fs_1.writeFileSync)((0, node_path_1.join)(fleet.self.home, '.pi/dish/settings.json'), JSON.stringify({
            remotes: [{ name: 'peer', url: fleet.peer.base, token: fleet.peer.token }],
        }));
        await page.reload();
        await page.locator('#tabAll').click();
        await fixtures_js_1.expect.poll(() => page.evaluate(id => fixtureApp.features.hostDirectory.resolveHost(id).base, fleet.peer.hostId)).toBe('/hosts/peer');
        await fleet.select(fleet.peer, fixtures_js_1.ROOT);
        await page.locator('#btnComposerVault').click();
        await panel.locator('.vault-find-btn').click();
        await panel.locator('.vault-result-head').first().click();
        await panel.locator('.vault-pick-btn').first().click();
        await fixtures_js_1.expect.poll(() => attachPosts.length).toBe(3);
        (0, fixtures_js_1.expect)(attachPosts[2].origin).toBe(new URL(fleet.self.base).origin);
        (0, fixtures_js_1.expect)(attachPosts[2].body.hostId).toBe(fleet.peer.hostId);
        await page.keyboard.press('Escape');
        // Old peer host (no vaultAttachmentsV1): intercept /api/hosts and /hosts/peer/api/host so real host discovery sees an old peer.
        await page.route(`${fleet.self.base}/api/hosts`, async (route) => {
            const resp = await route.fetch();
            const data = await resp.json();
            for (const h of data.hosts || [])
                if (h.hostId === fleet.peer.hostId) {
                    h.capabilities = {};
                    h.label = 'old-peer';
                }
            await route.fulfill({ response: resp, json: data });
        });
        await page.route(`${fleet.self.base}/hosts/peer/api/host`, route => route.fulfill({
            json: { hostId: fleet.peer.hostId, label: 'old-peer', version: '0.9.0', capabilities: {} },
        }));
        await page.reload();
        await page.locator('#tabAll').click();
        await (0, fixtures_js_1.expect)(fleet.row(fleet.peer)).toBeVisible();
        await fleet.select(fleet.peer, fixtures_js_1.ROOT);
        await (0, fixtures_js_1.expect)(page.locator('#btnComposerVault')).toBeVisible();
        await page.locator('#btnComposerVault').click();
        await (0, fixtures_js_1.expect)(panel).toContainText('Update pi-dish on old-peer to attach credentials');
        await (0, fixtures_js_1.expect)(panel.locator('.vault-picker')).toHaveCount(0);
    });
    (0, fixtures_js_1.test)('new-session picker clears on open/close/host/private/harness, workspace + sends none, failed attach still opens session', async ({ page, fleet }) => {
        await page.setViewportSize(DESKTOP_VIEWPORT);
        const selfLabel = await page.evaluate(() => fixtureApp.features.hostDirectory.self.label || 'self');
        const devices = [{ name: selfLabel, fingerprint: SELF_DEVICE.fingerprint }, PEER_DEVICE];
        const events = [];
        const attachments = [];
        const promptBodies = [];
        await page.route(`${fleet.self.base}/api/vault`, route => route.fulfill({
            json: { listener: { state: 'ready', account: 'op@example.com', stale: false, devices }, pending: [], recent: [], grants: [], attachments },
        }));
        await page.route(`${fleet.self.base}/api/vault/items/search`, route => route.fulfill({ json: { results: FAKE_ITEMS.slice(0, 2), truncated: false } }));
        await page.route(`${fleet.self.base}/api/harnesses`, route => route.fulfill({ json: { harnesses: [
                    { id: 'pi', label: 'Pi', available: true, privateSessions: true },
                    { id: 'prime', label: 'Prime', available: true, privateSessions: false },
                ] } }));
        await page.route(`${fleet.self.base}/api/vault/attachments`, route => {
            const body = JSON.parse(route.request().postData() || '{}');
            events.push(`attach:${body.itemId}`);
            if (body.itemId === 'bw-note-1')
                return route.fulfill({ status: 403, json: { error: 'Policy refused notes' } });
            const created = {
                id: 'att-spawn-1', hostId: String(body.hostId), sessionId: String(body.sessionId), nativeId: String(body.sessionId),
                sessionName: null, device: devices[0], itemId: String(body.itemId), item: String(body.item), fields: body.fields,
                createdAt: Date.now(), expiresAt: Date.now() + 86400_000, uses: 0, lastUsedAt: null,
            };
            attachments.push(created);
            return route.fulfill({ status: 201, json: { attachment: created } });
        });
        await page.route(`${fleet.self.base}/api/sessions/new`, route => route.fulfill({ json: { spawnId: 'sp-vault-1' } }));
        await page.route(`${fleet.self.base}/api/session-spawns/sp-vault-1`, route => {
            events.push('spawn-ready');
            return route.fulfill({ json: { status: 'ready', sessionId: fixtures_js_1.ROOT } });
        });
        await page.route(`${fleet.self.base}/api/sessions/${fixtures_js_1.ROOT}/prompt`, route => {
            promptBodies.push(JSON.parse(route.request().postData() || '{}'));
            return route.fulfill({ json: { ok: true } });
        });
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        // Unlock private sessions so Private checkbox is enabled for testing.
        await page.evaluate(() => {
            const selfHost = fixtureApp.features.hostDirectory.entryFor(null);
            if (selfHost)
                fixtureApp.ports.newSessionController.privateUnlocked = () => true;
        });
        await page.locator('[data-app-click="openNewSessionView"]').click();
        const nsVault = page.locator('#nsVaultSection');
        await (0, fixtures_js_1.expect)(nsVault).toBeVisible();
        const addItem = async (id) => {
            await nsVault.locator('.vault-find-btn').click();
            const row = nsVault.locator(`.vault-result[data-vault-item-id="${id}"]`);
            await row.locator('.vault-result-head').click();
            await row.locator('.vault-pick-btn').click();
        };
        // Add & remove chip (chip displays duration).
        await addItem('bw-reg-1');
        await (0, fixtures_js_1.expect)(nsVault.locator('.ns-vault-chip')).toHaveCount(1);
        await (0, fixtures_js_1.expect)(nsVault.locator('.ns-vault-chip').first()).toContainText('24h');
        await (0, fixtures_js_1.expect)(nsVault.locator('.ns-vault-chip').first()).not.toContainText('🔑');
        await (0, fixtures_js_1.expect)(nsVault.locator('.ns-vault-chip svg.vault-key-icon')).toHaveCount(1);
        await nsVault.locator('.ns-vault-chip button').click();
        await (0, fixtures_js_1.expect)(nsVault.locator('.ns-vault-chip')).toHaveCount(0);
        // Host change clears picks.
        await addItem('bw-reg-1');
        await page.selectOption('#nsHostSelect', fleet.peer.hostId);
        await (0, fixtures_js_1.expect)(nsVault.locator('.ns-vault-chip')).toHaveCount(0);
        await page.selectOption('#nsHostSelect', fleet.self.hostId);
        // Private toggle hides section and clears picks.
        await addItem('bw-reg-1');
        await page.locator('#nsPrivateToggle').check();
        await (0, fixtures_js_1.expect)(nsVault).toBeHidden();
        await page.locator('#nsPrivateToggle').uncheck();
        await (0, fixtures_js_1.expect)(nsVault).toBeVisible();
        await (0, fixtures_js_1.expect)(nsVault.locator('.ns-vault-chip')).toHaveCount(0);
        // Unsupported harness hides section and clears picks.
        await addItem('bw-reg-1');
        await page.selectOption('#nsHarnessSelect', 'prime');
        await (0, fixtures_js_1.expect)(nsVault).toBeHidden();
        await page.selectOption('#nsHarnessSelect', 'pi');
        await (0, fixtures_js_1.expect)(nsVault).toBeVisible();
        await (0, fixtures_js_1.expect)(nsVault.locator('.ns-vault-chip')).toHaveCount(0);
        // Close and reopen clears picks.
        await addItem('bw-reg-1');
        await page.locator('[data-app-click="closeNewSessionView"]').click();
        await page.locator('[data-app-click="openNewSessionView"]').click();
        await (0, fixtures_js_1.expect)(nsVault.locator('.ns-vault-chip')).toHaveCount(0);
        // Sidebar workspace `+` (create()) NEVER sends vault picks even if picks exist in the form.
        await addItem('bw-reg-1');
        await page.evaluate(() => fixtureApp.features.newSessionController.create('/tmp/quick'));
        await fixtures_js_1.expect.poll(() => events.includes('spawn-ready')).toBe(true);
        (0, fixtures_js_1.expect)(events.filter(e => e.startsWith('attach:'))).toEqual([]);
        // Reopen form, pick 2 items (one succeeds, one fails with 403), enter an overlong name, and verify timeoutMs: 15_000.
        events.length = 0;
        const attachTimeouts = [];
        const postedAttachBodies = [];
        await page.evaluate(() => {
            const transport = fixtureApp.features.apiTransport;
            const orig = transport.request;
            const timeouts = [];
            Reflect.set(globalThis, 'vaultAttachTimeouts', timeouts);
            transport.request = (host, path, init) => {
                if (path === '/api/vault/attachments') {
                    timeouts.push(init?.timeoutMs);
                    if (typeof init?.body === 'string' && init.body.includes('"bw-note-1"')) {
                        return Promise.reject(new DOMException('signal timed out', 'TimeoutError'));
                    }
                }
                return orig(host, path, init);
            };
        });
        await page.unroute(`${fleet.self.base}/api/vault/attachments`);
        await page.route(`${fleet.self.base}/api/vault/attachments`, route => {
            const body = JSON.parse(route.request().postData() || '{}');
            postedAttachBodies.push(body);
            events.push(`attach:${body.itemId}`);
            if (body.itemId === 'bw-note-1')
                return route.fulfill({ status: 403, json: { error: 'Policy refused notes' } });
            const created = {
                id: 'att-spawn-1', hostId: String(body.hostId), sessionId: String(body.sessionId), nativeId: String(body.sessionId),
                sessionName: typeof body.sessionName === 'string' ? body.sessionName : null, device: devices[0], itemId: String(body.itemId),
                item: String(body.item), fields: body.fields, createdAt: Date.now(), expiresAt: Date.now() + 86400_000, uses: 0, lastUsedAt: null,
            };
            attachments.push(created);
            return route.fulfill({ status: 201, json: { attachment: created } });
        });
        await page.locator('[data-app-click="openNewSessionView"]').click();
        await page.locator('#newSessionName').fill(`Deploy\t${'z'.repeat(230)}`);
        await addItem('bw-reg-1');
        await addItem('bw-note-1');
        await (0, fixtures_js_1.expect)(nsVault.locator('.ns-vault-chip')).toHaveCount(2);
        await page.locator('#nsSpawnBtn').click();
        await (0, fixtures_js_1.expect)(page.locator('.ext-ui-toast')).toContainText('Could not attach Deploy Key Note: signal timed out');
        await (0, fixtures_js_1.expect)(page.locator('#sessionView')).toBeVisible();
        (0, fixtures_js_1.expect)(events).toEqual(['spawn-ready', 'attach:bw-reg-1']);
        attachTimeouts.push(...await page.evaluate(() => Reflect.get(globalThis, 'vaultAttachTimeouts') || []));
        (0, fixtures_js_1.expect)(attachTimeouts).toEqual([15_000, 15_000]);
        const spawnedName = String(postedAttachBodies[0].sessionName || '');
        (0, fixtures_js_1.expect)(spawnedName.length).toBe(200);
        (0, fixtures_js_1.expect)([...spawnedName].some(ch => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)).toBe(false);
        // First message carries the succeeded item's vault hint immediately.
        await page.locator('#promptInput').fill('First prompt');
        await page.locator('#promptInput').press('Enter');
        await fixtures_js_1.expect.poll(() => promptBodies.length).toBe(1);
        (0, fixtures_js_1.expect)(promptBodies[0].vault.map(v => v.item)).toEqual(['bw-reg-1']);
    });
});
fixtures_js_1.test.describe('phone layout (390x844 & 320px)', () => {
    fixtures_js_1.test.use({ liveSessions: true });
    (0, fixtures_js_1.test)('phone (390x844 & 320px): composer key, panel above composer, keyboard-open height, composer states, and version skew both ways', async ({ page, fleet }) => {
        await page.setViewportSize(PHONE_VIEWPORT);
        // Version skew check 1: raw HTML hides new controls and omits removed header controls so cached old app.js never breaks or shows dead buttons.
        const rawHtml = await (await fetch(`${fleet.self.base}/`)).text();
        for (const id of ['btnComposerVault', 'composerVaultCount', 'nsVaultSection']) {
            (0, fixtures_js_1.expect)(rawHtml).toMatch(new RegExp(`id="${id}"[^>]*\\bhidden\\b`));
        }
        (0, fixtures_js_1.expect)(rawHtml).not.toContain('btnSessionVault');
        (0, fixtures_js_1.expect)(rawHtml).not.toContain('sessionVaultChip');
        // Version skew check 2: new app.js against old server (no attachments/devices in /api/vault, no vaultAttachmentsV1).
        await fleet.select(fleet.self, fixtures_js_1.ROOT);
        await page.route(`${fleet.self.base}/api/vault`, route => route.fulfill({
            json: { listener: { state: 'ready', account: 'op@example.com', stale: false }, pending: [], recent: [], grants: [] },
        }));
        const savedCaps = await page.evaluate(() => {
            const s = fixtureApp.features.hostDirectory.self;
            const prev = { ...(s.capabilities || {}) };
            const stripped = { ...prev };
            delete stripped.vaultAttachmentsV1;
            fixtureApp.features.hostDirectory.setSelf({ hostId: s.hostId, label: s.label, version: s.version, capabilities: stripped });
            window.dispatchEvent(new Event('focus'));
            return prev;
        });
        const vaultBtn = page.locator('#btnComposerVault');
        await (0, fixtures_js_1.expect)(vaultBtn).toBeVisible();
        await (0, fixtures_js_1.expect)(vaultBtn).toHaveAttribute('aria-label', 'Attach vault credentials');
        await vaultBtn.click();
        await (0, fixtures_js_1.expect)(page.locator('.vault-panel')).toContainText('Update pi-dish on');
        await page.locator('.vault-panel [data-vault-action="close"]').click();
        // Restore capability + full phone attach layout checks.
        const selfLabel = await page.evaluate(caps => {
            const s = fixtureApp.features.hostDirectory.self;
            fixtureApp.features.hostDirectory.setSelf({ hostId: s.hostId, label: s.label, version: s.version, capabilities: caps });
            return s.label || 'self';
        }, savedCaps);
        const longItem = { id: 'bw-long-1', name: 'VeryLongProductionKubernetesClusterAdminCredentialWithoutSpaces', kind: 'login', uris: ['https://k8s.internal.example.com/auth'], fields: ['username', 'password', 'notes'] };
        const devices = [{ name: selfLabel, fingerprint: SELF_DEVICE.fingerprint }];
        const attachments = [];
        await page.unroute(`${fleet.self.base}/api/vault`);
        await page.route(`${fleet.self.base}/api/vault`, route => route.fulfill({
            json: { listener: { state: 'ready', account: 'op@example.com', stale: false, devices }, pending: [], recent: [], grants: [], attachments },
        }));
        await page.route(`${fleet.self.base}/api/vault/items/search`, route => route.fulfill({ json: { results: [longItem], truncated: false } }));
        await page.route(`${fleet.self.base}/api/vault/attachments`, route => {
            const body = JSON.parse(route.request().postData() || '{}');
            const created = {
                id: 'att-phone-1', hostId: String(body.hostId), sessionId: String(body.sessionId), nativeId: String(body.sessionId),
                sessionName: null, device: devices[0], itemId: longItem.id, item: longItem.name, fields: body.fields,
                createdAt: Date.now(), expiresAt: Date.now() + 86400_000, uses: 0, lastUsedAt: null,
            };
            attachments.push(created);
            return route.fulfill({ status: 201, json: { attachment: created } });
        });
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        // Draft text stays intact across open/close; phone panel anchors above composer (closed & keyboard-open viewport).
        await page.locator('#promptInput').fill('Draft text must survive panel open/close');
        await vaultBtn.click();
        const panel = page.locator('.vault-panel');
        await (0, fixtures_js_1.expect)(panel).toBeVisible();
        const phoneClosedPos = await page.evaluate(() => {
            const p = document.querySelector('.vault-panel').getBoundingClientRect();
            const box = document.querySelector('.composer-box').getBoundingClientRect();
            return { top: p.top, bottom: p.bottom, boxTop: box.top };
        });
        (0, fixtures_js_1.expect)(phoneClosedPos.top).toBeGreaterThanOrEqual(8);
        (0, fixtures_js_1.expect)(phoneClosedPos.bottom).toBeLessThanOrEqual(phoneClosedPos.boxTop);
        // Keyboard-open viewport (390x440): panel shrinks cleanly above composer and stays completely on screen.
        await page.setViewportSize({ width: 390, height: 440 });
        await page.evaluate(() => window.dispatchEvent(new Event('resize')));
        const phoneKbPos = await page.evaluate(() => {
            const p = document.querySelector('.vault-panel').getBoundingClientRect();
            const box = document.querySelector('.composer-box').getBoundingClientRect();
            return { top: p.top, bottom: p.bottom, boxTop: box.top, vh: window.innerHeight };
        });
        (0, fixtures_js_1.expect)(phoneKbPos.top).toBeGreaterThanOrEqual(6);
        (0, fixtures_js_1.expect)(phoneKbPos.bottom).toBeLessThanOrEqual(phoneKbPos.boxTop);
        await page.setViewportSize(PHONE_VIEWPORT);
        await page.evaluate(() => window.dispatchEvent(new Event('resize')));
        await panel.locator('.vault-find-btn').click();
        await panel.locator('.vault-result-head').click();
        const metrics = await page.evaluate(() => {
            const p = document.querySelector('.vault-panel');
            const heights = ['.vault-search-input', '.vault-find-btn', '.vault-result-head', '.vault-field-opt', '.vault-ttl-select', '.vault-pick-btn', '.vault-head .btn-icon']
                .map(sel => [sel, Math.round(p.querySelector(sel).getBoundingClientRect().height)]);
            const fonts = ['.vault-search-input', '.vault-ttl-select']
                .map(sel => [sel, parseFloat(getComputedStyle(p.querySelector(sel)).fontSize)]);
            return {
                docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
                panelOverflow: p.scrollWidth - p.clientWidth,
                heights, fonts,
            };
        });
        (0, fixtures_js_1.expect)(metrics.docOverflow).toBeLessThanOrEqual(1);
        (0, fixtures_js_1.expect)(metrics.panelOverflow).toBeLessThanOrEqual(1);
        for (const [sel, h] of metrics.heights)
            (0, fixtures_js_1.expect)(h, `${sel} height >= 44px`).toBeGreaterThanOrEqual(44);
        for (const [sel, fs] of metrics.fonts)
            (0, fixtures_js_1.expect)(fs, `${sel} font-size >= 16px`).toBeGreaterThanOrEqual(16);
        const phoneKeyXBefore = await page.evaluate(() => document.querySelector('#btnComposerVault svg').getBoundingClientRect().x);
        await panel.locator('.vault-pick-btn').click();
        await (0, fixtures_js_1.expect)(page.locator('#composerVaultCount')).toHaveText('1');
        const phoneKeyXAfter = await page.evaluate(() => document.querySelector('#btnComposerVault svg').getBoundingClientRect().x);
        (0, fixtures_js_1.expect)(Math.abs(phoneKeyXAfter - phoneKeyXBefore)).toBeLessThanOrEqual(0.2);
        await (0, fixtures_js_1.expect)(vaultBtn).toHaveAttribute('aria-label', 'Vault: 1 item attached');
        (0, fixtures_js_1.expect)((await panel.locator('button[data-vault-remove="att-phone-1"]').boundingBox()).height).toBeGreaterThanOrEqual(44);
        const afterOverflow = await panel.evaluate(el => el.scrollWidth - el.clientWidth);
        (0, fixtures_js_1.expect)(afterOverflow).toBeLessThanOrEqual(1);
        await panel.locator('[data-vault-action="close"]').click();
        await (0, fixtures_js_1.expect)(page.locator('#promptInput')).toHaveValue('Draft text must survive panel open/close');
        // Composer must never cramp or overflow at 390x844 or 320x568 across empty, long text, attachments, recording, and running turn.
        for (const vp of [PHONE_VIEWPORT, { width: 320, height: 568 }]) {
            await page.setViewportSize(vp);
            await page.evaluate(() => {
                fixtureApp.features.sessionActivity.setTurn(true);
                const mic = document.getElementById('btnMic');
                mic.style.display = '';
                mic.classList.add('recording');
                const strip = document.getElementById('attachmentStrip');
                strip.style.display = '';
                strip.innerHTML = '<div class="attachment-thumb"><span>file.txt</span></div>';
            });
            await page.locator('#promptInput').fill('Long text '.repeat(24));
            const layout = await page.evaluate(() => {
                const box = document.querySelector('.composer-box').getBoundingClientRect();
                const tools = [...document.querySelectorAll('.composer-tools button')].filter(b => b.offsetParent !== null && getComputedStyle(b).visibility !== 'hidden');
                const rects = tools.map(b => ({ id: b.id, r: b.getBoundingClientRect() }));
                let overlaps = 0;
                for (let i = 1; i < rects.length; i++)
                    if (rects[i].r.left < rects[i - 1].r.right - 0.5)
                        overlaps++;
                const outOfBox = rects.filter(({ r }) => r.left < box.left - 1 || r.right > box.right + 1).map(x => x.id);
                return {
                    docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
                    outOfBox, overlaps, count: rects.length,
                };
            });
            (0, fixtures_js_1.expect)(layout.docOverflow, `no overflow at ${vp.width}px`).toBeLessThanOrEqual(1);
            (0, fixtures_js_1.expect)(layout.outOfBox, `all tools inside box at ${vp.width}px`).toEqual([]);
            (0, fixtures_js_1.expect)(layout.overlaps, `no overlapping buttons at ${vp.width}px`).toBe(0);
            (0, fixtures_js_1.expect)(layout.count).toBeGreaterThanOrEqual(5);
        }
        // Version skew check 3: new app.js against cached old HTML (composer key absent) does not throw and panel still works.
        await page.evaluate(() => {
            document.getElementById('btnComposerVault')?.remove();
            fixtureApp.features.vaultApprovals.render();
            fixtureApp.features.vaultApprovals.togglePanel(document.getElementById('btnVault'));
        });
        await (0, fixtures_js_1.expect)(panel).toBeVisible();
        await (0, fixtures_js_1.expect)(panel).toContainText('This session');
    });
});
fixtures_js_1.test.describe('Allow for this session on the approval card (desktop + phone)', () => {
    fixtures_js_1.test.use({ liveSessions: true });
    (0, fixtures_js_1.test)('desktop: eligibility gates, double-tap guard, 409 race, 500 failure, and old hub hide the 4th button', async ({ page, fleet }) => {
        await page.setViewportSize(DESKTOP_VIEWPORT);
        await fleet.select(fleet.self, fixtures_js_1.ROOT);
        const selfLabel = await page.evaluate(() => fixtureApp.features.hostDirectory.self.label || 'self');
        const devices = [{ name: selfLabel, fingerprint: SELF_DEVICE.fingerprint }, PEER_DEVICE];
        const dirtyName = `Deploy\nProd\t${'x'.repeat(210)}`;
        await page.evaluate(({ id, host, name }) => {
            window.fixtureSessionListPatch(id, { name }, host);
        }, { id: fixtures_js_1.ROOT, host: fleet.self.hostId, name: dirtyName });
        const reqEligible = {
            id: 'req-allow-sess-1', device: devices[0], action: 'release', itemId: 'bw-reg-1', item: 'Container Registry',
            fields: ['password'], origin: null, topOrigin: null, originMatch: 'no-origin', allowWindow: true, policyName: null,
            reason: 'push build', session: { ref: `${selfLabel}/${fixtures_js_1.ROOT}`, name: 'Deploy Prod', host: selfLabel }, expiresAt: Date.now() + 90_000,
        };
        const reqShortRef = { ...reqEligible, id: 'req-short-1', session: { ref: `${selfLabel}/${fixtures_js_1.ROOT.slice(0, 8)}`, name: 'Old CLI', host: selfLabel } };
        const reqNoItem = { ...reqEligible, id: 'req-noitem-1', itemId: null };
        const reqNoWin = { ...reqEligible, id: 'req-nowin-1', allowWindow: false, policyName: 'cu-sandbox' };
        const reqMismatch = { ...reqEligible, id: 'req-mis-1', origin: 'https://evil.example', originMatch: 'mismatch' };
        let pending = [reqEligible, reqShortRef, reqNoItem, reqNoWin, reqMismatch];
        const attachments = [];
        const decisionPosts = [];
        let heldDecision = null;
        let nextDecisionStatus = 200;
        await page.route(`${fleet.self.base}/api/vault`, route => route.fulfill({
            json: { listener: { state: 'ready', account: 'op@example.com', stale: false, devices }, pending, recent: [], grants: [], attachments },
        }));
        await page.route(`${fleet.self.base}/api/vault/requests/*/decision`, route => {
            const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').slice(-2, -1)[0] || '');
            const body = JSON.parse(route.request().postData() || '{}');
            decisionPosts.push({ id, body });
            if (heldDecision) {
                const h = heldDecision;
                heldDecision = null;
                h.hold(route);
                return;
            }
            if (nextDecisionStatus === 400) {
                return route.fulfill({ status: 400, json: { error: 'At most 100 vault attachments are allowed' } });
            }
            if (nextDecisionStatus === 409) {
                pending = pending.filter(r => r.id !== id);
                return route.fulfill({ status: 409, json: { error: 'This request is already approved' } });
            }
            if (nextDecisionStatus === 500) {
                return route.fulfill({ status: 500, json: { error: 'Could not save vault attachment' } });
            }
            pending = pending.filter(r => r.id !== id);
            attachments.push({
                id: 'att-from-card-1', hostId: String(body.hostId), sessionId: String(body.sessionId), nativeId: fixtures_js_1.ROOT,
                sessionName: typeof body.sessionName === 'string' ? body.sessionName : null, device: devices[0],
                itemId: 'bw-reg-1', item: 'Container Registry', fields: ['password'],
                createdAt: Date.now(), expiresAt: Date.now() + 86400_000, uses: 0, lastUsedAt: null,
            });
            return route.fulfill({ json: { request: { id, status: 'approved' } } });
        });
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        const dockedCard = page.locator('#vaultSessionDock .vault-card[data-vault-request="req-allow-sess-1"]');
        await (0, fixtures_js_1.expect)(dockedCard).toBeVisible();
        await (0, fixtures_js_1.expect)(dockedCard.locator('[data-vault-decision="approve-session"]')).toHaveText('Allow for this session (24 h)');
        await page.locator('#btnComposerVault').click();
        const panel = page.locator('.vault-panel');
        await (0, fixtures_js_1.expect)(panel.locator('.vault-card[data-vault-request="req-allow-sess-1"] [data-vault-decision="approve-session"]')).toBeVisible();
        for (const hiddenId of ['req-short-1', 'req-noitem-1', 'req-nowin-1', 'req-mis-1']) {
            await (0, fixtures_js_1.expect)(panel.locator(`.vault-card[data-vault-request="${hiddenId}"] [data-vault-decision="approve-session"]`)).toHaveCount(0);
        }
        // Old hub (no vaultAttachmentsV1) hides the 4th button even for a request from a capable peer host!
        const peerLabel = await page.evaluate(id => fixtureApp.features.hostDirectory.effectiveHosts().find(h => h.hostId === id)?.label || 'peer', fleet.peer.hostId);
        const reqPeer = { ...reqEligible, id: 'req-peer-cap-1', device: PEER_DEVICE, session: { ref: `${peerLabel}/${fixtures_js_1.ROOT}`, name: 'Peer Live', host: peerLabel } };
        pending = [reqEligible, reqPeer, reqShortRef, reqNoItem, reqNoWin, reqMismatch];
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await (0, fixtures_js_1.expect)(panel.locator('.vault-card[data-vault-request="req-peer-cap-1"] [data-vault-decision="approve-session"]')).toBeVisible();
        const savedCaps = await page.evaluate(() => {
            const s = fixtureApp.features.hostDirectory.self;
            const prev = { ...(s.capabilities || {}) };
            const stripped = { ...prev };
            delete stripped.vaultAttachmentsV1;
            fixtureApp.features.hostDirectory.setSelf({ hostId: s.hostId, label: s.label, version: s.version, capabilities: stripped });
            fixtureApp.features.vaultApprovals.render();
            return prev;
        });
        await (0, fixtures_js_1.expect)(dockedCard.locator('[data-vault-decision="approve-session"]')).toHaveCount(0);
        await (0, fixtures_js_1.expect)(panel.locator('.vault-card[data-vault-request="req-peer-cap-1"] [data-vault-decision="approve-session"]')).toHaveCount(0);
        await page.evaluate(caps => {
            const s = fixtureApp.features.hostDirectory.self;
            fixtureApp.features.hostDirectory.setSelf({ hostId: s.hostId, label: s.label, version: s.version, capabilities: caps });
            fixtureApp.features.vaultApprovals.render();
        }, savedCaps);
        // 100-attachment limit (400): shows the real limit message (not the 409 message) and keeps the card usable.
        nextDecisionStatus = 400;
        await panel.locator('.vault-card[data-vault-request="req-allow-sess-1"] [data-vault-decision="approve-session"]').click();
        await (0, fixtures_js_1.expect)(panel.locator('.vault-notice')).toContainText('At most 100 vault attachments are allowed');
        await (0, fixtures_js_1.expect)(panel.locator('.vault-notice')).not.toContainText('already decided or expired');
        await (0, fixtures_js_1.expect)(panel.locator('.vault-card[data-vault-request="req-allow-sess-1"] [data-vault-decision="approve-session"]')).toBeEnabled();
        // Save failure (500): shows notice, re-enables buttons, keeps request pending.
        nextDecisionStatus = 500;
        await panel.locator('.vault-card[data-vault-request="req-allow-sess-1"] [data-vault-decision="approve-session"]').click();
        await (0, fixtures_js_1.expect)(panel.locator('.vault-notice')).toContainText('Could not save vault attachment');
        await (0, fixtures_js_1.expect)(panel.locator('.vault-card[data-vault-request="req-allow-sess-1"] [data-vault-decision="approve-session"]')).toBeEnabled();
        // Double-tap guard: hold POST, verify all 4 buttons disable and a duplicate click does NOT fire a second POST.
        nextDecisionStatus = 200;
        decisionPosts.length = 0;
        const hold = (0, fixtures_js_1.heldRoute)();
        heldDecision = hold;
        const btn = dockedCard.locator('[data-vault-decision="approve-session"]');
        await btn.click();
        const inflight = await hold.received;
        (0, fixtures_js_1.expect)(await dockedCard.locator('.vault-actions button:disabled').count()).toBe(4);
        await btn.click({ force: true });
        (0, fixtures_js_1.expect)(decisionPosts).toHaveLength(1);
        (0, fixtures_js_1.expect)(decisionPosts[0].id).toBe('req-allow-sess-1');
        (0, fixtures_js_1.expect)(Object.keys(decisionPosts[0].body).sort()).toEqual(['decision', 'hostId', 'sessionId', 'sessionName']);
        (0, fixtures_js_1.expect)(decisionPosts[0].body.decision).toBe('approve-session');
        (0, fixtures_js_1.expect)(decisionPosts[0].body.hostId).toBe(fleet.self.hostId);
        (0, fixtures_js_1.expect)(decisionPosts[0].body.sessionId).toBe(fixtures_js_1.ROOT);
        const postedName = String(decisionPosts[0].body.sessionName || '');
        (0, fixtures_js_1.expect)(postedName.length).toBe(200);
        (0, fixtures_js_1.expect)(postedName.includes('\n')).toBe(false);
        pending = pending.filter(r => r.id !== 'req-allow-sess-1');
        attachments.push({
            id: 'att-from-card-1', hostId: fleet.self.hostId, sessionId: fixtures_js_1.ROOT, nativeId: fixtures_js_1.ROOT,
            sessionName: postedName, device: devices[0], itemId: 'bw-reg-1', item: 'Container Registry', fields: ['password'],
            createdAt: Date.now(), expiresAt: Date.now() + 86400_000, uses: 0, lastUsedAt: null,
        });
        await inflight.fulfill({ json: { request: { id: 'req-allow-sess-1', status: 'approved' } } });
        await (0, fixtures_js_1.expect)(dockedCard).toHaveCount(0);
        await (0, fixtures_js_1.expect)(page.locator('#composerVaultCount')).toHaveText('1');
        await (0, fixtures_js_1.expect)(panel.locator('.vault-attachments')).toContainText('Container Registry');
        // Two-browser / expired 409 race shows clean notice and removes card after refresh.
        pending = [{ ...reqEligible, id: 'req-race-409' }];
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await (0, fixtures_js_1.expect)(panel.locator('.vault-card[data-vault-request="req-race-409"] [data-vault-decision="approve-session"]')).toBeVisible();
        nextDecisionStatus = 409;
        await panel.locator('.vault-card[data-vault-request="req-race-409"] [data-vault-decision="approve-session"]').click();
        await (0, fixtures_js_1.expect)(panel.locator('.vault-notice')).toHaveText('That request was already decided or expired.');
        await (0, fixtures_js_1.expect)(panel.locator('.vault-card[data-vault-request="req-race-409"]')).toHaveCount(0);
    });
    (0, fixtures_js_1.test)('phone 390x844: all four approval buttons fit inside docked card and panel with 44 px tap targets and zero overflow', async ({ page, fleet }) => {
        await page.setViewportSize(PHONE_VIEWPORT);
        await fleet.select(fleet.self, fixtures_js_1.ROOT);
        const selfLabel = await page.evaluate(() => fixtureApp.features.hostDirectory.self.label || 'self');
        const devices = [{ name: selfLabel, fingerprint: SELF_DEVICE.fingerprint }];
        const req = {
            id: 'req-phone-4btn', device: devices[0], action: 'release', itemId: 'bw-reg-1', item: 'Container Registry',
            fields: ['username', 'password'], origin: null, topOrigin: null, originMatch: 'no-origin', allowWindow: true, policyName: null,
            reason: 'push staging image', session: { ref: `${selfLabel}/${fixtures_js_1.ROOT}`, name: 'Live', host: selfLabel }, expiresAt: Date.now() + 90_000,
        };
        await page.route(`${fleet.self.base}/api/vault`, route => route.fulfill({
            json: { listener: { state: 'ready', account: 'op@example.com', stale: false, devices }, pending: [req], recent: [], grants: [], attachments: [] },
        }));
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        // Docked card above mobile composer: all 4 buttons >= 44px tall, zero overflow.
        const dockedCard = page.locator('#vaultSessionDock .vault-card[data-vault-request="req-phone-4btn"]');
        await (0, fixtures_js_1.expect)(dockedCard).toBeVisible();
        const dockMetrics = await page.evaluate(() => {
            const card = document.querySelector('#vaultSessionDock .vault-card');
            const cardRect = card.getBoundingClientRect();
            const buttons = [...card.querySelectorAll('.vault-actions button')].map(b => {
                const r = b.getBoundingClientRect();
                return { text: b.textContent, height: Math.round(r.height), rightOver: Math.round(r.right - cardRect.right) };
            });
            return { docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, cardOverflow: card.scrollWidth - card.clientWidth, buttons };
        });
        (0, fixtures_js_1.expect)(dockMetrics.docOverflow).toBeLessThanOrEqual(1);
        (0, fixtures_js_1.expect)(dockMetrics.cardOverflow).toBeLessThanOrEqual(1);
        (0, fixtures_js_1.expect)(dockMetrics.buttons).toHaveLength(4);
        for (const b of dockMetrics.buttons) {
            (0, fixtures_js_1.expect)(b.height, `${b.text} height >= 44`).toBeGreaterThanOrEqual(44);
            (0, fixtures_js_1.expect)(b.rightOver, `${b.text} stays within card`).toBeLessThanOrEqual(1);
        }
        // Panel at 390x844: all 4 buttons >= 44px tall, zero overflow.
        await page.locator('#btnComposerVault').click();
        const panel = page.locator('.vault-panel');
        await (0, fixtures_js_1.expect)(panel.locator('.vault-card[data-vault-request="req-phone-4btn"]')).toBeVisible();
        const panelMetrics = await page.evaluate(() => {
            const p = document.querySelector('.vault-panel');
            const pr = p.getBoundingClientRect();
            const buttons = [...p.querySelectorAll('.vault-card .vault-actions button')].map(b => {
                const r = b.getBoundingClientRect();
                return { text: b.textContent, height: Math.round(r.height), rightOver: Math.round(r.right - pr.right) };
            });
            return { docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, panelOverflow: p.scrollWidth - p.clientWidth, buttons };
        });
        (0, fixtures_js_1.expect)(panelMetrics.docOverflow).toBeLessThanOrEqual(1);
        (0, fixtures_js_1.expect)(panelMetrics.panelOverflow).toBeLessThanOrEqual(1);
        (0, fixtures_js_1.expect)(panelMetrics.buttons).toHaveLength(4);
        for (const b of panelMetrics.buttons) {
            (0, fixtures_js_1.expect)(b.height, `${b.text} height >= 44`).toBeGreaterThanOrEqual(44);
            (0, fixtures_js_1.expect)(b.rightOver, `${b.text} stays within panel`).toBeLessThanOrEqual(1);
        }
    });
    (0, fixtures_js_1.test)('picker shows username · host subtitle, expanded folder and text/boolean values as textContent, clears on search/fail/lock, drops late replies, and fits desktop/390/320 px', async ({ page, fleet }) => {
        await fleet.select(fleet.self, fixtures_js_1.ROOT);
        const selfLabel = await page.evaluate(() => fixtureApp.features.hostDirectory.self.label || 'self');
        const devices = [{ name: selfLabel, fingerprint: SELF_DEVICE.fingerprint }];
        const richItems = [
            {
                id: 'bw-google-personal', name: 'accounts.google.com', kind: 'login', folder: 'Personal <b>Vault</b>',
                uris: ['https://accounts.google.com/signin'],
                fields: ['username', 'password', 'uri', 'field:workspace', 'field:primary', 'field:recovery_code'],
                username: 'alice.personal@gmail.com',
                previewFields: [
                    { field: 'field:workspace', kind: 'text', value: 'personal' },
                    { field: 'field:primary', kind: 'boolean', value: 'true' },
                ],
            },
            {
                id: 'bw-google-work', name: 'accounts.google.com', kind: 'login', folder: 'Work',
                uris: ['https://accounts.google.com/signin'],
                fields: ['username', 'password', 'field:org_unit', 'field:xss_field'],
                username: 'jonathan.yarwood+very-long-workspace-account@company-subdomain.example.com',
                previewFields: [
                    { field: 'field:org_unit', kind: 'text', value: 'engineering-platform-prod' },
                    { field: 'field:xss_field', kind: 'text', value: '<img src=x onerror=window.__vaultPickerXss=1>' },
                ],
            },
            {
                id: 'bw-sso-us', name: 'Corp SSO', kind: 'login',
                uris: ['https://us.sso.example.com/login'],
                fields: ['username', 'password'],
                username: 'alice@company.example',
            },
            {
                id: 'bw-sso-eu', name: 'Corp SSO', kind: 'login',
                uris: ['https://eu.sso.example.com/login'],
                fields: ['username', 'password'],
                username: 'alice@company.example',
            },
            {
                id: 'bw-uri-fallback', name: 'Router Admin', kind: 'login',
                uris: ['https://router.lan:8443/login'],
                fields: ['password', 'uri'],
            },
            {
                id: 'bw-kind-fallback', name: 'Recovery Note', kind: 'note',
                uris: [],
                fields: ['notes'],
            },
        ];
        let postedAttachBody = null;
        let listenerState = { state: 'ready', account: 'op@example.com', stale: false, devices };
        let searchBehavior = 'rich';
        const heldFirst = (0, fixtures_js_1.heldRoute)();
        let holdCall = 0, heldActive = false, searchPosts = 0;
        await page.route(`${fleet.self.base}/api/vault`, route => route.fulfill({
            json: { listener: listenerState, pending: [], recent: [], grants: [], attachments: [] },
        }));
        await page.route(`${fleet.self.base}/api/vault/items/search`, route => {
            searchPosts += 1;
            if (searchBehavior === 'fail')
                return route.fulfill({ status: 502, json: { error: 'bridge down' } });
            if (searchBehavior === 'hold-then-new') {
                if (heldActive)
                    return route.fulfill({ status: 429, json: { error: 'A vault search is already running' } });
                holdCall += 1;
                if (holdCall === 1) {
                    heldActive = true;
                    return heldFirst.hold(route);
                }
                return route.fulfill({ json: { results: [{ id: 'bw-newer', name: 'Newer Result', kind: 'login', uris: ['https://new.example'], fields: ['password'], username: 'new@example.com' }], truncated: false } });
            }
            return route.fulfill({ json: { results: richItems, truncated: false } });
        });
        await page.route(`${fleet.self.base}/api/vault/attachments`, route => {
            postedAttachBody = JSON.parse(route.request().postData() || '{}');
            return route.fulfill({
                status: 201,
                json: {
                    attachment: {
                        id: 'att-google-1', hostId: String(postedAttachBody.hostId), sessionId: String(postedAttachBody.sessionId),
                        nativeId: String(postedAttachBody.sessionId), sessionName: null, device: devices[0],
                        itemId: String(postedAttachBody.itemId), item: String(postedAttachBody.item),
                        fields: postedAttachBody.fields, createdAt: Date.now(), expiresAt: Date.now() + 86400_000, uses: 0, lastUsedAt: null,
                    },
                },
            });
        });
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await page.locator('#btnComposerVault').click();
        const panel = page.locator('.vault-panel');
        await panel.locator('.vault-search-input').fill('Google');
        await panel.locator('.vault-find-btn').click();
        // F8: Subtitle is `username · host` (disambiguating same name + same username on different sites), falling back to host -> kind.
        await (0, fixtures_js_1.expect)(panel.locator('.vault-result[data-vault-item-id="bw-google-personal"] .vault-result-sub')).toHaveText('alice.personal@gmail.com · accounts.google.com');
        await (0, fixtures_js_1.expect)(panel.locator('.vault-result[data-vault-item-id="bw-google-work"] .vault-result-sub')).toHaveText('jonathan.yarwood+very-long-workspace-account@company-subdomain.example.com · accounts.google.com');
        await (0, fixtures_js_1.expect)(panel.locator('.vault-result[data-vault-item-id="bw-sso-us"] .vault-result-sub')).toHaveText('alice@company.example · us.sso.example.com');
        await (0, fixtures_js_1.expect)(panel.locator('.vault-result[data-vault-item-id="bw-sso-eu"] .vault-result-sub')).toHaveText('alice@company.example · eu.sso.example.com');
        await (0, fixtures_js_1.expect)(panel.locator('.vault-result[data-vault-item-id="bw-uri-fallback"] .vault-result-sub')).toHaveText('router.lan:8443');
        await (0, fixtures_js_1.expect)(panel.locator('.vault-result[data-vault-item-id="bw-kind-fallback"] .vault-result-sub')).toHaveText('note');
        // Expand personal account: folder renders as textContent; text & boolean preview values appear; password & hidden field have NO value span.
        const personalRow = panel.locator('.vault-result[data-vault-item-id="bw-google-personal"]');
        await personalRow.locator('.vault-result-head').click();
        await (0, fixtures_js_1.expect)(personalRow.locator('.vault-result-folder')).toHaveText('Folder: Personal <b>Vault</b>');
        (0, fixtures_js_1.expect)(await personalRow.locator('.vault-result-folder b').count()).toBe(0);
        await (0, fixtures_js_1.expect)(personalRow.locator('.vault-field-opt:has(input[value="field:workspace"]) .vault-field-val')).toHaveText('personal');
        await (0, fixtures_js_1.expect)(personalRow.locator('.vault-field-opt:has(input[value="field:primary"]) .vault-field-val')).toHaveText('true');
        await (0, fixtures_js_1.expect)(personalRow.locator('.vault-field-opt:has(input[value="password"]) .vault-field-val')).toHaveCount(0);
        await (0, fixtures_js_1.expect)(personalRow.locator('.vault-field-opt:has(input[value="field:recovery_code"]) .vault-field-val')).toHaveCount(0);
        // Item without folder omits .vault-result-folder.
        const usRow = panel.locator('.vault-result[data-vault-item-id="bw-sso-us"]');
        await usRow.locator('.vault-result-head').click();
        await (0, fixtures_js_1.expect)(usRow.locator('.vault-result-folder')).toHaveCount(0);
        // Expand work account: XSS string renders literally as textContent, never HTML.
        const workRow = panel.locator('.vault-result[data-vault-item-id="bw-google-work"]');
        await workRow.locator('.vault-result-head').click();
        await (0, fixtures_js_1.expect)(workRow.locator('.vault-field-opt:has(input[value="field:xss_field"]) .vault-field-val')).toHaveText('<img src=x onerror=window.__vaultPickerXss=1>');
        (0, fixtures_js_1.expect)(await page.evaluate(() => window.__vaultPickerXss ?? 0)).toBe(0);
        (0, fixtures_js_1.expect)(await workRow.locator('img').count()).toBe(0);
        // Attach posts NO username, folder, or previewFields.
        await workRow.locator('.vault-pick-btn').click();
        await fixtures_js_1.expect.poll(() => postedAttachBody).not.toBeNull();
        (0, fixtures_js_1.expect)(JSON.stringify(postedAttachBody)).not.toContain('jonathan.yarwood');
        (0, fixtures_js_1.expect)(JSON.stringify(postedAttachBody)).not.toContain('engineering-platform-prod');
        // Layout check at 390x844 and 320x568 with long email + host and expanded folder/preview values: zero overflow and 44 px targets.
        for (const vp of [PHONE_VIEWPORT, { width: 320, height: 568 }]) {
            await page.setViewportSize(vp);
            await page.evaluate(() => window.dispatchEvent(new Event('resize')));
            if (await workRow.locator('.vault-result-body').isHidden())
                await workRow.locator('.vault-result-head').click();
            const layout = await page.evaluate(() => {
                const p = document.querySelector('.vault-panel');
                const head = p.querySelector('.vault-result[data-vault-item-id="bw-google-work"] .vault-result-head');
                return {
                    docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
                    panelOverflow: p.scrollWidth - p.clientWidth,
                    headHeight: Math.round(head.getBoundingClientRect().height),
                };
            });
            (0, fixtures_js_1.expect)(layout.docOverflow, `${vp.width}px doc overflow`).toBeLessThanOrEqual(1);
            (0, fixtures_js_1.expect)(layout.panelOverflow, `${vp.width}px panel overflow`).toBeLessThanOrEqual(1);
            (0, fixtures_js_1.expect)(layout.headHeight, `${vp.width}px row height >= 44`).toBeGreaterThanOrEqual(44);
        }
        // F9: failed search clears previous results so old items cannot be attached.
        await page.setViewportSize(DESKTOP_VIEWPORT);
        await page.evaluate(() => window.dispatchEvent(new Event('resize')));
        searchBehavior = 'fail';
        await panel.locator('.vault-find-btn').click();
        await (0, fixtures_js_1.expect)(panel.locator('.vault-picker-status')).toContainText('bridge down');
        await (0, fixtures_js_1.expect)(panel.locator('.vault-result')).toHaveCount(0);
        // N1 + F9: Find and Enter are blocked while a search is in flight (no 429 clash); lock mid-search clears & re-enables Find after unlock; late reply to older search is dropped.
        searchBehavior = 'hold-then-new';
        const postsBefore = searchPosts;
        await panel.locator('.vault-search-input').fill('older');
        await panel.locator('.vault-find-btn').click();
        const firstRoute = await heldFirst.received;
        await (0, fixtures_js_1.expect)(panel.locator('.vault-find-btn')).toBeDisabled();
        await (0, fixtures_js_1.expect)(panel.locator('.vault-find-btn')).toHaveText('Finding…');
        await panel.locator('.vault-search-input').press('Enter');
        await page.waitForTimeout(50);
        (0, fixtures_js_1.expect)(searchPosts).toBe(postsBefore + 1);
        // Lock mid-search clears state and drops the in-flight search; unlocking restores Find cleanly.
        listenerState = { ...listenerState, state: 'locked' };
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await (0, fixtures_js_1.expect)(panel.locator('.vault-result')).toHaveCount(0);
        listenerState = { ...listenerState, state: 'ready' };
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await (0, fixtures_js_1.expect)(panel.locator('.vault-find-btn')).toBeEnabled();
        await (0, fixtures_js_1.expect)(panel.locator('.vault-find-btn')).toHaveText('Find');
        // Run a newer search while the pre-lock route is still unfulfilled (hub finished slot); late reply from pre-lock search is dropped.
        heldActive = false;
        await panel.locator('.vault-search-input').fill('newer');
        await panel.locator('.vault-find-btn').click();
        await (0, fixtures_js_1.expect)(panel.locator('.vault-result[data-vault-item-id="bw-newer"]')).toBeVisible();
        await firstRoute.fulfill({ json: { results: [{ id: 'bw-stale-old', name: 'Stale Old', kind: 'login', uris: [], fields: ['password'], username: 'old@example.com' }], truncated: false } });
        await page.waitForTimeout(80);
        await (0, fixtures_js_1.expect)(panel.locator('.vault-result[data-vault-item-id="bw-newer"]')).toBeVisible();
        await (0, fixtures_js_1.expect)(panel.locator('.vault-result[data-vault-item-id="bw-stale-old"]')).toHaveCount(0);
        // Reset mid-search (closing & reopening panel) also re-enables Find cleanly.
        holdCall = 0;
        const heldReset = (0, fixtures_js_1.heldRoute)();
        await page.unroute(`${fleet.self.base}/api/vault/items/search`);
        await page.route(`${fleet.self.base}/api/vault/items/search`, route => heldReset.hold(route));
        await panel.locator('.vault-find-btn').click();
        const resetRoute = await heldReset.received;
        await (0, fixtures_js_1.expect)(panel.locator('.vault-find-btn')).toBeDisabled();
        await panel.locator('[data-vault-action="close"]').click();
        await page.locator('#btnComposerVault').click();
        await (0, fixtures_js_1.expect)(panel.locator('.vault-find-btn')).toBeEnabled();
        await resetRoute.fulfill({ json: { results: [{ id: 'bw-after-reset', name: 'Stale Reset', kind: 'login', uris: [], fields: ['password'] }], truncated: false } });
        await page.waitForTimeout(60);
        await (0, fixtures_js_1.expect)(panel.locator('.vault-result')).toHaveCount(0);
        // F9: locking clears usernames and preview values from screen immediately.
        await page.unroute(`${fleet.self.base}/api/vault/items/search`);
        await page.route(`${fleet.self.base}/api/vault/items/search`, route => route.fulfill({ json: { results: richItems, truncated: false } }));
        await panel.locator('.vault-find-btn').click();
        await (0, fixtures_js_1.expect)(panel.locator('.vault-result')).toHaveCount(richItems.length);
        listenerState = { ...listenerState, state: 'locked' };
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await (0, fixtures_js_1.expect)(panel.locator('.vault-result')).toHaveCount(0);
    });
});
