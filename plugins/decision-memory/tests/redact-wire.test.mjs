// node --test plugins/decision-memory/tests/redact-wire.test.mjs
// dm8 계약(1/3): store 의 모든 기록 경로(add·supersede)에 lib/secrets.mjs 의 redact 를 연결한다.
// 마스킹되면 표식으로 저장 + 출력 JSON 에 redacted 종류 목록, rejected(고엔트로피 잔여물)면 기록 거부(exit 1, 행 없음).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

// 이 시험은 한국어 문구를 견준다. 기계의 언어에 기대지 않는다.
process.env.DOTSKILLS_LANG = "ko";

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(here, "..", "scripts", "dm.mjs");
const BASE = process.env.ACCEPT_TMP || os.tmpdir();
const mk = () => fs.mkdtempSync(path.join(BASE, "dm8r-"));

function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const rs = (r, n, set = ALNUM) => "Az4" + Array.from({ length: n - 3 }, () => set[Math.floor(r() * set.length)]).join("");

function dm(args) {
  const e = { ...process.env }; delete e.DM_DB; delete e.DOTSKILLS_HOME;
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: e });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* */ }
  return { code: r.status, out: r.stdout, err: r.stderr, json };
}
const rows = (db, table) => { const d = new DatabaseSync(db, { readOnly: true }); const n = d.prepare(`select count(*) c from ${table}`).get().c; d.close(); return n; };

test("마스킹: 본문·인용의 토큰이 표식으로 저장되고 원문 토큰은 DB·검색 색인 어디에도 없다", () => {
  const db = path.join(mk(), "m.db");
  const gh = "ghp_" + rs(rng(1), 36);
  const r = dm(["--db", db, "add", "decision", "--text", `푸시는 ${gh} 로 한다`, "--quote", `토큰 ${gh} 써`, "--scope", "acmeapp"]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.json.redacted, ["github-token"]);
  const hit = dm(["--db", db, "search", "푸시는"]).json[0];
  assert.ok(hit.text.includes("[REDACTED:github-token]") && hit.quote.includes("[REDACTED:github-token]"));
  assert.ok(!hit.text.includes(gh) && !hit.quote.includes(gh));
  assert.deepEqual(dm(["--db", db, "search", gh.slice(0, 20)]).json, [], "색인에도 없다");
  assert.ok(!fs.readFileSync(db).includes(Buffer.from(gh)), "DB 파일 바이트에 토큰이 없다");
});

test("마스킹 대상 열: scope·ref·pending 의 command·notify 도 걸러진다", () => {
  const db = path.join(mk(), "m.db");
  const key = rs(rng(2), 32);
  const r = dm(["--db", db, "add", "pending", "--command", `STRIPE_API_KEY=${key} node job.mjs`, "--pid", "5", "--notify", "claude:ses_1", "--text", "대기"]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.json.redacted, ["env-secret"]);
  const p = dm(["--db", db, "list-pending"]).json[0];
  assert.ok(!p.command.includes(key) && p.command.includes("[REDACTED:env-secret]") && p.command.includes("node job.mjs"));
  const bearer = rs(rng(3), 40);
  const v = dm(["--db", db, "add", "verification", "--text", "확인", "--ref", `Bearer ${bearer}`]);
  assert.equal(v.code, 0, v.err);
  assert.ok(!dm(["--db", db, "search", "확인"]).json[0].ref.includes(bearer));
});

test("거부: 마스킹 패턴에 안 걸린 고엔트로피 문자열이 남으면 exit 1, 이유와 'high-entropy' 가 stderr 에, 행은 생기지 않는다", () => {
  const db = path.join(mk(), "m.db");
  assert.equal(dm(["--db", db, "add", "decision", "--text", "정상 결정"]).code, 0);
  const blob = rs(rng(4), 56, ALNUM + "-_");
  const r = dm(["--db", db, "add", "decision", "--text", `내부 키는 ${blob} 라고 한다`]);
  assert.equal(r.code, 1);
  assert.match(r.err, /high-entropy/);
  assert.match(r.err, /비밀/);
  assert.ok(!r.err.includes(blob), "오류 메시지에도 값을 싣지 않는다");
  assert.equal(r.out, "");
  assert.equal(rows(db, "decisions"), 1);
  const q = dm(["--db", db, "add", "failure", "--text", "정상", "--quote", `원문 ${blob}`]);
  assert.equal(q.code, 1, "quote 만 걸려도 거부");
  assert.equal(rows(db, "failures"), 0);
});

test("정상 기록은 redacted 키가 없다(한국어·경로·SHA 오탐 0)", () => {
  const db = path.join(mk(), "m.db");
  const sha = "313c5cfed" + "0123456789abcdef0123456789abcd";
  const r = dm(["--db", db, "add", "decision", "--text", `E:\\acmeapp\\acmeapp\\work\\friend1028\\build-record.md 커밋 ${sha} 규칙: 번역 수리는 3사 순환`, "--quote", "수리 CLI 우선·API 대체(사용자 2026-11-07)"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(!("redacted" in r.json));
  assert.ok(dm(["--db", db, "search", "friend1028"]).json[0].text.includes(sha));
  const withKey = dm(["--db", db, "add", "decision", "--text", `키 ghp_${rs(rng(9), 36)}`]);
  assert.deepEqual(withKey.json?.redacted, ["github-token"], "대조군: 비밀값이 있으면 redacted 가 있다");
});

test("supersede 경로도 같다: 마스킹되고, 거부되면 옛 결정이 그대로 active", () => {
  const db = path.join(mk(), "m.db");
  const old = dm(["--db", db, "add", "decision", "--text", "옛 결정 OLDX"]).json;
  const blob = rs(rng(5), 60, ALNUM + "-_");
  const bad = dm(["--db", db, "supersede", "--old", String(old.id), "--text", `새 결정 ${blob}`]);
  assert.equal(bad.code, 1);
  assert.equal(dm(["--db", db, "search", "OLDX"]).json[0].status, "active");
  assert.equal(rows(db, "decisions"), 1);
  const key = "sk-ant-api03-" + rs(rng(6), 80, ALNUM + "-_");
  const ok = dm(["--db", db, "supersede", "--old", String(old.id), "--text", `새 결정 ${key}`]);
  assert.equal(ok.code, 0, ok.err);
  assert.deepEqual(ok.json.redacted, ["anthropic-key"]);
  const all = dm(["--db", db, "search", "결정", "--all"]).json;
  assert.ok(all.every((h) => !h.text.includes(key)));
});

test("lib/store.mjs 는 secrets.mjs 를 정적으로 가져온다(우회 불가: 모든 add 경로가 한 함수를 지난다)", () => {
  const s = fs.readFileSync(path.resolve(here, "..", "lib", "store.mjs"), "utf8");
  assert.match(s, /secrets\.mjs/);
  assert.match(s, /redact\s*\(/);
});
