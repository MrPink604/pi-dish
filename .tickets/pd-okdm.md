---
id: pd-okdm
status: open
deps: []
links: []
created: 2026-12-01T21:58:11Z
type: bug
priority: 3
assignee: MrPink604
tags: [reviews]
---
# Reviews: view rich-text host and stream-update session matching

Astra round 1 #12 remainder on feat/review-view-2b. (a) Rich-text references inside a review rendered in the view resolve against the selected session's host (app.ts markdown: richText.format, contextHost ~app.ts:1286/1326) instead of the review's host. (b) applyUpdate in src/browser/review-deck.ts (explicit branch ~1468-1471) compares the update's session to the review's sessionId; compare against the owner's captured session instead so a reused id on another selection cannot match.

