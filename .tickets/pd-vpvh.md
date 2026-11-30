---
id: pd-vpvh
status: open
deps: []
links: []
created: 2026-11-30T01:08:33Z
type: task
priority: 2
assignee: MrPink604
tags: [bot-workers]
---
# Bot workers: report 'final' mode

Deliver one report when the worker is settled AND has no background work. Needs lifecycle.backgroundWork exposed in /api/sessions/resolve (extensions/pi-dish-bridge/core.ts:1874-1898), with a fallback for older hosts. The first attempt in feat/report-modes was cut because its watch ended only on session stop or 24h timeout.

