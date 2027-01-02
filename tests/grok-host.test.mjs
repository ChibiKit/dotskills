// 다섯째 호스트 Grok CLI: 임시 홈에 설치해 등록된 명령을 Grok 의 입력 형식으로 돌려 보고, 끄고 지운 뒤 사용자의 설정이 그대로인지 본다.
// 입력 형식은 grok 1.0 에 함께 깔리는 문서(user-guide/10-hooks.md)를 따랐다. 모델은 부르지 않는다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { itemMail, mail } from "../plugins/decision-memory/tests/agent-mail.mjs";
import { grok } from "../scripts/hook-bridge.mjs";
import { ROOT, commandsOf, json, only, overlay, sandbox, write } from "./support/hook-sandbox.mjs";

const TOML = '[cli]\ninstaller = "internal"\n\n[mcp_servers.first]\ncommand = "first-tool"\nargs = ["mcp"]\n\n[mcp_servers.gortex]\ncommand = "gortex"\nargs = ["mcp", "--tools", "compact"]\n';
const MINE = { hooks: { Stop: [{ hooks: [{ type: "command", command: "node /opt/mine/stop.mjs" }] }] } };

const grokSandbox = (run) => sandbox(async (box) => {
  const { at, env, work } = box, hooksFile = at(".grok", "hooks", "dotskills.json"), toml = at(".grok", "config.toml"), other = at(".grok", "hooks", "mine.json");
  write(toml, TOML);
  write(other, MINE);
  const hooks = () => json(hooksFile).hooks;
  /** 등록된 명령 하나를 Grok 처럼 돌린다. 모든 훅에 GROK_HOOK_EVENT 가 있다. */
  const fire = (event, mark, input = {}) => {
    env.GROK_HOOK_EVENT = event;
    try { return box.shell(only(hooks(), event, mark), { hook_event_name: event, session_id: "g1", cwd: work, ...input }); } finally { delete env.GROK_HOOK_EVENT; }
  };
  await run({ ...box, hooksFile, toml, other, hooks, fire });
  assert.equal(fs.readFileSync(toml, "utf8"), TOML, "config.toml(사용자의 MCP 등록)은 언제나 그대로다");
  assert.deepEqual(json(other), MINE, "사용자의 다른 훅 파일도 그대로다");
});

