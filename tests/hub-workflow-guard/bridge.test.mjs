// 다리: Antigravity·Grok·OpenCode 의 이름과 답의 꼴. 훅이 답하지 못한 것이 통과로 사라지지 않는지도 본다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { openCodePlugin } from "../../scripts/hook-bridge.mjs";
import { BRIDGE, DENY, HOOKS, PLUGIN, fixture, lineOf, reasonOf, write } from "./support.mjs";

const REASON = DENY.out.vars.message;
const bridge = (f, host, event, input, extra) => f.run(BRIDGE, [host, event, HOOKS], input, extra);
const agyTranscript = (f) => write(path.join(f.base, "agy.jsonl"), [{ type: "USER_INPUT" }, { type: "PLANNER_RESPONSE", tool_calls: [{ name: "write_to_file", args: { TargetFile: "a" } }] }].map((entry) => JSON.stringify(entry)).join("\n"));

test("Antigravity: Stop 은 continue 로 이어서 시키고, 이미 이어서 시킨 것이면 그렇게 알린다", async (t) => {
  const f = fixture(t), transcriptPath = agyTranscript(f);
  f.answers(DENY);
  assert.deepEqual(await bridge(f, "antigravity", "Stop", { transcriptPath, terminationReason: "NO_TOOL_CALL" }), { decision: "continue", reason: REASON });
  assert.deepEqual(await bridge(f, "antigravity", "Stop", { transcriptPath, terminationReason: "USER_CANCELED" }), {});
  await bridge(f, "antigravity", "Stop", { transcriptPath, continuationActive: true });
  assert.deepEqual(f.asked().map(({ input }) => input.stopHookActive), [false, true]);
});

test("Grok: 편집·셸·위임을 거절하고 Stop 은 end_turn 에서만 본다", async (t) => {
  const f = fixture(t), transcript_path = write(path.join(f.base, "t.jsonl"), [{ type: "user", message: { content: "일" } }, { type: "assistant", message: { content: [{ type: "tool_use", id: "1", name: "Edit", input: { file_path: "a" } }] } }].map((entry) => JSON.stringify(entry)).join("\n"));
  f.answers(DENY);
  const calls = [["search_replace", { path: "a" }], ["run_terminal_command", { command: "git commit" }], ["spawn_subagent", { prompt: "x" }]];
  for (const [toolName, toolInput] of calls) assert.equal(reasonOf(await bridge(f, "grok", "PreToolUse", { toolName, toolInput })), REASON, toolName);
  assert.deepEqual(f.asked().map(({ input }) => input.toolName), ["Edit", "Bash", "Task"]);
  assert.deepEqual(await bridge(f, "grok", "Stop", { transcript_path, reason: "end_turn" }), { decision: "block", reason: REASON });
  assert.deepEqual(await bridge(f, "grok", "Stop", { transcript_path, reason: "session_end" }), {});
});

