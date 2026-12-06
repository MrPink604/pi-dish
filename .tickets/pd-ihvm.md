---
id: pd-ihvm
status: open
deps: []
links: []
created: 2026-12-06T19:35:00Z
type: bug
priority: 3
assignee: MrPink604
tags: [security]
---
# Security: ~/.pi/dish and ~/.pi/dish/sessions are created 0755, exposing session names to other local users

Observed 2026-12-06 (Fleet, framework): ~/.pi/dish and its sessions/ registry directory are mode 755. The registry JSON files themselves are now 0600 (replaceFile, extensions/pi-dish-bridge/core.ts ~168), but other local users can still list the directory and read entry filenames (session ids, bot-<id>.json) and traverse into world-readable siblings.

Creators that use the default umask mode: extensions/pi-dish-bridge/core.ts:678 (fs.mkdirSync(REGISTRY_DIR, { recursive: true })), src/core/agy-relay.ts:368, src/core/bot-relay.ts:209, and src/core/dish-store.ts:17 (writeJson/replace parent mkdir, which creates ~/.pi/dish itself for most stores). By contrast the bridge SOCKET_DIR (core.ts ~226-245) and session-recovery.ts:128 already create 0700 and repair mode.

Work: create ~/.pi/dish (dishDir() in dish-store.ts) and sessions/ with mode 0o700 everywhere (recursive mkdir applies mode to every created level, including ~/.pi if absent; decide whether ~/.pi itself should stay as the harness leaves it), and on server startup (server-app.ts startServer) plus bridge registration chmod existing ~/.pi/dish and ~/.pi/dish/sessions to 0700 when owned by the current user and looser (skip when PI_DISH_* dir overrides point elsewhere, like the SOCKET_DIR_OVERRIDE rule). Consider other subdirs holding per-session data (uploads/, reviews/, recovery/, agy/sessions, tmux-spawns.json's dir). Add a test that a fresh HOME ends with 0700 dirs and a pre-existing 0755 dir is tightened.

