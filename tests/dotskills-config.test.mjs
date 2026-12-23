// 설정 층 합치기와 세 가지 안전 불변식. 형식 검사는 엔진(schema.rs)과 같은 벡터를 쓴다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createTempDir, removeTempDir } from "../scripts/lib/tmp-cleanup.mjs";
import { DEFAULTS, loadConfig, loadLocalState, readUserConfig, resolvePortablePath, saveUserConfig, validateConfig } from "../scripts/dotskills-config.mjs";

const { vectors } = JSON.parse(fs.readFileSync(new URL("./fixtures/config-vectors.json", import.meta.url), "utf8"));
for (const vector of vectors) test(`공용 벡터: ${vector.name}`, () => {
  const errors = validateConfig(vector.config);
  assert.equal(errors.length === 0, vector.valid, errors.join("; "));
});

function sandbox(run) {
  const base = createTempDir("dotskills-test-config-");
  const home = path.join(base, "home"), project = path.join(base, "project"), cwd = path.join(project, "src");
  const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify({ version: 1, ...value })); };
  fs.mkdirSync(path.join(project, ".git"), { recursive: true });
  fs.mkdirSync(cwd);
  try {
    run({
      base, home, cwd,
      user: (value) => write(path.join(home, ".dotskills", "config.json"), value),
      project: (value) => write(path.join(project, ".dotskills", "config.json"), value),
      local: (value) => write(path.join(home, ".dotskills", "state", "local.json"), value),
      load: (cli) => loadConfig({ env: {}, home, cwd, cli }),
    });
  } finally { removeTempDir(base); }
}

test("설정이 없으면 기본값으로 동작한다", () => sandbox(({ load }) => {
  const { ok, config, warnings } = load();
  assert.deepEqual([ok, config, warnings], [true, structuredClone(DEFAULTS), []]);
}));

test("우선순위: CLI > 프로젝트 > 사용자 > 기본값", () => sandbox((box) => {
  box.user({ tmpClean: { days: 5 }, language: { messages: "en" } });
  assert.deepEqual([box.load().config.tmpClean.days, box.load().config.language], [5, { messages: "en", replies: "auto" }]);
  box.project({ tmpClean: { days: 9 }, language: { replies: "ko" } });
  assert.deepEqual([box.load().config.tmpClean.days, box.load().config.language], [9, { messages: "en", replies: "ko" }]);
  assert.equal(box.load({ tmpClean: { days: 1 } }).config.tmpClean.days, 1);
}));

test("불변식 1: 보호 목록은 모든 층의 합집합이다", () => sandbox((box) => {
  box.user({ protectedPaths: [{ path: "${HOME}/a" }] });
  box.project({ protectedPaths: [{ signature: ["b"] }, { path: "${HOME}/a" }] });
  assert.deepEqual(box.load({ protectedPaths: [] }).config.protectedPaths, [{ path: "${HOME}/a" }, { signature: ["b"] }]);
  assert.equal(box.load({ protectedPaths: [{ path: "${HOME}/c" }] }).config.protectedPaths.length, 3);
}));

test("불변식 2: 프로젝트 설정은 조이기만 하고, 버린 항목을 알린다", () => sandbox((box) => {
  box.user({ hooks: { languageGate: "block" }, enabledPlugins: { jev: true }, tmpClean: { days: 5, enabled: false }, worktreeCleanup: { enabled: false } });
  box.project({
    enabledPlugins: { jev: false, gortex: true },
    localPlugins: [{ name: "local/x", source: "folder" }],
    tmpClean: { days: 1, enabled: true, extraRoots: [{ path: "${TEMP}/x" }] },
    worktreeCleanup: { enabled: true, integrationBranches: ["dev"] },
    hooks: { languageGate: "off" },
  });
  const { ok, config, warnings } = box.load();
  assert.equal(ok, true);
  assert.deepEqual([config.enabledPlugins, config.hooks.languageGate], [{ jev: false }, "block"]);
  assert.deepEqual([config.localPlugins, config.tmpClean], [[], { enabled: false, days: 5, extraRoots: [] }]);
  assert.deepEqual([config.worktreeCleanup.enabled, config.worktreeCleanup.integrationBranches], [false, ["main", "master"]]);
  for (const name of ["hooks.languageGate", "enabledPlugins.gortex", "localPlugins", "tmpClean.days", "tmpClean.enabled", "tmpClean.extraRoots", "worktreeCleanup.enabled", "worktreeCleanup.integrationBranches"]) {
    assert.ok(warnings.some((line) => line.includes(name)), name);
  }
}));

test("한 층이라도 해석하지 못하면 ok:false 이고 기본값으로 돌아간다", () => sandbox((box) => {
  for (const broken of ["{ broken", { typo: 1 }, { version: 2 }, { protectedPaths: [{ path: "C:/x" }] }]) {
    box.user({ tmpClean: { days: 5 } });
    box.project(broken);
    const { ok, errors, config } = box.load();
    assert.deepEqual([ok, errors.length > 0, config.tmpClean.days], [false, true, 3], JSON.stringify(broken));
  }
}));

test("저장은 검사를 통과한 설정만 하고, 손상된 파일은 덮어쓰지 않게 알린다", () => sandbox((box) => {
  const at = { env: {}, home: box.home };
  assert.throws(() => saveUserConfig({ version: 1, tmpClean: { days: -1 } }, at), /저장하지 않았습니다/);
  assert.deepEqual(readUserConfig(at), { version: 1 });
  saveUserConfig({ version: 1, enabledPlugins: { jev: true } }, at);
  assert.deepEqual(readUserConfig(at).enabledPlugins, { jev: true });
  box.user("{ broken");
  assert.throws(() => readUserConfig(at), /손상/);
}));

test("이 PC 만의 값과 옮길 수 있는 경로", () => sandbox((box) => {
  const at = { env: { DATA_DIR: path.join(box.base, "data") }, home: box.home };
  assert.deepEqual(loadLocalState(at).protectBoth, []);
  box.local({ protectBoth: ["a*"], backupDir: box.base });
  assert.deepEqual([loadLocalState(at).protectBoth, loadLocalState(at).backupDir], [["a*"], box.base]);
  box.local({ protectBoth: [1] });
  assert.throws(() => loadLocalState(at), /protectBoth/);
  assert.equal(resolvePortablePath("${HOME}/a/b", at), path.join(box.home, "a", "b"));
  assert.equal(resolvePortablePath("${env:DATA_DIR}/x", at), path.join(box.base, "data", "x"));
  assert.equal(resolvePortablePath("${env:MISSING}/x", at), null);
}));
