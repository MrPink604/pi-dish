import { errorMessage, nativeId as checkedNativeId, present, record, records, type TestRecord } from './test-types.js';
/**
 * Real-pi integration test: spawns the actual `pi` binary (skipped when not
 * installed) with the real pi-dish-bridge extension from this repo, in a temp
 * HOME whose models.json points pi at a fake Anthropic /v1/messages server —
 * so real agent turns run without touching a real API.
 *
 * This is the pi-upgrade canary. Every other suite fakes the bridge side of
 * the socket; this one exercises the seams that live *inside* pi and break
 * silently on pi version bumps:
 *   - bridge registration (registry entry + socket) from a real session_start
 *   - prompt → real agent turn → bridge event forwarding → SSE → JSONL
 *   - queue_update via the AgentSession prototype-capture patch
 *   - cancel_queued splicing pi's private queue arrays
 *   - navigate_tree through a self-primed command context (the bridge runs
 *     its /dish-prime via the captured AgentSession's prompt())
 *   - version skew: the bundled SDK (lib/pi-sdk.js — share export, branch
 *     summaries, model registry) must match the host pi that writes the
 *     session files; `npm test` goes red when the host upgrades past it
 *
 * Run with: npm test  (≈15s; set PI_DISH_SKIP_INTEGRATION=1 to skip)
 */
import test = require('node:test');
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import assert = require('node:assert');
import crypto = require('node:crypto');
import fs = require('node:fs');
import http = require('node:http');
import net = require('node:net');
import os = require('node:os');
import path = require('node:path');
import { spawn, execFileSync } from 'node:child_process';
import { getPiLaunchSpec } from '../lib/harness-launch-spec.js';

const { sseReader }: typeof import('./sse-reader') = require('./sse-reader')
const { splitSessionRefContext }: typeof import('../lib/helper-refs') = require('../lib/helper-refs')

// Deliberately long HOME: the default bridge socket path exceeds the
// conservative cross-platform sun_path limit. The explicit short override
// must let the real extension load and bind successfully.
// HOME must be set before resolving the pi launch spec so the alias lookup
// reads the (empty) temp HOME, not the developer's rc files.
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-int-'));
const tmpHome = path.join(tmpRoot, `long-home-${'x'.repeat(90)}`);
const socketDir = path.join(tmpRoot, 's');
fs.mkdirSync(tmpHome, { recursive: true });
// Existing private overrides are valid and must not be mutated by bridge init.
fs.mkdirSync(socketDir, { recursive: true, mode: 0o700 });
process.env.HOME = tmpHome;
// Private roots resolve from it: keep them inside the temp root, whatever the developer's environment sets.
process.env.XDG_STATE_HOME = path.join(tmpRoot, 'state');
process.env.PORT = '0';
process.env.PI_DISH_SOCKET_DIR = socketDir;
// Pi 1.5+ normalizes queued images when they are delivered. This PNG must be
// decodable and already within the inline limits so normalization leaves both
// its bytes and its text untouched; an undecodable image is replaced with an
// "[Image omitted: …]" hint, which would change the delivered message text.
const QUEUE_IMAGE_A = {
  mimeType: 'image/png',
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
};
const QUEUE_IMAGE_B = {
  mimeType: 'image/gif',
  data: 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==',
};

// Resolve the HOST pi like the server does. A bare `pi` here would hit
// node_modules/.bin first (npm prepends it under `npm test`), silently
// canary-ing the bundled — usually older — copy instead of the host.
const piSpec = getPiLaunchSpec();
// TMUX/TMUX_PANE are dropped: the bridge stamps them into its registry entry
// and renames that window after the session, which would rename the pane
// running the test suite.
const piEnv: NodeJS.ProcessEnv = { ...process.env, ...piSpec.env, TMUX: '', TMUX_PANE: '' };

let piOk = !process.env.PI_DISH_SKIP_INTEGRATION;
let hostPiVersion: string | null = null;
try {
  const out = execFileSync(piSpec.argv[0], [...piSpec.argv.slice(1), '--version'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000, env: piEnv });
  hostPiVersion = (out.match(/\d+\.\d+\.\d+\S*/g) || []).pop() || null;
} catch { piOk = false; }

