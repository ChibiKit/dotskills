// node --test plugins/decision-memory/tests/store-cli.test.mjs
// dm1 계약: 결정 기억 저장소(lib/store.mjs) + CLI(scripts/dm.mjs). E: SQLite, node:sqlite, FTS5 trigram.
// 시험은 CLI 를 별도 프로세스로 띄워 검증한다(재시작 = 새 프로세스). 임시 폴더는 ACCEPT_TMP 또는 os.tmpdir() (E: 여야 한다).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { pathToFileURL, fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

// 이 시험은 한국어 문구를 견준다. 기계의 언어에 기대지 않는다.
process.env.DOTSKILLS_LANG = "ko";

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(here, "..", "scripts", "dm.mjs");
const STORE = pathToFileURL(path.resolve(here, "..", "lib", "store.mjs")).href;
const BASE = os.tmpdir();

function mk() {
  return fs.mkdtempSync(path.join(BASE, "dm1-"));
}
const FAKE_HOME = fs.mkdtempSync(path.join(BASE, "dm1-home-"));
function cleanEnv(extra = {}) {
  const env = { ...process.env, HOME: FAKE_HOME, USERPROFILE: FAKE_HOME, ...extra };
  if (!("DM_DB" in extra)) delete env.DM_DB;
  if (!("DOTSKILLS_HOME" in extra)) delete env.DOTSKILLS_HOME;
  return env;
}
const NOGIT = fs.mkdtempSync(path.join(BASE, "dm1-nogit-"));   // git 밖 작업 폴더 → 프로젝트 default
function dm(args, extraEnv = {}, cwd = NOGIT) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: cleanEnv(extraEnv), cwd });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* 출력이 JSON 이 아니면 null */ }
  return { code: r.status, out: r.stdout, err: r.stderr, json };
}
function dmAsync(args, extraEnv = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [CLI, ...args], { env: cleanEnv(extraEnv) });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => resolve({ code, out, err }));
  });
}
function dbOf(dir) {
  return path.join(dir, "mem.db");
}
function add(db, kind, text, extra = []) {
  const r = dm(["--db", db, "add", kind, "--text", text, ...extra]);
  assert.equal(r.code, 0, `add ${kind} 실패: ${r.err}`);
  return r.json;
}

test("전제: 이 node 의 node:sqlite 가 FTS5 trigram 과 VACUUM INTO 를 지원한다", () => {
  const d = new DatabaseSync(":memory:");
  d.exec("create virtual table t using fts5(x, tokenize='trigram')");
  d.prepare("insert into t values (?)").run("지시문은 짧은 문체");
  assert.equal(d.prepare("select count(*) c from t where t match ?").get('"지시문"').c, 1);
  assert.ok(Number(process.versions.node.split(".")[0]) >= 22);
});

test("스키마: decisions·corrections·verifications·failures·pending 표와 FTS5 trigram 가상 표", () => {
  const dir = mk();
  const db = dbOf(dir);
  add(db, "decision", "스키마 확인용 결정", ["--quote", "원문"]);
  const d = new DatabaseSync(db, { readOnly: true });
  const names = d.prepare("select name, sql from sqlite_master").all();
  for (const t of ["decisions", "corrections", "verifications", "failures", "pending"]) {
    assert.ok(names.some((r) => r.name === t), `표 ${t} 없음`);
  }
  const fts = names.find((r) => /fts5/i.test(r.sql || ""));
  assert.ok(fts && /trigram/i.test(fts.sql), "FTS5 trigram 가상 표 없음");
  const cols = (t) => d.prepare(`pragma table_info(${t})`).all().map((c) => c.name);
  for (const c of ["id", "ts", "text", "quote", "scope", "project", "source_agent", "status", "supersedes_id", "superseded_by"]) {
    assert.ok(cols("decisions").includes(c), `decisions.${c} 없음`);
  }
  for (const c of ["id", "job_id", "command", "pid", "notify", "status", "opened_at", "closed_at"]) {
    assert.ok(cols("pending").includes(c), `pending.${c} 없음`);
  }
  for (const t of ["corrections", "verifications", "failures"]) {
    for (const c of ["id", "ts", "text", "quote", "ref"]) assert.ok(cols(t).includes(c), `${t}.${c} 없음`);
  }
  d.close();
});

