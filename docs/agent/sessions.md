# Controlling peer sessions

The pi-dish-sessions CLI talks only to pi-dish's semantic HTTP routes; it
never writes Pi JSONL or signals processes itself. Every command that takes a
session id also takes a ref (see the `refs` topic). Run the CLI with
`--help`, or `help <command>`, for flags.

## Messaging a session

Three delivery semantics, all queue-safe:

- `send <ref> "..."` — a normal prompt. If the target is mid-turn, pi queues
  it; otherwise it starts a turn.
- `steer <ref> "..."` — delivered *into* the current turn, redirecting work
  in progress. Use when the target is actively working and should change
  course now.
- `follow-up <ref> "..."` — queued for after the current turn completes.
  Use for "then also do X" while a turn runs.

A queued message can be seen and cancelled by the user in the pi-dish UI, and
by the target's own TUI. Without a hold (the default) there is no inbox: a
message to an inactive session means `resume <ref>` first, then `follow-up`.
The exception is a session the host *hibernated* under memory pressure: `send`
and `follow-up` resume it and then deliver (the call takes a few seconds
longer). `steer` never resumes one.

### Peer-message hold (opt-in)

By default a peer message is delivered immediately. A host may set an integer
`messageHoldWindowMs` (milliseconds, default `0` = off) in
`~/.pi/dish/settings.json`; with a positive window the *target's* owning host
holds incoming peer messages for that window instead of interrupting a busy
session:

- `send` and `follow-up` carry their sender, so the owning host can hold them.
  `steer` is an explicit interruption: it carries no sender and always
  delivers now.
- A message with no sender (a caller the CLI cannot identify, or any non-peer
  surface) is delivered immediately — the unheld behavior.
- A held delivery answers `{success: true, held: true, until: <iso>}`
  instead of the usual `{success, result}`; `until` is when the batch flushes.
- Held messages to the same session and delivery mode coalesce into one batch,
  each entry keeping its sender as a header (`[<ref> · <name> · <sentAt>]`).
- A held message to an inactive target waits for an explicit `resume <ref>`.
  The hold never resumes a session by itself, and an explicit resume does not
  shorten an open window — an overdue batch is only retried. A *hibernated*
  target is resumed when its batch is delivered.
- The inbox is durable (`~/.pi/dish/message-holds.json`) and refuses to
  discard pending state it cannot parse. Delivery is best-effort, not
  exactly-once: a batch is retired only after the target's harness
  acknowledges it, so a crash in between can redeliver the batch.

The setting is also exposed through the owning host's `GET /api/settings` and
`PUT /api/settings` (partial update); valid values are integers from `0` through
`86400000` milliseconds.

## Waiting for an answer

`wait <ref>` blocks until the session's turn is over, then prints its newest
message: the final answer, or the question it is waiting on. A session has
settled when it is not working or compacting, its transcript holds more than
`--since` messages, and its newest message is not the user's. The live state
comes from the resolve route; the newest message and the count come from the
transcript window.

- `--since COUNT` is the transcript length from before the work was sent. A
  fresh spawn starts empty, so `spawn --prompt ...` is followed by
  `wait <ref> --since 0`. After `send`, take the count first
  (`show <ref> --limit 1 --json` reports `totalMessages`): a held or queued
  prompt has not reached the transcript yet, and without `--since` an idle
  session settles at once on the answer it already had.
- `--timeout SECS` (default 600) bounds the wait. A timeout exits non-zero,
  as does a session that is not running and has nothing new.
- The header line reads `finished` or `waiting for an answer`; `--json`
  returns `state` (`finished` or `waiting`), `totalMessages` and the raw
  `message`.

## The knowledge base

