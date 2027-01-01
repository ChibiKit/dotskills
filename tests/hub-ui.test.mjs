// node --test tests/hub-ui.test.mjs
// 허브 웹 UI 를 모의 HTTP+SSE 서버와 실제 헤드리스 Chrome 으로 확인한다.
// 환경변수는 support/chrome.mjs 에 있다. 실제 서버와의 확인은 hub-live.test.mjs 가 한다.
import test, { describe } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createTempDir } from "../scripts/lib/tmp-cleanup.mjs";
import { findChrome, layoutProblems, openBrowser, until } from "./support/chrome.mjs";

const UI = fileURLToPath(new URL("../engine/src/hub/ui/", import.meta.url));
const LOCALES = ["en", "ko", "ja", "zh-CN", "zh-TW", "es", "fr", "de"];
const SCRIPTS = ["app.js", "i18n.js", "messages.js", "specs.js", "board.js", "artifacts.js", ...LOCALES.map((code) => `locales/${code}.js`)];
const dictionaries = Object.fromEntries(await Promise.all(LOCALES.map(async (code) => [code, (await import(`../engine/src/hub/ui/locales/${code}.js`)).default])));
const ASSETS = ["index.html", "styles.css", ...SCRIPTS];
const read = (name) => fs.readFileSync(path.join(UI, name), "utf8");
const TOKEN = crypto.randomBytes(16).toString("hex");
const XSS = `<img src=x onerror="window.__xss=1"><script>window.__xss=1</script>`;

/* ---------- 정적 검사 ---------- */

test("정적 자산: 화면 파일은 모의 서버가 내주는 목록과 같다", () => assert.deepEqual(fs.readdirSync(UI, { recursive: true }).map((name) => name.replaceAll("\\", "/")).filter((name) => name !== "locales").sort(), [...ASSETS].sort()));
/* ---------- 모의 서버: 계약에 없는 키를 보내면 400 으로 거절한다 ---------- */

const MOCKUP = `<!doctype html><meta charset="utf-8"><title>Mockup</title><style>
body{margin:0;font:16px system-ui;color:#17303a;background:#f2f7f6}header{padding:28px 48px;background:#0f4c4a;color:#fff;font-size:22px;font-weight:600}
main{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:20px;padding:36px 48px}section{padding:24px;border-radius:12px;background:#fff}b{display:block;font-size:34px}
</style><header>Release readiness</header><main><section>Checks passed<b>18 of 20</b></section><section>Open reviews<b>3</b></section><section>Blocked work<b>1</b></section></main><p id="probe" style="padding:0 48px"></p><script>
let result = "isolated"; try { parent.__xss = 1; result = "escaped"; } catch {}
// 프레임 크기는 스크립트보다 늦게 정해질 수 있고, 그때 resize 가 오지 않기도 한다.
const timer = setInterval(() => { if (!innerWidth) return; clearInterval(timer); document.getElementById("probe").textContent = "Frame is " + result + " at " + innerWidth + "px"; parent.postMessage({ probe: result, width: innerWidth, origin: String(self.origin) }, "*"); }, 20);
</script>`;
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const BODY_KEYS = {
  "POST propose": "title northStar nodes createdBy forceNew", "PATCH spec": "title northStar status author note", "POST nodes": "kind title body priority checked immutable createdBy",
  "POST revise": "title northStar note author addNodes updateNodes", "PATCH node": "title body priority checked", "POST resolve": "action note amendedText", "POST generate": "",
  "POST issue": "title goal specId parentId priority assignee owns reads needs fails verifyCmd", "PATCH issue": "title goal status priority assignee owns reads needs fails verifyCmd briefHash",
  "POST claims": "agent patterns mode", "DELETE claims": "agent", "POST constraints": "title body createdBy", "POST artifact": "issueId specId title mimeType contentBase64 createdBy",
  "POST stamps": "stage commitSha testCmd testSummary reviewerModel authorModel artifactSha256 verdict notes briefHash",
};

const MIMES = ["text/html", "image/svg+xml", "image/png", "image/jpeg", "image/webp", "application/json", "text/plain", "text/markdown"];

class Refusal extends Error {
  constructor(status, code, message, extra) { super(message); Object.assign(this, { status, code, extra }); }
}

