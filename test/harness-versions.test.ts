/** The observed-working harness version store and its fleet CLI. */
import test = require('node:test');
import assert = require('node:assert/strict');
import { execFileSync } from 'node:child_process';
import fs = require('node:fs');
import os = require('node:os');
import path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-versions-'));
process.env.HOME = tmp;
const versions: typeof import('../lib/harness-versions.js') = require('../lib/harness-versions.js');
const store = path.join(tmp, '.pi', 'dish', 'harness-versions', 'observed.json');
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('a recorded version is verified, stored 0600 in a 0700 directory, and recorded once', () => {
  assert.match(String(versions.unverifiedVersionNotice('agy', 'Antigravity', '1.5.22')), /^Antigravity 1\.5\.22 is unverified on this host/);
  assert.equal(versions.unverifiedVersionNotice('agy', 'Antigravity', '1.5.13'), null);
  assert.equal(versions.unverifiedVersionNotice('agy', 'Antigravity', null), null);
  assert.equal(versions.recordHarnessVersionOk('agy', '1.5.13'), false, 'static versions are not stored');
  assert.equal(fs.existsSync(store), false);

  assert.equal(versions.recordHarnessVersionOk('agy', '1.5.22'), true);
  assert.equal(versions.recordHarnessVersionOk('agy', '1.5.22'), false);
  assert.equal(fs.statSync(store).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(store)).mode & 0o777, 0o700);
  assert.equal(versions.unverifiedVersionNotice('agy', 'Antigravity', '1.5.22'), null);
  // Other harnesses keep their own lists; none has a static list but agy.
  assert.match(String(versions.unverifiedVersionNotice('omp', 'Oh My Pi', '1.5.22')), /^Oh My Pi 1\.5\.22 is unverified on this host; /);
  assert.throws(() => versions.recordHarnessVersionOk('agy', '../x'), TypeError);
});

test('an unreadable store reads as nothing verified', () => {
  fs.writeFileSync(store, '{ torn');
  assert.deepEqual(versions.observedHarnessVersions('agy'), []);
});

test('the fleet CLI marks a version verified for later sessions', () => {
  const cli = path.join(__dirname, '..', 'scripts', 'harness-version.js');
  const env = { ...process.env, HOME: tmp };
  assert.equal(execFileSync(process.execPath, [cli, 'verify', 'agy', '1.6.0'], { env, encoding: 'utf8' }), 'agy 1.6.0: marked verified\n');
  assert.match(execFileSync(process.execPath, [cli, 'list', 'agy'], { env, encoding: 'utf8' }), /^1\.6\.0\t\S+\tcli\n/);
  assert.equal(versions.unverifiedVersionNotice('agy', 'Antigravity', '1.6.0'), null);
  assert.throws(() => execFileSync(process.execPath, [cli, 'verify', 'agy'], { env, stdio: 'pipe' }), /status 2|code: 2|Command failed/);
});
