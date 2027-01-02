// node --test tests/hub-ui-track2b.test.mjs
// v2.0.0 품질 점검(Track 2B)에서 찾은 화면·실시간·산출물 결함의 회귀 시험. 이름 앞의 번호는 점검 보고서의 번호다.
// 모의 서버는 support/hub-mock.mjs, 환경변수는 support/chrome.mjs 에 있다.
import test, { describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createTempDir, removeTempDir } from "../scripts/lib/tmp-cleanup.mjs";
import { findChrome, openBrowser, SLOW_CLOSE_MS, until } from "./support/chrome.mjs";
import { createHub, NEXT, scenario } from "./support/hub-mock.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const artifacts = await import("../engine/src/hub/ui/artifacts.js");
const { stampVerdict } = await import("../engine/src/hub/ui/messages.js");

/* ---------- 화면 없이 ---------- */

test("B02: JSON 정렬은 숫자·이스케이프·같은 이름의 키를 적힌 그대로 둔다", () => {
  const raw = '{"accountId":9007199254740993,"ratio":1.0000000000000001,"scale":1e400,"e":[],"o":{},"s":"a\\"{[,:]\\u00e9","a":1,"a":[1, {"b":-0.0}]}';
  const shown = artifacts.indentJson(raw);
  assert.equal(shown, `{
  "accountId": 9007199254740993,
  "ratio": 1.0000000000000001,
  "scale": 1e400,
  "e": [],
  "o": {},
  "s": "a\\"{[,:]\\u00e9",
  "a": 1,
  "a": [
    1,
    {
      "b": -0.0
    }
  ]
}`);
  for (const value of [{ a: [1, "x", null, true], b: { c: {} } }, [], "text", 3]) assert.equal(artifacts.indentJson(JSON.stringify(value)), JSON.stringify(value, null, 2));
  for (const text of ["{broken", "", "[".repeat(5000) + "]".repeat(5000)]) assert.equal(artifacts.indentJson(text), text, "정렬할 수 없으면 원문 그대로");
  const long = JSON.stringify(["x\\".repeat(200_000)]);
  assert.equal(artifacts.indentJson(long).length, long.length + 4, "긴 글자열도 버틴다");
});

test("B03: 요청 본문이 상한과 같아지는 파일까지 허용한다", () => {
  const fields = { title: "한글 이름.txt", mimeType: "text/plain", createdBy: "human" };
  const body = (size) => 4 * Math.ceil(size / 3) + Buffer.byteLength(JSON.stringify({ ...fields, contentBase64: "" }));
  const cap = Number(/ARTIFACT_BODY_LIMIT: usize = (\d+) \* 1024 \* 1024/.exec(fs.readFileSync(path.join(ROOT, "engine/src/hub/server.rs"), "utf8"))[1]) * 1024 * 1024;
  const limit = artifacts.fileLimit(fields);
  assert.ok(body(limit) <= cap && body(limit + 1) > cap, `${limit}`);
});

test("B05: 확장자 판별이 명령줄과 같다", () => {
  // cli.rs 의 `mime` 은 Path::extension 을 쓴다: 숨김 파일과 점 없는 이름에는 확장자가 없다.
  const cases = { "운영.HTML": "text/html", "a.b.JPEG": "image/jpeg", "x.jpg": "image/jpeg", "..md": "text/markdown", "운영.HTM": undefined, "기록.LOG": undefined, ".md": undefined, txt: undefined, "a.": undefined, "x.constructor": undefined };
  for (const [name, type] of Object.entries(cases)) assert.equal(artifacts.mimeOf(name), type, name);
});

test("D04: 실패 단계는 판정이 pass 로 남아 있어도 통과가 아니다", () => {
  assert.deepEqual([["R2Fail", "pass"], ["R1Fail", "fail"], ["R2Pass", "pass"], ["R1Pass", "fail"], ["DoneProof", "pass"]].map(([stage, verdict]) => stampVerdict({ stage, verdict })), ["fail", "fail", "pass", "fail", "pass"]);
});

test("T01: 모의 서버의 상태 이동 표가 엔진과 같다", () => {
  const source = /pub fn allowed_next[\s\S]+?\n    \}\n/.exec(fs.readFileSync(path.join(ROOT, "engine/src/hub/types.rs"), "utf8").replaceAll("\r\n", "\n"))[0];
  const engine = Object.fromEntries([...source.matchAll(/Self::(\w+) => &\[([^\]]*)\]/g)].map(([, from, to]) => [from, [...to.matchAll(/Self::(\w+)/g)].map((match) => match[1])]));
  assert.deepEqual(NEXT, engine);
});

test("T02: Chrome 이 시작하지 못하면 서버와 프로필을 치우고 바로 실패로 끝난다", { timeout: 60_000 }, async () => {
  const temp = createTempDir("dotskills-hub-ui-t02-");
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  // Node 는 Chrome 의 인자를 몰라 곧바로 오류로 끝난다.
  const child = spawn(process.execPath, ["--test", "--test-name-pattern=단축키와 좁은 화면", "tests/hub-ui.test.mjs"], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], env: { ...env, DOTSKILLS_CHROME: process.execPath, TEMP: temp, TMP: temp, TMPDIR: temp } });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { output += chunk; });
  const killer = setTimeout(() => child.kill(), 40_000);
  const [code, signal] = await once(child, "exit");
  clearTimeout(killer);
  assert.deepEqual([code, signal], [1, null], output);
  assert.match(output, /Chrome 이 시작하지 못하고 끝났다/);
  assert.deepEqual(fs.readdirSync(temp, { recursive: true }).filter((name) => /dotskills-hub-ui-/.test(name)), [], "프로필이 남지 않는다");
  removeTempDir(temp);
});

