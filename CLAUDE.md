# pi-dish

Contributor entrypoint: [AGENTS.md](AGENTS.md). Current work order:
[BACKLOG.md](BACKLOG.md). This document retains the detailed architecture and
implementation notes; historical task plans may describe superseded behavior.

Web/phone remote control for pi coding-agent sessions. Checked Express composition
(`src/core/server-app.ts`, launched by `server.js`) plus a vanilla TypeScript
frontend (`src/browser/`, generated scripts in `public/`). Sessions are discovered
three ways: live sessions via the
pi-dish-bridge extension registry (`~/.pi/dish/sessions/*.json`, one Unix socket
per session), historical sessions by scanning the harness session stores
(`~/.pi/agent/sessions/`, `~/.omp/agent/sessions/`, …), and the subagents
running inside a live session, which register nothing of their own (see the
nested-discovery section).

## Run

```bash
npm start          # server on http://127.0.0.1:3333 (PORT/HOST env to override;
                   # localhost-only by default — HOST=0.0.0.0 to expose on LAN)
npm test           # API + helper unit tests (node:test, test/*.test.js)
npm run test:browser  # isolated Playwright scenarios
npm run test:ui    # full desktop/mobile browser smoke
npm run build:tools # regenerate checked scripts/*.ts and *.mts runtime outputs
npm run build:core  # regenerate checked server CommonJS/declarations in lib/
npm run build:browser # regenerate all first-party browser scripts in public/
npm run build:edges   # regenerate skill CLIs and the OMP ESM share hook
npm run build:vendor  # regenerate public/vendor/ from node_modules
```

## Checked server implementations (src/core/)

`harnesses`, `session-capabilities`, `session-key`, `host-identity`, `dish-store`, `process-identity`,
`pending-requests`, `wire-protocol`, `rpc-session`, `bridge-session`, `transport-session`, `line-splitter`, and `running-tool-calls` are authored in
`src/core/*.ts`. `lib/` retains generated CommonJS at their original paths,
plus declarations for typed consumers; the generated banner identifies these
files. Edit the sources and run `npm run build:core`. `npm run check` compiles
into a temporary directory and rejects mismatched or orphaned generated output.
Node and harness consumers continue to execute the checked-in JS;
do not run these sources directly, since runtime-relative paths belong to `lib/`.

`src/core/server-app.ts` owns application composition: middleware order, route
registration and service wiring. Cohesive policies live beside it:
`session-catalog-runtime.ts` (catalog, search ranking, model windows),
`session-browse-handlers.ts`, `session-relation-handlers.ts`,
`session-slash-handlers.ts`, `session-mutation-handlers.ts`,
`session-tree-handlers.ts`, `session-stream-handler.ts` (SSE) and
`server-startup.ts` (readiness, loopback alias, retry and listener teardown).
Its generated `lib/server-app.js` receives the application root
explicitly; assets, docs and package metadata must not resolve relative to `lib/`.
The strict-checkJs launcher is only
`module.exports = require('./lib/server-app').startServer(__dirname);`.
It exports the actual initial native `http.Server` synchronously. Construction
registers upgrade handling and closeable resources before binding. Callers
observe that same cached root export through `observeServerStartup`;
navigation uses the first ready owned main or alias listener's actual address,
including ephemeral ports and retry replacements, never an advertised share URL.
Native close, signal and error policies remain distinct from readiness notification.

`session-command-handlers.ts` owns the shared HTTP prompt/steer/follow-up
admission, attachment filtering and reference-expansion invocation. Composition
supplies the existing live resolver, capability predicate and lazy reference
ports. Explicit steer still calls `steer`; prompt delivery modes call `prompt`.
Routine/recovery delivery and lifecycle authority do not pass through HTTP handlers.

`tsconfig.tools.json` checks actual build/tool implementations and emits their
existing sibling runtime paths through `build:tools`; its generated bootstrap
works before other tools are built. `tsconfig.configs.json` checks the real ESLint
host configuration and Playwright TypeScript configuration. These checked tool
boundaries do not complete the remaining C1 test/tool families.

`src/core/contracts.ts` distinguishes host, native-session and route-session ids
and describes harness launch/lifecycle metadata and reconnect tool snapshots.
Wire data and small JSON stores remain unvalidated beyond each existing
boundary: responses/store values are `unknown`, not a generic caller-selected
payload type. These types do not replace runtime ownership proofs or validate
feature schemas. `SessionRef` is available for future typed callers. The browser
state store compiles strictly from `src/browser/session-state.ts` and issues
immutable selection owners for its asynchronous callers. Details: [docs/typescript.md](docs/typescript.md).

Lifecycle implementations now live in `src/core/session-{ownership,launch,operations}.ts`,
`session-recovery.ts`, `tmux.ts`, `prime-daemon.ts`, `recovery-runner.ts` and
`session-bounces.ts`. `server-app.ts` composes one owner set; launch fallback,
close/restart/resume flights, quarantine and recovery/Bounce action policy stay with their owners.
Routines receive the checked coordinator's methods directly. Definitions,
invocation storage, scheduling, provenance and HTTP/prompt composition now live
in `src/core/{cron,routines,routine-runner,session-provenance,routine-handlers}.ts`;
the coordinator remains the only launch/resume/close authority. The
[lifecycle record](docs/session-lifecycle-migration.md) retains the asymmetric
arrival-order matrix, compatibility limits and runtime evidence.

`src/core/harness-launch-spec.ts` resolves command/env/alias/PATH policy without
importing RPC, discovery or lifecycle owners. Catalog/pricing readers and launch
execution share it; importing RPC first must not leave consumers holding a
partial CommonJS export object through a pricing → launch → RPC cycle.

Publication/file stores and HTTP production now live in checked
`pages`, `shares`, `comments`, `fleet-artifacts`, `file-*`, `git-diff` and
`publication-handlers` core modules. Root mounts consume the actual bound read
exports and public-artifact relay, retaining main/share-listener order.
`feature-handlers` and its usage/skill/model/harness owners provide sixteen
feature responses; root retains settings persistence, model-cache invalidation,
observation and session mutation/control. Coverage label lookup uses the index
accessor so appended latest-session data refreshes subsequent index consumers.
The remaining root policy is now checked in `server-app.ts`; coverage/store simplification is later work.

Native extension `.ts` files are checked without emission by
`tsconfig.extensions.json`; use real SDK/TUI/TypeBox types and unknown host-only
imports with guards. `tsconfig.edges.json` emits sibling CommonJS/declarations
for the skill CLIs and ESM for the `.mts` share hook. `build:edges --check`
is part of `npm run check`; generated CLI modes and first-line shebangs matter.
`src/core/runtime-resources.ts` resolves shipped external resource paths against
the installed application root. Root `server.js` exports the actual initial HTTP
server. Keep docs/assets/SDK paths separate from external harness/skill paths.

## Committing

Once you've verified your changes work (tests pass; UI changes validated via
the smoke test or CDP), commit and push them — don't leave verified work
sitting uncommitted.

## Browser source and runtime

All first-party browser application logic is authored under `src/browser/`.
`app.ts` composes typed feature controllers; static HTML carries registered action
names wired through `app-bindings.ts`. `app-chrome.ts` owns viewport, focus and
mobile-panel state. Run `npm run build:browser` and commit all five generated
scripts; `npm run check` rejects stale output. All five outputs are minified.
The app bundles ordinary imports from the feature modules and shared helpers
into one private IIFE. It exposes no application globals. Browser fixtures observe feature construction and ports
in a separate test-only build; the production page loads neither the factory
test entrypoint nor a debug object. References to older app function names below
describe the corresponding feature behavior, not global entrypoints or permission
to edit generated `public/app.js`. See [the composition record](docs/browser-composition-cleanup.md).

Timestamp helpers reuse locale-aware `Intl.DateTimeFormat` instances. They
apply each timestamp's local offset before UTC formatting so DST and system
time-zone changes do not leave a cached formatter showing stale local times.

## Frontend libraries (public/vendor/)

`marked` and `highlight.js` are vendored — **no CDN scripts**. Phones on the
LAN may have no internet, and a silently missing CDN `marked` used to degrade
markdown to a crude regex fallback. The checked `scripts/build-vendor.ts`
implementation runs through its generated `.js` command path: it copies marked's
UMD build and uses the pinned esbuild to bundle highlight.js's CJS `lib/common`
for the browser, preserving `window.hljs` without a handwritten module loader.
Re-run it after bumping either dependency. KaTeX's bundle and stylesheet load
only when the markdown tokenizer encounters math, never as a session-selection
barrier. Escaped TeX placeholders paint immediately and hydrate after the
assets arrive, including inside retained transcript fragments. Math-free
transcripts fetch no KaTeX assets. The vendor build retains only KaTeX's WOFF2
fonts — supported clients are modern Chrome, and shipping the WOFF/TTF
fallbacks triples the vendored font bytes without changing what they request. Note
marked v12 removed the
`highlight` option — code blocks are highlighted post-render via
`applyHighlight()` (final renders only, never during streaming). The
highlight bundle and theme load on the first fenced code block rather than at
boot. The same pass wraps each fenced block in `.code-block` and
injects its copy button; copying goes through `copyTextToClipboard()`, which
falls back to `execCommand('copy')` because `navigator.clipboard` doesn't
exist on insecure origins (phones hit the server over plain LAN http — a
clipboard-only button silently no-ops there).

