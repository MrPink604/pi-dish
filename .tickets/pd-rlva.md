---
id: pd-rlva
status: open
deps: []
links: []
created: 2026-12-08T08:31:23Z
type: bug
priority: 2
assignee: MrPink604
tags: [security, private, rpc]
---
# Security: Pi RPC session can change privacy across a runtime replacement without a switch event

src/core/rpc-session.ts:222 keeps the child's stdout across a runtime replacement and :266-281 records the session file once at init. A /new inside an RPC child can move the session to another transcript, including a private one, with no session_switch, so SSE readers (pd-tzro) and the gate keep the old file. Re-read the file on replacement and emit or retire like a bridge switch.

