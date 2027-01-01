// 다섯 호스트의 입출력 형식: 세션 시작 목록, 막지 않는 알림, 한 번만 막는 글. 훅은 다리가 부르는 그대로 돌리고 모델은 부르지 않는다.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { openStore } from "../plugins/decision-memory/lib/store.mjs";
import { antigravity, grok, openCodePlugin } from "../scripts/hook-bridge.mjs";
import { ROOT } from "./support/hook-sandbox.mjs";

const PLUGIN = path.join(ROOT, "plugins", "decision-memory"), HOOKS = path.join(PLUGIN, "hooks", "hooks.json");
const BASE = fs.mkdtempSync(path.join(os.tmpdir(), "dm-hosts-")), cwd = path.join(BASE, "work"), saved = { ...process.env };
fs.mkdirSync(path.join(cwd, ".git"), { recursive: true }); fs.writeFileSync(path.join(cwd, ".git", "HEAD"), "ref: refs/heads/main\n");
for (const name of ["DUALTRACK_CODEX", "BLIND_AUDIT_WORKER", "GROK_HOOK_EVENT"]) delete process.env[name];
Object.assign(process.env, { DOTSKILLS_HOME: path.join(BASE, "dot"), DM_DB: path.join(BASE, "m.db"), DOTSKILLS_HOOK_BRIDGE: "1" });
after(() => { for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name]; Object.assign(process.env, saved); fs.rmSync(BASE, { recursive: true, force: true }); });

const store = openStore(process.env.DM_DB);
store.add("decision", { text: "버튼은 파란색", scope: "ui/" });
store.add("correction", { text: "결제 금액은 서버에서만 정한다", scope: "pay/", grade: "critical" });
store.close();

