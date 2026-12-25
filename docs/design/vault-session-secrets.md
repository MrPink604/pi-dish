# Vault credentials attached to a session

Status: design, not built. Base: `979a9ae3`. Revised after review round 1. Builder: read this whole file, then `TASKS/vault-approvals.md`.

**Summary.** The operator attaches a Bitwarden item (chosen fields, optional expiry) to one session. The attachment is a stored
pre-approval on the hub, not a stored secret. The agent uses the existing `pi-dish-vault run`; when the request matches an
attachment, pi-dish approves it at once with no card. The value still travels listener → `aac` → one child process.
**No listener change, rebuild or restart is needed.**

## 1. Current flow

1. `run` builds an envelope (item, fields, reason, session claim) and starts `aac run`: `skills/pi-dish-vault/scripts/pi-dish-vault.ts:332-342`.
2. The listener names the device from its **verified pairing** (`vault-listener/src/main.rs:283-287`), then looks the item up. A locked
   vault, missing item or field, or deny-folder item is refused here, before pi-dish hears of it (`main.rs:350`, `vault.rs:278`, `:429`).
3. It posts the request to `/api/vault/bridge/requests` (loopback plus token: `src/core/vault-approvals.ts:1267`).
4. `createRequest` applies the per-device policy (`:587`), then looks for a 15-minute grant (`:1087-1093`). A match is audited, then
   answered `approved` in the same reply (`:1094-1102`). Otherwise the request is pending and a push is sent.
5. The listener polls each second. An `approved` first reply needs no poll (`bridge.rs`, test `an_immediate_grant_does_not_poll`).
6. On approval it releases only the requested fields (`main.rs:388`) and `aac` puts them in the child's environment.

An attachment is a second kind of match at step 4. That is why the listener does not change.

### How a request is tied to a session, and how far to trust it

The claim is `{ ref: "<host label>/<short id>", name, host }`, written by the CLI (`pi-dish-vault.ts:276-296`). The listener passes `ref`
through as an opaque, uncapped string (`envelope.rs:75`); pi-dish stores it as "reported". Only the device fingerprint is verified.

**Yes, one session or process can claim to be another on the same paired host.** A process on a different host cannot, because it
has a different fingerprint. Discovery (`skills/lib/pi-dish-client.ts:282-304`) takes `--session`, then `PI_DISH_SESSION_ID`, then process ancestry
against the bridge registry, then a unique cwd match. Runs with fake registries in a temp HOME showed four accidental mix-ups:

| Finding | Evidence | Effect on an attachment |
| --- | --- | --- |
| The short ref is the first 8 hex digits of a UUIDv7, a timestamp that changes about every 65 s. Sessions started together share it. | Two ids both gave `019f9834` | A sibling worker would match |
| An unrelated process in the same directory as the only live session there is taken for that session. | `source: "cwd"` | A Claude Code terminal would match |
| With nested agent processes, the most recently *updated* ancestor wins, not the nearest. | The outer session was returned when its entry was newer | A child agent would match its parent |
| An OMP `task` subagent can register its own claim with the parent's pid (`core.ts:1790`, unlike the recovery snapshot at `:1722`). | The subagent's id was returned when its entry was newer | The parent or subagent would *miss* the attachment |

The same weaknesses affect today's 15-minute grants. The CLI change in §3 fixes them for both.

One live OMP process can also hold two registry claims, `omp` and `pi`, under the same pid (the stock Pi bridge no longer stands down
under OMP 19.8.14 and has no `session_switch` handler). Route ids therefore disagree between the CLI and the UI, so **match on the native
id, never the route id**, and after `/new`, `/fork`, or `/resume` in OMP only the `omp` claim moves while the stale `pi`
claim keeps the old session id and keeps refreshing `updatedAt`. `byPid` therefore drops any `pi` claim whose pid is also claimed by another
harness before sorting.

## 2. User experience

Everything lives in the existing vault panel (`.vault-panel`), which gains a "This session" section. No new takeover or modal.

**Open it**
- Desktop: a key button with a count in the session header, placed **before** `.session-actions`, not inside it.
- Phone: a chip in the header's chip row (`#sessionChips`), reading `🔑 Vault` with nothing attached and `🔑 2` with two items.
- Both must stay outside `.session-actions` and the ⚙ panel, which are hidden for inactive sessions (`src/browser/session-view.ts:213`). You can
  therefore attach before waking a hibernated session or resuming an inactive one.