test("add decision: JSON 한 줄 {id,kind}, stderr 비어 있음(실험 경고 숨김), 검색에 원문 인용·적용 범위 포함", () => {
  const dir = mk();
  const db = dbOf(dir);
  const r = dm(["--db", db, "add", "decision", "--text", "Docker 는 건드리지 않는다", "--quote", "도커 건드리지 마", "--scope", "acmeapp", "--agent", "claude"]);
  assert.equal(r.code, 0);
  assert.equal(r.err, "", "성공 시 stderr 는 비어야 한다");
  assert.equal(r.json.kind, "decision");
  assert.ok(Number.isInteger(r.json.id));
  const s = dm(["--db", db, "search", "Docker"]);
  assert.equal(s.code, 0);
  assert.equal(s.json.length, 1);
  const h = s.json[0];
  assert.equal(h.kind, "decision");
  assert.equal(h.quote, "도커 건드리지 마");
  assert.equal(h.scope, "acmeapp");
  assert.equal(h.status, "active");
  assert.equal(h.source_agent, "claude");
  assert.match(h.ts, /^\d{4}-\d{2}-\d{2}T/);
});

test("네 종류 기록(decision·correction·verification·failure)이 모두 검색되고 --kind 로 거른다", () => {
  const dir = mk();
  const db = dbOf(dir);
  add(db, "decision", "마이그레이션 순서는 스키마 먼저");
  add(db, "correction", "마이그레이션 순서를 거꾸로 말했다가 정정", ["--enforce", CLI]);
  add(db, "verification", "마이그레이션 시험 통과 확인", ["--ref", "abc1234"]);
  add(db, "failure", "마이그레이션 병렬 실행은 잠금으로 실패");
  const all = dm(["--db", db, "search", "마이그레이션"]).json;
  assert.deepEqual(all.map((h) => h.kind).sort(), ["correction", "decision", "failure", "verification"]);
  const only = dm(["--db", db, "search", "마이그레이션", "--kind", "failure"]).json;
  assert.equal(only.length, 1);
  assert.equal(only[0].kind, "failure");
  assert.equal(all.find((h) => h.kind === "verification").ref, "abc1234");
});

test("한국어 조사: 어간 부분 일치(trigram), 2글자 질의는 LIKE 대체로 찾는다", () => {
  const dir = mk();
  const db = dbOf(dir);
  add(db, "decision", "상시 WPR 기록은 512MB 상한 프로필로만 돌린다");
  assert.equal(dm(["--db", db, "search", "프로필로"]).json.length, 1);
  assert.equal(dm(["--db", db, "search", "프로필은"]).json.length, 0, "다른 조사는 일치하지 않는다");
  assert.equal(dm(["--db", db, "search", "기록을"]).json.length, 0);
  assert.equal(dm(["--db", db, "search", "기록은"]).json.length, 1);
  assert.equal(dm(["--db", db, "search", "상한"]).json.length, 1, "2글자 질의");
});

test("FTS 특수문자 질의(\" * ( AND -)가 오류 없이 빈 배열", () => {
  const dir = mk();
  const db = dbOf(dir);
  add(db, "decision", "특수문자 \"따옴표\" 와 별표* 와 줄바꿈\n포함 본문");
  const r = dm(["--db", db, "search", "\"foo* AND (bar -baz"]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.json, []);
  const back = dm(["--db", db, "search", "따옴표"]).json;
  assert.equal(back.length, 1);
  assert.ok(back[0].text.includes("\"따옴표\"") && back[0].text.includes("\n"), "본문 왕복 보존");
});

