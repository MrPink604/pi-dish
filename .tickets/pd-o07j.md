---
id: pd-o07j
status: open
deps: []
links: []
created: 2026-12-02T00:46:07Z
type: bug
priority: 2
assignee: MrPink604
tags: [review, browser]
---
# Review view: /page/ exhibits of a hub-proxied peer resolve on the hub

src/browser/app.ts reviewDeckOptions.pageUrl returns the bare /page/<token>/… path when the peer's base is the relative /hosts/<name> relay, so the hub (which proxies only /hosts/:name/api, server-app.ts:227) serves its own /page/ namespace: a peer's /page/ image 404s and a /page/ document row shows 'Could not load this document (HTTP 404)'. Asset exhibits (local files) are unaffected: they load through /hosts/<name>/api/…/media. Fix needs a relay route for peer pages or an /api-scoped page read.

