---
id: pd-b3ya
status: open
deps: []
links: []
created: 2026-12-06T17:53:35Z
type: bug
priority: 2
tags: [tmux, security]
---
# tmux: a cold tmux server inherits pi-dish's service credentials into its global environment

When pi-dish starts a tmux server (runTmuxStartingServer / ensureHeadlessServer, src/core/tmux.ts), the server copies the pi-dish process environment into its global environment, so every pane it ever runs, including agent tool shells, inherits PI_DISH_TOKEN and any service-only credentials pi-dish was started with (alert/CI keys from ~/.config/pi-dish/env). Pre-existing; not an argv leak (environ is owner-only) but a least-privilege gap that pd-fxrg addresses only inside relays. Fix: start servers with a filtered environment (allowlist, or drop PI_DISH_TOKEN and service credentials) and hand the token only to the panes that need it through the pane env file. Found in Astra's review of 246d1b0c (finding 7).

