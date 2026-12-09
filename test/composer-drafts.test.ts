import test = require('node:test');
import crypto = require('node:crypto');
import assert = require('node:assert/strict');
import type { ChildProcess } from 'node:child_process';
import { fork } from 'node:child_process';
import fs = require('node:fs');
import path = require('node:path');
import { createTestTempDir, sanitizeTestEnv } from './test-env.js';
import { record } from './test-types.js';
const { createComposerDraftHandlers, MAX_DRAFT_BYTES } = require('../lib/composer-drafts');

const LIVE = '2026-12-09T00-00-00-draft-live';
const CLOSED = '2026-12-09T00-01-00-draft-closed';
const PRIVATE = '2026-12-09T00-02-00-draft-private';
const CLIENT = { 'X-Pi-Dish-Client': '1' };

let home = '', base = '', child: ChildProcess | null = null, serverLog = '';
test.before(async () => {
  home = createTestTempDir('pi-dish-drafts-');
  const sessions = path.join(home, '.pi/agent/sessions/project');
  const privateDir = path.join(home, '.local/state/pi-dish/private-sessions/pi');
  fs.mkdirSync(sessions, { recursive: true });
  fs.mkdirSync(privateDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(home, 'tmux'));
  const header = JSON.stringify({ type: 'session', cwd: '/fixture/project', timestamp: '2026-12-09T00:00:00.000Z' }) + '\n';
  for (const id of [LIVE, CLOSED]) fs.writeFileSync(path.join(sessions, `${id}.jsonl`), header);
  fs.writeFileSync(path.join(privateDir, `${PRIVATE}.jsonl`), header);
  child = fork(path.join(__dirname, 'fixtures/browser-server.js'), [], {
    env: { ...sanitizeTestEnv(), HOME: home, TMUX_TMPDIR: path.join(home, 'tmux'), PI_DISH_TEST_LIVE_SESSION: LIVE },
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  child.stderr!.on('data', (chunk: Buffer) => { serverLog += chunk.toString(); });
  base = await new Promise<string>((resolve, reject) => {
    child!.once('exit', code => reject(new Error(`fixture server exited (${code})`)));
    child!.once('message', message => resolve(String(record(message).base)));
  });
});
test.after(() => { child?.kill('SIGKILL'); });

const url = (id: string) => `${base}/api/sessions/${id}/draft`;
const get = (id: string, headers: Record<string, string> = CLIENT) => fetch(url(id), { headers });
const put = (id: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(url(id), { method: 'PUT', headers: { 'Content-Type': 'application/json', ...CLIENT, ...headers }, body: JSON.stringify(body) });
const draftFiles = () => { try { return fs.readdirSync(path.join(home, '.pi/dish/drafts')); } catch { return []; } };

test('the host advertises drafts and refuses requests without the client header or a known session', async () => {
  const host = record(await (await fetch(`${base}/api/host`)).json());
  assert.equal(record(host.capabilities).composerDraftsV1, true);
  assert.equal((await get(LIVE, {})).status, 403);
  assert.equal((await fetch(url(LIVE), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{"text":"x","baseRev":""}' })).status, 403);
  assert.equal((await get('2026-12-09T09-09-09-nowhere')).status, 404);
});

test('a save names the revision it replaces; a stale one gets 409 with the stored draft', async () => {
  assert.deepEqual(await (await get(LIVE)).json(), { text: '', rev: '', updatedAt: null });
  const first = record(await (await put(LIVE, { text: 'from the laptop', baseRev: '' })).json());
  assert.equal(first.text, 'from the laptop');
  assert.ok(typeof first.rev === 'string' && first.rev.length > 0);
  const [file] = draftFiles();
  assert.equal(fs.statSync(path.join(home, '.pi/dish/drafts', file!)).mode & 0o777, 0o600);
  assert.equal(record(await (await get(LIVE)).json()).text, 'from the laptop');

  const stale = await put(LIVE, { text: 'from the phone', baseRev: '' });
  assert.equal(stale.status, 409);
  const conflict = record(await stale.json());
  assert.equal(conflict.conflict, true);
  assert.equal(record(conflict.draft).text, 'from the laptop');
  assert.equal(record(conflict.draft).rev, first.rev);

  const second = record(await (await put(LIVE, { text: 'from the phone', baseRev: first.rev })).json());
  assert.notEqual(second.rev, first.rev);
  assert.equal((await put(LIVE, { text: 'late laptop', baseRev: first.rev })).status, 409);
  assert.deepEqual(await (await put(LIVE, { text: '  ', baseRev: second.rev })).json(), { text: '', rev: '', updatedAt: null });
  assert.equal(record(await (await get(LIVE)).json()).rev, '');
  assert.deepEqual(draftFiles(), []);
});

test('oversized and malformed saves are refused', async () => {
  assert.equal((await put(LIVE, { text: 'é'.repeat(MAX_DRAFT_BYTES / 2 + 1), baseRev: '' })).status, 413);
  assert.equal((await put(LIVE, { text: 7, baseRev: '' })).status, 400);
  assert.equal(record(await (await get(LIVE)).json()).rev, '');
});

test('an accepted prompt equal to the stored draft clears it; another prompt leaves it', async () => {
  const saved = record(await (await put(LIVE, { text: 'ship the parser', baseRev: '' })).json());
  const send = (message: string) => fetch(`${base}/api/sessions/${LIVE}/prompt`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message }),
  });
  assert.equal((await send('something else')).status, 200);
  assert.equal(record(await (await get(LIVE)).json()).rev, saved.rev);
  assert.equal((await send('  ship the parser\n')).status, 200);
  assert.equal(record(await (await get(LIVE)).json()).rev, '');
});

test('private session drafts never reach the host, locked or unlocked', async () => {
  assert.equal((await get(PRIVATE)).status, 404);
  assert.equal((await put(PRIVATE, { text: 'secret', baseRev: '' })).status, 404);
  const json = { 'Content-Type': 'application/json' };
  assert.equal((await fetch(`${base}/api/private-sessions/pin`, { method: 'PUT', headers: json, body: '{"pin":"4321"}' })).status, 200);
  const unlocked = record(await (await fetch(`${base}/api/private-sessions/unlock`, { method: 'POST', headers: json, body: '{"pin":"4321"}' })).json());
  const unlock = { 'x-pi-dish-private-unlock': String(unlocked.token) };
  assert.equal((await get(PRIVATE, { ...CLIENT, ...unlock })).status, 403);
  assert.equal((await put(PRIVATE, { text: 'secret', baseRev: '' }, unlock)).status, 403);
  assert.deepEqual(draftFiles(), []);
});

test('an unreadable store is a content-free error, never an empty draft, and never fails an accepted prompt', async () => {
  const dir = path.join(home, '.pi/dish/drafts');
  const file = path.join(dir, `${crypto.createHash('sha256').update(LIVE).digest('hex').slice(0, 32)}.json`);
  fs.mkdirSync(dir, { recursive: true });
  const malformed = ['SECRET-DRAFT not json', JSON.stringify({ sessionId: LIVE, text: 'SECRET-DRAFT', rev: '', updatedAt: 1 })];
  try {
    for (const contents of malformed) {
      fs.writeFileSync(file, contents);
      const read = await get(LIVE);
      assert.equal(read.status, 500);
      assert.deepEqual(await read.json(), { error: 'draft file unreadable' });
      assert.equal((await put(LIVE, { text: '', baseRev: '' })).status, 500);
      assert.equal(fs.readFileSync(file, 'utf8'), contents);
      const sent = await fetch(`${base}/api/sessions/${LIVE}/prompt`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: 'still delivered' }),
      });
      assert.equal(sent.status, 200);
    }
    // The log arrives on the child's stderr pipe; wait for that line rather than a fixed delay.
    for (let i = 0; i < 200 && !serverLog.includes('send-time clear'); i++) await new Promise(resolve => setImmediate(resolve));
    assert.match(serverLog, /\[drafts\] send-time clear: draft file unreadable/);
    assert.doesNotMatch(serverLog, /SECRET-DRAFT/);
  } finally { fs.rmSync(file, { force: true }); }
});

test('deleting a session deletes its draft', async () => {
  assert.equal((await put(CLOSED, { text: 'never sent', baseRev: '' })).status, 200);
  assert.equal(draftFiles().length, 1);
  assert.equal((await fetch(`${base}/api/sessions/${CLOSED}`, { method: 'DELETE' })).status, 200);
  assert.deepEqual(draftFiles(), []);
});

test('prune drops drafts untouched for 30 days and keeps recent ones', () => {
  const previous = process.env.HOME;
  const prunedHome = createTestTempDir('pi-dish-drafts-prune-');
  process.env.HOME = prunedHome;
  try {
    const dir = path.join(prunedHome, '.pi/dish/drafts');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'old.json'), '{}');
    fs.writeFileSync(path.join(dir, 'recent.json'), '{}');
    const old = (Date.now() - 31 * 24 * 60 * 60 * 1000) / 1000;
    fs.utimesSync(path.join(dir, 'old.json'), old, old);
    createComposerDraftHandlers({ sessionKnown: () => true, sessionPrivate: () => false }).prune();
    assert.deepEqual(fs.readdirSync(dir), ['recent.json']);
  } finally { process.env.HOME = previous; }
});