test("T02: Browser.close 에 답이 없어도 정해진 시간 안에 프로세스와 프로필을 치운다", { skip: !findChrome() && "Chrome 이 없다", timeout: 90_000 }, async () => {
  const temp = createTempDir("dotskills-hub-ui-close-");
  const saved = process.env.DOTSKILLS_TEST_TMP;
  const { send } = WebSocket.prototype;
  const withheld = [];
  try {
    process.env.DOTSKILLS_TEST_TMP = temp;
    const page = await openBrowser("about:blank");
    assert.equal(fs.readdirSync(temp).length, 1, "이 시험의 프로필");
    WebSocket.prototype.send = function (data) { if (data.includes("Browser.close")) withheld.push(() => send.call(this, data)); else send.call(this, data); };
    const closed = page.close().then(() => "closed");
    // 답을 영영 주지 않으므로, 답을 기다리는 구현은 아무리 오래 두어도 끝나지 않는다.
    // 상한은 정리 단계의 몫을 더한 SLOW_CLOSE_MS 다. 평소의 닫기(8초)와 느린 정리는 chrome-support.test.mjs 가 지킨다.
    const first = await Promise.race([closed, sleep(SLOW_CLOSE_MS, "still waiting", { ref: false })]);
    if (first !== "closed") { withheld.forEach((release) => release()); await closed; }
    assert.deepEqual([first, withheld.length, fs.readdirSync(temp)], ["closed", 1, []]);
    assert.throws(() => process.kill(page.pid, 0), { code: "ESRCH" }, "Chrome 이 끝났다");
  } finally {
    WebSocket.prototype.send = send;
    if (saved === undefined) delete process.env.DOTSKILLS_TEST_TMP; else process.env.DOTSKILLS_TEST_TMP = saved;
    removeTempDir(temp);
  }
});

test("T02: 브라우저 정리가 실패해도 열린 스트림을 끊고 모의 서버를 닫는다", { timeout: 20_000 }, async (t) => {
  const { teardown } = await import("./support/hub-mock.mjs");
  const { server } = createHub();
  t.after(() => { server.closeAllConnections(); server.close(); });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const open = new Promise((done, fail) => http.get({ host: "127.0.0.1", port: server.address().port, path: "/api/events/stream?sinceSeq=0" }, done).on("error", fail));
  const stream = await open;
  const ended = new Promise((done) => stream.on("error", done).on("close", done).resume());
  await assert.rejects(teardown({ close: () => Promise.reject(new Error("close failed")) }, server), /close failed/);
  assert.equal(server.listening, false);
  await ended;
});

/* ---------- 화면에서 ---------- */

/** 맞는 요청의 응답을 붙잡아 두는 대역. 요청은 서버에 그대로 닿는다. */
const hold = (page, method, url) => page.evaluate((m, u) => {
  const real = window.fetch;
  window.__held = [];
  window.fetch = async (input, init) => {
    const response = await real(input, init);
    if ((init?.method ?? "GET") === m && input === u) await new Promise((done) => window.__held.push(done));
    return response;
  };
  window.__letGo = () => { window.fetch = real; window.__held.forEach((done) => done()); };
}, method, url);
const isHeld = (page) => until(() => page.evaluate(() => window.__held.length > 0), "붙잡은 응답");
const letGo = async (page) => { await page.evaluate(() => window.__letGo()); await sleep(300); };
const value = (page, selector) => page.evaluate((s) => document.querySelector(s)?.value, selector);
const text = (page, selector) => page.evaluate((s) => document.querySelector(s)?.textContent, selector);
const count = (page, selector) => page.evaluate((s) => document.querySelectorAll(s).length, selector);
const hash = (page) => page.evaluate(() => location.hash);
const change = (page, selector, next) => page.evaluate((s, v) => { const el = document.querySelector(s); el.value = v; el.dispatchEvent(new Event("change", { bubbles: true })); }, selector, next);
const posts = (hub, suffix) => hub.requests.filter((item) => item.method === "POST" && item.path.endsWith(suffix));
const settled = () => sleep(600); // 실시간 갱신의 대기(250ms)와 조회보다 길다

