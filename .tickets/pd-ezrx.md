---
id: pd-ezrx
status: closed
deps: []
links: []
created: 2026-12-02T05:56:51Z
type: task
priority: 2
assignee: MrPink604
tags: [bots, security]
---
# Bots: hand the spawn token to the relay pane only, not the hidden tmux session env

Hidden-session launches pass PI_DISH_SPAWN_TOKEN via 'new-session -e' (src/core/tmux.ts:362-377, spawnInTmux), which stores it in the tmux SESSION environment, so a later sibling pane in that session inherits it even though the relay deletes it from its own env (takeSpawnToken, src/core/relay-socket.ts). Hand the token to the launched pane only (e.g. a per-pane -e on the window, or unset it from the session env after launch, or a 0600 file the relay reads and deletes).


## Resolution

Fixed with pd-7khz: pane variables no longer use `-e`, so the tmux session environment never holds the token; a
later pane in the same session does not inherit it (covered in test/tmux.test.ts).
