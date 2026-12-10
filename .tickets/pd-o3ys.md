---
id: pd-o3ys
status: open
deps: []
links: []
created: 2026-12-10T01:59:12Z
type: bug
priority: 2
assignee: MrPink604
tags: [auth, omp, broker]
---
# Auth: block machine-bound provider logins into omp on the auth-broker host

Incident 2026-12-09 ~17:46 PST: a google-ai-ultra login (carries a private dpopKey) landed in beelink's omp agent.db. That file is also the omp-auth-broker store. The broker then served it in every snapshot. omp clients (19.4.9/19.4.10) reject snapshots containing dpopKey ("Auth broker response failed schema validation"), so every broker-backed omp failed on inference-build, aeor-inference and desktop (Fleet room 254). Likely path: the user ran /login google-ai-ultra in an ordinary omp session on beelink through pi-dish. Bot /login is not the cause: it spawns pi and writes ~/.pi/agent/auth.json.

Wanted: when the host is the broker host (or omp's agent.db is the broker store), pi-dish's /login and login UI for an omp session refuse machine-bound providers (google-ai-ultra / any provider whose credential carries dpopKey). Point the user to bot /login (pi) or the client host's own omp instead. Also consider a Usage/health warning when the broker store holds such an entry.

