---
id: pd-0sew
status: open
deps: []
links: []
created: 2026-12-01T22:20:38Z
type: task
priority: 3
assignee: MrPink604
tags: [reviews, tests]
---
# Reviews: checked-in tests for review view mutation survivors

Astra round 2 mutation run on the review view: 9 survivors. Add tests that fail when each is removed: deck field-id scoping (idScope), teardown flushes (show/close flushDrafts, pagehide and companion-link flushes of the view deck), send-back reason hydration (rejectOpen from draft), host-qualified pending keys (busyKey host part), restored-draft rendering (draftId in deckRenderKey), and the submit-409 'Already answered elsewhere' toast.

