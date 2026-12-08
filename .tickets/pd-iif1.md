---
id: pd-iif1
status: open
deps: []
links: []
created: 2026-12-08T10:03:05Z
type: task
priority: 3
assignee: MrPink604
tags: [perf]
---
# 4b full-output read: bind the capped row to an opaque source/entry revision token checked server-side

Follow-up to pd-97bj. The client now accepts a full read only when the entry id, rendered preview, capped prefix tail and outputCap lines/chars all match, read through the exact session key. An opaque server-side source/entry revision token would make the binding authoritative instead of content-derived.

