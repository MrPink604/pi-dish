---
id: pd-f1jj
status: open
deps: []
links: []
created: 2026-12-01T22:20:38Z
type: bug
priority: 3
assignee: MrPink604
tags: [reviews]
---
# Reviews: a submit, reject or dismiss POST has no client deadline

Astra round 2. review-deck.ts submitReview/resolveReview send without a timeout; a POST that never settles keeps the shared pending lock (now shared across the inline deck and the review view) forever, leaving the review read-only on every surface until reload. Add a deadline (request timeoutMs) and surface it as an uncertain send the user can retry with the same submission/resolution id.