function createHub() {
  const now = (minutesAgo = 0) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
  const db = { specs: [], nodes: [], revisions: [], conflicts: [], issues: [], claims: [], stamps: [], artifacts: [], events: [] };
  const requests = [];
  const streams = new Set();
  let counter = 0;
  const id = (prefix) => `${prefix}-${++counter}`;
  const find = (table, key) => db[table].find((row) => row.id === key) ?? (() => { throw new Refusal(404, "not_found", `${key} does not exist.`); })();

  function emit(kind, fields = {}) {
    const event = { seq: db.events.length + 1, issueId: null, specId: null, agent: "agent-a", kind, summary: "", payload: {}, createdAt: now(fields.ago), ...fields };
    delete event.ago;
    db.events.push(event);
    for (const stream of streams) stream.write(`event: ${kind}\ndata: ${JSON.stringify(event)}\n\n`);
    return event;
  }
  const addSpec = (spec) => { const row = { id: id("SPEC"), status: "draft", version: 1, createdBy: "human", createdAt: now(90), updatedAt: now(5), ...spec }; db.specs.push(row); return row; };
  const addNode = (node) => { const row = { id: id("NODE"), issueId: null, specId: null, body: "", priority: "normal", checked: false, immutable: false, superseded: false, supersededBy: null, position: db.nodes.length, createdBy: "human", createdAt: now(60), updatedAt: now(5), ...node }; db.nodes.push(row); return row; };
  const addIssue = (issue) => {
    const row = { id: `HUB-${db.issues.length + 1}`, specId: null, parentId: null, externalRef: null, goal: "", status: "Todo", priority: "p2", assignee: null, owns: [], reads: [], needs: [], fails: [], verifyCmd: null, createdAt: now(60), updatedAt: now(3), ...issue };
    db.issues.push(row);
    return row;
  };
  const addArtifact = ({ content, ...artifact }) => {
    const row = { id: id("ART"), issueId: null, specId: null, sha256: crypto.createHash("sha256").update(content).digest("hex"), sizeBytes: content.length, createdBy: "agent-a", createdAt: now(4), content, ...artifact };
    row.rawUrl = `/artifacts/${row.id}/raw`;
    db.artifacts.push(row);
    return row;
  };
  const addRevision = (spec, author, note, ago = 0) => db.revisions.push({ id: id("REV"), specId: spec.id, version: spec.version, author, note, createdAt: now(ago),
    snapshot: JSON.stringify({ nodes: db.nodes.filter((node) => node.specId === spec.id).map(({ id: key, kind, title }) => ({ id: key, kind, title })) }) });

  const issueView = (issue) => ({ ...issue, claims: db.claims.filter((row) => row.issueId === issue.id), stamps: db.stamps.filter((row) => row.issueId === issue.id),
    artifactCount: db.artifacts.filter((row) => row.issueId === issue.id).length, constraintCount: db.nodes.filter((row) => row.issueId === issue.id && row.kind === "Constraint").length });
  const specView = (spec) => ({ ...spec, nodeCount: db.nodes.filter((row) => row.specId === spec.id).length });
  const publicArtifact = ({ content, ...artifact }) => artifact;
  const openConflicts = (specId) => db.conflicts.filter((row) => row.status === "open" && row.sourceSpecId === specId);

  const PROOF = { R2Pass: "R2Pass", Done: "DoneProof" };
  const routes = [
    ["GET", /^\/api\/health$/, () => ({ version: "0.0.0", dbPath: "hub.db", uptimeMs: 1 })],
    ["GET", /^\/api\/specs$/, () => db.specs.map(specView)],
    ["POST", /^\/api\/specs\/propose$/, ([], body) => {
      const similar = db.specs.filter((spec) => spec.title.split(" ")[0] === body.title.split(" ")[0]).map((spec) => ({ specId: spec.id, title: spec.title, score: 0.87, diffSummary: "shared: payment; only in proposal: mobile layout", shared: ["payment"], onlyProposed: ["mobile layout"], onlyExisting: [] }));
      if (similar.length && !body.forceNew) return { action: "similar_found", spec: null, similar, conflicts: [] };
      const spec = addSpec({ title: body.title, northStar: body.northStar });
      emit("spec.proposed", { specId: spec.id });
      return { action: "created", spec, similar, conflicts: [] };
    }, "POST propose"],
    ["GET", /^\/api\/specs\/([^/]+)$/, ([key]) => ({ spec: specView(find("specs", key)), nodes: db.nodes.filter((row) => row.specId === key), revisions: db.revisions.filter((row) => row.specId === key), linkedIssues: db.issues.filter((row) => row.specId === key) })],
    ["PATCH", /^\/api\/specs\/([^/]+)$/, ([key], { author, note, ...body }) => {
      if (body.status === "approved" && openConflicts(key).length) throw new Refusal(409, "open_rule_conflict", "Open rule conflicts block approval.", { specId: key, conflictIds: openConflicts(key).map((row) => row.id) });
      return Object.assign(find("specs", key), body);
    }, "PATCH spec"],
    ["POST", /^\/api\/specs\/([^/]+)\/nodes$/, ([key], body) => addNode({ specId: key, ...body }), "POST nodes"],
    ["POST", /^\/api\/specs\/([^/]+)\/revise$/, ([key], body) => {
      if (!body.note) throw new Refusal(400, "invalid_input", "A revision needs a note.");
      const spec = find("specs", key);
      for (const field of ["title", "northStar"]) if (body[field]) spec[field] = body[field];
      for (const { id: nodeId, ...change } of body.updateNodes ?? []) Object.assign(find("nodes", nodeId), change);
      for (const node of body.addNodes ?? []) addNode({ specId: key, ...node });
      spec.version += 1;
      addRevision(spec, body.author, body.note);
      emit("spec.revised", { specId: key });
      return { spec };
    }, "POST revise"],
    ["POST", /^\/api\/specs\/([^/]+)\/generate-issues$/, ([key]) => {
      const made = db.nodes.filter((row) => row.specId === key && row.kind === "Requirement" && !row.superseded && !db.issues.some((issue) => issue.title === row.title));
      return made.map((row) => addIssue({ specId: key, title: row.title, goal: row.body }));
    }, "POST generate"],
    ["PATCH", /^\/api\/nodes\/([^/]+)$/, ([key], body) => {
      const node = find("nodes", key);
      if (node.immutable) throw new Refusal(409, "immutable_node", `${key} is immutable`, { nodeId: key });
      emit("spec.updated", { specId: node.specId });
      return Object.assign(node, body);
    }, "PATCH node"],
    ["DELETE", /^\/api\/nodes\/([^/]+)$/, ([key]) => { db.nodes = db.nodes.filter((row) => row.id !== key); return {}; }],
    ["GET", /^\/api\/conflicts$/, (_, __, query) => db.conflicts.filter((row) => [row.sourceSpecId, row.targetSpecId].includes(query.get("specId")))],
    ["POST", /^\/api\/conflicts\/([^/]+)\/resolve$/, ([key], body) => {
      if (!["supersede", "keep-existing", "amend"].includes(body.action) || !body.note) throw new Refusal(400, "invalid_input", "Choose an action and explain it.");
      const found = find("conflicts", key);
      const source = found.sourceNodeId ? find("nodes", found.sourceNodeId) : find("specs", found.sourceSpecId);
      if (Boolean(body.amendedText) !== (body.action === "amend")) throw new Refusal(400, "invalid_input", "amend needs amendedText, the new proposal text");
      if (body.action === "amend") {
        if (/allow/i.test(body.amendedText)) throw new Refusal(409, "still_contradicts", "the amended text still contradicts the rule", { conflictId: key, nodeId: found.targetNodeId });
        source[found.sourceNodeId ? "body" : "northStar"] = body.amendedText;
      }
      const conflict = Object.assign(found, { status: "resolved", resolutionAction: body.action, resolutionNote: body.note, resolvedAt: now() });
      if (body.action === "supersede") Object.assign(find("nodes", conflict.targetNodeId), { superseded: true, supersededBy: conflict.sourceNodeId ?? conflict.sourceSpecId });
      emit("conflict.resolved", { specId: conflict.sourceSpecId, summary: conflict.summary, payload: { clash: conflict.clash } });
      return { conflict, supersededNodeId: body.action === "supersede" ? conflict.targetNodeId : null };
    }, "POST resolve"],
    ["GET", /^\/api\/issues$/, () => db.issues.map(issueView)],
    ["POST", /^\/api\/issues$/, (_, body) => { const issue = addIssue(body); emit("issue.created", { issueId: issue.id }); return issue; }, "POST issue"],
    ["GET", /^\/api\/issues\/([^/]+)$/, ([key]) => {
      const issue = find("issues", key);
      const { claims, stamps } = issueView(issue);
      return { issue, claims, stamps, nodes: db.nodes.filter((row) => row.issueId === key), artifacts: db.artifacts.filter((row) => row.issueId === key).map(publicArtifact), events: db.events.filter((row) => row.issueId === key) };
    }],
    ["PATCH", /^\/api\/issues\/([^/]+)$/, ([key], body) => {
      const proof = PROOF[body.status];
      if (proof && !db.stamps.some((row) => row.issueId === key && row.stage === proof && row.verdict === "pass")) throw new Refusal(422, "proof_required", `${key} cannot move to ${body.status}: needs a ${proof} stamp`, { issueId: key, to: body.status, reason: body.status === "Done" ? "needs_done_proof" : "needs_r2_pass" });
      const from = find("issues", key).status;
      const issue = Object.assign(find("issues", key), body);
      emit(body.status ? "issue.status" : "issue.updated", { issueId: key, ...(body.status && { summary: `${from} -> ${body.status}`, payload: { from, to: body.status } }) });
      return issue;
    }, "PATCH issue"],
    ["POST", /^\/api\/issues\/([^/]+)\/claims$/, ([key], { agent, patterns, mode = "own" }) => {
      const held = db.claims.find((row) => row.active && row.issueId !== key && patterns.includes(row.pattern));
      if (held) {
        const conflict = { requested_pattern: held.pattern, conflicting_issue_id: held.issueId, conflicting_agent: held.agent, conflicting_pattern: held.pattern };
        const message = `${held.pattern} overlaps ${held.pattern} owned by ${held.agent} for ${held.issueId}`;
        emit("claim.conflict", { issueId: key, agent, summary: message, payload: conflict });
        throw new Refusal(409, "claim_conflict", message, { conflict });
      }
      for (const pattern of patterns) db.claims.push({ id: id("CLM"), issueId: key, agent, pattern, mode, active: true, claimedAt: now(), releasedAt: null });
      emit("claim.acquired", { issueId: key, agent, summary: patterns.join(", ") });
      return {};
    }, "POST claims"],
    ["DELETE", /^\/api\/issues\/([^/]+)\/claims$/, ([key], { agent }) => {
      for (const row of db.claims) if (row.issueId === key && (!agent || row.agent === agent)) row.active = false;
      emit("claim.released", { issueId: key, agent, summary: "1 claims released", payload: { count: 1 } });
      return {};
    }, "DELETE claims"],
    ["POST", /^\/api\/issues\/([^/]+)\/stamps$/, ([key], body) => {
      db.stamps.push({ id: id("STP"), issueId: key, createdAt: now(), ...body });
      emit("stamp.recorded", { issueId: key, agent: body.reviewerModel, summary: `${body.stage} ${body.verdict}`, payload: { stage: body.stage, verdict: body.verdict } });
      return {};
    }, "POST stamps"],
    ["POST", /^\/api\/issues\/([^/]+)\/constraints$/, ([key], body) => {
      addNode({ issueId: key, kind: "Constraint", immutable: true, ...body });
      emit("constraint.added", { issueId: key, agent: "human", summary: `Constraint added: ${body.title}`, payload: { nodeKind: "Constraint", change: "added" } });
      return {};
    }, "POST constraints"],
    ["GET", /^\/api\/issues\/([^/]+)\/brief$/, ([key], _, query) => {
      const issue = find("issues", key);
      assert.equal(query.size, 0, "예산은 서버가 정한다");
      const budget = db.briefBudget ?? { budgetMode: "dynamic", budgetTokens: 4000, contextWindow: 200000, budgetRatio: 0.02, truncated: false, droppedSections: [] };
      const compact = [`ISSUE ${issue.id} ${issue.status} ${issue.priority}`, `GOAL ${issue.goal}`, `OWNS ${issue.owns.join(" ")}`, `READS ${issue.reads.join(" ")}`, `NEEDS ${issue.needs.join(" ")}`, ...issue.fails.map((text) => `FAIL ${text}`), `VERIFY ${issue.verifyCmd}`].join("\n");
      return { issueId: key, briefHash: crypto.createHash("sha256").update(compact).digest("hex"), ...budget, tokenCount: 318, authority: "HUB-OVER-SUMMARY", compact, structured: { id: issue.id, owns: issue.owns } };
    }],
    ["GET", /^\/api\/artifacts$/, () => db.artifacts.map(publicArtifact)],
    ["POST", /^\/api\/artifacts$/, (_, { contentBase64, ...body }) => {
      if (!MIMES.includes(body.mimeType)) throw new Refusal(422, "unsupported_mime", `${body.mimeType} is not allowed.`);
      const artifact = addArtifact({ ...body, content: Buffer.from(contentBase64, "base64") });
      emit("artifact.added", { issueId: artifact.issueId, agent: body.createdBy, summary: artifact.title });
      return publicArtifact(artifact);
    }, "POST artifact"],
    ["GET", /^\/api\/events$/, (_, __, query) => db.events.filter((row) => row.seq > Number(query.get("sinceSeq"))).slice(0, Number(query.get("limit")))],
  ];

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://hub.local");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const send = (status, type, content, headers = {}) => { res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", ...headers }); res.end(content); };
    const reply = (status, value) => send(status, "application/json", JSON.stringify(value));
    try {
      if (url.pathname === "/") {
        return send(200, "text/html; charset=utf-8", read("index.html").replace("__DOTSKILLS_TOKEN__", TOKEN), {
          "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'",
        });
      }
      const asset = url.pathname.match(/^\/assets\/([\w./-]+)$/)?.[1];
      if (asset && ASSETS.includes(asset)) return send(200, asset.endsWith(".css") ? "text/css" : "text/javascript", read(asset));
      if (url.pathname === "/api/events/stream") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
        res.write(": open\n\n");
        for (const event of db.events.filter((row) => row.seq > Number(url.searchParams.get("sinceSeq")))) res.write(`event: ${event.kind}\ndata: ${JSON.stringify(event)}\n\n`);
        streams.add(res);
        return res.on("close", () => streams.delete(res));
      }
      const raw = url.pathname.match(/^\/artifacts\/([^/]+)\/raw$/)?.[1];
      if (raw) { const artifact = find("artifacts", raw); return send(200, artifact.mimeType === "text/markdown" ? "text/plain; charset=utf-8" : artifact.mimeType, artifact.content, { "Content-Security-Policy": "sandbox allow-scripts", "X-Content-Type-Options": "nosniff" }); }
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined;
      if (req.method !== "GET") {
        requests.push({ method: req.method, path: url.pathname, token: req.headers["x-dotskills-token"], body });
        if (req.headers["x-dotskills-token"] !== TOKEN) throw new Refusal(403, "csrf_invalid", "Missing token.");
      }
      for (const [method, pattern, handle, shape] of routes) {
        const match = method === req.method && url.pathname.match(pattern);
        if (!match) continue;
        const extra = shape && Object.keys(body ?? {}).filter((key) => !BODY_KEYS[shape].split(" ").includes(key));
        if (extra?.length) throw new Refusal(400, "unknown_field", `${shape}: ${extra}`);
        return reply(200, { ok: true, data: handle(match.slice(1).map(decodeURIComponent), body, url.searchParams) });
      }
      throw new Refusal(404, "not_found", url.pathname);
    } catch (error) {
      reply(error.status ?? 500, { ok: false, error: { code: error.code ?? "internal", message: error.message, ...error.extra } });
    }
  });
  return { db, requests, streams, server, emit, addSpec, addNode, addIssue, addArtifact, addRevision, now };
}

