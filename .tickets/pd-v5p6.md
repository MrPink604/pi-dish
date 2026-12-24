---
id: pd-v5p6
status: closed
deps: []
links: []
created: 2026-12-24T15:53:15Z
type: bug
priority: 1
assignee: MrPink604
tags: [perf, omp]
---
# Session index: OMP side-request model_usage with activeLeafId forces full re-index

An OMP turn whose side-request model_usage entry (composer-prediction, title, title-fork, task-label, compaction:remote) lands after another entry moved the leaf carries activeLeafId (omp SessionManager.appendModelUsage sets activeLeafId: n and restores leaf to n when n !== s.parentId). Today extendSearchIndexFromEntries (src/core/session-files.ts:1062) rejects entry.parentId !== nextLeafId and createSearchIndexBuilder (src/core/session-files.ts:1013) sets tipLeafId = entry.id ignoring activeLeafId, so both the prediction entry and the following user/assistant message look like branches and force full re-indexes. Safe fix (~10-12 lines for session-index, ~22-28 lines including activeTree/extendMessages/session-offset-index): treat non-text model_usage entries with typeof activeLeafId === 'string' && activeLeafId === nextLeafId as active-leaf-preserving on append, and use activeLeafId ?? entry.id for tipLeafId when resolving the active leaf.

