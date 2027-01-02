// dotskills 명령: 설치 → doctor → 끄기 → 제거. 남의 훅과 데이터는 그대로 남아야 한다. 임시 홈에서 돈다.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { hostlessEnv } from "../scripts/lib/hostless-env.mjs";
import { fakeEngineEnv } from "./support/fake-engine.mjs";
import { createTempDir, removeTempDir } from "../scripts/lib/tmp-cleanup.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FOREIGN = { matcher: "*", hooks: [{ type: "command", command: "node /opt/other-tool/hook.mjs" }] };

function sandbox(run) {
  const base = createTempDir("dotskills-test-cli-"), home = path.join(base, "home"), work = path.join(base, "work");
  for (const dir of [path.join(home, ".claude"), path.join(home, ".codex"), work]) fs.mkdirSync(dir, { recursive: true });
  const settings = path.join(home, ".claude", "settings.json");
  fs.writeFileSync(settings, JSON.stringify({ model: "x", hooks: { PostToolUse: [FOREIGN] } }));
  const env = { ...hostlessEnv(), ...fakeEngineEnv(), HOME: home, USERPROFILE: home, TEMP: base, TMP: base, TMPDIR: base, DOTSKILLS_CODEX_BIN: path.join(home, "none"), DOTSKILLS_PROTECT_SCAN_ROOTS: work };
  const cli = (...args) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, "scripts", "cli.mjs"), ...args], { env, cwd: work, encoding: "utf8", windowsHide: true });
    return { code: r.status, out: r.stdout + r.stderr, stdout: r.stdout };
  };
  try { run({ base, home, dot: path.join(home, ".dotskills"), settings, cli, env }); } finally { removeTempDir(base); }
}
const files = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).filter((name) => fs.statSync(path.join(dir, name)).isFile()) : []);

test("설치하고 제거하면 우리 것만 사라지고 결정 기록·업무일지·설정은 남는다", () => sandbox(({ home, dot, settings, cli }) => {
  const installed = cli("install");
  assert.equal(installed.code, 0, installed.out);
  assert.ok(fs.existsSync(path.join(home, ".claude", "skills", "maintenance", "SKILL.md")));
  assert.equal(fs.existsSync(path.join(home, ".claude", "skills", "parallel-orchestration")), false, "선택 플러그인은 켜야 설치된다");
  const healthy = JSON.parse(cli("doctor", "--json").stdout);
  assert.equal(healthy.checks.find((item) => item.name === "install").status, "ok", JSON.stringify(healthy));

  const db = path.join(dot, "decision-memory", "app.db"), log = path.join(dot, "worklog", "2026-01-01.md");
  for (const file of [db, log]) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, "data"); }
  const edited = path.join(home, ".claude", "skills", "maintenance", "SKILL.md");
  fs.appendFileSync(edited, "\nmy note\n");

  const before = files(home).length;
  assert.equal(cli("uninstall", "--dry-run").code, 0);
  assert.equal(files(home).length, before, "--dry-run 은 지우지 않는다");
  const gone = cli("uninstall");
  assert.equal(gone.code, 0, gone.out);
  assert.match(gone.out, /고친 파일이라 남김/);
  assert.deepEqual(files(path.join(home, ".claude", "skills")), [path.join("maintenance", "SKILL.md")]);
  assert.deepEqual(files(path.join(home, ".claude", "hooks")), []);
  assert.deepEqual(files(path.join(home, ".codex", "skills")), []);
  assert.deepEqual(JSON.parse(fs.readFileSync(settings, "utf8")), { model: "x", hooks: { PostToolUse: [FOREIGN] } });
  for (const file of [db, log]) assert.equal(fs.readFileSync(file, "utf8"), "data");
}));

