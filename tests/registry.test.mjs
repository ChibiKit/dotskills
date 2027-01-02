// 플러그인 선언, 켜고 끄는 순서, 로컬 플러그인이 코어를 덮지 못하는 것, PC 감지.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DEFAULTS } from "../scripts/dotskills-config.mjs";
import { detectHosts, detectMachine, readMachine, writeMachine } from "../scripts/lib/machine.mjs";
import { CORE_COMMANDS, loadLocalPlugins, loadRegistry, missingRequirements, resolveHosts, resolvePlugins } from "../scripts/lib/registry.mjs";
import { createTempDir, removeTempDir } from "../scripts/lib/tmp-cleanup.mjs";

// 이 시험은 한국어 문구를 견준다. 기계의 언어에 기대지 않는다.
process.env.DOTSKILLS_LANG = "ko";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const registry = loadRegistry(ROOT);
const withHome = (run) => { const home = createTempDir("dotskills-test-registry-"); try { return run(home); } finally { removeTempDir(home); } };
const config = (value = {}) => ({ ...structuredClone(DEFAULTS), ...value });
const git = (dir, ...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trim();

test("아무 설정이 없으면 코어만 켜지고 선택 플러그인은 꺼진다", () => withHome((home) => {
  const resolved = resolvePlugins({ registry, config: config(), home, env: {} });
  for (const [name, { enabled, plugin }] of resolved) assert.equal(enabled, plugin.default === "on", name);
  assert.equal(resolved.get("jev").enabled, false);
  assert.equal(resolved.get("maintenance").enabled, true);
}));

test("순서: --without > --with > 설정 > 이미 설치됨 > 기본값", () => withHome((home) => {
  const on = (name, options = {}) => resolvePlugins({ registry, config: config(options.config), home, env: {}, ...options.cli }).get(name).enabled;
  fs.mkdirSync(path.join(home, ".claude", "skills", "jev"), { recursive: true });
  assert.equal(on("jev"), true, "이미 깔려 있으면 유지한다");
  assert.equal(on("jev", { config: { enabledPlugins: { "jev": false } } }), false);
  assert.equal(on("jev", { config: { enabledPlugins: { "jev": false } }, cli: { withNames: ["jev"] } }), true);
  assert.equal(on("jev", { cli: { withNames: ["jev"], withoutNames: ["jev"] } }), false);
  assert.throws(() => on("jev", { cli: { withNames: ["no-such"] } }), /no-such/);
}));

test("auto 는 필요한 실행 파일이나 키가 있을 때만 켠다", () => withHome((home) => {
  const jev = (env) => resolvePlugins({ registry, config: config({ enabledPlugins: { jev: "auto" } }), home, env }).get("jev");
  assert.equal(jev({}).enabled, false);
  assert.match(jev({}).reason, /environment variable not set/);
  assert.equal(jev({ OPENAI_API_KEY: "x" }).enabled, true);
  const bin = path.join(home, "bin");
  fs.mkdirSync(bin);
  assert.equal(missingRequirements(registry.get("gortex"), { home, env: { PATH: bin } }).length, 1);
  fs.writeFileSync(path.join(bin, process.platform === "win32" ? "gortex.exe" : "gortex"), "");
  assert.equal(missingRequirements(registry.get("gortex"), { home, env: { PATH: bin } }).length, 0);
}));

test("호스트는 감지한 것만 쓰고, 설정과 --host 가 이긴다", () => {
  const detected = { claude: true, codex: false, antigravity: false, opencode: false, grok: false };
  assert.deepEqual(resolveHosts({ config: config(), detected }), ["claude"]);
  assert.deepEqual(resolveHosts({ config: config({ hosts: { claude: false, codex: true } }), detected }), ["codex"]);
  assert.deepEqual(resolveHosts({ config: config(), only: ["opencode"], detected }), ["opencode"]);
  assert.deepEqual(resolveHosts({ config: config(), only: ["grok"], detected }), ["grok"]);
  assert.throws(() => resolveHosts({ config: config(), only: ["nope"], detected }), /nope/);
});

test("Grok 은 환경변수·설정 폴더·실행 파일 어느 것으로든 감지한다", () => withHome((home) => {
  const found = (env) => detectHosts({ home, env: { PATH: "", ...env } }).grok;
  assert.equal(found({}), false);
  assert.equal(found({ GROK_HOME: path.join(home, "elsewhere") }), true);
  const bin = path.join(home, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, process.platform === "win32" ? "grok.exe" : "grok"), "");
  assert.equal(found({ PATH: bin }), true);
  fs.mkdirSync(path.join(home, ".grok"));
  assert.equal(found({}), true);
}));

