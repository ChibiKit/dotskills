// 허브 화면 시험이 함께 쓰는 모의 HTTP+SSE 서버와 시나리오 실행기.
// 상태 이동·증거·응답 모양은 engine/src/hub 과 같아야 한다. 이동 표는 hub-ui-track2b.test.mjs 가 types.rs 와 대조한다.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { isBlockedPort, layoutProblems, openBrowser, until } from "./chrome.mjs";

export const UI = fileURLToPath(new URL("../../engine/src/hub/ui/", import.meta.url));
export const LOCALES = ["en", "ko", "ja", "zh-CN", "zh-TW", "es", "fr", "de"];
const SCRIPTS = ["app.js", "i18n.js", "messages.js", "specs.js", "board.js", "artifacts.js", "guardrails.js", ...LOCALES.map((code) => `locales/${code}.js`)];
export const dictionaries = Object.fromEntries(await Promise.all(LOCALES.map(async (code) => [code, (await import(`../../engine/src/hub/ui/locales/${code}.js`)).default])));
export const ASSETS = ["index.html", "styles.css", ...SCRIPTS];
const read = (name) => fs.readFileSync(path.join(UI, name), "utf8");
export const TOKEN = crypto.randomBytes(16).toString("hex");
export const XSS = `<img src=x onerror="window.__xss=1"><script>window.__xss=1</script>`;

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
  "POST propose": "title northStar nodes createdBy forceNew", "PATCH spec": "title northStar status author note baseVersion baseNodes", "POST nodes": "kind title body priority checked immutable createdBy",
  "POST revise": "title northStar note author addNodes updateNodes baseVersion baseNodes", "PATCH node": "title body priority checked baseVersion baseNodes", "DELETE node": "baseVersion baseNodes", "POST resolve": "action note amendedText", "POST generate": "",
  "POST issue": "title goal specId parentId priority assignee owns reads needs fails verifyCmd", "PATCH issue": "title goal status priority assignee owns reads needs fails verifyCmd briefHash",
  "POST claims": "agent patterns mode", "DELETE claims": "agent", "POST constraints": "title body createdBy", "POST artifact": "issueId specId title mimeType contentBase64 createdBy",
  "PUT guardrails": "mode blockPythonExec allowPaths hubWorkflowGuard baseVersion",
  "POST stamps": "stage commitSha testCmd testSummary reviewerModel authorModel artifactSha256 verdict notes briefHash",
};

const MIMES = ["text/html", "image/svg+xml", "image/png", "image/jpeg", "image/webp", "application/json", "text/plain", "text/markdown"];

class Refusal extends Error {
  constructor(status, code, message, extra) { super(message); Object.assign(this, { status, code, extra }); }
}

/** types.rs 의 `allowed_next` 와 같다. */
export const NEXT = {
  Todo: ["InProgress", "Canceled"], InProgress: ["R1Review", "Canceled", "Todo"], R1Review: ["R1Fix", "R2Pass", "Canceled"],
  R1Fix: ["R1Review", "R2Pass", "Canceled"], R2Pass: ["Done", "R1Fix"], Done: [], Canceled: ["Todo"],
};

