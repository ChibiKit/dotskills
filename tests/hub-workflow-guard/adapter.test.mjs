// 어댑터: 무엇을 엔진에 묻고, 답을 어떻게 돌려주며, 답이 없을 때 막는가. 판정은 engine/tests/workflow/hub_guard.rs 가 본다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DENY, WARN, edit, fixture, lineOf, reasonOf, write } from "./support.mjs";

const all = (list) => Promise.all(list.map((run) => run()));

test("허브가 없는 프로젝트와 보지 않는 도구에서는 엔진을 띄우지 않고 아무 말도 하지 않는다", async (t) => {
  const plain = fixture(t, { hub: false }), hub = fixture(t);
  for (const item of [plain, hub]) item.answers(DENY);
  assert.deepEqual(await all([() => plain.pre(edit()), () => plain.pre({ tool_name: "Bash", tool_input: { command: "git commit -m x" } }), () => plain.stop({ dotskills_turn_work: [{ name: "Edit", input: {} }] }),
    () => hub.pre({ tool_name: "Read", tool_input: { file_path: "a" } }), () => hub.pre({ tool_name: "mcp__x__write", tool_input: {} })]), [null, null, null, null, null]);
  assert.deepEqual([plain.asked(), hub.asked()], [[], []]);
});

test("거절은 호스트의 꼴로, 통과는 빈 출력으로 낸다", async (t) => {
  const f = fixture(t);
  assert.equal(await f.pre(edit()), null);
  f.answers(DENY);
  const [claude, agy] = await all([() => f.pre(edit()), () => f.pre({ toolCall: { name: "run_command", args: { CommandLine: "git commit" } } })]);
  assert.deepEqual(claude, { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: DENY.out.vars.message } });
  assert.deepEqual(agy, { decision: "deny", reason: DENY.out.vars.message });
});

test("엔진에는 판정에 필요한 칸만 넘긴다. 파일 내용은 넘기지 않는다", async (t) => {
  const f = fixture(t);
  await f.pre({ ...edit(), stray: "비밀 내용" }, { DOTSKILLS_HUB_AGENT: "w1", DOTSKILLS_HUB_ROLE: " Implementer " });
  const [{ args, input }] = f.asked();
  assert.deepEqual(args, ["hub", "guard-check", "--json", "--root", f.work]);
  assert.deepEqual(input, { event: "PreToolUse", projectRoot: f.work, cwd: f.work, sessionId: "s", agent: "w1", role: "implementer", toolName: "Edit", toolInput: { file_path: "src/a.js" } });
  await f.pre({ tool_name: "apply_patch", tool_input: { command: "*** Begin Patch\n*** Update File: src/a.js\n-비밀 내용\n+새 내용\n*** End Patch" } });
  const patch = f.asked().at(-1).input.toolInput.command;
  assert.ok(patch.includes("*** Update File: src/a.js") && !/내용/.test(patch), patch);
});

test("하위 폴더에서도 허브를 찾고, 허브 없는 곳에서 다른 허브 프로젝트의 파일을 고치면 그 허브에 묻는다", async (t) => {
  const f = fixture(t), other = path.join(f.base, "other"), deep = path.join(f.work, "a", "b");
  for (const dir of [path.join(other, ".git"), deep]) fs.mkdirSync(dir, { recursive: true });
  await f.pre({ cwd: deep, ...edit("x.js") });
  await f.pre({ cwd: other, ...edit(path.join(f.work, "src", "a.js")) });
  await f.pre({ cwd: other, ...edit(path.join(other, "b.js")) });
  assert.deepEqual(f.asked().map(({ input }) => [input.projectRoot, input.cwd]), [[f.work, deep], [f.work, other]]);
});