test("로컬 플러그인은 코어 플러그인과 명령을 덮지 못한다", () => withHome((home) => {
  const place = (name, spec) => {
    const dir = path.join(home, ".dotskills", "local-plugins", name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "SKILL.md"), "---\nname: x\n---\n");
    if (spec) fs.writeFileSync(path.join(dir, "dotskills.plugin.json"), JSON.stringify(spec));
  };
  place("mine", { commands: ["mine"] });
  place("context-mode");
  place("evil", { commands: ["uninstall"] });
  place("evil2", { commands: ["context"] });
  place("twin", { commands: ["mine"] });
  const localPlugins = ["mine", "context-mode", "evil", "evil2", "twin", "absent", "mine"].map((name) => ({ name: `local/${name}`, source: "folder" }));
  const { plugins, errors } = loadLocalPlugins({ registry, config: config({ localPlugins }), home, env: {} });
  assert.deepEqual(plugins.map((plugin) => plugin.name), ["mine"]);
  assert.equal(errors.length, 6, errors.join("\n"));
  assert.ok(CORE_COMMANDS.includes("uninstall"));
}));

test("git 로컬 플러그인은 적힌 커밋만 쓰고, 고친 사본은 쓰지 않는다", () => withHome((home) => {
  const source = path.join(home, "source"), env = {};
  fs.mkdirSync(source);
  git(source, "init", "-q");
  fs.writeFileSync(path.join(source, "SKILL.md"), "v1\n");
  git(source, "add", "."); git(source, "commit", "-qm", "v1");
  const ref = git(source, "rev-parse", "HEAD");
  git(source, "config", "uploadpack.allowAnySHA1InWant", "true");
  const options = { registry, config: config({ localPlugins: [{ name: "local/office", source: "git", repo: source, ref }] }), home, env };
  assert.match(loadLocalPlugins(options).errors[0], /install/, "내려받기는 설치 때만 한다");
  const got = loadLocalPlugins({ ...options, fetch: true });
  assert.deepEqual([got.errors, got.plugins.length], [[], 1]);
  fs.writeFileSync(path.join(got.plugins[0].dir, "SKILL.md"), "changed\n");
  assert.match(loadLocalPlugins({ ...options, fetch: true }).errors[0], /고친 파일/);
}));

test("PC 감지: 값을 하드코딩하지 않고, 연결 워크트리는 저장소로 세지 않는다", () => withHome((home) => {
  const repo = path.join(home, "work", "repo"), tree = path.join(home, "work", "tree");
  fs.mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q"); git(repo, "commit", "-q", "--allow-empty", "-m", "first");
  git(repo, "worktree", "add", "-q", tree);
  const options = { home, env: { PATH: "" }, cwd: tree, discover: true, scanRoots: [home] };
  const machine = detectMachine(options);
  assert.equal(machine.memoryBytes, os.totalmem());
  assert.equal(machine.os.platform, process.platform);
  assert.deepEqual(machine.hosts, { claude: false, codex: false, antigravity: false, opencode: false, grok: false });
  assert.deepEqual(machine.repositories, [{ path: repo, rootCommit: git(repo, "rev-parse", "HEAD") }]);
  const file = writeMachine(machine, options);
  assert.deepEqual(readMachine(options), machine);
  fs.writeFileSync(file, "{");
  assert.equal(readMachine(options), null, "손상된 파일은 버리고 다시 감지한다");
  assert.equal(detectMachine({ ...options, discover: false }).repositories.length, 1);
}));
