---
id: pd-obka
status: closed
deps: []
links: []
created: 2026-12-24T10:01:28Z
type: bug
priority: 2
assignee: MrPink604
tags: [omp, composer]
---
# Prompt prediction: missed when omp's auto-title lands before it

readPromptPrediction (src/core/session-files.ts) drops a composer-prediction entry that has activeLeafId. omp writes one whenever another entry moved the leaf while it was predicting, usually the title_change of a session's first turn: the prediction then hangs off the answer, beside the active path, although omp shows it (offered: true). Seen on the live server at 1f43f0a8 with omp 19.8.11: no Suggested row for the first turn. It stands while its parent is on the active path with no message after it.

