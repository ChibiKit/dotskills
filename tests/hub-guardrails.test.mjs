// node --test tests/hub-guardrails.test.mjs
// 허브의 가드레일(훅 예외) 창: 여덟 언어의 글과, 열기·고치기·저장·오류를 화면에서 확인한다.
// 모의 서버는 support/hub-mock.mjs 에 있다. 실제 서버와 파일은 DOTSKILLS_HUB_LIVE_ENGINE 이 있을 때 이어서 본다. 없어도 engine/tests/workflow/hub_guardrails.rs 가 본다.
import test, { describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { createTempDir, removeTempDir } from "../scripts/lib/tmp-cleanup.mjs";
import { checkPythonPolicy } from "../plugins/verify-harness/scripts/py-guard.mjs";
import { findChrome, openBrowser, until } from "./support/chrome.mjs";
import { dictionaries, LOCALES, scenario, UI, XSS } from "./support/hub-mock.mjs";

const ENGINE = process.env.DOTSKILLS_HUB_LIVE_ENGINE;
const API = "/api/guardrails";
const MODES = ["off", "rust-only", "auto", "always"];
const read = (name) => fs.readFileSync(path.join(UI, name), "utf8");

test("사전: 가드레일의 키와 자리표시가 여덟 언어에서 같다", () => {
  const own = (code) => Object.keys(dictionaries[code]).filter((key) => /^(?:guardrails|errorDetail\.guardrails)/.test(key)).sort();
  const holes = (text) => text.match(/\{\w+\}/g) ?? [];
  assert.ok(own("en").length > 20);
  for (const code of LOCALES) {
    assert.deepEqual(own(code), own("en"), code);
    for (const key of own("en")) {
      assert.deepEqual(holes(dictionaries[code][key]), holes(dictionaries.en[key]), `${code} ${key}`);
      // 훅이 내는 한 줄의 틀이라 옮길 말이 없다.
      if (code !== "en" && key !== "guardrails.workflow.block.line") assert.notEqual(dictionaries[code][key], dictionaries.en[key], `${code} ${key}: 번역하지 않았다`);
    }
    for (const mode of MODES) for (const group of ["guardrailsMode", "guardrailsHint"]) assert.ok(dictionaries[code][`${group}.${mode}`], `${code} ${mode}`);
  }
});

test("mode 의 이름이 화면과 훅에서 같다", () => {
  const names = (text) => text.match(/"[a-z-]+"/g).map((name) => JSON.parse(name));
  assert.deepEqual(names(read("guardrails.js").match(/const MODES = \[([^\]]+)\]/)[1]), MODES);
  assert.deepEqual(names(fs.readFileSync(new URL("../plugins/verify-harness/scripts/py-guard.mjs", import.meta.url), "utf8").match(/const MODES = new Set\(\[([^\]]+)\]/)[1]), MODES);
});

const ON = { enabled: true, gates: { issue: true, spec: true, freshness: true, conflict: true } };
/** 허브 스위치에 보이는 값과, 누를 수 있는 칸. */
const hubForm = (page) => page.evaluate(() => {
  const all = [...document.querySelectorAll('dialog input[name^="workflow"]')];
  return { on: all.filter((el) => el.checked).map((el) => el.name), usable: all.filter((el) => !el.disabled).map((el) => el.name) };
});
const GATE_NAMES = ["workflow-issue", "workflow-spec", "workflow-freshness", "workflow-conflict"];
const words = (name) => dictionaries.en[`guardrails.workflow.${name}`];

test("게이트의 이름과 순서가 화면과 엔진에서 같다", () => {
  const ui = read("guardrails.js").match(/const GATES = \[([^\]]+)\]/)[1].match(/\w+/g);
  const engine = fs.readFileSync(new URL("../engine/src/hub/workflow/config.rs", import.meta.url), "utf8").match(/take\(map, \["issue"([^\]]+)\]/)[0].match(/"(\w+)"/g).map((name) => JSON.parse(name));
  assert.deepEqual(ui, engine);
});