// ---- 오늘(2026-11-07) 실제 결정 4개 + 방해 6개 ----
const REAL = {
  caveman: ["caveman 문체는 에이전트 간 지시문에만 쓴다. 사용자에게 보이는 답은 그대로 쓴다", "에이전트 간 지시문은 짧은 문체(caveman 계열), 사용자 답은 그대로(사용자 2026-11-07)"],
  repair: ["번역 수리는 CLI 우선, API 는 CLI 를 못 쓸 때만 대체로 쓴다", "수리 CLI 우선·API 대체(사용자 2026-11-07)"],
  docker: ["Docker·WSL 은 건드리지 않는다. 다른 프로젝트가 쓰는 중이다", "Docker·WSL 은 건드리지 않음(다른 프로젝트 사용, 사용자 2026-11-07)"],
  wpr: ["상시 WPR 기록은 512MB 상한 프로필로만 돌리고 ETW 버퍼를 감시한다", "상시 WPR 기록은 512MB 상한 프로필로만, ETW 버퍼 감시(2026-11-07 7.3GB 사고)"],
};
const NOISE = [
  "NAS 는 백업 전용이고 주 저장소로 쓰지 않는다(2026-10-25)",
  "사용자에게 보이는 모든 답은 한국어 존댓말로 쓴다",
  "무거운 실행은 한 번에 하나만 돌린다. 메모리 부족으로 작업이 죽는다",
  "의존성 폴더를 다른 작업 사본으로 링크하지 않는다. 변경 범위 밖 수정 금지",
  "푸시한 뒤 원격 SHA 가 검수할 커밋과 같은지 확인한다",
  "게임 현지화 글꼴 적용 범위는 언어 슬롯별로 정한다",
];
function seed(db) {
  for (const [text, quote] of Object.values(REAL)) add(db, "decision", text, ["--quote", quote, "--scope", "acmeapp"]);
  for (const t of NOISE) add(db, "decision", t, ["--scope", "acmeapp"]);
}
function rankOf(hits, needle) {
  return hits.findIndex((h) => h.text.includes(needle)) + 1; // 0 이면 없음
}

test("수용: 오늘 실제 결정 질의가 상위 3 안에 든다(caveman·수리·Docker·WPR)", () => {
  const dir = mk();
  const db = dbOf(dir);
  seed(db);
  const cases = [
    ["caveman 범위 어디까지야", "caveman"],
    ["수리할 때 CLI 로 해야 해? API 로 해도 돼?", "수리는 CLI 우선"],
    ["Docker 컨테이너 정리해도 돼?", "Docker·WSL"],
    ["WPR 녹화 용량 상한이 얼마였지", "WPR"],
  ];
  for (const [q, needle] of cases) {
    const r = dm(["--db", db, "search", q, "--limit", "3"]);
    assert.equal(r.code, 0, r.err);
    assert.ok(r.json.length <= 3, "limit 3 초과");
    const k = rankOf(r.json, needle);
    assert.ok(k >= 1 && k <= 3, `질의 "${q}" → "${needle}" 상위 3 밖 (${r.json.map((h) => h.text.slice(0, 12))})`);
  }
});

test("순위: 두 단어가 모두 든 결정이 한 단어만 든 결정보다 앞, 무관한 질의는 빈 결과", () => {
  const dir = mk();
  const db = dbOf(dir);
  seed(db);
  const r = dm(["--db", db, "search", "Docker WSL 건드리지"]).json;
  assert.ok(r.length >= 1);
  assert.ok(r[0].text.includes("Docker·WSL"), "Docker·WSL 결정이 1위");
  assert.ok(r.length === 1 || r[0].score >= r[1].score, "점수 내림차순");
  assert.deepEqual(dm(["--db", db, "search", "오늘 점심 뭐 먹지"]).json, []);
});

