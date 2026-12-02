---
id: pd-fxrg
status: open
deps: []
links: []
created: 2026-12-02T05:56:51Z
type: task
priority: 2
assignee: MrPink604
tags: [bots, security]
---
# Bots: filter PI_DISH_TOKEN and service-only credentials from model-child environments

Relay children inherit PI_DISH_TOKEN and the service-only alert/CI credentials: bot-relay.ts:59-77 passes {...process.env} to the sessions CLI (which needs PI_DISH_TOKEN) while hubApi reads it in-process; acp-session.ts:302-304 builds the agy child env from process.env minus STRIPPED_ENV only. The hub and sessions CLI still need PI_DISH_TOKEN; model/agy CLIs and their tool shells do not. Filter those from model-child envs; keep them for the sessions CLI.

