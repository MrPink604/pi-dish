---
id: pd-rae6
status: open
deps: []
links: []
created: 2026-12-23T12:42:54Z
type: task
priority: 2
assignee: MrPink604
tags: [deps]
---
# Deps: bump bundled pi SDK packages to 1.11.0 (host pi is 1.11.0)

npm test canary 'bundled pi SDK version matches the host pi' fails on desktop: bundled 1.10.0 != host pi 1.11.0. Moving chord, pi-ai, pi-codemode, pi-coding-agent, pi-durable, pi-schema and pi-tui (dev) to 1.11.0 is not mechanical: npm run check then fails at src/core/bot-runtime.ts:4251 (abort: () => conversation().abort(ctx) now returns Promise<ConversationAbortResult>, not Promise<void>). pi-bridge.integration passed with 1.11.0. Needs its own change with the bot-runtime adaptation.

