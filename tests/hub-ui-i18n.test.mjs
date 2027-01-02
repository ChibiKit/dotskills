// node --test tests/hub-ui-i18n.test.mjs
// 허브 화면의 여덟 언어 사전과 언어 고르기를 확인한다. 화면에서의 모습은 hub-ui.test.mjs 가 본다.
// 실제 서버가 사전을 내주는지는 DOTSKILLS_HUB_LIVE_ENGINE 이 있을 때 확인한다. 없어도 engine/tests/workflow/hub_server.rs 가 본다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createTempDir, removeTempDir } from "../scripts/lib/tmp-cleanup.mjs";

const HUB = fileURLToPath(new URL("../engine/src/hub/", import.meta.url));
const read = (name) => fs.readFileSync(path.join(HUB, name), "utf8");
const ENGINE = process.env.DOTSKILLS_HUB_LIVE_ENGINE;
const VIEWS = ["app.js", "specs.js", "board.js", "artifacts.js", "guardrails.js", "i18n.js", "messages.js"];

/** 브라우저의 전역을 시험마다 바꿔 끼운다. */
const browser = { languages: [], language: undefined, stored: new Map(), blocked: false, events: [], html: { lang: "en" } };
const storage = {
  getItem: (key) => browser.stored.get(key) ?? null,
  setItem: (key, value) => browser.stored.set(key, value),
};
const fake = (name, get) => Object.defineProperty(globalThis, name, { configurable: true, get });
fake("localStorage", () => { if (browser.blocked) throw new Error("SecurityError"); return storage; });
fake("navigator", () => ({ languages: browser.languages, language: browser.language }));
fake("document", () => ({ documentElement: browser.html }));
fake("window", () => ({ dispatchEvent: (event) => browser.events.push([event.type, event.detail.lang]) }));

const i18n = await import("../engine/src/hub/ui/i18n.js");
const { SUPPORTED_LOCALES, label, matchLocale, number, resolveInitialLocale, setLocale, t, trn } = i18n;
const { clashText, comparison, errorDetail, eventText, revisionNote } = await import("../engine/src/hub/ui/messages.js");
const dictionaries = Object.fromEntries(await Promise.all(SUPPORTED_LOCALES.map(async (code) => [code, (await import(`../engine/src/hub/ui/locales/${code}.js`)).default])));
const { en } = dictionaries;
const others = SUPPORTED_LOCALES.filter((code) => code !== "en");
const holes = (text) => (text.match(/\{\w+\}/g) ?? []).sort();

test("언어: 공식 여덟 개이고 사전 파일과 서버 허용 목록이 같다", () => {
  assert.deepEqual(SUPPORTED_LOCALES, ["en", "ko", "ja", "zh-CN", "zh-TW", "es", "fr", "de"]);
  const files = SUPPORTED_LOCALES.map((code) => `${code}.js`).sort();
  assert.deepEqual(fs.readdirSync(path.join(HUB, "ui/locales")).sort(), files);
  assert.deepEqual([...read("server.rs").matchAll(/"([\w-]+\.js)" => include_str!\("ui\/locales\/\1"\)/g)].map((match) => match[1]).sort(), files);
});

test("사전: 키가 빠지거나 남지 않고, 값이 비지 않고, 자리표시가 같다", () => {
  for (const code of SUPPORTED_LOCALES) {
    const own = dictionaries[code];
    assert.deepEqual(Object.keys(en).filter((key) => !Object.hasOwn(own, key)), [], `${code}: 빠진 키`);
    assert.deepEqual(Object.keys(own).filter((key) => !Object.hasOwn(en, key)), [], `${code}: 남는 키`);
    assert.deepEqual(Object.keys(own).filter((key) => typeof own[key] !== "string" || !own[key].trim() || own[key] !== own[key].trim()), [], `${code}: 빈 값이나 앞뒤 빈칸`);
    assert.deepEqual(Object.keys(own).filter((key) => holes(own[key]).join() !== holes(en[key]).join()), [], `${code}: 자리표시`);
    // 같은 키를 두 번 적으면 앞의 번역이 조용히 사라진다.
    const written = [...read(`ui/locales/${code}.js`).matchAll(/^ {2}"([^"]+)":/gm)].map((match) => match[1]);
    assert.equal(written.length, Object.keys(own).length, `${code}: 두 번 적은 키`);
  }
});

