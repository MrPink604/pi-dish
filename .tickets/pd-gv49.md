---
id: pd-gv49
status: open
deps: []
links: []
created: 2026-12-24T23:52:59Z
type: task
priority: 3
assignee: MrPink604
tags: [vault]
---
# Vault search: cap per-URI length and strip control chars on hub bridge replies

src/core/vault-search.ts (decodeVaultSearchPayload) caps the uris array length at 64 entries but does not bound per-URI string length (e.g. 2048 chars) or strip control characters on replies received from the loopback bridge. Add per-URI length and control-char validation.

