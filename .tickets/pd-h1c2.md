---
id: pd-h1c2
status: open
deps: []
links: []
created: 2026-12-01T18:59:32Z
type: bug
priority: 3
assignee: MrPink604
tags: [reviews]
---
# Reviews: some valid inbox row taps silently do nothing, and older taps can win

Astra round-1 review (feat/review-inbox, 21e03110), finding 7: some valid row taps silently do nothing, and older taps can win (src/browser/app.ts:877-885 openSessionTarget). Resolve the target through /api/sessions/resolve + ensureSession instead of the loaded sidebar rows, and guard with a navigation generation so only the latest tap navigates.

