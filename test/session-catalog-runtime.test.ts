/**
 * Refs answered while sessions change underneath must keep naming the session
 * they were given for, and a worker watch must never read another's answer.
 */
import test = require('node:test');
import assert = require('node:assert/strict');
import fs = require('node:fs');
import os = require('node:os');
import path = require('node:path');
import type { ApplicationRequest, ApplicationResponse } from '../lib/http-boundary.js';
import type { CatalogRuntime } from '../lib/session-catalog-runtime.js';
import { present, record, records } from './test-types.js';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-cat-'));
process.env.HOME = home;
delete process.env.XDG_STATE_HOME;
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

const discovery: typeof import('../lib/session-discovery') = require('../lib/session-discovery');
const { createSessionOwnership }: typeof import('../lib/session-ownership') = require('../lib/session-ownership');
const { createCatalogRuntime }: typeof import('../lib/session-catalog-runtime') = require('../lib/session-catalog-runtime');
const { createSessionBrowseHandlers }: typeof import('../lib/session-browse-handlers') = require('../lib/session-browse-handlers');
const { invalidateRegistryCache }: typeof import('../lib/bridge-session') = require('../lib/bridge-session');
const { createSessionRelationHandlers }: typeof import('../lib/session-relation-handlers') = require('../lib/session-relation-handlers');
const { stableSessionRef }: typeof import('../lib/helper-refs') = require('../lib/helper-refs');
const { sourceForIdentity }: typeof import('../lib/session-source') = require('../lib/session-source');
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
const walk = discovery.discoverHarnessSessions;
discovery.discoverHarnessSessions = (...args) => {
  walks++;
  return walk(...args);
};
const walksDuring = (action: () => void) => { const before = walks; action(); return walks - before; };

