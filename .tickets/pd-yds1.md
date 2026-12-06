---
id: pd-yds1
status: open
deps: []
links: []
created: 2026-12-06T12:31:56Z
type: bug
priority: 3
assignee: MrPink604
tags: [launch]
---
# Launch: startup exit hold is best-effort

src/core/session-launch.ts (heldOnExit after spawnInTmux/respawnPane) and src/core/tmux.ts holdPaneOnExit: the command starts before remain-on-exit is armed, so an instant crash reads as 'gone' with no output; the release result is ignored, so a failed unset leaves a later exit as a lingering dead pane; and set/unset with -p discards any earlier pane-local remain-on-exit / remain-on-exit-format value instead of restoring it. Options: arm the hold in the same tmux command as new-window/respawn-pane, record and restore prior pane-local values, surface release failure. From Astra review of a2a7ad2 (finding 4).


Also: a pi-dish that stops between the hold and the release (registration seen, launch not finished) never unsets the pane options, so that agent's eventual exit leaves a dead pane in the hidden server. Releasing on startup for recorded placements, or arming the hold so it ends with the launch (e.g. a pane hook keyed on the spawn token), would close it.