test("대기(pending) 재시작 유지: 프로세스 A 가 열고 새 프로세스 B 의 list-pending 에 보인다, close 후 사라지고 기록은 남는다", () => {
  const dir = mk();
  const db = dbOf(dir);
  const a = dm(["--db", db, "add", "pending", "--command", "powershell -File gate.ps1", "--pid", "4242", "--notify", "claude:ses_abc", "--job", "dm1-gate", "--text", "게이트 실행 대기"]);
  assert.equal(a.code, 0, a.err);
  assert.equal(a.json.kind, "pending");
  const b = dm(["--db", db, "list-pending"]);
  assert.equal(b.code, 0);
  assert.equal(b.json.length, 1);
  assert.equal(b.json[0].id, a.json.id);
  assert.equal(b.json[0].command, "powershell -File gate.ps1");
  assert.equal(b.json[0].pid, 4242);
  assert.equal(b.json[0].notify, "claude:ses_abc");
  assert.equal(b.json[0].job_id, "dm1-gate");
  assert.equal(b.json[0].status, "open");
  const c = dm(["--db", db, "close", String(a.json.id)]);
  assert.equal(c.code, 0, c.err);
  assert.deepEqual(dm(["--db", db, "list-pending"]).json, []);
  const d = new DatabaseSync(db, { readOnly: true });
  const row = d.prepare("select status, closed_at from pending where id = ?").get(a.json.id);
  d.close();
  assert.equal(row.status, "closed");
  assert.ok(row.closed_at, "closed_at 기록");
});

test("close: 없는 id·이미 닫은 id 는 exit 1", () => {
  const dir = mk();
  const db = dbOf(dir);
  const a = dm(["--db", db, "add", "pending", "--command", "x", "--pid", "1", "--notify", "n", "--text", "t"]);
  assert.equal(dm(["--db", db, "close", "9999"]).code, 1);
  assert.equal(dm(["--db", db, "close", String(a.json.id)]).code, 0);
  assert.equal(dm(["--db", db, "close", String(a.json.id)]).code, 1);
});

test("supersede: 새 결정이 옛 결정을 대체, 기본 검색은 옛 것을 숨기고 --all 은 관계를 보여준다", () => {
  const dir = mk();
  const db = dbOf(dir);
  const old = add(db, "decision", "서버 DB 는 NAS Docker PostgreSQL 로 한다");
  const s = dm(["--db", db, "supersede", "--old", String(old.id), "--text", "서버 DB 는 관리형 PostgreSQL 로 한다", "--quote", "NAS 부담, 바꾸자"]);
  assert.equal(s.code, 0, s.err);
  assert.notEqual(s.json.id, old.id);
  const def = dm(["--db", db, "search", "PostgreSQL"]).json;
  assert.equal(def.length, 1);
  assert.equal(def[0].id, s.json.id);
  assert.equal(def[0].supersedes_id, old.id);
  const all = dm(["--db", db, "search", "PostgreSQL", "--all"]).json;
  assert.equal(all.length, 2);
  const o = all.find((h) => h.id === old.id);
  assert.equal(o.status, "superseded");
  assert.equal(o.superseded_by, s.json.id);
  assert.equal(dm(["--db", db, "supersede", "--old", String(old.id), "--text", "또 대체"]).code, 1, "이미 대체된 결정");
  assert.equal(dm(["--db", db, "supersede", "--old", "9999", "--text", "x"]).code, 1, "없는 결정");
});

// 대조군: 같은 CLI 가 E: 경로에서는 정상 동작해야 거부 시험이 의미가 있다.
function control() {
  const db = dbOf(mk());
  assert.equal(dm(["--db", db, "add", "decision", "--text", "대조군"]).code, 0, "E: 경로에서 add 가 성공해야 한다");
}

/** 만들지 않고 이름만 쓰는 절대 경로. 윈도우에서는 그 드라이브의, 다른 OS 에서는 루트 아래의 것이다. */
const abs = (drive, ...parts) => path.join(process.platform === "win32" ? `${drive}:\\` : "/", ...parts);

