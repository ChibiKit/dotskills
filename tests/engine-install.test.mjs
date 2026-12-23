// node --test tests/engine-install.test.mjs
// dsrel1 계약: `scripts/install.mjs` 가 Rust 엔진(`engine/`)을 빌드해 `<DOTSKILLS_HOME|~/.dotskills>/bin/dotskills[.exe]` 로 설치하고
// 저장소 위치를 `<…>/state/repo-path` 에 남긴다. 규약은 `.dualtrack/dsrel1/spec.md`. 이 파일은 구현자가 고칠 수 없다.
// 시험은 가짜 cargo(DOTSKILLS_CARGO=가짜 .js)를 쓰고 진짜 cargo 를 돌리지 않는다. 임시 HOME 만 쓰며 실제 홈은 건드리지 않는다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { hostlessEnv } from "../scripts/lib/hostless-env.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = process.env.DOTSKILLS_TEST_TMP || os.tmpdir();
const EXE = process.platform === "win32" ? "dotskills.exe" : "dotskills";
fs.mkdirSync(TMP, { recursive: true });
let n = 0;
const freshHome = (name = "h") => {
  const home = path.join(TMP, `rel1-${name}-${process.pid}-${++n}`);
  fs.rmSync(home, { recursive: true, force: true });
  for (const host of [".claude", ".codex"]) fs.mkdirSync(path.join(home, host), { recursive: true });
  return home;
};
const FAKE = path.join(ROOT, "tests", "fake-cargo.cjs");

function install(home, { extra = [], env = {} } = {}) {
  const e = { ...hostlessEnv(), USERPROFILE: home, HOME: home, DOTSKILLS_CODEX_BIN: path.join(home, "no-such-codex"), TEMP: TMP, TMP, DOTSKILLS_CARGO: FAKE, ...env };
  delete e.DOTSKILLS_HOME;
  delete e.CARGO_TARGET_DIR;
  Object.assign(e, env);
  return spawnSync(process.execPath, [path.join(ROOT, "scripts", "install.mjs"), ...extra], { env: e, encoding: "utf8", windowsHide: true, timeout: 600000 });
}
const dot = home => path.join(home, ".dotskills");
const calls = log => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)) : []);
const norm = p => path.resolve(p).replace(/\\/g, "/").toLowerCase();

