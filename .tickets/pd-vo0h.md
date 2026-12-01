---
id: pd-vo0h
status: closed
deps: []
links: []
created: 2026-11-30T01:08:33Z
type: bug
priority: 2
assignee: MrPink604
tags: [bot-workers]
---
# Bot workers: report:'none' worker that stops by itself never gets closedAt

A worker spawned with report:'none' creates no WorkerWatch, so if it stops on its own without the bot calling sessions close, its WorkerRecord in MemoryDoc never gets closedAt and stays in composeHandoff and the open-workers list until the bot closes it.

