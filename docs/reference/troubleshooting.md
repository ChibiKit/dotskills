# Troubleshooting

Start with these two commands. The second one writes nothing.

```sh
dotskills doctor
dotskills doctor --instructions
```

`doctor` names each failed check and the command that repairs it. Options and exit codes are in the [CLI reference](cli.md).

## Engine installation

The engine is a Rust program. `context-mode`, `tmp-clean`, `hub`, `map index` and `map query` need it. The other core
plugins run on Node.js alone.

`dotskills install` gets the engine in this order:

1. **Prebuilt.** Releases from v2.1.0 provide engines for Windows, macOS and Linux. `engine/prebuilt.json` in the clone pins the version, the
   download address and the SHA-256 of each file. The installer checks the download against that value.
2. **Built from source.** If no prebuilt engine fits, the installer builds one with Cargo. This needs [Rust](https://rustup.rs).
3. **No engine.** Without Cargo, the installation finishes with the Node.js plugins only and says so. An engine installed earlier stays.

A prebuilt engine is not used when

- there is none for your operating system and processor
- the sources in `engine/` differ from the release, for example because you edited them
- the download fails or its SHA-256 is different

To use your own mirror, set `DOTSKILLS_ENGINE_PREBUILT` to an HTTPS address or a local folder with the release files. The SHA-256 is still
checked.

### Build from source on purpose

```sh
dotskills install --force
```

`--force` skips the prebuilt engine and builds it again. It also overwrites installed files that are newer than your clone. Check with
`--dry-run` first if you edited any.

Cargo's output goes to `<dotHome>/build/engine`, or to `CARGO_TARGET_DIR` if you set it. `<dotHome>` is `~/.dotskills`, or the folder in
`DOTSKILLS_HOME`.

### Go back to the previous engine

```sh
dotskills install --restore-prev-engine --reason "why"
```

## Uninstalling

`dotskills uninstall` removes what the installer placed and the build folder `<dotHome>/build`. Your decisions, work log and settings stay. Add
`--purge-data` to delete them too. Files you changed are kept and listed. `--dry-run` shows the result first.

## Several hosts on one computer

### OpenCode: hooks do not run

- The installer needs an existing `opencode.json` in `~/.config/opencode`, or in `OPENCODE_CONFIG_DIR`. Create one that contains `{}` and run
  `dotskills install` again.
- The installer registers its plugin folders under the `plugins` key and removes its old `context-mode` entry from the `plugin` key. Your own
  entries under both keys are kept.
- The same folder is registered once, even if it was written with different upper and lower case or through a link.

### Linked settings and skills

- If a settings file is a symbolic link, the installer changes the file behind it and keeps the link.
- Large shared skills such as `impeccable` are stored once in `<dotHome>/shared-skills`. The skill folders of the hosts link to it. Windows uses a
  directory junction, which needs no administrator rights.
- Uninstalling removes the link, not the folder behind it, as long as another host still uses it. If a different link is already in that
  place, the installer leaves it alone and tells you.

### Claude Code and Grok CLI together

Grok CLI also reads the hooks and the global instructions of Claude Code.

- **Hooks.** Session start is handled once, by the registration for Grok. The copy that Grok runs from the Claude Code settings returns nothing.
- **Instructions.** A rule that is in both `~/.claude/CLAUDE.md` and `~/.grok/AGENTS.md` is read twice. `dotskills doctor --instructions` lists such
  duplicates, and `dotskills instructions` previews the cleanup.
- **Trust.** In interactive sessions Grok CLI runs hooks only in folders you trust. Run `/hooks-trust` once per project.

## Common errors

| Message or code | Cause | What to do |
|---|---|---|
| `Unknown option` or `Unknown command`, exit code 2 | The command was written wrongly. Nothing was changed | Add `--help` to the command |
| `The native engine needed by dotskills ... is not installed` | The command needs the engine | Run `dotskills install` |
| `The native engine could not be run` | The file is damaged or made for another system | Run `dotskills install` to replace it |
| `engine version mismatch` | The engine does not match the version in `package.json` | Update the clone and run `dotskills install` again |
| `tier-engine-locked` | A running session uses the engine | Close the sessions that use it and install again |
| `not_initialized` | The folder has no hub database | Run `dotskills hub init`, or pass `--root` |
| `unsupported hub schema_version` | The database was written by a different version | Use the newer version. See [upgrading the database](hub.md#upgrading-the-database) |
| `proof_required` | The evidence is missing or outdated | See [evidence](hub.md#evidence) |
| `unknown_commit` | `--sha` is not a commit of this repository | Commit first and pass the SHA from `git rev-parse HEAD` |
| `STALE_BRIEF` | The issue or the spec changed after you read it | Read it again and repeat the command |
| `PLAN_STALE` | An instruction file changed after the preview | Run `dotskills instructions` again and use the new hash |
| `error[py-ban]` | A Python file in a Rust project | See [`py-guard`](guardrails.md#py-guard) |
| `error[py-exec-ban]` | Running Python is blocked by `blockPythonExec` | Add the path to `allowPaths`, or turn the setting off |
| `error[py-allow-protected]` | An agent tried to change the guard | Edit the settings [yourself](guardrails.md#settings) |

The other error codes of the hub are in the [hub reference](hub.md#error-codes).

## Node.js version

dotskills needs Node.js `>=22.16.0 <23 || >=24.0.0`. Node.js 23 lacks the SQLite full-text search that `decision-memory` uses.

## The output is in the wrong language

Set `DOTSKILLS_LANG` to `en` or `ko`. See [output language](cli.md#output-language). It does not change the language your agent answers in. For
that, see [Reply Language](../../README.md#reply-language).
