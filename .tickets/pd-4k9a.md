---
id: pd-4k9a
status: open
deps: [pd-pqtw]
links: []
created: 2026-12-03T08:08:13Z
type: bug
priority: 2
assignee: MrPink604
tags: [bot-workers, direct-reports]
---
# Bot worker watch: an error followed by done during relay downtime reports only the latter

The worker watch reads only the newest message (sessions show --limit 1, src/core/bot-runtime.ts WorkerWatch poll). If a worker turn fails and a later turn finishes while the relay is down, the bot sees only the done answer. Read the terminal events since the cursor (since) and report a failure even when a later turn succeeded.

