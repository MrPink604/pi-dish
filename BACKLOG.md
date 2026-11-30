# Known defects and deferred follow-ups

These review findings are not scheduled work. File:line references are as of
the commit noted with the finding, where supplied; remove an item when fixed.
The existing roadmap and migration status follow this list.

## pi SDK bump

- [ ] pi SDK 1.6.1 breaks pi-durable's `conversation().submit(tx, …)` (`bot-runtime.ts:3003/3344`); migrate it rather than only bumping versions.
- [ ] The pi-bridge.integration canary fails on the 1.6.0 vs 1.6.1 version mismatch.

## omp-models (67a9a30)

- [ ] Add operator auth on mutating endpoints.
- [ ] Handle shutdown drain and process-group kill.
- [ ] Distinguish managed from controller processes.
- [ ] Restore the lost Harness Settings parent form.
- [ ] Address `execFile` maxBuffer.
- [ ] The relay guard rejects filenames containing a literal `%`.

## CU vault fill

- [ ] Wire `topOrigin` through the envelope and Rust; the card row never shows.
- [ ] Add an agent request rate cap.
- [ ] Change the `[origin matched]` badge wording: it is only the claimed origin among the item URIs.
- [ ] Fail closed on Rust/JS origin-parse mismatches.
- [ ] Item names over 256 get a 400.
- [ ] `aac` ERROR or multiline stdout fails a fill.
- [ ] The non-CU `--origin` cap is now 256.
- [ ] The relay treats undecodable `/files/100%25.txt` as CU, giving a 404 (pre-existing).
- [ ] Guest loopback pi-dish-* skills get 401 since the bearer.

## omp internal APIs

- [ ] `showCollabAwareSelector` (`host-dialogs.ts:19-63`) and the AgentSession prototype patches (`native-state.ts:305-322`) are guarded uses of omp internals that a future omp could move.

## CU restore

- [ ] K close-order reap (`session-operations.ts:358–364`, `cu-agent-leases.ts:2633`).
- [ ] Stale HTTP reply (`cu-agent-leases.ts:1634/2135`).
- [ ] Route switch during staging (`session-launch.ts:581`).
- [ ] Hand-back between kill and bind (`session-operations.ts:964`).
- [ ] Crash before persisting the birth.
- [ ] Takeover requestId (`cu-viewer.ts:608`).
- [ ] Renew-fail abort vs MCP peer.
- [ ] Old-JS checking badge.
- [ ] Slice 2 P1-5.
- [ ] Slice 2 P1-7.
- [ ] Quarantine order.
- [ ] `env -i SESSION_ID`.
- [ ] Fake `invalid_cursor`.

## Lease

- [ ] Epoch-only fallback if the cursor is missing.
- [ ] `preBindPending` reads a mutable flag.

## Task links

- [ ] SSE negative-stamp scan (`session-discovery.ts:733`).
- [ ] `scanSessions` per child (`session-catalog-runtime.ts:355`, `session-index.ts:535`).
- [ ] Duplicate exact result (`session-read-handlers.ts:148`).
- [ ] Call header mid-task (`message-render.ts:343`, `transcript.ts:298`).
- [ ] Chip focus (`live-tools.ts:196`).
- [ ] Old-bridge listing cut.

## CU panel

- [ ] In-panel human control needs a lease-owner redesign.
- [ ] Host removal does not retire the pane.
- [ ] Handoff expiring ticket (`cu-viewer.ts:1140`).
- [ ] Iframe edge swipe.
- [ ] Same-session reload loses the panel.

## Drawer/sidebar

- [ ] Escape handling.
- [ ] Resize backdrop.
- [ ] Reduced-motion skew.
- [ ] Sidebar headers are not keyboard-reachable.

## Composer refs

- [ ] Image-to-file fallback label (`composer-images.ts:450`).
- [ ] Lookalike labels (`composer-refs.ts:95–118`).
- [ ] Undo after strip.
- [ ] Slash commands with attachments.
- [ ] Old agy image-only.
- [ ] README:553–569.

## GLB viewer

- [ ] Old `.gltf` is blank.
- [ ] Basis PNG fallback.
- [ ] 8 MiB cap.
- [ ] Cache on reopen.
- [ ] Chips.
- [ ] KTX2 consent.

## tmux loss

- [ ] Relaunch redesign.
- [ ] Retry-all/alerts.
- [ ] Offline loss.
- [ ] User sockets.
- [ ] Busy agy.
- [ ] Close-timer race.

## Bot close descendants

- [ ] Idle reservation (`session-operations.ts:275`, `tmux.ts:448`).
- [ ] Guard mismatch (`session-ownership.ts:788`).
- [ ] Host `self` (`bot-runtime.ts:525`).
- [ ] Old peers.
- [ ] Invalid basis.
- [ ] Mixed reason.
- [ ] Durable grants.
- [ ] Cascade.

