---
id: pd-mmas
status: open
deps: []
links: [pd-juac]
created: 2026-12-08T10:03:05Z
type: bug
priority: 2
assignee: MrPink604
tags: [security]
---
# /messages authorization doesn't pin the file it reads; authorize the opened source and read from the same descriptor (publication-handlers.ts:144–160 precedent)

Found in Astra round 1 on pd-97bj (5edbbc00). Pre-existing. server-app.ts:538–543,616; session-read-handlers.ts:490,515–525.

