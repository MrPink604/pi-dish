import test = require('node:test');
import assert = require('node:assert/strict');
import fs = require('node:fs');
import os = require('node:os');
import path = require('node:path');
import { encodeSessionKey, decodeSessionKey, resolveSessionRoute, validSessionId, VERSION } from '../lib/session-key';
import { registry, getHarness, resolveLaunchSpec, parseLaunchWords } from '../lib/harnesses';
import { discoverSessionCandidates, discoverHarnessSessions } from '../lib/session-discovery';
import { getSessionInfo } from '../lib/session-files';
import { resumeTarget } from '../lib/private-sessions';

test('harness descriptors keep alternate launches tmux-only and declare their live transport', () => {
  assert.equal(registry.pi.rpcFallback, true);
  assert.equal(registry.pi.closeMode, 'logical');
  assert.deepEqual(registry.pi.argv.new({ model: 'provider/model', thinking: 'high' }), [
    '--model', 'provider/model', '--thinking', 'high',
  ]);
  assert.deepEqual(registry.pi.argv.new({ model: 'provider/model', thinking: 'high', sessionDir: '/tmp/private' }), [
    '--model', 'provider/model', '--thinking', 'high', '--session-dir', '/tmp/private',
  ]);
  assert.equal(typeof registry.pi.privateRootPath, 'function');
  assert.equal(typeof registry.omp.privateRootPath, 'function');
  assert.equal(registry.prime.privateRootPath, undefined, 'Prime cannot keep a private transcript');
  assert.equal(registry.omp.closeMode, 'owned-pane');
  assert.equal(registry.prime.closeMode, 'owned-agent');
  for (const id of ['omp'] as const) {
    const descriptor = registry[id];
    assert.ok(typeof descriptor.wrapperEntrypoint === 'string');
    assert.equal(descriptor.rpcFallback, false);
    assert.equal(descriptor.spawnTokenMode, 'wrapper');
    assert.match(descriptor.wrapperEntrypoint, new RegExp(`pi-dish-bridge-${id}`));
    assert.deepEqual(descriptor.argv.new({ model: 'provider/model', thinking: 'high' }), [
      '--extension', descriptor.wrapperEntrypoint, '--model', 'provider/model', '--thinking', 'high',
    ]);
    assert.deepEqual(descriptor.argv.resume({ file: '/tmp/session.jsonl' }), [
      '--extension', descriptor.wrapperEntrypoint, '--resume', '/tmp/session.jsonl',
    ]);
  }
  // Prime 0.10 (Rust) loads no TypeScript extensions: no wrapper, no spawn
  // token, no discovery directory; live sessions come from its daemon.
  assert.equal(registry.prime.wrapperEntrypoint, null);
  assert.equal(registry.prime.liveTransport, 'prime-daemon');
  assert.equal(registry.prime.spawnTokenMode, undefined);
  assert.equal(registry.prime.discoveryExtensionsDir, undefined);
  assert.equal(registry.prime.rpcFallback, false);
  assert.deepEqual(registry.prime.argv.new({ model: 'provider/model', thinking: 'high' }), [
    '--model', 'provider/model', '--thinking', 'high',
  ]);
  assert.deepEqual(registry.prime.argv.resume({ file: '/tmp/session.jsonl', model: 'zai/glm-4.7-flash' }), [
    '--resume', '/tmp/session.jsonl', '--model', 'zai/glm-4.7-flash',
  ]);
  assert.deepEqual(registry.omp.argv.new({ model: 'provider/model', thinking: 'high', sessionDir: '/tmp/private' }), [
    '--extension', registry.omp.wrapperEntrypoint, '--model', 'provider/model', '--thinking', 'high',
    '--session-dir', '/tmp/private',
  ]);
  assert.deepEqual(registry.omp.argv.resume({ file: '/tmp/session.jsonl', model: 'zai/glm-4.7-flash' }), [
    '--extension', registry.omp.wrapperEntrypoint, '--resume', '/tmp/session.jsonl',
    '--model', 'zai/glm-4.7-flash',
  ]);
});

