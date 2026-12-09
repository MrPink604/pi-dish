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

Round-2 review nits (Astra, on d7e5927c), quoted:
- "an explicit clear undone before the first GET completes"
- "removing a staged file commits a history preview"
- "hidden or stale offers, and the sibling not notified on a send-time clear"
- "a stale snapshot on hosts without the capability"
- "quota failure plus a host refusal above 64 KiB leaving no durable copy"


## Notes

**2026-12-09T22:15:12Z**

Text-loss case from the B3 landing: a local draft that never reached the host (typed before sync existed, or offline) is replaced silently when the host holds a non-empty draft for that session. Should show the Use it / Keep mine offer instead of replacing silently.
