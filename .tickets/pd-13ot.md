---
id: pd-13ot
status: open
deps: []
links: []
created: 2026-12-23T17:16:16Z
type: task
priority: 3
assignee: MrPink604
tags: [pages, private-sessions]
---
# Pages: page-card hardening left over from the security review

Left open by the security review of live page cards (Neon, 2026-12-23), all accepted for now:
- POST /api/pages (src/core/publication-handlers.ts createPage) answers a locked request that names a private session: 200 with card.private true, so it tells that the session exists and lets the caller add or replace its card. It cannot require the PIN, because a private session's own agent publishes through it.
- A private session's card keeps its two switches in localStorage 'pi-dish-page-cards' (src/browser/page-cards.ts prefs) under host and token, across locks. Private review drafts stay in memory.
- 'No internet' is weaker without Trusted Types (older Safari, Firefox): innerHTML, DOMParser and Range can still make a nested frame with its own RTCPeerConnection (src/browser/page-card-frame.ts LOCK). Only Chromium 158 and Chrome 159 were tested.
- A session moved into a private root by hand and unlinked by hand, with no request that looks at the card in between, leaves its card public: nothing saw it private, so card.private was never stored (src/core/page-cards.ts isPrivate).
- Publishing a private card's file again without --card prints a page link that answers 404 (the card stays).

- The "More below" cue under a long value (src/browser/page-cards.ts syncBar) can stay hidden when the value is proposed while the message list is hidden, until a resize, a scroll or a new value.
