---
id: pd-9ojt
status: open
deps: []
links: []
created: 2026-11-30T00:58:43Z
type: bug
priority: 2
assignee: MrPink604
tags: [bot-notebook]
---
# Bot notebook: a body with an unclosed fence can hide later headings

In src/core/bot-notebook.ts (bodyHeadingError), checking only parseNotebookSections(body) passes a body that leaves a fenced code block open; if a later section contains a matching closing fence, headings between them become hidden inside the fence. Fix: refuse bodies that leave a fence open, or re-check the parsed headings after each op.

