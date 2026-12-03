---
id: pd-ypn2
status: open
deps: [pd-pqtw]
links: []
created: 2026-12-03T08:08:13Z
type: bug
priority: 2
assignee: MrPink604
tags: [bot-workers, direct-reports]
---
# Bot direct reports: a verbatim echo of a bare CI or web header goes quiet

A direct worker that relays untrusted output whose first lines are a bare 'STATUS: done' / 'SUMMARY: ...' header (CI log, web page) is shown to the user without waking the bot (src/core/bot-runtime.ts quietReportHeader / parseWorkerStatus). The header crosses a trust boundary. The preamble now tells the bot to keep such workers on report "all"; decide whether the runtime should also refuse quiet delivery for answers that only echo fetched content (e.g. require the header to be the worker's own first turn text, or a nonce in the contract).

