---
id: pd-y4qi
status: open
deps: []
links: []
created: 2026-12-01T22:20:38Z
type: bug
priority: 4
assignee: MrPink604
tags: [reviews]
---
# Reviews: late hydration restores the send-back reason but not its panel

Astra round 2 #6. The reject panel reopens from draft.rejectReason only when a review first loads (src/browser/review-deck.ts load loop ~1442-1443). When the saved draft hydrates later (public verdict after the first render), the reason is restored but the panel stays closed; open it whenever a rendered draft carries a reason.

