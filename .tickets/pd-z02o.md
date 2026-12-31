---
id: pd-z02o
status: open
deps: []
links: []
created: 2026-12-31T17:21:54Z
type: task
priority: 3
assignee: MrPink604
tags: [fleet, relay]
---
# Fleet: gaps around hosts the hub has never heard from, and odd ids in the relay read allowlist

Left over from the host-down fix (src/core/remote-hosts.ts, relay-handlers.ts). An /api/hosts row with `unconfirmed: true` is a host that has not answered this hub yet and is not down.

- src/core/bot-runtime.ts:592 and :2235 read only `reachable`, so bots see an unconfirmed host as unreachable.
- Fleet-wide commands skip unconfirmed hosts: skills/pi-dish-review/scripts/pi-dish-review.ts:475, skills/pi-dish-sessions/scripts/pi-dish-sessions.ts:1064 and :1260. Only --host commands ask the host itself.
- REPEATABLE_READ_RE (relay-handlers.ts) accepts any text but / and ? in an id position, so encoded separators (%2f, %5c) and dot segments match it. A hop that decodes them could reach another route, twice.
- A page-form answer sent while the host is unconfirmed gets a 502 'is unreachable' (ownerPageRelay): its form capability is not known yet. The answer is not sent.
- After a hub restart, browsers label a host that missed its first probe unreachable, because its row must carry `reachable: false` until the hub knows its hostId: the New session picker would offer a row without one as this host.

