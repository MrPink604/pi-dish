---
id: pd-yq2p
status: open
deps: []
links: []
created: 2026-12-01T21:58:11Z
type: bug
priority: 3
assignee: MrPink604
tags: [reviews]
---
# Reviews: Open on a peer without by-id lookup

Astra round 1 #9 on feat/review-view-2b. The explicit deck (src/browser/review-deck.ts load, explicit branch) always fetches GET /api/reviews/:reviewId; an older peer without that route shows 'not available'. Use the session-scoped GET /api/sessions/:id/reviews/:reviewId when sessionId is known (inbox rows, Open ⤤, notifications) and reserve the by-id lookup, with its synchronous store scan on the server, for unresolved links (cold URLs).

