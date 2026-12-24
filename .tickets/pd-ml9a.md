---
id: pd-ml9a
status: open
deps: []
links: []
created: 2026-12-24T11:40:24Z
type: task
priority: 3
assignee: MrPink604
tags: [perf]
---
# Transcripts: offset-index follow-ups (sparse task pairing, gap catch-up, live leaf order, extreme files)

Deferred follow-ups from perf/long-session-tail review:
1. Sparse task pairing (src/core/session-offset-index.ts): a page with a task toolCall materializes every task node in the file (~320 ms vs ~13 ms per page; stalls <= 38 ms). Store task call/result ids in the index and materialize only paired rows.
2. Large-gap catch-up (src/core/session-offset-index.ts): catch-up across a huge skipped gap is slower (394-508 ms vs 25-37 ms, non-blocking).
3. Live leaf order (src/core/session-read-handlers.ts): liveTreeLeafId is queried before the async index build, so rows written during a cold open wait for catch-up (same gap on main). Build/refresh first, then query live leaf.
4. Extreme synthetic files: 1.2M tiny entries caused a 136 ms stall in resolveActiveNodes; a single 120 MiB line caused a 274 ms stall in JSON/line handling.
5. First open with uncached model pricing changes pricingRevision, so the next card publish rebuilds the index (835 ms, 37 ms stall).
6. Cold open on the 668 MiB transcript rose from ~0.6 s to ~0.7-0.8 s after adding the second `"parentId":` fast-path check.

