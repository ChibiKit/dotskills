# Changelog

Versions follow [Semantic Versioning](https://semver.org/). Notes for releases before 1.41.0 are on the
[releases page](https://github.com/ChibiKit/dotskills/releases).

## 1.44.8

### Changed
- Run hook handlers in one process. In a local measurement, Claude Code session start went from 6 Node processes to 1 and from about 420 ms to 116 ms.
- Register one SessionStart entry for Claude Code and Codex instead of one per plugin.
- Keep the context database within 20 MiB by dropping the least recently used runs. Existing databases are migrated in place. A single result larger than the limit is left unchanged instead of being stored. Set `DOTSKILLS_CONTEXT_MAX_DB_BYTES` to change the limit.
- Delete session state that was not used for 7 days. Active sessions are kept. Set `DOTSKILLS_STATE_TTL_DAYS` to change the period.
- Cache decision conflict checks until the checklist or a recorded decision changes.
- Split six large `SKILL.md` files into short indexes with reference files, from about 103 KB to 9 KB in total.

### Fixed
- Trust the Codex context hook during install, and register it when an older plugin copy is still cached.
- Run the engine hook from paths that contain spaces.

Run `dotskills install` after updating to apply the new hook layout.

## 1.44.7

### Changed
- Keep project rules and decisions in the root journal with author attribution. Coordinators check for private memory copies and archive older records without losing their contents.
- Require coordinators and workers to read and reconcile the journal and module map. Coordinators also compare map entries with the code and design intent every 4–6 hours.

## 1.44.6

### Changed
- Detect pre-integration starvation when reviewed branches pile up and start merges, conflict resolution, or static checks that do not compete for resources.

## 1.44.5

### Changed
- Added compile-time defense guidance to the global principles and `master-prompt`, including Rust and TypeScript patterns and proportional use at high-impact boundaries.
- Added compile-time defense monitoring and periodic optimization to `parallel-orchestration`, with narrow asynchronous follow-ups that do not block urgent merges.

## 1.44.4

### Changed
- Added Zero-Accumulation Post-Task Cleanup to the parallel-orchestration skill. Worker briefs now say what to delete and keep when a task ends. Leftovers are removed as soon as work is merged or closed. Active worktrees, user data, source assets, canonical anchors and the two newest releases are never deleted.

## 1.44.3

### Fixed
- CHI-116 prevents agents from creating Python project markers while the Python guard is active. Existing markers remain editable. The guard also protects Cargo.toml from removal or relocation.
- Shared write hooks protect installed hook files, policy settings and exceptions. Shell checks cover literal redirects, copies, moves, renames and overrides of hook configuration directories. Dynamic shell expressions still require operating-system controls.

## 1.44.2

### Fixed
- CHI-112 checks the native toolchain before building the engine on Windows (MSVC), macOS and Linux. Git's link.exe does not count as an MSVC linker.
- Interactive Windows installs can offer to install Visual Studio 2022 C++ Build Tools and the Windows SDK with winget. Unattended installs and recognized linker failures print recovery steps in Korean and English.

### Changed
- Added Continuous Rolling QA to the global principles and parallel-orchestration skill. Run independent checks while waiting for N+1, switch to the integrated build immediately, and carry over only unfinished checks and regression tests. Unaffected passes remain valid.

## 1.44.1

### Fixed
- CHI-107 checks added lines in Codex `apply_patch` requests and registers the Antigravity write and edit tools.
- CHI-108 applies the existing write policies to additional path, replacement, batch edit and patch fields across Claude Code, Codex, Antigravity, OpenCode and Grok CLI. OpenCode now registers the verification hook when `opencode.json` exists.
- The shell hook checks simple literal writes with redirection, heredocs, `tee`, `Set-Content` and `Out-File`. It does not evaluate shell expressions or interpret arbitrary scripts.
- The decision hook recognizes additional Antigravity and Grok tool names. The module map and project journal handlers process multiple patch targets.

Run `dotskills install` again to update the hook registrations, then restart your agent.

## 1.44.0

### Added
- Optional `impeccable` brings the [impeccable](https://github.com/pbakaus/impeccable) design skill (Apache-2.0) to all five hosts. Its hooks, live mode and remote debugging steps are removed, and its engine is checked against a pinned SHA-256 before every run. If a host already has the skill, `install` keeps it on and updates it in every host. Your previous version of each changed file is saved in `state/disabled/`.
- `impeccable` includes a guide to well-known companies' design systems, based on the [awesome-design-md](https://github.com/VoltAgent/awesome-design-md) catalog (MIT). No catalog files are bundled, because some of them do not allow redistribution.

### Fixed
- Skills copied on macOS and Linux keep the executable bit of their scripts.

## 1.43.1

### Changed
- The five hosts share three additional principles adapted from [Ponytail 5](https://github.com/DietrichGebert/ponytail). They cover minimal changes, checks for nontrivial logic and explicit trade-offs. No new skills or hooks are installed.

### Fixed
- `daily-simplify` reports removed `MODULE_MAP.md` paths as documentation changes. It checks local module references against HEAD and groups repeated statements by language and operands.
- Test discovery now ignores Git line and column numbers and skips invalid or oversized glob patterns without stopping the scan.

## 1.43.0

### Added
- Optional `visual-briefing` compares verified changes on one page across all five hosts.
- Optional `daily-simplify` filters Git changes and local CI and benchmark logs before model invocation. The read-only schedule template never runs automatically on install.
- `verify-harness` includes adversarial self-checks and on-demand product, design and security boundary templates. OpenCode now receives the skill without hooks.

## 1.42.0

### Added
- `jev tier` returns a reasoning effort for Claude as well as a model. Opus and Sonnet start at medium, and Opus goes to high or xhigh only when a failed task is retried.
- `blind-audit`: `convergence.maxRounds` (default 2) limits how many review rounds can end with critical or high findings still open. The next security-audit worker is then blocked until a recorded decision overrides it. The count restarts after a round with none.
- `parallel-orchestration`: guidance for worker briefs (goal, verification, boundaries), review depth by risk, one-line instructions for visual work, and choosing model and effort separately.
- `dm show <number>...` looks up decisions and corrections by number and prints their status.

### Changed
- The principles block that `install` writes to global instruction files now covers delegation and review limits, and asks for stale rules to be removed before new ones are added. The security, no-guessing and memory blocks are unchanged.
- `master-prompt` stops when the agreed checks pass instead of looping until everything is "perfect".
- The `blind-audit`, `jev` and `project-journal` skills now match what the code does, and repeated procedure text was removed.

### Fixed
- `jev` tier guard: Claude workers were checked against the Codex effort, so a correct Claude effort could be blocked. They are now checked against the Claude effort.
- `jev` tier guard: model names with a context suffix, such as `opus[1m]`, are no longer rejected as a different model.
- `jev` tier guard: `worker-start --retry-of` without `--effort` is blocked when the new tier sets one. It used to keep the previous session's effort silently.
- `blind-audit`: the round limit also applies when only the text of `--spec-file` says the task is a review, or when that text cannot be read before the command runs (`--spec-file -`).
- `blind-audit`: `override --dm` and `review-handoff --owner-override` accept only active decisions or corrections that exist in decision memory. Any text used to be accepted.

### Upgrade note
- Projects with an active `.dotskills/audit-profile.json` get the two-round limit on upgrade. Set `convergence.maxRounds` to choose another value.
- Existing `blind-audit` overrides whose `dm` value is not a real decision number stop working. Overrides now need the `decision-memory` plugin.

## 1.41.0

### Added
- Grok CLI is now the fifth supported host, alongside Claude Code, Codex, Antigravity and OpenCode. `install`, `doctor` and `uninstall` cover its skills (`~/.grok/skills`) and hooks (`~/.grok/hooks/dotskills.json`). `~/.grok/config.toml` is never read or written.

### Fixed
- `decision-memory` Stop hook: decisions quoted in mail between agents no longer ask you to record a decision. Decisions and corrections the owner writes are still caught.
