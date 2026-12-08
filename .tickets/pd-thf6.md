---
id: pd-thf6
status: closed
deps: []
links: []
created: 2026-12-08T11:08:13Z
type: bug
priority: 2
assignee: MrPink604
tags: [security, fleet]
---
# Relay passes peer Location, Set-Cookie and 101 headers to the browser; restrict response headers. Also: WebSocket Origin isn't checked on tokenless auth-proxy deployments

From Astra round 1 on bc1ee6d2 (pd-9frk). copyRelayResponseHeaders and the upgrade splice copy every peer response header except hop-by-hop/CORS, including Location and Set-Cookie. Separately, upgradeAuthorized returns before upgradeOriginAllowed when no token is configured, so an auth-proxy deployment without a pi-dish token never checks WebSocket Origin. Refs: src/core/relay-handlers.ts (copyRelayResponseHeaders, proxyUpgrade); src/core/access-handlers.ts:220-229.


## Notes

**2026-12-08T13:40:53Z**

Round 2: the hub sandboxes every document relayed by /hosts/:name/api (except video/*), appends CSP and adds nosniff on both relays. The protections live on the hub that serves the browser, so deploy the browser-facing hub first; peers need no change. Follow-ups: pd-4vz1 (tokenless browser mutations), pd-julm (artifact owner discovery).
