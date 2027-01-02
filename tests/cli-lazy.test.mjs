// 명령마다 필요한 모듈만 읽고, install 은 새 node 를 띄우지 않으며, 설정 파일을 하나에 한 번씩만 쓰는지 본다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { CORE_COMMANDS, loadLocalPlugins } from "../scripts/lib/registry.mjs";
import { ROOT, sandbox, write } from "./support/hook-sandbox.mjs";

// 이 시험은 한국어 문구를 견준다. 기계의 언어에 기대지 않는다.
process.env.DOTSKILLS_LANG = "ko";

const CLI = path.join(ROOT, "scripts", "cli.mjs");
const run = (args, options) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", windowsHide: true, ...options });

test("입구에는 정적 import 가 없고 사용법에 모든 명령이 있다", () => {
  const source = fs.readFileSync(CLI, "utf8"), help = run(["--help"]);
  assert.doesNotMatch(source, /^import /m);
  const names = [...source.slice(source.indexOf("const COMMANDS")).matchAll(/^ {2}"?([\w-]+)"?: async/gm)].map(([, name]) => name);
  assert.deepEqual(names, ["install", "map", "worker", "hub", "context", "tmp-clean", "dm", "guide", "eval-gate", "test-affected", "enable", "disable", "doctor", "instructions", "uninstall", "migrate", "hook-mode"]);
  for (const name of names) assert.match(help.stdout, new RegExp(`^ {2}${name} `, "m"));
  for (const args of [[], ["-h"], ["help"]]) assert.deepEqual([run(args).status, run(args).stdout], [0, help.stdout]);
});

test("예약 명령은 모두 실제 명령이고, 로컬 플러그인은 instructions 를 덮지 못한다", () => sandbox(({ home, dot, env }) => {
  const source = fs.readFileSync(CLI, "utf8");
  for (const name of CORE_COMMANDS) assert.match(source, new RegExp(`^ {2}"?${name}"?: async`, "m"));
  assert.ok(CORE_COMMANDS.includes("instructions"));
  const dir = path.join(dot, "local-plugins", "mine");
  write(path.join(dir, "SKILL.md"), "x"); write(path.join(dir, "dotskills.plugin.json"), { commands: ["instructions"] });
  const { plugins, errors } = loadLocalPlugins({ registry: new Map(), config: { localPlugins: [{ name: "local/mine", source: "folder" }] }, home, env });
  assert.deepEqual([plugins, errors.length], [[], 1]);
  assert.match(errors[0], /이미 있는 명령을 덮으려 합니다: instructions/);
}));

test("--version 은 package.json 의 판이고, 모르는 명령과 잘못 쓴 명령은 사용법과 함께 2 로 끝난다", () => sandbox(async ({ env, work }) => {
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(run(["--version"]).stdout, `dotskills ${version}\n`);
  for (const [args, message] of [[["nope"], /알 수 없는 명령: nope/], [["constructor"], /알 수 없는 명령/], [["enable"], /이름 하나를/], [["install", "--bad"], /알 수 없는 옵션: --bad/], [["doctor", "--bad"], /알 수 없는 옵션: --bad/], [["uninstall", "x"], /알 수 없는 인자: x/], [["migrate", "--dry-run", "--apply"], /함께 쓸 수 없습니다/], [["hook-mode", "go"], /js 나 rust/]]) {
    const r = run(args, { env, cwd: work });
    assert.equal(r.status, 2, args.join(" "));
    assert.match(r.stderr, message);
    assert.match(r.stderr, /^dotskills <command>$/m);
  }
  // 공개판에서 아무 일도 하지 않던 옵션. 받아들이면 무언가 한 것처럼 보인다.
  const retired = run(["install", "--dry-run", "--env"], { env, cwd: work });
  assert.equal(retired.status, 2, retired.stdout);
  assert.match(retired.stderr, /옵션: --env/);
  assert.equal(run(["migrate", "--rollback", "none"], { env, cwd: work }).status, 1);
}));

test("map check 는 엔진 없이 지도를 견주고 종료 코드를 그대로 낸다", () => sandbox(async ({ env, work }) => {
  write(path.join(work, "a.mjs"), "export const a = 1;\n");
  assert.equal(run(["map", "check", "--recursive"], { env, cwd: work }).status, 1);
  write(path.join(work, "MODULE_MAP.md"), "# Map\n\n### `.`\n- 파일: `a.mjs`\n");
  const r = run(["map", "check", "--recursive"], { env, cwd: work });
  assert.equal(r.status, 0, r.stdout + r.stderr);
}));

test("install 은 설치기를 새 node 로 띄우지 않고 설정 파일마다 한 번만 쓴다", () => sandbox(async ({ base, home, env, work, at }) => {
  write(at(".grok", "config.toml"), "");
  const spawns = path.join(base, "spawns.txt"), writes = path.join(base, "writes.txt"), probe = path.join(base, "probe.mjs");
  write(spawns, ""); write(writes, "");
  write(probe, `import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
const fd = fs.openSync(${JSON.stringify(writes)}, "a"), note = (file) => fs.writeSync(fd, file + "\\n");
for (const [name, at] of [["writeFileSync", 0], ["renameSync", 1], ["copyFileSync", 1]]) { const real = fs[name]; fs[name] = (...args) => { note(String(args[at])); return real(...args); }; }
syncBuiltinESMExports();\n`);
  const options = `--require "${path.join(ROOT, "tests", "support", "count-spawns.cjs").replaceAll("\\", "/")}" --import=${pathToFileURL(probe).href}`;
  const install = () => {
    write(spawns, ""); write(writes, "");
    const r = run(["install"], { env: { ...env, SPAWN_LOG: spawns, NODE_OPTIONS: [env.NODE_OPTIONS, options].filter(Boolean).join(" ") }, cwd: work, timeout: 60000 });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const real = fs.realpathSync.native(home).toLowerCase(), counts = {};
    for (const file of fs.readFileSync(writes, "utf8").split("\n").filter(Boolean)) {
      const rel = path.relative(real, path.join(fs.realpathSync.native(path.dirname(file)), path.basename(file)).toLowerCase()).replaceAll("\\", "/");
      if ([".claude/settings.json", ".codex/hooks.json", ".gemini/config/hooks.json", ".grok/hooks/dotskills.json", ".config/opencode/opencode.json"].includes(rel)) counts[rel] = (counts[rel] ?? 0) + 1;
    }
    return counts;
  };
  assert.deepEqual(install(), { ".claude/settings.json": 1, ".codex/hooks.json": 1, ".gemini/config/hooks.json": 1, ".grok/hooks/dotskills.json": 1, ".config/opencode/opencode.json": 1 });
  assert.deepEqual(fs.readFileSync(spawns, "utf8").split("\n").filter((line) => line.includes("install.mjs")), []);
  assert.deepEqual(install(), {}, "다시 설치하면 쓰지 않는다");
}));
