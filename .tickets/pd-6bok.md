---
id: pd-6bok
status: open
deps: []
links: []
created: 2026-12-30T22:36:36Z
type: bug
priority: 2
assignee: MrPink604
tags: [restart]
---
# Restart: Pi, OMP and Prime can pin a fallback model

/restart passes the running model (the bridge claim's or Prime summary's) as an explicit --model for Pi, OMP and Prime: src/core/session-operations.ts, restartSession, resumeModel. If that model was a fallback rather than anyone's choice, the restart could pin it as the session's model. agy had this fault and now passes the running model only as a hint (--observed-model, used when no choice is recorded).

Found by reading the code while fixing agy; not reproduced or tested for these harnesses. Check first whether each one can run on a fallback the user did not pick, and whether its --model on resume records a new choice.

