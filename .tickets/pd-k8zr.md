---
id: pd-k8zr
status: open
deps: []
links: []
created: 2026-12-01T18:59:32Z
type: bug
priority: 3
assignee: MrPink604
tags: [reviews]
---
# Reviews: inbox revalidation does repeated catalog work

Astra round-1 review (feat/review-inbox, 21e03110), finding 8: revalidation does repeated catalog work (src/core/review-handlers.ts:519-528 inbox loop calls sessionKnown/privateRefused/sessionName per session; src/core/server-app.ts:720-723 reviewSessionName scans catalog.getActiveSessions() per call). Take one request-scoped catalog snapshot per inbox request.

