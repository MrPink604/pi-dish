---
id: pd-p8k0
status: open
deps: []
links: []
created: 2026-12-06T21:59:09Z
type: task
priority: 2
assignee: MrPink604
tags: [plan-limits]
---
# Plan limits: passive Pi bridge after_provider_response header capture

Subscribe to Pi's after_provider_response event in extensions/pi-dish-bridge/core.ts to passively capture anthropic-ratelimit-unified-7d-* and x-codex-* weekly headers on direct Pi HTTP SSE turns (closes the Pi-only Codex visibility gap without extra upstream calls). Note reused Codex WebSockets do not emit HTTP headers.

