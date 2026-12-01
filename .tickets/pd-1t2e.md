---
id: pd-1t2e
status: open
deps: []
links: []
created: 2026-12-01T16:48:51Z
type: bug
priority: 3
assignee: MrPink604
tags: [ci-flake]
---
# Tests: task-link.spec.js:317 fails 6/6 on desktop (details toggle counted 1, expected 0)

Desktop diagnostic on unchanged 86a99985ecf957d3c7b82f76b52a0b03dc03020d: taskset -c 0-7 env SHELL=/bin/bash CHROME_BIN=/home/jyarwood/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome npx playwright test test/browser/task-link.spec.js --repeat-each=6 --workers=2 --reporter=list. All six failed at test/browser/task-link.spec.js:317:84: clicking AshaPass navigated to the peer subagent transcript, but __ashaToggles counted 1 instead of 0. CI browser shards passed on main at 99ab1b0 (different revision); host/timing sensitivity is possible, not established.

