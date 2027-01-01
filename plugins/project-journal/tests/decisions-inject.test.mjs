// node --test plugins/project-journal/tests/decisions-inject.test.mjs
// dm4 계약(2/2): SessionStart·PostCompact 훅이 dm.mjs brief 의 블록(열린 pending + 결정)을 additionalContext 에 붙인다.
// 훅은 DM_CLI(환경 변수) 또는 ../../decision-memory/scripts/dm.mjs 를 찾아 spawn 한다. 못 찾거나 실패하면 조용히 생략(기존 출력 그대로).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const SESSION = path.resolve(here, "..", "hooks-handlers", "on-session-start.mjs");
const COMPACT = path.resolve(here, "..", "hooks-handlers", "on-compact.mjs");
const DM = path.resolve(here, "..", "..", "decision-memory", "scripts", "dm.mjs");
const BASE = process.env.ACCEPT_TMP || os.tmpdir();
const mk = () => fs.mkdtempSync(path.join(BASE, "dm4h-"));

function cleanEnv(extra = {}) {
  const e = { ...process.env, DM_CLI: DM, ...extra };
  delete e.DUALTRACK_CODEX;
  return e;
}
function dm(db, args) {
  const r = spawnSync(process.execPath, [DM, "--db", db, ...args], { encoding: "utf8", env: cleanEnv({ DM_DB: undefined }) });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}
