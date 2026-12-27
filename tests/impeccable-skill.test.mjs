// 벤더링한 impeccable 이 다섯 호스트에 그대로 놓이고, 훅·개인 경로·빠진 문서 링크가 없으며, 검증 안 된 엔진을 돌리지 않는지 본다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { hostlessEnv } from "../scripts/lib/hostless-env.mjs";
import { loadRegistry, resolvePlugins } from "../scripts/lib/registry.mjs";
import { installStandaloneSkill } from "../scripts/lib/standalone-skill-install.mjs";
import { createTempDir, removeTempDir } from "../scripts/lib/tmp-cleanup.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = path.join(ROOT, "skills", "impeccable");
const list = (dir) => fs.readdirSync(dir, { recursive: true }).map((name) => name.replaceAll("\\", "/")).filter((name) => fs.statSync(path.join(dir, name)).isFile()).sort();
const text = (name) => fs.readFileSync(path.join(SRC, name), "utf8");
const temp = (run) => { const base = createTempDir("dotskills-test-impeccable-"); try { return run(base); } finally { removeTempDir(base); } };

test("기본은 꺼짐이고 훅·플러그인 선언을 싣지 않는다", () => temp((home) => {
  const resolved = resolvePlugins({ registry: loadRegistry(ROOT), config: {}, home, env: { DOTSKILLS_HOME: path.join(home, ".dotskills") } });
  assert.equal(resolved.get("impeccable").enabled, false);
  assert.deepEqual(list(SRC).filter((name) => /(^|\/)(hooks?|agents|\.claude-plugin)(\/|\.)|live|generate\.md|\.exe$/.test(name)), []);
}));

test("다섯 호스트에 모든 파일을 바이트 그대로 놓는다", () => temp((home) => {
  const result = installStandaloneSkill({ skillName: "impeccable", root: ROOT, home, env: {} });
  assert.equal(result.ok, true, result.notes.join("\n"));
  assert.deepEqual(result.targets.map(({ host }) => host).sort(), ["antigravity", "claude", "codex", "grok", "opencode"]);
  for (const { host, dest } of result.targets) {
    assert.deepEqual(list(dest), list(SRC), host);
    for (const name of list(SRC)) assert.ok(fs.readFileSync(path.join(dest, name)).equals(fs.readFileSync(path.join(SRC, name))), `${host} ${name}`);
    if (process.platform !== "win32") assert.ok(fs.statSync(path.join(dest, "scripts", "impeccable")).mode & 0o100, `${host} 실행 권한`);
  }
}));

test("문서 링크가 모두 있고 드라이브 경로가 없으며 고친 파일과 라이선스를 표시한다", () => {
  for (const name of list(SRC).filter((file) => file.endsWith(".md"))) {
    for (const [, link] of text(name).matchAll(/\]\((?!https?:|#)([^)#\s]+\.md)(?:#[^)]*)?\)/g)) assert.ok(fs.existsSync(path.join(SRC, path.dirname(name), link)), `${name} → ${link}`);
  }
  for (const name of ["SKILL.md", "SOURCE.md", "scripts/impeccable", "scripts/impeccable.cmd"]) assert.doesNotMatch(text(name), /(?<![A-Za-z%])[D-Z]:\\\w/, name);
  for (const name of ["SKILL.md", "scripts/impeccable", "scripts/impeccable.cmd", ...["adapt.native", "audit.native", "audit", "colorize", "critique", "doctor", "init", "layout", "polish", "routing", "typeset"].map((file) => `reference/${file}.md`)]) assert.match(text(name), /Modified by dotskills/, name);
  assert.match(text("LICENSE"), /Apache License\s+Version 2\.0/);
  const notice = fs.readFileSync(path.join(ROOT, "NOTICE"), "utf8");
  for (const owner of ["https://github.com/pbakaus/impeccable", "https://github.com/ehmo/platform-design-skills", "https://github.com/VoltAgent/awesome-design-md"]) assert.ok(notice.includes(owner), owner);
});

test("해시가 다른 엔진은 IMPECCABLE_BIN 이든 캐시든 실행하지 않는다", () => temp((base) => {
  const version = text("scripts/VERSION").trim(), windows = process.platform === "win32";
  // 돌면 종료 코드 0 이 나오는 진짜 실행 파일이라, 막지 못하면 시험이 실패한다.
  const good = windows ? path.join(process.env.SystemRoot, "System32", "whoami.exe") : "/bin/echo";
  const cached = path.join(base, "bin", version, windows ? "impeccable.exe" : "impeccable");
  fs.mkdirSync(path.dirname(cached), { recursive: true });
  fs.copyFileSync(good, cached);
  fs.chmodSync(cached, 0o755);
  const env = { ...hostlessEnv(), TEMP: base, TMP: base, IMPECCABLE_HOME: base, IMPECCABLE_BIN: good, IMPECCABLE_LAUNCHER_PROBE: "1" };
  const launcher = path.join(SRC, "scripts", windows ? "impeccable.cmd" : "impeccable");
  const r = windows ? spawnSync("cmd.exe", ["/d", "/c", launcher], { env, encoding: "utf8", windowsHide: true }) : spawnSync("sh", [launcher], { env, encoding: "utf8" });
  assert.equal(r.status, 127, r.stdout + r.stderr);
  assert.equal(r.stdout.trim(), "");
  assert.match(r.stderr, /cannot verify IMPECCABLE_BIN/);
  assert.match(r.stderr, /cannot verify the cached engine/);
}));
