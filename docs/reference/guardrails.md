# Guardrails reference

Two guards of dotskills v2.1.0 refuse work that breaks a rule you set up: `hub-workflow-guard` for projects that use the
hub, and `py-guard` for Python files in Rust projects.

## `hub-workflow-guard`

On by default in v2.1.0. In a project that uses the [hub](hub.md), an agent has to pass four gates. If one is not met, the
hook refuses the call with exit code 2:

| Gate | What has to be true | How to get there |
|---|---|---|
| Issue | The work belongs to a hub issue | `dotskills hub issue create`, then `hub issue move <id> --to InProgress` |
| Spec | The spec of the issue is `approved` | `dotskills hub spec approve <id>` |
| Freshness and sync | The agent works from the current state, not from an outdated brief | `dotskills hub brief <id>`, and read it again after a change |
| Conflict and ownership | The paths do not belong to another issue, and no conflict is open | `dotskills hub claim`, `dotskills hub spec conflicts` |

**Projects without a hub are not affected.** The guard does nothing there, so installing dotskills does not force the hub on you.

The guard coordinates agents. It does not lock files on disk and is not a sandbox.

## `py-guard`

`py-guard` is the Python hook of the `verify-harness` plugin. Agents tend to solve a task in a Rust repository with a quick Python
script, and the script then stays. The guard keeps such a repository in one language until a person decides otherwise.

### What is blocked

Inside a Rust project:

- creating or editing `.py`, `.pyi` and `.pyw` files, also from a shell command or a patch
- inline Python such as `python -c` or a heredoc
- creating a Python project file such as `requirements.txt`, or deleting `Cargo.toml`, to change how the project is classified

Running an existing script is allowed unless you turn on `blockPythonExec`.

### Which project a file belongs to

The guard starts at the file being changed and goes up to the nearest folder with a project file. The working directory does not matter.

| Nearest folder contains | Python files there |
|---|---|
| `Cargo.toml` | Blocked. This is the default for a normal Rust repository |
| `Cargo.toml` and a `pyproject.toml` for maturin or PyO3 | Allowed from v2.1.0. Such a package needs Python files by design |
| `Cargo.toml` and another Python project file | Blocked |
| Only a Python project file, for example `pyproject.toml` or `requirements.txt` | Allowed, even inside a larger Rust repository |
| No project file up to the root | Allowed, except in mode `always` |

### Modes

| `mode` | Effect |
|---|---|
| `off` | Blocks no Python files |
| `rust-only` | Blocks inside Rust projects only |
| `auto` (default) | Like `rust-only`. If `blockPythonExec` is on, it also blocks running Python in folders of an unknown kind |
| `always` | Blocks everywhere |

### Settings

The settings are in `~/.dotskills/py-allow.json`:

```json
{
  "mode": "auto",
  "blockPythonExec": false,
  "allowPaths": ["apps/example-app"],
  "allowModules": []
}
```

| Key | Meaning |
|---|---|
| `mode` | One of the four modes |
| `blockPythonExec` | `true` also blocks running Python. Default: `false` |
| `allowPaths` | Files and folders where Python is allowed. A relative path matches at any depth of the target's path |
| `allowModules` | Module names that `python -m` may run while `blockPythonExec` is on |

You can edit the file yourself, or open `dotskills hub serve` and press **Guardrails**, which edits the same file. If someone else
saved in the meantime, the page reports `settings_changed`, loads the new values and keeps your change for you to save again. If the file is not
valid JSON, the guard blocks Python everywhere until you fix it.

### Agents cannot change the rules

`policy-targets` protects the settings from the agents they apply to. This holds in every mode, including `off`. An agent is refused when it tries to

- edit `py-allow.json`, `config.json` or the installed hooks below `~/.dotskills` and in the host folders
- change variables such as `DOTSKILLS_HOME` or `CODEX_HOME` in a shell command, which would point the hooks to another folder
- write the settings through the API of the hub

The message starts with `error[py-allow-protected]`. The sources of dotskills in your own clone can still be edited.
An agent that needs an exception has to ask you.
