// 끄면 다섯 호스트와 모든 Codex 홈에서 훅이 정말 멈추는지, Codex 홈이 여럿이어도 설치 한 번으로 맞춰지는지 본다. 임시 홈에서 돈다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { codexHomes, disableCodexPlugins, enabledCodexPlugins } from "../scripts/lib/codex-homes.mjs";
import { hostlessEnv } from "../scripts/lib/hostless-env.mjs";
import { fakeEngineEnv } from "./support/fake-engine.mjs";
import { createTempDir, removeTempDir } from "../scripts/lib/tmp-cleanup.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const APP_DATA = { win32: ["AppData", "Roaming"], darwin: ["Library", "Application Support"] }[process.platform] ?? [".config"];
const APP_DATA_VAR = process.platform === "win32" ? "APPDATA" : "XDG_CONFIG_HOME";
const MARKET = '[marketplaces.dotskills]\nsource_type = "git"\nsource = "https://example.invalid/dotskills.git"\n';
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
const files = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).filter((name) => fs.statSync(path.join(dir, name)).isFile()) : []);
const tree = (dir) => Object.fromEntries(files(dir).map((name) => [name, fs.readFileSync(path.join(dir, name), "utf8")]));

/** Orca 처럼 계정 홈을 만든다. plugins 와 skills 는 ~/.codex 를 가리키는 링크이고 설정은 따로다. */
function accountHome(appData, linkTo) {
  const dir = path.join(appData, "orca", "codex-accounts", "account-1", "home");
  write(path.join(dir, "config.toml"), MARKET);
  write(path.join(dir, "auth.json"), "{}");
  if (linkTo) for (const name of ["plugins", "skills"]) { fs.mkdirSync(path.join(linkTo, name), { recursive: true }); fs.symlinkSync(path.join(linkTo, name), path.join(dir, name), "junction"); }
  return dir;
}

function sandbox(run) {
  const base = createTempDir("dotskills-test-disable-"), home = path.join(base, "home"), work = path.join(base, "work"), codex = path.join(home, ".codex");
  fs.mkdirSync(work);
  write(path.join(home, ".claude", "settings.json"), "{}");
  write(path.join(home, ".gemini", "config", "hooks.json"), "{}");
  write(path.join(home, ".config", "opencode", "opencode.json"), "{}");
  write(path.join(home, ".grok", "config.toml"), '[mcp_servers.other]\ncommand = "other"\n');
  write(path.join(codex, "config.toml"), MARKET);
  const account = accountHome(path.join(home, ...APP_DATA), codex);
  // 홈 밖의 앱 폴더. 임시 홈에서 도는 설치기가 건드리면 안 된다.
  const outside = path.join(base, "outside");
  accountHome(outside);
  const env = { ...hostlessEnv(), ...fakeEngineEnv(), HOME: home, USERPROFILE: home, [APP_DATA_VAR]: outside, TEMP: base, TMP: base, TMPDIR: base, DOTSKILLS_CODEX_BIN: path.join(ROOT, "tests", "support", "fake-codex.mjs"), DOTSKILLS_PROTECT_SCAN_ROOTS: work };
  const start = (args) => spawnSync(process.execPath, [path.join(ROOT, "scripts", "cli.mjs"), ...args], { env, cwd: work, encoding: "utf8", windowsHide: true });
  const cli = (...args) => {
    const r = start(args);
    assert.equal(r.status, 0, `${args.join(" ")}\n${r.stdout}${r.stderr}`);
    return r.stdout + r.stderr;
  };
  cli.any = (...args) => start(args).stdout;
  const before = tree(outside);
  try { run({ base, home, codex, account, env, cli, dot: path.join(home, ".dotskills") }); assert.deepEqual(tree(outside), before, "홈 밖의 Codex 홈을 고쳤다"); } finally { removeTempDir(base); }
}

