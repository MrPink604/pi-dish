---
id: pd-8nhl
status: open
deps: []
links: []
created: 2026-12-01T21:58:11Z
type: task
priority: 3
assignee: MrPink604
tags: [reviews]
---
# Reviews: page layout fetches every bearer-peer shot eagerly

Astra round 1 #11 on feat/review-view-2b. In layout 'page' (review view) hydrateAuthMedia runs for every card, so a bearer-protected peer's shots are all fetched as blobs at once (src/browser/review-deck.ts hydrateAuthMedia/ensureAuthMedia). Fetch only visible ones (IntersectionObserver) with bounded concurrency.

