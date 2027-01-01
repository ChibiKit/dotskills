// node --test tests/hub-ui-writes.test.mjs
// 두 사람이 함께 고칠 때 화면이 남의 글도, 쓰던 글도 잃지 않는지 본다: 기획서 편집·개정·삭제·승인, 이슈 경계, 창 열기와 다시 보내기.
import { describe } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { findChrome, until } from "./support/chrome.mjs";
import { delayNext, holdAnswer, loseAnswer, release, scenario } from "./support/hub-mock.mjs";

const value = (page, selector) => page.evaluate((s) => document.querySelector(s)?.value, selector);
const count = (page, selector) => page.evaluate((s) => document.querySelectorAll(s).length, selector);
const blur = (page) => page.evaluate(() => document.activeElement.blur());
const settled = () => sleep(600); // 실시간 갱신의 대기(250ms)와 조회보다 길다
const closed = (page) => until(async () => (await count(page, "dialog")) === 0, "창 닫힘");
const submit = (page) => page.click("dialog button[type=submit]");
const sentTo = (hub, method, path) => hub.requests.filter((item) => item.method === method && item.path === path);
const TITLE = ".spec-title", STAR = ".north-star-text";

/** 바깥의 편집. `silent` 는 판도 사건도 남기지 않는, 판을 밝히지 않은 초안 편집이다. */
function outsider(hub, spec) {
  const publish = () => { spec.version += 1; hub.addRevision(spec, "agent-a", "elsewhere"); hub.emit("spec.updated", { specId: spec.id }); };
  return {
    spec(fields) { Object.assign(spec, fields); publish(); },
    block(node, fields, { silent = false } = {}) {
      Object.assign(node, fields, { updatedAt: new Date(Date.parse(node.updatedAt) + 1).toISOString() });
      if (!silent) publish();
    },
  };
}

