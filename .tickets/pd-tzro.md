---
id: pd-tzro
status: closed
deps: []
links: []
created: 2026-12-08T07:33:03Z
type: bug
priority: 1
assignee: MrPink604
tags: [security, private, sse]
---
# Security: open SSE stream follows a bridge session switch into a private session

Pre-existing; surfaced by Astra review of pd-wq2a.

An SSE stream opened (and gated) on a public session keeps forwarding after the bridge switches the live session (/new, resume, fork) into a private session. Refs: extensions/pi-dish-bridge/core.ts:2896-2922; src/core/session-stream-handler.ts:211-234.

Fix: end the stream before forwarding the switch destination's metadata, and require a freshly gated connection for the new session.

Also: revoking an unlock token (lock / PIN change) does not disconnect already-authorized private SSE, terminal or review-wait readers. Refs: src/core/private-access.ts:94-105; src/core/terminal.ts:165-184; src/core/review-handlers.ts:644-655.


## Notes

**2026-12-08T08:08:30Z**

Fixed: the SSE handler ends a stream whose switch destination the request may not read (privateSessions.refused on the destination route, plus the switch's own transcript path). Token revocation for already-authorized readers split to pd-wzmp.

**2026-12-08T08:31:23Z**

Astra round 1: retire locked readers on any unprovable transition (switch-first bridge ordering plus a 250 ms server hold for older bridges' projections, attach re-gate, same-id file moves, unroutable switches, every private root, relative paths fail closed). Follow-ups split out: unlock does not upgrade an open stream; Pi RPC replacement without a switch event.