test("바깥에 CARGO_TARGET_DIR 이 있어도 시험은 그 폴더의 산출물을 건드리지 않는다", () => {
  const shared = createTempDir("dotskills-test-target-"), file = path.join(shared, "release", process.platform === "win32" ? "dotskills.exe" : "dotskills"), saved = process.env.CARGO_TARGET_DIR;
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, "다른 시험의 산출물");
  process.env.CARGO_TARGET_DIR = shared;
  try {
    sandbox(({ cli, dot }) => {
      const { code, out } = cli("install");
      assert.equal(code, 0, out);
      assert.ok(fs.existsSync(path.join(dot, "build", "engine", "release", path.basename(file))), "빌드는 시험의 홈 안에서 한다");
    });
    assert.equal(fs.readFileSync(file, "utf8"), "다른 시험의 산출물");
  } finally {
    if (saved === undefined) delete process.env.CARGO_TARGET_DIR; else process.env.CARGO_TARGET_DIR = saved;
    removeTempDir(shared);
  }
});

test("enable 은 설정에 적고, disable 은 그 플러그인만 지운다", () => sandbox(({ home, dot, cli }) => {
  const skill = (name) => fs.existsSync(path.join(home, ".claude", "skills", name));
  assert.equal(cli("enable", "parallel-orchestration").code, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dot, "config.json"), "utf8")).enabledPlugins["parallel-orchestration"], true);
  assert.equal(cli("install").code, 0);
  assert.equal(skill("parallel-orchestration"), true);
  assert.equal(cli("disable", "parallel-orchestration").code, 0);
  assert.deepEqual([skill("parallel-orchestration"), skill("maintenance")], [false, true]);
  const again = cli("install");
  assert.equal(skill("parallel-orchestration"), false, again.out);
  assert.equal(cli("enable", "no-such-plugin").code, 2);
}));

test("켠 플러그인에 필요한 것이 없으면 doctor 가 실패하고, 손상된 설정이면 설치가 종료 2 로 멈춘다", () => sandbox(({ dot, cli, home }) => {
  fs.mkdirSync(dot, { recursive: true });
  fs.writeFileSync(path.join(dot, "config.json"), JSON.stringify({ version: 1, enabledPlugins: { gortex: true }, localPlugins: [{ name: "local/absent", source: "folder" }] }));
  const report = cli("doctor", "--json"), { checks } = JSON.parse(report.stdout);
  assert.equal(report.code, 1);
  assert.ok(checks.some((item) => item.name === "local plugin" && item.status === "fail"));
  fs.writeFileSync(path.join(dot, "config.json"), "{");
  assert.equal(cli("install").code, 2);
  assert.deepEqual(files(path.join(home, ".claude", "skills")), []);
}));

test("--purge-data 는 설치 목록이 있는 dotskills 폴더만 지운다", () => sandbox(({ dot, cli }) => {
  fs.mkdirSync(dot, { recursive: true });
  fs.writeFileSync(path.join(dot, "note"), "mine");
  assert.equal(cli("uninstall", "--purge-data").code, 1);
  assert.ok(fs.existsSync(path.join(dot, "note")));
  assert.equal(cli("install").code, 0);
  assert.equal(cli("uninstall", "--purge-data").code, 0);
  assert.equal(fs.existsSync(dot), false);
}));

test("migrate 는 기본이 미리 보기이고, 모르는 명령과 옵션은 종료 2 다", () => sandbox(({ dot, cli }) => {
  assert.match(cli("migrate").out, /아무것도 쓰지 않았습니다/);
  assert.equal(fs.existsSync(dot), false);
  for (const args of [["migrate", "--dry-run", "--apply"], ["migrate", "--rollback"], ["nope"], ["doctor", "--x"], ["enable"]]) assert.equal(cli(...args).code, 2, args.join(" "));
  assert.equal(cli("migrate", "--rollback", "2026-01-01T00-00-00-000Z").code, 1);
}));

