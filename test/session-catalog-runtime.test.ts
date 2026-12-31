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
test.beforeEach(() => {
  for (const dir of [workspace, ompWorkspace, privateRoot, registry]) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
  }
  invalidateRegistryCache();
});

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
  transcript(workspace, 'steady');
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
  transcript(privateRoot, 'private-one');
  transcript(transcript(ompWorkspace, 'omp-parent').slice(0, -'.jsonl'.length), 'Agent', { id: 'omp-child' });
  settle();
  const runtime = newRuntime();
  assert.equal(runtime.resolveExactSession('worker', false), null, 'nothing is known before the first walk');
  const full = runtime.buildSessionCatalog({ includePrivate: true });
  const same = (id: string) => assert.deepEqual(present(runtime.resolveExactSession(id, false)), full.byId.get(id as never), id);
  assert.equal(walksDuring(() => {
    same('worker');
    same('fork');
    assert.equal(runtime.resolveExactSession('work', false), null, 'a prefix needs the catalog');
    assert.equal(runtime.resolveExactSession('private-one', false), null, 'a locked caller is not told');
    assert.equal(runtime.resolveExactSession('private-one', true)?.private, true);
    assert.equal(runtime.resolveExactSession(encodeSessionKey('omp', nativeId('omp-child')), false), null, 'a header id needs the whole store');
  }), 0);

  const stop = goLive('worker', worker);
  const live = present(runtime.resolveExactSession('worker', false));
  assert.deepEqual(live, runtime.buildSessionCatalog().byId.get('worker' as never));
  assert.deepEqual([live.isActive, live.name, live.familyParentId], [true, 'Live worker', 'boss']);
  stop();
  assert.equal(runtime.resolveExactSession('worker', false)?.isActive, false);
  fs.rmSync(worker);
  assert.equal(runtime.resolveExactSession('worker', false), null);
});

/** `GET /api/sessions/resolve` for `ref`: the status, and the id and short ref it answered. */
function resolver(runtime: CatalogRuntime) {
  const handlers = createSessionBrowseHandlers({ catalog: runtime, hibernated: () => new Map(), privateUnlocked: () => false });
  return (ref: string): { status: number; id?: unknown; ref?: string } => {
    let status = 200;
    let body: { session?: Record<string, unknown>; ref?: string } = {};
    const res = { status(code: number) { status = code; return res; }, json(value: typeof body) { body = value; } };
    void handlers.resolve({ query: { id: ref } } as unknown as ApplicationRequest, res as unknown as ApplicationResponse, () => {});
    return { status, id: body.session?.id, ref: body.ref };
  };
}

test('a returned ref still means the same session after another takes its prefix', () => {
  const uuid = '01a2ccf1-1111-7000-8000-000000000001';
  transcript(ompWorkspace, `2026-12-01T00-00-00-000Z_${uuid}`);
  const run = path.join(workspace, 'run-1'); // Below what the shared walk's lifetime check stamps.
  fs.mkdirSync(run);
  settle();
  const runtime = newRuntime();
  const resolve = resolver(runtime);
  const id = encodeSessionKey('omp', nativeId(`2026-12-01T00-00-00-000Z_${uuid}`)) as string;
  assert.equal(resolve(id).ref, '01a2ccf1', 'the first lookup walks the stores');
  assert.equal(resolve('01a2ccf1').id, id);
  runtime.buildSessionCatalog();

  const thief = '01a2ccf1-2222-7000-8000-000000000002';
  fs.renameSync(transcript(run, 'x', { id: thief }), path.join(run, 'session.jsonl'));
  const again = present(resolve(id).ref);
  assert.equal(resolve(again).id, id);
  const byUuid = present(resolve(uuid).ref);
  assert.equal(resolve(byUuid).id, id, 'a lookup inside the shared walk\u2019s lifetime sees the new session');
  assert.equal(resolve('01a2ccf1').id, thief);
});

test('a second file claiming an id, or a replaced one, is seen by the next lookup', () => {
  const agents = transcript(ompWorkspace, 'omp-parent').slice(0, -'.jsonl'.length);
  const agent = transcript(agents, 'Agent', { id: 'child-one' });
  settle();
  const runtime = newRuntime();
  const resolve = resolver(runtime);
  const child = encodeSessionKey('omp', nativeId('child-one')) as string;
  assert.equal(resolve(child).status, 200);
  const copy = transcript(agents, 'Copy', { id: 'child-one' });
  assert.equal(resolve(child).status, 404);
  fs.rmSync(copy);
  fs.rmSync(agent);
  transcript(agents, 'Agent', { id: 'child-two' });
  assert.equal(resolve(child).status, 404);
  assert.equal(resolve(encodeSessionKey('omp', nativeId('child-two')) as string).status, 200);
});

test('an exact lookup keeps to the index sync budget', t => {
  transcript(workspace, 'unindexed');
  settle();
  const budget = process.env.PI_DISH_INDEX_SYNC_BUDGET;
  process.env.PI_DISH_INDEX_SYNC_BUDGET = '0';
  t.after(() => { if (budget === undefined) delete process.env.PI_DISH_INDEX_SYNC_BUDGET; else process.env.PI_DISH_INDEX_SYNC_BUDGET = budget; });
  const runtime = newRuntime();
  runtime.buildSessionCatalog();
  assert.equal(present(runtime.resolveExactSession('unindexed', false)).messageCount, 0, 'a header-only row, not a parsed transcript');
});

test('an unlock revoked while a search yields hides private rows and their counts', async () => {
  transcript(privateRoot, 'private-one');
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
