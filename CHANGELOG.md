# Changelog

Versions follow [Semantic Versioning](https://semver.org/). Notes for releases before 1.41.0 are on the
[releases page](https://github.com/ChibiKit/dotskills/releases).

## [2.0.2] - 2027-01-02

**v2.0.2 is a bug-fix release for v2.0.1. It keeps your own text in instruction files, and keeps everyone's edits when several people or agents use the hub at once.** Commands and the hub `schema_version` stay the same. See Compatibility.

It resolves the 73 observations recorded in a full re-check of v2.0.1. Some of them describe the same problem, so the list below is shorter.

### Added
- Show the usage of `dotskills instructions` and `dotskills doctor` with `--help` or `-h`. Both used to end with a usage error.
- Accept an `Idempotency-Key` when you add a block, revise a spec or upload an artifact, as well as when you create an issue or a spec.
- Send `baseNodes`, the `updatedAt` of each block you read, together with `baseVersion` when you revise or approve a spec or delete a block. The request is refused if a block has changed since. Callers that send no base work as before.
- Send `baseVersion` with `PUT /api/guardrails`, using the `version` from `GET`. If the settings have changed since, the save is refused with `409` and `settings_changed`. Callers that leave it out work as before.

### Changed
- Require Node.js 22.16 or later in the 22.x line, or 24 or later, in `package.json`. The README already said so, but the package accepted versions whose SQLite cannot store decisions.
- Keep a hand-written section from an older setup when it contains any line that dotskills did not ship. `install` used to replace it because of its heading alone. `doctor --instructions` lists such sections as `legacy-section`, so you can choose what to remove.
- Keep the answers to `Idempotency-Key` in the hub database for 7 days instead of the latest 256 in memory.

### Fixed

**Instruction files**
- Leave a file unchanged when any block marker in it is damaged, also when you uninstall. A dotskills block inside a damaged outer block could be removed together with your text.
- Treat markers and headings in indented code as text. Accept markers with tabs or repeated spaces, and outer blocks with any name, such as `team:rules`.
- Recognize headings underlined with `===` or `---`, so a cleanup stops before your next section.
- Stop suggesting the removal of a whole section because only its heading names a retired tool, and stop reading commands inside fenced code as instructions.
- Report a damaged shared file for every host that reads it.
- Plan a file that two hosts share only once. Applying such a plan could fail with `PLAN_STALE`.
- Count only the files a host really reads toward its size limit, and show a section that several findings remove only once.
- Read the Grok CLI setting `compat.claude.agents` in every TOML form, including inline tables and quoted keys.

**Editing specs and issues in the hub**
- Save your text to the spec you typed it in. Opening another spec while `Save my text` was running could write the remaining fields to that other spec.
- Send only the fields you edited, so saving no longer restores old values in the others.
- Check what you were looking at before a spec is revised or approved or a block is deleted, and show newer text first.
- Notice a draft block that was edited without a version, so a later save no longer replaces it silently.
- Keep a draft discarded when you choose `Load latest`. It came back when the spec was opened again.
- Keep line breaks in verification commands when you edit another field of an issue.
- Lock a form while it is being saved, and open one dialog on a double click.
- Create an item only once when a request is repeated after a server restart, or through another server that uses the same database.

**Finding similar specs**
- Find short titles and compounds in Korean, Japanese and Chinese, such as `お知らせ` and `摘要`, whichever spec was added first.
- Treat composed and decomposed Unicode forms of the same text as equal.
- Stop rating different titles made only of symbols as 100% similar.

**Hub layout and language**
- Wrap tabs and option buttons on narrow screens. Some were cut off in Spanish, French and German.
- Translate only the revision notes that the hub wrote itself. Notes written by people stay as they are.

**Linear import**
- Keep local edits when an export only writes the same ID or time differently, or changes nothing but `updatedAt`.
- Keep local edits, including a changed assignee, when one export has no assignee column.

**Claims and session briefs**
- Read `{a,b}` and `[a-z]` exactly in `--owns`, so a claim no longer covers other files.
- Treat a name with a dot as a folder when the repository has such a folder, so overlapping claims are refused.
- Use fractional budget ratios as written in the session hook, so it agrees with the command line.
- Keep active claims when a long brief is shortened, and never cut an emoji in half.

**Guardrails**
- Keep changes made in another window. If the settings changed after you opened them, the page combines both edits and asks you to check them before you save again.
- Return the settings that your own request saved, also when two hubs save at the same time.
- Keep a path that is too long, and say why it or a list of more than 200 paths cannot be saved. Long paths used to be cut without a message.
- Refuse settings sent as a JSON array without field names.
- Judge a command by the folder the tool runs it in, so a Python project in a subfolder is no longer blocked.
- Stop treating Python commands in search terms, commit messages and printed examples as commands to run.

**Command line and hooks**
- Allow one-line code that prints only the names, number or length of environment variables. The check that protects secret values refused some of these commands.
- Return from `jev` as soon as the judging CLI has ended after a time limit. It could wait about 3 more seconds and skip the cleanup of the CLI session.
- List files in the same order in the Node.js and Rust versions of `dotskills map check`, also in a folder without Git.
- Skip a `.git` entry without a `HEAD`, such as an empty folder, and look for the repository further up. The Node.js and Rust hooks now agree on which project a folder belongs to.
- List the missing commands in the main help, and show options that cannot be combined as alternatives.

**Documentation**
- Correct the README in all eight languages:
  - Which commands need the Rust engine.
  - How to get the hash for a selected cleanup.
  - Which hub commands do not print JSON.
  - When `brief_hash` changes.
  - What the hooks check in a project without a hub.
- Explain that a full hub backup needs both the database and the `.dotskills/hub-artifacts/` folder.
- Correct the v2.0.1 note on Linear projects with conflicting names. The import is refused only for names read from issues when the project is missing from the project list.

**Tests**
- Remove links correctly on Linux, and delete the temporary home of the installation tests.
- Delete the remaining temporary files, keep browser paths short, and make tests that depend on timing reliable on a busy computer.

### Compatibility
- v2.0.2 opens a v2.0.1 `hub.sqlite` without a schema upgrade. `schema_version` stays 2.
- The first start adds one table for repeated requests. v2.0.1 ignores it, so you can go back.
- v2.0.0 still cannot open a database that v2.0.1 or later has opened.
- Saving guardrails creates an empty `py-allow.json.lock` beside the settings file. It stays there on purpose.

Run `dotskills install` after updating. The hub needs the Rust engine.

## [2.0.1] - 2027-01-02

**v2.0.1 keeps the v2.0.0 commands. The hub database is upgraded one way: once v2.0.1 has opened `hub.sqlite`, v2.0.0 refuses it.** See Compatibility.

### Added

**Instruction files**
- Audit the top-level instruction files of Claude Code, Codex CLI, Antigravity, OpenCode and Grok CLI on one screen with `dotskills doctor --instructions`. It writes nothing, shows home folders as `~` and never prints the text or headings of your files. `--json` prints the full report. It exits with code 1 when a marker is damaged.
- Preview a cleanup with `dotskills instructions`. Nothing changes until you pass `--apply --only <IDs> --plan <hash>`. The hash pins the files, their real paths and their contents, so a plan that has gone stale writes nothing. Sections you wrote yourself are included only when you name their IDs.
- Back up each file and verify the backup by SHA-256 before writing. Text you did not select stays byte for byte the same. Undo an apply with `dotskills instructions --restore <ID>`, which keeps any file you edited afterwards (`preserved-modified`).

**dotskills hub**
- Use the web page in English, Korean, Japanese, Simplified Chinese, Traditional Chinese, Spanish, French or German. It follows the browser language, and a menu in the top bar remembers your choice. Switching keeps half-typed forms and open panels.
- Find similar specs written in Korean, Japanese or Chinese, including compounds and text without spaces, with an FTS5 `trigram` index beside the word index.
- Name the issue of `hub brief` and `hub checkpoint` with `--issue` as well as by position.
- Protect edits made through the local API from overwriting each other. All of this is optional for existing callers:
  - Send `baseVersion` with an edit to a spec or one of its nodes. If the spec has changed since, the edit is refused with `409`, `STALE_BRIEF` and the `currentVersion`. A node edit that sends it raises the spec version even in a draft, so the second of two overlapping edits is caught.
  - Read `briefHash` from `GET /api/issues/{id}` and send it back with the `PATCH`. If the task of the issue has changed since, the edit is refused with `STALE_BRIEF`.
  - Send an `Idempotency-Key` when you create an issue or a spec. Repeating the request returns the first answer and creates nothing new, and using the key for a different request is refused. The server keeps the latest 256 keys in memory until it stops.
  - Read the upload limit from `artifactLimit` in `GET /api/health`. It is the size of the whole request in bytes, including the Base64 text.

**Guardrails**
- Edit the exceptions of `py-guard`, the Python hook of `verify-harness`, in the browser. The **Guardrails** button of `dotskills hub serve` sets the mode, whether running Python is blocked too, and the allowed paths, in all eight languages. A save applies to the next tool call.
- Read and change the same settings with `GET` and `PUT /api/guardrails`. `~/.dotskills/py-allow.json` stays the only place they are stored. It is replaced in one step, fields the page does not know are kept, and a file that is not valid JSON is reported instead of overwritten. `PUT` needs the token of the page like every other change, and the hook refuses agent commands that call it with a tool such as `curl`.
- Choose where `py-guard` applies with `mode` in `py-allow.json`. The older `scope` field still works.
  - `off`: never block Python.
  - `rust-only`: block only inside Rust projects.
  - `auto` (default): the same as `rust-only`. If `blockPythonExec` is on, running Python is also blocked in folders without a project file.
  - `always`: block everywhere, including Python projects.

**gortex**
- Keep `gortex` from registering new repositories at session start with a setting on disk: `0`, `off` or `false` in `~/.dotskills/gortex-auto-track`, or `"autoTrack": false` in `~/.dotskills/gortex-config.json`. `DOTSKILLS_GORTEX_AUTO_TRACK=0` still works, but a session that inherited an older environment did not see it. Repositories that are already registered stay registered.

### Changed
- Upgrade the hub database from `schema_version` 1 to 2 in one transaction the first time it is opened, keeping your data.
- `jev` checks every answer against its question. A missing answer, or one with the wrong type, choice or score, is no longer reported as a success. An option without its value, such as a bare `--timeout-ms`, is refused instead of ignored.
- `hub import-linear` refuses an assignee without a readable name, an invalid date, and conflicting names inferred from issues for a project ID missing from the official project list. Nothing from that file is saved.
- Allow writing Python in folders without a project file above them. `py-guard` used to block it everywhere outside Python projects. Set `mode` to `always` to block it everywhere.

### Security
- Refuse shell commands that would print environment variable values in plain text, before they run, in all five hosts: Claude Code, Codex CLI, Antigravity, OpenCode and Grok CLI. The `PreToolUse` hook of `decision-memory` does this, with the same rules in JavaScript and in the Rust engine, so API keys and tokens stay out of the agent's context.
  - It covers the whole list, as with `env`, `printenv`, `Get-ChildItem Env:` or `[Environment]::GetEnvironmentVariables()`, also when a filter such as `grep -i token` would leave secrets in it or the list goes to a file.
  - It covers a single variable with a secret name, such as one ending in `API_KEY`, `TOKEN` or `PASSWORD` or containing `SECRET`, when a command such as `echo`, `printf`, `Write-Output` or `printenv` would show it.
  - It reads one-line code given to `node`, `bun` or `deno` with `-e`, `--eval`, `-p` or `--print`, to `deno eval`, and to `python` or `py` with `-c`.
  - Checks that show only names, counts or whether a variable is set still run, as do `env NAME=value command` and passing a secret to another command. The refusal suggests such checks.
  - It is always on and has no switch of its own. `DOTSKILLS_SKIP_HOOKS=1` turns it off together with every other hook. It catches accidents and is not a sandbox: `set`, `export -p`, script files, code on standard input and other languages are not checked.

### Fixed

**Instruction files**
- Refuse to edit an instruction file with a missing `END` marker or a stray, crossed or duplicated marker, instead of risking the removal of your own text. `install` refuses such a file too, and `uninstall` refuses when a dotskills marker is affected.
- Preserve the BOM, CRLF line endings and fenced code blocks of instruction files. A heading or marker inside a code block is treated as text.
- Remove a hand-written section only when its heading matches exactly, and stop at the next heading.
- Back up instruction files before `install` changes them, skip per-account copies, and write a file that two hosts share through a link only once.

**Linear import**
- Compare the assignee and creation time with `--verify`, and cancel the whole import if they differ.
- Keep an assignee you changed in the hub until the assignee in the export changes too.
- Read numeric and text IDs the same way, so projects with the same name stay separate and parent links are kept.
- Apply edited comments, corrected creation times and cleared project descriptions on a repeated import. Importing many comments again no longer slows down quadratically.

**Hub commands, briefs and rules**
- Use the issue given with `--issue`. `hub brief` and `hub checkpoint` ignored it and could act on another issue. An ID given twice is refused.
- Keep commas inside braces, as in `src/{a,b}.rs`, when reading `--owns` and `--reads`.
- Bring back the note of a manual checkpoint in the brief.
- Report a minimum budget that works when you retry with it, and calculate budget ratios exactly. One out-of-range number in `hub.config.json` no longer discards the other settings.
- Read the status and claims of an issue list from the same moment.
- Read negated bans such as "not forbidden" as permission in all eight languages, and compare whole Korean words, so rules about different things no longer conflict.
- Find an identical proposal even when it has no keywords, and keep punctuation in your own rule words.

**Hooks**
- Keep the goal and the checkpoint when a long hub brief is shortened to fit the host's limit, and constraints as far as they fit. The shortened brief says what is missing and how to read all of it.
- Read hook input correctly when a Korean, Japanese or Chinese character is split between two chunks. Checkpoints and context could be lost without an error.
- Find the hub of the repository from a nested package, accept briefs with CRLF line endings, and stop reporting pending work as saved when it could not be written.
- Recognize linked worktrees, separate Git directories and more YAML notations in the `gortex` plugin, and register only real repositories.

**jev**
- Stop leaving orphaned `node.exe` processes on Windows when a judging CLI times out or `jev` is ended. A small separate process ends the CLI and its children, so `jev` can return without waiting for the cleanup. It retries only while the CLI is still running, so it never ends another program that reuses the process ID. Each `taskkill` is limited to 15 seconds and all retries together to 30 seconds.
- Write long JSON answers to a pipe in full before exiting.
- Keep the verdict of `tier` and `review-tier` when the target model cannot be found, and fall back when the model list is empty.
- Run the `jev`, `decision-memory` and hook tests the same way on Windows and Linux, with a time limit on every `jev` call.

**Guardrails and project map**
- Judge Python files by the project they belong to, not by the working directory. `py-guard` walks up from the file and uses the nearest project file, so a Python app with its own `pyproject.toml`, `requirements.txt`, `uv.lock` or `.venv` inside a Rust repository is no longer blocked. A folder that has both a `Cargo.toml` and a Python project file counts as Rust.
- Match a relative entry in `allowPaths` from any working directory, and read Git Bash paths such as `/c/repo` correctly on Windows.
- Build the index of `dotskills map` in file name order, so the same project gives the same order on every file system.

**Hub web page**
- Keep other people's changes. `Load latest` only loads, and editing one field of an issue no longer restores old values in the others.
- Require a click to settle a rule conflict. Pressing Enter in the reason field no longer replaces the rule.
- Show a review recorded for a failed stage as failed on the board.
- Work with many tabs open. Tabs share one live connection, recover after a dropped connection or a server restart, and no longer skip events.
- Keep what you are typing during live updates, and stop a double click or a failed refresh from creating the same item twice.
- Keep keyboard focus inside the full-screen panel, fix `Skip to content` and narrow layouts, and let you turn off one-letter shortcuts.
- Show large numbers in JSON previews exactly as written, reopen a preview that failed, and give the upload limit before sending.

**Hub server and artifacts**
- Store the artifacts of each database separately, so two databases in one folder cannot overwrite each other's files. A file that does not match its recorded size and SHA-256 is not served, and a file the database did not record is kept instead of replaced. Artifacts saved by v2.0.0 stay readable.
- Refuse an oversized file before reading it into memory.
- Apply the header limit consistently, send no body for `HEAD`, name the allowed methods in `405` answers, and shut down without waiting for a stalled download.
- Deliver events with a custom `--kind` to the web page, including kinds named `error`, `open` or `message`, which the browser took for changes of the connection.
- Refuse a passing verdict on an `R1Fail` or `R2Fail` stamp.

### Compatibility
- A v2.0.0 engine fails closed on an upgraded `hub.sqlite` with `unsupported hub schema_version` and does not upgrade or downgrade it. To be able to go back, copy `.dotskills/hub.sqlite*` while nothing is using the hub, before you run v2.0.1.
- If v2.0.0 merged projects with numeric IDs, importing the file again creates separate specs and sets the affected issues to the values in the export. The old merged spec stays. Parent links that v2.0.0 missed are not repaired if the export is unchanged, and `--verify` reports them.
- The messages of `doctor --instructions` and `instructions` are in Korean, like other command output.

Run `dotskills install` after updating. The hub needs the Rust engine.

## [2.0.0] - 2027-01-01

**v2.0.0 is backward-compatible with v1.x hooks, skills, and CLI workflows.** Two behaviors of the optional `jev` plugin change on
purpose: a question with no backend available exits with code 0 instead of 3, and secret files such as `.env*` are refused with exit
code 2. See Changed for details.

### Added

**dotskills hub**
- Keep specs, issues, file claims, review evidence and artifact metadata in SQLite with `dotskills hub`. The hub stores artifact files on disk in `.dotskills/hub-artifacts/`. It uses WAL mode and FTS5, is part of the Rust engine and adds no Cargo dependency. `dotskills hub init` creates `.dotskills/hub.sqlite` in the project.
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
