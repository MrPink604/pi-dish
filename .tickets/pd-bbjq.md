---
id: pd-bbjq
status: closed
deps: []
links: []
created: 2026-12-02T02:55:09Z
type: bug
priority: 3
assignee: MrPink604
tags: [tests, reviews]
---
# Tests: review-deck bearer-peer test reads shot srcs outside its readiness poll

test/browser/review-deck.spec.ts:726-733 polls until both shots are complete blob URLs, then reads img.src in a separate evaluate; a deck re-render in between leaves one src empty and the revoke assertion fails with Expected value "" (~1-3% of runs; 1/100 on d4dc2311, 3/90 with the round-3 fix, seen once in a full test:browser run). Fix: return the src list from the poll itself, or find and pin the re-render.

