// Spec studio: list on the left, a typed block editor in the middle, linked issues on the right.
import { fold, label, number, tr, trn } from "./i18n.js";
import { clashText, comparison, revisionNote } from "./messages.js";

const KINDS = [
  { kind: "Goal" }, { kind: "Requirement" }, { kind: "Invariant" }, { kind: "AcceptanceCheck" }, { kind: "NonGoal" },
  { kind: "Constraint", locks: true }, { kind: "Decision", locks: true },
];
const SPEC_STATUSES = ["draft", "review", "approved", "archived"];
const NODE_PRIORITIES = ["p0", "p1", "normal", "low"];
const RESOLUTIONS = ["supersede", "keep-existing", "amend"];

const isOpen = (conflict) => conflict.status === "open";
/** The server blocks approval only for the spec that brought the contradiction. */
const isSource = (conflict, spec) => conflict.sourceSpecId === spec.id;

/** Everything the editor shows. Two equal fingerprints mean there is nothing newer to load. */
const fingerprint = ({ spec, nodes, conflicts }) => JSON.stringify([
  spec.title, spec.northStar, spec.status,
  nodes.map((node) => [node.id, node.title, node.body, node.priority, node.checked, node.superseded, node.position]),
  conflicts.map((conflict) => [conflict.id, conflict.status]),
]);

/** The browser keeps only \n in a text field, so a stored text is compared with the field this way. */
const inField = (text) => text.replace(/\r\n?/g, "\n");
/** When each block was last changed. The server compares it with the block it has now. */
const stampsOf = (nodes) => Object.fromEntries(nodes.map((node) => [node.id, node.updatedAt]));

