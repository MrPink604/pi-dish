/**
 * The corpus walk shared between catalogs, and the exact-id lookup that needs
 * none: what may be reused, and every change that must still show at once.
 */
import test = require('node:test');
import assert = require('node:assert/strict');
import fs = require('node:fs');
import os = require('node:os');
import path = require('node:path');
import type { ApplicationRequest, ApplicationResponse } from '../lib/http-boundary.js';
import type { CatalogRuntime } from '../lib/session-catalog-runtime.js';
import { present, records } from './test-types.js';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-cat-'));
process.env.HOME = home;
delete process.env.XDG_STATE_HOME;
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

const discovery: typeof import('../lib/session-discovery') = require('../lib/session-discovery');
const { createSessionOwnership }: typeof import('../lib/session-ownership') = require('../lib/session-ownership');
const { createCatalogRuntime }: typeof import('../lib/session-catalog-runtime') = require('../lib/session-catalog-runtime');
const { createSessionBrowseHandlers }: typeof import('../lib/session-browse-handlers') = require('../lib/session-browse-handlers');
const { invalidateRegistryCache }: typeof import('../lib/bridge-session') = require('../lib/bridge-session');
const { recordLaunch }: typeof import('../lib/session-provenance') = require('../lib/session-provenance');
const { encodeSessionKey }: typeof import('../lib/session-key') = require('../lib/session-key');
const { nativeId }: typeof import('./test-types') = require('./test-types');
const { watchEventLoopDelay }: typeof import('../lib/event-loop-delay') = require('../lib/event-loop-delay');

const workspace = path.join(home, '.pi', 'agent', 'sessions', '--w--');
const ompWorkspace = path.join(home, '.omp', 'agent', 'sessions', '-w');
const privateRoot = path.join(home, '.local', 'state', 'pi-dish', 'private-sessions', 'pi');
const registry = path.join(home, '.pi', 'dish', 'sessions');
for (const dir of [workspace, ompWorkspace, privateRoot, registry]) fs.mkdirSync(dir, { recursive: true });

let walks = 0;
let failWalk = false;
const walk = discovery.discoverHarnessSessions;
discovery.discoverHarnessSessions = (...args) => {
  walks++;
  if (failWalk) throw new Error('walk failed');
  return walk(...args);
};
const walksDuring = (action: () => void) => { const before = walks; action(); return walks - before; };

