---
id: pd-0nbd
status: closed
deps: []
links: []
created: 2026-11-30T02:29:17Z
type: bug
priority: 2
assignee: MrPink604
tags: [bot-workers]
---
# Bot workers: runNpmCi process-group settlement and shutdown cleanup

src/core/session-worktree.ts: runNpmCi waits for 'close', so a grandchild holding stdout gets reported as 'timed out'; grandchildren can outlive a successful run; detached process groups survive server shutdown. Fix: settle on 'exit', kill -pid after exit, and track active detached process groups so server shutdown kills them.

