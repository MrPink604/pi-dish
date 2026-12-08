---
id: pd-dmcd
status: open
deps: []
links: []
created: 2026-12-08T08:45:37Z
type: bug
priority: 2
assignee: MrPink604
tags: [security, private, sse]
---
# SSE: quarantine transport after rejected/unroutable switch for new locked attaches until identity re-established

pd-tzro retires attached locked readers on a rejected or unroutable session_switch, but the BridgeSession keeps its old identity, so a fresh locked stream on the old route still passes the gate and gets init (test/server.test.ts, 'unroutable' pd-tzro test). Quarantine the transport for new locked attaches until a hello or routable switch re-establishes its identity.

