// Spec studio: list on the left, a typed block editor in the middle, linked issues on the right.

const KINDS = [
  { kind: "Goal", label: "Goals", add: "Add goal" },
  { kind: "Requirement", label: "Requirements", add: "Add requirement" },
  { kind: "Invariant", label: "Invariants", add: "Add invariant" },
  { kind: "AcceptanceCheck", label: "Acceptance checks", add: "Add acceptance check" },
  { kind: "NonGoal", label: "Non-goals", add: "Add non-goal" },
  { kind: "Constraint", label: "Constraints", add: "Add constraint", locks: true },
  { kind: "Decision", label: "Decisions", add: "Add decision", locks: true },
];
const SPEC_STATUSES = ["draft", "review", "approved", "archived"];
const NODE_PRIORITIES = ["p0", "p1", "normal", "low"];
const RESOLUTIONS = [
  { action: "supersede", label: "Supersede Existing", hint: "This spec wins. The older rule is marked superseded." },
  { action: "keep-existing", label: "Keep Existing", hint: "The older rule wins. This spec gives way." },
  { action: "amend", label: "Amend Proposal", hint: "The older rule stays. You rewrite this spec to fit it." },
];

const isOpen = (conflict) => conflict.status === "open";
/** The server blocks approval only for the spec that brought the contradiction. */
const isSource = (conflict, spec) => conflict.sourceSpecId === spec.id;

/** Everything the editor shows. Two equal fingerprints mean there is nothing newer to load. */
const fingerprint = ({ spec, nodes, conflicts }) => JSON.stringify([
  spec.title, spec.northStar, spec.status,
  nodes.map((node) => [node.id, node.title, node.body, node.priority, node.checked, node.superseded, node.position]),
  conflicts.map((conflict) => [conflict.id, conflict.status]),
]);

