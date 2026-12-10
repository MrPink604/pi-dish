---
id: pd-fp8f
status: open
deps: []
links: []
created: 2026-12-10T18:21:52Z
type: bug
priority: 3
assignee: MrPink604
tags: [bots]
---
# Bots: review-gate note can land in the closed window when a reset follows a queued write

In src/core/bot-runtime.ts WorkerWatch.report, when a review-gate quiet write (kind bot.review-gate) is admitted into pi.inbox after a failed run with items still queued, a subsequent pi.reset write is placed in ID order after the queued note, leaving the note in the closed window. The reviewer ref still appears in the new window handoff's open workers list, so no reviewer is lost, but the note text itself is cut off.

