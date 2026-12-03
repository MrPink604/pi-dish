---
id: pd-r7jt
status: open
deps: [pd-pqtw]
links: []
created: 2026-12-03T08:08:13Z
type: bug
priority: 2
assignee: MrPink604
tags: [bot-workers, direct-reports]
---
# Bot display: a quoted worker name exposes the raw report header

The report heading parser in src/browser/bot-display.ts:133,165 matches the worker name with a pattern that stops at the first quote, so a worker named with a '"' renders the raw '[worker report] ...' header instead of the card label. Parse the name from the mirror details (data.name) rather than the text, or escape-aware matching.

