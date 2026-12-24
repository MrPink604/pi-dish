---
id: pd-5px5
status: open
deps: []
links: []
created: 2026-12-24T10:11:27Z
type: bug
priority: 3
assignee: MrPink604
tags: [ci-flake, ui, test]
---
# session-navigation.spec: 'a session that ends while covered' still reads the session as active

test/browser/session-navigation.spec.js:189 (source: the last isActive check in 'live family chip > a session that ends while covered refreshes its final family once on reveal', test/browser/session-navigation.spec.ts:188) failed once: expect(sessionState.currentSession?.isActive).toBe(false) received true.

CI: Browser (Node 24, shard 2/2) at dac72600, https://github.com/MrPink604/pi-dish/actions/runs/51554548270/job/159335782156. That commit changes only skills/pi-dish-pages (an example page and SKILL.md). The next main run, 1f43f0a8, passed every job.

Local: passed 20 of 20 with --grep 'ends while covered' --repeat-each=20 --workers=4 on two cores.

Cause not found. The test marks the peer's session inactive with fixtureSessionListPatch, advances the clock 4100 ms and then reads isActive once. Check first whether a session-list refresh in between can put the host's own isActive: true back; if so, users could see an ended session come back as active too.

