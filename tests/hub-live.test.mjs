// DOTSKILLS_HUB_LIVE_ENGINE=<빌드한 dotskills> node --test tests/hub-live.test.mjs
// 실제 엔진의 `hub serve` 를 임시 저장소에 띄우고 명령줄·HTTP·헤드리스 Chrome·압축 훅이 한 저장소를 쓰는지 끝까지 확인한다.
// 시나리오마다 저장소·서버·Chrome 을 따로 띄우므로 하나만 돌리거나 건너뛰어도 나머지 결과는 그대로다.
// 엔진을 빌드해야 하므로 환경변수가 없으면 건너뛴다. 화면만 보는 빠른 시험은 hub-ui.test.mjs 다.
import test, { describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createTempDir, removeTempDir } from "../scripts/lib/tmp-cleanup.mjs";
import { findChrome, layoutProblems, openBrowser, until } from "./support/chrome.mjs";

const ENGINE = process.env.DOTSKILLS_HUB_LIVE_ENGINE;
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const XSS = `<img src=x onerror="window.__xss=1">`;
const MOCKUP = `<!doctype html><meta charset="utf-8"><title>Sync status</title><style>
body{margin:0;font:16px system-ui;color:#1d2b33;background:#eef3f2}header{padding:28px 48px;background:#17494d;color:#fff;font-size:24px;font-weight:600}
main{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:20px;padding:36px 48px}section{padding:24px;border-radius:10px;background:#fff}b{display:block;margin-top:8px;font-size:34px}p{padding:0 48px}
</style><header>Sync status</header><main><section>Notes waiting to sync<b>12</b></section><section>Last successful sync<b>09:41</b></section><section>Conflicts to review<b>2</b></section></main>
<p id="probe"></p><script>
(async () => {
  const result = { origin: String(self.origin) };
  try { parent.document.title; result.parent = "readable"; } catch { result.parent = "blocked"; }
  try { await fetch("/api/specs"); result.api = "reachable"; } catch { result.api = "blocked"; }
  document.getElementById("probe").textContent = "Hub page: " + result.parent + ". Hub API: " + result.api + ".";
  parent.postMessage(result, "*");
})();
</script>`;

/** 임시 저장소에 대고 `hub` 명령을 부르는 함수. */
const commands = (root) => (...args) => {
  const run = spawnSync(ENGINE, ["hub", ...args, "--root", root, "--json"], { encoding: "utf8", windowsHide: true });
  assert.equal(run.status, 0, `${args.join(" ")}\n${run.stderr}`);
  return JSON.parse(run.stdout);
};

/** fetch 와 Chrome 이 열지 않는 포트(WHATWG Fetch 의 bad port). 운영체제가 빈 포트로 줄 수 있다. */
const BAD_PORTS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465,
  512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);

/** 열 수 있는 포트를 받을 때까지 서버를 다시 띄운다. */
// 윈도우는 번호를 차례로 준다. 6665~6669 다섯 개가 이어서 막혀 있으므로 그보다 넉넉히 다시 받는다.
async function onUsablePort(start, attempts = 20) {
  const refused = [];
  while (refused.length < attempts) {
    const server = await start(), port = Number(new URL(server.url).port);
    if (!BAD_PORTS.has(port)) return server;
    refused.push(port);
    await server.stop();
  }
  assert.fail(`열 수 있는 포트를 받지 못했다: ${refused.join(", ")}`);
}

/** fetch 가 실패하면 주소(포트 포함)와 까닭을 남긴다. */
const reach = (url, init) => fetch(url, init).catch((error) => { throw new Error(`fetch ${url} 실패 (포트 ${new URL(url).port}): ${error.cause?.message ?? error.message}`, { cause: error }); });

