---
id: pd-8d0a
status: open
deps: []
links: []
created: 2026-12-01T22:20:38Z
type: bug
priority: 3
assignee: MrPink604
tags: [reviews, privacy]
---
# Reviews: same-window Page link uses session privacy, not the review's restorable URL

Astra round 2 #5. The companion 'Page' link stays in the window when its session is known public (review-deck.ts pageLinkHtml ~340-343 via isPublicSession, app.ts ~492-493 same-window handler, publicSession ~1269-1270). Navigating away from the review view is only restorable when this review has a public ?review= URL; gate same-window navigation on that instead of session privacy.

