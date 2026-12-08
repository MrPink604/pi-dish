---
id: pd-qafo
status: closed
deps: []
links: []
created: 2026-12-08T13:35:33Z
type: bug
priority: 3
assignee: MrPink604
tags: [ci, flake]
---
# Tests: task-link counts the expand's own async toggle event as a link-click toggle

test/browser/task-link.spec.ts attached its toggle counter right after expanding live-asha, but <details> toggle events are dispatched in a later task (~45 ms after the click locally), so the expand's own event landed in the counter and the 'link click does not toggle' check read 1. Fails 3/3 on fast machines (since the test was added in 9bf74e8e); CI's slower CDP round trips usually let the event land first. Not a product regression. Fix: record toggles from before the expand, wait for its 'open' event, flush a frame before reading.