/** 서버를 띄우고 주소와 끄는 함수를 돌려준다. */
async function spawnServer(root) {
  const server = spawn(ENGINE, ["hub", "serve", "--port", "0", "--no-open", "--root", root], { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
  const stop = async () => { const exited = once(server, "exit"); server.kill(); await exited; };
  const [line] = await once(createInterface({ input: server.stdout }), "line");
  const url = line.match(/^dotskills hub: (http:\/\/127\.0\.0\.1:[1-9]\d*\/)$/)?.[1];
  if (!url) await stop();
  assert.ok(url, line);
  return { url, stop };
}
const serve = (root) => onUsablePort(() => spawnServer(root));

/** 화면 언어는 브라우저를 따르므로, 시험하는 PC 의 언어와 상관없이 영어로 연다. */
async function openInEnglish(url) {
  const page = await openBrowser("about:blank");
  await page.send("Emulation.setUserAgentOverride", { userAgent: await page.evaluate(() => navigator.userAgent), acceptLanguage: "en-US" });
  await page.send("Page.navigate", { url });
  return page;
}

/**
 * 시나리오 하나. 빈 데이터베이스·서버·탭으로 시작하고, 실패해도 정리 훅이 모두 치우므로 열린 창이나 데이터가 다음 시나리오로 넘어가지 않는다.
 * `git` 은 저장소를 커밋 하나가 있는 Git 저장소로 만든다. `allow` 는 일부러 일으킨 콘솔 오류다. 격리된 프레임의 차단 기록은 언제나 괜찮다.
 */
const live = (name, run, { browser = true, git = false, allow = [] } = {}) => test(name, { timeout: 120_000 }, async (t) => {
  const root = createTempDir("dotskills-hub-live-");
  let page, server;
  t.after(async () => {
    try { await page?.close(); } finally { await server?.stop(); removeTempDir(root); }
  });
  const runGit = (...args) => assert.equal(spawnSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args]).status, 0, args.join(" "));
  fs.writeFileSync(path.join(root, ".gitignore"), ".dotskills/\n.journal/\n");
  if (git) { runGit("init", "-q"); runGit("add", "."); runGit("commit", "-q", "-m", "base"); }
  const hub = commands(root);
  hub("init");
  server = await serve(root);
  const { url } = server;
  const token = (await (await reach(url)).text()).match(/name="dotskills-token" content="([0-9a-f]{64})"/)[1];
  /** 화면이 쓰는 것과 같은 토큰으로 부른다. */
  const call = async (method, api, body) => {
    const response = await reach(new URL(api, url).href, { method, headers: { "X-Dotskills-Token": token, "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
    return { status: response.status, ...(await response.json()) };
  };
  const block = (spec, kind, title, body, ...more) => hub("spec", "add-node", spec, "--kind", kind, "--title", title, "--body", body, ...more);
  if (browser) {
    page = await openInEnglish(url);
    await page.see("#live", "Live");
  }
  const clean = async (label) => assert.deepEqual(await page.evaluate(layoutProblems), [], label);
  const visit = (hash) => page.evaluate((value) => { location.hash = value; }, hash);
  await run({ root, hub, url, token, page, call, block, clean, visit });
  if (browser) assert.deepEqual(page.errors.filter((text) => ![...allow, /Content Security Policy|violates the following/].some((known) => known.test(text))), []);
});

/** 규칙 하나가 있는 기획서 SPEC-1. */
function offlineSpec({ hub, block }) {
  hub("spec", "create", "--title", "Offline sync for notes", "--north-star", "Notes stay usable without a connection and sync later.");
  block("SPEC-1", "Goal", "Write a note with no connection", "Typing never waits for the server.");
  block("SPEC-1", "Requirement", "Queue edits on the device", "Keep the order in which they were made.", "--priority", "p0");
  block("SPEC-1", "Requirement", "Show which notes are waiting", "A small count in the sidebar is enough.");
  block("SPEC-1", "Requirement", "Merge edits made on two devices", "Ask only when both changed the same line.", "--priority", "p1");
  block("SPEC-1", "Invariant", "Network calls", "Never allow network calls in the editor.");
  block("SPEC-1", "AcceptanceCheck", "Airplane mode loses nothing", "Write, restart, reconnect.");
}

/** 화면 글을 고른 언어로 확인하는 도구. */
function localizedIn(page) {
  const choose = async (code) => {
    const words = (await import(`../engine/src/hub/ui/locales/${code}.js`)).default;
    await page.evaluate((value) => { const el = document.getElementById("hub-lang-select"); el.value = value; el.dispatchEvent(new Event("change")); }, code);
    await page.see("#live", words["live.live"]);
    assert.equal(await page.evaluate(() => document.documentElement.lang), code);
    return words;
  };
  const say = (words, key, vars) => words[key].replace(/\{(\w+)\}/g, (_, name) => vars[name]);
  /** 서버가 영어로 적는 말이 화면에 남지 않았는지 본다. 오류 코드의 이름은 괄호 안에 그대로 둔다. */
  const localized = async (selector) => {
    const text = await page.evaluate((s) => [...document.querySelectorAll(s)].map((el) => el.innerText).join("\n"), selector);
    assert.ok(text, selector);
    assert.doesNotMatch(text, /(?<!_)contradicts|overlaps|owned by|cannot|needs an?|must|released|changed files|no commit|only in|shared:|\b(?:added|updated|proposed|created)\b|->/, selector);
  };
  return { choose, say, localized };
}

test("제한 포트는 알아보고 다시 받으며, 실패에는 포트를 남긴다", async () => {
  const stopped = [], from = (...ports) => async () => { const port = ports.shift(); return { url: `http://127.0.0.1:${port}/`, stop: async () => stopped.push(port) }; };
  const server = await onUsablePort(from(6665, 10080, 50123));
  assert.deepEqual([server.url, stopped], ["http://127.0.0.1:50123/", [6665, 10080]]);
  assert.equal((await onUsablePort(from(6665, 6666, 6667, 6668, 6669, 6670))).url, "http://127.0.0.1:6670/", "이어진 금지 포트를 지나간다");
  await assert.rejects(onUsablePort(from(6666, 6667), 2), /6666, 6667/);
  // 목록이 실제 fetch 와 같은지 본다. bad port 는 연결하기 전에 거절된다.
  for (const port of BAD_PORTS) await assert.rejects(reach(`http://127.0.0.1:${port}/`), new RegExp(`포트 ${port}\\): bad port`));
});

describe("실제 서버", { skip: !(ENGINE && findChrome()) && "DOTSKILLS_HUB_LIVE_ENGINE 과 Chrome 이 필요하다" }, () => {
live("토큰: 없거나 틀리거나 다른 출처면 403, 맞으면 통과", async ({ hub, url, token }) => {
  const create = (headers) => reach(`${url}api/issues`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ title: "forged", goal: "g" }) });
  for (const [headers, code] of [[{}, "csrf_invalid"], [{ "X-Dotskills-Token": "0".repeat(64) }, "csrf_invalid"], [{ "X-Dotskills-Token": token, Origin: "http://evil.example" }, "origin_forbidden"]]) {
    const refused = await create(headers);
    assert.deepEqual([refused.status, (await refused.json()).error.code], [403, code]);
  }
  assert.deepEqual(hub("issue", "list"), [], "거절한 요청은 아무것도 만들지 않는다");
  assert.equal((await create({ "X-Dotskills-Token": "", Origin: url.slice(0, -1) })).status, 403);
}, { browser: false });

live("기획서: 비슷한 기획서 비교, 규칙 충돌로 막힌 승인, 해소 뒤 승인", async ({ hub, block, page, call, clean }) => {
  offlineSpec({ hub, block });
  await page.see(".spec-item[aria-current]", "Offline sync for notes");
  await sixBlocks(page); // 화면에 아직 없는 블록은 승인되지 않는다
  await page.click(".editor-bar button", "approved");
  await page.see(".spec-item[aria-current] .spec-status", "approved");
  await page.click(".editor-bar button", "Generate Issues");
  await page.see(".linked", "Merge edits made on two devices");

  const propose = async (title, northStar) => {
    await page.click("#new-spec");
    await page.fill('dialog [name="title"]', title);
    await page.fill('dialog [name="northStar"]', northStar);
    await page.click("dialog button[type=submit]");
  };
  await propose("Offline sync for shared notes", "Shared notes stay usable without a connection.");
  await page.see('dialog .similar[data-spec="SPEC-1"]', "% similar");
  await page.see("dialog .diff-summary", "only in proposal: shared");
  await clean("비교 대화상자");
  await page.key("Escape");
  assert.equal(hub("spec", "list").length, 1, "비교만 하고 만들지 않는다");

  await propose("Live spell check", "Allow network calls in the editor so spelling is checked while typing.");
  await page.see(".spec-item[aria-current]", "Live spell check");
  block("SPEC-2", "Goal", "Fix typos while writing", "Suggestions appear within a second.");
  block("SPEC-2", "Requirement", "Send the current paragraph only", "Nothing else leaves the device.", "--priority", "p0");
  block("SPEC-2", "AcceptanceCheck", "Typing stays smooth on a slow connection", "No dropped keys at 2 seconds of delay.");
  await until(() => page.evaluate(() => [...document.querySelectorAll("textarea.node-title")].some((el) => el.value.startsWith("Typing stays"))), "명령줄로 더한 블록");
  await page.see(".conflicts-lead", "Approval is blocked");
  await page.see(".conflict-card", "contradicts Invariant");
  const refused = await call("PATCH", "/api/specs/SPEC-2", { status: "approved" });
  assert.deepEqual([refused.status, refused.error.code, refused.error.conflictIds], [409, "open_rule_conflict", ["CONF-1"]]);
  await clean("충돌");

  const star = (id) => hub("spec", "show", id).spec;
  hub("spec", "propose", "--title", "Word count badge", "--north-star", "Allow network calls in the editor to count words.");
  await page.see(".spec-item", "Word count badge");
  await page.evaluate(() => { location.hash = "#/specs/SPEC-3"; });
  await page.see('.conflict-card[data-conflict="CONF-2"]');
  await page.click(".conflict-card button", "Amend Proposal");
  await page.fill(".conflict-card input", "Counting needs no server.");
  await page.fill(".conflict-card textarea", "Always allow network calls in the editor.");
  await page.click(".conflict-card button", "Save Amended Text");
  await page.see(".toast", "still contradicts NODE-5");
  assert.deepEqual([star("SPEC-3").northStar, star("SPEC-3").version], ["Allow network calls in the editor to count words.", 1], "거절한 글은 남지 않는다");
  await page.fill(".conflict-card textarea", "Count words on the device.");
  await page.click(".conflict-card button", "Save Amended Text");
  await until(() => page.evaluate(() => !document.querySelector(".conflict-card")), "고쳐 쓴 뒤 충돌 해소");
  assert.equal(await page.evaluate(() => document.querySelector(".north-star-text").value), "Count words on the device.");
  assert.deepEqual([star("SPEC-3").northStar, star("SPEC-3").version], ["Count words on the device.", 2]);
  const empty = await call("POST", "/api/conflicts/CONF-1/resolve", { action: "amend", note: "n" });
  assert.deepEqual([empty.status, empty.error.code], [400, "invalid_input"]);

  await page.evaluate(() => { location.hash = "#/specs/SPEC-2"; });
  await page.see('.conflict-card[data-conflict="CONF-1"]');
  await page.click(".conflict-card button", "Amend Proposal");
  await page.see(".conflict-card .field-label", "New North Star");
  await clean("고쳐 쓰기");
  await until(() => page.evaluate(() => !document.querySelector(".toast")), "앞 단계의 알림 사라짐");
  await page.shot("1-specs-conflict.png");
  await page.click(".conflict-card button", "Cancel");

  await page.fill(".conflict-card input", "Spell check needs one call per paragraph.");
  await page.click(".conflict-card button", "Supersede Existing");
  await until(() => page.evaluate(() => !document.querySelector(".conflict-card")), "충돌 해소");
  await page.click(".editor-bar button", "approved");
  await page.see(".spec-item[aria-current] .spec-status", "approved");
  const approved = await call("PATCH", "/api/specs/SPEC-2", { status: "approved" });
  assert.deepEqual([approved.status, approved.data.status], [200, "approved"]);
  const replaced = hub("spec", "show", "SPEC-1").nodes.find((node) => node.kind === "Invariant");
  assert.deepEqual([replaced.superseded, replaced.supersededBy], [true, "SPEC-2"]);
  await page.evaluate(() => { location.hash = "#/specs/SPEC-1"; });
  await page.see(".badge.superseded", "Superseded by SPEC-2");
}, { allow: [/409.*CONF-2\/resolve/] });

live("보드: 명령줄이 쓴 것이 바로 보이고, 브리프가 명령줄과 같다", async ({ root, hub, block, page, call, clean }) => {
  const head = spawnSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
  offlineSpec({ hub, block });
  const issue = (title, goal, owns, agent, ...more) => hub("issue", "create", "--spec", "SPEC-1", "--title", title, "--goal", goal, "--owns", owns, "--assignee", agent, ...more).id;
  const move = (id, ...path) => { for (const to of path) hub("issue", "move", id, "--to", to); };
  const stamp = (id, stage) => hub("stamp", "--issue", id, "--stage", stage, "--sha", head, "--test-cmd", "cargo test sync", "--test-summary", "42 passed", "--reviewer", "reviewer-x", "--author", "author-y");
  // 승인한 기획서에서 이슈를 만든 뒤, 다른 기획서가 그 규칙을 대체한 상태
  hub("spec", "approve", "SPEC-1");
  assert.equal((await call("POST", "/api/specs/SPEC-1/generate-issues", {})).data.created.length, 3);
  const rival = hub("spec", "propose", "--title", "Live spell check", "--north-star", "Allow network calls in the editor so spelling is checked while typing.");
  hub("spec", "resolve-conflict", rival.conflicts[0].id, "--action", "supersede", "--note", "Spell check needs one call per paragraph.");
  await page.click(".tab", "Board");
  await page.see(".card", "Queue edits on the device");
  const active = issue("Replay the queue after reconnecting", "Queued edits reach the server in order.", "src/sync/queue.rs,src/sync/replay.rs", "agent-a", "--priority", "p0", "--verify-cmd", "cargo test --test replay", "--fails", "Replaying twice duplicated a note");
  move(active, "InProgress");
  const review = issue("Detect edits to the same line", "Only real overlaps ask the writer.", "src/merge/lines.rs", "agent-b", "--priority", "p1");
  move(review, "InProgress", "R1Review"); stamp(review, "R1Pass");
  const fix = issue("Count waiting notes", "The count matches the queue.", "src/ui/count.rs", "agent-c");
  move(fix, "InProgress", "R1Review"); stamp(fix, "R1Fail"); move(fix, "R1Fix");
  const passed = issue("Store the queue on disk", "A restart keeps every edit.", "src/store/disk.rs", "agent-a", "--priority", "p1");
  move(passed, "InProgress", "R1Review"); stamp(passed, "R2Pass"); move(passed, "R2Pass");
  const done = issue("Pick the queue format", "One format for every platform.", "docs/format.md", "agent-b");
  move(done, "InProgress", "R1Review"); stamp(done, "R2Pass"); move(done, "R2Pass", "Done");
  for (const [status, title] of [["Todo", "Show which notes"], ["InProgress", "Replay the queue"], ["R1Review", "Detect edits"], ["R1Fix", "Count waiting"], ["R2Pass", "Store the queue"], ["Done", "Pick the queue"]]) await page.see(`.column[data-status="${status}"] .card`, title);

  const count = await page.evaluate(() => document.querySelectorAll(".feed-panel .event").length);
  assert.ok(count > 0);
  hub("claim", "--issue", active, "--agent", "agent-a", "--owns", "src/sync/queue.rs");
  await page.see('.feed-panel .event[data-kind="claim.acquired"]', "src/sync/queue.rs");
  await page.see(`.card[data-issue="${active}"] .chip[data-claimed]`, "queue.rs");
  const clash = spawnSync(ENGINE, ["hub", "claim", "--root", root, "--json", "--issue", review, "--agent", "agent-b", "--owns", "src/sync/*"], { encoding: "utf8" });
  assert.equal(JSON.parse(clash.stderr).code, "claim_conflict");
  await page.see(`.card[data-issue="${review}"] .badge.conflict`, "File conflict");
  hub("issue", "add-constraint", active, "--title", "Never replay an edit twice", "--body", "Check the edit ID first.");
  fs.writeFileSync(path.join(root, "replay.rs"), "// in progress\n");
  hub("checkpoint", active, "--auto", "--note", "Replay works, ordering test still fails", "--agent", "agent-a");
  await page.see('.feed-panel .event[data-kind="checkpoint"]', "saved a checkpoint");
  await clean("보드");

  await page.evaluate((id) => { location.hash = `#/board/${id}`; }, active);
  await page.click(".issue-actions button", "Compile Brief");
  await page.see("dialog .badge", "HUB-OVER-SUMMARY");
  const { brief_hash: hash } = hub("brief", active);
  assert.equal(await page.evaluate(() => document.querySelector("dialog .brief-meta .mono").title), hash);
  const text = await page.evaluate(() => document.querySelector(".brief-text").textContent);
  const compact = spawnSync(ENGINE, ["hub", "brief", active, "--root", root], { encoding: "utf8" }).stdout.trimEnd();
  assert.equal(text, compact, "화면과 에이전트가 같은 글을 본다");
  for (const part of ["[HUB-OVER-SUMMARY]", hash, "hub spec revise", "Latest Checkpoint:", "?? replay.rs", "Never replay an edit twice"]) assert.ok(text.includes(part), part);
  assert.doesNotMatch(text, /Never allow network calls/, "대체된 규칙은 지시에 남지 않는다");
  await clean("브리프");
  // 서랍을 닫아 실시간 활동이 함께 보이게 한다.
  await page.evaluate(() => { location.hash = "#/board"; });
  await page.see('.feed-panel .event[data-kind="checkpoint"]', "saved a checkpoint");
  await page.shot("2-board-brief-sse.png");
  await page.key("Escape");
}, { git: true });

live("산출물: 명령줄로 더한 페이지를 격리해 보여 주고 글자는 글자로 남는다", async ({ root, hub, url, page, clean }) => {
  await page.evaluate(() => { window.__frames = []; addEventListener("message", (event) => window.__frames.push(event.data)); });
  const issue = hub("issue", "create", "--title", "Replay the queue", "--goal", "Queued edits arrive in order.").id;
  const add = (name, content, title, ...more) => { const file = path.join(root, name); fs.writeFileSync(file, content); return hub("artifact", "add", "--file", file, "--title", title, "--issue", issue, ...more); };
  add("notes.md", `# Replay notes\n\n${XSS}\n<script>window.__xss=1</script>\n`, `Report ${XSS}`);
  add("bench.json", JSON.stringify({ medianMs: 84, runs: 30 }), "Replay benchmark");
  const mockup = add("status.html", MOCKUP, "Sync status mockup");
  // 누르는 사이 실시간 갱신이 목록을 다시 그리면 그 클릭은 사라진다. 열릴 때까지 누른다.
  const open = (title) => until(async () => {
    await page.click(".tile", title);
    return page.evaluate((text) => document.querySelector(".preview-head h2")?.textContent.startsWith(text), title);
  }, title);
  await page.click(".tab", "Artifacts");
  await open("Report <img");
  await page.see(".preview-body pre", XSS);
  await open("Sync status mockup");
  const probe = await until(() => page.evaluate(() => window.__frames[0]), "프레임 응답");
  assert.deepEqual(probe, { origin: "null", parent: "blocked", api: "blocked" });
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("iframe")].map((el) => el.getAttribute("sandbox"))), ["allow-scripts"]);
  await page.see(".preview-meta .hash code", mockup.sha256);
  const raw = await reach(`${url}artifacts/${mockup.id}/raw`);
  assert.match(raw.headers.get("content-security-policy"), /^sandbox allow-scripts; default-src 'none'/);
  assert.equal(raw.headers.get("x-content-type-options"), "nosniff");
  await clean("산출물");
  await page.shot("3-artifacts-sandbox.png");
  assert.equal(await page.evaluate(() => window.__xss), undefined);
});