// --- fake Anthropic endpoint -------------------------------------------------
// Streams a scripted reply for each /v1/messages request. Each test arms one
// HOLD request; compaction may make multiple summary requests carrying the same
// instructions, and later requests must not acquire another unreleased hold.
let holdRelease: (() => void) | null = null;
let holdArrived: (() => void) | null = null; // resolves when a HOLD request is being served
const sse = (res: http.ServerResponse, event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
const llm = http.createServer((req, res) => {
  let body = '';
  req.on('data', (chunk: Buffer) => { body += chunk.toString(); });
  req.on('end', async () => {
    if (!/\/messages/.test(req.url ?? '')) { res.writeHead(404); return res.end(); }
    let userText = '';
    try {
      const parsed = record(JSON.parse(body));
      const messages = records(parsed.messages);
      const lastUser = [...messages].reverse().find(message => message.role === 'user');
      const content = lastUser?.content;
      userText = typeof content === 'string'
        ? content
        : records(content).filter(block => block.type === 'text').map(block => String(block.text ?? '')).join('');
    } catch {}

    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    sse(res, 'message_start', { type: 'message_start', message: {
      id: 'msg_fake', type: 'message', role: 'assistant', content: [], model: 'fake-model',
      stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 },
    } });
    sse(res, 'content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    sse(res, 'content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'echo: ' } });

    if (holdArrived && /HOLD/.test(userText)) {
      await new Promise<void>(resolve => {
        holdRelease = resolve;
        if (holdArrived) { holdArrived(); holdArrived = null; }
      });
      holdRelease = null;
    }

    sse(res, 'content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: userText } });
    sse(res, 'content_block_stop', { type: 'content_block_stop', index: 0 });
    sse(res, 'message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } });
    sse(res, 'message_stop', { type: 'message_stop' });
    res.end();
  });
});

// --- temp HOME: models.json + the real bridge extension ----------------------
const agentDir = path.join(tmpHome, '.pi', 'agent');
const extDir = path.join(agentDir, 'extensions');
fs.mkdirSync(extDir, { recursive: true });
fs.symlinkSync(path.join(__dirname, '..', 'extensions', 'pi-dish-bridge'), path.join(extDir, 'pi-dish-bridge'));

const projDir = path.join(tmpHome, 'proj');
fs.mkdirSync(projDir, { recursive: true });

// Marker extension: appends a line on every evaluation, so the /reload test
// can prove extensions really re-evaluated (not just that the command 200'd).
const loadLog = path.join(tmpHome, 'ext-loads.log');
fs.mkdirSync(path.join(extDir, 'load-marker'), { recursive: true });
fs.writeFileSync(path.join(extDir, 'load-marker', 'index.ts'), [
  'import * as fs from "node:fs";',
  `export default function () { fs.appendFileSync(${JSON.stringify(loadLog)}, Date.now() + "\\n"); }`,
  '',
].join('\n'));
const extLoadCount = () => {
  try { return fs.readFileSync(loadLog, 'utf8').split('\n').filter(Boolean).length; } catch { return 0; }
};

const server: import('node:http').Server = require('../server.js');
const { getBridgeSession }: typeof import('../lib/bridge-session') = require('../lib/bridge-session')
const { processIdentity }: typeof import('../lib/process-identity') = require('../lib/process-identity')

let base = '';
let pi: ChildProcessWithoutNullStreams | null = null; // the spawned real-pi child
let piStdout: TestRecord[] = []; // parsed RPC JSONL lines from pi's stdout
let piStderr = '';
let sessionId = '';

const get = async (requestPath: string) => {
  const response = await fetch(base + requestPath);
  return { status: response.status, body: record(await response.json()) };
};
const post = async (requestPath: string, body: unknown) => {
  const response = await fetch(base + requestPath, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
  });
  return { status: response.status, body: record(await response.json().catch(() => ({}))) };
};
const eventName = (value: unknown): unknown => record(value).event;
const eventData = (value: unknown): TestRecord => record(record(value).data);
const messageText = (value: unknown): string => records(record(value).content)
  .filter(block => block.type === 'text').map(block => String(block.text ?? '')).join('');

async function waitFor<T>(fn: () => T | Promise<T>, timeout = 10000, label = 'condition'): Promise<T> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}\npi stderr:\n${piStderr}`);
    await new Promise<void>(resolve => setTimeout(resolve, 100));
  }
}

test.before(async () => {
  if (!piOk) return;
  if (!server.listening) await new Promise<void>(resolve => server.once('listening', resolve));
  const serverAddress = server.address();
  if (!serverAddress || typeof serverAddress === 'string') throw new Error('Test server lacks TCP address');
  base = `http://127.0.0.1:${serverAddress.port}`;

  await new Promise<void>((resolve, reject) => {
    llm.once('error', reject);
    llm.listen(0, '127.0.0.1', resolve);
  });
  const llmAddress = llm.address();
  if (!llmAddress || typeof llmAddress === 'string') throw new Error('Fake LLM lacks TCP address');
  fs.writeFileSync(path.join(agentDir, 'models.json'), JSON.stringify({
    providers: {
      fakeprov: {
        name: 'Fake Provider',
        baseUrl: `http://127.0.0.1:${llmAddress.port}`,
        apiKey: 'test-key',
        api: 'anthropic-messages',
        models: [{ id: 'fake-model', name: 'Fake Model', contextWindow: 200000, maxTokens: 8192 }],
      },
    },
  }, null, 2));

  // A tiny keep-recent window so the compaction test can compact the small
  // test session (the default 20k keeps everything and pi refuses with
  // "Nothing to compact"). Auto-compaction still never triggers: its
  // threshold is context-window-relative and this session stays tiny.
  fs.writeFileSync(path.join(agentDir, 'settings.json'), JSON.stringify({
    compaction: { keepRecentTokens: 1 },
  }, null, 2));

  pi = spawn(piSpec.argv[0], [...piSpec.argv.slice(1), '--mode', 'rpc', '--model', 'fakeprov/fake-model'], {
    cwd: projDir,
    env: { ...piEnv, HOME: tmpHome },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buf = '';
  pi.stdout.on('data', (chunk: Buffer) => {
    buf += chunk.toString();
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      try { piStdout.push(record(JSON.parse(line))); } catch {}
    }
  });
  pi.stderr.on('data', (chunk: Buffer) => { piStderr += chunk.toString(); });
  pi.on('error', () => { piOk = false; });
}, { timeout: 60000 });

