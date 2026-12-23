// node --test plugins/decision-memory/tests/reorg-wake-read.test.mjs
// reorg-wake-read 계약: 정정 기록의 장치 연결(E1~E4)과 읽기 관문 스크립트(R1~R5).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(here, "..", "scripts", "dm.mjs");
const GATE = path.resolve(here, "..", "scripts", "read-gate.mjs");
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
  fs.mkdirSync(path.join(root, ".git"));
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

// ── 읽기 관문 ─────────────────────────────────────────────
async function seeded(list) {
  const dir = mk(), db = path.join(dir, "m.db"), home = path.join(dir, "home");
  const { openStore } = await import(STORE);
  const store = openStore(db);
  const ids = [];
  try { for (const [kind, data] of list) ids.push(store.add(kind, data).id); } finally { store.close(); }
  return { dir, db, home, ids };
}
function gate(box, session, parents = [], extra = {}) {
  const r = spawnSync(process.execPath, [GATE], {
    input: JSON.stringify({ cwd: box.dir, session, parents }), encoding: "utf8",
    env: env({ DM_DB: box.db, DOTSKILLS_HOME: box.home, ...extra }),
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}
function drain(box, session, parents = []) {
  const pages = [];
  for (let i = 0; i < 100; i++) {
    const result = gate(box, session, parents);
    if (result.allow) return pages;
    assert.equal(result.allow, false);
    pages.push(result.reason);
  }
  assert.fail("100쪽 안에 끝나지 않음");
}

test("R2: DB 가 없거나 기록이 없으면 허용하고 DB 를 만들지 않는다", async () => {
  const dir = mk(), missing = { dir, db: path.join(dir, "none.db"), home: path.join(dir, "home") };
  assert.deepEqual(gate(missing, "s"), { allow: true });
  assert.equal(fs.existsSync(missing.db), false);
  assert.deepEqual(gate(await seeded([]), "s"), { allow: true });
});

test("R2·R3·R4: 정정과 활성 결정만 한 번 전달하고, 새 기록만 다시 전달한다", async () => {
  const box = await seeded([
    ["decision", { text: "대체될-옛결정" }],
    ["decision", { text: "유효-결정-가", quote: "인용문-비전달" }],
    ["correction", { text: "오래된-정정", ts: "2026-01-01T00:00:00Z" }],
    ["correction", { text: "최신-정정", ts: "2026-06-01T00:00:00Z" }],
    ["failure", { text: "실패-기록-비전달" }],
  ]);
  const { openStore } = await import(STORE);
  let store = openStore(box.db);
  store.supersede(box.ids[0], { text: "대체한-새결정" });
  store.close();
  const pages = drain(box, "s1");
  assert.equal(pages.length, 1);
  for (const text of ["유효-결정-가", "오래된-정정", "최신-정정", "대체한-새결정"]) assert.ok(pages[0].includes(text), text);
  for (const text of ["대체될-옛결정", "인용문-비전달", "실패-기록-비전달"]) assert.ok(!pages[0].includes(text), text);
  assert.ok(pages[0].indexOf("최신-정정") < pages[0].indexOf("오래된-정정"), "최신 정정 먼저");
  assert.ok(pages[0].indexOf("오래된-정정") < pages[0].indexOf("유효-결정-가"), "정정이 결정보다 먼저");
  assert.deepEqual(gate(box, "s1"), { allow: true });
  store = openStore(box.db);
  store.add("correction", { text: "나중에-생긴-정정" });
  store.close();
  const again = drain(box, "s1");
  assert.equal(again.length, 1);
  assert.ok(again[0].includes("나중에-생긴-정정") && !again[0].includes("최신-정정"));
});

test("R4: 같은 번호의 text 가 바뀌면 다시 전달한다", async () => {
  const box = await seeded([["correction", { text: "처음-내용" }]]);
  drain(box, "s1");
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(box.db);
  db.prepare("UPDATE corrections SET text=?").run("고친-내용");
  db.close();
  assert.ok(drain(box, "s1").join("").includes("고친-내용"));
});

test("R3: 정정 44건과 최근 결정 20건을 한 쪽에 보내고 지난 결정은 검색을 안내한다", async () => {
  const list = [
    ...Array.from({ length: 44 }, (_, i) => ["correction", { text: `정정<${i}> ${"가".repeat(200)}` }]),
    ...Array.from({ length: 150 }, (_, i) => ["decision", { text: `결정<${i}> ${"나".repeat(200)}` }]),
  ];
  const pages = drain(await seeded(list), "s1");
  assert.equal(pages.length, 1);
  for (let i = 0; i < 44; i++) assert.ok(pages[0].includes(`정정<${i}>`), String(i));
  for (let i = 0; i < 150; i++) assert.equal(pages[0].includes(`결정<${i}>`), i >= 130, String(i));
  assert.match(pages[0], /dm search.*--kind decision/);
});

test("R3: 한 쪽보다 긴 정정도 빠짐없이 전달한다", async () => {
  const long = ("가😀나다".repeat(7700)) + "마지막";
  const list = [["correction", { text: long }]];
  const box = await seeded(list);
  const pages = drain(box, "s1");
  assert.equal(pages.length, 2);
  for (const page of pages) assert.ok(Buffer.byteLength(page, "utf8") <= 58 * 1024);
  const text = pages.flatMap(page => page.split("\n").filter(line => line && !/^(?:결정·정정|정정 #)/.test(line))).join("");
  assert.equal(text, long);
});

test("R5: 부모 영수증은 인정하고 자식의 전달분은 부모에게 인정하지 않는다", async () => {
  const box = await seeded([["correction", { text: "부모자식-정정" }]]);
  drain(box, "parent");
  assert.deepEqual(gate(box, "child", ["parent"]), { allow: true });
  assert.equal(gate(box, "stranger").allow, false);
  const second = await seeded([["correction", { text: "자식먼저-정정" }]]);
  drain(second, "child2", ["parent2"]);
  assert.equal(gate(second, "parent2").allow, false);
  assert.equal(gate(second, "").allow, false);
  assert.equal(gate(second, "").allow, false);
});

const listed = dir => fs.existsSync(dir)
  ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => slash(path.join(e.parentPath, e.name)))
  : [];

test("R4·R5: 세션 키는 영수증 폴더를 벗어나지 못한다", async () => {
  const box = await seeded([["correction", { text: "경로탈출-정정" }]]);
  const absolute = path.join(box.dir, "escape-abs");
  const keys = ["../../escape-a", "..\\..\\escape-b", "..", ".", "a/b", absolute, "ctl\u0001key"];
  for (const key of keys) {
    drain(box, key);
    assert.deepEqual(gate(box, key), { allow: true }, key);
  }
  const files = listed(box.dir).filter(f => f !== slash(box.db) && !f.startsWith(slash(box.db) + "-"));
  assert.equal(files.length, keys.length, files.join("\n"));
  for (const file of files) assert.match(file.slice(slash(box.home).length), /^\/state\/decision-read\/[^/]+\/[0-9a-f]{64}\.json$/);
  drain(box, "parent");
  for (const alias of ["./parent", "x/../parent", "PARENT-other"]) assert.equal(gate(box, `kid-${alias}`, [alias]).allow, false, alias);
});

test("R5: 문자열이 아니거나 공백뿐인 세션은 영수증 없이 거절한다", async () => {
  const box = await seeded([["correction", { text: "빈세션-정정" }]]);
  for (const session of ["", "   ", "\t\n", 5, null, {}, ["s"]]) {
    assert.equal(gate(box, session).allow, false, JSON.stringify(session));
  }
  assert.deepEqual(listed(path.join(box.home, "state")), []);
  drain(box, "real");
  assert.deepEqual(gate(box, "kid", [null, "  ", 7, "real"]), { allow: true });
  assert.equal(gate(box, "kid2", [null, "  ", 7]).allow, false);
});

test("R2: DB 를 못 읽거나 영수증을 못 쓰면 경고하고 통과한다", async () => {
  const broken = await seeded([]);
  fs.rmSync(broken.db, { force: true });
  for (const suffix of ["-wal", "-shm"]) fs.rmSync(broken.db + suffix, { force: true });
  fs.writeFileSync(broken.db, "이것은 DB 가 아니다".repeat(100));
  const result = gate(broken, "s");
  assert.equal(result.allow, true);
  assert.match(result.warning, /DB/);
  const box = await seeded([["correction", { text: "영수증-정정" }]]);
  fs.mkdirSync(box.home, { recursive: true });
  fs.writeFileSync(path.join(box.home, "state"), "폴더가 아님");
  assert.equal(gate(box, "s").allow, true);
  assert.match(gate(box, "s").warning, /영수증/);
});

test("R1·R4: DB 는 dm 과 같은 프로젝트 규칙으로 고르고 영수증은 정해진 폴더에 둔다", async () => {
  const root = repo(), home = path.join(mk(), "dh");
  const added = dm(["add", "decision", "--text", "프로젝트규칙-결정"], root, { DOTSKILLS_HOME: home });
  assert.equal(added.code, 0, added.err);
  const project = dm(["project", "--cwd", root], root).out.trim();
  const box = { dir: root, db: "", home };
  const first = gate(box, "s1", [], { DM_DB: "" });
  assert.equal(first.allow, false);
  assert.ok(first.reason.includes("프로젝트규칙-결정"));
  assert.ok(fs.readdirSync(path.join(home, "state", "decision-read", project)).length >= 1);
});
