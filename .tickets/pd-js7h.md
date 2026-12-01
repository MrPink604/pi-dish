---
id: pd-js7h
status: open
deps: []
links: []
created: 2026-12-01T19:22:22Z
type: bug
priority: 3
assignee: MrPink604
tags: [reviews]
---
# Reviews: same-task lightbox close→inbox open→row tap skips history push

Astra round-2 review (feat/review-inbox, 21e03110..e358fedd), finding 3: when a lightbox close, an inbox open and a row activation all run in the same task (scripted), the inbox's history push is still waiting in afterBacks for the lightbox's Back to land when openRow runs, so openRow sees no inbox token and pushes no deck entry (src/browser/review-inbox.ts openRow/open; src/browser/history-traversal.ts afterBacks). Does not reproduce with real clicks, which land in separate tasks.

