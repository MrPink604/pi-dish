/**
 * HTTP admission for the peer-message hold (lib/session-command-handlers.js):
 * a validated peer sender inside a positive window is held instead of
 * forwarded, while W=0, a UI prompt (no sender), an explicit steer, a
 * deliverAs:steer redirect, and an attached image all go straight to the live
 * session. The hold itself is a recording stub here; lib/message-hold.js owns
 * the batching and durability tested in test/message-hold.test.js.
 *
 * Run with: npm test
 */
import test = require('node:test');
import assert = require('node:assert/strict');
import express = require('express');
import type { Express } from 'express';
import type { AddressInfo } from 'node:net';
import { createSessionCommandHandlers } from '../lib/session-command-handlers';
import type { BridgeCapability } from '../lib/contracts';
import type { MessageHold, PeerSender } from '../lib/message-hold';
import type { LiveSession } from '../lib/session-ownership';

const PEER: PeerSender = { id: 'peer-1', ref: 'tycho/aaaa', name: 'Tycho' };
interface Held { sessionId: string; delivery: 'prompt' | 'followUp'; message: string; sender: PeerSender }
interface Prompt { text: string; options: unknown }

function harness({
  windowMs = 5_000, live = true, known = true, hibernated = false, harnessId = 'pi',
  capabilities = ['prompt', 'followUp', 'steer'] as BridgeCapability[],
} = {}) {
  const held: Held[] = [];
  const prompts: Prompt[] = [];
  let steers = 0;
  const wakes: string[] = [];
  const session = {
    harnessId,
    prompt: async (text: string, options?: unknown) => { prompts.push({ text, options }); return { ok: true }; },
    steer: async (text: string) => { steers++; return { ok: true, text }; },
  };
  const hold: MessageHold = {
    enqueue(sessionId, delivery, message, sender) {
      held.push({ sessionId, delivery, message, sender });
      return { held: true, until: new Date(Date.now() + windowMs).toISOString() };
    },
    hasPending() { return false; },
    start() {}, wake() {}, stop() {},
  };
  const handlers = createSessionCommandHandlers({
    getLiveSession: async () => (live ? session as unknown as LiveSession : null),
    supports: (_session, capability) => capabilities.includes(capability),
    expandRefs: (message, refs) => (Array.isArray(refs) && refs.length ? `${String(message)} <refs>` : String(message)),
    hold,
    readSettings: () => (windowMs ? { messageHoldWindowMs: windowMs } : {}),
    sessionExists: () => known,
    wake: async id => {
      if (!hibernated) return null;
      wakes.push(id);
      return session as unknown as LiveSession;
    },
  });
  const app = express();
  app.use(express.json());
  app.post('/api/sessions/:id/prompt', handlers.prompt);
  app.post('/api/sessions/:id/steer', handlers.steer);
  app.post('/api/sessions/:id/follow-up', handlers.followUp);
  return { app, held, prompts, wakes, get steers() { return steers; } };
}

