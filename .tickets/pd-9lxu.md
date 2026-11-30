---
id: pd-9lxu
status: open
deps: []
links: []
created: 2026-11-30T01:08:33Z
type: bug
priority: 2
assignee: MrPink604
tags: [ci-flake]
---
# cu-viewer.spec.js:213 flaky under load on main

test/browser/cu-viewer.spec.ts:213 fails under parallel load on main: #cuSeatBadge shows "You have control" where the test expects "Idle". Reproduced 16 of 16 with --repeat-each 8 --workers 8 on 28e7ba8.