`mermaid` is vendored the same way but **lazily loaded**: its large, self-contained
`mermaid.min.js` IIFE is fetched only when a transcript contains a diagram,
exactly like the xterm bundles. The ESM distribution needs additional chunks.
A session with no diagrams downloads nothing. `applyHighlight()` decides what is
a diagram via `diagramKindForFence()` (helpers.js): a `mermaid`/`mmd` fence,
or — because agents routinely forget the tag — an untagged/plaintext fence
whose first meaningful line is a mermaid diagram declaration. Tagged *code*
fences are never sniffed, and the sniff is anchored on declarations rather
than "does it parse" so prose can't trigger the download. Rendering rules
worth keeping: the source `<pre>` is never removed (it stays behind the SVG,
so copy, in-session search and anchored comments keep working off the same
text, and a failed parse just leaves the code block plus a quiet `⚠` note);
`securityLevel: 'strict'` is what sanitizes diagram-authored HTML labels, and
`bindFunctions()` is deliberately never called, so diagram `click` statements
stay inert; colors come from the theme tokens resolved to concrete hex
(`mermaidConfig()` — mermaid does color math on them), which is why
`applyTheme()` re-renders every diagram, on screen and in the retained
transcript fragments. The `⤢` zoom overlay exists because a wide flowchart is
unreadable inside the reading column: it shows the SVG at its own scale in a
scrollable stage with explicit zoom steps (a phone has no wheel).
`renderDiagrams()` starts the render a **task later** (`setTimeout` 0), never
inside the render pass that found the blocks: `mermaid.render()` parses and
lays out in heavy chunks between awaits, so once mermaid is loaded a render
started inline shares the microtask checkpoint with the transcript load's own
continuations (`loadMessages` → `selectSession`) and pays the layout before
the text paints. It also broke the browser smoke — a CDP `awaitPromise` holds
the awaited promise only weakly once it settles, and a GC in that checkpoint
reported it "collected" (Playwright's "Execution context was destroyed, most
likely because of a navigation" with no navigation) while the app's own chain
completed fine. Keep the task boundary.

Mermaid 12 uses explicit `layout: 'dagre'` and `look: 'classic'` to preserve
the existing layout and appearance alongside the app's custom `base` theme
(see the [upstream migration notes](https://github.com/mermaid-js/mermaid/releases/tag/mermaid%4012.0.0)).

SVG fences (```` ```svg ````, or an untagged/plaintext fence holding exactly one
`<svg>…</svg>` document) go through the same diagram block and controls but
need no bundle: `renderSvgBlock()` shows the source as a `data:` URL `<img>`,
never inlined. An SVG image document runs no script, fetches nothing and
cannot touch the app DOM, so agent markup needs no sanitizer. Page CSS does
not reach inside it, so `svgImageUrl()` declares a missing `xmlns`, writes the
agent-facing tokens (`--fg`, `--muted`, `--border`, `--surface`, `--bg`,
`--accent`, `--success`, `--warning`, `--error`, `--c1`…`--c6`, mapped in
`SVG_THEME_TOKENS`) into a `<style>` as resolved hex, defaults the root's
`color`/`fill` to the theme foreground (unpainted SVG is black), and sizes a
viewBox-only drawing to its viewBox. Theme changes re-render these like
mermaid diagrams. The file viewer runs the same pass, so a `.svg` file renders
there too.

`mermaid`, `three` (`public/vendor/three-gltf.js`, lazy-loaded on first `.glb`/`.gltf`
open via the content-hashed `pi-dish-asset-three-gltf` meta tag in `index.html`, with an
`apiVersion` skew check), and the xterm packages are build-time inputs in `devDependencies`;
the running server uses their checked-in `public/vendor` outputs. They are absent
from the production dependency graph, so the large browser-only source trees are
not shipped beside their bundles. External relative textures (including RGBA8+zstd `.ktx2`)
and `.bin` buffers resolve lexically against the opened model path and load through the
owning host's authenticated `/api/sessions/:id/file/content` route; `http(s)://` and
`file://` URIs are refused. Files over 25 MB gate behind a tap-to-load prompt, and
closing the file view disposes the WebGL renderer, geometry, materials and textures.

PlantUML (`@startuml`) is *not* rendered: it needs a PlantUML server or the
Java jar, i.e. a network dependency or a 12MB runtime, which the offline-LAN
rule above rules out. Mermaid's `classDiagram`/`sequenceDiagram`/
`stateDiagram` cover the UML shapes agents actually emit.

Static text and JSON responses pass through Express's `compression`
middleware (1KB threshold). `/api/sessions/:id/stream` is explicitly excluded:
compressor buffering adds SSE latency unless every event is flushed. Keep the
identity-encoded SSE assertion when changing middleware order. The external
scripts are ordered `defer` scripts so HTML parsing is not blocked.

## Theme

Solarized dark by default. All colors flow from the `:root` tokens at the top
of `public/style.css` — no raw palette values in rules: use a token or a
`color-mix()` over one (only true-black shadows stay rgba). Two border
tokens: `--border` outlines interactive controls (inputs, buttons,
dropdowns); `--line` is the softer hairline for structural edges. Collapsed
tool/thinking/result rows are deliberately unboxed — the hairline border
appears on `[open]` only — so don't add always-on borders back to them.

Themes: built-ins are `[data-theme]` override blocks in style.css (solarized
default + graphite); user themes are flat `{"--token": "value"}` JSON files
in `~/.pi/dish/themes/`, served by `GET /api/themes` (keys gated to custom
properties, values to color-ish strings, broken files skipped) and applied
as inline custom properties over the default palette. The picker is a select
in the settings modal (it left the sidebar header, which was out of room for
icons); the choice + custom tokens are cached in
localStorage and re-applied pre-paint by an inline `<head>` script in
index.html (no theme flash), then refreshed from the server after boot.
`applyTheme` also re-derives the open terminal's xterm theme
(`terminalTheme()` reads computed tokens live).

Turn markers: user `❯`, assistant a serif-italic π (`.wordmark-pi` shares the
treatment in the sidebar wordmark — it's the favicon glyph). Assistant
headers draw a hairline turn rule via `.message-header::after` (flex `order`
slots it before the timestamp; hidden on `.no-text` tool-only messages,
whose headers live inside tool groups).

The hljs theme is base16 solarized-dark, vendored as
`vendor/hljs-theme.min.css` and loaded with highlight.js on the first fenced
code block; `style.css` overrides its `code.hljs` background so code blocks
keep the darker `--bg-darker` panel. The mobile hamburger is
part of the layout (`.header-menu-btn` in the session header,
`.empty-menu-btn` over the empty state) — don't reintroduce a fixed floating
button; it clipped over content.

The phone session header is three rows, all inside `.session-info`'s column:
the title row (hamburger, name, search, ⚙ `#btnPanel`), then
`.session-meta-desktop` carrying only the four controls that always matter —
host, harness (which doubles as the harness-settings button), model, reasoning
level — where the model chip is the sole shrinkable item, then `#sessionChips`,
a horizontal scroller that always leads with run state (`idle`, or the elapsed
timer and current tool) so the row's first cell never moves. Anything new
belongs in the chip row or the ⚙ panel; the primary row is full. The model chip
drops its provider slug (`shortModelName`) before it ellipsizes —
`setModelChipLabel` measures, and the full ref stays in the tooltip.

## Main-pane takeovers are the norm; modals are the exception

Content-rich or exploratory surfaces swap into the main viewing pane and get
the full width/height: the session-scoped diff view and file viewer, and nine
`<main>`-level takeovers — usage, advanced search, new session, skills, routines,
subagents, recovery, fleet and the review inbox. `src/browser/main-pane.ts` owns their exclusion policy,
registered once in `app.ts`; controllers retain their own close, disposal and
request-generation behavior. Opening one takeover closes its peers, not itself.
Recovery and subagents also retire file/diff/settings surfaces; ordinary
takeovers preserve those surfaces. Session selection retires the registered
surfaces and overlays, retaining Bounce only when `keepBounceView` requests it;
the fleet takeover is registered `hostsBounce`, so that reconciling reselection
keeps it open while any ordinary selection closes it.
Each takeover has a header row (title, ⟳ where refresh makes sense, ✕),
closes on Escape and on session switch, and hides the panes beneath via CSS
`!important` (several carry JS-managed inline display). New surfaces of this
kind should follow that pattern — a takeover pane, not a modal. Modals stay for small, focused interactions (session
stats, settings, confirmations, the response-details popup, the
related-sessions overflow); if a modal
needs internal tabs or scrolls through several unrelated sections, it has
outgrown modalhood.

## Session JSONL parsing (lib/session-files.js)

All server-side reads of `~/.pi/agent/sessions/*.jsonl` go through this
module: `getSessionInfo` (single-file list metadata), `readSessionMessages`
(the paginated message stream), `getSessionStats` (token/cost aggregates for
`/stats`), and `readSessionCwd` (bounded first-line read — never load a whole
file just for its header). The readers share one `statCached` implementation
keyed on (mtimeMs, size, ctimeMs, device, inode). Messages carry their JSONL entry `id` (share deep
links key on it) and sanitized assistant usage/provider/model metadata plus
`durationMs`/`outputTokens`:
`message.timestamp` (ms epoch) is stamped when the API call starts, the
entry's own timestamp when it's appended — the delta is response time, not
decode-only generation time (`assistantGenStats`). It also feeds the stats
`genMs`/`genOutput` sums (measurable messages only, so effective tok/s
averages aren't diluted). These in-memory LRUs are sized for the *viewed*
sessions only — anything that iterates the whole corpus (the sidebar scan,
list search) must go through `lib/session-index.js` instead, or thousands of
sessions turn a capped LRU into a 0%-hit-rate full re-parse per request. The
entry parser and search/usage projections are exported so the index derives
metadata, search text and compact usage summaries from one read. The sole metadata
accumulator is authored in `src/core/session-metadata.ts`; `session-files.js` imports
it for standalone reads. Index callers pass explicit `SessionSource` descriptors.
`getSessionInfo` returns a
copy (callers overlay live usage onto it); the other readers return the
cached value itself — never mutate it. The parser also retains Pi's optional
core `SessionHeader.id`/`parentSession` provenance. This is display metadata,
not control authority, and pi-dish never appends custom relationship entries
to Pi JSONL. Separately, OMP never persists a classifier refusal
(`stopDetails.type` refusal/sensitive, e.g. "Refusal (cyber)"), so when a run
ends on one the OMP bridge records it through the host's own `appendEntry` as a
`pi-dish-turn-error` custom entry (`src/core/turn-error-entry.ts`); custom
entries never reach the model, and `readSessionMessages` projects it as an
errored assistant message so the transcript shows why the agent stopped. A
refusal the fallback walk recovers from is not recorded. Context window/percent are derived in
`src/core/session-catalog.ts` (`withSessionContext`) at read time, not inside the cache — the models
cache warms asynchronously and would bake in stale windows.

`readSessionFileEntries` weakly retains only the last raw parse for metadata,
messages, stats and indexing to share; GC may discard it between operations.
This is profile-independent raw data, not a substitute for each projection's
profile, pricing or settings key. Pricing loops capture one rate-card estimator
per synchronous operation, with configuration revalidated between operations.

`GET /api/sessions/:id/messages` projects historical `{type:'image', data}`
blocks to resource URLs; the indexed image route reads the authoritative cached
message and returns binary bytes. This keeps base64 out of paginated JSON and
lets `<img loading="lazy">` defer off-screen transcript images. Do not mutate
the cached message array while projecting it. Live SSE images remain inline so
a just-produced image can render before the JSONL catch-up. OMP externalizes
image bytes ≥1KB from its JSONL as `data: "blob:sha256:<hex>"` refs (raw bytes
in `~/.omp/agent/blobs/<hex>`, the descriptor's `blobsPath`); the image route
resolves those refs instead of base64-decoding them — live events are
unaffected because OMP's session loader restores inline base64 in memory.

## Nested session discovery + related sessions

Historical discovery is authored in `src/core/session-discovery.ts` and generated
to `lib/session-discovery.js`. Its bounded traversal keeps
alternative launchers' nested `.../run-N/session.jsonl` files remain visible
after their bridge exits. Traditional files retain their basename identity;
only generic `session.jsonl` uses the validated core header id, matching the
bridge's live identity rule. Conflicting generic files claiming the same header
id are omitted as ambiguous rather than routed arbitrarily. Traversal never follows symlink directories and
is depth/file/entry capped; `/api/sessions` exposes `discoveryTruncated` when the cap
is reached. All historical route lookup goes through `src/core/session-source.ts`, which owns
route aliases and header-cache invalidation. Registered/RPC claims enter explicitly;
no path-to-source side map establishes identity. Cached header-derived identities,
including OMP named children, are revalidated against ambiguity on route access.

`buildSessionCatalog` is synchronous, so its cost is a stall for every other request.
Catalogs built within five seconds share one corpus walk (`sharedCorpus`,
`src/core/session-catalog-runtime.ts`). The walk holds file identities only: live
rows, index metadata and privacy are read again for each catalog, so callers with
different access can share it. A change in the live set, or in the modification time
of a store or workspace directory, forces a new walk; a failed walk is not kept.
`GET /api/sessions/resolve` with an exact route id composes that one row from the
last walk (`resolveExactSession`), with the full id as its `ref`; every other lookup
that picks a session from a ref builds a catalog on a `fresh` walk. A
bot's worker watch polls with one `resolve --last-message`. A handler that awaits
after building a catalog must check private access again before answering.
The server logs `{"event":"event-loop-delay","ms":N}` for stalls over 500 ms.

Private sessions (`private: true` on `POST /api/sessions/new`, `spawn --private`)
are ordinary harness JSONLs written under
`$XDG_STATE_HOME/pi-dish/private-sessions/<harness>/` (default
`~/.local/state`), a root outside every fleet-backed-up session path.
`src/core/private-sessions.ts` owns the root formula, 0700 creation and the
realpath containment test; the descriptor exposes it as `privateRootPath`
(pi and omp only — Prime's RLM artifacts are backed up, so it is unsupported).
Discovery walks that root as a single workspace (`walk(root, basename(root), 0)`),
which is what gives a flat `<ts>_<id>.jsonl` its basename identity while OMP's
sibling `<id>/<agent>.jsonl` subagents keep their parent edge; session-source
id lookup and recovery validation accept either root and still refuse a file
outside both. A discovered or live row whose file is inside the root carries
`SessionFields.private = true` (client-visible; deliberately not in
`ClientPrivateField`, so `view=client` keeps it).

Private rows are PIN-gated server-side. `src/core/private-access.ts` owns the
scrypt PIN hash (`~/.pi/dish/private-pin.json`), the wrong-PIN lockout and the
in-memory unlock tokens; `src/core/private-session-handlers.ts` owns the
`/api/private-sessions*` routes and the gates. `buildSessionCatalog()` hides
private rows unless `includePrivate` is passed, and only request-scoped browse,
relation and usage handlers pass it, from `privateUnlocked(req)`;
`getActiveSessions()` stays unfiltered because lifecycle, hibernation, bounce and
push consumers need every live row. The `/api/sessions/:id` gate and the
terminal upgrade answer 404 for a private route (live claim or resolved source)
without a token, so locked and unknown ids look identical. The gate authorizes
a route once, but a bridge keeps its SSE clients across session switches, so
`session-stream-handler.ts` re-gates a reader that is not unlocked: at attach
(the transport's current id and file) and on every switch, ending the stream
before any destination frame unless the destination is proved public (an
unroutable switch, or a path that is relative or in any harness's private
root, is not). Bridges announce `session_switch` before projecting the
destination; for older bridges such a reader's widget/status frames are held
250 ms so a refused switch can drop them (pd-tzro). The browser keeps
tokens per host base in memory only (`src/browser/private-sessions.ts`): the
transport adds the `X-Pi-Dish-Private-Unlock` header, EventSource/WebSocket URLs
add `privateUnlock`, and locking revokes then reloads the page. The PIN itself
(unlock, set and change) goes only to the one host the user picks in the prompt
or Settings, never fanned out across the fleet: a peer that saw it could replay
it against any host sharing that PIN (pd-0ie1). The picker is built by the
script, so a cached `index.html` still gets it; the server API is unchanged.

`DELETE /api/sessions/:id` (`src/core/session-delete.ts`) removes a closed
session's exact-resolved `.jsonl` (lstat regular file, realpath inside one of
`sessionRootsFor(descriptor)`) and, for `nestedSubsessions`, a non-symlink
`<stem>/` subagent directory. It refuses when the route is live, a live row
claims the file or anything in that subtree, or a live OMP parent owns it.

`src/core/session-catalog.ts` composes active, historical and live-child rows and
their relationship/routine hints from captured observations. The server retains
registry grouping, live-child exit checks and existing process/tmux capability
proofs. List, search and reference routes consume the same composition; direct
transcript/stat reads use the source and index without a full catalog scan.

A subagent OMP runs is a full session of its own inside the parent's process
(`<parent>/<agent>.jsonl`), and only one bridge registers per process — so a
*working* subagent is never in the registry. `liveSubsessionCandidates`
(`src/core/server-app.ts`) surfaces them anyway: for each active session whose harness sets
`nestedSubsessions`, `discoverSubsessionCandidates` walks that one session's
own directory (never the corpus — that is what `active=1` exists to avoid) and
`readSessionTailEntry` decides liveness from the *last* JSONL entry. The
harness declares the terminal marker (`sessionExitCustomType`, OMP's
`session_exit`); no marker means liveness is unknowable and nothing is
surfaced. Never grep the file for the marker: a transcript that discusses one
contains the string, and a revived session appends past its own exit. The rows
are `isActive:false` with `resume:false` — the parent owns the file, so
resuming would put a second process on it — and carry `subagentLive` plus
their agent handle as `name` (`subsessionLabel`: OMP names the file after the
agent, its title is empty, and every sibling's first message is the same
delegation boilerplate). `GET /api/sessions?active=1` serves them as
`children`; a full list already has them in `previous`, stamped there instead
of sent twice. "Live" is not "working": an idle kept-alive subagent looks
identical on disk, so these rows never claim a turn is in progress (static
dot, no `turnInProgress`).

Prime's RLM subagents follow the same contract through a different layout
(`subagentArtifacts` on the descriptor): children persist outside the flat
sessions root at `session-artifacts/<parentId>/sub-<id8>/<child>.jsonl`,
recursing one interleaved `session-artifacts/<childId>` segment per
generation, and their session headers carry the `parentSession` edge (a
first-generation path fallback covers pre-header releases). The corpus walk
covers the artifacts tree with its own depth budget, so catalog, lineage and
route lookup see the whole fan-out. Prime has no exit marker; liveness comes
from the daemon-maintained `rlm-subagent.json` display entry beside each
child (`status: "running"`), read fail-closed.

`GET /api/sessions/:id/related` resolves native `parentSession` paths only
against the discovered corpus and combines them with advisory pi-dish launch
provenance from `~/.pi/dish/session-provenance.json`. The sidecar is UI/audit
enrichment only: it never grants ownership, cascade semantics, or lifecycle
authority, and losing it must not affect session operation.
`GET /api/sessions/:id/lineage` assembles the recursive family tree the
subagents viewer renders: catalog `parentId` edges (native first, launch
provenance as fallback), rooted at the top ancestor, cycle-guarded and
node/depth-capped (`PI_DISH_LINEAGE_NODE_CAP`, default 500). Summaries carry
capability advice and busy state so a viewer can signal a relative without
becoming it. The header shows a single "Subagents · N" link sized by the
family count; it opens the subagents takeover (a main-pane view like
usage/search): the tree on the left, and on the right a peek pane rendering
the selected relative's transcript tail through the same message renderer
(read-only; share/details buttons suppressed), refreshed through the
`after`-cursor while the target is live, plus a signal composer that posts to
the target's existing `/prompt`, `/steer` and `/follow-up` routes when its
capabilities allow. Row clicks select; only the detail pane's Open action
navigates, forcing a full unfiltered list refresh before opening a target
absent from the current Active/search result. While the takeover is open and
the viewed session can still gain relatives (active or indexing), the tree
repolls every few seconds.

## Session index (lib/session-index.js)

Persistent file-stamp-keyed index (mtime, size, ctime, device and inode) of list metadata, compact usage
summaries, and lowercased search text for **every** session JSONL, backing the
historical scan (`getPreviousSessions`), global `/api/usage-summary`, and list
search — built because the user's work
machine has thousands of sessions (GBs of JSONL), where per-request re-parsing
means multi-second event-loop stalls per sidebar poll/search keystroke.
Storage is `~/.pi/dish/session-index/{meta,text}.ndjson`: append-only NDJSON
(later lines win, `del:1` tombstones, torn tails skipped on load), buffered
appends (~500ms, unref'd timer), compacted temp-file+rename when dead bytes
exceed live. Deliberately no node:sqlite / native modules — must run on a
hand-built Node 22 on old glibc (see work-machine memory). `scanSessions`
re-indexes at most `PI_DISH_INDEX_SYNC_BUDGET` (default 20) stale files
synchronously and drains the rest via a setImmediate builder, reporting
`indexing: true` while the served list is partial (`/api/sessions` forwards
the flag; the client shows "Indexing sessions…" and re-polls at 1s until it
settles). `getSearchText` extends a grown file's text from the appended byte
range only (kept in memory until unsaved growth crosses
`PI_DISH_INDEX_PERSIST_BYTES`, default 8 MiB, when `text`, `skills`, and `meta`
flush in WAL order so restarts avoid re-parsing the full growth), so searching while a turn streams never re-reads a
multi-MB file. What's indexed (`searchTextFromEntries`, session-files.js):
prose up to 100K chars/message, tool results 500 (bulky, low recall value),
and tool-call names + string args at 300/call with path/command args first —
tool args are the recall keys coding sessions are found by, and they never
appear in text blocks. A 4MB per-session bound is enforced on both the full
build and the byte-range extension, evicting the *oldest* text on overflow
(recent turns are the recall targets; the caps were corpus-measured — don't
tighten them without remeasuring). Changing extraction means bumping
`TEXT_SCHEMA_VERSION` so stale entries rebuild through the normal bounded
backlog. Search results matched on content (not name/cwd/model/id)
carry a `searchSnippet` (`buildSnippet`/`highlightTokens` in helpers.js) so
the client can show *why* a row matched. Tests prove persistence structurally:
scans with `PI_DISH_INDEX_SYNC_BUDGET=0` can't parse, so whatever they serve
came from disk.
Queued builds revalidate the current file and settings before reading; demand
reads remove obsolete queued work. This prevents counting an append twice when
it lands between enqueueing and the background read. Older persisted entries
without the complete file stamp rebuild through the same bounded backlog.

## Performance and usage telemetry (public/app.js, /api/usage-summary)

Assistant response metadata is intentionally quiet and configurable from the
global settings button (sliders icon, in the sidebar's views dock). The display mode is device-local (`pi-dish-response-metadata` in
localStorage), as are the theme and the sidebar's context readout
(`pi-dish-sidebar-context-metric`); the monthly budget warning is server-global in
`~/.pi/dish/settings.json`. Compact is the default and shows effective output
tok/s. Performance modes may add response time and estimated cost; clicking a
label always opens the detailed token/cache/timing/cost projection regardless
of the selected density. Never call the timing decode/generation time: the
available timestamps span request start through finished JSONL append, so TTFT
and append overhead are included. Never present cost as billed spend: it is an
estimate from Pi's model catalog, and absent pricing must remain distinct from
an explicitly free model.

The usage view (bar-chart button in the sidebar's views dock; a main-pane takeover,
see the takeover section) has Usage, Prompt cache timings, and Limits subtabs.
Only the active pane renders; limit responses never rebuild the spend chart.
Usage aggregates the compact summaries stored in the session index by day,
model, workspace, and session. Bot mirrors (harness `bot`) count toward totals,
models and the daily series but leave the workspace and session groups for
`groups.bots` (at most 50 rows, each with per-model rows). The Bots subtotal,
share and model split come from `botTotals`, summed before that cap and merged
across hosts from each host's own `botTotals`, never from listed rows. A server
without these keeps its bots among sessions: the list stays "Sessions" and the
Bots subtotal is marked partial unless every answering host separates bots.
A usage row resolves a stopped session from its own host's history (`loadHost(host, true)`, not every peer) before leaving Usage. Finite date ranges
exclude timestamp-less `unknown` buckets; all-time totals include them. Do
not replace this with a synchronous walk/reparse of the full JSONL corpus.
The `/api/usage-summary` `daily` series spans the requested range ('all' from
the earliest dated day, capped at a year) and each day carries a per-model
breakdown; the client stacks the chart by the range's top five models
(validated `--chart-N` theme tokens in style.css — series color only ever
comes from those slots, the folded tail wears `--chart-other`), folds series
longer than 90 days into weeks (`aggregateUsageWeekly`), and opens a
day-detail panel from a bar click without another request. The KPI row is
fixed headline windows; the range presets scope everything below them. The
Cost/Tokens toggle is the whole view's metric — it re-ranks the breakdowns
server-side (`sort=`, groups are truncated to the top 20 there) *and* drives
what the chart, tooltip, and day detail plot; don't regress it to a
list-only sort.
Every cost surface also pivots into the four attribution buckets (`costs`
subtotals: read = uncached input, cached read, output, cache write —
`USAGE_COST_BUCKETS` in app.js, semantic `--cost-*` palette slots beside
`--chart-N`): a Spend-by-bucket section under the totals, a Models/Cost
buckets stack toggle on the cost chart (client-side re-pivot of the same
payload, device-local `pi-dish-usage-stack`), per-bucket cells in the day
detail, and breakdown tooltips on KPI tiles and group rows. KPI tiles read
`headlineCostsByBucket`, the per-component twin of `headlineCosts` —
`mergeUsageSummaries` must keep summing it per component. Older entries and
mixed-version hosts can carry a known total without component costs; every
bucket visualization includes that positive remainder as muted
**Unattributed** spend rather than drawing a bar/share that does not add up.
Model rows are a multi-select filter (`models=` refs on the
same endpoint): totals, daily series, and the workspace/session groups are
rebuilt server-side from the per-session `usage.models` day buckets (the
truncated groups can't be filtered client-side), while `groups.models`
stays unfiltered as the facet list and the KPI headlines stay global. The
filter set is client memory only (`usageModelFilter`), deliberately not
persisted. Totals, breakdown rows, and the day detail also split tokens
in/out and show the cached share (`usageTokensDetail` in app.js) — the rate's
denominator is the whole prompt side, matching `formatCacheStat` in the
stats modal; keep the two consistent.

The Cache lifetimes section in Prompt cache timings (`src/browser/cache-lifetimes.ts`,
`GET /api/cache-lifetimes`, capability `cacheLifetimes`) explains the learned
provider cache TTLs (`src/core/cache-lifetime.ts`): per identity the served
policy with the same precedence as `applyLearnedCacheExpiry`, the fit, each
activation gate and the window's probes. Rows lead with the first failing
gate, because "why isn't it learned" is the question the view exists for. It
is per host, never merged (each host learns from its own sessions), with a
host picker when several answer. The curve SVG stretches to its column, so it
holds only non-scaling strokes; its labels are percentage-positioned HTML.
The window is stratified by idle-gap bucket (never by outcome, which would
bias P(hit | gap)); a plain FIFO filled with tool-loop chatter and evicted
every miss. Cache activity with no built-in window keeps an internal
`'unknown'` expiry anchor that only the learner overlay may serve.

The Limits subtab shows provider-account quota (5h/7d windows, percent used,
reset countdowns) and unexpired usage-limit reset credits with their expiry,
not spend. Prompt cache timings uses the summary's token
shares and overall response duration; no separate cache lookup latency is
recorded. Quota reporting deliberately reuses the harness's own reporter
instead of reimplementing provider quota APIs: `GET /api/usage-limits` runs
the descriptor's `argv.usage` command (OMP's `omp usage --json --redact`,
which reads OMP's auth store and queries providers directly — no running
session needed) through the same `runHarnessJsonCommand` shell-out as
`config get`/`agents unpack`, whitelists fields server-side (even `--redact`
output carries partial account ids; emails never reach the wire; reset
credits keep only available grants' title, expiry and remaining count), and
degrades per harness to an `error` entry. Harnesses without a `usage` argv
(Pi, Prime) contribute nothing; the host advertises the feature as the
`usageLimits` capability only when such a harness is installed, and the
client fans the route out per capable host (`loadUsageLimits`) on open and
the Refresh button only — never on range/sort/filter changes or the summary
indexing poll, since each answer costs a CLI run and refetching blanked the
tab every poll. A reload keeps the previous rows and swaps each host's rows
as it answers. Hosts in a fleet often hold the *same*
provider accounts, so per-host rendering would duplicate every window:
`mergeUsageLimits` (helpers.js) groups reports by provider and limits by
label+window, collapsing rows that agree within a tolerance (2 points of
usedFraction, 15 minutes of resetsAt, same planType — fetch times and
rolling windows shift values slightly, so exact equality would split every
row) into one unqualified row, while rows that genuinely differ stay
separate and carry their host label(s). Reset credits dedupe by title+expiry
under the same host-label rule. `usageLimitsHtml` renders that merged
view; the Limits subtab shows an empty state when no host answers with reports.

Plan-limit estimates (`src/core/plan-limits.ts`) are fitted on the hub per
(account, provider, limitId). `POST /api/plan-limits/reset {accountGroup,
account?, limitId?}` (hub only, capability `planLimitsReset`; `X-Pi-Dish-Client: 1`
plus the same-origin JSON mutation guard) records a marker in
`~/.pi/dish/plan-limits-resets.json` instead of deleting samples:
`calibrateLimit`'s `since` skips every interval whose anchor predates it, while
epoch tracking and the current bar still use all samples. Callers of
`computePlanLimits` must pass `resets: getPlanLimitResets()`.
Fast mode is tier-aware: each assistant turn's tier comes from OMP's served
`message.serviceTier` (`priority` = Fast, `ultrafast`), else the
`service_tier_change` continuity, else normal (`assistantPlanTier`). Slots keep
standard-rate `cost` and record the Fast/Ultrafast parts as `fastCost`/
`ultrafastCost`; the fit, attribution and session estimates use
quota-equivalent $ (`quotaSpend`), scaling those parts by `SPEED_MULTIPLIERS`
(Codex "Included usage" speed multipliers). The learned `usdPerPercent` is
therefore the normal-mode $/% whatever the Fast mix; `fastUsdPerPercent` is the
window's Fast $/%. An interval with Fast spend on a model missing from the table
is left out of the fit, as is one holding `unpricedCalls`: turns with no known
or a zero standard price, and Fast/Ultrafast turns priced only by the harness's
reported cost (already multiplied). Codex models OMP prices at $0 fall back to
`CODEX_STANDARD_RATE_CARD` (harness-pricing.ts, part of `pricingRevision`, so
the index reprices). The session stats `planModelSpends` cost fields are
quota-equivalent $, which older cached pages apply rates to unchanged. The breakdown
shows **Observed spend** while learning and **Estimated quota** once calibrated.
**Relearn {account:provider} estimates** (provider alone for the default account)
and its **Reset estimates** confirmation appear only when the answering hub
advertises the capability; a 404 still renders as a clear error.

Server-side session dispatch: `getLiveSession(id)` in `src/core/session-ownership.ts` is the one
place bridge-vs-RPC resolution lives (bridge registry entry → connected
BridgeSession, else alive RPCSession, else null). Don't re-roll the
`getRegisteredSession ? getBridgeSession : getRPCSession` dance in routes;
branch on `instanceof BridgeSession` only for genuinely backend-specific
calls (setModel arg shapes, runCommand vs the RPC slash emulation).

Remote `/reload` (`reloadBridgeSession` in `src/core/session-slash-handlers.ts`): the bridge triggers it
via the captured AgentSession's `prompt("/dish-reload")`, **deferred a
macrotask** — fired in the same tick, the reload's socket teardown outruns
the run_command response frame. The server keeps two escape hatches: a
"socket closed" rejection on `/reload` specifically is treated as success
(old bridges lose the race; the reload ran), and any other bridge failure
falls back to `tmux send-keys '/reload'` into the pane `locatePiPane()`
finds (bridge $TMUX stamp → spawn placement → pid-ancestry walk — same
order as `resolveRuntime`, stamps verified with `paneExists` first). The
send-keys path is deliberate even though it appends to any draft sitting in
the TUI composer: it is the only route that can upgrade a session running an
*out-of-date* Pi bridge from the UI, and it is OMP's normal remote reload path
because OMP's public `sendUserMessage()` bypasses command dispatch. For OMP,
the web-facing `/reload` maps to the bridge's `/dish-reload` pane command, where
OMP supplies the command context required by `ctx.reload()`. OMP keeps
advertising bridge capability `reload: false`; `/api/commands` derives support
from whether `locatePiPane()` can reach its TUI. The same reachable-pane rule
gates OMP's curated pane-typed host commands (`hostBuiltins` in
lib/harnesses.js — /shake, /retry, /fresh, /clear, /advisor, /prewalk, /fast,
/extended-context, /vision, /computer, /loop, /goal, /guided-goal, each
verified non-interactive in a real OMP TUI before listing). Their arg model
lives in the descriptor and is validated in `parseHostBuiltin`: `allowedArgs`
exact-matches a curated set, `freeArgs` takes arbitrary single-line text,
`requireArgs` rejects the bare form, and `blockedArgs` rejects the sub-forms
that open a TUI overlay (a bare string blocks the sub-command and everything
under it, `{ arg, exact: true }` only its argument-less spelling — `/goal set
<text>` completes in place where bare `/goal set` opens an editor). Control
characters are refused everywhere, and `/api/commands` serves only
name/description/args, never those rules. Other alternate wrappers do not get
this fallback. OMP 17.3's `ctx.reload()` reloads session/runtime state
and emits a same-id `session_switch`; unlike Pi reload, it does not re-import
explicit `--extension` modules, so updating the OMP bridge itself still needs
a process restart. The Pi integration test's reload canary asserts a marker
extension really re-evaluates — keep it last in the file, because it churns
the bridge socket.

Remote `/login` (`extensions/pi-dish-bridge/login.ts`): the bridge runs the
host's own provider sign-in, so credentials and the provider's loopback
callback server stay with the harness. Two adapters implement it. `piLogin` (`pi-login.ts`)
drives Pi's private `ctx.modelRegistry.runtime`, using `getProviders`,
`login(id, "oauth"|"api_key", {prompt, notify})` and `refresh`. `ompLogin`
(`extensions/pi-dish-bridge-omp/login.ts`) drives
`modelRegistry.authStorage.oauth.login` with provider lists from
`@oh-my-pi/pi-ai`. OMP only resolves that package for a literal specifier
inside the extension's own tree. The launch wrapper materialized under
`~/.pi/dish/launch-wrappers/` therefore imports it itself
(`HarnessDescriptor.wrapperHostModules`, in `createHarnessBridge` argument
order) and passes the module to `createHarnessBridge`. The same list carries
OMP's `ExtensionUiController`, whose `showCollabAwareSelector` the wrapper patches
(`extensions/pi-dish-bridge-omp/host-dialogs.ts`) so `cfg://` approvals and
issue-report consent reach the web, and OMP's html-form parser, which turns
the `ask` tool's `ui.formDialog(html)` into a structured `form` request the
browser renders natively (`src/browser/extension-form.ts`). Those prompts and `ui.approve` tool
approvals set the registry's `askPending`. OMP 19.4+ hands each extension
`Object.create(sharedUI)` while tools read the shared UI, so the bridge wraps
each UI method on the object that owns it (`uiMethodOwner` in
`extensions/pi-dish-bridge/core.ts`), never on the extension's view. The bridge advertises capability `login` only when its
adapter finds that host surface (`available(ctx)`). The `/command` route
returns 409 otherwise. Each step is an extension-UI request with
`method: "auth"`. Every step gets a **new** dialog id and keeps one `loginId`.
The bridge emits the new step first and then resolves the previous step with
`superseded`. As a result, the server's `removeExtensionUIDialog` after a
`ui-response` never deletes the step that replaced it. The browser card
replaces itself in place by `loginId`. `replayDialogs` replays pending `auth`
steps even when no turn is running, because a sign-in happens between turns.
OMP always receives `onManualCodeInput`, so pasting the redirect address
works for every callback flow. When the loopback callback answers first, the
host aborts the paste prompt and the card shows "Sign-in received —
finishing…". Login toasts go straight to pi-dish clients. Notifications
through OMP's stored command context never arrive. `test/bridge-login.test.ts`
covers both adapters against `test/fixtures/fake-login-host.ts`. That fixture
requires Bun; without Bun the test is skipped.

Close + runtime location: `POST /api/sessions/:id/close` shuts a live
session's pi down — RPC children via `RPCSession.kill()`, anything
bridge-registered via SIGTERM to the registry pid. Both pi modes treat
SIGTERM as a graceful shutdown that runs extension cleanup (the bridge
unlinks its own registry entry/socket; in tmux only pi dies, the
window/shell survives), so this safely closes TUIs pi-dish didn't spawn. The
route responds only after the process exits and then invalidates the
registry memo (`invalidateRegistryCache`) — the client re-fetches the list
immediately and must not see the dead session as live. No SIGKILL
escalation: a hung pi is for the user to inspect. The bridge stamps
`$TMUX`/`$TMUX_PANE` as `tmux: { socket, pane }` on its registry entry;
`describeRuntime()` (`src/core/session-ownership.ts`) turns that — or the tmux-spawn placement,
or failing both a pid-ancestry scan of every pane on the tmpdir's servers
(`findPaneByPid` in lib/tmux.js; covers stamp-less entries from older
bridges) — into the `runtime` field on `GET /stats` (kind rpc | tmux |
terminal; RPC is checked first because RPC children also load the bridge
and inherit the server's own `$TMUX`). Tests that assert runtime kinds pin
`TMUX_TMPDIR` to an empty temp dir, or the tmux session enclosing
`npm test` gets found by the pid walk. UI: the stats modal's "Running in" row
(`formatRuntime` in helpers.js) and its Close-session section, plus the
row-level ✕ on live sidebar rows — both funnel post-close handling through
`finishSessionClose` (list re-fetch + re-select flips the view to inactive).

Prime uses `closeMode: owned-agent`: `src/core/prime-daemon.ts` (generated as
`lib/prime-daemon.js`) is pi-dish's client of Prime 0.10's resident daemon
(`prime-agent.daemon` protocol 7, LF JSON over a Unix socket). Close re-reads
the supervisor `list` roster, requires the spawn record's agent id, worker
instance id and session file to match the live root, calls the daemon `kill`
for that agent, then waits until the roster drops it. Only the unchanged
client pane is removed afterwards — never the pane's descendant tree, which
may include the shared daemon. The original client may already be gone; a
replaced pane still fails closed. Manual roots remain uncloseable. A sent stop
retains recovery's closed intent even if acknowledgement or pane cleanup
fails, with no automatic retry or signal escalation. The UI keeps
`client-only` detach labels for older hosts.

`POST /api/sessions/:id/restart` is narrower than close because it replaces a
runtime placement, not just the proved agent process. RPC children restart as
RPC children against the same JSONL. A tmux agent is restartable only when its
spawn token, bridge claim, pane-root birth identity, and ancestry prove
pi-dish owns that exact pane; `respawnPane()` then launches the descriptor's
fresh resume argv/env in the same pane, preserving the tmux server, session,
window, and pane while issuing new launch authority. Externally launched Pi
sessions remain closeable but never advertise `capabilities.restart`. Prime
uses its daemon spawn record instead of ancestry: restart stops the owned
agent through the checked operation coordinator while retaining the client
pane, then relaunches `--resume <file>` in that pane and identifies the
replacement by the roster root whose session file matches. It never starts a
second writer while the old transcript is still listed. An indeterminate stop
launches nothing; failed registration leaves the pane inspectable and
quarantines resume in the running server even if that pane exits, since the
daemon agent is detached. A missing client is Close-only.
Prime stays excluded from bulk Bounce's idle-safety path. The stats-modal Restart
button keys off explicit `restart: true` so mixed-version fleet hosts do not
show an unsupported control.

## Session recovery (lib/session-recovery.js, lib/recovery-runner.js)

The implementations are authored in `src/core/session-recovery.ts` and
`src/core/recovery-runner.ts`; the named `lib/` files are generated runtime output.
`createRecoveryRuntime` implements restore/process-proof persistence and prompt
delivery using the checked coordinator, then composes the runner's report/flight
algorithm. Server composition supplies settings observations, not safety callbacks.

Host setting `recoveryMode` is `off` (default), `restore`, or `continue`.
Recovery runs on server startup, independently of a browser or any prescribed
boot service. The bridge writes lifecycle observations even while the server
is absent; bridge-less RPC children are observed by their parent server.
`~/.pi/dish/recovery/{observations,controls}/` separates bridge-owned evidence
from server-owned exclusions, close intent and recovery attempts. Both use
hashed session identities and private, fsync + rename + directory-fsync writes.
The live registry remains disposable and must never become the recovery store.

`createSessionObserver` checkpoints saved transcript bytes, not streaming
deltas. Pi's `message_end` extension callback precedes its JSONL append, so
defer the checkpoint; `turn_end` is not whole-run completion. Pi uses
`agent_settled`; uncertain completion/compaction stays uncertain. Initialization
preserves previous observations until meaningful lifecycle activity occurs.
Generic shutdown cannot distinguish quit, reload and OS shutdown: report it as
needs-review. Explicit API close persists closed intent before signalling;
restart uses the proved close operation without retiring that intent.

`SessionOperations.resumeSessionById` is the shared guarded path for API,
routines and recovery. Its distinct restart, close and canonical-file resume
flights preserve the documented arrival-order rules; they are not one mutex.
Fresh live identity beats a saved PID; boot IDs scope historical process
authority. Recovery never falls back to HOME when the original cwd is missing,
never launches parent-owned subagents, and persists launch/delivery intent
before acting. Ambiguous delivery is never automatically repeated. A verified
idle session can restore across repeated losses without sending any prompt.
Routine reconciliation runs after recovery and preserves the invocation rather
than spawning a second run or treating restored-idle work as completed.
One-shot auto-close timers (`scheduleClose`) never arm on session exit/disconnect,
verify the live session instance is unchanged and not mid-recovery before closing,
and expose `isPendingClose` so tmux server-loss recovery does not resurrect a
finished one-shot session.

`watchTmuxServer` watches pi-dish's own headless `pi-dish` socket (periodic
`inspectServer` poll via `PI_DISH_TMUX_WATCH_MS`, default 10 s, plus on-demand
`onHeadlessNoServer`/`onHeadlessSpawn` hooks). The headless server sets
`exit-empty off` (at cold start, and via `-N` on already-running servers only
after verifying at least one live pi-dish placement, retrying if the write
fails), so a single session exiting keeps the same server PID and never triggers
server loss. Each live agent/bot snapshot requires a non-dead pane matching the
spawn placement's `paneProcess` birth identity and process ancestry; empty/dead
panes and exited sessions are excluded. When the watched server process dies or
is replaced by a different server identity, `onLossDetected` immediately marks
every affected agent route restore-only (blocking any overlapping `start()`
continuation prompt), and after waiting for hung-up pane processes to exit,
`handleTmuxServerLoss` marks affected agent sessions lost (`markLost`: `pending`
for idle sessions, `needs-review` via `continuationSafety()` for interrupted
running turns or ambiguous deliveries — never auto-relaunching agent sessions).
For active, non-closed bot relays that were running in the lost server (never
retired bots), it checks the durable exponential-backoff/window limiter in
`~/.pi/dish/tmux-recovery-state.json` (fail-closed on corruption, persisted
before launching), recreates the server through `ensureHeadlessServer`
(`-f /dev/null`, `-N` when running, systemd scope), and restarts those relays
bound to the replacement server's `ProcessIdentity` (`-N`, no server creation,
no cross-server pane kills). While persisted backoff is active, automatic starts
of offline bot relays (startup `startBots`, wake/delivery, and loss recovery)
and offline startup recovery are skipped, while healthy running relays/sessions
are left untouched.

The Fleet view exposes host-scoped controls and a separate `.main.recovery-open`
report takeover. `src/browser/recovery.ts` owns preference/report requests, selected endpoint
snapshots and view listeners, including fleet proxies and browser-added peers.
Fleet close unmounts its preferences; report close/refresh retires
its row actions. Captured mutations cannot write a newer view.
`identifyHosts` must fetch capabilities even for a saved direct host with a
known id: the browser persists identity but not its descriptor. Opening
the Fleet view refreshes the fleet; `refreshRecoveryHosts` updates only the pickers
and unavailable-host guidance, not unsaved mode edits. `/api/recovery`
reports outcomes and truncation (omitting PIN-locked private rows);
`PUT /api/sessions/:id/recovery` sets exclusion, and `/api/recovery/retry`
(`{ id }` or `{ all: true }`: failed rows plus pending tmux-lost routes,
sequentially, skipping needs-review/ambiguous rows and omitting PIN-locked
private sessions; single `{ id }` returns 404 when locked) explicitly restores
idle, never replays an uncertain prompt. Continuation is
best effort, not exactly-once side effects; changed/unverifiable transcripts
and unresolved tool results require review. Assistant content arrays containing
non-object blocks are unverifiable: restore the session for inspection without
sending an automatic continuation prompt. See README for operational limits.

### Memory-pressure hibernation (src/core/session-hibernation.ts)

A server-owned sampler (60 s, unref'd) reads `/proc/meminfo`; pressure is
`MemAvailable` below 10% of RAM or swap use above 75%. Each pressured sample
stops at most one live Pi/OMP/agy session, oldest activity first, then the next
sample measures again. Cheap row filters (2 h idle, cold prompt cache, no
turn/ask/compaction, no open SSE stream) precede deep checks: the agent's
`/proc` tree (supervised services under an OMP launch broker block; eval
kernels block only when the transcript's backwards-bounded scan finds `eval`
within 8 h), tmux `session_attached`/`session_group_attached` (unreadable means
watched), then the shared bounce inspection. The stop is
`createSessionLifecycleActions(...).execute(..., 'hibernate')`:
`SessionOperations.hibernateSession` runs `performSessionClose` with the bounce
final guard and never writes recovery close intent; owned-pane and logical
closes take `beforeAction` like the RPC path. Prime is never a candidate.
Records live in `~/.pi/dish/hibernation.json`, written only after a confirmed
stop, stamped onto `previous` rows of `/api/sessions` as `hibernation`, and
forgotten on wake, explicit resume/close, a restored recovery retry, or when the
sampler sees the session live again. `/prompt` and `/follow-up` (not steer, not
held messages) wake through `liveOrWake`; the message hold's delivery port
wakes too. Wake is single-flight per session and a failed resume forgets the
record, leaving an ordinary inactive session. Startup recovery reports
hibernated sessions as pending; explicit retry still restores. Host setting
`hibernation` is `pressure` (default) or `off`.

## Antigravity ACP transport (src/core/acp-session.ts, src/core/acp-transcript.ts, src/core/agy-relay.ts)

`agy` sessions are tmux-launched bridge sessions: the descriptor's
`launchCommand` starts `lib/agy-relay.js` in the session's pane, and the relay
owns one `agy acp --dangerously-skip-permissions` stdio child (a JSON-RPC ACP
v1 client), writes the mirror/sidecar, binds its registry claim and socket, and
serves pi-dish's bridge protocol. The server never spawns `agy acp` itself, so
`LiveSession` has no ACP member and there is no `'acp'` catalog/source kind.
The design and real frames are in `TASKS/antigravity-acp.md` and
`docs/agy-acp-capture/`. Invariants:

- **Turn ownership:** a prompt sent during a turn is a steer, and it hands the
  turn to the newest prompt. `agy` then answers the earlier prompt with a
  no-usage `end_turn`, which is ignored. Only the newest prompt's response
  ends the turn — unless non-daemon tool calls (e.g. a backgrounded
  `run_command`) are still open when `end_turn` arrives, in which case the
  interim assistant message closes and the turn stays active (and its running
  tool card stays live, replayed to reconnecting bridge clients) until active
  tools complete and autonomous frames go quiet. Quiet ends an autonomous
  turn after 15 s only when agy's latest output was prose; after thinking or
  a tool result it waits 5 min (`PI_DISH_AGY_UNFINISHED_IDLE_MS`), because
  agy streams nothing while writing a step's tool arguments, and later frames
  stay in the same turn. Usage from an `end_turn` with no open segment moves
  to the turn's next assistant message instead of an empty shell. Daemon tool calls
  (`IsDaemon: true`) do not hold a turn open. `prompt()` resolves once the
  request is written; completion is tracked through events.
  `max_tokens`/`max_turn_requests` map to `stopReason: 'length'`; any
  non-`end_turn` ACP reason is kept as `rawStopReason`.
- **Assistant segments:** ACP interleaves text and tool calls, so the open
  assistant message closes at each `tool_call`. The mirror therefore writes
  every assistant `toolCall` before its `toolResult`.
- **Mirror before events:** the Pi-format mirror
  (`~/.pi/dish/agy/sessions/<id>.jsonl`) is appended synchronously before
  the matching `message_end`/`turn_end` is emitted, because the browser
  re-reads JSONL on `turn_end`. `<id>.acp.jsonl` records the raw frames in
  both directions. It is never discovered as a session
  (`auxiliaryJsonlSuffixes`) and is deleted with the transcript.
- **Tool names:** `agy` tools are normalised to pi-dish names
  (`run_command`→`bash`, `read_file`→`read`, `edit_file`→`edit`,
  `write_file`→`write`) so the existing cards render.
- **Questions:** `elicitation/create` becomes an `ask` dialog;
  `session/request_permission` becomes a `select` dialog.
- **Models & quota:** `agy` is `modelCatalog: 'command'` with
  `modelsFormat: 'agy-list'`: `agy models` prints tab-separated
  `<id>\t<label>` rows, and `parseAgyModelList`
  (`src/core/harness-feature-commands.ts`) groups `<base>-<level>` variants
  into one ACP base model (`provider: google-antigravity`, `thinking` = that
  ladder), keeps suffix-free ids as single entries, and drops Claude/GPT rows.
  `/api/models?harness=agy` feeds the new-session picker, and
  `POST /api/sessions/new` validates model and thinking against it (clear
  400s). `AGY_THINKING_LEVEL_NAMES` (low…xhigh) is only the union gate; a
  selected model without level rows (the `gemini-pro-orchestrator*`
  "Orchestrator (…)" models) shows no levels in the picker.
  `AcpSession.setThinkingLevel` still rejects a level the model's live
  `thought_level` options don't offer, but a launch level (`--thinking`) maps
  to the nearest offered one (`nearestThinkingLevel`), or the model's default
  when it offers none, with an `agy-thinking` status notice instead of failing
  the relay start; an explicit level or model change clears it. agy resumes
  every conversation on its own default model, so `_applyResumeSelection` puts
  back the last model and level the mirror records as chosen
  (`readAcpMirrorChoice`) before the relay binds its socket. Values agy only
  reported (launch defaults, imports) are written `chosen: false` and never
  restored; `/restart` passes the running model as `--observed-model`, used only
  without a recorded choice. All settings share one limit inside the 30 s
  registration timeout, live state shows only what agy reported, and the final
  report is compared once everything is sent: a refused or unconfirmed model leaves a
  visible `model-warning` transcript note naming the wanted and actual models,
  and the recorded choice stands. `/api/usage-limits` runs
  `agy -p /usage --output-format json` (zero-turn CLI builtin) and pairs its
  Gemini buckets with the tier name saved in `~/.pi/dish/agy/tier.json` on ACP
  session open. Both commands strip ambient `GEMINI_API_KEY`/`GOOGLE_*`.
- **Import and staleness:** `src/core/agy-import.ts` runs one short-lived
  `agy acp` per batch, calls `session/list`, and replays every conversation
  with no mirror, or with a newer `updatedAt` than the mirror's tail, through
  `session/load` into a fresh mirror. Conversations live in a relay are
  skipped. The previous mirror and sidecar become `<id>.jsonl.<stamp>.bak` and
  `<id>.acp.jsonl.<stamp>.bak`, and a failed replay restores them. Imported
  headers carry `agy.imported:{at,source:'session/load'}` and are lossy.
  Replay rules: `user_message_chunk` starts a user message; a completed or
  failed `tool_call` is start plus end; the load response flushes. Runs about
  15 s after start, every 15 min (`agyImportIntervalMinutes` or
  `PI_DISH_AGY_IMPORT_INTERVAL_MS`; `0` disables), and on
  `POST /api/harnesses/agy/import`. `resumeAcpSession` re-imports instead of
  `session/resume` when `agy` is more than 5 s newer than the mirror.
- **Never:** read `agy`'s tokens, send `_meta.antigravity.systemPrompt`, or
  report a `clientInfo` other than `pi-dish`.
- **Version notice (`src/core/harness-versions.ts`):** a version is verified
  when it is in `STATIC_VERIFIED_VERSIONS` or this host has seen a logical turn
  whose prompt was answered `end_turn` finish on its own (an abort or error
  after an interim `end_turn` does not count). It is recorded in the 0600
  `~/.pi/dish/harness-versions/observed.json` (0700 directory) under an O_EXCL
  `.lock` (about 2 s wait, a lock older than 10 s is broken, a timeout skips
  the record); a fleet smoke test can add one with
  `node scripts/harness-version.js verify agy <version>`.
  Otherwise the session sends an extension UI `setStatus` under key
  `harness-version`, cleared by that first normal turn. Browsers show it as a
  ⚠ on the header's harness chip (tooltip; a tap toasts it), never in the
  status strip, and treat relays' older `agy-version` key the same; older
  browsers show it as an ordinary status line. It is cosmetic: handshake
  checks still fail a launch whose protocol does not match.
- **Relay ownership:** the claim's `pid`/`startTime` are the relay's (the pane
  process), never the agy child, so close/restart ancestry proofs match the
  pane. The relay refreshes the claim at turn/message boundaries and unlinks
  both claim and socket on SIGTERM/SIGHUP/SIGINT or agy exit. `get_state`
  includes `lifecycle` because bulk operations refuse bridges without it.
- **Bridge protocol:** hello per connection repeats the immutable claim fields
  (`protocolVersion`, `wrapper`, ids, `sessionFile`, `socketPath`, pid,
  `startTime`, `capabilities`, `spawnToken`) plus live state; responses are
  `{type:'response', id, command, success}`; AcpSession events fan out as
  `{type:'event'}` to every socket, with extension UI widgets/dialogs replayed
  to each new connection and `extension_ui_resolved` emitted on answer.
- **Capabilities:** the relay advertises exactly `AGY_ACP_CAPABILITIES` in its
  claim and `sessionCapabilities` trusts the claim like any bridge. No
  follow-up queue, compaction control, rename, tree or export; restart and
  resume work through the pane.
- **Hibernation and recovery:** `agy` is in `HIBERNATION_HARNESSES` and
  `PROMPT_RECOVERY_HARNESSES`. The relay writes the same recovery observations
  as the Pi/OMP bridge extensions (activity, run id, relay process identity,
  mirror checkpoint, shutdown). On shutdown it retires claim and socket,
  closes `AcpSession` (flushing an open segment to the mirror), and then
  checkpoints. Stream `error` listeners and a 5 s hard-exit deadline keep a
  relay from outliving its pane: a killed pane once raised an async `EPIPE`
  that looped through logging at 100% CPU.
- **Brain tasks, subagents, and swarms (`src/core/agy-brain.ts`,
  `src/core/agy-session-handlers.ts`, `src/browser/subagents-view.ts`):**
  read-only inspection of Antigravity's
  documented `~/.gemini/antigravity-cli/brain/<id>/.system_generated/` files
  (never touching tokens or SQLite `conversations/*.db`; lstat regular
  non-symlink checks throughout, overridable via `PI_DISH_AGY_BRAIN_DIR`).
  `agy` sets `brainSubagents: true`: `subagents/<childId>.json` and brain
  `logs/transcript.jsonl` (`profileId: 'agy-brain-v1'`, `resume: false`) join
  `/api/sessions/:id/lineage` and the Subagents takeover, with live working
  state inferred from the tail step. `AcpSession` enriches empty
  non-filesystem tool completions from brain step output, polls running
  `tasks/task-<N>.log` tails onto live `bash` cards, tracks `plan` entries
  (clearing the widget on empty updates), and `agy-relay.ts` reports
  `backgroundWork` while brain subagents or non-daemon tasks are running so
  hibernation does not interrupt an active swarm. `schedule` timers/crons are
  non-blocking past `end_turn` (and terminal `cancelled`/`aborted`/`error`
  updates plus brain completion/cancellation/server-restart notices reconcile
  stale background tools) so idle or restarted sessions do not appear stuck
  working. `GET /api/sessions/:id/tasks`,
  `/tasks/:taskId/log`, `/swarm` (`?since=`, coordinator or worker route), and
  `/artifacts` extend the existing `#subagentsView` takeover for `agy` sessions
  only (leaving non-`agy` sessions untouched) with interactive Swarm board /
  overview / start-swarm / `Add worker` / member model switch / ping / kill /
  coordinator stop / narrator feedback and background task kill / stdin / log
  controls — keeping `brain/` strictly read-only and routing mutations through
  coordinator `prompt`/`steer` or direct ACP `abort`/`set_model`.
- **Brain artifacts, `#fileView`, HTML export/share, `/btw`, media, & ask:**
  Top-level user-facing brain `.md`/`.html`/image artifacts + optional
  `*.metadata.json` sidecars surface in `#artifactsModal` and open in
  `#fileView` (with `extraRoots` realpath containment rejecting `.system_generated/`
  and symlink escapes, local markdown `<img>` rewriting, `file://` URI linkifying,
  Anchored Comments, and a `Proceed` button when `RequestFeedback: true`).
  `install.sh` symlinks `skills/pi-dish-*` into `AGY_AGENT_DIR`
  (`~/.gemini/antigravity-cli/skills`). HTML export and `/share` links work for
  both root `agy-v1` mirrors and `agy-brain-v1` subagent transcripts (projected
  to a temp Pi-v3 file during export). `/btw` Side Chat (`sideChat: true`) runs
  on a concurrent sibling ACP `session/new` inside the same `agy acp` process
  and records its ID in `~/.pi/dish/agy/side-chats.json` so `agy-import.ts`
  never imports it. Inbound ACP `image`, image `resource`, and contained
  `resource_link`/`read_file` images persist and render in both tool results and
  assistant messages, and `askFromElicitation` supports multi-select
  `type: 'array'` questions (`items.anyOf`/`oneOf`/`enum`).
- **Cache warmth:** Gemini (`google-antigravity`/`google*` `gemini-*`) carries a
  built-in `~5m` `estimate` retention and refreshes on implicit-cache turns
  (`input >= 1024`, including `cacheRead: 0`) and mid-turn `toolUse` steps.
  `session-index.ts` mines `cache-lifetime.ts` from per-step brain
  `PLANNER_RESPONSE` entries (`readAgyBrainCacheProbeEntries`) when available
  so multi-step turns do not mask step-1 cold misses, and `cache-lifetime.ts`
  records implicit-cache cold misses while skipping sharp compaction drops.
- **API-equivalent usage pricing:** `agy` is a priced harness in
  `src/core/harness-pricing.ts` backed by a built-in public Gemini API rate
  card (`AGY_API_RATE_CARD`) plus optional user overrides in
  `~/.pi/dish/pricing/agy.json` (stat-revalidated). Brain transcript
  thinking-level suffixes (`-minimal`…`-max`) fall back to their base model's
  rate when no exact suffixed override exists, unknown zero-cost
  `google-antigravity` rows remain unpriced rather than `$0` free, and
  `pricingRevision('agy')` invalidates pre-existing `pr: 'native'` entries in
  `session-index.ts` so historical sessions backfill automatically.

## tmux spawning (lib/tmux.js)

`src/core/session-launch.ts` owns launch construction/registration and fallback;
`src/core/tmux.ts` owns the generated `lib/tmux.js` placement/process operations.

`POST /api/sessions/new` and `/resume` dispatch target-less ("headless")
spawns to a **hidden detached tmux session** when available — dedicated
socket `pi-dish` under the tmux tmpdir, with independent named sessions and
serialized name/placement selection so concurrent requests cannot race creation —
sessions survive server restarts (`npm run dev` hot reload included). A
`pi --mode rpc` child of the server (dies with it on stdin EOF — pi shuts
down when the pipe closes, so orphaning can't save it) is the fallback:
`PI_DISH_HEADLESS=rpc` forces it, `=tmux` forces the hidden-tmux path, unset
auto-detects (tmux present AND `~/.pi/agent/extensions/pi-dish-bridge`
exists — without the bridge, registration can never happen and every spawn
would eat the 30s timeout; one failed registration also flips the path off
until restart, falling back to RPC in the same request). On a hidden-spawn
timeout the pane is killed, not left open — nobody can see it. An explicit
`target: { type:'tmux', socket, tmuxSession }` (or `{ ..., newTmuxSession }`)
opens a real pi **TUI** as a window on one of the user's own tmux servers
instead; the pi-dish-bridge extension registers it and pi-dish drives it over
the normal BridgeSession path. `lib/tmux.js` wraps tmux via execFile (argv arrays, short timeouts, never
a shell string): `listServers()` scans sockets under `$TMUX_TMPDIR ||
/tmp/tmux-$UID/` (`:` field separator in `-F`, since tmux sanitizes a tab to
`_` and forbids `:` in session names), `spawnInTmux()` new-window/new-session
with `-P -F '#{pane_id}'`, plus `sendKeys`/`paneExists`. Pane environment never
goes into tmux argv (no `-e`): a tmux server keeps the argv of the client that
started it for its whole life, every argv is world-readable in
`/proc/<pid>/cmdline`, and `-e` would also leave the values in the session
environment for later sibling panes. `spawnInTmux`/`respawnPane` write the
variables to a one-shot 0600 file under `~/.pi/dish/pane-env/` (0700, never a
link) and the pane's `sh -c` bootstrap turns tracing off, opens the file on fd 3,
removes it with an absolute `rm` passed as an argument, then sources
`/dev/fd/3` and execs the command (same pid and birth time). Nothing sourced can
steer the cleanup. Shell-special names (`_`, `IFS`, `UID`, `BASH_ENV`, …) and
NUL bytes are refused before the write, and any abort before dispatch deletes
the file; stale `<32 hex>.sh` regular files are swept after an hour. Configured
commands fold `env` wrappers (bare or by path) and `KEY=VALUE` words into that
environment (`parseLaunchWords`); an `env` option is refused. Spawn
placements (`tmux-spawns.json`) and registry claims carry the token, so they are
written 0600 and tightened to 0600 when an older copy is loaded.

Correlation: the launch owner generates a token, passes `PI_DISH_SPAWN_TOKEN`
into the spawned Pi's env (through that pane env file), and the bridge stamps it as `spawnToken`
on its registry entry. The agy and bot relays take the token out of their own
environment at startup (`takeSpawnToken` in `src/core/relay-socket.ts`) and keep
it in memory for the claim, so their agy/model children, the tools those run
and the sessions CLI never inherit it. `spawnHarnessInTmux` in `src/core/session-launch.ts`
uses `harnessLaunchSpec` (Pi shares RPC's wrapper/alias env), then polls the
registry directly for an exact single registration and checks once at the
deadline. On an ordinary Pi timeout an explicit window stays inspectable;
hidden panes must be gone before RPC fallback. Alternate/conflicting claims and
detached Prime replacement uncertainty retain their stricter cleanup/refusal paths.
Until a bridge-lineage launch registers, its pane is held open on exit (pane
options: the fixed `remain-on-exit-format` first, so a user notice that prints
the command line never reaches the capture, then `remain-on-exit`; both unset
once it registers). A pane already dead before the hold lands is classified
without capturing its output. A command that dies first stops the wait: after
one final token scan (a surviving child that registered still wins) the launch
fails at once with its exit status (if tmux reaps the command within 2 s of
the pty closing) and the pane's last lines (stack frames
dropped). The dead pane is closed only if still dead (`if-shell -F '#{pane_dead}'`),
and there is never an RPC fallback: a wrapper's exit does not prove its child
stopped writing the transcript. The output tail goes to the client and routine
ledger; the error's `logSummary` (exit classification only) is what log sinks
print, via `logSafeErrorMessage`, `util.inspect`, and wrappers built with
`carryLogSummary`. This is how an OMP that cannot lock `~/.omp/agent/agent.db`
(another omp process holding a write transaction) surfaces as `database is
locked` rather than "did not register".

Wrapper-token harnesses (OMP) normally get a generated
`~/.pi/dish/launch-wrappers/<harness>-<nonce>.ts` (its own random name; the path
rides in the harness argv, the token only in the 0600 file) injected in place of the
descriptor's `wrapperEntrypoint`. Prime 0.10 loads no extensions: its managed
launch runs the TUI on `--daemon-socket <primeDaemonSocket()>` and ownership
comes from the daemon roster, with no wrapper token. For OMP, install.sh also
links the bridge into `~/.omp/agent/extensions/` where OMP's own extension
discovery loads it into **every** session (symlinked dirs are explicitly supported; the bridge's
host-package import must stay a *literal* specifier — OMP's loader only
rewrites literals to its bundled modules, and a variable specifier silently
killed the whole native projection once). When that link realpaths to this
repo's bridge, `discoveryBridgeInstalled` makes spawns strip the
`--extension` pair entirely — the token still correlates via the
`PI_DISH_SPAWN_TOKEN` env, which the bridge falls back to. The match is
strictly realpath-equal: a link into a different checkout keeps the wrapper
(the bridge's duplicate-load sentinel makes the resulting double-load safe,
so mixed states during a fleet rollout degrade gracefully).

`spawnInTmux` new-windows with `-d`: the user may be attached to the target
session, and a remote spawn must not switch their current window.
A `new-session` that finds no server on its socket starts that server through
`systemd-run --user --scope --collect --unit=pi-dish-tmux-<socket>-<pid>-<id>.scope`
(`tmuxServerScopeArgv`): tmux puts each pane in a scope `PartOf=` the server's
unit, and pi-dish itself runs in a pane of the default server, so an inherited
cgroup would stop every agent pane with `pi-dish.service`. `scripts/pi-dish-tmux.sh`
bootstraps the default server the same way. No user manager socket
(`$XDG_RUNTIME_DIR/systemd/private`), no `systemd-run`, a refused scope, or
`PI_DISH_TMUX_SCOPE=0` start tmux directly; the test environment sets the opt-out.
The `pi-dish` socket's server (`tmux.headlessTmuxSocket()`) starts with
`-f /dev/null` plus the `HEADLESS_SERVER_OPTIONS` chained before `new-session`
(history-limit, mouse, status, escape-time, default-terminal, RGB/extended
keys, focus-events; `-q` tolerates older tmux): a user tmux.conf with
tmux-resurrect/continuum restored the user's layout into it and replaced the
first agent pane. Servers on other sockets still read the user's config.
Only that cold `runTmuxStartingServer` path creates servers: commands for a
running server and the terminal viewer's grouped `new-session` use `tmux -N`
(tmux ≥ 3.2), so a server that died meanwhile is never replaced by one that
skipped the scope and options or read the user's config.
`isSocketAllowed()` rejects any socket not directly under the tmux tmpdir (the
same directory `listServers()` enumerates) — the server can be on 0.0.0.0, so
an arbitrary `-S` path from the LAN must not get through. Placements persist in
`~/.pi/dish/tmux-spawns.json` (`{ [sessionId]: { socket, paneId, createdAt } }`,
temp-file+rename, HOME per call like shares.js). After registration the server
records the placement and send-keys `/dish-prime` to prime the command context;
the `/branch` route's "no command context" handling adds a middle path between
RPC-prime and the 409: if the session has a live spawn pane, send-keys
`/dish-prime`, wait ~1.5s, retry. `pruneSpawns()` drops entries whose pane is
gone and session isn't registered (called opportunistically from `GET
/api/tmux/targets`). Client: the "Run in" control (in the new-session
takeover, hidden when tmux is unavailable) is a combobox like the cwd picker:
headless and a "new session…" per server stay pinned at the top, typing
fuzzy-filters the named tmux sessions below ("new session…" reveals a name
input); the choice persists in `localStorage['pi-dish-spawn-target']` and is
reused for resume when still valid.

## Agent peer-session control, session refs, agent docs

The optional `skills/pi-dish-sessions/` CLI gives Pi agents an ergonomic client
for the existing server controls: list/spawn/show/read/related, prompt/steer/
follow-up, interrupt, resume, and graceful close, plus transcript search. It
identifies the caller using the same registry/process-ancestry strategy as the
comments CLI and sends that identity only as advisory launch provenance. It
does not implement delegation policies, write JSONL, signal processes, or
require any particular subagent scheme. `POST /api/sessions/:id/follow-up` is
the stable semantic follow-up route.

**Spawn harness**: `POST /api/sessions/new` defaults `harness` to `pi` (the web
UI always selects one explicitly), so the CLI resolves it instead of relying on
that default: `--harness` if given, else the harness decoded from the caller's
own route id (`~sk1_` key → that harness, bare id → legacy Pi). An agent
spawning a peer gets its own harness — its tools and skills — rather than a Pi
session it did not ask for. The resolved id is validated against the target
host's `/api/harnesses` first, so an uninstalled or misspelled harness fails
naming the alternatives instead of inside a launch, and the spawn result echoes
`harness`.

**Session refs**: every CLI command taking a session id takes a ref — full id,
unique ≥4-char prefix, host-qualified `name/prefix` (fleet name → hostId
exact/≥8-prefix → label), or the machine-produced provenance form
`hostId:fullId` (exact-only by design: server prefix matching must not retarget
a stale recorded id). `GET /api/sessions/resolve?id=` backs them: exact → 200,
unique prefix → 200 (the verbatim `/api/sessions` list entry), ambiguous → 409
with ≤10 candidates, else 404; registered before the `/api/sessions/:id`
routes so the literal segment can't be captured, active entry wins an id
collision. The CLI goes capability-first (a host's `/api/hosts` entry must
advertise `resolve`; absent — including an unreadable fleet — means
client-side list+prefix fallback, which is what keeps refs working on older
fleet hosts), and only then treats a bodied error as the host's verdict.
`search --all-hosts` fans out per reachable `search`-capable host with
per-host timeouts and merges client-side on `searchScore` (scored-zero stays
above the unscored tail), naming unanswering hosts — the fleet's
client-is-the-aggregator invariant applies to the CLI too; never add a
server-side merged endpoint for it.

A ref may name any identifier the session has, not just its route id: the
encoded key, the harness-native id inside it, or that id's trailing uuid
(`sessionRefAliases` / `resolveSessionRefAmong` in helpers.js — one rule for
`/api/sessions/resolve`, `#ref` expansion, the CLI's local fallback and the
picker; stages are exact route id → exact alias → route-id prefix → alias
prefix, in that order, so every ref that resolved before still means the same
session). This exists because a non-Pi route id is `~sk1_` +
base64url(`[harnessId, nativeId]`): ~100 characters whose first ~30 are
identical for every session of that harness on the host, so the prefix half
of the grammar was dead there and the only usable ref was the whole key — a
key an agent retypes and mistypes, which still decodes, leaving the server
nothing to answer but "not found" (a real session lost a steer that way and
reported the control channel broken). `shortSessionRef` is the inverse: the
shortest handle that still resolves, normally the uuid tail's first 8
characters, and it is what `resolve` returns as `ref`, what `list`/`search`
print in column 1, and what the UI's copy-ref and `#` picker write. Clients
gate it on the owning host's `refAliases` capability (older hosts resolve
route-id prefixes only; the CLI notices a bodied 404 there and resolves the
alias against that host's own list instead, so short refs survive a
mixed-version fleet). The rule is authored once in `src/core/helper-refs.ts`.
`scripts/build-edges.ts` bundles that portable source into the standalone
`skills/lib/pi-dish-client.js`; installed CLIs still require no server modules
or repository layout. Consumer tests cover reference identity and installed-client
delivery, rather than maintaining parity between handwritten copies.

**`#ref` mentions**: a ref is only a string, and a model reading `8f3ab2c1` in
a prompt has no reason to treat it as a handle — the skill catalog describes
the CLI but never says "this token is a live session". So the composer's `#`
picker (fuzzy over the client's own session list, no fetch — the fleet is
aggregated client-side) inserts a ref, and `/prompt`, `/steer` and
`/follow-up` append one `<session-refs>` block naming what each token resolved
to and which verbs act on it (`lib/session-refs.js`; grammar, block format and
`splitSessionRefContext` in helpers.js, shared with the browser). The block is
*appended*, never substituted — the user's text keeps the short token — and
deliberately carries no transcript content: it hands over a handle, not a
summary. Rules that follow from that:
- Anything comparing a sent prompt to its echo must strip the block first
  (`consumePendingSelfEcho`, the queue strip, `editQueuedMessage` — which
  still cancels with the *raw* text, because that is pi's own queue key).
- A token that resolves to nothing is left alone, so `#include` stays prose.
  This is why unfleeted host parts are dropped rather than guessed at.
- Local refs resolve against this host's catalog through the same
  `resolveRefInCatalog` as `GET /api/sessions/resolve`. Peer sessions arrive
  as untrusted client `refs` hints (clamped by `sanitizeRefHint`, never
  allowed to shadow a local resolution) — the aggregator invariant again: the
  server must not fan out to peers on the send path.
- The picker writes the ref from the *target session's* point of view, not the
  client's: same host is a bare prefix, cross-host is `hostId:fullId` unless
  the target is this client's own host, whose fleet names it can speak.

**Agent docs**: the server ships its own agent-facing docs (`docs/agent/*.md`
→ `GET /api/agent-docs` list + `/api/agent-docs/:topic` as text/markdown) so a
mixed-version fleet reads the *running* host's docs, not a stale skill file;
the `^[a-z0-9-]{1,64}$` topic gate is also the traversal gate — nothing that
fails it is ever path-joined. Capabilities advertise `resolve` and `docs`.
SKILL.md stays a hot-path primer on purpose: depth lives in the CLI's
`--help`/`help <cmd>` (driven by the same command-spec table as parsing, so
they can't drift) and in the server docs via the `docs` command.

**Shared CLI core**: `skills/lib/pi-dish-client.js` holds the discovery/HTTP/
ref plumbing all three skill CLIs require via `../../lib/` — resolved through
the symlink's realpath, so skills must be installed by symlinking the skill
dirs from the repo (install.sh does; it links only dirs carrying a SKILL.md,
so `skills/lib` never lands in the registry as a bogus skill).

**Output bounds**: agents read CLI output into their context, so
`pi-dish-sessions` bounds it by default (`list` 50 rows, `search` 20,
`read`/`show`/text output about 12000 chars, compact `--json` field sets) and
each cut prints one line naming the flag that lifts it (`--limit`,
`--max-chars`, `--fields`, `--full`; stderr under `--json` so JSON stays
parseable). `read` and `show` cut from the oldest end of the window and point
at the `--before` page that holds what they dropped. Refs are computed over
the whole catalog before rows are cut, so a printed ref never collides with an
unprinted session. `GET /api/sessions` takes opt-in `limit`/`fields` for raw
callers; the browser sends neither, and without them the payload is
byte-for-byte what it was. Read-only verbs `host` (the liveness check — there
is no `/api/health`), `config`, `usage` and `models` wrap their routes, and
`--json` returns the route payload unchanged.

## New-session takeover (public/app.js)

The sidebar footer is a single "+ New session" button that opens
`#newSessionView` (`.main.new-session-open`, the usage-view `<main>`-level
takeover pattern; `openNewSessionView`/`closeNewSessionView`). The cwd text
input is the single source of truth (prefill/save `localStorage['pi-dish-cwd']`).
An optional session name is applied through the live session's rename command
before the async spawn becomes ready; it is deliberately cleared whenever the
takeover opens rather than persisted. Typing in the cwd input shows fuzzy
`/api/dirs` matches; below it a workspace quick-pick (distinct
known-session cwds) and a lazy hand-rolled directory tree rooted at `~` — every
dir row has a chevron that fetches `/api/dirs/children` once (cached in the DOM,
`(empty)`/`(unreadable)` leaves), a name click selects the cwd. No tree
dependency — don't add one. The model select renders instantly from
`localStorage['pi-dish-models-cache']` (written by `loadModels` on success),
then a background `/api/models` refresh re-renders preserving the selection;
"(default)" omits `model`, disabled models are hidden with an "N hidden" note,
the choice persists in `localStorage['pi-dish-new-model']` and is sent as the
canonical `provider/id` ref (`--model` resolves that reliably). Spawning goes
through the shared async path (`submitNewSession`): POST `/api/sessions/new`
with `async:true` → `{ spawnId }`, register the provisional sidebar row, swap
in the pending composer pane (`showPendingSessionView`, which closes this
takeover like the other `<main>`-level surfaces), and let
the typed spawn controller poll `/api/session-spawns/:id` to reconcile the row and
migrate the draft onto the real session. A rejected POST shows an inline
error and the takeover stays open. The workspace-header `+` button
direct-spawns via `createSession(cwd)` (same async path, default model)
without the takeover.

Directory state and UI controllers live in `src/browser/directory-catalog.ts`,
`cwd-autocomplete.ts` and `directory-tree.ts`. Known paths retain their owning
host id/route/token. Autocomplete retires requests at each input event, before
its 120ms debounce; existing visible paths stay selectable until replaced.
Closing or switching hosts also retires delayed bodies.
The shared controller owns listeners and timers. Routine detail replacement
must dispose its previous instance; hiding a retained form only hides/retires it.
Tree reset/close aborts the previous tree's requests and listeners, and each node
checks its originating tree and host before rendering or selecting a cwd.
Host catalog/token edits and late identity discovery renew an open directory tree
and known-cwd catalog when their captured endpoint changes.

Submitted session operations live in `src/browser/session-spawns.ts`. Each owns
its copied endpoint and launch data through kickoff and status polling. Provisional
composer keys include both host and wire spawn id; only the registered session on
that host receives the draft/attachments. Capture takeover and selection ownership
before kickoff so a late acceptance cannot consume or replace a newer form draft.

The shared harness settings editor lives in `src/browser/harness-settings.ts`,
with wire narrowing in `harness-settings-data.ts`. Editor instances own reads
and DOM completion. Save snapshots patches and endpoint once, so its second
write preserves submitted intent even if the user opens another editor.

New-session model/thinking preferences and the OMP defaults preview live in
`src/browser/new-session-options.ts`. Preview requests retain endpoint, harness,
cwd and takeover generation through response-body reads. Retiring a preview
clears its config owner but preserves layout until the next load starts; hiding
buttons during the cwd blur delay can move the spawn button mid-click.

The shared model catalog lives in `src/browser/model-catalog.ts`; its readonly
rows/scope replace the old global model arrays. Loads receive captured request
and visible-row ownership callbacks. New-session request ownership includes cwd
and view generation, while cached visible rows require the same host/harness/view.
The app retires requests on cwd pick/blur or takeover close and captures enabled-model snapshots
before debounce. Request cwd equality guards also reject replies while the user
is typing, before blur triggers a refresh. Use the catalog writers for edits and host-scoped cache keys.

Tmux target catalog and run-in picker ownership live in
`src/browser/spawn-targets.ts`. Refresh resets to headless before awaiting and
captures host id/route/token plus a sequence; failure cannot leave an old host's
target active. Resume passes its selected session host explicitly and only uses
a concrete saved target from that host's catalog. Picker refresh/close retires
row listeners and the blur timer, and closing the takeover retires pending reads.

Harness discovery in `src/browser/harness-discovery.ts` captures the selected
host, resolved cache key and a request sequence before
awaiting `/api/harnesses`. Only the latest request for the still-selected host
may update the picker and its catalog; stale failures must also leave the
newer selection intact. The host catalog cache is written under that captured
host, never whichever host is selected when the response arrives. Background
settings-badge reads share pending work per host; a delayed background result
cannot overwrite a newer picker catalog. Malformed rows without string ids are
isolated before rendering. The app retains transport and preference/DOM callbacks.

### Harness settings: agents, model roles and settings tabs (`#harnessSettingsModal`)

One modal covers pi-dish's take on OMP's `/models` roles, `/agents` hub and
`/settings` panel: the Agents and Models panes plus one tab per settings-panel
tab the harness reports (`showTab('agents'|'models'|'settings:<tab>')`, tab
buttons delegate through `data-tab`), one Save
(`saveHarnessSettings` → only the rows the user moved). Entries: the session
header's harness badge (`openSessionHarnessSettings`, mirrored by the mobile
control panel's `#cpHarnessRow`) and the takeover's `#nsEditAgents` /
`#nsEditRoles`. Both open it against a `{ hostId, cwd }` scope — the session's
cwd, or the takeover's — because the *effective* view depends on that
directory's project config. The badge is only clickable where the session's own
host reports `pilotConfig` for its harness (`/api/harnesses`, cached per host in
`harnessDiscovery`), so it never promises an editor a 501 would refuse.
Escape closes the modal only.

**Model roles** (`GET /api/harnesses/:id/config`, `PUT …/model-roles`): OMP
assigns a model per *role* (`default`, `smol`, `vision`, … — canonical set and
user-facing copy in `OMP_MODEL_ROLES`, helpers.js; the record may also hold
arbitrary custom keys, preserve them). A role value may pin a thinking level
as OMP's `:level` ref suffix (`openai-codex/gpt-5.6-sol:xhigh`); a bare ref
inherits the default level (OMP's `Inherit`, also accepted as an explicit
`:inherit` spelling). The editor splits and re-composes that suffix client-side
(`parseModelRoleRef`/`composeModelRoleRef`/`modelRoleLevels` in helpers.js —
exact catalog matches win over suffix parsing, since a model id can itself end
in `:max`), offering off/auto plus the model's catalog ladder (OMP's 24-hour
`persistent` mode appears only when the model's catalog lists it; the
unknown-ladder fallback here and in `thinkingLevelsFor` never offers it); the server
stores refs verbatim and needed no change. The "Oh My Pi defaults" readout in
the takeover summarizes them (`formatModelRoleSummary`); rows come from the
pure `buildModelRoleRows(global, effective)`. Role and agent model choices are
type-to-filter comboboxes (`createModelPicker` with fixed `choices` — unset or
inherit, role refs, a stored ref the catalog lacks — ahead of the catalog); the
input's `data-value` holds the choice and `data-initial` the stored value.

**Task agents** (`GET`/`PUT /api/harnesses/:id/agents`): the per-agent settings
are one array plus three records — `task.disabledAgents`,
`task.agentModelOverrides`, `task.agentPrewalk`, `task.agentAdvisor` (descriptor
`pilotConfig`). OMP has no "list agents" command, so `lib/harness-agents.js`
mirrors its three sources, project-first: `<cwd>/.omp/agents/*.md`, the user
`<agent dir>/agents/*.md`, and the bundled definitions — enumerable only by
`omp agents unpack --dir <tmp> --json` into a throwaway dir (cached per process;
it spawns the harness). Frontmatter gives name/description/model/thinkingLevel,
so a row can offer "(inherit @smol)" against the definition's own model. The
prewalk/advisor records read back as either booleans or OMP's normalized
`"on"`/`"off"` strings (`sanitizeFlagRecord`); the wire shape is boolean, and
`null` in a PUT drops the override back to inherited. A PUT rewrites only the
records it actually moved — every `config set` is a whole-value write, so
touching an untouched key would materialize a global copy of the merged read.

The CLI semantics that shape the server side: `omp config get <key>` is the
**merged project-over-global view for the cwd**, while `omp config set <key>
<json>` replaces the whole value in the **global** config regardless of cwd
(dotted sub-keys are unsupported, so it is always a whole-value write).
A naive read(merged) → edit → set() would therefore copy a project's
`.omp/config.yml` overrides into the global config permanently. So
`readGlobalConfigValues` (`src/core/harness-feature-settings.ts`) runs the gets with cwd set to a **freshly
mkdtemp'd empty dir** — no project config to overlay, so merged == global — and
the PUTs patch *that* record. Don't "simplify" it back to reading the cwd.
Both GETs return the effective and global views; selects bind to global and show
a per-row "project override" hint where the effective value differs. Writes are
serialized per harness (`queueHarnessConfigWrite`) because each one is a
read-modify-write. Values are stored verbatim (OMP resolves model refs); the
fake-pi fixture emulates the two-tier merge
(`$HOME/.omp/agent/fake-config.json` global + `<cwd>/.omp/fake-project-roles.json`
and `fake-project-agents.json` overlays) plus `agents unpack`, so the no-leak
guarantee is testable without the real binary.

**Settings tabs** (`GET`/`PUT /api/harnesses/:id/settings`): schema-driven so
settings a newer OMP adds appear without a pi-dish change. `omp config list
--json` gives value/type/description (credentials `redacted`, value omitted);
only the human `omp config list` carries each key's TUI tab (`[tab]` headings;
`internal` = no TUI entry, not offered) and an enum's values (`(a|b|c)`), so
`parseSettingsSchema` joins the two by key. Tab order is the descriptor's
`settingsTabs` (OMP's `SETTING_TABS`). Rows edit global with the same
empty-tmpdir read and project-override hint as above. A PUT maps each key to
`config set <key> <raw>` (JSON for arrays/records, text for scalars) or, for
`null`, `config reset <key>`; every key/value is validated against a fresh
schema read before the first write. The CLI drops an argv entry beginning with
`-` as a flag, so such values get a leading space it trims back off. In the
browser (`src/browser/harness-settings-tabs.ts`), an emptied text/number/JSON
field or a ticked "Clear" on a credential sends `null`; a credential input
never shows its value. Labels derive from the key (the CLI exposes no TUI
labels, groups, visibility conditions or runtime option lists such as themes).
OMP's Plugins tab is a package manager, not a schema tab, and is not offered.

## Routines (lib/routines.js, lib/cron.js, lib/routine-runner.js, /api/routines)

Named, reusable launch specs with a cadence and/or an invoke endpoint, plus an
invocation ledger — contract in `TASKS/routines.md`. The framing that keeps it
small: **a routine is a session template and an invocation is a session.**
Each run stamps its session (`session.routine` = name, `routineId`,
`routineInvocationId`, presentation-only like the parent hints —
`annotateSessionRoutines` beside `annotateSessionParents`), so transcript,
cost and duration come from the existing index/views and `routine:<name>` is
just one more `QUERY_FIELDS` entry (the routine name deliberately stays out of
`sessionMetaText`). There is no second history system, no DAG/chaining
between routines, no outbound callbacks (calm-design rule — callers poll the
invocation or the session stream), and no scripts: the event source that
calls `POST /api/routines/:id/invoke` lives outside pi-dish.

Storage is `~/.pi/dish/routines.json` + `routine-invocations.json` (dish-store
rules, ledger newest-first capped at 5000; both are display/ledger data, never
control authority). The prompt is versioned cheaply — `versions` appends only
when a PUT changes the prompt text, capped at 50 with the current version
always kept — and each invocation stamps the version it ran; that's the whole
"loop engineering" affordance (compare runs across prompt edits), no diff UI.
The invoke `input` JSON rides as an appended `<invocation-input>` block (the
`<session-refs>` rule: appended, never substituted, no templating), then
through `expandSessionRefs` so `#ref`s in a routine prompt still resolve.

Runner (`createRoutineRunner(deps)`, deps injected so tests drive it without
spawn paths): production lifecycle dependencies are direct checked coordinator
methods; checked `src/core/routine-runner.ts` owns scheduling and ledger policy.
`src/core/routine-handlers.ts` owns the eight HTTP handlers and prompt/ref composition.
`oneShot` spawns fresh
via `createSession` (no name; then a best-effort capability-gated rename), delivers,
observes `turn_end`/`agent_end`/`message_end`/session-gone, and closes after
`PI_DISH_ROUTINE_CLOSE_GRACE_MS` through `SessionOperations.closeSessionById`.
Stored routine rows retain raw working-directory values for repair, but a fresh
spawn requires a nonblank string `cwd`; an invalid value errors the invocation
before launch rather than falling back to the server's HOME.
A refused close (unprovable Prime daemon ownership or OMP pane ownership) records
`closeError` and never escalates. `continue` mode reuses the last
invocation's session (live → prompt when idle, else resume headlessly, else
spawn) and never auto-closes. Busy = an invocation in `starting`/`running`:
scheduled ticks always skip; invokes follow `onBusy` (`skip` → 409,
`steer`/`followUp` → delivered into the running session through the same
capability checks as `/steer` and `/follow-up`, completing at the *next*
`turn_end` — an approximation, documented as such). `minIntervalSec` → 429
without a ledger entry (a storm must not fill the ledger with its own
rejections). Scheduler: 30s unref'd tick evaluating the **current minute**
only, `lastScheduledMinute` persisted so a restart can't double-fire, missed
minutes never caught up. Restart recovery marks `starting` runs errored and
re-attaches to live `running` ones. Never branch on `harness === 'pi'` here —
descriptors and `liveSessionSupports` only. Gotcha found while building it:
`RPCSession._emit` iterated the live listener array, so a listener that
unsubscribed inside its callback skipped its neighbour — it now iterates a
copy, like EventEmitter.

Client: the Routines main-pane takeover (`.main.routines-open`, a
sidebar views-dock button, hidden when no host advertises `routines`) — routine
list | editor + invoke curl + versions + invocations table, fan-out per
capable host per the fleet rules. Sessions carrying `routine` wear a `⏱ name`
chip in the sidebar row — but only where the sidebar shows them at all: inactive
automation runs are hidden from the All tab and searches unless affirmatively
asked for (see the sidebar section). Agent-facing contract:
`docs/agent/routines.md`.

## Share links (lib/shares.js, /share/:token)

Public read-only session traces. `lib/shares.js` persists
`{ token: { sessionId, createdAt, binding } }` in `~/.pi/dish/shares.json` (base64url
tokens, temp-file + rename write, HOME resolved per call so tests' temp HOME
works). Authed management API on the main app: `POST/GET/DELETE
/api/sessions/:id/share` (POST is idempotent per transcript; GET 404s when none).
A token is bound to a *transcript*, not an id or path (pd-7hi7): creation
stores the resolved full id plus `binding` = harness, dev+ino and header
session id read from one descriptor. `serveSharedSession` resolves exactly,
opens the file, requires the same binding from that fd and exports the bytes
read from it, never the live OMP snapshot (it names no session) nor OMP subsessions (unbound children). A
replacement or rewrite to a new inode 404s; appends keep serving. Unbound
legacy rows always 404 and the public listener never writes the store.
Re-sharing retires every other row for the id. GET/DELETE resolve the route
once, apply the private gate to that source and touch only the matching row.
Public `GET /share/:token` → `piSDK.exportSessionHtml` served **inline**
(not a download); one shared handler (`serveSharedSession`), export cached per
token on the bound transcript's (ino, mtimeMs, size). An unknown token is a bare 404 — never
reveal whether a session exists. The route is always on the main app;
`PI_DISH_SHARE_PORT` additionally mounts a second app that serves *only*
`/share/:token` (host `PI_DISH_SHARE_HOST`, else the main HOST default), closed
with the main server. `PI_DISH_SHARE_BASE_URL` (trailing slash trimmed) makes
the API return an absolute `url`; else `url` is null and the client builds it
from `location.origin`. UI is a section in the stats modal (create / copy /
revoke; copy goes through `copyTextToClipboard`). Per-message deep links: the
hover 🔗 in a turn header (⋯ → *Copy share link* on touch layouts) copies `<share url>?targetId=<entry id>` — pi's
export HTML scrolls to that entry on load (`navigateTo` in its template). It
reuses the session's share; with none it confirms before creating one (a
share exposes the whole session, not just the message).

## Published pages (lib/pages.js, /page/:token)

Static hosting for agent-written HTML artifacts (plan explainers, reports).
The agent creates the file(s) on disk — usually in the project tree — then
points the server at the path:

```bash
curl -s -X POST localhost:3333/api/pages -H 'Content-Type: application/json' \
  -d '{"path":"/abs/path/plan.html","title":"Refactor plan"}'
```

The response carries `/page/<token>` (plus an absolute `url` when
`PI_DISH_SHARE_BASE_URL` is set); the agent pastes that path/link into chat.
Agents learn this flow from the vended skill (`skills/pi-dish-pages/`,
symlinked into `~/.pi/agent/skills/` per the README) — the server sets
`PI_DISH_URL` in its own env at listen time so RPC children inherit it, and
tmux spawns get it via `-e`; the skill falls back to localhost:3333.
That value uses an address already listening. Wildcard binds and a ready
loopback alias advertise `127.0.0.1`; a specific bind uses its primary address
until the alias is ready, and keeps that fallback if the alias fails. Merely
creating the alias server object does not establish reachability: its bind is
asynchronous. An operator-provided `PI_DISH_URL` always wins, including after
the alias becomes ready.
Content is served **live from disk** — edits show on refresh — and
re-publishing the same path reuses its token (`createPage` is idempotent per
resolved root). A root may be one file or a directory (index.html required;
assets served at `/page/<token>/<rel>`, contained by sendFile's root option;
the bare token URL 302s to the trailing-slash form so the document's relative
asset URLs resolve under the token — and express non-strict routing sends
both spellings to the same route, so the redirect must branch on `req.path`
or it loops). Registry is `~/.pi/dish/pages.json` (shares.js rules:
re-read per call, temp-file + rename). **Deliberately no path gate on
registration** (any absolute path — /tmp, wherever — publishes): sharing
governance rests with the main app, which only trusted people can reach, and
a workspace-containment rule would be theater (an agent can copy any file
into its cwd). The public listener never registers, only serves known
tokens; asset serving is still contained to the registered root. Unknown
tokens are bare 404s. `/page` routes are mounted on the main app **and** the
`PI_DISH_SHARE_PORT` listener, like `/share`. UI: 🌐 in the file viewer
publishes the viewed file (link row with copy + Unpublish; re-opening the
file resurfaces it), and the stats modal lists the session's pages with
revoke — both are the user-initiated equivalents of the agent's curl. The
header artifacts button (`#btnArtifacts`, count-badged, hidden at zero)
collects everything shared from the session — its pages plus the share
link — in one modal (open/copy/revoke); `refreshArtifacts` re-fetches on
session select, turn end, and every publish/revoke path.

**Origin isolation.** Pages and share exports are untrusted documents on the
app's own origin, which holds bearer tokens for fleet hosts and per-session
prompt history in localStorage and drives agents through same-origin `/api`.
Every `/page` and `/share` response therefore carries
`Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups
allow-popups-to-escape-sandbox allow-modals allow-downloads` — deliberately
without `allow-same-origin` (`src/core/artifact-isolation.ts`). The document
gets an opaque origin: its scripts run, but storage access throws
`SecurityError`, `/api` responses are unreadable cross-origin, service
workers cannot register, and frames/popups of the app cannot be scripted.
Applied to every file under a page root (any HTML or SVG asset is a
navigable document), on the main app and the share listener, and re-applied
by a hub after copying a relayed peer's headers, so an older peer is isolated
too. Policies only accumulate: the file renderer keeps its stricter
`default-src 'none'` policy alongside. Page responses also send
`Access-Control-Allow-Origin: *`, because the opaque origin turns a page's
own module scripts, fonts and `fetch('data.json')` into CORS requests.
Consequence for authors: pages cannot use localStorage, sessionStorage,
IndexedDB or cookies. A CSP sandbox was chosen over a separate artifact
origin/port because it needs no extra listener, DNS or proxy configuration
and covers the relay and share listener uniformly.

**Forms (`src/core/page-forms.ts`, `src/browser/forms-app.ts`).** A page
document (an `.html` file root or a directory's `index.html`) may declare one
`<script type="application/pi-dish-form">` JSON block, found by a small
tolerant tag scan (comments skipped, every start tag's quoted attribute values
read as text, raw-text and `<template>` content skipped up to a real end tag;
only a script's own `type` attribute declares; SVG/CDATA/entity cases are
documented limits). `POST /api/pages`
validates it (strict keys; every error returned as `formErrors`; spec ≤ 256 KiB
UTF-8; its `clientSpec` with every relative image resolved under the longest
page route ≤ 512 KiB, grid shared options sent once; the whole form-view state
with the largest answer set ≤ `MAX_FORM_RESPONSE_BYTES`), refuses a form page
with no recorded or inferable session or with a private one, and records the
page's `formRecipient`. A page bound to a recipient rotates its token whenever
it is published for another session, whatever its HTML or renderer now (the
old page is revoked and the new one created first, then the old answers and
receipts are deleted; `replacedToken` returned). Page tokens never start with
`-`. The response has
`form.answerPath` (`/forms/<token>`). **The artifact carries no authority**:
every `/page` view renders the block as disabled controls with no submit and no
data beyond the page source; the owner view (main app `/page`, or a hub's main
app that marks its relay with `x-pi-dish-forms: 1`) adds a plain "Answer in
pi-dish" link. Answering happens only in `/forms/:token`, a server-rendered
shell (CSP `frame-ancestors 'none'`, `X-Frame-Options: DENY`,
`Cross-Origin-Opener-Policy: same-origin`, no-store) that loads
`public/forms.js` and `/forms.css` (both `?v=`-versioned by content) and renders
every agent string with `textContent`.
`/api/page-forms` has the ordinary `/api` gate (parity with session input:
bearer or auth proxy where configured, a trusted network otherwise), is outside
the `allowedOrigins` CORS, and sits behind `sameOriginOnly`, which no browser
cross-site or opaque request passes: `Origin: null` is always refused;
`Sec-Fetch-Site`, when sent, must be `same-origin`; `Origin`, when sent, must
equal the request's own scheme+host+port or one of `PI_DISH_PUBLIC_ORIGINS`
(bare http(s) origins only, the rest dropped with a startup warning; never
X-Forwarded-Host); a write with Fetch Metadata but no Origin (an older hub's
Origin-stripping `/hosts` relay) is refused; every request must name its client
in `FORM_CLIENT_HEADER` (`x-pi-dish-form-client: view | cli | relay`, which a
cross-site page cannot add unpreflighted; this also covers that relay on plain
HTTP, where browsers send no Fetch Metadata); writes must be JSON; responses are
`private, no-store`. A hub applies it before the dedicated relays
(`relayHandlers.pageForms('state' | 'receipt')`, and `pageComments(...)` for
comments), mounted per route and building the owner URL from route params
validated as opaque ids (`SUBMISSION_ID_RE`, comment ids) only, marked as a hop
so the owner answers locally. A form relay finds
an unmapped token by discovery (so a bare `/forms` link works), forwards only to
a host whose probed descriptor advertises `PAGE_FORMS_CAPABILITY`
(`pageFormsV2`), counts the body in bytes up to `PAGE_FORMS_RELAY_LIMIT` (comment
replies keep their own 64 K limit, counted in UTF-16 units as before), and
answers 502 for a body cut short; a HEAD passes on the owner's status and
content metadata. The generic `/hosts/:name/api` proxy refuses
any path that names `page-forms` as Express or a normalizing proxy would read it
(case, repeated decoding, backslashes, doubled slashes). Public artifact relays
re-encode page asset paths per segment, collapse redundant separators, and 404
a segment that is, or any further decode of which is, a dot segment, a
separator, a control character or a backslash-delimited dot part
(`encodedAssetPath`); literal `%` and `\` names pass encoded. The page's form
binding (`formRecipient`, recorded at publish or at the first accepted answer
of a form added later, else its session) is gated by `privateSessions.refused`
like `/api/sessions/:id`, and every stored submission or receipt is shown,
retried or read only under the binding (and PIN policy) it was made for. The
PIN unlock header is not forwarded by hubs: unlock tokens are per host, and
private sessions cannot publish forms. A submit carries a client
`submissionId`, the form's `fingerprint` (spec + destination) and
`expectedRevision`; mismatches are 409 (`stale`, `revision`, `busy`) before
anything is sent, and the state it would leave is measured as served (413 over
the budget; answers count serialized). An accepted submission, **answers
included**, is stored with a durable receipt (0600 `page-forms.json`; a failed
write sends nothing), answered 202, and delivered in the background through
`SessionCommandHandlers.deliverText` (wakes a hibernated session or a bot's
relay). pi-dish never picks prompt or follow-up from its own view of the turn:
a bridge that advertises `followUpIfBusy` gets `prompt` with that `deliverAs`
and decides at admission from the host's own turn state (a follow-up mid-turn,
else a prompt: OMP drains an idle follow-up only after an assistant or
tool-result tail), answering `{ queued, admitted }`; `queued` (buffered while
compacting) or `admitted: false` (the 10 s admission wait ran out) settles as
`uncertain` and advances nothing. Older bridges and other transports get plain
input and apply their own admission default. The store keeps the
delivered `current` answer set apart from a bounded history, and a receipt for
every id ever accepted (`MAX_RECEIPTS`), so a retry of any id returns its
receipt and is never dispatched again. The store is read fail-closed
(`readForms`/`formRecord`: only a missing file or an absent token is empty; an
unreadable file, or a record that is malformed or inconsistent, such as an id
without its receipt or a revision its current answer set does not carry,
throws, so the API answers 500) and written with `replaceFileDurably`. The message's footer names
`pi-dish-pages answers <token> --submission <id>`, readable as soon as the prompt
arrives (it also finds the `current` set). For an OMP recipient
(`routeIdentity(sessionId).harnessId === 'omp'`) every message line is literal
for OMP's prompt syntax: a word-initial `^model`, an `@file` mention, a
`+N[k|m]` turn budget and a standalone magic keyword (`ultrathink`, `chillax`,
`orchestrate`, `workflowz`, `jevify`) each get a preceding `\`; other
recipients get the text as written. Every message opens with `[`, so an
answer's `/` or `!` never starts the prompt. The outcome is
`delivered`, `failed` (a 409 admission refusal, or the host answering the
command with a refusal: `PendingRequests({ refusals: true })` marks
`hostRefused` for the bridge and pi RPC, whose prompt response is the admission
answer, not ACP's) or `uncertain` (any other error, or a receipt left `delivering` by a
restart, which `GET` lists in `unresolved` to every view); `finishSubmission`
writes the outcome and the advanced revision together and never recreates an
entry that revocation removed. When that write fails the outcome is held in
memory, receipts report it, and the page admits no submission until a retried
write lands. Every form API body is measured as sent; one over
`MAX_FORM_RESPONSE_BYTES` (a live edit can grow a form) is replaced by a short
413. A page switched to the file renderer for the same recipient keeps its
answers and receipts. The owner view keeps one submission id until the server confirms
or refuses it (a 2xx without a receipt, a proxy's page or a 5xx asks for that
id's receipt and retries the same id). A pending submit belongs to the tab that
made it (`sessionStorage`, which survives that tab's reloads); other tabs show
only the server's state (`unresolved`). A receipt lookup is three-way: a receipt,
`missing` (the API's own "no such submission"), or unknown, which leaves the
submit pending to be checked again. A draft lives in the tab's
`sessionStorage` (`pi-dish-form-draft:<token>`): it survives that tab's
reload, not its closing, and a duplicated tab gets its own copy; keys earlier
review builds left in `localStorage` are removed on load. A draft records the
form fingerprint and revision it was made on and is restored as it is when the
view mounts (after the form-state GET, before any receipt lookup). It is never
rebased onto another view's answers: if its base is not the current revision,
the edits stay in the controls with "The form changed since you started
editing; check your answers", and the submit carries that base, so the
server's `stale`/`revision` 409 refuses it. After that 409 the base stays
stale and Submit is disabled; only a separate "Submit my answers over the
newer ones" control moves the base and sends. It sits in a conflict notice at
the top of the form body (scrolled to and focused; never in the sticky footer
where Submit is) and is disabled for its first second, so no repeated Submit
click (a double-click, at any width) can go over another view's answers. On
this tab's own delivered receipt, the draft is cleared only if it equals what
was sent; otherwise it and the controls stay as they are (a draft made on that
submit's base moves onto its revision). A receipt older than the loaded
revision never moves the form back (only the pending id it checked is
cleared). The message escapes C0/C1, DEL, ALM, bidi and
line-separator controls as `\xNN`/`\uNNNN`, caps each value at 2000 characters
and the whole message, footer and omission marker included, at 32 KiB of UTF-8.

## Page cards (src/core/page-cards.ts, src/browser/page-cards.ts, src/browser/page-card-frame.ts)

- A card is the `card` field of a page's `pages.json` row (`publish --card`):
  session, anchor message, publish time. Publishing the root again moves and
  reloads it. Capability `pageCardsV1`; SSE `page_cards` means "read the list again".
- The page never loads by URL. The browser fetches its HTML as JSON and builds
  `srcdoc` itself, in a sandbox without `allow-same-origin`. So the policy, the
  `pi.send` protocol and the parent always come from one build, and token hosts,
  peers and the private PIN gate need nothing special.
- `installFramePolicy` limits every frame of the app to the computer-use viewer
  paths. A new framed viewer needs its path added there; never add plain
  `'self'`, because `/page/<token>` may use the network.
- "No internet" is best effort, not a boundary; the sandbox (no reach to
  pi-dish) is one. The CSP alone is not enough: Chrome lets WebRTC and
  `<link rel=prerender>` past it. The `LOCK` prelude removes both, and nested
  frames, which would bring a fresh global, by closing each way known to make
  such an element; a new browser API can open another. Still open: Chrome
  connects once to the target of a navigation before it blocks it (no request,
  but a hostname can carry a few bytes), and browsers without Trusted Types
  (older Safari and Firefox) do not check markup built at run time.
- Messages count only from a card's own `contentWindow`. The value sent is the
  text shown, hidden characters escaped; Send waits 500 ms after a change. For
  omp, `valueText` writes what `literalPrompt` would mark as `\u` escapes, so
  the JSON stays valid.
- The switches live in `localStorage`, never on the server: an agent can call
  the API. Automatic sends are rate limited by the server.
- Moving an iframe in the DOM reloads it (except by `moveBefore`), so `sync()`
  leaves a placed card alone and full screen is a class on the card. A card
  published again during full screen moves when that closes.
- A private session's card is served only behind its PIN, and its `/page/` link
  is 404 on both listeners. `card.private` is stored at publishing or when first
  seen, so this holds after the transcript is gone; `DELETE /api/sessions/:id`
  revokes such cards (never the HTML file). `isPrivate` is the one check.

## Review decks (src/core/reviews.ts, src/core/review-handlers.ts, skills/pi-dish-review)

A deck is a server-owned record, not an in-process dialog, so it works mid-turn,
after the turn, across restarts and for bots. `validateReviewSpec` is strict
(unknown keys are errors) and its bounds are hard 400s: `MAX_CARDS` 6,
`MAX_QUESTIONS_PER_CARD` 3, `MAX_MEDIA_PER_CARD` 4, `MAX_CONTEXT_CHARS` 500;
question ids are unique across the deck because answers are keyed by them.
Media is resolved once, at creation: an https URL or a `/page/<token>/…` path
(the page must exist on this host) passes through as a URL; anything else must
be an image the session's file viewer reaches exactly
(`FileHandlers.resolveSessionFile`, compared to the requested absolute path so
its fuzzy fallback never substitutes another file), and a symlink must not
lead out: the real file is under the real cwd or itself in reach. The record
keeps the path and its real path; the media route serves only while the path
still resolves to that real path. The browser never sees host paths, only
`asset` slots or URLs (`clientReview`).

Full reviews (`mode: "full"`, capability `reviewsFullV1`): the same record,
routes and delivery with larger hard bounds (`MAX_FULL_*`: 12 sections, 1,500
characters of context each and 9,000 with the required `summary`, 0-3
questions per section and 24 in all, 12 exhibits per section and 60 in all, 3
documents, 128 KiB of spec, at most `MAX_OPEN_FULL_REVIEWS` 3 open per
session). A section with no question needs exhibits with `feedback` on (its
default in full mode; a quick card refuses `feedback`). Exhibits carry `id` (default `m<N>`, unique in the
card), `kind` (`image`, or `doc` for `.md`/`.txt`, inferred from the
extension; an unknown kind is refused) and `group`; a quick deck refuses
documents and `summary`; `priority` (`normal`/`blocking`) works in both and
marks the inbox entry blocked. A document is a local file (served as
`text/plain; charset=utf-8`, at most `MAX_DOC_BYTES` 256 KiB at creation and
at serve time; `ReviewAsset.kind`/`maxBytes`) or a `/page/<token>/…` path,
never an https URL. A `/page/` src is checked and stored as the browser
normalizes it (`%2e%2e` dot segments, `\`), so it is its token's page (the
bare path of a single-file page, images only) or under it; a
local file's extension is its literal name (`#`/`?` included). A full
review's submission body may be `MAX_FULL_SUBMIT_BYTES` 256 KiB (its
defaults alone can pass the quick 64 KiB); `reviewResult` cuts a delivery
error to 1,000 characters so the answer set fits `MAX_RESULT_BYTES`. The
browser shows an exhibit kind it cannot render by name only, never as a
link (a media URL can carry the tab's unlock; pd-5f2o). Markdown rendered by
`rich-text.ts` checks each href/src as the browser parsed it (http, https,
mailto or relative), after character references are decoded. `requires` (`["full"]`) is on the inbox entry and on
`ClientReview`. Browser reads gate full reviews on `?modes=full`: the
per-session list and the session stream (`subscribe(…, { full })`) omit them
without it, and `get`/`lookup`/`submit`/`reject`/`dismiss` answer with the
review stripped of its cards (`clientReview(review, false)`), so a browser from
before full reviews drops it and one that checks `requires` shows "Reload
pi-dish to open"; `reviewResult` is never stripped, so an older CLI still reads
answers. CLI routes (`create`, `wait`, `cancel`) answer whole. A bot's
`[review response: …]` footer names its `review_answers` tool (a read of
`GET …/reviews/:id` through the hub, returned as compact JSON with
`outputLimits` of `MAX_RESULT_BYTES`, so the last answer is never cut), with
the CLI as the fallback for a relay without that tool;
`request_review` passes `mode`, `summary` and `priority` through. The CLI's
`ask` reads the target host's `/api/host` (through `/hosts/<name>` for
`--host`) and refuses a full review without `reviewsFullV1` before posting; it
leaves out `"priority": "normal"`, so a quick deck still posts to an older host.
Downgrade: a server from before full reviews reads an open full review as a
quick deck without its question-less sections (pd-v2hi);
answer or close full reviews before rolling back.

Store: one `0600` file per canonical session under `~/.pi/dish/reviews/`,
named by a hash, replaced durably; read fails closed (a corrupt file is a
500, never empty, so a delivered answer is never replayed). Every review route
requires the owning session to exist (`sessionKnown`, else 404, so deleting a
private transcript never bypasses the PIN gate); `GET /api/reviews/:reviewId`
also looks up a deck by id across stored sessions and enforces both
`sessionKnown` and `privateRefused` (404 when locked or absent), enabling
cross-host `pi-dish-review` lookup through `/hosts/<peer>`. `DELETE /api/sessions/:id`
purges the reviews for the exact deleted route id (any orphaned child review
files 404 via `sessionKnown`; startup GC is a follow-up).
`create`, `submit`, `cancel` and `wait` require `X-Pi-Dish-Client: 1` (403
without it, forwarded through `/hosts/<peer>`), `HEAD …/wait` returns 405 with
no side effects, and `submit` rejects bodies over 64 KiB (413) before answer
validation. At most `MAX_OPEN_REVIEWS` open per session; answered and cancelled
ones are evicted past 50, never one whose delivery is pending or in flight. A
submission is written (status `submitted`, delivery `pending`) before the 202.
`settle` hands it to attached `wait` long-polls and marks `via: waiter` only
after `res.end`'s callback finishes on an intact socket; otherwise the answer
stays `pending` and falls back after the grace period (for detached waiters, or
within the grace period of a `wait: true` deck's creation or server start) to
writing `delivering` and sending one `[review response: …]` through
`deliverText` (OMP syntax defused with page-forms' `literalPrompt`, keeping
selected values alongside `other`). Timer-driven `settle` errors are caught and
logged, leaving answers pending. A 409 refusal is `failed`; any other error or
an unconfirmed admission is `uncertain`. `start()` reschedules `pending`
answers after a restart and turns `delivering` into `uncertain`. A repeated
submission id answers 200 `repeated`; another id on an answered deck is a 409.
`PI_DISH_REVIEW_GRACE_MS` is a test seam (default 15 s).

Browser deck (`src/browser/review-deck.ts`, `src/browser/review-deck-data.ts`):
mounts top-level `.review-deck` cards inline in `#messages` (never swept into
`details.tool-group`, visible in Focus mode), stepping one card at a time with
native `hidden` attributes so version skew degrades safely, preselected defaults,
lazy-loaded media shots (plain URLs on same-origin/cookie/proxy hosts; authenticated
fetch + revocable `blob:` URLs on bearer-protected peers, never putting tokens in
URLs) opened in `.lightbox-overlay`, an off-screen `.review-jump-bar`
in `.input-area`, and in-place collapse to a 1-line receipt on submission.
Drafts live in one `createReviewDraftStore` (`src/browser/review-drafts.ts`) that
every deck instance shares, editing one draft object per review. A known-public
session's draft is kept in `sessionStorage` under
`pi-dish-review-draft:<sessionKey>:<reviewId>`; a private session's, or one whose
session is not selected or listed, stays in memory. Each field edit (input event)
saves the draft; `flushDrafts` (pagehide, leaving for a companion page) saves only fields
whose DOM value changed since the draft last took them, so an idle deck never
overwrites an answer or recreates a cleared key.
`submissionId` is persisted before submit, including untouched quick-submit.
`createReviewDecks` takes the shared `drafts`, a `root` (default `#messages`) and a
`layout` stamped as `data-layout` (`page`: every card at once, no stepping, a sticky
Submit bar). An `explicit` instance shows the `ReviewOwner` (`{host, sessionId | null,
reviewId}`) passed to `load`, fetched by id from `GET /api/reviews/:reviewId` on that
host, whichever session is selected; its owner lives until its next load, and
`applyUpdate` accepts only that review from that host and session. Both instances
build the draft key from the same host-qualified session, so a draft (send-back reason
included, until cancelled or settled) moves between them; closing the view re-renders the
inline decks from the store. A draft persists when its session is known public from the
selection, the sidebar or the inbox's listing; one made while that was unresolved still
gives way to the saved draft once it resolves; one edited meanwhile is newer, and that first
public load writes it. Instances share the
in-flight sends (`pending`, keyed `<host>~<reviewId>`): while one surface sends a review,
every other shows it read-only, across closes and reopens. A review whose
`requires` names a feature this build lacks renders "Reload pi-dish to open". A
private (or unknown) session's "Page ↗" link carries `data-review-private`, which
keeps it in a new tab.
Each stream `init` (connect/reconnect) fetches and forward-merges the review list
without polling or regressing newer receipts, and unchanged decks keep their DOM
nodes across transcript re-renders so focus, caret and typed text survive.
Requests carry `X-Pi-Dish-Client: 1` (working through `/hosts/<peer>` as well),
and styles use only existing theme CSS variables in `public/style.css` (Solarized
Dark and Graphite). Fallback `[review response: …]` user messages render collapsed
as `.message.custom-message.review-response-notice`.

Open-review inbox (`reviewInboxV1`): `GET /api/reviews` lists this host's open
decks (`{hostId, reviews: [{id, sessionId, sessionName, title, mode, summary, createdAt, cards,
questions, media, blocked, requires, private}]}`), blocked first (`priority: "blocking"`, or
a title starting "Blocked"/"Blocking") then oldest. It reads a metadata-only index owned by `createReviewHandlers`
(built by `start()` or on first use, updated by every store write and by
`removeSession`), skips unknown sessions and private sessions locked for the
request, and answers with an ETag hashed over that filtered body (`Cache-Control:
private, no-cache`, `Vary: Authorization, X-Pi-Dish-Private-Unlock`; 304 on
`If-None-Match`, which CORS allows while exposing `ETag`). The store reader rejects
a stored deck whose spec lacks a string `title` or card `questions` arrays, so one
malformed file is logged and skipped instead of failing `start()`.
`src/browser/review-inbox.ts` polls every capable pollable host (10 s while visible,
at once on submit/reject/dismiss, `review_updated`, opening the inbox and host
changes), keys entries by the reporting host,
and drives the badges (sidebar header; on a phone the session header, outside
`.session-actions`, and the empty state, shown only while something waits), the
per-bot `◆ N` chips and the `.sidebar-review-row` child rows (leaf rows keyed `rev:host:id`,
never `.session-item`). `navigator.setAppBadge` counts public entries only (the
OS badge is outside the PIN gate; an entry without `private: false` counts as
private). `reset()` (PIN unlock or PIN change) bumps a credentials generation,
clears every host's entries and ETag, publishes at once and repolls; answers to
older generations are dropped. A PIN change the host accepted revokes this tab's
unlock and resets the inbox even if Settings closed before the answer; only the
Settings DOM updates depend on the modal. The list renders keyed in place, so an unchanged
row keeps its node and focus across polls.
Review view (`src/browser/review-view.ts`, `.main.review-view-open`): one review full
screen above the inbox or the chat, rendered by its own explicit-owner deck. Inbox rows,
sidebar child rows, notification clicks and the inline deck's "Open ⤤" open it; the
header walks the inbox's queue (unopenable entries skipped), names the requester only for
a review listed or loaded under this tab's current credentials (a tap opens that session at
its deck and closes the takeover) and, after a submit, reject or dismiss here, toasts ("Already
answered elsewhere" for a review another surface closed) and moves to the next review still
listed, else "All caught up."; a user who moved or closed while that refresh was in flight
stays put. An inbox change renumbers it and refetches a shown review no longer listed. A refused
load (gone, or a locked private session's 404) shows a note, with an Unlock button while
this tab holds no unlock; unlocking reloads it. Every shown review starts redacted: the URL
names it (`?review=<hostId>~<rv_id>`) only once the inbox lists that exact host and review as
public; a private or unlisted one keeps the bare path, and history state holds only layer
tokens. A review named without a host (`?review=<rv_id>`) is the serving host's, under its id,
before any queue, draft or stream match. A boot at that URL (reload, Back from a reference
page) or with `openHost/openSession/openReview` (a notification) replaces the entry with
the bare path, opens the view above it and skips the saved-session restore, so Back lands
in the app. Without the takeover stylesheet (a script newer than its CSS) a review opens
inline at its session when that host is known, else the inbox opens with a "Reload pi-dish"
toast.
History: the `.main.reviews-open` takeover pushes one entry so Back closes it in
place; the review view pushes one more (Next/Previous rewrite its URL in place), so Back
from a review opened from the list returns to it. Every in-app history entry (the
inbox, the review view and the review lightbox) belongs to `src/browser/view-history.ts`:
one owner per window whose layers tag entries `state.piDishReviewInbox` and
`state.piDishReviewView` (`<boot>:<n>`) and `state.piDishReviewLightbox` (`<n>`), shapes
older builds also read. It strips a previous boot's tags on start, reports a programmatic
Back's popstate as landed (surfaces ignore it) and holds pushes and pops until pending Backs
land, so closing one surface and opening another in the same tick cannot pop the new entry,
and closing the view and the inbox together goes Back twice in turn. The requester tap calls
`reviewDecks.reveal` with the selection generation it started: only that
selection's render reveals the deck (an older transcript of the same session
never consumes it), the reveal unpins the tail and suppresses `scrollToOpenDeck`.

## Multi-host fleet (TASKS/multi-host.md; lib/host-identity.js, lib/remote-hosts.js)

One pane of glass over several pi-dish hosts, t3code-shaped: **the client is
the aggregator** — no hub-side merged endpoints, no host↔host traffic ever.
Wire session ids stay host-local; namespacing exists only in client keys
(`sessionKey(hostId, id)`, NUL-joined). The invariant every change here is
measured against: with no remotes configured and no token set, behavior is
exactly single-host pi-dish.

Fleet transport is authored in `src/core/remote-hosts.ts`; access, relay and local
terminal endpoint policy lives in `access-handlers.ts`, `relay-handlers.ts` and
`terminal-handlers.ts`. Their generated `lib/` modules expose individual handlers;
`server-app.ts` keeps the original registration positions; `server-startup.ts` owns
upgrade dispatch, readiness and listener policy.
Raw API, public artifact and parsed comment relays remain separate policies.

- **Identity**: `GET /api/host` (always unauthenticated) → `{ hostId, label,
  version, capabilities }`. `hostId` is a uuid persisted once in
  `~/.pi/dish/host-id`; `label` is settings `hostLabel` else hostname.
  `capabilities` lists only what this build serves — **absent means
  unsupported**, clients hide the affordance (version skew across a fleet is
  the steady state, never version-sniff).
- **Opt-in auth**: `PI_DISH_TOKEN` env or `~/.pi/dish/token`, resolved once
  at startup. When set, `/api/*` and `/hosts/*` require `Authorization:
  Bearer` (sha256-digest `timingSafeEqual` — digests, not tokens, so length
  can't leak). EventSource/WebSocket can't send headers, so `POST
  /api/auth/ticket {purpose:'stream'|'terminal'}` mints 60s **multi-use**
  tickets (single-use would break EventSource auto-reconnect) accepted as
  `?ticket=` by the SSE route and terminal upgrade only. Exempt: `GET
  /api/host`, OPTIONS, static, `/share`, `/page`, the whole share-port
  listener. CORS (`allowedOrigins` in settings.json, exact match) is emitted
  **only when a token is configured** — CORS without auth would let any page
  on the network drive agents; the WS upgrade re-applies both gates by hand
  (browsers get no CORS veto on WebSockets). Its Origin check runs with or
  without a token: an auth proxy's cookie rides on a cross-site WebSocket too,
  so same-origin, `PI_DISH_PUBLIC_ORIGINS` and `allowedOrigins` pass, and a
  request with no Origin (CLIs, hub→peer hops) passes. `settingsForClient` never
  carries the token or allowlist; fleet/auth config is deliberately
  file-level, not UI/API-editable.
- **Fleet config** (`remotes` in `~/.pi/dish/settings.json`, re-read per
  call, invalid entries skipped): `{ name, url, token? }` = direct HTTP
  (peer token attached hub-side), or `{ name, sshDest, remotePort?,
  remoteHost? }` = lazy long-lived `ssh -N -L <sock>:...` unix-socket
  forward under 0700 `~/.pi/dish/run/` (system ssh binary, argv arrays,
  BatchMode + ExitOnForwardFailure + keepalives). `remoteHost` (default
  127.0.0.1) exists because real peers often bind a tailnet IP with nothing
  on loopback. Names are path segments — `^[a-z0-9][a-z0-9-]{0,31}$`.
  Probes memoize: 10s on success, `[3,4,8,16]s` ladder once down; ssh
  stderr is **classified to an enum and discarded** (it can carry keys),
  and forwards are reaped on close/SIGINT/SIGTERM. The proxy's own transport
  failures feed the same memo (`noteTransportFailure` — a peer HTTP status,
  401 or 500 included, is not a transport failure and never does). A host is
  **down** only once failed attempts *started* `DOWN_SPAN_MS` (8s) apart with no
  success between (`recordFailure`), so an event-loop stall, a Tailscale path
  switch or a burst lost together never marks it; until then probes answer with
  the last good descriptor and the hub re-probes on its own. A probe the host
  itself refused (401, not a pi-dish) counts at once. Transitions log one
  `[hosts] {event,host,failures,spanMs,code}` line. A peer
  cached as down short-circuits to an instant 502 instead of dialing
  (`reachability()`, a pure cache read): a sleeping tailscale machine
  black-holes the connect, so every request would otherwise burn a connect
  timeout. `relayToHost` rides out a pause: any request is redialed while its
  connection never opened (nothing is written before that); after that only
  a read on the `REPEATABLE_READ_RE` allowlist gets one duplicate, and a write
  reports `outcome: 'unknown'`. An `/api/hosts` row for a host that has never
  answered this hub and is not down has `unconfirmed: true` beside
  `reachable: false`; a row without a hostId must never look usable to a browser.
  Success only clears the failure count after `STABLE_RESET_MS` (30s) of
  continuous reachability — a flapper must keep climbing the ladder, not
  reset it to the 3s rung on every brief recovery.
- **Hub-deployed hosts** (`{ name, sshDest, deploy: true, remotePort? }`,
  `remote-hosts.ts` + `host-bundle.ts` + `host-entry.ts`): the hub owns the
  far pi-dish. `hostBundle()` esbuilds `lib/host-entry.js` with every npm
  dependency into `lib/pi-dish-host.js` (native `node-pty`/`fff` and esbuild
  stay external), beside plain copies of `lib/*.js` (bridge extensions import
  some), `extensions/`, `skills/` and `package.json`, once per process under
  `~/.pi/dish/host-bundle/<content-hash>/`. The forward's ssh command is
  `hostLaunchScript()`: exit 97 → tar upload to `~/.pi/dish/host/<hash>/`
  (marked `.complete` only once whole), 98 → install the hub's `vapid.json`
  if the far side has none, 96/95 → node/tmux missing (classified
  `host_node_missing`/`host_tmux_missing`). Otherwise it links install.sh's
  discovery paths (pi bridge, skills; OMP's when `omp` exists) at the bundle,
  replaces a host left by a dropped session (pid file **and** bundle path in
  `/proc/<pid>/cmdline`), and execs with `HOST=127.0.0.1`,
  `PI_DISH_HEADLESS=tmux` (agents must outlive the host) and stderr to
  `~/.pi/dish/host/host.log`. The first stdin line is a fresh 32-byte hex
  token (never argv/env of the remote command), so other processes on the
  far loopback — any Android app — get 401; stdin EOF (session gone) is the
  host's SIGTERM. Ready = stdout `pi-dish running at` **and** the local
  socket. `request()` stamps `lastUse`; an unref'd 60s check closes the
  forward after `DEPLOY_IDLE_MS` (10 min) unless `/api/sessions` shows a
  turn or ask pending, and a closed forward is not a failure (no backoff),
  so the next request redeploys cold. Termux defaults (PREFIX, TMPDIR, PATH,
  termux-exec LD_PRELOAD) apply only when `/data/data/com.termux` exists.
  There the launch also refreshes the bundle's `satellite/watchdog`
  (generated in `host-bundle.ts`) into `~/.pi/dish/satellite/`, links it as
  `~/.termux/boot/pi-dish-satellite`, and schedules it as JobScheduler job
  33330 every 15 min (persisted) when its content changed. The scheduler call
  is detached under `timeout 30` because termux-api hangs without the
  Termux:API app; only success writes the `scheduled` marker. The watchdog
  only keeps sshd up: with an enabled termux-services sshd (no `down` file)
  it starts the runit supervisor, which neither runner (not login shells)
  has; otherwise pgrep/start a plain sshd. Never both, or runit's sshd loops
  on the bound port. The hub can only reach a phone whose sshd is listening.
- **Proxy**: `GET /api/hosts` = self entry + per-remote probe results
  (parallel, bounded ~3s). `/hosts/:name/api/*` streams both directions
  unbuffered (the only exception: the tiny JSON bodies the fleet-artifact
  hook must read), forwards an allowlist of request headers (never caller
  cookies, `Authorization`, `host` or `origin`), attaches the peer credential,
  returns only allowlisted response headers (`RELAY_RESPONSE_HEADERS`: body
  framing, ranges, caching, downloads and the peer's own CSP/referrer
  restrictions, CSP and Vary appended to the hub's own; never Set-Cookie,
  Location, HSTS or CORS; a relayed 101 only the WebSocket handshake headers).
  The hub adds `nosniff` to every relayed reply and `Content-Security-Policy:
  sandbox` to every API reply except a full `200` GET of a single `video/*`
  type (Chrome leaves a sandboxed video document unloaded; a 304 or 206 is
  never exempt, since revalidation keeps the cached body but takes the new
  CSP), so a peer's Raw file or export can never script the hub's origin; it
  is the browser-facing hub's protection, so deploy that hub first. The proxy
  is excluded from compression and `express.json`
  entirely. WS upgrades use the dispatcher constructed before listener binding;
  handlers claim or pass each socket in the existing order;
  the proxied terminal splices raw sockets and works with the hub's own
  terminal feature off. Proxy failures answer 502 with the same classified
  `reason` vocabulary `/api/hosts` uses.
- **Client**: effective hosts = self + `/api/hosts` fleet entries (runtime
  only) + user catalog (`localStorage['pi-dish-hosts']`, validated by
  `sanitizeHostCatalog` in `src/browser/host-catalog.ts`), deduped by hostId —
  the same peer reachable two ways is one host. All API touches go through `apiFetch(host, path)`;
  sessions carry `host`, stamped only by the four state writers. A *download*
  is the one API touch that isn't a fetch: session export
  (`exportSession`) resolves the owning host and navigates to
  `host.base + path`, because a bare path would resolve against the hub's
  origin, where a peer's host-local session id doesn't exist. It stays a
  navigation while the host needs no bearer — that streams the attachment to
  disk (a long transcript exports to tens of MB) and is what a tokenless
  cross-origin peer requires, since CORS is only emitted with a token. A token
  host has no choice but `apiFetch` + `downloadBlob`, naming the file with
  `filenameFromContentDisposition` (helpers.js — the header comes off the wire,
  so it is reduced to a bare basename). Any new download must follow that
  split, never `window.open` of a bare path. The other non-fetch API touches
  are element-driven: `<img src>` for transcript and file-viewer images, the
  file viewer's Raw `<a href>`. Those resolve through `hostAssetUrl(host,
  path)` for the same reason — a resource URL the messages/file route emitted
  is relative to the *owning* host, and rendered verbatim it 404s against a
  hub with no such session. Token hosts stay unauthenticated there (an
  element sends no header and the 60s ticket outlives neither a lazy image nor
  a reopened tab), exactly as they are on a self host today. Sidebar
  polls fan out per host (`Promise.allSettled`, per-host sequence guards,
  render as results land — never gate on the slowest host); an unreachable
  host keeps its last list dimmed with an "unreachable" chip and degrades
  only its own rows. Every fan-out request carries a deadline
  (`apiFetch(host, path, { timeoutMs })` → `AbortSignal.timeout`,
  feature-detected; sessions/search/usage 20s, `/api/hosts` 10s, `/api/host`
  8s) — a sleeping tailnet peer black-holes TCP, and an undeadlined request
  there holds one of the origin's six HTTP/1.1 connections for minutes while
  everything queues behind it. Streams, transcripts and file reads never pass
  one. `src/browser/host-session-loader.ts` owns single-flight polls and cached
  rows per host: an identical wire query/scope for the same captured endpoint
  joins an in-flight request instead of stacking another one. The joiner refreshes
  the existing request owner's fan-out sequence/query, so its response can still
  publish for the newest fan-out. A different query, scope, routing endpoint or
  token starts a new request. Unique owner identity rejects retired completions,
  including after a host is removed and re-added; an old 401 cannot overwrite a
  newer request's successful connection state. The app retains fan-out selection,
  indexing timers and unread bookkeeping before the state writer renders rows.
  Periodic sidebar and indexing polls pause while the document is hidden;
  the existing visibility-return refresh resumes them and joins any request
  already in flight. Identical display inputs reuse a caller-owned sidebar
  projection, including its card markup. Selection, unread state, host health,
  query/pin changes and relative-time/cache-countdown boundaries invalidate it.
  Connection state and poll eligibility live in
  `src/browser/host-connections.ts`, including the pure `hostConnReduce`:
  the `[3,4,8,16]s` ladder, `blocked` sticky
  (401 ⇒ `blocked`, never retried — re-enter the token in the Fleet view's Hosts
  section), and a 30s reset hysteresis, so a *flapping* host keeps climbing
  the ladder instead of resetting it every cycle. The typed controller owns
  observations, seeding, token resets and pruning; its callback re-renders the
  Hosts section only when `state`/`error` actually changed. `app.js` supplies
  the effective host list through `src/browser/host-directory.ts`, which owns
  self/catalog/fleet state and source mutations. Its public views are readonly;
  catalog saves preserve unchanged source objects and explicit replacements
  retire them. `src/browser/host-discovery.ts` owns descriptor/fleet request
  lifetimes and refresh timing. The app supplies storage and rendering callbacks.
  Startup awaits only self identity before publishing sessions. Fleet publication
  does not block startup; newly identified hosts load independently. Explicit fleet
  refresh callers still await descriptor completion for capability-sensitive views.
  Saved-session restoration reads only its owning host (active, then history if
  needed) and checks the captured selection generation before selecting. Unrelated
  host requests cannot hold restoration or prevent polling from starting.
  Sidebar request progress names pending hosts; the global filter spinner covers
  only debounce, not the slowest remote. Query retirement clears old progress.
  `src/browser/host-settings.ts` owns the Hosts rows/form (mounted by the Fleet view), token/removal actions and add-host validation.
  Validation captures a view and attempt; form edits, resubmission and closing
  the Fleet view retire pending responses and body reads before they can publish.
  Mount/unmount and row replacement dispose their listeners. Peer requests capture the originating
  catalog object and endpoint, so a removed/re-added host, changed token or newer
  request retires the old success/failure. Fleet/self request sequences also
  prevent older responses from replacing newer identity or fleet results. A fleet entry
  the server already probed `reachable:false` seeds
  that state on load (`seedHostConnFromFleet`, never overwriting a state this
  client observed itself), so a page load no longer pays one full hang per
  sleeping peer before its own backoff exists. Workspace group keys are host-qualified
  (same cwd on two hosts must not merge); the workspace view sections by
  host and everything else chips (see Sidebar behavior). Search fans out and merges on
  `searchScore` (shared scoring ⇒ comparable); usage merges through pure
  `mergeUsageSummaries` (helpers.js — a single payload passes through
  untouched; per-host top-20 truncation makes merged deep tails
  approximate). Both views render **progressively**: each host folds into an
  accumulator and re-renders the whole (idempotent) view as it settles, so
  the slowest peer never gates the fastest one's results, with the still-out
  hosts named in a quiet `usage-notice` beside the "did not answer" one.
  `applyHostTerms` and the scope accounting run on every partial render — a
  partial result must not bypass the grammar — and the final settle keeps
  today's behavior exactly (error state only when no host answered,
  `indexing` repolls armed there). On one host the first settle is the final
  render, so nothing above shows. Client storage that keys sessions uses composite keys with
  a one-time flagged migration (`pi-dish-keys-migrated`). The `host:` filter
  term is client-evaluated (`hostLabel`, stamped by the state writers,
  falling back to the hostId) and `stripQueryField`'d out of every query and
  scope before it goes on the wire — a server would match it against nothing
  and answer empty; positive host terms prune the fan-out instead.
- **Agents**: the peer-sessions skill talks to its *own* server only —
  `hosts` lists the fleet, `--host <name>` prefixes `/hosts/<name>` on any
  command, `PI_DISH_TOKEN` adds the bearer. Spawns always attribute the
  caller as `<hostId>:<sessionId>`, qualified with the caller machine's own
  `~/.pi/dish/host-id`, so attribution is right even when `PI_DISH_URL` names
  another host. The receiving server strips its own host id (in the route and
  when reading the sidecar) and validates that id locally; it accepts a
  foreign host-qualified id **without local validation** (advisory provenance
  grants nothing). The CLI drops refused provenance once and spawns
  unattributed, saying why on stderr.
- Mixed content is planned around, not fought: an HTTPS entry point can't
  fetch plain-http hosts — either enter over http, put `tailscale serve`
  /cloudflared in front of each host, or use the `/hosts` proxy (same
  origin). See TASKS/multi-host.md for topology rationale.

## Web Push and the installable app (src/core/push-notifications.ts, src/browser/push-notifications.ts, src/browser/service-worker.ts)

Per-host push keeps the fleet rule: no hub-side aggregation. The device creates
one subscription with the **serving host's** VAPID public key (`GET /api/push`)
and registers it (`POST /api/push/subscriptions {subscription, publicKey}`,
upsert by endpoint) with every effective host whose descriptor advertises
`push`. A host whose key differs answers 409 rather than storing a subscription
it can never sign for; keys live in `~/.pi/dish/vapid.json` (generated `wx`
0600 on first use, re-read per call, file-level like the token) and must be
copied across the fleet. `DELETE` unregisters; `POST /api/push/test` sends to
one registered endpoint and 404s when it is not (or no longer) registered.

Triggers are sampled, not event-subscribed: every 3 s (unref'd, skipped while
the subscription store is empty) the notifier reads `getActiveSessions()`,
whose `turnInProgress`/`askPending`/`compacting` come from bridge registry
entries without a socket client. `sessionTransitions` is the pure rule: the
first sample after subscriptions appear is a baseline; `finished` needs a
working session idle for `FINISHED_IDLE_SAMPLES` (2) consecutive samples;
`waiting` is the rising edge of `askPending`; a vanished session reports
nothing. Agent-launched peers (launch provenance) are skipped. Payloads are
`{kind, title, body, hostId, sessionId, tag}`; `tag` is `hostId:sessionId`
and the push `topic` is its hash, so an offline device collapses to the latest
state. A created review sends kind `review` (with `reviewId`) under its own tag
`hostId:review:sessionId`, so a session's reviews replace each other but never
its `finished`, which always rings. A private session's
review names neither session nor review (`sessionId: null`, tag
`hostId:private-review`).
Gone (404/410) endpoints are pruned only after `GONE_GRACE_MS` (10 min)
since registration: FCM answers 410 for subscriptions it has not finished
provisioning, and pruning then would silently drop a working device.

Browser: `pushNotifications.mount()` registers `sw.js` (scope = app directory)
on secure origins and listens for `pi-dish-open-session` messages; `sync()` runs
on self/peer identification and registers with hosts not yet `on` this page
load. Device opt-in is `localStorage['pi-dish-push']`. The worker suppresses
non-test notifications while any pi-dish window is focused and visible; a click
focuses an existing window (posting the session and any `reviewId`) or opens
`./?openHost=…&openSession=…[&openReview=…]`. A named review opens the review view
(either way); otherwise startup writes the session into the saved-session key before
`restoreSavedSession`. The worker has **no fetch handler and no cache**
on purpose — regenerated scripts must never be served stale. It is typed with
local worker interfaces because the browser program's lib is DOM, not
WebWorker. `manifest.webmanifest` and the PNG icons are static assets.

## Fleet view and host health (src/browser/fleet-view.ts, GET /api/host/health)

The Fleet takeover (`.main.fleet-open`, boat button in the sidebar's views dock)
shows one card per effective host — live/working/waiting session and
subagent counts over capacity meters: CPU, memory, GPUs (utilization and
VRAM when present), and mounted local disk partitions — above
the fleet-wide controls that used to crowd the Settings modal (the Hosts
list/add form, Bounce agents, session recovery preferences). Settings keeps
device/display preferences and an "Open Fleet" pointer.

Capacity is deliberately **coarse and on demand, not monitoring**: no
history, no background sampler, no per-process accounting, no native
collector, no alerting. `src/core/host-health.ts` reads one snapshot per
request (shared for 2s across concurrent callers): CPU utilization is the
busy share of aggregate `os.cpus()` time since the previous snapshot when that
is 1s–5min old, otherwise a 250ms sample — so a viewer polling every 10s sees
a 10s window, not one noisy instant; memory prefers Linux `MemAvailable`
(`os.freemem()` counts page cache as used); `disk` keeps `statfs` of `$HOME`
(as `~`) for backward compatibility while `disks` enumerates mounted local
partitions (`/proc/mounts` on Linux, `df -kPl` on macOS, skipping virtual/snap
mounts and redacting `$HOME` prefixes to `~`); `gpus` reads NVIDIA GPUs via
`nvidia-smi`, non-NVIDIA Linux GPUs via `/sys/class/drm/card*/device` when
busy% or VRAM is exposed, and macOS accelerators via `ioreg`; load average is null on
Windows. The route adds this host's counts from the same active-only catalog
composition the sidebar's Active poll uses, and is advertised as the
`hostHealth` capability. The client fans out per capable host (client is the
aggregator) only while the view is open and the page visible, judges
staleness by its own receipt time rather than the host's clock, and never
shows guessed counts for an unreachable host.

The same numbers reach agents through `pi-dish-sessions load`
(`--all-hosts`, `--host`), because agents otherwise have no idea how loaded
their host is. This is groundwork for placing work on a less-loaded host; no
placement policy exists yet. If one is added, keep it advisory and in the
client/CLI (never hub-side fan-out), filter candidates by harness/project
availability before scoring, and include live-session load, not just CPU
and memory. The fleet's Prometheus stack is not a dependency: pi-dish hosts
include machines outside it, and each host must be able to describe itself.

## Fleet artifacts (lib/fleet-artifacts.js, /api/fleet-artifacts)

A hub fronts the fleet's shares and pages, but the content is generated live
from the **owning** host's disk, so the hub only keeps
`~/.pi/dish/fleet-artifacts.json` (shares.js rules): `{ token: { host, kind,
createdAt } }`, `host` being a remote *name* from the fleet map — a mapping is
reachability, never authority. `/share/:token` and `/page/:token(/*)` check
the local registries first and fall back to a stream proxy from the owner
(`PublicArtifactRelay.serve` in `src/core/relay-handlers.ts`), on the main app **and** the `PI_DISH_SHARE_PORT`
listener; that listener still mounts no `/api` and no `/hosts`. The owner's
404 on the token's own document (not on a missing asset under a live page)
prunes the mapping lazily.

A share or page created on *any* host is reachable through every host that
lists it as a remote, however it was minted (the peer's own UI, OMP's
`/shares/import` hook, the pages skill without `--via`). An unmapped token is
**discovered**: the host `HEAD`s the token's own document (`/share/<t>`, bare
`/page/<t>`) on each configured remote in parallel — skipping ones
`reachability()` holds down — and the first 2xx/3xx claim is recorded as a
mapping, then relayed exactly like a mapped token. No new peer endpoint, so
older peers answer. Every hub→peer public-artifact request (probe and relay)
carries `x-pi-dish-artifact-hop: 1`, and a host receiving it answers from its
local registry only — no mapping follow, no discovery — so hosts naming each
other stay at one hop. Bounds: concurrent discoveries coalesce per
`kind:token`; a token every probed peer definitely disowned is cached absent
for 30s (≤1000 entries; not after a transport failure or a skipped down
peer); at most 16 discoveries run at once (over that: 404, uncached); with no
remotes nothing is contacted. Tokens are ≥128-bit capabilities and only
fleet-map remotes are asked, so discovery reveals nothing serving doesn't.
`DELETE /api/fleet-artifacts/:token` ends public reachability without
touching the owner's copy by writing a `{ unmapped: true }` tombstone that
discovery never overrides; only an explicit record (proxied creation or
`POST /api/fleet-artifacts`) lifts it.

Mappings are also created explicitly, two ways. Through the proxy: a 2xx JSON `POST
/hosts/:name/api/sessions/:id/share` or `.../api/pages` is recorded and its
`url` rewritten to *this* hub's public form (`PI_DISH_SHARE_BASE_URL` here,
else null so the client builds from `location.origin` — the peer's own base
URL describes a front door the reader may not have). Buffering those two
small JSON replies (and the DELETEs that prune, which is why `DELETE
/api/sessions/:id/share` reports its `token`) is the *only* exception to the
proxy's byte-relay rule. For agents: `POST /api/fleet-artifacts {token, kind,
hostId}` resolves the hostId against the hub's own remotes' probed
descriptors — fleet-map membership is the authorization, and no arbitrary
input is ever probed. The pages skill's `--via <hub>` / `PI_DISH_PUBLIC_VIA`
drives that route through the agent's *own* server's `/hosts/<hub>` proxy, so
an agent never holds a hub address or credential.

Comments on a fronted page are the gotcha: the overlay is injected by the
owner but its relative `/api/page-comments/<token>*` calls land on the hub.
The hub routes any such call whose path token is fleet-mapped — and not a
local page — to the owner, so feedback files where the session's agent will
read it; the hub's own `pageCommentTransport` answers the sandboxed page first.
The session-wide `/api/comments*` routes are never relayed. A hub also
re-applies the artifact sandbox to every relayed page/share response, so an
older owner's unsandboxed page is still isolated on the hub (the overlay
script is the hub's own; an older owner does not answer its page-scoped
calls, so commenting there stays inert until it upgrades). The public
listener has no `/api` to answer, so it asks
the owner to skip the injection (`x-pi-dish-page-comments: off`) and keeps
serving raw, non-commentable page HTML.

## Anchored comments (lib/comments.js, /api/comments)

Out-of-band review feedback for the current agent, created from selected text
in the file viewer, selected hunk lines in the diff view, or selected prose in
a published HTML artifact. Storage is `~/.pi/dish/comments.json`, using the
same synchronous re-read + temp-file/rename pattern as pages/shares. Schema is
`{ id, sessionId, body, target, createdAt, acknowledgedAt }` (plus `updatedAt`
once edited); target kinds are
`file`, `diff`, and `page`, with a text quote/prefix/suffix or old/new line
range anchor. There is deliberately no lifecycle beyond open (`null`) and
acknowledged (timestamp).

API: `POST /api/comments`, `PATCH`/`DELETE /api/comments/:id`, and
`POST /api/comments/:id/ack` (the
session id is required in the ack body). Comment creation never calls a
session prompt/command endpoint:
the user explicitly tells the agent when to read comments. The vended skill
at `skills/pi-dish-comments/` bundles a Node CLI. Its normal discovery flow is
an unpaginated lightweight `list` (`GET /api/comments/index`) followed by
agent-selected `get <ids…>` groups (`POST /api/comments/get`); neither changes
state or requires earlier comments to be acknowledged. `ack`, `count`, and
`session` round out the CLI. It infers the active session by
matching process ancestry to the bridge registry. No pi tool is registered.

Open comments are visible where they were written, not filed away: the file
viewer marks each anchored quote (`mark.comment-mark`, found by flattening the
rendered DOM's text nodes so a quote may span several of them, with
prefix/suffix scoring picking between repeats), the diff view tints the
anchored rows (`.diff-line.comment-line`), published pages mark their own
prose, and each view header carries a quiet `💬 N` chip whose popover lists
every open comment — the fallback for one whose quote no longer anchors.
Clicking a mark reopens the composer in edit mode: `PATCH /api/comments/:id`
and `DELETE /api/comments/:id` (JSON `{ sessionId }`, same 404/403 guards as
ack, plus 409 once acknowledged — an acknowledged comment is the agent's
record of what it was told and stays immutable). Deletion is a two-tap arm.
The page overlay cannot use those session-wide routes: it runs inside the
page's opaque sandboxed origin. It talks to page-scoped routes instead —
`GET`/`POST /api/page-comments/:token`, `POST /api/page-comments/:token/:id`
(edit) and `POST /api/page-comments/:token/:id/delete` — which only see open
comments anchored on that page, take the session from the page registration
(never the client), and return `{ id, body, anchor, createdAt, updatedAt }`
without session id or filesystem target. The overlay's calls are
cross-origin (`Origin: null`), so they must work behind an auth proxy such
as Cloudflare Access: they send `credentials: 'include'` so the proxy's
`CF_Authorization` cookie (SameSite=None by default) rides along, and they
are never preflighted — only GETs and POSTs with a string (text/plain) body
and no custom headers — because the proxy answers a cookie-less OPTIONS with
its login redirect. `accessHandlers.pageCommentTransport` parses the
text/plain body as JSON and answers `Origin: null` with credentials for
these routes only, so no other API becomes readable to a page. The cost:
any opaque-origin document that knows a page token can use the viewer's
proxy session for that page's comments — the token remains the capability.
An Access application whose cookie SameSite is Lax or Strict withholds the
cookie from these calls, so commenting fails there. Keep any new overlay call
within those rules; `test/browser/page-isolation.spec.js` checks the cookie
and request shape. Page scripts share the overlay's document and therefore
its capability — commenting on their own page — and nothing more. The routes sit
under `/api`, so the bearer gate applies (with a token configured the overlay
stays inert, as before) and the public share listener never mounts them. A
hub fronting a peer's page relays these calls to the owner by the path token
(`relayHandlers.pageComments`).

Main-server page responses inject generated `public/artifact-comments.js` into HTML
(strict source: `src/browser/artifact-comments.ts`, rebuilt with `npm run build:browser`)
roots/indexes. Its shadow-DOM selection UI posts page-token anchors; the
dedicated public share listener continues to serve raw, non-commentable page
HTML. Published pages need a `sessionId` to route feedback; the pages skill
uses the comments CLI's session discovery when registering an artifact.

## File / directory fuzzy search (lib/file-search.js)

Backed by fff (`@ff-labs/fff-node`, ESM-only + native binary, loaded via
lazy dynamic import): one indexed `FileFinder` per project cwd (LRU pool of
4) powers `GET /api/sessions/:id/files?q=` for @-mentions in the prompt.
fff refuses to index `$HOME`, so `GET /api/dirs?q=` (the new-session cwd
picker) uses a cached depth-4 directory walk plus the shared fuzzy scorer
from `public/helpers.js` instead. Everything degrades to the walker when
fff is unavailable — never let a missing native binary break the UI.

`GET /api/dirs/children?path=` (`getDirChildren`) backs the new-session cwd
tree: expands a leading `~`, requires an absolute path (400 otherwise),
`readdirSync` directories-only excluding dotdirs and `SKIP_DIRS`, locale-
sorted, capped at 500, returning `{ path, dirs:[{name,path}] }`. An
unreadable/nonexistent dir degrades to 200 `{ path, dirs:[], error }` so the
tree never blanks.

Tokens that name a location (`/abs`, `~/x`, `./x`, `../x` — relative forms
resolve against the session cwd) skip fff entirely: `completePath()` does
shell-style completion (readdir the parent, fuzzy-match the partial
basename, dotfiles only when the partial starts with `.`), so @-mentions
reach anywhere on the filesystem without pretending it's indexable.
Suggestions keep the typed form (`~/` stays `~`-relative).

Client side: `@token` at the caret opens the file autocomplete (accept
inserts `@relative/path`; accepting a directory appends `/` and re-fires
the completion to drill deeper); the cwd input merges known session cwds
(starred, score-boosted) with live `/api/dirs` results.

## Diff view (lib/git-diff.js, GET /api/sessions/:id/diff)

The ± header button swaps the transcript for the session's uncommitted
changes — aggregated across **every** git repo under the session cwd, because
the user's workspaces are polyrepos (several checkouts side by side under one
agent cwd). `lib/git-diff.js` walks for repos (bounded depth/count, skips
node_modules-style heavies, doesn't descend into found repos), then per repo
parses `git status --porcelain=v2 --branch -z` and splits one `git diff HEAD`
(staged + unstaged in one pass) into per-file patches — `splitPatch` counts
+/− only inside hunks (an added line starting `++ ` must not read as a
header); untracked files get synthesized new-file patches (size-capped,
binary-checked). All git calls are execFile argv arrays with timeouts
(lib/tmux.js rules); failures degrade to an `error` field on the repo entry
or `gitAvailable:false` — one broken repo must not blank the view. The cwd
comes from the session, never the request, so there's no path input to gate.
Client: `.session-view.diff-open` hides transcript/composer/terminal in CSS
(`!important`, since several carry JS-managed inline display); rendering goes
through pure `renderDiffHtml`/`diffStatusClass` in helpers.js. Fetched on
open and ⟳ only — no polling. Closed by ✕ / Escape / session switch.
Inactive sessions can't reach it (the whole actions row hides for them).
Changesets of six files or fewer keep their patches inline and open by
default. Larger responses use `git diff --numstat -z` metadata and mark text
files `patchDeferred` without generating their patch strings; opening a file
fetches `/diff/patch` and renders only that patch. The server
keeps a short, four-entry aggregate snapshot cache so the patch comes from the
same view as its summary and so the patch route never passes client-supplied
paths to git. Preserve both the small-diff behavior and the lazy large-diff
browser assertions.

## Client session state (src/browser/session-state.ts)

`app.ts` creates one `sessionState` store through its `createSessionState` import
with host lookup and rendering hooks. `SelectionOwner` is exported by this typed
module and shared by the API adapter and model selector.
Its `sessions` (sidebar lists) and `currentSession` (a **detached copy** of the
selected entry) are written only by the store methods:
`setSessionLists` (validated list observations; folds the fresh
entry into `currentSession`), `setCurrentSession` (selection),
`patchSession` (rename, model switch and thinking level), `patchSessionActivity`
(turn/compaction activity), and `mergeCurrentSession` (a current ownership token
plus the decoded transcript patch from /messages responses —
current-session/header only, never the lists, whose name/model come from the
registry-aware poll). Each write re-renders the views it affects, so a
mutation can't leave sidebar and header disagreeing (the old "rename needs
F5" bug class). Read through `sessionState.sessions`/`currentSession`; never
mutate those snapshots elsewhere. The store is DOM-free and compiles into the
local `public/browser.js` bundle, which loads before `app.js`. Its callbacks retain the existing sidebar and
header rendering order; selection itself leaves rendering with its caller.

`advanceSelection()` invalidates prior work before a view reset, including
forced reloads and provisional spawn views. `captureSelection()` freezes the
host, id and generation; `ownsSelection(owner)` must hold before asynchronous
view writes. Transcript loads, catch-up, streaming retries and related-session
navigation carry the same captured owner through each round trip. A stale
owner cannot start a replacement transcript load or close the current stream.
Transcript metadata merges enforce ownership in the store and preserve both
identity fields. Composer/queue actions, file/diff guards, terminals, dialog
responses and bounce reconciliation use the same tokens. File/diff request
counters remain separate so a newer request inside one selection still wins.
The old `generation`/`ownsSessionView` interface is removed. Terminal state
retains its owner through ticket/reconnect paths; callbacks also check the
current socket instance so retired connections cannot write into a newer view.
A replacement socket becomes current before the old socket is closed, keeping
its close callback from scheduling another reconnect.

Resume, stats lifecycle actions and search-result navigation may refresh lists
after their request finishes, but can only reselect while their original owner
still applies. Search-result navigation uses `searchViewSeq` until it selects a
target, then captures that selection before awaiting transcript hydration.
Stats, shares/pages and comment callbacks retain their originating owner for
follow-up requests. Stats modal counters, file/diff request counters and comment
draft versions remain separate guards for work within the same selection. A
late missing-share response cannot prompt to publish after the user navigates
away, and delayed diff hydration cannot reopen an old comment editor.
Tree loads and branch completions retain their selection owner and modal
generation. A completed branch saves returned editor text to its originating
host-qualified draft; only the originating selection can reselect and reload,
even if its tree was dismissed while the request was pending. Reopening the
tree retires older branch completion effects so they cannot close the new view. Selection
changes dismiss tree/artifact overlays and model/thinking menus, and delayed
model catalog loads cannot reopen menus for the old selection.

Host identity is part of selection and mutation ownership. `findSession(id,
host)` never falls back to another host; without a host it prefers the selected
session's host and otherwise requires an unambiguous id. Async rename/model/
thinking updates capture the host and id before sending, then pass that host to
`patchSession`. Retained transcript DOM is keyed by `sessionRefKey(session)`;
force reload and session-switch invalidation must use the same composite key.

## Streaming pipeline

pi emits `message_update` on every delta, each carrying the **full message so
far** — intermediates are droppable. The path is:

1. Bridge extension broadcasts events over the session's Unix socket.
2. `src/core/session-stream-handler.ts` (`/api/sessions/:id/stream`) forwards them, coalescing
   `message_update` per connection (~50ms window, latest wins). The legacy
   split events (`thinking`/`tool_call`/`tool_result`) are gone — everything
   streams through `message_update`.
3. `public/app.js` queues the latest message and renders through
   `renderStreamingMessage()` — a throttled (~80ms) **incremental block-level
   renderer**: one streaming DOM element, one child per content block
   (`data-block-index`), and only changed blocks are touched. Completed markdown
   blocks retain their DOM; append-only frames lex and render the unfinished
   tail. Rewrites, late reference definitions and unsafe token boundaries
   fall back to a full render rather than changing markdown semantics.
   Scroll work coalesces into one selection-owned animation-frame callback;
   manual scrolling or retiring the stream cannot be overridden by an old frame.
   No outerHTML swaps, so `<details>` open state survives and markdown renders
   live mid-stream. `message_end` swaps the placeholder for the finalized
   render **in place and un-indexed**; the `turn_end` JSONL catch-up then
   replaces it with the indexed version (never gate that insert on other
   messages' indexes — an old check did, and streamed text vanished until
   catch-up).

Cumulative `tool_execution_update` snapshots follow the same latest-wins rule
per `toolCallId`, with a 50ms window implemented in `src/core/tool-event-stream.ts`.
The bridge applies it **before** serializing to its Unix socket; SSE applies it
again for RPC producers and older running bridges. Tool frames carry panel fields
and result `content` (including images), not harness-native result `details` such
as complete task-worker traces. The only details forwarded are an allow-list for
OMP `bash` (wall time, exit code, timeout, background job id), `wait` (job
rows, output capped at 8000 chars) and `eval` (cell status/timing and up to 50
host-tool status events of short scalar fields). Starts and completions remain immediate; pending
latest output flushes before completion/run-end, and session switches/disposal
cancel old timers. Transcript JSONL is unchanged. Bridge-side reductions take
effect when the harness next loads the updated extension; server-only updates
cannot reduce traffic already emitted by an older live bridge.

Working indicator: `setTurnInProgress` drives an elapsed-turn ticker
(`updateWorkingIndicator`); the header badge reads "Working 1:42 · Bash"
(current tool tracked via `tool_execution_start/end` in `runningTools`; the
mobile badge shows the timer only). Timing is client-side by design — opening
a session mid-turn counts from connect.

Extension UI (`extension_ui_request`: widgets, status badges, dialogs) is
per-session state. `BridgeSession` and `RPCSession` reduce admitted events through
`src/core/extension-ui-state.ts` before emitting them to listeners. Server
composition observes lifecycle, removes acknowledged dialogs and replays the
live maps into each new SSE connection; it does not maintain another reducer.
The harness process's own `uiState`/socket replay remains separate. The browser
wipes the rendered DOM on session switch (`clearExtensionUI`).
Widget collapse state is remembered per session+key across switches.
Status lines get their own strip under the header badges (`#extUiStatuses`,
`showExtStatus`), never a badge inside the badge row: a host status is a
sentence (OMP clips its goal line at 60 chars) and inside that flex row it
wrapped into a six-line block that doubled the phone header's height. The
strip is collapsed by default — one line, `text-overflow` ellipsis (which is
why the collapsed badge is `display:block`: the property doesn't apply to the
anonymous flex item a bare text node becomes) — and the ▾ opens it to the
full text, capped and scrollable on mobile, with the choice device-local in
`pi-dish-ext-status-open`.

Steering/follow-up queue (`queue_update`): pi does **not** route this event
through the extension runner (verified pi 0.80.3), so the bridge can't observe
it via `pi.on`. Instead the bridge patches `AgentSession.prototype`
(`subscribe`/`prompt`, guarded by a `Symbol.for` flag) to stash the live
instance into a global holder — global, not module-local, because pi's
`/reload` re-evaluates the extension but keeps the same AgentSession. From
there it `subscribe()`s for `queue_update` and broadcasts a merged queue (pi's
steering + follow-up arrays, plus any messages held during compaction). `POST
/api/sessions/:id/queue/cancel` (bridge `cancel_queued`) removes a
not-yet-delivered message by splicing pi's private `_steeringMessages` /
`_followUpMessages` **and** the agent-core `steeringQueue`/`followUpQueue`
arrays, then calling `_emitQueueUpdate()`. All of this is feature-detected and
version-sensitive: a patch/shape mismatch disables queue editing (clear error)
rather than breaking the bridge. The server replays `sess.queueState` (from the
bridge hello / last `queue_update`) into every new SSE connection, and forwards
delivered `role:'user'` `message_end`s mid-turn so a steer shows in the
transcript before the `turn_end` JSONL catch-up. Pi's `agent_end` closes only
one low-level run; the bridge keeps the session busy and forwards
`agent_settled` as the final-idle boundary after queued messages, retries, and
compaction recovery finish.

Scroll pinning: streaming only follows while the viewport is near the bottom
(`isPinnedToBottom`, 80px threshold). Sending a prompt or hitting
jump-to-bottom sets `followStream`, which forces following regardless of
scroll position — needed on mobile, where the keyboard resizing the container
silently un-pins. Only a deliberate gesture (wheel/touchmove/mousedown on the
feed) clears it; programmatic or layout-driven scroll shifts must not.

## Tests (test/)

`npm test` is `scripts/run-tests.js`: it re-spawns `node --test test/*.test.js`
through `sanitizeTestEnv` (`test/test-env.js`) instead of running the runner
directly. The suites are normally started from the shell that also runs the
real deployment (`scripts/pi-dish-tmux.sh` exports `HOST`, `PORT`,
`PI_DISH_SHARE_PORT`, `PI_DISH_URL`, a token…), and inheriting that binds the
test server to a tailnet address while suites fetch loopback, or collides its
share listener with the live one — ~150 tests failing as `fetch failed` /
`EADDRINUSE`, none of it real. So every `PI_DISH_*` var is stripped except
host-binary/opt-out knobs (`PI_DISH_*_COMMAND`, `PI_DISH_SKIP_INTEGRATION`,
`PI_DISH_REAL_*`), `HOST`/`PORT` are pinned to `127.0.0.1:0`, and a
user-installed `bun` (`$BUN_INSTALL/bin`, `~/.bun/bin`) is put on `PATH` when
nothing named bun is resolvable — a non-login shell otherwise fails the whole
OMP-bridge fixture with `spawn bun ENOENT`. Sanitizing happens once, in the
parent: not via `NODE_OPTIONS`, which would re-enter it inside spawned
pi/omp children and strip the bridge's own `PI_DISH_SOCKET_DIR`/
`PI_DISH_SPAWN_TOKEN`. Suites set the knobs they want *after* that, as they
always did; `test/test-env.test.js` defends the rules, and the in-process
boots (`test/ui-smoke.js`, `scripts/readme-shots.js`,
`scripts/test-real-lineage-harnesses.js`) call `applyTestEnv()` first.
Extra args pass through: `npm test -- test/server.test.js`,
`npm test -- --test-name-pattern=subagent`.

The suites (`test/*.test.js`):
- `test/server.test.js` — boots `server.js` with `HOME` pointed at a temp dir
  containing a fixture JSONL and exercises session listing, message
  pagination (`limit`/`before`/`after`), `/search`, `/stats`, request
  validation, cache revalidation after JSONL appends, share links, and SSE
  extension-UI replay (fake bridge socket).
- `test/rpc-session.test.js` — the headless RPC backend end to end:
  `PI_DISH_PI_COMMAND` points at `test/fixtures/fake-rpc-pi.js`, which speaks
  pi's real `--mode rpc` stdio protocol and logs every command it receives,
  so tests assert both HTTP outcomes and what pi was asked (spawn/resume,
  prompt→SSE→JSONL round-trip, mid-turn auto-steer, abort via `agent_end`,
  slash-command emulation, dead-child pruning). Teardown must kill spawned
  RPC children or the test process never exits.
- `test/tmux.test.js` — real tmux on a throwaway socket; `fake-pi.js`
  performs the registry handshake. `test/terminal.test.js` — real PTY + WS.
  `test/bridge-session.test.js` — socket protocol guards.
- `test/pi-bridge.integration.test.js` — **the pi-upgrade canary**: spawns the
  real **host** `pi` (via `getPiLaunchSpec()`, skip-if-absent; a bare `pi`
  under `npm test` would resolve to the bundled node_modules/.bin shim — the
  96c6e20 bug class) with the real `extensions/pi-dish-bridge`
  in a temp HOME whose `models.json` routes `fakeprov/fake-model` to an
  in-test fake Anthropic `/v1/messages` SSE server (a HOLD marker in the
  prompt pins a turn open). Covers the seams every other suite fakes: bridge
  registration, a real agent turn end to end, `queue_update` via the
  AgentSession prototype capture, `cancel_queued`'s private-array splice, and
  `navigate_tree` self-priming its command context (the bridge's own
  `/dish-prime` through the captured AgentSession's `prompt()`, no external
  prime path). It also asserts the npm-installed pi package
  version equals the host pi's, so `npm test` goes red when a host upgrade
  leaves `lib/pi-sdk.js` (share export, branch summaries, model registry)
  running a stale SDK against the host's session files — fix with
  `npm i @earendil-works/pi-coding-agent@<host version>`. A green run after
  bumping pi means the version-sensitive bridge internals still hold.
- `test/helpers.test.js` — unit tests for `public/helpers.js`, the pure
  frontend helpers (escaping, formatting, filtering, fuzzy match, mood).
  Helpers are plain script globals in the browser and CommonJS exports in
  node; anything DOM-free that app.js needs belongs there, with a test.
- `test/session-files.test.js` — unit tests for the JSONL parsers and their
  file-stamp caches and replacement/append/truncation freshness in `lib/session-files.js`.
- `test/file-mention.test.js` — unit tests for `lib/file-mention.js`
  (mention → path resolution through tool calls, containment, viewer reads).
- `test/stt.test.js` — unit tests for `lib/stt.js` (config resolution and its
  env overrides, the MIME→filename map, upstream error shapes, and
  `transcribe` against a `fetchImpl` stub: multipart parts, bearer
  presence/absence, classified transport failures).

Shared test helpers that aren't suites (e.g. `test/sse-reader.js`) live
outside the `*.test.js` glob.

Server behavior changes should extend these; UI changes need the smoke test
or manual CDP below.

## UI testing (browser, CDP)

UI changes are validated with the repository-pinned Playwright and Chromium.
Run `npm ci` and `npm run test:browser:install` once, then `npm run test:browser`
for isolated regressions, `npm run test:ui:scenarios` for extracted features
with fresh fixtures, or `npm run test:ui` for the full integration smoke.
Use `npm run test:ui -- --scenario mobile` to run one extracted feature.
The CI/tooling matrix and refactoring coverage map are in [docs/testing.md](docs/testing.md).
`CHROME_BIN` optionally points at a local Chrome binary. Focused tests live in
`test/browser/` and retain traces/screenshots on failure; see README.

- To get a live session in the list without a real pi session, register a fake
  bridge entry: create a Unix socket server plus a JSON file in
  `~/.pi/dish/sessions/` with `{ sessionId, socketPath, pid, cwd, name, model,
  contextUsage }`. The registry prunes entries whose pid is dead or socket is
  missing, so keep the fake process running for the duration of the test and
  delete the JSON on exit.
- Assert against the DOM (`.session-item`, `.workspace-group-header`, tab state)
  and capture screenshots; also watch `pageerror`/console errors. Chrome
  occasionally logs a flaky favicon 404 — ignore it.
- Gotcha: playwright's rAF-polled waits (`waitForSelector`/`waitForFunction`)
  on this real-Chrome headless can miss elements that exist only ~200ms if
  they appear a while *after* the wait starts (bisected: the smoke turn's
  streaming placeholder is caught with the fake tool phase at 150ms but
  missed at 450ms, with identical DOM timelines). Don't stretch fake-bridge
  delays to widen assertion windows; make assertions event-driven instead —
  emit bridge events and let the *test* decide when the state ends, like the
  working-indicator section does.

This pattern is codified in `test/ui-smoke.js` (`npm run test:ui`): it boots
the server against a temp HOME, registers a fake bridge session whose socket
answers `get_commands`/`get_available_models`/`prompt` and, on `prompt`,
streams a whole turn (`turn_start`, `message_update` deltas, JSONL append,
`message_end`, `turn_end`) so the real SSE → streaming-renderer → catch-up
path is exercised end to end, plus the mobile hamburger/drawer flows. Extend
it for integration flows; add independent regressions in `test/browser/`
when a fresh context and small fixture make the failure easier to isolate.

## Terminal (lib/terminal.js, PI_DISH_TERMINAL=1)

The PTY pool is authored in `src/core/terminal.ts` and the local upgrade endpoint
in `src/core/terminal-handlers.ts`; regenerate both runtime modules with
`npm run build:core`. Native node-pty loading remains optional and catchable.

Opt-in feature (flag + node-pty must load — degrade gracefully like fff,
never let the native module break the server). One persistent PTY per pi
session, spawned at the session cwd, shared by all WebSocket clients on
`/api/sessions/:id/terminal` (upgrade handler registered only when enabled;
`GET /api/config` tells the client). `?mode=tmux` swaps the shell for a live
view of the pane the session's pi runs in (`locatePiPane` +
`tmux.attachPaneArgv`): the PTY runs a **grouped** tmux session
(`new-session -t <owner>`, `destroy-unattached on`, pi window/pane
selected) — never a bare `attach`, which would drag the user's desktop
client along on every window switch — keyed `<sessionId>:tmux` so shell and
pane view coexist, with `$TMUX` stripped from the PTY env (a server itself
inside tmux couldn't nest the attach otherwise). This is also the only way
to *see* hidden headless-spawn TUIs. No locatable pane → an `error` frame
and a 1011 close, which the client shows in the panel status (the ⇆ mode
button in the panel header switches back; last mode persists per session in
`localStorage['pi-dish-terminal-mode-<id>']`). The attach frame carries
`tmuxPrefix` (`tmux.getPrefixKey`), which surfaces as an extra-keys-bar
button sending the prefix byte (`tmuxPrefixSeq` in helpers.js — null for
unmappable prefixes hides the button). The PTY outlives sockets on purpose —
phones drop the connection on every screen lock — with a ~200KB ring buffer
replayed in the `attach` frame (client resets the emulator before writing
it) and a 15-min idle kill that needs *both* no clients and no output for
the full window (a detached shell still printing is a running build — the
timer re-arms for the remaining silence). A `restart` WS frame kills and
respawns the shell carrying attached sockets over (⟳ in the panel header;
frame handlers look the terminal up per message, never close over it, so
input follows the new PTY). Client side:
the feature is gated per **owning host**, not per entry host —
`hostSupportsTerminal(entry, appConfig)` (helpers.js) reads the advertised
`capabilities` of the host that owns `currentSession` (absent capability ⇒
unsupported ⇒ button hidden, per the fleet rule), falling back to this host's
`/api/config` only for self, so a peer's terminal is reachable from a
terminal-less entry host and a peer that lacks one never shows a button whose
WS connect would fail (the WS URL and ticket already follow the session's
host). xterm.js + fit addon are vendored UMD globals and loaded only when the
user opens a terminal; `openTerminal` awaits the one-shot
`terminalAssetsPromise`. Merely enabling terminal support or selecting a
terminal-capable session transfers no xterm assets. Its theme is built from the `:root`
tokens in `terminalTheme()`, mobile extra-keys bar with a ctrl latch that
rewrites the next key in `term.onData`. The panel's top edge is a drag
handle (`initTerminalResize`; pointer capture, so no document listeners;
`touch-action: none` or mobile browsers claim the gesture for scrolling) —
the height persists as a % of the session view in
`localStorage['pi-dish-terminal-size']`, applied as inline `flex-basis` in
`openTerminal()` over the 45%/52% stylesheet defaults.
`vendor/nerd-symbols.woff2` (+
LICENSE) is committed directly, not generated by build-vendor: a
symbols-only Nerd Font appended to xterm's fontFamily so p10k/lsd prompt
glyphs don't render as tofu on phones; `openTerminal()` preloads it via
`document.fonts.load` before first paint, and it's deliberately not in
`--font-mono` (only the terminal justifies an unconditional 1.2MB download).
The UI text stacks (`body`, `.session-item-name`) lead with a second face,
`'Nerd Symbols Text'`, over the same file but `unicode-range`-limited to
private use, so Nerd-preset harness titles (U+F0001… Material icons) render
and the file downloads only when such a glyph is shown. It must lead the
stack: Chrome on Linux draws tofu from Ubuntu rather than falling through. Keys typed in the panel must not
trigger app-level shortcuts — the document keydown handlers bail on targets
inside `.terminal-panel`. Test gotcha: a configless `$HOME` makes zsh run
`zsh-newuser-install` inside the PTY, which eats the first line of input —
fixtures write an empty `.zshrc`; test markers use arithmetic
(`$((40+2))`) so the echoed input can't satisfy output assertions.

## Sidebar behavior (public/app.js)

Each row is a **three-row card** (`renderSessionItem`): title + last activity;
model + context; host chip + harness badge + cwd. The model is `shortModelName`
(bare slug, full ref in the `title`), and the context readout is *one* number —
percent, or absolute tokens when `pi-dish-sidebar-context-metric` says so — with
the warning/critical color still derived from the percent either way. The
message count and the old percent-plus-tokens double readout are deliberately
gone: the card is scanned, not read. The host chip and cwd keep their existing
gating (pinned/Recent/search rows only — inside the workspace tree the group and
host-section headers already carry both).

The sidebar header carries only the wordmark and the controls that carry
state: Reviews (count badge), Vault (pending/grant badge) and Private sessions
(eye, cyan while shown); the wordmark must stay on one line at the 220 px
minimum. Places — usage, fleet, routines (capability-gated), skills and
settings — sit in the labelled `.sidebar-dock` above "+ New session"; the open
view's button gets `aria-current="page"`, derived from `.main`'s `*-open` class.
New-header sizing rules are scoped to `.sidebar-header-compact`, because an old
cached page can be served the current stylesheet. On a phone the session header
and empty state also show Vault while a request waits, and ☰ carries a cyan
pip while private sessions are shown.
The theme picker moved into the settings modal; the all-sessions search and
Refresh sit in the filter row next to the input they act on (the `.searching`
spinner's `right` offset has to clear the three trailing buttons). The right edge is
a drag handle (`initSidebarResize`, `#sidebarResizeHandle`): pointer capture
like the terminal handle, width persisted in **px** in
`pi-dish-sidebar-width` (px not %, since useful sidebar width is a function of
the titles in it, not the viewport), clamped to [220px, half the viewport],
double-click to reset, and hidden + overridden at the mobile breakpoint where
the drawer owns its own width.

The session list defaults to the **Active** filter (live sessions only, count
badge in the tab). The **All** tab merges active + historical sessions, grouped
by workspace cwd; historical ones get the `.session-item.inactive` dimming.
Polls on the Active tab request `?active=1` — the server skips the historical
session-tree scan and the client keeps its previously fetched `previous` list.
Cold load does the same; it fetches history only when restoring a saved
inactive session or when the user opens All.

Routine-invoked sessions are **automation runs**, and every cron tick is one —
so inactive ones stay out of the All tab and out of typed searches unless the
query (or an active scope) affirmatively asks: a positive `is:automation`
grammar term or a positive `routine:name` field term
(`queryAsksForAutomation`/`isAutomationSession` in helpers.js — negations and
plain terms never lift the default). A *live* routine session stays visible
everywhere; it is real work in flight. The hiding is render-time only
(`renderSessions` narrows `showing` into `visible`): the rows remain in the
`sessions` state, so selection, `#` refs, cold-load restore, related-chip
navigation and the search facets keep working, and a quiet "N automation runs
hidden" note (same style as the scopes note) is the audit trail. `/api/search`
applies the same rule server-side behind `hideAutomation=1` — sent by the
advanced-search takeover, honored *before* scoring and the 100-result cap so
the cap is never spent on rows the client would drop, and reported as
`hiddenByAutomation` — while API/CLI consumers keep the inclusive default
(`view=client` contract; `scope=` asking counts as asking).

The Active tab also shows the **live subagents** of those sessions (see the
nested-discovery section): they arrive as the response's `children`,
`mergeLiveSubagents` folds them into the kept `previous` list — they are
historical rows in every other respect — and `renderSessions` admits the
`subagentLive` ones on that tab, undimmed with the static live dot. Clearing
the flag on rows the server stops reporting is what retires a finished
subagent without waiting for a full refresh; a fleet host too old to send
`children` simply contributes none. The count badge stays a count of
*controllable* sessions.
Every browser list request also sends `view=client`, which removes raw
session-file, native-route/profile, and unresolved-parent metadata from the
wire while keeping the default API shape intact for CLI/API consumers; older
fleet hosts safely ignore the additive parameter.
Within a workspace node, child folders render before the node's own sessions
(file-manager order, `renderWorkspaceNode`). Session list rows carry advisory
`parentId`/`parentSource` hints resolved from native `parentSession` first, then
the pi-dish launch sidecar; `familyParentId` is emitted only after the resolved
parent is confirmed in the same cwd and survives filtered child-only results.
`buildSessionFamilies` groups a child only when its parent is present and has the
same cwd; the parent stays first while the whole
block sorts and enters Recent buckets by the newest activity anywhere below it.
Families default collapsed, with explicit expansions persisted in
`pi-dish-expanded-session-families`; search remains flat.
Clicking a workspace group header collapses it — sessions hidden, group kept
in its recency slot (`groupByWorkspace`/`buildWorkspaceTree`, helpers.js;
`groupFamiliesByWorkspace` in the renderer). Collapse state never reorders the
tree, so the clicked header stays where the user's scroll position left it.

Multi-host only, and nothing below renders on a single host: the workspace
view groups into **host sections** (`.host-section`, `renderWorkspaceTrees`) —
one prominent heading per host (color dot, label, count, an
`unreachable`/`needs a token` note, collapse chevron) over that host's own
tree, self first then by label (`sortHostSections`, deliberately not recency).
A down host keeps its heading even with nothing to show, so
`hostOfflineNotesHtml` only covers hosts *without* a section (Recent, search).
Collapse shares the `pi-dish-collapsed-groups` store under a `host:<id>` key
(namespaced like `date:`), keeps its position, and surfaces the best
descendant signal on the heading. Inside a section the tree is exactly the
single-host one, so no node header carries a host chip; chips stay on Recent,
pinned, flat-search and spawn rows, and the Recent view stays interleaved
(it's a timeline). Three levels are meant to read at a glance: host heading
(13.5px/700, `--text`, hairline above) > workspace group header (11px mono,
muted) > session row.

Host color state and chip/dot rendering live in `src/browser/host-presentation.ts`.
Each host wears one color: `hostColorFor` resolves a `pi-dish-host-colors`
`{hostId:'#rrggbb'}` override first, else a `var(--chart-N)` slot from
first-seen order persisted in `pi-dish-host-color-order` (append-only, so
colors never shuffle; tokens, so auto colors follow the theme —
`assignHostColor` in `src/core/host-colors.ts`; CommonJS helper exports remain compatible). It rides as an inline `--host-color` on
chips and section headings, tinting a dot plus a `color-mix()` hairline; the
tint stays faint because liveness is still the status dots' job. The settings
Hosts rows carry the override editor: an `<input type="color">` seeded with
the *resolved* hex (`resolveColorToHex` probes a throwaway element, since
`var()` colors only come back as rgb) and a ↺ that deletes the override.
The 📌
on any family member pins the root and its descendants into the top "Pinned"
section. A root drag handle moves the whole family block (works on touch), with
move/up listeners on `document` because reinserting the wrapper releases pointer
capture. Workspace collapse and pin order persist in localStorage
(`pi-dish-collapsed-groups`, `pi-dish-pinned-sessions`); `renderSessions` bails
while a drag is live so the 10s poll can't rebuild the list mid-drag. Live rows also carry a quiet hover-reveal ✕ (always faintly
visible on touch) with a two-tap inline confirm — the armed/busy state lives
in module vars (`sessionCloseConfirmId`), so a poll re-render restores an
armed confirm instead of clearing it; the ~3s revert clears it.
Right-click/long-press on a session row opens a small context menu (one lazy
`#sessionMenu`, dismissed on outside click/Escape/scroll and by real list
re-renders — `closeSessionMenu()` sits inside `renderSessions`' html-changed
guard so the idle poll can't kill it): "Copy session ref" / "Copy session id"
via `copyTextToClipboard`. The ref comes from the pure `sessionRef(session,
host)` in helpers.js — bare `id8` for self (the self host entry carries a
`hostId` too, so the self check must come first), `name/id8` for a named fleet
host, `hostId:fullId` otherwise — and the stats modal shows the same ref as
its first Summary row.
Each item shows one status dot, best signal first: pulsing green
(`.session-item-status.working`, turn in progress), accent blue
(`.session-item-status.unread`, activity since the session was last on
screen — `isUnreadSession()` in helpers.js against the localStorage
`pi-dish-seen` map), or the static green `.live-dot` (All tab only). The tab
title carries the unread count (`(2) pi-dish`). Typed queries are server-side
on **both** tabs (`/api/sessions?q=`, plus `active=1` on the Active tab so the
historical scan is still skipped — matches metadata and message content via
the session index; content matches render their `searchSnippet` under the row
with the tokens marked), so a content match can't vanish on a tab switch. The
local metadata-only filter (`applyLocalFilter`) only bridges the debounce
window: `renderSessions` uses it until the lists reflect the typed query
(`listsQueriedFor`), then the server-filtered lists are authoritative. The
filter row shows a spinner from first keystroke until results land
(`setSearchBusy`), and `loadSessions` carries a sequence guard so a slow
stale response can't clobber a newer one.

While a query is typed the sidebar drops grouping (and the pinned segment —
pins are navigation aids for the unfiltered list) for **one flat
relevance-ranked list** of `renderSessionItem(s, { showCwd: true })` rows;
clearing the query restores the grouped views untouched. Ranking is
`scoreSessionMatch` in helpers.js, shared by client and server: each positive
plain token scores independently (name hit ≫ other metadata ≫ content, whose
contribution grows logarithmically from one occurrence and caps), so
distinct-keyword coverage beats repeating one keyword and recency is only the
tiebreaker. Field/date-only queries score 0 everywhere and stay
recency-ordered. The server attaches `searchScore` (it alone can count
transcript occurrences) and returns the list already sorted; the client
re-sorts by `searchScore ?? scoreSessionMatch(...)` so the interim
local-filter pass ranks on metadata alone.

Filter queries speak one grammar everywhere (`parseSessionQuery` /
`evaluateSessionQuery` in helpers.js, shared by `applyLocalFilter` and the
server's `matchSessionQuery`): `-term` negation,
`name:`/`cwd:`/`model:`/`id:`/`host:` field terms, `since:`/`before:` bounds
on lastActivity (`7d`/`12h`/`2w` or ISO dates), quoted phrases. `host:` is
the one client-evaluated field (see the fleet section). Negations and field
terms are **metadata-only by design** — only positive plain terms may match message content (and only they
justify the content read + snippet), so `-subagent` can't hide a session whose
transcript merely mentions the word. Unknown prefixes stay literal text.
Saved filters ("scopes") are server-global `savedFilters` in
`~/.pi/dish/settings.json` (PUT `/api/settings` is a partial update — budget
and filters can't clobber each other); which chips are *active* is
device-local (`pi-dish-active-scopes`). Active scopes apply client-side on
top of query/server results and stay applied across tabs/views until toggled
off — the "N hidden by scopes" note at the list's end is the audit trail, keep
it. Chips render under the filter input ("Save filter" appears while a query
is typed; deletion lives in the settings modal). The view toggle beside the
input switches All/Active grouping between the workspace tree and a Recent
view (`groupSessionsByDate` in helpers.js: Today/Yesterday/This week/Last
week/month buckets, `pi-dish-sidebar-view` in localStorage); Recent rows carry
the cwd hint, and collapsed date buckets keep their chronological slot
(collapse keys are `date:<bucket>` in the same `pi-dish-collapsed-groups`
store), like collapsed workspace groups.

Advanced search is a main-pane takeover (`.main.search-open`, usage-view
pattern and mutually exclusive with it), opened from the sidebar-header 🔍 or
the "Full search" chip that appears beside "Save filter" while a query is
typed. It speaks the **same grammar** — never fork the dialect — via `GET
/api/search?q=`: one flat result list over every session, ranked by the same
`scoreSessionMatch` as the sidebar (recency only breaks ties; a query with no
positive plain term stays purely recency-ordered),
each content match carrying up to four snippets plus a total occurrence count
(`buildSnippets` in helpers.js; windows never reach back into the previous
one). Metadata-matched sessions still get snippets when the positive tokens
occur in their content; only positive plain terms ever trigger the content
read. `is:active` is a grammar term (liveness test, not a substring; a typo'd
`is:` value matches nothing); so is `is:automation` (routine provenance — it is
also the affirmative ask that lifts the takeover's `hideAutomation=1` default,
as is any positive `routine:` term, in the query or the scope).
The facet row (date presets, workspace/model
selects sourced from the sidebar's session lists — not from results, or
picking one would empty the rest — a host select from the client's host list
when there is a fleet, and Active-only) is pure UI over the
grammar: facets rewrite the visible query text, which stays the single source
of truth. Active scopes filter results client-side with the same hidden-count
note. Click-through closes the takeover, selects the session (after a full
list reload if the sidebar lists don't currently hold it — selectSession
validates against them), and hands the positive tokens to the in-session
search so the reader lands on the match.

## Session/model API contracts

`src/core/session-api.ts` owns closed first-party session fields, restricted
mutation/activity/transcript patches, client projection and harness model
normalization. Browser ingress validates named fields and separates opaque extras;
`SessionEntry` retains the field contract through state and rendering. Client
projection preserves server Dates and omits private routing metadata. The module
also defines catalog and mutation response decoders consumed by
`src/browser/api-client.ts`, bundled directly into `public/app.js`. Regenerate it
with `npm run build:browser`. Features retain selection/view guards; the adapter
owns host resolution and typed reads/actions. `public/browser.js` remains the
independent factory test entrypoint and is not loaded by the production page.
These checks do not replace capability gates or lifecycle proofs.

## Model dropdown / scoped models

`src/browser/model-selector.ts` owns the dropdown DOM behind mount/update/dispose
and explicit owner-bearing actions. `session-controls.ts` owns query/edit state,
catalog writes, visibility and request feedback; its action adapter checks the
captured owner. Closing disposes the instance and removes its listeners. The
module is bundled into `public/app.js`; see [the evaluation baseline](docs/model-selector-baseline.md).

The header model dropdown mirrors pi's scoped-models feature (`/scoped-models`
in the TUI). pi's extension/RPC APIs expose no way to read or set a live
session's scoped set, so pi-dish works off the persisted form: `enabledModels`
patterns in `~/.pi/agent/settings.json`. `GET /api/models` annotates each
model with `enabled` (matcher `isModelEnabled()` in `public/helpers.js` —
exact ids, alias→dated-version prefixes, minimatch-style globs, `:level`
suffixes); the dropdown hides disabled models (the active model always shows)
with an "N hidden" footer. "⚙ Edit models" enters a checkbox switcher that
writes explicit `provider/id` ids back via `PUT /api/models/enabled` (all
enabled → field deleted), like the TUI's Ctrl+S persist. pi merges only its
own modified fields on save, so the external write is safe; running TUI
sessions pick the new scope up on next launch. Gotcha: edit-mode clicks
re-render the dropdown's innerHTML before the click bubbles to the document,
so the outside-click closer must treat detached targets as inside.

## Thinking level dropdown

`src/browser/thinking-selector.ts` owns the dropdown's DOM and listeners through
mount/update/dispose, with owner-bearing select/close actions. The app keeps
catalog loading, harness/model-supported levels, placement and API feedback.
Actions check the captured selection owner before reaching `selectThinkingLevel`.
Closing or changing selection disposes the module and clears its root.

Levels render as literal text in native buttons. An unlisted current level is
appended to a copied vocabulary for this view only; the shared Pi level list
must never gain session-specific values. Enter/Space use native button behavior,
and Escape requests an owned close. The existing desktop/mobile dropdown CSS
and outside-click policy remain with the shell.

## Prompt composer (public/app.js)

- **Layout**: every control lives in the field, and the *box* is the field:
  `.composer-box` carries the border, background and focus ring. `.composer-main`
  wraps a transparent borderless textarea above `.composer-tools` — attach and
  dictate on the left, then the context readout (`#sessionContext`, tap = stats)
  and Stop. `.composer-act` is a sibling column, not a child of the rail: Send
  when idle, Steer over Follow-up during a turn, aligned to the rail so the extra
  glyph grows up beside the textarea instead of resizing the box. There is no
  button row under the field; a phone had no width left for one. The rail is a
  real row, not an overlay: it was once absolutely positioned over reserved
  `padding-bottom`, but a textarea's padding scrolls with its text, so any
  mid-scroll position ran lines under the glyphs. Two invariants hold the
  readout still: Stop keeps its slot when idle (`visibility`, not `display`) and
  `.composer-act` is a fixed width in both states. `resize: none` — the native
  grip drew a light square inside the box, and `autosizePromptInput` (160px cap,
  text only) tracks the content. Glyphs are stroke SVG, muted until hover; Stop
  is the only coloured one, Send the only filled one, and the readout stays muted
  until its tier colours it. `test/ui-scenarios/mobile.js` asserts the geometry.
- **Attachments** (`src/browser/composer-images.ts`): paste, drop on
  `.input-area`, or 📎-pick any file (`#attachFileInput` has no `accept`, so
  phone pickers offer Files). PNG/JPEG/GIF/WebP, and other images that
  `createImageBitmap` decodes, become `ComposerImage`s: `prepare()` downscales
  to a 1568px long edge / JPEG re-encode before base64ing (phone photos are
  huge). Images ride the `images` field on `/prompt` and `/steer` (pi
  ImageContent: `{type:'image', data, mimeType}`); the bridge extension builds a
  content array for `pi.sendUserMessage`. A prompt may be images-only (empty
  message allowed when images present, server + bridge both handle it).
  `express.json` limit is raised to 30mb for this. User messages render image
  blocks as thumbnails with a tap-to-zoom lightbox (`img.msg-image`, delegation
  on document). Everything else stays a `ComposerFile` (a `File` plus name,
  type, size; a chip in the strip) until send: `composer-submit.ts` reads
  `GET /api/sessions/:id/uploads` (`maxBytes`) on the captured endpoint, then
  streams each file with `apiTransport.upload` (XMLHttpRequest for progress;
  `application/octet-stream`, name/type in the query so no body parser claims
  it) and appends each reply's `reference` line — `[Attached file: <abs path>
  (<mime>, <size>)]`, formatted once in `src/core/attachment-text.ts` — to the
  message. Uploads run after the composer is cleared; failure restores the
  whole payload, and a second send waits while one is in flight. Text is the
  only carrier, so every harness reads the file with its own tools.
  `upload-handlers.ts` writes `~/.pi/dish/uploads/<harness>-<native id>/<time>-<rand>/<safe name>`
  (route id reduced to `[A-Za-z0-9_-]`, name to one component of ≤150 bytes),
  pipes through a byte limiter (`PI_DISH_UPLOAD_MAX_MB`, default 512) to a
  `.partial` then renames; any failure removes the upload's directory. Owned
  listeners set `requestTimeout = 0` so long uploads survive; the route ends
  one idle for 60s, and the `/hosts` proxy restarts its first-response timer
  on every request-body chunk. Deleting a session deletes its upload folder;
  there is no other retention.
- **Autocomplete**: `/` slash commands at the start, `@` file mentions (fetched
  per keystroke from `/api/sessions/:id/files`), `#` session refs (resolved
  locally against `sessions`). One dropdown, one accept path
  (`acceptAutocomplete` dispatches on the row's `data-file` / `data-session-ref`
  / `data-name`); see the `#ref` mentions paragraph for what a ref becomes.
- **Drafts**: the in-progress prompt persists per session
  (`pi-dish-draft-<host>\0<id>` in localStorage, debounced from the input
  listener), restored on session select, cleared on send. Hosts advertising
  `composerDraftsV1` also hold it (`src/core/composer-drafts.ts`,
  `GET`/`PUT /api/sessions/:id/draft`, `X-Pi-Dish-Client: 1`; one 0600 file per
  session under `~/.pi/dish/drafts/`, 64 KiB, pruned after 30 days), so another
  device or pi-dish UI continues it (`src/browser/composer-draft-sync.ts`). A
  PUT names the revision it replaces (`baseRev`, an opaque token; 409 returns
  the stored draft; only a missing file is "no draft", any other store error is
  a 500). Each tab keeps in memory the revision and text it adopted (its
  baseline) and saves only against it, never a revision read from shared
  storage; it sends only text it showed or committed (`snapshots` in
  `composer-drafts.ts`), never a storage read-back, so a storage miss or quota
  failure cannot clear the host's copy (only an explicit clear, deleting the
  text or sending it, saves empty). Text restored from this device's storage
  at load is never uploaded until an input event edits it; until then the
  host's draft replaces it, and a host with none clears it only if this
  device's save had reached the host (a never-synced draft stays local). Another device's draft is adopted silently only when the tab
  has done nothing since its baseline (uncommitted typing and staged or
  preparing attachments count as work); otherwise the composer note offers
  "Use it / Keep mine" (Use it keeps staged files) and saves pause until
  answered. Loads run on select, focus, visibility and a sibling tab's save
  (`pi-dish-draft-saved-<owner>`, never a baseline); no polling. A history
  preview is not the draft until an input event commits it. Attachment tokens
  are stripped from the tab's own text; private sessions are refused (403)
  even unlocked and keep drafts local; spawn drafts sync once they migrate. An
  accepted prompt equal to the stored draft clears it server-side, for pages
  that predate sync. Follow-ups: pd-t2lx.
- **History**: sent prompts (incl. slash commands, steer, follow-up) append
  to `pi-dish-history-<id>` via `pushPromptHistory()` (helpers.js — trims,
  dedupes consecutive, caps at 50). ArrowUp with the caret at position 0
  walks back; ArrowDown at the end walks forward and finally restores the
  stashed draft. Typing exits browsing (`historyIndex = -1` on input).
  The history button (`#btnPromptHistory`, shown only when the visible
  owner has prompts) opens `#promptHistoryPanel` (`src/browser/prompt-history.ts`):
  newest first, captured owner, a tap merges via `restorePayload` only while
  that owner is still visible; Copy uses `copyTextToClipboard` (execCommand
  fallback on http). Settings → Sent prompts lists every `pi-dish-history-*`
  key through `storedPromptHistories()`/`promptHistoryOwner()` in
  composer-drafts; clears go through `composerDrafts.clearHistory()` so the
  live ArrowUp list follows.
- **Predicted next prompt** (`src/browser/composer-prediction.ts`): OMP only.
  OMP asks the active model for the user's next message after each completed
  turn while its own TUI composer is empty (`composer.predictions`, default on)
  and announces it nowhere but in the transcript, as a `model_usage` entry with
  `purpose: "composer-prediction"`. `readPromptPrediction` reads the file from
  its end and returns it only while no message or compaction follows it on the
  active leaf (side requests such as `title-fork` name that leaf in
  `activeLeafId`; `/tree` moves it unwritten, so the stream handler checks the
  bridge's live leaf too). The session stream looks for up to 65s after
  `agent_end` and once more on every connect, then sends `prompt_prediction
  {id, text}`; pi-dish makes no model call and needs no bridge change. The row
  shows only over an empty composer with no attachment, side chat, turn or
  compaction, and is dropped when a turn starts, something is sent, the
  selection moves, or the stream closes (it may miss the turn that retires it;
  the next connect replays one that still stands). A tap or → inserts the text
  through the `input` event; nothing sends it, and the composer ignores a held
  Enter's repeats. Tab stays focus navigation. agy's equivalent
  (`GetSuggestedUserInput`) is absent from ACP and calls the model on request.
- **Queue strip**: `renderQueueStatus(data)` renders `queue_update` into
  `#queuePanel` as an always-visible-when-non-empty strip above the composer —
  one row per pending steering/follow-up message (including ones typed in the
  TUI), each ellipsized (click to expand) with an `↩ Edit` button.
  `editQueuedMessage()` POSTs `/api/sessions/:id/queue/cancel` (kind + array
  index + text) to pull the message out of pi's queue and back into the
  composer (appended with a blank line if the composer already holds different
  text); the follow-up `queue_update` reconciles the strip. See the queue
  paragraph under the streaming pipeline for the bridge-side mechanics.

## Speech to text (lib/stt.js, POST /api/stt)

Dictation into the composer, **bring your own endpoint**: pi-dish never runs
a model. The user configures anything speaking OpenAI's transcription shape
(`POST <url>` multipart `file`/`model`/`response_format`/optional `language`,
bearer auth, `{ "text": … }` back) — OpenAI, Groq, Mistral, Azure OpenAI,
speaches, LocalAI, vLLM, whisper.cpp's `/inference`, or LiteLLM shimming
Deepgram et al. The browser records and posts raw bytes to `/api/stt`; the
server holds the URL and key and builds the multipart request. It is a proxy,
not a direct browser→endpoint call, for four reasons: the key stays off
phones, no upstream needs a CORS policy for a LAN origin, a whisper box
listening only on the host's loopback stays reachable, and the config is
per-host like everything else in the fleet.

Config is `settings.stt` in `~/.pi/dish/settings.json`
(`{ url, apiKey?, model?, language? }`) with per-field env overrides
(`PI_DISH_STT_URL`/`_API_KEY`/`_MODEL`/`_LANGUAGE`) winning; `resolveSttConfig`
returns null — unconfigured — unless the url parses as http(s), defaults the
model to `whisper-1`, and drops a `language` that isn't BCP-47-ish rather
than forwarding a typo into an upstream 400. Like the token and
`allowedOrigins`, it is **file-level only**: `settingsForClient` never carries
it and `PUT /api/settings` writes only its allowlisted keys, so an `stt` key
in a body is ignored. What is advertised is a boolean —
`hostCapabilities().stt` and `/api/config`'s `stt` — so a fleet where exactly
one host has a whisper box behind it shows the button everywhere and relays
there (`sttHostFor()` takes the first capable host in `effectiveHosts()`;
transcription isn't session-scoped, unlike the terminal's owning-host rule).
`upstreamErrorMessage` digs a message out of the three common envelopes, and
transport failures are **classified to a word** (`timeout`/`refused`/`dns`/
`tls`/`network`) because a raw fetch error can carry the URL and this string
is rendered in the browser. The MIME→filename map exists because these
endpoints sniff the container from the upload's *filename*: an unmapped type
is a 415 here rather than an opaque upstream rejection, and the `;codecs=…`
parameter is stripped first. The route checks the type before the body — the
route-level `express.raw({ type: ['audio/*','video/webm'], limit:'25mb' })`
only claims those types, so anything else never becomes a Buffer and would
otherwise read as a missing body. Under `/api`, so the bearer gate applies;
`/hosts/:name/api/stt` is an unhooked byte relay.

Client gating is a three-rung ladder (`updateMicButton`): no capable host
hides `#btnMic` entirely; a capable host the *browser* can't serve keeps it
visible but `aria-disabled` + `.unavailable`, explaining itself in
`#composerNote` on tap. Never a real `disabled` attribute — it swallows the
tap, and `title` never shows on touch, so a phone would have no way to read
the reason. The reason itself is the pure `sttUnavailableReason` (helpers.js):
secure context first, then getUserMedia, then MediaRecorder. The
secure-origin case is the same class of failure as `navigator.clipboard`
being absent over LAN http, and it names the workaround (https, or Chrome's
`#unsafely-treat-insecure-origin-as-secure`; iOS Safari has no override).
Desktop clicks toggle, touch is hold-to-talk (pointer capture +
`touch-action: none`), Escape and session switch cancel and release the mic,
and there is deliberately **no global shortcut** (calm-design rule). Batch,
never streaming: one request per take, which is all these endpoints offer.
The transcript goes in at the caret via the pure `insertAtCaret` (single
spaces only where the neighbours would collide) and **never auto-sends** —
recognition errors are the user's to fix before the agent sees them.

## Message view (public/app.js)

- **Desktop reading column**: `.messages` and `.input-area` center content via
  `padding: 16px max(24px, calc((100% - var(--content-max)) / 2))` — don't put
  max-widths back on individual `.message` elements.
- **Tool-activity accordion**: `groupToolActivity()` folds each turn's indexed
  tool-only assistant messages + tool results into one closed
  `details.tool-group` ("⚡ N tool uses"). It's a DOM post-pass run after every
  JSONL render (full, incremental append, older-page prepend); it's idempotent
  and merges adjacent groups so pagination can't fragment a turn. Streaming
  elements (no `data-msg-index`) are never grouped; live tool panels are
  removed once the authoritative JSONL messages land
  (`removeDuplicatedLiveContent`). `eval` (OMP) and `python_repl`/`ipython` (Prime) open
  with the cell source while they run — title or first code line in the
  header, not the language argument — and keep that source above streamed
  output. `bash` does the same with its command; the call block shows the
  command plus cwd/timeout/background options and the result header carries
  OMP's wall time, exit code and background job id
  (`src/browser/tool-format.ts`). A backgrounded bash result stamps
  `data-job-id`/`data-job-timeout-ms`; a running OMP `wait` reads it to show
  each job's time left and the soonest return (first job deadline or OMP's
  30-minute wait cap), ticking each second. `eval` calls render highlighted
  cell code with language/timeout/reset; eval results carry the cell title,
  OMP's cell time, the code, host-tool activity (browser/read/write… status
  events) and output, since the call often renders inside a prose message away
  from its result. OMP `async-result` deliveries render as a collapsible
  card of the same job rows, splitting the `<system-notice>` text per job
  (`── Job <id> (…) ──` rules, task `<output>` bodies) via
  `jobDeliveryOutputs`. Job rows are one line each (id, type, status,
  truncated command, time); a task job's id is a `.job-agent-link` that opens
  the subagents view focused on that run — the lineage summary carries
  `agentId`, the stem of OMP's `<parent>/<AgentId>.jsonl` file. A start event that only carries `intent` uses that label instead
  of a blank cursor. Gotchas: the older-messages scroll anchor
  must be a *top-level* child (elements inside a closed group have no box),
  and in-session search opens the enclosing group before scrolling to a match.
- **Capped tool output**: transcript pages send `view=client&outputCap=1`
  (old browsers send neither, old servers ignore it). The server then
  replaces a long plain-text toolResult with its first 2,048 characters and
  `outputCap: {lines, chars}` of the full text (`capToolOutput` in
  `src/core/session-read-handlers.ts`), so the 2,000-character preview,
  "(truncated)" note, header counts and preview line render as before. It
  caps only results the browser renders as that preview: an entry id is
  required, `spawn_worker`/`codemode`/`wait`/`eval`, results carrying image
  or video blocks or blocks the browser's decoder drops are excluded, and so
  is text that `parseIpythonResult` (a linear-time scanner: it runs on the
  request path) or `parseJsonToolOutput` (shared with `formatJsonToolOutput`)
  accepts; the renderer never runs a parser on a capped prefix. "Show full
  output" re-reads that one message through the same `/messages` route
  (`limit=1&before=index+1`, no `outputCap`) under the session's exact
  `~sk1_` key (a bare Pi id may prefix-match another file), so the private
  gate, source lookup and fleet relay are the transcript's own. It reads
  only from the endpoint that rendered the transcript (a replaced endpoint
  reloads first, as do older pages and catch-up, so one transcript never
  mixes two endpoints' rows) and accepts the row only if it carries the
  rendered entry id, the capped prefix and the `outputCap` counts. The prefix
  rides on the button JSON-encoded, never compared with parsed DOM text: the
  HTML parser normalises CR/CRLF and drops a leading LF inside `<pre>`. A
  body changed past the prefix with equal counts is not detectable without a
  server revision token (pd-iif1). The full text then lives in the transcript DOM, video
  paths past the preview gain players beside the ones it already had, and the
  same button copies it synchronously. Subagent peeks do not request the cap.
- **Focus mode** hides tool results, tool-call details, live tool panels, and
  `.message.assistant.no-text` (tool-only turns — without that class their
  empty header rows linger as stray markers). Both the static renderer and the
  streaming renderer maintain `no-text`.
- **Diagram fences** render to SVG in the same `applyHighlight` post-pass (see
  the frontend-libraries section for the detection/theming rules). A diagram
  block is still a `.code-block` — anything counting code blocks must exclude
  `.diagram-block` — and it carries one `.diagram-actions` row: `</>` swaps SVG
  for source, `⤢` opens the zoom overlay, and the block's copy button still
  copies the source. The same pass runs in the file viewer, so a `.md` file's
  fences and a whole `.mmd` file both render there. The fenced-block click
  delegation lives on `document` (not `#messages`) for exactly that reason.
- **Markdown tables** get sort/filter controls in the same `applyHighlight`
  pass (`src/browser/table-controls.ts`), so the transcript and file viewer
  share them (side chat and subagent traces skip that pass). Any table with two or more body rows gets
  focusable headers that cycle ascending → descending → original order
  (`aria-sort`; each row's `data-table-order` restores the authored order).
  Numbers sharing a unit (`7.5 ms`, `1,200 ms`, `12%`) sort by value, other
  cells by numeric-aware text order, and empty cells stay last both ways.
  Five or more rows add a `.md-table` wrapper with an all-terms row filter;
  its match count renders from `data-count` via CSS, keeping it out of the
  transcript text that search and comment anchoring read. All state lives in
  the DOM and events are delegated on `document`, so retained fragments
  restore sorted and filtered.
- **Clickable file mentions / viewer** (`lib/file-mention.js`, `GET
  /api/sessions/:id/file?path=`): agents write findings.md deep in the tree
  and refer to it by bare filename — `linkifyFilePaths()` (runs inside
  `applyHighlight`) marks path-looking inline code, tool-call summaries, and
  plain-prose tokens (`looksLikeFilePath`/`findPathTokens` in helpers.js) as
  `.file-link`; a delegated click opens `#fileView`, a main-pane takeover on
  the diff-view pattern (`.session-view.file-open` hides the transcript;
  file/diff views are mutually exclusive — each open closes the other;
  markdown rendered, code highlighted, images inline, copy button; the
  viewer body goes through `applyHighlight` too, so a markdown file's own
  mentions are clickable in turn). The server resolves the mention against
  the session: qualified
  mentions prefer the exact cwd-relative file, bare basenames prefer the
  paths mined from the session's tool calls (read/write/edit `path`/`cwd`
  args + absolute tokens in bash commands — most recent reference wins), then
  fff fuzzy search under the cwd. Reads are gated to the cwd subtree +
  tool-touched paths (lexical containment — `..` normalizes away before the
  check; a LAN client must not read arbitrary files). Published artifact
  paths (`ARTIFACT_PATH_RE`: `/page/<22-char token>[/…]`, `/share/<token>`)
  are never file mentions: the same pass turns them into `a.published-link`
  on the browsing origin (`target=_blank`), whichever host's session cited
  them — the origin's fleet discovery resolves the owner.
- **In-session search**: 🔍 header button / Ctrl+F; owned by
  `src/browser/session-search.ts`. Query sequences retire old results and marks;
  close/reopen can share an identical hit-window request, but each query owns
  its DOM commit. `GET /api/sessions/:id/search?q=` returns
  `{ matches: [{index, role}] }` over the whole session; the client walks matches
  (Enter = backwards, Shift+Enter = forwards). An unloaded hit uses
  `transcript.ensureMessage()` to fetch one bounded 50-message window through
  `messages?limit=50&before=N`, not sequential older-page traversal. It then
  marks hits (`mark.search-mark`) and outlines the message (`.search-current`).
  In focus mode, `toolResult` matches are skipped. Query, transcript, selection
  and endpoint owners must all remain current before a window is inserted.
- **History retention and implicit paging**: the newest 50 messages still form
  the cold-load baseline, but scrolling within 200px of the top implicitly
  calls `loadOlderMessages()` (the explicit button remains as a fallback).
  The active transcript retains at most 300 indexed messages around the reader,
  a search/gap window, the oldest loaded context and the live tail. Unindexed
  in-flight content remains until authoritative catch-up. Evicted middle ranges
  become reloadable gaps; tool groups split at those boundaries. Incremental
  post-processing decorates only newly inserted subtrees, while grouping still
  reconciles the root.
  Pages a reader intentionally loaded are moved, not cloned, into a bounded
  per-session `DocumentFragment` cache on navigation: five recent transcripts
  for 15 minutes. A stashed entry is limited to 300 indexed messages, 2,000
  elements and one million text/attribute characters; the cache-wide limits
  are 8,000 elements and four million characters. Inline image/source attributes
  count toward the budget. Safe leading trims preserve the reader's actual
  visual anchor; entries that cannot fit, or would discard that anchor, are
  evicted and reload from JSONL. Restored nodes no longer charge the cache budget.
  Retained entries preserve open DOM state, cursors and mood.
  Sparse hit windows retain explicit gap controls to load newer or
  older context without treating omitted history as contiguous; tool groups
  cannot merge across a gap. Restoring a warm transcript rebinds these controls
  and immediately performs an `after=` catch-up against the actual tail cursor,
  which search windows never advance. Catch-up inserts chronologically if a
  search hit arrived ahead of that cursor. Retention therefore saves rendering
  and bandwidth without hiding new output. Branch navigation must pass
  `forceTranscriptReload` because it can change authoritative history.
  Older-page responses are session-scoped so a fast switch cannot prepend one
  session's history into another.

## Tree navigation / branch summaries (tree modal, POST /branch)

The tree modal has no session-header button: `/tree` typed in the composer
opens it (`sendPrompt` intercepts the command), and the mobile control panel
keeps a row — `#cpTreeRow`, gated on harness `tree` support.

**Modal layout** (`src/browser/transcript-tree.ts`, pure model in
`transcript-tree-data.ts`). The server's preorder flattening is only input:
`projectTranscriptTree` re-parents every visible entry onto its nearest
visible ancestor, so a fork that happened at a hidden row (a tool result, a
tool-only or failed assistant turn) stays a fork, then groups fork-free runs
into branches. The left pane is the branch map (one row per branch: first
user prompt, where it ended, entry count, recency, ★ on the leaf's branch);
the right pane is one path, root → tip, never the whole tree. A fork row in
the path carries a `‹ i/n ›` switcher; switching or picking a map branch
moves the tip with `transcriptTreeDescend` (through the active path to the
leaf, else the newest alternative). A tip off the active path shows "Switch
to this branch", which is ordinary selection of the tip entry. Search lists
matches across every branch and dims non-matching map rows; picking a match
opens its path. Detail is `Conversation` (default: user prompts, assistant
entries with text/error/abort, branch summaries, compactions, the leaf),
`+ Tools`, or `All`, persisted in `pi-dish-tree-filter`. The map hides when
nothing forked. At ≤768px the path pane is the modal; the map folds into
`#treeStrip` and opens as a bottom sheet.

**Branch from a message.** Entry-backed user and assistant headers carry
`.msg-branch-btn` (⑂, gated on `sessionSupports(…, 'tree')`, never in peek)
beside the 🔗 share button. It opens a confirm popover (`#messageActionMenu`,
context-menu chrome) labeled by role — user: *Edit & resend from here*,
assistant: *Continue from here* — with the same summarize option. On
`(hover: none)` layouts both icons are hidden and `.msg-more-btn` (⋯) opens a
menu of the header's actions plus *Show in tree*, which opens the modal at
that entry. The popover and the modal share `runBranch`: one operation
generation, the same draft hand-off and forced transcript reload; a live
session mid-turn surfaces the server's refusal and re-enables the button.

`POST /api/sessions/:id/branch` drives pi's `/tree` remotely: move the leaf
to `entryId`, optionally (`summarize: true`) generating an LLM summary of the
abandoned branch that pi injects as context at the return point. Selecting a
user message means *re-edit*: the leaf moves to its parent and the message
text comes back as `editorText`, which the client stows in the per-session
draft (the composer is hidden on inactive sessions; the draft surfaces on
select/resume). Two backends:

- **Live sessions** must navigate *inside* the pi process (an external
  SessionManager write diverges from the agent's in-memory messages): bridge
  `navigate_tree` → `ctx.navigateTree`. Gotcha: only pi **command contexts**
  carry session-control methods, and events get plain contexts — so the
  bridge stashes the ctx from every `/dish-*` command it executes
  (`commandCtx` in the bridge; contexts stay valid until reload/session
  switch). When no ctx is stashed the bridge **self-primes**: the captured
  AgentSession's own `prompt("/dish-prime")` executes extension commands
  immediately (pi builds each a fresh command context bound to the running
  mode's handlers — a TUI gets its re-rendering `navigateTree`), so remote
  tree navigation works on TUI sessions nobody has typed `/dish-*` into.
  The same primitive backs remote `/reload` on TUI sessions
  (`s.prompt("/dish-reload")`, fire-and-forget — reload tears the bridge
  module down, so awaiting it would race the socket). OMP cannot use that
  private self-prime path; its reachable tmux pane receives `/dish-reload`
  directly. The server keeps its
  older prime fallbacks for bridges that predate self-priming (RPC
  `/dish-prime` via `rpc.prompt()`, send-keys into a recorded spawn pane);
  the 409 hint remains only for the no-capture edge (nothing has called
  `prompt`/`subscribe` since the bridge loaded).
- **Live OMP sessions** need the same command context, and OMP only ever
  builds one for an extension command or an extension *shortcut* — its
  public `sendUserMessage()` forwards the text as a prompt instead of
  dispatching the command, so the bridge cannot self-prime. `navigateLiveOmpTree`
  queues the operation over the socket, waits for the bridge's
  `tree_operation_queued` event, then triggers the drain **in the session's
  tmux pane**. The trigger is a keypress (`tmux send-keys C-M-S-F12`),
  translated by `tmuxKeyForChord` from the `treeServiceShortcut` chord the
  bridge advertises in its registry entry. Typing `/dish-tree-service`
  instead — what pi-dish did until 2026-08 — concatenates with whatever the
  user left unsent in the TUI composer, so OMP sends *that line to the
  model* and navigation 504s; only a bridge too old to advertise a chord
  still gets the typed command. The queued operation and the pane handoff
  race each other: a bridge that refuses outright (turn in progress,
  unknown entry) never acknowledges, and its precise error must win over
  the 2s acknowledgement timeout. Live-state refusals answer 409, not 500.
- **Inactive sessions** go through the SDK (`branchSession` in pi-sdk.js).
  The summary bills to the session's own model (last `model_change`, else
  the last assistant message's provider/model) with auth from
  `ModelRegistry.getApiKeyAndHeaders`. Persistence gotcha: `sm.branch()`
  only moves an in-memory pointer and a reopened JSONL re-derives its leaf
  from the *last entry* — `branchWithSummary` persists by appending, and the
  summary-less path appends a no-op `label` entry purely to anchor the leaf
  (the pre-2026-07 `/branch` endpoint persisted nothing, silently).

`branch_summary` entries render in the feed as collapsed
`.message.branch-summary` blocks (`role: 'branchSummary'` from
`parseMessages`) and stay visible in focus mode — they're conversation
context, not tool noise.

Shared pure helpers are authored in `src/core/helper-*.ts`, with structural
contracts in `helper-types.ts`. Browser-only formatting, identity presentation,
markdown/path/diff, session grouping and usage helpers remain in `src/browser/`.
`src/browser/shared-helpers.ts` defines the compatibility exports. Run
`npm run build:core` before `npm run build:browser` after shared-source changes;
commit generated `lib/` and browser outputs together. Node consumers import narrow
`lib/helper-*.js` modules. Keep `public/helpers.js` CommonJS and browser-global
exports stable for compatibility consumers.

The new-session takeover is composed by `src/browser/new-session.ts`. Read its
host/harness/draft/generation through controller accessors and use its lifecycle
and selection writers; do not restore mutable globals in `app.js`. Workspace
buttons, directory trees, pickers and debounced config/model refreshes follow the
controller's captured host and view. Disposal retires their callbacks and inputs.

The subagents viewer is a session-scoped main-pane takeover owned by
`src/browser/subagents-view.ts` (family tree, trace peek through the shared
message renderer in peek mode, and the signal composer), fed by
`/api/sessions/:id/lineage`. The header link and wire decoding live in
`src/browser/session-relations.ts`. Rendered links/rows retain their
originating selection/host, and tree/detail re-renders retire prior controls.
Lineage repoll and trace catch-up timers belong to the takeover controller;
close/dispose retires them, and session switches close the takeover through
the shared closeViews path before the next session view.

Bulk Bounce UI is owned by `src/browser/bounce.ts` and rendered inside the
Fleet view, with wire contracts in
`bounce-data.ts`. Each selected snapshot freezes its host route/token and mode;
view refresh/close retires row listeners and status timers. The operation read
sequence prevents an older poll from erasing accepted mutations. Completed
restart reconciliation keeps the bounce surface open and only reconnects the
transcript when the originating host/session selection still owns the view.

The skills directory and coverage takeover are owned by `src/browser/skills.ts`,
with payloads narrowed in `skills-data.ts`. Requests remain on the entry host.
Latest-activation links and refinement setup retain that host identity even when
a same-id session on a peer is selected. Refine requires coverage for the current
skill and only prepares a draft; it does not send a prompt. Header/detail/list
controls and indexing/entry-focus timers are retired with their owning view.

Advanced search is owned by `src/browser/search-view.ts`, with payload decoding
and host pruning in `search-data.ts`. Query typing retires earlier requests
before debounce. Fan-out preserves partial results and uses frozen endpoints.
Cards/facets/input listeners are owned by the view, with disposal clearing
indexing/debounce timers and navigation guarded through lazy session loading.

The usage takeover is owned by `src/browser/usage-view.ts`, with payload narrowing
in `usage-data.ts`. Summary and limit fan-outs retain their fetch sequence and
frozen endpoints. Limit results cannot merge into another range and update only
the active Limits pane; summary results render only the active Usage or Prompt
cache timings pane. Chart/render listeners, indexing/resize timers and fan-out
coalescers retire on close or replacement.
Even a single answering peer's workspace/session groups retain host identity.

Display preference modal state/requests/listeners are owned by
`src/browser/display-preferences.ts`. Close/rebuild invalidates budget reads and
saves and retires device/filter controls. `themes.ts` owns catalog refreshes and
switching; `theme-prepaint.ts` restores cached tokens synchronously before CSS.
`panel-resize.ts` owns pointer captures, size preferences and listener disposal.

Terminal instance state and socket/input lifecycle live in `src/browser/terminal.ts`.
Open captures the selected owner and endpoint before loading assets or fonts.
Close also cancels pending opens; connection generations guard ticket races and
socket callbacks. Retired onData/onResize callbacks cannot target a replacement
terminal. Keybar/viewport listeners and reconnect timers retire with their owner.

Routine state and form/ledger ownership live in `src/browser/routines-view.ts`,
with payloads narrowed by `routines-data.ts`. Selected routines include their
answering endpoint. List/form/catalog/mutation and ledger generations are separate;
old same-id host responses cannot replace a new form. Draft values and baselines
survive close/reopen, including edits during saves. Render listeners, autocomplete,
ledger polling, delete arming and fan-out coalescers retire on close/disposal.

Session information controls live in `src/browser/session-info.ts`: statistics,
close/restart, share links, published pages and artifact badges/modals. Read
`session-info-data.ts` for narrowed payloads. Stats section requests and listeners
have separate generations under the modal owner; artifact discovery has its own
sequence. Message link copies guard the originating selection before clipboard
writes, including existing shares. Close/disposal retires listeners and timers.

Transcript tree rendering and branch controls live in `src/browser/transcript-tree.ts`,
with narrowed nodes/tool summaries in `transcript-tree-data.ts`. Filters, rows and
branch confirmation controls have independent listener lifetimes. Branch requests
retain their selection and endpoint; originating draft writes survive navigation,
while reopened views retire old completion effects. Generated rows use listeners,
escape ids/roles and bound depth before indentation.

Markdown/final highlighting/file-path linking and fenced-copy controls now live
in `src/browser/rich-text.ts`. `browser-assets.ts` owns lazy local resources and
`rich-text-vendors.ts` their explicit API contracts. `diagrams.ts` owns deferred
render tokens by source and theme generation, including detached retained roots.
A render checks both its owner and current feed containment before effects; bottom
pinning is measured before SVG insertion, not after its own height change.
Lightboxes, copy feedback and deferred tasks retire on controller disposal.

Extension requests enter `src/browser/extension-ui.ts` with the explicit stream
host. `extension-ui-data.ts` narrows wire objects, `extension-display.ts` owns
widget/status removal and toast timers, and `extension-dialogs.ts` owns cards by
host/session/request. A host may re-issue the same decision while its earlier
request is pending (OMP's expiring-reset sweep does this per usage tick, with a
changing expiry line): coalesce by question line/options, cancel the superseded
id, and answer the newest one. HTML forms coalesce by their parsed sections and
hidden fields, retaining typed answers; different hidden data keeps forms separate.
Dismissing a Yes/No select answers No so a host that only persists an explicit
choice stops re-asking. Stashing preserves edits;
redocking renews the selection owner. Reconcile only the named host/session,
ignore malformed authoritative lists, and abort retired card listeners.
Credential refresh cannot change a captured base.

File/diff takeovers live in `src/browser/file-views.ts`; their state is exposed as
read-only snapshots for comment coordination. View generations and captured bases
own asynchronous effects; fresh credentials are resolved only at dispatch. Page
lookup and mutations share a sequence, replaced controls abort their listeners,
and deferred patch owners include their row, view, repo/path and snapshot. Revoke
HTTP failures keep the published link; stale patch responses refresh only their
current diff. Wire narrowing and escaped diff HTML live in companion modules.

Anchored comments live in `src/browser/anchored-comments.ts`, with narrowed wire
targets in `anchored-comment-data.ts` and exact quote/context matching across text
nodes in `comment-anchors.ts`. Capture the owning file/diff generation and endpoint
before selection, list navigation or requests. Index/body refreshes share a
sequence; save/delete share the current editor's busy state. Retire list listeners,
queued selections, confirmation/reposition timers and observation on close/disposal.

Session header menus, rename, model/thinking mutations and export live in
`src/browser/session-controls.ts`. Do not restore click-property assignments on
sessionName/sessionModel: the controller owns their listeners. Rename captures its
selection at open; pending menu loads and per-field mutations have independent
owners. Enabled-model persistence belongs to the serving Pi instance regardless
of selection. Export byte delivery retains the requested session, while feedback
is selection-owned and object URLs retire after delayed download or disposal.

Dictation lives in `src/browser/composer-speech.ts`. Permission requests, takes
and transcription retain the originating composer/selection. Cancellation must
also retire pending permission and transcription; late streams stop their tracks,
and old recorder events cannot affect a newer take. Batch transcription inserts
text at the caret without sending. `composer-notes.ts` owns text-only notices and
retires obsolete dismiss controls. Disposal releases listeners, timers and tracks.

Composer draft/history and image attachment ownership live in `src/browser/composer-drafts.ts`
and `composer-images.ts`. Use controller methods rather than mutable image arrays.
A provisional spawn migrates dirty text and pending image ownership together;
foreign draft/history actions must not cancel the currently selected draft timer.

Autocomplete uses `src/browser/composer-autocomplete.ts` to own file debounce,
command catalog refresh, menu rows and blur timers. Every accepted choice emits
input so plain file mentions persist in drafts. Session references retain the
existing exact host-id grammar and owning-host prefix disambiguation.

`src/browser/sidebar-render.ts` renders established `SessionEntry` fields directly
and derives only display fallbacks, grouping and labels. It owns no requests, persistent preferences or DOM listeners. Keep
server-filtered content matches authoritative and collapse keys host-qualified.

Sidebar row preferences and actions live in `src/browser/sidebar-controls.ts`.
Use its preference writers and migration method. Close confirmation captures an
endpoint; clipboard feedback and drag listeners retire with their owning control.

`src/browser/sidebar-query.ts`, `sidebar-lists.ts` and `sidebar-activity.ts` own
query/scopes, list polling and unread state. `host-session-loader.retireRequests()`
retires pending observations while preserving caches when query text changes.
Use read-only query/list getters rather than mutating former app globals.

Browser message rendering is authored in `src/browser/message-render.ts` with
narrowed inputs, host-owned response detail caches and deterministic tool grouping.
Keep retained transcript anchors and custom-message upsert identity intact.

Live browser frames and tool panels are typed controllers; retire coalescing timers
and preserve retained panel identity when resetting selection.

The typed transcript controller owns pagination cursors and retained DOM; retire
requests before stashing, and preserve the later group anchor during prepend.
Loaded rows that render no content retain a hidden indexed DOM marker. Keep those
markers in chronological order through grouping, eviction and cache restoration;
only genuinely absent indices become paging gaps. Hidden markers never serve as
viewport anchors or create a visible thinking-only group.

Browser activity/abort gates and the side chat (`side-chat.ts`) use typed owners.
Side chat state belongs to the bridge (one per session, cleared on a session switch);
asks return at once and answers arrive only as `side_chat` SSE snapshots. Never
reintroduce a request that waits for a provider turn: hub relays and fronting
proxies time out first. Requests capture selection and endpoint; dispose clipboard timers.

Prompt delivery uses the typed optimistic ledger; queue rows capture raw text and
endpoint identity. Do not mutate ledger internals from callers or tests.

The typed stream controller owns connections and event delivery. Stop it on
selection retirement; never assign its source or reconnect state externally.

Session selection, resume and header projection are typed. Validate a target
before teardown, retain request endpoints and reuse cached tools only by identity.

`session-view.ts` owns four ordered retirement phases shared by real and
provisional selection: `beginSelectionRetirement`, `stashRetiringTranscript`,
`retireSessionResources` and `resetSelectionActivity`. Their activation seams
remain distinct: stash the old draft and DOM before clearing/swapping selection;
pending selection stays synchronous, while real selection retains its captured
endpoint and ownership checks across awaits. Session view and message stream
consume named method interfaces, not whole factory-return controllers. Keep
transcript, stream, terminal, speech and delivery generations independent.
