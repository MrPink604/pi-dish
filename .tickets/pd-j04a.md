---
id: pd-j04a
status: open
deps: []
links: []
created: 2026-12-01T20:06:03Z
type: task
priority: 2
assignee: MrPink604
tags: [bot-workers]
---
# Bot workers: pin the original start time when migrating old silent workers

Exercise the bot-runtime.ts silentWatchesInstalled migration with a report:none worker started more than 24h ago. Its first poll must end the watch without assigning closedAt while the worker is active, pinning the use of Date.parse(worker.startedAt).

