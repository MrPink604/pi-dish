---
id: pd-22bg
status: open
deps: [pd-pqtw]
links: []
created: 2026-12-03T08:08:13Z
type: task
priority: 2
assignee: MrPink604
tags: [bot-workers, direct-reports, tests]
---
# Bot direct reports: request-id dedup and forced-snapshot guard survive mutation

Mutating the report phase's request-id dedup (tx.submissionByRequest rerun path, worker-report:<dispatch>:<n>) or the forced-rollover snapshot guard (latestEntryId !== window[0].id in src/core/bot-runtime.ts rollover) leaves the suite green. Add a crash test that kills the runtime between the wake input's admission and the report commit and reopens it (one report, one card), and a race test where a direct write lands between the forced rollover's snapshot and its commit (the report is read once, in the handoff or after the head).

