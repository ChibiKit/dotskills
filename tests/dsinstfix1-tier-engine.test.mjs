// node --test tests/dsinstfix1-tier-engine.test.mjs
// dsinstfix1 계약(사후 검수 20 의 dsinst1 HOLD, P2 두 건): scripts/lib/engine.mjs 의 훅 엔진(~/.dotskills-tier/bin) 갱신 고침.
//  ① 설치 위치(DOTSKILLS_HOME)가 훅 엔진 위치와 같은 실제 파일이면 이전 엔진을 잃는다 → 같은 파일 대상 중복 회전을 생략한다.
//  ② 현재 엔진 교체와 prev 복원이 둘 다 실패하면 prev 를 담은 .old-* 백업까지 지운다 → 복원이 실패한 백업은 보존하고 경로를 알린다.
// 시험은 임시 홈(USERPROFILE·HOME)과 가짜 cargo 만 쓴다. 실제 ~/.dotskills*·C: 는 건드리지 않는다. 이 파일은 구현자가 고칠 수 없다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { hostlessEnv } from "../scripts/lib/hostless-env.mjs";
import { fakeEngineEnv, verifyFakeEngine } from "./support/fake-engine.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = process.env.DOTSKILLS_TEST_TMP || os.tmpdir();
const WIN = process.platform === "win32";
const EXE = WIN ? "dotskills.exe" : "dotskills";
const PREV = WIN ? "dotskills.prev.exe" : "dotskills.prev";
fs.mkdirSync(TMP, { recursive: true });
let n = 0;
const freshHome = () => {
  const home = path.join(TMP, `dsinstfix1-${process.pid}-${++n}`);
  fs.rmSync(home, { recursive: true, force: true });
  for (const host of [".claude", ".codex"]) fs.mkdirSync(path.join(home, host), { recursive: true });
  return home;
};
const tierBin = home => path.join(home, ".dotskills-tier", "bin");
const put = (dir, name, text) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name), text); };
const read = (dir, name) => fs.readFileSync(path.join(dir, name), "utf8");
// 실제 설치 스크립트를 임시 홈에서 돌린다. dotskillsHome 이 있으면 DOTSKILLS_HOME 으로 넘긴다.
function install(home, tag, dotskillsHome) {
  const e = { ...hostlessEnv(), ...fakeEngineEnv(), USERPROFILE: home, HOME: home, DOTSKILLS_CODEX_BIN: path.join(home, "no-such-codex"), TEMP: TMP, TMP, FAKE_CARGO_TAG: tag };
  delete e.DOTSKILLS_HOME;
  delete e.CARGO_TARGET_DIR;
  if (dotskillsHome) e.DOTSKILLS_HOME = dotskillsHome;
  return spawnSync(process.execPath, [path.join(ROOT, "scripts", "install.mjs")], { env: e, encoding: "utf8", windowsHide: true, timeout: 600000 });
}
// 같은 프로세스에서 installEngine 을 부르며 fs.renameSync 를 바꿔치기해 결정적으로 실패시킨다(검수자 재현의 EBUSY 주입).
// 가짜 홈은 USERPROFILE·HOME 으로 가리키고, os.homedir() 가 그 홈을 돌려주는지 먼저 단언한다(준비 검산).
async function installInProcess(home, inject) {
  const saved = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  process.env.USERPROFILE = home;
  process.env.HOME = home;
  assert.equal(path.resolve(os.homedir()), path.resolve(home), "준비: os.homedir() 가 가짜 홈이어야 한다");
  const { installEngine } = await import(pathToFileURL(path.join(ROOT, "scripts", "lib", "engine.mjs")).href);
  const realRename = fs.renameSync, realErr = console.error, realLog = console.log;
  const errs = [];
  const fired = { replace: 0, backup: 0 };
  const busy = () => { const err = new Error("EBUSY: resource busy or locked, rename"); err.code = "EBUSY"; return err; };
  const tierExe = path.join(tierBin(home), EXE);
  fs.renameSync = (from, to) => {
    const f = String(from), t = String(to);
    if (path.resolve(t) === path.resolve(tierExe) && f.includes(".new-") && inject.replace) { fired.replace++; throw busy(); }
    if (f.includes(".old-") && t.includes(".dotskills-tier") && inject.backup) { fired.backup++; throw busy(); }
    return realRename(from, to);
  };
  console.error = (...a) => { errs.push(a.join(" ")); };
  console.log = () => {};
  const env = { ...hostlessEnv(), ...fakeEngineEnv(), FAKE_CARGO_TAG: "NEW" };
  delete env.CARGO_TARGET_DIR;
  delete env.DOTSKILLS_HOME;
  let ok;
  try {
    ok = installEngine({ verifyVersion: verifyFakeEngine, root: ROOT, home: path.join(home, ".dotskills"), env, dry: false });
  } finally {
    fs.renameSync = realRename; console.error = realErr; console.log = realLog;
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
  return { ok, errs: errs.join("\n"), fired };
}
const leftovers = dir => fs.readdirSync(dir).filter(f => f.includes(".new-") || f.includes(".old-"));

test("f01_same_home_install_keeps_previous_engine: DOTSKILLS_HOME 이 훅 엔진 위치와 같으면 두 번 설치해도 prev 는 바로 앞 판이다", () => {
  const home = freshHome();
  const same = path.join(home, ".dotskills-tier");
  const a = install(home, "A", same);
  assert.equal(a.status, 0, a.stdout + a.stderr);
  assert.equal(read(tierBin(home), EXE), "FAKE-ENGINE-A");
  assert.ok(!fs.existsSync(path.join(tierBin(home), PREV)), "첫 설치에는 이전 엔진이 없으므로 prev 도 만들지 않는다(주 설치가 이미 그렇게 한다)");
  const b = install(home, "B", same);
  assert.equal(b.status, 0, b.stdout + b.stderr);
  assert.equal(read(tierBin(home), EXE), "FAKE-ENGINE-B");
  assert.equal(read(tierBin(home), PREV), "FAKE-ENGINE-A", "prev 는 새 엔진이 아니라 바로 앞 판이어야 한다");
  assert.deepEqual(fs.readdirSync(tierBin(home)).sort(), [PREV, EXE].sort(), "임시 파일을 남기지 않는다");
  assert.equal(b.stdout.split(/\r?\n/).filter(l => l.includes("같은 위치 — 중복 갱신 건너뜀")).length, 1, b.stdout);
  assert.ok(!b.stdout.includes("엔진 판 일치"), "자기 자신과 비교한 일치를 검증이라 말하지 않는다");
});

test("f02_same_real_file_via_link_is_detected: 다른 경로 글자(링크)로 가리킨 같은 실제 파일도 중복 회전하지 않는다", () => {
  const home = freshHome();
  const real = path.join(home, ".dotskills-tier");
  fs.mkdirSync(real, { recursive: true });
  const alias = path.join(TMP, `dsinstfix1-alias-${process.pid}-${n}`);
  const drop = () => { try { fs.unlinkSync(alias); } catch { try { fs.rmdirSync(alias); } catch {} } };
  drop();
  fs.symlinkSync(real, alias, "junction");
  try {
    assert.notEqual(path.resolve(alias), path.resolve(real), "준비: 경로 글자가 달라야 한다");
    assert.equal(fs.realpathSync(alias), fs.realpathSync(real), "준비: 같은 실제 폴더여야 한다");
    const a = install(home, "A", alias);
    assert.equal(a.status, 0, a.stdout + a.stderr);
    const b = install(home, "B", alias);
    assert.equal(b.status, 0, b.stdout + b.stderr);
    assert.equal(read(tierBin(home), EXE), "FAKE-ENGINE-B");
    assert.equal(read(tierBin(home), PREV), "FAKE-ENGINE-A", "경로 글자가 달라도 prev 는 바로 앞 판이어야 한다");
    assert.deepEqual(fs.readdirSync(tierBin(home)).sort(), [PREV, EXE].sort());
  } finally {
    drop();
  }
  assert.ok(fs.existsSync(path.join(tierBin(home), EXE)), "링크를 지워도 실제 엔진은 남는다");
});

test("f03_failed_prev_restore_keeps_backup_and_reports_path: 현재 엔진 교체와 prev 복원이 모두 EBUSY 면 prev 를 담은 .old-* 백업을 남기고 경로를 알린다", async () => {
  const home = freshHome();
  put(tierBin(home), EXE, "OLD-TIER");
  put(tierBin(home), PREV, "OLD-PREV");
  const r = await installInProcess(home, { replace: true, backup: true });
  assert.ok(r.fired.replace >= 1 && r.fired.backup >= 1, `준비: 두 주입이 모두 실행돼야 한다 ${JSON.stringify(r.fired)}`);
  assert.equal(r.ok, false);
  assert.equal(read(tierBin(home), EXE), "OLD-TIER", "교체가 실패했으니 현재 엔진은 그대로");
  const backups = fs.readdirSync(tierBin(home)).filter(f => f.includes(".old-"));
  assert.equal(backups.length, 1, `기존 prev 를 담은 백업이 남아야 한다: ${fs.readdirSync(tierBin(home))}`);
  assert.equal(read(tierBin(home), backups[0]), "OLD-PREV", "백업은 기존 prev 바이트");
  assert.ok(r.errs.includes("엔진 복원 실패"), r.errs);
  assert.ok(r.errs.includes(path.join(tierBin(home), backups[0])), `오류 출력에 백업 전체 경로가 있어야 한다: ${r.errs}`);
  assert.ok(r.errs.includes("tier-engine-locked"), "잠김 안내는 그대로");
  assert.deepEqual(fs.readdirSync(tierBin(home)).filter(f => f.includes(".new-")), [], "새 파일 임시 잔재는 지운다");
});

test("f04_successful_prev_restore_removes_backup: 교체가 실패해도 prev 복원이 되면 prev 는 원래 바이트로 돌아오고 백업은 지운다", async () => {
  const home = freshHome();
  put(tierBin(home), EXE, "OLD-TIER");
  put(tierBin(home), PREV, "OLD-PREV");
  const r = await installInProcess(home, { replace: true, backup: false });
  assert.ok(r.fired.replace >= 1, "준비: 교체 주입이 실행돼야 한다");
  assert.equal(r.ok, false);
  assert.equal(read(tierBin(home), EXE), "OLD-TIER");
  assert.equal(read(tierBin(home), PREV), "OLD-PREV", "복원된 prev");
  assert.deepEqual(leftovers(tierBin(home)), [], "복원이 되면 백업·임시 파일을 남기지 않는다");
  assert.ok(!r.errs.includes("엔진 복원 실패"), r.errs);
});

test("f05_failed_replace_without_prev_leaves_no_prev: prev 가 없던 자리에서 교체가 실패하면 prev 를 만들지 않고 잔재가 없다", async () => {
  const home = freshHome();
  put(tierBin(home), EXE, "OLD-TIER");
  const r = await installInProcess(home, { replace: true, backup: true });
  assert.ok(r.fired.replace >= 1, "준비: 교체 주입이 실행돼야 한다");
  assert.equal(r.ok, false);
  assert.equal(read(tierBin(home), EXE), "OLD-TIER");
  assert.ok(!fs.existsSync(path.join(tierBin(home), PREV)), "없던 prev 는 되돌린 뒤에도 없다");
  assert.deepEqual(leftovers(tierBin(home)), []);
  assert.ok(r.errs.includes("tier-engine-locked"), r.errs);
});
