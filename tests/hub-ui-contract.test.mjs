// node --test tests/hub-ui-contract.test.mjs
// 화면이 서버의 쓰기 계약을 지키는지 본다: 기획서 baseVersion, 이슈 briefHash, 산출물 상한, 만들기 요청의 Idempotency-Key.
// 모의 서버는 support/hub-mock.mjs, 실제 서버와의 확인은 hub-live.test.mjs 에 있다.
import test, { describe } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { fileLimit } from "../engine/src/hub/ui/artifacts.js";
import { findChrome, until } from "./support/chrome.mjs";
import { scenario } from "./support/hub-mock.mjs";

const value = (page, selector) => page.evaluate((s) => document.querySelector(s)?.value, selector);
const count = (page, selector) => page.evaluate((s) => document.querySelectorAll(s).length, selector);
const blur = (page) => page.evaluate(() => document.activeElement.blur());
const settled = () => sleep(600); // 실시간 갱신의 대기(250ms)와 조회보다 길다
const sentTo = (hub, method, path) => hub.requests.filter((item) => item.method === method && item.path === path);

/** 다음 쓰기 하나를 서버에 닿기 전에 붙잡는다. 그 사이의 바깥 변경은 화면이 아직 모르는 변경이다. */
const delayNext = (page, method, url) => page.evaluate((m, u) => {
  const real = window.fetch;
  window.__release = undefined;
  window.fetch = async (input, init) => {
    if (init?.method === m && input === u) { window.fetch = real; await new Promise((done) => { window.__release = done; }); }
    return real(input, init);
  };
}, method, url);
const release = async (page) => { await until(() => page.evaluate(() => Boolean(window.__release)), "붙잡은 쓰기"); await page.evaluate(() => window.__release()); };
/** 다음 쓰기 하나는 서버가 바로 처리하지만 답은 `release` 할 때까지 오지 않는다. */
const holdAnswer = (page, method, url) => page.evaluate((m, u) => {
  const real = window.fetch;
  window.__release = undefined;
  window.fetch = async (input, init) => {
    const response = await real(input, init);
    if (init?.method === m && input === u) { window.fetch = real; await new Promise((done) => { window.__release = done; }); }
    return response;
  };
}, method, url);
/** 다음 쓰기 하나는 서버가 처리하지만 답이 오는 길에 끊긴다. */
const loseAnswer = (page, method, url) => page.evaluate((m, u) => {
  const real = window.fetch;
  window.fetch = async (input, init) => {
    const response = await real(input, init);
    if (init?.method !== m || input !== u) return response;
    window.fetch = real;
    throw new TypeError("connection lost");
  };
}, method, url);

test("B03: 서버가 알린 상한으로 계산하고, 없으면 20 MiB 로 계산한다", () => {
  const fields = { title: "a.txt" };
  const around = Buffer.byteLength(JSON.stringify({ ...fields, contentBase64: "" }));
  assert.equal(fileLimit(fields, 4096), Math.floor((4096 - around) / 4) * 3);
  assert.equal(fileLimit(fields), Math.floor((20971520 - around) / 4) * 3);
});

