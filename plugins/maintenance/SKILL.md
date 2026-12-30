---
name: maintenance
description: Cleans up leftover dotskills temp folders at session start and removes merged worktrees after a push. Load it when the user asks why a temp folder or worktree was removed or kept, or how to protect a project from cleanup.
---

# Maintenance

- **Temp folders**: the SessionStart hook runs `dotskills tmp-clean --auto` in the background. Without the engine it does nothing. Preview with `dotskills tmp-clean --dry-run`.
- **Worktrees**: after a push, merged and clean linked worktrees are removed (`scripts/push-worktree-cleanup.mjs`). Anything that cannot be judged is kept.

These automations cover only part of the leftovers. The end-of-task cleanup rule (what to delete and what never to delete) is in `parallel-orchestration`, section 8.

## Protect a project

| Declaration in the project root | tmp-clean | worktree cleanup |
|---|---|---|
| `.dotskills-protect` (may be empty) | protected | protected |
| `.dotskills.json` `{"protect": true}` | protected | protected |
| `.dotskills.json` `{"tmpclean": {"protected": true}}` | protected | normal checks |
| `.dotskills.json` `{"worktreeCleanup": {"protected": true}}` | normal checks | protected |

A declaration that cannot be read protects from both. Check a folder with `dotskills tmp-clean --check-protect <folder>`.

## Turn it off

- Everything: `dotskills disable maintenance`
- One kind: `tmpClean.enabled` or `worktreeCleanup.enabled` set to `false` in `~/.dotskills/config.json`
- One session: `DOTSKILLS_TMP_CLEAN=0`
