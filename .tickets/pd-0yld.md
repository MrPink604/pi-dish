---
id: pd-0yld
status: open
deps: []
links: []
created: 2026-12-02T00:52:20Z
type: task
priority: 3
assignee: MrPink604
tags: [reviews]
---
# Reviews: serve local review assets from one opened fd

src/core/review-handlers.ts media route (~line 285) realpaths, stats, then sendRangedFile (src/core/range-response.ts) reopens the path by name. The stream is now bounded to the checked size, but the file opened can still differ from the one checked (swap between stat and open). Open once (fs.open with O_NOFOLLOW where possible), fstat the fd, check isFile/size/identity (dev+ino against the realpath stat), and stream from that fd. Applies to sendRangedFile callers in file-handlers.ts and publication-handlers.ts too. Found in Astra review round 1 of slice 3a.

