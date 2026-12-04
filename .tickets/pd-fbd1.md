---
id: pd-fbd1
status: open
deps: []
links: []
created: 2026-12-04T10:07:44Z
type: bug
priority: 3
assignee: MrPink604
tags: [host-health]
---
# Host health: size<8 Wayland guard regression hangs instead of failing the test

test/host-health.test.ts: if the size<8 guard in createWaylandIdleMonitor (src/core/host-health.ts) regresses, the in-process mock-socket test hangs the event loop instead of failing fast. Run the malformed-frame check in a bounded child/worker or with a watchdog so a regression fails cleanly.

