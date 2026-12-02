---
id: pd-6p6z
status: open
deps: []
links: []
created: 2026-12-02T02:55:49Z
type: bug
priority: 2
assignee: MrPink604
tags: [usage, bots]
---
# Usage: bot idle-rollover drafts are missing from usage

Idle-rollover drafts run in a durable fork (src/core/bot-runtime.ts startDraft/awaitDraft ~3410-3499); fork entries are never written to the bot's Pi-format mirror (src/core/bot-mirror.ts), so their model calls never reach the session index or the Usage tab. Only successful drafts leave token counts, in <bot>/idle-rollover.jsonl (draftCacheRead/Write/Input/Output, no cost/model); failed or refused drafts leave none. On beelink over the 7 days to 2026-12-02: 23 rolled-over drafts, ~2.66M cache read, ~0.25M cache write, ~108k output (roughly $5-7 at Opus rates). Fix: append the draft's assistant message (with usage, provider, model) to the mirror as a hidden/custom usage-only entry, or record per-call usage for fork turns in a bounded per-bot store the usage handler reads.

