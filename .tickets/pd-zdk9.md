---
id: pd-zdk9
status: open
deps: []
links: []
created: 2026-12-24T18:57:15Z
type: task
priority: 3
assignee: MrPink604
tags: [perf]
---
# Session index: ext4 compaction rename stall, chunked >=8 MiB extend, and SIGKILL .tmp cleanup

Follow-ups from Opus review of fix/session-index-leftovers (a26d8878):
(a) On ext4, compaction still stalls 170-335 ms at fs.renameSync(tmp, text.ndjson) because the kernel flushes dirty data before rename. Reviewer suggestion: async fdatasync of text.ndjson.tmp before the final abort check and delta replay, keeping srcFd open across the rename and closing it asynchronously afterwards.
(b) Linear growth >= 8 MiB between scans currently routes to a full chunked re-index (re-reading the whole file from offset 0) instead of a chunked incremental delta extend.
(c) SIGKILL during async compaction leaves text.ndjson.tmp on disk until the next compaction overwrites it (harmless to crash recovery, but occupies disk space until next compaction).

