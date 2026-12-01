---
id: pd-vs4t
status: open
deps: []
links: []
created: 2026-12-01T11:11:14Z
type: task
priority: 2
assignee: MrPink604
tags: [mobile]
---
# Mobile: open /page companions in an in-app full-screen sheet (iframe + ✕ + pushState) to keep the app alive and private drafts intact.

Currently mobile/PWA opens non-private same-origin /page/<token> companions in-window (unloading the app and relying on localStorage/sessionStorage restoration) and keeps target=_blank for private sessions (whose drafts and PIN unlock token live in memory only). Opening /page/<token> in an in-app full-screen sheet (sandboxed iframe + top/bottom close control + history.pushState/popstate) would keep the SSE stream, scroll position, and private session state alive without page reload. Note: keep /forms/<token> unframed (X-Frame-Options: DENY) and ensure artifact-comments.ts works if/when framed.

