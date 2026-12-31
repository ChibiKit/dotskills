<!-- Modified by dotskills from the upstream SKILL.md; see ../SOURCE.md. -->

## Local rules (dotskills install)

- Removed from this install: hook installation and the auto-run design hook, `live`, `generate`, `live-server`/`live-inject`, the CDP attach (`detect --cdp`, any `--remote-debugging-port`), and the bundled subagent definitions. The engine binary still contains those verbs; never call them. If a reference still mentions one, skip that step and say so in the report.
- Engine location: the engine is cached in `IMPECCABLE_HOME`, or `~/.impeccable` when it is not set. On a PC where the system drive must not be written to, check that `IMPECCABLE_HOME` points elsewhere before the first run; if it is not set, ask the user instead of running the launcher.
- Both launchers verify every engine candidate, including `IMPECCABLE_BIN`, by sha256 before every run against `scripts/engine-checksums.txt` for the pinned engine (`scripts/VERSION`) (fail closed); it does not search `PATH` or the current directory for an engine. Windows checksum and download tools use absolute paths in System32; the sh checksum tool uses fixed absolute paths in /usr/bin or /bin. The binary is not stored in this repository.
- Use only when the user asks for a design check, critique, audit, or UI work. Read-only commands first: `detect --json <source dirs or URL>`; exit 2 means findings.
- Apps: scan the source and use screenshots from the desktop-automation skill. Rendered-contrast rules need a URL, so say when they did not run.
- A project's own design system (e.g. a deliberate cream or serif palette) is a user decision: record intent through `.impeccable/critique/ignore.md` with a reason, never silently suppress a rule.
- Updates come through `dotskills install`. Ignore `UPDATE_AVAILABLE` and do not run `impeccable update` or `npx impeccable update`; they would overwrite these rules.
- Company references: when the user names a company to design like, or asks about a known company's design system, read [reference/brand-references.md](brand-references.md) first.
