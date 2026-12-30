// Generated test/tool from test/acp-session.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * ACP transport tests against the scripted fake agent: no `agy` install, no
 * provider traffic. Covers the handshake gates, prompt/steer/cancel contract,
 * tool normalisation, elicitation dialogs, the Pi mirror and the raw sidecar.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const node_events_1 = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const node_stream_1 = require("node:stream");
const promises_1 = require("node:timers/promises");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-session-'));
process.env.HOME = tmp;
const workDir = path.join(tmp, 'work');
fs.mkdirSync(workDir, { recursive: true });
fs.writeFileSync(path.join(workDir, 'README.md'), '# scratch\n');
const FIXTURE = path.join(__dirname, 'fixtures', 'fake-agy-acp.js');
const acp = require('../lib/acp-session.js');
const acpTranscript = require('../lib/acp-transcript.js');
const { asRecord } = require('../lib/wire-protocol.js');
const harnessVersions = require('../lib/harness-versions.js');
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
function launch(script, extra = {}) {
    return acp.createAcpSession({
        cwd: workDir,
        command: process.execPath,
        args: [FIXTURE],
        env: { ...process.env, FAKE_AGY_SCRIPT: script },
        ...extra,
    });
}
function cleanup(t, session) {
    t.after(async () => {
        if (session)
            await session.close().catch(() => { });
        await acp.shutdownAcpSessions();
    });
}
function capture(session) {
    const events = [];
    const names = ['agent_start', 'turn_start', 'message_start', 'message_update', 'message_end',
        'tool_execution_start', 'tool_execution_update', 'tool_execution_end', 'turn_end', 'agent_end',
        'extension_ui_request', 'exit', 'close'];
    for (const event of names)
        session.on(event, (data) => events.push({ event, data }));
    return events;
}
async function until(predicate, timeout = 5000) {
    const deadline = Date.now() + timeout;
    while (!predicate()) {
        if (Date.now() > deadline)
            throw new Error('Timed out waiting for the fake agent');
        await (0, promises_1.setTimeout)(10);
    }
}
function mirrorEntries(file) {
    return fs.readFileSync(file, 'utf8').trim().split('\n')
        .flatMap((line) => {
        try {
            const value = JSON.parse(line);
            return value && typeof value === 'object' && !Array.isArray(value) ? [value] : [];
        }
        catch {
            return [];
        }
    });
}
function messages(events, role) {
    return events.flatMap(({ event, data }) => {
        if (event !== 'message_end')
            return [];
        const message = asRecord(asRecord(data).message);
        return message.role === role ? [message] : [];
    });
}
/** Message content blocks arrive as `unknown[]`; anything unshaped reads as empty. */
function blockAt(value, index = 0) {
    return asRecord(Array.isArray(value) ? value[index] : undefined);
}
function assistantText(messages) {
    return messages.flatMap(message => Array.isArray(message.content)
        ? message.content.flatMap(block => asRecord(block).type === 'text' ? [String(asRecord(block).text ?? '')] : [])
        : []).join('\n');
}
/** Sets idle-window and fixture variables for one test; restored afterwards. */
function withEnv(t, vars) {
    const saved = Object.fromEntries(Object.keys(vars).map(key => [key, process.env[key]]));
    Object.assign(process.env, vars);
    t.after(() => {
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined)
                delete process.env[key];
            else
                process.env[key] = value;
        }
    });
}
function eventCount(events, name) {
    return events.filter(event => event.event === name).length;
}
/** Records arrival times of streamed updates and turn ends. */
function timed(session, events) {
    const times = new Map();
    for (const name of ['message_update', 'turn_end'])
        session.on(name, () => times.set(events.at(-1), Date.now()));
    return times;
}
/** Arrival time of the first streamed update containing `needle`. */
function streamedAt(events, times, needle) {
    const hit = events.find(event => event.event === 'message_update' && JSON.stringify(event.data).includes(needle));
    return hit ? times.get(hit) : undefined;
}
function turnEndedAt(events, times) {
    const end = events.find(event => event.event === 'turn_end');
    assert.ok(end, 'turn ended');
    return times.get(end);
}
test('handshake fails closed on the wrong agent or missing resume capability', async (t) => {
    cleanup(t);
    await assert.rejects(launch('fail-closed'), /Unexpected ACP agent/);
    await assert.rejects(launch('no-resume'), /session resume/);
});
test('an unauthenticated agent reports the sign-in instruction', async (t) => {
    cleanup(t);
    await assert.rejects(launch('auth'), /not signed in on this host/);
});
test('a missing agy binary fails startup instead of waiting on the handshake', async (t) => {
    cleanup(t);
    await assert.rejects(acp.createAcpSession({ cwd: workDir, command: path.join(tmp, 'missing-agy'), args: [] }), /ENOENT|spawn/);
});
test('offers Gemini models only and keeps thinking levels from the config options', async (t) => {
    const session = await launch('default');
    cleanup(t, session);
    const payload = asRecord(await session.getAvailableModels());
    const models = Array.isArray(payload.models) ? payload.models : [];
    assert.ok(models.length > 0);
    for (const model of models) {
        assert.ok(String(asRecord(model).id).startsWith('gemini-'), `unexpected model ${String(asRecord(model).id)}`);
        assert.equal(asRecord(model).provider, 'google-antigravity');
    }
    assert.ok(!models.some(model => /claude|gpt/.test(String(asRecord(model).id))));
    await assert.rejects(session.setModel('google-antigravity', 'claude-sonnet-4-6'), /Gemini models only/);
    await assert.rejects(session.setModel('anthropic', 'gemini-4-carbon'), /Gemini models only/);
    await session.setModel('google-antigravity', 'gemini-4-argon');
    assert.deepEqual(asRecord(session.state.model).id, 'gemini-4-argon');
    await session.setThinkingLevel('high');
    assert.equal(session.state.thinkingLevel, 'high');
    await assert.rejects(session.setThinkingLevel('maximum'), /thinking level/);
    await assert.rejects(session.setName('renamed'), /renaming is not supported/);
});
test('nearestThinkingLevel keeps an offered level and otherwise steps down, then up', () => {
    assert.equal(acp.nearestThinkingLevel('xhigh', ['low', 'medium', 'high', 'xhigh']), 'xhigh');
    assert.equal(acp.nearestThinkingLevel('xhigh', ['low', 'medium', 'high']), 'high');
    assert.equal(acp.nearestThinkingLevel('max', ['high', 'low']), 'high');
    assert.equal(acp.nearestThinkingLevel('minimal', ['medium', 'high']), 'medium');
    assert.equal(acp.nearestThinkingLevel('xhigh', []), null);
    assert.equal(acp.nearestThinkingLevel('maximum', ['low', 'high']), null);
});
function thinkingStatus(session) {
    return asRecord(session.extUIState.statuses.get(acp.AGY_THINKING_STATUS_KEY)).statusText;
}
test('a launch level the model lacks starts on the nearest offered level with a notice', async (t) => {
    // Carbon offers low/medium/high; agy refuses xhigh, which used to fail the start.
    const session = await launch('default', { model: 'gemini-4-carbon', thinking: 'xhigh' });
    cleanup(t, session);
    assert.equal(session.state.thinkingLevel, 'high');
    assert.equal(thinkingStatus(session), 'Thinking level xhigh is not offered by Gemini 4 Carbon; using high.');
    await session.setThinkingLevel('low');
    assert.equal(thinkingStatus(session), undefined, 'an explicit level clears the notice');
    const mirror = mirrorEntries(session.sessionFile).filter(entry => entry.type === 'thinking_level_change');
    assert.deepEqual(mirror.map(entry => entry.thinkingLevel), ['high', 'low'], 'the mirror records the level in use');
});
test('an unrecognized launch level keeps the model default and records it in the mirror', async (t) => {
    const session = await launch('default', { model: 'gemini-4-carbon', thinking: 'maximum' });
    cleanup(t, session);
    assert.equal(session.state.thinkingLevel, 'medium');
    assert.equal(thinkingStatus(session), 'Thinking level maximum is not offered by Gemini 4 Carbon; using its default.');
    const mirror = mirrorEntries(session.sessionFile).filter(entry => entry.type === 'thinking_level_change');
    assert.deepEqual(mirror.map(entry => entry.thinkingLevel), ['medium'], 'the default in use is recorded');
});
test('a launch level on a model without thinking levels keeps its default instead of failing', async (t) => {
    const session = await launch('default', { model: 'gemini-pro-orchestrator-neon', thinking: 'xhigh' });
    cleanup(t, session);
    assert.equal(asRecord(session.state.model).name, 'Orchestrator (Neon)');
    assert.equal(session.state.thinkingLevel, null);
    assert.equal(thinkingStatus(session), 'Orchestrator (Neon) has no configurable thinking level; ignoring xhigh.');
    await assert.rejects(session.setThinkingLevel('high'), /did not offer thinking level high: Orchestrator \(Neon\) has no configurable thinking level/);
    await session.setModel('google-antigravity', 'gemini-4-hydrogen');
    assert.equal(thinkingStatus(session), undefined, 'a model switch clears the notice');
    await session.setThinkingLevel('xhigh');
    assert.equal(session.state.thinkingLevel, 'xhigh');
});
test('prompt resolves once written, before the ACP turn ends', async (t) => {
    const session = await launch('default');
    cleanup(t, session);
    const events = capture(session);
    const written = await session.prompt('hello');
    assert.deepEqual(written, { ok: true });
    assert.equal(session.turnInProgress, true);
    assert.equal(events.filter(event => event.event === 'turn_end').length, 0, 'the turn outlives the write');
    await until(() => events.some(event => event.event === 'turn_end'));
    const assistants = messages(events, 'assistant');
    assert.equal(assistants.length, 1);
    assert.equal(assistants[0].stopReason, 'stop');
    assert.equal(asRecord(assistants[0].usage).totalTokens, 130);
    assert.equal(assistants[0].provider, 'google-antigravity');
    assert.equal(messages(events, 'user').length, 1);
    assert.equal(events.filter(event => event.event === 'agent_end').length, 1);
    assert.equal(session.turnInProgress, false);
});
test('steering hands the turn over: one turn_end with usage on the newest prompt', async (t) => {
    const session = await launch('steer');
    cleanup(t, session);
    const events = capture(session);
    await session.prompt('first');
    await session.steer('second');
    await until(() => events.some(event => event.event === 'turn_end'));
    await (0, promises_1.setTimeout)(80);
    assert.equal(events.filter(event => event.event === 'turn_end').length, 1, 'handover is not a turn end');
    const assistants = messages(events, 'assistant');
    assert.equal(assistants.length, 1);
    assert.equal(asRecord(assistants[0].usage).totalTokens, 130, 'usage belongs to the newest response');
    assert.equal(messages(events, 'user').length, 2);
    assert.equal(session.turnInProgress, false);
});
test('a handed-over prompt that reports usage adds it to the turn total', async (t) => {
    const session = await launch('steer-usage');
    cleanup(t, session);
    const events = capture(session);
    await session.prompt('first');
    await session.steer('second');
    await until(() => events.some(event => event.event === 'turn_end'));
    assert.equal(events.filter(event => event.event === 'turn_end').length, 1);
    const usage = asRecord(messages(events, 'assistant').at(-1)?.usage);
    assert.equal(usage.totalTokens, 260, 'both prompts report usage and the turn keeps both');
    assert.equal(usage.input, 240);
});
test('background commands keep the turn alive past end_turn until completion and autonomous idle', async (t) => {
    const saved = process.env.PI_DISH_AGY_AUTONOMOUS_IDLE_MS;
    process.env.PI_DISH_AGY_AUTONOMOUS_IDLE_MS = '120';
    t.after(() => {
        if (saved === undefined)
            delete process.env.PI_DISH_AGY_AUTONOMOUS_IDLE_MS;
        else
            process.env.PI_DISH_AGY_AUTONOMOUS_IDLE_MS = saved;
    });
    const session = await launch('background');
    cleanup(t, session);
    const events = capture(session);
    await session.prompt('run the tests');
    // Once the interim message closes (at end_turn), the background tool is still
    // running so the turn and runningToolCalls must remain active.
    await until(() => assistantText(messages(events, 'assistant')).includes('Tests are running in the background.'));
    assert.equal(session.turnInProgress, true, 'turn stays active while background command runs');
    assert.equal(session.hasActiveToolWork, true);
    assert.equal(session.runningToolCalls.has('call-bg-1'), true, 'running tool card stays live');
    assert.equal(events.filter(event => event.event === 'turn_end').length, 0);
    await until(() => events.some(event => event.event === 'turn_end'), 5000);
    const order = events.map(event => event.event).filter(name => name === 'turn_start' || name === 'turn_end');
    assert.deepEqual(order, ['turn_start', 'turn_end'], 'background work completes within one continuous turn');
    assert.equal(session.turnInProgress, false);
    assert.equal(session.hasActiveToolWork, false);
    // The background command's result and the text after it reach the mirror in order.
    const mirrored = mirrorEntries(session.sessionFile)
        .filter(entry => entry.type === 'message').map(entry => asRecord(entry.message));
    const roles = mirrored.map(message => `${String(message.role)}${message.toolName ? `:${String(message.toolName)}` : ''}`);
    assert.deepEqual(roles, ['user', 'assistant', 'assistant', 'toolResult:bash', 'assistant']);
    assert.match(assistantText([mirrored[4]]), /Background tests passed\./);
    assert.equal(blockAt(mirrored[1].content).type, 'toolCall', 'the call precedes its result');
});
test('chained long background commands outliving autonomous idle keep the turn active and preserve mirror order', async (t) => {
    const saved = process.env.PI_DISH_AGY_AUTONOMOUS_IDLE_MS;
    process.env.PI_DISH_AGY_AUTONOMOUS_IDLE_MS = '80';
    t.after(() => {
        if (saved === undefined)
            delete process.env.PI_DISH_AGY_AUTONOMOUS_IDLE_MS;
        else
            process.env.PI_DISH_AGY_AUTONOMOUS_IDLE_MS = saved;
    });
    const session = await launch('background-chain');
    cleanup(t, session);
    const events = capture(session);
    await session.prompt('verify everything');
    await until(() => events.some(event => event.event === 'tool_execution_start' && asRecord(event.data).toolCallId === 'call-bg-2'));
    // Wait longer than PI_DISH_AGY_AUTONOMOUS_IDLE_MS (80ms) while call-bg-2 is still running (260ms).
    await (0, promises_1.setTimeout)(140);
    assert.equal(session.turnInProgress, true, 'autonomous idle timer does not end the turn while call-bg-2 runs');
    assert.equal(session.hasActiveToolWork, true);
    assert.equal(session.runningToolCalls.has('call-bg-2'), true);
    assert.equal(events.filter(event => event.event === 'turn_end').length, 0);
    await until(() => events.some(event => event.event === 'turn_end'), 5000);
    const order = events.map(event => event.event).filter(name => name === 'turn_start' || name === 'turn_end');
    assert.deepEqual(order, ['turn_start', 'turn_end']);
    assert.equal(session.turnInProgress, false);
    const mirrored = mirrorEntries(session.sessionFile)
        .filter(entry => entry.type === 'message').map(entry => asRecord(entry.message));
    const roles = mirrored.map(message => `${String(message.role)}${message.toolName ? `:${String(message.toolName)}` : ''}`);
    assert.deepEqual(roles, [
        'user',
        'assistant', 'assistant', 'toolResult:bash',
        'assistant', 'assistant', 'toolResult:bash',
        'assistant',
    ]);
    assert.match(assistantText([mirrored[5]]), /Waiting on full test suite\./);
    assert.match(assistantText([mirrored[7]]), /All tests passed\./);
});
test('daemon tool calls (IsDaemon: true) do not hold a turn open after end_turn', async (t) => {
    const session = await launch('background-daemon');
    cleanup(t, session);
    const events = capture(session);
    await session.prompt('start dev server');
    await until(() => events.some(event => event.event === 'turn_end'), 5000);
    assert.equal(session.turnInProgress, false);
    assert.equal(session.hasActiveToolWork, false);
    assert.match(assistantText(messages(events, 'assistant')), /Dev server started\./);
});
test('schedule timers do not hold a turn open after end_turn', async (t) => {
    const session = await launch('background-schedule');
    cleanup(t, session);
    const events = capture(session);
    await session.prompt('schedule a check');
    await until(() => events.some(event => event.event === 'turn_end'), 5000);
    assert.equal(session.turnInProgress, false, 'sleeping on a schedule timer ends the turn cleanly');
    assert.equal(session.hasActiveToolWork, false);
    assert.equal(session.runningToolCalls.size, 0);
    assert.match(assistantText(messages(events, 'assistant')), /Timer scheduled for 3m\./);
});
test('cancelled background tool calls release active tool work and end the turn', async (t) => {
    const saved = process.env.PI_DISH_AGY_AUTONOMOUS_IDLE_MS;
    process.env.PI_DISH_AGY_AUTONOMOUS_IDLE_MS = '80';
    t.after(() => {
        if (saved === undefined)
            delete process.env.PI_DISH_AGY_AUTONOMOUS_IDLE_MS;
        else
            process.env.PI_DISH_AGY_AUTONOMOUS_IDLE_MS = saved;
    });
    // The turn ends on the cancelled tool result, with no prose after it.
    withEnv(t, { PI_DISH_AGY_UNFINISHED_IDLE_MS: '150' });
    const session = await launch('background-cancelled');
    cleanup(t, session);
    const events = capture(session);
    await session.prompt('run cancellable sleep');
    await until(() => events.some(event => event.event === 'turn_end'), 5000);
    assert.equal(session.turnInProgress, false);
    assert.equal(session.hasActiveToolWork, false);
    const endEv = events.find(event => event.event === 'tool_execution_end');
    assert.ok(endEv, 'cancelled status still emits tool_execution_end');
    assert.equal(asRecord(endEv.data).isError, true);
});
test('after end_turn, a quiet pause following a tool and a thought keeps the turn; later prose lands in it', async (t) => {
    withEnv(t, {
        PI_DISH_AGY_AUTONOMOUS_IDLE_MS: '80',
        PI_DISH_AGY_UNFINISHED_IDLE_MS: '5000',
        FAKE_AGY_FINAL_DELAY_MS: '600',
    });
    const session = await launch('background-unfinished');
    cleanup(t, session);
    const events = capture(session);
    const times = timed(session, events);
    await session.prompt('run the tests and report');
    await until(() => streamedAt(events, times, 'Checking the result.') !== undefined);
    const thoughtAt = streamedAt(events, times, 'Checking the result.');
    await (0, promises_1.setTimeout)(300);
    assert.equal(eventCount(events, 'turn_end'), 0, 'the short window does not end a thinking-only pause');
    assert.equal(session.turnInProgress, true);
    await until(() => eventCount(events, 'turn_end') > 0, 5000);
    const quietMs = turnEndedAt(events, times) - thoughtAt;
    assert.ok(quietMs >= 550, `the turn ended ${quietMs} ms after the thought, before the prose`);
    await (0, promises_1.setTimeout)(150);
    assert.deepEqual(events.map(event => event.event).filter(name => name === 'turn_start' || name === 'turn_end'), ['turn_start', 'turn_end'], 'the later prose stays in the same turn');
    assert.equal(eventCount(events, 'agent_end'), 1);
    const mirrored = mirrorEntries(session.sessionFile)
        .filter(entry => entry.type === 'message').map(entry => asRecord(entry.message));
    const roles = mirrored.map(message => `${String(message.role)}${message.toolName ? `:${String(message.toolName)}` : ''}`);
    assert.deepEqual(roles, ['user', 'assistant', 'toolResult:bash', 'assistant', 'toolResult:read', 'assistant'], 'no empty usage shell after the tool segment at end_turn');
    const final = mirrored.at(-1);
    assert.deepEqual(final.content.map(block => asRecord(block).type), ['thinking', 'text']);
    assert.match(assistantText([final]), /Final report\./);
    assert.equal(final.stopReason, 'stop');
    assert.equal(asRecord(final.usage).totalTokens, 130, 'the prompt usage moves to the turn\'s closing message');
});
test('after end_turn, a thinking-only pause still ends the turn at the long window', async (t) => {
    withEnv(t, { PI_DISH_AGY_AUTONOMOUS_IDLE_MS: '80', PI_DISH_AGY_UNFINISHED_IDLE_MS: '500' });
    const session = await launch('background-unfinished');
    cleanup(t, session);
    const events = capture(session);
    const times = timed(session, events);
    await session.prompt('run the tests and report');
    await until(() => eventCount(events, 'turn_end') > 0, 5000);
    const quietMs = turnEndedAt(events, times) - streamedAt(events, times, 'Checking the result.');
    assert.ok(quietMs >= 450, `the turn ended ${quietMs} ms after the thought`);
    assert.equal(session.turnInProgress, false);
    assert.equal(eventCount(events, 'agent_end'), 1);
    const last = messages(events, 'assistant').at(-1);
    assert.deepEqual(last.content.map(block => asRecord(block).type), ['thinking']);
    assert.equal(asRecord(last.usage).totalTokens, 130, 'carried prompt usage is kept when the turn ends');
});
for (const [label, overlapping, expected] of [
    ['a brain step the prompt response already counted', true, 130],
    ['a brain step after the prompt response', false, 180],
]) {
    test(`usage carried past end_turn adds ${label} only when it is new`, async (t) => {
        const brainDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-acp-carried-'));
        t.after(() => fs.rmSync(brainDir, { recursive: true, force: true }));
        withEnv(t, {
            PI_DISH_AGY_AUTONOMOUS_IDLE_MS: '80',
            PI_DISH_AGY_UNFINISHED_IDLE_MS: '5000',
            PI_DISH_AGY_BRAIN_DIR: brainDir,
            FAKE_AGY_FINAL_DELAY_MS: '300',
        });
        const session = await launch('background-unfinished');
        cleanup(t, session);
        const events = capture(session);
        const transcriptFile = path.join(brainDir, session.nativeSessionId, '.system_generated', 'logs', 'transcript.jsonl');
        const writeStep = (input, output) => {
            fs.mkdirSync(path.dirname(transcriptFile), { recursive: true });
            fs.writeFileSync(transcriptFile, JSON.stringify({
                step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', created_at: new Date().toISOString(),
                input_tokens: input, output_tokens: output, cache_read_tokens: 0,
            }) + '\n');
        };
        // The step the prompt's 130-token response covers starts before that response.
        if (overlapping)
            writeStep(120, 10);
        await session.prompt('run the tests and report');
        await until(() => events.some(event => event.event === 'message_update' && JSON.stringify(event.data).includes('Checking the result.')));
        if (!overlapping)
            writeStep(40, 10);
        await until(() => eventCount(events, 'turn_end') > 0, 5000);
        assert.equal(asRecord(messages(events, 'assistant').at(-1).usage).totalTokens, expected);
    });
}
test('usage carried past end_turn survives the child exiting in the quiet window', async (t) => {
    withEnv(t, {
        PI_DISH_AGY_AUTONOMOUS_IDLE_MS: '80',
        PI_DISH_AGY_UNFINISHED_IDLE_MS: '5000',
        FAKE_AGY_SKIP_THOUGHT: '1',
    });
    const session = await launch('background-unfinished');
    cleanup(t, session);
    const events = capture(session);
    await session.prompt('run the tests and report');
    await until(() => events.some(event => event.event === 'tool_execution_end' && asRecord(event.data).toolCallId === 'call-read-u'));
    await (0, promises_1.setTimeout)(150);
    assert.equal(session.turnInProgress, true, 'the quiet window after a tool result holds the turn');
    await session.close();
    const last = mirrorEntries(session.sessionFile)
        .filter(entry => entry.type === 'message').map(entry => asRecord(entry.message)).at(-1);
    assert.equal(last.role, 'assistant');
    assert.equal(last.stopReason, 'error', 'an exit is an interrupted turn, not a completed one');
    assert.match(String(last.errorMessage), /agy exited/);
    assert.equal(asRecord(last.usage).totalTokens, 130);
    assert.equal(eventCount(events, 'turn_end'), 0);
    assert.equal(eventCount(events, 'agent_end'), 0);
});
test('after end_turn, closing prose still ends the turn at the short window', async (t) => {
    withEnv(t, { PI_DISH_AGY_AUTONOMOUS_IDLE_MS: '120', PI_DISH_AGY_UNFINISHED_IDLE_MS: '10000' });
    const session = await launch('background');
    cleanup(t, session);
    const events = capture(session);
    const times = timed(session, events);
    await session.prompt('run the tests');
    await until(() => eventCount(events, 'turn_end') > 0, 5000);
    const quietMs = turnEndedAt(events, times) - streamedAt(events, times, 'Background tests passed.');
    assert.ok(quietMs >= 100 && quietMs < 2000, `the turn ended ${quietMs} ms after the closing prose`);
    assert.equal(eventCount(events, 'agent_end'), 1);
});
test('max_turn_requests surfaces as a length limit with the raw ACP reason', async (t) => {
    assert.equal(acpTranscript.acpStopReason('max_turn_requests'), 'length');
    assert.equal(acpTranscript.acpStopReason('max_tokens'), 'length');
    assert.equal(acpTranscript.acpStopReason('end_turn'), 'stop');
    const session = await launch('max-turn-requests');
    cleanup(t, session);
    const events = capture(session);
    await session.prompt('keep going');
    await until(() => eventCount(events, 'turn_end') > 0);
    const assistant = messages(events, 'assistant').at(-1);
    assert.equal(assistant.stopReason, 'length');
    assert.equal(assistant.rawStopReason, 'max_turn_requests');
    const persisted = mirrorEntries(session.sessionFile)
        .flatMap(entry => asRecord(entry.message).role === 'assistant' ? [asRecord(entry.message)] : []).at(-1);
    assert.equal(persisted.stopReason, 'length');
    assert.equal(persisted.rawStopReason, 'max_turn_requests');
});
test('autonomous idle reconciles a stale background tool once brain records completion/cancellation', async (t) => {
    const brainDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-acp-reconcile-'));
    withEnv(t, {
        PI_DISH_AGY_AUTONOMOUS_IDLE_MS: '80',
        PI_DISH_AGY_UNFINISHED_IDLE_MS: '150',
        PI_DISH_AGY_BRAIN_DIR: brainDir,
    });
    t.after(() => fs.rmSync(brainDir, { recursive: true, force: true }));
    const session = await launch('background-abort');
    cleanup(t, session);
    const events = capture(session);
    await session.prompt('run forever');
    await until(() => assistantText(messages(events, 'assistant')).includes('Running long background task.'));
    assert.equal(session.turnInProgress, true);
    assert.equal(session.hasActiveToolWork, true);
    // Simulate brain recording that the background `npm test` task was canceled
    // while ACP never delivered a matching tool_call_update.
    const nowIso = new Date().toISOString();
    const transcriptFile = path.join(brainDir, session.nativeSessionId, '.system_generated', 'logs', 'transcript.jsonl');
    fs.mkdirSync(path.dirname(transcriptFile), { recursive: true });
    fs.writeFileSync(transcriptFile, [
        {
            step_index: 1,
            type: 'PLANNER_RESPONSE',
            status: 'DONE',
            created_at: nowIso,
            tool_calls: [{ name: 'run_command', args: { CommandLine: JSON.stringify('npm test'), WaitMsBeforeAsync: '5000' } }],
        },
        {
            step_index: 2,
            type: 'GENERIC',
            status: 'RUNNING',
            created_at: nowIso,
            content: `Tool is running as a background task with task id: ${session.nativeSessionId}/task-2`,
        },
        {
            step_index: 3,
            type: 'SYSTEM_MESSAGE',
            status: 'DONE',
            created_at: nowIso,
            content: `<SYSTEM_MESSAGE>\n[Message] timestamp=${nowIso} sender=${session.nativeSessionId}/task-2 priority=MESSAGE_PRIORITY_LOW content=Task id "${session.nativeSessionId}/task-2" was canceled with result:\nTool execution was canceled\n</SYSTEM_MESSAGE>`,
        },
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    await until(() => events.some(event => event.event === 'turn_end'), 5000);
    assert.equal(session.turnInProgress, false, 'brain reconciliation clears the stale tool and ends the turn');
    assert.equal(session.hasActiveToolWork, false);
});
test('abort ends a turn that is waiting on a background tool after end_turn', async (t) => {
    const session = await launch('background-abort');
    cleanup(t, session);
    const events = capture(session);
    await session.prompt('run forever');
    await until(() => assistantText(messages(events, 'assistant')).includes('Running long background task.'));
    assert.equal(session.turnInProgress, true);
    assert.equal(session.hasActiveToolWork, true);
    await session.abort();
    assert.equal(session.turnInProgress, false);
    assert.equal(session.hasActiveToolWork, false);
    assert.equal(events.filter(event => event.event === 'turn_end').length, 1);
});
test('normalises tool calls, orders the mirror, and keeps bash exit details', async (t) => {
    const session = await launch('tool');
    cleanup(t, session);
    const events = capture(session);
    await session.prompt('use tools');
    await until(() => events.some(event => event.event === 'turn_end'));
    const starts = events.filter(event => event.event === 'tool_execution_start').map(event => asRecord(event.data));
    assert.deepEqual(starts.map(start => start.toolName), ['read', 'bash']);
    assert.deepEqual(asRecord(starts[0].args), { path: path.join(workDir, 'README.md') });
    assert.deepEqual(asRecord(starts[1].args), { command: 'echo hi' });
    const ends = events.filter(event => event.event === 'tool_execution_end').map(event => asRecord(event.data));
    assert.equal(ends.length, 2);
    const bashEnd = ends[1];
    assert.equal(bashEnd.isError, false);
    assert.equal(asRecord(asRecord(bashEnd.result).details).exitCode, 0);
    assert.equal(blockAt(asRecord(bashEnd.result).content).text, 'hi\n');
    const entries = mirrorEntries(session.sessionFile);
    assert.equal(entries[0].type, 'session');
    assert.equal(asRecord(entries[0].agy).version, '1.5.10');
    const assistantIndex = entries.findIndex(entry => {
        const message = asRecord(entry.message);
        return entry.type === 'message' && message.role === 'assistant'
            && Array.isArray(message.content)
            && message.content.some(block => asRecord(block).type === 'toolCall' && asRecord(block).name === 'read');
    });
    const resultIndex = entries.findIndex(entry => {
        const message = asRecord(entry.message);
        return entry.type === 'message' && message.role === 'toolResult' && message.toolName === 'read';
    });
    assert.ok(assistantIndex >= 0 && resultIndex > assistantIndex, 'assistant toolCall precedes its toolResult');
    assert.deepEqual(blockAt(asRecord(entries[assistantIndex].message).content).arguments, { path: path.join(workDir, 'README.md') });
    const bashResult = entries.flatMap(entry => {
        const message = asRecord(entry.message);
        return message.role === 'toolResult' && message.toolName === 'bash' ? [message] : [];
    })[0];
    assert.equal(blockAt(bashResult.content).text, 'hi\n');
    assert.equal(asRecord(bashResult.details).exitCode, 0);
    assert.ok(entries.some(entry => entry.type === 'model_change' && entry.provider === 'google-antigravity'));
});
test('maps elicitation forms to ask dialogs and answers back as ACP content', async (t) => {
    const session = await launch('elicit');
    cleanup(t, session);
    const events = capture(session);
    await session.prompt('ask me');
    await until(() => events.some(event => event.event === 'extension_ui_request' && asRecord(event.data).method === 'ask'));
    const request = asRecord(events.find(event => event.event === 'extension_ui_request').data);
    const questions = Array.isArray(request.questions) ? request.questions.map(asRecord) : [];
    assert.equal(questions.length, 1);
    assert.equal(questions[0].id, 'q1');
    assert.equal(questions[0].question, 'Save the result (42) to result.txt?');
    assert.equal(questions[0].recommended, 0);
    assert.deepEqual(questions[0].options.map(option => asRecord(option).label), ['yes', 'no']);
    await session.respondExtensionUI(String(request.id), {
        value: {
            kind: 'submit',
            results: [{ id: 'q1', question: String(questions[0].question), options: ['yes', 'no'], multi: false, selectedOptions: ['yes'], customInput: 'ok' }],
        },
    });
    await until(() => events.some(event => event.event === 'turn_end'));
    const firstText = assistantText(messages(events, 'assistant'));
    assert.match(firstText, /"action":"accept"/);
    assert.match(firstText, /"q1":"1"/);
    assert.match(firstText, /"q1_other":"ok"/);
    await session.prompt('ask again');
    await until(() => events.filter(event => event.event === 'extension_ui_request').length === 2);
    const second = events.filter(event => event.event === 'extension_ui_request')[1];
    await session.respondExtensionUI(String(asRecord(second.data).id), { value: { kind: 'chat' } });
    await until(() => events.filter(event => event.event === 'turn_end').length === 2);
    const answers = assistantText(messages(events, 'assistant'));
    assert.match(answers, /"action":"decline"/);
});
test('shows an unexpected permission request as a select and answers with its option id', async (t) => {
    const session = await launch('permission');
    cleanup(t, session);
    const events = capture(session);
    await session.prompt('touch it');
    await until(() => events.some(event => event.event === 'extension_ui_request'));
    const request = asRecord(events.find(event => event.event === 'extension_ui_request').data);
    assert.equal(request.method, 'select');
    assert.deepEqual(request.options.map(option => asRecord(option).label), ['Allow', 'Deny']);
    assert.equal(asRecord(session.extUIState.dialogs.get(String(request.id))).method, 'select');
    await session.respondExtensionUI(String(request.id), { value: 'Allow' });
    await until(() => events.some(event => event.event === 'turn_end'));
    const end = events.filter(event => event.event === 'tool_execution_end').map(event => asRecord(event.data))[0];
    assert.equal(end.isError, false);
    assert.match(assistantText(messages(events, 'assistant')), /permission:allow/);
});
test('cancel ends the turn with an aborted assistant message', async (t) => {
    const session = await launch('slow');
    cleanup(t, session);
    const events = capture(session);
    await session.prompt('long task');
    await until(() => events.some(event => event.event === 'message_update'));
    await session.abort();
    await until(() => events.some(event => event.event === 'turn_end'));
    const assistant = messages(events, 'assistant')[0];
    assert.equal(assistant.stopReason, 'aborted');
    assert.equal(asRecord(assistant.usage).totalTokens, 130);
    const entries = mirrorEntries(session.sessionFile);
    const persisted = entries.flatMap(entry => asRecord(entry.message).role === 'assistant' ? [asRecord(entry.message)] : []);
    assert.equal(persisted[0].stopReason, 'aborted');
});
test('an unverified agent version shows a notice until its first normal turn verifies it on this host', async (t) => {
    const session = await launch('version');
    cleanup(t, session);
    const events = capture(session);
    assert.equal(session.agentVersion, '1.5.11');
    assert.ok(!harnessVersions.STATIC_VERIFIED_VERSIONS.agy?.includes('1.5.11'));
    const status = asRecord(session.extUIState.statuses.get(harnessVersions.HARNESS_VERSION_STATUS_KEY));
    assert.match(String(status.statusText), /^Antigravity 1\.5\.11 is unverified on this host \(tested with 1\.5\.10, 1\.5\.13\)/);
    await session.prompt('prove it');
    await until(() => events.some(event => event.event === 'turn_end'));
    assert.equal(session.extUIState.statuses.has(harnessVersions.HARNESS_VERSION_STATUS_KEY), false);
    const cleared = events.map(event => asRecord(event.data))
        .filter(data => data.method === 'setStatus' && data.statusKey === harnessVersions.HARNESS_VERSION_STATUS_KEY);
    assert.equal(cleared.at(-1)?.statusText, '');
    await until(() => harnessVersions.observedHarnessVersions('agy').some(entry => entry.version === '1.5.11'));
    assert.deepEqual(harnessVersions.observedHarnessVersions('agy').map(entry => [entry.version, entry.via]), [['1.5.11', 'turn']]);
    // The next session on that version starts without the notice.
    const next = await launch('version');
    cleanup(t, next);
    assert.equal(next.extUIState.statuses.has(harnessVersions.HARNESS_VERSION_STATUS_KEY), false);
});
test('an interim end_turn followed by an abort does not verify the agent version', async (t) => {
    const session = await launch('background-abort', {
        env: { ...process.env, FAKE_AGY_SCRIPT: 'background-abort', FAKE_AGY_VERSION: '1.5.12' },
    });
    cleanup(t, session);
    const events = capture(session);
    assert.ok(session.extUIState.statuses.has(harnessVersions.HARNESS_VERSION_STATUS_KEY));
    await session.prompt('run forever');
    await until(() => assistantText(messages(events, 'assistant')).includes('Running long background task.'));
    assert.equal(session.turnInProgress, true);
    assert.equal(session.hasActiveToolWork, true);
    await session.abort();
    await until(() => events.some(event => event.event === 'turn_end'));
    assert.ok(!harnessVersions.observedHarnessVersions('agy').some(entry => entry.version === '1.5.12'));
    assert.ok(session.extUIState.statuses.has(harnessVersions.HARNESS_VERSION_STATUS_KEY), 'the notice stays');
});
test('records both directions in the raw sidecar', async (t) => {
    const session = await launch('default');
    cleanup(t, session);
    await session.prompt('sidecar');
    await until(() => session.turnInProgress === false && fs.existsSync(session.sessionFile));
    const sidecar = session.sessionFile.replace(/\.jsonl$/, '.acp.jsonl');
    const frames = fs.readFileSync(sidecar, 'utf8').trim().split('\n').map(line => asRecord(JSON.parse(line)));
    assert.ok(frames.some(frame => frame.dir === 'out' && asRecord(frame.msg).method === 'initialize'));
    assert.ok(frames.some(frame => frame.dir === 'out' && asRecord(frame.msg).method === 'session/prompt'));
    assert.ok(frames.some(frame => frame.dir === 'in' && asRecord(frame.msg).method === 'session/update'));
    assert.ok(frames.some(frame => frame.dir === 'in' && asRecord(frame.msg).result !== undefined));
    assert.ok(frames.every(frame => typeof frame.t === 'number'));
});
test('resumes a mirror without replaying or rewriting its header', async (t) => {
    const first = await launch('default');
    cleanup(t);
    const events = capture(first);
    await first.prompt('before restart');
    await until(() => events.some(event => event.event === 'turn_end'));
    const file = first.sessionFile;
    const id = first.id;
    await first.close();
    assert.equal(first.alive, false);
    // The resumed child starts on Carbon, which lacks xhigh.
    const options = { command: process.execPath, args: [FIXTURE], env: { ...process.env, FAKE_AGY_SCRIPT: 'default' }, thinking: 'xhigh' };
    const [left, right] = await Promise.all([
        acp.resumeAcpSession(file, options),
        acp.resumeAcpSession(file, options),
    ]);
    cleanup(t, left);
    assert.equal(left, right, 'concurrent resumes share one child');
    assert.equal(left.id, id);
    assert.equal(left.sessionFile, file);
    assert.equal(acp.getAcpSession(id), left);
    assert.equal(left.state.sessionName, 'Resumed Fake Session');
    assert.equal(left.state.thinkingLevel, 'high', 'resume maps the requested level onto the model');
    assert.equal(thinkingStatus(left), 'Thinking level xhigh is not offered by Gemini 4 Carbon; using high.');
    const resumedEvents = capture(left);
    await left.prompt('after restart');
    await until(() => resumedEvents.some(event => event.event === 'turn_end'));
    const entries = mirrorEntries(file);
    assert.equal(entries.filter(entry => entry.type === 'session').length, 1, 'the header is written once');
    assert.equal(entries.filter(entry => asRecord(entry.message).role === 'user').length, 2);
    assert.equal(entries.filter(entry => asRecord(entry.message).role === 'assistant').length, 2);
});
/** Closes `session` and resumes its mirror in a fresh fake agent, which starts on Carbon/medium like agy's own default. */
async function reopen(session, extra = {}, env = {}) {
    await session.close();
    return acp.resumeAcpSession(session.sessionFile, {
        command: process.execPath, args: [FIXTURE], env: { ...process.env, FAKE_AGY_SCRIPT: 'default', ...env }, ...extra,
    });
}
const selection = (session) => [asRecord(session.state.model).id, session.state.thinkingLevel];
/** Requests sent since the last `session/resume`, as `method` or `configId=value`. */
function sentSinceResume(session) {
    const sent = mirrorEntries(session.sessionFile.replace(/\.jsonl$/, '.acp.jsonl')).filter(frame => frame.dir === 'out')
        .map(frame => asRecord(frame.msg));
    return sent.slice(sent.map(msg => msg.method).lastIndexOf('session/resume') + 1).map(({ method, params }) => method === 'session/set_config_option' ? `${String(asRecord(params).configId)}=${String(asRecord(params).value)}` : String(method));
}
const modelWarnings = (file) => mirrorEntries(file)
    .filter(entry => entry.type === 'custom_message' && entry.customType === acp.AGY_MODEL_WARNING_TYPE && entry.display === true)
    .map(entry => String(blockAt(entry.content).text));
test('resume restores the chosen model and level before the first prompt, without touching the mirror', async (t) => {
    const first = await launch('default', { model: 'google-antigravity/gemini-4-argon', thinking: 'high' });
    cleanup(t);
    await first.close();
    const before = fs.readFileSync(first.sessionFile, 'utf8');
    const resumed = await reopen(first);
    assert.deepEqual(selection(resumed), ['gemini-4-argon', 'high']);
    assert.equal(fs.readFileSync(first.sessionFile, 'utf8'), before, 'crash recovery needs an unchanged checkpoint');
    await resumed.prompt('after resume');
    assert.deepEqual(sentSinceResume(resumed), ['model=gemini-4-argon', 'thought_level=high', 'session/prompt']);
});
test('an explicit model on resume wins and becomes the choice; the level still comes back', async (t) => {
    const first = await launch('default', { model: 'gemini-4-argon', thinking: 'high' });
    cleanup(t);
    const second = await reopen(first, { model: 'gemini-4-hydrogen' });
    assert.deepEqual(selection(second), ['gemini-4-hydrogen', 'high']);
    const third = await reopen(second, { thinking: 'low' });
    assert.deepEqual(selection(third), ['gemini-4-hydrogen', 'low']);
    assert.deepEqual(selection(await reopen(third)), ['gemini-4-hydrogen', 'low']);
    assert.deepEqual(modelWarnings(first.sessionFile), []);
});
test('a resume that falls back warns with both models and keeps the choice for the next resume', async (t) => {
    const first = await launch('default', { model: 'gemini-4-argon', thinking: 'high' });
    cleanup(t);
    const fallen = await reopen(first, {}, { FAKE_AGY_RETIRED_MODEL: 'gemini-4-argon' });
    assert.deepEqual(selection(fallen), ['gemini-4-carbon', 'high']);
    const [warning] = modelWarnings(first.sessionFile);
    assert.match(warning, /should run on google-antigravity\/gemini-4-argon,.* last reported google-antigravity\/gemini-4-carbon \(Antigravity does not offer it\)/);
    assert.equal(thinkingStatus(fallen), warning);
    const stuck = await reopen(fallen, {}, { FAKE_AGY_SCRIPT: 'stuck-model' });
    assert.deepEqual(selection(stuck), ['gemini-4-carbon', 'high'], 'agy\'s report stands over the request');
    assert.match(modelWarnings(first.sessionFile)[1], /gemini-4-argon,.* last reported google-antigravity\/gemini-4-carbon \(Antigravity did not confirm/);
    // A restart passes the fallback it saw; the recorded choice still wins.
    assert.deepEqual(selection(await reopen(stuck, { observedModel: 'google-antigravity/gemini-4-carbon' })), ['gemini-4-argon', 'high']);
    assert.equal(modelWarnings(first.sessionFile).length, 2);
});
test('a session with no recorded choice resumes on the agent default, or on what a restart observed', async (t) => {
    const first = await launch('default');
    cleanup(t);
    // agy's default has moved on since the launch recorded the old one.
    const moved = { FAKE_AGY_DEFAULT_MODEL: 'gemini-3.8-flash' };
    const resumed = await reopen(first, {}, moved);
    assert.deepEqual(selection(resumed), ['gemini-3.8-flash', 'medium']);
    await resumed.prompt('hello');
    assert.deepEqual(sentSinceResume(resumed), ['session/prompt'], 'the reported launch default is not a choice');
    // Older mirrors may hold no model entries at all.
    await resumed.close();
    const header = fs.readFileSync(first.sessionFile, 'utf8').split('\n')[0];
    fs.writeFileSync(first.sessionFile, `${header}\n`);
    const bare = await reopen(resumed);
    assert.deepEqual(selection(bare), ['gemini-4-carbon', 'medium']);
    const restarted = await reopen(bare, { observedModel: 'google-antigravity/gemini-4-argon' });
    assert.deepEqual(selection(restarted), ['gemini-4-argon', 'medium']);
    assert.deepEqual(selection(await reopen(restarted)), ['gemini-4-carbon', 'medium'], 'an observed model is never recorded');
    assert.equal(fs.readFileSync(first.sessionFile, 'utf8'), `${header}\n`);
});
test('an agent that never answers config requests still resumes, inside one shared limit, with a warning', { timeout: 8000 }, async (t) => {
    const first = await launch('default', { model: 'gemini-4-argon', thinking: 'high' });
    cleanup(t);
    withEnv(t, { PI_DISH_SPAWN_TIMEOUT_MS: '3000' });
    const startedAt = Date.now();
    const silent = await reopen(first, {}, { FAKE_AGY_SCRIPT: 'config-silent' });
    assert.ok(Date.now() - startedAt < 2500, 'the resume finished before pi-dish would give up on it');
    assert.deepEqual(sentSinceResume(silent), ['model=gemini-4-argon'], 'nothing is sent after the limit');
    assert.deepEqual(selection(silent), ['gemini-4-carbon', 'medium']);
    assert.match(modelWarnings(first.sessionFile)[0], /gemini-4-argon,.* last reported google-antigravity\/gemini-4-carbon .*should be high, but Antigravity last reported medium/);
    // An explicit request is held as the choice, too.
    const asked = await reopen(silent, { model: 'gemini-4-hydrogen' }, { FAKE_AGY_SCRIPT: 'config-silent' });
    assert.deepEqual(selection(asked), ['gemini-4-carbon', 'medium']);
    assert.deepEqual(selection(await reopen(asked)), ['gemini-4-hydrogen', 'high']);
});
test('an empty success leaves the live model on agy\'s last report and keeps the request as the choice', async (t) => {
    const first = await launch('default', { model: 'gemini-4-argon', thinking: 'high' });
    cleanup(t);
    const empty = await reopen(first, {}, { FAKE_AGY_SCRIPT: 'config-empty' });
    assert.deepEqual(selection(empty), ['gemini-4-carbon', 'medium']);
    assert.match(modelWarnings(first.sessionFile)[0], /gemini-4-argon,.* last reported google-antigravity\/gemini-4-carbon/);
    await empty.setModel('google-antigravity', 'gemini-4-hydrogen');
    assert.deepEqual(selection(empty), ['gemini-4-carbon', 'medium']);
    assert.deepEqual(selection(await reopen(empty)), ['gemini-4-hydrogen', 'high']);
});
test('a model that thinking puts back is caught by the check after all settings', async (t) => {
    const first = await launch('default', { model: 'gemini-4-argon', thinking: 'high' });
    cleanup(t);
    const reset = await reopen(first, {}, { FAKE_AGY_SCRIPT: 'thinking-resets-model' });
    assert.deepEqual(selection(reset), ['gemini-4-carbon', 'high']);
    assert.match(modelWarnings(first.sessionFile)[0], /gemini-4-argon,.* last reported google-antigravity\/gemini-4-carbon \(the model changed again/);
});
test('surfaces prompt RPC errors and refusals even when no chunks streamed', async (t) => {
    const errored = await launch('prompt-error');
    cleanup(t, errored);
    const errorEvents = capture(errored);
    await errored.prompt('trigger quota error');
    await until(() => errorEvents.some(event => event.event === 'turn_end'));
    const errorAssistant = messages(errorEvents, 'assistant')[0];
    assert.equal(errorAssistant.stopReason, 'error');
    assert.equal(errorAssistant.errorMessage, 'Quota exhausted');
    const persistedError = mirrorEntries(errored.sessionFile)
        .flatMap(entry => asRecord(entry.message).role === 'assistant' ? [asRecord(entry.message)] : [])[0];
    assert.equal(persistedError.errorMessage, 'Quota exhausted');
    const refused = await launch('refusal');
    cleanup(t, refused);
    const refusalEvents = capture(refused);
    await refused.prompt('trigger refusal');
    await until(() => refusalEvents.some(event => event.event === 'turn_end'));
    const refusalAssistant = messages(refusalEvents, 'assistant')[0];
    assert.equal(refusalAssistant.stopReason, 'error');
    assert.equal(refusalAssistant.errorMessage, 'Antigravity refused this request.');
    assert.equal(asRecord(refusalAssistant.usage).totalTokens, 130);
});
test('preserves usage on tool-only turns and trims whole-file diffs into hunks', async (t) => {
    const session = await launch('tool-only');
    cleanup(t, session);
    const events = capture(session);
    await session.prompt('edit big file');
    await until(() => events.some(event => event.event === 'turn_end'));
    const assistants = messages(events, 'assistant');
    assert.equal(assistants.length, 2, 'toolUse segment plus trailing usage shell');
    assert.equal(assistants[0].stopReason, 'toolUse');
    assert.equal(assistants[1].stopReason, 'stop');
    assert.deepEqual(assistants[1].content, []);
    assert.equal(asRecord(assistants[1].usage).totalTokens, 130);
    const entries = mirrorEntries(session.sessionFile);
    const editResult = entries.flatMap(entry => {
        const message = asRecord(entry.message);
        return message.role === 'toolResult' && message.toolName === 'edit' ? [message] : [];
    })[0];
    const diff = String(blockAt(editResult.content).text ?? '');
    assert.match(diff, /@@ -198,7 \+198,7 @@/);
    assert.match(diff, /-line_200 = 200/);
    assert.match(diff, /\+line_200 = "edited"/);
    assert.ok(diff.split('\n').length < 20, `whole-file diff was not trimmed (${diff.split('\n').length} lines)`);
});
test('persists attached images in user mirror entries without empty text blocks', async (t) => {
    const session = await launch('default');
    cleanup(t, session);
    const events = capture(session);
    await session.prompt('', { images: [{ type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' }] });
    await until(() => events.some(event => event.event === 'turn_end'));
    const entries = mirrorEntries(session.sessionFile);
    const user = entries.flatMap(entry => asRecord(entry.message).role === 'user' ? [asRecord(entry.message)] : [])[0];
    const content = Array.isArray(user.content) ? user.content.map(asRecord) : [];
    assert.equal(content.length, 1, 'image-only prompt omits an empty text block');
    assert.deepEqual(content[0], { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' });
});
test('formats multi-region diffs, caps giant writes, and fills read_file placeholders', () => {
    const base = Array.from({ length: 1000 }, (_, i) => `rule_${i} { color: red; }`);
    const multi = [...base];
    multi.splice(20, 1, 'rule_20 { color: blue; }', 'rule_20_extra { display: block; }');
    multi.splice(801, 1, 'rule_800 { color: green; }');
    const editCall = acpTranscript.normalizeAcpTool({ name: 'edit_file', args: { Path: '/proj/style.css' } });
    const multiDiff = acpTranscript.acpToolResult({
        status: 'completed',
        content: [{ type: 'diff', path: '/proj/style.css', oldText: base.join('\n') + '\n', newText: multi.join('\n') + '\n' }],
    }, editCall).text;
    const hunks = multiDiff.split('\n').filter(line => line.startsWith('@@ '));
    assert.equal(hunks.length, 2, 'far-apart edits split into two compact hunks');
    assert.match(multiDiff, /-rule_20 \{ color: red; \}/);
    assert.match(multiDiff, /\+rule_20_extra \{ display: block; \}/);
    assert.match(multiDiff, /-rule_800 \{ color: red; \}/);
    assert.match(multiDiff, /\+rule_800 \{ color: green; \}/);
    assert.ok(multiDiff.split('\n').length < 30, `multi-region diff was not trimmed (${multiDiff.split('\n').length} lines)`);
    const writeCall = acpTranscript.normalizeAcpTool({ name: 'write_file', args: { Path: '/proj/huge.txt' } });
    const huge = Array.from({ length: 320 }, (_, i) => `added_${i}`).join('\n') + '\n';
    const cappedDiff = acpTranscript.acpToolResult({
        status: 'completed',
        content: [{ type: 'diff', path: '/proj/huge.txt', oldText: '', newText: huge }],
    }, writeCall).text;
    assert.match(cappedDiff, /\.\.\. \(121 more diff lines\)$/);
    assert.equal(cappedDiff.split('\n').length, 202, 'path line + 200 diff lines + omission trailer');
    const readCall = acpTranscript.normalizeAcpTool({ name: 'read_file', args: { Path: '/proj/README.md' } });
    assert.equal(acpTranscript.acpToolResult({ status: 'in_progress' }, readCall).text, '', 'running reads keep empty partial text');
    assert.equal(acpTranscript.acpToolResult({ status: 'completed' }, readCall).text, '/proj/README.md\n(content not reported by agy)');
});
test('acpToolResult and extractAcpImageBlock preserve inline, resource, and contained local images', () => {
    const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const imgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-acp-img-'));
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-acp-out-'));
    try {
        const localPng = path.join(imgDir, 'chart.png');
        fs.writeFileSync(localPng, Buffer.from(pngB64, 'base64'));
        const sysPng = path.join(imgDir, '.system_generated', 'internal.png');
        fs.mkdirSync(path.dirname(sysPng), { recursive: true });
        fs.writeFileSync(sysPng, Buffer.from(pngB64, 'base64'));
        const outsidePng = path.join(outsideDir, 'secret.png');
        fs.writeFileSync(outsidePng, Buffer.from(pngB64, 'base64'));
        const symPng = path.join(imgDir, 'escape.png');
        fs.symlinkSync(outsidePng, symPng);
        const call = acpTranscript.normalizeAcpTool({ name: 'image-generator', args: {} });
        const res = acpTranscript.acpToolResult({
            status: 'completed',
            content: [
                { type: 'content', content: { type: 'text', text: 'Generated chart' } },
                { type: 'image', data: `data:image/png;base64,${pngB64}`, mimeType: 'image/png' },
                { type: 'resource', resource: { mimeType: 'image/webp', blob: pngB64 } },
                { type: 'resource_link', uri: `file://${localPng}`, mimeType: 'image/png' },
                { type: 'resource_link', uri: `file://${sysPng}`, mimeType: 'image/png' },
                { type: 'resource_link', uri: `file://${symPng}`, mimeType: 'image/png' },
                { type: 'resource_link', uri: `file://${outsidePng}`, mimeType: 'image/png' },
            ],
        }, call, { allowedRoots: [imgDir] });
        assert.equal(res.text, 'Generated chart');
        assert.equal(res.images?.length, 3, 'keeps inline image, resource blob, and contained local file; drops internal/symlink/outside');
        assert.equal(res.images?.[0].data, pngB64);
        assert.equal(res.images?.[1].mimeType, 'image/webp');
        assert.equal(res.images?.[2].data, pngB64);
        // read_file on a contained image surfaces the image block too.
        const readImgCall = acpTranscript.normalizeAcpTool({ name: 'read_file', args: { Path: localPng } });
        const readRes = acpTranscript.acpToolResult({ status: 'completed' }, readImgCall, { allowedRoots: [imgDir] });
        assert.equal(readRes.images?.length, 1);
        assert.equal(readRes.images?.[0].mimeType, 'image/png');
    }
    finally {
        fs.rmSync(imgDir, { recursive: true, force: true });
        fs.rmSync(outsideDir, { recursive: true, force: true });
    }
});
test('askFromElicitation and askElicitationResult support multi-select array items (anyOf and enum)', () => {
    const ask = acpTranscript.askFromElicitation('elicit-1', {
        message: 'The agent has a question.',
        requestedSchema: {
            type: 'object',
            required: ['q2'],
            properties: {
                q1: {
                    type: 'array',
                    title: 'Pick colors',
                    items: {
                        anyOf: [
                            { const: '1', title: '(Recommended) Red' },
                            { const: '2', title: 'Blue' },
                            { const: '3', title: 'Green' },
                        ],
                    },
                },
                q1_other: { type: 'string', title: 'Other' },
                q2: {
                    type: 'array',
                    title: 'Targets',
                    items: {
                        type: 'string',
                        enum: ['web', 'cli'],
                        enumNames: ['Web UI', 'CLI'],
                    },
                },
            },
        },
    }, []);
    assert.ok(ask, 'multi-select ask');
    const reqQuestions = ask.request.questions;
    assert.equal(reqQuestions.length, 2);
    assert.equal(reqQuestions[0].multi, true);
    assert.equal(reqQuestions[0].recommended, 0, 'detects (Recommended) directly from schema title');
    assert.deepEqual(reqQuestions[0].options.map(o => o.label), ['Red', 'Blue', 'Green']);
    assert.equal(reqQuestions[1].multi, true);
    assert.deepEqual(reqQuestions[1].options.map(o => o.label), ['Web UI', 'CLI']);
    const submitted = acpTranscript.askElicitationResult({
        value: {
            kind: 'submit',
            results: [
                { id: 'q1', selectedOptions: ['Red', 'Green'], customInput: 'Yellow' },
                { id: 'q2', selectedOptions: [], customInput: '' },
            ],
        },
    }, ask.questions);
    assert.deepEqual(submitted, {
        action: 'accept',
        content: { q1: ['1', '3'], q1_other: 'Yellow', q2: [] },
    });
});
test('normalises agy /usage JSON to Gemini-only windows and rejects error envelopes', () => {
    const reports = acpTranscript.normalizeAgyUsageReports({
        status: 'SUCCESS',
        command: {
            name: 'usage',
            data: {
                groups: [{
                        name: 'Gemini Models',
                        buckets: [
                            { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.9, reset_time: '2026-11-24T23:38:49Z' },
                            { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0, reset_time: '2026-11-18T04:38:49Z' },
                        ],
                    }, {
                        name: 'Claude and GPT models',
                        buckets: [
                            { id: '3p-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.5, reset_time: '2026-11-25T01:38:04Z' },
                        ],
                    }],
            },
        },
    }, { planType: 'Google AI Ultra', fetchedAt: 1700000000000 });
    assert.equal(reports.length, 1);
    assert.equal(reports[0].provider, 'google-antigravity');
    assert.equal(reports[0].planType, 'Google AI Ultra');
    assert.equal(reports[0].limits.length, 2, '3p buckets are excluded');
    assert.equal(reports[0].limits[0].label, '5 hours');
    assert.equal(reports[0].limits[0].usedFraction, 1);
    assert.equal(reports[0].limits[0].status, 'exhausted');
    assert.equal(reports[0].limits[1].label, '7 days');
    assert.ok(Math.abs(reports[0].limits[1].usedFraction - 0.1) < 1e-9);
    assert.equal(reports[0].limits[1].resetsAt, Date.parse('2026-11-24T23:38:49Z'));
    assert.throws(() => acpTranscript.normalizeAgyUsageReports({ status: 'ERROR', error: 'authentication required' }), /authentication required/);
});
/**
 * In-process ACP child backed by PassThrough streams and a virtual `Date.now`
 * clock so timing scenarios test exact millisecond spans without wall-clock or
 * pipe scheduling jitter.
 */
async function startClockedAcpSession(t, initialNow = 1_700_000_000_000) {
    let now = initialNow;
    t.mock.method(Date, 'now', () => now);
    const { createJsonLineSplitter } = require('../lib/line-splitter.js');
    const stdin = new node_stream_1.PassThrough();
    const stdout = new node_stream_1.PassThrough();
    const stderr = new node_stream_1.PassThrough();
    let alive = true;
    const proc = Object.assign(new node_events_1.EventEmitter(), {
        pid: 424242,
        stdin,
        stdout,
        stderr,
        kill() {
            if (!alive)
                return false;
            alive = false;
            proc.emit('exit', 0);
            return true;
        },
    });
    const sessionId = crypto.randomUUID();
    const send = (frame) => {
        stdout.write(JSON.stringify(frame) + '\n');
    };
    let promptId = null;
    stdin.on('data', createJsonLineSplitter((frame) => {
        const id = frame.id;
        switch (frame.method) {
            case 'initialize':
                send({
                    jsonrpc: '2.0',
                    id,
                    result: {
                        protocolVersion: 1,
                        agentInfo: { name: 'Antigravity ACP Server', version: '1.5.10' },
                        agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
                    },
                });
                return;
            case 'session/new':
                send({
                    jsonrpc: '2.0',
                    id,
                    result: {
                        sessionId,
                        configOptions: [{
                                id: 'model',
                                name: 'Model',
                                category: 'model',
                                type: 'select',
                                currentValue: 'gemini-4-carbon',
                                options: [{ value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' }],
                            }],
                    },
                });
                return;
            case 'session/prompt':
                if (typeof id === 'number')
                    promptId = id;
                return;
            case 'session/close':
                send({ jsonrpc: '2.0', id, result: {} });
                proc.kill();
                return;
            default:
                return;
        }
    }));
    const session = new acp.AcpSession(proc, workDir);
    cleanup(t, session);
    await session._start({ cwd: workDir });
    return {
        session,
        advance(ms) { now += ms; },
        update(update) {
            send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update } });
        },
        finishPrompt(stopReason = 'end_turn') {
            assert.notEqual(promptId, null, 'session/prompt request was received');
            const id = promptId;
            promptId = null;
            send({
                jsonrpc: '2.0',
                id,
                result: {
                    stopReason,
                    usage: {
                        inputTokens: 120,
                        outputTokens: 8,
                        cachedReadTokens: 0,
                        cachedWriteTokens: 0,
                        thoughtTokens: 2,
                        totalTokens: 130,
                    },
                },
            });
        },
    };
}
/** Replays the two-step timing turn (110ms TTFT + sibling tool + 140ms tool wait + 110ms TTFT + 10ms stream). */
async function runTimingTurn(harness) {
    const { session, advance, update, finishPrompt } = harness;
    const file = path.join(workDir, 'README.md');
    await session.prompt('measure generation speed');
    // Step 1: 110ms TTFT -> usage_update -> two sibling tool calls in one batch.
    advance(110);
    update({ sessionUpdate: 'usage_update', used: 400, size: 1048576 });
    update({
        sessionUpdate: 'tool_call',
        toolCallId: 'call-r1',
        name: 'read_file',
        args: { Path: file },
        status: 'in_progress',
        kind: 'read',
        title: 'File README.md',
        rawInput: { Path: file },
    });
    update({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-r1',
        name: 'read_file',
        status: 'completed',
        title: 'File README.md',
        kind: 'read',
    });
    advance(5);
    update({
        sessionUpdate: 'tool_call',
        toolCallId: 'call-r2',
        name: 'run_command',
        args: { CommandLine: 'sleep 0.14', WaitMsBeforeAsync: 5000 },
        status: 'in_progress',
        kind: 'execute',
        title: 'sleep 0.14',
        rawInput: { CommandLine: 'sleep 0.14', WaitMsBeforeAsync: 5000 },
    });
    // 140ms of synchronous tool execution (must NOT count toward LLM genMs).
    advance(140);
    update({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-r2',
        name: 'run_command',
        status: 'completed',
        title: 'sleep 0.14',
        kind: 'execute',
        content: [{ type: 'content', content: { type: 'text', text: 'done\n' } }],
        rawOutput: { output: 'done\n', exit_code: 0 },
    });
    // Step 2: 110ms TTFT -> quick 10ms stream -> turn end.
    advance(110);
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Measured ' } });
    advance(10);
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'reply.' } });
    update({ sessionUpdate: 'usage_update', used: 520, size: 1048576 });
    finishPrompt('end_turn');
}
test('includes TTFT per LLM step, skips tool execution and sibling batch calls, and pairs turn usage with turnDurationMs', async (t) => {
    const sessionFiles = require('../lib/session-files.js');
    const harness = await startClockedAcpSession(t);
    const { session } = harness;
    const events = capture(session);
    await runTimingTurn(harness);
    assert.ok(events.some(event => event.event === 'turn_end'), 'turn completed');
    const parsed = sessionFiles.readSessionMessages(session.sessionFile);
    const assistants = parsed.filter(m => m.role === 'assistant');
    assert.equal(assistants.length, 3, 'two toolUse segments + final stop segment');
    assert.equal(assistants[0].durationMs, 110, `step 1 includes TTFT (${assistants[0].durationMs}ms)`);
    assert.equal(assistants[0].ttftMs, 110, `step 1 records TTFT (${assistants[0].ttftMs}ms)`);
    assert.equal(assistants[1].durationMs, undefined, 'sibling tool call in the same LLM batch does not invent a second step');
    assert.equal(assistants[1].ttftMs, undefined);
    assert.equal(assistants[2].durationMs, 230, `closing message durationMs covers both LLM steps including TTFT (${assistants[2].durationMs}ms) and excludes the 140ms tool execution window`);
    assert.equal(assistants[2].ttftMs, 110, `closing step records its own TTFT (${assistants[2].ttftMs}ms)`);
    assert.equal(assistants[2].streamMs, 10, `closing message streamMs isolates post-TTFT streaming (${assistants[2].streamMs}ms)`);
    const stats = sessionFiles.getSessionStats(session.sessionFile);
    assert.equal(stats.responseTiming.measured, 2, 'only the two real LLM calls count as measured responses');
    assert.equal(stats.ttftTiming.measured, 2, 'both real LLM calls report TTFT');
    assert.equal(stats.ttftTiming.medianMs, 110);
    assert.equal(stats.genMs, assistants[2].durationMs, 'session genMs matches the turn LLM duration without double counting');
    assert.equal(stats.genOutput, 8);
    assert.equal(stats.streamOutput, 8);
    assert.deepEqual(stats.providers, ['google-antigravity']);
    assert.deepEqual(stats.apis, ['acp']);
    const indexed = sessionFiles.buildIndexedUsageFromContent(fs.readFileSync(session.sessionFile, 'utf8'));
    assert.equal(indexed.total.measured, 2);
    assert.equal(indexed.total.ttftCount, 2);
    assert.equal(indexed.total.durationMs, stats.genMs, 'indexed per-step sum equals turnDurationMs without double counting');
    assert.equal(indexed.total.genMs, stats.genMs);
    assert.equal(indexed.total.genOutput, 8);
    assert.deepEqual(indexed.models['google-antigravity/gemini-4-carbon'].apis, ['acp']);
});
test('sibling batch tool call keeps durationMs undefined when the clock ticks during message_start', async (t) => {
    const sessionFiles = require('../lib/session-files.js');
    const harness = await startClockedAcpSession(t);
    const { session, advance } = harness;
    let messageStarts = 0;
    let tickedDuringSibling = false;
    session.on('message_start', () => {
        messageStarts++;
        if (messageStarts === 2) {
            // Simulate a 1ms wall-clock rollover while message_start listeners run
            // between _ensureSegment(false) and _closeSegment('toolUse', ...).
            advance(1);
            tickedDuringSibling = true;
        }
    });
    await runTimingTurn(harness);
    assert.equal(tickedDuringSibling, true, 'clock advanced inside the sibling tool call message_start listener');
    const parsed = sessionFiles.readSessionMessages(session.sessionFile);
    const assistants = parsed.filter(m => m.role === 'assistant');
    assert.equal(assistants.length, 3);
    assert.equal(assistants[1].durationMs, undefined, 'sibling tool call stays unmeasured across a clock tick during message_start');
    assert.equal(assistants[1].ttftMs, undefined);
    const stats = sessionFiles.getSessionStats(session.sessionFile);
    assert.equal(stats.responseTiming.measured, 2, 'sibling batch tool call does not increment measured responses');
    const indexed = sessionFiles.buildIndexedUsageFromContent(fs.readFileSync(session.sessionFile, 'utf8'));
    assert.equal(indexed.total.measured, 2, 'sibling batch tool call does not increment indexed measured count');
    assert.equal(indexed.total.durationMs, stats.genMs);
});
test('plan widget clears on empty entries, tool results enrich from brain step output, and running bash streams task logs', async (t) => {
    // Pure unit check on planWidgetRequest clearing empty plans.
    const clearReq = acpTranscript.planWidgetRequest('plan-clear-1', []);
    assert.ok(clearReq);
    assert.equal(clearReq.widgetKey, 'agy-plan');
    assert.deepEqual(clearReq.widgetLines, []);
    const session = await launch('tasks-and-plan');
    cleanup(t, session);
    const events = capture(session);
    // Seed Antigravity brain step output and running task log for this session id.
    const sysDir = path.join(tmp, '.gemini', 'antigravity-cli', 'brain', session.id, '.system_generated');
    fs.mkdirSync(path.join(sysDir, 'logs'), { recursive: true });
    fs.mkdirSync(path.join(sysDir, 'steps', '2'), { recursive: true });
    fs.mkdirSync(path.join(sysDir, 'tasks'), { recursive: true });
    fs.writeFileSync(path.join(sysDir, 'logs', 'transcript.jsonl'), [
        JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'swarm', args: {} }] }),
        JSON.stringify({ step_index: 2, type: 'GENERIC', status: 'DONE', content: 'Spawned worker @reader' }),
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(sysDir, 'steps', '2', 'output.txt'), 'Spawned worker @reader (conv-123)\n');
    fs.writeFileSync(path.join(sysDir, 'tasks', 'task-7.log'), 'building bundle...\nwatching for changes...\n');
    await session.prompt('run tasks');
    await until(() => session.getPlan().length === 2, 3000);
    assert.equal(session.getPlan()[0].content, 'Verify auth fix');
    await until(() => events.some(e => e.event === 'turn_end'), 5000);
    assert.deepEqual(session.getPlan(), [], 'empty plan update clears getPlan()');
    const planWidgets = events
        .filter(e => e.event === 'extension_ui_request' && asRecord(e.data).widgetKey === 'agy-plan')
        .map(e => asRecord(e.data).widgetLines);
    assert.equal(planWidgets.length, 2);
    assert.equal(Array.isArray(planWidgets[0]) ? planWidgets[0].length : 0, 2);
    assert.deepEqual(planWidgets[1], [], 'clearing widget emits empty widgetLines');
    const swarmEnd = events.find(e => e.event === 'tool_execution_end' && asRecord(e.data).toolCallId === 'call-swarm-1');
    assert.ok(swarmEnd, 'swarm tool_execution_end emitted');
    const swarmText = blockAt(asRecord(asRecord(swarmEnd.data).result).content).text;
    assert.match(String(swarmText ?? ''), /Spawned worker @reader \(conv-123\)/);
    const bgUpdates = events
        .filter(e => e.event === 'tool_execution_update' && asRecord(e.data).toolCallId === 'call-bg-log')
        .map(e => String(blockAt(asRecord(asRecord(e.data).partialResult).content).text ?? ''));
    assert.ok(bgUpdates.some(text => text.includes('watching for changes...')), `expected running bash tool to stream task-7.log tail, got: ${JSON.stringify(bgUpdates)}`);
});
test('side-session notifications and requests arriving during open or after close never leak into the main session', async (t) => {
    const session = await launch('side-trailing-close');
    cleanup(t, session);
    const events = capture(session);
    const sideId = await session.openSideSession();
    const controller = new AbortController();
    const deltas = [];
    const answer = await session.promptSideSession(sideId, 'quick check', {
        signal: controller.signal,
        onTextDelta: delta => { deltas.push(delta); },
    });
    assert.match(answer, /answered "quick check"/);
    assert.ok(deltas.join('').includes('quick check'));
    await session.closeSideSession(sideId);
    await (0, promises_1.setTimeout)(60);
    assert.equal(eventCount(events, 'message_start'), 0, 'no side chunk opened a main assistant message');
    assert.equal(eventCount(events, 'message_update'), 0, 'no early, trailing, or post-close side chunk streamed to main');
    const dialogEvents = events.filter(e => e.event === 'extension_ui_request' && asRecord(e.data).method === 'select');
    assert.equal(dialogEvents.length, 0, 'trailing side-session permission request was cancelled instead of shown on main');
    const rawMirror = fs.readFileSync(session.sessionFile, 'utf8');
    assert.doesNotMatch(rawMirror, /EARLY SIDE CHUNK|TRAILING SIDE CHUNK|POST-CLOSE SIDE CHUNK/);
    await session.prompt('main turn still works');
    await until(() => events.some(e => e.event === 'turn_end'));
    assert.ok(assistantText(messages(events, 'assistant')).length > 0);
});
test('a reused import agent replays messages for every imported conversation, not only the first', async (t) => {
    const sessionFiles = require('../lib/session-files.js');
    const conv1 = { sessionId: '11111111-1111-4111-8111-111111111111', cwd: workDir, title: 'First import', updatedAt: '2026-11-23T10:00:00Z' };
    const conv2 = { sessionId: '22222222-2222-4222-8222-222222222222', cwd: workDir, title: 'Second import', updatedAt: '2026-11-23T10:05:00Z' };
    const agent = await acp.createAcpImportAgent({
        cwd: workDir,
        command: process.execPath,
        args: [FIXTURE],
        env: { ...process.env, FAKE_AGY_SCRIPT: 'default', FAKE_AGY_LIST: JSON.stringify([conv1, conv2]) },
    });
    cleanup(t, agent);
    const listed = await agent.listConversations();
    assert.equal(listed.length, 2);
    const file1 = path.join(tmp, 'import-1.jsonl');
    const file2 = path.join(tmp, 'import-2.jsonl');
    await agent.importConversation(listed[0], file1);
    await agent.importConversation(listed[1], file2);
    const msgs1 = sessionFiles.readSessionMessages(file1);
    const msgs2 = sessionFiles.readSessionMessages(file2);
    assert.ok(msgs1.length >= 6, `first imported mirror has messages (got ${msgs1.length})`);
    assert.equal(msgs2.length, msgs1.length, `second imported mirror must preserve all messages (got ${msgs2.length} vs ${msgs1.length})`);
    assert.ok(JSON.stringify(msgs2).includes('README.md contains a single heading.'));
});
test('reconciling a finished brain tool refreshes lastOutputAt and resets prose state', async (t) => {
    const brainDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-acp-reconcile-'));
    withEnv(t, {
        PI_DISH_AGY_AUTONOMOUS_IDLE_MS: '60',
        PI_DISH_AGY_UNFINISHED_IDLE_MS: '350',
        PI_DISH_AGY_BRAIN_DIR: brainDir,
    });
    t.after(() => fs.rmSync(brainDir, { recursive: true, force: true }));
    const session = await launch('background-abort');
    cleanup(t, session);
    const events = capture(session);
    const times = timed(session, events);
    const sysDir = path.join(brainDir, session.nativeSessionId, '.system_generated');
    const transcriptFile = path.join(sysDir, 'logs', 'transcript.jsonl');
    fs.mkdirSync(path.dirname(transcriptFile), { recursive: true });
    await session.prompt('run npm test');
    await until(() => assistantText(messages(events, 'assistant')).includes('Running long background task.'));
    // Wait long enough for pre-reconcile lastOutputAt to be stale while lastOutputWasProse is true.
    await (0, promises_1.setTimeout)(200);
    assert.equal(session.hasActiveToolWork, true);
    assert.equal(eventCount(events, 'turn_end'), 0);
    const sid = session.nativeSessionId;
    const nowIso = new Date().toISOString();
    fs.writeFileSync(transcriptFile, [
        { step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', created_at: nowIso, tool_calls: [{ name: 'run_command', args: { CommandLine: JSON.stringify('npm test'), WaitMsBeforeAsync: '5000' } }] },
        { step_index: 2, type: 'GENERIC', status: 'RUNNING', created_at: nowIso, content: `Tool is running as a background task with task id: ${sid}/task-1` },
        { step_index: 3, type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: nowIso, content: `<SYSTEM_MESSAGE>\n[Message] timestamp=${nowIso} sender=${sid}/task-1 priority=MESSAGE_PRIORITY_LOW content=Task id "${sid}/task-1" finished with result:\nCommand exited with code 0.\n</SYSTEM_MESSAGE>` },
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    await until(() => eventCount(events, 'tool_execution_end') === 1, 5000);
    const reconciledAt = Date.now();
    assert.equal(session.hasActiveToolWork, false);
    // Reconciliation refreshed lastOutputAt and reset lastOutputWasProse = false, so the turn
    // stays alive past the 60ms short prose window until the 350ms unfinished-idle window expires.
    await (0, promises_1.setTimeout)(140);
    assert.equal(session.turnInProgress, true, 'reconciled tool resets prose state and waits unfinished-idle window');
    assert.equal(eventCount(events, 'turn_end'), 0);
    await until(() => eventCount(events, 'turn_end') === 1, 5000);
    assert.ok(turnEndedAt(events, times) - reconciledAt >= 280, 'waited full unfinished-idle window after reconciliation');
});
test('respondExtensionUI refreshes lastOutputAt, resets prose state, and re-arms the autonomous idle timer', async (t) => {
    withEnv(t, {
        PI_DISH_AGY_AUTONOMOUS_IDLE_MS: '60',
        PI_DISH_AGY_UNFINISHED_IDLE_MS: '350',
        FAKE_AGY_FINAL_DELAY_MS: '180',
    });
    const session = await launch('autonomous-permission');
    cleanup(t, session);
    const events = capture(session);
    await session.prompt('build and deploy');
    await until(() => events.some(e => e.event === 'extension_ui_request' && asRecord(e.data).method === 'select'), 5000);
    const request = asRecord(events.find(e => e.event === 'extension_ui_request' && asRecord(e.data).method === 'select').data);
    // Wait longer than the entire unfinished-idle window while the dialog is open so
    // the pre-dialog lastOutputAt is stale and lastOutputWasProse is true.
    await (0, promises_1.setTimeout)(400);
    assert.equal(session.turnInProgress, true, 'open dialog holds the autonomous turn alive');
    assert.equal(eventCount(events, 'turn_end'), 0);
    await session.respondExtensionUI(String(request.id), { value: 'Allow' });
    // Fake agent waits 180ms (> 60ms short idle window, < 350ms unfinished window) before replying.
    await (0, promises_1.setTimeout)(110);
    assert.equal(session.turnInProgress, true, 'respondExtensionUI gives the autonomous turn a fresh unfinished-idle grace period');
    assert.equal(eventCount(events, 'turn_end'), 0);
    await until(() => eventCount(events, 'turn_end') > 0, 5000);
    assert.deepEqual(events.map(e => e.event).filter(name => name === 'turn_start' || name === 'turn_end'), ['turn_start', 'turn_end'], 'post-approval reply stays in the same turn');
    assert.match(assistantText(messages(events, 'assistant')), /Approved:allow\./);
});
test('speculative foreign notifications during openSideSession isolate in memory without persisting to side-chats.json', async (t) => {
    const session = await launch('side-speculative-open');
    cleanup(t, session);
    const events = capture(session);
    const speculativeSid = '33333333-3333-4333-8333-333333333333';
    const sideId = await session.openSideSession();
    await (0, promises_1.setTimeout)(30);
    assert.equal(eventCount(events, 'message_start'), 0, 'speculative foreign frame did not open a main assistant message');
    assert.equal(eventCount(events, 'message_update'), 0, 'speculative foreign frame did not leak to main');
    const rawMirror = fs.readFileSync(session.sessionFile, 'utf8');
    assert.doesNotMatch(rawMirror, /SPECULATIVE FOREIGN CHUNK/);
    const persistedIds = acp.readAgySideChatIds();
    assert.equal(persistedIds.has(speculativeSid), false, 'speculative foreign sid must not be persisted to side-chats.json');
    assert.equal(persistedIds.has(sideId), true, 'confirmed side-chat id from session/new is persisted');
    await session.closeSideSession(sideId);
});
test('unknown live foreign session notifications and requests never leak into the adopted main session', async (t) => {
    const session = await launch('foreign-live');
    cleanup(t, session);
    const events = capture(session);
    const foreignSid = '44444444-4444-4444-8444-444444444444';
    await session.prompt('check foreign isolation');
    await until(() => eventCount(events, 'turn_end') === 1, 5000);
    const text = assistantText(messages(events, 'assistant'));
    assert.doesNotMatch(text, /FOREIGN LEAK CHUNK/);
    assert.match(text, /empty-sid-ok/, 'updates with empty sessionId still route to main');
    assert.notEqual(session.state.sessionName, 'Foreign Title', 'foreign session_info_update must not overwrite main title');
    const uiDialogs = events.filter(e => e.event === 'extension_ui_request' && (asRecord(e.data).method === 'select' || asRecord(e.data).method === 'ask'));
    assert.equal(uiDialogs.length, 0, 'foreign permission/elicitation requests must not open dialogs on main');
    assert.equal(session.extUIState.dialogs.size, 0);
    const match = /foreign-responses:(\{.*\})/.exec(text);
    assert.ok(match, `expected recorded foreign responses in reply, got: ${text}`);
    const recorded = asRecord(JSON.parse(match[1]));
    assert.deepEqual(asRecord(recorded.perm).result, { outcome: { outcome: 'cancelled' } });
    assert.deepEqual(asRecord(recorded.elicit).result, { action: 'cancel' });
    assert.equal(asRecord(asRecord(recorded.unknown).error).code, -32601);
    const rawMirror = fs.readFileSync(session.sessionFile, 'utf8');
    assert.doesNotMatch(rawMirror, /FOREIGN LEAK CHUNK|Foreign Title/);
    assert.equal(acp.readAgySideChatIds().has(foreignSid), false, 'unknown foreign sid is not persisted as a side chat');
});
test('session/load replay passes allowedRoots so contained local images survive import while outside, importer-fallback, and relative paths stay blocked', async (t) => {
    const sessionFiles = require('../lib/session-files.js');
    const pngHeader = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    const distinctPng = (tag) => Buffer.concat([pngHeader, Buffer.from(tag, 'utf8')]);
    const cwd1Buf = distinctPng('cwd1-image');
    const cwd2Buf = distinctPng('cwd2-image');
    const outsideBuf = distinctPng('outside-secret');
    const importerBuf = distinctPng('importer-secret');
    const brain3Buf = distinctPng('brain3-image');
    const brain4Buf = distinctPng('brain4-image');
    const cwd1 = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-replay-cwd1-'));
    const cwd2 = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-replay-cwd2-'));
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-replay-out-'));
    const brainDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-replay-brain-'));
    const importerChart = path.join(workDir, 'chart.png');
    t.after(() => {
        fs.rmSync(cwd1, { recursive: true, force: true });
        fs.rmSync(cwd2, { recursive: true, force: true });
        fs.rmSync(outsideDir, { recursive: true, force: true });
        fs.rmSync(brainDir, { recursive: true, force: true });
        fs.rmSync(importerChart, { force: true });
    });
    fs.writeFileSync(path.join(cwd1, 'chart.png'), cwd1Buf);
    fs.writeFileSync(path.join(cwd2, 'chart.png'), cwd2Buf);
    fs.writeFileSync(importerChart, importerBuf);
    const outsidePng = path.join(outsideDir, 'secret.png');
    fs.writeFileSync(outsidePng, outsideBuf);
    const conv1 = { sessionId: '33333333-3333-4333-8333-333333333333', cwd: cwd1, title: 'Img 1', updatedAt: '2026-11-23T10:00:00Z' };
    const conv2 = { sessionId: '44444444-4444-4444-8444-444444444444', cwd: cwd2, title: 'Img 2', updatedAt: '2026-11-23T10:05:00Z' };
    const conv3 = { sessionId: '55555555-5555-4555-8555-555555555555', cwd: '', title: 'No Cwd', updatedAt: '2026-11-23T10:10:00Z' };
    const conv4 = { sessionId: '66666666-6666-4666-8666-666666666666', cwd: 'relative/subdir', title: 'Rel Cwd', updatedAt: '2026-11-23T10:15:00Z' };
    fs.mkdirSync(path.join(brainDir, conv3.sessionId), { recursive: true });
    fs.writeFileSync(path.join(brainDir, conv3.sessionId, 'brain.png'), brain3Buf);
    fs.mkdirSync(path.join(brainDir, conv4.sessionId), { recursive: true });
    fs.writeFileSync(path.join(brainDir, conv4.sessionId, 'brain.png'), brain4Buf);
    withEnv(t, { PI_DISH_AGY_BRAIN_DIR: brainDir });
    const agent = await acp.createAcpImportAgent({
        cwd: workDir,
        command: process.execPath,
        args: [FIXTURE],
        env: {
            ...process.env,
            PI_DISH_AGY_BRAIN_DIR: brainDir,
            FAKE_AGY_SCRIPT: 'replay-images',
            FAKE_AGY_OUTSIDE_IMAGE: outsidePng,
            FAKE_AGY_LIST: JSON.stringify([conv1, conv2, conv3, conv4]),
        },
    });
    cleanup(t, agent);
    const listed = await agent.listConversations();
    const file1 = path.join(tmp, 'replay-img-1.jsonl');
    const file2 = path.join(tmp, 'replay-img-2.jsonl');
    const file3 = path.join(tmp, 'replay-img-3.jsonl');
    const file4 = path.join(tmp, 'replay-img-4.jsonl');
    await agent.importConversation(listed[0], file1);
    await agent.importConversation(listed[1], file2);
    await agent.importConversation(listed[2], file3);
    await agent.importConversation(listed[3], file4);
    const imagePayloads = (file) => {
        const msgs = sessionFiles.readSessionMessages(file);
        const readImgResult = msgs.find(m => m.role === 'toolResult' && m.toolCallId === 'call-load-read-img');
        assert.ok(readImgResult, 'read_file toolResult replayed');
        const toolImages = Array.isArray(readImgResult.content)
            ? readImgResult.content.filter((b) => asRecord(b).type === 'image')
            : [];
        const assistantImages = msgs
            .filter(m => m.role === 'assistant')
            .flatMap(m => Array.isArray(m.content) ? m.content : [])
            .filter((b) => asRecord(b).type === 'image');
        return {
            tool: toolImages.map(img => img.data),
            assistant: assistantImages.map(img => img.data),
        };
    };
    assert.deepEqual(imagePayloads(file1), {
        tool: [cwd1Buf.toString('base64')],
        assistant: [cwd1Buf.toString('base64')],
    }, 'conv1 preserves only cwd1 chart bytes, never outside secret bytes');
    assert.deepEqual(imagePayloads(file2), {
        tool: [cwd2Buf.toString('base64')],
        assistant: [cwd2Buf.toString('base64')],
    }, 'conv2 preserves only cwd2 chart bytes, never outside secret bytes');
    assert.deepEqual(imagePayloads(file3), {
        tool: [],
        assistant: [brain3Buf.toString('base64')],
    }, 'empty conversation cwd must not authorize importer cwd, while session brain dir stays allowed');
    assert.deepEqual(imagePayloads(file4), {
        tool: [],
        assistant: [brain4Buf.toString('base64')],
    }, 'relative conversation cwd must not authorize a cwd root, while session brain dir stays allowed');
});
test('extractAcpImageBlock blocks relative allowedRoots and symlinked directories pointing into .system_generated', (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-sysgen-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const sysGen = path.join(root, '.system_generated');
    fs.mkdirSync(sysGen, { recursive: true });
    const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    fs.writeFileSync(path.join(sysGen, 'secret.png'), pngBytes);
    fs.writeFileSync(path.join(root, 'ok.png'), pngBytes);
    fs.symlinkSync(sysGen, path.join(root, 'alias'));
    // Regular file accessed through a symlinked directory into .system_generated must be rejected.
    const viaSymlinkDir = path.join(root, 'alias', 'secret.png');
    assert.equal(acpTranscript.extractAcpImageBlock({ type: 'resource_link', uri: `file://${viaSymlinkDir}`, mimeType: 'image/png' }, [root]), null, 'symlinked directory into .system_generated must be rejected');
    // Relative allowedRoots must never resolve against process.cwd().
    const relRoot = path.relative(process.cwd(), root);
    assert.equal(path.isAbsolute(relRoot), false);
    assert.equal(acpTranscript.extractAcpImageBlock({ type: 'resource_link', uri: `file://${path.join(root, 'ok.png')}`, mimeType: 'image/png' }, [relRoot]), null, 'relative allowedRoot must be ignored');
    // Direct absolute allowedRoot with normal file still succeeds.
    const ok = acpTranscript.extractAcpImageBlock({ type: 'resource_link', uri: `file://${path.join(root, 'ok.png')}`, mimeType: 'image/png' }, [root]);
    assert.equal(ok?.data, pngBytes.toString('base64'));
});
