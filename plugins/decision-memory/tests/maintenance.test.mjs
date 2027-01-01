// node --test plugins/decision-memory/tests/maintenance.test.mjs
// dm8 계약(3/3): 백업을 SessionStart 에서 하루 한 번 --soft 로 돌린다.
// scripts/dm-maintain.mjs backup (전경, 상태 파일 판단) + project-journal on-session-start.mjs 가 그것을 분리(detached) 실행.
// NAS 는 DM_NAS_DIR(E: 임시 폴더)로 대신한다. Z: 에는 쓰지 않는다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { backupName } from "../lib/backup.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const MAINTAIN = path.resolve(here, "..", "scripts", "dm-maintain.mjs");
const DM = path.resolve(here, "..", "scripts", "dm.mjs");
const SESSION = path.resolve(here, "..", "..", "project-journal", "hooks-handlers", "on-session-start.mjs");
const COMPACT = path.resolve(here, "..", "..", "project-journal", "hooks-handlers", "on-compact.mjs");
const BASE = process.env.ACCEPT_TMP || os.tmpdir();
const mk = () => fs.mkdtempSync(path.join(BASE, "dm8m-"));

function envOf(o = {}) {
  const e = { ...process.env, ...o };
  for (const [k, v] of Object.entries(o)) if (v === undefined) delete e[k];
  delete e.DUALTRACK_CODEX; if (o.DUALTRACK_CODEX) e.DUALTRACK_CODEX = o.DUALTRACK_CODEX;
  return e;
}
function world() {
  const root = mk();
  const w = { home: path.join(root, "home"), db: path.join(root, "mem.db"), nas: path.join(root, "nas") };
  fs.mkdirSync(w.home, { recursive: true });
  const r = spawnSync(process.execPath, [DM, "--db", w.db, "add", "decision", "--text", "백업 시험용 결정"], { encoding: "utf8", env: envOf({ DM_DB: undefined, DOTSKILLS_HOME: undefined }) });
  assert.equal(r.status, 0, r.stderr);
  w.env = { DOTSKILLS_HOME: w.home, DM_DB: w.db, DM_NAS_DIR: w.nas, DM_CLI: DM };
  w.name = backupName(w.db);   // 파일 이름 + 경로 해시
  w.state = path.join(w.home, "state", "decision-memory", "last-backup", w.name + ".json");
  return w;
}
function maintain(args, env) {
  const r = spawnSync(process.execPath, [MAINTAIN, ...args], { encoding: "utf8", env: envOf(env), timeout: 30000 });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* */ }
  return { code: r.status, out: r.stdout, err: r.stderr, json };
}
/** 어느 OS 에서도 만들 수 없는 폴더: 이미 있는 파일의 아래. */
const unreachable = (w) => path.join(w.db, "no-such-nas");
const readState = (w) => JSON.parse(fs.readFileSync(w.state, "utf8"));
const backups = (w) => (fs.existsSync(w.nas) ? fs.readdirSync(w.nas).filter((n) => new RegExp("^" + w.name + "-\\d{8}\\.db$").test(n)) : []);
function waitFor(pred, ms = 10000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (pred()) return true; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); }
  return pred();
}
/** 백업은 사본을 먼저, 상태를 나중에 쓴다. 상태까지 온전히 읽혀야 끝난 것이다. */
const finished = (file) => { try { return Boolean(JSON.parse(fs.readFileSync(file, "utf8")).date); } catch { return false; } };
function hook(file, input, env) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [file], { input: JSON.stringify(input), encoding: "utf8", env: envOf(env), timeout: 20000 });
  return { code: r.status, out: r.stdout, ms: Date.now() - t0 };
}
const proj = () => { const d = path.join(mk(), "acmeapp"); fs.mkdirSync(path.join(d, ".git"), { recursive: true }); fs.writeFileSync(path.join(d, ".git", "HEAD"), "ref: refs/heads/main\n"); return d; };

test("dm-maintain backup: 첫 실행은 NAS 폴더에 오늘 사본을 만들고 상태 파일에 {date, ok:true, file}", () => {
  const w = world();
  const r = maintain(["backup", "--date", "2026-11-07"], w.env);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.json.ok, true);
  assert.deepEqual(backups(w), [w.name + "-20261107.db"]);
  const st = readState(w);
  assert.equal(st.date, "2026-11-07");
  assert.equal(st.ok, true);
  assert.match(st.file, new RegExp(w.name + "-20261107\\.db$"));
  assert.equal(r.err, "");
});

test("같은 날 두 번째 실행은 skipped(사본·상태 불변), 다음 날은 새 사본", () => {
  const w = world();
  maintain(["backup", "--date", "2026-11-07"], w.env);
  const m1 = fs.statSync(path.join(w.nas, w.name + "-20261107.db")).mtimeMs;
  const again = maintain(["backup", "--date", "2026-11-07"], w.env);
  assert.equal(again.code, 0);
  assert.equal(again.json.skipped, true);
  assert.equal(fs.statSync(path.join(w.nas, w.name + "-20261107.db")).mtimeMs, m1);
  const next = maintain(["backup", "--date", "2026-11-08"], w.env);
  assert.equal(next.json.ok, true);
  assert.deepEqual(backups(w).sort(), [w.name + "-20261107.db", w.name + "-20261108.db"]);
  assert.equal(readState(w).date, "2026-11-08");
});

