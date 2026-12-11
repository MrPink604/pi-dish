---
id: pd-cvre
status: open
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

