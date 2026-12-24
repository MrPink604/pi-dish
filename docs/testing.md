# Testing baseline

The maintenance testing stage prepares the existing Express/CommonJS and plain
browser scripts for small refactoring changes. Keep the integration paths green
as boundaries move; extend the focused regressions when a defect exposes a gap.

## Supported tooling and automated checks

The [Tests workflow](../.github/workflows/tests.yml) runs on pushes to `main`,
pull requests, and manual dispatch. All jobs use Ubuntu 24.04 x64 and `npm ci`.

| Tool / environment | Checked scope |
| --- | --- |
| Node 22.19.0 | Exact minimum from `package.json`; lint, types, full backend |
| Latest Node 22, 24, 26 patches | Lint, types, full backend on each major |
| Node 24 + Playwright 1.65.0 managed Chromium | Focused browser tests, eight independent smoke features, full desktop/mobile smoke |
| Bun 1.3.14 | OMP bridge fixture execution in backend jobs |
| Pi SDK/TUI 1.5.1, pinned together | Real Pi bridge canary in every backend job; local host Pi must match |
| OMP 18.5.0 | Opt-in real CLI canary, including fast-mode on/off provider payloads, verified locally on 2026-10-04 |
| Prime Agent 0.10.2 | Opt-in real CLI canary over the resident daemon: managed launch, streaming, queue update/cancel, abort, tree, same-pane restart, roster-proven close, resume, and manual-TUI ownership refusal (daemon protocol verified live on 2026-11-03); see [prime-agent.md](prime-agent.md) |
| Antigravity CLI (`agy`) 1.5.10 | Backend suite drives a fake `agy acp` agent built from captured frames (`test/acp-session.test.js`) and launches the real `lib/agy-relay.js` in an isolated tmux server. `test/agy-acp.test.js` covers registration, SSE turn, ask round trip, close/resume, a dropped-server-connection turn that still finishes in the mirror, and the `agy models` catalog through one fake `agy` command (`models` prints the listing; anything else runs the ACP stand-in, which offers `xhigh` only on Hydrogen). `test/agy-import.test.js` covers import, stale re-import with backups, the live-session skip and stale-resume load via the fake `session/list`/`session/load`. `test/agy-lifecycle.test.js` covers hibernation and wake, no hibernation while busy, a killed agy child leaving partial text, and recovery continuation across a second server boot. Real end-to-end checks run manually on 2026-11-17. No automated real canary; see [TASKS/antigravity-acp.md](../TASKS/antigravity-acp.md) |

Linux is the automated baseline. Other operating systems are outside this
matrix. Node's `>=22.19.0` engine declaration does not imply
that every intervening or future major has been tested. Native `node-pty`
installation requires a compiler and Python; terminal/lifecycle tests require
tmux and zsh. Install Bun on PATH before running the full backend suite.

