// 필수 가드는 작업자에서도 호출하고 자문 훅만 생략한다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { openCodePlugin } from "../scripts/hook-bridge.mjs";
import { hostlessEnv } from "../scripts/lib/hostless-env.mjs";
import { createTempDir, removeTempDir } from "../scripts/lib/tmp-cleanup.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const BRIDGE = path.join(ROOT, "scripts", "hook-bridge.mjs");
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const snapshot = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).filter((name) => fs.statSync(path.join(dir, name)).isFile())
  .map((name) => `${name}\n${fs.readFileSync(path.join(dir, name), "latin1")}`).sort().join("\n");

function fixture(t) {
  const base = createTempDir("dotskills-test-skip-"), home = path.join(base, "home"), work = path.join(base, "work"), dot = path.join(home, ".dotskills");
  t.after(() => removeTempDir(base));
  fs.mkdirSync(path.join(work, ".git"), { recursive: true });
  write(path.join(work, "JOURNAL.md"), "# JOURNAL\n\n## 지금\n- [x] 끝난 일\n- [ ] 일하는 중\n\n## 확정\n\n## 폐기\n");
  write(path.join(work, "package.json"), "{}");
  write(path.join(work, "Cargo.toml"), "[package]\n"); // py-guard 는 Rust 프로젝트에서만 막는다
  write(path.join(work, "src", "big.mjs"), "const x = 1;\n".repeat(900));
  write(path.join(home, ".gortex", "config.yaml"), `repos:\n  - path: ${work}\n`);
  write(path.join(base, "gortex.exe"), "");
  write(path.join(dot, "hooks", "opencode-models-sync.mjs"), `import fs from "node:fs";\nexport const syncOpenCodeProviderModels = async () => fs.writeFileSync(${JSON.stringify(path.join(dot, "synced"))}, "1");\n`);
  const env = { ...hostlessEnv(), HOME: home, USERPROFILE: home, DOTSKILLS_HOME: dot, DOTSKILLS_GORTEX_BIN: path.join(base, "gortex.exe"), DOTSKILLS_GORTEX_NO_SPAWN: "1" };
  for (const name of ["DOTSKILLS_TEST_TMP", "DUALTRACK_CODEX", "BLIND_AUDIT_WORKER", "DOTSKILLS_SKIP_GORTEX", "DOTSKILLS_SKILL_ROUTE", "DM_CLI"]) delete env[name];
  const run = (file, args, input, skip, profile = 'full') => {
    const r = spawnSync(process.execPath, [file, ...args], { env: { ...env, DOTSKILLS_PROFILE: profile, ...(skip ? { DOTSKILLS_SKIP_HOOKS: skip } : {}) }, cwd: work, input: JSON.stringify({ cwd: work, session_id: "s", ...input }), encoding: "utf8", windowsHide: true, timeout: 60000 });
    assert.equal(r.status, 0, `${file}\n${r.stderr}`);
    return r.stdout.trim();
  };
  run(path.join(ROOT, "plugins", "decision-memory", "scripts", "dm.mjs"), ["add", "decision", "--text", "버튼은 파란색", "--scope", "src/"], {});
  return { base, home, work, dot, run };
}

const PYTHON = "python -c 'print(1)'";
const bash = (command) => ({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } });
const edit = (f, event, tool_name) => ({ hook_event_name: event, tool_name, tool_input: { file_path: path.join(f.work, "src", "big.mjs") } });
const hub = (f) => write(path.join(f.work, ".dotskills", "hub.sqlite"), "");
const SILENT = new Set(["", "{}", '{"suppressOutput":true}', '{"context":"","block":""}']);

/** 평소에 글을 내거나 파일을 바꾸는 호출. 등록된 훅 파일마다 하나씩 있어야 한다. */
const CALLS = {
  "blind-audit/on-pre-dispatch": (f) => { write(path.join(f.work, ".dotskills", "audit-profile.json"), JSON.stringify({ active: true, requiredSuites: [{ name: "smoke", cmd: "exit 0" }] })); return bash("git push"); },
  "context-mode/on-opencode-model-sync": () => bash("opencode run hi"),
  "decision-memory/on-session": () => ({ hook_event_name: "SessionStart", source: "startup" }),
  "decision-memory/on-prompt": () => ({ hook_event_name: "UserPromptSubmit", prompt: "앞으로 버튼은 빨간색으로 하자" }),
  "decision-memory/on-pretool": (f) => edit(f, "PreToolUse", "Edit"),
  "decision-memory/on-stop": (f) => {
    f.run(path.join(ROOT, "plugins", "decision-memory", "hooks-handlers", "on-prompt.mjs"), [], { hook_event_name: "UserPromptSubmit", prompt: "앞으로 배포는 항상 알파 서버로 하기로 결정했어" });
    return { hook_event_name: "Stop", last_assistant_message: "알겠습니다" };
  },
  "gortex/on-pretool": (f) => ({ conversationId: "c", toolCall: { name: "read_file", args: { Path: path.join(f.work, "src", "big.mjs") } } }),
  "gortex/on-session-start": () => ({ hook_event_name: "SessionStart" }),
  "jev/on-pre-dispatch": (f) => ({ hook_event_name: "PreToolUse", tool_name: "Agent", transcript_path: path.join(f.home, ".claude", "projects", "s.jsonl"), tool_input: { subagent_type: "general-purpose", prompt: "구현해줘" } }),
  "modular-build/on-write": (f) => edit(f, "PostToolUse", "Write"),
  "project-journal/on-compact": () => ({ hook_event_name: "PostCompact" }),
  "project-journal/on-session-start": () => ({ hook_event_name: "SessionStart" }),
  "project-journal/on-stop": () => ({ hook_event_name: "Stop" }),
  "project-journal/on-tool-use": (f) => edit(f, "PostToolUse", "Write"),
  // 허브는 있는데 엔진이 없으면 막는다.
  "verify-harness/on-hub-pretool": (f) => { hub(f); return edit(f, "PreToolUse", "Edit"); },
  "verify-harness/on-hub-stop": (f) => { hub(f); return { hook_event_name: "Stop", stop_hook_active: false, dotskills_turn_work: [{ name: "Edit", input: { file_path: "src/big.mjs" } }] }; },
  "verify-harness/on-pre-shell-py": () => bash(PYTHON),
  "verify-harness/on-pre-write": (f) => ({ hook_event_name: "PreToolUse", tool_name: "Write", tool_input: { file_path: path.join(f.work, "a.py"), content: "print(1)" } }),
  "verify-harness/on-session-start": () => ({ hook_event_name: "SessionStart" }),
};