describe("Track 2B", { concurrency: 4, skip: !findChrome() && "Chrome 이 없다 (DOTSKILLS_CHROME 로 지정)" }, () => {
scenario("C01 탭 여럿이 실시간 연결 하나를 나눠 쓴다", async ({ hub, page, origin, visit }) => {
  await visit("#/board");
  for (let n = 0; n < 6; n++) await page.send("Runtime.evaluate", { expression: `(window.__tabs ??= []).push(window.open(${JSON.stringify(`${origin}#/board`)}))`, userGesture: true });
  const all = (selector, part) => until(() => page.evaluate((s, t) => window.__tabs.length === 6 && window.__tabs.every((tab) => [...tab.document.querySelectorAll(s)].some((el) => el.textContent.includes(t))), selector, part), `여섯 탭의 ${selector} "${part}"`);
  await all("#live", "Live");
  assert.equal(hub.streams.size, 1, "탭 일곱 개에 스트림 하나");
  await page.click("#new-issue");
  await page.see("dialog h2", "New issue");
  await page.key("Escape");
  hub.emit("agent.log", { issueId: "HUB-1", summary: "Seen in every tab" });
  await all(".feed-panel .event", "Seen in every tab");
  await page.see(".feed-panel .event", "Seen in every tab");

  // 스트림을 읽던 탭이 사라지면 다른 탭이 이어받는다.
  await page.send("Page.reload");
  await until(() => page.evaluate(() => !window.__tabs), "새로 고침");
  await page.see("#live", "Live");
  await until(() => hub.streams.size === 1, "이어받은 스트림");
  hub.emit("agent.log", { issueId: "HUB-1", summary: "After the handover" });
  await page.see(".feed-panel .event", "After the handover");
  assert.equal(hub.streams.size, 1);
}, { readOnly: true });

scenario("기획서 편집", async ({ t, hub, page, sent, visit, clean, expectedRefusals, spec }) => {
  const star = ".north-star-text";
  const elsewhere = (fields) => { Object.assign(spec, fields); hub.emit("spec.updated", { specId: spec.id }); };
  const shown = (kind, title) => until(() => page.evaluate((k, t) => [...document.querySelectorAll(`[data-kind="${k}"] .node *`)].some((el) => (el.value ?? el.textContent) === t), kind, title), `블록 "${title}"`);
  const patches = () => hub.requests.filter((item) => item.method === "PATCH").length;
  await page.see(".spec-item[aria-current]", spec.title);

  await t.test("D01: Load latest 는 쓰지 않고 최신본을 보여 준다", async () => {
    await page.fill(star, "My unsaved local note");
    elsewhere({ northStar: "New version from a collaborator" });
    await page.see(".stale-bar", "changed somewhere else");
    await page.see(".stale-bar", "not saved yet");
    await clean("변경 알림");
    await page.click(".stale-bar button", "Load latest");
    await until(async () => (await value(page, star)) === "New version from a collaborator", "최신본");
    await settled();
    assert.deepEqual([patches(), spec.northStar], [0, "New version from a collaborator"]);
  });

  await t.test("D01: 알림이 뜬 동안 칸을 떠나도 저장하지 않고, 고른 쪽만 남는다", async () => {
    await page.fill(star, "Mine on purpose");
    elsewhere({ northStar: "Theirs again" });
    await page.see(".stale-bar", "changed somewhere else");
    await page.evaluate(() => document.activeElement.blur());
    await settled();
    assert.deepEqual([patches(), await value(page, star)], [0, "Mine on purpose"]);
    await visit("#/board"); await visit(`#/specs/${spec.id}`);
    await page.see(".stale-bar", "not saved yet");
    assert.equal(await value(page, star), "Mine on purpose", "화면을 옮겨도 남는다");
    await page.click(".stale-bar button", "Save my text");
    await until(() => spec.northStar === "Mine on purpose", "내 글 저장");
    await until(() => page.evaluate(() => document.querySelector(".stale-bar").hidden), "알림 사라짐");
  });

  await t.test("D01: 내 글 저장이 실패하면 쓰던 글과 알림이 남고, 다시 누르면 저장된다", async () => {
    const address = `/api/specs/${spec.id}`;
    expectedRefusals.push(address);
    await page.fill(star, "Draft the hub refused");
    elsewhere({ northStar: "External text" });
    await page.see(".stale-bar", "changed somewhere else");
    hub.gate.refuse.push({ method: "PATCH", path: address });
    await page.click(".stale-bar button", "Save my text");
    await page.see(".toast", "The hub is busy");
    await settled();
    assert.deepEqual([await value(page, star), spec.northStar], ["Draft the hub refused", "External text"]);
    await page.see(".stale-bar", "not saved yet");
    await page.click(".stale-bar button", "Save my text");
    await until(() => spec.northStar === "Draft the hub refused", "다시 저장");
    await until(() => page.evaluate(() => document.querySelector(".stale-bar").hidden), "알림 사라짐");

    // 바깥 변경이 없을 때의 실패도 글을 지우지 않는다.
    hub.gate.refuse.push({ method: "PATCH", path: address });
    await page.fill(star, "Refused without a conflict");
    await page.evaluate(() => document.activeElement.blur());
    await page.see(".stale-bar", "not saved yet");
    await visit("#/board"); await visit(`#/specs/${spec.id}`);
    await page.see(".stale-bar", "not saved yet");
    assert.equal(await value(page, star), "Refused without a conflict", "화면을 옮겨도 남는다");
    await page.click(".stale-bar button", "Load latest");
    await until(async () => (await value(page, star)) === "Draft the hub refused", "최신본");
    hub.requests.length = 0;
  });

  await t.test("D01: 같은 칸의 저장은 누른 순서대로 닿아, 늦은 첫 저장이 나중 글을 덮지 않는다", async () => {
    // 다음 PATCH 하나가 서버에 닿는 것을 늦춘다.
    const delayNext = () => page.evaluate((url) => {
      const real = window.fetch;
      window.__release = undefined;
      window.fetch = async (input, init) => {
        if (init?.method === "PATCH" && input === url) { window.fetch = real; await new Promise((done) => { window.__release = done; }); }
        return real(input, init);
      };
    }, `/api/specs/${spec.id}`);
    const isDelayed = () => until(() => page.evaluate(() => Boolean(window.__release)), "늦춘 저장");
    const release = async () => { await page.evaluate(() => window.__release()); await settled(); };
    const type = async (words) => { await page.fill(star, words); await page.evaluate(() => document.activeElement.blur()); };
    const both = async () => [spec.northStar, await value(page, star), await page.evaluate(() => document.querySelector(".stale-bar").hidden)];

    await delayNext();
    await type("First save");
    await isDelayed();
    await type("Second save");
    await settled();
    await release();
    assert.deepEqual(await both(), ["Second save", "Second save", true]);

    await delayNext();
    await type("Third save");
    await isDelayed();
    await type("Second save"); // 저장 중에 앞의 글로 되돌린 것도 저장이다
    await release();
    assert.deepEqual(await both(), ["Second save", "Second save", true]);
    await type("Newest save");
    await settled();
    assert.deepEqual(hub.requests.filter((item) => item.method === "PATCH").map((item) => item.body.northStar), ["First save", "Second save", "Third save", "Second save", "Newest save"]);
    await page.send("Page.reload");
    await until(async () => (await value(page, star)) === "Newest save", "새로 고침 뒤");
    hub.requests.length = 0;
  });

  await t.test("D01: 먼저 보낸 저장의 실패가, 글이 같은 나중 저장을 취소한 것으로 보지 않는다", async () => {
    const address = `/api/specs/${spec.id}`;
    expectedRefusals.push(address);
    const original = spec.northStar;
    const type = async (words) => { await page.fill(star, words); await page.evaluate(() => document.activeElement.blur()); };
    const accepted = async (count) => { await until(() => patches() === count, `받은 저장 ${count}건`); await settled(); };
    // 첫 PATCH 는 붙잡아 두었다가 서버에 닿지 않은 채 503 으로 끝낸다.
    await page.evaluate((url) => {
      const real = window.fetch;
      window.__refuse = undefined;
      window.fetch = (input, init) => {
        if (init?.method !== "PATCH" || input !== url) return real(input, init);
        window.fetch = real;
        return new Promise((done) => { window.__refuse = () => done(new Response(JSON.stringify({ ok: false, error: { code: "busy", message: "busy" } }), { status: 503, headers: { "Content-Type": "application/json" } })); });
      };
    }, address);
    await type("AAA");
    await until(() => page.evaluate(() => Boolean(window.__refuse)), "붙잡은 첫 저장");
    await type("BBB");
    await type("AAA");
    await page.evaluate(() => window.__refuse());
    await accepted(2);
    assert.deepEqual([spec.northStar, await value(page, star)], ["AAA", "AAA"]);
    await type(original);
    await accepted(3);
    assert.deepEqual(hub.requests.filter((item) => item.method === "PATCH").map((item) => item.body.northStar), ["BBB", "AAA", original]);
    assert.deepEqual([spec.northStar, await value(page, star), await page.evaluate(() => document.querySelector(".stale-bar").hidden)], [original, original, true]);
    await page.send("Page.reload");
    await until(async () => (await value(page, star)) === original, "새로 고침 뒤");
    hub.requests.length = 0;
  });

  await t.test("D03: 사유 칸의 Enter 는 아무 결정도 내리지 않는다", async () => {
    await page.fill(".conflict-card input", "The original rule is important. Keep it.");
    await page.key("Enter");
    await sleep(200);
    assert.equal(posts(hub, "/resolve").length, 0);
    assert.equal(await value(page, ".conflict-card input"), "The original rule is important. Keep it.");
    await page.click(".conflict-card button", "Keep Existing");
    await until(() => page.evaluate(() => !document.querySelector(".conflict-card")), "충돌 해소");
    assert.equal(sent("POST", "/resolve").body.action, "keep-existing");
  });

  await t.test("D05: 늦은 조회와 관계없는 이벤트가 새 블록의 입력을 지우지 않는다", async () => {
    const title = '[data-kind="Requirement"] .add-slot input[name=title]';
    await hold(page, "GET", `/api/specs/${spec.id}`);
    hub.emit("issue.created", { issueId: "HUB-1" });
    await isHeld(page);
    await page.click('[data-kind="Requirement"] .add-node');
    await page.fill(title, "Queue local saves");
    await page.evaluate(() => document.querySelector(".add-slot button[type=submit]").focus());
    await letGo(page);
    assert.equal(await value(page, title), "Queue local saves", "늦은 조회 뒤");
    elsewhere({ title: "Renamed meanwhile" });
    await page.see(".stale-bar", "changed somewhere else");
    assert.equal(await value(page, title), "Queue local saves");
    await page.click(".stale-bar button", "Load latest");
    await until(async () => (await value(page, ".spec-title")) === "Renamed meanwhile", "최신본");
    assert.equal(await value(page, title), "Queue local saves", "다시 그려도 열린 폼은 남는다");
    await page.click(".add-slot button[type=submit]");
    await until(() => hub.db.nodes.some((node) => node.title === "Queue local saves"), "블록 저장");
    await until(async () => (await count(page, ".add-slot form")) === 0, "폼 닫힘");
    await shown("Requirement", "Queue local saves");
    await settled();
    await page.click('[data-kind="Requirement"] .add-node');
    await page.click(".add-slot button", "Cancel");
    assert.equal(await count(page, '[data-kind="Requirement"] .add-node'), 1, "취소하면 단추로 돌아온다");
  });

  await t.test("D06: 블록을 저장한 뒤 목록 조회만 실패해도 폼이 남아 두 번 만들지 않는다", async () => {
    expectedRefusals.push(`/api/specs/${spec.id}`);
    await page.click('[data-kind="Goal"] .add-node');
    await page.fill('[data-kind="Goal"] .add-slot input[name=title]', "Saved once");
    hub.gate.refuse.push({ method: "GET", path: `/api/specs/${spec.id}` });
    await page.click('[data-kind="Goal"] .add-slot button[type=submit]');
    await until(async () => (await count(page, ".add-slot form")) === 0, "폼 닫힘");
    assert.equal(hub.db.nodes.filter((node) => node.title === "Saved once").length, 1);
    await shown("Goal", "Saved once");
  });

  await t.test("D17: 칸에 포커스만 있어도 이력과 연결 이슈는 바로 갱신된다", async () => {
    await page.evaluate((s) => document.querySelector(s).focus(), star);
    const before = spec.version;
    hub.addIssue({ title: "Linked while focused", specId: spec.id });
    spec.version += 1;
    hub.addRevision(spec, "agent-a", "Only a note");
    hub.emit("spec.revised", { specId: spec.id });
    await page.see(".linked", "Linked while focused");
    await page.see(".history", `v${before + 1} history`);
    assert.deepEqual(await page.evaluate((s) => [document.activeElement === document.querySelector(s), document.querySelector(".stale-bar").hidden], star), [true, true]);
    await page.evaluate(() => document.activeElement.blur());
    await page.click(".history");
    await page.see(".revisions", "Only a note");
    await page.key("Escape");
  });

  await t.test("D18·D19: 비슷한 기획서 창은 한 번만 만들고, 실패를 창 안에서 알린다", async () => {
    await page.resize(390, 640);
    await page.evaluate(() => document.getElementById("new-spec").click());
    await page.fill('dialog [name="title"]', "Payment retries on mobile");
    await page.fill('dialog [name="northStar"]', "Retries work on a phone.");
    await page.click("dialog button[type=submit]");
    await page.see("dialog .similar");
    expectedRefusals.push("/api/specs/propose");
    hub.gate.refuse.push({ method: "POST", path: "/api/specs/propose" });
    await page.click("dialog button", "Force Create New");
    await page.see("dialog .form-error", "The hub is busy");
    await clean("창 안의 오류");
    await hold(page, "POST", "/api/specs/propose");
    await page.evaluate(() => { const button = [...document.querySelectorAll("dialog button")].find((el) => el.textContent === "Force Create New"); button.click(); button.click(); });
    await isHeld(page);
    await page.evaluate(() => [...document.querySelectorAll("dialog button")].find((el) => el.textContent === "Force Create New").click());
    await letGo(page);
    await until(async () => (await count(page, "dialog")) === 0, "창 닫힘");
    assert.equal(hub.db.specs.filter((row) => row.title === "Payment retries on mobile").length, 1);
    await page.resize(1440, 900);
  });
});

scenario("이슈 서랍과 보드", async ({ t, hub, page, sent, visit, clean, expectedRefusals }) => {
  const issue = (id) => hub.db.issues.find((row) => row.id === id);
  const open = async (id) => { await visit(`#/board/${id}`); await page.see(".issue-title", issue(id).title); };
  const shut = () => visit("#/board");

  await t.test("D02: 고친 칸만 보내고, 같은 칸이 바뀌었으면 먼저 알린다", async () => {
    await open("HUB-3");
    const save = () => page.click("dialog button[type=submit]");
    await page.click(".issue-actions button", "Edit boundaries");
    await page.fill('dialog [name="fails"]', "one new comment");
    issue("HUB-3").owns = ["src/collaborator.rs"];
    hub.emit("issue.updated", { issueId: "HUB-3" });
    await page.see(".bounds", "src/collaborator.rs");
    await save();
    await until(async () => (await count(page, "dialog")) === 0, "저장");
    const { briefHash, ...fields } = sent("PATCH", "/HUB-3").body;
    assert.deepEqual([fields, typeof briefHash], [{ fails: ["one new comment"] }, "string"]);
    assert.deepEqual(issue("HUB-3").owns, ["src/collaborator.rs"]);

    await page.see(".bounds", "one new comment");
    await page.click(".issue-actions button", "Edit boundaries");
    await page.fill('dialog [name="owns"]', "src/mine.rs");
    issue("HUB-3").owns = ["src/theirs.rs"];
    expectedRefusals.push("/api/issues/HUB-3"); // 화면이 모르던 변경이라 서버가 409 로 막는다
    await save();
    await page.see("dialog .form-error", "Owns: src/theirs.rs");
    assert.deepEqual([issue("HUB-3").owns, await value(page, 'dialog [name="owns"]')], [["src/theirs.rs"], "src/mine.rs"]);
    await clean("경계 충돌");
    await save();
    await until(() => issue("HUB-3").owns[0] === "src/mine.rs", "다시 저장하면 바꾼다");
    await until(async () => (await count(page, "dialog")) === 0, "창 닫힘");
  });

  await t.test("D04: 단계를 고르면 판정이 따라가고, 어긋난 조합은 보내지 않는다", async () => {
    await page.click('[data-form="stamp"] summary');
    const [stage, verdict] = ["stage", "verdict"].map((name) => `[data-form="stamp"] [name="${name}"]`);
    await change(page, stage, "R2Fail");
    assert.equal(await value(page, verdict), "fail");
    for (const [field, text_] of Object.entries({ commitSha: "9a8b7c6d5e4f", reviewerModel: "reviewer-x", testCmd: "cargo test", testSummary: "1 failed" })) await page.fill(`[data-form="stamp"] [name="${field}"]`, text_);
    await change(page, verdict, "pass");
    await page.click('[data-form="stamp"] button[type=submit]');
    await page.see('[data-form="stamp"] .form-error', "R2Fail does not go with the verdict");
    assert.equal(posts(hub, "/stamps").length, 0);
    await change(page, verdict, "fail");
    await page.click('[data-form="stamp"] button[type=submit]');
    await shut();
    await page.see('.card[data-issue="HUB-3"] .stamp[data-verdict="fail"]', "R2 fail");
    hub.db.stamps.push({ id: "STP-old", issueId: "HUB-4", stage: "R2Fail", verdict: "pass", commitSha: "a", reviewerModel: "x", testCmd: "t", testSummary: "s", createdAt: hub.now() });
    hub.emit("stamp.recorded", { issueId: "HUB-4" });
    await page.see('.card[data-issue="HUB-4"] .stamp[data-verdict="fail"]', "R2 fail");
  });

  await t.test("D09: 증거 안내는 막힌 이동에 맞는 단계를 골라, 그대로 기록하면 옮겨진다", async () => {
    for (const [from, status, stage] of [["R1Review", "R2Pass", "R2Pass"], ["R2Pass", "Done", "DoneProof"]]) {
      const ready = hub.addIssue({ title: `Needs ${stage}`, goal: "g", status: from });
      expectedRefusals.push(`/api/issues/${ready.id}`);
      await open(ready.id);
      const name = status === "Done" ? "Done" : "R2 pass";
      await page.click(".transitions button", name);
      await page.click("#drawer .banner button", `Record the stamp for ${name}`);
      assert.deepEqual([await value(page, '[data-form="stamp"] [name="stage"]'), await value(page, '[data-form="stamp"] [name="verdict"]')], [stage, "pass"]);
      for (const [field, words] of Object.entries({ commitSha: "9a8b7c6d5e4f", reviewerModel: "reviewer-x", testCmd: "cargo test", testSummary: "ok" })) await page.fill(`[data-form="stamp"] [name="${field}"]`, words);
      await page.click('[data-form="stamp"] button[type=submit]');
      await until(() => hub.db.stamps.some((row) => row.issueId === ready.id && row.stage === stage), stage);
      await settled();
      await page.click(".transitions button", name);
      await until(() => issue(ready.id).status === status, status);
      await settled();
    }
    await shut();
  });

  await t.test("D07: 대체된 제약은 현행 규칙에서 빠지고 이력으로 남는다", async () => {
    hub.addNode({ issueId: "HUB-4", kind: "Constraint", title: "Network calls", body: "Never allow network calls.", immutable: true, superseded: true, supersededBy: "SPEC-1" });
    await open("HUB-4");
    const section = await page.evaluate(() => { const block = [...document.querySelectorAll("#drawer .block")].find((el) => el.querySelector("h3").textContent.startsWith("Constraints")); return [block.querySelector("h3 .count").textContent, block.querySelector("details").open, block.querySelector("details .superseded").textContent]; });
    assert.deepEqual(section, ["0", false, "Superseded by SPEC-1"]);
    await shut();
  });

  await t.test("D08: 충돌 경고는 막고 있는 점유가 풀릴 때만 사라지고, 요청한 경로를 강조한다", async () => {
    await shut();
    const claim = (id, body, method = "POST") => page.evaluate(async (i, b, m) => {
      const token = document.querySelector('meta[name="dotskills-token"]').content;
      return (await fetch(`/api/issues/${i}/claims`, { method: m, headers: { "Content-Type": "application/json", "X-Dotskills-Token": token }, body: JSON.stringify(b) })).status;
    }, id, body, method);
    const badge = '.card[data-issue="HUB-4"] .badge.conflict';
    expectedRefusals.push("/HUB-4/claims");
    assert.equal(await claim("HUB-1", { agent: "agent-d", patterns: ["docs/other.md"] }), 200);
    assert.equal(await claim("HUB-4", { agent: "agent-e", patterns: ["src/checkout/*.rs"] }), 409);
    await page.see(badge, "File conflict");
    assert.equal(await text(page, '.card[data-issue="HUB-4"] .chip[data-conflict]'), "src/checkout/*.rs");
    await claim("HUB-4", { agent: "agent-e", patterns: ["docs/readme.md"], mode: "read" });
    await settled();
    await page.see(badge);
    await claim("HUB-1", { agent: "agent-d" }, "DELETE");
    await settled();
    await page.see(badge);
    await claim("HUB-1", { agent: "agent-a" }, "DELETE");
    await until(async () => (await count(page, badge)) === 0, "막던 점유가 풀림");
    await claim("HUB-1", { agent: "agent-a", patterns: ["src/checkout/resume.rs"] });
    await settled();
    assert.equal(await count(page, badge), 0, "나중에 다시 잡은 점유는 옛 충돌을 되살리지 않는다");
  });

  await t.test("D20: 카드에 보이는 점유 파일과 에이전트로 찾는다", async () => {
    hub.db.claims.push({ id: "CLM-blue", issueId: "HUB-6", agent: "worker-blue", pattern: "lib/logs.rs", mode: "own", active: true, claimedAt: hub.now(), releasedAt: null });
    hub.emit("claim.acquired", { issueId: "HUB-6" });
    await page.see('.card[data-issue="HUB-6"] .chip', "lib/logs.rs");
    for (const words of ["worker-blue", "lib/logs.rs"]) {
      await page.fill(".board-bar input", words);
      assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll(".card")].map((el) => el.dataset.issue)), ["HUB-6"], words);
    }
    await page.evaluate(() => { const el = document.querySelector(".board-bar input"); el.value = ""; el.dispatchEvent(new Event("input")); });
  });

  await t.test("D10: 늦은 응답은 다른 화면이나 다른 이슈에 나타나지 않는다", async () => {
    await hold(page, "GET", "/api/issues/HUB-1");
    await visit("#/board/HUB-1");
    await isHeld(page);
    await visit("#/artifacts");
    await letGo(page);
    assert.deepEqual([await hash(page), await page.evaluate(() => document.getElementById("drawer").hidden)], ["#/artifacts", true]);

    await open("HUB-4");
    expectedRefusals.push("/api/issues/HUB-4");
    await hold(page, "PATCH", "/api/issues/HUB-4");
    await page.click(".transitions button", "Done");
    await isHeld(page);
    await open("HUB-1");
    await letGo(page);
    assert.equal(await page.evaluate(() => document.querySelector("#drawer .banner[role=alert]").hidden), true);
    await page.see(".toast", "HUB-4: This move is not allowed");
    await shut();
  });

  await t.test("D14: 로그 하나가 열의 위치와 돌아갈 단추를 바꾸지 않는다", async () => {
    await shut();
    for (let n = 0; n < 16; n++) hub.addIssue({ title: `Backlog item ${n}`, goal: "g" });
    hub.emit("issue.created", {});
    await page.see(".card", "Backlog item 15");
    const list = '.column[data-status="Todo"] .cards';
    await page.evaluate((s) => { const el = document.querySelector(s); el.scrollTop = 600; window.__card = el.firstElementChild; }, list);
    hub.emit("agent.log", { issueId: "HUB-6", summary: "Just a log" });
    await page.see(".feed-panel .event", "Just a log");
    await settled();
    assert.deepEqual(await page.evaluate((s) => [document.querySelector(s).scrollTop, window.__card.isConnected], list), [600, true]);
    issue("HUB-6").title = "Measure resume time twice";
    hub.emit("issue.updated", { issueId: "HUB-6" });
    await page.see(".card", "Measure resume time twice");
    assert.equal(await page.evaluate((s) => document.querySelector(s).scrollTop, list), 600, "다시 그려도 위치가 남는다");

    await open("HUB-1");
    await page.click(".issue-actions button", "Compile Brief");
    await page.see("dialog .brief-text");
    issue("HUB-1").goal = "Checkout continues exactly where it stopped.";
    hub.emit("issue.updated", { issueId: "HUB-1", summary: "While the brief is open" });
    await until(async () => (await text(page, ".issue-goal")).includes("exactly"), "서랍 갱신");
    await page.key("Escape");
    await until(async () => (await count(page, "dialog")) === 0, "창 닫힘");
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "Compile Brief");
  });

  await t.test("D16: 예산 0 은 미상과 다르게, 작은 비율은 0% 가 아니게 적는다", async () => {
    hub.db.briefBudget = { budgetMode: "dynamic", budgetTokens: 0, contextWindow: 1, budgetRatio: 0.00001234, truncated: true, droppedSections: ["events"] };
    await open("HUB-1");
    await page.click(".issue-actions button", "Compile Brief");
    await page.see("dialog .brief-meta", "318 of 0 tokens");
    for (const part of ["Budget: 0.00123% of a 1-token", "comes to 0 tokens", "Over budget"]) await page.see("dialog .brief-budget", part);
    assert.equal(await count(page, "dialog meter"), 0);
    await clean("예산 0");
    await page.key("Escape");
    await shut();
  });
});

