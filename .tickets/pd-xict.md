---
id: pd-xict
status: closed
deps: []
links: []
created: 2026-12-31T16:41:34Z
type: bug
priority: 1
assignee: MrPink604
tags: [sessions, discovery]
---
# Session discovery: the 100,000 directory-entry limit truncates an ordinary OMP store

Reported on framework: 4,613 OMP sessions found, 5,186 .jsonl files on disk, discoveryTruncated true.

Cause. discoverSessionCandidates (src/core/session-discovery.ts) sets truncated in two places only: DEFAULT_MAX_FILES (20,000 .jsonl files) and DEFAULT_MAX_ENTRIES (100,000 directory entries of any kind, eachEntry). 5,186 files cannot reach the first, so it is the second (unless framework overrides PI_DISH_SESSION_DISCOVERY_MAX_*; not checked there). Every tool-output file OMP keeps under <session>/ (N.bash.log and similar) counts as an entry although it can never be a session. Depth (PI_DISH_SESSION_DISCOVERY_DEPTH) skips silently and does not set the flag.

Reproduced on a synthetic store: 5,186 .jsonl files, 119,000 entries. Default limit: 3,987 found, truncated. Limit 1,000,000: 4,786 found, not truncated, walk 139 ms against 125 ms. The 400 left out were changes.jsonl.

Part of the gap is legitimate: changes.jsonl (OMP edit log, no session header), files with no valid header, two files claiming one header id, and files deeper than 4 levels are left out by design. Subagent transcripts are NOT excluded; they are listed as sessions. So the 573 on framework is an upper bound on what is missing, and the truncated flag proves the walk stopped early.

What a user notices. The walk stops in directory-read order, not by age, so whole workspaces can be absent: closed sessions missing from Previous, search, usage totals and #refs, or 404 on open. Live sessions still show. Automatic restart recovery refuses every OMP session with "The exact saved transcript identity cannot be verified unambiguously" (validateRecoveryRecord, src/core/session-ownership.ts). Subagent links in transcripts are not made (resolveNestedSubsessionRouteId) and resolve returns full ids instead of short refs.

## Design

Smallest fix: in eachEntry, count only directories and .jsonl files against maxEntries; other names cost one string test each. Keep the limit itself, so a runaway tree still stops. Add a regression with a low PI_DISH_SESSION_DISCOVERY_MAX_ENTRIES and many non-JSONL files. Until then PI_DISH_SESSION_DISCOVERY_MAX_ENTRIES=1000000 in the service environment lifts it. After the fix compare the found count on framework with the .jsonl files that have a session header.

