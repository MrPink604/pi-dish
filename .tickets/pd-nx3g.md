---
id: pd-nx3g
status: open
deps: []
links: []
created: 2026-12-23T12:37:17Z
type: task
priority: 3
assignee: MrPink604
tags: [agy]
---
# agy: agy logs are pruned within ~12 h

src/core/acp-session.ts pruneLogFiles keeps 50 agy logs in ~/.pi/dish/agy/logs, and the 15-minute import (session/list) writes one per run, so a failure's agy log is gone after ~12 h. Failed starts now copy a tail into ~/.pi/dish/agy/start-logs; consider a separate cap for import-run logs.

