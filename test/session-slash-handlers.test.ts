/**
 * A bot's /login opens a pi session on its host and runs that session's own /login
 * (lib/session-slash-handlers.js).
 *
 * Run with: npm test -- test/session-slash-handlers.test.js
 */
import test = require('node:test');
import assert = require('node:assert/strict');
import { createSlashCommandHandler, type SlashCommandPorts } from '../lib/session-slash-handlers';
import { BridgeSession } from '../lib/bridge-session';
import { BOT_CAPABILITIES } from '../lib/session-capabilities.js';
import type { AdvertisedCapabilities } from '../lib/contracts.js';

type Bridge = InstanceType<typeof BridgeSession>;

/** A bridge session with no socket: what it was sent, and what it answers. */
function bridge(fields: { harnessId: string; model?: string; capabilities: AdvertisedCapabilities }, answer: (message: string) => unknown = () => ({})) {
  const sent: string[] = [];
  const session = Object.assign(Object.create(BridgeSession.prototype) as Bridge, fields, {
    async runCommand(message: string) { sent.push(message); return answer(message); },
  });
  return { session, sent };
}

async function run(ports: SlashCommandPorts, message: string): Promise<{ status: number; body: Record<string, unknown> }> {
  let status = 200;
  let body: Record<string, unknown> = {};
  const res = {
    status(code: number) { status = code; return res; },
    json(value: Record<string, unknown>) { body = value; return res; },
  };
  const handler = createSlashCommandHandler(ports).command as unknown as (req: unknown, res: unknown) => Promise<void>;
  await handler({ params: { id: 'bot-route' }, body: { message } }, res);
  return { status, body };
}

function ports(sessions: Record<string, Bridge>, started: string[]): SlashCommandPorts {
  return {
    getLiveSession: async id => sessions[id] ?? null,
    locatePiPane: async () => null,
    startSignInSession: async () => { started.push('pi-signin'); return 'pi-signin'; },
  };
}

test('a bot\u2019s /login opens a pi session and runs its /login for the bot\u2019s provider, then says to come back and /retry', async () => {
  const bot = bridge({ harnessId: 'bot', model: 'openai-codex/gpt-5.5', capabilities: { ...BOT_CAPABILITIES } });
  const pi = bridge({ harnessId: 'pi', capabilities: { login: true, commands: true } }, () => ({ info: 'Signing in to OpenAI Codex…' }));
  const started: string[] = [];
  const answer = await run(ports({ 'bot-route': bot.session, 'pi-signin': pi.session }, started), '/login');
  assert.deepEqual(answer, { status: 200, body: { success: true, info: 'Sign in in the pi session that opened, then come back and /retry.', openSession: 'pi-signin' } });
  assert.deepEqual(started, ['pi-signin']);
  assert.deepEqual(pi.sent, ['/login openai-codex'], 'the bot\u2019s provider is preselected');
  assert.deepEqual(bot.sent, [], 'the bot is sent nothing');
});

test('a provider pi has no login for falls back to the picker, and a relay without commands is not told to /retry', async () => {
  const bot = bridge({ harnessId: 'bot', model: 'faux/faux-1', capabilities: { prompt: true, steer: true } });
  const pi = bridge({ harnessId: 'pi', capabilities: { login: true } }, message => {
    if (message !== '/login') throw new Error('Unknown login provider "faux". Send /login to choose one.');
    return { info: 'Choose a provider to sign in' };
  });
  const answer = await run(ports({ 'bot-route': bot.session, 'pi-signin': pi.session }, []), '/login');
  assert.deepEqual(answer.body, { success: true, info: 'Sign in in the pi session that opened.', openSession: 'pi-signin' });
  assert.deepEqual(pi.sent, ['/login faux', '/login']);
});

test('a Claude Code bot is told where its sign-in lives, and no session is started', async () => {
  const bot = bridge({ harnessId: 'bot', model: 'claude-code/claude-opus-5-5', capabilities: { ...BOT_CAPABILITIES } });
  const started: string[] = [];
  const answer = await run(ports({ 'bot-route': bot.session }, started), '/login');
  assert.equal(answer.status, 409);
  assert.match(String(answer.body.error), /^Claude Code bots use the claude CLI's sign-in on .+: run claude there and sign in with its \/login, then come back and \/retry\.$/);
  assert.deepEqual(started, []);
});
