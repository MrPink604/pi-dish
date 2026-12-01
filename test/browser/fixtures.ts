import { test as base, expect, type Locator, type Route, type TestInfo } from '@playwright/test';
import type { ChildProcess } from 'node:child_process';
import { fork } from 'node:child_process';
import { on } from 'node:events';
import fs = require('node:fs');
import path = require('node:path');
import { createTestTempDir, sanitizeTestEnv } from '../test-env.js';
import { record as isRecord } from '../../lib/helper-values.js';
import type { SessionEntry } from '../../src/browser/session-state.js';
import { installFixtureApp } from '../fixtures/browser-app.js';

const ROOT = '2026-09-09T00-00-00-shared-root';
const CHILD = '2026-09-09T00-01-00-shared-child';

export interface BrowserHost {
  home: string;
  label: string;
  token: string;
  child: ChildProcess;
  commands: Record<string, unknown>[];
  emit(event: string, data: unknown, entry?: unknown): boolean;
  /** Destroys accepted SSE responses server-side, like a dropped mobile socket. */
  killStreams(): Promise<number>;
  base: string;
  hostId: string;
}
export interface FleetFixture {
  self: BrowserHost;
  peer: BrowserHost;
  select(host: BrowserHost, id?: string): Promise<unknown>;
  row(host: BrowserHost, id?: string): Locator;
}
interface BrowserFixtures {
  liveSessions: boolean;
  instrumentApp: boolean;
  fleet: FleetFixture;
}

interface StoppingHost { home: string; child?: ChildProcess }

function requiredRoute(route: Route | null | undefined): Route {
  if (!route) throw new Error('Expected a held Playwright route');
  return route;
}

// Holds the next matching request so the test can change selection first.
function heldRoute(): { readonly received: Promise<Route>; hold(route: Route): void } {
  let settle!: (route: Route) => void;
  const received = new Promise<Route>(resolve => { settle = resolve; });
  return { received, hold: route => settle(route) };
}


