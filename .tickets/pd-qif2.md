---
id: pd-qif2
status: open
deps: []
links: []
created: 2026-12-25T08:01:14Z
type: bug
priority: 3
assignee: MrPink604
tags: [perf, tree]
---
# Tree: walkBranchTree overflows call stack on deep unbranched sessions

src/core/helper-tree.ts:15-26 recursively walks children in walkBranchTree, overflowing the call stack on an unbranched ~50,000-message session (called by src/core/pi-sdk.ts:381, src/core/session-read-handlers.ts:360, and extensions/pi-dish-bridge/core.ts:575). Convert walkBranchTree to an iterative explicit stack traversal. (Note: the large Pi export V8 string-limit failure is already tracked in pd-b949.)

