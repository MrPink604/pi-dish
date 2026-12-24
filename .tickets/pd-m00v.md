---
id: pd-m00v
status: closed
deps: []
links: []
created: 2026-12-24T11:40:24Z
type: task
priority: 2
assignee: MrPink604
tags: [perf]
---
# Session index: persist tryExtendIndexEntry growth past ~8 MiB

Slice 2 follow-up from perf/long-session-tail review: tryExtendIndexEntry (src/core/session-index.ts:508) updates meta/text/skills in memory without persisting to the NDJSON logs, so every restart re-parses all growth since the last full indexFile (300 MiB of growth takes ~1.8 s synchronously on restart, same as main). Persist the extended entry once growth passes ~8 MiB, and share chunked/async indexing for cold indexFile.