scenario("실시간 갱신이 밀리거나 끊길 때", async ({ t, hub, page, visit, sent, expectedRefusals }) => {
  const titled = (id) => `.card[data-issue="${id}"] .card-title`;
  await visit("#/board");
  await page.see(".card", "Make checkout resumable");

  await t.test("C05: 이벤트가 쉬지 않고 와도 화면이 따라간다", async () => {
    let behind = 0;
    for (let n = 1; n <= 30; n++) {
      hub.db.issues[0].title = `Update ${n}`;
      hub.emit("issue.updated", { issueId: "HUB-1" });
      await sleep(80);
      const shown = Number(/\d+/.exec(await text(page, titled("HUB-1")))?.[0] ?? 0);
      behind = Math.max(behind, n - shown);
    }
    assert.ok(behind < 15, `가장 많이 밀린 이벤트 수 ${behind}`);
  });

  await t.test("C05: 조회가 한 번 실패하면 표시하고, 다음 이벤트 없이 다시 읽는다", async () => {
    await settled();
    expectedRefusals.push("/api/issues");
    await page.evaluate(() => { window.__states = []; new MutationObserver(() => window.__states.push(document.getElementById("live").textContent)).observe(document.getElementById("live"), { childList: true }); });
    hub.gate.refuse.push({ method: "GET", path: "/api/issues" });
    hub.db.issues[0].title = "Read on the second try";
    hub.emit("issue.updated", { issueId: "HUB-1" });
    await page.see(titled("HUB-1"), "Read on the second try");
    await until(async () => (await page.evaluate(() => window.__states)).at(-1) === "Live", "다시 Live");
    assert.deepEqual(await page.evaluate(() => window.__states), ["Catching up", "Live"]);
  });

  await t.test("C03: 누락 구간 조회가 실패해도 건너뛰지 않는다", async () => {
    expectedRefusals.push("/api/events");
    hub.gate.refuse.push({ method: "GET", path: "/api/events" });
    hub.emit("ci.step", { issueId: "HUB-1", summary: "Important missing row" });
    hub.emit("agent.log", { issueId: "HUB-1", summary: "next one" });
    hub.emit("agent.log", { issueId: "HUB-1", summary: "after recovery" });
    await page.see(".feed-panel .event", "Important missing row");
    const order = await page.evaluate(() => [...document.querySelectorAll(".feed-panel .event p")].slice(0, 3).map((el) => el.textContent));
    assert.deepEqual(order, ["after recovery", "next one", "Important missing row"]);
  });

  await t.test("D06: 이슈를 저장한 뒤 목록 조회만 실패하면 창을 닫고 번호를 알린다", async () => {
    await page.click("#new-issue");
    await page.fill('dialog [name="title"]', "Ship once");
    await page.fill('dialog [name="goal"]', "g");
    hub.gate.refuse.push({ method: "GET", path: "/api/issues" });
    await page.click("dialog button[type=submit]");
    const made = await until(() => hub.db.issues.find((row) => row.title === "Ship once"), "이슈 저장");
    await page.see(".toast", `${made.id} created`);
    await until(async () => (await count(page, "dialog")) === 0, "창 닫힘");
    await page.see(".issue-title", "Ship once");
    await page.see(".card", "Ship once");
    assert.equal(hub.db.issues.filter((row) => row.title === "Ship once").length, 1);
    await visit("#/board");
  });

  await t.test("C04: 서버가 다시 시작돼 토큰이 바뀌어도 쓰던 글이 한 번만 저장된다", async () => {
    hub.gate.token = "b".repeat(64);
    expectedRefusals.push("/api/issues");
    await page.click("#new-issue");
    await page.fill('dialog [name="title"]', "Typed before the restart");
    await page.fill('dialog [name="goal"]', "g");
    await page.click("dialog button[type=submit]");
    await page.see(".issue-title", "Typed before the restart");
    assert.equal(hub.db.issues.filter((row) => row.title === "Typed before the restart").length, 1);
    assert.equal(sent("POST", "/api/issues").token, hub.gate.token);
    await until(async () => (await count(page, "dialog")) === 0, "창 닫힘"); // 닫힌 창도 close 이벤트가 올 때까지 DOM 에 남는다
    await visit("#/board");
  });

  await t.test("C04: 다른 데이터베이스의 서버면 보내지 않고, 쓰던 글을 남긴 채 알린다", async () => {
    hub.gate.token = "c".repeat(64);
    hub.gate.dbPath = "another.db";
    expectedRefusals.push("/api/issues");
    await page.click("#new-issue");
    await page.fill('dialog [name="title"]', "Belongs to the first database");
    await page.fill('dialog [name="goal"]', "g");
    await page.click("dialog button[type=submit]");
    await page.see("dialog .form-error", "This page is out of date");
    assert.equal(await value(page, 'dialog [name="title"]'), "Belongs to the first database");
    assert.equal(hub.db.issues.some((row) => row.title === "Belongs to the first database"), false);
  });
});

