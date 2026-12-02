---
id: pd-m1c1
status: open
deps: []
links: []
created: 2026-12-02T05:37:44Z
type: bug
priority: 2
assignee: MrPink604
tags: [auth]
---
# Auth: hub token gate let an unauthenticated /api/hosts through (200, not 401) in CI

test/remote-hosts.test.js:1066 (source test/remote-hosts.test.ts, 'a hub token gates /hosts/* exactly like /api/*') failed once on Backend (Node 22.19.0), CI run 46814605060 attempt 1 at f07f5675: the first unauthenticated GET /api/hosts on a hub booted with ~/.pi/dish/token returned 200 instead of 401. It passed on Node 22.x/24.x/26.x, locally, and on the rerun. Must be root-caused, not retried away: an auth gate that sometimes lets requests through matters even in a test (e.g. a token-file read race at boot, or caching of the no-token state).

