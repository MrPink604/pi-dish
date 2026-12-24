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
- (1) Linear growth >= 8 MiB written while pi-dish was down still runs synchronously in tryExtendIndexEntry (measured 159 MiB = 571 ms).
- (2) A future META_SCHEMA_VERSION bump shows header-only lightweightSessionInfo for >= 8 MiB sessions until their async re-index completes.
- (3) During a first cold index of a large session, hibernation could miss a cache window > 2h and `#ref` prompts could carry a short header id until indexed.
- (4) The 30 s pause cap (session-index.ts:741) is per yield, not per re-index, so non-stop opens of huge sessions can starve re-indexing (it recovers afterwards). Suggested: one pause budget of about 30 s per re-index.
- (5) The `.unref()` at session-index.ts:745 can let a script or test exit early while `waitForReindex()` is pending (24 of 160 fuzz runs). Suggested: remove it, since shutdown uses `process.exit`.
- (6) The 64-entry skill hold still gives wrong ranges with roughly 60 or more parallel calls in one message.
- (7) A failing file that shrinks below the async threshold keeps its placeholder row.
- (8) One untraced stall of about 0.8 s in the reviewer's 673 MiB HTTP case, on both branch heads (main stalls over 8 s).
- (9) Remaining untested/surviving guard mutations: the pause test uses `isOffsetIndexBuilding` as its own oracle, so it can't catch that function always returning false; 30 s cap removed; state-swap checks in the pause and cache loop; inode checks after the cache loop; hold size and `read`-only hold; failure state not cleared on commit or drop; descriptor not closed in `finally`.

