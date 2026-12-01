---
id: pd-u24f
status: closed
deps: []
links: []
created: 2026-11-30T01:46:35Z
type: task
priority: 2
assignee: MrPink604
tags: [bot-workers]
---
# Bot workers: clean up spawn_worker git worktrees on close

Add optional or automatic cleanup of git worktrees created by spawn_worker (src/core/session-worktree.ts, src/core/bot-runtime.ts) when a worker session closes, after verifying clean/merged state so unmerged commits or uncommitted edits are never lost. Persist worktree metadata (repoRoot, path, branch) on WorkerRecord or launch provenance and run git worktree remove on the owning host.