/** 그 플러그인이 아직 도는 자리. 비어 있어야 정말 꺼진 것이다. */
function active(name, { home, codex, account }) {
  const found = [], marks = [`/skills/${name}/`, `plugins/${name}`, `opencode/${name}`, ...(name === "maintenance" ? ["push-worktree-cleanup", "secreview-worktree-cleanup"] : []), ...(name === "gortex" ? ["mcp_servers.gortex", '"gortex":'] : [])];
  const configs = [[".claude", "settings.json"], [".claude.json"], [".gemini", "config", "hooks.json"], [".gemini", "config", "mcp_config.json"], [".config", "opencode", "opencode.json"], [".grok", "hooks", "dotskills.json"]].map((parts) => path.join(home, ...parts));
  for (const file of [...configs, ...[codex, account].flatMap((dir) => [path.join(dir, "hooks.json"), path.join(dir, "config.toml")])]) for (const mark of marks) if (read(file).replaceAll("\\\\", "/").includes(mark)) found.push(`${file} ${mark}`);
  for (const dir of [codex, account]) if (enabledCodexPlugins(dir).includes(name)) found.push(`${dir} plugin`);
  if (JSON.parse(read(configs[0])).enabledPlugins?.[`${name}@dotskills`]) found.push("claude marketplace");
  for (const host of [[".claude"], [".codex"], [".gemini", "config"], [".config", "opencode"], [".grok"]]) for (const file of ["SKILL.md", ".claude-plugin/plugin.json", "hooks/hooks.json"]) if (fs.existsSync(path.join(home, ...host, "skills", name, file))) found.push(`${host.join("/")} ${file}`);
  return found.map((line) => line.replace(home, "~"));
}
/** 시험용 엔진은 실행되지 않아 doctor 의 종료 코드는 보지 않는다. */
test("브리핑·일일 점검·impeccable 은 다섯 호스트에 선택 설치하고 따로 끈다", () => sandbox(({ home, cli }) => {
  const names = ["visual-briefing", "daily-simplify", "impeccable"];
  const check = (enabled) => {
    for (const host of [".claude", ".codex", ".gemini/config", ".config/opencode", ".grok"]) for (const name of names) {
      const file = path.join(home, host, "skills", name, "SKILL.md");
      if (!enabled.includes(name)) {
        assert.equal(fs.existsSync(file), false, file);
        continue;
      }
      const skill = read(file);
      assert.ok(skill.replaceAll("\r\n", "\n").startsWith(`---\nname: ${name}\n`), file);
      assert.match(skill, /^description: .+/m);
      assert.equal(skill, read(path.join(ROOT, "skills", name, "SKILL.md")));
    }
  };
  cli("install");
  check([]);
  cli("install", "--with", names.join(","));
  check(names);
  for (const host of [".claude", ".codex", ".gemini/config", ".config/opencode", ".grok"]) {
    const dir = path.join(home, host, "skills");
    for (const file of ["SKILL.md", "references/boundaries.md"]) {
      const source = read(path.join(ROOT, "plugins", "verify-harness", file));
      assert.ok(source);
      assert.equal(read(path.join(dir, "verify-harness", file)), source, host);
    }
    for (const file of ["filter.mjs", "automation.md"]) {
      assert.ok(read(path.join(dir, "daily-simplify", file)), host);
    }
  }
  cli("disable", "visual-briefing");
  check(["daily-simplify", "impeccable"]);
  cli("disable", "impeccable");
  check(["daily-simplify"]);
  cli("disable", "daily-simplify");
  check([]);
}));

const doctor = (cli) => JSON.parse(cli.any("doctor", "--json")).checks;

