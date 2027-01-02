// Guardrails: a dialog for py-allow.json, which holds the py-guard exceptions and the hub-workflow-guard switches. The hooks read the file on every call, so a save applies at once.
import { label, number, tr } from "./i18n.js";

const URL = "/api/guardrails";
/** From the loosest to the strictest. The same names as `Mode` in guardrails.rs. */
const MODES = ["off", "rust-only", "auto", "always"];
const MAX_PATHS = 200; // the limits of guardrails.rs, which counts characters, not UTF-16 units
const MAX_PATH_CHARS = 1024;
/** In the order the hook checks them. The same names as `Gates` in workflow/config.rs. */
const GATES = ["issue", "spec", "freshness", "conflict"];
const CONTROL = /\p{Cc}/u;

/** Puts the edits made since `base` was read on top of `latest`. */
function merge(base, mine, latest) {
  const pick = (name) => (mine[name] === base[name] ? latest[name] : mine[name]);
  const added = mine.allowPaths.filter((path) => !base.allowPaths.includes(path) && !latest.allowPaths.includes(path));
  const kept = latest.allowPaths.filter((path) => mine.allowPaths.includes(path) || !base.allowPaths.includes(path));
  return { mode: pick("mode"), blockPythonExec: pick("blockPythonExec"), allowPaths: [...kept, ...added] };
}

/** The same for the hub switches, one by one. A switch nobody touched here follows the other window. */
function mergeSwitches(base, mine, latest) {
  const pick = (read) => (read(mine) === read(base) ? read(latest) : read(mine));
  return { enabled: pick((guard) => guard.enabled), gates: Object.fromEntries(GATES.map((gate) => [gate, pick((guard) => guard.gates[gate])])) };
}

/** The hub-workflow-guard switches. A server from before them sends no value: then the panel is read-only and nothing is sent back. */
function switches(ctx, saved) {
  const { h, setChildren } = ctx;
  const known = Boolean(saved);
  const text = (name) => label("guardrails.workflow", name);
  const box = (name, checked) => h("input", { type: "checkbox", name, checked, disabled: !known });
  const enabled = box("workflowEnabled", saved?.enabled ?? false);
  const gates = Object.fromEntries(GATES.map((gate) => [gate, box(`workflow-${gate}`, saved?.gates[gate] ?? false)]));
  const state = h("p.hint", { role: "status" });
  /** Turning the hook off keeps the choices below it. */
  const draw = () => {
    for (const input of Object.values(gates)) input.disabled = !known || !enabled.checked;
    const lines = !known ? ["unsupported"] : !enabled.checked ? ["disabled"] : ["active", ...(gates.issue.checked ? [] : ["noTarget"]), "unverified"];
    setChildren(state, lines.map((line) => h("span.guard-line", null, text(line))));
  };
  const row = (input, name, hint) => h("label.guard-mode", null, input, h("span", null, h("span.field-label", null, text(name)), hint && h("span.hint", null, text(hint))));
  draw();
  return {
    panel: h("fieldset.guard-modes", { onchange: draw },
      h("legend.field-label", null, text("title")),
      h("p.muted", null, text("intro")),
      row(enabled, "enabled"), state,
      GATES.map((gate) => row(gates[gate], gate, gate === "conflict" && "ownershipHint")),
      h("p.hint", null, text("globalScope"), " ", text("noHub"), " ", text("override"))),
    draw,
    read: () => (known ? { enabled: enabled.checked, gates: Object.fromEntries(GATES.map((gate) => [gate, gates[gate].checked])) } : undefined),
    write: (guard) => {
      enabled.checked = guard.enabled;
      for (const gate of GATES) gates[gate].checked = guard.gates[gate];
    },
  };
}

