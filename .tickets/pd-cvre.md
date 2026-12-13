---
id: pd-cvre
status: closed
deps: []
links: []
created: 2026-12-11T20:57:01Z
type: chore
priority: 2
assignee: MrPink604
tags: [deps]
---
# Deps: bump bundled pi SDK to 1.9.1

npm test fails 'bundled pi SDK version matches the host pi' (test/pi-bridge.integration.test.js:266): bundled @earendil-works/pi-coding-agent 1.9.0 != host pi 1.9.1 on desktop. Bump @earendil-works/pi-coding-agent and @earendil-works/pi-tui to 1.9.1 (--save-exact) as its own maintenance commit, then verify npm run check and test/pi-bridge.integration.test.js.


## Notes

**2026-12-13T15:56:30Z**

Superseded the 1.9.1 target: every host runs pi 1.10.0 since 12-12, so all exact-pinned @earendil-works packages (chord, pi-ai, pi-codemode, pi-coding-agent, pi-durable, pi-schema, pi-tui) moved together from 1.9.0 to 1.10.0. No source changes were needed.
