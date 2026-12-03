---
id: pd-ugko
status: closed
deps: []
links: []
created: 2026-12-03T07:30:50Z
type: bug
priority: 1
assignee: MrPink604
tags: [bridge]
---
# OMP bridge: ask forms and approvals stay TUI-only on OMP 19.4

OMP 19.4 gives each extension Object.create(sharedUI, {setWidget}) (runner #f). installUIWrapper (extensions/pi-dish-bridge/core.ts) assigned formDialog/askDialog/approve/select on that view, while the ask tool's ui is the shared object, so ask never reached the web (no extension_ui_request, no askPending) for any model. Reproduced with google/gemini-4-neon xhigh and anthropic/claude-opus-5-5 on omp 19.4.1.