- The sidebar lock button opens the same panel and lists attachments for all sessions.

**One eligibility check**, `canAttach(session)`, decides the button, the chip **and** the panel's "This session" section. All three are hidden unless:
a listener has reported, the session is not private, the harness is `pi`, `omp` or `agy`, and the session is active, hibernated or resumable
(`capabilities.resume !== false`). Without the check in the panel, the lock button would expose the picker on a remote private session.

If the session is eligible but its host lacks `vaultAttachmentsV1`, the entry stays visible and the section says "Update pi-dish on <host> to
attach credentials" in place of the picker.

```text
Vault                                   ✕
Vault ready (me@example.com)
This session
  github token   password · 21h left
  used 3×, last 14:02              Remove
Attach an item
  [ search name or site        ] [ Find ]
  ▸ grafana admin        grafana.lan
  ▾ registry             ghcr.io
     ☑ username ☑ password ☑ uri ☐ totp ☐ notes
     Keep for [24 hours ▾]        [ Attach ]
Other sessions (1) …
```

**Attach to an existing session**
1. Type part of a name or site and press Find or Enter. An empty search lists up to 100 items, so nothing need be typed on a phone. There
   is no search per keystroke; each search is a relay round trip.
2. Tap a result. `username`, `password`, `uri` and every `field:*` start ticked; `totp` and `notes` do not. If that ticks nothing, as on a
   secure note without custom fields, `notes` is ticked.
3. Pick a duration: 1 hour, 24 hours (default) or "Until I remove it". Press Attach.

If the session's host does not match exactly one paired device by name or label (case-insensitive), the form also shows
"Paired device for this host" as a select. The choice is remembered in `localStorage['pi-dish-vault-device:<hostId>']`.

**Attach while starting a session.** The new-session form has a "Vault credentials" section with the same picker. Picks are listed as
removable chips and posted when the spawn reports its session id, before the composer unlocks. The first message therefore already
carries the notice. If attaching fails, the session still starts and a toast says which item was not attached. A page reload during
the spawn loses the picks; the agent then falls back to a normal card.

Picks are cleared when the form opens or closes, the host changes, Private is ticked, or an unsupported harness is chosen; the section is
hidden for the last two. Only the form's own `spawn()` sends picks. The sidebar's workspace `+` (`create()`) never does.

**Remove.** One tap, no confirmation, effective for the next request. A command already running keeps the value it was given.

**Vault not ready**

| State | Panel text | Behaviour |
| --- | --- | --- |
| Offline or stale | "Vault listener offline. Attached items can't be used until it is back." | Search disabled; attachments listed and removable |
| Locked | "Vault locked: unlock it in the listener's tmux window." | Same |
| Search fails while ready | "Vault search failed: <last error line>" | Can retry; no page error |

On the agent side `run` already prints `refused before approval: the vault is locked …`.

**Phone rules (390x844).** The panel already spans the width with 8 px margins. Inputs use 16 px text so iOS does not zoom. Rows and
buttons are at least 44 px high. Long names wrap; nothing scrolls sideways.

The panel body is rebuilt on every 3 s poll (`src/browser/vault-approvals.ts:112`), which would erase a half-typed search. Mount two fixed
children instead: a list that is re-rendered and a picker that is not. Discard the picker when the session changes or the panel closes.

## 3. How the agent learns about it

**Notice on each message.** While a session has live attachments, the browser sends them as a `vault` hint with `/prompt`, `/steer` and
`/follow-up`, exactly as it already sends `refs`. The owning server appends one block after any `<session-refs>` block:

```text
<vault-attachments>
The operator pre-approved these Bitwarden items for this session. When a command needs one, use the pi-dish-vault
skill: run --item <item> --env VAR=<field> -- <command>. It runs without an approval card. Never print or store a value.
- {"item":"<id>","name":"github token","fields":["password"],"until":"2026-12-25T14:00:00Z"}
</vault-attachments>
```

- It holds ids, names, field names and expiry only. `until` is omitted when there is none.
- Each row is JSON with `<` and `>` written as `\u003c` and `\u003e`, so a name cannot close the block.
- The block is matched with leading `\n*`, as `SESSION_REF_BLOCK_RE` is, so an image-only message strips back to an empty string.
- The UI silently strips the block and renders nothing in its place (no chip, gap or empty row); the composer key count and Vault panel show what is attached.
- The hint grants nothing. A forged hint only produces text; the hub decides at `run`.

