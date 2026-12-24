---
id: pd-spdw
status: open
deps: []
links: []
created: 2026-12-24T09:38:22Z
type: bug
priority: 3
assignee: MrPink604
tags: [ci-flake]
---
# omp-models tests: fake fleet child gets only 60-120 ms to start

test/omp-models.test.ts:561 (dryRunTimeoutMs: 120) and :590 (applyWaitMs: 60) read the fake fleet child's log entry right after that window. On a busy host the child has not written it yet: 'expected an object' (createOmpModelsService passes minimal trusted env...) and 'Cannot read properties of undefined (reading pid)' (single-flight Apply...). Both failed in 2 of 3 full npm test runs of feat/prompt-predictions; the second also fails on main 80634d25 with the test pinned to one CPU shared with three busy loops (taskset -c 3). Wait for the log entry instead of assuming it is there.

