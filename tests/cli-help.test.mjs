// node --test tests/cli-help.test.mjs
// 모든 명령의 --help 는 0, 모르는 명령과 옵션은 2. 엔진이 낸 종료 코드 2 를 "엔진 없음" 으로 읽지 않는다. 글은 영어가 기본이고 한국어 환경에서만 한국어다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { HELP } from "../scripts/lib/cli-help.mjs";
import { incompleteKeys, MESSAGES } from "../scripts/lib/cli-i18n.mjs";
import { ROOT, sandbox, write } from "./support/hook-sandbox.mjs";

const CLI = path.join(ROOT, "scripts", "cli.mjs"), HANGUL = /[가-힣]/;
const LOCALE_VARS = ["DOTSKILLS_LANG", "LC_ALL", "LC_MESSAGES", "LANG"];
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), "utf8");

/** 여러 호출을 함께 띄운다. 결과는 부른 순서대로다. */
const runAll = (calls, { env, cwd }) => Promise.all(calls.map(({ args, locale = { DOTSKILLS_LANG: "en" } }) => new Promise((resolve, reject) => {
  const clean = Object.fromEntries(Object.entries(env).filter(([name]) => !LOCALE_VARS.includes(name.toUpperCase())));
  const child = spawn(process.execPath, [CLI, ...args], { env: { ...clean, ...locale }, cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  let out = "", err = "";
  child.stdout.setEncoding("utf8").on("data", (part) => { out += part; });
  child.stderr.setEncoding("utf8").on("data", (part) => { err += part; });
  child.on("error", reject).on("close", (code) => resolve({ name: args.join(" "), code, out, err }));
})));

const HELP_CALLS = [[], ["install"], ["uninstall"], ["doctor"], ["instructions"], ["worker"], ["hub"], ["hub", "spec"], ["hub", "issue"], ["hub", "node"], ["hub", "serve"], ["context"], ["tmp-clean"], ["map"], ["map", "check"],
  ["guide"], ["test-affected"], ["eval-gate"], ["dm"], ["enable"], ["disable"], ["migrate"], ["hook-mode"]];

test("모든 명령의 --help 와 -h 는 엔진이 없어도 같은 사용법을 내고 0 으로 끝난다", () => sandbox(async ({ env, work, dot }) => {
  const options = { env: { ...env, DOTSKILLS_ENGINE: path.join(work, "no-engine") }, cwd: work };
  const long = await runAll(HELP_CALLS.map((args) => ({ args: [...args, "--help"] })), options), short = await runAll(HELP_CALLS.map((args) => ({ args: [...args, "-h"] })), options);
  long.forEach((r, index) => {
    assert.deepEqual([r.code, r.err], [0, ""], r.name);
    assert.match(r.out, index === 0 || r.name.startsWith("dm") ? /^(?:dotskills|dm) <command>/ : /dotskills \w/, r.name);
    assert.doesNotMatch(r.out, HANGUL, r.name);
    assert.deepEqual([short[index].code, short[index].out], [0, r.out], short[index].name);
  });
  const [bare] = await runAll([{ args: [] }], options);
  assert.deepEqual([bare.code, bare.out], [0, long[0].out]);
  assert.equal(new Set(["hub --help", "hub spec --help", "hub issue --help", "hub node --help"].map((name) => long.find((r) => r.name === name).out)).size, 4, "묶음마다 제 도움말이 있다");
  assert.equal(fs.existsSync(dot), false, "도움말은 아무것도 쓰지 않는다");
}));

test("지우는 명령에 --help 를 더하면 지우지 않고 도움말만 낸다", () => sandbox(async ({ env, work, dot }) => {
  write(path.join(dot, "state", "install-manifest.json"), { version: 1, files: [], hooks: [] });
  const [r] = await runAll([{ args: ["uninstall", "--purge-data", "--help"] }], { env, cwd: work });
  assert.equal(r.code, 0);
  assert.match(r.out, /^dotskills uninstall/);
  assert.ok(fs.existsSync(path.join(dot, "state", "install-manifest.json")));
}));

test("모르는 명령과 옵션은 모두 2 로 끝나고 무엇이 틀렸는지 말한다", () => sandbox(async ({ env, work }) => {
  const cases = [
    [["nope"], /Unknown command: nope/], [["--nope"], /Unknown command: --nope/],
    ...["install", "uninstall", "doctor", "instructions", "worker", "guide", "eval-gate", "test-affected", "migrate", "enable", "disable", "hook-mode"].map((name) => [[name, "--nope"], /Unknown option: --nope/]),
    [["install", "stray"], /Unknown argument: stray/], [["install", "--with"], /--with needs a value/],
    [["hub"], /dotskills hub needs one of: init, spec/], [["hub", "nope"], /dotskills hub needs one of/], [["hub", "node"], /dotskills hub needs one of/], [["hub", "spec"], /dotskills hub spec needs one of: create/],
    [["hub", "issue", "nope"], /dotskills hub issue needs one of/], [["hub", "spec", "list", "--nope"], /Unknown option: --nope/], [["hub", "serve", "--nope"], /Unknown option: --nope/], [["hub", "issue", "list", "--status"], /--status needs a value/],
    [["context"], /dotskills context needs one of/], [["context", "stats", "--nope"], /Unknown option: --nope/], [["map", "nope"], /dotskills map needs one of/], [["map", "check", "--nope"], /Unknown option: --nope/],
    [["dm", "nope"], /Unknown command.*nope/], [["dm", "search", "x", "--nope", "1"], /Unknown option.*--nope/],
  ];
  const results = await runAll(cases.map(([args]) => ({ args })), { env: { ...env, DOTSKILLS_ENGINE: path.join(work, "no-engine") }, cwd: work });
  results.forEach((r, index) => {
    assert.equal(r.code, 2, `${r.name}: ${r.err}`);
    assert.match(r.err, cases[index][1], r.name);
    assert.match(r.err, /^(?:dotskills|dm) <command>/m, r.name);
    assert.doesNotMatch(r.err, HANGUL, r.name);
  });
}));

test("엔진이 없어도 map·tmp-clean 의 모르는 옵션은 2 로 끝난다", () => sandbox(async ({ env, work }) => {
  const cases = [
    [["tmp-clean", "--nope"], /Unknown option: --nope/], [["tmp-clean", "-x"], /Unknown option: -x/], [["tmp-clean", "stray"], /Unknown argument: stray/], [["tmp-clean", "--days"], /--days needs a value/],
    [["tmp-clean", "--dry-run", "--list-prefixes"], /Unknown option: --list-prefixes/], [["tmp-clean", "--check-protect"], /Unknown option: --check-protect/],
    [["map", "index", "--nope"], /Unknown option: --nope/], [["map", "index", "--json"], /Unknown option: --json/], [["map", "index", "-x"], /Unknown option: -x/], [["map", "index", "stray"], /Unknown argument: stray/],
    [["map", "query", "word", "--nope"], /Unknown option: --nope/], [["map", "query", "-x"], /Unknown option: -x/], [["map", "query", "word", "--limit"], /--limit needs a value/],
  ];
  const results = await runAll(cases.map(([args]) => ({ args })), { env: { ...env, DOTSKILLS_ENGINE: path.join(work, "no-engine") }, cwd: work });
  results.forEach((r, index) => { assert.equal(r.code, 2, `${r.name}: ${r.err}`); assert.match(r.err, cases[index][1], r.name); });
}));

/** 받은 인자를 그대로 적는 엔진 대역. */
const ECHO = "console.log(JSON.stringify(process.argv.slice(2)));\n";

test("context·hub 는 -x 와 남는 낱말을 엔진에 넘기지 않고 2 로 거절한다", () => sandbox(async ({ env, work }) => {
  for (const name of ["context", "hub"]) write(path.join(work, name), ECHO);
  const bad = [["context", "stats", "-x"], ["context", "stats", "stray"], ["context", "stats", "--json", "-x"], ["context", "prune", "-x"], ["context", "hook", "stray"], ["hub", "spec", "list", "-x"]];
  for (const r of await runAll(bad.map((args) => ({ args })), { env: { ...env, DOTSKILLS_ENGINE: process.execPath }, cwd: work })) {
    assert.deepEqual([r.code, r.out], [2, ""], r.name);
    assert.match(r.err, /^Unknown (?:option: -x|argument: stray)/, r.name);
  }
}));

test("엔진이 받는 호출은 인자 그대로 넘긴다. 검색어는 -h 나 -x 여도 검색어다", () => sandbox(async ({ env, work }) => {
  for (const name of ["context", "map", "tmp-clean", "hub"]) write(path.join(work, name), ECHO);
  const good = [["context", "search", "-h"], ["context", "search", "-x", "two words", "--limit", "3"], ["context", "stats", "--json"], ["context", "prune", "--max-age-hours", "-1"], ["map", "query", "a", "b", "--root", ".", "--json", "--with-guide", "--limit", "2"],
    ["map", "index", "--root", ".", "--db", "x"], ["tmp-clean"], ["tmp-clean", "--list-prefixes"], ["tmp-clean", "--list-protected"], ["tmp-clean", "--check-protect", "."], ["tmp-clean", "--dry-run", "--json", "--auto", "--root", "a", "--root", "b", "--days", "3"],
    ["hub", "next", "--srpt", "--claim", "--agent", "a"], ["hub", "recall", "--query", "words", "--top", "2"], ["hub", "pregate", "--issue", "HUB-1", "--repo", ".", "--base", "abc"], ["hub", "brief", "--issue", "HUB-1", "--delta", "--since", "3", "--with-recall"],
    ["hub", "guard-check", "--json", "--root", "."], ["hub", "issue", "link-spec", "HUB-1", "--spec", "SPEC-1", "--brief-hash", "h"], ["hub", "issue", "set-owns", "HUB-1", "--owns", "src/**", "--brief-hash", "h"],
    ...[["revise", "--note", "n"], ["approve"], ["add-node", "--kind", "Goal", "--title", "t"]].map(([action, ...rest]) => ["hub", "spec", action, "SPEC-1", ...rest, "--base-version", "3", "--base-nodes", "{\"N-1\":\"2026-01-01\"}"])];
  const results = await runAll(good.map((args) => ({ args })), { env: { ...env, DOTSKILLS_ENGINE: process.execPath }, cwd: work });
  results.forEach((r, index) => { assert.equal(r.code, 0, `${r.name}: ${r.err}`); assert.deepEqual(JSON.parse(r.out), good[index].slice(1), r.name); });
}));

test("잘못 쓴 명령은 Rust 훅 모드를 바꾸지 않는다", () => sandbox(async ({ env, work, dot }) => {
  const mode = path.join(dot, "state", "hook-engine");
  for (const args of [["uninstall", "--nope"], ["uninstall", "-x"], ["uninstall", "--purge-data", "stray"], ["disable", "--nope"], ["disable", "nope"], ["enable", "nope"], ["enable"], ["hook-mode", "--nope"], ["hook-mode", "js", "--nope"], ["hook-mode", "js", "-x"]]) {
    write(mode, "rust\n");
    const [r] = await runAll([{ args }], { env, cwd: work });
    assert.equal(r.code, 2, `${r.name}: ${r.err}`);
    assert.equal(fs.readFileSync(mode, "utf8"), "rust\n", r.name);
  }
}));

test("엔진이 낸 종료 코드는 그대로 전하고, 엔진을 띄우지 못했을 때만 설치를 안내한다", () => sandbox(async ({ env, work }) => {
  // node 를 엔진 자리에 둔다. 첫 인자인 명령 이름의 파일을 읽어 실행하므로, 그 파일이 정한 코드로 끝난다.
  for (const name of ["hub", "map", "context", "tmp-clean"]) write(path.join(work, name), 'console.error("engine said no"); process.exit(Number(process.env.ENGINE_CODE));\n');
  const calls = [["hub", "init"], ["map", "index"], ["context", "stats"], ["tmp-clean", "--dry-run"]].map((args) => ({ args }));
  for (const code of [0, 1, 2, 7]) for (const r of await runAll(calls, { env: { ...env, DOTSKILLS_ENGINE: process.execPath, ENGINE_CODE: String(code) }, cwd: work })) assert.deepEqual([r.code, r.err], [code, "engine said no\n"], r.name);

  const gone = path.join(work, "no-engine");
  for (const r of await runAll(calls, { env: { ...env, DOTSKILLS_ENGINE: gone }, cwd: work })) {
    assert.equal(r.code, 1, r.name);
    assert.match(r.err, /is not installed \(.*no-engine\)\. Run dotskills install/, r.name);
  }
  const broken = path.join(work, process.platform === "win32" ? "broken.exe" : "broken");
  write(broken, "not a program");
  const [r] = await runAll([calls[0]], { env: { ...env, DOTSKILLS_ENGINE: broken }, cwd: work });
  assert.equal(r.code, 1);
  assert.match(r.err, /could not be run .*Run dotskills install to replace it/);
}));

test("허브와 설치기의 옵션 목록은 엔진과 설치기의 것과 같다", async () => {
  const { HUB } = await import("../scripts/commands/engine.mjs"), { INSTALL_OPTIONS } = await import("../scripts/commands/install.mjs");
  const source = read("engine", "src", "hub", "cli.rs"), quoted = (text) => [...text.matchAll(/"([a-z][a-z0-9-]*)"/g)].map(([, name]) => name);
  const between = (from, to) => { const at = source.indexOf(from); assert.ok(at >= 0, from); return source.slice(at, source.indexOf(to, at)); };
  const flags = between("let value = match key {", "=> it"), split = flags.indexOf('=> "1"');
  assert.ok(split > 0);
  assert.deepEqual(quoted(flags.slice(0, split)).map((name) => `--${name}`).sort(), [...HUB.switches].sort());
  assert.deepEqual(quoted(flags.slice(split + 6)).map((name) => `--${name}`).sort(), [...HUB.values].sort());
  const arms = (from, to) => [...between(from, to).matchAll(/^ {8}"([a-z-]+)" =>/gm)].map(([, name]) => name).sort();
  assert.deepEqual([...arms("let value = match command {", "_ =>"), "serve", "guard-check"].sort(), Object.keys(HUB.commands).sort());
  const guard = read("engine", "src", "hub", "workflow", "mod.rs"), known = [...HUB.switches, ...HUB.values];
  assert.match(read("engine", "src", "hub", "mod.rs"), /Some\("guard-check"\) => workflow::run/);
  const asks = [...guard.slice(guard.indexOf("fn parse(args"), guard.indexOf("pub(super) fn run(")).matchAll(/"(--[a-z-]+)"/g)].map(([, name]) => name);
  assert.deepEqual([asks.length > 0, asks.filter((name) => !known.includes(name))], [true, []], "guard-check 의 옵션");
  for (const group of ["spec", "issue"]) for (const action of HUB.commands[group]) assert.match(HELP[`hub ${group}`].en, new RegExp(`^  ${action} `, "m"), `도움말: ${group} ${action}`);
  for (const command of Object.keys(HUB.commands)) assert.match(HELP.hub.en, new RegExp(`^  ${command} `, "m"), `도움말: ${command}`);
  for (const option of ["--base-version", "--base-nodes"]) assert.ok(HELP["hub spec"].en.includes(option) && HELP["hub spec"].ko.includes(option), option);
  for (const group of ["spec", "issue", "artifact"]) assert.deepEqual(arms(`fn ${group}(store`, "other =>"), [...HUB.commands[group]].sort(), group);

  const body = (text, from, to) => { const at = text.indexOf(from); assert.ok(at >= 0, from); return text.slice(at, text.indexOf(to, at)); };
  const options = (text) => [...new Set([...text.matchAll(/"(--[a-z-]+)"/g)].map(([, name]) => name))].sort(), all = (...specs) => [...new Set(specs.flatMap(({ switches = [], values = [] }) => [...switches, ...values]))].sort();
  const { CONTEXT, TMP_CLEAN } = await import("../scripts/commands/engine.mjs"), { MAP } = await import("../scripts/commands/map.mjs");
  assert.deepEqual(options(body(read("engine", "src", "tmpclean", "mod.rs"), "fn parse(argv", "struct Report")), all(TMP_CLEAN));
  assert.deepEqual(options(body(read("engine", "src", "map", "mod.rs"), "fn execute(", "if searching && words")), all(MAP.index, MAP.query));
  const contexts = read("engine", "src", "context", "mod.rs");
  for (const [name, spec] of Object.entries(CONTEXT)) assert.deepEqual(options(body(contexts, `fn run_${name}(`, "\n}\n")).filter((option) => option !== "--"), all(spec), name);
  const { UNINSTALL_FLAGS } = await import("../scripts/commands/hook-mode.mjs");
  assert.deepEqual(JSON.parse(/parse\(args, (\[.*?\])\)/.exec(read("scripts", "commands", "uninstall.mjs"))[1]), UNINSTALL_FLAGS);

  const installer = read("scripts", "install.mjs"), list = (name) => JSON.parse(new RegExp(`^const ${name} = (\\[.*\\]);$`, "m").exec(installer)[1]);
  assert.deepEqual([list("FLAGS"), list("LISTS")], [INSTALL_OPTIONS.switches, INSTALL_OPTIONS.values]);
});

test("카탈로그에는 빠진 번역이 없고, 코드가 부르는 키가 모두 있다", () => {
  for (const catalog of [MESSAGES, HELP]) {
    assert.deepEqual(incompleteKeys(catalog), []);
    assert.deepEqual(Object.entries(catalog).filter(([, { en }]) => HANGUL.test(en)).map(([key]) => key), []);
  }
  const files = ["scripts", "scripts/commands", "scripts/lib", "scripts/lib/hooks"].flatMap((dir) => fs.readdirSync(path.join(ROOT, dir)).filter((name) => name.endsWith(".mjs")).map((name) => read(dir, name)));
  const used = new Set(files.flatMap((text) => [...text.matchAll(/\bt\((?:[\w.]+ \? )?"([\w.-]+)"(?: : "([\w.-]+)")?/g)].flatMap(([, ...keys]) => keys.filter(Boolean))));
  assert.ok(used.size > 120, String(used.size));
  assert.deepEqual([...used].filter((key) => !Object.hasOwn(MESSAGES, key)), []);
  const dynamic = Object.keys(MESSAGES).filter((key) => !used.has(key) && !/^(?:instructions|migrate\.(?:kind|status))\./.test(key));
  assert.deepEqual(dynamic, [], "쓰지 않는 글");
});

test("CLI 는 영어 환경에서 영어로, 한국어 환경에서 한국어로 말한다", () => sandbox(async ({ env, work }) => {
  const commands = [["--help"], ["doctor", "--help"], ["hub", "spec", "--help"], ["nope"], ["doctor", "--nope"], ["enable", "nope"], ["doctor"], ["doctor", "--instructions"], ["instructions"], ["guide", "check"], ["migrate"], ["hook-mode", "nope"], ["hub", "init"]];
  const locales = [[{ DOTSKILLS_LANG: "en", LANG: "ko_KR.UTF-8" }, false], [{ LANG: "C.UTF-8" }, false], [{ LC_ALL: "en_US.UTF-8", LANG: "ko_KR.UTF-8" }, false], [{ DOTSKILLS_LANG: "ko", LANG: "C" }, true], [{ LANG: "ko_KR.UTF-8" }, true]];
  const options = { env: { ...env, DOTSKILLS_ENGINE: path.join(work, "no-engine"), DOTSKILLS_PROTECT_SCAN_ROOTS: work }, cwd: work };
  const codes = new Map();
  for (const [locale, korean] of locales) for (const r of await runAll(commands.map((args) => ({ args, locale })), options)) {
    const said = (r.out + r.err).replaceAll(work, "");
    assert.equal(HANGUL.test(said), korean, `${r.name} ${JSON.stringify(locale)}: ${said}`);
    assert.equal(r.code, codes.get(r.name) ?? r.code, `${r.name}: 언어가 종료 코드를 바꾸지 않는다`);
    codes.set(r.name, r.code);
  }
}));

test("install 과 uninstall 이 직접 내는 글은 영어가 기본이고, 한국어 환경에서만 한국어다", () => sandbox(async ({ env, work, dot }) => {
  // 단계마다 따로 있는 설치 모듈(scripts/lib)이 돌려주는 글은 아직 한국어다. 여기서는 두 파일이 정하는 글만 본다.
  for (const file of ["install.mjs", "commands/uninstall.mjs"]) {
    const code = read("scripts", file).split("\n").filter((line) => !/^\s*(?:\/\/|\/?\*)/.test(line)).map((line) => line.replace(/ \/\/ .*$/, "").replaceAll("(예정)", "")).join("\n");
    assert.doesNotMatch(code, HANGUL, file);
  }
  const said = {
    install: { en: [/^\[planned\] Installed: files \d+/m, /^Hosts: claude$/m, /^Plugins: /m, /^Codex was not found|^Codex home|plugins updated|^Hooks from other|^ {2}skipped: /m], ko: [/^\[예정\] 설치: 파일 \d+개/m, /^호스트: claude$/m, /^플러그인: /m] },
    uninstall: { en: [/^\[planned\] Removed: files/m, /^Kept: decision records/m], ko: [/^\[예정\] 지움: 파일/m, /^남겨 둠: /m] },
  };
  const manifest = path.join(dot, "state", "install-manifest.json");
  write(manifest, { version: 1, files: [], hooks: [] });
  for (const [name, { en, ko }] of Object.entries(said)) for (const [locale, want] of [[{}, en], [{ LANG: "C.UTF-8" }, en], [{ DOTSKILLS_LANG: "ko" }, ko]]) {
    if (!Object.keys(locale).length && /^ko/i.test(Intl.DateTimeFormat().resolvedOptions().locale)) continue; // 한국어 시스템의 기본은 한국어다
    const [r] = await runAll([{ args: [name, "--dry-run", ...(name === "install" ? ["--host", "claude"] : [])], locale }], { env, cwd: work });
    assert.equal(r.code, 0, r.out + r.err);
    for (const line of want) assert.match(r.out, line, `${name} ${JSON.stringify(locale)}`);
  }
  fs.rmSync(manifest);
  const [refused] = await runAll([{ args: ["uninstall", "--purge-data"] }], { env, cwd: work });
  assert.equal(refused.code, 1);
  assert.match(refused.err, /The data was not deleted: there is no installation list/);
  assert.doesNotMatch((refused.out + refused.err).replaceAll(work, "").replaceAll(dot, ""), HANGUL);
}));
