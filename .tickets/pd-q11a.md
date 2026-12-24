---
id: pd-q11a
status: open
deps: []
links: []
created: 2026-12-24T13:23:26Z
type: task
priority: 2
assignee: MrPink604
tags: [perf]
---
# Session index & offset index: Part A follow-ups (compaction stall, batch saves, damaged-row shift, slow-parse cap tests)

Follow-ups from Slice 2 Part A review (bec9537a):
1. Multi-session persist batching: several huge sessions crossing the 8 MiB save threshold in the same scan take 83-97 ms synchronously (5 sessions).
2. Large-corpus compaction stall: compactText takes 0.68 s on a 120 MB text.ndjson and 0.97 s on 200 MB, now also triggered by ordinary live growth (est. once per ~400 MiB of live growth on a 200 MB index). Make compaction incremental/non-blocking or decouple from synchronous scanSessions.
3. Damaged-row first-read paging shift (src/core/session-offset-index.ts:528): paging can shift by one row on the very first read of a damaged toolResult before slow-parse rebuilds the index.
4. Untested slowParseFiles guards in src/core/session-offset-index.ts: add focused tests for inode-change clear and the 64-file eviction cap.

