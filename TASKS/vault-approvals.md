# Vault approvals — Bitwarden Agent Access with approval in pi-dish

Status: implemented (2026-10-19).

Agents get individual Bitwarden items without the operator unlocking the vault for each
task. Every release is approved from pi-dish on the operator's phone (Web Push + card).
Secrets never enter the browser, the transcript, or the model context: they are injected
into one command's environment by Bitwarden's `aac run`.

## Threat model

Cooperative, not containment. Every fleet host gives the agent UID root-equivalent
authority (desktop: `docker`, `libvirt`; beelink: `lxd`, `libvirt`, `sudo` group), so a
deliberately malicious agent can bypass any same-host gate. The feature prevents
accidental use, gives the operator a per-item decision with context, keeps values out of
transcripts, and limits a well-behaved agent to the items it was granted.

## Components

```
agent host                              hub (beelink)
pi-dish-vault run --item X ...  ──►  aac run --domain <envelope>  ──(E2E Noise, Bitwarden relay)──►
                                                                   pi-dish-vault-listener
                                                                     │  holds unlocked `bw` session
                                                                     │  POST/GET loopback bridge
                                                                     ▼
                                                                   pi-dish server ──► Web Push + card
                                                                     ▲                    │
                                                                     └── decision ◄───────┘ phone
```

- **Listener** (`vault-listener/`, Rust, binary `pi-dish-vault-listener`): an Agent
  Access `UserClient` built on `ap-client` (Apache-2.0, pinned git revision). Runs in a
  tmux window on the hub; the operator unlocks `bw` there once (master password on the
  tty, never through pi-dish or Cloudflare). Stdin commands: `pair <name>`, `status`,
  `sync`, `lock`, `unlock`, `quit`. Persistent identity and paired connections live in
  `~/.pi/dish/vault/` (0700).
- **pi-dish server** (`src/core/vault-approvals.ts`): in-memory pending requests,
  decisions, time-boxed grants and listener status; push notification kind `vault`;
  bridge routes for the listener; UI routes for the browser.
- **Browser** (`src/browser/vault-approvals.ts`, `src/browser/vault-picker.ts`,
  `src/browser/vault-approvals-data.ts`): approval cards (docked in the requesting
  session or listed in the panel), composer outline-key button with attached count,
  panel **This session** attach/list/remove and **Other sessions**, new-session
  **Vault credentials** picker, and silent `<vault-attachments>` send hints.
- **Agent side** (`skills/pi-dish-vault/`): wrapper CLI that builds the envelope from the
  calling session's identity and execs `aac run`; `pair` for one-time host pairing.

## Contracts

### Envelope (wrapper → listener, carried as the aac `Domain` query)

`pidish-vault:v1:<base64url(JSON)>`, JSON:

```json
{ "item": "fleet-sudo-desktop", "fields": ["password"], "reason": "install rocprofiler",
  "session": { "ref": "desktop/01a0a845", "name": "Htpc provision", "host": "desktop" },
  "timeoutSec": 300 }
```

`item` is a Bitwarden item id or exact name (`bw get item`). `fields` ⊆ `username`,
`password`, `totp`, `uri`, `notes`. The listener releases only the requested fields.
A query without the prefix (stock `aac`) is treated as `{ item: <value>, fields: all
login fields }` with no session/reason. Session and reason are requester-claimed; the
device name comes from the verified pairing.

`pidish-vault:pair` is the pairing probe: aac v0.11.0 pairs non-interactively only
together with a request, so `pi-dish-vault pair <token>` sends this query once and the
listener answers it with an empty credential without involving pi-dish.

`pidish-vault:search:` + base64url(text) is the search probe. The listener answers it
itself, without approval, from its in-memory non-secret metadata index (built on
`unlock`, `sync`, and on demand; refreshed in the background after `create`, wiped on
`lock`), with JSON `{ results: [{ id, name, kind, uris, fields }], truncated }` (at most
100) in the credential's `notes`: metadata only, never values, usernames, or folders, and
matching only against item names, id prefixes, URIs, and custom field names (never
usernames, notes, or values). Before any request reaches pi-dish the listener looks the
item up (`bw get item` + fresh `bw list folders`): a locked vault, a missing or ambiguous
item, a requested field the item lacks, and items in the deny folder (`--deny-folder`,
default `no-agents`) are refused there, and deny-folder or unknown-folder items are never
indexed or listed. The card shows the item's Bitwarden name.

