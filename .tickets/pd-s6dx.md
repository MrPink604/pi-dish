---
id: pd-s6dx
status: open
deps: []
links: []
created: 2026-12-01T20:38:34Z
type: bug
priority: 3
assignee: MrPink604
tags: [reviews]
---
# Reviews: lightbox history token can collide on Forward; issued token set is unbounded

src/browser/view-history.ts: lightbox tokens are a per-boot counter (piDishReviewLightbox: <n>, kept for older builds). Forward onto an entry tagged by an earlier boot can leave adjacent entries both tagged 1, so current() can match the wrong entry (also on main before 2a). Each layer's issued Set grows for the life of the window. Fix with a boot-scoped lightbox token (readable by older builds) and bound or prune issued tokens; add a fake-History unit case.

