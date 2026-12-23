// node --test tests/dsinst1-tier-engine.test.mjs
// dsinst1 계약: `node scripts/install.mjs` 가 엔진을 ~/.dotskills/bin 에 놓은 뒤, 훅이 부르는 ~/.dotskills-tier/bin 의 엔진도 같은 판으로 갱신한다.
// 시험은 임시 홈(USERPROFILE·HOME)과 가짜 cargo 만 쓴다. 실제 ~/.dotskills*·실제 cargo 는 건드리지 않는다. 이 파일은 구현자가 고칠 수 없다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { hostlessEnv } from "../scripts/lib/hostless-env.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = process.env.DOTSKILLS_TEST_TMP || process.env.ACCEPT_TMP || os.tmpdir();
const WIN = process.platform === "win32";
const EXE = WIN ? "dotskills.exe" : "dotskills";
const PREV = WIN ? "dotskills.prev.exe" : "dotskills.prev";
const FAKE = path.join(ROOT, "tests", "fake-cargo.cjs");
fs.mkdirSync(TMP, { recursive: true });
let n = 0;
const freshHome = () => {
  const home = path.join(TMP, `dsinst1-${process.pid}-${++n}`);
  fs.rmSync(home, { recursive: true, force: true });
  for (const host of [".claude", ".codex"]) fs.mkdirSync(path.join(home, host), { recursive: true });
  return home;
};
function install(home, { tag = "A", extra = [], env = {} } = {}) {
  const e = { ...hostlessEnv(), USERPROFILE: home, HOME: home, DOTSKILLS_CODEX_BIN: path.join(home, "no-such-codex"), TEMP: TMP, TMP, DOTSKILLS_CARGO: FAKE, FAKE_CARGO_TAG: tag, ...env };
  delete e.DOTSKILLS_HOME;
  delete e.CARGO_TARGET_DIR;
  Object.assign(e, env);
  return spawnSync(process.execPath, [path.join(ROOT, "scripts", "install.mjs"), ...extra], { env: e, encoding: "utf8", windowsHide: true, timeout: 600000 });
}
const main = home => path.join(home, ".dotskills", "bin");
const tier = home => path.join(home, ".dotskills-tier", "bin");
const put = (dir, name, text) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name), text); };
const read = (dir, name) => fs.readFileSync(path.join(dir, name), "utf8");
const sha = text => crypto.createHash("sha256").update(text).digest("hex");

test("d01_tier_engine_updated_with_prev_and_verified: 훅 엔진이 새 판으로 바뀌고 옛 판은 prev 로 남고 일치 확인 줄이 나온다", () => {
  const home = freshHome();
  put(tier(home), EXE, "OLD-TIER");
  const r = install(home, { tag: "A" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(read(main(home), EXE), "FAKE-ENGINE-A");
  assert.equal(read(tier(home), EXE), "FAKE-ENGINE-A");
  assert.equal(read(tier(home), PREV), "OLD-TIER");
  assert.match(r.stdout, /훅 엔진 갱신: /);
  assert.ok(r.stdout.includes(`엔진 판 일치: sha256 ${sha("FAKE-ENGINE-A")}`), r.stdout);
});

test("d02_prev_keeps_one_generation: 두 번 설치하면 훅 엔진 prev 는 바로 앞 판 하나뿐", () => {
  const home = freshHome();
  put(tier(home), EXE, "OLD-TIER");
  assert.equal(install(home, { tag: "A" }).status, 0);
  const r = install(home, { tag: "B" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(read(tier(home), EXE), "FAKE-ENGINE-B");
  assert.equal(read(tier(home), PREV), "FAKE-ENGINE-A");
  assert.deepEqual(fs.readdirSync(tier(home)).sort(), [PREV, EXE].sort(), "임시 파일을 남기지 않는다");
});

test("d03_no_tier_home_skips_without_creating: 훅 엔진 자리가 없으면 만들지 않고 건너뛴 사실 한 줄, 종료 0", () => {
  const home = freshHome();
  const r = install(home, { tag: "A" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(!fs.existsSync(path.join(home, ".dotskills-tier")), "~/.dotskills-tier 를 만들지 않는다");
  assert.equal(read(main(home), EXE), "FAKE-ENGINE-A");
  const lines = r.stdout.split(/\r?\n/).filter(l => l.includes("훅 엔진 자리 없음 — 건너뜀"));
  assert.equal(lines.length, 1, r.stdout);
});

test("d04_tier_home_without_engine_file_also_skips: ~/.dotskills-tier 는 있어도 bin 의 엔진 파일이 없으면 만들지 않고 건너뜀", () => {
  const home = freshHome();
  put(path.join(home, ".dotskills-tier", "config"), "x.txt", "keep");
  const r = install(home, { tag: "A" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(!fs.existsSync(path.join(tier(home), EXE)), "엔진 파일을 만들지 않는다");
  assert.ok(!fs.existsSync(path.join(tier(home), PREV)));
  assert.match(r.stdout, /훅 엔진 자리 없음 — 건너뜀/);
  assert.equal(read(path.join(home, ".dotskills-tier", "config"), "x.txt"), "keep");
});

test("d05_running_tier_engine_is_replaced: 실행 중인 엔진을 비켜 새 판을 설치하고 직전 판을 남긴다", { skip: !WIN && "Windows 실행 파일 잠김 전용" }, async () => {
  const home = freshHome();
  fs.mkdirSync(tier(home), { recursive: true });
  const current = path.join(tier(home), EXE);
  fs.copyFileSync(process.execPath, current);
  const original = crypto.createHash("sha256").update(fs.readFileSync(current)).digest("hex");
  const child = spawn(current, ["-e", 'process.stdin.resume(); process.stdout.write("ready");'], { windowsHide: true });
  const closed = once(child, "close");
  try {
    const ready = await Promise.race([once(child.stdout, "data").then(([data]) => data.toString()), closed.then(() => "")]);
    assert.equal(ready, "ready", "시험용 엔진이 실행 중이다");
    const r = install(home, { tag: "L" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(child.exitCode, null, "설치 중 실행하던 프로세스는 유지된다");
    assert.equal(read(tier(home), EXE), "FAKE-ENGINE-L");
    assert.equal(crypto.createHash("sha256").update(fs.readFileSync(path.join(tier(home), PREV))).digest("hex"), original);
    assert.equal(read(main(home), EXE), "FAKE-ENGINE-L");
    assert.match(r.stdout, /엔진 판 일치/);
  } finally {
    child.stdin.end();
    await closed;
  }
});

test("d06_tier_engine_path_not_a_file_is_refused: 엔진 자리가 폴더면 덮지 않고 종료 1, tier-engine-not-file", () => {
  const home = freshHome();
  fs.mkdirSync(path.join(tier(home), EXE), { recursive: true });
  const r = install(home, { tag: "A" });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /tier-engine-not-file/);
  assert.ok(fs.statSync(path.join(tier(home), EXE)).isDirectory());
  assert.equal(read(main(home), EXE), "FAKE-ENGINE-A");
});

test("d07_dry_run_and_build_failure_leave_tier_untouched: --dry-run 과 빌드 실패는 훅 엔진을 건드리지 않는다", () => {
  const home = freshHome();
  put(tier(home), EXE, "OLD-TIER");
  assert.equal(install(home, { extra: ["--dry-run"] }).status, 0);
  assert.equal(read(tier(home), EXE), "OLD-TIER");
  const r = install(home, { env: { FAKE_CARGO_MODE: "fail" } });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(read(tier(home), EXE), "OLD-TIER");
  assert.ok(!fs.existsSync(path.join(tier(home), PREV)));
});
