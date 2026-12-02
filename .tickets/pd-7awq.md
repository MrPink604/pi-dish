---
id: pd-7awq
status: closed
deps: []
links: []
created: 2026-12-02T01:28:50Z
type: bug
priority: 1
assignee: MrPink604
tags: [privacy, reviews]
---
# Reviews: image URLs carry the tab's privateUnlock token, even for public reviews

src/browser/app.ts reviewDeckOptions.mediaUrl wraps every review asset URL with privateSessions.withUnlock (private-sessions.ts withUnlock appends ?privateUnlock=<token> whenever the tab holds an unlock for that host), and review-deck.ts shotUrl uses it for the inline/grid <img src> and the lightbox <img src>. So with the host unlocked, the unlock credential sits in image URLs (history-free but visible in the DOM, devtools, server/proxy logs and any copied image address), for public reviews too. Pre-existing on origin/main 7f8775d6 (quick decks); full reviews (slice 3) inherit it. Fix: never add privateUnlock to review asset URLs for public reviews; for a private review fetch the asset with the x-pi-dish-private-unlock header into a revocable blob URL (as ensureAuthMedia does for bearer hosts) and use that blob for both the grid and the lightbox. The expected-failure browser test 'review images never carry the tab's unlock' in test/browser/review-view.spec.ts pins the expected behavior; drop its test.fail when fixed. Found in Astra review of slice 3b r2.

