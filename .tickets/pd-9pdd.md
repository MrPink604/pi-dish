---
id: pd-9pdd
status: open
deps: []
links: []
created: 2026-12-31T17:00:12Z
type: bug
priority: 2
assignee: MrPink604
tags: [security, sessions, search]
---
# Search: a transcript made private mid-search still returns its old row, snippet and count

GET /api/search and GET /api/sessions?q= yield while scoring rows. If a transcript is moved into private storage after its row was read, a locked request still gets that row, its snippet and its count.

visibleTo (src/core/session-browse-handlers.ts) checks access again after the last await, but by the path the row was built with. The old public path stays public after the move, so the row passes. A revoked unlock is handled; a moved file is not. Older builds without visibleTo do the same.

Bound: one request, and only content that was public when the search started.

## Design

After the last await, drop a returned row whose sessionFile no longer exists, or look the id up again and use its current path. Check only rows being returned, not the whole corpus. Counts (total, hiddenByScopes, hiddenByAutomation) need the same rule.

