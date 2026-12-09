---
id: pd-h8oz
status: open
deps: []
links: []
created: 2026-12-09T23:18:01Z
type: bug
priority: 2
assignee: MrPink604
tags: [pi-1.9]
---
# Pi 1.9: review follow-ups (Ultra summaries/pricing/login link, tree leaf, appendUsage, ask IDs)

Follow-ups from Astra's round-1 review of the pi 1.9 bump (commit 54a7db88, branch chore/pi-1-9; review session 01a25d09-5). Non-blocking; quoted verbatim.

1. Branch summaries fail on google-ai-ultra — src/core/pi-sdk.ts:469–477:
> "A signed-in Ultra session cannot summarize an inactive branch. I reproduced `no API key for google-ai-ultra` with `auth.ok === true` and an `Authorization` header: Ultra intentionally supplies no `apiKey`. Use the runtime's authenticated `streamSimple` for summarization, or accept successful header-only auth. The new leaf passed at line 461 is correct."

2. Web tree current-leaf shortcut — src/browser/transcript-tree.ts:230–234:
> "The web tree treats selecting the current leaf as an unconditional no-op. In 1.9 a user or custom-message leaf moves to its parent and returns text to edit. Keep the shortcut only for entries that actually remain the leaf."

3. Ultra sign-in card drops the Unpaid Services terms link — extensions/pi-dish-bridge/pi-login.ts:16–22:
> "Remote Google login shows the prompt-review disclosure but drops its separate Unpaid Services terms link. Carry validated HTTP(S) info links through to the sign-in card, separately from the authorization button."

4. Ultra's zero rates labelled free — src/core/harness-pricing.ts:45–52, src/core/pi-sdk.ts:168,241, src/core/session-api.ts:311:
> "Ultra's four models report zero rates because they consume a paid plan allowance. Dish treats them as priced at zero and labels them free. Apply the subscription/unpriced rule to both usage and picker projections; preserve genuine nonzero rates."

5. pi.appendUsage() entries not counted — src/core/session-files.ts:930–931,1081–1083:
> "Pi extensions can now record non-message usage with `pi.appendUsage()`. A synthetic entry with 100 input tokens, 10 output tokens and $2 cost contributed zero to Dish's index. Count these entries in stats and indexing using their own timestamp, model and provider, without inventing an assistant turn; invalidate cached projections."

6. Ask IDs unvalidated at ingress — src/core/bot-handlers.ts:360–366,383–388:
> "Legacy caller-supplied ask IDs can contain NUL or a lone surrogate. I exercised the NUL case: 1.6 stored it, and 1.9 refused the whole DB migration, leaving schema 2 and the notebook intact. Normal generated ask IDs are UUIDs. Reject unsupported IDs at ingress and preflight legacy stores before rollout."
(Preflight of beelink's 14 bot stores on 2026-12-09 found none; all migrated 2 -> 3.)

