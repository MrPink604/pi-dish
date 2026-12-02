---
id: pd-nbms
status: closed
deps: []
links: []
created: 2026-12-02T00:13:10Z
type: task
priority: 1
assignee: MrPink604
tags: [review, browser]
---
# Review view: slice 3b, render full reviews in the browser

Slice 3a (server, agent API, CLI) shipped mode:"full" reviews behind ?modes=full. Until 3b lands no browser can open one: the per-session list and stream leave them out, get/lookup answer without cards, and the inbox shows 'Reload pi-dish to open' (src/browser/review-deck-data.ts KNOWN_REVIEW_FEATURES is empty). Scope (design §4.11, neon slice 3): add 'full' to KNOWN_REVIEW_FEATURES; send modes=full on GET /api/sessions/:id/reviews, GET /api/reviews/:id, the session stream URL (message-stream.ts) and submit/reject/dismiss; decodeCard must keep 0-question cards of a full review; inline chat stub (title, summary, counts, Open review) instead of a stepper; review view: summary, section strip with done state, image grid to 12 (2 columns on a phone), collapsed document rows rendering markdown with a 256 KiB streaming read cap (asset docs are text/plain from the media route; /page/ docs are not size-checked at creation), unknown-kind file row with Open; inbox Full chip and summary (InboxReview.mode/summary/media already served). Acceptance per design slice 3: 390x844 E2E bot full review 8 sections, 20 images, 1 doc; old-JS skew; peer host via /hosts/<name>.