live("압축: PreCompact 가 남긴 상태를 PostCompact 가 지시와 함께 돌려준다", async ({ root, hub }) => {
  const issue = hub("issue", "create", "--title", "Replay the queue", "--goal", "Queued edits arrive in order.", "--owns", "src/sync/queue.rs", "--assignee", "agent-a").id;
  hub("issue", "move", issue, "--to", "InProgress");
  hub("claim", "--issue", issue, "--agent", "agent-a", "--owns", "src/sync/queue.rs");
  fs.writeFileSync(path.join(root, "ordering.rs"), "// unfinished\n");
  const hook = (event) => {
    const run = spawnSync(process.execPath, [path.join(ROOT, "plugins/project-journal/hooks-handlers/on-compact.mjs")], {
      cwd: root, encoding: "utf8", input: JSON.stringify({ cwd: root, hook_event_name: event, agent_name: "agent-a" }),
      env: { ...process.env, HOME: root, USERPROFILE: root, DOTSKILLS_HOME: root, DOTSKILLS_ENGINE: ENGINE, DOTSKILLS_BIN: "", DOTSKILLS_AGENT: "", DOTSKILLS_SKIP_HOOKS: "", BLIND_AUDIT_WORKER: "", DM_CLI: path.join(root, "missing") },
    });
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout).hookSpecificOutput?.additionalContext;
  };
  hook("PreCompact");
  const restored = hook("PostCompact");
  for (const part of ["[HUB-OVER-SUMMARY]", "record it now", "Latest Checkpoint:", "ordering.rs", issue]) assert.ok(restored.includes(part), `${part}\n${restored}`);
  const head = spawnSync("git", ["-C", root, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).stdout.trim();
  assert.ok(restored.includes(`"headSha":"${head}"`));
}, { browser: false, git: true });