async function startHost(label: 'self' | 'peer', logs: string[], started: StoppingHost[], liveSessions: boolean, compileCache: string): Promise<BrowserHost> {
  const home = createTestTempDir('pi-dish-browser-');
  const token = `browser-fixture-${label}`;
  const stopping: StoppingHost = { home };
  started.push(stopping); // Register before setup so partial failures also clean up.
  const dish = path.join(home, '.pi/dish');
  fs.mkdirSync(dish, { recursive: true });
  if (label === 'peer') fs.writeFileSync(path.join(dish, 'token'), token);
  const dir = path.join(home, '.pi/agent/sessions/project');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(home, 'tmux'));
  for (const id of [ROOT, CHILD]) {
    const header: Record<string, unknown> = { type: 'session', cwd: '/fixture/project', timestamp: '2026-09-09T00:00:00.000Z' };
    if (id === CHILD) header.parentSession = path.join(dir, `${ROOT}.jsonl`);
    fs.writeFileSync(path.join(dir, `${id}.jsonl`), [
      header,
      { type: 'message', message: { role: 'user', content: `${label} ${id === ROOT ? 'root' : 'child'} transcript` } },
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
  }
  const child = fork(path.join(__dirname, '../fixtures/browser-server.js'), [compileCache], {
    env: { ...sanitizeTestEnv(), HOME: home, TMUX_TMPDIR: path.join(home, 'tmux'),
      PI_DISH_INDEX_SYNC_BUDGET: '1000',
      ...(liveSessions ? { PI_DISH_TEST_LIVE_SESSION: ROOT } : {}),
      PI_DISH_OMP_COMMAND: `${process.execPath} ${path.join(__dirname, '../fixtures/fake-omp-export.js')}` },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  stopping.child = child;
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on('data', (data: Buffer) => logs.push(`${label}: ${data}`));
  }
  const commands: Record<string, unknown>[] = [];
  child.on('message', (event: unknown) => {
    if (!isRecord(event)) throw new Error('Browser host sent an invalid event');
    if (event.type === 'command') {
      if (!isRecord(event.message)) throw new Error('Browser host sent an invalid command');
      commands.push(event.message);
    }
  });
  const emit = (event: string, data: unknown, entry?: unknown): boolean => child.send({ event, data, entry });
  async function killStreams(): Promise<number> {
    const replies = on(child, 'message', { signal: AbortSignal.timeout(5000) });
    child.send({ control: 'kill-streams' });
    for await (const [reply] of replies) {
      if (isRecord(reply) && reply.type === 'streams-killed' && typeof reply.count === 'number') return reply.count;
    }
    throw new Error(`${label} closed before acknowledging the SSE drop`);
  }
  const base = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} startup timed out`)), 15000);
    const failed = (err: Error) => { clearTimeout(timer); reject(err); };
    child.once('error', failed);
    child.once('exit', (code) => failed(new Error(`${label} exited (${code})`)));
    child.once('message', (message: unknown) => { if (!isRecord(message) || typeof message.base !== 'string') return failed(new Error(`${label} returned an invalid base URL`)); clearTimeout(timer); resolve(message.base); });
  });
  const response = await fetch(`${base}/api/host`);
  if (!response.ok) throw new Error(`${label} descriptor: ${response.status}`);
  const descriptor: unknown = await response.json();
  if (!isRecord(descriptor)) throw new Error(`${label} descriptor is invalid`);
  if (typeof descriptor.hostId !== 'string') throw new Error(`${label} descriptor lacks hostId`);
  return { home, label, token, child, commands, emit, killStreams, base, hostId: descriptor.hostId };
}

async function stopHost(host: StoppingHost): Promise<void> {
  const child = host.child;
  if (child && child.exitCode === null && child.signalCode === null) {
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
      child.kill('SIGTERM');
    });
  }
  fs.rmSync(host.home, { recursive: true, force: true });
}

interface HostResources { logs: string[]; close(): Promise<void> }
interface PendingFleet extends HostResources {
  liveSessions: boolean;
  ready: Promise<{ self: BrowserHost; peer: BrowserHost } | { error: unknown }>;
}

// A worker can boot the next pair while its current test drives the page.
// Each pair is handed out once; there is no reset/reuse of a running server.
function prepareFleet(liveSessions: boolean, compileCache: string): PendingFleet {
  const hosts: StoppingHost[] = [], logs: string[] = [];
  const ready = Promise.all([
    startHost('self', logs, hosts, liveSessions, compileCache),
    startHost('peer', logs, hosts, liveSessions, compileCache),
  ]).then(([self, peer]) => ({ self, peer }), (error: unknown) => ({ error }));
  return { liveSessions, ready, logs, async close() { await Promise.all(hosts.map(stopHost)); } };
}

interface WorkerFixtures {
  freshFleet(liveSessions: boolean): Promise<HostResources & { self: BrowserHost; peer: BrowserHost }>;
}

const test = base.extend<BrowserFixtures, WorkerFixtures>({
  freshFleet: [async ({}, use) => {
    const compileCache = createTestTempDir('pi-dish-browser-');
    let spare: PendingFleet | undefined;
    try {
      await use(async liveSessions => {
        if (spare && spare.liveSessions !== liveSessions) {
          await spare.close();
          spare = undefined;
        }
        const current = spare ??= prepareFleet(liveSessions, compileCache);
        const pair = await current.ready;
        if ('error' in pair) {
          await current.close();
          spare = undefined;
          throw new Error(`Fleet startup failed:\n${current.logs.join('')}`, { cause: pair.error });
        }
        spare = prepareFleet(liveSessions, compileCache);
        return { ...pair, logs: current.logs, close: current.close };
      });
    } finally {
      await spare?.close();
      fs.rmSync(compileCache, { recursive: true, force: true });
    }
  }, { scope: 'worker' }],
  liveSessions: [false, { option: true }],
  instrumentApp: [true, { option: true }],
  fleet: async ({ freshFleet, page, liveSessions, instrumentApp }, use, testInfo: TestInfo) => {
    const { self, peer, logs, close } = await freshFleet(liveSessions);
    const errors: string[] = [];
    page.on('pageerror', (error: Error) => errors.push(error.message));
    try {
      if (instrumentApp) await installFixtureApp(page);
      // The peer reads its origin allowlist on request. Both ephemeral ports
      // can be allocated by the servers themselves before either is visited.
      fs.writeFileSync(path.join(peer.home, '.pi/dish/settings.json'), JSON.stringify({ allowedOrigins: [self.base] }));
      await page.addInitScript(({ entry, instrumentApp }) => {
        // Tests that need registry/list facts replace the list snapshot through
        // its actual writer; mutation/transcript patches deliberately cannot.
        if (instrumentApp) window.fixtureSessionListPatch = (id: string, fields: Record<string, unknown>, host = fixtureApp.features.sessionState.sessionHostId(id)) => {
          const parts = new Map<string | null, { hostId: string | null; active: SessionEntry[]; previous: SessionEntry[] }>();
          for (const kind of ['active', 'previous'] as const) {
            for (const row of fixtureApp.features.sessionState.sessions[kind]) {
              const key = row.host || null;
              if (!parts.has(key)) parts.set(key, { hostId: key, active: [], previous: [] });
              const part = fixtureElement(parts.get(key), 'browser host session partition');
              part[kind].push(row.id === id && key === (host || null) ? { ...row, ...fields } : row);
            }
          }
          fixtureApp.features.sessionState.setSessionLists([...parts.values()]);
        };
        localStorage.setItem('pi-dish-hosts', JSON.stringify([entry]));
      }, { entry: { base: peer.base, hostId: peer.hostId, label: peer.label, token: peer.token }, instrumentApp });
      await page.goto(self.base);
      await page.locator('#tabAll').click();
      await expect(page.locator(`.session-item[data-id="${ROOT}"]`)).toHaveCount(2);
      const row = (host: BrowserHost, id = ROOT): Locator => page.locator(`.session-item[data-id="${id}"][data-host="${host.hostId}"]`);
      const select = async (host: BrowserHost, id = ROOT): Promise<unknown> => {
        if (instrumentApp) return page.evaluate(({ id, host }) => fixtureApp.features.sessionView.select(id, { host }), { id, host: host.hostId });
        await row(host, id).click();
        await expect(row(host, id)).toHaveClass(/\bactive\b/);
      };
      await use({ self, peer, select, row });
    } finally {
      await close();
      if (testInfo.status !== testInfo.expectedStatus) {
        await testInfo.attach('server-output', { body: logs.join(''), contentType: 'text/plain' });
      }
    }
  },
});

export { test, expect, ROOT, CHILD, requiredRoute, heldRoute };

