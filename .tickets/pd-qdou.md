---
id: pd-qdou
status: closed
deps: []
links: []
created: 2026-12-24T17:29:47Z
type: task
priority: 3
assignee: MrPink604
tags: [omp, perf, ui]
---
# OMP activeLeafId: unreadable tail re-index, persist al flag, empty-branch UI note

Follow-up nits from pd-v5p6 review (1072580f):
(a) [DONE] src/core/session-index.ts — `hasStaleOmpLeaf` now returns `true` when `readSessionTailEntry` returns a non-record (last line >64 KiB or torn) or throws and the row has no `al: 1` flag, so the file re-indexes once and persists `al: 1`.
(b) [DONE] src/core/session-index.ts — a passed `hasStaleOmpLeaf` check queues the file in `alPending` (no immediate write or timer) and piggybacks up to 256 KiB per flush onto the next `flushLogs` (or clears all on `compactText`), avoiding a write burst while persisting `al: 1` across restarts.
(c) [DONE] UI — `/api/sessions/:id/messages` emits `emptyBranch: true` when `totalMessages === 0` and saved off-branch entries exist, and the transcript UI shows a plain empty-branch note (88445ca8, 5e587f3b).

