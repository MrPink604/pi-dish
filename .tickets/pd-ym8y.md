---
id: pd-ym8y
status: open
deps: []
links: []
created: 2026-12-01T20:38:34Z
type: task
priority: 2
assignee: MrPink604
tags: [reviews]
---
# Reviews: cross-tab localStorage persistence for review drafts

Slice 2a cut the localStorage move (Astra round 1 on 53261260); drafts stay in sessionStorage (src/browser/review-drafts.ts). Requirements before moving non-private drafts to localStorage so they survive PWA exit: (1) field-level writes: persist only fields the user changed, never whole snapshots; an idle tab or renderer must not overwrite an answer saved by another tab, nor recreate a cleared or pruned key (src/browser/review-deck.ts flushDrafts; app.ts pagehide). (2) Legacy migration safety: a new tab opening a review with no edits must not create a blank localStorage draft that shadows an older tab's sessionStorage answer, and a save must not remove the legacy copy unless the new write succeeded (storage:null must not delete it). (3) Known-public gating: write only for sessions known public; unknown or reclassified owners stay memory-only (review-deck.ts isPublicSession). (4) Purge copies when a session is later seen to be private. Add a pruning policy for drafts of reviews closed elsewhere.

