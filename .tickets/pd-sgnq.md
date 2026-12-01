---
id: pd-sgnq
status: open
deps: []
links: []
created: 2026-12-01T19:22:22Z
type: bug
priority: 3
assignee: MrPink604
tags: [reviews]
---
# Reviews: failed first inbox poll clears another window's app badge

Astra round-2 review (feat/review-inbox, 21e03110..e358fedd), nit 5: a rejected first poll still reaches publish() with no entries and releases the launcher hold, so renderBadges() calls navigator.clearAppBadge() and wipes a badge another window set (src/browser/review-inbox.ts pollAll/renderBadges). Keep the launcher held until at least one host actually answers.

