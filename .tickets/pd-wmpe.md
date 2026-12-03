---
id: pd-wmpe
status: open
deps: []
links: []
created: 2026-12-03T08:08:13Z
type: bug
priority: 2
assignee: MrPink604
tags: [bridge, omp]
---
# Bridge: skip UI hooks when ctx.hasUI === false

OMP's no-UI fallback is a module singleton, so the bridge can wrap it, and another headless runner in the same process then emits through the first bridge (core.ts:1556-1562). Pre-existing. Skip UI hook installation when ctx.hasUI === false; cover two headless runners in one process.

