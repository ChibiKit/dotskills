# dotskills

Portable skills, hooks and local memory for coding agents.
One install, four hosts, no required configuration.

dotskills is an engineering toolkit published by ChibiKit. It keeps agent
behavior consistent across machines and stores project knowledge locally.

Most plugin instructions and command output are currently written in Korean.

## Supported hosts

The installer detects which hosts you have and skips the rest. This is what
`dotskills install` sets up in each one:

| Feature | Claude Code | Codex CLI | Antigravity | OpenCode |
|---|---|---|---|---|
| `context-mode` | Replaces large output with a summary | Adds a summary next to the output | Replaces large output with a summary | Replaces large output with a summary |
| `verify-harness`, `blind-audit` | Skill and hooks | Skill and hooks | Skill and hooks | No |
| `maintenance`: worktree cleanup after a push | Yes | Yes | Yes | Yes |
| `maintenance`: temporary-folder cleanup at session start | Yes | Yes | No | No |
| `project-journal`, `modular-build` | Skill and hooks | No | No | No |
| `decision-memory` | Command line | Command line | Command line | Command line |
| Optional: `humanizer-ko`, `master-prompt`, `task-observer` | Yes | Yes | Yes | Yes |
| Optional: `korean-reply`, `parallel-orchestration` | Yes | Yes | No | No |

Because Codex keeps the original output, `context-mode` does not save context
there. The full text is still stored and searchable.

## Before and after

| Task | Before | After |
|---|---|---|
| Read a long test or build log | The log takes up context, up to the host's own limit | The agent gets the errors and a short summary. `dotskills context search` finds the rest |
| Recall a past decision | Search old chats or notes | Decisions recorded with `dm.mjs` are searchable in a local database |
| Start a new Claude Code session | Explain again what was tried | A hook restores the project's `JOURNAL.md`, if it has one |
| Clean up temporary folders | Find and delete them by hand | Old dotskills folders are removed. Protected projects are kept |
| Clean up after a push | Remove merged worktrees by hand | Merged, clean worktrees are removed. Uncertain ones are kept |
| Set up several agents | Edit each host's hook settings | One `install` covers every host it finds, and `uninstall` reverses it |

## What it does

Core plugins are on by default:

| Plugin | Purpose |
|---|---|
| `context-mode` | Stores large command output in a local full-text index and gives the agent a short summary. Needs the engine. |
| `decision-memory` | Records project decisions in local SQLite. |
| `project-journal` | Keeps findings, dead ends and next steps across sessions. |
| `modular-build` | Maintains a module map and flags oversized files. |
| `verify-harness` | Checks that documented commands still match the code. |
| `blind-audit` | Coordinates independent reviews. Stays inactive until a project opts in. |
| `maintenance` | Removes stale temporary folders and merged worktrees. When safety cannot be established, it keeps them. |

Optional plugins are off by default:

| Plugin | Purpose |
|---|---|
| `korean-reply` | Makes the agent answer in Korean. |
| `humanizer-ko` | Edits Korean prose that reads as machine-written. |
| `parallel-orchestration` | Guides splitting work across agents. |
| `master-prompt` | Adds a shared set of working rules to each host's global instructions. |
| `task-observer` | Turns recurring friction into skill improvements. |
| `gortex` | Code graph tools. Downloads a third-party binary from GitHub. |
| `jev` | Sends the text you submit for judgment to an external API. Requires your own key. |

## Five-minute quickstart

You need Git and Node.js 22.5 or later. Rust is only needed when no prebuilt
engine matches your platform and checkout. Without either, the installer sets up
the JavaScript plugins and tells you what is turned off.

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
  "enabledPlugins": { "gortex": "auto", "korean-reply": true },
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

## Architecture

```mermaid
flowchart TB
    install["scripts/install.mjs<br/>finds hosts, copies skills, registers hooks"]
    install --> claude["Claude Code<br/>skills and settings.json"]
    install --> codex["Codex CLI<br/>plugins and hooks.json"]
    install --> agy["Antigravity<br/>skills and hooks.json"]
    install --> open["OpenCode<br/>plugins in opencode.json"]
    claude --> hooks["Shared hook handlers (Node.js)"]
    codex --> hooks
    agy --> hooks
    open --> hooks
    hooks --> engine["Rust engine<br/>context, tmp-clean"]
    engine --> context[("SQLite FTS5<br/>stored command output")]
    dm["dm.mjs (Node.js)"] --> decisions[("SQLite<br/>project decisions")]
```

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
records, and deletes the folder when it ends. This is the output of one run:

<!-- bench:start -->
Environment: Windows x64, Node.js 22.23.4, Rust 1.92.0

| `context-mode` sample | Raw | Summary | Estimated tokens | Reduction |
|---|---:|---:|---:|---:|
| Test log, 2 failures | 24,957 B | 1,618 B | 6,239 → 405 | 93.5% |
| Build log, 1 error | 15,246 B | 887 B | 3,812 → 222 | 94.2% |
| JSON response, 1 bad item | 27,332 B | 1,065 B | 6,833 → 266 | 96.1% |

| Operation | Median | p95 | Runs |
|---|---:|---:|---:|
| `dotskills context search`, 100 stored outputs | 25.1 ms | 29.3 ms | 20 |
| `context-mode` hook, one test log | 95.0 ms | 107.2 ms | 20 |
| `dm.mjs search`, 1,000 decisions | 68.3 ms | 78.6 ms | 20 |
| Session-start hook with the decision brief | 138.4 ms | 170.8 ms | 20 |
| Empty Node.js process, for comparison | 53.2 ms | 109.5 ms | 20 |
| `tmp-clean --dry-run`, 500 folders and 10,000 files | 750.3 ms | 934.6 ms | 5 |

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
 Your databases, journals and settings are kept unless you
pass `--purge-data`.

## Contributing

Open an issue before starting a large change. Pull requests need tests. Run
these before you submit:

```sh
node scripts/test-all.mjs
cargo test --locked --manifest-path engine/Cargo.toml
```

Use synthetic paths and names in fixtures.

## License

[MIT](LICENSE). Third-party material is listed in [NOTICE](NOTICE).