export function createHub() {
  const now = (minutesAgo = 0) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
  const db = { specs: [], nodes: [], revisions: [], conflicts: [], issues: [], claims: [], stamps: [], artifacts: [], events: [],
    guardrails: { mode: "auto", blockPythonExec: false, allowPaths: [], hubWorkflowGuard: { enabled: true, gates: { issue: true, spec: true, freshness: true, conflict: true } }, configPath: "dotskills-home/py-allow.json", exists: false } };
  const requests = [];
  const issued = [TOKEN];
  const gate = { issued, get token() { return issued.at(-1); }, set token(next) { issued.push(next); }, dbPath: "hub.db", artifactLimit: 20 * 1024 * 1024, refuse: [], hold: undefined }; // token: 지금 받는 토큰. refuse: 한 번씩 503 으로 대신할 요청 { method, path }. hold: 끝날 때까지 변경 요청의 답을 미루는 Promise
  const streams = new Set();
  const replays = new Map(); // Idempotency-Key -> 처음의 요청과 답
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
  const addRevision = (spec, author, note, ago = 0, nodeEdited = null) => { const row = { id: id("REV"), specId: spec.id, version: spec.version, author, note, nodeEdited, createdAt: now(ago),
    snapshot: JSON.stringify({ nodes: db.nodes.filter((node) => node.specId === spec.id).map(({ id: key, kind, title }) => ({ id: key, kind, title })) }) }; db.revisions.push(row); return row; };

  const issueView = (issue) => ({ ...issue, claims: db.claims.filter((row) => row.issueId === issue.id), stamps: db.stamps.filter((row) => row.issueId === issue.id),
    artifactCount: db.artifacts.filter((row) => row.issueId === issue.id).length, constraintCount: db.nodes.filter((row) => row.issueId === issue.id && row.kind === "Constraint" && !row.superseded).length });
  const specView = (spec) => ({ ...spec, nodeCount: db.nodes.filter((row) => row.specId === spec.id).length });
  const publicArtifact = ({ content, ...artifact }) => artifact;
  const openConflicts = (specId) => db.conflicts.filter((row) => row.status === "open" && row.sourceSpecId === specId);

  const evidence = (stage) => (row) => row.stage === stage && row.verdict === "pass" && row.commitSha && row.testCmd;
  const provesR2 = (row) => evidence("R2Pass")(row) && row.reviewerModel && row.reviewerModel.toLowerCase() !== (row.authorModel ?? "").toLowerCase();
  const lacksProof = (stamps, to) => (to === "R2Pass" && !stamps.some(provesR2) && "needs_r2_pass") || (to === "Done" && !stamps.some((row) => provesR2(row) || evidence("DoneProof")(row)) && "needs_done_proof");
  /** 승인된 기획서와 판을 밝힌 편집은 블록 하나만 바뀌어도 새 판이 된다. */
  const nodeEdited = ({ id: nodeId, specId }, change, versioned = false) => { if (specId && (versioned || find("specs", specId).status === "approved")) saveVersion(specId, "human", `${nodeId} ${change}`, { nodeId, change }); };
  /** 서버처럼 기획서가 바뀔 때마다 판을 하나 남긴다. */
  const saveVersion = (specId, author, note, nodeEdited) => { const spec = find("specs", specId); spec.version += 1; return addRevision(spec, author, note, 0, nodeEdited); };
  /** 서버처럼 화면이 고치는 세 값에서 정해진다. */
  const guardrailsView = () => { const { mode, blockPythonExec, allowPaths, hubWorkflowGuard } = db.guardrails; return { ...db.guardrails, version: crypto.createHash("sha256").update(JSON.stringify([mode, blockPythonExec, allowPaths, hubWorkflowGuard])).digest("hex") }; };
  /** base.rs 처럼 판과, `ids` 의 블록이 읽은 그대로인지 본다. "all" 은 승인이며, 더해지거나 지워진 블록도 안 된다. */
  const checkBase = (specId, { baseVersion, baseNodes }, ids) => {
    const { version } = find("specs", specId);
    const nodes = db.nodes.filter((row) => row.specId === specId);
    const current = (key) => baseNodes[key] !== undefined && baseNodes[key] === nodes.find((row) => row.id === key)?.updatedAt;
    const same = !baseNodes || (ids === "all" ? nodes.length === Object.keys(baseNodes).length && nodes.every((row) => current(row.id)) : ids.every(current));
    if (baseVersion !== undefined && (baseVersion !== version || !same)) throw new Refusal(409, "STALE_BRIEF", `the spec is now at version ${version}; read it again before saving`, { currentVersion: version });
  };
  /** 서버처럼 고칠 때마다 `updatedAt` 이 반드시 커진다. */
  const editNode = (node, change) => Object.assign(node, change, { updatedAt: new Date(Math.max(Date.now(), Date.parse(node.updatedAt) + 1)).toISOString() });
  /** 서버처럼 이슈의 내용·상태·소유권·규칙이 바뀌면 달라진다. */
  const hashOf = ({ updatedAt, ...issue }) => crypto.createHash("sha256").update(JSON.stringify([issue,
    db.nodes.filter((row) => row.issueId === issue.id && !row.superseded).map(({ id: key, title, body }) => [key, title, body]),
    db.claims.filter((row) => row.active && row.issueId === issue.id).map((row) => [row.agent, row.pattern])])).digest("hex");
  /** 키가 같은 만들기 요청은 처음의 답을 다시 준다. 거절된 요청은 기억하지 않는다. */
  const replay = (key, request, work) => {
    if (key === undefined) return work();
    const known = replays.get(key);
    if (known && known.request !== request) throw new Refusal(400, "bad_request", "this Idempotency-Key was used for a different request");
    if (!known) replays.set(key, { request, data: structuredClone(work()) });
    return replays.get(key).data;
  };
  const routes = [
    ["GET", /^\/api\/health$/, () => ({ version: "0.0.0", dbPath: gate.dbPath, artifactLimit: gate.artifactLimit, uptimeMs: 1 })],
    ["GET", /^\/api\/specs$/, () => db.specs.map(specView)],
    ["POST", /^\/api\/specs\/propose$/, ([], body) => {
      const similar = db.specs.filter((spec) => spec.title.split(" ")[0] === body.title.split(" ")[0]).map((spec) => ({ specId: spec.id, title: spec.title, score: 0.87, diffSummary: "shared: payment; only in proposal: mobile layout", shared: ["payment"], onlyProposed: ["mobile layout"], onlyExisting: [] }));
      if (similar.length && !body.forceNew) return { action: "similar_found", spec: null, similar, conflicts: [] };
      const spec = addSpec({ title: body.title, northStar: body.northStar });
      emit("spec.proposed", { specId: spec.id });
      return { action: "created", spec, similar, conflicts: [] };
    }, "POST propose"],
    ["GET", /^\/api\/specs\/([^/]+)$/, ([key]) => ({ spec: specView(find("specs", key)), nodes: db.nodes.filter((row) => row.specId === key), revisions: db.revisions.filter((row) => row.specId === key), linkedIssues: db.issues.filter((row) => row.specId === key) })],
    ["PATCH", /^\/api\/specs\/([^/]+)$/, ([key], { author, note, baseVersion, baseNodes, ...body }) => {
      checkBase(key, { baseVersion, baseNodes }, body.status === "approved" ? "all" : []);
      if (body.status === "approved" && openConflicts(key).length) throw new Refusal(409, "open_rule_conflict", "Open rule conflicts block approval.", { specId: key, conflictIds: openConflicts(key).map((row) => row.id) });
      const spec = Object.assign(find("specs", key), body);
      saveVersion(key, author, note ?? "");
      emit(body.status === "approved" ? "spec.approved" : "spec.updated", { specId: key, agent: author, summary: spec.title });
      return spec;
    }, "PATCH spec"],
    ["POST", /^\/api\/specs\/([^/]+)\/nodes$/, ([key], body) => {
      const node = addNode({ specId: key, ...body });
      emit(node.kind === "Constraint" ? "constraint.added" : "spec.updated", { specId: key, agent: "human", summary: `${node.kind} added: ${node.title}`, payload: { nodeKind: node.kind, change: "added" } });
      nodeEdited(node, "added");
      return node;
    }, "POST nodes"],
    ["POST", /^\/api\/specs\/([^/]+)\/revise$/, ([key], body) => {
      if (!body.note) throw new Refusal(400, "invalid_input", "A revision needs a note.");
      checkBase(key, body, (body.updateNodes ?? []).map((edit) => edit.id));
      const spec = find("specs", key);
      for (const field of ["title", "northStar"]) if (body[field]) spec[field] = body[field];
      for (const { id: nodeId, ...change } of body.updateNodes ?? []) editNode(find("nodes", nodeId), change);
      for (const node of body.addNodes ?? []) addNode({ specId: key, ...node });
      const revision = saveVersion(key, body.author, body.note);
      emit("spec.revised", { specId: key });
      return { spec, revision, conflicts: [] };
    }, "POST revise"],
    ["POST", /^\/api\/specs\/([^/]+)\/generate-issues$/, ([key]) => {
      const wanted = db.nodes.filter((row) => row.specId === key && row.kind === "Requirement" && !row.checked && !row.superseded);
      const fresh = wanted.filter((row) => !db.issues.some((issue) => issue.title === row.title));
      return { created: fresh.map((row) => { const issue = addIssue({ specId: key, title: row.title, goal: row.body || row.title }); emit("issue.created", { issueId: issue.id, specId: key }); return issue; }), skipped: wanted.length - fresh.length };
    }, "POST generate"],
    ["PATCH", /^\/api\/nodes\/([^/]+)$/, ([key], { baseVersion, baseNodes, ...body }) => {
      const node = find("nodes", key);
      checkBase(node.specId, { baseVersion, baseNodes }, [key]);
      if (node.immutable) throw new Refusal(409, "immutable_node", `${key} is immutable`, { nodeId: key });
      editNode(node, body);
      emit("spec.updated", { specId: node.specId });
      nodeEdited(node, "updated", baseVersion !== undefined);
      return node;
    }, "PATCH node"],
    ["DELETE", /^\/api\/nodes\/([^/]+)$/, ([key], body = {}) => {
      const node = find("nodes", key);
      checkBase(node.specId, body, [key]);
      db.nodes = db.nodes.filter((row) => row !== node);
      emit("spec.updated", { specId: node.specId });
      nodeEdited(node, "deleted", body.baseVersion !== undefined);
      return { deleted: key };
    }, "DELETE node"],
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
      return { issue, briefHash: hashOf(issue), claims, stamps, nodes: db.nodes.filter((row) => row.issueId === key), artifacts: db.artifacts.filter((row) => row.issueId === key).map(publicArtifact), events: db.events.filter((row) => row.issueId === key) };
    }],
    ["PATCH", /^\/api\/issues\/([^/]+)$/, ([key], { briefHash, ...body }) => {
      const from = find("issues", key).status;
      const current = hashOf(find("issues", key));
      if (briefHash !== undefined && briefHash !== current) throw new Refusal(409, "STALE_BRIEF", "the brief changed after it was read", { brief_hash: current });
      if (body.status) {
        // 서버는 이동 순서를 먼저 보고, 허용된 이동일 때만 증거를 찾는다.
        if (!NEXT[from].includes(body.status)) throw new Refusal(409, "invalid_transition", `cannot move an issue from ${from} to ${body.status}`, { from, to: body.status });
        const reason = lacksProof(db.stamps.filter((row) => row.issueId === key), body.status);
        if (reason) throw new Refusal(422, "proof_required", `${key} cannot move to ${body.status}: needs a stamp`, { issueId: key, to: body.status, reason });
      }
      const issue = Object.assign(find("issues", key), body);
      emit(body.status ? "issue.status" : "issue.updated", { issueId: key, ...(body.status && { summary: `${from} -> ${body.status}`, payload: { from, to: body.status } }) });
      return issue;
    }, "PATCH issue"],
    ["POST", /^\/api\/issues\/([^/]+)\/claims$/, ([key], { agent, patterns, mode = "own" }) => {
      const overlaps = (wanted, pattern) => path.posix.matchesGlob(pattern, wanted) || path.posix.matchesGlob(wanted, pattern);
      const held = mode === "own" && db.claims.find((row) => row.active && row.mode === "own" && row.issueId !== key && patterns.some((wanted) => overlaps(wanted, row.pattern)));
      if (held) {
        const wanted = patterns.find((item) => overlaps(item, held.pattern));
        const conflict = { requested_pattern: wanted, conflicting_issue_id: held.issueId, conflicting_agent: held.agent, conflicting_pattern: held.pattern };
        const message = `${wanted} overlaps ${held.pattern} owned by ${held.agent} for ${held.issueId}`;
        emit("claim.conflict", { issueId: key, agent, summary: message, payload: conflict });
        throw new Refusal(409, "claim_conflict", message, { conflict });
      }
      const made = patterns.map((pattern) => ({ id: id("CLM"), issueId: key, agent, pattern, mode, active: true, claimedAt: now(), releasedAt: null }));
      db.claims.push(...made);
      emit("claim.acquired", { issueId: key, agent, summary: patterns.join(", "), payload: { mode, patterns } });
      return made;
    }, "POST claims"],
    ["DELETE", /^\/api\/issues\/([^/]+)\/claims$/, ([key], { agent }) => {
      const held = db.claims.filter((row) => row.active && row.issueId === key && (!agent || row.agent === agent));
      for (const row of held) row.active = false;
      emit("claim.released", { issueId: key, agent, summary: `${held.length} claims released`, payload: { count: held.length } });
      return { released: held.length };
    }, "DELETE claims"],
    ["POST", /^\/api\/issues\/([^/]+)\/stamps$/, ([key], body) => {
      const stamp = { id: id("STP"), issueId: key, createdAt: now(), ...body };
      db.stamps.push(stamp);
      emit("stamp.recorded", { issueId: key, agent: body.reviewerModel, summary: `${body.stage} ${body.verdict}`, payload: { stage: body.stage, verdict: body.verdict } });
      return stamp;
    }, "POST stamps"],
    ["POST", /^\/api\/issues\/([^/]+)\/constraints$/, ([key], body) => {
      const node = addNode({ issueId: key, kind: "Constraint", immutable: true, ...body });
      emit("constraint.added", { issueId: key, agent: "human", summary: `Constraint added: ${body.title}`, payload: { nodeKind: "Constraint", change: "added" } });
      return node;
    }, "POST constraints"],
    ["GET", /^\/api\/issues\/([^/]+)\/brief$/, ([key], _, query) => {
      const issue = find("issues", key);
      assert.equal(query.size, 0, "예산은 서버가 정한다");
      const budget = db.briefBudget ?? { budgetMode: "dynamic", budgetTokens: 4000, contextWindow: 200000, budgetRatio: 0.02, truncated: false, droppedSections: [] };
      const compact = [`ISSUE ${issue.id} ${issue.status} ${issue.priority}`, `GOAL ${issue.goal}`, `OWNS ${issue.owns.join(" ")}`, `READS ${issue.reads.join(" ")}`, `NEEDS ${issue.needs.join(" ")}`, ...issue.fails.map((text) => `FAIL ${text}`), `VERIFY ${issue.verifyCmd}`].join("\n");
      return { issueId: key, briefHash: hashOf(issue), ...budget, tokenCount: 318, authority: "HUB-OVER-SUMMARY", compact, structured: { id: issue.id, owns: issue.owns } };
    }],
    ["GET", /^\/api\/guardrails$/, guardrailsView],
    ["PUT", /^\/api\/guardrails$/, (_, { baseVersion, ...body }) => {
      if (body.allowPaths.length > 200) throw new Refusal(400, "bad_request", "allowPaths must not have more than 200 entries", { reason: "guardrails_too_many_paths", maxPaths: 200, count: body.allowPaths.length });
      if (baseVersion !== undefined && baseVersion !== guardrailsView().version) throw new Refusal(409, "settings_changed", "the settings changed after they were read; read them again before saving");
      Object.assign(db.guardrails, body, { exists: true });
      return guardrailsView();
    }, "PUT guardrails"],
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
        return send(200, "text/html; charset=utf-8", read("index.html").replace("__DOTSKILLS_TOKEN__", gate.token), {
          "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'",
        });
      }
      const asset = url.pathname.match(/^\/assets\/([\w./-]+)$/)?.[1];
      if (asset && ASSETS.includes(asset)) return send(200, asset.endsWith(".css") ? "text/css" : "text/javascript", read(asset));
      if (req.method !== "GET") await gate.hold;
      const refused = gate.refuse.findIndex((item) => item.method === req.method && item.path === url.pathname);
      if (refused >= 0) { gate.refuse.splice(refused, 1); throw new Refusal(503, "busy", "database is locked"); }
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
        requests.push({ method: req.method, path: url.pathname, token: req.headers["x-dotskills-token"], key: req.headers["idempotency-key"], body });
        if (req.headers["x-dotskills-token"] !== gate.token) throw new Refusal(403, "csrf_invalid", "Missing token.");
      }
      for (const [method, pattern, handle, shape] of routes) {
        const match = method === req.method && url.pathname.match(pattern);
        if (!match) continue;
        const extra = shape && Object.keys(body ?? {}).filter((key) => !BODY_KEYS[shape].split(" ").includes(key));
        if (extra?.length) throw new Refusal(400, "unknown_field", `${shape}: ${extra}`);
        const work = () => handle(match.slice(1).map(decodeURIComponent), body, url.searchParams);
        const creates = method === "POST" && /^\/api\/(?:specs|specs\/propose|specs\/[^/]+\/(?:nodes|revise)|issues|artifacts)$/.test(url.pathname);
        return reply(200, { ok: true, data: creates ? replay(req.headers["idempotency-key"], `${url.pathname} ${Buffer.concat(chunks)}`, work) : work() });
      }
      throw new Refusal(404, "not_found", url.pathname);
    } catch (error) {
      reply(error.status ?? 500, { ok: false, error: { code: error.code ?? "internal", message: error.message, ...error.extra } });
    }
  });
  return { db, requests, gate, streams, server, emit, addSpec, addNode, addIssue, addArtifact, addRevision, now };
}

