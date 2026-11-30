---
id: pd-xeo2
status: open
deps: []
links: []
created: 2026-11-30T03:46:04Z
type: bug
priority: 2
assignee: MrPink604
tags: [alerts]
---
# Alerts: an unroutable alert (Fleet paused or missing) makes the whole batch 503, holding back mapped alerts

In src/core/alert-intake.ts handleWebhook, if any single alert in a batch resolves to no active target bot (e.g. Fleet is paused/retired/missing while other alerts map to active host bots), the entire batch returns 503 before mutating state. Suggested fix: process and deliver routable alerts in the batch, leave unroutable alerts' state untouched, and still return 503 so the sender retries the unroutable ones (while already-delivered routable ones dedupe on retry).

