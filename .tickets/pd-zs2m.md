---
id: pd-zs2m
status: open
deps: []
links: []
created: 2026-12-01T19:52:26Z
type: bug
priority: 2
assignee: MrPink604
tags: [bot-workers]
---
# Bot workers: recheck shutdown after worktree npm ci before session launch

Round 1 #11: prepareSessionWorktreeForLaunch does not re-check shutdown after npm ci. A closing server must not hand a prepared checkout to a new session; define shutdown/rollback ownership and test the in-flight boundary.