**Why every message.** It costs about 120 tokens plus 40 per item. In return it needs no state and survives compaction, resume, restart
and hibernation in every harness. Sending it only after compaction is not possible for `agy`, whose relay always reports `compacting: false`
(`src/core/agy-relay.ts:356`).

**If the agent compacts mid-turn and forgets**, `SKILL.md` covers it: `search`, then `run` as usual. Approval does not depend on the
agent remembering. Add to `SKILL.md`: "The operator may have attached items to this session (`<vault-attachments>`). Use them with `run`;
no card appears. An item that is not attached still asks."

**CLI identity change** (`sessionClaim`, and the ancestry sort in the client):
- Use `discoverSessionWithSource`, inside `try/catch` returning null, because it throws outside a session and `run` must still work there.
- Only `source === 'pid'` sends the full native id: `ref: "<label>/<native id>"`.
- `explicit`, `env` and `cwd` sources send the short ref as today, or the first 8 characters when the id cannot be shortened. The hub
  only attaches to and matches ids **longer than 8 characters**, so these can never match, even for a session file named `ops.jsonl`.
- `byPid` drops any `pi` claim when another harness claims the same pid (so a stale co-resident stock Pi bridge inside OMP cannot outrank the
  updated `omp` claim after `/new`, `/fork`, or `/resume`), then sorts by nearest ancestor, then entries that are not
  nested, then `updatedAt`. An entry is nested when `fs.existsSync(path.dirname(entry.sessionFile) + '.jsonl')`. Add `sessionFile?: unknown`
  to `RegistryEntry`.
- Do **not** limit the nested check to `harnessId === 'omp'`; check the session file path alone so nested subagents on any harness lose to their
  parent.
- Change the stderr line to "requesting <item>; approve it in pi-dish if asked".

| Harness | Works | Reason |
| --- | --- | --- |
| omp, pi | Yes | Bridge registers the process; verified in a live OMP session (`source: "pid"`) |
| agy | Yes | The relay registers its own pid and agy is its child; the reviewer confirmed the ancestry in a temp-HOME run |
| prime, bots | No, control hidden | Prime has no bridge registry entry; bots have no shell (`src/core/bot-runtime.ts:1021`) |
| Claude Code | **No** | See below |

**Claude Code.** pi-dish has no Claude Code harness (`src/core/harnesses.ts`) and `install.sh:109-121` does not link its skills there, so there
is no session to attach to. Such a terminal can still call the CLI and get a normal card. Support needs a new harness, which is separate
work. Pi and OMP sessions running Claude models work.

## 4. What an attachment means

An attachment is: *requests from this device, for this session's native id, for this item id, asking only for these fields, are approved
until this time.*

| Question | Rule |
| --- | --- |
| Whole item or fields | Chosen fields. A request may ask for any subset. A field added to the item later is not included |
| Process exit, resume, hibernation, restart | Kept; the session id is the same |
| pi-dish restart | Kept (stored on disk) |
| Listener restart or lock | Kept, but unusable until unlocked |
| Session deleted | Entry is inert and goes at expiry or on Remove. No delete hook, because the hub does not see remote deletes reliably |
| In-process subagents (OMP `task`, agy workers) | **Share it.** They run in the parent's process and are resolved to the parent (§3) |
| Spawned workers, `/new`, `/fork`, `/clone`, handoff | **Do not inherit.** They have a new session id; attach again. On OMP (`/new`, `/fork`, `/resume`), only the dedicated `omp` bridge updates its registry claim on `session_switch` (a co-resident stock `pi` bridge keeps the pre-switch id), so `byPid` drops the same-pid `pi` claim instead of relying on the `pi` file being overwritten |
| `create` requests | Never covered |

**Other hosts.** Attachments live on the front-door host, where the listener and the browser's `/api/vault` already are. The agent host needs
`aac` and pairing, as today. No host-to-host calls are added.

**Deny folder.** Search hides `no-agents` items, and the listener looks the item up again on every request. Moving an attached item there
blocks it once the listener has synced.

