#!/usr/bin/env node
// Generated tool from scripts/harness-version.ts; edit that source and run npm run build:tools.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * Marks a harness version verified on this host, for checks that exercised it
 * outside pi-dish's own turn observation (a fleet smoke test after a harness
 * update): `node scripts/harness-version.js verify agy 1.5.22`.
 * `list <harness>` prints what this host has recorded.
 */
const harness_versions_js_1 = require("../lib/harness-versions.js");
const [command, harness, version] = process.argv.slice(2);
if (command === 'verify' && harness && version) {
    void (0, harness_versions_js_1.recordHarnessVersionOk)(harness, version, 'cli').then(outcome => {
        // `busy` was already logged: another writer held the store past the wait.
        if (outcome === 'busy')
            process.exitCode = 1;
        else
            console.log(`${harness} ${version}: ${outcome === 'added' ? 'marked verified' : 'already verified'}`);
    });
}
else if (command === 'list' && harness) {
    for (const entry of (0, harness_versions_js_1.observedHarnessVersions)(harness))
        console.log(`${entry.version}\t${entry.at}\t${entry.via}`);
}
else {
    console.error('usage: harness-version.js verify <harness> <version> | list <harness>');
    process.exitCode = 2;
}
