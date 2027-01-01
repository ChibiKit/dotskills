// node --test tests/engine-prev.test.mjs
// dsrel2a 계약(dsrel2 에서 엔진 설치·복구 부분만 떼어 냄; 훅 쪽은 dsrel2b): 엔진 교체 중에도 훅이 판정할 수 있게 직전 엔진을 `bin/dotskills.prev[.exe]` 로 남기고, 엔진이 고장 났을 때의 복구를
// 기록이 남는 명시적 명령(`node scripts/install.mjs --restore-prev-engine --reason "<글>"`)으로 한정한다. 몰래 끄는 우회는 만들지 않는다.
// 규약은 `.dualtrack/dsrel2a/spec.md`. 이 파일은 구현자가 고칠 수 없다. 가짜 cargo(tests/fake-cargo.cjs)와 임시 HOME 만 쓴다.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { hostlessEnv } from "../scripts/lib/hostless-env.mjs";
import { fakeEngineEnv } from "./support/fake-engine.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const parent = process.env.DOTSKILLS_TEST_TMP || os.tmpdir();
fs.mkdirSync(parent, { recursive: true });
const TMP = fs.mkdtempSync(path.join(parent, "suite-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5 }));
const WIN = process.platform === "win32";
const CUR = WIN ? "dotskills.exe" : "dotskills";
const PREV = WIN ? "dotskills.prev.exe" : "dotskills.prev";
let n = 0;
const freshHome = () => {
  const home = path.join(TMP, `prev-h-${process.pid}-${++n}`);
  for (const host of [".claude", ".codex"]) fs.mkdirSync(path.join(home, host), { recursive: true });
  return home;
};
function install(home, { extra = [], env = {} } = {}) {
  const e = { ...hostlessEnv(), ...fakeEngineEnv(), USERPROFILE: home, HOME: home, DOTSKILLS_CODEX_BIN: path.join(home, "no-such-codex"), TEMP: TMP, TMP, ...env };
  delete e.DOTSKILLS_HOME;
  delete e.CARGO_TARGET_DIR;
  delete e.DUALTRACK_CODEX;
  Object.assign(e, env);
  return spawnSync(process.execPath, [path.join(ROOT, "scripts", "install.mjs"), ...extra], { env: e, encoding: "utf8", windowsHide: true, timeout: 600000 });
}
const bin = (home, name) => path.join(home, ".dotskills", "bin", name);
const read = p => fs.readFileSync(p, "utf8");

test("prev_engine_kept_on_reinstall: 재설치하면 직전 엔진이 prev 로 남고 현재는 새것이다(첫 설치에는 prev 가 없다)", () => {
  const home = freshHome();
  assert.equal(install(home, { env: { FAKE_CARGO_TAG: "v1" } }).status, 0);
  assert.ok(!fs.existsSync(bin(home, PREV)), "첫 설치에는 prev 가 없다");
  assert.equal(install(home, { env: { FAKE_CARGO_TAG: "v2" } }).status, 0);
  assert.equal(read(bin(home, CUR)), "FAKE-ENGINE-v2");
  assert.equal(read(bin(home, PREV)), "FAKE-ENGINE-v1");
  assert.equal(install(home, { env: { FAKE_CARGO_TAG: "v3" } }).status, 0);
  assert.equal(read(bin(home, PREV)), "FAKE-ENGINE-v2", "prev 는 항상 직전 하나");
  assert.deepEqual(fs.readdirSync(path.dirname(bin(home, CUR))).sort(), [CUR, PREV].sort(), "임시 파일이 남지 않는다");
});

test("failed_build_keeps_both_current_and_prev: 빌드 실패는 현재도 prev 도 바꾸지 않는다", () => {
  const home = freshHome();
  assert.equal(install(home, { env: { FAKE_CARGO_TAG: "v1" } }).status, 0);
  assert.equal(install(home, { env: { FAKE_CARGO_TAG: "v2" } }).status, 0);
  const r = install(home, { env: { FAKE_CARGO_MODE: "fail" } });
  assert.equal(r.status, 1);
  assert.equal(read(bin(home, CUR)), "FAKE-ENGINE-v2");
  assert.equal(read(bin(home, PREV)), "FAKE-ENGINE-v1");
});

test("restore_prev_engine_requires_reason_and_logs: 복구 명령은 이유가 필수이고 기록을 남기며 현재 엔진을 prev 로 되돌린다", () => {
  const home = freshHome();
  assert.equal(install(home, { env: { FAKE_CARGO_TAG: "good" } }).status, 0);
  assert.equal(install(home, { env: { FAKE_CARGO_TAG: "bad" } }).status, 0);
  // 이유 없음 / 빈 이유 → 사용법 오류 2, 아무것도 안 바뀐다.
  for (const extra of [["--restore-prev-engine"], ["--restore-prev-engine", "--reason", "   "]]) {
    const r = install(home, { extra });
    assert.equal(r.status, 2, extra.join(" ") + r.stdout + r.stderr);
    assert.equal(read(bin(home, CUR)), "FAKE-ENGINE-bad");
  }
  const calls = path.join(home, "cargo.log");
  const r = install(home, { extra: ["--restore-prev-engine", "--reason", "엔진 v2 가 깨짐: 시험"], env: { FAKE_CARGO_LOG: calls } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(read(bin(home, CUR)), "FAKE-ENGINE-good", "prev 가 현재가 된다");
  assert.equal(fs.existsSync(calls), false, "복구는 cargo 를 부르지 않고 플러그인 복사도 하지 않는다(엔진 복구만)");
  const log = read(path.join(home, ".dotskills", "state", "guard-recovery.log")).trim().split("\n");
  assert.equal(log.length, 1, "기록은 한 줄 추가");
  const rec = JSON.parse(log[0]);
  assert.equal(rec.action, "restore-prev-engine");
  assert.equal(rec.reason, "엔진 v2 가 깨짐: 시험");
  assert.match(rec.at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/);
  assert.equal(typeof rec.user, "string");
  // 두 번 복구해도 기록이 쌓이고(append), prev 가 없으면 1 과 이유.
  assert.equal(fs.readFileSync(bin(home, PREV), "utf8"), "FAKE-ENGINE-bad", "복구 뒤 prev 는 방금 내려놓은 엔진(되돌리기 가능)");
  const none = freshHome();
  assert.equal(install(none, { env: { FAKE_CARGO_TAG: "only" } }).status, 0);
  const r2 = install(none, { extra: ["--restore-prev-engine", "--reason", "x"] });
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /prev/);
  assert.ok(!fs.existsSync(path.join(none, ".dotskills", "state", "guard-recovery.log")), "실패한 복구는 기록하지 않는다");
});

// ── dsrel2a 추가: GPT A-08 P2-1(교체 중 현재·prev 공백, A-05 승계)·P2-2(복구 후 실행 권한 소실) ──
const NODE_BYTES = () => fs.readFileSync(process.execPath);
const runs = (file) => spawnSync(file, ["-p", "1+1"], { encoding: "utf8", windowsHide: true, timeout: 60000 });

test("replace_keeps_prev_ready_before_current_changes: 재설치 중 별도 독자가 보면 현재가 새것이 된 순간 prev 는 이미 직전 엔진이다(둘 다 없는 순간·prev 없는 순간 0)", async () => {
  const { spawn } = await import("node:child_process");
  const home = freshHome();
  assert.equal(install(home, { env: { FAKE_CARGO_TAG: "g0" } }).status, 0);
  assert.equal(install(home, { env: { FAKE_CARGO_TAG: "g1" } }).status, 0);
  const cur = bin(home, CUR), prev = bin(home, PREV);
  const stop = path.join(home, "reader.stop"), out = path.join(home, "reader.out");
  // 독자: 현재를 먼저, 그다음 prev 를 읽는다(GPT 50-A-12: 반대 순서는 정상 게시 순서에서도 늦게 읽은 현재 때문에 오판정한다). 현재가 g<i> 로 읽힌 시점에는 prev 가 이미 g<i-1> 이상이었으므로, 그 뒤에 읽은 prev 는 g<i-1> 이상이어야 한다(prev 는 현재보다 먼저 준비되고 앞으로만 간다).
  const code = `const fs=require("fs");const [cur,prev,stop,out]=process.argv.slice(1);let n=0,bothMissing=0,curMissing=0,prevMissing=0,late=0,bad=0;
const idx=s=>{const m=/^FAKE-ENGINE-g(\\d+)$/.exec(s);return m?+m[1]:-1;};
for(;;){let p=null,c=null;try{c=fs.readFileSync(cur,"utf8");}catch{}
try{p=fs.readFileSync(prev,"utf8");}catch{}
n++;if(p===null&&c===null)bothMissing++;if(c===null)curMissing++;if(p===null)prevMissing++;
if(c!==null&&idx(c)<0)bad++;if(p!==null&&idx(p)<0)bad++;
if(c!==null&&p!==null&&idx(p)<idx(c)-1)late++;
if(fs.existsSync(stop))break;}
fs.writeFileSync(out,JSON.stringify({n,bothMissing,curMissing,prevMissing,late,bad}));`;
  const reader = spawn(process.execPath, ["-e", code, cur, prev, stop, out], { stdio: "ignore" });
  const exited = new Promise(r => reader.on("exit", r));
  await new Promise(r => setTimeout(r, 300));
  try {
    for (let i = 2; i <= 4; i++) { const r = install(home, { env: { FAKE_CARGO_TAG: `g${i}` } }); assert.equal(r.status, 0, `재설치 ${i}: ${r.stdout}${r.stderr}`); }
  } finally {
    fs.writeFileSync(stop, "1");
    await exited;
  }
  const r = JSON.parse(fs.readFileSync(out, "utf8"));
  assert.ok(r.n > 100, `독자가 충분히 읽지 못했다: ${JSON.stringify(r)}`);
  assert.equal(r.bothMissing, 0, `현재·prev 가 모두 없던 순간: ${JSON.stringify(r)}`);
  assert.equal(r.curMissing, 0, `현재 경로가 사라진 순간: ${JSON.stringify(r)}`);
  assert.equal(r.prevMissing, 0, `prev 가 사라진 순간(이미 있던 prev 는 교체 중에도 계속 있어야 한다): ${JSON.stringify(r)}`);
  assert.equal(r.late, 0, `현재가 새것이 됐는데 prev 가 아직 직전 엔진이 아니었던 순간: ${JSON.stringify(r)}`);
  assert.equal(r.bad, 0, `옛것도 새것도 아닌 내용을 읽었다: ${JSON.stringify(r)}`);
  assert.equal(read(cur), "FAKE-ENGINE-g4");
  assert.equal(read(prev), "FAKE-ENGINE-g3");
});

test("failure_after_prev_prepared_restores_prev: prev 를 준비한 뒤 설치 후반(repo-path 자리가 폴더)에서 실패하면 현재도 prev 도 설치 전 바이트이고 임시 파일이 없다", () => {
  const home = freshHome();
  assert.equal(install(home, { env: { FAKE_CARGO_TAG: "v1" } }).status, 0);
  assert.equal(install(home, { env: { FAKE_CARGO_TAG: "v2" } }).status, 0);
  const repoPath = path.join(home, ".dotskills", "state", "repo-path");
  fs.rmSync(repoPath, { force: true });
  fs.mkdirSync(repoPath);
  const r = install(home, { env: { FAKE_CARGO_TAG: "v3" } });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(read(bin(home, CUR)), "FAKE-ENGINE-v2", "현재는 이전 그대로");
  assert.equal(read(bin(home, PREV)), "FAKE-ENGINE-v1", "prev 도 이전 그대로");
  assert.deepEqual(fs.readdirSync(path.dirname(bin(home, CUR))).sort(), [CUR, PREV].sort(), "bin 에 임시 파일이 남지 않는다");
});

test("restored_engine_is_executable_and_swap_is_reversible: 복구한 엔진은 실제로 실행되고(권한·바이트 보존), 한 번 더 복구하면 원래 엔진도 실행된다", () => {
  const home = freshHome();
  const dir = path.join(home, ".dotskills", "bin");
  fs.mkdirSync(dir, { recursive: true });
  const cur = bin(home, CUR), prev = bin(home, PREV);
  const base = NODE_BYTES();
  const curBytes = Buffer.concat([base, Buffer.from("\nCURRENT-MARK")]);
  const prevBytes = Buffer.concat([base, Buffer.from("\nPREV-MARK")]);
  fs.writeFileSync(cur, curBytes); fs.chmodSync(cur, 0o755);
  fs.writeFileSync(prev, prevBytes); fs.chmodSync(prev, 0o755);
  const a = install(home, { extra: ["--restore-prev-engine", "--reason", "실행 권한 시험 1"] });
  assert.equal(a.status, 0, a.stdout + a.stderr);
  assert.ok(fs.readFileSync(cur).equals(prevBytes), "현재 = 옛 prev 바이트");
  assert.ok(fs.readFileSync(prev).equals(curBytes), "prev = 옛 현재 바이트");
  const ran = runs(cur);
  assert.equal(ran.status, 0, `복구된 현재 엔진이 실행되지 않는다: ${ran.error || ran.stderr}`);
  assert.equal(ran.stdout.trim(), "2");
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(cur).mode & 0o777, 0o755, "복구된 현재 엔진 권한 0755 유지");
    assert.equal(fs.statSync(prev).mode & 0o777, 0o755, "내려간 prev 도 0755 유지");
  }
  const b = install(home, { extra: ["--restore-prev-engine", "--reason", "실행 권한 시험 2"] });
  assert.equal(b.status, 0, b.stdout + b.stderr);
  assert.ok(fs.readFileSync(cur).equals(curBytes), "두 번째 복구로 원래 엔진이 돌아온다");
  assert.equal(runs(cur).stdout.trim(), "2", "되돌린 엔진도 실행된다");
  assert.equal(runs(prev).stdout.trim(), "2", "prev 도 실행된다");
  assert.deepEqual(fs.readdirSync(dir).sort(), [CUR, PREV].sort(), "복구 뒤 bin 에 임시 파일이 없다");
  const lines = read(path.join(home, ".dotskills", "state", "guard-recovery.log")).trim().split("\n");
  assert.equal(lines.length, 2, "복구마다 한 줄씩 쌓인다");
});

test("install_keeps_exec_mode_on_prev_copy: (POSIX) 재설치가 만드는 prev 는 직전 엔진의 실행 권한을 그대로 가진다", { skip: process.platform === "win32" ? "Windows 에는 실행 비트가 없다 — 위 실행 시험이 대신한다" : false }, () => {
  const home = freshHome();
  assert.equal(install(home, { env: { FAKE_CARGO_TAG: "m1" } }).status, 0);
  fs.chmodSync(bin(home, CUR), 0o755);
  assert.equal(install(home, { env: { FAKE_CARGO_TAG: "m2" } }).status, 0);
  assert.equal(fs.statSync(bin(home, PREV)).mode & 0o777, 0o755, "prev 권한 0755");
  assert.equal(read(bin(home, PREV)), "FAKE-ENGINE-m1");
});
