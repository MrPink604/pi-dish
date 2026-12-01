---
id: pd-wzgp
status: open
deps: []
links: []
created: 2026-12-01T19:52:26Z
type: bug
priority: 1
assignee: MrPink604
tags: [bot-workers]
---
# Bot workers: preserve per-worktree refs and HEAD reflog before cleanup

Round 1 #7, pd-u24f: session-worktree.ts removes a linked checkout after checking branch HEAD, but its HEAD reflog and refs/worktree/* can be the only references to detached commits. Verify reachability of these entries before removal; retain the checkout if uncertain.