## review CLI

- [ ] Peer status (`pi-dish-review.ts:140`).
- [ ] `resolveExplicitHost` (`pi-dish-review.ts:739`).
- [ ] Index IDs (`reviews.ts:575`).
- [ ] `--no-wait` wording.

## Sweep 2 leftovers

- [ ] KB STAGED recovery (`knowledge.ts:402`).
- [ ] ACP resume `allowedCwd` (`acp-session.ts:1544`).
- [ ] `bot-registry.test.ts:471`.
- [ ] SVG policy.
- [ ] Relay peer-stream leak (`relay-handlers.ts:192-204`).
- [ ] Upload SAFE_ID.
- [ ] KB first-push race (`knowledge.ts:858`).
- [ ] Startup-guard "Script error.".
- [ ] Bearer `<video>` 401.
- [ ] Pin on ranked search.
- [ ] Busy-select header.
- [ ] Subagent log scroll.

## PWA resume

- [ ] Stale turn-1 bubble.
- [ ] Catch-up order (`transcript.ts:314`).
- [ ] `document.hidden`.
- [ ] `pageshow`/online race.
- [ ] Old peers' keepalive.

## Agent refs

- [ ] Short ref.
- [ ] Codemode worker cards.
- [ ] Peek hydration.
- [ ] Batch limits.
- [ ] `ensureSession` rows.
- [ ] GET resolve.

## False-finished

- [ ] Status/transcript race.
- [ ] `waitFor` abort.
- [ ] OMP `willContinue`.

## AGY idle

- [ ] Carried-usage crash.
- [ ] Undated brain step (`agy-brain.ts:933`).

## Idle rollover

- [ ] Atomic `new_context` close+reset.
- [ ] Durable fork deletion.

## Caching (b22096d)

- [ ] Immutable `?v` caching.
- [ ] Lazy vendor URLs.
- [ ] Claude via OpenRouter/Vertex implicit cache miss.

# pi-dish roadmap and migration status

Updated 2026-09-28. **M0–M7, R1–R12, C1 and C2 are accepted and delivered on
exact pushed main `1dc8bf8`. The parent acceptance receipt and its evidence are
tracked in [the final acceptance record](docs/c2-final-acceptance.json).**

**Post-refactor architecture simplification (2026-09-28):** S1–S8 are implemented.
The [execution record](docs/architecture-simplification-implementation.md) records
shared algorithm/API owners, conditional extraction decisions, preserved
specializations, runtime evidence and implementation review. The
[detailed proposal](docs/architecture-simplification-proposal.md) and its
[Opus 5.5/high review receipt](docs/architecture-simplification-review-2026-09-28.md)
remain historical plan evidence, separate from implementation acceptance.

All first-party browser application logic is authored in `src/browser/`, including
the application entrypoint and static control bindings. The five scripts shipped
under `public/` are generated and checked against strict TypeScript source.
That milestone established checked modules and explicit request/view ownership.
The subsequent catalog and composition stages removed competing metadata adapters
and the browser's classic-script forwarding layer.

**Session catalog and metadata are implemented**, connecting discovery, explicit
source resolution, indexed metadata, catalog composition and browser state through
checked contracts. The [implementation record](docs/session-catalog-migration.md)
records verification and both Fable review clearances. **Browser composition
cleanup is implemented, locally verified and externally reviewed** in its
[stage record](docs/browser-composition-cleanup.md). Vanilla DOM rendering, local assets and existing server
delivery remain supported.

Browser work was divided into 43 checkpoints. See
[the checkpoint log](docs/browser-migration-checkpoints.md) for contemporaneous
scope, verification and review notes; some historical entries retain pending
labels and are not a complete clearance ledger. Kimi K3 through OMP cleared the
final implementation range recorded below. Final delivery evidence is separate
from individual review notes and from the next stage's planned work.

## Renewed mission: simplify through checked boundaries

The migration exists to reduce the amount of application context needed to make
a correct change, not to maximize TypeScript line count. The original maintenance
discussion asked whether modules, types or a framework would reduce spaghetti.
The browser stage deliberately narrowed that question to source conversion with
behavior preservation. Its completion is real, but it is not proof that the
original simplification goal has been met.

The next stages must use types to replace repeated responsibility: establish who
owns an identity, a field, a state transition and a cache; validate external input
at that boundary; then carry the established contract to its consumers.
Moving defensive code into more files, adding declarations over unchecked
implementations, or retaining the old architecture behind typed forwarding
wrappers is not sufficient.

Each stage must identify:

- **The contract strengthened:** invalid combinations, misspelled fields or
  unsafe writes the compiler will reject, and external data still requiring
  runtime validation.
- **The complexity removed:** duplicate normalization, competing state/cache
  owners, obsolete adapters or compatibility layers deleted across the whole
  producer/consumer path, not merely a shorter entrypoint.
