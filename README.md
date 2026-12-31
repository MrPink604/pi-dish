# pi-dish 📡🍽

A web (and phone) remote control for [pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)
and selected Pi-lineage coding-agent sessions. Start an agent in tmux at your
desk, then steer it from the couch: watch it stream, answer its dialogs, send
follow-ups, switch models, and read back through old sessions — all from a
browser on your LAN.

Full disclosure: this repo is ~100% vibecoded. A human had opinions and a
coding agent typed. It works well enough that said human uses it every day
from their phone, but read the next section before you get any ideas about
exposing it to a network you don't fully trust.

## What it looks like

![Session view: workspace sidebar, rendered markdown with highlighted code, tool activity folded into an accordion](docs/screenshots/desktop-main.png)
*A live session: workspace-grouped sidebar, markdown + syntax highlighting, per-turn tool activity folded away, and the mood extension doing its thing above the composer.*

| Mid-turn: elapsed timer + running tool, live tool panel, steer/follow-up | Extension UI: widget cards and status badges render natively |
|---|---|
| ![Streaming mid-turn with working badge and live tool panel](docs/screenshots/desktop-streaming.png) | ![Extension widget card above the composer](docs/screenshots/desktop-widget.png) |

<p align="center">
  <img src="docs/screenshots/mobile-drawer.png" width="300" alt="Session sidebar as a slide-out drawer on a phone">
  <img src="docs/screenshots/mobile-session.png" width="300" alt="The same session on a phone">
</p>

(All screenshots are staged fixture data — regenerate with `npm run shots`.)

## Security and trusted access

Understand what this server is before running it:

- **No authentication by default.** Anyone who can reach the port can drive
  agents unless an authenticated proxy or pi-dish's optional bearer gate
  protects it. Configure `PI_DISH_TOKEN` or `~/.pi/dish/token` to require a
  bearer token for `/api` and `/hosts` requests. The host descriptor, static
  UI, and published share/page routes remain public; there are no user accounts.
- **The UI drives coding agents.** Sending a prompt to a pi session means an
  agent with shell access executes things on your machine. Reaching this
  server is functionally equivalent to having a shell on the host.
- **It binds `127.0.0.1:3333` by default** — localhost only, nothing else
  can reach it out of the box. To use it from your phone you must opt in by
  setting `HOST` (e.g. `HOST=0.0.0.0` for all interfaces, or your Tailscale
  IP to expose it to your tailnet only) or by putting a reverse proxy in
  front. Without an access gate, everything on that network can drive agents.
- **Plain HTTP.** No TLS. Prompts, session transcripts, and everything else
  travel in cleartext.

Rules of thumb:

- Never port-forward it to the internet. Not "with a strong hostname" —
  never.
- On a home LAN you trust, fine, that's the intended use case.
- For anything beyond that, put a real front door on it: a VPN like
  Tailscale or WireGuard, or a reverse proxy that actually does auth
  (Caddy/nginx with basic auth, oauth2-proxy, Authelia, …) with pi-dish
  bound behind it. The proxy does authentication and TLS; pi-dish just
  serves whoever the proxy lets through.

## What it does

- **Session list** — live pi sessions in a sidebar (grouped by workspace,
  pinnable, collapsible) with per-row model and context use, plus your full
  session history from pi's JSONL store. Status dots for working / unread
  activity; search across every session, and save reusable filters as chips.
- **Live streaming** — markdown renders live mid-stream via an incremental
  block renderer; tool activity folds into per-turn accordions; a working
  badge shows elapsed time and the currently running tool. When the phone
  returns to the chat, it reconnects a missing or stale stream and catches
  up on messages written while the app was asleep.
- **Prompting** — send prompts, steer mid-run, or queue follow-ups. Paste, drop
  or attach any file: images reach the model as images (downscaled
  client-side, phone photos are huge), and everything else is uploaded to the
  session's host and named in the prompt by path (see
  [File attachments](#file-attachments)). Per-session
  drafts, kept by the session's host so a prompt started on one device or
  pi-dish UI continues on another (a newer draft from another device is
  offered, never typed over; private sessions keep drafts on the device), and
  prompt history (ArrowUp, or the composer's history button on
  touch; Settings → Sent prompts copies or clears it per session), OMP's
  predicted next prompt (a "Suggested" row above the empty composer once a turn
  finishes: tap it, or press → in the composer, to edit it before sending; OMP
  makes the prediction itself, one extra billed request per turn, unless its
  `composer.predictions` setting is off), `@file`
  fuzzy autocomplete, and `#` fuzzy autocomplete over your sessions — picking one inserts its ref, and the
  agent receives it as a resolved handle it can read or message rather than an
  opaque id.
- **Slash commands** — `/compact`, `/model`, `/name`, skills, prompt
  templates, and more, routed to the session instead of the model (support
  matrix below).
- **Extension UI** — pi extension dialogs (select/confirm/input/editor),
  OMP's native `ask` (question lists, and since OMP 18.18.3 HTML forms rendered
  with native controls) and OMP's approval prompts (tool
  approvals, agent `cfg://` settings changes, issue-report consent) dock into
  the session's chat box: they take over the composer while expanded, minimize
  to a backgroundable bar, and stay scoped to their session when you switch
  away; approvals mark the session as waiting for an answer like an ask.
  Extension widgets/status badges plus OMP todos, plan mode, and prewalk state
  render natively.