live("일본어: 보드, 실시간 활동, 이슈 서랍", async ({ root, hub, page, clean }) => {
  const { choose, say, localized } = localizedIn(page);
  const issue = (title, goal, owns, agent, priority) => hub("issue", "create", "--title", title, "--goal", goal, "--owns", owns, "--assignee", agent, "--priority", priority, "--verify-cmd", "cargo test").id;
  const move = (id, ...path) => { for (const to of path) hub("issue", "move", id, "--to", to); };
  const stamp = (id, stage) => hub("stamp", "--issue", id, "--stage", stage, "--sha", "4f1c2ab", "--test-cmd", "cargo test", "--test-summary", "42 passed", "--reviewer", "reviewer-x", "--author", "author-y");
  issue("同期待ちのメモの件数を表示する", "サイドバーの件数が待ち行列と一致する。", "src/ui/count.rs", "agent-c", "p2");
  const active = issue("再接続後に待ち行列を再送する", "編集した順番どおりにサーバーへ届く。", "src/sync/queue.rs,src/sync/replay.rs", "agent-a", "p0");
  move(active, "InProgress");
  const review = issue("同じ行の編集を検出する", "本当に重なったときだけ確認する。", "src/merge/lines.rs", "agent-b", "p1");
  move(review, "InProgress", "R1Review"); stamp(review, "R1Pass");
  const fix = issue("オフライン表示の文言を直す", "接続が切れたことがすぐに分かる。", "src/ui/offline.rs", "agent-c", "p2");
  move(fix, "InProgress", "R1Review"); stamp(fix, "R1Fail"); move(fix, "R1Fix");
  const passed = issue("待ち行列をディスクに保存する", "再起動しても編集が残る。", "src/store/disk.rs", "agent-a", "p1");
  move(passed, "InProgress", "R1Review"); stamp(passed, "R2Pass"); move(passed, "R2Pass");
  hub("claim", "--issue", active, "--agent", "agent-a", "--owns", "src/sync/queue.rs");
  await page.evaluate(() => { location.hash = "#/board"; });
  const words = await choose("ja");
  for (const status of ["Todo", "InProgress", "R1Review", "R1Fix", "R2Pass", "Done"]) await page.see(`.column[data-status="${status}"] h3`, words[`status.${status}`]);
  await page.see(`.card[data-issue="${active}"]`, "再接続後に待ち行列を再送する");
  await page.see('.feed-panel .event[data-kind="claim.acquired"]', words["event.claim.acquired"].split("{")[0].trim());
  const feed = (kind, text) => page.see(`.feed-panel .event[data-kind="${kind}"] p`, text);
  await feed("issue.status", `${words["status.Todo"]} → ${words["status.InProgress"]}`);
  await feed("stamp.recorded", `${words["stampRound.R2"]} ${words["verdict.pass"]}`);
  await clean("일본어 보드");
  await page.shot("ja-board.png");
  await page.evaluate((id) => { location.hash = `#/board/${id}`; }, active);
  await page.see(".block h3", words["issue.boundaries"]);
  await clean("일본어 이슈 서랍");

  await page.click(".transitions button", words["status.Done"]);
  await page.see(".banner[data-code=invalid_transition]", say(words, "errorDetail.invalid_transition", { from: words["status.InProgress"], to: words["status.Done"] }));
  await localized(".banner[data-code=invalid_transition]");
  await page.click('[data-form="claim"] summary');
  await page.fill('[data-form="claim"] [name="agent"]', "agent-b");
  await page.fill('[data-form="claim"] [name="patterns"]', "/etc/passwd");
  await page.click('[data-form="claim"] button[type=submit]');
  await page.see('[data-form="claim"] .form-error', say(words, "errorDetail.path_absolute", { path: "/etc/passwd" }));
  hub("issue", "add-constraint", active, "--title", "同じ編集を二度送らない", "--body", "編集の番号を確かめる。");
  hub("checkpoint", active, "--auto", "--agent", "agent-a");
  const clash = spawnSync(ENGINE, ["hub", "claim", "--root", root, "--json", "--issue", review, "--agent", "agent-b", "--owns", "src/sync/*"], { encoding: "utf8" });
  assert.equal(JSON.parse(clash.stderr).code, "claim_conflict");
  await feed("constraint.added", say(words, "nodeChange.added", { kind: words["nodeKind.Constraint"], title: "同じ編集を二度送らない" }));
  await feed("checkpoint", words["eventText.noCommit"]);
  await feed("claim.conflict", say(words, "clash.files", { requested: "src/sync/*", held: "src/sync/queue.rs", agent: "agent-a", issue: active }));
  await localized(".feed-panel");
  await localized(".issue-live .feed");
  await page.key("Escape");
}, { allow: [/409.*\/api\/issues|400.*\/claims/] });

