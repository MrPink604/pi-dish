---
id: pd-kyrl
status: open
deps: []
links: []
created: 2026-12-23T18:31:48Z
type: bug
priority: 3
assignee: MrPink604
tags: [ui, test]
---
# UI smoke: rename 'renamed live' title wait timed out once in CI

test/ui-smoke.ts:1798 (after the rename: step) timed out once: #sessionName did not read 'renamed live' within 5s. Browser (Node 24, shard 2/2), CI run 51404269297 at 7e8d0a65, a commit that changes only test/browser/page-cards.spec; shard 2/2 passed one commit earlier (55e9238d) with the same product code. Passed 3 of 3 locally (npm run test:ui on two cores). Cause not found. The step runs right after the failed-spawn check selects the session again, so look there first: whether #sessionName is clicked before that selection has settled (src/browser/session-controls.ts:180-194 drops a rename whose owner is no longer current).

