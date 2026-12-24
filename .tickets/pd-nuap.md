---
id: pd-nuap
status: open
deps: []
links: []
created: 2026-12-24T19:12:43Z
type: bug
priority: 3
assignee: MrPink604
tags: [vault, cli, bridge]
---
# Vault CLI: crashed OMP leftover claim can hide a live Pi session reusing its PID

In skills/lib/pi-dish-client.ts:298, byPid drops a pi registry claim whenever any non-pi claim shares its pid. If a crashed OMP process leaves behind a stale registry entry (for instance with socketPath absent or still present) and the OS later recycles that PID for a live Pi session, the stale OMP claim can displace the live Pi session. Idea: do not let a non-pi claim displace a pi claim when both entries carry a startTime and the two startTime values differ.