live("한국어: 기획서 편집기와, 조사가 달라도 찾아내는 비슷한 기획서", async ({ hub, block, page, clean }) => {
  const { choose, say, localized } = localizedIn(page);
  const spec = hub("spec", "create", "--title", "결제 재시도와 중복 청구 방지", "--north-star", "결제가 중간에 끊겨도 고객은 한 번만 청구받는다.").id;
  block(spec, "Goal", "끊긴 결제를 이어서 끝낸다", "고객이 처음부터 다시 입력하지 않는다.");
  block(spec, "Requirement", "재시도할 때 같은 결제 키를 쓴다", "키가 같으면 서버는 첫 결과를 돌려준다.", "--priority", "p0");
  block(spec, "Requirement", "결제 상태를 화면에 보여 준다", "대기, 완료, 실패를 구분한다.", "--priority", "p1");
  block(spec, "Invariant", "중복 청구", "한 주문에 두 번 청구하지 않는다.");
  block(spec, "AcceptanceCheck", "결제 도중 연결을 끊어도 청구는 한 번이다", "연결을 끊고 다시 시도한 뒤 청구 내역을 센다.");
  const words = await choose("ko");
  await page.evaluate((id) => { location.hash = `#/specs/${id}`; }, spec);
  await page.see(".spec-item[aria-current]", "결제 재시도와 중복 청구 방지");
  await page.see(".node-group h3", words["nodeGroup.Invariant"]);
  await until(() => page.evaluate(() => document.querySelectorAll("textarea.node-title").length === 5), "블록 다섯 개");
  await clean("한국어 기획서");
  await page.shot("ko-specs.png");
  await page.click("#new-spec");
  await page.fill('dialog [name="title"]', "결제를 재시도할 때 중복 청구를 방지");
  await page.fill('dialog [name="northStar"]', "결제는 끊겨도 고객이 한 번만 청구받는다.");
  await page.click("dialog button[type=submit]");
  await page.see(`dialog .similar[data-spec="${spec}"]`, "결제 재시도와 중복 청구 방지");
  await clean("한국어 비교 대화상자");
  await page.key("Escape");
  assert.equal(hub("spec", "list").length, 1, "비교만 하고 만들지 않는다");

  // 기획서가 어긋나는 까닭과 막힌 승인
  block(spec, "Constraint", "외부 결제사", "승인 없는 외부 결제사 연동을 금지한다.");
  const rule = hub("spec", "show", spec).nodes.find((node) => node.kind === "Constraint").id;
  const draft = hub("spec", "propose", "--title", "해외 결제", "--north-star", "승인 없는 외부 결제사 연동을 허용한다.").spec.id;
  await page.evaluate((id) => { location.hash = `#/specs/${id}`; }, draft);
  await page.see(".conflict-card .conflict-summary", say(words, "clash.rule", { source: "해외 결제: 승인 없는 외부 결제사 연동을 허용한다.", kind: words["nodeKind.Constraint"], id: rule, rule: "외부 결제사: 승인 없는 외부 결제사 연동을 금지한다." }));
  await localized(".conflict-card");
  await clean("한국어 충돌");
  await page.shot("ko-conflict.png");
  await page.click(".conflict-card button", words["resolution.amend"]);
  await page.fill(".conflict-card input", "그대로 둔다");
  await page.fill(".conflict-card textarea", "외부 결제사 연동을 모두 허용한다.");
  await page.click(".conflict-card button", words["conflict.saveAmended"]);
  await page.see(".toast", say(words, "errorDetail.still_contradicts", { nodeId: rule, conflictId: "CONF-1" }));
  await localized(".toast");
  await page.click(".history");
  await page.see(".revisions", words["revisionNote.proposed"]);
  await localized(".revisions");
  await page.key("Escape");
}, { allow: [/409.*\/resolve/] });