**Per-device policy.** It runs first, on every request, unchanged.
- `allowWindow: false` means a fresh tap every time, so attachments are ignored and creating one is refused with 403.
- Attach calls `resolveDevicePolicy` and also refuses an unreadable policy and fields outside `allowedFields`.
- Folder and origin rules cannot be checked at attach, because search does not return the folder and there is no request yet. They are enforced at use.
- An origin `mismatch` is never auto-approved.

**Recorded and shown.**
- Each use writes the audit line *before* approval, as grants do, with `by: "attachment"` and `sessionRef`. If the write fails, the request is refused.
- Attaching and removing are not audited. The file and panel show what is attached and since when.
- The panel shows the use count and last use. There is no push per use.

## 5. Threats

The existing model is cooperative: agents share the operator's UID, so this prevents accidents and keeps values out of transcripts. It
does not contain a hostile process. Attachments do not change that boundary, but they do remove the per-use tap.

| Threat | Protection | What remains |
| --- | --- | --- |
| Prompt-injected agent in the attached session | Only the chosen fields; expiry; audit; one-tap removal | It can run any command with the credential without a tap. **This is the cost of the feature** |
| Another session, by accident | Full native id over 8 characters; process ancestry only; nearest ancestor | Same-process subagents share it |
| Another session or process, on purpose | Device fingerprint limits this to the same host | A same-UID process can forge the claim. It can also already call the decision API when no `PI_DISH_TOKEN` is set |
| Session id reuse | Generated ids embed a UUID and are matched whole | A hand-named session file reused for new work |
| Attachment outlives its purpose | 24 h default; visible count and remaining time | "Until I remove it" relies on the operator |
| Host re-paired or impersonated | Fingerprint is pinned at attach | After re-pairing, attach again |
| Private sessions | Not supported: `canAttach` hides every entry point, no hint is sent, and the hub answers 403 for its own private sessions | For a remote private session the hub cannot check, so only the UI blocks it |

**Where data appears.** Values never reach pi-dish. Item names, ids and field names appear in the transcript, and so in its search index and
any share of it, as they already do in `run` and `search` tool calls. Search text goes in a POST body, never a URL or log. `sessionRef` is audited
only for attachment releases, so ordinary requests from private sessions add nothing new to disk.

## 6. Alternatives

- **Environment variables injected at spawn.** Rejected. It cannot reach a running session, every child process and `env` dump would see the
  value, TOTP would go stale, and pi-dish would have to handle the secret.
- **A longer 15-minute window.** Rejected as the main path. It needs a first request, so it is not proactive; it is lost on restart and needs
  an exact field match.
- **A one-time token given to the agent.** Rejected. It would sit in the transcript and be a secret itself.
- **A listener-side list.** Rejected. It needs a rebuild and the master password, and splits policy across two places.
- **Sending the agent a message on attach.** Rejected as the default, because it starts a paid turn on an idle session.

Chosen: a stored grant used through the existing `run`. It reuses the audit, policy and release path.

## 7. MVP

### Storage

`~/.pi/dish/vault/attachments.json`, 0600, written with `dishStore.replaceFileDurably` after ensuring the directory is 0700:

```ts
interface VaultAttachment {
  id: string;                       // crypto.randomUUID()
  hostId: string; sessionId: string; // canonical route id, for display and for browser hints
  nativeId: string;                 // resolveSessionRoute(sessionId).nativeSessionId, over 8 characters
  sessionName: string | null;
  device: VaultDevice;              // pinned from listener.devices
  itemId: string; item: string; fields: readonly VaultField[];
  createdAt: number; expiresAt: number | null;
  uses: number; lastUsedAt: number | null;
}
// file: { version: 1, attachments: VaultAttachment[] }
```

- Attaching the same `nativeId` + fingerprint + `itemId` again replaces the entry. At most 100 entries; more is 409.
- **Memory is the truth.** Load the file once at startup, drop expired entries in memory using `ports.now()`, and write only on a change. Never
  re-read it per request or poll: that would bring back an entry whose removal failed to save.
- A missing file is empty. A malformed file is logged and treated as empty (fails closed).
- If attaching cannot be saved, answer 500 and attach nothing.
- Remove takes effect in memory first. If the save then fails, answer 500 saying it may return after a restart.
- Updating `uses` is best effort and never blocks a release.

### API (ordinary `/api`, front-door host)