/** Store directories look long untouched, so nothing but the transcripts themselves shows that one changed. */
function settle(): void {
  const past = Date.now() / 1000 - 60;
  for (const dir of [path.dirname(workspace), workspace, path.dirname(ompWorkspace), ompWorkspace, privateRoot]) fs.utimesSync(dir, past, past);
}
/** A Pi subagent transcript, filed under a generic name and known by its header id alone. */
function nested(id: string): void {
  fs.renameSync(transcript(path.join(workspace, 'run-1'), 'x', { id }), path.join(workspace, 'run-1', 'session.jsonl'));
}
function transcript(dir: string, id: string, extra: Record<string, unknown> = {}): string {
  const file = path.join(dir, `${id}.jsonl`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ type: 'session', id, cwd: home, timestamp: new Date().toISOString(), ...extra })}\n`
    + `${JSON.stringify({ type: 'message', message: { role: 'user', content: 'hello' } })}\n`);
  return file;
}
function goLive(id: string, sessionFile: string, instance = id): () => void {
  const claim = path.join(registry, `${instance}.json`);
  const socketPath = path.join(home, `${instance.slice(-8)}.sock`);
  fs.writeFileSync(socketPath, '');
  fs.writeFileSync(claim, JSON.stringify({ sessionId: id, socketPath, pid: process.pid, cwd: home, sessionFile, name: `Live ${id}` }));
  invalidateRegistryCache();
  return () => { fs.rmSync(claim); invalidateRegistryCache(); };
}
function newRuntime(): CatalogRuntime {
  return createCatalogRuntime({ ownership: createSessionOwnership({ onLive() {}, onRetired() {}, readSessionTailEntry() { return null; } }) });
}
const OMP_NAME = '2026-12-01T00-00-00-000Z_01a2ccf1-1111-7000-8000-000000000001';
const OMP_ID = encodeSessionKey('omp', nativeId(OMP_NAME)) as string;
const THIEF = '01a2ccf1-2222-7000-8000-000000000002';

type Query = Record<string, string>;
/** The browse and relation routes over one runtime, as a server keeps it between requests. */
function client(runtime: CatalogRuntime, unlocked = false) {
  const ports = { catalog: runtime, privateUnlocked: () => unlocked };
  const browse = createSessionBrowseHandlers({ ...ports, hibernated: () => new Map() });
  const relation = createSessionRelationHandlers({ ...ports, resolveSessionCandidate: () => null });
  const call = async (handler: (req: ApplicationRequest, res: ApplicationResponse, next: (error?: unknown) => void) => unknown, query: Query, params: Query = {}) => {
    let status = 200;
    let body: Record<string, unknown> = {};
    const res = { status(code: number) { status = code; return res; }, json(value: Record<string, unknown>) { body = value; } };
    await handler({ query, params } as unknown as ApplicationRequest, res as unknown as ApplicationResponse, error => { throw error; });
    return { status, body };
  };
  return {
    list: async () => { const { body } = await call(browse.list, {}); return [...records(body.active), ...records(body.previous), ...records(body.children)]; },
    search: async (q: string) => records((await call(browse.search, { q })).body.results),
    related: async (id: string) => records((await call(relation.related, {}, { id })).body.relations).map(row => record(row.session)),
    resolve: async (id: string, query: Query = {}) => {
      const { status, body } = await call(browse.resolve, { id, ...query });
      const session = status === 200 ? record(body.session) : {};
      return { status, id: session.id, file: session.sessionFile, ref: body.ref };
    },
  };
}
const refOf = (rows: readonly Record<string, unknown>[], id: string) => stableSessionRef(id, rows.map(row => row.id));

test('refs from list and search keep naming their session after another takes the prefix', async () => {
  transcript(ompWorkspace, OMP_NAME);
  fs.mkdirSync(path.join(workspace, 'run-1'));
  settle();
  const http = client(newRuntime());
  assert.equal(refOf(await http.list(), OMP_ID), '01a2ccf1');
  await http.search('hello');

  nested(THIEF);
  for (const rows of [await http.list(), await http.search('hello')]) {
    assert.ok(rows.some(row => String(row.id).endsWith(THIEF)), 'the new transcript shows at once');
  }
  const ref = refOf(await http.list(), OMP_ID);
  assert.equal(ref, '2026-12-');
  assert.equal((await http.resolve(String(ref))).id, OMP_ID);
});

test('a resolved ref keeps naming its session after another takes the prefix', async () => {
  transcript(ompWorkspace, OMP_NAME);
  fs.mkdirSync(path.join(workspace, 'run-1'));
  settle();
  const http = client(newRuntime());
  assert.equal((await http.resolve(OMP_ID)).ref, '01a2ccf1');

  nested(THIEF);
  assert.equal((await http.resolve(OMP_ID)).ref, '2026-12-');
  assert.equal((await http.resolve('01a2ccf1-1111-7000-8000-000000000001')).id, OMP_ID);
  assert.equal((await http.resolve('01a2ccf1')).id, THIEF);
});

test('the id of a related row opens the related transcript after a child is replaced', async () => {
  const parent = transcript(ompWorkspace, 'omp-parent');
  const agents = parent.slice(0, -'.jsonl'.length);
  transcript(agents, 'Agent', { id: 'child-one' });
  settle();
  const http = client(newRuntime());
  const parentId = encodeSessionKey('omp', nativeId('omp-parent')) as string;
  const childOne = encodeSessionKey('omp', nativeId('child-one')) as string;
  const childTwo = encodeSessionKey('omp', nativeId('child-two')) as string;
  assert.deepEqual((await http.related(parentId)).map(row => row.id), [childOne]);

  const replaced = transcript(agents, 'Agent', { id: 'child-two' });
  assert.deepEqual((await http.related(parentId)).map(row => row.id), [childTwo]);
  const unrelated = transcript(ompWorkspace, 'child-one');
  assert.equal((await http.resolve(childTwo)).file, replaced);
  assert.equal((await http.resolve(childOne)).file, unrelated, 'the old id now opens another session');
});

test('only a watch poll for the full id of a live session skips the walk', async () => {
  const name = `2026-11-01T00-00-00-000Z_${THIEF}`;
  const stop = goLive(name, transcript(workspace, name));
  const http = client(newRuntime());
  const walked = async (id: string, query: Query) => {
    const before = walks;
    const answer = await http.resolve(id, query);
    return [answer.id, answer.ref, walks > before];
  };
  assert.deepEqual(await walked(name, { live: '1' }), [name, name, false]);
  assert.deepEqual(await walked(name, {}), [name, THIEF.slice(0, 8), true]);
  for (const alias of [THIEF, '01a2ccf1']) assert.deepEqual(await walked(alias, { live: '1' }), [name, THIEF.slice(0, 8), true]);
  stop();
  assert.deepEqual(await walked(name, { live: '1' }), [name, THIEF.slice(0, 8), true], 'a closed worker is looked up in full');
});

test('a live row in doubt is looked up in full', async () => {
  const http = client(newRuntime());
  const walked = async (id: string) => { const before = walks; assert.equal((await http.resolve(id, { live: '1' })).id, id); return walks > before; };
  nested(THIEF);
  const file = path.join(workspace, 'run-1', 'session.jsonl');
  goLive(THIEF, file);
  assert.equal(await walked(THIEF), false);

  nested('01a2ccf1-3333-7000-8000-000000000003');
  assert.equal(await walked(THIEF), true, 'the file now carries another session');
  fs.rmSync(file);
  assert.equal(await walked(THIEF), true, 'the file is gone, or not written yet');
  nested(THIEF);
  assert.equal(await walked(THIEF), false);
  goLive(THIEF, file, 'second');
  assert.equal(await walked(THIEF), true, 'two processes claim the session');
});

test('a locked watch poll is not told of a private worker', async () => {
  goLive('private-one', transcript(privateRoot, 'private-one'));
  const runtime = newRuntime();
  assert.equal((await client(runtime).resolve('private-one', { live: '1' })).status, 404);
  assert.equal((await client(runtime, true).resolve('private-one', { live: '1' })).id, 'private-one');
});

test('only a transcript found by its header id is turned down for naming another session', () => {
  const agents = transcript(ompWorkspace, 'omp-parent').slice(0, -'.jsonl'.length);
  const agent = transcript(agents, 'Agent', { id: 'child-two' });
  nested('child-two');
  const other = (harness: 'pi' | 'omp' | 'prime', native: string, file: string) =>
    discovery.transcriptNamesAnotherSession(sourceForIdentity(harness, nativeId(native), file));
  const generic = path.join(workspace, 'run-1', 'session.jsonl');
  assert.deepEqual([other('omp', 'child-two', agent), other('omp', 'child-one', agent)], [false, true]);
  assert.deepEqual([other('pi', 'child-two', generic), other('pi', 'child-one', generic)], [false, true]);

  const named = transcript(workspace, OMP_NAME, { id: THIEF });
  assert.equal(other('pi', OMP_NAME, named), false, 'a file name is the id, whatever the header says');
  assert.equal(other('pi', OMP_NAME.slice(25), named), false, 'a claim may use a shorter id than the file name');
  assert.equal(other('prime', 'roster-id', named), false, 'the Prime daemon names its roots');
  assert.equal(other('prime', 'roster-id', generic), false);

  const artifact = transcript(path.join(home, '.prime', 'agent', 'session-artifacts', 'root', 'sub-1'), 'a', { id: 'rlm-one' });
  fs.mkdirSync(path.join(home, '.prime', 'agent', 'sessions'), { recursive: true });
  const child = present(discovery.discoverHarnessSessions().candidates.find(row => row.nativeSessionId === nativeId('rlm-one')));
  assert.equal(discovery.transcriptNamesAnotherSession(child), false);
  fs.writeFileSync(artifact, `${JSON.stringify({ type: 'session', id: 'rlm-two' })}\n`);
  assert.equal(discovery.transcriptNamesAnotherSession(child), true, 'a Prime subagent is found by its header');

  for (const unwritten of ['', '{"type":"sess']) {
    fs.writeFileSync(generic, unwritten);
    assert.equal(other('pi', 'child-two', generic), false, 'a header still being written names no one');
  }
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