test("C: 허용: --db·DM_DB·DOTSKILLS_HOME 이 C: 여도 위치 규칙은 거부하지 않는다(순수 함수로만 확인 — C: 에 파일을 만들지 않는다)", async () => {
  const S = await import(STORE);
  assert.equal(S.resolveDbPath({ db: abs("C", "dm-pure", "a.db") }), abs("C", "dm-pure", "a.db"));
  const loose = process.platform === "win32" ? "c:/dm-pure/a.db" : "/dm-pure/./a.db";
  assert.equal(S.resolveDbPath({ env: { DM_DB: loose } }), path.resolve(loose));
  assert.equal(S.resolveDbPath({ env: { DOTSKILLS_HOME: abs("C", "dm-pure") }, project: "p" }), abs("C", "dm-pure", "decision-memory", "p.db"));
  assert.throws(() => S.resolveDbPath({ env: { DM_DB: "relative\\a.db" } }), /절대/);
  assert.throws(() => S.resolveDbPath({ env: { DM_DB: "\\\\host\\share\\a.db" } }), /UNC/);
});

test("위치 거부: UNC·상대 경로는 exit 1(NAS 는 주 저장소 아님)", () => {
  control();
  assert.equal(dm(["--db", "\\\\nas\\share\\dev\\a.db", "list-pending"]).code, 1);
  assert.equal(dm(["--db", "relative\\a.db", "list-pending"]).code, 1);
});

