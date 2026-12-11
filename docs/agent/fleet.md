# The fleet

A pi-dish server may know about peer hosts (its fleet). The CLI only ever
talks to its *own* server; cross-host reach is a path prefix the server
proxies (`/hosts/<name>/api/...`). There are no merged server-side views —
any aggregation (like `search --all-hosts`) happens in the client, and
partial results render as partial.

```bash
hosts
# (self)    reachable            hub     sessions,search,spawns,comments,pages
# tycho     reachable            tycho   sessions,search,spawns,comments,pages,terminal
# work      unreachable:ssh_auth_failed  work  -
```

- `--host <name>` puts any session command on that host; everything else
  about the command is unchanged. Only names `hosts` lists work.
- Host-qualified refs (`tycho/8f3ab2c1`) imply the host — no `--host`
  needed. Giving both with different hosts is an error.
- One token (`PI_DISH_TOKEN`) authenticates to the local server only; the
  server attaches each peer's own credential when proxying. The CLI never
  holds per-host tokens.

## Host load

`load` reports how busy a host is: live and working sessions, CPU
utilization and load average, memory and home-disk use, GPUs (name,
utilization, VRAM, temperature, power when available), and privacy-minimal
local owner activity (`activity` and `ownerBusy`). `load --all-hosts`
gives one line per reachable host that advertises `hostHealth`.

```bash
load --all-hosts
# (self)  3 live, 1 working   cpu 12% load 2.10/32   mem 34% of 125G   disk 41% of 1.8T   gpu NVIDIA GeForce RTX 5090 39% 7155/32607MiB 45C 170W   owner busy (idle 0s, steam-game)
# tycho   0 live, 0 working   cpu 1% load 0.05/16    mem 12% of 64G    disk 20% of 931G
```

`ownerBusy` is `true` when `activity.fullscreenOrGame` is `true` (e.g.
`gamescope`, `steam-game`, or a non-allowlisted GPU graphics process) or
`activity.idleSeconds < 300` (local graphical input within the last 5 minutes),
and `false` when the session is locked and no game is detected, or when idle ≥
300 s. When local activity cannot be determined (e.g. headless hosts or unavailable
probes), `activity` is `{ "known": false }` and `ownerBusy` is omitted. On Wayland
(`ext_idle_notifier_v1`), the idle clock starts when the server connects, so after
a server restart `idleSeconds` is a lower bound until the next input event and
`ownerBusy` errs toward busy; compositors implementing only v1 (without
`get_input_idle_notification`) respect idle inhibitors. Window titles, URLs and
command lines are never exposed.

Check it before starting heavy work — a full build or test suite, or
spawning several peers — and prefer an idler host (or one where `ownerBusy`
is not `true`) with the same project checkout when the work can run there.
It is a coarse snapshot, not monitoring: CPU is the busy share since the
previous reading (or a short sample), so don't poll it in a loop.

## Capability skew

Fleets run mixed versions as the steady state. `hosts` shows each host's
capabilities; **absent means unsupported** — never assume a peer serves what
this host serves. The CLI degrades where it can (e.g. ref resolution falls
back to client-side prefix matching on hosts without the `resolve`
capability; `docs` says so when a host can't serve docs).

## Cross-host spawns

A cross-host spawn is an ordinary spawn on that host. The CLI always names
its caller host-qualified (`hostId:sessionId`, using this machine's own host
id), so the attribution is valid whichever host `--host` or `PI_DISH_URL`
reaches; the caller's own host strips its qualifier and validates the id
locally. The target records it in its advisory provenance sidecar —
attribution for navigation, never authority. Session ids are host-local: keep
the host with the id you got back (the CLI's `--json` output includes it).
Calling `POST /api/sessions/new` directly, pass the same form as
`requestedBySessionId`.

## Plan-limit learning reset

The hub (capability `planLimitsReset`) learns weekly plan-limit estimates per
account group. When a provider changes what a subscription covers, restart
learning for that group from now (samples are kept, only ignored by the fit):

```bash
curl -sS -X POST "$PI_DISH_URL/api/plan-limits/reset" \
  -H 'Content-Type: application/json' -H 'X-Pi-Dish-Client: 1' \
  ${PI_DISH_TOKEN:+-H "Authorization: Bearer $PI_DISH_TOKEN"} \
  -d '{"accountGroup":"openai-codex"}'
```

Groups: `anthropic`, `openai-codex`, `google-antigravity`; add `"limitId"` to
reset one weekly limit. Not on the hub? Use `$PI_DISH_URL/hosts/<hub>/api/…`.
A non-hub answers 409, an unknown group or limit 400.

## Failure vocabulary

Unreachable hosts carry a classified reason (`ssh_auth_failed`,
`connect_timeout`, …). A sleeping host can black-hole connections; the
server backs off and answers instantly from cache, so a down host makes
commands fail fast, not hang. Reachability recovers on its own — don't
retry in a tight loop.
