---
id: pd-0nqd
status: open
deps: []
links: []
created: 2026-12-06T17:53:35Z
type: bug
priority: 3
tags: [tmux, launch]
---
# Launch: a tmux retry can replay an already consumed pane env file

runTmuxStartingServer (src/core/tmux.ts) may run the same new-session argv twice: the -N warm attempt then the cold start when the server died in between, and the systemd scope attempt then the unscoped fallback. Each pane removes its one-shot env file (~/.pi/dish/pane-env, paneLaunch) before exec'ing, so if the first attempt created a pane before failing, the retry's pane finds the file gone and exits with 'pi-dish-pane-env: … No such file' instead of starting. Rare, and fails visibly (no secret leaks). Fix: write a fresh env file per dispatch attempt (pass a launch factory into runTmuxStartingServer). Found in Astra's review of 246d1b0c (finding 6).