`kb search <terms…>` lists the knowledge base pages that hold every term
(case-insensitive) with their matching lines; `kb read [page]` prints a page
(`beelink`, `topics/beelink.md`, or `bot:<slug>`, prefixed with its revision
header), or the topic index with one-line summaries when no page is named. When
the calling session was spawned by a bot, `kb search` and `kb read` include
both the shared KB and that bot's own KB, labelled by scope (`--scope
shared|bot` narrows it; `kb read <slug>` checks shared first and falls back to
the spawning bot's KB). Bots write the pages, one per topic, and every entry
ends with its source and the date it was added; look there before working
something out again. There is no `kb write`: bots write with their own
`kb_write` tool.

The knowledge base lives on the hub (`knowledgeRemote` in its
`~/.pi/dish/settings.json`), which advertises the `knowledge` capability.
Without `--host`, this host answers when it serves it, else the first fleet
host that does, through this host's proxy. A host whose fleet does not include
the hub cannot reach it, and the command says the knowledge base is off.

## Reading a session (memory recall)

`read <ref>` renders the transcript as markdown: turn headers, prose in
full, tool calls as one-line summaries, tool results truncated. Newest
messages come last; `--limit N` widens the window and `--before <index>`
pages older history (when older messages exist, `read` prints the exact
command to page back). `show <ref>` returns the same window as raw JSON when
you need message ids or metadata rather than a readable transcript.

Prefer `search` to find the right session first, then `read` it. Reading raw
JSONL files under `~/.pi/agent/sessions/` is almost never the right move —
the parsed routes handle branch navigation, image externalization, and
harness-specific formats that raw JSONL reads get wrong.

## Output bounds

Output is agent-sized by default, and every cut prints one line saying how to
get the rest (a `# …` line on stdout, on stderr under `--json`; `read` ends
with a `— Cut to fit …` line that names the `--before` page holding the
dropped messages):

| Command | Default bound | Lift it with |
|---|---|---|
| `list` | 50 rows, live first | `--limit N`, `--full` |
| `search` | 20 results (the server caps at 100) | `--limit N`, `--full` |
| `read` | about 12000 chars; the oldest messages of the window go first | `--max-chars N` (0 = no cap), `--full` |
| `show` | about 12000 chars of JSON: strings over 2000 chars are clipped, then the oldest messages dropped | `--max-chars N`, `--full` |
| `list`, `search`, `hosts`, `models` text | about 12000 chars, cut at a line | `--max-chars N`, `--full` |
| `list`, `search`, `resolve`, `show` `--json` | rows keep a compact field set (`id`, `ref`, `name`, `cwd`, state, `lastActivity`, …) | `--fields A,B`, `--fields all`, `--full` |

Raw HTTP callers get the same choice from the server: `GET /api/sessions`
accepts opt-in `limit=N` (applied across live, child, then historical rows;
the response adds `total`) and `fields=a,b` (each row keeps `id` plus those
fields). Without them the response is unchanged.

## Host and server state

- `host` — `GET /api/host`: host id, label, version and capabilities. It is
  the "is pi-dish up?" check: it needs no token and fails naming the URL
  when nothing answers. There is no `/api/health`; `load` reads
  `GET /api/host/health` (CPU, memory, disk, GPUs, live sessions, and
  privacy-minimal local owner activity / `ownerBusy`).
- `config` — `GET /api/config`: terminal, tmux and speech-to-text availability.
- `usage [--days 1|7|30|all] [--sort cost|tokens]` — `GET /api/usage-summary`:
  totals, spend by period and the top rows per model, provider, workspace and
  session; `--json` is the whole payload.
- `models [--harness ID] [--cwd DIR]` — `GET /api/models`: the models a
  harness can run, with context window and enabled state.
- `share <ref>` — `POST /api/sessions/:id/share`: a public, read-only HTML
  link to a Pi or OMP transcript (idempotent; the user revokes it in pi-dish).

