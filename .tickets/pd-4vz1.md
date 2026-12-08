---
id: pd-4vz1
status: open
deps: []
links: []
created: 2026-12-08T13:40:48Z
type: bug
priority: 2
assignee: MrPink604
tags: [security, fleet]
---
# Opaque-origin artifacts and cross-origin browsers can POST mutations through tokenless /api and /hosts

From Astra round 1 on 1c28a1e5 (pd-thf6). Without a token, /api and /hosts accept browser mutations from any Origin: a sandboxed published page or share (opaque origin, Origin: null) or a cross-origin site can POST prompts, spawns and other mutations with the operator's auth-proxy cookie. Reject browser mutations whose Origin is null or not allowed (same rule as WebSocket upgrades: Host, PI_DISH_PUBLIC_ORIGINS, allowedOrigins), at hub ingress before the /hosts relay strips Origin. Keep non-browser callers (no Origin, no Sec-Fetch-Site) and the page-comment exception (pageCommentTransport, Origin: null on /api/page-comments only). Refs: src/core/artifact-isolation.ts:10-23; src/core/access-handlers.ts:388-402; src/core/session-create-handler.ts:20-27,101-106.

## Acceptance Criteria

A tokenless hub refuses a cross-origin or Origin: null POST to /api/* and /hosts/:name/api/* with 403 before contacting any peer; same-origin, public-origin and Origin-less callers and page-comment POSTs keep working. Deploy the browser-facing hub first.

