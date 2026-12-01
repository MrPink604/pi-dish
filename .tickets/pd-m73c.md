---
id: pd-m73c
status: open
deps: []
links: []
created: 2026-12-01T21:58:11Z
type: bug
priority: 2
assignee: MrPink604
tags: [reviews, privacy]
---
# Reviews: Unlock in the review view is a global toggle

Astra round 1 #7 on feat/review-view-2b. The review view's Unlock (src/browser/review-view.ts unlock option -> app.ts privateSessions.toggle()) uses the global private-sessions toggle: unlocking for a review on host B can lock host A instead (toggle locks when any token is held). Needs a prompt-only, per-host unlock for the review's host. Also show the 'not available / unlock' note when a background reload (queueChanged refetch, credential change) 404s, not only on the first load.

