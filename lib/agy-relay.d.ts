#!/usr/bin/env node
// Generated from src/core/agy-relay.ts; edit that source and run npm run build:core.
interface RelayOptions {
    mode: 'new' | 'resume';
    cwd?: string;
    file?: string;
    model?: string;
    thinking?: string;
    observedModel?: string;
}
declare function parseRelayArgs(argv: readonly string[]): RelayOptions;
export { parseRelayArgs };
