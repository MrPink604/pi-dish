---
id: pd-r7hr
status: open
deps: []
links: []
created: 2026-12-01T22:20:38Z
type: bug
priority: 3
assignee: MrPink604
tags: [reviews]
---
# Reviews: view briefly shows a blank editable deck after an inline submit

Astra round 2 #3. After a successful inline submit (202), the shared pending lock is released (src/browser/review-deck.ts submitReview finally, ~953-958 closedHere/clearDraft) and app.ts settled (~1272) re-syncs the view, whose copy of the review is still 'open' with a cleared draft until the SSE update or inbox refresh arrives. Propagate the terminal receipt to every instance before releasing the shared lock.

