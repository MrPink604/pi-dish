---
id: pd-dzkz
status: closed
deps: []
links: []
created: 2026-12-02T04:49:25Z
type: bug
priority: 2
assignee: MrPink604
tags: [spawn]
---
# Spawn: missing cwd reported as binary ENOENT

Spawning a session with a cwd that does not exist on the target host fails with Node's 'spawn <cmd> ENOENT' (e.g. 'Could not read the Antigravity model catalog: spawn agy ENOENT', 'spawn ~/.local/bin/omp-launch ENOENT'), which reads as a missing binary. Seen 11-24 (~/workspace/golden) and 12-01 (~/tmp). src/core/session-launch.ts validateHarnessPilotSelection (catalog command) and launchNewSession (tmux/RPC launch) pass the cwd straight to child_process. Fix: check the cwd exists and is a directory before the catalog check and the launch; fail with 'cwd <path> does not exist on <host>' / 'is not a directory'. Do not create the directory.

