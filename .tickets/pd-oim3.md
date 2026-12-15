---
id: pd-oim3
status: open
deps: []
links: []
created: 2026-12-15T05:03:33Z
type: bug
priority: 3
assignee: MrPink604
tags: [test-flake, vault-listener]
---
# vault-listener tests: ETXTBSY race when stub bw scripts are written while another test forks

vault-listener unit tests write executable `bw` stub scripts with std::fs::write and exec them, while other #[tokio::test]s run in parallel threads that spawn children. A fork in one thread while another thread still holds a stub open for write makes the later exec fail with ETXTBSY ("Text file busy", os error 26).

Observed once in 9 local `cargo test` runs (2026-12-14, beelink): tests::a_sync_probe_runs_bw_sync_only_while_unlocked failed with `could not run /tmp/pi-dish-vault-sync-…/bw: Text file busy (os error 26)`. Every stub-writing test (main.rs and vault.rs tests) shares the hazard; each new stub test widens it.

## Acceptance Criteria

Stub-exec tests cannot hit ETXTBSY: e.g. serialize stub writes and child spawns behind one test lock, or retry the spawn on ETXTBSY in the test helper (renaming into place does not help: the forked child still holds the inode open for write). A loop of 50 `cargo test` runs passes.