/** Store directories look long untouched, so only a change made by the test itself counts as one. */
function settle(): void {
  const past = Date.now() / 1000 - 60;
  for (const dir of [path.dirname(workspace), workspace, path.dirname(ompWorkspace), ompWorkspace, privateRoot]) fs.utimesSync(dir, past, past);
}
function transcript(dir: string, id: string, extra: Record<string, unknown> = {}): string {
  const file = path.join(dir, `${id}.jsonl`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ type: 'session', id, cwd: home, timestamp: new Date().toISOString(), ...extra })}\n`
    + `${JSON.stringify({ type: 'message', message: { role: 'user', content: 'hello' } })}\n`);
  return file;
}
function goLive(id: string, sessionFile: string): () => void {
  const claim = path.join(registry, `${id}.json`);
  const socketPath = path.join(home, 'live.sock');
  fs.writeFileSync(socketPath, '');
  fs.writeFileSync(claim, JSON.stringify({ sessionId: id, socketPath, pid: process.pid, cwd: home, sessionFile, name: `Live ${id}` }));
  invalidateRegistryCache();
  return () => { fs.rmSync(claim); invalidateRegistryCache(); };
}
function newRuntime(): CatalogRuntime {
  return createCatalogRuntime({ ownership: createSessionOwnership({ onLive() {}, onRetired() {}, readSessionTailEntry() { return null; } }) });
}
const ids = (runtime: CatalogRuntime, includePrivate = false) => runtime.buildSessionCatalog({ includePrivate }).list.map(row => row.id as string);

test('catalogs close together share one walk, and access is decided for each', () => {
  transcript(workspace, 'public-one');
  transcript(privateRoot, 'private-one');
  settle();
  const runtime = newRuntime();
  assert.equal(walksDuring(() => {
    assert.deepEqual(ids(runtime, true).sort(), ['private-one', 'public-one']);
    assert.deepEqual(ids(runtime), ['public-one']);
    assert.notEqual(runtime.buildSessionCatalog().list[0], runtime.buildSessionCatalog().list[0], 'rows are not shared');
  }), 1);
});

test('a started, closed, renamed, deleted or newly private session shows in the next catalog', () => {
  transcript(workspace, 'steady');
  settle();
  const runtime = newRuntime();
  runtime.buildSessionCatalog();
  const row = (id: string) => runtime.buildSessionCatalog().list.find(session => session.id as string === id);

  const file = transcript(workspace, 'fresh');
  assert.equal(row('fresh')?.isActive, false, 'a transcript written by an unbridged agent');
  settle();
  runtime.buildSessionCatalog();
  const stop = goLive('fresh', file);
  assert.equal(row('fresh')?.isActive, true);
  stop();
  assert.equal(row('fresh')?.isActive, false);

  settle();
  runtime.buildSessionCatalog();
  assert.equal(walksDuring(() => {
    fs.appendFileSync(file, `${JSON.stringify({ type: 'session_info', name: 'Renamed' })}\n`);
    assert.equal(row('fresh')?.name, 'Renamed');
  }), 0, 'a rename needs no new walk');

  fs.renameSync(file, path.join(privateRoot, 'fresh.jsonl'));
  assert.equal(row('fresh'), undefined);
  assert.ok(ids(runtime, true).includes('fresh'));
  settle();
  runtime.buildSessionCatalog();
  fs.rmSync(path.join(privateRoot, 'fresh.jsonl'));
  assert.ok(!ids(runtime, true).includes('fresh'));
});

test('a walk is reused for five seconds at most, and a failed one never', t => {
  const parent = transcript(ompWorkspace, 'omp-parent').slice(0, -'.jsonl'.length);
  fs.mkdirSync(parent, { recursive: true });
  settle();
  const runtime = newRuntime();
  failWalk = true;
  t.mock.method(console, 'error', () => {});
  assert.deepEqual(ids(runtime), []);
  failWalk = false;
  assert.ok(ids(runtime).includes('steady'));

  // A subagent file of a session that is not live is the one change nothing reports.
  transcript(parent, 'Agent', { id: 'omp-child' });
  const child = encodeSessionKey('omp', nativeId('omp-child')) as string;
  const started = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: started + 4000 });
  assert.ok(!ids(runtime).includes(child));
  t.mock.timers.setTime(started + 6000);
  assert.ok(ids(runtime).includes(child));
});

test('an exact id resolves without a walk to the row a full catalog has', () => {
  transcript(workspace, 'boss');
  const worker = transcript(workspace, 'worker');
  transcript(workspace, 'fork', { parentSession: worker });
  recordLaunch('worker', 'boss');
  settle();
  const runtime = newRuntime();
  assert.equal(runtime.resolveExactSession('worker', false), null, 'nothing is known before the first walk');
  const full = runtime.buildSessionCatalog({ includePrivate: true });
  const same = (id: string) => assert.deepEqual(present(runtime.resolveExactSession(id, false)).session, full.byId.get(id as never), id);
  assert.equal(walksDuring(() => {
    same('worker');
    same('fork');
    assert.equal(runtime.resolveExactSession('work', false), null, 'a prefix needs the catalog');
    assert.equal(runtime.resolveExactSession('private-one', false), null, 'a locked caller is not told');
    assert.equal(runtime.resolveExactSession('private-one', true)?.session.private, true);
    assert.ok(!present(runtime.resolveExactSession('worker', false)).peerIds?.includes('private-one'));
    assert.equal(runtime.resolveExactSession(encodeSessionKey('omp', nativeId('omp-child')), false), null, 'a header id needs the whole store');
  }), 0);

  const stop = goLive('worker', worker);
  const live = present(runtime.resolveExactSession('worker', false)).session;
  assert.deepEqual(live, runtime.buildSessionCatalog().byId.get('worker' as never));
  assert.deepEqual([live.isActive, live.name, live.familyParentId], [true, 'Live worker', 'boss']);
  stop();
  assert.equal(runtime.resolveExactSession('worker', false)?.session.isActive, false);
  fs.rmSync(worker);
  assert.equal(runtime.resolveExactSession('worker', false), null);
});

test('an unlock revoked while a search yields hides private rows and their counts', async () => {
  const runtime = newRuntime();
  const run = async (route: 'list' | 'search', stillUnlocked: boolean) => {
    let checks = 0;
    const handlers = createSessionBrowseHandlers({
      catalog: runtime, hibernated: () => new Map(), privateUnlocked: () => checks++ === 0 || stillUnlocked,
    });
    let body: Record<string, unknown> = {};
    const res = { json(value: Record<string, unknown>) { body = value; } } as unknown as ApplicationResponse;
    await handlers[route]({ query: { q: 'private-one' } } as unknown as ApplicationRequest, res, error => { throw error; });
    return body;
  };
  assert.equal(records((await run('list', true)).previous).length, 1);
  assert.deepEqual((await run('list', false)).previous, []);
  assert.equal((await run('search', true)).total, 1);
  const revoked = await run('search', false);
  assert.deepEqual([revoked.results, revoked.total], [[], 0]);
});

test('a blocked event loop is logged once per ten seconds with its longest delay', () => {
  let at = 0;
  let tick = () => {};
  const lines: string[] = [];
  watchEventLoopDelay({ now: () => at, every: (_ms, run) => { tick = run; return { unref() {} }; }, log: line => lines.push(line) });
  const after = (ms: number) => { at += ms; tick(); };
  after(100); after(600);
  assert.deepEqual(lines, [], 'half a second is not over the limit');
  after(800);
  after(2460); after(900);
  assert.deepEqual(lines, ['{"event":"event-loop-delay","ms":700}']);
  for (let i = 0; i < 100; i++) after(100);
  assert.deepEqual(lines.slice(1), ['{"event":"event-loop-delay","ms":2360}']);
});
