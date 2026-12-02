---
id: pd-nbeg
status: open
deps: []
links: []
created: 2026-12-02T01:14:37Z
type: bug
priority: 3
assignee: MrPink604
tags: [review, browser]
---
# Review view: relative links and images in a /page/ document resolve against /

src/browser/review-deck.ts docHtml renders a document exhibit's markdown into the review view, so a relative link or image in a document served from /page/<token>/notes.md resolves against the app's / instead of /page/<token>/ (and for a peer document, against this host instead of the peer's page URL). Resolve relative href/src against the document's own URL (options.pageUrl(host, item.url)) when rendering; local asset documents have no base and should leave relative links inert. Astra 3b r1 B3.

