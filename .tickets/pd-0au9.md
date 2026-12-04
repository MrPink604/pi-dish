---
id: pd-0au9
status: open
deps: []
links: []
created: 2026-12-04T10:07:44Z
type: task
priority: 3
assignee: MrPink604
tags: [host-health]
---
# Host health: macOS owner idle via ioreg HIDIdleTime

src/core/host-health.ts: read local user idle seconds on darwin via ioreg -c IOHIDSystem (HIDIdleTime nanoseconds -> idleSeconds) so macOS hosts report activity and ownerBusy alongside Linux hosts.

