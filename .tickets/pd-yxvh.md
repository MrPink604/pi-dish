---
id: pd-yxvh
status: open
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

