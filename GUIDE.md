# dotskills

## Purpose

Share coding skills, hooks and local project memory across agent hosts.

## Entry points

Start at `scripts/cli.mjs` for commands and `engine/src/main.rs` for native operations.
Use [MODULE_MAP.md](MODULE_MAP.md) to locate modules. See [the guide and eval contracts](docs/guide.md).

## Verification

Run `node scripts/cli.mjs guide check`, `node scripts/cli.mjs map check --recursive` and `npm test`.
Run `cargo test --locked` in `engine/` with an external target directory.

## Invariants

Keep CLI imports lazy and hook output compatible across all five hosts.
Isolate test homes and databases. Keep secrets and private identifiers out of tracked files.

## Common mistakes

Refresh the index with `dotskills map index` after source changes.
Update the module map when adding files. Use temporary homes for installer tests.
