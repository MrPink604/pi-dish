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
the variables to a one-shot 0600 file in `~/.pi/dish/pane-env/` (0700, refused if a link) and run the pane as
`sh -c 'set +xv; exec 3<"$1" || exit 126; "$2" -f -- "$1" || exit 126; shift 2; . /dev/fd/3; exec 3<&-; exec "$@"'
pi-dish-pane-env <file> <absolute rm> <command…>`: the file is removed before anything in it is sourced, then the
command is exec'd in place (same pid and birth time, so pane-ownership proofs are unchanged). Shell-special names and
NUL bytes are refused; any abort before dispatch deletes the file; stale regular `<32 hex>.sh` files are swept after
an hour. `env` wrappers in configured commands (bare or by path) become environment, never argv; `~/` executables
are expanded. The launch wrapper gets its own random name; spawn placements and registry claims are owner-only.
Regression tests in test/tmux.test.ts check the tmux server, the pane root and its descendants (/proc on Linux),
the session environment, hostile `f`/`PATH` values, the sweep and the visible bootstrap failure. A tmux server
started by an older pi-dish keeps its leaked argv until it is restarted. Follow-ups: pd-0nqd, pd-b3ya.
