---
id: pd-i8km
status: open
deps: []
links: []
created: 2026-11-30T03:33:17Z
type: task
priority: 3
assignee: MrPink604
tags: [alerts]
---
# Alerts: add display parser for bot-alert in chat UI

External alert webhook deliveries are mirrored as customType 'bot-alert' (src/core/bot-runtime.ts:1268, src/core/alert-intake.ts). Currently src/browser/bot-display.ts has no parser case for 'bot-alert', so src/browser/message-render.ts falls back to generic 'bot alert' custom-message rendering. Add a dedicated parseInjectedBotMessage case in src/browser/bot-display.ts (similar to 'bot-ci' at lines 277-287) with firing/resolved tone, concise header, and collapsible fenced payload card.

