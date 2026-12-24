---
id: pd-weqa
status: open
deps: []
links: []
created: 2026-12-24T23:27:24Z
type: task
priority: 3
assignee: MrPink604
tags: [vault]
---
# Vault listener: speed up prepare, release and TOTP without caching access decisions

vault-listener/src/vault.rs (prepare/release/totp) still spawns cold bw CLI processes (bw get item, fresh bw list folders for the deny-folder access check, and bw get totp). Left untouched in feat/vault-fast-search because the folder check is an access decision. Explore safe ways to speed up prepare/release/totp (e.g. native Rust decryption/TOTP from local Bitwarden cache or validating folder freshness without spawning Node bw three times).