export function createGuardrails(ctx) {
  const { h, setChildren, api, attempt, toast, openDialog, errorLine, exclusive, problem } = ctx;
  const refuse = (reason, vars) => { throw problem(label("errorDetail", reason, vars)); };

  function content(saved, close) {
    let base = saved; // what the edits are compared with and saved over
    let paths = [...saved.allowPaths];
    const list = h("ul.guard-paths");
    const entry = h("input", { type: "text", id: "guard-path", placeholder: "apps/example-app", autocomplete: "off", spellcheck: "false" });
    const runs = h("input", { type: "checkbox", name: "blockPythonExec", checked: saved.blockPythonExec });
    const hub = switches(ctx, saved.hubWorkflowGuard);
    const failure = errorLine();
    const once = exclusive(failure);

    const draw = () => setChildren(list, paths.length === 0 && h("li.muted", null, tr("guardrails.noPaths")), paths.map((path) =>
      h("li", null, h("code.grow", null, path),
        h("button.btn.btn-quiet", { type: "button", "aria-label": tr("guardrails.removePath", { path }), onclick: () => { paths.splice(paths.indexOf(path), 1); draw(); entry.focus(); } }, tr("guardrails.remove")))));
    /** A path that cannot be saved stays in the field, whole, with the reason below. */
    const add = () => {
      const path = entry.value.trim();
      const count = [...path].length;
      if (count > MAX_PATH_CHARS) refuse("guardrails_path_too_long", { maxChars: number(MAX_PATH_CHARS), count: number(count) });
      if (CONTROL.test(path)) refuse("guardrails_path_control");
      if (path && !paths.includes(path)) {
        if (paths.length >= MAX_PATHS) refuse("guardrails_too_many_paths", { maxPaths: number(MAX_PATHS), count: number(paths.length + 1) });
        paths.push(path);
      }
      entry.value = "";
      draw();
      entry.focus();
    };
    draw();
    const addEntry = () => once(async () => add());

    const form = h("form.form", {
      onsubmit: (event) => {
        event.preventDefault();
        once(async () => {
          if (entry.value.trim()) add(); // typed, but Add was not pressed
          const mine = { mode: form.querySelector('input[name="mode"]:checked').value, blockPythonExec: runs.checked, allowPaths: paths };
          const workflow = hub.read();
          // Locked until the answer, so the dialog never shows a choice that was not sent. After add(): it draws new buttons.
          const fields = [...form.querySelectorAll("input:enabled, button:enabled")];
          for (const field of fields) field.disabled = true;
          try {
            await api("PUT", URL, { ...mine, ...(workflow && { hubWorkflowGuard: workflow }), baseVersion: base.version });
          } catch (failure) {
            if (failure.code !== "settings_changed") throw failure;
            const latest = await api("GET", URL);
            const merged = merge(base, mine, latest);
            if (workflow && latest.hubWorkflowGuard) hub.write(mergeSwitches(base.hubWorkflowGuard, workflow, latest.hubWorkflowGuard));
            base = latest;
            paths = merged.allowPaths;
            runs.checked = merged.blockPythonExec;
            form.querySelector(`input[name="mode"][value="${merged.mode}"]`).checked = true;
            draw();
            throw problem(tr("guardrails.merged"));
          } finally {
            for (const field of fields) field.disabled = false;
            hub.draw();
          }
          toast(tr("guardrails.saved"));
          close();
        });
      },
    },
    h("fieldset.guard-modes", null, h("legend.field-label", null, tr("guardrails.python")),
      h("p.muted", null, tr("guardrails.intro")),
      h("div.guard-modes", { role: "radiogroup", "aria-label": tr("guardrails.mode") }, h("span.field-label", null, tr("guardrails.mode")), MODES.map((mode) =>
        h("label.guard-mode", null, h("input", { type: "radio", name: "mode", value: mode, checked: mode === saved.mode }),
          h("span", null, h("span.field-label", null, label("guardrailsMode", mode)), h("span.hint", null, label("guardrailsHint", mode)))))),
      h("label.guard-mode", null, runs,
        h("span", null, h("span.field-label", null, tr("guardrails.runs")), h("span.hint", null, tr("guardrails.runsHint")))),
      h("div.field", null,
        h("label.field-label", { for: "guard-path" }, tr("guardrails.paths")),
        h("span.hint", null, tr("guardrails.pathsHint")),
        list,
        h("div.guard-add", { onkeydown: (event) => { if (event.key === "Enter" && event.target === entry && !event.isComposing) { event.preventDefault(); addEntry(); } } },
          entry, h("button.btn", { type: "button", onclick: addEntry }, tr("guardrails.add"))))),
    hub.panel,
    h("p.hint.grow", null, tr("guardrails.file", { path: saved.configPath })),
    failure,
    h("div.form-actions", null, h("button.btn.btn-primary", { type: "submit" }, tr("guardrails.save"))));
    return form;
  }

  return {
    /** Nothing opens when the settings cannot be read: saving over them would erase what the person wrote. */
    open: () => attempt(async () => {
      const saved = await api("GET", URL);
      if (document.querySelector("dialog[open]")) return; // pressed twice
      const dialog = openDialog({ title: tr("guardrails.title"), content: content(saved, () => dialog.close()) });
      dialog.querySelector('input[name="mode"]:checked').focus();
    }),
  };
}
