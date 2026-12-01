---
id: pd-wn69
status: open
deps: []
links: []
created: 2026-12-01T19:52:26Z
type: bug
priority: 2
assignee: MrPink604
tags: [bot-workers]
---
# Bot workers: distinguish ancestor dotfiles repositories from nested checkout targets

Round 1 #8, pd-rgk6: the ancestor .git scan in prepareSessionWorktreeForLaunch refuses unrelated dotfiles repositories (e.g. ~/.git). Narrow the test without permitting a target inside a linked or separate-git-dir checkout.