test("엔진이 없거나 알 수 없는 답을 하거나 늦으면 막고, 사용자가 껐거나 다시 온 Stop 이면 막지 않는다", async (t) => {
  const f = fixture(t), work = { dotskills_turn_work: [{ name: "Edit", input: {} }] }, gone = { DOTSKILLS_BIN: path.join(f.base, "none") };
  const missing = await all([() => f.pre(edit(), gone), () => f.pre({ ...edit(), locale: "ko-KR" }, gone), () => f.stop({ ...work, stop_hook_active: false }, gone), () => f.stop({ ...work, stop_hook_active: true }, gone), () => f.pre(edit(), { ...gone, GUARD_OFF: "1" })]);
  assert.match(reasonOf(missing[0]), /^\[hub-workflow-guard\/UNREADABLE\] .*dotskills doctor/);
  assert.match(reasonOf(missing[1]), /[가-힣]/);
  assert.equal(missing[2].decision, "block");
  assert.deepEqual(missing.slice(3), [null, null]);
  for (const answer of [{ code: 1, out: { code: "not_initialized" } }, { code: 2, text: "usage" }, { code: 0, text: "{" }, { code: 2, out: { decision: "allow" } }, { code: 0, out: { decision: "warn" } }]) {
    f.answers(answer);
    assert.match(reasonOf(await f.pre(edit())), /UNREADABLE/, JSON.stringify(answer));
  }
  f.answers({ hang: true });
  const began = Date.now();
  assert.match(reasonOf(await f.pre(edit())), /^\[hub-workflow-guard\/TIMEOUT\]/);
  assert.ok(Date.now() - began < 5_000, "훅의 상한(5초)보다 먼저 답한다");
  write(path.join(f.dot, "py-allow.json"), { hubWorkflowGuard: { enabled: false } });
  assert.equal(await f.pre(edit(), gone), null);
});

const line = (value) => JSON.stringify(value);
const claudeUse = (id, name, input) => line({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
const result = (id, content, is_error = false) => line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error }] } });
const said = (text, extra = {}) => line({ type: "user", message: { content: text }, ...extra });
const TRANSCRIPTS = {
  "Claude Code": [said("전 일"), claudeUse("0", "Write", { file_path: "old" }), said("지금 일"), claudeUse("1", "Edit", { file_path: "refused" }), result("1", "[hub-workflow-guard/NO_ISSUE] x", true), claudeUse("2", "Read", { file_path: "r" }), claudeUse("3", "Edit", { file_path: "a" }), result("3", "ok"), said("훅이 돌려보낸 글", { isMeta: true })],
  Codex: [line({ type: "event_msg", payload: { type: "user_message" } }), line({ type: "response_item", payload: { type: "function_call", call_id: "1", name: "exec_command", arguments: '{"cmd":"git commit"}' } }), line({ type: "response_item", payload: { type: "function_call", call_id: "2", name: "update_plan", arguments: "{}" } })],
  Antigravity: [line({ type: "PLANNER_RESPONSE", tool_calls: [{ name: "run_command", args: {} }] }), line({ type: "USER_INPUT" }), "{잘린 줄", line({ type: "PLANNER_RESPONSE", tool_calls: [{ name: "write_to_file", args: { TargetFile: "a" } }, { name: "view_file", args: {} }] })],
};
const WORK = { "Claude Code": [{ toolName: "Edit", toolInput: { file_path: "a" } }], Codex: [{ toolName: "exec_command", toolInput: { cmd: "git commit" } }], Antigravity: [{ toolName: "write_to_file", toolInput: { TargetFile: "a" } }] };
for (const [host, lines] of Object.entries(TRANSCRIPTS)) test(`Stop: ${host} 기록에서 이번 턴에 한 일만 읽는다`, async (t) => {
  const f = fixture(t), transcript_path = write(path.join(f.base, "t.jsonl"), lines.join("\n"));
  f.answers(DENY);
  assert.deepEqual(await f.stop({ transcript_path, stop_hook_active: false }), { decision: "block", reason: DENY.out.vars.message });
  const [{ input }] = f.asked();
  assert.deepEqual([input.event, input.work, input.stopHookActive], ["Stop", WORK[host], false]);
});

test("Stop: 한 일이 없거나 기록이 없으면 묻지 않고, 다시 온 Stop 의 알림은 막지 않고 보인다", async (t) => {
  const f = fixture(t), talk = write(path.join(f.base, "talk.jsonl"), [said("질문"), claudeUse("1", "Read", {})].join("\n"));
  f.answers(DENY);
  assert.deepEqual(await all([() => f.stop({ transcript_path: talk }), () => f.stop({}), () => f.stop({ transcript_path: path.join(f.base, "none") })]), [null, null, null]);
  assert.deepEqual(f.asked(), []);
  f.answers(WARN);
  assert.deepEqual(await f.stop({ stop_hook_active: true, dotskills_turn_work: [{ name: "Edit", input: {} }] }), { systemMessage: WARN.out.vars.message });
  assert.equal(f.asked()[0].input.stopHookActive, true);
});

