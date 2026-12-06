---
id: pd-mh4p
status: open
deps: []
links: []
created: 2026-12-06T21:59:09Z
type: task
priority: 2
assignee: MrPink604
tags: [plan-limits]
---
# Plan limits: lineage and subagent tree rollups in Limits breakdown

Roll OMP nested subagents (<parent>/<agent>.jsonl), Antigravity brain subagents/swarms, parentSession fork chains, and bot-forked chains into expandable parent rows (own % plus children/chain %) in Usage -> Limits without double-counting weekly totals. See src/core/plan-limits.ts (attributeWindow) and src/browser/helper-usage.ts (planLimitBreakdownHtml).

