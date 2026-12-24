---
id: pd-epb7
status: open
deps: []
links: []
created: 2026-12-24T10:07:11Z
type: bug
priority: 3
assignee: MrPink604
tags: [omp, performance]
---
# Prompt prediction: reverse transcript scan has no byte limit

readPromptPrediction (src/core/session-files.ts:313) reads back through linesFromEnd (src/core/file-lines.ts:48-71) until the last message, synchronously and without a byte limit. A 4.25 MB run of metadata at the end of a transcript was read in full (found in review of 94e4f7cd). The session stream runs it after a turn and on connect, again whenever the file changed, for up to 65 s. Suggested fix: a reverse-read byte budget that returns null when it runs out.

