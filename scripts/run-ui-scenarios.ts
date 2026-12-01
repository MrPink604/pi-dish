#!/usr/bin/env node
// Every scenario starts a new process, HOME, server and browser context.
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { availableParallelism } from 'node:os';
import path = require('node:path');
const loaded: unknown = require('../test/ui-scenarios/index.js');
if (!loaded || typeof loaded !== 'object' || Array.isArray(loaded)) throw new TypeError('Invalid UI scenario registry');
// Start the longest scenarios first so neither leaves the other slots idle.
const priority = ['routines', 'mobile'];
for (const name of priority) {
  if (!Object.hasOwn(loaded, name)) throw new Error(`Unknown priority scenario: ${name}`);
}
const names = Object.keys(loaded).sort((a, b) => priority.indexOf(b) - priority.indexOf(a));
const children = new Set<ChildProcess>();
let interrupted = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  interrupted = true;
  for (const child of children) child.kill(signal);
});
(async () => {
  const failed: string[] = [];
  const queue = names.values();
  async function runNext(): Promise<void> {
    for (const name of queue) {
      if (interrupted) break;
      const child = spawn(process.execPath, [path.join(__dirname, '../test/ui-smoke.js'), '--scenario', name], { stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '';
      for (const stream of [child.stdout, child.stderr]) {
        stream.setEncoding('utf8').on('data', (chunk: string) => { output += chunk; });
      }
      children.add(child);
      try {
        const [code] = await once(child, 'close');
        if (code !== 0) failed.push(name);
      } catch (error) {
        failed.push(name);
        output += `\n${error}`;
      } finally {
        children.delete(child);
        console.log(`\n=== Independent scenario: ${name} ===\n${output.trimEnd()}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, availableParallelism()) }, runNext));
  if (failed.length) console.error(`Failed scenarios: ${failed.join(', ')}`);
  process.exitCode = failed.length || interrupted ? 1 : 0;
})().catch(error => { console.error(error); process.exitCode = 1; });