export function createSpecsView(root, ctx) {
  const { h, api, pick, seg, attempt } = ctx;
  let specs = [];
  let filter = "";
  let detail = null; // { spec, nodes, revisions, linkedIssues, conflicts }
  let wantedId;
  let pending; // the newest answer that could not be drawn because of an open edit
  let stale = false; // whether `pending` differs from what the editor shows
  let listsAsked = 0; // the list is numbered like the details below
  let listTaken = 0;
  // Detail requests are numbered in the order they are sent, so an answer older than one already taken is dropped.
  let detailReqSeq = 0;
  let takenSeq = 0;
  // What a person typed on a conflict card and has not sent or cancelled, by conflict id. It outlives every redraw.
  const drafts = new Map();
  const heldTexts = new Map(); // spec id and field -> text that was not saved because the spec had changed somewhere else
  const writes = new Map(); // spec id -> its newest write, which the next one waits for
  const bases = new Map(); // spec id -> what the editor shows, { version, nodes: block id -> `updatedAt` }, which goes with every write
  const edits = new Map(); // text field -> the number of its newest edit; equal texts are still different edits
  let editSeq = 0;
  let texts = []; // the saved-in-place fields on the page: { key, el, isDirty, commit, drop }
  const addForms = new Map(); // node kind -> the open "add block" form of the spec on the page

  const listEl = h("ul.spec-list", { "aria-label": tr("specs.list") });
  const editor = h("article.editor", { "aria-label": tr("specs.editor") });
  const rail = h("aside.rail", { "aria-label": tr("specs.linked") });
  const staleText = h("span", null, tr("specs.stale"));
  const unsavedText = h("span", null, tr("specs.unsaved"));
  const saveMine = h("button.btn", { type: "button", onclick: () => attempt(saveHeld) }, tr("specs.saveMine"));
  // The bar keeps the focus in the field while it is pressed: leaving the field would save it before the click arrives.
  const staleBar = h("div.stale-bar", { hidden: true, onmousedown: (event) => event.preventDefault() }, staleText, unsavedText,
    h("button.btn", { type: "button", onclick: () => attempt(loadLatest) }, tr("specs.loadLatest")), saveMine);
  editor.addEventListener("input", () => { if (!staleBar.hidden) syncBar(); });

  root.append(
    h("aside.sidebar", null,
      h("div.sidebar-head", null,
        h("input.search", { type: "search", placeholder: tr("specs.search"), "aria-label": tr("specs.search"), oninput: (event) => { filter = fold(event.target.value); renderList(); } }),
        h("button.btn.btn-icon", { type: "button", "aria-label": tr("action.newSpec"), onclick: () => newSpec() }, "+")),
      listEl),
    h("div.editor-wrap", null, staleBar, editor),
    rail);

  /* ---------- List and loading ---------- */

  function renderList() {
    const shown = specs.filter((spec) => fold(`${spec.title} ${spec.id}`).includes(filter));
    ctx.redraw(listEl, [shown, specs.length, detail?.spec.id], () => drawList(shown));
  }

  function drawList(shown) {
    listEl.replaceChildren(...shown.map((spec) => h("li", null,
      h("a.spec-item", { href: `#/specs/${seg(spec.id)}`, "data-key": `spec:${spec.id}`, "aria-current": spec.id === detail?.spec.id ? "true" : undefined },
        h("span.spec-item-title", null, spec.title),
        h("span.spec-item-meta", null, h("span.badge.spec-status", { "data-status": spec.status }, label("specStatus", spec.status)),
          h("span", null, `v${spec.version}`), spec.nodeCount !== undefined && h("span", null, trn("specs.nodes", spec.nodeCount)))))));
    if (!shown.length) listEl.append(h("li.list-empty", null, specs.length ? tr("specs.noMatch") : tr("specs.none")));
  }

  async function refresh() {
    const asked = ++listsAsked;
    const next = pick(await api("GET", "/api/specs"), "specs");
    if (asked < listTaken) return;
    listTaken = asked;
    specs = next;
    renderList();
  }

  function showEmpty(...content) {
    detail = null;
    texts = [];
    addForms.clear();
    settle();
    ctx.redraw(rail, null, () => rail.replaceChildren());
    editor.replaceChildren(ctx.empty(...content));
    renderList();
  }

  async function show(id) {
    try {
      await open(id);
    } catch (error) {
      live.soon();
      throw error;
    }
  }

  async function open(id) {
    wantedId = id;
    await refresh();
    if (wantedId !== id) return;
    wantedId = id ?? detail?.spec.id ?? specs[0]?.id;
    if (wantedId) return load(wantedId);
    showEmpty(tr("specs.empty"), tr("specs.emptyHint"),
      h("button.btn.btn-primary", { type: "button", onclick: () => newSpec() }, tr("action.newSpec")));
  }

  /** `take` answers whether this response is still the newest one for the wanted spec, and claims it if so. */
  async function fetchDetail(id) {
    const seq = ++detailReqSeq;
    const take = () => {
      if (wantedId !== id || seq < takenSeq) return false;
      takenSeq = seq;
      return true;
    };
    try {
      const [next, conflicts] = await Promise.all([api("GET", `/api/specs/${seg(id)}`), api("GET", `/api/conflicts?specId=${seg(id)}`)]);
      return { take, next: { ...next, conflicts: pick(conflicts, "conflicts") } };
    } catch (error) {
      return { take, error };
    }
  }

  async function load(id) {
    const { take, next, error } = await fetchDetail(id);
    if (!take()) return;
    const sameSpec = detail?.spec.id === id;
    if (error) {
      if (sameSpec && error.code !== "not_found") throw error; // keep what is on the page
      showEmpty(tr("specs.loadFailed"), ctx.errorText(error), ctx.retryButton(() => load(id)));
    } else if (sameSpec && unsaved()) hold(next);
    else render(next);
  }

  /** What the editor shows is as new as this answer. While a write is on its way the version follows from the write, so a change that slipped in between is still refused. */
  function showsVersion({ spec, nodes }) {
    if (!writes.has(spec.id)) bases.set(spec.id, { version: spec.version, nodes: stampsOf(nodes) });
  }

  function render(next) {
    if (detail?.spec.id !== next.spec.id) addForms.clear();
    detail = next;
    showsVersion(next);
    renderList();
    renderEditor();
    renderRail();
    settle();
  }

  /** Reads the spec again after a change made here. The change is saved already, so a failed read is tried again instead of reported. */
  async function reload(id) {
    try {
      await Promise.all([load(id), refresh()]);
    } catch {
      live.soon();
    }
  }

  /* ---------- Edits that meet a change from somewhere else ---------- */

  const unsaved = () => texts.some((field) => field.isDirty());

  function syncBar() {
    const dirty = unsaved();
    staleBar.hidden = !stale && !texts.some((field) => heldTexts.has(field.key));
    staleText.hidden = !stale;
    unsavedText.hidden = saveMine.hidden = !dirty;
  }

  function settle() {
    pending = undefined;
    stale = false;
    syncBar();
  }

  /** Leaves the editor as it is and brings only what surrounds it up to date: linked issues, history and version. */
  function hold(next) {
    pending = next;
    stale = fingerprint(next) !== fingerprint(detail);
    if (!stale) showsVersion(next);
    Object.assign(detail, { revisions: next.revisions, linkedIssues: next.linkedIssues });
    detail.spec.version = next.spec.version;
    showVersion();
    renderRail();
    syncBar();
  }

  const showVersion = () => ctx.setChildren(editor.querySelector(".history"), tr("specs.history", { version: detail.spec.version }));

  /** After an own save, what looked newer may be the same text. */
  function recheck() {
    if (pending && fingerprint(pending) === fingerprint(detail)) settle();
  }

  async function loadLatest() {
    const id = wantedId;
    const { take, next, error } = await fetchDetail(id);
    if (!take()) return;
    if (error) throw error;
    for (const field of texts) field.drop();
    render(next);
  }

  /** The person read the notice and chose their own text, so it goes on top of the version the notice was about. Another spec may be opened meanwhile. */
  async function saveHeld() {
    const { id } = detail.spec;
    if (pending && pending.spec.version >= bases.get(id).version) bases.set(id, { version: pending.spec.version, nodes: stampsOf(pending.nodes) });
    let refused = false;
    for (const field of texts.filter((item) => item.isDirty())) if (!await field.commit()) refused = true;
    if (!refused) await reload(id);
  }

  /* ---------- New spec: propose first, so a near-duplicate is revised instead of copied ---------- */

  const newSpec = () => ctx.openOnce(() => {
    const create = ctx.creation();
    ctx.formDialog({
      title: tr("action.newSpec"),
      submitLabel: tr("specs.propose"),
      fields: [
        { name: "title", label: tr("field.title"), required: true },
        { name: "northStar", label: tr("field.northStar"), type: "textarea", required: true, hint: tr("specs.northStarHint") },
      ],
      onSubmit: async (values) => {
        const proposal = { ...values, createdBy: ctx.HUMAN };
        const result = await create("/api/specs/propose", proposal);
        // Saved: the router reads the list again, and a failure there must not offer the same form.
        if (result.spec && result.action !== "similar_found") ctx.go("specs", result.spec.id);
        else openCompare(proposal, result);
      },
    });
  });

  const specTitle = (id) => specs.find((spec) => spec.id === id)?.title ?? id;

  function openCompare(proposal, { similar }) {
    const ranked = [...similar].sort((a, b) => b.score - a.score);
    const send = ctx.creation();
    const create = async () => {
      // Still a proposal, so the server keeps checking the new spec for rule conflicts.
      const { spec } = await send("/api/specs/propose", { ...proposal, forceNew: true });
      dialog.close();
      ctx.go("specs", spec.id);
    };
    const revise = async (specId) => {
      wantedId = specId;
      const { take, next, error } = await fetchDetail(specId);
      if (!take()) return;
      if (error) throw error;
      render(next);
      dialog.close();
      ctx.go("specs", specId);
      await openRevise(proposal);
    };
    const problemLine = ctx.errorLine();
    const once = ctx.exclusive(problemLine);
    const dialog = ctx.openDialog({
      title: tr("compare.title"),
      wide: true,
      content: h("div.compare", null,
        h("section.compare-proposal", null, h("h3", null, tr("compare.proposal")), h("strong", null, proposal.title), h("p", null, proposal.northStar)),
        h("section.compare-list", null,
          h("h3", null, tr("compare.closest")),
          ranked.map((item) => h("article.similar", { "data-spec": item.specId },
            h("div.similar-head", null, h("strong", null, item.title), h("span.badge", null, tr("compare.score", { percent: Math.round(item.score * 100) }))),
            h("p.diff-summary", null, comparison(item)),
            h("button.btn.btn-primary", { type: "button", onclick: () => once(() => revise(item.specId)) }, tr("compare.revise"))))),
        problemLine,
        h("div.form-actions", null,
          h("span.muted", null, tr("compare.note")),
          h("button.btn", { type: "button", onclick: () => once(create) }, tr("compare.create")))),
    });
  }

  /* ---------- Editor ---------- */

  /**
   * Writes to one spec and its blocks reach the server one at a time, in the order they were made: a slow one cannot undo a newer one,
   * and each names the version the one before it made. The server refuses it when somebody else changed something in between.
   */
  async function inTurn(specId, send) {
    const write = (writes.get(specId) ?? Promise.resolve()).then(send, send);
    writes.set(specId, write);
    const settleLane = () => { if (writes.get(specId) === write) writes.delete(specId); };
    try {
      const reply = await write;
      // A read sent before this answer may still hold the older value. The caller asks for a new one.
      if (detail?.spec.id === specId && wantedId === specId) takenSeq = ++detailReqSeq;
      return reply;
    } finally {
      settleLane();
      live.soon();
    }
  }

  /** Waits for the writes already on their way, so that what is opened next starts from their result. */
  const settled = (specId) => writes.get(specId)?.catch(() => {});

  /** What a write names as seen. `ids` are the blocks it relies on; "all" is for an approval, which covers every block. */
  const seen = ({ version, nodes }, ids) => ({ baseVersion: version, baseNodes: ids === "all" ? nodes : ids && Object.fromEntries(ids.map((id) => [id, nodes[id]])) });

  /**
   * A write that names its version makes exactly the next one. When a live read has already brought the editor further, the editor's base stays.
   * `stamp` is the block as the server has it now.
   */
  function wrote(specId, { baseVersion }, stamp) {
    const base = bases.get(specId);
    if (base.version === baseVersion) bases.set(specId, { version: baseVersion + 1, nodes: { ...base.nodes, ...stamp } });
  }

  async function patch(specId, address, body, { ids, stamp } = {}) {
    try {
      return await inTurn(specId, async () => {
        const base = seen(bases.get(specId), ids);
        const reply = await api("PATCH", address, { ...body, ...base });
        wrote(specId, base, stamp?.(reply));
        return reply;
      });
    } catch (error) {
      if (error.code !== "STALE_BRIEF") throw error;
      await live.now(); // what was in the way arrives before the notice, so the bar can offer it at once
      throw ctx.problem(tr("specs.stale"));
    }
  }

  /** Saves in place, so the cursor stays where the person moved it. `spec` is the one the field was made for, not the one on the page now. */
  async function patchSpec(spec, field, value) {
    const reply = pick(await patch(spec.id, `/api/specs/${seg(spec.id)}`, { [field]: value, author: ctx.HUMAN }, { ids: value === "approved" && field === "status" ? "all" : undefined }), "spec");
    // Only what was sent: anything else in the reply is a change from somewhere else that the editor does not show yet.
    Object.assign(spec, { [field]: value, version: Math.max(spec.version, reply.version) });
    if (detail?.spec === spec) { showVersion(); recheck(); }
  }

  /**
   * A text control that saves when its value is committed. Text the server did not take stays in the field and brings up the bar.
   * While a newer version waits, it saves nothing by itself: the person chooses between the two in the bar.
   * A field that still holds the text it was filled with is not an edit, even where `typed` would tidy that text.
   */
  function savedText(className, { key, value, label, required, save }) {
    let saved = value ?? ""; // what the server has
    let sent = saved; // the newest value on its way there
    let dropped = false; // "Load latest" gave this text up, so nothing may bring it back
    const typed = () => (required ? el.value.replace(/\s+/g, " ").trim() : el.value.trim() && el.value);
    const holds = (text) => el.value === inField(text) || typed() === text;
    const keep = (text) => { if (!dropped) heldTexts.set(key, text); };
    /** Answers whether the server has the text, or is still being sent it. */
    const commit = async () => {
      const next = typed();
      if (holds(sent)) return true;
      if (required && !next) { el.value = sent; return true; }
      sent = next;
      const edit = ++editSeq;
      edits.set(key, edit);
      const taken = await attempt(() => save(next));
      if (taken) {
        saved = next;
        if (holds(saved)) heldTexts.delete(key);
      } else if (edits.get(key) === edit) { // an older refusal says nothing about what was sent after it
        sent = saved;
        // The page may have been drawn again, or show another spec, since the text was sent.
        const shown = texts.find((field) => field.key === key);
        if (shown && !shown.isDirty()) shown.el.value = el.value;
        keep((shown?.el ?? el).value);
        fitHeights();
      }
      recheck();
      syncBar();
      return taken;
    };
    // A textarea even for titles, because a long title has to wrap. `required` ones hold a single line.
    const el = h(`textarea.${className}`, {
      value: heldTexts.get(key) ?? saved, "aria-label": label, rows: 1, placeholder: label, "data-key": key,
      onkeydown: (event) => {
        if (event.key === "Enter" && !event.isComposing && (required || event.ctrlKey || event.metaKey)) { event.preventDefault(); el.blur(); }
        if (event.key === "Escape") { event.preventDefault(); el.value = sent; heldTexts.delete(key); syncBar(); el.blur(); }
      },
      onchange: () => {
        if (dropped) return; // the browser reports the change when the field leaves the page
        if (staleBar.hidden) return commit();
        if (holds(sent)) heldTexts.delete(key);
        else keep(el.value);
        syncBar();
      },
    });
    texts.push({ key, el, commit, isDirty: () => !holds(saved), drop: () => { dropped = true; heldTexts.delete(key); } });
    return el;
  }

  /** Firefox and Safari do not grow a text field with its text (`field-sizing`), so its height is set here. An empty field keeps the height the stylesheet gives it. */
  function fitHeights(fields = [...editor.querySelectorAll("textarea")]) {
    const fixed = fields.filter((el) => getComputedStyle(el).fieldSizing !== "content");
    if (!fixed.length) return;
    const pane = editor.parentElement, top = pane.scrollTop;
    for (const el of fixed) el.style.height = "";
    const heights = fixed.map((el) => (el.value && el.scrollHeight ? `${el.scrollHeight + el.offsetHeight - el.clientHeight}px` : ""));
    fixed.forEach((el, index) => { el.style.height = heights[index]; });
    pane.scrollTop = top; // a field that was short for a moment may have moved the page
  }
  for (const type of ["input", "focusin", "focusout"]) editor.addEventListener(type, ({ target }) => { if (target.matches("textarea")) fitHeights([target]); });
  // A narrower column wraps the text again, and a hidden view has no heights to measure.
  let fittedWidth = 0;
  new ResizeObserver(([{ contentRect: { width } }]) => {
    if (width === fittedWidth) return;
    fittedWidth = width;
    requestAnimationFrame(() => fitHeights());
  }).observe(editor);

  function renderEditor() {
    texts = [];
    const back = editor.contains(document.activeElement) ? ctx.keepFocus() : undefined;
    const { spec, nodes, conflicts } = detail;
    const open = conflicts.filter((conflict) => isOpen(conflict) && isSource(conflict, spec));
    const incoming = conflicts.filter((conflict) => isOpen(conflict) && !isSource(conflict, spec));
    const scroll = editor.parentElement.scrollTop;
    ctx.setChildren(editor,
      h("div.editor-bar", null,
        h("span.mono.muted", null, spec.id),
        open.length > 0 && h("span.badge.conflict", null, trn("conflict.count", open.length)),
        h("div.segmented", { role: "group", "aria-label": tr("specs.status") }, SPEC_STATUSES.map((status) => {
          const blocked = status === "approved" && spec.status !== "approved" && open.length > 0;
          return h("button", { type: "button", "data-key": `status:${status}`, "aria-pressed": String(status === spec.status), disabled: blocked, title: blocked ? tr("conflict.resolveFirst") : undefined,
            onclick: () => status !== spec.status && attempt(async () => { await patchSpec(spec, "status", status); await reload(spec.id); }) }, label("specStatus", status));
        })),
        h("button.btn.history", { type: "button", onclick: openHistory }, tr("specs.history", { version: spec.version })),
        h("button.btn", { type: "button", onclick: () => openRevise() }, tr("specs.revise")),
        h("button.btn.btn-primary", { type: "button", onclick: generateIssues }, tr("specs.generate"))),
      savedText("spec-title", { key: `${spec.id}:title`, value: spec.title, label: tr("specs.title"), required: true, save: (title) => patchSpec(spec, "title", title) }),
      h("div.north-star", null, h("span.north-star-label", null, tr("field.northStar")),
        savedText("north-star-text", { key: `${spec.id}:northStar`, value: spec.northStar, label: tr("field.northStar"), save: (northStar) => patchSpec(spec, "northStar", northStar) })),
      renderConflicts(open, incoming, conflicts.filter((conflict) => !isOpen(conflict))),
      KINDS.map((group) => renderGroup(group, nodes.filter((node) => node.kind === group.kind).sort((a, b) => a.position - b.position))));
    fitHeights();
    editor.parentElement.scrollTop = scroll;
    back?.();
  }

  /* ---------- Rule conflicts ---------- */

  function renderConflicts(open, incoming, resolved) {
    if (!detail.conflicts.length) return null;
    return h("section.conflicts", { "aria-label": tr("conflict.section") },
      open.length > 0 && h("p.conflicts-lead", null, h("strong", null, tr("conflict.blocked")), " ", tr("conflict.blockedHint")),
      open.map(renderConflict),
      incoming.map((conflict) => h("p.muted", null, h("a", { href: `#/specs/${seg(conflict.sourceSpecId)}` }, specTitle(conflict.sourceSpecId)),
        ": ", tr("conflict.incoming", { summary: clashText(conflict.clash, conflict.summary) }))),
      resolved.length > 0 && h("details", null, h("summary", null, tr("conflict.resolved", { count: number(resolved.length) })),
        h("ul.plain", null, resolved.map((conflict) => h("li", null, clashText(conflict.clash, conflict.summary),
          h("span.muted", null, " ", label("resolution", conflict.resolutionAction ?? ""), `: ${conflict.resolutionNote ?? ""}`))))));
  }

  function renderConflict(conflict) {
    const specId = detail.spec.id;
    // A rule attached to an issue has no spec to open.
    const target = conflict.targetSpecId
      ? h("a", { href: `#/specs/${seg(conflict.targetSpecId)}` }, specTitle(conflict.targetSpecId))
      : conflict.targetNodeId;
    const source = conflict.sourceNodeId ? detail.nodes.find((node) => node.id === conflict.sourceNodeId) : detail.spec;
    const locked = Boolean(source?.immutable);
    const original = (conflict.sourceNodeId ? source?.body : source?.northStar) ?? "";
    const draft = drafts.get(conflict.id) ?? {};
    const keep = (change) => drafts.set(conflict.id, Object.assign(draft, change));
    const amended = h("textarea", { "data-key": `${conflict.id}:text`, rows: 2, required: true, value: draft.amended ?? original, oninput: () => keep({ amended: amended.value }) });
    // Built each time it opens, because a detached field would miss a language change. The typed text lives in `amended`.
    const rewriteField = () => h("label.field", null,
      h("span.field-label", null, conflict.sourceNodeId ? tr("conflict.newDetails", { title: source?.title ?? conflict.sourceNodeId }) : tr("conflict.newNorthStar")), amended,
      h("span.hint", null, tr("conflict.rewriteHint")));
    let rewrite;
    const actions = h("div.conflict-actions");
    // No submit button: Enter in the note must not choose between two opposite decisions.
    const button = (action, text, hint) => h("button.btn", { type: "button", onclick: () => resolve(action), title: hint }, text);
    // The rewrite field exists only while amending, so the other choices never send or require it.
    const choose = () => {
      rewrite?.remove();
      rewrite = undefined;
      actions.replaceChildren(...RESOLUTIONS.map((action) => action === "amend"
        ? h("button.btn", { type: "button", onclick: startAmend, disabled: locked, title: locked ? tr("conflict.locked") : label("resolutionHint", action) }, label("resolution", action))
        : button(action, label("resolution", action), label("resolutionHint", action))));
    };
    const cancelAmend = () => {
      keep({ amending: false, amended: undefined });
      amended.value = original;
      choose();
    };
    const showAmend = () => {
      rewrite = rewriteField();
      note.before(rewrite);
      actions.replaceChildren(button("amend", tr("conflict.saveAmended")), h("button.btn.btn-quiet", { type: "button", onclick: cancelAmend }, tr("action.cancel")));
    };
    const startAmend = () => {
      keep({ amending: true });
      showAmend();
      amended.focus();
    };
    const note = h("input", { type: "text", "data-key": `${conflict.id}:note`, required: true, value: draft.note ?? "", oninput: () => keep({ note: note.value }), placeholder: tr("conflict.notePlaceholder"), "aria-label": tr("conflict.note"), autocomplete: "off" });
    let sending = false;
    async function resolve(action) {
      const needed = action === "amend" ? [amended, note] : [note];
      const blank = needed.find((field) => !field.value.trim());
      if (blank) { blank.value = ""; blank.reportValidity(); return; }
      if (sending) return;
      sending = true;
      await attempt(async () => {
        await api("POST", `/api/conflicts/${seg(conflict.id)}/resolve`, { action, note: note.value.trim(), amendedText: action === "amend" ? amended.value.trim() : undefined });
        drafts.delete(conflict.id);
        ctx.toast(tr("conflict.done"));
        await reload(specId);
      });
      sending = false;
    }
    choose();
    const card = h("form.conflict-card", { "data-conflict": conflict.id, onsubmit: (event) => event.preventDefault() },
    h("p.conflict-summary", null, clashText(conflict.clash, conflict.summary)),
    h("p.muted", null, tr("conflict.target"), ": ", target),
    note,
    actions);
    if (draft.amending && !locked) showAmend();
    return card;
  }

  /* ---------- Blocks ---------- */

  function renderGroup(group, nodes) {
    const current = nodes.filter((node) => !node.superseded);
    const done = current.filter((node) => node.checked).length;
    const count = group.kind === "AcceptanceCheck" && current.length ? tr("node.passed", { done: number(done), total: number(current.length) }) : String(current.length);
    const slot = h("div.add-slot");
    const addButton = () => h("button.add-node", { type: "button", onclick: openForm }, "+ ", label("nodeAdd", group.kind));
    // Redrawing keeps an open form and moves it into the newer slot, so the slot is looked up when it is needed.
    const fillSlot = (content) => editor.querySelector(`[data-kind="${group.kind}"] .add-slot`).replaceChildren(content);
    const openForm = () => {
      const specId = detail.spec.id;
      const create = ctx.creation();
      const close = () => {
        if (addForms.get(group.kind) !== form) return; // another spec is on the page now
        addForms.delete(group.kind);
        fillSlot(addButton());
      };
      const form = ctx.buildForm({
        submitLabel: label("nodeAdd", group.kind),
        fields: [
          { name: "title", label: tr("field.title"), required: true },
          { name: "body", label: tr("field.details"), type: "textarea", rows: 2 },
          { name: "priority", label: tr("field.priority"), type: "select", options: NODE_PRIORITIES.map((value) => ({ value, label: label("nodePriority", value) })), value: "normal", half: true },
          ...(group.locks ? [{ name: "lock", label: tr("node.editing"), type: "select", half: true, options: [{ value: "yes", label: tr("node.lockForever") }, { value: "", label: tr("node.keepEditable") }], value: "yes" }] : []),
        ],
        onSubmit: async ({ lock, body = "", ...values }) => {
          await create(`/api/specs/${seg(specId)}/nodes`, { kind: group.kind, body, ...values, immutable: lock === "yes", createdBy: ctx.HUMAN });
          close();
          if (detail?.spec.id === specId) await reload(specId);
        },
      });
      form.querySelector(".form-actions").prepend(h("button.btn", { type: "button", onclick: close }, tr("action.cancel")));
      addForms.set(group.kind, form);
      fillSlot(form);
      form.querySelector("input").focus();
    };
    slot.append(addForms.get(group.kind) ?? addButton());
    return h("section.node-group", { "data-kind": group.kind }, h("h3", null, label("nodeGroup", group.kind), h("span.count", null, count)), nodes.map(renderNode), slot);
  }

  function renderNode(node) {
    const specId = detail.spec.id;
    const save = async (field, value) => {
      await patch(specId, `/api/nodes/${seg(node.id)}`, { [field]: value }, { ids: [node.id], stamp: (reply) => ({ [node.id]: reply.updatedAt }) });
      node[field] = value;
    };
    const readOnly = node.immutable || node.superseded;
    const check = node.kind === "AcceptanceCheck" && h("input.check", {
      type: "checkbox", "data-key": `${node.id}:check`, checked: node.checked, disabled: readOnly, "aria-label": tr("node.checkPassed", { title: node.title }),
      onchange: async ({ target }) => {
        if (await attempt(() => save("checked", target.checked))) await reload(specId);
        else target.checked = node.checked;
      },
    });
    if (readOnly) {
      return h(node.superseded ? "div.node.is-locked.is-superseded" : "div.node.is-locked", { "data-node": node.id }, check,
        h("div.node-main", null, h("p.node-title", null, node.title), node.body && h("p.node-body", null, node.body)),
        node.superseded && ctx.supersededPill(node),
        node.immutable && h("span.badge.lock", { title: tr("node.lockedHint") }, tr("node.locked")));
    }
    return h("div.node", { "data-node": node.id, "data-checked": node.checked ? "true" : undefined }, check,
      h("div.node-main", null,
        savedText("node-title", { key: `${node.id}:title`, value: node.title, label: tr("field.title"), required: true, save: (title) => save("title", title) }),
        savedText("node-body", { key: `${node.id}:body`, value: node.body, label: tr("node.addDetails"), save: (body) => save("body", body) })),
      h("select.node-priority", { "data-key": `${node.id}:priority`, "aria-label": tr("node.priorityOf", { title: node.title }), "data-priority": node.priority,
        onchange: async ({ target }) => {
          await attempt(() => save("priority", target.value));
          target.value = target.dataset.priority = node.priority;
        } },
      NODE_PRIORITIES.map((priority) => h("option", { value: priority, selected: priority === node.priority }, label("nodePriority", priority)))),
      h("button.btn.btn-icon.btn-quiet.node-delete", { type: "button", "aria-label": tr("node.deleteNamed", { title: node.title }), onclick: () => confirmDelete(specId, node) }, "✕"));
  }

  /** Deletes the block only as the dialog shows it. When somebody else changed it meanwhile, the dialog shows the new text and asks again. */
  function confirmDelete(specId, node) {
    const problemLine = ctx.errorLine();
    const once = ctx.exclusive(problemLine);
    const question = h("div.delete-question");
    let asked;
    const ask = (next) => {
      asked = { title: next.title, body: next.body };
      ctx.setChildren(question, h("p", null, asked.title), asked.body && h("p.muted.node-body", null, asked.body));
    };
    ask(node);
    let base = Promise.resolve(settled(specId)).then(() => seen(bases.get(specId), [node.id]));
    const remove = async (tries = 3) => {
      const named = await base;
      try {
        await inTurn(specId, () => api("DELETE", `/api/nodes/${seg(node.id)}`, named));
        wrote(specId, named);
      } catch (error) {
        if (error.code !== "STALE_BRIEF") throw error;
        const { spec, nodes } = await api("GET", `/api/specs/${seg(specId)}`);
        const now = nodes.find((item) => item.id === node.id);
        if (!now) return; // somebody else deleted it
        base = seen({ version: spec.version, nodes: stampsOf(nodes) }, [node.id]);
        const same = now.title === asked.title && now.body === asked.body;
        if (same && tries > 1) return remove(tries - 1); // the change was in another place
        ask(now);
        throw ctx.problem(tr("specs.stale"));
      }
    };
    const dialog = ctx.openDialog({
      title: tr("node.deleteTitle"),
      content: [question, problemLine, h("div.form-actions", null,
        h("button.btn", { type: "button", onclick: () => dialog.close() }, tr("action.cancel")),
        h("button.btn.btn-danger", { type: "button", onclick: () => once(async () => {
          await remove();
          dialog.close();
          await reload(specId);
        }) }, tr("action.delete")))],
    });
  }

  async function generateIssues({ currentTarget: button }) {
    const { id } = detail.spec;
    button.disabled = true;
    await attempt(async () => {
      const { created } = await api("POST", `/api/specs/${seg(id)}/generate-issues`, {});
      ctx.toast(created.length > 0 ? trn("specs.generated", created.length) : tr("specs.allGenerated"));
      await reload(id);
    });
    button.disabled = false;
  }

  function renderRail() {
    const { linkedIssues } = detail;
    ctx.redraw(rail, [detail.spec.id, linkedIssues], () => drawRail(linkedIssues));
  }

  function drawRail(linkedIssues) {
    rail.replaceChildren(
      h("h3", null, tr("specs.linked"), h("span.count", null, String(linkedIssues.length))),
      linkedIssues.length
        ? h("ul.linked", null, linkedIssues.map((issue) => h("li", null, h("a", { href: `#/board/${seg(issue.id)}`, "data-key": `linked:${issue.id}` },
          h("span.linked-top", null, h("span.mono.muted", null, issue.id), ctx.statusBadge(issue.status)),
          h("span", null, issue.title)))))
        : h("p.muted", null, tr("specs.noLinked")));
  }

  /* ---------- Revisions: record what a discussion changed, and why ---------- */

  /**
   * The revision goes on top of the spec as it was when the dialog opened. When somebody else changed it meanwhile, the draft stays, the newer text is named,
   * and sending again is the person's own choice. Fields nobody touched follow the newer spec.
   */
  const openRevise = (proposal = {}) => ctx.openOnce(async () => {
    await settled(detail.spec.id);
    const { nodes } = detail;
    let spec = { ...detail.spec };
    let base = bases.get(spec.id);
    const create = ctx.creation();
    const submitText = () => tr("revise.submit", { version: base.version + 1 });
    const editable = nodes.filter((node) => !node.immutable && !node.superseded);
    ctx.formDialog({
      title: tr("revise.title", { title: spec.title }),
      submitLabel: submitText(),
      fields: [
        { name: "note", label: tr("revise.note"), type: "textarea", rows: 2, required: true },
        { name: "title", label: tr("field.title"), required: true, value: proposal.title ?? spec.title },
        { name: "northStar", label: tr("field.northStar"), type: "textarea", rows: 2, required: true, value: proposal.northStar ?? spec.northStar },
        { name: "nodeId", label: tr("revise.block"), type: "select", half: true, options: [{ value: "", label: tr("option.none") }, ...editable.map((node) => ({ value: node.id, label: node.title }))] },
        { name: "nodeTitle", label: tr("revise.wording"), half: true },
        { name: "addKind", label: tr("revise.kind"), type: "select", half: true, options: KINDS.map(({ kind }) => ({ value: kind, label: label("nodeKind", kind) })), value: "Requirement" },
        { name: "addTitles", label: tr("revise.blocks"), type: "lines", half: true, hint: tr("revise.blocksHint") },
      ],
      onSubmit: async ({ note, title, northStar, nodeId, nodeTitle, addKind, addTitles }, form) => {
        if (Boolean(nodeId) !== Boolean(nodeTitle)) throw ctx.problem(tr("revise.incomplete"));
        const draft = { title, northStar };
        const edited = (name) => draft[name].trim() !== spec[name].trim();
        try {
          await inTurn(spec.id, () => create(`/api/specs/${seg(spec.id)}/revise`, {
            note, author: ctx.HUMAN,
            title: edited("title") ? title : undefined,
            northStar: edited("northStar") ? northStar : undefined,
            updateNodes: nodeId ? [{ id: nodeId, title: nodeTitle }] : undefined,
            addNodes: addTitles?.map((text) => ({ kind: addKind, title: text, body: "" })),
            ...seen(base, nodeId ? [nodeId] : undefined),
          }));
        } catch (error) {
          if (error.code !== "STALE_BRIEF") throw error;
          const next = await api("GET", `/api/specs/${seg(spec.id)}`);
          const block = next.nodes.find((node) => node.id === nodeId);
          const changes = [["title", tr("field.title")], ["northStar", tr("field.northStar")]].filter(([name]) => next.spec[name] !== spec[name])
            .map(([name, text]) => () => `${text()}: ${next.spec[name]}`);
          if (block && block.updatedAt !== base.nodes[nodeId]) changes.push(() => `${tr("revise.block")()}: ${block.title}`);
          for (const name of Object.keys(draft)) if (!edited(name)) form.elements[name].value = next.spec[name];
          spec = next.spec;
          base = { version: spec.version, nodes: stampsOf(next.nodes) };
          ctx.setChildren(form.querySelector("[type=submit]"), submitText());
          throw ctx.problem(changes.length ? tr("issue.boundaryMoved", { changes: () => changes.map((text) => text()).join("; ") }) : tr("specs.stale"));
        }
        ctx.toast(tr("revise.done"));
        if (wantedId === spec.id) await reload(spec.id);
      },
    });
  });

  function renderSnapshot(snapshot) {
    let value = snapshot;
    if (typeof snapshot === "string") {
      try { value = JSON.parse(snapshot); } catch { return h("pre.code", null, snapshot); }
    }
    if (!Array.isArray(value?.nodes)) return h("pre.code", null, JSON.stringify(value, null, 2));
    const now = new Map(detail.nodes.map((node) => [node.id, node]));
    return h("ul.plain.snapshot", null, value.nodes.map((old) => {
      const node = now.get(old.id) ?? old;
      return h("li", null, h("span.muted", null, label("nodeKind", old.kind)), h("span", null, old.title), node.superseded && ctx.supersededPill(node));
    }));
  }

  function openHistory() {
    const revisions = [...detail.revisions].sort((a, b) => b.version - a.version);
    const superseded = detail.nodes.filter((node) => node.superseded);
    ctx.openDrawer({
      title: tr("history.title"),
      content: [
        h("div", null, h("button.btn.btn-primary", { type: "button", onclick: () => openRevise() }, tr("history.record"))),
        superseded.length > 0 && h("section", null, h("h3", null, tr("history.superseded")),
          h("ul.plain.snapshot", null, superseded.map((node) => h("li", null, h("span.muted", null, label("nodeKind", node.kind)), h("span", null, node.title), ctx.supersededPill(node))))),
        revisions.length
          ? h("ol.revisions", null, revisions.map((revision) => h("li", { "data-version": revision.version },
            h("div.revision-head", null, h("strong", null, `v${revision.version}`), h("span", null, revision.author), ctx.timeEl(revision.createdAt)),
            revision.note && h("p", null, revisionNote(revision)),
            h("details", null, h("summary", null, tr("history.blocks")), renderSnapshot(revision.snapshot)))))
          : ctx.empty(tr("history.empty"), tr("history.emptyHint")),
      ],
    });
  }

  /* ---------- Live updates ---------- */

  // An open form counts even when one of its buttons has the focus.
  const isEditing = () => unsaved() || editor.querySelector(".conflict-card textarea, .add-slot form")
    || (editor.contains(document.activeElement) && document.activeElement.matches("input:not([type=checkbox]), textarea, select"));

  const live = ctx.refresher("specs", async () => {
    if (root.hidden) return; // show() reads everything again
    if (!detail) return open(wantedId); // it was missing, or there was nothing to show
    await refresh();
    if (!detail) return;
    const { take, next, error } = await fetchDetail(detail.spec.id);
    if (!take()) return;
    if (error?.code === "not_found") { if (!isEditing()) await load(wantedId); return; }
    if (error) throw error;
    // Never replace a field under the cursor; offer the newer version instead.
    if (isEditing()) hold(next);
    else if (fingerprint(next) !== fingerprint(detail)) render(next); // without another wait, in which an edit could start and be lost
    else { hold(next); settle(); } // the editor shows the same, so its focus and scroll position stay
  }, 250);

  function onEvent(event) {
    if (!root.hidden && /^(spec|issue|conflict|constraint|linear)\./.test(event.kind)) live.soon();
  }

  return { show, onEvent, newSpec };
}
