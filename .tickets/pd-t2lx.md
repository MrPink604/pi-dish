---
id: pd-t2lx
status: open
deps: []
links: []
created: 2026-12-09T21:30:56Z
type: task
priority: 3
assignee: MrPink604
tags: [drafts]
---
# Drafts: server-held composer draft follow-ups

Deferred from the server-drafts review (feat/server-drafts).
- A peer whose descriptor arrives after the session was opened misses the initial draft load (src/browser/app.ts remote.target gates on hostSupportsCapability at load time; the next focus/visibility load catches up).
- A save that fails while the host is unreachable is not retried on reconnect (src/browser/composer-draft-sync.ts put ignores transport errors; the next edit, focus or visibility retries).
- Deleting a parent session does not remove its descendants' drafts (src/core/server-app.ts DELETE /api/sessions/:id calls composerDrafts.removeSession for the route only; the 30-day prune covers them).
- A fresh Prime root with no JSONL header yet gets 404 from /api/sessions/:id/draft (sessionKnown in src/core/server-app.ts misses primeLiveSession).
- Privacy is fixed at launch (the file's root), so there is no transition hook: if a session's file is ever moved into a private root, its stored draft in ~/.pi/dish/drafts stays until deletion or prune (the routes already refuse it).

