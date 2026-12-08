---
id: pd-xb4q
status: closed
deps: []
links: []
created: 2026-12-08T13:35:33Z
type: bug
priority: 3
assignee: MrPink604
tags: [ci, flake]
---
# Tests: harness-version-notice phone test measures the header before its lineage row arrives

test/browser/harness-version-notice.spec.ts measured .session-header before the root's lineage load added the 'Subagents · 1' row (#sessionRelations), so the 'after' height (107) included a 23.5 px row the 'before' (83.5) lacked. Failed main CI runs 48012379157 and 48055831175 (attempt 1); 18/60 locally under taskset -c 0-1. Fix: wait for the lineage row before measuring.

