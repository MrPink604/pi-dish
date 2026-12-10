# Review-Gate Chain for Bots (MVP Design)

## 1. Goal and Scope

Bots spend roughly $19–29/week of Opus turns on review-gate plumbing: waking on an author's "committed and pushed" report solely to call `spawn_worker` for the reviewer, then waking again on the reviewer's verdict. This MVP removes the author-to-reviewer handoff turn inside pi-dish while keeping every reviewer verdict (`SHIP`, `SHIP WITH NITS`, `BLOCK`) waking the bot under the 2-round cap.

**In scope:**
- Optional `review` spec on `spawn_worker`: `name?`, `brief` (template), `host?`, `cwd?`, `harness?`, `model?`, `thinking?`.
- Wake-time classification on the existing `WorkerWatch` delivery path.
- Automatic reviewer spawn (as a normal owned worker with its own `WorkerWatch`) and a short passive note written to the bot's transcript without starting a bot turn.
- Full crash/restart safety, degrading to a normal bot wake on any ambiguity or error.

**Explicitly cut from MVP:**
- Auto-sending a "land it" message on `SHIP` (`onShip`): reviewer verdicts always wake the bot, so auto-send would not remove a wake while creating merge-to-main hazard on free-form caveats and send-replay complexity across restarts.
- Multi-round automatic fix loops, generic DAG/after chains, and new browser UI cards (the quiet note reuses `bot-worker-report` custom rendering).

## 2. `spawn_worker` Contract

