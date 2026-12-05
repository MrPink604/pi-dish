---
id: pd-afn5
status: closed
deps: []
links: []
created: 2026-12-02T05:37:44Z
type: bug
priority: 3
assignee: MrPink604
tags: [ui, test]
---
# UI scenarios: models 'enabledModels persisted to pi settings.json' flake

test/ui-scenarios/models.ts check 'enabledModels persisted to pi settings.json' failed once in Browser (Node 24, shard 1/2), CI run 46814605060 attempt 1 at f07f5675; the rest of the scenario passed. It passed locally (node test/ui-smoke.js --scenario models) and on the rerun. Likely the check reads settings.json before the write lands; wait for the persisted state instead of reading once.