test("Grok: 설치·재설치·doctor·disable·uninstall 이 왕복되고 사용자의 설정은 남는다", () => grokSandbox(({ at, dot, cli, tryCli, hooks, hooksFile }) => {
  write(hooksFile, { hooks: { Stop: [{ hooks: [{ type: "command", command: "node /opt/mine/in-our-file.mjs" }] }] } });
  write(at(".grok", "skills", "my-skill", "SKILL.md"), "mine");
  cli("install", "--host", "grok", "--dry-run");
  assert.equal(commandsOf(hooks(), "PreToolUse").length, 0, "--dry-run 은 쓰지 않는다");
  cli("install", "--with", "task-observer,master-prompt");
  const first = fs.readFileSync(hooksFile, "utf8");
  cli("install", "--with", "task-observer,master-prompt");
  assert.equal(fs.readFileSync(hooksFile, "utf8"), first, "다시 설치해도 늘지 않는다");

  for (const name of ["context-mode", "verify-harness", "blind-audit", "task-observer", "master-prompt"]) assert.ok(fs.existsSync(at(".grok", "skills", name, "SKILL.md")), name);
  for (const event of ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PostCompact", "Stop"]) only(hooks(), event, "decision-memory/hooks/hooks.json");
  // 정규화기가 Read·Grep 으로 읽는 Grok 의 도구가 등록에서 빠지면 개인키 차단이 불리지 않는다.
  const { matcher } = hooks().PreToolUse.find((entry) => entry.hooks.some(({ command }) => command.includes("decision-memory/hooks/hooks.json")));
  for (const name of ["read_file", "hashline_read", "grep", "hashline_grep"]) assert.match(name, new RegExp(`^(?:${matcher})$`));
  for (const name of ["verify-harness", "blind-audit"]) only(hooks(), "PreToolUse", `skills/${name}/hooks/hooks.json`);
  assert.match(only(hooks(), "PostToolUse", " context hook "), / --host grok$/);
  for (const [event, arg] of [["PostToolUse", "post"], ["Stop", "stop"]]) assert.ok(only(hooks(), event, "push-worktree-cleanup.mjs").endsWith(`${arg} --host grok`));
  assert.match(fs.readFileSync(at(".grok", "AGENTS.md"), "utf8"), /--agent grok /);

  // 시험용 엔진은 실행되지 않아 doctor 의 종료 코드는 보지 않는다.
  const check = () => JSON.parse(tryCli("doctor", "--json").stdout).checks.find((item) => item.name === "grok hooks");
  assert.equal(check().status, "ok", check().detail);
  const bridge = path.join(dot, "hooks", "hook-bridge.mjs"), saved = fs.readFileSync(bridge);
  fs.rmSync(bridge);
  assert.equal(check().status, "warn");
  fs.writeFileSync(bridge, saved);
  fs.writeFileSync(hooksFile, "{");
  assert.equal(check().status, "fail");
  assert.equal(tryCli("install").status, 1, "읽지 못하는 훅 파일은 덮어쓰지 않고 알린다");
  assert.equal(fs.readFileSync(hooksFile, "utf8"), "{");
  fs.writeFileSync(hooksFile, first);

  for (const [name, mark] of [["decision-memory", "decision-memory"], ["context-mode", "context-mode"], ["maintenance", "push-worktree-cleanup"], ["blind-audit", "blind-audit"]]) {
    cli("disable", name);
    assert.ok(!fs.readFileSync(hooksFile, "utf8").includes(mark), name);
  }
  only(hooks(), "PreToolUse", "verify-harness");
  cli("uninstall");
  assert.deepEqual(json(hooksFile), { hooks: { Stop: [{ hooks: [{ type: "command", command: "node /opt/mine/in-our-file.mjs" }] }] } });
  assert.deepEqual(fs.readdirSync(at(".grok", "skills")), ["my-skill"]);
  assert.ok(!fs.readFileSync(at(".grok", "AGENTS.md"), "utf8").includes("dotskills"));

  // 우리 훅만 있던 파일은 지운다.
  fs.rmSync(hooksFile);
  cli("install", "--host", "grok");
  assert.ok(fs.existsSync(hooksFile));
  cli("uninstall");
  assert.equal(fs.existsSync(hooksFile), false);
}));

test("Grok: 결정 요약과 관련 결정은 다음 도구 결과에 붙고, 치명 결정과 기록하지 않은 결정은 막는다", () => grokSandbox(({ files, cli, dm, env, work, shell, hooks, fire }) => {
  cli("install");
  dm("add", "decision", "--text", "배포서버는 알파다", "--grade", "critical");
  const mark = "decision-memory/hooks/hooks.json", after = (input) => fire("PostToolUse", mark, { tool_name: "read_file", tool_input: {}, ...input });

  assert.deepEqual(after(), {}, "전할 것이 없으면 조용하다");
  assert.deepEqual(fire("SessionStart", mark, { source: "new" }), {}, "Grok 이 버리는 자리에는 내지 않는다");
  const brief = after().hookSpecificOutput;
  assert.equal(brief.hookEventName, "PostToolUse");
  assert.match(brief.additionalContext, /알파/);
  assert.deepEqual(after(), {}, "한 번만 전한다");

  // Claude 설정에 등록된 같은 훅을 Grok 이 먼저 돌려도, 전하지 못할 결정을 전했다고 적지 않는다.
  const prompt = { prompt: "앞으로 배포서버 하나로 하자" };
  env.GROK_HOOK_EVENT = "UserPromptSubmit";
  assert.deepEqual(shell(only(json(files.settings).hooks, "UserPromptSubmit", "decision-memory"), { session_id: "g1", cwd: work, ...prompt }), {});
  delete env.GROK_HOOK_EVENT;
  assert.deepEqual(fire("UserPromptSubmit", mark, prompt), {});
  assert.deepEqual(after({ session_id: "g2" }), {}, "다른 세션에는 전하지 않는다");
  assert.deepEqual(after({ agent_id: "child" }), {}, "하위 에이전트가 가져가지 않는다");
  assert.match(after().hookSpecificOutput.additionalContext, /알파/);

  for (const [session, tool_name, tool_input] of [["e1", "search_replace", { file_path: "a.txt" }], ["e2", "write", { filePath: "a.txt", content: "" }], ["e3", "StrReplace", { path: "a.txt" }], ["e4", "spawn_subagent", { prompt: "x" }]]) {
    const call = { session_id: session, tool_name, tool_input }, denied = fire("PreToolUse", mark, call).hookSpecificOutput;
    assert.equal(denied?.permissionDecision, "deny", tool_name);
    assert.match(denied.permissionDecisionReason, /알파/);
    assert.deepEqual(fire("PreToolUse", mark, call), {}, "읽은 뒤에는 allow 를 적지 않고 통과시킨다");
  }

  assert.deepEqual(fire("Stop", mark, { reason: "session_end" }), {}, "세션이 끝날 때의 Stop 은 이어서 시키지 않는다");
  const stop = fire("Stop", mark, { reason: "end_turn", last_assistant_message: "알겠습니다" });
  assert.equal(stop.decision, "block");
  assert.match(stop.reason, /dm\.mjs/);
  dm("add", "decision", "--text", "배포서버는 하나만 쓴다");
  assert.deepEqual(fire("Stop", mark, { reason: "end_turn" }), {}, "기록하면 통과한다");

  // 에이전트 메일의 인용으로는 막지 않고, 소유자가 항목에 쓴 정정은 막는다.
  for (const [prompt, decision] of [[mail({ from: "STRUCTWORKER_1 (structworker_1)", body: "정정 #1 반영, 앞으로 금지" }), undefined], [itemMail("그 서버는 건드리지 마"), "block"]]) {
    fire("UserPromptSubmit", mark, { session_id: "m1", prompt });
    assert.equal(fire("Stop", mark, { session_id: "m1", reason: "end_turn", last_assistant_message: "확인했습니다" }).decision, decision);
  }

  fire("PostCompact", mark);
  assert.match(after().hookSpecificOutput.additionalContext, /하나만/);
  assert.equal(commandsOf(hooks(), "PostToolUse").filter((command) => command.includes(mark)).length, 1);
}));

test("Grok: 로컬 플러그인(답변 언어)이 돌고, 설정에서 빼면 사라진다", () => grokSandbox(({ at, dot, cli, useLocal, hooks, hooksFile, fire }) => {
  overlay(dot);
  useLocal("korean-reply");
  cli("install", "--host", "grok");
  assert.ok(fs.existsSync(at(".grok", "skills", "korean-reply", "SKILL.md")));
  const mark = "skills/korean-reply/hooks/hooks.json";
  assert.deepEqual(fire("UserPromptSubmit", mark, { prompt: "hi" }), {});
  fire("UserPromptSubmit", mark, { prompt: "hi again" });
  assert.equal(fire("PostToolUse", mark, { tool_name: "grep" }).hookSpecificOutput.additionalContext, "규칙: 한국어로 답한다", "같은 글은 한 번만 붙인다");
  assert.deepEqual(fire("Stop", mark, { reason: "end_turn", lastAssistantMessage: "All done." }), { decision: "block", reason: "한국어로 다시 쓰십시오" });
  assert.deepEqual(fire("Stop", mark, { reason: "end_turn", last_assistant_message: "끝났습니다." }), {});
  useLocal();
  cli("install", "--host", "grok");
  assert.ok(!fs.readFileSync(hooksFile, "utf8").includes("korean-reply"));
  assert.equal(fs.existsSync(at(".grok", "skills", "korean-reply")), false);
  only(hooks(), "Stop", "decision-memory");
}));

test("Grok: 가드는 Grok 의 도구 이름과 입력 칸으로도 막고, 긴 글은 나누어 전하며, 막은 프롬프트는 막는다", () => grokSandbox(({ dot, cli, useLocal, work, fire }) => {
  const dir = path.join(dot, "local-plugins", "long");
  write(path.join(dir, "SKILL.md"), "---\nname: long\n---\n");
  write(path.join(dir, "hooks", "hooks.json"), { hooks: {
    SessionStart: ["a", "b"].map((letter) => ({ hooks: [{ type: "command", command: `node -e "console.log('${letter}'.repeat(6000))"` }] })),
    UserPromptSubmit: [{ hooks: [{ type: "command", command: `node -e "console.error('안 됩니다');process.exit(2)"` }] }],
  } });
  useLocal("long");
  cli("install", "--host", "grok");
  write(path.join(work, "package.json"), "{}");
  const write_ = (tool_name, tool_input) => fire("PreToolUse", "skills/verify-harness/", { tool_name, tool_input }).hookSpecificOutput?.permissionDecision;
  const secret = `const key = "${"sk-" + "a1B2c3D4".repeat(5)}";\n`;
  assert.equal(write_("write", { filePath: "a.js", content: secret }), "deny");
  assert.equal(write_("Write", { path: "a.js", contents: secret }), "deny");
  assert.equal(write_("search_replace", { file_path: "a.js", old_string: "x", new_string: secret }), "deny");
  assert.equal(write_("search_replace", { file_path: "a.js", old_string: "x", new_string: "const key = 1;" }), undefined);

  assert.deepEqual(fire("UserPromptSubmit", "skills/long/", { prompt: "x" }), { decision: "block", reason: "안 됩니다" });
  fire("SessionStart", "skills/long/");
  const parts = [1, 2].map(() => fire("PostToolUse", "skills/long/", { tool_name: "grep" }).hookSpecificOutput.additionalContext);
  assert.ok(parts.every((text) => text.length <= 10_000), "Grok 은 10,000자에서 자른다");
  assert.ok(parts.join("").includes("a".repeat(6000)) && parts.join("").includes("b".repeat(6000)));
}));

test("Grok: jev 난이도 가드가 셸 명령을 Grok 의 이름으로도 알아본다", async () => {
  const run = (command) => grok("PreToolUse", path.join(ROOT, "plugins", "jev", "hooks", "hooks.json"), { session_id: "g1", cwd: ROOT, tool_name: "run_terminal_command", tool_input: { command } });
  const saved = process.env.GROK_HOOK_EVENT;
  process.env.GROK_HOOK_EVENT = "PreToolUse";
  try {
    assert.match((await run('codex exec "구현"')).hookSpecificOutput?.permissionDecisionReason ?? "", /과제 id/);
    assert.deepEqual(await run("git status"), {}, "평범한 명령은 막지 않는다");
  } finally { if (saved === undefined) delete process.env.GROK_HOOK_EVENT; else process.env.GROK_HOOK_EVENT = saved; }
});

test("Grok: GROK_HOME 을 따르고, 홈 밖을 가리키면 쓰지 않는다", () => grokSandbox(({ base, at, env, cli }) => {
  env.GROK_HOME = at("grok-home");
  cli("install", "--host", "grok");
  assert.ok(fs.existsSync(at("grok-home", "hooks", "dotskills.json")));
  assert.equal(fs.existsSync(at(".grok", "skills")), false);
  cli("uninstall");
  assert.equal(fs.existsSync(at("grok-home", "hooks", "dotskills.json")), false);
  env.GROK_HOME = path.join(base, "outside");
  cli("install", "--host", "grok");
  assert.equal(fs.existsSync(env.GROK_HOME), false, "임시 홈에서 진짜 설정을 고치지 않는다");
  delete env.GROK_HOME;
}));
