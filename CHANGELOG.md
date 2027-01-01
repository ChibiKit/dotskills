# Changelog

Versions follow [Semantic Versioning](https://semver.org/). Notes for releases before 1.41.0 are on the
[releases page](https://github.com/ChibiKit/dotskills/releases).

## [Unreleased]

### Added
- Edit the `py-guard` exceptions in the browser. The **Guardrails** button of `dotskills hub serve` sets the mode, blocking of Python runs and the allowed paths in `~/.dotskills/py-allow.json`, in all eight languages. Fields it does not know are kept.
- Set `mode` in `py-allow.json` to `off`, `rust-only`, `auto` or `always`. The older `scope` field still works.

### Changed
- `py-guard` no longer blocks writing Python in folders without a `Cargo.toml` above them. Set `mode` to `always` to block it everywhere.

### Fixed
- `py-guard` judges the project of the file being changed instead of the working directory, so a Python app inside a Rust repository is no longer blocked. A relative entry in `allowPaths` now matches from any working directory.

## [2.0.0] - 2027-01-01

**v2.0.0 is backward-compatible with v1.x hooks, skills, and CLI workflows.** Two behaviors of the optional `jev` plugin change on
purpose: a question with no backend available exits with code 0 instead of 3, and secret files such as `.env*` are refused with exit
code 2. See Changed for details.

### Added

**dotskills hub**
- Keep specs, issues, file claims, review evidence and artifacts in one local SQLite database with `dotskills hub`. It uses WAL mode and FTS5, is part of the Rust engine and adds no Cargo dependency. `dotskills hub init` creates `.dotskills/hub.sqlite` in the project.
- Write specs as typed nodes: `Goal`, `Requirement`, `Invariant`, `AcceptanceCheck`, `NonGoal`, `Constraint` and `Decision`. Each revision needs a note and stores a full snapshot.
- Find similar specs and contradicting rules offline with `hub spec propose`. A similar spec returns `SIMILAR_FOUND` and creates nothing unless you pass `--force-new`. A contradiction returns `CONFLICT_DETECTED` and keeps the proposal as a draft. Rules can be written in English, Korean, Japanese, Simplified or Traditional Chinese, Spanish, French or German. Add words for other languages or your own terms with `DOTSKILLS_HUB_FORBID_WORDS` and `DOTSKILLS_HUB_ALLOW_WORDS`, or in `hub.config.json`.
- Refuse to approve a spec while it has an open rule conflict. `hub spec resolve-conflict` closes one with `supersede`, `keep-existing` or `amend`, and needs a note. `amend` rewrites the proposal with `--amended-text` and is refused if the new text still contradicts the rule. A replaced rule names what replaced it in `supersededBy`.
- Claim files for an issue with `hub claim`. A request gets all of its paths or none. An `--owns` path that overlaps one owned for another issue is refused with `claim_conflict`.
- Require evidence to finish an issue. `R2Pass` needs a passing `R2Pass` stamp with a commit, a test command and a reviewer that is not the named author. `Done` needs that stamp or a passing `DoneProof` stamp.
- Record a failure as a permanent rule with `hub issue add-constraint`. Immutable nodes cannot be edited or deleted.
- Reject dependency cycles between issues.
- Give an agent its current task with `hub brief`. The token budget is the context window multiplied by a ratio, 2% by default, or the number in `--budget-tokens`. The goal, owned paths, constraints, invariants and latest checkpoint are never dropped. If they exceed the budget, the brief says `truncated: true`. With `--strict-budget`, the command fails instead.
- Detect outdated instructions. Pass the `brief_hash` of a brief to `hub issue move` or `hub stamp` with `--brief-hash`, and the command fails with `STALE_BRIEF` if the task has changed since.
- Restore the brief in Claude Code at session start and after context compaction, ahead of the journal. Projects without a hub database start no extra process for it.
- Save a checkpoint in `events` with `dotskills hub checkpoint <issue-id> --auto` or automatically at `PreCompact`. After compaction, the brief restores the latest checkpoint and reminds the agent to record decisions made in chat.
- Import a Linear export file with `hub import-linear`. Projects are matched by Linear ID, so two projects with the same name stay separate. Repeated imports update what changed in the export and skip the rest. With `--verify`, any difference from the export cancels the whole import.
- Open the hub in a browser with `hub serve`. It has a spec editor, a board with live activity and an artifact gallery, and the page loads nothing from outside your machine. If the default port is in use, it opens a free one and prints the address.
- Change the default port, limits, thresholds and hook timeouts with environment variables. `hub.config.json` next to the database also works for all but the hook limits.
- Protect the local server. It listens on `127.0.0.1` only and checks the `Host` header of every request. Each change needs a token that is new on every start, and a foreign `Origin` or `Referer` is refused. Request bodies are limited to 2 MiB, or 20 MiB for an artifact upload.
- Serve HTML and SVG artifacts with a sandboxing Content Security Policy, so their scripts cannot reach the hub.

**jev**
- Use the optional `jev` plugin without a TypeSafe or OpenAI key. It picks the first backend available: TypeSafe Jev, OpenAI Decisions, a small model from Anthropic, Gemini, xAI or an OpenAI-compatible server, then an installed Claude, Codex, Gemini, OpenCode or Grok CLI that you are logged in to.
- Return a degraded result when no backend can answer, instead of inventing one. `tier` still marks work as `critical` when its paths or keywords match the built-in rules.
- Report where each confidence value comes from in `confidence_source`. A model's own estimate can raise a tier or a safety decision but never lower one.
- Run a judging CLI once, in an empty temporary folder, without your API keys and with its tools and MCP servers restricted. The Gemini and OpenCode adapters were checked against the source of those CLIs, not with real calls.
- Turn off every dotskills hook, in both JavaScript and Rust, with `DOTSKILLS_SKIP_HOOKS=1`. `jev` sets it for the CLIs it starts, so a judgment cannot trigger another one.
- Use only the selected backend, with no fallback, with `--strict`. Set `JEV_NO_CLI_FALLBACK=1` to keep `jev` from starting a CLI.
- Cache answers from the other API providers and the CLIs for one day, up to 200 entries. Only the answer fields are stored, not the text you submitted. `--no-cache` turns this off.

### Changed
- Refuse to send secret files. `jev` exits with code 2 for names such as `.env*`, `*.pem`, `*.key` and `credentials*`, also when a link points to one. Values that look like keys or tokens in other files are masked, with a warning.
- Exit with code 0, `"ok": false` and `"degraded": true` when `jev` has no backend for a question. This was exit code 3, which questions now return only with `--strict` or `JEV_BACKEND`. Scripts should check `ok`, not only the exit code.
- Limit each call to the other API providers to 30 seconds and all CLI attempts together to 60 seconds by default. On a timeout, the CLI and its child processes are stopped. A failed session cleanup is reported as `cleanupWarning`.

### Fixed
- `gortex-env.mjs` now recognizes a linked Git worktree as tracked when Gortex tracks its main repository.

Without an API key, `jev` can now send the text you submit to the provider of a CLI you are logged in to. An error from TypeSafe or OpenAI Decisions is still reported as an error. The one exception is unchanged: when TypeSafe credits run out, OpenAI Decisions answers if its key is set.

Run `dotskills install` after updating. The hub needs the Rust engine.

## [1.46.1] - 2027-01-01

### Fixed
- The native CLI now forwards `guide`, `test-affected`, `eval-gate`, `hook-mode` and `--help` to the script handlers.
- Regression tests enforce strict fail-closed behavior. If any file loads a module by a computed name, `test-affected` selects the full test suite.

### Documentation
- The READMEs in eight languages, two SVG diagrams and the Wiki now use one comparison throughout: without dotskills versus with dotskills. Field measurements appear alongside the results.

## [1.46.0] - 2027-01-01

### Added
- List the tests a change can reach in Rust, JavaScript, TypeScript and Python code with `dotskills test-affected`. It prints the commands and never runs them. `--explain` shows the dependency trail to each test.
- Select every test when the result would be uncertain: shared configuration changed, the dependency graph cannot be read, a module is loaded by a computed name, or no known test covers a changed file. Revisions that cannot be compared also select every test.
- Describe a project on one card, `GUIDE.md`, of at most 3 KB. `dotskills guide init` creates it. `dotskills guide check` verifies its size, its five sections and that it holds no private data.
- Point to the card from search results with `dotskills map query <keywords> --with-guide`.
- Run only the hook, skill, guide and CLI suites that a pull request needs with `dotskills eval-gate`. A suite that passes no test counts as a failure. `docs/guide.md` has a CI template.
- Add guidance to `master-prompt` for testing the `Clock`, `Fs`, `Store` and `Http` boundaries with in-memory adapters, keeping contract tests against the real ones, and shrinking and replaying failures with `--replay`.

### Changed
- Test the `context-mode` and `project-journal` hooks directly, because these hooks hide their own errors.

### Fixed
- Detect home folders written as Git Bash, Cygwin or WSL paths in the privacy scan.

Run `dotskills install` after updating.

## [1.45.0] - 2027-01-01

### Added
- Search a local FTS5 index of module intent and symbols with `dotskills map index` and `dotskills map query <keywords>`. Later index runs update only what changed.
- Check module maps in nested folders with `dotskills map check --recursive`. `--strict` and `--root` are also accepted.
- Give decisions and corrections a grade and a scope with `dm add --grade --scope` and `dm grade`.
- Opt in to the Rust decision hook with `dotskills hook-mode rust`. `dotskills hook-mode js` restores the original registrations in one command. The default stays `js`.
- Hold the Claude Code, Codex, Antigravity, OpenCode and Grok hooks to one shared golden contract, for both the JavaScript and Rust versions.
- Keep the Rust hook state in a WAL-mode `runtime.db`, so reads do not wait for a writer.
- Add `dotskills --version`.
- Add four gates for choosing AI and ML models: availability, commercial license, hardware and unit cost, and language and domain fit. Sources are checked on the day of the work, and models already in use are checked once a day.

### Changed
- Split `decision-memory` into two tiers. Session start lists records by ID with one-line summaries within 2 KB. Before a tool runs, only records whose scope matches are used. Critical, security, destructive and repeated corrections stop the call once per session, and other records are added as context.
- Write each host settings file at most once per install, atomically. A file changed by another program in the meantime is edited again on its new content, and an unreadable file is left alone.
- Load each `dotskills` command only when it is used.
- Keep one shared copy of `impeccable` and link it into each host. Installing and uninstalling never write or delete through a link.
- Split the `jev` scripts into small modules and call sibling plugins in the same process.
- Make `split.py` in `modular-build` optional. It needs Python 3.9 or later.
- Link the engine integration tests as six crates instead of one per file, and split the remaining source files that were over 800 lines.

### Fixed
- Replace a running Windows engine binary atomically, so an install no longer fails on a locked file.

Run `dotskills install` after updating.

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
