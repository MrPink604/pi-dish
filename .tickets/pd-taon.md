---
id: pd-taon
status: open
deps: []
links: []
created: 2026-12-08T13:35:33Z
type: bug
priority: 4
assignee: MrPink604
tags: [reviews, ui]
---
# Reviews: returning to a token-peer session briefly shows the old deck with revoked blob shots, then blank shots

Found while deflaking pd-bbjq. Switching away from a bearer-peer session revokes the deck's shot blob URLs (review-deck.ts revokeAllMedia), but the retained transcript fragment keeps the old deck whose <img> still point at the revoked URLs. On return the restored deck shows the still-decoded images, then the deck re-renders with src-less <img> (mediaBlobs is empty) until ensureAuthMedia refetches, so the shots flicker blank. Cosmetic; a revoked URL whose decoded image was discarded would show broken until the re-render.

