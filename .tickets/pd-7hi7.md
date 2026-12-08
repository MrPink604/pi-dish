---
id: pd-7hi7
status: closed
deps: []
links: []
created: 2026-12-08T07:33:03Z
type: bug
priority: 1
assignee: MrPink604
tags: [security, private, shares]
---
# Security: public share token can retarget to a different private transcript

Pre-existing; surfaced by Astra review of pd-wq2a.

Share creation stores the caller's route id, not the resolved identity, and the public listener re-resolves it with partial matching, so the token can later serve another (private) transcript. Refs: src/core/publication-handlers.ts:123-151,184-196; src/core/shares.ts:63-78.

Fix: bind the token and its export cache to the resolved identity and source at creation; when the stored identity no longer resolves to that source, answer 404 rather than retarget.

