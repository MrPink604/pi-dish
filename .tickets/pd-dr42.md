---
id: pd-dr42
status: open
deps: []
links: []
created: 2026-12-01T19:52:26Z
type: bug
priority: 2
assignee: MrPink604
tags: [bot-workers]
---
# Bot workers: map canonical worktree path failures to request errors

Round 1 #12, pd-rgk6: resolveTargetRealPath may propagate raw EACCES/ENOENT as HTTP 500. Surface a useful 400 WorktreeError while continuing to refuse unsafe paths.