test("--force 는 상태와 무관하게 다시 만든다", () => {
  const w = world();
  maintain(["backup", "--date", "2026-11-07"], w.env);
  const f = maintain(["backup", "--date", "2026-11-07", "--force"], w.env);
  assert.equal(f.json.ok, true);
  assert.notEqual(f.json.skipped, true);
});

test("NAS 에 닿지 못하면(만들 수 없는 폴더) exit 0 + {ok:false}, 상태에 ok:false 로 남고 다음 실행이 재시도한다", () => {
  const w = world();
  const bad = maintain(["backup", "--date", "2026-11-07"], { ...w.env, DM_NAS_DIR: unreachable(w) });
  assert.equal(bad.code, 0, "soft: 본 작업을 막지 않는다");
  assert.equal(bad.json.ok, false);
  assert.equal(readState(w).ok, false);
  assert.equal(readState(w).date, "2026-11-07");
  const retry = maintain(["backup", "--date", "2026-11-07"], w.env);
  assert.equal(retry.json.ok, true);
  assert.notEqual(retry.json.skipped, true, "실패한 날은 건너뛰지 않는다");
  assert.deepEqual(backups(w), [w.name + "-20261107.db"]);
});

test("DB 가 없으면 아무것도 하지 않는다(skipped:'no-db', 상태·NAS 폴더 생성 없음)", () => {
  const w = world();
  const r = maintain(["backup", "--date", "2026-11-07"], { ...w.env, DM_DB: path.join(mk(), "none.db") });
  assert.equal(r.code, 0);
  assert.equal(r.json.skipped, "no-db");
  assert.equal(fs.existsSync(w.state), false);
  assert.equal(fs.existsSync(w.nas), false);
});

test("state/local.json 이 막은 위치는 거부하되 exit 0 + ok:false (soft)", () => {
  const w = world();
  const denied = path.join(mk(), "denied");
  fs.mkdirSync(path.join(w.home, "state"), { recursive: true });
  fs.writeFileSync(path.join(w.home, "state", "local.json"), JSON.stringify({ backupDenyRoots: [denied] }));
  const a = maintain(["backup"], { ...w.env, DM_NAS_DIR: path.join(denied, "x") });
  assert.equal(a.code, 0);
  assert.equal(a.json.ok, false);
  assert.equal(fs.existsSync(denied), false);
});

test("SessionStart 훅: 하루 한 번 백업을 분리 실행한다 — 훅은 3초 안에 끝나고 출력은 백업과 무관, 백업은 곧 생긴다", () => {
  const w = world();
  const cwd = proj();
  const r = hook(SESSION, { cwd, hook_event_name: "SessionStart" }, w.env);
  assert.equal(r.code, 0);
  assert.ok(r.ms < 3000, `훅 ${r.ms}ms`);
  assert.ok(waitFor(() => backups(w).length === 1 && finished(w.state)), "분리 실행된 백업이 생기지 않았다");
  assert.equal(readState(w).ok, true);
  const today = readState(w).date;
  assert.match(today, /^\d{4}-\d{2}-\d{2}$/);
  const m1 = fs.statSync(path.join(w.nas, backups(w)[0])).mtimeMs;
  const r2 = hook(SESSION, { cwd, hook_event_name: "SessionStart" }, w.env);
  assert.equal(r2.code, 0);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
  assert.equal(backups(w).length, 1);
  assert.equal(fs.statSync(path.join(w.nas, backups(w)[0])).mtimeMs, m1, "같은 날 두 번째 세션은 다시 백업하지 않는다");
});

test("SessionStart: NAS 불가여도 훅은 exit 0·3초 이내, 출력(결정 블록)은 그대로", () => {
  const w = world();
  const r = hook(SESSION, { cwd: proj(), hook_event_name: "SessionStart" }, { ...w.env, DM_NAS_DIR: unreachable(w) });
  assert.equal(r.code, 0);
  assert.ok(r.ms < 3000);
  assert.ok(r.out.includes("## 결정 기억"), "dm4 블록은 백업과 무관하게 나온다");
  assert.ok(waitFor(() => finished(w.state)));
  assert.equal(readState(w).ok, false);
});

test("백업을 부르지 않는 경우: 작업자 모드(DUALTRACK_CODEX=1)·DB 없음·PostCompact", () => {
  const w = world();
  hook(SESSION, { cwd: proj(), hook_event_name: "SessionStart" }, { ...w.env, DUALTRACK_CODEX: "1" });
  hook(SESSION, { cwd: proj(), hook_event_name: "SessionStart" }, { ...w.env, DM_DB: path.join(mk(), "none.db") });
  hook(COMPACT, { cwd: proj(), hook_event_name: "PostCompact" }, w.env);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2500);
  assert.equal(fs.existsSync(w.state), false);
  assert.deepEqual(backups(w), []);
  hook(SESSION, { cwd: proj(), hook_event_name: "SessionStart" }, w.env);
  assert.ok(waitFor(() => fs.existsSync(w.state)), "대조군: 일반 SessionStart 는 백업을 부른다");
});

