// 개인키 파일의 본문을 읽는 호출은 JS 훅으로 도는 기본 모드에서도 다섯 호스트가 모두 막는다.
// 목록은 tests/private-key-guard.json 이고 엔진의 시험(engine/tests/workflow/private_key_guard.rs)도 같은 파일을 읽는다.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { keyGuidance, readsPrivateKey } from "../plugins/decision-memory/lib/private-key.mjs";

const at = (file) => fileURLToPath(new URL(`../${file}`, import.meta.url));
const PRETOOL = at("plugins/decision-memory/hooks-handlers/on-pretool.mjs"), BRIDGE = at("scripts/hook-bridge.mjs"), HOOKS = at("plugins/decision-memory/hooks/hooks.json");
const { keys, safeFiles, reads, allowed } = JSON.parse(fs.readFileSync(at("tests/private-key-guard.json"), "utf8"));
const MATCHER = new RegExp(JSON.parse(fs.readFileSync(HOOKS, "utf8")).hooks.PreToolUse[0].matcher);
const REASON = keyGuidance({});

test("읽기 도구는 개인키만 막고 공개키와 소스는 읽는다", () => {
  const wrong = (files, want) => files.filter((file) => readsPrivateKey("Read", { file_path: file }) !== want);
  assert.deepEqual(wrong(keys, true), [], "놓친 파일");
  assert.deepEqual(wrong(safeFiles, false), [], "잘못 막은 파일");
  for (const name of ["Read", "read", "read_file", "view", "view_file", "hashline_read", "Grep", "grep"]) {
    for (const field of ["file_path", "path", "Path", "filePath", "AbsolutePath"]) assert.equal(readsPrivateKey(name, { [field]: "certs/server.key" }), true, `${name} ${field}`);
    assert.match(name, MATCHER, "matcher 에 없으면 훅이 불리지 않는다");
  }
  assert.equal(readsPrivateKey("read_many_files", { paths: ["a.md", "id_rsa"] }), true);
  assert.match("read_many_files", MATCHER);
  for (const name of ["Write", "Glob"]) assert.equal(readsPrivateKey(name, { file_path: "server.key" }), false, name);
  assert.equal(readsPrivateKey("Grep", { pattern: "server.key", path: "src" }), false);
});

test("셸은 개인키를 읽는 명령만 막는다", () => {
  const wrong = (cases, want) => cases.filter(([tool, command]) => readsPrivateKey(tool, { command }) !== want);
  assert.deepEqual(wrong(reads, true), [], "놓친 명령");
  assert.deepEqual(wrong(allowed, false), [], "잘못 막은 명령");
  for (const name of ["bash", "shell", "exec_command", "run_command", "run_terminal_cmd"]) assert.equal(readsPrivateKey(name, { cmd: ["cat", "server.key"] }), true, name);
});

test("읽지 못할 입력과 깊이 겹친 글은 조용히 지나간다", () => {
  for (const input of [undefined, null, [], "x", {}, { command: 3, file_path: 3 }, { command: ["cat", 1] }, { command: "" }]) for (const tool of ["Bash", "Read", undefined]) assert.equal(readsPrivateKey(tool, input), false);
  for (const open of ["(", "{", "$(", "\"$(", "`", "'", "<<", ">", "a|", " ", "for ", "a=", "| while "]) assert.equal(readsPrivateKey("Bash", { command: open.repeat(5_000) }), false, open);
});

test("사유는 엔진과 글자까지 같고 언어를 따른다", () => {
  const rust = fs.readFileSync(at("engine/src/hook/private_key.rs"), "utf8");
  const text = (name) => new RegExp(`const ${name}: &str = "([^"]*)";`).exec(rust)[1], ENGLISH = text("ENGLISH"), KOREAN = text("KOREAN");
  for (const [env, want] of [[{}, ENGLISH], [{ LANG: "en_US.UTF-8" }, ENGLISH], [{ LANG: "ko_KR.UTF-8" }, KOREAN], [{ LC_ALL: "ko_KR.UTF-8" }, KOREAN], [{ LC_ALL: "C", LANG: "ko_KR.UTF-8" }, KOREAN],
    [{ DOTSKILLS_LANG: "KO-kr", LANG: "en_US" }, KOREAN], [{ DOTSKILLS_LANG: "en", LANG: "ko_KR", LC_ALL: "ko_KR" }, ENGLISH], [{ DOTSKILLS_LANG: "", LANG: "ko" }, KOREAN]]) assert.equal(keyGuidance(env), want, JSON.stringify(env));
});

