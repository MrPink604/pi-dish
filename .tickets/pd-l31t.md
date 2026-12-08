---
id: pd-l31t
status: open
deps: []
links: []
created: 2026-12-08T07:33:03Z
type: bug
priority: 2
assignee: MrPink604
tags: [security, private]
---
# Security: remaining private-session privacy gaps (Astra pd-wq2a follow-ups)

Pre-existing; surfaced by Astra review of pd-wq2a.

(a) File preview, raw file and path completion can read or list private transcripts inside a public session's workspace; upload dirs collide because route punctuation becomes '_'. Refs: src/core/file-handlers.ts:64-91,110-136; src/core/file-mention.ts:218-238; src/core/upload-handlers.ts:28-30,99-102.
(b) Global APIs skip session privacy: skill activations, comments, page inventory, bulk bounce preview and enqueue, session-qualified models and commands. Refs: src/core/skill-feature-handlers.ts; src/core/session-index.ts:609-622; src/core/publication-handlers.ts:333-385,619-627,653-667; src/core/server-app.ts:1030-1034,1100-1116; src/core/session-bounces.ts:208-244; src/core/model-feature-handlers.ts:115-136,188-212.
(c) Catalog and route privacy disagree on symlink aliases. Refs: src/core/private-sessions.ts:37-43; src/core/session-catalog.ts:275-279,311-315.
(d) Terminal PTY cache key collides across modes, and malformed percent-encoding throws. Refs: src/core/terminal-handlers.ts:36-48,54-78; src/core/terminal.ts:102-109,175-182; src/core/server-app.ts:1575-1579.
(e) The /api/sessions/:id gate treats the literals resolve, resolve-batch and new as session ids; mount those routes before the id middleware. Refs: src/core/server-app.ts:613,646-647,933.
(f) A fresh partial miss rules out only a freshly discoverable exact match. A warm, exact basename cache entry can outlive bounded discovery: discovery enforces entry and file limits, while the cache only checks that the file exists (src/core/session-discovery.ts:189-194; src/core/session-source.ts:164-168). Check a warm exact entry before treating a raw partial miss as conclusive (the pd-wq2a gate in src/core/server-app.ts:529-541 skips its exact probe on a partial miss).


## Notes

**2026-12-08T08:38:31Z**

From pd-7hi7 review (Astra round 2): (1) the public-share serve try in publication-handlers.ts serveSharedSession is not handler-wide - token lookup (shares.getShare), HTML-share serving and relay dispatch (ports.relay.serve) run before it, so a store read failure there is an unhandled rejection under Express 4. (2) The public relay writes its mapping store on discovery and on a peer 404 (relay-handlers.ts:919-922, 1015-1019) from the unauthenticated listener. (3) The privacy predicate isPrivateSession (server-app.ts:538-547) re-resolves by route id rather than checking the file a handler actually opened.

**2026-12-08T11:08:13Z**

From Astra round 1 on bc1ee6d2 (pd-ozdd/pd-9frk): (1) file preview, raw file and path completion can still reach private transcripts from a public session's workspace (file-handlers.ts, file-mention.ts); (2) upload directories fold route punctuation to '_', so distinct route ids can share an upload directory (upload-handlers.ts); (3) terminal replay/PTY keys collide across modes and route spellings (terminal-handlers.ts, terminal.ts).
