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
const names = Object.keys(loaded).sort((a, b) => priority.indexOf(b) - priority.indexOf(a));
const children = new Set<ChildProcess>();
let interrupted = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  interrupted = true;
  for (const child of children) child.kill(signal);
});
(async () => {
  let failed = false;
  const queue = names.values();
  async function runNext(): Promise<void> {
    for (const name of queue) {
      if (interrupted) break;
      console.log(`\n=== Independent scenario: ${name} ===`);
      const child = spawn(process.execPath, [path.join(__dirname, '../test/ui-smoke.js'), '--scenario', name], { stdio: 'inherit' });
      children.add(child);
      try {
        const [code] = await once(child, 'exit');
        if (code !== 0) failed = true;
      } finally {
        children.delete(child);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, availableParallelism()) }, runNext));
  process.exitCode = failed || interrupted ? 1 : 0;
})().catch(error => { console.error(error); process.exitCode = 1; });
