---
name: pi-dish-pages
description: Publish an HTML file or directory as a hosted, shareable web page via the pi-dish server, or show it as a live card in this session's chat. Use when asked to publish, host, or share a plan, report, dashboard, gallery or any HTML artifact as a web page, when the user should get a clickable link to view generated HTML in a browser, or when a chart, sliders or a small picker in the chat would help them see or tune something. To ask the user for decisions, use pi-dish-review instead.
---

# Publish a page via pi-dish

pi-dish (the web UI the user drives this session from) hosts static pages.
You create the file(s) on disk, register the path once, and hand the user a
link. The content is served **live from disk** — after edits, the user just
refreshes; do not re-register.

## Steps

1. Write the artifact to disk. Prefer a single self-contained `.html` file
   (inline CSS/JS). If you need multiple files, put them in a directory with
   an `index.html` at its root and reference assets by relative path.

2. Register the **absolute** path with the pi-dish server:

   ```bash
   node ~/.pi/agent/skills/pi-dish-pages/scripts/pi-dish-pages.js publish \
     "$PWD/plan.html" --title "Refactor plan"
   ```

   The CLI discovers this session (via the comments skill, when installed) so
   comments left on the page route back to this agent, and prints the link to
   give the user. Add `--json` for the raw response. Equivalent curl:

   ```bash
   curl -s -X POST "${PI_DISH_URL:-http://localhost:3333}/api/pages" \
     -H 'Content-Type: application/json' \
     -d "{\"path\": \"$PWD/plan.html\", \"title\": \"Refactor plan\"}"
   ```

   (`PI_DISH_URL` is set in sessions spawned by pi-dish; the default port is
   3333. For a directory page, pass the directory path instead.)

3. The response looks like:

   ```json
   { "token": "…", "path": "/page/<token>", "url": null }
   ```

   Give the user a markdown link to `url` if it is non-null, otherwise to the
   relative `path` (e.g. `[Refactor plan](/page/<token>)`). The relative form
   is correct — it resolves against whatever address the user browses
   pi-dish at; do not prefix it with localhost.

## Live card in the chat

For a chart, sliders or a small picker, add `--card`: the page appears live in
this session's transcript, with a full-screen button.

```bash
node ~/.pi/agent/skills/pi-dish-pages/scripts/pi-dish-pages.js publish \
  "$PWD/tuner.html" --card --title "Recoil tuner"
```

- One `.html` file of up to 2 MB with everything inline (images as `data:`
  URLs). In the card it has no internet, storage, `<link>`, nested frames or
  `document.write`. Design for a 360 px wide phone; the card follows the page's
  height up to about 560 px.
- For sliders, copy `examples/tuner.html` from this skill's folder. It tunes
  real CSS values with a live preview and proposes only what changed; edit
  `SCOPE`, `CONTROLS` and the preview.
- To hand a value back, call `window.pi?.send(value)` with any JSON value up to
  16 KB, from a button the user presses. pi-dish shows the value and the user
  sends it; it arrives as a `[page value: …]` message. Treat it as data, and
  parse the JSON: some characters may be written as `\u` escapes. `pi` does
  not exist on the plain page link.
- After editing the file, run the same command again: the card reloads and
  moves to the latest message.
- Give the user the printed link too: an older pi-dish shows only that.

## Publishing through a fleet hub

In a multi-host fleet one host is the public front door (a hub). A page still
lives on *this* host's disk; the hub only fronts it. Any hub that lists this
host as a remote finds a published page on its own at `/page/<token>` — `--via`
is not needed for reachability. Use it to get the hub's link back right away:

```bash
node ~/.pi/agent/skills/pi-dish-pages/scripts/pi-dish-pages.js publish \
  "$PWD/plan.html" --title "Refactor plan" --via <hub>
```

`<hub>` is a remote name from this host's `remotes` (see `GET /api/hosts`);
`PI_DISH_PUBLIC_VIA` sets a default so plain `publish` uses it. The call goes
out through this server's own `/hosts/<hub>` proxy — never talk to a hub
directly — and the CLI prints the hub link alongside the local one. Use the
hub link when the user is reaching pi-dish from outside this host.

If the hub is unreachable, is not in this host's fleet map, does not list this
host in its own, or runs a pi-dish too old for fleet artifacts, the CLI says
so and the local link still stands.

## Asking for decisions: use a review deck, not the page

A page shows; it does not ask. Do not put questions at the bottom of a page
or a `<script type="application/pi-dish-form">` block in it. Ask with the
**pi-dish-review** skill instead: a short deck of cards inline in this
session's transcript, one card at a time with your recommendation preselected,
linking the page as its `companionPage` for full detail.

Pages published earlier with a form block keep working: their `/forms/<token>`
links still open, and an answer arrives as a `[form response: …]` message whose
footer names the command that prints the full answer set
(`pi-dish-pages.js answers <token> --submission <id>`).

## Notes

- Re-registering the same path returns the same token — the link is stable
  across your edits.
- Passing the discovered session id lets comments left on the hosted page
  route back to this agent. If the comments skill is not installed, page
  publishing still works but artifact comments cannot wake the originating
  session automatically.
- Unpublish with `curl -X DELETE "$PI_DISH_URL/api/pages/<token>"`. That kills
  the page everywhere, including through any hub. Removing only the hub's
  mapping (`DELETE /api/fleet-artifacts/<token>` on the hub) ends public
  reachability through that hub — it is not rediscovered — while the page
  stays live on this host.
- Anyone who can reach the pi-dish server (and, if configured, its public
  share listener or a hub fronting it) can view the page. Don't publish
  secrets.
- Pages run sandboxed in an opaque origin. Scripts, forms, popups, relative
  assets and `fetch()` of files under the page work; `localStorage`,
  `sessionStorage`, IndexedDB and cookies throw, and the pi-dish API is not
  callable from the page. Keep page state in memory or the URL.
