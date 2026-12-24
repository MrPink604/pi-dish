---
id: pd-qdou
status: open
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
(c) [LEFT OPEN - UI lane] UI — a session whose active branch is empty (activeLeafId: null, matching omp) shows no messages. Add a short 'active branch is empty' note in the UI.

## Progress

- Only (c) is done: `/api/sessions/:id/messages` emits an optional `emptyBranch: true` flag when `totalMessages === 0` and saved off-branch entries exist, and the transcript UI shows a plain empty-branch note.
- Parts (a) and (b) in `src/core/session-index.ts` remain open for the separate worker.

