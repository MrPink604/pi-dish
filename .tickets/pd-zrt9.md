---
id: pd-zrt9
status: open
deps: []
links: []
created: 2026-12-24T22:08:34Z
type: bug
priority: 3
assignee: MrPink604
tags: [vault, ui]
---
# Vault: lock-button panel ignores scrolled visualViewport on mobile

When opened from the sidebar/header lock button, positionPanel() in src/browser/vault-approvals.ts:99-100 clears inline top instead of accounting for visualViewport.offsetTop, so on a scrolled/pinched mobile visual viewport the panel can sit off the top. Suggested phone fix: set top = Math.round(vvTop + 56)px when vv is present.