async function post(app: Express, requestPath: string, body: unknown) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const response = await fetch(`http://127.0.0.1:${port}${requestPath}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const parsed: unknown = await response.json();
    return { status: response.status, body: (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown> };
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
  }
}

test('a peer prompt inside the window is held, not forwarded', async () => {
  const h = harness();
  const res = await post(h.app, '/api/sessions/sess-1/prompt', { message: 'hello', sender: PEER });
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.body).sort(), ['held', 'success', 'until']);
  assert.equal(res.body.held, true);
  assert.match(String(res.body.until), /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(h.held, [{ sessionId: 'sess-1', delivery: 'prompt', message: 'hello', sender: PEER }]);
  assert.equal(h.prompts.length, 0, 'a held message is not delivered synchronously');
});

test('the held text is the ref-expanded message', async () => {
  const h = harness();
  const res = await post(h.app, '/api/sessions/sess-1/prompt', { message: 'hello', refs: ['#x'], sender: PEER });
  assert.equal(res.body.held, true);
  assert.equal(h.held[0].message, 'hello <refs>');
});

test('W=0 forwards immediately with no hold', async () => {
  const h = harness({ windowMs: 0 });
  const res = await post(h.app, '/api/sessions/sess-1/prompt', { message: 'direct', sender: PEER });
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal('held' in res.body, false);
  assert.equal(h.held.length, 0);
  assert.deepEqual(h.prompts, [{ text: 'direct', options: {} }]);
});

test('a UI prompt without a sender forwards immediately', async () => {
  const h = harness();
  const res = await post(h.app, '/api/sessions/sess-1/prompt', { message: 'from the UI' });
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(h.held.length, 0);
  assert.equal(h.prompts.length, 1);
});

test('a malformed sender is treated as a UI prompt', async () => {
  const h = harness();
  const res = await post(h.app, '/api/sessions/sess-1/prompt', { message: 'typo', sender: { id: 'peer-1' } });
  assert.equal(res.status, 200);
  assert.equal(h.held.length, 0);
  assert.equal(h.prompts.length, 1);
});

test('an explicit steer bypasses the hold', async () => {
  const h = harness();
  const res = await post(h.app, '/api/sessions/sess-1/steer', { message: 'steer now', sender: PEER });
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(h.held.length, 0);
  assert.equal(h.steers, 1);
  assert.equal(h.prompts.length, 0);
});

test('a prompt redirected with deliverAs:steer bypasses the hold', async () => {
  const h = harness();
  const res = await post(h.app, '/api/sessions/sess-1/prompt', { message: 'redirect', sender: PEER, deliverAs: 'steer' });
  assert.equal(res.status, 200);
  assert.equal(h.held.length, 0);
  assert.deepEqual(h.prompts, [{ text: 'redirect', options: { deliverAs: 'steer' } }]);
});

test('attached images bypass the hold and reach the live session', async () => {
  const h = harness();
  const images = [{ data: 'AAAA', mimeType: 'image/png' }];
  const res = await post(h.app, '/api/sessions/sess-1/prompt', { message: 'look', sender: PEER, images });
  assert.equal(res.status, 200);
  assert.equal(h.held.length, 0);
  assert.deepEqual(h.prompts, [{ text: 'look', options: { images: [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }] } }]);
});

test('images for a bot whose relay predates image support are refused as retryable, and nothing is sent', async () => {
  const images = [{ data: 'AAAA', mimeType: 'image/png' }];
  const old = harness({ harnessId: 'bot' });
  const refused = await post(old.app, '/api/sessions/bot-1/prompt', { message: 'look', images });
  assert.equal(refused.status, 503);
  assert.equal(refused.body.retryable, true);
  assert.match(String(refused.body.error), /older pi-dish code that cannot take images.*Nothing was sent: send it again/);
  assert.deepEqual(old.prompts, []);
  // Its text alone still goes; a relay that advertises images takes them.
  assert.equal((await post(old.app, '/api/sessions/bot-1/prompt', { message: 'look' })).status, 200);
  const current = harness({ harnessId: 'bot', capabilities: ['prompt', 'followUp', 'steer', 'images'] });
  assert.equal((await post(current.app, '/api/sessions/bot-1/prompt', { message: 'look', images })).status, 200);
  assert.equal(current.prompts.length, 1);
});

test('a peer follow-up holds with followUp delivery', async () => {
  const h = harness();
  const res = await post(h.app, '/api/sessions/sess-1/follow-up', { message: 'queued', sender: PEER });
  assert.equal(res.body.held, true);
  assert.deepEqual(h.held, [{ sessionId: 'sess-1', delivery: 'followUp', message: 'queued', sender: PEER }]);
});

test('a prompt redirected with deliverAs:followUp holds as a follow-up', async () => {
  const h = harness();
  const res = await post(h.app, '/api/sessions/sess-1/prompt', { message: 'queued', sender: PEER, deliverAs: 'followUp' });
  assert.equal(res.body.held, true);
  assert.equal(h.held[0].delivery, 'followUp');
});

test('an inactive but known session still accepts a held peer message', async () => {
  const h = harness({ live: false, known: true });
  const res = await post(h.app, '/api/sessions/sess-1/prompt', { message: 'offline peer', sender: PEER });
  assert.equal(res.status, 200);
  assert.equal(res.body.held, true);
  assert.deepEqual(h.held, [{ sessionId: 'sess-1', delivery: 'prompt', message: 'offline peer', sender: PEER }]);
});

test('an unknown session is 404 and is never held', async () => {
  const h = harness({ live: false, known: false });
  const res = await post(h.app, '/api/sessions/sess-1/prompt', { message: 'nowhere', sender: PEER });
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'Session not active');
  assert.equal(h.held.length, 0);
});

test('a live session lacking the capability is 409 before any hold', async () => {
  const h = harness({ capabilities: ['followUp'] });
  const res = await post(h.app, '/api/sessions/sess-1/prompt', { message: 'nope', sender: PEER });
  assert.equal(res.status, 409);
  assert.equal(h.held.length, 0);
});

test('a UI prompt or follow-up resumes a hibernated session before delivering', async () => {
  const h = harness({ live: false, windowMs: 0, hibernated: true });
  const prompt = await post(h.app, '/api/sessions/sess-1/prompt', { message: 'wake up' });
  assert.equal(prompt.status, 200);
  const followUp = await post(h.app, '/api/sessions/sess-1/follow-up', { message: 'then this' });
  assert.equal(followUp.status, 200);
  assert.deepEqual(h.wakes, ['sess-1', 'sess-1']);
  assert.deepEqual(h.prompts, [{ text: 'wake up', options: {} }, { text: 'then this', options: { deliverAs: 'followUp' } }]);
});

test('a steer never resumes a hibernated session', async () => {
  const h = harness({ live: false, windowMs: 0, hibernated: true });
  for (const [requestPath, body] of [['/steer', { message: 'interrupt' }], ['/prompt', { message: 'redirect', deliverAs: 'steer' }]] as const) {
    const res = await post(h.app, `/api/sessions/sess-1${requestPath}`, body);
    assert.equal(res.status, 404);
  }
  assert.deepEqual(h.wakes, []);
  assert.equal(h.steers, 0);
});

test('a held peer message leaves waking to delivery time', async () => {
  const h = harness({ live: false, hibernated: true });
  const res = await post(h.app, '/api/sessions/sess-1/prompt', { message: 'later', sender: PEER });
  assert.equal(res.body.held, true);
  assert.deepEqual(h.wakes, []);
});

test('send routes append valid vault attachment hints, drop invalid rows, and preserve them on held peer and image-only messages', async () => {
  const { splitSessionRefContext }: typeof import('../lib/helper-refs.js') = require('../lib/helper-refs.js');
  const vault = [
    { item: 'gh_1', name: 'github token', fields: ['password'], until: '2026-12-25T14:00:00Z' },
    { item: 'bad id', name: 'dropped', fields: ['password'] },
  ];
  const h = harness();
  const heldRes = await post(h.app, '/api/sessions/sess-1/prompt', { message: 'hello', refs: ['#x'], vault, sender: PEER });
  assert.equal(heldRes.status, 200);
  assert.equal(heldRes.body.held, true);
  assert.match(h.held[0].message, /^hello <refs>\n\n<vault-attachments>\n/);
  assert.deepEqual(splitSessionRefContext(h.held[0].message).vault, [{ item: 'gh_1', name: 'github token', fields: ['password'], until: '2026-12-25T14:00:00Z' }]);

  const direct = harness({ windowMs: 0 });
  const okPrompt = await post(direct.app, '/api/sessions/sess-1/prompt', { message: 'deploy', vault });
  assert.equal(okPrompt.status, 200);
  assert.equal(splitSessionRefContext(direct.prompts[0].text).text, 'deploy');
  assert.equal(splitSessionRefContext(direct.prompts[0].text).vault?.length, 1);

  const imgOnly = await post(direct.app, '/api/sessions/sess-1/prompt', {
    message: '', images: [{ data: 'AAAA', mimeType: 'image/png' }], vault,
  });
  assert.equal(imgOnly.status, 200);
  assert.equal(splitSessionRefContext(direct.prompts[1].text).text, '');
  assert.equal(splitSessionRefContext(direct.prompts[1].text).vault?.length, 1);

  const badOnly = await post(direct.app, '/api/sessions/sess-1/follow-up', { message: 'still sent', vault: [{ item: 'bad id', name: 'x', fields: ['password'] }] });
  assert.equal(badOnly.status, 200);
  assert.equal(direct.prompts[2].text, 'still sent');
});
