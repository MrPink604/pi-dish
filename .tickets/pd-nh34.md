---
id: pd-nh34
status: open
deps: []
links: []
created: 2026-12-10T18:41:23Z
type: bug
priority: 3
assignee: MrPink604
tags: [security]
---
# Prompts: literalPrompt leaves zero-width-space caret, fullwidth caret and double-backslash caret unescaped

Found in the review-gate chain r2 review (src/core/page-forms.ts literalPrompt): zero-width-space before caret (U+200B + ^), fullwidth caret (U+FF3E), and double-backslash caret (\\^) are not escaped. Check whether OMP treats these as model mentions, and if so escape them in literalPrompt for every caller.

