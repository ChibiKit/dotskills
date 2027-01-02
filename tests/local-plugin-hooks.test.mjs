// 로컬 플러그인의 훅이 어떤 꼴이어도 설치가 끝까지 가고, 한 번만 등록되며, 빼면 남지 않는지 본다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { antigravity } from "../scripts/hook-bridge.mjs";
import { installPluginHooks } from "../scripts/lib/plugin-hooks-install.mjs";
import { commandsOf, json, node, only, overlay, ROOT, sandbox, write } from "./support/hook-sandbox.mjs";

const run = (command, more = {}) => ({ hooks: [{ type: "command", command, ...more }] });
function plugin(dot, name, hooks, files = {}) {
  const dir = path.join(dot, "local-plugins", name);
  write(path.join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: d\n---\n`);
  write(path.join(dir, ".claude-plugin", "plugin.json"), { name, version: "1.0.0" });
  if (hooks) write(path.join(dir, "hooks", "hooks.json"), { hooks });
  for (const [file, text] of Object.entries(files)) write(path.join(dir, file), text);
  return dir;
}
const recordsOf = (dot, name) => json(path.join(dot, "state", "install-manifest.json")).hooks.filter((item) => item.plugin === name);

test("명령이 아닌 훅과 형식이 다른 이벤트는 알리고 넘어간다. 나머지 훅과 다음 플러그인은 그대로 등록된다", () => sandbox(async ({ dot, files, at, cli, useLocal, work }) => {
  plugin(dot, "mixed", {
    Stop: [{ hooks: [{ type: "prompt", prompt: "check" }, { type: "command", command: "echo ok", timeout: "길게" }] }],
    PreToolUse: [{ hooks: [{ type: "http", url: "http://localhost/x" }] }, null, { matcher: "Bash" }],
    SessionStart: { hooks: [] },
    UserPromptSubmit: [{ hooks: [{ type: "command" }] }],
  });
  overlay(dot);
  useLocal("mixed", "korean-reply");
  const out = cli("install");
  assert.match(out, /알림: mixed 의 훅 가운데 명령이 아닌 것은 .*Stop\(type: prompt\).*PreToolUse\(type: http\).*SessionStart\(배열이 아님\).*UserPromptSubmit\(command 가 없음\)/);
  const codex = json(files.codex).hooks;
  assert.deepEqual(commandsOf(codex, "Stop").filter((command) => command === "echo ok"), ["echo ok"]);
  only(codex, "Stop", "skills/korean-reply/");
  const agy = json(files.agy);
  assert.deepEqual(Object.keys(agy["dotskills-mixed"]), ["Stop"]);
  assert.equal(agy["dotskills-mixed"].Stop[0].timeout, 35);
  assert.ok(agy["dotskills-korean-reply"]);
  // 다리는 원본 hooks.json 을 읽으므로 같은 값을 만나도 넘어져서는 안 된다.
  const hooksFile = at(".gemini", "config", "skills", "mixed", "hooks", "hooks.json");
  for (const event of ["SessionStart", "PreInvocation", "PreToolUse", "Stop"]) assert.deepEqual(await antigravity(event, hooksFile, { cwd: work, toolCall: { name: "run_command" } }), {}, event);

  useLocal("korean-reply");
  cli("install");
  for (const skill of [[".claude"], [".codex"], [".gemini", "config"], [".config", "opencode"]]) assert.equal(fs.existsSync(at(...skill, "skills", "mixed")), false, skill.join("/"));
  assert.ok(!commandsOf(json(files.codex).hooks, "Stop").includes("echo ok"));
}));

test("한 플러그인에서 예상 못 한 오류가 나도 다음 플러그인은 등록된다", () => sandbox(async ({ home, dot, files, env }) => {
  const dir = overlay(dot);
  fs.rmSync(files.toml);
  fs.mkdirSync(files.toml); // 파일이어야 할 자리가 폴더라 읽다가 넘어진다
  const result = installPluginHooks({ root: ROOT, home, env, plugins: [{ name: "korean-reply", dir, local: true }, { name: "decision-memory", dir: path.join(ROOT, "plugins", "decision-memory") }] });
  assert.equal(result.ok, false);
  assert.match(result.notes.join("\n"), /오류: korean-reply 의 훅을 등록하지 못했습니다/);
  only(json(files.codex).hooks, "Stop", "decision-memory/");
}));

test("바깥에 CARGO_TARGET_DIR 이 있어도 엔진은 시험마다 자기 홈 안에서 빌드한다", async () => {
  const saved = process.env.CARGO_TARGET_DIR;
  try {
    await sandbox(async ({ base }) => {
      // 함께 도는 시험이 같은 폴더의 산출물을 지우면 설치가 ENOENT 로 멈춘다.
      const shared = path.join(base, "shared-target");
      process.env.CARGO_TARGET_DIR = shared;
      await sandbox(async ({ dot, cli }) => {
        cli("install");
        assert.ok(fs.existsSync(path.join(dot, "build", "engine", "release")));
      });
      assert.equal(fs.existsSync(shared), false);
    });
  } finally { if (saved === undefined) delete process.env.CARGO_TARGET_DIR; else process.env.CARGO_TARGET_DIR = saved; }
});

test("명령 꼴이 어떻든 다시 설치해도 한 번만 등록되고, 설정에서 빼거나 제거하면 우리 것만 사라진다", () => sandbox(async ({ dot, files, cli, useLocal }) => {
  write(files.codex, { hooks: { Stop: [run("echo mine"), run("echo shared")] } });
  plugin(dot, "quoted", {
    UserPromptSubmit: [run('node "${CLAUDE_PLUGIN_ROOT}"/hooks-handlers/p.mjs'), run("node ${CLAUDE_PLUGIN_ROOT}/hooks-handlers/p.mjs")],
    Stop: [run("echo one"), run("echo two"), run("echo shared"), { matcher: "x", ...run("echo three") }],
  }, { "hooks-handlers/p.mjs": "" });
  const ours = (event) => commandsOf(json(files.codex).hooks ?? {}, event).filter((command) => !/decision-memory|push-worktree-cleanup|verify-harness/.test(command));
  const installed = { UserPromptSubmit: 2, Stop: ["echo mine", "echo shared", "echo one", "echo two", "echo three"] };
  const check = (label) => {
    assert.equal(ours("UserPromptSubmit").length, installed.UserPromptSubmit, label);
    assert.deepEqual(ours("Stop"), installed.Stop, label);
  };
  useLocal("quoted");
  for (const round of ["1회", "2회", "3회"]) { cli("install"); check(round); }
  assert.deepEqual(recordsOf(dot, "quoted").filter((item) => item.event === "Stop" && item.file === files.codex).map((item) => item.command), ["echo one", "echo two", "echo three"]);

  // 원본에서 명령을 바꾸면 옛 명령은 빠진다.
  plugin(dot, "quoted", { Stop: [run("echo two"), run("echo four")] });
  cli("install");
  assert.deepEqual(ours("Stop"), ["echo mine", "echo shared", "echo two", "echo four"]);
  assert.deepEqual(ours("UserPromptSubmit"), []);

  useLocal();
  cli("install");
  assert.deepEqual(ours("Stop"), ["echo mine", "echo shared"]);
  assert.deepEqual(recordsOf(dot, "quoted"), []);

  useLocal("quoted");
  cli("install");
  assert.equal(ours("Stop").length, 4);
  cli("uninstall");
  assert.deepEqual(ours("Stop"), ["echo mine", "echo shared"]);
}));

test("훅 폴더를 없애면 옛 등록이 빠지고, 훅이 빈 이벤트는 등록하지 않는다", () => sandbox(async ({ dot, files, at, cli, useLocal }) => {
  const dir = plugin(dot, "notes", { Stop: [], UserPromptSubmit: [run(node("p"))] }, { "hooks-handlers/p.mjs": "" });
  useLocal("notes");
  cli("install");
  assert.deepEqual(Object.keys(json(files.agy)["dotskills-notes"]), ["PreInvocation"]);
  assert.ok(!fs.readFileSync(files.agy, "utf8").includes("null"));
  const folder = at(".config", "opencode", "plugins", "dotskills-notes");
  assert.ok(fs.existsSync(folder));

  fs.rmSync(path.join(dir, "hooks"), { recursive: true });
  cli("install");
  assert.ok(!["codex", "agy", "openCode"].some((name) => fs.readFileSync(files[name], "utf8").includes("notes")));
  assert.equal(fs.existsSync(folder), false);
  assert.ok(json(files.openCode).plugins.includes("file:///opt/other"));
  assert.deepEqual(recordsOf(dot, "notes"), []);
  assert.ok(fs.existsSync(at(".codex", "skills", "notes", "SKILL.md")), "스킬은 그대로 쓴다");
}));

test("같은 자리에 있던 사용자 스킬은 보관한 뒤 덮어쓰고, 빼면 우리 것만 지운다", () => sandbox(async ({ dot, at, cli, useLocal }) => {
  const skill = at(".claude", "skills", "myskill"), kept = path.join(dot, "state", "disabled");
  const stored = () => (fs.existsSync(kept) ? fs.readdirSync(kept, { recursive: true, withFileTypes: true }).filter((item) => item.isFile()).map((item) => path.join(item.parentPath, item.name)) : []);
  write(path.join(skill, "SKILL.md"), "내가 쓴 스킬");
  write(path.join(skill, "keep.txt"), "k");
  const dir = plugin(dot, "myskill");
  useLocal("myskill");
  assert.match(cli("install", "--dry-run"), /파일 1개를 보관하고 덮어씀/);
  assert.deepEqual([stored(), fs.readFileSync(path.join(skill, "SKILL.md"), "utf8")], [[], "내가 쓴 스킬"]);

  assert.match(cli("install"), /myskill: .*파일 1개를 보관하고 덮어씀/);
  assert.equal(stored().length, 1);
  assert.ok(stored()[0].endsWith(path.join(".claude", "skills", "myskill", "SKILL.md")));
  assert.equal(fs.readFileSync(stored()[0], "utf8"), "내가 쓴 스킬");
  assert.match(fs.readFileSync(path.join(skill, "SKILL.md"), "utf8"), /name: myskill/);

  // 우리가 놓은 그대로면 새 판으로 바꿀 때 보관하지 않는다. 놓은 뒤에 고친 것은 보관한다.
  fs.appendFileSync(path.join(dir, "SKILL.md"), "새 판\n");
  cli("install");
  assert.equal(stored().length, 1);
  write(path.join(skill, "SKILL.md"), "놓은 뒤에 고침");
  cli("install");
  assert.deepEqual(stored().map((file) => fs.readFileSync(file, "utf8")).sort(), ["내가 쓴 스킬", "놓은 뒤에 고침"].sort());

  useLocal();
  cli("install");
  assert.deepEqual(fs.readdirSync(skill), ["keep.txt"]);
}));
