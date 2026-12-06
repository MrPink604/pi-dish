---
id: pd-7khz
status: closed
deps: []
links: []
created: 2026-12-06T17:35:25Z
type: bug
priority: 1
tags: [tmux, security]
---
# Launch: pane env (PI_DISH_SPAWN_TOKEN, alias env) leaks into world-readable tmux argv

spawnInTmux/respawnPane passed every pane variable as tmux -e KEY=VALUE (src/core/tmux.ts:362, :428). The tmux client that starts a server leaves that argv on the server for its whole life, so /proc/<tmux server>/cmdline showed PI_DISH_SPAWN_TOKEN, plus harness alias env and relay command env, to every local user (Fleet bot, host framework, 2026-12-06). The OMP launch wrapper was also named after the token (session-launch.ts:402), putting it in OMP's argv via --extension.


## Resolution

No pane variable goes into tmux argv any more. `spawnInTmux`/`respawnPane` (src/core/tmux.ts, `paneLaunch`) write
the variables to a one-shot 0600 file in `~/.pi/dish/pane-env/` (0700) and run the pane as
`sh -c '. "$1" || exit 127; rm -f -- "$1"; exec "$@"' pi-dish-pane-env <file> <command…>`: the pane sources and
deletes the file, then execs the command in place (same pid and birth time, so pane-ownership proofs are unchanged).
A failed tmux call deletes the file; files of panes that never started are swept after an hour. The launch wrapper
gets its own random name. Regression tests in test/tmux.test.ts read /proc/<pid>/cmdline of the tmux server, the
pane root and its descendants (direct spawnInTmux on a fresh server, respawnPane, and pi/OMP launches through
`POST /api/sessions/new`). A tmux server started by an older pi-dish keeps its leaked argv until it is restarted.
