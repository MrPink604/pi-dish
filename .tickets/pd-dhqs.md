---
id: pd-dhqs
status: open
deps: []
links: []
created: 2026-12-01T11:11:14Z
type: task
priority: 2
assignee: MrPink604
tags: [mobile]
---
# Mobile: the drawer and the chat image/diagram lightboxes have no history entry; Back exits the PWA.

In standalone PWA mode on Android, opening the mobile sidebar drawer (src/browser/sidebar-query.ts / drawer-swipe.ts), chat image lightbox (src/browser/composer-images.ts), or mermaid/SVG diagram lightbox (src/browser/diagrams.ts) does not push a history entry, so pressing Android Back exits the PWA instead of closing the overlay. Follow the review-lightbox pushState/popstate pattern in src/browser/review-deck.ts.

