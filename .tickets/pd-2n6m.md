---
id: pd-2n6m
status: open
deps: []
links: []
created: 2026-12-08T08:45:37Z
type: task
priority: 3
assignee: MrPink604
tags: [prime, private, sse]
---
# Prime: include destination file in session switch event

src/core/prime-daemon.ts:215-217,233 emits session_switch without the destination transcript path, so SSE re-gating (pd-tzro) can only judge the claim. Carry the destination sessionFile like bridge switches do.

