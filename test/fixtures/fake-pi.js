#!/usr/bin/env node
// Generated test/tool from test/fixtures/fake-pi.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * Test fixture standing in for `pi`, `omp` and `prime-agent` when spawned
 * inside tmux by tmux.test.ts. Bridge-lineage harnesses read
 * PI_DISH_SPAWN_TOKEN (set via tmux `-e`), then — unless PI_FIXTURE_NOREGISTER
 * is set — write a pi-dish-bridge-style registry entry stamped with that token
 * (plus a listening Unix socket and a dummy session JSONL), exactly as the real
 * bridge extension would.
 *
 * Prime 0.10 has no extension loader: with PI_FIXTURE_HARNESS=prime this
 * fixture behaves like its TUI client. It connects to the daemon socket named
 * by --daemon-socket, asks the test daemon to add a roster row for this
 * launch's cwd and session file, and then stays alive like a TUI (a daemon kill
 * drops the agent row while this client keeps its process). Either way it
 * sleeps so its pid stays alive and its tmux pane stays open.
 */
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const node_child_process_1 = require("node:child_process");
const { processIdentity } = require('../../lib/process-identity');
const { createLineSplitter } = require('../../lib/line-splitter');
function main() {
    const home = process.env.HOME || os.homedir();
    const args = process.argv.slice(2);
    const harnessId = process.env.PI_FIXTURE_HARNESS || 'pi';
    // The OMP descriptor uses the same configured executable for short-lived
    // catalog/config reads and long-lived TUI launches. Speak those CLI surfaces
    // before entering the bridge-registration fixture below.
    if (harnessId === 'omp' && args[0] === 'models' && args.includes('--json')) {
        if (process.env.PI_FIXTURE_MODEL_EVENTS_FILE) {
            fs.appendFileSync(process.env.PI_FIXTURE_MODEL_EVENTS_FILE, `start ${process.pid}\n`);
        }
        const model = (provider, id, thinking, name = id) => ({
            provider, id, selector: `${provider}/${id}`, name,
            contextWindow: id === 'glm-5.2' ? 1000000 : 200000,
            maxTokens: 32000, reasoning: Array.isArray(thinking) && thinking.length > 0,
            thinking, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        });
        fs.writeSync(1, JSON.stringify({ models: [
                model('anthropic', 'claude-opus-4', ['low', 'high'], 'Claude Opus 4'),
                model('zai', 'glm-4.7-flash', ['minimal', 'low', 'medium', 'high', 'xhigh'], 'GLM-4.7-Flash'),
                model('zai', 'glm-5.2', ['high', 'max'], 'GLM-5.2'),
                model('fixture-project', 'project-model', ['minimal']),
                model('fixture-config', 'config-model', ['low']),
                model('fixture-home', 'home-model', ['medium']),
                model('fixture-process', 'process-model', ['high']),
                model('fixture-missing', 'missing-model', null),
                model('fixture-blank', 'blank-model', null),
            ] }) + '\n');
        const lingerMs = Number(process.env.PI_FIXTURE_MODELS_LINGER_MS) || 0;
        if (lingerMs > 0) {
            setTimeout(() => {
                if (process.env.PI_FIXTURE_MODEL_EVENTS_FILE) {
                    fs.appendFileSync(process.env.PI_FIXTURE_MODEL_EVENTS_FILE, `finish ${process.pid}\n`);
                }
                process.exit(0);
            }, lingerMs);
        }
        else {
            process.exit(0);
        }
        return;
    }
    // OMP's global config lives under $HOME; a project `.omp/config.yml` overlays
    // it project-over-global for the invocation cwd only. Emulate both stores so
    // the server's empty-tmpdir global read is observable in tests.
    const fakeGlobalConfigFile = path.join(home, '.omp', 'agent', 'fake-config.json');
    const readJsonFile = (file) => {
        try {
            return JSON.parse(fs.readFileSync(file, 'utf8'));
        }
        catch {
            return {};
        }
    };
    // The agents hub reads its inventory from `agents unpack` (the only way to
    // enumerate bundled agents) plus the user/project agent dirs.
    if (harnessId === 'omp' && args[0] === 'agents' && args[1] === 'unpack') {
        const dirIndex = args.indexOf('--dir');
        const dir = dirIndex >= 0 ? args[dirIndex + 1] : path.join(home, '.omp', 'agent', 'agents');
        fs.mkdirSync(dir, { recursive: true });
        const bundled = {
            scout: '---\nname: scout\ndescription: Read-only scout\nmodel:\n  - "@smol"\nthinkingLevel: medium\n---\n\nScout.\n',
            reviewer: '---\nname: reviewer\ndescription: Code review specialist\nmodel:\n  - "@slow"\n---\n\nReviewer.\n',
        };
        const written = [];
        for (const [name, body] of Object.entries(bundled)) {
            const file = path.join(dir, `${name}.md`);
            fs.writeFileSync(file, body);
            written.push(file);
        }
        fs.writeSync(1, JSON.stringify({ targetDir: dir, total: written.length, written, skipped: [] }) + '\n');
        process.exit(0);
    }
    // A slice of OMP's settings schema: a TUI tab (or "internal"), a type and
    // default. `config list` and `config set|reset` speak it like the real CLI —
    // scalars parse from trimmed text, and an argv entry starting with "-" reads
    // as a flag, leaving the value missing.
    const FAKE_SETTINGS = {
        'theme.dark': { tab: 'appearance', type: 'string', description: 'Theme used when the terminal has a dark background', default: 'titanium' },
        symbolPreset: { tab: 'appearance', type: 'enum', description: 'Glyph set for icons and symbols', default: 'unicode', values: ['unicode', 'nerd', 'ascii'] },
        defaultThinkingLevel: { tab: 'model', type: 'enum', description: 'Reasoning depth', default: 'high', values: ['minimal', 'low', 'medium', 'high', 'xhigh', 'auto'] },
        autoResume: { tab: 'interaction', type: 'boolean', description: 'Automatically resume the most recent session', default: false },
        'compaction.reserveTokens': { tab: 'context', type: 'number', description: 'Tokens kept free for the reply', default: 16384 },
        'bash.patterns': { tab: 'shell', type: 'array', description: 'Bash command patterns', default: [] },
        'hindsight.apiToken': { tab: 'memory', type: 'string', description: 'Hindsight API token', credential: true },
        setupVersion: { tab: 'internal', type: 'number', description: '', default: 2 },
    };
    if (harnessId === 'omp' && args[0] === 'config' && args[1] === 'list') {
        const stored = readJsonFile(fakeGlobalConfigFile);
        const project = readJsonFile(path.join(process.cwd(), '.omp', 'fake-project-settings.json'));
        const value = (key) => key in project ? project[key] : key in stored ? stored[key] : FAKE_SETTINGS[key].default;
        if (args.includes('--json')) {
            const result = {
                modelRoles: { value: { default: 'zai/glm-4.7-flash', ...(stored.modelRoles || {}) }, type: 'record', description: '' },
            };
            for (const [key, spec] of Object.entries(FAKE_SETTINGS)) {
                result[key] = spec.credential && value(key) ? { redacted: true, type: spec.type, description: spec.description }
                    : { value: value(key), type: spec.type, description: spec.description };
            }
            fs.writeSync(1, JSON.stringify(result, null, 2) + '\n');
        }
        else {
            const tabs = new Map([['internal', [`  modelRoles = {} (record)`]]]);
            for (const [key, spec] of Object.entries(FAKE_SETTINGS)) {
                const shown = spec.credential && value(key) ? '********' : value(key) === undefined ? '(not set)'
                    : typeof value(key) === 'string' ? value(key) : JSON.stringify(value(key));
                const lines = tabs.get(spec.tab) || [];
                lines.push(`  ${key} = ${shown} (${spec.values ? spec.values.join('|') : spec.type})`);
                tabs.set(spec.tab, lines);
            }
            const text = ['Settings:', ''];
            for (const tab of [...tabs.keys()].sort())
                text.push(`[${tab}]`, ...(tabs.get(tab) || []), '');
            fs.writeSync(1, text.join('\n') + '\n');
        }
        process.exit(0);
    }
    if (harnessId === 'omp' && args[0] === 'config' && (args[1] === 'set' || args[1] === 'reset') && Object.hasOwn(FAKE_SETTINGS, args[2] || '')) {
        const key = args[2], spec = FAKE_SETTINGS[key];
        const stored = readJsonFile(fakeGlobalConfigFile);
        const positional = args.slice(3).filter(arg => !arg.startsWith('-'));
        if (args[1] === 'reset') {
            delete stored[key];
        }
        else {
            if (!positional.length) {
                fs.writeSync(2, 'Usage: omp config set <key> <value>\n');
                process.exit(1);
            }
            const raw = positional.join(' ').trim();
            let parsed = raw;
            if (spec.type === 'boolean')
                parsed = raw === 'true' ? true : raw === 'false' ? false : undefined;
            else if (spec.type === 'number')
                parsed = Number.isFinite(Number(raw)) ? Number(raw) : undefined;
            else if (spec.type === 'array')
                parsed = JSON.parse(raw);
            else if (spec.type === 'enum' && !spec.values?.includes(raw))
                parsed = undefined;
            if (parsed === undefined) {
                fs.writeSync(2, `Error: Invalid value: ${raw}\n`);
                process.exit(1);
            }
            stored[key] = parsed;
        }
        fs.mkdirSync(path.dirname(fakeGlobalConfigFile), { recursive: true });
        fs.writeFileSync(fakeGlobalConfigFile, JSON.stringify(stored));
        fs.writeSync(1, JSON.stringify({ key, value: key in stored ? stored[key] : spec.default }) + '\n');
        process.exit(0);
    }
    if (harnessId === 'omp' && args[0] === 'config' && args.includes('--json')) {
        const key = args[2];
        const baseRoles = { default: 'zai/glm-4.7-flash' };
        const stored = readJsonFile(fakeGlobalConfigFile);
        const globalRoles = { ...baseRoles, ...(stored.modelRoles || {}) };
        // Per-agent settings: one name array plus three records, exactly the shape
        // OMP's /agents hub persists.
        const AGENT_KEYS = {
            'task.disabledAgents': { type: 'array', empty: [] },
            'task.agentModelOverrides': { type: 'record', empty: {} },
            'task.agentPrewalk': { type: 'record', empty: {} },
            'task.agentAdvisor': { type: 'record', empty: {} },
        };
        if (args[1] === 'set') {
            if (key !== 'modelRoles' && !AGENT_KEYS[key]) {
                fs.writeSync(2, `Setting is not writable: ${key}\n`);
                process.exit(1);
            }
            stored[key] = JSON.parse(args[3]);
            fs.mkdirSync(path.dirname(fakeGlobalConfigFile), { recursive: true });
            fs.writeFileSync(fakeGlobalConfigFile, JSON.stringify(stored));
            fs.writeSync(1, JSON.stringify({ key, value: stored[key], type: AGENT_KEYS[key]?.type || 'record' }) + '\n');
            process.exit(0);
        }
        if (args[1] === 'get') {
            const projectRoles = readJsonFile(path.join(process.cwd(), '.omp', 'fake-project-roles.json'));
            const projectAgents = readJsonFile(path.join(process.cwd(), '.omp', 'fake-project-agents.json'));
            const values = {
                modelRoles: { key, value: { ...globalRoles, ...projectRoles }, type: 'record', description: '' },
                defaultThinkingLevel: { key, value: 'high', type: 'enum', description: 'Reasoning depth' },
            };
            for (const [agentKey, spec] of Object.entries(AGENT_KEYS)) {
                const global = stored[agentKey] ?? spec.empty;
                const project = projectAgents[agentKey];
                const value = project === undefined ? global
                    : Array.isArray(spec.empty) ? [...new Set([...global, ...project])] : { ...global, ...project };
                values[agentKey] = { key, value, type: spec.type, description: '' };
            }
            if (!values[key]) {
                fs.writeSync(2, `Unknown setting: ${key}\n`);
                process.exit(1);
            }
            fs.writeSync(1, JSON.stringify(values[key]) + '\n');
            process.exit(0);
        }
    }
    const extensionIndex = args.indexOf('--extension');
    let wrapperToken = '';
    if (extensionIndex >= 0 && args[extensionIndex + 1]) {
        try {
            const source = fs.readFileSync(args[extensionIndex + 1], 'utf8');
            const match = source.match(/createHarnessBridge\(("[a-f0-9]+")\)/);
            if (match)
                wrapperToken = JSON.parse(match[1]);
        }
        catch { }
    }
    const token = wrapperToken || process.env.PI_DISH_SPAWN_TOKEN || '';
    const sessionFlag = harnessId === 'pi' ? '--session' : '--resume';
    const sessionIdx = args.indexOf(sessionFlag);
    const sessionDirIdx = args.indexOf('--session-dir');
    let sessionFile;
    let sessionId;
    if (sessionIdx >= 0 && args[sessionIdx + 1]) {
        sessionFile = args[sessionIdx + 1];
        sessionId = path.basename(sessionFile, '.jsonl');
    }
    else {
        sessionId = '2026-07-09T00-00-00-' + (harnessId === 'prime'
            ? crypto.randomBytes(4).toString('hex')
            : token.slice(0, 8) || 'newsess1');
        // A private launch writes a flat <ts>_<uuid>.jsonl into the alternate dir.
        sessionFile = sessionDirIdx >= 0 && args[sessionDirIdx + 1]
            ? path.join(args[sessionDirIdx + 1], sessionId + '.jsonl')
            : harnessId === 'prime'
                ? path.join(home, '.prime', 'agent', 'sessions', sessionId + '.jsonl')
                : path.join(home, harnessId === 'omp' ? '.omp' : '.pi', 'agent', 'sessions', 'proj', sessionId + '.jsonl');
    }
    // Prime 0.10's TUI is a daemon client, not a bridge host: register through the
    // daemon and never write a pi-dish registry claim.
    if (harnessId === 'prime') {
        runPrimeTui(args, sessionFile, sessionId);
        return;
    }
    // Die during startup the way OMP does when another process holds its agent.db write lock.
    if (process.env.PI_FIXTURE_STARTUP_CRASH) {
        setTimeout(() => {
            process.stderr.write([
                `SQLiteError: Database "${path.join(home, '.omp', 'agent', 'agent.db')}": database is locked`,
                '      at run (bun:sqlite:318:19)',
                '      at K (/$bunfs/root/chunks/packages/coding-agent/src/cli.js:351:8)',
                '  errno: 5,',
                '  code: "SQLITE_BUSY"',
                '',
            ].join('\n'));
            process.exit(1);
        }, 400);
        return;
    }
    // Never register — exercises the server's 30s spawn timeout path.
    if (process.env.PI_FIXTURE_NOREGISTER) {
        if (process.env.PI_FIXTURE_SURVIVOR_FILE) {
            const child = (0, node_child_process_1.spawn)(process.execPath, [path.join(__dirname, 'idle-child.js'), '--ignore-sighup'], {
                detached: true,
                stdio: 'ignore',
            });
            fs.writeFileSync(process.env.PI_FIXTURE_SURVIVOR_FILE, String(child.pid));
            child.unref();
        }
        setInterval(() => { }, 1 << 30);
    }
    else {
        fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
        if (!fs.existsSync(sessionFile)) {
            const header = JSON.stringify({ type: 'session', id: sessionId, cwd: process.cwd() });
            fs.writeFileSync(sessionFile, harnessId === 'omp'
                ? `${JSON.stringify({ type: 'title', title: 'OMP tmux spawn' })}\n${header}\n`
                : `${header}\n`);
        }
        const regDir = path.join(home, '.pi', 'dish', 'sessions');
        const sockDir = path.join(home, '.pi', 'dish', 'sockets');
        fs.mkdirSync(regDir, { recursive: true });
        fs.mkdirSync(sockDir, { recursive: true, mode: 0o700 });
        const socketPath = path.join(sockDir, `${harnessId}-${sessionId}.sock`);
        const bridgeInstanceId = `test-${token}`;
        const startTime = processIdentity(process.pid)?.startTime;
        const capabilities = {
            prompt: true, steer: true, followUp: true, abort: true,
            models: true, setModel: true, setThinking: true, rename: true,
            commands: true, reload: false, queueCancel: false, treeNavigation: false,
        };
        try {
            fs.unlinkSync(socketPath);
        }
        catch { }
        const srv = net.createServer((sock) => {
            sock.write(JSON.stringify(harnessId === 'pi'
                ? { type: 'hello', turnInProgress: false }
                : {
                    type: 'hello',
                    protocolVersion: 2,
                    wrapper: { harnessId, name: harnessId, wrapperVersion: 'test' },
                    harnessId,
                    nativeSessionId: sessionId,
                    sessionId,
                    sessionFile,
                    bridgeInstanceId,
                    instanceId: bridgeInstanceId,
                    pid: process.pid,
                    startTime,
                    socketPath,
                    spawnToken: token,
                    capabilities: process.env.PI_FIXTURE_HELLO_MISMATCH
                        ? { ...capabilities, reload: true }
                        : capabilities,
                    turnInProgress: false,
                }) + '\n');
            // Answer commands like an *old* bridge: command discovery works, but
            // run_command is unknown. This lets tmux.test.js verify both discovery of
            // pane-backed commands and the server's send-keys fallbacks — leaving
            // commands unanswered would instead hang callers for the full
            // BridgeSession timeout.
            let buf = '';
            sock.on('data', (chunk) => {
                buf += chunk.toString();
                let i;
                while ((i = buf.indexOf('\n')) >= 0) {
                    const line = buf.slice(0, i);
                    buf = buf.slice(i + 1);
                    let msg;
                    try {
                        msg = JSON.parse(line);
                    }
                    catch {
                        continue;
                    }
                    let response;
                    if (msg.command === 'get_commands') {
                        response = { type: 'response', id: msg.id, success: true, data: { commands: [] } };
                    }
                    else if (msg.command === 'get_available_models') {
                        // Mirror OMP's live model registry: same models the catalog
                        // command serves, but WITHOUT the per-model thinking arrays.
                        response = { type: 'response', id: msg.id, success: true, data: { models: [
                                    { provider: 'zai', id: 'glm-5.2', name: 'GLM-5.2', contextWindow: 1000000 },
                                    { provider: 'zai', id: 'glm-4.7-flash', name: 'GLM-4.7-Flash', contextWindow: 200000 },
                                    { provider: 'live-only', id: 'uncatalogued', name: 'Uncatalogued', contextWindow: 64000 },
                                ] } };
                    }
                    else if (msg.command === 'set_session_name') {
                        response = { type: 'response', id: msg.id, success: true };
                    }
                    else {
                        response = { type: 'response', id: msg.id, success: false, error: `unknown command: ${msg.command}` };
                    }
                    sock.write(JSON.stringify(response) + '\n');
                }
            });
            sock.on('error', () => { });
        });
        // Log whatever lands on stdin (tmux send-keys types into this pane) so
        // tests can assert keystrokes actually reached the pi TUI stand-in.
        try {
            process.stdin.on('data', (chunk) => {
                fs.appendFileSync(sessionFile + '.keys', chunk.toString());
            });
        }
        catch { }
        const register = () => {
            srv.listen(socketPath, () => {
                const registryName = harnessId === 'pi' ? `${sessionId}.json` : `${harnessId}-${sessionId}-${token}.json`;
                fs.writeFileSync(path.join(regDir, registryName), JSON.stringify({
                    ...(harnessId === 'pi' ? {} : {
                        protocolVersion: 2,
                        wrapper: { harnessId, name: harnessId, wrapperVersion: 'test' },
                        harnessId,
                        nativeSessionId: sessionId,
                        bridgeInstanceId,
                        instanceId: bridgeInstanceId,
                        capabilities,
                    }),
                    sessionId,
                    sessionFile,
                    cwd: process.cwd(),
                    pid: process.pid,
                    ...(process.env.PI_FIXTURE_INCOMPLETE_CLAIM ? {} : { startTime }),
                    socketPath,
                    name: 'tmux spawn',
                    model: 'anthropic/claude-opus-4',
                    launchArgs: args,
                    // Where a real pi would read its credentials.
                    launchEnv: { HOME: process.env.HOME ?? null, PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR ?? null },
                    spawnToken: token,
                }));
            });
        };
        const registerDelay = Number(process.env.PI_FIXTURE_REGISTER_DELAY_MS) || 0;
        if (registerDelay > 0)
            setTimeout(register, registerDelay);
        else
            register();
        setInterval(() => { }, 1 << 30);
    }
}
/**
 * Prime TUI stand-in: announce this launch to the test daemon so it can add a
 * roster row for the session file and cwd, then stay alive. `--daemon-socket`
 * wins over PRIME_AGENT_DAEMON_SOCKET, like the real launcher.
 * PI_FIXTURE_PRIME_NO_REGISTER keeps the client alive without a roster row
 * (a replacement that never becomes ready); PI_FIXTURE_PRIME_REGISTER_DELAY_MS
 * delays the announcement.
 */