/** 서버처럼 한 줄 글과 나눈 값을 함께 준다. */
const clashOf = (sourceText, rule) => ({
  summary: `"${sourceText}" contradicts ${rule.kind} ${rule.id} "${rule.title}"`, clash: { sourceText, ruleKind: rule.kind, ruleId: rule.id, ruleText: rule.title },
});

function seed(hub) {
  const spec = hub.addSpec({ title: "Checkout that survives a dropped connection", northStar: "A customer never pays twice and never loses a cart.", status: "review", version: 3 });
  const older = hub.addSpec({ title: "Payment retries", northStar: "Failed payments recover without support.", status: "approved", version: 5 });
  hub.addSpec({ title: XSS, northStar: XSS });
  const node = (kind, title, more = {}) => hub.addNode({ specId: spec.id, kind, title, ...more });
  node("Goal", "Resume an interrupted checkout in under two seconds");
  node("Requirement", "Persist the cart after every change", { body: "Write before the screen confirms the change.", priority: "p0" });
  node("Requirement", "Retry a payment with the same idempotency key", { priority: "p1" });
  node("Requirement", XSS, { body: XSS });
  node("Invariant", "One order has at most one captured payment", { priority: "p0" });
  node("AcceptanceCheck", "Killing the app during payment leaves one order", { checked: true });
  node("AcceptanceCheck", "The cart is unchanged after a restart");
  node("NonGoal", "Offline payment");
  const rule = node("Constraint", "Never store card numbers on the device", { immutable: true });
  node("Decision", "Poll for the payment result every second", { superseded: true, supersededBy: "SPEC-9", body: "Replaced by the event stream." });
  node("Decision", "Listen to the event stream for the result", { immutable: true });
  const target = hub.addNode({ specId: older.id, kind: "Decision", title: "Cache the card for retries" });
  hub.db.conflicts.push({ id: "CONF-1", sourceSpecId: spec.id, sourceNodeId: rule.id, targetSpecId: older.id, targetNodeId: target.id, kind: "rule_conflict", summary: "Payment retries caches the card on the device. This spec forbids it.", score: 0.91, status: "open", resolutionAction: "", resolutionNote: "", createdAt: hub.now(8), resolvedAt: null });
  const draft = hub.addSpec({ title: "Card on file", northStar: "Allow the app to keep card numbers." });
  const wish = hub.addNode({ specId: draft.id, kind: "Requirement", title: "One-tap payment", body: "Allow card numbers on the device." });
  for (const [id, sourceNodeId] of [["CONF-2", null], ["CONF-3", wish.id]]) hub.db.conflicts.push({ ...hub.db.conflicts[0], id, sourceSpecId: draft.id, sourceNodeId, targetSpecId: spec.id, targetNodeId: rule.id, ...clashOf(id, rule) });
  const at = spec.version;
  for (const [version, author, note, ago] of [[1, "human", "First draft from the planning discussion.", 2880], [2, "agent-a", "Polling missed results on slow networks, so the event stream replaces it.", 300], [3, "human", "Added the restart check after the review.", 40]]) { spec.version = version; hub.addRevision(spec, author, note, ago); }
  spec.version = at;

  const issue = (title, more) => hub.addIssue({ title, specId: spec.id, ...more });
  const root = issue("Make checkout resumable", { status: "InProgress", priority: "p0", assignee: "agent-a", goal: "Checkout continues where it stopped.", owns: ["src/checkout/resume.rs", "src/checkout/state.rs", "tests/resume.rs"], reads: ["src/cart/model.rs"], needs: ["HUB-2"], fails: ["Resuming twice created a second order"], verifyCmd: "cargo test --test resume" });
  issue("Persist the cart after every change", { status: "Done", priority: "p0", assignee: "agent-b", parentId: root.id, owns: ["src/cart/store.rs"] });
  issue("Retry a payment with the same key", { status: "R1Review", priority: "p1", assignee: "agent-c", parentId: root.id, needs: ["HUB-2"], owns: ["src/payment/retry.rs"] });
  issue("Show the restored cart on launch", { status: "Todo", assignee: null, parentId: root.id, needs: ["HUB-1", "HUB-2"], owns: ["src/ui/launch.rs"] });
  issue("Reject a repeated webhook", { status: "R1Fix", priority: "p1", assignee: "agent-b", parentId: "HUB-3", owns: ["src/payment/webhook.rs"] });
  issue("Measure resume time", { status: "R2Pass", priority: "p3", assignee: "agent-a", owns: ["benches/resume.rs"] });
  issue(XSS, { status: "Todo", priority: "p3", goal: XSS, assignee: XSS, owns: [XSS] });
  const claim = (issueId, agent, pattern) => hub.db.claims.push({ id: `CLM-${pattern}`, issueId, agent, pattern, mode: "own", active: true, claimedAt: hub.now(12), releasedAt: null });
  claim("HUB-1", "agent-a", "src/checkout/resume.rs");
  claim("HUB-3", "agent-c", "src/payment/retry.rs");
  const stamp = (issueId, stage, verdict, ago) => hub.db.stamps.push({ id: `STP-${issueId}-${stage}`, issueId, stage, verdict, commitSha: "4f1c2ab97d03", testCmd: "cargo test", testSummary: "42 passed", reviewerModel: "reviewer-x", authorModel: "author-y", artifactSha256: null, notes: null, createdAt: hub.now(ago) });
  stamp("HUB-2", "R1Pass", "pass", 90); stamp("HUB-2", "R2Pass", "pass", 60); stamp("HUB-2", "DoneProof", "pass", 50);
  stamp("HUB-5", "R1Fail", "fail", 20); stamp("HUB-6", "R1Pass", "pass", 30); stamp("HUB-6", "R2Pass", "pass", 10);
  hub.addNode({ issueId: "HUB-1", kind: "Constraint", title: "Check the order id before resuming", body: "A second resume must be a no-op.", immutable: true });
  hub.addArtifact({ issueId: "HUB-1", specId: spec.id, title: "Release readiness mockup", mimeType: "text/html", content: Buffer.from(MOCKUP) });
  hub.addArtifact({ issueId: "HUB-1", title: "Resume flow", mimeType: "image/svg+xml", content: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><script>try{parent.__xss=1}catch{}</script><rect width="400" height="200" fill="#dfe8ff"/><circle cx="200" cy="100" r="50" fill="#2f4fd0"/></svg>`) });
  hub.addArtifact({ issueId: "HUB-6", title: "Launch screen", mimeType: "image/png", content: Buffer.from(PNG, "base64") });
  hub.addArtifact({ issueId: "HUB-6", title: "Resume benchmark", mimeType: "application/json", content: Buffer.from(JSON.stringify({ note: XSS, medianMs: 840 })) });
  // 첫 쪽(100건)보다 많아야 이어 읽기를 확인할 수 있다.
  for (let n = 1; n <= 130; n++) hub.emit("agent.log", { issueId: "HUB-6", agent: "agent-a", summary: `Benchmark run ${n} finished`, ago: 200 - n });
  hub.emit("claim.acquired", { issueId: "HUB-1", summary: "src/checkout/resume.rs", ago: 12 });
  hub.emit("stamp.recorded", { issueId: "HUB-6", agent: "reviewer-x", summary: "R2Pass pass, 42 tests", ago: 10 });
  hub.emit("artifact.added", { issueId: "HUB-1", summary: "Release readiness mockup", ago: 4 });
  hub.emit("agent.log", { issueId: "HUB-7", agent: XSS, summary: XSS, ago: 3 });
  return { spec, older };
}

/* ---------- 브라우저 시험 ---------- */

/** 시나리오마다 서버와 Chrome 을 따로 띄워 함께 돌린다. 끝나면 토큰·주입·콘솔 오류를 똑같이 확인한다. */
const scenario = (name, run, { readOnly = false } = {}) => test(name, { timeout: 120_000 }, async (t) => {
  const hub = createHub();
  const seeded = seed(hub);
  hub.server.listen(0, "127.0.0.1");
  await once(hub.server, "listening");
  // 화면 언어는 브라우저를 따르므로, 시험하는 PC 의 언어와 상관없이 영어로 연다.
  const page = await openBrowser("about:blank");
  await page.send("Emulation.setUserAgentOverride", { userAgent: await page.evaluate(() => navigator.userAgent), acceptLanguage: "en-US" });
  await page.send("Page.navigate", { url: `http://127.0.0.1:${hub.server.address().port}/` });
  t.after(async () => {
    await page.close();
    hub.server.closeAllConnections();
    hub.server.close();
  });
  const sent = (method, suffix) => hub.requests.filter((item) => item.method === method && item.path.endsWith(suffix)).at(-1);
  const clean = async (label) => assert.deepEqual(await page.evaluate(layoutProblems), [], label);
  const visit = (hash) => page.evaluate((value) => { location.hash = value; }, hash);
  const expectedRefusals = [];
  await page.see("#live", "Live");
  await run({ t, hub, page, sent, clean, visit, expectedRefusals, ...seeded });
  assert.equal(hub.requests.length === 0, readOnly, "보기만 하는 시나리오만 변경 요청이 없다");
  assert.deepEqual(hub.requests.filter((item) => item.token !== TOKEN), [], "모든 변경 요청에 토큰이 있다");
  assert.equal(await page.evaluate(() => window.__xss), undefined, "주입한 스크립트가 실행되지 않았다");
  assert.deepEqual(page.errors.filter((text) => !expectedRefusals.some((part) => /\b4(09|22)\b/.test(text) && text.includes(part))), [], "콘솔 오류");
});

describe("브라우저", { concurrency: 4, skip: !findChrome() && "Chrome 이 없다 (DOTSKILLS_CHROME 로 지정)" }, () => {
scenario("기획서 화면", async ({ t, hub, page, sent, clean, visit, expectedRefusals, spec, older }) => {
  await t.test("기획서: 블록 편집, 잠금, 충돌 해소", async () => {
    await page.see(".spec-item[aria-current]", spec.title);
    assert.equal(await page.evaluate(() => document.querySelectorAll(".node-group").length), 7);
    await page.see(".editor-bar .badge.conflict", "1 rule conflict");
    await page.see(".conflicts-lead", "Approval is blocked");
    assert.equal(await page.evaluate(() => [...document.querySelectorAll(".editor-bar button")].find((el) => el.textContent === "approved").disabled), true);
    assert.equal(await page.evaluate(() => document.querySelectorAll(".node.is-locked :is(input:not(.check), textarea, .node-delete)").length), 0, "잠긴 블록에는 편집·삭제가 없다");
    await page.see(".node.is-superseded .badge.superseded", "Superseded by SPEC-9");
    assert.equal(await page.evaluate(() => [...document.querySelectorAll(".conflict-card button")].find((el) => el.textContent === "Amend Proposal").disabled), true, "잠긴 블록은 고쳐 쓸 수 없다");
    assert.equal(await page.evaluate(() => [...document.querySelectorAll("textarea.node-title")].some((el) => el.value.includes("<script>"))), true, "태그는 글자 그대로 보인다");
    await clean("기획서");
    await page.shot("1-specs.png");

    await page.click('[data-kind="AcceptanceCheck"] .node:not([data-checked]) .check');
    await page.see('[data-kind="AcceptanceCheck"] .count', "2 of 2 passed");
    assert.deepEqual(sent("PATCH", hub.db.nodes.find((node) => node.title.startsWith("The cart")).id).body, { checked: true });

    // 메모가 비면 보내지 않는다.
    await page.click(".conflict-card button", "Supersede Existing");
    assert.equal(sent("POST", "/resolve"), undefined);
    await page.fill(".conflict-card input", "Card numbers must stay off the device.");
    await page.click(".conflict-card button", "Supersede Existing");
    await until(() => page.evaluate(() => !document.querySelector(".conflict-card")), "충돌 카드 사라짐");
    assert.deepEqual(sent("POST", "/resolve").body, { action: "supersede", note: "Card numbers must stay off the device." });
    await page.click(".editor-bar button", "approved");
    await page.see(".spec-item[aria-current] .spec-status", "approved");
  });

  await t.test("기획서: 제안 고쳐 쓰기는 새 글이 있어야 하고 화면과 저장된 글을 함께 바꾼다", async () => {
    const draft = hub.db.specs.find((row) => row.title === "Card on file");
    const card = (id) => `.conflict-card[data-conflict="${id}"]`;
    const resolves = () => hub.requests.filter((item) => item.path.endsWith("/resolve")).length;
    const before = resolves();
    await visit(`#/specs/${draft.id}`);
    await page.click(`${card("CONF-2")} button`, "Amend Proposal");
    await page.see(`${card("CONF-2")} .field-label`, "New North Star");
    assert.equal(await page.evaluate((s) => document.querySelector(s).value, `${card("CONF-2")} textarea`), draft.northStar);
    await clean("고쳐 쓰기");
    await page.fill(`${card("CONF-2")} input`, "Use the payment provider.");
    await page.fill(`${card("CONF-2")} textarea`, " ");
    await page.click(`${card("CONF-2")} button`, "Save Amended Text");
    assert.equal(resolves(), before, "새 글이 비면 보내지 않는다");
    expectedRefusals.push("/conflicts/CONF-2/resolve");
    await page.fill(`${card("CONF-2")} textarea`, "Allow card numbers in the app.");
    await page.click(`${card("CONF-2")} button`, "Save Amended Text");
    await page.see(".toast", "still contradicts");
    hub.emit("spec.updated", { specId: draft.id });
    await new Promise((done) => setTimeout(done, 600));
    assert.equal(await page.evaluate((s) => document.querySelector(s)?.value, `${card("CONF-2")} textarea`), "Allow card numbers in the app.", "거절된 글은 실시간 갱신에도 남는다");
    await page.fill(`${card("CONF-2")} textarea`, "Pay with a token from the provider.");
    await page.click(`${card("CONF-2")} button`, "Save Amended Text");
    await until(() => page.evaluate((s) => !document.querySelector(s), card("CONF-2")), "충돌 카드 사라짐");
    assert.equal(draft.northStar, "Pay with a token from the provider.");
    assert.equal(await page.evaluate(() => document.querySelector(".north-star-text").value), draft.northStar);

    await page.click(`${card("CONF-3")} button`, "Amend Proposal");
    await page.see(`${card("CONF-3")} .field-label`, "One-tap payment");
    await page.click(`${card("CONF-3")} button`, "Cancel");
    await page.fill(`${card("CONF-3")} input`, "The provider's token is allowed.");
    await page.click(`${card("CONF-3")} button`, "Supersede Existing");
    await until(() => page.evaluate(() => !document.querySelector(".conflict-card")), "충돌 카드 사라짐");
    const wish = hub.db.nodes.find((row) => row.title === "One-tap payment");
    assert.equal(hub.db.nodes.find((row) => row.title.startsWith("Never store card")).supersededBy, wish.id);
    await visit(`#/specs/${spec.id}`);
    await page.see(".node.is-superseded .badge.superseded", `Superseded by ${wish.id}`);
  });

  await t.test("기획서: 블록 추가, 이슈 생성, 개정 이력", async () => {
    await page.click('[data-kind="Requirement"] .add-node');
    await page.fill('[data-kind="Requirement"] .add-slot input[name=title]', "Warn before a cart expires");
    await page.click('[data-kind="Requirement"] .add-slot button[type=submit]');
    await page.see('[data-kind="Requirement"] .count', "4");
    assert.equal(sent("POST", "/nodes").body.immutable, false);
    await page.click(".editor-bar button", "Generate Issues");
    await page.see(".linked", "Warn before a cart expires");

    await page.click(".editor-bar button", "Revise");
    await page.fill('dialog [name="note"]', "Support asked for a clearer promise.");
    await page.fill('dialog [name="addTitles"]', "Explain why a payment is retried");
    await clean("개정 대화상자");
    await page.click("dialog button[type=submit]", "Save as v4");
    await page.see(".history", "v4 history");
    assert.deepEqual(sent("POST", "/revise").body, { note: "Support asked for a clearer promise.", author: "human", addNodes: [{ kind: "Requirement", title: "Explain why a payment is retried", body: "" }] });
    await page.click(".history");
    await page.see('.revisions [data-version="4"]', "Support asked for a clearer promise.");
    await page.click('.revisions [data-version="2"] summary');
    await page.see('.revisions [data-version="2"] .superseded', "Superseded");
    await clean("이력 서랍");
    await page.key("Escape");
    await until(() => page.evaluate(() => document.getElementById("drawer").hidden), "서랍 닫힘");
  });

  await t.test("기획서: 편집 중에 온 변경은 입력을 지우지 않는다", async () => {
    await page.fill(".north-star textarea", "Half-typed thought");
    hub.db.specs[0].title = "Renamed elsewhere";
    hub.emit("spec.updated", { specId: spec.id });
    await page.see(".stale-bar", "changed somewhere else");
    assert.equal(await page.evaluate(() => document.querySelector(".north-star textarea").value), "Half-typed thought");
    await page.key("Escape");
    await page.click(".stale-bar button");
    await until(() => page.evaluate(() => document.querySelector(".spec-title").value === "Renamed elsewhere"), "새 제목");
  });

  await t.test("새 기획서: 비슷한 기획서를 먼저 보여 준다", async () => {
    await page.click("#new-spec");
    await page.fill('dialog [name="title"]', "Payment retries on mobile");
    await page.fill('dialog [name="northStar"]', "Retries work on a phone.");
    await page.click("dialog button[type=submit]");
    await page.see("dialog .similar", "87% similar");
    await page.see("dialog .diff-summary", "only in proposal: mobile layout");
    await clean("비교 대화상자");
    await page.click("dialog .similar button", "Revise Existing Spec");
    await page.see("dialog h2", `Revise ${older.title}`);
    assert.equal(await page.evaluate(() => document.querySelector('dialog [name="title"]').value), "Payment retries on mobile");
    await page.key("Escape");

    await page.click("#new-spec");
    await page.fill('dialog [name="title"]', "Payment retries on mobile");
    await page.fill('dialog [name="northStar"]', "Retries work on a phone.");
    await page.click("dialog button[type=submit]");
    await page.click("dialog button", "Force Create New");
    await page.see(".spec-item[aria-current]", "Payment retries on mobile");
    assert.equal(sent("POST", "/propose").body.forceNew, true);
  });
});

scenario("보드 화면", async ({ t, hub, page, sent, clean, visit, expectedRefusals }) => {
  await t.test("보드: 칸반, 실시간 이벤트, 파일 충돌", async () => {
    await page.click(".tab", "Board");
    await page.see(".card", "Make checkout resumable");
    assert.equal(await page.evaluate(() => document.querySelectorAll(".column").length), 6);
    await page.see('.column[data-status="R1Fix"] .stamp', "R1 fail");
    await clean("칸반");
    hub.emit("agent.log", { issueId: "HUB-1", summary: "Pushed while you watch" });
    await page.see(".feed-panel .event", "Pushed while you watch");

    await visit("#/board/HUB-5");
    await page.click('[data-form="claim"] summary');
    await page.fill('[data-form="claim"] [name="agent"]', "agent-b");
    await page.fill('[data-form="claim"] [name="patterns"]', "src/payment/retry.rs");
    expectedRefusals.push("/HUB-5/claims");
    await page.click('[data-form="claim"] button[type=submit]');
    await page.see('[data-form="claim"] .form-error', "owned by agent-c");
    assert.deepEqual(sent("POST", "/claims").body, { agent: "agent-b", mode: "own", patterns: ["src/payment/retry.rs"] });
    await page.see(".issue-live .banner", "File conflict");
    await page.click('[aria-label="Close panel"]');
    await page.see('.card[data-issue="HUB-5"] .badge.conflict', "File conflict");
    await page.see('.feed-panel .event[data-kind="claim.conflict"]', "hit a file conflict");
    await clean("충돌이 있는 칸반");

    const drag = (id, status) => page.evaluate((from, to) => {
      const dataTransfer = new DataTransfer();
      for (const [selector, type] of [[`.card[data-issue="${from}"]`, "dragstart"], [`.column[data-status="${to}"]`, "drop"]]) document.querySelector(selector).dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
    }, id, status);
    await drag("HUB-4", "InProgress");
    await page.see('.column[data-status="InProgress"] .card', "Show the restored cart");
    expectedRefusals.push("/api/issues/HUB-4");
    await drag("HUB-4", "Done");
    await page.see('#drawer .banner[data-code="proof_required"]', "DoneProof");
    await sleep(300); // 라우터가 서랍을 다시 그려도 배너가 남아야 한다
    await page.see('#drawer .banner[data-code="proof_required"]', "DoneProof");
    await page.click('[aria-label="Close panel"]');
  });

  await t.test("이슈: 증거 없는 이동은 배너로 막고, 스탬프를 남기면 지나간다", async () => {
    await page.click('.card[data-issue="HUB-3"]');
    await page.see(".issue-title", "Retry a payment");
    expectedRefusals.push("/api/issues/HUB-3");
    await page.click(".transitions button", "R2 pass");
    await page.see('.banner[data-code="proof_required"]', "Proof required");
    await clean("증거 배너");
    await page.click(".banner button", "Record the stamp");
    await page.evaluate(() => { document.querySelector('[data-form="stamp"] [name="stage"]').value = "R2Pass"; });
    for (const [field, value] of Object.entries({ commitSha: "9a8b7c6d5e4f", reviewerModel: "reviewer-x", testCmd: "cargo test --test retry", testSummary: "12 passed" })) await page.fill(`[data-form="stamp"] [name="${field}"]`, value);
    await page.click('[data-form="stamp"] button[type=submit]');
    await page.see(".issue-live .stamp", "R2Pass");
    await page.click(".transitions button", "R2 pass");
    await page.see('.column[data-status="R2Pass"] .card', "Retry a payment");

    await page.click('[data-form="constraint"] summary');
    await page.fill('[data-form="constraint"] [name="title"]', "Reuse the key on every retry");
    await page.fill('[data-form="constraint"] [name="body"]', "A new key charged the customer twice.");
    // 실시간 갱신이 와도 쓰던 글은 남는다.
    hub.emit("agent.log", { issueId: "HUB-3", agent: "agent-c", summary: "Arrived while typing" });
    await page.see(".issue-live .event", "Arrived while typing");
    assert.equal(await page.evaluate(() => document.querySelector('[data-form="constraint"] [name="body"]').value), "A new key charged the customer twice.");
    await page.click('[data-form="constraint"] button[type=submit]');
    await page.see(".issue-live .badge.lock", "Locked");
    await page.click('[aria-label="Release all claims of agent-c"]');
    await until(() => hub.db.claims.every((claim) => claim.agent !== "agent-c" || !claim.active), "점유 해제");
    assert.deepEqual(sent("DELETE", "/claims").body, { agent: "agent-c" });
  });

  await t.test("이슈: 브리프, 계층 보기", async () => {
    await visit("#/board/HUB-1");
    await page.see(".issue-title", "Make checkout resumable");
    await clean("이슈 서랍");
    await page.shot("2d-board-issue.png");
    await page.click(".issue-actions button", "Compile Brief");
    await page.see("dialog .brief-meta", "318 of 4000 tokens");
    await page.see("dialog .brief-budget", "Budget: 2% of a 200,000-token context window.");
    await page.see("dialog .brief-text", "VERIFY cargo test --test resume");
    await clean("브리프");
    await page.shot("2-board-brief.png");
    await page.key("Escape");
    hub.db.briefBudget = { budgetMode: "unknown", budgetTokens: null, contextWindow: null, budgetRatio: null, truncated: true, droppedSections: ["events", "other_nodes"] };
    await page.click(".issue-actions button", "Compile Brief");
    await page.see("dialog .brief-budget", "No budget, because the context window is unknown. Left out: events, other nodes.");
    assert.equal(await page.evaluate(() => document.querySelector("dialog[open] .brief-meta strong").textContent), "318 tokens");
    assert.equal(await page.evaluate(() => document.querySelector("dialog[open] .brief-meta meter")), null);
    await page.key("Escape");
    await page.see(".issue-title", "Make checkout resumable");
    await page.click('[aria-label="Close panel"]');
    await page.click(".segmented button", "Hierarchy");
    await page.see('.tree tr[data-depth="2"]', "Reject a repeated webhook");
    await page.see('.tree .need[data-done="false"]', "HUB-1 waiting");
    await page.see('.tree .need[data-done="true"]', "HUB-2 done");
    await clean("계층");
    await page.shot("2b-board-hierarchy.png");
    await page.click(".segmented button", "Kanban");
    await page.shot("2c-board-kanban.png");
  });

  await t.test("실시간 연결: 끊기면 표시하고, 놓친 이벤트를 이어 받는다", async () => {
    await page.evaluate(() => {
      window.__states = [];
      new MutationObserver(() => window.__states.push(document.getElementById("live").textContent)).observe(document.getElementById("live"), { childList: true });
    });
    for (const stream of hub.streams) stream.end();
    hub.streams.clear();
    hub.emit("agent.log", { issueId: "HUB-1", summary: "Sent while disconnected" });
    await page.see(".feed-panel .event", "Sent while disconnected");
    await page.see("#live", "Live");
    await until(() => hub.streams.size === 1, "다시 연결");
    assert.deepEqual(await page.evaluate(() => window.__states), ["Reconnecting", "Live"]);
    hub.emit("unknown.kind", { issueId: "HUB-1", summary: "No listener for this kind" });
    hub.emit("agent.log", { issueId: "HUB-1", summary: "Closes the gap" });
    await page.see(".feed-panel .event", "No listener for this kind");
    assert.equal(await page.evaluate(() => [...document.querySelectorAll(".feed-panel .event")].filter((el) => el.textContent.includes("Sent while disconnected")).length), 1, "중복 없음");
  });
});

scenario("산출물 화면", async ({ t, hub, page, sent, clean }) => {
  await t.test("산출물: 격리 프리뷰, 화면 폭, 업로드", async () => {
    await page.evaluate(() => { window.__frames = []; addEventListener("message", (event) => window.__frames.push({ ...event.data, from: event.origin })); });
    await page.click(".tab", "Artifacts");
    await page.click(".tile", "Release readiness mockup");
    await page.see(".preview-head h2", "Release readiness mockup");
    const attributes = () => page.evaluate(() => [...document.querySelectorAll("iframe")].map((el) => [el.getAttribute("sandbox"), el.getAttribute("referrerpolicy"), new URL(el.src).pathname]));
    const mockup = hub.db.artifacts.find((artifact) => artifact.title === "Release readiness mockup");
    assert.deepEqual(await attributes(), [["allow-scripts", "no-referrer", `/artifacts/${mockup.id}/raw`]]);
    const probe = await until(() => page.evaluate(() => window.__frames.find((item) => item.probe)), "프레임 응답");
    assert.deepEqual(probe, { probe: "isolated", width: 1280, origin: "null", from: "null" });
    await page.see(".preview-meta .hash code", mockup.sha256);
    await clean("산출물");
    await page.shot("3-artifacts.png");
    for (const [label, width] of [["Mobile", 390], ["Tablet", 768], ["Desktop", 1280]]) {
      await page.click(".preview-head .segmented button", label);
      assert.equal(await page.evaluate(() => document.querySelector("iframe").clientWidth), width);
      await clean(label);
    }
    await page.click(".tile", "Resume flow");
    await page.see(".preview-head h2", "Resume flow");
    assert.equal((await attributes())[0][0], "allow-scripts", "SVG 도 격리한다");
    await page.click(".tile", "Resume benchmark");
    await page.see(".preview-body pre", "<script>");

    await page.click(".gallery-bar button", "Upload");
    await page.see("dialog input[type=file]");
    const file = path.join(createTempDir("dotskills-hub-ui-file-"), "notes.md");
    fs.writeFileSync(file, "# 결과 <b>bold</b>\n");
    const { result } = await page.send("Runtime.evaluate", { expression: 'document.querySelector("dialog input[type=file]")' });
    await page.send("DOM.setFileInputFiles", { files: [file], objectId: result.objectId });
    await page.click("dialog button[type=submit]");
    await page.see(".preview-body pre", "# 결과 <b>bold</b>");
    assert.deepEqual(sent("POST", "/artifacts").body, { title: "notes.md", mimeType: "text/markdown", contentBase64: fs.readFileSync(file, "base64"), createdBy: "human" });
  });
});

const chooseLanguage = (page, code) => page.evaluate((value) => { const el = document.getElementById("hub-lang-select"); el.value = value; el.dispatchEvent(new Event("change")); }, code);

scenario("언어 바꾸기", async ({ t, page, visit, expectedRefusals }) => {
  await t.test("언어를 바꿔도 쓰던 글·열린 서랍·고른 보기가 남는다", async () => {
    assert.equal(await page.evaluate(() => document.documentElement.lang), "en", "브라우저 언어를 따른다");
    await visit("#/board/HUB-1");
    await page.see(".issue-title", "Make checkout resumable");
    await page.click('[data-form="constraint"] summary');
    await page.fill('[data-form="constraint"] [name="title"]', "Half-typed rule");
    await chooseLanguage(page, "ko");
    await page.see(".issue-actions button", dictionaries.ko["brief.compile"]);
    await page.see("#live", dictionaries.ko["live.live"]);
    assert.deepEqual(await page.evaluate(() => [document.documentElement.lang, localStorage.getItem("dotskills.hub.lang"), document.querySelector('[data-form="constraint"] [name="title"]').value]), ["ko", "ko", "Half-typed rule"]);
    await page.key("Escape");
    expectedRefusals.push("/api/issues/HUB-3");
    await visit("#/board/HUB-3");
    await page.click(".transitions button", dictionaries.ko["status.R2Pass"]);
    await page.see(".banner", dictionaries.ko["error.proof_required"]);
    await page.click('[data-form="constraint"] summary');
    await page.fill('[data-form="constraint"] [name="title"]', "Reuse the key");
    await page.fill('[data-form="constraint"] [name="body"]', "Charged twice.");
    await page.click('[data-form="constraint"] button[type=submit]');
    await page.see(".toast", dictionaries.ko["constraint.done"]);
    await page.send("Page.reload");
    await page.see("#new-spec", dictionaries.ko["action.newSpec"]);
    assert.equal(await page.evaluate(() => document.getElementById("hub-lang-select").value), "ko", "고른 언어를 기억한다");
  });
});

scenario("실시간 갱신과 초안", async ({ t, hub, page, visit, spec }) => {
  const draft = hub.db.specs.find((row) => row.title === "Card on file");
  const card = (id, part) => `.conflict-card[data-conflict="${id}"] ${part}`;
  const changed = () => hub.emit("spec.updated", { specId: spec.id });
  const value = (selector) => page.evaluate((s) => document.querySelector(s)?.value, selector);
  const shows = async (selector, text) => { await page.see(selector); await until(async () => (await value(selector)) === text, text); };

  await t.test("충돌 해소 초안: 포커스를 뗀 뒤의 갱신과 화면 이동에도 남고, 취소하면 버린다", async () => {
    await page.fill(card("CONF-1", "input"), "Half-typed rationale");
    await page.evaluate(() => document.activeElement.blur());
    hub.db.specs[0].title = "After blur"; changed(); await shows(".spec-title", "After blur");
    assert.equal(await value(card("CONF-1", "input")), "Half-typed rationale");
    const press = (text) => page.click(card("CONF-2", "button"), text);
    await visit(`#/specs/${draft.id}`);
    await press("Amend Proposal"); await page.fill(card("CONF-2", "textarea"), "Half-typed amendment");
    await visit(`#/specs/${spec.id}`);
    await shows(card("CONF-1", "input"), "Half-typed rationale");
    await visit(`#/specs/${draft.id}`);
    await shows(card("CONF-2", "textarea"), "Half-typed amendment");
    await press("Cancel"); await press("Amend Proposal");
    assert.equal(await value(card("CONF-2", "textarea")), draft.northStar);
    await press("Cancel"); await visit(`#/specs/${spec.id}`); await shows(".spec-title", "After blur");
  });
  await t.test("겹친 상세 응답(붙잡았다 놓기): 늦게 보낸 요청의 응답이 도착 순서와 상관없이 남는다", async () => {
    await page.evaluate((url) => {
      const real = window.fetch; window.__held = [];
      window.fetch = async (input, init) => { const response = await real(input, init); if (input === url) await new Promise((done) => window.__held.push(done)); return response; };
    }, `/api/specs/${spec.id}`);
    const held = async (title, count, ask = changed) => { hub.db.specs[0].title = title; await ask(); await until(() => page.evaluate((n) => window.__held.length === n, count), title); };
    const release = async (index) => { await page.evaluate((i) => window.__held[i](), index); await sleep(200); };
    await held("First", 1); await held("Second", 2);
    await release(0); await release(1);
    assert.equal(await value(".spec-title"), "Second", "먼저 그린 응답이 새 응답을 버리지 않는다");
    await visit("#/board"); await held("Third", 3, () => visit(`#/specs/${spec.id}`));
    await held("Fourth", 4);
    await release(3); await release(2);
    assert.equal(await value(".spec-title"), "Fourth", "늦게 온 옛 응답은 버린다");
  });
}, { readOnly: true });

/** 서버가 영어로 적는 말. 사람이 쓴 글은 시험 자료에 이 말을 쓰지 않는다. */
const BOILERPLATE = /(?<!_)contradicts|overlaps|owned by|cannot|needs a|claims released|changed files|only in|Constraint added|->/;

for (const code of ["ko", "ja"]) scenario(`서버의 말 번역: ${code}`, async ({ t, hub, page, visit, expectedRefusals }) => {
  await t.test("충돌 설명·실시간 활동·오류 알림에 서버의 영어가 남지 않는다", async () => {
    const words = dictionaries[code];
    const say = (key, vars = {}) => words[key].replace(/\{(\w+)\}/g, (_, name) => vars[name]);
    const localized = async (selector) => {
      const text = await page.evaluate((s) => [...document.querySelectorAll(s)].map((el) => el.innerText).join("\n"), selector);
      assert.ok(text, selector);
      assert.doesNotMatch(text, BOILERPLATE, selector);
    };
    await chooseLanguage(page, code);
    const draft = hub.db.specs.find((row) => row.title === "Card on file");
    const { clash } = hub.db.conflicts.find((row) => row.id === "CONF-2");
    await visit(`#/specs/${draft.id}`);
    await page.see('[data-conflict="CONF-2"] .conflict-summary', say("clash.rule", { source: clash.sourceText, kind: words["nodeKind.Constraint"], id: clash.ruleId, rule: clash.ruleText }));
    await localized(".conflict-card .conflict-summary");
    expectedRefusals.push("/conflicts/CONF-2/resolve");
    await page.click('[data-conflict="CONF-2"] button', words["resolution.amend"]);
    await page.fill('[data-conflict="CONF-2"] input', "x");
    await page.fill('[data-conflict="CONF-2"] textarea', "Allow it.");
    await page.click('[data-conflict="CONF-2"] button', words["conflict.saveAmended"]);
    await page.see(".toast", say("errorDetail.still_contradicts", { nodeId: clash.ruleId, conflictId: "CONF-2" }));
    await localized(".toast");

    await visit("#/board/HUB-5");
    await page.see(".issue-title", "Reject a repeated webhook");
    expectedRefusals.push("/HUB-5/claims", "/api/issues/HUB-5");
    const post = (path, body) => page.evaluate((p, b, token) => fetch(p, { method: "POST", headers: { "Content-Type": "application/json", "X-Dotskills-Token": token }, body: JSON.stringify(b) }).then((r) => r.status), `/api/issues/HUB-5/${path}`, body, TOKEN);
    await post("claims", { agent: "agent-b", patterns: ["src/payment/retry.rs"] });
    await post("stamps", { stage: "R1Pass", verdict: "pass", reviewerModel: "reviewer-x", commitSha: "a", testCmd: "t", testSummary: "s" });
    await post("constraints", { title: "Reuse the key", body: "b" });
    await page.click(".transitions button", words["status.R1Review"]);
    await page.see('.feed-panel [data-kind="issue.status"] p', `${words["status.R1Fix"]} → ${words["status.R1Review"]}`);
    await page.see('.feed-panel [data-kind="stamp.recorded"] p', `${words["stampRound.R1"]} ${words["verdict.pass"]}`);
    await page.see('.feed-panel [data-kind="constraint.added"] p', say("nodeChange.added", { kind: words["nodeKind.Constraint"], title: "Reuse the key" }));
    await page.click(".transitions button", words["status.Done"]);
    await page.see(".banner[data-code=proof_required]", say("errorDetail.needs_done_proof", { issueId: "HUB-5" }));
    await localized("#drawer .banner:not([hidden])");
    await localized(".feed-panel");
    await localized(".issue-live .feed");
  });
});

// 언어마다 모든 화면을 세 너비로 그리므로 반씩 나누어 함께 돌린다.
for (const codes of [LOCALES.slice(0, 4), LOCALES.slice(4)]) scenario(`언어별 화면: ${codes.join(", ")}`, async ({ t, page, clean, visit }) => {
  await t.test("모든 화면에 번역이 나오고 넘치거나 겹치지 않는다", async () => {
    for (const code of codes) {
      const words = dictionaries[code];
      await page.resize(1440, 900);
      await chooseLanguage(page, code);
      await page.see("#new-spec", words["action.newSpec"]);
      await visit("#/specs/SPEC-1");
      await page.see(".node-group h3", words["nodeGroup.Requirement"]);
      await page.click(".history");
      await page.see("#drawer-title", words["history.title"]);
      await clean(`${code} 이력`);
      await page.key("Escape");
      await page.click("#new-issue");
      await page.see("dialog h2", words["action.newIssue"]);
      await clean(`${code} 새 이슈`);
      await page.key("Escape");
      await visit("#/board/HUB-1");
      await page.see(".block h3", words["issue.boundaries"]);
      await clean(`${code} 이슈 서랍`);
      await page.key("Escape");
      for (const [view, selector, key] of [["specs", ".rail h3", "specs.linked"], ["board", ".column h3", "status.R1Review"], ["artifacts", ".gallery-bar button", "artifacts.upload"]]) {
        await visit(`#/${view}`);
        await page.see(selector, words[key]);
        for (const [width, height] of [[1440, 900], [1024, 768], [390, 844]]) {
          await page.resize(width, height);
          await sleep(60);
          await clean(`${code} ${view} ${width}px`);
          await page.shot(`lang-${code}-${view}-${width}.png`);
        }
        await page.resize(1440, 900);
      }
    }
  });
}, { readOnly: true });

scenario("단축키와 좁은 화면", async ({ t, page, sent, clean, visit }) => {
  await t.test("단축키, 어두운 화면, 좁은 화면", async () => {
    await page.evaluate(() => document.activeElement.blur());
    await page.key("2");
    await page.see(".card", "Make checkout resumable");
    await page.key("n");
    await page.see("dialog h2", "New issue");
    await clean("새 이슈");
    await page.fill('dialog [name="title"]', "Write the runbook");
    await page.fill('dialog [name="goal"]', "Anyone can restore a cart.");
    await page.click("dialog button[type=submit]");
    await page.see(".issue-title", "Write the runbook");
    assert.deepEqual(sent("POST", "/api/issues").body, { title: "Write the runbook", goal: "Anyone can restore a cart.", priority: "p2" });
    await page.key("Escape");
    await page.evaluate(() => document.activeElement.blur());
    await page.key("t");
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark");
    for (const view of ["specs", "board", "artifacts"]) {
      await visit(`#/${view}`);
      await page.see(`#view-${view} > *`);
      await page.resize(1440, 900);
      await sleep(250);
      await page.shot(`dark-${view}.png`);
      for (const [width, height] of [[1024, 768], [390, 844]]) {
        await page.resize(width, height);
        await sleep(150);
        await clean(`${view} ${width}px`);
        await page.shot(`dark-${view}-${width}.png`);
      }
    }
  });
});
});
