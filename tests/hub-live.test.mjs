// DOTSKILLS_HUB_LIVE_ENGINE=<빌드한 dotskills> node --test tests/hub-live.test.mjs
// 실제 엔진의 `hub serve` 를 임시 저장소에 띄우고 명령줄·HTTP·헤드리스 Chrome·압축 훅이 한 저장소를 쓰는지 끝까지 확인한다.
// 엔진을 빌드해야 하므로 환경변수가 없으면 건너뛴다. 화면만 보는 빠른 시험은 hub-ui.test.mjs 다.
import test from "node:test";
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

/** 서버를 띄우고 주소와 끄는 함수를 돌려준다. */
async function serve(root) {
  const server = spawn(ENGINE, ["hub", "serve", "--port", "0", "--no-open", "--root", root], { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
  const stop = async () => { const exited = once(server, "exit"); server.kill(); await exited; };
  const [line] = await once(createInterface({ input: server.stdout }), "line");
  const url = line.match(/^dotskills hub: (http:\/\/127\.0\.0\.1:[1-9]\d*\/)$/)?.[1];
  if (!url) await stop();
  assert.ok(url, line);
  return { url, stop };
}

/** 화면 언어는 브라우저를 따르므로, 시험하는 PC 의 언어와 상관없이 영어로 연다. */
async function openInEnglish(url) {
  const page = await openBrowser("about:blank");
  await page.send("Emulation.setUserAgentOverride", { userAgent: await page.evaluate(() => navigator.userAgent), acceptLanguage: "en-US" });
  await page.send("Page.navigate", { url });
  return page;
}

test("실제 서버: 기획서 충돌, 보드와 실시간, 산출물 격리, 토큰, 압축 복원", { skip: !(ENGINE && findChrome()) && "DOTSKILLS_HUB_LIVE_ENGINE 과 Chrome 이 필요하다", timeout: 120_000 }, async (t) => {
  const root = createTempDir("dotskills-hub-live-");
  const git = (...args) => assert.equal(spawnSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args]).status, 0, args.join(" "));
  const hub = commands(root);
  fs.writeFileSync(path.join(root, ".gitignore"), ".dotskills/\n.journal/\n");
  git("init", "-q"); git("add", "."); git("commit", "-q", "-m", "base");
  hub("init");
  hub("spec", "create", "--title", "Offline sync for notes", "--north-star", "Notes stay usable without a connection and sync later.");
  const block = (spec, kind, title, body, ...more) => hub("spec", "add-node", spec, "--kind", kind, "--title", title, "--body", body, ...more);
  block("SPEC-1", "Goal", "Write a note with no connection", "Typing never waits for the server.");
  block("SPEC-1", "Requirement", "Queue edits on the device", "Keep the order in which they were made.", "--priority", "p0");
  block("SPEC-1", "Requirement", "Show which notes are waiting", "A small count in the sidebar is enough.");
  block("SPEC-1", "Requirement", "Merge edits made on two devices", "Ask only when both changed the same line.", "--priority", "p1");
  block("SPEC-1", "Invariant", "Network calls", "Never allow network calls in the editor.");
  block("SPEC-1", "AcceptanceCheck", "Airplane mode loses nothing", "Write, restart, reconnect.");

  const { url, stop } = await serve(root);
  let page;
  t.after(async () => {
    await page?.close();
    await stop();
    removeTempDir(root);
  });

  await t.test("토큰: 없거나 틀리거나 다른 출처면 403, 맞으면 통과", async () => {
    const html = await (await fetch(url)).text();
    const token = html.match(/name="dotskills-token" content="([0-9a-f]{64})"/)[1];
    const create = (headers) => fetch(`${url}api/issues`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ title: "forged", goal: "g" }) });
    for (const [headers, code] of [[{}, "csrf_invalid"], [{ "X-Dotskills-Token": "0".repeat(64) }, "csrf_invalid"], [{ "X-Dotskills-Token": token, Origin: "http://evil.example" }, "origin_forbidden"]]) {
      const refused = await create(headers);
      assert.deepEqual([refused.status, (await refused.json()).error.code], [403, code]);
    }
    assert.deepEqual(hub("issue", "list"), [], "거절한 요청은 아무것도 만들지 않는다");
    assert.equal((await create({ "X-Dotskills-Token": "", Origin: url.slice(0, -1) })).status, 403);
  });

  page = await openInEnglish(url);
  const clean = async (label) => assert.deepEqual(await page.evaluate(layoutProblems), [], label);
  /** 화면이 쓰는 것과 같은 토큰으로 부른다. */
  const call = (method, api, body) => page.evaluate(async (m, p, b) => {
    const token = document.querySelector('meta[name="dotskills-token"]').content;
    const response = await fetch(p, { method: m, headers: { "X-Dotskills-Token": token, "Content-Type": "application/json" }, body: b && JSON.stringify(b) });
    return { status: response.status, ...(await response.json()) };
  }, method, api, body);
  await page.see("#live", "Live");

  await t.test("기획서: 비슷한 기획서 비교, 규칙 충돌로 막힌 승인, 해소 뒤 승인", async () => {
    await page.see(".spec-item[aria-current]", "Offline sync for notes");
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
  });

  await t.test("보드: 명령줄이 쓴 것이 바로 보이고, 브리프가 명령줄과 같다", async () => {
    const issue = (title, goal, owns, agent, ...more) => hub("issue", "create", "--spec", "SPEC-1", "--title", title, "--goal", goal, "--owns", owns, "--assignee", agent, ...more).id;
    const move = (id, ...path) => { for (const to of path) hub("issue", "move", id, "--to", to); };
    const stamp = (id, stage) => hub("stamp", "--issue", id, "--stage", stage, "--sha", "4f1c2ab", "--test-cmd", "cargo test sync", "--test-summary", "42 passed", "--reviewer", "reviewer-x", "--author", "author-y");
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
  });

  await t.test("산출물: 명령줄로 더한 페이지를 격리해 보여 주고 글자는 글자로 남는다", async () => {
    await page.evaluate(() => { window.__frames = []; addEventListener("message", (event) => window.__frames.push(event.data)); });
    const add = (name, content, title, ...more) => { const file = path.join(root, name); fs.writeFileSync(file, content); return hub("artifact", "add", "--file", file, "--title", title, "--issue", "HUB-4", ...more); };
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
    const raw = await fetch(`${url}artifacts/${mockup.id}/raw`);
    assert.match(raw.headers.get("content-security-policy"), /^sandbox allow-scripts; default-src 'none'/);
    assert.equal(raw.headers.get("x-content-type-options"), "nosniff");
    await clean("산출물");
    await page.shot("3-artifacts-sandbox.png");
    assert.equal(await page.evaluate(() => window.__xss), undefined);
  });

  await t.test("압축: PreCompact 가 남긴 상태를 PostCompact 가 지시와 함께 돌려준다", () => {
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
    for (const part of ["[HUB-OVER-SUMMARY]", "record it now", "Latest Checkpoint:", "ordering.rs", "HUB-4"]) assert.ok(restored.includes(part), `${part}\n${restored}`);
    const head = spawnSync("git", ["-C", root, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).stdout.trim();
    assert.ok(restored.includes(`"headSha":"${head}"`));
  });

  await t.test("dotskills 명령이 엔진의 hub 로 이어진다", () => {
    const run = spawnSync(process.execPath, [path.join(ROOT, "scripts/cli.mjs"), "hub", "--help"], { encoding: "utf8", env: { ...process.env, DOTSKILLS_ENGINE: ENGINE } });
    assert.deepEqual([run.status, run.stdout.startsWith("usage: dotskills hub")], [0, true], run.stderr);
  });

  // 일부러 막힌 승인(409)과 격리된 프레임의 차단 기록 말고는 콘솔 오류가 없어야 한다.
  assert.deepEqual(page.errors.filter((text) => !(text.includes("409") && text.includes("/api/specs/SPEC-2")) && !/409.*CONF-2\/resolve|400.*CONF-1\/resolve/.test(text) && !/Content Security Policy|violates the following/.test(text)), []);
});

