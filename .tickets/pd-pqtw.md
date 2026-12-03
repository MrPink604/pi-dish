---
id: pd-pqtw
status: open
deps: []
links: []
created: 2026-12-03T08:25:23Z
type: task
priority: 2
assignee: MrPink604
tags: [bots, cost]
---
# Bots: direct worker reports (parked)

Branch: parked/direct-reports (a1ba0abd on top of 15e0e9f2; cut from landing after Astra's final round-2 BLOCK).

Goal: cut bot cost (bot cost slice 1). A worker spawned with report "direct" whose answer starts STATUS: done / SUMMARY: ... is shown to the user directly and placed in the bot's context without starting a bot turn, saving a wake per routine report.

Astra r1 (15e0e9f2): the 8,000-char guard saw text already clipped by sessions show; a failed parent turn stranded a queued report below the rollover threshold and drained it before the new head above it; the silent watch end after a direct report; stopReason length and misplaced header fields went quiet; no context budget for quiet reports.

Astra r2 (a1ba0abd): while a parked report waited its watch stopped polling, so of two answers 180 ms apart only the later was fetched (a needs-attention never woke the bot); a user follow-up overtook the parked report; a sessions wait that consumed it put it in the next request twice. A worker first seen closed with a fresh done answer went quiet. A missing stopReason went quiet (session-api.ts synthesizes stop); EXTRA: metadata before VERDICT: BLOCK hid the verdict; a U+00A0-only SUMMARY went quiet. After idle rollover the unread counter reset while the handoff carried the reports; the char budget is not token-safe (7,500 CJK chars admitted at 24.5k of 30k). --max-chars 0 full JSON overflowed the relay's 8 MiB stdout cap (bot-relay.ts) on a big thinking block: polls retried and at expiry a closed worker was reported still working and its answer lost.

Design note for next time: keep the delivery path IDENTICAL to normal reports (no parking, no separate watch or wait loop). Classify only at the moment the bot would be woken, and when in doubt wake.