CI sets `PI_DISH_PI_COMMAND` to the lockfile's Pi executable and runs it against
a local fake provider. Local runs instead resolve the host Pi and check its
version against the bundled SDK. Missing Pi can skip that canary; inspect the
test summary and report skips. Loopback alias tests also report a skip on
platforms without `127.0.0.2`. Real OMP/Prime canaries remain explicit commands
documented in [README](../README.md#development); neither uses paid providers.

## Commands

```sh
npm ci
npm run test:browser:install
npm run check
npm test
npm run test:browser
npm run test:ui:scenarios
npm run test:ui
```

Use `npm test` rather than invoking `node --test` directly: the runner owns a
single `TMPDIR` for all backend fixtures and removes it on exit, including
SIGINT/SIGTERM. UI smoke, Playwright fixture hosts, and opt-in harness canaries
own their scratch homes too. On Linux, startup reaps recognized scratch paths
older than one hour only for the current user. Live owners (PID plus start
time) and subprocesses still referencing a path protect it; unmarked paths
from older checkouts are deferred while any older-style test run may need them.

UI smoke uses a fake `omp models --json` catalog; it never starts the installed
OMP. Opt-in real OMP tests share native addons per executable under
`$XDG_CACHE_HOME/pi-dish/omp-test-natives` (default `~/.cache`), outside the
isolated test homes. The cache can be removed when those tests are idle.

On a fresh supported Linux image, `npx playwright install --with-deps chromium`
also installs browser OS dependencies. `CHROME_BIN` overrides the managed browser
for local debugging. The browser workflow retains focused-test traces and
screenshots from `test-results/` for seven days on failure; all suite output is
available in the job log. Failure excerpts are also published as check
annotations, so they can be inspected without downloading authenticated logs.

The [file-view video spec](../test/browser/file-views.spec.ts) uses a fixed,
seekable VP8 WebM for playback, seeking, and pause-on-collapse. It also checks
that video collapse survives a transcript remount without leaking across hosts.

The [3D model viewer spec](../test/browser/model-view.spec.ts) runs at phone
width (`390×844`) against a generated GLB with an external 4×4 RGBA8+zstd
`.ktx2` texture over a bearer-authenticated peer host, checking lazy versioned
bundle loading, `apiVersion` skew rejection, blocked external URIs, 25 MB load
gating, camera view chips, PNG snapshot download, theme background updates,
and WebGL disposal on close.

`npm run lint` applies correctness rules to repository JavaScript, including
undefined names, duplicate arguments/keys/cases, unreachable code, unsafe
finally blocks, and invalid `typeof` comparisons. Browser script globals are
derived from the actual helpers and app declarations. Generated/vendor assets,
historical docs, and agent working directories are excluded. This deliberately
does not introduce formatting rules or a repository-wide style rewrite.

`npm run typecheck` compiles the strict TypeScript foundation in `src/core/`
into a temporary directory and compares its JavaScript and declarations with
the checked-in `lib/` output. Stale or orphaned generated files fail the check;
check mode never repairs them. Tests and deployments execute those same checked-in
CommonJS files. Run `npm run build:core` to regenerate after source edits.

The same command checks compile-only consumers in `test/types/core.ts`, including
negative cases for mixed identity types and unvalidated response/store payloads.
It also checks every compiler-owned build/tool/test implementation and its
checked-in runtime output. `npm run build:tools -- --check` covers build and
development tools; `npm run build:tests -- --check` covers pure Node tests and
support, browser-capable VM/Playwright tests, and UI smoke/scenarios through
separate strict programs. Missing, stale, orphaned and wrong-mode outputs fail
without being repaired. Build mode removes obsolete test declarations after a
source moves to a no-declaration program.

`npm run typecheck` also runs `npm run build:vendor -- --check`. The vendor
builder recreates its 29 pinned outputs in a temporary directory and compares
bytes and modes without repairing the checkout; obsolete files in its owned
KaTeX font directory fail as orphans.

The Node-test program's actual compiler membership excludes `lib.dom.d.ts` and
all `src/browser/` producers. Node-run tests of the browser bundle live in the
browser-capable program with their exact source projections while retaining
their generated `.test.js` discovery paths. Six native fake-host, boundary and
recovery fixtures executed directly by Bun are strict no-emit members of
`tsconfig.extensions.json`. Subprocess drivers are checked fixture files rather
than hidden `-e` implementations. The source policy accounts for all 928
existing JS/JSX/MJS/CJS/TS/TSX/MTS/CTS paths and five shell paths, including
paths outside its historical authored roots and any executable path tracked
under `.amp`. Untracked `.amp` remains untouched. Declared shell paths are
unioned with discovered executable additions, then checked independently for
Git tracking and index mode `100755`. Non-following worktree metadata must show
a regular file at mode `0755`; a symlink, other object kind, missing body or
mode-only change is a gate failure. The policy rejects unclassified additions
and stale exceptions, validates all 469 generated mappings, and asks Git for
the effective `linguist-generated` value of every repository path, so
bare, unset, false and nested overrides cannot bypass the gate. Exact fixture,
vendor, historical-document and shell inventories live in
[`c2-source-coverage.json`](c2-source-coverage.json); actual membership for all
12 compiler programs lives in [`c2-compiler-coverage.json`](c2-compiler-coverage.json).

`tsconfig.configs.json` strictly checks the actual `eslint.config.js` body and
`playwright.config.ts`; the latter uses Playwright's existing host transform.
No TypeScript runtime loader or Node minimum change is required.

`npm test`, Playwright and the UI runners continue to execute generated `.js`
paths except for the intentionally Bun-executed native `.ts` fixtures.
Playwright's `testMatch` is generated-JS-only; source `.spec.ts` files are
compiler inputs, not a second discovery surface. Browser fixture contracts live
in a checked test-owned `.ts` module; production desktop/mobile scenarios
explicitly run without fixture instrumentation. Regenerate emitted test outputs
with `npm run build:tests`.
All browser implementation in `src/browser/` compiles strictly, including the
application entrypoint, static bindings, state, transport and feature controllers. See
[TypeScript migration guide](typescript.md) for the exact migrated scope.

Browser API and state unit tests execute the checked-in `public/browser.js`.
After editing `src/browser/`, run `npm run build:browser` before `npm test`;
`npm run check` catches stale output without regenerating it.

## Coverage map for refactoring

| Boundary / behavior | Regression entrypoint |
| --- | --- |
| Browser build drift/type failures, request routing and malformed responses | `test/browser-build.test.js`, `test/browser-api.test.js`, `test/browser/api-boundary.spec.js`, `test/types/browser-api.ts` |
| Session/model API projection, malformed rows and mutation contracts | `test/session-api.test.js`, `test/types/core.ts`, existing server model/list tests |
| Core compilation, stale output/declarations, failed builds, orphan detection | `test/core-build.test.js`, `npm run typecheck` |
| Identity types, request payload boundaries, harness and process shapes | `test/types/core.ts` (compile-only) |
| Core route canonicalization, byte framing, request correlation/cleanup, host stores and process proofs | `test/core-contracts.test.js` plus existing bridge/API/lifecycle suites |
| Wire envelope validation, malformed responses, unknown events and transport survival | `test/transport-frames.test.js` plus existing bridge/RPC protocol suites |
| Typed RPC startup validation, failed-child cleanup, delta snapshots and recovery ownership | `test/rpc-session.test.js`, `test/transport-frames.test.js`, `test/session-recovery.test.js` |
| Typed bridge registry validation, pre-hello claim protection and session-switch replay ordering | `test/bridge-session.test.js` |
| Lifecycle advice/report versus authority, observer/control separation and uncertain outcome types | `test/types/core.ts` through generated declarations |
| Canonical resume flights, close intent/rollback, restart exclusion, cleanup quarantine and real placement | `test/tmux.test.js`, `test/server.test.js`, `test/rpc-session.test.js`, `test/routines.test.js`, `test/routines-api.test.js` |
| Recovery bounded inspection, malformed evidence, handshake rechecks and no uncertain-delivery replay | `test/recovery-runner.test.js`, `test/session-recovery.test.js`, real Pi bridge integration |
| Production Bounce activity races, final guards, stopped replacement outcomes and proved reload completion | `test/session-bounces.test.js`, browser Bounce scenarios and desktop/mobile smoke |
| Memory-pressure hibernation thresholds, process-tree classification, bounded `eval` scan, selection/skip/wake policy and recovery pending status | `test/session-hibernation.test.js`, `test/session-bounces.test.js`, `test/session-command-handlers.test.js`, `test/recovery-runner.test.js` |
| Web Push finished/waiting transitions, baseline and vanished sessions, VAPID key creation, subscription admission/mismatch, peer skipping and gone-endpoint grace | `test/push-notifications.test.js`; the service worker and settings flow were smoke-checked against a real push service |
| File uploads: per-session directory, safe names, size limit (declared and streamed), cleanup, prompt reference line, and a proxied upload outlasting the hub's first-response timer | `test/upload-handlers.test.js`, `test/remote-hosts.test.js` |
| Vault approvals: bridge loopback/token admission, fleet-proxy refusal, request lifecycle/expiry, 15-minute grants, push payload (including short ref display), approval card escaping, session attachments (durable 0600 store, replace/100 cap, field-subset matching, expiry, mid-request and save-failure removal, policy/private/harness/short-id refusals, strict audit `by: "attachment"` + `sessionRef`, 301-char ref, leak check), item search route (locked/offline/busy/timeout/bad JSON/flag safety/no text leak), browser attach UI (desktop header button, phone `🔑 Vault` chip, two-child poll-stable panel, field defaults + secure-note `notes`, device picker, locked/offline/old-host/error states, private/harness/resumable gates, new-session picker + clearing rules, message `vault` hints + `🔑` chips, version skew, 390x844 layout & keyboard/a11y), the agent CLI envelope and `pid`-ancestry identity (nearest non-nested ancestor, short ref for `explicit`/`env`/`cwd`), `<vault-attachments>` send hints and stripping, the agent sync probe (locked/failed refusal), refusal before approval (missing item/field) explained through the check probe, and creates (no window or grant, create card, CLI envelope/reply, folder made once and the generated password passed to `bw` only on stdin) | `test/vault-approvals.test.js`, `test/browser-vault-approvals.test.js`, `test/browser-session-spawns.test.js`, `test/browser-message-render.test.js`, `test/browser/vault-approvals.spec.js`, `test/vault-cli.test.js`, `test/helpers.test.js`, `test/session-command-handlers.test.js`, `cargo test` in `vault-listener/`; listener ↔ `aac` v0.11.0 ↔ pi-dish approve/window/deny/locked paths and the create approve/deny/duplicate-name paths were smoke-checked end to end with a stub `bw` |
| Hub-deployed hosts: deploy normalization and argv, bundle upload once per hash, VAPID install, bridge discovery link, per-session token gate, host exit with the ssh session, and a probe deadline passing before a slow forward opens | `test/remote-hosts.test.js` through `test/fixtures/fake-ssh.js` (remote commands run locally against a temp "far" HOME); idle release and real-ssh deploy/spawn/close were smoke-checked against `ssh localhost` |
| Sidebar query/scopes, list polling and unread ownership | `test/types/browser-sidebar-lists.ts`, `test/browser/sidebar-lists.spec.js` |
| Sidebar row controls, close endpoints, menus and drag lifetime | `test/types/browser-sidebar-controls.ts`, `test/browser/sidebar-controls.spec.js` |
| Sidebar metadata, host collapse and search authority | `test/browser-sidebar-render.test.js`, `test/types/browser-sidebar-render.ts`, family/search/multi-host UI smoke |
| Composer autocomplete query/menu ownership and session references | `test/browser-composer-autocomplete.test.js`, `test/types/browser-composer-autocomplete.ts`, `test/browser/composer-autocomplete.spec.js` |
| Composer drafts/history, spawn migration and image batch ownership | `test/browser-composer-drafts.test.js`, `test/types/browser-composer-drafts.ts`, `test/browser/composer-drafts.spec.js` |
| Sent-prompt sheet (newest first, owner-captured insert, phone width) and Settings → Sent prompts list/clear | `test/browser/prompt-history.spec.js` |
| OMP predicted next prompt: stored-entry rules, stream delivery and retirement; composer row guards, insert without sending, phone width | `test/session-files.test.js`, `test/transport-frames.test.js`, `test/browser/composer-prediction.spec.js` |
| Dictation permission/take/transcription and persistent-note lifetimes | `test/types/browser-composer-speech.ts`, `test/browser/composer-speech.spec.js`, synthetic-microphone UI smoke |
| Header menu attempts, rename/mutation ordering, preference debounce and export lifetimes | `test/types/browser-session-controls.ts`, `test/browser/session-controls.spec.js`, existing selector/identity specs |
| Anchored comment decoding, refresh/editor races, selection and mark lifetimes | `test/browser-anchored-comments.test.js`, `test/types/browser-anchored-comments.ts`, `test/browser/anchored-comments.spec.js` |
| File/diff decoding, publication races and lazy patch ownership | `test/browser-file-views.test.js`, `test/types/browser-file-views.ts`, `test/browser/file-views.spec.js` |
| Extension request decoding, dialog stashing/response ownership and timed displays | `test/browser-extension-ui.test.js`, `test/types/browser-extension-ui.ts`, `test/browser/extension-ui.spec.js` |
| Markdown escaping, local assets, diagram races/retention and copy lifetimes | `test/browser/rich-text.spec.js`, `test/types/browser-rich-text.ts`, `test/ui-smoke.js` |
| Transcript tree filters/branches, retained controls and reopened views | `test/browser-transcript-tree.test.js`, `test/browser/transcript-tree.spec.js`, `test/types/browser-transcript-tree.ts`, `test/browser/menu-ownership.spec.js` |
| Session stats/share/process/artifact ownership and mutation errors | `test/browser-session-info.test.js`, `test/browser/session-info.spec.js`, `test/types/browser-session-info.ts` |
| Routine form/catalog/mutation/ledger ownership and draft retention | `test/browser-routines.test.js`, `test/browser/routines.spec.js`, `test/types/browser-routines.ts`, `test/ui-scenarios/routines.js` |
| Terminal wire contracts, pending opens, sockets/tickets and input disposal | `test/browser-terminal.test.js`, `test/browser/terminal-ownership.spec.js`, `test/types/browser-terminal.ts`, `test/ui-scenarios/mobile.js`, `test/ui-smoke.js` |
| Display settings races, theme startup and pointer disposal | `test/browser-display.test.js`, `test/browser/display.spec.js`, `test/types/browser-display.ts`, `test/browser-build.test.js`, `test/ui-smoke.js` |
| Usage decoding, late limits, partial fleet navigation and disposal | `test/browser-usage-view.test.js`, `test/browser/usage-view.spec.js`, `test/types/browser-usage-view.ts`, `test/ui-scenarios/usage.js` |
| Advanced-search decoding, query races and retained controls | `test/browser-search-view.test.js`, `test/browser/search-view.spec.js`, `test/types/browser-search-view.ts` |
| Skills payloads, detail/refine ownership and host-scoped activation | `test/browser-skills.test.js`, `test/browser/skills.spec.js`, `test/types/browser-skills.ts`, `test/ui-scenarios/skills.js` |
| Related-session controls and in-session query/paging ownership | `test/browser-session-navigation.test.js`, `test/browser/session-navigation.spec.js`, `test/browser/feature-ownership.spec.js`, `test/types/browser-session-navigation.ts` |
| Bounce wire data, queued snapshots, polling and retired controls | `test/browser-bounce.test.js`, `test/browser/bounce.spec.js`, `test/types/browser-bounce.ts`, `test/ui-scenarios/bounce.js` |
| Recovery wire data, settings/report owners and retired actions | `test/browser-recovery.test.js`, `test/browser/recovery.spec.js`, `test/types/browser-recovery.ts` |
| Fleet view: host capacity snapshot, health route/auth, `load` CLI, per-host cards, polling and retired responses | `test/host-health.test.js`, `test/server.test.js`, `test/host-auth.test.js`, `test/session-control-cli.test.js`, `test/skills-cli.test.js`, `test/browser-fleet-view.test.js`, `test/browser/fleet-view.spec.js`, `test/ui-scenarios/fleet.js` |
| Agent CLI output bounds (`/api/sessions` opt-in `limit`/`fields`), server-state verbs (`host`, `config`, `usage`, `models`, `share`) and skill CLI `--help` | `test/sessions-cli-bounds.test.js`, `test/skills-cli.test.js`, `test/session-control-cli.test.js`, `test/comments-cli.test.js`, `test/skill-client-ingress.test.js` |
| New-session form lifecycle, workspace action owners and disposal | `test/browser/new-session-shell.spec.js`, `test/types/browser-new-session.ts` |
| Shared helper CommonJS/browser delivery, generic row types and narrowed content | `test/helpers.test.js`, `test/browser-shared-helpers.test.js`, `test/types/browser-shared-helpers.ts`, `test/browser-build.test.js` |
| Spawn acceptance/status decoding, provisional keys and retained launch owners | `test/browser-session-spawns.test.js`, `test/browser/session-spawns.spec.js`, `test/types/browser-session-spawns.ts`, async-spawn UI smoke |
| Harness settings decoding, modal replacement, captured save endpoints, model comboboxes and settings tabs | `test/browser-harness-settings.test.js`, `test/browser/harness-settings.spec.js`, `test/types/browser-harness-settings.ts`, `test/omp-web-pilot.test.js` (settings API against the fake CLI), models UI scenario, desktop UI smoke |
| New-session model/thinking preferences, defaults owners and blur/pointer layout | `test/browser-new-session-options.test.js`, `test/browser/new-session-options.spec.js`, `test/types/browser-new-session-options.ts`, models UI scenario |
| Published-page comment decoding, cross-node anchors, mobile drafts and delayed refresh/delete ownership | `test/browser/artifact-comments.spec.js`, `test/types/browser-artifact-comments.ts`, `test/browser-build.test.js` |
| Published page/share origin isolation (CSP sandbox, page-scoped comment routes and their CORS, hub relay) | `test/server.test.js`, `test/fleet-artifacts.test.js`, `test/browser/page-isolation.spec.js` (real server: page script cannot read app storage, relative assets and overlay work) |
| Published-page forms: format validation and errors, declarations only from a tolerant tag scan (comments, quoted attribute values, `data-type`, nested `<template>` and `</template>` in a comment, `</script-…>` and non-HTML whitespace not ending a script), answer checks, message escaping, literal delivery to OMP (`^foo$`, `@file`, `+500k`, magic keywords) and as written to pi/ACP, `/cmd` and `!cmd` never leading, a host refusal failing the receipt, prompt-or-follow-up decided by the bridge at admission (`followUpIfBusy`; a buffered or unconfirmed admission is uncertain and advances nothing), UTF-8 byte budget, resolved-image wire size and serialized answer budget, a GET body over budget answered with a short 413, store (0600, durable receipts, current answers apart from history and found by the exact-submission URL, revocation winning, fail-closed on a corrupt or unreadable file or a malformed or inconsistent record), no authority in page HTML, owner gate (cross-origin, `null`, spoofed X-Forwarded-Host, wrong scheme, cross-site, Origin-stripped writes, missing or unknown `X-Pi-Dish-Form-Client`; `PI_DISH_PUBLIC_ORIGINS` validation; text/plain 415; public listener 404; outside allowlist CORS), relay hardening (normalizing proxy never sees a path outside the page or form routes; supported asset names (`//`, literal `\` and `%`) reach the owner through both hub listeners; malformed ids refused before relaying; every spelling of `/hosts/<peer>/api/page-forms` 403; cut-off owner body 502, HEAD relayed with the owner's metadata; a long CJK comment reply within the comment limit; pre-feature peer refused; bare `/forms` link discovered), stale fingerprint/revision 409, answers readable when the prompt arrives, idempotent and evicted-id retries, failed/unresolved receipts, outcome-write failure lock, token rotation on any rebind (HTML or renderer changed, a form added after publishing bound at its first answer) and stored-recipient reads, receipts kept across the file renderer, private-session PIN gate, `pi-dish-pages answers` with a `-`-leading token or `--`; owner view (preview link, defaults, changed marks, a draft kept across a reload of its tab, a stale-base draft kept in the controls and refused with Submit disabled until the separate override, a double-click stopping at the conflict, a receipt after a reload keeping edits typed since, review-build keys removed, a tab's draft restored before its pending submit is checked, edits during a pending submit, revision, 44px targets, same id until confirmed, a pending submit owned by its tab, a failed lookup leaving it pending, Check again keeping edits, an older receipt never moving the form back, only the checked pending id cleared), a page script's read/submit attempts and framing refused | `test/page-forms.test.js`, `test/omp-bridge-compact.test.js`, `test/browser/page-forms.spec.js` |
| Page cards: CLI publish and its message on an older server, list/HTML/send directly and through a hub, exact message and OMP literal text, one send per id, size/JSON/header/session checks, automatic rate limit, `Origin: null` refusal, private cards shut on both listeners after delete, unlink or a later move, `page_cards` stream event; in the browser: phone and desktop full screen keeping page state, value bar, switches, forged messages, a hostile page against TCP and UDP listeners (own Trusted Types policy, new documents, IPv6 literal origin), peer host, missing/revoked/unstyled card | `test/page-cards.test.js`, `test/browser/page-cards.spec.js` |
| Review decks: hard bounds and their errors, answer checks (defaults, other, notes), the delivered message (selected values kept with `other`, OMP syntax defused), media only from the session's reach (no fuzzy match, no symlink escape, published `/page/<token>` checked) and served through a hub's `/hosts` proxy, `review_updated` on the session stream, CSRF `X-Pi-Dish-Client: 1` gate (forwarded through `/hosts`) and side-effect-free `HEAD …/wait`, 64 KiB submit body cap, unknown/deleted private session 404s and review purge on `DELETE /api/sessions/:id` (without touching a surviving session whose id a deleted child claimed), a waiting CLI taking the answers with no message, CLI wait retry/error on dropped or malformed responses, failed waiter writes staying pending for fallback delivery, timer `settle` error handling, one message when nothing waits, the grace period for a detached waiter, idempotent submission ids, delivery once after a restart, owner-only store, the bot `request_review` tool; full reviews (every full-mode bound, exhibit and document rule with its refusal, the dead-section rule, `?modes=full` gating of the list, stream, `get` and `lookup` with the answer set intact, documents stored as `text/plain` assets with the 256 KiB cap, three open full reviews per session, a bot's message naming `review_answers`, the bot's `review_answers` tool, and the CLI refusing a full review on a host without `reviewsFullV1` before posting), and the inline browser deck (390×844 Solarized Dark & Graphite, one-card stepping, defaults, lightbox, `sessionStorage` drafts across reload for non-private sessions and in-memory-only drafts for private sessions, Focus mode, off-screen jump bar, stream reconnect recovery and forward-only merge, unchanged deck focus/caret preservation across transcript re-renders, persisted `submissionId` on untouched quick-submit, authenticated revocable `blob:` shots on bearer peers, SSE delivery clearing `sending…`, `/hosts/<peer>` proxy, submit error recovery, a dismiss in flight keeping the deck busy across a session switch, and 404/DOM version-skew degradation); the review view (390×844 standalone from `history.length` 1: inbox → review → next → Back → Back staying in the app, all cards on one page, drafts shared with the inline deck both ways, "Open ⤤", submit auto-advance through a peer deck to "All caught up", cold opens by URL and notification with Back and ✕ staying in the app, the short `?review=<rv_id>` form keeping one identity across Next/Previous and its draft, a private review PIN-gated and absent from the URL (before and after unlock) and history state, an unlisted id kept out of the URL, a PIN change hiding the requester while the sidebar refresh is held, an inactive public session's draft across a reload, a send-back reason across ‹ ›, a send in flight leaving the other surface read-only across close and reopen, a held inbox refresh never moving a user who moved or closed, and the inline fallback without the takeover stylesheet; history layers, review URLs and the unresolved-privacy draft race in node) | `test/reviews.test.js`, `test/bot-runtime.test.js`, `test/browser/review-deck.spec.js`, `test/browser/review-view.spec.js`, `test/browser-view-history.test.js`, `test/browser-review-drafts.test.js` |
| Model catalog request/view/cache ownership, enabled-row snapshots and select markup | `test/browser-model-catalog.test.js`, `test/browser/model-catalog.spec.js`, `test/types/browser-model-catalog.ts`, model UI scenario |
| Tmux target decoding, request/host ownership, saved resume routing and run-in keyboard/lifecycle | `test/browser-spawn-targets.test.js`, `test/browser/spawn-targets.spec.js`, `test/types/browser-targets.ts`, desktop/mobile smoke |
| Directory payloads, host-owned catalogs, debounce retirement and tree lifecycle | `test/browser-directory-catalog.test.js`, `test/browser/directories.spec.js`, existing new-session/routine smoke |
| Host-directory writers, exact/fallback lookup, source ownership and catalog persistence | `test/browser-host-directory.test.js`, `test/types/browser-directory.ts`, existing host discovery/browser and multi-host smoke |
| Host descriptor/fleet request ownership, source replacement and credential changes | `test/browser-host-discovery.test.js`, `test/types/browser-discovery.ts`, `test/browser/host-discovery.spec.js` |
| Host color state, preference failure, inherited keys and settings integration | `test/browser-host-presentation.test.js`, `test/helpers.test.js`, `test/types/browser-presentation.ts`, multi-host color smoke |
| Host settings add validation, supersession, edits and close/reopen ownership | `test/browser/host-settings.spec.js`, multi-host color smoke |
| Host URL normalization, persisted catalog projection and source precedence | `test/helpers.test.js`, `test/types/browser-hosts.ts`, existing multi-host smoke |
| Thinking dropdown literal levels, owned actions, keyboard input and disposal | `test/browser/thinking-selector.spec.js`, `test/types/browser-selectors.ts`, existing delayed menu and desktop/mobile smoke |
| Per-host shared requests, retired responses, endpoint capture, cached rows and live children | `test/browser-host-session-loader.test.js`, `test/types/browser-hosts.ts`, `test/browser/host-polls.spec.js`, existing browser API and multi-host scenarios |
| Host connection retry policy, fleet seeding, visible notifications and pruning | `test/helpers.test.js`, `test/browser-host-connections.test.js`, `test/types/browser-hosts.ts`, existing multi-host smoke |
| Browser state writers, detached metadata, host lookup and selection generation | `test/browser-session-state.test.js`, `test/types/browser-state.ts` |
| Captured transcript/stream ownership, delayed stream tickets and host-qualified related navigation | `test/browser/selection-ownership.spec.js` |
| Late tree/branch responses, draft routing and model/thinking menus across hosts | `test/browser/menu-ownership.spec.js` plus forced transcript-reload smoke |
| Retired terminal callbacks after reconnect or host switch | `test/browser/terminal-ownership.spec.js` plus desktop/mobile terminal smoke |
| Late resume, share creation, search, navigation and comment callbacks across hosts | `test/browser/feature-ownership.spec.js` plus stats/file/comment smoke |
| Same session id on two hosts; stale metadata completion | `test/browser/session-identity.spec.js` |
| Family pinning, expansion, ancestor lookup, drag ordering | `test/browser/session-families.spec.js` |
| Composer drafts, attachments, delayed preparation and send | `test/browser/composer-ownership.spec.js` |
| Any-file attachments: picker/drop/paste chips, image vs. file routing, upload progress and send blocking, peer-host storage, limit refusal | `test/browser/file-attachments.spec.js` |
| Queue edit/cancel/send and abort ownership | `test/browser/queue-ownership.spec.js` |
| Reused extension dialog ids, responses and replay; remote `/login` cards | `test/browser/extension-dialogs.spec.js` |
| Remote `/login` for Pi and OMP: provider/method choice, paste, loopback callback, cancel, failure, idle replay | `test/bridge-login.test.js` (requires Bun; skipped without it), `test/rpc-session.test.js` |
| Harness discovery order, host ownership, background cache races and malformed rows | `test/browser-harness-discovery.test.js`, `test/types/browser-harnesses.ts`, `test/browser/harness-discovery.spec.js` |
| Prime owned-root close/restart, replacement-failure guards, legacy detach labels, unowned controls and host-bound requests | `test/browser/prime-close.spec.js`, `test/tmux.test.js`, `npm run test:lineage -- prime` |
| Listener startup, bind retry, delayed/failed aliases, advertised URLs, signal release | `test/listener-lifecycle.test.js` |
| Bridge, lifecycle, capabilities and API behavior | `npm test` (`test/*.test.js`) |
| Extracted selector DOM/actions/disposal and repeatable timing baseline | `test/browser/model-selector.spec.js` |
| Models, drafts, sidebar, usage, skills, routines, bounce, fleet, mobile | `test/ui-scenarios/` |
| Streaming, retained transcripts, terminal and desktop/mobile integration | `test/ui-smoke.js` |

`test/terminal.test.ts` intentionally passes a short `node -e` expression as
the command argv to `terminal.attachClient`. That expression is the input under
test: it proves command execution, environment overlay/removal and attach
metadata. It is not a subprocess bootstrap hidden from the compiler. Server,
tmux, skill-client and canary infrastructure children use checked fixture
entrypoints instead.

List extracted smoke features with `npm run test:ui -- --list`. Run one with
`npm run test:ui -- --scenario models`; the all-features runner launches each in
a separate process with a fresh HOME, server, browser, and fixture sessions.
The complete smoke invokes the same modules within its longer integration flow.
Mobile explicitly builds a routine fixture before checking its phone layout.
Remaining integration sections stay in the full smoke to preserve their shared
streaming and lifecycle sequence.

Focused Playwright tests use fresh browser contexts and isolated local hosts.
Delay routes or emit fixture bridge events to reproduce asynchronous ownership
bugs deterministically; never borrow a live agent session. Preserve sanitization
in `test/test-env.js`, temporary socket/tmux ownership, and cleanup on failure.

The [Antigravity swarm spec](../test/browser/agy-tasks-swarm.spec.ts) refreshes
the board during mention completion and the overview while narrator feedback
is being drafted. It checks that Enter completes the mention without sending a
prompt and that the sanitized feedback still reaches the coordinator.

Before extracting state or transport, identify the relevant rows above and run
those checks while developing. Run `npm run check` and the full backend suite
before committing code changes, plus the focused browser and desktop/mobile
smoke for UI behavior. Avoid mixing formatting or framework adoption into the
boundary change. Passing this baseline establishes regression protection, not
complete application coverage.

`message-render.spec.js` covers message projection, retained telemetry identity, grouping and disposal.

`live-transcript.spec.js` covers coalesced frame ownership, cumulative tools, retained panels and disposal.

`transcript.spec.js` covers tail/older/catch-up races, retained cache bounds, endpoint identity and disposal.
It also covers loaded empty assistant rows across paging, live catch-up and cache
restoration: no false unloaded gaps, stray assistant headers or thinking-only groups.

`tool-output-cap.spec.js` covers capped tool output against real self and peer
servers: render parity with an uncapped (older-server) page, the bound full read
on the exact key, refusal of failed, retargeted and same-id replaced rows, an
endpoint replaced after render, video paths past the preview, retirement on
session switch, and the 390×844 tap target.

`rich-text.spec.js` covers on-demand math loading and delayed hydration of live
and retained transcripts. The desktop/mobile smoke waits for the visible rendered
formula and checks its content; transcript appearance does not imply that the
asynchronously loaded math assets are ready.

`session-activity.spec.js` covers activity/abort gates, replacement questions and panel disposal.

`prompt-delivery.spec.js` covers queue row and submit ownership, including replacement and disposal.

`message-stream.spec.js` covers ticket/source ownership, reconnects, completion deduplication and switch ordering.

`session-view.spec.js` covers resume/selection ownership, header narrowing and cached tool adoption.

`app-shell.spec.js` covers delayed startup restoration, mobile panel lifetimes,
viewport/focus disposal and static binding ownership. The build regression checks
all five emitted scripts, private application bindings, bundled local runtime
imports and rejection of runtime imports outside `src/`. The static action inventory test rejects executable
HTML handlers and unregistered or unused action names.

`production-composition.spec.js` loads the unmodified production bundle on desktop
and mobile. It checks peer selection/restoration, static actions, local selection
and keyboard submission while a peer list is held, and the absence
of app globals or factory/helper script requests. Other browser and UI fixtures
use `test/fixtures/browser-app.js` to observe actual controller construction and
the supplied ports in a test-only bundle. Tests call those controllers, replace
specific ports, or delay routes; they never depend on global forwarding functions.
The fixture contains no private-binding evaluator or app-function export list.

## Interactivity performance audit

Measure production `public/app.js`, not only controller fixtures. Use sanitized
temporary homes and synthetic sessions; hold peer lists or model responses to
distinguish request latency from browser work. Do not benchmark alongside the
parallel test suites: CPU contention materially distorts these timings.

The search/readiness/selector audit measured these local before/after probes
(not CI timing thresholds or production latency guarantees):

| Probe | Before | After |
| --- | --- | --- |
| Warm index scan, 341 Pi/OMP sessions | 9.2 ms | 1.8 ms |
| Fully indexed warm catalog, existing 257-file / 14 MB baseline | 50.7 ms | 33.6 ms |
| Warm in-session search, 72 MB / 7,406 messages | 12.6 ms | 3.8 ms |
| Model filter, 250 rows, median narrowing render | 9.4 ms | 0.7 ms |
| Warm model/effort menu, injected 800 ms model response | ~815 ms each open | ~16 ms to next frame; no menu-triggered request |
| Retention-settings stats per 1,200-row catalog | 1,200 | 1 |
| Real OMP registration appearance to proved readiness, four launches | 114–511 ms | 53–77 ms |

The catalog row is reproducible with `node scripts/session-catalog-baseline.js`
on Node 22.22.1/Linux. Cold initial-list time stayed essentially unchanged
(130.4 → 131.3 ms); ordinary append inspection still read only the appended
130 bytes, not the full transcript.

API response comparisons retained search ranking, scope, snippets and match
counts. `session-files.test.js` covers memo invalidation and message/text snapshot
alignment; `session-index.test.js` preserves identity rejection despite memoization.
`session-controls.spec.js` and `menu-ownership.spec.js` cover warm reuse, cold-menu
cancellation and stale owners. `browser-model-catalog.test.js` checks scope,
retirement, seeded-cache and expiry boundaries. `session-spawns.spec.js` holds a
peer while the owning host becomes ready; `tmux.test.js` checks asynchronous
validation failure without a launch and uses a controlled clock for final-scan
deadline acceptance. `transcript.spec.js` checks that concurrent
older-page consumers join the same pending page instead of outrunning it.

### Follow-up: retained rows, direct search windows and cold readers

The follow-up used separate isolated before/after probes. The 257-file cold-index
fixture below contains 13.75 MB and forces the complete index build; it is not
the bounded initial-list fixture above. Timings are local observations, not CI
thresholds.

| Probe | Before | After |
| --- | --- | --- |
| One changed card in 1,200 ranked sidebar rows, median including layout | 388.1 ms | 19.45 ms |
| Markup parsed for that card update | 1,317,320 characters | 1,096 characters |
| Warm 1,200-row sidebar projection, median | 19.65 ms | 12.60 ms |
| Search hit at index 10 in 6,000 messages | 119 requests / 15.59 s | 1 request / 50.9 ms |
| Mounted messages after that search | 6,000 | 100 |
| Full cold 257-file / 13.75 MB index | 290.5 ms | 198.3 ms |
| Cold 72.6 MB / 19,000-message search projection | 1,242.4 ms | 465.7 ms |
| Pricing/config stats during that projection | 19,004 | 5 |
| Stats immediately after that message read | 811.4 ms | 15.6 ms |
| Index metadata immediately after that message read | 834.9 ms | 115.3 ms |
| Redundant OMP thinking-ladder discovery | ~1.5–1.65 s CLI | ~0.6–1.1 ms native normalization; no CLI |
| Two concurrent SDK command-discovery calls, after import | 105.0 ms / 2 model runtimes | 34.6 ms / no model runtime |

The sidebar retains host-qualified card nodes, reconciles ranked membership and
order, and parses only changed cards when the structure is stable. Composition
coalesces paints once per animation frame; session-state publications and unread
title updates remain immediate. All matching rows remain in the DOM: there is
no virtualization, row cap or CSS containment. Keyboard focus, family expansion,
pinning, drag order and same-ID cross-host ownership remain intact.

An integrated production-asset probe with 1,200 historical sessions measured
warm broad-query input dispatch at 28.7 → 0.5 ms and completion at
565.6 → 508.9 ms, including debounce. First broad-query completion was
1,009.5 → 699.2 ms, but the new first layout still produced a 453 ms long task:
moving projection out of the input handler is not proof of a good INP score.

Search loads one bounded hit window through the existing messages endpoint,
without paging through intervening history or imposing the old 200-page limit.
Explicit gap controls load omitted history in either direction. Retained tail
nodes and the live cursor remain independent of the search window; stale query,
selection and endpoint owners cannot commit a late window.
Final deep-search samples were 33.7/35.6/46.8 ms, with one 975.9 ms outlier;
all retained the one-window work bound. This is not a fixed latency guarantee.

The integrated 12,000-message JSONL fixture reached index 10 in 71 ms with one
window request and 100 mounted messages. The previous build was still searching
after two minutes with 9,300 messages mounted; that run was stopped, not reported
as a completed latency. Actual gap-button paging, session switch/return and a
JSONL append preserved the original hit/tail nodes and caught up with
`after=11999`, leaving the historical gap intact.

Pricing captures one rate-card snapshot per synchronous operation, rather than
statting configuration and scanning the model catalog per message. Metadata,
messages, stats and indexing opportunistically share the last raw parse through
a weak reference; garbage collection can discard it without changing results.
File freshness includes mtime, size, ctime, device and inode. Profile, pricing and
settings projections remain separate. Stamp-less persisted index entries take
the normal bounded rebuild once.

Queued indexing now restats before reading, avoiding both duplicate demand work
and double-counting an append that arrived after enqueueing. Index logs serialize
each payload once. Discovery shares parent-header observations within one scan,
not across scans. `session-catalog-baseline.js` reports actual corpus IO; its old
exported-parser hook was removed because it cannot observe the shared internal
parse path reliably.

The unchanged 257-file / 14 MB production baseline command measured initial
bounded lists at 137.7 → 114.8 ms and fully indexed warm lists at
35.3 → 29.0 ms. Cold route+transcript IO fell from two full reads to one;
ordinary append inspection still read exactly the appended 130 bytes.

OMP live catalogs now preserve native `thinking.efforts`; all 83 OpenAI/Anthropic
fixture rows matched the official CLI ladders. Interactive discovery and pricing
share one genuine on-demand CLI for the same cwd/config/environment scope.
The final shared native run took 1,423 ms; unchanged subsequent calls took
12.1 ms and 2.0 ms without another subprocess. Input fingerprints are captured
before the run; changed configuration cannot relabel an older flight as fresh.
Native DB fingerprints ignore only SQLite checkpoint counters, not credential
or model payloads. Explicit force bypasses settled reuse but joins an in-flight
discovery. Arbitrary extension-owned inputs and remote provider state retain the
existing 60-second freshness bound. A real native DB payload refresh can cause a
conservative subsequent cache miss.
Legacy live registries that omit both reasoning and ladder metadata still use
catalog enrichment in the session's cwd. Unknown reasoning metadata remains
absent instead of becoming `false`; explicit non-reasoning rows need no ladder.

SDK command discovery now loads extension/skill/prompt resources directly,
joining concurrent loads without creating undisposed AgentSessions/model
runtimes. Later requests observe resource edits rather than retaining a permanent
server-side list. Cold SDK import still measured 1.4–1.8 seconds. Pi's eager model
warm remains because it supplies context-window data before a picker is opened.

Remaining costs are explicit. Initial creation and large structural transitions
of a 1,200-row sidebar still incur substantial native parsing/layout work; the
isolated controller probe did not improve first-broad-query completion. The
300 ms search debounce remains. The first 72.6 MB parse is still synchronous:
the follow-up attributed about 220 ms to read/UTF-8 decoding and 132 ms to native
JSON parsing. Weak sharing removes subsequent duplicate work, not this first
read or a hard event-loop stall bound. Native cold OMP startup/catalog work and
mandatory process/socket ownership proofs remain. Whole-transcript rich-text
finalization previously measured 2/7/16 ms at 200/1,000/2,000 nodes and is not
invoked for every streaming delta, so it was left unchanged.

### Slow-host startup and sidebar isolation

Startup no longer awaits every peer descriptor or the entire session-list batch.
Self identity still precedes client-key migration and publication; remote discovery
continues independently. Saved-session restoration fetches only the owning host,
including history when necessary, without overriding a newer user selection.
Explicit fleet refreshes retain their descriptor-completion contract for
capability-sensitive settings and recovery views; startup does not await them.
Hosts without an identity cannot publish rows under the local host.

Sidebar searches name each pending host instead of keeping the global filter
spinner active until the slowest response. Healthy-host results remain usable,
late responses still publish, and retired query completions cannot clear current
progress. Progress occupies one reserved, single-line region; background polls
and indexing refreshes remain silent and do not retire a pending foreground
search. Existing request deadlines and cached-row fallback remain unchanged.

`test/browser/host-polls.spec.js` covers local restoration with peer identity and
lists held, peer restoration with local lists held, progressive search while
a peer remains pending, and unchanged list geometry as foreground requests settle
or background polls run. A background refresh joining a pending search must not
erase its progress. `test/browser/app-shell.spec.js` releases a delayed startup
list and observes its published row before proving the user's newer transcript
selection survived; polling mount timing is not a restoration-completion signal.
A production-asset browser smoke also displayed and
searched the local transcript with peer requests deliberately unresolved, no
global busy indicator and no page errors.

The first progress implementation caused a live regression: each 10-second poll
inserted and removed host loading rows, shifting the list by 29–57 px even when
session order stayed unchanged. A browser-only override of the corrected assets
against the same live APIs kept the list top constant across repeated polls,
with no background progress or sidebar layout shifts after startup. No server
restart was needed for this comparison.
