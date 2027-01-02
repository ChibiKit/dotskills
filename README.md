<div align="center">

# dotskills

**Portable skills, hooks and local memory for coding agents.**<br/>
One install, five hosts, no required configuration.

[![Release](https://img.shields.io/github/v/release/ChibiKit/dotskills?color=4f5d75)](https://github.com/ChibiKit/dotskills/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-4f5d75)](LICENSE)
[![Node.js 22.16+ or 24+](https://img.shields.io/badge/node-22.16%2B%20%7C%2024%2B-4f5d75)](https://nodejs.org)
[![Hosts: 5](https://img.shields.io/badge/hosts-5-ef8354)](#supported-hosts)
[![Docs: Wiki](https://img.shields.io/badge/docs-wiki-ef8354)](https://github.com/ChibiKit/dotskills/wiki)

English | [한국어](docs/i18n/README.ko.md) | [日本語](docs/i18n/README.ja.md) | [简体中文](docs/i18n/README.zh-CN.md) | [繁體中文](docs/i18n/README.zh-TW.md) | [Español](docs/i18n/README.es.md) | [Français](docs/i18n/README.fr.md) | [Deutsch](docs/i18n/README.de.md)

[Quick Start](#quick-start) · [Supported Hosts](#supported-hosts) · [Key Features](#key-features) · [Architecture](#architecture) · [Wiki](https://github.com/ChibiKit/dotskills/wiki)

</div>

![The installer sets up Claude Code, Codex CLI, Antigravity, OpenCode and Grok CLI. All five call shared Node.js hook handlers. They use a Rust engine with context.db, the module map index and runtime.db, the two-tier decision memory, and GUIDE.md and JOURNAL.md in your project.](docs/diagrams/architecture.svg)

## Why dotskills

Coding agents forget decisions, fill their context with logs and leave worktrees
behind. If you use more than one agent, you also configure each of them by hand.
dotskills handles this once, on your machine, for every agent it finds.

| Task | Without dotskills | With dotskills |
|---|---|---|
| Read a long test or build log | The log takes up context, up to the host's own limit | `context-mode` gives the agent the errors and a short summary. The full text stays searchable with SQLite FTS5, for 48 hours by default |
| Follow past decisions | Search old chats or notes | `decision-memory` works in two steps: one-line summaries at session start, then only the records that match a tool call. Critical ones stop the call once per session |
| Change a decision | The old one keeps coming back | `--replaces` retires it, and `dm.mjs check` lists open checklist items that still cite it |
| Find the file to open | Read the whole module map | `map query --with-guide` returns up to three files. In this repository that is 97.9% less to read |
| Learn what a project is for | Piece it together from the README and the code | One `GUIDE.md` card of at most 3 KB: purpose, entry points, checks, invariants and common mistakes |
| Choose tests after a change | Run everything, or guess | `test-affected` lists the tests the change can reach. When it is not sure, it selects every test |
| Check a commit to dotskills itself | Run the hook, skill, guide and CLI suites every time | `eval-gate` runs them only if the commit touches them |
| Choose an AI model | Rely on what the agent remembers | The optional `master-prompt` asks for four checks on the same day: availability, commercial license, hardware and unit cost, and language and domain fit |
| Start a new Claude Code session | Explain again what was tried | A hook restores the project's `JOURNAL.md`, if it has one |
| Clean up after a push | Remove merged worktrees by hand | Merged, clean worktrees are removed. Uncertain ones are kept |
| Set up several agents | Edit each host's hook settings | One `install` covers every host it finds, up to five. Each settings file is replaced in one step, and `uninstall` reverses it |

The measured comparison is under [Benchmarks](#without-dotskills-vs-with-dotskills).

The core has no telemetry, and core plugins do not send your data anywhere. Skills work with prompts in any
language, and you can [choose the language of the replies](#reply-language). Command output is in English by default and
in Korean with `DOTSKILLS_LANG=ko` or a Korean system locale. Most skill text is still in Korean.

## Supported Hosts

The installer detects which hosts you have and skips the rest.

| Feature | Claude Code | Codex CLI | Antigravity | OpenCode ¹ | Grok CLI |
|---|:---:|:---:|:---:|:---:|:---:|
| `context-mode` | Replaces output | Adds a summary ² | Replaces output | Replaces output | Replaces output |
| `decision-memory` | ✅ | ✅ | ✅ | ✅ | ✅ ³ |
| `verify-harness` | ✅ | ✅ | ✅ | ✅ | ✅ ³ |
| `blind-audit` | ✅ | ✅ | ✅ | — | ✅ ³ |
| `maintenance`: worktrees after a push | ✅ | ✅ | ✅ | ✅ | ✅ ³ |
| `maintenance`: old temporary folders | ✅ | ✅ ⁴ | — | — | — |
| `project-journal`, `modular-build` | ✅ | — | — | — | — |
| Optional on-demand skills ⁵ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Optional `parallel-orchestration` | ✅ | ✅ | — | — | — |
| Optional `gortex` | ✅ | ✅ ⁴ | ✅ | — | — |
| Optional `jev` | ✅ | — | ✅ | — | ✅ ³ |
| Your own plugins | ✅ | ✅ | ✅ | ✅ | ✅ |

¹ Hooks in OpenCode need an existing `opencode.json`. Create one containing `{}` if you have none.<br/>
² Codex keeps the original output, so `context-mode` does not save context there.<br/>
³ In interactive sessions Grok CLI runs hooks only in folders you trust. Run `/hooks-trust` once per project.<br/>
⁴ Codex gets these hooks from the dotskills plugin marketplace. Run `codex plugin marketplace add https://github.com/chibikit/dotskills.git` once, then `install` again.<br/>
⁵ `daily-simplify`, `humanizer-ko`, `impeccable`, `master-prompt`, `task-observer`, `visual-briefing`.

| Platform | Status | Engine |
|---|---|---|
| Windows 11, x64 | Main platform. Tests and benchmarks are run here | Prebuilt, or built with Rust |
| Windows 10, x64 | Same code as Windows 11. Not tested separately | Prebuilt, or built with Rust |
| macOS and Linux, x64 and arm64 | Code paths exist. Not tested for this release | Prebuilt, or built with Rust |

File locations and the limits of each host are in
[Supported Hosts](https://github.com/ChibiKit/dotskills/wiki/Supported-Hosts).

## Quick Start

You need Git and Node.js 22.16 or later in the 22.x line, or 24 or later. Node.js 23 lacks the SQLite
full-text search that `decision-memory` needs. The installer downloads a prebuilt engine for Windows, macOS or Linux and
checks its SHA-256. If none fits your computer, it builds the engine with [Rust](https://rustup.rs). `context-mode`, the hub and
temporary-folder cleanup need the engine. The other core plugins run on Node.js alone.

```sh
# Clone somewhere permanent. The installed commands refer back to this folder.
git clone https://github.com/ChibiKit/dotskills.git
cd dotskills

node scripts/cli.mjs install --dry-run   # preview, changes nothing
node scripts/cli.mjs install
node scripts/cli.mjs doctor              # check the result
```

Restart your agent and open a Git repository. The core plugins are ready.

Add `~/.dotskills/bin` to your `PATH` to run the commands as `dotskills <command>` from any folder. That
program is the engine. If it could not be installed, run `npm link` in the clone instead.
The linked CLI supports `map check`. The native engine is required for `context`, `tmp-clean`, `hub`, `map index` and `map query`. Uninstalling keeps your decisions,
journals and settings. How to uninstall, upgrades and per-OS notes are in
[Getting Started](https://github.com/ChibiKit/dotskills/wiki/Getting-Started) and [Troubleshooting](docs/reference/troubleshooting.md).

### Check your instruction files

```sh
dotskills doctor --instructions          # read-only audit
dotskills instructions                   # preview, changes nothing
dotskills instructions --only <IDs>      # Run again if the IDs change. Use the new hash.
dotskills instructions --apply --only <IDs> --plan <hash>
dotskills instructions --restore <ID>
```

`doctor --instructions` shows on one screen what each of the five hosts reads from its top-level instruction file: duplicates, conflicts, leftovers and damaged markers. It writes nothing, and `--json` prints the full report.

`instructions` is a dry run by default. To apply, pass the IDs and the plan hash from the preview. Files are backed up first, text you did not select is left as it was, and nothing is written if a file changed in the meantime or its markers are damaged. `--restore` takes the apply ID and keeps files you edited afterwards. The messages follow the [output language](#output-language-of-the-cli).

## Key Features

### New in v2.1.0

- **Prebuilt engine.** Releases include the engine for Windows, macOS and Linux. You need Rust only to build it yourself.
  See [engine installation](docs/reference/troubleshooting.md#engine-installation).
- **Workflow guard.** In projects that use the hub, `hub-workflow-guard` checks four things before an agent works: issue, approved spec,
  current brief and path ownership. Other projects are not affected. See [guardrails](docs/reference/guardrails.md#hub-workflow-guard).
- **CLI in English and Korean.** Every command has `--help`. `dotskills` alone prints the help and exits 0. Missing arguments, unknown commands and unknown options exit 2.
  The `hub` and the engine binary have [exceptions](docs/reference/cli.md#exit-codes). See the [CLI reference](docs/reference/cli.md).
- **Evidence from real commits.** `R2Pass` and `Done` need a commit that exists in the repository and a review of the current content.
  Outside a Git repository, only the format of the commit ID is checked. See [evidence](docs/reference/hub.md#evidence).

### Skills

Seven core plugins are on by default. Nine optional ones are installed when you ask:

```sh
dotskills enable visual-briefing
dotskills install
```

| Core plugin | Purpose |
|---|---|
| `context-mode` | Stores large command output locally and gives the agent a short summary. Needs the engine |
| `decision-memory` | Records project decisions and brings the current ones back to the agent |
| `project-journal` | Keeps findings, dead ends and next steps across sessions |
| `modular-build` | Maintains a module map and flags oversized files. See [project cards and PR evals](docs/guide.md) for `guide check` and `map query --with-guide`. |
| `verify-harness` | Checks that documented commands match the code, and blocks hardcoded secrets |
| `blind-audit` | Coordinates independent reviews. Inactive until a project opts in |
| `maintenance` | Removes stale temporary folders and merged worktrees |

| Optional plugin | Purpose |
|---|---|
| `daily-simplify` | Suggests cleanup from local evidence, read-only |
| `gortex` | Code graph tools. Downloads a third-party binary from GitHub |
| `humanizer-ko` | Edits Korean prose that reads as machine-written |
| `impeccable` | Designs, critiques and polishes user interfaces. The first run downloads a third-party engine of about 22 MB and checks its SHA-256 |
| `jev` | Sends your text to the first available provider in this order — TypeSafe Jev → OpenAI Decisions → a small model via API → one lightweight call to a CLI you’re signed in to (no API key needed). If none can answer, returns `degraded: true` |
| `master-prompt` | Adds a shared set of working rules to each host's global instructions. One of them asks the agent to check availability, commercial license, cost and language fit on the same day before it picks an AI model |
| `parallel-orchestration` | Guides splitting work across agents |
| `task-observer` | Turns recurring friction into skill improvements |
| `visual-briefing` | Compares verified changes on one page |

You can also add your own plugins. See the
[Skills Catalog](https://github.com/ChibiKit/dotskills/wiki/Skills-Catalog).

### Hooks

Hooks run at fixed points of a session, so the behavior does not depend on the agent
remembering a rule. They add decisions to a prompt, shorten tool output or refuse a call.

- `verify-harness` blocks edits that write API keys, tokens or personal home paths into
  source files. **Inside Rust projects it also blocks writing Python files.** You can
  [change that](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails#python-guard).
- `py-guard`, the Python hook of `verify-harness`, goes by the nearest project file above the file being changed, not by the working directory. A Python app with its own project file inside a Rust repository is not blocked. Set `mode` in `~/.dotskills/py-allow.json` to `off`, `rust-only`, `auto` (default) or `always`, or use the **Guardrails** button of `dotskills hub serve`, which edits the same file. From v2.1.0, a maturin or PyO3 package with `Cargo.toml` and `pyproject.toml` in the same folder is not blocked either.
- `hub-workflow-guard` refuses work in a project that uses the hub until there is an issue, its spec is approved, the brief is current and no other issue owns the paths. Projects without a hub are not affected. See [guardrails](docs/reference/guardrails.md).
- `decision-memory` refuses shell commands that would print all environment variables, or the value of one with a secret name such as `OPENAI_API_KEY`. It covers PowerShell, POSIX shells and one-line `node`, `bun`, `deno` and Python code. Checking names or whether a variable is set still works. It catches accidents and is not a sandbox.
- `maintenance` removes a worktree only when it is clean, merged and not in use. An empty
  `.dotskills-protect` file in a project root turns cleanup off for that project.
- `dotskills hook-mode rust` moves the decision hooks to the Rust engine, and `dotskills hook-mode js` moves them
  back at once. The default is `js`.

All hooks and their limits are in
[Hooks and Guardrails](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails).

### Decision Memory

Decisions live in a local SQLite database, one per repository. All worktrees share it.

```sh
dm="$HOME/.dotskills/decision-memory/scripts/dm.mjs"
# "add" prints the id of the new record. Use that id with --replaces.
node "$dm" add decision --text "Use SQLite for local state"
node "$dm" add decision --text "Use Postgres for shared state" --replaces <id>
node "$dm" search "state"
node "$dm" check
```

A replaced decision no longer appears in searches, summaries or prompts. Hooks use the records in two steps:

1. At session start the agent gets a list of IDs with one-line summaries, 2 KB at most.
2. Before a tool runs, only records whose scope matches are used. Critical, security and destructive ones stop the
   call once per session. The others are added as context.

Set both with `--grade` and `--scope`, for example `--grade destructive --scope "git push"`. Related decisions are
still added to each prompt.

### Context Mode

When a command prints about 8 KB or more, `context-mode` stores the full text in a local SQLite
FTS5 index. The agent sees the errors, a summary and a `run_id`, and can search the rest:

```sh
dotskills context search --run <run_id> "TypeError"
dotskills context stats
```

Both stores are explained in
[Decision Memory and Context Mode](https://github.com/ChibiKit/dotskills/wiki/Decision-Memory-and-Context-Mode).

### Project map and test selection

These commands help an agent read less code and run fewer tests. They are on by default and never run
anything you did not ask for.

```sh
dotskills map index
dotskills map query hook bridge --with-guide
dotskills guide check --root <project>
dotskills test-affected --root <project> --base main --explain
dotskills eval-gate --base main --dry-run
```

- `map` keeps a local search index of what each file is for. A query returns up to three files instead of the
  whole map.
- `guide` checks `GUIDE.md`, one card of at most 3 KB that describes the project.
- `test-affected` lists the Rust, JavaScript, TypeScript and Python tests a change can reach. When it is not
  sure, it selects every test.
- `eval-gate` is for work on dotskills itself. It runs the hook, skill, guide and CLI suites only if a commit
  touches them.

## dotskills hub

New in v2.0.0, together with the `jev` fallback that needs no API key. v2.0.0 is backward-compatible with v1.x hooks, skills and CLI
workflows. Two behaviors of the optional `jev` plugin change on purpose: a question with no backend available exits with code 0 instead
of 3, and secret files such as `.env*` are refused with exit code 2. See the [changelog](CHANGELOG.md).

`dotskills hub` is a local workspace for specs and issues, shared by you and your agents.
Specs, issues and the artifact list live in SQLite. Artifact files live in `.dotskills/hub-artifacts/`. For a full backup, stop the hub and copy both the database and this folder. There are two views.


- **For people:** a web page with a spec editor, a board and an artifact gallery.
- **For agents:** a short brief of the current task, cut to a token budget.

SQLite is the single source of truth, in WAL mode and with FTS5 for finding similar specs. The hub is part of the Rust
engine and adds no Cargo dependency. An install without the engine does not have it.

### Start a hub

Describe the rules of a feature in `nodes.json`:

```json
[
  { "kind": "Requirement", "title": "Search notes", "body": "Return matches while offline" },
  { "kind": "Invariant", "title": "Privacy", "body": "Never send note text to a server" }
]
```

Create the spec and an issue, claim the files and read the brief:

```sh
dotskills hub init
dotskills hub spec propose --title "Offline search" --north-star "Search works without a network" --nodes-json nodes.json
dotskills hub spec approve SPEC-1
dotskills hub issue create --spec SPEC-1 --title "Add the index" --goal "Index notes with FTS5" \
  --owns "src/search/**" --verify-cmd "npm test" --assignee builder
dotskills hub claim --issue HUB-1 --agent builder --owns "src/search/**"
dotskills hub issue move HUB-1 --to InProgress
dotskills hub brief --agent builder
```

Finish it with evidence from a reviewer:

```sh
dotskills hub issue move HUB-1 --to R1Review
dotskills hub brief HUB-1                      # prints the current brief_hash
dotskills hub stamp --issue HUB-1 --stage R2Pass --sha <commit> --test-cmd "npm test" --test-summary "42 passed" \
  --reviewer <reviewer-model> --author <author-model> --brief-hash <brief_hash>
dotskills hub issue move HUB-1 --to R2Pass
dotskills hub issue move HUB-1 --to Done       # also releases the claims
```

Open the web page at `http://127.0.0.1:4317/`:

```sh
dotskills hub serve --port 4317
```

The database is `.dotskills/hub.sqlite` in the current folder, and artifacts are in `.dotskills/hub-artifacts`. `init`
does not edit `.gitignore`. Add `.dotskills/hub.sqlite*` and `.dotskills/hub-artifacts/` if you do not want to commit them.
Each Git worktree has its own database unless you pass `--root` or `--db`.

### Languages, search and upgrading

The web page is available in English, 한국어, 日本語, 简体中文, 繁體中文, Español, Français and Deutsch. It follows your browser language, and you can change it in the top bar. Similar-spec search also uses an FTS5 `trigram` index, so Korean, Japanese and Chinese compounds and unspaced text are found.

> **Upgrading is one way.** The first time v2.0.1 or later opens `hub.sqlite`, it upgrades the schema from version 1 to 2 and keeps your data. v2.0.0 then refuses to open the file. To be able to go back, copy `.dotskills/hub.sqlite*` first, while nothing is using the hub.

### Commands

| Command | Purpose |
|---|---|
| `init` | Creates the database |
| `spec create` | Creates an empty spec from `--title` and `--north-star` |
| `spec propose` | Creates a spec with its nodes, after looking for similar specs and contradicting rules |
| `spec revise <id>` | Saves a new version. Needs `--note`. Takes `--title`, `--north-star`, `--add-node` or `--nodes-json` |
| `spec conflicts` | Lists conflicts. Filter with `--spec` and `--status open` or `--status resolved` |
| `spec resolve-conflict <id>` | Closes a conflict. Needs `--action supersede`, `keep-existing` or `amend`, and a `--note`. `amend` also needs `--amended-text`, and is refused if the new text still contradicts the rule |
| `spec approve <id>` | Approves a spec. Refused while it has an open rule conflict |
| `spec add-node <id>` | Adds one node with `--kind`, `--title` and `--body`. `--immutable` locks it |
| `spec list`, `spec show <id>` | Show specs |
| `issue create` | Needs `--title` and `--goal`. Also takes `--spec`, `--parent`, `--priority`, `--assignee`, `--owns`, `--reads`, `--needs`, `--fails` and `--verify-cmd` |
| `issue list`, `issue show <id>` | Show issues. `list` filters with `--status` and `--spec` |
| `issue move <id> --to <status>` | Moves an issue, if the step is allowed and the evidence is there |
| `issue add-constraint <id>` | Adds a permanent rule with `--title` and `--body` |
| `claim` | Claims paths with `--issue`, `--agent`, `--owns` and `--reads`. `--release` gives them back |
| `event` | Adds a log entry with `--agent`, `--kind` and `--summary` |
| `checkpoint [<id>]` | Records a checkpoint. Needs `--auto` (Git `HEAD` and the names of files with uncommitted changes), `--note` or both. Without an ID, it uses the issue of the agent in `--agent`, or the most urgent issue in progress |
| `stamp` | Records review evidence for an issue |
| `brief [<id>]` | Prints the brief of one issue, of an agent's issue with `--agent`, or of the most urgent issue in progress. You can also give the ID with `--issue`, here and in `checkpoint`, but only once |
| `artifact add`, `artifact list` | Store and list HTML, SVG, PNG, JPEG, WebP, JSON, Markdown and plain text files. `add` needs `--file` and `--title` |
| `import-linear --file <export.json>` | Imports projects, issues and comments from a Linear export file. Makes no network request |
| `serve` | Starts the web page. `--port` defaults to 4317. If that default is in use, it opens a free port and prints the address. A port you choose with `--port` must be free |

- `--owns`, `--reads`, `--needs` and `--fails` take comma-separated lists. In `--owns` and `--reads`, a comma inside braces belongs to the path, as in `src/{a,b}.rs`.
- `--nodes-json` and `--add-node` take JSON or the path of a JSON file.
- `--base-version` and `--base-nodes` make `spec revise`, `spec approve` and `spec add-node` fail with `STALE_BRIEF` if someone changed the spec after you read it. See [concurrent edits](docs/reference/hub.md#editing-a-spec-at-the-same-time).
- Results are JSON, except for `brief` and `serve`. `--json` prints them on one line.
- `dotskills` alone and `--help` print the help and exit 0. A missing subcommand or argument, an unknown command and an unknown option exit 2. If a hub operation fails, it writes JSON with a `code` to stderr and exits 1. This includes a required hub option that you left out (`missing_argument`). If you start the engine binary directly, it exits 2 without a command, and wrong hub options exit 1. See [exit codes](docs/reference/cli.md#exit-codes).
- An issue is `Todo`, `InProgress`, `R1Review`, `R1Fix`, `R2Pass`, `Done` or `Canceled`.
- `import-linear` matches projects by their Linear ID and issues by their identifier. A repeated import updates the items that changed in the export and skips the rest. With `--verify` it compares the hub with the export, and saves nothing if they differ. It does not compare `updatedAt`, which also changes when you edit an issue in the hub.

### Specs that do not contradict each other

`spec propose` compares a proposal with what is already in the hub, without calling a model:

- **`SIMILAR_FOUND`:** lists up to five similar specs and creates nothing. Revise one of them, or repeat the command with `--force-new`.
- **`CONFLICT_DETECTED`:** the proposal contradicts an existing rule. It is saved as a draft that you cannot approve until the conflict is resolved.

The check compares keywords and words such as "never" and "allow". It knows English, Korean, Japanese, Simplified and Traditional
Chinese, Spanish, French and German. For another language or your own terms, add comma-separated words with
`DOTSKILLS_HUB_FORBID_WORDS` and `DOTSKILLS_HUB_ALLOW_WORDS`, or the lists `forbidWords` and `allowWords` in `hub.config.json`. Words
from both places are added to the built-in ones. The check can miss a contradiction or report a harmless one, so read the result.

### Briefs that survive compaction

When an agent compacts its context, details of the task can get lost in the summary. A brief is built from the database
instead, and its first line says that it overrides the summary:

```text
[HUB-OVER-SUMMARY] Hub structured task overrides compacted summary on any conflict
brief_hash: <64 hex digits>
```

- **Budget.** The budget is the context window of the model multiplied by a ratio, 2% by default. Set them with `--context-window` and
  `--budget-ratio`, or set an exact number with `--budget-tokens`. Tokens are estimated as bytes divided by 4. Recent events and artifacts
  are dropped first. The goal, owned paths, constraints, invariants and the latest checkpoint are never dropped or shortened, even over
  budget. `truncated` and `dropped_sections` show what was left out. With `--strict-budget`, the command fails with `budget_too_small`
  instead. If the context window is unknown, the brief leaves out recent activity and still succeeds.
- **Format.** `--format compact` is the default. `--format json` prints plain JSON.
- The host may shorten the CLI brief to fit its own limit.

- **Stale work.** `brief_hash` changes when the issue, its progress, the content of the latest approved spec it references, applicable rules or its owned paths change. Pass it to
  `issue move` or `stamp` with `--brief-hash`. If the task has changed, the command fails with `STALE_BRIEF` and returns the new hash. Draft edits use `baseVersion` for conflict detection.
- **Automatic.** In Claude Code, the `project-journal` hooks load the brief at session start and after compaction.
  Set `DOTSKILLS_AGENT` to override the agent name or ID supplied by the host. Without either, the hub picks the most urgent issue in progress.
- **Checkpoints.** To save the current state of an issue, run `dotskills hub checkpoint <issue-id> --auto`.
  Just before compaction, `PreCompact` saves a checkpoint for the current task in the existing `events` table.
  After compaction, the `[HUB-OVER-SUMMARY]` brief includes the latest checkpoint
  and a one-line reminder to record decisions or rule changes made only in chat.
- **Cost.** Each hook searches for `.dotskills/hub.sqlite` up to the Git root. If the file is missing, the hook skips the engine call for the brief or checkpoint.
  `DOTSKILLS_SKIP_HOOKS=1` disables all dotskills hooks, including both of these.

### Settings

Each setting is read from the environment first, then from `hub.config.json` next to the database, then from the default. Wrong values are
ignored. Options on the command line come before all of them. The last three apply to the hooks only.

| Environment variable | `hub.config.json` | Default |
|---|---|---|
| `DOTSKILLS_CONTEXT_WINDOW` | `contextWindow` | - |
| `DOTSKILLS_HUB_BRIEF_RATIO` | `briefBudgetRatio` | 0.02 |
| `DOTSKILLS_HUB_PORT` | `port` | 4317 |
| `DOTSKILLS_HUB_SIMILAR_LIMIT` | `similarLimit` | 5 |
| `DOTSKILLS_HUB_MIN_OVERLAP` | `minOverlap` | 0.5 |
| `DOTSKILLS_HUB_FORBID_WORDS` | `forbidWords` | - |
| `DOTSKILLS_HUB_ALLOW_WORDS` | `allowWords` | - |
| `DOTSKILLS_HUB_BRIEF_STAMPS_LIMIT` | `briefStampsLimit` | 5 |
| `DOTSKILLS_HUB_BRIEF_EVENTS_LIMIT` | `briefEventsLimit` | 8 |
| `DOTSKILLS_HUB_BRIEF_ARTIFACTS_LIMIT` | `briefArtifactsLimit` | 5 |
| `DOTSKILLS_HUB_CHECKPOINT_MAX_FILES` | `checkpointMaxFiles` | 50 |
| `DOTSKILLS_HUB_BRIEF_TIMEOUT_MS` | - | 1800 |
| `DOTSKILLS_HUB_CHECKPOINT_TIMEOUT_MS` | - | 5000 |
| `DOTSKILLS_HUB_MAX_BUFFER` | - | 16777216 |

### Rules the hub enforces

- **Claims.** A claim gets all of its paths or none. An owned path that overlaps one owned for another issue is refused with
  `claim_conflict`. Absolute paths and `..` are refused. Claims coordinate agents that use the hub. They do not lock files on disk.
- **Evidence.** `R2Pass` needs a passing `R2Pass` stamp with a commit, a test command and a reviewer that is not the named
  author. `Done` needs that stamp or a passing `DoneProof` stamp. The latest evidence counts: the commit must exist in the Git repository,
  the reviewed content must be unchanged (`briefScopeHash`), and no later check may have failed. The hub does not run the tests.
- **Permanent rules.** Rules from `issue add-constraint` and nodes added with `--immutable` cannot be edited or deleted.
  Resolving a conflict with `supersede` keeps the old rule but marks it as replaced.
- **Dependencies.** A `--needs` list that would create a cycle is refused.

### Security of the web page

- The server listens on `127.0.0.1` only. `--host` accepts no other address, and requests with a foreign `Host` header are refused.
- There is no login. Any program on your computer that can reach the port can use the hub.
- Every change needs the `X-Dotskills-Token` header. The token is new on each start. A foreign `Origin` or `Referer` is also refused.
- Request bodies are limited to 2 MiB, or 20 MiB for an artifact upload.
- HTML and SVG artifacts are served with a sandboxing Content Security Policy. Their scripts can run, but cannot reach the
  hub page, its token or its API.
- The server chooses artifact file names and refuses stored paths outside the artifact folder.

## Architecture

```mermaid
flowchart LR
    agent["Your agent<br/>(5 hosts)"] -->|"session, prompt,<br/>tool and stop events"| hooks["Hook handlers<br/>Node.js"]
    hooks -->|"large output"| engine["Engine<br/>Rust"]
    engine --> context[("context.db<br/>SQLite FTS5")]
    hooks -->|"decisions"| decisions[("decision-memory<br/>SQLite")]
    hooks -->|"findings"| journal["JOURNAL.md"]
    hooks -->|"summary, related decisions<br/>or a refusal"| agent
```

The engine, both databases, your settings and the installer's state live in `~/.dotskills`.
Journals stay in your repository. See
[Architecture](https://github.com/ChibiKit/dotskills/wiki/Architecture) for the details.

## Recommended Setups

Start at Level 1. Move up when unreviewed mistakes or waiting cost you more than running
extra agents.

1. **Solo agent.** One agent with the core plugins. This is what `install` gives you.
2. **Implementer and blind reviewer.** A second, new session reviews the diff without seeing the
   first one's reasoning. Stop after two rounds. `blind-audit` can enforce this.
3. **Three layers.** You talk to one coordinator. Each independent area has its own orchestrator,
   workers in separate worktrees, and a new reviewer for every round. dotskills provides
   guidance and does not start the agents for you.

![The user talks to a coordinator. It assigns work to domain orchestrators, which run workers in isolated worktrees and send each diff to a fresh blind reviewer.](docs/diagrams/orchestration-3layer.svg)

| Level | Measured | Expected, not measured |
|---|---|---|
| 1. Solo agent | 93.5% to 96.1% fewer bytes on three generated samples, except in Codex. 0 of 100 protected folders deleted by mistake | More room for the task, less re-explaining |
| 2. Blind reviewer | No benchmark | Problems are caught before merging. The review uses extra tokens and time |
| 3. Three layers | No benchmark | Independent tasks overlap instead of waiting. Total tokens usually go up |

## Benchmarks

![Without and with dotskills: a test log shrinks by 93.5%, a build log by 94.2%, a JSON response by 96.1% and a module lookup by 97.9%. eval-gate skips its suites for documentation-only commits. Tokens per turn in a production monorepo fell by 53% to 60%.](docs/diagrams/benchmark-savings.svg)

### Without dotskills vs with dotskills

| Task | Without dotskills | With dotskills | Difference |
|---|---|---|---:|
| Read a test log with 2 failures | 24,957 B | `context-mode` summary: 1,618 B | −93.5% |
| Read a build log with 1 error | 15,246 B | `context-mode` summary: 887 B | −94.2% |
| Read a JSON response with 1 bad item | 27,332 B | `context-mode` summary: 1,065 B | −96.1% |
| Find a module in this repository | Read `MODULE_MAP.md`: 16,668 B, about 4,167 tokens | `map query --with-guide`: 358 B, about 90 tokens, in 25.2 ms | −97.9% |
| Choose tests in a generated project with 10 tests | Run all 10 | `test-affected` selects 0 for documentation, 1 for one module, 3 for a shared module | Depends on the change |
| Check a dotskills commit that changes only documentation | Run all four suites (hooks, skills, guide, CLI) on every commit: 5,196.5 ms, measured as `eval-gate` on a commit that changes a skill | Only documentation changed, so `eval-gate` skips them: 162.8 ms | −96.9% |
| Set up five hosts | Edit the hook settings of each host | One `install`, which writes each settings file at most once | Not timed |
| Work in a production monorepo, 96 days | 446K–531K tokens per turn | 210K tokens per turn in late December | −53% to −60%, [observed](#field-measurements-96-day-production-log) |

- **Logs.** The samples are generated and repetitive, so they compress well. Varied output shrinks less. Codex keeps the
  original output and saves nothing here.
- **Map.** The size is the median of five queries, which returned 115 to 505 B. The time is for the query with that size.
- **`eval-gate`.** Both times are `eval-gate` runs, on two different commits. The 5,196.5 ms commit changed a skill, so all four suites
  (five test files) ran. That is the cost of checking every commit in full. The 162.8 ms commit changed only documentation,
  so the suites were skipped.
- **Conditions.** Measured with version 1.46.0 on Windows 11 x64 with 64 GB RAM, Node.js 26.15.1 and Rust 1.101.0. Test
  selection was counted again with 1.46.1. Times are medians and depend on the machine. Tokens are estimated as bytes
  divided by 4, except in the last row.

### What `test-affected` skips

- **In the generated project,** it skips 7 to 10 of 10 tests. Once any JavaScript file loads a module by a computed name,
  a change to any JavaScript module runs all 10, even if it does not reach that file. The name could be any module.
- **In dotskills itself, it skips nothing.** For each of the 20 latest commits it selected every test, because some of its
  files load modules by computed names. It runs everything rather than miss a test.
- **In the production monorepo,** the skip rate has not been measured yet. The field measurements below do not include it.

To repeat the measurements, run this in a clone. It needs Rust and does not touch your settings or records. The
[wiki](https://github.com/ChibiKit/dotskills/wiki/Benchmarks) has every result.

```sh
node benchmarks/run-bench.mjs
```

## Field measurements (96-day production log)

Session logs from late September through late December 2026 cover a large production monorepo: 96 days,
10,000+ commits and 1M+ lines of code. Average tokens per turn fell from 446K–531K before dotskills to 210K in late
December, with full parallel work. That is 53% to 60% less.

| Period | Tokens per turn | Turns per session | Tokens per commit | Parallel sessions | Commits | Total tokens |
|---|---:|---:|---:|---:|---:|---:|
| Before dotskills | 446K–531K | — | — | — | — | — |
| Early December | 301K | — | — | — | — | — |
| Mid December | 242K | 142 | 10.30M | 167 | 556 | 5.72B |
| Late December | 210K | 55 | 7.48M | 479 | 734 | 5.49B |

K, M and B stand for thousand, million and billion tokens. A dash means that no value was published.

From mid to late December, turns per session fell by 61%, tokens per commit by 27% and total tokens by 4%. Parallel sessions
grew 2.9 times and commits by 32%. `context-mode` kept 87.3 MB of command and test logs out of the context.

- **Not a controlled test.** These figures come from real work. Changes in the workload and the use of several models
  also affect them.
- **November is missing** because a cleanup of old logs left too few sessions.
- **The prompt cache hit rate fell** from 98.4% to 95.5% in late December, when the work was split into more parallel sessions.

## Reply Language

dotskills does not set the language your agent answers in. If replies come back in the wrong
language, use one of these options.

### Option 1: one line in your instructions file

This is enough for most people. Add the line to the global instructions file of each host:

| Host | File |
|---|---|
| Claude Code | `~/.claude/CLAUDE.md` |
| Codex CLI | `~/.codex/AGENTS.md` |
| Antigravity | `~/.gemini/GEMINI.md` |
| OpenCode | `~/.config/opencode/AGENTS.md` |
| Grok CLI | `~/.grok/AGENTS.md` |

| Language | Line to add |
|---|---|
| English | `Always reply to me in English, even when files, skills or tool output are in another language.` |
| 한국어 | `저에게 보이는 답변은 모두 한국어 존댓말로 써 주세요. 코드·명령어·경로·식별자는 그대로 두세요.` |
| 日本語 | `返答は必ず日本語の丁寧語（です・ます調）で書いてください。コード、コマンド、パス、識別子は原文のまま残してください。` |
| 简体中文 | `始终用简体中文回复我。代码、命令、路径和标识符保持原样。` |
| 繁體中文 | `請一律以繁體中文回覆我。程式碼、指令、路徑和識別名稱保持原樣。` |
| Español | `Respóndeme siempre en español. Deja el código, los comandos, las rutas y los identificadores tal como están.` |
| Français | `Réponds-moi toujours en français. Laisse le code, les commandes, les chemins et les identifiants tels quels.` |
| Deutsch | `Antworte mir immer auf Deutsch. Lass Code, Befehle, Pfade und Bezeichner unverändert.` |

### Option 2: a personal overlay that repeats the rule

In long sessions an agent can drift back to another language. A local plugin can add
the rule to every message. It lives in your data folder, outside this repository, so
updates do not touch it.

1. Create `~/.dotskills/local-plugins/reply-language/` with these four files.

   `SKILL.md`

   ```markdown
   ---
   name: reply-language
   description: Language rule for replies shown to the user.
   ---
   The hook in this folder adds the rule to every message.
   ```

   `.claude-plugin/plugin.json`

   ```json
   { "name": "reply-language", "version": "1.0.0", "description": "Language rule for replies" }
   ```

   `hooks/hooks.json`

   ```json
   {
     "hooks": {
       "UserPromptSubmit": [
         { "hooks": [{ "type": "command", "command": "node \"${CLAUDE_PLUGIN_ROOT}/hooks-handlers/on-prompt.mjs\"", "timeout": 5 }] }
       ]
     }
   }
   ```

   `hooks-handlers/on-prompt.mjs`, with your line from the table above as `RULE`

   ```js
   const RULE = "返答は必ず日本語の丁寧語（です・ます調）で書いてください。";
   console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: RULE } }));
   ```

2. List it in `~/.dotskills/config.json`:

   ```json
   { "version": 1, "localPlugins": [{ "name": "local/reply-language", "source": "folder" }] }
   ```

3. Run `dotskills install` and start a new session.

To also reject replies in the wrong language, add a `Stop` hook that reads
`last_assistant_message` and prints `{"decision": "block", "reason": "..."}`. Set a
limit on how often it blocks, so a session cannot loop.

### Output language of the CLI

Help, errors and reports are in English by default. Korean is used if `DOTSKILLS_LANG` is `ko`, or if it is not set and your
system locale is Korean. `DOTSKILLS_LANG=en` always gives English. This setting does not change the language of your agent's replies. See
[output language](docs/reference/cli.md#output-language).

### What still depends on Korean

- Most skill text, the messages of the hooks, and some output of the installer and the engine.
- `decision-memory` recognizes only Korean phrases when it reminds the agent to record a
  decision. Recording and search work in any language. Japanese and Chinese text has no spaces
  between words, so related decisions are rarely found automatically. Use `dm.mjs search` there.
- `humanizer-ko` edits Korean text only.

## Documentation

These pages are part of the repository and match the version you cloned:

| Reference page | Contents |
|---|---|
| [CLI](docs/reference/cli.md) | Commands, options, exit codes and output language |
| [Hub](docs/reference/hub.md) | Issue states, evidence, concurrent edits and database upgrade |
| [Guardrails](docs/reference/guardrails.md) | `hub-workflow-guard` and `py-guard` |
| [Troubleshooting](docs/reference/troubleshooting.md) | Engine installation, several hosts and common errors |
| [Project cards and PR evals](docs/guide.md) | `GUIDE.md`, `test-affected` and `eval-gate` |

The wiki has more background:

| Wiki page | Contents |
|---|---|
| [Home](https://github.com/ChibiKit/dotskills/wiki) | Overview and reading order |
| [Getting Started](https://github.com/ChibiKit/dotskills/wiki/Getting-Started) | Install, upgrade and uninstall on each OS |
| [Supported Hosts](https://github.com/ChibiKit/dotskills/wiki/Supported-Hosts) | What is installed where, and the limits of each host |
| [CLI Reference](https://github.com/ChibiKit/dotskills/wiki/CLI-Reference) | Commands, options, exit codes and configuration |
| [Skills Catalog](https://github.com/ChibiKit/dotskills/wiki/Skills-Catalog) | All 16 plugins, and how to write your own |
| [Hooks and Guardrails](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails) | Hook events, blocking rules and project protection |
| [Decision Memory and Context Mode](https://github.com/ChibiKit/dotskills/wiki/Decision-Memory-and-Context-Mode) | Recording decisions and searching stored output |
| [Architecture](https://github.com/ChibiKit/dotskills/wiki/Architecture) | Components, data flow and safety rules |
| [Benchmarks](https://github.com/ChibiKit/dotskills/wiki/Benchmarks) | Measured comparisons, conditions and commands |
| [Troubleshooting and FAQ](https://github.com/ChibiKit/dotskills/wiki/Troubleshooting-and-FAQ) | Diagnosis and known limitations |
| [Contributing](https://github.com/ChibiKit/dotskills/wiki/Contributing) | Tests, conventions and translation rules |

## Contributing

Open an issue before starting a large change. Pull requests need tests. Run these before you
submit, and use synthetic paths and names in fixtures:

```sh
node scripts/test-all.mjs
cargo test --locked --manifest-path engine/Cargo.toml
```

If you change this README, update the translations in [`docs/i18n`](docs/i18n) as described in
the [contributing guide](https://github.com/ChibiKit/dotskills/wiki/Contributing#translations).

## License

[MIT](LICENSE). Third-party material keeps its own license and is listed in [NOTICE](NOTICE).
The SVG diagrams follow the style rules of
[diagram-design](https://github.com/cathrynlavery/diagram-design) (MIT).
