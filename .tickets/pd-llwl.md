---
id: pd-llwl
status: open
deps: []
links: []
created: 2026-12-06T17:38:11Z
type: feature
priority: 3
tags: [launch, omp]
---
# Launch: bounded retry when omp startup hits a schema migration lock

During an omp self-update (seen 2026-12-06 on framework: 19.4.5→19.4.6 at 17:26:32Z), an omp still running the old version holds the agent.db write lock. Every new launch must run the schema migration (BEGIN IMMEDIATE), so it dies with SQLITE_BUSY for 1–3 minutes. When the early-exit diagnostic shows 'schema version mismatch' plus SQLITE_BUSY / 'database is locked', retry the launch with backoff for up to about 3 minutes, then fail with the diagnostic. Do not retry other SQLITE_BUSY: a lock held because the keyring is stuck never clears. Holder check: grep -l 'OFDLCK.*WRITE.*:<shm inode> 120 ' /proc/*/fdinfo/*. Source: Fleet room 233.

