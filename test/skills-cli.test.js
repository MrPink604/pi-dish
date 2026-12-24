// Generated test/tool from test/skills-cli.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * End-to-end tests for the pi-dish-sessions CLI against a real server: HOME
 * points at fixture session JSONL before server.js loads, and the CLI runs as
 * the child process an agent invokes, so exit codes and stderr are covered.
 */
const test = require("node:test");
const test_types_js_1 = require("./test-types.js");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const node_child_process_1 = require("node:child_process");
const node_util_1 = require("node:util");
const execFileAsync = (0, node_util_1.promisify)(node_child_process_1.execFile);
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-skills-cli-'));
process.env.HOME = tmpHome;
process.env.PORT = '0';
// Keep a tmux session enclosing `npm test` out of the runtime probes.
process.env.TMUX_TMPDIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-skills-cli-tmux-'));
const CLI = path.join(__dirname, '..', 'skills', 'pi-dish-sessions', 'scripts', 'pi-dish-sessions.js');
const UNIQUE_ID = '2026-08-24T09-00-00-uniq0001';
const AMBIGUOUS_A = '2026-08-25T09-00-00-ambi0001';
const AMBIGUOUS_B = '2026-08-25T09-00-00-ambi0002';
const AMBIGUOUS_PREFIX = '2026-08-25T09';
const sessionDir = path.join(tmpHome, '.pi', 'agent', 'sessions', '--home-user-skillproj--');
fs.mkdirSync(sessionDir, { recursive: true });
function writeSession(id, entries) {
    fs.writeFileSync(path.join(sessionDir, `${id}.jsonl`), entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
}
writeSession(UNIQUE_ID, [
    { type: 'session', cwd: '/home/user/skillproj', timestamp: '2026-08-24T09:00:00.000Z' },
    { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'investigate the zarquon index stall' }], timestamp: '2026-08-24T09:00:01.000Z' } },
    { type: 'message', message: { role: 'assistant', content: [
                { type: 'thinking', thinking: 'secret deliberation about zarquon' },
                { type: 'text', text: 'The stall is a torn tail in the append buffer.' },
                { type: 'toolCall', id: 'tc1', name: 'bash', arguments: { command: 'tail -n 3 index.ndjson' } },
            ], timestamp: '2026-08-24T09:00:02.000Z' } },
    { type: 'message', message: { role: 'toolResult', toolName: 'bash', content: [{ type: 'text', text: 'ndjson line one\nndjson line two' }], timestamp: '2026-08-24T09:00:03.000Z' } },
]);
for (const id of [AMBIGUOUS_A, AMBIGUOUS_B]) {
    writeSession(id, [
        { type: 'session', cwd: '/home/user/skillproj', timestamp: '2026-08-25T09:00:00.000Z' },
        { type: 'message', message: { role: 'user', content: [{ type: 'text', text: `shared prefix fixture ${id}` }], timestamp: '2026-08-25T09:00:01.000Z' } },
    ]);
}
const SHARED_UUID = '01a070d2-43fb-7360-aaba-a4ddf8d1deb0';
const REFERENCE_FIXTURES = [
    ['pi', 'route-hit', 'Pi alias owner'],
    ['omp', 'route-hit', 'OMP alias collision'],
    ['omp', `2026-09-05T09-07-03-291Z_${SHARED_UUID}`, 'Shared UUID morning'],
    ['omp', `2026-09-06T09-07-03-291Z_${SHARED_UUID}`, 'Shared UUID next day'],
    ['omp', '2026-09-07T09-07-03-291Z_01a07264-131e-74a7-979a-1e763bf12b97', 'Ordinary UUID'],
];
for (const [harness, id, name] of REFERENCE_FIXTURES) {
    const dir = path.join(tmpHome, `.${harness}`, 'agent', 'sessions', 'references');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.jsonl`), [
        { type: 'session', version: 3, id, cwd: '/home/user/skillproj', timestamp: '2026-09-07T09:07:03.291Z' },
        { type: 'session_info', name },
        { type: 'message', message: { role: 'user', content: [{ type: 'text', text: name }] } },
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
}
const server = require('../server.js');
let base = '';
test.before(async () => {
    if (!server.listening)
        await new Promise(resolve => server.once('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string')
        throw new Error('Test server lacks TCP address');
    base = `http://127.0.0.1:${address.port}`;
    await settleIndex();
});
test.after(() => {
    server.close();
    fs.rmSync(tmpHome, { recursive: true, force: true });
});
function cliEnv() {
    const env = { ...process.env, HOME: tmpHome, PI_DISH_URL: base };
    delete env.PI_DISH_TOKEN;
    delete env.PI_DISH_SESSION_ID;
    return env;
}
function run(args) {
    return execFileAsync(process.execPath, [CLI, ...args], { env: cliEnv() });
}
// The index builds in the background; a first request can legitimately serve a
// partial list. Retry until the fixtures are all indexed rather than sleeping.
async function settleIndex() {
    for (let i = 0; i < 100; i++) {
        const res = await fetch(`${base}/api/sessions`);
        const body = (0, test_types_js_1.record)(await res.json());
        const previous = Array.isArray(body.previous) ? body.previous : [];
        if (!body.indexing && previous.length >= 3 + REFERENCE_FIXTURES.length)
            return;
    }
    throw new Error('fixture sessions never finished indexing');
}
test('resolve expands a unique prefix to the full id', async () => {
    const { stdout } = await run(['resolve', '2026-08-24']);
    const lines = stdout.trim().split('\n');
    assert.equal(lines[0], UNIQUE_ID, 'the full id is the first line, ready to paste');
    assert.match(stdout, /^host: \(self\)$/m);
    assert.match(stdout, /^cwd: \/home\/user\/skillproj$/m);
    assert.match(stdout, /^state: inactive$/m);
    const parsed = (0, test_types_js_1.record)(JSON.parse((await run(['resolve', '2026-08-24', '--json'])).stdout));
    assert.equal(parsed.id, UNIQUE_ID);
    assert.equal(parsed.host, null, 'a local ref carries no proxy segment');
    assert.equal((0, test_types_js_1.record)(parsed.session).cwd, '/home/user/skillproj');
});
test('an exact id and a self/ ref resolve to themselves', async () => {
    assert.equal((await run(['resolve', UNIQUE_ID])).stdout.split('\n')[0], UNIQUE_ID);
    assert.equal((await run(['resolve', `self/${UNIQUE_ID}`])).stdout.split('\n')[0], UNIQUE_ID);
});
test('every host-qualified ref form reaches this host, and unknown ones do not', async () => {
    const identity = (0, test_types_js_1.record)(await (await fetch(`${base}/api/host`)).json());
    const label = String(identity.label), hostId = String(identity.hostId);
    const first = async (ref) => (await run(['resolve', ref])).stdout.split('\n')[0];
    // Label (case-insensitive), full host uuid, uuid prefix, and the
    // hostId:sessionId provenance form all name *this* host.
    assert.equal(await first(`${label}/2026-08-24`), UNIQUE_ID);
    assert.equal(await first(`${label.toUpperCase()}/2026-08-24`), UNIQUE_ID);
    assert.equal(await first(`${hostId}/2026-08-24`), UNIQUE_ID);
    assert.equal(await first(`${hostId.slice(0, 8)}/2026-08-24`), UNIQUE_ID);
    assert.equal(await first(`${hostId}:${UNIQUE_ID}`), UNIQUE_ID);
    assert.equal((0, test_types_js_1.record)(JSON.parse((await run(['resolve', `${label}/2026-08-24`, '--json'])).stdout)).host, null, 'this host resolves to local, never to a proxy segment');
    // The provenance form carries a whole id by construction; prefix matching
    // there would silently retarget a stale reference.
    await assert.rejects(run(['resolve', `${hostId}:2026-08-24`]), (error) => {
        assert.match((0, test_types_js_1.errorMessage)(error), /Session not found/);
        return true;
    });
    await assert.rejects(run(['resolve', 'nosuchhost/2026-08-24']), (error) => {
        const message = (0, test_types_js_1.errorMessage)(error);
        assert.match(message, /unknown host "nosuchhost"/);
        assert.match(message, /run 'hosts' to list the fleet/);
        return true;
    });
    // A ref that names a host and a --host flag that names another is a
    // contradiction, not a precedence puzzle.
    await assert.rejects(run(['resolve', `self/${UNIQUE_ID}`, '--host', 'elsewhere']), (error) => {
        assert.match((0, test_types_js_1.errorMessage)(error), /names host "self" but --host elsewhere was also given/);
        return true;
    });
});
test('an ambiguous prefix fails with the candidates listed', async () => {
    await assert.rejects(run(['resolve', AMBIGUOUS_PREFIX]), (error) => {
        const detail = (0, test_types_js_1.record)(error);
        assert.equal(detail.code, 1, 'a ref that cannot be resolved is an error, not an empty result');
        const message = (0, test_types_js_1.errorMessage)(error);
        assert.match(message, /ambiguous session id prefix/);
        assert.ok(message.includes(AMBIGUOUS_A), 'both candidates are named');
        assert.ok(message.includes(AMBIGUOUS_B));
        return true;
    });
});
test('printed references preserve admitted Pi/OMP identity and avoid shared UUID ambiguity', async () => {
    const listed = (await run(['list'])).stdout.split('\n').map(line => line.split('\t'));
    const client = require('../skills/lib/pi-dish-client.js');
    for (const [harness, native, name] of REFERENCE_FIXTURES) {
        const id = harness === 'pi' ? native : '~sk1_' + Buffer.from(JSON.stringify([harness, native])).toString('base64url');
        const row = listed.find(columns => columns[2] === name);
        assert.ok(row, `missing discovered fixture ${name}`);
        const printedRef = (0, test_types_js_1.present)(row[0]);
        assert.equal((0, test_types_js_1.record)(JSON.parse((await run(['resolve', printedRef, '--json'])).stdout)).id, id, name);
        assert.equal((0, test_types_js_1.record)(await client.resolveSessionClientSide(base, null, printedRef)).id, id, name);
        const reply = (0, test_types_js_1.record)(await (await fetch(`${base}/api/sessions/resolve?id=${encodeURIComponent(id)}`)).json());
        const roundTrip = (0, test_types_js_1.record)(await (await fetch(`${base}/api/sessions/resolve?id=${encodeURIComponent(String(reply.ref))}`)).json());
        assert.equal((0, test_types_js_1.record)(roundTrip.session).id, id, name);
        if (name === 'Ordinary UUID')
            assert.equal(printedRef, '01a07264');
    }
    const ambiguous = await fetch(`${base}/api/sessions/resolve?id=${SHARED_UUID}`);
    assert.equal(ambiguous.status, 409);
    const ambiguousBody = (0, test_types_js_1.record)(await ambiguous.json());
    assert.deepEqual((0, test_types_js_1.records)(ambiguousBody.matches).map(row => row.name).sort(), ['Shared UUID morning', 'Shared UUID next day']);
    await assert.rejects(run(['resolve', SHARED_UUID]), (error) => (0, test_types_js_1.record)(error).code === 1 && /ambiguous/.test((0, test_types_js_1.errorMessage)(error)));
});
test('a prefix shorter than the minimum is rejected', async () => {
    await assert.rejects(run(['resolve', '20']), (error) => {
        assert.match((0, test_types_js_1.errorMessage)(error), /at least 4 characters/);
        return true;
    });
});
test('read renders a transcript from a prefix ref', async () => {
    const { stdout } = await run(['read', '2026-08-24']);
    // Banner
    assert.match(stdout, /^# .+ \(2026-08-24T0\)/m);
    assert.ok(stdout.includes(`- id: ${UNIQUE_ID}`));
    assert.match(stdout, /- cwd: \/home\/user\/skillproj/);
    assert.match(stdout, /- state: inactive/);
    // Prose verbatim, both sides of the conversation
    assert.ok(stdout.includes('investigate the zarquon index stall'));
    assert.ok(stdout.includes('The stall is a torn tail in the append buffer.'));
    // Tool call one-liner, tool result body
    assert.match(stdout, /⚙ bash: command=tail -n 3 index\.ndjson/);
    assert.ok(stdout.includes('ndjson line one'));
    // Thinking is off by default and on with the flag.
    assert.equal(stdout.includes('secret deliberation about zarquon'), false);
    const withThinking = await run(['read', '2026-08-24', '--thinking']);
    assert.ok(withThinking.stdout.includes('secret deliberation about zarquon'));
});
test('read prints the exact invocation that pages further back, and it works', async () => {
    const first = await run(['read', '2026-08-24', '--limit', '2']);
    const hint = (0, test_types_js_1.present)(first.stdout.trim().split('\n').at(-1));
    assert.match(hint, /^— 1 older message\. Page back with: read 2026-08-24 --limit 2 --before 1$/);
    // The banner's session name is derived from the first user turn, so look at
    // the message sections only.
    const body = (out) => out.slice(out.indexOf('\n## '));
    assert.equal(body(first.stdout).includes('investigate the zarquon index stall'), false, 'the oldest turns are off this page');
    // Replaying the printed command verbatim is the contract.
    const command = hint.slice(hint.indexOf('read ')).split(' ');
    const older = await run(command);
    assert.ok(body(older.stdout).includes('investigate the zarquon index stall'));
});
test('show returns the same window as raw JSON', async () => {
    const shown = (0, test_types_js_1.record)(JSON.parse((await run(['show', '2026-08-24', '--limit', '5'])).stdout));
    assert.equal((0, test_types_js_1.record)(shown.session).id, UNIQUE_ID);
    assert.ok((0, test_types_js_1.records)(shown.messages).some(message => (0, test_types_js_1.records)(message.content).some(block => block.text === 'investigate the zarquon index stall')));
});
test('search finds the fixture session by a term from its transcript', async () => {
    const { stdout } = await run(['search', 'zarquon']);
    assert.ok(stdout.includes(UNIQUE_ID), stdout);
    assert.match(stdout, /\tinactive\t/);
    const parsed = (0, test_types_js_1.record)(JSON.parse((await run(['search', 'zarquon', '--json'])).stdout));
    assert.ok((0, test_types_js_1.records)(parsed.results).some(result => result.id === UNIQUE_ID));
});
test('search rejects --all-hosts together with --host', async () => {
    await assert.rejects(run(['search', 'zarquon', '--all-hosts', '--host', 'nope']), (error) => {
        assert.match((0, test_types_js_1.errorMessage)(error), /mutually exclusive/);
        return true;
    });
});
test('search --all-hosts works on a fleet of one', async () => {
    const { stdout } = await run(['search', 'zarquon', '--all-hosts']);
    assert.match(stdout, new RegExp(`^\\(self\\)\t${UNIQUE_ID}`, 'm'), 'rows are prefixed with their host');
    const parsed = (0, test_types_js_1.record)(JSON.parse((await run(['search', 'zarquon', '--all-hosts', '--json'])).stdout));
    assert.equal((0, test_types_js_1.record)((0, test_types_js_1.record)(parsed.hosts)['(self)']).status, 'ok');
    assert.ok((0, test_types_js_1.records)(parsed.results).some(result => result.id === UNIQUE_ID && result.host === '(self)'));
});
test('load reports this host\'s sessions, CPU, memory and disk', async () => {
    const { stdout } = await run(['load']);
    assert.match(stdout, /^\(self\)\t\d+ live, \d+ working\tcpu (\d+%|\?) load [\d.?]+\/\d+\tmem \d+% of [\d.]+G\tdisk (\d+% of [\d.]+G|\?)(\tgpu [^\t\n]+)?(\towner (busy|idle)[^\t\n]*)?\n$/);
    const parsed = (0, test_types_js_1.record)(JSON.parse((await run(['load', '--json'])).stdout));
    assert.equal(typeof parsed.sampledAt, 'string');
    assert.equal(typeof parsed.uptimeSec, 'number');
    assert.ok(typeof (0, test_types_js_1.record)(parsed.cpu).cores === 'number' && Number((0, test_types_js_1.record)(parsed.cpu).cores) > 0);
    assert.ok(Number((0, test_types_js_1.record)(parsed.memory).totalBytes) > 0);
    assert.equal(typeof (0, test_types_js_1.record)(parsed.sessions).live, 'number');
    assert.equal(typeof (0, test_types_js_1.record)(parsed.activity).known, 'boolean');
});
test('load --all-hosts works on a fleet of one and rejects --host', async () => {
    const { stdout } = await run(['load', '--all-hosts']);
    assert.match(stdout, /^\(self\)\t\d+ live, \d+ working\tcpu /m);
    const parsed = (0, test_types_js_1.record)(JSON.parse((await run(['load', '--all-hosts', '--json'])).stdout));
    const self = (0, test_types_js_1.record)((0, test_types_js_1.record)(parsed.hosts)['(self)']);
    assert.equal(self.status, 'ok');
    assert.equal(typeof (0, test_types_js_1.record)(self.sessions).live, 'number');
    assert.ok(Number((0, test_types_js_1.record)(self.memory).totalBytes) > 0);
    await assert.rejects(run(['load', '--all-hosts', '--host', 'nope']), (error) => {
        assert.match((0, test_types_js_1.errorMessage)(error), /mutually exclusive/);
        return true;
    });
});
test('hosts lists the hostHealth capability', async () => {
    const { stdout } = await run(['hosts']);
    assert.match(stdout, /hostHealth/);
});
test('docs lists the topics this server actually ships', async () => {
    const { stdout } = await run(['docs']);
    for (const topic of ['refs', 'sessions', 'search', 'fleet', 'routines']) {
        assert.match(stdout, new RegExp(`^${topic} — `, 'm'), `${topic} is listed`);
    }
    const parsed = (0, test_types_js_1.record)(JSON.parse((await run(['docs', '--json'])).stdout));
    assert.deepEqual((0, test_types_js_1.records)(parsed.topics).map(topic => topic.name).sort(), ['fleet', 'refs', 'routines', 'search', 'sessions']);
});
test('docs <topic> prints the raw markdown', async () => {
    const { stdout } = await run(['docs', 'refs']);
    assert.match(stdout, /^# Session refs/m);
    assert.ok(stdout.includes('hostId'), 'the ref grammar itself is in the doc');
});
test('an unknown docs topic names the ones that exist', async () => {
    await assert.rejects(run(['docs', 'nosuchtopic']), (error) => {
        const message = (0, test_types_js_1.errorMessage)(error);
        assert.match(message, /unknown docs topic "nosuchtopic"/);
        assert.match(message, /available: .*refs/);
        return true;
    });
});
test('global help explains refs, lists commands and points at docs', async () => {
    for (const argv of [['--help'], ['-h'], ['help']]) {
        const { stdout } = await run(argv);
        assert.match(stdout, /Usage: pi-dish-sessions <command>/);
        assert.match(stdout, /Session refs/);
        assert.match(stdout, /host-qualified/);
        assert.match(stdout, /<hostId>:<sessionId>/);
        assert.match(stdout, /^\s+read\s+/m);
        assert.match(stdout, /^\s+search\s+/m);
        assert.match(stdout, /--host NAME/);
        assert.match(stdout, /docs.*refs, search grammar, fleet, session control/);
    }
});
test('per-command help carries usage, flags and a worked example', async () => {
    for (const argv of [['help', 'read'], ['read', '--help']]) {
        const { stdout } = await run(argv);
        assert.match(stdout, /Usage: read <ref>/);
        assert.match(stdout, /--thinking/);
        assert.match(stdout, /--before INDEX/);
        assert.match(stdout, /Example:/);
    }
    // Aliases resolve to the command they alias.
    assert.match((await run(['help', 'abort'])).stdout, /Usage: interrupt <ref>/);
});
test('an unknown command errors and points at the command list', async () => {
    await assert.rejects(run(['frobnicate']), (error) => {
        const detail = (0, test_types_js_1.record)(error), message = (0, test_types_js_1.errorMessage)(error);
        assert.equal(detail.code, 1);
        assert.match(message, /unknown command: frobnicate/);
        assert.match(message, /--help/);
        return true;
    });
    await assert.rejects(run(['help', 'frobnicate']), (error) => {
        assert.match((0, test_types_js_1.errorMessage)(error), /unknown command: frobnicate/);
        return true;
    });
});
test('flags before the command parse the same as flags after it', async () => {
    const same = async (before, after) => assert.equal((await run(before)).stdout, (await run(after)).stdout, before.join(' '));
    await same(['--url', base, 'hosts'], ['hosts', '--url', base]);
    await same(['--json', '--url', base, 'hosts'], ['hosts', '--json']);
    await same(['--limit', '2', 'read', '2026-08-24'], ['read', '2026-08-24', '--limit', '2']);
    await same(['--help', 'read'], ['read', '--help']);
    // A flag's value is never the command, even when it names one.
    await same(['--session', 'hosts', 'session'], ['session', '--session', 'hosts']);
    assert.equal((await run(['--session', 'hosts', 'session'])).stdout, 'hosts\n');
});
test('no command still lists, with or without flags', async () => {
    const listed = (await run(['list'])).stdout;
    assert.equal((await run([])).stdout, listed);
    assert.equal((await run(['--url', base])).stdout, listed);
    assert.equal((await run(['--session', 'hosts'])).stdout, listed);
});
test('an unknown command or option never falls back to list', async () => {
    const cases = [
        [['--url', base, 'frobnicate'], /unknown command: frobnicate/],
        [['--json', 'frobnicate', '--help'], /unknown command: frobnicate/],
        [[''], /unknown command: /],
        [['--frobnicate', 'hosts'], /unknown option: --frobnicate/],
        [['--frobnicate'], /unknown option: --frobnicate/],
        [['--url'], /--url needs a value/],
    ];
    for (const [argv, expected] of cases) {
        await assert.rejects(run(argv), (error) => {
            const detail = (0, test_types_js_1.record)(error);
            assert.equal(detail.code, 1, argv.join(' '));
            assert.equal(detail.stdout, '', argv.join(' '));
            assert.match(String(detail.stderr), expected);
            return true;
        });
    }
});
test('a ref for a session that does not exist is a plain not-found', async () => {
    await assert.rejects(run(['read', 'zzzz-no-such-session']), (error) => {
        const message = (0, test_types_js_1.errorMessage)(error);
        assert.match(message, /Session not found|not found/i);
        assert.equal(/unknown host/.test(message), false);
        return true;
    });
});
test('host answers "is pi-dish up" with GET /api/host, and names the URL when nothing answers', async () => {
    const rest = (0, test_types_js_1.record)(await (await fetch(`${base}/api/host`)).json());
    assert.deepEqual(JSON.parse((await run(['host', '--json'])).stdout), rest);
    const { stdout } = await run(['host']);
    const capabilities = (0, test_types_js_1.record)(rest.capabilities);
    assert.equal(stdout, [
        `up: ${base}`, `hostId: ${rest.hostId}`, `label: ${rest.label}`, `version: ${rest.version}`,
        `capabilities: ${Object.keys(capabilities).filter(key => capabilities[key]).join(',')}`,
    ].join('\n') + '\n');
    await assert.rejects(run(['host', '--url', 'http://127.0.0.1:9']), (error) => {
        assert.equal((0, test_types_js_1.record)(error).code, 1);
        assert.match((0, test_types_js_1.errorMessage)(error), /no pi-dish answering at http:\/\/127\.0\.0\.1:9 /);
        return true;
    });
});
test('config prints GET /api/config as key lines and as JSON', async () => {
    const rest = (0, test_types_js_1.record)(await (await fetch(`${base}/api/config`)).json());
    assert.deepEqual(JSON.parse((await run(['config', '--json'])).stdout), rest);
    assert.equal((await run(['config'])).stdout, Object.entries(rest).map(([key, value]) => `${key}: ${JSON.stringify(value)}\n`).join(''));
});
test('usage summarizes GET /api/usage-summary and --json is the route payload', async () => {
    const rest = await (await fetch(`${base}/api/usage-summary?days=7&sort=tokens`)).json();
    assert.deepEqual(JSON.parse((await run(['usage', '--days', '7', '--sort', 'tokens', '--json'])).stdout), rest);
    const { stdout } = await run(['usage', '--days', '7', '--sort', 'tokens']);
    assert.match(stdout, /^usage last 7d, ranked by tokens$/m);
    assert.match(stdout, /^total\t\$\d+\.\d\d\t\d+(\.\d[kMB])? calls\tin /m);
    assert.match(stdout, /^spend\ttoday \$\d+\.\d\d\t7d \$/m);
    await assert.rejects(run(['usage', '--days', '3']), (error) => /days must be 1, 7, 30, or all/.test((0, test_types_js_1.errorMessage)(error)));
});
test('share publishes a session link idempotently, matching the share route', async () => {
    // The usage summary above refreshes pricing, which re-indexes in the background.
    await settleIndex();
    const shared = await run(['share', '2026-08-24']);
    const rest = (0, test_types_js_1.record)(await (await fetch(`${base}/api/sessions/${encodeURIComponent(UNIQUE_ID)}/share`)).json());
    assert.match(String(rest.path), /^\/share\/[\w-]+$/);
    assert.equal(shared.stdout, `${rest.url || rest.path}\n`);
    assert.deepEqual(JSON.parse((await run(['share', '2026-08-24', '--json'])).stdout), rest, 'a second share answers the same link');
});
test('every new verb has a help entry', async () => {
    for (const verb of ['host', 'config', 'usage', 'models', 'share']) {
        assert.match((await run(['help', verb])).stdout, new RegExp(`^Usage: ${verb}\\b`, 'm'), verb);
        assert.match((await run(['--help'])).stdout, new RegExp(`^\\s+${verb}\\s+`, 'm'), verb);
    }
});
