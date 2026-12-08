---
id: pd-juac
status: open
deps: []
links: [pd-mmas]
created: 2026-12-08T11:08:13Z
type: bug
priority: 2
assignee: MrPink604
tags: [security, private]
---
# related/lineage and the cold Prime roster authorize an earlier source than they serve

From Astra round 1 on bc1ee6d2 (pd-ozdd). The relation and lineage handlers and the cold Prime roster path authorize one resolved source and then serve another, earlier one. Refs: src/core/session-relation-handlers.ts:94-105,154-166; src/core/session-read-handlers.ts:708-719; src/core/session-ownership.ts:747-753,791-797.

