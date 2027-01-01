// Board & Live: Kanban or hierarchy on the left, the live agent feed on the right, issue details in a drawer.
import { label, number, tr, trn } from "./i18n.js";
import { eventText } from "./messages.js";

const COLUMNS = ["Todo", "InProgress", "R1Review", "R1Fix", "R2Pass", "Done"];
const STAGES = ["R1Pass", "R1Fail", "R2Pass", "R2Fail", "DoneProof"];
const CLOSED = new Set(["Done", "Canceled"]);
const FEED_SHOWN = 80;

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
  const feed = h("ol.feed", { "aria-label": tr("board.activity"), tabindex: "0" });
  const counts = h("span.muted", { role: "status" });
  const modeButtons = ["kanban", "tree"].map((value) =>
    h("button", { type: "button", "aria-pressed": String(value === mode), onclick: (event) => {
      mode = value;
      for (const button of modeButtons) button.setAttribute("aria-pressed", String(button === event.currentTarget));
      render();
    } }, label("board", value)));

  root.append(
    h("div.board-main", null,
      h("div.board-bar", null,
        h("div.segmented", { role: "group", "aria-label": tr("board.layout") }, modeButtons),
        h("input.search", { type: "search", placeholder: tr("board.filter"), "aria-label": tr("board.filterLabel"), oninput: (event) => { filter = event.target.value.toLowerCase(); render(); } }),
        counts),
      stage),
    h("aside.feed-panel", null, h("h2", null, tr("board.activity")), feed));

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
    ctx.setChildren(counts, tr("board.count", { shown: number(shown.length), total: number(issues.length) }),
      canceled > 0 && mode === "kanban" && [" · ", tr("board.canceled", { count: number(canceled) })]);
    if (!issues.length) {
      stage.replaceChildren(ctx.empty(tr("board.empty"), tr("board.emptyHint"), h("button.btn.btn-primary", { type: "button", onclick: ctx.newIssue }, tr("action.newIssue"))));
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
    return ["R1", "R2", "DoneProof"].map((round) => {
      const stamp = sorted.find((item) => item.stage.startsWith(round));
      return stamp && h("span.badge.stamp", { "data-verdict": stamp.verdict }, label("stampRound", round), " ", label("verdict", stamp.verdict));
    });
  }

  /** One chip per pattern. A solid chip is claimed right now; an outlined one is only declared in `owns`. */
  function ownChips(issue, limit = Infinity) {
    const claimed = new Map(activeClaims(issue.claims).filter((claim) => claim.mode === "own").map((claim) => [claim.pattern, claim.agent]));
    const patterns = [...new Set([...claimed.keys(), ...(issue.owns ?? [])])];
    const clash = conflictOf(issue)?.payload?.conflicting_pattern;
    const chips = patterns.slice(0, limit).map((pattern) => h("span.chip", {
      "data-claimed": claimed.has(pattern) ? "true" : undefined, "data-conflict": pattern === clash ? "true" : undefined,
      title: claimed.has(pattern) ? tr("board.claimedBy", { pattern, agent: claimed.get(pattern) }) : tr("board.notClaimed", { pattern }),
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
    conflict && h("span.badge.conflict", { title: eventText(conflict) }, tr("issue.fileConflict")),
    h("span.chips", null, ownChips(issue, 2)),
    h("span.card-stamps", null, stampBadges(issue.stamps)),
    h("span.card-foot", null, h("span.agent", null, issue.assignee || tr("issue.unassigned")),
      issue.constraintCount > 0 && h("span", { title: tr("issue.constraints") }, trn("board.rules", issue.constraintCount)),
      issue.artifactCount > 0 && h("span", { title: tr("tab.artifacts") }, tr("board.attached", { count: number(issue.artifactCount) }))));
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
      h("thead", null, h("tr", null, [tr("board.column.issue"), tr("board.column.status"), tr("issue.needs"), tr("issue.owns"), tr("board.column.agent")].map((text) => h("th", { scope: "col" }, text)))),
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
      h("td", null, issue.assignee || h("span.muted", null, tr("issue.unassigned"))));
  }

  function needChips(issue, known) {
    return (issue.needs ?? []).map((id) => {
      const need = known.get(id);
      if (!need) return h("span.chip", { title: tr("board.needUnknown") }, id);
      const done = need.status === "Done";
      return h("a.chip.need", { href: `#/board/${seg(id)}`, "data-done": String(done), title: () => `${need.title}: ${ctx.statusLabel(need.status)()}` }, done ? tr("board.needDone", { id }) : tr("board.needWaiting", { id }));
    });
  }

  /* ---------- Issue drawer: the top part follows live data, the forms below keep what was typed ---------- */

  async function openIssue(id) {
    let detail;
    try {
      detail = await api("GET", `/api/issues/${seg(id)}`);
    } catch (error) {
      if (openId === id) ctx.openDrawer({ title: id, content: ctx.empty(tr("issue.loadFailed"), ctx.errorText(error)), onClose: () => ctx.go("board") });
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

  function showBanner(error, status) {
    if (!drawer) return;
    const { banner } = drawer;
    const detail = "detail" in error ? error.detail : error.message;
    ctx.setChildren(banner,
      h("strong", null, label("error", error.code ?? "unknown")),
      detail && h("p", null, detail),
      error.code === "proof_required" && h("button.btn", { type: "button", onclick: () => openForm("stamp") }, tr("stamp.recordFor", { status: ctx.statusLabel(status) })));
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
      h("div.issue-meta", null, priorityBadge(issue), h("span", null, issue.assignee || tr("issue.unassigned")), issue.externalRef && h("span.mono.muted", null, issue.externalRef),
        issue.specId && h("a", { href: `#/specs/${seg(issue.specId)}` }, tr("issue.openSpec")), issue.parentId && h("a", { href: `#/board/${seg(issue.parentId)}` }, tr("issue.parentLink", { id: issue.parentId }))),
      conflict && h("div.banner", { "data-code": "claim_conflict" }, h("strong", null, tr("issue.fileConflict")), h("p", null, eventText(conflict))),
      h("div.segmented.transitions", { role: "group", "aria-label": tr("issue.moveTo") }, [...COLUMNS, "Canceled"].map((status) =>
        h("button", { type: "button", "aria-pressed": String(status === issue.status), onclick: () => status !== issue.status && transition(issue, status) }, ctx.statusLabel(status)))),
      h("div.issue-actions", null,
        h("button.btn.btn-primary", { type: "button", onclick: () => compileBrief(issue.id) }, tr("brief.compile")),
        h("button.btn", { type: "button", onclick: () => editBoundaries(issue) }, tr("issue.editBoundaries"))),
      h("section.block", null, h("h3", null, tr("issue.boundaries")), h("dl.bounds", null,
        h("dt", null, tr("issue.owns")), h("dd", null, chipsOr(ownChips({ ...issue, claims }), tr("issue.notDeclared"))),
        h("dt", null, tr("issue.reads")), h("dd", null, chipsOr(plain(issue.reads), tr("issue.notDeclared"))),
        h("dt", null, tr("issue.needs")), h("dd", null, chipsOr(needChips(issue, known), tr("issue.noNeeds"))),
        h("dt", null, tr("issue.fails")), h("dd", null, issue.fails?.length ? h("ul.plain", null, issue.fails.map((text) => h("li", null, text))) : h("span.muted", null, tr("issue.noFails"))),
        h("dt", null, tr("issue.verify")), h("dd", null, issue.verifyCmd
          ? h("span.command", null, h("code", null, issue.verifyCmd), h("button.btn.btn-quiet", { type: "button", onclick: () => ctx.copyText(issue.verifyCmd) }, tr("action.copy")))
          : h("span.muted", null, tr("issue.noVerify"))))),
      section(tr("issue.claims"), held.length, held.length ? h("ul.rows", null, held.map((claim) => h("li", null,
        h("span.mono.grow", null, claim.pattern), h("span.badge", null, label("claimMode", claim.mode)), h("span", null, claim.agent), ctx.timeEl(claim.claimedAt),
        h("button.btn.btn-quiet", { type: "button", "aria-label": tr("issue.releaseAll", { agent: claim.agent }), onclick: () => attempt(async () => {
          await api("DELETE", `/api/issues/${seg(issue.id)}/claims`, { agent: claim.agent });
          await reloadAll();
        }) }, tr("issue.release"))))) : none(tr("issue.noClaims"))),
      section(tr("issue.stamps"), stamps.length, stamps.length ? h("ul.rows", null, [...stamps].sort(byNewest).map((stamp) => h("li.stack", null,
        h("span.row", null, h("span.badge.stamp", { "data-verdict": stamp.verdict }, stamp.stage), h("span.grow", null, stamp.reviewerModel), h("span.mono.muted", null, (stamp.commitSha ?? "").slice(0, 10)), ctx.timeEl(stamp.createdAt)),
        h("span.row.muted", null, h("code.grow", null, stamp.testCmd), h("span", null, stamp.testSummary)),
        stamp.notes && h("span", null, stamp.notes)))) : none(tr("issue.noStamps"))),
      section(tr("issue.constraints"), constraints.length, constraints.length ? h("ul.rows", null, constraints.map((node) => h("li.stack", null,
        h("span.row", null, h("strong.grow", null, node.title), node.immutable && h("span.badge.lock", null, tr("node.locked"))), node.body && h("span", null, node.body)))) : none(tr("issue.noConstraints"))),
      section(tr("tab.artifacts"), artifacts.length, artifacts.length ? h("ul.rows", null, artifacts.map((artifact) => h("li", null,
        artifact.mimeType.startsWith("image/") && h("img.thumb", { src: `/artifacts/${seg(artifact.id)}/raw`, alt: "", loading: "lazy" }),
        h("a.grow", { href: `#/artifacts/${seg(artifact.id)}` }, artifact.title), h("span.muted", null, artifact.mimeType), h("span.muted", null, ctx.formatBytes(artifact.sizeBytes))))) : none(tr("issue.noArtifacts"))),
      section(tr("issue.history"), undefined, events.length ? h("ol.feed.compact", null, [...events].sort((a, b) => b.seq - a.seq).slice(0, 20).map(renderEvent)) : none(tr("issue.noHistory"))));
  }

  function renderForms(id) {
    const post = (path, done) => async (values, form) => {
      await api("POST", `/api/issues/${seg(id)}/${path}`, values);
      form.reset();
      if (drawer) drawer.banner.hidden = true;
      ctx.toast(done);
      await reloadAll();
    };
    const named = (group, values) => values.map((value) => ({ value, label: label(group, value) }));
    const fold = (name, title, form) => h("details.fold", { "data-form": name }, h("summary", null, title), ctx.buildForm(form));
    return h("div.issue-forms", null,
      fold("claim", tr("claim.add"), {
        submitLabel: tr("claim.submit"),
        fields: [
          { name: "agent", label: tr("claim.agent"), required: true, half: true },
          { name: "mode", label: tr("claim.mode"), type: "select", options: named("claimMode", ["own", "read"]), value: "own", half: true },
          { name: "patterns", label: tr("claim.files"), type: "lines", required: true, hint: tr("claim.filesHint") },
        ],
        onSubmit: post("claims", tr("claim.done")),
      }),
      fold("stamp", tr("stamp.add"), {
        submitLabel: tr("stamp.submit"),
        fields: [
          { name: "stage", label: tr("stamp.stage"), type: "select", options: STAGES, half: true, value: "R1Pass" },
          { name: "verdict", label: tr("stamp.verdict"), type: "select", options: named("verdict", ["pass", "fail"]), half: true, value: "pass" },
          { name: "commitSha", label: tr("stamp.commit"), required: true, half: true },
          { name: "reviewerModel", label: tr("stamp.reviewer"), required: true, half: true },
          { name: "authorModel", label: tr("stamp.author"), half: true },
          { name: "artifactSha256", label: tr("stamp.artifactHash"), half: true },
          { name: "testCmd", label: tr("stamp.testCmd"), required: true },
          { name: "testSummary", label: tr("stamp.testSummary"), required: true },
          { name: "notes", label: tr("stamp.notes"), type: "textarea", rows: 2 },
        ],
        onSubmit: post("stamps", tr("stamp.done")),
      }),
      fold("constraint", tr("constraint.add"), {
        submitLabel: tr("constraint.submit"),
        fields: [
          { name: "title", label: tr("constraint.rule"), required: true, placeholder: tr("constraint.rulePlaceholder") },
          { name: "body", label: tr("constraint.body"), type: "textarea", required: true },
        ],
        onSubmit: (values, form) => post("constraints", tr("constraint.done"))({ ...values, createdBy: ctx.HUMAN }, form),
      }));
  }

  const editBoundaries = (issue) => ctx.formDialog({
    title: tr("issue.boundariesOf", { id: issue.id }),
    submitLabel: tr("issue.saveBoundaries"),
    fields: ctx.boundaryFields(issue, true),
    onSubmit: async (values) => {
      ctx.checkNeeds(values);
      await api("PATCH", `/api/issues/${seg(issue.id)}`, values);
      await reloadAll();
    },
  });

  /* ---------- Brief ---------- */

  /** Where the budget comes from and what it left out. */
  function budgetNote({ budgetMode, budgetTokens, budgetRatio, contextWindow, tokenCount, droppedSections = [] }) {
    const source = budgetMode === "dynamic" ? tr("brief.dynamic", { percent: number(budgetRatio * 100, { maximumFractionDigits: 2 }), window: number(contextWindow) })
      : budgetMode === "fixed" ? tr("brief.fixed") : tr("brief.unknown");
    const sections = () => droppedSections.map((name) => label("briefSection", name)()).join(", ");
    return [source, budgetTokens > 0 && tokenCount > budgetTokens && [" ", tr("brief.over")], droppedSections.length > 0 && [" ", tr("brief.left", { sections })]];
  }

  const compileBrief = (id) => attempt(async () => {
    const brief = await api("GET", `/api/issues/${seg(id)}/brief`);
    const asText = (value) => (typeof value === "string" ? value : JSON.stringify(value, null, 2));
    const texts = { compact: asText(brief.compact), structured: asText(brief.structured) };
    let current = "compact";
    const text = h("pre.code.brief-text", { tabindex: "0" }, texts[current]);
    const buttons = Object.keys(texts).map((name) => h("button", { type: "button", "aria-pressed": String(name === current), onclick: (event) => {
      current = name;
      text.textContent = texts[name];
      for (const button of buttons) button.setAttribute("aria-pressed", String(button === event.currentTarget));
    } }, label("brief", name)));
    ctx.openDialog({
      title: tr("brief.title", { id: brief.issueId }),
      wide: true,
      content: h("div.brief", null,
        h("div.brief-meta", null,
          h("label", null, h("strong", null, brief.budgetTokens ? tr("brief.tokensOf", { count: brief.tokenCount, budget: brief.budgetTokens }) : tr("brief.tokens", { count: brief.tokenCount })),
            brief.budgetTokens > 0 && h("meter", { min: 0, max: brief.budgetTokens, value: brief.tokenCount })),
          h("span.badge", null, brief.authority), h("span.mono.muted", { title: brief.briefHash }, brief.briefHash.slice(0, 12))),
        h("p.hint.brief-budget", null, budgetNote(brief)),
        h("div.brief-bar", null, h("div.segmented", { role: "group", "aria-label": tr("brief.format") }, buttons),
          h("button.btn.btn-primary", { type: "button", onclick: () => ctx.copyText(texts[current]) }, tr("brief.copy"))),
        text),
    });
  });

  /* ---------- Live feed ---------- */

  function renderEvent(event) {
    return h("li.event", { "data-kind": event.kind },
      h("div.event-head", null, h("span.dot"), h("span.grow", null, h("strong", null, event.agent || "hub"), " ", label("event", event.kind)), ctx.timeEl(event.createdAt)),
      event.summary && h("p", null, eventText(event)),
      event.issueId ? h("a.mono", { href: `#/board/${seg(event.issueId)}` }, event.issueId) : event.specId && h("a.mono", { href: `#/specs/${seg(event.specId)}` }, event.specId));
  }

  function renderFeed() {
    const recent = ctx.recentEvents().slice(0, FEED_SHOWN);
    feed.replaceChildren(...(recent.length ? recent.map(renderEvent) : [h("li.muted", null, tr("board.noActivity"))]));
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