test("Codex 자식 프로세스에는 설치하는 홈의 CODEX_HOME 을 넘긴다", () => sandbox(({ base, home, cli, env }) => {
  // Codex 는 USERPROFILE 을 바꿔도 Windows 사용자 폴더를 쓴다. 넘기지 않으면 임시 홈 설치가 진짜 홈을 고친다.
  const log = path.join(base, "codex.log"), fake = path.join(base, "codex.mjs");
  fs.writeFileSync(fake, `import fs from "node:fs"; fs.appendFileSync(${JSON.stringify(log)}, \`\${process.env.CODEX_HOME}|\${process.argv.slice(2).join(" ")}\n\`); process.exit(1);\n`);
  env.DOTSKILLS_CODEX_BIN = fake;
  assert.equal(cli("install").code, 0);
  const lines = fs.readFileSync(log, "utf8").trim().split("\n");
  assert.ok(lines.some((line) => line.includes("|plugin marketplace upgrade dotskills")), lines.join("\n"));
  for (const line of lines) assert.equal(line.split("|")[0], path.join(home, ".codex"), line);
}));

const tree = (dir) => Object.fromEntries(files(dir).map((name) => [name, fs.readFileSync(path.join(dir, name), "utf8")]));

test("설치 전부터 있던 파일은 내용이 같아도 소유로 적지 않고, 제거해도 남긴다", () => sandbox(({ home, dot, settings, cli }) => {
  // 플러그인 파일·훅 파일·데이터 폴더 파일. 앞의 셋은 원본과 같고, 뒤의 둘은 옛 내용이라 설치가 덮어쓴다.
  const mine = [
    ["plugins/maintenance/SKILL.md", path.join(home, ".claude", "skills", "maintenance", "SKILL.md")],
    ["scripts/push-worktree-cleanup.mjs", path.join(home, ".claude", "hooks", "push-worktree-cleanup.mjs")],
    ["plugins/decision-memory/README.md", path.join(dot, "decision-memory", "README.md")],
    [null, path.join(home, ".claude", "skills", "maintenance", "package.json")],
    [null, path.join(dot, "bin", process.platform === "win32" ? "dotskills.exe" : "dotskills")],
  ];
  for (const [from, to] of mine) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, from ? fs.readFileSync(path.join(ROOT, from)) : "old text\n");
    fs.utimesSync(to, new Date(2020, 0, 1), new Date(2020, 0, 1));
  }
  const owned = () => JSON.parse(fs.readFileSync(path.join(dot, "state", "install-manifest.json"), "utf8")).files.map((item) => item.path);
  // 두 번째 설치에서는 첫 설치가 놓은 파일도 "이미 있던 파일"이다. 그래도 우리 것으로 남아야 한다.
  const previous = path.join(dot, "bin", process.platform === "win32" ? "dotskills.prev.exe" : "dotskills.prev");
  let first;
  for (const round of [1, 2]) {
    const installed = cli("install");
    assert.equal(installed.code, 0, installed.out);
    for (const [, file] of mine) assert.equal(owned().includes(file), false, `${round}회: ${file}`);
    first ??= owned();
    assert.deepEqual(first.filter((file) => !owned().includes(file)), [], "다시 설치해도 우리 것은 우리 것이다");
    if (round === 1) assert.equal(fs.readFileSync(previous, "utf8"), "old text\n", "원래 있던 엔진은 .prev 로 옮겨진다");
    assert.equal(owned().includes(previous), false);
  }
  assert.ok(first.includes(path.join(home, ".claude", "skills", "maintenance", "dotskills.plugin.json")), "설치기가 새로 놓은 파일은 소유로 적는다");
  assert.match(fs.readFileSync(settings, "utf8"), /push-worktree-cleanup/);
  assert.equal(cli("uninstall").code, 0);
  // 훅 파일은 남아도 함께 쓰는 새 파일은 지워지므로, 등록까지 남으면 깨진 훅이 매번 돈다.
  assert.deepEqual(JSON.parse(fs.readFileSync(settings, "utf8")), { model: "x", hooks: { PostToolUse: [FOREIGN] } });
  for (const file of [...mine.map(([, to]) => to), previous]) assert.ok(fs.existsSync(file), `남아야 한다: ${file}`);
  for (const file of first) assert.equal(fs.existsSync(file), false, `지워야 한다: ${file}`);
}));

