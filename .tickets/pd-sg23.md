---
id: pd-sg23
status: open
deps: []
links: []
created: 2026-12-06T12:31:56Z
type: bug
priority: 3
assignee: MrPink604
tags: [launch]
---
# Launch: CU lease bind failure bypasses dead-pane cleanup

src/core/session-launch.ts, the cuLeases.bindSpawnedProcess catch after spawnInTmux: it calls tmux.killPaneAndWait directly. If the held (remain-on-exit) pane's command already died, the dead pane has an empty pane_pid, killPaneAndWait throws 'could not identify process' and the launch returns cleanup-incomplete instead of closing the dead pane (tmux.killPaneIfDead). From Astra review of a2a7ad2 (finding 5).

