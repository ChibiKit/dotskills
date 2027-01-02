// node --test plugins/decision-memory/tests/brief.test.mjs
// dm4 계약(1/2): dm.mjs brief — 세션 시작 주입용 블록(열린 pending + 관련·최근 결정)을 2KB 이하 텍스트로 낸다.
// 임시 폴더는 ACCEPT_TMP 또는 os.tmpdir() (E:). DB 는 --db 로 지정한다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

// 이 시험은 한국어 문구를 견준다. 기계의 언어에 기대지 않는다.
process.env.DOTSKILLS_LANG = "ko";

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(here, "..", "scripts", "dm.mjs");
const BASE = os.tmpdir();
const mk = () => fs.mkdtempSync(path.join(BASE, "dm4b-"));

function env() {
  const e = { ...process.env };
  delete e.DM_DB; delete e.DOTSKILLS_HOME;
  return e;
}
function dm(args) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: env() });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* 본문이 JSON 이 아님 */ }
  return { code: r.status, out: r.stdout, err: r.stderr, json };
}
const add = (db, kind, text, extra = []) => { const r = dm(["--db", db, "add", kind, "--text", text, ...extra]); assert.equal(r.code, 0, r.err); return r.json; };
const pend = (db, command, pid = 100, extra = []) => add(db, "pending", `대기: ${command.slice(0, 20)}`, ["--command", command, "--pid", String(pid), "--notify", "claude:ses_x", ...extra]);
const brief = (db, extra = []) => dm(["--db", db, "brief", ...extra]);
const bytes = (s) => Buffer.byteLength(s, "utf8");

// 오늘(2026-11-07) 실제 결정 4개
const REAL = [
  ["caveman 문체는 에이전트 간 지시문에만 쓴다. 사용자에게 보이는 답은 그대로 쓴다", "acmeapp"],
  ["번역 수리는 CLI 우선, API 는 CLI 를 못 쓸 때만 대체로 쓴다", "acmeapp"],
  ["Docker·WSL 은 건드리지 않는다. 다른 프로젝트가 쓰는 중이다", "acmeapp"],
  ["상시 WPR 기록은 512MB 상한 프로필로만 돌리고 ETW 버퍼를 감시한다", "acmeapp"],
];

test("brief: DB 가 없으면 빈 출력 exit 0 이고 DB 파일을 만들지 않는다", () => {
  const db = path.join(mk(), "none.db");
  const r = brief(db);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "");
  assert.equal(fs.existsSync(db), false, "읽기만 한다 — 빈 DB 를 만들지 않는다");
});

test("brief: DB 는 있으나 기록이 없으면 빈 출력", () => {
  const db = path.join(mk(), "m.db");
  add(db, "failure", "실패 기록만 있다");
  const r = brief(db);
  assert.equal(r.code, 0);
  assert.equal(r.out, "");
});

