// Generated test/tool from test/omp-tree-bridge.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * OMP tree protocol tests against the real shared bridge core and a fake host.
 * The host deliberately gives navigation methods only to registered command
 * handlers, matching OMP's ExtensionCommandContext boundary.
 */
const test = require("node:test");
const test_types_js_1 = require("./test-types.js");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const node_child_process_1 = require("node:child_process");
const helper_values_js_1 = require("../lib/helper-values.js");
const bunAvailable = (0, node_child_process_1.spawnSync)('bun', ['--version'], { stdio: 'ignore' }).status === 0;
const fixture = path.join(__dirname, 'fixtures', 'fake-omp-tree-host.ts');
const { BridgeSession } = require('../lib/bridge-session.js');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitForValue(read, label, timeout = 5000) {
    const deadline = Date.now() + timeout;
    let lastError;
    while (Date.now() < deadline) {
        try {
            const value = read();
            if (value)
                return value;
        }
        catch (error) {
            lastError = error;
        }
        await delay(25);
    }
    const detail = lastError instanceof Error ? lastError.message : String(lastError ?? '');
    throw new Error(`Timed out waiting for ${label}${lastError ? `: ${detail}` : ''}`);
}
async function startHost(mode) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), `pi-dish-omp-tree-${mode}-`));
    const log = path.join(home, 'operations.jsonl');
    fs.writeFileSync(log, '');
    const child = (0, node_child_process_1.spawn)('bun', [fixture], {
        cwd: path.join(__dirname, '..'),
        env: {
            ...process.env,
            HOME: home,
            // The bridge stamps $TMUX/$TMUX_PANE into its registry entry and renames
            // that window after the session — inheriting them would rename the pane
            // running the test suite.
            TMUX: '',
            TMUX_PANE: '',
            PI_DISH_SOCKET_DIR: path.join(home, 'sockets'),
            FAKE_OMP_TREE_MODE: mode,
            FAKE_OMP_TREE_LOG: log,
        },
        stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    try {
        const registryDir = path.join(home, '.pi', 'dish', 'sessions');
        const registered = await waitForValue(() => {
            if (child.exitCode !== null)
                throw new Error(`fake host exited ${child.exitCode}: ${stderr}`);
            const name = fs.readdirSync(registryDir).find((file) => file.endsWith('.json'));
            if (!name)
                return null;
            const registryPath = path.join(registryDir, name);
            const entry = (0, test_types_js_1.bridgeEntry)((0, test_types_js_1.record)(JSON.parse(fs.readFileSync(registryPath, 'utf8'))));
            return { registryPath, entry };
        }, 'complete fake OMP registry entry');
        const { registryPath, entry } = registered;
        const session = new BridgeSession(entry);
        await session.connect();
        return {
            home,
            log,
            entry,
            registryPath,
            session,
            async serviceTree() {
                // BridgeSession writes the socket request synchronously, but allow the
                // fake host's event loop to enqueue it before simulating the keypress
                // pi-dish sends into the pane.
                await delay(25);
                child.kill('SIGUSR2');
            },
            async serviceTreeByCommand() {
                await delay(25);
                child.kill('SIGUSR1');
            },
            async stop() {
                session.close();
                if (child.exitCode === null)
                    child.kill('SIGTERM');
                await Promise.race([
                    new Promise((resolve) => child.once('exit', () => resolve())),
                    delay(2000).then(() => { if (child.exitCode === null)
                        child.kill('SIGKILL'); }),
                ]);
                fs.rmSync(home, { recursive: true, force: true });
            },
        };
    }
    catch (error) {
        if (child.exitCode === null)
            child.kill('SIGKILL');
        fs.rmSync(home, { recursive: true, force: true });
        throw error;
    }
}
function readOperations(host) {
    return fs.readFileSync(host.log, 'utf8').trim().split('\n').filter(Boolean).map(line => {
        const value = JSON.parse(line);
        if (!(0, helper_values_js_1.record)(value))
            throw new Error('Invalid operation log entry');
        return value;
    });
}
test('OMP bridge sends model-mention steers through the expanding prompt path and rejects follow-ups', { skip: !bunAvailable }, async () => {
    const host = await startHost('normal');
    try {
        const mention = 'Ask ^opencode/deepseek-v4.1-flash to review';
        // The fake host's sendUserMessage always throws; its log shows the delivery.
        await assert.rejects(host.session.steer(mention), /sendUserMessage does not dispatch extension commands/);
        await assert.rejects(host.session.steer('plain steer'), /sendUserMessage does not dispatch extension commands/);
        await assert.rejects(host.session.prompt(mention, { deliverAs: 'followUp' }), /cannot be queued as follow-ups/);
        const sends = readOperations(host).filter(entry => entry.operation === 'sendUserMessage');
        assert.deepEqual(sends.map(entry => [entry.content, entry.options]), [
            [mention, {}],
            ['plain steer', { deliverAs: 'steer' }],
        ]);
    }
    finally {
        await host.stop();
    }
});
test('OMP bridge serializes tree reads and runs navigate/branch only in command context', { skip: !bunAvailable }, async () => {
    const host = await startHost('normal');
    try {
        // Leaf-only read: same leaf as the full tree, none of the O(session)
        // serialization the transcript route used to pay per request.
        assert.deepEqual(await host.session.readTreeLeaf(), { leafId: 'u2' });
        const before = (0, test_types_js_1.record)(await host.session.readTree());
        assert.equal(before.leafId, 'u2');
        assert.deepEqual(before.activePathIds, ['u2', 'a1', 'u1']);
        const nodes = (0, test_types_js_1.records)(before.nodes);
        assert.deepEqual(nodes.map(node => [node.id, node.depth, node.isLeaf]), [
            ['u1', 0, false], ['a1', 0, false], ['u2', 0, true],
        ]);
        assert.equal((0, test_types_js_1.record)((0, test_types_js_1.present)(nodes[0])).text, 'first prompt');
        assert.ok(String((0, test_types_js_1.record)((0, test_types_js_1.present)(nodes[2])).text).includes('<vault-attachments>'), 'user-typed block survives preview');
        const navigating = host.session.treeNavigate('a1', { summarize: true });
        await host.serviceTree();
        const navigated = (0, test_types_js_1.record)(await navigating);
        assert.equal(navigated.leafId, 'a1');
        const branching = host.session.branchTree('u1');
        await host.serviceTree();
        const branched = (0, test_types_js_1.record)(await branching);
        assert.equal(branched.leafId, 'u1');
        assert.equal(branched.editorText, 'first prompt', 'bridge strips real <vault-attachments> from editorText');
        assert.deepEqual(readOperations(host), [
            { operation: 'navigate', targetId: 'a1', summarize: true, insideCommand: true, trigger: 'shortcut' },
            { operation: 'branch', entryId: 'u1', insideCommand: true, trigger: 'shortcut' },
        ]);
        assert.equal(host.entry.treeServiceShortcut, 'ctrl+alt+shift+f12', 'the registry advertises the chord pi-dish presses instead of typing the command');
        const commands = (0, test_types_js_1.record)(await host.session.getCommands());
        assert.equal((0, test_types_js_1.records)(commands.commands).some(command => (0, test_types_js_1.record)(command).name === 'dish-tree-service'), false, 'the internal service command is not advertised to pi-dish clients');
    }
    finally {
        await host.stop();
    }
});
test('OMP tree preserves branch topology and its display dialect', { skip: !bunAvailable }, async () => {
    const host = await startHost('projection');
    try {
        const tree = (0, test_types_js_1.record)(await host.session.readTree());
        const nodes = (0, test_types_js_1.records)(tree.nodes);
        assert.deepEqual(nodes.map(node => [node.id, node.depth, node.childCount]), [
            ['u1', 0, 1], ['a1', 0, 2], ['u2', 1, 0], ['m1', 1, 2], ['c1', 2, 0], ['b1', 2, 0],
        ]);
        assert.deepEqual(tree.activePathIds, ['b1', 'm1', 'a1', 'u1']);
        assert.equal(nodes[0]?.text, 'firstprompt');
        assert.equal(nodes[0]?.label, '');
        assert.equal(nodes[1]?.text, 'helloworld');
        assert.equal(nodes[1]?.model, 'fixture-model');
        assert.equal(nodes[1]?.stopReason, 'toolUse');
        assert.equal(nodes[1]?.errorMessage, 'fixture error');
        assert.deepEqual(nodes[1]?.toolCalls, [{ id: 'call', name: 'bash', args: 'x'.repeat(60) }]);
        assert.equal(nodes[2]?.toolName, 'bash');
        assert.equal(nodes[2]?.toolCallId, 'call');
        assert.equal(nodes[2]?.isError, true);
        assert.equal(nodes[3]?.modelId, 'variant');
        assert.equal(nodes[3]?.provider, 'provider');
        assert.equal(nodes[4]?.tokensBefore, 123);
        assert.equal(nodes[5]?.summary, 'summary '.repeat(30).slice(0, 120));
        assert.equal(nodes[5]?.isLeaf, true);
    }
    finally {
        await host.stop();
    }
});
test('OMP tree stops repeated ancestry and rejects malformed host nodes', { skip: !bunAvailable }, async () => {
    const cyclic = await startHost('parent-cycle');
    try {
        const tree = (0, test_types_js_1.record)(await cyclic.session.readTree());
        assert.deepEqual(tree.activePathIds, ['u2', 'a1', 'u1']);
        assert.deepEqual(tree.nodes, []);
    }
    finally {
        await cyclic.stop();
    }
    const invalid = await startHost('invalid-node');
    try {
        await assert.rejects(invalid.session.readTree(), /invalid tree node/);
    }
    finally {
        await invalid.stop();
    }
});
test('OMP bridge maps command-context acquisition and operation timeouts to distinct errors', { skip: !bunAvailable }, async (t) => {
    await t.test('acquisition timeout', async () => {
        const host = await startHost('acquisition-timeout');
        try {
            await assert.rejects(host.session.treeNavigate('a1'), /tree navigation command context acquisition timed out after 100ms/);
        }
        finally {
            await host.stop();
        }
    });
    await t.test('operation timeout', async () => {
        const host = await startHost('operation-timeout');
        try {
            const operation = host.session.treeNavigate('a1');
            await host.serviceTree();
            await assert.rejects(operation, /tree navigation timed out after 100ms/);
            assert.deepEqual(readOperations(host), [
                { operation: 'navigate', targetId: 'a1', summarize: false, insideCommand: true, trigger: 'shortcut' },
            ]);
        }
        finally {
            await host.stop();
        }
    });
});
test('OMP bridge maps cancelled tree operations to precise errors', { skip: !bunAvailable }, async (t) => {
    await t.test('navigate cancellation', async () => {
        const host = await startHost('cancel-navigate');
        try {
            const operation = host.session.treeNavigate('a1');
            await host.serviceTree();
            await assert.rejects(operation, /tree navigation cancelled by Fake Oh My Pi/);
        }
        finally {
            await host.stop();
        }
    });
    await t.test('branch cancellation', async () => {
        const host = await startHost('cancel-branch');
        try {
            const operation = host.session.branchTree('u1');
            await host.serviceTree();
            await assert.rejects(operation, /tree branch cancelled by Fake Oh My Pi/);
        }
        finally {
            await host.stop();
        }
    });
});
test('OMP bridge capability-gates missing read and command-context APIs', { skip: !bunAvailable }, async (t) => {
    await t.test('missing ReadonlySessionManager API degrades before registration', async () => {
        const host = await startHost('missing-tree-api');
        try {
            const capabilities = (0, test_types_js_1.record)(host.entry.capabilities);
            assert.equal(capabilities.treeRead, false);
            assert.equal(capabilities.treeNavigation, false);
            await assert.rejects(host.session.readTree(), /does not advertise treeRead/);
        }
        finally {
            await host.stop();
        }
    });
    await t.test('missing command-context method fails closed after discovery', async () => {
        const host = await startHost('missing-command-api');
        try {
            const operation = host.session.treeNavigate('a1');
            await host.serviceTree();
            await assert.rejects(operation, /does not expose navigateTree/);
            const updated = await waitForValue(() => {
                const entry = JSON.parse(fs.readFileSync(host.registryPath, 'utf8'));
                return entry.capabilities.treeNavigation === false && entry;
            }, 'treeNavigation capability downgrade');
            assert.equal(updated.capabilities.treeRead, true);
        }
        finally {
            await host.stop();
        }
    });
});
// A host without extension shortcuts (or a bridge predating them) advertises
// no chord, and pi-dish falls back to typing the service command.
test('OMP bridge without shortcut support keeps the typed service command', { skip: !bunAvailable }, async () => {
    const host = await startHost('no-shortcut');
    try {
        assert.equal(host.entry.treeServiceShortcut, null);
        const operation = host.session.treeNavigate('a1');
        await host.serviceTreeByCommand();
        assert.equal((0, test_types_js_1.record)(await operation).leafId, 'a1');
        assert.deepEqual(readOperations(host), [
            { operation: 'navigate', targetId: 'a1', summarize: false, insideCommand: true, trigger: 'command' },
        ]);
    }
    finally {
        await host.stop();
    }
});
