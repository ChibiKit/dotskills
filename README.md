# dotskills

Portable skills, hooks and local memory for coding agents.
One install, five hosts, no required configuration.

dotskills is an engineering toolkit published by ChibiKit. It keeps agent
behavior consistent across machines and stores project knowledge locally.

Most plugin instructions and command output are currently written in Korean. To
choose the language your agent answers in, see the
[Multilingual / Reply Language Guide](#multilingual--reply-language-guide).

## Supported hosts

The installer detects which hosts you have and skips the rest. This is what
`dotskills install` sets up in each one:

| Feature | Claude Code | Codex CLI | Antigravity | OpenCode | Grok CLI |
|---|---|---|---|---|---|
| `context-mode` | Replaces large output with a summary | Adds a summary next to the output | Replaces large output with a summary | Replaces large output with a summary. Needs `opencode.json` | Replaces large output with a summary |
| `verify-harness` | Skill and hooks | Skill and hooks | Skill and hooks | Skill only | Skill and hooks |
| `blind-audit` | Skill and hooks | Skill and hooks | Skill and hooks | No | Skill and hooks |
| `maintenance`: worktree cleanup after a push | Yes | Yes | Yes | Yes. Needs `opencode.json` | Yes |
| `maintenance`: temporary-folder cleanup at session start | Yes | Yes | No | No | No |
| `project-journal`, `modular-build` | Skill and hooks | No | No | No | No |
| `decision-memory` | Hooks and command line | Hooks and command line | Hooks and command line | Hooks and command line. Hooks need `opencode.json` | Hooks and command line |
| Optional: `visual-briefing`, `daily-simplify`, `impeccable` | Yes | Yes | Yes | Yes | Yes |
| Optional: `humanizer-ko`, `master-prompt`, `task-observer` | Yes | Yes | Yes | Yes | Yes |
| Optional: `parallel-orchestration` | Yes | Yes | No | No | No |
| Your own plugins in `local-plugins` | Skill and hooks | Skill and hooks | Skill and hooks | Skill and hooks. Hooks need `opencode.json` | Skill and hooks |

The `decision-memory` hooks add the decisions again after the host compacts a
conversation, except in Antigravity, which has no event for it. In Grok CLI they arrive with the
next tool result.

Because Codex keeps the original output, `context-mode` does not save context
there. The full text is still stored and searchable.

OpenCode must already have an `opencode.json` in `~/.config/opencode`, or in
`OPENCODE_CONFIG_DIR` if you set it. The installer adds its plugins to that file but
does not create it. Without it, `context-mode`, worktree cleanup, the
`decision-memory` hooks and the hooks of your own plugins are skipped. If
you have none, create one containing `{}` and run `install` again. The file must be
plain JSON without comments. Skills do not need it.

### Notes on Grok CLI

- **Files.** The installer writes to `~/.grok`, or to `GROK_HOME` if you set it: skills
  in `skills/` and one hook file, `hooks/dotskills.json`. `master-prompt` also adds
  its block to `AGENTS.md`. It never reads or changes `config.toml`, so the MCP
  servers you registered there are safe.
- **Trust.** In an interactive session Grok runs these hooks only in folders you
  trust. Run `/hooks-trust` once per project.
- **When added text arrives.** Grok ignores text that a hook returns at session start,
  with a prompt or after compaction. dotskills saves it and adds it to the next
  successful tool result. If the agent answers without using a tool, the text waits
  for the next one. Blocking a prompt, an edit or the end of a turn works right away.
- **Hooks from Claude Code.** Grok also runs the hooks in `~/.claude/settings.json`.
  The `decision-memory` and worktree cleanup hooks notice this and leave the work to
  the Grok copy, so they do not run twice.
- **`gortex`.** The installer does not register it. Grok can use the server that
  Claude Code has in `~/.claude.json`, or you can add it with `grok mcp add`.
- **How it was checked.** The hooks are tested with input in the format that Grok
  1.0's own documentation describes, not in a live Grok session.

## Platform support

| Platform | Status | Prebuilt engine |
|---|---|---|
| Windows 11, x64 | Main platform. Tests and benchmarks are run here | None yet, builds with Rust |
| Windows 10, x64 | Uses the same code as Windows 11. Not tested separately | None yet, builds with Rust |
| macOS, x64 and arm64 | Code paths exist. Not tested for this release | None yet, builds with Rust |
| Linux, x64 and arm64 | Code paths exist. Not tested for this release | None yet, builds with Rust |

The installer can download a pinned engine for Windows, macOS and Linux on x64 or
arm64, but [`engine/prebuilt.json`](engine/prebuilt.json) does not list any
binaries yet. Until it does, install Rust if you want `context-mode` and
`tmp-clean`. The other core plugins run on Node.js alone.

On macOS, worktree cleanup uses `lsof` to see whether a folder is in use. If
that check fails, it keeps the worktree.

## Before and after

| Task | Before | After |
|---|---|---|
| Read a long test or build log | The log takes up context, up to the host's own limit | The agent gets the errors and a short summary. `dotskills context search` finds the rest |
| Recall a past decision | Search old chats or notes | Decisions recorded with `dm.mjs` are searchable, and related ones are added to your prompt |
| Change a decision | The old one keeps coming back | `--replaces` retires it, and `dm.mjs check` lists open checklist items that still cite it |
| Start a new Claude Code session | Explain again what was tried | A hook restores the project's `JOURNAL.md`, if it has one |
| Clean up temporary folders | Find and delete them by hand | Old dotskills folders are removed. Protected projects are kept |
| Clean up after a push | Remove merged worktrees by hand | Merged, clean worktrees are removed. Uncertain ones are kept |
| Set up several agents | Edit each host's hook settings | One `install` covers every host it finds, and `uninstall` reverses it |

## What it does

Core plugins are on by default:

| Plugin | Purpose |
|---|---|
| `context-mode` | Stores large command output in a local full-text index and gives the agent a short summary. Needs the engine. |
| `decision-memory` | Records project decisions in local SQLite and brings the current ones back to the agent. See [Decisions](#decisions). |
| `project-journal` | Keeps findings, dead ends and next steps across sessions. |
| `modular-build` | Maintains a module map and flags oversized files. |
| `verify-harness` | Checks that documented commands still match the code. |
| `blind-audit` | Coordinates independent reviews. Stays inactive until a project opts in. |
| `maintenance` | Removes stale temporary folders and merged worktrees. When safety cannot be established, it keeps them. |

Optional plugins are off by default:

| Plugin | Purpose |
|---|---|
| `humanizer-ko` | Edits Korean prose that reads as machine-written. |
| `parallel-orchestration` | Guides splitting work across agents. |
| `master-prompt` | Adds a shared set of working rules to each host's global instructions. |
| `visual-briefing` | Compares verified changes on one page. |
| `daily-simplify` | Suggests cleanup from local evidence. The [optional schedule](skills/daily-simplify/automation.md) skips model calls when no candidates appear. |
| `impeccable` | Designs, critiques and polishes user interfaces, and explains how to learn from well-known companies' design systems. Adds no hooks. The first run downloads a third-party engine of about 22 MB from GitHub and checks its SHA-256. |
| `task-observer` | Turns recurring friction into skill improvements. |
| `gortex` | Code graph tools. Downloads a third-party binary from GitHub. |
| `jev` | Sends the text you submit for judgment to an external API. Requires your own key. |

## Five-minute quickstart

You need Git and Node.js 22.5 or later. The engine also needs
[Rust](https://rustup.rs), because no prebuilt binaries are published yet. Without
Rust, the installer sets up the JavaScript plugins and tells you what is turned off.

1. Clone the repository somewhere permanent. The installed commands refer back to it.

   ```sh
   git clone https://github.com/chibikit/dotskills.git
   cd dotskills
   ```

2. Preview, then install:

   ```sh
   node scripts/cli.mjs install --dry-run
   node scripts/cli.mjs install
   ```

3. Check the result:

   ```sh
   node scripts/cli.mjs doctor
   ```

4. Restart your agent and open a Git repository. The core plugins are ready.

Run `npm link` once if you would rather type `dotskills` than
`node scripts/cli.mjs`. The rest of this page uses the short form.

## Recommended setups

Start at Level 1. Move up when unreviewed mistakes or waiting cost you more than
running extra agents.

### Level 1: Solo agent

One agent with the core plugins. This is what `dotskills install` gives you. Long
output is summarized, related decisions are added to your prompts, and Claude Code
picks up the project journal at the start of each session.

### Level 2: Implementer and fresh blind reviewer

One session writes the change. A second, new session reviews it without seeing the
first one's reasoning. This uses `blind-audit` and `verify-harness`, which are
available in Claude Code, Codex CLI, Antigravity and Grok CLI.

1. Have the implementer run the project's checks and report the output.
2. Create a separate worktree for the reviewer and add an empty
   `.blind-audit-worker` file to its root. This stops `decision-memory` and, in
   Claude Code, `project-journal` from adding earlier decisions and findings to
   the session.
3. Give the reviewer the requirements and the diff, not the implementer's summary.
4. Send confirmed problems back, then review the fix in another new session.
5. Stop after two rounds. Log non-blocking leftovers as follow-ups, and take any
   critical or high finding that is still open to the person who owns the decision.

Save this for changes that carry real risk. For a small fix, checking the changed
lines once is enough.

This works without further setup. To have hooks enforce the review steps, add
`.dotskills/audit-profile.json` to the project. Start from the
[example profile](plugins/blind-audit/examples/audit-profile.example.json) and
replace its test commands with your own. The two-round limit is
`convergence.maxRounds`. When it is reached, the hook blocks further security-audit
workers until a recorded decision overrides it.

### Level 3: Three-layer parallel orchestration

For work that splits into independent areas. You talk to one coordinator, and each
area has its own orchestrator, workers and reviewers.

![The user talks to a coordinator. It assigns work to domain orchestrators, which run workers in isolated worktrees and send each diff to a fresh blind reviewer.](docs/diagrams/orchestration-3layer.svg)

Four rules keep it manageable:

1. **One owner per layer.** The coordinator plans and reports. Domain orchestrators
   split the work and decide what to merge. Workers only do their own task.
2. **One worktree per worker.** Run tasks in parallel only if they do not share
   files, lockfiles, ports or databases. Run the rest in order.
3. **A new reviewer every time.** Nobody approves their own work, and a reviewer is
   not reused for the next round.
4. **Evidence before done.** A task is finished when its checks have been run after
   the last edit and the output is in the report.

In Claude Code or Codex CLI, `dotskills enable parallel-orchestration` adds a
skill with guidance for splitting work and checking machine resources. The
structure does not depend on a host: use an orchestrator such as Orca, your host's
own subagents, or separate terminals with `git worktree`. dotskills does not start
or schedule the agents for you.

### What each level saves

Measured values come from the [benchmark](#benchmarks). Expected effects follow from
the design and have not been measured.

| Level | Cost it targets | Measured | Expected, not measured |
|---|---|---|---|
| 1. Solo agent | Context and tokens spent on long output | 93.5% to 96.1% fewer bytes on three generated samples, except in Codex | More room for the task before the context fills up |
| 1. Solo agent | Time spent finding or repeating earlier work | Median 18.0 ms to search stored output, 63.1 ms to search decisions, 154.9 ms for the session-start hook | Less re-explaining and fewer repeated dead ends |
| 1. Solo agent | Work lost to cleanup | 0 of 100 protected folders deleted by mistake | Less manual cleanup |
| 2. Blind reviewer | Rework from mistakes found late | No benchmark | Problems the implementer missed can be caught before merging. The review itself uses extra tokens and time |
| 3. Three layers | Lead time on independent tasks | No benchmark | Independent tasks overlap instead of waiting. Each agent holds only its own area in context. Total tokens usually go up |

Levels 2 and 3 include the Level 1 plugins, so long output is summarized in each
session where the host supports it. Do not add the percentages up across agents.

## Commands

```text
dotskills install    [--with a,b] [--without c] [--host claude] [--dry-run]
dotskills enable     <plugin>
dotskills disable    <plugin>
dotskills doctor     [--json] [--discover]
dotskills uninstall  [--dry-run] [--purge-data]
dotskills migrate    [--dry-run | --apply | --rollback <id>] [--json]
```

`--with` and `--without` apply to one run. `enable` and `disable` are saved in
your configuration. If other homes share your `DOTSKILLS_HOME`, they are saved
for the current home only (see [Sharing one data folder](#sharing-one-data-folder)).

`disable` turns a plugin off in every host, including copies left by an older
version. Files that dotskills did not install are moved to
`~/.dotskills/state/disabled/`, not deleted. `doctor` warns if anything is left.

If you have more than one Codex home (`CODEX_HOME`, `~/.codex` and the account
homes that Orca creates), one `install` updates all of them.

## Protect a project

Add an empty marker to the project root:

```sh
touch .dotskills-protect
```

Neither cleanup tool will remove that project or its worktrees. To protect it
from one tool only, use `.dotskills.json`:

| Declaration | Temporary-folder cleanup | Worktree cleanup |
|---|---|---|
| `.dotskills-protect` | Protected | Protected |
| `{"protect": true}` | Protected | Protected |
| `{"tmpclean": {"protected": true}}` | Protected | Normal safety checks |
| `{"worktreeCleanup": {"protected": true}}` | Normal safety checks | Protected |
| A file that cannot be read or parsed | Protected | Protected |

Linked worktrees also follow the marker in the main repository, even if the
marker is not committed. Commit the marker if you want new clones to carry it.
Markers created by `migrate --apply` are listed in the repository's
`.git/info/exclude`, so `git status` stays clean. Use `git add -f` to commit one.
Folders you cannot write to are listed and skipped. Your existing protection
lists keep covering them, so do not delete those lists.

Check a folder without changing anything:

```sh
~/.dotskills/bin/dotskills tmp-clean --check-protect <folder>
```

## Configuration

Everything works without a configuration file. Settings are resolved in this
order:

```text
CLI flags > project .dotskills/config.json > this home's enable/disable > ~/.dotskills/config.json > defaults
```

`dotskills install` reads the project file of the folder you run it from. A
plugin turned off there is not installed or updated by that run, but a copy that
is already in your home folder stays, because other projects use it.

If `HOME` (`USERPROFILE` on Windows) points away from your account's home folder,
host variables such as `CODEX_HOME`, `CLAUDE_HOME` and `GEMINI_CONFIG_DIR` are used
only when they point inside that `HOME`. This keeps a sandboxed install from
changing your real host settings.

```json
{
  "version": 1,
  "enabledPlugins": { "gortex": "auto", "parallel-orchestration": true },
  "protectedPaths": [{ "path": "${HOME}/keep" }, { "signature": ["steamapps"] }],
  "tmpClean": { "days": 3 },
  "worktreeCleanup": { "integrationBranches": ["main"] }
}
```

The full format is in [`schemas/config.v1.json`](schemas/config.v1.json).
`language`, `hooks` and `models` are reserved: they are validated but do not
change behavior yet.

Three rules always hold:

1. Protection adds up across layers. No layer can remove protection set by another.
2. A project's configuration can only tighten yours. It cannot enable plugins,
   add local plugins or add cleanup locations.
3. Local plugins cannot replace core plugins or commands.

The file rejects absolute paths and credentials, so you can copy
`~/.dotskills/config.json` to another machine and run the installer again.
Decision databases and journals are data and are not included.

If the file is damaged, the installer stops with exit code 2 and automatic
cleanup deletes nothing until you fix it.

### Sharing one data folder

Several home folders can use the same `DOTSKILLS_HOME`. This is what each action
affects:

| Action | Affects |
| --- | --- |
| Editing `<DOTSKILLS_HOME>/config.json` | Every home that shares the folder, except where a home has its own saved value for a plugin (see below). A plugin set to `false` is removed at the next `install` from each home that has no saved value for it. A home with a saved `true` keeps the plugin. |
| `enable`, `disable` with one home | Saved in `config.json`. A value saved earlier in `state/homes.json` for this home and plugin is cleared. |
| `enable`, `disable` with several homes | The current home only. Saved in `<DOTSKILLS_HOME>/state/homes.json`. For that home and plugin, the saved `true` or `false` wins over `config.json`, even if you edit `config.json` later. |
| Project `.dotskills/config.json` | `install` and `doctor` run from that project. It never removes an installed copy. |
| `uninstall` | The current home only. The engine and other shared files stay until the last home is uninstalled. |
| `uninstall --purge-data` | Refused while another home uses the folder. |

### Your own plugins

Put a folder with a `SKILL.md` in `~/.dotskills/local-plugins/<name>`, or pin a
Git commit, and list it in your configuration:

```json
{
  "version": 1,
  "localPlugins": [
    { "name": "local/notes", "source": "folder" },
    { "name": "local/team", "source": "git", "repo": "https://example.com/team-skills.git", "ref": "0000000000000000000000000000000000000000" }
  ]
}
```

`install` copies the folder into the skill folder of every host it finds. If the
folder has a `hooks/hooks.json` in the Claude Code format, its hooks run in all five
hosts. Claude Code reads them from the skill folder, which needs a
`.claude-plugin/plugin.json`. For the other hosts the installer registers them, and
a small bridge translates the format for Antigravity, OpenCode and Grok CLI:

| Your hook | Claude Code and Codex CLI | Antigravity | OpenCode | Grok CLI |
|---|---|---|---|---|
| `SessionStart` | As written | Runs | Runs with the first message | Runs. Text arrives with the next tool result |
| `UserPromptSubmit` | As written | Runs | Runs | Runs. Can block. Text arrives with the next tool result |
| `PreToolUse` | As written | Runs. Can deny | Runs. Can deny | Runs. Can deny |
| `PostCompact` | As written | No such event | Runs | Runs. Text arrives with the next tool result |
| `Stop` | As written | Runs | Runs, up to twice in a row | Runs. Grok stops after eight in a row |
| Other events | As written | Not run | Not run | Not run |

Only `command` hooks run outside Claude Code. The installer skips other types, such as
`prompt`, for the other four hosts and tells you which ones. It records the commands
it registers, so running `install` again never adds them twice. If you had already
registered the same command yourself, it stays yours.

The bridge passes `last_assistant_message` to `Stop` hooks but no
`transcript_path`. Hooks are ordinary programs that run with your permissions, so
only add plugins you trust. For the hooks of a listed plugin, the installer records
Codex's hook trust for you.

Run `install` again after you edit the folder. If you remove the entry from
`localPlugins`, the next `install` removes the copies and hook registrations and
keeps your original folder. If a host already has a skill with the same name, the
installer saves your version of each file it replaces in
`~/.dotskills/state/disabled/<time>/` first. It does not put them back for you.

## Multilingual / Reply Language Guide

dotskills does not set the language your agent answers in. The skills are written in
Korean, but they work with prompts in any language. If replies come back in the wrong
language, tell the agent which one you want. There are two ways to do it.

### Option 1: one line in your instructions file

This is enough for most people. Add your line to the global instructions file of each
host you use:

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
| 日本語 | `返答は必ず日本語の丁寧語（です・ます調）で書いてください。コード、コマンド、パス、識別子は原文のまま残してください。` |
| 简体中文 | `始终用简体中文回复我。代码、命令、路径和标识符保持原样。` |
| 繁體中文 | `請一律以繁體中文回覆我。程式碼、指令、路徑和識別名稱保持原樣。` |
| 한국어 | `저에게 보이는 답변은 모두 한국어 존댓말로 써 주세요. 코드·명령어·경로·식별자는 그대로 두세요.` |

To use another language in one project only, put the line in that project's
`CLAUDE.md` or `AGENTS.md` instead.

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

### If you used `korean-reply`

Earlier versions included `korean-reply`. It is now a personal overlay. An installed
copy stays where it is, but this repository no longer updates it. To keep using it,
copy its folder to `~/.dotskills/local-plugins/korean-reply`, list
`local/korean-reply` as in step 2 and run `install`. The installer then turns off the
old `korean-reply@dotskills` registrations, so the rule is not added twice.

### What still depends on Korean

- Command output, block messages and most skill text are in Korean.
- `decision-memory` reminds the agent to record a decision when your message sounds
  like one. It only recognizes Korean phrases. Recording, search and the other hooks
  work in any language, but the related-decision search matches whole words of three
  or more characters. Japanese and Chinese text has no spaces between words, so it
  is rarely matched. Use `dm.mjs search` there.
- `humanizer-ko` edits Korean text only.

## Decisions

```sh
dm="node $HOME/.dotskills/decision-memory/scripts/dm.mjs"
$dm add decision --text "Use SQLite for local state"
$dm add decision --text "Use Postgres for shared state" --replaces 1
$dm search "state"
$dm check
```

- **One current answer.** `--replaces` retires the old record, which then no longer
  appears in searches, summaries or prompts. A correction can replace a decision too.
  When you add a record, up to three active decisions that look similar are listed so
  you can link them.
- **Delivered on time.** Hooks add a summary at session start and after compaction,
  and related decisions to each prompt (in Grok CLI, to the next tool result). Before the first edit or delegated task, the
  agent has to read the records it has not seen yet.
- **Outdated references.** `check` compares `dm #12` or `dm: 12` in open
  `CHECKLIST.md` items with the database and lists those that point to a replaced or
  missing decision. It changes nothing.
- **Databases from older versions** get new columns the first time you add a record. A
  copy is saved next to the database first, as `<name>.db.before-replaces.bak`.

See the [plugin README](plugins/decision-memory/README.md) (Korean) for details.

## Architecture

![The installer sets up Claude Code, Codex CLI, Antigravity, OpenCode and Grok CLI. All five call shared Node.js hook handlers, which use a Rust engine with a SQLite FTS5 store and read the decision memory.](docs/diagrams/architecture.svg)

The engine, both databases, your settings and the installer's state live in
`~/.dotskills`. Any host with a shell can use the
decision store:

```sh
node ~/.dotskills/decision-memory/scripts/dm.mjs add decision --text "Use SQLite for local state"
node ~/.dotskills/decision-memory/scripts/dm.mjs search "SQLite"
```

Machine-specific facts such as drives, memory and installed hosts are detected
and written to `~/.dotskills/state/machine.json`. Do not copy that file.

## Benchmarks

Run them yourself from a clone. You need Rust, because the script builds the
engine first. To skip the build, pass `--engine <file>`.

```sh
node benchmarks/run-bench.mjs
```

It uses generated data in a temporary folder, does not touch your settings or
records, and deletes the folder when it ends.

![context-mode reduced a test log by 93.5%, a build log by 94.2% and a JSON response by 96.1%. Cleanup deleted no protected folders by mistake.](docs/diagrams/benchmark-savings.svg)

This is the output of one run:

<!-- bench:start -->
Environment: Windows x64, Node.js 22.23.4, Rust 1.92.0

| `context-mode` sample | Raw | Summary | Estimated tokens | Reduction |
|---|---:|---:|---:|---:|
| Test log, 2 failures | 24,957 B | 1,618 B | 6,239 → 405 | 93.5% |
| Build log, 1 error | 15,246 B | 887 B | 3,812 → 222 | 94.2% |
| JSON response, 1 bad item | 27,332 B | 1,065 B | 6,833 → 266 | 96.1% |

| Operation | Median | p95 | Runs |
|---|---:|---:|---:|
| `dotskills context search`, 100 stored outputs | 18.0 ms | 20.0 ms | 20 |
| `context-mode` hook, one test log | 81.0 ms | 89.5 ms | 20 |
| `dm.mjs search`, 1,000 decisions | 63.1 ms | 67.2 ms | 20 |
| Session-start hook with the decision brief | 154.9 ms | 171.7 ms | 20 |
| Empty Node.js process, for comparison | 48.8 ms | 59.9 ms | 20 |
| `tmp-clean --dry-run`, 500 folders and 10,000 files | 470.2 ms | 486.7 ms | 5 |

| Cleanup safety | Result |
|---|---:|
| Unprotected old folders removed | 400 of 400 |
| Folders with `.dotskills-protect` kept | 50 of 50 |
| Folders with `tmpclean.protected` kept | 50 of 50 |
| Protected folders deleted by mistake | 0 |
<!-- bench:end -->

- Bytes and folder counts are the same on every run. Times depend on your machine
  and its load.
- Tokens are estimated as bytes divided by 4, not counted with a tokenizer.
- The samples are repetitive logs, which compress well. Varied output shrinks less.
- The reduction applies to hosts where the summary replaces the output, not to Codex.
- The command and hook times include starting the process. The session-start hook
  is measured from the repository with the path to `dm.mjs` set.

## Privacy

The core has no telemetry. Core plugins do not send your data anywhere. The
installer may download a release binary, and it checks the SHA-256 value pinned
in this repository before using it. Plugins that contact other services list
them under `network` in their `dotskills.plugin.json`.

## Uninstall

```sh
dotskills uninstall
```

This removes only the files and hooks that dotskills installed. Files that were
already there before the first install are never recorded as ours, so they stay
even if their content is identical. Files you edited are kept and listed. An
update deletes a file that is gone from the new version only if dotskills
installed it, so your own files in a skill folder are safe.

Your databases, journals and settings are kept unless you pass `--purge-data`.

## Contributing

Open an issue before starting a large change. Pull requests need tests. Run
these before you submit:

```sh
node scripts/test-all.mjs
cargo test --locked --manifest-path engine/Cargo.toml
```

Use synthetic paths and names in fixtures.

## License

[MIT](LICENSE). Third-party material is listed in [NOTICE](NOTICE). The diagrams
follow the style rules of
[diagram-design](https://github.com/cathrynlavery/diagram-design) (MIT).
