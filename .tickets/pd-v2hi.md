---
id: pd-v2hi
status: open
deps: []
links: []
created: 2026-12-02T00:52:20Z
type: task
priority: 3
assignee: MrPink604
tags: [reviews]
---
# Reviews: older servers read open full reviews as quick decks

A server from before slice 3a (7f8775d6 and earlier) validates stored records with isStoredSpec (only card.questions) and projects every open review with requires: [] (reviews.ts clientReview/inboxEntry there). After a downgrade an open full review becomes answerable as a quick deck, and the 2b browser drops its 0-question sections, losing the exhibits they carried. The old reader cannot skip a single record (a malformed record fails the whole session file closed), so there is no cheap store-side fix. Downgrade note: answer or close open full reviews before rolling back (README, CLAUDE.md). A real fix needs a store format the old reader skips per record or a separate file for full reviews. Found in Astra review round 1 of slice 3a.

