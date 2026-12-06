---
id: pd-uc39
status: open
deps: []
links: []
created: 2026-12-06T21:59:09Z
type: task
priority: 3
assignee: MrPink604
tags: [plan-limits]
---
# Plan limits: optional OMP usage_history backfill for faster calibration

Bootstrap weekly calibration samples in ~/.pi/dish/plan-limits.ndjson from OMP's existing usage_history table via omp CLI or a guarded read-only sqlite3 subprocess (preserving the no-native-node:sqlite rule) so fresh installs clear the 5-interval activation gate faster. See src/core/plan-limits.ts (recordPlanLimitSamples, calibrateLimit).