function runPrimeTui(args, sessionFile, sessionId) {
    fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
    if (!fs.existsSync(sessionFile)) {
        fs.writeFileSync(sessionFile, `${JSON.stringify({ type: 'session', version: 3, id: sessionId, cwd: process.cwd() })}\n`);
    }
    // A real TUI never exits when pi-dish kills its agent; its pane only ends
    // when pi-dish closes the client, so stdin logging mirrors the bridge fixture.
    try {
        process.stdin.on('data', (chunk) => {
            fs.appendFileSync(`${sessionFile}.keys`, chunk.toString());
        });
    }
    catch { }
    setInterval(() => { }, 1 << 30);
    const flag = args.indexOf('--daemon-socket');
    const daemonSocket = (flag >= 0 ? args[flag + 1] : null) || process.env.PRIME_AGENT_DAEMON_SOCKET
        || process.env.PI_FIXTURE_PRIME_DAEMON_SOCKET || '';
    if (!daemonSocket || process.env.PI_FIXTURE_PRIME_NO_REGISTER || process.env.PI_FIXTURE_NOREGISTER)
        return;
    const socket = net.createConnection(daemonSocket);
    socket.on('error', () => { });
    socket.on('close', () => { });
    socket.on('data', createLineSplitter(line => {
        let message;
        try {
            message = JSON.parse(line);
        }
        catch {
            return;
        }
        if (!message || typeof message !== 'object' || !('type' in message) || message.type !== 'daemon_hello')
            return;
        const register = {
            type: 'command', id: 'register', protocol: { name: 'prime-agent.daemon', version: 7 },
            clientId: `fake-prime-tui-${process.pid}`,
            command: {
                type: 'register', id: 'register', sessionId, sessionFile, cwd: process.cwd(),
                workerPid: process.pid, startTime: processIdentity(process.pid)?.startTime,
            },
        };
        const send = () => { try {
            socket.write(JSON.stringify(register) + '\n');
        }
        catch { } };
        const registerDelay = Number(process.env.PI_FIXTURE_PRIME_REGISTER_DELAY_MS) || 0;
        if (registerDelay > 0)
            setTimeout(send, registerDelay);
        else
            send();
    }));
}
main();
