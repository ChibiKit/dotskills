// dsrel1b 계약(Claude 검수 결함): 설치가 중간에 실패해 이전 엔진을 되돌리려는 rename 이 재시도 상한 내내 거부되면,
// 이전 엔진 바이트가 든 `.old-*` 백업을 지우지 않고 그 경로를 오류 출력에 알려야 한다(수동 복구 길). 이 파일은 구현자가 고칠 수 없다.
// 같은 프로세스에서 `fs.renameSync` 를 바꿔치기해 결정적으로 만든다(진짜 cargo 없음, 가짜 cargo).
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
const EXE = process.platform === "win32" ? "dotskills.exe" : "dotskills";
fs.mkdirSync(TMP, { recursive: true });

test("restore_failure_keeps_backup_and_reports_its_path: 복원 rename 이 계속 거부돼도 .old-* 백업은 남고 오류에 그 경로가 나온다", async () => {
  const home = path.join(TMP, `rel1r-${process.pid}`);
  fs.rmSync(home, { recursive: true, force: true });
  for (const host of [".claude", ".codex"]) fs.mkdirSync(path.join(home, host), { recursive: true });
  const dotHome = path.join(home, ".dotskills");
  // 이전 엔진을 실제 설치 경로로 먼저 깐다(별도 프로세스).
  const e = { ...hostlessEnv(), ...fakeEngineEnv(), USERPROFILE: home, HOME: home, DOTSKILLS_CODEX_BIN: path.join(home, "no-such-codex"), TEMP: TMP, TMP, FAKE_CARGO_TAG: "keep" };
  delete e.DOTSKILLS_HOME; delete e.CARGO_TARGET_DIR;
  const r0 = spawnSync(process.execPath, [path.join(ROOT, "scripts", "install.mjs")], { env: e, encoding: "utf8", windowsHide: true, timeout: 600000 });
  assert.equal(r0.status, 0, r0.stdout + r0.stderr);
  const bin = path.join(dotHome, "bin", EXE);
  assert.equal(fs.readFileSync(bin, "utf8"), "FAKE-ENGINE-keep");

  const { installEngine } = await import(pathToFileURL(path.join(ROOT, "scripts", "lib", "engine.mjs")).href);
  const realRename = fs.renameSync;
  const realErr = console.error;
  const realLog = console.log;
  const errs = [];
  // repo-path 게시(.new-* → repo-path)는 재시도 대상이 아닌 EIO 로 실패시켜 롤백을 일으키고,
  // 롤백의 복원(.old-* → 최종 경로)은 EPERM 으로 계속 거부한다.
  fs.renameSync = (from, to) => {
    const f = String(from);
    if (f.includes(".old-")) { const err = new Error("EPERM: operation not permitted, rename"); err.code = "EPERM"; throw err; }
    if (f.includes(".new-") && String(to).endsWith("repo-path")) { const err = new Error("EIO: i/o error, rename"); err.code = "EIO"; throw err; }
    return realRename(from, to);
  };
  console.error = (...a) => { errs.push(a.join(" ")); };
  console.log = () => {};
  let ok;
  try {
    ok = installEngine({ verifyVersion: verifyFakeEngine, root: ROOT, home: dotHome, env: { ...hostlessEnv(), ...fakeEngineEnv(), FAKE_CARGO_TAG: "bad" }, dry: false });
  } finally {
    fs.renameSync = realRename; console.error = realErr; console.log = realLog;
  }
  assert.equal(ok, false);
  const backups = fs.readdirSync(path.join(dotHome, "bin")).filter(f => f.includes(".old-"));
  assert.equal(backups.length, 1, `백업이 남아야 한다: ${fs.readdirSync(path.join(dotHome, "bin"))}`);
  assert.equal(fs.readFileSync(path.join(dotHome, "bin", backups[0]), "utf8"), "FAKE-ENGINE-keep", "백업은 이전 엔진 바이트");
  const all = errs.join("\n");
  assert.ok(all.includes("엔진 복원 실패"), all);
  assert.ok(all.includes(backups[0]), `오류 출력에 백업 경로(${backups[0]})가 있어야 한다: ${all}`);
  assert.deepEqual(fs.readdirSync(path.join(dotHome, "bin")).filter(f => f.includes(".new-")), [], "새 파일 임시 잔재는 지운다");
});
