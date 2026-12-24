---
id: pd-n1kv
status: open
deps: []
links: []
created: 2026-12-24T23:27:24Z
type: task
priority: 3
assignee: MrPink604
tags: [vault]
---
# Vault picker: live search-as-you-type with debounce

src/browser/vault-picker.ts keeps the explicit Find button after feat/vault-fast-search reduced search latency to local in-memory bridge lookups. Add debounced live search-as-you-type (e.g. 100-150 ms debounce, minimum query length or immediate clear, cancelling stale responses) while keeping Find as a fallback.