test("brief: 열린 pending 전부 + 결정, 머리줄과 구역 이름, 닫힌 pending·대체된 결정은 빠진다", () => {
  const db = path.join(mk(), "m.db");
  const p1 = pend(db, "powershell -File gate.ps1", 4242);
  const p2 = pend(db, "node track.mjs gate dm4", 4343);
  const closed = pend(db, "echo closed-job", 1);
  assert.equal(dm(["--db", db, "close", String(closed.id)]).code, 0);
  for (const [t, s] of REAL) add(db, "decision", t, ["--scope", s, "--quote", "q"]);
  const old = add(db, "decision", "옛 결정은 숨는다 OLDONE");
  assert.equal(dm(["--db", db, "supersede", "--old", String(old.id), "--text", "새 결정 NEWONE"]).code, 0);
  const r = brief(db);
  assert.equal(r.code, 0, r.err);
  const o = r.out;
  assert.ok(o.startsWith("## 결정 기억"), o.slice(0, 40));
  assert.match(o, /### 대기 중/);
  assert.match(o, /### 이미 정한 결정/);
  assert.ok(o.includes("powershell -File gate.ps1") && o.includes("4242") && o.includes("claude:ses_x"));
  assert.ok(o.includes("node track.mjs gate dm4") && o.includes("4343"));
  assert.ok(!o.includes("echo closed-job"), "닫힌 pending 은 뺀다");
  assert.ok(o.includes("caveman") && o.includes("Docker·WSL") && o.includes("WPR") && o.includes("CLI 우선"));
  assert.ok(o.includes("NEWONE") && !o.includes("OLDONE"), "대체된 결정은 뺀다");
  assert.match(o, /\d{4}-\d{2}-\d{2}/, "결정 날짜 표시");
  assert.ok(o.indexOf("### 대기 중") < o.indexOf("### 이미 정한 결정"), "pending 이 먼저");
  assert.equal(p1.kind, "pending");
  void p2;
});

test("2KB 상한: 결정 40개(긴 본문) + pending 5개여도 2048 바이트 이하, pending 5개는 모두 보인다", () => {
  const db = path.join(mk(), "m.db");
  for (let i = 0; i < 5; i++) pend(db, `node long-job-${i}.mjs --arg ${"x".repeat(70)}`, 500 + i);
  for (let i = 0; i < 40; i++) add(db, "decision", `결정 ${i}번: ${"가나다라마바사 ".repeat(25)}`, ["--scope", "acmeapp"]);
  const r = brief(db);
  assert.ok(bytes(r.out) <= 2048, `크기 ${bytes(r.out)}`);
  assert.ok(bytes(r.out) > 1000, "여유가 있으면 결정으로 채운다");
  for (let i = 0; i < 5; i++) assert.ok(r.out.includes(`long-job-${i}.mjs`), `pending ${i} 누락`);
  assert.match(r.out, /결정 \d+번/);
  const strict = brief(db, ["--max-bytes", "800"]);
  assert.ok(bytes(strict.out) <= 800, `800 상한 ${bytes(strict.out)}`);
  assert.ok(strict.out.length > 0);
});

test("pending 이 너무 많으면 앞에서부터 보여주고 '외 N건 … list-pending' 안내, 여전히 2048 이하", () => {
  const db = path.join(mk(), "m.db");
  for (let i = 0; i < 60; i++) pend(db, `job-${i} ${"y".repeat(60)}`, 1000 + i);
  add(db, "decision", "이 결정은 밀려도 된다");
  const r = brief(db);
  assert.ok(bytes(r.out) <= 2048, `크기 ${bytes(r.out)}`);
  const shown = (r.out.match(/^- #\d+ job-/gm) || []).length;
  assert.ok(shown >= 10 && shown < 60, `보인 pending ${shown}`);
  assert.match(r.out, /외 \d+건/);
  assert.match(r.out, /list-pending/);
  assert.ok(r.out.includes("job-0 "), "가장 오래 기다린 것부터");
});

test("한 줄이 매우 긴 명령도 잘려 들어가고, 잘린 곳에서 한글이 깨지지 않는다(유효한 UTF-8)", () => {
  const db = path.join(mk(), "m.db");
  pend(db, "node x.mjs " + "한글인수".repeat(200), 77);
  for (const [t] of REAL) add(db, "decision", t + " " + "가".repeat(900));
  const r = brief(db);
  assert.ok(r.out.startsWith("## 결정 기억"), "블록이 있어야 한다");
  assert.ok(bytes(r.out) <= 2048);
  assert.ok(!r.out.includes("\uFFFD"), "깨진 문자 없음");
  assert.equal(Buffer.from(r.out, "utf8").toString("utf8"), r.out);
});

test("관련 결정 우선: scope 가 --cwd 폴더 이름과 같은 결정이 더 새로운 다른 scope 결정보다 앞", () => {
  const db = path.join(mk(), "m.db");
  add(db, "decision", "MINE-A 이 폴더에 관련된 옛 결정", ["--scope", "acmeapp"]);
  add(db, "decision", "MINE-B 이 폴더에 관련된 옛 결정", ["--scope", "AcmeApp"]);
  for (let i = 0; i < 30; i++) add(db, "decision", `OTHER-${i} 다른 곳 결정 ${"나".repeat(120)}`, ["--scope", "other"]);
  const cwd = path.join(mk(), "acmeapp");
  fs.mkdirSync(cwd);
  const o = brief(db, ["--cwd", cwd]).out;
  assert.ok(bytes(o) <= 2048);
  assert.ok(o.includes("MINE-A") && o.includes("MINE-B"), "관련 결정이 잘려 나가면 안 된다");
  const firstOther = o.search(/OTHER-\d+/);
  assert.ok(firstOther === -1 || o.indexOf("MINE-A") < firstOther, "관련 결정이 먼저");
  const noCwd = brief(db).out;
  assert.ok(noCwd.includes("OTHER-29"), "cwd 가 없으면 최신순");
});

test("brief 는 읽기 전용: 실행 전후 DB 파일의 내용이 같다", () => {
  const db = path.join(mk(), "m.db");
  add(db, "decision", "읽기 전용 확인");
  pend(db, "x", 1);
  const before = dm(["--db", db, "search", "확인", "--all"]).json;
  assert.ok(brief(db).out.startsWith("## 결정 기억"), "블록이 있어야 한다");
  assert.ok(brief(db, ["--cwd", "E:\\x"]).out.length > 0);
  assert.deepEqual(dm(["--db", db, "search", "확인", "--all"]).json, before);
  assert.equal(dm(["--db", db, "list-pending"]).json.length, 1);
});

test("brief 옵션 검증: 잘못된 --max-bytes 는 exit 1, 상대 경로는 거부", () => {
  const db = path.join(mk(), "m.db");
  add(db, "decision", "옵션 검증");
  const okRun = brief(db, ["--max-bytes", "500"]);
  assert.equal(okRun.code, 0, okRun.err);
  assert.ok(okRun.out.length > 0, "대조군: 정상 옵션은 블록을 낸다");
  assert.equal(brief(db, ["--max-bytes", "abc"]).code, 1);
  assert.equal(brief(db, ["--max-bytes", "10"]).code, 1, "너무 작은 상한(<200)은 오류");
  assert.equal(dm(["--db", "relative\\a.db", "brief"]).code, 1);
});

test("정적: lib/brief.mjs 가 있고 네트워크 호출이 없다", () => {
  const f = path.resolve(here, "..", "lib", "brief.mjs");
  assert.ok(fs.existsSync(f), "lib/brief.mjs 없음");
  const s = fs.readFileSync(f, "utf8");
  assert.ok(!/\bfetch\s*\(|https?:\/\/|node:(http|https|net|tls|dgram|dns)\b|\.connect\s*\(/.test(s));
  void pathToFileURL;
});
