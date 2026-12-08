---
id: pd-43cd
status: open
deps: []
links: []
created: 2026-12-08T08:38:31Z
type: task
priority: 3
assignee: MrPink604
tags: [shares, omp]
---
# Shares: include subSessions in public OMP shares, bound to the parent token

Since pd-7hi7 public OMP share exports omit subsessions entirely (src/core/omp-export.ts headerFirstSession: no sibling-dir symlink when content is supplied), because child transcripts were never bound to the parent token and child-only appends bypassed the export cache. Optionally bind each child file (dev+ino+header id) at share time and export exactly those bytes; the authenticated /export keeps subsessions today.

