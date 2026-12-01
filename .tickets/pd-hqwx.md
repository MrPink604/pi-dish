---
id: pd-hqwx
status: open
deps: []
links: []
created: 2026-12-01T11:31:26Z
type: task
priority: 3
assignee: MrPink604
tags: [mobile]
---
# Mobile: exitToApp's history.back() can leave the site in a browser tab (external page → /page → Back). Fall back to replace('/') unless the previous entry is same-origin (navigation.entries / document.referrer)

In a regular mobile browser tab (not standalone PWA), navigating from an external page directly to /page/<token> leaves history.length > 1 where the prior entry is cross-origin, so exitToApp() calling history.back() leaves pi-dish. Check whether the previous history entry is same-origin (via Navigation API navigation.entries() where available, or same-origin document.referrer) before calling history.back(), otherwise fall back to location.replace('/'). See src/browser/pwa-navigation.ts.

