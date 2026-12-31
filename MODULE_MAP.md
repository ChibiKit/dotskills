# Module map

The installer calls `scripts/lib/engine.mjs` after plugin selection. Only native source builds call `preflight` in `scripts/lib/engine-toolchain.mjs`. Keep toolchain discovery independent of installation state and never select link.exe from PATH. `linkerFailure` translates known diagnostics before Cargo output is truncated. Tests use isolated compiler layouts and simulated process results.

### `benchmarks`
- 파일: `run-bench.mjs`

### `engine`
- 파일: `build.rs`

### `engine/src`
- 파일: `active.rs`, `guard.rs`, `kind.rs`, `project.rs`, `check.rs`, `inject.rs`, `triggers.rs`, `main.rs`, `state.rs`, `lib.rs`, `scripts.rs`, `nopy.rs`

### `engine/src/backup`
- 파일: `mod.rs`, `restore.rs`

### `engine/src/context`
- 파일: `store.rs`, `hook.rs`, `shell.rs`, `mod.rs`, `command.rs`

### `engine/src/context/compress`
- 파일: `json.rs`, `scan.rs`, `logs.rs`, `detect.rs`, `config.rs`, `markers.rs`, `text.rs`, `mod.rs`

### `engine/src/db`
- 파일: `build.rs`, `inputs.rs`, `discover.rs`, `skillmd.rs`, `tree_hash.rs`, `mod.rs`

### `engine/src/host`
- 파일: `claude_apply.rs`, `codex_apply.rs`, `mod.rs`, `codex_cli.rs`, `codex.rs`, `claude.rs`

### `engine/src/host/claude_apply`
- 파일: `skills.rs`, `settings_edit.rs`

### `engine/src/host/claude_apply/settings_edit`
- 파일: `plan.rs`, `json.rs`

### `engine/src/host/codex_apply`
- 파일: `toml_edit.rs`, `agents_md.rs`, `file_io.rs`

### `engine/src/tmpclean`
- 파일: `scan.rs`, `mod.rs`, `marker.rs`, `auto.rs`, `config.rs`, `settings.rs`, `schema.rs`, `remove.rs`, `session_state.rs`

### `engine/tests`
- 파일: `backup_structure.rs` 2076줄 (HARD), `context_mode.rs` 1125줄 (HARD), `apply_settings_edit.rs` 975줄 (HARD), `apply_skills_fs.rs`, `apply_codex_skills.rs`, `backup_safety6.rs`, `backup_safety2.rs`, `backup_safety4.rs`, `apply_skills_mode2.rs`, `backup_safety8.rs`, `codex_edit_io.rs`, `apply_skills_mode1.rs`, `apply_skills_mode4.rs`, `backup_safety5.rs`, `apply_skills_run.rs`, `codex_toml_list_strings.rs`, `backup_safety.rs`, `apply_settings_bytes.rs`, `project_init_rollback.rs`, `apply_skills_hold1.rs`, `tmpclean_safe.rs`, `tmpclean_core.rs`, `apply_codex_drift.rs`, `apply_skills_mode3.rs`, `codex_agents_md.rs`, `backup_restore.rs`, `apply_settings_edit_hold2.rs`, `db_claim3.rs`, `codex_agents_normalized_fence.rs`, `apply_codex_cli.rs`, `apply_codex_flow.rs`, `codex_agents_newline_vote.rs`, `backup_lib.rs`, `kind.rs`, `apply_skills_hold2.rs`, `db_claim4.rs`, `apply_codex_cli_args.rs`, `apply_settings_edit_io.rs`, `db_claim2.rs`, `db_claim5.rs`, `codex_toml_strings.rs`, `codex_file_io_alias.rs`, `apply_skills_hold3.rs`, `db_claim.rs`, `backup_safety7.rs`, `codex_agents_text_fence.rs`, `codex_toml.rs`, `tmpclean_auto.rs`, `tmpclean_pressure.rs`, `apply_settings_edit_hold4.rs`, `apply_codex_errors.rs`, `apply_host_unreadable.rs`, `codex_agents_fence_open.rs`, `apply_settings_edit_big.rs`, `apply_settings_edit_hold1.rs`, `kind_id_suffix.rs`, `codex_toml_inline_comments.rs`, `codex_toml_list_shapes.rs`, `tmpclean_reviewq.rs`, `context_store_size.rs`, `tmpclean_state_ttl.rs`