test.after(async () => {
  if (pi && pi.exitCode === null) {
    pi.kill('SIGTERM');
    await new Promise<void>(resolve => { pi?.on('exit', () => resolve()); setTimeout(resolve, 3000); });
    if (pi.exitCode === null) pi.kill('SIGKILL');
  }
  llm.close();
  await new Promise<void>((resolve, reject) => server.close((error: Error | undefined) => error ? reject(error) : resolve()));
  // Session-index flushes are timer-backed and can finish just after the HTTP
  // listener closes. Retry ENOTEMPTY while removing the isolated HOME rather
  // than turning a skipped integration run into a teardown failure.
  fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

test('bundled pi SDK version matches the host pi', { skip: !piOk }, () => {
  const bundledPackage: unknown = require('../node_modules/@earendil-works/pi-coding-agent/package.json');
  const bundled = record(bundledPackage).version;
  if (typeof bundled !== 'string') throw new Error('Bundled Pi package lacks a version');
  assert.ok(hostPiVersion, 'could not parse a version from host pi --version output');
  assert.equal(bundled, hostPiVersion,
    `bundled pi SDK ${bundled} != host pi ${hostPiVersion} — lib/pi-sdk.js runs against the bundled copy `
    + `while sessions run the host, so share export / branch summaries drift from the session files. `
    + `Run: npm i @earendil-works/pi-coding-agent@${hostPiVersion} (or upgrade host pi), then re-run this canary.`);
});

async function bridgeConfigFailure(socketOverride: string | null) {
  const env: NodeJS.ProcessEnv = { ...piEnv, HOME: tmpHome };
  if (socketOverride === null) delete env.PI_DISH_SOCKET_DIR;
  else env.PI_DISH_SOCKET_DIR = socketOverride;
  const child = spawn(piSpec.argv[0], [...piSpec.argv.slice(1), '--mode', 'rpc', '--model', 'fakeprov/fake-model'], {
    cwd: projDir,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
  child.stdout.resume();
  try {
    const deadline = Date.now() + 10000;
    while (!/PI_DISH_SOCKET_DIR/.test(stderr) && child.exitCode === null && Date.now() < deadline) {
      await new Promise<void>(resolve => setTimeout(resolve, 100));
    }
    const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
    let childRegistered = false;
    try {
      childRegistered = fs.readdirSync(registryDir).some((name) => {
        try {
          return JSON.parse(fs.readFileSync(path.join(registryDir, name), 'utf8')).pid === child.pid;
        } catch {
          return false;
        }
      });
    } catch {}
    return { stderr, childRegistered };
  } finally {
    if (child.exitCode === null) child.kill('SIGTERM');
    await new Promise<void>(resolve => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', () => resolve());
      setTimeout(resolve, 3000);
    });
    if (child.exitCode === null) child.kill('SIGKILL');
  }
}

test('a long HOME without PI_DISH_SOCKET_DIR fails bridge startup with an actionable error', { skip: !piOk, timeout: 30000 }, async () => {
  const { stderr, childRegistered } = await bridgeConfigFailure(null);
  assert.match(stderr, /Unix socket path is \d+ bytes \(maximum 103\)/,
    `bridge should report the byte limit, got stderr:\n${stderr}`);
  assert.match(stderr, /Set PI_DISH_SOCKET_DIR to a short absolute directory/);
  assert.equal(childRegistered, false, 'over-limit bridge never writes a registry entry');
});

test('an existing shared PI_DISH_SOCKET_DIR is rejected without permission mutation', { skip: !piOk, timeout: 30000 }, async () => {
  const unsafeDir = path.join(tmpRoot, 'shared-socket-dir');
  fs.mkdirSync(unsafeDir, { recursive: true, mode: 0o755 });
  fs.chmodSync(unsafeDir, 0o755);
  const { stderr, childRegistered } = await bridgeConfigFailure(unsafeDir);
  assert.match(stderr, /PI_DISH_SOCKET_DIR is not a private usable directory/);
  assert.match(stderr, /mode is 0755, expected 0700/);
  assert.equal(childRegistered, false, 'unsafe override never writes a registry entry');
  assert.equal(fs.statSync(unsafeDir).mode & 0o777, 0o755,
    'bridge did not mutate the existing directory mode');
});

test('the real bridge migrates its owned default socket directory from 0755 to 0700', { skip: !piOk, timeout: 30000 }, async () => {
  const migrationHome = path.join(tmpRoot, 'migration-home');
  const migrationAgentDir = path.join(migrationHome, '.pi', 'agent');
  const migrationExtDir = path.join(migrationAgentDir, 'extensions');
  const migrationProject = path.join(migrationHome, 'proj');
  const migrationSocketDir = path.join(migrationHome, '.pi', 'dish', 'sockets');
  fs.mkdirSync(migrationExtDir, { recursive: true });
  fs.mkdirSync(migrationProject, { recursive: true });
  fs.symlinkSync(
    path.join(__dirname, '..', 'extensions', 'pi-dish-bridge'),
    path.join(migrationExtDir, 'pi-dish-bridge'),
  );
  fs.copyFileSync(path.join(agentDir, 'models.json'), path.join(migrationAgentDir, 'models.json'));
  fs.mkdirSync(migrationSocketDir, { recursive: true });
  fs.chmodSync(migrationSocketDir, 0o755);

  const env: NodeJS.ProcessEnv = { ...piEnv, HOME: migrationHome };
  delete env.PI_DISH_SOCKET_DIR;
  const child = spawn(piSpec.argv[0], [...piSpec.argv.slice(1), '--mode', 'rpc', '--model', 'fakeprov/fake-model'], {
    cwd: migrationProject,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
  child.stdout.resume();
  try {
    const registryDir = path.join(migrationHome, '.pi', 'dish', 'sessions');
    const deadline = Date.now() + 10000;
    let entry: TestRecord | null = null;
    while (!entry && child.exitCode === null && Date.now() < deadline) {
      try {
        for (const name of fs.readdirSync(registryDir)) {
          const candidate = record(JSON.parse(fs.readFileSync(path.join(registryDir, name), 'utf8')));
          if (candidate.pid === child.pid && typeof candidate.socketPath === 'string' && fs.existsSync(candidate.socketPath)) {
            entry = candidate;
            break;
          }
        }
      } catch {}
      if (!entry) await new Promise<void>(resolve => setTimeout(resolve, 100));
    }
    assert.ok(entry, `bridge did not bind/register after default migration; stderr:\n${stderr}`);
    assert.equal(fs.statSync(migrationSocketDir).mode & 0o777, 0o700,
      'bridge tightened the self-owned default directory');
  } finally {
    if (child.exitCode === null) child.kill('SIGTERM');
    await new Promise<void>(resolve => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', () => resolve());
      setTimeout(resolve, 3000);
    });
    if (child.exitCode === null) child.kill('SIGKILL');
  }
});

test('the real bridge binds under a long HOME using PI_DISH_SOCKET_DIR and registers', { skip: !piOk, timeout: 60000 }, async () => {
  const registryDir = path.join(tmpHome, '.pi', 'dish', 'sessions');
  const entry = await waitFor(() => {
    try {
      for (const f of fs.readdirSync(registryDir)) {
        if (!f.endsWith('.json')) continue;
        const reg = record(JSON.parse(fs.readFileSync(path.join(registryDir, f), 'utf8')));
        if (typeof reg.socketPath === 'string' && fs.existsSync(reg.socketPath)) return reg;
      }
    } catch {}
    return null;
  }, 30000, 'bridge registry entry (is the bridge extension loading in this pi version?)');

  const registered = present(entry), socketPath = String(registered.socketPath);
  sessionId = String(registered.sessionId ?? '');
  assert.ok(sessionId, 'registry entry carries the session id');
  const process = present(pi);
  assert.equal(registered.pid, process.pid, 'entry belongs to the pi we spawned');
  assert.equal(registered.startTime, processIdentity(process.pid)?.startTime,
    'registry entry carries the pi process birth marker');
  // This is an actual successful bind from a HOME whose default full path is
  // too long, not merely an assertion about basename length.
  const defaultPath = path.join(tmpHome, '.pi', 'dish', 'sockets', path.basename(socketPath));
  assert.ok(Buffer.byteLength(defaultPath) > 103, `test HOME must exceed sun_path limit (got ${defaultPath})`);
  assert.equal(path.resolve(path.dirname(socketPath)), path.resolve(socketDir));
  assert.ok(fs.statSync(socketPath).isSocket(), 'override contains the live Unix socket');
  assert.equal(fs.statSync(socketDir).mode & 0o777, 0o700, 'socket directory is private');

  // The socket file remains named by a fixed-length hash, not the session id.
  // 30 chars covers the hash plus ".sock" with slack.
  assert.ok(path.basename(socketPath).length <= 30,
    `socket basename must be hash-sized, got ${path.basename(socketPath)}`);
  assert.ok(!path.basename(socketPath).includes(sessionId),
    'socket path must not embed the literal session id');

  const bridge = await getBridgeSession(checkedNativeId(sessionId));
  const hello = await bridge.waitForHello();
  assert.equal(hello.pid, process.pid, 'bridge hello identifies the pi process');
  assert.equal(hello.startTime, registered.startTime, 'bridge hello proves the registry birth marker');

  const sess = await waitFor(async () => {
    const { body } = await get('/api/sessions?active=1');
    return records(body.active).find(session => session.id === sessionId);
  }, 10000, 'session in the active list');
  assert.equal(present(sess).model, 'fakeprov/fake-model', 'model comes from the bridge state');
});

test('prompt round-trip: real agent turn → bridge events → SSE → JSONL', { skip: !piOk, timeout: 60000 }, async () => {
  const stream = sseReader(`${base}/api/sessions/${sessionId}/stream`);
  try {
    await stream.waitFor((e: unknown) => eventName(e) === 'init');
    const { status, body } = await post(`/api/sessions/${sessionId}/prompt`, { message: 'hello integration' });
    assert.equal(status, 200, JSON.stringify(body));

    await stream.waitFor((e: unknown) => eventName(e) === 'turn_start', 20000);
    const end = await stream.waitFor((e: unknown) => eventName(e) === 'message_end' && record(eventData(e).message).role === 'assistant', 20000);
    const text = messageText(eventData(end).message);
    assert.equal(text, 'echo: hello integration', 'the fake LLM reply came back through the bridge');
    await stream.waitFor((e: unknown) => eventName(e) === 'turn_end', 20000);

    // The turn was persisted by real pi — the JSONL reader sees both sides.
    const { body: msgs } = await get(`/api/sessions/${sessionId}/messages`);
    const list = records(msgs.messages);
    const texts = list.map(messageText);
    assert.ok(texts.includes('hello integration'), 'user message persisted');
    assert.ok(texts.includes('echo: hello integration'), 'assistant reply persisted');
    const persistedAssistant = present(list.find(m => m.role === 'assistant'));
    assert.equal(typeof persistedAssistant.ttftMs, 'number', 'pi-dish-bridge stamps ttft onto live Pi assistant messages');

    const { body: statsBody } = await get(`/api/sessions/${sessionId}/stats`);
    assert.equal(record(statsBody.ttftTiming).measured, 1);
    assert.deepEqual(statsBody.providers, ['fakeprov']);
  } finally {
    stream.close();
  }
});

// The fake LLM echoes the user turn back verbatim, so the assistant reply is
// literal proof of what the model was handed — the only way to show that a
// `#ref` typed in the composer arrives as a resolved handle rather than a
// bare string.
test('a #ref in a prompt reaches the model as a resolved <session-refs> block',
  { skip: !piOk, timeout: 60000 }, async () => {
    const ref = sessionId.slice(0, 8);
    const stream = sseReader(`${base}/api/sessions/${sessionId}/stream`);
    try {
      await stream.waitFor((e: unknown) => eventName(e) === 'init');
      const { status, body } = await post(`/api/sessions/${sessionId}/prompt`, { message: `read #${ref} first` });
      assert.equal(status, 200, JSON.stringify(body));

      const end = await stream.waitFor((e: unknown) => eventName(e) === 'message_end' && record(eventData(e).message).role === 'assistant', 20000);
      const seen = messageText(eventData(end).message)
        .replace(/^echo: /, '');
      assert.match(seen, /pi-dish-sessions skill CLI/, 'the block names the verbs');
      const { text, refs } = splitSessionRefContext(seen);
      assert.equal(text, `read #${ref} first`, 'the prompt text itself is untouched');
      assert.equal(refs.length, 1);
      assert.equal(refs[0].ref, ref);
      assert.equal(refs[0].isActive, true, 'the live session resolved as live');
      await stream.waitFor((e: unknown) => eventName(e) === 'turn_end', 20000);
    } finally {
      stream.close();
    }
  });

test('steering queue cancellation preserves duplicate index and image identity', { skip: !piOk, timeout: 60000 }, async () => {
  const stream = sseReader(`${base}/api/sessions/${sessionId}/stream`);
  try {
    await stream.waitFor((e: unknown) => eventName(e) === 'init');

    // Pin a turn open at the fake LLM, then queue a steer behind it.
    const held = new Promise<void>(resolve => { holdArrived = resolve; });
    await post(`/api/sessions/${sessionId}/prompt`, { message: 'HOLD this turn' });
    const turnStart = await stream.waitFor((e: unknown) => eventName(e) === 'turn_start', 20000);
    const turnStartIndex = stream.events.indexOf(turnStart);
    await held;

    for (const body of [
      { message: 'duplicate queued steer', images: [QUEUE_IMAGE_A] },
      { message: 'other queued steer' },
      { message: 'duplicate queued steer', images: [QUEUE_IMAGE_B] },
    ]) {
      const queued = await post(`/api/sessions/${sessionId}/prompt`, body);
      assert.equal(queued.status, 200, JSON.stringify(queued.body));
    }

    // queue_update reaches us only through the bridge's AgentSession
    // prototype-capture patch — this is the pi-upgrade canary.
    const update = await stream.waitFor(
      (e: unknown) => eventName(e) === 'queue_update' && JSON.stringify(eventData(e).steering) ===
        JSON.stringify(['duplicate queued steer', 'other queued steer', 'duplicate queued steer']), 15000);
    assert.ok(update, 'queue_update observed via the AgentSession capture');

    // Cancel the second duplicate. The text-only AgentSession mirror and the
    // agent core's full-content queue must both remove index 2, not the first
    // text match (which carries a distinguishable PNG attachment).
    const cancel = await post(`/api/sessions/${sessionId}/queue/cancel`,
      { kind: 'steering', index: 2, text: 'duplicate queued steer' });
    assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
    await stream.waitFor(
      (e: unknown) => eventName(e) === 'queue_update' && JSON.stringify(eventData(e).steering) ===
        JSON.stringify(['duplicate queued steer', 'other queued steer']), 15000);

    present(holdRelease)();
    // agent_end closes only one low-level run; Pi may still drain steering,
    // retry, or compact afterward. agent_settled is the final-idle boundary.
    // The fresh SSE stream can still receive the preceding test's delayed
    // settlement before this turn starts, so require the boundary after this
    // run's captured turn_start rather than matching any buffered event.
    await stream.waitFor((e: unknown) => eventName(e) === 'agent_settled'
      && stream.events.findIndex(candidate => candidate === e) > turnStartIndex, 20000);

    // Exact queue order and image identity survive delivery: the first
    // duplicate (PNG) remains, while the selected second duplicate (GIF) is
    // absent. Removing the core queue's first text match reverses this order
    // and delivers the GIF, so both regressions are pinned here.
    const { body: msgs } = await get(`/api/sessions/${sessionId}/messages`);
    const queuedUsers = records(msgs.messages).filter(message => message.role === 'user').map(message => ({
      message,
      text: messageText(message),
    })).filter(row => row.text === 'duplicate queued steer' || row.text === 'other queued steer');
    assert.deepEqual(queuedUsers.map(row => row.text), ['duplicate queued steer', 'other queued steer']);
    const firstQueued = present(queuedUsers[0]);
    const image = records(firstQueued.message.content).find(block => block.type === 'image');
    assert.equal(image?.mimeType, QUEUE_IMAGE_A.mimeType, 'the uncancelled duplicate kept its image metadata');
    const imageResponse = await fetch(base + String(record(image).url ?? ''));
    assert.equal(imageResponse.status, 200);
    assert.deepEqual(Buffer.from(await imageResponse.arrayBuffer()), Buffer.from(QUEUE_IMAGE_A.data, 'base64'));
  } finally {
    stream.close();
    if (holdRelease) holdRelease();
  }
});

test('navigate_tree: self-primes a command context via the captured AgentSession', { skip: !piOk, timeout: 60000 }, async () => {
  const { body: tree } = await get(`/api/sessions/${sessionId}/tree`);
  const target = present(records(tree.nodes).find(node =>
    node.type === 'message' && node.role === 'user' && node.text === 'hello integration'));
  assert.ok(target.id, 'found the first prompt in the tree');

  // No command context has been stashed (no /dish-* command ran) and this pi
  // isn't a server-spawned child, so no external prime path exists. The
  // bridge must acquire the ctx itself: its /dish-prime through the captured
  // AgentSession's prompt() — the version-sensitive seam this canary pins.
  const stream = sseReader(`${base}/api/sessions/${sessionId}/stream`);
  try {
    await stream.waitFor((e: unknown) => eventName(e) === 'init');
    const branched = await post(`/api/sessions/${sessionId}/branch`, { entryId: target.id });
    assert.equal(branched.status, 200, JSON.stringify(branched.body));
    assert.equal(branched.body.editorText, 'hello integration', 'user-message target returns its text for re-edit');

    // The bridge broadcasts session_tree so open clients re-render the
    // transcript (also covers /tree typed into the TUI).
    await stream.waitFor((e: unknown) => eventName(e) === 'session_tree', 15000);
  } finally {
    stream.close();
  }

  // A no-summary navigation persists nothing by itself (pi's branch() only
  // moves an in-memory pointer) — the bridge must anchor the new leaf on
  // disk, so the tree and the transcript reflect it immediately, not after
  // the next turn.
  const { body: after } = await get(`/api/sessions/${sessionId}/tree`);
  const activePathIds = Array.isArray(after.activePathIds) ? after.activePathIds : [];
  assert.ok(!new Set(activePathIds).has(target.id),
    'the branched-away turn left the active path without another append');
  const { body: msgs } = await get(`/api/sessions/${sessionId}/messages`);
  const texts = records(msgs.messages).map(messageText);
  assert.ok(!texts.some(text => text.includes('hello integration')),
    'the abandoned branch no longer renders in the transcript');
});

// The compaction gate, against real pi: a /compact issued while a compaction
// runs used to race pi's message rewrite and corrupt the session. The
// summarization request goes to the fake LLM like any turn, so HOLD in the
// custom instructions pins the compaction open; the events observed here come
// through the bridge's AgentSession subscription (compaction_start/_end are
// internal AgentSession events — another version-sensitive seam this pins).
test('compaction: second /compact refused, prompts queue until compaction ends', { skip: !piOk, timeout: 60000 }, async () => {
  const stream = sseReader(`${base}/api/sessions/${sessionId}/stream`);
  try {
    await stream.waitFor((e: unknown) => eventName(e) === 'init');

    // navigate_tree just cut the active branch back to the root — rebuild
    // some history so prepareCompaction has something to summarize.
    for (const m of ['compaction filler one', 'compaction filler two']) {
      await post(`/api/sessions/${sessionId}/prompt`, { message: m });
      await stream.waitFor((e: unknown) => eventName(e) === 'turn_end', 20000);
    }

    const held = new Promise<void>(resolve => { holdArrived = resolve; });
    const first = await post(`/api/sessions/${sessionId}/command`, { message: '/compact HOLD the essentials' });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    await stream.waitFor((e: unknown) => eventName(e) === 'compaction_start', 15000);
    await held;

    // The gate: a concurrent /compact is refused with a clear error.
    const second = await post(`/api/sessions/${sessionId}/command`, { message: '/compact' });
    assert.equal(second.status, 400, JSON.stringify(second.body));
    assert.match(String(second.body.error ?? ''), /already in progress/i);

    // Prompts sent mid-compaction are held by the bridge and reported queued.
    // Cancel index 2 from duplicate/other/duplicate: compactionQueue must use
    // the selected merged-row index rather than its first matching text.
    for (const message of ['compaction duplicate', 'compaction other', 'compaction duplicate']) {
      const queued = await post(`/api/sessions/${sessionId}/prompt`, { message });
      assert.equal(queued.status, 200);
      assert.equal(record(queued.body.result).queued, true, JSON.stringify(queued.body));
    }
    await stream.waitFor((e: unknown) => eventName(e) === 'queue_update' &&
      JSON.stringify(eventData(e).followUp) === JSON.stringify([
        'compaction duplicate', 'compaction other', 'compaction duplicate',
      ]), 15000);
    const cancelled = await post(`/api/sessions/${sessionId}/queue/cancel`, {
      kind: 'followUp', index: 2, text: 'compaction duplicate',
    });
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
    await stream.waitFor((e: unknown) => eventName(e) === 'queue_update' &&
      JSON.stringify(eventData(e).followUp) === JSON.stringify(['compaction duplicate', 'compaction other']), 15000);

    present(holdRelease)();
    const end = await stream.waitFor((e: unknown) => eventName(e) === 'compaction_end', 20000);
    assert.ok(!eventData(end).errorMessage, `compaction failed: ${JSON.stringify(eventData(end))}`);

    const msgs = await waitFor(async () => {
      const { body } = await get(`/api/sessions/${sessionId}/messages`);
      const texts = records(body.messages).filter(message => message.role === 'user').map(messageText);
      return texts.includes('compaction duplicate') && texts.includes('compaction other') ? body : null;
    }, 20000, 'compaction queue flush');
    const texts = records(present(msgs).messages).map(messageText);
    assert.deepEqual(texts.filter((text: string) => text === 'compaction duplicate' || text === 'compaction other'),
      ['compaction duplicate', 'compaction other']);
    const { body: tree } = await get(`/api/sessions/${sessionId}/tree`);
    assert.ok(records(tree.nodes).some(node => node.type === 'compaction'),
      'compaction entry persisted to the JSONL');
  } finally {
    stream.close();
    if (holdRelease) holdRelease();
  }
});

test('a resumed private session clones into its private root, never the ordinary session store', { skip: !piOk, timeout: 90000 }, async t => {
  const { resumeRPCSession }: typeof import('../lib/rpc-session') = require('../lib/rpc-session');
  const { privateRootPath, ensurePrivateRoot, resumeTarget }: typeof import('../lib/private-sessions') = require('../lib/private-sessions');
  const { getHarness, listHarnesses }: typeof import('../lib/harnesses') = require('../lib/harnesses');
  const piDescriptor = getHarness('pi');
  assert.ok(piDescriptor);
  const piRoot = privateRootPath('pi');
  const ompRoot = privateRootPath('omp');
  const outside = path.join(tmpRoot, 'outside');
  for (const dir of [piRoot, ompRoot]) ensurePrivateRoot(dir);
  fs.mkdirSync(outside, { recursive: true });
  const at = (second: number) => `2026-12-09T10:00:0${second}.000Z`;
  const writeTranscript = (file: string, id: string) => fs.writeFileSync(file, [
    { type: 'session', version: 3, id, timestamp: at(0), cwd: projDir },
    { type: 'message', id: 'p1', parentId: null, timestamp: at(1), message: { role: 'user', content: `private words ${id}`, timestamp: 1 } },
    { type: 'message', id: 'p2', parentId: 'p1', timestamp: at(2), message: {
      role: 'assistant', content: [{ type: 'text', text: 'kept private' }], provider: 'fakeprov', model: 'fake-model',
      api: 'anthropic-messages', stopReason: 'stop', timestamp: 2,
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    } },
  ].map(entry => JSON.stringify(entry)).join('\n') + '\n', { mode: 0o600 });
  const ordinaryStore = path.join(agentDir, 'sessions');
  const transcripts = (dir: string): string[] => {
    try { return fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith('.jsonl')).sort(); } catch { return []; }
  };
  const ordinaryBefore = transcripts(ordinaryStore);

  const placements: Record<string, (name: string, id: string) => string> = {
    'in pi\u2019s private root': (name, id) => { const file = path.join(piRoot, name); writeTranscript(file, id); return file; },
    'a pi transcript in OMP\u2019s private root': (name, id) => { const file = path.join(ompRoot, name); writeTranscript(file, id); return file; },
    'a link in pi\u2019s private root to a transcript outside every root': (name, id) => {
      const target = path.join(outside, name);
      writeTranscript(target, id);
      const link = path.join(piRoot, `link-${name}`);
      fs.symlinkSync(target, link);
      return link;
    },
  };
  for (const [placement, place] of Object.entries(placements)) {
    const id = crypto.randomUUID();
    const named = place(`2026-12-09T10-00-00-000Z_${id}.jsonl`, id);
    // The decision the resume and restart operations make: on the path as found, canonical path for the writer.
    const { file, sessionDir } = resumeTarget(piDescriptor, named, listHarnesses());
    // Its child must not rename the tmux window running the suite.
    const saved = { TMUX: process.env.TMUX, TMUX_PANE: process.env.TMUX_PANE };
    process.env.TMUX = ''; process.env.TMUX_PANE = '';
    const resumed = resumeRPCSession(file, projDir, sessionDir);
    Object.assign(process.env, saved);
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key];
    const rpc = await resumed;
    t.after(() => rpc.kill());

    await rpc.send('clone');
    const state = record(await rpc.send('get_state'));
    const cloned = String(state.sessionFile);
    assert.notEqual(cloned, file, `${placement}: clone switched to a new transcript`);
    assert.equal(path.dirname(cloned), piRoot, `${placement}: the clone lands in pi's private root: ${cloned}`);
    assert.ok(fs.readFileSync(cloned, 'utf8').includes(`private words ${id}`), `${placement}: the clone holds the private conversation`);
    assert.deepEqual(transcripts(ordinaryStore), ordinaryBefore, `${placement}: nothing is written to the ordinary session store`);
  }
});

test('guarded reload refuses unfinished work and reloads after the agent becomes idle',
  { skip: !piOk, timeout: 60000 }, async () => {
    const bridge = await getBridgeSession(checkedNativeId(sessionId));
    const before = extLoadCount();
    try {
      const held = new Promise<void>(resolve => { holdArrived = resolve; });
      const sent = await post(`/api/sessions/${sessionId}/prompt`, { message: 'HOLD bounce safety' });
      assert.equal(sent.status, 200, JSON.stringify(sent.body));
      await held;
      await assert.rejects(bridge.send('guarded_reload'), /no longer safely idle/);
      assert.equal(extLoadCount(), before, 'unfinished turn did not reload extensions');
    } finally {
      if (holdRelease) holdRelease();
    }
    await waitFor(async () => {
      const state = record(await bridge.send('get_state'));
      const lifecycle = record(state.lifecycle);
      return lifecycle.idle === true && lifecycle.pendingMessages === false;
    }, 20000, 'agent returns control before reload');
    try {
      await bridge.send('guarded_reload');
    } catch (error) {
      // Reload can tear down the socket before its response frame is flushed.
      // Only the real extension canary below proves successful execution.
      if (!/socket closed/i.test(errorMessage(error))) throw error;
    }
    await waitFor(() => extLoadCount() > before, 15000, 'guarded extension reload');
    await waitFor(async () => {
      try {
        const fresh = await getBridgeSession(checkedNativeId(sessionId));
        return fresh.alive && record(record(await fresh.send('get_state')).lifecycle).idle === true;
      } catch { return false; }
    }, 15000, 'guarded reload reconnects');
  });

// Last on purpose: reload tears the bridge down and re-registers it.
test('/reload from the API: responds ok, re-evaluates extensions, session stays usable', { skip: !piOk, timeout: 60000 }, async () => {
  const before = extLoadCount();
  assert.ok(before > 0, 'marker extension loaded at startup');

  // The bridge must answer run_command *before* its own reload teardown —
  // fired in the same tick, the socket dies first and this comes back 400
  // "socket closed" for a reload that actually ran.
  const rel = await post(`/api/sessions/${sessionId}/command`, { message: '/reload' });
  assert.equal(rel.status, 200, JSON.stringify(rel.body));

  await waitFor(() => extLoadCount() > before, 15000, 'extension re-evaluation after /reload');

  // The re-loaded bridge re-registers the same session and it keeps working.
  // The extension marker and the server's active list can both update before
  // the new bridge binds, so wait for the fresh registration itself.
  await waitFor(async () => {
    try {
      const fresh = await getBridgeSession(checkedNativeId(sessionId));
      return fresh.alive && record(record(await fresh.send('get_state')).lifecycle).idle === true;
    } catch { return false; }
  }, 15000, 'bridge re-registered after reload');
  await waitFor(async () => {
    const { body } = await get('/api/sessions?active=1');
    return records(body.active).some(session => session.id === sessionId);
  }, 15000, 'session active again after reload');
  const p = await post(`/api/sessions/${sessionId}/prompt`, { message: 'after reload' });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  await waitFor(async () => {
    const { body } = await get(`/api/sessions/${sessionId}/messages`);
    return records(body.messages).some(message => JSON.stringify(message.content || '').includes('echo: after reload'));
  }, 20000, 'post-reload turn persisted');
});

export {};
