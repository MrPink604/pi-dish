---
id: pd-cpwi
status: open
deps: []
links: []
created: 2026-12-08T03:58:43Z
type: bug
priority: 3
assignee: MrPink604
tags: [relay, perf]
---
# Relay: compression filter uses mount-relative path; merge Vary

Astra finding 5 (Slice 1 review): in src/core/access-handlers.ts:268-277 the compression filter checks req.path.startsWith('/hosts/'), which can miss mount-relative paths and recompress an identity peer response (dropping Content-Length while keeping a strong ETag). Also in src/core/relay-handlers.ts:448-453 copyRelayResponseHeaders overwrites res Vary with peer Vary instead of merging with hub Vary: Origin (see test/remote-hosts.test.ts:1306-1320). Shell static assets are not served through the relay.

