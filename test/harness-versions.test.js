// Generated test/tool from test/harness-versions.test.ts; edit that source and run npm run build:tests.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
/** The observed-working harness version store and its fleet CLI. */
const test = require("node:test");
const assert = require("node:assert/strict");
const node_child_process_1 = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const promises_1 = require("node:timers/promises");
const node_util_1 = require("node:util");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-versions-'));
process.env.HOME = tmp;
const versions = require('../lib/harness-versions.js');
const store = path.join(tmp, '.pi', 'dish', 'harness-versions', 'observed.json');
const lock = `${store}.lock`;
const LIB = path.join(__dirname, '..', 'lib', 'harness-versions.js');
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
test('a recorded version is verified, stored 0600 in a 0700 directory, and recorded once', async () => {
    assert.match(String(versions.unverifiedVersionNotice('agy', 'Antigravity', '1.5.22')), /^Antigravity 1\.5\.22 is unverified on this host/);
    assert.equal(versions.unverifiedVersionNotice('agy', 'Antigravity', '1.5.13'), null);
    assert.equal(versions.unverifiedVersionNotice('agy', 'Antigravity', null), null);
    assert.equal(await versions.recordHarnessVersionOk('agy', '1.5.13'), 'known', 'static versions are not stored');
    assert.equal(fs.existsSync(store), false);
    assert.equal(await versions.recordHarnessVersionOk('agy', '1.5.22'), 'added');
    assert.equal(await versions.recordHarnessVersionOk('agy', '1.5.22'), 'known');
    assert.equal(fs.statSync(store).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(store)).mode & 0o777, 0o700);
    assert.equal(fs.existsSync(lock), false, 'the writer releases its lock');
    assert.equal(versions.unverifiedVersionNotice('agy', 'Antigravity', '1.5.22'), null);
    // Other harnesses keep their own lists; none has a static list but agy.
    assert.match(String(versions.unverifiedVersionNotice('omp', 'Oh My Pi', '1.5.22')), /^Oh My Pi 1\.5\.22 is unverified on this host; /);
    // Object.prototype names are ordinary harness names, not inherited lists.
    assert.match(String(versions.unverifiedVersionNotice('constructor', 'X', '1.0')), /^X 1\.0 is unverified on this host; /);
    assert.equal(await versions.recordHarnessVersionOk('constructor', '1.0'), 'added');
    assert.deepEqual(versions.observedHarnessVersions('constructor').map(entry => entry.version), ['1.0']);
    await assert.rejects(versions.recordHarnessVersionOk('agy', '../x'), TypeError);
});
test('concurrent writers in separate processes keep every record', async () => {
    // Hold the lock so both writers start contending at once when it is released.
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    fs.writeFileSync(lock, '');
    const script = `const v = require(${JSON.stringify(LIB)});
    (async () => { for (let i = 0; i < 15; i++) if (await v.recordHarnessVersionOk('race', process.argv[1] + '.' + i) !== 'added') process.exit(3); })();`;
    const run = (0, node_util_1.promisify)(node_child_process_1.execFile);
    const writers = ['1', '2'].map(prefix => run(process.execPath, ['-e', script, prefix], { env: { ...process.env, HOME: tmp } }));
    // Real time: the writers are separate processes that must reach the held lock first.
    await (0, promises_1.setTimeout)(300);
    fs.rmSync(lock, { force: true });
    await Promise.all(writers);
    const recorded = versions.observedHarnessVersions('race').map(entry => entry.version).sort();
    assert.deepEqual(recorded, ['1', '2'].flatMap(prefix => Array.from({ length: 15 }, (_, i) => `${prefix}.${i}`)).sort());
});
test('a stale lock is broken and a live one makes the writer skip without throwing', async () => {
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    fs.writeFileSync(lock, '');
    const old = new Date(Date.now() - 20_000);
    fs.utimesSync(lock, old, old);
    assert.equal(await versions.recordHarnessVersionOk('agy', '1.7.0'), 'added');
    assert.equal(fs.existsSync(lock), false);
    // The lock wait is wall-clock across processes, so this one waits it out.
    fs.writeFileSync(lock, '');
    const started = Date.now();
    assert.equal(await versions.recordHarnessVersionOk('agy', '1.7.1'), 'busy');
    assert.ok(Date.now() - started >= 1900, 'waited about two seconds');
    assert.equal(fs.existsSync(lock), true, 'a waiter never removes a live lock');
    fs.unlinkSync(lock);
    assert.equal(versions.unverifiedVersionNotice('agy', 'Antigravity', '1.7.1') !== null, true);
});
test('an unreadable store reads as nothing verified', () => {
    fs.writeFileSync(store, '{ torn');
    assert.deepEqual(versions.observedHarnessVersions('agy'), []);
});
test('the fleet CLI marks a version verified for later sessions', () => {
    const cli = path.join(__dirname, '..', 'scripts', 'harness-version.js');
    const env = { ...process.env, HOME: tmp };
    assert.equal((0, node_child_process_1.execFileSync)(process.execPath, [cli, 'verify', 'agy', '1.6.0'], { env, encoding: 'utf8' }), 'agy 1.6.0: marked verified\n');
    assert.match((0, node_child_process_1.execFileSync)(process.execPath, [cli, 'list', 'agy'], { env, encoding: 'utf8' }), /^1\.6\.0\t\S+\tcli\n/);
    assert.equal(versions.unverifiedVersionNotice('agy', 'Antigravity', '1.6.0'), null);
    assert.equal((0, node_child_process_1.execFileSync)(process.execPath, [cli, 'verify', 'constructor', '1.0'], { env, encoding: 'utf8' }), 'constructor 1.0: marked verified\n');
    assert.throws(() => (0, node_child_process_1.execFileSync)(process.execPath, [cli, 'verify', 'agy'], { env, stdio: 'pipe' }), /status 2|code: 2|Command failed/);
});
