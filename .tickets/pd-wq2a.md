---
id: pd-wq2a
status: closed
deps: []
links: []
created: 2026-12-08T06:35:27Z
type: bug
priority: 1
assignee: MrPink604
tags: [security, private]
---
# Security: private session gate and handlers resolve session IDs differently

Pre-existing security bug surfaced by Astra round-1 review of slice 4 (affects existing /api/sessions/:id/* endpoints).

Refs:
- src/core/server-app.ts:522-537 (isPrivateSession / privateSessions.sessionGate)
- src/core/session-read-handlers.ts (findSessionSource(req.params.id))

Finding 1 (BLOCKER, pre-existing):
The private session gate canonicalizes an encoded Pi ID before lookup (routeIdentity -> routeSessionId -> findSessionSource(canonical)) while route handlers resolve the original req.params.id; one lookup allows partial matches while the other is exact. With overlapping public/private historical IDs, the gate can approve a public source while the handler resolves and reads the private one.

Required fix:
Resolve the session source ONCE per request, authorize that resolved source in the private session gate, and pass the authorized source through to the handler (so the gate and every handler operate on the exact same resolved SessionSource).

