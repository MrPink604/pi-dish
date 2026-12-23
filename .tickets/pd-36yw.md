---
id: pd-36yw
status: open
deps: []
links: []
created: 2026-12-23T12:37:17Z
type: task
priority: 3
assignee: MrPink604
tags: [agy]
---
# agy: surface a turn whose stream stalls with no output

Session d363e717 (desktop 2026-12-23 12:11 UTC, agy 1.6.3): agy received session/prompt, opened streamGenerateContent and sent session_info_update, then emitted nothing for 150 s until the client closed it; the mirror keeps an empty aborted assistant message. agy/backend fault, but pi-dish shows only a spinner. Consider a notice after N s with no agent output during a turn (src/core/acp-session.ts).

