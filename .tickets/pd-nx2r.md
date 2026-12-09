---
id: pd-nx2r
status: closed
deps: []
links: []
created: 2026-12-08T10:03:05Z
type: bug
priority: 2
assignee: MrPink604
tags: [security, perf]
---
# ipythonCodeSummary's bash('...') quoted-argument regex backtracks exponentially on unterminated escaped input

Noticed while fixing pd-97bj Astra finding 3. Pre-existing. src/core/helper-content.ts ipythonCodeSummary uses /(?:^|[^A-Za-z0-9_])bash\(\s*(['"])((?:\\.|(?!\1).)*)\1/ — the same overlapping backslash alternatives parseIpythonResult had. It runs through getToolSummary, including on the server. Replace with a linear scan.

