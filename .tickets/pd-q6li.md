---
id: pd-q6li
status: open
deps: []
links: []
created: 2026-12-01T20:06:03Z
type: task
priority: 2
assignee: MrPink604
tags: [bot-workers]
---
# Bot workers: explain worktree cleanup refusal on platforms without procfs

Add a platform/availability guard in removeCheckedCheckout for the /proc cwd scan. Keep the worktree and report why process usage cannot be verified instead of surfacing a raw filesystem error.