test("fresh_home_builds_and_installs_engine: 정해진 인자로 빌드하고 bin·repo-path 를 남긴다", () => {
  const home = freshHome();
  const log = path.join(home, "cargo.log");
  const r = install(home, { env: { FAKE_CARGO_LOG: log, FAKE_CARGO_TAG: "A" } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const c = calls(log);
  assert.equal(c.length, 1, "cargo 는 정확히 한 번");
  assert.deepEqual(c[0].argv, ["build", "--release", "--locked", "--manifest-path", path.join(ROOT, "engine", "Cargo.toml")]);
  assert.equal(norm(c[0].target), norm(path.join(dot(home), "build", "engine")), "기본 빌드 폴더는 ~/.dotskills/build/engine");
  assert.equal(norm(c[0].cwd), norm(ROOT));
  assert.equal(fs.readFileSync(path.join(dot(home), "bin", EXE), "utf8"), "FAKE-ENGINE-A");
  assert.equal(norm(fs.readFileSync(path.join(dot(home), "state", "repo-path"), "utf8").trim()), norm(ROOT));
  assert.match(r.stdout, /엔진 설치/);
});

test("respects_cargo_target_dir_env: 사용자가 CARGO_TARGET_DIR 를 주면 그 폴더에서 빌드한다(C: 에 빌드물을 만들지 않는 길)", () => {
  const home = freshHome();
  const target = path.join(TMP, `rel1-target-${process.pid}-${++n}`);
  const log = path.join(home, "cargo.log");
  const r = install(home, { env: { FAKE_CARGO_LOG: log, CARGO_TARGET_DIR: target } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(norm(calls(log)[0].target), norm(target));
  assert.ok(fs.existsSync(path.join(target, "release", EXE)));
  assert.ok(!fs.existsSync(path.join(dot(home), "build")), "기본 빌드 폴더를 만들지 않는다");
  assert.ok(fs.existsSync(path.join(dot(home), "bin", EXE)));
});

test("reinstall_replaces_old_engine_without_leftovers: 두 번째 설치는 새 바이너리로 바꾸고 임시 파일을 남기지 않는다", () => {
  const home = freshHome();
  assert.equal(install(home, { env: { FAKE_CARGO_TAG: "old" } }).status, 0);
  const r = install(home, { env: { FAKE_CARGO_TAG: "new" } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.readFileSync(path.join(dot(home), "bin", EXE), "utf8"), "FAKE-ENGINE-new");
  assert.deepEqual(fs.readdirSync(path.join(dot(home), "bin")).filter(f => !/^dotskills\.prev(\.exe)?$/.test(f)), [EXE], "bin 에는 엔진 하나뿐(직전 엔진 dotskills.prev 는 dsrel2a 가 남기므로 허용)");
  const st = fs.readdirSync(path.join(dot(home), "state"));
  assert.ok(!st.some(f => /\.(tmp|new)/i.test(f)), `state 에 임시 파일: ${st}`);
});

test("cargo_failure_exit1_keeps_previous_engine: 빌드 실패는 1, 이전 엔진은 그대로, 마지막 줄을 보여 준다", () => {
  const home = freshHome();
  assert.equal(install(home, { env: { FAKE_CARGO_TAG: "keep" } }).status, 0);
  const r = install(home, { env: { FAKE_CARGO_MODE: "fail", FAKE_CARGO_TAG: "bad" } });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /엔진 빌드 실패\(종료 101\)/);
  assert.match(r.stderr, /could not compile dotskills/);
  assert.equal(fs.readFileSync(path.join(dot(home), "bin", EXE), "utf8"), "FAKE-ENGINE-keep");
  assert.deepEqual(fs.readdirSync(path.join(dot(home), "bin")), [EXE]);
});

test("cargo_missing_installs_js_plugins: cargo 를 실행할 수 없으면 안내하고 JS 플러그인만 설치한다(종료 0, bin 없음)", () => {
  const home = freshHome();
  const r = install(home, { env: { DOTSKILLS_CARGO: path.join(home, "no-such-cargo.js") } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /엔진 없이 설치합니다/);
  assert.ok(fs.existsSync(path.join(home, ".claude", "skills", "project-journal", "SKILL.md")));
  assert.ok(!fs.existsSync(path.join(dot(home), "bin", EXE)));
  assert.ok(!fs.existsSync(path.join(dot(home), "state", "repo-path")), "엔진이 없는데 repo-path 만 남기지 않는다");
});

test("no_artifact_exit1: cargo 가 0 으로 끝나도 산출물이 없으면 1", () => {
  const home = freshHome();
  const r = install(home, { env: { FAKE_CARGO_MODE: "nobin" } });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /엔진 빌드 실패: 산출물이 없다/);
  assert.ok(!fs.existsSync(path.join(dot(home), "bin", EXE)));
});

test("dry_run_does_not_build_or_write: --dry-run 은 cargo 도 bin 도 repo-path 도 만들지 않는다", () => {
  const home = freshHome();
  const log = path.join(home, "cargo.log");
  const r = install(home, { extra: ["--dry-run"], env: { FAKE_CARGO_LOG: log } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(calls(log), []);
  assert.ok(!fs.existsSync(path.join(dot(home), "bin")) && !fs.existsSync(path.join(dot(home), "state", "repo-path")));
  assert.match(r.stdout, /엔진 빌드\(건너뜀: --dry-run\)/);
});

test("RF5_hangul_and_space_home_works: 한글·공백이 든 홈 경로에서도 설치된다", () => {
  const home = freshHome("한글 홈");
  const r = install(home, { env: { FAKE_CARGO_TAG: "kr" } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.readFileSync(path.join(dot(home), "bin", EXE), "utf8"), "FAKE-ENGINE-kr");
  assert.equal(norm(fs.readFileSync(path.join(dot(home), "state", "repo-path"), "utf8").trim()), norm(ROOT));
});

test("repo_path_idempotent: 같은 입력으로 다시 설치해도 repo-path 바이트가 같다(한 줄 + LF)", () => {
  const home = freshHome();
  assert.equal(install(home).status, 0);
  const f = path.join(dot(home), "state", "repo-path");
  const a = fs.readFileSync(f);
  assert.equal(install(home).status, 0);
  assert.deepEqual(fs.readFileSync(f), a);
  assert.equal(a.toString("utf8").split("\n").length, 2, "한 줄 + 끝 줄바꿈");
  assert.ok(a.toString("utf8").endsWith("\n"));
});

test("plugins_still_installed_when_engine_fails: 엔진 빌드가 실패해도 플러그인 복사는 끝나 있고 종료만 1", () => {
  const home = freshHome();
  const r = install(home, { env: { FAKE_CARGO_MODE: "fail" } });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.ok(fs.existsSync(path.join(home, ".claude", "skills", "project-journal", "SKILL.md")), "플러그인 설치는 되돌리지 않는다");
});

test("noisy_cargo_stderr_is_not_a_failure: cargo 가 stderr 로 3MB 를 써도 종료 0 이면 성공으로 설치한다(출력 버퍼 때문에 실패 처리하지 않는다)", () => {
  const home = freshHome();
  const r = install(home, { env: { FAKE_CARGO_MODE: "noisy", FAKE_CARGO_TAG: "noisy" } });
  assert.equal(r.status, 0, r.stdout.slice(0, 500) + r.stderr.slice(0, 500));
  assert.equal(fs.readFileSync(path.join(dot(home), "bin", EXE), "utf8"), "FAKE-ENGINE-noisy");
});

test("stale_artifact_from_previous_build_is_not_reused: 이전 빌드의 산출물이 빌드 폴더에 남아 있어도, 이번 cargo 가 산출물 없이 0 으로 끝나면 실패다(옛 바이너리를 새것으로 설치하지 않는다)", () => {
  const home = freshHome();
  assert.equal(install(home, { env: { FAKE_CARGO_TAG: "first" } }).status, 0);
  assert.ok(fs.existsSync(path.join(dot(home), "build", "engine", "release", EXE)), "준비: 이전 산출물이 빌드 폴더에 있다");
  fs.writeFileSync(path.join(dot(home), "bin", EXE), "FAKE-ENGINE-installed");
  const r = install(home, { env: { FAKE_CARGO_MODE: "nobin" } });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /엔진 빌드 실패: 산출물이 없다/);
  assert.equal(fs.readFileSync(path.join(dot(home), "bin", EXE), "utf8"), "FAKE-ENGINE-installed", "설치된 엔진은 그대로");
});

test("relative_dotskills_home_is_resolved_once: DOTSKILLS_HOME 이 상대 경로여도 설치 위치·빌드 폴더가 실행한 폴더(cwd) 기준 한 곳으로 정해진다(저장소 루트 아래에 새지 않는다)", () => {
  const work = freshHome("cwd");
  const log = path.join(work, "cargo.log");
  const e = { ...hostlessEnv(), USERPROFILE: work, HOME: work, DOTSKILLS_CODEX_BIN: path.join(work, "no-such-codex"), TEMP: TMP, TMP, DOTSKILLS_CARGO: FAKE, FAKE_CARGO_LOG: log, DOTSKILLS_HOME: "rel-home" };
  delete e.CARGO_TARGET_DIR;
  const r = spawnSync(process.execPath, [path.join(ROOT, "scripts", "install.mjs")], { env: e, cwd: work, encoding: "utf8", windowsHide: true, timeout: 600000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(fs.existsSync(path.join(work, "rel-home", "bin", EXE)), "cwd 기준 rel-home/bin 에 설치");
  assert.ok(fs.existsSync(path.join(work, "rel-home", "state", "repo-path")));
  assert.equal(norm(calls(log)[0].target), norm(path.join(work, "rel-home", "build", "engine")), "빌드 폴더도 절대 경로로 풀려 cwd 기준");
  assert.ok(!fs.existsSync(path.join(ROOT, "rel-home")), "저장소 루트 아래에 새 폴더가 생겼다");
});

test("cargo_build_target_env_is_not_inherited: 부모의 CARGO_BUILD_TARGET 는 자식 cargo 에 넘기지 않는다(산출물 경로가 달라지지 않게)", () => {
  const home = freshHome();
  const tlog = path.join(home, "target-env.log");
  const r = install(home, { env: { CARGO_BUILD_TARGET: "x86_64-pc-windows-msvc", FAKE_CARGO_TARGET_ENV_LOG: tlog } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(calls(tlog).map(c => c.buildTarget), [null]);
});

test("build_target_config_artifact_in_triple_dir: .cargo/config.toml 의 build.target 처럼 산출물이 <target>/<triple>/release/ 에만 생겨도 찾아 설치한다", () => {
  const home = freshHome();
  const r = install(home, { env: { FAKE_CARGO_TRIPLE: "x86_64-test", FAKE_CARGO_TAG: "triple" } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.readFileSync(path.join(dot(home), "bin", EXE), "utf8"), "FAKE-ENGINE-triple");
});

test("stale_triple_artifact_is_not_reused: 이전 빌드가 <target>/<triple>/release/ 에 남긴 산출물도 이번 cargo 가 산출물 없이 0 으로 끝나면 쓰지 않는다(이전 엔진 그대로, 종료 1)", () => {
  const home = freshHome();
  assert.equal(install(home, { env: { FAKE_CARGO_TRIPLE: "x86_64-test", FAKE_CARGO_TAG: "first" } }).status, 0);
  const before = fs.readFileSync(path.join(dot(home), "bin", EXE), "utf8");
  const r = install(home, { env: { FAKE_CARGO_MODE: "nobin" } });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(fs.readFileSync(path.join(dot(home), "bin", EXE), "utf8"), before);
});

test("plain_release_wins_over_triple_dir: <target>/release/ 와 <target>/<triple>/release/ 에 모두 있으면 이번 빌드가 만든 쪽이 아니라 항상 <target>/release/ 를 쓰되, 빌드 전에 두 곳 모두 지워 옛것이 섞이지 않는다", () => {
  const home = freshHome();
  assert.equal(install(home, { env: { FAKE_CARGO_TRIPLE: "x86_64-test", FAKE_CARGO_TAG: "old-triple" } }).status, 0);
  const r = install(home, { env: { FAKE_CARGO_TAG: "plain" } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.readFileSync(path.join(dot(home), "bin", EXE), "utf8"), "FAKE-ENGINE-plain");
});

test("repo_path_unwritable_keeps_previous_engine_and_repo_path: repo-path 쓰기 단계가 실패하면(repo-path 자리에 폴더) 이미 설치된 엔진 바이너리는 이전 바이트 그대로이고 임시 파일이 남지 않는다", () => {
  const home = freshHome();
  assert.equal(install(home, { env: { FAKE_CARGO_TAG: "first" } }).status, 0);
  const repoPath = path.join(dot(home), "state", "repo-path");
  fs.rmSync(repoPath, { force: true });
  fs.mkdirSync(repoPath);
  const r = install(home, { env: { FAKE_CARGO_TAG: "second" } });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(fs.readFileSync(path.join(dot(home), "bin", EXE), "utf8"), "FAKE-ENGINE-first", "엔진은 이전 것 그대로");
  assert.ok(fs.statSync(repoPath).isDirectory(), "repo-path 자리는 손대지 않는다");
  for (const d of ["bin", "state"]) assert.deepEqual(fs.readdirSync(path.join(dot(home), d)).filter(f => /\.new-/.test(f)), [], d + " 에 임시 파일 없음");
});

test("state_dir_blocked_keeps_previous_engine: state 자리가 파일이라 만들 수 없으면 엔진 바이너리는 이전 바이트 그대로, 종료 1", () => {
  const home = freshHome();
  assert.equal(install(home, { env: { FAKE_CARGO_TAG: "first" } }).status, 0);
  fs.rmSync(path.join(dot(home), "state"), { recursive: true, force: true });
  fs.writeFileSync(path.join(dot(home), "state"), "not a dir");
  const r = install(home, { env: { FAKE_CARGO_TAG: "second" } });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(fs.readFileSync(path.join(dot(home), "bin", EXE), "utf8"), "FAKE-ENGINE-first");
  assert.equal(fs.readFileSync(path.join(dot(home), "state"), "utf8"), "not a dir");
  assert.deepEqual(fs.readdirSync(path.join(dot(home), "bin")).filter(f => /\.new-/.test(f)), []);
});

test("bin_dir_blocked_keeps_previous_repo_path: bin 폴더를 만들 수 없으면(bin 자리가 파일) repo-path 는 이전 바이트 그대로, 종료 1", () => {
  const home = freshHome();
  assert.equal(install(home, { env: { FAKE_CARGO_TAG: "first" } }).status, 0);
  const repoPath = path.join(dot(home), "state", "repo-path");
  fs.writeFileSync(repoPath, "E:/previous/checkout\n");
  fs.rmSync(path.join(dot(home), "bin"), { recursive: true, force: true });
  fs.writeFileSync(path.join(dot(home), "bin"), "not a dir");
  const r = install(home, { env: { FAKE_CARGO_TAG: "second" } });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(fs.readFileSync(repoPath, "utf8"), "E:/previous/checkout\n");
  assert.deepEqual(fs.readdirSync(path.join(dot(home), "state")).filter(f => /\.new-/.test(f)), []);
});

test("replace_never_leaves_engine_path_missing: 재설치 중 별도 독자가 bin 의 엔진을 계속 열어 봐도 한 번도 ENOENT 가 나지 않는다(옛것 또는 새것만 본다, A-05)", async () => {
  const { spawn } = await import("node:child_process");
  const home = freshHome();
  assert.equal(install(home, { env: { FAKE_CARGO_TAG: "old" } }).status, 0);
  const bin = path.join(dot(home), "bin", EXE);
  const stop = path.join(home, "reader.stop");
  const out = path.join(home, "reader.out");
  const code = `const fs=require("fs");let miss=0,n=0,bad=0;const bin=process.argv[1],stop=process.argv[2],out=process.argv[3];
for(;;){try{const s=fs.readFileSync(bin,"utf8");n++;if(!/^FAKE-ENGINE-(old|new\\d+)$/.test(s))bad++;}catch(e){if(e.code==="ENOENT")miss++;}
if(fs.existsSync(stop))break;}fs.writeFileSync(out,JSON.stringify({miss,n,bad}));`;
  const reader = spawn(process.execPath, ["-e", code, bin, stop, out], { stdio: "ignore" });
  const exited = new Promise(r => reader.on("exit", r));
  await new Promise(r => setTimeout(r, 300));
  try {
    for (let i = 1; i <= 3; i++) { const r = install(home, { env: { FAKE_CARGO_TAG: `new${i}` } }); assert.equal(r.status, 0, `재설치 ${i}: ${r.stdout}${r.stderr}`); }
  } finally {
    fs.writeFileSync(stop, "1");
    await exited;
  }
  const r = JSON.parse(fs.readFileSync(out, "utf8"));
  assert.ok(r.n > 100, `독자가 충분히 읽지 못했다: ${JSON.stringify(r)}`);
  assert.equal(r.miss, 0, `교체 중 엔진 경로가 사라진 순간이 있었다: ${JSON.stringify(r)}`);
  assert.equal(r.bad, 0, `옛것도 새것도 아닌 내용을 읽었다: ${JSON.stringify(r)}`);
});
