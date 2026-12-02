---
id: pd-c3ix
status: open
deps: []
links: []
created: 2026-12-02T02:01:53Z
type: task
priority: 3
assignee: MrPink604
tags: [reviews, privacy]
---
# Reviews: Active-tab polls never invalidate a selection hidden as private

pd-1744 marks the retained selection unlisted only on a complete catalog (host-session-loader.ts isComplete: withPrevious, no query, not indexing/truncated). Active-only polls (sidebar Active tab) cannot tell a closed session from one hidden as private while locked, so on the Active tab a selected session moved to private storage still counts as public for review drafts until a full list loads. Options: a server-side 'hidden' signal for the selected id, or treating a drop from active that is not a close as a miss.

