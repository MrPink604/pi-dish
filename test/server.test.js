// Generated test/tool from test/server.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * API tests for server.js against a fixture session JSONL.
 *
 * HOME is pointed at a temp dir before the server module loads, so both the
 * historical-session scan (~/.pi/agent/sessions) and the bridge registry
 * (~/.pi/dish/sessions) read from the fixture instead of the real machine.
 *
 * Run with: npm test
 */
const test_types_js_1 = require("./test-types.js");
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const express = require("express");
const static_assets_js_1 = require("../lib/static-assets.js");
const tool_event_stream_js_1 = require("../lib/tool-event-stream.js");
const helper_refs_js_1 = require("../lib/helper-refs.js");
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-test-'));
process.env.HOME = tmpHome;
process.env.PORT = '0'; // random free port
// A shell spawned by a running pi-dish inherits that server's HOST/PORT and
// PI_DISH_* env, which otherwise decides what this suite's own server binds,
// advertises and enables. Pin the bind address and drop every inherited
// value the tests assert defaults for.
process.env.HOST = '127.0.0.1';
for (const key of ['PI_DISH_URL', 'PI_DISH_SHARE_PORT', 'PI_DISH_SHARE_HOST',
    'PI_DISH_SHARE_BASE_URL', 'PI_DISH_TERMINAL'])
    delete process.env[key];
// Live Prime rows come from the resident daemon roster, whose socket lives
// outside HOME. Pin a missing path under this suite's temp HOME so a real
// daemon can never contribute accidental active rows.
process.env.PRIME_AGENT_DAEMON_SOCKET = path.join(tmpHome, 'no-prime-daemon.sock');
process.env.PI_DISH_AGY_COMMAND = path.join(tmpHome, 'no-agy');
process.env.PI_DISH_OMP_COMMAND = `${process.execPath} ${path.join(__dirname, 'fixtures', 'fake-omp-export.js')}`;
const IDLE_CHILD = path.join(__dirname, 'fixtures', 'idle-child.js');
const SERVER_URL_HOST = path.join(__dirname, 'fixtures', 'server-url-host.js');
// The runtime pid-fallback (describeRuntime → findPaneByPid) scans every tmux
// server under the tmpdir; point it at an empty temp dir so a tmux session
// enclosing `npm test` can't leak into the runtime assertions below.
process.env.TMUX_TMPDIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-test-tmux-'));
const { encodeSessionKey } = require('../lib/session-key');
const SESSION_ID = '2026-07-04T10-00-00-abcdef12';
const OMP_SESSION_ID = 'omp-prefix-real';
const OMP_ROUTE_ID = encodeSessionKey('omp', (0, test_types_js_1.nativeId)(OMP_SESSION_ID));
const ompCwd = path.join(tmpHome, 'workspace', 'omp-project');
const ompSessionFile = path.join(tmpHome, '.omp', 'agent', 'sessions', 'project', `${OMP_SESSION_ID}.jsonl`);
const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const TINY_PNG = Buffer.from(TINY_PNG_BASE64, 'base64');
const sessionDir = path.join(tmpHome, '.pi', 'agent', 'sessions', '--home-user-proj--');
fs.mkdirSync(sessionDir, { recursive: true });
const entries = [
    { type: 'session', cwd: '/home/user/proj', timestamp: '2026-07-04T10:00:00.000Z' },
    { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'hello alpha' }], timestamp: '2026-07-04T10:00:01.000Z' } },
    { type: 'message', message: { role: 'assistant', content: [
                { type: 'text', text: 'bravo reply with **markdown**' },
                { type: 'toolCall', id: 'tc1', name: 'Bash', arguments: { command: 'ls' } },
            ], usage: { input: 100, output: 40, cacheRead: 10, cacheWrite: 5, totalTokens: 1234, cost: { total: 0.03 } }, timestamp: '2026-07-04T10:00:02.000Z' } },
    { type: 'message', id: 'img00001', message: { role: 'toolResult', content: [
                { type: 'text', text: 'charlie output' },
                { type: 'image', data: TINY_PNG_BASE64, mimeType: 'image/png' },
            ], timestamp: '2026-07-04T10:00:03.000Z' } },
    { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'delta question alpha' }], timestamp: '2026-07-04T10:00:04.000Z' } },
    // The last assistant entry carries an entry id (per-message share links)
    // and real response timing: message.timestamp = start (ms epoch),
    // entry timestamp = end → 2s for 60 output tokens.
    { type: 'message', id: 'ent5', timestamp: '2026-07-04T10:00:05.000Z', message: { role: 'assistant', provider: 'test', model: 'selected-model', responseModel: 'routed-model', content: [{ type: 'text', text: 'echo final' }], usage: { input: 200, output: 60, cacheRead: 0, cacheWrite: 0, totalTokens: 1234, providerRaw: 'do not expose', cost: { total: 0.02, providerRaw: 99 } }, timestamp: Date.parse('2026-07-04T10:00:03.000Z') } },
];
const SESSION_FILE = path.join(sessionDir, `${SESSION_ID}.jsonl`);
fs.writeFileSync(SESSION_FILE, entries.map(e => JSON.stringify(e)).join('\n') + '\n');
// Nested generic session.jsonl, matching alternative launcher layouts. Its
// authoritative identity comes from the core Pi header and its native
// parentSession relationship points at the ordinary fixture above.
const NESTED_SESSION_ID = 'nested-core-child';
const NESTED_SESSION_FILE = path.join(sessionDir, SESSION_ID, 'scope-a', 'run-0', 'session.jsonl');
fs.mkdirSync(path.dirname(NESTED_SESSION_FILE), { recursive: true });
fs.writeFileSync(NESTED_SESSION_FILE, [
    { type: 'session', version: 3, id: NESTED_SESSION_ID, cwd: '/home/user/proj', parentSession: SESSION_FILE, timestamp: '2026-07-04T10:10:00.000Z' },
    { type: 'message', id: 'nested-u1', parentId: null, timestamp: '2026-07-04T10:10:01.000Z', message: { role: 'user', content: [{ type: 'text', text: 'nested peer question' }] } },
].map(e => JSON.stringify(e)).join('\n') + '\n');
// Repetitive but realistically large chat payload for wire-size assertions.
// Kept in its own session so cursor/count tests on SESSION_ID stay stable.
const BANDWIDTH_ID = '2026-07-04T10-30-00-bandwidth';
fs.writeFileSync(path.join(sessionDir, `${BANDWIDTH_ID}.jsonl`), [
    { type: 'session', cwd: '/home/user/proj', timestamp: '2026-07-04T10:30:00.000Z' },
    { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'measure chat transfer' }], timestamp: '2026-07-04T10:30:01.000Z' } },
    { type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: ('repeated transcript content '.repeat(2500)) }], timestamp: '2026-07-04T10:30:02.000Z' } },
].map(e => JSON.stringify(e)).join('\n') + '\n');
// Second fixture whose cwd exists on disk — exercises /files fuzzy search
// and the /file mention viewer (tool calls referencing a deep file plus a
// scratch file outside the cwd; secret.txt sits outside the session's reach).
const REAL_CWD_ID = '2026-07-04T11-00-00-bbccdd34';
const realCwd = path.join(tmpHome, 'workspace', 'proj-alpha');
const deepDir = path.join(realCwd, 'deep', 'nest');
const scratchDir = path.join(tmpHome, 'scratch');
fs.mkdirSync(path.join(realCwd, 'src'), { recursive: true });
fs.mkdirSync(deepDir, { recursive: true });
fs.mkdirSync(scratchDir, { recursive: true });
fs.writeFileSync(path.join(realCwd, 'src', 'main.js'), 'console.log(1);\n');
fs.writeFileSync(path.join(realCwd, 'README.md'), '# alpha\n');
fs.writeFileSync(path.join(realCwd, 'preview.png'), TINY_PNG);
fs.writeFileSync(path.join(realCwd, 'large.md'), ('# repeated document\n\nbody text for compression\n'.repeat(3000)));
fs.writeFileSync(path.join(deepDir, 'findings.md'), '# deep findings\n');
fs.writeFileSync(path.join(scratchDir, 'notes.md'), 'scratch notes\n');
fs.writeFileSync(path.join(tmpHome, 'secret.txt'), 'outside the session reach\n');
fs.writeFileSync(path.join(sessionDir, `${REAL_CWD_ID}.jsonl`), [
    { type: 'session', cwd: realCwd, timestamp: '2026-07-04T11:00:00.000Z' },
    { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'hi' }], timestamp: '2026-07-04T11:00:01.000Z' } },
    { type: 'message', message: { role: 'assistant', content: [
                { type: 'toolCall', id: 'tw1', name: 'write', arguments: { path: path.join(deepDir, 'findings.md'), content: '# deep findings\n' } },
                { type: 'toolCall', id: 'tr1', name: 'read', arguments: { path: path.join(scratchDir, 'notes.md') } },
            ], timestamp: '2026-07-04T11:00:02.000Z' } },
].map(e => JSON.stringify(e)).join('\n') + '\n');
// Third fixture: no cwd in the session header, in a dir whose name decodes to
// a nonexistent path — the lossy dir-name decode (every '-' → '/') must not
// be trusted as the cwd in that case.
const NO_CWD_ID = '2026-07-04T12-00-00-ccddeeff';
const bogusDir = path.join(tmpHome, '.pi', 'agent', 'sessions', '--home-user-my-hyphen-proj--');
fs.mkdirSync(bogusDir, { recursive: true });
fs.writeFileSync(path.join(bogusDir, `${NO_CWD_ID}.jsonl`), JSON.stringify({ type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'headerless fixture' }], timestamp: '2026-07-04T12:00:01.000Z' } }) + '\n');
// Fourth fixture: a *valid pi v3 session* (header id + entry ids) — the tree
// branch endpoints open it through pi's own SessionManager, which rejects
// the id-less shorthand the other fixtures use.
const TREE_ID = '2026-07-04T14-00-00-treefix1';
const TREE_FILE = path.join(sessionDir, `${TREE_ID}.jsonl`);
fs.writeFileSync(TREE_FILE, [
    { type: 'session', version: 3, id: 'aaaabbbb-cccc-dddd-eeee-ffff00001111', cwd: '/home/user/proj', timestamp: '2026-07-04T14:00:00.000Z' },
    { type: 'message', id: 'e1', parentId: null, timestamp: '2026-07-04T14:00:01.000Z', message: { role: 'user', content: [{ type: 'text', text: 'first prompt' }], timestamp: '2026-07-04T14:00:01.000Z' } },
    { type: 'message', id: 'e2', parentId: 'e1', timestamp: '2026-07-04T14:00:02.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'first answer' }], timestamp: '2026-07-04T14:00:02.000Z' } },
    { type: 'message', id: 'e3', parentId: 'e2', timestamp: '2026-07-04T14:00:03.000Z', message: { role: 'user', content: [{ type: 'text', text: 'second prompt' }], timestamp: '2026-07-04T14:00:03.000Z' } },
    { type: 'message', id: 'e4', parentId: 'e3', timestamp: '2026-07-04T14:00:04.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'second answer' }], timestamp: '2026-07-04T14:00:04.000Z' } },
].map(e => JSON.stringify(e)).join('\n') + '\n');
// Fifth fixture: an image on a tree branch. Its resource URL must remain
// bound to the JSONL entry after a later append selects a sibling branch.
const IMAGE_TREE_ID = '2026-07-04T14-30-00-imgtree1';
const IMAGE_TREE_FILE = path.join(sessionDir, `${IMAGE_TREE_ID}.jsonl`);
fs.writeFileSync(IMAGE_TREE_FILE, [
    { type: 'session', version: 3, id: 'image-tree-session', cwd: '/home/user/proj', timestamp: '2026-07-04T14:30:00.000Z' },
    { type: 'message', id: 'root0001', parentId: null, message: { role: 'user', content: [{ type: 'text', text: 'show image' }] } },
    { type: 'message', id: 'base0001', parentId: 'root0001', message: { role: 'assistant', content: [{ type: 'text', text: 'reading' }] } },
    { type: 'message', id: 'image001', parentId: 'base0001', message: { role: 'toolResult', content: [
                { type: 'image', data: TINY_PNG_BASE64, mimeType: 'image/png' },
            ] } },
].map(e => JSON.stringify(e)).join('\n') + '\n');
// OMP blob-store fixture: OMP persists image bytes (≥1KB base64) outside the
// JSONL as `data: "blob:sha256:<hex>"` refs, raw bytes content-addressed in
// ~/.omp/agent/blobs/<hex>. The image resource route must serve those bytes
// (decoding the ref as base64 yields garbage) and 404 on a missing blob.
const OMP_BLOB_SESSION_ID = 'omp-blob-image';
const OMP_BLOB_ROUTE_ID = encodeSessionKey('omp', (0, test_types_js_1.nativeId)(OMP_BLOB_SESSION_ID));
const TINY_PNG_SHA256 = crypto.createHash('sha256').update(TINY_PNG).digest('hex');
const ompBlobsDir = path.join(tmpHome, '.omp', 'agent', 'blobs');
fs.mkdirSync(ompBlobsDir, { recursive: true });
fs.writeFileSync(path.join(ompBlobsDir, TINY_PNG_SHA256), TINY_PNG);
const ompBlobSessionFile = path.join(tmpHome, '.omp', 'agent', 'sessions', 'project', `${OMP_BLOB_SESSION_ID}.jsonl`);
fs.mkdirSync(path.dirname(ompBlobSessionFile), { recursive: true });
fs.writeFileSync(ompBlobSessionFile, [
    { type: 'session', version: 3, id: OMP_BLOB_SESSION_ID, cwd: '/home/user/proj' },
    { type: 'message', id: 'blob-u1', parentId: null, message: { role: 'user', content: [{ type: 'text', text: 'screenshot the page' }] } },
    { type: 'message', id: 'blob-t1', parentId: 'blob-u1', message: { role: 'toolResult', toolName: 'browser', content: [
                { type: 'image', data: `blob:sha256:${TINY_PNG_SHA256}`, mimeType: 'image/png' },
                { type: 'image', data: `blob:sha256:${'f'.repeat(64)}`, mimeType: 'image/png' },
            ] } },
].map(e => JSON.stringify(e)).join('\n') + '\n');
// Skills fixture: a global user skill plus a session that reads part of it,
// invokes it explicitly (/skill: block), and greps it (targeted touch).
const SKILL_DIR = path.join(tmpHome, '.pi', 'agent', 'skills', 'demo');
fs.mkdirSync(SKILL_DIR, { recursive: true });
const SKILL_MD = path.join(SKILL_DIR, 'SKILL.md');
const skillBody = [
    '---', 'name: demo', 'description: A demo skill for the skills-view tests.', '---',
    '', '# Demo skill', 'Intro paragraph line.', '',
    '## Section A', ...Array.from({ length: 10 }, (_, i) => `A body line ${i} with some words here.`),
    '', '## Section B (never read)', ...Array.from({ length: 10 }, (_, i) => `B body line ${i} that no read will ever reach in these tests.`),
    '', '## Section C (never read)', ...Array.from({ length: 10 }, (_, i) => `C appendix line ${i} of legacy notes nobody loads.`),
    '',
].join('\n');
fs.writeFileSync(SKILL_MD, skillBody);
// Age the skill so the fixture reads (2026-07-20) map against it, while the
// explicit invocation (2026-07-10) predates it and is excluded from the map.
const skillEdited = new Date('2026-07-15T00:00:00.000Z');
fs.utimesSync(SKILL_MD, skillEdited, skillEdited);
const explicitBlock = `<skill name="demo" location="${SKILL_MD}">\nReferences are relative to ${SKILL_DIR}.\n\n${skillBody}\n</skill>`;
const SKILLS_SESSION_ID = '2026-07-20T09-00-00-skill001';
fs.writeFileSync(path.join(sessionDir, `${SKILLS_SESSION_ID}.jsonl`), [
    { type: 'session', cwd: '/home/user/proj', timestamp: '2026-07-20T09:00:00.000Z' },
    { type: 'model_change', provider: 'anthropic', modelId: 'claude-demo' },
    { type: 'message', id: 'skx1', timestamp: '2026-07-10T09:00:00.000Z', message: { role: 'user', content: [{ type: 'text', text: explicitBlock }] } },
    { type: 'message', id: 'skr1', timestamp: '2026-07-20T09:00:01.000Z', message: { role: 'assistant', content: [
                { type: 'toolCall', id: 'sktc1', name: 'read', arguments: { path: SKILL_MD, offset: 1, limit: 12 } },
            ] } },
    { type: 'message', id: 'skb1', timestamp: '2026-07-20T09:00:02.000Z', message: { role: 'assistant', content: [
                { type: 'toolCall', id: 'sktc2', name: 'bash', arguments: { command: `grep -n Section ${SKILL_MD}` } },
            ] } },
].map(e => JSON.stringify(e)).join('\n') + '\n');
const server = require('../server.js');
const piSDK = require('../lib/pi-sdk');
const tmux = require('../lib/tmux');
const harnessPricing = require('../lib/harness-pricing');
const { invalidateRegistryCache } = require('../lib/bridge-session');
const { processIdentity, processIdentityAlive } = require('../lib/process-identity');
const sessionProvenance = require('../lib/session-provenance');
const { resetPrimeDaemon } = require('../lib/prime-daemon');
const { primeRow, startFakePrimeDaemon } = require('./fixtures/fake-prime-daemon.js');
function responseObject(value) {
    return (0, test_types_js_1.record)(value);
}
function responseArray(value) {
    return (0, test_types_js_1.records)(value);
}
let base = '';
test.before(async () => {
    if (!server.listening)
        await new Promise(resolve => server.once('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string')
        throw new Error('Test server lacks TCP address');
    base = `http://127.0.0.1:${address.port}`;
});
test.after(() => server.close());
test('server readiness leaves publication rendering off the idle path', () => {
    assert.equal(require.cache[require.resolve('../lib/file-page')], undefined);
    assert.equal(require.cache[require.resolve('highlight.js')], undefined);
});
const get = async (requestPath) => {
    const response = await fetch(base + requestPath);
    return { status: response.status, body: responseObject(await response.json()) };
};
const getArray = async (requestPath) => {
    const response = await fetch(base + requestPath);
    return { status: response.status, body: responseArray(await response.json()) };
};
const post = async (requestPath, body) => {
    const response = await fetch(base + requestPath, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    return { status: response.status, body: responseObject(await response.json()) };
};
const put = async (requestPath, body) => {
    const response = await fetch(base + requestPath, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    return { status: response.status, body: responseObject(await response.json()) };
};
const patch = async (requestPath, body) => {
    const response = await fetch(base + requestPath, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    return { status: response.status, body: responseObject(await response.json()) };
};
const del = async (requestPath, body) => {
    const response = await fetch(base + requestPath, body === undefined ? { method: 'DELETE' } : {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    return { status: response.status, body: responseObject(await response.json()) };
};
const rawGet = (requestPath, headers = {}) => new Promise((resolve, reject) => {
    const req = http.get(base + requestPath, { headers }, res => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
});
const text = (value) => String(value ?? '');
const eventName = (value) => (0, test_types_js_1.record)(value).event;
const eventData = (value) => (0, test_types_js_1.record)((0, test_types_js_1.record)(value).data);
function numberRecord(value) {
    const out = {};
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return out;
    for (const [key, item] of Object.entries(value))
        if (typeof item === 'number')
            out[key] = item;
    return out;
}
function usageRow(value) {
    const row = (0, test_types_js_1.record)(value);
    return {
        ...row,
        id: text(row.id),
        key: text(row.key),
        ref: text(row.ref),
        day: text(row.day),
        calls: Number(row.calls ?? 0),
        models: Array.isArray(row.models) ? row.models.map(usageRow) : [],
        unpricedCalls: Number(row.unpricedCalls ?? 0),
        priced: Boolean(row.priced),
        cost: Number(row.cost ?? 0),
        costs: numberRecord(row.costs),
        costUnavailable: numberRecord(row.costUnavailable),
    };
}
function usageSummary(value) {
    const summary = (0, test_types_js_1.record)(value), groups = (0, test_types_js_1.record)(summary.groups);
    return {
        ...summary,
        range: text(summary.range),
        sort: text(summary.sort),
        models: Array.isArray(summary.models) ? summary.models.map(text) : [],
        unpricedModelCalls: Number(summary.unpricedModelCalls ?? 0),
        totals: usageRow(summary.totals),
        groups: {
            ...groups,
            models: Array.isArray(groups.models) ? groups.models.map(usageRow) : [],
            workspaces: Array.isArray(groups.workspaces) ? groups.workspaces.map(usageRow) : [],
            sessions: Array.isArray(groups.sessions) ? groups.sessions.map(usageRow) : [],
        },
        daily: Array.isArray(summary.daily) ? summary.daily.map(usageRow) : [],
        headlineCosts: numberRecord(summary.headlineCosts),
        headlineCostsByBucket: Object.fromEntries(Object.entries((0, test_types_js_1.record)(summary.headlineCostsByBucket)).map(([key, row]) => [key, numberRecord(row)])),
        headlineCostUnavailable: numberRecord(summary.headlineCostUnavailable),
    };
}
test('GET /api/sessions lists the fixture session with derived metadata', async () => {
    const { status, body } = await get('/api/sessions');
    assert.equal(status, 200);
    const sess = (0, test_types_js_1.present)((0, test_types_js_1.records)(body.previous).find((s) => s.id === SESSION_ID));
    assert.ok(sess, 'fixture session should be listed as previous');
    assert.equal(sess.isActive, false);
    assert.equal(sess.cwd, '/home/user/proj');
    assert.equal(sess.name, 'hello alpha'); // first user message
    assert.equal(sess.messageCount, 2); // user messages only
});
test('GET /api/sessions client view omits server-only routing metadata', async () => {
    const { status, body } = await get('/api/sessions?view=client');
    assert.equal(status, 200);
    const sess = (0, test_types_js_1.present)((0, test_types_js_1.records)(body.previous).find((s) => s.id === SESSION_ID));
    assert.ok(sess, 'fixture session should be listed in the client view');
    assert.equal(sess.name, 'hello alpha');
    assert.equal(typeof sess.capabilities, 'object');
    for (const field of [
        'sessionKey', 'nativeSessionId', 'profileId', 'profileVersion',
        'sessionFile', 'parentSession', 'parentSessionSource', 'pid',
    ]) {
        assert.equal(field in sess, false, `${field} is not a browser list field`);
    }
    const nested = (0, test_types_js_1.present)((0, test_types_js_1.records)(body.previous).find((s) => s.id === NESTED_SESSION_ID));
    assert.equal(nested.parentId, SESSION_ID, 'resolved lineage remains available to the sidebar');
    assert.equal(nested.familyParentId, SESSION_ID);
});
test('malformed historical metadata falls back before client projection', async () => {
    const badId = 'malformed-browser-row';
    const file = path.join(sessionDir, badId + '.jsonl');
    fs.writeFileSync(file, [
        { type: 'session', version: 3, id: badId, cwd: 123, timestamp: new Date().toISOString() },
        { type: 'session_info', name: { malformed: true } },
        { type: 'model_change', provider: { malformed: true }, modelId: 456 },
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    try {
        const full = await get('/api/sessions');
        assert.equal(full.status, 200);
        assert.ok((0, test_types_js_1.records)(full.body.previous).some((row) => row.id === badId), 'fixture reaches the projection');
        const client = await get('/api/sessions?view=client');
        assert.equal(client.status, 200);
        assert.ok((0, test_types_js_1.records)(client.body.previous).some((row) => row.id === SESSION_ID));
        assert.equal((0, test_types_js_1.records)(client.body.previous).find((row) => row.id === badId)?.name, badId.slice(0, 8));
        assert.equal((0, test_types_js_1.records)(client.body.previous).find((row) => row.id === badId)?.model, 'unknown');
    }
    finally {
        fs.rmSync(file, { force: true });
    }
});
test('encoded alternative-harness routes never fall back to a partial native id', async () => {
    const ompDir = path.join(tmpHome, '.omp', 'agent', 'sessions', 'project');
    fs.mkdirSync(ompDir, { recursive: true });
    fs.mkdirSync(ompCwd, { recursive: true });
    fs.writeFileSync(ompSessionFile, [
        { type: 'title', title: 'Exact OMP fixture' },
        { type: 'session', version: 3, id: OMP_SESSION_ID, cwd: ompCwd },
        { type: 'message', id: 'omp-u1', parentId: null, message: { role: 'user', content: [{ type: 'text', text: 'OMP shared prompt' }] } },
        { type: 'message', id: 'omp-a1', parentId: 'omp-u1', message: { role: 'assistant', content: [{ type: 'text', text: 'OMP shared answer' }] } },
    ].map((value) => JSON.stringify(value)).join('\n') + '\n');
    const exact = await get(`/api/sessions/${encodeURIComponent(OMP_ROUTE_ID)}/stats`);
    assert.equal(exact.status, 200, JSON.stringify(exact.body));
    const partial = await get(`/api/sessions/${encodeURIComponent(encodeSessionKey('omp', (0, test_types_js_1.nativeId)('omp-prefix')))}/stats`);
    assert.equal(partial.status, 404, 'a canonical encoded route must not select a partial native-id match');
});
test('OMP sibling-directory subagents are addressable and appear as session relations', async () => {
    const childNativeId = 'omp-subagent-native-id';
    const childRouteId = encodeSessionKey('omp', (0, test_types_js_1.nativeId)(childNativeId));
    const childFile = path.join(ompSessionFile.slice(0, -'.jsonl'.length), 'Explore.jsonl');
    fs.mkdirSync(path.dirname(childFile), { recursive: true });
    fs.writeFileSync(childFile, [
        { type: 'title', title: 'Explore subagent' },
        { type: 'session', version: 3, id: childNativeId, cwd: ompCwd },
        { type: 'message', id: 'omp-sub-u1', parentId: null, message: {
                role: 'user', content: [{ type: 'text', text: 'Inspect the OMP code' }],
            } },
    ].map((value) => JSON.stringify(value)).join('\n') + '\n');
    const listed = await get('/api/sessions');
    const child = (0, test_types_js_1.present)((0, test_types_js_1.records)(listed.body.previous).find((session) => session.id === childRouteId));
    assert.ok(child, 'OMP subagent is listed under its native header id');
    assert.equal(child.parentId, OMP_ROUTE_ID);
    assert.equal(child.parentSource, 'omp-subsession-layout');
    assert.equal(child.familyParentId, OMP_ROUTE_ID, 'same-workspace OMP subagent joins the sidebar family');
    const childRelated = await get(`/api/sessions/${encodeURIComponent(childRouteId)}/related`);
    assert.ok((0, test_types_js_1.records)(childRelated.body.relations).some((relation) => relation.kind === 'parent' && relation.source === 'omp-subsession-layout' && (0, test_types_js_1.record)(relation.session).id === OMP_ROUTE_ID));
    const parentRelated = await get(`/api/sessions/${encodeURIComponent(OMP_ROUTE_ID)}/related`);
    assert.ok((0, test_types_js_1.records)(parentRelated.body.relations).some((relation) => relation.kind === 'child' && relation.source === 'omp-subsession-layout' && (0, test_types_js_1.record)(relation.session).id === childRouteId));
    const messages = await get(`/api/sessions/${encodeURIComponent(childRouteId)}/messages?limit=10`);
    assert.equal(messages.status, 200);
    const firstMessage = (0, test_types_js_1.present)((0, test_types_js_1.records)(messages.body.messages)[0]);
    assert.equal((0, test_types_js_1.present)((0, test_types_js_1.records)(firstMessage.content)[0]).text, 'Inspect the OMP code');
});
test('live subagent sessions surface under their live parent on the Active tab', async () => {
    // OMP runs subagents inside the parent process, where only one bridge
    // registers — so a working subagent is never in the registry and used to be
    // invisible on the Active tab. Liveness is the absence of a trailing
    // session_exit entry.
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    fs.mkdirSync(registryDir, { recursive: true });
    const socket = path.join(tmpHome, 'omp-live-subagents.sock');
    fs.writeFileSync(socket, 'stub');
    const identity = (0, test_types_js_1.present)(processIdentity(process.pid));
    const registryPath = path.join(registryDir, 'omp-live-subagents.json');
    const childDir = ompSessionFile.slice(0, -'.jsonl'.length);
    const runningId = 'omp-subagent-running';
    const disposedId = 'omp-subagent-disposed';
    const runningRoute = encodeSessionKey('omp', (0, test_types_js_1.nativeId)(runningId));
    const disposedRoute = encodeSessionKey('omp', (0, test_types_js_1.nativeId)(disposedId));
    const subagent = (id, tail = []) => [
        { type: 'title', title: `${id} subagent` },
        { type: 'session', version: 3, id, cwd: ompCwd },
        { type: 'message', id: `${id}-u1`, parentId: null, message: {
                role: 'user', content: [{ type: 'text', text: 'do the delegated thing' }],
            } },
        ...tail,
    ].map(value => JSON.stringify(value)).join('\n') + '\n';
    fs.mkdirSync(childDir, { recursive: true });
    fs.writeFileSync(path.join(childDir, 'Running.jsonl'), subagent(runningId));
    fs.writeFileSync(path.join(childDir, 'Disposed.jsonl'), subagent(disposedId, [
        { type: 'custom', customType: 'session_exit', id: 'exit-1', parentId: `${disposedId}-u1`,
            data: { reason: 'dispose', kind: 'normal', recordedAt: new Date().toISOString() } },
    ]));
    fs.writeFileSync(registryPath, JSON.stringify({
        protocolVersion: 2,
        wrapper: { harnessId: 'omp', name: 'Oh My Pi', wrapperVersion: 'test' },
        harnessId: 'omp', nativeSessionId: OMP_SESSION_ID, sessionId: OMP_SESSION_ID,
        bridgeInstanceId: 'omp-live-subagents', instanceId: 'omp-live-subagents',
        socketPath: socket, cwd: ompCwd, sessionFile: ompSessionFile,
        pid: identity.pid, startTime: identity.startTime,
        capabilities: {}, spawnToken: null,
    }));
    invalidateRegistryCache();
    try {
        const activeOnly = await get('/api/sessions?active=1');
        assert.deepEqual(activeOnly.body.previous, [], 'the historical scan is still skipped');
        const children = (0, test_types_js_1.records)(activeOnly.body.children).map((session) => session.id);
        assert.ok(children.includes(runningRoute), `running subagent is served: ${JSON.stringify(children)}`);
        assert.ok(!children.includes(disposedRoute), 'a disposed subagent is history, not an active row');
        const running = (0, test_types_js_1.present)((0, test_types_js_1.records)(activeOnly.body.children).find((session) => session.id === runningRoute));
        assert.equal(running.subagentLive, true);
        assert.equal(running.isActive, false, 'its parent owns it — pi-dish cannot drive it');
        assert.equal((0, test_types_js_1.record)(running.capabilities).prompt, false);
        assert.equal((0, test_types_js_1.record)(running.capabilities).resume, false, 'resuming would append to a file the parent holds');
        assert.equal(running.familyParentId, OMP_ROUTE_ID, 'nests under the live parent in the sidebar');
        assert.equal(running.name, 'Running', 'the row is labelled by its agent handle, not the shared delegation prompt');
        const full = await get('/api/sessions');
        assert.deepEqual(full.body.children, [], 'a full list already carries them in previous');
        const fullRunning = (0, test_types_js_1.present)((0, test_types_js_1.records)(full.body.previous).find((session) => session.id === runningRoute));
        assert.equal(fullRunning.subagentLive, true, 'the All tab marks the same row live');
        assert.equal((0, test_types_js_1.record)(fullRunning.capabilities).resume, false);
        const fullDisposed = (0, test_types_js_1.present)((0, test_types_js_1.records)(full.body.previous).find((session) => session.id === disposedRoute));
        assert.ok(fullDisposed, 'the disposed subagent stays in history');
        assert.ok(!fullDisposed.subagentLive);
        assert.equal((0, test_types_js_1.record)(fullDisposed.capabilities).resume, true);
        // The capability flag is advice a stale client can ignore; the route is
        // the guarantee. Resuming would put a second harness process on a file
        // the parent keeps appending to.
        const refused = await post(`/api/sessions/${encodeURIComponent(runningRoute)}/resume`, {});
        assert.equal(refused.status, 409, JSON.stringify(refused.body));
        assert.match(text(refused.body.error), /subagent still loaded in its parent/);
    }
    finally {
        fs.rmSync(registryPath, { force: true });
        fs.rmSync(path.join(childDir, 'Running.jsonl'), { force: true });
        fs.rmSync(path.join(childDir, 'Disposed.jsonl'), { force: true });
        invalidateRegistryCache();
        await get('/api/sessions');
    }
});
test('a host whose settings do not turn bots on opens no registry and starts no Fleet', async () => {
    const bots = await get('/api/bots');
    assert.equal(bots.status, 501);
    assert.match(String(bots.body.error), /"bots": true/);
    assert.equal((await get('/api/bots/unknown/context-notes')).status, 501);
    assert.equal((0, test_types_js_1.record)((await get('/api/host')).body.capabilities).bots, undefined);
    assert.equal(fs.existsSync(path.join(tmpHome, '.pi', 'dish', 'bots.sqlite')), false);
});
test('GET /api/host/health reports capacity plus live sessions and subagents from the catalog', async () => {
    const numeric = (value) => typeof value === 'number' && Number.isFinite(value);
    const before = await get('/api/host/health');
    assert.equal(before.status, 200, JSON.stringify(before.body));
    const body = before.body;
    assert.equal(typeof body.sampledAt, 'string');
    assert.ok(!Number.isNaN(Date.parse(String(body.sampledAt))));
    assert.ok(numeric(body.uptimeSec));
    assert.equal(body.platform, process.platform);
    assert.equal(body.arch, process.arch);
    const cpu = (0, test_types_js_1.record)(body.cpu);
    assert.ok(numeric(cpu.cores) && Number(cpu.cores) > 0);
    assert.ok(cpu.utilization === null || (numeric(cpu.utilization) && Number(cpu.utilization) >= 0 && Number(cpu.utilization) <= 1));
    assert.ok(cpu.windowMs === null || numeric(cpu.windowMs));
    assert.ok(cpu.load === null || (Array.isArray(cpu.load) && cpu.load.length === 3 && cpu.load.every(numeric)));
    const memory = (0, test_types_js_1.record)(body.memory);
    assert.ok(numeric(memory.totalBytes) && Number(memory.totalBytes) > 0);
    assert.ok(numeric(memory.availableBytes) && Number(memory.availableBytes) <= Number(memory.totalBytes));
    if (body.disk !== null) {
        const disk = (0, test_types_js_1.record)(body.disk);
        assert.equal(disk.path, '~', 'the disk path never discloses the home directory');
        assert.ok(numeric(disk.totalBytes) && numeric(disk.availableBytes));
    }
    assert.ok(Array.isArray(body.disks), 'disks is always an array');
    for (const item of body.disks) {
        const entry = (0, test_types_js_1.record)(item);
        assert.equal(typeof entry.path, 'string');
        assert.ok(numeric(entry.totalBytes) && numeric(entry.availableBytes));
    }
    assert.ok(Array.isArray(body.gpus), 'gpus is always an array');
    for (const item of body.gpus) {
        const gpu = (0, test_types_js_1.record)(item);
        assert.ok(gpu.utilization === null || (numeric(gpu.utilization) && Number(gpu.utilization) >= 0 && Number(gpu.utilization) <= 1));
    }
    const baseline = (0, test_types_js_1.record)(body.sessions);
    for (const key of ['live', 'working', 'waiting', 'subagents'])
        assert.ok(numeric(baseline[key]), key);
    assert.equal(typeof baseline.byHarness, 'object');
    // A registered live OMP session with one working subagent is counted from
    // the same active-only catalog the sidebar's Active poll uses.
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    fs.mkdirSync(registryDir, { recursive: true });
    const socket = path.join(tmpHome, 'omp-host-health.sock');
    fs.writeFileSync(socket, 'stub');
    const identity = (0, test_types_js_1.present)(processIdentity(process.pid));
    const registryPath = path.join(registryDir, 'omp-host-health.json');
    const childDir = ompSessionFile.slice(0, -'.jsonl'.length);
    const subagentFile = path.join(childDir, 'HealthProbe.jsonl');
    fs.mkdirSync(childDir, { recursive: true });
    fs.writeFileSync(subagentFile, [
        { type: 'session', version: 3, id: 'omp-host-health-subagent', cwd: ompCwd },
        { type: 'message', id: 'hh-u1', parentId: null, message: { role: 'user', content: [{ type: 'text', text: 'probe' }] } },
    ].map(value => JSON.stringify(value)).join('\n') + '\n');
    fs.writeFileSync(registryPath, JSON.stringify({
        protocolVersion: 2,
        wrapper: { harnessId: 'omp', name: 'Oh My Pi', wrapperVersion: 'test' },
        harnessId: 'omp', nativeSessionId: OMP_SESSION_ID, sessionId: OMP_SESSION_ID,
        bridgeInstanceId: 'omp-host-health', instanceId: 'omp-host-health',
        socketPath: socket, cwd: ompCwd, sessionFile: ompSessionFile,
        pid: identity.pid, startTime: identity.startTime,
        capabilities: {}, spawnToken: null,
    }));
    invalidateRegistryCache();
    try {
        const during = await get('/api/host/health');
        assert.equal(during.status, 200);
        const sessions = (0, test_types_js_1.record)(during.body.sessions);
        const active = await get('/api/sessions?active=1');
        assert.equal(sessions.live, (0, test_types_js_1.records)(active.body.active).length, 'live matches the Active tab');
        assert.equal(sessions.live, Number(baseline.live) + 1);
        assert.equal(sessions.subagents, (0, test_types_js_1.records)(active.body.children).length);
        assert.ok(Number(sessions.subagents) >= 1, 'the running subagent is counted');
        assert.ok(Number((0, test_types_js_1.record)(sessions.byHarness).omp) >= 1, 'live sessions are grouped by harness');
    }
    finally {
        fs.rmSync(registryPath, { force: true });
        fs.rmSync(subagentFile, { force: true });
        invalidateRegistryCache();
        await get('/api/sessions');
    }
    const after = await get('/api/host/health');
    assert.equal((0, test_types_js_1.record)(after.body.sessions).live, baseline.live, 'an unregistered session stops counting');
});
test('fresh live routes distinguish missing history, then use the session file before indexing', async () => {
    const nativeId = 'fresh-live-unindexed';
    const routeId = encodeSessionKey('omp', (0, test_types_js_1.nativeId)(nativeId));
    const liveDir = path.join(tmpHome, 'live-only');
    const sessionFile = path.join(liveDir, 'fresh.jsonl');
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    const socketPath = path.join(liveDir, 'socket-stub');
    fs.mkdirSync(registryDir, { recursive: true });
    fs.mkdirSync(liveDir, { recursive: true });
    fs.writeFileSync(socketPath, 'registry reachability stub');
    const identity = (0, test_types_js_1.present)(processIdentity(process.pid));
    const registryPath = path.join(registryDir, `${nativeId}.json`);
    fs.writeFileSync(registryPath, JSON.stringify({
        protocolVersion: 2,
        wrapper: { harnessId: 'omp', name: 'Oh My Pi', wrapperVersion: 'test' },
        harnessId: 'omp', nativeSessionId: nativeId, sessionId: nativeId,
        bridgeInstanceId: 'fresh-live-bridge', instanceId: 'fresh-live-bridge',
        sessionFile, socketPath, cwd: liveDir,
        pid: identity.pid, startTime: identity.startTime,
        capabilities: {}, spawnToken: null,
    }));
    invalidateRegistryCache();
    try {
        for (const [method, suffix] of [['GET', 'stats'], ['GET', 'export'], ['POST', 'share']]) {
            const response = await fetch(`${base}/api/sessions/${encodeURIComponent(routeId)}/${suffix}`, {
                method,
                headers: method === 'POST' ? { 'Content-Type': 'application/json' } : undefined,
                body: method === 'POST' ? '{}' : undefined,
            });
            assert.equal(response.status, 409, `${method} /${suffix}`);
            assert.deepEqual(await response.json(), { error: 'Session has no persisted history yet' });
        }
        fs.writeFileSync(sessionFile, [
            { type: 'title', title: 'Fresh live OMP fixture' },
            { type: 'session', version: 3, id: nativeId, cwd: liveDir },
            { type: 'message', id: 'fresh-u1', parentId: null, message: { role: 'user', content: 'not indexed yet' } },
        ].map((value) => JSON.stringify(value)).join('\n') + '\n');
        const stats = await get(`/api/sessions/${encodeURIComponent(routeId)}/stats`);
        assert.equal(stats.status, 200, JSON.stringify(stats.body));
        assert.equal(stats.body.sessionFile, sessionFile);
        const exported = await fetch(`${base}/api/sessions/${encodeURIComponent(routeId)}/export`);
        assert.equal(exported.status, 200, await exported.text());
        assert.match(exported.headers.get('content-type') || '', /text\/html/);
        const shared = await post(`/api/sessions/${encodeURIComponent(routeId)}/share`, {});
        assert.equal(shared.status, 200, JSON.stringify(shared.body));
        assert.ok(shared.body.token);
        const tree = await get(`/api/sessions/${encodeURIComponent(routeId)}/tree`);
        assert.equal(tree.status, 409, JSON.stringify(tree.body));
        assert.match(text(tree.body.error), /no reachable live bridge for tree reads/i);
        await del(`/api/sessions/${encodeURIComponent(routeId)}/share`);
    }
    finally {
        fs.rmSync(registryPath, { force: true });
        invalidateRegistryCache();
    }
});
test('a wrapper bridge claiming a session hides the stock pi bridge riding in the same process', async () => {
    // OMP embeds pi's extension API, so the stock pi-dish-bridge from the
    // wrapper's user-extension directory also loads and used to register the
    // same session a second time as a plain pi session — one logical session
    // listed twice, with the pi claim thrashing the session index.
    const nativeId = 'wrapped-double-claim';
    const ompRouteId = encodeSessionKey('omp', (0, test_types_js_1.nativeId)(nativeId));
    const liveDir = path.join(tmpHome, 'wrapped-live');
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    fs.mkdirSync(liveDir, { recursive: true });
    fs.mkdirSync(registryDir, { recursive: true });
    const socketOmp = path.join(liveDir, 'sock-omp');
    const socketPi = path.join(liveDir, 'sock-pi');
    fs.writeFileSync(socketOmp, 'stub');
    fs.writeFileSync(socketPi, 'stub');
    const identity = (0, test_types_js_1.present)(processIdentity(process.pid));
    const ompEntry = {
        protocolVersion: 2,
        wrapper: { harnessId: 'omp', name: 'Oh My Pi', wrapperVersion: 'test' },
        harnessId: 'omp', nativeSessionId: nativeId, sessionId: nativeId,
        bridgeInstanceId: 'wrapped-omp-bridge', instanceId: 'wrapped-omp-bridge',
        socketPath: socketOmp, cwd: liveDir,
        pid: identity.pid, startTime: identity.startTime,
        capabilities: {}, spawnToken: null,
    };
    const piEntry = {
        sessionId: nativeId,
        socketPath: socketPi,
        cwd: liveDir,
        pid: process.pid,
    };
    const ompRegistryPath = path.join(registryDir, 'omp-wrapped-double-claim.json');
    const piRegistryPath = path.join(registryDir, 'pi-wrapped-double-claim.json');
    fs.writeFileSync(piRegistryPath, JSON.stringify(piEntry));
    invalidateRegistryCache();
    try {
        // Before the wrapper claims the process, the stock pi entry stands on
        // its own (legacy shape, live pid) and is listed as a live pi session.
        let active = await get('/api/sessions?active=1');
        assert.ok((0, test_types_js_1.records)(active.body.active).some((s) => s.harnessId === 'pi' && s.nativeSessionId === nativeId), 'lone stock bridge claim is listed');
        // The wrapper's sessionFile matches the OMP corpus, not any pi session.
        const sessionFile = path.join(tmpHome, '.omp', 'agent', 'sessions', '--tmp--', `${nativeId}.jsonl`);
        fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
        fs.writeFileSync(sessionFile, [
            { type: 'title', title: 'Wrapped session' },
            { type: 'session', version: 3, id: nativeId, cwd: liveDir },
        ].map((value) => JSON.stringify(value)).join('\n') + '\n');
        // A manually launched wrapper host has no wrapper bridge claim at all —
        // only the stock bridge riding its user-extension directory. Its claim
        // points into the OMP config tree, which a pi session can never own.
        fs.writeFileSync(piRegistryPath, JSON.stringify({ ...piEntry, sessionFile }));
        invalidateRegistryCache();
        active = await get('/api/sessions?active=1');
        assert.ok(!(0, test_types_js_1.records)(active.body.active).some((s) => s.nativeSessionId === nativeId), 'a pi claim on a wrapper-corpus file is hidden even without a competing wrapper claim');
        const orphanRoute = await get(`/api/sessions/${encodeURIComponent(nativeId)}/stats`);
        assert.equal(orphanRoute.status, 404, 'the bare pi route must not address a wrapper-corpus session');
        fs.writeFileSync(ompRegistryPath, JSON.stringify({ ...ompEntry, sessionFile }));
        invalidateRegistryCache();
        active = await get('/api/sessions?active=1');
        const claimed = (0, test_types_js_1.records)(active.body.active).filter((s) => s.nativeSessionId === nativeId);
        assert.equal(claimed.length, 1, `exactly one row for the doubly-claimed session: ${JSON.stringify(claimed.map(session => session.harnessId))}`);
        assert.equal(claimed[0].harnessId, 'omp', 'the wrapper-specific claim wins');
        // The shadowed bare pi route no longer resolves through the registry.
        const bare = await get(`/api/sessions/${encodeURIComponent(nativeId)}/stats`);
        assert.equal(bare.status, 404, 'shadowed generic-pi route must not address the wrapper session');
        const viaWrapper = await get(`/api/sessions/${encodeURIComponent(ompRouteId)}/stats`);
        assert.equal(viaWrapper.status, 200, 'wrapper route still resolves');
    }
    finally {
        fs.rmSync(ompRegistryPath, { force: true });
        fs.rmSync(piRegistryPath, { force: true });
        invalidateRegistryCache();
    }
});
test('historical alternative-harness IDs associate pages and workspace choices canonically', async () => {
    const artifact = path.join(ompCwd, 'omp-page.html');
    fs.writeFileSync(artifact, '<p>OMP page</p>');
    const published = await post('/api/pages', { path: artifact, sessionId: OMP_ROUTE_ID });
    assert.equal(published.status, 200, JSON.stringify(published.body));
    assert.equal(published.body.sessionId, OMP_ROUTE_ID);
    const cwds = await getArray('/api/cwds');
    assert.equal(cwds.status, 200);
    assert.ok(cwds.body.some(entry => entry.path === ompCwd), 'OMP session cwd is offered to launch controls');
    await del(`/api/pages/${published.body.token}`);
});
test('alternative harnesses do not decode Pi workspace directory names as cwd', async () => {
    const nativeId = 'omp-headerless-cwd';
    const misleadingDir = path.join(tmpHome, '.omp', 'agent', 'sessions', '--tmp--');
    fs.mkdirSync(misleadingDir, { recursive: true });
    fs.writeFileSync(path.join(misleadingDir, `${nativeId}.jsonl`), JSON.stringify({ type: 'message', message: { role: 'user', content: 'no cwd header' } }) + '\n');
    const sessions = await get('/api/sessions');
    const routeId = encodeSessionKey('omp', (0, test_types_js_1.nativeId)(nativeId));
    const listed = (0, test_types_js_1.present)((0, test_types_js_1.records)(sessions.body.previous).find((entry) => entry.id === routeId));
    assert.ok(listed, 'headerless OMP fixture is discoverable');
    assert.equal(listed.cwd, null, 'existing /tmp is not fabricated from Pi directory-name conventions');
});
test('nested generic sessions use the core header id and remain fully addressable', async () => {
    const listed = await get('/api/sessions');
    const nested = (0, test_types_js_1.present)((0, test_types_js_1.records)(listed.body.previous).find((s) => s.id === NESTED_SESSION_ID));
    assert.ok(nested, 'nested session should be indexed under its header id');
    assert.equal(nested.parentSession, SESSION_FILE);
    assert.equal(nested.parentId, SESSION_ID, 'list rows carry resolved native parent identity');
    assert.equal(nested.parentSource, 'pi-session-header');
    assert.equal(nested.familyParentId, SESSION_ID, 'same-cwd lineage is approved for sidebar grouping');
    const filtered = await get('/api/sessions?q=nested%20peer%20question');
    const filteredChild = (0, test_types_js_1.present)((0, test_types_js_1.records)(filtered.body.previous).find((s) => s.id === NESTED_SESSION_ID));
    assert.equal(filteredChild.familyParentId, SESSION_ID, 'filtered child retains stable family identity when the parent row is absent');
    const messages = await get(`/api/sessions/${NESTED_SESSION_ID}/messages?limit=10`);
    assert.equal(messages.status, 200);
    const firstMessage = (0, test_types_js_1.present)((0, test_types_js_1.records)(messages.body.messages)[0]);
    assert.equal((0, test_types_js_1.present)((0, test_types_js_1.records)(firstMessage.content)[0]).text, 'nested peer question');
    const related = await get(`/api/sessions/${NESTED_SESSION_ID}/related`);
    assert.equal(related.status, 200);
    const parent = (0, test_types_js_1.present)((0, test_types_js_1.records)(related.body.relations).find((r) => r.kind === 'parent' && r.source === 'pi-session-header'));
    assert.equal((0, test_types_js_1.record)(parent.session).id, SESSION_ID);
    const inverse = await get(`/api/sessions/${SESSION_ID}/related`);
    const child = (0, test_types_js_1.present)((0, test_types_js_1.records)(inverse.body.relations).find((r) => r.kind === 'child' && r.source === 'pi-session-header'));
    assert.equal((0, test_types_js_1.record)(child.session).id, NESTED_SESSION_ID);
});
test('stale native parent paths do not attach by basename alone', async () => {
    const id = '2026-07-04T10-12-00-stale-parent';
    const file = path.join(sessionDir, `${id}.jsonl`);
    fs.writeFileSync(file, JSON.stringify({
        type: 'session', id: 'stale-core-id', cwd: '/home/user/proj',
        parentSession: path.join(tmpHome, 'old-location', `${SESSION_ID}.jsonl`),
        timestamp: '2026-07-04T10:12:00.000Z',
    }) + '\n');
    try {
        const listed = await get('/api/sessions');
        const stale = (0, test_types_js_1.present)((0, test_types_js_1.records)(listed.body.previous).find((s) => s.id === id));
        assert.ok(stale);
        assert.equal(stale.parentId, null, 'unresolved path cannot collide with a current basename');
        assert.equal(stale.familyParentId, null);
    }
    finally {
        fs.rmSync(file, { force: true });
        await get('/api/sessions');
    }
});
test('alien JSONL basenames are skipped without breaking sessions or usage APIs', async () => {
    const alien = path.join(sessionDir, '2026-01-01T00-00-00+00-00_deadbeef.jsonl');
    fs.writeFileSync(alien, JSON.stringify({ type: 'session', cwd: '/alien' }) + '\n');
    try {
        const listed = await get('/api/sessions');
        assert.equal(listed.status, 200);
        assert.equal(listed.body.discoverySkipped, 1);
        assert.equal((0, test_types_js_1.records)(listed.body.previous).some((session) => session.sessionFile === alien), false);
        const usage = await get('/api/usage-summary?days=all');
        assert.equal(usage.status, 200);
        assert.equal(usage.body.discoverySkipped, 1);
    }
    finally {
        fs.rmSync(alien, { force: true });
    }
});
test('a newly ambiguous nested header id invalidates route lookup', async () => {
    const cached = await get(`/api/sessions/${NESTED_SESSION_ID}/messages?limit=10`);
    assert.equal(cached.status, 200);
    const duplicate = path.join(sessionDir, 'duplicate-scope', 'run-0', 'session.jsonl');
    fs.mkdirSync(path.dirname(duplicate), { recursive: true });
    fs.writeFileSync(duplicate, JSON.stringify({
        type: 'session', id: NESTED_SESSION_ID, cwd: '/home/user/proj', timestamp: '2026-07-04T10:11:00.000Z',
    }) + '\n');
    try {
        const routed = await get(`/api/sessions/${NESTED_SESSION_ID}/messages?limit=10`);
        assert.equal(routed.status, 200, 'the messages endpoint preserves its empty-unknown response contract');
        assert.equal(routed.body.totalMessages, 0, 'route access revalidates generic ambiguity before the next full list scan');
        const listed = await get('/api/sessions');
        assert.equal((0, test_types_js_1.records)(listed.body.previous).some((s) => s.id === NESTED_SESSION_ID), false);
    }
    finally {
        fs.rmSync(path.dirname(duplicate), { recursive: true, force: true });
        await get('/api/sessions');
    }
});
test('pi-dish launch provenance adds neutral related-session navigation', async () => {
    sessionProvenance.recordLaunch(REAL_CWD_ID, SESSION_ID, 'test-operation');
    const listed = await get('/api/sessions');
    const launched = (0, test_types_js_1.present)((0, test_types_js_1.records)(listed.body.previous).find((s) => s.id === REAL_CWD_ID));
    assert.equal(launched.parentId, SESSION_ID, 'list rows carry advisory pi-dish launch parent');
    assert.equal(launched.parentSource, 'pi-dish-launch');
    assert.equal(launched.familyParentId, SESSION_ID, 'cross-workspace launch stays linked to its parent family');
    const source = await get(`/api/sessions/${SESSION_ID}/related`);
    assert.ok((0, test_types_js_1.records)(source.body.relations).some((r) => r.kind === 'startedHere' && (0, test_types_js_1.record)(r.session).id === REAL_CWD_ID));
    const child = await get(`/api/sessions/${REAL_CWD_ID}/related`);
    assert.ok((0, test_types_js_1.records)(child.body.relations).some((r) => r.kind === 'startedFrom' && (0, test_types_js_1.record)(r.session).id === SESSION_ID));
});
test('lineage endpoint assembles the recursive family tree', async () => {
    const rootId = 'lineage-root-1';
    const childId = 'lineage-child-1';
    const gcId = 'lineage-gc-1';
    const rootFile = path.join(sessionDir, `${rootId}.jsonl`);
    const childFile = path.join(sessionDir, `${childId}.jsonl`);
    const gcFile = path.join(sessionDir, `${gcId}.jsonl`);
    const writeRow = (file, id, parentSession) => fs.writeFileSync(file, [
        { type: 'session', version: 3, id, cwd: '/home/user/proj', ...(parentSession ? { parentSession } : {}) },
        { type: 'message', id: `${id}-u1`, parentId: null, message: { role: 'user', content: [{ type: 'text', text: `${id} prompt` }] } },
    ].map((value) => JSON.stringify(value)).join('\n') + '\n');
    writeRow(rootFile, rootId, null);
    writeRow(childFile, childId, rootFile);
    writeRow(gcFile, gcId, childFile);
    try {
        const res = await get(`/api/sessions/${rootId}/lineage`);
        assert.equal(res.status, 200, JSON.stringify(res.body));
        assert.equal((0, test_types_js_1.record)(res.body.session).id, rootId);
        assert.equal(res.body.members, 3);
        assert.equal(res.body.truncated, false);
        const tree = (0, test_types_js_1.record)(res.body.tree);
        assert.equal((0, test_types_js_1.record)(tree.session).id, rootId, 'tree roots at the top ancestor');
        assert.equal(tree.edge, null);
        const children = (0, test_types_js_1.records)(tree.children);
        assert.equal(children.length, 1);
        const child = (0, test_types_js_1.present)(children[0]), grandchildren = (0, test_types_js_1.records)(child.children);
        assert.equal((0, test_types_js_1.record)(child.session).id, childId);
        assert.equal('agentId' in (0, test_types_js_1.record)(child.session), false, 'a sibling file is not a named subagent');
        assert.deepEqual(child.edge, { kind: 'child', source: 'pi-session-header' });
        assert.equal((0, test_types_js_1.record)((0, test_types_js_1.present)(grandchildren[0]).session).id, gcId, 'grandchild nests under the child');
        assert.equal((0, test_types_js_1.record)(child.session).turnInProgress, false, 'summaries carry busy state for the signal UI');
        assert.ok((0, test_types_js_1.record)(child.session).capabilities, 'summaries carry capability advice');
        assert.equal((0, test_types_js_1.record)((0, test_types_js_1.record)(child.session).capabilities).prompt, false, 'an inactive relative cannot be prompted');
        assert.equal(typeof (0, test_types_js_1.record)((0, test_types_js_1.record)(child.session).capabilities).resume, 'boolean');
        const fromGc = await get(`/api/sessions/${gcId}/lineage`);
        const fromGcTree = (0, test_types_js_1.record)(fromGc.body.tree);
        assert.equal((0, test_types_js_1.record)(fromGcTree.session).id, rootId, 'a descendant sees the same root');
        assert.equal((0, test_types_js_1.record)(fromGc.body.session).id, gcId);
        const missing = await get('/api/sessions/no-such-lineage-session/lineage');
        assert.equal(missing.status, 404);
    }
    finally {
        for (const file of [rootFile, childFile, gcFile])
            fs.rmSync(file, { force: true });
        await get('/api/sessions');
    }
});
test('lineage names an OMP task subagent by its job id', async () => {
    const ompDir = path.join(tmpHome, '.omp', 'agent', 'sessions', 'project');
    const parentId = 'omp-lineage-parent', agentSessionId = 'omp-lineage-agent';
    const parentFile = path.join(ompDir, `${parentId}.jsonl`);
    // OMP files a task subagent as <parent-stem>/<AgentId>.jsonl.
    const agentFile = path.join(ompDir, parentId, 'Scout.jsonl');
    const write = (file, id, parentSession) => fs.writeFileSync(file, [
        { type: 'session', version: 3, id, cwd: '/home/user/proj', ...(parentSession ? { parentSession } : {}) },
        { type: 'message', id: `${id}-u1`, parentId: null, message: { role: 'user', content: [{ type: 'text', text: `${id} prompt` }] } },
    ].map((value) => JSON.stringify(value)).join('\n') + '\n');
    fs.mkdirSync(path.dirname(agentFile), { recursive: true });
    write(parentFile, parentId);
    write(agentFile, agentSessionId, parentFile);
    try {
        const parentKey = encodeSessionKey('omp', (0, test_types_js_1.nativeId)(parentId));
        const res = await get(`/api/sessions/${parentKey}/lineage`);
        assert.equal(res.status, 200, JSON.stringify(res.body));
        const children = (0, test_types_js_1.records)((0, test_types_js_1.record)(res.body.tree).children);
        assert.equal(children.length, 1);
        assert.equal((0, test_types_js_1.record)((0, test_types_js_1.present)(children[0]).session).agentId, 'Scout');
        assert.equal('agentId' in (0, test_types_js_1.record)((0, test_types_js_1.record)(res.body.tree).session), false, 'the parent is not a named subagent');
    }
    finally {
        fs.rmSync(parentFile, { force: true });
        fs.rmSync(path.dirname(agentFile), { recursive: true, force: true });
        await get('/api/sessions');
    }
});
test('lineage terminates on cyclic parent headers', async () => {
    const aId = 'lineage-cycle-a';
    const bId = 'lineage-cycle-b';
    const aFile = path.join(sessionDir, `${aId}.jsonl`);
    const bFile = path.join(sessionDir, `${bId}.jsonl`);
    const writeRow = (file, id, parentSession) => fs.writeFileSync(file, JSON.stringify({ type: 'session', version: 3, id, cwd: '/home/user/proj', parentSession }) + '\n');
    writeRow(aFile, aId, bFile);
    writeRow(bFile, bId, aFile);
    try {
        const res = await get(`/api/sessions/${aId}/lineage`);
        assert.equal(res.status, 200, JSON.stringify(res.body));
        assert.equal(res.body.members, 2, 'the cycle is placed once, not walked forever');
    }
    finally {
        fs.rmSync(aFile, { force: true });
        fs.rmSync(bFile, { force: true });
        await get('/api/sessions');
    }
});
test('lineage marks pi-dish launch edges and respects the node cap', async () => {
    const rootId = 'lineage-launch-root';
    const childId = 'lineage-launch-child';
    const rootFile = path.join(sessionDir, `${rootId}.jsonl`);
    const childFile = path.join(sessionDir, `${childId}.jsonl`);
    for (const [file, id] of [[rootFile, rootId], [childFile, childId]]) {
        fs.writeFileSync(file, JSON.stringify({ type: 'session', version: 3, id, cwd: '/home/user/proj' }) + '\n');
    }
    sessionProvenance.recordLaunch(childId, rootId, 'test-lineage-operation');
    const cap = process.env.PI_DISH_LINEAGE_NODE_CAP;
    try {
        const full = await get(`/api/sessions/${rootId}/lineage`);
        assert.equal(full.status, 200, JSON.stringify(full.body));
        const fullTree = (0, test_types_js_1.record)(full.body.tree);
        const childNode = (0, test_types_js_1.present)((0, test_types_js_1.records)(fullTree.children).find(node => (0, test_types_js_1.record)(node.session).id === childId));
        assert.ok(childNode, 'launched session joins the tree below its source');
        const childEdge = (0, test_types_js_1.record)(childNode.edge);
        assert.equal(childEdge.kind, 'startedHere');
        assert.equal(childEdge.source, 'pi-dish-launch');
        process.env.PI_DISH_LINEAGE_NODE_CAP = '1';
        const capped = await get(`/api/sessions/${rootId}/lineage`);
        assert.equal(capped.body.members, 1);
        assert.equal(capped.body.truncated, true, 'the cap reports a partial tree');
    }
    finally {
        if (cap === undefined)
            delete process.env.PI_DISH_LINEAGE_NODE_CAP;
        else
            process.env.PI_DISH_LINEAGE_NODE_CAP = cap;
        fs.rmSync(rootFile, { force: true });
        fs.rmSync(childFile, { force: true });
        await get('/api/sessions');
    }
});
test('prime RLM subagents join the catalog and the lineage tree', async () => {
    const primeDir = path.join(tmpHome, '.prime', 'agent');
    const sessionsDir = path.join(primeDir, 'sessions');
    const rootNative = 'prime-lineage-root';
    const childNative = 'prime-lineage-child';
    const gcNative = 'prime-lineage-gc';
    const rootFile = path.join(sessionsDir, `${rootNative}.jsonl`);
    const childFile = path.join(primeDir, 'session-artifacts', rootNative, 'sub-ab12cd34', `${childNative}.jsonl`);
    const gcFile = path.join(primeDir, 'session-artifacts', rootNative, 'session-artifacts', childNative, 'sub-ef56gh78', `${gcNative}.jsonl`);
    const writeRow = (file, id, parentSession, rlmDepth) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, [
            { type: 'session', version: 2, id, cwd: ompCwd, ...(parentSession ? { parentSession } : {}), ...(rlmDepth ? { rlmDepth } : {}) },
            { type: 'message', id: `${id}-u1`, parentId: null, message: { role: 'user', content: [{ type: 'text', text: `${id} task` }] } },
        ].map((value) => JSON.stringify(value)).join('\n') + '\n');
    };
    writeRow(rootFile, rootNative, null, 0);
    writeRow(childFile, childNative, rootFile, 1);
    writeRow(gcFile, gcNative, childFile, 2);
    const rootRoute = encodeSessionKey('prime', (0, test_types_js_1.nativeId)(rootNative));
    const childRoute = encodeSessionKey('prime', (0, test_types_js_1.nativeId)(childNative));
    const gcRoute = encodeSessionKey('prime', (0, test_types_js_1.nativeId)(gcNative));
    try {
        const listed = await get('/api/sessions');
        const child = (0, test_types_js_1.present)((0, test_types_js_1.records)(listed.body.previous).find((session) => session.id === childRoute));
        assert.ok(child, 'prime subagent is listed from the artifacts tree');
        assert.equal(child.parentId, rootRoute);
        const gc = (0, test_types_js_1.present)((0, test_types_js_1.records)(listed.body.previous).find((session) => session.id === gcRoute));
        assert.equal(gc.parentId, childRoute, 'grandchild resolves through the nested artifacts layout');
        const lineage = await get(`/api/sessions/${encodeURIComponent(rootRoute)}/lineage`);
        assert.equal(lineage.status, 200, JSON.stringify(lineage.body));
        const lineageTree = (0, test_types_js_1.record)(lineage.body.tree);
        const lineageChild = (0, test_types_js_1.present)((0, test_types_js_1.records)(lineageTree.children)[0]);
        const lineageGrandchild = (0, test_types_js_1.present)((0, test_types_js_1.records)(lineageChild.children)[0]);
        assert.equal((0, test_types_js_1.record)(lineageTree.session).id, rootRoute);
        assert.equal((0, test_types_js_1.record)(lineageChild.session).id, childRoute);
        assert.equal((0, test_types_js_1.record)(lineageGrandchild.session).id, gcRoute);
        assert.equal(lineage.body.members, 3);
        const childRelated = await get(`/api/sessions/${encodeURIComponent(childRoute)}/related`);
        assert.ok((0, test_types_js_1.records)(childRelated.body.relations).some((relation) => relation.kind === 'parent' && (0, test_types_js_1.record)(relation.session).id === rootRoute), 'the flat relations endpoint sees prime parents too');
    }
    finally {
        fs.rmSync(primeDir, { recursive: true, force: true });
        await get('/api/sessions');
    }
});
test('3-deep Antigravity brain sub-subagents resolve parents in /api/sessions and /lineage', async () => {
    const agySessionsDir = path.join(tmpHome, '.pi', 'dish', 'agy', 'sessions');
    const brainDir = path.join(tmpHome, '.gemini', 'antigravity-cli', 'brain');
    const rootNative = '11111111-aaaa-4111-8111-111111111111';
    const sub1Native = '22222222-bbbb-4222-8222-222222222222';
    const sub2Native = '33333333-cccc-4333-8333-333333333333';
    const rootFile = path.join(agySessionsDir, `${rootNative}.jsonl`);
    const sub1File = path.join(brainDir, sub1Native, '.system_generated', 'logs', 'transcript.jsonl');
    const sub2File = path.join(brainDir, sub2Native, '.system_generated', 'logs', 'transcript.jsonl');
    const writeJson = (file, data) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(data));
    };
    const writeJsonl = (file, rows) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    };
    writeJsonl(rootFile, [
        { type: 'session', version: 3, id: rootNative, cwd: '/orch', timestamp: '2026-11-20T12:00:00Z' },
        { type: 'message', id: 'm1', parentId: null, message: { role: 'user', content: [{ type: 'text', text: 'root task' }] } },
    ]);
    writeJson(path.join(brainDir, rootNative, '.system_generated', 'subagents', `${sub1Native}.json`), {
        conversationId: sub1Native,
        subagentDescriptor: { typeName: 'self', role: 'Level 1 Worker' },
        state: 'SUBAGENT_STATE_ALIVE',
        workspaceUris: ['file:///repo'],
    });
    writeJsonl(sub1File, [
        { step_index: 0, type: 'USER_INPUT', status: 'DONE', created_at: '2026-11-20T12:01:00Z', content: 'level 1 work' },
    ]);
    writeJson(path.join(brainDir, sub1Native, '.system_generated', 'subagents', `${sub2Native}.json`), {
        conversationId: sub2Native,
        subagentDescriptor: { typeName: 'research', role: 'Level 2 Sub-subagent' },
        state: 'SUBAGENT_STATE_ALIVE',
        workspaceUris: ['file:///repo/worktree'],
    });
    writeJsonl(sub2File, [
        { step_index: 0, type: 'USER_INPUT', status: 'DONE', created_at: '2026-11-20T12:02:00Z', content: 'level 2 deep work' },
    ]);
    const rootRoute = encodeSessionKey('agy', (0, test_types_js_1.nativeId)(rootNative));
    const sub1Route = encodeSessionKey('agy', (0, test_types_js_1.nativeId)(sub1Native));
    const sub2Route = encodeSessionKey('agy', (0, test_types_js_1.nativeId)(sub2Native));
    try {
        const listed = await get('/api/sessions');
        const prev = (0, test_types_js_1.records)(listed.body.previous);
        const sub1 = (0, test_types_js_1.present)(prev.find(session => session.id === sub1Route), 'sub1 in sessions');
        const sub2 = (0, test_types_js_1.present)(prev.find(session => session.id === sub2Route), 'sub2 in sessions');
        assert.equal(sub1.parentId, rootRoute);
        assert.equal(sub1.familyParentId, rootRoute);
        assert.equal(sub2.parentId, sub1Route, 'depth-3 agy sub-subagent must not orphan to null');
        assert.equal(sub2.familyParentId, sub1Route);
        const lineageFromRoot = await get(`/api/sessions/${encodeURIComponent(rootRoute)}/lineage`);
        assert.equal(lineageFromRoot.status, 200, JSON.stringify(lineageFromRoot.body));
        const tree = (0, test_types_js_1.record)(lineageFromRoot.body.tree);
        const childNode = (0, test_types_js_1.present)((0, test_types_js_1.records)(tree.children)[0], 'sub1 in lineage');
        const gcNode = (0, test_types_js_1.present)((0, test_types_js_1.records)(childNode.children)[0], 'sub2 in lineage');
        assert.equal((0, test_types_js_1.record)(tree.session).id, rootRoute);
        assert.equal((0, test_types_js_1.record)(childNode.session).id, sub1Route);
        assert.equal((0, test_types_js_1.record)(gcNode.session).id, sub2Route);
        assert.equal(lineageFromRoot.body.members, 3);
        const lineageFromLeaf = await get(`/api/sessions/${encodeURIComponent(sub2Route)}/lineage`);
        assert.equal(lineageFromLeaf.status, 200);
        assert.equal((0, test_types_js_1.record)((0, test_types_js_1.record)(lineageFromLeaf.body.tree).session).id, rootRoute, 'leaf lineage walks all the way to root');
        assert.equal(lineageFromLeaf.body.members, 3);
    }
    finally {
        fs.rmSync(agySessionsDir, { recursive: true, force: true });
        fs.rmSync(brainDir, { recursive: true, force: true });
        await get('/api/sessions');
    }
});
test('live prime subagents surface under their live parent via the display entry', async () => {
    // Prime RLM children never register with pi-dish (the daemon worker owns
    // them); liveness comes from the per-child rlm-subagent.json status.
    const primeDir = path.join(tmpHome, '.prime', 'agent');
    const sessionsDir = path.join(primeDir, 'sessions');
    const rootNative = 'prime-live-root';
    const runningNative = 'prime-live-running';
    const doneNative = 'prime-live-done';
    const rootFile = path.join(sessionsDir, `${rootNative}.jsonl`);
    const runningDir = path.join(primeDir, 'session-artifacts', rootNative, 'sub-run0001');
    const doneDir = path.join(primeDir, 'session-artifacts', rootNative, 'sub-done001');
    const runningFile = path.join(runningDir, `${runningNative}.jsonl`);
    const doneFile = path.join(doneDir, `${doneNative}.jsonl`);
    const runningRoute = encodeSessionKey('prime', (0, test_types_js_1.nativeId)(runningNative));
    const doneRoute = encodeSessionKey('prime', (0, test_types_js_1.nativeId)(doneNative));
    const writeRow = (file, id, parentSession) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, [
            { type: 'session', version: 2, id, cwd: ompCwd, ...(parentSession ? { parentSession } : {}) },
            { type: 'message', id: `${id}-u1`, parentId: null, message: { role: 'user', content: [{ type: 'text', text: `${id} task` }] } },
        ].map((value) => JSON.stringify(value)).join('\n') + '\n');
    };
    const display = (dir, file, id, status) => fs.writeFileSync(path.join(dir, 'rlm-subagent.json'), JSON.stringify({
        type: 'rlm_subagent', childId: id, sessionName: id, sessionDir: dir, sessionFile: file, status, createdAt: 1, updatedAt: 'now',
    }) + '\n');
    writeRow(rootFile, rootNative, null);
    writeRow(runningFile, runningNative, rootFile);
    writeRow(doneFile, doneNative, rootFile);
    display(runningDir, runningFile, runningNative, 'running');
    display(doneDir, doneFile, doneNative, 'completed');
    // Prime 0.10+ roots register with the resident daemon, never the bridge
    // registry; a live parent exists only while the roster lists it.
    const socket = path.join(tmpHome, 'prime-live-subagents.sock');
    const primeUserWithVault = (0, helper_refs_js_1.appendVaultAttachmentsContext)('prime user prompt', [{ item: 'bw-prime', name: 'prime-secret', fields: ['password'] }]);
    const primeEditWithVault = (0, helper_refs_js_1.appendVaultAttachmentsContext)('prime edit prompt', [{ item: 'bw-prime', name: 'prime-secret', fields: ['password'] }]);
    const fakePrime = await startFakePrimeDaemon(socket, {
        rows: [primeRow({ activeSessionId: 'prime-live-root-agent', sessionId: rootNative, sessionFile: rootFile, cwd: ompCwd, sessionName: rootNative })],
        sessionTree: {
            leafId: 'entry-1',
            flatNodes: [{
                    entry: { id: 'entry-1', parentId: null, type: 'message', timestamp: '2026-12-25T00:00:00.000Z', message: { role: 'user', content: [{ type: 'text', text: primeUserWithVault }] } },
                }],
        },
        respond: command => (command.type === 'navigate_tree' ? { data: { cancelled: false, editorText: primeEditWithVault } } : undefined),
    });
    const previousSocket = process.env.PRIME_AGENT_DAEMON_SOCKET;
    process.env.PRIME_AGENT_DAEMON_SOCKET = socket;
    resetPrimeDaemon();
    try {
        const activeOnly = await get('/api/sessions?active=1');
        const children = (0, test_types_js_1.records)(activeOnly.body.children).map((session) => session.id);
        assert.ok(children.includes(runningRoute), `running prime subagent is served: ${JSON.stringify(children)}`);
        assert.ok(!children.includes(doneRoute), 'a completed prime subagent is history, not an active row');
        const running = (0, test_types_js_1.present)((0, test_types_js_1.records)(activeOnly.body.children).find((session) => session.id === runningRoute));
        assert.equal(running.subagentLive, true);
        assert.equal(running.parentId, encodeSessionKey('prime', (0, test_types_js_1.nativeId)(rootNative)));
        const parentRoute = encodeSessionKey('prime', (0, test_types_js_1.nativeId)(rootNative));
        const parent = (0, test_types_js_1.present)((0, test_types_js_1.records)(activeOnly.body.active).find((session) => session.id === parentRoute));
        assert.equal(parent.name, rootNative, 'the roster row is the live parent');
        const capabilities = (0, test_types_js_1.record)(parent.capabilities);
        for (const capability of ['prompt', 'steer', 'followUp', 'abort', 'compact', 'models', 'setModel',
            'setThinking', 'rename', 'commands', 'queueCancel', 'tree']) {
            assert.equal(capabilities[capability], true, `Prime daemon capability ${capability}`);
        }
        assert.equal(capabilities.close, false, 'an unowned Prime root is not closeable');
        assert.equal(capabilities.restart, false);
        assert.equal(capabilities.fastMode, false, 'Prime has no fast mode');
        // The daemon-backed routes accept a Prime root instead of failing the
        // bridge-only gates: queue cancel, tree read and tree navigation.
        const queued = await post(`/api/sessions/${encodeURIComponent(parentRoute)}/queue/cancel`, { kind: 'followUp', index: 0, text: 'queued text' });
        assert.equal(queued.status, 200, JSON.stringify(queued.body));
        assert.ok(fakePrime.commands.some((command) => command.type === 'mutate_queued_message'
            && command.expectedText === 'queued text'), 'the cancel reached the daemon');
        const compacted = await post(`/api/sessions/${encodeURIComponent(parentRoute)}/command`, { message: '/compact' });
        assert.equal(compacted.status, 200, JSON.stringify(compacted.body));
        assert.ok(fakePrime.commands.some((command) => command.type === 'compact'));
        const tree = await get(`/api/sessions/${encodeURIComponent(parentRoute)}/tree`);
        assert.equal(tree.status, 200, JSON.stringify(tree.body));
        assert.equal((0, test_types_js_1.records)(tree.body.nodes)[0]?.text, 'prime user prompt', 'Prime tree strips <vault-attachments>');
        const branch = await post(`/api/sessions/${encodeURIComponent(parentRoute)}/branch`, { entryId: 'entry-1' });
        assert.equal(branch.status, 200, JSON.stringify(branch.body));
        assert.equal(branch.body.editorText, 'prime edit prompt', 'Prime branch strips <vault-attachments>');
        assert.ok(fakePrime.commands.some((command) => command.type === 'navigate_tree' && command.targetId === 'entry-1'));
        const related = await get(`/api/sessions/${encodeURIComponent(parentRoute)}/related`);
        const runningRelation = (0, test_types_js_1.present)((0, test_types_js_1.records)(related.body.relations).find((relation) => (0, test_types_js_1.record)(relation.session).id === runningRoute));
        assert.equal((0, test_types_js_1.record)(runningRelation.session).subagentLive, true, 'relation summaries carry the live-subagent flag');
    }
    finally {
        if (previousSocket === undefined)
            delete process.env.PRIME_AGENT_DAEMON_SOCKET;
        else
            process.env.PRIME_AGENT_DAEMON_SOCKET = previousSocket;
        resetPrimeDaemon();
        await fakePrime.close();
        fs.rmSync(primeDir, { recursive: true, force: true });
        invalidateRegistryCache();
        await get('/api/sessions');
    }
});
test('cwd falls back to the dir-name decode only when the decoded path exists', async () => {
    const { body } = await get('/api/sessions');
    const sess = (0, test_types_js_1.present)((0, test_types_js_1.records)(body.previous).find((s) => s.id === NO_CWD_ID));
    assert.ok(sess, 'headerless fixture should still be listed');
    assert.equal(sess.cwd, null, 'bogus decode (/home/user/my/hyphen/proj) must not be used as cwd');
});
test('GET /api/sessions?active=1 skips the historical scan', async () => {
    const { status, body } = await get('/api/sessions?active=1');
    assert.equal(status, 200);
    assert.deepEqual(body.previous, [], 'previous list omitted on active-only polls');
    assert.ok(Array.isArray(body.active));
});
test('GET /api/sessions?q= filters on message content', async () => {
    const hit = await get('/api/sessions?q=bravo');
    const sess = (0, test_types_js_1.present)((0, test_types_js_1.records)(hit.body.previous).find((s) => s.id === SESSION_ID));
    assert.ok(sess);
    // Content matches carry a snippet showing why the row is in the results…
    assert.ok(text(sess.searchSnippet).includes('bravo'), `snippet shows the hit: ${sess.searchSnippet}`);
    const miss = await get('/api/sessions?q=zzz-not-there');
    assert.ok(!(0, test_types_js_1.records)(miss.body.previous).some((s) => s.id === SESSION_ID));
    // …metadata matches (name/cwd/model/id) don't need one.
    const byName = await get('/api/sessions?q=hello');
    const metaMatch = (0, test_types_js_1.present)((0, test_types_js_1.records)(byName.body.previous).find((s) => s.id === SESSION_ID));
    assert.ok(metaMatch, 'name match');
    assert.equal(metaMatch.searchSnippet, undefined);
});
test('GET /api/sessions?active=1&q= content-matches registered sessions', async () => {
    // The sidebar's Active tab searches server-side too — a live session must
    // match on transcript content (with a snippet), not just metadata.
    const ID = '2026-07-27T10-00-00-actsrch1';
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    fs.mkdirSync(registryDir, { recursive: true });
    const sockStub = path.join(tmpHome, 'actsearch-sock-stub');
    fs.writeFileSync(sockStub, '');
    fs.writeFileSync(path.join(registryDir, `${ID}.json`), JSON.stringify({
        sessionId: ID, socketPath: sockStub, pid: process.pid, cwd: tmpHome,
        sessionFile: SESSION_FILE, name: 'plain name',
    }));
    await new Promise(r => setTimeout(r, 600)); // registry scan memo TTL
    try {
        const hit = await get('/api/sessions?active=1&q=bravo');
        const sess = (0, test_types_js_1.present)((0, test_types_js_1.records)(hit.body.active).find((s) => s.id === ID));
        assert.ok(sess, 'content match keeps the live session in the active list');
        assert.ok(text(sess.searchSnippet).includes('bravo'), `snippet shows the hit: ${sess.searchSnippet}`);
        const miss = await get('/api/sessions?active=1&q=zzz-not-there');
        assert.ok(!(0, test_types_js_1.records)(miss.body.active).some((s) => s.id === ID), 'non-matching query filters it out');
    }
    finally {
        fs.rmSync(path.join(registryDir, `${ID}.json`), { force: true });
    }
});
test('GET /api/sessions?q= speaks the filter grammar: negation, fields, dates', async () => {
    // Negation is metadata-only: the fixture's *content* has "bravo", but the
    // metadata doesn't, so -bravo must NOT hide it.
    const negContent = await get(`/api/sessions?q=${encodeURIComponent('-bravo')}`);
    assert.ok((0, test_types_js_1.records)(negContent.body.previous).some((s) => s.id === SESSION_ID), 'content-only word must not exclude via negation');
    const negName = await get(`/api/sessions?q=${encodeURIComponent('-name:hello')}`);
    assert.ok(!(0, test_types_js_1.records)(negName.body.previous).some((s) => s.id === SESSION_ID), 'name negation excludes');
    // Field terms scope to one field: "proj" is in the cwd, not the name.
    const byCwd = await get(`/api/sessions?q=${encodeURIComponent('cwd:proj')}`);
    assert.ok((0, test_types_js_1.records)(byCwd.body.previous).some((s) => s.id === SESSION_ID));
    const byWrongField = await get(`/api/sessions?q=${encodeURIComponent('name:proj')}`);
    assert.ok(!(0, test_types_js_1.records)(byWrongField.body.previous).some((s) => s.id === SESSION_ID));
    // Date bounds run against lastActivity = max(file mtime, entry timestamps),
    // so pin a dedicated fixture's mtime to a known past date.
    const DATED_ID = '2026-06-15T09-00-00-datedfix';
    const datedFile = path.join(sessionDir, `${DATED_ID}.jsonl`);
    fs.writeFileSync(datedFile, [
        { type: 'session', cwd: '/home/user/proj', timestamp: '2026-06-15T09:00:00.000Z' },
        { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'dated fixture' }], timestamp: '2026-06-15T09:00:01.000Z' } },
    ].map(e => JSON.stringify(e)).join('\n') + '\n');
    const datedAt = new Date('2026-06-15T09:00:01.000Z');
    fs.utimesSync(datedFile, datedAt, datedAt);
    const inRange = await get(`/api/sessions?q=${encodeURIComponent('dated since:2026-06-01 before:2026-07-01')}`);
    assert.ok((0, test_types_js_1.records)(inRange.body.previous).some((s) => s.id === DATED_ID));
    const tooOld = await get(`/api/sessions?q=${encodeURIComponent('dated since:2026-07-01')}`);
    assert.ok(!(0, test_types_js_1.records)(tooOld.body.previous).some((s) => s.id === DATED_ID));
    // Combined: a content term plus a negation still yields a snippet.
    const combo = await get(`/api/sessions?q=${encodeURIComponent('bravo -name:zzz')}`);
    const sess = (0, test_types_js_1.present)((0, test_types_js_1.records)(combo.body.previous).find((s) => s.id === SESSION_ID));
    assert.ok(text(sess.searchSnippet).includes('bravo'), 'snippet from the positive term');
});
// Relevance-ranking fixtures: two sessions matching "orchid". The older one
// says it in its name (first user message); the newer one only in content,
// repeatedly — recency alone would put the wrong one on top.
const RANK_NAME_ID = '2026-07-05T08-00-00-rankname';
const RANK_CONTENT_ID = '2026-07-06T08-00-00-rankbody';
{
    const write = (id, entries, mtime) => {
        const file = path.join(sessionDir, `${id}.jsonl`);
        fs.writeFileSync(file, entries.map(entry => JSON.stringify(entry)).join('\n') + '\n');
        fs.utimesSync(file, new Date(mtime), new Date(mtime));
    };
    write(RANK_NAME_ID, [
        { type: 'session', cwd: '/home/user/proj', timestamp: '2026-07-05T08:00:00.000Z' },
        { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'orchid rollout plan' }], timestamp: '2026-07-05T08:00:01.000Z' } },
    ], '2026-07-05T08:00:01.000Z');
    write(RANK_CONTENT_ID, [
        { type: 'session', cwd: '/home/user/proj', timestamp: '2026-07-06T08:00:00.000Z' },
        { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'unrelated heading' }], timestamp: '2026-07-06T08:00:01.000Z' } },
        { type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'orchid '.repeat(80) }], timestamp: '2026-07-06T08:00:02.000Z' } },
    ], '2026-07-06T08:00:02.000Z');
}
test('GET /api/sessions?q= ranks by relevance, recency only as tiebreaker', async () => {
    const { body } = await get('/api/sessions?q=orchid');
    const ids = (0, test_types_js_1.records)(body.previous).map(session => session.id).filter(id => id === RANK_NAME_ID || id === RANK_CONTENT_ID);
    assert.deepEqual(ids, [RANK_NAME_ID, RANK_CONTENT_ID], 'the name match outranks the newer session that only repeats the word');
    const named = (0, test_types_js_1.present)((0, test_types_js_1.records)(body.previous).find((s) => s.id === RANK_NAME_ID));
    const shouted = (0, test_types_js_1.present)((0, test_types_js_1.records)(body.previous).find((s) => s.id === RANK_CONTENT_ID));
    assert.ok(Number(named.searchScore) > Number(shouted.searchScore), `scores exposed to the client (${named.searchScore} vs ${shouted.searchScore})`);
    // Content occurrences count even when the metadata already explained the
    // match — the snippet rule is unchanged (metadata match ⇒ no snippet).
    assert.equal(named.searchSnippet, undefined);
    assert.ok(text(shouted.searchSnippet).includes('orchid'));
    // Field/date-only queries can't score: the list keeps its recency order.
    const meta = await get(`/api/sessions?q=${encodeURIComponent('cwd:proj')}`);
    const metaTimes = (0, test_types_js_1.records)(meta.body.previous).map(session => new Date(text(session.lastActivity) || 0).getTime());
    assert.ok(metaTimes.every((timestamp, index) => index === 0 || timestamp <= (0, test_types_js_1.present)(metaTimes[index - 1])), 'recency order');
    assert.equal((0, test_types_js_1.present)((0, test_types_js_1.records)(meta.body.previous)[0]).searchScore, undefined);
});
for (const route of ['/api/search', '/api/sessions']) {
    test(`${route} yields between slow content reads without dropping ranked results`, async (t) => {
        const index = require('../lib/session-index');
        const read = index.getSearchText;
        let elapsed = 0, ticked = false, resumed = false;
        const now = performance.now.bind(performance);
        t.mock.method(performance, 'now', () => now() + elapsed);
        t.mock.method(index, 'getSearchText', (source) => {
            if (!elapsed) {
                setImmediate(() => { ticked = true; });
                elapsed = 100; // Simulate one expensive decode without a timing assertion.
            }
            else if (ticked)
                resumed = true;
            return read(source);
        });
        const { body } = await get(`${route}?q=orchid`);
        assert.ok(resumed, 'the event loop ran before the scan finished');
        assert.deepEqual((0, test_types_js_1.records)(body.results ?? body.previous).map(row => row.id), [RANK_NAME_ID, RANK_CONTENT_ID]);
    });
}
test('GET /api/search returns flat results with multi-snippets and match counts', async () => {
    // "alpha" occurs in the fixture's name AND twice in its content ("hello
    // alpha", "delta question alpha") — a metadata match still carries content
    // snippets so the count is honest.
    const { status, body } = await get('/api/search?q=alpha');
    assert.equal(status, 200);
    assert.equal(typeof body.indexing, 'boolean');
    assert.ok(Number(body.total) >= 1);
    const sess = (0, test_types_js_1.present)((0, test_types_js_1.records)(body.results).find((s) => s.id === SESSION_ID));
    assert.ok(sess, 'fixture session in results');
    assert.ok(Number(sess.matchCount) >= 2, `content occurrences counted (got ${sess.matchCount})`);
    const snippets = Array.isArray(sess.snippets) ? sess.snippets.map(text) : [];
    assert.ok(snippets.length >= 1 && snippets.every(snippet => snippet.includes('alpha')), 'every snippet shows the token');
    // Pure metadata query (no positive plain term): matches carry no snippets.
    const byCwd = await get(`/api/search?q=${encodeURIComponent('cwd:proj')}`);
    const metaSess = (0, test_types_js_1.present)((0, test_types_js_1.records)(byCwd.body.results).find((s) => s.id === SESSION_ID));
    assert.ok(metaSess);
    assert.deepEqual(metaSess.snippets, []);
    assert.equal(metaSess.matchCount, 0);
    // Grammar holds here too: negation excludes, is:active scopes to live.
    const neg = await get(`/api/search?q=${encodeURIComponent('alpha -name:hello')}`);
    assert.ok(!(0, test_types_js_1.records)(neg.body.results).some((s) => s.id === SESSION_ID));
    const liveOnly = await get(`/api/search?q=${encodeURIComponent('alpha is:active')}`);
    assert.ok(!(0, test_types_js_1.records)(liveOnly.body.results).some((s) => s.id === SESSION_ID), 'historical session excluded by is:active');
    // Ranked, not recency-ordered: the older name match leads the newer
    // session that merely repeats the word 80 times.
    const ranked = await get('/api/search?q=orchid');
    const rankIds = (0, test_types_js_1.records)(ranked.body.results).map(session => session.id);
    assert.deepEqual(rankIds, [RANK_NAME_ID, RANK_CONTENT_ID]);
    const rankedResults = (0, test_types_js_1.records)(ranked.body.results);
    assert.ok(Number((0, test_types_js_1.present)(rankedResults[0]).searchScore) > Number((0, test_types_js_1.present)(rankedResults[1]).searchScore), 'result objects carry the score they were ranked by');
    assert.ok((0, test_types_js_1.present)(rankedResults[0]).matchCount === 1 && Number((0, test_types_js_1.present)(rankedResults[1]).matchCount) > 50, `occurrence counts stay independent of the ranking ${JSON.stringify(rankedResults.map(result => [result.id, result.matchCount]))}`);
    // Empty query browses everything, recency-first.
    const all = await get('/api/search?q=');
    assert.ok((0, test_types_js_1.records)(all.body.results).length >= 3);
    const times = (0, test_types_js_1.records)(all.body.results).map(session => new Date(text(session.lastActivity) || 0).getTime());
    assert.ok(times.every((timestamp, index) => index === 0 || timestamp <= (0, test_types_js_1.present)(times[index - 1])), 'recency order');
});
test('GET /api/search applies saved scope before the 100-result cap', async (t) => {
    const oldBudget = process.env.PI_DISH_INDEX_SYNC_BUDGET;
    process.env.PI_DISH_INDEX_SYNC_BUDGET = '1000';
    const scopeDir = path.join(tmpHome, '.pi', 'agent', 'sessions', '--scope-cap-test--');
    fs.mkdirSync(scopeDir, { recursive: true });
    t.after(() => {
        if (oldBudget === undefined)
            delete process.env.PI_DISH_INDEX_SYNC_BUDGET;
        else
            process.env.PI_DISH_INDEX_SYNC_BUDGET = oldBudget;
        fs.rmSync(scopeDir, { recursive: true, force: true });
    });
    const writeCapSession = (id, cwd, timestamp) => {
        const file = path.join(scopeDir, `${id}.jsonl`);
        fs.writeFileSync(file, [
            { type: 'session', cwd, timestamp },
            { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'scope-cap-boundary' }], timestamp } },
        ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
        const at = new Date(timestamp);
        fs.utimesSync(file, at, at);
    };
    const targetId = '2026-07-01T00-00-00-scope-target';
    writeCapSession(targetId, '/workspace/scope-target', '2026-07-01T00:00:00.000Z');
    for (let i = 0; i < 100; i++) {
        writeCapSession(`2026-07-02T00-00-${String(i).padStart(2, '0')}-scope-filler`, '/workspace/scope-other', new Date(Date.parse('2026-07-02T00:00:00.000Z') + i * 1000).toISOString());
    }
    const unscoped = await get('/api/search?q=scope-cap-boundary');
    assert.equal(unscoped.body.total, 101);
    assert.equal((0, test_types_js_1.records)(unscoped.body.results).length, 100);
    assert.ok(!(0, test_types_js_1.records)(unscoped.body.results).some((s) => s.id === targetId), 'the older target is beyond the unscoped cap');
    // Snippets and occurrence counts are built only for the rows the cap keeps
    // (a query matching hundreds of sessions used to build them for every match
    // and then discard most): the kept rows must still carry both, and the
    // slice must still be relevance/recency-ordered.
    const kept = (0, test_types_js_1.records)(unscoped.body.results);
    assert.ok(kept.every((s) => Number(s.matchCount) === 1
        && Array.isArray(s.snippets) && s.snippets.map(text).some((snippet) => snippet.includes('scope-cap-boundary'))), 'kept rows keep their occurrence count and snippet');
    const keptTimes = kept.map((s) => new Date(text(s.lastActivity) || 0).getTime());
    assert.ok(keptTimes.every((timestamp, index) => index === 0 || timestamp <= (0, test_types_js_1.present)(keptTimes[index - 1])), 'recency order survives the capped slice');
    const scoped = await get(`/api/search?q=scope-cap-boundary&scope=${encodeURIComponent('cwd:scope-target')}`);
    assert.equal(scoped.body.total, 1, 'total describes the scoped result set');
    assert.deepEqual((0, test_types_js_1.records)(scoped.body.results).map((s) => s.id), [targetId]);
    assert.equal(scoped.body.hiddenByScopes, 100, 'hidden count covers the full pre-cap query result set');
});
test('GET /api/sessions reports indexing:false once the corpus is indexed', async () => {
    const { body } = await get('/api/sessions');
    assert.equal(body.indexing, false);
});
test('GET /messages returns the tail with indexes', async () => {
    const { body } = await get(`/api/sessions/${SESSION_ID}/messages`);
    assert.equal(body.totalMessages, 5);
    assert.equal(body.firstIndex, 0);
    assert.equal(body.lastIndex, 4);
    assert.equal(body.hasMore, false);
    assert.deepEqual((0, test_types_js_1.records)(body.messages).map((m) => m.index), [0, 1, 2, 3, 4]);
    assert.deepEqual((0, test_types_js_1.records)(body.messages).map((m) => m.role), ['user', 'assistant', 'toolResult', 'user', 'assistant']);
    // Entry id + generation stats ride the message (share deep links, tok/s).
    const last = (0, test_types_js_1.present)((0, test_types_js_1.records)(body.messages)[4]);
    assert.equal(last.id, 'ent5');
    assert.equal(last.durationMs, 2000);
    assert.equal(last.outputTokens, 60);
    assert.equal(last.provider, 'test');
    assert.equal(last.model, 'selected-model');
    assert.equal(last.responseModel, 'routed-model');
    assert.deepEqual(last.usage, {
        input: 200, output: 60, cacheRead: 0, cacheWrite: 0, totalTokens: 1234,
        cost: { total: 0.02 },
    }, 'usage API exposes only documented counters and estimated costs');
});
test('GET /messages honors limit / before / after cursors', async () => {
    const tail = await get(`/api/sessions/${SESSION_ID}/messages?limit=2`);
    assert.deepEqual((0, test_types_js_1.records)(tail.body.messages).map((m) => m.index), [3, 4]);
    assert.equal(tail.body.hasMore, true);
    const older = await get(`/api/sessions/${SESSION_ID}/messages?limit=2&before=3`);
    assert.deepEqual((0, test_types_js_1.records)(older.body.messages).map((m) => m.index), [1, 2]);
    assert.equal(older.body.hasMore, true);
    const catchup = await get(`/api/sessions/${SESSION_ID}/messages?after=2`);
    assert.deepEqual((0, test_types_js_1.records)(catchup.body.messages).map((m) => m.index), [3, 4]);
    // Only a client requesting a pageable gap may omit the older part of an append.
    for (const query of ['view=client&limit=1', 'tailLimit=1']) {
        const legacy = await get(`/api/sessions/${SESSION_ID}/messages?after=1&${query}`);
        assert.deepEqual((0, test_types_js_1.records)(legacy.body.messages).map(m => m.index), [2, 3, 4]);
        assert.equal(legacy.body.catchup, undefined);
    }
    for (const [after, indices] of [[4, []], [3, [4]], [2, [3, 4]], [1, [3, 4]]]) {
        const bounded = await get(`/api/sessions/${SESSION_ID}/messages?after=${after}&view=client&tailLimit=2`);
        assert.deepEqual((0, test_types_js_1.records)(bounded.body.messages).map(m => m.index), indices);
        assert.equal(bounded.body.firstIndex, indices.at(0) ?? null);
        assert.equal(bounded.body.lastIndex, indices.at(-1) ?? null);
        assert.equal(bounded.body.totalMessages, 5);
    }
    // A non-numeric cursor must not defeat the limit and dump the whole session
    // with null indexes — it falls through to the limited tail.
    const bogus = await get(`/api/sessions/${SESSION_ID}/messages?after=abc&limit=2`);
    assert.deepEqual((0, test_types_js_1.records)(bogus.body.messages).map((m) => m.index), [3, 4]);
    assert.ok((0, test_types_js_1.records)(bogus.body.messages).every((m) => Number.isFinite(m.index)), 'indexes stay numeric');
});
test('GET /messages moves historical image bytes to a cacheable resource', async () => {
    const { body } = await get(`/api/sessions/${SESSION_ID}/messages`);
    const messages = (0, test_types_js_1.records)(body.messages);
    const thirdMessage = (0, test_types_js_1.present)(messages[2]);
    const image = (0, test_types_js_1.present)((0, test_types_js_1.records)(thirdMessage.content).find(block => block.type === 'image'));
    assert.ok(image.url, 'message payload carries an image resource URL');
    assert.match(text(image.url), /\/messages\/img00001\/images\/1$/, 'resource identity is the stable JSONL entry id');
    assert.equal(image.data, undefined, 'base64 bytes are not duplicated into chat JSON');
    const res = await fetch(base + text(image.url));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), TINY_PNG);
    const invalid = await fetch(`${base}/api/sessions/${SESSION_ID}/messages/%20/images/0`);
    assert.equal(invalid.status, 400, 'malformed entry ids are rejected');
});
test('OMP blob-store image refs resolve to the stored bytes', async () => {
    const { body } = await get(`/api/sessions/${encodeURIComponent(OMP_BLOB_ROUTE_ID)}/messages`);
    const images = (0, test_types_js_1.records)(body.messages).flatMap(message => (0, test_types_js_1.records)(message.content))
        .filter(block => block.type === 'image');
    assert.equal(images.length, 2);
    assert.ok(images.every(block => block.url && block.data === undefined), 'blob refs are projected to resource URLs, never sent to the client as bogus base64');
    const ok = await fetch(base + text((0, test_types_js_1.present)(images[0]).url));
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await ok.arrayBuffer()), TINY_PNG, 'bytes come from ~/.omp/agent/blobs, not from base64-decoding the ref');
    const missing = await fetch(base + text((0, test_types_js_1.present)(images[1]).url));
    assert.equal(missing.status, 404, 'a missing/pruned blob 404s instead of serving garbage bytes');
});
test('historical image resource stays stable after active branch navigation', async () => {
    const before = await get(`/api/sessions/${IMAGE_TREE_ID}/messages`);
    const image = (0, test_types_js_1.present)((0, test_types_js_1.records)(before.body.messages).flatMap(message => (0, test_types_js_1.records)(message.content))
        .find(block => block.type === 'image'));
    assert.match(text(image.url), /\/messages\/image001\/images\/0$/);
    const first = await fetch(base + text(image.url));
    assert.equal(first.status, 200);
    assert.deepEqual(Buffer.from(await first.arrayBuffer()), TINY_PNG);
    fs.appendFileSync(IMAGE_TREE_FILE, JSON.stringify({
        type: 'message', id: 'retry001', parentId: 'base0001',
        message: { role: 'user', content: [{ type: 'text', text: 'take the other branch' }] },
    }) + '\n');
    const after = await get(`/api/sessions/${IMAGE_TREE_ID}/messages`);
    assert.equal((0, test_types_js_1.records)(after.body.messages).some(message => (0, test_types_js_1.records)(message.content).some(block => block.type === 'image')), false, 'image entry is no longer on the active branch');
    const second = await fetch(base + text(image.url));
    assert.equal(second.status, 200, 'old lazy resource URL remains addressable');
    assert.deepEqual(Buffer.from(await second.arrayBuffer()), TINY_PNG, 'the stable URL still resolves to the original entry bytes');
});
test('large chat JSON negotiates gzip and materially reduces wire bytes', async () => {
    const resource = `/api/sessions/${BANDWIDTH_ID}/messages`;
    const identity = await rawGet(resource, { 'Accept-Encoding': 'identity' });
    const gzip = await rawGet(resource, { 'Accept-Encoding': 'gzip' });
    assert.equal(identity.status, 200);
    assert.equal(gzip.status, 200);
    assert.equal(gzip.headers['content-encoding'], 'gzip');
    assert.match(gzip.headers.vary || '', /Accept-Encoding/i);
    assert.deepEqual(zlib.gunzipSync(gzip.body), identity.body, 'compression preserves the JSON bytes');
    assert.ok(gzip.body.length < identity.body.length * 0.5, `expected at least 50% savings (${identity.body.length} -> ${gzip.body.length})`);
});
test('GET /search returns match indexes with roles', async () => {
    const { body } = await get(`/api/sessions/${SESSION_ID}/search?q=alpha`);
    assert.equal(body.totalMessages, 5);
    assert.deepEqual(body.matches, [
        { index: 0, role: 'user' },
        { index: 3, role: 'user' },
    ]);
});
test('GET /search matches tool results and is case-insensitive', async () => {
    const { body } = await get(`/api/sessions/${SESSION_ID}/search?q=CHARLIE`);
    assert.deepEqual(body.matches, [{ index: 2, role: 'toolResult' }]);
});
test('GET /search requires all tokens to match within one message', async () => {
    const both = await get(`/api/sessions/${SESSION_ID}/search?q=delta alpha`);
    assert.deepEqual((0, test_types_js_1.records)(both.body.matches).map((m) => m.index), [3]);
    const none = await get(`/api/sessions/${SESSION_ID}/search?q=delta bravo`);
    assert.deepEqual(none.body.matches, []);
});
test('GET /search mode=any returns relevant messages for session-wide advanced matches', async () => {
    const advanced = await get(`/api/search?q=${encodeURIComponent('delta bravo')}`);
    assert.ok((0, test_types_js_1.records)(advanced.body.results).some((s) => s.id === SESSION_ID), 'advanced search keeps session-wide AND semantics');
    const clickThrough = await get(`/api/sessions/${SESSION_ID}/search?q=${encodeURIComponent('delta bravo')}&mode=any`);
    assert.deepEqual(clickThrough.body.matches, [
        { index: 1, role: 'assistant' },
        { index: 3, role: 'user' },
    ]);
});
test('GET /search with empty query or unknown session', async () => {
    const empty = await get(`/api/sessions/${SESSION_ID}/search?q=`);
    assert.deepEqual(empty.body.matches, []);
    const missing = await get('/api/sessions/nope/search?q=x');
    assert.equal(missing.status, 404);
});
test('GET /api/dirs fuzzy-finds directories under $HOME', async () => {
    const { status, body } = await getArray('/api/dirs?q=alpha');
    assert.equal(status, 200);
    const hit = (0, test_types_js_1.present)(body.find(directory => directory.path === realCwd));
    assert.equal(hit.short, '~/workspace/proj-alpha');
    // typo tolerance comes from in-order char matching
    const fuzzy = await getArray('/api/dirs?q=wkspalpha');
    assert.ok(fuzzy.body.some(directory => directory.path === realCwd));
});
test('GET /api/dirs/children lists subdirs, excluding dotdirs and heavies', async () => {
    const treeRoot = path.join(tmpHome, 'treeroot');
    fs.mkdirSync(path.join(treeRoot, 'alpha'), { recursive: true });
    fs.mkdirSync(path.join(treeRoot, 'beta'), { recursive: true });
    fs.mkdirSync(path.join(treeRoot, '.hidden'), { recursive: true });
    fs.mkdirSync(path.join(treeRoot, 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(treeRoot, 'a-file.txt'), 'x\n');
    const { status, body } = await get('/api/dirs/children?path=' + encodeURIComponent(treeRoot));
    assert.equal(status, 200);
    assert.equal(body.path, treeRoot);
    const dirs = (0, test_types_js_1.records)(body.dirs);
    const names = dirs.map(directory => directory.name);
    assert.deepEqual(names, ['alpha', 'beta'], 'dotdir + node_modules + file excluded, sorted');
    assert.equal((0, test_types_js_1.present)(dirs[0]).path, path.join(treeRoot, 'alpha'));
    // ~ expands to $HOME
    const home = await get('/api/dirs/children?path=' + encodeURIComponent('~'));
    assert.equal(home.status, 200);
    assert.equal(home.body.path, tmpHome);
    assert.ok((0, test_types_js_1.records)(home.body.dirs).some((d) => d.name === 'treeroot'));
    // non-absolute → 400
    const rel = await get('/api/dirs/children?path=' + encodeURIComponent('relative/path'));
    assert.equal(rel.status, 400);
    // nonexistent → 200 with error + empty dirs (degrade, don't blank)
    const missing = await get('/api/dirs/children?path=' + encodeURIComponent(path.join(tmpHome, 'no-such-dir')));
    assert.equal(missing.status, 200);
    assert.deepEqual(missing.body.dirs, []);
    assert.ok(missing.body.error);
});
test('GET /files fuzzy-searches the session cwd', async () => {
    const { status, body } = await get(`/api/sessions/${REAL_CWD_ID}/files?q=main`);
    assert.equal(status, 200);
    assert.equal(body.cwd, realCwd);
    assert.ok((0, test_types_js_1.records)(body.files).some((f) => f.path === 'src/main.js'));
});
test('GET /files completes absolute paths outside the session cwd', async () => {
    // partial basename → the matching directory, flagged so the client drills in
    let { status, body } = await get(`/api/sessions/${REAL_CWD_ID}/files?q=${encodeURIComponent(tmpHome + '/scr')}`);
    assert.equal(status, 200);
    const dirHit = (0, test_types_js_1.present)((0, test_types_js_1.records)(body.files).find((f) => f.path === path.join(tmpHome, 'scratch')));
    assert.ok(dirHit, 'scratch dir suggested from its absolute parent');
    assert.equal(dirHit.isDir, true);
    // trailing slash → list inside that directory
    ({ body } = await get(`/api/sessions/${REAL_CWD_ID}/files?q=${encodeURIComponent(tmpHome + '/scratch/')}`));
    const fileHit = (0, test_types_js_1.present)((0, test_types_js_1.records)(body.files).find((f) => f.path === path.join(tmpHome, 'scratch', 'notes.md')));
    assert.ok(fileHit && !fileHit.isDir);
});
test('GET /files completes ~ and ../ tokens, preserving the typed form', async () => {
    // ~ expands against $HOME but suggestions stay ~-relative
    let { body } = await get(`/api/sessions/${REAL_CWD_ID}/files?q=${encodeURIComponent('~/scratch/no')}`);
    assert.ok((0, test_types_js_1.records)(body.files).some((f) => f.path === '~/scratch/notes.md'));
    // dotfiles hidden unless the partial starts with a dot
    ({ body } = await get(`/api/sessions/${REAL_CWD_ID}/files?q=${encodeURIComponent('~/')}`));
    assert.ok(!(0, test_types_js_1.records)(body.files).some((f) => text(f.path).includes('/.')), 'no dotfiles for a bare listing');
    ({ body } = await get(`/api/sessions/${REAL_CWD_ID}/files?q=${encodeURIComponent('~/.p')}`));
    assert.ok((0, test_types_js_1.records)(body.files).some((f) => f.path === '~/.pi' && f.isDir));
    // ../ resolves against the session cwd
    ({ body } = await get(`/api/sessions/${REAL_CWD_ID}/files?q=${encodeURIComponent('../proj-al')}`));
    assert.ok((0, test_types_js_1.records)(body.files).some((f) => f.path === '../proj-alpha' && f.isDir));
});
test('GET /files path completion works even when the session cwd is missing', async () => {
    // fixture session's cwd doesn't exist, but ~ completion doesn't need it
    const { status, body } = await get(`/api/sessions/${SESSION_ID}/files?q=${encodeURIComponent('~/scratch/')}`);
    assert.equal(status, 200);
    assert.ok((0, test_types_js_1.records)(body.files).some((f) => f.path === '~/scratch/notes.md'));
});
test('GET /files with a missing cwd degrades to an empty list', async () => {
    // fixture session's cwd (/home/user/proj) does not exist on disk
    const { status, body } = await get(`/api/sessions/${SESSION_ID}/files?q=x`);
    assert.equal(status, 200);
    assert.deepEqual(body.files, []);
});
test('GET /file resolves a bare filename through the session tool calls', async () => {
    const { status, body } = await get(`/api/sessions/${REAL_CWD_ID}/file?path=findings.md`);
    assert.equal(status, 200);
    assert.equal(body.path, path.join(deepDir, 'findings.md'), 'the deep tool-written file, not a cwd guess');
    assert.equal(body.relPath, 'deep/nest/findings.md');
    assert.equal(body.content, '# deep findings\n');
    assert.equal(body.truncated, false);
});
test('GET /file reaches tool-touched files outside the cwd', async () => {
    const { status, body } = await get(`/api/sessions/${REAL_CWD_ID}/file?path=notes.md`);
    assert.equal(status, 200);
    assert.equal(body.path, path.join(scratchDir, 'notes.md'));
    assert.equal(body.relPath, null, 'outside the cwd there is no relative form');
});
test('GET /file serves cwd-relative paths and strips :line suffixes', async () => {
    const { status, body } = await get(`/api/sessions/${REAL_CWD_ID}/file?path=${encodeURIComponent('src/main.js:1')}`);
    assert.equal(status, 200);
    assert.equal(body.content, 'console.log(1);\n');
    assert.equal(body.line, 1);
});
test('GET /file returns image metadata while a resource route serves the bytes', async () => {
    const { status, body } = await get(`/api/sessions/${REAL_CWD_ID}/file?path=preview.png`);
    assert.equal(status, 200);
    assert.equal((0, test_types_js_1.record)(body.image).mimeType, 'image/png');
    assert.ok((0, test_types_js_1.record)(body.image).url, 'viewer JSON carries a resource URL');
    assert.equal((0, test_types_js_1.record)(body.image).data, undefined, 'viewer JSON does not carry base64 bytes');
    const res = await fetch(base + text((0, test_types_js_1.record)(body.image).url));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), TINY_PNG);
});
test('GET /file returns video metadata and serves Range requests (206/416/HEAD/If-Range) with path safety', async () => {
    const payload = Buffer.alloc(4096);
    for (let i = 0; i < payload.length; i++)
        payload[i] = i % 251;
    const videoFiles = [
        ['demo.mp4', 'video/mp4'],
        ['demo.m4v', 'video/mp4'],
        ['demo.webm', 'video/webm'],
        ['demo.mov', 'video/quicktime'],
        ['demo.ogv', 'video/ogg'],
        ['demo.mkv', 'video/x-matroska'],
    ];
    for (const [name] of videoFiles)
        fs.writeFileSync(path.join(realCwd, name), payload);
    fs.writeFileSync(path.join(tmpHome, 'secret.mp4'), payload);
    for (const [name, expectedMime] of videoFiles) {
        const { status, body } = await get(`/api/sessions/${REAL_CWD_ID}/file?path=${encodeURIComponent(name)}`);
        assert.equal(status, 200, name);
        const video = (0, test_types_js_1.record)(body.video);
        assert.equal(video.mimeType, expectedMime);
        assert.ok(typeof video.url === 'string' && video.url.includes('/file/content?path='), `${name} carries a content URL`);
        // Full response advertises Accept-Ranges and never compresses video.
        const full = await rawGet(text(video.url), { 'Accept-Encoding': 'gzip' });
        assert.equal(full.status, 200);
        assert.equal(full.headers['content-type'], expectedMime);
        assert.equal(full.headers['accept-ranges'], 'bytes');
        assert.equal(full.headers['content-encoding'], undefined, 'video stream must not be gzip-compressed');
        assert.equal(full.headers['content-length'], String(payload.length));
        assert.deepEqual(full.body, payload);
    }
    const mp4Url = `/api/sessions/${REAL_CWD_ID}/file/content?path=demo.mp4`;
    // iOS Safari mandatory initial 2-byte probe (`bytes=0-1`).
    const probe = await rawGet(mp4Url, { Range: 'bytes=0-1' });
    assert.equal(probe.status, 206);
    assert.equal(probe.headers['accept-ranges'], 'bytes');
    assert.equal(probe.headers['content-type'], 'video/mp4');
    assert.equal(probe.headers['content-range'], `bytes 0-1/${payload.length}`);
    assert.equal(probe.headers['content-length'], '2');
    assert.deepEqual(probe.body, payload.subarray(0, 2));
    // Mid-stream seek, open-ended range, and suffix range.
    const mid = await rawGet(mp4Url, { Range: 'bytes=100-149' });
    assert.equal(mid.status, 206);
    assert.equal(mid.headers['content-range'], `bytes 100-149/${payload.length}`);
    assert.deepEqual(mid.body, payload.subarray(100, 150));
    const tail = await rawGet(mp4Url, { Range: 'bytes=4080-' });
    assert.equal(tail.status, 206);
    assert.equal(tail.headers['content-range'], `bytes 4080-${payload.length - 1}/${payload.length}`);
    assert.deepEqual(tail.body, payload.subarray(4080));
    const suffix = await rawGet(mp4Url, { Range: 'bytes=-12' });
    assert.equal(suffix.status, 206);
    assert.equal(suffix.headers['content-range'], `bytes ${payload.length - 12}-${payload.length - 1}/${payload.length}`);
    assert.deepEqual(suffix.body, payload.subarray(payload.length - 12));
    // Unsatisfiable range -> 416 with total size.
    const badRange = await rawGet(mp4Url, { Range: `bytes=${payload.length + 10}-` });
    assert.equal(badRange.status, 416);
    assert.equal(badRange.headers['content-range'], `bytes */${payload.length}`);
    assert.equal(badRange.body.length, 0);
    // If-Range: matching ETag yields 206, stale ETag falls back to 200 full body.
    const etag = String(probe.headers.etag || '');
    assert.ok(etag.startsWith('"'));
    const matched = await rawGet(mp4Url, { Range: 'bytes=0-9', 'If-Range': etag });
    assert.equal(matched.status, 206);
    assert.deepEqual(matched.body, payload.subarray(0, 10));
    const mismatched = await rawGet(mp4Url, { Range: 'bytes=0-9', 'If-Range': '"stale-etag"' });
    assert.equal(mismatched.status, 200);
    assert.deepEqual(mismatched.body, payload);
    // HEAD returns range headers with empty body.
    const headRes = await fetch(base + mp4Url, { method: 'HEAD', headers: { Range: 'bytes=0-1' } });
    assert.equal(headRes.status, 206);
    assert.equal(headRes.headers.get('accept-ranges'), 'bytes');
    assert.equal(headRes.headers.get('content-range'), `bytes 0-1/${payload.length}`);
    assert.equal(headRes.headers.get('content-length'), '2');
    assert.equal((await headRes.arrayBuffer()).byteLength, 0);
    // Existing path-safety checks still reject traversal / outside-cwd video paths.
    assert.equal((await fetch(`${base}/api/sessions/${REAL_CWD_ID}/file/content?path=${encodeURIComponent('../../secret.mp4')}`)).status, 404);
    assert.equal((await fetch(`${base}/api/sessions/${REAL_CWD_ID}/file/content?path=${encodeURIComponent(path.join(tmpHome, 'secret.mp4'))}`)).status, 404);
});
test('GET /file and /file/content serve .glb/.gltf models with 206 Range and gate sibling .ktx2/.bin assets', async () => {
    const meshesDir = path.join(realCwd, 'assets', 'weapons', 'meshes');
    const texDir = path.join(realCwd, 'assets', 'textures', 'material');
    fs.mkdirSync(meshesDir, { recursive: true });
    fs.mkdirSync(texDir, { recursive: true });
    const glbBytes = Buffer.alloc(2048);
    glbBytes.write('glTF', 0, 'ascii');
    for (let i = 4; i < glbBytes.length; i++)
        glbBytes[i] = i % 251;
    const ktxBytes = Buffer.concat([
        Buffer.from([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a, 0x2b, 0x00, 0x00, 0x00]),
        Buffer.alloc(256, 0x00),
    ]);
    const binBytes = Buffer.from([0x00, 0x01, 0x02, 0x03, 0x7f, 0xff]);
    fs.writeFileSync(path.join(meshesDir, 'rifle.glb'), glbBytes);
    fs.writeFileSync(path.join(meshesDir, 'mesh.bin'), binBytes);
    fs.writeFileSync(path.join(texDir, 'rifle_base.ktx2'), ktxBytes);
    fs.writeFileSync(path.join(tmpHome, 'outside.ktx2'), ktxBytes);
    // /file returns model metadata with a content URL.
    const preview = await get(`/api/sessions/${REAL_CWD_ID}/file?path=${encodeURIComponent('assets/weapons/meshes/rifle.glb')}`);
    assert.equal(preview.status, 200);
    const model = (0, test_types_js_1.record)(preview.body.model);
    assert.equal(model.mimeType, 'model/gltf-binary');
    assert.ok(typeof model.url === 'string' && model.url.includes('/file/content?path='));
    // /file/content serves .glb with model/gltf-binary, nosniff, no gzip, and 206 Range.
    const fullGlb = await rawGet(text(model.url), { 'Accept-Encoding': 'gzip' });
    assert.equal(fullGlb.status, 200);
    assert.equal(fullGlb.headers['content-type'], 'model/gltf-binary');
    assert.equal(fullGlb.headers['x-content-type-options'], 'nosniff');
    assert.equal(fullGlb.headers['accept-ranges'], 'bytes');
    assert.equal(fullGlb.headers['content-encoding'], undefined, 'binary GLB must not be gzip-compressed');
    assert.deepEqual(fullGlb.body, glbBytes);
    const rangedGlb = await rawGet(`/api/sessions/${REAL_CWD_ID}/file/content?path=${encodeURIComponent('assets/weapons/meshes/rifle.glb')}`, { Range: 'bytes=0-15' });
    assert.equal(rangedGlb.status, 206);
    assert.equal(rangedGlb.headers['content-type'], 'model/gltf-binary');
    assert.equal(rangedGlb.headers['content-range'], `bytes 0-15/${glbBytes.length}`);
    assert.deepEqual(rangedGlb.body, glbBytes.subarray(0, 16));
    // Sibling/ancestor .ktx2 and .bin under cwd serve raw with nosniff; /file still refuses preview (415).
    const ktxAbs = path.join(texDir, 'rifle_base.ktx2');
    const ktxPreview = await get(`/api/sessions/${REAL_CWD_ID}/file?path=${encodeURIComponent(ktxAbs)}`);
    assert.equal(ktxPreview.status, 415);
    const ktxRes = await rawGet(`/api/sessions/${REAL_CWD_ID}/file/content?path=${encodeURIComponent(ktxAbs)}`, { 'Accept-Encoding': 'gzip' });
    assert.equal(ktxRes.status, 200);
    assert.equal(ktxRes.headers['content-type'], 'image/ktx2');
    assert.equal(ktxRes.headers['x-content-type-options'], 'nosniff');
    assert.equal(ktxRes.headers['content-encoding'], undefined, 'KTX2 must not be gzip-compressed');
    assert.deepEqual(ktxRes.body, ktxBytes);
    const binRes = await rawGet(`/api/sessions/${REAL_CWD_ID}/file/content?path=${encodeURIComponent(path.join(meshesDir, 'mesh.bin'))}`);
    assert.equal(binRes.status, 200);
    assert.equal(binRes.headers['content-type'], 'application/octet-stream');
    assert.equal(binRes.headers['x-content-type-options'], 'nosniff');
    assert.deepEqual(binRes.body, binBytes);
    // KTX2 outside the session's allowed reach returns 404.
    const outsideRes = await fetch(`${base}/api/sessions/${REAL_CWD_ID}/file/content?path=${encodeURIComponent(path.join(tmpHome, 'outside.ktx2'))}`);
    assert.equal(outsideRes.status, 404);
    const traverseRes = await fetch(`${base}/api/sessions/${REAL_CWD_ID}/file/content?path=${encodeURIComponent('../../outside.ktx2')}`);
    assert.equal(traverseRes.status, 404);
    // Published .glb downloads carry Content-Disposition attachment with RFC 5987 filename* encoding while keeping sandbox CSP.
    const specialGlb = path.join(meshesDir, "rifle'(1)*.glb");
    fs.writeFileSync(specialGlb, glbBytes);
    const pubRes = await fetch(`${base}/api/pages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: specialGlb, renderer: 'file' }),
    });
    assert.equal(pubRes.status, 200);
    const pub = (0, test_types_js_1.record)(await pubRes.json());
    const dlRes = await fetch(`${base}${text(pub.path)}?content=1`);
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.headers.get('content-type'), 'model/gltf-binary');
    assert.equal(dlRes.headers.get('content-disposition'), `attachment; filename="rifle'(1)*.glb"; filename*=UTF-8''rifle%27%281%29%2A.glb`);
    assert.match(dlRes.headers.get('content-security-policy') || '', /\bsandbox\b/);
    assert.deepEqual(Buffer.from(await dlRes.arrayBuffer()), glbBytes);
});
test('published file pages and transcript video attachments serve video with Range support', async () => {
    const bytes = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz');
    const videoPath = path.join(realCwd, 'published-clip.mp4');
    fs.writeFileSync(videoPath, bytes);
    const published = await post('/api/pages', {
        path: videoPath, sessionId: REAL_CWD_ID, renderer: 'file',
    });
    assert.equal(published.status, 200);
    const pageRes = await fetch(base + text(published.body.path));
    assert.equal(pageRes.status, 200);
    assert.match(pageRes.headers.get('content-security-policy') ?? '', /media-src 'self' http: https:/);
    const html = await pageRes.text();
    assert.match(html, /<video[^>]+controls[^>]+playsinline[^>]+preload="metadata"/);
    assert.doesNotMatch(html, /\bautoplay\b/i);
    const videoScript = (0, test_types_js_1.present)((0, test_types_js_1.present)(html.match(/<script>([\s\S]*?)<\/script>/))[1]);
    const scriptHash = crypto.createHash('sha256').update(videoScript).digest('base64');
    assert.ok(pageRes.headers.get('content-security-policy')?.includes(`script-src 'sha256-${scriptHash}';`));
    const videoSrc = (0, test_types_js_1.present)((0, test_types_js_1.present)(html.match(/<video[^>]+src="([^"]+)"/))[1]).replace(/&amp;/g, '&');
    const ranged = await rawGet(videoSrc, { Range: 'bytes=4-9' });
    assert.equal(ranged.status, 206);
    assert.equal(ranged.headers['content-type'], 'video/mp4');
    assert.equal(ranged.headers['accept-ranges'], 'bytes');
    assert.equal(ranged.headers['content-range'], `bytes 4-9/${bytes.length}`);
    assert.deepEqual(ranged.body, bytes.subarray(4, 10));
    await del(`/api/pages/${published.body.token}`);
    // Transcript video attachment block projected to /media/:blockIndex with Range support.
    const vidSessionId = '2026-07-04T15-00-00-vidblk01';
    fs.writeFileSync(path.join(sessionDir, `${vidSessionId}.jsonl`), [
        { type: 'session', version: 3, id: vidSessionId, cwd: realCwd, timestamp: '2026-07-04T15:00:00.000Z' },
        { type: 'message', id: 'vidmsg01', parentId: null, message: { role: 'assistant', content: [
                    { type: 'text', text: 'Attached video' },
                    { type: 'video', data: bytes.toString('base64'), mimeType: 'video/webm' },
                ] } },
    ].map(e => JSON.stringify(e)).join('\n') + '\n');
    const listRes = await get(`/api/sessions/${vidSessionId}/messages`);
    assert.equal(listRes.status, 200);
    const blocks = (0, test_types_js_1.records)((0, test_types_js_1.records)(listRes.body.messages)[0]?.content);
    const projected = blocks.find(b => b.type === 'video');
    assert.ok(projected && typeof projected.url === 'string');
    assert.equal(projected.data, undefined, 'base64 video bytes stay out of message JSON');
    const mediaRange = await rawGet(text(projected.url), { Range: 'bytes=0-3' });
    assert.equal(mediaRange.status, 206);
    assert.equal(mediaRange.headers['content-type'], 'video/webm');
    assert.equal(mediaRange.headers['accept-ranges'], 'bytes');
    assert.deepEqual(mediaRange.body, bytes.subarray(0, 4));
});
test('GET /file content serves the raw source of text previews inline', async () => {
    const resource = `/api/sessions/${REAL_CWD_ID}/file/content?path=${encodeURIComponent('deep/nest/findings.md')}`;
    const res = await fetch(base + resource);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /^text\/plain/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(await res.text(), '# deep findings\n');
});
test('large document JSON negotiates gzip with substantial savings', async () => {
    const resource = `/api/sessions/${REAL_CWD_ID}/file?path=large.md`;
    const identity = await rawGet(resource, { 'Accept-Encoding': 'identity' });
    const gzip = await rawGet(resource, { 'Accept-Encoding': 'gzip' });
    assert.equal(gzip.headers['content-encoding'], 'gzip');
    assert.deepEqual(zlib.gunzipSync(gzip.body), identity.body);
    assert.ok(gzip.body.length < identity.body.length * 0.5, `expected at least 50% savings (${identity.body.length} -> ${gzip.body.length})`);
});
test('GET /file rejects traversal and unreachable absolute paths', async () => {
    const dotdot = await get(`/api/sessions/${REAL_CWD_ID}/file?path=${encodeURIComponent('../../secret.txt')}`);
    assert.equal(dotdot.status, 404, 'lexical traversal out of the cwd must not read');
    const abs = await get(`/api/sessions/${REAL_CWD_ID}/file?path=${encodeURIComponent(path.join(tmpHome, 'secret.txt'))}`);
    assert.equal(abs.status, 404, 'absolute path outside cwd + tool trail must not read');
    const missing = await get(`/api/sessions/${REAL_CWD_ID}/file?path=never-written.md`);
    assert.equal(missing.status, 404);
    const empty = await get(`/api/sessions/${REAL_CWD_ID}/file?path=`);
    assert.equal(empty.status, 400);
});
test('GET /diff aggregates uncommitted changes across repos under the session cwd', async (t) => {
    const { execFileSync } = require('node:child_process');
    const git = (cwd, ...args) => execFileSync('git', args, {
        cwd, encoding: 'utf8',
        env: {
            ...process.env,
            GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
            GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
        },
    });
    try {
        git(tmpHome, '--version');
    }
    catch {
        return t.skip('git not available');
    }
    // A repo *under* the session cwd (the polyrepo case: cwd itself isn't one).
    const repo = path.join(realCwd, 'repo-x');
    fs.mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'init');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one\ntwo\n'); // modified
    fs.writeFileSync(path.join(repo, 'new.txt'), 'fresh\n'); // untracked
    const { status, body } = await get(`/api/sessions/${REAL_CWD_ID}/diff`);
    assert.equal(status, 200);
    assert.equal(body.root, realCwd);
    assert.equal(body.gitAvailable, true);
    const entry = (0, test_types_js_1.present)((0, test_types_js_1.records)(body.repos).find((r) => r.path === 'repo-x'));
    assert.ok(entry, 'repo under the cwd is discovered');
    assert.equal(entry.branch, 'main');
    const byPath = new Map((0, test_types_js_1.records)(entry.files).map(file => [text(file.path), file]));
    assert.equal((0, test_types_js_1.record)(byPath.get('a.txt')).status, 'M');
    assert.ok(text((0, test_types_js_1.record)(byPath.get('a.txt')).patch).includes('+two'));
    assert.equal((0, test_types_js_1.record)(byPath.get('new.txt')).status, '?');
    assert.ok(text((0, test_types_js_1.record)(byPath.get('new.txt')).patch).includes('+fresh'), 'untracked files get synthesized patches');
});
test('large diff summaries defer collapsed patches and serve one on demand', async (t) => {
    const { execFileSync } = require('node:child_process');
    const git = (cwd, ...args) => execFileSync('git', args, {
        cwd, encoding: 'utf8',
        env: {
            ...process.env,
            GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
            GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
        },
    });
    try {
        git(tmpHome, '--version');
    }
    catch {
        return t.skip('git not available');
    }
    const repo = path.join(realCwd, 'repo-big');
    fs.mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    for (let i = 0; i < 7; i++)
        fs.writeFileSync(path.join(repo, `file-${i}.txt`), `old ${i}\n`);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'init');
    for (let i = 0; i < 7; i++)
        fs.writeFileSync(path.join(repo, `file-${i}.txt`), `old ${i}\nnew ${i}\n`);
    const { body } = await get(`/api/sessions/${REAL_CWD_ID}/diff`);
    const entry = (0, test_types_js_1.present)((0, test_types_js_1.records)(body.repos).find((r) => r.path === 'repo-big'));
    assert.ok(entry, 'large repo is present in the summary');
    const entryFiles = (0, test_types_js_1.records)(entry.files);
    assert.equal(entryFiles.length, 7);
    assert.ok(entryFiles.every(file => file.patch === undefined && file.patchDeferred === true), 'collapsed patch text is absent from the summary payload');
    const query = new URLSearchParams({
        repo: 'repo-big', path: 'file-3.txt', snapshot: text(body.snapshotId),
    });
    const patch = await get(`/api/sessions/${REAL_CWD_ID}/diff/patch?${query}`);
    assert.equal(patch.status, 200);
    assert.match(text(patch.body.patch), /\+new 3/);
    assert.equal(patch.body.truncated, false);
    fs.writeFileSync(path.join(repo, 'file-3.txt'), 'old 3\nnew 3\ndrifted after summary\n');
    const stale = await get(`/api/sessions/${REAL_CWD_ID}/diff/patch?${query}`);
    assert.equal(stale.status, 409);
    assert.equal(stale.body.stale, true);
    assert.equal(stale.body.patch, undefined, 'a changed working tree is never served under the old pane');
});
test('GET /diff 404s when the session cwd is unknown', async () => {
    const { status } = await get(`/api/sessions/${NO_CWD_ID}/diff`);
    assert.equal(status, 404);
});
test('POST /api/pages publishes a file and /page/:token serves it live from disk', async () => {
    const planFile = path.join(realCwd, 'plan.html');
    fs.writeFileSync(planFile, '<h1>the plan</h1>');
    const { status, body } = await post('/api/pages', {
        path: planFile, sessionId: REAL_CWD_ID, title: 'The Plan',
    });
    assert.equal(status, 200);
    assert.ok(body.token);
    assert.equal(body.path, `/page/${body.token}`);
    assert.equal(body.title, 'The Plan');
    const res = await fetch(base + text(body.path));
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/html/);
    const firstHtml = await res.text();
    assert.match(firstHtml, /<h1>the plan<\/h1>/);
    assert.match(firstHtml, new RegExp(`artifact-comments\\.js[^>]+${body.token}`), 'main page view gets the comment overlay');
    // Live from disk: an edit shows without re-publishing.
    fs.writeFileSync(planFile, '<h1>the revised plan</h1>');
    assert.match(await (await fetch(base + text(body.path))).text(), /<h1>the revised plan<\/h1>/);
    // Idempotent per path: re-publishing reuses the token.
    const again = await post('/api/pages', { path: planFile, sessionId: REAL_CWD_ID });
    assert.equal(again.body.token, body.token);
    // Listed for the session, then revocable.
    const list = await getArray(`/api/pages?sessionId=${REAL_CWD_ID}`);
    assert.ok(list.body.some(page => page.token === body.token && page.missing === false));
    const revoked = await del(`/api/pages/${body.token}`);
    assert.equal(revoked.body.revoked, true);
    assert.equal((await fetch(base + text(body.path))).status, 404);
});
// The sandbox directive of a response's enforced CSP list, or null.
function sandboxDirective(response) {
    const directives = (response.headers.get('content-security-policy') ?? '')
        .split(/[,;]/).map(directive => directive.trim());
    return directives.find(directive => /^sandbox(?:\s|$)/.test(directive)) ?? null;
}
function assertOpaqueOrigin(response, label) {
    const sandbox = sandboxDirective(response);
    assert.ok(sandbox, `${label} carries a CSP sandbox`);
    assert.match(sandbox, /\ballow-scripts\b/, `${label} keeps scripts runnable`);
    assert.doesNotMatch(sandbox, /\ballow-same-origin\b/, `${label} must not share the app origin`);
}
test('published page documents and assets run in an opaque origin, not the app\'s', async () => {
    const site = path.join(realCwd, 'isolated-site');
    fs.mkdirSync(site, { recursive: true });
    fs.writeFileSync(path.join(site, 'index.html'), '<script>localStorage.getItem("pi-dish-hosts")</script><p>isolated</p>');
    fs.writeFileSync(path.join(site, 'other.html'), '<script>fetch("/api/sessions")</script>');
    fs.writeFileSync(path.join(site, 'module.js'), 'export {};');
    const single = path.join(realCwd, 'isolated.html');
    fs.writeFileSync(single, '<p>single</p>');
    const directory = await post('/api/pages', { path: site, sessionId: REAL_CWD_ID });
    const file = await post('/api/pages', { path: single, sessionId: REAL_CWD_ID });
    try {
        const index = await fetch(`${base}/page/${directory.body.token}/`);
        assert.equal(index.status, 200);
        assert.match(await index.text(), /artifact-comments\.js/, 'the overlay is still injected');
        assertOpaqueOrigin(index, 'the directory index');
        // Any HTML under the root is a navigable document, not just index.html.
        const other = await fetch(`${base}/page/${directory.body.token}/other.html`);
        assert.equal(other.status, 200);
        assertOpaqueOrigin(other, 'a sibling HTML asset');
        // Module scripts and fetches from the opaque origin are CORS requests.
        const asset = await fetch(`${base}/page/${directory.body.token}/module.js`, { headers: { Origin: 'null' } });
        assert.equal(asset.status, 200);
        assert.equal(asset.headers.get('access-control-allow-origin'), '*');
        const single = await fetch(base + text(file.body.path));
        assert.equal(single.status, 200);
        assertOpaqueOrigin(single, 'a single-file page');
    }
    finally {
        await del(`/api/pages/${directory.body.token}`);
        await del(`/api/pages/${file.body.token}`);
    }
});
test('file-viewer pages render as standalone read-only documents', async () => {
    const viewedFile = path.join(realCwd, 'published-view.md');
    fs.writeFileSync(viewedFile, [
        '# Rendered file',
        '',
        'A **formatted** finding. $x^2$',
        '',
        '```js',
        'const answer = 42;',
        '```',
        '',
        '```',
        'def answer(): return 42',
        '```',
        '',
        '<script>globalThis.pwned = true</script>',
        '[unsafe](javascript:alert(1))',
        '',
        '| fix |',
        '|---|',
        '| one<br>two <br onclick=x> |',
    ].join('\n'));
    const published = await post('/api/pages', {
        path: viewedFile,
        sessionId: REAL_CWD_ID,
        title: 'published-view.md',
        renderer: 'file',
    });
    assert.equal(published.status, 200);
    assert.equal(published.body.renderer, 'file');
    const response = await fetch(base + text(published.body.path));
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /text\/html/);
    assert.match(response.headers.get('content-security-policy') ?? '', /default-src 'none'/);
    assertOpaqueOrigin(response, 'the file renderer, which only permits the fixed video control script');
    const html = await response.text();
    assert.match(html, /<body class="standalone-file-page">/);
    assert.match(html, /<h1>Rendered file<\/h1>/);
    assert.match(html, /A <strong>formatted<\/strong> finding/);
    assert.match(html, /class="hljs language-js"><span class="hljs-keyword">const<\/span>/);
    assert.match(html, /<code class="hljs">.*answer/);
    assert.match(html, /class="katex"/);
    assert.match(html, /&lt;script&gt;globalThis\.pwned = true&lt;\/script&gt;/);
    assert.match(html, /href="#"/);
    assert.match(html, /<td>one<br>two &lt;br onclick=x&gt;<\/td>/);
    assert.doesNotMatch(html, /<script\b/);
    assert.doesNotMatch(html, /artifact-comments|commentBubble|app\.js/, 'the standalone renderer has no app or commenting UI');
    // File-rendered pages are not valid page-comment targets, even through the
    // trusted main API.
    const comment = await post('/api/comments', {
        body: 'This should not be accepted.',
        target: {
            kind: 'page', pageToken: published.body.token,
            anchor: { type: 'text', quote: 'Rendered file' },
        },
    });
    assert.equal(comment.status, 400);
    // Oversized code stays escaped without running the highlighter.
    fs.writeFileSync(viewedFile, '```js\nconst x = "<tag>";' + 'x'.repeat(80000) + '\n```\n');
    const large = await (await fetch(base + text(published.body.path))).text();
    assert.match(large, /<code class="language-js">const x = .*&lt;tag&gt;/);
    // The view remains live from disk like every other published page.
    fs.writeFileSync(viewedFile, '## Revised file\n');
    assert.match(await (await fetch(base + text(published.body.path))).text(), /<h2>Revised file<\/h2>/);
    const image = await post('/api/pages', {
        path: path.join(realCwd, 'preview.png'),
        sessionId: REAL_CWD_ID,
        renderer: 'file',
    });
    const imageHtml = await (await fetch(base + text(image.body.path))).text();
    const imageMatch = (0, test_types_js_1.present)(imageHtml.match(/<img[^>]+src="([^"]+)"/));
    const imageSrc = (0, test_types_js_1.present)(imageMatch[1]).replace(/&amp;/g, '&');
    const imageContent = await fetch(base + imageSrc);
    assert.equal(imageContent.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await imageContent.arrayBuffer()), TINY_PNG);
    await del(`/api/pages/${published.body.token}`);
    await del(`/api/pages/${image.body.token}`);
});
test('POST /api/pages rejects malformed or unknown explicit sessionIds without creating a page', async () => {
    const artifact = path.join(realCwd, 'invalid-session-page.html');
    fs.writeFileSync(artifact, '<p>must not publish</p>');
    for (const sessionId of [null, '', { arbitrary: true }, 'x'.repeat(513)]) {
        const invalid = await post('/api/pages', { path: artifact, sessionId });
        assert.equal(invalid.status, 400);
        assert.match(text(invalid.body.error), /sessionId.*non-empty string.*512/);
    }
    const unknown = await post('/api/pages', { path: artifact, sessionId: 'missing-page-session' });
    assert.equal(unknown.status, 404);
    assert.match(text(unknown.body.error), /known active or historical session/);
    const historicalPrefix = REAL_CWD_ID.slice(0, -4);
    assert.ok(REAL_CWD_ID.startsWith(historicalPrefix));
    const partial = await post('/api/pages', { path: artifact, sessionId: historicalPrefix });
    assert.equal(partial.status, 404, 'a prefix of a historical JSONL basename is not a valid association');
    const list = await getArray('/api/pages');
    assert.ok(!list.body.some(page => page.root === artifact), 'an invalid association creates no page record');
});
test('POST /api/pages with an invalid explicit sessionId cannot mutate an existing page association', async () => {
    const artifact = path.join(realCwd, 'stable-page-session.html');
    fs.writeFileSync(artifact, '<p>stable association</p>');
    const published = await post('/api/pages', {
        path: artifact, sessionId: REAL_CWD_ID, title: 'Original title',
    });
    assert.equal(published.status, 200);
    const rejected = await post('/api/pages', {
        path: artifact, sessionId: REAL_CWD_ID.slice(0, -4), title: 'Poisoned title',
    });
    assert.equal(rejected.status, 404, 'a historical id prefix is rejected before persistence');
    const list = await getArray('/api/pages');
    const preserved = (0, test_types_js_1.present)(list.body.find(page => page.token === published.body.token));
    assert.ok(preserved);
    assert.equal(preserved.sessionId, REAL_CWD_ID);
    assert.equal(preserved.title, 'Original title');
    assert.equal(preserved.createdAt, published.body.createdAt);
    await del(`/api/pages/${published.body.token}`);
});
test('POST /api/pages accepts historical and active sessionIds with idempotent reassociation', async () => {
    const ACTIVE_ID = '2026-07-28T10-00-00-pageact1';
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    fs.mkdirSync(registryDir, { recursive: true });
    const sockStub = path.join(tmpHome, 'page-active-sock-stub');
    fs.writeFileSync(sockStub, '');
    fs.writeFileSync(path.join(registryDir, `${ACTIVE_ID}.json`), JSON.stringify({
        sessionId: ACTIVE_ID, socketPath: sockStub, pid: process.pid, cwd: realCwd,
    }));
    await new Promise(r => setTimeout(r, 600)); // registry scan memo TTL
    const artifact = path.join(realCwd, 'valid-page-sessions.html');
    fs.writeFileSync(artifact, '<p>valid associations</p>');
    try {
        const historical = await post('/api/pages', { path: artifact, sessionId: REAL_CWD_ID });
        assert.equal(historical.status, 200);
        assert.equal(historical.body.sessionId, REAL_CWD_ID);
        const active = await post('/api/pages', { path: artifact, sessionId: ACTIVE_ID });
        assert.equal(active.status, 200);
        assert.equal(active.body.token, historical.body.token, 'republishing the root reuses its page token');
        assert.equal(active.body.sessionId, ACTIVE_ID, 'a valid explicit session updates the association');
        await del(`/api/pages/${active.body.token}`);
    }
    finally {
        fs.rmSync(path.join(registryDir, `${ACTIVE_ID}.json`), { force: true });
    }
});
test('directory pages serve index.html and contained assets only', async () => {
    const dir = path.join(realCwd, 'report');
    fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), '<link href="assets/s.css"><p>report</p>');
    fs.writeFileSync(path.join(dir, 'assets', 's.css'), 'p { color: red; }');
    const { status, body } = await post('/api/pages', { path: dir, sessionId: REAL_CWD_ID });
    assert.equal(status, 200);
    // Bare token URL redirects to the trailing-slash form so the document's
    // relative asset URLs resolve under the token.
    const bare = await fetch(base + body.path, { redirect: 'manual' });
    assert.equal(bare.status, 302);
    assert.equal(bare.headers.get('location'), `${body.path}/`);
    const index = await fetch(base + body.path + '/');
    assert.match(await index.text(), /report/);
    const asset = await fetch(base + body.path + '/assets/s.css');
    assert.equal(asset.status, 200);
    assert.match(await asset.text(), /color: red/);
    // Traversal out of the root must 404 (encoded so the client can't
    // normalize it away), as must missing assets.
    assert.equal((await fetch(base + body.path + '/%2e%2e/secret.txt')).status, 404);
    assert.equal((await fetch(base + body.path + '/nope.css')).status, 404);
    await del(`/api/pages/${body.token}`);
});
test('comments support unpaginated indexing, selected reads, and acknowledgment', async () => {
    const fileTarget = {
        kind: 'file', path: path.join(realCwd, 'README.md'), relPath: 'README.md',
        anchor: { type: 'text', quote: 'alpha', prefix: '# ', suffix: '\n', startLine: 1, endLine: 1 },
    };
    const first = await post('/api/comments', {
        sessionId: REAL_CWD_ID, body: 'Clarify this heading.', target: fileTarget,
    });
    assert.equal(first.status, 201);
    assert.ok(first.body.id);
    assert.equal(first.body.acknowledgedAt, null);
    assert.equal(first.body.notifySuggested, undefined, 'creating a comment carries no agent-turn notification');
    const second = await post('/api/comments', {
        sessionId: REAL_CWD_ID, body: 'Use the stronger name.',
        target: {
            kind: 'diff', repo: 'repo-x', path: 'a.txt',
            anchor: { type: 'lines', quote: '+two', oldStart: 1, oldEnd: 1, newStart: 2, newEnd: 2 },
        },
    });
    assert.equal(second.status, 201);
    assert.equal(second.body.notifySuggested, undefined);
    const index = await get(`/api/comments/index?sessionId=${REAL_CWD_ID}`);
    assert.equal(index.status, 200);
    assert.equal(index.body.total, 2, 'the full open index is not gated by acknowledgment');
    const indexedComments = (0, test_types_js_1.records)(index.body.comments);
    assert.deepEqual(indexedComments.map(comment => comment.id), [first.body.id, second.body.id]);
    const indexedFirst = (0, test_types_js_1.present)(indexedComments[0]);
    assert.equal(indexedFirst.bodyPreview, 'Clarify this heading.');
    assert.equal(indexedFirst.sessionId, REAL_CWD_ID, 'index entries carry the session so a page overlay can read/edit them');
    const indexedAnchor = (0, test_types_js_1.record)((0, test_types_js_1.record)(indexedFirst.target).anchor);
    assert.equal(indexedAnchor.quotePreview, 'alpha');
    assert.equal(indexedAnchor.prefix, undefined, 'index omits full anchor context');
    const selected = await post('/api/comments/get', {
        sessionId: REAL_CWD_ID, ids: [second.body.id, first.body.id],
    });
    assert.equal(selected.status, 200);
    const selectedComments = (0, test_types_js_1.records)(selected.body.comments);
    assert.deepEqual(selectedComments.map(comment => comment.id), [second.body.id, first.body.id], 'the agent can fetch any inferred group in its requested order without acking earlier comments');
    assert.equal((0, test_types_js_1.record)((0, test_types_js_1.record)((0, test_types_js_1.present)(selectedComments[1]).target).anchor).prefix, '# ', 'selected fetch returns the full anchor');
    assert.deepEqual(selected.body.missing, []);
    const count = await get(`/api/comments/count?sessionId=${REAL_CWD_ID}`);
    assert.deepEqual(count.body, { total: 2 });
    const wrongSession = await post(`/api/comments/${first.body.id}/ack`, { sessionId: SESSION_ID });
    assert.equal(wrongSession.status, 403);
    const ack = await post(`/api/comments/${first.body.id}/ack`, { sessionId: REAL_CWD_ID });
    assert.equal(ack.status, 200);
    assert.ok(ack.body.acknowledgedAt);
    const indexAfterAck = await get(`/api/comments/index?sessionId=${REAL_CWD_ID}`);
    assert.deepEqual((0, test_types_js_1.records)(indexAfterAck.body.comments).map((c) => c.id), [second.body.id]);
    await post(`/api/comments/${second.body.id}/ack`, { sessionId: REAL_CWD_ID });
});
test('open comments are editable and deletable, acknowledged ones are not', async () => {
    const target = {
        kind: 'file', path: path.join(realCwd, 'README.md'), relPath: 'README.md',
        anchor: { type: 'text', quote: 'alpha', prefix: '# ', suffix: '\n' },
    };
    const editable = await post('/api/comments', {
        sessionId: REAL_CWD_ID, body: 'First wording.', target,
    });
    assert.equal(editable.status, 201);
    assert.equal(editable.body.updatedAt, undefined, 'a fresh comment has no edit stamp');
    assert.equal((await patch(`/api/comments/${editable.body.id}`, { sessionId: SESSION_ID, body: 'hijacked' })).status, 403);
    assert.equal((await patch('/api/comments/nope', { sessionId: REAL_CWD_ID, body: 'ghost' })).status, 404);
    assert.equal((await patch(`/api/comments/${editable.body.id}`, { sessionId: REAL_CWD_ID, body: '   ' })).status, 400, 'an emptied body is not an edit');
    const edited = await patch(`/api/comments/${editable.body.id}`, { sessionId: REAL_CWD_ID, body: 'Second wording.' });
    assert.equal(edited.status, 200);
    assert.equal(edited.body.body, 'Second wording.');
    assert.ok(Number(edited.body.updatedAt) >= Number(edited.body.createdAt), 'an edit stamps updatedAt');
    const readBack = await post('/api/comments/get', { sessionId: REAL_CWD_ID, ids: [editable.body.id] });
    assert.equal((0, test_types_js_1.present)((0, test_types_js_1.records)(readBack.body.comments)[0]).body, 'Second wording.');
    // Deleting drops it from the agent-facing inventory entirely.
    const disposable = await post('/api/comments', {
        sessionId: REAL_CWD_ID, body: 'Never mind.', target,
    });
    assert.equal((await del(`/api/comments/${disposable.body.id}`, { sessionId: SESSION_ID })).status, 403);
    assert.deepEqual((await del(`/api/comments/${disposable.body.id}`, { sessionId: REAL_CWD_ID })).body, { ok: true });
    const afterDelete = await get(`/api/comments/index?sessionId=${REAL_CWD_ID}`);
    assert.ok(!(0, test_types_js_1.records)(afterDelete.body.comments).some((c) => c.id === disposable.body.id), 'a deleted comment leaves the open index');
    assert.equal((await del(`/api/comments/${disposable.body.id}`, { sessionId: REAL_CWD_ID })).status, 404);
    // After acknowledgment the comment is the agent's record: frozen.
    await post(`/api/comments/${editable.body.id}/ack`, { sessionId: REAL_CWD_ID });
    const lateEdit = await patch(`/api/comments/${editable.body.id}`, { sessionId: REAL_CWD_ID, body: 'Too late.' });
    assert.equal(lateEdit.status, 409);
    assert.equal(lateEdit.body.error, 'comment already acknowledged');
    assert.equal((await del(`/api/comments/${editable.body.id}`, { sessionId: REAL_CWD_ID })).status, 409);
});
test('published-page comments inherit the page session and artifact identity', async () => {
    const artifact = path.join(realCwd, 'commentable.html');
    fs.writeFileSync(artifact, '<p>Selected artifact prose</p>');
    const page = await post('/api/pages', { path: artifact, sessionId: REAL_CWD_ID, title: 'Commentable' });
    const created = await post('/api/comments', {
        body: 'Make this more concrete.',
        target: {
            kind: 'page', pageToken: page.body.token,
            anchor: { type: 'text', quote: 'artifact prose', prefix: 'Selected ', suffix: '' },
        },
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.sessionId, REAL_CWD_ID);
    assert.equal((0, test_types_js_1.record)(created.body.target).root, artifact);
    const selected = await post('/api/comments/get', { sessionId: REAL_CWD_ID, ids: [created.body.id] });
    assert.deepEqual((0, test_types_js_1.records)(selected.body.comments).map((c) => c.id), [created.body.id]);
    await post(`/api/comments/${created.body.id}/ack`, { sessionId: REAL_CWD_ID });
    await del(`/api/pages/${page.body.token}`);
});
test('the page overlay reaches only its own page\'s open comments, from the opaque origin', async () => {
    const artifact = path.join(realCwd, 'overlay-scope.html');
    const otherArtifact = path.join(realCwd, 'overlay-other.html');
    fs.writeFileSync(artifact, '<p>Scoped overlay prose</p>');
    fs.writeFileSync(otherArtifact, '<p>Other page prose</p>');
    const page = await post('/api/pages', { path: artifact, sessionId: REAL_CWD_ID });
    const other = await post('/api/pages', { path: otherArtifact, sessionId: REAL_CWD_ID });
    const scoped = `/api/page-comments/${page.body.token}`;
    try {
        // The sandboxed overlay's calls arrive as credentialed, never-preflighted
        // requests: Origin null, text/plain JSON bodies.
        const overlay = (requestPath, payload) => fetch(base + requestPath, {
            method: 'POST', headers: { Origin: 'null', 'Content-Type': 'text/plain;charset=UTF-8' },
            body: JSON.stringify(payload),
        });
        const sessionApi = await fetch(`${base}/api/comments/index?sessionId=${REAL_CWD_ID}`, { headers: { Origin: 'null' } });
        assert.equal(sessionApi.headers.get('access-control-allow-origin'), null, 'the session API stays unreadable to pages');
        const anchor = { type: 'text', quote: 'overlay prose', prefix: 'Scoped ', suffix: '' };
        const createdRes = await overlay(scoped, { body: 'Say more here.', anchor });
        assert.equal(createdRes.status, 201);
        assert.equal(createdRes.headers.get('access-control-allow-origin'), 'null');
        assert.equal(createdRes.headers.get('access-control-allow-credentials'), 'true', 'an auth proxy\'s session cookie may ride along');
        const created = { body: responseObject(await createdRes.json()) };
        assert.deepEqual(Object.keys(created.body).sort(), ['anchor', 'body', 'createdAt', 'id'], 'pages see the comment, not its session or filesystem target');
        const elsewhere = await post(`/api/page-comments/${other.body.token}`, { body: 'Other page.', anchor });
        const sessionComment = await post('/api/comments', {
            sessionId: REAL_CWD_ID, body: 'File feedback.',
            target: { kind: 'file', path: path.join(realCwd, 'README.md'), anchor: { type: 'text', quote: 'alpha' } },
        });
        // Filed in the page's session, where the agent's skill reads it.
        const index = (0, test_types_js_1.records)((await get(`/api/comments/index?sessionId=${REAL_CWD_ID}`)).body.comments);
        assert.equal((0, test_types_js_1.record)((0, test_types_js_1.present)(index.find(entry => entry.id === created.body.id)).target).pageToken, page.body.token);
        const listed = await fetch(base + scoped, { headers: { Origin: 'null' } });
        assert.equal(listed.headers.get('access-control-allow-origin'), 'null');
        assert.deepEqual((0, test_types_js_1.records)(responseObject(await listed.json()).comments).map(comment => comment.id), [created.body.id]);
        const patched = await overlay(`${scoped}/${created.body.id}`, { body: 'Say much more here.' });
        assert.equal(responseObject(await patched.json()).body, 'Say much more here.');
        // Another page's token cannot touch this page's or the session's comments.
        for (const id of [created.body.id, sessionComment.body.id]) {
            assert.equal((await post(`/api/page-comments/${other.body.token}/${id}`, { body: 'hijack' })).status, 404);
            assert.equal((await post(`/api/page-comments/${other.body.token}/${id}/delete`, {})).status, 404);
        }
        assert.equal((await post('/api/page-comments/missing', { body: 'x', anchor })).status, 404);
        assert.equal((await post(scoped, { body: 'no anchor' })).status, 400);
        await post(`/api/comments/${elsewhere.body.id}/ack`, { sessionId: REAL_CWD_ID });
        assert.equal((await post(`/api/page-comments/${other.body.token}/${elsewhere.body.id}`, { body: 'late' })).status, 409);
        assert.deepEqual((await get(`/api/page-comments/${other.body.token}`)).body.comments, [], 'the overlay lists open comments only');
        assert.deepEqual(responseObject(await (await overlay(`${scoped}/${created.body.id}/delete`, {})).json()), { ok: true });
        assert.deepEqual((await get(scoped)).body.comments, []);
        await post(`/api/comments/${sessionComment.body.id}/ack`, { sessionId: REAL_CWD_ID });
    }
    finally {
        await del(`/api/pages/${page.body.token}`);
        await del(`/api/pages/${other.body.token}`);
    }
});
test('comments reject unanchored targets and unknown sessions/pages', async () => {
    assert.equal((await post('/api/comments', {
        sessionId: REAL_CWD_ID, body: 'no anchor', target: { kind: 'file', path: path.join(realCwd, 'README.md') },
    })).status, 400);
    assert.equal((await post('/api/comments', {
        sessionId: 'missing-session', body: 'hello',
        target: { kind: 'file', path: path.join(realCwd, 'README.md'), anchor: { type: 'text', quote: 'x' } },
    })).status, 404);
    assert.equal((await post('/api/comments', {
        sessionId: REAL_CWD_ID.slice(0, -4), body: 'partial id',
        target: { kind: 'file', path: path.join(realCwd, 'README.md'), anchor: { type: 'text', quote: 'x' } },
    })).status, 404, 'comment creation does not persist a partial Pi route');
    assert.equal((await post('/api/comments', {
        sessionId: REAL_CWD_ID, body: 'hello',
        target: { kind: 'page', pageToken: 'missing', anchor: { type: 'text', quote: 'x' } },
    })).status, 400);
    assert.equal((await post('/api/comments/get', { sessionId: REAL_CWD_ID, ids: [] })).status, 400);
    assert.equal((await get('/api/comments/index')).status, 400, 'the index must be scoped');
    assert.equal((await get('/api/comments/index?pageToken=missing')).status, 400, 'pages use their own scoped routes, not the session index');
});
test('encoded Pi aliases share the canonical raw Pi comment identity', async () => {
    const alias = encodeSessionKey('pi', (0, test_types_js_1.nativeId)(REAL_CWD_ID));
    const created = await post('/api/comments', {
        sessionId: alias, body: 'Alias identity comment.',
        target: {
            kind: 'file', path: path.join(realCwd, 'README.md'),
            anchor: { type: 'text', quote: 'alpha' },
        },
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.sessionId, REAL_CWD_ID, 'encoded Pi aliases persist as the legacy raw route');
    assert.equal((await get(`/api/comments/count?sessionId=${alias}`)).body.total, 1);
    assert.equal((await get(`/api/comments/count?sessionId=${REAL_CWD_ID}`)).body.total, 1);
    assert.equal((await post(`/api/comments/${created.body.id}/ack`, { sessionId: alias })).status, 200);
});
test('POST /api/pages validates the root but imposes no path gate', async () => {
    const rel = await post('/api/pages', { path: 'plan.html' });
    assert.equal(rel.status, 400, 'relative paths rejected');
    const missing = await post('/api/pages', { path: path.join(realCwd, 'nope.html') });
    assert.equal(missing.status, 404, 'nonexistent path rejected');
    // A directory without index.html can't be a page.
    const bare = path.join(realCwd, 'no-index');
    fs.mkdirSync(bare, { recursive: true });
    assert.equal((await post('/api/pages', { path: bare, sessionId: REAL_CWD_ID })).status, 400);
    // Deliberately no workspace containment: sharing governance rests with
    // whoever can reach the main app (an agent could copy any file into its
    // cwd anyway, so a gate would only be theater). Paths outside any session
    // cwd — /tmp artifacts, this temp HOME — publish fine.
    const outside = path.join(tmpHome, 'outside-any-cwd.html');
    fs.writeFileSync(outside, '<p>outside</p>');
    const ok = await post('/api/pages', { path: outside });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.sessionId, null, 'omitted sessionId remains null when no live cwd contains the page');
    assert.match(await (await fetch(base + ok.body.path)).text(), /<p>outside<\/p>/);
    await del(`/api/pages/${ok.body.token}`);
});
test('publishing without a sessionId infers the most specific containing cwd', async () => {
    // Nested session cwds (a checkout under a workspace root another session
    // sits in) must route to the deepest match, not bail as ambiguous — a page
    // stored with sessionId null makes every later page comment 404.
    const OUTER_ID = '2026-07-04T16-00-00-inferout';
    const INNER_ID = '2026-07-04T16-00-00-inferinn';
    const outerCwd = path.join(tmpHome, 'ws');
    const innerCwd = path.join(outerCwd, 'repo');
    fs.mkdirSync(innerCwd, { recursive: true });
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    fs.mkdirSync(registryDir, { recursive: true });
    const sockStub = path.join(tmpHome, 'infer-sock-stub');
    fs.writeFileSync(sockStub, '');
    for (const [id, cwd] of [[OUTER_ID, outerCwd], [INNER_ID, innerCwd]]) {
        fs.writeFileSync(path.join(registryDir, `${id}.json`), JSON.stringify({
            sessionId: id, socketPath: sockStub, pid: process.pid, cwd, sessionFile: SESSION_FILE,
        }));
    }
    await new Promise(r => setTimeout(r, 600)); // registry scan memo TTL
    const artifact = path.join(innerCwd, 'findings.html');
    fs.writeFileSync(artifact, '<p>findings</p>');
    try {
        const { status, body } = await post('/api/pages', { path: artifact });
        assert.equal(status, 200);
        assert.equal(body.sessionId, INNER_ID);
        const inner = await getArray(`/api/pages?sessionId=${INNER_ID}`);
        assert.ok(inner.body.some(page => page.token === body.token), 'the page routes to the deepest containing session cwd');
        await del(`/api/pages/${body.token}`);
    }
    finally {
        for (const id of [OUTER_ID, INNER_ID]) {
            fs.rmSync(path.join(registryDir, `${id}.json`), { force: true });
        }
    }
});
test('inferred alternative-harness pages and comments keep the encoded harness identity', async () => {
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    fs.mkdirSync(registryDir, { recursive: true });
    const socketPath = path.join(tmpHome, 'omp-infer-socket-stub');
    fs.writeFileSync(socketPath, '');
    const bridgeInstanceId = 'omp-infer-bridge';
    fs.writeFileSync(path.join(registryDir, `${OMP_SESSION_ID}.json`), JSON.stringify({
        protocolVersion: 2,
        wrapper: { harnessId: 'omp', name: 'Oh My Pi', wrapperVersion: 'test' },
        harnessId: 'omp', nativeSessionId: OMP_SESSION_ID, sessionId: OMP_SESSION_ID,
        bridgeInstanceId, instanceId: bridgeInstanceId,
        sessionFile: ompSessionFile, socketPath, pid: process.pid,
        startTime: (0, test_types_js_1.present)(processIdentity(process.pid)).startTime,
        cwd: ompCwd, capabilities: {}, spawnToken: null,
    }));
    await new Promise(r => setTimeout(r, 600));
    const artifact = path.join(ompCwd, 'inferred-omp.html');
    fs.writeFileSync(artifact, '<p>inferred OMP artifact</p>');
    try {
        const page = await post('/api/pages', { path: artifact });
        assert.equal(page.status, 200);
        assert.equal(page.body.sessionId, OMP_ROUTE_ID);
        const comment = await post('/api/comments', {
            body: 'Keep this canonical.',
            target: {
                kind: 'page', pageToken: page.body.token,
                anchor: { type: 'text', quote: 'OMP artifact' },
            },
        });
        assert.equal(comment.status, 201, JSON.stringify(comment.body));
        assert.equal(comment.body.sessionId, OMP_ROUTE_ID);
        await post(`/api/comments/${comment.body.id}/ack`, { sessionId: OMP_ROUTE_ID });
        await del(`/api/pages/${page.body.token}`);
    }
    finally {
        fs.rmSync(path.join(registryDir, `${OMP_SESSION_ID}.json`), { force: true });
    }
});
test('the session list forwards the registry compacting flag', async () => {
    // The bridge stamps compacting on its registry entry (auto- and manual
    // compaction alike); the list must surface it — the sidebar dot and the
    // client's per-session seed on select read it from here.
    const ID = '2026-07-24T10-00-00-compctd1';
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    fs.mkdirSync(registryDir, { recursive: true });
    const sockStub = path.join(tmpHome, 'compact-sock-stub');
    fs.writeFileSync(sockStub, '');
    fs.writeFileSync(path.join(registryDir, `${ID}.json`), JSON.stringify({
        sessionId: ID, socketPath: sockStub, pid: process.pid, cwd: tmpHome,
        sessionFile: SESSION_FILE, turnInProgress: true, compacting: true,
    }));
    await new Promise(r => setTimeout(r, 600)); // registry scan memo TTL
    try {
        const { body } = await get('/api/sessions');
        const sess = (0, test_types_js_1.present)((0, test_types_js_1.records)(body.active).find((s) => s.id === ID));
        assert.ok(sess, 'registered session is listed');
        assert.equal(sess.compacting, true);
        assert.equal(sess.turnInProgress, true);
    }
    finally {
        fs.rmSync(path.join(registryDir, `${ID}.json`), { force: true });
    }
});
test('OMP /compact routes through the advertised bridge operation and rejects overlap', async () => {
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    fs.mkdirSync(registryDir, { recursive: true });
    fs.mkdirSync(path.dirname(ompSessionFile), { recursive: true });
    if (!fs.existsSync(ompSessionFile)) {
        fs.writeFileSync(ompSessionFile, [
            { type: 'title', title: 'OMP compact route fixture' },
            { type: 'session', version: 3, id: OMP_SESSION_ID, cwd: ompCwd },
        ].map((value) => JSON.stringify(value)).join('\n') + '\n');
    }
    const socketPath = path.join(tmpHome, 'omp-compact-route.sock');
    const identity = (0, test_types_js_1.present)(processIdentity(process.pid));
    const claim = {
        protocolVersion: 2,
        wrapper: { harnessId: 'omp', name: 'Oh My Pi', wrapperVersion: 'test' },
        harnessId: 'omp', nativeSessionId: OMP_SESSION_ID, sessionId: OMP_SESSION_ID,
        sessionFile: ompSessionFile, cwd: ompCwd,
        bridgeInstanceId: 'omp-compact-route', instanceId: 'omp-compact-route',
        socketPath, pid: identity.pid, startTime: identity.startTime,
        spawnToken: null,
        capabilities: { compact: true, commands: true },
    };
    const received = [];
    const bridgeSockets = new Set();
    const bridge = net.createServer(sock => {
        bridgeSockets.add(sock);
        sock.on('close', () => bridgeSockets.delete(sock));
        sock.write(JSON.stringify({ type: 'hello', ...claim, compacting: false }) + '\n');
        sock.on('data', chunk => {
            for (const line of chunk.toString().trim().split('\n')) {
                if (!line)
                    continue;
                const command = (0, test_types_js_1.record)(JSON.parse(line));
                received.push(command);
                if (command.command !== 'compact')
                    continue;
                sock.write(JSON.stringify({ type: 'event', event: 'compaction_start', data: { reason: 'manual' } }) + '\n');
                sock.write(JSON.stringify({ type: 'response', id: command.id, success: true, data: { info: 'Compaction started' } }) + '\n');
                setTimeout(() => sock.write(JSON.stringify({
                    type: 'event', event: 'compaction_end', data: { reason: 'manual', result: { tokensBefore: 100 } },
                }) + '\n'), 120);
            }
        });
    });
    await new Promise((resolve, reject) => { bridge.once('error', reject); bridge.listen(socketPath, resolve); });
    const registryPath = path.join(registryDir, 'omp-compact-route.json');
    fs.writeFileSync(registryPath, JSON.stringify(claim));
    invalidateRegistryCache();
    try {
        const first = await post(`/api/sessions/${encodeURIComponent(OMP_ROUTE_ID)}/command`, {
            message: '/compact retain decisions',
        });
        assert.equal(first.status, 200, JSON.stringify(first.body));
        const second = await post(`/api/sessions/${encodeURIComponent(OMP_ROUTE_ID)}/command`, { message: '/compact' });
        assert.equal(second.status, 400, JSON.stringify(second.body));
        assert.match(text(second.body.error), /already in progress/i);
        assert.deepEqual(received.filter(command => command.command === 'compact').map(command => command.instructions), ['retain decisions'], 'only one compact operation reaches the bridge');
    }
    finally {
        fs.rmSync(registryPath, { force: true });
        invalidateRegistryCache();
        for (const sock of bridgeSockets)
            sock.destroy();
        await new Promise((resolve, reject) => bridge.close(error => error ? reject(error) : resolve()));
    }
});
test('OMP /compact is denied when the live bridge does not advertise it', async () => {
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    fs.mkdirSync(registryDir, { recursive: true });
    const socketPath = path.join(tmpHome, 'omp-no-compact-route.sock');
    const identity = (0, test_types_js_1.present)(processIdentity(process.pid));
    const claim = {
        protocolVersion: 2,
        wrapper: { harnessId: 'omp', name: 'Oh My Pi', wrapperVersion: 'test' },
        harnessId: 'omp', nativeSessionId: OMP_SESSION_ID, sessionId: OMP_SESSION_ID,
        sessionFile: ompSessionFile, cwd: ompCwd,
        bridgeInstanceId: 'omp-no-compact-route', instanceId: 'omp-no-compact-route',
        socketPath, pid: identity.pid, startTime: identity.startTime,
        spawnToken: null,
        capabilities: { compact: false, commands: true },
    };
    let commandCount = 0;
    const bridgeSockets = new Set();
    const bridge = net.createServer(sock => {
        bridgeSockets.add(sock);
        sock.on('close', () => bridgeSockets.delete(sock));
        sock.write(JSON.stringify({ type: 'hello', ...claim }) + '\n');
        sock.on('data', () => { commandCount++; });
    });
    await new Promise((resolve, reject) => { bridge.once('error', reject); bridge.listen(socketPath, resolve); });
    const registryPath = path.join(registryDir, 'omp-no-compact-route.json');
    fs.writeFileSync(registryPath, JSON.stringify(claim));
    invalidateRegistryCache();
    try {
        const result = await post(`/api/sessions/${encodeURIComponent(OMP_ROUTE_ID)}/command`, { message: '/compact' });
        assert.equal(result.status, 409, JSON.stringify(result.body));
        assert.match(text(result.body.error), /does not support compaction/i);
        assert.equal(commandCount, 0, 'unsupported compact never reaches the bridge socket');
    }
    finally {
        fs.rmSync(registryPath, { force: true });
        invalidateRegistryCache();
        for (const sock of bridgeSockets)
            sock.destroy();
        await new Promise((resolve, reject) => bridge.close(error => error ? reject(error) : resolve()));
    }
});
test('OMP side chat is asynchronous, capability-gated, and forwards bridge state', async () => {
    const nativeId = 'omp-side-chat-route';
    const routeId = encodeSessionKey('omp', (0, test_types_js_1.nativeId)(nativeId));
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    const socketPath = path.join(tmpHome, 'omp-side-chat-route.sock');
    fs.mkdirSync(registryDir, { recursive: true });
    const identity = (0, test_types_js_1.present)(processIdentity(process.pid));
    const claim = {
        protocolVersion: 2,
        wrapper: { harnessId: 'omp', name: 'Oh My Pi', wrapperVersion: 'test' },
        harnessId: 'omp', nativeSessionId: nativeId, sessionId: nativeId,
        bridgeInstanceId: nativeId, instanceId: nativeId,
        sessionFile: ompSessionFile, socketPath, cwd: ompCwd,
        pid: identity.pid, startTime: identity.startTime, spawnToken: null,
        capabilities: { commands: true, sideChat: true },
    };
    const chatState = (question) => ({
        id: 'chat-1', createdAt: 1000,
        turns: [{ id: 'turn-1', question: String(question), answer: '', status: 'running', startedAt: 1001, updatedAt: 1001 }],
    });
    const received = [];
    const bridgeSockets = new Set();
    const bridge = net.createServer(sock => {
        bridgeSockets.add(sock);
        sock.on('close', () => bridgeSockets.delete(sock));
        sock.on('error', () => { });
        sock.write(JSON.stringify({ type: 'hello', ...claim }) + '\n');
        let buffered = '';
        sock.on('data', chunk => {
            buffered += chunk;
            let newline;
            while ((newline = buffered.indexOf('\n')) !== -1) {
                const line = buffered.slice(0, newline);
                buffered = buffered.slice(newline + 1);
                if (!line)
                    continue;
                const command = (0, test_types_js_1.record)(JSON.parse(line));
                received.push(command);
                const data = command.command === 'side_chat_ask'
                    ? { sideChat: chatState(command.question) }
                    : { sideChat: null };
                sock.write(JSON.stringify({ type: 'response', id: command.id, success: true, data }) + '\n');
            }
        });
    });
    await new Promise((resolve, reject) => { bridge.once('error', reject); bridge.listen(socketPath, resolve); });
    const registryPath = path.join(registryDir, `${nativeId}.json`);
    fs.writeFileSync(registryPath, JSON.stringify(claim));
    invalidateRegistryCache();
    const route = `/api/sessions/${encodeURIComponent(routeId)}/side-chat`;
    try {
        const initial = await get(route);
        assert.equal(initial.status, 200, JSON.stringify(initial.body));
        assert.equal(initial.body.sideChat, null);
        assert.equal(received.length, 0, 'reading the side chat does not touch the bridge socket');
        for (const body of [{}, { question: '' }, { question: '   ' }, { question: 42 }]) {
            const blank = await post(route, body);
            assert.equal(blank.status, 400, JSON.stringify(blank.body));
            assert.match(text(blank.body.error), /usage: \/btw/);
        }
        assert.equal(received.length, 0, 'a blank question never reaches the bridge socket');
        const asked = await post(route, { question: '  why sky blue?  ' });
        assert.equal(asked.status, 200, JSON.stringify(asked.body));
        assert.deepEqual((0, test_types_js_1.record)(asked.body.sideChat), chatState('why sky blue?'));
        const askCommand = (0, test_types_js_1.present)(received.find(command => command.command === 'side_chat_ask'));
        assert.equal(askCommand.question, 'why sky blue?');
        assert.equal('chatId' in askCommand, false, 'a new side chat ask carries no chatId');
        const followUp = await post(route, { question: 'and at night?', chatId: 'chat-1' });
        assert.equal(followUp.status, 200, JSON.stringify(followUp.body));
        const followUpCommand = (0, test_types_js_1.present)(received.filter(command => command.command === 'side_chat_ask').pop());
        assert.equal(followUpCommand.question, 'and at night?');
        assert.equal(followUpCommand.chatId, 'chat-1');
        // /command '/btw q' starts a new chat too, and the blocking answer is gone.
        const beforeCommand = received.length;
        const command = await post(`/api/sessions/${encodeURIComponent(routeId)}/command`, { message: '/btw summarize this' });
        assert.equal(command.status, 200, JSON.stringify(command.body));
        assert.equal(command.body.info, 'Asked in side chat');
        assert.deepEqual((0, test_types_js_1.record)(command.body.sideChat), chatState('summarize this'));
        assert.equal('answer' in command.body, false, 'the old blocking answer field is gone');
        const commandAsk = (0, test_types_js_1.present)(received.slice(beforeCommand).find(item => item.command === 'side_chat_ask'));
        assert.equal(commandAsk.question, 'summarize this');
        assert.equal('chatId' in commandAsk, false);
        for (const action of ['cancel', 'close']) {
            const missing = await post(`${route}/${action}`, {});
            assert.equal(missing.status, 400, JSON.stringify(missing.body));
            const done = await post(`${route}/${action}`, { chatId: 'chat-1' });
            assert.equal(done.status, 200, JSON.stringify(done.body));
            assert.deepEqual(done.body, { success: true, sideChat: null });
            const forwarded = (0, test_types_js_1.present)(received.filter(item => item.command === `side_chat_${action}`).pop());
            assert.equal(forwarded.chatId, 'chat-1');
        }
        // Old wrappers predate the capability (some still advertise `btw: true`):
        // the read stays truthful and every mutating route fails closed before the
        // socket.
        claim.capabilities = { commands: true, btw: true };
        fs.writeFileSync(registryPath, JSON.stringify(claim));
        invalidateRegistryCache();
        const beforeUnsupported = received.length;
        const unsupportedRead = await get(route);
        assert.equal(unsupportedRead.status, 200, JSON.stringify(unsupportedRead.body));
        assert.equal(unsupportedRead.body.sideChat, null, 'a capability-less bridge has no side chat');
        const unsupportedAsk = await post(route, { question: 'q' });
        assert.equal(unsupportedAsk.status, 409, JSON.stringify(unsupportedAsk.body));
        assert.match(text(unsupportedAsk.body.error), /older pi-dish bridge; restart it to use side chats/);
        const unsupportedCancel = await post(`${route}/cancel`, { chatId: 'chat-1' });
        assert.equal(unsupportedCancel.status, 409, JSON.stringify(unsupportedCancel.body));
        const unsupportedCommand = await post(`/api/sessions/${encodeURIComponent(routeId)}/command`, { message: '/btw q' });
        assert.equal(unsupportedCommand.status, 409, JSON.stringify(unsupportedCommand.body));
        assert.match(text(unsupportedCommand.body.error), /older pi-dish bridge; restart it to use side chats/);
        assert.equal(received.length, beforeUnsupported, 'unsupported side-chat routes never reach the bridge socket');
    }
    finally {
        fs.rmSync(registryPath, { force: true });
        invalidateRegistryCache();
        for (const sock of bridgeSockets)
            sock.destroy();
        await new Promise((resolve, reject) => bridge.close(error => error ? reject(error) : resolve()));
    }
});
test('OMP side chat replays its snapshot and coalesces streamed deltas', async () => {
    const nativeId = 'omp-side-chat-stream';
    const routeId = encodeSessionKey('omp', (0, test_types_js_1.nativeId)(nativeId));
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    const socketPath = path.join(tmpHome, 'omp-side-chat-stream.sock');
    fs.mkdirSync(registryDir, { recursive: true });
    const identity = (0, test_types_js_1.present)(processIdentity(process.pid));
    const runningChat = {
        id: 'chat-stream', createdAt: 1000,
        turns: [{ id: 'turn-stream', question: 'why sky blue?', answer: '', status: 'running', startedAt: 1001, updatedAt: 1001 }],
    };
    const claim = {
        protocolVersion: 2,
        wrapper: { harnessId: 'omp', name: 'Oh My Pi', wrapperVersion: 'test' },
        harnessId: 'omp', nativeSessionId: nativeId, sessionId: nativeId,
        bridgeInstanceId: nativeId, instanceId: nativeId,
        sessionFile: ompSessionFile, socketPath, cwd: ompCwd,
        pid: identity.pid, startTime: identity.startTime, spawnToken: null,
        capabilities: { sideChat: true },
    };
    const bridgeSockets = new Set();
    let socket = null;
    const bridge = net.createServer(sock => {
        socket = sock;
        bridgeSockets.add(sock);
        sock.on('close', () => bridgeSockets.delete(sock));
        sock.on('error', () => { });
        sock.write(JSON.stringify({ type: 'hello', ...claim, sideChat: null }) + '\n');
    });
    await new Promise((resolve, reject) => { bridge.once('error', reject); bridge.listen(socketPath, resolve); });
    const registryPath = path.join(registryDir, `${nativeId}.json`);
    fs.writeFileSync(registryPath, JSON.stringify(claim));
    invalidateRegistryCache();
    const stream = sseReader(`${base}/api/sessions/${encodeURIComponent(routeId)}/stream`);
    const chatTurns = (event) => {
        if (eventName(event) !== 'side_chat')
            return [];
        const state = eventData(event).sideChat;
        return state === null ? [] : (0, test_types_js_1.records)((0, test_types_js_1.record)(state).turns);
    };
    const turnAnswer = (event) => {
        const turns = chatTurns(event);
        return turns.length === 1 ? String(turns[0].answer) : null;
    };
    try {
        const initial = await stream.waitFor((event) => eventName(event) === 'side_chat');
        assert.equal(eventData(initial).sideChat, null, 'a fresh stream replays the empty side chat');
        const bridgeSocket = (0, test_types_js_1.present)(socket);
        bridgeSocket.write(JSON.stringify({ type: 'event', event: 'side_chat', data: { sideChat: runningChat } }) + '\n');
        const running = await stream.waitFor((event) => turnAnswer(event) === '');
        assert.equal((0, test_types_js_1.record)(chatTurns(running)[0]).status, 'running');
        bridgeSocket.write(JSON.stringify({ type: 'event', event: 'side_chat_delta', data: { chatId: 'chat-stream', turnId: 'turn-stream', delta: 'Hel' } }) + '\n'
            + JSON.stringify({ type: 'event', event: 'side_chat_delta', data: { chatId: 'chat-stream', turnId: 'turn-stream', delta: 'lo' } }) + '\n');
        const coalesced = await stream.waitFor((event) => turnAnswer(event) === 'Hello');
        assert.equal(turnAnswer(coalesced), 'Hello');
        assert.equal(stream.events.some((event) => turnAnswer(event) === 'Hel'), false, 'both deltas coalesce into one snapshot');
    }
    finally {
        stream.close();
        fs.rmSync(registryPath, { force: true });
        invalidateRegistryCache();
        for (const sock of bridgeSockets)
            sock.destroy();
        await new Promise((resolve, reject) => bridge.close(error => error ? reject(error) : resolve()));
    }
});
test('host builtin slash commands validate arguments before any pane lookup', async () => {
    const nativeId = 'omp-host-builtin-validation';
    const routeId = encodeSessionKey('omp', (0, test_types_js_1.nativeId)(nativeId));
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    const socketPath = path.join(tmpHome, 'omp-host-builtin.sock');
    fs.mkdirSync(registryDir, { recursive: true });
    const identity = (0, test_types_js_1.present)(processIdentity(process.pid));
    const claim = {
        protocolVersion: 2,
        wrapper: { harnessId: 'omp', name: 'Oh My Pi', wrapperVersion: 'test' },
        harnessId: 'omp', nativeSessionId: nativeId, sessionId: nativeId,
        bridgeInstanceId: nativeId, instanceId: nativeId,
        sessionFile: ompSessionFile, socketPath, cwd: ompCwd,
        pid: identity.pid, startTime: identity.startTime, spawnToken: null,
        capabilities: { commands: true },
    };
    const sockets = new Set();
    const bridge = net.createServer(sock => {
        sockets.add(sock);
        sock.on('close', () => sockets.delete(sock));
        sock.on('error', () => { });
        sock.write(JSON.stringify({ type: 'hello', ...claim }) + '\n');
    });
    await new Promise((resolve, reject) => { bridge.once('error', reject); bridge.listen(socketPath, resolve); });
    const registryPath = path.join(registryDir, `${nativeId}.json`);
    fs.writeFileSync(registryPath, JSON.stringify(claim));
    invalidateRegistryCache();
    const commandRoute = `/api/sessions/${encodeURIComponent(routeId)}/command`;
    const rejects = async (message, pattern) => {
        const result = await post(commandRoute, { message });
        assert.equal(result.status, 400, JSON.stringify(result.body));
        assert.match(text(result.body.error), pattern);
    };
    try {
        await rejects('/goal', /requires arguments/);
        await rejects('/goal drop', /only available in the Oh My Pi terminal UI/);
        await rejects('/goal set', /only available in the Oh My Pi terminal UI/);
        await rejects('/shake images now', /Invalid arguments for \/shake; expected images/);
        await rejects('/goal bad\u0001objective', /Invalid arguments for \/goal/);
        // A well-formed curated command reaches the pane requirement, which is the
        // only remaining gate when the session has no tmux pane.
        const pane = await post(commandRoute, { message: '/goal set ship it' });
        assert.equal(pane.status, 409, JSON.stringify(pane.body));
        assert.match(text(pane.body.error), /requires a reachable Oh My Pi tmux pane/);
    }
    finally {
        fs.rmSync(registryPath, { force: true });
        invalidateRegistryCache();
        for (const sock of sockets)
            sock.destroy();
        await new Promise((resolve, reject) => bridge.close(error => error ? reject(error) : resolve()));
    }
});
test('OMP command discovery includes pane-backed host commands and API aliases stay capability-first', async () => {
    const nativeId = 'omp-command-filter';
    const routeId = encodeSessionKey('omp', (0, test_types_js_1.nativeId)(nativeId));
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    const socketPath = path.join(tmpHome, 'omp-command-filter.sock');
    fs.mkdirSync(registryDir, { recursive: true });
    const identity = (0, test_types_js_1.present)(processIdentity(process.pid));
    const claim = {
        protocolVersion: 2,
        wrapper: { harnessId: 'omp', name: 'Oh My Pi', wrapperVersion: 'test' },
        harnessId: 'omp', nativeSessionId: nativeId, sessionId: nativeId,
        bridgeInstanceId: 'omp-command-filter', instanceId: 'omp-command-filter',
        sessionFile: ompSessionFile, socketPath, cwd: ompCwd,
        pid: identity.pid, startTime: identity.startTime, spawnToken: null,
        capabilities: {
            commands: true, compact: true, setModel: true, rename: true,
            setThinking: false, abort: true, queueCancel: false,
            treeRead: true, treeNavigation: true,
        },
    };
    const advertised = [
        ...['tree', 'fork', 'new', 'resume', 'session', 'settings', 'export', 'share', 'copy',
            'login', 'logout', 'scoped-models', 'hotkeys', 'quit'].map(name => ({ name, source: 'builtin', supported: false })),
        { name: 'compact', source: 'builtin', supported: false },
        { name: 'model', source: 'builtin', supported: false },
        { name: 'name', source: 'builtin', supported: false },
        { name: 'thinking', source: 'builtin', supported: false },
        { name: 'abort', source: 'builtin', supported: false },
        { name: 'skill:review', source: 'skill', supported: true },
        { name: 'daily', source: 'prompt', supported: true },
        { name: 'dish-push', source: 'extension', supported: true },
        { name: 'dish-prime', source: 'extension', supported: false },
    ];
    const received = [];
    const sockets = new Set();
    const bridge = net.createServer(sock => {
        sockets.add(sock);
        sock.on('close', () => sockets.delete(sock));
        sock.write(JSON.stringify({ type: 'hello', ...claim }) + '\n');
        let buffered = '';
        sock.on('data', chunk => {
            buffered += chunk;
            let newline;
            while ((newline = buffered.indexOf('\n')) !== -1) {
                const line = buffered.slice(0, newline);
                buffered = buffered.slice(newline + 1);
                if (!line)
                    continue;
                const command = (0, test_types_js_1.record)(JSON.parse(line));
                received.push(command);
                const data = command.command === 'get_commands' ? { commands: advertised } : {};
                sock.write(JSON.stringify({ type: 'response', id: command.id, success: true, data }) + '\n');
            }
        });
    });
    await new Promise((resolve, reject) => { bridge.once('error', reject); bridge.listen(socketPath, resolve); });
    const registryPath = path.join(registryDir, `${nativeId}.json`);
    fs.writeFileSync(registryPath, JSON.stringify(claim));
    invalidateRegistryCache();
    const originalPaneExists = tmux.paneExists;
    const originalSendKeys = tmux.sendKeys;
    const injected = [];
    try {
        const unownedCommands = await getArray(`/api/commands?sessionId=${encodeURIComponent(routeId)}`);
        assert.equal(unownedCommands.status, 200, JSON.stringify(unownedCommands.body));
        assert.deepEqual(unownedCommands.body.map(command => command.name), ['tree', 'compact', 'model', 'name', 'abort', 'skill:review', 'daily', 'dish-push']);
        tmux.recordSpawn(routeId, { socket: '/fake/owned-omp.sock', paneId: '%88' });
        tmux.paneExists = async (socket, paneId) => socket === '/fake/owned-omp.sock' && paneId === '%88';
        tmux.sendKeys = async (socket, paneId, keyText) => { injected.push({ socket, paneId, text: keyText }); };
        const commands = await getArray(`/api/commands?sessionId=${encodeURIComponent(routeId)}`);
        assert.equal(commands.status, 200, JSON.stringify(commands.body));
        const hostNames = ['shake', 'retry', 'fresh', 'clear', 'advisor', 'prewalk', 'fast', 'ultrafast',
            'extended-context', 'vision', 'computer', 'loop', 'goal', 'guided-goal', 'reload'];
        assert.deepEqual(commands.body.map(command => command.name), ['tree', 'compact', 'model', 'name', 'abort', 'skill:review', 'daily', 'dish-push',
            ...hostNames]);
        assert.deepEqual(commands.body.slice(-hostNames.length).map(({ name, source, supported }) => ({ name, source, supported })), hostNames.map(name => ({ name, source: 'host', supported: true })));
        assert.equal((0, test_types_js_1.present)(commands.body.find(command => command.name === 'shake')).args, '[images]');
        assert.equal((0, test_types_js_1.present)(commands.body.find(command => command.name === 'guided-goal')).args, '<rough objective>');
        // The descriptor's validation rules stay server-side.
        for (const command of commands.body) {
            assert.deepEqual(Object.keys(command).filter(key => ['allowedArgs', 'blockedArgs', 'freeArgs', 'requireArgs'].includes(key)), [], `internal arg rules leaked on /${command.name}`);
        }
        const shake = await post(`/api/sessions/${encodeURIComponent(routeId)}/command`, { message: '/shake' });
        assert.equal(shake.status, 200, JSON.stringify(shake.body));
        const shakeImages = await post(`/api/sessions/${encodeURIComponent(routeId)}/command`, { message: '/shake images' });
        assert.equal(shakeImages.status, 200, JSON.stringify(shakeImages.body));
        const retry = await post(`/api/sessions/${encodeURIComponent(routeId)}/command`, { message: '/retry' });
        assert.equal(retry.status, 200, JSON.stringify(retry.body));
        assert.deepEqual(injected, [
            { socket: '/fake/owned-omp.sock', paneId: '%88', text: '/shake' },
            { socket: '/fake/owned-omp.sock', paneId: '%88', text: '/shake images' },
            { socket: '/fake/owned-omp.sock', paneId: '%88', text: '' },
            { socket: '/fake/owned-omp.sock', paneId: '%88', text: '/retry' },
        ]);
        const retryArgs = await post(`/api/sessions/${encodeURIComponent(routeId)}/command`, { message: '/retry now' });
        assert.equal(retryArgs.status, 400, JSON.stringify(retryArgs.body));
        assert.match(text(retryArgs.body.error), /invalid arguments/i);
        const badArgs = await post(`/api/sessions/${encodeURIComponent(routeId)}/command`, {
            message: '/shake images; touch /tmp/nope',
        });
        assert.equal(badArgs.status, 400, JSON.stringify(badArgs.body));
        assert.match(text(badArgs.body.error), /invalid arguments/i);
        assert.equal(injected.length, 4, 'invalid host arguments never reach tmux');
        const notAllowlisted = await post(`/api/sessions/${encodeURIComponent(routeId)}/command`, {
            message: '/handoff',
        });
        assert.equal(notAllowlisted.status, 200, JSON.stringify(notAllowlisted.body));
        assert.equal(injected.length, 4, 'non-allowlisted commands stay on the bridge path');
        assert.ok(received.some(command => command.command === 'run_command' && command.message === '/handoff'));
        // Free-arg host commands accept arbitrary single-line text, but the bare
        // and TUI-only sub-forms are refused before anything reaches the pane.
        const send = (message) => post(`/api/sessions/${encodeURIComponent(routeId)}/command`, { message });
        const goalBare = await send('/goal');
        assert.equal(goalBare.status, 400, JSON.stringify(goalBare.body));
        assert.match(text(goalBare.body.error), /requires arguments/i);
        for (const args of ['drop', 'drop it all', 'set', 'budget']) {
            const blocked = await send(`/goal ${args}`);
            assert.equal(blocked.status, 400, `${args}: ${JSON.stringify(blocked.body)}`);
            assert.match(text(blocked.body.error), /only available in the Oh My Pi terminal UI/i);
        }
        const goalNewline = await send('/goal ship it\nrm -rf /');
        assert.equal(goalNewline.status, 400, JSON.stringify(goalNewline.body));
        assert.match(text(goalNewline.body.error), /invalid arguments/i);
        const advisorBad = await send('/advisor sometimes');
        assert.equal(advisorBad.status, 400, JSON.stringify(advisorBad.body));
        assert.match(text(advisorBad.body.error), /expected on or off or status or dump or dump raw/);
        const prewalkArgs = await send('/prewalk soon');
        assert.equal(prewalkArgs.status, 400, JSON.stringify(prewalkArgs.body));
        assert.equal(injected.length, 4, 'rejected host arguments never reach tmux');
        for (const message of ['/goal ship the release notes', '/goal set write the docs',
            '/goal budget 50000', '/guided-goal make the tests fast', '/advisor dump raw']) {
            const accepted = await send(message);
            assert.equal(accepted.status, 200, `${message}: ${JSON.stringify(accepted.body)}`);
        }
        const bare = await send('/prewalk');
        assert.equal(bare.status, 200, JSON.stringify(bare.body));
        assert.deepEqual(injected.slice(4).map(entry => entry.text), [
            // Every arg'd form needs the second Enter past OMP's autocomplete; the
            // bare form submits on the first.
            '/goal ship the release notes', '',
            '/goal set write the docs', '',
            '/goal budget 50000', '',
            '/guided-goal make the tests fast', '',
            '/advisor dump raw', '',
            '/prewalk',
        ]);
        assert.ok(injected.slice(4).every(entry => entry.socket === '/fake/owned-omp.sock' && entry.paneId === '%88'));
        // A reachable-but-unowned pane (the bridge's own tmux stamp) is enough:
        // host commands follow the /reload rule, not spawn ownership.
        tmux.removeSpawn(routeId);
        fs.writeFileSync(registryPath, JSON.stringify({ ...claim, tmux: { socket: '/fake/stamped-omp.sock', pane: '%77' } }));
        invalidateRegistryCache();
        tmux.paneExists = async (socket, paneId) => socket === '/fake/stamped-omp.sock' && paneId === '%77';
        const stampedCommands = await getArray(`/api/commands?sessionId=${encodeURIComponent(routeId)}`);
        assert.equal(stampedCommands.status, 200, JSON.stringify(stampedCommands.body));
        assert.ok(stampedCommands.body.some(command => command.name === 'retry' && command.source === 'host'));
        const stampedRetry = await post(`/api/sessions/${encodeURIComponent(routeId)}/command`, { message: '/retry' });
        assert.equal(stampedRetry.status, 200, JSON.stringify(stampedRetry.body));
        assert.deepEqual(injected.at(-1), { socket: '/fake/stamped-omp.sock', paneId: '%77', text: '/retry' });
        fs.writeFileSync(registryPath, JSON.stringify(claim));
        invalidateRegistryCache();
        const noPane = await post(`/api/sessions/${encodeURIComponent(routeId)}/command`, { message: '/shake' });
        assert.equal(noPane.status, 409, JSON.stringify(noPane.body));
        assert.match(text(noPane.body.error), /reachable Oh My Pi tmux pane/i);
        const cancelled = await post(`/api/sessions/${encodeURIComponent(routeId)}/queue/cancel`, {});
        assert.equal(cancelled.status, 409, JSON.stringify(cancelled.body));
        assert.equal(cancelled.body.error, 'This session does not support queue cancellation.');
        assert.equal(received.some(command => command.command === 'cancel_queued'), false);
        const byModel = await post(`/api/sessions/${encodeURIComponent(routeId)}/model`, { model: 'zai/glm-4.7-flash' });
        assert.equal(byModel.status, 200, JSON.stringify(byModel.body));
        const byModelId = await post(`/api/sessions/${encodeURIComponent(routeId)}/model`, { modelId: 'zai/glm-4.5-flash' });
        assert.equal(byModelId.status, 200, JSON.stringify(byModelId.body));
        assert.deepEqual(received.filter(command => command.command === 'set_model').map(command => command.model), ['zai/glm-4.7-flash', 'zai/glm-4.5-flash']);
    }
    finally {
        tmux.paneExists = originalPaneExists;
        tmux.sendKeys = originalSendKeys;
        tmux.removeSpawn(routeId);
        fs.rmSync(registryPath, { force: true });
        invalidateRegistryCache();
        for (const sock of sockets)
            sock.destroy();
        await new Promise((resolve, reject) => bridge.close(error => error ? reject(error) : resolve()));
    }
});
test('GET /page with an unknown token is a bare 404', async () => {
    const res = await fetch(base + '/page/does-not-exist');
    assert.equal(res.status, 404);
    assert.equal(await res.text(), 'Not found');
});
// A tailnet/LAN bind (HOST=<tailscale ip>) serves a loopback alias alongside
// the bound address, so the URL handed to spawned agents is loopback — it
// keeps working for skill CLIs even while the tailnet is unreachable. The
// contract under test is that the URL is actually served, whatever it is.
test('PI_DISH_URL served to spawned agents always answers', async () => {
    const { spawn } = require('node:child_process');
    const canBind = (host) => new Promise(resolve => {
        const probe = net.createServer();
        probe.once('error', () => resolve(false));
        probe.listen(0, host, () => probe.close(() => resolve(true)));
    });
    const ipv4 = Object.values(os.networkInterfaces()).flat()
        .find(nic => nic?.family === 'IPv4' && !nic.internal)?.address;
    let host = null;
    for (const candidate of ['::1', ipv4]) {
        if (candidate && await canBind(candidate)) {
            host = candidate;
            break;
        }
    }
    if (!host)
        return; // no non-loopback-shaped address on this machine
    const child = spawn(process.execPath, [
        SERVER_URL_HOST,
        path.join(__dirname, '..', 'server.js'),
    ], {
        env: {
            ...process.env, HOME: tmpHome, HOST: host, PORT: '0',
            PI_DISH_URL: '', PI_DISH_SHARE_PORT: '',
        },
        stdio: ['ignore', 'pipe', 'ignore'],
    });
    let out = '';
    try {
        await new Promise(resolve => child.stdout.on('data', function onChunk(chunk) {
            out += chunk.toString();
            if (out.includes('PI_DISH_URL=')) {
                child.stdout.off('data', onChunk);
                resolve();
            }
        }));
        const reported = out.split('\n').find(line => line.startsWith('PI_DISH_URL='))?.slice('PI_DISH_URL='.length);
        assert.ok(reported, `child reported a URL (stdout: ${out})`);
        // Whatever address the server advertises must actually answer — a URL the
        // kernel refuses strands every spawned agent's first CLI call.
        const res = await fetch(`${reported}/api/host`);
        assert.equal(res.status, 200, `advertised ${reported} must serve /api/host`);
    }
    finally {
        try {
            child.kill('SIGTERM');
        }
        catch { }
        await new Promise(resolve => child.on('exit', () => resolve()));
    }
});
test('PUT /api/models/enabled persists pi scoped models in settings.json', async () => {
    const settingsFile = path.join(tmpHome, '.pi', 'agent', 'settings.json');
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(settingsFile, JSON.stringify({ theme: 'dark' }));
    // Scope down to two models — ids are normalized and other fields survive.
    const scoped = await put('/api/models/enabled', { enabledIds: [' anthropic/claude-sonnet-4-5 ', 'zai/glm-5.2'] });
    assert.equal(scoped.status, 200);
    assert.deepEqual(scoped.body.enabledModels, ['anthropic/claude-sonnet-4-5', 'zai/glm-5.2']);
    let settings = JSON.parse(fs.readFileSync(settingsFile, 'utf-8'));
    assert.deepEqual(settings.enabledModels, ['anthropic/claude-sonnet-4-5', 'zai/glm-5.2']);
    assert.equal(settings.theme, 'dark');
    // null clears the filter entirely (pi treats absent/empty as all enabled)
    const cleared = await put('/api/models/enabled', { enabledIds: null });
    assert.equal(cleared.status, 200);
    settings = JSON.parse(fs.readFileSync(settingsFile, 'utf-8'));
    assert.equal('enabledModels' in settings, false);
    // Empty array behaves like clearing too
    await put('/api/models/enabled', { enabledIds: ['x/y'] });
    await put('/api/models/enabled', { enabledIds: [] });
    settings = JSON.parse(fs.readFileSync(settingsFile, 'utf-8'));
    assert.equal('enabledModels' in settings, false);
    // Malformed bodies are rejected
    const bad = await put('/api/models/enabled', { enabledIds: 'not-an-array' });
    assert.equal(bad.status, 400);
    const badItems = await put('/api/models/enabled', { enabledIds: ['ok', 42] });
    assert.equal(badItems.status, 400);
    const duplicate = await put('/api/models/enabled', { enabledIds: ['x/y', ' x/y '] });
    assert.equal(duplicate.status, 400);
});
test('PUT /api/models/enabled preserves a concurrent pi settings write', async (t) => {
    const settingsFile = path.join(tmpHome, '.pi', 'agent', 'settings.json');
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(settingsFile, JSON.stringify({ theme: 'dark' }));
    // Commit the competing writer's snapshot after the API encounters its real
    // lock, before the SDK retries. A child timer can exceed the SDK's bounded
    // retry window on a busy runner and does not establish this ordering.
    const createRequire = require('node:module').createRequire;
    const sdkRequire = createRequire(path.join(__dirname, '..', 'node_modules', '@earendil-works', 'pi-coding-agent', 'package.json'));
    const lockfile = sdkRequire('proper-lockfile');
    const lockSync = lockfile.lockSync;
    let release = lockSync(settingsFile, { realpath: false });
    const snapshot = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    t.mock.method(lockfile, 'lockSync', function (file, options) {
        try {
            return lockSync(file, options);
        }
        catch (error) {
            if (file === settingsFile && release && (0, test_types_js_1.record)(error).code === 'ELOCKED') {
                snapshot.concurrentPiWrite = 'preserved';
                fs.writeFileSync(settingsFile, JSON.stringify(snapshot, null, 2));
                release();
                release = null;
            }
            throw error;
        }
    });
    try {
        const updated = await put('/api/models/enabled', { enabledIds: ['anthropic/concurrent-model'] });
        assert.equal(updated.status, 200, JSON.stringify(updated.body));
        const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
        assert.equal(settings.theme, 'dark');
        assert.equal(settings.concurrentPiWrite, 'preserved');
        assert.deepEqual(settings.enabledModels, ['anthropic/concurrent-model']);
    }
    finally {
        if (release)
            release();
    }
});
test('GET /stats aggregates tokens, cost, and message counts from the JSONL', async () => {
    const { status, body } = await get(`/api/sessions/${SESSION_ID}/stats`);
    assert.equal(status, 200);
    assert.equal(body.userMessages, 2);
    assert.equal(body.assistantMessages, 2);
    assert.equal(body.toolCalls, 1);
    assert.equal(body.toolResults, 1);
    assert.equal(body.totalMessages, 5);
    assert.deepEqual(body.tokens, { input: 300, output: 100, cacheRead: 10, cacheWrite: 5, total: 415 });
    assert.ok(Math.abs(Number(body.cost) - 0.05) < 1e-9);
    assert.deepEqual(body.costs, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.05 });
    assert.deepEqual(body.costUnavailable, { input: 2, output: 2, cacheRead: 2, cacheWrite: 2, total: 0 });
    assert.equal(body.reasoningTokens, 0);
    assert.equal(body.hardCacheMisses, 0);
    assert.deepEqual(body.responseTiming, { measured: 1, medianMs: 2000, slowestMs: 2000 });
    // Effective speed inputs: only the last assistant message has measurable
    // timing (2s for 60 output tokens) — the other's timestamps are unusable.
    assert.equal(body.genMs, 2000);
    assert.equal(body.genOutput, 60);
    assert.equal(body.cwd, '/home/user/proj');
    assert.equal((0, test_types_js_1.record)(body.contextUsage).tokens, 1234);
    const missing = await get('/api/sessions/nope/stats');
    assert.equal(missing.status, 404);
});
test('usage summary preserves cost availability through every grouping and filter', async () => {
    const usageId = 'usage-summary-' + Date.now();
    const usageFile = path.join(sessionDir, usageId + '.jsonl');
    const now = new Date();
    const old = new Date(now);
    old.setDate(old.getDate() - 10);
    const baselineToday = usageSummary((await get('/api/usage-summary?days=1')).body);
    const refs = ['audit/paid', 'audit/free', 'audit/total-only', 'audit/mixed', 'audit/old-paid', 'audit/dateless-paid'];
    const filterUrl = (models, days = 'all', sort = 'cost') => `/api/usage-summary?days=${days}&sort=${sort}&models=${encodeURIComponent(models)}`;
    const entries = [
        { type: 'session', cwd: '/workspace/usage', timestamp: now.toISOString() },
        { type: 'message', timestamp: now.toISOString(), message: { role: 'user', content: [{ type: 'text', text: 'usage fixture' }] } },
        { type: 'message', timestamp: now.toISOString(), message: { role: 'assistant', provider: 'audit', model: 'paid', content: [],
                usage: { input: 100, output: 10, cost: { input: 0.4, output: 0.6, cacheRead: 0, cacheWrite: 0, total: 1 } } } },
        { type: 'message', timestamp: now.toISOString(), message: { role: 'assistant', provider: 'audit', model: 'free', content: [],
                usage: { input: 50, output: 5, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } },
        { type: 'message', timestamp: now.toISOString(), message: { role: 'assistant', provider: 'audit', model: 'total-only', content: [],
                usage: { input: 20, output: 2, cost: { total: 0.5 } } } },
        { type: 'message', timestamp: now.toISOString(), message: { role: 'assistant', provider: 'audit', model: 'mixed', content: [],
                usage: { input: 2, output: 1, cost: { input: 0.1, output: 0.1, cacheRead: 0, cacheWrite: 0, total: 0.2 } } } },
        { type: 'message', timestamp: old.toISOString(), message: { role: 'assistant', provider: 'audit', model: 'old-paid', content: [],
                usage: { input: 20, output: 2, cost: { total: 2 } } } },
        { type: 'message', message: { role: 'assistant', provider: 'audit', model: 'dateless-paid', content: [],
                usage: { input: 30, output: 3, cost: { total: 4 } } } },
    ];
    fs.writeFileSync(usageFile, entries.map(e => JSON.stringify(e)).join('\n') + '\n');
    try {
        const knownTodayResponse = await get(filterUrl(refs.join(','), '1'));
        const wireTotals = (0, test_types_js_1.record)(knownTodayResponse.body.totals);
        assert.deepEqual(Object.keys(wireTotals).sort(), ['calls', 'costUnavailable', 'costs', 'durationMs', 'measured', 'slowestMs', 'tokens', 'unpricedCalls']);
        assert.equal('priced' in wireTotals, false, 'server totals do not gain browser-only priced finalization');
        const knownToday = usageSummary(knownTodayResponse.body);
        assert.equal(knownToday.range, '1');
        assert.equal(knownToday.totals.calls, 4);
        assert.ok(Math.abs(knownToday.totals.costs.total - 1.7) < 1e-9, 'total stays known when every selected call reports it');
        assert.equal(knownToday.totals.costs.input, 0.5, 'a total-only call is omitted from the known component subtotal');
        assert.equal(knownToday.totals.costUnavailable.input, 1);
        assert.ok(Math.abs(knownToday.headlineCosts.today - baselineToday.headlineCosts.today - 1.7) < 1e-9);
        // The per-bucket twin tracks each component: paid (0.4 in / 0.6 out) plus
        // mixed (0.1 / 0.1); the total-only call lands in neither.
        assert.ok(Math.abs(knownToday.headlineCostsByBucket.today.input - baselineToday.headlineCostsByBucket.today.input - 0.5) < 1e-9);
        assert.ok(Math.abs(knownToday.headlineCostsByBucket.today.output - baselineToday.headlineCostsByBucket.today.output - 0.7) < 1e-9);
        assert.ok(Math.abs(knownToday.headlineCostsByBucket.today.total - baselineToday.headlineCostsByBucket.today.total - 1.7) < 1e-9);
        assert.ok(Math.abs(knownToday.headlineCosts.days7 - baselineToday.headlineCosts.days7 - 1.7) < 1e-9, 'old and dateless usage stay out of the recent headline');
        const free = usageSummary((await get(filterUrl('audit/free'))).body);
        assert.equal(free.totals.costs.total, 0, 'explicit-zero/free totals stay numeric');
        assert.deepEqual(free.totals.costUnavailable, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 });
        assert.equal((0, test_types_js_1.present)(free.groups.models.find(model => model.key === 'audit/free')).priced, true, 'explicit zero is available even without catalog inference');
        const totalOnly = usageSummary((await get(filterUrl('audit/total-only'))).body);
        assert.equal(totalOnly.totals.costs.total, 0.5);
        assert.equal(totalOnly.totals.costs.input, 0);
        assert.equal(totalOnly.totals.costUnavailable.input, 1);
        // Add a second mixed-model call which reports input cost but no total.
        // Every aggregate keeps the first call's known subtotal and marks the
        // second call unavailable.
        fs.appendFileSync(usageFile, JSON.stringify({
            type: 'message', timestamp: now.toISOString(), message: {
                role: 'assistant', provider: 'audit', model: 'mixed', content: [],
                usage: { input: 3, output: 1, cost: { input: 0.1 } },
            },
        }) + '\n');
        const all = usageSummary((await get(filterUrl(refs.join(',')))).body);
        assert.equal(all.totals.calls, 7);
        assert.ok(Math.abs(all.totals.costs.total - 7.7) < 1e-9, 'range keeps its known subtotal');
        assert.equal(all.totals.costUnavailable.total, 1);
        assert.equal(all.unpricedModelCalls, 1);
        const workspace = (0, test_types_js_1.present)(all.groups.workspaces.find(row => row.key === '/workspace/usage'));
        const session = (0, test_types_js_1.present)(all.groups.sessions.find(row => row.id === usageId));
        assert.ok(Math.abs(workspace.costs.total - 7.7) < 1e-9);
        assert.equal(workspace.unpricedCalls, 1);
        assert.equal(workspace.priced, false);
        assert.ok(Math.abs(session.costs.total - 7.7) < 1e-9);
        assert.equal(session.unpricedCalls, 1);
        const mixed = (0, test_types_js_1.present)(all.groups.models.find(model => model.key === 'audit/mixed'));
        assert.equal(mixed.calls, 2);
        assert.equal(mixed.costs.input, 0.2, 'a component reported by every mixed call remains known');
        assert.equal(mixed.costs.output, 0.1);
        assert.equal(mixed.costs.total, 0.2);
        assert.equal(mixed.costUnavailable.total, 1);
        assert.equal(mixed.priced, false);
        // The daily series spans the requested range and stacks per-model data.
        assert.equal(all.daily.some(day => day.day === 'unknown'), false, 'dateless usage stays out of daily series');
        const todayEntry = (0, test_types_js_1.present)(usageSummary((await get(filterUrl(refs.join(','), '7'))).body).daily.at(-1));
        assert.ok(Math.abs(todayEntry.costs.total - 1.7) < 1e-9);
        const mixedDay = (0, test_types_js_1.present)(todayEntry.models.find(model => model.ref === 'audit/mixed'));
        assert.equal(mixedDay.cost, 0.2);
        assert.equal(mixedDay.costUnavailable.total, 1);
        assert.ok(todayEntry.models.some(model => model.ref === 'audit/paid' && model.cost === 1), 'daily model data keeps known totals beside unavailable ones');
        const thirty = usageSummary((await get(filterUrl(refs.join(','), '30'))).body);
        assert.equal(thirty.daily.length, 30);
        assert.ok(thirty.daily.some(day => day.models.some(model => model.ref === 'audit/old-paid' && model.cost === 2)), '10-day-old usage must land on its own day');
        assert.ok(all.daily.length >= 11 && all.daily.length <= 365, 'all-time daily spans from the earliest dated day, capped at a year');
        const afterMixedToday = usageSummary((await get('/api/usage-summary?days=1')).body);
        assert.ok(Math.abs(afterMixedToday.headlineCosts.today - baselineToday.headlineCosts.today - 1.7) < 1e-9, 'headline preserves its known subtotal when one call lacks a total');
        assert.equal(afterMixedToday.headlineCostUnavailable.today - baselineToday.headlineCostUnavailable.today, 1);
        const invalid = await get('/api/usage-summary?days=2');
        assert.equal(invalid.status, 400);
        // Cost sorting follows known subtotals; token sorting still follows the
        // displayed token accounting.
        const modelPos = (body, ref) => body.groups.models.findIndex(model => model.key === ref);
        assert.ok(modelPos(all, 'audit/dateless-paid') < modelPos(all, 'audit/paid'));
        assert.ok(modelPos(all, 'audit/mixed') < modelPos(all, 'audit/free'), 'a partial positive subtotal sorts ahead of explicit zero');
        const byTokens = usageSummary((await get(filterUrl(refs.join(','), 'all', 'tokens'))).body);
        assert.equal(byTokens.sort, 'tokens');
        assert.ok(modelPos(byTokens, 'audit/paid') < modelPos(byTokens, 'audit/free'));
        assert.ok(modelPos(byTokens, 'audit/free') < modelPos(byTokens, 'audit/dateless-paid'));
        const badSort = await get('/api/usage-summary?days=all&sort=calls');
        assert.equal(badSort.status, 400);
        // Model filter: totals, daily series, and the workspace/session groups
        // reflect only the selected refs; groups.models stays the unfiltered
        // facet list the client toggles from.
        const paid = usageSummary((await get(filterUrl('audit/paid'))).body);
        assert.deepEqual(paid.models, ['audit/paid']);
        assert.equal(paid.totals.calls, 1);
        assert.equal(paid.totals.costs.total, 1);
        assert.ok(paid.groups.models.some(model => model.key === 'audit/dateless-paid'), 'facet list keeps deselected models');
        const paidSession = (0, test_types_js_1.present)(paid.groups.sessions.find(row => row.id === usageId));
        assert.ok(paidSession.calls === 1 && paidSession.costs.total === 1, 'session group carries only the filtered model usage');
        const wsPaid = (0, test_types_js_1.present)(paid.groups.workspaces.find(row => row.key === '/workspace/usage'));
        assert.equal(wsPaid.calls, 1, 'workspace group carries only filtered usage');
        assert.ok(paid.daily.every(day => day.models.every(model => model.ref === 'audit/paid')), 'daily per-model breakdowns are filtered');
        assert.equal(paid.headlineCosts.today, afterMixedToday.headlineCosts.today, 'headline KPIs stay global under model filters');
        const pair = usageSummary((await get(filterUrl('audit/paid,audit/old-paid'))).body);
        assert.equal(pair.totals.calls, 2);
        assert.equal(pair.totals.costs.total, 3);
        const unavailable = usageSummary((await get(filterUrl('audit/mixed'))).body);
        assert.equal(unavailable.totals.calls, 2);
        assert.equal(unavailable.totals.costs.total, 0.2);
        assert.equal(unavailable.unpricedModelCalls, 1);
        assert.equal(unavailable.groups.sessions.find(row => row.id === usageId)?.unpricedCalls, 1);
        const tooMany = await get(filterUrl(Array.from({ length: 101 }, (_, i) => 'p/m' + i).join(',')));
        assert.equal(tooMany.status, 400);
    }
    finally {
        fs.rmSync(usageFile, { force: true });
    }
});
test('usage summary lists bots by model apart from sessions, within totals', async () => {
    const botId = crypto.randomUUID();
    const botFile = path.join(tmpHome, '.pi', 'dish', 'bots', 'sessions', botId + '.jsonl');
    const now = new Date(), old = new Date(now);
    old.setDate(old.getDate() - 10);
    const assistant = (at, provider, model, input, total) => ({
        type: 'message', timestamp: at.toISOString(),
        message: { role: 'assistant', provider, model, content: [], usage: { input, output: 1, cost: { input: total, output: 0, cacheRead: 0, cacheWrite: 0, total } } },
    });
    fs.mkdirSync(path.dirname(botFile), { recursive: true });
    fs.writeFileSync(botFile, [
        { type: 'session', version: 3, id: botId, cwd: tmpHome, timestamp: old.toISOString(), bot: { name: 'Burner' } },
        { type: 'session_info', id: 'bot-0-name', name: 'Burner' },
        assistant(now, 'botaudit', 'opus', 100, 3),
        assistant(now, 'botaudit', 'opus', 100, 3),
        assistant(now, 'botaudit', 'small', 10, 0.5),
        assistant(old, 'botaudit', 'opus', 100, 4),
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
    try {
        // Filtered to the bot's own models, so only its usage qualifies: a bot leaking into the session or
        // workspace groups would be listed there, and the totals are exactly its own.
        const filtered = (days, models = 'botaudit/opus,botaudit/small') => get(`/api/usage-summary?days=${days}&models=${encodeURIComponent(models)}`);
        const botRow = (body) => {
            const groups = (0, test_types_js_1.record)((0, test_types_js_1.record)(body).groups);
            assert.equal((0, test_types_js_1.records)(groups.sessions).some(row => row.nativeSessionId === botId), false, 'a bot is not listed among sessions');
            assert.deepEqual((0, test_types_js_1.records)(groups.workspaces), [], 'a bot is not listed among workspaces');
            return (0, test_types_js_1.records)(groups.bots).find(row => row.nativeSessionId === botId);
        };
        const week = await filtered('7');
        const bot = (0, test_types_js_1.present)(botRow(week.body));
        assert.equal(bot.name, 'Burner');
        assert.equal(bot.calls, 3);
        assert.equal((0, test_types_js_1.record)(bot.costs).total, 6.5);
        assert.deepEqual((0, test_types_js_1.records)(bot.models).map(m => [m.ref, m.calls, (0, test_types_js_1.record)(m.costs).total]), [['botaudit/opus', 2, 6], ['botaudit/small', 1, 0.5]], 'models of one bot, ranked by cost');
        const weekSummary = usageSummary(week.body);
        assert.equal(weekSummary.totals.calls, 3);
        assert.equal(weekSummary.totals.costs.total, 6.5, 'bot spend stays in the totals, exactly once');
        const botTotals = (0, test_types_js_1.record)((0, test_types_js_1.record)(week.body).botTotals);
        assert.equal((0, test_types_js_1.record)(botTotals.costs).total, 6.5);
        assert.equal(botTotals.botCount, 1);
        assert.equal((0, test_types_js_1.record)(weekSummary.groups.models.find(m => m.key === 'botaudit/opus')).calls, 2);
        const all = (0, test_types_js_1.present)(botRow((await filtered('all')).body));
        assert.equal(all.calls, 4, 'the range bounds bot usage like any other');
        const small = (0, test_types_js_1.present)(botRow((await filtered('all', 'botaudit/small')).body));
        assert.deepEqual((0, test_types_js_1.records)(small.models).map(m => m.ref), ['botaudit/small'], 'a model filter narrows the bot rows');
        assert.equal(small.calls, 1);
    }
    finally {
        fs.rmSync(botFile, { force: true });
    }
});
test('bot totals stay exact when the listed bots are capped at 50', async (t) => {
    // Index all 51 mirrors in the request, as the search cap test does.
    const oldBudget = process.env.PI_DISH_INDEX_SYNC_BUDGET;
    process.env.PI_DISH_INDEX_SYNC_BUDGET = '1000';
    t.after(() => {
        if (oldBudget === undefined)
            delete process.env.PI_DISH_INDEX_SYNC_BUDGET;
        else
            process.env.PI_DISH_INDEX_SYNC_BUDGET = oldBudget;
    });
    const dir = path.join(tmpHome, '.pi', 'dish', 'bots', 'sessions');
    const ids = Array.from({ length: 51 }, () => crypto.randomUUID());
    fs.mkdirSync(dir, { recursive: true });
    const now = new Date().toISOString();
    for (const [i, id] of ids.entries()) {
        fs.writeFileSync(path.join(dir, id + '.jsonl'), [
            { type: 'session', version: 3, id, cwd: tmpHome, timestamp: now, bot: { name: `Capped ${i}` } },
            { type: 'message', timestamp: now, message: { role: 'assistant', provider: 'botcap', model: 'm', content: [],
                    usage: { input: 10, output: 1, cost: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0, total: 1 } } } },
        ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
    }
    try {
        const { body } = await get('/api/usage-summary?days=7&models=botcap%2Fm');
        const summary = usageSummary(body), botTotals = (0, test_types_js_1.record)((0, test_types_js_1.record)(body).botTotals);
        assert.equal(summary.totals.costs.total, 51);
        assert.equal((0, test_types_js_1.records)((0, test_types_js_1.record)((0, test_types_js_1.record)(body).groups).bots).length, 50, 'only the listed rows are capped');
        assert.equal((0, test_types_js_1.record)(botTotals.costs).total, 51, 'the bot subtotal matches the overall total');
        assert.equal(botTotals.calls, 51);
        assert.equal(botTotals.botCount, 51);
        assert.deepEqual((0, test_types_js_1.records)(botTotals.models).map(m => [m.ref, m.calls, (0, test_types_js_1.record)(m.costs).total]), [['botcap/m', 51, 51]]);
    }
    finally {
        for (const id of ids)
            fs.rmSync(path.join(dir, id + '.jsonl'), { force: true });
    }
});
test('usage limits come from the harness CLI, sanitized and failure-tolerant', async () => {
    const { status, body } = await get('/api/usage-limits');
    assert.equal(status, 200);
    assert.ok(Number.isFinite(body.generatedAt));
    const omp = (0, test_types_js_1.present)((0, test_types_js_1.records)(body.harnesses).find((h) => h.harness === 'omp'));
    assert.ok(omp, 'the fake OMP fixture is installed for this suite');
    assert.equal(omp.label, 'Oh My Pi');
    assert.equal(omp.error, undefined);
    const reports = (0, test_types_js_1.records)(omp.reports);
    assert.equal(reports.length, 1, 'the limits-less provider report is dropped');
    const report = (0, test_types_js_1.present)(reports[0]);
    assert.equal(report.provider, 'fakeprov');
    assert.equal(report.planType, 'pro');
    const limits = (0, test_types_js_1.records)(report.limits);
    assert.equal(limits.length, 1, 'the malformed limit is dropped');
    const limit = (0, test_types_js_1.present)(limits[0]);
    assert.equal(limit.label, '7 days');
    assert.equal(limit.usedFraction, 0.42);
    assert.equal(limit.resetsAt, 1700604800000);
    assert.deepEqual(report.resetCredits, {
        availableCount: 1,
        credits: [{ title: 'Launch reset', expiresAt: Date.parse('2023-12-01T00:00:00.000Z'), remainingCount: 2 }],
    }, 'only unused grants reach the wire, as display fields with epoch expiry');
    assert.deepEqual(omp.accountsWithoutUsage, ['opencode-go', 'fakeprov'], 'accounts without usage reach the wire as deduplicated provider names only');
    assert.ok(!JSON.stringify(body).includes('promo-secret-id'));
    // Account identifiers never reach the wire, even in fields the fixture
    // left unredacted (email, scope.accountId, metadata.accountId).
    assert.ok(!JSON.stringify(body).includes('secret@example.com'));
    assert.ok(!JSON.stringify(body).includes('acct-123'));
    assert.equal('email' in report, false);
    // The capability is how a client knows to fan the route out at all.
    assert.equal((0, test_types_js_1.record)((await get('/api/host')).body.capabilities).usageLimits, true);
});
test('cache lifetimes report the learner window with precedence and gates', async () => {
    const storeFile = path.join(tmpHome, '.pi', 'dish', 'cache-lifetime.json');
    const now = Date.now();
    const obs = [[now - 60_000, 30_000, 1, 'aaaa0001'], [now - 30_000, 3_600_000, 0, 'aaaa0001']];
    fs.mkdirSync(path.dirname(storeFile), { recursive: true });
    fs.writeFileSync(storeFile, JSON.stringify({ version: 1, identities: {
            ['openai-responses\u0000openai\u0000gpt-report']: { obs },
            ['acme-api\u0000acme\u0000mystery']: { obs },
        } }) + '\n');
    try {
        const { status, body } = await get('/api/cache-lifetimes');
        assert.equal(status, 200);
        assert.ok(Number.isFinite(body.generatedAt));
        const rows = (0, test_types_js_1.records)(body.identities);
        const openai = (0, test_types_js_1.present)(rows.find(row => row.model === 'gpt-report'));
        assert.equal(openai.source, 'builtin', 'two probes learn nothing; the ~10m estimate stands');
        assert.equal((0, test_types_js_1.record)(openai.effective).retention, '~10m');
        assert.equal((0, test_types_js_1.record)((0, test_types_js_1.present)((0, test_types_js_1.records)(openai.gates)[0])).id, 'support');
        assert.deepEqual((0, test_types_js_1.record)(openai.probes).total, 2);
        assert.ok(Array.isArray(openai.points) && openai.points.length === 2, 'probes plotted as [gapMs, hit] pairs');
        const mystery = (0, test_types_js_1.present)(rows.find(row => row.model === 'mystery'));
        assert.equal(mystery.source, 'none');
        assert.equal(mystery.effective, null);
        assert.equal((0, test_types_js_1.record)((await get('/api/host')).body.capabilities).cacheLifetimes, true);
    }
    finally {
        fs.rmSync(storeFile, { force: true });
    }
});
test('an unknown-provider cache anchor never reaches a client projection', async () => {
    // Cache activity from a provider with no built-in window is stored as an
    // internal 'unknown' anchor; clients reject that basis, and the transcript
    // route once served it raw inside `session`, breaking the whole load.
    const id = 'cacheanchor-dddd4444';
    const at = Date.now() - 60_000;
    fs.writeFileSync(path.join(sessionDir, `${id}.jsonl`), [
        { type: 'session', cwd: '/home/user/proj', timestamp: new Date(at).toISOString() },
        { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'anchor fixture' }], timestamp: at } },
        { type: 'message', timestamp: new Date(at + 1000).toISOString(), message: { role: 'assistant', api: 'mystery-api', provider: 'mystery',
                model: 'model-x', content: [{ type: 'text', text: 'ok' }], timestamp: at + 500, usage: { input: 5, output: 2, cacheRead: 0, cacheWrite: 50 } } },
    ].map(e => JSON.stringify(e)).join('\n') + '\n');
    await waitForSessions([id]);
    const { status, body } = await get(`/api/sessions/${id}/messages?limit=10`);
    assert.equal(status, 200);
    assert.equal((0, test_types_js_1.record)(body.session).cacheExpiry, null, 'no learned window, no projection');
    const listed = [...(0, test_types_js_1.records)((await get('/api/sessions')).body.previous)].find(session => session.id === id);
    assert.equal((0, test_types_js_1.present)(listed).cacheExpiry, null);
    assert.ok((0, test_types_js_1.records)(body.messages).every(message => message.cacheExpiry === undefined), 'per-message projection omitted too');
});
test('usage limits degrade to an error entry when the harness command fails', async () => {
    const previous = process.env.PI_DISH_OMP_COMMAND;
    process.env.PI_DISH_OMP_COMMAND = path.join(os.tmpdir(), 'pi-dish-missing-omp');
    try {
        const { status, body } = await get('/api/usage-limits');
        assert.equal(status, 200);
        assert.equal((0, test_types_js_1.records)(body.harnesses).length, 0, 'an uninstalled harness is skipped, not an error — the capability check agrees');
        assert.equal('usageLimits' in (0, test_types_js_1.record)((await get('/api/host')).body.capabilities), false);
    }
    finally {
        if (previous === undefined)
            delete process.env.PI_DISH_OMP_COMMAND;
        else
            process.env.PI_DISH_OMP_COMMAND = previous;
    }
});
test('server-global telemetry settings preserve unrelated fields and validate budgets', async () => {
    const settingsFile = path.join(tmpHome, '.pi', 'dish', 'settings.json');
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(settingsFile, JSON.stringify({ keep: 'yes' }));
    const saved = await put('/api/settings', { monthlyBudgetUsd: 25.5 });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.monthlyBudgetUsd, 25.5);
    assert.deepEqual(await get('/api/settings'), saved);
    assert.equal(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).keep, 'yes');
    for (const value of [0, -1, 1000001, '25']) {
        assert.equal((await put('/api/settings', { monthlyBudgetUsd: value })).status, 400);
    }
    const cleared = await put('/api/settings', { monthlyBudgetUsd: null });
    assert.equal(cleared.body.monthlyBudgetUsd, null);
    assert.equal('monthlyBudgetUsd' in JSON.parse(fs.readFileSync(settingsFile, 'utf8')), false);
});
test('peer hold window is a partial host setting with a zero default and bounded writes', async () => {
    const settingsFile = path.join(tmpHome, '.pi', 'dish', 'settings.json');
    assert.equal((await get('/api/settings')).body.messageHoldWindowMs, 0);
    const saved = await put('/api/settings', { messageHoldWindowMs: 30000 });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.messageHoldWindowMs, 30000);
    assert.equal((await get('/api/settings')).body.messageHoldWindowMs, 30000);
    assert.equal(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).keep, 'yes');
    for (const value of [-1, 1.5, '30000', 86400001]) {
        assert.equal((await put('/api/settings', { messageHoldWindowMs: value })).status, 400);
    }
    assert.equal((await get('/api/settings')).body.messageHoldWindowMs, 30000);
    await put('/api/settings', { messageHoldWindowMs: 0 });
});
test('saved filters persist server-globally and update independently of the budget', async () => {
    const settingsFile = path.join(tmpHome, '.pi', 'dish', 'settings.json');
    await put('/api/settings', { monthlyBudgetUsd: 10 });
    const filters = [{ name: 'No subagents', query: '-name:subagent' }, { name: 'This week', query: 'since:7d' }];
    const saved = await put('/api/settings', { savedFilters: filters });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.monthlyBudgetUsd, 10);
    assert.deepEqual(saved.body.savedFilters, filters);
    assert.deepEqual((await get('/api/settings')).body.savedFilters, filters);
    // A budget-only PUT must not clobber the filters (and vice versa).
    await put('/api/settings', { monthlyBudgetUsd: null });
    assert.deepEqual((await get('/api/settings')).body.savedFilters, filters);
    for (const bad of ['nope', [{ name: '', query: 'x' }], [{ name: 'a', query: '' }],
        [{ name: 'dup', query: 'x' }, { name: 'dup', query: 'y' }], [{ name: 'x'.repeat(61), query: 'q' }]]) {
        assert.equal((await put('/api/settings', { savedFilters: bad })).status, 400, JSON.stringify(bad));
    }
    const clearedAll = await put('/api/settings', { savedFilters: [] });
    assert.deepEqual(clearedAll.body.savedFilters, []);
    assert.equal('savedFilters' in JSON.parse(fs.readFileSync(settingsFile, 'utf8')), false);
});
//
// settings.json is re-read per call, so these write the `stt` block in and
// restore the previous contents afterwards.
const DISH_SETTINGS_FILE = path.join(tmpHome, '.pi', 'dish', 'settings.json');
function withSttSettings(block) {
    fs.mkdirSync(path.dirname(DISH_SETTINGS_FILE), { recursive: true });
    const before = fs.existsSync(DISH_SETTINGS_FILE) ? fs.readFileSync(DISH_SETTINGS_FILE, 'utf8') : null;
    const settings = before ? JSON.parse(before) : {};
    if (block)
        settings.stt = block;
    else
        delete settings.stt;
    fs.writeFileSync(DISH_SETTINGS_FILE, JSON.stringify(settings, null, 2) + '\n');
    return () => {
        if (before === null)
            fs.rmSync(DISH_SETTINGS_FILE, { force: true });
        else
            fs.writeFileSync(DISH_SETTINGS_FILE, before);
    };
}
const postAudio = async (requestPath, contentType, body) => {
    const requestBody = typeof body === 'string' ? body : Uint8Array.from(body);
    const response = await fetch(base + requestPath, {
        method: 'POST', headers: { 'Content-Type': contentType }, body: requestBody,
    });
    return { status: response.status, body: (0, test_types_js_1.record)(await response.json()) };
};
test('speech to text is invisible and refused while unconfigured', async () => {
    const restore = withSttSettings(null);
    try {
        assert.equal((await get('/api/config')).body.stt, false);
        assert.equal('stt' in (0, test_types_js_1.record)((await get('/api/host')).body.capabilities), false, 'absent capability is how a client knows not to show the mic');
        const refused = await postAudio('/api/stt', 'audio/webm', Buffer.alloc(2048, 1));
        assert.equal(refused.status, 503);
        assert.match(text(refused.body.error), /not configured/);
    }
    finally {
        restore();
    }
});
test('POST /api/stt relays audio to the configured endpoint and keeps its credentials server-side', async () => {
    const seen = [];
    const upstream = http.createServer(async (req, res) => {
        const Readable = require('node:stream').Readable;
        const form = await new Response(Readable.toWeb(req), {
            headers: { 'content-type': String(req.headers['content-type'] ?? '') },
        }).formData();
        const file = form.get('file');
        assert.ok(file instanceof File);
        seen.push({
            authorization: req.headers.authorization,
            filename: file.name,
            fileType: file.type,
            fileSize: file.size,
            model: form.get('model'),
            responseFormat: form.get('response_format'),
            language: form.get('language'),
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ text: 'hello world' }));
    });
    await new Promise((resolve, reject) => {
        upstream.once('error', reject);
        upstream.listen(0, '127.0.0.1', resolve);
    });
    const upstreamAddress = upstream.address();
    if (!upstreamAddress || typeof upstreamAddress === 'string')
        throw new Error('STT upstream lacks TCP address');
    const url = `http://127.0.0.1:${upstreamAddress.port}/v1/audio/transcriptions`;
    const restore = withSttSettings({ url, apiKey: 'sk-super-secret', model: 'whisper-large-v3-turbo', language: 'en' });
    try {
        const audio = Buffer.alloc(4096, 9);
        assert.deepEqual(await postAudio('/api/stt', 'audio/webm;codecs=opus', audio), { status: 200, body: { text: 'hello world' } });
        assert.deepEqual(seen, [{
                authorization: 'Bearer sk-super-secret',
                filename: 'audio.webm',
                fileType: 'audio/webm',
                fileSize: audio.length,
                model: 'whisper-large-v3-turbo',
                responseFormat: 'json',
                language: 'en',
            }]);
        assert.equal((await get('/api/config')).body.stt, true);
        assert.equal((0, test_types_js_1.record)((await get('/api/host')).body.capabilities).stt, true);
        // The endpoint and its key are file-level config: neither ever reaches a
        // client, and the settings API can't be talked into storing them either.
        for (const p of ['/api/settings', '/api/config']) {
            const serialized = JSON.stringify((await get(p)).body);
            assert.equal(serialized.includes(url), false, `${p} leaks the stt url`);
            assert.equal(serialized.includes('sk-super-secret'), false, `${p} leaks the stt key`);
        }
        await put('/api/settings', { stt: { url: 'http://evil.example/t', apiKey: 'injected' } });
        assert.equal(JSON.parse(fs.readFileSync(DISH_SETTINGS_FILE, 'utf8')).stt.url, url, 'PUT /api/settings ignores an stt key in the body');
    }
    finally {
        restore();
        await new Promise((resolve, reject) => upstream.close(error => error ? reject(error) : resolve()));
    }
});
test('POST /api/stt reports an upstream failure and validates its own body', async () => {
    const upstream = http.createServer((req, res) => {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'bad key' } }));
    });
    await new Promise((resolve, reject) => {
        upstream.once('error', reject);
        upstream.listen(0, '127.0.0.1', resolve);
    });
    const upstreamAddress = upstream.address();
    if (!upstreamAddress || typeof upstreamAddress === 'string')
        throw new Error('STT failure upstream lacks TCP address');
    const restore = withSttSettings({ url: `http://127.0.0.1:${upstreamAddress.port}/v1/audio/transcriptions`, apiKey: 'nope' });
    try {
        const failed = await postAudio('/api/stt', 'audio/webm', Buffer.alloc(2048, 3));
        assert.equal(failed.status, 502);
        assert.match(text(failed.body.error), /401/);
        assert.match(text(failed.body.error), /bad key/);
        const empty = await postAudio('/api/stt', 'audio/webm', Buffer.alloc(0));
        assert.equal(empty.status, 400);
        assert.match(text(empty.body.error), /audio body required/);
        // Sent as raw text so express.json doesn't eat the body first.
        const wrongType = await postAudio('/api/stt', 'text/plain', 'not audio at all');
        assert.equal(wrongType.status, 415);
        assert.match(text(wrongType.body.error), /unsupported audio type text\/plain/);
    }
    finally {
        restore();
        await new Promise((resolve, reject) => upstream.close(error => error ? reject(error) : resolve()));
    }
});
test('recovery mode and exclusions are partial host settings with validated values', async () => {
    await put('/api/settings', { monthlyBudgetUsd: 20, recoveryMode: 'continue' });
    await put('/api/settings', { monthlyBudgetUsd: 30 });
    const settings = await get('/api/settings');
    assert.equal(settings.body.recoveryMode, 'continue');
    assert.equal(settings.body.monthlyBudgetUsd, 30);
    assert.equal((await put('/api/settings', { recoveryMode: 'replay', monthlyBudgetUsd: 100 })).status, 400);
    assert.equal((await get('/api/settings')).body.monthlyBudgetUsd, 30);
    assert.equal((await get('/api/recovery')).body.mode, 'continue');
    assert.equal((0, test_types_js_1.record)((await get('/api/host')).body.capabilities).recovery, true);
    assert.equal((await put(`/api/sessions/${SESSION_ID}/recovery`, { excluded: 'yes' })).status, 400);
    assert.deepEqual((await put(`/api/sessions/${SESSION_ID}/recovery`, { excluded: true })).body, { excluded: true });
    assert.deepEqual((await put(`/api/sessions/${SESSION_ID}/recovery`, { excluded: false })).body, { excluded: false });
    await put('/api/settings', { recoveryMode: 'off', monthlyBudgetUsd: null });
});
test('POST endpoints validate input and reject inactive sessions', async () => {
    // Bad thinking level is rejected before any session lookup
    const badLevel = await post(`/api/sessions/${SESSION_ID}/thinking`, { level: 'ultra' });
    assert.equal(badLevel.status, 400);
    // Valid level, but the fixture session is not live
    const inactive = await post(`/api/sessions/${SESSION_ID}/thinking`, { level: 'high' });
    assert.equal(inactive.status, 404);
    // Prompting needs a message (or images) and a live session
    const noMsg = await post(`/api/sessions/${SESSION_ID}/prompt`, {});
    assert.equal(noMsg.status, 400);
    const deadPrompt = await post(`/api/sessions/${SESSION_ID}/prompt`, { message: 'hi' });
    assert.equal(deadPrompt.status, 404);
    const badDelivery = await post(`/api/sessions/${SESSION_ID}/prompt`, { message: 'hi', deliverAs: 'sometime' });
    assert.equal(badDelivery.status, 400);
    const noFollowUp = await post(`/api/sessions/${SESSION_ID}/follow-up`, {});
    assert.equal(noFollowUp.status, 400);
    const deadFollowUp = await post(`/api/sessions/${SESSION_ID}/follow-up`, { message: 'later' });
    assert.equal(deadFollowUp.status, 404);
    // A non-base64 image is dropped by sanitizeImages, so an images-only prompt
    // with malformed data has nothing left and is rejected as empty (not stored).
    const badImage = await post(`/api/sessions/${SESSION_ID}/prompt`, { images: [{ mimeType: 'image/png', data: 'not valid base64!' }] });
    assert.equal(badImage.status, 400);
    // Well-formed base64 survives sanitizing and reaches the (dead) session.
    const okImage = await post(`/api/sessions/${SESSION_ID}/prompt`, { images: [{ mimeType: 'image/png', data: 'aGVsbG8=' }] });
    assert.equal(okImage.status, 404);
    // Slash-command endpoint requires a leading slash
    const notSlash = await post(`/api/sessions/${SESSION_ID}/command`, { message: 'hello' });
    assert.equal(notSlash.status, 400);
    // Queue-cancel validates kind + non-empty text before any session lookup
    const badKind = await post(`/api/sessions/${SESSION_ID}/queue/cancel`, { kind: 'nope', text: 'x' });
    assert.equal(badKind.status, 400);
    const noText = await post(`/api/sessions/${SESSION_ID}/queue/cancel`, { kind: 'steering' });
    assert.equal(noText.status, 400);
    const badIndex = await post(`/api/sessions/${SESSION_ID}/queue/cancel`, { kind: 'steering', text: 'x', index: 'first' });
    assert.equal(badIndex.status, 400);
    const missingIndex = await post(`/api/sessions/${SESSION_ID}/queue/cancel`, { kind: 'steering', text: 'x' });
    assert.equal(missingIndex.status, 400);
    // Valid body, but the fixture session is not live
    const deadCancel = await post(`/api/sessions/${SESSION_ID}/queue/cancel`, { kind: 'followUp', index: 0, text: 'x' });
    assert.equal(deadCancel.status, 404);
});
test('POST /close prunes a reused registry PID without signaling the new process', async () => {
    const { spawn } = require('node:child_process');
    const id = '2026-07-04T15-50-00-reusedpid';
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    const registryPath = path.join(registryDir, `${id}.json`);
    const socketPath = path.join(tmpHome, 'reused-pid-close.sock');
    fs.mkdirSync(registryDir, { recursive: true });
    const child = spawn(process.execPath, [IDLE_CHILD], { stdio: 'ignore' });
    const actual = (0, test_types_js_1.present)(processIdentity(child.pid));
    fs.writeFileSync(socketPath, 'stale socket path');
    fs.writeFileSync(registryPath, JSON.stringify({
        sessionId: id,
        socketPath,
        pid: child.pid,
        startTime: '0',
        sessionFile: SESSION_FILE,
    }));
    invalidateRegistryCache();
    try {
        const closed = await post(`/api/sessions/${id}/close`, {});
        assert.equal(closed.status, 404, JSON.stringify(closed.body));
        await new Promise((r) => setTimeout(r, 100));
        assert.equal(processIdentityAlive(actual), true, 'unrelated reused-PID process received no signal');
        assert.equal(fs.existsSync(registryPath), false, 'mismatched current claim was pruned');
    }
    finally {
        try {
            child.kill('SIGKILL');
        }
        catch { }
        fs.rmSync(registryPath, { force: true });
        fs.rmSync(socketPath, { force: true });
        invalidateRegistryCache();
    }
});
test('POST /close SIGTERMs the registry pid; /stats reports where it runs', async () => {
    const { spawn } = require('node:child_process');
    const CLOSE_ID = '2026-07-04T16-00-00-close001';
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    fs.mkdirSync(registryDir, { recursive: true });
    // A real process to kill — the fake-bridge pattern of pid: process.pid
    // would SIGTERM the test itself here.
    const child = spawn(process.execPath, [IDLE_CHILD], { stdio: 'ignore' });
    // The registry prune only stats socketPath — a plain file keeps the entry
    // alive without a listener (the close route never connects).
    const sockStub = path.join(tmpHome, 'close-sock-stub');
    fs.writeFileSync(sockStub, '');
    const identity = (0, test_types_js_1.present)(processIdentity(child.pid));
    fs.writeFileSync(path.join(registryDir, `${CLOSE_ID}.json`), JSON.stringify({
        sessionId: CLOSE_ID, socketPath: sockStub, pid: child.pid, startTime: identity.startTime,
        cwd: '/home/user/proj',
        sessionFile: SESSION_FILE,
        // The bridge's $TMUX stamp. The socket doesn't exist, so the live pane
        // query fails — session/window stay null but the server name still shows.
        tmux: { socket: '/tmp/tmux-99999/work', pane: '%7' },
    }));
    await new Promise(r => setTimeout(r, 600)); // registry scan memo TTL
    try {
        const stats = await get(`/api/sessions/${CLOSE_ID}/stats`);
        assert.equal(stats.status, 200);
        assert.equal((0, test_types_js_1.record)(stats.body.runtime).kind, 'tmux');
        assert.equal((0, test_types_js_1.record)(stats.body.runtime).server, 'work');
        assert.equal((0, test_types_js_1.record)(stats.body.runtime).pid, child.pid);
        assert.equal((0, test_types_js_1.record)(stats.body.runtime).tmuxSession, null);
        const exited = new Promise(r => child.once('exit', (code, signal) => r(signal)));
        const closed = await post(`/api/sessions/${CLOSE_ID}/close`, {});
        assert.equal(closed.status, 200);
        assert.equal(closed.body.success, true);
        assert.equal(await exited, 'SIGTERM', 'the pi process got a graceful SIGTERM');
    }
    finally {
        try {
            child.kill('SIGKILL');
        }
        catch { }
        fs.rmSync(path.join(registryDir, `${CLOSE_ID}.json`), { force: true });
    }
});
test('POST /close refuses an unreachable legacy registry PID without signaling it', async () => {
    const { spawn } = require('node:child_process');
    const id = '2026-07-04T16-10-00-legacy-refuse';
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    const registryPath = path.join(registryDir, `${id}.json`);
    const socketPath = path.join(tmpHome, 'legacy-refuse.sock');
    const child = spawn(process.execPath, [IDLE_CHILD], { stdio: 'ignore' });
    const identity = (0, test_types_js_1.present)(processIdentity(child.pid));
    fs.writeFileSync(socketPath, 'not a listening socket');
    fs.writeFileSync(registryPath, JSON.stringify({
        sessionId: id, socketPath, pid: child.pid, sessionFile: SESSION_FILE,
    }));
    invalidateRegistryCache();
    try {
        const listed = await get('/api/sessions?active=1');
        assert.ok((0, test_types_js_1.records)(listed.body.active).some((session) => session.id === id), 'a live legacy PID remains visible without a birth marker');
        const closed = await post(`/api/sessions/${id}/close`, {});
        assert.equal(closed.status, 409, JSON.stringify(closed.body));
        assert.match(text(closed.body.error), /without a successful bridge identity handshake/);
        assert.equal(processIdentityAlive(identity), true, 'legacy PID received no unproven signal');
        assert.equal(fs.existsSync(registryPath), false, 'unreachable legacy claim was pruned');
    }
    finally {
        try {
            child.kill('SIGKILL');
        }
        catch { }
        fs.rmSync(registryPath, { force: true });
        fs.rmSync(socketPath, { force: true });
        invalidateRegistryCache();
    }
});
test('POST /close accepts a legacy entry only after its bridge hello proves session and PID', async () => {
    const { spawn } = require('node:child_process');
    const id = '2026-07-04T16-20-00-legacy-proof';
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    const registryPath = path.join(registryDir, `${id}.json`);
    const socketPath = path.join(tmpHome, 'legacy-proof.sock');
    const child = spawn(process.execPath, [IDLE_CHILD], { stdio: 'ignore' });
    const sockets = [];
    const bridge = net.createServer((sock) => {
        sockets.push(sock);
        sock.write(JSON.stringify({ type: 'hello', sessionId: id, pid: child.pid }) + '\n');
    });
    await new Promise((resolve, reject) => { bridge.once('error', reject); bridge.listen(socketPath, resolve); });
    fs.writeFileSync(registryPath, JSON.stringify({
        sessionId: id, socketPath, pid: child.pid, sessionFile: SESSION_FILE,
    }));
    invalidateRegistryCache();
    try {
        const exited = new Promise((r) => child.once('exit', (code, signal) => r(signal)));
        const closed = await post(`/api/sessions/${id}/close`, {});
        assert.equal(closed.status, 200, JSON.stringify(closed.body));
        assert.equal(await exited, 'SIGTERM', 'proved legacy pi received graceful SIGTERM');
        assert.equal(fs.existsSync(registryPath), false, 'closed legacy claim was pruned');
    }
    finally {
        try {
            child.kill('SIGKILL');
        }
        catch { }
        for (const sock of sockets)
            sock.destroy();
        await new Promise((resolve, reject) => bridge.close(error => error ? reject(error) : resolve()));
        fs.rmSync(registryPath, { force: true });
        invalidateRegistryCache();
    }
});
test('POST /close preserves a legacy claim when a stale pooled hello does not match', async () => {
    const { spawn } = require('node:child_process');
    const id = '2026-07-04T16-30-00-legacy-mismatch';
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    const registryPath = path.join(registryDir, `${id}.json`);
    const socketPath = path.join(tmpHome, 'legacy-mismatch.sock');
    const child = spawn(process.execPath, [IDLE_CHILD], { stdio: 'ignore' });
    const identity = (0, test_types_js_1.present)(processIdentity(child.pid));
    const sockets = [];
    const bridge = net.createServer((sock) => {
        sockets.push(sock);
        sock.write(JSON.stringify({ type: 'hello', sessionId: id, pid: process.pid }) + '\n');
    });
    await new Promise((resolve, reject) => { bridge.once('error', reject); bridge.listen(socketPath, resolve); });
    fs.writeFileSync(registryPath, JSON.stringify({
        sessionId: id, socketPath, pid: child.pid, sessionFile: SESSION_FILE,
    }));
    invalidateRegistryCache();
    try {
        const closed = await post(`/api/sessions/${id}/close`, {});
        assert.equal(closed.status, 409, JSON.stringify(closed.body));
        assert.match(text(closed.body.error), /did not prove the registered session and PID/);
        assert.equal(processIdentityAlive(identity), true, 'mismatched hello authorized no signal');
        assert.equal(fs.existsSync(registryPath), true, 'mismatch does not erase the current claim');
    }
    finally {
        try {
            child.kill('SIGKILL');
        }
        catch { }
        for (const sock of sockets)
            sock.destroy();
        await new Promise((resolve, reject) => bridge.close(error => error ? reject(error) : resolve()));
        fs.rmSync(registryPath, { force: true });
        invalidateRegistryCache();
    }
});
test('POST /close with ifIdle: true enforces live lifecycle safety and refuses busy or unknown state without signaling', async () => {
    const { spawn } = require('node:child_process');
    const id = '2026-07-04T16-40-00-if-idle-guard';
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    const registryPath = path.join(registryDir, `${id}.json`);
    const socketPath = path.join(tmpHome, 'if-idle-guard.sock');
    const child = spawn(process.execPath, [IDLE_CHILD], { stdio: 'ignore' });
    const identity = (0, test_types_js_1.present)(processIdentity(child.pid));
    const sockets = [];
    let bridgeState = {
        turnInProgress: true,
        compacting: false,
        lifecycle: { idle: false, pendingMessages: false, pendingDialogs: 0, backgroundWork: false },
    };
    const bridge = net.createServer((sock) => {
        sockets.push(sock);
        sock.write(JSON.stringify({ type: 'hello', sessionId: id, pid: child.pid }) + '\n');
        let buf = '';
        sock.on('data', (chunk) => {
            buf += chunk.toString('utf8');
            for (let nl = buf.indexOf('\n'); nl !== -1; nl = buf.indexOf('\n')) {
                const line = buf.slice(0, nl).trim();
                buf = buf.slice(nl + 1);
                if (!line)
                    continue;
                const msg = (0, test_types_js_1.record)(JSON.parse(line));
                if (msg.command === 'get_state') {
                    sock.write(JSON.stringify({ type: 'response', id: msg.id, success: true, data: bridgeState }) + '\n');
                }
            }
        });
    });
    await new Promise((resolve, reject) => { bridge.once('error', reject); bridge.listen(socketPath, resolve); });
    fs.writeFileSync(registryPath, JSON.stringify({
        sessionId: id, socketPath, pid: child.pid, startTime: identity.startTime, sessionFile: SESSION_FILE,
    }));
    invalidateRegistryCache();
    try {
        const hostInfo = await get('/api/host');
        assert.equal((0, test_types_js_1.record)(hostInfo.body.capabilities).ifIdleClose, true, '/api/host advertises ifIdleClose');
        const bad = await post(`/api/sessions/${id}/close`, { ifIdle: 'yes' });
        assert.equal(bad.status, 400);
        const busy = await post(`/api/sessions/${id}/close`, { ifIdle: true });
        assert.equal(busy.status, 409, JSON.stringify(busy.body));
        assert.match(text(busy.body.error), /^Session is busy:.*turn/);
        assert.equal(processIdentityAlive(identity), true, 'busy session was not signaled');
        bridgeState = { turnInProgress: false, compacting: false };
        const unknown = await post(`/api/sessions/${id}/close`, { ifIdle: true });
        assert.equal(unknown.status, 409, JSON.stringify(unknown.body));
        assert.match(text(unknown.body.error), /Live safety state is unknown/);
        assert.equal(processIdentityAlive(identity), true, 'unknown lifecycle state was not signaled');
        bridgeState = {
            turnInProgress: false,
            compacting: false,
            lifecycle: { idle: true, pendingMessages: false, pendingDialogs: 0, backgroundWork: false },
        };
        const exited = new Promise((r) => child.once('exit', (_code, signal) => r(signal)));
        const closed = await post(`/api/sessions/${id}/close`, { ifIdle: true });
        assert.equal(closed.status, 200, JSON.stringify(closed.body));
        assert.equal(await exited, 'SIGTERM', 'idle session received graceful SIGTERM');
    }
    finally {
        try {
            child.kill('SIGKILL');
        }
        catch { }
        for (const sock of sockets)
            sock.destroy();
        await new Promise((resolve, reject) => bridge.close(error => error ? reject(error) : resolve()));
        fs.rmSync(registryPath, { force: true });
        invalidateRegistryCache();
    }
});
test('POST /close on an inactive session is a 404; inactive /stats has no runtime', async () => {
    const closed = await post(`/api/sessions/${SESSION_ID}/close`, {});
    assert.equal(closed.status, 404);
    const stats = await get(`/api/sessions/${SESSION_ID}/stats`);
    assert.equal(stats.status, 200);
    assert.equal(stats.body.runtime, null);
});
test('Pi tree reads terminate at the first repeated parent id', () => {
    // A regression must fail without hanging this suite's in-process HTTP server.
    const file = path.join(tmpHome, 'cyclic-tree.jsonl');
    fs.writeFileSync(file, [
        { type: 'session', version: 3, id: 'cyclic-tree', cwd: tmpHome, timestamp: '2026-09-28T00:00:00Z' },
        { type: 'message', id: 'cycle-a', parentId: 'cycle-b', message: { role: 'user', content: 'a' } },
        { type: 'message', id: 'cycle-b', parentId: 'cycle-a', message: { role: 'user', content: 'b' } },
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
    try {
        const result = childProcess.spawnSync(process.execPath, [path.join(__dirname, 'fixtures/pi-tree-read.js'), file], { encoding: 'utf8', timeout: 15000 });
        assert.equal(result.status, 0, result.error?.message || result.stderr);
        const tree = (0, test_types_js_1.record)(JSON.parse(result.stdout));
        assert.equal(tree.leafId, 'cycle-b');
        assert.deepEqual(tree.activePathIds, ['cycle-b', 'cycle-a']);
        assert.deepEqual(tree.nodes, []);
    }
    finally {
        fs.rmSync(file, { force: true });
    }
});
test('Pi HTTP tree preserves branch depth and SDK display projection', async () => {
    const id = '2026-09-28T00-00-00-treeprojection';
    const file = path.join(sessionDir, `${id}.jsonl`);
    fs.writeFileSync(file, [
        { type: 'session', version: 3, id, cwd: tmpHome, timestamp: '2026-09-28T00:00:00Z' },
        { type: 'message', id: 'u1', parentId: '', message: { role: 'user', content: ['raw', { type: 'text', text: 'first' }, { type: 'text', text: 'prompt' }] } },
        { type: 'message', id: 'a1', parentId: 'u1', message: { role: 'assistant', model: 'fixture-model', stopReason: 'toolUse', errorMessage: 'fixture error', content: [
                    { type: 'text', text: 'hello' }, { type: 'text', text: 'world' },
                    { type: 'toolCall', id: 'call', name: 'bash', arguments: { command: 'x'.repeat(80) } },
                ] } },
        { type: 'message', id: 'u2', parentId: 'a1', message: { role: 'toolResult', toolName: 'bash', toolCallId: 'call', isError: true, content: [] } },
        { type: 'model_change', id: 'm1', parentId: 'a1', provider: 'provider', modelId: 'variant' },
        { type: 'compaction', id: 'c1', parentId: 'm1', tokensBefore: 123 },
        { type: 'branch_summary', id: 'b1', parentId: 'm1', summary: 'summary '.repeat(30) },
        { type: 'model_change', id: 'm2', parentId: 'm1', model: 'combined/only' },
    ].map(entry => JSON.stringify({ timestamp: '2026-09-28T00:00:00Z', ...entry })).join('\n') + '\n');
    try {
        const response = await get(`/api/sessions/${id}/tree`);
        assert.equal(response.status, 200, JSON.stringify(response.body));
        const nodes = (0, test_types_js_1.records)(response.body.nodes);
        assert.deepEqual(nodes.map(node => [node.id, node.depth, node.childCount]), [
            ['u1', 0, 1], ['a1', 0, 2], ['u2', 1, 0], ['m1', 1, 3], ['c1', 2, 0], ['b1', 2, 0], ['m2', 2, 0],
        ]);
        assert.deepEqual(response.body.activePathIds, ['m2', 'm1', 'a1', 'u1']);
        assert.equal(nodes[0]?.text, 'raw first prompt');
        assert.equal(nodes[0]?.parentId, null);
        assert.equal(nodes[0]?.label, null);
        assert.equal(nodes[1]?.text, 'hello world');
        assert.equal(nodes[1]?.model, 'fixture-model');
        assert.equal(nodes[1]?.stopReason, 'toolUse');
        assert.equal(nodes[1]?.errorMessage, 'fixture error');
        assert.deepEqual(nodes[1]?.toolCalls, [{ id: 'call', name: 'bash', args: 'x'.repeat(60) + ' … (truncated)' }]);
        assert.equal(nodes[2]?.toolName, 'bash');
        assert.equal(nodes[2]?.toolCallId, 'call');
        assert.equal(nodes[2]?.isError, true);
        assert.equal(nodes[3]?.modelId, 'variant');
        assert.equal(nodes[3]?.provider, 'provider');
        assert.equal(nodes[4]?.tokensBefore, 123);
        assert.equal(nodes[5]?.summary, 'summary '.repeat(30).substring(0, 120));
        assert.equal(nodes[6]?.modelId, undefined);
        assert.equal(nodes[6]?.provider, undefined);
        assert.equal(nodes[6]?.isLeaf, true);
    }
    finally {
        fs.rmSync(file, { force: true });
    }
});
// These mutate TREE_FILE (branching appends entries by design) and so run
// in this order.
test('POST /branch on a user message returns its text and persists the leaf move', async () => {
    const { status, body } = await post(`/api/sessions/${TREE_ID}/branch`, { entryId: 'e3' });
    assert.equal(status, 200);
    assert.equal(body.editorText, 'second prompt', 'user-message target means re-edit: text comes back for the composer');
    // A reopened SessionManager derives its leaf from the last entry — the
    // branch must survive that (this is what plain sm.branch() got wrong).
    const tree = await get(`/api/sessions/${TREE_ID}/tree`);
    assert.equal(tree.status, 200);
    const active = new Set(Array.isArray(tree.body.activePathIds) ? tree.body.activePathIds : []);
    assert.ok(active.has('e1') && active.has('e2'), 'path up to the target parent stays active');
    assert.ok(!active.has('e3') && !active.has('e4'), 'the abandoned branch is no longer the active path');
    // The transcript follows the same active path — the abandoned turn stays
    // in the file but must no longer render in /messages.
    const msgs = await get(`/api/sessions/${TREE_ID}/messages`);
    assert.equal(msgs.status, 200);
    const texts = (0, test_types_js_1.records)(msgs.body.messages).map(message => text((0, test_types_js_1.records)(message.content)[0]?.text));
    assert.ok(texts.includes('first prompt') && texts.includes('first answer'), 'active path still renders');
    assert.ok(!texts.includes('second prompt') && !texts.includes('second answer'), 'abandoned branch messages are gone from the transcript');
});
test('POST /branch with an unknown entry id fails without touching the file', async () => {
    const size = fs.statSync(TREE_FILE).size;
    const { status } = await post(`/api/sessions/${TREE_ID}/branch`, { entryId: 'nope' });
    assert.equal(status, 500);
    assert.equal(fs.statSync(TREE_FILE).size, size);
});
test('branch_summary entries surface in /messages as branchSummary role', async () => {
    fs.appendFileSync(TREE_FILE, JSON.stringify({
        type: 'branch_summary', id: 'bs1', parentId: 'e2', fromId: 'e2',
        timestamp: '2026-07-04T14:00:05.000Z', summary: 'Explored **X**; conclusion Y.',
    }) + '\n');
    const { status, body } = await get(`/api/sessions/${TREE_ID}/messages`);
    assert.equal(status, 200);
    const bs = (0, test_types_js_1.present)((0, test_types_js_1.records)(body.messages).find((m) => m.role === 'branchSummary'));
    assert.ok(bs, 'branch summary appears in the message stream');
    assert.equal(text((0, test_types_js_1.records)(bs.content)[0]?.text), 'Explored **X**; conclusion Y.');
});
test('inactive OMP tree routes return capability errors without calling the Pi SDK', async () => {
    const originalGetTree = piSDK.getSessionTree;
    const originalBranch = piSDK.branchSession;
    let sdkCalls = 0;
    piSDK.getSessionTree = piSDK.branchSession = async () => {
        sdkCalls++;
        throw new Error('OMP file reached the Pi SDK');
    };
    try {
        const tree = await get(`/api/sessions/${encodeURIComponent(OMP_ROUTE_ID)}/tree`);
        assert.equal(tree.status, 409);
        assert.match(text(tree.body.error), /inactive Oh My Pi session/i);
        const navigate = await post(`/api/sessions/${encodeURIComponent(OMP_ROUTE_ID)}/branch`, { entryId: 'omp-u1' });
        assert.equal(navigate.status, 409);
        assert.match(text(navigate.body.error), /inactive Oh My Pi session/i);
        assert.equal(sdkCalls, 0, 'no inactive OMP tree path may enter lib/pi-sdk.js');
    }
    finally {
        piSDK.getSessionTree = originalGetTree;
        piSDK.branchSession = originalBranch;
    }
});
test('OMP transcript loading does not wait for the optional pricing catalog', async (t) => {
    fs.rmSync(path.join(tmpHome, '.pi', 'dish', 'pricing', 'omp.json'), { force: true });
    harnessPricing.resetForTests();
    let catalogCallback = () => { };
    let catalogStartedResolve = () => { };
    const catalogStarted = new Promise(resolve => { catalogStartedResolve = resolve; });
    t.mock.method(childProcess, 'execFile', (_file, _args, _options, callback) => {
        catalogCallback = callback;
        catalogStartedResolve();
        return {};
    });
    // Force a pending refresh even when earlier routes warmed the shared native
    // catalog cache; the transcript must remain available while it is unresolved.
    const refresh = harnessPricing.refreshHarnessPricing('omp', { force: true });
    const request = get(`/api/sessions/${encodeURIComponent(OMP_ROUTE_ID)}/messages`);
    await catalogStarted;
    let timeout;
    const raced = await Promise.race([
        request.then(result => ({ result })),
        new Promise(resolve => { timeout = setTimeout(() => resolve({ timedOut: true }), 500); }),
    ]);
    clearTimeout(timeout);
    // Settle the background refresh before the mock is restored, including on
    // an old/blocking implementation where the request lost the race.
    catalogCallback(null, JSON.stringify({ models: [{
                provider: 'zai', id: 'glm-test', cost: { input: 1, output: 2 },
            }] }), '');
    await refresh;
    const result = 'result' in raced ? raced.result : await request;
    assert.equal('timedOut' in raced ? raced.timedOut : undefined, undefined, 'transcript response was held behind catalog refresh');
    assert.equal(result.status, 200);
    assert.ok((0, test_types_js_1.records)(result.body.messages).length > 0);
});
test('live OMP tree routes use tree_read/tree_navigate and the transcript follows the bridge leaf', async () => {
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    fs.mkdirSync(registryDir, { recursive: true });
    const socketPath = path.join(tmpHome, 'dish-omp-tree-test.sock');
    const bridgeInstanceId = 'omp-tree-server-test';
    const capabilities = { treeRead: true, treeNavigation: true };
    const claim = {
        protocolVersion: 2,
        wrapper: { harnessId: 'omp', name: 'Oh My Pi', wrapperVersion: 'test' },
        harnessId: 'omp',
        nativeSessionId: OMP_SESSION_ID,
        sessionId: OMP_SESSION_ID,
        sessionFile: ompSessionFile,
        bridgeInstanceId,
        instanceId: bridgeInstanceId,
        socketPath,
        pid: process.pid,
        startTime: (0, test_types_js_1.present)(processIdentity(process.pid)).startTime,
        spawnToken: null,
        capabilities,
        cwd: ompCwd,
    };
    let leafId = 'omp-a1';
    let pendingNavigation = null;
    const received = [];
    const socks = [];
    const bridge = net.createServer((sock) => {
        socks.push(sock);
        sock.write(JSON.stringify({ type: 'hello', ...claim, turnInProgress: false }) + '\n');
        let buffer = '';
        sock.on('data', (chunk) => {
            buffer += chunk.toString();
            let newline;
            while ((newline = buffer.indexOf('\n')) >= 0) {
                const line = buffer.slice(0, newline);
                buffer = buffer.slice(newline + 1);
                if (!line.trim())
                    continue;
                const command = (0, test_types_js_1.record)(JSON.parse(line));
                received.push(command);
                if (command.command === 'tree_read') {
                    const activePathIds = leafId === 'omp-u1' ? ['omp-u1'] : ['omp-a1', 'omp-u1'];
                    sock.write(JSON.stringify({
                        type: 'response', id: command.id, command: command.command, success: true,
                        data: {
                            leafId,
                            activePathIds,
                            nodes: [
                                { id: 'omp-u1', parentId: null, type: 'message', role: 'user', text: 'OMP shared prompt', depth: 0, active: true, isLeaf: leafId === 'omp-u1', childCount: 1 },
                                { id: 'omp-a1', parentId: 'omp-u1', type: 'message', role: 'assistant', text: 'OMP shared answer', depth: 0, active: leafId === 'omp-a1', isLeaf: leafId === 'omp-a1', childCount: 0 },
                            ],
                        },
                    }) + '\n');
                }
                else if (command.command === 'tree_navigate') {
                    // Real OMP cannot service this until the server types the internal
                    // bridge command into its TUI and OMP supplies a command context.
                    pendingNavigation = { sock, command };
                    sock.write(JSON.stringify({
                        type: 'event', event: 'tree_operation_queued',
                        data: { requestId: command.id, operation: 'navigate' },
                    }) + '\n');
                }
                else {
                    sock.write(JSON.stringify({ type: 'response', id: command.id, command: command.command, success: false, error: `unknown command: ${command.command}` }) + '\n');
                }
            }
        });
    });
    await new Promise((resolve, reject) => { bridge.once('error', reject); bridge.listen(socketPath, resolve); });
    const registryPath = path.join(registryDir, 'omp-tree-server-test.json');
    fs.writeFileSync(registryPath, JSON.stringify(claim));
    invalidateRegistryCache();
    const originalGetTree = piSDK.getSessionTree;
    const originalBranch = piSDK.branchSession;
    const originalFindPaneByPid = tmux.findPaneByPid;
    const originalSendKeys = tmux.sendKeys;
    let sdkCalls = 0;
    const serviceCommands = [];
    piSDK.getSessionTree = piSDK.branchSession = async () => {
        sdkCalls++;
        throw new Error('live OMP file reached the Pi SDK');
    };
    tmux.findPaneByPid = async () => ({ socket: '/fake/omp-tmux.sock', paneId: '%42', tmuxSession: 'work', windowIndex: 0, windowName: 'fixture' });
    tmux.sendKeys = async (socket, paneId, keyText) => {
        serviceCommands.push({ socket, paneId, text: keyText });
        const queued = (0, test_types_js_1.present)(pendingNavigation);
        const { sock, command } = queued;
        pendingNavigation = null;
        leafId = text(command.targetId);
        sock.write(JSON.stringify({
            type: 'response', id: command.id, command: command.command, success: true,
            data: { editorText: 'OMP shared prompt', leafId },
        }) + '\n');
    };
    try {
        const tree = await get(`/api/sessions/${encodeURIComponent(OMP_ROUTE_ID)}/tree`);
        assert.equal(tree.status, 200, JSON.stringify(tree.body));
        assert.equal(tree.body.leafId, 'omp-a1');
        const navigate = await post(`/api/sessions/${encodeURIComponent(OMP_ROUTE_ID)}/branch`, {
            entryId: 'omp-u1', summarize: true, customInstructions: 'not supported by OMP',
        });
        assert.equal(navigate.status, 200, JSON.stringify(navigate.body));
        assert.equal(navigate.body.editorText, 'OMP shared prompt');
        const wireNavigate = (0, test_types_js_1.present)(received.find(command => command.command === 'tree_navigate'));
        assert.equal(wireNavigate.targetId, 'omp-u1');
        assert.equal(wireNavigate.summarize, true);
        assert.equal(wireNavigate.customInstructions, undefined, 'unsupported OMP summary instructions stay off the wire');
        assert.deepEqual(serviceCommands, [{
                socket: '/fake/omp-tmux.sock', paneId: '%42', text: '/dish-tree-service',
            }]);
        const messages = await get(`/api/sessions/${encodeURIComponent(OMP_ROUTE_ID)}/messages`);
        assert.equal(messages.status, 200, JSON.stringify(messages.body));
        assert.deepEqual((0, test_types_js_1.records)(messages.body.messages).map(message => text((0, test_types_js_1.records)(message.content)[0]?.text)), ['OMP shared prompt']);
        assert.equal(sdkCalls, 0, 'no live OMP tree path may enter lib/pi-sdk.js');
    }
    finally {
        piSDK.getSessionTree = originalGetTree;
        piSDK.branchSession = originalBranch;
        tmux.findPaneByPid = originalFindPaneByPid;
        tmux.sendKeys = originalSendKeys;
        fs.rmSync(registryPath, { force: true });
        invalidateRegistryCache();
        for (const sock of socks)
            sock.destroy();
        await new Promise((resolve, reject) => bridge.close((error) => error ? reject(error) : resolve()));
    }
});
// The trigger a live OMP session actually gets: a keypress. Typing the
// service command concatenates with an unsent TUI draft, and OMP then sends
// that line to the model instead of running the command — so a bridge that
// advertises a chord must never be reached with send-keys text.
test('live OMP tree navigation presses the advertised service chord and surfaces bridge refusals', async () => {
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    fs.mkdirSync(registryDir, { recursive: true });
    const socketPath = path.join(tmpHome, 'dish-omp-chord-test.sock');
    const bridgeInstanceId = 'omp-chord-server-test';
    const claim = {
        protocolVersion: 2,
        wrapper: { harnessId: 'omp', name: 'Oh My Pi', wrapperVersion: 'test' },
        harnessId: 'omp',
        nativeSessionId: OMP_SESSION_ID,
        sessionId: OMP_SESSION_ID,
        sessionFile: ompSessionFile,
        bridgeInstanceId,
        instanceId: bridgeInstanceId,
        socketPath,
        pid: process.pid,
        startTime: (0, test_types_js_1.present)(processIdentity(process.pid)).startTime,
        spawnToken: null,
        capabilities: { treeRead: true, treeNavigation: true },
        cwd: ompCwd,
        treeServiceShortcut: 'ctrl+alt+shift+f12',
    };
    // 'refuse' answers immediately without ever acknowledging a queued
    // operation, exactly as the bridge does mid-turn or for an unknown entry.
    let mode = 'service';
    let pendingNavigation = null;
    const socks = [];
    const bridge = net.createServer((sock) => {
        socks.push(sock);
        sock.write(JSON.stringify({ type: 'hello', ...claim, turnInProgress: false }) + '\n');
        let buffer = '';
        sock.on('data', (chunk) => {
            buffer += chunk.toString();
            let newline;
            while ((newline = buffer.indexOf('\n')) >= 0) {
                const line = buffer.slice(0, newline);
                buffer = buffer.slice(newline + 1);
                if (!line.trim())
                    continue;
                const command = (0, test_types_js_1.record)(JSON.parse(line));
                if (command.command !== 'tree_navigate')
                    continue;
                if (mode === 'refuse') {
                    sock.write(JSON.stringify({
                        type: 'response', id: command.id, command: command.command,
                        success: false, error: 'cannot navigate the tree while a turn is in progress',
                    }) + '\n');
                    continue;
                }
                pendingNavigation = { sock, command };
                sock.write(JSON.stringify({
                    type: 'event', event: 'tree_operation_queued',
                    data: { requestId: command.id, operation: 'navigate' },
                }) + '\n');
            }
        });
    });
    await new Promise((resolve, reject) => { bridge.once('error', reject); bridge.listen(socketPath, resolve); });
    const registryPath = path.join(registryDir, 'omp-chord-server-test.json');
    fs.writeFileSync(registryPath, JSON.stringify(claim));
    invalidateRegistryCache();
    const originalFindPaneByPid = tmux.findPaneByPid;
    const originalSendKeys = tmux.sendKeys;
    const originalSendKey = tmux.sendKey;
    const typed = [];
    const pressed = [];
    tmux.findPaneByPid = async () => ({ socket: '/fake/omp-tmux.sock', paneId: '%42', tmuxSession: 'work', windowIndex: 0, windowName: 'fixture' });
    tmux.sendKeys = async (socket, paneId, keyText) => { typed.push({ socket, paneId, text: keyText }); };
    tmux.sendKey = async (socket, paneId, key) => {
        pressed.push({ socket, paneId, key });
        const { sock, command } = (0, test_types_js_1.present)(pendingNavigation);
        pendingNavigation = null;
        sock.write(JSON.stringify({
            type: 'response', id: command.id, command: command.command, success: true,
            data: { editorText: 'OMP shared prompt', leafId: command.targetId },
        }) + '\n');
    };
    try {
        const navigate = await post(`/api/sessions/${encodeURIComponent(OMP_ROUTE_ID)}/branch`, { entryId: 'omp-u1' });
        assert.equal(navigate.status, 200, JSON.stringify(navigate.body));
        assert.deepEqual(pressed, [{ socket: '/fake/omp-tmux.sock', paneId: '%42', key: 'C-M-S-F12' }]);
        assert.deepEqual(typed, [], 'no text is ever typed into a pane whose bridge advertises a chord');
        mode = 'refuse';
        const refused = await post(`/api/sessions/${encodeURIComponent(OMP_ROUTE_ID)}/branch`, { entryId: 'omp-u1' });
        assert.equal(refused.status, 409, JSON.stringify(refused.body));
        assert.equal(refused.body.error, 'cannot navigate the tree while a turn is in progress', 'a bridge refusal wins over the acknowledgement timeout that would otherwise mask it');
        assert.equal(pressed.length, 1, 'a refused operation never reaches the pane');
    }
    finally {
        tmux.findPaneByPid = originalFindPaneByPid;
        tmux.sendKeys = originalSendKeys;
        tmux.sendKey = originalSendKey;
        fs.rmSync(registryPath, { force: true });
        invalidateRegistryCache();
        for (const sock of socks)
            sock.destroy();
        await new Promise((resolve, reject) => bridge.close((error) => error ? reject(error) : resolve()));
    }
});
test('POST /branch on a live bridge session forwards navigate_tree', async () => {
    const BRIDGE_ID = '2026-07-04T15-00-00-treelive';
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    fs.mkdirSync(registryDir, { recursive: true });
    const socketPath = path.join(tmpHome, 'dish-tree-test.sock');
    // Fake bridge that answers navigate_tree; records what it was asked.
    const received = [];
    let reply = {
        success: true,
        data: { editorText: (0, helper_refs_js_1.appendVaultAttachmentsContext)('from bridge', [{ item: 'bw-bridge', name: 'bridge-secret', fields: ['password'] }]) },
    };
    const socks = [];
    const bridge = net.createServer((sock) => {
        socks.push(sock);
        sock.write(JSON.stringify({ type: 'hello', turnInProgress: false }) + '\n');
        let buf = '';
        sock.on('data', (chunk) => {
            buf += chunk.toString();
            let i;
            while ((i = buf.indexOf('\n')) >= 0) {
                const line = buf.slice(0, i);
                buf = buf.slice(i + 1);
                if (!line.trim())
                    continue;
                const cmd = (0, test_types_js_1.record)(JSON.parse(line));
                received.push(cmd);
                sock.write(JSON.stringify({ type: 'response', id: cmd.id, command: cmd.command, ...reply }) + '\n');
            }
        });
    });
    await new Promise((resolve, reject) => { bridge.once('error', reject); bridge.listen(socketPath, resolve); });
    fs.writeFileSync(path.join(registryDir, `${BRIDGE_ID}.json`), JSON.stringify({
        sessionId: BRIDGE_ID, socketPath, pid: process.pid, cwd: '/home/user/proj', sessionFile: TREE_FILE,
    }));
    await new Promise(resolve => setTimeout(resolve, 600)); // registry scan memo TTL
    try {
        const ok = await post(`/api/sessions/${BRIDGE_ID}/branch`, { entryId: 'e2', summarize: true, customInstructions: 'focus on files' });
        assert.equal(ok.status, 200);
        assert.equal(ok.body.editorText, 'from bridge');
        const nav = (0, test_types_js_1.present)(received.find(command => command.command === 'navigate_tree'));
        assert.equal(nav.targetId, 'e2');
        assert.equal(nav.summarize, true);
        assert.equal(nav.customInstructions, 'focus on files');
        // User-typed trailing <session-refs> and <vault-attachments> without real preamble survive live branch cleanup.
        const typedDraft = 'check\n<session-refs>\nuser typed\n</session-refs>\n<vault-attachments>\nuser typed\n</vault-attachments>';
        reply = { success: true, data: { editorText: typedDraft } };
        const keptTyped = await post(`/api/sessions/${BRIDGE_ID}/branch`, { entryId: 'e2' });
        assert.equal(keptTyped.status, 200);
        assert.equal(keptTyped.body.editorText, typedDraft);
        // A bridge without a stashed command context (and no RPC backing to
        // prime it with) is a user-actionable condition, not a plain 500.
        reply = { success: false, error: 'no command context' };
        const blocked = await post(`/api/sessions/${BRIDGE_ID}/branch`, { entryId: 'e2' });
        assert.equal(blocked.status, 409);
        assert.match(text(blocked.body.error), /dish-push/);
    }
    finally {
        fs.rmSync(path.join(registryDir, `${BRIDGE_ID}.json`), { force: true });
        for (const socket of socks)
            socket.destroy();
        await new Promise((resolve, reject) => bridge.close(error => error ? reject(error) : resolve()));
    }
});
test('GET /api/themes lists built-ins plus valid user theme files', async () => {
    const themesDir = path.join(tmpHome, '.pi', 'dish', 'themes');
    fs.mkdirSync(themesDir, { recursive: true });
    fs.writeFileSync(path.join(themesDir, 'mytheme.json'), JSON.stringify({
        '--bg-dark': '#101010',
        '--accent': 'rgb(1, 2, 3)',
        'not-a-token': '#fff', // key must be a custom property
        '--evil': 'url(javascript:1)', // value gated to color-ish strings
        '--also-bad': 42, // non-string value
    }));
    fs.writeFileSync(path.join(themesDir, 'broken.json'), '{ torn');
    const { status, body } = await get('/api/themes');
    assert.equal(status, 200);
    const themes = (0, test_types_js_1.records)(body.themes);
    assert.deepEqual(themes.filter(theme => theme.builtin).map(theme => theme.id), ['solarized', 'graphite']);
    const custom = (0, test_types_js_1.present)(themes.find(theme => theme.id === 'mytheme'));
    assert.deepEqual(custom.tokens, { '--bg-dark': '#101010', '--accent': 'rgb(1, 2, 3)' }, 'invalid keys/values are dropped');
    assert.ok(!themes.some(theme => theme.id === 'broken'), 'unparseable file is skipped');
});
test('GET /api/themes without a themes dir serves the built-ins', async () => {
    fs.rmSync(path.join(tmpHome, '.pi', 'dish', 'themes'), { recursive: true, force: true });
    const { status, body } = await get('/api/themes');
    assert.equal(status, 200);
    assert.deepEqual((0, test_types_js_1.records)(body.themes).map(theme => theme.id), ['solarized', 'graphite']);
});
// TREE_ID is a valid pi v3 session; the HTML exporter (and thus GET
// /share/:token) rejects the id-less shorthand fixtures.
test('POST /share is idempotent and 404s for an unknown session', async () => {
    const first = await post(`/api/sessions/${TREE_ID}/share`, {});
    assert.equal(first.status, 200);
    assert.ok(first.body.token, 'a token is returned');
    assert.equal(first.body.path, `/share/${first.body.token}`);
    assert.equal(first.body.url, null, 'url is null without PI_DISH_SHARE_BASE_URL');
    const again = await post(`/api/sessions/${TREE_ID}/share`, {});
    assert.equal(again.body.token, first.body.token, 'same session reuses its token');
    const piAlias = encodeSessionKey('pi', (0, test_types_js_1.nativeId)(TREE_ID));
    const throughAlias = await post(`/api/sessions/${piAlias}/share`, {});
    assert.equal(throughAlias.body.token, first.body.token, 'encoded Pi alias reuses the raw Pi share identity');
    const aliasState = await get(`/api/sessions/${piAlias}/share`);
    assert.equal(aliasState.body.token, first.body.token);
    const missing = await post('/api/sessions/does-not-exist/share', {});
    assert.equal(missing.status, 404);
});
test('GET /share/:token renders the exported HTML inline; unknown token 404s', async () => {
    const { body } = await post(`/api/sessions/${TREE_ID}/share`, {});
    const res = await fetch(`${base}/share/${body.token}`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/html/);
    assertOpaqueOrigin(res, 'a shared session export');
    const html = await res.text();
    assert.ok(html.includes('<html'), 'body is the standalone export');
    const dataMatch = (0, test_types_js_1.present)(html.match(/id="session-data"[^>]*>([^<]+)</));
    const payload = Buffer.from((0, test_types_js_1.present)(dataMatch[1]), 'base64').toString('utf8');
    assert.ok(payload.includes('"id":"e4"'), 'entry ids reach the export payload');
    assert.ok(html.includes('targetId'), 'export understands targetId deep links');
    const unknown = await fetch(`${base}/share/nonexistent-token`);
    assert.equal(unknown.status, 404);
});
const sharePayloadText = async (res) => Buffer.from((0, test_types_js_1.present)((0, test_types_js_1.present)((await res.text()).match(/id="session-data"[^>]*>([^<]+)</))[1]), 'base64').toString('utf8');
test('OMP sessions can create and render public share links', async () => {
    const created = await post(`/api/sessions/${encodeURIComponent(OMP_ROUTE_ID)}/share`, {});
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const res = await fetch(`${base}${text(created.body.path)}`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes('Native OMP fixture export'), 'sharing uses the OMP renderer');
    const dataMatch = (0, test_types_js_1.present)(html.match(/id="session-data"[^>]*>([^<]+)</));
    const payload = (0, test_types_js_1.record)(JSON.parse(Buffer.from((0, test_types_js_1.present)(dataMatch[1]), 'base64').toString('utf8')));
    assert.equal((0, test_types_js_1.record)(payload.header).id, OMP_SESSION_ID);
    assert.ok((0, test_types_js_1.records)(payload.entries).some(entry => entry.id === 'omp-a1'), 'OMP transcript entries reach the export');
    assert.ok((0, test_types_js_1.records)(payload.entries).some(entry => entry.type === 'title'), 'OMP pre-header records are preserved');
    assert.equal(fs.readFileSync(ompSessionFile, 'utf8').split('\n')[0], JSON.stringify({ type: 'title', title: 'Exact OMP fixture' }), 'sharing does not rewrite the OMP session');
});
test('public OMP shares omit the live system prompt and tools; the authed export keeps them (pd-7hi7)', async () => {
    const socketPath = path.join(tmpHome, 'omp-share-snapshot.sock');
    const identity = (0, test_types_js_1.present)(processIdentity(process.pid));
    const instanceId = 'omp-share-snapshot';
    const claim = {
        protocolVersion: 2,
        wrapper: { harnessId: 'omp', name: 'Oh My Pi', wrapperVersion: 'test' },
        harnessId: 'omp', nativeSessionId: OMP_SESSION_ID, sessionId: OMP_SESSION_ID,
        bridgeInstanceId: instanceId, instanceId,
        sessionFile: ompSessionFile, socketPath, cwd: ompCwd,
        pid: identity.pid, startTime: identity.startTime,
        capabilities: { shareSnapshot: true }, spawnToken: null,
    };
    const sockets = new Set();
    const bridge = net.createServer(sock => {
        sockets.add(sock);
        sock.on('close', () => sockets.delete(sock));
        sock.write(JSON.stringify({ type: 'hello', ...claim }) + '\n');
        let pending = '';
        sock.on('data', chunk => {
            pending += chunk.toString();
            for (;;) {
                const newline = pending.indexOf('\n');
                if (newline < 0)
                    break;
                const command = (0, test_types_js_1.record)(JSON.parse(pending.slice(0, newline)));
                pending = pending.slice(newline + 1);
                if (command.command === 'share_snapshot') {
                    sock.write(JSON.stringify({
                        type: 'response', id: command.id, success: true,
                        data: {
                            systemPrompt: 'effective OMP system prompt',
                            tools: [{ name: 'read', description: 'Read a file' }],
                        },
                    }) + '\n');
                }
            }
        });
    });
    await new Promise((resolve, reject) => { bridge.once('error', reject); bridge.listen(socketPath, resolve); });
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    fs.mkdirSync(registryDir, { recursive: true });
    const registryPath = path.join(registryDir, `${instanceId}.json`);
    fs.writeFileSync(registryPath, JSON.stringify(claim));
    invalidateRegistryCache();
    try {
        // A fresh token: an earlier test's cached export must not stand in for this one.
        await del(`/api/sessions/${encodeURIComponent(OMP_ROUTE_ID)}/share`);
        const created = await post(`/api/sessions/${encodeURIComponent(OMP_ROUTE_ID)}/share`, {});
        const shared = await fetch(`${base}${text(created.body.path)}`);
        assert.equal(shared.status, 200);
        const payload = (0, test_types_js_1.record)(JSON.parse(await sharePayloadText(shared)));
        assert.equal(payload.systemPrompt, undefined, 'the bridge context names no session, so it stays out of public links');
        assert.equal(payload.tools, undefined);
        const exported = await fetch(`${base}/api/sessions/${encodeURIComponent(OMP_ROUTE_ID)}/export`);
        assert.equal(exported.status, 200);
        const full = (0, test_types_js_1.record)(JSON.parse(await sharePayloadText(exported)));
        assert.equal(full.systemPrompt, 'effective OMP system prompt');
        assert.deepEqual(full.tools, [{ name: 'read', description: 'Read a file' }]);
    }
    finally {
        fs.rmSync(registryPath, { force: true });
        invalidateRegistryCache();
        for (const socket of sockets)
            socket.destroy();
        await new Promise((resolve, reject) => bridge.close(error => error ? reject(error) : resolve()));
    }
});
test('public OMP shares never include subsession transcripts; the authed export does (pd-7hi7)', async () => {
    const childFile = path.join(ompSessionFile.slice(0, -'.jsonl'.length), 'ChildOnly.jsonl');
    fs.mkdirSync(path.dirname(childFile), { recursive: true });
    fs.writeFileSync(childFile, [
        { type: 'session', version: 3, id: 'omp-child-only', cwd: ompCwd },
        { type: 'message', id: 'omp-child-u1', parentId: null, message: { role: 'user', content: [{ type: 'text', text: 'koalachildonly worker text' }] } },
    ].map(value => JSON.stringify(value)).join('\n') + '\n');
    const route = `/api/sessions/${encodeURIComponent(OMP_ROUTE_ID)}`;
    try {
        await del(`${route}/share`);
        const shared = await fetch(`${base}${text((await post(`${route}/share`, {})).body.path)}`);
        assert.equal(shared.status, 200);
        const payload = await sharePayloadText(shared);
        assert.ok(!payload.includes('koalachildonly'), 'child-only text is not bound to the parent token');
        assert.equal((0, test_types_js_1.record)(JSON.parse(payload)).subSessionDirectoryPresent, false);
        assert.ok((await sharePayloadText(await fetch(`${base}${route}/export`))).includes('koalachildonly'));
    }
    finally {
        fs.rmSync(childFile, { force: true });
        await get('/api/sessions');
    }
});
test('OMP custom /share imports and serves its exact native live HTML', async () => {
    const data = {
        header: { type: 'session', id: 'live-omp-share' },
        entries: [{ type: 'message', id: 'live-a1' }],
        systemPrompt: 'effective live system prompt',
        tools: [{ name: 'read', description: 'Read a file' }],
    };
    const encoded = Buffer.from(JSON.stringify(data)).toString('base64');
    const html = `<!doctype html><html><body><h1>exact native OMP snapshot</h1><script id="session-data">${encoded}</script></body></html>`;
    const imported = await fetch(`${base}/api/shares/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
        body: html,
    });
    const result = (0, test_types_js_1.record)(await imported.json());
    assert.equal(imported.status, 200, JSON.stringify(result));
    assert.equal(result.path, `/share/${result.token}`);
    const shared = await fetch(`${base}${result.path}`);
    assert.equal(shared.status, 200);
    assert.equal(await shared.text(), html, 'the live export is not reconstructed or altered');
    // An imported OMP share strips real <vault-attachments> from user messages only, leaving assistant quotes intact.
    const withVaultData = {
        header: { type: 'session', id: 'live-omp-share-vault' },
        entries: [
            { type: 'message', id: 'u1', message: { role: 'user', content: [{ type: 'text', text: (0, helper_refs_js_1.appendVaultAttachmentsContext)('shared user prompt', [{ item: 'bw-u1', name: 'user-secret', fields: ['password'] }]) }] } },
            { type: 'message', id: 'a1', message: { role: 'assistant', content: [{ type: 'text', text: (0, helper_refs_js_1.appendVaultAttachmentsContext)('assistant quote', [{ item: 'bw-a1', name: 'assistant-secret', fields: ['password'] }]) }] } },
        ],
    };
    const vaultHtml = `<!doctype html><html><body><script id="session-data">${Buffer.from(JSON.stringify(withVaultData)).toString('base64')}</script></body></html>`;
    const vaultImported = await fetch(`${base}/api/shares/import`, {
        method: 'POST', headers: { 'Content-Type': 'text/html; charset=utf-8' }, body: vaultHtml,
    });
    const vaultResult = (0, test_types_js_1.record)(await vaultImported.json());
    assert.equal(vaultImported.status, 200, JSON.stringify(vaultResult));
    const vaultServed = await sharePayloadText(await fetch(`${base}${vaultResult.path}`));
    assert.ok(vaultServed.includes('shared user prompt'));
    assert.ok(!vaultServed.includes('user-secret'), 'imported share strips user <vault-attachments>');
    assert.ok(vaultServed.includes('assistant-secret'), 'imported share keeps assistant message text intact');
    const invalid = await fetch(`${base}/api/shares/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/html' },
        body: '<html><h1>not an OMP export</h1></html>',
    });
    assert.equal(invalid.status, 400);
});
test('OMP import retains permissive native bytes but still requires a header', async () => {
    const wrap = (data) => `<html><script id='session-data'>!${Buffer.from(JSON.stringify(data)).toString('base64')}</script></html>`;
    const html = wrap({ header: { id: 'permissive-native' }, entries: [] });
    const imported = await fetch(`${base}/api/shares/import`, {
        method: 'POST', headers: { 'Content-Type': 'text/html' }, body: html,
    });
    assert.equal(imported.status, 200);
    const result = (0, test_types_js_1.record)(await imported.json());
    assert.equal(await (await fetch(`${base}${result.path}`)).text(), html);
    const missingHeader = await fetch(`${base}/api/shares/import`, {
        method: 'POST', headers: { 'Content-Type': 'text/html' }, body: wrap({ entries: [] }),
    });
    assert.equal(missingHeader.status, 400);
});
test('GET/DELETE /share reflect and revoke the current share state', async () => {
    const created = await post(`/api/sessions/${TREE_ID}/share`, {});
    const state = await get(`/api/sessions/${TREE_ID}/share`);
    assert.equal(state.status, 200);
    assert.equal(state.body.token, created.body.token);
    const revoked = await del(`/api/sessions/${TREE_ID}/share`);
    // The revoked token rides along so a hub fronting this session can drop
    // its fleet mapping without waiting to serve a 404.
    assert.deepEqual(revoked.body, { revoked: true, token: created.body.token });
    const gone = await fetch(`${base}/share/${created.body.token}`);
    assert.equal(gone.status, 404, 'the token no longer resolves');
    const stateGone = await get(`/api/sessions/${TREE_ID}/share`);
    assert.equal(stateGone.status, 404, 'no share state after revoke');
    const revokedAgain = await del(`/api/sessions/${TREE_ID}/share`);
    assert.deepEqual(revokedAgain.body, { revoked: false, token: null });
});
test('dedicated share listener serves shared sessions, pages, and standalone file styles', async () => {
    const { spawn } = require('node:child_process');
    // Create a share on the main server (writes shares.json under tmpHome; the
    // child reads the same HOME).
    const created = await post(`/api/sessions/${TREE_ID}/share`, {});
    const pageFile = path.join(realCwd, 'share-listener-page.html');
    const rawPage = '<!doctype html><h1>raw shared page</h1>';
    fs.writeFileSync(pageFile, rawPage);
    const page = await post('/api/pages', { path: pageFile, sessionId: REAL_CWD_ID });
    const viewedFile = path.join(realCwd, 'share-listener-file.md');
    fs.writeFileSync(viewedFile, '# shared rendered file\n');
    const viewedPage = await post('/api/pages', {
        path: viewedFile, sessionId: REAL_CWD_ID, renderer: 'file',
    });
    // Grab a free port for the share listener.
    const sharePort = await new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.once('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const address = srv.address();
            if (!address || typeof address === 'string')
                return reject(new Error('Share port probe lacks TCP address'));
            srv.close(error => error ? reject(error) : resolve(address.port));
        });
    });
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
        env: { ...process.env, HOME: tmpHome, PORT: '0', PI_DISH_SHARE_PORT: String(sharePort), PI_DISH_SHARE_HOST: '127.0.0.1' },
        stdio: 'ignore',
    });
    // Capture exit before readiness polling: a startup failure may exit before
    // finally runs, and installing the listener there would wait forever.
    const exited = new Promise(resolve => child.once('exit', resolve));
    try {
        // Wait for the share listener to accept connections.
        const shareBase = `http://127.0.0.1:${sharePort}`;
        let ready = false;
        for (let i = 0; i < 100 && !ready; i++) {
            assert.equal(child.exitCode, null, `share listener exited during startup (${child.exitCode})`);
            assert.equal(child.signalCode, null, `share listener terminated during startup (${child.signalCode})`);
            try {
                const r = await fetch(`${shareBase}/share/${created.body.token}`);
                if (r.status === 200)
                    ready = true;
                await r.text();
            }
            catch {
                await new Promise(r => setTimeout(r, 100));
            }
        }
        assert.ok(ready, 'share listener came up and served the token');
        const pageRes = await fetch(`${shareBase}/page/${page.body.token}`);
        assert.equal(pageRes.status, 200);
        assertOpaqueOrigin(pageRes, 'a page on the public share listener');
        assert.equal(await pageRes.text(), rawPage, 'share listener does not inject the comment overlay');
        const viewedRes = await fetch(`${shareBase}/page/${viewedPage.body.token}`);
        assert.equal(viewedRes.status, 200);
        assert.match(await viewedRes.text(), /<h1>shared rendered file<\/h1>/);
        assert.equal((await fetch(`${shareBase}/style.css`)).status, 200, 'standalone file pages can load their shared renderer styles');
        assert.equal((await fetch(`${shareBase}/vendor/hljs-theme.min.css`)).status, 200);
        const notFound = await fetch(`${shareBase}/api/sessions`);
        assert.equal(notFound.status, 404, 'the share listener does not expose the main API');
    }
    finally {
        child.kill();
        await exited;
    }
});
// Keep this test last: it appends to the fixture JSONL, changing the
// counts earlier tests assert on. It proves the parse caches revalidate.
test('session caches pick up JSONL appends (mtime/size revalidation)', async () => {
    const before = await get(`/api/sessions/${SESSION_ID}/messages`);
    assert.equal(before.body.totalMessages, 5);
    fs.appendFileSync(SESSION_FILE, JSON.stringify({ type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'zulu addendum' }], timestamp: '2026-07-04T10:00:06.000Z' } }) + '\n');
    const after = await get(`/api/sessions/${SESSION_ID}/messages`);
    assert.equal(after.body.totalMessages, 6, '/messages sees the appended message');
    const list = await get('/api/sessions');
    const sess = (0, test_types_js_1.present)((0, test_types_js_1.records)(list.body.previous).find((s) => s.id === SESSION_ID));
    assert.equal(sess.messageCount, 3, 'session list metadata refreshed');
    const search = await get(`/api/sessions/${SESSION_ID}/search?q=zulu`);
    assert.deepEqual(search.body.matches, [{ index: 5, role: 'user' }]);
    const listSearch = await get('/api/sessions?q=zulu');
    assert.ok((0, test_types_js_1.records)(listSearch.body.previous).some((s) => s.id === SESSION_ID), 'list search text refreshed');
    const stats = await get(`/api/sessions/${SESSION_ID}/stats`);
    assert.equal(stats.body.userMessages, 3, '/stats aggregate refreshed');
});
const { sseReader } = require('./sse-reader');
test('OMP session_switch re-keys the owned pane, active route, history source, and old-route SSE', async () => {
    const oldNativeId = 'omp-switch-old';
    const newNativeId = 'omp-switch-new';
    const oldRouteId = encodeSessionKey('omp', (0, test_types_js_1.nativeId)(oldNativeId));
    const newRouteId = encodeSessionKey('omp', (0, test_types_js_1.nativeId)(newNativeId));
    const switchDir = path.join(tmpHome, '.omp', 'agent', 'sessions', 'session-switch');
    const oldFile = path.join(switchDir, `${oldNativeId}.jsonl`);
    const newFile = path.join(switchDir, `${newNativeId}.jsonl`);
    fs.mkdirSync(switchDir, { recursive: true });
    fs.writeFileSync(oldFile, [
        { type: 'title', title: 'Old switched session' },
        { type: 'session', version: 3, id: oldNativeId, cwd: ompCwd },
        { type: 'message', id: 'switch-old-u1', parentId: null, message: { role: 'user', content: 'old history marker' } },
    ].map((value) => JSON.stringify(value)).join('\n') + '\n');
    fs.writeFileSync(newFile, [
        { type: 'title', title: 'New switched session' },
        { type: 'session', version: 3, id: newNativeId, cwd: ompCwd },
        { type: 'message', id: 'switch-new-u1', parentId: null, message: { role: 'user', content: 'new history marker' } },
    ].map((value) => JSON.stringify(value)).join('\n') + '\n');
    const socketPath = path.join(tmpHome, 'omp-session-switch.sock');
    const identity = (0, test_types_js_1.present)(processIdentity(process.pid));
    const instanceId = 'omp-session-switch-instance';
    const baseClaim = {
        protocolVersion: 2,
        wrapper: { harnessId: 'omp', name: 'Oh My Pi', wrapperVersion: 'test' },
        harnessId: 'omp', bridgeInstanceId: instanceId, instanceId,
        socketPath, pid: identity.pid, startTime: identity.startTime,
        cwd: ompCwd, spawnToken: null,
        capabilities: { commands: true },
    };
    let claim = {
        ...baseClaim,
        nativeSessionId: oldNativeId, sessionId: oldNativeId, sessionFile: oldFile,
    };
    const bridgeSockets = new Set();
    let bridgeConnectionCount = 0;
    const bridge = net.createServer(sock => {
        bridgeConnectionCount++;
        bridgeSockets.add(sock);
        sock.on('close', () => bridgeSockets.delete(sock));
        sock.on('error', () => { });
        sock.write(JSON.stringify({ type: 'hello', ...claim, turnInProgress: false }) + '\n');
    });
    await new Promise((resolve, reject) => { bridge.once('error', reject); bridge.listen(socketPath, resolve); });
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    fs.mkdirSync(registryDir, { recursive: true });
    const registryPath = path.join(registryDir, `omp-${instanceId}.json`);
    fs.writeFileSync(registryPath, JSON.stringify(claim));
    invalidateRegistryCache();
    const originalPaneExists = tmux.paneExists;
    const originalSendKeys = tmux.sendKeys;
    const injected = [];
    const stream = sseReader(`${base}/api/sessions/${encodeURIComponent(oldRouteId)}/stream`);
    try {
        await stream.waitFor((event) => eventName(event) === 'init');
        tmux.recordSpawn(oldRouteId, {
            socket: '/fake/omp-session-switch.sock', paneId: '%91', bridgeInstanceId: instanceId,
        });
        tmux.paneExists = async (socket, paneId) => socket === '/fake/omp-session-switch.sock' && paneId === '%91';
        tmux.sendKeys = async (socket, paneId, keyText) => { injected.push({ socket, paneId, text: keyText }); };
        claim = {
            ...baseClaim,
            nativeSessionId: newNativeId, sessionId: newNativeId, sessionFile: newFile,
        };
        fs.writeFileSync(registryPath, JSON.stringify(claim));
        for (const sock of bridgeSockets)
            sock.write(JSON.stringify({
                type: 'event',
                event: 'session_switch',
                data: {
                    sessionId: newNativeId,
                    sessionFile: newFile,
                    previousSessionId: oldNativeId,
                    previousSessionFile: oldFile,
                    cwd: ompCwd,
                    reason: 'new',
                },
            }) + '\n');
        const switchEvent = await stream.waitFor((event) => eventName(event) === 'session_switch');
        const switchData = eventData(switchEvent);
        assert.equal(switchData.sessionId, newRouteId);
        assert.equal(switchData.previousSessionId, oldRouteId);
        assert.equal(switchData.nativeSessionId, newNativeId);
        assert.equal(tmux.getSpawn(oldRouteId), null);
        assert.equal(tmux.getSpawn(newRouteId)?.paneId, '%91');
        const listed = await get('/api/sessions');
        assert.ok((0, test_types_js_1.records)(listed.body.active).some((session) => session.id === newRouteId), 'new route is active');
        assert.ok((0, test_types_js_1.records)(listed.body.previous).some((session) => session.id === oldRouteId), 'old route remains historical');
        assert.equal((0, test_types_js_1.records)(listed.body.active).some((session) => session.id === oldRouteId), false);
        const newMessages = await get(`/api/sessions/${encodeURIComponent(newRouteId)}/messages`);
        const oldMessages = await get(`/api/sessions/${encodeURIComponent(oldRouteId)}/messages`);
        assert.match(JSON.stringify(newMessages.body.messages), /new history marker/);
        assert.match(JSON.stringify(oldMessages.body.messages), /old history marker/);
        assert.doesNotMatch(JSON.stringify(newMessages.body.messages), /old history marker/);
        assert.equal(bridgeConnectionCount, 1, 'new route reuses the instance-keyed bridge connection');
        const shake = await post(`/api/sessions/${encodeURIComponent(newRouteId)}/command`, { message: '/shake' });
        assert.equal(shake.status, 200, JSON.stringify(shake.body));
        assert.deepEqual(injected, [{ socket: '/fake/omp-session-switch.sock', paneId: '%91', text: '/shake' }]);
    }
    finally {
        stream.close();
        tmux.paneExists = originalPaneExists;
        tmux.sendKeys = originalSendKeys;
        tmux.removeSpawn(oldRouteId);
        tmux.removeSpawn(newRouteId);
        fs.rmSync(registryPath, { force: true });
        fs.rmSync(switchDir, { recursive: true, force: true });
        invalidateRegistryCache();
        for (const socket of bridgeSockets)
            socket.destroy();
        await new Promise((resolve, reject) => bridge.close(error => error ? reject(error) : resolve()));
    }
});
async function startTzroBridge(tag) {
    const publicDir = path.join(tmpHome, '.omp', 'agent', 'sessions', `tzro-${tag}`);
    fs.mkdirSync(publicDir, { recursive: true });
    const socketPath = path.join(tmpHome, `tzro-${tag}.sock`);
    const identity = (0, test_types_js_1.present)(processIdentity(process.pid));
    const instanceId = `omp-tzro-${tag}`;
    const registryPath = path.join(tmpHome, '.pi', 'dish', 'sessions', `omp-${instanceId}.json`);
    fs.mkdirSync(path.dirname(registryPath), { recursive: true });
    const encode = (frames) => frames.map(frame => JSON.stringify({ type: 'event', ...frame }) + '\n').join('');
    const route = (id) => encodeSessionKey('omp', (0, test_types_js_1.nativeId)(id));
    let claim = {};
    let greeting = '';
    const sockets = new Set();
    const server = net.createServer(sock => {
        sockets.add(sock);
        sock.on('close', () => sockets.delete(sock));
        sock.on('error', () => { });
        sock.write(JSON.stringify({ type: 'hello', ...claim, turnInProgress: false }) + '\n' + greeting);
        greeting = '';
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(socketPath, resolve); });
    const streams = [];
    return {
        publicDir,
        route,
        publicFile(id) {
            const file = path.join(publicDir, `${id}.jsonl`);
            fs.writeFileSync(file, JSON.stringify({ type: 'session', version: 3, id, cwd: ompCwd }) + '\n');
            return file;
        },
        register(id, file, capabilities = {}) {
            claim = {
                protocolVersion: 2, wrapper: { harnessId: 'omp', name: 'Oh My Pi', wrapperVersion: 'test' },
                harnessId: 'omp', bridgeInstanceId: instanceId, instanceId, socketPath, pid: identity.pid, startTime: identity.startTime,
                cwd: ompCwd, spawnToken: null, capabilities: { commands: true, ...capabilities }, nativeSessionId: id, sessionId: id, sessionFile: file,
            };
            fs.writeFileSync(registryPath, JSON.stringify(claim));
            invalidateRegistryCache();
        },
        greet(frames) { greeting = encode(frames); },
        send(frames) { for (const sock of sockets)
            sock.write(encode(frames)); },
        open(id, query = '') {
            const stream = sseReader(`${base}/api/sessions/${encodeURIComponent(route(id))}/stream${query}`);
            streams.push(stream);
            return stream;
        },
        async close() {
            for (const stream of streams)
                stream.close();
            fs.rmSync(registryPath, { force: true });
            fs.rmSync(publicDir, { recursive: true, force: true });
            invalidateRegistryCache();
            for (const sock of sockets)
                sock.destroy();
            await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        },
    };
}
/** A fresh /new: the private transcript is not on disk yet when the switch arrives. */
function tzroPrivateFile(harness, id) {
    const root = path.join(tmpHome, '.local', 'state', 'pi-dish', 'private-sessions', harness);
    fs.mkdirSync(root, { recursive: true });
    return path.join(root, `2026-12-08T00-00-00-000Z_${id}.jsonl`);
}
const tzroSwitch = (from, to, toFile, fromFile) => ({ event: 'session_switch', data: { sessionId: to, sessionFile: toFile, previousSessionId: from, previousSessionFile: fromFile, cwd: ompCwd, reason: 'new' } });
const tzroContent = (marker) => [
    { event: 'message_end', data: { message: { role: 'user', content: [{ type: 'text', text: marker }], timestamp: 1 } } },
    { event: 'tool_execution_start', data: { toolCallId: `${marker}-call`, toolName: 'bash', args: { command: marker } } },
];
const tzroProjection = (marker) => [
    { event: 'extension_ui_request', data: { method: 'setWidget', widgetKey: 'Todos', widgetLines: [marker], widgetPlacement: 'aboveEditor' } },
    { event: 'extension_ui_request', data: { method: 'setStatus', statusKey: 'goal', statusText: marker } },
];
const tzroCarries = (event, needle) => JSON.stringify(event).includes(needle);
const tzroLeaks = (stream, ...needles) => stream.events.filter(event => needles.some(needle => tzroCarries(event, needle)));
const tzroInit = (event) => event.event === 'init';
async function withTzroPin(run) {
    await put('/api/private-sessions/pin', { pin: '2580' });
    try {
        const token = text((await post('/api/private-sessions/unlock', { pin: '2580' })).body.token);
        await run(`?privateUnlock=${encodeURIComponent(token)}`);
    }
    finally {
        fs.rmSync(path.join(tmpHome, '.pi', 'dish', 'private-pin.json'), { force: true });
    }
}
test('an SSE stream follows a public switch but never a locked one into a private session (pd-tzro)', async () => {
    const bridge = await startTzroBridge('follow');
    const [a, b, p] = ['omp-tzro-public-a', 'omp-tzro-public-b', 'omp-tzro-private'];
    const files = { a: bridge.publicFile(a), b: bridge.publicFile(b), p: tzroPrivateFile('omp', p) };
    const secrets = [p, bridge.route(p)];
    try {
        await withTzroPin(async (unlockQuery) => {
            bridge.register(a, files.a);
            // Public → public: a locked reader still follows the switch and its content.
            const followsPublic = bridge.open(a);
            await followsPublic.waitFor(tzroInit);
            bridge.register(b, files.b);
            bridge.send([tzroSwitch(a, b, files.b, files.a), ...tzroContent('tzro-public-marker')]);
            assert.equal(eventData(await followsPublic.waitFor(event => event.event === 'session_switch')).sessionId, bridge.route(b));
            await followsPublic.waitFor(event => event.event === 'tool_execution_start' && tzroCarries(event, 'tzro-public-marker'));
            // Public → private: locked readers end before any destination frame; an unlocked reader follows.
            const locked = bridge.open(b);
            const unlocked = bridge.open(b, unlockQuery);
            await Promise.all([locked, unlocked].map(stream => stream.waitFor(tzroInit)));
            bridge.send([tzroSwitch(b, p, files.p, files.b), ...tzroContent('tzro-private-marker')]);
            assert.equal(eventData(await unlocked.waitFor(event => event.event === 'session_switch')).sessionId, bridge.route(p));
            await unlocked.waitFor(event => event.event === 'tool_execution_start' && tzroCarries(event, 'tzro-private-marker'));
            for (const stream of [followsPublic, locked]) {
                await stream.waitForEnd();
                assert.deepEqual(tzroLeaks(stream, 'tzro-private-marker', ...secrets), []);
            }
            assert.equal(unlocked.ended, false, 'the unlocked reader stays attached');
            // The browser's reconnect goes back through the gate on the old route, which is no longer live.
            bridge.register(p, files.p);
            const reconnect = bridge.open(b);
            assert.deepEqual(eventData(await reconnect.waitFor(event => event.event === 'stream_error')), { error: 'Session not active' });
            await reconnect.waitForEnd();
            assert.deepEqual(tzroLeaks(reconnect, 'tzro-private-marker', ...secrets), []);
            // A switch carrying no transcript path is refused by the gate's own predicate (the live claim).
            bridge.register(a, files.a);
            bridge.send([tzroSwitch(p, a, files.a, files.p), ...tzroContent('tzro-back-marker')]);
            await unlocked.waitFor(event => tzroCarries(event, 'tzro-back-marker'));
            const lockedAgain = bridge.open(a);
            await lockedAgain.waitFor(tzroInit);
            bridge.register(p, files.p);
            bridge.send([tzroSwitch(a, p, undefined, files.a), ...tzroContent('tzro-claim-marker')]);
            await unlocked.waitFor(event => tzroCarries(event, 'tzro-claim-marker'));
            await lockedAgain.waitForEnd();
            assert.deepEqual(tzroLeaks(lockedAgain, 'tzro-claim-marker', ...secrets), []);
        });
    }
    finally {
        await bridge.close();
    }
});
test('a locked stream drops the destination projection an older bridge sends before its switch (pd-tzro)', async () => {
    const bridge = await startTzroBridge('projection');
    const [a, b, p] = ['omp-tzro-proj-a', 'omp-tzro-proj-b', 'omp-tzro-proj-private'];
    const files = { a: bridge.publicFile(a), b: bridge.publicFile(b), p: tzroPrivateFile('omp', p) };
    try {
        await withTzroPin(async () => {
            bridge.register(a, files.a);
            const stream = bridge.open(a);
            await stream.waitFor(tzroInit);
            bridge.register(b, files.b);
            // Bridges before pd-tzro project the destination, then announce it, in one write.
            bridge.send([...tzroProjection('tzro-widget-public'), tzroSwitch(a, b, files.b, files.a)]);
            await stream.waitFor(event => event.event === 'session_switch');
            assert.ok(tzroLeaks(stream, 'tzro-widget-public').length >= 2, 'a public projection is still delivered, before the switch');
            bridge.send(tzroProjection('tzro-widget-late'));
            await stream.waitFor(event => tzroCarries(event, 'tzro-widget-late'), 2000);
            // The older bridge also resets the side chat between projection and switch;
            // that frame queues behind the held projection instead of releasing it.
            bridge.send([...tzroProjection('tzro-widget-secret'), { event: 'side_chat', data: { sideChat: null } }, tzroSwitch(b, p, files.p, files.b)]);
            await stream.waitForEnd();
            assert.deepEqual(tzroLeaks(stream, 'tzro-widget-secret', p), []);
        });
    }
    finally {
        await bridge.close();
    }
});
test('a locked stream holds widgets only from bridges that do not announce switches first (pd-tzro)', async () => {
    const bridge = await startTzroBridge('switch-first');
    const [a, p] = ['omp-tzro-first-a', 'omp-tzro-first-private'];
    const files = { a: bridge.publicFile(a), p: tzroPrivateFile('omp', p) };
    try {
        await withTzroPin(async () => {
            for (const switchFirst of [true, false]) {
                bridge.register(a, files.a, switchFirst ? { switchFirst: true } : {});
                const stream = bridge.open(a);
                await stream.waitFor(tzroInit);
                // A widget just before a refused switch: a switch-first bridge's belongs to the
                // authorized session and goes out at once; an older bridge's is held and dropped.
                const marker = `tzro-origin-widget-${switchFirst}`;
                bridge.send([...tzroProjection(marker), tzroSwitch(a, p, files.p, files.a)]);
                await stream.waitForEnd();
                assert.equal(tzroLeaks(stream, marker).length, switchFirst ? 2 : 0, `switchFirst=${switchFirst}`);
            }
        });
    }
    finally {
        await bridge.close();
    }
});
test('a locked stream whose transport switched while it attached is refused before init (pd-tzro)', async () => {
    const bridge = await startTzroBridge('attach');
    const [a, p] = ['omp-tzro-attach-a', 'omp-tzro-attach-private'];
    const files = { a: bridge.publicFile(a), p: tzroPrivateFile('omp', p) };
    try {
        await withTzroPin(async () => {
            bridge.register(a, files.a);
            // The gate saw the public claim; the switch lands while the handler awaits its connection.
            bridge.greet([tzroSwitch(a, p, files.p, files.a), ...tzroProjection('tzro-attach-secret'), ...tzroContent('tzro-attach-secret')]);
            const stream = bridge.open(a);
            assert.deepEqual(eventData(await stream.waitFor(event => event.event === 'stream_error')), { error: 'Session not active' });
            await stream.waitForEnd();
            assert.deepEqual(tzroLeaks(stream, 'tzro-attach-secret', p), []);
            assert.ok(!stream.events.some(tzroInit));
        });
    }
    finally {
        await bridge.close();
    }
});
test('a same-id switch to a new file re-authorizes a locked stream without navigating it (pd-tzro)', async () => {
    const bridge = await startTzroBridge('same-id');
    const a = 'omp-tzro-same-a';
    const files = { a: bridge.publicFile(a), moved: path.join(bridge.publicDir, 'moved', `${a}.jsonl`), p: tzroPrivateFile('omp', a) };
    try {
        await withTzroPin(async () => {
            bridge.register(a, files.a);
            const stream = bridge.open(a);
            await stream.waitFor(tzroInit);
            bridge.send([tzroSwitch(a, a, files.moved, files.a), ...tzroContent('tzro-moved-public')]);
            const moved = eventData(await stream.waitFor(event => event.event === 'session_switch'));
            assert.equal(moved.sessionId, bridge.route(a), 'the route is unchanged, so the browser stays put');
            await stream.waitFor(event => event.event === 'tool_execution_start' && tzroCarries(event, 'tzro-moved-public'));
            bridge.send([tzroSwitch(a, a, files.p, files.moved), ...tzroContent('tzro-moved-secret')]);
            await stream.waitForEnd();
            assert.deepEqual(tzroLeaks(stream, 'tzro-moved-secret', files.p), []);
        });
    }
    finally {
        await bridge.close();
    }
});
test('an unroutable or unprovable switch retires a locked stream; an unlocked one stays (pd-tzro)', async () => {
    const bridge = await startTzroBridge('invalid');
    const [a, b] = ['omp-tzro-invalid-a', 'omp-tzro-invalid-b'];
    const files = { a: bridge.publicFile(a), b: bridge.publicFile(b) };
    try {
        await withTzroPin(async (unlockQuery) => {
            bridge.register(a, files.a);
            const locked = bridge.open(a);
            const unlocked = bridge.open(a, unlockQuery);
            await Promise.all([locked, unlocked].map(stream => stream.waitFor(tzroInit)));
            bridge.send([tzroSwitch(a, 'bad id', files.b, files.a), ...tzroContent('tzro-invalid-marker')]);
            await unlocked.waitFor(event => tzroCarries(event, 'tzro-invalid-marker'));
            await locked.waitForEnd();
            assert.deepEqual(tzroLeaks(locked, 'tzro-invalid-marker'), []);
            const unprovable = bridge.open(a);
            await unprovable.waitFor(tzroInit);
            bridge.send([tzroSwitch(undefined, b, files.b), ...tzroContent('tzro-unprovable-marker')]);
            await unlocked.waitFor(event => tzroCarries(event, 'tzro-unprovable-marker'));
            await unprovable.waitForEnd();
            assert.deepEqual(tzroLeaks(unprovable, 'tzro-unprovable-marker'), []);
            assert.equal(unlocked.ended, false);
        });
    }
    finally {
        await bridge.close();
    }
});
test('a locked stream is retired by a switch into another harness private root or to an unplaceable path (pd-tzro)', async () => {
    const bridge = await startTzroBridge('roots');
    const [a, b, p] = ['omp-tzro-roots-a', 'omp-tzro-roots-b', 'omp-tzro-roots-private'];
    const files = { a: bridge.publicFile(a), b: bridge.publicFile(b), piRoot: tzroPrivateFile('pi', p) };
    try {
        await withTzroPin(async (unlockQuery) => {
            bridge.register(a, files.a);
            const observer = bridge.open(a, unlockQuery);
            const intoPiRoot = bridge.open(a);
            await Promise.all([observer, intoPiRoot].map(stream => stream.waitFor(tzroInit)));
            bridge.send([tzroSwitch(a, p, files.piRoot, files.a), ...tzroContent('tzro-pi-root-secret')]);
            await intoPiRoot.waitForEnd();
            assert.deepEqual(tzroLeaks(intoPiRoot, 'tzro-pi-root-secret', files.piRoot), []);
            bridge.send([tzroSwitch(p, a, files.a, files.piRoot), ...tzroContent('tzro-roots-back')]);
            await observer.waitFor(event => tzroCarries(event, 'tzro-roots-back'));
            const relative = bridge.open(a);
            await relative.waitFor(tzroInit);
            bridge.send([tzroSwitch(a, b, `tzro-relative/${b}.jsonl`, files.a), ...tzroContent('tzro-relative-marker')]);
            await observer.waitFor(event => tzroCarries(event, 'tzro-relative-marker'));
            await relative.waitForEnd();
            assert.deepEqual(tzroLeaks(relative, 'tzro-relative-marker'), []);
        });
    }
    finally {
        await bridge.close();
    }
});
test('the HTTP gate refuses a live claim in another harness private root or at an unplaceable path (pd-ozdd)', async () => {
    const bridge = await startTzroBridge('http-roots');
    const id = 'omp-ozdd-http-roots';
    const marker = 'ozdd-cross-root-secret';
    const file = tzroPrivateFile('pi', id);
    fs.writeFileSync(file, [
        { type: 'session', version: 3, id, cwd: ompCwd, timestamp: '2026-12-08T00:00:00.000Z' },
        { type: 'message', id: 'ozdd-u1', timestamp: '2026-12-08T00:00:01.000Z', message: { role: 'user', content: [{ type: 'text', text: marker }] } },
        { type: 'message', id: 'ozdd-r1', timestamp: '2026-12-08T00:00:02.000Z', message: { role: 'toolResult', toolCallId: 'c1', toolName: 'bash', content: [{ type: 'text', text: `${marker}\n${'x'.repeat(4000)}` }] } },
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
    const route = encodeURIComponent(bridge.route(id));
    const reads = ['messages?limit=10', 'messages?limit=10&view=client', 'messages?limit=10&view=client&outputCap=1',
        'stats', `search?q=${marker}`, 'related', 'lineage', 'file?path=x.txt', 'diff'];
    const read = async (suffix, token) => {
        const response = await fetch(`${base}/api/sessions/${route}/${suffix}`, token ? { headers: { 'X-Pi-Dish-Private-Unlock': token } } : {});
        return { status: response.status, text: await response.text() };
    };
    const as = (token) => token ? { headers: { 'X-Pi-Dish-Private-Unlock': token } } : {};
    const ids = async (pathAndQuery, key, token) => (0, test_types_js_1.records)(responseObject(await (await fetch(`${base}${pathAndQuery}`, as(token))).json())[key]).map(session => session.id);
    const childId = 'omp-ozdd-http-child';
    const childFile = path.join(file.slice(0, -'.jsonl'.length), 'Worker.jsonl');
    fs.mkdirSync(path.dirname(childFile), { recursive: true });
    fs.writeFileSync(childFile, [
        { type: 'session', version: 3, id: childId, cwd: ompCwd },
        { type: 'message', id: 'ozdd-c1', parentId: null, message: { role: 'user', content: [{ type: 'text', text: marker }] } },
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
    try {
        await withTzroPin(async (unlockQuery) => {
            const token = (0, test_types_js_1.present)(new URLSearchParams(unlockQuery).get('privateUnlock'));
            bridge.register(id, file);
            for (const suffix of reads) {
                assert.deepEqual(await read(suffix), { status: 404, text: JSON.stringify({ error: 'Session not found' }) }, suffix);
            }
            for (const unlock of [undefined, token]) {
                const visible = unlock !== undefined;
                assert.equal((await ids('/api/sessions?active=1', 'active', unlock)).includes(bridge.route(id)), visible, `list, unlocked=${visible}`);
                assert.equal((await ids('/api/sessions?active=1', 'children', unlock)).includes(bridge.route(childId)), visible, `child, unlocked=${visible}`);
                const found = await ids(`/api/search?q=${marker}`, 'results', unlock);
                assert.equal(found.includes(bridge.route(id)) || found.includes(bridge.route(childId)), visible, `search, unlocked=${visible}`);
            }
            for (const suffix of reads.slice(0, 3)) {
                const unlocked = await read(suffix, token);
                assert.equal(unlocked.status, 200, suffix);
                assert.match(unlocked.text, new RegExp(marker), suffix);
            }
            bridge.register(id, `ozdd-relative/${id}.jsonl`);
            for (const suffix of ['messages?limit=10', 'related']) {
                assert.deepEqual(await read(suffix), { status: 404, text: JSON.stringify({ error: 'Session not found' }) }, `relative ${suffix}`);
            }
            for (const unlock of [undefined, token]) {
                const visible = unlock !== undefined;
                assert.equal((await ids('/api/sessions?active=1', 'active', unlock)).includes(bridge.route(id)), visible, `relative list, unlocked=${visible}`);
                const query = encodeURIComponent(`id:${bridge.route(id)}`);
                assert.equal((await ids(`/api/search?q=${query}`, 'results', unlock)).includes(bridge.route(id)), visible, `relative search, unlocked=${visible}`);
            }
        });
    }
    finally {
        fs.rmSync(file.slice(0, -'.jsonl'.length), { recursive: true, force: true });
        fs.rmSync(file, { force: true });
        await bridge.close();
    }
});
test('a claim naming the physical path under a symlinked private root is private (pd-ozdd)', async () => {
    const bridge = await startTzroBridge('linked-root');
    const id = 'omp-ozdd-linked-root';
    const physical = path.join(tmpHome, 'ozdd-physical-state');
    const linked = path.join(tmpHome, 'ozdd-linked-state');
    const physicalRoot = path.join(physical, 'pi-dish', 'private-sessions', 'pi');
    fs.mkdirSync(physicalRoot, { recursive: true });
    fs.symlinkSync(physical, linked);
    const file = path.join(physicalRoot, `2026-12-08T00-00-00-000Z_${id}.jsonl`);
    fs.writeFileSync(file, JSON.stringify({ type: 'session', version: 3, id, cwd: ompCwd }) + '\n'
        + JSON.stringify({ type: 'message', id: 'ozdd-l1', message: { role: 'user', content: [{ type: 'text', text: 'ozdd-linked-secret' }] } }) + '\n');
    const previous = process.env.XDG_STATE_HOME;
    process.env.XDG_STATE_HOME = linked;
    try {
        await withTzroPin(async () => {
            bridge.register(id, file);
            const response = await fetch(`${base}/api/sessions/${encodeURIComponent(bridge.route(id))}/messages?limit=10`);
            assert.deepEqual({ status: response.status, text: await response.text() }, { status: 404, text: JSON.stringify({ error: 'Session not found' }) });
        });
    }
    finally {
        if (previous === undefined)
            delete process.env.XDG_STATE_HOME;
        else
            process.env.XDG_STATE_HOME = previous;
        fs.rmSync(linked, { force: true });
        fs.rmSync(physical, { recursive: true, force: true });
        await bridge.close();
    }
});
test('SSE replays remembered extension UI state to new connections', async () => {
    const BRIDGE_ID = '2026-07-04T13-00-00-eeff0011';
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    fs.mkdirSync(registryDir, { recursive: true });
    const socketPath = path.join(tmpHome, 'dish-bridge-test.sock');
    // Fake bridge: accept the server's socket, say hello, let the test emit
    // events (the real bridge's UI replay to *this* socket is irrelevant here —
    // we're proving the server's own replay to SSE clients).
    const bridgeSocks = [];
    const bridge = net.createServer(sock => {
        bridgeSocks.push(sock);
        sock.write(JSON.stringify({ type: 'hello', turnInProgress: false }) + '\n'
            + JSON.stringify({ type: 'event', event: 'extension_ui_request', data: {
                    method: 'ask', id: 'stale-ask',
                    questions: [{ id: 'old', question: 'Already answered?', options: [{ label: 'Yes' }] }],
                } }) + '\n');
    });
    await new Promise((resolve, reject) => { bridge.once('error', reject); bridge.listen(socketPath, resolve); });
    fs.writeFileSync(path.join(registryDir, `${BRIDGE_ID}.json`), JSON.stringify({
        sessionId: BRIDGE_ID, socketPath, pid: process.pid, cwd: '/home/user/proj', sessionFile: SESSION_FILE,
    }));
    // The registry scan is memoized (~500ms); wait out the TTL so the stream
    // route sees the fresh entry.
    await new Promise(resolve => setTimeout(resolve, 600));
    const emit = (event, data) => {
        for (const socket of bridgeSocks)
            socket.write(JSON.stringify({ type: 'event', event, data }) + '\n');
    };
    try {
        // Compression middleware must not buffer event-stream chunks. Asking for
        // gzip still yields an identity-encoded stream.
        const streamHeaders = await fetch(`${base}/api/sessions/${BRIDGE_ID}/stream`, {
            headers: { 'Accept-Encoding': 'gzip' },
        });
        assert.equal(streamHeaders.headers.get('content-encoding'), null);
        assert.equal(streamHeaders.headers.get('x-accel-buffering'), 'no');
        await streamHeaders.body?.cancel();
        // First client: receives live emissions (and causes the server to connect).
        const s1 = sseReader(`${base}/api/sessions/${BRIDGE_ID}/stream`);
        await s1.waitFor((e) => eventName(e) === 'init');
        assert.equal(s1.events.some((e) => eventData(e).id === 'stale-ask'), false, 'idle ask replay is discarded before the first SSE subscriber attaches');
        emit('turn_start', {});
        emit('extension_ui_request', { method: 'setWidget', widgetKey: 'procs', widgetLines: ['one', 'two'] });
        emit('extension_ui_request', { method: 'confirm', id: 'dlg1', title: 'Deploy?' });
        emit('extension_ui_request', {
            method: 'ask', id: 'ask1',
            questions: [{ id: 'release', question: 'Which release?', options: [{ label: 'Stable' }] }],
        });
        emit('tool_execution_start', {
            toolCallId: 'replay-tool', toolName: 'Bash', args: { command: 'sleep 12' }, startedAt: 123,
        });
        emit('tool_execution_update', {
            toolCallId: 'replay-tool', partialResult: { content: [{ type: 'text', text: 'still running' }] },
        });
        emit('message_end', { message: {
                role: 'custom', customType: 'interrupted-thinking',
                content: 'private interrupted reasoning', display: false, timestamp: 124,
            } });
        emit('message_end', { message: {
                role: 'custom', customType: 'private-host-state',
                content: 'private host state', display: false, timestamp: 125,
            } });
        emit('message_end', { message: {
                role: 'custom', customType: 'visible-sentinel',
                content: 'visible custom notice', display: true, timestamp: 126,
            } });
        await s1.waitFor((e) => eventName(e) === 'extension_ui_request' && eventData(e).method === 'confirm');
        await s1.waitFor((e) => eventName(e) === 'extension_ui_request' && eventData(e).method === 'ask');
        await s1.waitFor((e) => eventName(e) === 'tool_execution_update' && eventData(e).toolCallId === 'replay-tool');
        const interrupted = await s1.waitFor((e) => eventName(e) === 'message_end' && (0, test_types_js_1.record)(eventData(e).message).customType === 'interrupted-thinking');
        assert.deepEqual((0, test_types_js_1.record)(eventData(interrupted).message).content, [], 'hidden interrupted reasoning is projected to a marker');
        await s1.waitFor((e) => eventName(e) === 'message_end' && (0, test_types_js_1.record)(eventData(e).message).customType === 'visible-sentinel');
        assert.equal(s1.events.some((e) => eventName(e) === 'message_end' && (0, test_types_js_1.record)(eventData(e).message).customType === 'private-host-state'), false, 'other hidden custom messages are explicitly skipped');
        s1.close();
        // Second client connects with the bridge silent: the remembered widget
        // and dialog plus the in-flight tool's start/latest update are replayed.
        const s2 = sseReader(`${base}/api/sessions/${BRIDGE_ID}/stream`);
        const replayStart = await s2.waitFor((e) => eventName(e) === 'tool_execution_start' && eventData(e).toolCallId === 'replay-tool');
        const replayUpdate = await s2.waitFor((e) => eventName(e) === 'tool_execution_update' && eventData(e).toolCallId === 'replay-tool');
        assert.deepEqual(eventData(replayStart), {
            toolCallId: 'replay-tool', toolName: 'Bash', args: { command: 'sleep 12' }, startedAt: 123,
        });
        const partialResult = (0, test_types_js_1.record)(eventData(replayUpdate).partialResult);
        assert.equal(text((0, test_types_js_1.records)(partialResult.content)[0]?.text), 'still running');
        assert.ok(s2.events.findIndex((e) => eventName(e) === 'init') <
            s2.events.findIndex((e) => eventName(e) === 'tool_execution_start'), 'tool replay follows init');
        const widget = await s2.waitFor((e) => eventName(e) === 'extension_ui_request' && eventData(e).method === 'setWidget');
        assert.deepEqual(eventData(widget).widgetLines, ['one', 'two']);
        assert.equal(eventData(widget).widgetKey, 'procs');
        await s2.waitFor((e) => eventName(e) === 'extension_ui_request' && eventData(e).id === 'dlg1');
        const ask = await s2.waitFor((e) => eventName(e) === 'extension_ui_request' && eventData(e).id === 'ask1');
        assert.equal((0, test_types_js_1.record)((0, test_types_js_1.records)(eventData(ask).questions)[0]).question, 'Which release?');
        // Clearing the widget and resolving the dialog empties the replay set.
        // Wait for both on the open connection so the server has seen them.
        emit('tool_execution_end', {
            toolCallId: 'replay-tool', toolName: 'Bash', args: { command: 'sleep 12' },
            result: { content: [{ type: 'text', text: 'done' }] }, isError: false,
        });
        emit('extension_ui_request', { method: 'setWidget', widgetKey: 'procs', widgetLines: [] });
        emit('extension_ui_resolved', { id: 'dlg1' });
        emit('turn_end', {});
        await s2.waitFor((e) => eventName(e) === 'tool_execution_end' && eventData(e).toolCallId === 'replay-tool');
        await s2.waitFor((e) => eventName(e) === 'extension_ui_resolved' && eventData(e).id === 'ask1');
        s2.close();
        // Third client: nothing replayed. The sentinel notify proves we waited
        // long enough for a replay to have arrived if there were one.
        const s3 = sseReader(`${base}/api/sessions/${BRIDGE_ID}/stream`);
        await s3.waitFor((e) => eventName(e) === 'init');
        emit('extension_ui_request', { method: 'notify', message: 'sentinel' });
        await s3.waitFor((e) => eventName(e) === 'extension_ui_request' && eventData(e).method === 'notify');
        const extEvents = (0, test_types_js_1.records)(s3.events).filter((e) => eventName(e) === 'extension_ui_request');
        assert.equal(extEvents.length, 1, 'cleared widget / resolved dialog must not be replayed');
        assert.equal((0, test_types_js_1.records)(s3.events).some(e => text(e.event).startsWith('tool_execution_')), false, 'completed tools are absent from later reconnect snapshots');
        s3.close();
    }
    finally {
        fs.rmSync(path.join(registryDir, `${BRIDGE_ID}.json`), { force: true });
        for (const socket of bridgeSocks)
            socket.destroy();
        await new Promise((resolve, reject) => bridge.close(error => error ? reject(error) : resolve()));
    }
});
test('/reload maps a run_command socket teardown to success (old-bridge race)', async () => {
    const BRIDGE_ID = '2026-07-19T10-00-00-re10ad01';
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    fs.mkdirSync(registryDir, { recursive: true });
    const socketPath = path.join(tmpHome, 'dish-reload-test.sock');
    // A bridge that fires its reload before the response frame flushes looks
    // like this from the server: the run_command request goes out, the socket
    // dies. That must read as "reload started", not an error.
    const bridge = net.createServer((sock) => {
        sock.write(JSON.stringify({ type: 'hello', turnInProgress: false }) + '\n');
        sock.on('data', () => sock.destroy());
        sock.on('error', () => { });
    });
    await new Promise((resolve, reject) => { bridge.once('error', reject); bridge.listen(socketPath, resolve); });
    fs.writeFileSync(path.join(registryDir, `${BRIDGE_ID}.json`), JSON.stringify({
        sessionId: BRIDGE_ID, socketPath, pid: process.pid, cwd: '/home/user/proj', sessionFile: SESSION_FILE,
    }));
    await new Promise(resolve => setTimeout(resolve, 600)); // registry memo TTL
    try {
        const { status, body } = await post(`/api/sessions/${BRIDGE_ID}/command`, { message: '/reload' });
        assert.equal(status, 200, JSON.stringify(body));
        assert.match(text(body.info), /reload/i);
    }
    finally {
        fs.rmSync(path.join(registryDir, `${BRIDGE_ID}.json`), { force: true });
        await new Promise((resolve, reject) => bridge.close(error => error ? reject(error) : resolve()));
    }
});
test('GET /api/config reports terminal disabled without PI_DISH_TERMINAL=1', async () => {
    const { status, body } = await get('/api/config');
    assert.equal(status, 200);
    assert.equal(body.terminal, false);
});
test('shell documents, styles and scripts are never stored by caches', async () => {
    for (const requestPath of ['/', '/index.html', '/style.css', '/app.js', '/browser.js', '/sw.js']) {
        const response = await rawGet(requestPath);
        assert.equal(response.status, 200, requestPath);
        assert.equal(response.headers['cache-control'], 'no-store', `${requestPath} must stay out of caches`);
    }
    // Query versions do not change the mutable path during a rollout.
    const versioned = await rawGet('/app.js?v=0123456789abcdef');
    assert.equal(versioned.status, 200);
    assert.equal(versioned.headers['cache-control'], 'no-store');
});
test('startup omits feature assets and compresses large static text', async () => {
    const html = await (await fetch(base + '/')).text();
    assert.doesNotMatch(html, /<(?:script|link)\b[^>]*vendor\/xterm(?:-addon-fit)?\.(?:js|css)/i, 'terminal assets must not be eagerly loaded by the initial document');
    assert.doesNotMatch(html, /<(?:script|link)\b[^>]*vendor\/(?:highlight\.js|hljs-theme\.min\.css)/i, 'syntax-highlighting assets must not be eagerly loaded by the initial document');
    assert.doesNotMatch(html, /<(?:script|link)\b[^>]*vendor\/katex\.min\.(?:js|css)/i, 'math-rendering assets must not be eagerly loaded by the initial document');
    const identity = await rawGet('/app.js', { 'Accept-Encoding': 'identity' });
    const gzip = await rawGet('/app.js', { 'Accept-Encoding': 'gzip' });
    assert.equal(gzip.headers['content-encoding'], 'gzip');
    assert.match(gzip.headers.vary || '', /Accept-Encoding/i);
    assert.deepEqual(zlib.gunzipSync(gzip.body), identity.body);
    assert.ok(gzip.body.length < identity.body.length * 0.5, `expected at least 50% savings (${identity.body.length} -> ${gzip.body.length})`);
});
test('verified-hash static assets get immutable caching, HTML/SW never immutable, and br/gzip/identity/HEAD/Range work cleanly', async () => {
    const rawReq = (method, requestPath, headers = {}) => new Promise((resolve, reject) => {
        const req = http.request(base + requestPath, { method, headers }, res => {
            const chunks = [];
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
        });
        req.on('error', reject);
        req.end();
    });
    const html = await (await fetch(base + '/')).text();
    const css = await (await fetch(base + '/style.css')).text();
    const extractUrl = (src, pattern, label) => {
        const m = pattern.exec(src);
        assert.ok(m && m[1], `expected versioned URL for ${label}`);
        return '/' + m[1];
    };
    // Every shell script/style, lazy vendor, and Nerd Font URL carries a verified hash -> immutable.
    const versionedUrls = [
        extractUrl(html, /src="(app\.js\?v=[0-9a-f]{16})"/, 'app.js'),
        extractUrl(html, /href="(style\.css\?v=[0-9a-f]{16})"/, 'style.css'),
        extractUrl(html, /src="(theme-prepaint\.js\?v=[0-9a-f]{16})"/, 'theme-prepaint.js'),
        extractUrl(html, /src="(vendor\/marked\.min\.js\?v=[0-9a-f]{16})"/, 'marked.min.js'),
        extractUrl(html, /name="pi-dish-asset-highlight" content="(vendor\/highlight\.js\?v=[0-9a-f]{16})"/, 'highlight.js'),
        extractUrl(html, /name="pi-dish-asset-mermaid" content="(vendor\/mermaid\.min\.js\?v=[0-9a-f]{16})"/, 'mermaid.min.js'),
        extractUrl(html, /name="pi-dish-asset-three-gltf" content="(vendor\/three-gltf\.js\?v=[0-9a-f]{16})"/, 'three-gltf.js'),
        extractUrl(css, /url\('(vendor\/nerd-symbols\.woff2\?v=[0-9a-f]{16})'\)/, 'nerd-symbols.woff2'),
    ];
    for (const url of versionedUrls) {
        const res = await rawReq('GET', url, { 'Accept-Encoding': 'br, gzip' });
        assert.equal(res.status, 200, url);
        assert.equal(res.headers['cache-control'], 'public, max-age=31536000, immutable', `${url} should be immutable`);
    }
    // HTML and sw.js NEVER get immutable even when requested with their exact current SHA-256 prefix.
    const indexHash = (0, static_assets_js_1.sha16Of)(fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html')));
    const swHash = (0, static_assets_js_1.sha16Of)(fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js')));
    for (const neverImmutable of [`/?v=${indexHash}`, `/index.html?v=${indexHash}`, `/sw.js?v=${swHash}`]) {
        const res = await rawReq('GET', neverImmutable, { 'Accept-Encoding': 'br, gzip' });
        assert.equal(res.status, 200, neverImmutable);
        assert.equal(res.headers['cache-control'], 'no-store', `${neverImmutable} must stay no-store`);
    }
    // Missing, mismatched, malformed, or duplicate ?v= fails closed to no-store and still serves current bytes (never 404).
    const appUrl = versionedUrls[0];
    const identity = await rawReq('GET', appUrl, { 'Accept-Encoding': 'identity' });
    assert.equal(identity.status, 200);
    assert.equal(identity.headers['content-encoding'], undefined);
    assert.match(identity.headers.vary || '', /Accept-Encoding/i);
    assert.equal(identity.headers['cache-control'], 'public, max-age=31536000, immutable');
    const appHash = appUrl.split('?v=')[1];
    for (const badUrl of ['/app.js', '/app.js?v=0000000000000000', '/app.js?v=nothex', `/app.js?v=${appHash}&v=${appHash}`, '/vendor/nerd-symbols.woff2?v=0000000000000000']) {
        const res = await rawReq('GET', badUrl, { 'Accept-Encoding': 'identity' });
        assert.equal(res.status, 200, badUrl);
        assert.equal(res.headers['cache-control'], 'no-store', `${badUrl} must fail closed to no-store`);
        if (badUrl.startsWith('/app.js'))
            assert.deepEqual(res.body, identity.body, `${badUrl} still serves current bytes`);
    }
    // Compression negotiation: br, gzip (including br;q=0), identity (br;q=0, gzip;q=0), distinct ETags, 304, HEAD, Range.
    const br = await rawReq('GET', appUrl, { 'Accept-Encoding': 'gzip, deflate, br' });
    assert.equal(br.status, 200);
    assert.equal(br.headers['content-encoding'], 'br');
    assert.match(br.headers.vary || '', /Accept-Encoding/i);
    assert.equal(Number(br.headers['content-length']), br.body.length);
    assert.deepEqual(zlib.brotliDecompressSync(br.body), identity.body);
    assert.ok(br.body.length < identity.body.length * 0.35, `expected strong br compression (${identity.body.length} -> ${br.body.length})`);
    const gz = await rawReq('GET', appUrl, { 'Accept-Encoding': 'br;q=0, gzip' });
    assert.equal(gz.status, 200);
    assert.equal(gz.headers['content-encoding'], 'gzip');
    assert.match(gz.headers.vary || '', /Accept-Encoding/i);
    assert.equal(Number(gz.headers['content-length']), gz.body.length);
    assert.deepEqual(zlib.gunzipSync(gz.body), identity.body);
    assert.notEqual(br.headers.etag, gz.headers.etag, 'br and gzip must carry distinct ETags');
    assert.notEqual(br.headers.etag, identity.headers.etag, 'br and identity must carry distinct ETags');
    assert.notEqual(gz.headers.etag, identity.headers.etag, 'gzip and identity must carry distinct ETags');
    const noEnc = await rawReq('GET', appUrl, { 'Accept-Encoding': 'br;q=0, gzip;q=0' });
    assert.equal(noEnc.status, 200);
    assert.equal(noEnc.headers['content-encoding'], undefined);
    assert.deepEqual(noEnc.body, identity.body);
    // If-None-Match 304 matches only the same encoding's ETag.
    const notModified = await rawReq('GET', appUrl, { 'Accept-Encoding': 'br', 'If-None-Match': String(br.headers.etag) });
    assert.equal(notModified.status, 304);
    assert.equal(notModified.body.length, 0);
    assert.match(notModified.headers.vary || '', /Accept-Encoding/i);
    const wrongEtag = await rawReq('GET', appUrl, { 'Accept-Encoding': 'br', 'If-None-Match': String(gz.headers.etag) });
    assert.equal(wrongEtag.status, 200);
    assert.equal(wrongEtag.headers['content-encoding'], 'br');
    // HEAD matches GET headers & encoded Content-Length with empty body.
    const headBr = await rawReq('HEAD', appUrl, { 'Accept-Encoding': 'br' });
    assert.equal(headBr.status, 200);
    assert.equal(headBr.headers['content-encoding'], 'br');
    assert.equal(headBr.headers['content-length'], br.headers['content-length']);
    assert.equal(headBr.headers.etag, br.headers.etag);
    assert.equal(headBr.headers['cache-control'], 'public, max-age=31536000, immutable');
    assert.match(headBr.headers.vary || '', /Accept-Encoding/i);
    assert.equal(headBr.body.length, 0);
    // Range falls back to express.static (never immutable) and serves exact uncompressed byte slice (206).
    const ranged = await rawReq('GET', appUrl, { 'Accept-Encoding': 'br, gzip', Range: 'bytes=0-63' });
    assert.equal(ranged.status, 206);
    assert.equal(ranged.headers['content-encoding'], undefined);
    assert.equal(ranged.headers['content-range'], `bytes 0-63/${identity.body.length}`);
    assert.equal(Number(ranged.headers['content-length']), 64);
    assert.equal(ranged.headers['cache-control'], 'no-store', 'Range fallback must never grant immutable');
    assert.match(ranged.headers.vary || '', /Accept-Encoding/i);
    assert.deepEqual(ranged.body, identity.body.subarray(0, 64));
    // Unsatisfiable Range (416), failed If-Match (412), and versioned static misses (404) must return no-store and no asset ETag.
    for (const errUrl of [appUrl, '/vendor/nerd-symbols.woff2']) {
        const r416 = await rawReq('GET', errUrl, { 'Accept-Encoding': 'br, gzip', Range: 'bytes=99999999-99999999' });
        assert.equal(r416.status, 416, errUrl);
        assert.equal(r416.headers['cache-control'], 'no-store', `416 error must be no-store for ${errUrl}`);
        assert.equal(r416.headers.etag, undefined, `416 error must carry no asset ETag for ${errUrl}`);
    }
    const r404 = await rawReq('GET', '/missing.js?v=0123456789abcdef', { 'Accept-Encoding': 'br, gzip' });
    assert.equal(r404.status, 404);
    assert.equal(r404.headers['cache-control'], 'no-store', 'versioned static 404 miss must be no-store');
    assert.equal(r404.headers.etag, undefined, '404 miss must carry no ETag');
    for (const ae of ['br, gzip', 'identity']) {
        const r412 = await rawReq('GET', appUrl, { 'Accept-Encoding': ae, 'If-Match': '"nonexistent-etag"' });
        assert.equal(r412.status, 412, `If-Match failure must return 412 for Accept-Encoding: ${ae}`);
        assert.equal(r412.headers['cache-control'], 'no-store', `412 error must be no-store for ${ae}`);
        assert.equal(r412.headers.etag, undefined, `412 error must carry no asset ETag for ${ae}`);
    }
    // Deflate-only Accept-Encoding resolves identically to identity for both GET and HEAD.
    const getDeflate = await rawReq('GET', appUrl, { 'Accept-Encoding': 'deflate' });
    const headDeflate = await rawReq('HEAD', appUrl, { 'Accept-Encoding': 'deflate' });
    assert.equal(getDeflate.status, 200);
    assert.equal(headDeflate.status, 200);
    assert.equal(getDeflate.headers['content-encoding'], undefined);
    assert.equal(headDeflate.headers['content-encoding'], undefined);
    assert.equal(Number(getDeflate.headers['content-length']), identity.body.length);
    assert.equal(headDeflate.headers['content-length'], getDeflate.headers['content-length']);
    assert.equal(headDeflate.headers.etag, getDeflate.headers.etag);
    assert.deepEqual(getDeflate.body, identity.body);
    // Duplicate ?v= past Express's 1000-param truncation limit still fails closed to no-store.
    const junk = Array.from({ length: 1005 }, (_, i) => `k${i}=1`).join('&');
    const dupPastLimit = await rawReq('GET', `/app.js?v=${appHash}&${junk}&v=0000000000000000`, { 'Accept-Encoding': 'identity' });
    assert.equal(dupPastLimit.status, 200);
    assert.equal(dupPastLimit.headers['cache-control'], 'no-store', 'duplicate v past 1000 params must fail closed');
    // Already-compressed types (woff2, png) are never compressed.
    const fontUrl = versionedUrls[versionedUrls.length - 1];
    const fontRes = await rawReq('GET', fontUrl, { 'Accept-Encoding': 'br, gzip' });
    assert.equal(fontRes.status, 200);
    assert.equal(fontRes.headers['content-encoding'], undefined, 'woff2 must not be compressed');
    const pngRes = await rawReq('GET', '/icon-192.png', { 'Accept-Encoding': 'br, gzip' });
    assert.equal(pngRes.status, 200);
    assert.equal(pngRes.headers['content-encoding'], undefined, 'png must not be compressed');
});
test('static asset cache invalidates immediately on file rewrite, atomic replace, mid-read swap, dotfiles, and concurrency cap', async () => {
    assert.equal((0, static_assets_js_1.negotiateStaticEncoding)('br, gzip'), 'br');
    assert.equal((0, static_assets_js_1.negotiateStaticEncoding)('br;q=0, gzip'), 'gzip');
    assert.equal((0, static_assets_js_1.negotiateStaticEncoding)('br;q=0.5, gzip;q=1'), 'gzip');
    assert.equal((0, static_assets_js_1.negotiateStaticEncoding)('identity;q=1, gzip;q=0.5'), null);
    assert.equal((0, static_assets_js_1.negotiateStaticEncoding)('br;q=0, gzip;q=0'), null);
    assert.equal((0, static_assets_js_1.negotiateStaticEncoding)('deflate'), null);
    assert.equal((0, static_assets_js_1.negotiateStaticEncoding)('*'), 'br');
    assert.equal((0, static_assets_js_1.negotiateStaticEncoding)('*;q=0'), null);
    assert.deepEqual((0, static_assets_js_1.parseRawVersionParam)('/app.js'), { present: false, value: null });
    assert.deepEqual((0, static_assets_js_1.parseRawVersionParam)('/app.js?v=0123456789abcdef'), { present: true, value: '0123456789abcdef' });
    assert.deepEqual((0, static_assets_js_1.parseRawVersionParam)('/app.js?v=0123456789abcdef&%76=other'), { present: true, value: null });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-static-mut-'));
    let beforeReadHook = null;
    const miniApp = express();
    const staticAssets = (0, static_assets_js_1.createStaticAssetMiddleware)(dir, {
        maxConcurrentCompressions: 2,
        beforeRead(filePath) { beforeReadHook?.(filePath); },
    });
    miniApp.use(staticAssets.serve);
    miniApp.use(staticAssets.fallbackErrorGuard);
    miniApp.use(express.static(dir, { dotfiles: 'ignore', setHeaders: staticAssets.fallbackSetHeaders }));
    const miniServer = await new Promise(resolve => {
        const srv = miniApp.listen(0, '127.0.0.1', () => resolve(srv));
    });
    const addr = miniServer.address();
    assert.ok(addr && typeof addr === 'object');
    const fetchMini = (requestPath, headers = {}) => new Promise((resolve, reject) => {
        const req = http.get(`http://127.0.0.1:${addr.port}${requestPath}`, { headers }, res => {
            const chunks = [];
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
        });
        req.on('error', reject);
    });
    try {
        // Dotfiles and files inside hidden/encoded-dot directories must never be served (404 + no-store).
        const hiddenFile = path.join(dir, '.secret.js');
        const hiddenContent = Buffer.from('export const secret = 1;\n'.repeat(80));
        fs.writeFileSync(hiddenFile, hiddenContent);
        const hiddenRes = await fetchMini(`/.secret.js?v=${(0, static_assets_js_1.sha16Of)(hiddenContent)}`, { 'Accept-Encoding': 'br' });
        assert.equal(hiddenRes.status, 404, 'dotfiles must not be served');
        assert.equal(hiddenRes.headers['cache-control'], 'no-store');
        fs.mkdirSync(path.join(dir, '.hidden'), { recursive: true });
        fs.writeFileSync(path.join(dir, '.hidden', 'a.js'), hiddenContent);
        fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
        fs.writeFileSync(path.join(dir, '.git', 'config'), '[core]\n');
        for (const dotPath of ['/.hidden/a.js', '/%2ehidden/a.js', '/%2egit/config']) {
            const dotRes = await fetchMini(dotPath, { 'Accept-Encoding': 'br' });
            assert.equal(dotRes.status, 404, `${dotPath} inside hidden directory must 404`);
            assert.equal(dotRes.headers['cache-control'], 'no-store', `${dotPath} 404 must be no-store`);
        }
        const file = path.join(dir, 'bundle.js');
        const v1 = Buffer.from(`console.log("version-1");\n${'/* pad */\n'.repeat(150)}`);
        const h1 = (0, static_assets_js_1.sha16Of)(v1);
        fs.writeFileSync(file, v1);
        const r1 = await fetchMini(`/bundle.js?v=${h1}`, { 'Accept-Encoding': 'br' });
        assert.equal(r1.status, 200);
        assert.equal(r1.headers['cache-control'], 'public, max-age=31536000, immutable');
        assert.equal(r1.headers['content-encoding'], 'br');
        assert.deepEqual(zlib.brotliDecompressSync(r1.body), v1);
        // Same-size file swapped AFTER statPublicFile cache hit, right before async snapshot read:
        // must hash the ACTUAL bytes read and NEVER grant immutable on mismatching bytes (for both identity and br/gzip).
        const swapped = Buffer.from(`console.log("swapped-x");\n${'/* pad */\n'.repeat(150)}`);
        assert.equal(swapped.length, v1.length);
        const hSwapped = (0, static_assets_js_1.sha16Of)(swapped);
        beforeReadHook = (fp) => {
            if (fp === file) {
                beforeReadHook = null;
                fs.writeFileSync(file, swapped);
            }
        };
        const rMidSwap = await fetchMini(`/bundle.js?v=${h1}`, { 'Accept-Encoding': 'identity' });
        assert.equal(rMidSwap.status, 200);
        assert.deepEqual(rMidSwap.body, swapped, 'must serve the bytes actually read');
        assert.equal(rMidSwap.headers['cache-control'], 'no-store', 'file swapped before read must NEVER receive immutable under old hash');
        assert.equal(rMidSwap.headers.etag, `W/"${hSwapped}-id"`, 'ETag must match the bytes actually served');
        // Same mid-read swap guard for .woff2 (non-compressed hashable font).
        const fontFile = path.join(dir, 'glyphs.woff2');
        const fontV1 = Buffer.from('wOF2-glyphs-v1-' + 'a'.repeat(2000));
        const fontV2 = Buffer.from('wOF2-glyphs-v2-' + 'b'.repeat(2000));
        const fontH1 = (0, static_assets_js_1.sha16Of)(fontV1);
        fs.writeFileSync(fontFile, fontV1);
        const fontFirst = await fetchMini(`/glyphs.woff2?v=${fontH1}`, { 'Accept-Encoding': 'br' });
        assert.equal(fontFirst.headers['cache-control'], 'public, max-age=31536000, immutable');
        assert.equal(fontFirst.headers['content-encoding'], undefined);
        beforeReadHook = (fp) => {
            if (fp === fontFile) {
                beforeReadHook = null;
                fs.writeFileSync(fontFile, fontV2);
            }
        };
        const fontSwap = await fetchMini(`/glyphs.woff2?v=${fontH1}`, { 'Accept-Encoding': 'br' });
        assert.equal(fontSwap.status, 200);
        assert.deepEqual(fontSwap.body, fontV2);
        assert.equal(fontSwap.headers['cache-control'], 'no-store', 'swapped woff2 must NEVER receive immutable under old hash');
        // 1. In-place rewrite (different content + size): old hash -> no-store + new bytes; new hash -> immutable + new bytes.
        const v2 = Buffer.from(`console.log("version-2-rewritten");\n${'/* updated */\n'.repeat(160)}`);
        const h2 = (0, static_assets_js_1.sha16Of)(v2);
        fs.writeFileSync(file, v2);
        const rOld = await fetchMini(`/bundle.js?v=${h1}`, { 'Accept-Encoding': 'br' });
        assert.equal(rOld.status, 200);
        assert.equal(rOld.headers['cache-control'], 'no-store', 'stale hash after rewrite must fail closed to no-store');
        assert.deepEqual(zlib.brotliDecompressSync(rOld.body), v2, 'stale hash must receive fresh disk bytes, never old cached br');
        const r2 = await fetchMini(`/bundle.js?v=${h2}`, { 'Accept-Encoding': 'br' });
        assert.equal(r2.status, 200);
        assert.equal(r2.headers['cache-control'], 'public, max-age=31536000, immutable');
        assert.notEqual(r2.headers.etag, r1.headers.etag);
        assert.deepEqual(zlib.brotliDecompressSync(r2.body), v2);
        // 2. Atomic replace with IDENTICAL byte length (simulating git pull / deploy replacing inode immediately).
        const v3 = Buffer.from(`console.log("version-3-samesizes");\n${'/* updated */\n'.repeat(160)}`);
        assert.equal(v3.length, v2.length);
        const h3 = (0, static_assets_js_1.sha16Of)(v3);
        const staging = path.join(dir, 'bundle.js.tmp');
        fs.writeFileSync(staging, v3);
        fs.renameSync(staging, file);
        const rStale2 = await fetchMini(`/bundle.js?v=${h2}`, { 'Accept-Encoding': 'br' });
        assert.equal(rStale2.status, 200);
        assert.equal(rStale2.headers['cache-control'], 'no-store');
        assert.deepEqual(zlib.brotliDecompressSync(rStale2.body), v3);
        const r3 = await fetchMini(`/bundle.js?v=${h3}`, { 'Accept-Encoding': 'br' });
        assert.equal(r3.status, 200);
        assert.equal(r3.headers['cache-control'], 'public, max-age=31536000, immutable');
        assert.deepEqual(zlib.brotliDecompressSync(r3.body), v3);
        // 3. Concurrency cap (maxConcurrentCompressions=2) queues 4 distinct cold files cleanly.
        const coldFiles = [0, 1, 2, 3].map(i => {
            const content = Buffer.from(`export const chunk${i} = "${`seg${i}-`.repeat(500)}";\n`);
            const name = `cold-${i}.js`;
            fs.writeFileSync(path.join(dir, name), content);
            return { name, content, hash: (0, static_assets_js_1.sha16Of)(content) };
        });
        const coldReplies = await Promise.all(coldFiles.map(f => fetchMini(`/${f.name}?v=${f.hash}`, { 'Accept-Encoding': 'br' })));
        coldReplies.forEach((reply, i) => {
            assert.equal(reply.status, 200);
            assert.equal(reply.headers['content-encoding'], 'br');
            assert.equal(reply.headers['cache-control'], 'public, max-age=31536000, immutable');
            assert.deepEqual(zlib.brotliDecompressSync(reply.body), coldFiles[i].content);
        });
        // 4. Deleted file must return 404, never stale cached buffer.
        fs.rmSync(file);
        const rGone = await fetchMini(`/bundle.js?v=${h3}`, { 'Accept-Encoding': 'br' });
        assert.equal(rGone.status, 404);
    }
    finally {
        await new Promise(resolve => miniServer.close(() => resolve()));
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
test('GET /api/skills discovers the fixture skill with mined usage rollups', async () => {
    const { status, body } = await get('/api/skills');
    assert.equal(status, 200);
    assert.equal(body.precision, 'estimate');
    assert.ok(Number((0, test_types_js_1.record)(body.summary).discovered) >= 1);
    const demo = (0, test_types_js_1.present)((0, test_types_js_1.records)(body.skills).find(skill => skill.name === 'demo'));
    assert.ok(demo, 'demo skill discovered via pi\'s loader');
    assert.equal(demo.skill, SKILL_MD, 'identity is the absolute SKILL.md path');
    assert.equal(demo.source, 'global');
    assert.equal(demo.advertised, true);
    assert.ok(Number(demo.bodyTokensEst) > 0);
    assert.ok(Number(demo.catalogTokensEst) > 0);
    // Mined activations: one explicit + one read + one targeted grep.
    const usage = (0, test_types_js_1.record)(demo.usage), kindSplit = (0, test_types_js_1.record)(usage.kindSplit);
    assert.equal(kindSplit.read, 1);
    assert.equal(kindSplit.explicit, 1);
    assert.equal(kindSplit.targeted, 1);
    assert.equal(usage.total, 3);
    assert.equal(Array.isArray(usage.weeks12) ? usage.weeks12.length : 0, 12);
    assert.ok(Number(usage.lastUsedTs) > 0);
    assert.ok(body.refine, 'refine config present');
});
test('disable-model-invocation skills would be manual with zero advertised cost', async () => {
    // The fixture skill is advertised; assert the invariant the endpoint encodes:
    // advertised catalog tokens come only from non-manual skills.
    const { body } = await get('/api/skills');
    const skills = (0, test_types_js_1.records)(body.skills);
    const advertisedTokens = skills.filter(skill => skill.advertised).reduce((total, skill) => total + Number(skill.catalogTokensEst), 0);
    const manualTokens = skills.filter(skill => !skill.advertised).reduce((total, skill) => total + Number(skill.catalogTokensEst), 0);
    assert.equal(manualTokens, 0, 'manual-only skills add zero advertised cost');
    assert.ok(advertisedTokens > 0);
});
test('GET /api/skills/activations streams NDJSON and honors filters', async () => {
    const url = '/api/skills/activations?skill=' + encodeURIComponent(SKILL_MD);
    const res = await fetch(base + url);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /application\/x-ndjson/);
    const lines = (await res.text()).trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
    assert.equal(lines.length, 3);
    assert.ok(lines.every(r => r.skill === SKILL_MD));
    const explicit = await fetch(base + url + '&kind=explicit').then(r => r.text());
    const exLines = explicit.trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
    assert.equal(exLines.length, 1);
    assert.equal(exLines[0].kind, 'explicit', 'a /skill: block shows as kind explicit');
    const reads = await fetch(base + url + '&kind=read').then(r => r.text());
    assert.equal(reads.trim().split('\n').filter(Boolean).length, 1);
    const byCwd = await fetch(base + url + '&cwd=' + encodeURIComponent('/nope')).then(r => r.text());
    assert.equal(byCwd.trim(), '', 'cwd filter excludes non-matching records');
    const since = await fetch(base + url + '&since=' + encodeURIComponent('2027-01-01')).then(r => r.text());
    assert.equal(since.trim(), '', 'since filter excludes older records');
});
test('GET /api/skills/coverage maps ranged reads since mtime; targeted are touches', async () => {
    const { status, body } = await get('/api/skills/coverage?skill=' + encodeURIComponent(SKILL_MD));
    assert.equal(status, 200);
    assert.equal(body.skill, SKILL_MD);
    assert.equal(body.numMapped, 1, 'only the ranged read since mtime maps');
    assert.equal(body.targetedTouches, 1, 'the grep is a touch, not a mapped read');
    assert.equal(body.excludedBeforeMtime, 1, 'the pre-mtime explicit invocation is excluded from the map');
    assert.equal(body.flatFullRead, false, 'a partial read is not the flat case');
    assert.ok(Number(body.unreadTokensEst) > 0, 'the unread sections carry an estimate');
    const sections = (0, test_types_js_1.records)(body.sections);
    const cold = sections.filter(section => section.neverRead);
    assert.ok(cold.length >= 2, 'Sections B and C are never read');
    assert.ok(sections.some(section => section.reads === 1), 'the read touches at least one section');
    assert.equal((0, test_types_js_1.record)(body.latest).sessionId, SKILLS_SESSION_ID, 'latest activation deep-links its session');
    assert.equal(Array.isArray(body.weeks26) ? body.weeks26.length : 0, 26);
});
test('GET /api/skills/coverage validates the skill path', async () => {
    assert.equal((await get('/api/skills/coverage')).status, 400);
    assert.equal((await get('/api/skills/coverage?skill=' + encodeURIComponent('/not/a/skill.txt'))).status, 400);
    assert.equal((await get('/api/skills/coverage?skill=' + encodeURIComponent('/nope/SKILL.md'))).status, 404);
});
// =========================================================================
// Session refs (GET /api/sessions/resolve) and agent docs
// =========================================================================
// Two historical fixtures sharing a >=4-char id prefix, plus one whose prefix
// is unique — written here so the ambiguity is explicit rather than an
// accident of the other fixtures' timestamp-shaped names.
const RESOLVE_AMBIGUOUS_A = 'resolvedup-aaaa1111';
const RESOLVE_AMBIGUOUS_B = 'resolvedup-bbbb2222';
const RESOLVE_UNIQUE = 'resolveuniq-cccc3333';
const writeResolveFixture = (id, text) => fs.writeFileSync(path.join(sessionDir, `${id}.jsonl`), [
    { type: 'session', cwd: '/home/user/proj', timestamp: '2026-07-04T15:00:00.000Z' },
    { type: 'message', message: { role: 'user', content: [{ type: 'text', text }], timestamp: '2026-07-04T15:00:01.000Z' } },
].map(e => JSON.stringify(e)).join('\n') + '\n');
// The index backfills asynchronously over a stale corpus, so wait for the
// rows rather than assuming the first list call sees them.
const waitForSessions = async (ids, tries = 60) => {
    for (let i = 0; i < tries; i++) {
        const { body } = await get('/api/sessions');
        const rows = [...(0, test_types_js_1.records)(body.active), ...(0, test_types_js_1.records)(body.previous)];
        const have = new Set(rows.map(session => session.id));
        if (ids.every(id => have.has(id)))
            return;
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error(`sessions never appeared in the list: ${ids.join(', ')}`);
};
test('GET /api/sessions/resolve resolves exact ids and unique prefixes', async () => {
    writeResolveFixture(RESOLVE_UNIQUE, 'unique ref fixture');
    await waitForSessions([SESSION_ID, RESOLVE_UNIQUE]);
    const exact = await get(`/api/sessions/resolve?id=${encodeURIComponent(SESSION_ID)}`);
    assert.equal(exact.status, 200, JSON.stringify(exact.body));
    assert.equal((0, test_types_js_1.record)(exact.body.session).id, SESSION_ID);
    // The literal path must not be captured by a parameterized /:id route.
    assert.notEqual((0, test_types_js_1.record)(exact.body.session).id, 'resolve');
    const prefix = await get('/api/sessions/resolve?id=resolveuniq');
    assert.equal(prefix.status, 200, JSON.stringify(prefix.body));
    const session = (0, test_types_js_1.record)(prefix.body.session);
    assert.equal(session.id, RESOLVE_UNIQUE);
    // Full list-entry shape, with the same withContext treatment /api/sessions gives.
    assert.equal(session.name, 'unique ref fixture');
    assert.equal(session.cwd, '/home/user/proj');
    assert.equal(session.isActive, false);
    assert.equal(typeof session.model, 'string');
    assert.equal(typeof session.contextPercent, 'number');
    assert.equal(typeof session.messageCount, 'number');
    assert.ok('lastActivity' in session && 'sessionKey' in session && 'harnessId' in session);
    // Not merely "a session-ish object": the exact row /api/sessions serves.
    const listed = (0, test_types_js_1.present)((0, test_types_js_1.records)((await get('/api/sessions')).body.previous).find((s) => s.id === RESOLVE_UNIQUE));
    assert.deepEqual(session, listed, 'resolve returns the /api/sessions list entry verbatim');
});
test('GET /api/sessions/resolve reports ambiguous prefixes with candidates', async () => {
    writeResolveFixture(RESOLVE_AMBIGUOUS_A, 'ambiguous ref fixture A');
    writeResolveFixture(RESOLVE_AMBIGUOUS_B, 'ambiguous ref fixture B');
    await waitForSessions([RESOLVE_AMBIGUOUS_A, RESOLVE_AMBIGUOUS_B]);
    const { status, body } = await get('/api/sessions/resolve?id=resolvedup');
    assert.equal(status, 409, JSON.stringify(body));
    assert.match(text(body.error), /ambiguous/);
    const matches = (0, test_types_js_1.records)(body.matches);
    assert.ok(matches.length <= 10, 'candidate list is capped');
    const ids = matches.map(match => match.id);
    assert.ok(ids.includes(RESOLVE_AMBIGUOUS_A) && ids.includes(RESOLVE_AMBIGUOUS_B));
    for (const match of matches) {
        assert.deepEqual(Object.keys(match).sort(), ['cwd', 'id', 'isActive', 'lastActivity', 'name']);
    }
    // An exact id wins outright even when it is also a prefix of others.
    const exactWins = await get(`/api/sessions/resolve?id=${encodeURIComponent(RESOLVE_AMBIGUOUS_A)}`);
    assert.equal(exactWins.status, 200);
    assert.equal((0, test_types_js_1.record)(exactWins.body.session).id, RESOLVE_AMBIGUOUS_A);
});
// An OMP session's route id is base64url of ["omp", nativeId]: ~100 characters
// whose leading ~30 are shared by every OMP session on the host, so a ref has
// to be able to name the native id or its uuid tail instead.
const ALIAS_NATIVE_ID = '2026-09-05T09-07-03-291Z_01a070d2-43fb-7360-aaba-a4ddf8d1deb0';
const ALIAS_ROUTE_ID = encodeSessionKey('omp', (0, test_types_js_1.nativeId)(ALIAS_NATIVE_ID));
test('GET /api/sessions/resolve accepts a native id or uuid tail and answers with a short ref', async () => {
    const file = path.join(tmpHome, '.omp', 'agent', 'sessions', 'project', `${ALIAS_NATIVE_ID}.jsonl`);
    fs.writeFileSync(file, [
        { type: 'session', cwd: ompCwd, timestamp: '2026-09-05T09:07:03.291Z' },
        { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'alias ref fixture' }], timestamp: '2026-09-05T09:07:04.000Z' } },
    ].map(e => JSON.stringify(e)).join('\n') + '\n');
    await waitForSessions([ALIAS_ROUTE_ID]);
    for (const ref of [ALIAS_ROUTE_ID, ALIAS_NATIVE_ID, '01a070d2-43fb-7360-aaba-a4ddf8d1deb0', '01a070d2', '2026-09-05T09-07']) {
        const { status, body } = await get(`/api/sessions/resolve?id=${encodeURIComponent(ref)}`);
        assert.equal(status, 200, `${ref} → ${JSON.stringify(body)}`);
        assert.equal((0, test_types_js_1.record)(body.session).id, ALIAS_ROUTE_ID, ref);
    }
    // The short ref is what a caller should keep — and it resolves back here.
    // A full id already names one session, so it is answered as given.
    assert.equal((await get(`/api/sessions/resolve?id=${encodeURIComponent(ALIAS_ROUTE_ID)}`)).body.ref, ALIAS_ROUTE_ID);
    const { body } = await get(`/api/sessions/resolve?id=${encodeURIComponent(ALIAS_NATIVE_ID)}`);
    const shortRef = text(body.ref);
    assert.ok(shortRef && shortRef.length <= 40, `short ref: ${shortRef}`);
    assert.notEqual(shortRef, ALIAS_ROUTE_ID);
    const viaShort = await get(`/api/sessions/resolve?id=${encodeURIComponent(shortRef)}`);
    assert.equal((0, test_types_js_1.record)(viaShort.body.session).id, ALIAS_ROUTE_ID);
    // A hand-retyped key that drops "-05T" inside the base64 still decodes to a
    // well-formed id, so it must resolve to nothing rather than a near miss.
    const corrupt = ALIAS_ROUTE_ID.replace('LTA1VDA5', 'LTA5');
    assert.notEqual(corrupt, ALIAS_ROUTE_ID);
    assert.equal((await get(`/api/sessions/resolve?id=${encodeURIComponent(corrupt)}`)).status, 404);
});
test('GET /api/host advertises the client capability flags', async () => {
    const { status, body } = await get('/api/host');
    assert.equal(status, 200);
    const capabilities = (0, test_types_js_1.record)(body.capabilities);
    assert.equal(capabilities.refAliases, true);
    assert.equal(capabilities.resolve, true);
    assert.equal(capabilities.docs, true);
});
test('GET /api/sessions/resolve rejects unknown and too-short refs', async () => {
    const unknown = await get('/api/sessions/resolve?id=nosuchsessionprefix');
    assert.equal(unknown.status, 404);
    assert.ok(unknown.body.error);
    const short = await get('/api/sessions/resolve?id=res');
    assert.equal(short.status, 400);
    assert.ok(short.body.error);
    const missing = await get('/api/sessions/resolve');
    assert.equal(missing.status, 400);
    assert.ok(missing.body.error);
});
test('POST /api/sessions/resolve-batch resolves exact, encoded, prefix, ambiguous, and missing ids in one call', async () => {
    writeResolveFixture(RESOLVE_UNIQUE, 'unique ref fixture');
    writeResolveFixture(RESOLVE_AMBIGUOUS_A, 'ambiguous ref A');
    writeResolveFixture(RESOLVE_AMBIGUOUS_B, 'ambiguous ref B');
    const aliasFile = path.join(tmpHome, '.omp', 'agent', 'sessions', 'project', `${ALIAS_NATIVE_ID}.jsonl`);
    if (!fs.existsSync(aliasFile)) {
        fs.writeFileSync(aliasFile, [
            { type: 'session', cwd: ompCwd, timestamp: '2026-09-05T09:07:03.291Z' },
            { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'alias ref fixture' }], timestamp: '2026-09-05T09:07:04.000Z' } },
        ].map(e => JSON.stringify(e)).join('\n') + '\n');
    }
    await waitForSessions([SESSION_ID, RESOLVE_UNIQUE, RESOLVE_AMBIGUOUS_A, RESOLVE_AMBIGUOUS_B, ALIAS_ROUTE_ID]);
    const { status, body } = await post('/api/sessions/resolve-batch', {
        ids: [SESSION_ID, ALIAS_ROUTE_ID, 'resolveuniq', 'resolvedup', 'nosuchsessionprefix', 'bad', SESSION_ID],
    });
    assert.equal(status, 200);
    const results = (0, test_types_js_1.record)(body.results);
    const exact = (0, test_types_js_1.record)(results[SESSION_ID]);
    assert.equal(exact.status, 'ok');
    assert.equal((0, test_types_js_1.record)(exact.session).id, SESSION_ID);
    assert.equal('sessionFile' in (0, test_types_js_1.record)(exact.session), false, 'projects through sessionForClient');
    const encoded = (0, test_types_js_1.record)(results[ALIAS_ROUTE_ID]);
    assert.equal(encoded.status, 'ok');
    assert.equal((0, test_types_js_1.record)(encoded.session).id, ALIAS_ROUTE_ID);
    const prefix = (0, test_types_js_1.record)(results.resolveuniq);
    assert.equal(prefix.status, 'ok');
    assert.equal((0, test_types_js_1.record)(prefix.session).id, RESOLVE_UNIQUE);
    assert.equal((0, test_types_js_1.record)(results.resolvedup).status, 'ambiguous');
    assert.equal((0, test_types_js_1.record)(results.nosuchsessionprefix).status, 'not_found');
    assert.equal('bad' in results, false, 'too-short refs are skipped');
    const invalid = await post('/api/sessions/resolve-batch', { ids: 'not-an-array' });
    assert.equal(invalid.status, 400);
});
test('GET /api/agent-docs lists the shipped topics with titles and descriptions', async () => {
    const { status, body } = await get('/api/agent-docs');
    assert.equal(status, 200);
    const topics = (0, test_types_js_1.records)(body.topics);
    const names = topics.map(topic => topic.name);
    for (const topic of ['fleet', 'refs', 'search', 'sessions']) {
        assert.ok(names.includes(topic), `${topic} topic is served`);
    }
    assert.deepEqual(names, [...names].sort(), 'topics are sorted by name');
    for (const topic of topics) {
        const title = text(topic.title), description = text(topic.description);
        assert.ok(title, `${topic.name} has a title`);
        assert.ok(!title.startsWith('#'), 'the title is the heading text, not the markup');
        assert.ok(description, `${topic.name} has a description`);
        assert.ok(description.length <= 161, 'descriptions are truncated');
    }
    assert.equal((0, test_types_js_1.present)(topics.find(topic => topic.name === 'refs')).title, 'Session refs');
});
test('GET /api/agent-docs/:topic serves markdown and gates the topic name', async () => {
    const res = await fetch(`${base}/api/agent-docs/refs`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/markdown/);
    const markdown = await res.text();
    assert.ok(markdown.includes('Session refs'), 'the refs doc is served verbatim');
    assert.equal((await get('/api/agent-docs/nosuchtopic')).status, 404);
    // The topic shape gate is the traversal gate: nothing outside [a-z0-9-]
    // reaches a path join.
    for (const attempt of ['..%2frefs', '..%2F..%2Fpackage', 'REFS', 'refs.md', '%2e%2e%2f%2e%2e%2fpackage']) {
        const traversal = await fetch(`${base}/api/agent-docs/${attempt}`);
        assert.equal(traversal.status, 404, `${attempt} must 404`);
        const text = await traversal.text();
        assert.ok(!text.includes('"dependencies"'), `${attempt} must not serve file content`);
        assert.ok(!text.includes('Session refs'), `${attempt} must not serve doc content`);
    }
});
/** The browser's full-output read names a legacy Pi id by its exact `~sk1_` alias. */
const exactRoute = (id) => `~sk1_${Buffer.from(JSON.stringify(['pi', id])).toString('base64url')}`;
test('private sessions stay hidden from lists, search and session routes until the PIN unlocks them', async () => {
    const privateId = '2026-07-05T10-00-00-privat01';
    const privateFile = path.join(tmpHome, '.local', 'state', 'pi-dish', 'private-sessions', 'pi', `${privateId}.jsonl`);
    const privateOutput = `private-secret-output ${'s'.repeat(3000)}`;
    fs.mkdirSync(path.dirname(privateFile), { recursive: true });
    fs.writeFileSync(privateFile, [
        { type: 'session', cwd: '/home/user/hidden', timestamp: '2026-07-05T10:00:00.000Z' },
        { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'quokkaprivate hidden question' }], timestamp: '2026-07-05T10:00:01.000Z' } },
        { type: 'message', id: 'priv-out', message: { role: 'toolResult', toolCallId: 'c1', toolName: 'bash', content: [{ type: 'text', text: privateOutput }], timestamp: '2026-07-05T10:00:02.000Z' } },
    ].map(e => JSON.stringify(e)).join('\n') + '\n');
    const capRead = '/messages?limit=50&view=client&outputCap=1', fullRead = '/messages?limit=1&before=2&view=client';
    const route = `/api/sessions/${encodeURIComponent(privateId)}`, fullRoute = `/api/sessions/${exactRoute(privateId)}`;
    const unlocked = (token) => ({ 'X-Pi-Dish-Private-Unlock': token });
    const listed = async (headers = {}) => {
        const response = await fetch(`${base}/api/sessions`, { headers });
        return (0, test_types_js_1.records)((0, test_types_js_1.record)(await response.json()).previous).find(row => row.id === privateId);
    };
    const searched = async (headers = {}) => {
        const response = await fetch(`${base}/api/search?q=quokkaprivate`, { headers });
        return (0, test_types_js_1.records)((0, test_types_js_1.record)(await response.json()).results).map(row => row.id);
    };
    try {
        assert.equal(await listed(), undefined, 'a locked list omits the row');
        assert.deepEqual(await searched(), [], 'a locked search omits its content');
        assert.equal((await get(`${route}/messages`)).status, 404, 'a locked route looks unknown');
        for (const read of [`${route}${capRead}`, `${fullRoute}${fullRead}`])
            assert.equal((await get(read)).status, 404, `a locked ${read} looks unknown`);
        assert.equal((await get(`/api/sessions/resolve?id=${privateId.slice(0, 12)}`)).status, 404);
        assert.equal((await post('/api/private-sessions/unlock', { pin: '1234' })).status, 409, 'no PIN set yet');
        assert.equal((await put('/api/private-sessions/pin', { pin: '12' })).status, 400);
        assert.equal((await put('/api/private-sessions/pin', { pin: '1234' })).status, 200);
        assert.equal((await put('/api/private-sessions/pin', { pin: '5678' })).status, 401, 'a change needs the current PIN');
        assert.equal((await post('/api/private-sessions/unlock', { pin: '9999' })).status, 401);
        const opened = await post('/api/private-sessions/unlock', { pin: '1234' });
        assert.equal(opened.status, 200);
        const token = text(opened.body.token);
        assert.ok(token);
        assert.equal((0, test_types_js_1.present)(await listed(unlocked(token))).private, true);
        assert.deepEqual(await searched(unlocked(token)), [privateId]);
        assert.equal((await fetch(`${base}${route}/messages`, { headers: unlocked(token) })).status, 200);
        assert.equal((await fetch(`${base}${route}/messages?privateUnlock=${encodeURIComponent(token)}`)).status, 200, 'EventSource-style query tokens unlock too');
        const cappedRow = (0, test_types_js_1.present)((0, test_types_js_1.records)((0, test_types_js_1.record)(await (await fetch(`${base}${route}${capRead}`, { headers: unlocked(token) })).json()).messages).find(m => m.id === 'priv-out'));
        assert.deepEqual(cappedRow.outputCap, { lines: 1, chars: privateOutput.length });
        const fullRows = (0, test_types_js_1.records)((0, test_types_js_1.record)(await (await fetch(`${base}${fullRoute}${fullRead}`, { headers: unlocked(token) })).json()).messages);
        assert.deepEqual(fullRows.map(m => [m.id, (0, test_types_js_1.records)(m.content)[0]?.text]), [['priv-out', privateOutput]]);
        assert.deepEqual(await (await fetch(`${base}/api/private-sessions`, { headers: unlocked(token) })).json(), { pinSet: true, unlocked: true });
        await fetch(`${base}/api/private-sessions/lock`, { method: 'POST', headers: unlocked(token) });
        assert.equal((await fetch(`${base}${route}/messages`, { headers: unlocked(token) })).status, 404, 'locking revokes the token');
        assert.equal((await fetch(`${base}${fullRoute}${fullRead}`, { headers: unlocked(token) })).status, 404, 'locking revokes the full read');
        assert.equal(await listed(unlocked(token)), undefined);
    }
    finally {
        fs.rmSync(privateFile, { force: true });
        fs.rmSync(path.join(tmpHome, '.pi', 'dish', 'private-pin.json'), { force: true });
        await get('/api/sessions');
    }
});
test('the private gate authorizes every source a handler can resolve for overlapping public/private ids (pd-wq2a)', async () => {
    // The private id is a prefix of a public one: a partial lookup finds the
    // public file (its root is searched first), an exact lookup the private one.
    const privateId = '2026-07-06T09-00-00-ovlp0001';
    const publicId = `${privateId}-pub`;
    const privateFile = path.join(tmpHome, '.local', 'state', 'pi-dish', 'private-sessions', 'pi', `${privateId}.jsonl`);
    const publicFile = path.join(sessionDir, `${publicId}.jsonl`);
    const transcript = (cwd, words) => [
        { type: 'session', cwd, timestamp: '2026-07-06T09:00:00.000Z' },
        { type: 'message', message: { role: 'user', content: [{ type: 'text', text: words }], timestamp: '2026-07-06T09:00:01.000Z' } },
    ].map(e => JSON.stringify(e)).join('\n') + '\n';
    fs.mkdirSync(path.dirname(privateFile), { recursive: true });
    fs.writeFileSync(privateFile, transcript('/home/user/ovlp-hidden', 'wombatprivate secret'));
    fs.writeFileSync(publicFile, transcript('/home/user/ovlp-public', 'wombatpublic hello'));
    const settingsFile = path.join(tmpHome, '.pi', 'dish', 'settings.json');
    const savedSettings = fs.existsSync(settingsFile) ? fs.readFileSync(settingsFile, 'utf8') : null;
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(settingsFile, JSON.stringify({ ...(savedSettings ? JSON.parse(savedSettings) : {}), remotes: [{ name: 'loop', url: base }] }));
    const encoded = encodeSessionKey('pi', (0, test_types_js_1.nativeId)(privateId));
    const fetchText = async (requestPath, headers = {}) => {
        const response = await fetch(base + requestPath, { headers, signal: AbortSignal.timeout(5000) });
        if (response.headers.get('content-type')?.includes('text/event-stream')) {
            await response.body?.cancel();
            return { status: response.status, body: '' };
        }
        return { status: response.status, body: await response.text() };
    };
    // related/lineage resolve exactly; messages/search/stats partially for a bare id.
    const routes = ['related', 'lineage', 'messages', 'messages?after=0', 'search?q=wombatprivate', 'stats', 'tree',
        'export', 'share', 'pages', 'diff', 'files?q=x', 'file?path=x', 'stream'];
    try {
        await put('/api/private-sessions/pin', { pin: '1357' });
        for (const id of [encoded, privateId]) {
            for (const prefix of ['', '/hosts/loop']) {
                for (const route of routes) {
                    const locked = await fetchText(`${prefix}/api/sessions/${encodeURIComponent(id)}/${route}`);
                    assert.equal(locked.status, 404, `${prefix}${id === encoded ? ' encoded' : ' bare'} /${route} must look unknown while locked`);
                    assert.ok(!locked.body.includes('wombatprivate') && !locked.body.includes('ovlp-hidden'), `${prefix} /${route} must not leak the private transcript`);
                }
            }
        }
        // A partial id naming only the public session keeps working.
        const partial = await fetchText(`/api/sessions/${encodeURIComponent('ovlp0001-pub')}/messages`);
        assert.equal(partial.status, 200);
        assert.ok(partial.body.includes('wombatpublic') && !partial.body.includes('wombatprivate'));
        assert.equal((await fetchText(`/api/sessions/${encodeURIComponent(publicId)}/messages`)).status, 200);
        assert.equal((await fetchText(`/hosts/loop/api/sessions/${encodeURIComponent(publicId)}/messages`)).status, 200, 'the relay reaches this host, so its 404s above are the gate');
        const token = text((await post('/api/private-sessions/unlock', { pin: '1357' })).body.token);
        const opened = await fetchText(`/api/sessions/${encodeURIComponent(encoded)}/messages`, { 'X-Pi-Dish-Private-Unlock': token });
        assert.equal(opened.status, 200, 'an unlocked request still reads the private session');
        assert.ok(opened.body.includes('wombatprivate'));
    }
    finally {
        fs.rmSync(privateFile, { force: true });
        fs.rmSync(publicFile, { force: true });
        fs.rmSync(path.join(tmpHome, '.pi', 'dish', 'private-pin.json'), { force: true });
        if (savedSettings === null)
            fs.rmSync(settingsFile, { force: true });
        else
            fs.writeFileSync(settingsFile, savedSettings);
        await get('/api/sessions');
    }
});
// A v3 transcript the share exporter accepts.
const shareableTranscript = (headerId, words) => [
    { type: 'session', version: 3, id: headerId, cwd: '/home/user/shared', timestamp: '2026-07-07T09:00:00.000Z' },
    { type: 'message', id: 's1', parentId: null, timestamp: '2026-07-07T09:00:01.000Z', message: { role: 'user', content: [{ type: 'text', text: words }], timestamp: '2026-07-07T09:00:01.000Z' } },
].map(e => JSON.stringify(e)).join('\n') + '\n';
const privatePiFile = (id) => path.join(tmpHome, '.local', 'state', 'pi-dish', 'private-sessions', 'pi', `${id}.jsonl`);
const sharesFile = () => path.join(tmpHome, '.pi', 'dish', 'shares.json');
test('a share token never retargets to another (private) session once its own transcript is gone (pd-7hi7)', async () => {
    const privateId = '2026-07-07T09-00-00-shrv0001';
    const publicId = `${privateId}-pub`;
    const publicFile = path.join(sessionDir, `${publicId}.jsonl`);
    const privateFile = privatePiFile(privateId);
    fs.writeFileSync(publicFile, shareableTranscript('shrv-public', 'numbatpublic hello'));
    try {
        // Shared through a partial id that, today, matches only the public session.
        const created = await post('/api/sessions/shrv0001/share', {});
        assert.equal(created.status, 200, JSON.stringify(created.body));
        const token = text(created.body.token);
        const served = await fetch(`${base}/share/${token}`);
        assert.equal(served.status, 200);
        assert.match(await served.text(), /<html/);
        fs.rmSync(publicFile);
        fs.mkdirSync(path.dirname(privateFile), { recursive: true });
        fs.writeFileSync(privateFile, shareableTranscript('shrv-private', 'numbatprivate secret'));
        const after = await fetch(`${base}/share/${token}`);
        const body = await after.text();
        assert.equal(after.status, 404, 'the token must not export the private session that now matches the prefix');
        assert.ok(!body.includes('<html'), 'no export is served');
        assert.equal((0, test_types_js_1.record)((0, test_types_js_1.record)(JSON.parse(fs.readFileSync(sharesFile(), 'utf8')))[token]).sessionId, publicId, 'the record names the resolved session, not the typed prefix');
    }
    finally {
        fs.rmSync(publicFile, { force: true });
        fs.rmSync(privateFile, { force: true });
        await get('/api/sessions');
    }
});
test('unbound legacy share rows never serve and re-sharing retires them (pd-7hi7)', async () => {
    const publicId = '2026-07-07T10-00-00-legc0001';
    const replacedId = '2026-07-07T10-00-00-legc0002';
    const publicFile = path.join(sessionDir, `${publicId}.jsonl`);
    const privateFile = privatePiFile(replacedId);
    fs.writeFileSync(publicFile, shareableTranscript('legc-public', 'legacy public'));
    // The shared original of replacedId is gone; a private session took its id.
    fs.mkdirSync(path.dirname(privateFile), { recursive: true });
    fs.writeFileSync(privateFile, shareableTranscript('legc-private', 'legacy private'));
    const saved = fs.existsSync(sharesFile()) ? fs.readFileSync(sharesFile(), 'utf8') : null;
    fs.writeFileSync(sharesFile(), JSON.stringify({
        ...(saved ? JSON.parse(saved) : {}),
        legacyPublicToken: { createdAt: 1, sessionId: publicId },
        legacyReplacedToken: { createdAt: 1, sessionId: replacedId },
    }));
    try {
        const before = fs.readFileSync(sharesFile(), 'utf8');
        assert.equal((await fetch(`${base}/share/legacyPublicToken`)).status, 404, 'an unbound row fails closed');
        assert.equal((await fetch(`${base}/share/legacyReplacedToken`)).status, 404, 'never the private replacement');
        assert.equal(fs.readFileSync(sharesFile(), 'utf8'), before, 'the public listener never writes the store');
        assert.equal((await get(`/api/sessions/${publicId}/share`)).status, 404, 'an unbound row is not advertised');
        const created = await post(`/api/sessions/${publicId}/share`, {});
        const token = text(created.body.token);
        assert.notEqual(token, 'legacyPublicToken', 'the legacy bearer is never handed back');
        assert.equal((0, test_types_js_1.record)(JSON.parse(fs.readFileSync(sharesFile(), 'utf8'))).legacyPublicToken, undefined, 'and is retired');
        assert.equal((await fetch(`${base}/share/${token}`)).status, 200);
    }
    finally {
        if (saved === null)
            fs.rmSync(sharesFile(), { force: true });
        else
            fs.writeFileSync(sharesFile(), saved);
        fs.rmSync(publicFile, { force: true });
        fs.rmSync(privateFile, { force: true });
        await get('/api/sessions');
    }
});
test('a share is bound to its transcript: appends serve, replacements 404 and re-sharing rotates (pd-7hi7)', async () => {
    const id = '2026-07-07T12-00-00-bindino1';
    const file = path.join(sessionDir, `${id}.jsonl`);
    fs.writeFileSync(file, shareableTranscript('bind-header', 'first words'));
    const appended = JSON.stringify({ type: 'message', id: 's2', parentId: 's1', timestamp: '2026-07-07T12:00:02.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'wallabyappended' }], timestamp: '2026-07-07T12:00:02.000Z' } }) + '\n';
    try {
        const first = text((await post(`/api/sessions/${id}/share`, {})).body.token);
        assert.equal((await fetch(`${base}/share/${first}`)).status, 200);
        fs.appendFileSync(file, appended);
        const grown = await fetch(`${base}/share/${first}`);
        assert.equal(grown.status, 200, 'appending in place keeps the link');
        assert.ok((await sharePayloadText(grown)).includes('wallabyappended'), 'the export follows the append');
        // Same name, same bytes, new inode: an unrelated replacement.
        fs.writeFileSync(`${file}.tmp`, fs.readFileSync(file));
        fs.renameSync(`${file}.tmp`, file);
        assert.equal((await fetch(`${base}/share/${first}`)).status, 404, 'a replaced file fails closed');
        assert.equal((await get(`/api/sessions/${id}/share`)).status, 404, 'GET advertises no dead link');
        assert.deepEqual((await del(`/api/sessions/${id}/share`)).body, { revoked: false, token: null });
        const second = text((await post(`/api/sessions/${id}/share`, {})).body.token);
        assert.notEqual(second, first, 're-sharing a changed source mints a new token');
        assert.equal((await fetch(`${base}/share/${second}`)).status, 200);
        assert.equal((await fetch(`${base}/share/${first}`)).status, 404, 'the old bearer stays dead');
        assert.equal((0, test_types_js_1.record)(JSON.parse(fs.readFileSync(sharesFile(), 'utf8')))[first], undefined, 'and is retired');
        assert.equal(text((await get(`/api/sessions/${id}/share`)).body.token), second);
        // Same inode, rewritten with another transcript's header.
        fs.writeFileSync(file, shareableTranscript('other-header', 'first words'));
        assert.equal((await fetch(`${base}/share/${second}`)).status, 404, 'a different header id fails closed');
    }
    finally {
        fs.rmSync(file, { force: true });
        await get('/api/sessions');
    }
});
test('an unlocked private session can be shared on purpose; management touches only its own transcript (pd-7hi7)', async () => {
    const privateId = '2026-07-07T11-00-00-shrpriv1';
    const privateFile = privatePiFile(privateId);
    const publicTwin = path.join(sessionDir, `${privateId}.jsonl`);
    fs.mkdirSync(path.dirname(privateFile), { recursive: true });
    fs.writeFileSync(privateFile, shareableTranscript('shrpriv-header', 'intentional private share'));
    const route = `/api/sessions/${encodeURIComponent(privateId)}/share`;
    const unlockToken = async () => text((await post('/api/private-sessions/unlock', { pin: '2468' })).body.token);
    try {
        await put('/api/private-sessions/pin', { pin: '2468' });
        assert.equal((await fetch(base + route, { method: 'POST' })).status, 404, 'a locked private session cannot be shared');
        const unlock = await unlockToken();
        const created = await fetch(base + route, { method: 'POST', headers: { 'X-Pi-Dish-Private-Unlock': unlock, 'Content-Type': 'application/json' }, body: '{}' });
        assert.equal(created.status, 200);
        const token = text((0, test_types_js_1.record)(await created.json()).token);
        assert.equal((await fetch(`${base}/share/${token}`)).status, 200, 'the public token serves the private session it was created for');
        await fetch(`${base}/api/private-sessions/lock`, { method: 'POST', headers: { 'X-Pi-Dish-Private-Unlock': unlock } });
        assert.equal((await fetch(`${base}/share/${token}`)).status, 200, 'locking the UI does not revoke the link');
        assert.equal((await get(route)).status, 404, 'a locked GET looks unknown');
        assert.equal((await del(route)).status, 404, 'a locked DELETE looks unknown');
        // A public session with the same id now answers the route: its management
        // must neither reveal nor revoke the private transcript's token.
        fs.writeFileSync(publicTwin, shareableTranscript('public-twin', 'public twin'));
        await get('/api/sessions');
        assert.equal((await get(route)).status, 404, 'GET does not hand out the private bearer');
        assert.deepEqual((await del(route)).body, { revoked: false, token: null }, 'DELETE does not revoke it');
        assert.ok((0, test_types_js_1.record)(JSON.parse(fs.readFileSync(sharesFile(), 'utf8')))[token], 'the private share is intact');
        fs.rmSync(publicTwin);
        await get('/api/sessions');
        assert.equal((await fetch(`${base}/share/${token}`)).status, 200);
        const revoked = await fetch(base + route, { method: 'DELETE', headers: { 'X-Pi-Dish-Private-Unlock': await unlockToken() } });
        assert.deepEqual(await revoked.json(), { revoked: true, token });
        assert.equal((await fetch(`${base}/share/${token}`)).status, 404, 'only revoking stops it');
    }
    finally {
        fs.rmSync(privateFile, { force: true });
        fs.rmSync(publicTwin, { force: true });
        fs.rmSync(path.join(tmpHome, '.pi', 'dish', 'private-pin.json'), { force: true });
        await get('/api/sessions');
    }
});
test('wrong private-session PINs escalate to a timed lockout', () => {
    const { createPrivateAccess } = require('../lib/private-access');
    let now = 1_000_000;
    const access = createPrivateAccess(() => now);
    access.setPin('2468', undefined);
    const status = (pin) => { try {
        access.unlock(pin);
        return 200;
    }
    catch (error) {
        return Number((0, test_types_js_1.record)(error).statusCode);
    } };
    try {
        for (let attempt = 0; attempt < 5; attempt++)
            assert.equal(status('0000'), 401);
        assert.equal(status('2468'), 429, 'the correct PIN waits out the lockout');
        now += 30_000;
        assert.equal(status('2468'), 200);
        assert.equal(status('0000'), 401, 'success resets the failure count');
    }
    finally {
        fs.rmSync(path.join(tmpHome, '.pi', 'dish', 'private-pin.json'), { force: true });
    }
});
test('DELETE /api/sessions/:id removes a closed transcript and its OMP subagents, never a live one', async () => {
    const parentId = 'omp-delete-parent';
    const parentRoute = encodeSessionKey('omp', (0, test_types_js_1.nativeId)(parentId));
    const childRoute = encodeSessionKey('omp', (0, test_types_js_1.nativeId)('omp-delete-child'));
    const parentFile = path.join(tmpHome, '.omp', 'agent', 'sessions', 'project', `${parentId}.jsonl`);
    const childDir = parentFile.slice(0, -'.jsonl'.length);
    fs.writeFileSync(parentFile, [
        { type: 'session', version: 3, id: parentId, cwd: ompCwd },
        { type: 'message', id: 'del-u1', parentId: null, message: { role: 'user', content: [{ type: 'text', text: 'delete me' }] } },
    ].map(e => JSON.stringify(e)).join('\n') + '\n');
    fs.mkdirSync(childDir, { recursive: true });
    fs.writeFileSync(path.join(childDir, 'Helper.jsonl'), [
        { type: 'session', version: 3, id: 'omp-delete-child', cwd: ompCwd },
        { type: 'custom', customType: 'session_exit', id: 'exit-1', parentId: null, data: { reason: 'dispose', kind: 'normal' } },
    ].map(e => JSON.stringify(e)).join('\n') + '\n');
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    fs.mkdirSync(registryDir, { recursive: true });
    const socket = path.join(tmpHome, 'omp-delete-parent.sock');
    fs.writeFileSync(socket, 'stub');
    const identity = (0, test_types_js_1.present)(processIdentity(process.pid));
    const registryPath = path.join(registryDir, 'omp-delete-parent.json');
    fs.writeFileSync(registryPath, JSON.stringify({
        protocolVersion: 2,
        wrapper: { harnessId: 'omp', name: 'Oh My Pi', wrapperVersion: 'test' },
        harnessId: 'omp', nativeSessionId: parentId, sessionId: parentId,
        bridgeInstanceId: 'omp-delete-parent', instanceId: 'omp-delete-parent',
        socketPath: socket, cwd: ompCwd, sessionFile: parentFile,
        pid: identity.pid, startTime: identity.startTime, capabilities: {}, spawnToken: null,
    }));
    invalidateRegistryCache();
    try {
        await get('/api/sessions');
        const live = await del(`/api/sessions/${encodeURIComponent(parentRoute)}`);
        assert.equal(live.status, 409, JSON.stringify(live.body));
        const liveParent = await del(`/api/sessions/${encodeURIComponent(childRoute)}`);
        assert.equal(liveParent.status, 409, 'a live parent may resume its subagent');
        assert.ok(fs.existsSync(parentFile) && fs.existsSync(path.join(childDir, 'Helper.jsonl')));
        fs.rmSync(registryPath, { force: true });
        invalidateRegistryCache();
        const deleted = await del(`/api/sessions/${encodeURIComponent(parentRoute)}`);
        assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
        assert.ok(!fs.existsSync(parentFile), 'the transcript is gone');
        assert.ok(!fs.existsSync(childDir), 'its subagent directory is gone');
        const ids = (0, test_types_js_1.records)((await get('/api/sessions')).body.previous).map(row => row.id);
        assert.ok(!ids.includes(parentRoute) && !ids.includes(childRoute));
        assert.equal((await del(`/api/sessions/${encodeURIComponent(parentRoute)}`)).status, 404);
    }
    finally {
        fs.rmSync(registryPath, { force: true });
        fs.rmSync(socket, { force: true });
        fs.rmSync(parentFile, { force: true });
        fs.rmSync(childDir, { recursive: true, force: true });
        invalidateRegistryCache();
        await get('/api/sessions');
    }
});
test('SSE stream handler sends observable keepalives and stops them on close', async () => {
    const { EventEmitter } = require('node:events');
    const { createSessionStreamHandler } = require('../lib/session-stream-handler');
    const fakeSession = Object.assign(new EventEmitter(), {
        turnInProgress: false,
        compacting: false,
        runningToolCalls: new Map(),
        extUIState: null,
    });
    const viewers = new Map();
    const handler = createSessionStreamHandler({
        getLiveSession: async () => fakeSession,
        viewers,
        heartbeatMs: 25,
        privateUnlocked: () => true, mayBePrivate: () => false,
    });
    const req = Object.assign(new EventEmitter(), { params: { id: 'heartbeat-test' }, destroyed: false });
    const headers = {};
    const chunks = [];
    let flushCount = 0;
    const res = {
        destroyed: false,
        writableEnded: false,
        setHeader(name, value) { headers[name.toLowerCase()] = value; },
        write(chunk) { chunks.push(chunk); return true; },
        flush() { flushCount++; },
        end() { this.writableEnded = true; },
    };
    await handler(req, res, () => { });
    assert.equal(headers['x-accel-buffering'], 'no');
    await new Promise(resolve => setTimeout(resolve, 90));
    const keepalivesBeforeClose = chunks.filter(chunk => chunk === 'event: keepalive\ndata: {}\n\n').length;
    assert.ok(keepalivesBeforeClose >= 2, `expected >= 2 keepalive frames, got ${keepalivesBeforeClose}`);
    assert.ok(flushCount >= keepalivesBeforeClose, 'keepalive frames are flushed');
    req.emit('close');
    const countAtClose = chunks.length;
    await new Promise(resolve => setTimeout(resolve, 70));
    assert.equal(chunks.length, countAtClose, 'keepalive timer stops after request close');
    assert.equal(viewers.size, 0);
});
test('GET /api/sessions?active=1 does not cache a bridge miss when discovery was skipped by TTL', async (t) => {
    const remoteRoot = '11111111-2222-4333-8444-555555555555:remote-root';
    const midId = '2026-11-23T11-00-00-bridge-mid';
    const leafId = '2026-11-23T11-00-01-bridge-leaf';
    const midFile = path.join(sessionDir, `${midId}.jsonl`);
    const leafFile = path.join(sessionDir, `${leafId}.jsonl`);
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    fs.mkdirSync(registryDir, { recursive: true });
    const socket = path.join(tmpHome, `${leafId}.sock`);
    fs.writeFileSync(socket, 'stub');
    const identity = (0, test_types_js_1.present)(processIdentity(process.pid));
    const registryPath = path.join(registryDir, `${leafId}.json`);
    let fakeNow = Date.now() + 10 * 60_000;
    t.mock.method(Date, 'now', () => fakeNow);
    try {
        // 1. Prime bridgeIndex at T0 before midFile exists.
        await get('/api/sessions');
        // 2. Inside the 60s bridge-index TTL cooldown, midFile appears and a live leaf links to it.
        fakeNow += 30_000;
        fs.writeFileSync(midFile, JSON.stringify({ type: 'session', version: 3, id: midId, cwd: tmpHome, timestamp: '2026-11-23T11:00:00Z' }) + '\n');
        fs.writeFileSync(leafFile, JSON.stringify({ type: 'session', version: 3, id: leafId, cwd: tmpHome, timestamp: '2026-11-23T11:00:01Z' }) + '\n');
        sessionProvenance.recordLaunch(midId, remoteRoot, 'test-bridge-ttl');
        sessionProvenance.recordLaunch(leafId, midId, 'test-bridge-ttl');
        fs.writeFileSync(registryPath, JSON.stringify({
            protocolVersion: 2, harnessId: 'pi', nativeSessionId: leafId, sessionId: leafId,
            bridgeInstanceId: leafId, instanceId: leafId, socketPath: socket, cwd: tmpHome, sessionFile: leafFile,
            pid: identity.pid, startTime: identity.startTime, capabilities: {}, spawnToken: null,
        }));
        invalidateRegistryCache();
        // Poll during cooldown: scan is skipped, so midId is absent for now — must NOT be cached as a miss.
        const duringCooldown = await get('/api/sessions?active=1');
        assert.equal(duringCooldown.status, 200);
        assert.equal((0, test_types_js_1.records)(duringCooldown.body.previous).some(row => row.id === midId), false);
        // 3. Once the original 60s cooldown expires (only 31s after the skipped poll), midId is discovered immediately.
        fakeNow += 31_000;
        const afterCooldown = await get('/api/sessions?active=1');
        assert.equal(afterCooldown.status, 200);
        assert.equal((0, test_types_js_1.records)(afterCooldown.body.previous).some(row => row.id === midId), true, 'bridge session created during cooldown is discovered as soon as cooldown expires');
    }
    finally {
        fs.rmSync(registryPath, { force: true });
        fs.rmSync(socket, { force: true });
        fs.rmSync(midFile, { force: true });
        fs.rmSync(leafFile, { force: true });
        invalidateRegistryCache();
    }
});
test('GET /api/sessions/:id/messages?view=client opts into projection without clipping historical tool details or changing live SSE', async () => {
    const trimId = '2026-12-08T01-00-00-trim0001';
    const trimFile = path.join(sessionDir, `${trimId}.jsonl`);
    const longRead = Array.from({ length: 120 }, (_, i) => `read-line-${String(i + 1).padStart(3, '0')}: ${'code_payload_'.repeat(3)}`).join('\n');
    const longWaitOut = 'W'.repeat(8500);
    const longEvalCellOut = 'E'.repeat(8500);
    const longWriteArgsJson = JSON.stringify({ content: 'P'.repeat(700), path: 'src/patch.ts' });
    const longWriteArgsObj = { content: 'Q'.repeat(700), path: 'src/second.ts' };
    const manyCalls = [
        { id: 1, name: 'write', args: longWriteArgsJson, status: 'ok', durationMs: 12, rawExtra: 'drop' },
        { id: 2, name: 'write', args: longWriteArgsObj, status: 'ok', durationMs: 8, rawExtra: 'drop' },
        ...Array.from({ length: 105 }, (_, i) => ({ id: i + 3, name: 'read', args: `{"path":"f${i}.ts"}`, status: 'ok', durationMs: 1 })),
    ];
    const manyEvalEvents = Array.from({ length: 80 }, (_, i) => ({
        op: 'read', path: `src/file-${i}.ts`, detail: 'D'.repeat(400), internal: 'drop',
    }));
    fs.writeFileSync(trimFile, [
        { type: 'session', version: 3, id: trimId, cwd: tmpHome, timestamp: '2026-12-08T01:00:00.000Z' },
        {
            type: 'message', id: 'm-asst', timestamp: '2026-12-08T01:00:01.000Z',
            message: {
                role: 'assistant', model: 'claude-sonnet-4-5', provider: 'anthropic',
                content: [
                    { type: 'thinking', thinking: 'Checking fields.', thinkingSignature: 'sig-blob', signature: 'sig-2', encrypted_content: 'enc-3' },
                    { type: 'toolCall', id: 'c-read', name: 'read', arguments: { path: 'a.ts' }, partialJson: '{"path":"a.ts"}' },
                ],
            },
        },
        {
            type: 'message', id: 'r-read', timestamp: '2026-12-08T01:00:02.000Z',
            message: {
                role: 'toolResult', toolCallId: 'c-read', toolName: 'read',
                content: [{ type: 'text', text: longRead }],
                details: { truncation: { truncated: false, totalLines: 120 }, rawExcerpt: 'drop-me' },
            },
        },
        {
            type: 'message', id: 'r-bash', timestamp: '2026-12-08T01:00:03.000Z',
            message: {
                role: 'toolResult', toolCallId: 'c-bash', toolName: 'bash',
                content: [{ type: 'text', text: 'ok' }],
                details: { wallTimeMs: 420, exitCode: 0, timedOut: false, async: { jobId: 'bg-1' }, fullOutputPath: '/tmp/drop.log', truncation: { bytes: 99 } },
            },
        },
        {
            type: 'message', id: 'r-wait', timestamp: '2026-12-08T01:00:04.000Z',
            message: {
                role: 'toolResult', toolCallId: 'c-wait', toolName: 'wait',
                content: [{ type: 'text', text: 'done' }],
                details: {
                    jobs: [{ id: 'j1', type: 'bash', status: 'completed', label: 'build', durationMs: 500, exitCode: 0, resultText: longWaitOut, agentUrlId: 'a1', rawTrace: 'drop' }],
                    extra: 'drop',
                },
            },
        },
        {
            type: 'message', id: 'r-eval-single', timestamp: '2026-12-08T01:00:05.000Z',
            message: {
                role: 'toolResult', toolCallId: 'c-eval1', toolName: 'eval',
                content: [{ type: 'text', text: '1' }],
                details: { cells: [{ index: 0, title: 'single', language: 'python', status: 'complete', exitCode: 0, durationMs: 50, code: 'print(1)', output: 'redundant', statusEvents: manyEvalEvents, rawBlob: 'drop' }] },
            },
        },
        {
            type: 'message', id: 'r-eval-multi', timestamp: '2026-12-08T01:00:06.000Z',
            message: {
                role: 'toolResult', toolCallId: 'c-eval2', toolName: 'eval',
                content: [{ type: 'text', text: 'multi' }],
                details: {
                    cells: [
                        { index: 0, title: 'c1', language: 'python', status: 'complete', exitCode: 0, durationMs: 10, code: 'x = 1', output: 'ok', rawBlob: 'drop' },
                        { index: 1, title: 'c2', language: 'python', status: 'complete', exitCode: 0, durationMs: 20, code: 'print(x)', output: longEvalCellOut, rawBlob: 'drop' },
                    ],
                },
            },
        },
        {
            type: 'message', id: 'r-cm', timestamp: '2026-12-08T01:00:07.000Z',
            message: {
                role: 'toolResult', toolCallId: 'c-cm', toolName: 'codemode',
                content: [{ type: 'text', text: 'Script completed (0.4s)\ndone' }],
                details: { calls: manyCalls, unusedMeta: 'drop' },
            },
        },
        {
            type: 'message', id: 'r-task', timestamp: '2026-12-08T01:00:08.000Z',
            message: {
                role: 'toolResult', toolCallId: 'c-task', toolName: 'task',
                content: [{ type: 'text', text: 'subagent done' }],
                details: { progress: [{ id: 'sub-1', recentOutput: ['huge trace'] }], results: [{ id: 'sub-1', output: 'raw blob' }] },
            },
        },
        {
            type: 'custom_message', id: 'm-custom', customType: 'advisor', display: true, timestamp: '2026-12-08T01:00:09.000Z',
            content: 'advisor note', details: { notes: [{ note: 'keep custom details', severity: 'info' }] },
        },
    ].map(e => JSON.stringify(e)).join('\n') + '\n');
    try {
        // 1. Default request (no view=client): byte-identical legacy full shape.
        const fullRes = await get(`/api/sessions/${trimId}/messages?limit=50`);
        assert.equal(fullRes.status, 200);
        assert.equal(fullRes.body.view, undefined, 'old clients must not receive a projected view marker');
        const fullMsgs = (0, test_types_js_1.records)(fullRes.body.messages);
        const fullAsstBlocks = (0, test_types_js_1.records)((0, test_types_js_1.present)(fullMsgs.find(m => m.id === 'm-asst')).content);
        assert.equal(fullAsstBlocks[0]?.thinkingSignature, 'sig-blob');
        assert.equal(fullAsstBlocks[0]?.signature, 'sig-2');
        assert.equal(fullAsstBlocks[0]?.encrypted_content, 'enc-3');
        assert.equal(fullAsstBlocks[1]?.partialJson, '{"path":"a.ts"}');
        const fullRead = (0, test_types_js_1.present)(fullMsgs.find(m => m.id === 'r-read'));
        assert.equal((0, test_types_js_1.records)(fullRead.content)[0]?.text, longRead);
        assert.equal((0, test_types_js_1.record)(fullRead.details).rawExcerpt, 'drop-me', 'default response keeps raw toolResult details');
        assert.equal((0, test_types_js_1.record)((0, test_types_js_1.present)(fullMsgs.find(m => m.id === 'r-bash')).details).fullOutputPath, '/tmp/drop.log');
        assert.ok(Array.isArray((0, test_types_js_1.record)((0, test_types_js_1.present)(fullMsgs.find(m => m.id === 'r-task')).details).progress));
        // 2. Opt-in ?view=client: drops unconsumed fields without clipping historical tool detail text.
        const trimRes = await get(`/api/sessions/${trimId}/messages?limit=50&view=client`);
        assert.equal(trimRes.status, 200);
        assert.equal(trimRes.body.view, 'client', 'server confirms client projection');
        const trimMsgs = (0, test_types_js_1.records)(trimRes.body.messages);
        const trimAsstBlocks = (0, test_types_js_1.records)((0, test_types_js_1.present)(trimMsgs.find(m => m.id === 'm-asst')).content);
        assert.equal(trimAsstBlocks[0]?.thinking, 'Checking fields.');
        assert.equal(trimAsstBlocks[0]?.thinkingSignature, undefined);
        assert.equal(trimAsstBlocks[0]?.signature, undefined);
        assert.equal(trimAsstBlocks[0]?.encrypted_content, undefined);
        assert.equal(trimAsstBlocks[1]?.partialJson, undefined);
        assert.deepEqual(trimAsstBlocks[1]?.arguments, { path: 'a.ts' });
        const trimRead = (0, test_types_js_1.present)(trimMsgs.find(m => m.id === 'r-read'));
        assert.equal(trimRead.details, undefined, 'unused read details are dropped');
        assert.equal((0, test_types_js_1.records)(trimRead.content)[0]?.text, longRead, 'toolResult text is not capped in slice 4a');
        assert.deepEqual((0, test_types_js_1.record)((0, test_types_js_1.present)(trimMsgs.find(m => m.id === 'r-bash')).details), {
            wallTimeMs: 420, exitCode: 0, timedOut: false, async: { jobId: 'bg-1' },
        });
        const trimWait = (0, test_types_js_1.record)((0, test_types_js_1.present)(trimMsgs.find(m => m.id === 'r-wait')).details);
        assert.equal(trimWait.extra, undefined);
        const waitJob = (0, test_types_js_1.present)((0, test_types_js_1.records)(trimWait.jobs)[0]);
        assert.equal(waitJob.rawTrace, undefined);
        assert.equal(waitJob.resultText, longWaitOut, 'historical wait resultText is unclipped so >8000 renderer keeps truncation notice');
        const trimEvalSingle = (0, test_types_js_1.record)((0, test_types_js_1.present)(trimMsgs.find(m => m.id === 'r-eval-single')).details);
        const singleCell = (0, test_types_js_1.present)((0, test_types_js_1.records)(trimEvalSingle.cells)[0]);
        assert.equal(singleCell.code, 'print(1)');
        assert.equal(singleCell.output, undefined, 'single-cell redundant output is dropped');
        assert.equal(singleCell.rawBlob, undefined);
        assert.equal((0, test_types_js_1.records)(singleCell.statusEvents).length, 80, 'historical eval retains up to 100 events');
        assert.equal((0, test_types_js_1.records)(singleCell.statusEvents)[0]?.detail, 'D'.repeat(400));
        assert.equal((0, test_types_js_1.records)(singleCell.statusEvents)[0]?.internal, undefined);
        const trimEvalMulti = (0, test_types_js_1.record)((0, test_types_js_1.present)(trimMsgs.find(m => m.id === 'r-eval-multi')).details);
        const multiCells = (0, test_types_js_1.records)(trimEvalMulti.cells);
        assert.equal(multiCells[0]?.code, 'x = 1');
        assert.equal(multiCells[1]?.output, longEvalCellOut, 'historical multi-cell eval output is unclipped so >8000 renderer keeps truncation notice');
        assert.equal(multiCells[1]?.rawBlob, undefined);
        const trimCm = (0, test_types_js_1.record)((0, test_types_js_1.present)(trimMsgs.find(m => m.id === 'r-cm')).details);
        assert.equal(trimCm.unusedMeta, undefined);
        assert.equal(trimCm.callsTruncated, true);
        const cmCalls = (0, test_types_js_1.records)(trimCm.calls);
        assert.equal(cmCalls.length, 100);
        assert.equal(cmCalls[0]?.args, longWriteArgsJson, 'historical codemode string args stay intact for JSON parsing');
        assert.deepEqual(cmCalls[1]?.args, longWriteArgsObj, 'historical codemode object args stay intact for getToolSummary');
        assert.equal(cmCalls[0]?.rawExtra, undefined);
        assert.equal((0, test_types_js_1.present)(trimMsgs.find(m => m.id === 'r-task')).details, undefined, 'bloated task progress/results are dropped');
        assert.deepEqual((0, test_types_js_1.record)((0, test_types_js_1.present)(trimMsgs.find(m => m.id === 'm-custom')).details), {
            notes: [{ note: 'keep custom details', severity: 'info' }],
        });
        // 3. Live SSE projectToolDetails (default options, historical omitted) remains unchanged.
        const liveWait = (0, test_types_js_1.record)((0, tool_event_stream_js_1.projectToolDetails)('wait', { jobs: [{ id: 'j1', status: 'completed', resultText: longWaitOut }] }));
        assert.equal(String((0, test_types_js_1.records)(liveWait.jobs)[0]?.resultText).length, 8000, 'live SSE wait keeps 8000-char clip');
        const liveCm = (0, test_types_js_1.record)((0, tool_event_stream_js_1.projectToolDetails)('codemode', { calls: [{ id: 1, name: 'write', args: longWriteArgsJson, status: 'ok' }], callsTruncated: true }));
        assert.equal(String((0, test_types_js_1.records)(liveCm.calls)[0]?.args).length, 500, 'live SSE codemode keeps 500-char clip');
        assert.equal(liveCm.callsTruncated, undefined, 'live SSE omits incoming callsTruncated when calls.length <= 100');
        const histCmFlag = (0, test_types_js_1.record)((0, tool_event_stream_js_1.projectToolDetails)('codemode', { calls: [{ id: 1, name: 'write', args: longWriteArgsJson, status: 'ok' }], callsTruncated: true }, { historical: true }));
        assert.equal(histCmFlag.callsTruncated, true, 'historical projection retains incoming callsTruncated');
        const liveEval = (0, test_types_js_1.record)((0, tool_event_stream_js_1.projectToolDetails)('eval', {
            cells: [
                { index: 0, status: 'complete', code: 'x = 1', output: 'a', statusEvents: manyEvalEvents },
                { index: 1, status: 'complete', code: 'y = 2', output: longEvalCellOut },
            ],
        }));
        assert.equal((0, test_types_js_1.records)(liveEval.cells)[0]?.code, undefined, 'live SSE eval still omits cell.code');
        assert.equal((0, test_types_js_1.records)((0, test_types_js_1.records)(liveEval.cells)[0]?.statusEvents).length, 50, 'live SSE eval keeps 50-event limit');
        assert.equal(String((0, test_types_js_1.records)(liveEval.cells)[1]?.output).length, 8000, 'live SSE multi-cell eval keeps 8000-char clip');
    }
    finally {
        fs.rmSync(trimFile, { force: true });
    }
});
test('GET /api/sessions/:id/messages?view=client&outputCap=1 caps only plain previews and the full read returns the bound entry', async () => {
    const capId = '2026-12-08T02-00-00-capout01';
    const capFile = path.join(sessionDir, `${capId}.jsonl`);
    const plain = Array.from({ length: 120 }, (_, i) => `plain-line-${String(i + 1).padStart(3, '0')}: ${'payload_'.repeat(3)}`).join('\n');
    const jsonPrefix = `{"a":1}${' '.repeat(2100)}tail is not json`;
    const surrogate = `${'a'.repeat(2047)}\u{1F600}${'b'.repeat(100)}`;
    const longJson = JSON.stringify({ rows: Array.from({ length: 80 }, (_, i) => ({ id: i, label: 'x'.repeat(30) })) });
    const ipython = `BashResult(exit_code=0, output='${'v'.repeat(2500)}')`;
    const tool = (id, toolName, content) => ({
        type: 'message', ...(id ? { id } : {}), timestamp: '2026-12-08T02:00:01.000Z',
        message: { role: 'toolResult', toolCallId: `call-${id ?? 'none'}`, toolName, content },
    });
    fs.writeFileSync(capFile, [
        { type: 'session', version: 3, id: capId, cwd: tmpHome, timestamp: '2026-12-08T02:00:00.000Z' },
        tool('r-plain', 'read', [{ type: 'text', text: plain }]),
        tool('r-string', 'bash', plain),
        tool('r-json-prefix', 'bash', [{ type: 'text', text: jsonPrefix }]),
        tool('r-surrogate', 'bash', [{ type: 'text', text: surrogate }]),
        tool('r-edge', 'bash', [{ type: 'text', text: 'e'.repeat(2048) }]),
        tool(null, 'bash', [{ type: 'text', text: plain }]),
        tool('r-json', 'bash', [{ type: 'text', text: longJson }]),
        tool('r-ipy', 'ipython', [{ type: 'text', text: ipython }]),
        tool('r-image', 'read', [{ type: 'text', text: plain }, { type: 'image', data: Buffer.from('png').toString('base64'), mimeType: 'image/png' }]),
        tool('r-video-file', 'read', [{ type: 'text', text: plain }, { type: 'file', path: '/tmp/clip.mp4' }]),
        tool('r-bad-block', 'bash', [{ type: 'text', text: plain }, 42, { kind: 'untyped' }]),
        ...['spawn_worker', 'codemode', 'wait', 'eval'].map(name => tool(`r-${name}`, name, [{ type: 'text', text: plain }])),
    ].map(e => JSON.stringify(e)).join('\n') + '\n');
    const textOf = (message) => typeof message.content === 'string' ? message.content : String((0, test_types_js_1.records)(message.content)[0]?.text);
    try {
        const capped = (0, test_types_js_1.records)((await get(`/api/sessions/${capId}/messages?limit=50&view=client&outputCap=1`)).body.messages);
        const byId = (id) => (0, test_types_js_1.present)(capped.find(m => m.id === id));
        const read = byId('r-plain');
        assert.deepEqual(read.outputCap, { lines: 120, chars: plain.length });
        assert.deepEqual(read.content, [{ type: 'text', text: plain.slice(0, 2048) }]);
        assert.equal(byId('r-string').content, plain.slice(0, 2048), 'string content stays a string');
        assert.deepEqual(byId('r-json-prefix').outputCap, { lines: 1, chars: jsonPrefix.length }, 'a JSON-looking prefix of plain text is still capped');
        assert.equal(textOf(byId('r-surrogate')), 'a'.repeat(2047), 'the cut never splits a surrogate pair');
        const uncapped = ['r-edge', 'r-json', 'r-ipy', 'r-image', 'r-video-file', 'r-bad-block', 'r-spawn_worker', 'r-codemode', 'r-wait', 'r-eval'];
        for (const id of uncapped)
            assert.equal(byId(id).outputCap, undefined, `${id} is not capped`);
        assert.equal(textOf(byId('r-json')), longJson);
        assert.equal(textOf(byId('r-ipy')), ipython);
        assert.equal(textOf(byId('r-video-file')), plain);
        const anonymous = (0, test_types_js_1.present)(capped.find(m => m.toolCallId === 'call-none'));
        assert.equal(anonymous.outputCap, undefined, 'a result without an entry id cannot be bound, so it is not capped');
        assert.equal(textOf(anonymous), plain);
        // Older browsers send view=client without outputCap; outputCap alone is not a client view.
        for (const query of ['view=client', 'outputCap=1']) {
            const old = (0, test_types_js_1.present)((0, test_types_js_1.records)((await get(`/api/sessions/${capId}/messages?limit=50&${query}`)).body.messages).find(m => m.id === 'r-plain'));
            assert.equal(old.outputCap, undefined, query);
            assert.equal(textOf(old), plain, query);
        }
        // The browser's full read: the same route by its exact key, one message, no outputCap.
        const index = Number(read.index);
        const full = (await get(`/api/sessions/${exactRoute(capId)}/messages?limit=1&before=${index + 1}&view=client`)).body;
        const only = (0, test_types_js_1.records)(full.messages);
        assert.equal(only.length, 1);
        assert.equal(only[0]?.id, 'r-plain');
        assert.equal(only[0]?.index, index);
        assert.equal(textOf((0, test_types_js_1.present)(only[0])), plain);
        // A bare Pi id may prefix-match another file; its exact key never does.
        const prefix = capId.slice(0, -2);
        assert.equal((0, test_types_js_1.records)((await get(`/api/sessions/${prefix}/messages?limit=1&before=${index + 1}&view=client`)).body.messages)[0]?.id, 'r-plain');
        assert.deepEqual((await get(`/api/sessions/${exactRoute(prefix)}/messages?limit=1&before=${index + 1}&view=client`)).body.messages, []);
    }
    finally {
        fs.rmSync(capFile, { force: true });
    }
});
test('offset-index handler wiring serves /messages, /images, review anchoring, and client disconnects identically', async () => {
    const OI = require('../lib/session-offset-index.js');
    const SF = require('../lib/session-files.js');
    const queries = [
        `/api/sessions/${SESSION_ID}/messages?limit=50&view=client&outputCap=1`,
        `/api/sessions/${SESSION_ID}/messages?limit=2&before=3&view=client`,
        `/api/sessions/${SESSION_ID}/messages?after=0&tailLimit=2&echoes=1&view=client`,
        `/api/sessions/${IMAGE_TREE_ID}/messages?limit=50&view=client`,
    ];
    // Baseline responses via the default sync path.
    const syncBodies = await Promise.all(queries.map(q => get(q).then(r => r.body)));
    const prevMin = process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES;
    process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES = '0';
    SF.resetCaches();
    try {
        const idxBodies = await Promise.all(queries.map(q => get(q).then(r => r.body)));
        assert.deepStrictEqual(idxBodies, syncBodies);
        assert.ok(OI.offsetIndexMetrics().builds >= 2, 'indexed path handled both fixture sessions');
        // /images resolves active entry ids, abandoned off-branch ids, and legacy numeric indexes asynchronously.
        const activeImg = await fetch(`${base}/api/sessions/${SESSION_ID}/messages/img00001/images/1`);
        assert.equal(activeImg.status, 200);
        assert.deepStrictEqual(Buffer.from(await activeImg.arrayBuffer()), TINY_PNG);
        const legacyImg = await fetch(`${base}/api/sessions/${SESSION_ID}/messages/2/images/1`);
        assert.equal(legacyImg.status, 200);
        assert.deepStrictEqual(Buffer.from(await legacyImg.arrayBuffer()), TINY_PNG);
        const offBranchImg = await fetch(`${base}/api/sessions/${IMAGE_TREE_ID}/messages/image001/images/0`);
        assert.equal(offBranchImg.status, 200);
        assert.deepStrictEqual(Buffer.from(await offBranchImg.arrayBuffer()), TINY_PNG);
        assert.equal((await fetch(`${base}/api/sessions/${SESSION_ID}/messages/missing99/images/0`)).status, 404);
        // Client disconnect mid-build aborts cleanly without leaving inFlight waiters or crashing the server.
        SF.resetCaches();
        await new Promise(resolve => {
            const req = http.get(`${base}/api/sessions/${SESSION_ID}/messages?limit=50&view=client`);
            req.on('error', () => resolve());
            req.on('close', () => resolve());
            setImmediate(() => req.destroy());
        });
        await new Promise(r => setTimeout(r, 30));
        assert.equal(OI.offsetIndexMetrics().inFlight, 0);
        const afterAbort = await get(`/api/sessions/${SESSION_ID}/messages?limit=50&view=client&outputCap=1`);
        assert.deepStrictEqual(afterAbort.body, syncBodies[0]);
        // Warm offset index supplies lastMessageIndex when publishing a page card without reparsing.
        const cardFile = path.join(realCwd, 'offset-anchor-card.html');
        fs.writeFileSync(cardFile, '<!doctype html><p>ok</p>');
        try {
            const pub = await post('/api/pages', { path: cardFile, sessionId: SESSION_ID, card: true });
            assert.equal(pub.status, 200);
            const expectedLast = Number(syncBodies[0]?.totalMessages) - 1;
            const cardsRes = await get(`/api/sessions/${SESSION_ID}/cards`);
            const card = (0, test_types_js_1.records)(cardsRes.body.cards).find(c => c.token === pub.body.token);
            assert.equal(card?.anchorMessageIndex, expectedLast);
            await del(`/api/pages/${pub.body.token}`);
        }
        finally {
            fs.rmSync(cardFile, { force: true });
        }
    }
    finally {
        if (prevMin === undefined)
            delete process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES;
        else
            process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES = prevMin;
        SF.resetCaches();
    }
});
test('blockers 1 & 2: privacy recheck after await (locked, made-private, deleted) and async lastMessageIndex without sync reparse', async () => {
    const OI = require('../lib/session-offset-index.js');
    const SF = require('../lib/session-files.js');
    const privId = '2026-12-24T11-00-00-privwait';
    const privFile = privatePiFile(privId);
    const pubId = '2026-12-24T11-00-01-pubflip1';
    const pubFile = path.join(sessionDir, `${pubId}.jsonl`);
    const pubFlippedPriv = privatePiFile(pubId);
    const cardFile = path.join(realCwd, 'blocker2-card.html');
    const makeBigSession = (file, id) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        let out = JSON.stringify({ type: 'session', version: 3, id, cwd: realCwd, timestamp: '2026-12-24T11:00:00.000Z' }) + '\n';
        let prev = null;
        const pad = 'x'.repeat(1200);
        for (let i = 1; i <= 900; i++) {
            const mid = `m${i}`;
            out += JSON.stringify({
                type: 'message', id: mid, parentId: prev, timestamp: '2026-12-24T11:00:01.000Z',
                message: i === 1
                    ? { role: 'user', content: [{ type: 'text', text: pad }, { type: 'image', data: TINY_PNG_BASE64, mimeType: 'image/png' }, { type: 'video', data: Buffer.from('0123456789').toString('base64'), mimeType: 'video/mp4' }] }
                    : { role: 'toolResult', toolCallId: `c${i}`, toolName: 'bash', content: [{ type: 'text', text: pad }] },
            }) + '\n';
            prev = mid;
        }
        fs.writeFileSync(file, out);
    };
    const reviewBody = { title: 'Anchor deck', wait: false, cards: [{ id: 'c1', title: 'Card 1', context: 'Short check.', questions: [{ id: 'q1', type: 'approve', prompt: 'Ship?' }] }] };
    const reviewHeaders = { 'Content-Type': 'application/json', 'x-pi-dish-client': '1' };
    const prevMin = process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES;
    process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES = '0';
    fs.writeFileSync(cardFile, '<!doctype html><p>card</p>');
    const origRead = fs.readSync;
    const { performance: perfHooksPerf } = require('node:perf_hooks');
    const runMidBuild = async (targetFile, onChunk0, action) => {
        SF.resetCaches();
        let fired = false;
        let holdNextImmediate = false;
        let perfOffset = 0;
        const openFds = new Set();
        const origOpen = fs.openSync, origClose = fs.closeSync;
        const origNow = perfHooksPerf.now.bind(perfHooksPerf);
        const origSetImmediate = global.setImmediate;
        let hookError;
        fs.openSync = ((...args) => {
            const fd = Reflect.apply(origOpen, fs, args);
            if (args[0] === targetFile)
                openFds.add(fd);
            return fd;
        });
        fs.closeSync = ((fd) => { openFds.delete(fd); return origClose(fd); });
        perfHooksPerf.now = () => origNow() + perfOffset;
        fs.readSync = ((...args) => {
            if (!fired && openFds.has(args[0]) && typeof args[3] === 'number' && args[3] > 64 * 1024) {
                fired = true;
                perfOffset += 10; // Force scanRange's YIELD_SLICE_MS check without busy-waiting.
                holdNextImmediate = true;
            }
            return Reflect.apply(origRead, fs, args);
        });
        global.setImmediate = ((cb, ...cbArgs) => {
            if (!holdNextImmediate)
                return origSetImmediate(cb, ...cbArgs);
            holdNextImmediate = false;
            global.setImmediate = origSetImmediate;
            void Promise.resolve().then(() => onChunk0()).catch(err => { hookError = err; }).finally(() => { origSetImmediate(cb, ...cbArgs); });
            return {};
        });
        try {
            const res = await action();
            if (hookError)
                throw hookError;
            assert.equal(fired, true, 'mid-build hook must fire while async scan is active');
            return res;
        }
        finally {
            fs.openSync = origOpen;
            fs.closeSync = origClose;
            fs.readSync = origRead;
            perfHooksPerf.now = origNow;
            global.setImmediate = origSetImmediate;
        }
    };
    try {
        await put('/api/private-sessions/pin', { pin: '2468' });
        const getUnlock = async () => text((await post('/api/private-sessions/unlock', { pin: '2468' })).body.token);
        makeBigSession(privFile, privId);
        await get('/api/sessions');
        // 1a. Locked mid-build: /messages, /images, /media, and POST /reviews must ALL refuse with 404.
        for (const [label, doReq] of [
            ['messages', (u) => fetch(`${base}/api/sessions/${privId}/messages?limit=5&view=client`, { headers: { 'X-Pi-Dish-Private-Unlock': u } })],
            ['image', (u) => fetch(`${base}/api/sessions/${privId}/messages/m1/images/1`, { headers: { 'X-Pi-Dish-Private-Unlock': u } })],
            ['media', (u) => fetch(`${base}/api/sessions/${privId}/messages/m1/media/2`, { headers: { 'X-Pi-Dish-Private-Unlock': u } })],
            ['review', (u) => fetch(`${base}/api/sessions/${privId}/reviews`, { method: 'POST', headers: { ...reviewHeaders, 'X-Pi-Dish-Private-Unlock': u }, body: JSON.stringify(reviewBody) })],
        ]) {
            const unlock = await getUnlock();
            let lockStatus = 0;
            const res = await runMidBuild(privFile, async () => {
                const lockRes = await fetch(`${base}/api/private-sessions/lock`, { method: 'POST', headers: { 'X-Pi-Dish-Private-Unlock': unlock } });
                lockStatus = lockRes.status;
            }, () => doReq(unlock));
            assert.equal(lockStatus, 200, `${label}: lock acknowledged`);
            assert.equal(res.status, 404, `${label}: waiting request refused with 404 after lock`);
        }
        // 1b. Made private mid-build: /messages returns 404; POST /api/pages card marks private: true.
        makeBigSession(pubFile, pubId);
        await get('/api/sessions');
        const madePrivMsg = await runMidBuild(pubFile, () => {
            fs.renameSync(pubFile, pubFlippedPriv);
        }, () => fetch(`${base}/api/sessions/${pubId}/messages?limit=5&view=client`));
        assert.equal(madePrivMsg.status, 404, 'session made private mid-build must return 404 on /messages');
        fs.renameSync(pubFlippedPriv, pubFile);
        await get('/api/sessions');
        const madePrivCard = await runMidBuild(pubFile, () => {
            fs.renameSync(pubFile, pubFlippedPriv);
        }, () => fetch(`${base}/api/pages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: cardFile, sessionId: pubId, card: true }) }));
        assert.equal(madePrivCard.status, 200);
        const madePrivBody = (0, test_types_js_1.record)(await madePrivCard.json());
        assert.equal((0, test_types_js_1.record)(madePrivBody.card).private, true, 'card published while session became private must be private');
        await del(`/api/pages/${madePrivBody.token}`);
        // 1c. Deleted mid-build: /messages, /images, POST /api/pages (card), POST /reviews all return 404.
        for (const [label, doReq] of [
            ['messages', () => fetch(`${base}/api/sessions/${pubId}/messages?limit=5&view=client`)],
            ['image', () => fetch(`${base}/api/sessions/${pubId}/messages/m1/images/1`)],
            ['card', () => fetch(`${base}/api/pages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: cardFile, sessionId: pubId, card: true }) })],
            ['review', () => fetch(`${base}/api/sessions/${pubId}/reviews`, { method: 'POST', headers: reviewHeaders, body: JSON.stringify(reviewBody) })],
        ]) {
            fs.rmSync(pubFlippedPriv, { force: true });
            makeBigSession(pubFile, pubId);
            await get('/api/sessions');
            const res = await runMidBuild(pubFile, () => { fs.rmSync(pubFile, { force: true }); }, doReq);
            assert.equal(res.status, 404, `${label}: deleted mid-build returns 404`);
        }
        // 2. Blocker 2: 1-entry-behind index extends asynchronously on POST /api/pages (card) and POST /reviews without sync readSessionMessages.
        makeBigSession(pubFile, pubId);
        await get('/api/sessions');
        SF.resetCaches();
        assert.equal((await get(`/api/sessions/${pubId}/messages?limit=5&view=client`)).status, 200);
        assert.equal(OI.offsetIndexMetrics().builds, 1);
        fs.appendFileSync(pubFile, JSON.stringify({ type: 'message', id: 'm901', parentId: 'm900', timestamp: '2026-12-24T11:00:05.000Z', message: { role: 'user', content: 'one more' } }) + '\n');
        const cardPub = await post('/api/pages', { path: cardFile, sessionId: pubId, card: true });
        assert.equal(cardPub.status, 200);
        assert.equal(OI.offsetIndexMetrics().builds, 1, 'card publish extends offset index without full rebuild');
        const cardsList = await get(`/api/sessions/${pubId}/cards`);
        const pubCard = (0, test_types_js_1.records)(cardsList.body.cards).find(c => c.token === cardPub.body.token);
        assert.equal(pubCard?.anchorMessageIndex, 900);
        await del(`/api/pages/${cardPub.body.token}`);
        fs.appendFileSync(pubFile, JSON.stringify({ type: 'message', id: 'm902', parentId: 'm901', timestamp: '2026-12-24T11:00:06.000Z', message: { role: 'user', content: 'two more' } }) + '\n');
        const revRes = await fetch(`${base}/api/sessions/${pubId}/reviews`, { method: 'POST', headers: reviewHeaders, body: JSON.stringify(reviewBody) });
        assert.equal(revRes.status, 201);
        assert.equal(OI.offsetIndexMetrics().builds, 1, 'review create extends offset index without full rebuild');
        const revJson = (0, test_types_js_1.record)(await revRes.json());
        assert.equal((0, test_types_js_1.record)(revJson.review).anchorMessageIndex, 901);
        // Mid-build client disconnect aborts the waiter before the build completes without leaking inFlight.
        SF.resetCaches();
        let abortedWhileActive = false;
        let disconnectReq;
        await runMidBuild(pubFile, () => {
            abortedWhileActive = OI.offsetIndexMetrics().inFlight > 0;
            disconnectReq?.destroy();
        }, () => new Promise(resolve => {
            disconnectReq = http.get(`${base}/api/sessions/${pubId}/messages?limit=5&view=client`);
            disconnectReq.on('error', () => resolve(new Response(null, { status: 499 })));
            disconnectReq.on('close', () => resolve(new Response(null, { status: 499 })));
        }));
        for (let i = 0; i < 100 && OI.offsetIndexMetrics().inFlight > 0; i++)
            await new Promise(r => setTimeout(r, 10));
        assert.equal(abortedWhileActive, true);
        assert.equal(OI.offsetIndexMetrics().inFlight, 0);
        // pd-8zc6 over HTTP: damaged toolResult cut off at "}" with writer continuing from it returns 200 matching sync, including on later extends.
        const dmgId = '2026-12-24T12-30-00-dmghttp1';
        const dmgFile = path.join(sessionDir, `${dmgId}.jsonl`);
        const badLine = (id, parentId) => `{"type":"message","id":"${id}","parentId":"${parentId}","message":{"role":"toolResult","toolCallId":"tc_${id}","toolName":"bash","content":[{"type":"text","text":"${'z'.repeat(600)}"}\n`;
        try {
            fs.writeFileSync(dmgFile, [
                JSON.stringify({ type: 'session', version: 3, id: dmgId, cwd: realCwd, timestamp: '2026-12-24T12:30:00.000Z' }) + '\n',
                JSON.stringify({ type: 'message', id: 'u1', parentId: null, timestamp: '2026-12-24T12:30:01.000Z', message: { role: 'user', content: 'first' } }) + '\n',
                badLine('bad1', 'u1'),
                JSON.stringify({ type: 'message', id: 'u2', parentId: 'bad1', timestamp: '2026-12-24T12:30:02.000Z', message: { role: 'user', content: 'continued' } }) + '\n',
            ].join(''));
            await get('/api/sessions');
            delete process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES;
            SF.resetCaches();
            const sync1 = await get(`/api/sessions/${dmgId}/messages?limit=50&view=client`);
            assert.equal(sync1.status, 200);
            process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES = '0';
            SF.resetCaches();
            const idx1 = await get(`/api/sessions/${dmgId}/messages?limit=50&view=client`);
            assert.equal(idx1.status, 200);
            assert.deepStrictEqual(idx1.body, sync1.body);
            const buildsAfterFirst = OI.offsetIndexMetrics().builds;
            fs.appendFileSync(dmgFile, badLine('bad2', 'u2')
                + JSON.stringify({ type: 'message', id: 'u3', parentId: 'bad2', timestamp: '2026-12-24T12:30:03.000Z', message: { role: 'user', content: 'continued2' } }) + '\n');
            const idx2 = await get(`/api/sessions/${dmgId}/messages?limit=50&view=client`);
            assert.equal(idx2.status, 200);
            assert.equal(OI.offsetIndexMetrics().builds, buildsAfterFirst, 'later damaged append extends with slow parse without rebuilding');
            delete process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES;
            SF.resetCaches();
            const sync2 = await get(`/api/sessions/${dmgId}/messages?limit=50&view=client`);
            assert.deepStrictEqual(idx2.body, sync2.body);
        }
        finally {
            process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES = '0';
            fs.rmSync(dmgFile, { force: true });
        }
    }
    finally {
        fs.readSync = origRead;
        if (prevMin === undefined)
            delete process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES;
        else
            process.env.PI_DISH_OFFSET_INDEX_MIN_BYTES = prevMin;
        fs.rmSync(privFile, { force: true });
        fs.rmSync(pubFile, { force: true });
        fs.rmSync(pubFlippedPriv, { force: true });
        fs.rmSync(cardFile, { force: true });
        fs.rmSync(path.join(tmpHome, '.pi', 'dish', 'private-pin.json'), { force: true });
        SF.resetCaches();
        await get('/api/sessions');
    }
});
test('large unindexed or branched session stays listed in /api/sessions with indexing:true while /messages opens immediately', async () => {
    const SI = require('../lib/session-index.js');
    const prevAsync = process.env.PI_DISH_INDEX_ASYNC_BYTES;
    const sessionDir = path.join(tmpHome, '.pi', 'agent', 'sessions', '--home-user-proj--');
    fs.mkdirSync(sessionDir, { recursive: true });
    const id = '2026-12-24T14-00-00-large2b';
    const file = path.join(sessionDir, `${id}.jsonl`);
    try {
        const lines = [
            JSON.stringify({ type: 'session', version: 3, id, cwd: realCwd, timestamp: '2026-12-24T14:00:00.000Z' }),
            JSON.stringify({ type: 'message', id: 'l1', parentId: null, timestamp: '2026-12-24T14:00:01.000Z', message: { role: 'user', content: [{ type: 'text', text: 'first large turn ' + 'x'.repeat(300_000) }] } }),
            JSON.stringify({ type: 'message', id: 'l2', parentId: 'l1', timestamp: '2026-12-24T14:00:02.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'reply ' + 'y'.repeat(300_000) }] } }),
        ];
        fs.writeFileSync(file, lines.join('\n') + '\n');
        SI.resetForTests();
        process.env.PI_DISH_INDEX_ASYNC_BYTES = '1024';
        // First scan enqueues async re-index and still lists the session immediately while /messages opens without waiting.
        const list1 = await get('/api/sessions');
        assert.equal(list1.status, 200);
        const prevRows1 = (0, test_types_js_1.records)(list1.body.previous);
        const listed1 = prevRows1.find(r => r.id === id);
        assert.ok(listed1, 'large session with missing saved index is still listed immediately, never silently missing');
        const msgRes = await get(`/api/sessions/${id}/messages?limit=10&view=client`);
        assert.equal(msgRes.status, 200);
        assert.equal(msgRes.body.totalMessages, 2);
        await SI.waitForReindex();
        const list2 = await get('/api/sessions');
        assert.equal(list2.status, 200);
        assert.equal(list2.body.indexing, false, 'indexing clears once chunked re-index finishes');
        const listed2 = (0, test_types_js_1.records)(list2.body.previous).find(r => r.id === id);
        assert.equal((0, test_types_js_1.present)(listed2).messageCount, 1);
        // Trigger a branch on the indexed large file: /api/sessions keeps saved info + indexing:true, then refreshes.
        fs.appendFileSync(file, JSON.stringify({
            type: 'message', id: 'l3', parentId: 'l1', timestamp: '2026-12-24T14:00:05.000Z',
            message: { role: 'user', content: [{ type: 'text', text: 'branched http prompt' }] },
        }) + '\n');
        const origNow = performance.now.bind(performance);
        let fakeNow = origNow();
        performance.now = () => (fakeNow += 10);
        try {
            const listBranch = await get('/api/sessions');
            assert.equal(listBranch.status, 200);
            assert.equal(listBranch.body.indexing, true, 'branched large file sets indexing:true so sidebar refreshes automatically');
            const listedBranch = (0, test_types_js_1.records)(listBranch.body.previous).find(r => r.id === id);
            assert.ok(listedBranch, 'branched large session remains listed with saved info');
            const msgDuring = await get(`/api/sessions/${id}/messages?limit=10&view=client`);
            assert.equal(msgDuring.status, 200, '/messages stays fast and readable during re-index');
        }
        finally {
            performance.now = origNow;
        }
        await SI.waitForReindex();
        const listDone = await get('/api/sessions');
        assert.equal(listDone.body.indexing, false);
        assert.equal((0, test_types_js_1.present)((0, test_types_js_1.records)(listDone.body.previous).find(r => r.id === id)).messageCount, 2);
    }
    finally {
        if (prevAsync === undefined)
            delete process.env.PI_DISH_INDEX_ASYNC_BYTES;
        else
            process.env.PI_DISH_INDEX_ASYNC_BYTES = prevAsync;
        fs.rmSync(file, { force: true });
        SI.resetForTests();
        await get('/api/sessions');
    }
});
test('always-failing large file stays listed during backoff and active-only list reports indexing:true while re-indexing', async () => {
    const SI = require('../lib/session-index.js');
    const prevAsync = process.env.PI_DISH_INDEX_ASYNC_BYTES;
    const prevRetry = process.env.PI_DISH_INDEX_RETRY_BASE_MS;
    const sessionDir = path.join(tmpHome, '.pi', 'agent', 'sessions', '--home-user-proj--');
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.mkdirSync(registryDir, { recursive: true });
    const failId = '2026-12-24T15-00-00-failbackoff';
    const failFile = path.join(sessionDir, `${failId}.jsonl`);
    const activeId = '2026-12-24T15-00-01-activeidx';
    const activeFile = path.join(sessionDir, `${activeId}.jsonl`);
    const socketPath = path.join(tmpHome, 'active-reindex-guard.sock');
    const registryPath = path.join(registryDir, 'active-reindex-guard.json');
    const origOpen = fs.openSync;
    const origNow = performance.now.bind(performance);
    let bridge = null;
    const bridgeSockets = new Set();
    try {
        fs.writeFileSync(failFile, JSON.stringify({ type: 'session', version: 3, id: failId, cwd: realCwd, timestamp: '2026-12-24T15:00:00.000Z' }) + '\n'
            + JSON.stringify({ type: 'message', id: 'f1', parentId: null, timestamp: '2026-12-24T15:00:01.000Z', message: { role: 'user', content: [{ type: 'text', text: 'x'.repeat(20_000) }] } }) + '\n');
        SI.resetForTests();
        process.env.PI_DISH_INDEX_ASYNC_BYTES = '1024';
        process.env.PI_DISH_INDEX_RETRY_BASE_MS = '60000';
        // 1. Failing large file: listed during attempt AND still listed during backoff (no flicker).
        fs.openSync = ((...args) => {
            if (args[0] === failFile && args[1] === 'r')
                throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
            return origOpen(...args);
        });
        const duringAttempt = await get('/api/sessions');
        assert.equal(duringAttempt.status, 200);
        assert.ok((0, test_types_js_1.records)(duringAttempt.body.previous).find(r => r.id === failId), 'listed during failed attempt');
        await SI.waitForReindex(failFile);
        const duringBackoff = await get('/api/sessions');
        assert.equal(duringBackoff.status, 200);
        assert.equal(duringBackoff.body.indexing, false, 'backoff clears indexing flag');
        assert.ok((0, test_types_js_1.records)(duringBackoff.body.previous).find(r => r.id === failId), 'failing large file stays listed during backoff');
        // Shrinking a failing file below the async threshold must drop its placeholder row.
        fs.writeFileSync(failFile, JSON.stringify({ type: 'session', version: 3, id: failId, cwd: realCwd }) + '\n');
        const afterShrink = await get('/api/sessions');
        assert.equal(afterShrink.status, 200);
        assert.equal((0, test_types_js_1.records)(afterShrink.body.previous).find(r => r.id === failId), undefined, 'shrunk failing file drops placeholder row');
        fs.openSync = origOpen;
        // 2. Active-only list (/api/sessions?active=1) sets indexing:true while an active session is re-indexing.
        const bigRow = JSON.stringify({ type: 'message', id: 'a1', parentId: null, timestamp: '2026-12-24T15:00:02.000Z', message: { role: 'user', content: [{ type: 'text', text: 'a'.repeat(600_000) }] } }) + '\n';
        fs.writeFileSync(activeFile, JSON.stringify({ type: 'session', version: 3, id: activeId, cwd: realCwd, timestamp: '2026-12-24T15:00:01.000Z' }) + '\n' + bigRow.repeat(2));
        const identity = (0, test_types_js_1.present)(processIdentity(process.pid));
        const claim = {
            protocolVersion: 2, harnessId: 'pi', nativeSessionId: activeId, sessionId: activeId,
            sessionFile: activeFile, cwd: realCwd, bridgeInstanceId: 'active-reindex-guard', instanceId: 'active-reindex-guard',
            socketPath, pid: identity.pid, startTime: identity.startTime, spawnToken: null, capabilities: {},
        };
        bridge = net.createServer(sock => {
            bridgeSockets.add(sock);
            sock.on('close', () => bridgeSockets.delete(sock));
            sock.write(JSON.stringify({ type: 'hello', ...claim }) + '\n');
        });
        await new Promise((resolve, reject) => { bridge.once('error', reject); bridge.listen(socketPath, resolve); });
        fs.writeFileSync(registryPath, JSON.stringify(claim));
        invalidateRegistryCache();
        let fakeNow = origNow();
        performance.now = () => (fakeNow += 10);
        const activeWhile = await get('/api/sessions?active=1');
        performance.now = origNow;
        assert.equal(activeWhile.status, 200);
        assert.ok((0, test_types_js_1.records)(activeWhile.body.active).find(r => r.id === activeId), 'active session listed');
        assert.equal(activeWhile.body.indexing, true, 'active-only list reports indexing:true while active session re-indexes');
        await SI.waitForReindex(activeFile);
        const activeDone = await get('/api/sessions?active=1');
        assert.equal(activeDone.body.indexing, false, 'active-only list clears indexing once re-index completes');
    }
    finally {
        fs.openSync = origOpen;
        performance.now = origNow;
        if (prevAsync === undefined)
            delete process.env.PI_DISH_INDEX_ASYNC_BYTES;
        else
            process.env.PI_DISH_INDEX_ASYNC_BYTES = prevAsync;
        if (prevRetry === undefined)
            delete process.env.PI_DISH_INDEX_RETRY_BASE_MS;
        else
            process.env.PI_DISH_INDEX_RETRY_BASE_MS = prevRetry;
        fs.rmSync(registryPath, { force: true });
        invalidateRegistryCache();
        for (const sock of bridgeSockets)
            sock.destroy();
        if (bridge)
            await new Promise(resolve => bridge.close(() => resolve()));
        fs.rmSync(socketPath, { force: true });
        fs.rmSync(failFile, { force: true });
        fs.rmSync(activeFile, { force: true });
        SI.resetForTests();
        await get('/api/sessions');
    }
});
