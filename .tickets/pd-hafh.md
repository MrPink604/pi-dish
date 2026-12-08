---
id: pd-hafh
status: open
deps: []
links: []
created: 2026-12-08T11:08:13Z
type: bug
priority: 3
assignee: MrPink604
tags: [security, private]
---
# Legacy Pi claims turn a malformed sessionFile into null, so it bypasses the fail-closed check

From Astra round 1 on bc1ee6d2 (pd-ozdd). A legacy Pi bridge claim whose sessionFile is not a string becomes null in the live observation, so pathMayBePrivate sees no path rather than an unplaceable one. Refs: src/core/bridge-session.ts:134-139; src/core/session-ownership.ts:753-762.

