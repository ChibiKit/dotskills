// dsfix2 계약(검수 92d): 같은 버전인데 로컬 수정본이 보존된 목적지는 설치 미완료다.
// 지금(9c4fab6)은 설치 뒤 판정이 plugin.json 버전 차이만 보고 target.preserved 는 보지 않아, 원본·설치본 버전이 같고
// 로컬 py-guard.mjs 만 더 새것으로 고쳐 두면 원본과 다른 코드가 남은 채 종료 0·빈 stderr 로 성공한다.
// 확정한 보고 형식(stderr, 종료 코드 1):
//   설치 미완료: 로컬 수정본을 보존한 목적지가 있어 원본과 다릅니다(N곳). 원본으로 되돌리려면 --force 로 다시 설치하십시오:
//     <목적지 경로>: 로컬 수정본 보존 (<저장소 안 원본 경로>)
// 버전이 다른 보존 목적지는 기존 "설치본 버전이 원본과 다릅니다" 보고 그대로다(install-sync.test.mjs 가 고정).
// 가짜 HOME마다 빌드 산출물도 따로 둔다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { hostlessEnv } from "../scripts/lib/hostless-env.mjs";
import { fakeEngineEnv } from "./support/fake-engine.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = process.env.DOTSKILLS_TEST_TMP || process.env.ACCEPT_TMP || os.tmpdir();
const SRC = path.join(ROOT, "plugins", "verify-harness");
const HEADER = /설치 미완료: 로컬 수정본을 보존한 목적지가 있어 원본과 다릅니다\((\d+)곳\)\. 원본으로 되돌리려면 --force 로 다시 설치하십시오:/;
const norm = p => fs.readFileSync(p, "utf8").replace(/\r\n/g, "\n").replace(/\s+$/, "");
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function install(home, extra = []) {
  const env = { ...hostlessEnv(), ...fakeEngineEnv(), USERPROFILE: home, HOME: home, DOTSKILLS_CODEX_BIN: path.join(home, "no-such-codex"), CARGO_TARGET_DIR: path.join(home, "cargo-target"), TEMP: TMP, TMP };
  delete env.DOTSKILLS_HOME;
  return spawnSync(process.execPath, [path.join(ROOT, "scripts", "install.mjs"), ...extra], { env, encoding: "utf8", windowsHide: true });
}
/** 설치를 한 번 끝낸 임시 HOME. 이 시점에는 원본·설치본 버전이 같고 파일도 같다. */
function installedHome(name) {
  const home = path.join(TMP, `home-preserved-${name}-${process.pid}`);
  fs.rmSync(home, { recursive: true, force: true });
  for (const host of [".claude", ".codex"]) fs.mkdirSync(path.join(home, host), { recursive: true });
  const first = install(home);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  return home;
}
const claudeDir = home => path.join(home, ".claude", "skills", "verify-harness");
const codexDir = home => path.join(home, ".codex", "skills", "verify-harness");
const hour = () => new Date(Date.now() + 3600e3);
/** 버전은 그대로 두고 py-guard.mjs 의 내용과 수정 시각만 바꾼다(검수 92d 재현). */
function localEdit(dir, body = "// 이 기기에서 고친 판정 코드\n") {
  const file = path.join(dir, "scripts", "py-guard.mjs");
  fs.writeFileSync(file, body);
  fs.utimesSync(file, hour(), hour());
  return file;
}
const stat = file => ({ bytes: fs.readFileSync(file), mtimeMs: fs.statSync(file).mtimeMs });

test("(a) 버전이 같아도 로컬 수정본을 보존한 목적지가 있으면 종료 1, stderr 에 경로와 사유를 낸다", () => {
  const home = installedHome("a");
  const dir = claudeDir(home);
  const file = localEdit(dir);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, ".claude-plugin", "plugin.json"), "utf8")).version,
    JSON.parse(fs.readFileSync(path.join(SRC, ".claude-plugin", "plugin.json"), "utf8")).version, "시험 전제: 버전이 같다");
  const r = install(home);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, HEADER);
  assert.match(r.stderr, new RegExp(`${esc(dir)}: 로컬 수정본 보존 \\(plugins/verify-harness\\)`));
  assert.ok(!new RegExp(`${esc(codexDir(home))}: 로컬 수정본 보존`).test(r.stderr), "보존하지 않은 목적지는 나열하지 않는다");
  assert.ok(!/설치본 버전 대조: .* 모두 원본과 같음/.test(r.stdout), "실패인데 성공 문구를 내면 안 된다");
  assert.ok(!/설치본 버전이 원본과 다릅니다/.test(r.stderr), "버전은 같으므로 버전 불일치 보고는 아니다");
  assert.equal(fs.readFileSync(file, "utf8"), "// 이 기기에서 고친 판정 코드\n", "보존한 파일은 그대로");
});

