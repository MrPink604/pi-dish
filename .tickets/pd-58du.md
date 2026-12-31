---
id: pd-58du
status: open
deps: []
links: []
created: 2026-12-31T17:20:56Z
type: task
priority: 2
assignee: MrPink604
tags: [sessions, performance]
---
# Sessions: list, search and short-ref lookups each block the event loop for a full store walk

Every GET /api/sessions, /api/search, /api/sessions/resolve, /api/sessions/resolve-batch, /related, /lineage and #ref expansion calls buildSessionCatalog (src/core/session-catalog-runtime.ts), a synchronous walk of every session store. Requests queue behind each other. Only a bot's worker watch avoids it (`live=1` on resolve).

A watch on a worker started with report 'none' uses plain `resolve`, so it still does a full walk per poll.

## Any sharing must not produce refs from stale rows

Sharing one walk between requests was tried and withdrawn, because it answered refs from rows older than the stores:

1. Warm the catalog with an OMP session whose UUID starts 01a2ccf1. Add a Pi transcript whose header id shares that prefix. Within the shared walk's lifetime, `list` and `search` still print 01a2ccf1 for the OMP session, and `read 01a2ccf1` opens the new Pi session. The right answer is `2026-12-`.
2. Read `/related` of an OMP parent, then replace the child's transcript with one carrying another header id. The cached row pairs the new name with the old id, and reading that id opens an unrelated OMP transcript.

The modification times of the store and workspace directories do not reveal either change: a rewritten file, or one added in a nested directory, leaves them untouched. Both cases are in test/session-catalog-runtime.test.ts.

## Related, found on the way

- The index sync budget (PI_DISH_INDEX_SYNC_BUDGET, default 20) is reset by each scanSessions call (src/core/session-index.ts), so concurrent or multi-scan requests each parse up to 20 changed files on the event loop.
- Discovery limits how many names a walk reads, not how long it takes (src/core/session-discovery.ts:304). 120,000 directories with 9 junk files each blocked the event loop for 1,055 ms. The same tree took 121 ms before pd-xict, because the scan truncated early.
- resolve-batch skips an id over 260 characters without saying so (src/core/session-browse-handlers.ts). A native id may be 200 characters, and its encoded route id is then longer than that.

