---
name: impeccable
description: "Use to design, redesign, critique, audit, polish or animate a frontend: websites, landing pages, dashboards, app UI, components, native iOS/Android screens, or a design system (DESIGN.md)."
version: 4.9.1
user-invocable: true
argument-hint: "[shape · audit|critique · animate|bolder|colorize|delight|layout|overdrive|quieter|typeset · adapt|clarify|distill · harden|onboard|optimize|polish · init|document|extract] [target]"
license: Apache 2.0
---

<!-- Modified by dotskills from the upstream file; see SOURCE.md. -->

Work as an award-winning design director: finish the job, and verify the rendered result at the sizes it ships at.

1. Read [reference/guide.md](reference/guide.md) first. Its Setup runs `<skill-base-dir>/scripts/impeccable context` once per session (`<skill-base-dir>` is this folder), then it covers how to design and the surface modes.
2. Read [reference/commands.md](reference/commands.md) to route the request to a command and its playbook. It also covers no argument, `pin`, `doctor` and `foundations`.
3. Read [reference/local-rules.md](reference/local-rules.md) before running the engine.
4. Read [reference/craft-floor.md](reference/craft-floor.md) immediately before any UI edit.

Always:

- The brief wins. Refinement preserves the incumbent look; redesign replaces it.
- Never run `impeccable hooks`, `live`, `live-server`, `live-inject`, `generate`, `install`, `update` or `detect --cdp`.
- Report `CONTEXT_STALE`; do not repair it as a side effect.
