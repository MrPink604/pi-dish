---
id: pd-u1gw
status: open
deps: []
links: []
created: 2026-12-09T16:04:18Z
type: task
priority: 3
tags: [bots]
---
# Bots: safe automatic re-sign-in after a provider refuses a stored OAuth token

Round 1 of fix/bot-retry-login forced one OAuth refresh and retried on a refused sign-in; it was cut after review (Astra BLOCK). A redesign must address every finding:
1. Credential leak: a ModelsError message from the credential layer can embed provider replies; never put refresh error text in chat, logs or the failure note.
2. Shutdown: the relay's 10 s forced exit can beat settleCredentialWrites(), losing a rotated single-use refresh token; settle before the exit deadline or hold shutdown on it.
3. Stop must cancel a recovery in flight (refresh and its retry).
4. The one-refresh budget was process-local: a relay restart refreshed and retried again. Persist it with the run (durable doc keyed by the failed task).
5. Baseline comparison read the stored token before/after; another process refreshing meanwhile reads as our refresh. Compare under pi-ai's lock or use its refresh result.
6. The caller's 30 s timeout could fire after the provider rotated the token but before auth.json was written.
7. Detection heuristic: misses "Invalid access token" and "has been invalidated"; false hit on "Try again in ~401 min". Prefer the provider's status code / error type over text.
8. A cross-bot ask was answered (settled) at the failed run's end, before the retry ran: the asker got "(it ended its turn without a reply)". Defer answering asks until the retried run ends.
Today a refused sign-in only appends "Sign-in failed. /login to sign in again, then /retry."

