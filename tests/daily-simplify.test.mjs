import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createTempDir, removeTempDir } from "../scripts/lib/tmp-cleanup.mjs";

const filter = path.resolve(import.meta.dirname, "../skills/daily-simplify/filter.mjs");

function fixture(t) {
  const cwd = createTempDir("dotskills-test-daily-");
  t.after(() => removeTempDir(cwd));
  const run = (bin, ...args) => execFileSync(bin, args, { cwd, windowsHide: true, encoding: "utf8" });
  const git = (...args) => run("git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args);
  const write = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
    fs.writeFileSync(path.join(cwd, name), text);
  };
  const commit = () => { git("add", "."); git("commit", "-qm", "fixture"); };
  git("init", "-q");
  git("config", "core.autocrlf", "false");
  return { run, git, write, commit, scan: () => run(process.execPath, filter) };
}

test("일일 필터는 후보가 없으면 침묵하고 코드와 로그 원문을 내보내지 않는다", t => {
  const { run, git, write, commit } = fixture(t);
  write("AGENTS.md", "a\n");
  write("MODULE_MAP.md", "- old module\n");
  write("large.js", "start();\n");
  write("main.js", "import x from 'sample';\n");
  commit();
  write("pending.js", "experiment();\n");
  assert.equal(run(process.execPath, filter), "");
  write("AGENTS.md", "a\nb\n");
  write("main.js", "featureFlag('hidden');\n");
  commit();
  write("ci.log", "ok\nFAIL hidden\npanic hidden\n");
  write("bench.log", "CI time slower\nbundle larger\n");
  const before = git("status", "--porcelain");
  const out = run(process.execPath, filter, "--ci", "ci.log", "--bench", "bench.log");
  assert.doesNotMatch(out, /hidden|pending/);
  const rows = JSON.parse(out);
  assert.deepEqual(rows.map(row => row.kind).sort(), ["CI", "bundle", "crash", "flag", "flaky", "rules"]);
  assert.equal(rows.find(row => row.kind === "flaky").first, "ci:2");
  assert.equal(git("status", "--porcelain"), before);
  write("ci.log", [
    "test foo ... FAILED", "test result: FAILED. 1 failed", "--- FAIL: TestFoo (0.01s)",
    "2026-12-26T12:00:00.0123456Z FAIL suite", "[12:34:56] not ok 2",
    "2026-12-26 12:34:56 --- FAIL: TestBar", "test result: ok. 0 failed", "0 FAILED",
  ].join("\n"));
  const ci = JSON.parse(run(process.execPath, filter, "--ci", "ci.log"));
  assert.equal(ci.find(row => row.kind === "flaky")?.count, 6);
  write("MODULE_MAP.md", "- new module\n");
  write("large.js", "//" + "x".repeat(1024 * 1024) + "\n");
  commit();
  const changed = JSON.parse(run(process.execPath, filter));
  assert.deepEqual(changed.map(row => row.kind).sort(), ["flag", "rules"]);
});

test("지도는 경로가 사라졌을 때만 문서 변경으로 분리한다", t => {
  const { write, commit, scan } = fixture(t);
  const map = "src/MODULE_MAP.md";
  const second = "\n### `other`\n- 파일: `a.ts`\n";
  write(map, "### `lib`\n- 파일: `a.ts`(`caller.ts`에서 사용), `b.ts`\n- 책임: `note.ts` 설명\n" + second);
  commit();
  write(map, "### `lib`\n- 파일: `b.ts`, `a.ts`, `extra.ts`\n" + second);
  commit();
  assert.equal(scan(), "");
  write(map, "### `lib`\n- 파일: `b.ts`\n" + second);
  commit();
  assert.deepEqual(JSON.parse(scan()), [{ kind: "docs", count: 1, first: map }]);
});

test("지도에서 일반 이름은 건너뛰고 확장자가 없어도 슬래시가 있는 경로는 센다", t => {
  const { write, commit, scan } = fixture(t);
  write("MODULE_MAP.md", "### `Overview`\n- `temporary`\n");
  write("lib/MODULE_MAP.md", "- `bin/start`\n");
  write("src/MODULE_MAP.md", "- 파일: `tools/build`\n");
  commit();
  for (const dir of ["", "lib/", "src/"]) write(dir + "MODULE_MAP.md", "# Map\n");
  commit();
  assert.deepEqual(JSON.parse(scan()), [{ kind: "docs", count: 2, first: "lib/MODULE_MAP.md" }]);
});

test("Git 줄·열 번호 설정과 관계없이 시험 glob을 읽는다", t => {
  const { git, write, commit, scan } = fixture(t);
  git("config", "grep.lineNumber", "true");
  git("config", "grep.column", "true");
  write("run.ts", "import { check } from './cases/login';\n");
  write("cases/login.ts", "export function check() {}\n");
  write("config.ts", "export const include = ['cases/*.ts'];\n");
  commit();
  write("run.ts", "");
  commit();
  assert.equal(scan(), "");
});

test("긴 glob을 무시하고 다음 glob과 미사용 후보도 검사한다", t => {
  const { write, commit, scan } = fixture(t);
  write("run.ts", "import { check } from './cases/login';\nimport { parse } from './wire';\n");
  write("cases/login.ts", "export function check() {}\n");
  write("wire.ts", "export function parse() {}\n");
  write("config.ts", "export const include = ['" + "a".repeat(65536) + "/*.ts', 'cases/*.ts'];\n");
  commit();
  write("run.ts", "");
  commit();
  assert.deepEqual(JSON.parse(scan()), [{ kind: "unused?", count: 1, first: "wire.ts" }]);
});

