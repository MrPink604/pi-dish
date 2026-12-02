---
id: pd-5f2o
status: open
deps: []
links: []
created: 2026-12-02T01:14:37Z
type: task
priority: 3
assignee: MrPink604
tags: [review, browser]
---
# Review view: open an unknown-kind exhibit through an authenticated download

src/browser/review-deck.ts renderExhibitRowHtml shows an exhibit kind this build cannot render (a later server's) as its name and kind only: the former Open link navigated to mediaUrl (app.ts reviewDeckOptions.mediaUrl), which carries privateUnlock whenever the tab holds an unlock, even for a public review (Astra 3b r1 B2). A safe Open needs a download that authenticates without putting the unlock in a navigated URL: fetch through options.request (bearer or unlock header) into a blob, then open or save the blob URL.

