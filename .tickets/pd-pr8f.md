---
id: pd-pr8f
status: open
deps: []
links: []
created: 2026-12-03T08:08:13Z
type: bug
priority: 3
assignee: MrPink604
tags: [bridge, omp]
---
# Bridge: uiMethodOwner should skip accessor descriptors

uiMethodOwner reads accessor properties: a getter-only method is read before the assignment fails, a throwing getter escapes, and a setter can run (core.ts:902-907,918-935). Skip accessor descriptors (only wrap data properties holding functions).