const open = async (page) => { await page.click("#guardrails"); await page.see("dialog h2", "Guardrails"); };
/** 창에 보이는 값. */
const form = (page) => page.evaluate(() => ({
  mode: document.querySelector('dialog input[name="mode"]:checked')?.value,
  blockPythonExec: document.querySelector('dialog input[name="blockPythonExec"]').checked,
  allowPaths: [...document.querySelectorAll("dialog .guard-paths code")].map((el) => el.textContent),
}));
const closed = (page) => until(() => page.evaluate(() => !document.querySelector("dialog")), "창 닫힘");

describe("가드레일 창", { concurrency: 3, skip: !findChrome() && "Chrome 이 없다 (DOTSKILLS_CHROME 로 지정)" }, () => {
scenario("열기·고치기·저장", async ({ hub, page, sent, clean }) => {
  await open(page);
  assert.deepEqual(await form(page), { mode: "auto", blockPythonExec: false, allowPaths: [] });
  await page.see("dialog .guard-paths", "No exceptions yet.");
  await page.see("dialog", "dotskills-home/py-allow.json");
  assert.equal(await page.evaluate(() => document.querySelector("#guard-path").placeholder), "apps/example-app");
  for (const mode of MODES) await page.see("dialog .hint", dictionaries.en[`guardrailsHint.${mode}`]);
  await clean("빈 창");
  await page.shot("guardrails-empty.png");

  await page.click("dialog label.guard-mode", "Always");
  await page.click("dialog label.guard-mode", "Also block running Python");
  await page.fill("#guard-path", "  apps/example-app ");
  await page.click("dialog .guard-add button", "Add");
  await page.fill("#guard-path", "tools/old");
  await page.key("Enter");
  await page.fill("#guard-path", "apps/example-app");
  await page.key("Enter");
  await page.fill("#guard-path", XSS);
  await page.key("Enter");
  assert.deepEqual((await form(page)).allowPaths, ["apps/example-app", "tools/old", XSS], "같은 경로는 한 번만, 글은 글 그대로");
  assert.equal(hub.requests.length, 0, "Enter 는 저장하지 않는다");
  await clean("채운 창");
  await page.shot("guardrails-filled.png");
  await page.click("dialog .guard-paths li:nth-child(2) button", "Remove");
  assert.equal(await page.evaluate(() => document.activeElement.id), "guard-path", "포커스가 사라지지 않는다");
  await page.fill("#guard-path", "not/added/yet");
  await page.click("dialog button", "Save guardrails");
  await page.see(".toast", "Guardrails saved");
  await closed(page);
  const expected = { mode: "always", blockPythonExec: true, allowPaths: ["apps/example-app", XSS, "not/added/yet"] };
  const { baseVersion, ...body } = sent("PUT", API).body;
  assert.deepEqual(body, { ...expected, hubWorkflowGuard: ON }, "Add 를 누르지 않은 글도 저장한다");
  assert.match(baseVersion, /^[0-9a-f]{64}$/, "무엇을 보고 고쳤는지 밝힌다");

  await open(page);
  assert.deepEqual(await form(page), expected, "다시 열면 저장한 값");
  await page.click("dialog label.guard-mode", "Off");
  await page.key("Escape");
  await closed(page);
  assert.equal(hub.requests.length, 1, "닫기만 하면 저장하지 않는다");
});

scenario("저장과 읽기의 실패", async ({ hub, page, expectedRefusals }) => {
  expectedRefusals.push(API);
  hub.gate.refuse.push({ method: "GET", path: API });
  await page.click("#guardrails");
  await page.see('.toast[data-tone="error"]', "The hub is busy");
  assert.equal(await page.evaluate(() => document.querySelector("dialog")), null, "읽지 못하면 열지 않는다");

  await open(page);
  await page.click("dialog label.guard-mode", "Rust only");
  await page.fill("#guard-path", "apps/a");
  hub.gate.refuse.push({ method: "PUT", path: API });
  await page.click("dialog button", "Save guardrails");
  await page.see("dialog .form-error", "The hub is busy");
  assert.deepEqual(await form(page), { mode: "rust-only", blockPythonExec: false, allowPaths: ["apps/a"] }, "고치던 값이 남는다");
  assert.equal(hub.db.guardrails.mode, "auto");
  await page.click("dialog button", "Save guardrails");
  await closed(page);
  assert.deepEqual([hub.db.guardrails.mode, hub.db.guardrails.allowPaths], ["rust-only", ["apps/a"]]);
});

scenario("저장하는 동안에는 아무 칸도 고칠 수 없다", async ({ hub, page, sent, expectedRefusals }) => {
  expectedRefusals.push(API);
  hub.db.guardrails.allowPaths = ["apps/a"];
  const enabled = () => page.evaluate(() => [...document.querySelectorAll("dialog form :is(input, button, select, textarea)")].filter((el) => !el.disabled).map((el) => el.value || el.textContent));
  const edited = { mode: "rust-only", blockPythonExec: false, allowPaths: ["apps/a", "apps/b"] };
  await open(page);
  const all = (await enabled()).length;
  assert.equal(all, MODES.length + 5 + 5, "mode 넷, 실행 차단, 경로 칸, Remove, Add, Save, 허브 스위치 다섯");
  await page.click("dialog label.guard-mode", "Rust only");
  await page.fill("#guard-path", "apps/b"); // Add 를 누르지 않은 글: 저장할 때 목록이 다시 그려진다

  for (const fails of [true, false]) {
    if (fails) hub.gate.refuse.push({ method: "PUT", path: API });
    let release;
    hub.gate.hold = new Promise((resolve) => { release = resolve; });
    try {
      await page.click("dialog button", "Save guardrails");
      await until(() => page.evaluate(() => document.querySelector('dialog button[type="submit"]').disabled), "저장 시작");
      assert.deepEqual(await enabled(), [], "답을 기다리는 동안 모두 잠긴다");
      await page.click("dialog label.guard-mode", "Always");
      assert.deepEqual(await form(page), edited, "눌러도 바뀌지 않는다");
    } finally {
      release();
    }
    if (!fails) break;
    await page.see("dialog .form-error", "The hub is busy");
    assert.equal((await enabled()).length, all + 1, "실패하면 모두 풀린다(Remove 가 하나 늘었다)");
    assert.deepEqual(await form(page), edited, "고치던 값이 남는다");
  }
  await page.see(".toast", "Guardrails saved");
  await closed(page);
  const { baseVersion, ...body } = sent("PUT", API).body;
  assert.deepEqual(body, { ...edited, hubWorkflowGuard: ON });
});

scenario("서버와 같은 단위로 경로의 상한을 보고, 넘으면 글을 남긴 채 까닭을 알린다", async ({ hub, page, sent }) => {
  const save = () => page.click("dialog button", "Save guardrails");
  const fits = `apps/${"📁".repeat(1000)}/export`; // 1,012자. UTF-16 으로는 2,012 단위다.
  await open(page);
  await page.fill("#guard-path", "📁".repeat(1025));
  await page.click("dialog .guard-add button", "Add");
  await page.see("dialog .form-error", "at most 1,024 characters, and this one has 1,025");
  assert.equal(await page.evaluate(() => [...document.querySelector("#guard-path").value].length), 1025, "자르지 않는다");
  await save();
  await page.see("dialog .form-error", "at most 1,024 characters");
  assert.equal(hub.requests.length, 0);
  await page.fill("#guard-path", fits);
  await save();
  await closed(page);
  assert.deepEqual(hub.db.guardrails.allowPaths, [fits]);

  hub.db.guardrails.allowPaths = Array.from({ length: 200 }, (_, n) => `apps/p${n}`);
  for (const code of ["ko", "en"]) {
    await page.evaluate((value) => { const el = document.querySelector("#hub-lang-select"); el.value = value; el.dispatchEvent(new Event("change")); }, code);
    await page.see("#guardrails", dictionaries[code]["guardrails.open"]);
    await page.click("#guardrails");
    await page.see("dialog h2", dictionaries[code]["guardrails.title"]);
    await page.fill("#guard-path", "apps/one-more");
    await page.click("dialog button", dictionaries[code]["guardrails.save"]);
    await page.see("dialog .form-error", dictionaries[code]["errorDetail.guardrails_too_many_paths"].replace("{maxPaths}", "200").replace("{count}", "201"));
    assert.equal(await page.evaluate(() => document.querySelector("#guard-path").value), "apps/one-more");
    if (code === "en") break;
    await page.key("Escape");
    await closed(page);
  }
  await page.click("dialog .guard-paths li:nth-child(1) button", "Remove");
  await save();
  await closed(page);
  assert.deepEqual([sent("PUT", API).body.allowPaths.length, hub.db.guardrails.allowPaths.at(-1)], [200, "apps/one-more"]);
});

scenario("다른 창이 먼저 저장했으면 알리고, 두 창의 수정을 모두 남긴다", async ({ hub, page, expectedRefusals }) => {
  expectedRefusals.push(API);
  Object.assign(hub.db.guardrails, { allowPaths: ["apps/a", "apps/b"] });
  await open(page);
  await page.click("dialog label.guard-mode", "Rust only");
  await page.click("dialog .guard-paths li:nth-child(1) button", "Remove");
  await page.fill("#guard-path", "apps/mine");
  const elsewhere = { mode: "auto", blockPythonExec: true, allowPaths: ["apps/a", "apps/b", "apps/today"] };
  Object.assign(hub.db.guardrails, elsewhere);
  await page.click("dialog button", "Save guardrails");
  await page.see("dialog .form-error", "changed in another window");
  assert.deepEqual([hub.db.guardrails.mode, hub.db.guardrails.allowPaths], [elsewhere.mode, elsewhere.allowPaths], "보지 못한 수정을 덮어쓰지 않는다");
  const merged = { mode: "rust-only", blockPythonExec: true, allowPaths: ["apps/b", "apps/today", "apps/mine"] };
  assert.deepEqual(await form(page), merged);
  await page.click("dialog button", "Save guardrails");
  await page.see(".toast", "Guardrails saved");
  await closed(page);
  assert.deepEqual([hub.db.guardrails.mode, hub.db.guardrails.blockPythonExec, hub.db.guardrails.allowPaths], Object.values(merged));
});

scenario("허브 스위치: 마스터를 꺼도 고른 값은 남고, 다른 창의 수정과 하나씩 합친다", async ({ hub, page, sent, expectedRefusals }) => {
  expectedRefusals.push(API);
  await open(page);
  assert.deepEqual(await hubForm(page), { on: ["workflowEnabled", ...GATE_NAMES], usable: ["workflowEnabled", ...GATE_NAMES] });
  await page.see("dialog [role=status]", words("active"));
  await page.see("dialog [role=status]", words("unverified"));
  await page.click("dialog label.guard-mode", words("issue"));
  await page.see("dialog [role=status]", words("noTarget"));
  await page.click("dialog label.guard-mode", words("enabled"));
  await page.see("dialog [role=status]", words("disabled"));
  assert.deepEqual(await hubForm(page), { on: GATE_NAMES.slice(1), usable: ["workflowEnabled"] });

  const elsewhere = { enabled: true, gates: { ...ON.gates, spec: false } };
  hub.db.guardrails.hubWorkflowGuard = elsewhere;
  await page.click("dialog button", "Save guardrails");
  await page.see("dialog .form-error", "changed in another window");
  assert.deepEqual(hub.db.guardrails.hubWorkflowGuard, elsewhere);
  assert.deepEqual(await hubForm(page), { on: ["workflow-freshness", "workflow-conflict"], usable: ["workflowEnabled"] });
  await page.click("dialog button", "Save guardrails");
  await closed(page);
  assert.deepEqual(sent("PUT", API).body.hubWorkflowGuard, { enabled: false, gates: { issue: false, spec: false, freshness: true, conflict: true } });
});

scenario("이 칸을 모르는 옛 서버에서는 읽기만 하고 보내지 않는다", async ({ hub, page, sent }) => {
  delete hub.db.guardrails.hubWorkflowGuard;
  await open(page);
  assert.deepEqual(await hubForm(page), { on: [], usable: [] });
  await page.see("dialog [role=status]", words("unsupported"));
  await page.click("dialog label.guard-mode", "Rust only");
  await page.click("dialog button", "Save guardrails");
  await closed(page);
  assert.equal("hubWorkflowGuard" in sent("PUT", API).body, false);
});

scenario("여덟 언어와 좁은 화면에서 잘리지 않는다", async ({ hub, page, clean }) => {
  hub.db.guardrails.allowPaths = ["apps/example-app", "a-folder-with-a-very-long-name/".repeat(6)];
  for (const width of [1440, 390]) {
    await page.resize(width, 900);
    for (const code of LOCALES) {
      const words = dictionaries[code];
      await page.evaluate((value) => { const el = document.querySelector("#hub-lang-select"); el.value = value; el.dispatchEvent(new Event("change")); }, code);
      await page.see("#guardrails", words["guardrails.open"]);
      await clean(`${code} ${width} 위쪽 막대`);
      await page.click("#guardrails");
      await page.see("dialog h2", words["guardrails.title"]);
      await clean(`${code} ${width}`);
      if (["en", "ko", "de"].includes(code)) await page.shot(`guardrails-${code}-${width}.png`);
      await page.key("Escape");
      await closed(page);
    }
  }
}, { readOnly: true });
});