test("임시 홈에서 돌면 홈 밖을 가리키는 호스트 환경변수를 쓰지 않는다", () => sandbox(({ base, home, cli, env }) => {
  const log = path.join(base, "codex.log"), fake = path.join(base, "codex.mjs"), outside = path.join(base, "outside");
  fs.writeFileSync(fake, `import fs from "node:fs"; fs.appendFileSync(${JSON.stringify(log)}, \`\${process.env.CODEX_HOME}|\${process.argv.slice(2).join(" ")}\n\`); process.exit(1);\n`);
  env.DOTSKILLS_CODEX_BIN = fake;
  const vars = ["CLAUDE_HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "AGY_CONFIG_DIR", "ANTIGRAVITY_CONFIG_DIR", "GEMINI_CONFIG_DIR", "OPENCODE_CONFIG_DIR"];
  for (const name of vars) {
    env[name] = path.join(outside, name);
    fs.mkdirSync(env[name], { recursive: true });
    fs.writeFileSync(path.join(env[name], "hooks.json"), "{}\n");
  }
  const before = tree(outside);
  for (const args of [["install", "--host", "claude,codex,antigravity,opencode,grok"], ["doctor", "--json"], ["disable", "jev"], ["uninstall"]]) {
    const r = cli(...args);
    assert.deepEqual(tree(outside), before, `${args[0]} 이 홈 밖을 고쳤다`);
    for (const name of vars) assert.ok(r.out.includes(name), `${args[0]}: 쓰지 않은 변수를 알린다(${name})`);
    if (args[0] === "install") {
      assert.equal(r.code, 0, r.out);
      for (const rel of [[".claude", "settings.json"], [".codex", "hooks.json"], [".gemini", "config", "hooks.json"]]) assert.ok(fs.existsSync(path.join(home, ...rel)), rel.join("/"));
    }
  }
  const lines = fs.readFileSync(log, "utf8").trim().split("\n");
  assert.ok(lines.some((line) => line.includes("app-server")), "훅 신뢰 단계의 Codex 도 부른다");
  for (const line of lines) assert.equal(line.split("|")[0], path.join(home, ".codex"), line);

  // 홈 안을 가리키는 값은 그대로 쓴다.
  for (const name of vars) delete env[name];
  env.CODEX_HOME = path.join(home, "accounts", "codex");
  assert.equal(cli("install", "--host", "codex").code, 0);
  assert.ok(fs.existsSync(path.join(env.CODEX_HOME, "hooks.json")));
}));

test("프로젝트가 끈 플러그인은 그 프로젝트에서 설치하지 않되, 이미 놓은 전역 설치본은 지우지 않는다", () => sandbox(({ base, home, cli }) => {
  const skill = (name) => fs.existsSync(path.join(home, ".claude", "skills", name, "SKILL.md"));
  const project = path.join(base, "work", ".dotskills", "config.json");
  fs.mkdirSync(path.dirname(project), { recursive: true });
  fs.writeFileSync(project, JSON.stringify({ version: 1, enabledPlugins: { "project-journal": false, "parallel-orchestration": true } }));
  const state = () => JSON.parse(cli("doctor", "--json").stdout).checks.find((item) => item.name === "plugin project-journal").status;
  assert.equal(state(), "off");
  const off = cli("install");
  assert.equal(off.code, 0, off.out);
  assert.deepEqual([skill("project-journal"), skill("maintenance"), skill("parallel-orchestration")], [false, true, false], off.out);
  assert.match(off.out, /enabledPlugins\.parallel-orchestration/, "프로젝트가 켜려 한 것은 무시했다고 알린다");

  fs.rmSync(project);
  assert.equal(cli("install").code, 0);
  assert.equal(skill("project-journal"), true);
  fs.writeFileSync(project, JSON.stringify({ version: 1, enabledPlugins: { "project-journal": false } }));
  const kept = cli("install");
  assert.equal(kept.code, 0, kept.out);
  assert.equal(skill("project-journal"), true, "프로젝트 설정은 다른 프로젝트가 쓰는 설치본을 지우지 못한다");

  fs.writeFileSync(project, "{");
  assert.equal(cli("install").code, 2, "손상된 프로젝트 설정이면 멈춘다");
}));

test("DOTSKILLS_HOME 을 함께 쓰는 두 홈: 한쪽의 disable·uninstall 은 다른 쪽 파일을 지우지 않는다", () => sandbox(({ base, home, settings, cli, env }) => {
  const shared = path.join(base, "shared"), other = path.join(base, "other");
  for (const dir of [".claude", ".codex"]) fs.mkdirSync(path.join(other, dir), { recursive: true });
  env.DOTSKILLS_HOME = shared;
  const as = (dir, ...args) => { env.HOME = env.USERPROFILE = dir; const r = cli(...args); assert.equal(r.code, 0, r.out); return r; };
  // 함께 쓰는 파일: 엔진과 결정 기록 CLI. 설정·상태·기록은 뺀다.
  const engine = () => ({ ...tree(path.join(shared, "bin")), ...tree(path.join(shared, "decision-memory")) });
  as(home, "install");
  const before = tree(home);
  as(other, "install");
  assert.deepEqual(tree(home), before);
  const common = engine();
  assert.ok(Object.keys(common).length > 1);

  as(other, "disable", "maintenance");
  assert.equal(fs.existsSync(path.join(other, ".claude", "skills", "maintenance", "SKILL.md")), false);
  assert.deepEqual(tree(home), before, "disable 이 다른 홈을 고쳤다");
  as(other, "uninstall");
  assert.deepEqual(files(path.join(other, ".claude", "skills")), []);
  assert.deepEqual(tree(home), before, "uninstall 이 다른 홈을 고쳤다");
  assert.deepEqual(engine(), common, "남은 홈이 쓰는 엔진과 결정 기록 CLI 는 남긴다");
  for (const [, file] of fs.readFileSync(settings, "utf8").matchAll(/node \\"([^"\\]+)\\"/g)) assert.ok(fs.existsSync(file), `훅 파일이 없다: ${file}`);
  env.HOME = env.USERPROFILE = other;
  const purge = cli("uninstall", "--purge-data");
  assert.equal(purge.code, 1, "다른 홈이 쓰는 데이터 폴더는 지우지 않는다");
  assert.ok(purge.out.includes(home), purge.out);

  as(home, "uninstall");
  assert.deepEqual(engine(), {}, "마지막 홈이 제거하면 함께 쓰던 파일도 지운다");
}));

/** 두 홈이 데이터 폴더 하나를 쓰는 자리. as(홈, 데이터 폴더 표기)(명령…) */
function sharing(run) {
  sandbox((box) => {
    const { base, home, cli, env } = box, shared = path.join(base, "shared"), other = path.join(base, "other");
    for (const dir of [".claude", ".codex"]) fs.mkdirSync(path.join(other, dir), { recursive: true });
    const as = (dir, dataDir = shared) => (...args) => { Object.assign(env, { HOME: dir, USERPROFILE: dir, DOTSKILLS_HOME: dataDir }); return cli(...args); };
    const ok = (result) => { assert.equal(result.code, 0, result.out); return result; };
    run({ ...box, shared, other, as, ok, a: as(home), b: as(other) });
  });
}

test("다른 홈이 이미 있던 파일을 인수하기만 했어도 --purge-data 를 거절하고 그 홈이 쓰는 파일을 남긴다", () => sharing(({ home, other, shared, ok, a, b }) => {
  // 목록이 없던 옛 판으로 깔린 홈: 설치한 뒤 목록을 지우고 다시 설치하면 모두 preexisting 이 된다.
  ok(a("install"));
  const list = path.join(shared, "state", "install-manifest.json"), entries = () => JSON.parse(fs.readFileSync(list, "utf8"));
  fs.rmSync(list);
  const added = path.join(shared, "decision-memory", "README.md");
  fs.rmSync(added);
  ok(a("install"));
  const onlyAdopted = entries();
  assert.ok(onlyAdopted.preexisting.length > 100);
  fs.writeFileSync(list, JSON.stringify({ ...onlyAdopted, files: [] }));
  fs.rmSync(added);
  const log = path.join(shared, "worklog", "2026-01-01.md");
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.writeFileSync(log, "mine");
  ok(b("install"));
  assert.ok(entries().files.some((item) => item.path === added && item.home === other), "B 가 새로 놓은 공용 파일은 B 의 것으로 적힌다");

  const purge = b("uninstall", "--purge-data");
  assert.equal(purge.code, 1, purge.out);
  assert.ok(purge.out.includes(home), purge.out);
  assert.equal(fs.readFileSync(log, "utf8"), "mine");
  const before = tree(home);
  ok(b("uninstall"));
  assert.deepEqual(tree(home), before);
  assert.ok(fs.existsSync(added), "A 가 쓰는 CLI 의 파일은 남긴다");
  assert.equal(b("uninstall", "--purge-data").code, 1, "제거한 뒤에도 다른 홈이 쓰면 거절한다");
  ok(a("uninstall", "--purge-data"));
  assert.equal(fs.existsSync(shared), false, "마지막 홈은 지울 수 있다");
}));

const swap = (dir) => dir.replace(/[a-z]/gi, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()));
const link = (dir) => { fs.symlinkSync(dir, `${dir}-link`, "junction"); return `${dir}-link`; };
/** 같은 폴더를 다르게 적는 방법들. */
const ALIASES = process.platform === "win32" ? [swap, link] : [link];

