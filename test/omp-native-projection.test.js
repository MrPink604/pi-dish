// Generated test/tool from test/omp-native-projection.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const node_child_process_1 = require("node:child_process");
const helper_values_js_1 = require("../lib/helper-values.js");
const { BridgeSession } = require('../lib/bridge-session');
async function waitFor(predicate, timeoutMs = 5000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const value = predicate();
        if (value)
            return value;
        await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error('condition timeout');
}
// The fake host patches a stand-in AgentSession with native-state's real
// prototype capture, so a step here moves state exactly the way OMP does: call
// the setter, let the capture publish. Each step is acked so the test drives
// the transitions instead of racing a timer against them.
async function startFakeHost() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-omp-native-'));
    const home = path.join(root, 'home');
    const socketDir = path.join(root, 'sockets');
    const stepFile = path.join(root, 'native-step.json');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(socketDir, { recursive: true, mode: 0o700 });
    const child = (0, node_child_process_1.spawn)('bun', [path.join(__dirname, 'fixtures', 'fake-omp-bridge-host.ts')], {
        cwd: path.resolve(__dirname, '..'),
        env: {
            ...process.env,
            HOME: home,
            PI_DISH_SOCKET_DIR: socketDir,
            FAKE_OMP_SESSION_FILE: path.join(root, 'fake-omp.jsonl'),
            FAKE_OMP_HAS_COMPACT: '0',
            FAKE_OMP_NATIVE_STEP_FILE: stepFile,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    try {
        await new Promise((resolve, reject) => {
            let stdout = '';
            const timer = setTimeout(() => reject(new Error(`fake host timeout: ${stderr}`)), 8000);
            child.stdout.on('data', chunk => {
                stdout += chunk;
                if (stdout.includes('READY')) {
                    clearTimeout(timer);
                    resolve();
                }
            });
            child.once('exit', code => reject(new Error(`fake host exited ${code}: ${stderr}`)));
        });
    }
    catch (error) {
        child.kill('SIGTERM');
        fs.rmSync(root, { recursive: true, force: true });
        throw error;
    }
    const registryDir = path.join(home, '.pi', 'dish', 'sessions');
    const registryName = fs.readdirSync(registryDir).find(name => name.endsWith('.json'));
    if (!registryName)
        throw new Error('Fake OMP host did not register');
    const registryPath = path.join(registryDir, registryName);
    let seq = 0;
    return {
        claim: JSON.parse(fs.readFileSync(registryPath, 'utf8')),
        registryPath,
        async step(patch) {
            const current = ++seq;
            fs.writeFileSync(stepFile, JSON.stringify({ seq: current, ...patch }));
            await waitFor(() => fs.existsSync(`${stepFile}.ack`)
                && fs.readFileSync(`${stepFile}.ack`, 'utf8') === String(current));
        },
        async close() {
            child.kill('SIGTERM');
            await new Promise(resolve => child.once('exit', () => resolve()));
            fs.rmSync(root, { recursive: true, force: true });
        },
    };
}
async function nextStatus(requests, from, statusKey) {
    const request = await waitFor(() => requests.slice(from)
        .find(request => request.method === 'setStatus' && request.statusKey === statusKey));
    return { statusText: typeof request.statusText === 'string' ? request.statusText : undefined };
}
test('OMP bridge projects captured goal-mode transitions as a status', async () => {
    const host = await startFakeHost();
    const session = new BridgeSession(host.claim);
    const requests = [];
    session.on('extension_ui_request', (request) => { if ((0, helper_values_js_1.record)(request))
        requests.push(request); });
    try {
        await session.connect();
        let from = requests.length;
        await host.step({
            todos: [{ name: 'Implementation', tasks: [{ content: 'Wire goal state', status: 'in_progress' }] }],
            goal: {
                enabled: true,
                mode: 'active',
                goal: {
                    id: 'goal-1', objective: 'Ship the compaction fix', status: 'active',
                    tokenBudget: 50000, tokensUsed: 12300, timeUsedSeconds: 90,
                },
            },
        });
        assert.equal((await nextStatus(requests, from, 'goal')).statusText, 'Goal · Ship the compaction fix · 12.3K/50K tok');
        from = requests.length;
        await host.step({
            goal: {
                enabled: true,
                mode: 'active',
                goal: {
                    id: 'goal-1', objective: 'Ship the compaction fix', status: 'paused',
                    tokenBudget: 50000, tokensUsed: 12300, timeUsedSeconds: 120,
                },
            },
        });
        assert.equal((await nextStatus(requests, from, 'goal')).statusText, 'Goal · Ship the compaction fix · paused · 12.3K/50K tok');
        // A finished goal is history, not status: the line clears.
        from = requests.length;
        await host.step({
            goal: {
                enabled: true,
                mode: 'exiting',
                reason: 'completed',
                goal: {
                    id: 'goal-1', objective: 'Ship the compaction fix', status: 'complete',
                    tokenBudget: 50000, tokensUsed: 41000, timeUsedSeconds: 300,
                },
            },
        });
        assert.equal((await nextStatus(requests, from, 'goal')).statusText, undefined);
        const objective = 'Rewrite the native projection layer so goal mode\nand advisor state reach the phone';
        from = requests.length;
        await host.step({
            goal: {
                enabled: true,
                mode: 'active',
                goal: { id: 'goal-2', objective, status: 'active', tokensUsed: 900, timeUsedSeconds: 5 },
            },
        });
        const clipped = (await nextStatus(requests, from, 'goal')).statusText;
        assert.equal(clipped, `Goal · ${objective.replace('\n', ' ').slice(0, 59)}…`);
        assert.equal(clipped.includes('\n'), false, 'the status line stays single-line');
        assert.equal(clipped.includes('tok'), false, 'a budget-less goal shows no budget');
        // Dropping the goal state entirely (OMP clears it on exit) also clears.
        from = requests.length;
        await host.step({ goal: null });
        assert.equal((await nextStatus(requests, from, 'goal')).statusText, undefined);
    }
    finally {
        session.close();
        await host.close();
    }
});
test('OMP bridge projects captured advisor state as a status', async () => {
    const host = await startFakeHost();
    const session = new BridgeSession(host.claim);
    const requests = [];
    session.on('extension_ui_request', (request) => { if ((0, helper_values_js_1.record)(request))
        requests.push(request); });
    try {
        await session.connect();
        let from = requests.length;
        await host.step({ advisor: { enabled: true, active: true, advisors: [{ name: 'reviewer', status: 'running' }] } });
        assert.equal((await nextStatus(requests, from, 'advisor')).statusText, 'Advisor on');
        from = requests.length;
        await host.step({
            advisor: {
                enabled: true,
                active: true,
                advisors: [
                    { name: 'reviewer', status: 'running' },
                    { name: 'security', status: 'paused' },
                    { name: 'perf', status: 'quota_exhausted' },
                ],
            },
        });
        assert.equal((await nextStatus(requests, from, 'advisor')).statusText, 'Advisor on · 3 advisors');
        // Enabled but no model resolved: nothing is actually watching.
        from = requests.length;
        await host.step({ advisor: { enabled: true, active: false, advisors: [{ name: 'reviewer', status: 'no_model' }] } });
        assert.equal((await nextStatus(requests, from, 'advisor')).statusText, 'Advisor · no model');
        // OMP can activate an advisor after background model discovery without a
        // setter call. Its normal status-line read must refresh the projection.
        from = requests.length;
        await host.step({ advisor: {
                enabled: true, active: true, readOnly: true,
                advisors: [{ name: 'reviewer', status: 'running' }],
            } });
        assert.equal((await nextStatus(requests, from, 'advisor')).statusText, 'Advisor on');
        from = requests.length;
        await host.step({ advisor: { enabled: false, active: false, advisors: [] } });
        assert.equal((await nextStatus(requests, from, 'advisor')).statusText, undefined);
        assert.equal(requests.some(request => request.statusKey === 'goal'), false, 'a session with no goal never emits a goal status');
    }
    finally {
        session.close();
        await host.close();
    }
});
// The composer's fast-mode bolt is driven by the bridge: hello/stateSnapshot
// carry the tier state, set_fast_mode flips it on the captured AgentSession,
// and the registry entry republishes it for /api/sessions polls.
test('OMP bridge reports and toggles fast mode over the socket', async () => {
    const host = await startFakeHost();
    const session = new BridgeSession(host.claim);
    try {
        await session.connect();
        // Capture: the fake host's subscribe() publishes the session; the default
        // anthropic model is priority-eligible, fast mode off.
        await host.step({ fastModeSettable: true });
        const off = await waitFor(async () => {
            const state = await session.send('get_state');
            return (0, helper_values_js_1.record)(state.fastMode) && state.fastMode.available === true ? state : null;
        });
        assert.ok(off, 'get_state reports the initial fast-mode state');
        assert.deepEqual((0, helper_values_js_1.record)(off.fastMode) ? off.fastMode : null, {
            available: true, enabled: false, active: false, mode: 'off', ultrafastAvailable: false,
        });
        const toggled = await session.setFastMode(true);
        const enabled = (0, helper_values_js_1.record)(toggled) && (0, helper_values_js_1.record)(toggled.fastMode) ? toggled.fastMode : null;
        assert.deepEqual(enabled, {
            available: true, enabled: true, active: true, mode: 'fast', ultrafastAvailable: false,
        });
        // The registry entry republishes the new state for /api/sessions polls.
        const registry = await waitFor(() => {
            const entry = JSON.parse(fs.readFileSync(host.registryPath, 'utf8'));
            return (0, helper_values_js_1.record)(entry.fastMode) && entry.fastMode.enabled === true ? entry : null;
        });
        assert.deepEqual((0, helper_values_js_1.record)(registry.fastMode) ? registry.fastMode : null, {
            available: true, enabled: true, active: true, mode: 'fast', ultrafastAvailable: false,
        });
        // Anthropic models refuse ultrafast mode.
        const refusedUltra = await session.setFastMode('ultrafast').then(() => null, (error) => error.message);
        assert.match(String(refusedUltra), /Ultrafast mode is unavailable for the current model/);
        // Switching to an OpenAI model advertises ultrafast and lets set_fast_mode switch tiers.
        await host.step({
            fastModeModel: { api: 'openai-responses', provider: 'openai', id: 'gpt-5.4' },
            fastMode: false,
        });
        const ultraReady = await waitFor(async () => {
            const state = await session.send('get_state');
            return (0, helper_values_js_1.record)(state.fastMode) && state.fastMode.ultrafastAvailable === true ? state : null;
        });
        assert.ok(ultraReady, 'get_state advertises ultrafast for OpenAI models');
        assert.deepEqual((0, helper_values_js_1.record)(ultraReady.fastMode) ? ultraReady.fastMode : null, {
            available: true, enabled: false, active: false, mode: 'off', ultrafastAvailable: true,
        });
        const ultraOn = await session.setFastMode('ultrafast');
        assert.deepEqual((0, helper_values_js_1.record)(ultraOn) && (0, helper_values_js_1.record)(ultraOn.fastMode) ? ultraOn.fastMode : null, {
            available: true, enabled: true, active: true, mode: 'ultrafast', ultrafastAvailable: true,
        });
        const ultraRegistry = await waitFor(() => {
            const entry = JSON.parse(fs.readFileSync(host.registryPath, 'utf8'));
            return (0, helper_values_js_1.record)(entry.fastMode) && entry.fastMode.mode === 'ultrafast' ? entry : null;
        });
        assert.deepEqual((0, helper_values_js_1.record)(ultraRegistry.fastMode) ? ultraRegistry.fastMode : null, {
            available: true, enabled: true, active: true, mode: 'ultrafast', ultrafastAvailable: true,
        });
        const ultraOff = await session.setFastMode('off');
        assert.deepEqual((0, helper_values_js_1.record)(ultraOff) && (0, helper_values_js_1.record)(ultraOff.fastMode) ? ultraOff.fastMode : null, {
            available: true, enabled: false, active: false, mode: 'off', ultrafastAvailable: true,
        });
        // Codex models require "ultrafast" in serviceTiers to advertise ultrafast.
        await host.step({
            fastModeModel: { api: 'openai-codex-responses', provider: 'openai-codex', id: 'gpt-5.4', serviceTiers: ['priority'] },
            fastMode: false,
        });
        const codexNoUltra = await waitFor(async () => {
            const state = await session.send('get_state');
            return (0, helper_values_js_1.record)(state.fastMode) && state.fastMode.ultrafastAvailable === false ? state : null;
        });
        assert.ok(codexNoUltra, 'codex model without ultrafast in serviceTiers hides ultrafast');
        const refusedCodexUltra = await session.setFastMode('ultrafast').then(() => null, (error) => error.message);
        assert.match(String(refusedCodexUltra), /Ultrafast mode is unavailable for the current model/);
        await host.step({
            fastModeModel: { api: 'openai-codex-responses', provider: 'openai-codex', id: 'gpt-5.4', serviceTiers: ['priority', 'ultrafast'] },
            fastMode: false,
        });
        const codexUltra = await waitFor(async () => {
            const state = await session.send('get_state');
            return (0, helper_values_js_1.record)(state.fastMode) && state.fastMode.ultrafastAvailable === true ? state : null;
        });
        assert.ok(codexUltra, 'codex model advertising ultrafast enables it');
        // An ineligible model refuses the enable with the host's own message.
        await host.step({ fastModeModel: { provider: 'zai', id: 'glm-5.3' }, fastMode: false });
        const refused = await session.setFastMode(true).then(() => null, (error) => error.message);
        assert.match(String(refused), /unavailable for the current model/);
    }
    finally {
        session.close();
        await host.close();
    }
});
// OMP's task tool runs subagents in-process, so their AgentSessions share the
// patched prototype. A subagent's status line reading its own empty todos
// must not clear the parent's Todos widget (it flickered about once a second).
test('OMP bridge ignores native state read by in-process subagent sessions', async () => {
    const host = await startFakeHost();
    const session = new BridgeSession(host.claim);
    const requests = [];
    session.on('extension_ui_request', (request) => { if ((0, helper_values_js_1.record)(request))
        requests.push(request); });
    try {
        await session.connect();
        let from = requests.length;
        await host.step({ todos: [{ name: 'Lanes', tasks: [{ content: 'Scout assets', status: 'in_progress' }] }] });
        const todos = await waitFor(() => requests.slice(from)
            .find(request => request.method === 'setWidget' && request.widgetKey === 'Todos'));
        assert.deepEqual(todos.widgetLines, ['Lanes  0/1', '  [>] Scout assets']);
        from = requests.length;
        await host.step({ subagentRead: true });
        // A later owned transition orders the socket: anything the subagent read
        // emitted arrives before this status.
        await host.step({ goal: { enabled: true, mode: 'active', goal: { id: 'goal-1', objective: 'Land lanes', status: 'active' } } });
        assert.equal((await nextStatus(requests, from, 'goal')).statusText, 'Goal · Land lanes');
        assert.deepEqual(requests.slice(from).filter(request => request.method === 'setWidget' && request.widgetKey === 'Todos'), []);
    }
    finally {
        session.close();
        await host.close();
    }
});
