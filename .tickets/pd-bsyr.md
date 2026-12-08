---
id: pd-bsyr
status: open
deps: []
links: []
created: 2026-12-08T11:08:13Z
type: bug
priority: 3
assignee: MrPink604
tags: [security, private]
---
# Export writes HTML to a shared temp filename taken from an ID suffix; export and media links open bare URLs without the private unlock

From Astra round 1 on bc1ee6d2. Export builds its temp HTML path from a session-id suffix in the shared temp dir (collision/race). Export and media links are bare navigations that cannot carry the per-host private unlock. Refs: src/core/session-read-handlers.ts:746-751; src/browser/session-controls.ts:199-206; src/browser/app.ts:172-176.