scenario("산출물", async ({ t, hub, page, clean, visit, expectedRefusals }) => {
  const report = hub.addArtifact({ title: "Large numbers", mimeType: "application/json", content: Buffer.from('{"accountId":9007199254740993}') });
  await t.test("B06: 실패한 미리보기는 단추로도, 같은 항목을 눌러도 다시 연다", async () => {
    expectedRefusals.push("/raw");
    hub.gate.refuse.push(...[1, 2].map(() => ({ method: "GET", path: report.rawUrl })));
    await visit(`#/artifacts/${report.id}`);
    await page.see(".preview-body", "could not be loaded");
    await page.click(".preview-body button", "Try again");
    await until(() => hub.gate.refuse.length === 0, "두 번째 실패");
    await page.see(".preview-body", "could not be loaded");
    await page.click(".tile", "Large numbers");
    await page.see(".preview-body pre", '"accountId": 9007199254740993');
  });

  await t.test("B07: 실시간으로 생긴 기획서와 이슈가 필터에 나온다", async () => {
    await change(page, ".gallery-selects select", "HUB-1");
    hub.addIssue({ title: "Second owner", goal: "g" });
    hub.addSpec({ title: "New plan", northStar: "n" });
    hub.emit("issue.created", {}); hub.emit("spec.created", {});
    const options = () => page.evaluate(() => [...document.querySelectorAll(".gallery-selects option")].map((el) => el.textContent));
    await until(async () => { const names = await options(); return names.some((name) => name.endsWith("Second owner")) && names.includes("New plan"); }, "필터 선택지");
    assert.equal(await value(page, ".gallery-selects select"), "HUB-1", "고른 값은 남는다");
    await change(page, ".gallery-selects select", "");
  });

  await t.test("B03: 너무 큰 파일은 읽거나 보내기 전에 크기와 한도를 알린다", async () => {
    await page.click(".gallery-bar button", "Upload");
    await page.see("dialog .hint", "Up to 15.0 MB");
    const dir = createTempDir("dotskills-hub-ui-big-");
    const file = path.join(dir, "a.txt");
    fs.writeFileSync(file, Buffer.alloc(15 * 1024 * 1024));
    const { result } = await page.send("Runtime.evaluate", { expression: 'document.querySelector("dialog input[type=file]")' });
    await page.send("DOM.setFileInputFiles", { files: [file], objectId: result.objectId });
    await page.click("dialog button[type=submit]");
    await page.see("dialog .form-error", "15,728,640 bytes");
    assert.equal(posts(hub, "/artifacts").length, 0);
    await clean("큰 파일");
    await page.key("Escape");
    removeTempDir(dir);
  });
}, { readOnly: true });