/** 서버처럼 한 줄 글과 나눈 값을 함께 준다. */
const clashOf = (sourceText, rule) => ({
  summary: `"${sourceText}" contradicts ${rule.kind} ${rule.id} "${rule.title}"`, clash: { sourceText, ruleKind: rule.kind, ruleId: rule.id, ruleText: rule.title },
});

export function seed(hub) {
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

/** 열린 스트림과 keep-alive 연결까지 끊고 닫는다. */
const stopServer = (server) => new Promise((closed) => { server.close(closed); server.closeAllConnections(); });

/** 브라우저 정리가 실패해도 서버는 반드시 닫는다. */
export async function teardown(page, server) {
  try { await page?.close(); } finally { await stopServer(server); }
}

/** 다음 쓰기 하나를 서버에 닿기 전에 붙잡는다. 그 사이의 바깥 변경은 화면이 아직 모르는 변경이다. */
export const delayNext = (page, method, url) => page.evaluate((m, u) => {
  const real = window.fetch;
  window.__release = undefined;
  window.fetch = async (input, init) => {
    if (init?.method === m && input === u) { window.fetch = real; await new Promise((done) => { window.__release = done; }); }
    return real(input, init);
  };
}, method, url);
export const release = async (page) => { await until(() => page.evaluate(() => Boolean(window.__release)), "붙잡은 쓰기"); await page.evaluate(() => window.__release()); };
/** 다음 쓰기 하나는 서버가 바로 처리하지만 답은 `release` 할 때까지 오지 않는다. */
export const holdAnswer = (page, method, url) => page.evaluate((m, u) => {
  const real = window.fetch;
  window.__release = undefined;
  window.fetch = async (input, init) => {
    const response = await real(input, init);
    if (init?.method === m && input === u) { window.fetch = real; await new Promise((done) => { window.__release = done; }); }
    return response;
  };
}, method, url);
/** 다음 쓰기 하나는 서버가 처리하지만 답이 오는 길에 끊긴다. */
export const loseAnswer = (page, method, url) => page.evaluate((m, u) => {
  const real = window.fetch;
  window.fetch = async (input, init) => {
    const response = await real(input, init);
    if (init?.method !== m || input !== u) return response;
    window.fetch = real;
    throw new TypeError("connection lost");
  };
}, method, url);

/** 시나리오마다 서버와 Chrome 을 따로 띄워 함께 돌린다. 끝나면 토큰·주입·콘솔 오류를 똑같이 확인한다. */
export const scenario = (name, run, { readOnly = false } = {}) => test(name, { timeout: 120_000 }, async (t) => {
  const hub = createHub();
  const seeded = seed(hub);
  for (;;) {
    hub.server.listen(0, "127.0.0.1");
    await once(hub.server, "listening");
    if (!await isBlockedPort(hub.server.address().port)) break;
    await stopServer(hub.server);
  }
  let page;
  // Chrome 이 뜨지 못해도 서버가 남아 실행을 붙잡지 않게, 서버를 연 바로 뒤에 정리를 건다.
  t.after(() => teardown(page, hub.server));
  const origin = `http://127.0.0.1:${hub.server.address().port}/`;
  page = await openBrowser("about:blank");
  // 화면 언어는 브라우저를 따르므로, 시험하는 PC 의 언어와 상관없이 영어로 연다.
  await page.send("Emulation.setUserAgentOverride", { userAgent: await page.evaluate(() => navigator.userAgent), acceptLanguage: "en-US" });
  await page.send("Page.navigate", { url: origin });
  const sent = (method, suffix) => hub.requests.filter((item) => item.method === method && item.path.endsWith(suffix)).at(-1);
  const clean = async (label) => assert.deepEqual(await page.evaluate(layoutProblems), [], label);
  const visit = (hash) => page.evaluate((value) => { location.hash = value; }, hash);
  const expectedRefusals = [];
  await page.see("#live", "Live");
  await run({ t, hub, page, origin, sent, clean, visit, expectedRefusals, ...seeded });
  assert.equal(hub.requests.length === 0, readOnly, "보기만 하는 시나리오만 변경 요청이 없다");
  assert.deepEqual(hub.requests.filter((item) => !hub.gate.issued.includes(item.token)), [], "모든 변경 요청에 토큰이 있다");
  assert.equal(await page.evaluate(() => window.__xss), undefined, "주입한 스크립트가 실행되지 않았다");
  assert.deepEqual(page.errors.filter((text) => !expectedRefusals.some((part) => /\b(?:403|404|409|422|503)\b/.test(text) && text.includes(part))), [], "콘솔 오류");
});
