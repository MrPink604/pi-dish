---
id: pd-na0f
status: open
deps: []
links: []
created: 2026-12-01T20:06:03Z
type: task
priority: 2
assignee: MrPink604
tags: [bot-workers]
---
# Bot workers: cover and document discarded ignored build outputs on failed launch

Extend the failed-launch rollback test in test/session-worktree.test.ts with a fake npm that writes an ignored dist/ as well as node_modules/. Assert rollback and retry succeed and document that rollback of a verified fresh checkout discards ignored files.