test("홈이나 데이터 폴더의 표기(대소문자·링크)가 달라도 함께 쓰는 파일을 일찍 지우지 않는다", () => {
  for (const alias of ALIASES) sharing(({ home, other, shared, as, ok, b }) => {
    fs.mkdirSync(shared);
    const spelled = { home: alias(home), shared: alias(shared) };
    const engine = () => ({ ...tree(path.join(shared, "bin")), ...tree(path.join(shared, "decision-memory")) });
    ok(as(home, spelled.shared)("install"));
    ok(b("install"));
    const homes = () => new Set(JSON.parse(fs.readFileSync(path.join(shared, "state", "install-manifest.json"), "utf8")).files.map((item) => item.home));
    // 같은 홈을 다른 표기로 다시 설치해도 홈이 늘지 않는다.
    ok(as(spelled.home)("install"));
    assert.equal(homes().size, 2, [...homes()].join(" "));
    assert.equal(b("uninstall", "--purge-data").code, 1);
    const before = tree(other), common = engine();
    assert.ok(Object.keys(common).length > 10);
    ok(as(home, spelled.shared)("uninstall"));
    assert.deepEqual(files(path.join(home, ".claude", "skills")), [], "다른 표기로 설치한 자기 파일은 지운다");
    assert.deepEqual(engine(), common, "먼저 설치한 홈이 제거해도 엔진과 CLI 는 남는다");
    assert.deepEqual(tree(other), before);
    ok(as(other, spelled.shared)("uninstall"));
    assert.deepEqual(engine(), {});
  });
});

