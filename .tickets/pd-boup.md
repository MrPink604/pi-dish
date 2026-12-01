---
id: pd-boup
status: open
deps: []
links: []
created: 2026-12-01T19:29:18Z
type: task
priority: 2
assignee: MrPink604
tags: [bot-workers]
---
# Bot workers: clean remote worktrees on their owning host

Follow-up to pd-u24f. src/core/bot-runtime.ts receives peer-owned worktree metadata but has no owner-side cleanup operation. Retain remote trees until the owning host can verify stopped session identity, spawn provenance, linked checkout identity, a clean tree and merged HEAD; never apply a peer path to the hub filesystem.

