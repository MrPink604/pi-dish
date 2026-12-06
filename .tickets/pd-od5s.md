---
id: pd-od5s
status: open
deps: []
links: []
created: 2026-12-06T22:42:13Z
type: task
priority: 3
assignee: MrPink604
tags: [usage, plan-limits]
---
# Usage: deduplicate pre-fork copied messages on /fork sessions

When a Pi/OMP session is created via /fork, the child JSONL header has parentSession set and copies ancestor messages whose timestamps predate the fork header. Currently computeSessionStats (src/core/session-files.ts:884) and accumulateIndexedUsage (src/core/session-files.ts:1032) count those copied messages in both parent and child sessions, double-counting spend and plan-limit attribution. Cut from feat/plan-limits so it can land and be verified as its own change with focused /fork fixtures.

