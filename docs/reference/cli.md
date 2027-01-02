# CLI reference

Every `dotskills` command, its options and its exit codes, as of v2.1.0. See also the
[hub](hub.md), [guardrails](guardrails.md) and [troubleshooting](troubleshooting.md) pages.

## Two ways to run it

| How you start it | What handles the command |
|---|---|
| `node scripts/cli.mjs <command>` in the clone, or `dotskills` after `npm link` | The Node.js CLI. It checks the arguments and starts the engine for the commands that need it |
| `~/.dotskills/bin/dotskills` | The Rust engine. It runs `hub`, `context`, `tmp-clean` and `map` itself and passes the other commands below to the Node.js CLI, except `dm` |

Start `dm` with the Node.js CLI, or run
`node ~/.dotskills/decision-memory/scripts/dm.mjs` directly.

`context`, `tmp-clean`, `hub`, `map index` and `map query` need the engine. Everything else, including
`map check`, runs on Node.js alone.

## Help

Add `--help` or `-h` to any command. Help exits 0, changes nothing and works without the engine.

```sh
dotskills --help
dotskills hub --help
dotskills hub spec --help
dotskills hub issue --help
dotskills hub node --help      # the blocks of a spec
```

`dotskills` without a command prints the same text as `dotskills --help` and also exits 0. `dotskills --version`
prints the version.

After `dm search` and `context search`, `-h` is a search word. Use `--help` there.

## Exit codes

| Code | Meaning |
|---:|---|
| 0 | Success, or help was printed. `dotskills` without a command prints the help too |
| 1 | The command ran and failed: a check found a problem, a file could not be written, the engine is missing |
| 2 | The command was written wrongly: unknown command, unknown option, missing subcommand, argument or value |

- `dotskills hub`, `map`, `context`, `dm`, `guide`, `enable` and `disable` need a subcommand or a name. Without one they exit 2.
- `hub` has one exception. If a required option is left out, for example `--stage` for `hub stamp`, the hub itself refuses the command: JSON with
  the code `missing_argument` on stderr, exit code 1. An option without its value exits 2 as usual.
- Usage errors name the wrong part and print the usage on stderr. They are found before anything is changed.
- `install` also exits 2 when `config.json` is invalid. It changes nothing in that case.
- `test-affected` exits 0 for every plan, including a full run. Read `mode` to see what it chose.
- Commands that reach the engine return the engine's own exit code.

The engine, for example `~/.dotskills/bin/dotskills`, has its own argument checks. When you start it directly, it exits 2 without a message if there is
no command or the command is unknown. A wrong `hub` command or option is reported as JSON on stderr with exit code 1, `context` ignores options it does not know, and its help is shorter.

## Output language

Help, errors and reports from the Node.js CLI and from `dm` are in English by default and also available in Korean.

```sh
DOTSKILLS_LANG=ko dotskills doctor      # POSIX shells
```

```powershell
$env:DOTSKILLS_LANG = "ko"; dotskills doctor
```

The first value that is set decides: `DOTSKILLS_LANG`, `LC_ALL`, `LC_MESSAGES`, `LANG`, then the language of the operating
system. Only `en` and `ko` have translations. Any other language gives English. The language never changes an
exit code or JSON keys.

