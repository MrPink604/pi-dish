---
id: pd-2q0n
status: open
deps: []
links: []
created: 2026-12-31T16:55:55Z
type: bug
priority: 2
tags: [relay, computer-use]
---
# Relay: a client leaving before headers leaves the peer's computer-use SSE open

src/core/relay-handlers.ts proxyToRemote ties the upstream response to the client only inside respond(), with res.on('close') added after the peer's headers arrive. If the client has already gone by then, 'close' has fired and the upstream /api/cu/stream stays open. Measured on origin/main 87e3f798 and on fix/hub-host-down-check: still open 16 s after the client left, with headers sent 2 s after the request. relayToHost's cancel() deliberately leaves a sent non-repeatable request running, so writes finish without their client; a sent GET outside REPEATABLE_READ_RE (cu/stream, sessions/:id/stream) should be destroyed instead.