test('a pi resume keeps a private transcript\u2019s new sessions in pi\u2019s private root, decided before canonicalizing (tmux launch and restart)', t => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-private-'));
  const saved = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = state;
  t.after(() => {
    if (saved === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = saved;
    fs.rmSync(state, { recursive: true, force: true });
  });
  const piRoot = registry.pi.privateRootPath!();
  const ompRoot = registry.omp.privateRootPath!();
  const outside = path.join(state, 'outside');
  for (const dir of [piRoot, ompRoot, outside]) fs.mkdirSync(dir, { recursive: true });
  const name = '2026-12-09T10-00-00-000Z_abc.jsonl';
  for (const dir of [piRoot, ompRoot, outside]) fs.writeFileSync(path.join(dir, name), '{}\n');
  fs.symlinkSync(path.join(outside, name), path.join(piRoot, `link-${name}`));
  const descriptors = Object.values(registry);
  for (const file of [path.join(piRoot, name), path.join(ompRoot, name), path.join(piRoot, `link-${name}`)]) {
    const target = resumeTarget(registry.pi, file, descriptors);
    assert.deepEqual(target, { file: fs.realpathSync(file), sessionDir: piRoot }, file);
    assert.deepEqual(registry.pi.argv.resume({ file: target.file, model: 'provider/model', sessionDir: target.sessionDir }), [
      '--session', target.file, '--model', 'provider/model', '--session-dir', piRoot,
    ]);
  }
  const ordinary = resumeTarget(registry.pi, path.join(outside, name), descriptors);
  assert.equal(ordinary.sessionDir, null, 'a transcript outside every private root resumes as before');
  assert.deepEqual(registry.pi.argv.resume({ file: ordinary.file, sessionDir: ordinary.sessionDir }), ['--session', ordinary.file]);
});

test('OMP launches skip the first-run setup wizard unless the configured command overrides it', () => {
  // Default: the wizard would own TUI input a web pilot can never dismiss.
  assert.equal(resolveLaunchSpec(registry.omp, {}).env.OMP_SKIP_SETUP, '1');
  // An explicit assignment in PI_DISH_OMP_COMMAND wins over the default.
  const overridden = resolveLaunchSpec(registry.omp, { PI_DISH_OMP_COMMAND: 'env OMP_SKIP_SETUP=0 omp' });
  assert.equal(overridden.env.OMP_SKIP_SETUP, '0');
  assert.deepEqual(overridden.argv, ['omp']);
  // Other harnesses gain no stray env defaults.
  assert.deepEqual(resolveLaunchSpec(registry.pi, {}).env, {});
});

test('launch commands carry env assignments as environment, never argv', () => {
  // Argv is world-readable: an `env` wrapper, bare or by path, is folded into the environment.
  assert.deepEqual(parseLaunchWords('/usr/bin/env -- A=1 B=2 omp --x'), { env: { A: '1', B: '2' }, words: ['omp', '--x'] });
  assert.deepEqual(parseLaunchWords('env A=1 /bin/env B=x=y omp'), { env: { A: '1', B: 'x=y' }, words: ['omp'] });
  assert.deepEqual(parseLaunchWords('omp env A=1'), { env: {}, words: ['omp', 'env', 'A=1'] });
  // An assignment whose path value ends in `env` is still an assignment, not a wrapper.
  assert.deepEqual(parseLaunchWords('env VIRTUAL_ENV=/srv/env omp'), { env: { VIRTUAL_ENV: '/srv/env' }, words: ['omp'] });
  // An option cannot be expressed as environment, so the command is refused rather than run differently.
  assert.throws(() => parseLaunchWords('env -i A=1 omp'), /unsupported env option "-i"/);
  assert.throws(() => parseLaunchWords('/usr/bin/env -u HOME omp'), /unsupported env option "-u"/);
});

test('a launch executable written as ~/path resolves against the launch HOME', () => {
  assert.deepEqual(parseLaunchWords('~/bin/pi-wrapper').words, [path.join(os.homedir(), 'bin', 'pi-wrapper')]);
  assert.deepEqual(parseLaunchWords('HOME=/srv/agent ~/bin/w --flag ~/x').words, ['/srv/agent/bin/w', '--flag', '~/x']);
});

