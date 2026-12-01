---
id: pd-jr2w
status: open
deps: []
links: []
created: 2026-12-01T11:31:26Z
type: bug
priority: 3
assignee: MrPink604
tags: [mobile]
---
# Private sessions: composer drafts are persisted to localStorage

Composer drafts for private sessions are currently persisted to localStorage via src/browser/composer-drafts.ts (pre-existing behavior, unlike private review drafts and the PIN unlock token which stay in memory only). Decide whether private-session composer drafts should be kept in memory only or cleared on lock/unload.

