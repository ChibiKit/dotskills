// node --test plugins/decision-memory/tests/reorg-wake-read.test.mjs
// reorg-wake-read 계약: 정정 기록의 장치 연결(E1~E4). 도구 호출 전의 관문은 two-tier.test.mjs 가 본다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(here, "..", "scripts", "dm.mjs");
const STORE = pathToFileURL(path.resolve(here, "..", "lib", "store.mjs")).href;
const GUIDE = pathToFileURL(path.resolve(here, "..", "lib", "guide.mjs")).href;
const BASE = os.tmpdir();
const mk = () => fs.mkdtempSync(path.join(BASE, "rwr-"));
const HOME = mk();
const slash = p => p.replace(/\\/g, "/");

function env(extra = {}) {
  const e = { ...process.env, HOME, USERPROFILE: HOME, DOTSKILLS_HOME: path.join(HOME, ".dotskills") };
  delete e.DM_DB;
  delete e.DUALTRACK_CODEX;
  return { ...e, ...extra };
}
function write(root, rel, text = "x\n") {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}
function repo(tasks) {
  const root = mk();
  fs.mkdirSync(path.join(root, ".git")); fs.writeFileSync(path.join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
  if (tasks) write(root, ".dualtrack/tasks.json", JSON.stringify({ tasks, rev: 1 }));
  return root;
}
function dm(args, cwd, extra) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: env(extra), cwd });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
async function records(db) {
  const { openStore } = await import(STORE);
  const store = openStore(db);
  try { return store.search("연결확인", { kind: "correction" }); } finally { store.close(); }
}
const correction = (db, cwd, extra) => dm(["--db", db, "add", "correction", "--text", "연결확인 정정", ...extra], cwd);
function rejected(r, label) {
  assert.notEqual(r.code, 0, `${label}: 거절해야 함 (${r.out})`);
  assert.equal(r.out.trim(), "", label);
}
function accepted(r, label) {
  assert.equal(r.code, 0, `${label}: ${r.err}`);
  assert.equal(JSON.parse(r.out).kind, "correction", label);
}

test("E1: 연결 없는 정정·둘 다 준 정정·다른 종류의 --enforce 는 거절하고 기록하지 않는다", async () => {
  const root = repo({ t1: { state: "spec", check: "node --test a.test.mjs" } });
  const db = path.join(root, "m.db");
  write(root, "guard.mjs"); write(root, "a.test.mjs");
  assert.equal(dm(["--db", db, "add", "decision", "--text", "연결확인 결정"], root).code, 0);
  const none = correction(db, root, []);
  rejected(none, "연결 없음");
  assert.match(none.err, /--enforce/);
  rejected(correction(db, root, ["--enforce", "guard.mjs", "--enforce-task", "t1", "--enforce-test", "a.test.mjs"]), "둘 다");
  for (const kind of ["decision", "failure", "verification"]) {
    rejected(dm(["--db", db, "add", kind, "--text", "x", "--enforce", "guard.mjs"], root), kind);
  }
  rejected(dm(["--db", db, "search", "연결확인", "--enforce", "guard.mjs"], root), "search");
  assert.equal((await records(db)).length, 0);
});

test("E2: 장치 파일만 연결로 받는다", async () => {
  const root = repo();
  const db = path.join(root, "m.db");
  const good = ["a.mjs", "a.cjs", "a.js", "a.ts", "a.rs", "a.ps1", "a.sh", "a.cmd", "a.exe", "h/hooks.json", "hooks/pre-commit", ".githooks/pre-push"];
  for (const rel of good) { write(root, rel); accepted(correction(db, root, ["--enforce", rel]), rel); }
  for (const rel of ["notes.md", "notes.txt", "data.json", "plain", "docs/pre-commit"]) { write(root, rel); rejected(correction(db, root, ["--enforce", rel]), rel); }
  rejected(correction(db, root, ["--enforce", "missing.mjs"]), "없는 파일");
  fs.mkdirSync(path.join(root, "dir.mjs"));
  rejected(correction(db, root, ["--enforce", "dir.mjs"]), "폴더");
  assert.equal((await records(db)).length, good.length);
});

test("E2·E4: --cwd 기준으로 풀고 ref 에 절대 경로를 남기며 --ref 는 앞에 보존한다", async () => {
  const root = repo(), other = mk();
  const db = path.join(root, "m.db");
  write(root, "tools/guard.mjs");
  accepted(correction(db, other, ["--cwd", root, "--enforce", "tools/guard.mjs", "--ref", "원래-참조"]), "--cwd");
  const [hit] = await records(db);
  assert.ok(hit.ref.startsWith("원래-참조 enforce:"), hit.ref);
  assert.ok(hit.ref.includes(`enforce:${slash(path.join(root, "tools", "guard.mjs"))}`), hit.ref);
});

