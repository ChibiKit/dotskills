// node --test tests/hub-ui.test.mjs
// 허브 웹 UI 를 모의 HTTP+SSE 서버와 실제 헤드리스 Chrome 으로 확인한다. 모의 서버는 support/hub-mock.mjs 에 있다.
// 환경변수는 support/chrome.mjs 에 있다. 실제 서버와의 확인은 hub-live.test.mjs 가 한다.
import test, { describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createTempDir } from "../scripts/lib/tmp-cleanup.mjs";
import { findChrome, until } from "./support/chrome.mjs";
import { ASSETS, LOCALES, TOKEN, UI, dictionaries, scenario } from "./support/hub-mock.mjs";

test("정적 자산: 화면 파일은 모의 서버가 내주는 목록과 같다", () => assert.deepEqual(fs.readdirSync(UI, { recursive: true }).map((name) => name.replaceAll("\\", "/")).filter((name) => name !== "locales").sort(), [...ASSETS].sort()));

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

    const cart = hub.db.nodes.find((node) => node.title.startsWith("The cart"));
    const baseNodes = { [cart.id]: cart.updatedAt };
    await page.click('[data-kind="AcceptanceCheck"] .node:not([data-checked]) .check');
    await page.see('[data-kind="AcceptanceCheck"] .count', "2 of 2 passed");
    assert.deepEqual(sent("PATCH", cart.id).body, { checked: true, baseVersion: 3, baseNodes });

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
    await page.click("dialog button[type=submit]", "Save as v7"); // 앞의 체크가 v4, 승인이 v5, 승인 뒤의 블록 추가가 v6 이다
    await page.see(".history", "v7 history");
    assert.deepEqual(sent("POST", "/revise").body, { note: "Support asked for a clearer promise.", author: "human", addNodes: [{ kind: "Requirement", title: "Explain why a payment is retried", body: "" }], baseVersion: 6 });
    await page.click(".history");
    await page.see('.revisions [data-version="7"]', "Support asked for a clearer promise.");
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
    await page.see('#drawer .banner[data-code="invalid_transition"]', "from In progress to Done");
    await sleep(300); // 라우터가 서랍을 다시 그려도 배너가 남아야 한다
    await page.see('#drawer .banner[data-code="invalid_transition"]', "from In progress to Done");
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
    assert.equal(await page.evaluate(() => document.querySelector('[data-form="stamp"] [name="stage"]').value), "R2Pass", "안내가 말한 단계가 골라져 있다");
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
    // 실시간 갱신은 한 번에 하나만 조회하므로, 화면을 옮겨 두 번째 조회를 겹친다.
    const comeBack = async () => { await visit("#/board"); await visit(`#/specs/${spec.id}`); };
    await held("First", 1); await held("Second", 2, comeBack);
    await release(0); await release(1);
    assert.equal(await value(".spec-title"), "Second", "먼저 그린 응답이 새 응답을 버리지 않는다");
    await held("Third", 3, comeBack);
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
    await page.click(".transitions button", words["status.R2Pass"]);
    await page.see(".banner[data-code=proof_required]", say("errorDetail.needs_r2_pass", { issueId: "HUB-5" }));
    await localized("#drawer .banner:not([hidden])");
    await page.click(".transitions button", words["status.Done"]);
    await page.see(".banner[data-code=invalid_transition]", say("errorDetail.invalid_transition", { from: words["status.R1Review"], to: words["status.Done"] }));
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
