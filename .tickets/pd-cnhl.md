---
id: pd-cnhl
status: open
deps: []
links: []
created: 2026-12-24T09:45:39Z
type: task
priority: 3
assignee: MrPink604
tags: [session-files, perf]
---
# Session files: repeat lagging-leaf stall and remaining incremental-cache test gaps

Follow-up items from review of fix/long-session-stalls (session 01a2a729):

1. Repeat lagging-leaf stall (src/core/session-files.ts:723):
   After the first lagging read extends the cache entry to the physical tip, a second read at the same older leaf sees an unchanged file and a different leafId, triggering a full parse (1.5-2s on a ~660 MiB file; happens when two tabs/devices fetch around the same append or when navigated back to an older leaf).
   Suggested fix: retain the last { leaf, length } slice on CachedMessageData and serve it while the file is unchanged.

2. Remaining test coverage gaps from mutation review:
   - Re-checking the old prefix digest after a delta read observes file growth (readTailDelta, src/core/session-files.ts:676).
   - The 16 MiB delta cap (deltaSize > MESSAGE_BUFFER_LIMIT, src/core/session-files.ts:668).
   - Search-text approximate byte bump and eviction (readSessionSearchText, src/core/session-files.ts:819-825).
   - Wiring in src/core/server-app.ts:1109 (pushNotifier readMessages resolving findSessionSource(id) so OMP previews reuse omp-v1 cache entries).

3. Known nits left as-is unless they matter in practice:
   - A read that catches a half-written last line costs two full parses (src/core/session-files.ts:672, pre-existing; if needed later, extend up to the last complete newline).
   - Artificial-only edge case: lagging-leaf slicing can differ from a fresh parse if an entry with a missing parentId has that parent appended later (src/core/session-files.ts:711; no Pi or OMP writer produces this).

