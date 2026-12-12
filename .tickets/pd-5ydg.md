---
id: pd-5ydg
status: open
deps: []
links: []
created: 2026-12-12T00:48:39Z
type: bug
priority: 2
assignee: MrPink604
tags: [security, relay]
---
# Relay: fleet artifacts keyed by alias go to the new host after a repoint

src/core/fleet-artifacts.ts stores a remote alias, not the host ID that owned the artifact. After an alias moves from A to B, src/core/relay-handlers.ts resolves existing mappings to B. If B advertises page forms, the capability check alone cannot prevent delivery of A's form answers to B. Store the owning host ID with each mapping and refuse with 502 before forwarding when the current probe's host ID differs. Cover serving, comments and form submissions with two capable peers; define safe handling for legacy mappings without an ID.