/** 설치된 훅처럼 프로세스로 돌린다. 기록이 없는 빈 홈이라 결정 관문은 말이 없다. */
function fire(t, args, input, more = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "private-key-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = { ...process.env, DOTSKILLS_HOME: home, DM_DB: path.join(home, "m.db"), DOTSKILLS_LANG: "en", ...more };
  for (const name of ["DOTSKILLS_SKIP_HOOKS", "GROK_HOOK_EVENT", "DOTSKILLS_HOOK_BRIDGE", "DUALTRACK_CODEX", "BLIND_AUDIT_WORKER", "DOTSKILLS_HOOK_ENGINE"]) if (!(name in more)) delete env[name];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: home, env, windowsHide: true });
    let out = "", err = "";
    child.stdout.setEncoding("utf8").on("data", (part) => { out += part; });
    child.stderr.setEncoding("utf8").on("data", (part) => { err += part; });
    child.on("error", reject).on("close", (code) => resolve({ code, answer: out ? JSON.parse(out) : {}, err }));
    child.stdin.end(JSON.stringify({ cwd: home, ...input }));
  });
}
const denied = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: REASON } };
const claude = (name, input) => ({ session_id: "s", tool_name: name, tool_input: input });
const HOSTS = {
  claude: [[PRETOOL], [(file) => claude("Read", { file_path: file }), (file) => claude("Grep", { pattern: ".", path: file }), (file) => claude("Bash", { command: `cat ${file}` })], denied, {}],
  codex: [[PRETOOL], [(file) => claude("exec_command", { cmd: `cat ${file}` })], denied, {}],
  antigravity: [[BRIDGE, "antigravity", "PreToolUse", HOOKS], [(file) => ({ conversationId: "s", toolCall: { name: "view_file", args: { AbsolutePath: `/srv/${file}` } } }), (file) => ({ conversationId: "s", toolCall: { name: "run_command", args: { CommandLine: `type ${file}` } } })], { decision: "deny", reason: REASON }, {}],
  opencode: [[BRIDGE, "run", "PreToolUse", HOOKS], [(file) => ({ sessionID: "s", tool: "read", input: { filePath: file } }), (file) => ({ sessionID: "s", tool: "grep", input: { pattern: ".", path: file } }), (file) => ({ sessionID: "s", tool: "bash", input: { command: `cat ${file}` } })], { context: "", block: REASON }, { context: "", block: "" }],
  grok: [[BRIDGE, "grok", "PreToolUse", HOOKS], [(file) => ({ sessionId: "s", toolName: "read_file", toolInput: { path: file } }), (file) => ({ sessionId: "s", toolName: "grep", toolInput: { pattern: ".", path: file } }), (file) => ({ sessionId: "s", toolName: "run_terminal_command", toolInput: { command: `cat ${file}` } })], denied, {}],
};

for (const [host, [args, calls, block, pass]] of Object.entries(HOSTS)) test(`${host}: 기본 모드의 등록된 훅이 막고, 공개키는 지나간다`, async (t) => {
  // 다리를 거치지 않는 호스트에는 엔진처럼 종료 코드 2 와 stderr 로도 알린다.
  const direct = args[0] === PRETOOL;
  await Promise.all(calls.flatMap((call) => [
    fire(t, args, call("id_rsa")).then((r) => {
      assert.deepEqual([r.code, r.answer], [direct ? 2 : 0, block]);
      if (direct) assert.ok(r.err.includes(REASON));
    }),
    fire(t, args, call("id_rsa.pub")).then((r) => assert.deepEqual([r.code, r.answer], [0, pass])),
  ]));
});

test("결정을 보지 않는 작업자도 막고, 쉬라는 표시와 Grok 이 대신 돌린 등록은 비킨다", async (t) => {
  const [args, [call]] = HOSTS.claude, input = call("server.key");
  for (const worker of ["DUALTRACK_CODEX", "BLIND_AUDIT_WORKER"]) assert.deepEqual((await fire(t, args, input, { [worker]: "1" })).answer, denied);
  for (const more of [{ DOTSKILLS_SKIP_HOOKS: "1" }, { GROK_HOOK_EVENT: "PreToolUse" }]) assert.deepEqual(await fire(t, args, input, more), { code: 0, answer: {}, err: "" });
  const { wants } = await import("../plugins/decision-memory/hooks-handlers/on-pretool.mjs");
  assert.deepEqual(["server.key", "server.pem.pub", "a.md"].map((file) => wants({ tool_name: "read", tool_input: { file_path: file } })), [true, false, false]);
});
