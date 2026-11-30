---
id: pd-rh6u
status: open
deps: []
links: []
created: 2026-11-30T00:58:43Z
type: bug
priority: 2
assignee: MrPink604
tags: [bot-notebook]
---
# Bot notebook: lastPatchTask holds only one taskId

In src/core/bot-notebook.ts (executeNotebookPatch) and src/core/bot-runtime.ts (BotMemory.lastPatchTask), only the most recent patch taskId is recorded. With parallel patches A and B, if a crash happens after A commits and B overwrites lastPatchTask before A's tool result is saved, A re-applies on replay. Fix: keep recentPatchTasks (the last 32) and check membership in both the snapshot and commit paths.

