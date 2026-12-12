---
id: pd-qltb
status: open
deps: []
links: []
created: 2026-12-12T01:43:52Z
type: chore
priority: 3
assignee: MrPink604
tags: [perf, search]
---
# Search: batch cold reads and debounce overlapping scans (stage 2 of the search-memory work)

Cold search is about 20% slower end to end since the yielding change (566 to 722 ms on beelink); a burst of keystrokes queues several scans. Batch the cold reads, keep one file handle per log generation (r1 nit 4), and coalesce or cancel overlapping scans. Also list the later stages from the author's report.

## Design

Later stages: measure production heap, RSS and search latency on beelink before tuning limits; bound decoded text by bytes during sustained searches; move corpus scans off the request loop while preserving ranking, snippets, recall and append visibility.

