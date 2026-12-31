// 설치 경로 시험: required-skills/ 에 MAP 스킬 사본이 없고, 임시 HOME 에 실제로 설치한 결과가 원본과 같다(2026-11-08).
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mappedSkillNames } from "../scripts/lib/install-map.mjs";
import { hostlessEnv } from "../scripts/lib/hostless-env.mjs";
import { fakeEngineEnv } from "./support/fake-engine.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = process.env.DOTSKILLS_TEST_TMP || os.tmpdir();
const norm = p => fs.readFileSync(p, "utf8").replace(/\r\n/g, "\n").replace(/\s+$/, "");
const list = (dir, rel = "", out = []) => {
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    if (e.name === ".git" || e.name === "node_modules") continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    e.isDirectory() ? list(dir, r, out) : out.push(r);
  }
  return out;
};
const version = dir => JSON.parse(fs.readFileSync(path.join(dir, ".claude-plugin", "plugin.json"), "utf8")).version;

function install(home, extra = []) {
  const env = { ...hostlessEnv(), ...fakeEngineEnv(), USERPROFILE: home, HOME: home, DOTSKILLS_CODEX_BIN: path.join(home, "no-such-codex"), TEMP: TMP, TMP };
  delete env.DOTSKILLS_HOME;
  return spawnSync(process.execPath, [path.join(ROOT, "scripts", "install.mjs"), ...extra], { env, encoding: "utf8", windowsHide: true });
}
/** 옛 판의 설치기가 놓은 파일로 만든다: 파일을 쓰고 설치 목록에 적는다. */
function leftBehind(home, file) {
  fs.writeFileSync(file, "export {};\n");
  const manifest = path.join(home, ".dotskills", "state", "install-manifest.json");
  const value = JSON.parse(fs.readFileSync(manifest, "utf8"));
  value.files.push({ path: file, plugin: "verify-harness", sha256: createHash("sha256").update(fs.readFileSync(file)).digest("hex"), home });
  fs.writeFileSync(manifest, JSON.stringify(value));
}
const freshHome = name => {
  const home = path.join(TMP, `home-${name}-${process.pid}`);
  fs.rmSync(home, { recursive: true, force: true });
  for (const host of [".claude", ".codex"]) fs.mkdirSync(path.join(home, host), { recursive: true });
  return home;
};

test("required-skills/ 에 원본이 있는 스킬(MAP)의 사본이 없다", () => {
  const mapped = new Set(mappedSkillNames());
  assert.ok(mapped.has("verify-harness"));
  for (const top of ["required-skills"]) {
    const dir = path.join(ROOT, top);
    const entries = fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : [];
    const dupes = entries
      .filter(e => e.isDirectory() && mapped.has(e.name.toLowerCase())).map(e => `${top}/${e.name}`);
    assert.deepEqual(dupes, []);
  }
  assert.ok(!fs.existsSync(path.join(ROOT, "required-skills", "verify-harness")));
});

test("임시 HOME 설치: Claude·Codex 의 verify-harness 가 원본과 같다", () => {
  const home = freshHome("a");
  const r = install(home);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const src = path.join(ROOT, "plugins", "verify-harness");
  for (const dest of [".claude/skills/verify-harness", ".codex/skills/verify-harness"]) {
    const dir = path.join(home, ...dest.split("/"));
    assert.equal(version(dir), version(src), dest);
    for (const f of ["scripts/py-guard.mjs", "hooks/hooks.json"]) assert.ok(fs.existsSync(path.join(dir, f)), `${dest}/${f}`);
    assert.deepEqual(list(dir).sort(), list(src).sort(), dest);
    for (const f of list(src)) assert.equal(norm(path.join(dir, f)), norm(path.join(src, f)), `${dest}/${f}`);
  }
});

