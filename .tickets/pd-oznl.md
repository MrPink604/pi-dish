---
id: pd-oznl
status: open
deps: []
links: []
created: 2026-12-06T22:54:57Z
type: task
priority: 3
assignee: MrPink604
tags: [plan-limits]
---
# Plan limits: round-2 follow-ups

Follow-up nits from round-2 review of feat/plan-limits:
(a) failDraft (src/core/bot-runtime.ts:3578-3586) awaits fork.abort(ctx) with no timeout, so a hung abort never settles the attempt. Bound fork.abort() with a timeout.
(b) Work started directly on a peer host (bots, routines, local CLI) is not seen as remote work by the hub poller (src/core/remote-hosts.ts:835, src/core/feature-handlers.ts:404) until something pulls slices. Consider a cheap working flag in remote-host state.
(c) A browser connected directly to a non-hub host cannot see the hub, so Usage -> Limits shows learning and Session Stats shows no calibrated figure (src/core/feature-handlers.ts:384, src/browser/session-info.ts:103). Document this behavior or fetch the hub's rates through a peer.
(d) Detached usage commands (src/core/harness-feature-commands.ts:61,129) are not reached by a terminal Ctrl-C when running interactively (systemd cgroup kill still covers service shutdown).