test("선언 편집·재수출·다른 파일의 참조·시험 glob·Rust mod·미확인 대상은 보류한다", t => {
  const { write, commit, scan } = fixture(t);
  for (const name of ["kept", "barrel", "used", "cases/odd", "missing", "gone"]) {
    const fn = "run_" + path.basename(name);
    write(name + "-consumer.ts", "import { " + fn + " } from './" + path.basename(name) + "';\n");
    if (name !== "missing") write(name + ".ts", "export function " + fn + "() {}\n");
  }
  write("main.ts", "export function changed(x) { return x; }\nexport const removed = 0;\n");
  write("src/lib.rs", "pub mod helper;\nuse crate::helper::read;\n");
  write("src/helper.rs", "pub fn read() {}\n");
  write("config.ts", "export const include = ['cases/*.ts'];\n");
  commit();
  write("kept-consumer.ts", "import {\n run_kept as go\n} from './kept';\n");
  write("main.ts", "export function changed(y) { return y; }\n");
  for (const name of ["barrel", "used", "cases/odd", "missing", "gone"]) write(name + "-consumer.ts", "");
  write("barrel-index.ts", "export * from './barrel';\n");
  write("other.ts", "const mod = await import('./used.js');\n");
  write("src/lib.rs", "pub mod helper;\n#[cfg(test)] mod tests { use super::*; }\n");
  write("gone.ts", "");
  commit();
  assert.equal(scan(), "");
});

test("마지막 정적 참조만 사라진 로컬 모듈은 HEAD 기준으로 한 번 남긴다", t => {
  const { write, commit, scan, git } = fixture(t);
  write("src/util.ts", "export function parse(v) { return v; }\n");
  write("main.ts", "import { parse } from './src/util';\n");
  write("api.ts", "export { parse } from './src/util';\n");
  commit();
  write("main.ts", "");
  write("api.ts", "");
  commit();
  write("main.ts", "import { parse } from './src/util';\n");
  git("add", "main.ts");
  assert.deepEqual(JSON.parse(scan()), [{ kind: "unused?", count: 1, first: "src/util.ts" }]);
});

test("별칭을 쓴 역참조와 재수출로 남은 심볼은 경로가 달라도 보류한다", t => {
  const { write, commit, scan } = fixture(t);
  write("main.ts", "import { decode as read } from './wire';\n");
  write("wire.ts", "export function decode(data) { return data; }\n");
  write("barrel.ts", "export { decode as parse } from '@protocol';\n");
  commit();
  write("main.ts", "");
  commit();
  assert.equal(scan(), "");
});

test("Rust 모듈 등록이 사라진 경우만 남기며 일반 문자열의 별표를 시험 glob으로 보지 않는다", t => {
  const { write, commit, scan } = fixture(t);
  write("src/lib.rs", "mod codec;\nuse crate::codec::encode;\n");
  write("src/codec.rs", "pub fn encode() {}\n");
  write("other.js", "const origin = '*';\n");
  commit();
  write("src/lib.rs", "");
  commit();
  assert.deepEqual(JSON.parse(scan()), [{ kind: "unused?", count: 1, first: "src/codec.rs" }]);
});

test("단일 문장·다른 피연산자·언어·서로 떨어진 추가 줄은 중복에서 제외한다", t => {
  const { write, commit, scan } = fixture(t);
  const names = ["a.ts", "b.ts", "c.js", "d.ts", "e.ts"];
  for (const name of names) write(name, "middle();\n");
  commit();
  write("a.ts", "const v = read(left);\nreturn v;\nmiddle();\n");
  write("b.ts", "const v = read(right);\nreturn v;\nmiddle();\n");
  write("c.js", "const v = read(left);\nreturn v;\nmiddle();\n");
  write("d.ts", "const v = read(left);\nmiddle();\nreturn v;\n");
  write("e.ts", "return v;\nmiddle();\n");
  commit();
  assert.equal(scan(), "");
});

test("세 파일에서 반복한 다중 문장을 한 묶음으로 센다", t => {
  const { write, commit, scan } = fixture(t);
  const names = ["a.ts", "b.ts", "c.ts"];
  for (const name of names) write(name, "start();\n");
  commit();
  for (const name of names) write(name, "start();\nconst left = end - now();\nif (left < 5) wait(left);\nreturn left;\n");
  commit();
  assert.deepEqual(JSON.parse(scan()), [{ kind: "duplicate?", count: 1, first: "a.ts / b.ts" }]);
  for (const name of names) write(name, "start();\nconst left = end - now();\nif (left < 5) wait(left);\nreturn left;\n\nconst next = read();\nreturn next;\n");
  commit();
  assert.deepEqual(JSON.parse(scan()), [{ kind: "duplicate?", count: 2, first: "a.ts / b.ts" }]);
});

test("분기 앞의 입력이 다르면 같은 검사와 반환문도 한 블록으로 묶지 않는다", t => {
  const { write, commit, scan } = fixture(t);
  for (const name of ["left", "right"]) write(name + ".js", "start();\n");
  commit();
  for (const name of ["left", "right"]) {
    write(name + ".js", "start();\nconst v = read(" + name + ");\nif (!v) throw err;\nreturn v;\n");
  }
  commit();
  assert.equal(scan(), "");
});
