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

Deferred follow-ups from perf/long-session-slice2b review: (1) Linear growth >= 8 MiB written while pi-dish was down still runs synchronously in tryExtendIndexEntry (measured 159 MiB = 571 ms); (2) A future META_SCHEMA_VERSION bump shows header-only lightweightSessionInfo for >= 8 MiB sessions until their async re-index completes; (3) During a first cold index of a large session, hibernation could miss a cache window > 2h and #ref prompts could carry a short header id until indexed; (4) Remaining minor untested guards (e.g. pause 30s cap exhaustion, reset-during-pause exit, cacheEntries abort on state reset/inode mismatch).

