---
id: pd-x6mp
status: open
deps: []
links: []
created: 2026-12-24T12:38:01Z
type: task
priority: 3
assignee: MrPink604
tags: [perf]
---
# Files: file-mention preview synchronously parses whole transcript

Deferred out of slice 2 (perf/long-session-slice2): GET /api/sessions/:id/file-content and /file-raw call resolveMention (src/core/file-handlers.ts:85), which calls sync readSessionMessages(session) and blocks for multi-second parses on >16 MiB transcripts.

