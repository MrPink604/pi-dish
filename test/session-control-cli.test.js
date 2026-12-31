// Generated test/tool from test/session-control-cli.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const test = require("node:test");
const test_types_js_1 = require("./test-types.js");
const assert = require("node:assert");
const http = require("node:http");
const path = require("node:path");
const node_util_1 = require("node:util");
const node_child_process_1 = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const { encodeSessionKey } = require('../lib/session-key');
const listenServer = (server) => new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        if (!address || typeof address === 'string')
            return reject(new Error('Mock server lacks TCP address'));
        resolve(`http://127.0.0.1:${address.port}`);
    });
});
const execFileAsync = (0, node_util_1.promisify)(node_child_process_1.execFile);
const cli = path.join(__dirname, '..', 'skills', 'pi-dish-sessions', 'scripts', 'pi-dish-sessions.js');
function mockServer({ renameError } = {}) {
    const requests = [];
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', (chunk) => chunks.push(chunk));
        req.on('end', () => {
            let body = null;
            try {
                body = (0, test_types_js_1.record)(JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'));
            }
            catch { }
            requests.push({ method: req.method, url: req.url, body, source: req.headers['x-pi-dish-session-id'] });
            res.setHeader('Content-Type', 'application/json');
            if (req.method === 'POST' && req.url === '/api/sessions/new') {
                res.statusCode = 202;
                res.end(JSON.stringify({ pending: true, spawnId: 'spawn-1' }));
                return;
            }
            if (req.method === 'GET' && req.url === '/api/session-spawns/spawn-1') {
                res.end(JSON.stringify({ status: 'ready', sessionId: 'peer-1' }));
                return;
            }
            if (req.method === 'GET' && req.url === '/api/harnesses') {
                res.end(JSON.stringify({ harnesses: [
                        { id: 'pi', label: 'Pi', available: true },
                        { id: 'omp', label: 'Oh My Pi', available: true },
                        { id: 'prime', label: 'Prime', available: false },
                    ] }));
                return;
            }
            if (req.method === 'GET' && (req.url === '/api/sessions' || req.url === '/api/sessions?active=1')) {
                res.end(JSON.stringify({ active: [{ id: 'peer-1', isActive: true, name: 'Peer', cwd: '/work' }], previous: [] }));
                return;
            }
            if (req.method === 'GET' && req.url === '/api/sessions/peer-1/related') {
                res.end(JSON.stringify({ relations: [{ kind: 'startedFrom', source: 'pi-dish-launch', session: { id: 'source-1', name: 'Source' } }] }));
                return;
            }
            if (req.method === 'GET' && req.url === '/api/sessions/peer-1/messages?limit=5') {
                res.end(JSON.stringify({ messages: [{ role: 'assistant', content: [{ type: 'text', text: 'done' }] }] }));
                return;
            }
            const url = req.url ?? '';
            if (renameError && req.method === 'POST' && url === '/api/sessions/peer-1/rename') {
                res.statusCode = 409;
                res.end(JSON.stringify({ error: renameError }));
                return;
            }
            if (req.method === 'POST' && /^\/api\/sessions\/peer-1\/(rename|prompt|steer|follow-up|abort|resume|close)$/.test(url)) {
                res.end(JSON.stringify({ success: true }));
                return;
            }
            if (req.method === 'GET' && url.startsWith('/api/search?')) {
                res.end(JSON.stringify({
                    results: [
                        { id: 'hit-1', isActive: false, name: 'Torn tail fix', cwd: '/work/api',
                            lastActivity: '2026-08-01T10:00:00.000Z', matchCount: 3,
                            snippets: ['skip the torn tail\non load', 'reindex after the torn tail'] },
                        { id: 'hit-2', isActive: true, name: 'Follow-up', cwd: '/work/api',
                            lastActivity: '2026-08-10T09:00:00.000Z', matchCount: 0, snippets: [] },
                    ],
                    total: 25, indexing: true,
                }));
                return;
            }
            res.statusCode = 404;
            res.end(JSON.stringify({ error: 'not found' }));
        });
    });
    return { server, requests };
}
// A fixed caller host: provenance is fleet-qualified from ~/.pi/dish/host-id.
const CALLER_HOST_ID = 'cccccccc-3333-4333-8333-cccccccccccc';
const callerHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-session-cli-'));
fs.mkdirSync(path.join(callerHome, '.pi', 'dish'), { recursive: true });
fs.writeFileSync(path.join(callerHome, '.pi', 'dish', 'host-id'), `${CALLER_HOST_ID}\n`);
test.after(() => fs.rmSync(callerHome, { recursive: true, force: true }));
async function run(args, base) {
    return execFileAsync(process.execPath, [cli, ...args, '--url', base], {
        env: { ...process.env, HOME: callerHome, PI_DISH_SESSION_ID: 'source-1' },
    });
}
test('message text with option-like words arrives unaltered', async (t) => {
    const { server, requests } = mockServer();
    const base = await listenServer(server);
    t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
    const cases = [
        [['send', 'peer-1', 'run --url X hosts, then --json  list', '--url', base], 'run --url X hosts, then --json  list'],
        [['--url', base, 'send', 'peer-1', 'list hosts --help'], 'list hosts --help'],
        [['--url', base, 'send', 'peer-1', '--', '--json', 'is', '--', 'broken', '-h'], '--json is -- broken -h'],
        [['--url', base, 'send', '--', 'peer-1', '- one\n- two'], '- one\n- two'],
        [['--url', base, 'send', 'peer-1', '--', '  - indented\n  two  '], '  - indented\n  two  '],
        [['--url', base, 'send', 'peer-1', '--', '\n  leading and trailing\n'], '\n  leading and trailing\n'],
    ];
    for (const [args, message] of cases) {
        requests.length = 0;
        await execFileAsync(process.execPath, [cli, ...args], {
            env: { ...process.env, HOME: callerHome, PI_DISH_SESSION_ID: 'source-1' },
        });
        const sent = requests.filter(request => request.url === '/api/sessions/peer-1/prompt');
        assert.deepEqual(sent.map(request => request.body?.message), [message]);
    }
    await assert.rejects(execFileAsync(process.execPath, [cli, '--url', base, 'send', 'peer-1', '--', '   \n\t  '], {
        env: { ...process.env, HOME: callerHome, PI_DISH_SESSION_ID: 'source-1' },
    }), /send needs message text/);
});
test('peer-session CLI attributes spawn and uses semantic control routes', async (t) => {
    const { server, requests } = mockServer();
    const base = await listenServer(server);
    t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
    const spawned = await run(['spawn', '--cwd', '/work', '--name', 'Peer', '--prompt', 'Investigate', '--json'], base);
    assert.equal((0, test_types_js_1.record)(JSON.parse(spawned.stdout)).sessionId, 'peer-1');
    const create = (0, test_types_js_1.present)(requests.find(request => request.url === '/api/sessions/new')), createBody = (0, test_types_js_1.present)(create.body);
    assert.equal(createBody.requestedBySessionId, `${CALLER_HOST_ID}:source-1`);
    assert.equal(createBody.cwd, '/work');
    assert.equal(createBody.harness, 'pi', 'a bare Pi caller id inherits the Pi harness');
    assert.equal(create.source, `${CALLER_HOST_ID}:source-1`);
    assert.ok(requests.some(request => request.url === '/api/sessions/peer-1/rename'));
    assert.ok(requests.some(request => request.url === '/api/sessions/peer-1/prompt' && request.body?.message === 'Investigate'));
    const controls = [['send', 'prompt'], ['steer', 'steer'], ['follow-up', 'follow-up']];
    for (const [command, route] of controls) {
        await run([command, 'peer-1', 'Then', 'summarize'], base);
        const control = (0, test_types_js_1.present)(requests.find(request => request.url === `/api/sessions/peer-1/${route}` && request.body?.message === 'Then summarize'));
        // The calling session is stamped on send/follow-up so the target's host can
        // hold it; steer interrupts, so it carries no identity and is never held.
        const sender = (0, test_types_js_1.record)(control.body).sender;
        if (command === 'steer')
            assert.equal(sender, undefined, 'steer carries no sender');
        else
            assert.equal((0, test_types_js_1.record)(sender).id, 'source-1', `${command} carries the calling session as sender`);
    }
    for (const command of ['interrupt', 'resume', 'close'])
        await run([command, 'peer-1'], base);
    assert.ok(requests.some(r => r.url === '/api/sessions/peer-1/abort'));
    assert.ok(requests.some(r => r.url === '/api/sessions/peer-1/resume'));
    assert.ok(requests.some(r => r.url === '/api/sessions/peer-1/close'));
    const related = await run(['related', 'peer-1'], base);
    assert.match(related.stdout, /startedFrom\s+source-1\s+Source/);
    const shown = await run(['show', 'peer-1', '--limit', '5'], base);
    const shownBody = (0, test_types_js_1.record)(JSON.parse(shown.stdout)), shownMessages = (0, test_types_js_1.records)(shownBody.messages);
    assert.equal((0, test_types_js_1.record)((0, test_types_js_1.present)((0, test_types_js_1.records)((0, test_types_js_1.present)(shownMessages[0]).content)[0])).text, 'done');
    const listed = await run(['list', '--active'], base);
    assert.match(listed.stdout, /peer-1\s+active\s+Peer/);
    const searched = await run(['search', 'torn', 'tail', 'cwd:/work/api'], base);
    const searchReq = (0, test_types_js_1.present)(requests.find(request => request.url?.startsWith('/api/search?')));
    assert.equal(new URL((0, test_types_js_1.present)(searchReq.url), base).searchParams.get('q'), 'torn tail cwd:/work/api', 'positional terms join into one grammar query');
    assert.match(searched.stdout, /hit-1\tinactive\tTorn tail fix\t\/work\/api\t2026-08-01\t3 matches/);
    assert.match(searched.stdout, /…skip the torn tail on load…/, 'snippets are shown with whitespace flattened');
    assert.match(searched.stdout, /hit-2\tactive\t.*metadata match/);
    assert.match(searched.stdout, /# 23 more results not shown/);
    assert.match(searched.stdout, /index is still building/);
    const searchedJson = await run(['search', 'torn', '--limit', '1', '--json'], base);
    const parsed = (0, test_types_js_1.record)(JSON.parse(searchedJson.stdout)), results = (0, test_types_js_1.records)(parsed.results);
    assert.equal(results.length, 1, '--limit slices JSON results too');
    assert.equal((0, test_types_js_1.present)(results[0]).id, 'hit-1');
    assert.equal(parsed.total, 25);
});
// A peer spawned from an OMP session must be an OMP session: the harness comes
// from the caller's own identity, never the HTTP route's Pi default.
test('peer-session CLI spawns the caller\'s own harness and honours --harness', async (t) => {
    const { server, requests } = mockServer();
    const base = await listenServer(server);
    t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
    const ompCaller = encodeSessionKey('omp', (0, test_types_js_1.nativeId)('omp-native'));
    const asOmp = (args) => execFileAsync(process.execPath, [cli, ...args, '--url', base], {
        env: { ...process.env, PI_DISH_SESSION_ID: ompCaller },
    });
    const spawned = await asOmp(['spawn', '--cwd', '/work', '--json']);
    assert.equal((0, test_types_js_1.record)(JSON.parse(spawned.stdout)).harness, 'omp', 'the spawn result names the harness launched');
    const creates = () => requests.filter(request => request.url === '/api/sessions/new');
    assert.equal((0, test_types_js_1.present)((0, test_types_js_1.present)(creates().at(-1)).body).harness, 'omp');
    await asOmp(['spawn', '--harness', 'pi', '--json']);
    assert.equal((0, test_types_js_1.present)((0, test_types_js_1.present)(creates().at(-1)).body).harness, 'pi', '--harness crosses harnesses deliberately');
    await assert.rejects(() => asOmp(['spawn', '--harness', 'prime']), (error) => {
        assert.match(String((0, test_types_js_1.record)(error).stderr ?? ''), /harness "prime" is not installed.*available: pi, omp/);
        return true;
    }, 'a harness the host lacks fails before launching');
    await assert.rejects(() => asOmp(['spawn', '--harness', 'nope']), (error) => {
        assert.match(String((0, test_types_js_1.record)(error).stderr ?? ''), /unknown harness "nope" \(available: pi, omp\)/);
        return true;
    });
    assert.equal(requests.filter(r => r.url === '/api/sessions/new').length, 2, 'rejected harnesses never reach the spawn route');
});
// An agy session titles itself and refuses a rename. It is already running by
// then, so the spawn must still deliver its prompt and report success: a
// failure here leaves an orphan and invites the caller to spawn a second one.
test('peer-session CLI spawn outlives a refused rename and passes a thinking level', async (t) => {
    const { server, requests } = mockServer({ renameError: 'This session does not support renaming.' });
    const base = await listenServer(server);
    t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
    const spawned = await run(['spawn', '--cwd', '/work', '--name', 'Peer', '--thinking-level', 'high', '--prompt', 'Investigate', '--json'], base);
    const result = (0, test_types_js_1.record)(JSON.parse(spawned.stdout));
    assert.equal(result.sessionId, 'peer-1');
    assert.match(String(result.nameError), /does not support renaming/);
    assert.match(spawned.stderr, /session started but not named \(.*does not support renaming/);
    assert.ok(requests.some(request => request.url === '/api/sessions/peer-1/prompt' && request.body?.message === 'Investigate'), 'the prompt is still delivered');
    assert.equal((0, test_types_js_1.present)((0, test_types_js_1.present)(requests.find(request => request.url === '/api/sessions/new')).body).thinking, 'high');
});
test('peer-session CLI reports the canonical route for an alternative registry entry', async (t) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-session-cli-'));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const registry = path.join(home, '.pi', 'dish', 'sessions');
    fs.mkdirSync(registry, { recursive: true });
    fs.writeFileSync(path.join(registry, 'omp-worker.json'), JSON.stringify({
        protocolVersion: 2,
        wrapper: { harnessId: 'omp' },
        harnessId: 'omp',
        nativeSessionId: 'omp-native',
        sessionId: 'omp-native',
        pid: process.pid,
        cwd: process.cwd(),
        updatedAt: new Date().toISOString(),
    }));
    const env = { ...process.env, HOME: home };
    delete env.PI_DISH_SESSION_ID;
    const result = await execFileAsync(process.execPath, [cli, 'session'], { env });
    assert.equal(result.stdout.trim(), encodeSessionKey('omp', (0, test_types_js_1.nativeId)('omp-native')));
});
test('peer-session CLI attach command lists active tmux entries with --json', async (t) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-session-attach-'));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const registry = path.join(home, '.pi', 'dish', 'sessions');
    const sockets = path.join(home, '.pi', 'dish', 'sockets');
    fs.mkdirSync(registry, { recursive: true });
    fs.mkdirSync(sockets, { recursive: true });
    const sockPath = path.join(sockets, 'test.sock');
    fs.writeFileSync(sockPath, '');
    fs.writeFileSync(path.join(registry, 'pi-test.json'), JSON.stringify({
        sessionId: 'session-xyz',
        pid: process.pid,
        name: 'refactor-auth',
        cwd: '/work/app',
        model: 'anthropic/claude-3-5-sonnet',
        socketPath: sockPath,
        tmux: { socket: '/tmp/tmux-test', pane: '%42' },
        updatedAt: new Date().toISOString(),
    }));
    const env = { ...process.env, HOME: home };
    const res = await execFileAsync(process.execPath, [cli, 'attach', '--json'], { env });
    const entries = (0, test_types_js_1.records)(JSON.parse(res.stdout));
    assert.equal(entries.length, 1);
    assert.equal((0, test_types_js_1.present)(entries[0]).name, 'refactor-auth');
    assert.equal((0, test_types_js_1.present)(entries[0]).socket, '/tmp/tmux-test');
    assert.equal((0, test_types_js_1.present)(entries[0]).pane, '%42');
});
// An OMP route id is ~100 base64 characters whose leading ~30 are shared by
// every OMP session on the host, and a mistyped key still decodes. The CLI
// prints the shortest handle the owning host can resolve; a host too old to
// resolve aliases is handled client-side.
const ALIAS_NATIVE = '2026-09-05T09-07-03-291Z_01a070d2-43fb-7360-aaba-a4ddf8d1deb0';
const ALIAS_ROUTE = encodeSessionKey('omp', (0, test_types_js_1.nativeId)(ALIAS_NATIVE));
function aliasServer({ refAliases }) {
    const requests = [];
    const session = { id: ALIAS_ROUTE, isActive: true, name: 'Orchestrator', cwd: '/work/osbg' };
    const capabilities = { sessions: true, search: true, resolve: true, docs: true };
    if (refAliases)
        capabilities.refAliases = true;
    const server = http.createServer((req, res) => {
        const requestUrl = req.url ?? '';
        requests.push(requestUrl);
        res.setHeader('Content-Type', 'application/json');
        if (requestUrl === '/api/hosts') {
            res.end(JSON.stringify({ hosts: [{ self: true, name: null, label: 'framework', reachable: true, capabilities }] }));
            return;
        }
        if (requestUrl === '/api/sessions' || requestUrl === '/api/sessions?active=1') {
            res.end(JSON.stringify({ active: [session], previous: [] }));
            return;
        }
        if (requestUrl.startsWith('/api/sessions/resolve?')) {
            const ref = new URL(requestUrl, 'http://x').searchParams.get('id') ?? '';
            // The legacy shape: route-id prefixes only, and no `ref` in the reply.
            const hit = refAliases
                ? [ALIAS_ROUTE, ALIAS_NATIVE, '01a070d2-43fb-7360-aaba-a4ddf8d1deb0'].some(a => a.startsWith(ref))
                : ALIAS_ROUTE.startsWith(ref);
            if (!hit) {
                res.statusCode = 404;
                res.end(JSON.stringify({ error: 'Session not found' }));
                return;
            }
            res.end(JSON.stringify(refAliases ? { session, ref: '01a070d2' } : { session }));
            return;
        }
        if (req.method === 'POST' && requestUrl === `/api/sessions/${encodeURIComponent(ALIAS_ROUTE)}/steer`) {
            res.end(JSON.stringify({ success: true }));
            return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'not found' }));
    });
    return { server, requests };
}
async function withAliasServer(t, options) {
    const { server, requests } = aliasServer(options);
    const base = await listenServer(server);
    t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
    return { base, requests };
}
test('peer-session CLI prints short refs and resolves them on a capable host', async (t) => {
    const { base, requests } = await withAliasServer(t, { refAliases: true });
    const listed = await run(['list', '--active'], base);
    assert.match(listed.stdout, /^01a070d2\tactive\tOrchestrator\t\/work\/osbg$/m, 'the row leads with a handle an agent can retype, not the encoded key');
    assert.ok(!listed.stdout.includes(ALIAS_ROUTE), 'the ~100-char route id is not what the CLI hands back');
    const resolved = await run(['resolve', '01a070d2'], base);
    assert.match(resolved.stdout, /^ref: 01a070d2$/m);
    assert.match(resolved.stdout, new RegExp(`^${ALIAS_ROUTE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'), 'the full route id is still shown — it is what the HTTP routes speak');
    // The short ref drives a real control call; the route still gets the full id.
    await run(['steer', '01a070d2', 'Use the new routing'], base);
    assert.ok(requests.includes(`/api/sessions/${encodeURIComponent(ALIAS_ROUTE)}/steer`));
});
test('peer-session CLI resolves a short ref client-side on a host without ref aliases', async (t) => {
    const { base, requests } = await withAliasServer(t, { refAliases: false });
    // The host's resolver 404s the uuid tail, so the CLI resolves it against
    // that host's own session list and carries on with the full route id.
    await run(['steer', '01a070d2', 'Use the new routing'], base);
    assert.ok(requests.includes(`/api/sessions/${encodeURIComponent(ALIAS_ROUTE)}/steer`), 'the control call reaches the session despite the older resolver');
    // Rows on such a host keep printing full ids: a short one would not resolve.
    const listed = await run(['list', '--active'], base);
    assert.match(listed.stdout, new RegExp(`^${ALIAS_ROUTE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\tactive`, 'm'));
    // A genuinely unknown ref is still an error, not a retry loop.
    await assert.rejects(() => run(['resolve', 'ffffffff'], base), (error) => {
        assert.match(String((0, test_types_js_1.record)(error).stderr ?? ''), /Session not found/);
        return true;
    });
});
// `load --all-hosts` fans out through the entry server's /hosts proxy, only to
// reachable hosts advertising hostHealth, and names the ones it skipped.
test('peer-session CLI load reports each capable host and names skipped ones', async (t) => {
    const GB = 1024 ** 3;
    const health = (live, utilization) => ({
        sampledAt: '2026-09-26T00:00:00.000Z', uptimeSec: 60, platform: 'linux', arch: 'x64',
        cpu: { cores: 8, model: 'fixture', utilization, windowMs: 10000, load: [2.5, 2, 1] },
        memory: { totalBytes: 16 * GB, availableBytes: 4 * GB },
        disk: { path: '~', totalBytes: 200 * GB, availableBytes: 50 * GB },
        sessions: { live, working: 1, waiting: 0, subagents: 0, byHarness: {} },
    });
    const requests = [];
    const server = http.createServer((req, res) => {
        requests.push(req.url ?? '');
        res.setHeader('Content-Type', 'application/json');
        if (req.url === '/api/hosts') {
            res.end(JSON.stringify({ hosts: [
                    { self: true, hostId: 'self-id', label: 'self', reachable: true, capabilities: { sessions: true, hostHealth: true } },
                    { name: 'tycho', hostId: 'tycho-id', label: 'tycho', reachable: true, capabilities: { sessions: true, hostHealth: true } },
                    { name: 'oldie', hostId: 'oldie-id', label: 'oldie', reachable: true, capabilities: { sessions: true } },
                    { name: 'down', reachable: false, error: 'refused' },
                    { name: 'broken', hostId: 'broken-id', label: 'broken', reachable: true, capabilities: { hostHealth: true } },
                ] }));
            return;
        }
        if (req.url === '/api/host/health') {
            res.end(JSON.stringify(health(3, 0.25)));
            return;
        }
        if (req.url === '/hosts/tycho/api/host/health') {
            res.end(JSON.stringify(health(5, 0.9)));
            return;
        }
        if (req.url === '/hosts/broken/api/host/health') {
            res.statusCode = 502;
            res.end(JSON.stringify({ error: 'peer unreachable', reason: 'refused' }));
            return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'not found' }));
    });
    const base = await listenServer(server);
    t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
    const single = await run(['load'], base);
    assert.equal(single.stdout, '(self)\t3 live, 1 working\tcpu 25% load 2.50/8\tmem 75% of 16.0G\tdisk 75% of 200G\n');
    const peer = await run(['load', '--host', 'tycho'], base);
    assert.match(peer.stdout, /^tycho\t5 live, 1 working\tcpu 90% load 2\.50\/8\t/);
    await assert.rejects(run(['load', '--host', 'oldie'], base), (error) => {
        assert.match(String((0, test_types_js_1.record)(error).stderr ?? ''), /does not report load/);
        return true;
    });
    assert.ok(!requests.includes('/hosts/oldie/api/host/health'), 'an unadvertised capability is never probed');
    const fleet = await run(['load', '--all-hosts'], base);
    assert.deepEqual(fleet.stdout.trim().split('\n'), [
        '(self)\t3 live, 1 working\tcpu 25% load 2.50/8\tmem 75% of 16.0G\tdisk 75% of 200G',
        'tycho\t5 live, 1 working\tcpu 90% load 2.50/8\tmem 75% of 16.0G\tdisk 75% of 200G',
        '# oldie: does not report load',
        '# down: refused',
        '# broken: peer unreachable',
    ]);
    const parsed = (0, test_types_js_1.record)((0, test_types_js_1.record)(JSON.parse((await run(['load', '--all-hosts', '--json'], base)).stdout)).hosts);
    assert.deepEqual(Object.keys(parsed), ['(self)', 'tycho', 'oldie', 'down', 'broken']);
    assert.equal((0, test_types_js_1.record)(parsed['(self)']).status, 'ok');
    assert.equal((0, test_types_js_1.record)((0, test_types_js_1.record)(parsed.tycho).sessions).live, 5);
    assert.deepEqual(parsed.oldie, { status: 'skipped', error: 'does not report load' });
    assert.deepEqual(parsed.down, { status: 'skipped', error: 'refused' });
    assert.equal((0, test_types_js_1.record)(parsed.broken).status, 'error');
    assert.ok(!requests.includes('/hosts/down/api/host/health'), 'an unreachable host is not dialled');
    const hosts = await run(['hosts'], base);
    assert.match(hosts.stdout, /^\(self\)\treachable\tself\tsessions,hostHealth$/m);
});
test('peer-session CLI load prints GPU and ownerBusy segments when reported and omits them when unknown', async (t) => {
    const GB = 1024 ** 3, MIB = 1024 ** 2;
    const payload = {
        sampledAt: '2026-12-04T00:00:00.000Z', uptimeSec: 60, platform: 'linux', arch: 'x64',
        cpu: { cores: 32, model: 'fixture', utilization: 0.12, windowMs: 10000, load: [2.1, 1.5, 1] },
        memory: { totalBytes: 64 * GB, availableBytes: 32 * GB },
        disk: { path: '~', totalBytes: 1000 * GB, availableBytes: 500 * GB },
        gpus: [{
                name: 'NVIDIA GeForce RTX 5090', utilization: 0.39,
                memory: { totalBytes: 32607 * MIB, availableBytes: (32607 - 7155) * MIB },
                temperatureC: 45, powerWatts: 170.3,
            }],
        activity: { known: true, idleSeconds: 0, fullscreenOrGame: true, reason: 'steam-game' },
        ownerBusy: true,
        sessions: { live: 2, working: 1, waiting: 0, subagents: 0, byHarness: {} },
    };
    const server = http.createServer((req, res) => {
        res.setHeader('Content-Type', 'application/json');
        if (req.url === '/api/host/health') {
            res.end(JSON.stringify(payload));
            return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'not found' }));
    });
    const base = await listenServer(server);
    t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
    const res = await run(['load'], base);
    assert.equal(res.stdout, '(self)\t2 live, 1 working\tcpu 12% load 2.10/32\tmem 50% of 64.0G\tdisk 50% of 1000G\tgpu NVIDIA GeForce RTX 5090 39% 7155/32607MiB 45C 170W\towner busy (idle 0s, steam-game)\n');
});
test('peer-session CLI models lists GET /api/models as lines and as the route JSON', async (t) => {
    const catalog = [
        { id: 'big', provider: 'acme', name: 'Acme Big', selector: 'acme/big', contextWindow: 200000, reasoning: true, thinking: ['low', 'high'], pricing: null, free: false, enabled: true },
        { id: 'tiny', provider: 'acme', name: 'tiny', contextWindow: 0, pricing: { input: 0, output: 0 }, free: true, enabled: false },
    ];
    const urls = [];
    const server = http.createServer((req, res) => {
        urls.push(req.url ?? '');
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(catalog));
    });
    const base = await listenServer(server);
    t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
    assert.deepEqual(JSON.parse((await run(['models', '--json'], base)).stdout), catalog);
    assert.equal(urls.at(-1), '/api/models', 'no harness means the route default');
    const text = await run(['models', '--harness', 'omp', '--cwd', '/work/api'], base);
    assert.equal(urls.at(-1), '/api/models?harness=omp&cwd=%2Fwork%2Fapi');
    assert.equal(text.stdout, 'acme/big\tAcme Big\tctx 200.0k\treasoning\nacme/tiny\ttiny\tctx ?\tfree,disabled\n');
});
// `wait` takes the live state from the resolve route and the newest message
// and its count from the transcript window: a resolve row's messageCount is
// stale for an agy session, so it must not decide anything.
function waitServer() {
    let resolves = 0;
    const urls = [];
    const server = http.createServer((req, res) => {
        const url = req.url ?? '';
        urls.push(url);
        res.setHeader('Content-Type', 'application/json');
        if (url === '/api/hosts') {
            res.end(JSON.stringify({ hosts: [{ self: true, name: null, label: 'self', reachable: true,
                        capabilities: { sessions: true, resolve: true } }] }));
            return;
        }
        if (url.startsWith('/api/sessions/resolve?')) {
            // The first resolve is the ref lookup; the first poll is the second.
            resolves++;
            res.end(JSON.stringify({ session: { id: 'w-1', isActive: true, name: 'Worker', messageCount: 1,
                    turnInProgress: resolves < 3 } }));
            return;
        }
        if (url === '/api/sessions/w-1/messages?limit=1') {
            // The first poll sees only the prompt; by the second the answer is in.
            const done = resolves >= 3;
            res.end(JSON.stringify({ totalMessages: done ? 2 : 1, messages: [done
                        ? { role: 'assistant', content: [{ type: 'thinking', thinking: 'hm' }, { type: 'text', text: 'All green.' }] }
                        : { role: 'user', content: 'Run the suite' }] }));
            return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'not found' }));
    });
    return { server, urls, polls: () => resolves };
}
test('peer-session CLI wait prints the answer once the turn ends', async (t) => {
    const { server, urls, polls } = waitServer();
    const base = await listenServer(server);
    t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
    const waited = await run(['wait', 'w-1', '--since', '0', '--timeout', '20'], base);
    assert.equal(polls(), 3, 'one resolve for the ref, then a working poll and a finished one');
    assert.match(waited.stdout, /^# finished: w-1 · 2 messages\nAll green\.\n$/);
    assert.ok(urls.includes('/api/sessions/w-1/messages?limit=1'));
});
test('peer-session CLI wait exits non-zero when nothing new arrives in time', async (t) => {
    const { server } = waitServer();
    const base = await listenServer(server);
    t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
    await assert.rejects(() => run(['wait', 'w-1', '--since', '2', '--timeout', '1'], base), (error) => {
        assert.match(String((0, test_types_js_1.record)(error).stderr ?? ''), /w-1 was still working after 1s/);
        return true;
    });
});
/** A wait server whose n-th poll sees `steps[n]` (the last one from then on); the first resolve is the ref lookup. */
function stepServer(steps) {
    let resolves = 0;
    const step = () => steps[Math.min(Math.max(resolves - 2, 0), steps.length - 1)];
    const server = http.createServer((req, res) => {
        const url = req.url ?? '';
        res.setHeader('Content-Type', 'application/json');
        if (url === '/api/hosts') {
            res.end(JSON.stringify({ hosts: [{ self: true, name: null, label: 'self', reachable: true, capabilities: { sessions: true, resolve: true } }] }));
            return;
        }
        if (url.startsWith('/api/sessions/resolve?')) {
            resolves++;
            const { busy = false, active = true, ask = false } = step();
            res.end(JSON.stringify({ session: { id: 'w-1', isActive: active, name: 'Worker', turnInProgress: busy, askPending: ask } }));
            return;
        }
        if (url === '/api/sessions/w-1/messages?limit=1') {
            res.end(JSON.stringify({ totalMessages: step().total, messages: [step().message] }));
            return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'not found' }));
    });
    return { server, polls: () => resolves - 1 };
}
const bashResult = { role: 'toolResult', toolCallId: 'c1', toolName: 'bash', content: [{ type: 'text', text: 'ok 42 tests' }] };
const bashCall = { role: 'assistant', stopReason: 'toolUse',
    content: [{ type: 'text', text: 'Now the lint.' }, { type: 'toolCall', id: 'c2', name: 'bash', arguments: { command: 'npm run lint' } }] };
test('peer-session CLI wait keeps polling past an idle-looking step until a turn-ending answer', async (t) => {
    const { server, polls } = stepServer([
        { total: 3, message: bashResult },
        { total: 4, message: bashCall },
        { total: 5, message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'All green.' }] } },
    ]);
    const base = await listenServer(server);
    t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
    const waited = await run(['wait', 'w-1', '--since', '2', '--timeout', '20'], base);
    assert.equal(polls(), 3, 'a tool result and a tool call with prose do not settle it');
    assert.equal(waited.stdout, '# finished: w-1 · 5 messages\nAll green.\n');
});
test('peer-session CLI wait shows a failed turn as such and refuses a stopped session on a tool result', async (t) => {
    const failed = stepServer([{ total: 3, message: { role: 'assistant', stopReason: 'error', content: [], errorMessage: '429 rate limited' } }]);
    const failedBase = await listenServer(failed.server);
    t.after(() => new Promise((resolve, reject) => failed.server.close(error => error ? reject(error) : resolve())));
    const waited = await run(['wait', 'w-1', '--since', '2', '--timeout', '20'], failedBase);
    assert.equal(waited.stdout, '# ended with an error: w-1 · 3 messages\n429 rate limited\n');
    const dead = stepServer([{ active: false, total: 3, message: bashResult }]);
    const deadBase = await listenServer(dead.server);
    t.after(() => new Promise((resolve, reject) => dead.server.close(error => error ? reject(error) : resolve())));
    await assert.rejects(() => run(['wait', 'w-1', '--since', '2', '--timeout', '20'], deadBase), (error) => {
        assert.match(String((0, test_types_js_1.record)(error).stderr ?? ''), /w-1 is not running and has no new answer/);
        return true;
    });
});
test('peer-session CLI wait returns a question the dialog holds while the turn is still busy', async (t) => {
    const question = { role: 'assistant', stopReason: 'toolUse',
        content: [{ type: 'text', text: 'Which branch?' }, { type: 'toolCall', id: 'q', name: 'ask', arguments: {} }] };
    const { server, polls } = stepServer([{ busy: true, total: 3, message: bashResult }, { busy: true, ask: true, total: 4, message: question }]);
    const base = await listenServer(server);
    t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
    const waited = await run(['wait', 'w-1', '--since', '2', '--timeout', '20'], base);
    assert.equal(polls(), 2, 'a busy step waits; the question settles at once');
    assert.equal(waited.stdout, '# waiting for an answer: w-1 · 4 messages\nWhich branch?\n');
});
test('peer-session CLI kb searches and reads the knowledge base on whichever host serves it', async (t) => {
    let hubServes = true;
    const server = http.createServer((req, res) => {
        const url = req.url ?? '';
        res.setHeader('Content-Type', 'application/json');
        if (url === '/api/hosts') {
            res.end(JSON.stringify({ hosts: [
                    { self: true, label: 'self', reachable: true, capabilities: { sessions: true } },
                    { name: 'hub', label: 'hub', reachable: true, capabilities: { sessions: true, knowledge: hubServes } },
                ] }));
            return;
        }
        if (url === '/hosts/hub/api/knowledge/search?q=backups%20aeor') {
            res.end(JSON.stringify({ total: 1, results: [{ path: 'topics/beelink.md', lines: [{ line: 3, text: 'Backups go to aeor.' }] }] }));
            return;
        }
        if (url === '/hosts/hub/api/knowledge/page?page=beelink') {
            res.end(JSON.stringify({ path: 'topics/beelink.md', text: '# Beelink\n\nBackups go to aeor.\n' }));
            return;
        }
        if (url === '/api/knowledge/page') {
            res.statusCode = 503;
            res.end(JSON.stringify({ error: 'The knowledge base is off on this host', off: true }));
            return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'not found' }));
    });
    const base = await listenServer(server);
    t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
    const searched = await run(['kb', 'search', 'backups', 'aeor'], base);
    assert.equal(searched.stdout, '# from hub\ntopics/beelink.md\n  3: Backups go to aeor.\n# Read a page with: kb read <path>\n');
    const read = await run(['kb', 'read', 'beelink'], base);
    assert.equal(read.stdout, '# from hub\n# Beelink\n\nBackups go to aeor.\n');
    hubServes = false;
    await assert.rejects(run(['kb', 'read'], base), (error) => {
        assert.match(String((0, test_types_js_1.record)(error).stderr ?? ''), /knowledge base is off/);
        return true;
    });
    await assert.rejects(run(['kb', 'write', 'x'], base), (error) => {
        assert.match(String((0, test_types_js_1.record)(error).stderr ?? ''), /kb needs 'search <terms…>' or 'read \[page\]'/);
        return true;
    });
});
test('peer-session CLI kb prints revision headers and includes the spawning bot KB when launched by a bot', async (t) => {
    const botId = '0b0c5a1e-0000-4000-8000-000000000001';
    const botRoute = encodeSessionKey('bot', (0, test_types_js_1.nativeId)(botId));
    const hubUuid = '11111111-2222-4333-8444-555555555555';
    const requests = [];
    const server = http.createServer((req, res) => {
        const url = req.url ?? '';
        requests.push(url);
        res.setHeader('Content-Type', 'application/json');
        if (url === '/api/sessions?active=1') {
            res.end(JSON.stringify({
                active: [{ id: 'source-1', isActive: true, name: 'Worker', parentId: `${hubUuid}:${botRoute}` }],
                previous: [],
            }));
            return;
        }
        if (url === '/api/hosts') {
            res.end(JSON.stringify({ hosts: [
                    { self: true, label: 'self', reachable: true, capabilities: { sessions: true, knowledge: true } },
                ] }));
            return;
        }
        if (url.startsWith('/api/knowledge/search?')) {
            res.end(JSON.stringify({
                total: 2,
                results: [
                    { path: 'topics/beelink.md', scope: 'shared', lines: [{ line: 3, text: 'Beelink runs pi-dish.' }] },
                    { path: `bots/${botId}/topics/workflow.md`, scope: 'bot', botId, botName: 'Fleet', lines: [{ line: 3, text: 'Check load first.' }] },
                ],
            }));
            return;
        }
        if (url === `/api/knowledge/page?page=beelink&botId=${botId}`) {
            res.end(JSON.stringify({ path: 'topics/beelink.md', scope: 'shared', revision: 'abcdef012345', text: '# Beelink\n\nHub host.\n' }));
            return;
        }
        if (url === `/api/knowledge/page?page=bot%3Aworkflow&botId=${botId}`) {
            res.end(JSON.stringify({ path: `bots/${botId}/topics/workflow.md`, scope: 'bot', botId, botName: 'Fleet', revision: '9876543210ab', text: '# Workflow\n\nCheck load.\n' }));
            return;
        }
        if (url === '/api/knowledge/page') {
            res.end(JSON.stringify({ path: 'index.md', scope: 'shared', revision: '111111111111', text: '# Knowledge\n\n- [Beelink](topics/beelink.md): Hub host\n' }));
            return;
        }
        if (url === `/api/knowledge/page?scope=bot&botId=${botId}`) {
            res.end(JSON.stringify({ path: `bots/${botId}/index.md`, scope: 'bot', botId, botName: 'Fleet', revision: '222222222222', text: '# Fleet Knowledge\n\n- [Workflow](topics/workflow.md): Fleet checks\n' }));
            return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'not found' }));
    });
    const base = await listenServer(server);
    t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
    const searched = await run(['kb', 'search', 'beelink'], base);
    assert.ok(requests.includes(`/api/knowledge/search?q=beelink&botId=${botId}`), 'passes spawning bot id discovered from cross-host parentId');
    assert.equal(searched.stdout, [
        '[shared] topics/beelink.md',
        '  3: Beelink runs pi-dish.',
        `[bot: Fleet] bots/${botId}/topics/workflow.md`,
        '  3: Check load first.',
        '# Read a page with: kb read <path>',
        '',
    ].join('\n'));
    const readShared = await run(['kb', 'read', 'beelink'], base);
    assert.equal(readShared.stdout, '# topics/beelink.md (revision abcdef012345)\n# Beelink\n\nHub host.\n');
    const readSharedJson = await run(['kb', 'read', 'beelink', '--json'], base);
    assert.equal(JSON.parse(readSharedJson.stdout).revision, 'abcdef012345');
    const readBot = await run(['kb', 'read', 'bot:workflow'], base);
    assert.equal(readBot.stdout, `# [bot: Fleet] bots/${botId}/topics/workflow.md (revision 9876543210ab)\n# Workflow\n\nCheck load.\n`);
    const readIndexes = await run(['kb', 'read'], base);
    assert.equal(readIndexes.stdout, [
        '[shared]',
        '# Knowledge',
        '',
        '- [Beelink](topics/beelink.md): Hub host',
        '',
        '[bot: Fleet]',
        '# Fleet Knowledge',
        '',
        '- [Workflow](topics/workflow.md): Fleet checks',
        '',
    ].join('\n'));
});
test('peer-session CLI list --active excludes closed bridge ancestors returned in previous', async (t) => {
    const server = http.createServer((req, res) => {
        res.setHeader('Content-Type', 'application/json');
        if (req.url === '/api/sessions?active=1' || req.url === '/api/sessions') {
            res.end(JSON.stringify({
                active: [{ id: 'leaf-1', isActive: true, name: 'Active Leaf', cwd: '/work', parentId: 'bridge-1' }],
                children: [{ id: 'child-1', isActive: false, subagentLive: true, name: 'Live Child', cwd: '/work', parentId: 'leaf-1' }],
                previous: [{ id: 'bridge-1', isActive: false, name: 'Closed Bridge', cwd: '/work' }],
            }));
            return;
        }
        if (req.url === '/api/hosts') {
            res.end(JSON.stringify({ hosts: [{ self: true, label: 'self', reachable: true, capabilities: { sessions: true } }] }));
            return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'not found' }));
    });
    const base = await listenServer(server);
    t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
    const activeText = await run(['list', '--active'], base);
    assert.match(activeText.stdout, /Active Leaf/);
    assert.match(activeText.stdout, /Live Child/);
    assert.doesNotMatch(activeText.stdout, /Closed Bridge|bridge-1/);
    const activeJson = (0, test_types_js_1.record)(JSON.parse((await run(['list', '--active', '--json'], base)).stdout));
    assert.deepEqual((0, test_types_js_1.records)(activeJson.active).map(r => r.id), ['leaf-1']);
    assert.deepEqual((0, test_types_js_1.records)(activeJson.children).map(r => r.id), ['child-1']);
    assert.deepEqual((0, test_types_js_1.records)(activeJson.previous), []);
    assert.equal(activeJson.total, 2);
    const fullJson = (0, test_types_js_1.record)(JSON.parse((await run(['list', '--json'], base)).stdout));
    assert.deepEqual((0, test_types_js_1.records)(fullJson.previous).map(r => r.id), ['bridge-1']);
    assert.equal(fullJson.total, 3);
});
test('peer-session CLI close --exact --if-idle skips resolve, checks ifIdleClose fail-closed, and spawn sends requestedBySource', async (t) => {
    const requests = [];
    let remoteIfIdleCap = true;
    let unconfirmed = false;
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', (chunk) => chunks.push(chunk));
        req.on('end', () => {
            let body = null;
            try {
                body = (0, test_types_js_1.record)(JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'));
            }
            catch { }
            requests.push({ method: req.method, url: req.url, body, sourceHeader: req.headers['x-pi-dish-session-source'] });
            res.setHeader('Content-Type', 'application/json');
            if (req.url === '/api/hosts') {
                res.end(JSON.stringify({
                    hosts: [
                        // Local label collides with remote name "framework" to verify exact host routing.
                        { self: true, name: null, label: 'framework', reachable: true, capabilities: { sessions: true, ifIdleClose: true } },
                        unconfirmed
                            ? { name: 'framework', base: '/hosts/framework', kind: 'direct', reachable: false, unconfirmed: true, error: 'timeout' }
                            : { self: false, name: 'framework', label: 'framework-remote', reachable: true, capabilities: { sessions: true, ...(remoteIfIdleCap ? { ifIdleClose: true } : {}) } },
                    ],
                }));
                return;
            }
            if (req.method === 'GET' && req.url === '/hosts/framework/api/host') {
                res.end(JSON.stringify({ hostId: 'framework-id', capabilities: { sessions: true, ifIdleClose: true } }));
                return;
            }
            if (req.method === 'GET' && req.url === '/api/harnesses') {
                res.end(JSON.stringify({ harnesses: [{ id: 'pi', label: 'Pi', available: true }] }));
                return;
            }
            if (req.method === 'POST' && req.url === '/api/sessions/new') {
                res.statusCode = 202;
                res.end(JSON.stringify({ pending: true, spawnId: 'spawn-basis' }));
                return;
            }
            if (req.method === 'GET' && req.url === '/api/session-spawns/spawn-basis') {
                res.end(JSON.stringify({ status: 'ready', sessionId: 'child-1' }));
                return;
            }
            if (req.method === 'POST' && req.url === '/hosts/framework/api/sessions/exact-remote-id/close') {
                res.end(JSON.stringify({ success: true }));
                return;
            }
            res.statusCode = 404;
            res.end(JSON.stringify({ error: 'not found' }));
        });
    });
    const base = await listenServer(server);
    t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
    // Spawn records env vs explicit discovery basis in body and header.
    await run(['spawn', '--cwd', '/work', '--json'], base);
    const envSpawn = (0, test_types_js_1.present)(requests.find(r => r.url === '/api/sessions/new'));
    assert.equal((0, test_types_js_1.present)(envSpawn.body).requestedBySource, 'env');
    assert.equal(envSpawn.sourceHeader, 'env');
    await run(['spawn', '--session', 'explicit-caller', '--cwd', '/work', '--json'], base);
    const explicitSpawn = (0, test_types_js_1.present)(requests.filter(r => r.url === '/api/sessions/new').at(-1));
    assert.equal((0, test_types_js_1.present)(explicitSpawn.body).requestedBySource, 'explicit');
    assert.equal(explicitSpawn.sourceHeader, 'explicit');
    // Exact idle-guarded close goes straight to the remote route without resolve or local fallback.
    requests.length = 0;
    await run(['close', 'exact-remote-id', '--host', 'framework', '--exact', '--if-idle'], base);
    assert.equal(requests.some(r => r.url?.includes('/resolve') || r.url === '/api/sessions'), false, '--exact must not call resolve or list');
    assert.equal(requests.some(r => r.url === '/api/sessions/exact-remote-id/close'), false, 'must not hit local host');
    const closeReq = (0, test_types_js_1.present)(requests.find(r => r.url === '/hosts/framework/api/sessions/exact-remote-id/close'));
    assert.deepEqual(closeReq.body, { ifIdle: true });
    // A host this server has not confirmed yet is asked itself, not refused as unreachable.
    unconfirmed = true;
    requests.length = 0;
    await run(['close', 'exact-remote-id', '--host', 'framework', '--exact', '--if-idle'], base);
    assert.deepEqual(requests.map(r => r.url), ['/api/hosts', '/hosts/framework/api/host', '/hosts/framework/api/sessions/exact-remote-id/close']);
    assert.match((await run(['hosts'], base)).stdout, /^framework\tunconfirmed:timeout\t/m);
    unconfirmed = false;
    // Older remote without ifIdleClose capability fails closed without posting /close.
    remoteIfIdleCap = false;
    requests.length = 0;
    await assert.rejects(() => run(['close', 'exact-remote-id', '--host', 'framework', '--exact', '--if-idle'], base), (error) => {
        assert.match(String((0, test_types_js_1.record)(error).stderr ?? ''), /cannot verify live idle state: framework does not support idle-guarded close/);
        return true;
    });
    assert.equal(requests.some(r => r.url?.endsWith('/close')), false, 'must never send /close when ifIdleClose is unsupported');
    // --exact rejects host-prefixed refs to prevent label/alias resolution.
    await assert.rejects(() => run(['close', 'framework/exact-remote-id', '--exact', '--if-idle'], base), (error) => {
        assert.match(String((0, test_types_js_1.record)(error).stderr ?? ''), /--exact takes a bare route id/);
        return true;
    });
});
test('peer-session CLI spawn --worktree-* forwards worktree payload and refuses older/unreachable peers fail-closed', async (t) => {
    const requests = [];
    let hostsMode = 'normal';
    let omitWorktreeInReady = false;
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', (chunk) => chunks.push(chunk));
        req.on('end', () => {
            let body = null;
            try {
                body = (0, test_types_js_1.record)(JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'));
            }
            catch { }
            requests.push({ method: req.method, url: req.url, body });
            res.setHeader('Content-Type', 'application/json');
            if (req.url === '/api/hosts') {
                if (hostsMode === 'no-hosts-old-self') {
                    res.statusCode = 404;
                    res.end(JSON.stringify({ error: 'not found' }));
                    return;
                }
                res.end(JSON.stringify({
                    hosts: [
                        { self: true, name: null, label: 'beelink', reachable: true, capabilities: { sessions: true, spawns: true, spawnWorktree: true } },
                        {
                            self: false, name: 'tycho', label: 'tycho',
                            reachable: hostsMode !== 'unreachable-remote',
                            ...(hostsMode === 'unreachable-remote' ? { error: 'timeout' } : {}),
                            capabilities: { sessions: true, spawns: true, ...(hostsMode === 'normal' ? { spawnWorktree: true } : {}) },
                        },
                    ],
                }));
                return;
            }
            if (req.url === '/api/host') {
                res.end(JSON.stringify({
                    hostId: '11111111-2222-4333-8444-555555555555',
                    label: 'beelink',
                    version: '1.0.0',
                    capabilities: { sessions: true, spawns: true },
                }));
                return;
            }
            if (req.method === 'GET' && (req.url === '/api/harnesses' || req.url === '/hosts/tycho/api/harnesses')) {
                res.end(JSON.stringify({ harnesses: [{ id: 'pi', label: 'Pi', available: true }] }));
                return;
            }
            if (req.method === 'POST' && (req.url === '/api/sessions/new' || req.url === '/hosts/tycho/api/sessions/new')) {
                res.statusCode = 202;
                res.end(JSON.stringify({ pending: true, spawnId: 'spawn-wt-1' }));
                return;
            }
            if (req.method === 'GET' && (req.url === '/api/session-spawns/spawn-wt-1' || req.url === '/hosts/tycho/api/session-spawns/spawn-wt-1')) {
                res.end(JSON.stringify(omitWorktreeInReady
                    ? { status: 'ready', sessionId: 'orphan-wt-1' }
                    : {
                        status: 'ready',
                        sessionId: 'worker-wt-1',
                        worktree: {
                            path: '/work/repo-feat-x',
                            branch: 'feat/x',
                            base: 'origin/main',
                            warnings: ['npm ci --allow-remote=root failed (exit 1)'],
                        },
                    }));
                return;
            }
            res.statusCode = 404;
            res.end(JSON.stringify({ error: 'not found' }));
        });
    });
    const base = await listenServer(server);
    t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
    // 1. Remote peer supporting spawnWorktree receives worktree payload and returns worktree details.
    const remoteOut = (0, test_types_js_1.record)(JSON.parse((await run([
        'spawn', '--host', 'tycho', '--cwd', '/work/repo',
        '--worktree-branch', 'feat/x', '--worktree-base', 'origin/main', '--worktree-path', '/work/repo-feat-x',
        '--json',
    ], base)).stdout));
    const remoteSpawnReq = (0, test_types_js_1.present)(requests.find(r => r.url === '/hosts/tycho/api/sessions/new'));
    assert.deepEqual((0, test_types_js_1.present)(remoteSpawnReq.body).worktree, {
        branch: 'feat/x', base: 'origin/main', path: '/work/repo-feat-x',
    });
    assert.equal(remoteOut.sessionId, 'worker-wt-1');
    assert.deepEqual(remoteOut.worktree, {
        path: '/work/repo-feat-x',
        branch: 'feat/x',
        base: 'origin/main',
        warnings: ['npm ci --allow-remote=root failed (exit 1)'],
    });
    // 2. Older remote peer without spawnWorktree capability is refused fail-closed before POST /api/sessions/new.
    hostsMode = 'old-remote';
    requests.length = 0;
    await assert.rejects(() => run(['spawn', '--host', 'tycho', '--cwd', '/work/repo', '--worktree-branch', 'feat/old', '--json'], base), (error) => {
        const stderr = String((0, test_types_js_1.record)(error).stderr ?? '');
        assert.match(stderr, /tycho does not support server-side worktree creation/i);
        assert.match(stderr, /set up the git worktree yourself/i);
        return true;
    });
    assert.equal(requests.some(r => r.url?.includes('/api/sessions/new')), false, 'must never launch on an older peer in plain cwd');
    // 3. Unreachable remote peer is refused fail-closed without POST /api/sessions/new.
    hostsMode = 'unreachable-remote';
    requests.length = 0;
    await assert.rejects(() => run(['spawn', '--host', 'tycho', '--cwd', '/work/repo', '--worktree-branch', 'feat/down', '--json'], base), (error) => {
        assert.match(String((0, test_types_js_1.record)(error).stderr ?? ''), /host tycho is unreachable/i);
        return true;
    });
    assert.equal(requests.some(r => r.url?.includes('/api/sessions/new')), false);
    // 4. Fallback to /api/host when /api/hosts is unavailable also refuses older host fail-closed.
    hostsMode = 'no-hosts-old-self';
    requests.length = 0;
    await assert.rejects(() => run(['spawn', '--cwd', '/work/repo', '--worktree-branch', 'feat/old-self', '--json'], base), (error) => {
        assert.match(String((0, test_types_js_1.record)(error).stderr ?? ''), /does not support server-side worktree creation/i);
        return true;
    });
    assert.equal(requests.some(r => r.url?.includes('/api/sessions/new')), false);
    // 5. Invalid flag combinations are rejected before hitting the server.
    hostsMode = 'normal';
    requests.length = 0;
    await assert.rejects(() => run(['spawn', '--cwd', '/work/repo', '--worktree-base', 'main', '--json'], base), (error) => /require --worktree-branch/.test(String((0, test_types_js_1.record)(error).stderr ?? '')));
    await assert.rejects(() => run(['spawn', '--worktree-branch', 'feat/no-cwd', '--json'], base), (error) => /requires --cwd/.test(String((0, test_types_js_1.record)(error).stderr ?? '')));
    await assert.rejects(() => run(['list', '--worktree-branch', 'feat/bad-cmd'], base), (error) => /only valid with spawn/.test(String((0, test_types_js_1.record)(error).stderr ?? '')));
    assert.equal(requests.length, 0);
    // 6. DO 3: if a server reports ready without worktree metadata when worktree was requested, fail loudly with session ref and do not send prompt.
    omitWorktreeInReady = true;
    requests.length = 0;
    await assert.rejects(() => run(['spawn', '--host', 'tycho', '--cwd', '/work/repo', '--worktree-branch', 'feat/missing-meta', '--prompt', 'Do work', '--json'], base), (error) => {
        const stderr = String((0, test_types_js_1.record)(error).stderr ?? '');
        assert.match(stderr, /without worktree metadata/i);
        assert.match(stderr, /tycho\/orphan-wt-1/);
        return true;
    });
    assert.equal(requests.some(r => r.url?.includes('/prompt')), false, 'must not send prompt when server omitted worktree metadata');
});
test('peer-session CLI supports spawn --fast-mode and fast <ref> <off|fast|ultrafast>', async (t) => {
    const seen = [];
    const server = http.createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req)
            chunks.push(chunk);
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
        seen.push({ method: req.method, url: req.url, body });
        res.setHeader('Content-Type', 'application/json');
        if (req.url === '/api/hosts') {
            res.end(JSON.stringify({ hosts: [{ self: true, hostId: 'self-id', label: 'self', reachable: true, capabilities: { sessions: true, resolve: true, refAliases: true } }] }));
            return;
        }
        if (req.url === '/api/sessions/new' && req.method === 'POST') {
            res.statusCode = 202;
            res.end(JSON.stringify({ success: true, pending: true, spawnId: 'sp-fast-1' }));
            return;
        }
        if (req.url === '/api/session-spawns/sp-fast-1') {
            res.end(JSON.stringify({
                status: 'ready',
                sessionId: ALIAS_ROUTE,
                fastMode: { available: true, enabled: true, active: true, mode: 'ultrafast', ultrafastAvailable: true },
            }));
            return;
        }
        if ((req.url ?? '').startsWith('/api/sessions/resolve?')) {
            res.end(JSON.stringify({ ref: '01a070d2', session: { id: ALIAS_ROUTE, name: 'Worker', isActive: true, harnessId: 'omp' } }));
            return;
        }
        if (req.url === `/api/sessions/${encodeURIComponent(ALIAS_ROUTE)}/fast` && req.method === 'POST') {
            const mode = (0, test_types_js_1.record)(body).mode ?? ((0, test_types_js_1.record)(body).enabled ? 'fast' : 'off');
            res.end(JSON.stringify({
                success: true,
                fastMode: { available: true, enabled: mode !== 'off', active: mode !== 'off', mode, ultrafastAvailable: true },
            }));
            return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'not found' }));
    });
    const base = await listenServer(server);
    t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
    const spawned = await run(['spawn', '--harness', 'omp', '--fast-mode', 'ultra', '--session', ALIAS_ROUTE, '--json'], base);
    const spawnOut = JSON.parse(spawned.stdout);
    assert.equal(spawnOut.sessionId, ALIAS_ROUTE);
    const newReq = seen.find(r => r.url === '/api/sessions/new');
    assert.equal((0, test_types_js_1.record)(newReq?.body).fastMode, 'ultrafast');
    const ultraRes = await run(['fast', '01a070d2', 'ultrafast', '--json'], base);
    assert.equal((0, test_types_js_1.record)(JSON.parse(ultraRes.stdout).fastMode).mode, 'ultrafast');
    const fastOnRes = await run(['fast', '01a070d2', 'on', '--json'], base);
    assert.equal((0, test_types_js_1.record)(JSON.parse(fastOnRes.stdout).fastMode).mode, 'fast');
    const fastOffRes = await run(['fast', '01a070d2', 'off', '--json'], base);
    assert.equal((0, test_types_js_1.record)(JSON.parse(fastOffRes.stdout).fastMode).mode, 'off');
    const fastReqs = seen.filter(r => r.url === `/api/sessions/${encodeURIComponent(ALIAS_ROUTE)}/fast`);
    assert.deepEqual(fastReqs[0]?.body, { mode: 'ultrafast' });
    assert.deepEqual(fastReqs[1]?.body, { mode: 'fast', enabled: true });
    assert.deepEqual(fastReqs[2]?.body, { mode: 'off', enabled: false });
    await assert.rejects(() => run(['fast', '01a070d2', 'turbo'], base), (error) => /fast mode must be one of: off, fast, ultrafast/.test(String((0, test_types_js_1.record)(error).stderr ?? '')));
});
