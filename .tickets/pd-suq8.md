---
id: pd-suq8
status: open
deps: []
links: []
created: 2026-12-10T00:27:59Z
type: task
priority: 3
assignee: MrPink604
tags: [ultra-fallback]
---
# Bots: live sanitized model-switch frame and fallback diagnostics for the Ultra fallback

Follow-ups deferred from the Ultra-to-Gemini-key bot fallback (feat/ultra-fallback), from Astra's review:

- "Emit the same sanitized custom message that is persisted, and sanitize recognized fallback diagnostics before publishing the failed assistant entry." Today the model-switch note reaches the browser only through transcript catch-up (no live frame), and the failed assistant entry/live event the mirror records before the switch still carries the provider's raw text.
- Restart reconciliation of a pending route: a relay that dies between the failure and the hold commit leaves an unanswered failure with no note; on open, classify the latest runFailure again (with the same identity check) instead of leaving it to /retry on Ultra.
- OAuth token-endpoint throttling: today it is excluded from classification (an ordinary failure). Decide whether it should be a sign-in-class hold or stay a plain failure once pi-ai exposes a typed reason.
- Optional later: automatic continue on the key, keyed to durable run ids so a queued message can never take an ask's answer (round-1 blocker B5).


## Notes

**2026-12-10T00:40:07Z**

Astra r2 additions:
- The hold expiry is checked at the getModel lookup, not at streamSimple dispatch (a race of microseconds).
- The grant identity is sampled from the watcher as the run starts, not from the failed request (matters only with a concurrent sign-in during a pending key check).
