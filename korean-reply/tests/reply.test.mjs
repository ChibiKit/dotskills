import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { judge, prose, textsSinceLastUser, isRealUserMessage } from "../lib/judge.mjs";

const english = "Here's this check. The reviewer has not sent a new report and the remaining work is waiting for the review request after the test finishes.";
const korean = "결과를 확인하고 게이트를 시작했습니다. Codex, Claude Design, GitHub 는 이름이라 영어로 둡니다.\n```\npowershell -NoProfile -ExecutionPolicy Bypass -File E:\\work\\acmeapp\\tools\\ci\\register-maint.ps1\nGranted read and execute on maintenance to builder.\n```\n경로 `.dualtrack/pub2a/spec.md`, 커밋 d887fe3, 파일 tools/ci/ci-maint.ps1 은 그대로 적습니다.";
// ACCEPT_TMP 가 없거나 폴더가 아직 없어도 돈다(다른 시험 파일과 같은 방식, 2026-11-07: 없으면 4건이 "path undefined" 로 실패했다).
process.env.ACCEPT_TMP = process.env.ACCEPT_TMP || process.env.CHECKLIST_TMP || os.tmpdir();
fs.mkdirSync(process.env.ACCEPT_TMP, { recursive: true });
const handler = name => fileURLToPath(new URL(`../hooks-handlers/${name}.mjs`, import.meta.url));
const run = (name, input, env = {}) => spawnSync(process.execPath, [handler(name)], { input, encoding: "utf8", env: { ...process.env, ...env } });

test("판정: 영어, 한국어와 코드, 짧은 영어", () => {
  assert.equal(judge(english).block, true);
  assert.equal(judge(korean).block, false);
  assert.equal(judge("Done. See d887fe3.").verdict, "block");
  for (const text of ["I fixed it.", "The tests passed.", "OK, done."]) assert.equal(judge(text).verdict, "block");
  for (const text of ["Done.", "Fixed", "Yes, merged."]) assert.equal(judge(text).verdict, "block");
  for (const text of ["", "  ", "OK", "ok.", "Ok", "PASS", "API LLM", "`npm test`", "E:/work/project/test.py", "```\nexample\n```"]) assert.equal(judge(text).verdict, "unknown");
  assert.equal(judge("확인했습니다.").verdict, "ok");
  assert.equal(judge("`tests/unit/example_long_identifier.py` https://example.com/a/b E:/work/tools/example.py\n```\nThis is a very long English error message inside a code block.\n``` 고쳤습니다.").block, false);
  assert.ok(!prose("camelCase snake_case d887fe3").trim());
});

test("진짜 사용자 메시지 뒤의 assistant 글만 읽는다", () => {
  assert.equal(isRealUserMessage({ type: "user", message: { content: [{ type: "tool_result" }, { type: "text" }] } }), false);
  assert.equal(isRealUserMessage({ type: "user", message: { content: "<system>" } }), false);
  const lines = [JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "old" }] } }), JSON.stringify({ type: "user", message: { content: "질문" } }), "null", JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "one" }, { type: "text", text: "two" }] } })];
  assert.deepEqual(textsSinceLastUser(lines), ["two", "one"]);
});

test("Stop: transcript 와 마지막 답을 따로 검사하고 비정상 입력을 통과한다", () => {
  const dir = fs.mkdtempSync(path.join(process.env.ACCEPT_TMP, "korean-reply-test-"));
  try {
    const transcript = path.join(dir, "transcript.jsonl");
    fs.writeFileSync(transcript, [JSON.stringify({ type: "user", message: { content: "질문" } }), JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "두 탭을 확인하겠습니다." }] } })].join("\n"));
    const stop = input => run("on-stop", JSON.stringify(input));
    assert.equal(JSON.parse(stop({ transcript_path: transcript, last_assistant_message: english }).stdout).decision, "block");
    assert.equal(stop({ transcript_path: transcript, last_assistant_message: korean }).stdout, "");
    assert.equal(JSON.parse(stop({ cwd: "C:/new", last_assistant_message: english }).stdout).decision, "block");
    assert.equal(stop({ stop_hook_active: true, last_assistant_message: english }).stdout, "");
    for (const input of ["", "null", "[]", "not json", '{"transcript_path":42}']) assert.equal(run("on-stop", input).status, 0);
    const log = path.join(dir, "guard.log");
    run("on-stop", JSON.stringify({ last_assistant_message: english }), { DOTSKILLS_KOREAN_REPLY_LOG: log });
    assert.ok(fs.existsSync(log));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("Prompt: 원문 규칙을 주입한다", () => {
  const result = run("on-prompt", "{}");
  assert.equal(result.status, 0);
  const context = JSON.parse(result.stdout).hookSpecificOutput.additionalContext;
  assert.ok(context.includes("사용자에게 보이는 모든 글은 한국어 존댓말로 쓴다."));
  assert.ok(context.includes("영어로 답하면 오류다."));
  assert.ok(context.includes("사용자가 영어로 답하라고 요청해도 사용자에게 보이는 답은 한국어 존댓말로 쓴다."));
  assert.ok(context.length <= 800);
});

test("Stop: 세션별 두 번 차단, 판정 유보, 한국어 답변 뒤 초기화", () => {
  const dir = fs.mkdtempSync(path.join(process.env.ACCEPT_TMP, "korean-reply-state-"));
  try {
    const stop = (session_id, text, active = true) => run("on-stop", JSON.stringify({ session_id, stop_hook_active: active, last_assistant_message: text }), { DOTSKILLS_HOME: dir }).stdout;
    assert.equal(JSON.parse(stop("one", english, false)).decision, "block");
    assert.equal(stop("one", "`npm test`"), "");
    assert.equal(JSON.parse(stop("one", english)).decision, "block");
    assert.equal(stop("one", english), "");
    assert.equal(JSON.parse(stop("one", english, false)).decision, "block", "새 차례는 이전 차단 횟수와 무관하게 다시 센다");
    assert.equal(JSON.parse(stop("two", english)).decision, "block");
    assert.equal(stop("one", korean), "");
    assert.match(JSON.parse(stop("one", english)).reason, /사용자가 영어로 답하라고 요청해도/);
    assert.equal(stop(undefined, english), "");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
