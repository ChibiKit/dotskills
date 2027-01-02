// node --test plugins/decision-memory/tests/i18n.test.mjs
// 출력 언어: 영어가 기본이고 DOTSKILLS_LANG·시스템 로케일이 한국어일 때만 한국어다. 훅의 글은 엔진과 같아야 해서 언제나 한국어다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createTranslator, incompleteKeys, resolveLang, wantsHelp } from "../lib/locale.mjs";
import { MESSAGES } from "../lib/messages.mjs";

const PLUGIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), HANGUL = /[가-힣]/;
const LOCALE_VARS = ["DOTSKILLS_LANG", "LC_ALL", "LC_MESSAGES", "LANG"];

function box(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dm-i18n-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => ![...LOCALE_VARS, "DM_DB", "DOTSKILLS_HOME", "DUALTRACK_CODEX"].includes(name.toUpperCase())));
  return (script, args, locale, input) => {
    const r = spawnSync(process.execPath, [path.join(PLUGIN, script), ...args], { cwd: home, env: { ...clean, HOME: home, USERPROFILE: home, DOTSKILLS_HOME: path.join(home, ".dotskills"), ...locale }, encoding: "utf8", input, windowsHide: true });
    return { code: r.status, text: r.stdout + r.stderr };
  };
}

test("언어는 DOTSKILLS_LANG, LC_ALL, LC_MESSAGES, LANG, 운영체제 순으로 정한다", () => {
  for (const [env, system, want] of [
    [{}, "ko-KR", "ko"], [{}, "en-US", "en"], [{}, "de-DE", "en"],
    [{ LANG: "C.UTF-8" }, "ko-KR", "en"], [{ LANG: "ko_KR.UTF-8" }, "en-US", "ko"],
    [{ LC_ALL: "en_US.UTF-8", LANG: "ko_KR.UTF-8" }, "ko-KR", "en"], [{ LC_ALL: "", LANG: "ko" }, "en-US", "ko"],
    [{ DOTSKILLS_LANG: "en", LC_ALL: "ko_KR.UTF-8" }, "ko-KR", "en"], [{ DOTSKILLS_LANG: "KO-kr", LANG: "C" }, "en-US", "ko"],
    [{ DOTSKILLS_LANG: "fr", LANG: "ko" }, "ko-KR", "en"], [{ DOTSKILLS_LANG: "kok" }, "ko-KR", "en"],
  ]) assert.equal(resolveLang(env, () => system), want, JSON.stringify([env, system]));
});

test("카탈로그에 빠진 번역이 없고, 모르는 키와 언어는 안전하게 넘어간다", () => {
  assert.deepEqual(incompleteKeys(MESSAGES), []);
  assert.deepEqual(Object.entries(MESSAGES).filter(([, { en }]) => HANGUL.test(en)).map(([key]) => key), []);
  const sample = { both: { en: "Hi {name}", ko: "안녕 {name}" }, half: { en: "only" }, hole: { en: "{a}", ko: "{b}" } }, say = createTranslator(sample);
  assert.deepEqual(incompleteKeys(sample), ["half", "hole"]);
  assert.deepEqual([say("both", { name: "$&" }, "ko"), say("half", {}, "ko"), say("none", {}, "en"), say("toString", {}, "en"), say("both", {}, "fr")], ["안녕 $&", "only", "none", "toString", "Hi {name}"]);
});

