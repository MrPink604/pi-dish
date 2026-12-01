---
id: pd-55uu
status: closed
deps: []
links: []
created: 2026-11-30T02:29:17Z
type: bug
priority: 2
assignee: MrPink604
tags: [bot-workers]
---
# Bot workers: pin codemode inline tool token budget headroom in a test

test/bot-runtime.test.ts: the codemode inline tool catalog currently uses 2896/3000 tokens (104 tokens of headroom), and existing tests only assert absence of 'Some tools are not listed'. Pin the measured token figure/ceiling in a test so gradual schema growth is caught before spilling tools out of the inline catalog.

