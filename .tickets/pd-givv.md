---
id: pd-givv
status: open
deps: []
links: []
created: 2026-12-23T12:57:23Z
type: bug
priority: 2
assignee: MrPink604
tags: [security, agy]
---
# agy: startup-exit error exposes raw agy stderr in the HTTP response

When the agy relay exits before registering (agy not signed in, agy crash), src/core/session-launch.ts:196 HarnessStartupExitError quotes the held pane's last output in the client error. That output carries agy's raw stderr: the [agy:xxxxxxxx] lines printed at src/core/acp-session.ts:517 and the relay's 'failed to start: agy exited with code N: <stderr tail>' at src/core/agy-relay.ts:724. agy stderr can hold credentials or prompt text. The server log is safe (logSummary omits the output). Confirmed against origin/main by review of fix/agy-register-flake. Suggested fix: for agy, use the allowlisted start-log description (recordAgyStartFailure in src/core/agy-start-log.ts) instead of the pane output.