| Route | Body | Reply |
| --- | --- | --- |
| `GET /api/vault` | | Existing overview plus `attachments: VaultAttachment[]` |
| `POST /api/vault/items/search` | `{ text }`, a string of 0-200 characters without control characters | `{ results: [{ id, name, kind, uris, fields }], truncated }`; 409 locked, 503 offline, 429 search already running, 502 CLI failure |
| `POST /api/vault/attachments` | `{ hostId, sessionId, sessionName?, device: "<fingerprint>", itemId, item, fields, ttlSec: 3600 \| 86400 \| null }` | 201 `{ attachment }`; 400 invalid or unsupported harness, 403 policy or private, 409 full or unknown device |
| `DELETE /api/vault/attachments/:id` | | 204; 404 unknown |

**Ids.** Validate `sessionId` with `resolveSessionRoute` (`src/core/session-key.ts:35`) and answer 400 if it throws; `decodeRouteSessionId` would take a malformed
`~sk1_` key for a Pi id. Its `harnessId` drives the harness check. Attach and send routes share one item id check, `^[A-Za-z0-9._:-]{1,128}$`. The
browser uses `session.host || selfHostId` both when attaching and when looking up hints.

**Ref length.** `decodeSession` caps `ref` at 200 (`vault-approvals.ts:270`), but `<host>/<native id>` can reach 301. A longer one would be answered 400, which
the listener turns into a denial without a card. Raise the cap, and the audit's `sessionRef` bound, to 320.

Send routes accept optional `vault: [{ item, name, fields, until? }]`. The server keeps at most 20 valid rows: `item` passes the shared check,
`name` is at most 256 characters, `fields` pass `decodeFields`, `until` is an ISO date. Invalid rows are dropped and the message is still sent.

**Search** runs `process.execPath <rootDirectory>/skills/pi-dish-vault/scripts/pi-dish-vault.js search --json " <text>"`.
- The text is one argument with a leading space, so a typed `--help` or `--identity` stays text; the CLI already trims it.
- Use `execFile` with a 40 s timeout and a 1 MiB output cap. Pass `PATH`, `HOME`, `NO_COLOR`, and `XDG_CONFIG_HOME`, `AAC_BIN` and
  `PI_DISH_VAULT_RELAY_URL` when set.
- **Never log or return `error.message` or `error.cmd`:** Node puts the whole command line, and so the search text, in them. Return the last stderr
  line (at most 300 characters) or "search timed out"; log only the exit code.
- Check listener state first so locked and offline answer immediately. This uses the hub's own default `aac` pairing.

**Match**, in `createRequest`, after the policy verdict and before the grant lookup:

```ts
const claimed = session?.ref.slice(session.ref.lastIndexOf('/') + 1) ?? null;
const attachment = request.allowWindow && itemId !== null && claimed && claimed.length > 8 && originMatch !== 'mismatch'
  ? attachments.match({ fingerprint: device.fingerprint, nativeId: claimed, itemId, fields }) : null;
// then the existing grant block, with by: attachment ? 'attachment' : 'grant'
```

`request.allowWindow` is already false for `create` and for no-window policies. Add `'attachment'` to `VALID_AUDIT_ACTORS` and `sessionRef` to **both** audit
projections (`:663` and `:688`); otherwise `GET /api/vault/audit` silently drops these lines.

### Files

| File | Change | Lines |
| --- | --- | --- |
| `src/core/vault-attachments.ts` (new) | Store, decode, match, use count | 145 |
| `src/core/vault-search.ts` (new) | CLI child, error handling, reply decode | 65 |
| `src/core/vault-approvals.ts` | Match, overview, three routes with policy, private and harness checks, audit actor and `sessionRef`, ref cap, short ref in the push text | 90 |
| `src/core/server-app.ts`, `access-handlers.ts` | Wiring; capability `vaultAttachmentsV1` | 18 |
| `src/core/helper-refs.ts` | Append the block; `splitSessionRefContext` strips it first and returns `vault` only when present | 45 |
| `src/core/session-command-handlers.ts` | Append after `expandRefs` at both call sites (`:100`, `:109`) | 8 |
| `skills/lib/pi-dish-client.ts`, `skills/pi-dish-vault/scripts/pi-dish-vault.ts` | Identity change | 25 |
| **Landing 1: server and CLI** | | **396** |
| `src/browser/vault-picker.ts` (new) | Search, fields, duration, device; calls `onPick` | 115 |
| `src/browser/vault-approvals.ts` | Two-child panel, attach, remove, `canAttach`, hints | 88 |
| `src/browser/vault-approvals-data.ts` | Decode, session section, short ref display | 52 |
| `composer-submit.ts`, `message-render.ts`, `app.ts`, `app-bindings.ts` | Send hints; chip; wiring | 35 |
| `public/index.html`, `public/style.css` | Header button, phone chip, styles | 42 |
| `session-spawns.ts`, `new-session.ts` and its markup | New-session picker and clearing rules | 58 |
| **Landing 2: browser** | | **390** |
| **Total** (authored production lines, without generated output, tests or docs) | | **786** |
| Optional: "Allow for this session" (below) | | +42 |

