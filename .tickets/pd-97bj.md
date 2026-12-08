---
id: pd-97bj
status: closed
deps: []
links: []
created: 2026-12-08T06:35:27Z
type: task
priority: 2
assignee: MrPink604
tags: [perf]
---
# Perf: capped tool output with on-demand full fetch (slice 4b)

Follow-up split from Slice 4 (perf/s4-messages-trim): cap long plain-text toolResult outputs under ?view=client and fetch full output on demand via GET /api/sessions/:id/messages/:messageId/output.

Proposed design:
- Under ?view=client, cap eligible plain-text toolResult text above the 2,000-char UI preview, returning exact original line/char counts and a safe locator (not an arbitrary URL) so the default collapsed/expanded view stays unchanged while expanded capped results offer Show full output (N lines) and full-output Copy.
- Fetch full text on demand via an authenticated, private-session-gated, peer-relayable endpoint.

Astra round-1 findings that MUST be addressed before shipping slice 4b:
- Finding 2 (security/binding): output URL was not bound to the displayed row/session/relay mount; search also followed it. Do not trust a server-supplied URL path verbatim from message metadata — derive the fetch URL client-side from the owning session route + validated message locator (and bind to the owning host endpoint/relay mount).
- Finding 4 (deep search UX & error handling): deep search marks a hit 4,348 px down a 300 px scrollable <pre> pane (needs to scroll the first <mark> into view inside the scrollable <pre>, not only the outer message), marks every occurrence, and treated a failed /output fetch as success (must surface failure and avoid claiming success/clearing state).
- Finding 5 (message locator ambiguity): entry ID '2' vs positional index 2 share the same locator namespace, and positional locators go stale across tree/leaf/history changes. Separate entry-id vs index addressing explicitly (or require stable entry IDs / reject ambiguous positional locators).
- Finding 6 (capping classifier edge cases): a capped log whose prefix happens to parse as JSON renders zero full-output buttons (because formatJsonToolOutput succeeds on the prefix); video file/attachment blocks slip through; BashResult prefix regex matches too loosely. Ensure client renderer never lets a truncated prefix trigger structured formatters, check media/video attachments accurately, and use exact parseIpythonResult parity.
- Finding 7 (memory budget & Safari clipboard): copy-before-expand cached full text in a WeakMap outside the transcript cache budget; async fetch before navigator.clipboard.writeText loses Safari user-gesture activation (consider ClipboardItem with a Promise or explicit post-fetch UX).
- Finding 8 (video players & peek view): expanding a capped result could attach two video players on expand; subagent peek enhancement and stale failure handling need parity with main transcript.
- Finding 9 (mobile ergonomics): 20 px touch targets on .tool-result-full-btn / .tool-result-copy-btn are too small for phone tap targets (target >= 36–44 px hit area on touch devices).

