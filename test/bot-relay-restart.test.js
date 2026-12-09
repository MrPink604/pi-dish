// Generated test/tool from test/bot-relay-restart.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * Bots onto new code: when pi-dish starts and a bot's relay runs another build, the relay is restarted through the
 * bounce queue once it is idle. Each case boots server.js against a temp HOME and an isolated tmux server with bots
 * on; the relay in the pane is the real one, its model scripted by `fixtures/bot-scripted-models.js`
 * (`PI_DISH_BOT_MODELS`). A relay from before builds were recorded is made by removing the build from its lock and
 * its `relay-build` file, which is how the first deploy of this change finds the bots already running. One case has
 * the real relay ask an idle bot to roll its window over before its prompt cache expires; the last sends it images
 * through pi-dish's prompt route.
 *
 * Run with: npm test
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const node_child_process_1 = require("node:child_process");
const test_types_js_1 = require("./test-types.js");
const test_env_js_1 = require("./test-env.js");
const process_identity_1 = require("../lib/process-identity");
const relay_socket_1 = require("../lib/relay-socket");
const SERVER = path.join(__dirname, '..', 'server.js');
const MODELS = path.join(__dirname, 'fixtures', 'bot-scripted-models.js');
const children = new Set();
const homes = new Set();
test.after(async () => {
    for (const booted of children)
        await booted.stop().catch(() => { });
    for (const home of homes) {
        const relays = fs.readdirSync(botsDir(home), { withFileTypes: true }).filter(entry => entry.isDirectory() && entry.name !== 'sessions')
            .map(entry => relayLock(home, entry.name)?.pid).filter((pid) => typeof pid === 'number');
        // Relay panes outlive the server; the isolated tmux server must not, and a relay stops with its pane.
        try {
            (0, node_child_process_1.execFileSync)('tmux', ['-S', path.join(home, 'tmux', 'pi-dish'), 'kill-server'], { stdio: 'ignore' });
        }
        catch { }
        for (const pid of relays)
            await until(() => !alive(pid), `relay ${pid} stops with its pane`, 15_000).catch(() => process.kill(pid, 'SIGKILL'));
        fs.rmSync(home, { recursive: true, force: true });
    }
});
function makeHome() {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-bot-restart-'));
    homes.add(home);
    fs.mkdirSync(path.join(home, '.pi', 'dish'), { recursive: true });
    fs.mkdirSync(path.join(home, 'tmux'), { recursive: true });
    fs.writeFileSync(path.join(home, '.pi', 'dish', 'settings.json'), JSON.stringify({ bots: true }));
    return home;
}
function freePort() {
    return new Promise((resolve, reject) => {
        const probe = net.createServer();
        probe.once('error', reject);
        probe.listen(0, '127.0.0.1', () => {
            const port = probe.address().port;
            probe.close(error => error ? reject(error) : resolve(port));
        });
    });
}
/** A server on `port` with bots on; the same port each time, so a relay started by an earlier server still reaches it. */
async function boot(home, port) {
    const base = `http://127.0.0.1:${port}`;
    const env = {
        ...(0, test_env_js_1.sanitizeTestEnv)(process.env), HOME: home, PORT: String(port), TMUX_TMPDIR: path.join(home, 'tmux'), PI_OFFLINE: '1',
        PI_DISH_BOTS: 'on', PI_DISH_URL: base, PI_DISH_BOT_MODELS: MODELS, PI_DISH_BOT_FAUX_DIR: home,
    };
    const child = (0, node_child_process_1.spawn)(process.execPath, [SERVER], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stderr?.on('data', (chunk) => { output += chunk.toString('utf8'); });
    child.stdout?.on('data', (chunk) => { output += chunk.toString('utf8'); });
    const exited = new Promise(resolve => { child.once('close', () => resolve()); });
    const booted = {
        base, child, log: () => output,
        async stop() {
            if (child.exitCode === null && child.signalCode === null)
                child.kill('SIGTERM');
            await exited;
            children.delete(booted);
        },
    };
    children.add(booted);
    await untilAsync(async () => {
        if (child.exitCode !== null || child.signalCode !== null)
            throw new Error(`server exited during startup: ${output}`);
        return fetch(`${base}/api/host`).then(response => response.ok, () => false);
    }, 'the server listens');
    return booted;
}
async function until(predicate, message, timeout = 30_000) {
    const deadline = Date.now() + timeout;
    while (!predicate()) {
        if (Date.now() > deadline)
            throw new Error(`Timed out: ${message}`);
        await new Promise(resolve => setTimeout(resolve, 50));
    }
}
async function untilAsync(predicate, message, timeout = 30_000) {
    const deadline = Date.now() + timeout;
    while (!await predicate()) {
        if (Date.now() > deadline)
            throw new Error(`Timed out: ${message}`);
        await new Promise(resolve => setTimeout(resolve, 50));
    }
}
async function get(base, requestPath) {
    return (0, test_types_js_1.record)(await (await fetch(base + requestPath)).json());
}
function post(base, route, body) {
    return fetch(`${base}/api/sessions/${encodeURIComponent(route)}/prompt`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
}
async function prompt(base, route, message) {
    const response = await post(base, route, { message });
    assert.equal(response.status, 200, `the prompt is taken: ${await response.text()}`);
}
const botsDir = (home) => path.join(home, '.pi', 'dish', 'bots');
function relayLock(home, id) {
    try {
        return JSON.parse(fs.readFileSync(path.join(botsDir(home), id, 'relay.lock'), 'utf8'));
    }
    catch {
        return null;
    }
}
function alive(pid) {
    // On Linux, kill(pid, 0) still succeeds for a defunct zombie waiting on tmux
    // waitpid (e.g. tmux 3.4 with exit-empty off); processIdentity excludes 'Z'.
    if (process.platform === 'linux')
        return (0, process_identity_1.processIdentity)(pid) !== null;
    try {
        process.kill(pid, 0);
        return true;
    }
    catch {
        return false;
    }
}
/** What the bot's chat holds: each message's role and text, and each notice's type and text. */
function chat(home, id) {
    let lines;
    try {
        lines = fs.readFileSync(path.join(botsDir(home), 'sessions', `${id}.jsonl`), 'utf8').split('\n').filter(Boolean);
    }
    catch {
        return [];
    }
    return lines.map(line => (0, test_types_js_1.record)(JSON.parse(line))).flatMap(entry => {
        const message = entry.type === 'message' ? (0, test_types_js_1.record)(entry.message) : entry.type === 'custom_message' ? entry : null;
        if (!message)
            return [];
        const text = (0, test_types_js_1.records)(message.content).filter(block => block.type === 'text').map(block => String(block.text ?? '')).join('');
        return [{ kind: entry.type === 'message' ? String(message.role) : String(entry.customType), text }];
    });
}
const said = (home, id, text) => chat(home, id).filter(entry => entry.kind === 'assistant' && entry.text === text).length;
/** Fleet, once its relay is up and listed as a live session. */
async function liveFleet(booted, home) {
    let fleet;
    await untilAsync(async () => {
        fleet = (0, test_types_js_1.records)((await get(booted.base, '/api/bots')).bots)[0];
        if (!fleet)
            return false;
        const lock = relayLock(home, String(fleet.id));
        if (!lock?.build || !alive(lock.pid))
            return false;
        const sessions = await get(booted.base, '/api/sessions?active=1').catch(() => ({ active: [] }));
        if (!(0, test_types_js_1.records)((0, test_types_js_1.record)(sessions).active).some(row => row.id === fleet.sessionId))
            return false;
        // The relay's claim is listed before its launch records the pane placement a
        // later stale restart proves ownership by; a server stopped in between loses it.
        try {
            return String(fleet.sessionId) in (0, test_types_js_1.record)(JSON.parse(fs.readFileSync(path.join(home, '.pi', 'dish', 'tmux-spawns.json'), 'utf8')));
        }
        catch {
            return false;
        }
    }, 'Fleet\u2019s relay runs and is listed');
    const id = String(fleet.id);
    const lock = relayLock(home, id);
    return { id, route: String(fleet.sessionId), pid: lock.pid, build: lock.build };
}
/** Makes the running relay look like one from before relays recorded their build. */
function forgetBuild(home, id) {
    const lock = relayLock(home, id);
    fs.writeFileSync(path.join(botsDir(home), id, 'relay.lock'), JSON.stringify({ pid: lock.pid, startTime: lock.startTime }));
    fs.rmSync(path.join(botsDir(home), id, 'relay-build'), { force: true });
}
async function bounces(base) {
    return (0, test_types_js_1.records)((await get(base, '/api/session-bounces')).operations).flatMap(operation => (0, test_types_js_1.records)((0, test_types_js_1.record)(operation).targets));
}
test('pi-dish restarts an idle relay from another build once, keeping its conversation, and leaves one on its own build alone', { timeout: 180_000 }, async () => {
    const home = makeHome();
    const port = await freePort();
    let server = await boot(home, port);
    const before = await liveFleet(server, home);
    assert.match(before.build, /^[0-9a-f]{12}$/, 'the relay records the build it started from');
    await prompt(server.base, before.route, 'Remember seven.');
    await until(() => said(home, before.id, 'echo 1: Remember seven.') === 1, 'Fleet answers');
    await server.stop();
    assert.ok(alive(before.pid), 'the relay outlives the server');
    forgetBuild(home, before.id);
    server = await boot(home, port);
    await until(() => relayLock(home, before.id)?.pid !== before.pid && relayLock(home, before.id)?.build === before.build, 'the stale relay is replaced by one on the server\u2019s build');
    await until(() => !alive(before.pid), 'the old relay stops');
    await until(() => server.log().includes(`bot Fleet: restarted onto build ${before.build}`), 'the server logs the restart');
    const after = await liveFleet(server, home);
    assert.deepEqual(chat(home, before.id).filter(entry => entry.kind === 'bot-restart'), [{ kind: 'bot-restart', text: `Restarted onto new pi-dish code (build ${before.build}).` }], 'the chat says so');
    await prompt(server.base, after.route, 'What did I ask you to remember?');
    await until(() => said(home, before.id, 'echo 2: What did I ask you to remember?') === 1, 'Fleet answers from its stored conversation');
    const targets = await bounces(server.base);
    assert.deepEqual(targets.map(target => [target.sessionId, target.status]), [[after.route, 'completed']], 'one restart, done');
    assert.equal(relayLock(home, before.id)?.pid, after.pid, 'restarted once');
    await server.stop();
    // The next start finds the relay on its own build.
    server = await boot(home, port);
    await until(() => server.log().includes(`bot Fleet: relay ${after.pid} is already running`), 'the server finds the relay running');
    assert.deepEqual(await bounces(server.base), [], 'nothing is queued');
    // Bounce agents can restart it by hand.
    const preview = (0, test_types_js_1.records)((await get(server.base, '/api/session-bounces/preview?mode=restart')).targets);
    assert.deepEqual(preview.map(target => [target.sessionId, target.eligible, target.blockers]), [[after.route, true, []]]);
    assert.equal(relayLock(home, before.id)?.pid, after.pid);
    assert.equal(chat(home, before.id).filter(entry => entry.kind === 'bot-restart').length, 1);
    await server.stop();
});
test('a stale relay in a run is restarted only once the run ends', { timeout: 180_000 }, async () => {
    const home = makeHome();
    const port = await freePort();
    let server = await boot(home, port);
    const before = await liveFleet(server, home);
    fs.writeFileSync(path.join(home, 'hold'), '');
    await prompt(server.base, before.route, 'Take your time.');
    await until(() => fs.existsSync(path.join(home, 'holding')), 'the run waits on its model');
    await server.stop();
    forgetBuild(home, before.id);
    server = await boot(home, port);
    await untilAsync(async () => (await bounces(server.base)).some(target => target.status === 'waiting'
        && /Waiting for the current turn to finish/.test(String(target.reason))), 'the restart waits for the run');
    assert.equal(relayLock(home, before.id)?.pid, before.pid, 'the relay in its run is left alone');
    assert.equal(said(home, before.id, 'echo 1: Take your time.'), 0);
    fs.rmSync(path.join(home, 'hold'));
    await until(() => relayLock(home, before.id)?.pid !== before.pid && relayLock(home, before.id)?.build === before.build, 'the restart follows the run');
    // The new relay takes the lock before it writes the restart line.
    await until(() => chat(home, before.id).some(entry => entry.kind === 'bot-restart'), 'the new relay writes the restart line');
    const kinds = chat(home, before.id).map(entry => entry.kind === 'assistant' ? entry.text : entry.kind);
    assert.deepEqual(kinds.slice(-2), ['echo 1: Take your time.', 'bot-restart'], 'the run answered before the relay restarted');
    await untilAsync(async () => (await bounces(server.base)).some(target => target.status === 'completed'), 'the restart completes');
    await server.stop();
});
test('a message sent while a bot\u2019s relay is down starts it and is delivered once', { timeout: 180_000 }, async () => {
    const home = makeHome();
    const port = await freePort();
    const server = await boot(home, port);
    const before = await liveFleet(server, home);
    process.kill(before.pid, 'SIGKILL');
    await until(() => !alive(before.pid), 'the relay is down');
    await prompt(server.base, before.route, 'Are you there?');
    await until(() => said(home, before.id, 'echo 1: Are you there?') === 1, 'the bot is back and answers');
    assert.notEqual(relayLock(home, before.id)?.pid, before.pid);
    assert.equal(chat(home, before.id).filter(entry => entry.kind === 'user' && entry.text === 'Are you there?').length, 1, 'delivered once');
    await server.stop();
});
test('an idle bot\u2019s relay drafts its notebook in a fork before its cache expires, opens a new window, and logs each decision', { timeout: 180_000 }, async () => {
    const home = makeHome();
    // A 1h cache for Claude Code, and a lead of the whole TTL with a low floor: due as soon as the bot is idle.
    fs.writeFileSync(path.join(home, '.pi', 'dish', 'settings.json'), JSON.stringify({
        bots: true,
        cacheTtlOverrides: [{ provider: 'claude-code', ttl: '1h' }],
        botIdleRollover: { minTokens: 1_000, leadPercent: 100 },
    }));
    const port = await freePort();
    const server = await boot(home, port);
    const fleet = await liveFleet(server, home);
    await prompt(server.base, fleet.route, 'Remember the backups run on tycho.');
    await until(() => chat(home, fleet.id).some(entry => entry.kind === 'bot-context-window'), 'the relay rolls the idle window over');
    // The draft is a fork's: the chat holds the answer, then the new window's marker, and nothing of the draft.
    const kinds = chat(home, fleet.id).map(entry => entry.kind === 'assistant' || entry.kind === 'user' ? `${entry.kind}: ${entry.text}` : entry.kind);
    const marker = kinds.indexOf('bot-context-window');
    assert.deepEqual(kinds.slice(marker - 2, marker + 1), [
        'user: Remember the backups run on tycho.', 'assistant: echo 1: Remember the backups run on tycho.', 'bot-context-window',
    ]);
    assert.ok(!kinds.some(kind => kind.includes('opening a fresh window')), 'the draft request is not in the chat');
    // The next message runs in the new window: its handoff and the message.
    await prompt(server.base, fleet.route, 'What do you remember?');
    await until(() => said(home, fleet.id, 'echo 2: What do you remember?') === 1, 'answered in the new window');
    const log = path.join(botsDir(home), fleet.id, 'idle-rollover.jsonl');
    const decisions = () => {
        try {
            return fs.readFileSync(log, 'utf8').trim().split('\n').map(line => (0, test_types_js_1.record)(JSON.parse(line)));
        }
        catch {
            return [];
        }
    };
    await until(() => decisions().some(entry => entry.event === 'return'), 'the return is logged');
    const sequence = decisions().filter(entry => ['triggered', 'rolled-over'].includes(String(entry.outcome)) || entry.event === 'return')
        .map(entry => [entry.event, entry.outcome ?? null]).slice(0, 3);
    assert.deepEqual(sequence, [['plan', 'triggered'], ['result', 'rolled-over'], ['return', null]]);
    const triggered = decisions().find(entry => entry.outcome === 'triggered');
    assert.equal(triggered.trigger, 'expiry');
    assert.equal(triggered.retention, '1h');
    assert.equal(decisions().find(entry => entry.outcome === 'rolled-over')?.notebookBytes, Buffer.byteLength('Notes kept over the rollover.'));
    assert.equal(fs.statSync(log).mode & 0o777, 0o600, 'the log is owner-only');
    await server.stop();
});
test('a bot\u2019s relay passes images on to its model, with text or alone, and refuses more than a window holds with the reason', { timeout: 180_000 }, async () => {
    const home = makeHome();
    const port = await freePort();
    const server = await boot(home, port);
    const fleet = await liveFleet(server, home);
    const image = { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==' };
    for (const body of [{ message: 'What is this?', images: [image] }, { message: '', images: [image, image] }]) {
        const response = await post(server.base, fleet.route, body);
        assert.equal(response.status, 200, `the prompt is taken: ${await response.text()}`);
    }
    await until(() => said(home, fleet.id, 'echo 1: What is this? [1 image]') === 1, 'the image reaches the model after the text');
    await until(() => said(home, fleet.id, 'echo 2: [2 images]') === 1, 'images alone reach it');
    // The bot's chat shows each image as a session's does: the transcript route links it, and the link serves it.
    const users = (0, test_types_js_1.records)((await get(server.base, `/api/sessions/${encodeURIComponent(fleet.route)}/messages`)).messages)
        .filter(message => message.role === 'user');
    const links = users.map(message => (0, test_types_js_1.records)(message.content).filter(block => block.type === 'image').map(block => String(block.url)));
    assert.deepEqual(links.map(list => list.length), [1, 2]);
    const served = await fetch(server.base + links[0][0]);
    assert.equal(served.status, 200);
    assert.equal(served.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await served.arrayBuffer()), Buffer.from(image.data, 'base64'));
    const refused = await post(server.base, fleet.route, { message: 'And these', images: Array.from({ length: 18 }, () => image) });
    assert.equal(refused.status, 500);
    assert.match(String((0, test_types_js_1.record)(await refused.json()).error), /^This bot's context window already holds 3 images \(0\.0 MB\); with these 18 images .* limit of 20 images .*Nothing was sent/);
    assert.ok(!chat(home, fleet.id).some(entry => entry.text === 'And these'), 'nothing of it is in the chat');
    await server.stop();
});
test('a bot relay updates its registry claim atomically by replacement without truncated reads', { timeout: 180_000 }, async () => {
    const home = makeHome();
    const port = await freePort();
    const server = await boot(home, port);
    const fleet = await liveFleet(server, home);
    const claimPath = path.join(home, '.pi', 'dish', 'sessions', `bot-${fleet.id}.json`);
    const initialIno = fs.statSync(claimPath).ino;
    const seenInos = new Set([initialIno]);
    let stopReading = false;
    let parseErrors = 0;
    const reader = (async () => {
        while (!stopReading) {
            try {
                const raw = fs.readFileSync(claimPath, 'utf8');
                JSON.parse(raw);
                seenInos.add(fs.statSync(claimPath).ino);
            }
            catch {
                parseErrors++;
            }
            await new Promise(resolve => setImmediate(resolve));
        }
    })();
    await prompt(server.base, fleet.route, 'First atomic check.');
    await until(() => said(home, fleet.id, 'echo 1: First atomic check.') === 1, 'bot finishes turn');
    stopReading = true;
    await reader;
    assert.equal(parseErrors, 0, 'concurrent readers never observe a truncated claim');
    assert.ok(seenInos.size >= 2, `atomic rename replaces the claim inode (saw ${seenInos.size})`);
    await server.stop();
});
test('a bot relay claims with its launch token, and a process it starts does not inherit it', { timeout: 180_000 }, async () => {
    const home = makeHome();
    const port = await freePort();
    const server = await boot(home, port);
    const fleet = await liveFleet(server, home);
    const claim = (0, test_types_js_1.record)(JSON.parse(fs.readFileSync(path.join(home, '.pi', 'dish', 'sessions', `bot-${fleet.id}.json`), 'utf8')));
    const token = String(claim.spawnToken);
    assert.match(token, /^[0-9a-f]{32}$/, 'the relay kept the launch token for its claim');
    // The relay can publish its claim before the launcher records the placement; wait for this route's own record.
    const placement = () => {
        try {
            return (0, test_types_js_1.record)((0, test_types_js_1.record)(JSON.parse(fs.readFileSync(path.join(home, '.pi', 'dish', 'tmux-spawns.json'), 'utf8')))[fleet.route]);
        }
        catch {
            return null;
        }
    };
    await until(() => placement() !== null, 'the launch records the bot\u2019s placement');
    assert.equal(placement().spawnToken, token, 'the claim correlates with the launch');
    for (const file of [`sessions/bot-${fleet.id}.json`, 'tmux-spawns.json']) {
        assert.equal(fs.statSync(path.join(home, '.pi', 'dish', file)).mode & 0o777, 0o600, `${file} is owner-only: it holds the token`);
    }
    await prompt(server.base, fleet.route, 'Probe a child.');
    await until(() => chat(home, fleet.id).some(entry => entry.kind === 'assistant' && entry.text.startsWith('child token: ')), 'the bot answers');
    assert.equal(said(home, fleet.id, 'child token: absent'), 1, 'a shell under the relay has no launch token');
    await server.stop();
});
test('prompt and steer to a busy bot report queued: false so the UI does not enter compaction mode', { timeout: 180_000 }, async () => {
    const home = makeHome();
    const port = await freePort();
    const server = await boot(home, port);
    const fleet = await liveFleet(server, home);
    fs.writeFileSync(path.join(home, 'hold'), '');
    await prompt(server.base, fleet.route, 'First turn.');
    await until(() => fs.existsSync(path.join(home, 'holding')), 'the bot is busy on its first turn');
    const followUpRes = await post(server.base, fleet.route, { message: 'Second message.' });
    assert.equal(followUpRes.status, 200);
    assert.equal((0, test_types_js_1.record)((0, test_types_js_1.record)(await followUpRes.json()).result).queued, false, 'busy follow-up is not a compaction queue');
    const steerRes = await fetch(`${server.base}/api/sessions/${encodeURIComponent(fleet.route)}/steer`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: 'Urgent steer.' }),
    });
    assert.equal(steerRes.status, 200);
    assert.equal((0, test_types_js_1.record)((0, test_types_js_1.record)(await steerRes.json()).result).queued, false, 'busy steer is not a compaction queue');
    fs.rmSync(path.join(home, 'hold'));
    await until(() => said(home, fleet.id, 'echo 1: First turn.') === 1
        && said(home, fleet.id, 'echo 3: Urgent steer.') === 1, 'the held turn and queued messages are answered');
    assert.deepEqual(chat(home, fleet.id).filter(entry => entry.kind === 'user').map(entry => entry.text), ['First turn.', 'Second message.', 'Urgent steer.']);
    await server.stop();
});
test('a bot lists and takes /retry, refuses other commands, and answers /login with where to sign in', { timeout: 180_000 }, async () => {
    const home = makeHome();
    fs.writeFileSync(path.join(home, '.pi', 'dish', 'settings.json'), JSON.stringify({ bots: true, hostLabel: 'testhost' }));
    const port = await freePort();
    const server = await boot(home, port);
    const fleet = await liveFleet(server, home);
    const route = encodeURIComponent(fleet.route);
    const command = async (message) => {
        const response = await fetch(`${server.base}/api/sessions/${route}/command`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message }),
        });
        return { status: response.status, body: (0, test_types_js_1.record)(await response.json()) };
    };
    // The run's failure, after the failed answer it ends on.
    const failures = () => fs.readFileSync(path.join(botsDir(home), 'sessions', `${fleet.id}.jsonl`), 'utf8').split('\n').filter(Boolean)
        .map(line => (0, test_types_js_1.record)(JSON.parse(line))).filter(entry => entry.type === 'message' && String(entry.id).includes('-failed-'))
        .map(entry => String((0, test_types_js_1.record)(entry.message).errorMessage));
    const listed = await (await fetch(`${server.base}/api/commands?sessionId=${route}`)).json();
    assert.deepEqual((0, test_types_js_1.records)(listed).map(row => row.name), ['retry'], 'the slash menu offers /retry');
    const early = await command('/retry');
    assert.equal(early.status, 400);
    assert.match(String(early.body.error), /Nothing to retry/);
    await prompt(server.base, fleet.route, 'Fail once.');
    await until(() => failures().length === 1, 'the run fails on its sign-in');
    assert.equal(failures()[0], 'Sign-in failed. /login to sign in again, then /retry.', 'the failure says what to do and nothing of the provider\u2019s error, and nothing runs again by itself');
    assert.ok(!fs.readFileSync(path.join(botsDir(home), 'sessions', `${fleet.id}.jsonl`), 'utf8').includes('authentication token'), 'the provider\u2019s words are nowhere in the chat');
    // A Claude Code bot's sign-in is the claude CLI's: no pi session can sign it in.
    assert.deepEqual(await command('/login'), { status: 409, body: {
            error: "Claude Code bots use the claude CLI's sign-in on testhost: run claude there and sign in with its /login, then come back and /retry.",
        } });
    const refused = await command('/compact');
    assert.equal(refused.status, 409);
    const unknown = await command('/model gpt');
    assert.equal(unknown.status, 400);
    assert.match(String(unknown.body.error), /^\/model is not a bot command; bots take \/retry/);
    assert.deepEqual(await command('/retry now'), { status: 400, body: { error: 'Usage: /retry' } });
    assert.deepEqual(await command('/retry'), { status: 200, body: { success: true, info: 'Retrying the last request' } });
    await until(() => said(home, fleet.id, 'echo 1: Fail once.') === 1, 'the retry answers the failed request');
    assert.equal(chat(home, fleet.id).filter(entry => entry.kind === 'user').length, 1, 'a retry adds no message of its own');
    await server.stop();
});
test('a bot relay decodes multi-byte UTF-8 frames split across chunks and recreates an externally deleted claim', { timeout: 180_000 }, async () => {
    const home = makeHome();
    const port = await freePort();
    const server = await boot(home, port);
    const fleet = await liveFleet(server, home);
    // 1. Delete the registry claim externally while the bot is idle; the relay must restore it on its periodic tick.
    const claimPath = path.join(home, '.pi', 'dish', 'sessions', `bot-${fleet.id}.json`);
    assert.ok(fs.existsSync(claimPath));
    fs.unlinkSync(claimPath);
    await until(() => fs.existsSync(claimPath), 'relay recreates an externally deleted claim file', 15_000);
    assert.equal((0, test_types_js_1.record)(JSON.parse(fs.readFileSync(claimPath, 'utf8'))).pid, fleet.pid);
    // 2. Send a prompt containing 4-byte UTF-8 split across socket chunks directly over the relay Unix socket.
    const prevHome = process.env.HOME;
    process.env.HOME = home;
    const sockPath = (0, relay_socket_1.relaySocketPath)(fleet.id);
    if (prevHome === undefined)
        delete process.env.HOME;
    else
        process.env.HOME = prevHome;
    const text = 'Split UTF-8 🚀 日本語 test';
    const frame = Buffer.from(JSON.stringify({ id: 'utf8-1', command: 'prompt', message: text }) + '\n', 'utf8');
    const emojiIdx = frame.indexOf(Buffer.from('🚀', 'utf8'));
    assert.ok(emojiIdx > 0);
    const response = await new Promise((resolve, reject) => {
        const sock = net.connect(sockPath);
        let raw = '';
        const timer = setTimeout(() => { sock.destroy(); reject(new Error('timed out waiting for relay response')); }, 15_000);
        sock.on('error', (err) => { clearTimeout(timer); reject(err); });
        sock.on('connect', () => {
            sock.write(frame.subarray(0, emojiIdx + 2));
            setTimeout(() => sock.write(frame.subarray(emojiIdx + 2)), 20);
        });
        sock.on('data', (chunk) => {
            raw += chunk.toString('utf8');
            for (let nl = raw.indexOf('\n'); nl >= 0; nl = raw.indexOf('\n')) {
                const line = raw.slice(0, nl).trim();
                raw = raw.slice(nl + 1);
                if (!line)
                    continue;
                const parsed = (0, test_types_js_1.record)(JSON.parse(line));
                if (parsed.type === 'response' && parsed.id === 'utf8-1') {
                    clearTimeout(timer);
                    sock.destroy();
                    resolve(parsed);
                    return;
                }
            }
        });
    });
    assert.equal(response.success, true, 'split UTF-8 JSON command succeeds');
    await until(() => said(home, fleet.id, `echo 1: ${text}`) === 1, 'bot receives uncorrupted multi-byte UTF-8 text');
    await server.stop();
});
test('a stale bot restart does not emit session_ended on SSE or reject concurrent prompts with 409', { timeout: 180_000 }, async () => {
    const home = makeHome();
    const port = await freePort();
    let server = await boot(home, port);
    const before = await liveFleet(server, home);
    fs.writeFileSync(path.join(home, 'hold'), '');
    await prompt(server.base, before.route, 'Hold until restart test opens stream.');
    await until(() => fs.existsSync(path.join(home, 'holding')), 'the run waits on its model');
    await server.stop();
    forgetBuild(home, before.id);
    server = await boot(home, port);
    await untilAsync(async () => (await bounces(server.base)).some(target => target.status === 'waiting'), 'stale restart is queued');
    // Open an SSE stream to the stale bot before releasing the held turn.
    const streamCtrl = new AbortController();
    const streamRes = await fetch(`${server.base}/api/sessions/${encodeURIComponent(before.route)}/stream`, { signal: streamCtrl.signal });
    assert.equal(streamRes.status, 200);
    let sseText = '';
    const streamDone = (async () => {
        const reader = streamRes.body.getReader();
        const decoder = new TextDecoder();
        for (;;) {
            const { value, done } = await reader.read();
            if (done)
                break;
            sseText += decoder.decode(value, { stream: true });
        }
    })().catch(() => { });
    await until(() => sseText.includes('event: init'), 'SSE stream connected to old relay');
    // Release the hold so the stale restart executes; once it starts executing, send a steer concurrently!
    fs.rmSync(path.join(home, 'hold'));
    await untilAsync(async () => (await bounces(server.base)).some(target => target.status === 'executing'), 'stale restart entered executing state');
    // A prompt/steer arriving during the restart lock must wait for lock release instead of 409.
    const promptPromise = post(server.base, before.route, { message: 'Sent during stale restart.' });
    // Wait for the old SSE stream to reach EOF without emitting session_ended, then reconnect to the replacement relay.
    await streamDone;
    assert.ok(!sseText.includes('event: session_ended'), `old SSE stream must not emit session_ended during stale restart (got: ${sseText})`);
    const reconnectCtrl = new AbortController();
    const reconnectRes = await fetch(`${server.base}/api/sessions/${encodeURIComponent(before.route)}/stream`, { signal: reconnectCtrl.signal });
    assert.equal(reconnectRes.status, 200);
    let reconnectText = '';
    const reconnectReader = (async () => {
        const reader = reconnectRes.body.getReader();
        const decoder = new TextDecoder();
        for (;;) {
            const { value, done } = await reader.read();
            if (done)
                break;
            reconnectText += decoder.decode(value, { stream: true });
            if (reconnectText.includes('echo 2: Sent during stale restart.'))
                reconnectCtrl.abort();
        }
    })().catch(() => { });
    const promptRes = await promptPromise;
    assert.equal(promptRes.status, 200, `prompt during stale restart must not 409: ${await promptRes.text()}`);
    await until(() => reconnectText.includes('event: init'), 'reconnecting SSE attaches to replacement relay');
    await until(() => reconnectText.includes('echo 2: Sent during stale restart.') || said(home, before.id, 'echo 2: Sent during stale restart.') === 1, 'replacement relay answers prompt sent during restart');
    assert.ok(!reconnectText.includes('event: stream_error'), `reconnecting SSE must not emit stream_error (got: ${reconnectText})`);
    reconnectCtrl.abort();
    await reconnectReader;
    await until(() => said(home, before.id, 'echo 2: Sent during stale restart.') === 1, 'restarted relay answers prompt sent during restart');
    assert.notEqual(relayLock(home, before.id)?.pid, before.pid);
    await server.stop();
});
test('a bot retired while its old relay lock drains is not relaunched by wakeBot or delivery retries', { timeout: 120_000 }, async () => {
    const { processIdentity } = require('../lib/process-identity.js');
    const home = makeHome();
    const port = await freePort();
    const server = await boot(home, port);
    const fleet = await liveFleet(server, home);
    // Create a sibling child bot so Fleet can post a room message to it via botControl.deliver -> deliverStartingBot.
    const createdRes = await fetch(`${server.base}/api/bots`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parentId: fleet.id, name: 'Helper', identity: 'You are Helper.' }),
    });
    assert.equal(createdRes.status, 201, `create Helper: ${await createdRes.clone().text()}`);
    const helper = (0, test_types_js_1.record)((0, test_types_js_1.record)(await createdRes.json()).bot);
    const helperId = String(helper.id);
    const listed = (0, test_types_js_1.records)((await get(server.base, '/api/bots')).bots);
    const helperRoute = String(listed.find(row => row.id === helperId)?.sessionId ?? '');
    assert.ok(helperRoute, 'Helper has a session route');
    await until(() => !!relayLock(home, helperId)?.pid, 'Helper relay started');
    const helperPid = relayLock(home, helperId).pid;
    // Stop Helper's relay cleanly, then hold its lock with a live dummy process simulating a dying relay draining.
    const closeRes = await fetch(`${server.base}/api/sessions/${encodeURIComponent(helperRoute)}/close`, { method: 'POST' });
    assert.equal(closeRes.status, 200);
    await until(() => !alive(helperPid), 'Helper relay exited');
    const holder = (0, node_child_process_1.spawn)(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
    const lockFile = path.join(botsDir(home), helperId, 'relay.lock');
    try {
        const identity = processIdentity(holder.pid);
        fs.writeFileSync(lockFile, JSON.stringify({ ...identity, build: 'old-build' }) + '\n');
        // Start both a prompt (wakeBot retry loop) and a room delivery (deliverStartingBot retry loop) while the lock is held.
        const wakePromise = post(server.base, helperRoute, { message: 'Should not relaunch after retire.' });
        const roomPromise = fetch(`${server.base}/api/bots/${encodeURIComponent(fleet.id)}/room`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chain: `${fleet.id}/1`, hop: 1, to: ['Helper'], text: 'Room ping before retire' }),
        });
        await new Promise(resolve => setTimeout(resolve, 400));
        // Retire Helper BEFORE the old lock drains (control.stop may return 502 since no bridge is live, while status becomes retired).
        const retireRes = await fetch(`${server.base}/api/bots/${encodeURIComponent(helperId)}/retire`, { method: 'POST' });
        const retireBody = (0, test_types_js_1.record)(await retireRes.json());
        assert.equal((0, test_types_js_1.record)(retireBody.bot).status, 'retired', `Helper must be retired: ${JSON.stringify(retireBody)}`);
        // Release the old lock and verify neither retry loop launches a replacement relay for the retired bot.
        holder.kill('SIGKILL');
        await new Promise(resolve => holder.once('close', () => resolve()));
        try {
            fs.unlinkSync(lockFile);
        }
        catch { }
        const wakeRes = await wakePromise;
        assert.notEqual(wakeRes.status, 200, 'retired bot must not accept wake prompt');
        const roomRes = await roomPromise;
        const roomBody = (0, test_types_js_1.record)(await roomRes.json());
        assert.ok(Array.isArray(roomBody.notRunning) && roomBody.notRunning.includes('Helper'), `room delivery must abort instead of launching retired Helper: ${JSON.stringify(roomBody)}`);
        await new Promise(resolve => setTimeout(resolve, 1200));
        assert.equal(relayLock(home, helperId), null, 'retired bot must not be relaunched after old lock drains');
    }
    finally {
        if (holder.exitCode === null && holder.signalCode === null)
            holder.kill('SIGKILL');
        await server.stop();
    }
});
