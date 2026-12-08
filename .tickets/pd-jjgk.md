---
id: pd-jjgk
status: open
deps: []
links: []
created: 2026-12-08T08:38:31Z
type: bug
priority: 2
assignee: MrPink604
tags: [security, shares, omp]
---
# Shares: OMP post-turn pruning (rewriteEntries) renames a new inode over the transcript and kills public share links

Since pd-7hi7 a session share is bound to the transcript's dev+ino+header id (src/core/shares.ts transcriptBinding/sameBinding; src/core/publication-handlers.ts serveSharedSession). OMP 19.4.8's default post-turn pruning can call rewriteEntries, which writes a new file and renames it over the old one (installed OMP embedded source ~1390864-1390879, 1394912-1394919). The inode changes, so the public link 404s without any explicit /compact. Conditional, not every session. Options: rebind on a verified same-session rewrite (same header id plus a monotonic prefix/continuity check against the previously bound content), or surface a re-share prompt in the UI when a share's binding no longer matches.