describe("함께 고치기", { concurrency: 4, skip: !findChrome() && "Chrome 이 없다 (DOTSKILLS_CHROME 로 지정)" }, () => {
for (const [when, hold] of [["보내기 전", delayNext], ["답을 받기 전", holdAnswer]]) scenario(`U11: 내 글을 저장하는 중(${when})에 다른 기획서를 열어도 처음의 기획서에 저장한다`, async ({ hub, page, visit, spec, older }) => {
  const others = { title: older.title, northStar: older.northStar, version: older.version };
  const address = `/api/specs/${spec.id}`;
  await page.see(".spec-item[aria-current]", spec.title);
  await page.fill(TITLE, "April summary");
  outsider(hub, spec).block(hub.db.nodes.find((row) => row.specId === spec.id), { title: "April work" });
  await page.see(".stale-bar span", "changed somewhere else");
  await page.fill(STAR, "April revised objective");
  await hold(page, "PATCH", address);
  await page.click(".stale-bar button", "Save my text");
  await until(() => page.evaluate(() => Boolean(window.__release)), "붙잡은 저장");
  await visit(`#/specs/${older.id}`);
  await until(async () => (await value(page, TITLE)) === older.title, "다른 기획서");
  await release(page);
  await until(() => sentTo(hub, "PATCH", address).length === 2, "두 번째 저장");
  await settled();
  assert.deepEqual([spec.title, spec.northStar], ["April summary", "April revised objective"]);
  assert.deepEqual({ title: older.title, northStar: older.northStar, version: older.version }, others);
  assert.deepEqual([await value(page, TITLE), await value(page, STAR)], [others.title, others.northStar]);
  await visit(`#/specs/${spec.id}`);
  await until(async () => (await value(page, TITLE)) === "April summary", "처음의 기획서");
  assert.deepEqual([await value(page, STAR), await page.evaluate(() => document.querySelector(".stale-bar").hidden)], ["April revised objective", true]);
});

scenario("U11: 옮겨 간 사이 두 번째 저장이 실패하면 초안은 처음의 기획서에 남는다", async ({ hub, page, visit, spec, older, expectedRefusals }) => {
  const address = `/api/specs/${spec.id}`;
  expectedRefusals.push(address);
  await page.see(".spec-item[aria-current]", spec.title);
  await page.fill(TITLE, "April summary");
  outsider(hub, spec).spec({ northStar: "Their objective" });
  await page.see(".stale-bar span", "changed somewhere else");
  await page.fill(STAR, "My objective");
  await holdAnswer(page, "PATCH", address);
  await page.click(".stale-bar button", "Save my text");
  await until(() => page.evaluate(() => Boolean(window.__release)), "붙잡은 저장");
  hub.gate.refuse.push({ method: "PATCH", path: address });
  await visit(`#/specs/${older.id}`);
  await until(async () => (await value(page, TITLE)) === older.title, "다른 기획서");
  await release(page);
  await page.see(".toast", "busy");
  assert.equal(await value(page, STAR), older.northStar);
  await visit(`#/specs/${spec.id}`);
  await until(async () => (await value(page, TITLE)) === "April summary", "처음의 기획서");
  assert.equal(await value(page, STAR), "My objective");
  await page.see(".stale-bar span", "not saved yet");
  assert.equal(spec.northStar, "Their objective");
});

scenario("U01: 내 글 저장은 손댄 칸만 보내고 나머지의 공백을 그대로 둔다", async ({ hub, page, visit }) => {
  const spec = hub.addSpec({ title: "List  new  orders", northStar: "Scope" });
  const code = "    cargo test\r\n    npm test\r\n";
  const node = hub.addNode({ specId: spec.id, kind: "Requirement", title: "Run  both", body: code });
  const edits = () => hub.requests.map(({ path, body: { baseVersion, baseNodes, author, ...fields } }) => [path, fields]);
  await visit(`#/specs/${spec.id}`);
  await until(async () => (await value(page, STAR)) === "Scope", "기획서");
  await page.fill(STAR, "A's new scope");
  outsider(hub, spec).spec({ title: "B's final title" });
  await page.see(".stale-bar span", "changed somewhere else");
  await page.click(".stale-bar button", "Save my text");
  await until(() => spec.northStar === "A's new scope", "저장");
  await until(async () => (await value(page, TITLE)) === "B's final title", "남의 제목");
  assert.deepEqual(edits(), [[`/api/specs/${spec.id}`, { northStar: "A's new scope" }]]);
  assert.deepEqual([spec.title, node.title, node.body], ["B's final title", "Run  both", code]);

  // 칸에 들어갔다 나오기만 하면 저장하지 않고, 고치면 들여쓰기와 마지막 줄바꿈이 남는다.
  const body = `[data-key="${node.id}:body"]`;
  await page.evaluate((s) => { const el = document.querySelector(s); el.focus(); el.dispatchEvent(new Event("change")); el.blur(); }, body);
  await settled();
  assert.equal(hub.requests.length, 1);
  await page.fill(body, "    cargo test --locked\n    npm test\n");
  await blur(page);
  await until(() => hub.requests.length === 2, "본문 저장");
  assert.equal(node.body, "    cargo test --locked\n    npm test\n");
});

scenario("U13: 최신 내용을 불러오며 버린 글은 기획서를 다시 열어도 돌아오지 않는다", async ({ hub, page, visit, spec, older }) => {
  await page.see(".spec-item[aria-current]", spec.title);
  await page.fill(TITLE, "Discarded draft");
  outsider(hub, spec).spec({ title: "Their title" });
  await page.see(".stale-bar span", "changed somewhere else");
  assert.equal(await page.evaluate((s) => document.activeElement.matches(s), TITLE), true, "칸에 포커스를 둔 채 누른다");
  await page.click(".stale-bar button", "Load latest");
  await until(async () => (await value(page, TITLE)) === "Their title", "최신본");
  await visit(`#/specs/${older.id}`);
  await until(async () => (await value(page, TITLE)) === older.title, "다른 기획서");
  await visit(`#/specs/${spec.id}`);
  await until(async () => (await value(page, STAR)) === spec.northStar, "돌아온 기획서");
  assert.deepEqual([await value(page, TITLE), await page.evaluate(() => document.querySelector(".stale-bar").hidden)], ["Their title", true]);
  // 불러온 뒤에 새로 쓴 글은 여느 글처럼 저장된다.
  await page.fill(TITLE, "After reading theirs");
  await blur(page);
  await until(() => spec.title === "After reading theirs", "새 글");
});

scenario("U02: 개정 창을 연 뒤 바뀐 기획서는 알리기 전에 덮지 않는다", async ({ hub, page, spec, expectedRefusals }) => {
  const address = `/api/specs/${spec.id}/revise`;
  const first = spec.version;
  expectedRefusals.push(address);
  await page.see(".spec-item[aria-current]", spec.title);
  await page.click(".editor-bar button", "Revise");
  await page.fill('dialog [name="note"]', "My reason");
  await page.fill('dialog [name="title"]', "My title");
  outsider(hub, spec).spec({ title: "Their title", northStar: "Their north star" });
  await submit(page);
  await page.see("dialog .form-error", "Title: Their title; North Star: Their north star");
  assert.deepEqual([spec.title, spec.version], ["Their title", first + 1]);
  assert.deepEqual([await value(page, 'dialog [name="note"]'), await value(page, 'dialog [name="title"]'), await value(page, 'dialog [name="northStar"]')], ["My reason", "My title", "Their north star"], "손대지 않은 칸만 새 값을 따른다");
  await page.click("dialog button[type=submit]", `Save as v${first + 2}`);
  await closed(page);
  const [stale, chosen] = sentTo(hub, "POST", address).map((item) => item.body);
  assert.equal(stale.baseVersion, first);
  assert.deepEqual(chosen, { note: "My reason", author: "human", title: "My title", baseVersion: first + 1 });
  assert.deepEqual([spec.title, spec.northStar], ["My title", "Their north star"]);
});

scenario("U03: 확인 창을 연 뒤 바뀐 블록은 새 글을 보여 주고 다시 묻는다", async ({ hub, page, spec, expectedRefusals }) => {
  const out = outsider(hub, spec);
  const [changed, same, gone] = ["Persist the cart", "Retry a payment", "Offline payment"].map((text) => hub.db.nodes.find((row) => row.title.startsWith(text)));
  const has = (node) => hub.db.nodes.includes(node);
  const ask = async (node) => { await page.click(`[data-node="${node.id}"] .node-delete`); await page.see("dialog p", node.title); };
  expectedRefusals.push(...[changed, same, gone].map((node) => `/api/nodes/${node.id}`));
  await page.see(".spec-item[aria-current]", spec.title);

  await ask(changed);
  out.block(changed, { title: "Keep this wording", body: "Somebody still needs it." });
  await page.click("dialog .btn-danger");
  await page.see("dialog .form-error", "changed somewhere else");
  await page.see("dialog p", "Keep this wording");
  await page.see("dialog p.node-body", "Somebody still needs it.");
  assert.equal(has(changed), true);
  await page.click("dialog .btn-danger");
  await closed(page);
  assert.equal(has(changed), false, "새 글을 보고 다시 골랐다");

  await settled();
  await ask(same);
  out.spec({ title: "Renamed elsewhere" });
  await page.click("dialog .btn-danger");
  await closed(page);
  assert.equal(has(same), false, "다른 곳만 바뀌었으면 다시 묻지 않는다");

  await settled();
  await ask(gone);
  hub.db.nodes = hub.db.nodes.filter((row) => row !== gone);
  await page.click("dialog .btn-danger");
  await page.see("dialog .form-error");
});

scenario("U04: 화면에 없는 블록이 있으면 승인하지 않는다", async ({ hub, page, visit, expectedRefusals }) => {
  const spec = hub.addSpec({ title: "Draft to approve", northStar: "x" });
  const seen = hub.addNode({ specId: spec.id, kind: "Requirement", title: "Reviewed" });
  const address = `/api/specs/${spec.id}`;
  expectedRefusals.push(address);
  await visit(`#/specs/${spec.id}`);
  await until(async () => (await value(page, ".node-title")) === "Reviewed", "기획서");
  const unseen = hub.addNode({ specId: spec.id, kind: "Requirement", title: "Nobody reviewed this" }); // 판도 사건도 아직 없다
  await page.click(".editor-bar button", "approved");
  await page.see(".toast", "changed somewhere else");
  assert.deepEqual([spec.status, spec.version], ["draft", 1]);
  await until(async () => (await count(page, "textarea.node-title")) === 2, "새 블록");
  await page.click(".editor-bar button", "approved");
  await page.see(".spec-item[aria-current] .spec-status", "approved");
  assert.deepEqual(sentTo(hub, "PATCH", address).at(-1).body, { status: "approved", author: "human", baseVersion: 1, baseNodes: { [seen.id]: seen.updatedAt, [unseen.id]: unseen.updatedAt } });
});

scenario("U10: 판이 오르지 않은 초안 편집도 덮지 않고, 두 글이 모두 남는다", async ({ hub, page, visit, expectedRefusals }) => {
  const spec = hub.addSpec({ title: "Shared draft", northStar: "x" });
  const node = hub.addNode({ specId: spec.id, kind: "Requirement", title: "First wording" });
  const field = `[data-key="${node.id}:title"]`;
  const path = `/api/nodes/${node.id}`;
  expectedRefusals.push(path);
  await visit(`#/specs/${spec.id}`);
  await until(async () => (await value(page, field)) === "First wording", "기획서");
  await delayNext(page, "PATCH", path);
  await page.fill(field, "Browser changes title");
  await blur(page);
  await until(() => page.evaluate(() => Boolean(window.__release)), "붙잡은 저장");
  outsider(hub, spec).block(node, { title: "API user changes title" }, { silent: true });
  await release(page);
  await page.see(".stale-bar span", "changed somewhere else");
  assert.deepEqual([node.title, spec.version, await value(page, field)], ["API user changes title", 1, "Browser changes title"]);
  await page.click(".stale-bar button", "Save my text");
  await until(() => node.title === "Browser changes title", "알림을 보고 고른 저장");
});

scenario("U05: 손대지 않은 검증 명령은 줄바꿈까지 그대로 둔다", async ({ hub, page, sent, visit }) => {
  const issue = hub.db.issues.find((row) => row.id === "HUB-3");
  const command = "cargo test \\\r\n  --locked\r\nnpm test\r\n";
  issue.verifyCmd = command;
  const open = async () => { await page.click(".issue-actions button", "Edit boundaries"); await page.see("dialog textarea[name=verifyCmd]"); };
  await visit("#/board/HUB-3");
  await open();
  await page.fill('dialog [name="fails"]', "a timeout");
  await submit(page);
  await closed(page);
  const { briefHash, ...fields } = sent("PATCH", "/HUB-3").body;
  assert.deepEqual([fields, issue.verifyCmd], [{ fails: ["a timeout"] }, command]);
  await settled();
  await open();
  await page.fill('dialog [name="verifyCmd"]', "cargo test\nnpm test");
  await submit(page);
  await closed(page);
  assert.equal(issue.verifyCmd, "cargo test\nnpm test");
});

scenario("U06: 저장하는 동안에는 칸이 잠기고, 실패하면 쓰던 글과 포커스가 돌아온다", async ({ hub, page, visit, expectedRefusals }) => {
  const address = "/api/issues/HUB-3";
  const owns = 'dialog [name="owns"]';
  const open = () => page.evaluate(() => [...document.querySelectorAll("dialog form :is(input, textarea, select, button)")].filter((el) => !el.disabled).length);
  expectedRefusals.push(address);
  await visit("#/board/HUB-3");
  await page.click(".issue-actions button", "Edit boundaries");
  await page.fill(owns, "src/one.rs");
  const before = await open();
  hub.gate.refuse.push({ method: "PATCH", path: address });
  await holdAnswer(page, "PATCH", address);
  await page.evaluate((s) => { const el = document.querySelector(s); el.focus(); el.form.requestSubmit(); }, owns);
  await until(() => page.evaluate(() => Boolean(window.__release)), "붙잡은 답");
  assert.equal(await open(), 0);
  await release(page);
  await page.see("dialog .form-error", "busy");
  assert.deepEqual([await open(), await value(page, owns), await page.evaluate(() => document.activeElement.name)], [before, "src/one.rs", "owns"]);
  await submit(page);
  await closed(page);
  assert.deepEqual(hub.db.issues.find((row) => row.id === "HUB-3").owns, ["src/one.rs"]);
});

scenario("U07: 창을 빠르게 두 번 열어도 하나만 열린다", async ({ page, visit }) => {
  const twice = async (selector, url) => {
    await delayNext(page, "GET", url);
    await page.evaluate((s) => { for (let n = 0; n < 2; n++) document.querySelector(s).click(); }, selector);
    await sleep(300);
    await release(page);
    await page.see("dialog form");
    await sleep(300);
    assert.equal(await count(page, "dialog"), 1, selector);
    await page.key("Escape");
    await closed(page);
  };
  await twice("#new-issue", "/api/issues");
  await visit("#/artifacts");
  await page.see(".gallery .tile");
  await twice(".gallery-bar .btn-primary", "/api/health");
  await twice("#new-issue", "/api/issues"); // 닫은 뒤에는 다시 열린다
}, { readOnly: true });

scenario("U12: 답을 잃은 블록 추가·개정·올리기를 다시 보내도 하나만 남는다", async ({ t, hub, page, visit, spec }) => {
  const keys = (path) => sentTo(hub, "POST", path).map((item) => item.key);
  const sameKey = (path) => { const [first, second, ...more] = keys(path); assert.ok(first); assert.deepEqual([second, more], [first, []]); };
  const once = async (path, send, error, done) => {
    await loseAnswer(page, "POST", path);
    await send();
    await page.see(error);
    await settled(); // 그 사이 실시간 갱신이 저장된 결과를 가져온다
    await send();
    await done();
    sameKey(path);
  };
  await page.see(".spec-item[aria-current]", spec.title);

  await t.test("블록", async () => {
    const slot = '[data-kind="NonGoal"] .add-slot';
    await page.click(`${slot} .add-node`);
    await page.fill(`${slot} [name="title"]`, "No desktop app");
    await once(`/api/specs/${spec.id}/nodes`, () => page.click(`${slot} [type=submit]`), `${slot} .form-error`, () => until(async () => (await count(page, `${slot} form`)) === 0, "폼 닫힘"));
    assert.equal(hub.db.nodes.filter((row) => row.title === "No desktop app").length, 1);
  });
  await t.test("개정", async () => {
    const { version } = spec;
    await page.click(".editor-bar button", "Revise");
    await page.fill('dialog [name="note"]', "Only once");
    await page.fill('dialog [name="addTitles"]', "Added by a revision");
    await once(`/api/specs/${spec.id}/revise`, () => submit(page), "dialog .form-error", () => closed(page));
    assert.deepEqual([spec.version, hub.db.nodes.filter((row) => row.title === "Added by a revision").length], [version + 1, 1]);
  });
  await t.test("올리기", async () => {
    await visit("#/artifacts");
    await page.click(".gallery-bar button", "Upload");
    await page.see("dialog input[type=file]");
    await page.evaluate(() => {
      const files = new DataTransfer();
      files.items.add(new File(["one"], "only-once.txt"));
      document.querySelector("dialog input[type=file]").files = files.files;
    });
    await once("/api/artifacts", () => submit(page), "dialog .form-error", () => closed(page));
    assert.equal(hub.db.artifacts.filter((row) => row.title === "only-once.txt").length, 1);
  });
});
});
