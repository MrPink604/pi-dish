/**
 * A launch cwd missing on this host fails as such before any harness process
 * runs; child_process would otherwise report it as `spawn <cmd> ENOENT`. Pilot
 * validation also gates a recorded thinking level on the model catalog.
 */
import test = require('node:test');
import assert = require('node:assert/strict');
import fs = require('node:fs');
import path = require('node:path');
import type { HarnessDescriptor } from '../lib/contracts';
import type * as SessionLaunchMod from '../lib/session-launch';
import type * as HarnessesMod from '../lib/harnesses';
import type * as SessionApiMod from '../lib/session-api';
import { applyTestEnv, createTestTempDir } from './test-env.js';

applyTestEnv();
const home = createTestTempDir('dish-launch-cwd-');
process.env.HOME = home;
fs.mkdirSync(path.join(home, '.pi', 'dish'), { recursive: true });
fs.writeFileSync(path.join(home, '.pi', 'dish', 'settings.json'), JSON.stringify({ hostLabel: 'cwd-test-host' }));
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

const { createSessionLaunch }: typeof SessionLaunchMod = require('../lib/session-launch');
const { getHarness }: typeof HarnessesMod = require('../lib/harnesses');
const { normalizeModels }: typeof SessionApiMod = require('../lib/session-api');

const missing = path.join(home, 'gone');
const file = path.join(home, 'file.txt');
fs.writeFileSync(file, '');
const loop = path.join(home, 'loop');
fs.symlinkSync(loop, loop);

function harness(id: string): HarnessDescriptor {
  const descriptor = getHarness(id);
  assert.ok(descriptor, `harness ${id}`);
  return descriptor;
}

function recordingLaunch() {
  const calls = { catalog: 0, argv: 0 };
  const launch = createSessionLaunch({ runHarnessModelCommand: async () => { calls.catalog++; return []; } });
  return { calls, launch };
}

for (const [cwd, expected] of [
  [missing, `cwd ${missing} does not exist on cwd-test-host`],
  [file, `cwd ${file} is not a directory on cwd-test-host`],
  [loop, `cannot inspect cwd ${loop} on cwd-test-host: ELOOP`],
] as const) {
  test(`launchNewSession refuses ${path.basename(cwd)} as a cwd before building the launch`, async () => {
    const { calls, launch } = recordingLaunch();
    for (const id of ['pi', 'omp', 'agy']) {
      const base = harness(id);
      const descriptor = { ...base, argv: { ...base.argv, new: () => { calls.argv++; throw new Error('launcher must not run'); } } };
      const outcome = await launch.launchNewSession({ descriptor, cwd, target: null });
      assert.equal(outcome.kind, 'fallback-forbidden');
      assert.equal(outcome.status, 400);
      assert.equal((outcome.error as Error).message, expected);
    }
    assert.equal(calls.argv, 0);
  });
}

test('pilot validation refuses a missing cwd before running the model catalog', async () => {
  const { calls, launch } = recordingLaunch();
  await assert.rejects(
    launch.validateHarnessPilotSelection(harness('agy'), { model: 'google-antigravity/gemini-3-pro', cwd: missing }),
    { message: `cwd ${missing} does not exist on cwd-test-host`, status: 400 },
  );
  await assert.rejects(
    launch.validateHarnessPilotSelection(harness('omp'), { model: 'anthropic/claude', cwd: '~/gone' }),
    { message: `cwd ${missing} does not exist on cwd-test-host`, status: 400 },
  );
  assert.equal(calls.catalog, 0);
});

test('OMP pilot validation accepts a recorded persistent level only on a model whose catalog lists it', async () => {
  // Resume validates a recovery record's model and level against this catalog.
  const catalog = normalizeModels([
    { provider: 'openai-codex', id: 'gpt-6.3-astra', reasoning: true,
      thinking: { mode: 'effort', efforts: ['low', 'medium', 'high', 'xhigh', 'persistent'] } },
    { provider: 'zai', id: 'glm-5.2', reasoning: true, thinking: ['high', 'max'] },
  ]);
  const launch = createSessionLaunch({ runHarnessModelCommand: async () => catalog });
  await launch.validateHarnessPilotSelection(harness('omp'),
    { model: 'openai-codex/gpt-6.3-astra', thinking: 'persistent', cwd: home });
  await assert.rejects(
    launch.validateHarnessPilotSelection(harness('omp'), { model: 'zai/glm-5.2', thinking: 'persistent', cwd: home }),
    { message: 'Thinking level persistent is not valid for zai/glm-5.2; valid levels: high, max.', status: 400 },
  );
});
