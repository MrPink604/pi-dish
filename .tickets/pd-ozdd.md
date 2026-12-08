---
id: pd-ozdd
status: closed
deps: []
links: []
created: 2026-12-08T10:03:05Z
type: bug
priority: 1
assignee: MrPink604
tags: [security]
---
# HTTP private gate checks only the declared harness's private root; apply the all-roots check (as SSE does at server-app.ts:1282–1286) and fail closed on unplaceable paths

Found in Astra round 1 on pd-97bj (5edbbc00). Pre-existing. server-app.ts:510–518,538–543; session-source.ts:148–158.