Each takes `--host NAME` and `--json` (the route's own payload).

## Lifecycle

- `spawn --cwd DIR [--name N] [--harness ID] [--model provider/id]
  [--thinking-level LEVEL] [--prompt "..."] [--private]` — spawns an ordinary,
  durable agent process (not a subagent). The harness defaults to the one the
  calling session runs on, so an OMP session spawns OMP and a Pi session spawns
  Pi; `--harness` crosses over, and the target host is checked for that harness
  before launching. `--thinking-level` sets the model's reasoning level; the
  host rejects a level the model does not offer. A harness that cannot rename
  a session (agy titles its own) ignores `--name`: the spawn still succeeds,
  the prompt is still sent, and `--json` reports the reason as `nameError`.
  `--private` keeps the transcript outside the fleet session backup
  and hides the session from every list, search and per-session command until
  the user enters the PIN in pi-dish (Pi/OMP only; incompatible with
  `--prompt`). `--no-wait` returns the spawn id immediately. Launch
  provenance is recorded in an advisory sidecar so the UI can navigate between
  related sessions; it grants no ownership or lifecycle authority.
- `interrupt <ref>` — abort the current turn; the session stays live.
- `resume <ref>` — bring an inactive JSONL session back as a live process.
- `close <ref>` — graceful shutdown (SIGTERM; extension cleanup runs). There
  is no force-kill: a hung session is for the user to inspect.
- `related <ref>` — parents/children from native Pi lineage plus advisory
  pi-dish launch provenance.
- Hibernation: under memory pressure the owning host stops the longest-idle
  live session that is provably doing nothing (no turn, queued input, dialog,
  background job, live subagent, supervised service, viewer, warm prompt
  cache, or `eval` use in the last 8 hours; idle at least 2 hours). The
  transcript stays resumable and the next `send`/`follow-up` resumes it.
  Live eval kernel state and browser tabs are discarded and named in the
  session's `hibernation` field. Hosts opt out with `"hibernation": "off"`.

### Bulk maintenance

Settings → **Bounce agents** queues a snapshot of owned runtimes. Each host
advertises `capabilities.sessionBounces`; clients aggregate capable hosts,
not the server.

- `GET /api/session-bounces/preview?mode=reload|restart` returns active
  targets with eligibility, reasons, and current safety blockers.
- `POST /api/session-bounces` with `{mode, sessionIds}` returns
  `202 {operation}`. Only explicit IDs are considered; unknown/unowned or
  already-queued targets are skipped.
- `GET /api/session-bounces` returns `{operations}` with per-target
  `waiting`, `executing`, `completed`, `skipped`, `failed`, or `cancelled`
  status and a reason. Successful restarts include `replacementId`.
- `DELETE /api/session-bounces/:id` cancels waiting targets only.

Use Reload for Pi extension changes; use Restart for runtime upgrades or
OMP bridge changes. Bulk Reload requires the Pi bridge's guarded command:
there is no typed-command fallback and no implicit switch to Restart.

Working/compacting parents, queued messages, open input dialogs, and OMP
background jobs or pending deliveries block execution. **Every OMP child
must exit, including idle kept-alive children.** Unknown safety state or
incomplete descendant discovery also blocks. Old bridges lacking safety
reporting require a manual upgrade/restart first.

A bot's Restart waits for its run (a code mode script is part of it) and for
input queued behind it, not for the workers it watches, whose watches resume
after the restart. When pi-dish starts, it queues a Restart by itself for each
bot whose relay records another build than the server's, or none.

Runtime identity and safety are rechecked before execution, using the
existing restart ownership proofs. Restart cannot atomically lock external
TUI input: do not start a new turn there while maintenance is executing.
The individual Restart agent control remains an immediate manual action;
it does not implicitly enqueue a safe bulk operation.

Requests survive browser closure, not server restart; operation history is
bounded and process-local. There is no force mode or automatic retry after
an ambiguous failure. Inspect the runtime before submitting again.

## Capability degradation

- A live session with the pi-dish bridge is fully controllable.
- A pi-dish-owned RPC session is controllable through the common server
  surface.
- An inactive JSONL is readable and resumable.
- A session created by another launcher with no bridge may be
  historical-only.
- Native Pi `parentSession` and pi-dish launch provenance improve navigation
  but do not imply ownership.
