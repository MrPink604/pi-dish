---
id: pd-4fya
status: open
deps: []
links: []
created: 2026-12-06T18:26:44Z
type: bug
priority: 2
assignee: MrPink604
tags: [spawn, omp]
---
# Spawn: model-mention parser rejects briefs containing regex/shell text

## Trigger
The OMP bridge treats any whitespace-preceded `^<non-space run>` as a model mention: `MODEL_MENTION_SELECTOR = /(?:^|\s)\^([^\s^]+)(?=\s|$)/g` (extensions/pi-dish-bridge/core.ts:47, `modelMentionSelectors` :49-61). A code-review brief containing the regex `^[0-9a-f]{32}\.sh$,` (unquoted, preceded by a space or at line start) yields the selector `[0-9a-f]{32}\.sh$,`. `deliverUserMessage` (core.ts:2217) runs the check for every OMP prompt, and `assertMentionsRegister` (core.ts:2242-2253) throws "OMP cannot register ^... as a model agent: not in this session's model scope" whenever `ompMentionCheck` (extensions/pi-dish-bridge-omp/native-state.ts:212-224) gets no model back from `session.resolveModelMention(selector)`. The browser composer uses the same pattern (src/browser/composer-submit.ts:17).

OMP itself never fails on these tokens. Its `model-mention-syntax.ts` (same regex, `YNt`) leaves unresolved tokens as literal text. Before giving up, it also retries resolution with trailing `.,;:!?` removed (`QNt`). The bridge instead sends the raw token to `resolveModelMention`, so a real mention followed by punctuation, such as `^openai/gpt-4o-mini,`, is probably refused too [INFERENCE: depends on whether `resolve()` strips punctuation itself; OMP's tokenizer does that stripping].

Code fences and inline code are not skipped either. Only a backtick or other non-space character directly before `^` avoids a match.

## Minimal repro (run the parser regex directly; no spawn)
```js
const re = /(?:^|\s)\^([^\s^]+)(?=\s|$)/g;
const sel = t => [...t.matchAll(re)].map(m => m[1]);
sel('Flag names matching ^[0-9a-f]{32}\\.sh$, then report.')   // ["[0-9a-f]{32}\\.sh$,"]  -> spawn refused
sel('Flag names matching `^[0-9a-f]{32}\\.sh$`, then report.') // []  (backtick before ^)
sel('```\ngrep -E\n^[0-9a-f]{32}\\.sh$\n```')                    // ["[0-9a-f]{32}\\.sh$"]  (fences not exempt)
sel('a caret, the hex class 0-9a-f, {32}, an escaped dot, sh')  // []  (described in words)
sel('Previous attempt failed: OMP cannot register ^[0-9a-f]{32}\\.sh$, as a model agent') // matches again
sel('Use ^openai/gpt-4o-mini, please')                            // ["openai/gpt-4o-mini,"]  (trailing comma kept)
```

## Does the caller's context leak into the check?
No, as far as the code shows. spawn_worker (src/core/bot-runtime.ts:1650-1655) runs `pi-dish-sessions spawn --prompt <brief>`. That CLI starts the session and then POSTs the brief alone to the new session's `/prompt` (skills/pi-dish-sessions/scripts/pi-dish-sessions.ts:1655). The server only appends a `<session-refs>` block for resolved `#ref`s, and the bridge checks only that content against the new session's own `lastCtx.sessionManager`. The parser keeps no state between calls, and nothing reads the spawning bot's session or transcript.

A brief that only describes the regex in words does not match (see repro). So the third rejected brief must still have contained a `^token` preceded by whitespace somewhere. The error text names the exact token. One likely source is the rewritten brief quoting the earlier error, which itself contains ` ^[0-9a-f]{32}\.sh$,`. A shell or regex line elsewhere in the brief is another.

Side effect: the refusal comes after the session has launched. Each rejected spawn therefore leaves an OMP worker running without its prompt. spawn_worker reports a failure, so it never records that ref.

## Suggested fix
- Treat `^token` as a mention only when it is shaped like a model reference: `provider/model-id[:effort]` with optional trailing `.,;:!?`, using a character set without `[]{}()\$*+?|` and similar characters. Otherwise it must match a known model or alias from the session's catalog or scope. Strip trailing punctuation as OMP's `QNt` does before resolving.
- Never fail the whole spawn or prompt on a token that is not recognised. Refuse only a token that clearly names a model outside the scope, where the bare `provider/model` resolves to a catalog model, but not to anything in the session's scope. Pass other tokens through as literal text, as OMP does.
- Optionally skip fenced or inline code spans. Apply the same rule in src/browser/composer-submit.ts:17 so the client gate agrees.
- Add a unit test with the regex brief above (accepted) and `^openai/gpt-4o-mini,` (resolved, not refused).

