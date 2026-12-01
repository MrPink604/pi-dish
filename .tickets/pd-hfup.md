---
id: pd-hfup
status: open
deps: []
links: []
created: 2026-12-01T16:48:51Z
type: bug
priority: 3
assignee: MrPink604
tags: [ci]
---
# Test infra: SIGKILL of run-ui-scenarios orphans children

scripts/run-ui-scenarios.ts forwards SIGINT/SIGTERM to running ui-smoke children. SIGKILL bypasses those handlers and can leave up to four independent scenarios (and their servers/browsers) running after the runner dies. Verify eventual teardown after a hard kill without targeting other runs.

