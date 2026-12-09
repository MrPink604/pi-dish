---
id: pd-0ie1
status: closed
deps: []
links: []
created: 2026-12-08T11:08:13Z
type: bug
priority: 2
assignee: MrPink604
tags: [security, private]
---
# The browser sends the PIN itself to every host that advertises privateUnlock, including during rotation; make unlock host-specific

From Astra round 1 on bc1ee6d2. The private-sessions client posts the raw PIN to each capable host (and on PIN rotation), so any peer learns the PIN. Unlock should be host-specific. Refs: src/browser/private-sessions.ts:56-62,108-114.

