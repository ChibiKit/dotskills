// Guardrails: a dialog for the py-guard exceptions in py-allow.json. The hook reads the file on every call, so a save applies at once.
import { label, tr } from "./i18n.js";

const URL = "/api/guardrails";
/** From the loosest to the strictest. The same names as `Mode` in guardrails.rs. */
const MODES = ["off", "rust-only", "auto", "always"];
const MAX_PATH_CHARS = 1024; // MAX_PATH_CHARS of guardrails.rs

export function createGuardrails(ctx) {
  const { h, setChildren, api, attempt, toast, openDialog, errorLine, exclusive } = ctx;

  function content(saved, close) {
    const paths = [...saved.allowPaths];
    const list = h("ul.guard-paths");
    const entry = h("input", { type: "text", id: "guard-path", placeholder: "apps/example-app", maxlength: MAX_PATH_CHARS, autocomplete: "off", spellcheck: "false" });
    const runs = h("input", { type: "checkbox", name: "blockPythonExec", checked: saved.blockPythonExec });
    const failure = errorLine();
    const once = exclusive(failure);

    const draw = () => setChildren(list, paths.length === 0 && h("li.muted", null, tr("guardrails.noPaths")), paths.map((path) =>
      h("li", null, h("code.grow", null, path),
        h("button.btn.btn-quiet", { type: "button", "aria-label": tr("guardrails.removePath", { path }), onclick: () => { paths.splice(paths.indexOf(path), 1); draw(); entry.focus(); } }, tr("guardrails.remove")))));
    const add = () => {
      const path = entry.value.trim();
      if (path && !paths.includes(path)) paths.push(path);
      entry.value = "";
      draw();
      entry.focus();
    };
    draw();

    const form = h("form.form", {
      onsubmit: (event) => {
        event.preventDefault();
        once(async () => {
          if (entry.value.trim()) add(); // typed, but Add was not pressed
          const mode = form.querySelector('input[name="mode"]:checked').value;
          // Locked until the answer, so the dialog never shows a choice that was not sent. After add(): it draws new buttons.
          const fields = [...form.querySelectorAll("input:enabled, button:enabled")];
          for (const field of fields) field.disabled = true;
          try {
            await api("PUT", URL, { mode, blockPythonExec: runs.checked, allowPaths: paths });
          } finally {
            for (const field of fields) field.disabled = false;
          }
          toast(tr("guardrails.saved"));
          close();
        });
      },
    },
    h("p.muted", null, tr("guardrails.intro")),
    h("fieldset.guard-modes", null, h("legend.field-label", null, tr("guardrails.mode")), MODES.map((mode) =>
      h("label.guard-mode", null, h("input", { type: "radio", name: "mode", value: mode, checked: mode === saved.mode }),
        h("span", null, h("span.field-label", null, label("guardrailsMode", mode)), h("span.hint", null, label("guardrailsHint", mode)))))),
    h("label.guard-mode", null, runs,
      h("span", null, h("span.field-label", null, tr("guardrails.runs")), h("span.hint", null, tr("guardrails.runsHint")))),
    h("div.field", null,
      h("label.field-label", { for: "guard-path" }, tr("guardrails.paths")),
      h("span.hint", null, tr("guardrails.pathsHint")),
      list,
      h("div.guard-add", { onkeydown: (event) => { if (event.key === "Enter" && event.target === entry && !event.isComposing) { event.preventDefault(); add(); } } },
        entry, h("button.btn", { type: "button", onclick: add }, tr("guardrails.add")))),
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
