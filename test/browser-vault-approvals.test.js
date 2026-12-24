// Generated test/tool from test/browser-vault-approvals.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const browser_vm_js_1 = require("./browser-vm.js");
const test = require("node:test");
const assert = require("node:assert/strict");
const { decodeVaultOverview, decodeVaultAttachment, canAttach, isAttachableHarness, matchPairedDevice, defaultCheckedVaultFields, vaultAllowSessionTarget, vaultCardsHtml, vaultPanelHtml, vaultOtherAttachmentsHtml, vaultListenerText, vaultRequestSession, } = (0, browser_vm_js_1.loadBrowser)({ atob });
const NOW = Date.parse('2026-10-19T00:00:00Z');
const wire = {
    listener: { state: 'ready', account: 'me@example.com', stale: false },
    pending: [
        { id: 'r1', device: { name: 'desktop' }, item: 'fleet-sudo-desktop', fields: ['password'], reason: '<img src=x onerror=alert(1)>',
            session: { ref: 'desktop/01a0a845', name: 'Htpc <b>provision</b>', host: 'desktop' }, expiresAt: NOW + 95_000 },
        { id: '', item: 'dropped' }, null,
    ],
    grants: [{ id: 'g1', device: { name: 'desktop' }, item: 'github.com', fields: ['username', 'password'], sessionRef: 'desktop/01a0a845', expiresAt: NOW + 600_000 }],
    recent: [],
};
const options = { now: NOW, busy: new Set(), notice: '' };
test('the overview keeps usable requests and grants and drops malformed rows', () => {
    const view = decodeVaultOverview(wire);
    assert.deepEqual(view.pending.map(request => request.id), ['r1']);
    assert.equal(view.pending[0].sessionHost, 'desktop');
    assert.deepEqual(view.grants.map(grant => [grant.id, grant.sessionRef]), [['g1', 'desktop/01a0a845']]);
    assert.equal(decodeVaultOverview({ ...wire, listener: { state: 'open' } }).listener, null);
    assert.throws(() => decodeVaultOverview({ pending: [] }), /Invalid vault response/);
});
test('a request resolves to its session only on the host its ref names', () => {
    const [request] = decodeVaultOverview(wire).pending;
    const ompRoute = '~sk1_' + Buffer.from(JSON.stringify(['omp', '2026-09-05T09-07-03-291Z_01a0a846-cc06-772e-9e2c-51ae78b25cf6'])).toString('base64url');
    const sessions = [
        { id: '01a0a845-cc06-772e-9e2c-51ae78b25cf6', host: 'h-framework', hostLabel: 'framework' },
        { id: '01a0a845-cc06-772e-9e2c-51ae78b25cf6', host: 'h-desktop', hostLabel: 'desktop' },
        { id: '01a0a999-0000-0000-0000-000000000000', host: 'h-desktop', hostLabel: 'desktop' },
        { id: ompRoute, host: 'h-desktop', hostLabel: 'desktop' },
    ];
    assert.equal(vaultRequestSession(request, sessions)?.host, 'h-desktop');
    assert.equal(vaultRequestSession(request, sessions.slice(0, 1)), null);
    assert.equal(vaultRequestSession({ ...request, sessionRef: '' }, sessions), null);
    // Mixed versions: old/current browser ignores overview.attachments and resolves full native-id refs from a new CLI.
    assert.equal(decodeVaultOverview({ ...wire, attachments: [{ id: 'a1' }] }).pending.length, 1);
    assert.equal(vaultRequestSession({ sessionRef: 'desktop/01a0a845-cc06-772e-9e2c-51ae78b25cf6', sessionHost: 'desktop' }, sessions)?.host, 'h-desktop');
    assert.equal(vaultRequestSession({ sessionRef: 'desktop/2026-09-05T09-07-03-291Z_01a0a846-cc06-772e-9e2c-51ae78b25cf6', sessionHost: 'desktop' }, sessions)?.id, ompRoute);
});
test('in-session cards omit the session line; panel cards link to it; claims render inert', () => {
    const view = decodeVaultOverview(wire);
    const card = vaultCardsHtml(view.pending, { ...options, inSession: true });
    assert.ok(!card.includes('data-vault-open'));
    assert.ok(!card.includes('<img'));
    assert.match(card, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.match(card, /in 1m 35s/);
    const panel = vaultPanelHtml(view, options);
    assert.match(panel, /data-vault-open="r1"/);
    assert.ok(!panel.includes('<b>'), 'session name markup is escaped');
    assert.match(panel, /data-vault-revoke="g1"/);
    assert.match(panel, /Vault ready \(me@example.com\)/);
});
test('an in-flight decision disables only that request', () => {
    const html = vaultCardsHtml(decodeVaultOverview(wire).pending, { ...options, busy: new Set(['r1']), inSession: true });
    assert.equal((html.match(/data-vault-decision="[a-z-]+" disabled/g) || []).length, 3);
});
test('a create card names the folder and offers no window', () => {
    const [request] = decodeVaultOverview({ ...wire, pending: [{ ...wire.pending[0], action: 'create', item: 'grafana', folder: '<i>agent-created</i>', fields: ['password', 'uri'] }] }).pending;
    const html = vaultCardsHtml([request], { ...options, inSession: true });
    assert.match(html, /Create grafana/);
    assert.match(html, /&lt;i&gt;agent-created&lt;\/i&gt;/);
    assert.ok(!html.includes('approve-window'));
});
test('the listener line says why an approval would not release anything', () => {
    assert.match(vaultListenerText(null), /offline.*Approvals.*attached items.*release credentials/i);
    assert.match(vaultListenerText({ state: 'ready', account: '', stale: true }), /offline.*Approvals/i);
    assert.match(vaultListenerText({ state: 'locked', account: '', stale: false }), /locked/);
    assert.equal(vaultListenerText({ state: 'ready', account: 'me@example.com', stale: false }), 'Vault ready (me@example.com)');
});
test('cards show origin, match badge, policy name, and hide timed approval when allowWindow is false', () => {
    const policyWire = {
        ...wire,
        pending: [
            {
                id: 'r-match',
                device: { name: 'cu-sandbox-proxy', fingerprint: 'cc'.repeat(32) },
                action: 'release',
                itemId: 'bw-1',
                item: 'Acme Portal',
                folder: 'cu-sandbox',
                fields: ['username', 'password'],
                origin: 'https://portal.acme.com',
                topOrigin: 'https://www.acme.com',
                originMatch: 'match',
                allowWindow: false,
                policyName: 'cu-sandbox<script>',
                policyResult: 'allowed',
                reason: 'sign in',
                session: null,
                expiresAt: NOW + 90_000,
            },
            {
                id: 'r-mismatch',
                device: { name: 'desktop', fingerprint: 'ab'.repeat(32) },
                action: 'release',
                item: 'Other',
                fields: ['password'],
                origin: 'https://evil.example',
                topOrigin: 'https://evil.example',
                originMatch: 'mismatch',
                allowWindow: true,
                policyName: null,
                expiresAt: NOW + 90_000,
            },
            {
                id: 'r-legacy',
                device: { name: 'desktop' },
                item: 'Legacy Item',
                fields: ['password'],
                expiresAt: NOW + 90_000,
            },
        ],
    };
    const view = decodeVaultOverview(policyWire);
    assert.equal(view.pending.length, 3);
    assert.equal(view.pending[0].allowWindow, false);
    assert.equal(view.pending[0].origin, 'https://portal.acme.com');
    assert.equal(view.pending[0].topOrigin, 'https://www.acme.com');
    assert.equal(view.pending[0].originMatch, 'match');
    assert.equal(view.pending[0].policyName, 'cu-sandbox<script>');
    assert.equal(view.pending[1].allowWindow, true);
    assert.equal(view.pending[1].originMatch, 'mismatch');
    assert.equal(view.pending[2].allowWindow, true);
    assert.equal(view.pending[2].originMatch, 'no-origin');
    const restrictedHtml = vaultCardsHtml([view.pending[0]], { ...options, inSession: false });
    assert.match(restrictedHtml, /https:\/\/portal\.acme\.com/);
    assert.match(restrictedHtml, /<dt>Top page<\/dt><dd class="vault-origin vault-top-origin">https:\/\/www\.acme\.com<\/dd>/);
    assert.match(restrictedHtml, /data-vault-origin-match="match">exact match/);
    assert.match(restrictedHtml, /cu-sandbox&lt;script&gt;/);
    assert.ok(!restrictedHtml.includes('<script>'));
    assert.ok(!restrictedHtml.includes('approve-window'), 'window button must be hidden when allowWindow is false');
    const mismatchHtml = vaultCardsHtml([view.pending[1]], { ...options, inSession: false });
    assert.match(mismatchHtml, /https:\/\/evil\.example/);
    assert.ok(!mismatchHtml.includes('vault-top-origin'), 'Top page row stays hidden when topOrigin equals origin');
    assert.match(mismatchHtml, /data-vault-origin-match="mismatch">mismatch/);
    assert.ok(mismatchHtml.includes('approve-window'));
    const legacyHtml = vaultCardsHtml([view.pending[2]], { ...options, inSession: false });
    assert.match(legacyHtml, /data-vault-origin-match="no-origin">no origin/);
    assert.ok(!legacyHtml.includes('data-vault-policy'));
    assert.ok(legacyHtml.includes('approve-window'));
    // Old cached JS contract decoding a new server payload: additive fields must still yield a renderable card.
    const legacyDecode = (value) => value.pending.flatMap(entry => {
        if (!entry || typeof entry.id !== 'string' || !entry.id || typeof entry.expiresAt !== 'number' || !Number.isFinite(entry.expiresAt))
            return [];
        const device = entry.device && typeof entry.device === 'object' ? entry.device : {};
        const session = entry.session && typeof entry.session === 'object' ? entry.session : {};
        return [{
                id: entry.id,
                device: typeof device.name === 'string' ? device.name : '',
                action: entry.action === 'create' ? 'create' : 'release',
                item: typeof entry.item === 'string' ? entry.item : '',
                folder: typeof entry.folder === 'string' ? entry.folder : '',
                fields: Array.isArray(entry.fields) ? entry.fields.filter((f) => typeof f === 'string') : [],
                reason: typeof entry.reason === 'string' ? entry.reason : '',
                sessionName: typeof session.name === 'string' ? session.name : '',
                sessionRef: typeof session.ref === 'string' ? session.ref : '',
                sessionHost: typeof session.host === 'string' ? session.host : '',
                expiresAt: entry.expiresAt,
            }];
    });
    const legacyDecoded = legacyDecode(policyWire);
    assert.equal(legacyDecoded.length, 3);
    assert.equal(legacyDecoded[0].id, 'r-match');
    assert.equal(legacyDecoded[0].item, 'Acme Portal');
    assert.deepEqual(legacyDecoded[0].fields, ['username', 'password']);
});
test('attachments, paired devices, canAttach gates, field defaults, and short ref display', () => {
    const plain = (value) => JSON.parse(JSON.stringify(value));
    const device = { name: 'desktop', fingerprint: 'ab'.repeat(32) };
    const att = {
        id: 'att-1', hostId: 'h-desktop', sessionId: '2026-11-21T02-49-15-846Z_01a1fc02-0f45-76a5-a102-3240a8883b41',
        sessionName: 'Deploy <b>job</b>', device, itemId: 'bw-1', item: 'github <img src=x>', fields: ['password'],
        createdAt: NOW - 3600_000, expiresAt: NOW + 7_200_000, uses: 3, lastUsedAt: NOW - 60_000,
    };
    const decoded = decodeVaultOverview({
        ...wire,
        listener: { state: 'ready', account: 'me@example.com', stale: false, devices: [device, { name: '', fingerprint: 'bad' }] },
        attachments: [att, { id: 'bad', item: 'missing-fields' }],
    });
    assert.deepEqual(plain(decoded.listener?.devices), [device]);
    assert.equal(decoded.attachments.length, 1);
    assert.equal(decoded.attachments[0].item, 'github <img src=x>');
    assert.equal(decodeVaultAttachment({ ...att, expiresAt: null })?.expiresAt, null);
    assert.equal(decodeVaultAttachment({ ...att, fields: [] }), null);
    // Old server omits devices and attachments: defaults to empty arrays.
    const oldServer = decodeVaultOverview(wire);
    assert.deepEqual(plain(oldServer.listener?.devices), []);
    assert.deepEqual(plain(oldServer.attachments), []);
    // canAttach single gate
    const listener = decoded.listener;
    assert.equal(canAttach({ id: 's1', harnessId: 'pi', isActive: true }, null), false);
    assert.equal(canAttach({ id: 's1', harnessId: 'pi', isActive: true }, listener), true);
    assert.equal(canAttach({ id: 's1', harnessId: 'omp', isActive: false, hibernation: { at: NOW } }, listener), true);
    assert.equal(canAttach({ id: 's1', harnessId: 'agy', isActive: false, capabilities: { resume: true } }, listener), true);
    assert.equal(canAttach({ id: 's1', harnessId: 'pi', isActive: false, capabilities: { resume: false } }, listener), false);
    assert.equal(canAttach({ id: 's1', harnessId: 'pi', isActive: true, private: true }, listener), false);
    assert.equal(canAttach({ id: 's1', harnessId: 'prime', isActive: true }, listener), false);
    assert.equal(canAttach({ id: 's1', harnessId: 'bot', isActive: true }, listener), false);
    assert.equal(isAttachableHarness('omp'), true);
    assert.equal(isAttachableHarness('prime'), false);
    // matchPairedDevice unique case-insensitive match
    const devs = [device, { name: 'beelink', fingerprint: 'cd'.repeat(32) }];
    assert.equal(matchPairedDevice({ name: 'Desktop', label: 'Desktop' }, devs)?.fingerprint, device.fingerprint);
    assert.equal(matchPairedDevice({ name: 'desktop', label: 'beelink' }, devs), null);
    assert.equal(matchPairedDevice({ name: 'unknown', label: 'other' }, devs), null);
    // defaultCheckedVaultFields
    assert.deepEqual(plain(defaultCheckedVaultFields(['username', 'password', 'uri', 'totp', 'notes', 'field:token'])), ['username', 'password', 'uri', 'field:token']);
    assert.deepEqual(plain(defaultCheckedVaultFields(['notes'])), ['notes']);
    assert.deepEqual(plain(defaultCheckedVaultFields(['totp', 'notes'])), ['notes']);
    assert.deepEqual(plain(defaultCheckedVaultFields(['totp'])), []);
    // Short ref display on full native-id cards & grants + escaped "This session" & "Other sessions"
    const fullRef = 'desktop/2026-11-21T02-49-15-846Z_01a1fc02-0f45-76a5-a102-3240a8883b41';
    const longView = decodeVaultOverview({
        ...wire,
        pending: [{ ...wire.pending[0], session: { ref: fullRef, name: '', host: 'desktop' } }],
        grants: [{ ...wire.grants[0], sessionRef: fullRef }],
    });
    const panelFull = vaultPanelHtml(longView, { ...options, canAttach: true, sessionAttachments: decoded.attachments });
    assert.match(panelFull, /desktop\/01a1fc02/);
    assert.ok(!panelFull.includes('3240a8883b41'), 'full UUID is shortened in panel display');
    assert.match(panelFull, /github &lt;img src=x&gt;/);
    assert.ok(!panelFull.includes('<img'), 'attachment item name is escaped');
    assert.match(panelFull, /used 3×/);
    assert.match(panelFull, /2h left/);
    assert.match(panelFull, /data-vault-remove="att-1"/);
    const oldHostPanel = vaultPanelHtml(decoded, { ...options, canAttach: true, updateHost: 'desktop' });
    assert.match(oldHostPanel, /Update pi-dish on desktop to attach credentials/);
    const noAttachPanel = vaultPanelHtml(decoded, { ...options, canAttach: false, sessionAttachments: decoded.attachments });
    assert.ok(!noAttachPanel.includes('This session'), 'This session hidden when canAttach is false');
    const otherHtml = vaultOtherAttachmentsHtml(decoded.attachments, { now: NOW, busy: new Set(), collapsible: true, open: false });
    assert.match(otherHtml, /Other sessions \(1\)/);
    assert.match(otherHtml, /Deploy &lt;b&gt;job&lt;\/b&gt;/);
});
test('vaultAllowSessionTarget and card button enforce full native id, itemId, allowWindow, origin, canAttach, and host capabilities', () => {
    const piFull = '01a0a845-cc06-772e-9e2c-51ae78b25cf6';
    const ompNative = '2026-09-05T09-07-03-291Z_01a0a846-cc06-772e-9e2c-51ae78b25cf6';
    const ompRoute = '~sk1_' + Buffer.from(JSON.stringify(['omp', ompNative])).toString('base64url');
    const primeRoute = '~sk1_' + Buffer.from(JSON.stringify(['prime', piFull])).toString('base64url');
    const listener = { state: 'ready', account: 'op@example.com', stale: false, devices: [] };
    const sessions = [
        { id: piFull, host: 'h-desktop', hostLabel: 'desktop', harnessId: 'pi', isActive: true, name: 'Deploy\nProd' },
        { id: ompRoute, host: 'h-peer', hostLabel: 'tycho', harnessId: 'omp', isActive: true, name: 'OMP Worker' },
        { id: '01a0a847-cc06-772e-9e2c-51ae78b25cf6', host: 'h-desktop', hostLabel: 'desktop', harnessId: 'pi', isActive: true, private: true },
        { id: primeRoute, host: 'h-prime', hostLabel: 'primebox', harnessId: 'prime', isActive: true },
    ];
    const hostOf = (s) => s.host || 'h-desktop';
    const allCapable = () => true;
    const decoded = decodeVaultOverview({
        ...wire,
        pending: [
            { id: 'r-pi', device: { name: 'desktop' }, itemId: 'bw-1', item: 'github', fields: ['password'], session: { ref: `desktop/${piFull}`, host: 'desktop' }, expiresAt: NOW + 60_000 },
            { id: 'r-omp', device: { name: 'tycho' }, itemId: 'bw-2', item: 'registry', fields: ['password'], session: { ref: `tycho/${ompNative}`, host: 'tycho' }, expiresAt: NOW + 60_000 },
            { id: 'r-short', device: { name: 'desktop' }, itemId: 'bw-1', item: 'github', fields: ['password'], session: { ref: 'desktop/01a0a845', host: 'desktop' }, expiresAt: NOW + 60_000 },
            { id: 'r-tail', device: { name: 'tycho' }, itemId: 'bw-2', item: 'registry', fields: ['password'], session: { ref: 'tycho/01a0a846-cc06-772e-9e2c-51ae78b25cf6', host: 'tycho' }, expiresAt: NOW + 60_000 },
            { id: 'r-noitem', device: { name: 'desktop' }, item: 'github', fields: ['password'], session: { ref: `desktop/${piFull}`, host: 'desktop' }, expiresAt: NOW + 60_000 },
            { id: 'r-nowin', device: { name: 'desktop' }, itemId: 'bw-1', item: 'github', fields: ['password'], allowWindow: false, session: { ref: `desktop/${piFull}`, host: 'desktop' }, expiresAt: NOW + 60_000 },
            { id: 'r-create', device: { name: 'desktop' }, action: 'create', itemId: 'bw-1', item: 'github', folder: 'dev', fields: ['password'], session: { ref: `desktop/${piFull}`, host: 'desktop' }, expiresAt: NOW + 60_000 },
            { id: 'r-mis', device: { name: 'desktop' }, itemId: 'bw-1', item: 'github', fields: ['password'], origin: 'https://evil.example', originMatch: 'mismatch', session: { ref: `desktop/${piFull}`, host: 'desktop' }, expiresAt: NOW + 60_000 },
            { id: 'r-priv', device: { name: 'desktop' }, itemId: 'bw-1', item: 'github', fields: ['password'], session: { ref: 'desktop/01a0a847-cc06-772e-9e2c-51ae78b25cf6', host: 'desktop' }, expiresAt: NOW + 60_000 },
            { id: 'r-prime', device: { name: 'primebox' }, itemId: 'bw-1', item: 'github', fields: ['password'], session: { ref: `primebox/${piFull}`, host: 'primebox' }, expiresAt: NOW + 60_000 },
        ],
    });
    const byId = new Map(decoded.pending.map(r => [r.id, r]));
    assert.equal(byId.get('r-pi').itemId, 'bw-1');
    assert.equal(byId.get('r-noitem').itemId, '');
    assert.deepEqual(JSON.parse(JSON.stringify(vaultAllowSessionTarget(byId.get('r-pi'), sessions, listener, hostOf, allCapable))), { hostId: 'h-desktop', sessionId: piFull, sessionName: 'Deploy Prod' });
    assert.deepEqual(JSON.parse(JSON.stringify(vaultAllowSessionTarget(byId.get('r-omp'), sessions, listener, hostOf, allCapable))), { hostId: 'h-peer', sessionId: ompRoute, sessionName: 'OMP Worker' });
    for (const denied of ['r-short', 'r-tail', 'r-noitem', 'r-nowin', 'r-create', 'r-mis', 'r-priv', 'r-prime']) {
        assert.equal(vaultAllowSessionTarget(byId.get(denied), sessions, listener, hostOf, allCapable), null, denied);
    }
    assert.equal(vaultAllowSessionTarget(byId.get('r-pi'), sessions, null, hostOf, allCapable), null, 'null listener');
    assert.equal(vaultAllowSessionTarget(byId.get('r-omp'), sessions, listener, hostOf, h => h !== 'h-peer'), null, 'old peer host');
    assert.equal(vaultAllowSessionTarget(byId.get('r-pi'), sessions, listener, hostOf, h => h !== null), null, 'old hub');
    const html = vaultCardsHtml([byId.get('r-pi'), byId.get('r-short')], { ...options, inSession: true, allowSessionIds: new Set(['r-pi']) });
    assert.equal((html.match(/data-vault-decision="approve-session"/g) || []).length, 1);
    assert.match(html, /Allow for this session \(24 h\)/);
    const busyHtml = vaultCardsHtml([byId.get('r-pi')], { ...options, busy: new Set(['r-pi']), inSession: true, allowSessionIds: new Set(['r-pi']) });
    assert.equal((busyHtml.match(/data-vault-decision="[a-z-]+" disabled/g) || []).length, 4);
});
