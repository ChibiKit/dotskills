// Board & Live: Kanban or hierarchy on the left, the live agent feed on the right, issue details in a drawer.
import { label, number, tr, trn } from "./i18n.js";
import { eventText, stampVerdict } from "./messages.js";

const COLUMNS = ["Todo", "InProgress", "R1Review", "R1Fix", "R2Pass", "Done"];
const STAGES = ["R1Pass", "R1Fail", "R2Pass", "R2Fail", "DoneProof"];
/** The evidence each status asks for. */
const PROOF = { R2Pass: "R2Pass", Done: "DoneProof" };
const CLOSED = new Set(["Done", "Canceled"]);
const FEED_SHOWN = 80;

const byNewest = (a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0);

export function createBoardView(root, ctx) {
  const { h, api, pick, seg, attempt } = ctx;
  let issues = [];
  let mode = "kanban";
  let filter = "";
  let openId;
  let drawer = null; // { id, body, banner, seen } while an issue is open; `seen` is its newest answer, whose briefHash goes with an edit
  let opening; // the issue whose first answer is on its way
  let failed; // the issue whose drawer shows a load error
  let refused = null; // a move refused on the board, shown once its issue opens
  let listsAsked = 0; // lists are numbered as they are asked for, so an older answer never replaces a newer one
  let listTaken = 0;
  const conflicts = new Map(); // issue id -> Map(what was asked for and who held it -> the claim.conflict event)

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
    const asked = ++listsAsked;
    const next = pick(await api("GET", "/api/issues"), "issues");
    if (asked < listTaken) return;
    listTaken = asked;
    issues = next;
    render();
  }

  const live = ctx.refresher("board", async () => {
    if (root.hidden) return; // show() reads everything again
    renderFeed();
    await refresh();
    if (drawer) await reloadIssue();
    else if (openId && issues.some((issue) => issue.id === openId)) await openIssue(openId); // it was missing, or failed to load
  }, 150);

  async function show(id) {
    openId = id;
    failed = undefined;
    if (drawer?.id !== id) drawer = null;
    renderFeed();
    try {
      await refresh();
    } catch (error) {
      ctx.toast(ctx.errorText(error), "error");
      live.soon();
    }
    if (openId !== id || !id) return;
    if (drawer?.id === id && drawer.body.isConnected) await reloadIssue();
    else await openIssue(id);
  }

  /** Answers still on their way belong to this view, so they must not open anything over the next one. */
  function hide() {
    openId = drawer = failed = undefined;
  }

  const activeClaims = (claims = []) => claims.filter((claim) => claim.active);

  /** A conflict stands for as long as the claim that caused it does, whatever else is claimed or released meanwhile. */
  function conflictsOf(issue) {
    if (CLOSED.has(issue.status)) return [];
    const own = activeClaims(issues.find((item) => item.id === issue.id)?.claims).map((claim) => claim.pattern);
    return [...(conflicts.get(issue.id)?.values() ?? [])].filter(({ payload, createdAt }) => !own.includes(payload.requested_pattern)
      && activeClaims(issues.find((item) => item.id === payload.conflicting_issue_id)?.claims).some((claim) => claim.mode === "own"
        && claim.pattern === payload.conflicting_pattern && claim.agent === payload.conflicting_agent && Date.parse(claim.claimedAt) <= Date.parse(createdAt)));
  }

  function visibleIssues() {
    return issues.filter((issue) => [issue.id, issue.title, issue.assignee, ...(issue.owns ?? []), ...activeClaims(issue.claims).flatMap((claim) => [claim.agent, claim.pattern])]
      .join(" ").toLowerCase().includes(filter));
  }

  function render() {
    const shown = visibleIssues();
    ctx.redraw(stage, [mode, shown.map((issue) => issue.id), issues, issues.map((issue) => conflictsOf(issue).map((event) => event.seq))], () => draw(shown));
  }

  function draw(shown) {
    const canceled = issues.filter((issue) => issue.status === "Canceled").length;
    ctx.setChildren(counts, tr("board.count", { shown: number(shown.length), total: number(issues.length) }),
      canceled > 0 && mode === "kanban" && [" · ", tr("board.canceled", { count: number(canceled) })]);
    if (!issues.length) {
      stage.replaceChildren(ctx.empty(tr("board.empty"), tr("board.emptyHint"), h("button.btn.btn-primary", { type: "button", onclick: ctx.newIssue }, tr("action.newIssue"))));
      return;
    }
    const scroll = stage.scrollLeft;
    const columns = new Map([...stage.querySelectorAll(".column")].map((column) => [column.dataset.status, column.querySelector(".cards").scrollTop]));
    stage.replaceChildren(mode === "kanban" ? renderKanban(shown) : renderTree(shown));
    stage.scrollLeft = scroll;
    for (const column of stage.querySelectorAll(".column")) column.querySelector(".cards").scrollTop = columns.get(column.dataset.status) ?? 0;
  }

  /* ---------- Shared badges ---------- */

  /** Latest verdict per review round, e.g. R1 pass. */
  function stampBadges(stamps = []) {
    const sorted = [...stamps].sort(byNewest);
    return ["R1", "R2", "DoneProof"].map((round) => {
      const stamp = sorted.find((item) => item.stage.startsWith(round));
      return stamp && h("span.badge.stamp", { "data-verdict": stampVerdict(stamp) }, label("stampRound", round), " ", label("verdict", stampVerdict(stamp)));
    });
  }

  /** One chip per pattern. A solid chip is claimed right now; an outlined one is only declared in `owns`. */
  function ownChips(issue, limit = Infinity) {
    const claimed = new Map(activeClaims(issue.claims).filter((claim) => claim.mode === "own").map((claim) => [claim.pattern, claim.agent]));
    const refusedPatterns = conflictsOf(issue).map((event) => event.payload.requested_pattern);
    const patterns = [...new Set([...refusedPatterns, ...claimed.keys(), ...(issue.owns ?? [])])];
    const chips = patterns.slice(0, limit).map((pattern) => h("span.chip", {
      "data-claimed": claimed.has(pattern) ? "true" : undefined, "data-conflict": refusedPatterns.includes(pattern) ? "true" : undefined,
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
    const [conflict] = conflictsOf(issue);
    return h("a.card", {
      href: `#/board/${seg(issue.id)}`, draggable: "true", "data-issue": issue.id, "data-key": `card:${issue.id}`, "data-conflict": conflict ? "true" : undefined,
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
    } catch (error) {
      if (root.hidden || drawer?.id === issue.id) return showRefusal(drawer?.id === issue.id ? drawer : null, issue.id, error, status);
      refused = { id: issue.id, error, status };
      ctx.go("board", issue.id); // the router opens the drawer
      return;
    }
    await live.now();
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
    return h("tr", { "data-depth": depth, "data-conflict": conflictsOf(issue).length ? "true" : undefined },
      h("td", null, h("div.tree-cell", null, guides, h("a.tree-link", { href: `#/board/${seg(issue.id)}`, "data-issue": issue.id, "data-key": `card:${issue.id}` },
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
    if (opening === id) return;
    opening = id;
    const onClose = () => { hide(); ctx.go("board"); };
    let detail;
    try {
      detail = await api("GET", `/api/issues/${seg(id)}`);
    } catch (error) {
      if (openId !== id || failed === id) return;
      failed = id;
      ctx.openDrawer({ title: id, content: ctx.empty(tr("issue.loadFailed"), ctx.errorText(error), ctx.retryButton(() => openIssue(id))), onClose });
      return;
    } finally {
      if (opening === id) opening = undefined;
    }
    if (openId !== id) return;
    failed = undefined;
    const body = h("div.issue-live", null, h("div.issue-main"), h("section.block", null, h("h3", null, tr("issue.history")), h("ol.feed.compact")));
    const banner = h("div.banner", { role: "alert", hidden: true });
    drawer = { id, body, banner, asked: 0, taken: 0 };
    ctx.openDrawer({ title: h("span.mono", null, id), content: [banner, body, renderForms(drawer)], onClose });
    renderIssue(detail);
    if (refused?.id === id) showRefusal(drawer, id, refused.error, refused.status);
    refused = null;
  }

  async function reloadIssue() {
    const current = drawer;
    if (!current) return;
    const asked = ++current.asked;
    const detail = await api("GET", `/api/issues/${seg(current.id)}`);
    if (drawer !== current || !current.body.isConnected || asked < current.taken) return;
    current.taken = asked;
    renderIssue(detail);
  }

  /** A refused move belongs to the drawer it was made in. Once another one is open, the reason names its issue in a toast. */
  function showRefusal(target, id, error, status) {
    if (!target || drawer !== target || !target.body.isConnected) return ctx.toast([id, ": ", ctx.errorText(error)], "error");
    const { banner } = target;
    const detail = "detail" in error ? error.detail : error.message;
    ctx.setChildren(banner,
      h("strong", null, label("error", error.code ?? "unknown")),
      detail && h("p", null, detail),
      error.code === "proof_required" && h("button.btn", { type: "button", onclick: () => openStampForm(PROOF[status]) }, tr("stamp.recordFor", { status: ctx.statusLabel(status) })));
    banner.dataset.code = error.code;
    banner.hidden = false;
    banner.scrollIntoView({ block: "nearest" });
  }

  function openStampForm(proof) {
    const section = document.querySelector('#drawer [data-form="stamp"]');
    const { stage: stageField, verdict } = section.querySelector("form").elements;
    if (proof) [stageField.value, verdict.value] = [proof, "pass"];
    section.open = true;
    section.scrollIntoView({ block: "center" });
    stageField.focus({ preventScroll: true });
  }

  async function transition(issue, status) {
    const target = drawer;
    target.banner.hidden = true;
    try {
      await api("PATCH", `/api/issues/${seg(issue.id)}`, { status });
    } catch (error) {
      return showRefusal(target, issue.id, error, status);
    }
    await live.now();
  }

  const section = (title, count, ...content) => h("section.block", null, h("h3", null, title, count !== undefined && h("span.count", null, String(count))), ...content);
  const none = (text) => h("p.muted", null, text);

  function renderIssue({ events, ...detail }) {
    drawer.seen = detail;
    const [main, history] = drawer.body.children;
    const needs = (detail.issue.needs ?? []).map((id) => issues.find((item) => item.id === id)?.status);
    ctx.redraw(main, [detail, needs, conflictsOf(detail.issue).map((event) => event.seq)], () => drawIssue(main, detail));
    syncEvents(history.querySelector("ol"), [...events].sort((a, b) => b.seq - a.seq).slice(0, 20), tr("issue.noHistory"));
  }

  function drawIssue(main, { issue, nodes, claims, stamps, artifacts }) {
    const known = new Map(issues.map((item) => [item.id, item]));
    const held = activeClaims(claims);
    const [constraints, replaced] = [false, true].map((superseded) => nodes.filter((node) => node.kind === "Constraint" && node.superseded === superseded));
    const constraintRow = (node) => h("li.stack", null,
      h("span.row", null, h("strong.grow", null, node.title), node.superseded && ctx.supersededPill(node), node.immutable && h("span.badge.lock", null, tr("node.locked"))), node.body && h("span", null, node.body));
    const chipsOr = (chips, text) => (chips.length ? h("span.chips", null, chips) : h("span.muted", null, text));
    const plain = (values = []) => values.map((value) => h("span.chip", { title: value }, h("bdi", null, value)));
    ctx.setChildren(main,
      h("h2.issue-title", null, issue.title),
      issue.goal && h("p.issue-goal", null, issue.goal),
      h("div.issue-meta", null, priorityBadge(issue), h("span", null, issue.assignee || tr("issue.unassigned")), issue.externalRef && h("span.mono.muted", null, issue.externalRef),
        issue.specId && h("a", { href: `#/specs/${seg(issue.specId)}` }, tr("issue.openSpec")), issue.parentId && h("a", { href: `#/board/${seg(issue.parentId)}` }, tr("issue.parentLink", { id: issue.parentId }))),
      conflictsOf(issue).map((conflict) => h("div.banner", { "data-code": "claim_conflict" }, h("strong", null, tr("issue.fileConflict")), h("p", null, eventText(conflict)))),
      h("div.segmented.transitions", { role: "group", "aria-label": tr("issue.moveTo") }, [...COLUMNS, "Canceled"].map((status) =>
        h("button", { type: "button", "data-key": `move:${status}`, "aria-pressed": String(status === issue.status), onclick: () => status !== issue.status && transition(issue, status) }, ctx.statusLabel(status)))),
      h("div.issue-actions", null,
        h("button.btn.btn-primary", { type: "button", "data-key": "brief", onclick: () => compileBrief(issue.id) }, tr("brief.compile")),
        h("button.btn", { type: "button", "data-key": "boundaries", onclick: () => editBoundaries(issue) }, tr("issue.editBoundaries"))),
      h("section.block", null, h("h3", null, tr("issue.boundaries")), h("dl.bounds", null,
        h("dt", null, tr("issue.owns")), h("dd", null, chipsOr(ownChips({ ...issue, claims }), tr("issue.notDeclared"))),
        h("dt", null, tr("issue.reads")), h("dd", null, chipsOr(plain(issue.reads), tr("issue.notDeclared"))),
        h("dt", null, tr("issue.needs")), h("dd", null, chipsOr(needChips(issue, known), tr("issue.noNeeds"))),
        h("dt", null, tr("issue.fails")), h("dd", null, issue.fails?.length ? h("ul.plain", null, issue.fails.map((text) => h("li", null, text))) : h("span.muted", null, tr("issue.noFails"))),
        h("dt", null, tr("issue.verify")), h("dd", null, issue.verifyCmd
          ? h("span.command", null, h("code", null, issue.verifyCmd), h("button.btn.btn-quiet", { type: "button", "data-key": "copy-verify", onclick: () => ctx.copyText(issue.verifyCmd) }, tr("action.copy")))
          : h("span.muted", null, tr("issue.noVerify"))))),
      section(tr("issue.claims"), held.length, held.length ? h("ul.rows", null, held.map((claim) => h("li", null,
        h("span.mono.grow", null, claim.pattern), h("span.badge", null, label("claimMode", claim.mode)), h("span", null, claim.agent), ctx.timeEl(claim.claimedAt),
        h("button.btn.btn-quiet", { type: "button", "data-key": `release:${claim.id}`, "aria-label": tr("issue.releaseAll", { agent: claim.agent }), onclick: () => attempt(async () => {
          await api("DELETE", `/api/issues/${seg(issue.id)}/claims`, { agent: claim.agent });
          await live.now();
        }) }, tr("issue.release"))))) : none(tr("issue.noClaims"))),
      section(tr("issue.stamps"), stamps.length, stamps.length ? h("ul.rows", null, [...stamps].sort(byNewest).map((stamp) => h("li.stack", null,
        h("span.row", null, h("span.badge.stamp", { "data-verdict": stampVerdict(stamp) }, stamp.stage), h("span.grow", null, stamp.reviewerModel), h("span.mono.muted", null, (stamp.commitSha ?? "").slice(0, 10)), ctx.timeEl(stamp.createdAt)),
        h("span.row.muted", null, h("code.grow", null, stamp.testCmd), h("span", null, stamp.testSummary)),
        stamp.notes && h("span", null, stamp.notes)))) : none(tr("issue.noStamps"))),
      section(tr("issue.constraints"), constraints.length, constraints.length ? h("ul.rows", null, constraints.map(constraintRow)) : none(tr("issue.noConstraints")),
        replaced.length > 0 && h("details.replaced", null, h("summary", null, tr("history.superseded"), h("span.count", null, String(replaced.length))), h("ul.rows", null, replaced.map(constraintRow)))),
      section(tr("tab.artifacts"), artifacts.length, artifacts.length ? h("ul.rows", null, artifacts.map((artifact) => h("li", null,
        artifact.mimeType.startsWith("image/") && h("img.thumb", { src: `/artifacts/${seg(artifact.id)}/raw`, alt: "", loading: "lazy" }),
        h("a.grow", { href: `#/artifacts/${seg(artifact.id)}` }, artifact.title), h("span.muted", null, artifact.mimeType), h("span.muted", null, ctx.formatBytes(artifact.sizeBytes))))) : none(tr("issue.noArtifacts"))));
  }

  function renderForms({ id, banner }) {
    const post = (path, done) => async (values, form) => {
      await api("POST", `/api/issues/${seg(id)}/${path}`, values);
      form.reset();
      banner.hidden = true;
      ctx.toast(done);
      await live.now();
    };
    const recordStamp = post("stamps", tr("stamp.done"));
    const named = (group, values) => values.map((value) => ({ value, label: label(group, value) }));
    const fold = (name, title, form) => h("details.fold", { "data-form": name }, h("summary", null, title), ctx.buildForm(form));
    const forms = h("div.issue-forms", null,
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
        onSubmit: async (values, form) => {
          if (stampVerdict(values) !== values.verdict) throw ctx.problem(tr("stamp.mismatch", { stage: values.stage, verdict: label("verdict", values.verdict) }));
          await recordStamp(values, form);
        },
      }),
      fold("constraint", tr("constraint.add"), {
        submitLabel: tr("constraint.submit"),
        fields: [
          { name: "title", label: tr("constraint.rule"), required: true, placeholder: tr("constraint.rulePlaceholder") },
          { name: "body", label: tr("constraint.body"), type: "textarea", required: true },
        ],
        onSubmit: (values, form) => post("constraints", tr("constraint.done"))({ ...values, createdBy: ctx.HUMAN }, form),
      }));
    const { stage: stageField, verdict } = forms.querySelector('[data-form="stamp"] form').elements;
    stageField.addEventListener("change", () => { verdict.value = stageField.value.endsWith("Fail") ? "fail" : "pass"; });
    return forms;
  }

  /**
   * Sends only the edited fields, for the brief the drawer shows. One that somebody else changed meanwhile is named first, and saving again replaces it.
   * When the server has a newer brief, the form keeps what was typed and the next save goes by the newer one.
   */
  function editBoundaries(issue) {
    const source = drawer;
    const fields = ctx.boundaryFields(issue, true);
    const text = (value) => (Array.isArray(value) ? value.join("\n") : value ?? "");
    const base = Object.fromEntries(fields.map(({ name }) => [name, text(issue[name])]));
    ctx.formDialog({
      title: tr("issue.boundariesOf", { id: issue.id }),
      submitLabel: tr("issue.saveBoundaries"),
      fields,
      onSubmit: async (values) => {
        ctx.checkNeeds(values);
        const edited = fields.filter(({ name }) => text(values[name]) !== base[name]);
        if (!edited.length) return;
        const checkMoved = () => {
          const latest = source.seen.issue;
          const changed = edited.filter(({ name }) => text(latest[name]) !== base[name] && text(latest[name]) !== text(values[name]));
          for (const { name } of changed) base[name] = text(latest[name]);
          if (!changed.length) return;
          const changes = () => changed.map((field) => `${field.label()}: ${text(latest[field.name]).replaceAll("\n", ", ") || "–"}`).join("; ");
          throw ctx.problem(tr("issue.boundaryMoved", { changes }));
        };
        checkMoved();
        const address = `/api/issues/${seg(issue.id)}`;
        try {
          await api("PATCH", address, { ...Object.fromEntries(edited.map(({ name }) => [name, values[name]])), briefHash: source.seen.briefHash });
        } catch (error) {
          if (error.code !== "STALE_BRIEF") throw error;
          source.seen = await api("GET", address);
          live.soon();
          checkMoved();
          throw error;
        }
        live.soon();
      },
    });
  }

  /* ---------- Brief ---------- */

  /** Where the budget comes from and what it left out. */
  function budgetNote({ budgetMode, budgetTokens, budgetRatio, contextWindow, tokenCount, droppedSections = [] }) {
    const source = budgetMode === "dynamic" ? tr("brief.dynamic", { percent: number(budgetRatio * 100, { maximumSignificantDigits: 3 }), window: number(contextWindow) })
      : budgetMode === "fixed" ? tr("brief.fixed") : tr("brief.unknown");
    const sections = () => droppedSections.map((name) => label("briefSection", name)()).join(", ");
    const known = Number.isFinite(budgetTokens); // null means unknown, while 0 is a budget nothing fits in
    return [source, budgetTokens === 0 && [" ", tr("brief.zero")], known && tokenCount > budgetTokens && [" ", tr("brief.over")], droppedSections.length > 0 && [" ", tr("brief.left", { sections })]];
  }

  const compileBrief = (id) => attempt(async () => {
    const target = drawer;
    const brief = await api("GET", `/api/issues/${seg(id)}/brief`);
    if (drawer !== target) return;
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
          h("label", null, h("strong", null, Number.isFinite(brief.budgetTokens) ? tr("brief.tokensOf", { count: brief.tokenCount, budget: brief.budgetTokens }) : tr("brief.tokens", { count: brief.tokenCount })),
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
    return h("li.event", { "data-kind": event.kind, "data-seq": event.seq },
      h("div.event-head", null, h("span.dot"), h("span.grow", null, h("strong", null, event.agent || "hub"), " ", label("event", event.kind)), ctx.timeEl(event.createdAt)),
      event.summary && h("p", null, eventText(event)),
      event.issueId ? h("a.mono", { href: `#/board/${seg(event.issueId)}` }, event.issueId) : event.specId && h("a.mono", { href: `#/specs/${seg(event.specId)}` }, event.specId));
  }

  /** Adds what is new on top and keeps the other rows, so neither the scroll position nor a focused link is lost. */
  function syncEvents(list, newest, nothing) {
    const wanted = new Set(newest.map((event) => String(event.seq)));
    for (const row of [...list.children]) if (!wanted.has(row.dataset.seq)) row.remove();
    const top = Number(list.firstElementChild?.dataset.seq ?? -1);
    list.prepend(...newest.filter((event) => event.seq > top).map(renderEvent));
    if (!newest.length) ctx.setChildren(list, h("li.muted", null, nothing));
  }

  const renderFeed = () => syncEvents(feed, ctx.recentEvents().slice(0, FEED_SHOWN), tr("board.noActivity"));

  function onEvent(event) {
    if (event.kind === "claim.conflict" && event.payload?.conflicting_issue_id) {
      const { requested_pattern, conflicting_issue_id, conflicting_agent, conflicting_pattern } = event.payload;
      if (!conflicts.has(event.issueId)) conflicts.set(event.issueId, new Map());
      conflicts.get(event.issueId).set(JSON.stringify([requested_pattern, conflicting_issue_id, conflicting_agent, conflicting_pattern]), event);
    }
    if (!root.hidden) live.soon();
  }

  return { show, hide, onEvent };
}
