---
id: pd-toif
status: open
deps: []
links: []
created: 2026-12-24T13:10:11Z
type: feature
priority: 3
assignee: MrPink604
tags: [auth, fleet]
---
# Auth: read-only access token for a hub (search and read only)

Add a second, optional hub credential that allows session search and read only.

Today a client given a hub for session search holds full control: PI_DISH_TOKEN is one all-or-nothing bearer, and a client on an open or tunnelled loopback port needs none. The same access can spawn, message, interrupt and close sessions on this host and, through the /hosts/<name> proxy, on every fleet peer. Concrete case: aeor-inference now reaches beelink's pi-dish through an ssh tunnel for search.

Wanted: a separate token whose requests may only search and read (session list, search, ref resolve, transcripts, host list and docs), on this host and when proxied to peers. Everything else is refused by default, so a new route is not exposed by omission.

To settle in the design:
- An allowlist of method + route, not "all GETs": some GETs may expose more than transcripts (files, terminal, config).
- The /hosts/<name> proxy attaches the peer's own full credential, so the hub must check scope before proxying.
- WebSocket/SSE channels must follow the same scope.
- A tunnelled client arrives from loopback, so the scope has to come from the token or a separate listener, not the address; an unauthenticated request must not end up with more rights than the read-only token.
- Private sessions stay hidden.

Origin: suggested by Fleet. The user has not asked for it; confirm before building.

