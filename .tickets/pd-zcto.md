---
id: pd-zcto
status: closed
deps: []
links: []
created: 2026-12-01T11:56:01Z
type: bug
priority: 2
assignee: MrPink604
tags: [ci-flake]
---
# CI: skill-sessions-fleet.test.js peer unreachable:connection_refused (Node 26, run 46637715043)

In CI run 46637715043 (https://github.com/MrPink604/pi-dish/actions/runs/46637715043/job/142608509546, commit 99ab1b02), Backend (Node 26.x) failed in test/skill-sessions-fleet.test.js while Backend (Node 22.x, 22.19.0, 24.x) and both Browser shards passed:

- test/skill-sessions-fleet.test.js:170 ('hosts lists self and every remote, with reachability and capabilities'): actual ['peer', 'unreachable:connection_refused', 'peer'] vs expected ['peer', 'reachable', 'tycho']
- test/skill-sessions-fleet.test.js:190 ('--host routes a session command to that host, default stays local'): pi-dish-sessions: Host peer is unreachable
- test/skill-sessions-fleet.test.js:218 ('PI_DISH_TOKEN is what gets the CLI through a token-gated server'): pi-dish-sessions: Host peer is unreachable

Rerun status: 'gh run rerun 46637715043 --failed' could not be triggered from this host because 'gh' is not authenticated and no GitHub API token is present in pi-dish-vault. Rerun pending manual/authenticated execution (or observation of the subsequent main CI run).

