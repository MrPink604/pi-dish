---
id: pd-3kdc
status: open
deps: []
links: []
created: 2026-12-01T20:06:03Z
type: task
priority: 2
assignee: MrPink604
tags: [bot-workers]
---
# Bot workers: distinguish unreachable peers from authoritative worker not-found

Determine what sessions resolve returns for a worker on an unreachable peer. Verify transient loss cannot mark a silent worker closed; assess requiring a second authoritative not-found and add a regression.