live("고양이 규칙은 고양시 기획서의 승인을 막지 않는다", async ({ hub, call }) => {
  const approve = async (id) => (await call("PATCH", `/api/specs/${id}`, { status: "approved" })).status;
  const pets = hub("spec", "create", "--title", "건물 안내", "--north-star", "방문객이 헤매지 않는다.").id;
  hub("spec", "add-node", pets, "--kind", "Invariant", "--title", "고양이 출입 금지", "--body", "고양이 출입 금지");
  const city = hub("spec", "propose", "--title", "지역", "--north-star", "고양시 출입 허용");
  assert.deepEqual([city.conflicts, await approve(city.spec.id)], [[], 200]);
  const cats = hub("spec", "propose", "--title", "동물", "--north-star", "고양이 출입 허용");
  assert.deepEqual([cats.conflicts.length, await approve(cats.spec.id)], [1, 409]);
}, { browser: false });

live("dotskills 명령이 엔진의 hub 로 이어진다", async ({ root, hub }) => {
  const cli = (...args) => spawnSync(process.execPath, [path.join(ROOT, "scripts/cli.mjs"), "hub", ...args], { encoding: "utf8", windowsHide: true, env: { ...process.env, DOTSKILLS_ENGINE: ENGINE } });
  // --help 는 엔진 없이 명령이 직접 답한다. 이어졌는지는 저장소를 읽는 명령으로 본다.
  const help = cli("--help");
  assert.deepEqual([help.status, help.stdout.split("\n")[0]], [0, "dotskills hub <command> [--root DIR | --db FILE] [--json]"], help.stderr);
  hub("spec", "create", "--title", "이어짐", "--north-star", "N");
  const listed = cli("spec", "list", "--root", root, "--json");
  assert.equal(listed.status, 0, listed.stderr);
  assert.deepEqual(JSON.parse(listed.stdout), hub("spec", "list"));
  assert.ok(listed.stdout.includes("이어짐"));
}, { browser: false });

/* ---------- 화면과 서버의 쓰기 계약 ---------- */

const sixBlocks = (page) => until(async () => (await page.evaluate(() => document.querySelectorAll("textarea.node-title").length)) === 6, "블록 여섯 개");

/** 다음 요청 하나를 서버에 닿기 전에 붙잡는다. */
const delayNext = (page, method, url) => page.evaluate((m, u) => {
  const real = window.fetch;
  window.__release = undefined;
  window.fetch = async (input, init) => {
    if (init?.method === m && input === u) { window.fetch = real; await new Promise((done) => { window.__release = done; }); }
    return real(input, init);
  };
}, method, url);
const release = async (page) => { await until(() => page.evaluate(() => Boolean(window.__release)), "붙잡은 요청"); await page.evaluate(() => window.__release()); };
/** 다음 요청 하나는 서버가 처리하지만 답을 잃는다. */
const loseAnswer = (page, method, url) => page.evaluate((m, u) => {
  const real = window.fetch;
  window.fetch = async (input, init) => {
    const response = await real(input, init);
    if (init?.method !== m || input !== u) return response;
    window.fetch = real;
    throw new TypeError("connection lost");
  };
}, method, url);
const value = (page, selector) => page.evaluate((s) => document.querySelector(s)?.value, selector);
const noDialog = (page) => until(() => page.evaluate(() => !document.querySelector("dialog")), "창 닫힘");

