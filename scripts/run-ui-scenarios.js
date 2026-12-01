#!/usr/bin/env node
// Generated tool from scripts/run-ui-scenarios.ts; edit that source and run npm run build:tools.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
// Every scenario starts a new process, HOME, server and browser context.
const node_child_process_1 = require("node:child_process");
const node_events_1 = require("node:events");
const node_os_1 = require("node:os");
const path = require("node:path");
const loaded = require('../test/ui-scenarios/index.js');
if (!loaded || typeof loaded !== 'object' || Array.isArray(loaded))
    throw new TypeError('Invalid UI scenario registry');
// Start the longest scenarios first so neither leaves the other slots idle.
const priority = ['routines', 'mobile'];
const names = Object.keys(loaded).sort((a, b) => priority.indexOf(b) - priority.indexOf(a));
const children = new Set();
let interrupted = false;
for (const signal of ['SIGINT', 'SIGTERM'])
    process.on(signal, () => {
        interrupted = true;
        for (const child of children)
            child.kill(signal);
    });
(async () => {
    let failed = false;
    const queue = names.values();
    async function runNext() {
        for (const name of queue) {
            if (interrupted)
                break;
            console.log(`\n=== Independent scenario: ${name} ===`);
            const child = (0, node_child_process_1.spawn)(process.execPath, [path.join(__dirname, '../test/ui-smoke.js'), '--scenario', name], { stdio: 'inherit' });
            children.add(child);
            try {
                const [code] = await (0, node_events_1.once)(child, 'exit');
                if (code !== 0)
                    failed = true;
            }
            finally {
                children.delete(child);
            }
        }
    }
    await Promise.all(Array.from({ length: Math.min(4, (0, node_os_1.availableParallelism)()) }, runNext));
    process.exitCode = failed || interrupted ? 1 : 0;
})().catch(error => { console.error(error); process.exitCode = 1; });
