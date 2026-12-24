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
1. [DONE] Multi-session persist batching: `scanSessions` now batches small >=8 MiB saves into one WAL flush up to `FLUSH_BYTES` (1 MiB, at least 1 session synchronously per scan) and defers additional huge sessions to `persistQueue` drained 1 per `setImmediate` tick (and drained synchronously on `flushIndex()`/`resetForTests()`). 5 × 3.8 MiB huge sessions crossing 8 MiB in one scan dropped from 276.5 ms sync stall to 63.8 ms.
2. [DONE] Large-corpus compaction stall: `compactText` now compacts `text.ndjson` non-blockingly in bounded time slices (`>= 1 MiB` and `>= 6 ms` per `setImmediate` yield; small `< 1 MiB` logs still finish synchronously in slice 0). Uses a single shared `srcFd` (reusing validated raw bytes when unchanged), captures concurrent flushed saves/deletes/re-indexes via `textLog.onFlushed` delta replay before atomic `renameSync`, leaves `I_old` untouched before rename for crash safety, and cleanly aborts/cleans `.tmp` on `flushIndex()`/shutdown/reset. Compaction sync stall dropped from 450 ms to 10.4 ms (115 MiB, max EL gap 19.0 ms) and from 721 ms to 11.2 ms (191 MiB, max EL gap 58.5 ms).
3. [LEFT OPEN - session-offset-index lane] Damaged-row first-read paging shift (src/core/session-offset-index.ts:528): paging can shift by one row on the very first read of a damaged toolResult before slow-parse rebuilds the index.
4. [LEFT OPEN - session-offset-index lane] Untested slowParseFiles guards in src/core/session-offset-index.ts: add focused tests for inode-change clear and the 64-file eviction cap.

