---
id: pd-julm
status: open
deps: []
links: []
created: 2026-12-08T13:40:48Z
type: bug
priority: 3
assignee: MrPink604
tags: [security, fleet]
---
# Artifact discovery broadcasts unmapped bearer tokens to peers and trusts the first 2xx responder as owner

From Astra round 1 on 1c28a1e5 (pd-thf6). An unmapped /share or /page token is HEADed on every configured remote, so each peer learns every token the hub is asked for, and the first 2xx/3xx claimant is recorded as the owner. Page-form answers and page comments then follow that mapping to the claimant. Use explicit owner mappings (recorded at creation or by POST /api/fleet-artifacts) and fail closed for unmapped tokens. Refs: src/core/relay-handlers.ts:929-972 (discoverOwner), 1123-1135 (ownerPageRelay).

## Acceptance Criteria

An unmapped token is never sent to a peer and 404s; form answers and comments relay only to an explicitly mapped owner. Deploy the browser-facing hub first.

