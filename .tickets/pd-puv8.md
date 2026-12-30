---
id: pd-puv8
status: open
deps: []
links: []
created: 2026-12-30T22:44:50Z
type: bug
priority: 3
assignee: MrPink604
tags: [agy]
---
# Agy: model confirmed only by a later notification is missed

If agy answers session/set_config_option with {} and confirms shortly afterwards through config_option_update, the relay evaluates too early: _setConfigOption and _applyResumeSelection in src/core/acp-session.ts, and the set_model and set_thinking_level commands in src/core/agy-relay.ts. Reproduced in review with a fake agent and a 70 ms delay: the registry claim and /messages kept the old model, resume gave a false model-warning, and restoring the level could use the old model's ladder (xhigh became high).

Suggested fix: a short bounded confirmation window for empty responses inside the restore budget, and a registry claim refresh when a notification changes live state.

Real agy, live check on 2026-12-30: every set_config_option response already carried the new configOptions, 3-7 ms after the request. A matching config_option_update followed 1-4 ms later. No config request got an empty response, so this has only been seen with a fake agent.