const INDEX = /## 결정 기억[\s\S]*- #1 \d{4}-\d\d-\d\d \[치명\] \[pay\/\] 결제[\s\S]*- #1 \d{4}-\d\d-\d\d \[ui\/\] 버튼은 파란색/;
const isDenial = (text) => { assert.match(text, /정정 #1 \[치명\] 결제/); const { length } = text.split("\n"); assert.ok(length >= 3 && length <= 5, text); };
const run = (file, input) => {
  const r = spawnSync(process.execPath, [path.join(PLUGIN, "hooks-handlers", file)], { input: JSON.stringify({ cwd, ...input }), encoding: "utf8", windowsHide: true });
  assert.deepEqual([r.status, r.stderr], [0, ""]);
  return r.stdout ? JSON.parse(r.stdout) : {};
};

const patch = (file) => ({ tool_name: "apply_patch", tool_input: { command: `*** Begin Patch\n*** Update File: ${file}\n@@\n-a\n+b\n*** End Patch` } });
for (const [host, call] of [["Claude", (file) => ({ tool_name: "Edit", tool_input: { file_path: path.join(cwd, file) } })], ["Codex", patch]]) {
  test(`${host}: hookSpecificOutput 으로 목록·알림·거부를 낸다`, () => {
    const base = { session_id: host, hook_event_name: "PreToolUse" };
    const start = run("on-session.mjs", { ...base, hook_event_name: "SessionStart", source: "startup" }).hookSpecificOutput;
    assert.deepEqual(Object.keys(start), ["hookEventName", "additionalContext"]);
    assert.match(start.additionalContext, INDEX);
    const advice = run("on-pretool.mjs", { ...base, ...call("ui/a.ts") });
    assert.deepEqual(Object.keys(advice), ["hookSpecificOutput"]);
    assert.deepEqual(Object.keys(advice.hookSpecificOutput), ["hookEventName", "additionalContext"], "허가 여부를 적으면 사용자 승인을 건너뛴다");
    assert.match(advice.hookSpecificOutput.additionalContext, /파란색/);
    const { hookSpecificOutput: denied } = run("on-pretool.mjs", { ...base, ...call("pay/a.ts") });
    assert.deepEqual([denied.hookEventName, denied.permissionDecision, denied.additionalContext], ["PreToolUse", "deny", undefined]);
    isDenial(denied.permissionDecisionReason);
    assert.deepEqual(run("on-pretool.mjs", { ...base, ...call("pay/a.ts") }), {});
  });
}

test("Antigravity: 알림은 다음 모델 호출에 한 번 싣고, 거부는 decision 으로 낸다", async () => {
  const base = { conversationId: "agy", workspacePaths: [cwd] };
  const edit = (file) => antigravity("PreToolUse", HOOKS, { ...base, toolCall: { name: "write_to_file", args: { TargetFile: path.join(cwd, file) } } });
  const textOf = (out) => { assert.deepEqual(Object.keys(out), ["injectSteps"]); return out.injectSteps[0].systemMessage.systemMessage; };
  assert.match(textOf(await antigravity("SessionStart", HOOKS, base)), INDEX);
  assert.deepEqual(await edit("ui/a.ts"), {}, "모르는 칸을 적으면 출력 전체가 버려진다");
  const next = (input) => antigravity("PreInvocation", HOOKS, { ...base, ...input });
  assert.deepEqual(await next({ conversationId: "other", invocationNum: 1 }), {}, "다른 대화에는 싣지 않는다");
  assert.match(textOf(await next({ invocationNum: 1 })), /파란색/);
  assert.deepEqual(await next({ invocationNum: 2 }), {});
  const denied = await edit("pay/a.ts");
  assert.deepEqual([Object.keys(denied), denied.decision], [["decision", "reason"], "deny"]);
  isDenial(denied.reason);
  assert.deepEqual(await edit("pay/a.ts"), {});
  assert.deepEqual(await next({ invocationNum: 3 }), {}, "막으면서 보여 준 기록을 또 싣지 않는다");
});

test("Grok: 목록은 다음 도구 결과에, 알림과 거부는 hookSpecificOutput 으로 낸다", async () => {
  const base = { sessionId: "grok", cwd }, edit = (file) => grok("PreToolUse", HOOKS, { ...base, toolName: "search_replace", toolInput: { file_path: file } });
  assert.deepEqual(await grok("SessionStart", HOOKS, base), {});
  assert.match((await grok("PostToolUse", HOOKS, base)).hookSpecificOutput.additionalContext, INDEX);
  const advice = (await edit("ui/a.ts")).hookSpecificOutput;
  assert.deepEqual(Object.keys(advice), ["hookEventName", "additionalContext"]);
  assert.match(advice.additionalContext, /파란색/);
  const denied = (await edit("pay/a.ts")).hookSpecificOutput;
  assert.equal(denied.permissionDecision, "deny");
  isDenial(denied.permissionDecisionReason);
  assert.deepEqual(await edit("pay/a.ts"), {});
});

test("OpenCode: 목록은 첫 프롬프트에, 알림은 도구 결과 끝에 붙고, 거부는 오류로 던진다", async () => {
  const hooks = {}, target = { hook: async (name, handle) => { hooks[name] = handle; } };
  await openCodePlugin({ id: "t", hooksFile: HOOKS }).setup({ location: { directory: cwd }, tool: target, session: { ...target, get: async () => null } });
  const first = { sessionID: "oc", prompt: { text: "안녕하세요 반갑습니다" } };
  await hooks.prompt(first);
  assert.match(first.prompt.text, INDEX);
  const edit = (filePath, id = "c1", sessionID = "oc") => hooks["execute.before"]({ sessionID, id, tool: "edit", input: { filePath } });
  await edit("ui/a.ts");
  // 먼저 끝난 다른 호출, 식별자가 없는 호출, 다른 세션의 같은 번호에는 붙지 않는다.
  const parallel = { sessionID: "oc", id: "c2", output: "끝" }, unnamed = { sessionID: "oc", output: "끝" }, other = { sessionID: "other", id: "c1", output: "끝" };
  const done = { sessionID: "oc", id: "c1", output: { output: "끝" } }, again = { sessionID: "oc", id: "c1", output: "끝" };
  for (const event of [parallel, unnamed, other, done, again]) hooks["execute.after"](event);
  assert.match(done.output.output, /^끝\n\n\[dotskills 훅[^\n]*\]\n[\s\S]*파란색/);
  assert.deepEqual([parallel, unnamed, other, again].map(({ output }) => output), ["끝", "끝", "끝", "끝"]);
  // 실패해 결과 글이 없는 호출의 알림은 뒤의 호출로 넘기지 않는다.
  await edit("ui/a.ts", "f1", "failed");
  const failed = { sessionID: "failed", id: "f1", error: {} }, later = { sessionID: "failed", id: "f2", output: "끝" };
  for (const event of [failed, later]) hooks["execute.after"](event);
  assert.equal(later.output, "끝");
  await assert.rejects(() => edit("pay/a.ts"), ({ message }) => { isDenial(message); return true; });
  await edit("pay/a.ts");
});
