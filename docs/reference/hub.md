# Hub reference

How specs, issues and review evidence move through `dotskills hub`, as of v2.1.0. For a first walkthrough, see
[dotskills hub](../../README.md#dotskills-hub) in the README. The general options and exit codes are in the
[CLI reference](cli.md).

## Issue workflow

The usual path of an issue is:

```text
Todo -> InProgress -> R1Review -> R1Fix -> R2Pass -> Done
```

`R1Fix` is only needed when the first review finds something. These moves are allowed, and all others are refused with
`invalid_transition`:

| From | To |
|---|---|
| `Todo` | `InProgress`, `Canceled` |
| `InProgress` | `R1Review`, `Todo`, `Canceled` |
| `R1Review` | `R1Fix`, `R2Pass`, `Canceled` |
| `R1Fix` | `R1Review`, `R2Pass`, `Canceled` |
| `R2Pass` | `Done`, `R1Fix` |
| `Canceled` | `Todo` |
| `Done` | - |

`Done` and `Canceled` release the paths claimed for the issue.

## Evidence

Moving to `R2Pass` or `Done` needs evidence that is valid now. A stamp that passed once is not enough.

```sh
dotskills hub stamp --issue <issue-id> --stage R2Pass --sha <commit> --test-cmd "npm test" \
  --test-summary "42 passed" --reviewer <reviewer-model> --author <author-model> --brief-hash <brief_hash>
dotskills hub issue move <issue-id> --to R2Pass
```

`R2Pass` needs a passing `R2Pass` stamp with a commit, a test command and a reviewer other than the named author.
`Done` needs such a stamp, or a passing `DoneProof` stamp. The hub looks at the latest one and checks three things:

1. **Verdict.** No failed check is left open. A failed `R1` review is cleared by a new passing `R1Pass` or `R2Pass` stamp, and a failed
   `R2` review only by a new passing `R2Pass` stamp. `DoneProof` does not replace a failed review.
2. **Commit.** Every later stamp names the same commit. After a new commit, review that commit and stamp it.
3. **Content.** The `briefScopeHash` saved with the stamp equals the hash of the issue as it is now.

If one of them fails, the move is refused with `proof_required`. Record a new stamp after a new review.

### Commits must exist

`--sha` takes 7 to 64 hex digits that are not all zeros. When the working folder or the database is inside a Git repository, the hub asks Git
for the commit object:

- A file, a folder, a tag, a branch name or an unknown ID is refused with `invalid_input` and the reason `unknown_commit`.
- A short SHA is stored in full.
- The moves to `R2Pass` and `Done` look the commits up again. A commit that is gone proves nothing.
- If Git cannot read the repository, the move is refused. The lookup never uses the network.

Outside a Git repository only the format is checked.

The hub does not run your test command. It stores what the reviewer reports.

### What `briefScopeHash` covers

It is the hash of what was reviewed: goal, rules, paths, checks and the content of the linked spec. Progress is left out, so status, assignee,
priority, active claims, check marks and the version number of the spec do not invalidate a review.

It is not the `brief_hash` that `hub brief` prints. That one also changes with progress, and you pass it with `--brief-hash` to make
sure you act on the brief you read.

Stamps recorded before v2.1.0 have no `briefScopeHash`. They stay valid only while neither the issue nor its spec has been
edited since. Otherwise record a new stamp.

## Editing a spec at the same time

Two people or agents can edit one spec. Say which version you read, and the hub refuses to overwrite newer work:

```sh
dotskills hub spec show SPEC-1
dotskills hub spec revise SPEC-1 --note "Add a limit" --add-node node.json --base-version 3
dotskills hub spec approve SPEC-1 --base-version 4 --base-nodes nodes-seen.json
```

| Option | Value |
|---|---|
| `--base-version N` | The `version` of the spec you read. An integer of 1 or more |
| `--base-nodes JSON\|FILE` | A JSON object that maps each node ID to the `updatedAt` you read. Needs `--base-version` |

Both work with `spec revise`, `spec approve` and `spec add-node`. Any other `spec` command refuses them.

- If the version or a named node changed, the command fails with `STALE_BRIEF` and returns `currentVersion`. Read the spec again and repeat
  your change.
- `approve` compares the whole spec. With `--base-nodes`, list every node. An added or deleted node is also a mismatch.
- Edits to a draft that name no version do not raise it. `--base-nodes` finds those edits too.
- Without these options nothing is compared, as before.

There is no `hub node` command. Add a node with `spec add-node`, `--add-node` or `--nodes-json`.
`dotskills hub node --help` lists these ways and the kinds of node.

## Approval

`spec approve` is refused with `open_rule_conflict` while a rule conflict is open. Close it with `spec resolve-conflict`. Nodes added with
`--immutable` cannot be edited or deleted.

## Upgrading the database

The first time v2.0.1 or later opens `hub.sqlite`, it upgrades the schema from version 1 to 2 in one transaction and keeps your
data. This is one way:

- v2.0.0 refuses to open a version 2 file. It fails closed and does not change the file.
- An engine that meets an unknown schema version also refuses to open the file.
- v2.1.0 keeps schema version 2. It only adds the column for `briefScopeHash`.

To be able to go back to v2.0.0, stop everything that uses the hub and copy the files first:

```sh
cp .dotskills/hub.sqlite* <backup-folder>/
```

For a full backup, copy `.dotskills/hub-artifacts/` as well.

## Web page

`dotskills hub serve` opens the page at `http://127.0.0.1:4317/`. It is reachable from this computer only. It is available in English,
한국어, 日本語, 简体中文, 繁體中文, Español, Français and Deutsch. It follows your browser language, and you can change it in the top bar. The
**Guardrails** button edits the [Python guard settings](guardrails.md#settings).

## Error codes

Hub errors are JSON on stderr with a `code` and a `message`, and exit code 1.

| `code` | Meaning and remedy |
|---|---|
| `not_initialized` | There is no database here. Run `dotskills hub init`, or pass `--root` or `--db` |
| `invalid_transition` | The step is not in the table above |
| `proof_required` | The evidence is missing or no longer valid. Review again and add a stamp |
| `claim_conflict` | Another issue owns an overlapping path. Choose other paths or wait until it is released |
| `open_rule_conflict` | Resolve the listed conflicts before you approve |
| `STALE_BRIEF` | Something changed after you read it. Read the brief or the spec again |
| `cycle_detected` | `--needs` would create a cycle |
| `immutable_node` | The rule is permanent |
| `invalid_input` | A value is not accepted. `reason` says why, for example `bad_commit` or `unknown_commit` |
| `invalid_path` | Use paths relative to the repository root, without `..` |
| `budget_too_small` | Raise `--budget-tokens`, or leave out `--strict-budget` |
| `busy` | Another process is writing. Try again |