const NAMES = ["project-journal", "jev", "gortex", "maintenance"];
/** 설치 목록이 없던 옛 판으로 깔린 PC. 옛 project-journal 에는 지금 원본에 없는 훅과 사용자의 메모가 있다. */
function legacyInstall({ home, codex, account, cli, dot }) {
  cli("install", "--with", "jev,gortex", "--skip-gortex-download");
  fs.rmSync(path.join(dot, "state", "install-manifest.json"));
  const skill = path.join(home, ".claude", "skills", "project-journal");
  write(path.join(skill, "hooks", "hooks.json"), JSON.stringify({ hooks: { SessionStart: [], Stop: [{ hooks: [{ type: "command", command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks-handlers/on-stop.mjs"' }] }] } }));
  write(path.join(skill, "lib", "old.mjs"), "export {};\n");
  write(path.join(skill, "my-notes.txt"), "mine");
  for (const file of files(skill)) fs.utimesSync(path.join(skill, file), new Date(2020, 0, 1), new Date(2020, 0, 1));
  const settings = path.join(home, ".claude", "settings.json"), value = JSON.parse(read(settings));
  value.enabledPlugins = { "jev@dotskills": true, "jev@another": true };
  value.hooks.Stop.push({ hooks: [{ type: "command", command: "node /opt/other-tool/hook.mjs" }] });
  write(settings, JSON.stringify(value));
  // 다른 표기(계정 홈)로 적힌 jev·gortex 훅.
  for (const dir of [codex, account]) write(path.join(dir, "hooks.json"), JSON.stringify({ hooks: { PreToolUse: ["jev", "gortex"].map((name) => ({ matcher: "Bash", hooks: [{ type: "command", command: `node "${path.join(account, "skills", name, "hooks-handlers", "x.mjs").replaceAll("\\", "/")}"` }] })) } }));
  const legacy = path.join(dot, "opencode", "project-journal"), openCode = path.join(home, ".config", "opencode", "opencode.json");
  write(path.join(legacy, "package.json"), '{"name":"dotskills-project-journal"}');
  const plugins = JSON.parse(read(openCode));
  plugins.plugins = [...plugins.plugins, pathToFileURL(legacy).href, "file:///opt/other-tool"];
  write(openCode, JSON.stringify(plugins));
}

test("설치 목록이 없던 판 위에서도 disable 하면 모든 호스트에서 멈추고, 다시 설치해도 doctor 의 off 와 같다", () => sandbox((box) => {
  legacyInstall(box);
  const { home, cli, dot, codex, account } = box, openCode = path.join(home, ".config", "opencode", "opencode.json");
  fs.appendFileSync(path.join(account, "config.toml"), '\n[plugins."modular-build@dotskills"]\nenabled = true\n');
  const running = Object.fromEntries(NAMES.map((name) => [name, active(name, box).length]));
  for (const name of NAMES) assert.ok(running[name] >= 4, `${name}: ${active(name, box).join("\n")}`);
  for (const name of NAMES) {
    const out = cli("disable", name);
    assert.deepEqual(active(name, box), [], `${name} 이 아직 돈다\n${out}`);
  }
  const off = () => {
    const checks = doctor(cli);
    for (const name of NAMES) {
      assert.equal(checks.find((item) => item.name === `plugin ${name}`).status, "off");
      assert.equal(checks.some((item) => item.name === `disabled ${name}`), false);
      assert.deepEqual(active(name, box), [], name);
    }
  };
  off();
  cli("install");
  off();
  cli("install");
  off();
  // 남의 것과 개인 파일은 그대로이고, 우리가 놓지 않은 파일은 지우지 않고 옮긴다.
  const settings = JSON.parse(read(path.join(home, ".claude", "settings.json")));
  assert.equal(settings.enabledPlugins["jev@another"], true);
  assert.match(JSON.stringify(settings.hooks), /other-tool/);
  assert.ok(JSON.parse(read(openCode)).plugins.includes("file:///opt/other-tool"));
  assert.equal(read(path.join(home, ".claude", "skills", "project-journal", "my-notes.txt")), "mine");
  assert.ok(files(path.join(dot, "state", "disabled")).some((file) => file.endsWith(path.join(".claude", "skills", "project-journal", "hooks", "hooks.json"))));
  // 다른 플러그인은 그대로 돈다.
  for (const dir of [codex, account]) assert.ok(enabledCodexPlugins(dir).includes("modular-build"));

  for (const name of NAMES) cli("enable", name);
  cli("install", "--skip-gortex-download");
  for (const name of NAMES) assert.ok(active(name, box).length >= 4, `${name} 이 돌아오지 않았다: ${active(name, box).join("\n")}`);
  assert.equal(JSON.parse(read(path.join(home, ".claude", "settings.json"))).enabledPlugins["jev@dotskills"], true);
  assert.ok(JSON.parse(read(openCode)).plugins.some((item) => item.endsWith("/opencode/project-journal")));
}));

test("새 판을 설치하기 전에 config.json 에서 꺼 두어도 옛 판의 훅이 남지 않고, 남아 있으면 doctor 가 알린다", () => sandbox((box) => {
  legacyInstall(box);
  const { dot, cli } = box;
  write(path.join(dot, "config.json"), JSON.stringify({ version: 1, enabledPlugins: Object.fromEntries(NAMES.map((name) => [name, false])) }));
  assert.equal(doctor(cli).find((item) => item.name === "disabled project-journal").status, "warn");
  cli("install", "--dry-run");
  assert.ok(active("project-journal", box).length > 0, "--dry-run 은 아무것도 끄지 않는다");
  cli("install");
  for (const name of NAMES) assert.deepEqual(active(name, box), [], name);
}));

test("이름만 같은 남의 스킬은 끄라고 해도 옮기지 않는다", () => sandbox(({ home, cli }) => {
  const mine = path.join(home, ".claude", "skills", "jev", "SKILL.md");
  write(mine, "---\nname: jev\n---\nmy own skill\n");
  cli("disable", "jev");
  cli("install");
  assert.match(read(mine), /my own skill/);
}));

test("Codex 홈이 둘이면 설치 한 번으로 둘 다 플러그인과 훅 신뢰가 맞춰진다", () => sandbox((box) => {
  const { codex, account, cli, env } = box;
  // jev 는 한 홈에만 켜져 있었다. 캐시는 링크로 함께 쓰므로 캐시만 보면 다른 홈에서 빠진다.
  fs.appendFileSync(path.join(codex, "config.toml"), '\n[plugins."jev@dotskills"]\nenabled = true\n');
  env.CODEX_HOME = account;
  // session-workflow 는 공개판에 들어 있지 않다.
  const want = ["jev", "maintenance", "session-workflow"].filter((name) => fs.existsSync(path.join(ROOT, "plugins", name)));
  // 세션 시작만 있는 플러그인은 스스로 등록하는 훅이 없어 신뢰할 것도 없다.
  const hooked = want.filter((name) => fs.existsSync(path.join(ROOT, "plugins", name, "hooks", "hooks.json")));
  const state = (dir) => {
    const toml = read(path.join(dir, "config.toml")), hooks = read(path.join(dir, "hooks.json"));
    return {
      plugins: want.filter((name) => enabledCodexPlugins(dir).includes(name)),
      trusted: want.filter((name) => toml.includes(`[hooks.state."${name}@dotskills:`)),
      userTrust: (toml.match(/^\[hooks\.state\."[^\n]*hooks\.json:/gm) ?? []).length,
      hooks: [...hooks.matchAll(/([\w-]+\.mjs)/g)].map((match) => match[1]).sort(),
    };
  };
  const out = cli("install");
  const first = [codex, account].map(state);
  assert.deepEqual(first[0], first[1], out);
  assert.deepEqual([first[0].plugins, first[0].trusted], [want, hooked], out);
  assert.ok(first[0].userTrust > 0, "이번에 더한 hooks.json 의 가드 훅도 같은 설치에서 신뢰한다");
  assert.ok(first[0].hooks.includes("push-worktree-cleanup.mjs"));
  const settled = [codex, account].map((dir) => read(path.join(dir, "config.toml")) + read(path.join(dir, "hooks.json")));
  cli("install");
  assert.deepEqual([codex, account].map((dir) => read(path.join(dir, "config.toml")) + read(path.join(dir, "hooks.json"))), settled, "다시 설치해도 늘지 않는다");
}));

test("Codex 홈 찾기: 쓰지 않는 틀과 홈 밖은 빼고, 같은 폴더는 한 번만 센다", () => sandbox(({ base, home, codex, account, env }) => {
  write(path.join(home, ...APP_DATA, "orca", "codex-runtime-home", "home", "config.toml"), "");
  assert.deepEqual(codexHomes({ home, env }), [codex, account]);
  assert.deepEqual(codexHomes({ home, env: { ...env, CODEX_HOME: account } }), [account, codex]);
  fs.symlinkSync(codex, path.join(base, "alias"), "junction");
  assert.equal(codexHomes({ home, env: { CODEX_HOME: path.join(base, "alias") } }).length, 2);
}));

test("config.toml 에서 그 플러그인만 끈다", () => {
  const toml = '[plugins."jev@dotskills"]\r\nenabled = true\r\n\r\n[plugins."jev@other"]\r\nenabled = true\r\n[plugins."gortex@dotskills"]\r\n[x]\r\nenabled = true\r\n';
  assert.equal(disableCodexPlugins(toml, new Set(["jev", "gortex"])), '[plugins."jev@dotskills"]\r\nenabled = false\r\n\r\n[plugins."jev@other"]\r\nenabled = true\r\n[plugins."gortex@dotskills"]\r\nenabled = false\r\n[x]\r\nenabled = true\r\n');
});
