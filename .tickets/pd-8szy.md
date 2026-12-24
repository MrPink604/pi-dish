---
id: pd-8szy
status: open
deps: []
links: []
created: 2026-12-24T18:56:39Z
type: bug
priority: 2
assignee: MrPink604
tags: [bridge, omp]
---
# Bridge: stock Pi bridge fails to stand down under OMP 19.8.14 and ignores session_switch

Under OMP 19.8.14 (standalone Bun executable), foreignWrapperHost() in extensions/pi-dish-bridge/core.ts:484 returns null because process.argv[1] no longer ends with 'omp' or contains '@oh-my-pi/' and no Symbol.for('omp.*') is present on globalThis at load time. As a result, the stock Pi bridge (extensions/pi-dish-bridge/index.ts, standDownUnderForeignHost: true) registers a second pi-<instance>.json claim alongside the omp bridge under the same PID. Because the stock Pi bridge does not set sessionSwitchEvents: true, core.ts:2877 attaches no session_switch handler to it; after /new, /fork, or /resume in OMP, the pi claim keeps the pre-switch session id and continues refreshing updatedAt while only the omp claim moves to the new session.

Separately, OMP's `/btw` "branch to chat" emits `session_branch`, which the bridge does not handle (extensions/pi-dish-bridge/core.ts:2877), so both claims probably keep the old id and the branched chat could use the old session's attachments (from reading code, not reproduced). This should be fixed before the attach UI ships.