export function createSpecsView(root, ctx) {
  const { h, api, pick, seg, attempt } = ctx;
  let specs = [];
  let filter = "";
  let detail = null; // { spec, nodes, revisions, linkedIssues, conflicts }
  let wantedId;
  let refreshTimer;

  const listEl = h("ul.spec-list", { "aria-label": "Spec list" });
  const editor = h("article.editor", { "aria-label": "Spec editor" });
  const rail = h("aside.rail", { "aria-label": "Linked issues" });
  const staleBar = h("div.stale-bar", { hidden: true }, "This spec changed somewhere else.",
    h("button.btn", { type: "button", onclick: () => attempt(() => load(wantedId)) }, "Load latest"));

  root.append(
    h("aside.sidebar", null,
      h("div.sidebar-head", null,
        h("input.search", { type: "search", placeholder: "Search specs", "aria-label": "Search specs", oninput: (event) => { filter = event.target.value.toLowerCase(); renderList(); } }),
        h("button.btn.btn-icon", { type: "button", "aria-label": "New spec", onclick: () => newSpec() }, "+")),
      listEl),
    h("div.editor-wrap", null, staleBar, editor),
    rail);

  /* ---------- List and loading ---------- */

  function renderList() {
    const shown = specs.filter((spec) => `${spec.title} ${spec.id}`.toLowerCase().includes(filter));
    listEl.replaceChildren(...shown.map((spec) => h("li", null,
      h("a.spec-item", { href: `#/specs/${seg(spec.id)}`, "aria-current": spec.id === detail?.spec.id ? "true" : undefined },
        h("span.spec-item-title", null, spec.title),
        h("span.spec-item-meta", null, h("span.badge.spec-status", { "data-status": spec.status }, spec.status),
          h("span", null, `v${spec.version}`), spec.nodeCount !== undefined && h("span", null, `${spec.nodeCount} nodes`))))));
    if (!shown.length) listEl.append(h("li.list-empty", null, specs.length ? "No spec matches this search." : "No specs yet."));
  }

  async function refresh() {
    specs = pick(await api("GET", "/api/specs"), "specs");
    renderList();
  }

  function showEmpty(...content) {
    detail = null;
    staleBar.hidden = true;
    rail.replaceChildren();
    editor.replaceChildren(ctx.empty(...content));
    renderList();
  }

  async function show(id) {
    wantedId = id;
    await refresh();
    if (wantedId !== id) return;
    wantedId = id ?? detail?.spec.id ?? specs[0]?.id;
    if (wantedId) return load(wantedId);
    showEmpty("Start with a spec", "A spec is a goal plus typed blocks: requirements, invariants and checks. Issues are generated from it.",
      h("button.btn.btn-primary", { type: "button", onclick: () => newSpec() }, "New spec"));
  }

  async function fetchDetail(id) {
    const [next, conflicts] = await Promise.all([api("GET", `/api/specs/${seg(id)}`), api("GET", `/api/conflicts?specId=${seg(id)}`)]);
    return { ...next, conflicts: pick(conflicts, "conflicts") };
  }

  async function load(id) {
    try {
      const next = await fetchDetail(id);
      if (wantedId !== id) return;
      detail = next;
    } catch (error) {
      if (wantedId === id) showEmpty("This spec could not be loaded", ctx.errorText(error));
      return;
    }
    staleBar.hidden = true;
    renderList();
    renderEditor();
    renderRail();
  }

  const reload = () => Promise.all([load(detail.spec.id), refresh()]);

  /* ---------- New spec: propose first, so a near-duplicate is revised instead of copied ---------- */

  function newSpec() {
    ctx.formDialog({
      title: "New spec",
      submitLabel: "Propose spec",
      fields: [
        { name: "title", label: "Title", required: true },
        { name: "northStar", label: "North Star", type: "textarea", required: true, hint: "The one outcome this spec exists for. Similar specs are checked before anything is created." },
      ],
      onSubmit: async (values) => {
        const proposal = { ...values, createdBy: ctx.HUMAN };
        const result = await api("POST", "/api/specs/propose", proposal);
        if (result.spec && result.action !== "similar_found") return openCreated(result.spec);
        openCompare(proposal, result);
      },
    });
  }

  async function openCreated(spec) {
    ctx.go("specs", spec.id);
    await refresh();
  }

  const specTitle = (id) => specs.find((spec) => spec.id === id)?.title ?? id;

  function openCompare(proposal, { similar }) {
    const ranked = [...similar].sort((a, b) => b.score - a.score);
    const create = async () => {
      // Still a proposal, so the server keeps checking the new spec for rule conflicts.
      const { spec } = await api("POST", "/api/specs/propose", { ...proposal, forceNew: true });
      dialog.close();
      await openCreated(spec);
    };
    const revise = (specId) => attempt(async () => {
      wantedId = specId;
      await load(specId);
      if (!detail) return;
      dialog.close();
      ctx.go("specs", specId);
      openRevise(proposal);
    });
    const dialog = ctx.openDialog({
      title: "Similar specs already exist",
      wide: true,
      content: h("div.compare", null,
        h("section.compare-proposal", null, h("h3", null, "Your proposal"), h("strong", null, proposal.title), h("p", null, proposal.northStar)),
        h("section.compare-list", null,
          h("h3", null, "Closest existing specs"),
          ranked.map((item) => h("article.similar", { "data-spec": item.specId },
            h("div.similar-head", null, h("strong", null, item.title), h("span.badge", null, `${Math.round(item.score * 100)}% similar`)),
            h("p.diff-summary", null, item.diffSummary),
            h("button.btn.btn-primary", { type: "button", onclick: () => revise(item.specId) }, "Revise Existing Spec")))),
        h("div.form-actions", null,
          h("span.muted", null, "Creating a separate spec keeps both active."),
          h("button.btn", { type: "button", onclick: () => attempt(create) }, "Force Create New"))),
    });
  }

  /* ---------- Editor ---------- */

  /** Saves in place, so the cursor stays where the person moved it. */
  async function patchSpec(body) {
    const { spec } = detail;
    Object.assign(spec, body, pick(await api("PATCH", `/api/specs/${seg(spec.id)}`, { ...body, author: ctx.HUMAN }), "spec"));
    if (detail.spec === spec) editor.querySelector(".history").textContent = `v${spec.version} history`;
    await refresh();
  }

  /** A text control that saves when its value is committed and rolls back when the server refuses. */
  function savedText(className, { value, label, required, save }) {
    let saved = value ?? "";
    // A textarea even for titles, because a long title has to wrap. `required` ones hold a single line.
    return h(`textarea.${className}`, {
      value: saved, "aria-label": label, rows: 1, placeholder: label,
      onkeydown: (event) => {
        if (event.key === "Enter" && !event.isComposing && (required || event.ctrlKey || event.metaKey)) { event.preventDefault(); event.target.blur(); }
        if (event.key === "Escape") { event.preventDefault(); event.target.value = saved; event.target.blur(); }
      },
      onchange: async ({ target }) => {
        const next = (required ? target.value.replace(/\s+/g, " ") : target.value).trim();
        if (next === saved) return;
        if (required && !next) { target.value = saved; return; }
        if (await attempt(() => save(next))) saved = next;
        else target.value = saved;
      },
    });
  }

  function renderEditor() {
    const { spec, nodes, conflicts } = detail;
    const open = conflicts.filter((conflict) => isOpen(conflict) && isSource(conflict, spec));
    const incoming = conflicts.filter((conflict) => isOpen(conflict) && !isSource(conflict, spec));
    const scroll = editor.parentElement.scrollTop;
    const checkedNode = document.activeElement.matches(".check") && document.activeElement.closest("[data-node]").dataset.node;
    ctx.setChildren(editor,
      h("div.editor-bar", null,
        h("span.mono.muted", null, spec.id),
        open.length > 0 && h("span.badge.conflict", null, `${open.length} rule ${open.length === 1 ? "conflict" : "conflicts"}`),
        h("div.segmented", { role: "group", "aria-label": "Spec status" }, SPEC_STATUSES.map((status) => {
          const blocked = status === "approved" && spec.status !== "approved" && open.length > 0;
          return h("button", { type: "button", "aria-pressed": String(status === spec.status), disabled: blocked, title: blocked ? "Resolve the open rule conflicts first" : undefined,
            onclick: () => status !== spec.status && attempt(async () => { await patchSpec({ status }); await reload(); }) }, status);
        })),
        h("button.btn.history", { type: "button", onclick: openHistory }, `v${spec.version} history`),
        h("button.btn", { type: "button", onclick: () => openRevise() }, "Revise"),
        h("button.btn.btn-primary", { type: "button", onclick: generateIssues }, "Generate Issues")),
      savedText("spec-title", { value: spec.title, label: "Spec title", required: true, save: (title) => patchSpec({ title }) }),
      h("div.north-star", null, h("span.north-star-label", null, "North Star"),
        savedText("north-star-text", { value: spec.northStar, label: "North Star", save: (northStar) => patchSpec({ northStar }) })),
      renderConflicts(open, incoming, conflicts.filter((conflict) => !isOpen(conflict))),
      KINDS.map((group) => renderGroup(group, nodes.filter((node) => node.kind === group.kind).sort((a, b) => a.position - b.position))));
    editor.parentElement.scrollTop = scroll;
    if (checkedNode) editor.querySelector(`[data-node="${CSS.escape(checkedNode)}"] .check`)?.focus({ preventScroll: true });
  }

  /* ---------- Rule conflicts ---------- */

  function renderConflicts(open, incoming, resolved) {
    if (!detail.conflicts.length) return null;
    return h("section.conflicts", { "aria-label": "Rule conflicts" },
      open.length > 0 && h("p.conflicts-lead", null, h("strong", null, "Approval is blocked."), " Resolve every open rule conflict to approve this spec."),
      open.map(renderConflict),
      incoming.map((conflict) => h("p.muted", null, h("a", { href: `#/specs/${seg(conflict.sourceSpecId)}` }, specTitle(conflict.sourceSpecId)),
        ` contradicts a rule in this spec. Resolve it there: ${conflict.summary}`)),
      resolved.length > 0 && h("details", null, h("summary", null, `${resolved.length} resolved`),
        h("ul.plain", null, resolved.map((conflict) => h("li", null, conflict.summary,
          h("span.muted", null, ` ${RESOLUTIONS.find((item) => item.action === conflict.resolutionAction)?.label ?? conflict.resolutionAction ?? ""}: ${conflict.resolutionNote ?? ""}`))))));
  }

  function renderConflict(conflict) {
    // A rule attached to an issue has no spec to open.
    const target = conflict.targetSpecId
      ? h("a", { href: `#/specs/${seg(conflict.targetSpecId)}` }, specTitle(conflict.targetSpecId))
      : conflict.targetNodeId;
    const source = conflict.sourceNodeId ? detail.nodes.find((node) => node.id === conflict.sourceNodeId) : detail.spec;
    const locked = Boolean(source?.immutable);
    const amended = h("textarea", { rows: 2, required: true, value: (conflict.sourceNodeId ? source?.body : source?.northStar) ?? "" });
    const rewrite = h("label.field", null,
      h("span.field-label", null, conflict.sourceNodeId ? `New details for “${source?.title ?? conflict.sourceNodeId}”` : "New North Star"), amended,
      h("span.hint", null, "This text replaces the current wording and is checked against the rule again."));
    const actions = h("div.conflict-actions");
    const button = (action, label, hint) => h("button.btn", { type: "submit", value: action, title: hint }, label);
    // The rewrite field exists only while amending, so the other choices never send or require it.
    const choose = () => {
      rewrite.remove();
      actions.replaceChildren(...RESOLUTIONS.map(({ action, label, hint }) => action === "amend"
        ? h("button.btn", { type: "button", onclick: startAmend, disabled: locked, title: locked ? "The contradicting block is locked and cannot be rewritten." : hint }, label)
        : button(action, label, hint)));
    };
    const startAmend = () => {
      note.before(rewrite);
      actions.replaceChildren(button("amend", "Save Amended Text"), h("button.btn.btn-quiet", { type: "button", onclick: choose }, "Cancel"));
      amended.focus();
    };
    const note = h("input", { type: "text", required: true, placeholder: "Why is this the right call?", "aria-label": "Resolution note (required)", autocomplete: "off" });
    choose();
    return h("form.conflict-card", {
      "data-conflict": conflict.id,
      onsubmit: (event) => {
        event.preventDefault();
        const action = event.submitter.value;
        const needed = action === "amend" ? [amended, note] : [note];
        const blank = needed.find((field) => !field.value.trim());
        if (blank) { blank.value = ""; blank.reportValidity(); return; }
        attempt(async () => {
          await api("POST", `/api/conflicts/${seg(conflict.id)}/resolve`, { action, note: note.value.trim(), amendedText: action === "amend" ? amended.value.trim() : undefined });
          ctx.toast("Conflict resolved");
          await reload();
        });
      },
    },
    h("p.conflict-summary", null, conflict.summary),
    h("p.muted", null, "Contradicts a rule in ", target),
    note,
    actions);
  }

  /* ---------- Blocks ---------- */

  function renderGroup(group, nodes) {
    const current = nodes.filter((node) => !node.superseded);
    const done = current.filter((node) => node.checked).length;
    const count = group.kind === "AcceptanceCheck" && current.length ? `${done} of ${current.length} passed` : String(current.length);
    const slot = h("div.add-slot");
    const closed = () => slot.replaceChildren(h("button.add-node", { type: "button", onclick: open }, `+ ${group.add}`));
    const open = () => {
      const form = ctx.buildForm({
        submitLabel: group.add,
        fields: [
          { name: "title", label: "Title", required: true },
          { name: "body", label: "Details", type: "textarea", rows: 2 },
          { name: "priority", label: "Priority", type: "select", options: NODE_PRIORITIES, value: "normal", half: true },
          ...(group.locks ? [{ name: "lock", label: "Editing", type: "select", half: true, options: [{ value: "yes", label: "Lock permanently" }, { value: "", label: "Keep editable" }], value: "yes" }] : []),
        ],
        onSubmit: async ({ lock, body = "", ...values }) => {
          await api("POST", `/api/specs/${seg(detail.spec.id)}/nodes`, { kind: group.kind, body, ...values, immutable: lock === "yes", createdBy: ctx.HUMAN });
          await reload();
        },
      });
      form.querySelector(".form-actions").prepend(h("button.btn", { type: "button", onclick: closed }, "Cancel"));
      slot.replaceChildren(form);
      form.querySelector("input").focus();
    };
    closed();
    return h("section.node-group", { "data-kind": group.kind }, h("h3", null, group.label, h("span.count", null, count)), nodes.map(renderNode), slot);
  }

  function renderNode(node) {
    const save = async (body) => {
      await api("PATCH", `/api/nodes/${seg(node.id)}`, body);
      Object.assign(node, body);
      await refresh();
    };
    const readOnly = node.immutable || node.superseded;
    const check = node.kind === "AcceptanceCheck" && h("input.check", {
      type: "checkbox", checked: node.checked, disabled: readOnly, "aria-label": `Passed: ${node.title}`,
      onchange: async ({ target }) => {
        if (await attempt(() => save({ checked: target.checked }))) await attempt(reload);
        else target.checked = !target.checked;
      },
    });
    if (readOnly) {
      return h(node.superseded ? "div.node.is-locked.is-superseded" : "div.node.is-locked", { "data-node": node.id }, check,
        h("div.node-main", null, h("p.node-title", null, node.title), node.body && h("p.node-body", null, node.body)),
        node.superseded && supersededPill(node),
        node.immutable && h("span.badge.lock", { title: "This block is immutable. It cannot be edited or deleted." }, "Locked"));
    }
    return h("div.node", { "data-node": node.id, "data-checked": node.checked ? "true" : undefined }, check,
      h("div.node-main", null,
        savedText("node-title", { value: node.title, label: "Title", required: true, save: (title) => save({ title }) }),
        savedText("node-body", { value: node.body, label: "Add details", save: (body) => save({ body }) })),
      h("select.node-priority", { "aria-label": `Priority of ${node.title}`, "data-priority": node.priority,
        onchange: async ({ target }) => {
          if (await attempt(() => save({ priority: target.value }))) target.dataset.priority = target.value;
          else target.value = node.priority;
        } },
      NODE_PRIORITIES.map((priority) => h("option", { value: priority, selected: priority === node.priority }, priority))),
      h("button.btn.btn-icon.btn-quiet.node-delete", { type: "button", "aria-label": `Delete ${node.title}`, onclick: () => confirmDelete(node) }, "✕"));
  }

  const supersededPill = ({ supersededBy }) => h("span.badge.superseded", { title: "A later decision replaced this block." }, supersededBy ? `Superseded by ${supersededBy}` : "Superseded");

  function confirmDelete(node) {
    const dialog = ctx.openDialog({
      title: "Delete this block?",
      content: [h("p", null, node.title), h("div.form-actions", null,
        h("button.btn", { type: "button", onclick: () => dialog.close() }, "Cancel"),
        h("button.btn.btn-danger", { type: "button", onclick: () => attempt(async () => {
          await api("DELETE", `/api/nodes/${seg(node.id)}`);
          dialog.close();
          await reload();
        }) }, "Delete"))],
    });
  }

  async function generateIssues({ currentTarget: button }) {
    button.disabled = true;
    const before = detail.linkedIssues.length;
    await attempt(async () => {
      await api("POST", `/api/specs/${seg(detail.spec.id)}/generate-issues`, {});
      await reload();
      const created = detail.linkedIssues.length - before;
      ctx.toast(created > 0 ? `${created} ${created === 1 ? "issue" : "issues"} created` : "Every requirement already has an issue");
    });
    button.disabled = false;
  }

  function renderRail() {
    const { linkedIssues } = detail;
    rail.replaceChildren(
      h("h3", null, "Linked issues", h("span.count", null, String(linkedIssues.length))),
      linkedIssues.length
        ? h("ul.linked", null, linkedIssues.map((issue) => h("li", null, h("a", { href: `#/board/${seg(issue.id)}` },
          h("span.linked-top", null, h("span.mono.muted", null, issue.id), ctx.statusBadge(issue.status)),
          h("span", null, issue.title)))))
        : h("p.muted", null, "None yet. Generate Issues creates one Todo issue per requirement."));
  }

  /* ---------- Revisions: record what a discussion changed, and why ---------- */

  function openRevise(proposal = {}) {
    const { spec, nodes } = detail;
    const editable = nodes.filter((node) => !node.immutable && !node.superseded);
    ctx.formDialog({
      title: `Revise ${spec.title}`,
      submitLabel: `Save as v${spec.version + 1}`,
      fields: [
        { name: "note", label: "What did the discussion change, and why?", type: "textarea", rows: 2, required: true },
        { name: "title", label: "Title", required: true, value: proposal.title ?? spec.title },
        { name: "northStar", label: "North Star", type: "textarea", rows: 2, required: true, value: proposal.northStar ?? spec.northStar },
        { name: "nodeId", label: "Block to reword", type: "select", half: true, options: [{ value: "", label: "None" }, ...editable.map((node) => ({ value: node.id, label: node.title }))] },
        { name: "nodeTitle", label: "New wording", half: true },
        { name: "addKind", label: "Kind of new blocks", type: "select", half: true, options: KINDS.map(({ kind }) => kind), value: "Requirement" },
        { name: "addTitles", label: "New blocks", type: "lines", half: true, hint: "One per line." },
      ],
      onSubmit: async ({ note, title, northStar, nodeId, nodeTitle, addKind, addTitles }) => {
        if (Boolean(nodeId) !== Boolean(nodeTitle)) throw new Error("To reword a block, choose the block and enter its new wording.");
        await api("POST", `/api/specs/${seg(spec.id)}/revise`, {
          note, author: ctx.HUMAN,
          title: title === spec.title ? undefined : title,
          northStar: northStar === spec.northStar ? undefined : northStar,
          updateNodes: nodeId ? [{ id: nodeId, title: nodeTitle }] : undefined,
          addNodes: addTitles?.map((text) => ({ kind: addKind, title: text, body: "" })),
        });
        wantedId = spec.id;
        await Promise.all([load(spec.id), refresh()]);
        ctx.toast("Revision recorded");
      },
    });
  }

  function renderSnapshot(snapshot) {
    let value = snapshot;
    if (typeof snapshot === "string") {
      try { value = JSON.parse(snapshot); } catch { return h("pre.code", null, snapshot); }
    }
    if (!Array.isArray(value?.nodes)) return h("pre.code", null, JSON.stringify(value, null, 2));
    const now = new Map(detail.nodes.map((node) => [node.id, node]));
    return h("ul.plain.snapshot", null, value.nodes.map((old) => {
      const node = now.get(old.id) ?? old;
      return h("li", null, h("span.muted", null, old.kind), h("span", null, old.title), node.superseded && supersededPill(node));
    }));
  }

  function openHistory() {
    const revisions = [...detail.revisions].sort((a, b) => b.version - a.version);
    const superseded = detail.nodes.filter((node) => node.superseded);
    ctx.openDrawer({
      title: "Version history",
      content: [
        h("div", null, h("button.btn.btn-primary", { type: "button", onclick: () => openRevise() }, "Record a discussion update")),
        superseded.length > 0 && h("section", null, h("h3", null, "Superseded blocks"),
          h("ul.plain.snapshot", null, superseded.map((node) => h("li", null, h("span.muted", null, node.kind), h("span", null, node.title), supersededPill(node))))),
        revisions.length
          ? h("ol.revisions", null, revisions.map((revision) => h("li", { "data-version": revision.version },
            h("div.revision-head", null, h("strong", null, `v${revision.version}`), h("span", null, revision.author), ctx.timeEl(revision.createdAt)),
            revision.note && h("p", null, revision.note),
            h("details", null, h("summary", null, "Blocks in this version"), renderSnapshot(revision.snapshot)))))
          : ctx.empty("No earlier versions", "A version is recorded each time the spec is revised."),
      ],
    });
  }

  /* ---------- Live updates ---------- */

  // An open rewrite counts even when its button has the focus, or a live update would drop the typed text.
  const isEditing = () => editor.querySelector(".conflict-card textarea")
    || (editor.contains(document.activeElement) && document.activeElement.matches("input:not([type=checkbox]), textarea, select"));

  async function syncLive() {
    await refresh();
    if (!detail) return;
    const shown = detail;
    const next = await fetchDetail(shown.spec.id);
    if (detail !== shown || wantedId !== shown.spec.id) return;
    // Never replace a field under the cursor; offer the newer version instead.
    if (isEditing()) staleBar.hidden = fingerprint(next) === fingerprint(shown);
    else await load(shown.spec.id);
  }

  function onEvent(event) {
    if (root.hidden || !/^(spec|issue|conflict|constraint|linear)\./.test(event.kind)) return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      if (root.hidden) return;
      syncLive().catch(() => {}); // the next event or reconnect tries again
    }, 250);
  }

  return { show, refresh, onEvent, newSpec };
}
