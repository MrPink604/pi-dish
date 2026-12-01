---
id: pd-ih3b
status: open
deps: []
links: []
created: 2026-12-01T19:52:26Z
type: task
priority: 2
assignee: MrPink604
tags: [bot-workers]
---
# Bot workers: recognize squash-merged branches before safe worktree removal

Follow-up to pd-u24f: merge-base --is-ancestor cannot prove a squash merge. Define a conservative owner-side equivalence check and tests; keep content when verification is incomplete.