`pidish-vault:sync` is the sync probe (`pi-dish-vault sync`). The listener answers it
itself, without approval: while unlocked it runs `bw sync` and replies with an empty
credential; while locked, or when the sync fails, it refuses the request.

`pidish-vault:check:` + the envelope's base64url JSON is the check probe. aac reports
every refusal as `Request denied` (exit 4), so after that exit `pi-dish-vault run` asks
the listener why. It answers itself, without approval, with `{"ok":true}` or
`{"error":"<why>"}` in `notes`, e.g. `"huggingface-read" has no password; it has
field:key`. A deny-folder item reads as a missing item, and an ambiguous name omits the
matching ids. `ok` (or no answer) leaves a denial in pi-dish, a timeout, or a release
failure, which only the listener window distinguishes.

`pidish-vault:create:` + base64url(JSON) is a create request (`pi-dish-vault create`):

```json
{ "name": "grafana admin", "username": "admin", "uri": "https://grafana.lan",
  "length": 32, "reason": "set up grafana", "session": { "ref": "…" }, "timeoutSec": 300 }
```

The listener refuses it before pi-dish when the vault is locked or a visible item already
has that exact name. Otherwise it registers an `action: "create"` request (fields: the
new login's `username`/`password`/`uri`, folder: `--create-folder`, default
`agent-created`). On approval it runs `bw generate -ulns --length N`, creates the folder
on first use, and pipes the new login to `bw create item` on stdin. The password never
leaves the hub and never appears in an argv. Its reply's `notes` carry
`{"id","name","folder"}` or `{"error":"<why>"}`; a denial or timeout is aac exit 4. The
agent then uses the new id with `run` like any other item, approved separately.

The wrapper runs `aac --output json run …`: aac otherwise logs INFO status lines to
stdout, into the command's own output.

### Listener ↔ pi-dish bridge (loopback only)

Mounted before the `/api` bearer gate; rejects any non-loopback peer and any request
without header `X-Pi-Dish-Vault-Bridge: <token>`. The token is
`~/.pi/dish/vault/bridge.token` (0600), created by pi-dish on first use; the listener
reads it.

| Method | Path | Body / result |
| --- | --- | --- |
| `POST` | `/api/vault/bridge/status` | `{ state: "locked"\|"ready", account?: string, devices: [{ name, fingerprint }], bridgeSearch?: true }` → 204. Heartbeat every 15 s; stale after 45 s. `bridgeSearch: true` advertises local bridge operator search. |
| `POST` | `/api/vault/bridge/requests` | `{ id, action?: "release"\|"create", device: { name, fingerprint }, item, fields, folder? (create), reason?, session?, expiresAt }` → `201 { status }` (`approved` immediately when a grant matches a release). |
| `GET` | `/api/vault/bridge/requests/:id` | → `{ status: "pending"\|"approved"\|"denied"\|"expired" }`. Listener polls each second. |
| `DELETE` | `/api/vault/bridge/requests/:id` | Listener abandoned the request → 204; pending becomes `expired`. |
| `GET` | `/api/vault/bridge/search/next` | Long-poll (25 s) for the next operator search job → `200 { id, text }`, `204` on idle timeout, or `409` if superseded by a newer listener poll. |
| `POST` | `/api/vault/bridge/search/:id` | Listener posts `{ ok: true, results, truncated }` (rich operator metadata: `username`, `folder`, non-hidden type 0/2 `previewFields`, never secrets) or `{ ok: false, status: 409\|502, error }` → 204 (`404` unknown id, `400` bad payload). |

### Browser routes (ordinary `/api`)

