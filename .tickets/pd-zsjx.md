---
id: pd-zsjx
status: open
deps: []
links: []
created: 2026-12-09T16:04:18Z
type: bug
priority: 2
tags: [bots]
---
# Bots: a follow-up queued behind a failed run is drained into /retry of that run

A bot's /retry admits a durable `continue`, and pi-durable places queued inbox items first: a follow-up B the user queued while run A was failing (or that arrived from another surface between A's failure and /retry) is drained into the retried run of A, so one run answers both and B never gets its own run. Expected: /retry re-runs only A's unanswered request, or refuses ("input is queued: send it, or cancel it, then /retry") while the inbox holds input. Found in review of fix/bot-retry-login (round 2). Repro: bot, scripted model failing once; prompt A (fails); queue follow-up B before the run-end view; /retry; observe one run answering A and B.

