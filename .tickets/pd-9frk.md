---
id: pd-9frk
status: closed
deps: []
links: []
created: 2026-12-08T10:03:05Z
type: bug
priority: 1
assignee: MrPink604
tags: [security]
---
# /hosts relay forwards hub Cookie and Cf-Access-* headers to peers; allowlist outbound headers

Found in Astra round 1 on pd-97bj (5edbbc00). Pre-existing. relay-handlers.ts:655–661; remote-hosts.ts:617–636.