test("읽지 못하는 입력에는 아무 말도 하지 않는다", async (t) => {
  const f = fixture(t);
  assert.deepEqual(await all([() => f.pre("{"), () => f.pre("[]"), () => f.stop("")]), [null, null, null]);
});

test("세션이 알려 준 포트는 환경변수가 있어도 엔진까지 간다. 다른 프로젝트의 것이면 넘기지 않는다", async (t) => {
  const f = fixture(t), other = path.join(f.base, "other"), env = { DOTSKILLS_HUB_PORT: "4555" };
  fs.mkdirSync(path.join(other, ".git"), { recursive: true });
  await f.pre({ ...edit(), port: 4999 }, env);
  await f.stop({ port: 4999, stop_hook_active: false, dotskills_turn_work: [{ name: "Edit", input: {} }] }, env);
  await f.pre({ ...edit(), port: 4999 }, { ...env, CLAUDE_PROJECT_DIR: f.work });
  await f.pre({ ...edit(path.join(f.work, "a.js")), cwd: other, port: 4999 }, env);
  await f.pre({ ...edit(), port: 4999 }, { ...env, CLAUDE_PROJECT_DIR: other });
  for (const port of [0, 70000, "x", 1.5, true, null]) await f.pre({ ...edit(), port }, env);
  assert.deepEqual(f.asked().map(({ input }) => input.port), [4999, 4999, 4999, ...Array(8).fill(undefined)]);
});

test("엔진이 답하지 못한 안내도 마지막 칸은 주소다: 세션 → 환경변수 → 설정 파일 → 기본 포트", async (t) => {
  const f = fixture(t), gone = { DOTSKILLS_BIN: path.join(f.base, "none") }, env = { ...gone, DOTSKILLS_HUB_PORT: "4555" }, config = path.join(f.work, ".dotskills", "hub.config.json");
  const said = async (input, extra) => { const { code, command, port } = lineOf(await f.pre({ ...edit(), ...input }, extra)); return [code, command, port]; };
  assert.deepEqual(await said({}, gone), ["UNREADABLE", "dotskills doctor", 4317]);
  write(config, { port: 4601 });
  assert.deepEqual(await said({}, gone), ["UNREADABLE", "dotskills doctor", 4601]);
  write(config, { port: 4601, hub: { port: 4602 } });
  assert.deepEqual(await said({}, gone), ["UNREADABLE", "dotskills doctor", 4602]);
  assert.deepEqual(await said({}, env), ["UNREADABLE", "dotskills doctor", 4555]);
  assert.deepEqual(await said({ port: 4999 }, env), ["UNREADABLE", "dotskills doctor", 4999]);
  assert.deepEqual(await said({}, { ...env, DOTSKILLS_HUB_PORT: "x" }), ["UNREADABLE", "dotskills doctor", 4602]);
  // 읽을 수 없는 입력, 엔진의 이상한 답, 늦은 답, Stop.
  assert.deepEqual(await said({ tool_name: { toString: 0, valueOf: 0 }, port: 4999 }, env), ["MALFORMED", "dotskills doctor", 4999]);
  f.answers({ code: 1, text: "x" });
  assert.deepEqual(await said({ port: 4999 }), ["UNREADABLE", "dotskills doctor", 4999]);
  f.answers({ hang: true });
  assert.deepEqual(await said({ port: 4999 }), ["TIMEOUT", "dotskills doctor", 4999]);
  assert.equal(lineOf(await f.stop({ port: 4999, stop_hook_active: false, dotskills_turn_work: [{ name: "Edit", input: {} }] }, gone)).port, 4999);
  const reasons = await all(["de", "en", "es", "fr", "ja", "ko", "zh-CN", "zh-TW"].map((locale) => async () => lineOf(await f.pre({ ...edit(), locale }, gone)).reason));
  assert.equal(new Set(reasons).size, 8);
});
