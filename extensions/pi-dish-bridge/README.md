# Making your pi extension's UI show up in pi-dish

## Loading a wrapper

Load exactly one wrapper in the host's extension configuration:

* Pi: `--extension /path/to/pi-dish/extensions/pi-dish-bridge/index.ts`
* OMP: `--extension /path/to/pi-dish/extensions/pi-dish-bridge-omp/index.ts`

The OMP wrapper uses only the public extension API and requires no pi-dish
RPC process. It intentionally does not expose queue inspection or queue
cancellation. Pi retains its private, feature-detected queue integration.

Prime Agent 0.10+ is a native Rust binary with no TypeScript extension
loader, so there is no Prime wrapper. pi-dish controls Prime sessions as a
client of Prime's resident daemon instead; see
[docs/prime-agent.md](../../docs/prime-agent.md).

For a managed OMP launch, pi-dish generates a tiny per-launch module in
`~/.pi/dish/launch-wrappers/`. It imports the wrapper above and embeds the
correlation token instead of relying on inherited environment variables. The
generated module also imports OMP's `@oh-my-pi/pi-ai`,
`modes/controllers/extension-ui-controller` and `@oh-my-pi/pi-coding-agent/tools/html-form/parse`
and passes them to the wrapper. OMP resolves those modules only for a literal
specifier inside the importing extension's own directory tree. Remote `/login`
uses the first to list providers; the others carry OMP's own approval prompts
and its `ask` forms (below).

The bridge forwards a *subset* of pi's `ctx.ui` surface to web clients. The
TUI renders everything either way, so an incompatible call is **silently
invisible** in pi-dish — nothing errors. This page is the contract; write to
it and your UI appears in the web/phone client with zero extra work.

## Tmux titles

The bridge syncs a named agent session to its tmux session, window, and pane
titles. Set `PI_DISH_NO_TMUX_TITLE=1` in the Pi or OMP process environment to
leave all three unchanged. This does not disable naming the agent session itself.

## Socket directory

The bridge normally creates its hashed control sockets under
`~/.pi/dish/sockets/`. It rejects any full UTF-8 socket path longer than 103
bytes before binding or writing a session registry entry. On systems with a
long home path, set `PI_DISH_SOCKET_DIR` to a short absolute directory in the
environment of every `pi` process, for example
`/run/user/$(id -u)/pi-dish`. There is deliberately no automatic `/tmp` or
XDG fallback. The override directory is created with mode `0700`, and an
override that is still too long is rejected with the same startup error. An
existing directory must be owned by the current user with mode `0700`; the
bridge validates it without changing its permissions. The bridge-owned default
`~/.pi/dish/sockets/` is different: if an older release created it as `0755`,
the bridge automatically tightens that owned directory to `0700`.

## Recovery observations

The bridge also maintains private, durable lifecycle observations under
`~/.pi/dish/recovery/observations/`, independently of server availability.
These are separate from the disposable live registry. Stream deltas do not
write checkpoints; persisted message/run boundaries do. Pi's `agent_settled`
is the whole-run completion boundary, not individual `turn_end` or `agent_end`
events; the live bridge also keeps `turnInProgress` true and forwards that
boundary until queued messages, retries, and compaction recovery are done.
Unverifiable completion, compaction and generic shutdown retain uncertainty.

