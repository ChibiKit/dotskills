# Deterministic tests at external boundaries

Pass the smallest operations the domain needs into the function under test.
Keep production adapters at the application entry point. A unit test should
run in memory without sleeping, opening files or contacting a service.

| Boundary | In-memory unit test | Real contract to keep |
| --- | --- | --- |
| Clock | Advance a fixed instant across an expiry threshold | Check the system adapter's units and monotonic elapsed time |
| Fs | Map paths to bytes and inject a failed write | Exercise exclusive creation, permissions and rename in a temporary directory |
| Store | Use a map and simulate a conflicting update | Verify constraints, isolation and rollback against the production DB engine in a disposable database |
| Http | Queue responses and record requests | Send traffic through the real client to a loopback server and check headers, encoding and timeout behavior |

Run shared examples against both adapters. For example, after a second exclusive
create fails, both implementations must still return the first bytes. Keep real
FS, DB and HTTP integration contract tests in CI even when all in-memory tests
pass. A fake can agree with the domain while both disagree with the real system.

## Shrink and replay

Generate valid inputs by construction. Reset fakes for every trial, including
each shrinking step. On failure retain the smallest failing input, property,
runner version and reproduction command in a safe test artifact. Print a fixed
seed and the extra replay data the runner needs. If the project offers
`--replay <artifact>`, make it restore those values and run just that property.
This flag belongs to the project wrapper. Use these native mechanisms directly
when there is no wrapper.

- Rust proptest — keep the minimized case and the persisted regression seed.
  Rerun the filtered cargo test with its regression file available.
- Python Hypothesis — keep the falsifying example as an `@example`. Enable
  `print_blob=True` for a version-specific `@reproduce_failure` or record the
  fixed `--hypothesis-seed` used by pytest.
- TypeScript fast-check — print the seed and shrink path from the failed run.
  Pass both as `{ seed, path }` to the same property and arbitraries.

Verify the replay fails before the fix, passes after it, and keep the minimized
case as a regression alongside fresh generated trials.
