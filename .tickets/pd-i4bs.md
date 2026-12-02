---
id: pd-i4bs
status: open
deps: []
links: []
created: 2026-12-02T00:21:23Z
type: task
priority: 2
assignee: MrPink604
tags: [deps]
---
# Deps: host pi is 1.7.0; bundled pi SDK 1.6.0 needs a migration, not a pin bump

test/pi-bridge.integration.test.js 'bundled pi SDK version matches the host pi' fails on desktop (host pi 1.7.0, bundled 1.6.0). The AGENTS.md mechanical bump does not type-check: bumping only @earendil-works/pi-coding-agent and pi-tui to 1.7.0 nests pi-agent-core's own pi-ai 1.7.0 and src/core/bot-runtime.ts:1122 fails (ModelRuntime vs Models: TranscriptContext brand); bumping the whole family (chord, pi-ai, pi-codemode, pi-durable, pi-schema) fails at bot-runtime.ts:3197 and :3538 (Tx not assignable to pi-durable SubmissionDraft, now a tagged union with type). Needs its own change migrating bot-runtime to the 1.7 durable/ai APIs.


## Notes

**2026-12-02T03:19:19Z**

Also reported as pd-6j3g (closed as duplicate): on feat/bot-usage the full-family 1.7.0 bump fails at src/core/bot-runtime.ts:3542, conversation().submit(tx, { ...write, requestId }) — TS2345, Tx not assignable to SubmissionDraft.
