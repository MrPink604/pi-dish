---
id: pd-8zc6
status: closed
deps: []
links: []
created: 2026-12-24T12:10:42Z
type: bug
priority: 2
assignee: MrPink604
tags: [perf]
---
# Transcripts: offset-index fast path 500 on toolResult cut off at '}'

From perf/long-session-tail round-2 review (planned for slice 2): a toolResult line >512 B cut off right at a '}' can pass TOOL_RESULT_FAST_RE (src/core/session-offset-index.ts:206) without a second '"parentId":'. Materializing that row throws StaleIndexReadError (:461, :506), each of the 3 retries rebuilds the same index with the fast path, and the request returns 500 where main skips the corrupt line and shows the session. Recovers after a crash once the next entry is appended; persists while the damaged row is on the requested page if the writer continued from it. Suggested fix: on StaleIndexReadError, remember the file and disable the fast path for its rebuild.

