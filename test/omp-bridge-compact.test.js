// Generated test/tool from test/omp-bridge-compact.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const test = require("node:test");
const test_types_js_1 = require("./test-types.js");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const node_child_process_1 = require("node:child_process");
const { BridgeSession } = require('../lib/bridge-session');
async function waitFor(predicate, timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const value = predicate();
        if (value)
            return value;
        await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error('condition timeout');
}
async function startFakeHost(hasCompact, { swallowOutcome = false, nestedSubsession = false, askDialog = false, askThrow = false, askTrigger = false, checkUiRestore = false, nativeProjection = null, lifecycle = false, promptMode, hostDialogs = false, turnErrors = false, modelScope = '', disabledCredentials, } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-omp-compact-'));
    const home = path.join(root, 'home');
    const socketDir = path.join(root, 'sockets');
    const parentFile = path.join(root, 'fake-parent.jsonl');
    const sessionFile = nestedSubsession
        ? path.join(root, 'fake-parent', 'Explore.jsonl')
        : path.join(root, 'fake-omp.jsonl');
    const callFile = path.join(root, 'compact-call.json');
    const askResultFile = path.join(root, 'ask-result.json');
    const askTriggerFile = path.join(root, 'ask-trigger');
    const uiRestoreResultFile = path.join(root, 'ui-restore-result.json');
    const hostDialogResultFile = path.join(root, 'host-dialogs.json');
    const lifecycleFile = path.join(root, 'lifecycle.json');
    const sendLogFile = path.join(root, 'sends.jsonl');
    fs.writeFileSync(lifecycleFile, 'null');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(socketDir, { recursive: true, mode: 0o700 });
    if (nestedSubsession) {
        fs.writeFileSync(parentFile, JSON.stringify({ type: 'session', id: 'fake-parent', cwd: root }) + '\n');
    }
    const child = (0, node_child_process_1.spawn)('bun', [path.join(__dirname, 'fixtures', 'fake-omp-bridge-host.ts')], {
        cwd: path.resolve(__dirname, '..'),
        env: {
            ...process.env,
            HOME: home,
            // See omp-tree-bridge.test.js: a fake host must not adopt (and rename)
            // the tmux pane running the tests.
            TMUX: '',
            TMUX_PANE: '',
            PI_DISH_SOCKET_DIR: socketDir,
            FAKE_OMP_SESSION_FILE: sessionFile,
            FAKE_OMP_COMPACT_CALL: callFile,
            FAKE_OMP_HAS_COMPACT: hasCompact ? '1' : '0',
            FAKE_OMP_COMPACT_SWALLOW: swallowOutcome ? '1' : '0',
            FAKE_OMP_ASK_RESULT: askDialog ? askResultFile : '',
            FAKE_OMP_ASK_THROW: askThrow ? '1' : '0',
            FAKE_OMP_ASK_TRIGGER_FILE: askDialog && askTrigger ? askTriggerFile : '',
            FAKE_OMP_UI_RESTORE_RESULT: checkUiRestore ? uiRestoreResultFile : '',
            FAKE_OMP_NATIVE_PROJECTION: nativeProjection ? JSON.stringify(nativeProjection) : '',
            FAKE_OMP_LIFECYCLE_FILE: lifecycle ? lifecycleFile : '',
            FAKE_OMP_PROMPT_MODE: promptMode ?? '',
            FAKE_OMP_HOST_DIALOG_RESULT: hostDialogs ? hostDialogResultFile : '',
            FAKE_OMP_TURN_ERRORS: turnErrors ? '1' : '',
            FAKE_OMP_MODEL_SCOPE: modelScope,
            FAKE_OMP_DISABLED_CREDENTIALS: disabledCredentials ? JSON.stringify(disabledCredentials) : '',
            FAKE_OMP_SEND_LOG: sendLogFile,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    try {
        await new Promise((resolve, reject) => {
            let stdout = '';
            const timer = setTimeout(() => reject(new Error(`fake host timeout: ${stderr}`)), 5000);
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
    const claim = (0, test_types_js_1.bridgeEntry)((0, test_types_js_1.record)(JSON.parse(fs.readFileSync(registryPath, 'utf8'))));
    return {
        root, sessionFile, callFile, askResultFile, askTriggerFile, lifecycleFile, hostDialogResultFile, sendLogFile, registryPath, claim, child,
        async close() {
            child.kill('SIGTERM');
            await new Promise(resolve => child.once('exit', () => resolve()));
            const uiRestored = fs.existsSync(uiRestoreResultFile)
                ? JSON.parse(fs.readFileSync(uiRestoreResultFile, 'utf8')) : null;
            fs.rmSync(root, { recursive: true, force: true });
            return { uiRestored };
        },
    };
}
test('OMP lifecycle blocks pending background deliveries and fails closed on unknown job state', async () => {
    const host = await startFakeHost(false, { lifecycle: true });
    const session = new BridgeSession(host.claim);
    try {
        await session.connect();
        const backgroundWork = async (jobs) => {
            fs.writeFileSync(host.lifecycleFile, JSON.stringify(jobs));
            return (0, test_types_js_1.record)((0, test_types_js_1.record)(await session.send('get_state')).lifecycle).backgroundWork;
        };
        const empty = { running: [], delivery: { queued: 0, delivering: false, pendingJobIds: [] } };
        assert.equal(await backgroundWork(null), false, 'no job manager is an explicit empty state');
        assert.equal(await backgroundWork(empty), false);
        assert.equal(await backgroundWork({ ...empty, running: [{ id: 'build', status: 'running' }] }), true);
        assert.equal(await backgroundWork({
            ...empty, delivery: { ...empty.delivery, pendingJobIds: ['build'] },
        }), true, 'a settled job awaiting delivery still prevents maintenance');
        assert.equal(await backgroundWork({ ...empty, delivery: { queued: 0 } }), null, 'partial data is not evidence that background work finished');
        fs.writeFileSync(host.lifecycleFile, '{torn');
        assert.equal((0, test_types_js_1.record)((0, test_types_js_1.record)(await session.send('get_state')).lifecycle).backgroundWork, null, 'a failed runtime read does not permit maintenance');
    }
    finally {
        session.close();
        await host.close();
    }
});
test('OMP bridge reports a prompt the host refuses before admitting it', async () => {
    const host = await startFakeHost(false, { promptMode: 'signed-out' });
    const session = new BridgeSession(host.claim);
    try {
        await session.connect();
        // OMP's public sendUserMessage() keeps this rejection in its TUI; the
        // caller must still learn the prompt never reached the session, without
        // the TUI-only remedies (env vars, the auth database path).
        await assert.rejects(session.prompt('the prompt that must not vanish'), (error) => {
            assert.equal(error.message, 'Oh My Pi did not accept the message: not signed in to anthropic. '
                + 'Sign in to anthropic in the Oh My Pi terminal, or switch models with /model.');
            return true;
        });
    }
    finally {
        session.close();
        await host.close();
    }
});
test('OMP bridge names the newest disabled credential when a refused prompt has no key', async () => {
    const host = await startFakeHost(false, {
        promptMode: 'signed-out',
        disabledCredentials: [
            { id: 3, provider: 'anthropic', type: 'oauth', cause: 'oauth refresh failed: revoked', disabledAtMs: 1 },
            {
                id: 14, provider: 'anthropic', type: 'oauth', disabledAtMs: 2,
                cause: 'oauth refresh failed: OAuthError: anthropic token refresh failed: 400 '
                    + '{"error": "invalid_grant", "error_description": "Refresh token expired"}',
            },
        ],
    });
    const session = new BridgeSession(host.claim);
    try {
        await session.connect();
        await assert.rejects(session.prompt('hello'), (error) => {
            assert.equal(error.message, 'Oh My Pi did not accept the message: the anthropic sign-in stopped working '
                + '(Refresh token expired). Sign in to anthropic in the Oh My Pi terminal, or switch models with /model.');
            return true;
        });
    }
    finally {
        session.close();
        await host.close();
    }
});
test('OMP bridge refuses a mention outside the session scope instead of sending inert text', async () => {
    const host = await startFakeHost(false, { promptMode: 'admit', modelScope: 'openai/gpt-4o-mini' });
    const session = new BridgeSession(host.claim);
    try {
        await session.connect();
        // OMP's own prompt() expansion leaves an out-of-scope selector literal and
        // sendUserMessage() resolves anyway; the bridge must refuse before sending.
        await assert.rejects(session.prompt('^anthropic/claude-fable-5-2'), /OMP cannot register \^anthropic\/claude-fable-5-2 as a model agent: not in this session's model scope.*openai\/gpt-4o-mini/);
        // A mid-turn steer takes the same expansion path, so it must refuse the
        // same selector instead of queueing inert text.
        await assert.rejects(session.steer('^anthropic/claude-fable-5-2'), /OMP cannot register \^anthropic\/claude-fable-5-2 as a model agent/);
        assert.equal(fs.existsSync(host.sendLogFile) ? fs.readFileSync(host.sendLogFile, 'utf8').trim() : '', '', 'nothing reaches the host for an unregisterable mention');
        // An in-scope mention still takes the expanding prompt path.
        assert.deepEqual(await session.prompt('^openai/gpt-4o-mini'), { queued: false, admitted: true });
        const sent = fs.readFileSync(host.sendLogFile, 'utf8').trim().split('\n').map(line => (0, test_types_js_1.record)(JSON.parse(line)));
        assert.deepEqual(sent.map(entry => [entry.content, entry.options]), [['^openai/gpt-4o-mini', {}]]);
    }
    finally {
        session.close();
        await host.close();
    }
});
test('OMP bridge advertises the session picker scope as its model catalog', async () => {
    const host = await startFakeHost(false, { modelScope: 'openai/gpt-4o-mini,anthropic/claude-opus-5-5' });
    const session = new BridgeSession(host.claim);
    try {
        await session.connect();
        // The web picker and the ^model autocomplete read this list; offering a
        // model outside OMP's scope is how an unregisterable mention got typed.
        const models = (0, test_types_js_1.records)((0, test_types_js_1.record)(await session.getAvailableModels()).models);
        assert.deepEqual(models.map(model => `${String(model.provider)}/${String(model.id)}`), ['openai/gpt-4o-mini', 'anthropic/claude-opus-5-5']);
    }
    finally {
        session.close();
        await host.close();
    }
});
test('OMP bridge records only a terminal refusal the host leaves out of the session', async () => {
    const host = await startFakeHost(false, { turnErrors: true });
    try {
        const entries = fs.readFileSync(host.sessionFile, 'utf8').trim().split('\n').map(line => (0, test_types_js_1.record)(JSON.parse(line)));
        const recorded = entries.filter(entry => entry.type === 'custom');
        assert.deepEqual(recorded.map(entry => [entry.customType, entry.data]), [['pi-dish-turn-error', {
                    errorMessage: 'Refusal (cyber): final', model: 'claude-opus-5-5', provider: 'anthropic', timestamp: 1_790_000_000_000,
                }]], 'a recovered refusal and a persisted ordinary error are not recorded');
    }
    finally {
        await host.close();
    }
});
test('OMP bridge acknowledges an admitted prompt without waiting for its turn', async () => {
    const host = await startFakeHost(false, { promptMode: 'admit' });
    const session = new BridgeSession(host.claim);
    try {
        await session.connect();
        const started = Date.now();
        assert.deepEqual(await session.prompt('start working'), { queued: false, admitted: true });
        // The turn never ends in this fixture; only admission may release the
        // send, well before the bridge's fallback wait.
        assert.ok(Date.now() - started < 5000, 'acknowledged on agent start');
    }
    finally {
        session.close();
        await host.close();
    }
});
test('OMP bridge decides prompt or follow-up for followUpIfBusy at admission and reports it', async () => {
    const host = await startFakeHost(false, { promptMode: 'admit' });
    const session = new BridgeSession(host.claim);
    try {
        await session.connect();
        assert.equal(session.capabilities.followUpIfBusy, true);
        // Idle: an ordinary prompt, which OMP runs at once.
        assert.deepEqual(await session.promptOrFollowUp('first answers'), { queued: false, admitted: true });
        // That turn is still running in this fixture: the next waits as a follow-up it will drain.
        assert.deepEqual(await session.promptOrFollowUp('second answers'), { queued: false, admitted: true });
        const sent = fs.readFileSync(host.sendLogFile, 'utf8').trim().split('\n').map(line => (0, test_types_js_1.record)(JSON.parse(line)));
        assert.deepEqual(sent.map(entry => [entry.content, entry.options]), [['first answers', {}], ['second answers', { deliverAs: 'followUp' }]]);
    }
    finally {
        session.close();
        await host.close();
    }
});
test('OMP bridge projects the native ask tool through extension UI', async () => {
    const host = await startFakeHost(false, { askDialog: true });
    const session = new BridgeSession(host.claim);
    const requests = [];
    session.on('extension_ui_request', (request) => { if (request && typeof request === 'object' && !Array.isArray(request))
        requests.push((0, test_types_js_1.record)(request)); });
    try {
        await session.connect();
        const request = await waitFor(() => requests.find(candidate => candidate.method === 'ask'));
        const question = (0, test_types_js_1.record)((0, test_types_js_1.present)((0, test_types_js_1.records)(request.questions)[0]));
        assert.equal(question.question, 'Deploy now?');
        assert.equal(requests.filter(candidate => candidate.method === 'ask').length, 1, 'transient OMP handler proxies do not accumulate ask wrappers');
        const option = (0, test_types_js_1.record)((0, test_types_js_1.present)((0, test_types_js_1.records)(question.options)[0]));
        assert.equal(option.description, 'Ship the current build.');
        const answer = {
            kind: 'submit',
            results: [{
                    id: 'deploy',
                    question: 'Deploy now?',
                    options: ['Yes', 'No'],
                    multi: false,
                    selectedOptions: ['Yes'],
                }],
        };
        if (typeof request.id !== 'string')
            throw new Error('ask request lacks an id');
        await session.respondExtensionUI(request.id, { value: answer });
        const received = await waitFor(() => {
            try {
                return JSON.parse(fs.readFileSync(host.askResultFile, 'utf8'));
            }
            catch {
                return null;
            }
        });
        assert.deepEqual(received, answer);
    }
    finally {
        session.close();
        await host.close();
    }
});
test('OMP bridge delivers a native ask raised after connect to the live client', async () => {
    // The ask fires only once a client is already connected, so the connect-time
    // replay cannot deliver it — only the broadcast to live clients can. This
    // guards the web dialog against regressing to registry-only visibility.
    const host = await startFakeHost(false, { askDialog: true, askTrigger: true });
    const session = new BridgeSession(host.claim);
    const requests = [];
    session.on('extension_ui_request', (request) => { if (request && typeof request === 'object' && !Array.isArray(request))
        requests.push((0, test_types_js_1.record)(request)); });
    try {
        await session.connect();
        fs.writeFileSync(host.askTriggerFile, '1');
        const request = await waitFor(() => requests.find(candidate => candidate.method === 'ask'));
        const question = (0, test_types_js_1.record)((0, test_types_js_1.present)((0, test_types_js_1.records)(request.questions)[0]));
        assert.equal(question.question, 'Deploy now?');
        assert.equal(requests.filter(candidate => candidate.method === 'ask').length, 1, 'transient OMP handler proxies do not accumulate ask wrappers');
    }
    finally {
        session.close();
        await host.close();
    }
});
test('OMP bridge accepts the harness thinking vocabulary (max/persistent/auto), rejects others', async () => {
    const host = await startFakeHost(false);
    const session = new BridgeSession(host.claim);
    try {
        await session.connect();
        // The fake host's getThinkingLevel() always reads back "minimal"; the
        // assertions are about which values the bridge accepts, not the read-back.
        assert.ok(await session.setThinkingLevel('auto'), 'auto accepted');
        assert.ok(await session.setThinkingLevel('max'), 'max accepted');
        // OMP 19.6's 24-hour task mode; OMP itself refuses it on a model that lacks it.
        assert.ok(await session.setThinkingLevel('persistent'), 'persistent accepted');
        await assert.rejects(session.setThinkingLevel('bogus'), /level must be one of: off, minimal, low, medium, high, xhigh, max, persistent, auto/);
    }
    finally {
        session.close();
        await host.close();
    }
});
test('OMP bridge retires an ask request when local presentation throws', async () => {
    const host = await startFakeHost(false, { askDialog: true, askThrow: true });
    const session = new BridgeSession(host.claim);
    const requests = [];
    session.on('extension_ui_request', (request) => { if (request && typeof request === 'object' && !Array.isArray(request))
        requests.push((0, test_types_js_1.record)(request)); });
    try {
        await session.connect();
        await waitFor(() => fs.existsSync(host.askResultFile));
        assert.deepEqual(JSON.parse(fs.readFileSync(host.askResultFile, 'utf8')), {
            error: 'fake ask presentation failed',
        });
        await new Promise(resolve => setTimeout(resolve, 50));
        assert.equal(requests.some(request => request.method === 'ask'), false, 'failed ask is absent from bridge replay');
    }
    finally {
        session.close();
        await host.close();
    }
});
test('OMP bridge restores the shared UI context during extension shutdown', async () => {
    const host = await startFakeHost(false, { checkUiRestore: true });
    const session = new BridgeSession(host.claim);
    await session.connect();
    session.close();
    const result = await host.close();
    assert.equal(result.uiRestored, true, 'reload cannot accumulate another askDialog wrapper');
});
test('OMP bridge puts host approval prompts and ask forms on the web and marks the session waiting', async () => {
    const host = await startFakeHost(false, { hostDialogs: true });
    const session = new BridgeSession(host.claim);
    const requests = [];
    session.on('extension_ui_request', (request) => { if (request && typeof request === 'object' && !Array.isArray(request))
        requests.push((0, test_types_js_1.record)(request)); });
    const results = () => { try {
        return (0, test_types_js_1.record)(JSON.parse(fs.readFileSync(host.hostDialogResultFile, 'utf8')));
    }
    catch {
        return null;
    } };
    const askPending = () => (0, test_types_js_1.record)(JSON.parse(fs.readFileSync(host.registryPath, 'utf8'))).askPending;
    const answer = async (request, value) => {
        if (typeof request.id !== 'string')
            throw new Error('dialog request lacks an id');
        await session.respondExtensionUI(request.id, { value });
    };
    try {
        await session.connect();
        await waitFor(() => requests.filter(request => request.method === 'select').length >= 3);
        // OMP's cfg:// approval reaches the controller directly, not ui.select.
        const cfg = (0, test_types_js_1.present)(requests.find(request => String(request.title).includes('task.agentModelOverrides')));
        assert.equal(cfg.title, '⚙️ Your agent wants to change `task.agentModelOverrides` for this session.');
        assert.equal(cfg.message, '{} → {"scout":"opus"}');
        assert.deepEqual(cfg.options, ['Always for this session', 'Approve', 'Deny']);
        // ui.select reaches the patched controller too; it must not be raised twice.
        assert.equal(requests.filter(request => request.title === 'Pick a color').length, 1);
        const approval = (0, test_types_js_1.present)(requests.find(request => request.title === 'Run bash?'));
        assert.equal(approval.message, 'rm -rf build');
        assert.deepEqual(approval.options, ['Approve', 'Approve bash for this session', 'Deny']);
        // The ask tool's HTML form arrives as the host parser's model, not markup.
        const form = (0, test_types_js_1.present)(requests.find(request => request.method === 'form'));
        assert.equal(form.html, undefined);
        assert.deepEqual((0, test_types_js_1.record)((0, test_types_js_1.present)((0, test_types_js_1.records)(form.sections)[0])).title, [{ text: 'Session store' }]);
        assert.deepEqual(form.hidden, [['form_id', 'f1']]);
        assert.equal(askPending(), true, 'a pending host approval holds the agent');
        await answer(cfg, 'Approve');
        await answer((0, test_types_js_1.present)(requests.find(request => request.title === 'Pick a color')), 'Blue');
        await answer(approval, 'Approve bash for this session');
        await answer(form, { data: { form_id: 'f1', store: 'redis' } });
        const final = await waitFor(() => {
            const value = results();
            return value && 'cfg' in value && 'select' in value && 'approval' in value && 'form' in value ? value : null;
        });
        assert.equal(final.cfg, 'Approve');
        assert.equal(final.select, 'Blue');
        assert.equal(final.approval, 'session');
        assert.deepEqual(final.form, { data: { form_id: 'f1', store: 'redis' } });
        assert.deepEqual(Array.isArray(final.dismissed) ? [...final.dismissed].sort() : null, ['Pick a color', 'approval', 'form', '⚙️ Your agent wants to change `task.agentModelOverrides` for this session.'].sort(), 'each web answer tears down its local TUI dialog');
        await waitFor(() => askPending() === false);
    }
    finally {
        session.close();
        await host.close();
    }
});
test('OMP bridge projects native todos, plan mode, and prewalk as extension UI', async () => {
    const host = await startFakeHost(false, {
        nativeProjection: {
            todos: [{
                    name: 'Implementation',
                    tasks: [
                        { content: 'Wire native state', status: 'completed' },
                        { content: 'Verify browser', status: 'in_progress' },
                        { content: 'Wait for upstream', status: 'blocked', blocker: 'API review' },
                    ],
                }],
            planMode: { enabled: true, workflow: 'parallel' },
            prewalk: { target: { provider: 'zai', id: 'glm-5.2' }, thinkingLevel: 'high' },
        },
    });
    const session = new BridgeSession(host.claim);
    const requests = [];
    session.on('extension_ui_request', (request) => { if (request && typeof request === 'object' && !Array.isArray(request))
        requests.push((0, test_types_js_1.record)(request)); });
    try {
        await session.connect();
        await waitFor(() => requests.filter(request => request.method === 'setStatus').length === 2
            && requests.some(request => request.method === 'setWidget'));
        const widget = (0, test_types_js_1.present)(requests.find(request => request.method === 'setWidget'));
        assert.equal(widget.widgetKey, 'Todos');
        assert.deepEqual(widget.widgetLines, [
            'Implementation  1/3',
            '  [x] Wire native state',
            '  [>] Verify browser',
            '  [!] Wait for upstream — API review',
        ]);
        assert.equal((0, test_types_js_1.present)(requests.find(request => request.statusKey === 'planmode')).statusText, 'Plan mode · parallel');
        assert.equal((0, test_types_js_1.present)(requests.find(request => request.statusKey === 'prewalk')).statusText, 'Prewalk → zai/glm-5.2 · high');
        // A projection from an OMP without goal/advisor accessors degrades to no
        // status at all rather than an empty one.
        assert.equal(requests.some(request => request.statusKey === 'goal' || request.statusKey === 'advisor'), false);
    }
    finally {
        session.close();
        await host.close();
    }
});
test('OMP bridge uses a nested subagent header id instead of its local agent filename', async () => {
    const host = await startFakeHost(false, { nestedSubsession: true });
    try {
        assert.equal(host.claim.nativeSessionId, 'fake-omp');
        assert.equal(path.basename(typeof host.claim.sessionFile === 'string' ? host.claim.sessionFile : ''), 'Explore.jsonl');
    }
    finally {
        await host.close();
    }
});
test('OMP bridge compact operation uses public ctx.compact and forwards lifecycle events', async () => {
    const host = await startFakeHost(true);
    const session = new BridgeSession(host.claim);
    try {
        const capabilities = (0, test_types_js_1.record)(host.claim.capabilities);
        assert.equal(capabilities.compact, true);
        assert.equal(capabilities.shareSnapshot, true);
        await session.connect();
        assert.deepEqual(await session.getShareSnapshot(), {
            systemPrompt: 'effective fake OMP system prompt',
            tools: [{ name: 'read', description: 'Read a file' }],
        });
        const commands = (0, test_types_js_1.record)(await session.getCommands());
        assert.equal((0, test_types_js_1.records)(commands.commands).some(command => (0, test_types_js_1.record)(command).name === 'compact'), true, 'compact control is advertised when the operation is available');
        const events = [];
        session.on('compaction_start', (data) => events.push(['start', data]));
        session.on('compaction_end', (data) => events.push(['end', data]));
        const result = (0, test_types_js_1.record)(await session.compact('retain decisions'));
        assert.match(String(result.info), /started/i);
        await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('compaction_end timeout')), 2000);
            session.once('compaction_end', () => { clearTimeout(timer); resolve(); });
        });
        assert.equal((0, test_types_js_1.record)(JSON.parse(fs.readFileSync(host.callFile, 'utf8'))).instructions, 'retain decisions');
        assert.deepEqual(events.map(([name]) => name), ['start', 'end']);
        assert.equal(session.compacting, false);
    }
    finally {
        session.close();
        await host.close();
    }
});
test('OMP bridge releases the compaction gate when the host swallows a failure', async () => {
    const host = await startFakeHost(true, { swallowOutcome: true });
    const session = new BridgeSession(host.claim);
    try {
        await session.connect();
        const events = [];
        session.on('compaction_end', (data) => events.push(data));
        const result = (0, test_types_js_1.record)(await session.compact('will be refused'));
        assert.match(String(result.info), /started/i);
        // No session_before_compact/session_compact ever fires; the resolution
        // probe must report the swallowed failure and release the gate.
        await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('compaction_end timeout')), 5000);
            session.once('compaction_end', () => { clearTimeout(timer); resolve(); });
        });
        assert.match(String((0, test_types_js_1.record)((0, test_types_js_1.present)(events[0])).errorMessage), /finished without compacting/i);
        assert.equal(session.compacting, false);
        // The gate is genuinely down: a new compact attempt reaches the host
        // instead of being refused as already-in-progress.
        const again = (0, test_types_js_1.record)(await session.compact());
        assert.match(String(again.info), /started/i);
    }
    finally {
        session.close();
        await host.close();
    }
});
test('OMP bridge degrades compact capability when the host context lacks ctx.compact', async () => {
    const host = await startFakeHost(false);
    const session = new BridgeSession(host.claim);
    try {
        assert.equal((0, test_types_js_1.record)(host.claim.capabilities).compact, false);
        await session.connect();
        const commands = (0, test_types_js_1.record)(await session.getCommands());
        assert.equal((0, test_types_js_1.records)(commands.commands).some(command => (0, test_types_js_1.record)(command).name === 'compact'), false, 'compact control is hidden when the host lacks the operation');
        await assert.rejects(session.compact(), /does not advertise compact/);
        await assert.rejects(session.runCommand('/compact retain decisions'), /unavailable/);
        assert.equal(fs.existsSync(host.callFile), false);
    }
    finally {
        session.close();
        await host.close();
    }
});
test('OMP bridge keeps context-bound and unknown commands out of slash emulation', async () => {
    const host = await startFakeHost(false);
    const session = new BridgeSession(host.claim);
    try {
        await session.connect();
        const commands = (0, test_types_js_1.records)((0, test_types_js_1.record)(await session.getCommands()).commands);
        for (const name of ['reload', 'tree', 'new', 'export']) {
            assert.equal(commands.some(command => command.name === name), false, `${name} is not an available bridge emulation`);
        }
        await assert.rejects(session.runCommand('/reload'), /unavailable/);
        assert.equal(commands.some(command => command.name === 'btw'), true, 'the host hook advertises btw independently of the captured session');
        // The ask is asynchronous: it only reports the missing capture through the
        // side chat's turn state.
        const failedTurn = new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('side chat never reported the capture failure')), 5000);
            session.on('side_chat', (data) => {
                const state = (0, test_types_js_1.record)(data).sideChat;
                if (!state)
                    return;
                const turns = (0, test_types_js_1.records)((0, test_types_js_1.record)(state).turns);
                const turn = (0, test_types_js_1.record)(turns[turns.length - 1]);
                if (turn.status !== 'error')
                    return;
                clearTimeout(timer);
                resolve(turn);
            });
        });
        const asked = (0, test_types_js_1.record)(await session.runCommand('/btw a question'));
        assert.equal(asked.info, 'Asked in side chat');
        assert.match(String((0, test_types_js_1.record)(await failedTurn).error), /no captured OMP session/);
        for (const name of ['tree', 'settings', 'new', 'export', 'not-a-command']) {
            await assert.rejects(session.runCommand(`/${name}`), /unknown or unsupported command/);
        }
    }
    finally {
        session.close();
        await host.close();
    }
});