The server owns recovery policy, exclusions and delivery attempts in separate
control files. Loading a session alone preserves its previous observation so
restoration cannot erase evidence of interrupted work. A new run or shutdown
updates it. RPC fallback yields observation ownership to a recording bridge;
parent-owned OMP subagents never become independent recovery candidates.
See [Session recovery](../../README.md#session-recovery) for configuration and
the manual-review boundaries. Recovery does not configure host autostart.

## What crosses the bridge

| Call | Web rendering | Notes |
|------|---------------|-------|
| `ctx.ui.setWidget(key, lines, opts?)` | collapsible card directly above the prompt composer | **`lines` must be `string[]`** (or `undefined`/`[]` to clear). All placements render in the same spot except `belowEditor` (below the composer). |
| `ctx.ui.setStatus(key, text)` | small monospace chip in the session header | empty/undefined `text` clears it |
| `ctx.ui.notify(message, type?)` | toast (top of screen) | `info` auto-dismisses; `warning`/`error` stay |
| `ctx.ui.setTitle(title)` | browser tab title | |
| `ctx.ui.setEditorText(text)` / `pasteToEditor(text)` | fills the web composer | |
| `ctx.ui.select/confirm/input/editor(...)` | real web modal, raced against the TUI dialog | first answer (terminal or browser) wins; the loser's is discarded |
| `ctx.ui.approve(prompt)` (OMP tool approval) | web select with the host's choices (Approve, session/grant choices, Deny) | dismissing denies; marks the session waiting like `ask` |
| OMP host prompts: `cfg://` settings approval, issue-report consent | web select, raced against the TUI | OMP raises these on its UI controller, not `ctx.ui`; the OMP wrapper patches `ExtensionUiController.showCollabAwareSelector` (verified 18.18.6) |
| `ctx.ui.formDialog(html)` (OMP 18.18.3+ `ask` tool) | form card with native controls | the bridge sends OMP's parsed form model, never the HTML; the web submits the same `{ data }` the TUI form does; dismissing cancels the ask |
| a **tool named `set_mood`** | mood indicator above the composer | recognized arg shapes: `{description, kaomoji}` or `{mood, label?}`; a reference implementation ships at [`extensions/mood.ts`](../mood.ts) |

## What does NOT cross (TUI-only)

- **Component-factory widgets** — `setWidget(key, (tui) => Component)`. The
  bridge forwards only line arrays; a factory renders fine in the terminal
  and never reaches the web. This is the #1 silent failure: if your widget
  shows in the TUI but not in pi-dish, check this first. Render your state
  to `string[]` yourself and pass that.
- `ctx.ui.custom()` (interactive components, custom editors)
- `ctx.ui.setFooter()` / `setHeader()` — use `setStatus` for a compact
  always-visible signal, or a `set_mood` tool for mood-style footers.
- Overlays, `setEditorComponent()`, `setWorkingIndicator()`,
  `setWorkingMessage()`, `setToolsExpanded()`
- Tool renderers (`renderCall`/`renderResult`) and
  `registerMessageRenderer` — the web client uses its own built-in
  renderers for messages and tool output.

## Rules that keep you compatible

1. **Call through `ctx.ui` by property access, every time**
   (`ctx.ui.setWidget(...)`). The bridge works by wrapping the methods on the
   shared ui object at load time; a function reference you captured earlier
   (`const sw = ctx.ui.setWidget`, destructuring, `.bind`) can point at the
   unwrapped original and bypass the bridge while the TUI keeps working.
   Holding on to `ctx` itself is fine.
2. **Re-emitting unchanged content is safe and encouraged.** The bridge
   dedupes identical `setWidget`/`setStatus` re-emissions and replays current
   state to late-joining clients, so a 1-second render tick costs nothing on
   the wire and keeps freshly opened browsers current. Separately, the pi-dish
   server reduces Bridge/RPC ingress into the session's `extUIState` before
   emitting events (`src/core/extension-ui-state.ts`). Every new browser SSE
   connection replays that same state, even when the bridge socket stays silent.
   The harness's socket replay remains independent and serves reconnecting servers.
3. **ANSI styling is stripped for the web.** `theme.fg(...)` output renders
   as plain text in pi-dish — fine to use for the TUI, but don't let color
   be the only carrier of meaning.
4. **Widgets are keyed.** One card per `key`, updated in place; collapse
   state survives updates. Clear with `setWidget(key, [])` or `undefined`.

Set `PI_DISH_BRIDGE_DEBUG=1` in the harness's environment to append every
native todo-projection transition (counts, clear markers, timestamps) to
`~/.pi/dish/projection-debug.log`. Use it when the web Todos card flickers:
the client absorbs clear/set churn under ~500ms, so visible flicker means the
projection itself oscillates and this log shows the gap and whether the raw
todos value was an array. OMP captures are scoped to the bridge's own
`ctx.sessionManager`; a roughly 1 Hz `CLEAR`/set cycle during task-tool runs
was in-process subagents' empty todos leaking into the parent projection.

Pi's private queue arrays, event subscription and captured command receiver belong
to `pi-private.ts`. Shared bridge core consumes only its queue/subscription/
compaction/command operations; it owns protocol handling and the compaction send
buffer, not Pi's private session. Cancellation checks both aligned native queues
before removing the selected index, preserving duplicate messages and images.

Pi and OMP keep a `sendUserMessage()` rejection in their own TUI, so a prompt
refused before the turn starts (signed-out provider, no model) used to look
delivered. `send-observer.ts` wraps the host `AgentSession.sendUserMessage()`
(patched by `pi-private.ts` and the OMP `native-state.ts`); OMP 18.18's public
API also returns that call's promise, which settles only when the turn ends.
The core never awaits it directly: it waits up to 10 s for agent/turn start,
pre-prompt compaction, or the call to settle, and returns a refusal as the
prompt's error. The web composer then restores the prompt text. A refusal for a
provider with no usable credential is reworded to name the provider, the
host's disable cause when it keeps one (OMP's `listDisabledCredentials()`,
e.g. `Refresh token expired`), and the remedies a client can send: `/login`
and `/model`.

Remote `/login` (`login.ts`) drives the host's own sign-in: Pi's private
`modelRegistry.runtime` login (`pi-login.ts`) or OMP's
`modelRegistry.authStorage.oauth.login` (`../pi-dish-bridge-omp/login.ts`). It
emits each step as an `auth` extension-UI request. A step carries a new id and
the flow's stable `loginId`. The harness keeps the credential and its loopback
callback server.

## One bridge install only

Two copies of this extension in one pi process race to bind the session's
Unix socket, and the loser's protocol wins or loses nondeterministically —
the classic symptom is a socket that answers `hello` but never emits
`extension_ui_request`. Current bridges guard against this (duplicate loads
stay inactive; a socket stolen by an older guardless copy is detected and
reclaimed on the next agent event or widget emission, with a warning on
stderr), but the fix is to remove the duplicate: keep a single install,
ideally a symlink into the pi-dish checkout so it can't go stale.

## `/dish-push` — force a UI re-broadcast

If a web client looks stale, `/dish-push` (works in the TUI and in the
pi-dish composer) re-checks socket ownership and re-broadcasts the current
widget/status/title state to connected clients, bypassing the
unchanged-content dedup. It reports how many widgets/statuses went to how
many clients — a count of 0 widgets on a session whose TUI shows one means
the emissions never reached the bridge (see the compatibility rules above).
