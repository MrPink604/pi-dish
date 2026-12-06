#!/usr/bin/env node
/**
 * Marks a harness version verified on this host, for checks that exercised it
 * outside pi-dish's own turn observation (a fleet smoke test after a harness
 * update): `node scripts/harness-version.js verify agy 1.5.22`.
 * `list <harness>` prints what this host has recorded.
 */
import { observedHarnessVersions, recordHarnessVersionOk } from '../lib/harness-versions.js';

const [command, harness, version] = process.argv.slice(2);
if (command === 'verify' && harness && version) {
  void recordHarnessVersionOk(harness, version, 'cli').then(outcome => {
    // `busy` was already logged: another writer held the store past the wait.
    if (outcome === 'busy') process.exitCode = 1;
    else console.log(`${harness} ${version}: ${outcome === 'added' ? 'marked verified' : 'already verified'}`);
  });
} else if (command === 'list' && harness) {
  for (const entry of observedHarnessVersions(harness)) console.log(`${entry.version}\t${entry.at}\t${entry.via}`);
} else {
  console.error('usage: harness-version.js verify <harness> <version> | list <harness>');
  process.exitCode = 2;
}
