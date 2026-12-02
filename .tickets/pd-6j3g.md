---
id: pd-6j3g
status: closed
deps: []
links: []
created: 2026-12-02T02:57:40Z
type: task
priority: 2
assignee: MrPink604
tags: [deps, bots]
---
# Deps: host pi 1.7.0 vs bundled pi SDK 1.6.0; pi-durable 1.7.0 breaks bot-runtime

npm test on desktop fails 'bundled pi SDK version matches the host pi' (bundled 1.6.0, host pi 1.7.0). Bumping the @earendil-works family (chord, pi-ai, pi-codemode, pi-coding-agent, pi-durable, pi-schema, pi-tui) to 1.7.0 as AGENTS.md prescribes does not typecheck: pi-durable 1.7.0 changed Conversation.submit, so src/core/bot-runtime.ts:3542 'conversation().submit(tx, { ...write, requestId })' fails TS2345 (Tx not assignable to SubmissionDraft). Needs its own migration of bot-runtime's transactional submits to the 1.7.0 durable API, then the lockfile bump, npm run check, test/pi-bridge.integration.test.js and the bot suites.


## Notes

**2026-12-02T03:19:19Z**

Duplicate of pd-i4bs; notes moved there.
