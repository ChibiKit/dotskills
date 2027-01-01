// 다리가 우리 훅을 새 프로세스로 띄우지 않고 직접 불러오는지, 세션 시작이 호스트마다 한 프로세스로 끝나는지 센다.
import { createHash } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { openCodePlugin, runHooks } from "../scripts/hook-bridge.mjs";
import { disableCodexPlugins } from "../scripts/lib/codex-homes.mjs";
import { ROOT, commandsOf, json, only, sandbox, write } from "./support/hook-sandbox.mjs";

const COUNTER = path.join(ROOT, "tests", "support", "count-spawns.cjs").replaceAll("\\", "/");
const BRIDGE = path.join(ROOT, "scripts", "hook-bridge.mjs");
const hooksOf = (name) => path.join(ROOT, "plugins", name, "hooks", "hooks.json");

/** run 이 도는 동안 뜬 프로세스들. */
function counted(env, log, run) {
  fs.rmSync(log, { force: true });
  Object.assign(env, { SPAWN_LOG: log, NODE_OPTIONS: `--require "${COUNTER}"` });
  try { return { result: run(), spawned: fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : [] }; }
  finally { delete env.SPAWN_LOG; delete env.NODE_OPTIONS; }
}
const nodes = (spawned) => spawned.filter((line) => line.startsWith("node\t"));

test("Grok 과 Antigravity 의 훅은 다리 프로세스 하나로 끝난다", () => sandbox(({ base, dot, env, work, cli, dm, shell, at, files }) => {
  fs.mkdirSync(at(".grok"), { recursive: true });   // 설치기가 이 PC 의 PATH 와 상관없이 Grok 을 찾게 한다
  cli("install");
  dm("add", "decision", "--text", "배포서버는 알파다");
  const log = path.join(base, "spawn.log"), grok = json(at(".grok", "hooks", "dotskills.json")).hooks, agy = json(files.agy)["dotskills-decision-memory"];
  const call = { hook_event_name: "PreToolUse", session_id: "s", cwd: work, tool_name: "search_replace", tool_input: { file_path: "a.txt", new_string: "x" } };
  for (const [command, input] of [
    [only(grok, "PreToolUse", "decision-memory/hooks/hooks.json"), call],
    [only(grok, "PreToolUse", "verify-harness/hooks/hooks.json"), call],
    [only(grok, "PreToolUse", "blind-audit/hooks/hooks.json"), { ...call, tool_name: "run_terminal_command", tool_input: { command: "ls" } }],
    [only(grok, "SessionStart", "decision-memory/hooks/hooks.json"), call],
    [only(agy, "PreToolUse", "hook-bridge.mjs"), { conversationId: "c", cwd: work, toolCall: { name: "write_to_file", args: { TargetFile: "a.txt" } } }],
    [only(agy, "Stop", "hook-bridge.mjs"), { conversationId: "c", cwd: work, terminationReason: "NO_TOOL_CALL" }],
  ]) {
    const { spawned } = counted(env, log, () => shell(command, input));
    assert.equal(nodes(spawned).length, 1, `${command}\n${spawned.join("\n")}`);
  }
}));

