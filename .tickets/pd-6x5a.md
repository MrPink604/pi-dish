---
id: pd-6x5a
status: open
deps: []
links: []
created: 2026-12-01T19:52:26Z
type: bug
priority: 2
assignee: MrPink604
tags: [bot-workers]
---
# Bot workers: drain npm diagnostic pipes after leader exit with bounded fallback

Round 1 #10, pd-0nbd: runNpmCi can truncate the final stderr chunk when exit arrives before pipe EOF. Kill the group on exit, settle on close with an approximately 2s fallback and test trailing diagnostics as well as inherited stdout.