test("실제 서버: 화면에서 저장한 예외를 파일과 훅이 그대로 쓴다", { skip: !(ENGINE && findChrome()) && "DOTSKILLS_HUB_LIVE_ENGINE 과 Chrome 이 필요하다", timeout: 120_000 }, async (t) => {
  const root = createTempDir("dotskills-hub-guardrails-");
  const home = path.join(root, "home");
  const file = path.join(home, "py-allow.json");
  const repo = path.join(root, "repo");
  for (const dir of [home, repo]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(repo, "Cargo.toml"), "");
  fs.writeFileSync(file, JSON.stringify({ scope: "auto", allowModules: ["pip"], approvedBy: "user" }));
  const server = spawn(ENGINE, ["hub", "serve", "--port", "0", "--no-open", "--root", root], { stdio: ["ignore", "pipe", "inherit"], windowsHide: true, env: { ...process.env, DOTSKILLS_HOME: home } });
  let page;
  t.after(async () => {
    try { await page?.close(); } finally { const exited = once(server, "exit"); server.kill(); await exited; removeTempDir(root); }
  });
  const [line] = await once(createInterface({ input: server.stdout }), "line");
  page = await openBrowser("about:blank");
  await page.send("Emulation.setUserAgentOverride", { userAgent: await page.evaluate(() => navigator.userAgent), acceptLanguage: "en-US" });
  await page.send("Page.navigate", { url: line.replace("dotskills hub: ", "") });
  await page.see("#live", "Live");
  const denied = () => checkPythonPolicy({ tool_name: "Write", cwd: repo, tool_input: { file_path: "apps/example-app/a.py" } }, { dotHome: home }).deny;
  assert.equal(denied(), true);

  await open(page);
  await page.fill("#guard-path", "apps/example-app");
  await page.click("dialog button", "Save guardrails");
  await page.see(".toast", "Guardrails saved");
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { scope: "auto", mode: "auto", blockPythonExec: false, allowPaths: ["apps/example-app"], hubWorkflowGuard: ON, allowModules: ["pip"], approvedBy: "user" });
  assert.equal(denied(), false);

  fs.writeFileSync(file, "{broken");
  await page.click("#guardrails");
  await page.see('.toast[data-tone="error"]', "is not valid JSON");
  assert.equal(fs.readFileSync(file, "utf8"), "{broken");
  assert.deepEqual(page.errors.filter((text) => !/\b500\b/.test(text)), []);
});