scenario("주소, 키보드, 좁은 화면", async ({ t, hub, page, clean, visit, expectedRefusals }) => {
  await t.test("D11: 없던 ID 가 생기면 같은 주소의 화면이 살아난다", async () => {
    expectedRefusals.push("/api/specs/SPEC-77", "/api/issues/HUB-8", "/api/conflicts");
    await visit("#/specs/SPEC-77");
    await page.see(".editor .empty", "could not be loaded");
    hub.addSpec({ id: "SPEC-77", title: "Now published", northStar: "n" });
    hub.emit("spec.created", { specId: "SPEC-77" });
    await until(async () => (await value(page, ".spec-title")) === "Now published", "기획서");

    await visit("#/board/HUB-8");
    await page.see("#drawer .empty", "could not be loaded");
    hub.addIssue({ title: "Now visible", goal: "g" });
    await page.click("#drawer button", "Try again");
    await page.see(".issue-title", "Now visible");
    await visit("#/board/HUB-9");
    expectedRefusals.push("/api/issues/HUB-9");
    await page.see("#drawer .empty", "could not be loaded");
    hub.addIssue({ title: "Visible by itself", goal: "g" });
    hub.emit("issue.created", { issueId: "HUB-9" });
    await page.see(".issue-title", "Visible by itself");

    await visit("#/artifacts/ART-900");
    await page.see(".preview .empty", "does not exist");
    hub.addArtifact({ id: "ART-900", title: "Late report", mimeType: "text/plain", content: Buffer.from("here now") });
    hub.emit("artifact.added", {});
    await page.see(".preview-body pre", "here now");
  });

  await t.test("D12: Skip to content 는 주소를 바꾸지 않고 본문으로 간다", async () => {
    for (const view of ["#/board", "#/artifacts"]) {
      await visit(view);
      await page.evaluate(() => document.querySelector(".skip-link").focus());
      await page.key("Enter");
      assert.deepEqual(await page.evaluate(() => [location.hash, document.activeElement.id]), [view, "main"]);
    }
  });

  await t.test("D13: 전체 화면 서랍에서는 포커스가 서랍 안에서 돈다", async () => {
    await visit("#/board");
    await page.resize(390, 844);
    await page.see('.card[data-issue="HUB-1"]');
    await page.evaluate(() => { const card = document.querySelector('.card[data-issue="HUB-1"]'); card.focus(); card.click(); });
    await page.see(".issue-title");
    const inside = () => page.evaluate(() => document.getElementById("drawer").contains(document.activeElement));
    await page.evaluate(() => document.querySelector('[aria-label="Close panel"]').focus());
    await page.key("Tab", { shift: true });
    assert.equal(await inside(), true);
    await page.key("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "Close panel", "끝에서 처음으로 돈다");
    assert.equal(await page.evaluate(() => document.querySelector("main").inert), true);
    await page.resize(1440, 900);
    await until(() => page.evaluate(() => !document.querySelector("main").inert), "넓어지면 풀림");
    await page.resize(390, 844);
    await page.key("Escape");
    assert.deepEqual(await page.evaluate(() => [document.querySelector("main").inert, document.activeElement.dataset.issue]), [false, "HUB-1"]);
  });

  await t.test("D15: 320px 와 360px 에서 가로로 넘치지 않는다", async () => {
    const mockup = hub.db.artifacts.find((artifact) => artifact.mimeType === "text/html");
    hub.db.issues[0].goal = `See ${"very/long/path/without/a/break".repeat(6)}.rs`;
    for (const [width, height] of [[320, 640], [360, 800], [390, 844]]) {
      await page.resize(width, height);
      for (const [address, selector] of [[`#/artifacts/${mockup.id}`, ".preview-head .segmented"], ["#/board/HUB-1", ".issue-goal"], ["#/board", ".card"], ["#/specs/SPEC-1", ".editor-bar"]]) {
        await visit(address);
        await page.see(selector);
        await sleep(200);
        await clean(`${address} ${width}px`);
        assert.equal(await page.evaluate(() => { const body = document.querySelector(".drawer-body"); return !body || body.scrollWidth <= body.clientWidth; }), true, `서랍 ${width}px`);
        await page.shot(`narrow-${width}-${selector.replace(/\W+/g, "")}.png`);
      }
    }
    await page.resize(1440, 900);
  });

  await t.test("D21: 한 글자 단축키를 끌 수 있고 선택을 기억한다", async () => {
    await visit("#/board");
    await page.click("#help");
    await clean("단축키 도움말");
    await page.shot("shortcuts.png");
    await page.click("dialog .toggle input");
    await page.key("Escape");
    await until(async () => (await count(page, "dialog")) === 0, "도움말 닫힘");
    await page.evaluate(() => document.activeElement.blur());
    for (const name of ["1", "n", "s", "?"]) await page.key(name);
    await sleep(300);
    assert.deepEqual([await hash(page), await count(page, "dialog")], ["#/board", 0]);
    await page.send("Page.reload");
    await page.see(".card", "Persist the cart");
    await page.key("1");
    assert.equal(await hash(page), "#/board");
    await page.click("#help");
    assert.equal(await page.evaluate(() => document.querySelector("dialog .toggle input").checked), false);
    await page.click("dialog .toggle input");
    await page.key("Escape");
    await until(async () => (await count(page, "dialog")) === 0, "도움말 닫힘");
    await page.key("1");
    assert.equal(await hash(page), "#/specs");
  });
}, { readOnly: true });
});