test("(b) 보존 목적지가 여러 개면 전부 나열하고 개수를 센다", () => {
  const home = installedHome("b");
  localEdit(claudeDir(home));
  localEdit(codexDir(home), "// codex 쪽 로컬 수정\n");
  const r = install(home);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(HEADER.exec(r.stderr)?.[1], "2");
  for (const dir of [claudeDir(home), codexDir(home)]) assert.match(r.stderr, new RegExp(`${esc(dir)}: 로컬 수정본 보존`));
});

test("(c) 버전이 다르면서 보존된 경우는 기존 동작(버전 불일치 보고, 종료 1, 다른 목적지는 정상 설치)을 유지한다", () => {
  const home = installedHome("c");
  const dir = claudeDir(home);
  const pj = path.join(dir, ".claude-plugin", "plugin.json");
  fs.writeFileSync(pj, JSON.stringify({ name: "verify-harness", version: "99.0.0" }));
  fs.utimesSync(pj, hour(), hour());
  const edited = localEdit(dir);
  const r = install(home);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /설치본 버전이 원본과 다릅니다[\s\S]*\.claude[\\/]skills[\\/]verify-harness: 원본 [\d.]+ ≠ 설치본 99\.0\.0/);
  assert.ok(!/\.codex[\\/]skills[\\/]verify-harness: 원본/.test(r.stderr));
  assert.equal(fs.readFileSync(edited, "utf8"), "// 이 기기에서 고친 판정 코드\n");
  assert.equal(norm(path.join(codexDir(home), "scripts", "py-guard.mjs")), norm(path.join(SRC, "scripts", "py-guard.mjs")));
});

test("(d) 보존이 없고 버전이 같으면 종료 0, stderr 는 비어 있다(정상 경로 불변)", () => {
  const home = installedHome("d");
  const r = install(home);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stderr, "");
  assert.match(r.stdout, /설치본 버전 대조: \d+곳 모두 원본과 같음/);
  assert.ok(!/로컬 수정본 보존/.test(r.stdout + r.stderr));
});

test("(e) 같은 입력으로 두 번 실행해도 결과가 같고, 보존된 로컬 파일은 바이트와 수정 시각 그대로다", () => {
  const home = installedHome("e");
  const file = localEdit(claudeDir(home), "// 바이트 확인용\r\n\t끝 공백  \n");
  const before = stat(file);
  const one = install(home);
  const two = install(home);
  for (const r of [one, two]) {
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, HEADER);
  }
  assert.equal(two.stderr, one.stderr, "멱등: 두 번째 보고가 첫 번째와 같다");
  const after = stat(file);
  assert.ok(before.bytes.equals(after.bytes), "덮어쓰지 않았다");
  assert.equal(after.mtimeMs, before.mtimeMs);
});

test("(f) 로컬이 원본과 바이트 동일하고 수정 시각만 더 새것이면 보존이 아니므로 성공이다", () => {
  const home = installedHome("f");
  const file = path.join(claudeDir(home), "scripts", "py-guard.mjs");
  assert.ok(fs.readFileSync(file).equals(fs.readFileSync(path.join(SRC, "scripts", "py-guard.mjs"))), "시험 전제: 바이트 동일");
  fs.utimesSync(file, hour(), hour());
  const r = install(home);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stderr, "");
});

test("(g) --dry-run 은 아무것도 바꾸지 않고 판정도 하지 않는다(종료 0, 파일 그대로)", () => {
  const home = installedHome("g");
  const file = localEdit(claudeDir(home));
  const before = stat(file);
  const r = install(home, ["--dry-run"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stderr, "");
  const after = stat(file);
  assert.ok(before.bytes.equals(after.bytes));
  assert.equal(after.mtimeMs, before.mtimeMs);
});

test("(h) --force 로 다시 설치하면 보존이 풀려 원본으로 되돌아가고 종료 0 이다", () => {
  const home = installedHome("h");
  localEdit(claudeDir(home));
  assert.equal(install(home).status, 1);
  const r = install(home, ["--force"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stderr, "");
  assert.equal(norm(path.join(claudeDir(home), "scripts", "py-guard.mjs")), norm(path.join(SRC, "scripts", "py-guard.mjs")));
  const again = install(home);
  assert.equal(again.status, 0, again.stdout + again.stderr);
});
