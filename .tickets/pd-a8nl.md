---
id: pd-a8nl
status: open
deps: []
links: []
created: 2026-12-06T19:35:00Z
type: bug
priority: 2
assignee: MrPink604
tags: [tmux]
---
# tmux: user session-restore can populate pi-dish's own tmux server; stale pre-fix servers are never detected

Observed 2026-12-06 (Fleet, framework) after killing pi-dish's hidden tmux server (socket tmux.headlessTmuxSocket(), 'pi-dish') for the spawn-token rotation: it held 29 idle zsh panes whose session names copied the user's default tmux server sessions. A tmux session-restore (likely tmux-resurrect/continuum from the user's tmux.conf/plugins) ran inside the pi-dish server on 2026-11-21. Effect: stray shells, confusing session lists (Run-in picker, listServers), memory held by idle shells.

Config: commit 5a2a484 (2026-11-22, after the restore) starts the pi-dish socket's server with '-f /dev/null' plus HEADLESS_SERVER_OPTIONS in runTmuxStartingServer (src/core/tmux.ts ~232-290), so a server cold-started by current code reads no user config and cannot run resurrect/continuum. But a server started before that fix keeps its config, plugins and restored sessions for its whole lifetime (5a2a484's own note: an existing server keeps its options until replaced), and nothing notices; that is what happened here.

Work: (1) confirm every path that can start a server on the pi-dish socket goes through runTmuxStartingServer (spawnInTmux, ensureHeadlessServer, bot relays/recovery in session-launch.ts, recovery-runner tmux-loss path, terminal viewer grouped new-session uses -N) and that scripts/pi-dish-tmux.sh / deployed hosts (host-bundle.ts hostLaunchScript) never start it with the user config; (2) mark servers pi-dish started (e.g. a server user option like @pi-dish-server set alongside HEADLESS_SERVER_OPTIONS) and, on startup/inspectServer, warn when the pi-dish socket's server lacks the marker (pre-fix or foreign-started server); (3) report or prune sessions on the pi-dish server that no placement in ~/.pi/dish/tmux-spawns.json or live registry claim owns (never kill an owned agent pane). Note: a stale pi-dish socket left after kill-server was reused harmlessly; no action needed there.