### `engine/tests/apply_codex_common`
- 파일: `mod.rs`

### `engine/tests/apply_common`
- 파일: `mod.rs`

### `engine/tests/backup_common`
- 파일: `mod.rs`

### `engine/tests/codex_edit_common`
- 파일: `mod.rs`

### `engine/tests/common`
- 파일: `mod.rs`

### `engine/tests/db_common`
- 파일: `mod.rs`

### `engine/tests/gitrepo`
- 파일: `mod.rs`

### `engine/tests/settings_edit_common`
- 파일: `mod.rs`

### `engine/tests/skills_common`
- 파일: `mod.rs`

### `engine/tests/tmpclean_common`
- 파일: `mod.rs`

### `plugins/blind-audit/hooks-handlers`
- 파일: `on-pre-dispatch.mjs`

### `plugins/blind-audit/lib`
- 파일: `blind-worker.mjs`, `dm-record.mjs`

### `plugins/blind-audit/scripts`
- 파일: `blind-audit.mjs`, `gates.mjs`

### `plugins/blind-audit/tests`
- 파일: `blind-audit.test.mjs` 946줄 (HARD)

### `plugins/context-mode/hooks-handlers`
- 파일: `on-opencode-model-sync.mjs`

### `plugins/context-mode/tests`
- 파일: `install.test.mjs`

### `plugins/decision-memory/hooks-handlers`
- 파일: `on-prompt.mjs`, `on-session.mjs`, `on-stop.mjs`, `on-pretool.mjs`

### `plugins/decision-memory/lib`
- 파일: `store.mjs`, `backup.mjs`, `read-gate.mjs`, `tool-gate.mjs`, `enforce.mjs`, `brief.mjs`, `project.mjs`, `hook.mjs`, `conflicts.mjs`, `schema.mjs`, `secrets.mjs`, `related.mjs`, `guide.mjs`, `import-md.mjs`, `signals.mjs`, `overlap.mjs`, `state-cleanup.mjs`

### `plugins/decision-memory/scripts`
- 파일: `dm.mjs`, `dm-import.mjs`, `dm-maintain.mjs`, `dm-guide.mjs`, `dm-backup.mjs`, `read-gate.mjs`

### `plugins/decision-memory/tests`
- 파일: `store-cli.test.mjs`, `reorg-wake-read.test.mjs`, `backup.test.mjs`, `secrets.test.mjs`, `hooks.test.mjs`, `maintenance.test.mjs`, `import-md.test.mjs`, `guide.test.mjs`, `reorg-stop-dmem.test.mjs`, `replaces-check.test.mjs`, `brief.test.mjs`, `project.test.mjs`, `redact-wire.test.mjs`, `no-network.test.mjs`, `agent-mail.mjs`, `check-cache.test.mjs`, `state-cleanup.test.mjs`

### `plugins/gortex/hooks-handlers`
- 파일: `on-pretool.mjs`, `gortex-env.mjs`, `on-session-start.mjs`

### `plugins/gortex/scripts`
- 파일: `watchdog.mjs`

### `plugins/gortex/tests`
- 파일: `watchdog.test.mjs`, `gortex-hooks.test.mjs`

### `plugins/jev/hooks-handlers`
- 파일: `on-pre-dispatch.mjs`

### `plugins/jev/scripts`
- 파일: `jev.mjs`, `tier-guard.mjs`, `review-tier.mjs`, `providers.mjs`, `model-resolver.mjs`

### `plugins/jev/tests`
- 파일: `review-tier.test.mjs`, `tier-guard.test.mjs`, `decisions.test.mjs`, `dsjev1h.test.mjs`, `reorg_jevfix_a.test.mjs`, `dsjev1g.test.mjs`, `model-refresh.test.mjs`, `tier-brief.test.mjs`, `model-override.test.mjs`

### `plugins/maintenance/tests`
- 파일: `tmpc1-session-start.test.mjs`

### `plugins/modular-build/hooks-handlers`
- 파일: `on-write.mjs`

### `plugins/modular-build/scripts`
- 파일: `split.py`, `module-map.mjs`

### `plugins/modular-build/tests`
- 파일: `modgate1b.test.mjs`, `split.test.mjs`