test("임시 HOME 설치: 원본에 없는 옛 파일은 지우고 기기별 점 파일은 둔다", () => {
  const home = freshHome("b");
  assert.equal(install(home).status, 0);
  for (const host of [".claude", ".codex"]) {
    const dir = path.join(home, host, "skills", "verify-harness");
    leftBehind(home, path.join(dir, "scripts", "old-leftover.mjs"));
    fs.writeFileSync(path.join(dir, "scripts", "my-notes.txt"), "mine");
    fs.writeFileSync(path.join(dir, ".in_use"), "x");
    fs.writeFileSync(path.join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "verify-harness", version: "0.0.1" }));
    fs.utimesSync(path.join(dir, ".claude-plugin", "plugin.json"), new Date(2000, 0, 1), new Date(2000, 0, 1));
  }
  const r = install(home);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const host of [".claude", ".codex"]) {
    const dir = path.join(home, host, "skills", "verify-harness");
    assert.ok(!fs.existsSync(path.join(dir, "scripts", "old-leftover.mjs")));
    assert.equal(fs.readFileSync(path.join(dir, "scripts", "my-notes.txt"), "utf8"), "mine", "설치기가 놓지 않은 파일은 남긴다");
    assert.ok(fs.existsSync(path.join(dir, ".in_use")));
    assert.equal(version(dir), version(path.join(ROOT, "plugins", "verify-harness")));
  }
});

test("임시 HOME 설치: 로컬이 더 새것이라 건너뛴 옛 버전은 종료 코드 1 과 목록을 낸다(--force 로 해소)", () => {
  const home = freshHome("c");
  assert.equal(install(home).status, 0);
  const pj = path.join(home, ".claude", "skills", "verify-harness", ".claude-plugin", "plugin.json");
  fs.writeFileSync(pj, JSON.stringify({ name: "verify-harness", version: "0.0.1" }));
  fs.utimesSync(pj, new Date(Date.now() + 3600e3), new Date(Date.now() + 3600e3));
  const bad = install(home);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /설치본 버전이 원본과 다릅니다[\s\S]*skills[\\/]verify-harness: 원본 [\d.]+ ≠ 설치본 0\.0\.1/);
  const fixed = install(home, ["--force"]);
  assert.equal(fixed.status, 0, fixed.stdout + fixed.stderr);
  assert.equal(version(path.dirname(path.dirname(pj))), version(path.join(ROOT, "plugins", "verify-harness")));
});

// 검수 92c: 로컬 최신본은 거절하기 전에 파일을 하나도 지우지 않고, 다른 목적지는 정상 설치된다.
test("임시 HOME 설치: 로컬 최신 버전 폴더는 통째로 보존(보조 파일 유지)하고 종료 1 과 목록을 내며, 다른 목적지는 정상 설치된다", () => {
  const home = freshHome("d");
  assert.equal(install(home).status, 0);
  const claude = path.join(home, ".claude", "skills", "verify-harness");
  const codex = path.join(home, ".codex", "skills", "verify-harness");
  const future = new Date(Date.now() + 3600e3);
  const pj = path.join(claude, ".claude-plugin", "plugin.json");
  fs.writeFileSync(pj, JSON.stringify({ name: "verify-harness", version: "99.0.0" }));
  fs.utimesSync(pj, future, future);
  const helper = path.join(claude, "scripts", "only-99-0-0.mjs");
  fs.writeFileSync(helper, "export const v = 99;\n");
  const edited = path.join(claude, "scripts", "py-guard.mjs");
  fs.writeFileSync(edited, "// local newer edit\n");
  fs.utimesSync(edited, future, future);
  fs.rmSync(path.join(codex, "scripts", "py-guard.mjs"));
  leftBehind(home, path.join(codex, "scripts", "old-leftover.mjs"));
  const r = install(home);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /설치본 버전이 원본과 다릅니다[\s\S]*\.claude[\\/]skills[\\/]verify-harness: 원본 [\d.]+ ≠ 설치본 99\.0\.0/);
  assert.ok(!/\.codex[\\/]skills[\\/]verify-harness: 원본/.test(r.stderr));
  assert.ok(fs.existsSync(helper), "보존한 폴더의 보조 파일이 지워졌다");
  assert.equal(fs.readFileSync(edited, "utf8"), "// local newer edit\n");
  assert.equal(version(claude), "99.0.0");
  assert.equal(version(codex), version(path.join(ROOT, "plugins", "verify-harness")));
  assert.equal(fs.existsSync(path.join(home, ".dotskills", "opencode", "verify-harness")), false);
  assert.equal(norm(path.join(codex, "scripts", "py-guard.mjs")), norm(path.join(ROOT, "plugins", "verify-harness", "scripts", "py-guard.mjs")));
  assert.ok(!fs.existsSync(path.join(codex, "scripts", "old-leftover.mjs")));
});
