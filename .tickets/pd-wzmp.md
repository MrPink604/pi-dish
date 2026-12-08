---
id: pd-wzmp
status: open
deps: []
links: []
created: 2026-12-08T08:08:27Z
type: bug
priority: 2
assignee: MrPink604
tags: [security, private, sse]
---
# Security: revoking a private unlock does not disconnect already-authorized readers

Split from pd-tzro. Locking or changing the PIN revokes unlock tokens (src/core/private-access.ts:94-105), but a private SSE stream, terminal (src/core/terminal.ts:165-184) or review-wait long-poll (src/core/review-handlers.ts:644-655) authorized before the revocation keeps receiving the private session. pd-tzro re-checks only at a live session switch, against the stream's original request token.

