/**
 * A bot's /login opens a pi session on its host, with the relay's HOME and agent directory, and runs that session's
 * own /login (lib/session-slash-handlers.js).
 *
 * Run with: npm test -- test/session-slash-handlers.test.js
 */
import test = require('node:test');
import assert = require('node:assert/strict');
import { createSlashCommandHandler, type SignInProfile, type SlashCommandPorts } from '../lib/session-slash-handlers';
import { BridgeSession } from '../lib/bridge-session';
import { BOT_CAPABILITIES } from '../lib/session-capabilities.js';
import { shortSessionRef } from '../lib/helper-refs.js';
import hostIdentity = require('../lib/host-identity');
import type { AdvertisedCapabilities } from '../lib/contracts.js';

type Bridge = InstanceType<typeof BridgeSession>;

const SIGN_IN_ID = '2026-07-09T00-00-00-000Z_0198f3c2-5b1e-7a3d-9c44-6f0e2d1b8a77';
/** The relay's own profile: not this process's HOME, and pi's agent directory moved by PI_CODING_AGENT_DIR. */
const RELAY = { home: '/srv/relay-home', piAgentDir: '/srv/relay-home/.pi/bots-agent' };

/** A bridge session with no socket: what it was sent, and what it answers. */
function bridge(fields: { harnessId: string; model?: string; capabilities: AdvertisedCapabilities; registryClaim?: Record<string, unknown> },
  answer: (message: string) => unknown = () => ({})) {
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

function ports(sessions: Record<string, Bridge>, started: SignInProfile[]): SlashCommandPorts {
  return {
    getLiveSession: async id => sessions[id] ?? null,
    locatePiPane: async () => null,
    startSignInSession: async profile => { started.push(profile); return SIGN_IN_ID; },
  };
}

const opened = `pi session "Sign in for bots" on ${hostIdentity.getHostLabel()} (${shortSessionRef(SIGN_IN_ID)})`;

test('a bot\u2019s /login opens a pi session with the relay\u2019s HOME and agent directory and runs its /login for the bot\u2019s provider', async () => {
  const bot = bridge({ harnessId: 'bot', model: 'openai-codex/gpt-5.5', capabilities: { ...BOT_CAPABILITIES }, registryClaim: { ...RELAY } });
  const pi = bridge({ harnessId: 'pi', capabilities: { login: true, commands: true } }, () => ({ info: 'Signing in to OpenAI Codex…' }));
  const started: SignInProfile[] = [];
  const answer = await run(ports({ 'bot-route': bot.session, [SIGN_IN_ID]: pi.session }, started), '/login');
  assert.deepEqual(answer, { status: 200, body: {
    success: true, info: `Opened the ${opened}: sign in there, then come back and /retry.`, openSession: SIGN_IN_ID,
  } }, 'info names the session, its host and its ref for a browser that ignores openSession');
  assert.deepEqual(started, [{ name: 'Sign in for bots', home: RELAY.home, agentDir: RELAY.piAgentDir }]);
  assert.deepEqual(pi.sent, ['/login openai-codex'], 'the bot\u2019s provider is preselected');
  assert.deepEqual(bot.sent, [], 'the bot is sent nothing');
});

test('a provider pi has no login for falls back to the picker, and a relay without commands is not told to /retry', async () => {
  const bot = bridge({ harnessId: 'bot', model: 'faux/faux-1', capabilities: { prompt: true, steer: true }, registryClaim: { ...RELAY } });
  const pi = bridge({ harnessId: 'pi', capabilities: { login: true } }, message => {
    if (message !== '/login') throw new Error('Unknown login provider "faux". Send /login to choose one.');
    return { info: 'Choose a provider to sign in' };
  });
  const answer = await run(ports({ 'bot-route': bot.session, [SIGN_IN_ID]: pi.session }, []), '/login');
  assert.deepEqual(answer.body, { success: true, info: `Opened the ${opened}: sign in there.`, openSession: SIGN_IN_ID });
  assert.deepEqual(pi.sent, ['/login faux', '/login']);
});

test('a bot on its Ultra fallback signs in to the plan it returns to, not the Gemini API key it runs on', async () => {
  const bot = bridge({
    harnessId: 'bot', model: 'google/gemini-4-neon', capabilities: { ...BOT_CAPABILITIES },
    registryClaim: { ...RELAY, configuredModel: 'google-ai-ultra/gemini-4-neon' },
  });
  const pi = bridge({ harnessId: 'pi', capabilities: { login: true, commands: true } });
  await run(ports({ 'bot-route': bot.session, [SIGN_IN_ID]: pi.session }, []), '/login');
  assert.deepEqual(pi.sent, ['/login google-ai-ultra']);
});

test('a pi session that cannot start a sign-in is an error naming it, not a success', async () => {
  const bot = bridge({ harnessId: 'bot', model: 'openai-codex/gpt-5.5', capabilities: { ...BOT_CAPABILITIES }, registryClaim: { ...RELAY } });
  const pi = bridge({ harnessId: 'pi', capabilities: { login: false, commands: true } });
  const answer = await run(ports({ 'bot-route': bot.session, [SIGN_IN_ID]: pi.session }, []), '/login');
  assert.deepEqual(answer, { status: 409, body: {
    error: `Opened the ${opened}, but its pi cannot start a sign-in from pi-dish: run /login in its terminal, then come back and /retry.`,
  } });
  assert.deepEqual(pi.sent, []);
});

test('a relay that does not report where it reads its sign-in is refused before any session starts', async () => {
  for (const registryClaim of [{}, { home: RELAY.home }, { home: 'relative', piAgentDir: RELAY.piAgentDir }]) {
    const bot = bridge({ harnessId: 'bot', model: 'openai-codex/gpt-5.5', capabilities: { ...BOT_CAPABILITIES }, registryClaim });
    const started: SignInProfile[] = [];
    const answer = await run(ports({ 'bot-route': bot.session }, started), '/login');
    assert.equal(answer.status, 409, JSON.stringify(registryClaim));
    assert.match(String(answer.body.error), /does not report where it reads its sign-in/);
    assert.deepEqual(started, []);
  }
});

test('a Claude Code bot is told where its sign-in lives, and no session is started', async () => {
  const bot = bridge({ harnessId: 'bot', model: 'claude-code/claude-opus-5-5', capabilities: { ...BOT_CAPABILITIES }, registryClaim: { ...RELAY } });
  const started: SignInProfile[] = [];
  const answer = await run(ports({ 'bot-route': bot.session }, started), '/login');
  assert.equal(answer.status, 409);
  assert.match(String(answer.body.error), /^Claude Code bots use the claude CLI's sign-in on .+: run claude there and sign in with its \/login, then come back and \/retry\.$/);
  assert.deepEqual(started, []);
});
