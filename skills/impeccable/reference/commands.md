<!-- Modified by dotskills from the upstream SKILL.md; see ../SOURCE.md. -->

## Commands

| Command | Category | Description | Reference |
|---|---|---|---|
| `craft [feature]` | Build | Deprecated alias for an ordinary new-work request | [reference/craft.md](craft.md) |
| `shape [feature]` | Build | Plan UX/UI before writing code | [reference/shape.md](shape.md) |
| `init` | Build | Capture durable product context in PRODUCT.md | [reference/init.md](init.md) |
| `document` | Build | Generate DESIGN.md from existing project code | [reference/document.md](document.md) |
| `extract [target]` | Build | Pull reusable tokens and components into design system | [reference/extract.md](extract.md) |
| `critique [target]` | Evaluate | UX design review with heuristic scoring | [reference/critique.md](critique.md) |
| `audit [target]` | Evaluate | Technical quality checks (a11y, perf, responsive) | [reference/audit.md](audit.md) · native: [reference/audit.native.md](audit.native.md) |
| `polish [target]` | Refine | Final quality pass before shipping | [reference/polish.md](polish.md) |
| `bolder [target]` | Refine | Amplify safe or bland designs | [reference/bolder.md](bolder.md) |
| `quieter [target]` | Refine | Tone down aggressive or overstimulating designs | [reference/quieter.md](quieter.md) |
| `distill [target]` | Refine | Strip to essence, remove complexity | [reference/distill.md](distill.md) |
| `harden [target]` | Refine | Production-ready: errors, i18n, edge cases | [reference/harden.md](harden.md) |
| `onboard [target]` | Refine | Design first-run flows, empty states, activation | [reference/onboard.md](onboard.md) |
| `animate [target]` | Enhance | Add purposeful animations and motion | [reference/animate.md](animate.md) |
| `colorize [target]` | Enhance | Add strategic color to monochromatic UIs | [reference/colorize.md](colorize.md) |
| `typeset [target]` | Enhance | Improve typography hierarchy and fonts | [reference/typeset.md](typeset.md) |
| `layout [target]` | Enhance | Fix spacing, rhythm, and visual hierarchy | [reference/layout.md](layout.md) |
| `delight [target]` | Enhance | Add personality and memorable touches | [reference/delight.md](delight.md) |
| `overdrive [target]` | Enhance | Push past conventional limits | [reference/overdrive.md](overdrive.md) |
| `clarify [target]` | Fix | Improve UX copy, labels, and error messages | [reference/clarify.md](clarify.md) |
| `adapt [target]` | Fix | Adapt for different devices and screen sizes | [reference/adapt.md](adapt.md) · native: [reference/adapt.native.md](adapt.native.md) |
| `optimize [target]` | Fix | Diagnose and fix UI performance | [reference/optimize.md](optimize.md) |

Routing:

- **No argument:** read [routing.md](routing.md) and present its context-aware menu; never auto-run a command.
- **Explicit or clearly implied request to run a command:** load its reference (native variant on native platforms) and follow it. Ask once if two commands fit.
- **Workflow or command-selection question:** read [Workflow questions](routing.md#workflow-questions).
- **Otherwise:** treat the request as general design work. Missing PRODUCT.md routes a new surface or replacement world through init, then new-work; a narrow refinement of existing code proceeds on the incumbent implementation as `impeccable context` directs, offering init afterward rather than blocking on it.
- `teach` aliases `init`. `craft` is a deprecated alias for ordinary new-work and adds nothing. `shape` owns task discovery, then enters new-work only for visual-world and surface-concept decisions.

After init writes PRODUCT.md, resume without rerunning `impeccable context`; init loads the native platform reference itself when the platform it recorded is `ios`, `android`, or `adaptive`.

**Pin / Unpin:** `.claude/skills/impeccable/scripts/impeccable pin <pin|unpin> <command>` creates or removes a standalone `/<command>` shortcut. Report the script's result concisely; relay stderr verbatim on error.

**Hooks, live, generate:** removed in this install. Do not run `impeccable hooks`, `live`, `live-server`, `live-inject`, `generate`, `install`, or `detect --cdp`, and do not write to any `settings.json`, `hooks.json`, or entry/CSP file for them. See [local-rules.md](local-rules.md).

**Doctor:** `/impeccable doctor` reports and repairs drift between this project's Impeccable artifacts (PRODUCT.md, DESIGN.md and its sidecar, config, surface briefs, the hook) and what this version reads. Load [reference/doctor.md](doctor.md) when the user invokes it, or when they ask what is out of date, stale, or needs refreshing. A `CONTEXT_STALE` directive in Setup's output is the cheap subset of the same report; act on it there per its own instructions rather than running doctor unasked.

**Foundations:** `/impeccable foundations` runs `.claude/skills/impeccable/scripts/impeccable foundations` and walks the user through the product-foundations roadmap (secrets, 404 page, icons, CI and more); `/impeccable foundations <id>` fixes that one item. Load [reference/foundations.md](foundations.md) when the user invokes it.

**Never repair drift as a side effect of a design task.** A `CONTEXT_STALE` finding is reported, not acted on, unless the user asks. The one exception is a finding marked `auto`, which the next write to that file performs anyway.
