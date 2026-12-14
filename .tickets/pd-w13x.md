---
id: pd-w13x
status: open
deps: []
links: []
created: 2026-12-14T11:25:29Z
type: bug
priority: 3
assignee: MrPink604
tags: [models]
---
# Models: modelMatchesPattern diverges from pi scoped-model resolution

src/core/helper-models.ts stripThinkingSuffix/modelMatchesPattern (enabledModels 'enabled' annotation, cache-retention rules) strips only pi's valid ':level' suffixes before matching. pi 1.10 resolveModelScopeFromModels (node_modules/@earendil-works/pi-coding-agent/dist/core/model-resolver.js:113-150) resolves an exact/fuzzy ref before splitting the suffix, and for non-glob patterns leniently drops an invalid suffix (e.g. ':auto') with a warning. pi-dish strips first and keeps invalid suffixes, so 'provider/id:auto' or an id that itself ends in ':max' can be marked disabled while pi enables it. ':max' was added to the stripped set on feat/astra-persistent; ':auto' was left alone because pi keeps it on glob patterns.

