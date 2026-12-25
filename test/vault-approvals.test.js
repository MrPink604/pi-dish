// Generated test/tool from test/vault-approvals.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * Vault approvals (lib/vault-approvals.js): the request lifecycle the
 * listener polls, time-boxed grants, input validation, and the loopback
 * bridge's admission rules against a real server — including that the fleet
 * proxy can never carry a request into a peer's bridge, even when the peer is
 * reached over loopback and the caller holds the token.
 *
 * HOME points at a temp dir so ~/.pi/dish/{vault/bridge.token,settings.json} are per-run state.
 *
 * Run with: npm test
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test_types_js_1 = require("./test-types.js");
const vault_approvals_1 = require("../lib/vault-approvals");
const vault_attachments_1 = require("../lib/vault-attachments");
const vault_search_1 = require("../lib/vault-search");
const sessionKey = require("../lib/session-key");
const originalHome = process.env.HOME;
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-vault-'));
process.env.HOME = tmpHome;
process.env.PORT = '0';
const T0 = Date.parse('2026-10-19T00:00:00Z');
const device = { name: 'desktop', fingerprint: 'ab'.repeat(32) };
const restrictedDevice = { name: 'cu-sandbox-proxy', fingerprint: 'cc'.repeat(32) };
const session = { ref: 'desktop/01a0a845', name: 'Htpc provision', host: 'desktop' };
function vault(options = {}) {
    const clock = { now: T0 };
    const notified = [];
    const stateDir = options.stateDir ?? fs.mkdtempSync(path.join(tmpHome, 'case-'));
    const policyPath = path.join(stateDir, 'vault', vault_approvals_1.VAULT_POLICY_FILE);
    const enrolledPath = path.join(stateDir, 'vault', vault_approvals_1.VAULT_ENROLLED_FILE);
    const attachmentsPath = path.join(stateDir, 'vault', vault_approvals_1.VAULT_ATTACHMENTS_FILE);
    const auditPath = path.join(stateDir, vault_approvals_1.VAULT_AUDIT_FILE);
    const writePolicy = (data) => {
        fs.mkdirSync(path.dirname(policyPath), { recursive: true, mode: 0o700 });
        fs.writeFileSync(policyPath, typeof data === 'string' ? data : JSON.stringify(data, null, 2));
    };
    if (options.rawPolicyText !== undefined)
        writePolicy(options.rawPolicyText);
    else if (options.policy !== undefined)
        writePolicy(options.policy);
    const instance = (0, vault_approvals_1.createVaultApprovals)({
        notify: request => notified.push(request),
        now: () => clock.now,
        policyFile: () => policyPath,
        enrolledFile: () => enrolledPath,
        attachmentsFile: () => attachmentsPath,
        auditFile: () => auditPath,
        auditMaxBytes: options.auditMaxBytes,
        isPrivateSession: options.isPrivateSession,
        searchItems: options.searchItems,
        bridgeSearchPollMs: options.bridgeSearchPollMs,
        bridgeSearchTimeoutMs: options.bridgeSearchTimeoutMs,
    });
    return { instance, clock, notified, stateDir, policyPath, enrolledPath, attachmentsPath, auditPath, writePolicy };
}
let nextId = 0;
function create(instance, overrides = {}) {
    nextId += 1;
    return instance.createRequest({
        id: `request-${String(nextId).padStart(4, '0')}`, device, item: 'fleet-sudo-desktop', fields: ['password'],
        reason: 'install rocprofiler', session, expiresAt: T0 + 60_000, ...overrides,
    });
}
function created(instance, overrides = {}) {
    const result = create(instance, overrides);
    assert.ok(result.ok, result.ok ? '' : result.error);
    return result.value;
}
test('a request is pending until decided once; a second decision conflicts', () => {
    const { instance, notified } = vault();
    const approved = created(instance);
    assert.equal(approved.status, 'pending');
    assert.deepEqual(notified.map(request => request.id), [approved.id]);
    assert.deepEqual(instance.overview().pending.map(request => request.id), [approved.id]);
    const decision = instance.decide(approved.id, 'approve');
    assert.ok(decision.ok);
    assert.equal(decision.value.status, 'approved');
    assert.deepEqual(instance.decide(approved.id, 'deny'), { ok: false, status: 409, error: 'This request is already approved' });
    const denied = created(instance);
    assert.equal(instance.decide(denied.id, 'deny').ok, true);
    const overview = instance.overview();
    assert.deepEqual(overview.pending, []);
    assert.deepEqual(overview.recent.map(request => [request.id, request.status]).sort(), [[approved.id, 'approved'], [denied.id, 'denied']].sort());
    assert.deepEqual(instance.decide('request-none', 'approve'), { ok: false, status: 404, error: 'Unknown vault request' });
    assert.equal(instance.decide(denied.id, 'maybe').ok, false);
});
test('an undecided request expires at its deadline, and an abandoned one immediately', () => {
    const { instance, clock } = vault();
    const late = created(instance, { expiresAt: T0 + 5_000 });
    const abandoned = created(instance);
    clock.now = T0 + 5_000;
    assert.equal((0, test_types_js_1.record)(instance.requestStatus(late.id)).ok, true);
    assert.equal(late.status, 'expired');
    assert.equal(instance.decide(late.id, 'approve').ok, false);
    instance.abandon(abandoned.id);
    assert.equal(abandoned.status, 'expired');
});
test('a request cannot outlive the ten-minute cap', () => {
    const { instance } = vault();
    const request = created(instance, { expiresAt: T0 + 60 * 60_000 });
    assert.equal(request.expiresAt, T0 + 10 * 60_000);
});
test('a window approves the same device, item, fields and session for fifteen minutes only', () => {
    const { instance, clock, notified } = vault();
    const first = created(instance);
    const decision = instance.decide(first.id, 'approve-window');
    assert.ok(decision.ok);
    const [grant] = instance.overview().grants;
    assert.equal(grant.expiresAt, T0 + vault_approvals_1.GRANT_WINDOW_MS);
    const repeat = created(instance);
    assert.equal(repeat.status, 'approved');
    assert.equal(repeat.auto, true);
    assert.equal(repeat.grantId, grant.id);
    assert.equal(notified.length, 1, 'auto-approvals do not ring');
    assert.equal(created(instance, { fields: ['username', 'password'] }).status, 'pending');
    assert.equal(created(instance, { session: { ref: 'desktop/other' } }).status, 'pending');
    assert.equal(created(instance, { device: { name: 'framework', fingerprint: 'cd'.repeat(32) } }).status, 'pending');
    clock.now = T0 + vault_approvals_1.GRANT_WINDOW_MS;
    assert.deepEqual(instance.overview().grants, []);
    assert.equal(created(instance, { expiresAt: clock.now + 60_000 }).status, 'pending');
});
test('revoking a window makes the next identical request ask again', () => {
    const { instance } = vault();
    instance.decide(created(instance).id, 'approve-window');
    const [grant] = instance.overview().grants;
    assert.equal(instance.revokeGrant(grant.id).ok, true);
    assert.equal(instance.revokeGrant(grant.id).ok, false);
    assert.equal(created(instance).status, 'pending');
});
test('malformed requests are refused before anything is pending', () => {
    const { instance, notified } = vault();
    const status = (overrides) => {
        const result = create(instance, overrides);
        return result.ok ? 201 : result.status;
    };
    assert.equal(status({ fields: ['password', 'password'] }), 400);
    assert.equal(status({ fields: ['ssn'] }), 400);
    assert.equal(status({ fields: ['field:'] }), 400);
    assert.equal(status({ fields: ['field:a\nb'] }), 400);
    assert.equal(status({ fields: [] }), 400);
    assert.equal(status({ item: '  ' }), 400);
    assert.equal(status({ expiresAt: T0 }), 400);
    assert.equal(status({ device: { name: 'x', fingerprint: 'not-hex' } }), 400);
    assert.equal(status({ session: { name: 'no ref' } }), 400);
    assert.equal(status({ reason: 'x'.repeat(501) }), 400);
    assert.equal(status({ id: 'short' }), 400);
    const accepted = created(instance, { session: undefined, reason: undefined });
    assert.equal(accepted.session, null);
    assert.equal(instance.createRequest({ id: accepted.id, device, item: 'x', fields: ['password'], expiresAt: T0 + 1000 }).ok, false);
    assert.equal(notified.length, 1);
});
test('fields are reported in canonical order', () => {
    const { instance } = vault();
    assert.deepEqual(created(instance, { fields: ['totp', 'username', 'password'] }).fields, ['username', 'password', 'totp']);
    assert.deepEqual(created(instance, { fields: ['field:api key', 'notes', 'field:Token'] }).fields, ['notes', 'field:api key', 'field:Token']);
});
test('the listener reads as stale without a heartbeat for 45 seconds', () => {
    const { instance, clock } = vault();
    assert.equal(instance.overview().listener, null);
    assert.equal(instance.reportStatus({ state: 'unlocked' }).ok, false);
    assert.equal(instance.reportStatus({ state: 'ready', account: 'me@example.com', devices: [device] }).ok, true);
    assert.equal(instance.overview().listener?.stale, false);
    clock.now = T0 + vault_approvals_1.LISTENER_STALE_MS + 1;
    assert.equal(instance.overview().listener?.stale, true);
});
test('the notification names the claimed session, the device and the item', () => {
    const { instance } = vault();
    const payload = (0, vault_approvals_1.vaultPushPayload)(created(instance));
    assert.equal(payload.kind, 'vault');
    assert.equal(payload.body, 'Htpc provision on desktop wants fleet-sudo-desktop (password) — install rocprofiler');
    assert.equal(payload.tag, `vault:${payload.vaultRequestId}`);
    assert.equal((0, vault_approvals_1.vaultPushPayload)(created(instance, { session: null, reason: 'r'.repeat(400) })).body.length, 180);
    // topOrigin is validated and surfaced when it differs from origin (hidden when equal).
    const crossFrame = created(instance, {
        session: null,
        origin: 'https://auth.acme.example',
        topOrigin: 'https://www.acme.example',
        itemUris: ['https://auth.acme.example/login'],
        reason: 'sign in',
    });
    assert.equal(crossFrame.topOrigin, 'https://www.acme.example');
    assert.match((0, vault_approvals_1.vaultPushPayload)(crossFrame).body, /on https:\/\/auth\.acme\.example \(page https:\/\/www\.acme\.example\) \[origin matched\]/);
    const sameFrame = created(instance, {
        session: null,
        origin: 'https://auth.acme.example',
        topOrigin: 'https://auth.acme.example',
        itemUris: ['https://auth.acme.example/login'],
        reason: 'sign in',
    });
    assert.ok(!(0, vault_approvals_1.vaultPushPayload)(sameFrame).body.includes('(page '));
    assert.equal(create(instance, { topOrigin: 'https://bad.example/path' }).ok, false);
});
test('a create always asks: no window opens, and a release window never covers it', () => {
    const { instance, notified } = vault();
    instance.decide(created(instance, { item: 'grafana', fields: ['password', 'uri'] }).id, 'approve-window');
    const request = created(instance, { action: 'create', item: 'grafana', fields: ['password', 'uri'], folder: 'agent-created' });
    assert.equal(request.status, 'pending');
    assert.equal(notified.length, 2);
    assert.deepEqual(instance.decide(request.id, 'approve-window'), { ok: false, status: 400, error: 'A create is approved once; it opens no window' });
    assert.equal(request.status, 'pending');
    assert.equal((0, vault_approvals_1.vaultPushPayload)(request).body, 'Htpc provision on desktop wants to create grafana in agent-created (password, uri) — install rocprofiler');
    assert.equal(create(instance, { action: 'create' }).ok, false, 'a create names its folder');
    assert.equal(create(instance, { action: 'delete' }).ok, false);
});
test('the bridge refuses a peer that is not loopback even with the token', () => {
    const handlers = (0, vault_approvals_1.createVaultHandlers)(vault().instance, () => 'secret-token');
    const outcome = (remoteAddress, header) => {
        let status = 0;
        let passed = false;
        const req = { socket: { remoteAddress }, get: () => header };
        const res = { status(code) { status = code; return this; }, json() { return this; } };
        handlers.bridgeGate(req, res, () => { passed = true; });
        return passed ? 'next' : status;
    };
    assert.equal(outcome('127.0.0.1', 'secret-token'), 'next');
    assert.equal(outcome('::ffff:127.0.0.1', 'secret-token'), 'next');
    assert.equal(outcome('100.70.163.97', 'secret-token'), 403);
    assert.equal(outcome('127.0.0.1', 'wrong-token!'), 403);
    assert.equal(outcome('127.0.0.1', undefined), 403);
    // An empty or whitespace-only stored bridge token fails closed (never matches empty header).
    for (const emptyToken of ['', '   ', '\n']) {
        const emptyHandlers = (0, vault_approvals_1.createVaultHandlers)(vault().instance, () => emptyToken);
        let status = 0;
        let passed = false;
        const req = { socket: { remoteAddress: '127.0.0.1' }, get: () => '' };
        const res = { status(code) { status = code; return this; }, json() { return this; } };
        emptyHandlers.bridgeGate(req, res, () => { passed = true; });
        assert.equal(passed, false);
        assert.equal(status, 403);
    }
});
test('origin parsing and matching require exact https scheme, host, and port and reject wildcards and empty userinfo', () => {
    assert.deepEqual((0, vault_approvals_1.parseOrigin)('https://PORTAL.Acme.com:443'), { origin: 'https://portal.acme.com', https: true });
    assert.deepEqual((0, vault_approvals_1.parseOrigin)('https://portal.acme.com:8443'), { origin: 'https://portal.acme.com:8443', https: true });
    assert.deepEqual((0, vault_approvals_1.parseOrigin)('http://portal.acme.com'), { origin: 'http://portal.acme.com', https: false });
    for (const invalid of [
        'https://portal.acme.com/login',
        'https://portal.acme.com/',
        'https://portal.acme.com?a=1',
        'https://portal.acme.com#frag',
        'https://user:pass@portal.acme.com',
        'https://@portal.acme.com',
        'https://:@portal.acme.com',
        'https://*.acme.com',
        'https://%2a.acme.com',
        'javascript:alert(1)',
        'portal.acme.com',
        'https://portal.acme.com\\path',
    ]) {
        assert.equal((0, vault_approvals_1.parseOrigin)(invalid), null, invalid);
    }
    assert.equal((0, vault_approvals_1.httpsOriginOfUri)('https://portal.acme.com/login?next=/home'), 'https://portal.acme.com');
    assert.equal((0, vault_approvals_1.httpsOriginOfUri)('https://portal.acme.com/@alice/profile'), 'https://portal.acme.com');
    assert.equal((0, vault_approvals_1.httpsOriginOfUri)('https://portal.acme.com/search?q=*'), 'https://portal.acme.com');
    assert.equal((0, vault_approvals_1.httpsOriginOfUri)('https://portal.acme.com:8443/app'), 'https://portal.acme.com:8443');
    for (const badUri of [
        'http://portal.acme.com/login',
        'portal.acme.com',
        'https://user:pass@portal.acme.com/login',
        'https://@portal.acme.com/login',
        'https://:@portal.acme.com/login',
        'https://user:@portal.acme.com/login',
        'https://*.acme.com/login',
        'https://%2a.acme.com/login',
        'https://%2A.acme.com/login',
    ]) {
        assert.equal((0, vault_approvals_1.httpsOriginOfUri)(badUri), null, badUri);
    }
    const httpsOrigin = (0, vault_approvals_1.parseOrigin)('https://portal.acme.com');
    assert.equal((0, vault_approvals_1.evaluateOriginMatch)(httpsOrigin, ['https://other.example/a', 'https://portal.acme.com:443/login']), 'match');
    assert.equal((0, vault_approvals_1.evaluateOriginMatch)(httpsOrigin, ['https://sub.portal.acme.com/login']), 'mismatch');
    assert.equal((0, vault_approvals_1.evaluateOriginMatch)(httpsOrigin, ['https://*.acme.com/login']), 'mismatch');
    assert.equal((0, vault_approvals_1.evaluateOriginMatch)(httpsOrigin, ['https://@portal.acme.com/login']), 'mismatch');
    assert.equal((0, vault_approvals_1.evaluateOriginMatch)(httpsOrigin, ['https://portal.acme.com:8443/login']), 'mismatch');
    assert.equal((0, vault_approvals_1.evaluateOriginMatch)(httpsOrigin, ['http://portal.acme.com/login']), 'mismatch');
    assert.equal((0, vault_approvals_1.evaluateOriginMatch)(httpsOrigin, []), 'mismatch');
    assert.equal((0, vault_approvals_1.evaluateOriginMatch)(null, ['https://portal.acme.com/login']), 'no-origin');
});
test('per-device policy enforces allowFolder, allowedFields, allowCreate, and refuses before any push', () => {
    const { instance, notified, auditPath } = vault({
        policy: {
            devices: {
                // Uppercase hex key in config must match lowercase fingerprint on wire.
                [restrictedDevice.fingerprint.toUpperCase()]: {
                    name: 'cu-sandbox',
                    allowFolder: 'cu-sandbox',
                    allowedFields: ['username', 'password', 'totp', 'uri'],
                    allowCreate: false,
                    allowWindow: false,
                },
            },
        },
    });
    // Unlisted device behaves identically to today (old-listener request without folder/origin/itemUris).
    const unrestricted = created(instance, { device, fields: ['notes'] });
    assert.equal(unrestricted.allowWindow, true);
    assert.equal(unrestricted.policyName, null);
    assert.equal(unrestricted.originMatch, 'no-origin');
    assert.equal(notified.length, 1);
    // allowCreate: false refuses create before push.
    const refusedCreate = create(instance, {
        device: restrictedDevice, action: 'create', item: 'new-login', folder: 'cu-sandbox', fields: ['password'],
    });
    assert.equal(refusedCreate.ok, false);
    if (!refusedCreate.ok)
        assert.equal(refusedCreate.status, 403);
    // allowFolder refuses missing folder (old listener) and wrong folder before push.
    const refusedNoFolder = create(instance, { device: restrictedDevice, item: 'Acme', fields: ['password'] });
    assert.equal(refusedNoFolder.ok, false);
    if (!refusedNoFolder.ok)
        assert.equal(refusedNoFolder.status, 403);
    const refusedWrongFolder = create(instance, { device: restrictedDevice, item: 'Acme', folder: 'personal', fields: ['password'] });
    assert.equal(refusedWrongFolder.ok, false);
    if (!refusedWrongFolder.ok)
        assert.equal(refusedWrongFolder.status, 403);
    // allowedFields refuses notes and unlisted custom fields before push.
    const refusedField = create(instance, { device: restrictedDevice, item: 'Acme', folder: 'cu-sandbox', fields: ['password', 'notes'] });
    assert.equal(refusedField.ok, false);
    if (!refusedField.ok)
        assert.equal(refusedField.status, 403);
    const refusedCustom = create(instance, { device: restrictedDevice, item: 'Acme', folder: 'cu-sandbox', fields: ['field:api-key'] });
    assert.equal(refusedCustom.ok, false);
    if (!refusedCustom.ok)
        assert.equal(refusedCustom.status, 403);
    assert.equal(notified.length, 1, 'refused requests never trigger push');
    assert.equal(instance.overview().pending.length, 1, 'refused requests never become pending');
    // Matching folder + allowed fields succeeds and carries policy metadata.
    const allowed = created(instance, {
        device: restrictedDevice, itemId: 'item-uuid-1', item: 'Acme Portal', folder: 'cu-sandbox', fields: ['username', 'password'],
    });
    assert.equal(allowed.policyName, 'cu-sandbox');
    assert.equal(allowed.allowWindow, false);
    assert.equal(allowed.itemId, 'item-uuid-1');
    assert.equal(notified.length, 2);
    const refusedResults = (0, vault_approvals_1.readVaultAudit)(auditPath, { device: restrictedDevice.fingerprint, decision: 'refused' })
        .map(entry => entry.policyResult);
    assert.deepEqual(refusedResults.sort(), [
        'denied:create_not_allowed',
        'denied:field_not_allowed',
        'denied:field_not_allowed',
        'denied:folder_not_allowed',
        'denied:folder_not_allowed',
    ]);
});
test('requireOriginMatch refuses missing origin, non-https origin, missing item URIs, and mismatches before push', () => {
    const { instance, notified, auditPath } = vault({
        policy: {
            devices: {
                [restrictedDevice.fingerprint]: {
                    name: 'cu-fill',
                    allowFolder: 'cu-sandbox',
                    requireOriginMatch: true,
                    allowWindow: false,
                },
            },
        },
    });
    // Old listener (no origin) is refused before push.
    const noOrigin = create(instance, {
        device: restrictedDevice, item: 'Acme', folder: 'cu-sandbox', itemUris: ['https://portal.acme.com/login'],
    });
    assert.equal(noOrigin.ok, false);
    if (!noOrigin.ok)
        assert.equal(noOrigin.status, 403);
    // HTTP downgrade is refused before push.
    const httpOrigin = create(instance, {
        device: restrictedDevice, item: 'Acme', folder: 'cu-sandbox',
        origin: 'http://portal.acme.com', itemUris: ['http://portal.acme.com/login'],
    });
    assert.equal(httpOrigin.ok, false);
    if (!httpOrigin.ok)
        assert.equal(httpOrigin.status, 403);
    // Item with no stored URI is refused before push.
    const noUri = create(instance, {
        device: restrictedDevice, item: 'Acme', folder: 'cu-sandbox',
        origin: 'https://portal.acme.com', itemUris: [],
    });
    assert.equal(noUri.ok, false);
    if (!noUri.ok)
        assert.equal(noUri.status, 403);
    // Subdomain / port / host mismatch are refused before push.
    for (const itemUris of [
        ['https://evil.portal.acme.com/login'],
        ['https://portal.acme.com:8443/login'],
        ['https://other.example/login'],
        ['http://portal.acme.com/login'],
    ]) {
        const mismatch = create(instance, {
            device: restrictedDevice, item: 'Acme', folder: 'cu-sandbox', origin: 'https://portal.acme.com', itemUris,
        });
        assert.equal(mismatch.ok, false);
        if (!mismatch.ok)
            assert.equal(mismatch.status, 403);
    }
    // Malformed origin (contains path) is rejected with 400 before push.
    const badOrigin = create(instance, {
        device: restrictedDevice, item: 'Acme', folder: 'cu-sandbox',
        origin: 'https://portal.acme.com/login', itemUris: ['https://portal.acme.com/login'],
    });
    assert.equal(badOrigin.ok, false);
    if (!badOrigin.ok)
        assert.equal(badOrigin.status, 400);
    assert.equal(notified.length, 0, 'no refused request ever rings push');
    // Exact https match succeeds and annotates push payload.
    const matched = created(instance, {
        device: restrictedDevice,
        itemId: 'bw-acme-1',
        item: 'Acme Portal',
        folder: 'cu-sandbox',
        fields: ['username', 'password'],
        origin: 'https://PORTAL.Acme.com:443',
        itemUris: ['https://status.acme.com', 'https://portal.acme.com/signin?next=/home'],
        reason: 'sign in',
    });
    assert.equal(matched.origin, 'https://portal.acme.com');
    assert.equal(matched.originMatch, 'match');
    assert.equal(notified.length, 1);
    assert.match((0, vault_approvals_1.vaultPushPayload)(matched).body, /on https:\/\/portal\.acme\.com \[origin matched\]/);
    const auditReasons = (0, vault_approvals_1.readVaultAudit)(auditPath, { decision: 'refused' }).map(entry => entry.policyResult);
    assert.ok(auditReasons.includes('denied:origin_required'));
    assert.ok(auditReasons.includes('denied:origin_not_https'));
    assert.ok(auditReasons.includes('denied:item_has_no_uri'));
    assert.ok(auditReasons.includes('denied:origin_mismatch'));
});
test('allowWindow: false bypasses existing grants and refuses approve-window server-side', () => {
    const { instance, notified, writePolicy, auditPath } = vault();
    // First, open a 15-minute grant while the device is unrestricted.
    const initial = created(instance, { device: restrictedDevice, item: 'Acme Portal', fields: ['password'], folder: 'cu-sandbox' });
    assert.equal(instance.decide(initial.id, 'approve-window').ok, true);
    assert.equal(instance.overview().grants.length, 1);
    assert.equal(created(instance, { device: restrictedDevice, item: 'Acme Portal', fields: ['password'], folder: 'cu-sandbox' }).auto, true);
    // Also leave one pending request open before tightening the policy.
    const prePolicyPending = created(instance, { device: restrictedDevice, item: 'Other Item', fields: ['password'], folder: 'cu-sandbox' });
    assert.equal(prePolicyPending.allowWindow, true);
    // Tighten policy to disable windows for this device.
    writePolicy({
        devices: {
            [restrictedDevice.fingerprint]: { name: 'cu-no-window', allowFolder: 'cu-sandbox', allowWindow: false },
        },
    });
    // Live overview hides window on the already-pending request and decide() refuses approve-window server-side.
    const projected = instance.overview().pending.find(entry => entry.id === prePolicyPending.id);
    assert.equal(projected?.allowWindow, false);
    const preRefused = instance.decide(prePolicyPending.id, 'approve-window');
    assert.equal(preRefused.ok, false);
    if (!preRefused.ok)
        assert.equal(preRefused.status, 400);
    assert.equal(prePolicyPending.status, 'pending');
    // New request matching the earlier grant MUST bypass the grant and trigger a fresh push.
    const notifyBefore = notified.length;
    const fresh = created(instance, { device: restrictedDevice, item: 'Acme Portal', fields: ['password'], folder: 'cu-sandbox' });
    assert.equal(fresh.status, 'pending');
    assert.equal(fresh.auto, false);
    assert.equal(fresh.allowWindow, false);
    assert.equal(notified.length, notifyBefore + 1);
    const windowAttempt = instance.decide(fresh.id, 'approve-window');
    assert.equal(windowAttempt.ok, false);
    if (!windowAttempt.ok)
        assert.equal(windowAttempt.status, 400);
    assert.equal(fresh.status, 'pending');
    assert.equal(instance.decide(fresh.id, 'approve').ok, true);
    assert.equal(fresh.status, 'approved');
    assert.equal(instance.overview().grants.length, 1, 'no new grant created');
    const windowRefusals = (0, vault_approvals_1.readVaultAudit)(auditPath, { decision: 'window-refused' });
    assert.equal(windowRefusals.length, 2);
    assert.equal(windowRefusals[0].policyResult, 'denied:window_not_allowed');
});
test('folder policy compares exact names without trimming and enforces folderId when configured', () => {
    const exactName = vault({
        policy: {
            devices: {
                [restrictedDevice.fingerprint]: { name: 'exact-folder', allowFolder: 'cu-sandbox' },
            },
        },
    });
    // Untrimmed comparison: leading/trailing whitespace must NOT match 'cu-sandbox'.
    for (const wrong of [' cu-sandbox', 'cu-sandbox ', ' cu-sandbox ']) {
        const res = create(exactName.instance, { device: restrictedDevice, item: 'Acme', folder: wrong });
        assert.equal(res.ok, false, JSON.stringify(wrong));
        if (!res.ok)
            assert.equal(res.status, 403);
    }
    assert.equal(create(exactName.instance, { device: restrictedDevice, item: 'Acme', folder: 'cu-sandbox' }).ok, true);
    // When allowFolderId is set, enforcement matches folderId strictly and folder name is display-only.
    const byId = vault({
        policy: {
            devices: {
                [restrictedDevice.fingerprint]: {
                    name: 'folder-id-policy',
                    allowFolder: 'cu-sandbox',
                    allowFolderId: 'folder-uuid-1',
                },
            },
        },
    });
    const missingId = create(byId.instance, { device: restrictedDevice, item: 'Acme', folder: 'cu-sandbox' });
    assert.equal(missingId.ok, false);
    if (!missingId.ok)
        assert.equal(missingId.status, 403);
    const wrongId = create(byId.instance, { device: restrictedDevice, item: 'Acme', folder: 'cu-sandbox', folderId: 'folder-uuid-2' });
    assert.equal(wrongId.ok, false);
    if (!wrongId.ok)
        assert.equal(wrongId.status, 403);
    const okRenamedDisplay = created(byId.instance, {
        device: restrictedDevice, item: 'Acme', folder: 'Renamed Display Name', folderId: 'folder-uuid-1',
    });
    assert.equal(okRenamedDisplay.folderId, 'folder-uuid-1');
    assert.equal(okRenamedDisplay.folder, 'Renamed Display Name');
});
test('grants match itemId when carried and compare field arrays without comma collisions', () => {
    const { instance } = vault();
    // Two items sharing display name 'github.com' with different itemIds must never share a grant.
    const first = created(instance, { itemId: 'bw-id-1', item: 'github.com', fields: ['password'] });
    assert.equal(instance.decide(first.id, 'approve-window').ok, true);
    assert.equal(created(instance, { itemId: 'bw-id-1', item: 'github.com', fields: ['password'] }).auto, true);
    assert.equal(created(instance, { itemId: 'bw-id-2', item: 'github.com', fields: ['password'] }).status, 'pending');
    assert.equal(created(instance, { item: 'github.com', fields: ['password'] }).status, 'pending');
    // Legacy grant (itemId null) must not auto-approve a request carrying an itemId.
    const legacyFirst = created(instance, { item: 'legacy-only', fields: ['password'] });
    assert.equal(instance.decide(legacyFirst.id, 'approve-window').ok, true);
    assert.equal(created(instance, { item: 'legacy-only', fields: ['password'] }).auto, true);
    assert.equal(created(instance, { itemId: 'bw-id-9', item: 'legacy-only', fields: ['password'] }).status, 'pending');
    // Comma in custom field name must not collide with two separate custom fields.
    const commaGrantReq = created(instance, { item: 'custom-fields', fields: ['field:a,field:b'] });
    assert.equal(instance.decide(commaGrantReq.id, 'approve-window').ok, true);
    assert.equal(created(instance, { item: 'custom-fields', fields: ['field:a', 'field:b'] }).status, 'pending');
    assert.equal(created(instance, { item: 'custom-fields', fields: ['field:a,field:b'] }).auto, true);
});
test('approve and approve-window re-evaluate full policy; deny always succeeds even when policy is unreadable', () => {
    const { instance, writePolicy, policyPath, auditPath } = vault();
    const pendingFolder = created(instance, { device: restrictedDevice, item: 'Acme', folder: 'personal', folderId: 'f-personal', fields: ['password'] });
    const pendingFields = created(instance, { device: restrictedDevice, item: 'Acme', folder: 'cu-sandbox', folderId: 'f-cu', fields: ['notes'] });
    const pendingOrigin = created(instance, { device: restrictedDevice, item: 'Acme', folder: 'cu-sandbox', folderId: 'f-cu', fields: ['password'] });
    const pendingCreate = created(instance, { device: restrictedDevice, action: 'create', item: 'NewItem', folder: 'cu-sandbox', fields: ['password'] });
    const pendingToDeny = created(instance, { device: restrictedDevice, item: 'DenyMe', folder: 'personal', fields: ['password'] });
    // Tighten policy AFTER requests were already pending.
    writePolicy({
        devices: {
            [restrictedDevice.fingerprint]: {
                name: 'cu-tight',
                allowFolderId: 'f-cu',
                allowedFields: ['username', 'password'],
                allowCreate: false,
                requireOriginMatch: true,
                allowWindow: false,
            },
        },
    });
    for (const pending of [pendingFolder, pendingFields, pendingOrigin, pendingCreate]) {
        const res = instance.decide(pending.id, 'approve');
        assert.equal(res.ok, false, pending.id);
        if (!res.ok)
            assert.equal(res.status, 403);
        assert.equal(pending.status, 'pending');
    }
    const refusedDecisions = (0, vault_approvals_1.readVaultAudit)(auditPath, { device: restrictedDevice.fingerprint, decision: 'refused' })
        .map(entry => entry.policyResult);
    assert.deepEqual(refusedDecisions.sort(), [
        'denied:create_not_allowed',
        'denied:field_not_allowed',
        'denied:folder_not_allowed',
        'denied:origin_required',
    ]);
    // Now corrupt policies.json: approve fails closed for the enrolled device, while deny MUST still succeed.
    fs.writeFileSync(policyPath, '{ broken json');
    const approveBroken = instance.decide(pendingToDeny.id, 'approve');
    assert.equal(approveBroken.ok, false);
    if (!approveBroken.ok)
        assert.equal(approveBroken.status, 500);
    assert.equal(pendingToDeny.status, 'pending');
    const denyBroken = instance.decide(pendingToDeny.id, 'deny');
    assert.equal(denyBroken.ok, true);
    assert.equal(pendingToDeny.status, 'denied');
});
test('enrolled.json persists on valid load and fails closed on missing/corrupt policies without blocking never-enrolled devices', () => {
    // 1. Policy key validation requires exactly 64 hex characters (32-byte ids) and rejects typos/bad types.
    for (const bad of [
        '{ not valid json',
        '{}',
        JSON.stringify({ devices: { ['ab'.repeat(16)]: { allowWindow: false } } }), // 32 hex chars: too short
        JSON.stringify({ devices: { [`${'a'.repeat(63)}`]: { allowWindow: false } } }),
        JSON.stringify({ devices: { [`${'a'.repeat(65)}`]: { allowWindow: false } } }),
        JSON.stringify({ devices: { [device.fingerprint]: { allowFields: ['password'] } } }),
        JSON.stringify({ devices: { 'not-a-hex-fp': { allowWindow: false } } }),
        JSON.stringify({ devices: { [device.fingerprint]: { allowWindow: 'false' } } }),
    ]) {
        const { policyPath, enrolledPath, instance } = vault({ rawPolicyText: bad });
        assert.equal((0, vault_approvals_1.loadVaultPolicies)(policyPath, enrolledPath).ok, false, bad);
        // Never-enrolled device STILL keeps legacy path even when policies.json is malformed.
        assert.equal(create(instance, { device }).ok, true, `never-enrolled device keeps legacy path for ${bad}`);
    }
    // 2. Valid load atomically persists enrolled.json (0600) with case-normalised 64-hex fingerprints.
    const ctx = vault();
    // Give restrictedDevice a grant before enrolling it so we can verify grants are ignored when policy is lost.
    const preGrant = created(ctx.instance, { device: restrictedDevice, item: 'Acme', fields: ['password'], folder: 'cu-sandbox' });
    assert.equal(ctx.instance.decide(preGrant.id, 'approve-window').ok, true);
    ctx.writePolicy({
        devices: {
            [restrictedDevice.fingerprint.toUpperCase()]: { name: 'cu-enrolled', allowFolder: 'cu-sandbox', allowWindow: true },
        },
    });
    const loaded = (0, vault_approvals_1.loadVaultPolicies)(ctx.policyPath, ctx.enrolledPath);
    assert.equal(loaded.ok, true);
    assert.equal(fs.statSync(ctx.enrolledPath).mode & 0o777, 0o600);
    const enrolled = (0, vault_approvals_1.loadEnrolledFingerprints)(ctx.enrolledPath);
    assert.equal(enrolled.state, 'ok');
    if (enrolled.state === 'ok')
        assert.deepEqual([...enrolled.fingerprints], [restrictedDevice.fingerprint]);
    // 3. Delete policies.json: enrolled device is refused and its grant is ignored; unlisted device stays legacy.
    fs.unlinkSync(ctx.policyPath);
    const missingEnrolled = create(ctx.instance, { device: restrictedDevice, item: 'Acme', fields: ['password'], folder: 'cu-sandbox' });
    assert.equal(missingEnrolled.ok, false);
    if (!missingEnrolled.ok)
        assert.equal(missingEnrolled.status, 500);
    assert.equal(create(ctx.instance, { device, item: 'Legacy', fields: ['password'] }).ok, true);
    // 4. Malformed policies.json: enrolled device is refused and its grant is ignored; never-enrolled device stays legacy.
    fs.writeFileSync(ctx.policyPath, '{ malformed');
    const corruptEnrolled = create(ctx.instance, { device: restrictedDevice, item: 'Acme', fields: ['password'], folder: 'cu-sandbox' });
    assert.equal(corruptEnrolled.ok, false);
    if (!corruptEnrolled.ok)
        assert.equal(corruptEnrolled.status, 500);
    assert.equal(create(ctx.instance, { device, item: 'Legacy2', fields: ['password'] }).ok, true);
    // 5. Missing policies.json + unreadable/corrupt enrolled.json -> logs and falls back to legacy.
    fs.unlinkSync(ctx.policyPath);
    fs.writeFileSync(ctx.enrolledPath, '{ corrupt enrolled');
    const logged = [];
    const origError = console.error;
    console.error = (...args) => { logged.push(args.map(String).join(' ')); };
    try {
        assert.equal(create(ctx.instance, { device, item: 'Legacy3', fields: ['password'] }).ok, true);
    }
    finally {
        console.error = origError;
    }
    assert.ok(logged.some(line => line.includes('unreadable enrolled.json')));
});
test('positive decisions and grants fail closed (500) if audit write or over-cap rotation fails; deny still succeeds', () => {
    // 1. Audit write failure (auditPath is a directory): approve, approve-window, and grant auto-approve refuse (500).
    const ctx = vault();
    const reqApprove = created(ctx.instance, { item: 'A', fields: ['password'] });
    const reqWindow = created(ctx.instance, { item: 'B', fields: ['password'] });
    const reqDeny = created(ctx.instance, { item: 'C', fields: ['password'] });
    const grantSeed = created(ctx.instance, { item: 'Granted', fields: ['password'] });
    assert.equal(ctx.instance.decide(grantSeed.id, 'approve-window').ok, true);
    // Replace audit file with a directory to force write failure.
    fs.rmSync(ctx.auditPath, { force: true });
    fs.mkdirSync(ctx.auditPath);
    const failApprove = ctx.instance.decide(reqApprove.id, 'approve');
    assert.equal(failApprove.ok, false);
    if (!failApprove.ok)
        assert.equal(failApprove.status, 500);
    assert.equal(reqApprove.status, 'pending', 'positive decision must not publish on audit failure');
    const failWindow = ctx.instance.decide(reqWindow.id, 'approve-window');
    assert.equal(failWindow.ok, false);
    if (!failWindow.ok)
        assert.equal(failWindow.status, 500);
    assert.equal(reqWindow.status, 'pending');
    assert.equal(ctx.instance.overview().grants.length, 1, 'no new grant published on audit failure');
    const failAuto = create(ctx.instance, { item: 'Granted', fields: ['password'] });
    assert.equal(failAuto.ok, false);
    if (!failAuto.ok)
        assert.equal(failAuto.status, 500);
    // Deny MUST still work even when audit cannot be written.
    const okDeny = ctx.instance.decide(reqDeny.id, 'deny');
    assert.equal(okDeny.ok, true);
    assert.equal(reqDeny.status, 'denied');
    // 2. Rotation failure while over cap stops appending and refuses positive decisions (500).
    const rot = vault({ auditMaxBytes: 450 });
    const pending = created(rot.instance, { item: 'CapCheck', fields: ['password'] });
    const sizeBefore = fs.statSync(rot.auditPath).size;
    // Block rename to .1 by placing a non-empty directory at `${auditPath}.1`.
    fs.mkdirSync(`${rot.auditPath}.1`);
    fs.writeFileSync(path.join(`${rot.auditPath}.1`, 'blocker'), 'x');
    const blockedApprove = rot.instance.decide(pending.id, 'approve');
    assert.equal(blockedApprove.ok, false);
    if (!blockedApprove.ok)
        assert.equal(blockedApprove.status, 500);
    assert.equal(pending.status, 'pending');
    assert.equal(fs.statSync(rot.auditPath).size, sizeBefore, 'must stop appending when over-cap rotation fails');
    assert.equal(rot.instance.decide(pending.id, 'deny').ok, true);
});
test('durable audit log is 0600, records every lifecycle event, omits secrets, projects on read, bounds reads, and rotates against projected size', () => {
    const { instance, clock, auditPath } = vault({
        policy: {
            devices: {
                [restrictedDevice.fingerprint]: {
                    name: 'cu-sandbox',
                    allowFolder: 'cu-sandbox',
                    allowWindow: false,
                    requireOriginMatch: true,
                },
            },
        },
    });
    // Deliberately include bogus secret-like keys and sensitive reason text to prove none ever reach disk.
    const req1 = created(instance, {
        device: restrictedDevice,
        itemId: 'item-42',
        item: 'Acme Portal',
        folderId: 'folder-cu-1',
        folder: 'cu-sandbox',
        fields: ['username', 'password'],
        origin: 'https://portal.acme.com',
        itemUris: ['https://portal.acme.com/login'],
        reason: 'SECRET_REASON_SHOULD_NOT_BE_LOGGED',
        password: 'SUPER_SECRET_PASSWORD_123',
        secret: 'TOP_SECRET_VALUE',
        totp: '999888',
    });
    assert.equal(instance.decide(req1.id, 'approve').ok, true);
    const req2 = created(instance, { device, itemId: 'item-99', item: 'Expiring Item', expiresAt: T0 + 1000 });
    clock.now = T0 + 1000;
    assert.equal(instance.requestStatus(req2.id).ok, true);
    const req3 = created(instance, { device, item: 'Abandoned Item', expiresAt: clock.now + 60_000 });
    assert.equal(instance.abandon(req3.id).ok, true);
    assert.equal(fs.statSync(auditPath).mode & 0o777, 0o600);
    const raw = fs.readFileSync(auditPath, 'utf8');
    assert.equal(raw.includes('SUPER_SECRET_PASSWORD_123'), false);
    assert.equal(raw.includes('TOP_SECRET_VALUE'), false);
    assert.equal(raw.includes('999888'), false);
    assert.equal(raw.includes('SECRET_REASON_SHOULD_NOT_BE_LOGGED'), false);
    const lines = raw.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(lines.length, 6);
    assert.deepEqual(lines.map(entry => [entry.event, entry.decision, entry.by, entry.policyResult]), [
        ['request', 'pending', 'listener', 'allowed'],
        ['decision', 'approved', 'operator', 'allowed'],
        ['request', 'pending', 'listener', 'default'],
        ['decision', 'expired', 'timeout', 'default'],
        ['request', 'pending', 'listener', 'default'],
        ['decision', 'abandoned', 'listener', 'default'],
    ]);
    assert.equal(lines[0].itemId, 'item-42');
    assert.equal(lines[0].itemName, 'Acme Portal');
    assert.equal(lines[0].deviceFingerprint, restrictedDevice.fingerprint);
    assert.equal(lines[0].deviceName, restrictedDevice.name);
    assert.equal(lines[0].folderId, 'folder-cu-1');
    assert.equal(lines[0].folder, 'cu-sandbox');
    assert.equal(lines[0].origin, 'https://portal.acme.com');
    assert.equal(lines[0].originMatch, 'match');
    assert.equal(lines[0].policyName, 'cu-sandbox');
    // Inject an extra unexpected key and oversized string on disk; read projection must strip/truncate them.
    fs.appendFileSync(auditPath, `${JSON.stringify({
        ...lines[0],
        requestId: 'rogue-extra-key',
        itemName: 'x'.repeat(500),
        secretLeak: 'SHOULD_NEVER_BE_RETURNED',
    })}\n`);
    const projected = (0, vault_approvals_1.readVaultAudit)(auditPath, { limit: 1 })[0];
    assert.equal(projected.requestId, 'rogue-extra-key');
    assert.equal('secretLeak' in projected, false);
    assert.equal(projected.itemName.length, 256);
    // Verify projected-size rotation keeps active file <= maxBytes, 0600 on both files, and tail-read respects byte budget.
    const rotated = vault({ auditMaxBytes: 600 });
    for (let i = 0; i < 6; i += 1) {
        const entry = created(rotated.instance, { item: `item-${i}` });
        rotated.instance.decide(entry.id, 'deny');
    }
    assert.equal(fs.existsSync(`${rotated.auditPath}.1`), true);
    assert.ok(fs.statSync(rotated.auditPath).size <= 600, 'active file rotated against projected size stays under cap');
    assert.equal(fs.statSync(rotated.auditPath).mode & 0o777, 0o600);
    assert.equal(fs.statSync(`${rotated.auditPath}.1`).mode & 0o777, 0o600);
    const allRead = rotated.instance.audit({ limit: 50 });
    assert.ok(allRead.length >= 2, 'reads entries across rotation boundary');
    assert.equal(allRead[0].itemName, 'item-5', 'newest-first order');
    const budgeted = (0, vault_approvals_1.readVaultAudit)(rotated.auditPath, { limit: 50, maxBytes: 420 });
    assert.ok(budgeted.length >= 1 && budgeted.length < allRead.length, 'tail-read stops within byte budget');
});
test('attachments approve exact session, device, item and field subset without notify, and ask on every mismatch', () => {
    const otherDevice = { name: 'framework', fingerprint: 'cd'.repeat(32) };
    const ctx = vault();
    assert.equal(ctx.instance.reportStatus({ state: 'ready', account: 'me@example.com', devices: [device, otherDevice] }).ok, true);
    const nativeA = '019f9834-aaaa-7000-8000-000000000001';
    const siblingB = '019f9834-bbbb-7000-8000-000000000002'; // shares first 8 hex chars!
    const ompRoute = sessionKey.encodeSessionKey('omp', nativeA);
    const attached = ctx.instance.attach({
        hostId: 'host-1', sessionId: ompRoute, sessionName: 'Work', device: device.fingerprint,
        itemId: 'bw_item_1', item: 'github token', fields: ['username', 'password', 'field:api-key'], ttlSec: 3600,
    });
    assert.ok(attached.ok, attached.ok ? '' : attached.error);
    assert.equal(attached.value.sessionId, ompRoute);
    assert.equal(attached.value.nativeId, nativeA);
    assert.equal(attached.value.expiresAt, T0 + 3600_000);
    assert.equal(fs.statSync(ctx.attachmentsPath).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(ctx.attachmentsPath)).mode & 0o777, 0o700);
    // Matching field subset approves immediately without notify and increments uses.
    const fullRef = `desktop/${nativeA}`;
    const hit1 = created(ctx.instance, { itemId: 'bw_item_1', item: 'github token', fields: ['password'], session: { ref: fullRef, name: 'Work', host: 'desktop' } });
    assert.equal(hit1.status, 'approved');
    assert.equal(hit1.auto, true);
    assert.equal(ctx.notified.length, 0);
    const hit2 = created(ctx.instance, {
        itemId: 'bw_item_1', item: 'github token', fields: ['password', 'field:api-key'],
        origin: 'https://github.com', itemUris: ['https://github.com/login'],
        session: { ref: fullRef, name: 'Work', host: 'desktop' },
    });
    assert.equal(hit2.status, 'approved');
    assert.equal(ctx.notified.length, 0);
    const [listed] = ctx.instance.overview().attachments;
    assert.equal(listed.uses, 2);
    assert.equal(listed.lastUsedAt, T0);
    // Audit returns by: "attachment" and sessionRef; ordinary requests omit sessionRef on disk.
    const auditEntries = ctx.instance.audit({ limit: 10 });
    assert.equal(auditEntries[0].by, 'attachment');
    assert.equal(auditEntries[0].sessionRef, fullRef);
    // Every mismatch must ask (status: pending, notify called).
    const cases = [
        ['sibling sharing 8-char prefix', { itemId: 'bw_item_1', fields: ['password'], session: { ref: `desktop/${siblingB}`, host: 'desktop' } }],
        ['short 8-char ref', { itemId: 'bw_item_1', fields: ['password'], session: { ref: 'desktop/019f9834', host: 'desktop' } }],
        ['other device', { device: otherDevice, itemId: 'bw_item_1', fields: ['password'], session: { ref: fullRef, host: 'desktop' } }],
        ['extra field', { itemId: 'bw_item_1', fields: ['password', 'totp'], session: { ref: fullRef, host: 'desktop' } }],
        ['null itemId (old listener)', { itemId: undefined, item: 'github token', fields: ['password'], session: { ref: fullRef, host: 'desktop' } }],
        ['origin mismatch', { itemId: 'bw_item_1', fields: ['password'], origin: 'https://evil.example', itemUris: ['https://github.com'], session: { ref: fullRef, host: 'desktop' } }],
        ['create action', { action: 'create', folder: 'agent-created', itemId: 'bw_item_1', fields: ['password'], session: { ref: fullRef, host: 'desktop' } }],
        ['no session claim', { itemId: 'bw_item_1', fields: ['password'], session: null }],
    ];
    for (const [label, overrides] of cases) {
        const before = ctx.notified.length;
        const req = created(ctx.instance, overrides);
        assert.equal(req.status, 'pending', label);
        assert.equal(ctx.notified.length, before + 1, `${label} must notify`);
    }
    const rawAuditLines = fs.readFileSync(ctx.auditPath, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal('sessionRef' in rawAuditLines[rawAuditLines.length - 1], false, 'ordinary requests omit sessionRef on disk');
    // Expiry takes effect immediately at the boundary.
    ctx.clock.now = T0 + 3600_000;
    assert.deepEqual(ctx.instance.overview().attachments, []);
    const expiredReq = created(ctx.instance, {
        itemId: 'bw_item_1', fields: ['password'], session: { ref: fullRef, host: 'desktop' }, expiresAt: ctx.clock.now + 60_000,
    });
    assert.equal(expiredReq.status, 'pending');
    // Unlimited expiry (ttlSec: null) stays alive until explicitly removed.
    const perm = ctx.instance.attach({
        hostId: 'host-1', sessionId: ompRoute, device: device.fingerprint,
        itemId: 'bw_item_1', item: 'github token', fields: ['password'], ttlSec: null,
    });
    assert.ok(perm.ok);
    assert.equal(perm.value.expiresAt, null);
    ctx.clock.now = T0 + 365 * 86400_000;
    assert.equal(created(ctx.instance, {
        itemId: 'bw_item_1', fields: ['password'], session: { ref: fullRef, host: 'desktop' }, expiresAt: ctx.clock.now + 60_000,
    }).status, 'approved');
    assert.equal(ctx.instance.removeAttachment(perm.value.id).ok, true);
    assert.equal(ctx.instance.removeAttachment(perm.value.id).ok, false);
    assert.equal(created(ctx.instance, {
        itemId: 'bw_item_1', fields: ['password'], session: { ref: fullRef, host: 'desktop' }, expiresAt: ctx.clock.now + 60_000,
    }).status, 'pending');
});
test('attachments enforce policy at attach and use, refuse audit failure, and reject invalid/private/unsupported sessions', () => {
    const privateIds = new Set(['019f9834-priv-7000-8000-000000000001']);
    const ctx = vault({
        isPrivateSession: id => privateIds.has(id),
        policy: {
            devices: {
                [restrictedDevice.fingerprint]: { name: 'cu-tight', allowFolder: 'cu-sandbox', allowedFields: ['username', 'password'], allowWindow: false },
                [device.fingerprint]: { name: 'dev-fields', allowFolder: 'work', allowedFields: ['username', 'password'], allowWindow: true },
            },
        },
    });
    assert.equal(ctx.instance.reportStatus({ state: 'ready', account: 'me@example.com', devices: [device, restrictedDevice] }).ok, true);
    const validPi = '019f9834-pub1-7000-8000-000000000001';
    const baseAttach = { hostId: 'host-1', sessionId: validPi, device: device.fingerprint, itemId: 'bw-1', item: 'gh', fields: ['password'], ttlSec: 86400 };
    // Policy at attach: allowWindow:false, disallowed field, unknown device.
    const noWindow = ctx.instance.attach({ ...baseAttach, device: restrictedDevice.fingerprint });
    assert.equal(noWindow.ok, false);
    if (!noWindow.ok)
        assert.equal(noWindow.status, 403);
    const badField = ctx.instance.attach({ ...baseAttach, fields: ['password', 'notes'] });
    assert.equal(badField.ok, false);
    if (!badField.ok)
        assert.equal(badField.status, 403);
    const unknownDev = ctx.instance.attach({ ...baseAttach, device: 'ee'.repeat(32) });
    assert.equal(unknownDev.ok, false);
    if (!unknownDev.ok)
        assert.equal(unknownDev.status, 409);
    // Refused sessions: private, prime, bot, malformed ~sk1_, <=8-char id, bad ttlSec, bad itemId.
    const badSessions = [
        ['private', { sessionId: '019f9834-priv-7000-8000-000000000001' }, 403],
        ['prime', { sessionId: sessionKey.encodeSessionKey('prime', validPi) }, 400],
        ['bot', { sessionId: sessionKey.encodeSessionKey('bot', validPi) }, 400],
        ['malformed ~sk1_', { sessionId: '~sk1_not-valid-key' }, 400],
        ['8-char id', { sessionId: '12345678' }, 400],
        ['short id', { sessionId: 'ops' }, 400],
        ['bad ttlSec', { ttlSec: 7200 }, 400],
        ['missing ttlSec', { ttlSec: undefined }, 400],
        ['bad itemId', { itemId: 'has space' }, 400],
    ];
    for (const [label, overrides, expectedStatus] of badSessions) {
        const res = ctx.instance.attach({ ...baseAttach, ...overrides });
        assert.equal(res.ok, false, label);
        if (!res.ok)
            assert.equal(res.status, expectedStatus, label);
    }
    // Encoded Pi key folds to canonical raw Pi id; agy is also accepted.
    const encodedPi = sessionKey.encodeSessionKey('pi', validPi);
    const okAttach = ctx.instance.attach({ ...baseAttach, sessionId: encodedPi });
    assert.ok(okAttach.ok);
    assert.equal(okAttach.value.sessionId, validPi);
    const agyRoute = sessionKey.encodeSessionKey('agy', 'agy-session-123456789');
    assert.equal(ctx.instance.attach({ ...baseAttach, sessionId: agyRoute }).ok, true);
    // Tightening policy after attach: wrong folder refused (403); allowWindow:false asks instead of auto-approving.
    const wrongFolder = create(ctx.instance, {
        itemId: 'bw-1', folder: 'personal', fields: ['password'], session: { ref: `desktop/${validPi}`, host: 'desktop' },
    });
    assert.equal(wrongFolder.ok, false);
    if (!wrongFolder.ok)
        assert.equal(wrongFolder.status, 403);
    ctx.writePolicy({
        devices: {
            [device.fingerprint]: { name: 'dev-tight', allowFolder: 'work', allowedFields: ['username', 'password'], allowWindow: false },
        },
    });
    const nowPending = created(ctx.instance, {
        itemId: 'bw-1', folder: 'work', fields: ['password'], session: { ref: `desktop/${validPi}`, host: 'desktop' },
    });
    assert.equal(nowPending.status, 'pending');
    // Corrupt policies.json refuses new attach (403) — both for an enrolled device and a never-enrolled device.
    fs.writeFileSync(ctx.policyPath, '{ broken');
    const brokenPol = ctx.instance.attach({ ...baseAttach, itemId: 'bw-2' });
    assert.equal(brokenPol.ok, false);
    if (!brokenPol.ok)
        assert.equal(brokenPol.status, 403);
    const unenrolledCtx = vault({ rawPolicyText: '{ broken' });
    assert.equal(unenrolledCtx.instance.reportStatus({ state: 'ready', account: 'me@example.com', devices: [device] }).ok, true);
    const brokenUnenrolled = unenrolledCtx.instance.attach({ ...baseAttach, itemId: 'bw-2' });
    assert.equal(brokenUnenrolled.ok, false);
    if (!brokenUnenrolled.ok)
        assert.equal(brokenUnenrolled.status, 403);
    // Direct store match() guard also refuses nativeId <= 8 defensively even if bypassed upstream.
    const storeDir = fs.mkdtempSync(path.join(tmpHome, 'store-short-'));
    const rawStore = (0, vault_attachments_1.createVaultAttachments)({ file: () => path.join(storeDir, 'attachments.json'), now: () => T0 });
    const forcedShort = rawStore.attach({
        hostId: 'h', sessionId: 'ops', nativeId: 'ops', sessionName: null, device,
        itemId: 'bw-short', item: 'Short', fields: ['password'], createdAt: T0, expiresAt: null,
    });
    assert.ok(forcedShort.ok);
    assert.equal(rawStore.match({ fingerprint: device.fingerprint, nativeId: 'ops', itemId: 'bw-short', fields: ['password'] }), null);
    // Restore policy and test audit failure refuses attachment auto-approval without incrementing uses.
    ctx.writePolicy({
        devices: { [device.fingerprint]: { name: 'dev-fields', allowFolder: 'work', allowedFields: ['username', 'password'], allowWindow: true } },
    });
    fs.rmSync(ctx.auditPath, { force: true });
    fs.mkdirSync(ctx.auditPath);
    const auditFail = create(ctx.instance, {
        itemId: 'bw-1', folder: 'work', fields: ['password'], session: { ref: `desktop/${validPi}`, host: 'desktop' },
    });
    assert.equal(auditFail.ok, false);
    if (!auditFail.ok)
        assert.equal(auditFail.status, 500);
    const current = ctx.instance.overview().attachments.find(a => a.id === okAttach.value.id);
    assert.equal(current?.uses, 0, 'failed audit must not increment uses');
});
test('attachments persist across restart, handle malformed files, replace, 100 cap, 301-char refs, push shortening and save failures', () => {
    const ctx = vault();
    assert.equal(ctx.instance.reportStatus({ state: 'ready', account: 'me@example.com', devices: [device] }).ok, true);
    // 301-char ref (100-char host + '/' + 200-char nativeId) works end-to-end; 321-char ref fails 400.
    const longNative = 's'.repeat(200);
    const longRef = `${'h'.repeat(100)}/${longNative}`;
    assert.equal(longRef.length, 301);
    const longAttach = ctx.instance.attach({
        hostId: 'host-1', sessionId: longNative, device: device.fingerprint, itemId: 'bw-long', item: 'Long Ref Item', fields: ['password'], ttlSec: 3600,
    });
    assert.ok(longAttach.ok);
    const longHit = created(ctx.instance, { itemId: 'bw-long', item: 'Long Ref Item', fields: ['password'], session: { ref: longRef, host: 'h'.repeat(100) } });
    assert.equal(longHit.status, 'approved');
    assert.equal(ctx.instance.audit({ limit: 1 })[0].sessionRef, longRef);
    assert.equal(create(ctx.instance, { session: { ref: 'x'.repeat(321) } }).ok, false);
    // Push payload shortens a full native id when session.name is absent.
    const unnamedPush = (0, vault_approvals_1.vaultPushPayload)(created(ctx.instance, {
        itemId: 'other', item: 'gh', fields: ['password'],
        session: { ref: 'desktop/2026-09-05T09-07-03-291Z_01a0a845-cc06-772e-9e2c-51ae78b25cf6', name: null, host: 'desktop' },
    }));
    assert.equal(unnamedPush.body, 'desktop/01a0a845 on desktop wants gh (password) — install rocprofiler');
    // Restart keeps unexpired entries and their use count, dropping expired ones.
    const expSoon = ctx.instance.attach({
        hostId: 'host-1', sessionId: '019f9834-soon-7000-8000-000000000001', device: device.fingerprint,
        itemId: 'bw-soon', item: 'Soon', fields: ['password'], ttlSec: 3600,
    });
    assert.ok(expSoon.ok);
    const restarted = vault({ stateDir: ctx.stateDir });
    restarted.clock.now = T0 + 1800_000;
    assert.equal(restarted.instance.overview().attachments.length, 2);
    assert.equal(restarted.instance.overview().attachments.find(a => a.itemId === 'bw-long')?.uses, 1);
    assert.equal(created(restarted.instance, {
        itemId: 'bw-long', item: 'Long Ref Item', fields: ['password'], session: { ref: longRef }, expiresAt: restarted.clock.now + 60_000,
    }).status, 'approved');
    // Malformed attachments.json fails closed (logged and empty).
    for (const bad of [
        '{ bad json',
        JSON.stringify({ version: 2, attachments: [] }),
        JSON.stringify({ version: 1, attachments: [{ id: '1', hostId: 'h', sessionId: 'short', nativeId: 'short', sessionName: null, device, itemId: 'x', item: 'x', fields: ['password'], createdAt: T0, expiresAt: null, uses: 0, lastUsedAt: null }] }),
    ]) {
        const malDir = fs.mkdtempSync(path.join(tmpHome, 'mal-'));
        const malFile = path.join(malDir, 'vault', vault_approvals_1.VAULT_ATTACHMENTS_FILE);
        fs.mkdirSync(path.dirname(malFile), { recursive: true, mode: 0o700 });
        fs.writeFileSync(malFile, bad);
        const logged = [];
        const origErr = console.error;
        console.error = (...args) => { logged.push(args.map(String).join(' ')); };
        try {
            const m = vault({ stateDir: malDir });
            assert.deepEqual(m.instance.overview().attachments, [], bad);
        }
        finally {
            console.error = origErr;
        }
        assert.ok(logged.some(line => line.includes('malformed attachments file')), bad);
    }
    // 100-entry cap and replace semantics (replace succeeds even at cap).
    const cap = vault();
    assert.equal(cap.instance.reportStatus({ state: 'ready', account: 'me@example.com', devices: [device] }).ok, true);
    for (let i = 0; i < 100; i += 1) {
        const res = cap.instance.attach({
            hostId: 'h', sessionId: `session-cap-${String(i).padStart(4, '0')}`, device: device.fingerprint,
            itemId: `item-${i}`, item: `Item ${i}`, fields: ['password'], ttlSec: null,
        });
        assert.ok(res.ok, `attach ${i}`);
    }
    const over = cap.instance.attach({
        hostId: 'h', sessionId: 'session-cap-extra', device: device.fingerprint,
        itemId: 'item-100', item: 'Over', fields: ['password'], ttlSec: null,
    });
    assert.equal(over.ok, false);
    if (!over.ok)
        assert.equal(over.status, 409);
    // Replacing an existing (nativeId, fingerprint, itemId) works even at 100 entries.
    const replaced = cap.instance.attach({
        hostId: 'h', sessionId: 'session-cap-0000', device: device.fingerprint,
        itemId: 'item-0', item: 'Item 0 Updated', fields: ['username', 'password'], ttlSec: 3600,
    });
    assert.ok(replaced.ok);
    assert.equal(cap.instance.overview().attachments.length, 100);
    assert.equal(replaced.value.item, 'Item 0 Updated');
    assert.deepEqual(replaced.value.fields, ['username', 'password']);
    // Save failure on attach leaves memory unchanged and returns 500.
    // Save failure on remove takes effect in memory immediately and stays removed on next poll & request.
    const sf = vault();
    assert.equal(sf.instance.reportStatus({ state: 'ready', account: 'me@example.com', devices: [device] }).ok, true);
    const kept = sf.instance.attach({
        hostId: 'h', sessionId: '019f9834-save-7000-8000-000000000001', device: device.fingerprint,
        itemId: 'bw-keep', item: 'Keep', fields: ['password'], ttlSec: null,
    });
    assert.ok(kept.ok);
    const vaultDir = path.dirname(sf.attachmentsPath);
    fs.chmodSync(vaultDir, 0o500);
    try {
        const failedAttach = sf.instance.attach({
            hostId: 'h', sessionId: '019f9834-fail-7000-8000-000000000002', device: device.fingerprint,
            itemId: 'bw-fail', item: 'Fail', fields: ['password'], ttlSec: null,
        });
        assert.equal(failedAttach.ok, false);
        if (!failedAttach.ok)
            assert.equal(failedAttach.status, 500);
        assert.equal(sf.instance.overview().attachments.length, 1, 'failed attach leaves memory unchanged');
        // Best-effort recordUse never blocks release even when attachments dir is read-only.
        const usedWhileRo = created(sf.instance, {
            itemId: 'bw-keep', item: 'Keep', fields: ['password'], session: { ref: 'desktop/019f9834-save-7000-8000-000000000001' },
        });
        assert.equal(usedWhileRo.status, 'approved');
        // Removal whose save fails returns 500 AND stays removed in memory on next poll and request.
        const failedRemove = sf.instance.removeAttachment(kept.value.id);
        assert.equal(failedRemove.ok, false);
        if (!failedRemove.ok) {
            assert.equal(failedRemove.status, 500);
            assert.match(failedRemove.error, /restart/);
        }
        assert.deepEqual(sf.instance.overview().attachments, [], 'removed entry must not resurrect on next poll');
        assert.equal(created(sf.instance, {
            itemId: 'bw-keep', item: 'Keep', fields: ['password'], session: { ref: 'desktop/019f9834-save-7000-8000-000000000001' },
        }).status, 'pending', 'removed entry must not match even if disk save failed');
    }
    finally {
        fs.chmodSync(vaultDir, 0o700);
    }
});
test('approve-session approves, attaches exact requested fields for 24h, merges into existing attachments, and enforces every guard and failure order', () => {
    const fullPi = '019f9834-sess-7000-8000-000000000001';
    const siblingPi = '019f9834-sess-7000-8000-000000000002';
    const ompNative = '2026-11-21T02-49-15-846Z_01a1fc02-0f45-76a5-a102-3240a8883b41';
    const ompRoute = sessionKey.encodeSessionKey('omp', ompNative);
    const primeRoute = sessionKey.encodeSessionKey('prime', fullPi);
    const botRoute = sessionKey.encodeSessionKey('bot', fullPi);
    const privatePi = '019f9834-priv-7000-8000-000000000099';
    const hostId = 'h-desktop';
    const ctx = vault({ isPrivateSession: id => id === privatePi });
    ctx.instance.reportStatus({ state: 'ready', account: 'me@example.com', devices: [device, restrictedDevice] });
    // 1. Happy path with OMP route key; forged device/itemId/item/fields/ttlSec in body are ignored.
    const req1 = created(ctx.instance, {
        itemId: 'bw-gh-1', item: 'github.com', fields: ['password'],
        session: { ref: `desktop/${ompNative}`, name: 'Deploy', host: 'desktop' },
    });
    const approved1 = ctx.instance.decide(req1.id, 'approve-session', {
        hostId, sessionId: ompRoute, sessionName: 'Deploy',
        device: restrictedDevice.fingerprint, itemId: 'bw-evil', item: 'Evil', fields: ['username', 'password', 'notes'], ttlSec: null,
    });
    assert.ok(approved1.ok, approved1.ok ? '' : approved1.error);
    assert.equal(approved1.value.status, 'approved');
    assert.ok(approved1.value.grantId);
    const atts1 = ctx.instance.overview().attachments;
    assert.equal(atts1.length, 1);
    assert.equal(atts1[0].id, approved1.value.grantId);
    assert.equal(atts1[0].hostId, hostId);
    assert.equal(atts1[0].sessionId, ompRoute);
    assert.equal(atts1[0].nativeId, ompNative);
    assert.equal(atts1[0].device.fingerprint, device.fingerprint);
    assert.equal(atts1[0].itemId, 'bw-gh-1');
    assert.equal(atts1[0].item, 'github.com');
    assert.deepEqual(atts1[0].fields, ['password']);
    assert.equal(atts1[0].expiresAt, T0 + vault_approvals_1.SESSION_ATTACH_TTL_SEC * 1000);
    // Strict audit recorded decision: "approved-session", by: "operator", sessionRef.
    const audit1 = ctx.instance.audit({ decision: 'approved-session' });
    assert.equal(audit1.length, 1);
    assert.equal(audit1[0].requestId, req1.id);
    assert.equal(audit1[0].by, 'operator');
    assert.equal(audit1[0].sessionRef, `desktop/${ompNative}`);
    // Double-tap / second browser race returns 409 and does not write a second audit line.
    const race = ctx.instance.decide(req1.id, 'approve-session', { hostId, sessionId: ompRoute });
    assert.equal(race.ok, false);
    if (!race.ok)
        assert.equal(race.status, 409);
    assert.equal(ctx.instance.audit({ decision: 'approved-session' }).length, 1);
    // Subsequent matching request auto-approves without notify; extra unattached field asks instead.
    const beforeNotify = ctx.notified.length;
    const hit = created(ctx.instance, {
        itemId: 'bw-gh-1', item: 'github.com', fields: ['password'],
        session: { ref: `desktop/${ompNative}`, name: 'Deploy', host: 'desktop' },
    });
    assert.equal(hit.status, 'approved');
    assert.equal(hit.auto, true);
    assert.equal(ctx.notified.length, beforeNotify);
    // 2. Merge into existing attachment: adds new fields, preserves uses/lastUsedAt, keeps later expiry.
    ctx.clock.now = T0 + 3600_000;
    const reqMerge1 = created(ctx.instance, {
        itemId: 'bw-gh-1', item: 'github.com', fields: ['username', 'password', 'field:token'],
        session: { ref: `desktop/${ompNative}`, name: 'Deploy', host: 'desktop' }, expiresAt: ctx.clock.now + 60_000,
    });
    assert.equal(reqMerge1.status, 'pending');
    const merged1 = ctx.instance.decide(reqMerge1.id, 'approve-session', { hostId, sessionId: ompRoute });
    assert.ok(merged1.ok, merged1.ok ? '' : merged1.error);
    const afterMerge1 = ctx.instance.overview().attachments.find(a => a.itemId === 'bw-gh-1');
    assert.equal(afterMerge1.id, atts1[0].id);
    assert.deepEqual(afterMerge1.fields, ['username', 'password', 'field:token']);
    assert.equal(afterMerge1.expiresAt, ctx.clock.now + vault_approvals_1.SESSION_ATTACH_TTL_SEC * 1000);
    assert.equal(afterMerge1.uses, 1);
    assert.equal(afterMerge1.lastUsedAt, T0);
    assert.equal(afterMerge1.sessionName, 'Deploy');
    // Existing attachment with LATER expiry (e.g. 48h ahead) keeps the later expiry; unlimited (null) keeps null.
    const longCtx = vault();
    longCtx.instance.reportStatus({ state: 'ready', account: 'me@example.com', devices: [device] });
    const unlim = longCtx.instance.attach({
        hostId, sessionId: fullPi, sessionName: 'Long', device: device.fingerprint,
        itemId: 'bw-unlim', item: 'Unlim', fields: ['username'], ttlSec: null,
    });
    assert.ok(unlim.ok);
    const reqUnlim = created(longCtx.instance, { itemId: 'bw-unlim', item: 'Unlim', fields: ['totp'], session: { ref: `desktop/${fullPi}` } });
    const okUnlim = longCtx.instance.decide(reqUnlim.id, 'approve-session', { hostId, sessionId: fullPi });
    assert.ok(okUnlim.ok);
    const mergedUnlim = longCtx.instance.overview().attachments[0];
    assert.deepEqual(mergedUnlim.fields, ['username', 'totp']);
    assert.equal(mergedUnlim.expiresAt, null);
    // Later finite expiry: attach at T0+10h for 24h (expires T0+34h), then approve-session at T0 (would be T0+24h) -> keeps T0+34h.
    longCtx.clock.now = T0 + 10 * 3600_000;
    const later = longCtx.instance.attach({
        hostId, sessionId: fullPi, device: device.fingerprint, itemId: 'bw-later', item: 'Later', fields: ['username'], ttlSec: 86400,
    });
    assert.ok(later.ok);
    const expectedLaterExpiry = longCtx.clock.now + 86400 * 1000;
    longCtx.clock.now = T0;
    const reqLater = created(longCtx.instance, { itemId: 'bw-later', item: 'Later', fields: ['password'], session: { ref: `desktop/${fullPi}` } });
    assert.equal(longCtx.instance.decide(reqLater.id, 'approve-session', { hostId, sessionId: fullPi }).ok, true);
    const mergedLater = longCtx.instance.overview().attachments.find(a => a.itemId === 'bw-later');
    assert.deepEqual(mergedLater.fields, ['username', 'password']);
    assert.equal(mergedLater.expiresAt, expectedLaterExpiry);
    // 3. Refusals: short ref, missing session, mismatched sessionId, missing itemId, create, origin mismatch, private, unsupported harnesses, malformed key, expired.
    const reqShort = created(ctx.instance, { itemId: 'bw-2', fields: ['password'], session: { ref: 'desktop/01a0a845' }, expiresAt: ctx.clock.now + 60_000 });
    const rShort = ctx.instance.decide(reqShort.id, 'approve-session', { hostId, sessionId: '01a0a845' });
    assert.equal(rShort.ok, false);
    if (!rShort.ok)
        assert.equal(rShort.status, 400);
    const reqNoSess = created(ctx.instance, { itemId: 'bw-2', fields: ['password'], session: null, expiresAt: ctx.clock.now + 60_000 });
    const rNoSess = ctx.instance.decide(reqNoSess.id, 'approve-session', { hostId, sessionId: fullPi });
    assert.equal(rNoSess.ok, false);
    if (!rNoSess.ok)
        assert.equal(rNoSess.status, 400);
    const reqPi = created(ctx.instance, { itemId: 'bw-2', fields: ['password'], session: { ref: `desktop/${fullPi}` }, expiresAt: ctx.clock.now + 60_000 });
    for (const [label, target, expectedStatus] of [
        ['sibling session', { hostId, sessionId: siblingPi }, 400],
        ['prime harness', { hostId, sessionId: primeRoute }, 400],
        ['bot harness', { hostId, sessionId: botRoute }, 400],
        ['malformed route key', { hostId, sessionId: '~sk1_bad' }, 400],
        ['missing hostId', { sessionId: fullPi }, 400],
    ]) {
        const res = ctx.instance.decide(reqPi.id, 'approve-session', target);
        assert.equal(res.ok, false, label);
        if (!res.ok)
            assert.equal(res.status, expectedStatus, label);
        const st = ctx.instance.requestStatus(reqPi.id);
        assert.ok(st.ok && st.value.status === 'pending', `${label} leaves request pending`);
    }
    const reqNoItemId = created(ctx.instance, { fields: ['password'], session: { ref: `desktop/${fullPi}` }, expiresAt: ctx.clock.now + 60_000 });
    const rNoItem = ctx.instance.decide(reqNoItemId.id, 'approve-session', { hostId, sessionId: fullPi });
    assert.equal(rNoItem.ok, false);
    if (!rNoItem.ok)
        assert.equal(rNoItem.status, 400);
    const reqCreate = created(ctx.instance, { action: 'create', folder: 'dev', itemId: 'bw-c', fields: ['password'], session: { ref: `desktop/${fullPi}` }, expiresAt: ctx.clock.now + 60_000 });
    const rCreate = ctx.instance.decide(reqCreate.id, 'approve-session', { hostId, sessionId: fullPi });
    assert.equal(rCreate.ok, false);
    if (!rCreate.ok)
        assert.equal(rCreate.status, 400);
    const reqMismatch = created(ctx.instance, { itemId: 'bw-m', fields: ['password'], origin: 'https://evil.example', itemUris: ['https://good.example'], session: { ref: `desktop/${fullPi}` }, expiresAt: ctx.clock.now + 60_000 });
    const rMismatch = ctx.instance.decide(reqMismatch.id, 'approve-session', { hostId, sessionId: fullPi });
    assert.equal(rMismatch.ok, false);
    if (!rMismatch.ok)
        assert.equal(rMismatch.status, 400);
    const reqCtrlDev = created(ctx.instance, { device: { name: 'desk\ntop', fingerprint: device.fingerprint }, itemId: 'bw-ctrl', fields: ['password'], session: { ref: `desktop/${fullPi}` }, expiresAt: ctx.clock.now + 60_000 });
    const rCtrlDev = ctx.instance.decide(reqCtrlDev.id, 'approve-session', { hostId, sessionId: fullPi });
    assert.equal(rCtrlDev.ok, false);
    if (!rCtrlDev.ok)
        assert.equal(rCtrlDev.status, 400);
    const ctrlSt = ctx.instance.requestStatus(reqCtrlDev.id);
    assert.ok(ctrlSt.ok && ctrlSt.value.status === 'pending');
    const reqPriv = created(ctx.instance, { itemId: 'bw-p', fields: ['password'], session: { ref: `desktop/${privatePi}` }, expiresAt: ctx.clock.now + 60_000 });
    const rPriv = ctx.instance.decide(reqPriv.id, 'approve-session', { hostId, sessionId: privatePi });
    assert.equal(rPriv.ok, false);
    if (!rPriv.ok)
        assert.equal(rPriv.status, 403);
    const privSt = ctx.instance.requestStatus(reqPriv.id);
    assert.ok(privSt.ok && privSt.value.status === 'pending');
    // Expired request -> 409.
    const reqExp = created(ctx.instance, { itemId: 'bw-e', fields: ['password'], session: { ref: `desktop/${fullPi}` }, expiresAt: ctx.clock.now + 1000 });
    ctx.clock.now += 2000;
    const rExp = ctx.instance.decide(reqExp.id, 'approve-session', { hostId, sessionId: fullPi });
    assert.equal(rExp.ok, false);
    if (!rExp.ok)
        assert.equal(rExp.status, 409);
    // 4. Policy enforcement: allowWindow: false at creation AND tightened after creation, plus malformed policies.json on legacy device.
    const polCtx = vault({ policy: { devices: { [restrictedDevice.fingerprint]: { name: 'no-win', allowWindow: false } } } });
    const reqNoWin = created(polCtx.instance, { device: restrictedDevice, itemId: 'bw-nw', fields: ['password'], session: { ref: `desktop/${fullPi}` } });
    const rNoWin = polCtx.instance.decide(reqNoWin.id, 'approve-session', { hostId, sessionId: fullPi });
    assert.equal(rNoWin.ok, false);
    if (!rNoWin.ok)
        assert.equal(rNoWin.status, 400);
    const tightenCtx = vault({ policy: { devices: { [restrictedDevice.fingerprint]: { name: 'tight', allowWindow: true, allowedFields: ['password'] } } } });
    const reqTight = created(tightenCtx.instance, { device: restrictedDevice, itemId: 'bw-t', fields: ['password'], session: { ref: `desktop/${fullPi}` } });
    tightenCtx.writePolicy({ devices: { [restrictedDevice.fingerprint]: { name: 'tight', allowWindow: false, allowedFields: ['password'] } } });
    const rTightWin = tightenCtx.instance.decide(reqTight.id, 'approve-session', { hostId, sessionId: fullPi });
    assert.equal(rTightWin.ok, false);
    if (!rTightWin.ok)
        assert.equal(rTightWin.status, 400);
    tightenCtx.writePolicy({ devices: { [restrictedDevice.fingerprint]: { name: 'tight', allowWindow: true, allowedFields: ['username'] } } });
    const rTightField = tightenCtx.instance.decide(reqTight.id, 'approve-session', { hostId, sessionId: fullPi });
    assert.equal(rTightField.ok, false);
    if (!rTightField.ok)
        assert.equal(rTightField.status, 403);
    const brokenPol = vault({ rawPolicyText: '{not-json' });
    const reqBroken = created(brokenPol.instance, { itemId: 'bw-b', fields: ['password'], session: { ref: `desktop/${fullPi}` } });
    const rBroken = brokenPol.instance.decide(reqBroken.id, 'approve-session', { hostId, sessionId: fullPi });
    assert.equal(rBroken.ok, false);
    if (!rBroken.ok)
        assert.equal(rBroken.status, 403);
    // 5. 100-entry cap fails 400 BEFORE writing audit (so the browser shows the real limit message), while merging at 100 cap succeeds,
    //    and expired attachments are swept before both cap checks and merges (fresh fields + uses: 0).
    const capCtx = vault();
    capCtx.instance.reportStatus({ state: 'ready', account: 'me@example.com', devices: [device] });
    for (let i = 0; i < 100; i += 1) {
        assert.equal(capCtx.instance.attach({
            hostId, sessionId: fullPi, device: device.fingerprint, itemId: `bw-cap-${i}`, item: `Item ${i}`, fields: ['username'], ttlSec: 3600,
        }).ok, true);
    }
    const reqCapNew = created(capCtx.instance, { itemId: 'bw-cap-overflow', fields: ['password'], session: { ref: `desktop/${fullPi}` } });
    const rCap = capCtx.instance.decide(reqCapNew.id, 'approve-session', { hostId, sessionId: fullPi });
    assert.equal(rCap.ok, false);
    if (!rCap.ok)
        assert.equal(rCap.status, 400);
    assert.equal(capCtx.instance.audit({ decision: 'approved-session' }).length, 0, 'cap failure must happen before strict audit');
    const reqCapMerge = created(capCtx.instance, { itemId: 'bw-cap-0', fields: ['password'], session: { ref: `desktop/${fullPi}` } });
    assert.equal(capCtx.instance.decide(reqCapMerge.id, 'approve-session', { hostId, sessionId: fullPi }).ok, true);
    assert.deepEqual(capCtx.instance.overview().attachments.find(a => a.itemId === 'bw-cap-0')?.fields, ['username', 'password']);
    // Expired attachment sweep: request created while live, clock moves past expiry -> fresh attachment with only new fields and uses === 0,
    // and expired entries free up space under the 100-attachment cap.
    const expCtx = vault();
    expCtx.instance.reportStatus({ state: 'ready', account: 'me@example.com', devices: [device] });
    assert.equal(expCtx.instance.attach({
        hostId, sessionId: fullPi, device: device.fingerprint, itemId: 'bw-exp-1', item: 'Expiring', fields: ['username'], ttlSec: 3600,
    }).ok, true);
    assert.equal(created(expCtx.instance, { itemId: 'bw-exp-1', item: 'Expiring', fields: ['username'], session: { ref: `desktop/${fullPi}` } }).status, 'approved');
    for (let i = 1; i < 100; i += 1) {
        assert.equal(expCtx.instance.attach({
            hostId, sessionId: fullPi, device: device.fingerprint, itemId: `bw-exp-fill-${i}`, item: `Fill ${i}`, fields: ['username'], ttlSec: 3600,
        }).ok, true);
    }
    expCtx.clock.now = T0 + 3599_000;
    const reqExpAtt = created(expCtx.instance, { itemId: 'bw-exp-1', item: 'Expiring', fields: ['password'], session: { ref: `desktop/${fullPi}` }, expiresAt: expCtx.clock.now + 60_000 });
    const reqExpCap = created(expCtx.instance, { itemId: 'bw-exp-new', item: 'NewAfterExp', fields: ['password'], session: { ref: `desktop/${fullPi}` }, expiresAt: expCtx.clock.now + 60_000 });
    expCtx.clock.now = T0 + 3601_000;
    assert.equal(expCtx.instance.decide(reqExpAtt.id, 'approve-session', { hostId, sessionId: fullPi }).ok, true);
    assert.equal(expCtx.instance.decide(reqExpCap.id, 'approve-session', { hostId, sessionId: fullPi }).ok, true);
    const freshAtt = expCtx.instance.overview().attachments.find(a => a.itemId === 'bw-exp-1');
    assert.deepEqual(freshAtt.fields, ['password']);
    assert.equal(freshAtt.uses, 0);
    assert.equal(freshAtt.lastUsedAt, null);
    // 6. Strict order on audit write failure: returns 500, no attachment saved, request stays pending.
    const auditFailDir = fs.mkdtempSync(path.join(tmpHome, 'as-audit-fail-'));
    const af = vault({ stateDir: auditFailDir });
    const reqAf = created(af.instance, { itemId: 'bw-af', fields: ['password'], session: { ref: `desktop/${fullPi}` } });
    fs.rmSync(af.auditPath, { force: true });
    fs.mkdirSync(af.auditPath);
    const rAf = af.instance.decide(reqAf.id, 'approve-session', { hostId, sessionId: fullPi });
    assert.equal(rAf.ok, false);
    if (!rAf.ok)
        assert.equal(rAf.status, 500);
    assert.equal(af.instance.overview().attachments.length, 0, 'audit failure must not save attachment');
    const stAf = af.instance.requestStatus(reqAf.id);
    assert.ok(stAf.ok && stAf.value.status === 'pending', 'audit failure must leave request pending');
    // 7. Strict order on attachment save failure: audit runs, save fails 500, memory (request AND attachments) unchanged!
    const saveFailDir = fs.mkdtempSync(path.join(tmpHome, 'as-save-fail-'));
    const sf2 = vault({ stateDir: saveFailDir });
    sf2.instance.reportStatus({ state: 'ready', account: 'me@example.com', devices: [device] });
    assert.equal(sf2.instance.attach({
        hostId, sessionId: fullPi, device: device.fingerprint, itemId: 'bw-sf', item: 'KeepFields', fields: ['username'], ttlSec: 3600,
    }).ok, true);
    const reqSf = created(sf2.instance, { itemId: 'bw-sf', item: 'KeepFields', fields: ['password'], session: { ref: `desktop/${fullPi}` } });
    const sfVaultDir = path.dirname(sf2.attachmentsPath);
    fs.chmodSync(sfVaultDir, 0o500);
    try {
        const rSf = sf2.instance.decide(reqSf.id, 'approve-session', { hostId, sessionId: fullPi });
        assert.equal(rSf.ok, false);
        if (!rSf.ok)
            assert.equal(rSf.status, 500);
        const stSf = sf2.instance.requestStatus(reqSf.id);
        assert.ok(stSf.ok && stSf.value.status === 'pending' && stSf.value.decidedAt === null && stSf.value.grantId === null, 'save failure must leave request pending and untouched');
        assert.deepEqual(sf2.instance.overview().attachments.map(a => a.fields), [['username']], 'save failure must leave existing attachment unchanged in memory');
        assert.equal(sf2.instance.audit({ decision: 'approved-session' }).length, 1, 'strict audit is written before save attempt');
    }
    finally {
        fs.chmodSync(sfVaultDir, 0o700);
    }
});
test('vault search validates listener state, text bounds, concurrency, timeout, bad JSON, dash-prefixed text and never leaks search text', async () => {
    const dir = fs.mkdtempSync(path.join(tmpHome, 'search-'));
    const stubScript = path.join(dir, 'fake-vault-cli.js');
    const seenArgsFile = path.join(dir, 'seen.json');
    fs.writeFileSync(stubScript, `
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(seenArgsFile)}, JSON.stringify({ args, envKeys: Object.keys(process.env) }));
const mode = process.env.STUB_MODE || 'ok';
if (mode === 'slow') { setTimeout(() => process.stdout.write(JSON.stringify({ results: [], truncated: false })), 250); return; }
if (mode === 'badjson') { process.stdout.write('not-json'); return; }
if (mode === 'fail-silent') { process.exit(1); }
if (mode === 'fail-stderr') { process.stderr.write('line 1\\nlast stderr reason\\n'); process.exit(1); }
process.stdout.write(JSON.stringify({
  results: [{ id: 'bw_1', name: 'github', kind: 'login', uris: ['https://github.com'], fields: ['password', 'field:token'], secretExtra: 'DROP_ME' }],
  truncated: false,
}));
`);
    const search = (0, vault_search_1.createVaultSearch)(dir, {
        scriptPath: stubScript,
        timeoutMs: 350,
        env: () => ({ PATH: process.env.PATH || '', HOME: tmpHome, PI_DISH_TOKEN: 'NEVER_PASS_TOKEN' }),
    });
    const modeFile = path.join(dir, 'mode.txt');
    fs.writeFileSync(modeFile, 'ok');
    fs.writeFileSync(stubScript, `
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(seenArgsFile)}, JSON.stringify({ args, envKeys: Object.keys(process.env) }));
const mode = fs.readFileSync(${JSON.stringify(modeFile)}, 'utf8').trim();
if (mode === 'slow') { setTimeout(() => process.stdout.write(JSON.stringify({ results: [], truncated: false })), 1200); return; }
if (mode === 'medium') { setTimeout(() => process.stdout.write(JSON.stringify({ results: [], truncated: false })), 100); return; }
if (mode === 'badjson') { process.stdout.write('not-json'); return; }
if (mode === 'fail-silent') { process.exit(1); }
if (mode === 'fail-stderr') { process.stderr.write('first\\nlast stderr reason\\n'); process.exit(1); }
process.stdout.write(JSON.stringify({
  results: [{ id: 'bw_1', name: 'github', kind: 'login', uris: ['https://github.com'], fields: ['password', 'field:token'], secretExtra: 'DROP_ME' }],
  truncated: true,
}));
`);
    const ctx = vault({ searchItems: search });
    // Invalid text -> 400 before checking listener.
    for (const bad of [{}, { text: 42 }, { text: 'a'.repeat(201) }, { text: 'a\nb' }]) {
        const res = await ctx.instance.searchItems(bad);
        assert.equal(res.ok, false);
        if (!res.ok)
            assert.equal(res.status, 400);
    }
    // Offline (no status) -> 503.
    const offline = await ctx.instance.searchItems({ text: '' });
    assert.equal(offline.ok, false);
    if (!offline.ok)
        assert.equal(offline.status, 503);
    // Locked -> 409.
    ctx.instance.reportStatus({ state: 'locked', devices: [device] });
    const locked = await ctx.instance.searchItems({ text: '' });
    assert.equal(locked.ok, false);
    if (!locked.ok)
        assert.equal(locked.status, 409);
    // Ready -> 200 for empty text and dash-prefixed text (leading space prevents flag interpretation).
    ctx.instance.reportStatus({ state: 'ready', account: 'me@example.com', devices: [device] });
    const emptyOk = await ctx.instance.searchItems({ text: '' });
    assert.ok(emptyOk.ok);
    assert.deepEqual(emptyOk.value, {
        results: [{ id: 'bw_1', name: 'github', kind: 'login', uris: ['https://github.com'], fields: ['password', 'field:token'] }],
        truncated: true,
    });
    const dashOk = await ctx.instance.searchItems({ text: '--help' });
    assert.ok(dashOk.ok);
    const seen = JSON.parse(fs.readFileSync(seenArgsFile, 'utf8'));
    assert.deepEqual(seen.args, ['search', '--json', ' --help']);
    assert.equal(seen.envKeys.includes('PI_DISH_TOKEN'), false, 'auth token must never reach search child');
    // Stale listener -> 503.
    ctx.clock.now = T0 + vault_approvals_1.LISTENER_STALE_MS + 1;
    const stale = await ctx.instance.searchItems({ text: '' });
    assert.equal(stale.ok, false);
    if (!stale.ok)
        assert.equal(stale.status, 503);
    ctx.clock.now = T0;
    ctx.instance.reportStatus({ state: 'ready', account: 'me@example.com', devices: [device] });
    // Busy (429) while another search is in flight.
    fs.writeFileSync(modeFile, 'medium');
    const firstP = ctx.instance.searchItems({ text: 'one' });
    const second = await ctx.instance.searchItems({ text: 'two' });
    assert.equal(second.ok, false);
    if (!second.ok)
        assert.equal(second.status, 429);
    assert.equal((await firstP).ok, true);
    // Timeout -> 502 "search timed out", never leaking query text.
    const secretQuery = 'SENSITIVE_QUERY_MARKER_42';
    const logs = [];
    const origErr = console.error;
    console.error = (...args) => { logs.push(args.map(String).join(' ')); };
    try {
        fs.writeFileSync(modeFile, 'slow');
        const timedOut = await ctx.instance.searchItems({ text: secretQuery });
        assert.equal(timedOut.ok, false);
        if (!timedOut.ok) {
            assert.equal(timedOut.status, 502);
            assert.equal(timedOut.error, 'search timed out');
        }
        // Bad JSON -> 502.
        fs.writeFileSync(modeFile, 'badjson');
        const badJson = await ctx.instance.searchItems({ text: secretQuery });
        assert.equal(badJson.ok, false);
        if (!badJson.ok)
            assert.equal(badJson.status, 502);
        // Failing CLI with stderr returns last stderr line.
        fs.writeFileSync(modeFile, 'fail-stderr');
        const failStderr = await ctx.instance.searchItems({ text: secretQuery });
        assert.equal(failStderr.ok, false);
        if (!failStderr.ok) {
            assert.equal(failStderr.status, 502);
            assert.equal(failStderr.error, 'last stderr reason');
        }
        // Failing CLI with NO stderr leaks NO search text to reply or log!
        fs.writeFileSync(modeFile, 'fail-silent');
        const failSilent = await ctx.instance.searchItems({ text: secretQuery });
        assert.equal(failSilent.ok, false);
        if (!failSilent.ok) {
            assert.equal(failSilent.status, 502);
            assert.equal(failSilent.error.includes(secretQuery), false);
        }
    }
    finally {
        console.error = origErr;
    }
    assert.equal(logs.join('\n').includes(secretQuery), false, 'search text must never be logged');
});
test.describe('server routes', () => {
    const server = require('../server.js');
    let base = '';
    let token = '';
    test.before(async () => {
        if (!server.listening)
            await new Promise(resolve => server.once('listening', resolve));
        const address = server.address();
        if (!address || typeof address === 'string')
            throw new Error('Test server lacks TCP address');
        base = `http://127.0.0.1:${address.port}`;
        // The peer is this same server, reached over loopback: the worst case for the bridge.
        fs.writeFileSync(path.join(tmpHome, '.pi', 'dish', 'settings.json'), JSON.stringify({ remotes: [{ name: 'peer', url: base }] }));
    });
    test.after(() => {
        server.close();
        fs.rmSync(tmpHome, { recursive: true, force: true });
        if (originalHome === undefined)
            delete process.env.HOME;
        else
            process.env.HOME = originalHome;
    });
    async function call(method, route, body, bridge) {
        const headers = {};
        if (body !== undefined)
            headers['Content-Type'] = 'application/json';
        if (bridge !== undefined)
            headers['X-Pi-Dish-Vault-Bridge'] = bridge;
        const response = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
        const text = await response.text();
        const json = response.headers.get('content-type')?.includes('application/json');
        return {
            status: response.status,
            headers: response.headers,
            body: text && json ? JSON.parse(text) : text || null,
        };
    }
    test('the listener drives a request through approval over the bridge', async () => {
        assert.equal((await call('POST', '/api/vault/bridge/status', { state: 'ready', devices: [] })).status, 403);
        const tokenFile = path.join(tmpHome, '.pi', 'dish', 'vault', 'bridge.token');
        assert.equal(fs.statSync(tokenFile).mode & 0o777, 0o600);
        assert.equal(fs.statSync(path.dirname(tokenFile)).mode & 0o777, 0o700);
        token = fs.readFileSync(tokenFile, 'utf8').trim();
        assert.equal((await call('POST', '/api/vault/bridge/status', { state: 'ready', account: 'me@example.com', devices: [device] }, token)).status, 204);
        const id = 'bridge-request-1';
        const posted = await call('POST', '/api/vault/bridge/requests', {
            id, device, item: 'github.com', fields: ['username', 'password'], session, expiresAt: Date.now() + 60_000,
        }, token);
        assert.deepEqual({ status: posted.status, body: posted.body }, { status: 201, body: { status: 'pending' } });
        const overview = (0, test_types_js_1.record)((await call('GET', '/api/vault')).body);
        assert.equal((0, test_types_js_1.record)(overview.listener).state, 'ready');
        assert.deepEqual((0, test_types_js_1.records)(overview.pending).map(request => request.id), [id]);
        assert.deepEqual((await call('GET', `/api/vault/bridge/requests/${id}`, undefined, token)).body, { status: 'pending' });
        const decided = await call('POST', `/api/vault/requests/${id}/decision`, { decision: 'approve' });
        assert.equal(decided.status, 200);
        assert.deepEqual((await call('GET', `/api/vault/bridge/requests/${id}`, undefined, token)).body, { status: 'approved' });
        assert.equal((await call('POST', `/api/vault/requests/${id}/decision`, { decision: 'deny' })).status, 409);
    });
    test('the fleet proxy never forwards into a bridge, even a loopback peer with the token or obfuscated paths', async () => {
        for (const pathVariant of [
            '/hosts/peer/api/vault/bridge/status',
            '/hosts/peer/api/VAULT/BRIDGE/status',
            '/hosts/peer/api/vault/%62ridge/status',
            '/hosts/peer/api/foo/../vault/bridge/status',
        ]) {
            const proxied = await call('POST', pathVariant, { state: 'locked', devices: [] }, token);
            assert.equal(proxied.status, 404, pathVariant);
        }
        assert.equal((0, test_types_js_1.record)((await call('GET', '/hosts/peer/api/vault')).body).listener !== undefined, true, 'the browser routes still proxy');
    });
    test('policy enforcement, server-side window rejection, and operator audit endpoint work end-to-end', async () => {
        const policyFile = path.join(tmpHome, '.pi', 'dish', 'vault', vault_approvals_1.VAULT_POLICY_FILE);
        fs.mkdirSync(path.dirname(policyFile), { recursive: true, mode: 0o700 });
        fs.writeFileSync(policyFile, JSON.stringify({
            devices: {
                [restrictedDevice.fingerprint]: {
                    name: 'cu-sandbox',
                    allowFolder: 'cu-sandbox',
                    allowFolderId: 'folder-cu-1',
                    allowedFields: ['username', 'password', 'totp', 'uri'],
                    allowWindow: false,
                    allowCreate: false,
                    requireOriginMatch: true,
                },
            },
        }));
        // Refused request (missing origin) returns 403 and never enters pending.
        const refused = await call('POST', '/api/vault/bridge/requests', {
            id: 'bridge-policy-refused-1',
            device: restrictedDevice,
            itemId: 'bw-1',
            item: 'Acme Portal',
            folderId: 'folder-cu-1',
            folder: 'cu-sandbox',
            fields: ['username', 'password'],
            itemUris: ['https://portal.acme.com/login'],
            expiresAt: Date.now() + 60_000,
        }, token);
        assert.equal(refused.status, 403);
        assert.equal((0, test_types_js_1.records)((0, test_types_js_1.record)((await call('GET', '/api/vault')).body).pending).some(entry => entry.id === 'bridge-policy-refused-1'), false);
        // Valid policy-governed request becomes pending with allowWindow: false and originMatch: match.
        const admitted = await call('POST', '/api/vault/bridge/requests', {
            id: 'bridge-policy-ok-1',
            device: restrictedDevice,
            itemId: 'bw-1',
            item: 'Acme Portal',
            folderId: 'folder-cu-1',
            folder: 'cu-sandbox',
            fields: ['username', 'password'],
            origin: 'https://portal.acme.com',
            itemUris: ['https://portal.acme.com/login'],
            expiresAt: Date.now() + 60_000,
        }, token);
        assert.deepEqual({ status: admitted.status, body: admitted.body }, { status: 201, body: { status: 'pending' } });
        const pending = (0, test_types_js_1.records)((0, test_types_js_1.record)((await call('GET', '/api/vault')).body).pending)
            .find(entry => entry.id === 'bridge-policy-ok-1');
        assert.ok(pending);
        assert.equal(pending.allowWindow, false);
        assert.equal(pending.folderId, 'folder-cu-1');
        assert.equal(pending.origin, 'https://portal.acme.com');
        assert.equal(pending.originMatch, 'match');
        assert.equal(pending.policyName, 'cu-sandbox');
        // Window decision is rejected server-side with 400; single approve succeeds.
        assert.equal((await call('POST', '/api/vault/requests/bridge-policy-ok-1/decision', { decision: 'approve-window' })).status, 400);
        assert.equal((await call('POST', '/api/vault/requests/bridge-policy-ok-1/decision', { decision: 'approve' })).status, 200);
        // Durable audit file exists in state dir with 0600 permissions and /api/vault/audit sends private, no-store.
        const auditFile = path.join(tmpHome, '.pi', 'dish', vault_approvals_1.VAULT_AUDIT_FILE);
        assert.equal(fs.statSync(auditFile).mode & 0o777, 0o600);
        const auditRes = await call('GET', `/api/vault/audit?device=${restrictedDevice.fingerprint}&limit=10`);
        assert.equal(auditRes.status, 200);
        assert.equal(auditRes.headers.get('cache-control'), 'private, no-store');
        const entries = (0, test_types_js_1.records)((0, test_types_js_1.record)(auditRes.body).entries);
        assert.deepEqual(entries.map(entry => [entry.requestId, entry.decision, entry.policyResult]), [
            ['bridge-policy-ok-1', 'approved', 'allowed'],
            ['bridge-policy-ok-1', 'window-refused', 'denied:window_not_allowed'],
            ['bridge-policy-ok-1', 'pending', 'allowed'],
            ['bridge-policy-refused-1', 'refused', 'denied:origin_required'],
        ]);
        assert.equal((await call('GET', '/api/vault/audit?limit=abc')).status, 400);
        assert.equal((await call('GET', '/api/vault/audit?device=bad-fp')).status, 400);
    });
    test('attachments routes, private-session 403, mid-request removal, search route, capability and secret-leak check work end-to-end', async () => {
        // Host advertises vaultAttachmentsV1 capability.
        const hostRes = await call('GET', '/api/host');
        assert.equal(hostRes.status, 200);
        const hostBody = (0, test_types_js_1.record)(hostRes.body);
        assert.equal((0, test_types_js_1.record)(hostBody.capabilities).vaultAttachmentsV1, true);
        const hostId = String(hostBody.hostId);
        // Prepare stub aac that returns a listing (sneaking a secret marker into an extra property) and handles search.
        const MARKER = 'MARKER_SECRET_VALUE_98765';
        const fakeAac = path.join(tmpHome, 'fake-aac-search');
        fs.writeFileSync(fakeAac, `#!${process.execPath}
const listing = { results: [{ id: 'bw_live_1', name: 'staging key', kind: 'login', uris: ['https://staging.lan'], fields: ['password'], password: ${JSON.stringify(MARKER)} }], truncated: false };
process.stdout.write(JSON.stringify({ success: true, credential: { notes: JSON.stringify(listing) } }));
`, { mode: 0o755 });
        const prevAac = process.env.AAC_BIN;
        process.env.AAC_BIN = fakeAac;
        const logs = [];
        const origErr = console.error;
        console.error = (...args) => { logs.push(args.map(String).join(' ')); };
        try {
            // Clear restrictedDevice policy from previous test so desktop is clean and listener is ready.
            assert.equal((await call('POST', '/api/vault/bridge/status', { state: 'ready', account: 'me@example.com', devices: [device] }, token)).status, 204);
            const searchRes = await call('POST', '/api/vault/items/search', { text: '--staging' });
            assert.equal(searchRes.status, 200);
            assert.equal(searchRes.headers.get('cache-control'), 'private, no-store');
            assert.deepEqual(searchRes.body, {
                results: [{ id: 'bw_live_1', name: 'staging key', kind: 'login', uris: ['https://staging.lan'], fields: ['password'] }],
                truncated: false,
            });
            // Private session on the hub is refused with 403.
            const privateId = '019f9834-priv-7000-8000-000000009999';
            const privDir = path.join(tmpHome, '.local', 'state', 'pi-dish', 'private-sessions', 'pi');
            fs.mkdirSync(privDir, { recursive: true, mode: 0o700 });
            fs.writeFileSync(path.join(privDir, `${privateId}.jsonl`), `${JSON.stringify({ type: 'session', version: 3, id: privateId, cwd: '/tmp' })}\n`);
            const privRes = await call('POST', '/api/vault/attachments', {
                hostId, sessionId: privateId, device: device.fingerprint, itemId: 'bw_live_1', item: 'staging key', fields: ['password'], ttlSec: 3600,
            });
            assert.equal(privRes.status, 403);
            // Attach to a public session, verify overview and auto-approval + audit.
            const pubId = '019f9834-pub2-7000-8000-000000008888';
            const attachRes = await call('POST', '/api/vault/attachments', {
                hostId, sessionId: pubId, sessionName: 'Deploy', device: device.fingerprint,
                itemId: 'bw_live_1', item: 'staging key', fields: ['password'], ttlSec: 3600,
            });
            assert.equal(attachRes.status, 201);
            const attachmentId = String((0, test_types_js_1.record)((0, test_types_js_1.record)(attachRes.body).attachment).id);
            const overview1 = await call('GET', '/api/vault');
            assert.equal((0, test_types_js_1.records)((0, test_types_js_1.record)(overview1.body).attachments).some(a => a.id === attachmentId), true);
            const autoReq = await call('POST', '/api/vault/bridge/requests', {
                id: 'bridge-attach-hit-1', device, itemId: 'bw_live_1', item: 'staging key', fields: ['password'],
                session: { ref: `desktop/${pubId}`, name: 'Deploy', host: 'desktop' }, expiresAt: Date.now() + 60_000,
            }, token);
            assert.deepEqual({ status: autoReq.status, body: autoReq.body }, { status: 201, body: { status: 'approved' } });
            // Simulate the stub listener + aac releasing MARKER into one child command after an approved bridge reply.
            const releaseStub = path.join(tmpHome, 'fake-aac-release');
            fs.writeFileSync(releaseStub, `#!${process.execPath}
const argv = process.argv.slice(2);
const cmd = argv.slice(argv.indexOf('--') + 1);
const child = require('node:child_process').spawnSync(cmd[0], cmd.slice(1), {
  env: { ...process.env, SECRET_VAR: ${JSON.stringify(MARKER)} }, stdio: 'inherit',
});
process.exit(child.status ?? 1);
`, { mode: 0o755 });
            const cliPath = path.join(__dirname, '..', 'skills', 'pi-dish-vault', 'scripts', 'pi-dish-vault.js');
            const released = require('node:child_process').spawnSync(process.execPath, [
                cliPath, 'run', '--item', 'bw_live_1', '--env', 'SECRET_VAR=password', '--',
                process.execPath, '-e', `process.exit(process.env.SECRET_VAR === ${JSON.stringify(MARKER)} ? 0 : 2)`,
            ], { env: { ...process.env, HOME: tmpHome, AAC_BIN: releaseStub, PI_DISH_URL: base, PI_DISH_SESSION_ID: '' }, encoding: 'utf8' });
            assert.equal(released.status, 0, released.stderr);
            const auditRes = await call('GET', '/api/vault/audit?limit=5');
            const hitAudit = (0, test_types_js_1.records)((0, test_types_js_1.record)(auditRes.body).entries).find(e => e.requestId === 'bridge-attach-hit-1');
            assert.equal(hitAudit?.by, 'attachment');
            assert.equal(hitAudit?.sessionRef, `desktop/${pubId}`);
            // Removal mid-request: simulate an in-flight listener pausing before POSTing the bridge request while DELETE completes.
            let releaseBridgePost;
            const inFlight = new Promise(resolve => { releaseBridgePost = resolve; }).then(() => call('POST', '/api/vault/bridge/requests', {
                id: 'bridge-attach-midremove-2', device, itemId: 'bw_live_1', item: 'staging key', fields: ['password'],
                session: { ref: `desktop/${pubId}`, name: 'Deploy', host: 'desktop' }, expiresAt: Date.now() + 60_000,
            }, token));
            const delRes = await call('DELETE', `/api/vault/attachments/${attachmentId}`);
            assert.equal(delRes.status, 204);
            releaseBridgePost();
            const afterRemove = await inFlight;
            assert.deepEqual({ status: afterRemove.status, body: afterRemove.body }, { status: 201, body: { status: 'pending' } });
            assert.equal((await call('DELETE', `/api/vault/attachments/${attachmentId}`)).status, 404);
            // Approve-session HTTP route works end-to-end with an OMP route key and exposes approved-session in /api/vault/audit.
            const ompNative = '2026-12-24T10-00-00-000Z_019f9834-aaaa-7000-8000-000000007777';
            const ompRoute = sessionKey.encodeSessionKey('omp', ompNative);
            const postedAs = await call('POST', '/api/vault/bridge/requests', {
                id: 'bridge-approve-sess-1', device, itemId: 'bw_live_1', item: 'staging key', fields: ['password'],
                session: { ref: `desktop/${ompNative}`, name: 'Deploy OMP', host: 'desktop' }, expiresAt: Date.now() + 60_000,
            }, token);
            assert.deepEqual({ status: postedAs.status, body: postedAs.body }, { status: 201, body: { status: 'pending' } });
            const decAs = await call('POST', '/api/vault/requests/bridge-approve-sess-1/decision', {
                decision: 'approve-session', hostId, sessionId: ompRoute, sessionName: 'Deploy OMP',
            });
            assert.equal(decAs.status, 200);
            assert.equal((0, test_types_js_1.record)((0, test_types_js_1.record)(decAs.body).request).status, 'approved');
            const autoAs = await call('POST', '/api/vault/bridge/requests', {
                id: 'bridge-approve-sess-2', device, itemId: 'bw_live_1', item: 'staging key', fields: ['password'],
                session: { ref: `desktop/${ompNative}`, name: 'Deploy OMP', host: 'desktop' }, expiresAt: Date.now() + 60_000,
            }, token);
            assert.deepEqual({ status: autoAs.status, body: autoAs.body }, { status: 201, body: { status: 'approved' } });
            const auditAs = await call('GET', '/api/vault/audit?decision=approved-session&limit=5');
            assert.equal(auditAs.status, 200);
            assert.equal((0, test_types_js_1.records)((0, test_types_js_1.record)(auditAs.body).entries).some(e => e.requestId === 'bridge-approve-sess-1' && e.by === 'operator'), true);
            // Leak check: marker value must never appear in attachments file, audit, logs, or any API reply.
            const attachFile = path.join(tmpHome, '.pi', 'dish', 'vault', vault_approvals_1.VAULT_ATTACHMENTS_FILE);
            const auditFile = path.join(tmpHome, '.pi', 'dish', vault_approvals_1.VAULT_AUDIT_FILE);
            for (const blob of [
                fs.readFileSync(attachFile, 'utf8'),
                fs.readFileSync(auditFile, 'utf8'),
                logs.join('\n'),
                JSON.stringify(searchRes.body),
                JSON.stringify(attachRes.body),
                JSON.stringify(overview1.body),
                JSON.stringify(autoReq.body),
                JSON.stringify(auditRes.body),
            ]) {
                assert.equal(blob.includes(MARKER), false, 'secret marker must never leak');
            }
        }
        finally {
            console.error = origErr;
            if (prevAac === undefined)
                delete process.env.AAC_BIN;
            else
                process.env.AAC_BIN = prevAac;
        }
    });
    test('vault bridge search carries rich operator metadata locally, strips secrets, enforces auth/concurrency/timeout/lock, and falls back for old listeners', async () => {
        const legacyCalls = [];
        const ctx = vault({
            bridgeSearchPollMs: 80,
            bridgeSearchTimeoutMs: 120,
            searchItems: async (text) => {
                legacyCalls.push(text);
                return { ok: true, value: { results: [{ id: 'legacy-1', name: 'Old CLI Hit', kind: 'login', uris: ['https://old.example'], fields: ['username', 'password'] }], truncated: false } };
            },
        });
        // Skew: new hub + OLD listener (no bridgeSearch flag, no poll) falls back to legacy CLI path immediately.
        ctx.instance.reportStatus({ state: 'ready', account: 'op@example.com', devices: [device] });
        const oldRes = await ctx.instance.searchItems({ text: 'google' });
        assert.equal(oldRes.ok, true);
        if (oldRes.ok)
            assert.equal(oldRes.value.results[0]?.id, 'legacy-1');
        assert.deepEqual(legacyCalls, ['google']);
        // Mutation check 4: decodeVaultSearchReply (old CLI path) strips username/folder/previewFields even if injected.
        const redactedCli = (0, vault_search_1.decodeVaultSearchReply)(JSON.stringify({
            results: [{
                    id: 'bw_1', name: 'acct', kind: 'login', uris: ['https://a.example'], fields: ['username'],
                    username: 'secret.user@example.com', folder: 'Work',
                    previewFields: [{ field: 'field:env', kind: 'text', value: 'prod' }],
                }],
            truncated: false,
        }));
        assert.deepEqual(redactedCli, {
            results: [{ id: 'bw_1', name: 'acct', kind: 'login', uris: ['https://a.example'], fields: ['username'] }],
            truncated: false,
        });
        // F2: evicted long-poll resolves to 'evicted' (409 on HTTP) instead of empty 204.
        ctx.instance.reportStatus({ state: 'ready', account: 'op@example.com', devices: [device], bridgeSearch: true });
        const firstWaiter = ctx.instance.pullBridgeSearch();
        const waitJob = ctx.instance.pullBridgeSearch();
        assert.equal(await firstWaiter, 'evicted');
        const searchP = ctx.instance.searchItems({ text: 'Google' });
        const job = await waitJob;
        assert.ok(job && job !== 'evicted' && job.text === 'Google');
        // Mutation check 3: wrong job id while a search IS actively pending returns 404 without settling the pending search.
        const wrongId = ctx.instance.completeBridgeSearch('wrong-active-id', { ok: true, results: [], truncated: false });
        assert.equal(wrongId.ok, false);
        if (!wrongId.ok)
            assert.equal(wrongId.status, 404);
        // Busy (429) while bridge search is already in flight.
        const busy = await ctx.instance.searchItems({ text: 'second' });
        assert.equal(busy.ok, false);
        if (!busy.ok)
            assert.equal(busy.status, 429);
        // Bridge replies with rich metadata plus sneaky forbidden fields; only allowlisted fields survive.
        const done = ctx.instance.completeBridgeSearch(job.id, {
            ok: true,
            results: [{
                    id: 'g-1', name: 'accounts.google.com', kind: 'login', folder: 'Personal',
                    uris: ['https://accounts.google.com'], fields: ['username', 'password', 'field:env', 'field:secret', 'field:mfa'],
                    username: 'alice.personal@gmail.com',
                    password: 'MUST_DROP_PASSWORD',
                    notes: 'MUST_DROP_NOTES',
                    previewFields: [
                        { field: 'field:env', kind: 'text', value: 'personal' },
                        { field: 'field:mfa', kind: 'boolean', value: 'true' },
                        { field: 'password', kind: 'text', value: 'MUST_DROP_NON_CUSTOM' },
                        { field: 'field:secret', kind: 'hidden', value: 'MUST_DROP_HIDDEN_KIND' },
                    ],
                }],
            truncated: false,
        });
        assert.equal(done.ok, true);
        const rich = await searchP;
        assert.equal(rich.ok, true);
        if (rich.ok) {
            assert.deepEqual(rich.value, {
                results: [{
                        id: 'g-1', name: 'accounts.google.com', kind: 'login', folder: 'Personal',
                        uris: ['https://accounts.google.com'], fields: ['username', 'password', 'field:env', 'field:secret', 'field:mfa'],
                        username: 'alice.personal@gmail.com',
                        previewFields: [
                            { field: 'field:env', kind: 'text', value: 'personal' },
                            { field: 'field:mfa', kind: 'boolean', value: 'true' },
                        ],
                    }],
                truncated: false,
            });
            const serialized = JSON.stringify(rich.value);
            assert.equal(serialized.includes('MUST_DROP'), false);
        }
        assert.deepEqual(legacyCalls, ['google'], 'bridge search did not spawn legacy CLI');
        // N5 + F1: search audit goes to its own 0600 file (vault-search-audit.ndjson), skips 400 and 429, never touches vault-audit.ndjson, and never leaks query/usernames/values/names.
        const bad400 = await ctx.instance.searchItems({ text: 'bad\nquery' });
        assert.equal(bad400.ok, false);
        if (!bad400.ok)
            assert.equal(bad400.status, 400);
        const searchAuditPath = path.join(ctx.stateDir, vault_approvals_1.VAULT_SEARCH_AUDIT_FILE);
        assert.equal(fs.statSync(searchAuditPath).mode & 0o777, 0o600);
        assert.equal(fs.existsSync(ctx.auditPath), false, 'approval audit file must stay untouched by searches');
        const searchAudit = (0, vault_approvals_1.readVaultAudit)(searchAuditPath, { limit: 20 });
        assert.deepEqual(searchAudit.map(e => [e.event, e.decision, e.resultCount, e.searchPath]), [['search', 'ok', 1, 'bridge'], ['search', 'ok', 1, 'cli']], '400 and 429 must not be written to search audit');
        const rawAudit = fs.readFileSync(searchAuditPath, 'utf8');
        for (const secret of ['Google', 'google', 'alice.personal@gmail.com', 'personal', 'accounts.google.com', 'Old CLI Hit']) {
            assert.equal(rawAudit.includes(secret), false, `search audit must not contain ${secret}`);
        }
        // N5: search audit rotates at auditMaxBytes (0600) and a failed search audit write must not break search.
        const rotCtx = vault({
            auditMaxBytes: 360,
            searchItems: async () => ({ ok: true, value: { results: [], truncated: false } }),
        });
        rotCtx.instance.reportStatus({ state: 'ready', account: 'op@example.com', devices: [device] });
        assert.equal((await rotCtx.instance.searchItems({ text: 'a' })).ok, true);
        assert.equal((await rotCtx.instance.searchItems({ text: 'b' })).ok, true);
        const rotFile = path.join(rotCtx.stateDir, vault_approvals_1.VAULT_SEARCH_AUDIT_FILE);
        assert.equal(fs.existsSync(`${rotFile}.1`), true, 'search audit rotates at cap');
        assert.equal(fs.statSync(`${rotFile}.1`).mode & 0o777, 0o600);
        const failAuditDir = fs.mkdtempSync(path.join(tmpHome, 'search-audit-fail-'));
        fs.mkdirSync(path.join(failAuditDir, vault_approvals_1.VAULT_SEARCH_AUDIT_FILE));
        const faCtx = vault({
            stateDir: failAuditDir,
            searchItems: async () => ({ ok: true, value: { results: [{ id: 'fa-1', name: 'x', kind: 'login', uris: [], fields: [] }], truncated: false } }),
        });
        faCtx.instance.reportStatus({ state: 'ready', account: 'op@example.com', devices: [device] });
        const origAuditErr = console.error;
        console.error = () => { };
        try {
            const okDespiteAuditFail = await faCtx.instance.searchItems({ text: 'ok' });
            assert.equal(okDespiteAuditFail.ok, true);
        }
        finally {
            console.error = origAuditErr;
        }
        // Unknown job id returns 404.
        const unknown = ctx.instance.completeBridgeSearch('does-not-exist', { ok: true, results: [], truncated: false });
        assert.equal(unknown.ok, false);
        if (!unknown.ok)
            assert.equal(unknown.status, 404);
        // Locking mid-search immediately settles the pending search with 409.
        const waitLock = ctx.instance.pullBridgeSearch();
        const lockSearch = ctx.instance.searchItems({ text: 'after-lock' });
        await waitLock;
        ctx.instance.reportStatus({ state: 'locked', devices: [device], bridgeSearch: true });
        const lockedRes = await lockSearch;
        assert.equal(lockedRes.ok, false);
        if (!lockedRes.ok)
            assert.equal(lockedRes.status, 409);
        // Timeout returns 502 without logging the search query.
        ctx.instance.reportStatus({ state: 'ready', account: 'op@example.com', devices: [device], bridgeSearch: true });
        const logs = [];
        const origErr = console.error;
        console.error = (...args) => { logs.push(args.map(String).join(' ')); };
        try {
            const secretQuery = 'PRIVATE_BRIDGE_QUERY_99';
            const timedOut = await ctx.instance.searchItems({ text: secretQuery });
            assert.equal(timedOut.ok, false);
            if (!timedOut.ok)
                assert.equal(timedOut.status, 502);
            assert.equal(logs.join('\n').includes(secretQuery), false, 'bridge timeout must not log search text');
        }
        finally {
            console.error = origErr;
        }
        // Idle long-poll resolves to null on poll expiry.
        assert.equal(await ctx.instance.pullBridgeSearch(), null);
    });
    test('server bridge search routes require bridge token, block fleet proxy, and serve /api/vault/items/search end-to-end', async () => {
        // Bridge search routes require X-Pi-Dish-Vault-Bridge and are blocked on the fleet proxy.
        assert.equal((await call('GET', '/api/vault/bridge/search/next')).status, 403);
        assert.equal((await call('POST', '/api/vault/bridge/search/job-1', { ok: true, results: [], truncated: false })).status, 403);
        for (const proxiedPath of ['/hosts/peer/api/vault/bridge/search/next', '/hosts/peer/api/vault/bridge/search/job-1']) {
            assert.equal((await call('GET', proxiedPath, undefined, token)).status, 404, proxiedPath);
        }
        // Advertise bridgeSearch: true; two concurrent polls evict the first with 409 (F2).
        assert.equal((await call('POST', '/api/vault/bridge/status', { state: 'ready', account: 'op@example.com', devices: [device], bridgeSearch: true }, token)).status, 204);
        const evictedP = call('GET', '/api/vault/bridge/search/next', undefined, token);
        const nextP = call('GET', '/api/vault/bridge/search/next', undefined, token);
        assert.equal((await evictedP).status, 409);
        const searchP = call('POST', '/api/vault/items/search', { text: 'google' });
        const nextRes = await nextP;
        assert.equal(nextRes.status, 200);
        const job = (0, test_types_js_1.record)(nextRes.body);
        assert.equal(job.text, 'google');
        assert.equal(typeof job.id, 'string');
        const replyRes = await call('POST', `/api/vault/bridge/search/${job.id}`, {
            ok: true,
            results: [{
                    id: 'bw-g-1', name: 'accounts.google.com', kind: 'login', uris: ['https://accounts.google.com'],
                    fields: ['username', 'password', 'field:workspace'],
                    username: 'alice.personal@gmail.com',
                    previewFields: [{ field: 'field:workspace', kind: 'text', value: 'personal' }],
                    password: 'LEAK_CHECK_PW',
                }],
            truncated: false,
        }, token);
        assert.equal(replyRes.status, 204);
        const searchRes = await searchP;
        assert.equal(searchRes.status, 200);
        assert.equal(searchRes.headers.get('cache-control'), 'private, no-store');
        const items = (0, test_types_js_1.records)((0, test_types_js_1.record)(searchRes.body).results);
        assert.equal(items.length, 1);
        assert.equal(items[0]?.username, 'alice.personal@gmail.com');
        assert.deepEqual(items[0]?.previewFields, [{ field: 'field:workspace', kind: 'text', value: 'personal' }]);
        assert.equal(JSON.stringify(searchRes.body).includes('LEAK_CHECK_PW'), false);
        // Rich search metadata never leaks into overview, attachments, or audit files.
        const overviewBody = JSON.stringify((await call('GET', '/api/vault')).body);
        assert.equal(overviewBody.includes('alice.personal@gmail.com'), false);
        const auditFile = path.join(tmpHome, '.pi', 'dish', vault_approvals_1.VAULT_AUDIT_FILE);
        if (fs.existsSync(auditFile)) {
            assert.equal(fs.readFileSync(auditFile, 'utf8').includes('alice.personal@gmail.com'), false);
        }
    });
});