live("D01: 기획서와 블록은 읽은 판에서만 저장되고, 어긋나면 쓰던 글이 남는다", async ({ hub, block, page }) => {
  offlineSpec({ hub, block });
  const star = () => hub("spec", "show", "SPEC-1").spec;
  await page.see(".spec-item[aria-current]", "Offline sync for notes");
  await sixBlocks(page);
  const node = hub("spec", "show", "SPEC-1").nodes[0].id;
  const nodeTitle = `[data-key="${node}:title"]`;
  await delayNext(page, "PATCH", "/api/specs/SPEC-1");
  await page.fill(".north-star-text", "First of three");
  await page.fill(".spec-title", "Second of three");
  await page.fill(nodeTitle, "Third of three");
  await page.evaluate(() => document.activeElement.blur());
  const { version } = star();
  await release(page);
  await until(() => hub("spec", "show", "SPEC-1").nodes.find((row) => row.id === node).title === "Third of three", "이어진 저장");
  assert.deepEqual([star().northStar, star().title, star().version], ["First of three", "Second of three", version + 3], "자기 저장끼리는 어긋나지 않는다");
  await page.see(".history", `v${version + 3} history`);

  for (const [address, selector, mine] of [["/api/specs/SPEC-1", ".north-star-text", "My north star"], [`/api/nodes/${node}`, nodeTitle, "My block"]]) {
    const saved = () => { const { spec, nodes } = hub("spec", "show", "SPEC-1"); return selector === nodeTitle ? nodes.find((row) => row.id === node).title : spec.northStar; };
    const before = saved();
    await delayNext(page, "PATCH", address);
    await page.fill(selector, mine);
    await page.evaluate(() => document.activeElement.blur());
    await until(() => page.evaluate(() => Boolean(window.__release)), "붙잡은 저장");
    hub("spec", "revise", "SPEC-1", "--note", "From the command line", "--title", `Renamed before ${mine}`);
    await release(page);
    await page.see(".stale-bar span", "changed somewhere else");
    await page.see(".stale-bar span", "not saved yet");
    assert.deepEqual([saved(), await value(page, selector)], [before, mine]);
    await page.click(".stale-bar button", "Save my text");
    await until(() => saved() === mine, "알림을 보고 고른 저장");
    await until(() => page.evaluate(() => document.querySelector(".stale-bar").hidden), "알림 사라짐");
  }
}, { allow: [/409.*\/api\/(?:specs\/SPEC-1|nodes\/NODE-)/] });

for (const outside of [false, true]) live(`D01: 첫 저장의 답이 늦어도 다음 저장은 읽은 판을 밝힌다 (${outside ? "그 사이 바깥 변경이 있다" : "바깥 변경이 없다"})`, async ({ hub, page }) => {
  hub("spec", "create", "--title", "Offline sync for notes", "--north-star", "Notes stay usable.");
  await page.see(".spec-item[aria-current]", "Offline sync for notes");
  // 모든 저장의 판과 결과를 적고, 첫 저장은 서버가 처리한 뒤 답만 붙잡는다.
  await page.evaluate(() => {
    const real = window.fetch;
    window.__writes = [];
    window.fetch = async (input, init) => {
      const response = await real(input, init);
      if (init?.method !== "PATCH") return response;
      window.__writes.push([JSON.parse(init.body).baseVersion, response.status]);
      if (window.__writes.length === 1) await new Promise((done) => { window.__release = done; });
      return response;
    };
  });
  await page.fill(".north-star-text", "First self save");
  await page.fill(".spec-title", "Second self save");
  await page.see(".stale-bar span", "changed somewhere else");
  await page.click(".stale-bar button", "Save my text");
  if (outside) hub("spec", "revise", "SPEC-1", "--note", "third party", "--title", "External change");
  await release(page);
  const writes = await until(() => page.evaluate(() => window.__writes.length === 2 && window.__writes), "두 번째 저장");
  assert.deepEqual(writes, [[1, 200], [2, outside ? 409 : 200]]);
  assert.deepEqual([hub("spec", "show", "SPEC-1").spec.title, await value(page, ".spec-title")], [outside ? "External change" : "Second self save", "Second self save"]);
  if (outside) await page.see(".stale-bar span", "not saved yet");
}, { allow: outside ? [/409.*\/api\/specs\/SPEC-1/] : [] });

live("D02: 이슈 경계는 읽은 브리프에서만 저장되고, 어긋나면 초안이 남는다", async ({ hub, call, page, visit }) => {
  const id = hub("issue", "create", "--title", "Replay the queue", "--goal", "Queued edits arrive in order.", "--owns", "src/a.rs").id;
  const address = `/api/issues/${id}`;
  const owns = () => hub("issue", "show", id).owns;
  await visit(`#/board/${id}`);
  await page.see(".bounds", "src/a.rs");
  await page.click(".issue-actions button", "Edit boundaries");
  await page.fill('dialog [name="owns"]', "src/mine.rs");
  await delayNext(page, "PATCH", address);
  await page.click("dialog button[type=submit]");
  await until(() => page.evaluate(() => Boolean(window.__release)), "붙잡은 저장");
  assert.equal((await call("PATCH", address, { owns: ["src/theirs.rs"] })).status, 200);
  await release(page);
  await page.see("dialog .form-error", "Owns: src/theirs.rs");
  assert.deepEqual([owns(), await value(page, 'dialog [name="owns"]')], [["src/theirs.rs"], "src/mine.rs"]);
  await page.click("dialog button[type=submit]");
  await noDialog(page);
  assert.deepEqual(owns(), ["src/mine.rs"]);
}, { allow: [/409.*\/api\/issues\/HUB-/] });

live("B03: 올리기 창의 상한은 서버가 알린 값이다", async ({ call, page, visit }) => {
  const { artifactLimit } = (await call("GET", "/api/health")).data;
  assert.ok(Number.isSafeInteger(artifactLimit) && artifactLimit > 0);
  await visit("#/artifacts");
  const asked = () => page.evaluate(() => performance.getEntriesByType("resource").filter((entry) => entry.name.endsWith("/api/health")).length);
  const before = await asked();
  await page.click(".gallery-bar button", "Upload");
  await page.see("dialog .hint", `Up to ${(artifactLimit * 3 / 4 / 1024 ** 2).toFixed(1)} MB`);
  assert.equal(await asked(), before + 1, "창을 열 때 묻는다");
});

