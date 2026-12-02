---
id: pd-sqnc
status: open
deps: []
links: []
created: 2026-12-02T02:55:49Z
type: task
priority: 3
assignee: MrPink604
tags: [usage, bots]
---
# Usage: per-bot daily trend and bot filter

The Bots section (src/browser/usage-view.ts usageBotsHtml) shows per-bot and per-model totals for the selected range only. Optional follow-up: a per-bot daily series (server: per-candidate usage.days for harnessId 'bot' in src/core/usage-feature-handler.ts) to chart bot spend over time, and a 'bots only / interactive only' toggle for the chart and KPIs.