function hook(file, input, extraEnv = {}) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [file, ...[]], { input: JSON.stringify(input), encoding: "utf8", env: cleanEnv(extraEnv), timeout: 15000 });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* */ }
  return { code: r.status, out: r.stdout, json, ms: Date.now() - t0, ctx: json?.hookSpecificOutput?.additionalContext ?? "" };
}
function project(withJournal = false) {
  const dir = path.join(mk(), "acmeapp");
  fs.mkdirSync(path.join(dir, ".git"), { recursive: true }); fs.writeFileSync(path.join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
  if (withJournal) fs.writeFileSync(path.join(dir, "CHECKLIST.md"), "# 체크리스트\n\n## 작업\n- [ ] A01 할 일 — mode: parallel\n");
  return dir;
}
function seed(db) {
  dm(db, ["add", "decision", "--text", "caveman 문체는 에이전트 간 지시문에만 쓴다", "--quote", "에이전트 간 지시문은 짧은 문체(caveman 계열), 사용자 답은 그대로", "--scope", "acmeapp"]);
  dm(db, ["add", "decision", "--text", "Docker·WSL 은 건드리지 않는다", "--scope", "acmeapp"]);
  dm(db, ["add", "decision", "--text", "상시 WPR 기록은 512MB 상한 프로필로만", "--scope", "acmeapp"]);
}
const bytes = (s) => Buffer.byteLength(s, "utf8");
const blockOf = (ctx) => { const i = ctx.indexOf("## 결정 기억"); if (i < 0) return ""; const rest = ctx.slice(i); const n = rest.slice(3).search(/\n## /); return n < 0 ? rest : rest.slice(0, n + 3); };

test("재시작 유지: 프로세스 A 가 pending 을 열고, 새 프로세스의 SessionStart 출력에 그 pending 이 있다", () => {
  const db = path.join(mk(), "m.db");
  const cwd = project();
  dm(db, ["add", "pending", "--command", "powershell -File gate-run.ps1", "--pid", "4242", "--notify", "claude:ses_abc", "--text", "게이트 대기"]);
  const r = hook(SESSION, { cwd, hook_event_name: "SessionStart" }, { DM_DB: db });
  assert.equal(r.code, 0);
  assert.ok(r.json, r.out);
  assert.equal(r.json.hookSpecificOutput.hookEventName, "SessionStart");
  assert.ok(r.ctx.includes("## 결정 기억"));
  assert.ok(r.ctx.includes("gate-run.ps1") && r.ctx.includes("4242") && r.ctx.includes("claude:ses_abc"));
});

test("저널·체크리스트가 없는 폴더여도 결정 블록은 나온다(기존엔 조용히 끝났다)", () => {
  const db = path.join(mk(), "m.db");
  seed(db);
  const r = hook(SESSION, { cwd: project(false) }, { DM_DB: db });
  assert.ok(r.json && r.ctx.includes("caveman"), r.out);
});

test("블록은 2048 바이트 이하이고, 체크리스트와 함께 나온다(순서: 기존 내용 뒤)", () => {
  const db = path.join(mk(), "m.db");
  for (let i = 0; i < 30; i++) dm(db, ["add", "decision", "--text", `결정 ${i}: ${"가나다 ".repeat(40)}`, "--scope", "acmeapp"]);
  dm(db, ["add", "pending", "--command", "node job.mjs", "--pid", "9", "--notify", "n", "--text", "t"]);
  const r = hook(SESSION, { cwd: project(true) }, { DM_DB: db });
  const b = blockOf(r.ctx);
  assert.ok(b && bytes(b) <= 2048, `블록 ${bytes(b)}B`);
  assert.ok(r.ctx.includes("체크리스트") || r.ctx.includes("A01"), "기존 체크리스트 요약 유지");
  assert.ok(r.ctx.indexOf("A01") < r.ctx.indexOf("## 결정 기억"), "결정 블록은 기존 내용 뒤");
});

test("PostCompact 도 같은 블록을 낸다, PreCompact 는 낸 적 없던 대로 블록을 붙이지 않는다", () => {
  const db = path.join(mk(), "m.db");
  seed(db);
  dm(db, ["add", "pending", "--command", "node wait.mjs", "--pid", "31", "--notify", "n", "--text", "t"]);
  const cwd = project(true);
  const post = hook(COMPACT, { cwd, hook_event_name: "PostCompact" }, { DM_DB: db });
  assert.equal(post.json.hookSpecificOutput.hookEventName, "PostCompact");
  assert.ok(post.ctx.includes("## 결정 기억") && post.ctx.includes("wait.mjs") && post.ctx.includes("Docker·WSL"));
  assert.ok(bytes(blockOf(post.ctx)) <= 2048);
  const pre = hook(COMPACT, { cwd, hook_event_name: "PreCompact" }, { DM_DB: db });
  assert.ok(!pre.out.includes("결정 기억"), "PreCompact 는 주입하지 않는다");
});

test("관련 결정: 폴더 이름과 같은 scope 의 결정이 훅 출력에도 먼저 나온다", () => {
  const db = path.join(mk(), "m.db");
  dm(db, ["add", "decision", "--text", "MINE 이 폴더 결정", "--scope", "acmeapp"]);
  for (let i = 0; i < 30; i++) dm(db, ["add", "decision", "--text", `OTHER-${i} ${"나".repeat(120)}`, "--scope", "x"]);
  const r = hook(SESSION, { cwd: project() }, { DM_DB: db });
  assert.ok(r.ctx.includes("MINE"), "cwd 폴더(acmeapp) 관련 결정이 잘려 나갔다");
});

test("DB·기록이 없으면 기존 출력 그대로(저널 없음 → suppressOutput 만), 결정 블록 없음, DB 를 만들지 않음", () => {
  const db = path.join(mk(), "none.db");
  const r = hook(SESSION, { cwd: project(false) }, { DM_DB: db });
  assert.equal(r.code, 0);
  assert.deepEqual(r.json, { suppressOutput: true });
  assert.equal(fs.existsSync(db), false);
  const withCl = hook(SESSION, { cwd: project(true) }, { DM_DB: db });
  assert.ok(withCl.ctx.includes("A01") && !withCl.ctx.includes("결정 기억"));
  seed(db);
  assert.ok(hook(SESSION, { cwd: project(true) }, { DM_DB: db }).ctx.includes("## 결정 기억"), "대조군: 기록이 생기면 블록이 나온다");
});

test("CLI 를 못 찾거나(DM_CLI 가 없는 파일)·DB 위치가 C: 여도 훅은 exit 0 이고 기존 출력 유지", () => {
  const cwd = project(true);
  const a = hook(SESSION, { cwd }, { DM_CLI: path.join(mk(), "missing", "dm.mjs"), DM_DB: path.join(mk(), "m.db") });
  assert.equal(a.code, 0);
  assert.ok(a.ctx.includes("A01") && !a.ctx.includes("결정 기억"));
  const b = hook(SESSION, { cwd }, { DM_DB: "C:\\dm4-should-not-exist\\m.db" });
  assert.equal(b.code, 0);
  assert.ok(b.ctx.includes("A01") && !b.ctx.includes("결정 기억"));
  assert.equal(fs.existsSync("C:\\dm4-should-not-exist"), false);
  const dbOk = path.join(mk(), "m.db");
  seed(dbOk);
  assert.ok(hook(SESSION, { cwd }, { DM_DB: dbOk }).ctx.includes("## 결정 기억"), "대조군: 정상 환경에서는 블록이 나온다");
});

test("CLI 가 멈춰도(10초 잠자는 가짜 CLI) 훅은 5초 안에 끝나고 결정 블록만 빠진다", () => {
  const dir = mk();
  const sleeper = path.join(dir, "dm.mjs");
  fs.writeFileSync(sleeper, "setTimeout(() => console.log('## 결정 기억\\n늦은 출력'), 10000);\n");
  const r = hook(SESSION, { cwd: project(true) }, { DM_CLI: sleeper, DM_DB: path.join(dir, "m.db") });
  assert.equal(r.code, 0);
  assert.ok(r.ms < 5000, `훅 시간 ${r.ms}ms`);
  assert.ok(r.ctx.includes("A01") && !r.ctx.includes("늦은 출력"));
});

test("CLI 가 쓰레기·오류를 내면(exit 1, 비-블록 출력) 주입하지 않는다", () => {
  const dir = mk();
  const bad = path.join(dir, "dm.mjs");
  fs.writeFileSync(bad, "console.log('엉뚱한 출력'); process.exit(1);\n");
  const r = hook(SESSION, { cwd: project(true) }, { DM_CLI: bad, DM_DB: path.join(dir, "m.db") });
  assert.ok(!r.ctx.includes("엉뚱한 출력"));
});
