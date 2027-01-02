# One project card

Place one UTF-8 `GUIDE.md` next to the root `MODULE_MAP.md`. Keep the detailed
file inventory in the map. Run `dotskills guide init [--root DIR]` once, then
replace each prompt. Existing files are never overwritten. See the
[repository card](../GUIDE.md) for an example. All commands and exit codes are in the
[CLI reference](reference/cli.md).

Use these exact level-two headings, each followed by nonempty text.

- `## Purpose` states who uses the project and why.
- `## Entry points` names the first files to open.
- `## Verification` gives runnable checks.
- `## Invariants` records boundaries changes must preserve.
- `## Common mistakes` pairs recurring errors with their remedies.

`dotskills guide check [--root DIR]` returns 0 for a regular file up to
3,072 bytes inclusive with all five sections, no generated prompts and LEAK_COUNT=0. Invalid cards
return 1. The privacy scanner checks paths, emails, secrets and configured
private terms. Keep uppercase ticket references out of the card as well.
Set PRIVACY_DENY_TERMS to newline-separated private names in your environment.

After `dotskills map index`, use `dotskills map query createScanner --with-guide`.
Text hits gain one line (`Guide: GUIDE.md`) when a regular card exists.
Default output, JSON and empty results stay unchanged. The engine never
reads card contents for this pointer.

## Pull request evals

Run `dotskills eval-gate --base HEAD^ --head HEAD --json` at the
repository root. Defaults compare the head with its first parent. The refs
select paths only. Check out the code to test before running the gate.
Use `--dry-run` to see the selection without launching tests.

Changes under skills/, plugins/, engine/src/hook/, engine/tests/workflow/,
engine/tests/common/, scripts/lib/ or scripts/commands/
and changes to scripts/cli.mjs, scripts/hook-bridge.mjs or scripts/eval-gate.mjs
run the five-host hook, skill, guide and CLI suites together. Plugin changes
also select local tests, and bridge changes exercise in-process hooks.
Rust hook and hook test changes require Cargo and run the workflow hook tests with --locked.
Each of hook_cli, hook_differential and hook_golden must pass at least one test.
Other diffs report `skipped: true`. Counts refer to suites. Each selected test
file must report at least one pass. Retry Node tests with `node --test` followed
by the reported files. A failed suite or unavailable revision returns 1.

## Affected tests

`dotskills test-affected [--base REF] [--head REF] [--root DIR] [--explain] [--json]`
prints the tests a change can reach in Rust, JavaScript, TypeScript and Python
code. It never runs them. Without `--head` it compares the base with the working
tree, including new files. The base defaults to the first parent. It always
covers the whole repository that contains `--root`.

| mode | reason | meaning |
|---|---|---|
| `affected` | `scoped` | Run the listed targets. |
| `none` | `docs_only`, `no_changes`, `scoped` | No test covers the change. `scoped` here means only tests were deleted. |
| `full` | `shared_config_changed` | A manifest, lockfile, runner config, CI workflow, shared helper or fixture changed. |
| `full` | `graph_unreadable` | A manifest or source is not valid, Cargo failed or a symbolic link or submodule could hide an import. |
| `full` | `dynamic_import` | A JavaScript or TypeScript module may be affected and some file calls `import()` or `require()` with a name that is not a plain string, even if the change does not reach that file. |
| `full` | `unknown_change` | No known test covers a changed file, or another language loads the crate. |
| `full` | `git_diff_failed` | The revisions could not be compared. |

`details` lists every file that forced a full run. `commands` holds an argument
list and directory for each runner. It is empty when the graph is unreadable,
so run everything. `--explain` adds the shortest dependency trail to each target.
`totalUnits` counts crates and test files, and is null when unknown. All plans
exit 0. Bad arguments exit 2.

Rust selection uses `cargo metadata` on a temporary copy of the manifests and
covers whole crates. Paths written as string literals count as dependencies,
and documents are selected when a test names them. A Python import computed at
run time, or a JavaScript import of a file that is not in the repository, selects
its tests on every code change in that language. Test files follow the Node test
runner names. In Vitest and Jest packages, names such as `test-*.js` and
`*_test.js` count only when the file imports `node:test`. Files found only
by scanning folders at run time, environment variables and ignored files are not
tracked. Keep a scheduled full run.

## CI template for PR evals

For GitHub Actions, save this template under `.github/workflows/` as a YAML file.
Use a runner with a Node.js version that `engines.node` in `package.json` accepts:
`>=22.16.0 <23 || >=24.0.0`.

```yaml
name: DX eval
on: pull_request
permissions:
  contents: read
jobs:
  eval:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
          persist-credentials: false
          ref: ${{ github.event.pull_request.head.sha }}
      - run: node scripts/cli.mjs eval-gate --base "$BASE" --head "$HEAD" --json
        env:
          BASE: ${{ github.event.pull_request.base.sha }}
          HEAD: ${{ github.event.pull_request.head.sha }}
```
