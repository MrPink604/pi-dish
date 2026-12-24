---
id: pd-2abr
status: open
deps: []
links: []
created: 2026-12-24T18:33:19Z
type: task
priority: 3
assignee: MrPink604
tags: [perf]
---
# Search text cache: remember oversize-skip per file version and test commit-unchanged guard

Follow-up nits from Part B review (21202222):
(a) src/core/session-offset-index.ts:814-839 — files whose extracted text exceeds maxSingle (768 MiB default) still collect up to maxSingle on every search before discarding it, holding searchAccumulating and blocking other sessions from caching meanwhile. Fix: remember on the OffsetIndex (for its current stats) that this file version exceeded maxSingle and skip collecting on subsequent searches.
(b) src/core/session-offset-index.ts:843 — add a focused test for the onValid commit-only-if-unchanged check (sameFile(index.stats, pendingCache.stats)).

