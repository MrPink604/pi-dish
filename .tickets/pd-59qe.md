---
id: pd-59qe
status: open
deps: []
links: []
created: 2026-12-02T02:55:49Z
type: task
priority: 2
assignee: MrPink604
tags: [usage, bots]
---
# Usage: attribute bot workers to their bot

Bots' spawn_worker (src/core/bot-runtime.ts:1595-1698) runs 'sessions spawn' without a launch source, so no session-provenance launch names a bot: on beelink 0 of 246 launches and on desktop 0 of 408 have a bot as sourceSessionId. The worker->bot link exists only in each bot's durable memory (MemoryDoc.workers: sessionId, host). Workers therefore count as ordinary interactive sessions in Usage, unattributed. Fix: record the bot as the launch source (host-qualified, since workers often run on peers), then let /api/usage-summary (src/core/usage-feature-handler.ts) report per-bot worker subtotals from provenance on each host, and have the browser fold them under the bot row in the Bots section (src/browser/usage-view.ts usageBotsHtml) without moving them out of the session totals.

