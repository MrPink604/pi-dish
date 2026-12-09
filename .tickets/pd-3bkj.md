---
id: pd-3bkj
status: open
deps: []
links: []
created: 2026-12-09T07:18:37Z
type: bug
priority: 2
assignee: MrPink604
tags: [security, private]
---
# Private: PIN host-scoping follow-ups

Follow-ups from Astra's round 1 review of pd-0ie1 (host-specific PIN unlock):
1. Rotating host A's PIN reloads the page and drops host B's token and private view: revoked() invalidates every private view. Pass the revoked host into view invalidation so only A's views go.
2. Settings: a late response after a host switch leaves the current-PIN field hidden, or a late save clears the newly selected host's fields. Track loads and saves per host.
3. Bind each PIN submission to the displayed host id and base, and have the hub re-check the /hosts/:name route binding against live relay-alias reassignment, so a renamed or reassigned route cannot receive a PIN meant for another host.

