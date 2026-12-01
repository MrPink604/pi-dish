---
id: pd-vrta
status: open
deps: []
links: []
created: 2026-12-01T18:59:32Z
type: bug
priority: 3
assignee: MrPink604
tags: [reviews]
---
# Reviews: one slow or backed-off peer distorts the inbox

Astra round-1 review (feat/review-inbox, 21e03110), finding 9: one slow or backed-off peer distorts the inbox (src/browser/review-inbox.ts:91-98 pollAll awaits every host before publishing). Publish per host as each answers; treat an unavailable host as unavailable (keep or mark its rows) rather than removed; validate the response hostId against the polled host.

