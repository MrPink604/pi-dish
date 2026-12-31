// A bot's runtime on pi-ai's faux provider: no live model, no live session.
// The sessions port stands in for the pi-dish-sessions CLI.
import test = require('node:test');
import assert = require('node:assert');
import fs = require('node:fs');
import os = require('node:os');
import nodeModule = require('node:module');
import path = require('node:path');
import url = require('node:url');
import esbuild = require('esbuild');
import http = require('node:http');
import { execFile, execFileSync } from 'node:child_process';
import { prepareSessionWorktree } from '../lib/session-worktree';
import { readBotNotebook } from '../lib/bot-notebook-store';
import type { BotRegistry, BotRow } from '../lib/bot-registry';
import type { BotControl, BotHandlers } from '../lib/bot-handlers';
import type { RouteHandler } from '../lib/http-boundary';
import type { BotRuntime, HubApi, IdleRolloverPorts, IdleRolloverRecord, SessionsPort, WorkerRecord } from '../lib/bot-runtime';
const { BotMirror, readBotMirrorHeader, lastBotTurn }: typeof import('../lib/bot-mirror') = require('../lib/bot-mirror');
const runtimeModule: typeof import('../lib/bot-runtime') = require('../lib/bot-runtime');
const {
  openBotRuntime, settledWorker, newContextRefusal, composeHandoff, composeInstructions,
  formatKnowledgeIndex, formatKnowledgeIndexes, KB_INDEX_MAX_BYTES, NOTEBOOK_MAX_BYTES, workerRefMatches, findOwnedWorker,
  authorizeDescendantClose, normalizeWorkerReportMode,
} = runtimeModule;
const { encodeSessionKey, validSessionId }: typeof import('../lib/session-key') = require('../lib/session-key');
const { openBotRegistry }: typeof import('../lib/bot-registry') = require('../lib/bot-registry');
const { createBotHandlers, changeLines, ROOM_HOP_CAP }: typeof import('../lib/bot-handlers') = require('../lib/bot-handlers');
const { turnEnd }: typeof import('../lib/session-api') = require('../lib/session-api');
const { appendDecisionLog, IDLE_ROLLOVER_LOG }: typeof import('../lib/bot-idle-rollover') = require('../lib/bot-idle-rollover');
const { readSessionMessages }: typeof import('../lib/session-files') = require('../lib/session-files');

type Faux = typeof import('@earendil-works/pi-ai/providers/faux');
type Step = import('@earendil-works/pi-ai/providers/faux').FauxResponseStep;
type Message = import('@earendil-works/pi-ai').Message;
type TranscriptContext = import('@earendil-works/pi-ai').TranscriptContext;

const BOT: BotRow = {
  id: '0b0c5a1e-0000-4000-8000-000000000001', parentId: null, name: 'Fleet', status: 'active', model: 'faux/faux-1',
  thinking: null, identity: 'You are Fleet, the contact for the fleet.', places: [], revision: 1,
  createdAt: '2026-11-20T00:00:00.000Z', updatedAt: '2026-11-20T00:00:00.000Z',
};

interface Harness {
  runtime: BotRuntime;
  events: { event: string; data: Record<string, unknown> }[];
  requests: Message[][];
  /** Each request's whole context (system, messages, tools), as the provider received it. */
  contexts: TranscriptContext[];
  mirrorPath: string;
  mirrorLines: () => Record<string, unknown>[];
  respond: (...steps: Step[]) => void;
  /** Answers for `google/gemini-4-neon`, the fallback of a bot opened with `ultra`. */
  respondGoogle: (...steps: Step[]) => void;
  /** Closes the runtime, runs `between` while it is down, and opens it again on the same storage. */
  reopen: (between?: () => void) => Promise<void>;
  faux: Faux;
}

async function until(predicate: () => boolean, message: string, timeout = 10_000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${message}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

interface TestBotOptions {
  log?: (message: string) => void;
  contextWindow?: number;
  api?: HubApi;
  /** A bots directory shared with other bots, as a parent and its sub-bot share one; the caller removes it. */
  botsDir?: string;
  /** The bot's registry row, read again whenever the runtime asks; Fleet by default. */
  row?: () => BotRow;
  /** Responses queued before the bot opens, for a bot that starts a run as it opens. */
  responses?: (faux: Faux) => Step[];
  /** How often a worker's watch polls; a long first poll stands for a worker no watch looks at. */
  pollMs?: { first: number; max: number };
  /** A code mode script's time cap. */
  scriptTimeoutMs?: number;
  /** A directory whose `durable.sqlite` and `mirror.jsonl` the bot starts from: state an earlier version stored. */
  from?: string;
  /** The idle rollover's settings, cache TTLs, routines, log and clock; by default no cache TTL is known, so it never fires. */
  idleRollover?: IdleRolloverPorts;
  /** What the faux models take; text and images by default. */
  input?: ('text' | 'image')[];
  /** Optional smaller/different context window for `faux-2` when testing a model switch across restart. */
  faux2ContextWindow?: number;
  /** The bot runs on google-ai-ultra/gemini-4-neon, with google/gemini-4-neon beside it, keyed or not. */
  ultra?: { googleKey: boolean | (() => Promise<boolean>); googleModel?: string; authFile?: string };
}

const noIdleRollover: IdleRolloverPorts = { settings: () => ({}), cacheRetention: () => ({ revision: 'none', rules: [] }) };

async function openTestBot(t: test.TestContext, sessions: SessionsPort,
  { contextWindow = 200_000, api = noApi, botsDir, row = () => BOT, responses, pollMs = { first: 20, max: 40 }, scriptTimeoutMs, from,
    idleRollover = noIdleRollover, input, faux2ContextWindow, log = () => {}, ultra }: TestBotOptions = {}): Promise<Harness> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-bot-'));
  const faux: Faux = await import('@earendil-works/pi-ai/providers/faux');
  const { createModels } = await import('@earendil-works/pi-ai/models');
  // faux-2 is a second model for a bot told to run on another one.
  const provider = ultra
    ? faux.fauxProvider({ provider: 'google-ai-ultra', api: 'faux-ultra', models: [{ id: 'gemini-4-neon', contextWindow, input }] })
    : faux.fauxProvider({ models: [{ id: 'faux-1', contextWindow, input }, { id: 'faux-2', contextWindow: faux2ContextWindow ?? contextWindow, input }] });
  const google = faux.fauxProvider({ provider: 'google', api: 'faux-google', models: [{ id: ultra?.googleModel ?? 'gemini-4-neon', contextWindow, input }] });
  const models = createModels();
  models.setProvider(provider.provider);
  if (ultra) {
    models.setProvider(google.provider);
    const checkAuth = models.checkAuth.bind(models);
    models.checkAuth = async (id, options) =>
      id === 'google' && !await (typeof ultra.googleKey === 'function' ? ultra.googleKey() : ultra.googleKey) ? undefined : checkAuth(id, options);
  }
  const requests: Message[][] = [];
  const contexts: TranscriptContext[] = [];
  const events: Harness['events'] = [];
  const bot = row();
  const mirrorFile = path.join(dir, 'sessions', `${bot.id}.jsonl`);
  if (from) {
    fs.mkdirSync(path.dirname(mirrorFile), { recursive: true });
    fs.copyFileSync(path.join(from, 'durable.sqlite'), path.join(dir, 'durable.sqlite'));
    fs.copyFileSync(path.join(from, 'mirror.jsonl'), mirrorFile);
  }
  const open = () => openBotRuntime({
    bot: row(), storageFile: botsDir ? path.join(botsDir, bot.id, 'durable.sqlite') : path.join(dir, 'durable.sqlite'),
    botsDir: botsDir ?? path.join(dir, 'bots'),
    mirror: new BotMirror(mirrorFile, { id: bot.id, cwd: dir, name: bot.name }),
    models, sessions: withLastMessage(sessions), api, loadBot: row,
    emit: (event, data) => events.push({ event, data }),
    changed: () => {}, log, pollMs, scriptTimeoutMs, idleRollover, authFile: ultra?.authFile,
  });
  const recorded = (step: Step): Step => (context, ...rest) => {
    requests.push([...context.messages]);
    contexts.push({ ...context, messages: [...context.messages] });
    return typeof step === 'function' ? step(context, ...rest) : step;
  };
  if (responses) provider.appendResponses(responses(faux).map(recorded));
  const harness: Harness = {
    runtime: await open(), events, requests, contexts, faux,
    mirrorPath: mirrorFile,
    mirrorLines: () => fs.readFileSync(mirrorFile, 'utf8').trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>),
    respond: (...steps) => provider.appendResponses(steps.map(recorded)),
    respondGoogle: (...steps) => google.appendResponses(steps.map(recorded)),
    async reopen(between) { await harness.runtime.close(); between?.(); harness.runtime = await open(); },
  };
  t.after(async () => { await harness.runtime.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return harness;
}

/** `resolve --last-message` answered as the CLI does: the row, then the newest message, from the fake's own two answers. */
function withLastMessage(port: SessionsPort): SessionsPort {
  return async (args, signal) => {
    if (!args.includes('--last-message')) return port(args, signal);
    const answer = await port(args, signal);
    const row = JSON.parse(answer) as Record<string, unknown>;
    if ('window' in row) return answer;
    return JSON.stringify({ ...row, window: JSON.parse(await port(['show', args[1], '--limit', '1', '--json'], signal)) });
  };
}

const noSessions: SessionsPort = async args => { throw new Error(`unexpected sessions call: ${args.join(' ')}`); };
const noApi: HubApi = async path => { throw new Error(`unexpected API call: ${path}`); };

test('kb_search, kb_read and kb_write reach the knowledge routes, and a write carries the bot\u2019s name and scope', async t => {
  const calls: [string, unknown][] = [];
  const api: HubApi = async (pathname, body) => {
    if (pathname === '/api/knowledge/page' || pathname.startsWith('/api/knowledge/page?scope=bot&')) {
      throw new Error('off');
    }
    calls.push([pathname, body]);
    if (pathname === '/api/knowledge/pages') {
      return { path: 'topics/tycho.md', scope: 'shared', created: true, revision: '112233445566', pageBytes: 80, commit: 'abc', pushed: false, pushError: 'git push: unreachable' };
    }
    if (pathname.startsWith('/api/knowledge/search')) {
      return { total: 1, results: [{ path: 'topics/backups.md', scope: 'shared', lines: [{ line: 3, text: 'Backups go to aeor nightly.' }] }] };
    }
    return { path: 'index.md', scope: 'shared', revision: 'abcdef012345', text: '# Knowledge\n\n- [Backups](topics/backups.md): Nightly backups\n' };
  };
  const bot = await openTestBot(t, noSessions, { api });
  const call = (name: string, args: Record<string, string>) =>
    bot.faux.fauxAssistantMessage([bot.faux.fauxToolCall(name, args)], { stopReason: 'toolUse' });
  bot.respond(
    call('kb_search', { query: 'backups aeor' }),
    call('kb_read', {}),
    call('kb_write', { page: 'tycho', scope: 'shared', text: 'tycho has the GPU.', source: 'nvidia-smi on tycho', summary: 'Tycho GPU workstation' }),
    bot.faux.fauxAssistantMessage('Noted.'),
  );
  await bot.runtime.prompt('Where do backups go, and remember tycho has the GPU', 'followUp');
  await until(() => bot.mirrorLines().some(line => line.type === 'message' && textOf(line.message) === 'Noted.'), 'the run answers');
  assert.deepEqual(calls, [
    [`/api/knowledge/search?q=backups+aeor&botId=${BOT.id}&ancestors=1`, undefined],
    [`/api/knowledge/page?botId=${BOT.id}&ancestors=1`, undefined],
    ['/api/knowledge/pages', {
      page: 'tycho', scope: 'shared', botId: BOT.id, botName: 'Fleet', mode: 'append',
      text: 'tycho has the GPU.', author: 'Fleet', source: 'nvidia-smi on tycho', summary: 'Tycho GPU workstation',
    }],
  ]);
  const results = bot.mirrorLines().filter(line => line.type === 'message' && (line.message as Record<string, unknown>).role === 'toolResult')
    .map(line => textOf(line.message));
  assert.equal(results[0], '[shared] topics/backups.md\n  3: Backups go to aeor nightly.');
  assert.equal(results[1], '[shared] index.md (revision abcdef012345):\n\n# Knowledge\n\n- [Backups](topics/backups.md): Nightly backups\n');
  assert.equal(results[2], 'Saved: topics/tycho.md (revision 112233445566) (a new page, added to the index). It is not on the remote yet (git push: unreachable); the next write pushes it.');
});

test('request_review posts the deck to the bot\'s own session without waiting, and a refusal reaches the bot', async t => {
  const calls: [string, unknown][] = [];
  const api: HubApi = async (pathname, body) => {
    // The knowledge index the bot reads as it opens is off here.
    if (pathname.startsWith('/api/knowledge/')) throw new Error('off');
    calls.push([pathname, body]);
    if (calls.length > 1) throw new Error('cards has 7 items; max is 6 — ask fewer things now, or post a follow-up deck after these answers');
    return { review: { id: 'rv_0123456789abcdef' } };
  };
  const bot = await openTestBot(t, noSessions, { api });
  const cards = [{ id: 'mags', title: 'Magazines', context: 'Pick one.', questions: [{ id: 'q', type: 'choice', prompt: 'Which?', options: ['a', 'b'], default: 'a' }] }];
  const call = (args: Parameters<Faux['fauxToolCall']>[1]) =>
    bot.faux.fauxAssistantMessage([bot.faux.fauxToolCall('request_review', args)], { stopReason: 'toolUse' });
  bot.respond(call({ title: 'Looks', cards }), call({ title: 'Too big', cards }), bot.faux.fauxAssistantMessage('Posted.'));
  await bot.runtime.prompt('Ask me about the magazines', 'followUp');
  await until(() => bot.mirrorLines().some(line => line.type === 'message' && textOf(line.message) === 'Posted.'), 'the run answers');
  const route = `~sk1_${Buffer.from(JSON.stringify(['bot', BOT.id])).toString('base64url')}`;
  assert.deepEqual(calls[0], [`/api/sessions/${encodeURIComponent(route)}/reviews`, { title: 'Looks', cards, wait: false }]);
  const results = bot.mirrorLines().filter(line => line.type === 'message' && (line.message as Record<string, unknown>).role === 'toolResult')
    .map(line => line.message as Record<string, unknown>);
  assert.match(textOf(results[0]), /^Posted review rv_0123456789abcdef: 1 card, shown in your chat\./);
  assert.equal(results[1].isError, true);
  assert.match(textOf(results[1]), /^The review was refused: cards has 7 items; max is 6/);
});

test('request_review passes full-review fields, and review_answers reads one of the bot\'s reviews', async t => {
  const calls: [string, unknown][] = [];
  const result = { reviewId: 'rv_0123456789abcdef', status: 'submitted', answers: { chain_ok: { value: 'approve', default: true } } };
  const api: HubApi = async (pathname, body) => {
    if (pathname.startsWith('/api/knowledge/')) throw new Error('off');
    calls.push([pathname, body]);
    if (body !== undefined) return { review: { id: 'rv_0123456789abcdef' } };
    if (pathname.endsWith('/rv_0123456789abcdef')) return { review: { id: 'rv_0123456789abcdef' }, result };
    throw new Error('no such review');
  };
  const bot = await openTestBot(t, noSessions, { api });
  const cards = [{ id: 'chain', title: 'Chain lightning', context: 'Arcs cut to 5.', media: [{ src: '/page/tok12345678/chain.png', label: 'Pass 5' }] }];
  const call = (name: string, args: Parameters<Faux['fauxToolCall']>[1]) =>
    bot.faux.fauxAssistantMessage([bot.faux.fauxToolCall(name, args)], { stopReason: 'toolUse' });
  bot.respond(
    call('request_review', { title: 'Spells', mode: 'full', summary: 'Pass 5.', priority: 'blocking', cards }),
    call('review_answers', { reviewId: 'rv_0123456789abcdef' }),
    call('review_answers', { reviewId: 'rv_ffffffffffffffff' }),
    call('review_answers', { reviewId: 'nope' }),
    bot.faux.fauxAssistantMessage('Read.'),
  );
  await bot.runtime.prompt('Show me the spells', 'followUp');
  await until(() => bot.mirrorLines().some(line => line.type === 'message' && textOf(line.message) === 'Read.'), 'the run answers');
  const route = encodeURIComponent(`~sk1_${Buffer.from(JSON.stringify(['bot', BOT.id])).toString('base64url')}`);
  assert.deepEqual(calls, [
    [`/api/sessions/${route}/reviews`, { title: 'Spells', cards, wait: false, mode: 'full', summary: 'Pass 5.', priority: 'blocking' }],
    [`/api/sessions/${route}/reviews/rv_0123456789abcdef`, undefined],
    [`/api/sessions/${route}/reviews/rv_ffffffffffffffff`, undefined],
  ]);
  const results = bot.mirrorLines().filter(line => line.type === 'message' && (line.message as Record<string, unknown>).role === 'toolResult')
    .map(line => line.message as Record<string, unknown>);
  assert.match(textOf(results[0]), /^Posted full review rv_0123456789abcdef: 1 section, in the user's review inbox\./);
  assert.deepEqual(JSON.parse(textOf(results[1])), result);
  assert.deepEqual([results[2].isError, textOf(results[2])], [true, 'Could not read review rv_ffffffffffffffff: no such review']);
  assert.equal(results[3].isError, true);
  assert.match(textOf(results[3]), /^reviewId must be "rv_" followed by 16 hex digits/);
});

test('review_answers hands the model a full answer set at the submission cap whole, its last answer included', async t => {
  // Near the 256 KiB full-review submission cap: escaped control characters cost six bytes each in JSON.
  const answers: Record<string, unknown> = {};
  for (let index = 0; index < 21; index++) answers[`q${index}`] = { value: '\u0007'.repeat(2000), default: false };
  answers.last_q = { value: 'the last answer', default: false };
  const result = { reviewId: 'rv_0123456789abcdef', status: 'submitted', changedFromDefault: Object.keys(answers), answers };
  assert.ok(Buffer.byteLength(JSON.stringify(result)) > 240 * 1024);
  const api: HubApi = async pathname => {
    if (pathname.startsWith('/api/knowledge/')) throw new Error('off');
    return { review: { id: 'rv_0123456789abcdef' }, result };
  };
  const bot = await openTestBot(t, noSessions, { api });
  let seen = '';
  bot.respond(
    bot.faux.fauxAssistantMessage([bot.faux.fauxToolCall('review_answers', { reviewId: 'rv_0123456789abcdef' })], { stopReason: 'toolUse' }),
    (context) => { seen = textOf(context.messages.at(-1)); return bot.faux.fauxAssistantMessage('Read.'); },
  );
  await bot.runtime.prompt('What did I answer?', 'followUp');
  await until(() => bot.mirrorLines().some(line => line.type === 'message' && textOf(line.message) === 'Read.'), 'the run answers');
  assert.deepEqual(JSON.parse(seen), result);
});

function textOf(message: unknown): string {
  return runtimeModule.messageText(message);
}

test('a prompt streams as bridge events and lands in the mirror before message_end', async t => {
  const bot = await openTestBot(t, noSessions);
  bot.respond(bot.faux.fauxAssistantMessage('Hello from Fleet.'));
  const ends: number[] = [];
  const original = bot.mirrorLines;
  bot.events.push = function push(...items) {
    for (const item of items) if (item.event === 'message_end') ends.push(original().length);
    return Array.prototype.push.apply(this, items);
  };
  await bot.runtime.prompt('Hi', 'followUp');
  await until(() => bot.events.some(event => event.event === 'agent_end'), 'the run ends');
  const names = bot.events.map(event => event.event);
  assert.deepEqual(names.filter(name => name !== 'message_update'),
    ['agent_start', 'turn_start', 'message_start', 'message_end', 'message_start', 'message_end', 'turn_end', 'agent_end']);
  const lines = bot.mirrorLines();
  assert.equal(lines[0].type, 'session');
  assert.equal(lines[0].id, BOT.id);
  assert.deepEqual(lines.filter(line => line.type === 'session_info').map(line => line.name), ['Fleet']);
  const messages = lines.filter(line => line.type === 'message').map(line => line.message as Record<string, unknown>);
  assert.deepEqual(messages.map(message => message.role), ['user', 'assistant']);
  assert.equal(textOf(messages[1]), 'Hello from Fleet.');
  assert.ok(lines.some(line => line.type === 'model_change' && line.provider === 'faux'));
  assert.deepEqual(messages[0].content, [{ type: 'text', text: 'Hi' }], 'user text is a block, as Pi transcripts hold it');
  assert.equal(ends.length, 2);
  assert.ok(ends[1] >= lines.length, 'the assistant entry is on disk when message_end is emitted');
  for (let index = 2; index < lines.length; index++) assert.equal(lines[index].parentId, lines[index - 1].id, 'one linear chain');

  // A restarted relay continues the mirror where it stopped, without repeating anything.
  await bot.reopen();
  bot.respond(bot.faux.fauxAssistantMessage('Still here.'));
  await bot.runtime.prompt('Again', 'followUp');
  await until(() => bot.mirrorLines().filter(line => line.type === 'message').length === 4, 'the second turn is mirrored');
  const after = bot.mirrorLines().filter(line => line.type === 'message').map(line => textOf(line.message));
  assert.deepEqual(after, ['Hi', 'Hello from Fleet.', 'Again', 'Still here.']);
});

/** Each failed run's error text, as the bridge saw it; the failed answer itself, also an error, is shown before it. */
function runFailures(bot: Harness): string[] {
  return bot.events.filter(event => event.event === 'message_end' && (event.data.message as Record<string, unknown>).stopReason === 'error')
    .map(event => String((event.data.message as Record<string, unknown>).errorMessage)).filter(text => text.startsWith('model_error: '));
}

function answers(bot: Harness): string[] {
  return bot.mirrorLines().filter(line => line.type === 'message' && (line.message as Record<string, unknown>).role === 'assistant')
    .map(line => textOf(line.message)).filter(Boolean);
}

const EXPIRED = 'Your authentication token has expired. Please try refreshing it.';

test('retry runs again the request a failed run left unanswered, and is refused during a run or when nothing failed', async t => {
  const bot = await openTestBot(t, noSessions);
  await assert.rejects(bot.runtime.retry(), /^Error: Nothing to retry/);
  bot.respond(bot.faux.fauxAssistantMessage('', { stopReason: 'error', errorMessage: 'provider down' }));
  await bot.runtime.prompt('Check the backups', 'followUp');
  await until(() => runFailures(bot).length === 1 && !bot.runtime.busy, 'the run fails');
  assert.deepEqual(runFailures(bot), ['model_error: provider down'], 'a failure unrelated to the sign-in is shown as it was');

  const gate = held(() => bot.faux.fauxAssistantMessage('Backups are fine.'));
  bot.respond(gate.response);
  await bot.runtime.retry();
  await until(gate.started, 'the retry asks the model again');
  await assert.rejects(bot.runtime.retry(), /busy with a run/);
  gate.open();
  await until(() => answers(bot).includes('Backups are fine.') && !bot.runtime.busy, 'the request is answered');
  assert.equal(bot.requests.length, 2);
  assert.equal(textOf(bot.requests[1].filter(message => message.role === 'user').at(-1)), 'Check the backups', 'the same request, not a new one');
  assert.equal(bot.mirrorLines().filter(line => line.type === 'message' && (line.message as Record<string, unknown>).role === 'user').length, 1);
  await assert.rejects(bot.runtime.retry(), /^Error: Nothing to retry/, 'an answered request leaves nothing to retry');
});

test('a run the provider refused the sign-in for publishes only the note, and runs nothing again by itself', async t => {
  // The provider's words stand in for what a credential layer might say: none of it may reach the chat or the logs.
  const marker = 'SECRET-MARKER-7f3a9c';
  const logged: string[] = [];
  const bot = await openTestBot(t, noSessions, { log: line => logged.push(line) });
  bot.respond(bot.faux.fauxAssistantMessage('', { stopReason: 'error', errorMessage: `401 Unauthorized: token ${marker} rejected` }),
    bot.faux.fauxAssistantMessage('Back.'));
  await bot.runtime.prompt('Hi', 'followUp');
  const failures = () => bot.events.filter(event => event.event === 'message_end' && (event.data.message as Record<string, unknown>).stopReason === 'error')
    .map(event => (event.data.message as Record<string, unknown>).errorMessage);
  await until(() => failures().length >= 1 && !bot.runtime.busy, 'the run fails');
  await untilSettled(bot, 'nothing more runs');
  assert.deepEqual(new Set(failures()), new Set([runtimeModule.SIGN_IN_FAILED_NOTE]), 'the live events carry the note alone');
  const mirrored = bot.mirrorLines().filter(line => line.type === 'message' && (line.message as Record<string, unknown>).stopReason === 'error')
    .map(line => (line.message as Record<string, unknown>).errorMessage);
  assert.deepEqual(new Set(mirrored), new Set([runtimeModule.SIGN_IN_FAILED_NOTE]), 'the chat holds the note alone');
  const leaked = () => [JSON.stringify(bot.mirrorLines()), JSON.stringify(bot.events), logged.join('\n')].map(text => text.includes(marker));
  assert.deepEqual(leaked(), [false, false, false], 'neither the mirror, the live events nor the logs hold the provider error');
  assert.equal(bot.requests.length, 1, 'no automatic retry');
  await bot.runtime.retry();
  await until(() => answers(bot).includes('Back.') && !bot.runtime.busy, 'the retried request is answered');
  assert.deepEqual(leaked(), [false, false, false]);
});

test('signInRefused takes a refused sign-in, and not a wait or a quota that happens to say 401', () => {
  for (const detail of [EXPIRED, '401 Unauthorized', 'Request failed with status code 401', 'HTTP 401: {"error":"x"}', 'Invalid access token',
    'Your refresh token has been invalidated', 'invalid api key provided', 'Unauthorized', 'Request had insufficient authentication scopes.',
    'Google API error (401): Request had invalid authentication credentials']) {
    assert.equal(runtimeModule.signInRefused(detail), true, detail);
  }
  for (const detail of ['Try again in ~401 min', 'rate limited: retry in 401 seconds', 'provider down', '4010 tokens over', 'context is 401k tokens',
    'overloaded', '429 Too Many Requests: Quota exceeded for metric generate_requests (limit: 401 requests per day)',
    'error: quota of 401 requests per day used up', '401 seconds until retry', 'Daily quota reached: requests used (401)', undefined]) {
    assert.equal(runtimeModule.signInRefused(detail), false, String(detail));
  }
});

test('signInRefused takes an expired or revoked Google AI Ultra sign-in, and not a plan or allowance refusal', async () => {
  // pi-ai 1.9.0's own shapes: its classifier for the plan endpoint, and the ModelsError a refused token refresh becomes.
  // Dynamic: pi-ai is ESM-only and this test compiles to CommonJS.
  const { classifyGoogleInteractionsError } = await import('@earendil-works/pi-ai/api/google-interactions-errors');
  const { ModelsError } = await import('@earendil-works/pi-ai/models');
  const google = (status: number, message: string, extra: Record<string, unknown> = {}) => classifyGoogleInteractionsError({
    status, headers: new Headers(), modelId: 'gemini-4-neon',
    body: JSON.stringify([{ error: { code: status, message, ...extra } }]),
  }).message;
  // An invalid_grant or unauthorized_client refresh answer (the grant expired or was revoked) throws this text.
  const refreshRefused = new ModelsError('oauth', 'OAuth refresh failed for google-ai-ultra', {
    cause: new Error('Your Google AI Ultra plan sign-in is no longer valid. Run /login to sign in again.'),
  }).message;
  for (const detail of [
    refreshRefused,
    google(401, 'Request had invalid authentication credentials. Expected OAuth 2 access token, login cookie or other valid authentication credential.'),
    google(403, 'Request had insufficient authentication scopes.', { status: 'PERMISSION_DENIED' }),
  ]) assert.equal(runtimeModule.signInRefused(detail), true, detail);
  for (const detail of [
    google(403, 'The caller does not have permission'),
    google(429, "You've reached your monthly Google AI Ultra allowance in third-party apps."),
    google(400, 'gemini-4-carbon is not supported for per-user quota'),
    new ModelsError('oauth', 'OAuth refresh failed for google-ai-ultra', { cause: new Error('Google token refresh failed: 503') }).message,
  ]) assert.equal(runtimeModule.signInRefused(detail), false, detail);
});

const ULTRA_BOT: BotRow = { ...BOT, model: 'google-ai-ultra/gemini-4-neon' };
const POOL = "429 You've reached your monthly Google AI Ultra allowance in third-party apps. Resets in 2d 3h. Learn more: https://ai.dev/connect";
/** The note of a pool fallback that holds until `until`. */
const poolNote = (until: number) => `Google AI Ultra monthly allowance used up; this bot now uses your Gemini API key until ${new Date(until).toISOString().slice(0, 16).replace('T', ' ')} UTC. Send /retry to answer on the key.`;
const BACK_NOTE = 'Back on the Google AI Ultra plan.';
/** A per-minute limit pi-ai does not retry: the run fails at once. */
const PER_MINUTE = '429 Quota exceeded for metric generate_content_requests per minute.';
const ULTRA_SIGN_IN = 'OAuth refresh failed for google-ai-ultra: Your Google AI Ultra plan sign-in is no longer valid. Run /login to sign in again.';
const failed = (text: string) => (faux: Faux) => faux.fauxAssistantMessage('', { stopReason: 'error', errorMessage: text });

/** The model-switch notes, the answers as `provider: text`, and the run failures the chat shows. */
function ultraView(bot: Harness) {
  const lines = bot.mirrorLines();
  const messages = lines.filter(line => line.type === 'message').map(line => line.message as Record<string, unknown>);
  return {
    notes: lines.filter(line => line.customType === 'model-switch').map(line => (line.content as { text: string }[])[0].text),
    answers: messages.filter(message => message.role === 'assistant' && textOf(message)).map(message => `${String(message.provider)}: ${textOf(message)}`),
    failures: lines.filter(line => /-failed-\d+$/.test(String(line.id))).map(line => (line.message as Record<string, unknown>).errorMessage),
  };
}

/** auth.json with an Ultra grant whose DPoP key is `x` and access token `access`. */
function writeUltraAuth(file: string, x: string, access: string) {
  fs.writeFileSync(file, JSON.stringify({
    'google-ai-ultra': { type: 'oauth', refresh: 'refresh-secret', access, dpopKey: { kty: 'EC', crv: 'P-256', x, y: 'y', d: 'private-d' } },
  }));
}

test('ultraFailure takes a used-up pool or a refused sign-in, and never a plan denial, a zero limit or a rate limit', async () => {
  // Dynamic: pi-ai is ESM-only and this test compiles to CommonJS.
  const { classifyGoogleInteractionsError } = await import('@earendil-works/pi-ai/api/google-interactions-errors');
  const { ModelsError } = await import('@earendil-works/pi-ai/models');
  const google = (status: number, message: string, headers: Record<string, string> = {}) => classifyGoogleInteractionsError({
    status, headers: new Headers(headers), modelId: 'gemini-4-neon', body: JSON.stringify({ error: { code: status, message } }),
  }).message;
  const longWait = google(429, 'Resource has been exhausted (e.g. check quota).', { 'retry-after': '3600' });
  for (const [detail, kind] of [
    [google(429, "You've reached your monthly Google AI Ultra allowance in third-party apps."), 'pool'], [longWait, 'pool'], [POOL, 'pool'],
    // Streamed errors carry Google's own words, never pi-ai's classification.
    ["You've reached your monthly Google AI Ultra allowance in third-party apps.", 'pool'],
    [ULTRA_SIGN_IN, 'sign-in'], [google(401, 'Request had invalid authentication credentials.'), 'sign-in'],
    [google(429, 'Resource has been exhausted (e.g. check quota).', { 'retry-after': '30' }), null], [PER_MINUTE, null],
    [google(429, 'Rate limit exceeded for model gemini-4-neon (limit: 0 requests per day)'), null],
    ['Rate limit exceeded for model gemini-4-neon (limit: 0 requests per day)', null],
    [google(403, 'Unauthorized'), null], [google(402, 'Payment required'), null],
    ['Unauthorized: your Google account does not have an eligible Google AI Ultra plan.', null], ['Unauthorized: no eligible Google AI Ultra plan.', null],
    // pi-ai reads a Retry-After of 300 s as the allowance; Google's words say it is the per-minute limit.
    [google(429, 'Quota exceeded for metric generate_content_requests per minute.', { 'retry-after': '300' }), null],
    [google(429, 'Quota exceeded'), null], [google(400, 'gemini-4-neon is not supported for per-user quota'), null],
    [new ModelsError('oauth', 'OAuth refresh failed for google-ai-ultra', { cause: new Error('Google token refresh failed: 429 Too Many Requests') }).message, null],
    ['provider down', null], [undefined, null],
  ] as const) assert.equal(runtimeModule.ultraFailure(detail), kind, String(detail));
  assert.equal(runtimeModule.ultraPoolResetsAt(longWait, 0), 3_600_000);
  assert.equal(runtimeModule.ultraPoolResetsAt(POOL, 0), (2 * 24 + 3) * 3_600_000);
  for (const detail of ['429 no reset given', 'resets in 40d', `resets in ${'9'.repeat(400)}d`]) {
    assert.equal(runtimeModule.ultraPoolResetsAt(detail, 0), 24 * 3_600_000, detail);
  }
});

test('a used-up Ultra pool holds the Gemini API key with one note: /retry and later prompts answer on it, Ultra after the reset', async t => {
  const time = fakeClock();
  const start = time.clock.now();
  const bot = await openTestBot(t, noSessions, { row: () => ULTRA_BOT, ultra: { googleKey: true }, idleRollover: { ...noIdleRollover, clock: time.clock } });
  bot.respond(failed(POOL)(bot.faux));
  bot.respondGoogle(bot.faux.fauxAssistantMessage('Key one.'), bot.faux.fauxAssistantMessage('Key two.'));
  await bot.runtime.prompt('Hi', 'followUp');
  await until(() => ultraView(bot).notes.length === 1 && !bot.runtime.busy, 'the switch is noted');
  await untilSettled(bot, 'nothing runs on its own');
  assert.deepEqual([bot.requests.length, bot.runtime.model], [1, 'google/gemini-4-neon']);
  await bot.runtime.retry();
  await until(() => ultraView(bot).answers.length === 1 && !bot.runtime.busy, 'the key answers the retry');
  await bot.reopen();
  await bot.runtime.prompt('Again', 'followUp');
  await until(() => ultraView(bot).answers.length === 2 && !bot.runtime.busy, 'the key answers again');
  time.advance(3 * 24 * 3_600_000);
  bot.respond(bot.faux.fauxAssistantMessage('Ultra again.'));
  await bot.runtime.prompt('Later', 'followUp');
  await until(() => ultraView(bot).answers.length === 3 && !bot.runtime.busy, 'Ultra answers');
  assert.deepEqual(ultraView(bot), {
    notes: [poolNote(start + 51 * 3_600_000), BACK_NOTE], answers: ['google: Key one.', 'google: Key two.', 'google-ai-ultra: Ultra again.'], failures: [],
  });
  assert.equal(bot.requests.length, 4);
});

test('a pool hold counts from the failure, and one that ended during the key check is never installed', async t => {
  const time = fakeClock();
  const detail = "429 You've reached your monthly Google AI Ultra allowance in third-party apps. Resets in 1m.";
  const slowCheck = async () => { time.advance(2 * 60_000); return true; };
  const bot = await openTestBot(t, noSessions, {
    row: () => ULTRA_BOT, ultra: { googleKey: slowCheck }, idleRollover: { ...noIdleRollover, clock: time.clock }, responses: faux => [failed(detail)(faux)],
  });
  await bot.runtime.prompt('Hi', 'followUp');
  await until(() => ultraView(bot).failures.length === 1 && !bot.runtime.busy, 'the run fails');
  assert.deepEqual([ultraView(bot).notes, ultraView(bot).failures, bot.runtime.model], [[], [`model_error: ${detail}`], ULTRA_BOT.model]);
});

test('a request on the key resumed after a model edit never reaches the old key model', async t => {
  let row = ULTRA_BOT;
  const bot = await openTestBot(t, noSessions, { row: () => row, ultra: { googleKey: true }, responses: faux => [failed(POOL)(faux)] });
  await bot.runtime.prompt('Hi', 'followUp');
  await until(() => ultraView(bot).notes.length === 1 && !bot.runtime.busy, 'the switch is noted');
  let started = false;
  bot.respondGoogle((_context, options) => new Promise((_resolve, reject) => {
    started = true;
    options?.signal?.addEventListener('abort', () => reject(new Error('stopped')), { once: true });
  }), bot.faux.fauxAssistantMessage('Old key.'));
  await bot.runtime.retry();
  await until(() => started, 'the request on the key is in flight');
  row = { ...ULTRA_BOT, model: 'google-ai-ultra/gemini-4-argon' };
  await bot.reopen();
  await untilSettled(bot, 'the resumed run ends');
  assert.deepEqual([bot.requests.length, ultraView(bot).answers], [2, []], 'google/gemini-4-neon is not asked again');
});

test('a hold ends when pi loses the key, and with a model edit: the bot runs on its own model, never a key twin', async t => {
  let keyed = true;
  let row = ULTRA_BOT;
  const bot = await openTestBot(t, noSessions, { row: () => row, ultra: { googleKey: async () => keyed }, responses: faux => [failed(POOL)(faux)] });
  await bot.runtime.prompt('Hi', 'followUp');
  await until(() => ultraView(bot).notes.length === 1 && !bot.runtime.busy, 'the switch is noted');
  keyed = false;
  bot.respond(bot.faux.fauxAssistantMessage('Ultra again.'));
  await bot.runtime.prompt('Again', 'followUp');
  await until(() => ultraView(bot).answers.length === 1 && !bot.runtime.busy, 'Ultra answers');
  assert.deepEqual([ultraView(bot).notes.at(-1), ultraView(bot).answers], [BACK_NOTE, ['google-ai-ultra: Ultra again.']]);

  const edited = await openTestBot(t, noSessions, { row: () => row, ultra: { googleKey: true }, responses: faux => [failed(POOL)(faux)] });
  await edited.runtime.prompt('Hi', 'followUp');
  await until(() => ultraView(edited).notes.length === 1 && !edited.runtime.busy, 'the switch is noted');
  row = { ...ULTRA_BOT, model: 'google-ai-ultra/gemini-4-argon' };
  await edited.reopen();
  assert.equal(edited.runtime.model, row.model);
  row = ULTRA_BOT;
  await edited.reopen();
  assert.equal(edited.runtime.model, ULTRA_BOT.model, 'the hold was the old model\u2019s, and is gone');
});

test('an expired Ultra sign-in holds the key until a /login brings a new grant, not a token refresh; a /login during the check installs nothing', async t => {
  const authFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-auth-')), 'auth.json');
  t.after(() => fs.rmSync(path.dirname(authFile), { recursive: true, force: true }));
  writeUltraAuth(authFile, 'key-a', 'access-1');
  const bot = await openTestBot(t, noSessions, { row: () => ULTRA_BOT, ultra: { googleKey: true, authFile }, responses: faux => [failed(ULTRA_SIGN_IN)(faux)] });
  bot.respondGoogle(bot.faux.fauxAssistantMessage('Key one.'), bot.faux.fauxAssistantMessage('Key two.'));
  await bot.runtime.prompt('Hi', 'followUp');
  await until(() => ultraView(bot).notes.length === 1 && !bot.runtime.busy, 'the switch is noted');
  await bot.runtime.retry();
  await until(() => ultraView(bot).answers.length === 1 && !bot.runtime.busy, 'the key answers the retry');
  writeUltraAuth(authFile, 'key-a', 'access-2');
  await bot.runtime.prompt('Again', 'followUp');
  await until(() => ultraView(bot).answers.length === 2 && !bot.runtime.busy, 'the key answers after a token refresh');
  writeUltraAuth(authFile, 'key-b', 'access-3');
  bot.respond(bot.faux.fauxAssistantMessage('Ultra again.'));
  await bot.runtime.prompt('Signed in', 'followUp');
  await until(() => ultraView(bot).answers.length === 3 && !bot.runtime.busy, 'Ultra answers');
  assert.deepEqual(ultraView(bot), {
    notes: [
      'Google AI Ultra sign-in expired; this bot now uses your Gemini API key until you sign in again with /login google-ai-ultra. Send /retry to answer on the key.',
      BACK_NOTE,
    ],
    answers: ['google: Key one.', 'google: Key two.', 'google-ai-ultra: Ultra again.'], failures: [],
  });
  assert.ok(!/secret|private-d|access-/.test(JSON.stringify(bot.mirrorLines())), 'no credential reaches the chat');

  // The user signs in again while the fallback checks for a key: the failure stands, and the bot stays on Ultra.
  writeUltraAuth(authFile, 'key-c', 'access-4');
  const relogin = async () => { writeUltraAuth(authFile, 'key-d', 'access-5'); return true; };
  const raced = await openTestBot(t, noSessions, { row: () => ULTRA_BOT, ultra: { googleKey: relogin, authFile }, responses: faux => [failed(ULTRA_SIGN_IN)(faux)] });
  await raced.runtime.prompt('Hi', 'followUp');
  await until(() => ultraView(raced).failures.length === 1 && !raced.runtime.busy, 'the run fails');
  assert.deepEqual([ultraView(raced).notes, ultraView(raced).failures, raced.runtime.model], [[], [runtimeModule.SIGN_IN_FAILED_NOTE], ULTRA_BOT.model]);
});

test('without a key or model, off the plan, at a rate limit, or for a bot not on Ultra, a run fails as it did', async t => {
  const notOnPlan = '429 Rate limit exceeded (limit: 0 requests per day) gemini-4-neon is not available on the Google AI Ultra plan. Choose another model.';
  for (const [googleKey, detail, shown, googleModel] of [
    [false, POOL, `model_error: ${POOL}`, undefined], [false, ULTRA_SIGN_IN, runtimeModule.SIGN_IN_FAILED_NOTE, undefined],
    [true, notOnPlan, `model_error: ${notOnPlan}`, undefined], [true, POOL, `model_error: ${POOL}`, 'gemini-4-argon'],
    [true, PER_MINUTE, `model_error: ${PER_MINUTE}`, undefined],
  ] as const) {
    const bot = await openTestBot(t, noSessions, { row: () => ULTRA_BOT, ultra: { googleKey, googleModel }, responses: faux => [failed(detail)(faux)] });
    await bot.runtime.prompt('Hi', 'followUp');
    await until(() => ultraView(bot).failures.length === 1 && !bot.runtime.busy, 'the run fails');
    await untilSettled(bot, 'nothing more runs');
    assert.deepEqual([ultraView(bot).notes, ultraView(bot).failures, bot.requests.length, bot.runtime.model], [[], [shown], 1, ULTRA_BOT.model], detail);
  }
  const plain = await openTestBot(t, noSessions, { responses: faux => [failed(POOL)(faux)] });
  await plain.runtime.prompt('Hi', 'followUp');
  await until(() => ultraView(plain).failures.length === 1 && !plain.runtime.busy, 'the run fails');
  assert.deepEqual([ultraView(plain).notes, plain.runtime.model], [[], BOT.model]);
});

test('a fallback whose failed run a later prompt has answered meanwhile installs nothing', async t => {
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  let asked = false;
  const googleKey = async () => { asked = true; await gate; return true; };
  const bot = await openTestBot(t, noSessions, { row: () => ULTRA_BOT, ultra: { googleKey }, responses: faux => [failed(POOL)(faux), faux.fauxAssistantMessage('Answered B.')] });
  await bot.runtime.prompt('A', 'followUp');
  await until(() => asked, 'the fallback checks for a key');
  await bot.runtime.prompt('B', 'followUp');
  await until(() => bot.requests.length === 2, 'B runs');
  while ((await bot.runtime.activity()).running) await new Promise(resolve => setTimeout(resolve, 10));
  release();
  await until(() => ultraView(bot).answers.includes('google-ai-ultra: Answered B.') && !bot.runtime.busy, 'B is shown');
  await untilSettled(bot, 'nothing more runs');
  assert.deepEqual([ultraView(bot).notes, bot.requests.length, bot.runtime.model], [[], 2, ULTRA_BOT.model]);
});

test('no run starts on the key after its hold ends: a worker report and a rescue turn run on Ultra, a successor fails', async t => {
  // A worker report arriving after the reset.
  const worker = scriptedWorker();
  const time = fakeClock();
  const bot = await openTestBot(t, worker.port, { row: () => ULTRA_BOT, ultra: { googleKey: true }, idleRollover: { ...noIdleRollover, clock: time.clock } });
  bot.respond(
    bot.faux.fauxAssistantMessage([bot.faux.fauxToolCall('spawn_worker', { name: 'clock', brief: 'sleep 75; date' })], { stopReason: 'toolUse' }),
    bot.faux.fauxAssistantMessage('Started clock.'),
    failed(POOL)(bot.faux),
  );
  await bot.runtime.prompt('Start a worker', 'followUp');
  await until(() => worker.polls() >= 1 && !bot.runtime.busy, 'the watcher polls');
  await bot.runtime.prompt('Hi', 'followUp');
  await until(() => ultraView(bot).notes.length === 1 && !bot.runtime.busy, 'the switch is noted');
  time.advance(3 * 24 * 3_600_000);
  bot.respond(relay(bot));
  worker.answer('done');
  await until(() => ultraView(bot).answers.some(answer => answer.includes('Relayed:')) && !bot.runtime.busy, 'the report is answered');
  assert.deepEqual([ultraView(bot).notes.length, ultraView(bot).notes[1], ultraView(bot).answers.at(-1)?.split(':')[0]], [2, BACK_NOTE, 'google-ai-ultra']);

  // A full window on the key whose run outlasts the hold: its rescue turn runs on Ultra.
  const rescue = fakeClock();
  const full = await openTestBot(t, noSessions, {
    row: () => ULTRA_BOT, ultra: { googleKey: true }, idleRollover: { ...noIdleRollover, clock: rescue.clock }, contextWindow: 100_000,
  });
  full.respond(failed(POOL)(full.faux), full.faux.fauxAssistantMessage('Rescue on Ultra.'));
  full.respondGoogle(() => { rescue.advance(3 * 24 * 3_600_000); return full.faux.fauxAssistantMessage('Did heavy work.'); });
  await full.runtime.prompt('Hi', 'followUp');
  await until(() => ultraView(full).notes.length === 1 && !full.runtime.busy, 'the switch is noted');
  await full.runtime.prompt(`Heavy work ${'w'.repeat(340_000)}`, 'followUp');
  await until(() => ultraView(full).answers.includes('google-ai-ultra: Rescue on Ultra.'), 'the rescue turn runs on Ultra');
  assert.equal(customs(full, 'bot-context-limit').length, 1);

  // The hold ends during a run on the key: its next step finds no key, and the bot is back on Ultra.
  const mid = fakeClock();
  const successor = await openTestBot(t, noSessions, { row: () => ULTRA_BOT, ultra: { googleKey: true }, idleRollover: { ...noIdleRollover, clock: mid.clock } });
  successor.respond(failed(POOL)(successor.faux));
  successor.respondGoogle(() => {
    mid.advance(3 * 24 * 3_600_000);
    return successor.faux.fauxAssistantMessage([successor.faux.fauxToolCall('context_notes', { action: 'read' })], { stopReason: 'toolUse' });
  });
  await successor.runtime.prompt('Hi', 'followUp');
  await until(() => ultraView(successor).notes.length === 1 && !successor.runtime.busy, 'the switch is noted');
  await successor.runtime.retry();
  await until(() => ultraView(successor).failures.length === 1 && !successor.runtime.busy, 'the next step fails');
  assert.deepEqual([ultraView(successor).failures, ultraView(successor).notes.at(-1), successor.requests.length, successor.runtime.model],
    [['no_model: Model google/gemini-4-neon is not available'], BACK_NOTE, 2, ULTRA_BOT.model]);
});

test('a retry whose failed run a later prompt has answered meanwhile is refused, and starts no run on the answered context', async t => {
  // The bot's end-of-run handling of the failed run is held at its answer to the asking bot, so its view still says
  // the run failed while a prompt runs and is answered: only the durable check can tell.
  let release: () => void = () => {};
  const answering = new Promise<void>(resolve => { release = resolve; });
  let asked = false;
  const api: HubApi = async pathname => {
    if (!pathname.endsWith('/answer')) throw new Error(`unexpected API call: ${pathname}`);
    asked = true;
    await answering;
    return {};
  };
  const bot = await openTestBot(t, noSessions, { api });
  bot.respond(bot.faux.fauxAssistantMessage('', { stopReason: 'error', errorMessage: 'provider down' }), bot.faux.fauxAssistantMessage('Answered B.'));
  await bot.runtime.deliver({ kind: 'ask', requestId: 'ask-1', text: 'Which host has the GPU?', data: { askId: 'a1', from: 'other', question: 'GPU?', chain: 'c1', hop: 1 } });
  await until(() => asked, 'the failed run ends, held at its answer');
  assert.equal(bot.runtime.busy, false);
  await bot.runtime.prompt('B', 'followUp');
  await until(() => bot.requests.length === 2, 'B runs');
  let refusal = 'busy with a run';
  const deadline = Date.now() + 10_000;
  // While B runs a retry is refused as busy; once B is answered, only as nothing to retry.
  while (/busy with a run/.test(refusal)) {
    if (Date.now() > deadline) throw new Error('timed out: B is answered');
    await new Promise(resolve => setTimeout(resolve, 10));
    try { await bot.runtime.retry(); refusal = 'admitted'; } catch (error) { refusal = String(error); }
  }
  assert.match(refusal, /^Error: Nothing to retry/);
  assert.equal(bot.runtime.busy, false, 'the view still held the failed run');
  release();
  await until(() => answers(bot).includes('Answered B.') && !bot.runtime.busy, 'B is shown');
  await untilSettled(bot, 'nothing more runs');
  assert.equal(bot.requests.length, 2, 'no run on the answered context');
  const failures = bot.events.filter(event => event.event === 'message_end' && (event.data.message as Record<string, unknown>).stopReason === 'error')
    .map(event => String((event.data.message as Record<string, unknown>).errorMessage)).filter(text => /^[a-z_]+: /.test(text));
  assert.deepEqual(failures, ['model_error: provider down'], 'no run failure past the one retried');
});

test('a CI attempt wakes the bot and is mirrored as one notice across relay restarts', async t => {
  const bot = await openTestBot(t, noSessions);
  const input = {
    kind: 'ci' as const, requestId: 'ci:mrpink604/pi-dish:123:2',
    text: '[CI failure]\nTests failed on main.', data: { repo: 'MrPink604/pi-dish', runId: 123, attempt: 2 },
  };
  bot.respond(bot.faux.fauxAssistantMessage('Received.'));
  await bot.runtime.deliver(input);
  await until(() => bot.events.some(event => event.event === 'agent_end'), 'the bot reacts to CI');
  await bot.reopen();
  await bot.runtime.deliver(input);
  bot.respond(bot.faux.fauxAssistantMessage('Still here.'));
  await bot.runtime.prompt('Continue', 'followUp');
  await until(() => bot.requests.length >= 2 && !bot.runtime.busy, 'the bot drains its queue');
  assert.deepEqual(bot.mirrorLines().filter(line => line.customType === 'bot-ci').map(textOf), [input.text]);
  assert.equal(bot.requests.length, 2, 're-delivery did not start another CI turn');
});

test('a tool call maps to tool_execution events and its result to the mirror', async t => {
  const calls: string[][] = [];
  const bot = await openTestBot(t, async args => {
    calls.push(args);
    return args.includes('--json') ? JSON.stringify({ hosts: [{ self: true, name: null, label: 'beelink', reachable: true, capabilities: {} }] }) : 'beelink\treachable\tself\n';
  });
  bot.respond(
    bot.faux.fauxAssistantMessage([bot.faux.fauxToolCall('sessions', { action: 'hosts' })], { stopReason: 'toolUse' }),
    bot.faux.fauxAssistantMessage('One host: beelink.'),
  );
  await bot.runtime.prompt('Which hosts?', 'followUp');
  await until(() => bot.events.some(event => event.event === 'agent_end'), 'the run ends');
  // The model reads the CLI's text; the JSON is the value a script would get.
  assert.deepEqual(calls.sort(), [['hosts'], ['hosts', '--json']]);
  const result = bot.mirrorLines().find(line => line.type === 'message' && (line.message as Record<string, unknown>).role === 'toolResult');
  assert.equal(textOf(result?.message), 'beelink\treachable\tself');
  const start = bot.events.find(event => event.event === 'tool_execution_start');
  const end = bot.events.find(event => event.event === 'tool_execution_end');
  assert.equal(start?.data.toolName, 'sessions');
  assert.deepEqual(start?.data.args, { action: 'hosts' });
  assert.equal(end?.data.toolCallId, start?.data.toolCallId);
  assert.equal(end?.data.isError, false);
  const roles = bot.mirrorLines().filter(line => line.type === 'message').map(line => (line.message as Record<string, unknown>).role);
  assert.deepEqual(roles, ['user', 'assistant', 'toolResult', 'assistant']);
});

/** A sessions port for one worker that works for `busyPolls` polls, then answers. */
function workerSessions(busyPolls: number) {
  const calls: string[][] = [];
  let polls = 0;
  const port: SessionsPort = async args => {
    calls.push(args);
    if (args[0] === 'spawn') return JSON.stringify({ sessionId: 'worker-1', harness: 'pi' });
    if (args[0] === 'resolve') {
      polls++;
      return JSON.stringify({ session: { id: 'worker-1', isActive: true, turnInProgress: polls <= busyPolls } });
    }
    if (args[0] === 'show') {
      const done = polls > busyPolls;
      return JSON.stringify({ totalMessages: done ? 2 : 1, messages: [done
        ? { role: 'assistant', content: [{ type: 'text', text: 'WORKER-OK main' }] }
        : { role: 'user', content: 'brief' }] });
    }
    throw new Error(`unexpected ${args[0]}`);
  };
  return { port, calls, polls: () => polls };
}

test('spawn_worker returns the ref at once and the worker\u2019s answer arrives once as a report', async t => {
  const worker = workerSessions(2);
  const bot = await openTestBot(t, worker.port);
  bot.respond(
    bot.faux.fauxAssistantMessage([bot.faux.fauxToolCall('spawn_worker', { name: 'branch check', brief: 'Report the git branch.' })], { stopReason: 'toolUse' }),
    bot.faux.fauxAssistantMessage('Started branch check as worker-1.'),
    (context) => bot.faux.fauxAssistantMessage(`Relayed: ${textOf(context.messages.at(-1))}`),
  );
  await bot.runtime.prompt('Which branch is checked out?', 'followUp');
  await until(() => bot.mirrorLines().some(line => line.type === 'message' && textOf(line.message).startsWith('Relayed:')), 'the report is answered');
  const spawns = worker.calls.filter(args => args[0] === 'spawn');
  assert.equal(spawns.length, 1);
  assert.deepEqual(spawns[0].slice(0, 2), ['spawn', '--json']);
  assert.match(spawns[0][spawns[0].indexOf('--name') + 1], /^branch check · [0-9a-f]{8}$/);
  assert.equal(spawns[0][spawns[0].indexOf('--prompt') + 1], 'Report the git branch.');
  const result = bot.mirrorLines().find(line => line.type === 'message' && (line.message as Record<string, unknown>).role === 'toolResult');
  assert.match(textOf(result?.message), /Ref: worker-1/);
  const reports = bot.mirrorLines().filter(line => line.customType === 'bot-worker-report');
  assert.equal(reports.length, 1);
  assert.match(textOf(reports[0]), /^\[worker report\] "branch check" \(worker-1\) finished\.\n\nWORKER-OK main$/);
  assert.equal(bot.events.filter(event => event.event === 'agent_start').length, 2, 'the report starts its own run');
});

test('a watch asks once per wake, and every wait it schedules is spread', async t => {
  t.mock.method(Math, 'random', () => 0.999999); // The earliest poll: a fifth before the 400 ms interval.
  let asked: string[][] = [];
  let answers = [{ busy: true, total: 1 }];
  const bot = await openTestBot(t, async args => {
    if (args[0] === 'spawn') return JSON.stringify({ sessionId: 'worker-1', harness: 'pi' });
    asked.push(args);
    const { busy, total } = answers.length > 1 ? answers.shift()! : answers[0];
    return JSON.stringify({
      session: { id: 'worker-1', isActive: true, turnInProgress: busy },
      window: { totalMessages: total, messages: [{ role: 'assistant', content: `ANSWER ${total}` }] },
    });
  }, { pollMs: { first: 400, max: 400 } });
  bot.respond(toolCall(bot, 'spawn_worker', { name: 'one', brief: 'Go.' }), bot.faux.fauxAssistantMessage('Started.'), relay(bot));
  await bot.runtime.prompt('Go', 'followUp');
  await until(() => said(bot, 'Started.') && asked.length > 0, 'the watch runs');

  const sqlite = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
  const dbPath = path.join(path.dirname(path.dirname(bot.mirrorPath)), 'durable.sqlite');
  await bot.reopen(() => {
    const db = new sqlite.DatabaseSync(dbPath);
    try {
      // Every state a wake commits, with the time left until the deadline it set.
      db.exec(`
        CREATE TABLE wakes (phase TEXT, since INTEGER, reports INTEGER, wait REAL);
        CREATE TRIGGER cap_wake AFTER UPDATE OF record ON tasks
        WHEN NEW.kind = 'bot.worker-watch' AND (NEW.status = 'sleeping' OR (json_extract(NEW.record, '$.state.checkpoint.phase') = 'report'
          AND json_extract(OLD.record, '$.state.checkpoint.phase') = 'poll'))
        BEGIN INSERT INTO wakes VALUES (json_extract(NEW.record, '$.state.checkpoint.phase'), json_extract(NEW.record, '$.state.checkpoint.since'),
          json_extract(NEW.record, '$.state.checkpoint.reports'), json_extract(NEW.record, '$.state.until') - unixepoch('subsec') * 1000); END;
      `);
      // A script already took the answer of 2 messages.
      const rev = db.prepare(
        `SELECT r.document_id, r.seq, r.content FROM document_revisions r JOIN documents d ON d.id = r.document_id WHERE d.kind = 'bot.memory' ORDER BY r.seq DESC LIMIT 1`,
      ).get() as { document_id: number; seq: number; content: string };
      const memory = JSON.parse(rev.content) as { workers: Record<string, WorkerRecord & { seen?: number }> };
      Object.values(memory.workers)[0]!.seen = 2;
      db.prepare('UPDATE document_revisions SET content = ? WHERE document_id = ? AND seq = ?').run(JSON.stringify(memory), rev.document_id, rev.seq);
    } finally { db.close(); }
    asked = [];
    answers = [{ busy: true, total: 1 }, { busy: false, total: 2 }, { busy: false, total: 4 }];
  });
  type Wake = { phase: string; since: number; reports: number; wait: number };
  let wakes: Wake[] = [];
  await until(() => {
    const db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    try { wakes = db.prepare('SELECT * FROM wakes').all() as Wake[]; } finally { db.close(); }
    // The report's own commit goes back to sleep without a poll.
    return wakes.length === 5 && asked.length === 4;
  }, 'one question per wake');
  for (const args of asked) assert.deepEqual(args, ['resolve', 'worker-1', '--json', '--fields', 'all', '--last-message']);
  // Still working, answer already taken, reported, watching again after the report, nothing new.
  assert.deepEqual(wakes.map(wake => [wake.phase, wake.since > 1 ? wake.since : 'start', wake.reports]),
    [['poll', 'start', 0], ['poll', 2, 0], ['report', 4, 1], ['poll', 4, 1], ['poll', 4, 1]]);
  for (const { phase, wait } of wakes) if (phase === 'poll') assert.ok(wait > 0 && wait <= 321, `a wait of ${wait} ms is not spread`);
  assert.equal(reportsOf(bot).length, 1);
});

test('a spread wait is up to a fifth early and never late', t => {
  const random = t.mock.method(Math, 'random', () => 0);
  assert.equal(runtimeModule.jittered(60_000), 60_000);
  random.mock.mockImplementation(() => 0.999999);
  assert.equal(runtimeModule.jittered(60_000), 48_000);
});

test('a relay restarted while a worker runs delivers the report once', async t => {
  let worker = workerSessions(1_000_000);
  const bot = await openTestBot(t, args => worker.port(args));
  bot.respond(
    bot.faux.fauxAssistantMessage([bot.faux.fauxToolCall('spawn_worker', { name: 'slow', brief: 'Take a while.' })], { stopReason: 'toolUse' }),
    bot.faux.fauxAssistantMessage('Started slow.'),
  );
  await bot.runtime.prompt('Start the slow one', 'followUp');
  await until(() => worker.polls() >= 2, 'the watcher polls');
  // The worker finishes while the relay is down; the watcher resumes from storage.
  await bot.reopen(() => { worker = workerSessions(0); });
  bot.respond((context) => bot.faux.fauxAssistantMessage(`Relayed: ${textOf(context.messages.at(-1))}`));
  await until(() => bot.mirrorLines().filter(line => line.customType === 'bot-worker-report').length === 1, 'the report arrives', 15_000);
  await until(() => bot.mirrorLines().some(line => line.type === 'message' && textOf(line.message).startsWith('Relayed:')), 'the report is answered');
  // Nothing signals a report that never comes: give a duplicate the time of several polls to show up.
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(bot.mirrorLines().filter(line => line.customType === 'bot-worker-report').length, 1, 'never twice');
  assert.equal(worker.calls.filter(args => args[0] === 'spawn').length, 0, 'the worker is not launched again');
});

const WORKER_ID = '2026-11-20T10-07-13-963Z_01a1f86c-1111-4222-8333-444455556666';

const workerRecord = (sessionId: string, host: string | null, ref = host ? `${host}/${sessionId}` : sessionId): WorkerRecord => ({
  name: sessionId, ref, sessionId, harness: 'pi', host, startedAt: '', reports: 0,
});

test('worker ownership resolves full, unique, host-qualified and UUID-prefix refs without ordinal fallback or crossing hosts', () => {
  const desktopA = workerRecord('2026-11-21T02-49-16-118Z_01a1fc02-2055-722e-84fc-ff1a34d00ade', 'desktop', 'desktop/2026-11-21T02-49-16-118Z_01a1fc02-2055-722e-84fc-ff1a34d00ade');
  const desktopB = workerRecord('2026-11-21T02-49-16-119Z_01a1fc02-3055-722e-84fc-ff1a34d00ade', 'desktop', 'desktop/2026-11-21T02-49-16-119Z_01a1fc02-3055-722e-84fc-ff1a34d00ade');
  const beelink = workerRecord('2026-11-21T02-49-16-120Z_01a1fc02-4055-722e-84fc-ff1a34d00ade', 'beelink', '01a1fc02');
  const memory = { notebook: '', notebookSavedIn: -1, windows: [], workers: { a: desktopA, b: desktopB, c: beelink } };

  assert.equal(workerRefMatches(desktopA, desktopA.sessionId), true);
  assert.equal(workerRefMatches(desktopA, `desktop/${desktopA.sessionId}`), true);
  assert.equal(workerRefMatches(beelink, 'beelink/01a1fc02'), true);
  assert.equal(workerRefMatches(desktopA, 'beelink/01a1fc02'), false);
  assert.equal(findOwnedWorker(memory, desktopA.sessionId)?.[0], 'a');
  assert.equal(findOwnedWorker(memory, 'desktop/01a1fc02'), undefined, 'an ambiguous prefix on that host is refused');
  // Direct UUID prefixes resolve the matching owned worker; non-owned colliding UUIDv7 refs (like C = 01a1fc02-1)
  // and legacy ordinal guesses (-0, -1) must NEVER resolve to an unrelated owned worker.
  assert.equal(findOwnedWorker(memory, 'desktop/01a1fc02-2')?.[0], 'a');
  assert.equal(findOwnedWorker(memory, 'desktop/01a1fc02-3')?.[0], 'b');
  assert.equal(findOwnedWorker(memory, 'desktop/01a1fc02-1'), undefined, 'non-owned C ref must not match worker B via ordinal 1');
  assert.equal(findOwnedWorker(memory, '01a1fc02-1'), undefined, 'unqualified non-owned C ref must not match worker B via ordinal 1');
  assert.equal(findOwnedWorker(memory, 'desktop/01a1fc02-0'), undefined, 'ordinal -0 fallback is removed');
  assert.equal(findOwnedWorker(memory, 'desktop/'), undefined, 'empty id segment never matches');
  assert.equal(findOwnedWorker(memory, '-0'), undefined, 'bare ordinal without prefix never matches');
  assert.equal(findOwnedWorker(memory, 'beelink/01a1fc02')?.[0], 'c', 'a short ref remains usable when unique on its host');
});

test('sessions send canonicalizes direct owned worker refs and passes non-owned colliding refs raw to the CLI', async t => {
  const idA = '2026-11-21T02-49-16-118Z_01a1fc02-2055-722e-84fc-ff1a34d00ade';
  const idB = '2026-11-21T02-49-16-119Z_01a1fc02-3055-722e-84fc-ff1a34d00ade';
  const spawnIds = [idA, idB];
  const calls: string[][] = [];
  const port: SessionsPort = async args => {
    calls.push(args);
    if (args[0] === 'spawn') return JSON.stringify({ sessionId: spawnIds.shift(), harness: 'pi' });
    if (args[0] === 'resolve') return JSON.stringify({ session: { id: args[1], isActive: true, turnInProgress: true } });
    if (args[0] === 'send') return JSON.stringify({ ok: true, sentTo: args[1] });
    throw new Error(`unexpected ${args[0]}`);
  };
  const bot = await openTestBot(t, port);
  bot.respond(
    bot.faux.fauxAssistantMessage([
      bot.faux.fauxToolCall('spawn_worker', { name: 'worker A', host: 'desktop', brief: 'Work A' }),
      bot.faux.fauxToolCall('spawn_worker', { name: 'worker B', host: 'desktop', brief: 'Work B' }),
    ], { stopReason: 'toolUse' }),
    bot.faux.fauxAssistantMessage([
      bot.faux.fauxToolCall('sessions', { action: 'send', ref: 'desktop/01a1fc02-1', message: 'For non-owned C' }),
      bot.faux.fauxToolCall('sessions', { action: 'send', ref: 'desktop/01a1fc02-2', message: 'For owned A' }),
    ], { stopReason: 'toolUse' }),
    bot.faux.fauxAssistantMessage('Sent both.'),
  );
  await bot.runtime.prompt('Spawn A and B then send to C and A', 'followUp');
  await until(() => bot.mirrorLines().some(line => line.type === 'message' && textOf(line.message) === 'Sent both.'), 'both sends finish');

  const sends = calls.filter(args => args[0] === 'send');
  assert.deepEqual(sends, [
    ['send', 'desktop/01a1fc02-1', '--json', '--', 'For non-owned C'],
    ['send', `desktop/${idA}`, '--json', '--', 'For owned A'],
  ]);
});

test('sessions send skips closed owned workers while read still resolves them', async t => {
  const idA = '2026-11-21T02-49-16-118Z_01a1fc02-2055-722e-84fc-ff1a34d00ade';
  const idB = '2026-11-21T02-49-16-119Z_01a1fc02-3055-722e-84fc-ff1a34d00ade';

  // Unit check: openOnly skips closed workers so shared prefixes resolve the open worker and closed-only refs miss.
  const closedA: WorkerRecord = { ...workerRecord(idA, 'desktop', `desktop/${idA}`), closedAt: '2026-11-21T03:00:00.000Z' };
  const openB = workerRecord(idB, 'desktop', `desktop/${idB}`);
  const mixed = { notebook: '', notebookSavedIn: -1, windows: [], workers: { a: closedA, b: openB } };
  assert.equal(findOwnedWorker(mixed, 'desktop/01a1fc02'), undefined, 'default lookup still treats closed + open prefix as ambiguous');
  assert.equal(findOwnedWorker(mixed, 'desktop/01a1fc02', { openOnly: true })?.[0], 'b', 'openOnly skips closed A and resolves open B');
  assert.equal(findOwnedWorker(mixed, 'desktop/01a1fc02-2')?.[0], 'a', 'default lookup still resolves closed A for read/close');
  assert.equal(findOwnedWorker(mixed, 'desktop/01a1fc02-2', { openOnly: true }), undefined, 'openOnly never matches closed A');
  const onlyClosed = { notebook: '', notebookSavedIn: -1, windows: [], workers: { a: closedA } };
  assert.equal(findOwnedWorker(onlyClosed, 'desktop/01a1fc02', { openOnly: true }), undefined, 'openOnly never matches sole closed worker');

  // Integration check through sessions tool: close A, then send using shared prefix and closed-A prefix; close B and send again.
  const spawnIds = [idA, idB];
  const calls: string[][] = [];
  const closedRefs = new Set<string>();
  const port: SessionsPort = async args => {
    calls.push(args);
    if (args[0] === 'spawn') return JSON.stringify({ sessionId: spawnIds.shift(), harness: 'pi' });
    if (args[0] === 'close') { closedRefs.add(args[1]); return '{"ok":true}'; }
    if (args[0] === 'resolve') return JSON.stringify({ session: { id: args[1], isActive: !closedRefs.has(args[1]), turnInProgress: !closedRefs.has(args[1]) } });
    if (args[0] === 'send') return JSON.stringify({ ok: true, sentTo: args[1] });
    if (args[0] === 'read') return 'transcript text';
    if (args[0] === 'show') return JSON.stringify({ totalMessages: 1, messages: [{ role: 'assistant', content: 'done' }] });
    throw new Error(`unexpected ${args[0]}`);
  };
  const bot = await openTestBot(t, port, { pollMs: { first: 60_000, max: 60_000 } });
  bot.respond(
    bot.faux.fauxAssistantMessage([
      bot.faux.fauxToolCall('spawn_worker', { name: 'worker A', host: 'desktop', brief: 'Work A' }),
      bot.faux.fauxToolCall('spawn_worker', { name: 'worker B', host: 'desktop', brief: 'Work B' }),
    ], { stopReason: 'toolUse' }),
    bot.faux.fauxAssistantMessage([
      bot.faux.fauxToolCall('sessions', { action: 'close', ref: 'desktop/01a1fc02-2' }),
    ], { stopReason: 'toolUse' }),
    bot.faux.fauxAssistantMessage([
      bot.faux.fauxToolCall('sessions', { action: 'send', ref: 'desktop/01a1fc02', message: 'For open B' }),
      bot.faux.fauxToolCall('sessions', { action: 'send', ref: 'desktop/01a1fc02-2', message: 'Raw closed prefix' }),
      bot.faux.fauxToolCall('sessions', { action: 'read', ref: 'desktop/01a1fc02-2' }),
    ], { stopReason: 'toolUse' }),
    bot.faux.fauxAssistantMessage([
      bot.faux.fauxToolCall('sessions', { action: 'close', ref: 'desktop/01a1fc02-3' }),
    ], { stopReason: 'toolUse' }),
    bot.faux.fauxAssistantMessage([
      bot.faux.fauxToolCall('sessions', { action: 'send', ref: 'desktop/01a1fc02', message: 'For non-owned live session' }),
    ], { stopReason: 'toolUse' }),
    bot.faux.fauxAssistantMessage('Done.'),
  );
  await bot.runtime.prompt('Spawn, close A, send and read, then close B and send', 'followUp');
  await until(() => bot.mirrorLines().some(line => line.type === 'message' && textOf(line.message) === 'Done.'), 'send/read sequence completes');

  const sends = calls.filter(args => args[0] === 'send');
  assert.deepEqual(sends, [
    ['send', `desktop/${idB}`, '--json', '--', 'For open B'],
    ['send', 'desktop/01a1fc02-2', '--json', '--', 'Raw closed prefix'],
    ['send', 'desktop/01a1fc02', '--json', '--', 'For non-owned live session'],
  ]);
  const reads = calls.filter(args => args[0] === 'read');
  assert.deepEqual(reads, [['read', `desktop/${idA}`]]);
});

/** A sessions port for one worker the test drives: it works until `answer`, and `close` stops it. */
function scriptedWorker() {
  const calls: string[][] = [];
  const state = { active: true, busy: true, ask: false, messages: [{ role: 'user', content: 'brief' }] as Record<string, unknown>[] };
  const port: SessionsPort = async args => {
    calls.push(args);
    if (args[0] === 'spawn') return JSON.stringify({ sessionId: WORKER_ID, harness: 'pi' });
    if (args[0] === 'resolve') {
      return JSON.stringify({ session: { id: WORKER_ID, isActive: state.active, turnInProgress: state.busy, askPending: state.ask } });
    }
    if (args[0] === 'show') return JSON.stringify({ totalMessages: state.messages.length, messages: state.messages.slice(-1) });
    if (args[0] === 'close') {
      state.active = false;
      state.busy = false;
      return '{"ok":true}';
    }
    throw new Error(`unexpected ${args[0]}`);
  };
  return {
    port, calls, state,
    polls: () => calls.filter(args => args[0] === 'resolve').length,
    answer(text: string) {
      state.messages.push({ role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop' });
      state.busy = false;
    },
    /** Adds `message` and leaves the session looking idle, as OMP does between steps of one turn. */
    step(message: Record<string, unknown>) {
      state.messages.push(message);
      state.busy = false;
    },
  };
}

const reportsOf = (bot: Harness) => bot.mirrorLines().filter(line => line.customType === 'bot-worker-report').map(line => textOf(line));
const relay = (bot: Harness): Step => context => bot.faux.fauxAssistantMessage(`Relayed: ${textOf(context.messages.at(-1))}`);
// Nothing signals a report or poll that never comes: give one the time of several polls to show up.
const severalPolls = () => new Promise(resolve => setTimeout(resolve, 200));

test('a worker that settles again with new messages reports again, each report once, also across a restart', async t => {
  const worker = scriptedWorker();
  const bot = await openTestBot(t, worker.port);
  bot.respond(
    bot.faux.fauxAssistantMessage([bot.faux.fauxToolCall('spawn_worker', { name: 'clock', brief: 'sleep 75; date' })], { stopReason: 'toolUse' }),
    bot.faux.fauxAssistantMessage('Started clock.'),
    relay(bot),
  );
  await bot.runtime.prompt('What time is it after a sleep?', 'followUp');
  await until(() => worker.polls() >= 1, 'the watcher polls');
  const started = bot.mirrorLines().find(line => line.type === 'message' && (line.message as Record<string, unknown>).role === 'toolResult');
  assert.match(textOf(started?.message), new RegExp(`Ref: ${WORKER_ID.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.`), 'the full session id is the durable ref');
  worker.answer('⏳ running in the background');
  await until(() => reportsOf(bot).length === 1, 'the interim note is reported');
  assert.equal(reportsOf(bot)[0], `[worker report] "clock" (${WORKER_ID}) finished.\n\n⏳ running in the background`);
  // The watch goes on after a report.
  const after = worker.polls();
  await until(() => worker.polls() > after + 1, 'the watcher keeps polling');

  await bot.reopen(() => {
    worker.state.busy = true;
    worker.state.messages.push({ role: 'user', content: 'background job finished' });
    worker.answer('Fri Nov 20 12:01:15 UTC 2026');
  });
  bot.respond(relay(bot));
  await until(() => reportsOf(bot).length === 2, 'the real result is reported', 15_000);
  assert.equal(reportsOf(bot)[1], `[worker report] "clock" (${WORKER_ID}) finished another turn.\n\nFri Nov 20 12:01:15 UTC 2026`);
  await until(() => bot.mirrorLines().filter(line => line.type === 'message' && textOf(line.message).startsWith('Relayed:')).length === 2, 'both are answered');
  await severalPolls();
  assert.equal(reportsOf(bot).length, 2, 'each report once');
  assert.equal(worker.calls.filter(args => args[0] === 'spawn').length, 1);
});

// The incident: OMP clears its busy bit at each step's turn_end, so a poll can find the session idle on a tool result.
const bashResult = { role: 'toolResult', toolCallId: 'call-1', toolName: 'bash', content: [{ type: 'text', text: 'ok 42 tests' }], isError: false };
const bashCall = {
  role: 'assistant', stopReason: 'toolUse',
  content: [{ type: 'text', text: 'The tests pass; now the lint.' }, { type: 'toolCall', id: 'call-2', name: 'bash', arguments: { command: 'npm run lint' } }],
};

test('a worker idle between steps is not reported until a turn-ending answer, which is reported once as finished', async t => {
  const worker = scriptedWorker();
  const bot = await openTestBot(t, worker.port);
  bot.respond(toolCall(bot, 'spawn_worker', { name: 'suite', brief: 'Run the suite.' }), bot.faux.fauxAssistantMessage('Started suite.'), relay(bot));
  await bot.runtime.prompt('Run the suite', 'followUp');
  await until(() => worker.polls() >= 1, 'the watcher polls');
  worker.step(bashResult);
  let seen = worker.polls();
  await until(() => worker.polls() > seen + 2, 'the watcher keeps polling past a tool result');
  worker.step(bashCall);
  seen = worker.polls();
  await until(() => worker.polls() > seen + 2, 'the watcher keeps polling past a tool call with prose');
  assert.deepEqual(reportsOf(bot), [], 'no step is reported as the answer');
  worker.answer('All green: 42 tests, lint clean.');
  await until(() => reportsOf(bot).length === 1, 'the answer is reported');
  await severalPolls();
  assert.deepEqual(reportsOf(bot), [`[worker report] "suite" (${WORKER_ID}) finished.\n\nAll green: 42 tests, lint clean.`]);
});

test('a worker that stops on a tool result is reported as stopped, and one with a question as waiting', async t => {
  const stopped = scriptedWorker();
  const bot = await openTestBot(t, stopped.port);
  bot.respond(toolCall(bot, 'spawn_worker', { name: 'dies', brief: 'Run it.' }), bot.faux.fauxAssistantMessage('Started dies.'), relay(bot));
  await bot.runtime.prompt('Run it', 'followUp');
  await until(() => stopped.polls() >= 1, 'the watcher polls');
  stopped.step(bashResult);
  stopped.state.active = false;
  await until(() => reportsOf(bot).length === 1, 'the stop is reported');
  assert.equal(reportsOf(bot)[0], `[worker report] "dies" (${WORKER_ID}) stopped without a final answer.\n\nThe session is closed; it is no longer watched.`);

  const asking = scriptedWorker();
  const other = await openTestBot(t, asking.port);
  other.respond(toolCall(other, 'spawn_worker', { name: 'asks', brief: 'Ask first.' }), other.faux.fauxAssistantMessage('Started asks.'), relay(other));
  await other.runtime.prompt('Ask first', 'followUp');
  await until(() => asking.polls() >= 1, 'the watcher polls');
  // The dialog holds the agent mid-turn: the bridge publishes the question while the session is still busy.
  asking.state.messages.push({ role: 'assistant', stopReason: 'toolUse', content: [{ type: 'text', text: 'Which branch?' }, { type: 'toolCall', id: 'q', name: 'ask', arguments: {} }] });
  asking.state.ask = true;
  assert.equal(asking.state.busy, true);
  await until(() => reportsOf(other).length === 1, 'the question is reported');
  assert.equal(reportsOf(other)[0], `[worker report] "asks" (${WORKER_ID}) is waiting for an answer.\n\nWhich branch?`);
  await severalPolls();
  assert.equal(reportsOf(other).length, 1, 'the open question is reported once');
});

test('a worker turn that fails is reported as an error, not as finished', async t => {
  const worker = scriptedWorker();
  const bot = await openTestBot(t, worker.port);
  bot.respond(toolCall(bot, 'spawn_worker', { name: 'fails', brief: 'Try it.' }), bot.faux.fauxAssistantMessage('Started fails.'), relay(bot));
  await bot.runtime.prompt('Try it', 'followUp');
  await until(() => worker.polls() >= 1, 'the watcher polls');
  worker.step({ role: 'assistant', content: [], stopReason: 'error', errorMessage: '429 rate limited' });
  await until(() => reportsOf(bot).length === 1, 'the failure is reported');
  assert.equal(reportsOf(bot)[0], `[worker report] "fails" (${WORKER_ID}) ended with an error.\n\n429 rate limited`);
});

test('a worker whose session closes ends the watch with a last report that says so', async t => {
  const worker = scriptedWorker();
  const bot = await openTestBot(t, worker.port);
  bot.respond(
    bot.faux.fauxAssistantMessage([bot.faux.fauxToolCall('spawn_worker', { name: 'check', brief: 'Check it.' })], { stopReason: 'toolUse' }),
    bot.faux.fauxAssistantMessage('Started check.'),
    relay(bot),
    relay(bot),
  );
  await bot.runtime.prompt('Check it', 'followUp');
  await until(() => worker.polls() >= 1, 'the watcher polls');
  worker.answer('All good.');
  await until(() => reportsOf(bot).length === 1, 'the answer is reported');
  worker.state.active = false;
  await until(() => reportsOf(bot).length === 2, 'the close is reported');
  assert.equal(reportsOf(bot)[1], `[worker report] "check" (${WORKER_ID}) has stopped.\n\nThe session is closed; it is no longer watched.`);
  const polls = worker.polls();
  await severalPolls();
  assert.equal(worker.polls(), polls, 'no polls after the watch ends');
  assert.equal(reportsOf(bot).length, 2);
});

test('spawn_worker exposes report mode in its schema and handoff, and normalizeWorkerReportMode defaults safely', async t => {
  assert.equal(normalizeWorkerReportMode(undefined), 'all');
  assert.equal(normalizeWorkerReportMode('all'), 'all');
  assert.equal(normalizeWorkerReportMode('none'), 'none');
  assert.equal(normalizeWorkerReportMode('unexpected'), 'all');

  const handoff = composeHandoff({
    windowNumber: 2, closed: [], tail: [], request: 'check', forced: false,
    workers: [
      workerRecord('w-all', null),
      { ...workerRecord('w-none', null), reportMode: 'none' },
    ],
  });
  assert.match(handoff, /- w-all: w-all \(pi, started \)/);
  assert.match(handoff, /- w-none: w-none \(pi, started , reports: none\)/);

  const bot = await openTestBot(t, noSessions);
  bot.respond(bot.faux.fauxAssistantMessage('Ready.'));
  await bot.runtime.prompt('Hi', 'followUp');
  await until(() => said(bot, 'Ready.'), 'bot answers');
  type DeclaredTool = { name: string; description: string; parameters?: { properties?: Record<string, { enum?: string[] }> } };
  const tools = bot.contexts[0].messages.flatMap(message =>
    (message as unknown as { role: string; toolsAdded?: DeclaredTool[] }).role === 'system'
      ? ((message as unknown as { toolsAdded?: DeclaredTool[] }).toolsAdded ?? [])
      : []);
  const spawnTool = tools.find(tool => tool.name === 'spawn_worker');
  assert.ok(spawnTool, 'spawn_worker tool is exposed to the model');
  assert.match(spawnTool.description, /"none"/);
  assert.match(spawnTool.description, /knows nothing of this conversation/);
  const props = spawnTool.parameters?.properties ?? {};
  assert.deepEqual(props.report?.enum, ['all', 'none']);
  assert.deepEqual(props.fastMode?.enum, ['off', 'fast', 'ultrafast']);
});

test('spawn_worker forwards fastMode for omp, refuses non-omp, and sessions fast toggles existing sessions', async t => {
  const seenCalls: string[][] = [];
  const worker = scriptedWorker();
  const port: SessionsPort = async (args, signal) => {
    seenCalls.push([...args]);
    if (args[0] === 'fast') {
      const mode = args[2];
      return JSON.stringify({
        success: true,
        fastMode: { available: true, enabled: mode !== 'off', active: mode !== 'off', mode, ultrafastAvailable: true },
      });
    }
    return worker.port(args, signal);
  };
  const bot = await openTestBot(t, port);
  bot.respond(
    toolCall(bot, 'spawn_worker', { name: 'bad-fast', brief: 'Should refuse.', harness: 'pi', fastMode: 'ultrafast' }),
    toolCall(bot, 'spawn_worker', { name: 'omp-ultra', brief: 'Use ultrafast.', harness: 'omp', fastMode: 'ultrafast' }),
    toolCall(bot, 'sessions', { action: 'fast', ref: WORKER_ID, mode: 'off' }),
    bot.faux.fauxAssistantMessage('Done fast test.'),
  );
  await bot.runtime.prompt('Test fast mode tools', 'followUp');
  await until(() => said(bot, 'Done fast test.'), 'bot finishes fast test');

  const toolResults = bot.mirrorLines()
    .filter(line => line.type === 'message' && (line.message as Record<string, unknown>).role === 'toolResult')
    .map(line => textOf(line.message));
  assert.match(toolResults[0] ?? '', /Refused: fastMode "ultrafast" requires harness "omp"/);
  assert.match(toolResults[1] ?? '', /Started worker "omp-ultra"/);
  const spawnCall = seenCalls.find(argv => argv[0] === 'spawn');
  assert.ok(spawnCall, 'spawn CLI was invoked for omp worker');
  const fastFlagIdx = spawnCall.indexOf('--fast-mode');
  assert.notEqual(fastFlagIdx, -1, 'spawn CLI received --fast-mode');
  assert.equal(spawnCall[fastFlagIdx + 1], 'ultrafast');

  const fastCall = seenCalls.find(argv => argv[0] === 'fast');
  assert.deepEqual(fastCall, ['fast', WORKER_ID, 'off', '--json']);
});

test('spawn_worker report:"none" delivers no reports before or after restart while remaining owned for sessions wait/close', async t => {
  const worker = scriptedWorker();
  const port: SessionsPort = async (args, signal) => {
    if (args[0] === 'wait') return settledJson('MANUAL-READ-OK', 2);
    if (args[0] === 'send') return JSON.stringify({ target: args[1] });
    return worker.port(args, signal);
  };
  const bot = await openTestBot(t, port);
  bot.respond(
    toolCall(bot, 'spawn_worker', { name: 'silent', brief: 'Work quietly.', report: 'none' }),
    bot.faux.fauxAssistantMessage('Started silent.'),
  );
  await bot.runtime.prompt('Start silent worker', 'followUp');
  await until(() => said(bot, 'Started silent.'), 'spawn finishes');
  const started = bot.mirrorLines().find(line => line.type === 'message' && (line.message as Record<string, unknown>).role === 'toolResult');
  assert.match(textOf(started?.message), new RegExp(`^Started worker "silent" \\(pi\\)\\. Ref: ${WORKER_ID.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\. Automatic "\\[worker report\\]" messages are off`));

  worker.answer('Turn 1 silent');
  await until(() => worker.polls() > 0, 'silent worker lifecycle is observed');
  assert.ok(!worker.calls.some(args => args[0] === 'show'), 'silent watch never reads the transcript');
  assert.deepEqual(reportsOf(bot), [], 'no report delivered for turn 1');

  // Stop while the relay is down. The resumed watch records the stop without waking the model.
  const beforeRestart = worker.polls();
  await bot.reopen(() => {
    worker.answer('Turn 2 silent');
    worker.state.active = false;
  });
  await until(() => worker.polls() > beforeRestart, 'stop observed after restart');
  const atStop = worker.polls();
  await severalPolls();
  assert.equal(worker.polls(), atStop, 'silent watch ended');
  assert.ok(!worker.calls.some(args => args[0] === 'show'), 'no transcript polls after restart');
  assert.deepEqual(reportsOf(bot), [], 'no report delivered after restart or stop');

  bot.respond(
    toolCall(bot, 'sessions', { action: 'send', ref: '01a1f86c', message: 'Open worker?' }),
    toolCall(bot, 'sessions', { action: 'wait', ref: '01a1f86c' }),
    toolCall(bot, 'sessions', { action: 'close', ref: '01a1f86c' }),
    bot.faux.fauxAssistantMessage('Checked and closed silent.'),
  );
  await bot.runtime.prompt('Check and close silent', 'followUp');
  await until(() => said(bot, 'Checked and closed silent.'), 'wait and close finish');
  const results = bot.mirrorLines().filter(line => line.type === 'message' && (line.message as Record<string, unknown>).role === 'toolResult')
    .map(line => line.message as Record<string, unknown>);
  assert.match(textOf(results[1]), /"target":"01a1f86c"/, 'closed worker is not expanded as an open worker');
  assert.match(textOf(results[2]), /MANUAL-READ-OK/);
  assert.equal(results[3].isError, false, 'report:"none" worker stays owned for close after restart');
});

for (const deleted of [true, false]) test(`silent watch ends on ${deleted ? 'session not found' : '24h expiry without assuming closure'}`, async t => {
  let probes = 0;
  let resumed = false;
  let offset = 0;
  const now = Date.now;
  t.mock.method(Date, 'now', () => now() + offset);
  const bot = await openTestBot(t, async args => {
    if (args[0] === 'spawn') return JSON.stringify({ sessionId: WORKER_ID });
    if (args[0] === 'send') return JSON.stringify({ target: args[1] });
    if (args[0] === 'resolve') {
      if (resumed) probes++;
      if (resumed && deleted) throw new Error('Session not found');
      return JSON.stringify({ session: { id: WORKER_ID, isActive: true } });
    }
    throw new Error(`unexpected ${args[0]}`);
  });
  bot.respond(toolCall(bot, 'spawn_worker', { name: 'silent', brief: 'Work.', report: 'none' }), bot.faux.fauxAssistantMessage('Started.'));
  await bot.runtime.prompt('Start worker', 'followUp');
  await until(() => said(bot, 'Started.'), 'worker recorded');
  await bot.reopen(() => { resumed = true; if (!deleted) offset = 24 * 60 * 60_000; });
  await until(() => probes > 0, 'resumed watch checked worker');
  await severalPolls();
  assert.equal(probes, 1, 'terminal watch did not schedule another poll');
  assert.deepEqual(reportsOf(bot), []);
  bot.respond(toolCall(bot, 'sessions', { action: 'send', ref: '01a1f86c', message: 'Check' }), bot.faux.fauxAssistantMessage('Checked.'));
  await bot.runtime.prompt('Check worker', 'followUp');
  await until(() => said(bot, 'Checked.'), 'ownership checked');
  assert.equal(JSON.parse(textOf(toolResults(bot).at(-1))).target, deleted ? '01a1f86c' : WORKER_ID);
});

test('spawn_worker explicit report:"all" delivers every turn-end answer', async t => {
  const worker = scriptedWorker();
  const bot = await openTestBot(t, worker.port);
  bot.respond(
    toolCall(bot, 'spawn_worker', { name: 'chatty', brief: 'Report every turn.', report: 'all' }),
    bot.faux.fauxAssistantMessage('Started chatty.'),
    relay(bot),
    relay(bot),
  );
  await bot.runtime.prompt('Start chatty', 'followUp');
  await until(() => worker.polls() >= 1, 'watch polls');
  worker.answer('Turn one');
  await until(() => reportsOf(bot).length === 1, 'turn 1 reported');
  worker.state.busy = true;
  worker.state.messages.push({ role: 'user', content: 'next' });
  worker.answer('Turn two');
  await until(() => reportsOf(bot).length === 2, 'turn 2 reported');
  assert.equal(reportsOf(bot)[0], `[worker report] "chatty" (${WORKER_ID}) finished.\n\nTurn one`);
  assert.equal(reportsOf(bot)[1], `[worker report] "chatty" (${WORKER_ID}) finished another turn.\n\nTurn two`);
});

test('a bot closes a worker it started and is refused for any other ref', async t => {
  const worker = scriptedWorker();
  const bot = await openTestBot(t, worker.port);
  const call = (name: string, args: Record<string, string>) =>
    bot.faux.fauxAssistantMessage([bot.faux.fauxToolCall(name, args)], { stopReason: 'toolUse' });
  bot.respond(
    call('spawn_worker', { name: 'check', brief: 'Check it.' }),
    bot.faux.fauxAssistantMessage('Started check.'),
    call('sessions', { action: 'close', ref: 'deadbeef' }),
    call('sessions', { action: 'close', ref: '01a1f86c' }),
    bot.faux.fauxAssistantMessage('Closed it.'),
  );
  await bot.runtime.prompt('Check it', 'followUp');
  await until(() => worker.polls() >= 1, 'the watcher polls');
  worker.answer('All good.');
  await until(() => bot.mirrorLines().some(line => line.type === 'message' && textOf(line.message) === 'Closed it.'), 'the bot closes its worker');
  const results = bot.mirrorLines().filter(line => line.type === 'message' && (line.message as Record<string, unknown>).role === 'toolResult')
    .map(line => line.message as Record<string, unknown>);
  assert.equal(results[1].isError, true);
  assert.match(textOf(results[1]), new RegExp(`^Refused: deadbeef is not a worker you started.*Open workers: ${WORKER_ID.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.$`));
  assert.equal(results[2].isError, false);
  assert.equal(textOf(results[2]), `Closed worker "check" (${WORKER_ID}).`);
  assert.deepEqual(worker.calls.filter(args => args[0] === 'close'), [['close', WORKER_ID]], 'only its own worker is closed');
  // The watch ends on the first poll that sees the closed session, and that poll may still be due.
  await severalPolls();
  const polls = worker.polls();
  await severalPolls();
  assert.equal(worker.polls(), polls, 'the watch has ended');
  assert.equal(reportsOf(bot).length, 1, 'its own close is not reported back');
});

test('a bot closes its worker through every equivalent ref form', async t => {
  for (const ref of [WORKER_ID, `desktop/${WORKER_ID}`, 'desktop/01a1f86c', 'desktop/01a1f86c-1']) {
    const worker = scriptedWorker();
    const bot = await openTestBot(t, worker.port);
    bot.respond(
      toolCall(bot, 'spawn_worker', { name: 'check', brief: 'Check it.', host: 'desktop' }), bot.faux.fauxAssistantMessage('Started check.'),
      toolCall(bot, 'sessions', { action: 'close', ref }), bot.faux.fauxAssistantMessage('Closed it.'),
    );
    await bot.runtime.prompt(`Close ${ref}`, 'followUp');
    await until(() => worker.polls() >= 1, `the watcher polls for ${ref}`);
    worker.answer('All good.');
    await until(() => said(bot, 'Closed it.'), `the bot closes ${ref}`);
    assert.deepEqual(worker.calls.filter(args => args[0] === 'close'), [['close', `desktop/${WORKER_ID}`]], ref);
  }
});

test('closing an own worker that was already closed from outside marks it closed, and a close that fails otherwise does not', async t => {
  const state = { active: true };
  const port: SessionsPort = async args => {
    if (args[0] === 'spawn') return JSON.stringify({ sessionId: WORKER_ID, harness: 'pi' });
    if (args[0] === 'resolve') return JSON.stringify({ session: { id: WORKER_ID, isActive: state.active, turnInProgress: true } });
    if (args[0] === 'close') throw new Error(state.active ? 'pi-dish is restarting' : 'Session not active');
    throw new Error(`unexpected ${args[0]}`);
  };
  // No watch looks at this worker while the test runs, as for one carried over from before workers were watched until closed.
  const bot = await openTestBot(t, port, { pollMs: { first: 600_000, max: 600_000 } });
  const close = (ref: string) => toolCall(bot, 'sessions', { action: 'close', ref });
  bot.respond(
    toolCall(bot, 'spawn_worker', { name: 'check', brief: 'Check it.' }), bot.faux.fauxAssistantMessage('Started check.'),
    close('01a1f86c'), bot.faux.fauxAssistantMessage('The close failed.'),
    close('01a1f86c'), close('deadbeef'), bot.faux.fauxAssistantMessage('It was closed already.'),
  );
  await bot.runtime.prompt('Check it', 'followUp');
  await until(() => said(bot, 'Started check.'), 'the worker starts');
  await bot.runtime.prompt('Close it', 'followUp');
  await until(() => said(bot, 'The close failed.'), 'the first close fails');
  state.active = false;
  await bot.runtime.prompt('I closed it myself; close it on your side', 'followUp');
  await until(() => said(bot, 'It was closed already.'), 'the second close');
  const results = toolResults(bot);
  assert.equal(results[1].isError, true);
  assert.match(textOf(results[1]), /pi-dish is restarting/, 'a worker still running stays open');
  assert.notEqual(results[2].isError, true);
  assert.equal(textOf(results[2]), `Worker "check" (${WORKER_ID}) had already been closed; it is now marked closed in your records.`);
  assert.match(textOf(results[3]), /Open workers: none\.$/, 'it is no longer among the open workers');
});

test('a bot closes idle grandchildren, orphaned descendants after middle workers close, and cross-host descendants via launch provenance', async t => {
  const BEELINK_UUID = '11111111-1111-4111-8111-111111111111';
  const FRAMEWORK_UUID = '22222222-2222-4222-8222-222222222222';
  const TYCHO_UUID = '33333333-3333-4333-8333-333333333333';
  const coordId = '2026-11-24T01-00-00-000Z_aaaa1111-1111-4111-8111-111111111111';
  const midId = '2026-11-24T01-01-00-000Z_bbbb2222-2222-4222-8222-222222222222';
  const grandchildId = '2026-11-24T01-02-00-000Z_cccc3333-3333-4333-8333-333333333333';
  const tychoChildId = '2026-11-24T01-03-00-000Z_dddd4444-4444-4444-8444-444444444444';
  const localGreatGrandchildId = '2026-11-24T01-04-00-000Z_eeee5555-5555-4555-8555-555555555555';

  assert.ok(validSessionId(BOT.id));
  const botRoute = encodeSessionKey('bot', BOT.id);
  const fleet = [
    { self: true, name: null, label: 'beelink', hostId: BEELINK_UUID, reachable: true, capabilities: { resolve: true, ifIdleClose: true } },
    { self: false, name: 'framework', label: 'framework', hostId: FRAMEWORK_UUID, reachable: true, capabilities: { resolve: true, ifIdleClose: true } },
    { self: false, name: 'tycho', label: 'tycho', hostId: TYCHO_UUID, reachable: true, capabilities: { resolve: true, ifIdleClose: true } },
  ];
  const sessionsByKey = new Map<string, { host: string | null; session: Record<string, unknown> }>([
    [`framework/${coordId}`, { host: 'framework', session: { id: coordId, name: 'coord', isActive: true, parentId: `${BEELINK_UUID}:${botRoute}`, parentSource: 'pi-dish-launch', parentLaunchBasis: 'env' } }],
    // Middle worker is already closed (inactive historical session), leaving grandchild orphaned.
    [`framework/${midId}`, { host: 'framework', session: { id: midId, name: 'mid-worker', isActive: false, parentId: coordId, parentSource: 'pi-dish-launch', parentLaunchBasis: 'pid' } }],
    [`framework/${grandchildId}`, { host: 'framework', session: { id: grandchildId, name: 'orphan-leaf', isActive: true, parentId: midId, parentSource: 'pi-dish-launch', parentLaunchBasis: 'pid' } }],
    // Legacy record without parentLaunchBasis remains valid for pre-existing sessions.
    [`tycho/${tychoChildId}`, { host: 'tycho', session: { id: tychoChildId, name: 'tycho-worker', isActive: true, parentId: `${FRAMEWORK_UUID}:${coordId}`, parentSource: 'pi-dish-launch', parentLaunchBasis: null } }],
    [localGreatGrandchildId, { host: null, session: { id: localGreatGrandchildId, name: 'local-leaf', isActive: true, parentId: `${TYCHO_UUID}:${tychoChildId}`, parentSource: 'pi-dish-launch', parentLaunchBasis: 'env' } }],
  ]);

  const resolveMock = (args: string[]) => {
    const ref = args[1];
    const hostIdx = args.indexOf('--host');
    const hostFlag = hostIdx >= 0 ? args[hostIdx + 1] : null;
    const key = hostFlag ? `${hostFlag}/${ref}` : ref;
    const exact = sessionsByKey.get(key);
    if (exact) return { host: exact.host, id: exact.session.id, session: exact.session };
    const slash = ref.indexOf('/');
    const host = hostFlag ?? (slash > 0 ? ref.slice(0, slash) : null);
    const prefix = slash > 0 ? ref.slice(slash + 1) : ref;
    for (const entry of sessionsByKey.values()) {
      if (entry.host !== host) continue;
      const id = String(entry.session.id);
      if (id === prefix || id.includes(`_${prefix}`)) return { host: entry.host, id, session: entry.session };
    }
    throw new Error(`Session not found: ${ref}`);
  };

  const closeCalls: string[][] = [];
  const port: SessionsPort = async args => {
    if (args[0] === 'spawn') return JSON.stringify({ sessionId: coordId, harness: 'pi' });
    if (args[0] === 'hosts') return JSON.stringify({ hosts: fleet });
    if (args[0] === 'resolve') return JSON.stringify(resolveMock(args));
    if (args[0] === 'close') {
      closeCalls.push(args);
      const hostIdx = args.indexOf('--host');
      const hostFlag = hostIdx >= 0 ? args[hostIdx + 1] : null;
      const key = hostFlag ? `${hostFlag}/${args[1]}` : args[1];
      const entry = sessionsByKey.get(key);
      if (!entry || entry.session.isActive === false) throw new Error('Session not active');
      entry.session.isActive = false;
      return '{"ok":true}';
    }
    throw new Error(`unexpected ${args.join(' ')}`);
  };

  const bot = await openTestBot(t, port, { pollMs: { first: 600_000, max: 600_000 } });
  const close = (ref: string) => bot.faux.fauxAssistantMessage(
    [bot.faux.fauxToolCall('sessions', { action: 'close', ref })], { stopReason: 'toolUse' },
  );
  bot.respond(
    toolCall(bot, 'spawn_worker', { name: 'coord', host: 'framework', brief: 'Coordinate.' }),
    // Close the root coordinator first so every remaining descendant is orphaned.
    close('framework/aaaa1111'),
    close('framework/cccc3333'),
    close('tycho/dddd4444'),
    close('eeee5555'),
    bot.faux.fauxAssistantMessage('Closed all descendants.'),
  );
  await bot.runtime.prompt('Start coordinator, close it, then clean up its descendants', 'followUp');
  await until(() => said(bot, 'Closed all descendants.'), 'all descendant closes complete');

  assert.deepEqual(closeCalls, [
    ['close', `framework/${coordId}`],
    ['close', grandchildId, '--host', 'framework', '--exact', '--if-idle'],
    ['close', tychoChildId, '--host', 'tycho', '--exact', '--if-idle'],
    ['close', localGreatGrandchildId, '--exact', '--if-idle'],
  ], 'descendant closes pass exact route host/id with --exact --if-idle');
  const results = toolResults(bot);
  assert.equal(results[1].isError, false);
  assert.equal(results[2].isError, false);
  assert.match(textOf(results[2]), new RegExp(`^Closed descendant session "orphan-leaf" \\(framework/${grandchildId}, under worker "coord"\\)\\.$`));
  assert.equal(results[3].isError, false);
  assert.match(textOf(results[3]), new RegExp(`^Closed descendant session "tycho-worker" \\(tycho/${tychoChildId}, under worker "coord"\\)\\.$`));
  assert.equal(results[4].isError, false);
  assert.match(textOf(results[4]), new RegExp(`^Closed descendant session "local-leaf" \\(${localGreatGrandchildId}, under worker "coord"\\)\\.$`));
});

test('a bot refuses closing unrelated sessions, same-cwd/name sessions, cwd-fallback/explicit provenance, spoofed parent headers, claimed bot parents, wrong-host parents, and cycles', async t => {
  const BEELINK_UUID = '11111111-1111-4111-8111-111111111111';
  const FRAMEWORK_UUID = '22222222-2222-4222-8222-222222222222';
  const TYCHO_UUID = '33333333-3333-4333-8333-333333333333';
  const workerId = '2026-11-24T02-00-00-000Z_aaaa1111-1111-4111-8111-111111111111';
  const sameCwdId = '2026-11-24T02-01-00-000Z_bbbb2222-2222-4222-8222-222222222222';
  const cwdFallbackId = '2026-11-24T02-01-30-000Z_bbbb2223-2222-4222-8222-222222222223';
  const explicitBasisId = '2026-11-24T02-01-45-000Z_bbbb2224-2222-4222-8222-222222222224';
  const headerSpoofId = '2026-11-24T02-02-00-000Z_cccc3333-3333-4333-8333-333333333333';
  const childOfHeaderSpoofId = '2026-11-24T02-03-00-000Z_dddd4444-4444-4444-8444-444444444444';
  const claimedBotParentId = '2026-11-24T02-04-00-000Z_eeee5555-5555-4555-8555-555555555555';
  const wrongHostId = '2026-11-24T02-05-00-000Z_ffff6666-6666-4666-8666-666666666666';
  const cycleA = '2026-11-24T02-06-00-000Z_12340001-0000-4000-8000-000000000001';
  const cycleB = '2026-11-24T02-06-00-000Z_12340002-0000-4000-8000-000000000002';
  assert.ok(validSessionId(BOT.id));
  const botRoute = encodeSessionKey('bot', BOT.id);

  const fleet = [
    { self: true, name: null, label: 'beelink', hostId: BEELINK_UUID, reachable: true },
    { self: false, name: 'framework', label: 'framework', hostId: FRAMEWORK_UUID, reachable: true },
    { self: false, name: 'tycho', label: 'tycho', hostId: TYCHO_UUID, reachable: true },
  ];
  const sessionsByKey = new Map<string, { host: string | null; session: Record<string, unknown> }>([
    [`framework/${workerId}`, { host: 'framework', session: { id: workerId, name: 'coord', cwd: '/repo/osbg', isActive: true, parentId: `${BEELINK_UUID}:${botRoute}`, parentSource: 'pi-dish-launch', parentLaunchBasis: 'env' } }],
    // Unrelated session sharing the exact same cwd and name.
    [`framework/${sameCwdId}`, { host: 'framework', session: { id: sameCwdId, name: 'coord', cwd: '/repo/osbg', isActive: true, parentId: null, parentSource: null } }],
    // Manual session in worker's checkout attributed only via cwd-fallback discovery.
    [`framework/${cwdFallbackId}`, { host: 'framework', session: { id: cwdFallbackId, name: 'manual-in-checkout', cwd: '/repo/osbg', isActive: true, parentId: workerId, parentSource: 'pi-dish-launch', parentLaunchBasis: 'cwd' } }],
    // Session whose caller passed --session explicitly instead of verified PID/env identity.
    [`framework/${explicitBasisId}`, { host: 'framework', session: { id: explicitBasisId, name: 'explicit-parent', cwd: '/repo/osbg', isActive: true, parentId: workerId, parentSource: 'pi-dish-launch', parentLaunchBasis: 'explicit' } }],
    // Session claiming worker as parent via editable JSONL header (or user /fork), NOT pi-dish-launch.
    [`framework/${headerSpoofId}`, { host: 'framework', session: { id: headerSpoofId, name: 'user-fork', cwd: '/repo/osbg', isActive: true, parentId: workerId, parentSource: 'pi-session-header' } }],
    // Launch child of that header-spoofed session: chain is broken by non-launch edge.
    [`framework/${childOfHeaderSpoofId}`, { host: 'framework', session: { id: childOfHeaderSpoofId, name: 'child-of-fork', isActive: true, parentId: headerSpoofId, parentSource: 'pi-dish-launch', parentLaunchBasis: 'pid' } }],
    // Session spawned by an external caller claiming the bot directly as parent (never recorded in memory.workers).
    [`framework/${claimedBotParentId}`, { host: 'framework', session: { id: claimedBotParentId, name: 'spoofed-bot-child', isActive: true, parentId: `${BEELINK_UUID}:${botRoute}`, parentSource: 'pi-dish-launch', parentLaunchBasis: 'pid' } }],
    [botRoute, { host: null, session: { id: botRoute, name: 'Fleet', harnessId: 'bot', isActive: true, parentId: null, parentSource: null } }],
    // Bare parentId matching workerId on the WRONG host (tycho vs framework).
    [`tycho/${wrongHostId}`, { host: 'tycho', session: { id: wrongHostId, name: 'wrong-host', isActive: true, parentId: workerId, parentSource: 'pi-dish-launch', parentLaunchBasis: 'pid' } }],
    // Provenance cycle on framework.
    [`framework/${cycleA}`, { host: 'framework', session: { id: cycleA, name: 'cycle-a', isActive: true, parentId: cycleB, parentSource: 'pi-dish-launch', parentLaunchBasis: 'pid' } }],
    [`framework/${cycleB}`, { host: 'framework', session: { id: cycleB, name: 'cycle-b', isActive: true, parentId: cycleA, parentSource: 'pi-dish-launch', parentLaunchBasis: 'pid' } }],
  ]);

  const closed: string[] = [];
  const port: SessionsPort = async args => {
    if (args[0] === 'spawn') return JSON.stringify({ sessionId: workerId, harness: 'pi' });
    if (args[0] === 'hosts') return JSON.stringify({ hosts: fleet });
    if (args[0] === 'resolve') {
      const hostIdx = args.indexOf('--host');
      const hostFlag = hostIdx >= 0 ? args[hostIdx + 1] : null;
      const key = hostFlag ? `${hostFlag}/${args[1]}` : args[1];
      const entry = sessionsByKey.get(key);
      if (!entry) throw new Error(`Session not found: ${args[1]}`);
      return JSON.stringify({ host: entry.host, id: entry.session.id, session: entry.session });
    }
    if (args[0] === 'close') { closed.push(args.join(' ')); return '{"ok":true}'; }
    throw new Error(`unexpected ${args.join(' ')}`);
  };

  const bot = await openTestBot(t, port, { pollMs: { first: 600_000, max: 600_000 } });
  const refusedTargets = [
    `framework/${sameCwdId}`,
    `framework/${cwdFallbackId}`,
    `framework/${explicitBasisId}`,
    `framework/${headerSpoofId}`,
    `framework/${childOfHeaderSpoofId}`,
    `framework/${claimedBotParentId}`,
    `tycho/${wrongHostId}`,
    `framework/${cycleA}`,
  ];
  bot.respond(
    toolCall(bot, 'spawn_worker', { name: 'coord', host: 'framework', cwd: '/repo/osbg', brief: 'Work.' }),
    ...refusedTargets.map(ref => bot.faux.fauxAssistantMessage(
      [bot.faux.fauxToolCall('sessions', { action: 'close', ref })], { stopReason: 'toolUse' },
    )),
    bot.faux.fauxAssistantMessage('All refused.'),
  );
  await bot.runtime.prompt('Try closing unrelated and spoofed sessions', 'followUp');
  await until(() => said(bot, 'All refused.'), 'all refusals complete');

  assert.deepEqual(closed, [], 'no unrelated or spoofed session may be closed');
  const results = toolResults(bot).slice(1);
  assert.equal(results.length, refusedTargets.length);
  for (let i = 0; i < refusedTargets.length; i++) {
    assert.equal(results[i].isError, true, `${refusedTargets[i]} must be refused`);
    assert.match(textOf(results[i]), /^Refused: .* is not a worker you started or descended from one/, refusedTargets[i]);
  }
  assert.match(textOf(results[1]), /matching working directory/, 'cwd-fallback refusal explains why');
  assert.match(textOf(results[2]), /supplied explicitly/, 'explicit-basis refusal explains why');
  assert.match(textOf(results[3]), /session header/, 'header-spoof refusal explains why');

  // Unit check: authorizeDescendantClose also rejects target bots and prefix-hijacked parent hops.
  const memory = { notebook: '', notebookSavedIn: -1, windows: [], workers: { w: workerRecord(workerId, 'framework') } };
  const botTarget = await authorizeDescendantClose(memory, 'fake-bot', {
    hosts: async () => ({ ok: true, hosts: fleet }),
    resolve: async () => ({
      ok: true,
      session: {
        host: 'framework', id: 'fake-bot', name: 'Bot', harnessId: 'bot', isActive: true,
        parentId: workerId, parentSource: 'pi-dish-launch', parentLaunchBasis: 'pid',
      },
    }),
  });
  assert.equal(botTarget.ok, false, 'a bot session can never be closed via descendant authorization');
  if (!botTarget.ok) assert.equal(botTarget.reason, 'not_descendant');
  const hijackedHop = await authorizeDescendantClose(memory, 'framework/child', {
    hosts: async () => ({ ok: true, hosts: fleet }),
    resolve: async ref => ({
      ok: true,
      session: ref === 'framework/child'
        ? { host: 'framework', id: 'child', name: 'child', harnessId: 'pi', isActive: true, parentId: 'mid-short', parentSource: 'pi-dish-launch', parentLaunchBasis: 'pid' }
        : { host: 'framework', id: 'mid-short-different-session', name: 'other', harnessId: 'pi', isActive: true, parentId: workerId, parentSource: 'pi-dish-launch', parentLaunchBasis: 'pid' },
    }),
  });
  assert.equal(hijackedHop.ok, false, 'a parent hop whose resolved id differs from the recorded parentId is refused');
  if (!hijackedHop.ok) assert.equal(hijackedHop.reason, 'unverifiable');
});

test('descendant close refuses busy descendants and unverifiable live/provenance states with clear reasons, and exposes no cascade option', async t => {
  const BEELINK_UUID = '11111111-1111-4111-8111-111111111111';
  const FRAMEWORK_UUID = '22222222-2222-4222-8222-222222222222';
  const TYCHO_UUID = '33333333-3333-4333-8333-333333333333';
  const coordId = '2026-11-24T03-00-00-000Z_aaaa1111-1111-4111-8111-111111111111';
  const busyChildId = '2026-11-24T03-01-00-000Z_bbbb2222-2222-4222-8222-222222222222';
  const unknownHostChildId = '2026-11-24T03-02-00-000Z_cccc3333-3333-4333-8333-333333333333';
  const unreachableParentChildId = '2026-11-24T03-03-00-000Z_dddd4444-4444-4444-8444-444444444444';
  const tychoMidId = '2026-11-24T03-04-00-000Z_eeee5555-5555-4555-8555-555555555555';

  const fleet = [
    { self: true, name: null, label: 'beelink', hostId: BEELINK_UUID, reachable: true },
    { self: false, name: 'framework', label: 'framework', hostId: FRAMEWORK_UUID, reachable: true },
    { self: false, name: 'tycho', label: 'tycho', hostId: TYCHO_UUID, reachable: false },
  ];
  const sessionsByKey = new Map<string, { host: string | null; session: Record<string, unknown> }>([
    [`framework/${coordId}`, { host: 'framework', session: { id: coordId, name: 'coord', isActive: true, parentId: null, parentSource: null } }],
    [`framework/${busyChildId}`, { host: 'framework', session: { id: busyChildId, name: 'busy-leaf', isActive: true, parentId: coordId, parentSource: 'pi-dish-launch', parentLaunchBasis: 'pid' } }],
    [`framework/${unknownHostChildId}`, { host: 'framework', session: { id: unknownHostChildId, name: 'old-bridge-leaf', isActive: true, parentId: coordId, parentSource: 'pi-dish-launch', parentLaunchBasis: 'pid' } }],
    [`framework/${unreachableParentChildId}`, { host: 'framework', session: { id: unreachableParentChildId, name: 'unverifiable-chain', isActive: true, parentId: `${TYCHO_UUID}:${tychoMidId}`, parentSource: 'pi-dish-launch', parentLaunchBasis: 'pid' } }],
  ]);

  let busyChildMode: 'busy' | 'idle' = 'busy';
  const closedArgvs: string[][] = [];
  const port: SessionsPort = async args => {
    if (args[0] === 'spawn') return JSON.stringify({ sessionId: coordId, harness: 'pi' });
    if (args[0] === 'hosts') return JSON.stringify({ hosts: fleet });
    if (args[0] === 'resolve') {
      const hostIdx = args.indexOf('--host');
      const hostFlag = hostIdx >= 0 ? args[hostIdx + 1] : null;
      if (hostFlag === 'tycho') throw new Error('Host tycho is unreachable');
      const key = hostFlag ? `${hostFlag}/${args[1]}` : args[1];
      const entry = sessionsByKey.get(key);
      if (!entry) throw new Error(`Session not found: ${args[1]}`);
      return JSON.stringify({ host: entry.host, id: entry.session.id, session: entry.session });
    }
    if (args[0] === 'close') {
      closedArgvs.push(args);
      assert.ok(args.includes('--exact') && args.includes('--if-idle'), 'descendant close must pass --exact --if-idle');
      if (args[1] === busyChildId) {
        if (busyChildMode === 'busy') throw new Error('Session is busy: Waiting for the current turn to finish.');
        sessionsByKey.get(`framework/${busyChildId}`)!.session.isActive = false;
        return '{"ok":true}';
      }
      if (args[1] === unknownHostChildId) {
        throw new Error('cannot verify live idle state: framework does not support idle-guarded close (update pi-dish there)');
      }
      throw new Error(`unexpected close ${args.join(' ')}`);
    }
    throw new Error(`unexpected ${args.join(' ')}`);
  };

  const bot = await openTestBot(t, port, { pollMs: { first: 600_000, max: 600_000 } });
  const close = (ref: string) => bot.faux.fauxAssistantMessage(
    [bot.faux.fauxToolCall('sessions', { action: 'close', ref })], { stopReason: 'toolUse' },
  );
  bot.respond(
    toolCall(bot, 'spawn_worker', { name: 'coord', host: 'framework', brief: 'Work.' }),
    close(`framework/${busyChildId}`),
    close(`framework/${unknownHostChildId}`),
    close(`framework/${unreachableParentChildId}`),
    bot.faux.fauxAssistantMessage('Refusals recorded.'),
    close(`framework/${busyChildId}`),
    bot.faux.fauxAssistantMessage('Now closed.'),
  );
  await bot.runtime.prompt('Try closing busy and unverifiable descendants', 'followUp');
  await until(() => said(bot, 'Refusals recorded.'), 'refusals finish');

  // Verify neither the preamble nor the declared sessions tool exposes `cascade`.
  assert.doesNotMatch(systemText(bot.requests[0]), /\bcascade\b/, 'cascade option must be removed from sessions tool and preamble');

  // Busy descendant becomes idle and now closes cleanly.
  assert.equal(sessionsByKey.get(`framework/${busyChildId}`)!.session.isActive, true, 'busy descendant stays active');
  busyChildMode = 'idle';
  await bot.runtime.prompt('Retry now that it is idle', 'followUp');
  await until(() => said(bot, 'Now closed.'), 'idle descendant closes');

  const results = toolResults(bot);
  assert.equal(results[1].isError, true);
  assert.match(textOf(results[1]), /is busy and was not closed \(Session is busy: Waiting for the current turn to finish\.\)/);
  assert.equal(results[2].isError, true);
  assert.match(textOf(results[2]), /cannot verify that descendant session "old-bridge-leaf" .* is idle \(cannot verify live idle state:/);
  assert.equal(results[3].isError, true);
  assert.match(textOf(results[3]), /cannot verify whether .* is a descendant of your workers \(Host tycho is unreachable\)/);
  assert.equal(results[4].isError, false);
  assert.match(textOf(results[4]), new RegExp(`^Closed descendant session "busy-leaf" \\(framework/${busyChildId}, under worker "coord"\\)\\.$`));
  assert.equal(sessionsByKey.get(`framework/${busyChildId}`)!.session.isActive, false);
  assert.equal(sessionsByKey.get(`framework/${unknownHostChildId}`)!.session.isActive, true);
  assert.deepEqual(closedArgvs.at(-1), ['close', busyChildId, '--host', 'framework', '--exact', '--if-idle']);
});

test('descendant close chooses the exact remote route over a colliding local display label', async t => {
  const BEELINK_UUID = '11111111-1111-4111-8111-111111111111';
  const FRAMEWORK_UUID = '22222222-2222-4222-8222-222222222222';
  const TYCHO_UUID = '33333333-3333-4333-8333-333333333333';
  const coordId = '2026-11-24T04-00-00-000Z_aaaa1111-1111-4111-8111-111111111111';
  const tychoMidId = '2026-11-24T04-01-00-000Z_bbbb2222-2222-4222-8222-222222222222';
  const remoteLeafId = '2026-11-24T04-02-00-000Z_cccc3333-3333-4333-8333-333333333333';
  const localInnocentId = '2026-11-24T04-02-00-000Z_cccc3333-9999-4999-8999-999999999999';

  // Local host display label collides with the remote host's exact configured name ("framework").
  const fleet = [
    { self: true, name: null, label: 'framework', hostId: BEELINK_UUID, reachable: true },
    { self: false, name: 'framework', label: 'framework-remote', hostId: FRAMEWORK_UUID, reachable: true },
    { self: false, name: 'tycho', label: 'tycho', hostId: TYCHO_UUID, reachable: true },
  ];
  const remoteSessions = new Map<string, Record<string, unknown>>([
    [coordId, { id: coordId, name: 'remote-coord', isActive: true, parentId: null, parentSource: null }],
    [remoteLeafId, { id: remoteLeafId, name: 'remote-leaf', isActive: true, parentId: `${TYCHO_UUID}:${tychoMidId}`, parentSource: 'pi-dish-launch', parentLaunchBasis: 'pid' }],
  ]);
  const tychoSessions = new Map<string, Record<string, unknown>>([
    [tychoMidId, { id: tychoMidId, name: 'tycho-mid', isActive: false, parentId: `${FRAMEWORK_UUID}:${coordId}`, parentSource: 'pi-dish-launch', parentLaunchBasis: 'pid' }],
  ]);
  const localSessions = new Map<string, Record<string, unknown>>([
    [localInnocentId, { id: localInnocentId, name: 'local-innocent', isActive: true, parentId: null, parentSource: null }],
  ]);

  const closeArgvs: string[][] = [];
  const resolveArgvs: string[][] = [];
  const port: SessionsPort = async args => {
    if (args[0] === 'spawn') return JSON.stringify({ sessionId: coordId, harness: 'pi' });
    if (args[0] === 'hosts') return JSON.stringify({ hosts: fleet });
    if (args[0] === 'resolve') {
      resolveArgvs.push(args);
      const ref = args[1];
      const hostIdx = args.indexOf('--host');
      const hostFlag = hostIdx >= 0 ? args[hostIdx + 1] : null;
      const slash = ref.indexOf('/');
      const hostPart = hostFlag ?? (slash > 0 ? ref.slice(0, slash) : null);
      const idPart = slash > 0 ? ref.slice(slash + 1) : ref;
      // Exact remote name "framework" beats local label "framework".
      if (hostPart === 'framework') {
        const s = remoteSessions.get(idPart);
        if (!s) throw new Error(`Session not found: ${ref}`);
        return JSON.stringify({ host: 'framework', id: s.id, session: s });
      }
      if (hostPart === 'tycho') {
        const s = tychoSessions.get(idPart);
        if (!s) throw new Error(`Session not found: ${ref}`);
        return JSON.stringify({ host: 'tycho', id: s.id, session: s });
      }
      const s = localSessions.get(idPart);
      if (!s) throw new Error(`Session not found: ${ref}`);
      return JSON.stringify({ host: null, id: s.id, session: s });
    }
    if (args[0] === 'close') {
      closeArgvs.push(args);
      const hostIdx = args.indexOf('--host');
      const hostFlag = hostIdx >= 0 ? args[hostIdx + 1] : null;
      assert.equal(hostFlag, 'framework', 'must target exact remote host framework, never local self');
      const s = remoteSessions.get(args[1]);
      assert.ok(s);
      s.isActive = false;
      return '{"ok":true}';
    }
    throw new Error(`unexpected ${args.join(' ')}`);
  };

  const bot = await openTestBot(t, port, { pollMs: { first: 600_000, max: 600_000 } });
  bot.respond(
    toolCall(bot, 'spawn_worker', { name: 'remote-coord', host: 'framework', brief: 'Work.' }),
    bot.faux.fauxAssistantMessage([bot.faux.fauxToolCall('sessions', { action: 'close', ref: `framework/${remoteLeafId}` })], { stopReason: 'toolUse' }),
    bot.faux.fauxAssistantMessage('Closed remote leaf.'),
  );
  await bot.runtime.prompt('Close the remote descendant on framework', 'followUp');
  await until(() => said(bot, 'Closed remote leaf.'), 'remote descendant closes');

  assert.deepEqual(closeArgvs, [['close', remoteLeafId, '--host', 'framework', '--exact', '--if-idle']]);
  assert.equal(remoteSessions.get(remoteLeafId)!.isActive, false, 'remote descendant closed');
  assert.equal(localSessions.get(localInnocentId)!.isActive, true, 'local session with colliding host label untouched');
  assert.ok(resolveArgvs.some(argv => argv[1] === tychoMidId && argv.includes('--host') && argv.includes('tycho')),
    'intermediate parent hops pass explicit --host without label lookup');
});

test('the settle rule waits for the turn to end and for new messages', () => {
  const finished = { totalMessages: 4, messages: [{ role: 'assistant', content: [{ type: 'text', text: 'done' }] }] };
  assert.equal(settledWorker({ isActive: true, turnInProgress: true }, finished, 0), null, 'still working');
  assert.equal(settledWorker({ isActive: true, compacting: true }, finished, 0), null, 'compacting');
  assert.deepEqual(settledWorker({ isActive: true }, finished, 0), { state: 'finished', totalMessages: 4, text: 'done' });
  assert.equal(settledWorker({ isActive: true }, finished, 4), null, 'nothing new since the count');
  assert.equal(settledWorker({ isActive: true }, { totalMessages: 1, messages: [{ role: 'user', content: 'go' }] }, 0), null,
    'a prompt not picked up yet');
  assert.equal(settledWorker({ isActive: true, askPending: true }, finished, 0)?.state, 'waiting');
  assert.equal(settledWorker({ isActive: false }, { totalMessages: 0, messages: [] }, 0)?.state, 'inactive');
  assert.equal(settledWorker({ isActive: true, messageCount: 1 }, { totalMessages: 0, messages: [] }, 0), null,
    'the resolve row\u2019s messageCount decides nothing');
  const tail = (message: Record<string, unknown>) => ({ totalMessages: 5, messages: [message] });
  const idle = { isActive: true };
  assert.equal(settledWorker(idle, tail({ role: 'toolResult', content: [{ type: 'text', text: 'ok' }] }), 4), null, 'a tool result between steps');
  assert.equal(settledWorker(idle, tail({ role: 'custom', customType: 'notice', content: 'Background job done' }), 4), null, 'a notice');
  assert.equal(settledWorker(idle, tail({ role: 'developer', content: 'note' }), 4), null, 'a developer message');
  assert.equal(settledWorker(idle, tail(bashCall), 4), null, 'a tool call with prose');
  assert.equal(settledWorker(idle, tail({ role: 'assistant', content: [{ type: 'text', text: 'x' }, { type: 'toolCall', id: 'c', name: 'bash' }], stopReason: 'stop' }), 4),
    null, 'a tool call under a stop reason still runs');
  assert.equal(settledWorker(idle, tail({ role: 'assistant', content: [{ type: 'thinking', thinking: 'hm' }] }), 4), null, 'a thinking-only shell');
  assert.deepEqual(settledWorker(idle, tail({ role: 'assistant', content: [{ type: 'text', text: 'cut' }], stopReason: 'length' }), 4),
    { state: 'finished', totalMessages: 5, text: 'cut' });
  assert.deepEqual(settledWorker(idle, tail({ role: 'assistant', content: [], stopReason: 'error', errorMessage: 'overloaded' }), 4),
    { state: 'finished', totalMessages: 5, text: 'overloaded', failed: 'error' });
  assert.deepEqual(settledWorker(idle, tail({ role: 'assistant', content: [{ type: 'text', text: 'half' }], stopReason: 'aborted' }), 4),
    { state: 'finished', totalMessages: 5, text: 'half', failed: 'aborted' });
  assert.equal(settledWorker({ isActive: false }, tail(bashResult), 4)?.state, 'inactive', 'a stopped session settles on any tail');
  assert.equal(settledWorker({ isActive: true, askPending: true }, tail(bashCall), 4)?.state, 'waiting', 'a pending question on a tool call');
  assert.equal(settledWorker({ isActive: true, turnInProgress: true, askPending: true }, tail(bashCall), 4)?.state, 'waiting',
    'a question while the dialog holds the turn');
  assert.equal(settledWorker({ isActive: true, turnInProgress: true, askPending: true }, tail(bashCall), 5), null, 'an asked question, already reported');
});

test('a turn ends on an assistant message that is final', () => {
  const shell = { role: 'assistant', content: [], stopReason: 'stop', usage: { input: 1, output: 0 } };
  assert.equal(turnEnd(shell, true), null, 'an agy usage-only stop while the session works');
  assert.equal(turnEnd(shell, false), 'stop', 'an agy usage-only stop once it is idle: a real end');
  assert.equal(turnEnd({ role: 'assistant', content: [{ type: 'text', text: 'done' }], stopReason: 'stop' }, true), 'stop');
  assert.equal(turnEnd({ role: 'assistant', content: [{ type: 'text', text: 'wait' }], stopReason: 'toolUse' }, false), null);
  assert.equal(turnEnd({ role: 'assistant', content: [], usage: {} }, false), null, 'an unmarked usage-only shell');
  assert.equal(turnEnd({ role: 'assistant', content: 'plain' }, false), 'stop', 'an unmarked answer');
  assert.equal(turnEnd({ role: 'assistant', content: [{ type: 'text', text: 'x' }], stopReason: 'deferred' }, false), null, 'an unfinished stop reason');
});

test('new_context is refused without a saved notebook or new work', () => {
  const memory = { notebook: '', notebookSavedIn: -1, windows: [], workers: {} };
  assert.match(String(newContextRefusal(memory, true)), /notebook is empty/);
  assert.match(String(newContextRefusal({ ...memory, notebook: 'x', notebookSavedIn: 0, windows: [{ line: 'a', closedAt: '', forced: false }] }, true)),
    /not saved your notebook in this window/);
  assert.match(String(newContextRefusal({ ...memory, notebook: 'x', notebookSavedIn: 0 }, false)), /nothing has happened since/);
  assert.equal(newContextRefusal({ ...memory, notebook: 'x', notebookSavedIn: 0 }, true), null);
  const handoff = composeHandoff({ windowNumber: 2, closed: [{ line: 'Set up tycho', closedAt: '', forced: false }],
    tail: [{ role: 'user', text: 'and the backups?' }], request: 'and the backups?', workers: [], forced: true });
  assert.match(handoff, /Context window 2/);
  assert.match(handoff, /1\. Set up tycho/);
  assert.match(handoff, /Latest request: and the backups\?/);
  assert.match(handoff, /answered in the last window/);
});

test('a rollover the user asked for is handed over as done, not as a request to roll over again', async t => {
  const bot = await openTestBot(t, noSessions);
  const call = (name: string, args: Record<string, string>) =>
    bot.faux.fauxAssistantMessage([bot.faux.fauxToolCall(name, args)], { stopReason: 'toolUse' });
  bot.respond(
    call('context_notes', { action: 'write', text: 'Nothing pending.' }),
    call('new_context', { summary: 'Rolled over on request' }),
    // The model reads the handoff wrongly and tries again; the refusal says the rollover is done.
    call('new_context', { summary: 'again' }),
    bot.faux.fauxAssistantMessage('The new window is open.'),
  );
  await bot.runtime.prompt('Start a new context window', 'followUp');
  await until(() => bot.mirrorLines().some(line => line.type === 'message' && textOf(line.message) === 'The new window is open.'), 'the run answers');
  const handoff = textOf(bot.requests[2].find(message => message.role === 'user'));
  assert.match(handoff, /Latest request: Start a new context window\nYou opened this window with new_context while handling it, and that call is done/);
  const results = bot.mirrorLines().filter(line => line.type === 'message' && (line.message as Record<string, unknown>).role === 'toolResult')
    .map(line => textOf(line.message));
  assert.match(results[2], /^Refused: nothing has happened since the last new window, so this is already the new window/);
});

function systemText(messages: Message[]): string {
  return JSON.stringify(messages.filter(message => (message.role as string) === 'system'));
}

test('new_context opens a window holding the identity, the notebook and the recent tail; history reads the old one', async t => {
  const bot = await openTestBot(t, noSessions);
  const call = (name: string, args: Record<string, string>) =>
    bot.faux.fauxAssistantMessage([bot.faux.fauxToolCall(name, args)], { stopReason: 'toolUse' });
  bot.respond(
    call('new_context', { summary: 'too early' }),
    call('context_notes', { action: 'write', text: 'tycho runs the backups.' }),
    call('new_context', { summary: 'Learned where backups run' }),
    call('new_context', { summary: 'again' }),
    call('context_notes', { action: 'write', text: 'tycho runs the backups.' }),
    call('new_context', { summary: 'again' }),
    bot.faux.fauxAssistantMessage('Done.'),
    call('history', { action: 'search', query: 'backups' }),
    bot.faux.fauxAssistantMessage('Found it.'),
  );
  await bot.runtime.prompt('Where do backups run? It is tycho.', 'followUp');
  await until(() => bot.mirrorLines().some(line => line.type === 'message' && textOf(line.message) === 'Done.'), 'the run answers');
  const results = bot.mirrorLines().filter(line => line.type === 'message' && (line.message as Record<string, unknown>).role === 'toolResult')
    .map(line => textOf(line.message));
  assert.match(results[0], /notebook is empty/);
  assert.match(results[1], /^Saved/);
  assert.match(results[2], /new context window starts/);
  assert.match(results[3], /nothing has happened since/, 'right after a rollover, the rollover is done');
  assert.match(results[4], /^Saved/);
  assert.match(results[5], /nothing has happened since/, 'a second rollover right away is refused');

  // The request after the rollover: the new instructions and the handoff, nothing of the old window.
  const next = bot.requests[3];
  assert.match(systemText(next), /You are Fleet, the contact for the fleet\./);
  assert.match(systemText(next), /tycho runs the backups\./);
  const handoff = next.find(message => message.role === 'user');
  assert.match(textOf(handoff), /Context window 2/);
  assert.match(textOf(handoff), /1\. Learned where backups run/);
  assert.match(textOf(handoff), /Latest request: Where do backups run\? It is tycho\./);
  assert.ok(!next.some(message => message.role === 'toolResult' && textOf(message).includes('notebook is empty')), 'the old window is gone');
  assert.ok(bot.mirrorLines().some(line => line.customType === 'bot-context-window'));

  await bot.runtime.prompt('Search your history', 'followUp');
  await until(() => bot.mirrorLines().some(line => line.type === 'message' && textOf(line.message) === 'Found it.'), 'history answers');
  const search = bot.mirrorLines().filter(line => line.type === 'message' && (line.message as Record<string, unknown>).role === 'toolResult').at(-1);
  assert.match(textOf(search?.message), /window 1: …\[user\] Where do backups run\?/);
});

test('a full window carries a reminder and is rolled over when the run ends', async t => {
  const bot = await openTestBot(t, noSessions, { contextWindow: 10 });
  bot.respond(
    bot.faux.fauxAssistantMessage([bot.faux.fauxToolCall('context_notes', { action: 'write', text: 'Keep me.' })], { stopReason: 'toolUse' }),
    bot.faux.fauxAssistantMessage('Noted.'),
    bot.faux.fauxAssistantMessage('Fresh window.'),
  );
  await bot.runtime.prompt('Remember this', 'followUp');
  await until(() => bot.mirrorLines().some(line => line.customType === 'bot-context-window'), 'the window is rolled over');
  assert.match(textOf(bot.requests[1].at(-1)), /^\[pi-dish: this context window is \d+% full/);
  const marker = bot.mirrorLines().find(line => line.customType === 'bot-context-window');
  assert.match(textOf(marker), /1\. Closed at the context limit\. \(closed at the context limit\)/);
  await bot.runtime.prompt('Still there?', 'followUp');
  await until(() => bot.mirrorLines().some(line => line.type === 'message' && textOf(line.message) === 'Fresh window.'), 'the next run answers');
  assert.match(systemText(bot.requests[2]), /Keep me\./);
});

test('bot_update records the change against the turn, shows it with what an undo needs, and refuses the bot its own model', async t => {
  const calls: [string, unknown][] = [];
  const api: HubApi = async (pathname, body) => {
    if (pathname.startsWith('/api/knowledge/')) throw new Error('off');
    calls.push([pathname, body]);
    const changes = (body as { changes: Record<string, unknown> }).changes;
    const after = { ...BOT, ...changes, revision: 2 };
    const fields = Object.keys(changes);
    return { bot: after, revision: 2, fields, before: BOT, lines: changeLines(fields, BOT, after, id => id), moved: [] };
  };
  const bot = await openTestBot(t, noSessions, { api });
  const call = (args: Record<string, string>) =>
    bot.faux.fauxAssistantMessage([bot.faux.fauxToolCall('bot_update', args)], { stopReason: 'toolUse' });
  bot.respond(
    call({ name: 'Armada', identity: 'You are Armada.' }),
    call({ model: 'faux/faux-2' }),
    bot.faux.fauxAssistantMessage('Renamed; the model is yours to change.'),
  );
  await bot.runtime.prompt('Call yourself Armada, and switch to faux-2', 'followUp');
  await until(() => bot.mirrorLines().some(line => line.type === 'message' && textOf(line.message).startsWith('Renamed')), 'the run answers');
  assert.equal(calls.length, 1, 'the model change never reaches the hub');
  const [path, body] = calls[0] as [string, { by: string; turn: string; changes: unknown }];
  assert.equal(path, `/api/bots/${BOT.id}/edit`);
  assert.equal(body.by, BOT.id);
  const prompt = bot.mirrorLines().find(line => line.type === 'message' && (line.message as Record<string, unknown>).role === 'user');
  assert.equal(body.turn, `${BOT.id}/${String(prompt?.id).replace(/^bot-/, '')}`, 'the turn is the input that started the run');
  const results = bot.mirrorLines().filter(line => line.type === 'message' && (line.message as Record<string, unknown>).role === 'toolResult')
    .map(line => line.message as Record<string, unknown>);
  assert.match(textOf(results[0]), /^Changed your entry \(revision 2\):\nname: "Fleet" → "Armada"\nidentity: 41 characters → 15 characters\nThe new identity takes effect at your next context window/);
  assert.equal(results[1].isError, true);
  assert.match(textOf(results[1]), /you cannot change your own model.*only they can/);
  const change = bot.mirrorLines().find(line => line.customType === 'bot-change');
  assert.deepEqual(change?.details, {
    botId: BOT.id, botName: 'Armada', revision: 2, fields: ['name', 'identity'],
    lines: ['name: "Fleet" → "Armada"', 'identity: 41 characters → 15 characters'],
  });
  assert.ok(bot.events.some(event => event.event === 'message_end' && (event.data.message as Record<string, unknown>).customType === 'bot-change'));
});

function tempRegistry(t: test.TestContext): BotRegistry {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-bots-'));
  const registry = openBotRegistry(path.join(dir, 'bots.sqlite'));
  t.after(() => { registry.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return registry;
}

const newBot = (registry: BotRegistry, name: string, parentId: string | null = null): BotRow =>
  registry.create({ name, identity: `You are ${name}.`, model: 'faux/faux-1', parentId }, { actor: 'user' });

async function callRoute(handler: RouteHandler, params: Record<string, string>, body: unknown, query: Record<string, string>) {
  let status = 200;
  let sent: unknown;
  const res = { status(code: number) { status = code; return res; }, json(value: unknown) { sent = value; return res; } };
  await handler({ params, body, query } as never, res as never, () => {});
  return { status, body: sent as Record<string, unknown> };
}

/** pi-dish's bot routes as a relay reaches them: an error answer throws its message, as the relay's fetch does. */
function hubOf(handlers: BotHandlers, calls: [string, unknown][] = []): HubApi {
  return async (pathname, body) => {
    calls.push([pathname, body]);
    const url = new URL(pathname, 'http://hub');
    const [api, bots, id, action, other] = url.pathname.split('/').filter(Boolean);
    const handler = api !== 'api' || bots !== 'bots' ? undefined
      : !id ? (body ? handlers.create : handlers.list)
        : action === 'room' ? (body ? handlers.roomPost : handlers.roomRead)
          : action === 'roster' ? (other ? handlers.rosterShow : handlers.roster)
            : action === 'edit' ? handlers.edit
              : action === 'ask' ? handlers.ask : action === 'answer' ? handlers.answer : undefined;
    if (!handler) throw new Error(`unexpected API call: ${pathname}`);
    const params = { ...(id ? { id: decodeURIComponent(id) } : {}), ...(other ? { bot: decodeURIComponent(other) } : {}) };
    const answer = await callRoute(handler, params, body ?? {}, Object.fromEntries(url.searchParams));
    if (answer.status >= 400) throw new Error(String(answer.body.error));
    return answer.body;
  };
}

type Delivery = { to: string; kind: string; hop: number };

/** Hands deliveries to the bots running in this process, as pi-dish hands them to their relays. */
function botControl(running: Map<string, Harness>, deliveries: Delivery[], start: (bot: BotRow) => Promise<void> = async () => {}, stop: (bot: BotRow) => Promise<void> = async () => {}): BotControl {
  return {
    start, stop, route: id => id,
    async deliver(bot, delivery) {
      deliveries.push({ to: bot.name, kind: delivery.kind, hop: delivery.data.hop });
      const harness = running.get(bot.id);
      if (!harness) return false;
      await harness.runtime.deliver(delivery);
      return true;
    },
    state: bot => ({ running: running.has(bot.id), lastTurnAt: running.has(bot.id) ? '2026-11-20T10:00:00.000Z' : null }),
  };
}

const toolCall = (bot: Harness, name: string, args: Parameters<Faux['fauxToolCall']>[1]) =>
  bot.faux.fauxAssistantMessage([bot.faux.fauxToolCall(name, args)], { stopReason: 'toolUse' });
const said = (bot: Harness, text: string) => bot.mirrorLines().some(line => line.type === 'message' && textOf(line.message) === text);
const toolResults = (bot: Harness) => bot.mirrorLines()
  .filter(line => line.type === 'message' && (line.message as Record<string, unknown>).role === 'toolResult')
  .map(line => line.message as Record<string, unknown>);
const customs = (bot: Harness, type: string) => bot.mirrorLines().filter(line => line.customType === type).map(line => textOf(line));

test('a sub-bot starts from its parent\u2019s last request plus its purpose, leaves the parent\u2019s worker to it, and takes its own identity and notebook at its first rollover', async t => {
  const registry = tempRegistry(t);
  const botsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-bots-dir-'));
  t.after(() => fs.rmSync(botsDir, { recursive: true, force: true }));
  const personal = registry.create({ name: 'Personal', identity: 'You are Personal, the contact for personal matters.', model: 'faux/faux-1' }, { actor: 'user' });
  const worker = scriptedWorker();
  const childCalls: string[][] = [];
  let child: Harness | undefined;
  const hub: HubApi = (pathname, body) => routes(pathname, body);
  const routes = hubOf(createBotHandlers(() => registry, botControl(new Map(), [], async row => {
    child = await openTestBot(t, async args => { childCalls.push(args); throw new Error('a sub-bot has no workers of its own here'); }, {
      botsDir, row: () => registry.get(row.id)!, api: hub,
      responses: faux => [
        faux.fauxAssistantMessage([faux.fauxToolCall('context_notes', { action: 'read' })], { stopReason: 'toolUse' }),
        faux.fauxAssistantMessage('On it.'),
      ],
    });
  })));
  const parent = await openTestBot(t, worker.port, { botsDir, row: () => registry.get(personal.id)!, api: hub });
  parent.respond(
    // The parent forks from its second window, so the copy starts at a rollover.
    toolCall(parent, 'context_notes', { action: 'write', text: 'The dentist is on Friday.' }),
    toolCall(parent, 'new_context', { summary: 'Noted the dentist' }),
    toolCall(parent, 'spawn_worker', { name: 'clock', brief: 'sleep 75; date' }),
    parent.faux.fauxAssistantMessage('Started clock.'),
    toolCall(parent, 'bot_create', { name: 'Medical', purpose: 'Keep track of appointments.', identity: 'You are Medical, the contact for appointments.' }),
    parent.faux.fauxAssistantMessage('Created Medical.'),
    relay(parent),
  );
  await parent.runtime.prompt('Note the dentist and time a sleep', 'followUp');
  await until(() => said(parent, 'Started clock.') && worker.polls() >= 1, 'the parent watches its worker');
  await parent.runtime.prompt('Make a sub-bot for medical things', 'followUp');
  await until(() => !!child && said(child, 'On it.') && said(parent, 'Created Medical.'), 'the sub-bot answers its purpose');
  const sub = child!;

  // Its first request is the parent's last one, message for message, with the purpose after it.
  const first = sub.requests[0];
  // Its system messages carry the instructions and the tools, so those are the parent's too.
  assert.deepStrictEqual(first.slice(0, -1), parent.requests[4]);
  assert.match(systemText(first), /The dentist is on Friday\./, 'the parent\u2019s notebook, in the parent\u2019s instructions');
  assert.equal(first.at(-1)?.role, 'user');
  assert.match(textOf(first.at(-1)), /^\[pi-dish: you are "Medical", a new bot that Personal created just now/);
  assert.match(textOf(first.at(-1)), /Your purpose, from Personal:\nKeep track of appointments\.$/);
  const medical = registry.list().find(row => row.name === 'Medical')!;
  assert.equal(medical.parentId, personal.id);
  assert.equal(medical.model, personal.model);
  assert.ok(!fs.existsSync(path.join(botsDir, medical.id, 'fork.json')), 'the start is read once');
  assert.match(textOf(toolResults(parent).at(-1)), /^Created sub-bot "Medical"/);
  // Its chat starts at a marker, not with the parent's conversation; its notebook is its own and empty.
  assert.deepEqual(sub.mirrorLines().filter(line => line.customType).map(line => line.customType), ['bot-forked', 'bot-purpose']);
  assert.ok(!sub.mirrorLines().some(line => line.type === 'message' && (line.message as Record<string, unknown>).role === 'user'));
  assert.equal(textOf(toolResults(sub)[0]), '(the notebook is empty)');

  // The parent's worker reports once, to the parent only.
  worker.answer('Fri Nov 20 12:01:15 UTC 2026');
  await until(() => reportsOf(parent).length === 1 && parent.mirrorLines().some(line => line.type === 'message' && textOf(line.message).startsWith('Relayed:')), 'the parent hears its worker');
  await severalPolls();
  assert.equal(reportsOf(parent).length, 1);
  assert.deepEqual(reportsOf(sub), []);
  assert.deepEqual(childCalls, [], 'the sub-bot never watches the parent\u2019s worker');

  // Its first rollover brings its own identity and notebook.
  sub.respond(
    toolCall(sub, 'context_notes', { action: 'write', text: 'Appointments: none yet.' }),
    toolCall(sub, 'new_context', { summary: 'Started from Personal' }),
    sub.faux.fauxAssistantMessage('Fresh window.'),
  );
  await sub.runtime.prompt('Open your own window now', 'followUp');
  await until(() => said(sub, 'Fresh window.'), 'the sub-bot rolls over');
  const fresh = systemText(sub.requests.at(-1)!);
  assert.match(fresh, /You are Medical, the contact for appointments\./);
  assert.match(fresh, /Appointments: none yet\./);
  assert.doesNotMatch(fresh, /You are Personal|The dentist is on Friday/);
});

test('a room post wakes only the bots it names, and a chain of replies is refused past the hop cap', async t => {
  const registry = tempRegistry(t);
  const top = newBot(registry, 'Personal');
  const medical = newBot(registry, 'Medical', top.id);
  const dental = newBot(registry, 'Dental', top.id);
  const running = new Map<string, Harness>();
  const deliveries: Delivery[] = [];
  const hub = hubOf(createBotHandlers(() => registry, botControl(running, deliveries)));
  const parent = await openTestBot(t, noSessions, { row: () => registry.get(top.id)!, api: hub });
  const child = await openTestBot(t, noSessions, { row: () => registry.get(medical.id)!, api: hub });
  running.set(top.id, parent);
  running.set(medical.id, child);
  const post = (bot: Harness, to: string, message: string) => toolCall(bot, 'room_post', { to: [to], message });
  parent.respond(
    post(parent, 'Medical', 'hop one'), parent.faux.fauxAssistantMessage('Posted.'),
    post(parent, 'medical', 'hop three'), parent.faux.fauxAssistantMessage('Posted again.'),
    post(parent, 'Medical', 'hop five'), parent.faux.fauxAssistantMessage('Stopped at the cap.'),
  );
  child.respond(
    post(child, 'Personal', 'hop two'), child.faux.fauxAssistantMessage('Replied.'),
    post(child, 'Personal', 'hop four'), child.faux.fauxAssistantMessage('Replied again.'),
  );
  await parent.runtime.prompt('Check in with Medical', 'followUp');
  await until(() => said(parent, 'Stopped at the cap.') && said(child, 'Replied again.'), 'the chain ends at the cap');

  const messages = registry.room(top.id, 10);
  assert.deepEqual(messages.map(message => [message.text, message.hop]), [['hop one', 1], ['hop two', 2], ['hop three', 3], ['hop four', 4]]);
  assert.equal(new Set(messages.map(message => message.chain)).size, 1, 'one chain, started by the user\u2019s turn');
  assert.match(messages[0].chain, new RegExp(`^${top.id}/\\d+$`));
  assert.deepEqual(deliveries.map(delivery => delivery.to), ['Medical', 'Personal', 'Medical', 'Personal'], 'Dental is never woken');
  const refused = toolResults(parent).at(-1)!;
  assert.equal(refused.isError, true);
  assert.match(textOf(refused), new RegExp(`has reached ${ROOM_HOP_CAP} hops, the cap`));
  assert.deepEqual(customs(child, 'bot-room').map(text => text.split('\n')[0]), ['[room] Personal to Medical: hop one', '[room] Personal to Medical: hop three']);
  assert.equal(customs(parent, 'bot-room').length, 2);
  // Any bot in the family reads the room, also one that was not named.
  const read = await hub(`/api/bots/${dental.id}/room?limit=10`) as { messages: { fromName: string; toNames: string[] }[] };
  assert.deepEqual(read.messages.map(message => `${message.fromName}>${message.toNames.join(',')}`),
    ['Personal>Medical', 'Medical>Personal', 'Personal>Medical', 'Medical>Personal']);
});

test('ask_bot puts a question to a bot in another family and brings its answer back once', async t => {
  const registry = tempRegistry(t);
  const fleet = newBot(registry, 'Fleet');
  const osbg = newBot(registry, 'OSBG');
  const running = new Map<string, Harness>();
  const deliveries: Delivery[] = [];
  const calls: [string, unknown][] = [];
  const hub = hubOf(createBotHandlers(() => registry, botControl(running, deliveries)), calls);
  const asker = await openTestBot(t, noSessions, { row: () => registry.get(osbg.id)!, api: hub });
  const asked = await openTestBot(t, noSessions, { row: () => registry.get(fleet.id)!, api: hub });
  running.set(osbg.id, asker);
  running.set(fleet.id, asked);
  asker.respond(toolCall(asker, 'ask_bot', { bot: 'Fleet', question: 'Which host has the GPU?' }), asker.faux.fauxAssistantMessage('Asked Fleet.'), relay(asker));
  asked.respond(asked.faux.fauxAssistantMessage('tycho has the GPU.'), asked.faux.fauxAssistantMessage('Nothing else.'));
  await asker.runtime.prompt('Ask Fleet where the GPU is', 'followUp');
  await until(() => asker.mirrorLines().some(line => line.type === 'message' && textOf(line.message).startsWith('Relayed:')), 'the answer arrives');
  assert.match(textOf(toolResults(asker)[0]), /^Asked Fleet\./);
  assert.deepEqual(customs(asked, 'bot-question').map(text => text.split('\n')[0]), ['[question from OSBG, a bot in another family] Which host has the GPU?']);
  assert.deepEqual(customs(asker, 'bot-answer'), ['[answer from Fleet] to your question "Which host has the GPU?": tycho has the GPU.']);
  assert.deepEqual(deliveries.map(delivery => [delivery.to, delivery.kind, delivery.hop]), [['Fleet', 'ask', 1], ['OSBG', 'answer', 2]]);

  // Later runs of the bot asked, also after a restart, send nothing again.
  await asked.reopen();
  await asked.runtime.prompt('Anything else?', 'followUp');
  await until(() => said(asked, 'Nothing else.'), 'the next run ends');
  await severalPolls();
  assert.equal(customs(asker, 'bot-answer').length, 1);
  assert.equal(calls.filter(([pathname]) => pathname.endsWith('/answer')).length, 1);
});

test('a routine\u2019s run arrives once as its own notice, and waits as a follow-up behind a run in progress', async t => {
  const bot = await openTestBot(t, noSessions);
  let open: () => void = () => {};
  const gate = new Promise<void>(resolve => { open = resolve; });
  bot.respond(
    async () => { await gate; return bot.faux.fauxAssistantMessage('Hello to you.'); },
    bot.faux.fauxAssistantMessage('The backups are fine.'),
  );
  await bot.runtime.prompt('Hello', 'followUp');
  await until(() => bot.runtime.busy, 'the user\u2019s run starts');
  const run = {
    kind: 'routine' as const, requestId: 'routine:inv-1',
    text: '[routine "backup-check", scheduled for 2026-11-20 09:04. This message comes from the routine, not from the user: do what it asks and answer here, in your chat.]\n\nCheck the backups.',
    data: { routineId: 'r-1', routineName: 'backup-check', invocationId: 'inv-1', trigger: 'schedule' },
  };
  await bot.runtime.deliver(run);
  await bot.runtime.deliver(run);
  open();
  await until(() => said(bot, 'The backups are fine.'), 'the routine\u2019s run is answered');
  await severalPolls();
  assert.deepEqual(customs(bot, 'bot-routine'), [run.text], 'one notice, however often it is sent');
  const order = bot.mirrorLines().flatMap(line => line.customType === 'bot-routine' ? ['routine'] : line.type === 'message' ? [textOf(line.message)] : []);
  assert.deepEqual(order, ['Hello', 'Hello to you.', 'routine', 'The backups are fine.'], 'it waited for the user\u2019s run to end');
  assert.equal(bot.requests.length, 2);
  assert.equal(textOf(bot.requests[1].at(-1)), run.text);
});

test('the schedule tool creates, lists and removes the bot\u2019s own routines, and passes on a refusal', async t => {
  const calls: [string, unknown][] = [];
  const api: HubApi = async (pathname, body) => {
    if (pathname.startsWith('/api/knowledge/')) throw new Error('off');
    calls.push([pathname, body]);
    if (pathname.endsWith('/routines/backups-nightly/remove')) {
      throw new Error('Refused: "backups-nightly" is another bot\u2019s schedule, not yours. You can remove only the schedules you made for yourself.');
    }
    if (pathname.endsWith('/remove')) return { removed: 'host-check' };
    if (body) return { routine: { ...body, nextRunAt: null } };
    return { routines: [{ name: 'host-check', description: '', prompt: 'Check the hosts.', enabled: true, schedule: { cron: '*/2 * * * *' }, stats: { nextRunAt: null, lastInvocation: null } }] };
  };
  const bot = await openTestBot(t, noSessions, { api });
  bot.respond(
    toolCall(bot, 'schedule', { action: 'create', name: 'host-check', cron: '*/2 * * * *', prompt: 'Check the hosts.' }),
    toolCall(bot, 'schedule', { action: 'list' }),
    toolCall(bot, 'schedule', { action: 'remove', name: 'backups-nightly' }),
    toolCall(bot, 'schedule', { action: 'remove', name: 'host-check' }),
    bot.faux.fauxAssistantMessage('Done.'),
  );
  await bot.runtime.prompt('Check the hosts every two minutes', 'followUp');
  await until(() => said(bot, 'Done.'), 'the run ends');
  const base = `/api/bots/${BOT.id}/routines`;
  assert.deepEqual(calls, [
    [base, { name: 'host-check', prompt: 'Check the hosts.', schedule: { cron: '*/2 * * * *' } }],
    [base, undefined],
    [`${base}/backups-nightly/remove`, {}],
    [`${base}/host-check/remove`, {}],
  ]);
  const results = toolResults(bot);
  assert.match(textOf(results[0]), /^Created the schedule "host-check" \(\*\/2 \* \* \* \*\)\. Each run arrives here/);
  assert.equal(textOf(results[1]), 'host-check: */2 * * * *\n  Prompt: Check the hosts.');
  assert.equal(results[2].isError, true);
  assert.match(textOf(results[2]), /^Refused: "backups-nightly" is another bot\u2019s schedule/);
  assert.equal(textOf(results[3]), 'Removed the schedule "host-check". Its runs so far stay in its record.');
});

// Code mode -------------------------------------------------------------------

const script = (bot: Harness, code: string) => toolCall(bot, 'codemode', { code });
/** The value a script returned, from the code mode result the model reads. */
const returned = (result: Record<string, unknown>): unknown => {
  const shown = textOf(result);
  return JSON.parse(shown.slice(shown.indexOf('{'), shown.lastIndexOf('}') + 1));
};
const LIST = {
  active: [
    { id: 'id-a', ref: 'aaaa1111', name: 'build', cwd: '/w', harnessId: 'pi', model: 'm1', isActive: true, turnInProgress: true, lastActivity: '2026-11-20T10:00:00.000Z', messageCount: 4 },
    { id: 'id-b', ref: 'bbbb2222', name: 'NESTED-ONLY review', cwd: '/w', harnessId: 'omp', isActive: true, turnInProgress: false, lastActivity: '2026-11-19T10:00:00.000Z', messageCount: 9 },
  ],
  previous: [], children: [], total: 2,
};
const KB = { total: 1, results: [{ path: 'topics/idle.md', lines: [{ line: 2, text: 'KB-LINE-ONLY in the script' }] }] };

test('a script chains two tools and only its output reaches the model', async t => {
  const calls: string[][] = [];
  const bot = await openTestBot(t, async args => { calls.push(args); return JSON.stringify(LIST); }, { api: async () => KB });
  bot.respond(
    script(bot, [
      'const list = await tools.sessions({ action: "list" });',
      'const kb = await tools.kb_search({ query: "idle" });',
      'return { idle: list.sessions.filter(s => s.state === "active").map(s => s.ref), pages: kb.results.map(r => r.path) };',
    ].join('\n')),
    bot.faux.fauxAssistantMessage('bbbb2222 is idle.'),
  );
  await bot.runtime.prompt('Which sessions are idle?', 'followUp');
  await until(() => said(bot, 'bbbb2222 is idle.'), 'the run ends');
  // A script's call runs only the JSON command: nobody reads the text.
  assert.deepEqual(calls, [['list', '--active', '--full', '--json']]);
  const result = toolResults(bot)[0];
  assert.equal(result.toolName, 'codemode');
  assert.equal(result.isError, false);
  assert.deepEqual(returned(result), { idle: ['bbbb2222'], pages: ['topics/idle.md'] });
  const next = JSON.stringify(bot.requests[1]);
  assert.ok(next.includes('{\\"idle\\":[\\"bbbb2222\\"]'), 'the next request holds the script\u2019s output');
  for (const nested of ['NESTED-ONLY', 'KB-LINE-ONLY', 'aaaa1111']) assert.ok(!next.includes(nested), `${nested} stayed in the script`);
});

test('a script sees sessions list and kb_search as structured values', async t => {
  const bot = await openTestBot(t, async () => JSON.stringify(LIST), { api: async () => KB });
  bot.respond(
    script(bot, 'return { list: await tools.sessions({ action: "list", host: "tycho" }), kb: await tools.kb_search({ query: "idle" }) };'),
    bot.faux.fauxAssistantMessage('Seen.'),
  );
  await bot.runtime.prompt('Show me', 'followUp');
  await until(() => said(bot, 'Seen.'), 'the run ends');
  assert.deepEqual(returned(toolResults(bot)[0]), {
    list: {
      action: 'list', total: 2,
      sessions: [
        { ref: 'tycho/aaaa1111', name: 'build', cwd: '/w', harness: 'pi', model: 'm1', state: 'working', lastActivity: '2026-11-20T10:00:00.000Z', messages: 4, host: 'tycho' },
        { ref: 'tycho/bbbb2222', name: 'NESTED-ONLY review', cwd: '/w', harness: 'omp', state: 'active', lastActivity: '2026-11-19T10:00:00.000Z', messages: 9, host: 'tycho' },
      ],
    },
    kb: { total: 1, results: [{ path: 'topics/idle.md', scope: 'shared', lines: [{ line: 2, text: 'KB-LINE-ONLY in the script' }] }] },
  });
});

const settledJson = (text: string, totalMessages = 2) =>
  JSON.stringify({ state: 'finished', totalMessages, message: { role: 'assistant', content: [{ type: 'text', text }] } });

test('a script waiting on its second call when the bot restarts finishes without repeating its first', async t => {
  const kbCalls: string[] = [];
  let waits = 0;
  let settled = false;
  const port: SessionsPort = async (args, signal) => {
    if (args[0] !== 'wait') throw new Error(`unexpected ${args[0]}`);
    waits++;
    if (settled) return settledJson('DONE');
    // Still working when the relay goes down; its CLI is stopped with it.
    return new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('stopped')), { once: true }));
  };
  const bot = await openTestBot(t, port, {
    api: async pathname => {
      if (pathname.startsWith('/api/knowledge/page')) throw new Error('off');
      kbCalls.push(pathname);
      return KB;
    },
  });
  bot.respond(
    script(bot, [
      'const kb = await tools.kb_search({ query: "one" });',
      'const done = await tools.sessions({ action: "wait", ref: "ffff0000" });',
      'return { pages: kb.total, answer: done.text };',
    ].join('\n')),
    bot.faux.fauxAssistantMessage('Finished.'),
  );
  await bot.runtime.prompt('Wait for ffff0000', 'followUp');
  await until(() => waits === 1, 'the script waits on its second call');
  await bot.reopen(() => { settled = true; });
  await until(() => said(bot, 'Finished.'), 'the script finishes after the restart', 15_000);
  assert.equal(kbCalls.length, 1, 'the first call is not made again');
  assert.equal(waits, 2, 'the wait runs again');
  assert.deepEqual(returned(toolResults(bot)[0]), { pages: 1, answer: 'DONE' });
});

test('a script cannot call new_context, bot_create or bot_update', async t => {
  const bot = await openTestBot(t, noSessions);
  bot.respond(
    script(bot, 'await tools.new_context({ summary: "from a script" });'),
    bot.faux.fauxAssistantMessage('It refused.'),
  );
  await bot.runtime.prompt('Roll over from a script', 'followUp');
  await until(() => said(bot, 'It refused.'), 'the run ends');
  const result = toolResults(bot)[0];
  assert.equal(result.isError, true);
  assert.match(textOf(result), /TypeError: tools\.new_context does not exist\. Available: ([\w, ]+)\./);
  const available = /Available: ([\w, ]+)\./.exec(textOf(result))![1].split(', ');
  assert.ok(available.includes('sessions') && available.includes('kb_search'));
  for (const modelOnly of ['new_context', 'bot_create', 'bot_update', 'codemode']) assert.ok(!available.includes(modelOnly), `${modelOnly} is not callable`);
  assert.ok(!bot.mirrorLines().some(line => line.customType === 'bot-context-window'), 'no new window');
});

test('a script past the time cap ends with an error, whatever its options line asks, and the bot is free again', async t => {
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  let reachedWait!: () => void;
  const waitEntered = new Promise<void>(resolve => { reachedWait = resolve; });
  let stopped = false;
  const port: SessionsPort = async (args, signal) => {
    if (args[0] !== 'wait') throw new Error(`unexpected ${args[0]}`);
    return new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => { stopped = true; reject(new Error('stopped')); }, { once: true });
      reachedWait();
    });
  };
  let timersMocked = false;
  const resetTimers = () => {
    if (!timersMocked) return;
    timersMocked = false;
    t.mock.timers.reset();
  };
  // Control setTimeout and Date so the 300ms cap cannot fire while QuickJS / worker startup is under load.
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  timersMocked = true;
  try {
    const bot = await openTestBot(t, port, { scriptTimeoutMs: 300 });
    bot.respond(
      script(bot, '// @options: {"timeout_ms": 3600000}\nawait tools.sessions({ action: "wait", ref: "ffff0000", timeout: 600 });'),
      bot.faux.fauxAssistantMessage('It timed out.'),
      bot.faux.fauxAssistantMessage('Free again.'),
    );
    await bot.runtime.prompt('Wait a long time', 'followUp');
    let guard: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        waitEntered,
        new Promise<never>((_resolve, reject) => {
          guard = realSetTimeout(() => reject(new Error('timed out: script never reached sessions wait')), 10_000);
        }),
      ]);
    } finally {
      if (guard !== undefined) realClearTimeout(guard);
    }
    t.mock.timers.tick(299);
    assert.equal(stopped, false, 'the script is still waiting before the cap');
    t.mock.timers.tick(1);
    resetTimers();
    await until(() => said(bot, 'It timed out.'), 'the script ends');
    const result = toolResults(bot)[0];
    assert.equal(result.isError, true);
    assert.match(textOf(result), /timed out/i);
    await until(() => stopped, 'the call the script waited on is stopped');
    await until(() => !bot.runtime.busy, 'the run ends');
    await bot.runtime.prompt('Still there?', 'followUp');
    await until(() => said(bot, 'Free again.'), 'the bot answers the next message');
  } finally {
    resetTimers();
  }
});

test('a worker whose answer a script waited for does not report it, and reports its next turn', async t => {
  const worker = scriptedWorker();
  const port: SessionsPort = async (args, signal) => {
    if (args[0] !== 'wait') return worker.port(args, signal);
    worker.calls.push(args);
    // The worker answers while the script waits; the watch polls meanwhile.
    worker.answer('QUICK-ANSWER');
    await severalPolls();
    return settledJson('QUICK-ANSWER', worker.state.messages.length);
  };
  const bot = await openTestBot(t, port);
  bot.respond(
    script(bot, [
      'const w = await tools.spawn_worker({ name: "quick", brief: "Say hello." });',
      'const done = await tools.sessions({ action: "wait", ref: w.ref, timeout: 60 });',
      'return { ref: w.ref, answer: done.text };',
    ].join('\n')),
    bot.faux.fauxAssistantMessage('It said hello.'),
    relay(bot),
  );
  await bot.runtime.prompt('Ask a worker to say hello', 'followUp');
  await until(() => said(bot, 'It said hello.'), 'the script ends');
  assert.deepEqual(returned(toolResults(bot)[0]), { ref: WORKER_ID, answer: 'QUICK-ANSWER' });
  assert.deepEqual(worker.calls.find(args => args[0] === 'wait'), ['wait', WORKER_ID, '--timeout', '60', '--json']);
  const polled = worker.polls();
  await until(() => worker.polls() > polled + 2, 'the watch keeps polling');
  assert.deepEqual(reportsOf(bot), [], 'the answer the script took is not reported');
  worker.state.busy = true;
  worker.state.messages.push({ role: 'user', content: 'more' });
  worker.answer('LATER-ANSWER');
  await until(() => reportsOf(bot).length === 1, 'the next turn is reported');
  assert.equal(reportsOf(bot)[0], `[worker report] "quick" (${WORKER_ID}) finished.\n\nLATER-ANSWER`);
});

test('a bot stored before code mode opens with the tool and the preamble of the code it runs now, and answers', async t => {
  const bot = await openTestBot(t, noSessions, { from: path.join(__dirname, 'fixtures', 'bot-before-codemode') });
  bot.respond(bot.faux.fauxAssistantMessage('Still here, and beelink is the hub.'));
  await bot.runtime.prompt('Do you remember the hub?', 'followUp');
  await until(() => said(bot, 'Still here, and beelink is the hub.'), 'the bot answers');
  const request = bot.requests[0];
  assert.ok(request.some(message => textOf(message) === 'Remember that beelink is the hub.'), 'its earlier conversation is in the request');
  assert.match(systemText(request), /<codemode>[^]*`tools\.sessions\(\)` to /, 'the code mode section says what its tools resolve to');
  // The preamble is a section rendered for each request: a changed one is sent as a later system message at the
  // first request after a restart, and is the one in effect from then on.
  const rules = request.filter(message => (message.role as string) === 'system')
    .map(message => (message as unknown as { sections?: Record<string, string | null> }).sections?.['bot-rules'])
    .filter(text => typeof text === 'string');
  assert.equal(rules.length, 2, 'the stored preamble, then the current one');
  assert.doesNotMatch(rules[0], /Code mode:/, 'stored before the preamble had its code mode rule');
  assert.match(rules[1], /^You are a pi-dish bot[^]*Code mode: the codemode tool/);
  const texts = bot.mirrorLines().filter(line => line.type === 'message').map(line => textOf(line.message));
  assert.deepEqual(texts.filter(text => text), ['Remember that beelink is the hub.', 'Saved (19 of 16384 bytes). Your instructions show it from the next window on.',
    'Noted: beelink is the hub.', 'Do you remember the hub?', 'Still here, and beelink is the hub.']);
});

test('a run, a script in it and input queued behind it keep a bot from restarting; a watched worker does not, and reports once after the restart', async t => {
  const worker = scriptedWorker();
  let finishWait: (text: string) => void = () => {};
  let waits = 0;
  const port: SessionsPort = async (args, signal) => {
    if (args[0] !== 'wait') return worker.port(args, signal);
    waits++;
    return new Promise<string>(resolve => { finishWait = text => resolve(settledJson(text)); });
  };
  const bot = await openTestBot(t, port);
  const idle = { running: false, queued: false };

  // A worker being watched: background work, which resumes after a restart.
  bot.respond(
    bot.faux.fauxAssistantMessage([bot.faux.fauxToolCall('spawn_worker', { name: 'clock', brief: 'sleep 75; date' })], { stopReason: 'toolUse' }),
    bot.faux.fauxAssistantMessage('Started clock.'),
  );
  await bot.runtime.prompt('What time is it after a sleep?', 'followUp');
  await until(() => said(bot, 'Started clock.') && !bot.runtime.busy && worker.polls() >= 1, 'the run ends and the watch polls');
  assert.deepEqual(await bot.runtime.activity(), idle, 'a watched worker does not block a restart');

  // A run in progress, and a message queued behind it.
  let answer: () => void = () => {};
  const answered = new Promise<void>(resolve => { answer = resolve; });
  bot.respond(
    async () => { await answered; return bot.faux.fauxAssistantMessage('Thinking done.'); },
    bot.faux.fauxAssistantMessage('And the follow-up.'),
  );
  await bot.runtime.prompt('Think about it.', 'followUp');
  await until(() => bot.runtime.busy, 'the run starts');
  assert.deepEqual(await bot.runtime.activity(), { running: true, queued: false });
  await bot.runtime.prompt('One more thing.', 'followUp');
  assert.deepEqual(await bot.runtime.activity(), { running: true, queued: true });
  answer();
  await until(() => said(bot, 'And the follow-up.') && !bot.runtime.busy, 'both are answered');
  assert.deepEqual(await bot.runtime.activity(), idle);

  // A code mode script is part of its run.
  bot.respond(script(bot, 'return (await tools.sessions({ action: "wait", ref: "ffff0000" })).text;'), bot.faux.fauxAssistantMessage('Waited.'));
  await bot.runtime.prompt('Wait for ffff0000.', 'followUp');
  await until(() => waits === 1, 'the script waits on its call');
  assert.equal((await bot.runtime.activity()).running, true, 'a script waiting on a call blocks a restart');
  finishWait('DONE');
  await until(() => said(bot, 'Waited.') && !bot.runtime.busy, 'the script and its run end');
  assert.deepEqual(await bot.runtime.activity(), idle);

  // Restarted while the worker is watched: the watch goes on and reports its answer once.
  await bot.reopen(() => worker.answer('Fri Nov 20 12:01:15 UTC 2026'));
  bot.respond(relay(bot));
  await until(() => reportsOf(bot).length === 1, 'the watch reports after the restart', 15_000);
  assert.equal(reportsOf(bot)[0], `[worker report] "clock" (${WORKER_ID}) finished.\n\nFri Nov 20 12:01:15 UTC 2026`);
  await until(() => bot.mirrorLines().some(line => line.type === 'message' && textOf(line.message).startsWith('Relayed:')), 'the report is answered');
  await severalPolls();
  assert.equal(reportsOf(bot).length, 1, 'once');
});

// The roster ------------------------------------------------------------------

test('a bot lists the roster: itself, its ancestors and its descendants with their fields, and nothing elsewhere in the tree', async t => {
  const registry = tempRegistry(t);
  const chief = newBot(registry, 'Chief');
  const fleet = newBot(registry, 'Fleet', chief.id);
  const backups = newBot(registry, 'Backups', fleet.id);
  newBot(registry, 'Personal', chief.id);
  newBot(registry, 'Other');
  const running = new Map<string, Harness>();
  const hub = hubOf(createBotHandlers(() => registry, botControl(running, [])));
  const bot = await openTestBot(t, noSessions, { row: () => registry.get(fleet.id)!, api: hub });
  running.set(fleet.id, bot);
  bot.respond(
    script(bot, 'const { bots } = await tools.bots({ action: "list" }); return { bots };'),
    toolCall(bot, 'bots', { action: 'show', bot: 'backups' }),
    bot.faux.fauxAssistantMessage('Three bots.'),
  );
  await bot.runtime.prompt('Who is on the roster?', 'followUp');
  await until(() => said(bot, 'Three bots.'), 'the run ends');
  const [listed, shown] = toolResults(bot);
  const { bots } = returned(listed) as { bots: Record<string, unknown>[] };
  assert.deepEqual(bots.map(row => [row.name, row.relation, row.parentName, row.running, row.lastTurnAt]), [
    ['Chief', 'ancestor', null, false, null],
    ['Fleet', 'self', 'Chief', true, '2026-11-20T10:00:00.000Z'],
    ['Backups', 'descendant', 'Fleet', false, null],
  ], 'Personal, a sibling, and Other, another family, are not on it');
  assert.deepEqual(bots[2], {
    id: backups.id, name: 'Backups', parentId: fleet.id, parentName: 'Fleet', relation: 'descendant', status: 'active',
    model: 'faux/faux-1', thinking: null, places: [], revision: 1, running: false, lastTurnAt: null,
  });
  assert.equal(shown.isError, false);
  assert.match(textOf(shown), /^Backups · not running · faux\/faux-1 · revision 1\nId: \S+\. Parent: Fleet\./);
  assert.match(textOf(shown), /\nIdentity:\nYou are Backups\.\n\nRevisions:\n1\. \S+ by user: created$/);
});

test('bot_update moves a descendant within its subtree and shows the move with its undo; outside it, a cycle and the nesting limit are refused', async t => {
  const registry = tempRegistry(t);
  const chief = newBot(registry, 'Chief');
  const fleet = newBot(registry, 'Fleet', chief.id);
  const hosts = newBot(registry, 'Hosts', fleet.id);
  const backups = newBot(registry, 'Backups', chief.id);
  const nightly = newBot(registry, 'Nightly', backups.id);
  newBot(registry, 'Tapes', nightly.id);
  newBot(registry, 'Personal');
  const hub = hubOf(createBotHandlers(() => registry, botControl(new Map(), [])));
  const bot = await openTestBot(t, noSessions, { row: () => registry.get(chief.id)!, api: hub });
  const update = (args: Record<string, string>) => toolCall(bot, 'bot_update', args);
  bot.respond(
    update({ bot: 'Hosts', parent: 'Backups' }),
    update({ bot: 'Personal', name: 'Mine' }),
    update({ bot: 'Backups', parent: 'Tapes' }),
    update({ bot: 'Fleet', parent: 'Tapes' }),
    update({ parent: 'Backups' }),
    bot.faux.fauxAssistantMessage('Moved Hosts.'),
  );
  await bot.runtime.prompt('Put Hosts under Backups', 'followUp');
  await until(() => said(bot, 'Moved Hosts.'), 'the run ends');
  const [moved, outside, cycle, deep, own] = toolResults(bot);
  assert.match(textOf(moved), /^Changed Hosts's entry \(revision 2\):\nparent: Fleet → Backups\nThe user sees the change and can undo it\.$/);
  assert.equal(registry.get(hosts.id)!.parentId, backups.id);
  assert.deepEqual(bot.mirrorLines().find(line => line.customType === 'bot-change')?.details, {
    botId: hosts.id, botName: 'Hosts', revision: 2, fields: ['parentId'], lines: ['parent: Fleet → Backups'],
  });
  for (const result of [outside, cycle, deep, own]) assert.equal(result.isError, true);
  assert.match(textOf(outside), /^There is no bot named "Personal" among the bots you can see/);
  assert.equal(textOf(cycle), 'Refused: Tapes is one of Backups\'s own sub-bots, so Backups cannot move under it.');
  assert.equal(textOf(deep), 'Refused: Tapes is 4 levels deep, so Fleet would reach level 5 under it, and bots nest at most 4 levels.');
  assert.match(textOf(own), /^Refused: you cannot change your own parent/);
  assert.deepEqual([registry.get(backups.id)!.parentId, registry.get(fleet.id)!.parentId], [chief.id, chief.id], 'a refused move changes nothing');
});

test('a bot retires a descendant and brings it back with bot_update, each a recorded change; the relay stops and starts and its sub-bot moves up and back', async t => {
  const registry = tempRegistry(t);
  const chief = newBot(registry, 'Chief');
  const backups = newBot(registry, 'Backups', chief.id);
  newBot(registry, 'Nightly', backups.id);
  const relays: string[] = [];
  const hub = hubOf(createBotHandlers(() => registry, botControl(new Map(), [],
    async row => { relays.push(`start ${row.name}`); }, async row => { relays.push(`stop ${row.name}`); })));
  const bot = await openTestBot(t, noSessions, { row: () => registry.get(chief.id)!, api: hub });
  bot.respond(
    toolCall(bot, 'bot_update', { bot: 'Backups', status: 'retired' }),
    toolCall(bot, 'bot_update', { bot: 'Backups', status: 'active' }),
    bot.faux.fauxAssistantMessage('Backups is back.'),
  );
  await bot.runtime.prompt('Retire Backups, then bring it back', 'followUp');
  await until(() => said(bot, 'Backups is back.'), 'the run ends');
  const [retired, back] = toolResults(bot);
  assert.equal(textOf(retired), 'Changed Backups\'s entry (revision 2):\nstatus: "active" → "retired"\nBackups is retired and stopped. Its sub-bots moved up: Nightly (now under Chief). The user sees the change and can undo it.');
  assert.equal(textOf(back), 'Changed Backups\'s entry (revision 3):\nstatus: "retired" → "active"\nBackups is back and starting. Its former sub-bots moved back: Nightly (now under Backups). The user sees the change and can undo it.');
  assert.deepEqual(relays, ['stop Backups', 'start Backups']);
  assert.deepEqual(registry.revisions(backups.id).slice(1).map(revision => [revision.actor, revision.fields, revision.after.status]),
    [[chief.id, ['status'], 'retired'], [chief.id, ['status'], 'active']]);
  assert.deepEqual(bot.mirrorLines().filter(line => line.customType === 'bot-change').map(line => (line.details as { revision: number }).revision), [2, 3]);
});

test('bot_create with fresh starts a child whose first request holds its own identity and none of its creator\u2019s conversation, on the model given', async t => {
  const registry = tempRegistry(t);
  const botsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-bots-dir-'));
  t.after(() => fs.rmSync(botsDir, { recursive: true, force: true }));
  const personal = registry.create({ name: 'Personal', identity: 'You are Personal, the contact for personal matters.', model: 'faux/faux-1' }, { actor: 'user' });
  let child: Harness | undefined;
  const hub: HubApi = (pathname, body) => routes(pathname, body);
  const routes = hubOf(createBotHandlers(() => registry, botControl(new Map(), [], async row => {
    child = await openTestBot(t, noSessions, { botsDir, row: () => registry.get(row.id)!, api: hub, responses: faux => [faux.fauxAssistantMessage('Ready.')] });
  })));
  const parent = await openTestBot(t, noSessions, { botsDir, row: () => registry.get(personal.id)!, api: hub });
  parent.respond(
    parent.faux.fauxAssistantMessage('Noted: Dr Molar.'),
    parent.faux.fauxAssistantMessage([parent.faux.fauxToolCall('bot_create', {
      name: 'Garden', purpose: 'Plan the vegetable beds.', identity: 'You are Garden, the contact for the garden.', fresh: true, model: 'faux/faux-2',
    })], { stopReason: 'toolUse' }),
    parent.faux.fauxAssistantMessage('Created Garden.'),
  );
  await parent.runtime.prompt('My dentist is Dr Molar', 'followUp');
  await until(() => said(parent, 'Noted: Dr Molar.'), 'the parent answers');
  await parent.runtime.prompt('Make a bot for the garden', 'followUp');
  await until(() => !!child && said(child, 'Ready.') && said(parent, 'Created Garden.'), 'the fresh bot answers its purpose');
  const garden = registry.list().find(row => row.name === 'Garden')!;
  assert.deepEqual([garden.parentId, garden.model], [personal.id, 'faux/faux-2']);
  assert.match(textOf(toolResults(parent).at(-1)), /^Created sub-bot "Garden" on faux\/faux-2\. It starts fresh, with its own identity and none of this conversation,/);

  const first = child!.requests[0];
  assert.match(systemText(first), /You are Garden, the contact for the garden\./);
  assert.doesNotMatch(systemText(first), /You are Personal/);
  const conversation = first.filter(message => (message.role as string) !== 'system');
  assert.equal(conversation.length, 1, 'its purpose is its whole conversation');
  assert.match(textOf(conversation[0]), /^\[pi-dish: you are "Garden", a new bot that Personal created just now as its sub-bot\. You start fresh/);
  assert.match(textOf(conversation[0]), /Your purpose, from Personal:\nPlan the vegetable beds\.$/);
  for (const parentText of ['Dr Molar', 'Make a bot for the garden']) assert.ok(!JSON.stringify(first).includes(parentText), `${parentText} stayed with Personal`);
  assert.deepEqual(child!.mirrorLines().filter(line => line.customType).map(line => line.customType), ['bot-purpose']);
  assert.ok(child!.mirrorLines().some(line => line.type === 'model_change' && line.modelId === 'faux-2'), 'it runs on the model given');
  assert.ok(!fs.existsSync(path.join(botsDir, garden.id, 'fork.json')), 'the start is read once');
});

// Knowledge index injection, dual scopes & 90% rescue rollover ----------------

function instructionsText(messages: Message[]): string {
  return messages
    .filter(message => (message.role as string) === 'system')
    .map(message => (message as unknown as { sections?: Record<string, string | null> }).sections?.instructions ?? '')
    .join('\n');
}

test('formatKnowledgeIndex and formatKnowledgeIndexes cap at 3072 bytes without cutting mid-line and split dual scopes fairly', () => {
  assert.equal(formatKnowledgeIndex(''), null);
  assert.equal(formatKnowledgeIndex('The knowledge base has no pages yet.\n'), '(no pages yet — write durable facts with kb_write)');

  const makeIndex = (prefix: string, count: number) =>
    '# Knowledge\n\nOne line per topic page.\n\n' +
    Array.from({ length: count }, (_, i) => `- [${prefix} ${i}](topics/${prefix.toLowerCase()}-${i}.md): Summary for ${prefix} topic ${i} with enough description to grow past 3 KB`).join('\n') +
    '\n';

  const bigShared = makeIndex('Shared', 50);
  const capped = formatKnowledgeIndex(bigShared)!;
  assert.ok(Buffer.byteLength(capped, 'utf8') <= KB_INDEX_MAX_BYTES);
  const lines = capped.split('\n');
  assert.match(lines.at(-1)!, /^…and \d+ more pages \(call kb_read with no page for the full index, or kb_search\)\.$/);
  for (const line of lines.slice(0, -1)) assert.match(line, /^- \[Shared \d+\]\(topics\/shared-\d+\.md\): /);

  const bigBot = makeIndex('Bot', 50);
  const dual = formatKnowledgeIndexes(bigShared, bigBot);
  assert.ok(dual.bot && dual.shared);
  const totalBytes = Buffer.byteLength(dual.bot, 'utf8') + Buffer.byteLength(dual.shared, 'utf8');
  assert.ok(totalBytes <= KB_INDEX_MAX_BYTES, `combined ${totalBytes} <= ${KB_INDEX_MAX_BYTES}`);
  assert.match(dual.bot.split('\n').at(-1)!, /^…and \d+ more pages \(call kb_read with scope "bot"/);
  assert.match(dual.shared.split('\n').at(-1)!, /^…and \d+ more pages \(call kb_read with no page/);

  const instructions = composeInstructions('You are Fleet.', '', [], dual);
  assert.match(instructions, /<knowledge-index scope="bot">\n- \[Bot 0\]/);
  assert.match(instructions, /<knowledge-index scope="shared">\n- \[Shared 0\]/);
});

test('<knowledge-index> injects both scopes capped at 3 KB, omits on 503, skips on reopen and non-fresh fork, and refreshes on rollover', async t => {
  const bigIndex = (prefix: string) => '# Knowledge\n\n' + Array.from(
    { length: 45 },
    (_, i) => `- [${prefix} ${i}](topics/${prefix.toLowerCase()}-${i}.md): Description of ${prefix} page number ${i} for truncation testing`,
  ).join('\n') + '\n';

  let sharedIndex = bigIndex('Shared');
  let botIndex = bigIndex('Bot');
  const indexFetches: string[] = [];
  const api: HubApi = async (pathname) => {
    if (pathname === '/api/knowledge/page') {
      indexFetches.push(pathname);
      return { path: 'index.md', scope: 'shared', revision: 'aaaaaaaaaaaa', text: sharedIndex };
    }
    if (pathname === `/api/knowledge/page?scope=bot&botId=${BOT.id}`) {
      indexFetches.push(pathname);
      return { path: `bots/${BOT.id}/index.md`, scope: 'bot', botId: BOT.id, revision: 'bbbbbbbbbbbb', text: botIndex };
    }
    throw new Error(`unexpected ${pathname}`);
  };

  const bot = await openTestBot(t, noSessions, { api });
  assert.equal(indexFetches.length, 2, 'initial open fetches shared and bot indexes');
  bot.respond(bot.faux.fauxAssistantMessage('Hi.'));
  await bot.runtime.prompt('Hello', 'followUp');
  await until(() => said(bot, 'Hi.'), 'first turn completes');

  const sys1 = systemText(bot.requests[0]);
  assert.match(sys1, /<knowledge-index scope=\\"bot\\">/);
  assert.match(sys1, /<knowledge-index scope=\\"shared\\">/);
  assert.match(sys1, /…and \d+ more pages/);

  // Reopening an existing durable.sqlite must make ZERO /api/knowledge/page calls and keep open instructions unchanged.
  indexFetches.length = 0;
  sharedIndex = '# Knowledge\n\n- [Brand New](topics/brand-new.md): Added after window 1 opened\n';
  botIndex = '# Fleet Knowledge\n\n- [Bot New](topics/bot-new.md): Added after window 1 opened\n';
  await bot.reopen();
  assert.deepEqual(indexFetches, [], 'reopening an existing durable.sqlite does not fetch KB index');
  bot.respond(
    bot.faux.fauxAssistantMessage('Still window 1.'),
    toolCall(bot, 'context_notes', { action: 'write', text: 'Carry over.' }),
    toolCall(bot, 'new_context', { summary: 'Done with window 1' }),
    bot.faux.fauxAssistantMessage('Now window 2.'),
  );
  await bot.runtime.prompt('Still in window 1?', 'followUp');
  await until(() => said(bot, 'Still window 1.'), 'reopened turn completes');
  assert.doesNotMatch(systemText(bot.requests[1]), /Brand New/, 'open window instructions remain frozen across restart');

  // Calling new_context fetches the updated shared + bot indexes for window 2.
  await bot.runtime.prompt('Roll over now', 'followUp');
  await until(() => said(bot, 'Now window 2.'), 'window 2 answers');
  assert.equal(indexFetches.length, 2, 'rollover fetches updated indexes');
  const sys2 = systemText(bot.requests.at(-1)!);
  assert.match(sys2, /Brand New/);
  assert.match(sys2, /Bot New/);

  // When KB is off (503), <knowledge-index> is omitted cleanly from instructions.
  const offBot = await openTestBot(t, noSessions, { api: async () => { throw new Error('The knowledge base is off (503)'); } });
  offBot.respond(offBot.faux.fauxAssistantMessage('No KB.'));
  await offBot.runtime.prompt('Hi', 'followUp');
  await until(() => said(offBot, 'No KB.'), 'off-KB bot answers');
  assert.doesNotMatch(instructionsText(offBot.requests[0]), /<knowledge-index/);

  // Non-fresh forked sub-bot makes ZERO /api/knowledge/page calls and keeps parent instructions byte-identical;
  // fresh sub-bot fetches and injects <knowledge-index>.
  const registry = tempRegistry(t);
  const botsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-bots-kb-fork-'));
  t.after(() => fs.rmSync(botsDir, { recursive: true, force: true }));
  const parentRow = registry.create({ name: 'Parent', identity: 'You are Parent.', model: 'faux/faux-1' }, { actor: 'user' });
  const kbCallsByBot: string[] = [];
  let forkedChild: Harness | undefined;
  let freshChild: Harness | undefined;
  const routes = hubOf(createBotHandlers(() => registry, botControl(new Map(), [], async row => {
    const childHarness = await openTestBot(t, noSessions, {
      botsDir, row: () => registry.get(row.id)!, api: combinedHub,
      responses: faux => [faux.fauxAssistantMessage(`${row.name} ready.`)],
    });
    if (row.name === 'Forked') forkedChild = childHarness;
    if (row.name === 'Fresh') freshChild = childHarness;
  })));
  const combinedHub: HubApi = async (pathname, body) => {
    if (pathname.startsWith('/api/knowledge/page')) {
      kbCallsByBot.push(pathname);
      if (pathname.includes('scope=bot')) {
        const id = new URL(pathname, 'http://hub').searchParams.get('botId')!;
        return { path: `bots/${id}/index.md`, scope: 'bot', botId: id, text: 'This bot has no knowledge base pages yet.\n', revision: null };
      }
      return { path: 'index.md', scope: 'shared', text: '# Knowledge\n\n- [Hub](topics/hub.md): Beelink hub\n', revision: '1234567890ab' };
    }
    return routes(pathname, body);
  };
  const parentBot = await openTestBot(t, noSessions, { botsDir, row: () => registry.get(parentRow.id)!, api: combinedHub });
  parentBot.respond(
    parentBot.faux.fauxAssistantMessage([parentBot.faux.fauxToolCall('bot_create', {
      name: 'Forked', purpose: 'Handle fork.', identity: 'You are Forked.',
    })], { stopReason: 'toolUse' }),
    parentBot.faux.fauxAssistantMessage('Created Forked.'),
    parentBot.faux.fauxAssistantMessage([parentBot.faux.fauxToolCall('bot_create', {
      name: 'Fresh', purpose: 'Handle fresh.', identity: 'You are Fresh.', fresh: true,
    })], { stopReason: 'toolUse' }),
    parentBot.faux.fauxAssistantMessage('Created Fresh.'),
  );
  kbCallsByBot.length = 0;
  await parentBot.runtime.prompt('Create a forked child', 'followUp');
  await until(() => !!forkedChild && said(forkedChild, 'Forked ready.') && said(parentBot, 'Created Forked.'), 'forked child answers');
  assert.deepEqual(kbCallsByBot, [], 'non-fresh forked sub-bot makes zero KB index fetches on open');
  assert.deepStrictEqual(forkedChild!.requests[0].slice(0, -1), parentBot.requests[0], 'forked sub-bot keeps parent prefix byte-identical');

  await parentBot.runtime.prompt('Create a fresh child', 'followUp');
  await until(() => !!freshChild && said(freshChild, 'Fresh ready.') && said(parentBot, 'Created Fresh.'), 'fresh child answers');
  assert.equal(kbCallsByBot.length, 2, 'fresh sub-bot fetches shared + bot indexes on open');
  assert.match(systemText(freshChild!.requests[0]), /<knowledge-index scope=\\"shared\\">[^]*Beelink hub/);
  assert.match(systemText(freshChild!.requests[0]), /<knowledge-index scope=\\"bot\\">/);
});

test('kb_read/kb_write/kb_search enforce required scope, expose revision to codemode, label scopes, and surface 409 conflicts and warnings', async t => {
  const posted: unknown[] = [];
  const api: HubApi = async (pathname, body) => {
    if (pathname === '/api/knowledge/page' || pathname.startsWith('/api/knowledge/page?scope=bot&')) throw new Error('off');
    if (pathname.startsWith('/api/knowledge/search')) {
      return {
        total: 3,
        results: [
          { path: 'topics/beelink.md', scope: 'shared', lines: [{ line: 3, text: 'Hub host.' }] },
          { path: `bots/${BOT.id}/topics/notes.md`, scope: 'bot', botId: BOT.id, botName: 'Fleet', lines: [{ line: 3, text: 'Own note.' }] },
          { path: 'bots/chief-1/topics/policy.md', scope: 'bot', botId: 'chief-1', botName: 'Chief', lines: [{ line: 3, text: 'Ancestor note.' }] },
        ],
      };
    }
    if (pathname.startsWith('/api/knowledge/page?')) {
      return { path: 'topics/beelink.md', scope: 'shared', revision: 'deadbeef1234', text: '# Beelink\n\nHub.\n' };
    }
    if (pathname === '/api/knowledge/pages') {
      posted.push(body);
      const b = body as Record<string, unknown>;
      if (b.revision === 'stale0000000') {
        throw new Error('Conflict: "topics/beelink.md" is at revision deadbeef1234, not "stale0000000".');
      }
      return {
        path: 'topics/beelink.md', scope: 'shared', created: false, revision: 'faceb00c9999',
        pageBytes: 17000, commit: 'abcdef', pushed: true,
        warning: 'topics/beelink.md is now 17000 bytes (over the 16384-byte guideline).',
      };
    }
    throw new Error(`unexpected ${pathname}`);
  };

  const bot = await openTestBot(t, noSessions, { api });
  bot.respond(
    // Missing scope refused before hitting hub, explaining bot vs shared.
    toolCall(bot, 'kb_write', { page: 'beelink', text: 'fact', source: 'cmd', summary: 'Beelink' }),
    // kb_search labels shared, own bot, and read-only ancestor bot.
    toolCall(bot, 'kb_search', { query: 'note' }),
    // kb_read returns revision in structuredOutput for codemode.
    script(bot, 'return await tools.kb_read({ page: "beelink" });'),
    // kb_write with stale revision surfaces 409 conflict as isError: true.
    toolCall(bot, 'kb_write', { page: 'beelink', scope: 'shared', mode: 'replace', text: '# Beelink\n\n(Source: x)', revision: 'stale0000000' }),
    // kb_write with current revision + droppedSources succeeds and prints Warning.
    toolCall(bot, 'kb_write', {
      page: 'beelink', scope: 'shared', mode: 'replace', text: '# Beelink\n\n(Source: x)',
      summary: 'Updated hub summary', revision: 'deadbeef1234', droppedSources: ['old source'],
    }),
    bot.faux.fauxAssistantMessage('All checked.'),
  );
  await bot.runtime.prompt('Exercise KB tools', 'followUp');
  await until(() => said(bot, 'All checked.'), 'KB tool run completes');

  const results = toolResults(bot);
  assert.equal(results[0].isError, true);
  assert.match(textOf(results[0]), /scope is required.*"bot".*"shared"/);

  assert.equal(textOf(results[1]), [
    '[shared] topics/beelink.md\n  3: Hub host.',
    `[bot] bots/${BOT.id}/topics/notes.md\n  3: Own note.`,
    '[bot: Chief, read-only] bots/chief-1/topics/policy.md\n  3: Ancestor note.',
  ].join('\n\n'));

  assert.deepEqual(returned(results[2]), {
    path: 'topics/beelink.md', scope: 'shared', revision: 'deadbeef1234', text: '# Beelink\n\nHub.\n',
  });

  assert.equal(results[3].isError, true);
  assert.match(textOf(results[3]), /Conflict: "topics\/beelink\.md" is at revision deadbeef1234/);

  assert.equal(results[4].isError, false);
  assert.match(textOf(results[4]), /Saved: topics\/beelink\.md \(revision faceb00c9999\)\. Warning: topics\/beelink\.md is now 17000 bytes/);
  assert.deepEqual(posted[1], {
    page: 'beelink', scope: 'shared', botId: BOT.id, botName: 'Fleet', mode: 'replace',
    text: '# Beelink\n\n(Source: x)', author: 'Fleet',
    summary: 'Updated hub summary', revision: 'deadbeef1234', droppedSources: ['old source'],
  });
});

test('at 90%-96% with an unsaved notebook, pi-dish grants one durable rescue turn; saving and calling new_context rolls over cleanly', async t => {
  // fauxProvider estimates tokens as ceil(chars / 4); with contextWindow = 100_000 and ~8k system tokens,
  // a ~340k-char prompt lands cleanly at ~93% (>= 90% FORCED_RATIO and < 97% HARD_FORCED_RATIO).
  const bot = await openTestBot(t, noSessions, { contextWindow: 100_000 });
  bot.respond(
    bot.faux.fauxAssistantMessage('Finished the task.'),
    // Rescue turn arrives: bot saves notebook and calls new_context.
    bot.faux.fauxAssistantMessage([bot.faux.fauxToolCall('context_notes', { action: 'write', text: 'Rescued facts.' })], { stopReason: 'toolUse' }),
    bot.faux.fauxAssistantMessage([bot.faux.fauxToolCall('new_context', { summary: 'Rescued before limit' })], { stopReason: 'toolUse' }),
    bot.faux.fauxAssistantMessage('Rolled over cleanly.'),
  );
  await bot.runtime.prompt(`Do some heavy work ${'w'.repeat(340_000)}`, 'followUp');
  await until(() => said(bot, 'Rolled over cleanly.'), 'rescue turn completes rollover');

  const limits = customs(bot, 'bot-context-limit');
  assert.equal(limits.length, 1);
  assert.match(limits[0], /^\[pi-dish: this context window is 9\d% full and your notebook has not been saved in this window\./);

  const marker = bot.mirrorLines().find(line => line.customType === 'bot-context-window');
  assert.ok(marker, 'window rolled over');
  assert.match(textOf(marker), /1\. Rescued before limit/);
  assert.doesNotMatch(textOf(marker), /WARNING:/, 'no unsaved warning when rescue succeeded');
  assert.match(textOf(marker), /Prior request \(context only\): Do some heavy work /, 'bot.limit rescue labels prior request as context only');
  assert.match(textOf(marker), /already handled.*do NOT repeat it/i, 'bot.limit rescue instructs not to repeat prior request');
  assert.doesNotMatch(textOf(marker), /carry on with whatever else it asks/, 'bot.limit rescue does not tell bot to carry on with already-handled request');
  assert.match(instructionsText(bot.requests.at(-1)!), /Rescued facts\./);

  // Ordinary mid-request new_context keeps the continuation wording so the bot finishes what the user asked.
  const midBot = await openTestBot(t, noSessions, { contextWindow: 100_000 });
  midBot.respond(
    midBot.faux.fauxAssistantMessage([midBot.faux.fauxToolCall('context_notes', { action: 'write', text: 'Mid-request notes.' })], { stopReason: 'toolUse' }),
    midBot.faux.fauxAssistantMessage([midBot.faux.fauxToolCall('new_context', { summary: 'Fresh window mid-request' })], { stopReason: 'toolUse' }),
    midBot.faux.fauxAssistantMessage('Finished in window 2.'),
  );
  await midBot.runtime.prompt('Roll over and then summarize status', 'followUp');
  await until(() => said(midBot, 'Finished in window 2.'), 'mid-request rollover completes');
  const midMarker = midBot.mirrorLines().find(line => line.customType === 'bot-context-window');
  assert.ok(midMarker, 'ordinary new_context rolled over');
  assert.match(textOf(midMarker), /Latest request: Roll over and then summarize status/);
  assert.match(textOf(midMarker), /carry on with whatever else it asks/);
  assert.doesNotMatch(textOf(midMarker), /Prior request \(context only\):/);
});

test('ignoring the 90% rescue turn force-closes after one turn with an unsaved-notebook WARNING, and >=97% skips the rescue turn', async t => {
  // Case 1: ~93% unsaved, bot ignores rescue turn -> force-closes after that one turn with WARNING.
  const ignoringBot = await openTestBot(t, noSessions, { contextWindow: 100_000 });
  ignoringBot.respond(
    ignoringBot.faux.fauxAssistantMessage('First answer.'),
    ignoringBot.faux.fauxAssistantMessage('I ignored the rescue.'),
  );
  await ignoringBot.runtime.prompt(`Heavy work ${'w'.repeat(340_000)}`, 'followUp');
  await until(() => ignoringBot.mirrorLines().some(line => line.customType === 'bot-context-window'), 'forced rollover after ignored rescue');
  assert.equal(customs(ignoringBot, 'bot-context-limit').length, 1, 'at most one rescue turn per window');
  const ignoredMarker = ignoringBot.mirrorLines().find(line => line.customType === 'bot-context-window');
  assert.match(textOf(ignoredMarker), /WARNING: Window 1 was closed at the context limit without saving your notebook in that window\./);
  assert.match(textOf(ignoredMarker), /history read or search on window 1/);
  assert.match(textOf(ignoredMarker), /Latest request: Heavy work /);
  assert.doesNotMatch(textOf(ignoredMarker), /Latest request: \[pi-dish: this context window is/);
  assert.doesNotMatch(textOf(ignoredMarker), /limit: \[pi-dish: this context window is/);

  // Case 2: ~98% (>= HARD_FORCED_RATIO) unsaved -> skips rescue turn, force-closes immediately with WARNING.
  const hardBot = await openTestBot(t, noSessions, { contextWindow: 100_000 });
  hardBot.respond(
    hardBot.faux.fauxAssistantMessage('Spiked past 97%.'),
  );
  await hardBot.runtime.prompt(`Huge spike ${'w'.repeat(380_000)}`, 'followUp');
  await until(() => hardBot.mirrorLines().some(line => line.customType === 'bot-context-window'), 'immediate forced rollover at >=97%');
  assert.equal(customs(hardBot, 'bot-context-limit').length, 0, 'skips rescue turn at >=97%');
  const hardMarker = hardBot.mirrorLines().find(line => line.customType === 'bot-context-window');
  assert.match(textOf(hardMarker), /WARNING: Window 1 was closed at the context limit without saving your notebook in that window\./);
});

test('a run that fails at the context limit keeps its window, so /retry runs on the unanswered request; a prompt instead closes it first', async t => {
  // A tool round lands at ~93%, then the model fails: the window stays open over the unanswered request.
  const bot = await openTestBot(t, noSessions, { contextWindow: 100_000 });
  bot.respond(
    toolCall(bot, 'context_notes', { action: 'read' }),
    bot.faux.fauxAssistantMessage('', { stopReason: 'error', errorMessage: 'provider down' }),
    bot.faux.fauxAssistantMessage('Heavy work done.'),
  );
  await bot.runtime.prompt(`Heavy work ${'w'.repeat(340_000)}`, 'followUp');
  await until(() => runFailures(bot).length === 1 && !bot.runtime.busy, 'the run fails');
  await untilSettled(bot, 'nothing more runs');
  assert.ok((bot.runtime.contextUsage()?.percent ?? 0) >= 90, 'the window is at the limit');
  assert.ok(!bot.mirrorLines().some(line => line.customType === 'bot-context-window'), 'no window closed over the unanswered request');
  await bot.runtime.retry();
  await until(() => said(bot, 'Heavy work done.') && !bot.runtime.busy, 'the retry answers it');
  assert.match(textOf(bot.requests[2].filter(message => message.role === 'user').at(0)), /^Heavy work w/, 'the retry ran on the request itself');
  assert.ok(bot.requests[2].some(message => message.role === 'toolResult'), 'with the failed run\u2019s tool round, not a handoff');

  // Failed again at the limit, the user writes instead of retrying: the window closes first, with no rescue turn.
  const moved = await openTestBot(t, noSessions, { contextWindow: 100_000 });
  moved.respond(
    toolCall(moved, 'context_notes', { action: 'read' }),
    moved.faux.fauxAssistantMessage('', { stopReason: 'error', errorMessage: 'provider down' }),
    moved.faux.fauxAssistantMessage('Fresh start.'),
  );
  await moved.runtime.prompt(`Heavy work ${'w'.repeat(340_000)}`, 'followUp');
  await until(() => runFailures(moved).length === 1 && !moved.runtime.busy, 'the run fails');
  await moved.runtime.prompt('Something else', 'followUp');
  await until(() => said(moved, 'Fresh start.'), 'the new prompt is answered');
  assert.ok(moved.mirrorLines().some(line => line.customType === 'bot-context-window'), 'the window closed before the prompt');
  assert.equal(customs(moved, 'bot-context-limit').length, 0, 'no rescue turn ahead of the unanswered request');
});

/** A clock and timer a test moves by hand: `advance` runs each timer that falls due. */
function fakeClock() {
  let now = Date.now();
  let next = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  return {
    clock: {
      now: () => now,
      setTimeout(run: () => void, ms: number) { timers.set(++next, { at: now + ms, run }); return next; },
      clearTimeout(handle: unknown) { timers.delete(handle as number); },
    },
    pending: () => [...timers.values()].map(timer => timer.at),
    advance(ms: number) {
      now += ms;
      for (const [handle, timer] of [...timers]) {
        if (timer.at > now) continue;
        timers.delete(handle);
        timer.run();
      }
    },
  };
}

const MINUTE = 60_000;
/** faux answers with a 1h fixed cache, as Claude Code's subscription route does; the floor is half of a 30k window. */
function idlePorts(clock: ReturnType<typeof fakeClock>, records: IdleRolloverRecord[], settings: Record<string, unknown> = {},
  retention = { retentionMs: 60 * MINUTE, retention: '1h' }, nextRoutineAt: number | null = null): IdleRolloverPorts {
  return {
    settings: () => settings,
    cacheRetention: () => ({ revision: 'faux', rules: [{ provider: 'faux', model: '', basis: 'fixed', ...retention }] }),
    nextRoutineAt: () => nextRoutineAt,
    record: entry => records.push(entry),
    clock: clock.clock,
  };
}

/** Decisions after start: the plan at start races the first prompt, so tests that count decisions leave it out. */
const decided = (records: IdleRolloverRecord[], event: string, outcome: string) =>
  records.filter(entry => entry.source !== 'start' && entry.event === event && entry.outcome === outcome);
/** About 60% of a 30k window: over the floor, under the early trigger. */
const MID_WINDOW = `Remember that tycho runs the backups. ${'w'.repeat(40_000)}`;

/**
 * A bot past the floor on a 1h cache with its timer armed; `row` may be a mutable registry row. The last request is a
 * short one, so the next window's handoff (which repeats it) stays under the floor.
 */
async function armedBot(t: test.TestContext, options: { row?: () => BotRow; sessions?: SessionsPort; settings?: Record<string, unknown>;
  retention?: { retentionMs: number; retention: string } } = {}) {
  const time = fakeClock();
  const records: IdleRolloverRecord[] = [];
  const bot = await openTestBot(t, options.sessions ?? noSessions, {
    contextWindow: 30_000, row: options.row, idleRollover: idlePorts(time, records, options.settings, options.retention),
  });
  bot.respond(bot.faux.fauxAssistantMessage('Noted.'), bot.faux.fauxAssistantMessage('Good.'));
  await bot.runtime.prompt(MID_WINDOW, 'followUp');
  await until(() => decided(records, 'plan', 'armed').length === 1, 'armed');
  await bot.runtime.prompt('That is all for now.', 'followUp');
  await until(() => decided(records, 'plan', 'armed').length === 2, 'armed after the last turn');
  return { bot, time, records };
}

const requestHas = (messages: Message[], text: string) => messages.some(message => textOf(message).includes(text));
/** The draft's request goes to a fork; every other request is the live conversation's. */
const DRAFT_MARK = 'opening a fresh window';
const liveRequests = (bot: Harness) => bot.requests.filter(request => !requestHas(request, DRAFT_MARK));
const DRAFT = 'Summary: Backups on tycho\n<<<NOTEBOOK\ntycho runs the backups.\nNOTEBOOK>>>';

/** Waits until the bot has no run and nothing queued: drafts in forks count as runs. */
async function untilSettled(bot: Harness, message: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const { running, queued } = await bot.runtime.activity();
    if (!running && !queued) return;
    if (Date.now() > deadline) throw new Error(`timed out: ${message}`);
    await new Promise(resolve => setImmediate(resolve));
  }
}

/** A response that waits until the test opens it: a draft kept in flight. */
function held(step: () => Step) {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => { open = resolve; });
  let started = false;
  const response: Step = async (...args) => {
    started = true;
    await opened;
    const value = step();
    return typeof value === 'function' ? value(...args) : value;
  };
  return { response, open, started: () => started };
}

test('idle rollover: 6 min before a 1h cache expires, a fork drafts the notebook and the new window opens in one commit', async t => {
  const spawned: string[][] = [];
  const sessions: SessionsPort = async (args) => { spawned.push(args); throw new Error('no sessions here'); };
  const { bot, time, records } = await armedBot(t, { sessions });
  const armed = decided(records, 'plan', 'armed').at(-1)!;
  assert.equal(armed.trigger, 'expiry');
  assert.equal(armed.retention, '1h');
  assert.ok(Number(armed.percent) >= 50 && Number(armed.percent) < 75, `window at ${armed.percent}%`);
  assert.equal(Date.parse(String(armed.dueAt)), Date.parse(String(armed.expiresAt)) - 6 * MINUTE, 'due 6 min before expiry');
  assert.deepEqual(time.pending(), [Date.parse(String(armed.dueAt))]);

  // The draft tries a tool first: it is blocked, and the draft answers.
  bot.respond(toolCall(bot, 'spawn_worker', { name: 'x', brief: 'do something' }), bot.faux.fauxAssistantMessage(DRAFT));
  time.advance(53 * MINUTE);
  assert.ok(!bot.requests.some(request => requestHas(request, DRAFT_MARK)), 'nothing before the due time');
  time.advance(MINUTE + 1_000);
  await until(() => decided(records, 'result', 'rolled-over').length === 1, 'the window is rolled over');
  assert.deepEqual(spawned, [], 'no tool ran in the draft');

  const drafts = bot.requests.filter(request => requestHas(request, DRAFT_MARK));
  assert.ok(requestHas(drafts[0], 'Remember that tycho runs the backups.'), 'the draft reads the whole window');
  // Anthropic's prompt cache is keyed by the request prefix, not a session: the fork's first request is the live
  // conversation's last request, byte for byte (system, instructions, every message), then its answer and the draft
  // request. (faux keys its simulated cache by provider session, which a fork does not share, so it reports no read.)
  const lastLive = liveRequests(bot).filter(request => bot.requests.indexOf(request) < bot.requests.indexOf(drafts[0])).at(-1)!;
  assert.deepEqual(drafts[0].slice(0, -2), lastLive, 'the same prefix');
  assert.equal(textOf(drafts[0].at(-2)), 'Good.', 'then the last answer');
  assert.match(textOf(drafts[0].at(-1)), /^\[pi-dish: this context window is/);
  const marker = bot.mirrorLines().find(line => line.customType === 'bot-context-window');
  const details = marker?.details as Record<string, unknown>;
  assert.deepEqual({ idle: details.idleRollover, expiresAt: details.expiresAt }, { idle: true, expiresAt: Date.parse(String(armed.expiresAt)) });
  const handoff = textOf(marker);
  assert.match(handoff, /1\. Backups on tycho/);
  assert.match(handoff, /Latest request: That is all for now\./);
  assert.match(handoff, /While you were idle, pi-dish opened this window before the prompt cache expired/);
  assert.ok(!bot.mirrorLines().some(line => JSON.stringify(line).includes(DRAFT_MARK)), 'the draft never reaches the transcript');
  assert.deepEqual(records.filter(entry => entry.source !== 'start').map(entry => `${String(entry.event)}:${String(entry.outcome)}`),
    ['plan:armed', 'plan:armed', 'fire:triggered', 'result:rolled-over']);

  // The next message starts the small window: the handoff and the message, the drafted notebook in the instructions.
  bot.respond(bot.faux.fauxAssistantMessage('Hello again.'));
  await bot.runtime.prompt('Back again', 'followUp');
  await until(() => said(bot, 'Hello again.'), 'answered');
  const next = liveRequests(bot).at(-1)!;
  assert.deepEqual(next.filter(message => message.role !== 'system').map(message => message.role), ['user', 'user']);
  assert.match(textOf(next.find(message => message.role === 'user')), /^\[Context window 2\./);
  assert.match(instructionsText(next), /tycho runs the backups\./);
  await until(() => records.some(entry => entry.event === 'return'), 'the return is logged');
  const back = records.find(entry => entry.event === 'return')!;
  assert.deepEqual([back.input, back.beforeExpiry, back.key], ['pi.user', true, `${String(decided(records, 'result', 'rolled-over')[0].head)}:return`]);
});

test('idle rollover: a draft that is not a notebook changes nothing, and the window gets one attempt', async t => {
  const { bot, time, records } = await armedBot(t);
  bot.respond(bot.faux.fauxAssistantMessage('I will keep this window.'));
  time.advance(55 * MINUTE);
  await until(() => decided(records, 'result', 'not-rolled-over').length === 1, 'the draft is refused');
  assert.match(String(decided(records, 'result', 'not-rolled-over')[0].reason), /not in the Summary/);
  assert.ok(!bot.mirrorLines().some(line => line.customType === 'bot-context-window'));

  bot.respond(bot.faux.fauxAssistantMessage('Sure.'));
  await bot.runtime.prompt('One more thing', 'followUp');
  await until(() => decided(records, 'plan', 'skipped').length === 1, 'planned after the next turn');
  assert.equal(decided(records, 'plan', 'skipped')[0].reason, 'already tried in this window');
  assert.ok(!liveRequests(bot).some(request => requestHas(request, 'I will keep this window.')), 'the declined draft is not in the live context');
  assert.deepEqual(time.pending(), []);
});

test('idle rollover: records hidden draft usage in mirror and draftInput totals in idle-rollover.jsonl for rolled-over and declined drafts', async t => {
  // 1) Rolled-over draft (two assistant calls in fork: blocked tool call + notebook answer)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-rollover-draft-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const logFile = path.join(dir, IDLE_ROLLOVER_LOG);
  const time1 = fakeClock();
  const records1: IdleRolloverRecord[] = [];
  const ports1: IdleRolloverPorts = {
    ...idlePorts(time1, records1),
    record: entry => { records1.push(entry); appendDecisionLog(logFile, entry); },
  };
  const bot1 = await openTestBot(t, noSessions, { contextWindow: 30_000, idleRollover: ports1 });
  bot1.respond(bot1.faux.fauxAssistantMessage('Noted.'), bot1.faux.fauxAssistantMessage('Good.'));
  await bot1.runtime.prompt(MID_WINDOW, 'followUp');
  await until(() => decided(records1, 'plan', 'armed').length === 1, 'armed 1');
  await bot1.runtime.prompt('That is all for now.', 'followUp');
  await until(() => decided(records1, 'plan', 'armed').length === 2, 'armed 2');
  const liveMsgCount = readSessionMessages(bot1.mirrorPath).length;

  bot1.respond(toolCall(bot1, 'spawn_worker', { name: 'x', brief: 'blocked' }), bot1.faux.fauxAssistantMessage(DRAFT));
  time1.advance(55 * MINUTE);
  await until(() => decided(records1, 'result', 'rolled-over').length === 1, 'rolled over with draft usage');

  const rolledDraftEntries = bot1.mirrorLines().filter(line => line.type === 'custom' && line.customType === 'pi-dish-rollover-draft');
  assert.equal(rolledDraftEntries.length, 2, 'each fork assistant call records a hidden draft entry');
  let expectedInput1 = 0, expectedOutput1 = 0, expectedCacheRead1 = 0, expectedCacheWrite1 = 0;
  for (const entry of rolledDraftEntries) {
    assert.match(String(entry.id), /^draft-/, 'draft entry id avoids bot- prefix');
    const data = entry.data as Record<string, unknown>;
    assert.equal(data.outcome, 'rolled-over');
    const usage = data.usage as Record<string, unknown>;
    const promptTokens = Number(usage.input || 0) + Number(usage.cacheRead || 0) + Number(usage.cacheWrite || 0);
    assert.ok(promptTokens > 0, 'draft entry records positive prompt tokens');
    expectedInput1 += Number(usage.input || 0);
    expectedOutput1 += Number(usage.output || 0);
    expectedCacheRead1 += Number(usage.cacheRead || 0);
    expectedCacheWrite1 += Number(usage.cacheWrite || 0);
  }
  const logLines1 = fs.readFileSync(logFile, 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>);
  const rolledLog = logLines1.find(l => l.event === 'result' && l.outcome === 'rolled-over')!;
  assert.ok(rolledLog, 'idle-rollover.jsonl contains rolled-over result');
  assert.strictEqual(typeof rolledLog.draftInput, 'number');
  assert.equal(rolledLog.draftInput, expectedInput1, 'idle-rollover.jsonl draftInput matches hidden draft entries');
  assert.equal(rolledLog.draftOutput, expectedOutput1, 'idle-rollover.jsonl draftOutput matches hidden draft entries');
  assert.equal(rolledLog.draftCacheRead, expectedCacheRead1, 'idle-rollover.jsonl draftCacheRead matches hidden draft entries');
  assert.equal(rolledLog.draftCacheWrite, expectedCacheWrite1, 'idle-rollover.jsonl draftCacheWrite matches hidden draft entries');
  assert.ok(expectedCacheWrite1 > 0 && expectedCacheRead1 > 0 && expectedOutput1 > 0, 'rolled-over fork usage is non-zero');
  // Hidden draft entries must not inflate visible transcript messages beyond the handoff reset.
  assert.ok(readSessionMessages(bot1.mirrorPath).length <= liveMsgCount + 2);

  // 2) Declined draft (not-rolled-over) still records hidden draft usage and draft totals in idle-rollover.jsonl
  const logFile2 = path.join(dir, 'declined-idle-rollover.jsonl');
  const time2 = fakeClock();
  const records2: IdleRolloverRecord[] = [];
  const ports2: IdleRolloverPorts = {
    ...idlePorts(time2, records2),
    record: entry => { records2.push(entry); appendDecisionLog(logFile2, entry); },
  };
  const bot2 = await openTestBot(t, noSessions, { contextWindow: 30_000, idleRollover: ports2 });
  bot2.respond(bot2.faux.fauxAssistantMessage('Noted.'), bot2.faux.fauxAssistantMessage('Good.'));
  await bot2.runtime.prompt(MID_WINDOW, 'followUp');
  await until(() => decided(records2, 'plan', 'armed').length === 1, 'declined armed 1');
  await bot2.runtime.prompt('That is all for now.', 'followUp');
  await until(() => decided(records2, 'plan', 'armed').length === 2, 'declined armed 2');

  bot2.respond(bot2.faux.fauxAssistantMessage('I will keep this window.'));
  time2.advance(55 * MINUTE);
  await until(() => decided(records2, 'result', 'not-rolled-over').length === 1, 'declined draft settles');

  const declinedDraftEntries = bot2.mirrorLines().filter(line => line.type === 'custom' && line.customType === 'pi-dish-rollover-draft');
  assert.equal(declinedDraftEntries.length, 1, 'declined draft records only the fork assistant call, not pre-fork history');
  const declinedData = declinedDraftEntries[0].data as Record<string, unknown>;
  assert.equal(declinedData.outcome, 'not-rolled-over');
  const declinedUsage = declinedData.usage as Record<string, unknown>;
  const logLines2 = fs.readFileSync(logFile2, 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>);
  const declinedLog = logLines2.find(l => l.event === 'result' && l.outcome === 'not-rolled-over')!;
  assert.ok(declinedLog, 'idle-rollover.jsonl contains not-rolled-over result');
  assert.strictEqual(typeof declinedLog.draftInput, 'number');
  assert.equal(declinedLog.draftInput, Number(declinedUsage.input || 0), 'declined draftInput matches hidden draft entry');
  assert.equal(declinedLog.draftOutput, Number(declinedUsage.output || 0), 'declined draftOutput matches hidden draft entry');
  assert.equal(declinedLog.draftCacheWrite, Number(declinedUsage.cacheWrite || 0), 'declined draftCacheWrite matches hidden draft entry');
  assert.ok(Number(declinedLog.draftCacheWrite) > 0 && Number(declinedLog.draftOutput) > 0, 'declined draft usage is non-zero');
});

test('idle rollover: off per bot, a 5m cache, a small window or a routine due arm nothing; input before the due time cancels the timer', async t => {
  const cases: [string, Partial<{ settings: Record<string, unknown>; retention: { retentionMs: number; retention: string }; routine: boolean; prompt: string }>, RegExp][] = [
    ['off for this bot', { settings: { botIdleRollover: { bots: { Fleet: { enabled: false } } } } }, /^turned off in settings$/],
    ['5m cache', { retention: { retentionMs: 5 * MINUTE, retention: '5m' } }, /the 5m cache is shorter than 30 min/],
    ['small window', { prompt: 'Hi' }, /k tokens is under the 15k floor/],
    ['routine due', { routine: true }, /^a routine runs at .* before the cache expires$/],
  ];
  for (const [name, options, reason] of cases) {
    const time = fakeClock();
    const records: IdleRolloverRecord[] = [];
    const bot = await openTestBot(t, noSessions, { contextWindow: 30_000, idleRollover: idlePorts(time, records, options.settings,
      options.retention, options.routine ? time.clock.now() + 30 * MINUTE : null) });
    bot.respond(bot.faux.fauxAssistantMessage('Noted.'));
    await bot.runtime.prompt(options.prompt ?? MID_WINDOW, 'followUp');
    await until(() => decided(records, 'plan', 'skipped').length === 1, `${name}: planned`);
    assert.match(String(decided(records, 'plan', 'skipped')[0].reason), reason, name);
    assert.deepEqual(time.pending(), [], `${name}: no timer`);
  }

  const time = fakeClock();
  const records: IdleRolloverRecord[] = [];
  const bot = await openTestBot(t, noSessions, { contextWindow: 30_000, idleRollover: idlePorts(time, records) });
  bot.respond(bot.faux.fauxAssistantMessage('Noted.'), bot.faux.fauxAssistantMessage('Answered.'));
  await bot.runtime.prompt(MID_WINDOW, 'followUp');
  await until(() => decided(records, 'plan', 'armed').length === 1, 'armed');
  time.advance(20 * MINUTE);
  await bot.runtime.prompt('A question', 'followUp');
  await until(() => decided(records, 'plan', 'armed').length === 2, 'the next run end arms again');
  assert.equal(time.pending().length, 1, 'the first timer was cleared');
  assert.ok(!bot.requests.some(request => requestHas(request, DRAFT_MARK)));
});

// Regressions from the reviews: each reproduces the reviewer's scenario.

test('idle rollover regression: input that enters the relay after the plan, before the draft starts, wins', async t => {
  const { bot, time, records } = await armedBot(t);
  bot.respond(bot.faux.fauxAssistantMessage('Answered the question.'), bot.faux.fauxAssistantMessage(DRAFT));
  // The timer fires and plans synchronously up to its first read; the prompt enters before the draft's commit.
  time.advance(55 * MINUTE);
  await bot.runtime.prompt('A real question', 'steer');
  await until(() => said(bot, 'Answered the question.'), 'the question is answered');
  await until(() => records.some(entry => entry.event === 'fire'), 'the fire is logged');
  const fire = records.find(entry => entry.event === 'fire')!;
  const settled = fire.outcome === 'triggered' ? decided(records, 'result', 'not-rolled-over')[0]?.reason : fire.reason;
  assert.match(String(settled), /^(input arrived first|input arrived during the draft|a turn is running|the transcript changed since the plan|a run started or a newer plan replaced this one)$/);
  // The clock runs 55 min ahead of the answers' timestamps, so a later plan may roll over: only after the question.
  const lines = bot.mirrorLines();
  const marker = lines.findIndex(line => line.customType === 'bot-context-window');
  const answered = lines.findIndex(line => line.type === 'message' && textOf(line.message) === 'Answered the question.');
  assert.ok(marker === -1 || marker > answered, 'no window opened over the question');
  assert.ok(!requestHas(liveRequests(bot).find(request => requestHas(request, 'A real question'))!, '[Context window 2'));
});

test('idle rollover regression 1: ending a draft never withdraws input: a steer and a room message sent during it both run', async t => {
  const { bot, time, records } = await armedBot(t);
  const draft = held(() => bot.faux.fauxAssistantMessage(DRAFT));
  const echo: Step = context => bot.faux.fauxAssistantMessage(`echo: ${textOf(context.messages.filter(message => message.role === 'user').at(-1))}`);
  bot.respond(draft.response, echo, echo, echo);
  time.advance(55 * MINUTE);
  await until(draft.started, 'the draft is in flight');
  await bot.runtime.deliver({ kind: 'room', requestId: 'room:1', text: '[room] Ops to Fleet: the disk on tycho is full.', data: { messageId: 1, hop: 1 } });
  await bot.runtime.prompt('Urgent question', 'steer');
  draft.open();
  await until(() => liveRequests(bot).some(request => requestHas(request, 'Urgent question')) && liveRequests(bot).some(request => requestHas(request, 'the disk on tycho is full')), 'both reach the model');
  await untilSettled(bot, 'nothing is left running or queued');
  assert.equal(decided(records, 'result', 'not-rolled-over')[0]?.reason, 'input arrived during the draft');
  assert.ok(!bot.mirrorLines().some(line => line.customType === 'bot-context-window'), 'the voided draft opens no window');
  assert.ok(!bot.requests.filter(request => requestHas(request, DRAFT_MARK)).some(request => requestHas(request, 'Urgent question')), 'the draft never sees live input');
  assert.ok(!instructionsText(liveRequests(bot).at(-1)!).includes('tycho runs the backups.'), 'the instructions keep the old notebook');
});

test('idle rollover regression 2: a failed draft, a restart during one and a declined one leave the live conversation untouched', async t => {
  // A provider error: nothing in the live conversation, nothing queued.
  const failed = await armedBot(t);
  failed.bot.respond(failed.bot.faux.fauxAssistantMessage('', { stopReason: 'error', errorMessage: 'provider down' }));
  failed.time.advance(55 * MINUTE);
  await until(() => decided(failed.records, 'result', 'not-rolled-over').length === 1, 'the failed draft settles');
  assert.match(String(decided(failed.records, 'result', 'not-rolled-over')[0].reason), /^the draft ended unanswered/);
  assert.deepEqual(await failed.bot.runtime.activity(), { running: false, queued: false });
  failed.bot.respond(failed.bot.faux.fauxAssistantMessage('Still here.'));
  await failed.bot.runtime.prompt('Hello?', 'followUp');
  await until(() => said(failed.bot, 'Still here.'), 'the next message runs');
  assert.ok(!requestHas(liveRequests(failed.bot).at(-1)!, 'pi-dish: this context window'), 'no rollover instruction in the live context');

  // A restart while the draft is in flight: the new relay abandons it; nothing is left running or queued.
  const restarted = await armedBot(t);
  const draft = held(() => restarted.bot.faux.fauxAssistantMessage(DRAFT));
  restarted.bot.respond(draft.response);
  restarted.time.advance(55 * MINUTE);
  await until(draft.started, 'the draft is in flight');
  const closing = restarted.bot.reopen();
  draft.open();
  await closing;
  await until(() => restarted.records.some(entry => entry.event === 'result' && entry.recovered === true), 'the new relay settles the draft');
  assert.equal(restarted.records.find(entry => entry.event === 'result')?.reason, 'the relay restarted during the draft');
  assert.deepEqual(await restarted.bot.runtime.activity(), { running: false, queued: false });
  assert.ok(!restarted.bot.mirrorLines().some(line => line.customType === 'bot-context-window'));
  restarted.bot.respond(restarted.bot.faux.fauxAssistantMessage('Back.'));
  await restarted.bot.runtime.prompt('After the restart', 'followUp');
  await until(() => said(restarted.bot, 'Back.'), 'answered');
  assert.ok(!requestHas(liveRequests(restarted.bot).at(-1)!, 'pi-dish: this context window'));
});

test('idle rollover regression: a fork.submit() failure clears draft, settles idleAttempt, and does not block later planning', async t => {
  const durable = await import('@earendil-works/pi-durable');
  const originalOpen = durable.Harness.open;
  t.after(() => { durable.Harness.open = originalOpen; });
  const failFirstForkSubmit = (message: string) => {
    let failed = 0;
    durable.Harness.open = async (...args) => {
      const harness = await originalOpen.apply(durable.Harness, args);
      const originalConversation = harness.conversation.bind(harness);
      harness.conversation = async (id, context) => {
        const conv = await originalConversation(id, context);
        if (conv && id !== durable.ROOT_CONVERSATION_ID && failed === 0) {
          const originalSubmit = conv.submit.bind(conv);
          conv.submit = ((...submitArgs: Parameters<typeof conv.submit>) => {
            if (failed === 0) {
              failed++;
              return Promise.reject(new Error(message));
            }
            return originalSubmit(...submitArgs);
          }) as typeof conv.submit;
        }
        return conv;
      };
      return harness;
    };
    return () => failed;
  };

  const failedSubmits = failFirstForkSubmit('fork submit boom');
  const { bot, time, records } = await armedBot(t);
  durable.Harness.open = originalOpen;

  time.advance(55 * MINUTE);
  await until(() => decided(records, 'result', 'not-rolled-over').length === 1, 'failed fork.submit settles attempt');
  assert.equal(failedSubmits(), 1);
  assert.equal(decided(records, 'result', 'not-rolled-over')[0].reason, 'the draft failed: fork submit boom');
  assert.ok(records.some(entry => entry.event === 'fire' && entry.outcome === 'triggered'));
  assert.deepEqual(await bot.runtime.activity(), { running: false, queued: false });

  // draft must be cleared so reconsiderIdle() still plans (and sees already-tried, not busy).
  bot.runtime.reconsiderIdle();
  await until(() => records.some(entry => entry.source === 'change' && entry.outcome === 'skipped'), 'reconsiderIdle plans after submit failure');
  const afterFailure = records.filter(entry => entry.source === 'change').at(-1)!;
  assert.equal(afterFailure.reason, 'already tried in this window');

  // Opening a new window on the SAME runtime instance must allow idle rollover to arm and complete cleanly.
  bot.respond(
    toolCall(bot, 'context_notes', { action: 'write', text: 'Saved before window 2.' }),
    toolCall(bot, 'new_context', { summary: 'Window 1 done' }),
    bot.faux.fauxAssistantMessage('Opened window 2.'),
  );
  await bot.runtime.prompt('Open a fresh window', 'followUp');
  await until(() => said(bot, 'Opened window 2.'), 'window 2 opened');

  const armedBefore = decided(records, 'plan', 'armed').length;
  bot.respond(
    bot.faux.fauxAssistantMessage('Filled window 2.', { timestamp: time.clock.now() }),
    bot.faux.fauxAssistantMessage('Done.', { timestamp: time.clock.now() }),
    bot.faux.fauxAssistantMessage(DRAFT, { timestamp: time.clock.now() }),
  );
  await bot.runtime.prompt(MID_WINDOW, 'followUp');
  await until(() => decided(records, 'plan', 'armed').length === armedBefore + 1, 'window 2 arms idle rollover');
  await bot.runtime.prompt('Done for now.', 'followUp');
  await until(() => decided(records, 'plan', 'armed').length === armedBefore + 2, 'window 2 re-arms after short turn');
  time.advance(55 * MINUTE);
  await until(() => decided(records, 'result', 'rolled-over').length === 1, 'window 2 rolls over without being blocked by leaked draft');

  // Reopening after a fork.submit() failure must NOT see an unsettled idleAttempt needing recovery.
  failFirstForkSubmit('second submit boom');
  const persisted = await armedBot(t);
  durable.Harness.open = originalOpen;
  persisted.time.advance(55 * MINUTE);
  await until(() => decided(persisted.records, 'result', 'not-rolled-over').length === 1, 'second failed submit settles');
  await persisted.bot.reopen();
  assert.equal(persisted.records.filter(entry => entry.event === 'result').length, 1, 'reopen does not recover an already-settled attempt');
});

test('idle rollover regression 3: after a restart that follows the new window, a steer starts its own run in it', async t => {
  const { bot, time, records } = await armedBot(t);
  bot.respond(bot.faux.fauxAssistantMessage(DRAFT));
  time.advance(55 * MINUTE);
  await until(() => decided(records, 'result', 'rolled-over').length === 1, 'rolled over');
  await bot.reopen();
  assert.deepEqual(await bot.runtime.activity(), { running: false, queued: false }, 'no rollover run exists to join');
  bot.respond(bot.faux.fauxAssistantMessage('Answering the urgent question.'));
  await bot.runtime.prompt('Urgent question', 'steer');
  await until(() => said(bot, 'Answering the urgent question.'), 'the steer is answered');
  const answering = liveRequests(bot).at(-1)!;
  assert.match(textOf(answering.find(message => message.role === 'user')), /^\[Context window 2\./);
  assert.equal(textOf(answering.at(-1)), 'Urgent question');
  assert.ok(!requestHas(answering, 'pi-dish: this context window'));
  assert.equal(records.filter(entry => entry.event === 'result').length, 1, 'the restart does not log the result again');
});

test('idle rollover regression 4: two forced closes at the hard limit close one window, with the notebook and the reset together', async t => {
  const bot = await openTestBot(t, noSessions, { contextWindow: 100_000 });
  let raced = false;
  const push = bot.events.push.bind(bot.events);
  bot.events.push = (...items) => {
    // The run's end and a prompt both find the window at the hard limit.
    if (!raced && items.some(item => item.event === 'agent_end')) {
      raced = true;
      void bot.runtime.prompt('Next question', 'followUp');
    }
    return push(...items);
  };
  bot.respond(
    bot.faux.fauxAssistantMessage('Spiked past 97%.'),
    bot.faux.fauxAssistantMessage('Next answered.'),
    toolCall(bot, 'history', { action: 'windows' }),
    bot.faux.fauxAssistantMessage('Listed.'),
  );
  await bot.runtime.prompt(`Huge spike ${'w'.repeat(380_000)}`, 'followUp');
  await until(() => said(bot, 'Next answered.'), 'the next question is answered');
  await bot.runtime.prompt('Which windows are there?', 'followUp');
  await until(() => said(bot, 'Listed.'), 'history answers');
  // Memory agrees with the transcript: one closed window per marker, and one current window, the last. (The handoff
  // repeats the huge latest request, so the next window may legitimately close at the limit too.)
  const listed = textOf(toolResults(bot).at(-1)).split('\n');
  const closes = bot.mirrorLines().filter(line => line.customType === 'bot-context-window').length;
  assert.equal(listed.length, closes + 1, listed.join('\n'));
  assert.equal(listed.filter(line => line.includes('(current window)')).length, 1, 'one current window');
  assert.match(listed.at(-1)!, /^\d+\. \(current window\)/);
  assert.match(listed[0], /^1\. Closed at the context limit\./);
  // The race closed window 1 once: the prompt's request is in window 2, after exactly one marker.
  const asked = liveRequests(bot).find(request => requestHas(request, 'Next question'))!;
  assert.match(textOf(asked.find(message => message.role === 'user')), /^\[Context window 2\./);
});

test('idle rollover regression 5: a pause or a model change ends a draft in flight, and the new relay abandons it', async t => {
  let row: BotRow = { ...BOT };
  const paused = await armedBot(t, { row: () => row });
  const first = held(() => paused.bot.faux.fauxAssistantMessage(DRAFT));
  paused.bot.respond(first.response);
  paused.time.advance(55 * MINUTE);
  await until(first.started, 'the draft is in flight');
  row = { ...row, status: 'paused' };
  paused.bot.runtime.reconsiderIdle();
  first.open();
  await until(() => decided(paused.records, 'result', 'not-rolled-over').length === 1, 'the pause ends the draft');
  assert.equal(decided(paused.records, 'result', 'not-rolled-over')[0].reason, 'the bot is paused');
  await untilSettled(paused.bot, 'the draft\u2019s fork stops');
  assert.ok(!paused.bot.mirrorLines().some(line => line.customType === 'bot-context-window'), 'no window opens for a paused bot');

  // The model changes and pi-dish restarts the relay on faux-2 while the draft runs: it is abandoned, never applied.
  let other: BotRow = { ...BOT };
  const switched = await armedBot(t, { row: () => other });
  const second = held(() => switched.bot.faux.fauxAssistantMessage(DRAFT));
  switched.bot.respond(second.response);
  switched.time.advance(55 * MINUTE);
  await until(second.started, 'the draft is in flight');
  other = { ...other, model: 'faux/faux-2' };
  const reopening = switched.bot.reopen();
  second.open();
  await reopening;
  await until(() => switched.records.some(entry => entry.event === 'result'), 'the draft settles');
  assert.match(String(switched.records.find(entry => entry.event === 'result')?.reason), /^(the bot's model is now faux\/faux-2; this relay runs faux\/faux-1|the relay restarted during the draft)$/);
  assert.ok(!switched.bot.mirrorLines().some(line => line.customType === 'bot-context-window'));
  switched.bot.respond(switched.bot.faux.fauxAssistantMessage('On faux-2.'));
  await switched.bot.runtime.prompt('Which model?', 'followUp');
  await until(() => said(switched.bot, 'On faux-2.'), 'answered on the new model');
  const answering = liveRequests(switched.bot).at(-1)!;
  assert.ok(requestHas(answering, 'Remember that tycho runs the backups.'), 'the old window is still the live one');
  assert.ok(!requestHas(answering, 'pi-dish: this context window') && !instructionsText(answering).includes('tycho runs the backups.'));
});

test('idle rollover regression: a 30-day TTL waits in bounded timer steps and plans again at each wake', async t => {
  const { time, records } = await armedBot(t, { retention: { retentionMs: 30 * 24 * 60 * MINUTE, retention: '30d' } });
  const MAX = 2 ** 31 - 1;
  const [due] = time.pending();
  assert.ok(due - time.clock.now() <= MAX, 'never longer than a Node timer can wait');
  time.advance(MAX);
  await until(() => records.some(entry => entry.event === 'fire'), 'the bounded wake plans again');
  const fire = records.find(entry => entry.event === 'fire')!;
  assert.equal(fire.outcome, 'armed');
  assert.equal(time.pending().length, 1);
  assert.equal(records.filter(entry => entry.event === 'fire').length, 1, 'one wake, no tight loop');
});

test('idle rollover regression: a pause disarms the timer and is refused when the timer fires; another model\u2019s answer anchors nothing', async t => {
  let row: BotRow = { ...BOT };
  const { bot, time, records } = await armedBot(t, { row: () => row });
  row = { ...row, status: 'paused' };
  bot.runtime.reconsiderIdle();
  await until(() => decided(records, 'plan', 'skipped').length === 1, 'the change is planned');
  assert.equal(decided(records, 'plan', 'skipped')[0].reason, 'the bot is paused');
  assert.deepEqual(time.pending(), [], 'disarmed');
  row = { ...row, status: 'active' };
  bot.runtime.reconsiderIdle();
  await until(() => decided(records, 'plan', 'armed').length === 3, 're-armed');
  row = { ...row, status: 'paused' };
  time.advance(55 * MINUTE);
  await until(() => records.some(entry => entry.event === 'fire'), 'fired');
  assert.equal(records.find(entry => entry.event === 'fire')?.reason, 'the bot is paused');
  assert.ok(!bot.requests.some(request => requestHas(request, DRAFT_MARK)));
  row = { ...row, status: 'active', model: 'faux/faux-2' };
  await bot.reopen();
  await until(() => records.filter(entry => entry.source === 'start').length === 2, 'the new relay plans');
  assert.equal(records.filter(entry => entry.source === 'start').at(-1)?.reason, 'the last answer is from faux/faux-1, not faux/faux-2');
  assert.deepEqual(time.pending(), []);
});

test('idle rollover regression: the result and the return survive a relay restart, once each', async t => {
  const { bot, time, records } = await armedBot(t);
  bot.respond(bot.faux.fauxAssistantMessage(DRAFT));
  time.advance(55 * MINUTE);
  await until(() => decided(records, 'result', 'rolled-over').length === 1, 'rolled over');
  await bot.reopen();
  await until(() => records.filter(entry => entry.source === 'start').length === 2, 'the new relay plans');
  bot.respond(bot.faux.fauxAssistantMessage('Welcome back.'));
  await bot.runtime.prompt('Back again', 'followUp');
  await until(() => records.some(entry => entry.event === 'return'), 'the return is logged after the restart');
  await until(() => said(bot, 'Welcome back.'), 'answered');
  assert.equal(records.filter(entry => entry.event === 'result').length, 1, 'the result is not logged again');
  await bot.reopen();
  await until(() => records.filter(entry => entry.source === 'start').length === 3, 'planned again');
  assert.equal(records.filter(entry => entry.event === 'return').length, 1, 'nor the return');
});

// Regressions from the third review: the apply step.

test('idle rollover regression 6: a draft cut off at its output limit, or a refusal shaped like a draft, never replaces the notebook', async t => {
  for (const [name, reason] of [['truncated', /^the draft (stopped with length|ended unanswered)/], ['refusal', /^the draft is not in the Summary/]] as const) {
    const { bot, time, records } = await armedBot(t);
    bot.respond(name === 'truncated'
      ? bot.faux.fauxAssistantMessage('Summary: Backups on tycho\n<<<NOTEBOOK\ntycho runs the back', { stopReason: 'length' })
      // The fourth review's case: a normal stop, a separator, and no notebook.
      : bot.faux.fauxAssistantMessage('I could not draft a notebook.\n---\nPlease try again later.'));
    time.advance(55 * MINUTE);
    await until(() => decided(records, 'result', 'not-rolled-over').length === 1, `${name}: the draft is refused`);
    assert.match(String(decided(records, 'result', 'not-rolled-over')[0].reason), reason, name);
    assert.ok(!bot.mirrorLines().some(line => line.customType === 'bot-context-window'), `${name}: no window opens`);
    bot.respond(bot.faux.fauxAssistantMessage('Still here.'));
    await bot.runtime.prompt('Hello?', 'followUp');
    await until(() => said(bot, 'Still here.'), `${name}: answered`);
    const instructions = instructionsText(liveRequests(bot).at(-1)!);
    assert.ok(!instructions.includes('tycho runs the back') && !instructions.includes('Please try again later.'), `${name}: the notebook is unchanged`);
  }
});

test('idle rollover regression 7: the draft is shown the notebook as stored, newer than the window\u2019s instructions', async t => {
  const time = fakeClock();
  const records: IdleRolloverRecord[] = [];
  const bot = await openTestBot(t, noSessions, { contextWindow: 30_000, idleRollover: idlePorts(time, records) });
  bot.respond(
    toolCall(bot, 'context_notes', { action: 'write', text: 'Fresh fact: tycho has the GPU.' }),
    bot.faux.fauxAssistantMessage('Noted.'),
    bot.faux.fauxAssistantMessage('Good.'),
  );
  await bot.runtime.prompt(MID_WINDOW, 'followUp');
  await until(() => decided(records, 'plan', 'armed').length === 1, 'armed');
  await bot.runtime.prompt('That is all for now.', 'followUp');
  await until(() => decided(records, 'plan', 'armed').length === 2, 'armed after the last turn');
  bot.respond(bot.faux.fauxAssistantMessage('Summary: GPU notes\n<<<NOTEBOOK\nFresh fact: tycho has the GPU.\ntycho runs the backups.\nNOTEBOOK>>>'));
  time.advance(55 * MINUTE);
  await until(() => decided(records, 'result', 'rolled-over').length === 1, 'rolled over');
  const draft = bot.requests.find(request => requestHas(request, DRAFT_MARK))!;
  assert.ok(!instructionsText(draft).includes('Fresh fact'), 'the window\u2019s instructions predate the write');
  assert.match(textOf(draft.at(-1)), /<notebook>\nFresh fact: tycho has the GPU\.\n<\/notebook>$/, 'the request ends with the stored notebook');
  assert.equal(textOf(draft.at(-2)), 'Good.', 'after the cached prefix');
});

test('idle rollover regression 8: after a failed run, no window opens over its unanswered request', async t => {
  const time = fakeClock();
  const records: IdleRolloverRecord[] = [];
  const bot = await openTestBot(t, noSessions, { contextWindow: 30_000, idleRollover: idlePorts(time, records) });
  bot.respond(bot.faux.fauxAssistantMessage('Noted.'), bot.faux.fauxAssistantMessage('', { stopReason: 'error', errorMessage: 'provider down' }));
  await bot.runtime.prompt(MID_WINDOW, 'followUp');
  await until(() => decided(records, 'plan', 'armed').length === 1, 'armed');
  await bot.runtime.prompt('Check the backups', 'followUp');
  await until(() => decided(records, 'plan', 'skipped').length === 1, 'the failed run plans');
  assert.equal(decided(records, 'plan', 'skipped')[0].reason, 'the last run failed, so its request is unanswered');
  assert.deepEqual(time.pending(), [], 'no timer');
  time.advance(55 * MINUTE);
  assert.ok(!bot.requests.some(request => requestHas(request, DRAFT_MARK)), 'no draft');

  // A run that answers clears it: the window may roll over again, and the handoff's request was answered.
  bot.respond(bot.faux.fauxAssistantMessage('Backups are fine.'), bot.faux.fauxAssistantMessage(DRAFT));
  await bot.runtime.prompt('Check the backups again', 'followUp');
  await until(() => decided(records, 'result', 'rolled-over').length === 1, 'rolled over after an answered run');
  assert.match(textOf(bot.mirrorLines().find(line => line.customType === 'bot-context-window')), /Latest request: Check the backups again\nIt was answered in the last window\./);
});

// Regressions from the fourth review.

/** A bot whose window wrote `notebook` with context_notes, then went idle with its timer armed. */
async function armedWithNotebook(t: test.TestContext, notebook: string) {
  const time = fakeClock();
  const records: IdleRolloverRecord[] = [];
  const bot = await openTestBot(t, noSessions, { contextWindow: 30_000, idleRollover: idlePorts(time, records) });
  bot.respond(toolCall(bot, 'context_notes', { action: 'write', text: notebook }), bot.faux.fauxAssistantMessage('Noted.'), bot.faux.fauxAssistantMessage('Good.'));
  await bot.runtime.prompt(MID_WINDOW, 'followUp');
  await until(() => decided(records, 'plan', 'armed').length === 1, 'armed');
  await bot.runtime.prompt('That is all for now.', 'followUp');
  await until(() => decided(records, 'plan', 'armed').length === 2, 'armed after the last turn');
  return { bot, time, records };
}

test('idle rollover regression 9: a draft that drops more than half of a 1 KiB+ notebook is refused; an applied one keeps the old notebook for history', async t => {
  const facts = Array.from({ length: 40 }, (_, index) => `- fact ${index}: tycho serves backup set ${index}.`).join('\n');
  const shrunk = await armedWithNotebook(t, facts);
  shrunk.bot.respond(shrunk.bot.faux.fauxAssistantMessage('Summary: Backups\n<<<NOTEBOOK\n- tycho runs the backups.\nNOTEBOOK>>>'));
  shrunk.time.advance(55 * MINUTE);
  await until(() => decided(shrunk.records, 'result', 'not-rolled-over').length === 1, 'the shrunk draft is refused');
  assert.match(String(decided(shrunk.records, 'result', 'not-rolled-over')[0].reason),
    new RegExp(`^the drafted notebook is \\d+ bytes, under half of the ${Buffer.byteLength(facts)}-byte notebook it would replace$`));
  assert.ok(!shrunk.bot.mirrorLines().some(line => line.customType === 'bot-context-window'));

  const kept = await armedWithNotebook(t, 'Old fact: tycho runs the backups.');
  kept.bot.respond(kept.bot.faux.fauxAssistantMessage(DRAFT));
  kept.time.advance(55 * MINUTE);
  await until(() => decided(kept.records, 'result', 'rolled-over').length === 1, 'rolled over');
  const marker = kept.bot.mirrorLines().find(line => line.customType === 'bot-context-window');
  assert.equal((marker?.details as Record<string, unknown>).notebookBefore, 'Old fact: tycho runs the backups.');
  kept.bot.respond(kept.bot.faux.fauxAssistantMessage([kept.bot.faux.fauxToolCall('history', { action: 'read', window: 2 })], { stopReason: 'toolUse' }),
    kept.bot.faux.fauxAssistantMessage('Read.'));
  await kept.bot.runtime.prompt('What was in the notebook before?', 'followUp');
  await until(() => said(kept.bot, 'Read.'), 'history answers');
  assert.match(textOf(toolResults(kept.bot).at(-1)), /\[notebook before the idle rollover\] Old fact: tycho runs the backups\./);
});

test('idle rollover regression 10: after an answer cut off at its output limit, no window opens over its request', async t => {
  const time = fakeClock();
  const records: IdleRolloverRecord[] = [];
  const bot = await openTestBot(t, noSessions, { contextWindow: 30_000, idleRollover: idlePorts(time, records) });
  bot.respond(bot.faux.fauxAssistantMessage('Noted.'), bot.faux.fauxAssistantMessage('The backups are', { stopReason: 'length' }));
  await bot.runtime.prompt(MID_WINDOW, 'followUp');
  await until(() => decided(records, 'plan', 'armed').length === 1, 'armed');
  await bot.runtime.prompt('Check the backups', 'followUp');
  await until(() => decided(records, 'plan', 'skipped').length === 1, 'the cut-off run plans');
  assert.match(String(decided(records, 'plan', 'skipped')[0].reason), /^the (last answer stopped with length|last run failed), so its request is unanswered$/);
  assert.deepEqual(time.pending(), [], 'no timer');
  time.advance(55 * MINUTE);
  assert.ok(!bot.requests.some(request => requestHas(request, DRAFT_MARK)), 'no draft');
});

// Regressions from the fifth review: the draft's provider payload above 75%, and the handoff's size.

/** pi-ai's Anthropic Messages request for `context`, captured before it is sent. */
async function anthropicPayload(context: TranscriptContext): Promise<{ system: unknown; tools: unknown; messages: unknown[] }> {
  // pi-ai is ESM-only: this CommonJS test loads it dynamically, as openTestBot loads its faux provider.
  const api = await import('@earendil-works/pi-ai/api/anthropic-messages');
  const model = {
    id: 'claude-opus-4-5', name: 'Claude Opus', api: 'anthropic-messages', provider: 'anthropic', baseUrl: 'https://api.anthropic.com',
    reasoning: false, input: ['text', 'image'], cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 }, contextWindow: 200_000, maxTokens: 64_000,
  } as const;
  let payload: { system: unknown; tools: unknown; messages: unknown[] } | undefined;
  const client = { beta: { messages: { create: () => { throw new Error('captured, not sent'); } } } };
  const stream = api.stream(model as never, context, {
    client, onPayload: (params: unknown) => { payload = params as typeof payload; return params; },
  } as never);
  await stream.result();
  return payload!;
}

/** pi-claude-code's replay of `context` to the Claude Code CLI: the frames it feeds, which the CLI turns into its request. */
async function claudeCodeFrames(messages: readonly Message[]): Promise<unknown[]> {
  const root = path.dirname(require.resolve('@earendil-works/pi-claude-code/package.json'));
  const sources = url.pathToFileURL(path.join(root, 'src') + path.sep).href;
  // As bot-runtime loads the package: its TypeScript sources, transpiled on load.
  nodeModule.registerHooks({
    load(specifier, context, nextLoad) {
      if (!specifier.startsWith(sources) || !specifier.endsWith('.ts')) return nextLoad(specifier, context);
      const file = url.fileURLToPath(specifier);
      const { code } = esbuild.transformSync(fs.readFileSync(file, 'utf8'), { loader: 'ts', format: 'esm', target: 'node22', sourcefile: file });
      return { format: 'module', source: code, shortCircuit: true };
    },
  });
  const transcript = await import(`${sources}transcript.ts`) as {
    prepareMessages(messages: readonly Message[], model: unknown): Message[];
    prepareFrames(messages: readonly Message[]): { shouldQuery?: boolean }[];
  };
  const model = { id: 'claude-opus-4-5', api: 'claude-code', provider: 'claude-code' };
  // `shouldQuery` only says which frame is the newest.
  return transcript.prepareFrames(transcript.prepareMessages(messages, model)).map(({ shouldQuery: _query, ...frame }) => frame);
}

/** What Anthropic's prefix cache compares: the content, without cache markers, a string as its one text block. */
function cacheContent(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value, (key, field: unknown) => {
    if (key === 'cache_control' || key === 'shouldQuery') return undefined;
    if (key === 'content' && typeof field === 'string') return [{ type: 'text', text: field }];
    return field;
  }));
}

test('idle rollover regression 11: above 75% the draft\u2019s prefix is the live request with its reminder, in pi-ai\u2019s Anthropic payload and the Claude Code replay', async t => {
  const time = fakeClock();
  const records: IdleRolloverRecord[] = [];
  const bot = await openTestBot(t, noSessions, { contextWindow: 30_000, idleRollover: idlePorts(time, records) });
  bot.respond(bot.faux.fauxAssistantMessage('Noted.'), bot.faux.fauxAssistantMessage('Good.'), bot.faux.fauxAssistantMessage(DRAFT));
  // Sized against the system prompt as well: with pi-durable 1.9 the codemode section no longer inlines declarations.
  await bot.runtime.prompt(`Remember that tycho runs the backups. ${'w'.repeat(72_000)}`, 'followUp');
  await until(() => decided(records, 'plan', 'armed').length === 1, 'armed');
  await bot.runtime.prompt('That is all for now.', 'followUp');
  await until(() => decided(records, 'plan', 'armed').length === 2, 'armed after the last turn');
  assert.equal(decided(records, 'plan', 'armed')[1].trigger, 'early', 'the window is over 75%');
  const live = bot.contexts.at(-1)!;
  assert.match(textOf(live.messages.at(-1)), /^\[pi-dish: this context window is \d+% full\. Save your notebook/, 'the live request carries the reminder');
  time.advance(11 * MINUTE);
  await until(() => decided(records, 'result', 'rolled-over').length === 1, 'rolled over');
  const fork = bot.contexts.find(context => requestHas(context.messages, DRAFT_MARK))!;
  // A short latest request is quoted whole, once: the tail refers to it.
  const handoff = textOf(bot.mirrorLines().find(line => line.customType === 'bot-context-window'));
  assert.ok(handoff.includes('\nuser: (the latest request, quoted below)\n') && handoff.includes('\nLatest request: That is all for now.\n'));
  assert.equal(handoff.split('That is all for now.').length, 2, 'quoted once');

  // The messages the provider gets: the live request exactly, its reminder included, then the answer and the draft request.
  assert.deepEqual(fork.messages.slice(0, -2), live.messages);
  assert.equal(textOf(fork.messages.at(-2)), 'Good.');

  // pi-ai's Anthropic payload: the live request's cache marker sits on its reminder, and the fork carries that exact
  // prefix, a few blocks before its own marker, within Anthropic's lookback.
  const [livePayload, forkPayload] = [await anthropicPayload(live), await anthropicPayload(fork)];
  assert.match(JSON.stringify(livePayload.messages.at(-1)), /this context window is \d+% full\..*"cache_control"/, 'the live marker is on the reminder');
  assert.deepEqual(cacheContent(forkPayload.system), cacheContent(livePayload.system));
  assert.deepEqual(cacheContent(forkPayload.tools), cacheContent(livePayload.tools));
  assert.deepEqual(cacheContent(forkPayload.messages.slice(0, livePayload.messages.length)), cacheContent(livePayload.messages), 'the same prefix');
  // Anthropic looks back about 20 blocks from a breakpoint: from the fork's marker, the live prefix's last block is
  // within that, counting every serialized content block up to and including the marked one.
  const blocks = (messages: unknown[]) => messages.flatMap(message => {
    const content = (message as { content: unknown }).content;
    return Array.isArray(content) ? content as Record<string, unknown>[] : [{ type: 'text', text: content }];
  });
  const forkBlocks = blocks(forkPayload.messages);
  const marked = forkBlocks.map((block, index) => block.cache_control ? index : -1).filter(index => index >= 0);
  assert.equal(marked.length, 1, 'one marker in the fork\u2019s messages');
  const prefixEnd = blocks(livePayload.messages).length - 1;
  assert.ok(marked[0] > prefixEnd && marked[0] - prefixEnd <= 20, `the marker is ${marked[0] - prefixEnd} blocks after the prefix`);

  // The Claude Code replay: the frames up to the live request's are the live request's frames.
  const [liveFrames, forkFrames] = [await claudeCodeFrames(live.messages), await claudeCodeFrames(fork.messages)];
  assert.deepEqual(forkFrames.slice(0, liveFrames.length), liveFrames, 'the same frames');

  // Without the reminder put back, neither prefix matches: the cost the review found.
  const bare = fork.messages.filter(message => !(message.role === 'user' && /^\[pi-dish: this context window is \d+% full\. Save/.test(textOf(message))));
  assert.notDeepEqual(cacheContent((await anthropicPayload({ ...fork, messages: bare })).messages.slice(0, livePayload.messages.length)), cacheContent(livePayload.messages));
  assert.notDeepEqual((await claudeCodeFrames(bare)).slice(0, liveFrames.length), liveFrames);
});

/** Sends `request` and lets the bot roll over while idle; then follows the handoff's pointer with history read. */
async function rollOverAndFollow(bot: Harness, time: ReturnType<typeof fakeClock>, records: IdleRolloverRecord[], request: string) {
  const [armed, rolled] = [decided(records, 'plan', 'armed').length, decided(records, 'result', 'rolled-over').length];
  bot.respond(bot.faux.fauxAssistantMessage('Noted.'), bot.faux.fauxAssistantMessage(DRAFT));
  await bot.runtime.prompt(request, 'followUp');
  await until(() => decided(records, 'plan', 'armed').length > armed, 'armed');
  time.advance(55 * MINUTE);
  await until(() => decided(records, 'result', 'rolled-over').length > rolled, 'rolled over');
  const handoff = textOf(bot.mirrorLines().filter(line => line.customType === 'bot-context-window').at(-1));
  const window = Number(/history read (\d+) has all of it\]/.exec(handoff)?.[1]);
  bot.respond(bot.faux.fauxAssistantMessage([bot.faux.fauxToolCall('history', { action: 'read', window })], { stopReason: 'toolUse' }),
    bot.faux.fauxAssistantMessage('Read.'));
  await bot.runtime.prompt('What did that request say after the quote?', 'followUp');
  await until(() => said(bot, 'Read.'), 'history answers');
  return { handoff, window, read: textOf(toolResults(bot).at(-1)) };
}

/** A request over the idle quote's length whose end, past the quote, is unique. */
const LONG_REQUEST = `Remember that tycho runs the backups. ${'w'.repeat(40_000)} The restore key is in the blue binder.`;

test('idle rollover regression 12: an idle rollover quotes at most 1,500 characters of the latest request once, and its history pointer has the rest', async t => {
  const time = fakeClock();
  const records: IdleRolloverRecord[] = [];
  const bot = await openTestBot(t, noSessions, { contextWindow: 30_000, idleRollover: idlePorts(time, records) });
  const { handoff, window, read } = await rollOverAndFollow(bot, time, records, LONG_REQUEST);
  assert.equal(window, 1);
  assert.ok(handoff.includes(`\nLatest request: ${LONG_REQUEST.slice(0, 1_500)}… [the first 1500 of ${LONG_REQUEST.length} characters; history read 1 has all of it]`));
  // The tail does not quote it again.
  assert.ok(handoff.includes('\nuser: (the latest request, quoted below)\n'));
  assert.equal(handoff.split(LONG_REQUEST.slice(0, 200)).length, 2, 'quoted once');
  assert.ok(handoff.length < 5_000, `the handoff is ${handoff.length} characters`);
  assert.match(read, /The restore key is in the blue binder\./, 'history read 1 has the text past the quote');
});

test('idle rollover regression 13: a forked sub-bot\u2019s inherited window is its window 1, so its handoff\u2019s history pointer finds the request', async t => {
  const registry = tempRegistry(t);
  const botsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-bots-dir-'));
  t.after(() => fs.rmSync(botsDir, { recursive: true, force: true }));
  const personal = registry.create({ name: 'Personal', identity: 'You are Personal, the contact for personal matters.', model: 'faux/faux-1' }, { actor: 'user' });
  const time = fakeClock();
  const records: IdleRolloverRecord[] = [];
  let child: Harness | undefined;
  const hub: HubApi = (pathname, body) => routes(pathname, body);
  const routes = hubOf(createBotHandlers(() => registry, botControl(new Map(), [], async row => {
    child = await openTestBot(t, noSessions, {
      botsDir, row: () => registry.get(row.id)!, api: hub, contextWindow: 30_000, idleRollover: idlePorts(time, records),
      responses: faux => [faux.fauxAssistantMessage('On it.')],
    });
  })));
  const parent = await openTestBot(t, noSessions, { botsDir, row: () => registry.get(personal.id)!, api: hub });
  parent.respond(
    // The parent forks from its second window: the child's copy starts with the parent's reset.
    toolCall(parent, 'context_notes', { action: 'write', text: 'The dentist is on Friday.' }),
    toolCall(parent, 'new_context', { summary: 'Noted the dentist' }),
    toolCall(parent, 'bot_create', { name: 'Medical', purpose: 'Keep track of appointments.', identity: 'You are Medical, the contact for appointments.' }),
    parent.faux.fauxAssistantMessage('Created Medical.'),
  );
  await parent.runtime.prompt('Note the dentist, then make a sub-bot for medical things', 'followUp');
  await until(() => !!child && said(child, 'On it.') && said(parent, 'Created Medical.'), 'the sub-bot answers its purpose');
  const sub = child!;
  const { handoff, window, read } = await rollOverAndFollow(sub, time, records, LONG_REQUEST);
  assert.match(handoff, /^\[Context window 2\./, 'the child\u2019s second window');
  assert.equal(window, 1);
  assert.match(read, /^Window 1, /);
  assert.match(read, /The restore key is in the blue binder\./, 'history read 1 has the text past the quote');
  assert.match(read, /\[handoff\] \[Context window 2\. /, 'and starts at the inherited window\u2019s handoff');

  // The list agrees: two windows, the first with the summary the child gave it.
  sub.respond(toolCall(sub, 'history', { action: 'windows' }), sub.faux.fauxAssistantMessage('Listed.'));
  await sub.runtime.prompt('List your windows', 'followUp');
  await until(() => said(sub, 'Listed.'), 'history lists');
  assert.match(textOf(toolResults(sub).at(-1)), /^1\. Backups on tycho — \d+ messages\n2\. \(current window\) — \d+ messages$/);
});

test('an idle handoff\u2019s quote never ends inside a surrogate pair', () => {
  const request = `${'a'.repeat(1_499)}\u{1F600}${'b'.repeat(100)}`;
  const handoff = composeHandoff({ windowNumber: 3, closed: [], tail: [], request, workers: [], forced: false, idle: true });
  assert.ok(handoff.includes(`Latest request: ${'a'.repeat(1_499)}… [the first 1499 of ${request.length} characters; history read 2 has all of it]`));
  assert.doesNotMatch(handoff, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  assert.ok(composeHandoff({ windowNumber: 2, closed: [], tail: [], request, workers: [], forced: true }).includes(request), 'other rollovers quote it whole');
});

// Images sent to a bot: they reach its model, on every route a bot runs on, and a window holds a bounded number.

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
/** A 2×1 grey JPEG. */
const JPEG = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAFA3PEY8MlBGQUZaVVBfeMiCeG5uePWvuZHI////////////////////////////////////////////////////wAALCAABAAIBAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oACAEBAAA/ACv/2Q==';
const image = (data = PNG, mimeType = 'image/png') => ({ type: 'image' as const, data, mimeType });
/** A PNG header followed by `bytes` of padding: an image as large as a test needs. */
const largePng = (bytes: number) => Buffer.concat([Buffer.from(PNG, 'base64'), Buffer.alloc(bytes)]).toString('base64');

/** The request body `api` builds for `context`, captured from its payload hook; nothing is sent. */
async function routePayload(api: string, model: Record<string, unknown>, context: TranscriptContext, options: Record<string, unknown> = {}): Promise<unknown> {
  // pi-ai is ESM-only and each route is its own module: this CommonJS test loads the one named, as anthropicPayload does.
  const module = await import(`@earendil-works/pi-ai/api/${api}`) as { stream(model: never, context: TranscriptContext, options: never): { result(): Promise<unknown> } };
  let payload: unknown;
  const full = {
    api, provider: 'test', baseUrl: 'https://example.invalid/v1', reasoning: false, input: ['text', 'image'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200_000, maxTokens: 8_000, ...model,
  };
  await module.stream(full as never, context, {
    apiKey: 'test-key', ...options, onPayload: (params: unknown) => { payload = params; throw new Error('captured, not sent'); },
  } as never).result();
  assert.ok(payload, `${api} built a payload`);
  return payload;
}

/** The blocks of `payload` (anywhere in it) that `match` picks. */
function blocksIn(payload: unknown, match: (block: Record<string, unknown>) => boolean): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) { value.forEach(walk); return; }
    if (!value || typeof value !== 'object') return;
    const block = value as Record<string, unknown>;
    if (match(block)) found.push(block);
    Object.values(block).forEach(walk);
  };
  walk(payload);
  return found;
}

/** A ChatGPT-style token whose only claim is the account Codex reads from it. */
const codexToken = `x.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'acct' } })).toString('base64url')}.x`;

test('an image reaches the bot\u2019s model after its text, an image alone is a message, and each route sends it in its own image block', async t => {
  const bot = await openTestBot(t, noSessions);
  bot.respond(bot.faux.fauxAssistantMessage('A pixel.'), bot.faux.fauxAssistantMessage('Another pixel.'));
  await bot.runtime.prompt('What is this?', 'followUp', [image()]);
  await until(() => said(bot, 'A pixel.'), 'the first answer');
  assert.deepEqual(bot.requests[0].at(-1)!.content, [{ type: 'text', text: 'What is this?' }, image()], 'the text, then the image');
  const second = image(JPEG, 'image/jpeg');
  await bot.runtime.prompt('', 'followUp', [second]);
  await until(() => said(bot, 'Another pixel.'), 'the image alone is answered');
  assert.deepEqual(bot.requests[1].at(-1)!.content, [second], 'no empty text block');
  // The chat shows each message with its image, as a session's transcript holds one.
  const users = bot.mirrorLines().filter(line => line.type === 'message' && (line.message as Record<string, unknown>).role === 'user')
    .map(line => (line.message as Record<string, unknown>).content);
  assert.deepEqual(users, [[{ type: 'text', text: 'What is this?' }, image()], [second]]);

  const context = bot.contexts[1];
  const anthropic = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } };
  const anthropicJpeg = { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: second.data } };
  // Anthropic Messages, through Pi's model runtime, and the Claude Code replay of the subscription route.
  const messages = (await anthropicPayload(context)).messages;
  assert.deepEqual(cacheContent(blocksIn(messages, block => block.type === 'image')), [anthropic, anthropicJpeg]);
  const frames = await claudeCodeFrames(context.messages);
  assert.deepEqual(cacheContent(blocksIn(frames, block => block.type === 'image')), [anthropic, anthropicJpeg]);
  // OpenAI Responses, the Codex subscription's Responses body, Chat Completions and Gemini.
  const dataUrl = (data: string, mimeType: string) => `data:${mimeType};base64,${data}`;
  for (const [api, options] of [['openai-responses', {}], ['openai-codex-responses', { apiKey: codexToken }]] as const) {
    const payload = await routePayload(api, { id: 'gpt-5', provider: api === 'openai-responses' ? 'openai' : 'openai-codex' }, context, options);
    assert.deepEqual(blocksIn(payload, block => block.type === 'input_image').map(block => block.image_url),
      [dataUrl(PNG, 'image/png'), dataUrl(second.data, 'image/jpeg')], api);
  }
  const completions = await routePayload('openai-completions', { id: 'gpt-4o', provider: 'openai' }, context);
  assert.deepEqual(blocksIn(completions, block => block.type === 'image_url').map(block => block.image_url),
    [{ url: dataUrl(PNG, 'image/png') }, { url: dataUrl(second.data, 'image/jpeg') }]);
  const gemini = await routePayload('google-generative-ai', { id: 'gemini-2.5-pro', provider: 'google' }, context);
  assert.deepEqual(blocksIn(gemini, block => 'inlineData' in block).map(block => block.inlineData),
    [{ mimeType: 'image/png', data: PNG }, { mimeType: 'image/jpeg', data: second.data }]);
});

test('images a bot cannot pass on are refused with the reason, before they count as input; a malformed image is refused, not dropped', async t => {
  const { botImages } = runtimeModule;
  assert.deepEqual(botImages(undefined), []);
  assert.deepEqual(botImages([{ data: PNG, mimeType: 'image/png' }]), [image()]);
  // Typed by its content, whatever it claims.
  assert.deepEqual(botImages([{ data: JPEG, mimeType: 'image/png' }]), [image(JPEG, 'image/jpeg')]);
  assert.deepEqual(runtimeModule.imageHeader(Buffer.from(JPEG, 'base64')), { mimeType: 'image/jpeg', width: 2, height: 1 });
  assert.deepEqual(botImages([{ data: PNG, mimeType: 'image/jpeg' }]), [image()]);
  // GIF and WebP are not taken, a whole one or not.
  for (const [data, kind] of [['R0lGODdhAgABAIEAAP8AAAAAAAAAAAAAACwAAAAAAgABAAAIBQABAAgIADs=', 'a GIF'], ['R0lGODlhAQABAA==', 'a GIF'],
    ['UklGRhwAAABXRUJQVlA4TA8AAAAvAQAAEAcQ/Y8CBiKi/wEA', 'a WebP image']]) {
    assert.throws(() => botImages([{ data, mimeType: 'image/png' }]), new RegExp(`^Error: Image 1 is ${kind}; a bot takes only PNG and JPEG images\\. Nothing was sent\\.$`));
  }
  // What a provider could not decode would fail every later request of the window: it is never stored. A PNG without
  // its image data, and a JPEG cut before its scan, have a header but are not whole.
  const png = Buffer.from(PNG, 'base64');
  const idat = png.indexOf('IDAT') - 4;
  const noIdat = Buffer.concat([png.subarray(0, idat), png.subarray(idat + 12 + png.readUInt32BE(idat))]).toString('base64');
  const jpeg = Buffer.from(JPEG, 'base64');
  const sos = jpeg.indexOf(Buffer.from([0xff, 0xda]));
  assert.ok(sos > jpeg.indexOf(Buffer.from([0xff, 0xc0])), 'the scan follows the frame header');
  const noSos = Buffer.concat([jpeg.subarray(0, sos), Buffer.from([0xff, 0xd9])]).toString('base64');
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64');
  for (const data of ['A', 'not base64!', svg, 'AAAA', noIdat, noSos]) {
    assert.throws(() => botImages([image(), { data, mimeType: 'image/png' }]), /^Error: Image 2 is not a whole PNG or JPEG image; a bot takes only PNG and JPEG images\. Nothing was sent\.$/);
  }
  const tall = 'iVBORw0KGgoAAAANSUhEUgAAH0EAAAABCAAAAACZyqz4AAAAHUlEQVR4nO3BAQEAAACAkP6v7ggKAAAAAAAAAKgBH0IAAWX13dsAAAAASUVORK5CYII=';
  assert.throws(() => botImages([{ data: tall, mimeType: 'image/png' }]), /^Error: Image 1 is 8001×1 px; a bot takes images of at most 8000 px a side/);
  assert.throws(() => botImages('x'), /images must be a list/);

  const textOnly = await openTestBot(t, noSessions, { input: ['text'] });
  await assert.rejects(textOnly.runtime.prompt('Look', 'followUp', [image()]), /model \(faux\/faux-1\) does not take images/);
  const bot = await openTestBot(t, noSessions);
  await assert.rejects(bot.runtime.prompt('Look', 'followUp', [image(), image('A')]), /Image 2 is not a whole PNG or JPEG/, 'the store checks for itself');
  await assert.rejects(bot.runtime.prompt('Look', 'followUp', [image(), image(largePng(3.4 * 1024 * 1024))]),
    /^Error: Image 2 is 4\.5 MB; a bot takes images of at most 4\.5 MB/);
  await assert.rejects(bot.runtime.prompt('Look', 'followUp', Array.from({ length: 21 }, () => image())),
    /With these 21 images .* the limit of 20 images or 16\.0 MB per context window.*Nothing was sent/);
  for (const refused of [textOnly, bot]) {
    assert.equal(refused.requests.length, 0, 'no request');
    assert.ok(!refused.mirrorLines().some(line => line.type === 'message'), 'nothing in the chat');
  }
});

test('a window full of images refuses another until a new window opens; the handoff notes the images and carries none', async t => {
  const bot = await openTestBot(t, noSessions);
  const call = (name: string, args: Record<string, string>) =>
    bot.faux.fauxAssistantMessage([bot.faux.fauxToolCall(name, args)], { stopReason: 'toolUse' });
  bot.respond(bot.faux.fauxAssistantMessage('Twenty pixels.'));
  await bot.runtime.prompt('', 'followUp', Array.from({ length: 20 }, () => image()));
  await until(() => said(bot, 'Twenty pixels.'), 'twenty images fit a window');
  await assert.rejects(bot.runtime.prompt('And this one', 'followUp', [image()]),
    /^Error: This bot's context window already holds 20 images \(0\.0 MB\); with this image .*or ask the bot to start a new context window first\.$/);
  assert.ok(!bot.mirrorLines().some(line => textOf(line.message) === 'And this one'), 'the refused message is not in the chat');

  bot.respond(
    call('context_notes', { action: 'write', text: 'The user sends pixels.' }),
    call('new_context', { summary: 'Looked at pixels' }),
    bot.faux.fauxAssistantMessage('New window.'),
    bot.faux.fauxAssistantMessage('One pixel.'),
  );
  await bot.runtime.prompt('Start a new context window', 'followUp');
  await until(() => said(bot, 'New window.'), 'the window rolls over');
  const handoff = textOf(bot.requests.at(-1)!.find(message => message.role === 'user'));
  assert.match(handoff, /\nuser: \[20 images attached\]\n/);
  assert.ok(!JSON.stringify(bot.requests.at(-1)).includes(PNG), 'no image data in the new window');
  await bot.runtime.prompt('And this one', 'followUp', [image()]);
  await until(() => said(bot, 'One pixel.'), 'the new window takes images again');
  assert.deepEqual(bot.requests.at(-1)!.at(-1)!.content, [{ type: 'text', text: 'And this one' }, image()]);
});

test('a photo and a message sent after it to a busy bot reach the model in the order they were sent', async t => {
  const bot = await openTestBot(t, noSessions);
  const first = held(() => bot.faux.fauxAssistantMessage('Working.'));
  bot.respond(first.response, bot.faux.fauxAssistantMessage('Seen.'), bot.faux.fauxAssistantMessage('Seen again.'));
  await bot.runtime.prompt('Start', 'followUp');
  await until(first.started, 'the bot is busy');
  // The photo's window check takes longer than the text's admission: the text must still wait its turn.
  await Promise.all([bot.runtime.prompt('', 'followUp', [image()]), bot.runtime.prompt('After the photo', 'followUp')]);
  first.open();
  await until(() => bot.requests.some(request => request.some(message => textOf(message) === 'After the photo')), 'both reach the model');
  await untilSettled(bot, 'the follow-ups ran');
  const users = bot.requests.at(-1)!.filter(message => message.role === 'user');
  const photo = users.findIndex(message => Array.isArray(message.content) && message.content.some(part => part.type === 'image'));
  const text = users.findIndex(message => textOf(message) === 'After the photo');
  assert.ok(photo > 0 && text > photo, `the photo (${photo}) comes before the text (${text})`);
});

test('a mirror reopened after a large image row keeps its cursor and its chain', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-bot-mirror-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, `${BOT.id}.jsonl`);
  const header = { id: BOT.id, cwd: dir, name: 'Fleet' };
  const mirror = new BotMirror(file, header);
  mirror.appendMessage(7, { role: 'assistant', content: [{ type: 'text', text: 'Ready.' }], timestamp: Date.parse('2026-11-22T10:00:00Z') });
  // A ~410k-character row, longer than any fixed tail the mirror could read: the relay restarts before the answer.
  mirror.appendMessage(8, { role: 'user', content: [image(largePng(310 * 1024))], timestamp: Date.now() });
  assert.ok(fs.statSync(file).size > 410_000);

  const reopened = new BotMirror(file, header);
  assert.equal(reopened.lastEntryId, 8, 'the cursor is kept');
  assert.equal(reopened.name, 'Fleet');
  reopened.appendMessage(9, { role: 'assistant', content: [{ type: 'text', text: 'A big picture.' }], timestamp: Date.parse('2026-11-22T10:05:00Z') });
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>);
  const ids = lines.slice(1).map(line => line.id);
  assert.deepEqual(ids, ['bot-0-name', 'bot-7', 'bot-8', 'bot-9'], 'nothing replayed');
  assert.equal(lines.at(-1)!.parentId, 'bot-8', 'one chain');
  assert.deepEqual(readBotMirrorHeader(file), header);
  assert.equal(lastBotTurn(file), '2026-11-22T10:05:00.000Z');
});

test('reopening a mirror and runtime restores lastModel without duplicate model_change and restores lastUsage for contextUsage and forced rollover', async t => {
  // Unit checks on BotMirror.lastModel across creation, model changes, renames and reopen.
  const mirrorDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-bot-mirror-model-'));
  t.after(() => fs.rmSync(mirrorDir, { recursive: true, force: true }));
  const mirrorFile = path.join(mirrorDir, `${BOT.id}.jsonl`);
  const mirrorHeader = { id: BOT.id, cwd: mirrorDir, name: 'Fleet' };
  const freshMirror = new BotMirror(mirrorFile, mirrorHeader);
  assert.equal(freshMirror.lastModel, '', 'brand-new mirror starts with empty lastModel');
  freshMirror.appendModelChange(2, 'faux', 'faux-1');
  assert.equal(freshMirror.lastModel, 'faux/faux-1');
  freshMirror.appendMessage(2, { role: 'assistant', content: [{ type: 'text', text: 'Hi.' }], timestamp: Date.now() });
  freshMirror.appendName(2, 'Fleet Prime');
  const reopenedMirror = new BotMirror(mirrorFile, mirrorHeader);
  assert.equal(reopenedMirror.lastModel, 'faux/faux-1', 'reopen scans past newer session_info and messages to restore lastModel');
  assert.equal(reopenedMirror.name, 'Fleet Prime');
  reopenedMirror.appendModelChange(3, 'faux', 'faux-2');
  reopenedMirror.appendMessage(3, { role: 'assistant', content: [{ type: 'text', text: 'Switched.' }], timestamp: Date.now() });
  assert.equal(new BotMirror(mirrorFile, mirrorHeader).lastModel, 'faux/faux-2', 'reopen picks the newest model_change');

  // Runtime restart: same model emits no duplicate model_change, restores contextUsage immediately, and enforces forceRolloverIfFull.
  let currentRow: BotRow = { ...BOT, model: 'faux/faux-1' };
  const bot = await openTestBot(t, noSessions, { contextWindow: 200_000, faux2ContextWindow: 100_000, row: () => currentRow });
  bot.respond(bot.faux.fauxAssistantMessage('First answer.'));
  await bot.runtime.prompt('Hello once', 'followUp');
  await until(() => said(bot, 'First answer.'), 'first turn completes');
  const usageBefore = bot.runtime.contextUsage();
  assert.ok(usageBefore && usageBefore.tokens > 0, 'usage recorded after first turn');
  assert.deepEqual(
    bot.mirrorLines().filter(line => line.type === 'model_change').map(line => `${String(line.provider)}/${String(line.modelId)}`),
    ['faux/faux-1'],
  );

  // Reopen on the same model: contextUsage is restored immediately before any turn, and next turn emits no duplicate model_change.
  await bot.reopen();
  assert.deepEqual(bot.runtime.contextUsage(), usageBefore, 'contextUsage is restored immediately after restart');
  bot.respond(bot.faux.fauxAssistantMessage('Filled to ~98k.'), bot.faux.fauxAssistantMessage('Short follow-up done.'));
  await bot.runtime.prompt(`Big payload ${'w'.repeat(380_000)}`, 'followUp');
  await until(() => said(bot, 'Filled to ~98k.'), 'second turn completes under 200k limit');
  await bot.runtime.prompt('Short follow-up.', 'followUp');
  await until(() => said(bot, 'Short follow-up done.'), 'short turn keeps latest request small');
  assert.equal(bot.mirrorLines().filter(line => line.customType === 'bot-context-window').length, 0, 'under 200k limit does not roll over yet');
  assert.deepEqual(
    bot.mirrorLines().filter(line => line.type === 'model_change').map(line => `${String(line.provider)}/${String(line.modelId)}`),
    ['faux/faux-1'],
    'restarting on the same model emits no duplicate model_change',
  );

  // Reopen onto faux-2 (100k context window): restored ~98k tokens is >=97% hard limit, so contextUsage shows >=97% and next prompt force-rolls over first.
  currentRow = { ...BOT, model: 'faux/faux-2' };
  await bot.reopen();
  const usageAfterSwitch = bot.runtime.contextUsage();
  assert.ok(usageAfterSwitch && usageAfterSwitch.contextWindow === 100_000 && usageAfterSwitch.percent >= 97,
    `expected restored usage >=97% of 100k after restart, got ${JSON.stringify(usageAfterSwitch)}`);

  bot.respond(bot.faux.fauxAssistantMessage('Answered in window 2.'));
  await bot.runtime.prompt('Continue after restart', 'followUp');
  await until(() => said(bot, 'Answered in window 2.'), 'prompt after restart answered');
  assert.equal(bot.mirrorLines().filter(line => line.customType === 'bot-context-window').length, 1, 'forceRolloverIfFull closed window 1 immediately after restart');
  const postRestartReq = bot.requests.at(-1)!;
  assert.match(textOf(postRestartReq.find(message => message.role === 'user')), /^\[Context window 2\./, 'prompt ran in fresh window 2');
  assert.deepEqual(
    bot.mirrorLines().filter(line => line.type === 'model_change').map(line => `${String(line.provider)}/${String(line.modelId)}`),
    ['faux/faux-1', 'faux/faux-2'],
    'real model change across restart still emits model_change',
  );

  // Reopening when the newest entry is pi.reset (empty fresh window) restores lastUsage = 0 (contextUsage() === null), not window 1's usage.
  const resetBot = await openTestBot(t, noSessions, { contextWindow: 100_000 });
  resetBot.respond(resetBot.faux.fauxAssistantMessage('Spiked past 97%.'));
  await resetBot.runtime.prompt(`Huge spike ${'w'.repeat(380_000)}`, 'followUp');
  await until(() => resetBot.mirrorLines().some(line => line.customType === 'bot-context-window'), 'forced rollover writes pi.reset');
  await resetBot.reopen();
  assert.equal(resetBot.runtime.contextUsage(), null, 'restored usage stops at pi.reset boundary');
  resetBot.respond(resetBot.faux.fauxAssistantMessage('In fresh window.'));
  await resetBot.runtime.prompt('Hello window 2', 'followUp');
  await until(() => said(resetBot, 'In fresh window.'), 'window 2 turn completes');
  assert.equal(resetBot.mirrorLines().filter(line => line.type === 'model_change').length, 1, 'no duplicate model_change after reset + restart');

  // Lagging mirror: pi.reset is committed in SQLite, but the mirror JSONL crashed before flushing it.
  // Reopen must apply the initial durable watch snapshot before admitting input so usage is 0 and no extra window 3 opens.
  // Build past 97% across two turns so window 2's handoff stays well below 90% when quoting the second request.
  const laggingBot = await openTestBot(t, noSessions, { contextWindow: 100_000 });
  laggingBot.respond(
    laggingBot.faux.fauxAssistantMessage('First chunk done.'),
    laggingBot.faux.fauxAssistantMessage('Spiked past 97% before mirror crash.'),
  );
  await laggingBot.runtime.prompt(`Chunk one ${'w'.repeat(200_000)}`, 'followUp');
  await until(() => said(laggingBot, 'First chunk done.'), 'first chunk stays under limit');
  await laggingBot.runtime.prompt(`Chunk two ${'w'.repeat(170_000)}`, 'followUp');
  await until(() => laggingBot.mirrorLines().some(line => line.customType === 'bot-context-window'), 'forced rollover commits pi.reset');
  await laggingBot.runtime.close();
  // Drop the last mirror line (bot-context-window) so mirror.lastEntryId points to window 1's >97% assistant entry.
  const rawMirror = fs.readFileSync(laggingBot.mirrorPath, 'utf8').trimEnd().split('\n');
  assert.equal((JSON.parse(rawMirror.at(-1)!) as Record<string, unknown>).customType, 'bot-context-window');
  fs.writeFileSync(laggingBot.mirrorPath, `${rawMirror.slice(0, -1).join('\n')}\n`);

  await laggingBot.reopen();
  assert.equal(laggingBot.runtime.contextUsage(), null, 'initial durable snapshot cleared stale usage before returning');
  assert.equal(laggingBot.mirrorLines().filter(line => line.customType === 'bot-context-window').length, 1, 'initial snapshot caught up the lagging mirror');
  laggingBot.respond(laggingBot.faux.fauxAssistantMessage('Answered in window 2 without extra rollover.'));
  await laggingBot.runtime.prompt('Next prompt after lagging restart', 'followUp');
  await until(() => said(laggingBot, 'Answered in window 2 without extra rollover.'), 'prompt answered in window 2');
  assert.equal(laggingBot.mirrorLines().filter(line => line.customType === 'bot-context-window').length, 1, 'no needless window 3 rollover');
});

test('the notebook reader returns the latest saved context notes without starting a bot', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-bot-notebook-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const botsDir = path.join(dir, 'bots');
  assert.equal(readBotNotebook(BOT.id, dir), '');
  assert.equal(fs.existsSync(botsDir), false);

  const bot = await openTestBot(t, noSessions, { botsDir });
  assert.equal(readBotNotebook(BOT.id, dir), '');
  bot.respond(
    toolCall(bot, 'context_notes', { action: 'write', text: '## Tasks\n- first' }),
    toolCall(bot, 'context_notes', { action: 'patch', ops: [{ op: 'append_section', heading: 'Tasks', text: '- second' }] }),
    bot.faux.fauxAssistantMessage('Saved.'),
  );
  await bot.runtime.prompt('Save notes.', 'followUp');
  await until(() => said(bot, 'Saved.'), 'notebook saved');
  assert.equal(readBotNotebook(BOT.id, dir), '## Tasks\n- first\n- second');
  await bot.reopen(() => assert.equal(readBotNotebook(BOT.id, dir), '## Tasks\n- first\n- second'));
});

test('the notebook reader reads a store an earlier pi-durable wrote, before its relay reopens and migrates it', t => {
  // The fixture predates pi-durable 1.8's schema 3: its document kinds are JSON string literals.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-bot-notebook-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'bots', BOT.id), { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'bot-before-codemode', 'durable.sqlite'), path.join(dir, 'bots', BOT.id, 'durable.sqlite'));
  assert.equal(readBotNotebook(BOT.id, dir), 'beelink is the hub.');
});

test('context_notes supports atomic patch, section read, and over-cap byte-deficit breakdowns while preserving read/write', async t => {
  const bot = await openTestBot(t, noSessions);
  const initial = '## Status\nGreen.\n\n## Tasks\n- one\n- two\n\n## Scratch\nold stuff';
  const initialBytes = Buffer.byteLength(initial, 'utf8');
  const overWrite = `## Huge\n${'a'.repeat(12_000)}\n\n## Extra\n${'b'.repeat(5_000)}`;
  const overWriteBytes = Buffer.byteLength(overWrite, 'utf8');

  bot.respond(
    // 0: legacy read on empty notebook
    toolCall(bot, 'context_notes', { action: 'read' }),
    // 1: legacy write
    toolCall(bot, 'context_notes', { action: 'write', text: initial }),
    // 2: legacy full read
    toolCall(bot, 'context_notes', { action: 'read' }),
    // 3: read single section
    toolCall(bot, 'context_notes', { action: 'read', section: 'Tasks' }),
    // 4: read missing section fails loudly with existing headings
    toolCall(bot, 'context_notes', { action: 'read', section: 'Nope' }),
    // 5: atomic patch exercising all 5 ops
    toolCall(bot, 'context_notes', {
      action: 'patch',
      ops: [
        { op: 'replace_section', heading: 'Status', text: 'All green on tycho.' },
        { op: 'append_section', heading: 'Tasks', text: '- three' },
        { op: 'add_section', heading: 'Hosts', text: 'beelink, tycho', after: 'Status' },
        { op: 'delete_section', heading: 'Scratch' },
        { op: 'replace_text', find: '- two', text: '- two (done)' },
      ],
    }),
    // 6: read full notebook after patch
    toolCall(bot, 'context_notes', { action: 'read' }),
    // 7: atomic failure: op 0 deletes Hosts, op 1 fails on missing heading -> nothing written
    toolCall(bot, 'context_notes', {
      action: 'patch',
      ops: [
        { op: 'delete_section', heading: 'Hosts' },
        { op: 'append_section', heading: 'Missing', text: 'boom' },
      ],
    }),
    // 8: verify Hosts still exists after failed patch
    toolCall(bot, 'context_notes', { action: 'read', section: 'Hosts' }),
    // 9: over-cap write refusal includes byte deficit and per-section sizes
    toolCall(bot, 'context_notes', { action: 'write', text: overWrite }),
    // 10: over-cap patch refusal includes byte deficit and per-section sizes, leaves notebook unchanged
    toolCall(bot, 'context_notes', {
      action: 'patch',
      ops: [{ op: 'append_section', heading: 'Hosts', text: 'x'.repeat(NOTEBOOK_MAX_BYTES) }],
    }),
    // 11: verify notebook unchanged after both over-cap refusals
    toolCall(bot, 'context_notes', { action: 'read', section: 'Hosts' }),
    // 12: roll over into window 2 (allowed because patch saved in window 1)
    toolCall(bot, 'new_context', { summary: 'Tested notebook patch' }),
    bot.faux.fauxAssistantMessage('Window 1 done.'),
    // Window 2: failed patch does NOT mark notebook saved; successful patch does.
    toolCall(bot, 'context_notes', { action: 'patch', ops: [{ op: 'delete_section', heading: 'NoSuch' }] }),
    toolCall(bot, 'new_context', { summary: 'Should be refused' }),
    toolCall(bot, 'context_notes', { action: 'patch', ops: [{ op: 'append_section', heading: 'Tasks', text: '- four' }] }),
    toolCall(bot, 'new_context', { summary: 'Saved via patch in window 2' }),
    bot.faux.fauxAssistantMessage('Window 2 done.'),
  );

  await bot.runtime.prompt('Exercise context_notes', 'followUp');
  await until(() => said(bot, 'Window 1 done.'), 'window 1 completes');

  const r1 = toolResults(bot);
  assert.equal(textOf(r1[0]), '(the notebook is empty)');
  assert.equal(r1[0].isError, false);
  assert.equal(textOf(r1[1]), `Saved (${initialBytes} of ${NOTEBOOK_MAX_BYTES} bytes). Your instructions show it from the next window on.`);
  assert.equal(textOf(r1[2]), initial);
  assert.equal(textOf(r1[3]), '## Tasks\n- one\n- two');
  assert.equal(r1[4].isError, true);
  assert.match(textOf(r1[4]), /"Nope" not found/);
  assert.match(textOf(r1[4]), /Existing headings: "Status", "Tasks", "Scratch"/);
  assert.equal(r1[5].isError, false);
  assert.match(textOf(r1[5]), /^Patched \(5 ops; \d+ of 16384 bytes\)\./);
  const expectedPatched = '## Status\nAll green on tycho.\n\n## Hosts\nbeelink, tycho\n\n## Tasks\n- one\n- two (done)\n- three';
  assert.equal(textOf(r1[6]), expectedPatched);
  assert.equal(r1[7].isError, true);
  assert.match(textOf(r1[7]), /ops\[1\] \(append_section\).*"Missing" not found/);
  assert.equal(textOf(r1[8]), '## Hosts\nbeelink, tycho', 'failed multi-op patch wrote nothing');
  assert.equal(r1[9].isError, true);
  assert.match(textOf(r1[9]), new RegExp(`${overWriteBytes} bytes is ${overWriteBytes - NOTEBOOK_MAX_BYTES} bytes over the ${NOTEBOOK_MAX_BYTES}-byte cap`));
  assert.match(textOf(r1[9]), /- Huge: \d+ bytes/);
  assert.match(textOf(r1[9]), /- Extra: \d+ bytes/);
  assert.equal(r1[10].isError, true);
  assert.match(textOf(r1[10]), /bytes over the 16384-byte cap/);
  assert.match(textOf(r1[10]), /- Hosts: \d+ bytes/);
  assert.match(textOf(r1[10]), /- Tasks: \d+ bytes/);
  assert.equal(textOf(r1[11]), '## Hosts\nbeelink, tycho', 'over-cap refusals left stored notebook intact');
  assert.equal(r1[12].isError, false);

  await bot.runtime.prompt('Continue in window 2', 'followUp');
  await until(() => said(bot, 'Window 2 done.'), 'window 2 completes');
  const r2 = toolResults(bot).slice(13);
  assert.equal(r2[0].isError, true, 'failed patch in window 2 errors');
  assert.equal(r2[1].isError, true, 'failed patch did not mark notebook saved for new_context');
  assert.match(textOf(r2[1]), /not saved your notebook in this window/);
  assert.equal(r2[2].isError, false, 'successful patch in window 2 succeeds');
  assert.equal(r2[3].isError, false, 'successful patch satisfies new_context');
});

test('context_notes tool description and parameters advertise patch and work from codemode scripts', async t => {
  const bot = await openTestBot(t, noSessions);
  bot.respond(
    script(bot, [
      'await tools.context_notes({ action: "patch", ops: [{ op: "add_section", heading: "Fleet", text: "beelink" }] });',
      'await tools.context_notes({ action: "patch", ops: [{ op: "append_section", heading: "Fleet", text: "tycho" }] });',
      'return { section: await tools.context_notes({ action: "read", section: "Fleet" }) };',
    ].join('\n')),
    bot.faux.fauxAssistantMessage('Patched from codemode.'),
  );

  await bot.runtime.prompt('Patch notebook in codemode', 'followUp');
  await until(() => said(bot, 'Patched from codemode.'), 'script run ends');

  const systemMsgs = bot.requests[0].filter(
    (message): message is import('@earendil-works/pi-ai').SystemMessage => message.role === 'system',
  );
  const toolDef = systemMsgs.flatMap(message => message.toolsAdded ?? []).find(tool => tool.name === 'context_notes');
  assert.ok(toolDef, 'context_notes tool is registered');
  assert.match(toolDef.description, /Prefer "patch"/);
  assert.match(toolDef.description, /read-replace-write/);

  // The model is offered context_notes itself, so its declaration is the tool definition, not the codemode section.
  const parameters = JSON.stringify(toolDef.parameters);
  assert.match(parameters, /"patch"/);
  assert.match(parameters, /"section"/);
  for (const opName of ['replace_section', 'append_section', 'add_section', 'delete_section', 'replace_text']) {
    assert.ok(parameters.includes(opName), `context_notes parameters include ${opName}`);
  }

  const result = toolResults(bot)[0];
  assert.equal(result.isError, false);
  assert.deepEqual(returned(result), { section: '## Fleet\nbeelink\ntycho' });
});

test('context_notes refuses mismatched action/field combinations and write without text without wiping the notebook', async t => {
  const bot = await openTestBot(t, noSessions);
  const keep = '## Status\nDo not wipe.';
  bot.respond(
    toolCall(bot, 'context_notes', { action: 'write', text: keep }),
    // Mixing write + ops must refuse and preserve existing notebook.
    toolCall(bot, 'context_notes', { action: 'write', ops: [{ op: 'append_section', heading: 'Status', text: 'more' }] }),
    // write without text must refuse.
    toolCall(bot, 'context_notes', { action: 'write' }),
    // write with both text and ops must refuse.
    toolCall(bot, 'context_notes', { action: 'write', text: 'x', ops: [{ op: 'delete_section', heading: 'Status' }] }),
    // read with ops must refuse.
    toolCall(bot, 'context_notes', { action: 'read', ops: [{ op: 'delete_section', heading: 'Status' }] }),
    // section on write or patch must refuse.
    toolCall(bot, 'context_notes', { action: 'write', text: 'x', section: 'Status' }),
    toolCall(bot, 'context_notes', { action: 'patch', section: 'Status', ops: [{ op: 'append_section', heading: 'Status', text: 'x' }] }),
    // Verify notebook is still intact.
    toolCall(bot, 'context_notes', { action: 'read' }),
    bot.faux.fauxAssistantMessage('Still intact.'),
  );

  await bot.runtime.prompt('Check argument guards', 'followUp');
  await until(() => said(bot, 'Still intact.'), 'argument guard turn finishes');

  const results = toolResults(bot);
  assert.equal(results[0].isError, false);
  assert.equal(results[1].isError, true);
  assert.match(textOf(results[1]), /"ops" is only valid with action "patch"/);
  assert.equal(results[2].isError, true);
  assert.match(textOf(results[2]), /"write" needs "text"/);
  assert.equal(results[3].isError, true);
  assert.match(textOf(results[3]), /"ops" is only valid with action "patch"/);
  assert.equal(results[4].isError, true);
  assert.match(textOf(results[4]), /"ops" is only valid with action "patch"/);
  assert.equal(results[5].isError, true);
  assert.match(textOf(results[5]), /"section" is only valid with action "read"/);
  assert.equal(results[6].isError, true);
  assert.match(textOf(results[6]), /"section" is only valid with action "read"/);
  assert.equal(results[7].isError, false);
  assert.equal(textOf(results[7]), keep, 'none of the refused calls wiped or altered the notebook');
});

test('worker close cleans only the owning local checkout across restart; remote, mismatched or ambiguous resolution keeps it', async t => {
  const originalHome = process.env.HOME;
  t.after(() => { if (originalHome === undefined) delete process.env.HOME; else process.env.HOME = originalHome; });
  for (const resolution of ['local', 'peer', 'wrong cwd', 'wrong id', 'unknown activity']) {
    const host = resolution === 'peer' ? 'peer' : null;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-wt-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    process.env.HOME = dir;
    const repo = path.join(dir, 'repo');
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'base', '--allow-empty']);
    const tree = await prepareSessionWorktree(repo, { branch: 'worker', base: 'main' });
    let active = true;
    let resolves = 0;
    const logs: string[] = [];
    const bot = await openTestBot(t, async args => {
      if (args[0] === 'spawn') return JSON.stringify({ sessionId: WORKER_ID, worktree: tree });
      if (args[0] === 'close') { active = false; return '{"ok":true}'; }
      if (args[0] === 'resolve') {
        resolves++;
        return JSON.stringify({ host, session: { id: !active && resolution === 'wrong id' ? 'other' : WORKER_ID,
          cwd: !active && resolution === 'wrong cwd' ? repo : tree.path,
          isActive: !active && resolution === 'unknown activity' ? undefined : active } });
      }
      throw new Error(`unexpected ${args[0]}`);
    }, { log: message => logs.push(message) });
    bot.respond(toolCall(bot, 'spawn_worker', { name: 'builder', brief: 'Build.', ...(host ? { host } : {}), cwd: repo,
      worktree: { branch: tree.branch }, report: 'none' }), bot.faux.fauxAssistantMessage('Spawned.'));
    await bot.runtime.prompt('Start builder', 'followUp');
    await until(() => said(bot, 'Spawned.'), 'worker recorded');
    await bot.reopen();
    const before = resolves;
    bot.respond(toolCall(bot, 'sessions', { action: 'close', ref: host ? `${host}/${WORKER_ID}` : WORKER_ID }),
      bot.faux.fauxAssistantMessage('Closed.'));
    await bot.runtime.prompt('Close builder', 'followUp');
    await until(() => said(bot, 'Closed.') && resolves > before && !active, 'worker closed');
    if (resolution !== 'local') {
      const diagnostic = host ? `cleanup belongs on ${host}` : resolution === 'wrong cwd' ? 'local checkout ownership not confirmed' : 'unconfirmed worker identity or activity';
      await until(() => logs.some(line => line.includes(diagnostic)), `observed refusal for ${resolution}`);
      assert.ok(fs.existsSync(tree.path), `${resolution} cannot authorize deletion`);
    } else await until(() => !fs.existsSync(tree.path), 'persisted checkout removed');
    assert.deepEqual(reportsOf(bot), []);
  }
});

test('spawn_worker worktree passes CLI flags, preserves result prefix with path/branch/warnings, declares worktree, and refuses missing cwd or old peer', async t => {
  const spawnCalls: string[][] = [];
  let failOldPeer = false;
  const port: SessionsPort = async args => {
    if (args[0] === 'spawn') {
      spawnCalls.push(args);
      if (failOldPeer) {
        throw new Error('pi-dish-sessions spawn failed: cannot create worktree: tycho does not support server-side worktree creation (update pi-dish there, or set up the git worktree yourself before spawning)');
      }
      const branch = args[args.indexOf('--worktree-branch') + 1];
      const wtPath = args.includes('--worktree-path')
        ? args[args.indexOf('--worktree-path') + 1]
        : `/workspace/pi-dish-${branch.replace(/\//g, '-')}`;
      return JSON.stringify({
        sessionId: WORKER_ID,
        harness: 'pi',
        worktree: {
          path: wtPath,
          branch,
          base: args.includes('--worktree-base') ? args[args.indexOf('--worktree-base') + 1] : 'origin/main',
          warnings: ['npm ci --allow-remote=root failed (exit 1)'],
        },
      });
    }
    throw new Error(`unexpected ${args[0]}`);
  };
  const bot = await openTestBot(t, port, { pollMs: { first: 60_000, max: 60_000 } });
  bot.respond(
    // 1. Direct call with worktree + warnings.
    toolCall(bot, 'spawn_worker', {
      name: 'wt-worker',
      host: 'tycho',
      cwd: '/workspace/pi-dish',
      brief: 'Fix the bug in the worktree.',
      report: 'none',
      worktree: { branch: 'feat/wt-fix', base: 'origin/main', path: '/workspace/pi-dish-custom' },
    }),
    // 2. Missing cwd with worktree must refuse without calling sessions.
    toolCall(bot, 'spawn_worker', {
      name: 'no-cwd-wt',
      brief: 'Should refuse.',
      worktree: { branch: 'feat/no-cwd' },
    }),
    // 3. Codemode script receives structured worktree output.
    script(bot, 'return await tools.spawn_worker({ name: "cm-wt", cwd: "/workspace/pi-dish", brief: "Check", report: "none", worktree: { branch: "feat/cm" } });'),
    bot.faux.fauxAssistantMessage('Done with worktrees.'),
  );

  await bot.runtime.prompt('Test worktree spawns', 'followUp');
  await until(() => said(bot, 'Done with worktrees.'), 'worktree turn finishes');

  // Verify codemode section keeps every tool inline under 3000 tokens and declares worktree on spawn_worker.
  const systemMsgs = bot.requests[0].filter(
    (message): message is import('@earendil-works/pi-ai').SystemMessage => message.role === 'system',
  );
  // The model is offered spawn_worker itself: its definition declares worktree, and the codemode section names what a
  // script call resolves to.
  const spawnDef = systemMsgs.flatMap(message => message.toolsAdded ?? []).find(tool => tool.name === 'spawn_worker');
  assert.ok(spawnDef, 'spawn_worker tool is registered');
  const worktree = JSON.stringify(spawnDef.parameters).match(/"worktree":(\{.*?"required":\[[^\]]*\])/)?.[1] ?? '';
  for (const field of ['"branch":', '"base":', '"path":', '"required":["branch"]']) assert.ok(worktree.includes(field), `${field} in ${worktree}`);
  const cmBlock = systemMsgs.map(message => message.sections?.codemode).find((section): section is string => typeof section === 'string') ?? '';
  assert.ok(cmBlock.includes('`tools.spawn_worker()` to `{ ref, name, host, report?, worktree?: { path, branch, warnings? } }`'), cmBlock);

  // 1. Direct call argv and result text keep exact "Started worker ... Ref: ..." prefix + append worktree & warning.
  assert.equal(spawnCalls.length, 2, 'only the two valid worktree spawns called sessions CLI');
  assert.equal(spawnCalls[0][spawnCalls[0].indexOf('--worktree-branch') + 1], 'feat/wt-fix');
  assert.equal(spawnCalls[0][spawnCalls[0].indexOf('--worktree-base') + 1], 'origin/main');
  assert.equal(spawnCalls[0][spawnCalls[0].indexOf('--worktree-path') + 1], '/workspace/pi-dish-custom');
  const results = toolResults(bot);
  assert.equal(results[0].isError, false);
  const directText = textOf(results[0]);
  assert.match(directText, new RegExp(`^Started worker "wt-worker" \\(pi on tycho\\)\\. Ref: tycho/${WORKER_ID.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.`));
  assert.match(directText, /Worktree: \/workspace\/pi-dish-custom \(branch feat\/wt-fix\)\./);
  assert.match(directText, /Warnings: npm ci --allow-remote=root failed \(exit 1\)\./);

  // 2. Missing cwd refused before CLI invocation.
  assert.equal(results[1].isError, true);
  assert.match(textOf(results[1]), /worktree requires cwd inside a git repository/i);

  // 3. Codemode structured output includes worktree path, branch, and warnings.
  assert.equal(results[2].isError, false);
  assert.deepEqual(returned(results[2]), {
    ref: WORKER_ID,
    name: 'cm-wt',
    host: null,
    report: 'none',
    worktree: {
      path: '/workspace/pi-dish-feat-cm',
      branch: 'feat/cm',
      warnings: ['npm ci --allow-remote=root failed (exit 1)'],
    },
  });

  // 4. Older peer refusal propagates cleanly to the bot telling it to set up the worktree itself.
  failOldPeer = true;
  bot.respond(
    toolCall(bot, 'spawn_worker', {
      name: 'old-peer-wt',
      host: 'tycho',
      cwd: '/workspace/pi-dish',
      brief: 'Try old peer.',
      worktree: { branch: 'feat/old-peer' },
    }),
    bot.faux.fauxAssistantMessage('Understood, I will set up the worktree myself.'),
  );
  await bot.runtime.prompt('Spawn on old peer', 'followUp');
  await until(() => said(bot, 'Understood, I will set up the worktree myself.'), 'old peer turn finishes');
  const oldPeerResult = toolResults(bot).at(-1);
  assert.equal(oldPeerResult?.isError, true);
  assert.match(textOf(oldPeerResult), /does not support server-side worktree creation/i);
  assert.match(textOf(oldPeerResult), /set up the git worktree yourself/i);
});

test('spawn_worker fails loudly with session ref when worktree metadata is missing, and mentions branch/path on cut-off replay', async t => {
  let mode: 'missing-worktree' | 'hang-once' = 'missing-worktree';
  let hangStarted: (() => void) | null = null;
  let releaseHang: (error: Error) => void = () => {};
  const hung = new Promise<void>(resolve => { hangStarted = resolve; });
  let spawnCalls = 0;
  const spawnSignals: (AbortSignal | undefined)[] = [];

  const port: SessionsPort = async (args, signal) => {
    if (args[0] !== 'spawn') throw new Error(`unexpected ${args[0]}`);
    spawnCalls++;
    spawnSignals.push(signal);
    if (mode === 'missing-worktree') {
      return JSON.stringify({ sessionId: 'orphan-wt-session', harness: 'pi' });
    }
    hangStarted?.();
    return await new Promise<string>((_resolve, reject) => {
      releaseHang = reject;
    });
  };

  const bot = await openTestBot(t, port, { pollMs: { first: 60_000, max: 60_000 } });
  bot.respond(
    toolCall(bot, 'spawn_worker', {
      name: 'missing-wt-meta',
      host: 'tycho',
      cwd: '/workspace/pi-dish',
      brief: 'Work in worktree.',
      worktree: { branch: 'feat/no-meta' },
    }),
    bot.faux.fauxAssistantMessage('Noted missing worktree metadata.'),
  );
  await bot.runtime.prompt('Test missing worktree metadata', 'followUp');
  await until(() => said(bot, 'Noted missing worktree metadata.'), 'missing worktree turn ends');
  const missingResult = toolResults(bot).at(-1);
  assert.equal(missingResult?.isError, true);
  assert.match(textOf(missingResult), /without worktree metadata/i);
  assert.match(textOf(missingResult), /tycho\/orphan-wt-session/);

  // DO 4: cut-off worktree spawn replay warns that branch may already exist at path.
  mode = 'hang-once';
  bot.respond(
    toolCall(bot, 'spawn_worker', {
      name: 'cutoff-wt',
      cwd: '/workspace/pi-dish',
      brief: 'Cut off mid-spawn.',
      worktree: { branch: 'feat/cutoff', path: '/workspace/pi-dish-cutoff' },
    }),
    bot.faux.fauxAssistantMessage('Cut-off handled.'),
  );
  await bot.runtime.prompt('Start cut-off worktree spawn', 'followUp');
  await hung;
  const reopening = bot.reopen();
  await new Promise(resolve => setTimeout(resolve, 25));
  releaseHang(new Error('stopped'));
  await reopening;
  await until(() => said(bot, 'Cut-off handled.'), 'replayed cut-off spawn settles');
  const cutoffResult = toolResults(bot).at(-1);
  assert.equal(cutoffResult?.isError, true);
  assert.match(textOf(cutoffResult), /Branch "feat\/cutoff" may already exist at \/workspace\/pi-dish-cutoff; reuse it or choose a new branch name\./);
  assert.equal(spawnCalls, 2, 'replayed cut-off spawn did not invoke CLI a second time');
  assert.deepEqual(spawnSignals, [undefined, undefined], 'spawn does not forward turn abortSignal to the CLI');
});

test('sessions load exposes GPUs, privacy-minimal activity, and ownerBusy in structured output and codemode schema', async t => {
  const GB = 1024 ** 3, MIB = 1024 ** 2;
  const fullHealth = {
    sampledAt: '2026-12-04T00:00:00.000Z', uptimeSec: 60, platform: 'linux', arch: 'x64',
    cpu: { cores: 32, model: 'fixture', utilization: 0.25, windowMs: 2000, load: [1.5, 1.0, 0.5] },
    memory: { totalBytes: 64 * GB, availableBytes: 32 * GB },
    disk: { path: '~', totalBytes: 1000 * GB, availableBytes: 600 * GB },
    gpus: [{
      name: 'NVIDIA GeForce RTX 5090', utilization: 0.39,
      memory: { totalBytes: 32607 * MIB, availableBytes: (32607 - 7155) * MIB },
      temperatureC: 45, powerWatts: 170.3,
    }],
    activity: { known: true, idleSeconds: 15, fullscreenOrGame: true, reason: 'steam-game' },
    ownerBusy: true,
    sessions: { live: 3, working: 1, waiting: 0, subagents: 0, byHarness: {} },
  };
  const unknownHealth = {
    sampledAt: '2026-12-04T00:00:00.000Z', uptimeSec: 60, platform: 'linux', arch: 'x64',
    cpu: { cores: 16, model: 'fixture', utilization: 0.05, windowMs: 2000, load: [0.2, 0.1, 0.1] },
    memory: { totalBytes: 32 * GB, availableBytes: 24 * GB },
    disk: { path: '~', totalBytes: 500 * GB, availableBytes: 400 * GB },
    gpus: [],
    activity: { known: false },
    sessions: { live: 0, working: 0, waiting: 0, subagents: 0, byHarness: {} },
  };
  const port: SessionsPort = async args => {
    if (args[0] === 'load') {
      const hostIdx = args.indexOf('--host');
      const target = hostIdx >= 0 ? args[hostIdx + 1] : null;
      if (args.includes('--json')) return JSON.stringify(target === 'tycho' ? unknownHealth : fullHealth);
      return target === 'tycho'
        ? 'tycho\t0 live, 0 working\tcpu 5% load 0.20/16\tmem 25% of 32.0G\tdisk 20% of 500G\n'
        : '(self)\t3 live, 1 working\tcpu 25% load 1.50/32\tmem 50% of 64.0G\tdisk 40% of 1000G\tgpu NVIDIA GeForce RTX 5090 39% 7155/32607MiB 45C 170W\towner busy (idle 15s, steam-game)\n';
    }
    throw new Error(`unexpected ${args.join(' ')}`);
  };
  const bot = await openTestBot(t, port, { pollMs: { first: 60_000, max: 60_000 } });
  bot.respond(
    script(bot, 'return { self: await tools.sessions({ action: "load" }), tycho: await tools.sessions({ action: "load", host: "tycho" }), api: await api("sessions") };'),
    bot.faux.fauxAssistantMessage('Checked host load.'),
  );
  await bot.runtime.prompt('Check desktop and tycho load', 'followUp');
  await until(() => said(bot, 'Checked host load.'), 'load script finishes');

  const systemMsgs = bot.requests[0].filter(
    (message): message is import('@earendil-works/pi-ai').SystemMessage => message.role === 'system',
  );
  const cmBlock = systemMsgs.map(message => message.sections?.codemode).find((section): section is string => typeof section === 'string') ?? '';
  assert.match(cmBlock, /\{ action: "load", host\?, [^}]*gpus\?, activity\?, ownerBusy\? \}/, 'a script call resolves to the load fields');

  const res = toolResults(bot)[0];
  assert.equal(res.isError, false);
  const parsed = returned(res) as Record<string, Record<string, unknown>>;
  // Nested result fields are left out of the section; a script looks them up with api().
  const declared = String(parsed.api);
  for (const field of ['ownerBusy?: boolean', 'vramUsedMiB?: number', 'fullscreenOrGame?: boolean']) assert.ok(declared.includes(field), field);
  assert.deepEqual(parsed.self, {
    action: 'load',
    live: 3, working: 1, cpuPercent: 25, load1: 1.5, cores: 32, memoryUsedPercent: 50, diskUsedPercent: 40,
    gpus: [{
      name: 'NVIDIA GeForce RTX 5090', utilizationPercent: 39,
      vramUsedMiB: 7155, vramTotalMiB: 32607, temperatureC: 45, powerWatts: 170.3,
    }],
    activity: { known: true, idleSeconds: 15, fullscreenOrGame: true, reason: 'steam-game' },
    ownerBusy: true,
  });
  assert.deepEqual(parsed.tycho, {
    action: 'load', host: 'tycho',
    live: 0, working: 0, cpuPercent: 5, load1: 0.2, cores: 16, memoryUsedPercent: 25, diskUsedPercent: 20,
    activity: { known: false },
  });
  assert.equal('gpus' in parsed.tycho, false, 'absent/empty GPUs omitted');
  assert.equal('ownerBusy' in parsed.tycho, false, 'unknown activity omits ownerBusy');
});

/** Multi-worker sessions fixture for review-gate chain tests. */
function reviewGatePool(opts: {
  onSpawn?: (args: string[], index: number, signal?: AbortSignal) => Promise<Record<string, unknown> | void> | Record<string, unknown> | void;
} = {}) {
  interface Slot {
    id: string;
    host: string | null;
    ref: string;
    active: boolean;
    busy: boolean;
    ask: boolean;
    messages: Record<string, unknown>[];
  }
  const byRef = new Map<string, Slot>();
  const spawned: { args: string[]; slot: Slot }[] = [];
  const closed: string[] = [];
  const port: SessionsPort = async (args, signal) => {
    if (args[0] === 'spawn') {
      const idx = spawned.length;
      const custom = await opts.onSpawn?.(args, idx, signal);
      const id = `2026-12-10T09-00-0${idx}-000Z_01a25f0${idx}-1111-4222-8333-444455556666`;
      const hostIdx = args.indexOf('--host');
      const host = hostIdx >= 0 ? args[hostIdx + 1] : null;
      const ref = host ? `${host}/${id}` : id;
      const harnessIdx = args.indexOf('--harness');
      const harness = harnessIdx >= 0 ? args[harnessIdx + 1] : 'pi';
      const wtIdx = args.indexOf('--worktree-branch');
      const slot: Slot = { id, host, ref, active: true, busy: true, ask: false, messages: [{ role: 'user', content: 'brief' }] };
      byRef.set(ref, slot);
      byRef.set(id, slot);
      spawned.push({ args, slot });
      return JSON.stringify({
        sessionId: id, harness,
        ...(wtIdx >= 0 ? { worktree: { path: `/tmp/wt-${idx}`, branch: args[wtIdx + 1] } } : {}),
        ...(custom ?? {}),
      });
    }
    const slot = byRef.get(args[1]);
    if (args[0] === 'resolve') {
      if (!slot) throw new Error(`Session not found: ${args[1]}`);
      return JSON.stringify({ host: slot.host, session: { id: slot.id, isActive: slot.active, turnInProgress: slot.busy, askPending: slot.ask } });
    }
    if (args[0] === 'show') {
      if (!slot) throw new Error(`Session not found: ${args[1]}`);
      return JSON.stringify({ totalMessages: slot.messages.length, messages: slot.messages.slice(-1) });
    }
    if (args[0] === 'close') {
      if (slot) { slot.active = false; slot.busy = false; }
      closed.push(args[1]);
      return '{"ok":true}';
    }
    throw new Error(`unexpected ${args.join(' ')}`);
  };
  return {
    port, spawned, closed,
    answer(slot: Slot, text: string, extra: Record<string, unknown> = { stopReason: 'stop' }) {
      slot.messages.push({ role: 'assistant', content: [{ type: 'text', text }], ...extra });
      slot.busy = false;
    },
  };
}

test('review-gate chain spawns reviewer without waking bot, wakes on verdict with context, owns reviewer, and wakes on 2nd author report', async t => {
  const pool = reviewGatePool();
  const bot = await openTestBot(t, pool.port);
  let verdictContext: Message[] = [];
  bot.respond(
    toolCall(bot, 'spawn_worker', {
      name: 'feat-author',
      brief: 'Implement the feature and push to feat/gate.',
      host: 'desktop',
      cwd: '/repo/pi-dish',
      harness: 'omp',
      worktree: { branch: 'feat/gate' },
      review: {
        name: 'opus-rev',
        harness: 'omp',
        model: 'anthropic/claude-opus-5-5',
        host: 'desktop',
        cwd: '/repo/pi-dish',
        thinking: 'high',
        brief: 'Review {{branch}} @ {{sha}} (author {{author}}, wt {{worktree}}):\n{{report}}',
      },
    }),
    bot.faux.fauxAssistantMessage('Started author with review gate.'),
    (context) => {
      verdictContext = [...context.messages];
      const reviewerRef = pool.spawned[1]!.slot.ref;
      return bot.faux.fauxAssistantMessage([bot.faux.fauxToolCall('sessions', { action: 'close', ref: reviewerRef })], { stopReason: 'toolUse' });
    },
    bot.faux.fauxAssistantMessage('Closed reviewer after BLOCK.'),
    relay(bot),
  );

  await bot.runtime.prompt('Build feature with review gate', 'followUp');
  await until(() => said(bot, 'Started author with review gate.'), 'author spawn turn completes');
  assert.equal(pool.spawned.length, 1);
  const authorArgs = pool.spawned[0]!.args;
  const authorPrompt = authorArgs[authorArgs.indexOf('--prompt') + 1];
  assert.match(authorPrompt, /STATUS: ready-for-review\nBRANCH: feat\/gate\nCOMMIT:/);
  assert.match(textOf(toolResults(bot)[0]), /^Started worker "feat-author" \(omp on desktop\)\. Ref: desktop\/.*Review gate attached: reviewer "opus-rev"/);

  const runsBeforeAuthorReport = bot.events.filter(event => event.event === 'agent_start').length;
  const requestsBeforeAuthorReport = bot.requests.length;

  // Author commits and stops cleanly with valid header, OMP prompt-syntax payloads, and a surrogate pair across the 8000-char boundary.
  const payload = 'STATUS: ready-for-review\nBRANCH: feat/gate\nCOMMIT: DeadBeef1234\n\nCost $19-$29 ($&) literal {{sha}} ^opus @/etc/passwd +10k ultrathink\n^sonnet ';
  const padded = `${payload}${'a'.repeat(8000 - payload.length - 1)}\u{1F680}tail`;
  pool.answer(pool.spawned[0]!.slot, padded);
  await until(() => pool.spawned.length === 2, 'review gate spawns reviewer');
  await until(() => reportsOf(bot).length === 1, 'quiet review-gate note lands in mirror');
  await severalPolls();

  // Zero bot turn started for the author's ready-for-review report!
  assert.equal(bot.events.filter(event => event.event === 'agent_start').length, runsBeforeAuthorReport, 'no bot turn on author ready-for-review');
  assert.equal(bot.requests.length, requestsBeforeAuthorReport, 'no LLM request on author ready-for-review');

  // Verify reviewer spawn flags, OMP escaping, caret safety, and code-point boundary cut.
  const revArgs = pool.spawned[1]!.args;
  assert.match(revArgs[revArgs.indexOf('--name') + 1], /^opus-rev · [0-9a-f]{8}$/);
  assert.equal(revArgs[revArgs.indexOf('--harness') + 1], 'omp');
  assert.equal(revArgs[revArgs.indexOf('--model') + 1], 'anthropic/claude-opus-5-5');
  assert.equal(revArgs[revArgs.indexOf('--host') + 1], 'desktop');
  assert.equal(revArgs[revArgs.indexOf('--cwd') + 1], '/repo/pi-dish');
  assert.equal(revArgs[revArgs.indexOf('--thinking-level') + 1], 'high');
  const revPrompt = revArgs[revArgs.indexOf('--prompt') + 1];
  assert.equal(/(^|\s)\^/.test(revPrompt), false, 'reviewer --prompt never matches /(^|\\s)\\^/');
  assert.ok(revPrompt.includes('\\^opus \\@/etc/passwd \\+10k \\ultrathink\n\\^sonnet'), revPrompt.slice(0, 300));
  assert.ok(revPrompt.includes('Cost $19-$29 ($&) literal {{sha}}'), 'no $ or nested placeholder expansion');
  assert.ok(revPrompt.includes('[cut at 8000 characters;'), 'long report is cut');
  assert.equal(/[\uD800-\uDFFF]/.test(revPrompt), false, 'code-point boundary cut leaves no lone surrogate');

  // Quiet note carries reviewGate metadata in the mirror.
  const noteLine = bot.mirrorLines().find(line => line.customType === 'bot-worker-report');
  const noteDetails = (noteLine?.details ?? {}) as Record<string, unknown>;
  const rgDetails = (noteDetails.reviewGate ?? {}) as Record<string, unknown>;
  assert.equal(rgDetails.reviewerRef, pool.spawned[1]!.slot.ref);
  assert.equal(rgDetails.branch, 'feat/gate');
  assert.equal(rgDetails.commit, 'deadbeef1234');

  // Reviewer returns BLOCK -> MUST wake the bot, with context + quiet note already in model context.
  pool.answer(pool.spawned[1]!.slot, 'VERDICT: BLOCK\n\nFound a race.');
  await until(() => said(bot, 'Closed reviewer after BLOCK.'), 'bot wakes on reviewer verdict and closes reviewer');
  assert.equal(bot.events.filter(event => event.event === 'agent_start').length, runsBeforeAuthorReport + 1, 'reviewer verdict wakes bot');
  assert.ok(verdictContext.some(message => textOf(message).includes('Review gate spawned reviewer "opus-rev"')), 'quiet note is in bot context on next wake');
  assert.match(textOf(verdictContext.at(-1)), new RegExp(`Review gate for "feat-author" \\(${pool.spawned[0]!.slot.ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}, branch \`feat/gate\` @ \`deadbeef1234\`\\):[\\s\\S]*VERDICT: BLOCK`));
  assert.deepEqual(pool.closed, [pool.spawned[1]!.slot.ref], 'bot owns the auto-spawned reviewer and can close it');

  // Second report from author MUST wake the bot and never spawn a second reviewer.
  pool.answer(pool.spawned[0]!.slot, 'STATUS: ready-for-review\nBRANCH: feat/gate\nCOMMIT: cafebabe5678\n\nSecond push.');
  await until(() => bot.mirrorLines().some(line => line.type === 'message' && textOf(line.message).includes('Second push.')), 'second report wakes bot');
  assert.equal(pool.spawned.length, 2, 'second author report never spawns another reviewer');
});

test('review-gate validation and ambiguous/error/closed/missing-stopReason author reports wake the bot', async t => {
  const pool = reviewGatePool();
  const bot = await openTestBot(t, pool.port);
  bot.respond(
    toolCall(bot, 'spawn_worker', { name: 'bad-none', brief: 'x', report: 'none', review: { brief: 'Review {{sha}}' } }),
    toolCall(bot, 'spawn_worker', { name: 'bad-empty', brief: 'x', review: { brief: '   ' } }),
    toolCall(bot, 'spawn_worker', { name: 'bad-caret', brief: 'x', review: { brief: 'Review ^opus {{sha}}' } }),
    toolCall(bot, 'spawn_worker', { name: 'missing-sha', brief: 'x', review: { brief: 'Review {{sha}}' } }),
    toolCall(bot, 'spawn_worker', { name: 'missing-stop', brief: 'x', review: { brief: 'Review {{sha}}' } }),
    toolCall(bot, 'spawn_worker', { name: 'closed-author', brief: 'x', review: { brief: 'Review {{sha}}' } }),
    toolCall(bot, 'spawn_worker', { name: 'wrong-branch', brief: 'x', cwd: '/repo', worktree: { branch: 'feat/expected' }, review: { brief: 'Review {{sha}}' } }),
    bot.faux.fauxAssistantMessage('Spawned 4 gated authors.'),
    relay(bot),
    relay(bot),
    relay(bot),
    relay(bot),
  );

  await bot.runtime.prompt('Test refusals and ambiguous reports', 'followUp');
  await until(() => said(bot, 'Spawned 4 gated authors.'), 'initial spawn turn finishes');
  const results = toolResults(bot);
  assert.equal(results[0].isError, true);
  assert.match(textOf(results[0]), /review requires report: "all"/);
  assert.equal(results[1].isError, true);
  assert.match(textOf(results[1]), /review\.brief must be a non-empty template/);
  assert.equal(results[2].isError, true);
  assert.match(textOf(results[2]), /must not contain "\^"/);
  assert.equal(pool.spawned.length, 4, 'only the 4 valid authors spawned');

  // 1. Missing SHA.
  pool.answer(pool.spawned[0]!.slot, 'Committed on feat/a, forgot the SHA.');
  // 2. Valid header text, but missing raw stopReason (turnEnd synthesizes stop).
  pool.answer(pool.spawned[1]!.slot, 'STATUS: ready-for-review\nBRANCH: feat/b\nCOMMIT: deadbeef\n\nNo stopReason.', {});
  // 3. Valid header, but session closed/exited before report.
  pool.spawned[2]!.slot.active = false;
  pool.answer(pool.spawned[2]!.slot, 'STATUS: ready-for-review\nBRANCH: feat/c\nCOMMIT: deadbeef\n\nExited.');
  // 4. Branch does not match worktree branch.
  pool.answer(pool.spawned[3]!.slot, 'STATUS: ready-for-review\nBRANCH: feat/other\nCOMMIT: deadbeef\n\nWrong branch.');

  await until(() => bot.mirrorLines().filter(line => line.type === 'message' && textOf(line.message).startsWith('Relayed:')).length === 4, 'all 4 ambiguous reports wake the bot');
  await severalPolls();
  assert.equal(pool.spawned.length, 4, 'none of the ambiguous reports spawned a reviewer');
});

test('review-gate survives restart while author runs, and degrades cleanly to wake if interrupted mid-reviewer-spawn', async t => {
  // Part 1: restart while author runs -> still chains cleanly without waking bot.
  const pool1 = reviewGatePool();
  const bot1 = await openTestBot(t, pool1.port);
  bot1.respond(
    toolCall(bot1, 'spawn_worker', { name: 'survives', brief: 'Work.', review: { brief: 'Review {{branch}} @ {{sha}}' } }),
    bot1.faux.fauxAssistantMessage('Started survives.'),
  );
  await bot1.runtime.prompt('Start survives', 'followUp');
  await until(() => said(bot1, 'Started survives.'), 'author started');
  await bot1.reopen(() => {
    pool1.answer(pool1.spawned[0]!.slot, 'STATUS: ready-for-review\nBRANCH: feat/survive\nCOMMIT: 1234abcd\n\nPushed while down.');
  });
  await until(() => pool1.spawned.length === 2, 'reviewer spawns after restart');
  await until(() => reportsOf(bot1).length === 1, 'quiet note written after restart');
  await severalPolls();
  assert.equal(bot1.requests.length, 2, 'no extra bot turn after restart');

  // Part 2: restart right while reviewer spawn CLI is in flight -> never duplicates, wakes bot with warning.
  let releaseHang!: (error: Error) => void;
  let spawnEntered!: () => void;
  const entered = new Promise<void>(resolve => { spawnEntered = resolve; });
  let reviewSpawnAttempts = 0;
  const pool2 = reviewGatePool({
    onSpawn: (_args, idx, signal) => {
      if (idx === 1) {
        reviewSpawnAttempts++;
        spawnEntered();
        return new Promise<void>((_resolve, reject) => {
          releaseHang = reject;
          signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      }
      return undefined;
    },
  });
  const bot2 = await openTestBot(t, pool2.port);
  bot2.respond(
    toolCall(bot2, 'spawn_worker', { name: 'mid-spawn', brief: 'Work.', review: { name: 'rev-mid', brief: 'Review {{sha}}' } }),
    bot2.faux.fauxAssistantMessage('Started mid-spawn.'),
  );
  await bot2.runtime.prompt('Start mid-spawn', 'followUp');
  await until(() => said(bot2, 'Started mid-spawn.'), 'author started');
  pool2.answer(pool2.spawned[0]!.slot, 'STATUS: ready-for-review\nBRANCH: feat/mid\nCOMMIT: faceb00c\n\nPushed.');
  await entered;
  const reopening = bot2.reopen(() => { bot2.respond(relay(bot2)); });
  await new Promise(resolve => setTimeout(resolve, 25));
  releaseHang(new Error('aborted'));
  await reopening;
  await until(() => bot2.mirrorLines().some(line => line.type === 'message' && textOf(line.message).includes('was interrupted by a restart')), 'interrupted spawn wakes bot with warning');
  await severalPolls();
  assert.equal(reviewSpawnAttempts, 1, 'interrupted reviewer spawn is never retried automatically');
});

test('review-gate degrades to a normal wake naming dispatch when reviewer spawn fails, and marks gate degraded', async t => {
  const pool = reviewGatePool({
    onSpawn: (_args, idx) => {
      if (idx === 1) throw new Error('host unreachable');
      return undefined;
    },
  });
  const bot = await openTestBot(t, pool.port);
  bot.respond(
    toolCall(bot, 'spawn_worker', { name: 'fail-rev', brief: 'Work.', review: { name: 'broken-rev', brief: 'Review {{sha}}' } }),
    bot.faux.fauxAssistantMessage('Started fail-rev.'),
    relay(bot),
    relay(bot),
  );
  await bot.runtime.prompt('Start fail-rev', 'followUp');
  await until(() => said(bot, 'Started fail-rev.'), 'author started');
  pool.answer(pool.spawned[0]!.slot, 'STATUS: ready-for-review\nBRANCH: feat/fail\nCOMMIT: 9999aaaa\n\nCommitted.');
  await until(() => bot.mirrorLines().some(line => line.type === 'message' && textOf(line.message).includes('failed to spawn reviewer "broken-rev" (host unreachable)')), 'failed reviewer spawn wakes bot with detail');
  const wakeMsg = bot.mirrorLines().find(line => line.type === 'message' && textOf(line.message).includes('failed to spawn reviewer'));
  assert.match(textOf(wakeMsg?.message), /Look for "broken-rev · [0-9a-f]{8}" with the sessions tool before starting another\./);
  assert.equal(pool.spawned.length, 1, 'only author exists');

  // R10: verify gate state persisted as 'degraded' and a 2nd report wakes cleanly without repeating spawn warnings.
  const sqlite = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
  const dbPath = path.join(path.dirname(path.dirname(bot.mirrorPath)), 'durable.sqlite');
  await bot.reopen(() => {
    const db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    try {
      const row = db.prepare(
        `SELECT r.content FROM document_revisions r JOIN documents d ON d.id = r.document_id WHERE d.kind = 'bot.memory' ORDER BY r.seq DESC LIMIT 1`,
      ).get() as { content: string };
      const memory = JSON.parse(row.content) as { workers: Record<string, WorkerRecord> };
      const author = Object.values(memory.workers)[0];
      assert.equal(author?.reviewGate?.state, 'degraded');
    } finally { db.close(); }
  });
  pool.answer(pool.spawned[0]!.slot, 'Second update after failed spawn.');
  await until(() => bot.mirrorLines().some(line => line.type === 'message' && textOf(line.message).includes('Second update after failed spawn.')), '2nd report wakes bot');
  const secondMsg = bot.mirrorLines().find(line => line.type === 'message' && textOf(line.message).includes('Second update after failed spawn.'));
  assert.equal(textOf(secondMsg?.message).includes('review gate:'), false, 'degraded gate does not repeat spawn warning');
});

test('review-gate restart in report phase after spawn (R1) writes one quiet note with no turn, and requestId dedups reruns (R3)', async t => {
  const pool = reviewGatePool();
  const bot = await openTestBot(t, pool.port);
  bot.respond(
    toolCall(bot, 'spawn_worker', { name: 'r1-author', brief: 'Work.', review: { name: 'r1-rev', brief: 'Review {{sha}}' } }),
    bot.faux.fauxAssistantMessage('Started r1-author.'),
  );
  await bot.runtime.prompt('Start r1-author', 'followUp');
  await until(() => said(bot, 'Started r1-author.'), 'author started');
  const sqlite = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
  const dbPath = path.join(path.dirname(path.dirname(bot.mirrorPath)), 'durable.sqlite');
  let savedReportRecord = '';

  // Seed stored state as if crash occurred right after Commit 2 (gate 'spawned', watch in 'report' phase).
  await bot.reopen(() => {
    const db = new sqlite.DatabaseSync(dbPath);
    try {
      const rev = db.prepare(
        `SELECT r.document_id, r.seq, r.content FROM document_revisions r JOIN documents d ON d.id = r.document_id WHERE d.kind = 'bot.memory' ORDER BY r.seq DESC LIMIT 1`,
      ).get() as { document_id: number; seq: number; content: string };
      const memory = JSON.parse(rev.content) as { workers: Record<string, WorkerRecord> };
      const [dispatchId, author] = Object.entries(memory.workers)[0]!;
      const requestId = `worker-report:${dispatchId}:1`;
      author.reviewGate = {
        ...author.reviewGate!,
        state: 'spawned',
        reportRequestId: requestId,
        reviewerDispatchId: 'rev-dispatch-r1',
        reviewerRef: 'desktop/rev-r1-session',
        reviewerName: 'r1-rev',
        branch: 'feat/r1',
        commit: 'deadbeef1234',
      };
      db.prepare(`UPDATE document_revisions SET content = ? WHERE document_id = ? AND seq = ?`)
        .run(JSON.stringify(memory), rev.document_id, rev.seq);
      const taskRow = db.prepare(`SELECT id, record FROM tasks WHERE kind = 'bot.worker-watch' LIMIT 1`).get() as { id: number; record: string };
      const task = JSON.parse(taskRow.record) as Record<string, unknown>;
      task.state = {
        status: 'pending',
        checkpoint: {
          phase: 'report', report: `[worker report] "r1-author" (${author.ref}) finished.`, state: 'finished',
          requestId, since: 2, reports: 1, final: false, stopped: false,
        },
      };
      savedReportRecord = JSON.stringify(task);
      db.prepare(`UPDATE tasks SET status = 'pending', record = ? WHERE id = ?`).run(savedReportRecord, taskRow.id);
    } finally { db.close(); }
  });

  await until(() => reportsOf(bot).length === 1, 'R1 writes exactly one quiet note on reopen');
  await severalPolls();
  assert.equal(pool.spawned.length, 1, 'R1 does not spawn a duplicate reviewer');
  assert.equal(bot.events.filter(event => event.event === 'agent_start').length, 1, 'R1 starts no bot turn');
  assert.equal(reportsOf(bot).length, 1);
  assert.match(reportsOf(bot)[0], /Review gate spawned reviewer "r1-rev" \(desktop\/rev-r1-session\)/);

  // R3: replay the same report phase while the write submission for requestId is already committed.
  await bot.reopen(() => {
    const db = new sqlite.DatabaseSync(dbPath);
    try {
      const taskRow = db.prepare(`SELECT id FROM tasks WHERE kind = 'bot.worker-watch' LIMIT 1`).get() as { id: number };
      db.prepare(`UPDATE tasks SET status = 'pending', record = ? WHERE id = ?`).run(savedReportRecord, taskRow.id);
    } finally { db.close(); }
  });
  await until(() => {
    const db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    try {
      const row = db.prepare(`SELECT status FROM tasks WHERE kind = 'bot.worker-watch' LIMIT 1`).get() as { status: string };
      return row.status === 'sleeping';
    } finally { db.close(); }
  }, 'R3 watch returns to sleeping after deduped report');
  await severalPolls();
  assert.equal(reportsOf(bot).length, 1, 'R3 requestId dedup writes no duplicate note');
  assert.equal(bot.events.filter(event => event.event === 'agent_start').length, 1, 'R3 starts no bot turn');
});

test('ungated worker poll checkpoint omits answerText and stopReason', async t => {
  const pool = reviewGatePool();
  const bot = await openTestBot(t, pool.port);
  bot.respond(
    toolCall(bot, 'spawn_worker', { name: 'plain-worker', brief: 'Work without gate.' }),
    bot.faux.fauxAssistantMessage('Started plain-worker.'),
    relay(bot),
  );
  await bot.runtime.prompt('Start plain worker', 'followUp');
  await until(() => said(bot, 'Started plain-worker.'), 'plain worker started');

  const sqlite = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
  const dbPath = path.join(path.dirname(path.dirname(bot.mirrorPath)), 'durable.sqlite');
  await bot.reopen(() => {
    const db = new sqlite.DatabaseSync(dbPath);
    try {
      db.exec(`
        CREATE TABLE captured_reports (record TEXT NOT NULL);
        CREATE TRIGGER cap_report AFTER UPDATE OF record ON tasks
        WHEN json_extract(NEW.record, '$.state.checkpoint.phase') = 'report'
        BEGIN INSERT INTO captured_reports VALUES (NEW.record); END;
      `);
    } finally { db.close(); }
    pool.answer(pool.spawned[0]!.slot, 'STATUS: ready-for-review\nBRANCH: feat/x\nCOMMIT: deadbeef\n\nPlain answer.');
  });
  await until(() => bot.mirrorLines().some(line => line.type === 'message' && textOf(line.message).includes('Plain answer.')), 'plain worker report wakes bot');

  const db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare(`SELECT record FROM captured_reports LIMIT 1`).get() as { record: string } | undefined;
    assert.ok(row, 'captured report checkpoint');
    const parsed = JSON.parse(row.record) as { state: { checkpoint: Record<string, unknown> } };
    assert.equal('answerText' in parsed.state.checkpoint, false, 'ungated checkpoint omits answerText');
    assert.equal('stopReason' in parsed.state.checkpoint, false, 'ungated checkpoint omits stopReason');
  } finally { db.close(); }
});

test('review-gate quiet note during a busy bot turn starts no extra turn, and handoff lists gate links', async t => {
  const pool = reviewGatePool();
  let releaseBusy!: () => void;
  const busyHold = new Promise<void>(resolve => { releaseBusy = resolve; });
  const waitingPort: SessionsPort = async (args, signal) => {
    if (args[0] === 'hosts') {
      await busyHold;
      return JSON.stringify({ hosts: [{ self: true, label: 'self', reachable: true, capabilities: {} }] });
    }
    return pool.port(args, signal);
  };
  const busyBot = await openTestBot(t, waitingPort);
  busyBot.respond(
    toolCall(busyBot, 'spawn_worker', { name: 'busy-auth', brief: 'Work.', review: { name: 'busy-rev', brief: 'Review {{sha}}' } }),
    busyBot.faux.fauxAssistantMessage('Started busy-auth.'),
    // Second user prompt stays mid-run while author finishes ready-for-review.
    toolCall(busyBot, 'sessions', { action: 'hosts' }),
    busyBot.faux.fauxAssistantMessage('Listed hosts.'),
  );
  await busyBot.runtime.prompt('Start busy-auth', 'followUp');
  await until(() => said(busyBot, 'Started busy-auth.'), 'author started');
  await busyBot.runtime.prompt('Check hosts', 'followUp');
  await until(() => busyBot.runtime.busy, 'bot is busy running hosts');

  pool.answer(pool.spawned[0]!.slot, 'STATUS: ready-for-review\nBRANCH: feat/busy\nCOMMIT: abcd1234\n\nReady mid-turn.');
  await until(() => pool.spawned.length === 2, 'reviewer spawns while bot is busy');
  releaseBusy();
  await until(() => said(busyBot, 'Listed hosts.'), 'busy turn completes');
  await until(() => reportsOf(busyBot).length === 1, 'quiet note placed cleanly into transcript');
  await severalPolls();
  assert.equal(busyBot.events.filter(event => event.event === 'agent_start').length, 2, 'quiet note during busy turn starts no 3rd turn');

  // Verify handoff renders pending gate, spawned gate, and reviewOf links cleanly.
  const handoff = composeHandoff({
    windowNumber: 2, closed: [], tail: [], request: null, forced: false,
    workers: [
      { ...workerRecord('a1', null), name: 'pending-auth', reviewGate: { spec: { brief: 'x' }, state: 'pending' } },
      { ...workerRecord('a1b', null), name: 'reported-auth', reports: 1, reviewGate: { spec: { brief: 'x' }, state: 'pending' } },
      { ...workerRecord('a2', null), name: 'done-auth', reviewGate: { spec: { brief: 'x' }, state: 'spawned', reviewerRef: 'r2' } },
      { ...workerRecord('r2', null), name: 'rev', reviewOf: { authorDispatchId: 'd', authorRef: 'a2', authorName: 'done-auth', branch: 'feat/x', commit: 'deadbeef123456' } },
    ],
  });
  assert.match(handoff, /pending-auth: a1 \(.*, review gate pending\)/);
  assert.equal(handoff.includes('reported-auth: a1b (pi, started , review gate pending)'), false, 'pending note only while reports === 0');
  assert.match(handoff, /done-auth: a2 \(.*, reviewer: r2\)/);
  assert.match(handoff, /rev: r2 \(.*, reviewing a2 \(feat\/x@deadbeef1234\)\)/);
});

test('sessions send and search pass -- before dash-prefixed free text through the real CLI (pd-ivdx)', async t => {
  const cli = path.resolve(__dirname, '..', 'skills/pi-dish-sessions/scripts/pi-dish-sessions.js');
  const sentMessages: string[] = [];
  const searchQueries: string[] = [];
  const argvs: string[][] = [];
  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url || '/', 'http://127.0.0.1');
    const reply = (body: unknown) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (parsed.pathname === '/api/hosts') {
      return reply({ hosts: [{ self: true, label: 'self', reachable: true, capabilities: { resolve: true, search: true } }] });
    }
    if (parsed.pathname === '/api/host') {
      return reply({ hostId: 'self-host', label: 'self', capabilities: { resolve: true, search: true } });
    }
    if (parsed.pathname === '/api/sessions/resolve') {
      return reply({ session: { id: 'target-1', name: 'Target', harnessId: 'pi', isActive: true } });
    }
    if (parsed.pathname === '/api/search') {
      searchQueries.push(parsed.searchParams.get('q') || '');
      return reply({ results: [], total: 0 });
    }
    if (parsed.pathname === '/api/sessions/target-1/prompt' && req.method === 'POST') {
      const chunks: Buffer[] = [];
      req.on('data', chunk => chunks.push(chunk));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { message?: string };
        sentMessages.push(String(body.message ?? ''));
        reply({ ok: true, message: body.message });
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const cliPort: SessionsPort = (args, signal) => new Promise((resolve, reject) => {
    argvs.push([...args]);
    execFile(process.execPath, [cli, '--url', baseUrl, ...args], {
      signal, env: { ...process.env, PI_DISH_URL: baseUrl },
    }, (error, stdout, stderr) => {
      if (error) reject(new Error(String(stderr).trim() || error.message));
      else resolve(String(stdout));
    });
  });

  const bot = await openTestBot(t, cliPort);
  bot.respond(
    bot.faux.fauxAssistantMessage([
      bot.faux.fauxToolCall('sessions', { action: 'send', ref: 'target-1', message: '- item one\n- item two' }),
      bot.faux.fauxToolCall('sessions', { action: 'send', ref: 'target-1', message: '--json' }),
      bot.faux.fauxToolCall('sessions', { action: 'search', query: '-unknown-flag' }),
      bot.faux.fauxToolCall('sessions', { action: 'search', query: '--json' }),
    ], { stopReason: 'toolUse' }),
    bot.faux.fauxAssistantMessage('Done.'),
  );
  await bot.runtime.prompt('Send bullet lists and search dash terms', 'followUp');
  await until(() => said(bot, 'Done.'), 'send and search complete');

  const results = toolResults(bot);
  assert.equal(results.length, 4);
  for (const result of results) assert.equal(result.isError, false, `unexpected tool error: ${textOf(result)}`);
  assert.deepEqual([...sentMessages].sort(), ['- item one\n- item two', '--json'].sort());
  assert.deepEqual([...searchQueries].sort(), ['-unknown-flag', '-unknown-flag', '--json', '--json'].sort());
  const byKey = (a: string[], b: string[]) => a.join('\0').localeCompare(b.join('\0'));
  assert.deepEqual(argvs.filter(a => a[0] === 'send').sort(byKey), [
    ['send', 'target-1', '--json', '--', '- item one\n- item two'],
    ['send', 'target-1', '--json', '--', '--json'],
  ].sort(byKey));
  assert.deepEqual(argvs.filter(a => a[0] === 'search').sort(byKey), [
    ['search', '--all-hosts', '--', '-unknown-flag'],
    ['search', '--all-hosts', '--json', '--', '-unknown-flag'],
    ['search', '--all-hosts', '--', '--json'],
    ['search', '--all-hosts', '--json', '--', '--json'],
  ].sort(byKey));
});

test('sessions read passes --json to show and search passes --host before --', async t => {
  const argvs: string[][] = [];
  const port: SessionsPort = async args => {
    argvs.push([...args]);
    if (args[0] === 'read') return '# transcript';
    if (args[0] === 'show') return JSON.stringify({ totalMessages: 1, messages: [{ role: 'assistant', content: 'ok' }] });
    if (args[0] === 'search') return args.includes('--json') ? JSON.stringify({ results: [], total: 0 }) : 'No matches.';
    throw new Error(`unexpected ${args.join(' ')}`);
  };
  const bot = await openTestBot(t, port);
  bot.respond(
    bot.faux.fauxAssistantMessage([
      bot.faux.fauxToolCall('sessions', { action: 'read', ref: 'target-1' }),
      bot.faux.fauxToolCall('sessions', { action: 'search', query: '-host-flag', host: 'tycho', limit: 5 }),
    ], { stopReason: 'toolUse' }),
    bot.faux.fauxAssistantMessage('Done.'),
  );
  await bot.runtime.prompt('Read one session and search on tycho', 'followUp');
  await until(() => said(bot, 'Done.'), 'read and host-scoped search finish');

  assert.deepEqual(argvs.filter(a => a[0] === 'read' || a[0] === 'show'), [
    ['read', 'target-1'],
    ['show', 'target-1', '--limit', '30', '--max-chars', '0', '--json'],
  ]);
  assert.deepEqual(argvs.filter(a => a[0] === 'search'), [
    ['search', '--host', 'tycho', '--limit', '5', '--', '-host-flag'],
    ['search', '--host', 'tycho', '--limit', '5', '--json', '--', '-host-flag'],
  ]);
});
