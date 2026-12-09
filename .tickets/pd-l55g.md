---
id: pd-l55g
status: open
deps: []
links: []
created: 2026-12-09T16:25:06Z
type: bug
priority: 2
tags: [bots]
---
# Bot relay shutdown can lose a token pi rotated in a near-expiry refresh

Astra (pd bot-retry-login round 2): relay shutdown can lose a token rotated by pi's ordinary near-expiry OAuth refresh. bot-runtime's settleCredentialWrites drain is a no-op (bot-runtime.ts ~1141: nothing tracks pi's in-flight auth.json write), and the relay's shutdown timer can win the race (bot-relay.ts ~350, 363-365: close then hard exit). If the refresh rotated the refresh token at the provider and the process exits before auth.json is written, the stored refresh token is already invalidated and the next run fails sign-in. This already happens on main. Fix: make the drain real (await pi's AuthStorage write / refresh promise) before the shutdown deadline, or hold shutdown until no refresh is in flight.

