---
id: pd-hc0l
status: open
deps: [pd-pqtw]
links: []
created: 2026-12-03T08:08:13Z
type: bug
priority: 2
assignee: MrPink604
tags: [bot-workers, direct-reports, mobile]
---
# Bot display: direct report preview gets only 32px at 390x844

At a 390x844 viewport the direct report card's summary preview is squeezed to about 32px beside the label (src/browser/bot-display.ts direct card). Give the preview its own second line on narrow widths and cover it in test/browser/bot-display.spec.ts.

