---
id: pd-xshp
status: open
deps: []
links: []
created: 2026-12-10T00:40:07Z
type: bug
priority: 2
assignee: MrPink604
---
# Bots: /retry after a failed bot.ask loses the inter-bot answer

From Astra's r2 review of feat/ultra-fallback: a manual /retry after a failed bot.ask loses the inter-bot answer, because the failed turn already marked the ask answered (answerAsks runs at the end of the failed run, so the asking bot gets "(it ended its turn without a reply)" and the retried answer has nowhere to go). This affects /retry generally since 1aade1d9, not only the Ultra fallback.

