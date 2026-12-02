---
id: pd-yxvh
status: closed
deps: []
links: []
created: 2026-12-02T05:37:44Z
type: bug
priority: 1
assignee: MrPink604
tags: [bots, security]
---
# Bots: strip PI_DISH_SPAWN_TOKEN from the bot relays' children's env

Bot relays' children (claude -p) inherit PI_DISH_SPAWN_TOKEN, and a worker printed it in its transcript. The token is set for the launched pane at src/core/session-launch.ts:543 (env.PI_DISH_SPAWN_TOKEN in runTmuxLaunch; :562 after f07f5675). Strip it from the env passed to bot relay child processes.


## Resolution

Only the relay itself reads the token: it stamps it as `spawnToken` on its registry claim, which the launch
(`findSessionBySpawnToken`) and ownership checks correlate. Bots call spawn APIs through the sessions CLI with
`PI_DISH_TOKEN` + `PI_DISH_SESSION_ID`, never the spawn token. Both relays (bot, agy) now call
`takeSpawnToken()` (src/core/relay-socket.ts) at module load: it reads the token, deletes it from `process.env`
and keeps it in memory for the claim, so no child (model/agy CLI, its tool shells, the sessions CLI) inherits it.
Limit: Pi/OMP sessions (not relays) still carry it in their pane env, because the bridge extension runs inside
the harness process and its tool shells inherit that process's env; out of scope here.
