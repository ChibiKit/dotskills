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

![The installer sets up Claude Code, Codex CLI, Antigravity, OpenCode and Grok CLI. All five call shared Node.js hook handlers, which use a Rust engine with a SQLite FTS5 store and read the decision memory.](docs/diagrams/architecture.svg)

## Why dotskills

Coding agents forget decisions, fill their context with logs and leave worktrees
behind. If you use more than one agent, you also configure each of them by hand.
dotskills handles this once, on your machine, for every agent it finds.

| Task | Before | After |
|---|---|---|
| Read a long test or build log | The log takes up context, up to the host's own limit | The agent gets the errors and a short summary. You can search the full text while it is stored, 48 hours by default |
| Recall a past decision | Search old chats or notes | Related decisions are added to your prompt |
| Change a decision | The old one keeps coming back | `--replaces` retires it, and `dm.mjs check` lists open checklist items that still cite it |
| Start a new Claude Code session | Explain again what was tried | A hook restores the project's `JOURNAL.md`, if it has one |
| Clean up after a push | Remove merged worktrees by hand | Merged, clean worktrees are removed. Uncertain ones are kept |
| Set up several agents | Edit each host's hook settings | One `install` covers every host it finds, and `uninstall` reverses it |

The full comparison is under [Benchmarks](#without-and-with-dotskills).

The core has no telemetry, and core plugins do not send your data anywhere. Most skill text
and command output is currently in Korean. Skills work with prompts in any language, and you
can [choose the language of the replies](#reply-language).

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
| Windows 11, x64 | Main platform. Tests and benchmarks are run here | Built with Rust |
| Windows 10, x64 | Same code as Windows 11. Not tested separately | Built with Rust |
| macOS and Linux, x64 and arm64 | Code paths exist. Not tested for this release | Built with Rust |

File locations and the limits of each host are in
[Supported Hosts](https://github.com/ChibiKit/dotskills/wiki/Supported-Hosts).

## Quick Start

You need Git and Node.js 22.16 or later in the 22.x line, or 24 or later. Node.js 23 lacks the SQLite
full-text search that `decision-memory` needs. Install [Rust](https://rustup.rs) too if you want
`context-mode` and temporary-folder cleanup: no prebuilt engine is published yet, so the
installer builds it on your machine. The other core plugins run on Node.js alone.

```sh
# Clone somewhere permanent. The installed commands refer back to this folder.
git clone https://github.com/ChibiKit/dotskills.git
cd dotskills

node scripts/cli.mjs install --dry-run   # preview, changes nothing
node scripts/cli.mjs install
node scripts/cli.mjs doctor              # check the result
```

Restart your agent and open a Git repository. The core plugins are ready.

To type `dotskills` instead of `node scripts/cli.mjs`, add `~/.dotskills/bin` to your `PATH`.
That program is the engine, so it is there only if Rust was available. `dotskills uninstall`
reverses the install and keeps your decisions, journals and settings. Upgrades and per-OS notes
are in [Getting Started](https://github.com/ChibiKit/dotskills/wiki/Getting-Started).

## Key Features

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
| `jev` | Sends the text you submit for judgment to an external API. Requires your own key |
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
  source files. **Outside Python projects it also blocks writing Python files.** You can
  [change that](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails#python-guard).
- `maintenance` removes a worktree only when it is clean, merged and not in use. An empty
  `.dotskills-protect` file in a project root turns cleanup off for that project.
- `node scripts/cli.mjs hook-mode rust` moves the decision hooks to the Rust engine, and `node scripts/cli.mjs hook-mode js` moves them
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

node scripts/cli.mjs guide check --root <project>
node scripts/cli.mjs test-affected --root <project> --base main --explain
node scripts/cli.mjs eval-gate --base main --dry-run
```

Run the last three, and `hook-mode`, from the clone. The engine's `dotskills` program does not pass them on yet.

- `map` keeps a local search index of what each file is for. A query returns up to three files instead of the
  whole map.
- `guide` checks `GUIDE.md`, one card of at most 3 KB that describes the project.
- `test-affected` lists the Rust, JavaScript, TypeScript and Python tests a change can reach. When it is not
  sure, it selects every test.
- `eval-gate` is for work on dotskills itself. It runs the hook, skill, guide and CLI suites only if a commit
  touches them.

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

![context-mode reduced a test log by 93.5%, a build log by 94.2% and a JSON response by 96.1%. Cleanup deleted no protected folders by mistake.](docs/diagrams/benchmark-savings.svg)

| `context-mode` sample | Raw | Summary | Reduction |
|---|---:|---:|---:|
| Test log, 2 failures | 24,957 B | 1,618 B | 93.5% |
| Build log, 1 error | 15,246 B | 887 B | 94.2% |
| JSON response, 1 bad item | 27,332 B | 1,065 B | 96.1% |

The samples are generated, repetitive logs, which compress well. Varied output shrinks less.
To repeat the measurement, run this in a clone. It needs Rust and does not touch your settings
or records:

```sh
node benchmarks/run-bench.mjs
```

### Without and with dotskills

| Task | Without | With dotskills 1.46.0 | Difference |
|---|---|---|---:|
| Read a test log with 2 failures | 24,957 B in the context | 1,618 B summary. The full text stays searchable in SQLite FTS5 | −93.5% |
| Find a module in this repository | Read `MODULE_MAP.md`: 16,668 B, about 4,167 tokens | `map query --with-guide`: 358 B, about 90 tokens, in 25.2 ms | −97.9% |
| Choose tests in a generated project with 10 tests | Run all 10 | `test-affected` selects 0 for documentation, 1 for one module, 3 for a shared module | Depends on the change |
| Check a dotskills commit with `eval-gate` | A skill changed, so the hook, skill, guide and CLI suites run: 5,196.5 ms | Only documentation changed, so they are skipped: 162.8 ms | −96.9% |
| Set up five hosts | Edit the hook settings of each host | One `install`, which writes each settings file at most once | Not timed |

The map figure is the median of five queries, which returned 115 to 505 B. The time is for the query with that median size. The `eval-gate` row compares a commit that changes a skill with one that changes only documentation, not one commit before and after. In the generated project, all 10 tests are
selected as soon as one file loads a module by a computed name. **dotskills itself is such a project: for each of its
last 20 commits up to 1.46.0, `test-affected` selected every test.** How much you save depends on how your code
imports modules.

### From 1.44.4 to 1.46.0

| Measure | 1.44.4 | 1.46.0 | Change |
|---|---:|---:|---:|
| Session-start hook commands, core plugins | 4 | 1 | −75% |
| Session start until all hooks finish | 153.2 ms | 85.0 ms | −44.5% |
| Repeated decision check, 1,000 decisions, 500 open tasks | 19.16 ms | 3.74 ms | −80.5% |
| `node scripts/cli.mjs --help` | 73.9 ms | 55.7 ms | −24.6% |
| Six large `SKILL.md` files together | 95,617 B | 9,717 B | −89.8% |
| Session state files, generated, 5% recent | 37,801 | 1,891 | −95.0% |
| `context.db`, generated, 260 stored outputs | 93.9 MB | 16.5 MB | −82.4% |
| Rust hook state, 30 processes, 15,000 operations | — | 0 busy errors, median 0.08 ms | New |

The last three rows come from the engine's own tests with generated data. The state files shrink because sessions
unused for 7 days are deleted. `context.db` shrinks because its index no longer stores the text twice and because the
20 MiB limit keeps only the 79 most recently used outputs.

Measured on Windows 11 x64 with 64 GB RAM, Node.js 26.15.1 and Rust 1.101.0. Times are medians and depend on the
machine. Tokens are estimated as bytes divided by 4. The
[wiki](https://github.com/ChibiKit/dotskills/wiki/Benchmarks) has every result and the commands.

## Field measurements (96-day production log)

Longitudinal session logs from late September through late December 2026 cover a large
production monorepo (96 days, 10,000+ commits, 1M+ LOC). Average tokens per turn fell from
446K–531K before adoption to 301K in early December, 242K in mid-December, and 210K in late
December with full parallel work (53%–60% below the early range).

| Measure | Mid December | Late December | Change |
|---|---:|---:|---:|
| Average turns per session | 142 | 55 | -61% |
| Total tokens per commit | 10.30M | 7.48M | -27% |
| Parallel sessions | 167 | 479 | 2.9× |
| Commits | 556 | 734 | +32% |
| Total token consumption | 5.72B | 5.49B | -4% |

`context-mode` offloaded 87.3 MB of large command and test logs from the context window using
SQLite.

**Caveats.** These are observational measurements from real production use, not a controlled
synthetic benchmark. They reflect workload changes and multi-model load distribution alongside
`dotskills`. November is omitted from
the table because old-log cleanup left too small a surviving sample. Finer-grained parallel
sessions in late December slightly lowered prompt cache hit rate (98.4% to 95.5%), while
per-turn and per-commit efficiency still improved substantially.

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

### What still depends on Korean

- Command output, block messages and most skill text.
- `decision-memory` recognizes only Korean phrases when it reminds the agent to record a
  decision. Recording and search work in any language. Japanese and Chinese text has no spaces
  between words, so related decisions are rarely found automatically. Use `dm.mjs search` there.
- `humanizer-ko` edits Korean text only.

## Documentation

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
