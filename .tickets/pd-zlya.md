---
id: pd-zlya
status: open
deps: []
links: []
created: 2026-12-08T10:03:05Z
type: bug
priority: 3
assignee: MrPink604
tags: [security]
---
# A locked private /messages read returns 404, an unknown session returns 200 empty; make them indistinguishable

Found in Astra round 1 on pd-97bj (5edbbc00). Pre-existing. private-session-handlers.ts:43–46.