| Method | Path | Body / result |
| --- | --- | --- |
| `GET` | `/api/vault` | `{ listener: { state, account, devices, updatedAt, stale } \| null, pending: Request[], recent: Request[] (last 20 decided), grants: Grant[], attachments: Attachment[] }` |
| `POST` | `/api/vault/items/search` | `{ text }` (0–200 chars, no control chars) → `{ results: [{ id, name, kind, folder?, uris, fields, username?, previewFields? }], truncated }`. Uses the loopback bridge when a new listener advertises `bridgeSearch: true` (or is polling `/search/next`), matching name, id prefix, username, folder, URIs, custom field names, and type 0/2 values (never matching words in `notes`); falls back to `pi-dish-vault search --json` for old listeners (redacted). Writes a best-effort audit line to `~/.pi/dish/vault-search-audit.ndjson` (0600, rotated separately, skipping 400 and 429; records time, outcome, result count, path — never query, usernames, values, or item names). 409 locked, 503 offline, 429 busy, 502 failure. |
| `POST` | `/api/vault/attachments` | `{ hostId, sessionId, sessionName?, device: "<fingerprint>", itemId, item, fields, ttlSec: 3600 \| 86400 \| null }` → `201 { attachment }` (400 invalid/unsupported harness/short id, 403 policy or private, 409 full or unknown device, 500 save failure). |
| `DELETE` | `/api/vault/attachments/:id` | Remove a session attachment in memory first, then persist → 204 (404 unknown, 500 save failure after memory removal). |
| `POST` | `/api/vault/requests/:id/decision` | `{ decision: "approve"\|"approve-window"\|"approve-session"\|"deny", hostId?, sessionId?, sessionName? }` → `{ request }`; `409` when no longer pending (`approve-session` attaches or merges the requested fields for 24 h). |
| `DELETE` | `/api/vault/grants/:id` | Revoke a window → 204. |

`approve-window` approves and creates a 15-minute grant keyed by device fingerprint +
item + field set (+ session ref when present). Grants live in memory only. A create
cannot be approved with a window (`400`), and no grant ever covers one.

Session attachments (`~/.pi/dish/vault/attachments.json`, 0600, durable atomic write,
at most 100 entries) store pre-approvals (never secrets) for one paired device
fingerprint, one session's full native id (>8 characters; `pi`, `omp` or `agy`,
never private), one Bitwarden `itemId`, chosen fields, and an optional expiry.
`pi-dish-vault run` sends the full native id in `session.ref` only when session
discovery matched by process ancestry (`pid`, dropping any `pi` claim when another
harness claims the same pid, then nearest non-nested ancestor); `explicit`,
`env`, and `cwd` sources send an 8-character short ref that never matches an
attachment. On a matching release (non-`create`, `allowWindow` true, non-mismatch
origin, requested fields a subset of attached fields), the hub writes a strict audit
line (`by: "attachment"`, `sessionRef`) before answering `approved` immediately and
incrementing `uses`. Send routes (`/prompt`, `/steer`, `/follow-up`) accept optional
`vault` hints and append a `<vault-attachments>` block stripped by
`splitSessionRefContext`. Hosts advertise capability `vaultAttachmentsV1`.

### Push

Kind `vault`, title `Vault request` (`Vault create request` for a create), body
`<session name or device> wants <item>` (`wants to create <item> in <folder>`) plus
the reason; tag `<hostId>:vault:<id>`; click opens the app with the approval card.

## Decisions

- Bitwarden's relay (`wss://ap.lesspassword.dev`, aac default) carries the E2E-encrypted
  traffic; no self-hosted relay.
- Unlock only on the hub's tty (ssh/tmux over the tailnet).
- Pending requests expire at `expiresAt` (wrapper default 300 s; `aac run --timeout`).
- No persistence of pending requests or grants across pi-dish restarts.
- aac v0.11.0 is the protocol pin; the listener's `ap-client` dependency uses the same
  tag. Upgrading either side means upgrading both.
- Agents may list item metadata without approval (operator decision, 2026-10-19): names
  and URIs reveal which services exist, which the operator accepts for discoverability;
  the deny folder hides anything that should not be visible at all.
- Agents may request `bw sync` without approval: it releases nothing and only refreshes
  the listener's local copy of the vault.
- Agents may create new logins (operator decision, 2026-11-08), only with a password the
  listener generates, only in the create folder, each approved once in pi-dish. Agents
  cannot store values they already hold: aac takes the query as an argv (visible in
  `ps`) and logs it at INFO, so agent-supplied secrets would leak on the agent host.
