---
id: pd-1y0i
status: open
deps: []
links: []
created: 2026-12-23T12:37:17Z
type: task
priority: 2
assignee: MrPink604
tags: [agy]
---
# agy: respawn agy once when session/new stalls on its Code Assist config fetch

agy 1.6.3 blocks session/new (and session/list) on daily-cloudcode-pa.googleapis.com loadCodeAssist/FetchConfig calls that intermittently hang >120 s or answer 503 after ~60 s (agy log: no 'CCPA routed this account to AICode' line). A fresh agy process usually succeeds: 8/11 isolated pi-dish spawns on desktop 2026-12-23, failures not correlated with gap. pi-dish now records the stall (src/core/agy-start-log.ts) but still fails the start at 30 s (src/core/session-launch.ts PI_DISH_SPAWN_TIMEOUT_MS). Consider killing and respawning agy once inside the relay when session/new has no answer after ~15 s, keyed on the start-log evidence; do not just raise the timeout (stalls are unbounded).

