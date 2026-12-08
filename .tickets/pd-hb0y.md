---
id: pd-hb0y
status: open
deps: []
links: []
created: 2026-12-08T03:02:50Z
type: task
priority: 2
assignee: MrPink604
tags: [perf]
---
# Perf: incremental per-block rolling hash for SSE deltas

src/core/stream-delta.ts:44-59,94-102 rehashes the entire message on every append (O(N^2) across a turn). Astra measured ~1.1 ms at 18 KiB, ~7.4 ms at 128 KiB, and ~31 ms at 512 KiB at 6x CPU throttle. Fix: cache per-block rolling FNV-1a hashes (extending only the appended bytes per block) and combine block hashes with block types and lengths on both server and client.