describe("서버 계약", { concurrency: 4, skip: !findChrome() && "Chrome 이 없다 (DOTSKILLS_CHROME 로 지정)" }, () => {
scenario("D01: 기획서와 블록은 읽은 판을 밝혀 저장한다", async ({ t, hub, page, expectedRefusals, spec }) => {
  const star = ".north-star-text";
  const address = `/api/specs/${spec.id}`;
  const node = hub.db.nodes.find((row) => row.title.startsWith("Persist the cart"));
  const nodeTitle = `[data-key="${node.id}:title"]`;
  /** 명령줄의 편집처럼 새 판을 남긴다. */
  const elsewhere = (fields) => { Object.assign(spec, fields, { version: spec.version + 1 }); hub.addRevision(spec, "agent-a", "elsewhere"); hub.emit("spec.updated", { specId: spec.id }); };
  const barHidden = () => page.evaluate(() => document.querySelector(".stale-bar").hidden);
  await page.see(".spec-item[aria-current]", spec.title);

  await t.test("이어서 저장해도 자기 저장을 남의 변경으로 보지 않는다", async () => {
    const first = spec.version;
    await delayNext(page, "PATCH", address);
    await page.fill(star, "First of three");
    await page.fill(".spec-title", "Second of three");
    await page.fill(nodeTitle, "Third of three");
    await blur(page);
    await release(page);
    await until(() => node.title === "Third of three", "세 번째 저장");
    await settled();
    assert.deepEqual(hub.requests.map(({ path, body }) => [path, body.baseVersion]), [[address, first], [address, first + 1], [`/api/nodes/${node.id}`, first + 2]]);
    assert.deepEqual([spec.northStar, spec.title, spec.version, await barHidden()], ["First of three", "Second of three", first + 3, true]);
  });

  await t.test("기획서: 그 사이 새 판이 생겼으면 덮지 않고, 쓰던 글을 남기고 알린다", async () => {
    expectedRefusals.push(address);
    await delayNext(page, "PATCH", address);
    await page.fill(star, "My draft");
    await blur(page);
    elsewhere({ northStar: "Their text" });
    await release(page);
    await page.see(".toast", "changed somewhere else");
    // 가려진 글자도 textContent 에는 들어 있으므로 보이는 문장 하나씩 본다.
    await page.see(".stale-bar span", "changed somewhere else");
    await page.see(".stale-bar span", "not saved yet");
    assert.deepEqual([spec.northStar, await value(page, star)], ["Their text", "My draft"]);
    await page.click(".stale-bar button", "Save my text");
    await until(() => spec.northStar === "My draft", "알림을 보고 고른 저장");
    await until(barHidden, "알림 사라짐");
  });

  await t.test("블록: 그 사이 새 판이 생겼으면 덮지 않고, 쓰던 글을 남기고 알린다", async () => {
    const path = `/api/nodes/${node.id}`;
    expectedRefusals.push(path);
    await settled();
    await delayNext(page, "PATCH", path);
    await page.fill(nodeTitle, "My block");
    await blur(page);
    node.title = "Their block";
    elsewhere({});
    await release(page);
    await page.see(".stale-bar span", "changed somewhere else");
    assert.deepEqual([node.title, await value(page, nodeTitle)], ["Their block", "My block"]);
    await page.click(".stale-bar button", "Load latest");
    await until(async () => (await value(page, nodeTitle)) === "Their block", "최신본");
    await page.fill(nodeTitle, "After reading theirs");
    await blur(page);
    await until(() => node.title === "After reading theirs", "최신본을 보고 한 저장");
  });

  await t.test("알림이 떠 있는 동안의 체크와 상태 변경은 거절되고, 화면은 서버의 값으로 돌아온다", async () => {
    const check = hub.db.nodes.find((row) => row.title.startsWith("The cart is unchanged"));
    expectedRefusals.push(`/api/nodes/${check.id}`);
    await settled();
    await page.fill(star, "Still typing");
    elsewhere({ northStar: "Newer again" });
    await page.see(".stale-bar span", "changed somewhere else");
    await page.click(`[data-key="${check.id}:check"]`);
    await until(() => sentTo(hub, "PATCH", `/api/nodes/${check.id}`).length === 1, "체크 요청");
    await settled();
    assert.deepEqual([check.checked, await page.evaluate((s) => document.querySelector(s).checked, `[data-key="${check.id}:check"]`), await value(page, star)], [false, false, "Still typing"]);
    await page.click(".stale-bar button", "Load latest");
    await until(async () => (await value(page, star)) === "Newer again", "최신본");
  });
});

for (const outside of [false, true]) scenario(`D01: 첫 저장의 답이 늦어도 다음 저장은 읽은 판을 밝힌다 (${outside ? "그 사이 바깥 변경이 있다" : "바깥 변경이 없다"})`, async ({ hub, page, expectedRefusals, spec }) => {
  const address = `/api/specs/${spec.id}`;
  const first = spec.version;
  const original = spec.title;
  expectedRefusals.push(address);
  await page.see(".spec-item[aria-current]", original);
  await holdAnswer(page, "PATCH", address);
  await page.fill(".north-star-text", "First self save");
  await page.fill(".spec-title", "Second self save");
  await page.see(".stale-bar span", "changed somewhere else"); // 답이 오기 전에 실시간 조회가 자기 저장을 먼저 가져왔다
  await page.click(".stale-bar button", "Save my text");
  if (outside) { spec.title = "External change"; spec.version += 1; }
  await release(page);
  await until(() => sentTo(hub, "PATCH", address).length === 2, "두 번째 저장");
  await settled();
  assert.deepEqual(sentTo(hub, "PATCH", address).map(({ body }) => body.baseVersion), [first, first + 1]);
  assert.deepEqual([spec.title, await value(page, ".spec-title")], [outside ? "External change" : "Second self save", "Second self save"]);
  assert.equal(await page.evaluate(() => document.querySelector(".stale-bar").hidden), !outside);
});

scenario("D02: 이슈는 읽은 브리프를 밝혀 고친다", async ({ t, hub, page, sent, visit, expectedRefusals }) => {
  const issue = hub.db.issues.find((row) => row.id === "HUB-3");
  const address = "/api/issues/HUB-3";
  const briefOf = () => page.evaluate(async (url) => (await (await fetch(url)).json()).data.briefHash, address);
  const save = () => page.click("dialog button[type=submit]");
  expectedRefusals.push(address);
  await visit("#/board/HUB-3");
  await page.see(".issue-title", issue.title);

  await t.test("경계 저장은 서랍이 보여 준 briefHash 를 보낸다", async () => {
    const before = await briefOf();
    await page.click(".issue-actions button", "Edit boundaries");
    await page.fill('dialog [name="fails"]', "a timeout");
    await save();
    await until(async () => (await count(page, "dialog")) === 0, "저장");
    assert.deepEqual(sent("PATCH", "/HUB-3").body, { fails: ["a timeout"], briefHash: before });
    await page.see(".bounds", "a timeout");
    assert.notEqual(await briefOf(), before, "저장한 뒤에는 새 브리프다");
  });

  await t.test("같은 칸이 바뀌었으면 초안을 남기고 지금 값을 알린다. 다시 저장하면 바꾼다", async () => {
    await page.click(".issue-actions button", "Edit boundaries");
    await page.fill('dialog [name="owns"]', "src/mine.rs");
    issue.owns = ["src/theirs.rs"];
    await save();
    await page.see("dialog .form-error", "Owns: src/theirs.rs");
    assert.deepEqual([issue.owns, await value(page, 'dialog [name="owns"]')], [["src/theirs.rs"], "src/mine.rs"]);
    await save();
    await until(() => issue.owns[0] === "src/mine.rs", "다시 저장");
    await until(async () => (await count(page, "dialog")) === 0, "창 닫힘");
  });

  await t.test("다른 칸이 바뀌었어도 초안을 남기고 알린다. 다시 저장하면 그 칸은 그대로 둔다", async () => {
    await settled();
    await page.click(".issue-actions button", "Edit boundaries");
    await page.fill('dialog [name="fails"]', "my new failure");
    issue.goal = "A goal the person has not seen";
    issue.reads = ["src/unseen.rs"];
    await save();
    await page.see("dialog .form-error", "out of date");
    assert.deepEqual([issue.fails, await value(page, 'dialog [name="fails"]')], [["a timeout"], "my new failure"]);
    await save();
    await until(async () => (await count(page, "dialog")) === 0, "다시 저장");
    assert.deepEqual([issue.fails, issue.reads], [["my new failure"], ["src/unseen.rs"]]);
  });

  await t.test("지킬 초안이 없는 상태 이동은 briefHash 없이 보내, 막 바뀐 이슈도 한 번에 옮긴다", async () => {
    await settled();
    issue.goal = "Changed without an event";
    await page.click(".transitions button", "R1 fix");
    await until(() => issue.status === "R1Fix", "이동");
    assert.deepEqual(sent("PATCH", "/HUB-3").body, { status: "R1Fix" });
  });
});

scenario("B03: 올리기 창은 서버의 상한을 쓴다", async ({ t, hub, page, visit, expectedRefusals }) => {
  const hint = async (limit, label) => {
    await page.click(".gallery-bar button", "Upload");
    await page.see("dialog .hint", limit);
    if (label) {
      await page.evaluate((size) => {
        const files = new DataTransfer();
        files.items.add(new File([new Uint8Array(size)], "big.txt"));
        document.querySelector("dialog input[type=file]").files = files.files;
      }, label);
      await page.click("dialog button[type=submit]");
      await page.see("dialog .form-error", "This file is");
    }
    await page.key("Escape");
    await until(async () => (await count(page, "dialog")) === 0, "창 닫힘");
  };
  await visit("#/artifacts");
  await t.test("알려 준 값을 쓰고, 넘는 파일은 보내지 않는다", async () => {
    hub.gate.artifactLimit = 64 * 1024;
    await hint("Up to 48.0 KB", 60 * 1024);
    assert.equal(hub.requests.length, 0);
  });
  await t.test("값이 없거나 쓸 수 없거나 조회가 실패하면 20 MiB 로 계산한다", async () => {
    for (const unusable of [undefined, 0, "64"]) { hub.gate.artifactLimit = unusable; await hint("Up to 15.0 MB"); }
    hub.gate.artifactLimit = 64 * 1024;
    expectedRefusals.push("/api/health");
    hub.gate.refuse.push({ method: "GET", path: "/api/health" });
    await hint("Up to 15.0 MB");
  });
  await t.test("답에 쓸 수 있는 data 가 없어도 창이 열린다", async () => {
    for (const reply of ['{"ok":true,"data":null}', '{"ok":true}', '{"ok":true,"data":"text"}']) {
      await page.evaluate((body) => {
        const real = window.fetch;
        window.fetch = (input, init) => {
          if (input !== "/api/health") return real(input, init);
          window.fetch = real;
          return Promise.resolve(new Response(body, { headers: { "Content-Type": "application/json" } }));
        };
      }, reply);
      await hint("Up to 15.0 MB");
    }
  });
}, { readOnly: true });

scenario("D06·D18: 같은 제출은 한 번만 만든다", async ({ t, hub, page, expectedRefusals }) => {
  const submit = () => page.click("dialog button[type=submit]");
  const keys = (path) => sentTo(hub, "POST", path).map((item) => item.key);
  const closed = () => until(async () => (await count(page, "dialog")) === 0, "창 닫힘");
  const fill = async (fields) => { for (const [name, text] of Object.entries(fields)) await page.fill(`dialog [name="${name}"]`, text); };
  const named = (table, title) => hub.db[table].filter((row) => row.title === title).length;

  await t.test("이슈: 답을 잃고 다시 보내면 같은 키라서 하나만 생긴다", async () => {
    await page.click("#new-issue");
    await fill({ title: "Only once", goal: "No duplicate." });
    await loseAnswer(page, "POST", "/api/issues");
    await submit();
    await page.see("dialog .form-error");
    await submit();
    await closed();
    const [first, second] = keys("/api/issues");
    assert.ok(first);
    assert.deepEqual([second, named("issues", "Only once")], [first, 1]);
  });

  await t.test("이슈: 내용을 바꾸거나 폼을 새로 열면 새 키다", async () => {
    hub.requests.length = 0;
    expectedRefusals.push("/api/issues");
    await page.click("#new-issue");
    await fill({ title: "Draft title", goal: "g" });
    hub.gate.refuse.push({ method: "POST", path: "/api/issues" });
    await page.evaluate(() => { const real = window.fetch; window.__keys = []; window.fetch = (input, init) => { const key = new Headers(init?.headers).get("Idempotency-Key"); if (key) window.__keys.push(key); return real(input, init); }; });
    await submit();
    await page.see("dialog .form-error", "busy");
    await submit();
    await closed();
    await page.click("#new-issue");
    await fill({ title: "Draft title", goal: "g" });
    await loseAnswer(page, "POST", "/api/issues");
    await submit();
    await page.see("dialog .form-error");
    await fill({ title: "Final title" });
    await submit();
    await closed();
    const [refused, again, reopened, edited] = await page.evaluate(() => window.__keys);
    assert.equal(again, refused, "거절된 제출을 다시 보낸 것");
    assert.equal(new Set([refused, reopened, edited]).size, 3);
    assert.deepEqual([named("issues", "Draft title"), named("issues", "Final title")], [2, 1]);
  });

  await t.test("기획서: 제안과 강제 만들기가 저마다 키를 갖고, 재시도는 같은 키다", async () => {
    const path = "/api/specs/propose";
    await page.click("#new-spec");
    await fill({ title: "Unheard of", northStar: "Only one of these." });
    await loseAnswer(page, "POST", path);
    await submit();
    await page.see("dialog .form-error");
    await submit();
    await closed();
    assert.equal(named("specs", "Unheard of"), 1);

    await page.click("#new-spec");
    await fill({ title: "Payment retries again", northStar: "Retries." });
    await submit();
    await page.see("dialog .similar");
    await loseAnswer(page, "POST", path);
    await page.click("dialog button", "Force Create New");
    await page.see("dialog .form-error");
    await page.click("dialog button", "Force Create New");
    await closed();
    assert.equal(named("specs", "Payment retries again"), 1);
    const [a, b, c, d, e] = keys(path);
    assert.ok(a);
    assert.deepEqual([b, e, new Set([a, c, d]).size], [a, d, 3]);
  });

  await t.test("토큰을 새로 받아 다시 보내도 같은 키다", async () => {
    hub.requests.length = 0;
    expectedRefusals.push("/api/issues");
    await page.click("#new-issue");
    await fill({ title: "After a restart", goal: "g" });
    hub.gate.token = "f".repeat(32);
    await submit();
    await closed();
    const [first, second] = keys("/api/issues");
    assert.ok(first);
    assert.deepEqual([second, named("issues", "After a restart")], [first, 1]);
  });
});
});
