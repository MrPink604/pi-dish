---
id: pd-roe4
status: open
deps: []
links: []
created: 2026-12-09T16:25:06Z
type: task
priority: 2
tags: [bots]
---
# A real Claude Code login flow for bots

Claude Code bots (claude-code/<id>) run on the claude CLI's own sign-in; their /login today is a 409 one-liner telling the user to run claude on the host and sign in there. Give them a real flow from pi-dish: drive the claude CLI's login (or a pane running it) the way pi bots get a 'Sign in for bots' pi session, with the same HOME as the relay, then /retry.