Some text is not translated yet and stays in Korean: the progress lines of `install`, parts of `uninstall`, and
messages that come from the engine or from `map check`. The web page of the hub has its own setting with
[eight languages](hub.md#web-page).

## Install and maintain

### `install`

```text
dotskills install [--with a,b] [--without c] [--host NAME] [--dry-run] [--force]
```

Installs the enabled plugins, the hooks and the engine for the agents found on this computer.

| Option | Effect |
|---|---|
| `--with a,b` | Also enables these plugins for this run |
| `--without c` | Leaves these plugins out of this run |
| `--host NAME` | Only `claude`, `codex`, `antigravity`, `opencode` or `grok` |
| `--dry-run` | Shows what would change and writes nothing |
| `--force` | Overwrites installed files that are newer than this copy, and builds the engine from source instead of using the prebuilt one |
| `--skip-gortex-download` | Does not download the optional `gortex` binary |
| `--prune-project-rules` | Lets `master-prompt` remove the sections listed as `projectRuleHeadings` in `<dotHome>/state/local.json` from the global instruction files. Move them to the project yourself |
| `--restore-prev-engine --reason TEXT` | Goes back to the previous engine. Takes no other option |

See [how the engine is installed](troubleshooting.md#engine-installation).

### `uninstall`

```text
dotskills uninstall [--dry-run] [--purge-data]
```

Removes only the files and registrations that the installer placed, and the engine build folder `<dotHome>/build`. Files you
changed are kept and listed. Decisions, work log and settings stay unless you add `--purge-data`, which deletes the
whole data folder. `<dotHome>` is `~/.dotskills`, or the folder in `DOTSKILLS_HOME`.

`--purge-data` is refused when there is no installation list, when another home uses the same folder, when
the folder contains your home, the temporary folder or the working folder, and when it is a Git repository.

### `doctor`

```text
dotskills doctor [--json] [--discover | --instructions]
```

Checks settings, hosts, engine, installed files, hooks and plugins. Exits 1 if a check fails. Warnings do not fail.

| Option | Effect |
|---|---|
| `--json` | Prints the result as JSON |
| `--discover` | Searches this computer again for hosts and repositories |
| `--instructions` | Checks only the global instruction files and writes nothing. Not together with `--discover` |

### `instructions`

```text
dotskills instructions [--dry-run] [--only R1,R2]
dotskills instructions --apply --only R1,R2 --plan HASH
dotskills instructions --restore ID
```

Previews the cleanup of the global instruction files. `--apply` needs the IDs and the plan hash from the preview, and asks again
in an interactive terminal. If a file changed since the preview, nothing is written and the command
reports `PLAN_STALE`. `--restore` exits 1 if it left a file alone because you edited it after applying.

### `enable` and `disable`

```text
dotskills enable <plugin>
dotskills disable <plugin>
```

`enable` records the choice. Run `dotskills install` to apply it. `disable` also removes the files and registrations of the
plugin. Each takes exactly one name. An unknown name exits 2 and lists the valid ones.

### `migrate` and `hook-mode`

```text
dotskills migrate [--dry-run | --apply | --rollback ID] [--json]
dotskills hook-mode [js | rust]
```

`migrate` moves settings and state from an older version and writes nothing without `--apply`. `hook-mode` shows or changes
what handles the decision hooks. The default is `js`.

## Specs and issues

### `hub`

```text
dotskills hub <command> [--root DIR | --db FILE] [--json]
```

The commands are `init`, `next`, `recall`, `pregate`, `spec`, `issue`, `claim`, `stamp`, `artifact`, `brief`, `checkpoint`, `guard-check`, `event`,
`import-linear` and `serve`. The [hub page](hub.md) explains the workflow and the rules behind them.
`guard-check` is called by the hooks and exits 2 when it refuses a tool call.

- `next [--srpt] [--claim --agent NAME]` shows the next issue that can start now, or claims it in the same transaction.
- `recall --query TEXT` searches the hub, `JOURNAL.md` and decision memory. `brief --issue ID --delta [--since SEQ]` shows only what changed.
- `pregate --issue ID [--repo DIR] [--base SHA]` checks every commit since the base for files outside the issue and for secrets. It then runs the
  verification command of the issue with your privileges, so use it only for issues and repositories you trust.

### `worker`

```text
dotskills worker config --host HOST --profile full|isolated|minimal [--server NAME]... [--skill PATH]... [--guards FILE]
```

Prints the launch plan of a worker as JSON and starts nothing. `guardsBound` is `false` until `--guards` names a command for every required guard.

## Project map and tests

### `map`

```text
dotskills map index [--root DIR] [--db FILE]
dotskills map query <keywords...> [--root DIR] [--db FILE] [--limit N] [--json] [--with-guide]
dotskills map check [--root DIR] [--recursive] [--strict]
```

`query` returns three results by default. `--limit` takes 1 to 100. `check` compares `MODULE_MAP.md` with the files on disk and
exits 1 if they differ. `--recursive` also checks maps in subfolders. `--strict` also fails on files of an unknown type.

### `guide`

```text
dotskills guide init [--root DIR]
dotskills guide check [--root DIR]
```

Creates and checks the project card `GUIDE.md`. See [One project card](../guide.md#one-project-card).

### `test-affected`

```text
dotskills test-affected [--base REF] [--head REF] [--root DIR] [--explain] [--json]
```

Lists the tests a change can reach and runs nothing. See [Affected tests](../guide.md#affected-tests).

### `eval-gate`

```text
dotskills eval-gate [--base REF] [--head REF] [--dry-run] [--json]
```

Runs the hook, skill, guide and CLI suites of dotskills when a commit touches them. Exits 1 if a suite fails. See
[Pull request evals](../guide.md#pull-request-evals).

## Stored output and temporary folders

### `context`

```text
dotskills context search <query> [--run ID] [--limit N] [--json]
dotskills context stats [--json]
dotskills context prune [--max-age-hours N] [--json]
```

Searches, counts and deletes the command output that `context-mode` stored. `context hook` exists for the agents and
reads its event from standard input.

### `tmp-clean`

```text
dotskills tmp-clean [--dry-run] [--json] [--auto] [--root DIR]... [--prefix TEXT]... [--protect DIR]... [--days N] [--config FILE] [--now TIME]
dotskills tmp-clean --list-prefixes | --list-protected | --check-protect DIR
```

Deletes old temporary folders left by agents and tests. Start with `--dry-run`. `--days` must be 1 or more, and `--now` takes an
RFC 3339 time.

## Decisions

### `dm`

```text
dm add decision|correction|verification|failure|pending --text TEXT [options]
dm search <query> [--limit N] [--kind KIND] [--all]
dm show <number | correction:number>...
dm supersede --old NUMBER (--by NUMBER | --text TEXT)
dm grade <number> <grade> [--scope SCOPE]
dm check [--json]
dm brief [--max-bytes N]
dm list-pending
dm close <id>
dm project
```

Records and searches the decisions of a project. Every command also takes `--cwd DIR` and, except `project`, `--project ID` and
`--db FILE`. The grades are `normal`, `critical`, `security` and `destructive`. Words after `--` are always text, never options.
`dm --help` lists the options of `add`.
