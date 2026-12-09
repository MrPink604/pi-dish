---
id: pd-ej3t
status: open
deps: []
links: []
created: 2026-12-09T16:25:06Z
type: bug
priority: 2
tags: [bots]
---
# Bot /login outlives the fleet proxy's 10 s header timeout

The bot /login route waits for the sign-in pi session's registration and the /login command delivery before answering (session-launch.ts ~757 registration wait), longer than the fleet proxy's 10 s first-response timeout (relay-handlers.ts ~346). On a slow tailnet or tunnel launch the browser gets a 502 while the session is still created: an orphaned 'Sign in for bots' session, and a second /login starts another. Fix: return the spawn handle asynchronously (like POST /api/sessions/new async:true + /api/session-spawns/:id) and reuse a sign-in session that is already outstanding for that host/profile.