test("문서나 사유를 근거로 장치 없이 정정을 기록한다", async () => {
  const root = repo();
  const db = path.join(root, "m.db");
  const doc = "docs/말투 규칙.md";
  write(root, doc);
  accepted(correction(db, root, ["--enforce", "doc", doc]), "문서");
  accepted(correction(db, root, ["--enforce", "none", "문장 규칙", "--ref", "기존 근거"]), "사유");
  for (const args of [
    ["--enforce", "doc"], ["--enforce", "doc", "docs"], ["--enforce", "doc", "missing.md"],
    ["--enforce", "doc", doc, "extra"], ["--enforce", "none"], ["--enforce", "none", "  "],
    ["--enforce", "none", "사유", "추가"], ["--enforce", "none", "사유", "--enforce-task", "t1"],
  ]) rejected(correction(db, root, args), JSON.stringify(args));
  assert.deepEqual((await records(db)).map(row => row.ref).sort(), [
    `enforce-doc:${slash(path.join(root, doc))}`, "기존 근거 enforce-none:문장 규칙",
  ]);
});

test("E3: 열린 과제의 check·gate 가 가리키는 시험이면 받는다", async () => {
  const root = repo({
    byName: { state: "spec", check: "node --test plugins/x/tests/lock.test.mjs" },
    byFolder: { state: "built", gate: 'node --test "plugins/x/tests/*.test.mjs"' },
    byDir: { state: "failed", gate: "node --test plugins/x/tests" },
    byStem: { state: "stale", check: "cargo test --manifest-path engine/Cargo.toml --test guard_x" },
  });
  const db = path.join(root, "m.db");
  write(root, "plugins/x/tests/lock.test.mjs"); write(root, "engine/tests/guard_x.rs");
  for (const [id, file] of [["byName", "plugins/x/tests/lock.test.mjs"], ["byFolder", "plugins/x/tests/lock.test.mjs"], ["byDir", "plugins/x/tests/lock.test.mjs"], ["byStem", "engine/tests/guard_x.rs"]]) {
    accepted(correction(db, root, ["--enforce-task", id, "--enforce-test", file]), id);
  }
  const other = mk();
  accepted(correction(db, other, ["--enforce-repo", root, "--enforce-task", "byName", "--enforce-test", path.join(root, "plugins/x/tests/lock.test.mjs")]), "--enforce-repo");
  const refs = (await records(db)).map(r => r.ref);
  assert.equal(refs.length, 5);
  assert.ok(refs.some(ref => ref.includes(`enforce-task:${slash(root)}#byStem#${slash(path.join(root, "engine/tests/guard_x.rs"))}`)), refs.join("\n"));
});

test("E3: 닫힌 과제·없는 과제·시험 아닌 파일·언급 없는 시험은 거절한다", async () => {
  const tasks = {
    open: { state: "spec", check: "node --test plugins/x/tests/other-lock.test.mjs", gate: "node --test plugins/xx/tests && cargo test --test guard_xy" },
    named: { state: "spec", check: "node --test plugins/x/tests/lock.test.mjs plugins/x/tests/helper.mjs gone.test.mjs" },
  };
  for (const state of ["passed", "landed", "dropped"]) tasks[state] = { state, check: "node --test plugins/x/tests/lock.test.mjs" };
  const root = repo(tasks);
  const db = path.join(root, "m.db");
  write(root, "plugins/x/tests/lock.test.mjs"); write(root, "plugins/x/tests/helper.mjs"); write(root, "engine/tests/guard_x.rs"); write(root, "g.mjs");
  const lock = "plugins/x/tests/lock.test.mjs";
  for (const state of ["passed", "landed", "dropped"]) rejected(correction(db, root, ["--enforce-task", state, "--enforce-test", lock]), state);
  rejected(correction(db, root, ["--enforce-task", "nope", "--enforce-test", lock]), "없는 과제");
  rejected(correction(db, root, ["--enforce-task", "named"]), "시험 없음");
  rejected(correction(db, root, ["--enforce-task", "named", "--enforce-test", "gone.test.mjs"]), "없는 파일");
  rejected(correction(db, root, ["--enforce-task", "named", "--enforce-test", "plugins/x/tests/helper.mjs"]), "시험 이름 아님");
  rejected(correction(db, root, ["--enforce-task", "open", "--enforce-test", lock]), "비슷한 이름·폴더만 언급");
  rejected(correction(db, root, ["--enforce-task", "open", "--enforce-test", "engine/tests/guard_x.rs"]), "비슷한 stem");
  rejected(correction(db, root, ["--enforce", "g.mjs", "--enforce-test", lock]), "--enforce-test 단독");
  rejected(correction(db, root, ["--enforce", "g.mjs", "--enforce-repo", root]), "--enforce-repo 단독");
  assert.equal((await records(db)).length, 0);
});

test("E3: 저장소 밖의 시험은 거절한다", async () => {
  const outside = write(mk(), "lock.test.mjs");
  const root = repo({ t: { state: "spec", check: `node --test lock.test.mjs ${slash(outside)}` } });
  const db = path.join(root, "m.db");
  rejected(correction(db, root, ["--enforce-task", "t", "--enforce-test", outside]), "저장소 밖");
  assert.equal((await records(db)).length, 0);
});

test("E4: 안내문에 연결 옵션이 있다", async () => {
  const { guideText } = await import(GUIDE);
  for (const agent of ["claude", "codex", "opencode"]) {
    const text = guideText({ agent, cliPath: CLI });
    for (const option of ["--enforce", "--enforce-task", "--enforce-test"]) assert.ok(text.includes(option), `${agent}: ${option}`);
  }
});