test("등록된 훅 파일마다 시험할 호출이 있다", () => {
  const registered = new Set();
  for (const plugin of fs.readdirSync(path.join(ROOT, "plugins"))) {
    const dir = path.join(ROOT, "plugins", plugin, "hooks");
    for (const file of fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith(".json")) : []) {
      for (const [, name] of fs.readFileSync(path.join(dir, file), "utf8").matchAll(/hooks-handlers\/([\w-]+)\.mjs/g)) registered.add(`${plugin}/${name}`);
    }
  }
  assert.deepEqual([...registered].sort(), Object.keys(CALLS).sort());
});

for (const [name, prepare] of Object.entries(CALLS)) {
  test(`DOTSKILLS_SKIP_HOOKS=1: ${name} 의 필수 여부를 따른다`, (t) => {
    const f = fixture(t), [plugin, handler] = name.split("/"), file = path.join(ROOT, "plugins", plugin, "hooks-handlers", `${handler}.mjs`);
    const input = prepare(f), before = snapshot(f.base);
    const skipped = f.run(file, [], input, "1");
    if (name.startsWith("verify-harness/on-pre-") || name === "verify-harness/on-hub-pretool") {
      assert.match(skipped, /deny/);
      assert.equal(skipped, f.run(file, [], input, "0"));
      return;
    }
    assert.ok(SILENT.has(skipped), `건너뛰지 않았다: ${skipped}`);
    assert.ok(snapshot(f.base) === before, "건너뛰지 않았다: 파일을 바꿨다");
    const normal = f.run(file, [], input, "0");
    assert.ok(!SILENT.has(normal) || snapshot(f.base) !== before, `평소에도 아무 일이 없어 시험이 되지 않는 호출이다: ${normal}`);
  });
}

for (const [host, event, target, input] of [
  ["grok", "PreToolUse", "verify-harness/hooks/hooks.json", { toolName: "run_terminal_command", toolInput: { command: PYTHON } }],
  ["antigravity", "PreToolUse", "verify-harness/hooks/hooks.json", { conversationId: "c", toolCall: { name: "run_command", args: { CommandLine: PYTHON } } }],
  ["run", "PreToolUse", "verify-harness/hooks/hooks.json", { tool: "bash", input: { command: PYTHON } }],
  ["claude", "SessionStart", "", { source: "startup" }],
]) {
  test(`DOTSKILLS_SKIP_HOOKS=1: 훅 다리(${host})는 필수 가드를 유지한다`, (t) => {
    const f = fixture(t), args = [host, event, path.join(ROOT, "plugins", target)], before = snapshot(f.base);
    const skipped = f.run(BRIDGE, args, input, "1");
    if (event === "PreToolUse") {
      assert.ok(!SILENT.has(skipped));
      assert.equal(skipped, f.run(BRIDGE, args, input, "0"));
      return;
    }
    assert.ok(SILENT.has(skipped), `건너뛰지 않았다: ${skipped}`);
    assert.ok(snapshot(f.base) === before, "건너뛰지 않았다: 파일을 바꿨다");
    const normal = f.run(BRIDGE, args, input, "0");
    assert.ok(!SILENT.has(normal), `평소에는 답해야 한다: ${normal}`);
  });
}

test("DOTSKILLS_SKIP_HOOKS=1: OpenCode 플러그인은 훅을 하나도 등록하지 않는다", async (t) => {
  const saved = process.env.DOTSKILLS_SKIP_HOOKS;
  t.after(() => { if (saved === undefined) delete process.env.DOTSKILLS_SKIP_HOOKS; else process.env.DOTSKILLS_SKIP_HOOKS = saved; });
  const names = async (value) => {
    process.env.DOTSKILLS_SKIP_HOOKS = value;
    const seen = [], target = { hook: async (name) => { seen.push(name); } };
    const dispose = await openCodePlugin({ id: "x", hooksFile: path.join(ROOT, "plugins", "jev", "hooks", "hooks.json") })
      .setup({ session: target, tool: target, event: { subscribe: async () => { seen.push("subscribe"); return []; } } });
    await dispose?.();
    return seen;
  };
  assert.deepEqual(await names("1"), []);
  assert.ok((await names("0")).length > 3);
});

for (const plugin of ["project-journal","verify-harness","decision-memory","gortex"]) {
  test("direct SessionStart respects worker profile: " + plugin, t => {
    const f = fixture(t);
    const file = path.join(ROOT, "plugins", plugin, "hooks-handlers", plugin === "decision-memory" ? "on-session.mjs" : "on-session-start.mjs");
    const input = {hook_event_name:"SessionStart"};
    for (const profile of ["isolated","minimal"]) assert.ok(SILENT.has(f.run(file, [], input, "0", profile)));
    assert.ok(!SILENT.has(f.run(file, [], input, "0", "full")));
  });
}