test("사전: 번역하지 않고 남긴 영어 문장이 없다", () => {
  // 두 낱말 이상인 영어가 그대로면 번역을 잊은 것이다. 이름은 예외로 적는다.
  const names = new Set(["tab.board", "error.format", "error.short", "error.replyDetail", "stamp.commit", "guardrails.workflow.block.line"]);
  const words = (text) => text.replace(/\{\w+\}/g, "").match(/[A-Za-z]{2,}/g) ?? [];
  for (const code of others) assert.deepEqual(Object.keys(en).filter((key) => !names.has(key) && words(en[key]).length > 1 && dictionaries[code][key] === en[key]), [], code);
  for (const [code, script] of [["ko", /\p{Script=Hangul}/u], ["ja", /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u], ["zh-CN", /\p{Script=Han}/u], ["zh-TW", /\p{Script=Han}/u]]) {
    assert.deepEqual(Object.keys(en).filter((key) => !/^stampRound\.R|^error\.(?:format|short|replyDetail)$|^guardrails\.workflow\.block\.line$/.test(key) && !script.test(dictionaries[code][key])), [], code);
  }
});

test("독일어: 읽는 사람을 언제나 du 로 부른다", () => {
  // 문장 첫머리의 Sie 는 "그들" 일 수도 있지만, 사전에는 그런 문장이 없다. Ihr·Ihnen 은 존칭이다.
  const formal = /\b(?:Sie|Ihnen|Ihr(?:e[mnrs]?)?)\b/;
  assert.deepEqual(Object.entries(dictionaries.de).filter(([, text]) => formal.test(text)), []);
  for (const file of ["../engine/src/hub/workflow/messages.json", "../plugins/verify-harness/scripts/hub-workflow-messages.json"]) assert.doesNotMatch(JSON.stringify(JSON.parse(fs.readFileSync(new URL(file, import.meta.url), "utf8")).de), formal, file);
});

