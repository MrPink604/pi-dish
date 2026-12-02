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

pd-1744 counts a session unlisted only when its host's fresh complete catalog omits it (host-session-loader.ts onAnswer `complete`: withPrevious, no query, not indexing/truncated; session-state.ts isUnlisted). Active-only polls (sidebar Active tab) cannot tell a closed session from one hidden as private while locked, so on the Active tab a session moved to private storage still counts as public for review drafts (and its stored draft is not purged, pd-c474) until a complete list loads; the saved-session restore and the All tab load one. Options: a server-side 'hidden' signal for the selected id, or treating a drop from active that is not a close as a miss.

