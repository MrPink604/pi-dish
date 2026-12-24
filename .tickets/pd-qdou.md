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
(a) src/core/session-index.ts:527 — hasStaleOmpLeaf treats an unreadable tail (last line >64 KiB or torn) as healthy, so an old wrong pre-deploy search row stays wrong until the file grows. Fix: if the tail is unreadable and the row has no al flag, re-index once.
(b) src/core/session-index.ts:532 — a passed hasStaleOmpLeaf check sets activeLeafChecked only in memory, so every restart re-reads all healthy OMP tails (~60-70 ms for ~1,300 files). Fix: persist the al: 1 flag at the next flush.
(c) UI — a session whose active branch is empty (activeLeafId: null, matching omp) shows no messages. Add a short 'active branch is empty' note in the UI.

## Progress

- Only (c) is done: `/api/sessions/:id/messages` emits an optional `emptyBranch: true` flag when `totalMessages === 0` and saved off-branch entries exist, and the transcript UI shows a plain empty-branch note.
- Parts (a) and (b) in `src/core/session-index.ts` remain open for the separate worker.