If it runs over, cut the remembered device choice first. The use count stays.

Stripping inside `splitSessionRefContext` means echo matching, queue edit, session naming and message rendering all keep working without
separate changes. The `{ text, refs }` result must stay unchanged when there is no vault block; `test/helpers.test.ts:1902` checks it exactly.
Do not add exports to the shared browser helper list.

Add `onReady?: (sessionId: string) => Promise<void>` to `SessionSpawnInput`, so each spawn carries its own picks and host. In `monitor`, await it after
status `ready` (`session-spawns.ts:88`) and before `loadHost` and draft migration. It must not throw. After any successful attach, update the controller's
local view from the reply instead of waiting for the next poll, or the first message could miss the notice.

Also update `SKILL.md`, the README vault section, `TASKS/vault-approvals.md` and `docs/testing.md`. Regenerate `lib/`, `public/` and skill outputs as `AGENTS.md` says.

### Two landings

1. **Landing 1, server and CLI:** store, routes, search, matching, notice text and CLI identity. Nothing new is visible, but 15-minute approvals
   get the identity fixes at once. Agent hosts can be updated before the UI exists. Testable through the API.
2. **Landing 2, browser:** the panel, composer key button, silent block stripping and new-session picker. This is when the user gets the feature.

### Optional item: "Allow for this session" on the approval card

Not in either landing until the user decides. It lands after landing 2, which supplies the list and Remove.

- **What the user sees:** a fourth button on a waiting request, "Allow for this session (24 h)". It approves this request and attaches that item, with
  exactly the requested fields, for the default duration. Later requests from the session show no card.
- **When shown:** only if `allowWindow` is true, `itemId` is present, `canAttach` passes for the resolved session, its host has the capability, and
  the claim's id equals that session's full native id. An old CLI's short ref therefore never offers it.
- **API:** `POST /api/vault/requests/:id/decision` with `{ decision: "approve-session", hostId, sessionId, sessionName? }`. The browser supplies the session because
  the hub has only a label and a native id. The hub refuses unless `resolveSessionRoute(sessionId).nativeSessionId` equals the claimed id, repeats the full
  policy check as `approve-window` does, and applies the attach checks. Device, item and fields come from the stored request, not the body.