- **The behavior preserved:** authority, missing/null/fallback semantics,
  identity, request retirement and the performance properties exercised by
  relevant regression and smoke checks.
- **The remaining boundary:** unchecked implementations and deliberately opaque
  extension data, stated honestly rather than counted as migrated.

Keep source coverage, architectural simplification and verified delivery as
separate status measures. File counts, checkpoint counts and test totals are
inventory, not evidence of reduced complexity. A source increase can still be
worthwhile when it removes a competing owner or an invalid state; a source
decrease is not a win when complexity moves into adapters or tests.

The session metadata stage closes `SessionEntry` and its mutation, activity and
transcript writers. Numeric models, misspelled fields and identity writes now
fail compilation. The source resolver replaces the server's path side map and
route cache; catalog composition replaces independent row builders and annotations.
Sidebar/header consumers retain display fallbacks without re-decoding established
fields. The composition stage removes the browser's global forwarding facade,
bundles direct module imports and moves test instrumentation to fixture-only
controller/port observations.

## Status at a glance

| Area | Status | What that means |
| --- | --- | --- |
| Maintenance and test baseline | Complete | Ownership regressions, isolated browser/UI fixtures, lint, type/build checks and a Node CI matrix are in place. |
| Shared TypeScript foundation | Complete within its defined scope | Identity, harness contracts, capability policy, wire decoding, RPC/bridge session classes and shared transport helpers are typed. This does not include the whole backend. |
| Browser migration | Source implementation complete and reviewed | All first-party application logic and bindings are typed. Local strict, backend, browser and UI checks pass; each push must also pass the CI matrix. |
| Session catalog and metadata | Tasks 1–7 implemented, verified and reviewed | Checked discovery/source/index/catalog and closed browser state replace competing adapters and render-time normalization. Strict checks, 974 backend tests, browser/UI coverage and Fable review are recorded in the stage plan. |
| Browser composition | Implemented, verified and reviewed | Direct bundled imports and controller wiring replace global forwarding functions. Test-only observations preserve ownership probes; uninstrumented production scenarios, 282 browser checks and all UI suites passed. |
| Browser contracts | Implemented, verified and reviewed | Readonly state/cache borrowing, decoded message ports and session-only model loading passed strict checks, 984 backend tests, 286 browser cases and both UI suites. Fable approved `811d473` without blocking findings. |
| Shared runtime helpers | Implemented, locally verified and reviewed | Actual portable core source serves browser and Node consumers; 121 compatibility exports remain. Strict checks, 984 backend tests, 286 browser cases and UI suites passed. Fable approved `1cbd826` without blocking findings. |
| Session lifecycle | Implemented, locally verified and reviewed | Actual ownership/launch/operation/recovery/Bounce owners replace JS policy closures. Strict checks, 996 backend tests, 286 browser cases, UI suites and real Pi/OMP/Prime paths passed. Fable approved `8e89e99` without blockers; its pruning observation was fixed with a regression. |
| Server application and feature modules | M1–M5 and M7 accepted | Actual implementations and composition are checked; the policy-free root preserves the synchronous native server export. |
| Harness extensions | M6 and R7 accepted on Linux x64; Electron shell later removed | Strict edge programs, installed CLIs and real development/packaged Electron passed. R7's same-source trio, integrated gates, native readiness/failure proofs and all five exact pushed-main CI jobs passed on `a441edab`. macOS delivery is unverified. The desktop Electron shell was removed on 2026-10-16; the skill CLIs and OMP share hook remain the supported edge outputs. |
| Repository source and delivery closure | C1 and C2 accepted and delivered | C1 passed all five jobs and 11 required steps on exact main `f0b7721`. C2 accounts for all 928 existing JS/JSX/MJS/CJS/TS/TSX/MTS/CTS paths, 177 declarations and five named shell paths; declared/discovered shell sets, Git index modes and non-following worktree kind/presence/modes are enforced. Its four reports retain accepted R evidence and separate local proof from parent-owned final delivery. The frozen shell-kind candidate was accepted by `zai/glm-5.3` and `opencode-go/deepseek-v4.1-flash` (both high thinking, OMP), integrated on exact main `1dc8bf8` and passed [all five jobs and 11 required steps](https://github.com/MrPink604/pi-dish/actions/runs/35414102192). |
| Architecture simplification | S1–S8 implemented and reviewed | Shared comment algorithms, usage math, tree topology, formatting, emulation facts and model API replace competing implementations. HTTP delivery and search/usage identity reuse passed their bounded extraction gates; editor/cache/lifecycle owners remain separate. See the [execution record](docs/architecture-simplification-implementation.md) for acceptance evidence and the blocked real OMP/Prime canary. |
| UI framework adoption | Deferred | Vanilla TypeScript and ordinary DOM rendering remain the chosen approach. Preact/Svelte adoption is not a scheduled migration stage. |

The completed browser source migration does not imply a whole-application
conversion or complete domain contracts. Session catalog/metadata establishes
its bounded read path, and browser composition cleanup is delivered. Browser
contract cleanup is verified and reviewed; its pushed approval checkpoint passed CI.
Shared helpers and lifecycle implementation are verified and approved by Fable.
Exact delivery checkpoints and CI are tracked in their stage records. Extension
checking and remaining backend boundaries retain separate scopes.

## What is already in TypeScript

The foundation lives in `src/core/`, with generated CommonJS and declarations
in `lib/`. Its full module inventory is in [the migration guide](docs/typescript.md).
Every repository JavaScript/TypeScript-family path is now either an actual
compiler-owned body, exact generated output or named data exception. Cron is
authored in `src/core/cron.ts`; its original `lib/cron.js` path is generated output.

Browser source compiles strictly into five committed local scripts:
`public/app.js`, `public/browser.js`, `public/helpers.js`,
`public/artifact-comments.js` and `public/theme-prepaint.js`.
`app.ts` composes the controllers; `index.ts` and `shared-helpers.ts` are export
surfaces. `shared-helper-types.ts` and `rich-text-vendors.ts` describe helper and
vendor contracts. The table lists authored implementations; review/push status is
tracked separately in the checkpoint log.

| Completed browser module | Responsibility now owned by TypeScript |
| --- | --- |
| `api-client.ts` | Host/auth resolution, JSON requests, decoded session/model reads and selected mutations |
| `session-state.ts` | Session lists, selected session, state writers and immutable selection ownership tokens |
| `model-selector.ts` | Model-selector DOM, actions and disposal |
| `thinking-selector.ts` | Thinking-selector DOM, actions and disposal |
| `host-connections.ts` | Connection observations, retry/backoff and poll eligibility |
| `host-session-loader.ts` | Per-host shared requests, cached rows and request retirement |
| `host-catalog.ts` | Host URL normalization, stored catalog projection and source merging |
| `harness-discovery.ts` | Harness-picker requests, ownership and the per-host settings-badge cache |
| `host-discovery.ts` | Self/fleet request sequences, descriptor ownership and refresh timing |
| `host-directory.ts` | Catalog/fleet/self state, effective lookups and owned source writers |
| `host-settings.ts` | Host settings DOM, catalog actions and add-host request/view ownership |
| `host-presentation.ts` | Device color state, palette order, host chips/dots and native color resolution |
| `directory-catalog.ts` | Host-owned known paths and directory response decoding |
| `cwd-autocomplete.ts` | Shared cwd suggestions, request/query ownership and listener/timer cleanup |
| `directory-tree.ts` | Lazy directory DOM, captured host actions and tree disposal |
| `spawn-targets.ts` | Host-owned tmux target choices, resume/spawn descriptors and run-in picker DOM |
| `model-catalog.ts` | Shared model catalog, request/view owners, cache scope and enabled-model writers |
| `artifact-comment-data.ts` | Narrowed published-page comment/index payloads and error messages |
| `artifact-comments.ts` | Standalone comment composer, page anchors, edits/deletes and refresh ownership |
| `new-session-options.ts` | Per-harness model/thinking preferences, select rendering and owned defaults preview |
| `harness-settings-data.ts` | Harness defaults, agent settings and custom-role wire decoding |
| `harness-settings.ts` | Shared settings editor, captured view/endpoint reads and serialized save ownership |
| `session-spawns.ts` | Submitted spawn snapshots, provisional rows, polling and composer reconciliation |
| `new-session.ts` | Form state, host/harness controls, discovery coordination, workspace actions and submitted view ownership |
| `recovery.ts` | Host recovery settings/report wire data, view lifecycle and captured mutations |
| `bounce-data.ts` | Narrowed bounce previews and operation/target result contracts |
| `bounce.ts` | Host snapshots, selected bounce targets, operation polling and restart reconciliation |
| `session-relations.ts`, `subagents-view.ts` | Lineage wire decode and family link; the subagents takeover (tree, trace peek, signal composer) |
| `session-search.ts` | Query/match state, request sequencing, marks and serialized paging jumps |
| `browser-assets.ts` | Local vendor load deduplication, retries and disposal |
| `extension-ui.ts`, `extension-ui-data.ts`, `extension-display.ts`, `extension-dialogs.ts` | Typed extension requests, widgets/status, dialog cards and response ownership |
| `file-views.ts`, `file-view-data.ts`, `file-view-render.ts` | File/diff ownership, publication controls, narrowed wire data and diff rendering |
| `anchored-comments.ts`, `anchored-comment-data.ts`, `comment-anchors.ts` | Comment selection/editing, refresh ownership and durable quote/line marks |
| `session-controls.ts` | Header menu lifetimes, owned rename/model/thinking mutations and export resources |
| `composer-speech.ts`, `composer-notes.ts` | Dictation permission/recording/transcription ownership and persistent composer notes |
| `composer-drafts.ts`, `composer-images.ts` | Host-qualified drafts/history, spawn migration and asynchronous image batches |
| `composer-autocomplete.ts`, `session-references.ts` | Composer query/menu ownership and typed session references |
| `sidebar-render.ts` | Explicit row metadata and sidebar family, host, workspace and date projection |
| `sidebar-controls.ts` | Preferences, family pins, captured close endpoints, clipboard menus and pointer drag ownership |
| `sidebar-query.ts`, `sidebar-lists.ts`, `sidebar-activity.ts` | Query/scopes, list fan-out/indexing/polls and host-qualified seen tracking |
| `message-data.ts`, `message-render.ts`, `response-details.ts`, `message-groups.ts` | Narrowed message projection, retained response telemetry and deterministic tool groups |
| `live-tools.ts`, `streaming-render.ts`, `mood.ts` | Live tool lifecycle, coalesced owned frames and mood projection |
| `transcript.ts`, `transcript-cache.ts` | Tail/older/catch-up request ownership, pagination cursors and retained DOM |
| `session-activity.ts`, `side-chat.ts` | Turn/compaction timers, abort gate ownership and side chat views |
| `composer-submit.ts`, `prompt-delivery.ts` | Captured prompt/command/abort requests, optimistic ledger and owned queue rows |
| `message-stream.ts` | Captured stream tickets, event ownership, deduplication and reconnect timing |
| `session-view.ts`, `session-resume.ts`, `session-header.ts` | Selection/provisional view ownership, resume requests and narrowed header metadata |
| `app.ts`, `app-chrome.ts`, `app-bindings.ts`, `host-view.ts` | Typed composition/startup, page chrome ownership, registered static actions and host presentation |
| `rich-text.ts` | Markdown configuration, final highlighting, file links and copy controls |
| `diagrams.ts` | Diagram rendering/theme generations and lightbox controls |
| `clipboard.ts` | Native clipboard and insecure-context textarea fallback |
| `transcript-tree-data.ts` | Transcript tree nodes, filtered projection, branches and path/descent helpers |
| `transcript-tree.ts` | Tree modal (branch map, path pane, switchers), message-header branch actions and branch request ownership |
| `session-info-data.ts` | Session statistics, share and published page payloads |
| `session-info.ts` | Stats/process/share controls and artifact discovery ownership |
| `routines-data.ts` | Routine definitions, prompt versions and invocation payloads |
| `routines-view.ts` | Routine forms, catalogs, mutation/ledger ownership and polling |
| `terminal.ts` | Terminal lifecycle, pending opens, ticket/socket ownership and input |
| `display-preferences.ts` | Settings lifecycle, budget requests and device readouts |
| `themes.ts` / `theme-prepaint.ts` | Theme decoding, catalog refresh and synchronous cache restoration |
| `panel-resize.ts` | Sidebar/terminal size preferences and owned pointer drags |
| `usage-data.ts` | Explicit usage/limit payloads and host-qualified grouping |
| `usage-view.ts` | Range/filter requests, progressive summaries, charts and quota ownership |
| `search-data.ts` | Explicit search payloads, host pruning and result merging |
| `search-view.ts` | Fleet query lifecycle, facets and host-scoped result navigation |
| `skills-data.ts` | Narrowed directory, coverage, usage and refinement payloads |
| `skills.ts` | Skill directory/detail lifecycle, coverage controls, refine drafts and activation navigation |
| `helper-format.ts` | Labels, durations, metadata, input insertion and download filenames |
| `helper-identity.ts` | Host/session display identity and capability presentation |
| `helper-sessions.ts` | Workspace/date grouping, family trees, pinned rows and relation ordering |
| `helper-usage.ts` | Cross-host usage merging, chart calculations and quota presentation |
| `helper-markdown.ts` | Markdown URLs, math/diagram detection, file mentions and diff markup |

## Browser delivery

The final implementation passed strict checks, 938 backend tests, 277 browser
regressions, all independent UI scenarios and full desktop/mobile smoke. Kimi K3
through OMP (`kimi-code/k3`) cleared the five-commit implementation range
`fab8947..28627d1` without blocking findings.

The browser stage was delivered at `8ac580d617b5d3461ca4601a690b08ac839c23d1`.
[All five CI jobs passed on that exact commit](https://github.com/MrPink604/pi-dish/actions/runs/34633082275):
backend on Node 22.19.0, 22.x, 24.x and 26.x, plus the Node 24 browser job,
including regressions, independent UI scenarios and desktop/mobile smoke.
This records the completed browser milestone, not verification of future
catalog/metadata implementation. Later changes require their own checks.

The source finish line is met: first-party browser application logic is authored
in TypeScript with explicit state, request and view owners. `public/app.js` is
generated; edit `src/browser/app.ts` and rebuild. Static HTML contains action
names instead of executable event handlers.

## Ordered next work

The [remaining migration and simplification plan](docs/remaining-migration-plan.md)
is the forward work order; acceptance is recorded per milestone rather than
inferred from planning. Four Astra workers scoped the boundaries; Kimi K3, GLM 5.3 and
DeepSeek Flash each returned `ready` after independent critique and recheck.
The [review record](docs/remaining-migration-review-2026-09-15.json) retains the
initial findings, resolutions and exact reviewed document digests.

**M0 accepted (2026-09-16):** the compiler/port/runtime contracts and parser-backed
source-policy gate are integrated at `35ad0c4`, with all three implementation
reviewers accepting and [all five exact-commit CI jobs green](https://github.com/MrPink604/pi-dish/actions/runs/35079260428).
See the [M0 implementation record](docs/remaining-migration-plan.md#implementation-record--m0).

**M1 and M5 accepted (2026-09-16):** checked read/SDK/projection and
access/fleet/terminal implementations are integrated together at `dd618d6`,
with all three exact-model final-source acceptances and
[all five exact-commit CI jobs green](https://github.com/MrPink604/pi-dish/actions/runs/35091165431).
The [M1](docs/remaining-migration-plan.md#implementation-record--m1) and
[M5](docs/remaining-migration-plan.md#implementation-record--m5) records distinguish
moves, removed adapters, explicit behavior corrections, runtime evidence and limits.

**M2 and M6 accepted (2026-09-16):** routines/provenance and runtime-edge
implementations are integrated at `0b51e8a`, with the reviewed test-only
correction at `709830d` and
[all five exact-commit CI jobs green](https://github.com/MrPink604/pi-dish/actions/runs/35109156375).
The [M2](docs/remaining-migration-plan.md#implementation-record--m2) and
[M6](docs/remaining-migration-plan.md#implementation-record--m6) records include
independent routine/browser, real packaged-desktop and native harness proof,
the initial CI failure and its correction, and the Linux-only delivery limit.

**M3 and M4 accepted (2026-09-16):** publication/file and feature implementations
are integrated together at `940d669`, with all three exact-model final-source
acceptances and [all five exact-commit CI jobs green](https://github.com/MrPink604/pi-dish/actions/runs/35112220471).
The [M3](docs/remaining-migration-plan.md#implementation-record--m3) and
[M4](docs/remaining-migration-plan.md#implementation-record--m4) records include
independent real publication/comment/browser and coverage-index refresh proofs,
combined checks, 1,027 backend tests, 286 browser cases and both complete UI suites.
Shared root/build integration remains serialized; the mandatory simplification and
repository-closure phases remain open.

**M7 and the C1 tools checkpoint accepted (2026-09-16):** integrated together at
`0e8faa1`, with [all five exact-commit CI jobs green](https://github.com/MrPink604/pi-dish/actions/runs/35123904656).
The [M7 record](docs/remaining-migration-plan.md#implementation-record--m7)
and [C1 tools record](docs/remaining-migration-plan.md#implementation-record--c1-tools-checkpoint)
separate exact-source reviews, parent runtime/native-desktop proof and remaining
closure scope. M0–M7 product migration is accepted. C1 is not complete from its
bounded checkpoints; the remaining R packages and final repository closure are required.

**R5, R12 and the C1 runner/support checkpoint accepted (2026-09-16):**
main `6f521cc` passed [all five exact-commit CI jobs](https://github.com/MrPink604/pi-dish/actions/runs/35137099031).
The [implementation ledger](docs/remaining-migration-plan.md#implementation-record--r5)
records parent HTTP/WebSocket/SSE proof, real offline highlighting, 1,027 backend
tests, 286 browser cases and both complete UI suites. Relay mechanics no longer
duplicate settlement/header handling, authorization policies remain separate,
and the handwritten highlight loader is replaced by the pinned bundler.
This acceptance does not include R1/R8 or their dependent packages, the other
unfinished R packages, or full C1/C2 closure.

**R2, R3, R6, R8, R10 and the C1 native-canary checkpoint accepted (2026-09-16):**
main `272a338` passed [all five exact-source CI jobs and required steps](https://github.com/MrPink604/pi-dish/actions/runs/35163287240).
The [integration record](docs/remaining-migration-plan.md#implementation-record--r-integration-delivery)
separates frozen-source reviews, parent native/HTTP/production-browser proof,
the original Node 22.x settings-lock fixture failure and its deterministic
test-only correction. Local checks covered 265 compiler-owned sources, 1,041
backend tests, 291 browser cases, all eight scenarios and desktop/mobile UI.
R7's composition dependency and R9's pane-policy dependency are released.
**R1 and R11 accepted at main `2181e5b`:** the same required exact-model/High/OMP
reviewers accepted complete revised sources `5d1728a` and `55ba88e`; parent
actual-byte and decoded-proof audits passed. Their combined local integration
passed check (265 sources), 1,044 backend tests, 291 browser cases, all eight
scenarios and full desktop/mobile UI. Parent also exercised seven reference
identities through installed CLI, HTTP and the production browser.
[All five exact-source CI jobs and required steps passed](https://github.com/MrPink604/pi-dish/actions/runs/35177938477);
R4's final dependent consumer is released. See the [R1](docs/remaining-migration-plan.md#implementation-record--r1)
and [R11](docs/remaining-migration-plan.md#implementation-record--r11) records.
R7 is accepted on `a441edab`: three complete same-source reviews, parent
actual-read audits, integrated local/native proofs and all five exact-source CI
jobs passed. R9 is accepted on `29f9639`: three whole-source reviews, parent
actual-read audits, integrated local gates and desktop/pending/mobile proof,
and [all five exact-source CI jobs](https://github.com/MrPink604/pi-dish/actions/runs/35183385236)
passed. R4 is accepted on `4cae602`: all three audited whole-source ACCEPTs
on `db5dfa9b`, integrated local checks, 1,052 backend tests, 293 browser cases,
all eight scenarios and independent HTTP/browser proofs passed.
[All five exact-source CI jobs and eleven required steps passed](https://github.com/MrPink604/pi-dish/actions/runs/35194783835).
The earlier quota stop and incomplete-read claims remain in the
[R4 review record](docs/r4-review.json). C1 was subsequently accepted and
delivered on exact main `f0b7721931ae11ed957888b063da81d4fbe000dc`;
[all five jobs and 11 required steps passed](https://github.com/MrPink604/pi-dish/actions/runs/35406720021).
The earlier `18e124e` timing run remains failed history rather than being
relabeled. C2 retains both records.

1. **Product migration accepted (M0–M7).** Actual session-read/SDK/projection,
   routine, publication/file, feature, fleet/terminal, runtime-edge and server
   composition owners are checked. The original 30 authored product JS files and
   seven uncovered extension TS files have their implemented compiler/runtime
   owners; the small root launcher is policy-free and strict-checkJs.
2. **Simplifying refactors accepted (R1–R12).** The exact evidence and review
   files remain authoritative. C2 links each deletion/retained-check ledger in
   [`c2-simplification-results.json`](docs/c2-simplification-results.json)
   without rerunning or reopening those milestones.
3. **Repository delivery closed (C1 and C2 accepted).** C2's source policy rejects
   unclassified executable paths, missing/stale/orphan generated outputs, stale
   exceptions and inaccurate generated attributes.
   [Source](docs/c2-source-coverage.json),
   [compiler](docs/c2-compiler-coverage.json),
   [simplification](docs/c2-simplification-results.json) and
   [delivery](docs/c2-delivery-evidence.json) evidence remain separate. Exact
   final review, parent integration and pushed-main CI are bound by the
   [final acceptance receipt](docs/c2-final-acceptance.json) and its
   [evidence archive](docs/c2-evidence-archive.json); `main` is `1dc8bf8` and its
   exact-commit CI passed all five jobs and eleven required steps. The tracked
   reports stay byte-identical to the reviewed hashes: the receipt binds the
   delivery instead of rewriting an accepted report's own digest.

The prior [browser contract](docs/browser-contract-cleanup.md),
[shared helper](docs/shared-runtime-helpers.md) and
[lifecycle](docs/session-lifecycle-migration.md) stages are delivered boundaries,
not the remaining queue. Their Fable reviews and implementation/CI evidence stay
in their stage records.

The new plan separates source coverage, compiler coverage, actual simplification
and delivery. Each package needs concrete ownership/deletion and behavioral
evidence. Keep external validation, policy-specific lifetimes and action-time
authority checks; similar-looking mechanisms are not necessarily redundant.
There is no scheduled framework adoption, generic service/repository layer or
wholesale persistence/deployment rewrite. The plan defines dependency waves and
explicit owners for shared server, index, SDK and browser integration.

## Next-stage plan review

On 2026-09-15, Anthropic Fable 5.1 (`claude-fable-5-1`) reviewed all three plans
through Claude Code 2.1.269 with `--effort high` and only Read/Grep/Glob tools.
The initial review of `b7d34afbab16ec2b210ff6f389422753b2811cb4` approved all
three plans with no blocking findings and seven nonblocking observations.
The clarified plans at `9dee6d30565813db7df8c4376949c7574872082f` received a
second explicit **APPROVED** disposition, again with no blocking findings.

| Plan | Signoff | Implementation-start gate |
| --- | --- | --- |
| Browser contract cleanup | APPROVED | Task 1 contract freeze precedes the parallel implementation wave. |
| Shared runtime helpers | APPROVED | Inventory can start; implementation freeze uses Stage 1's contract decisions. |
| Session lifecycle migration | APPROVED | Inventory/baseline can start; implementation freeze waits for Stage 2's final helper paths. |

The [complete review reports and snapshot hashes](docs/migration-plan-review-2026-09-15.json)
record session `30b43123-cc76-464b-a251-c106d376b7ff`, the exact reviewed
commits, model/effort, maintainer checks and reviewer limitations.

| Observation | Resolution confirmed in re-review |
| --- | --- |
| O1: dual compiler environments | Require both programs and a Node-only ES2022 probe. The predicted ambient `Buffer` collision was disproved; Fable corrected that premise. No speculative shim was added. |
| O2: dynamic helper consumers | Explicitly include lint-global derivation and CommonJS/VM compatibility consumers in the export inventory. |
| O3: shared fixture ownership | Both browser fixture surfaces belong to the integration lead. |
| O4: runtime paths | Name `harnesses.ts` and consume its descriptor-owned paths rather than recomputing them in launch code. |
| O5: injected read ports | Distinguish observations/lookups from lifecycle policy; do not hide authority decisions in unchecked callbacks. |
| O6: bridge import gate | Add isolated Node/declaration path checks while retaining real host canaries and explicit skip reporting. |
| O7: masked type negatives | Existing construction-based negative checks already address readonly assignments masking wrong-value errors. |

The follow-up's two nonblocking implementation-record notes remain part of the
handoff: keep the narrow extension-relative declaration probe under `test/` with
an explicit compiler invocation, and record the exact Node-only helper probe
command at the integrated checkpoint.

This remains **plan signoff only**, not implementation clearance. The plan
reviewer ran no build, compiler, lint, test or runtime checks. The maintainer ran
the two no-emit probes recorded in the evidence file and documentation checks.
Browser contract implementation now has its own stage record; every stage still
requires implementation verification and review before delivery.

## Review and verification

For each implementation chunk: define the boundary, migrate it, run the relevant checks,
commit locally, get the authorized external review of the commit(s), resolve
findings and re-review any fixes before pushing. Preserve
host/session ownership, local browser assets and existing deployment paths.
Follow [AGENTS.md](AGENTS.md) and [the test matrix](docs/testing.md) for required
checks. Documentation-only changes need content and link checks. After a chunk
ships, update this page's checkpoint, completed inventory and next step so the
status stays current.

Earlier CI baseline: `fab8947` (transcript pagination).

- Fable 5.1 cleared the checkpoint before push.
- Strict checks, 936 backend tests, 252 browser regressions, independent UI
  scenarios and full desktop/mobile smoke passed locally.
- [All five CI jobs passed](https://github.com/MrPink604/pi-dish/actions/runs/34626615561):
  backend on Node 22.19.0, 22.x, 24.x and 26.x, plus the Node 24 browser job.
- This is checkpoint 38 evidence only. Use the CI run for the exact final commit
  to verify the completed browser delivery.

## Completed work before the current stage

- Baseline maintenance and test isolation/CI: completed 2026-09-09, including
  SSH-forward cleanup and host-aware session/composer/family ownership fixes.
- Mobile session chrome and composer redesign: completed 2026-09-10;
  [design and mock](docs/design/mobile-chrome-composer.md).
- Typed session/model API contracts, browser build and model-selector baseline:
  completed 2026-09-10; [baseline evidence](docs/model-selector-baseline.md).
- Session-store migration: completed 2026-09-10. Host connections, per-host session
  loading, thinking selector, host catalog and harness discovery: completed
  2026-09-11. Their current responsibilities are listed above.
- CI synchronization fixes: completed in `ac0d272`, before harness discovery.

The [framework assessment](docs/browser-framework-assessment.md) records the
vanilla TypeScript decision and retains criteria for a possible future experiment.
Historical plans in `TASKS/` and `docs/history/`, including the
[original RPC gap audit](docs/history/2026-07-rpc-gap-audit.md), are not the current
work queue. Check current code and tests before treating an old gap as open work.

## Product limitations outside the migration

- OMP does not expose bridge queue-list/cancellation. Prime exposes both over
  its daemon (queue state in the session row, queued follow-up cancellation).
- Prime 0.10 has no extension UI and no model catalog for the new-session
  picker; [docs/prime-agent.md](docs/prime-agent.md) lists the remaining gaps.
- General terminal component factories and custom tool/message renderers have
  no browser serialization path; see [the historical scoping](EXTENSION_WEB_UI_SCOPING.md).
- Additional OMP host commands need individual evaluation; a command that opens
  a TUI-only interaction must not strand a web user.

Current supported behavior comes from the harness wrappers and server capability
projection; [README.md](README.md) summarizes it. A TypeScript conversion alone
does not add harness capabilities.