### `plugins/project-journal/hooks-handlers`
- 파일: `on-compact.mjs`, `on-stop.mjs`, `on-session-start.mjs`, `on-tool-use.mjs`

### `plugins/project-journal/lib`
- 파일: `decision-cli.mjs`

### `plugins/project-journal/scripts`
- 파일: `checklist.mjs`, `journal.mjs`, `worklog.mjs`

### `plugins/project-journal/tests`
- 파일: `checklist.test.mjs`, `checklist-kind.test.mjs`, `decisions-inject.test.mjs`, `worklog.test.mjs`, `decisions-installed-layout.test.mjs`, `fake-jev.mjs`

### `plugins/verify-harness/hooks-handlers`
- 파일: `on-pre-write.mjs`, `on-pre-shell-py.mjs`, `on-session-start.mjs`

### `plugins/verify-harness/scripts`
- 파일: `py-guard.mjs`, `policy-targets.mjs`, `compat-scan.mjs`, `hardcode-check.mjs`
- `py-guard.mjs`는 `policy-targets.mjs`에서 패치·셸 변경 경로와 설치 위치를 받아 공통 정책을 적용한다.

### `plugins/verify-harness/tests`
- 파일: `verify-harness.test.mjs`

### `scripts`
- 파일: `push-worktree-cleanup.mjs`, `worktree-safety.mjs`, `hook-bridge.mjs`, `migrate.mjs`, `dotskills-config.mjs`, `install.mjs`, `worktree-common.mjs`, `cli.mjs`, `codex-trust.mjs`, `protect-marker.mjs`, `test-all.mjs`, `privacy-gate.mjs`

### `scripts/lib`
- 파일: `ownership.mjs`, `engine.mjs`, `engine-toolchain.mjs`, `gortex-install.mjs`, `master-prompt-install.mjs`, `context-mode-install.mjs`, `plugin-hooks-install.mjs`, `push-cleanup-install.mjs`, `tier-guard-install.mjs`, `copy-plugins.mjs`, `hook-files.mjs`, `registry.mjs`, `standalone-skill-install.mjs`, `protect-discover.mjs`, `machine.mjs`, `codex-homes.mjs`, `privacy-scan.mjs`, `engine-prebuilt.mjs`, `git-exclude.mjs`, `codex-sync.mjs`, `legacy-decision-hooks.mjs`, `public-manifest.mjs`, `tmp-cleanup.mjs`, `install-map.mjs`, `hostless-env.mjs`, `codex-launch.mjs`, `local-defaults.mjs`, `task-observer-install.mjs`, `humanizer-ko-install.mjs`

### `skills/daily-simplify`
- 파일: `filter.mjs`

### `skills/impeccable/scripts`
- 파일: `impeccable.cmd`

### `tests`
- 파일: `push-worktree-cleanup.test.mjs`, `cli.test.mjs`, `dsmp1-master-prompt-install.test.mjs`, `engine-install.test.mjs`, `engine-toolchain.test.mjs`, `plugin-hooks-install.test.mjs`, `migrate.test.mjs`, `plugin-disable.test.mjs`, `daily-simplify.test.mjs`, `grok-host.test.mjs`, `engine-prev.test.mjs`, `dsinstfix1-tier-engine.test.mjs`, `install-preserved-same-version.test.mjs`, `local-plugin-hooks.test.mjs`, `install-sync.test.mjs`, `privacy-gate.test.mjs`, `dsinst1-tier-engine.test.mjs`, `gortex-install.test.mjs`, `registry.test.mjs`, `impeccable-skill.test.mjs`, `tmpc1-test-all.test.mjs`, `tconc1-test-all.test.mjs`, `dotskills-config.test.mjs`, `codex-sync.test.mjs`, `dsto1-task-observer-install.test.mjs`, `hook-order.test.mjs`, `engine-install-restore.test.mjs`, `protect-discover.test.mjs`, `engine-prebuilt.test.mjs`, `protect-marker.test.mjs`, `fake-cargo.cjs`, `tmpclean-worktree-parity.test.mjs`, `hook-inprocess.test.mjs`, `skill-size.test.mjs`
- 파일: `orchestration-compile-defense.test.mjs`

### `tests/support`
- 파일: `hook-sandbox.mjs`, `fake-codex.mjs`, `count-spawns.cjs`