test("같은 홈을 다른 표기로 이어서 설치해도 등록이 늘지 않고, 제거하면 모든 호스트의 설정이 처음으로 돌아간다", () => {
  for (const alias of ALIASES) for (const aliasFirst of [false, true]) sharing(({ home, as, ok }) => {
    const openCode = path.join(home, ".config", "opencode", "opencode.json"), agy = path.join(home, ".gemini", "config", "hooks.json");
    // 남의 플러그인은 이름·없는 폴더·우리 폴더와 앞부분이 같은 폴더 모두 그대로 남아야 한다.
    const theirs = ["other-plugin", "file:///opt/other-tool", pathToFileURL(path.join(home, ".config", "opencode", "plugins", "context-mode-mine")).href];
    for (const [file, value] of [[openCode, { plugins: theirs }], [agy, {}]]) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); }
    const configs = [path.join(home, ".claude", "settings.json"), path.join(home, ".codex", "hooks.json"), agy, openCode];
    const read = () => configs.map((file, index) => index === 1 && !fs.existsSync(file) ? null : JSON.parse(fs.readFileSync(file, "utf8")));
    const plugins = () => read().at(-1).plugin;
    const commands = () => read().map((value) => (JSON.stringify(value).match(/"command":/g) ?? []).length);
    const spelled = alias(home), [first, second] = aliasFirst ? [spelled, home] : [home, spelled];
    ok(as(first)("install"));
    const registered = plugins().length, hooks = commands();
    assert.ok(registered >= theirs.length + 2, String(plugins()));
    for (const dir of [second, first]) {
      ok(as(dir)("install"));
      assert.equal(plugins().length, registered, plugins().join(" "));
      assert.deepEqual(commands(), hooks);
    }
    // 고치기 전 판이 이미 두 번 등록해 둔 것도 설치 한 번으로 하나가 된다.
    const value = read().at(-1), folder = (dir) => pathToFileURL(path.join(dir, ".config", "opencode", "plugins", "context-mode")).href;
    fs.writeFileSync(openCode, JSON.stringify({ ...value, plugins: [...new Set([...value.plugin, folder(home), folder(spelled)])] }));
    ok(as(first)("install"));
    assert.equal(plugins().length, registered, plugins().join(" "));
    ok(as(second)("uninstall"));
    assert.deepEqual(plugins(), theirs);
    const [claude, codex, antigravity] = read();
    assert.deepEqual(claude, { model: "x", hooks: { PostToolUse: [FOREIGN] } });
    assert.deepEqual([codex, antigravity], [null, {}]);
  });
});