test("위치 미지정: DOTSKILLS_HOME 이 없어도 홈(~/.dotskills)/decision-memory/<project>.db 로 풀린다(시험용 가짜 홈)", () => {
  control();
  const r = dm(["--project", "homeproj", "add", "decision", "--text", "홈 기본 위치 확인"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(fs.existsSync(path.join(FAKE_HOME, ".dotskills", "decision-memory", "homeproj.db")));
  assert.equal(fs.existsSync(path.join(FAKE_HOME, ".dotskills", "decision-memory", "default.db")), false);
  const d = dm(["add", "decision", "--text", "default 프로젝트"]);
  assert.equal(d.code, 0, d.err);
  assert.ok(fs.existsSync(path.join(FAKE_HOME, ".dotskills", "decision-memory", "default.db")));
});

test("위치 결정: DOTSKILLS_HOME/decision-memory/<project>.db, DM_DB 가 우선, 잘못된 project 이름은 거부", () => {
  const home = mk();
  const r = dm(["add", "decision", "--text", "홈 아래 저장 확인"], { DOTSKILLS_HOME: home });
  assert.equal(r.code, 0, r.err);
  assert.ok(fs.existsSync(path.join(home, "decision-memory", "default.db")));
  const p = dm(["--project", "acmeapp", "add", "decision", "--text", "프로젝트별 파일"], { DOTSKILLS_HOME: home });
  assert.equal(p.code, 0, p.err);
  assert.ok(fs.existsSync(path.join(home, "decision-memory", "acmeapp.db")));
  const other = path.join(mk(), "x.db");
  const o = dm(["add", "decision", "--text", "DM_DB 우선"], { DOTSKILLS_HOME: home, DM_DB: other });
  assert.equal(o.code, 0, o.err);
  assert.ok(fs.existsSync(other));
  const bad = dm(["--project", "..\\evil", "add", "decision", "--text", "x"], { DOTSKILLS_HOME: home });
  assert.equal(bad.code, 1);
  assert.equal(fs.existsSync(path.join(home, "evil.db")), false);
});

test("입력 검증: --text 없음·알 수 없는 종류·pending 에 command 없음은 exit 1, 모르는 명령은 exit 2 이고 행을 남기지 않는다", () => {
  const dir = mk();
  const db = dbOf(dir);
  control();
  assert.equal(dm(["--db", db, "add", "decision", "--text", "정상"]).code, 0, "정상 입력은 성공");
  assert.equal(dm(["--db", db, "add", "decision"]).code, 1);
  assert.equal(dm(["--db", db, "add", "rumor", "--text", "x"]).code, 1);
  assert.equal(dm(["--db", db, "add", "pending", "--text", "x"]).code, 1);
  assert.equal(dm(["--db", db, "bogus"]).code, 2, "모르는 명령");
  const n = dm(["--db", db, "search", "정상", "--all"]);
  assert.equal(n.json.length, 1, "실패한 add 는 행을 남기지 않는다(정상 1건만)");
  assert.equal(dm(["--db", db, "list-pending"]).json.length, 0);
});

test("동시 쓰기: 두 프로세스가 동시에 add 해도 둘 다 성공(busy_timeout)", async () => {
  const dir = mk();
  const db = dbOf(dir);
  add(db, "decision", "초기화용");
  const rs = await Promise.all(Array.from({ length: 6 }, (_, i) => dmAsync(["--db", db, "add", "decision", "--text", `동시 기록 ${i}번째 결정`])));
  assert.deepEqual(rs.map((r) => r.code), [0, 0, 0, 0, 0, 0], rs.map((r) => r.err).join("|"));
  assert.equal(dm(["--db", db, "search", "동시 기록"]).json.length, 6);
});

test("store API: resolveDbPath 는 순수 함수(C: 허용·홈 기본값), openStore 로 같은 DB 를 연다", async () => {
  const S = await import(STORE);
  assert.equal(typeof S.resolveDbPath, "function");
  assert.equal(typeof S.openStore, "function");
  assert.equal(S.resolveDbPath({ env: { DOTSKILLS_HOME: abs("E", "work", "home") }, project: "p" }), abs("E", "work", "home", "decision-memory", "p.db"));
  assert.equal(S.resolveDbPath({ env: { DM_DB: abs("E", "x", "y.db"), DOTSKILLS_HOME: abs("E", "h") } }), abs("E", "x", "y.db"));
  assert.equal(S.resolveDbPath({ env: { DM_DB: abs("C", "a.db") } }), abs("C", "a.db"));
  assert.equal(S.resolveDbPath({ env: { USERPROFILE: abs("E", "u") }, project: "p" }), abs("E", "u", ".dotskills", "decision-memory", "p.db"));
  assert.equal(S.resolveDbPath({ env: { HOME: abs("E", "u") } }), abs("E", "u", ".dotskills", "decision-memory", "default.db"));
  const dir = mk();
  const db = dbOf(dir);
  const id = add(db, "decision", "API 로도 열린다").id;
  const store = S.openStore(db);
  const hits = store.search("열린다", { limit: 3 });
  assert.equal(hits[0].id, id);
  store.close();
});

test("show: 번호로 결정·정정을 찾고, 없으면 빈 배열이며 DB 를 만들지 않는다", () => {
  const db = path.join(mk(), "show.db");
  assert.deepEqual(dm(["--db", db, "show", "1"]).json, []);
  assert.equal(fs.existsSync(db), false);
  dm(["--db", db, "add", "decision", "--text", "첫 결정"]);
  dm(["--db", db, "add", "decision", "--text", "둘째 결정", "--replaces", "1"]);
  dm(["--db", db, "add", "correction", "--text", "첫 정정", "--enforce", "none", "시험"]);
  const show = (...ids) => dm(["--db", db, "show", ...ids]).json.map(r => `${r.kind}:${r.id}:${r.status}`);
  assert.deepEqual(show("1"), ["decision:1:superseded", "correction:1:active"]);
  assert.deepEqual(show("decision:2", "correction:1", "99"), ["decision:2:active", "correction:1:active"]);
  for (const bad of [["show", "e1"], ["show", "0"]]) assert.equal(dm(["--db", db, ...bad]).code, 1, bad.join(" "));
  for (const misused of [["show"], ["show", "1", "--limit", "3"]]) assert.equal(dm(["--db", db, ...misused]).code, 2, misused.join(" "));
});