test("코드가 부르는 키는 모두 카탈로그에 있다", () => {
  const source = ["lib", "scripts"].flatMap((dir) => fs.readdirSync(path.join(PLUGIN, dir)).map((name) => fs.readFileSync(path.join(PLUGIN, dir, name), "utf8"))).join("\n");
  const used = [...source.matchAll(/(?:\bt|new DmError)\('([\w.]+)'/g)].map(([, key]) => key);
  assert.ok(used.length > 60);
  assert.deepEqual(used.filter((key) => !Object.hasOwn(MESSAGES, key)), []);
});

test("dm 은 영어 환경에서 영어로, 한국어 환경에서 한국어로 말한다", (t) => {
  const run = box(t), dm = (locale, ...args) => run("scripts/dm.mjs", args, locale);
  const calls = [
    [["--help"], 0, /add decision/, /질의/], [["bogus"], 2, /Unknown command/, /올바르지 않습니다: bogus/], [["search", "x", "--nope", "1"], 2, /Unknown option.*--nope/, /옵션 값이.*--nope/],
    [["search"], 2, /Wrong number of arguments/, /인자가/], [["add", "decision"], 1, /The text is required/, /내용을 입력/], [["supersede", "--old", "9", "--text", "x"], 1, /no active decision to replace/, /대체할 활성 결정이/],
    [["brief", "--max-bytes", "3"], 1, /at least 200/, /200 이상/], [["add", "correction", "--text", "x"], 1, /exactly one of --enforce/, /하나만 지정/],
  ];
  for (const [args, code, en, ko] of calls) for (const [locale, want] of [[{ DOTSKILLS_LANG: "en" }, en], [{ LANG: "C.UTF-8" }, en], [{ DOTSKILLS_LANG: "ko", LANG: "C" }, ko]]) {
    const r = dm(locale, ...args), name = `${args.join(" ")} ${JSON.stringify(locale)}`;
    assert.equal(r.code, code, `${name}: ${r.text}`);
    assert.match(r.text, want, name);
    assert.equal(HANGUL.test(r.text), want === ko, `${name}: ${r.text}`);
  }
  assert.equal(dm({}, "-h").code, 0);
  assert.equal(dm({}, "add", "-h").code, 0);

  assert.equal(dm({}, "add", "decision", "--text", "Never force push", "--grade", "critical").code, 0);
  const brief = dm({ DOTSKILLS_LANG: "en" }, "brief").text;
  assert.match(brief, /^## Decision memory[\s\S]*### Decisions already made\n- #1 \S+ \[critical\] Never force push\nSearch: [\s\S]*Showing 1 of 1/);
  assert.doesNotMatch(brief, HANGUL);
  assert.match(dm({ DOTSKILLS_LANG: "ko" }, "brief").text, /^## 결정 기억[\s\S]*\[치명\] Never force push/);
});

test("도움말 표시와 검색어를 가른다: search 뒤의 -h 와 -- 뒤의 글은 언제나 검색어다", (t) => {
  for (const [line, want] of [["--help", true], ["-h", true], ["add -h", true], ["add decision --text --help", true], ["search --help", true], ["search x --help", true],
    ["search -h", false], ["search x -h", false], ["--db -h", false], ["add decision --text -h", false], ["search -- --help", false], ["search -- -h", false], ["-- --help", false], ["", false]]) {
    assert.equal(wantsHelp(line.split(" ").filter(Boolean)), want, line);
  }
  const run = box(t), dm = (...args) => run("scripts/dm.mjs", args, { DOTSKILLS_LANG: "en" });
  for (const text of ["use -h for short help", "use --help for long help"]) assert.equal(dm("add", "decision", "--text", text).code, 0);
  const found = (...args) => { const r = dm("search", ...args); assert.equal(r.code, 0, `${args.join(" ")}: ${r.text}`); return JSON.parse(r.text).map((row) => row.text); };
  assert.ok(found("-h").includes("use -h for short help"));
  assert.ok(found("--limit", "5", "-h").includes("use -h for short help"));
  assert.ok(found("--limit", "5", "--", "-h").includes("use -h for short help"));
  assert.ok(found("--", "--help").includes("use --help for long help"));
  assert.match(dm("search", "--help").text, /^dm <command>/);
  assert.deepEqual([dm("search", "--").code, dm("search", "--", "a", "b").code], [2, 2]);
});

test("안내·가져오기·백업 명령도 같은 규칙을 따른다", (t) => {
  const run = box(t);
  for (const [script, args, en, ko] of [
    ["dm-guide.mjs", ["print", "--agent", "codex"], /To record a decision/, /결정 기록 틀/], ["dm-guide.mjs", ["print", "--agent", "x"], /Unknown agent/, /알 수 없는 agent/],
    ["dm-import.mjs", [], /^Error: Give a file/, /^오류: 파일을/], ["dm-maintain.mjs", ["nope"], /command is not valid/, /명령이 올바르지/], ["dm-backup.mjs", ["run"], /run requires --db/, /--db 가 필요/],
  ]) {
    const english = run(`scripts/${script}`, args, { DOTSKILLS_LANG: "en" }).text;
    assert.match(english, en);
    assert.doesNotMatch(english, HANGUL);
    assert.match(run(`scripts/${script}`, args, { DOTSKILLS_LANG: "ko" }).text, ko);
  }
});

test("훅이 넣는 글은 영어 환경에서도 엔진과 같은 한국어다", (t) => {
  const run = box(t);
  run("scripts/dm.mjs", ["add", "decision", "--text", "deploy only on Friday"], {});
  const input = JSON.stringify({ hook_event_name: "SessionStart", session_id: "s", source: "startup" });
  assert.match(run("hooks-handlers/on-session.mjs", [], { DOTSKILLS_LANG: "en" }, input).text, /## 결정 기억/);
});