/** 훅 안에서 던지거나 늦는 플러그인 사본. */
function broken(f, body) {
  const dir = path.join(f.base, "broken");
  write(path.join(dir, "hooks-handlers", "on-hub-pretool.mjs"), body);
  return write(path.join(dir, "hooks", "hooks.json"), { hooks: { PreToolUse: [{ hooks: [{ type: "command", command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks-handlers/on-hub-pretool.mjs"', timeout: 1 }] }] } });
}

test("훅이 던지거나 늦거나 없으면 허브 안에서는 막고, 허브 밖에서는 다른 훅처럼 넘긴다", async (t) => {
  const inside = fixture(t), outside = fixture(t, { hub: false });
  for (const body of ["export async function handle() { throw new Error('x'); }", "export const handle = () => new Promise(() => {});", "syntax error("]) {
    for (const [f, blocks] of [[inside, true], [outside, false]]) {
      const answer = await f.run(BRIDGE, ["grok", "PreToolUse", broken(f, body)], { toolName: "write", toolInput: { path: "a" } });
      assert.equal(/UNREADABLE/.test(reasonOf(answer)), blocks, `${body} ${JSON.stringify(answer)}`);
    }
  }
});

test("다리도 포트가 1~65535 를 벗어난 안내를 내보내지 않는다", async (t) => {
  const f = fixture(t), line = (port) => `[hub-workflow-guard/ISSUE] 이유 | a | http://127.0.0.1:${port}/#/board`;
  for (const [port, shown] of [["65535", line(65535)], ["65536", null], ["99999", null]]) {
    const reason = reasonOf(await f.run(BRIDGE, ["grok", "PreToolUse", broken(f, `export const handle = async () => ({ hookSpecificOutput: { permissionDecision: "deny", permissionDecisionReason: ${JSON.stringify(line(port))} } });`)], { toolName: "write", toolInput: { path: "a" } }));
    if (shown) assert.equal(reason, shown);
    else assert.match(reason, /^\[hub-workflow-guard\/UNREADABLE\] .* \| dotskills doctor \| http:\/\/127\.0\.0\.1:4317\/#\/board$/);
  }
});

async function openCode(t, f, hooksFile = HOOKS, seen = {}) {
  const saved = { ...process.env };
  // 플러그인은 서버 안에서 돌아 이 프로세스의 환경을 자식에게 넘긴다.
  for (const name of ["DOTSKILLS_HOME", "DOTSKILLS_BIN", "HOME", "USERPROFILE"]) process.env[name] = f.env[name];
  delete process.env.DOTSKILLS_SKIP_HOOKS;
  const hooks = {}, prompts = [], messages = [], queue = [];
  let push, ended = false;
  const target = { hook: async (name, handle) => { hooks[name] = handle; return { dispose: async () => {} }; } };
  const dispose = await openCodePlugin({ id: "x", hooksFile }).setup({
    location: { directory: f.work }, tool: target,
    session: { ...target, get: async ({ sessionID }) => ({ id: sessionID, location: { directory: f.work }, ...seen }), context: async () => messages, prompt: async ({ text }) => { prompts.push(text); } },
    event: { subscribe: async () => ({ async *[Symbol.asyncIterator]() { while (!ended) { if (queue.length) yield queue.shift(); else await new Promise((resolve) => { push = resolve; }); } } }) },
  });
  t.after(async () => {
    ended = true; push?.(); await dispose?.();
    for (const name of ["DOTSKILLS_HOME", "DOTSKILLS_BIN", "HOME", "USERPROFILE", "DOTSKILLS_SKIP_HOOKS"]) if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name];
  });
  return {
    hooks, prompts, messages,
    idle: async (ms = 8_000) => { const before = prompts.length; queue.push({ type: "session.idle", data: { sessionID: "s1" } }); push?.(); for (let i = 0; i < ms / 50 && prompts.length === before; i++) await new Promise((resolve) => { setTimeout(resolve, 50); }); return prompts.slice(before); },
  };
}

test("OpenCode: 막힌 도구는 예외로 멈추고, 답하지 못한 훅도 예외다", async (t) => {
  const f = fixture(t), { hooks } = await openCode(t, f), before = (tool, input) => hooks["execute.before"]({ sessionID: "s1", tool, id: "c", input });
  await before("edit", { filePath: "a" });
  f.answers(DENY);
  for (const [tool, input] of [["edit", { filePath: "a" }], ["bash", { command: "git commit" }], ["task", { prompt: "x" }]]) await assert.rejects(before(tool, input), /NO_ISSUE/, tool);
  const stuck = await openCode(t, f, broken(f, "process.exit(3);"));
  await assert.rejects(stuck.hooks["execute.before"]({ sessionID: "s1", tool: "edit", id: "d", input: { filePath: "a" } }), /UNREADABLE/);
});

test("OpenCode: 세션이 쉬면 이번 턴의 일을 모아 Stop 을 보고, 같은 답에는 한 번만 이어서 시킨다", async (t) => {
  const f = fixture(t), { messages, idle } = await openCode(t, f);
  f.answers(DENY);
  messages.push({ type: "user", text: "일" }, { type: "assistant", id: "a1", content: [{ type: "tool", name: "edit", state: { input: { filePath: "a" } } }, { type: "text", text: "끝" }] });
  const [text, ...rest] = await idle();
  assert.ok(text.includes(REASON) && !rest.length, text);
  const { input } = f.asked().at(-1);
  assert.deepEqual([input.event, input.work, input.stopHookActive], ["Stop", [{ toolName: "Edit", toolInput: { file_path: "a" } }], false]);
  assert.deepEqual(await idle(600), [], "끝난 답 하나에 두 번 시키지 않는다");
});

test("세 호스트의 다리를 거쳐도 세션 포트가 엔진까지 간다", async (t) => {
  const f = fixture(t), port = 4999, env = { DOTSKILLS_HUB_PORT: "4555" }, transcriptPath = agyTranscript(f);
  await bridge(f, "antigravity", "PreToolUse", { port, toolCall: { name: "write_to_file", args: { TargetFile: "a" } } }, env);
  await bridge(f, "antigravity", "Stop", { port, transcriptPath }, env);
  await bridge(f, "grok", "PreToolUse", { port, toolName: "write", toolInput: { path: "a" } }, env);
  await bridge(f, "grok", "Stop", { port, transcript_path: transcriptPath }, env);
  const { hooks, messages, idle } = await openCode(t, f, HOOKS, { port });
  await hooks["execute.before"]({ sessionID: "s1", tool: "edit", id: "c", input: { filePath: "a" } });
  f.answers(DENY);
  messages.push({ type: "user", text: "일" }, { type: "assistant", id: "a1", content: [{ type: "tool", name: "edit", state: { input: { filePath: "a" } } }, { type: "text", text: "끝" }] });
  await idle();
  assert.deepEqual(f.asked().map(({ input }) => [input.event, input.port]), ["PreToolUse", "Stop", "PreToolUse", "Stop", "PreToolUse", "Stop"].map((event) => [event, port]));
});

test("답하지 못한 훅의 안내도 명령과 주소를 나누고, 안내 모듈까지 없어도 꼴은 같다", async (t) => {
  const f = fixture(t), hooksFile = broken(f, "syntax error("), ask = async (input, extra) => lineOf(await f.run(BRIDGE, ["grok", "PreToolUse", hooksFile], { toolName: "write", toolInput: { path: "a" }, ...input }, extra));
  const check = async () => {
    for (const [input, extra, port] of [[{}, {}, 4317], [{}, { DOTSKILLS_HUB_PORT: "4555" }, 4555], [{ port: 4999 }, { DOTSKILLS_HUB_PORT: "4555" }, 4999]]) {
      const line = await ask(input, extra);
      assert.deepEqual([line.code, line.command, line.port], ["UNREADABLE", "dotskills doctor", port]);
    }
  };
  await check();
  const { hooks } = await openCode(t, f, broken(f, "process.exit(3);"), { port: 4999 });
  await assert.rejects(hooks["execute.before"]({ sessionID: "s1", tool: "edit", id: "d", input: { filePath: "a" } }), ({ message }) => lineOf({ reason: message }).port === 4999);
  fs.cpSync(path.join(PLUGIN, "scripts"), path.join(f.base, "broken", "scripts"), { recursive: true });
  await check();
  write(path.join(f.work, ".dotskills", "hub.config.json"), { port: 4601 });
  assert.equal((await ask({}, {})).port, 4601);
});

test("깨진 입력은 다리에서도 허브 안이면 막는다", async (t) => {
  const f = fixture(t), plain = fixture(t, { hub: false });
  for (const [host, event] of [["antigravity", "PreToolUse"], ["antigravity", "Stop"], ["grok", "PreToolUse"], ["grok", "Stop"]]) {
    for (const bad of ["{", "[]", ""]) assert.equal(lineOf(await bridge(f, host, event, bad)).code, "MALFORMED", `${host} ${event} ${bad}`);
    assert.deepEqual([await bridge(plain, host, event, "{"), await bridge(f, host, event, "{", { GUARD_OFF: "1" })], [{}, {}]);
  }
  assert.deepEqual(await bridge(f, "grok", "SessionStart", "{"), {});
  assert.equal(lineOf({ reason: (await f.run(BRIDGE, ["run", "PreToolUse", HOOKS], "{")).block }).code, "MALFORMED");
  assert.equal(lineOf(await f.run(BRIDGE, ["grok", "PreToolUse", broken(f, "syntax error(")], "{")).code, "UNREADABLE");
  write(path.join(f.dot, "py-allow.json"), { hubWorkflowGuard: { enabled: false } });
  assert.deepEqual(await bridge(f, "grok", "PreToolUse", "{"), {});
});

test("세 호스트의 다리를 거쳐도 명시한 이슈 ID 가 엔진까지 간다", async (t) => {
  const f = fixture(t), issueId = "HUB-77", transcriptPath = agyTranscript(f);
  await bridge(f, "antigravity", "PreToolUse", { issueId, toolCall: { name: "write_to_file", args: { TargetFile: "a" } } });
  await bridge(f, "antigravity", "Stop", { issueId, transcriptPath });
  await bridge(f, "grok", "PreToolUse", { issueId, toolName: "write", toolInput: { path: "a" } });
  await bridge(f, "grok", "Stop", { issue_id: issueId, transcript_path: transcriptPath });
  const { hooks } = await openCode(t, f);
  await hooks["execute.before"]({ sessionID: "s1", tool: "edit", id: "c", issueId, input: { filePath: "a" } });
  assert.deepEqual(f.asked().map(({ input }) => input.issueId), Array(5).fill(issueId));
});

test("훅이 정해진 꼴이 아닌 글로 막으면 안내 한 줄로 바꾼다", async (t) => {
  const f = fixture(t), input = { toolName: "write", toolInput: { path: "a" } };
  f.answers({ code: 2, out: { decision: "deny", vars: { message: "broken" } } });
  assert.equal(lineOf(await bridge(f, "grok", "PreToolUse", input)).code, "UNREADABLE");
  const deny = (reason) => `export const handle = async () => ({ decision: "block", reason: ${JSON.stringify(reason)} });`;
  for (const body of [deny("broken"), "process.stderr.write('broken'); process.exitCode = 2;"]) {
    assert.equal(lineOf(await f.run(BRIDGE, ["grok", "PreToolUse", broken(f, body)], input)).code, "UNREADABLE", body);
  }
  assert.equal(reasonOf(await f.run(BRIDGE, ["grok", "PreToolUse", broken(f, deny(REASON))], input)), REASON);
});

test("답하지 못한 훅의 안내도 다른 허브 프로젝트의 파일이면 그 프로젝트의 포트를 쓴다", async (t) => {
  const f = fixture(t), other = path.join(f.base, "other"), hooksFile = broken(f, "syntax error(");
  write(path.join(other, ".dotskills", "hub.sqlite"), "");
  write(path.join(other, ".dotskills", "hub.config.json"), { port: 4823 });
  const port = async () => lineOf(await f.run(BRIDGE, ["grok", "PreToolUse", hooksFile], { port: 4821, toolName: "write", toolInput: { path: path.join(other, "a.js") } })).port;
  assert.equal(await port(), 4317, "안내 모듈이 없어도 세션의 포트를 쓰지 않는다");
  fs.cpSync(path.join(PLUGIN, "scripts"), path.join(f.base, "broken", "scripts"), { recursive: true });
  assert.equal(await port(), 4823);
});