test("정적: lib/maintenance 로직이 네트워크를 쓰지 않는다(dm-maintain.mjs)", () => {
  assert.ok(fs.existsSync(MAINTAIN), "scripts/dm-maintain.mjs 없음");
  assert.ok(!/\bfetch\s*\(|https?:\/\/|node:(http|https|net|tls|dgram|dns)\b|\.connect\s*\(/.test(fs.readFileSync(MAINTAIN, "utf8")));
});

// ---- 프로젝트별 DB 자동 백업(검수 89 P2-4) ----
function projectWorld(names) {
  const root = mk();
  const w = { home: path.join(root, "home"), nas: path.join(root, "nas") };
  fs.mkdirSync(w.home, { recursive: true });
  for (const name of names) {
    const r = spawnSync(process.execPath, [DM, "--project", name, "add", "decision", "--text", name + " 결정"], { encoding: "utf8", env: envOf({ DM_DB: undefined, DOTSKILLS_HOME: w.home }) });
    assert.equal(r.status, 0, r.stderr);
  }
  w.env = { DOTSKILLS_HOME: w.home, DM_DB: undefined, DM_NAS_DIR: w.nas, DM_CLI: DM };
  w.dbOf = (name) => path.join(w.home, "decision-memory", name + ".db");
  w.bn = (name) => backupName(w.dbOf(name));
  w.stateOf = (name) => path.join(w.home, "state", "decision-memory", "last-backup", w.bn(name) + ".json");
  return w;
}

test("acmeapp.db 만 있어도(default.db 없음) 백업된다", () => {
  const w = projectWorld(["acmeapp-abcd1234"]);
  assert.equal(fs.existsSync(path.join(w.home, "decision-memory", "default.db")), false);
  const r = maintain(["backup", "--date", "2026-11-07"], w.env);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.json.ok, true);
  assert.notEqual(r.json.skipped, "no-db");
  assert.deepEqual(fs.readdirSync(w.nas).filter((n) => n.endsWith(".db")), [w.bn("acmeapp-abcd1234") + "-20261107.db"]);
  assert.equal(JSON.parse(fs.readFileSync(w.stateOf("acmeapp-abcd1234"), "utf8")).ok, true);
});

test("같은 날 DB 두 개가 모두 백업되고, 상태는 DB별이라 한쪽 성공이 다른 쪽을 건너뛰게 하지 않는다", () => {
  const w = projectWorld(["alpha-11111111", "beta-22222222"]);
  const r = maintain(["backup", "--date", "2026-11-07"], w.env);
  assert.equal(r.json.ok, true);
  assert.deepEqual(fs.readdirSync(w.nas).filter((n) => n.endsWith(".db")).sort(), [w.bn("alpha-11111111") + "-20261107.db", w.bn("beta-22222222") + "-20261107.db"].sort());
  assert.ok(fs.existsSync(w.stateOf("alpha-11111111")) && fs.existsSync(w.stateOf("beta-22222222")));
  // 새 DB 가 하루 중간에 생겨도 그 DB 는 같은 날 두 번째 실행에서 백업된다.
  const add = spawnSync(process.execPath, [DM, "--project", "gamma-33333333", "add", "decision", "--text", "새 프로젝트"], { encoding: "utf8", env: envOf({ DM_DB: undefined, DOTSKILLS_HOME: w.home }) });
  assert.equal(add.status, 0, add.stderr);
  const again = maintain(["backup", "--date", "2026-11-07"], w.env);
  assert.equal(again.json.ok, true);
  assert.ok(fs.existsSync(path.join(w.nas, w.bn("gamma-33333333") + "-20261107.db")));
  const byDb = Object.fromEntries(again.json.dbs.map((d) => [d.db, d]));
  assert.equal(byDb["alpha-11111111"].skipped, true);
  assert.equal(byDb["gamma-33333333"].skipped, undefined);
});

test("SessionStart 훅: DM_DB 없이 decision-memory 폴더에 프로젝트 DB 만 있어도 백업을 띄운다(옛 default.db·C: 조건 없음)", () => {
  const w = projectWorld(["acmeapp-abcd1234"]);
  const r = hook(SESSION, { cwd: proj(), hook_event_name: "SessionStart" }, w.env);
  assert.equal(r.code, 0);
  assert.ok(waitFor(() => fs.existsSync(w.nas) && fs.readdirSync(w.nas).some((n) => n.startsWith(w.bn("acmeapp-abcd1234") + "-") && /\d{8}\.db$/.test(n)) && finished(w.stateOf("acmeapp-abcd1234"))), "프로젝트 DB 백업이 생기지 않았다");
  assert.equal(JSON.parse(fs.readFileSync(w.stateOf("acmeapp-abcd1234"), "utf8")).ok, true);
});
