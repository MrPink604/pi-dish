---
id: pd-b00d
status: open
deps: []
links: []
created: 2026-12-08T11:08:13Z
type: chore
priority: 3
assignee: MrPink604
tags: [security, fleet]
---
# remote-hosts outboundHeaders is a deny-list; convert it to an allowlist

Residual from pd-9frk. Client-facing relay paths now allowlist before calling remoteHosts.request, but outboundHeaders in src/core/remote-hosts.ts still only drops named headers, so a future caller that passes req.headers would leak Cookie/Cf-Access-*/forwarded identity again.

