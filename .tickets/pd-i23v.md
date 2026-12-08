---
id: pd-i23v
status: closed
deps: []
links: []
created: 2026-12-08T09:25:19Z
type: bug
priority: 3
assignee: MrPink604
tags: [ci, flake]
---
# Tests: tmux.test 'launch wrapper that exits early never starts an RPC writer' flakes on Node 22.19 (~3s timeout)

test/tmux.test.js 'launch wrapper that exits early never starts an RPC writer' times out after about 3s on the Node 22.19.0 backend job. It failed main CI on 2026-12-08 (run 48021783077) and earlier on 2026-12-06.

