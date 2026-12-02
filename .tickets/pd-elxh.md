---
id: pd-elxh
status: open
deps: []
links: []
created: 2026-12-02T02:01:53Z
type: task
priority: 2
assignee: MrPink604
tags: [privacy, browser]
---
# Private sessions: stream and terminal URLs carry ?privateUnlock

src/browser/message-stream.ts:159 (EventSource transcript stream) and src/browser/app.ts terminal socketUrl (privateSessions.withUnlock(hostWsUrl(...))) append ?privateUnlock=<token> because EventSource/WebSocket cannot send X-Pi-Dish-Private-Unlock. Not rendered in the DOM, href or history, but the credential reaches devtools, server/proxy access logs and any intermediary. Replace with a short-lived, single-use ticket minted over the header (as mintHostTicket does for bearer hosts) so the long-lived unlock token never sits in a URL. Found while fixing pd-7awq.