test("실제 서버: 일본어 보드와 한국어 기획서", { skip: !(ENGINE && findChrome()) && "DOTSKILLS_HUB_LIVE_ENGINE 과 Chrome 이 필요하다", timeout: 120_000 }, async (t) => {
  const root = createTempDir("dotskills-hub-lang-");
  const hub = commands(root);
  hub("init");
  const { url, stop } = await serve(root);
  let page;
  t.after(async () => {
    await page?.close();
    await stop();
    removeTempDir(root);
  });
  page = await openInEnglish(url);
  await page.see("#live", "Live");
  const choose = async (code) => {
    const words = (await import(`../engine/src/hub/ui/locales/${code}.js`)).default;
    await page.evaluate((value) => { const el = document.getElementById("hub-lang-select"); el.value = value; el.dispatchEvent(new Event("change")); }, code);
    await page.see("#live", words["live.live"]);
    assert.equal(await page.evaluate(() => document.documentElement.lang), code);
    return words;
  };
  const clean = async (label) => assert.deepEqual(await page.evaluate(layoutProblems), [], label);
  const say = (words, key, vars) => words[key].replace(/\{(\w+)\}/g, (_, name) => vars[name]);
  /** 서버가 영어로 적는 말이 화면에 남지 않았는지 본다. 오류 코드의 이름은 괄호 안에 그대로 둔다. */
  const localized = async (selector) => {
    const text = await page.evaluate((s) => [...document.querySelectorAll(s)].map((el) => el.innerText).join("\n"), selector);
    assert.ok(text, selector);
    assert.doesNotMatch(text, /(?<!_)contradicts|overlaps|owned by|cannot|needs an?|must|released|changed files|no commit|only in|shared:|\b(?:added|updated|proposed|created)\b|->/, selector);
  };

  await t.test("일본어: 보드, 실시간 활동, 이슈 서랍", async () => {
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
  });

  await t.test("한국어: 기획서 편집기와, 조사가 달라도 찾아내는 비슷한 기획서", async () => {
    const spec = hub("spec", "create", "--title", "결제 재시도와 중복 청구 방지", "--north-star", "결제가 중간에 끊겨도 고객은 한 번만 청구받는다.").id;
    const block = (kind, title, body, ...more) => hub("spec", "add-node", spec, "--kind", kind, "--title", title, "--body", body, ...more);
    block("Goal", "끊긴 결제를 이어서 끝낸다", "고객이 처음부터 다시 입력하지 않는다.");
    block("Requirement", "재시도할 때 같은 결제 키를 쓴다", "키가 같으면 서버는 첫 결과를 돌려준다.", "--priority", "p0");
    block("Requirement", "결제 상태를 화면에 보여 준다", "대기, 완료, 실패를 구분한다.", "--priority", "p1");
    block("Invariant", "중복 청구", "한 주문에 두 번 청구하지 않는다.");
    block("AcceptanceCheck", "결제 도중 연결을 끊어도 청구는 한 번이다", "연결을 끊고 다시 시도한 뒤 청구 내역을 센다.");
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
    block("Constraint", "외부 결제사", "승인 없는 외부 결제사 연동을 금지한다.");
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
  });

  await t.test("고양이 규칙은 고양시 기획서의 승인을 막지 않는다", async () => {
    const approve = (id) => page.evaluate(async (key) => {
      const headers = { "X-Dotskills-Token": document.querySelector('meta[name="dotskills-token"]').content, "Content-Type": "application/json" };
      return (await fetch(`/api/specs/${key}`, { method: "PATCH", headers, body: JSON.stringify({ status: "approved" }) })).status;
    }, id);
    const pets = hub("spec", "create", "--title", "건물 안내", "--north-star", "방문객이 헤매지 않는다.").id;
    hub("spec", "add-node", pets, "--kind", "Invariant", "--title", "고양이 출입 금지", "--body", "고양이 출입 금지");
    const city = hub("spec", "propose", "--title", "지역", "--north-star", "고양시 출입 허용");
    assert.deepEqual([city.conflicts, await approve(city.spec.id)], [[], 200]);
    const cats = hub("spec", "propose", "--title", "동물", "--north-star", "고양이 출입 허용");
    assert.deepEqual([cats.conflicts.length, await approve(cats.spec.id)], [1, 409]);
  });
  assert.deepEqual(page.errors.filter((text) => !/409.*\/api\/specs|409.*\/resolve|409.*\/api\/issues|400.*\/claims/.test(text)), []);
});
