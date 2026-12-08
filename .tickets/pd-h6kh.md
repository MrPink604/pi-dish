---
id: pd-h6kh
status: open
deps: []
links: []
created: 2026-12-08T05:07:16Z
type: task
priority: 3
assignee: MrPink604
tags: [perf, sidebar]
---
# Sidebar: cheap revision check for session list polls

Negotiate an opt-in, skew-safe, peer-relay-safe revision/ETag check for 10 s All-tab /api/sessions?view=client polls (src/core/session-browse-handlers.ts, src/browser/host-session-loader.ts, src/browser/sidebar-lists.ts) that covers full history mutations (CLI/short-lived sessions never seen active, deletions, titles, ordering, usage) AND private-session unlock/lock visibility changes without returning stale child turnInProgress/capabilities or racing full loads. Keep the existing 10 s full view=client poll until this protocol is implemented.