live("D06·D18: 답을 잃은 만들기를 다시 보내도 하나만 생긴다", async ({ hub, page }) => {
  const twice = async (button, path) => {
    await loseAnswer(page, "POST", path);
    await page.click("dialog button", button);
    await page.see("dialog .form-error");
    await page.click("dialog button", button);
    await noDialog(page);
  };
  const fill = async (fields) => { for (const [name, text] of Object.entries(fields)) await page.fill(`dialog [name="${name}"]`, text); };
  await page.click("#new-issue");
  await fill({ title: "Only once", goal: "No duplicate." });
  await twice("Create issue", "/api/issues");
  assert.deepEqual(hub("issue", "list").map((issue) => issue.title), ["Only once"]);

  await page.click("#new-spec");
  await fill({ title: "Offline sync for notes", northStar: "Notes stay usable without a connection." });
  await twice("Propose", "/api/specs/propose");
  assert.equal(hub("spec", "list").length, 1);

  await page.click("#new-spec");
  await fill({ title: "Offline sync for shared notes", northStar: "Shared notes stay usable without a connection." });
  await page.click("dialog button[type=submit]");
  await page.see("dialog .similar");
  await twice("Force Create New", "/api/specs/propose");
  assert.equal(hub("spec", "list").length, 2);
});

live("U02·U03·U04·U10: 열어 둔 창과 승인은 그 사이 바뀐 글을 덮거나 지우지 않는다", async ({ hub, block, call, page }) => {
  offlineSpec({ hub, block });
  const shown = () => hub("spec", "show", "SPEC-1");
  const titled = (id) => shown().nodes.find((row) => row.id === id)?.title;
  await page.see(".spec-item[aria-current]", "Offline sync for notes");
  await sixBlocks(page);
  const [first, second] = shown().nodes.map((row) => row.id);
  const field = `[data-key="${first}:title"]`;
  /** 판을 모르는 예전 호출. 초안의 판은 오르지 않는다. */
  const api = async (title) => { const before = shown().spec.version; assert.equal((await call("PATCH", `/api/nodes/${first}`, { title })).status, 200); assert.equal(shown().spec.version, before); };

  await delayNext(page, "PATCH", `/api/nodes/${first}`);
  await page.fill(field, "Browser wording");
  await page.evaluate(() => document.activeElement.blur());
  await until(() => page.evaluate(() => Boolean(window.__release)), "붙잡은 저장");
  await api("API wording");
  await release(page);
  await page.see(".stale-bar span", "changed somewhere else");
  assert.deepEqual([titled(first), await value(page, field)], ["API wording", "Browser wording"]);
  await page.click(".stale-bar button", "Save my text");
  await until(() => titled(first) === "Browser wording", "알림을 보고 고른 저장");
  await until(() => page.evaluate(() => document.querySelector(".stale-bar").hidden), "알림 사라짐");

  await page.click(`[data-node="${first}"] .node-delete`);
  await page.see("dialog p", "Browser wording");
  await api("Keep this wording");
  await page.click("dialog .btn-danger");
  await page.see("dialog p", "Keep this wording");
  assert.equal(titled(first), "Keep this wording");
  await page.click("dialog .btn-danger");
  await noDialog(page);
  assert.equal(titled(first), undefined);

  await page.click(".editor-bar button", "Revise");
  await page.fill('dialog [name="note"]', "My reason");
  await page.fill('dialog [name="title"]', "My title");
  hub("spec", "revise", "SPEC-1", "--note", "elsewhere", "--title", "Their title");
  await page.click("dialog button[type=submit]");
  await page.see("dialog .form-error", "Title: Their title");
  assert.equal(shown().spec.title, "Their title");
  await page.click("dialog button[type=submit]");
  await noDialog(page);
  assert.equal(shown().spec.title, "My title");

  await until(async () => (await value(page, ".spec-title")) === "My title", "개정 반영");
  await delayNext(page, "PATCH", "/api/specs/SPEC-1");
  await page.click(".editor-bar button", "approved");
  await until(() => page.evaluate(() => Boolean(window.__release)), "붙잡은 승인");
  block("SPEC-1", "Requirement", "Nobody reviewed this", "x");
  await release(page);
  await page.see(".toast", "changed somewhere else");
  assert.equal(shown().spec.status, "draft");
  await until(() => page.evaluate(() => [...document.querySelectorAll("textarea.node-title")].some((el) => el.value === "Nobody reviewed this")), "새 블록");
  await page.click(".editor-bar button", "approved");
  await until(() => shown().spec.status === "approved", "보고 한 승인");
  assert.equal(titled(second), "Queue edits on the device");
}, { allow: [/409.*\/api\/(?:specs\/SPEC-1|nodes\/NODE-)/] });

live("U09·U12: 답을 잃은 블록 추가·개정을 다시 보내도 하나만 남고, 같은 파일을 연 다른 서버도 첫 답을 준다", async ({ root, hub, page, url, token }) => {
  hub("spec", "create", "--title", "Offline sync for notes", "--north-star", "Notes stay usable.");
  const shown = () => hub("spec", "show", "SPEC-1");
  await page.see(".spec-item[aria-current]", "Offline sync for notes");
  const slot = '[data-kind="Goal"] .add-slot';
  await page.click(`${slot} .add-node`);
  await page.fill(`${slot} [name="title"]`, "Only one goal");
  await loseAnswer(page, "POST", "/api/specs/SPEC-1/nodes");
  await page.click(`${slot} [type=submit]`);
  await page.see(`${slot} .form-error`);
  await page.click(`${slot} [type=submit]`);
  await until(() => page.evaluate((s) => !document.querySelector(s), `${slot} form`), "폼 닫힘");
  assert.equal(shown().nodes.length, 1);

  await page.click(".editor-bar button", "Revise");
  await page.fill('dialog [name="note"]', "Only once");
  await page.fill('dialog [name="addTitles"]', "From a revision");
  await loseAnswer(page, "POST", "/api/specs/SPEC-1/revise");
  await page.click("dialog button[type=submit]");
  await page.see("dialog .form-error");
  await page.click("dialog button[type=submit]");
  await noDialog(page);
  assert.deepEqual([shown().nodes.length, shown().spec.version], [2, 2]);

  // 같은 파일을 연 다른 프로세스도 첫 답을 돌려준다.
  const body = JSON.stringify({ title: "only-once.txt", mimeType: "text/plain", contentBase64: "b25l" });
  const upload = async (to, secret) => (await (await fetch(new URL("/api/artifacts", to), { method: "POST", headers: { "Content-Type": "application/json", "X-Dotskills-Token": secret, "Idempotency-Key": "upload" }, body })).json()).data;
  const first = await upload(url, token);
  const other = await serve(root);
  try {
    const secret = (await (await fetch(other.url)).text()).match(/name="dotskills-token" content="([0-9a-f]{64})"/)[1];
    assert.ok(first.id);
    assert.deepEqual(await upload(other.url, secret), first);
  } finally { await other.stop(); }
});
});