When `spawn_worker` receives `review`:
1. Validation refuses `report: "none"` (gating needs the author's report), empty `review.brief`, or empty `review.name` (when given).
2. pi-dish appends a short `REVIEW_GATE_CONTRACT` block to the author's `--prompt` asking it to begin its final answer with `STATUS: ready-for-review`, `BRANCH: <branch>`, and `COMMIT: <7-40 hex SHA>` followed by a blank line only when committed, pushed, and ready for review (not merged).
3. In the same commit that records the author in `MemoryDoc.workers[dispatchId]` and starts `WorkerWatch`, pi-dish stores `reviewGate: { spec, state: 'pending' }` on the author's `WorkerRecord`.

Template placeholders expanded into `review.brief` in one non-recursive pass (using function replacement so `$` sequences in reports are never interpreted): `{{sha}}`, `{{branch}}`, `{{report}}`, `{{author}}`, and `{{worktree}}`. Reviewer `host` (default this host), `cwd` (default `~`), and `harness` (default `pi`) follow `spawn_worker`'s own defaults; `name` defaults to `review-<authorName>`.

## 3. Delivery-Path Hook Point

Following the `pd-pqtw` redesign rule, there is **no parallel watch, no report parking, and no separate wait loop**:
- `WorkerWatch.poll` runs the exact existing `sessions resolve` + `sessions show --limit 1 --json` path (never `--max-chars 0`, avoiding the 8 MiB relay cap). It preserves the raw `last.stopReason`, `answerText`, `failed`, and `expired` flags as optional fields on `ReportState` (compatible with pre-upgrade version-2 checkpoints, which omit them and degrade to a normal wake).
- Classification runs **only at wake time** inside `WorkerWatch.report`, right where `handle.submit({ type: 'input', ... })` would wake the bot.

## 4. Wake-Time Classification (Fail-Safe to Wake)

`classifyAuthorReport()` accepts an author report **only** when every condition holds:
1. `worker.reviewGate?.state === 'pending'`.
2. `reports === 1` (any second or later report always wakes the bot).
3. `state === 'finished'`, `!failed`, `!expired`, and `!stopped` (session is open and idle, not crashed/closed or timed out at 24 h).
4. Raw `stopReason === 'stop'` on the last message (rejects `length`, `error`, `aborted`, `toolUse`, and missing `stopReason` that `turnEnd()` synthesizes as `'stop'`).
5. Leading header block (stripping only leading newlines, stopping at the first blank line or EOF) contains **exactly** the three keys `STATUS`, `BRANCH`, and `COMMIT`, each once, at column 0, with no extra/unknown lines (preventing `EXTRA:` or `VERDICT:` smuggling) and values trimmed including U+00A0:
   - `STATUS` is `ready-for-review` (case-insensitive).
   - `COMMIT` is a 7–40 char hex SHA (optional matching single backticks unwrapped).
   - `BRANCH` is a valid non-default git branch ref (no whitespace, `..`, `//`, `@{`, trailing `/` or `.lock`; never `main`, `master`, `HEAD`, `origin/main`, `origin/master`). If the author has `worktree.branch`, `BRANCH` must match it exactly.

Anything else leaves the report on the normal wake path (marking a pending turn-1 gate `'degraded'` so handoffs stop calling it pending).

## 5. Persistence and Quiet Note Delivery

- **Durable state (`MemoryDoc.workers`):**
  - Author record gains `reviewGate?: { spec, state: 'pending' | 'spawning' | 'spawned' | 'degraded', reportRequestId?, reviewerDispatchId?, reviewerRef?, reviewerName?, branch?, commit? }`.
  - Reviewer record gains `reviewOf?: { authorDispatchId, authorRef, authorName, branch, commit }`. Its normal `WorkerWatch` always wakes the bot and prefixes its report with a one-line pointer to the author, branch, and commit (useful even after an idle rollover).
  - `composeHandoff` notes pending/spawned gates and `reviewOf` links on open workers.
- **Quiet note (`ReviewGateEntry = 'bot.review-gate'`):**
  - Submitted via `handle.admit(tx, { type: 'write', requestId, entry: { kind: 'bot.review-gate', model: [{ role: 'user', content: note, timestamp }], data } })` inside the same commit that advances `WorkerWatch` back to `poll`.
  - Mapped to `CUSTOM_TYPES['bot.review-gate'] = 'bot-worker-report'` so the mirror, SSE stream, and existing collapsed worker card display it cleanly; `details.reviewGate` marks it for cost analysis.
  - **Kept out of `INPUT_KINDS`:** a mid-run write at `postTools` cannot hijack `currentInput()` hop attribution or prematurely terminate `answerAsks()`, and rollovers do not label a passive note as "Latest request: ... It was answered". Instead, `isWork()` and `rollover()`'s `tail` include `bot.review-gate`, `show()` aborts any stale idle-rollover draft, and `forceRolloverOnce()` checks `latestEntryId === window[0].id` so a concurrent write is never cut off.
  - **Busy vs. failed inbox:** when the bot is idle with an empty `pi.inbox`, `type: 'write'` appends directly with zero LLM turn. When the bot is busy (`live.run !== undefined`), `pi-durable` queues the write in `pi.inbox` and places it at the next boundary without starting a follow-up run. In the rare stranded-failed-run state (`live.run === undefined && inbox.items.length > 0`), admitting a `write` would drain queued user items and start a run, so delivery falls back to normal `type: 'input'` with the short note.

## 6. Failure Modes and Restart Recovery

| Failure / Crash Point | Behavior |
|---|---|
| Restart while author polls or before `report` runs | `MemoryDoc.workers[id].reviewGate` and `ReportState` persist in SQLite; watch resumes and chains normally. |
| Restart after Commit 1 (`state: 'spawning'`) during `sessions spawn` | Reviewer spawn outcome is unknown. On rerun, `WorkerWatch.report` sees `state === 'spawning'` for the same `reportRequestId`, marks `'degraded'`, and wakes the bot with a warning naming `<reviewerName> · <dispatch8>`. Never spawns twice. |
| `sessions spawn` throws or returns no `sessionId` | Marks `'degraded'` (unless `runtime.signal.aborted` during shutdown, which leaves `'spawning'` for restart recovery) and wakes the bot with the author's report plus the spawn error. |
| Restart after Commit 2 (`state: 'spawned'`, reviewer + its watch recorded), before Commit 3 | On rerun, `WorkerWatch.report` sees `state === 'spawned'` matching `reportRequestId`, skips spawning, idempotently checks `tx.submissionByRequest(conversationId, requestId)`, writes the quiet note, and returns the author watch to `poll`. |
| Pre-upgrade checkpoint or missing/ambiguous header / error / 2nd report | Fails classification -> normal `type: 'input'` wake. |
| Author closed manually or answer taken by `sessions wait` | Normal `WorkerWatch.poll` suppresses report -> no reviewer spawned. |
| Reviewer finishes (`SHIP` / `SHIP WITH NITS` / `BLOCK` / error / timeout) | Reviewer has no `reviewGate`; its `WorkerWatch` always wakes the bot. |
