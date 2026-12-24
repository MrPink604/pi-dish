---
id: pd-ivdx
status: closed
deps: []
links: []
created: 2026-12-24T13:17:49Z
type: bug
priority: 3
tags: [bots, cli]
---
# Bots: send action fails when the message starts with a dash

The bot sessions tool's `send` action (src/core/bot-runtime.ts:2383) runs `['send', ref, message, '--json']`. A message starting with a dash, such as a Markdown bullet list, is parsed as a flag and fails with `unknown option`; a message that is exactly a known flag is swallowed.

Fix: pass `--` before the message, with `--json` moved ahead of it: `['send', ref, '--json', '--', message]`. pi-dish-sessions supports `--` since "Accept pi-dish-sessions flags before the command". Add a regression with a message starting with `- `.