test("함께 쓰는 동안 enable·disable 은 그 홈에만, config.json 은 모든 홈에 적용된다", () => sharing(({ home, other, shared, ok, a, b }) => {
  const config = path.join(shared, "config.json"), overrides = path.join(shared, "state", "homes.json");
  const state = (as, name = "maintenance") => JSON.parse(as("doctor", "--json").stdout).checks.find((item) => item.name === `plugin ${name}`).status;
  const skill = (dir) => fs.existsSync(path.join(dir, ".claude", "skills", "maintenance", "SKILL.md"));
  ok(a("install"));
  ok(b("install"));
  const before = tree(home);
  assert.match(ok(b("disable", "maintenance")).out, /이 홈에만 적용/);
  assert.equal(fs.existsSync(config), false, "공유 설정은 고치지 않는다");
  assert.deepEqual([state(a), state(b)], ["ok", "off"]);
  ok(a("install"));
  ok(b("install"));
  assert.deepEqual([skill(home), skill(other)], [true, false]);
  assert.deepEqual(tree(home), before, "다음 설치에서도 다른 홈의 훅과 스킬이 그대로다");

  // 손으로 고친 공유 설정은 모두에 적용되고, 홈에서 정한 값이 그보다 앞선다.
  ok(b("enable", "maintenance"));
  fs.writeFileSync(config, JSON.stringify({ version: 1, enabledPlugins: { maintenance: false } }));
  assert.deepEqual([state(a), state(b)], ["off", "ok"]);
  ok(a("install"));
  ok(b("install"));
  assert.deepEqual([skill(home), skill(other)], [false, true]);

  // 혼자 남으면 다시 config.json 에 적고, 홈에 따로 적은 값은 지운다.
  ok(a("uninstall"));
  ok(b("disable", "maintenance"));
  assert.equal(JSON.parse(fs.readFileSync(config, "utf8")).enabledPlugins.maintenance, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(overrides, "utf8")).homes, []);
  assert.equal(state(b), "off");

  fs.writeFileSync(overrides, "{");
  assert.equal(b("install").code, 2, "손상된 홈별 설정이면 아무것도 바꾸지 않는다");
}));

