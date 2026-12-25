---
id: pd-2her
status: closed
deps: []
links: []
created: 2026-12-24T10:20:43Z
type: bug
priority: 3
assignee: MrPink604
tags: [ci-flake, ui, test]
---
# page-cards.spec: 'a peer host's card sends to the peer' loses its click while the frame resizes

test/browser/page-cards.spec.js:380:23 (source: test/browser/page-cards.spec.ts:386, `a peer host's card sends to the peer; a missing, revoked or unstyled card says so`) timed out once waiting 30s for `Send to agent` after `frame.getByRole('button', { name: 'Use these settings' }).click()`.

CI: Browser (Node 24, shard 1/2) at 5ab2ead9, https://github.com/MrPink604/pi-dish/actions/runs/51558823770/job/159352547623. That commit changes only session-files, push-notifications, and server-app.ts:1109 (no browser or page-card code). Passed on parent 1f43f0a8 (run 51557491621) and passed on descendant b679a2b5 (run 51562293780, shard 1/2 job 159360234284).

Local: passed 11 of 11 (1 single + `--repeat-each=10 --workers=2`).

Evidence from failure artifacts (`error-context.md` and `trace.zip`): the `Peer tuner` iframe was mounted and focused (`iframe [active]`) with `button "Use these settings"`, while the value bar (`Send to agent`) never appeared; Playwright dispatched the pointer click ~11 ms after the button resolved, during the window where `src/browser/page-cards.ts:147-154` (`setHeight` + `options.scroll(container)`) shifts the iframe. Same lost-click race fixed across other `frame.*.click()` sites by 7e8d0a65, which missed line 386 (use `.dispatchEvent('click')` or wait for iframe stability via `iframe.click({ trial: true })` as at lines 271-272).