- **Session controls** — model switcher (mirrors pi's scoped-models
  settings), thinking-level toggle, OMP fast mode (the `/fast` priority
  service tier, as a lightning bolt beside the context readout that fills
  when engaged), session rename, response performance and
  estimated-spend details, HTML export via pi's own exporter, session tree for
  branching — a branch map beside one conversation path at a time, with
  `‹ 2/3 ›` switchers at each fork, defaulting to user/assistant messages —
  and "branch from here" on any message (⑂ beside 🔗, or the ⋯ menu on
  touch screens). Optional branch summaries (pi's `/tree` summarize flow)
  inject an LLM summary of the branch you're abandoning, so explored
  dead-ends still inform the conversation.
- **Fleet view** — the Fleet button at the bottom of the sidebar opens one card per
  host: live, working and waiting session counts plus coarse CPU, memory and
  home-disk use, refreshed every 10s only while the view is open. It also
  holds the fleet-wide controls: adding hosts, Bounce agents and session
  recovery. Agents read the same numbers with the sessions CLI's `load`
  command (`load --all-hosts`) before starting heavy work.
- **Bounce agents** — Fleet → Bounce agents queues Reload or Restart for
  selected pi-dish-owned runtimes across capable hosts. Busy agents wait;
  OMP parents also wait for every child to exit, including idle children.
  Preview eligibility, inspect per-agent blockers, and cancel waiting work.
- **Usage insights** — quiet per-response effective speed by default, with
  device-local metadata density controls and click-through token/cache/cost
  details. The composer shows the likely remaining provider-cache lifetime
  when response telemetry makes one inferable; response details show its
  retention basis, and session stats count provider-confirmed hard misses.
  The global Settings → Usage view has Usage, Prompt cache timings, and Limits
  subtabs. Usage summarizes estimated spend by day, model, workspace, and
  session, lists bots' own model calls apart in a Bots section (by bot, then
  by model), with an optional server-wide monthly warning, and pivots every
  cost into read (uncached), cached read, output, and cache-write buckets — a
  Spend-by-bucket section, a Models/Cost-buckets chart stack toggle, and
  breakdown tooltips on the KPI tiles and rows. Known legacy totals without
  a component split remain visible as Unattributed. Prompt cache timings
  shows cache token shares alongside overall response timings and per-host
  learned cache lifetimes; cache lookup latency is not recorded separately.
  Spend is estimated from each session harness's cached model-catalog
  pricing, not provider billing; an asterisk marks the known subtotal when
  calls with unavailable pricing were omitted, and their count is shown.
  Where a harness CLI can report them (OMP's `usage`), Limits shows each
  provider account's quota windows (5-hour, weekly, …), percent used, and
  reset countdown — no running session needed, and account identifiers
  never leave the server. Limits lists hosts that couldn’t report alongside
  the available results. Hosts with the same name are distinguished by ID.
- **Reading tools** — in-session search (Ctrl+F) jumps directly to a bounded
  window around the match, with explicit controls for unloaded history gaps;
  focus mode hides tool noise, and messages have copy buttons.
- **Files and diffs** — tap a file mention in a transcript to read it in a
  viewer (raw link plus a 🌐 publish action), or open the session workspace's
  aggregate uncommitted diff from the header. Select text in a file or lines
  in the diff to leave anchored comments for the agent (below).
- **Rich content** — markdown with syntax highlighting, KaTeX-typeset
  `$…$`/`$$…$$` math in the transcript and in published/rendered file pages,
  Mermaid and SVG fenced diagrams rendered theme-matched with source and
  zoom controls, and markdown tables with click-to-sort headers and a row
  filter — all from locally vendored assets.
- **Mobile-first** — the whole point. Slide-out drawer, slide-up control
  panel, touch-sized everything. Installable as an app with push
  notifications when a session finishes or waits for you (over https).
- **Themes** — solarized dark by default, a neutral "graphite" built in, and
  bring-your-own: drop a JSON file of token overrides in `~/.pi/dish/themes/`
  (e.g. `mytheme.json` containing `{"--bg-dark": "#101014", "--accent":
  "#7aa2f7"}` — the full token list is the `:root` block at the top of
  `public/style.css`) and it appears in the theme picker in Settings.
- **Terminal** (opt-in) — a real shell at the session's cwd, in a panel
  under the transcript (xterm.js + node-pty). The shell survives phone
  screen-locks: the PTY lives server-side and reattaches with scrollback.
  Mobile gets an extra-keys bar (esc/tab/ctrl/arrows/^C). For sessions
  running in tmux (including headless spawns in the hidden tmux session),
  the panel's ⇆ button swaps the shell for a live view of the pi TUI's own
  tmux pane — grouped-session attach, so window switching on the phone
  never yanks your desktop client around — and the extra-keys bar grows a
  button for the server's prefix key. Off by default —
  start with `PI_DISH_TERMINAL=1` to enable, and reread the security
  section first: this hands a raw shell to anyone who can reach the port
  (the prompt API already executes code via the agent, but the terminal
  removes even that indirection).
- **No CDN dependencies** — `marked`, `highlight.js`, `katex`, `mermaid`,
  `three` (glTF/KTX2 3D viewer, lazy-loaded), `xterm`, and a symbols-only Nerd
  Font (terminal prompt glyphs) are vendored, so it works on LAN clients with
  no internet.

The skill CLI sources under `skills/` are authored in TypeScript; run
`npm run build:edges` after changing them. Runtime JavaScript is checked in,
so ordinary installs and installed skill symlinks do not need a TypeScript
loader. See the [runtime build guide](docs/typescript.md#native-extensions-and-skill-clis).


## Requirements

- Node.js 22.19+
- At least one supported agent CLI: [Pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)
  (`pi`), [Oh My Pi](https://github.com/can1357/oh-my-pi) (`omp`), or
  [Prime Agent](https://github.com/PrimeIntellect-ai/prime-agent)
  (`prime-agent`)
- A network you trust (see above)

## Setup

pi-dish discovers Pi and OMP sessions through bridge extensions that register
each agent and expose a control socket, and Prime sessions through Prime's
resident daemon (Prime 0.10+ is a native binary with no extension loader). The
installer reconciles the runtime dependencies, the Pi and OMP bridges, and
every bundled skill. When the Prime CLI is installed but uv (required by
Prime's Python kernel for its first tool run) is missing, the installer
installs uv to `~/.local/bin`:

```bash
git clone https://github.com/MrPink604/pi-dish
cd pi-dish
./install.sh
```

The bridge links land in `~/.pi/agent/extensions/pi-dish-bridge` and
`~/.omp/agent/extensions/pi-dish-bridge-omp`. Every bundled skill directory —
each one containing a `SKILL.md`, which excludes the shared `skills/lib` CLI
core — is linked into the Pi, OMP, and Prime agents' default `skills/`
directories. Prime 0.10 discovers user skills under
`~/.prime/agent/skills/`, so a Prime session can run the pi-dish CLIs.
`PI_AGENT_DIR`, `OMP_AGENT_DIR`, and `PRIME_AGENT_DIR` override those
destinations for an isolated install, and `./install.sh --links-only` skips
`npm ci`. Rerunning the installer also removes the retired Prime extension
links from `~/.prime/agent/extensions/` when they still point into this
checkout.

For a staging checkout, run `./install.sh --deps-only`. It only runs `npm ci`
in that checkout: it does not create, update, or remove agent bridge or skill
links, or install the optional Prime `uv` tool.

`pi-dish-pages` teaches agents to publish HTML artifacts,
`pi-dish-comments` gives them a small CLI-backed inbox for anchored feedback,
and `pi-dish-sessions` lets an agent spawn and interact with ordinary peer Pi
sessions through the existing server controls. Ask an agent to "publish the
plan as a page" and you get back a link; see "Published pages" below.
In Skills, **Draft refinement** uses `pi-dish-skill-refine` by default.

The installer always symlinks rather than copying, so pulling the checkout
updates every installed bridge and skill in place. It refuses to replace a
real file or directory at any managed destination; remove or relocate that
conflict explicitly, then rerun it. A stale copied bridge loaded alongside
the current one can race for the session socket.

### Oh My Pi and Prime Agent

The new-session picker can also launch OMP and Prime in tmux.

OMP's permanent thin wrapper is `extensions/pi-dish-bridge-omp/index.ts`. It
loads automatically in OMP sessions started outside pi-dish because the
installer links it into OMP's extension discovery directory
(`~/.omp/agent/extensions/`). Managed launches pass a generated module under
`~/.pi/dish/launch-wrappers/` that imports the same thin wrapper and embeds
the one-launch correlation token; the host package imports live there because
OMP resolves bare specifiers only inside the importing extension's own tree.
OMP uses the shared public-extension bridge and never starts or falls back to
native RPC.

Prime Agent 0.10 is a native Rust binary with no TypeScript extension loader,
so there is no Prime bridge. pi-dish becomes another client of Prime's
resident daemon (protocol `prime-agent.daemon` v7, the same transport
`prime-agent attach` uses): it reads live root agents from the daemon roster
and drives prompt, steer, follow-up, abort, compaction, model/thinking,
rename, tree and queue operations over the daemon's Unix socket. Managed
launches still run the Prime TUI in a pi-dish tmux pane, so the terminal view,
`prime-agent list`, and `prime-agent attach` keep working. Ownership uses the
daemon's own identity: a launch is recognized by its new roster root in the
launch cwd and recorded with that root's agent id, worker instance and
transcript; close and restart refuse without a matching record and a
verified pane process. Manual Prime sessions stay controllable but
uncloseable. History is discovered from `~/.prime/agent/sessions/`. See
[docs/prime-agent.md](docs/prime-agent.md) for the full status and gaps.

### Antigravity (`agy`)

pi-dish drives Google's Antigravity CLI through its official Agent Client
Protocol server, `agy acp`. The new-session picker lists **Antigravity** when
`agy` (or `PI_DISH_AGY_COMMAND`) resolves on the host. Each live session runs in
its own pi-dish-owned tmux window: a small relay (`lib/agy-relay.js`) owns the
`agy acp --dangerously-skip-permissions` child, writes the transcript, and
registers as a normal bridge session. The pane is the terminal view of the
relay, so the agent does not die with the pi-dish server. `agy` keeps its own
sign-in. Run `agy` or `agy acp --login` once on the host; pi-dish never reads
its tokens. The client identifies itself to `agy` as `pi-dish`.

- Prompt, steer (a prompt during a turn) and abort work. Follow-up queueing,
  compaction controls, rename, tree and HTML export are refused, because ACP
  has no equivalent. `agy`'s own slash commands (`/goal`, `/plan`, `/compact`,
  …) are sent as prompt text.
- Questions from `agy`'s `ask_question` tool open the normal ask dialog
  (ACP form elicitation). An unexpected permission request opens a select.
- New sessions can pick a Gemini base model and its thinking level. The
  picker is filled from `agy models`, so the per-level variants
  (`-low`/`-medium`/`-high`/`-xhigh`) appear as one model; Claude and GPT
  rows are hidden. Live sessions switch model and thinking through ACP.
- Subscription quota windows (`5 hours` and `7 days` on `google-antigravity`)
  appear in the Usage → Limits view via `agy -p /usage --output-format json`
  (zero tokens, no token-file reads).
- History: pi-dish writes a Pi-format transcript live under
  `~/.pi/dish/agy/sessions/<id>.jsonl`, with the raw ACP frames beside it in
  `<id>.acp.jsonl`. Search, usage and comments read that transcript. `agy`'s
  own store under `~/.gemini/` is never parsed.
- Lifecycle: close kills the relay pane, which closes the ACP child and
  removes its registry claim and socket. Resume and restart respawn the relay
  and reopen the conversation with `session/resume`. A turn that is running
  when pi-dish restarts keeps running in the pane; the server rediscovers the
  session and reconnects to the stream. Memory-pressure hibernation closes
  idle `agy` relays like idle OMP panes, never mid-turn or with an open
  question; the next message resumes the relay. Session recovery continues an
  interrupted `agy` run with the usual recovery prompt.
- A start that does not register within the spawn timeout (30 s) keeps its
  record under `~/.pi/dish/agy/start-logs/` (the newest 20): the relay's
  handshake steps with timings, the `agy` version and exit status, how much
  `agy` wrote to stderr, and recognised events (Code Assist calls, HTTP
  statuses, known errors) from `agy`'s own log in `~/.pi/dish/agy/logs/`. No
  `agy` output is copied verbatim. The error names the last step and the file.
  Successful starts leave no record.
- Conversations started in the `agy` TUI appear in pi-dish automatically: an
  import runs shortly after startup, every 15 minutes, and on
  `POST /api/harnesses/agy/import`. It replays each new or newer conversation
  through `session/load` into a fresh transcript, and keeps the previous copy
  as `.bak`. Replayed history omits some question answers and text, so
  imported transcripts are marked as imported. Resume uses the same replay
  when `agy` has turns pi-dish has not seen. To turn the automatic runs off,
  set `agyImportIntervalMinutes: 0` in `~/.pi/dish/settings.json` or
  `PI_DISH_AGY_IMPORT_INTERVAL_MS=0`.

Google's terms permit an interactive ACP client like this on a consumer
subscription. They name agent- or schedule-driven prompts on `oauth-personal`
as a breach, which applies to peer messages, routines and recovery; using
`GEMINI_API_KEY` or Vertex auth avoids that. See
[TASKS/antigravity-acp.md](TASKS/antigravity-acp.md) for the protocol
evidence and design.

### Worktree spawns

`POST /api/sessions/new` accepts an optional `worktree: { branch, base?, path? }`
object (forwarded by `pi-dish-sessions spawn --worktree-branch <branch>
[--worktree-base <ref>] [--worktree-path <dir>]` and bots' `spawn_worker` tool)
to create a git worktree on the target host and launch the new session directly
inside it. `cwd` must point inside a git repository (`git -C cwd rev-parse
--show-toplevel`); `base` defaults to `origin/main` and `path` defaults to a
sibling of the repository root named `<repo-basename>-<branch-slug>`.

Before mutating anything, the target server validates the branch name
(`git check-ref-format --branch`) and path characters and refuses if the branch
or path already exists, `cwd` is not a git repo, or the target path lies inside
the repository root or `.git`. It then runs `git fetch origin` (non-fatal;
reported as a warning; timeout overridable via
`PI_DISH_WORKTREE_FETCH_TIMEOUT_MS`, default and cap 30000 ms), creates the
worktree with `git worktree add --no-track -b <branch> -- <path> <base>` (so
the new branch does not track `origin/main`), runs `npm ci --allow-remote=root`
when `package-lock.json` is present (non-fatal; reported as a warning; timeout
overridable via `PI_DISH_WORKTREE_NPM_CI_TIMEOUT_MS`, default and cap
120000 ms), and starts the session with `cwd = <path>`. If the harness launch
fails definitively after the worktree is created, pi-dish rolls back the
worktree and branch automatically; if the launch outcome is uncertain and a
harness may still be running, pi-dish keeps the worktree and names its path and
branch in the error. Capable hosts advertise `capabilities.spawnWorktree: true`
from `GET /api/host`, and `pi-dish-sessions spawn` fails closed against older
peers rather than silently launching in the shared `cwd`.

### Private sessions

`POST /api/sessions/new` accepts `private: true` (and `pi-dish-sessions spawn
--private` forwards it) to keep a new transcript out of the ordinary session
store. Pi and OMP write it under

```
$XDG_STATE_HOME/pi-dish/private-sessions/<harness>/   # defaults to ~/.local/state
```

with the root created `0700`. The fleet's hourly session backup only copies
the normal harness session directories, so this root is never captured while
it stays outside those paths. The files are otherwise ordinary harness JSONLs
that open, resume, restart and auto-recover like any other session; OMP
subagents of a private parent stay beside it in that root. Sessions whose file
is inside a private root carry `private: true` on the session row, and
`GET /api/harnesses` reports `privateSessions` per harness (Prime is
unsupported: its RLM artifacts live in the backed-up
`~/.prime/agent/session-artifacts`).

Private sessions are hidden until a PIN reveals them. Each host stores only a
scrypt hash of its PIN in `~/.pi/dish/private-pin.json` (0600); set or change it
under Settings → Private sessions PIN, one host at a time: the PIN goes only to
the host chosen there. The sidebar's eye button asks for the PIN of one host
(in a fleet, a host picker names which one receives it; open it again to
unlock another host or hide them all) and
`POST /api/private-sessions/unlock` returns an in-memory unlock token. Requests
without that token (`X-Pi-Dish-Private-Unlock` header, or the
`privateUnlock` query parameter on the event stream and terminal socket) never
see a private row in `/api/sessions`, `/api/search`, `/api/sessions/resolve`,
related/lineage rows or per-session usage rows, and every
`/api/sessions/:id/…` route and terminal upgrade for a private session answers
404. Push notifications for a private session omit its name and preview.
Tokens last until the tab reloads, the eye button locks again
(`POST /api/private-sessions/lock`), the PIN changes or the server restarts.
Five wrong PINs start an escalating lockout (30 s doubling to 15 minutes).
With no PIN set, private sessions stay hidden. `spawn --private` cannot send
a first prompt, because the CLI cannot see the session it created.

Any closed session's transcript can be deleted:
`DELETE /api/sessions/:id` (Stats → Delete transcript) permanently removes a
closed session's JSONL and, for OMP, its sibling subagent directory. The file
must be a regular `.jsonl` inside one of the harness's session roots; a live
session, a live subagent in the subtree, or a live OMP parent of the transcript
is refused with 409. Prime's RLM artifacts are left in place.

OMP's `ask` tool uses the same UI context OMP gives extensions, so the wrapper
races its browser form against the local TUI form and the first answer wins.
OMP's exported `AgentSession` getters drive bridge-owned `Todos`, `planmode`,
and `prewalk` projections; they are capability-detected, so an older OMP keeps
ordinary bridge behavior instead of failing extension load. Captures are keyed
by the session's `SessionManager`, so in-process subagents never drive the
parent session's widgets.

To delegate to another model **inside the current OMP session**, type `^` in
the pi-dish composer and select a model from that session's catalog. For
example, `Ask ^opencode/deepseek-v4.1-flash to review this change` registers
OMP's session-local, general-purpose model agent; the parent session keeps its
own model. The agent can reuse that model agent on later tasks without another
mention. OMP registers only selectors inside the session's model scope — the
same `enabledModels` (filtered by credentials) list as its `Alt+P` picker — and
leaves anything else as literal text; pi-dish therefore lists that same scope
as the session catalog and refuses an out-of-scope mention with the scope in
the error instead of sending inert text. Steers carry a mention, as in OMP's
TUI; queued follow-ups and prompts held during compaction do not, so pi-dish
refuses those as well. After OMP expands a mention, the transcript shows `^`
plus the registered agent name in the user bubble instead of the internal
`<model .../>` annotation.

Current alternative-harness support is capability-detected:

| Feature | OMP | Prime Agent |
|---|---|---|
| Prompts, steering, follow-ups, abort, model/thinking controls | Supported through the bridge | Supported through the daemon |
| Compaction | Supported on live capable bridges | Supported through the daemon |
| Tree read and navigation | Supported live, with a reachable tmux pane for command-context handoff | Supported through the daemon |
| Harness queue list/cancellation | Unavailable | Read-only queue state in the session row; queued follow-ups can be cancelled |
| Fast mode (priority service tier) | Supported through the bridge on eligible models; session pricing prefers OMP's tier-adjusted reported cost | Unavailable |
| `persistent` thinking level (OMP's 24-hour task mode) | Offered with a one-line hint only on models whose OMP catalog reports it (currently Codex `gpt-6.3-astra`); new sessions, resumes and `spawn_worker` may use it, routines and bots may not | Unavailable |
| Side chats (`/btw`) | Supported on live capable bridges: `/btw <question>` opens an ephemeral side chat forked from the live context; answers stream into a composer panel, follow-ups go to the side chat until it is closed (✕ or Esc), and nothing enters the transcript. The main turn keeps running. Follow-ups carry earlier side turns on OMP ≥ 18.6 | Unavailable |
| Provider sign-in (`/login`) | Supported on live capable bridges | Unavailable |
| Read-only HTML export and sharing | Supported | Unavailable |
| Inactive JSONL mutation through Pi's SDK | Unavailable | Unavailable |

Older bridges may advertise fewer capabilities. An OMP session launched by
pi-dish can be closed remotely: pi-dish
revalidates its launch token and exact tmux pane process identity, proves the
live OMP process belongs to that pane, then kills the pane and waits for its
captured process tree to exit. OMP sessions launched outside pi-dish remain
uncloseable. For Prime, **Close session** stops the pi-dish-owned root agent
through Prime's daemon (`kill` on that agent id), waits until the daemon
roster drops it, then closes only the verified client pane. Other roots and
the shared daemon remain running; the transcript stays resumable. This also
works if the original client pane has already gone. The spawn record's agent
id, worker instance and transcript must match the live roster row, and the
pane process must still be the recorded client; missing evidence or a
replaced pane fails closed. The implementation is verified on Linux with
Prime 0.10.2's daemon protocol 7; manual sessions remain uncloseable.
**Restart agent** uses the same verified daemon stop, then resumes the
transcript in its original live tmux pane with fresh ownership. It aborts
in-progress work; other roots keep running. A missing pane remains Close-only,
and Prime remains excluded from bulk Bounce. Older remote Dish hosts still
show their client-only “Detach client” operation.

Use `PI_DISH_OMP_COMMAND` or `PI_DISH_PRIME_COMMAND` when a CLI is not on
`PATH`, analogous to `PI_DISH_PI_COMMAND` for Pi.

To make OMP's built-in `/share` publish its native live export through
pi-dish instead of OMP's default share service, install the optional custom
share hook:

```bash
mkdir -p ~/.omp/agent
ln -s "$PWD/extensions/pi-dish-share-omp.mjs" ~/.omp/agent/share.mjs
```

OMP sessions launched by pi-dish inherit `PI_DISH_URL` automatically. For an
OMP process launched elsewhere, set it to the reachable pi-dish server, for
example `PI_DISH_URL=http://127.0.0.1:3333 omp`. OMP builds the HTML before it
calls this hook, so the resulting pi-dish link preserves OMP's native viewer,
effective system prompt, active tool list, and OMP-specific transcript entry
types. Set `PI_DISH_SHARE_BASE_URL` on the pi-dish server when the returned
link should use a different public origin.

The share button in pi-dish also uses OMP's native renderer. While the OMP
session is live, the bridge supplies the current system prompt and active tool
descriptions to that export. An offline historical JSONL still renders all of
its persisted OMP records natively, but cannot reconstruct runtime-only prompt
or tool state that OMP did not write to the file.

The current real-host compatibility canary is pinned to OMP 18.5.0 (run with
Bun 1.3.14) and Prime Agent 0.10.2. See Development for the isolated install
and test command.

After that, any `pi` you launch (TUI in tmux, headless, spawned from
pi-dish) writes an instance-scoped entry under `~/.pi/dish/sessions/` and opens
a hashed Unix socket under `~/.pi/dish/sockets/`. Already-running sessions pick
the extension up after a `/reload`.

Unix socket paths have a small platform limit. The bridge checks the full
UTF-8 path against a conservative 103-byte ceiling before it starts. If your
home path makes the default too long, set a short **absolute** directory for
every `pi` process (and for pi-dish) rather than relying on an automatic temp
fallback:

```bash
export PI_DISH_SOCKET_DIR=/run/user/$(id -u)/pi-dish
npm start
```

The bridge creates a missing directory with mode `0700` and automatically
tightens its owned default `~/.pi/dish/sockets/` directory from older releases
to `0700`. An override whose resulting full socket path is too long is still
rejected. An existing override directory must already be owned by the current
user with mode `0700`; pi-dish reports an actionable error instead of changing
arbitrary override permissions. pi-dish forwards the setting to sessions it
launches in tmux; independently launched `pi` processes must inherit it from
your shell or service environment.

Then start the server:

```bash
npm start                 # http://127.0.0.1:3333 — localhost only
PORT=8080 npm start       # different port
HOST=0.0.0.0 npm start    # expose on all interfaces (LAN)
HOST=100.x.y.z npm start  # or just your Tailscale IP
PI_DISH_TERMINAL=1 npm start  # enable the in-browser terminal (off by default;
                              # a raw shell for anyone who can reach the port —
                              # see the security section)
```

To open it from your phone at `http://<your-machine>:3333` you need one of
the `HOST` overrides above, or a reverse proxy in front of the localhost
bind (see the security section; you did read the security section?).

### Cache TTL overrides

pi-dish infers provider prompt-cache expiry from session telemetry. If your
gateway or provider account uses a different cache header, describe that policy
in the private host config at `~/.pi/dish/settings.json`:

```json
{
  "cacheTtlOverrides": [
    { "model": "opencode-go/deepseek-*", "ttl": "24h", "basis": "minimum" },
    { "provider": "openai", "ttl": "1h" },
    { "provider": "openai-codex", "ttl": "1h" },
    { "provider": "anthropic", "ttl": "1h" }
  ]
}
```

Rules are checked in order; the first match wins. Each rule may constrain a
`provider`, a `model`, or both. Model selectors accept full `provider/model`
slugs, bare model IDs and `*`/`?` globs (`*` does not cross `/`). `ttl` accepts
whole minutes, hours or days from `1m` through `365d`. `basis` is optional:
`fixed` is the default, while `minimum` renders the countdown as “at least” and
`estimate` marks it as approximate. Invalid rules are ignored.

`opencode-go/deepseek-*` already has a built-in 24-hour minimum, so its example
rule is only needed to replace that default. User rules win over built-in
provider inference, apply without restarting pi-dish, and invalidate cached
session projections. They only teach pi-dish the policy you configured; they do
not send cache headers or change a provider's retention.

### Learned cache TTLs

Beyond the built-in defaults, pi-dish measures real provider cache behavior
from your session history. Every cache-active response is treated as a probe
of whether the provider's cache survived the idle gap before it; per
provider/model (and per Anthropic cache tier) a logistic warmth curve is fit
over a 45-day sliding window, recent probes weighted higher. The window keeps
at most 24 probes per doubling of the idle gap, so seconds-apart tool-loop
turns cannot crowd out the rare long-idle returns that show where a cache
actually expires. Once enough probes with both hits and misses bracket the
crossing, projections switch to the learned TTL (shown as `~` with a
`learned` basis) — including providers with no built-in window at all, which
otherwise show no countdown. Documented `fixed` retentions and your
`cacheTtlOverrides` always win; the learner only replaces built-in guesses.
Anthropic's published 5m/1h windows apply to Anthropic itself and to the
Claude Code CLI route (`claude-code/…`, bots' default model), not to other
providers speaking its message API; the 1h tier is recognized from
`cacheWrite1h` or, when a harness omits that split, from the write being
billed at 2× base input. The fitted curve's slope doubles as
a reliability signal: a deterministic provider TTL produces a steep cliff,
while best-effort eviction (gateways, capacity pressure) produces a shallow
slope and a warm-window hit rate below 100%. Learned state lives in
`~/.pi/dish/cache-lifetime.json`; delete it to re-learn from scratch.

The Usage view's **Cache lifetimes** section shows each model's served window
and where it comes from (override, documented, learned, estimate or unknown),
a strip of its warm and cold probes on a log idle-gap scale, and — for models
still learning — the first activation check that has not passed, most often
"never seen cold": sessions that never sit idle past the cache window give the
learner nothing to bracket. Tap a row for the fitted curve and every check.
It reads `GET /api/cache-lifetimes` from each host advertising the
`cacheLifetimes` capability; each host learns from its own sessions.

### Plan-limit estimates and resetting them

Usage → Limits shows **runs out ~Thu 14:00** (local time) or **lasts to
reset** at the current pace. This uses the change in weekly quota used, not
estimated spend. With only one reading, fixed weekly and five-hour limits
use the average since the window opened. A flat meter or a sliding window
without enough history shows no forecast.

Usage → Limits shows **Observed spend** while learning, then **Estimated quota**
under the weekly (7-day) subscription bar. The hub learns how much of the meter one notional dollar of
spend moves, per account group (an `account` plus provider: `anthropic`,
`openai-codex`, `google-antigravity`) and weekly limit, from meter ticks in
`~/.pi/dish/plan-limits.ndjson`. When a provider changes what a plan covers,
those learned factors can become inaccurate. In the breakdown, choose **Relearn
{account:provider} estimates** (just the provider for the default account), then
**Reset estimates**. This restarts learning for that account group, not the quota.
The breakdown says "Learning…" until enough new intervals arrive. Nothing is
deleted: the reset is a marker in `~/.pi/dish/plan-limits-resets.json`, and
the fit ignores ticks before it. Without the browser, ask the hub directly
(`limitId` optional, e.g. `"openai-codex:primary"`, to reset one limit):

```bash
curl -sS -X POST "${PI_DISH_URL:-http://127.0.0.1:3333}/api/plan-limits/reset" \
  -H 'Content-Type: application/json' -H 'X-Pi-Dish-Client: 1' \
  ${PI_DISH_TOKEN:+-H "Authorization: Bearer $PI_DISH_TOKEN"} \
  -d '{"accountGroup":"openai-codex"}'
# → {"ok":true,"reset":{"account":"default","provider":"openai-codex","limitId":null,"at":…}}
```

From another host, send it through that host's fleet proxy:
`$PI_DISH_URL/hosts/<hub>/api/plan-limits/reset`. A host that is not the hub
answers 409; an unknown group or limit answers 400.

### File attachments

The composer's 📎 (or paste, or drag-and-drop onto the composer) accepts any
file; on a phone the picker offers Files as well as Photos. PNG, JPEG, GIF
and WebP images (and other images the browser can decode, re-encoded as
JPEG) travel with the prompt as image content blocks, exactly as before.
Every other file — text, code, PDF, audio, video, archives — shows as a chip
with its name and size and is streamed to the **session's own host** when you
send, with a progress bar on the chip. The prompt then names it on its own
line, which every harness (pi, omp, Prime, agy, bots) reads with its own
tools:

```text
[Attached file: /home/you/.pi/dish/uploads/pi-<session>/<time>-<id>/report.pdf (application/pdf, 2.1 MB)]
```

Files live under `~/.pi/dish/uploads/<harness>-<session id>/`, one
directory per upload so the stored basename is the original name with unsafe
characters replaced (the reference also quotes the original name when it
had to change). They stay until the session's transcript is deleted from
pi-dish, which deletes its upload folder too; otherwise clear old folders
yourself. Uploads stream to disk, never into memory. The limit is 512 MB per
file by default; set `PI_DISH_UPLOAD_MAX_MB` on each host to change it — the
composer checks it before uploading and says which file is too large. Peer
sessions upload to the peer, through the hub's `/hosts/<name>` proxy or
directly, whichever the host already uses; a peer running an older pi-dish
refuses with a message to update it.

### Speech to text (bring your own endpoint)

Dictation into the composer, off by default. pi-dish runs no model of its
own: you point it at an endpoint that speaks OpenAI's transcription shape
and it relays the recording there. Configure it in
`~/.pi/dish/settings.json`:

```json
{
  "stt": {
    "url": "https://api.groq.com/openai/v1/audio/transcriptions",
    "apiKey": "gsk_…",
    "model": "whisper-large-v3-turbo",
    "language": "en"
  }
}
```

`apiKey`, `model` (default `whisper-1`) and `language` are optional; each
field can also come from the environment, which wins over the file:
`PI_DISH_STT_URL`, `PI_DISH_STT_API_KEY`, `PI_DISH_STT_MODEL`,
`PI_DISH_STT_LANGUAGE`. It is deliberately file-level config — the URL and
key never travel to a browser, and the settings API can't write them.

A 🎙 appears in the composer wherever a host advertises the feature. Click
to start and click to stop on a desktop; hold to talk on a phone. Escape
cancels. The transcript lands at the caret for you to read and edit — it is
never sent for you. Recording is batch, not streaming: you get one request
per take, which is what every one of these endpoints actually offers.

Servers that speak this shape: OpenAI, Groq, Mistral, Azure OpenAI (use the
full deployment URL including `?api-version=…`), and the self-hosted
[speaches](https://github.com/speaches-ai/speaches), LocalAI and vLLM.
whisper.cpp's `whisper-server` accepts the same fields on `/inference`, but
build/run it with `--convert` (it wants WAV otherwise, and browsers record
webm/opus). Anything else — Deepgram, AssemblyAI, ElevenLabs — works through
[LiteLLM](https://github.com/BerriAI/litellm) as an OpenAI-shaped shim.

**Browsers only hand out the microphone on a secure origin.** `localhost`
and `127.0.0.1` count; a phone on `http://192.168.1.20:3333` does not, and
the button will say so instead of failing silently. Options, in order of
how much you'll enjoy them:

- Serve pi-dish over https — `tailscale serve`, cloudflared, or a
  self-signed cert (see [Public share links](#public-share-links) for the
  same tunnels).
- Chrome, desktop and Android: add the origin at
  `chrome://flags/#unsafely-treat-insecure-origin-as-secure` and relaunch.
- iOS Safari has no override at all. It needs https.

### Install as an app and notifications

On a secure origin (https, e.g. `tailscale serve`, a cloudflared tunnel, or
localhost) pi-dish is an installable web app: Chrome's **Install app** — or
the button that appears under Settings → **Notifications** — opens it in its
own window with a launcher icon instead of a browser tab. Plain-http LAN
addresses cannot install or receive notifications; the settings row says so.
Behind an auth proxy such as Cloudflare Access the page requests its manifest
with credentials, so the proxy's session cookie lets it through; without that
the manifest gets the login redirect and Android only creates a Chrome
shortcut (Chrome's icon in the app switcher, no Settings → Apps entry).

When pi-dish detects lost sign-in, it blocks the app with **Sign-in expired.**
Choose **Sign in again** to let the proxy sign you in.
A plain outage shows **Server unreachable. Reload** without blocking the
app. Host discovery, session lists, and open sessions retry in the background;
cached sessions stay visible, and peer outages stay in their host status.
Fleet distinguishes an unreachable host from one that needs an upgrade to report capacity.

Settings → **Notifications** → **Turn on** subscribes this device. From then
on each host pushes when one of its live sessions:

- **finishes**: it was working and has been idle for two consecutive samples
  (about 3–6 s, so the gap between turns does not ring); the notification
  carries the session name, host label and the start of the last assistant
  message;
- **waits for an answer**: an ask dialog became pending.

A host running the vault listener also pushes each pending
[vault approval](#vault-approvals-bitwarden); tapping it opens the requesting session.

Tapping a notification opens that session, in the existing window or a new
one. Nothing is shown while a pi-dish window is focused, and sessions launched
by another agent (peer spawns) report to that agent instead. **Send test**
checks the path from every registered host; a brand-new subscription can take
a minute before the push service accepts it.

Pushes travel through the browser vendor's push service (FCM for Chrome), so
hosts need outbound https. Payloads are end-to-end encrypted to the device;
the service sees only the endpoint, size and timing.

**Fleets:** the device subscribes with the signing key of the host it was
installed from, then registers that subscription with every host that
advertises `push`. Every host must therefore sign with the same key pair:
`~/.pi/dish/vapid.json` is created (mode 0600) on first use; copy the entry
host's file to each peer. A peer with a different key is listed under the
settings row as signing with a different VAPID key. An optional `"subject"`
(`mailto:` or `https:` URL) in that file is the contact address sent to push
services. Registered devices live in `~/.pi/dish/push-subscriptions.json`;
an endpoint the push service reports as gone is pruned once its subscription
is ten minutes old.

The service worker only displays notifications and routes their clicks. It
caches nothing, so an upgraded server never meets a stale offline UI.

### Hub-deployed hosts (a phone)

A machine that should run agents but not a whole pi-dish, such as an Android
phone in Termux, can be owned by a hub over ssh. The far side needs only
`sshd`, `node`, `tmux` and the harness (`pi`); no checkout, `npm ci` or native
builds. In the hub's `~/.pi/dish/settings.json`:

```json
{ "remotes": [{ "name": "phone", "sshDest": "phone", "deploy": true }] }
```

`sshDest` is an `~/.ssh/config` alias or `user@host[:port]`; ssh runs with
`BatchMode`, so the key and host key must already be accepted. On first use
the hub builds a self-contained host bundle (about 7 MB) from its own
checkout, uploads it to `~/.pi/dish/host/<hash>/` on the far side, copies its
`vapid.json` there if none exists (so the phone's sessions push to the same
installed app), and starts it as the ssh session's command. The phone then
appears in the sidebar like any other host: start sessions on it, steer them,
read transcripts, get notifications.

- **Lifetime:** the deployed host exists only while the hub's ssh session
  does. It exits when the hub stops, the link drops (Doze, offline), or after
  10 minutes without requests while no session there is working or waiting
  for an answer. The next request starts it again. Agents run in hidden tmux
  on the far side and keep running across all of this.
- **Upgrades:** a hub upgrade changes the bundle hash, so the next connection
  uploads the new version; an unchanged bundle is never uploaded twice.
  Bundles unused for 7 days are deleted.
- **Access:** the host binds `127.0.0.1` and accepts only a token the hub
  hands it over the ssh session, so other apps on the phone cannot drive it.
  The ssh key is the credential, as with any `sshDest` remote.
- **Limits:** no web terminal (no `node-pty`), slower `@` file search (no
  native index), and finished/waiting notifications only while the host runs.
  Logs are in `~/.pi/dish/host/host.log` on the far side.
- **Errors** in the Fleet view: `host_node_missing`, `host_tmux_missing`,
  `host_bundle_failed` (hub could not build or pack), `host_deploy_failed`,
  `host_exited`, plus the usual `ssh_*` classes.

Phone setup (Termux from F-Droid or GitHub, and Tailscale): `pkg install
nodejs tmux openssh procps termux-api`, `npm install -g --ignore-scripts
@earendil-works/pi-coding-agent`, log pi in once, add the hub's public key to
`~/.ssh/authorized_keys`, run `sshd` (port 8022), set `"hostLabel"` in the
phone's `~/.pi/dish/settings.json`, and exempt Termux from battery
optimization. On the hub, an `~/.ssh/config` entry with `Port 8022` and the
phone's tailnet name.

**Staying reachable:** the hub can only reach the phone while its `sshd`
runs, and Android may kill it. Each time the hub connects to a Termux host it
installs (and after upgrades refreshes) `~/.pi/dish/satellite/watchdog`, links
it into `~/.termux/boot/` for Termux:Boot, and schedules it with
`termux-job-scheduler` to run about every 15 minutes, surviving reboots. The
watchdog only starts `sshd` if it is not running (or, after `sv-enable sshd`
with termux-services, starts its supervisor); Android's JobScheduler
restarts Termux to run it even after Termux was killed. Install the
Termux:API and Termux:Boot apps for this. If the phone is unreachable before
the hub's first successful connection, open Termux and run `sshd` once.
`sv-enable` only works in a Termux session started after installing
termux-services, since the supervisor starts from the login profile.

### Session recovery

Fleet → **Session recovery** configures the selected host, for all devices.
Use the **Host** picker at your main entrypoint to configure any connected
pi-dish, including fleet-proxied and browser-added hosts; saves and reports
go to that host, not the entrypoint. Opening the Fleet view refreshes the fleet,
and newly discovered/upgraded hosts join the picker without discarding an
unsaved mode selection. Hosts without recovery support are named below the
controls with availability or upgrade guidance.

- **Off** (default): no automatic restoration.
- **Restore open sessions**: reopen eligible saved sessions without prompting.
- **Restore and continue interrupted work**: also send one visible recovery
  prompt for a verifiably interrupted Pi/OMP run. It asks the agent to inspect
  the saved conversation, files and external state before continuing.

Recovery runs whenever the server starts, including a manual launch hours
after a reboot. It does not install or prescribe a boot service, and does not
need a browser connected. Already-running sessions are attached, not duplicated.
Normal headless dispatch applies: hidden tmux when available, Pi RPC fallback
otherwise; OMP and Prime require tmux. Original workspace and transcript must
still exist; automatic recovery never silently switches to HOME.

While running, pi-dish also watches its own `pi-dish` tmux server (every 10
seconds, and immediately when a tmux command fails with no server). Single
sessions exiting on their own keep the server alive (`exit-empty off`, applied
only after verifying a live pi-dish placement) and are not treated as server
loss. When that server dies or is replaced:

- **Bot relays (automatic):** if active, non-retired bot relays were running in
  the lost server, pi-dish enforces a persisted exponential backoff and rolling
  cap (`~/.pi/dish/tmux-recovery-state.json`), recreates the headless server
  (`-f /dev/null`, same server options), and restarts those relays bound to the
  replacement server (`-N`). While persisted backoff is active, automatic starts
  of offline bot relays (startup, wake/delivery, and loss recovery) are skipped
  while healthy running relays are left alone.
- **Agent sessions (manual retry):** affected agent sessions are not
  automatically relaunched on tmux server loss. They are marked lost (`pending`
  for idle sessions, `needs-review` for interrupted running turns or ambiguous
  deliveries) and locked restore-only so no overlapping startup recovery can
  send a paid continuation prompt. Restore them idle through the PIN-gated
  recovery API (`POST /api/recovery/retry` with `{"id": "<session id>"}` or
  `{"all": true}`). A session is reported **restored** only once its agent is
  running and registered.

**Recovery report** opens a full-pane view of restored, continued, failed and
needs-review outcomes. Exclude individual sessions there, or use **Restore
idle** after inspecting a failed/uncertain session. That action never replays
an uncertain prompt. Closing a session through pi-dish retires its recovery
intent; merely stopping the server does not.
The API retries one session with `POST /api/recovery/retry` and
`{"id": "<session id>"}`. `{"all": true}` retries, one after another, failed
sessions and pending tmux-lost sessions, returning `{"outcomes": [...]}`.
Needs-review rows stay one-by-one, and PIN-locked private sessions stay hidden
and protected until unlocked.

Update/reload the bridge in each agent to start collecting recovery evidence.
Its private `~/.pi/dish/recovery/` observations survive registry cleanup and
are written even while the server is absent. Separate control records preserve
exclusions, explicit closes and recovery attempts. Writes synchronize the saved
transcript/checkpoint and use atomic, synchronized file replacement. Old
sessions without observations cannot be reconstructed retroactively.

This is best-effort recovery, **not exactly-once tool execution**. Unsaved
memory, subprocesses and parent-owned subagents are not restored. An unresolved
tool call, changed transcript, compaction, uncertain prompt delivery or generic
harness shutdown requires review: the latter does not distinguish a TUI quit,
reload and OS shutdown. A launch whose outcome is unknown is not repeated
against the same transcript while its process might survive. Routine sessions
keep their existing invocation; missed scheduled ticks are not caught up.
Continuation inspection is capped at 64 MiB/200,000 transcript entries;
reports/startup candidates at 5,000, with truncation reported explicitly.

### Optional: the mood extension

You may notice the web UI has special-cased support for a `set_mood` tool
(a little mood indicator above the composer, e.g. `focused (ง'̀-'́)ง`).
That tool comes from a pi extension that isn't part of pi itself — which
made shipping the special-casing without the extension kinda weird, so a
copy lives at [`extensions/mood.ts`](extensions/mood.ts). It gives the
agent a `set_mood` tool and a `/mood` command, and shows the current mood
at the top-right of the TUI prompt box; pi-dish mirrors it on the web.
Entirely optional, entirely unserious. Install the same way:

```bash
ln -s "$PWD/extensions/mood.ts" ~/.pi/agent/extensions/mood.ts
```

### Upgrading

After pulling changes, run `./install.sh` and restart the server. Use
**Fleet → Bounce agents** to select owned runtimes and queue **Reload**
for Pi extension changes or **Restart** for runtime upgrades and OMP bridge
changes. OMP's `/reload` does not re-import bridge extensions. A tmux-managed
server can be reconciled with `scripts/pi-dish-tmux.sh restart`; it uses the
`pi-dish` session and `server` window by default.
The manager always targets the default tmux server, even when invoked from
inside a pane attached to another socket.
With a user systemd manager and `systemd-run` available, a tmux server that
`start` bootstraps runs in its own transient scope
(`pi-dish-tmux-default-<pid>-<time>.scope`), as does a server pi-dish starts
for a new tmux session such as the hidden `pi-dish` agent server
(`pi-dish-tmux-<socket>-<pid>-<id>.scope`). tmux places each pane in a scope
that is `PartOf=` the server's unit, so a server started inside a service's
cgroup would lose every pane when the service stops. Stopping the service
still removes the pi-dish server window and processes through `stop`; other
panes survive. Without systemd, or with `PI_DISH_TMUX_SCOPE=0`, tmux starts
directly in the caller's cgroup, as does a server whose scope systemd refuses.
Both launch paths start new tmux servers from `/`, not the deployment directory;
`-c` still sets the pane's working directory. If `/proc/<tmux-server-pid>/cwd`
already ends in ` (deleted)`, a pi-dish restart won't repair that server. Drain
its sessions before retiring that socket's server and letting pi-dish recreate it.
When scanning for old server processes, it silently skips processes that have already exited.
pi-dish's own `pi-dish` agent server starts with `-f /dev/null`, so it never
reads your `~/.tmux.conf`: plugins such as tmux-resurrect/continuum would
restore your saved layout into it and could take over the first agent pane.
It sets what it relies on itself: `history-limit 50000`, `mouse on`,
`status on`, `escape-time 10`, `default-terminal tmux-256color`, RGB and
extended keys for `xterm*` clients, and `focus-events on`. Only a newly
started server picks this up; servers on your own sockets keep your config.
Opening the terminal view never starts a server; a launch starts one only
through this path. Both rely on `tmux -N`, available since tmux 3.2.
`scripts/pi-dish-tmux.sh status` probes `http://127.0.0.1:$PORT/api/host`
(`PORT` defaults to `3333`), regardless of the tmux session or window name.
It exits `0` if the probe succeeds and `1` otherwise; it does not need Tailscale
or tmux. Status is a liveness check, not a deployment readiness check.

The server logs to its tmux pane, which every restart replaces. Its host
up/down and event-loop delay lines are also copied to the systemd user journal,
when there is one: `journalctl --user -t pi-dish-server`.

For deployment, probe `GET /api/ready` on the server (for example,
`curl --fail-with-body http://127.0.0.1:3333/api/ready`). Like `/api/host`,
it does not require a bearer token, and is not mounted on the restricted
share listener. It returns `200` after post-listen initialization and the
dependency checks succeed, or `503` while pending or on failure. Background
cache warming, agent restoration, and bot launches do not gate readiness.
The response has this shape:

```json
{
  "ready": true,
  "version": "1.0.0",
  "sha": "0123456789ab",
  "commit": "66b56a3286346c540957c06e8a938aef9e6fea45",
  "checks": {
    "startup": { "status": "ok" },
    "nodePty": { "status": "ok" },
    "codemode": { "status": "ok" }
  }
}
```

`commit` is the install directory's full Git HEAD at startup, or `null` for a
Git-less install. `sha` is a 12-hex-digit SHA-256 fingerprint of file paths and
contents under `lib/`, `public/`, and `scripts/` (recursively), plus
`package.json` and `package-lock.json`. It is not a Git ref and works without
Git. Both identifiers are computed once at startup.
Each check has `status: "pending"`, `"ok"`, or `"failed"`; a failed dependency
also has an `error` string. The server logs the underlying loader error.
`nodePty` checks the native binary even when the terminal UI is disabled;
`codemode` loads the QuickJS sandbox and compiles its installed `quickjs.wasm`
without launching a bot. Results are retained until restart. A lightweight
SSH-deployed host bundle that intentionally omits native dependencies can
still use `/api/host` for liveness.

To preserve existing tmux titles for a coding agent, launch Pi or OMP with
`PI_DISH_NO_TMUX_TITLE=1`. Agent session names still change normally; the
bridge leaves tmux session, window, and pane titles alone.

The composer's OMP fast-mode toggle also needs the updated bridge loaded in
the agent process. Update the checkout targeted by the installed extension
symlink, not just a development checkout; restarting the web server alone
cannot add fast-mode support to an already-running OMP agent. The tier applies
to subsequent provider requests, not one already streaming.

Keep the bundled Pi SDK aligned with the installed host Pi; the integration
canary checks this. Upstream's `pi-server`, `pi-client` and `pi-protocol`
packages are development-only and excluded from the SDK's npm output, so
pi-dish does not rely on them at runtime.

Bulk maintenance targets a snapshot: sessions launched later are not added.
Only server-owned RPC children and proven pi-dish-owned tmux panes qualify.
Turns, compaction, queued input, open input dialogs, OMP background work and
undelivered results delay execution. Every OMP child must exit, even if idle;
unreadable or incomplete child discovery blocks rather than guessing.

The bridge reports fresh safety state, and ownership/activity are checked
again immediately before the action. Pi reload also checks inside its
command handler and never types over a TUI draft. Restart cannot atomically
fence new input from an external TUI; avoid starting work there while a
target is executing. Old bridges without safety reporting need one manual
upgrade/restart before bulk maintenance becomes available.

Waiting requests continue after the browser closes, but are not persisted
across a pi-dish server restart. Cancel affects waiting targets only.
Failures are not automatically retried; inspect the agent before requeueing.

### Peer session control

The optional `pi-dish-sessions` skill wraps the server's normal session APIs;
it is an ergonomic control client, not a subagent framework. A spawned peer is
an ordinary Pi process using the existing hidden-tmux/RPC dispatch. The CLI can
list, spawn, inspect, prompt, steer, queue a follow-up, interrupt, resume, and
gracefully close sessions:

```bash
CLI=~/.pi/agent/skills/pi-dish-sessions/scripts/pi-dish-sessions.js
node "$CLI" spawn --cwd "$PWD" --name investigation --prompt "Check the cache race" --json
node "$CLI" list --active
node "$CLI" related <session-id>
node "$CLI" follow-up <session-id> "Then summarize the result"
```

Agents read this output into their context, so it is bounded by default:
`list` shows 50 rows, `search` 20 results, and `read`/`show` and long text
output stop near 12000 characters, each cut ending with one line that says how
to get the rest (`--limit N`, `--max-chars N`, `--fields A,B|all`, or `--full`).
`GET /api/sessions` takes the same opt-in `limit` and `fields` query
parameters; the browser sends neither, so its payload is unchanged. Read-only
verbs cover the server state agents otherwise curl: `host` (identity,
version and capabilities; the "is pi-dish up?" check), `config`, `usage`,
and `models`; `share <ref>` publishes a session's public HTML link.

Pi's native `parentSession` header is read when present. Launches requested
through this CLI also get advisory provenance in
`~/.pi/dish/session-provenance.json`; pi-dish never appends custom control
metadata to Pi JSONL. Related-session chips appear beneath the selected session
header. In the unfiltered sidebar, same-workspace children also nest beneath
their parent as a parent-first block sorted by the newest activity in the whole
family. Families start collapsed; pinning or dragging any member moves the whole
family block. Sessions launched by other schemes remain normal rows and degrade
by what is available: live bridge controls when registered, historical read/resume
when only JSONL remains, and no relation decoration when no hint exists.

#### Peer-message hold

By default a peer message is delivered immediately. Set an integer
`messageHoldWindowMs` (milliseconds; `0`, the default, is off) in
`~/.pi/dish/settings.json` and the target's owning host holds incoming peer
messages for that window instead of interrupting a session that is mid-turn:

```json
{
  "messageHoldWindowMs": 30000
}
```

The same host setting can be read with `GET /api/settings` and changed with
`PUT /api/settings` carrying `{ "messageHoldWindowMs": 30000 }`; this partial
update preserves other machine settings. Values must be integers from `0` to
`86400000` (24 hours). Cross-host requests are relayed to the owning host.

Only `send` and `follow-up` carry a sender and can be held; `steer` is an
explicit interruption and always delivers immediately, and a message with no
sender (the caller cannot be identified) is delivered immediately too. A held
delivery answers `{success, held, until}` — `until` being the flush time — and
messages to the same session and delivery mode coalesce into one batch, each
keeping the sender's ref and name as a header. A held message to an inactive
session waits for an explicit resume; the hold never resumes a session itself,
except one the host hibernated (below), which resumes when its batch delivers.
The setting is read per request, so it applies without a restart. The inbox is
durable (`~/.pi/dish/message-holds.json`), but delivery is best-effort, not
exactly-once: a batch is retired only after the target's harness acknowledges
it, so a crash in between can redeliver the batch.

Session mentions such as `#019f9834` are clickable in transcript prose, including
while streaming. A standalone ref in inline code is clickable too. Clicking opens
the referenced session on its owning host; unknown or ambiguous refs, fenced code,
and existing Markdown links stay unchanged.

#### Memory-pressure hibernation

Long-lived idle agents hold a lot of memory, mostly in swap. When the host is
under memory pressure (less than 10% of RAM available, or more than 75% of swap
used, sampled every minute), pi-dish stops the longest-idle live Pi or OMP
session that is provably doing nothing, one per sample, and keeps it resumable.
A session is kept when any of these hold:

- it was active in the last 2 hours, or its prompt cache is still warm;
- a turn, compaction, ask dialog, queued input, background job, running tool or
  live subagent is in flight;
- a browser has it open, or a tmux client is attached to its pane;
- a supervised service runs under its OMP launch broker;
- it has a live eval kernel and its transcript used `eval` in the last 8 hours.

The stop is graceful and does not count as an explicit close, so the session is
not marked closed for recovery. The sidebar marks the session **hibernated**;
its tooltip and the session view name the reason, the memory freed and any
state discarded (eval kernels idle for over 8 hours, browser tabs). Sending a
prompt or follow-up, from the browser, the CLI or a peer, resumes it and then
delivers the message. A steer does not resume it. Startup recovery leaves
hibernated sessions alone; explicit restore from the recovery report still
works. Records live in `~/.pi/dish/hibernation.json`.

Hibernation is on by default. Turn it off per host with
`{ "hibernation": "off" }` in `~/.pi/dish/settings.json` or through
`PUT /api/settings` (`"pressure"` turns it back on).

### Public share links

The stats modal (📊 in the session header) has a **Create share link** button.
A share link points at a stable token that renders a **read-only HTML export**
of that one session — pi's own exporter, the same output as `/export`. It
exposes nothing else: no API, no other sessions, no way to drive the agent.
Handy for handing a specific trace to someone without opening the whole
(unauthenticated) UI to them. **Revoke** in the same modal invalidates the
token immediately. A token stays bound to the transcript it was created for:
if that file goes away, is replaced, or is rewritten as a new file, the link
answers 404 rather than showing another session; share again for a new link.
Appending to the session keeps it working. Links created before this binding
existed no longer work; share again to replace them. A link to a private
session stays valid after the UI is locked again; only **Revoke** stops it.

The share route (`GET /share/<token>`) is always served by the main server.
Three env vars tune how links are exposed:

```bash
PI_DISH_SHARE_PORT=4444 npm start   # also serve /share/<token> on a second,
                                    # share-only port (nothing else answers there)
PI_DISH_SHARE_HOST=0.0.0.0          # bind host for that share port (default: same as HOST)
PI_DISH_SHARE_BASE_URL=https://share.example.com  # absolute base for the link shown in the UI
```

`PI_DISH_SHARE_PORT` lets you put the public share port behind its own reverse
proxy while keeping the main API on localhost. `PI_DISH_SHARE_BASE_URL` just
sets the URL the UI copies out; when unset the link is built from the current
origin.

### Published pages

Agents often generate HTML explainer artifacts — a plan, a report, a little
dashboard. pi-dish can host them: the agent writes the file(s) to disk and
registers the path, and the server serves it at `/page/<token>` — live from
disk, so the agent editing the file and saying "refresh" is the whole update
loop.

```bash
curl -s -X POST "${PI_DISH_URL:-http://localhost:3333}/api/pages" \
  -H 'Content-Type: application/json' \
  -d '{"path":"/abs/path/plan.html","title":"Refactor plan"}'
# → { "token": "…", "path": "/page/…", "url": null }
```

The `pi-dish-pages` skill (see Setup) teaches agents this flow; sessions
spawned from pi-dish get `PI_DISH_URL` in their env automatically. A root can
be a single file or a directory with an `index.html` (relative assets are
served under the token). Publishing is deliberately ungated — anyone who can
reach the main UI is trusted; the share-only port never registers pages, it
only serves existing tokens (`/page/<token>` is available there alongside
`/share/<token>`). You can also publish by hand: the file viewer (tap any
file mention in a transcript) has a 🌐 button, and the stats modal lists a
session's pages with revoke.

Published with `pi-dish-pages publish <file.html> --card`, a single-file page
(up to 2 MB) also appears live in the session's transcript, with a full-screen
button. It runs sandboxed and without internet access (best effort: browsers
offer no complete switch for that, see CLAUDE.md). Its script can propose a
JSON value with `pi.send(value)`; pi-dish shows the exact value under the page,
and **Send to agent** delivers it as a message. Two switches on each card, off
by default and kept in your browser, let a page send without asking (at most
once every 5 seconds and 30 times an hour) or use the internet.

A page can ask for answers. An agent declares one form in its HTML with
`<script type="application/pi-dish-form">{ "fields": [...] }</script>` (choice,
image-pick grids, multiple choice, yes/no or approve, short and long text, each
with an optional predicted `default`); publishing validates it, returns every
error and returns the form's answer path, `/forms/<token>`. The page itself only
shows a read-only preview, plus an "Answer in pi-dish" link when opened from the
UI. The answer path is pi-dish's own form view: an app page that cannot be
framed, prefills the defaults, marks what changed, keeps a draft across reloads
and submits one message to the session or bot that published the page (its
bridge sends a prompt when it is idle, a follow-up during a turn), changed
fields first; resubmitting sends a revision. Each submission is stored before
it is sent, and the message names it (`pi-dish-pages answers <token> --submission <id>`).
Answers arrive as literal text: for an OMP session, OMP prompt syntax in them
(`^model`, `@file`, `+500k`, `ultrathink` and the other magic keywords) is
written with a leading `\`, so OMP does not act on it. A draft stays with its
browser tab (it survives a reload, not closing the tab); if the form's answers
changed since it was started, the edits stay, the submit is refused with a
conflict message, and Submit stays disabled: sending them anyway takes the
separate "Submit my answers over the newer ones" button. Retries with the same
submission id never send twice; a receipt reports delivered, failed or
uncertain, and an unsettled one shows to any view of the form. A page with a
form (or one that has taken answers) gets a new token when it is published from a different
session, even if its form is gone: the old link, its answers and receipts end.
A hub's `/forms/<token>` link works even before the hub has served the page.
Answers are kept in `~/.pi/dish/page-forms.json` (owner-only); if that file
cannot be read, or a page's record in it is malformed, the form API answers 500
rather than treating it as empty.
The format reference is in `skills/pi-dish-pages/SKILL.md`.

Who can answer a form is exactly who can drive the session it reports to:

- **Authenticated access** (an auth proxy such as Cloudflare Access in front of
  the UI, or `PI_DISH_TOKEN`): only signed-in users reach `/forms/<token>` and
  `/api/page-forms`. Behind a proxy that changes the scheme or host (TLS ends at
  the proxy, as with Cloudflare Tunnel), list the addresses users browse in
  `PI_DISH_PUBLIC_ORIGINS` (comma-separated bare origins, e.g.
  `PI_DISH_PUBLIC_ORIGINS=https://pi.example.com`; entries with a path,
  credentials or another scheme are ignored with a startup warning), or the
  form view's requests are refused as cross-origin. Terminal and computer-use
  WebSockets follow the same origin rule, with or without a token.
- **Trusted-network access** (no token, no proxy): anyone who can reach the port
  can answer, as they can already prompt any session.
- **Never**: a browser request from another origin or an opaque one (the
  published page itself, any sandboxed or `data:` document), whatever cookies it
  carries; a caller that does not send `X-Pi-Dish-Form-Client` (`view`, `cli`
  or `relay`; the form view, the CLI and a hub's form relay send it); the
  share-only listener; or the generic `/hosts/<name>/api` proxy (a
  hub relays form calls only through its own `/api/page-forms`, to hosts that
  advertise the `pageFormsV2` capability). A locked private session's form is
  invisible, and private sessions cannot publish forms.
- **Bearer-only limitation**: the form view runs on the UI's own origin but
  does not attach the UI's stored host tokens. On a host that relies on
  `PI_DISH_TOKEN` alone (no auth proxy), the view gets 401: answer through a
  host that sits behind an auth proxy, or one without a token on a trusted
  network.

Tap or click a video preview's filename row to collapse it, or focus the row
and press Enter or Space. Collapsing pauses playback; expanding does not resume
it. The transcript and file viewer remember collapsed videos across live
updates for the current app load. Standalone published previews also collapse.

Published pages and share links are sandboxed: pi-dish serves them with a
`Content-Security-Policy: sandbox` that omits `allow-same-origin`, so each
document runs in an opaque origin of its own even though it shares the UI's
address. Page scripts, forms, popups, relative assets and `fetch()` of files
under the page still work; localStorage, sessionStorage, IndexedDB and cookies
do not, and a page cannot read the UI's stored host tokens or prompt history
or call its API. The comment overlay uses page-scoped routes that reach only
that page's own comments. Behind Cloudflare Access those calls carry the
Access session cookie, which needs the application's cookie SameSite setting
left at its default, None; with Lax or Strict, commenting on pages fails.

In a multi-host fleet, one host can front the others' pages and share links:
publishing or sharing through its `/hosts/<name>` proxy (which is what the UI
does when you're viewing a peer's session) records the token and hands back
that host's own link, and `/share` + `/page` there stream the content from
whichever host owns it. A share or page created on a peer any other way (its
own UI, OMP's `/share`, an agent's plain `publish`) is discovered on first
request: the front door asks its configured remotes which one owns the token.
Agents can still use the pages skill's `--via <hub>` (or a
`PI_DISH_PUBLIC_VIA` default), always through their own server, to get the
hub's link back immediately. Revoking on the owning host kills the link
everywhere; `DELETE /api/fleet-artifacts/<token>` on the front-door host only
stops it fronting (and keeps it from being rediscovered). A `/page/<token>` or
`/share/<token>` path mentioned in any transcript — inline code, a markdown
link or plain prose, from any host's session — opens in a new tab on the
pi-dish address you're browsing, so the front door's discovery finds it.

### Review decks

Agents ask for decisions with a review deck instead of a list of questions at
the end of a document: a few cards, each one short paragraph, up to four shots
and one to three questions (`choice`, `multi`, `approve`, `text`) with the
agent's recommended answer preselected. The `pi-dish-review` skill's CLI posts
a deck from pi, OMP, Antigravity or any shell
(`pi-dish-review.js ask deck.json`) and by default waits for the answers;
bots use their `request_review` tool. The server refuses a deck over the hard
limits (6 cards, 3 questions and 4 shots per card, 500 characters of context)
with a 400 that says how to split it. Shots are image files the session's file
viewer can reach (its directory, files its tools touched, uploads; a link
that leads outside is refused), `/page/<token>/…` paths or https URLs; files are
served from `/api/sessions/<id>/reviews/<review>/media/<slot>`, so a deck on a
peer works through `/hosts/<name>` like any session route.

Answers are stored before anything is sent, in owner-only
`~/.pi/dish/reviews/` (one file per session, written durably; an unreadable
file answers 500 rather than "no reviews"). They go to the agent's waiting CLI
when one is attached; otherwise they arrive in the session as one
`[review response: …]` message, waking a hibernated session or a bot. A CLI
that was cut off, or is coming back after a pi-dish restart, gets a 15-second
grace period first, so an answer is not delivered both ways; an answer that was
being sent when pi-dish stopped is reported uncertain, never resent. A retry
with the same submission id never sends again. The routes:
`POST/GET /api/sessions/:id/reviews`, `GET …/:review`, `GET …/:review/wait`
(long-poll), `POST …/:review/submit`, `POST …/:review/cancel` and
`GET …/:review/media/:slot`; session streams carry `review_updated`, and hosts
advertise the `reviewsV1` capability. Pages with a form block (above) keep
working, but the skills now steer agents to decks.

When the user has to look at work to decide, an agent posts a full review
(`"mode": "full"`, hosts advertise `reviewsFullV1`): a required summary of at
most 600 characters, then up to 12 sections of at most 1,500 characters each
(9,000 in all), up to 3 questions per section (24 in all) and up to 12
labelled exhibits per section (60 in all), including up to 3 `.md`/`.txt`
documents of at most 256 KiB. Every section needs a question or exhibits the
user can judge. A session keeps at most 3 full reviews open. Full reviews are
answered in the review view, never inline: a browser that cannot show them
leaves them out of the chat, and its inbox marks them "Reload pi-dish to open". Either kind
can carry `"priority": "blocking"`, which puts it first in the inbox and
prefixes its notification with "Blocked:". Bots read a long answer set with
their `review_answers` tool. Answer or close open full reviews before
downgrading pi-dish below full-review support: an older server shows them as
quick decks without their question-less sections.

Open decks across every reachable host show as a count on the sidebar's inbox
button (and, on a phone, beside the session title or on the empty screen while
anything waits), as `◆ N` chips on bots and as rows under the session or bot
that asked. The inbox lists them blocked first (titles starting "Blocked"),
then oldest; tapping a row opens its session at the deck, Back returns to the
inbox, and Back again closes it without leaving the app. The app icon's badge
counts only reviews from non-private sessions. Each new deck sends one push
notification per session (replacing that session's previous review
notification); the turn's own "finished" push still arrives. Hosts serve the list
at `GET /api/reviews` (`reviewInboxV1`); private sessions appear only after their
PIN is entered, and disappear at once when the PIN changes.

### Anchored comments

Select text in the file viewer, select lines in the uncommitted-diff view, or
select prose in a published HTML page, then use the 💬 action to leave a
comment for that session's agent. Comments live outside the transcript. The
act of adding one never prompts, steers, queues, or starts the agent. Tell the
agent “there are comments; go read them” when you want it to act. The skill
first inventories every open comment by location and short intent, then
fetches whatever groups it infers belong together. Acknowledgment closes a
handled comment but is never required to inspect another one.

The bundled CLI is also usable directly:

```bash
node ~/.pi/agent/skills/pi-dish-comments/scripts/pi-dish-comments.js list
node ~/.pi/agent/skills/pi-dish-comments/scripts/pi-dish-comments.js get <id> [<id> ...]
node ~/.pi/agent/skills/pi-dish-comments/scripts/pi-dish-comments.js ack <comment-id>
```

It identifies the calling agent through the bridge registry and process
ancestry; `--session <id>` is available for ambiguous cases. A comment has
only two states: open and acknowledged. Acknowledging it closes it—there are
no replies, threads, assignments, or resolution workflow.

### Routines

The Routines button at the bottom of the sidebar opens Routines: named session templates
(agent, working directory, model, prompt) that run on a cron schedule, on
demand, or from any script that can reach the server:

```bash
curl -s -X POST localhost:3333/api/routines/nightly-review/invoke \
  -H 'Content-Type: application/json' \
  -d '{"source":"gh-webhook","input":{"pr":42}}'
```

Every run is an ordinary session stamped with the routine's name. Inactive
routine runs are hidden from the browser's default lists and searches;
`routine:nightly-review` or `is:automation` includes them. API/CLI searches
remain inclusive, and their usage still contributes to the usage summaries.
The routine view keeps the prompt's version history and a table of every
run (trigger, prompt version, status, session). One-shot routines close
their session when the turn ends; "continue" routines keep reusing one
session. An invoke that arrives while a run is in progress is skipped,
steered into the running session, or queued as a follow-up, per routine.
A scheduled run missed while pi-dish was down fires once when it is back,
however many slots it missed.

A routine can name a bot as its destination instead of an agent and a
working directory: each run is then a message in that bot's chat, marked
with the routine's name, and the bot answers there. Bots set these up
themselves when asked in chat ("check the backups every morning") with their
`schedule` tool, which sees and removes only the bot's own routines; the
Routines screen shows the bot as the destination. A retired bot's routines
stop and say why in their run table.

There is no scripting, chaining, or outbound notification: the event source
lives outside pi-dish and polls the invocation it started. Agents read the
contract from `/api/agent-docs/routines`.

### Bots

A bot is a long-lived agent that is the standing contact for one scope: the
fleet, a project, a personal area. It talks with you, starts ordinary sessions
to do the work, relays what they report, and keeps a notebook that carries
over when it starts a fresh context window. It has no shell and edits no
files itself. Bots run on one host, the one whose `~/.pi/dish/settings.json`
turns them on:

```json
{ "bots": true }
```

The setting is read when pi-dish starts. That host keeps the registry in
`~/.pi/dish/bots.sqlite`, creates a first bot named Fleet, and starts every
active bot with the server; every other host answers `/api/bots` with 501 and
does not advertise `bots`. Bots appear in their own group in the sidebar,
where you create, edit, move (the edit form's Parent) and retire them. A bot
can change its own name, identity and places (each change shows in its chat
with an undo), create sub-bots, either from a copy of its conversation or
fresh, and talk to the bots in its family. It sees itself, its ancestors and
its descendants with its `bots` tool, and may move a descendant within its own
subtree, retire one and bring it back; only you can change its own model,
parent or status. Bots nest at most four levels. A family's room holds the
messages of every family that has moved into it, and they leave with it.

A bot moves onto new code by itself. Its relay runs in a tmux pane of its own
and outlives a pi-dish restart, so after a deploy it still runs the code it
started with. Each relay records the build it started from in
`~/.pi/dish/bots/<id>/relay.lock`: a hash of `lib/*.js`, `package.json` and
`package-lock.json`. When pi-dish starts and finds a relay of another build, or
one that recorded none, it queues a Restart for it in Settings → **Bounce
agents**, which waits until the bot is idle: no run in progress (a code mode
script is part of its run) and no input queued. Workers the bot is watching do
not hold it up; their watches resume after the restart. The bot's chat then
shows "Restarted onto new pi-dish code", which the model does not see, and a
restart that cannot be done is logged with its reason, the bot staying on its
old code. A message, routine run or room post that arrives while a relay is
down starts the bot and is delivered once it is back. Bounce agents restarts a
bot by hand in the same way.

A bot takes one slash command, `/retry`, which runs the request its last
failed or stopped run left unanswered again; any other command is refused
with that reason, whether it is sent, steered or queued. A failed run at the
context limit keeps its window, so `/retry` sees the request; writing a new
message instead closes the full window first. A bot has no sign-in of its own:
it uses the Pi credentials of the host it runs on, so `/login` in a bot chat
opens a Pi session on that host, with the relay's own `HOME` and Pi agent
directory (whatever profile an interactive `pi` there uses), and starts that
session's own `/login` for the bot's provider; sign in there, then come back
and `/retry`. A relay started by an older pi-dish does not report that profile,
so its `/login` is refused until the bot restarts. A
`claude-code/…` bot uses the Claude Code CLI's sign-in instead, and `/login`
says so. When the provider refuses a run's sign-in, the chat shows only
"Sign-in failed. /login to sign in again, then /retry.", never the provider's
error; the bot does not retry by itself.

A bot on the Google AI Ultra plan (`google-ai-ultra/<id>`) switches to the
same model through a Gemini API key (`google/<id>`) when the host's Pi has that
model and a `google` key, and a run fails because the plan's monthly allowance
is used up (until the reset Google names, else a day) or the Ultra sign-in
expired (until `/login google-ai-ultra` brings a new sign-in). Nothing runs
again by itself: the chat shows one note, and `/retry` answers the failed
request on the key. Later runs stay on the key until then, and the chat notes
the return. A rate limit, a plan without the model or a zero limit is an
ordinary failure. In the bot's chat, `/login` signs in to the Ultra plan, never
the key, and answers on the key are priced as `google`.

Images you attach to a message for a bot reach its model after the text, in
the order you sent them, and an image may be sent alone. A bot takes whole PNG
and JPEG images, recognized by their content (GIF, WebP and SVG are refused),
of at most 8000 px a side. Every request in a context window sends its images again, so a
window holds at most 20 images and 16 MB of them, and one image at most 4.5 MB
(Pi's own per-image limit). A message over a limit, or with images for a model
that does not take them, is refused with the reason and nothing is sent; a new
window (the bot's `new_context`) takes images again. A bot still on code from
before images were passed on refuses them with a retryable error until it
restarts. Handoffs and `history` note an image as `[1 image attached]` and
never carry its data.

#### Idle rollover before the prompt cache expires

A bot left idle with a large context window would make your next message
re-read that whole window once its prompt cache expires (an hour on Claude
Code's subscription route). Shortly before then, while a read is still cheap,
its relay has the bot draft its notebook in a fork of its conversation (the
same instructions, tools and messages, so the cached prefix is read), then
opens a fresh window from that notebook, so your next message starts small.
It is on by default and fires at most once per window:

- **Before expiry:** the bot is idle (no run, no queued input, no worker
  report being posted), its cache has a documented TTL (`fixed` or `minimum`,
  including `cacheTtlOverrides`) of at least 30 minutes, the window holds at
  least 60k tokens or half the window limit, whichever is lower, and the
  cache expires within max(3 min, 10% of the TTL): 54 minutes into a 1h TTL.
- **Early:** a window at least 75% full rolls over after 10 minutes idle while
  the cache is warm.
- **Skipped** when a routine for the bot is due before the cache expires (a
  run owed this minute or a missed one it catches up counts as due now), when
  the window has nothing in it since it opened, after a run that failed (its
  request was never answered), within a minute of expiry, after the cache has
  expired, while the bot is paused or retired, and when the window's last
  answer came from another model than the one the bot now runs.

The draft never enters the live conversation: tools are blocked in the fork,
its request and answer are not in the chat, and a message, steer, worker
report or routine run that arrives meanwhile simply runs and voids the draft.
The draft's request is the live conversation's last request (above 75% of the
window that includes its one-off reminder, put back in the same place), then
that request's answer, so it reads the same cached prefix; it ends with the
notebook as stored, which may be newer than the one in the window's
instructions. The new window's handoff quotes at most 1,500 characters of the
latest request, with a pointer to `history read` for the rest. The new window
opens in one commit on the live conversation (reset, notebook, closed window
and instructions together), and
only if nothing ran, queued, reported or arrived since the draft started, the
notebook is the one the draft was shown, the window's last request was answered
in full (no failed run, no answer cut off at its output limit), and the bot is
still active on the same model; otherwise nothing changes. The answer must be
whole and exactly `Summary: <one line>`, then the notebook between a
`<<<NOTEBOOK` and a `NOTEBOOK>>>` line, and nothing else; any other reply is a
decline. A notebook of 1 KiB or more is not replaced by a draft under half its
size. The notebook an idle rollover replaced is kept on the new window's reset:
`history read <new window>` shows it as "notebook before the idle rollover",
for the bot (or you) to restore with `context_notes`, and the window's card
carries it as `notebookBefore`. A draft that fails, declines, shrinks the
notebook, or is cut off by a relay restart or a pause leaves the window as it
was, and the window is not tried again. Each attempt's fork stays in the bot's
`durable.sqlite` (Durable has no way to delete a conversation): about 40–55 KB
with a full 16 KiB notebook, mostly the draft's request and answer and the
copied notebook.

The next window's card in the chat reads "rolled over before cache expiry at
HH:MM". Every decision (armed, triggered, skipped and why, the outcome with the
draft's cache read and write, and how soon the next message came) is appended
to `~/.pi/dish/bots/<id>/idle-rollover.jsonl` (owner-only, rotated to `.1` past
1 MB) and the relay's log. The log is best-effort: a line is written before its
bookkeeping commit, so a crash between them may repeat a result or return line
after a restart; they carry a `key` to drop such repeats by. Tune it, or turn
it off for all bots or one (by id or name), in `~/.pi/dish/settings.json`; the
relay notices a change within seconds, and a pause, retirement or model change
disarms a pending rollover or ends a draft the same way:

```json
{
  "botIdleRollover": {
    "enabled": true,
    "minTokens": 60000,
    "minPercent": 50,
    "minRetentionMinutes": 30,
    "leadMinutes": 3,
    "leadPercent": 10,
    "earlyPercent": 75,
    "earlyIdleMinutes": 10,
    "bots": { "Fleet": false, "pi-dish": { "minTokens": 100000 } }
  }
}
```

`"botIdleRollover": false` turns it off everywhere; a bot's entry may also turn
it back on. Ordinary sessions do not do this: pi has no idle compaction, and
OMP's own `compaction.idleEnabled` (off by default) is the harness's setting.

### GitHub Actions failure notifications

The CI watcher is off by default. Enable it only on the bot hub (beelink
in this fleet), in its private `~/.pi/dish/settings.json`:

```json
{
  "bots": true,
  "ciWatcher": {
    "hostId": "<hostId from GET /api/host on the bot hub>",
    "repos": [{ "repo": "MrPink604/pi-dish", "workflow": "Tests", "bot": "pi-dish", "recovery": true }]
  }
}
```

The exact host ID and `bots: true` must both match. Copying the settings to a
peer does not start another watcher there. Omit `repos` for the example above;
when listing repos explicitly, `workflow` (GitHub Actions display name), `bot`
(an active bot name, case-insensitive), and `recovery` default as shown.
List each repo once. Set `recovery: false` to report only failures.

Give the pi-dish service on that host a fine-grained GitHub token with
**Actions: read** and **Checks: read** for the watched repos. Set
`PI_DISH_CI_GITHUB_TOKEN` in the service environment or `ciWatcher.token` in
the private settings file (mode `0600`); the environment wins. With neither
set, pi-dish uses `gh api` if the **local service account** has `gh` installed
and authenticated. Authentication on a peer does not count. Restart pi-dish
after changing settings or credentials. For beelink, provision the token
instead of enabling the watcher on inference-build, which does not host the bots.

The watcher checks the latest 100 runs of each workflow across all branches
every 150 seconds, with conditional requests. Its first successful poll
baselines completed runs instead of replaying them. State in
`~/.pi/dish/ci-events.json` remembers runs and attempts across restarts. A new
`failure` or `timed_out` attempt posts a `[CI failure]` message to the bot and
to devices subscribed to Web Push on the hub. The bot message includes the
repo, branch, commit SHA and title, run link, failed jobs and available test
names from check annotations. Known rename and message-hold timing flakes are
labelled only when they account for the whole failure. A newer green run on a
failing branch sends one `[CI recovered]` message. Push opens the bot chat;
normal notification focus and subscription rules still apply. If the bot
relay is unavailable, the event stays queued without repeating the push.

### Alert intake

`POST /api/alerts` accepts webhooks from **Grafana 13 unified alerting** and
**Prometheus Alertmanager** (v4) on the bot hub (`"bots": true`), deduplicates
them, and delivers transitions to the matching host bot's conversation without
spamming.

#### Auth and token generation

The endpoint is **off by default**: without a dedicated alert intake token of
at least 32 characters configured, `POST /api/alerts` returns `503` and never
accepts unauthenticated requests — even when `PI_DISH_TOKEN` is unset or the
hub is fronted by a reverse proxy or tunnel. The intake token authorizes
`POST /api/alerts` only (never any other `/api` or `/hosts` route), and the
endpoint is not exposed on the share listener (`PI_DISH_SHARE_PORT`), never
sets CORS headers, and is blocked on the `/hosts/<name>/api` peer proxy. If
bots are off on the host (`bots` disabled or `PI_DISH_BOTS=off`) or no active
target bot (including `Fleet`) exists, `POST /api/alerts` returns `503` so the
sender retries.

Generate a dedicated `0600` token file on the bot hub:

```bash
(umask 077 && openssl rand -hex 32 > ~/.pi/dish/alerts-token)
```

Token precedence: `PI_DISH_ALERTS_TOKEN` env var → `~/.pi/dish/alerts-token`
(mode `0600`). Tokens shorter than 32 characters are ignored (endpoint stays
`503`). `settings.json` is not used for the token because it is written
`0644`. Callers must send `Authorization: Bearer <token>` (verified in constant
time before the body is read). Bodies are capped at 1 MiB (`413` above that);
malformed JSON or bad payload shapes return `400`.

#### Routing, deduplication and anti-spam

Each alert's `host` label — or `instance` with any `:port` stripped when `host`
is absent (also trying the first DNS label for FQDN instances such as
`host-a.example.ts.net:9100` → `host-a`) — maps to an active bot name via
`alerts.hostMap` in `~/.pi/dish/settings.json`. The default `hostMap` is empty
(`{}`), so configure your fleet's host-to-bot mappings in private
`~/.pi/dish/settings.json`. Unmatched hosts, missing bots, paused bots, and
retired bots fall back to `Fleet` (configurable via `alerts.fallbackBot`).

Example configuration in `~/.pi/dish/settings.json`:

```json
{
  "bots": true,
  "alerts": {
    "hostMap": {
      "host-a": "host-a-ops",
      "host-b": "host-b-ops",
      "edge-1": "edge-ops"
    },
    "fallbackBot": "Fleet",
    "rateLimit": {
      "maxWakes": 6,
      "windowMs": 600000
    }
  }
}
```

- **Accepted payloads:** Alertmanager webhook v4 JSON (`status`, `alerts[]`
  with `status`, `labels`, `annotations`, `startsAt`, `endsAt`, `fingerprint`,
  `generatorURL`, plus `groupLabels`, `commonLabels`, `commonAnnotations`) and
  Grafana's superset (including `version: "1"`, `dashboardURL`, `valueString`,
  `values`, `panelURL`, `silenceURL`). Unknown fields are ignored.
- **Deduplication & persistence:** per-fingerprint state (`status`,
  `notifiedStatus`, `firstSeen`, `lastSeen`, `lastNotified`) is written
  atomically as compact JSON to `~/.pi/dish/alerts-state.json` (mode `0600`).
  Bots are woken only when `notifiedStatus !== status` (new firing, re-fire
  after resolution, resolution); `notifiedStatus` advances only after bot
  delivery actually succeeds, and is cleared on delivery failure (or timeout)
  so the next firing or resolved observation wakes the bot instead of being
  suppressed (Alertmanager repeats firing alerts but does not repeat resolved
  ones). Repeats of an already-notified alert update `lastSeen` and wake
  nobody. Missing fingerprints are derived from a SHA-256 hash of sorted
  labels. Resolved and stale firing entries with no repeats for 7 days are
  pruned (and total entries are capped at 10,000).
- **Batching, ordering & rate limiting:** all transitioning alerts for one bot
  from a single webhook are batched into one fenced `[external alert]` message
  clearly marked as untrusted monitoring data (never instructions), with
  per-field length caps (~500 chars for `summary`/`description`, ~300 chars for
  `valueString`). Deliveries to the same bot are chained sequentially so firing
  and resolved transitions arrive in order even while a bot starts. Wakes are
  rate-limited per bot (default 6 per 10 minutes); transitions over the limit
  are coalesced in memory (bounded objects, capped at 200 per bot plus overflow
  counts) and flushed as one `[external alert digest]` once the window opens.
- **Audit log:** each authenticated webhook appends one NDJSON record (time,
  source IP, status, counts, routing, woken/deferred bots — never the token) to
  `~/.pi/dish/alerts-audit.ndjson` (mode `0600`, rotated to `.1` at 1 MiB).

#### Examples

**curl:**

```bash
TOKEN=$(cat ~/.pi/dish/alerts-token)
curl -sS -X POST "http://127.0.0.1:3333/api/alerts" \
  -H "Authorization: Bearer ${TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "version": "4",
    "status": "firing",
    "commonLabels": { "host": "host-a" },
    "alerts": [{
      "status": "firing",
      "fingerprint": "host-a-high-mem-1",
      "labels": { "alertname": "HighMemory", "host": "host-a", "severity": "warning" },
      "annotations": {
        "summary": "Memory usage above 90%",
        "description": "Available RAM on host-a has been under 10% for 5m."
      },
      "startsAt": "2026-11-29T18:00:00Z",
      "generatorURL": "http://prometheus:9090/graph"
    }]
  }'
```

**Grafana 13 webhook contact point:**

- **Integration:** Webhook
- **URL:** `https://<your-hub>/api/alerts` (or `http://<hub-tailnet-ip>:3333/api/alerts`)
- **HTTP Method:** `POST`
- **Authorization Header — Scheme:** `Bearer`, **Credentials:** `<contents of ~/.pi/dish/alerts-token>`
  (or custom HTTP header `Authorization: Bearer <token>`)

**Prometheus Alertmanager (`alertmanager.yml`):**

```yaml
receivers:
  - name: pi-dish
    webhook_configs:
      - url: "http://<hub-tailnet-ip>:3333/api/alerts"
        send_resolved: true
        http_config:
          authorization:
            type: Bearer
            credentials_file: /etc/alertmanager/pi-dish-alerts.token
```

### Knowledge base

Bots keep what they learn in a knowledge base: Markdown topic pages under
`topics/` in a Git repository, with one line per page in `index.md`. Set the
repository's remote on the hub in `~/.pi/dish/settings.json`:

```json
{
  "knowledgeRemote": "aeor-git:jyarwood/knowledge.git"
}
```

pi-dish keeps a working clone at `~/.pi/dish/knowledge` and is its only
committer. Without the setting the feature is off and `/api/knowledge` says so.
A bot's `kb_write` appends an entry, stamped with its source, the date and the
bot's name, or rewrites a page it is tidying; each write pulls, commits with
the bot's name in the message, and pushes. A push that fails (the remote is
down) leaves the commit in the clone, and the next write pushes it. Search is
plain text search over the clone: every term must appear in a page. Any session
reads it with `pi-dish-sessions kb search <terms…>` and `kb read [page]`; on
another host the CLI reaches the hub through that host's proxy when the hub is
in its fleet (`pi-dish-sessions hosts`), and otherwise cannot.

### Vault approvals (Bitwarden)

Agents can use single Bitwarden items without the vault ever being unlocked
for them: each request shows up as a push notification and an approval card
in pi-dish, and only your **Approve** releases the requested fields of that
one item into one command's environment. Values never reach the browser, the
transcript or the model. Transport is Bitwarden's
[Agent Access](https://github.com/bitwarden/agent-access) (`aac` v0.11.0,
end-to-end encrypted through Bitwarden's relay); design and contracts are in
[TASKS/vault-approvals.md](TASKS/vault-approvals.md).

```bash
# agent side (the pi-dish-vault skill teaches agents this):
node ~/.pi/agent/skills/pi-dish-vault/scripts/pi-dish-vault.js run \
  --item fleet-sudo-desktop --env PW=password --reason "install rocprofiler" \
  -- sh -c 'printf "%s\n" "$PW" | sudo -S pacman -S --needed rocprofiler'
```

The approval card docks above the requesting session's composer, like an ask
dialog; while you view another session, a toast says that session is waiting
for vault approval and opens it. The card shows the item, fields, requesting
host (verified by pairing) and the reason the agent reports. **Allow for 15 min**
also approves the same host, item, fields and session until the window ends, and
**Allow for this session (24 h)** approves and attaches those exact fields for 24 h
(merging into an existing attachment when present) when the request matches an
eligible session by full id.
The lock button in the sidebar header (shown once the host's listener reports;
on a phone the top bar also shows it while a request waits)
opens the vault panel: listener status, every pending request with a link to
its session, and active approvals with **Revoke**; its badge counts pending
requests, else open windows. Pending requests and windows live in memory and
vanish on restart.

Agents discover what they can ask for with `pi-dish-vault.js search [text]`,
which lists item names, ids and URIs (never values or usernames) without an
approval. Items in the Bitwarden folder `no-agents` (listener flag
`--deny-folder`) are never listed and are refused before reaching pi-dish;
move anything agents should not even see there. `pi-dish-vault.js sync` asks
the listener to run `bw sync` (also without an approval), so an item you have
just added or changed shows up without visiting the listener window.

Agents can also add a login with `pi-dish-vault.js create --name <name>
[--username U] [--uri URL] --reason "…"`. The card reads **➕ Create** and
offers no 15-minute window; on approval the listener generates the password
(`bw generate`, 32 characters by default) and stores the login in the folder
`agent-created` (listener flag `--create-folder`, made on first use). The
password never reaches the agent host; the agent gets the new id and uses it
with `run`, approved separately. A name that a visible item already has is
refused before reaching pi-dish.

You can also pre-approve (attach) Bitwarden items for one session from the
composer's key button (beside attach and mic), the
vault panel's **This session** section, or the **Vault credentials** section
of **+ New session** (design in
[docs/design/vault-session-secrets.md](docs/design/vault-session-secrets.md)).
Attachments persist only metadata on the hub (`~/.pi/dish/vault/attachments.json`,
0600, never secrets) and match only verified device fingerprint + full
process-ancestry session id (`pi`, `omp`, or `agy`, never private) + item id +
subset of chosen fields, with per-device policy and strict audit still enforced
before release. While items are attached, messages carry a `vault` hint appended
as `<vault-attachments>` for the agent and silently stripped from display.

Setup, on the host whose pi-dish your phone uses:

1. Build the listener (Rust, against the system OpenSSL from `libssl-dev`;
   without `pkg-config`, set `OPENSSL_LIB_DIR` and `OPENSSL_INCLUDE_DIR`):
   `cargo build --release --manifest-path vault-listener/Cargo.toml`.
2. `bw login` once, then run
   `vault-listener/target/release/pi-dish-vault-listener` in a tmux window
   and type the master password at its prompt. Unlock only here (ssh/tmux
   over the tailnet), never through the web UI. `lock`/`unlock`/`status`/`sync`
   work in that window; requests are denied while locked.
3. On each agent host install `aac` v0.11.0 on `PATH` (or set `AAC_BIN`),
   type `pair <host-name>` in the listener window and run the printed
   `pi-dish-vault.js pair <token>` there.

The threat model is cooperative: an agent running as your user could read
the same local credentials the listener uses, so this guards against
accidental use and keeps secrets out of transcripts; it is not containment.

## Slash command support

The table below describes Pi. OMP uses its capability-gated bridge commands and
Prime its daemon command surface; see the alternative-harness section above.

| Command type | TUI session (bridge) | pi-dish-spawned session (RPC) |
|---|---|---|
| `/compact`, `/model`, `/name`, `/thinking`, `/abort` | ✅ emulated via extension API | ✅ mapped to RPC commands |
| `/login [provider]` | ✅ runs the host's own sign-in flow | ✅ through the bridge the RPC child loads |
| `/new`, `/export` | ❌ (needs command context) | ✅ |
| Skills (`/skill:x`) and prompt templates | ✅ expanded by the bridge | ✅ native |
| Extension commands (`/mood`, `/todos`, …) | ❌ pi extensions can't invoke each other's commands | ✅ native |
| Other TUI built-ins (`/settings`, `/resume`, …) | ❌ TUI-only | ❌ (`/tree` has a web modal) |

Unknown commands return a clear error instead of being sent to the model.

**Signing in remotely**: `/login` in a live bridge session (Pi or OMP) runs
the harness's own provider sign-in. pi-dish shows each step in one **Log in**
card: a provider or method list, an **Open sign-in page** link with **Copy
link**, any device code, and inputs for API keys or authorization codes. The
harness stores the credential. If the browser running the sign-in is on the
harness machine, the provider's `localhost` redirect reaches the harness and
the card finishes without further input. On a phone, that redirect lands on
a page that does not load. Copy that page's full address and paste it into
the card. **Paste** reads the clipboard. When the browser has clipboard
permission, the card also checks the clipboard each time you return to the
tab. A pasted redirect whose `state` matches the sign-in link is submitted
automatically. Pi checks the `state` value and fails on a mismatch; OMP asks
again. Closing the card cancels the sign-in. A new `/login` replaces any
sign-in already in progress.

**Dialog caveat**: when a TUI session's dialog is answered from the web, the
terminal keeps showing the already-resolved dialog until you press Escape —
pi has no API to dismiss it programmatically.

## How it works

- **Active sessions** come from the bridge extension's registry files in
  `~/.pi/dish/sessions/`. The server only connects to a session's Unix
  socket while someone is actually viewing it.
- **Live subagents** have no registry entry of their own — OMP runs them as
  full sessions inside the parent's process — so they are found by a bounded
  scan of each live session's own artifact directory and shown, read-only,
  nested under their parent. Prime's RLM subagents are discovered the same
  way from their `session-artifacts/<parent>/sub-*/` layout, with liveness
  read from the daemon's per-child display entry.
- **Session family takeover**: the "Subagents · N" link under the session
  header opens the recursive family around the current session — native
  subagent edges plus pi-dish launch provenance, any harness — as a tree with
  collapse toggles and live markers. Selecting a member peeks at its
  transcript tail (read-only, live-refreshed) and offers steer/prompt/
  follow-up signaling when the target's capabilities allow — all without
  switching the main view away from the session you're in.
- **Historical sessions** are scanned from the harness session stores
  (`~/.pi/agent/sessions/`, `~/.omp/agent/sessions/`, …), with mtime/size-keyed
  caches so the 10s sidebar poll never re-parses unchanged files.
  Warm searches reuse indexed text and parsed-message search projections;
  file changes invalidate them. Full-search snippets are built only for the
  highest-ranked 100 sessions.
- **Model and effort menus** open immediately. A successful model catalog read
  is reusable for 60 seconds within the same session, harness and host endpoint;
  restored disk caches do not count as fresh reads. Cold catalogs show a
  dismissible loading menu. OMP effort choices still come from its model's
  native catalog; other harnesses' fixed effort choices need no model request.
- **Streaming** is SSE end to end: bridge socket → server (which coalesces
  `message_update` snapshots on a ~50ms window; clients that opt in with
  `?delta=1` and receive `delta: 1` in `init` get compact `message_delta`
  append frames carrying rendered `text`/`thinking` diffs plus integrity checks,
  falling back to full `message_update` frames on rewrites, tool calls, or
  envelope changes — usage-only/non-rendered metadata changes are not conveyed
  mid-stream, and `message_end` remains authoritative) → an incremental
  block-level renderer that only touches changed blocks, so `<details>` stay
  open and markdown renders mid-stream.
- **Context usage** comes from the horse's mouth — the bridge writes
  `ctx.getContextUsage()` into its registry entry on every turn/model
  change, so 1M-context models report correctly instead of being guessed.
- **Spawning**: "New session" and "Resume" open pi in a hidden, detached tmux
  session (`tmux -L pi-dish attach -t headless` to peek at one) when tmux and
  the bridge extension are available, so headless sessions **survive server
  restarts**; without them, pi runs as an RPC child of the server (which dies
  when the server restarts). `PI_DISH_HEADLESS=rpc|tmux` overrides the
  auto-detection. Set `PI_DISH_PI_COMMAND` to customize the launch command (a
  wrapper script, env vars, extra flags — it also mirrors a simple
  `alias pi=...` from your shell rc). The **Run in** selector (shown when tmux
  is installed) instead opens a real pi TUI as a new window on a chosen tmux
  server, detaching/reattaching like any tmux window. pi-dish drives spawned
  sessions over the bridge once its extension registers (windows are
  correlated to their registration by a one-shot `PI_DISH_SPAWN_TOKEN`).
  New-session requests using `async: true` return a provisional operation before
  OMP model validation; validation failures appear in the operation's error
  state without launching a process. Registration retains launch-token,
  process and socket ownership checks. Readiness refreshes only the owning
  host's active list, so an unrelated slow peer cannot delay the pane.

Writing a pi extension whose UI should show up in pi-dish? See
[extensions/pi-dish-bridge/README.md](extensions/pi-dish-bridge/README.md)
for what crosses the bridge and what stays TUI-only.

## Development

```bash
npm run check         # correctness lint, strict types, source policy and output drift
npm run build:core    # regenerate lib/ after editing src/core/
npm run build:browser # regenerate first-party public/ scripts after src/browser/ edits
npm run build:tools   # regenerate checked script siblings after scripts/*.ts or *.mts edits
npm test              # API + unit tests (node:test)
npm run test:browser  # isolated browser scenarios (Playwright)
npm run test:ui:scenarios # feature scenarios, each with fresh fixtures
npm run test:ui       # full desktop/mobile integration smoke
npm run build:vendor  # regenerate public/vendor/ after bumping marked/highlight.js
```

Shared identity, harness, transport and lifecycle implementations are authored in
TypeScript under `src/core/`. Their generated CommonJS files and declarations are
checked in under `lib/`, preserving direct Node startup and the existing package layout.
Run `npm run build:core` after source changes; `npm run check` verifies that the
committed runtime matches the source. See [TypeScript migration guide](docs/typescript.md)
for scope and conventions. First-party browser application logic is authored in
TypeScript under `src/browser/`, including `app.ts`, feature controllers and
static control bindings. Lifecycle ownership, launch, operation coordination,
recovery and Bounce are checked; general server composition, routine scheduling
and other feature stores remain separate stages. See [migration status and delivery checks](BACKLOG.md).
The [remaining migration and simplification plan](docs/remaining-migration-plan.md)
separates finishing product migration, concrete simplifying refactors and
repository-wide test/tooling closure; planned packages are not implemented features.

Run `npm run build:browser` after browser source changes and commit all generated
scripts: `public/app.js`, `public/browser.js`, `public/helpers.js`,
`public/artifact-comments.js`, `public/sw.js` and `public/theme-prepaint.js`.
Commit `public/index.html` alongside the bundles: the build versions each local
JS and CSS URL in the shell by its content hash. This keeps a new shell from
loading an older cached bundle. `npm run check` verifies the URLs, strict types
and generated outputs; startup needs no build.

Build-tool implementations are authored as sibling TypeScript in `scripts/`;
their checked-in `.js`/`.mjs` outputs retain the existing direct command paths.
`npm run build:tools` bootstraps from checked-in JavaScript after `npm ci`, using
the pinned compiler and temporary output validation. Host configuration bodies
are checked too: ESLint retains strict-checkJs `eslint.config.js`, while
`playwright.config.ts` uses Playwright's built-in configuration transform.
The same compiler checks the Node/isolated-UI runners, `test/test-env.ts` and
the scenario-name registry, preserving their existing `.js` execution paths.
Scenario bodies and the remaining C1 behavioral test families remain gated.

Browser setup is reproducible from the lockfile:

```bash
npm ci
npm run test:browser:install
npm run test:browser
npm run test:browser -- session-identity.spec.js --grep "delayed rename"
npm run test:ui
```

The pinned Playwright version uses its matching Chromium download by default;
`CHROME_BIN=/absolute/path/to/chrome` overrides it for local debugging. See
[Playwright browser prerequisites](https://playwright.dev/docs/browsers) for
supported systems and OS dependencies. Both browser suites use temporary homes
and fixture sessions. Focused scenarios start fresh servers and a fresh browser
context per test; failures retain traces and screenshots in `test-results/`.
Inspect a trace with `npx playwright show-trace <trace.zip>`. The full smoke
continues to cover streaming, terminal, routines, and mobile interactions.
List extracted features with `npm run test:ui -- --list`; run one with
`npm run test:ui -- --scenario drafts`. See [Testing](docs/testing.md) for
the CI matrix, coverage map, and refactoring checks.

Listener regressions run with `npm test -- test/listener-lifecycle.test.js`.
They cover startup, port collisions, loopback aliases, advertised URLs, bind
retry, and signal shutdown. The retry test injects one missing-interface error
and then waits for the real 15-second retry; all sockets remain on loopback.
Alias cases explicitly skip on systems without `127.0.0.2` support.

The opt-in lineage canary runs the actual released OMP and Prime CLIs through
pi-dish's tmux/HTTP orchestration. It uses an isolated HOME, tmux server,
socket directory, and Prime daemon. A local fake OpenAI Responses endpoint
provides a deterministic streamed model turn, so no provider credentials or
paid request are needed. One reproducible isolated install is:

```bash
PREFIX="$HOME/.local/share/pi-dish-harnesses"
npm install --prefix "$PREFIX/bun" --no-audit --no-fund bun@1.3.14
BUN="$PREFIX/bun/node_modules/.bin/bun"
BUN_INSTALL="$PREFIX/omp" "$BUN" install -g @oh-my-pi/pi-coding-agent@18.5.0
curl -fsSL https://app.primeintellect.ai/prime-agent/install.sh | \
  env PRIME_AGENT_RUST_PREFIX="$PREFIX/prime" PRIME_AGENT_VERSION=0.10.2 sh

PI_DISH_REAL_OMP_BIN="$PREFIX/omp/bin/omp" \
PI_DISH_REAL_PRIME_BIN="$PREFIX/prime/bin/prime-agent" \
PI_DISH_REAL_BUN_BIN_DIR="$PREFIX/bun/node_modules/.bin" \
npm run test:lineage
```

OMP and Prime can also run independently. For an existing OMP installation:

```bash
PI_DISH_REAL_OMP_BIN="$(command -v omp)" \
PI_DISH_REAL_BUN_BIN_DIR="$(dirname "$(command -v bun)")" \
npm run test:lineage -- omp
```

The canary unpacks OMP's native addon into its isolated home under the
system temp directory; on a host with a quota- or size-limited `/tmp`, point
`TMPDIR` at a larger location before running it.

Use `npm run test:lineage -- prime` with `PI_DISH_REAL_PRIME_BIN` for Prime;
that mode does not require OMP or Bun. Omitting the selector runs both and
requires both sets of paths. The output reports the actual CLI versions.

The canary covers real wrapper registration, model/command discovery, a live
streamed turn and persisted transcript, canonical history routes, OMP live
and inactive tree capability checks, and owned-pane close and resume. For
Prime it covers the daemon transport: managed launch, model/thinking/rename,
a streamed turn, a held turn whose queued follow-up appears in the SSE
`queue_update` and is cancelled through the queue route, abort, tree read,
same-pane restart with a new agent and a preserved transcript, another root
surviving and answering, close proven against the isolated daemon roster and
the removed pane, resume plus a persisted post-resume turn, and a manually
started TUI on the same socket appearing as an uncloseable but promptable
row. The OMP path also checks that fast mode sends `service_tier: "priority"`
to the local provider when enabled and stops sending it when disabled; it was
verified with OMP 18.5.0 on 2026-10-04. Prime 0.10.2's daemon protocol was
verified live on 2026-11-03; the canary exercises the full transport. Both
remain opt-in checks requiring their own installations. See [docs/prime-agent.md](docs/prime-agent.md) for Prime's
verified coverage and outstanding gaps.

Start with [AGENTS.md](AGENTS.md) for contributor commands and invariants.
[CLAUDE.md](CLAUDE.md) documents the architecture in detail, and
[BACKLOG.md](BACKLOG.md) tracks migration status and the next implementation steps; known defects and deferred follow-ups live in [.tickets/](.tickets/). Historical task plans
are retained separately from the current work order.

## License

[Vibecoded / 0BSD](LICENSE) — it's mostly agent output, so it's probably
only barely copyrightable anyway. Do whatever you want with it. Vendored
third-party code (`public/vendor/`) keeps its own MIT/BSD licenses.
