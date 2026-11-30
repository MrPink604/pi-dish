# Working on pi-dish

pi-dish is a personal web/phone controller for Pi-lineage agents. The backend
uses Express and CommonJS (`server.js`, `lib/`); the browser uses plain scripts
(`public/`); harness extensions live in `extensions/`.

The typed foundation lives in `src/core/`. Its generated CommonJS and `.d.ts`
files are checked in at the existing `lib/` paths. Edit the TypeScript source,
run `npm run build:core`, and include both source and generated output in the
commit. `npm run check` rejects stale output. See [docs/typescript.md](docs/typescript.md)
for the implemented boundaries. First-party browser application logic is authored
in strict TypeScript under `src/browser/`. Server composition and feature
implementations live in `src/core/`; `server.js` is the checked, policy-free launcher.
Browser session state lives in `src/browser/session-state.ts`; use its writers
and selection guards from `app.ts` through its `createSessionState` import. Continue
with vanilla TypeScript modules in `src/browser/`; regenerate and commit
`public/app.js`, `public/browser.js`, `public/helpers.js`, `public/artifact-comments.js`,
`public/forms.js`, `public/sw.js` and `public/theme-prepaint.js` with
`npm run build:browser`. Shared runtime helpers live in `src/core/helper-*.ts`;
browser-only helpers remain under `src/browser/`. Rebuild core before browser after
shared changes; keep the 121 helper CommonJS/browser exports stable. Portability,
drift and type checks are included in `npm run check`.

Checked build/tool sources use sibling `.ts`/`.mts` files under `scripts/`.
Run `npm run build:tools` after editing sources enrolled in `tsconfig.tools.json`;
commit generated runtime files and declarations, preserving modes and shebangs.
The same Node-only program checks the named runners, `test/test-env.ts` and
`test/native-extensions.smoke.ts`. `test/ui-scenarios/index.ts` belongs to
`tsconfig.ui-tests.json` and emits no declaration. Do not enroll other fixtures
implicitly or add DOM libraries to the Node-only tools program.
Playwright loads `playwright.config.ts` through its existing host transform;
`eslint.config.js` is an explicitly retained, strict-checkJs host configuration.
The remaining test/tool families are tracked separately in the migration plan.

## Start here

- [README.md](README.md): setup, supported behavior, development commands.
- [BACKLOG.md](BACKLOG.md): migration status, completed boundaries and next steps.
- [CLAUDE.md](CLAUDE.md): detailed architecture and implementation invariants;
  read the sections relevant to the code you change.
- [.tickets/](.tickets/): known defects and deferred follow-ups (see Tickets).
- `TASKS/` and `docs/history/` contain design and implementation history.
  Check current code and tests before treating a historical gap as open work.

## Tickets

Defects and follow-ups live in `.tickets/`, one Markdown file per ticket, managed
with the vendored tk (`scripts/tk help`). IDs always start with `pd-`.

- List: `scripts/tk ls --status=open` (filter by area with `-T <tag>`).
- Create: `scripts/tk create "Area: title" -t bug|task -p 2 --tags <area> -d "details with file:line refs"`
  (priority 0–4, 0 highest; use 1 for security or data loss).
- Search: `rg <term> .tickets/`.
- Fix: put the ticket ID in the fix commit message and run `scripts/tk close <id>`
  in that same commit.

## Scope and changes

- Keep maintenance changes small and independently reviewable. Major module
  extraction, test-suite restructuring, and framework adoption are separate
  stages in the backlog; do not bundle them into a bug fix.
- Preserve unrelated local files. Stage only the files belonging to the change.
- After verification, commit and push completed work unless the user asks
  otherwise. Follow the user's branch choice.

## Verification

```sh
npm run check                         # correctness lint + incremental types
npm run build:tools                   # regenerate checked build/tool entrypoints
npm run build:core                    # regenerate lib/ after changing src/core/
npm run build:browser                 # regenerate first-party browser scripts
npm run build:edges                   # regenerate skill CLI and share hook outputs
npm test                              # unit, API, bridge and lifecycle suites
npm test -- test/remote-hosts.test.js   # example focused suite
npm run test:browser                   # isolated browser scenarios
npm run test:ui:scenarios              # each extracted feature with fresh fixtures
npm run test:ui                        # desktop/mobile browser smoke
npm run build:vendor                   # only after changing vendor inputs
```

Run the relevant checks while developing and the full backend suite before
committing behavior changes. UI behavior changes also need the browser smoke
suite. Add focused regressions for defects; defer broad coverage work to its
own change. Run `npm run check` before committing code changes.
Documentation-only edits need link/content checks. The supported matrix and
coverage map live in [docs/testing.md](docs/testing.md).

Install the pinned browser tooling with `npm ci` and
`npm run test:browser:install`. `CHROME_BIN` optionally overrides the managed
Chromium binary. Run one focused scenario with
`npm run test:browser -- session-identity.spec.js --grep "delayed rename"`.
`npm run test:lineage -- omp` (or `prime`) is an opt-in real harness canary
with explicit executable paths; omit the selector to run both; see README. Report skips or unavailable checks.

If `npm test` fails `bundled pi SDK version matches the host pi`, do not dismiss
it as an unrelated pre-existing failure: bump the exact-pinned
`@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui` versions to match
the host `pi --version` (`npm i --save-exact @earendil-works/pi-coding-agent@<ver>`
and `npm i -D --save-exact @earendil-works/pi-tui@<ver>`), verify `npm run check`
and `test/pi-bridge.integration.test.js`, and commit the lockfile update as its
own small maintenance commit.

## Invariants

- Use the existing test environment sanitization and temporary homes, sockets,
  and tmux servers. Tests must not use live agent sessions or provider credentials.
- A browser session identity includes its owning host. Capture identity before
  an asynchronous operation; a response must not retarget whichever session is
  selected when it finishes. Use the existing state writers and selection guards.
- Session JSONL belongs to the harness. Read through `lib/session-files.js`
  and `lib/session-index.js`; preserve capability gates and process/launch-token
  ownership checks before lifecycle operations.
- Keep browser assets local, with no CDN dependencies. Preserve streaming
  coalescing, pagination, and retained transcript behavior when touching rendering.
- Keep credentials and machine configuration out of Git. Follow the fleet's
  access and configuration ownership rules for any host administration.
