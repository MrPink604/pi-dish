---
id: pd-9odg
status: open
deps: []
links: []
created: 2026-12-24T18:20:53Z
type: task
priority: 3
assignee: MrPink604
tags: [ui, perf]
---
# Browser: cancel superseded in-session /search fetch on new query or close

In src/browser/session-search.ts:52-63, run() bumps sequence and ignores stale responses from an earlier /api/sessions/:id/search request, but never aborts the superseded HTTP request via AbortController. On very large transcripts, rapid queries leave old server-side chunked scans running until completion even though the server already supports aborting on client disconnect (withResAbort in src/core/session-read-handlers.ts). Pass an AbortSignal from session-search.ts run() and abort the previous controller when a newer query starts, when close()/reset() runs, or on session switch.

