// Generated test/tool from test/vault-cli.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * pi-dish-vault CLI: the aac argv it builds and the envelope the listener
 * decodes — item, fields, reason and the calling session as the approval card
 * shows it. `aac` is a stub that records its argv (AAC_BIN), so nothing here
 * talks to Bitwarden or a relay.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const node_child_process_1 = require("node:child_process");
const node_util_1 = require("node:util");
const test_types_js_1 = require("./test-types.js");
const run = (0, node_util_1.promisify)(node_child_process_1.execFile);
const cli = path.join(__dirname, '..', 'skills', 'pi-dish-vault', 'scripts', 'pi-dish-vault.js');
const PREFIX = 'pidish-vault:v1:';
function setup(t, withSession) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dish-vault-cli-'));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    if (withSession) {
        const registry = path.join(home, '.pi', 'dish', 'sessions');
        fs.mkdirSync(registry, { recursive: true });
        fs.writeFileSync(path.join(registry, 'a.json'), JSON.stringify({
            sessionId: '01a0a845-cc06-772e-9e2c-51ae78b25cf6', pid: process.pid, cwd: '/nowhere', name: 'Htpc provision', updatedAt: new Date().toISOString(),
        }));
    }
    const argvLog = path.join(home, 'aac-argv.json');
    const aac = path.join(home, 'aac');
    // Records its argv; prints AAC_STUB_STDOUT and exits 0 when given, else exits 7.
    fs.writeFileSync(aac, `#!${process.execPath}\nrequire('fs').writeFileSync(${JSON.stringify(argvLog)}, JSON.stringify(process.argv.slice(2)));\nif (process.env.AAC_STUB_STDOUT) { process.stdout.write(process.env.AAC_STUB_STDOUT); process.exit(0); }\nprocess.exit(7);\n`, { mode: 0o755 });
    return { home, aac, argvLog };
}
async function hostServer(t) {
    const server = http.createServer((_req, res) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ hostId: 'h', label: 'desktop' })); });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    return `http://127.0.0.1:${server.address().port}`;
}
function decode(domain) {
    assert.ok(domain.startsWith(PREFIX));
    return (0, test_types_js_1.record)(JSON.parse(Buffer.from(domain.slice(PREFIX.length), 'base64url').toString('utf8')));
}
test('run hands aac an envelope naming the item, fields, reason and calling session, and passes its exit code through', async (t) => {
    const { home, aac, argvLog } = setup(t, true);
    const url = await hostServer(t);
    const env = { ...process.env, HOME: home, AAC_BIN: aac, PI_DISH_URL: url, PI_DISH_SESSION_ID: '', PI_DISH_VAULT_RELAY_URL: 'ws://relay.test' };
    const { stderr } = await run(process.execPath, [cli, 'run', '--item', 'fleet-sudo-desktop', '--env', 'PW=password', '--env', 'USER_NAME=username',
        '--reason', 'install rocprofiler', '--timeout', '120', '--', 'sh', '-c', 'echo hi'], { env }).then(() => ({ stderr: '' }), (error) => {
        assert.equal(error.code, 7);
        return { stderr: error.stderr ?? '' };
    });
    assert.match(stderr, /pi-dish-vault: requesting fleet-sudo-desktop; approve it in pi-dish if asked/);
    const argv = JSON.parse(fs.readFileSync(argvLog, 'utf8'));
    assert.deepEqual(argv.slice(0, 6), ['--relay-url', 'ws://relay.test', '--output', 'json', 'run', '--domain']);
    assert.deepEqual(argv.slice(7), ['--timeout', '120', '--env', 'PW=password', '--env', 'USER_NAME=username', '--', 'sh', '-c', 'echo hi']);
    assert.deepEqual(decode(argv[6]), {
        item: 'fleet-sudo-desktop', fields: ['password', 'username'], timeoutSec: 120, reason: 'install rocprofiler',
        session: { ref: 'desktop/01a0a845-cc06-772e-9e2c-51ae78b25cf6', name: 'Htpc provision', host: 'desktop' },
    });
});
test('explicit, env and cwd session sources send at most an 8-char ref, never the full native id', async (t) => {
    const { home, aac, argvLog } = setup(t, false);
    const url = await hostServer(t);
    const workDir = fs.mkdtempSync(path.join(home, 'work-'));
    const registry = path.join(home, '.pi', 'dish', 'sessions');
    fs.mkdirSync(registry, { recursive: true });
    // Unrelated live session (not in process ancestry) sharing our cwd.
    fs.writeFileSync(path.join(registry, 'cwd.json'), JSON.stringify({
        sessionId: '2026-09-05T09-07-03-291Z_019f9834-cc06-772e-9e2c-51ae78b25cf6',
        harnessId: 'omp',
        cwd: workDir,
        name: 'Other terminal',
        updatedAt: new Date().toISOString(),
    }));
    const runClaim = async (extraArgs, extraEnv = {}) => {
        const env = { ...process.env, HOME: home, AAC_BIN: aac, PI_DISH_URL: url, PI_DISH_SESSION_ID: '', ...extraEnv };
        delete env.PI_DISH_VAULT_RELAY_URL;
        await run(process.execPath, [cli, 'run', '--item', 'gh', '--env', 'T=password', ...extraArgs, '--', 'true'], { env, cwd: workDir }).catch(() => { });
        const argv = JSON.parse(fs.readFileSync(argvLog, 'utf8'));
        return (0, test_types_js_1.record)(decode(argv[argv.indexOf('--domain') + 1]).session ?? {});
    };
    // cwd fallback sends 8-char ref, never full native id.
    assert.equal((await runClaim([])).ref, 'desktop/019f9834');
    // --session (explicit) with UUID and with an unshortenable long id and a short name.
    assert.equal((await runClaim(['--session', '01a0a845-cc06-772e-9e2c-51ae78b25cf6'])).ref, 'desktop/01a0a845');
    assert.equal((await runClaim(['--session', 'my-custom-long-session-name'])).ref, 'desktop/my-custo');
    assert.equal((await runClaim(['--session', 'ops'])).ref, 'desktop/ops');
    // PI_DISH_SESSION_ID (env) with UUID and unshortenable long id.
    assert.equal((await runClaim([], { PI_DISH_SESSION_ID: '01a0a845-cc06-772e-9e2c-51ae78b25cf6' })).ref, 'desktop/01a0a845');
    assert.equal((await runClaim([], { PI_DISH_SESSION_ID: 'unshortenable-session-id' })).ref, 'desktop/unshorte');
});
test('pid ancestry prefers nearest ancestor and non-nested parent over newer nested omp or pi claims', async (t) => {
    const { home, aac, argvLog } = setup(t, false);
    const url = await hostServer(t);
    const registry = path.join(home, '.pi', 'dish', 'sessions');
    const sessionsRoot = path.join(home, 'sessions');
    const parentFile = path.join(sessionsRoot, '2026-09-05_parent-11111111.jsonl');
    const nestedDir = path.join(sessionsRoot, '2026-09-05_parent-11111111');
    const nestedFile = path.join(nestedDir, 'worker.jsonl');
    fs.mkdirSync(registry, { recursive: true });
    fs.mkdirSync(nestedDir, { recursive: true });
    fs.writeFileSync(parentFile, '');
    fs.writeFileSync(nestedFile, '');
    // 1. Nested agent processes: grandparent (this test process) has a NEWER updatedAt than parent (intermediate node child).
    const grandparentId = '019f9834-0000-7000-8000-grandparent01';
    const parentId = '019f9834-0000-7000-8000-innerparent1';
    const helper = path.join(home, 'spawn-inner.js');
    fs.writeFileSync(helper, `
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const reg = ${JSON.stringify(registry)};
fs.writeFileSync(path.join(reg, 'outer.json'), JSON.stringify({
  sessionId: ${JSON.stringify(grandparentId)}, pid: process.ppid, cwd: '/nowhere', name: 'Outer', updatedAt: '2026-12-24T12:00:00.000Z',
}));
fs.writeFileSync(path.join(reg, 'inner.json'), JSON.stringify({
  sessionId: ${JSON.stringify(parentId)}, harnessId: 'omp', pid: process.pid, cwd: '/nowhere', name: 'Inner', updatedAt: '2026-12-24T10:00:00.000Z',
}));
const res = spawnSync(process.execPath, [${JSON.stringify(cli)}, 'run', '--item', 'gh', '--env', 'T=password', '--', 'true'], { stdio: 'inherit', env: process.env });
process.exit(res.status ?? 1);
`);
    const env = { ...process.env, HOME: home, AAC_BIN: aac, PI_DISH_URL: url, PI_DISH_SESSION_ID: '' };
    delete env.PI_DISH_VAULT_RELAY_URL;
    await run(process.execPath, [helper], { env }).catch(() => { });
    const nestedArgv = JSON.parse(fs.readFileSync(argvLog, 'utf8'));
    assert.deepEqual(decode(nestedArgv[nestedArgv.indexOf('--domain') + 1]).session, {
        ref: `desktop/${parentId}`, name: 'Inner', host: 'desktop',
    });
    // 2. Same-pid nested subagent claim (both omp and pi harnesses) with newer updatedAt must lose to parent.
    for (const harness of ['omp', 'pi']) {
        for (const f of fs.readdirSync(registry))
            fs.unlinkSync(path.join(registry, f));
        fs.writeFileSync(path.join(registry, 'parent.json'), JSON.stringify({
            sessionId: '2026-09-05_parent-11111111', harnessId: harness, sessionFile: parentFile,
            pid: process.pid, cwd: '/nowhere', name: 'Parent session', updatedAt: '2026-12-24T10:00:00.000Z',
        }));
        fs.writeFileSync(path.join(registry, 'subagent.json'), JSON.stringify({
            sessionId: '2026-09-05_subagent-222222', harnessId: harness, sessionFile: nestedFile,
            pid: process.pid, cwd: '/nowhere', name: 'Nested worker', updatedAt: '2026-12-24T12:00:00.000Z',
        }));
        await run(process.execPath, [cli, 'run', '--item', 'gh', '--env', 'T=password', '--', 'true'], { env }).catch(() => { });
        const argv = JSON.parse(fs.readFileSync(argvLog, 'utf8'));
        assert.deepEqual(decode(argv[argv.indexOf('--domain') + 1]).session, {
            ref: 'desktop/2026-09-05_parent-11111111', name: 'Parent session', host: 'desktop',
        }, `parent must win over newer nested ${harness} claim`);
    }
    // 3. Stale co-resident pi claim on same pid as omp (after /new, /fork, /clone, handoff):
    //    omp wins when pi is newer, when timestamps are equal, and when a nested omp subagent is also present.
    const claimNow = async () => {
        await run(process.execPath, [cli, 'run', '--item', 'gh', '--env', 'T=password', '--', 'true'], { env }).catch(() => { });
        const argv = JSON.parse(fs.readFileSync(argvLog, 'utf8'));
        return decode(argv[argv.indexOf('--domain') + 1]).session;
    };
    for (const [label, piUpdatedAt, withNested] of [
        ['stale newer pi claim', '2026-12-24T13:00:00.000Z', false],
        ['equal timestamps', '2026-12-24T11:00:00.000Z', false],
        ['stale newer pi + nested omp subagent', '2026-12-24T13:00:00.000Z', true],
    ]) {
        for (const f of fs.readdirSync(registry))
            fs.unlinkSync(path.join(registry, f));
        fs.writeFileSync(path.join(registry, 'a-stale-pi.json'), JSON.stringify({
            sessionId: '2026-09-05_old-session-1111', sessionFile: parentFile,
            pid: process.pid, cwd: '/nowhere', name: 'Old session', updatedAt: piUpdatedAt,
        }));
        fs.writeFileSync(path.join(registry, 'z-current-omp.json'), JSON.stringify({
            sessionId: '2026-09-05_new-session-2222', wrapper: { harnessId: 'omp' }, sessionFile: parentFile,
            pid: process.pid, cwd: '/nowhere', name: 'New session', updatedAt: '2026-12-24T11:00:00.000Z',
        }));
        if (withNested) {
            fs.writeFileSync(path.join(registry, 'm-nested-omp.json'), JSON.stringify({
                sessionId: '2026-09-05_subagent-3333', harnessId: 'omp', sessionFile: nestedFile,
                pid: process.pid, cwd: '/nowhere', name: 'Subagent', updatedAt: '2026-12-24T14:00:00.000Z',
            }));
        }
        assert.deepEqual(await claimNow(), {
            ref: 'desktop/2026-09-05_new-session-2222', name: 'New session', host: 'desktop',
        }, label);
    }
    // 4. Plain pi session (only pi on this pid) is still identified.
    for (const f of fs.readdirSync(registry))
        fs.unlinkSync(path.join(registry, f));
    fs.writeFileSync(path.join(registry, 'plain-pi.json'), JSON.stringify({
        sessionId: '2026-09-05_plain-pi-444444', pid: process.pid, cwd: '/nowhere', name: 'Plain Pi', updatedAt: '2026-12-24T11:00:00.000Z',
    }));
    assert.deepEqual(await claimNow(), {
        ref: 'desktop/2026-09-05_plain-pi-444444', name: 'Plain Pi', host: 'desktop',
    }, 'plain pi session still identified');
    // 5. A pi process started from inside omp (distinct pids) still identifies as the inner pi session.
    const piInsideOmpHelper = path.join(home, 'spawn-pi-in-omp.js');
    const innerPiId = '2026-09-05_inner-pi-555555';
    fs.writeFileSync(piInsideOmpHelper, `
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const reg = ${JSON.stringify(registry)};
for (const f of fs.readdirSync(reg)) fs.unlinkSync(path.join(reg, f));
fs.writeFileSync(path.join(reg, 'outer-omp.json'), JSON.stringify({
  sessionId: '2026-09-05_outer-omp-6666', harnessId: 'omp', pid: process.ppid, cwd: '/nowhere', name: 'Outer OMP', updatedAt: '2026-12-24T13:00:00.000Z',
}));
fs.writeFileSync(path.join(reg, 'inner-pi.json'), JSON.stringify({
  sessionId: ${JSON.stringify(innerPiId)}, harnessId: 'pi', pid: process.pid, cwd: '/nowhere', name: 'Inner Pi', updatedAt: '2026-12-24T11:00:00.000Z',
}));
const res = spawnSync(process.execPath, [${JSON.stringify(cli)}, 'run', '--item', 'gh', '--env', 'T=password', '--', 'true'], { stdio: 'inherit', env: process.env });
process.exit(res.status ?? 1);
`);
    await run(process.execPath, [piInsideOmpHelper], { env }).catch(() => { });
    const piInOmpArgv = JSON.parse(fs.readFileSync(argvLog, 'utf8'));
    assert.deepEqual(decode(piInOmpArgv[piInOmpArgv.indexOf('--domain') + 1]).session, {
        ref: `desktop/${innerPiId}`, name: 'Inner Pi', host: 'desktop',
    }, 'pi child started inside omp keeps its own session identity');
});
test('a refused run asks the listener why and prints the reason, keeping aac exit 4', async (t) => {
    const { home } = setup(t, false);
    const probes = path.join(home, 'probes.json');
    // `run` exits 4 like a refused aac request; `connect` answers a check probe with AAC_STUB_VERDICT.
    const aac = path.join(home, 'aac-refuse');
    fs.writeFileSync(aac, `#!${process.execPath}
const argv = process.argv.slice(2);
if (argv.includes('run')) process.exit(4);
require('fs').writeFileSync(${JSON.stringify(probes)}, JSON.stringify(argv));
if (!process.env.AAC_STUB_VERDICT) process.exit(4);
process.stdout.write(JSON.stringify({ success: true, credential: { notes: process.env.AAC_STUB_VERDICT } }));
`, { mode: 0o755 });
    const refuse = (verdict) => run(process.execPath, [cli, 'run', '--item', 'hf', '--env', 'T=password', '--', 'true'], {
        env: { ...process.env, HOME: home, AAC_BIN: aac, PI_DISH_URL: 'http://127.0.0.1:9', PI_DISH_SESSION_ID: '', AAC_STUB_VERDICT: verdict ?? '' },
    }).then(() => assert.fail('a refused run fails'), (error) => error);
    const missing = await refuse(JSON.stringify({ error: '"huggingface-read" has no password; it has field:key' }));
    assert.equal(missing.code, 4);
    assert.match(missing.stderr ?? '', /refused before approval: "huggingface-read" has no password; it has field:key/);
    const probe = JSON.parse(fs.readFileSync(probes, 'utf8'));
    const domain = probe[probe.indexOf('--domain') + 1];
    assert.ok(domain.startsWith('pidish-vault:check:'));
    assert.deepEqual(decode(PREFIX + domain.slice('pidish-vault:check:'.length)), { item: 'hf', fields: ['password'], timeoutSec: 300 });
    // A listener that cannot check (older, or unreachable) leaves the generic explanation.
    for (const verdict of [JSON.stringify({ ok: true }), null]) {
        assert.match((await refuse(verdict)).stderr ?? '', /denied in pi-dish, or approved but not released/);
    }
});
test('outside a pi-dish session the envelope carries no session claim', async (t) => {
    const { home, aac, argvLog } = setup(t, false);
    const env = { ...process.env, HOME: home, AAC_BIN: aac, PI_DISH_URL: 'http://127.0.0.1:9', PI_DISH_SESSION_ID: '' };
    delete env.PI_DISH_VAULT_RELAY_URL;
    await run(process.execPath, [cli, 'run', '--item', 'github.com', '--env', 'T=password', '--', 'true'], { env }).catch(() => { });
    const argv = JSON.parse(fs.readFileSync(argvLog, 'utf8'));
    assert.deepEqual(argv.slice(0, 3), ['--output', 'json', 'run']);
    assert.deepEqual(decode(argv[4]), { item: 'github.com', fields: ['password'], timeoutSec: 300 });
});
test('run refuses unknown fields, missing commands and out-of-range timeouts before calling aac', async (t) => {
    const { home, aac, argvLog } = setup(t, false);
    const env = { ...process.env, HOME: home, AAC_BIN: aac };
    for (const args of [
        ['--item', 'x', '--env', 'T=ssn', '--', 'true'],
        ['--item', 'x', '--env', 'T=password'],
        ['--item', 'x', '--env', 'T=password', '--timeout', '5000', '--', 'true'],
        ['--env', 'T=password', '--', 'true'],
        ['--item', 'x', '--env', '1T=password', '--', 'true'],
    ]) {
        const failed = await run(process.execPath, [cli, 'run', ...args], { env }).then(() => false, () => true);
        assert.ok(failed, args.join(' '));
    }
    assert.equal(fs.existsSync(argvLog), false);
});
test('search sends the encoded text as a probe and prints only the listed metadata', async (t) => {
    const { home, aac, argvLog } = setup(t, false);
    const listing = { results: [{ id: 'i-1', name: 'github.com', kind: 'login', uris: ['https://github.com'], fields: ['password', 'field:api-key'] }], truncated: true };
    const env = { ...process.env, HOME: home, AAC_BIN: aac, AAC_STUB_STDOUT: JSON.stringify({ success: true, credential: { notes: JSON.stringify(listing) } }) };
    delete env.PI_DISH_VAULT_RELAY_URL;
    const { stdout } = await run(process.execPath, [cli, 'search', 'git', 'hub'], { env });
    const argv = JSON.parse(fs.readFileSync(argvLog, 'utf8'));
    assert.deepEqual(argv.slice(0, 4), ['--output', 'json', 'connect', '--domain']);
    assert.equal(Buffer.from(argv[4].slice('pidish-vault:search:'.length), 'base64url').toString('utf8'), 'git hub');
    assert.equal(stdout, 'i-1\tlogin\tgithub.com\thttps://github.com\n  fields: password, field:api-key\n# More items match; narrow the search.\n');
    const json = await run(process.execPath, [cli, 'search', '--json'], { env });
    assert.deepEqual(JSON.parse(json.stdout), listing);
});
test('sync sends the sync probe and fails when the listener refuses it', async (t) => {
    const { home, aac, argvLog } = setup(t, false);
    const env = { ...process.env, HOME: home, AAC_BIN: aac, AAC_STUB_STDOUT: JSON.stringify({ success: true, credential: {} }) };
    delete env.PI_DISH_VAULT_RELAY_URL;
    const { stdout } = await run(process.execPath, [cli, 'sync'], { env });
    assert.deepEqual(JSON.parse(fs.readFileSync(argvLog, 'utf8')), ['--output', 'json', 'connect', '--domain', 'pidish-vault:sync', '--timeout', '60']);
    assert.equal(stdout, 'Vault synced.\n');
    delete env.AAC_STUB_STDOUT;
    const refused = await run(process.execPath, [cli, 'sync'], { env }).then(() => null, (error) => error);
    assert.equal(refused?.code, 1);
    assert.match(refused?.stderr ?? '', /sync failed \(exit 7\)/);
});
test('create sends only metadata, prints the new id, and reports refusals and denials', async (t) => {
    const { home, aac, argvLog } = setup(t, false);
    const env = { ...process.env, HOME: home, AAC_BIN: aac, PI_DISH_URL: 'http://127.0.0.1:9', PI_DISH_SESSION_ID: '' };
    delete env.PI_DISH_VAULT_RELAY_URL;
    const reply = (notes) => JSON.stringify({ success: true, credential: { notes: JSON.stringify(notes) } });
    const create = (stdout) => run(process.execPath, [cli, 'create', '--name', 'grafana admin', '--uri', 'https://g.lan', '--reason', 'set up grafana'], { env: { ...env, AAC_STUB_STDOUT: stdout ?? '' } });
    const { stdout } = await create(reply({ id: 'new-id', name: 'grafana admin', folder: 'agent-created' }));
    assert.equal(stdout, 'new-id\tgrafana admin\tagent-created\n');
    const argv = JSON.parse(fs.readFileSync(argvLog, 'utf8'));
    assert.deepEqual(argv.slice(0, 3), ['--output', 'json', 'connect']);
    const domain = argv[argv.indexOf('--domain') + 1];
    assert.ok(domain.startsWith('pidish-vault:create:'));
    assert.deepEqual(JSON.parse(Buffer.from(domain.slice('pidish-vault:create:'.length), 'base64url').toString('utf8')), { name: 'grafana admin', length: 32, timeoutSec: 300, uri: 'https://g.lan', reason: 'set up grafana' });
    const refused = await create(reply({ error: 'an item named "grafana admin" already exists (x); choose another name' })).then(() => null, (error) => error);
    assert.match(refused?.stderr ?? '', /not created: an item named "grafana admin" already exists/);
    const failed = await run(process.execPath, [cli, 'create', '--name', 'x', '--length', '8'], { env }).then(() => null, (error) => error);
    assert.match(failed?.stderr ?? '', /--length must be 16-128/);
});
test('custom fields reach their variables through the notes bundle, alongside direct slots', async (t) => {
    const { home } = setup(t, false);
    const argvLog = path.join(home, 'aac-run-argv.json');
    // Emulates aac run: --env VAR=slot pairs from AAC_STUB_CREDENTIAL, then the command.
    const aac = path.join(home, 'aac-run');
    fs.writeFileSync(aac, `#!${process.execPath}
const argv = process.argv.slice(2); require('fs').writeFileSync(${JSON.stringify(argvLog)}, JSON.stringify(argv));
const credential = JSON.parse(process.env.AAC_STUB_CREDENTIAL); const env = { ...process.env };
for (let i = 0; i < argv.length; i++) if (argv[i] === '--env') { const [name, slot] = argv[i + 1].split('='); env[name] = credential[slot]; }
const command = argv.slice(argv.indexOf('--') + 1);
const child = require('child_process').spawnSync(command[0], command.slice(1), { env, stdio: 'inherit' });
process.exit(child.status ?? 1);
`, { mode: 0o755 });
    const credential = { password: 'pw-1', notes: JSON.stringify({ fields: { 'api key': 'sk-1' }, notes: 'body' }) };
    const env = { ...process.env, HOME: home, AAC_BIN: aac, AAC_STUB_CREDENTIAL: JSON.stringify(credential), PI_DISH_URL: 'http://127.0.0.1:9', PI_DISH_SESSION_ID: '' };
    delete env.PI_DISH_VAULT_RELAY_URL;
    const { stdout } = await run(process.execPath, [cli, 'run', '--item', 'keys', '--env', 'KEY=field:api key', '--env', 'PW=password', '--env', 'BODY=notes',
        '--', process.execPath, '-e', 'process.stdout.write(JSON.stringify([process.env.KEY, process.env.PW, process.env.BODY, process.env.PI_DISH_VAULT_BUNDLE ?? null]))'], { env });
    assert.deepEqual(JSON.parse(stdout), ['sk-1', 'pw-1', 'body', null]);
    const argv = JSON.parse(fs.readFileSync(argvLog, 'utf8'));
    assert.deepEqual(decode(argv[4]).fields, ['field:api key', 'password', 'notes']);
    assert.ok(!argv.some(arg => arg.includes('sk-1') || arg.includes('pw-1')), 'values never cross argv');
});
test('the inject step refuses a bundle missing a requested custom field', async (t) => {
    const { home } = setup(t, false);
    const env = { ...process.env, HOME: home, PI_DISH_VAULT_BUNDLE: JSON.stringify({ fields: {}, notes: null }) };
    const failed = await run(process.execPath, [cli, '__inject', JSON.stringify(['KEY=field:api-key']), '--', 'true'], { env }).then(() => false, () => true);
    assert.ok(failed);
});
test('run carries optional --origin in the envelope and --identity isolates XDG_CONFIG_HOME across commands', async (t) => {
    const { home } = setup(t, false);
    const callsLog = path.join(home, 'aac-calls.ndjson');
    const aac = path.join(home, 'aac-env');
    fs.writeFileSync(aac, `#!${process.execPath}
const fs = require('node:fs');
const argv = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(callsLog)}, JSON.stringify({ argv, xdg: process.env.XDG_CONFIG_HOME || null }) + '\\n');
if (argv.includes('connections')) { process.stdout.write('ok\\n'); process.exit(0); }
if (argv.includes('run') && process.env.AAC_REFUSE) process.exit(4);
process.stdout.write(JSON.stringify({ success: true, credential: { notes: JSON.stringify({ error: 'origin mismatch' }) } }));
`, { mode: 0o755 });
    const env = {
        ...process.env,
        HOME: home,
        XDG_CONFIG_HOME: path.join(home, 'default-xdg'),
        AAC_BIN: aac,
        PI_DISH_URL: 'http://127.0.0.1:9',
        PI_DISH_SESSION_ID: '',
    };
    delete env.PI_DISH_VAULT_RELAY_URL;
    delete env.PI_DISH_VAULT_IDENTITIES_DIR;
    delete env.PI_DISH_VAULT_IDENTITY_HOME;
    await run(process.execPath, [
        cli, 'run', '--identity', 'cu-sandbox-proxy', '--item', 'Acme Portal',
        '--origin', 'https://Login.Acme.Example:443', '--reason', 'CU fill',
        '--env', 'CU_FILL_USERNAME=username', '--env', 'CU_FILL_PASSWORD=password', '--', 'true',
    ], { env });
    await run(process.execPath, [cli, 'pair', '--identity', 'cu-sandbox-proxy', 'psk-test-token'], { env });
    await run(process.execPath, [cli, '--identity', 'cu-sandbox-proxy', 'status'], { env });
    // Refused run must pass the same isolated XDG_CONFIG_HOME to explainRefusal's check probe.
    await run(process.execPath, [
        cli, 'run', '--identity', 'cu-sandbox-proxy', '--item', 'Acme Portal',
        '--origin', 'https://login.acme.example', '--env', 'PW=password', '--', 'true',
    ], { env: { ...env, AAC_REFUSE: '1' } }).then(() => assert.fail('expected exit 4'), (error) => {
        assert.equal(error.code, 4);
        assert.match(error.stderr ?? '', /refused before approval: origin mismatch/);
    });
    const expectedXdg = path.join(home, '.pi', 'dish', 'vault', 'identities', 'cu-sandbox-proxy');
    assert.equal(fs.statSync(expectedXdg).mode & 0o777, 0o700);
    const calls = fs.readFileSync(callsLog, 'utf8').trim().split('\n').map(line => (0, test_types_js_1.record)(JSON.parse(line)));
    assert.equal(calls.length, 5);
    for (const call of calls) {
        assert.equal(call.xdg, expectedXdg, 'every aac call under --identity must use the isolated 0700 XDG_CONFIG_HOME');
    }
    const runArgv = calls[0].argv;
    assert.deepEqual(decode(runArgv[runArgv.indexOf('--domain') + 1]), {
        item: 'Acme Portal',
        fields: ['username', 'password'],
        timeoutSec: 300,
        origin: 'https://login.acme.example',
        reason: 'CU fill',
    });
    // Invalid --origin (including >256 chars) and --identity values are refused before calling aac.
    const tooLongOrigin = `https://${'a'.repeat(245)}.test`; // 258 chars > 256
    for (const badArgs of [
        ['run', '--item', 'x', '--origin', 'https://example.com/path', '--env', 'PW=password', '--', 'true'],
        ['run', '--item', 'x', '--origin', 'https://user@example.com', '--env', 'PW=password', '--', 'true'],
        ['run', '--item', 'x', '--origin', 'ftp://example.com', '--env', 'PW=password', '--', 'true'],
        ['run', '--item', 'x', '--origin', tooLongOrigin, '--env', 'PW=password', '--', 'true'],
        ['run', '--item', 'x', '--identity', '../escape', '--env', 'PW=password', '--', 'true'],
        ['pair', '--identity', 'a/b', 'psk-token'],
    ]) {
        const failed = await run(process.execPath, [cli, ...badArgs], { env }).then(() => false, () => true);
        assert.ok(failed, badArgs.join(' '));
    }
    assert.equal(fs.readFileSync(callsLog, 'utf8').trim().split('\n').length, 5);
});