/** 화면 코드가 쓰는 키. `group` 은 label("group", …) 처럼 실행할 때 이름이 정해지는 묶음이다. */
function usedKeys() {
  const keys = new Set([...read("ui/index.html").matchAll(/data-i18n(?:-[\w-]+)?="([^"]+)"/g)].map((match) => match[1]));
  const groups = new Set();
  for (const name of VIEWS) {
    const text = read(`ui/${name}`);
    for (const [, key] of text.matchAll(/\btr?\(\s*"([^"]+)"/g)) keys.add(key);
    for (const [, key] of text.matchAll(/\btrn\(\s*"([^"]+)"/g)) { keys.add(`${key}.one`); keys.add(`${key}.other`); }
    for (const [, group] of text.matchAll(/\b(?:label|named)\(\s*"([^"]+)"/g)) groups.add(group);
  }
  return { keys, groups };
}

test("쓰는 키는 모두 사전에 있고, 사전에 쓰지 않는 키가 없다", () => {
  const { keys, groups } = usedKeys();
  assert.ok(keys.size > 200, String(keys.size));
  assert.deepEqual([...keys].filter((key) => !Object.hasOwn(en, key)), []);
  const entries = Object.keys(en);
  assert.deepEqual([...groups].filter((group) => !entries.some((key) => key.startsWith(`${group}.`))), []);
  assert.deepEqual(entries.filter((key) => !keys.has(key) && ![...groups].some((group) => key.startsWith(`${group}.`))), []);
});

test("서버가 보내는 이름: 상태·종류·이벤트·오류 코드에 모두 번역이 있다", () => {
  const errors = read("error.rs");
  const names = (group, list) => {
    assert.ok(list.length > 1, group);
    assert.deepEqual(list.filter((name) => !Object.hasOwn(en, `${group}.${name}`)), [], group);
  };
  const schema = (column) => [...read("schema.rs").match(new RegExp(`\\b${column} IN \\(([^)]+)\\)`))[1].matchAll(/'([^']*)'/g)].map((match) => match[1]);
  names("nodeKind", schema("kind"));
  names("nodeGroup", schema("kind"));
  names("nodeAdd", schema("kind"));
  names("specStatus", ["draft", "review", "approved", "archived"]);
  names("status", ["Todo", "InProgress", "R1Review", "R1Fix", "R2Pass", "Done", "Canceled"]);
  names("claimMode", schema("mode"));
  names("verdict", schema("verdict"));
  names("resolution", schema("resolution_action").filter(Boolean));
  names("event", read("ui/app.js").match(/const EVENT_KINDS = \[([^\]]+)\]/)[1].match(/[a-z]+(?:\.[a-z]+)?/g));
  names("error", [...errors.matchAll(/Self::\w+(?: \{ \.\. \}|\(_\)) => "(\w+)"/g), ...read("server.rs").matchAll(/Self::\w+ => \(\d+, "(\w+)"\)/g)].map((match) => match[1]));
  const sections = [...read("brief.rs").matchAll(/const (?:EXTRAS|CONTEXT): &\[&str\] = &\[([^\]]+)\]/g)].flatMap((match) => match[1].match(/\w+/g));
  names("briefSection", sections);
});

test("정적 자산: 모두 800줄 이하이며 구문이 맞다", () => {
  for (const name of fs.readdirSync(path.join(HUB, "ui"), { recursive: true }).filter((name) => name !== "locales")) {
    const text = read(`ui/${name}`);
    assert.ok(text.split("\n").length <= 800, name);
    if (!name.endsWith(".js")) continue;
    const run = spawnSync(process.execPath, ["--input-type=module", "--check"], { input: text, encoding: "utf8" });
    assert.equal(run.status, 0, `${name}\n${run.stderr}`);
  }
});

test("정적 자산: 외부 주소와 HTML 문자열 삽입이 없다", () => {
  const ui = fs.readdirSync(path.join(HUB, "ui"), { recursive: true }).map((name) => name.replaceAll("\\", "/")).filter((name) => name !== "locales");
  const scripts = ui.filter((name) => name.endsWith(".js"));
  for (const name of ui) {
    const text = read(`ui/${name}`);
    assert.equal(text.match(/(?:https?:)?\/\/[\w-]+\.[\w.-]+|@import|\burl\(/)?.[0], undefined, `${name}: 외부 자원`);
    assert.equal(text.match(/\.(?:innerHTML|outerHTML|srcdoc)\b|insertAdjacentHTML|document\.write|DOMParser|createContextualFragment|\beval\(|new Function/)?.[0], undefined, `${name}: 비안전 삽입`);
  }
  const html = read("ui/index.html");
  assert.match(html, /<meta name="dotskills-token" content="__DOTSKILLS_TOKEN__">/);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)|\son\w+=|\sstyle=/i, "인라인 스크립트·스타일은 CSP 가 막는다");
  const served = new Set(["/assets/styles.css", ...scripts.map((name) => `/assets/${name}`)]);
  for (const [, url] of html.matchAll(/(?:src|href)="(\/[^"]+)"/g)) assert.ok(served.has(url), url);
  const frames = read("ui/artifacts.js").match(/h\("iframe"[^)]*/g);
  assert.equal(frames.length, 1);
  assert.match(frames[0], /sandbox: "allow-scripts", referrerpolicy: "no-referrer"/);
});

test("이벤트 종류: 서버가 내는 종류를 화면이 모두 듣는다", () => {
  const kinds = fs.readdirSync(HUB).filter((name) => name.endsWith(".rs"))
    .flatMap((name) => [...fs.readFileSync(path.join(HUB, name), "utf8").matchAll(/"((?:spec|issue|claim|stamp|artifact|constraint|conflict|linear)\.[a-z]+|checkpoint)"/g)].map((match) => match[1]));
  const heard = new Set(read("ui/app.js").match(/const EVENT_KINDS = \[([^\]]+)\]/)[1].match(/[a-z.]+/g));
  assert.ok(kinds.length > 15);
  assert.deepEqual([...new Set(kinds)].filter((kind) => !heard.has(kind)), []);
});

test("BCP 47 태그를 공식 언어로 잇는다", () => {
  const cases = {
    "zh-Hant-HK": "zh-TW", "zh-Hant": "zh-TW", "zh-TW": "zh-TW", "zh-HK": "zh-TW", "zh-MO": "zh-TW", "zh_TW": "zh-TW", "ZH-hant": "zh-TW",
    "zh-CN": "zh-CN", "zh-Hans": "zh-CN", "zh-Hans-HK": "zh-CN", "zh-SG": "zh-CN", zh: "zh-CN",
    "ko-KR": "ko", ja: "ja", "es-419": "es", "fr-CA": "fr", "de-AT": "de", "en-GB": "en", "pt-BR": undefined, kok: undefined, "": undefined,
  };
  for (const [tag, expected] of Object.entries(cases)) assert.equal(matchLocale(tag), expected, tag);
});

test("처음 언어: 저장한 값, 브라우저 언어 순서, 영어", () => {
  const first = (setup) => { Object.assign(browser, { languages: [], language: undefined, stored: new Map(), blocked: false }, setup); return resolveInitialLocale(); };
  const saved = (value) => new Map([["dotskills.hub.lang", value]]);
  assert.equal(first({ stored: saved("fr"), languages: ["ko-KR"] }), "fr");
  assert.equal(first({ stored: saved("xx"), languages: ["ko-KR"] }), "ko", "모르는 값은 무시한다");
  assert.equal(first({ languages: ["pt-BR", "zh-Hant-HK", "en"] }), "zh-TW", "지원하는 첫 언어");
  assert.equal(first({ languages: undefined, language: "de-CH" }), "de");
  assert.equal(first({ languages: ["pt-BR"] }), "en");
  assert.equal(first({ blocked: true, languages: ["ja-JP"] }), "ja", "저장소가 막혀도 오류가 없다");
});

test("언어 바꾸기: 글·html lang·저장·이벤트가 함께 바뀌고, 마지막에 고른 언어가 남는다", async () => {
  Object.assign(browser, { stored: new Map(), blocked: false, events: [] });
  await setLocale("ko");
  assert.deepEqual([i18n.locale(), browser.html.lang, browser.stored.get("dotskills.hub.lang"), browser.events], ["ko", "ko", "ko", [["hub:locale-changed", "ko"]]]);
  assert.equal(t("action.newSpec"), dictionaries.ko["action.newSpec"]);
  await Promise.all([setLocale("ja"), setLocale("en")]);
  assert.equal(i18n.locale(), "en", "늦게 온 사전이 덮어쓰지 않는다");
  browser.blocked = true;
  await setLocale("de");
  assert.equal(browser.html.lang, "de", "저장하지 못해도 바뀐다");
  await assert.rejects(setLocale("../app"), /Unsupported locale/);
  assert.equal(i18n.locale(), "de");
});

test("글 만들기: 값 끼우기, 복수형, 숫자, 모르는 이름", async () => {
  browser.blocked = false;
  await setLocale("en");
  assert.equal(t("node.passed", { done: 1, total: number(1200) }), "1 of 1,200 passed");
  assert.equal(t("node.deleteNamed", { title: "{title} $& <b>" }), "Delete {title} $& <b>", "끼운 글은 다시 해석하지 않는다");
  assert.equal(t("no.such.key"), "no.such.key");
  assert.deepEqual([0, 1, 2].map((count) => trn("specs.nodes", count)()), ["0 nodes", "1 node", "2 nodes"]);
  assert.deepEqual([label("status", "R1Fix")(), label("status", "Later")(), label("status", "constructor")()], ["R1 fix", "Later", "constructor"]);
  const live = trn("specs.nodes", 0);
  await setLocale("fr");
  assert.equal(live(), "0 bloc", "프랑스어는 0 이 단수다");
});

/** 서버가 영어로 적는 말. 다른 언어의 화면에 하나라도 나오면 번역을 거치지 않은 것이다. */
const BOILERPLATE = /contradicts|overlaps|owned by|cannot|must|needs an?|claims released|changed files|no commit|\b(?:added|updated|deleted|proposed|created|pass|fail)\b|->|only in|shared:|InProgress/;

test("서버의 까닭: 오류의 reason 마다 글이 있고, 코드는 제목만으로 충분하거나 설명이 있다", () => {
  const errors = read("error.rs");
  const reasons = [...errors.matchAll(/=> \(?"([a-z0-9_]+)"/g)].map((match) => match[1]);
  const codes = [...errors.match(/fn code[\s\S]+?\n    \}/)[0].matchAll(/=> "(\w+)"/g)].map((match) => match[1]);
  const named = reasons.filter((name) => !codes.includes(name));
  assert.ok(named.length > 15 && codes.length > 15);
  assert.deepEqual(named.filter((name) => !Object.hasOwn(en, `errorDetail.${name}`)), []);
  // 값으로 글을 만들거나, 데이터베이스·운영체제가 낸 말이라 그대로 보여 주는 코드.
  const elsewhere = new Set(["claim_conflict", "cycle_detected", "not_found", "proof_required", "invalid_path", "invalid_input", "io_error", "db_error"]);
  const titleOnly = read("ui/messages.js").match(/TITLE_ONLY = new Set\(\[([^\]]+)\]/)[1].match(/\w+/g);
  assert.deepEqual(codes.filter((code) => !elsewhere.has(code) && !titleOnly.includes(code) && !Object.hasOwn(en, `errorDetail.${code}`)), []);
  assert.deepEqual(titleOnly.filter((code) => !Object.hasOwn(en, `error.${code}`)), []);
});

test("서버의 말: 이벤트·충돌·오류·개정 메모를 여덟 언어로 바꾸고, 모르는 글은 그대로 둔다", async () => {
  browser.blocked = false;
  const say = (message) => (typeof message === "function" ? message() : message);
  const clash = { sourceText: "S", ruleKind: "Invariant", ruleId: "NODE-5", ruleText: "R" };
  const held = { requested_pattern: "src/*", conflicting_pattern: "src/a.rs", conflicting_agent: "agent-a", conflicting_issue_id: "HUB-1" };
  const events = [
    { kind: "issue.status", summary: "Todo -> InProgress", payload: { from: "Todo", to: "InProgress" } },
    { kind: "stamp.recorded", summary: "R2Pass pass", payload: { stage: "R2Pass", verdict: "pass" } },
    { kind: "stamp.recorded", summary: "DoneProof fail", payload: { stage: "DoneProof", verdict: "fail" } },
    { kind: "constraint.added", summary: "Constraint added: T", payload: { nodeKind: "Constraint", change: "added" } },
    { kind: "spec.updated", summary: "Invariant deleted: T", payload: { nodeKind: "Invariant", change: "deleted" } },
    { kind: "claim.conflict", summary: "src/* overlaps src/a.rs owned by agent-a for HUB-1", payload: held },
    { kind: "claim.released", summary: "2 claims released", payload: { count: 2 } },
    { kind: "checkpoint", summary: "no commit, 3 changed files", payload: { headSha: "", dirtyFiles: ["a", "b"], dirtyFilesOmitted: 1, note: "" } },
    { kind: "conflict.detected", summary: "\"S\" contradicts Invariant NODE-5 \"R\"", payload: { clash } },
    { kind: "conflict.resolved", summary: "\"S\" contradicts Invariant NODE-5 \"R\"", payload: { clash } },
  ];
  const errors = [
    { code: "invalid_transition", from: "Todo", to: "Done" }, { code: "proof_required", reason: "needs_r2_pass", issueId: "HUB-1", to: "R2Pass" },
    { code: "claim_conflict", conflict: held }, { code: "open_rule_conflict", specId: "SPEC-2", conflictIds: ["CONF-1", "CONF-2"] },
    { code: "invalid_input", reason: "empty_field", field: "title" }, { code: "invalid_path", reason: "path_absolute", path: "/etc" },
    { code: "still_contradicts", conflictId: "CONF-1", nodeId: "NODE-5" }, { code: "artifact", reason: "artifact_too_large", maxBytes: 1000 },
  ].map((error) => ({ ...error, message: "server cannot" }));
  for (const code of SUPPORTED_LOCALES) {
    await setLocale(code);
    const shown = [...events.map((event) => say(eventText(event))), ...errors.map((error) => say(errorDetail(error))),
      say(clashText(clash, "raw")), say(comparison({ specId: "SPEC-1", shared: ["a"], onlyProposed: ["b"], onlyExisting: ["c"] })),
      ...["created", "proposed"].map((note) => say(revisionNote({ note, version: 1, nodeEdited: null }))),
      ...["added", "updated", "deleted"].map((change) => say(revisionNote({ note: `NODE-3 ${change}`, version: 2, nodeEdited: { nodeId: "NODE-3", change } })))];
    for (const text of shown) assert.ok(text && !/\{\w+\}|undefined|server cannot/.test(text), `${code}: ${text}`);
    if (code !== "en") for (const text of shown) assert.doesNotMatch(text.replaceAll(/R2Pass|DoneProof/g, ""), BOILERPLATE, code);
  }
  await setLocale("ko");
  assert.equal(say(eventText(events[0])), "할 일 → 진행 중");
  assert.equal(say(eventText(events[1])), "R2 통과");
  assert.equal(say(eventText(events[3])), "제약 추가: T");
  assert.equal(say(clashText(clash, "raw")), "“S” 내용이 불변 조건 NODE-5 “R”에 어긋납니다");
  // 사람이 쓴 글, 모르는 종류, 꼴이 다른 값
  for (const event of [{ kind: "agent.log", summary: "Todo -> Done" }, { kind: "issue.status", summary: "by hand", payload: null }, { kind: "checkpoint", summary: "note", payload: { dirtyFiles: 3 } }, { kind: "constructor", summary: "x", payload: [] }, { kind: "conflict.detected", summary: "by hand", payload: {} }]) assert.equal(say(eventText(event)), event.summary);
  assert.equal(say(errorDetail({ code: "db_error", message: "disk full" })), "disk full");
  assert.equal(say(errorDetail({ code: "invalid_path", reason: "path_absolute", message: "old server" })), "old server", "값이 빠지면 서버의 말을 쓴다");
  assert.equal(errorDetail({ code: "busy", message: "database is locked" }), undefined);
  assert.equal(say(revisionNote({ note: "created by me", version: 1, nodeEdited: null })), "created by me");
  assert.equal(say(errorDetail({ code: "bad_request", reason: "guardrails_too_many_paths", maxPaths: 200, count: 201, message: "old" })), "경로는 200개까지 저장할 수 있는데 201개가 됩니다. 필요 없는 경로를 먼저 지우세요");
  assert.equal(errorDetail({ code: "bad_request", message: "invalid JSON body" }), undefined);
  assert.equal(say(comparison({ diffSummary: "by hand" })), "by hand");
});

test("개정 메모: 사람의 글은 서버의 말과 같아도 옮기지 않는다", async () => {
  await setLocale("ko");
  const say = (message) => (typeof message === "function" ? message() : message);
  // 서버가 스스로 적는 "created"·"proposed" 는 첫 버전뿐이다. 사람의 메모는 버전을 올리며 남는다.
  for (const note of ["proposed", "created"]) {
    assert.notEqual(say(revisionNote({ note, version: 1, nodeEdited: null })), note);
    assert.equal(say(revisionNote({ note, version: 2, nodeEdited: null })), note);
  }
  // 블록을 고쳐 남긴 메모는 서버가 표시한 것만 옮긴다.
  for (const code of others) {
    await setLocale(code);
    for (const change of ["added", "updated", "deleted"]) {
      const note = `NODE-1 ${change}`;
      for (const nodeEdited of [null, undefined]) assert.equal(say(revisionNote({ note, version: 2, nodeEdited })), note, code);
      assert.equal(say(revisionNote({ note, version: 2, nodeEdited: { nodeId: "NODE-1", change } })), t(`revisionNote.${change}`, { id: "NODE-1" }), code);
    }
  }
});

test("실제 서버: 사전 여덟 개를 그대로 내주고 경로 벗어나기는 404", { skip: !ENGINE && "DOTSKILLS_HUB_LIVE_ENGINE 이 필요하다", timeout: 60_000 }, async (context) => {
  const root = createTempDir("dotskills-hub-i18n-");
  const server = spawn(ENGINE, ["hub", "serve", "--port", "0", "--no-open", "--root", root], { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
  context.after(async () => { const exited = once(server, "exit"); server.kill(); await exited; removeTempDir(root); });
  const [line] = await once(createInterface({ input: server.stdout }), "line");
  const port = Number(new URL(line.replace("dotskills hub: ", "")).port);
  const { request } = await import("node:http");
  // fetch 는 `..` 를 미리 접으므로 적은 경로 그대로 보낸다.
  const get = (target) => new Promise((resolve, reject) => {
    request({ host: "127.0.0.1", port, path: target }, async (response) => resolve({ status: response.statusCode, type: response.headers["content-type"], csp: response.headers["content-security-policy"], body: Buffer.concat(await response.toArray()).toString() })).on("error", reject).end();
  });
  for (const code of SUPPORTED_LOCALES) {
    const reply = await get(`/assets/locales/${code}.js`);
    assert.deepEqual([reply.status, reply.type, reply.body === read(`ui/locales/${code}.js`)], [200, "text/javascript; charset=utf-8", true], code);
  }
  for (const target of ["pt.js", "en", "EN.js", "", "../app.js", "..%2Fapp.js", "..%2f..%2f..%2fserver.rs", "%2e%2e/app.js", "..%5capp.js", "en.js/x"]) assert.equal((await get(`/assets/locales/${target}`)).status, 404, target);
  const index = await get("/");
  assert.match(index.csp, /^default-src 'none'; script-src 'self';/);
  assert.match(index.body, /<select id="hub-lang-select"/);
  assert.doesNotMatch(index.body, /<script(?![^>]*\bsrc=)/);
});