test("스킬 폴더에 있던 개인 파일은 첫 설치와 재설치에서 남고, 옛 판이 놓은 파일만 지운다", () => sandbox(({ home, dot, cli }) => {
  // 폴더째 복사하는 플러그인과 공용 배치 엔진을 쓰는 스킬.
  const dirs = ["project-journal", "master-prompt"].map((name) => path.join(home, ".claude", "skills", name));
  const notes = dirs.map((dir) => path.join(dir, "my-notes.txt"));
  for (const file of notes) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, "mine"); }
  const install = () => { const r = cli("install", "--with", "master-prompt"); assert.equal(r.code, 0, r.out); return r; };
  assert.match(install().out, /놓은 파일이 아니라 남김/);
  for (const file of notes) assert.equal(fs.readFileSync(file, "utf8"), "mine", `첫 설치: ${file}`);

  const later = dirs.map((dir) => path.join(dir, "later.txt")), stale = dirs.map((dir) => path.join(dir, "stale.mjs")), edited = path.join(dirs[0], "stale-edited.mjs");
  for (const file of [...later, ...stale, edited]) fs.writeFileSync(file, "x");
  const list = path.join(dot, "state", "install-manifest.json"), manifest = JSON.parse(fs.readFileSync(list, "utf8"));
  const sample = manifest.files.find((item) => item.path === path.join(dirs[0], "SKILL.md"));
  for (const file of [...stale, edited]) manifest.files.push({ ...sample, path: file, sha256: createHash("sha256").update("x").digest("hex") });
  fs.writeFileSync(list, JSON.stringify(manifest));
  fs.writeFileSync(edited, "my edit");
  install();
  for (const file of [...notes, ...later, edited]) assert.ok(fs.existsSync(file), `재설치: ${file}`);
  for (const file of stale) assert.equal(fs.existsSync(file), false, `옛 판의 파일: ${file}`);
  assert.equal(cli("uninstall").code, 0);
  for (const file of [...notes, ...later, edited]) assert.ok(fs.existsSync(file), `제거: ${file}`);
}));

test("maintenance 를 끄면 정리 훅이 모든 호스트에서 빠지고, 다시 설치해도 돌아오지 않는다", () => sandbox(({ home, settings, cli }) => {
  const openCode = path.join(home, ".config", "opencode", "opencode.json"), agy = path.join(home, ".gemini", "config", "hooks.json");
  for (const file of [openCode, agy]) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, "{}"); }
  const configs = [settings, path.join(home, ".codex", "hooks.json"), agy, openCode];
  const cleaning = () => configs.map((file) => (fs.readFileSync(file, "utf8").match(/[\w-]*cleanup[\w.-]*/g) ?? []).length);
  const state = () => JSON.parse(cli("doctor", "--json").stdout).checks.find((item) => item.name === "plugin maintenance").status;
  const install = () => { const r = cli("install"); assert.equal(r.code, 0, r.out); };
  const hookFiles = () => files(path.join(home, ".claude", "hooks")).filter((name) => /worktree|protect-marker|dotskills-config/.test(name));
  install();
  assert.ok(cleaning().every((count) => count > 0), String(cleaning()));
  assert.equal(state(), "ok");
  assert.equal(cli("disable", "maintenance").code, 0);
  for (const step of [() => {}, install, install]) {
    step();
    assert.deepEqual(cleaning(), [0, 0, 0, 0]);
    assert.deepEqual(hookFiles(), []);
    assert.equal(state(), "off");
  }
  assert.ok(JSON.stringify(JSON.parse(fs.readFileSync(settings, "utf8"))).includes("/opt/other-tool/hook.mjs"));
  assert.equal(cli("enable", "maintenance").code, 0);
  install();
  assert.ok(cleaning().every((count) => count > 0), "다시 켜면 돌아온다");
  assert.equal(cli("uninstall").code, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(openCode, "utf8")).plugin ?? [], [], "지운 파일을 부르는 OpenCode 등록을 남기지 않는다");
  assert.deepEqual(files(path.join(path.dirname(openCode), "plugins")), []);
}));

test("설치기를 띄우는 시험은 모두 hostlessEnv 로 환경을 만든다", () => {
  const launches = /spawn(?:Sync)?\([^\n]*"(?:install|cli)\.mjs"/;
  const callers = files(path.join(ROOT, "tests")).filter((name) => name.endsWith(".mjs"))
    .map((name) => [name, fs.readFileSync(path.join(ROOT, "tests", name), "utf8")]).filter(([, text]) => launches.test(text));
  assert.ok(callers.length > 0);
  for (const [name, text] of callers) {
    assert.match(text, /\.\.\.hostlessEnv\(/, name);
    assert.doesNotMatch(text, /\.\.\.process\.env/, name);
  }
});
