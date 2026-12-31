---
id: pd-tb4b
status: open
deps: []
links: []
created: 2026-12-31T18:20:25Z
type: task
priority: 3
assignee: MrPink604
tags: [diagnostics]
---
# Diagnostics: log file race, two-server and shutdown edges

Accepted leftovers from the review of src/core/diagnostic-log.ts.

- src/core/diagnostic-log.ts:33-35: the directory handle closes before the file opens, so swapping `logs` for a symlink in between redirects a write. An existing hard link at the file path also receives writes and mode changes. Both already need write access to the state directory.
- src/core/diagnostic-log.ts:37-44: rotation is serialized per writer, not across servers. Two servers sharing a HOME can exceed the cap slightly or lose the old archive.
- src/core/diagnostic-log.ts:57: a blocked filesystem operation can delay shutdown until it finishes.