- **Order:** do the in-memory checks, write the strict audit line (`decision: "approved-session"`, `by: "operator"`), then save the attachment
  (adding to an existing attachment's fields and keeping its later or unlimited expiry), then settle. If the save fails, leave memory unchanged
  and return 500. No rollback.
- **Lines:** server decision branch 24, card button 6, browser eligibility and body 12. **Total 42.** The review guessed about 15; the difference is mapping the
  claim to a session and merging into an existing attachment.
- **Tests:** attaches exactly the requested fields (and merges fields while keeping later or unlimited expiry when already attached); short ref,
  mismatched `sessionId`, private session, `create` and `allowWindow: false` are refused; audit or save failure leaves memory unchanged and the
  request waiting; four buttons fit at 390 px.

### Version skew

| Combination | Result |
| --- | --- |
| Running listener (`990917c5`) | Works; it already sends `itemId`. A listener older than `93f5e0f4` sends none, so every request asks |
| Old agent host, new hub | No `vaultAttachmentsV1`: the button stays and the panel says "Update pi-dish on <host> to attach credentials". Its short refs never match |
| New CLI, old hub | Longer ref in cards and grants; the old browser still resolves it as an exact alias. Every request asks |
| Old browser tab, new hub | Extra fields ignored; no attach control and no hints. Existing attachments still work |
| New hub rolled back | File ignored; old audit reader skips the new actor. Every request asks |

Every mismatch falls back to a normal approval card.

### Tests (stub `aac`, temp HOME, port 0)

Extend the existing files; a new test file must also be added to `source-policy.json` and its `tsconfig`.

- `vault-approvals.test`: exact session, device, item and field subset approve without `notify`. Each of these asks instead: sibling session with
  the same 8-character prefix, short ref, other device, extra field, null `itemId`, origin mismatch, expired, removed, `create`, `allowWindow: false`.
- Same file: policy tightened after attach refuses; audit failure refuses; restart keeps entries; malformed file is empty; mode is 0600; replace
  and the 100 cap; private, prime and bot sessions, a malformed `~sk1_` key and an 8-character id refused; use count; the audit route returns `by: "attachment"`.
- Same file: a 301-character ref is accepted; a removal whose save fails stays removed on the next poll.
- Search route: locked, offline, busy, timeout, bad JSON, empty text, text beginning with `-`; a failing CLI with no stderr leaks no text to the reply or log.
- `vault-cli.test`: `pid` sends the full id (this updates the assertion at `:63`); `explicit`, `env` and `cwd` send the short one; no session still runs;
  nearest ancestor wins; parent wins over a newer nested claim, whether that claim is `omp` or `pi`.
- `helpers.test` and a send-route test: round trip with and without refs, an image-only message, an item id containing `_`, a hostile item name, bad
  rows dropped, naming ignores the block, a held peer message keeps it.
- Browser at 390x844 and 1280x800: attach, count, remove, locked, offline and old-host states; active, hibernated and resumable sessions all show the
  entry; a private session shows no picker even through the lock button; a secure note starts with `notes` ticked; a search survives a poll; no sideways overflow.
- New session: picks are posted before the first send; a failed attach still opens the session; host change, Private, unsupported harness, open
  and close clear picks; the workspace `+` sends none.
- Leak check: a stub releases a marker value; assert it is absent from the attachments file, audit, server output and every API reply.

### Live check, with the user present

Uses only a dummy login, `pi-dish attach test`, with a throwaway password that the user creates in Bitwarden.

1. Deploy to the hub and one agent host. Do not touch the listener. Run `sync` with the user's agreement.
2. On the phone, find the dummy item, attach `password` for 1 hour to a scratch OMP session, and send "use the attached test item".
3. The agent runs `run --item <id> --env T=password --reason "attach test" -- sh -c 'test -n "$T" && echo ok'`. Expect `ok`, no push, and "used 1×".
4. Restart pi-dish, compact the session, and repeat. Expect the same.
5. Run the same command from a second session in the same directory. Expect one card on the phone (tell the user first); deny it.
6. Remove the attachment and repeat step 3. Expect a card; deny it. Repeat steps 2 and 3 in a pi, an agy and a remote session.
7. Delete the dummy item.

### Cut from the MVP

| Cut | Why |
| --- | --- |
| Audit lines for attaching and removing | The audit record describes requests; every release is still audited |
| "Tell the agent now" button | The next message already carries the notice |
| Private sessions | Needs PIN-aware filtering of the overview and audit |
| Attachment templates per project or routine | A standing grant needs its own decision |
| Recent-items list, push on each use | Search and the use counter cover the need |
| Computer-use vault fill | Separate identity and policy; `allowWindow: false` keeps it out |
| Claude Code and prime | No session identity the CLI can discover |

## 8. Decisions for the user

1. **Default duration.** Recommend 24 hours, with 1 hour and "Until I remove it" available. Defaulting to "Until I remove it" saves re-attaching
   in long sessions, but forgotten credentials stay usable without a tap.
2. **Inheritance.** Recommend that spawned workers, forks and handoffs do not inherit. If they did, delegated work would run without a second
   attach, but one attachment would spread to every session an agent starts. In-process subagents share it either way.
3. **Notify on use.** Recommend no push, only the count, last-use time and audit. A push each time would expose misuse sooner, but would bring
   back the interruptions this feature removes.
4. **"Allow for this session" on the approval card.** Recommend yes, as a separate small change after landing 2 (+42 lines). It avoids searching for an
   item the agent has just asked for. Without it, use "Allow for 15 min" or attach the item from the panel.
