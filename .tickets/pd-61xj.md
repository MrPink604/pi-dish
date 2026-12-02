---
id: pd-61xj
status: open
deps: []
links: []
created: 2026-12-02T02:26:49Z
type: bug
priority: 2
assignee: MrPink604
tags: [privacy, sessions]
---
# Sessions: an unreadable session directory still counts as a complete catalog

src/core/session-discovery.ts:256-258 eachEntry swallows any opendirSync error and returns, without setting truncated (or the indexing flag), so /api/sessions reports a full scan and src/browser/host-session-loader.ts onAnswer marks it complete. Review drafts then treat sessions under that directory that were listed before as disappeared (pd-1744: new text stays in memory, nothing is written to sessionStorage). Fix: mark the scan incomplete for errors other than ENOENT; setting truncated also disables id shortening (session-browse-handlers.ts canShorten) and shows in usage, so pick or add the right flag. Found in Astra round 1 on fix/review-privacy.

