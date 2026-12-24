---
id: pd-uarr
status: open
deps: []
links: []
created: 2026-12-24T12:38:01Z
type: task
priority: 3
assignee: MrPink604
tags: [perf, omp]
---
# OMP: measure and avoid timeouts resuming huge (~668 MiB) sessions

Deferred out of slice 2 (perf/long-session-slice2): resuming an inactive very long OMP session can stall or hit startup/bridge readiness timeouts while OMP replays the full JSONL transcript.