test('canonical identities round-trip strictly and legacy routes belong to Pi', () => {
  const nativeId = 'native:one';
  const shortId = 'x';
  assert.ok(validSessionId(nativeId));
  assert.ok(validSessionId(shortId));
  for (const harnessId of ['pi', 'omp', 'prime'] as const) {
    const key = encodeSessionKey(harnessId, nativeId);
    assert.deepEqual(decodeSessionKey(key), { harnessId, nativeSessionId: 'native:one' });
  }
  assert.deepEqual(resolveSessionRoute('old.pi-id'), { harnessId: 'pi', nativeSessionId: 'old.pi-id' });
  assert.deepEqual(resolveSessionRoute('sk1_existing-pi-id'),
    { harnessId: 'pi', nativeSessionId: 'sk1_existing-pi-id' });
  for (const bad of ['', VERSION, `${VERSION}!!!!`, encodeSessionKey('pi', shortId) + 'x']) assert.throws(() => decodeSessionKey(bad));
  assert.throws(() => resolveSessionRoute(`${VERSION}!!!!`),
    'a malformed encoded route never falls back to Pi');
  for (const id of ['', '../x', 'x'.repeat(201)]) assert.throws(() => { Reflect.apply(encodeSessionKey, undefined, ['pi', id]); });
  assert.throws(() => { Reflect.apply(encodeSessionKey, undefined, ['other', 'x']); });
});

test('harness lookup accepts only registered string names', () => {
  for (const id of ['pi', 'omp', 'prime'] as const) {
    assert.equal(getHarness(id), registry[id]);
  }
  for (const id of ['constructor', '__proto__', 'toString', ['pi'], null, 42, { toString: () => 'pi' }]) {
    assert.equal(getHarness(id), null);
    assert.throws(() => { Reflect.apply(encodeSessionKey, undefined, [id, 'native']); });
  }
});

test('encoded session routes reject inherited and coerced harness names', () => {
  for (const id of ['constructor', '__proto__', 'toString', ['pi'], null, 42]) {
    const key = VERSION + Buffer.from(JSON.stringify([id, 'native']), 'utf8').toString('base64url');
    assert.throws(() => resolveSessionRoute(key));
  }
});

test('OMP profile reads title, second-line header, and combined model', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dish-omp-'));
  const file = path.join(root, 'workspace', 'run', 'session.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, [
    { type: 'title', title: 'OMP title' },
    { type: 'session', id: 'same', cwd: '/omp' },
    { type: 'model_change', model: 'provider/model' },
  ].map(value => JSON.stringify(value)).join('\n'));
  const candidate = discoverSessionCandidates(root, { descriptor: registry.omp }).candidates[0];
  assert.ok(candidate);
  assert.equal(candidate.nativeSessionId, 'same');
  const info = getSessionInfo(candidate);
  assert.ok(info);
  assert.deepEqual({ name: info.name, cwd: info.cwd, model: info.model, sessionId: info.sessionId },
    { name: 'OMP title', cwd: '/omp', model: 'provider/model', sessionId: 'same' });
  fs.rmSync(root, { recursive: true, force: true });
});

test('Prime flat filename identity coexists with the same OMP native id', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dish-multi-'));
  const primeRoot = path.join(root, 'prime');
  const ompRoot = path.join(root, 'omp');
  fs.mkdirSync(primeRoot, { recursive: true });
  fs.mkdirSync(path.join(ompRoot, 'ws'), { recursive: true });
  fs.writeFileSync(path.join(primeRoot, 'same.jsonl'), JSON.stringify({ type: 'session', id: 'different' }) + '\n');
  fs.writeFileSync(path.join(ompRoot, 'ws', 'same.jsonl'), JSON.stringify({ type: 'session', id: 'same' }) + '\n');
  const result = discoverHarnessSessions([registry.omp, registry.prime], { roots: { omp: ompRoot, prime: primeRoot } });
  assert.equal(result.candidates.length, 2);
  assert.deepEqual(new Set(result.candidates.map(c => c.nativeSessionId)), new Set(['same']));
  assert.equal(new Set(result.candidates.map(c => c.sessionKey)).size, 2);
  const prime = result.candidates.find(c => c.harnessId === 'prime');
  assert.ok(prime);
  assert.equal(prime.nativeSessionId, 'same');
  fs.rmSync(root, { recursive: true, force: true });
});
