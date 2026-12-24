---
id: pd-uned
status: open
deps: []
links: []
created: 2026-12-24T15:53:15Z
type: task
priority: 3
assignee: MrPink604
tags: [perf]
---
# Session index: Slice 2b follow-ups (large offline growth, schema migration preview, first-index edge cases, minor guards)

Deferred follow-ups from perf/long-session-slice2b review:
- (1) [DONE] Linear growth >= 8 MiB written while pi-dish was down now returns null in `tryExtendIndexEntry` and queues background async re-index (159 MiB offline linear growth sync stall dropped from 645 ms to 9.8 ms, max async gap 8.1 ms).
- (2) [LEFT OPEN] A future META_SCHEMA_VERSION bump shows header-only lightweightSessionInfo for >= 8 MiB sessions until their async re-index completes. Reason left: old-schema rows cannot enter `infos` without polluting `/api/usage-summary` (explicitly guarded by test); splitting display-only preview from usage-bearing `infos` touches catalog/usage callers and is not tiny.
- (3) [LEFT OPEN] During a first cold index of a large session, hibernation could miss a cache window > 2h and `#ref` prompts could carry a short header id until indexed. Reason left: only occurs briefly on the very first cold index of an unindexed >= 8 MiB file; fixing requires out-of-index tail/name scanning across hibernation and ref callers (not tiny).
- (4) [DONE] Pause cap is now one shared 30 s budget per `runAsyncReindex` call instead of per yield.
- (5) [DONE] Removed `.unref()` from the pause `setTimeout` in `yieldReindex` so scripts awaiting `waitForReindex()` do not exit early.
- (6) [LEFT OPEN] The 64-entry skill hold still gives wrong ranges with roughly 60 or more parallel calls in one message. Reason left: properly fixing unbounded parallel calls requires carrying open `read` toolCall metadata in `SkillState` in `skill-mining.ts` rather than raising a raw entry buffer cap (not tiny).
- (7) [DONE] A failing file that shrinks below the async threshold clears `reindexFailed` (both on scan/search and in `runAsyncReindex`'s catch) so it no longer keeps a deferred placeholder row.
- (8) [TRACED -> pd-7r93] Traced the ~0.8 s HTTP stall on both branch heads: `src/core/pi-sdk.ts:99` (`getSDK()` dynamic ESM `import('@earendil-works/pi-coding-agent/dist/index.js')` via `server-app.ts:1639` `warm` -> `getAvailableModels()` -> `getCostMap()`) stalls the event loop 911–1044 ms even with 0 sessions; additionally `src/core/session-offset-index.ts:322` (`resolveActiveNodes`) stalls 401–433 ms on a 673 MiB / 471k-line file. `session-index` async re-index itself stayed <= 53 ms max gap. Ticketed in `pd-7r93`.
- (9) [DONE] Added tests killing all listed surviving guard mutations (independent pause oracle, shared 30 s budget & cap, `.unref()` child-exit guard, state-swap in pause and cache loop, inode/drop check in cache loop, skill hold size and `read`-only hold, failure clear on commit and drop, fd close in `finally`).

