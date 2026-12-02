---
id: pd-sghi
status: open
deps: []
links: []
created: 2026-12-02T02:42:57Z
type: bug
priority: 2
assignee: MrPink604
tags: [reviews, privacy]
---
# Reviews: privacy verdict must look up the exact owner before the serving host is identified

src/browser/review-drafts.ts reviewSessionPrivacy normalizes a null host to the serving host's id and session-state.ts findSession falls back to an unqualified lookup, so while /api/host has not identified this host (e.g. it answers 503) a local session and a peer session with the same id can share evidence: a peer row reporting private makes the local public session private. With the purge cut (pd-c474) this can only skip a sessionStorage write, not delete one. Fix: key drafts, sightings and the verdict by an exact owner (host identity known, or the explicit endpoint), never an unqualified fallback. Astra round 2 finding 2 on fix/review-privacy.

