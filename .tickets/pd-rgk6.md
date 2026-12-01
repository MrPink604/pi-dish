---
id: pd-rgk6
status: closed
deps: []
links: []
created: 2026-11-30T02:29:17Z
type: bug
priority: 2
assignee: MrPink604
tags: [bot-workers]
---
# Bot workers: refuse worktree.path inside any linked worktree or --separate-git-dir checkout

src/core/session-worktree.ts: worktree path validation refuses paths inside repoRoot/mainCheckout/.git, but a path inside another linked worktree or a --separate-git-dir main checkout is still accepted. Fix: run 'git worktree list --porcelain' and refuse any target at or under any listed worktree path.

