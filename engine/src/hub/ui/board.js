// Board & Live: Kanban or hierarchy on the left, the live agent feed on the right, issue details in a drawer.

const COLUMNS = ["Todo", "InProgress", "R1Review", "R1Fix", "R2Pass", "Done"];
const STAGES = ["R1Pass", "R1Fail", "R2Pass", "R2Fail", "DoneProof"];
const CLOSED = new Set(["Done", "Canceled"]);
const FEED_SHOWN = 80;
const EVENT_LABEL = {
  "claim.acquired": "claimed files",
  "claim.released": "released files",
  "claim.conflict": "hit a file conflict",
  "stamp.recorded": "recorded a stamp",
  "artifact.added": "added an artifact",
  "constraint.added": "added a constraint",
  "agent.log": "logged",
  checkpoint: "saved a checkpoint",
  "issue.created": "created an issue",
  "issue.updated": "updated an issue",
  "issue.status": "moved an issue",
  "spec.created": "created a spec",
  "spec.proposed": "proposed a spec",
  "spec.updated": "updated a spec",
  "spec.approved": "approved a spec",
  "spec.revised": "revised a spec",
  "conflict.detected": "found a rule conflict",
  "conflict.resolved": "resolved a rule conflict",
};

const byNewest = (a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0);

export function createBoardView(root, ctx) {
  const { h, api, pick, seg, attempt } = ctx;
  let issues = [];
  let mode = "kanban";
  let filter = "";
  let openId;
  let refreshTimer;
  let drawer = null; // { id, live, banner } while an issue is open
  let refused = null; // a move refused on the board, shown once its issue opens
  const conflicts = new Map(); // issue id -> the claim.conflict event that is still unresolved

  const stage = h("div.stage");
  const feed = h("ol.feed", { "aria-label": "Live activity", tabindex: "0" });
  const counts = h("span.muted", { role: "status" });
  const modeButtons = [["kanban", "Kanban"], ["tree", "Hierarchy"]].map(([value, label]) =>
    h("button", { type: "button", "aria-pressed": String(value === mode), onclick: (event) => {
      mode = value;
      for (const button of modeButtons) button.setAttribute("aria-pressed", String(button === event.currentTarget));
      render();
    } }, label));

  root.append(
    h("div.board-main", null,
      h("div.board-bar", null,
        h("div.segmented", { role: "group", "aria-label": "Board layout" }, modeButtons),
        h("input.search", { type: "search", placeholder: "Filter by title, ID, agent or file", "aria-label": "Filter issues", oninput: (event) => { filter = event.target.value.toLowerCase(); render(); } }),
        counts),
      stage),
    h("aside.feed-panel", null, h("h2", null, "Live activity"), feed));

  /* ---------- Data ---------- */

  async function refresh() {
    issues = pick(await api("GET", "/api/issues"), "issues");
    render();
  }

  async function show(id) {
    openId = id;
    renderFeed();
    await refresh();
    if (openId !== id) return;
    if (id) await openIssue(id);
  }

  const activeClaims = (claims = []) => claims.filter((claim) => claim.active);
  const conflictOf = (issue) => (CLOSED.has(issue.status) ? undefined : conflicts.get(issue.id));

  function visibleIssues() {
    return issues.filter((issue) => [issue.id, issue.title, issue.assignee, ...(issue.owns ?? [])].join(" ").toLowerCase().includes(filter));
  }

  function render() {
    const focused = document.activeElement?.closest?.("[data-issue]")?.dataset.issue;
    const shown = visibleIssues();
    const canceled = issues.filter((issue) => issue.status === "Canceled").length;
    counts.textContent = `${shown.length} of ${issues.length} issues${canceled && mode === "kanban" ? `, ${canceled} canceled (see Hierarchy)` : ""}`;
    if (!issues.length) {
      stage.replaceChildren(ctx.empty("No issues yet", "Generate them from a spec, or create one here.", h("button.btn.btn-primary", { type: "button", onclick: ctx.newIssue }, "New issue")));
      return;
    }
    const scroll = stage.scrollLeft;
    stage.replaceChildren(mode === "kanban" ? renderKanban(shown) : renderTree(shown));
    stage.scrollLeft = scroll;
    if (focused) stage.querySelector(`[data-issue="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }

  /* ---------- Shared badges ---------- */

  /** Latest verdict per review round, e.g. R1 pass. */
  function stampBadges(stamps = []) {
    const sorted = [...stamps].sort(byNewest);
    return [["R1", "R1"], ["R2", "R2"], ["DoneProof", "Proof"]].map(([prefix, label]) => {
      const stamp = sorted.find((item) => item.stage.startsWith(prefix));
      return stamp && h("span.badge.stamp", { "data-verdict": stamp.verdict }, `${label} ${stamp.verdict}`);
    });
  }

  /** One chip per pattern. A solid chip is claimed right now; an outlined one is only declared in `owns`. */
  function ownChips(issue, limit = Infinity) {
    const claimed = new Map(activeClaims(issue.claims).filter((claim) => claim.mode === "own").map((claim) => [claim.pattern, claim.agent]));
    const patterns = [...new Set([...claimed.keys(), ...(issue.owns ?? [])])];
    const clash = conflictOf(issue)?.payload?.conflicting_pattern;
    const chips = patterns.slice(0, limit).map((pattern) => h("span.chip", {
      "data-claimed": claimed.has(pattern) ? "true" : undefined, "data-conflict": pattern === clash ? "true" : undefined,
      title: claimed.has(pattern) ? `${pattern}, claimed by ${claimed.get(pattern)}` : `${pattern}, not claimed`,
    }, h("bdi", null, pattern)));
    if (patterns.length > limit) chips.push(h("span.chip.more", null, `+${patterns.length - limit}`));
    return chips;
  }

  const priorityBadge = (issue) => h("span.badge.priority", { "data-priority": issue.priority }, issue.priority);

  /* ---------- Kanban ---------- */

  function renderKanban(shown) {
    return h("div.kanban", null, COLUMNS.map((status) => {
      const cards = shown.filter((issue) => issue.status === status).sort((a, b) => a.priority.localeCompare(b.priority));
      const list = h("div.cards", null, cards.map(renderCard));
      return h("section.column", {
        "data-status": status, "aria-label": ctx.statusLabel(status),
        ondragover: (event) => { event.preventDefault(); list.classList.add("is-target"); },
        ondragleave: (event) => { if (!event.currentTarget.contains(event.relatedTarget)) list.classList.remove("is-target"); },
        ondrop: (event) => {
          event.preventDefault();
          list.classList.remove("is-target");
          const issue = issues.find((item) => item.id === event.dataTransfer.getData("text/plain"));
          if (issue && issue.status !== status) moveFromBoard(issue, status);
        },
      },
      h("h3", null, h("span.dot"), ctx.statusLabel(status), h("span.count", null, String(cards.length))), list);
    }));
  }

  function renderCard(issue) {
    const conflict = conflictOf(issue);
    return h("a.card", {
      href: `#/board/${seg(issue.id)}`, draggable: "true", "data-issue": issue.id, "data-conflict": conflict ? "true" : undefined,
      ondragstart: (event) => event.dataTransfer.setData("text/plain", issue.id),
    },
    h("span.card-top", null, h("span.mono.muted", null, issue.id), priorityBadge(issue)),
    h("span.card-title", null, issue.title),
    conflict && h("span.badge.conflict", { title: conflict.summary }, "File conflict"),
    h("span.chips", null, ownChips(issue, 2)),
    h("span.card-stamps", null, stampBadges(issue.stamps)),
    h("span.card-foot", null, h("span.agent", null, issue.assignee || "Unassigned"),
      issue.constraintCount > 0 && h("span", { title: "Constraints" }, `${issue.constraintCount} ${issue.constraintCount === 1 ? "rule" : "rules"}`),
      issue.artifactCount > 0 && h("span", { title: "Artifacts" }, `${issue.artifactCount} attached`)));
  }

  /** A refused drop opens the issue, where the reason and the missing evidence form are in view. */
  async function moveFromBoard(issue, status) {
    try {
      await api("PATCH", `/api/issues/${seg(issue.id)}`, { status });
      await refresh();
    } catch (error) {
      if (drawer?.id === issue.id) return showBanner(error, status);
      refused = { id: issue.id, error, status };
      ctx.go("board", issue.id); // the router opens the drawer
    }
  }

  /* ---------- Hierarchy and dependencies ---------- */

  function renderTree(shown) {
    const known = new Map(issues.map((issue) => [issue.id, issue]));
    const inView = new Set(shown.map((issue) => issue.id));
    const children = Map.groupBy(shown, (issue) => (inView.has(issue.parentId) ? issue.parentId : null));
    const placed = new Set();
    const rows = [];
    const place = (issue, depth) => {
      if (placed.has(issue.id)) return;
      placed.add(issue.id);
      rows.push(renderRow(issue, depth, known));
      for (const child of children.get(issue.id) ?? []) place(child, depth + 1);
    };
    for (const issue of children.get(null) ?? []) place(issue, 0);
    for (const issue of shown) place(issue, 0); // parents that point at each other have no root
    return h("div.tree-wrap", null, h("table.tree", null,
      h("thead", null, h("tr", null, ["Issue", "Status", "Needs", "Owns", "Agent"].map((label) => h("th", { scope: "col" }, label)))),
      h("tbody", null, rows)));
  }

  function renderRow(issue, depth, known) {
    const guides = Array.from({ length: depth }, () => h("span.guide", { "aria-hidden": "true" }));
    return h("tr", { "data-depth": depth, "data-conflict": conflictOf(issue) ? "true" : undefined },
      h("td", null, h("div.tree-cell", null, guides, h("a.tree-link", { href: `#/board/${seg(issue.id)}`, "data-issue": issue.id },
        h("span.mono.muted", null, issue.id), h("span", null, issue.title)), priorityBadge(issue))),
      h("td", null, ctx.statusBadge(issue.status)),
      h("td", null, h("span.chips", null, needChips(issue, known))),
      h("td", null, h("span.chips", null, ownChips(issue, 2))),
      h("td", null, issue.assignee || h("span.muted", null, "Unassigned")));
  }

  function needChips(issue, known) {
    return (issue.needs ?? []).map((id) => {
      const need = known.get(id);
      if (!need) return h("span.chip", { title: "Not an issue on this board" }, id);
      const done = need.status === "Done";
      return h("a.chip.need", { href: `#/board/${seg(id)}`, "data-done": String(done), title: `${need.title}: ${ctx.statusLabel(need.status)}` }, `${id} ${done ? "done" : "waiting"}`);
    });
  }

  /* ---------- Issue drawer: the top part follows live data, the forms below keep what was typed ---------- */

  async function openIssue(id) {
    let detail;
    try {
      detail = await api("GET", `/api/issues/${seg(id)}`);
    } catch (error) {
      if (openId === id) ctx.openDrawer({ title: id, content: ctx.empty("This issue could not be loaded", ctx.errorText(error)), onClose: () => ctx.go("board") });
      return;
    }
    if (openId !== id) return;
    const body = h("div.issue-live");
    const banner = h("div.banner", { role: "alert", hidden: true });
    drawer = { id, body, banner };
    ctx.openDrawer({
      title: h("span.mono", null, id),
      content: [banner, body, renderForms(id)],
      onClose: () => { drawer = null; openId = undefined; ctx.go("board"); },
    });
    renderIssue(detail);
    if (refused?.id === id) showBanner(refused.error, refused.status);
    refused = null;
  }

  async function reloadIssue() {
    const current = drawer;
    if (!current) return;
    const detail = await api("GET", `/api/issues/${seg(current.id)}`);
    if (drawer === current && current.body.isConnected) renderIssue(detail);
  }

  const reloadAll = () => Promise.all([refresh(), reloadIssue()]);

  const BANNER_TITLE = {
    proof_required: "Proof required",
    invalid_transition: "This move is not allowed",
    STALE_BRIEF: "The brief is out of date",
  };

  function showBanner(error, status) {
    if (!drawer) return;
    const { banner } = drawer;
    ctx.setChildren(banner,
      h("strong", null, BANNER_TITLE[error.code] ?? "The change was refused"),
      h("p", null, error.message),
      error.code === "proof_required" && h("button.btn", { type: "button", onclick: () => openForm("stamp") }, `Record the stamp for ${ctx.statusLabel(status)}`));
    banner.dataset.code = error.code;
    banner.hidden = false;
    banner.scrollIntoView({ block: "nearest" });
  }

  function openForm(name) {
    const section = document.querySelector(`#drawer [data-form="${name}"]`);
    section.open = true;
    section.scrollIntoView({ block: "center" });
    section.querySelector("input, select, textarea").focus({ preventScroll: true });
  }

  async function transition(issue, status) {
    drawer.banner.hidden = true;
    try {
      await api("PATCH", `/api/issues/${seg(issue.id)}`, { status });
      await reloadAll();
    } catch (error) {
      showBanner(error, status);
    }
  }

  const section = (title, count, ...content) => h("section.block", null, h("h3", null, title, count !== undefined && h("span.count", null, String(count))), ...content);
  const none = (text) => h("p.muted", null, text);

  function renderIssue({ issue, nodes, claims, stamps, artifacts, events }) {
    const known = new Map(issues.map((item) => [item.id, item]));
    const conflict = conflictOf(issue);
    const held = activeClaims(claims);
    const constraints = nodes.filter((node) => node.kind === "Constraint");
    const chipsOr = (chips, text) => (chips.length ? h("span.chips", null, chips) : h("span.muted", null, text));
    const plain = (values = []) => values.map((value) => h("span.chip", { title: value }, h("bdi", null, value)));
    ctx.setChildren(drawer.body,
      h("h2.issue-title", null, issue.title),
      issue.goal && h("p.issue-goal", null, issue.goal),
      h("div.issue-meta", null, priorityBadge(issue), h("span", null, issue.assignee || "Unassigned"), issue.externalRef && h("span.mono.muted", null, issue.externalRef),
        issue.specId && h("a", { href: `#/specs/${seg(issue.specId)}` }, "Open spec"), issue.parentId && h("a", { href: `#/board/${seg(issue.parentId)}` }, `Parent ${issue.parentId}`)),
      conflict && h("div.banner", { "data-code": "claim_conflict" }, h("strong", null, "File conflict"), h("p", null, conflict.summary)),
      h("div.segmented.transitions", { role: "group", "aria-label": "Move to status" }, [...COLUMNS, "Canceled"].map((status) =>
        h("button", { type: "button", "aria-pressed": String(status === issue.status), onclick: () => status !== issue.status && transition(issue, status) }, ctx.statusLabel(status)))),
      h("div.issue-actions", null,
        h("button.btn.btn-primary", { type: "button", onclick: () => compileBrief(issue.id) }, "Compile Brief"),
        h("button.btn", { type: "button", onclick: () => editBoundaries(issue) }, "Edit boundaries")),
      h("section.block", null, h("h3", null, "Boundaries"), h("dl.bounds", null,
        h("dt", null, "owns"), h("dd", null, chipsOr(ownChips({ ...issue, claims }), "Nothing declared")),
        h("dt", null, "reads"), h("dd", null, chipsOr(plain(issue.reads), "Nothing declared")),
        h("dt", null, "needs"), h("dd", null, chipsOr(needChips(issue, known), "No dependencies")),
        h("dt", null, "fails"), h("dd", null, issue.fails?.length ? h("ul.plain", null, issue.fails.map((text) => h("li", null, text))) : h("span.muted", null, "None recorded")),
        h("dt", null, "verifyCmd"), h("dd", null, issue.verifyCmd
          ? h("span.command", null, h("code", null, issue.verifyCmd), h("button.btn.btn-quiet", { type: "button", onclick: () => ctx.copyText(issue.verifyCmd) }, "Copy"))
          : h("span.muted", null, "Not set")))),
      section("Active claims", held.length, held.length ? h("ul.rows", null, held.map((claim) => h("li", null,
        h("span.mono.grow", null, claim.pattern), h("span.badge", null, claim.mode), h("span", null, claim.agent), ctx.timeEl(claim.claimedAt),
        h("button.btn.btn-quiet", { type: "button", "aria-label": `Release all claims of ${claim.agent}`, onclick: () => attempt(async () => {
          await api("DELETE", `/api/issues/${seg(issue.id)}/claims`, { agent: claim.agent });
          await reloadAll();
        }) }, "Release")))) : none("No agent holds files for this issue.")),
      section("Stamps", stamps.length, stamps.length ? h("ul.rows", null, [...stamps].sort(byNewest).map((stamp) => h("li.stack", null,
        h("span.row", null, h("span.badge.stamp", { "data-verdict": stamp.verdict }, stamp.stage), h("span.grow", null, stamp.reviewerModel), h("span.mono.muted", null, (stamp.commitSha ?? "").slice(0, 10)), ctx.timeEl(stamp.createdAt)),
        h("span.row.muted", null, h("code.grow", null, stamp.testCmd), h("span", null, stamp.testSummary)),
        stamp.notes && h("span", null, stamp.notes)))) : none("No review evidence yet.")),
      section("Constraints", constraints.length, constraints.length ? h("ul.rows", null, constraints.map((node) => h("li.stack", null,
        h("span.row", null, h("strong.grow", null, node.title), node.immutable && h("span.badge.lock", null, "Locked")), node.body && h("span", null, node.body)))) : none("No failure has been turned into a rule yet.")),
      section("Artifacts", artifacts.length, artifacts.length ? h("ul.rows", null, artifacts.map((artifact) => h("li", null,
        artifact.mimeType.startsWith("image/") && h("img.thumb", { src: `/artifacts/${seg(artifact.id)}/raw`, alt: "", loading: "lazy" }),
        h("a.grow", { href: `#/artifacts/${seg(artifact.id)}` }, artifact.title), h("span.muted", null, artifact.mimeType), h("span.muted", null, ctx.formatBytes(artifact.sizeBytes))))) : none("Nothing attached.")),
      section("History", undefined, events.length ? h("ol.feed.compact", null, [...events].sort((a, b) => b.seq - a.seq).slice(0, 20).map(renderEvent)) : none("No activity yet.")));
  }

  function renderForms(id) {
    const post = (path, done) => async (values, form) => {
      await api("POST", `/api/issues/${seg(id)}/${path}`, values);
      form.reset();
      if (drawer) drawer.banner.hidden = true;
      ctx.toast(done);
      await reloadAll();
    };
    const fold = (name, title, form) => h("details.fold", { "data-form": name }, h("summary", null, title), ctx.buildForm(form));
    return h("div.issue-forms", null,
      fold("claim", "Add Claim", {
        submitLabel: "Claim files",
        fields: [
          { name: "agent", label: "Agent", required: true, half: true },
          { name: "mode", label: "Mode", type: "select", options: ["own", "read"], value: "own", half: true },
          { name: "patterns", label: "Files", type: "lines", required: true, hint: "Paths or globs, one per line." },
        ],
        onSubmit: post("claims", "Files claimed"),
      }),
      fold("stamp", "Record Stamp", {
        submitLabel: "Record stamp",
        fields: [
          { name: "stage", label: "Stage", type: "select", options: STAGES, half: true, value: "R1Pass" },
          { name: "verdict", label: "Verdict", type: "select", options: ["pass", "fail"], half: true, value: "pass" },
          { name: "commitSha", label: "Commit SHA", required: true, half: true },
          { name: "reviewerModel", label: "Reviewer model", required: true, half: true },
          { name: "authorModel", label: "Author model", half: true },
          { name: "artifactSha256", label: "Artifact SHA-256", half: true },
          { name: "testCmd", label: "Test command", required: true },
          { name: "testSummary", label: "Test result", required: true },
          { name: "notes", label: "Notes", type: "textarea", rows: 2 },
        ],
        onSubmit: post("stamps", "Stamp recorded"),
      }),
      fold("constraint", "Add Failure Constraint", {
        submitLabel: "Add constraint",
        fields: [
          { name: "title", label: "Rule", required: true, placeholder: "What must never happen again" },
          { name: "body", label: "What failed", type: "textarea", required: true },
        ],
        onSubmit: (values, form) => post("constraints", "Constraint added")({ ...values, createdBy: ctx.HUMAN }, form),
      }));
  }

  const editBoundaries = (issue) => ctx.formDialog({
    title: `Boundaries of ${issue.id}`,
    submitLabel: "Save boundaries",
    fields: ctx.boundaryFields(issue, true),
    onSubmit: async (values) => {
      await api("PATCH", `/api/issues/${seg(issue.id)}`, values);
      await reloadAll();
    },
  });

  /* ---------- Brief ---------- */

  /** Where the budget comes from and what it left out. */
  function budgetNote({ budgetMode, budgetTokens, budgetRatio, contextWindow, tokenCount, droppedSections = [] }) {
    const source = budgetMode === "dynamic" ? `Budget: ${Number((budgetRatio * 100).toFixed(2))}% of a ${contextWindow.toLocaleString("en")}-token context window.`
      : budgetMode === "fixed" ? "Budget: set by the caller."
        : "No budget, because the context window is unknown.";
    const over = budgetTokens && tokenCount > budgetTokens ? " Over budget, because the goal and rules are never cut." : "";
    const left = droppedSections.length ? ` Left out: ${droppedSections.join(", ").replaceAll("_", " ")}.` : "";
    return source + over + left;
  }

  const compileBrief = (id) => attempt(async () => {
    const brief = await api("GET", `/api/issues/${seg(id)}/brief`);
    const asText = (value) => (typeof value === "string" ? value : JSON.stringify(value, null, 2));
    const texts = { Compact: asText(brief.compact), Structured: asText(brief.structured) };
    let current = "Compact";
    const text = h("pre.code.brief-text", { tabindex: "0" }, texts[current]);
    const buttons = Object.keys(texts).map((name) => h("button", { type: "button", "aria-pressed": String(name === current), onclick: () => {
      current = name;
      text.textContent = texts[name];
      for (const button of buttons) button.setAttribute("aria-pressed", String(button.textContent === name));
    } }, name));
    ctx.openDialog({
      title: `Brief for ${brief.issueId}`,
      wide: true,
      content: h("div.brief", null,
        h("div.brief-meta", null,
          h("label", null, h("strong", null, brief.budgetTokens ? `${brief.tokenCount} of ${brief.budgetTokens} tokens` : `${brief.tokenCount} tokens`),
            brief.budgetTokens > 0 && h("meter", { min: 0, max: brief.budgetTokens, value: brief.tokenCount })),
          h("span.badge", null, brief.authority), h("span.mono.muted", { title: brief.briefHash }, brief.briefHash.slice(0, 12))),
        h("p.hint.brief-budget", null, budgetNote(brief)),
        h("div.brief-bar", null, h("div.segmented", { role: "group", "aria-label": "Brief format" }, buttons),
          h("button.btn.btn-primary", { type: "button", onclick: () => ctx.copyText(texts[current]) }, "Copy brief")),
        text),
    });
  });

  /* ---------- Live feed ---------- */

  function renderEvent(event) {
    return h("li.event", { "data-kind": event.kind },
      h("div.event-head", null, h("span.dot"), h("span.grow", null, h("strong", null, event.agent || "hub"), ` ${EVENT_LABEL[event.kind] ?? event.kind}`), ctx.timeEl(event.createdAt)),
      event.summary && h("p", null, event.summary),
      event.issueId ? h("a.mono", { href: `#/board/${seg(event.issueId)}` }, event.issueId) : event.specId && h("a.mono", { href: `#/specs/${seg(event.specId)}` }, event.specId));
  }

  function renderFeed() {
    const recent = ctx.recentEvents().slice(0, FEED_SHOWN);
    feed.replaceChildren(...(recent.length ? recent.map(renderEvent) : [h("li.muted", null, "Agent activity appears here as it happens.")]));
  }

  function trackConflict(event) {
    if (event.kind === "claim.conflict") conflicts.set(event.issueId, event);
    if (event.kind === "claim.acquired" || event.kind === "claim.released") conflicts.delete(event.issueId);
    if (event.kind === "claim.released") {
      for (const [id, conflict] of conflicts) if (conflict.payload?.conflicting_issue_id === event.issueId) conflicts.delete(id);
    }
  }

  function onEvent(event) {
    trackConflict(event);
    if (root.hidden) return; // show() reads everything again
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      renderFeed();
      if (!root.hidden) reloadAll().catch(() => {}); // the next event or reconnect tries again
    }, 150);
  }

  return { show, refresh, onEvent };
}
