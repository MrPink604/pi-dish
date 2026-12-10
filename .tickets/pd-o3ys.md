---
id: pd-o3ys
status: open
deps: []
links: []
created: 2026-12-10T01:59:12Z
type: bug
priority: 3
assignee: MrPink604
tags: [auth, omp, broker]
---
# Auth: warn when the omp auth-broker process predates 19.3.0

Incident 2026-12-09 ~17:46 PST: a google-ai-ultra login (carries a private dpopKey) landed in beelink's omp agent.db. That file is also the omp-auth-broker store. The broker then served it in every snapshot. omp clients (19.4.9/19.4.10) reject snapshots containing dpopKey ("Auth broker response failed schema validation"), so every broker-backed omp failed on inference-build, aeor-inference and desktop (Fleet room 254). Likely path: the user ran /login google-ai-ultra in an ordinary omp session on beelink through pi-dish. Bot /login is not the cause: it spawns pi and writes ~/.pi/agent/auth.json.

Wanted: when the host is the broker host (or omp's agent.db is the broker store), pi-dish's /login and login UI for an omp session refuse machine-bound providers (google-ai-ultra / any provider whose credential carries dpopKey). Point the user to bot /login (pi) or the client host's own omp instead. Also consider a Usage/health warning when the broker store holds such an entry.

Update 2026-12-10 (Fleet room 258, source-checked): the cause was the broker PROCESS still running omp 19.2.1. omp 19.3.0+ brokers strip dpopKey from every snapshot (commit 80b772a5b1, pool.ts redactCredentialForWire). 19.4.10 clients ignore broker rows for device-bound providers (hybrid-store.ts:113). The broker is now 19.4.10 and fleet-config cdaa6bc restarts it after omp updates, so Ultra logins in omp on beelink are safe again. A refusing /login guard is no longer needed. At most, warn in the UI or health check when the broker process version is below 19.3.0. omp has no per-provider broker exclude (disabledProviders applies only to the auth-gateway).

