---
id: pd-o07j
status: open
deps: []
links: []
created: 2026-12-02T00:46:07Z
type: bug
priority: 3
assignee: MrPink604
tags: [review, browser]
---
# Review view: a peer's /page/ exhibits depend on the hub's artifact discovery

src/browser/app.ts reviewDeckOptions.pageUrl returns the bare /page/<token>/… path when the peer's base is the relative /hosts/<name> relay, so the front host serves the token. With a configured hub that works: the hub's /page/<token> fallback (relay-handlers.ts serveFleetArtifact → discoverOwner) finds the owning remote and relays the image or document. Asset exhibits (local files) are unaffected: they load through /hosts/<name>/api/…/media.

What is actually wrong is narrower: the read is resolved by token, not by the review's owning host. A token whose mapping was removed on the hub (DELETE /api/fleet-artifacts/<token>, which is not rediscovered) 404s there although the owner still serves the page and the review is reachable; and each token's first read waits on a fleet-wide discovery probe. Fix: read a review's /page/ exhibits through the owning host (a /hosts/<name> page relay or an /api-scoped page read), independent of the hub's public artifact map.
