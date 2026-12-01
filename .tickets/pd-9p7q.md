---
id: pd-9p7q
status: open
deps: []
links: []
created: 2026-12-01T22:20:38Z
type: task
priority: 3
assignee: MrPink604
tags: [reviews]
---
# Reviews: resolve cold review links under old CSS instead of the inbox fallback

Astra round 2 #2 full fix. When the review view's takeover CSS is missing (new JS, old CSS), src/browser/app.ts reviewView fallback opens the inbox with a 'Reload pi-dish' toast for cold links and notifications whose host or session is not yet known. Await fleet readiness, resolve the review by exact inbox listing or an authorized by-id lookup, then open it inline at its session.

