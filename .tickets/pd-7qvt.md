---
id: pd-7qvt
status: open
deps: []
links: []
created: 2026-12-06T12:58:43Z
type: bug
priority: 3
assignee: MrPink604
tags: [startup]
---
# Startup: closing the exported server leaves the loopback alias listening

startListeners (src/core/server-startup.ts) creates a loopback alias listener when HOST is a specific non-loopback address. Closing the returned initial server does not close the alias, so an in-process boot (e.g. node --test test/tmux.test.js from a shell exporting HOST=<tailnet ip>) keeps the event loop alive after teardown; the test now pins HOST via applyTestEnv. Decide whether the alias should close with the main listener.

