---
id: pd-7vpa
status: open
deps: []
links: []
created: 2026-12-24T09:38:22Z
type: bug
priority: 2
assignee: MrPink604
tags: [ci-flake, reviews]
---
# review-view.spec: 'a full review' sticks at Loading… for the raw log

test/browser/review-view.spec.ts:559 expects the 'Raw log' document note to read 'Shown up to 256 KiB; the rest was not loaded.' but it stays 'Loading…' (src/browser/review-deck.ts:442) for the whole 5 s. Failed 2 of 12 on main 80634d25 with --grep 'a full review: a stub' --repeat-each=12, and 2 of 12 on feat/prompt-predictions. Cause not investigated: a slow read, or a finished read whose result is never rendered, which users would see too.

