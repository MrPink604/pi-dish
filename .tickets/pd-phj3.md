---
id: pd-phj3
status: closed
deps: []
links: []
created: 2026-12-09T12:12:15Z
type: bug
priority: 1
assignee: MrPink604
tags: [agy]
---
# agy: launch thinking level the model lacks fails the session start

Starting agy on gemini-pro-orchestrator-neon (Orchestrator (Neon), no thought_level option) at xhigh: the picker and POST /api/sessions/new offered the union ladder for a ladderless model (src/browser/new-session-options.ts, src/core/session-launch.ts:1048), AcpSession.setThinkingLevel skipped its check when nothing was offered (src/core/acp-session.ts), agy refused set_config_option and the relay exited 1.

