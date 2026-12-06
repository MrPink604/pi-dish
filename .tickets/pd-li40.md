---
id: pd-li40
status: open
deps: []
links: []
created: 2026-12-06T22:42:13Z
type: task
priority: 3
assignee: MrPink604
tags: [plan-limits, bots]
---
# Plan limits: draft usage pagination, endDraft capture, and now-relative slot pruning

Follow-up nits from feat/plan-limits review:
1. recordDraftUsage (src/core/bot-runtime.ts:3374) reads at most 32 entries from the rollover fork; paginate through all entries after afterEntryId so long draft tool-retry loops cannot truncate usage.
2. Drafts aborted via endDraft (src/core/bot-runtime.ts:3426, e.g. when user input arrives mid-draft) currently record no draft usage into BotMirror or idle-rollover.jsonl; capture any completed fork assistant calls after abort settles.
3. computeSessionStats (src/core/session-files.ts:884) calls prunePlanSlots (src/core/session-files.ts:863) relative to the session's newest slot timestamp rather than Date.now(), retaining obsolete slots on old sessions in memory.

