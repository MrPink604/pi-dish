---
id: pd-uxb2
status: closed
deps: []
links: []
created: 2026-12-24T13:34:39Z
type: bug
priority: 2
assignee: MrPink604
tags: [perf]
---
# Session index: failed compaction repeatedly re-flushes unsaved growth to text.ndjson

Found in Slice 2 Part A review (e7abdbe5), to be fixed at the start of 2b:
1. When compaction is due but keeps failing (e.g. read-only index directory or ENOSPC for a second copy of the log), text.ndjson still grows on every save because the pre-compaction flush (src/core/session-index.ts:614-621) writes every session with unsaved growth and ignores lastAttemptSize (reproduced: 152.6 MiB in 40 steps, 0 on main).
Suggested fix: when compact() fails, remember ~2x the current deadBytes and have needsCompaction() (src/core/session-index.ts:338) return false until deadBytes passes that mark; clear on success; unlink the leftover .tmp file on failure.
2. Add guard tests for two surviving mutations from Part A review:
- a successful meta save wrongly treated as a failure (clearing/updating persistedSize/lastAttemptSize on ok=true)
- metaLog.discardBuffer called without failed=true after a textLog flush failure.