test("Claude 의 세션 시작은 node 하나로 모든 플러그인의 글을 내고, 끈 플러그인은 빠진다", () => sandbox(({ base, dot, env, work, cli, dm, shell, files, at }) => {
  cli("install");
  dm("add", "decision", "--text", "배포서버는 알파다");
  write(path.join(work, "JOURNAL.md"), "# JOURNAL\n\n## 지금\n- [ ] 일하는 중\n\n## 확정\n\n## 폐기\n");
  const start = commandsOf(json(files.settings).hooks, "SessionStart");
  assert.equal(start.length, 1, start.join("\n"));
  for (const name of ["project-journal", "verify-harness", "maintenance"]) {
    const file = at(".claude", "skills", name, "hooks", "hooks.json");
    assert.ok(!fs.existsSync(file) || !json(file).hooks.SessionStart, `${name} 이 따로 또 돌면 안 된다`);
  }
  const { result, spawned } = counted(env, path.join(base, "spawn.log"), () => shell(start[0], { hook_event_name: "SessionStart", source: "startup", session_id: "s", cwd: work }));
  // 하루 한 번 도는 백업은 훅과 떨어져 돈다.
  const own = nodes(spawned).filter((line) => !line.includes("dm-maintain"));
  assert.equal(own.length, 1, spawned.join("\n"));
  assert.ok(spawned.some((line) => line.startsWith("other") && line.endsWith("tmp-clean --auto")), "엔진은 중간 node 없이 바로 띄운다");
  const text = result.hookSpecificOutput.additionalContext;
  assert.equal(result.hookSpecificOutput.hookEventName, "SessionStart");
  assert.equal(text.match(/배포서버는 알파다/g).length, 1, "결정 요약은 한 번만 싣는다");
  assert.match(text, /일하는 중/);
  assert.match(text, /\[verify-harness v/);

  const run = () => shell(start[0], { hook_event_name: "SessionStart", source: "startup", session_id: "s2", cwd: work }).hookSpecificOutput?.additionalContext ?? "";
  write(files.settings, { ...json(files.settings), enabledPlugins: { "verify-harness@skills-dir": false } });
  assert.doesNotMatch(run(), /verify-harness v/, "Claude 에서 끈 플러그인");
  cli("disable", "project-journal");
  assert.doesNotMatch(run(), /일하는 중/);
  assert.match(run(), /알파/, "하나를 꺼도 나머지는 남는다");
  cli("uninstall");
  assert.deepEqual(commandsOf(json(files.settings).hooks, "SessionStart"), []);
}));

test("Codex 의 세션 시작은 켜 둔 플러그인의 가장 새 판만 부른다", () => sandbox(({ dot, env, work, cli, shell, files, at }) => {
  const cache = at(".codex", "plugins", "cache", "dotskills");
  for (const [name, version, text] of [["project-journal", "1.9.0", "옛 판"], ["project-journal", "1.10.0", "새 판"], ["gortex", "1.0.0", "꺼 둔 것"]]) {
    write(path.join(cache, name, version, "hooks", "session-start.json"), { hooks: { SessionStart: [{ hooks: [{ type: "command", command: `node -e "console.log('${text}')"` }] }] } });
  }
  fs.appendFileSync(files.toml, '\n[plugins."project-journal@dotskills"]\nenabled = true\n');
  cli("install", "--host", "codex");
  const start = commandsOf(json(files.codex).hooks, "SessionStart");
  assert.equal(start.length, 1, start.join("\n"));
  // 설치기는 캐시에 있는 플러그인을 켠다. 그 뒤에 사용자가 끈 것이다.
  write(files.toml, disableCodexPlugins(fs.readFileSync(files.toml, "utf8"), new Set(["gortex"])));
  assert.equal(shell(start[0], { session_id: "s", cwd: work }).hookSpecificOutput.additionalContext, "새 판");
  assert.match(fs.readFileSync(files.toml, "utf8"), /SessionStart:0:0"\]\ntrusted_hash/i, "새 명령을 신뢰해 두었다");
}));

test("세션 시작 글이 호스트의 상한을 넘으면 줄 끝에서 자른다", () => sandbox(({ dot, work, env, at }) => {
  const skills = at(".claude", "skills");
  write(path.join(skills, "project-journal", "hooks", "session-start.json"), { hooks: { SessionStart: [{ hooks: [{ type: "command", command: `node -e "console.log('가나다\\n'.repeat(5000))"` }] }] } });
  const r = spawnSync(process.execPath, [BRIDGE, "claude", "SessionStart", skills], { env, cwd: work, input: "{}", encoding: "utf8" });
  const text = JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
  assert.ok(text.length <= 9_800 && text.length > 9_000, String(text.length));
  assert.ok(text.endsWith("가나다"));
}));

test("handle 을 내보내지 않는 남의 훅은 불러오지 않고 전처럼 따로 띄운다", () => sandbox(async ({ base }) => {
  const dir = path.join(base, "theirs"), hooks = path.join(dir, "hooks", "hooks.json");
  write(hooks, { hooks: { Stop: [{ hooks: [{ type: "command", command: 'node "${CLAUDE_PLUGIN_ROOT}/h.mjs"' }] }] } });
  write(path.join(dir, "h.mjs"), 'globalThis.imported = true;\nconsole.log(JSON.stringify({ decision: "block", reason: `pid ${process.pid}` }));\n');
  const { block } = await runHooks(hooks, "Stop", {});
  assert.match(block, /^pid \d+$/);
  assert.notEqual(block, `pid ${process.pid}`);
  assert.equal(globalThis.imported, undefined);
}));

test("불러온 훅이 던지거나 오래 걸려도 다른 훅의 결과는 남는다", () => sandbox(async ({ base }) => {
  const dir = path.join(base, "ours"), hooks = path.join(dir, "hooks", "hooks.json"), entry = (name) => ({ type: "command", command: `node "\${CLAUDE_PLUGIN_ROOT}/${name}.mjs"`, timeout: 1 });
  write(hooks, { hooks: { Stop: [{ hooks: ["throws", "hangs", "fine"].map(entry) }] } });
  write(path.join(dir, "throws.mjs"), 'export async function handle() { throw new Error("x"); }\n');
  write(path.join(dir, "hangs.mjs"), "export const handle = () => new Promise(() => {});\n");
  write(path.join(dir, "fine.mjs"), 'export const handle = (input) => ({ decision: "block", reason: `${input.hook_event_name} ${process.pid}` });\n');
  assert.deepEqual(await runHooks(hooks, "Stop", {}), { context: "", block: `Stop ${process.pid}` });
}));

test("OpenCode: 볼 필요가 없는 도구 호출은 디스크도 프로세스도 쓰지 않고 1ms 안에 지나간다", async () => {
  const hooks = {}, target = { hook: async (name, handle) => { hooks[name] = handle; } };
  await openCodePlugin({ id: "t", hooksFile: hooksOf("decision-memory") }).setup({ location: { directory: ROOT }, tool: target, session: { ...target, get: async () => null } });
  const before = hooks["execute.before"];
  await before({ sessionID: "s", tool: "read", input: {} });
  await before({ sessionID: "s", tool: "bash", input: { command: "ls" } });
  const { default: rawFs } = await import("node:fs"), touched = [], saved = {};
  for (const name of ["readFileSync", "statSync", "existsSync", "openSync"]) { saved[name] = rawFs[name]; rawFs[name] = (...args) => { touched.push(name); return saved[name](...args); }; }
  const times = [];
  try {
    for (let i = 0; i < 200; i++) for (const [tool, input] of [["read", { filePath: "a" }], ["bash", { command: "git status" }]]) {
      const at = performance.now();
      await before({ sessionID: "s", tool, input });
      times.push(performance.now() - at);
    }
  } finally { Object.assign(rawFs, saved); }
  assert.deepEqual(touched, []);
  const median = times.sort((a, b) => a - b)[times.length >> 1];
  assert.ok(median < 1, `${median} ms`);
});

test("설치기가 Codex 의 hooks.json 에 적은 결과 요약·결정·세션 시작 훅은 신뢰까지 등록된다", () => sandbox(({ cli, files }) => {
  cli("install", "--host", "codex");
  const toml = fs.readFileSync(files.toml, "utf8"), untrusted = [];
  for (const [event, groups] of Object.entries(json(files.codex).hooks)) groups.forEach(({ hooks }, i) => hooks.forEach((hook, j) => {
    const key = JSON.stringify(`${files.codex}:${event}:${i}:${j}`), hash = createHash("sha256").update(JSON.stringify(hook)).digest("hex");
    if (!toml.includes(`[hooks.state.${key}]\ntrusted_hash = "${hash}"`)) untrusted.push(`${event} ${hook.command}`);
  }));
  assert.ok(commandsOf(json(files.codex).hooks, "PostToolUse").some((command) => command.includes("context hook")));
  // push-worktree-cleanup 의 두 훅은 전부터 신뢰 대상에 넣지 않았다. 워크트리를 지우는 훅이라 여기서 함께 바꾸지 않는다.
  assert.deepEqual(untrusted.filter((line) => !line.includes("push-worktree-cleanup.mjs")), [], "신뢰하지 않은 훅은 Codex 가 돌리지 않는다");
}));

test("엔진을 부르는 명령은 셸도 node 도 거치지 않는다", () => sandbox(({ base, env, work, cli, at, files }) => {
  fs.mkdirSync(at(".grok"), { recursive: true });   // 설치기가 이 PC 의 PATH 와 상관없이 Grok 을 찾게 한다
  cli("install");
  const engine = /\.dotskills\/bin\/dotskills(?:\.exe)?"? context hook --host (\w+)$/;
  for (const [file, host] of [[files.settings, "claude"], [files.codex, "codex"], [at(".grok", "hooks", "dotskills.json"), "grok"]]) {
    const found = commandsOf(json(file).hooks, "PostToolUse").map((command) => engine.exec(command)?.[1]).filter(Boolean);
    assert.deepEqual(found, [host], file);
  }
  assert.ok(commandsOf(json(files.agy)["dotskills-context-mode"], "PostToolUse").some((command) => command.endsWith("context hook --host antigravity")));
  assert.match(fs.readFileSync(at(".config", "opencode", "plugins", "context-mode", "index.js"), "utf8"), /spawnSync\(ENGINE, \["context", "hook", "--host", "opencode"\]/);
  assert.ok(!["settings", "codex", "agy"].some((name) => fs.readFileSync(files[name], "utf8").includes("on-post-tool.mjs")));
  cli("disable", "context-mode");
  assert.ok(!["settings", "codex", "agy"].some((name) => fs.readFileSync(files[name], "utf8").includes("context hook")));
}));
