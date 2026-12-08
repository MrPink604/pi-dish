---
id: pd-rfp1
status: open
deps: []
links: []
created: 2026-12-08T08:31:23Z
type: bug
priority: 2
assignee: MrPink604
tags: [private, sse, browser]
---
# Private sessions: unlocking a tab does not upgrade its open SSE stream

Astra pd-tzro finding 6. The selected session's EventSource carries the privateUnlock query it was opened with (src/browser/message-stream.ts:157-169); unlocking in that tab (src/browser/private-sessions.ts:55-65) mints a token but leaves the stream on its locked URL, so the next private switch retires it (pd-tzro) instead of following. Reopen the selected stream after this tab unlocks.

