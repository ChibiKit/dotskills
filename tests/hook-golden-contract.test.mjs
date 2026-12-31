// 다섯 호스트의 훅 입력과 출력을 고정한다. 같은 JSON 을 엔진 쪽 engine/tests/workflow/hook_golden.rs 도 읽는다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { normalizeHookEvent, renderHookAnswer } from "../scripts/lib/hooks/normalize.mjs";

const { inputs, answers } = JSON.parse(fs.readFileSync(new URL("./hook-golden-contract.json", import.meta.url), "utf8"));
const HOSTS = ["claude", "codex", "antigravity", "opencode", "grok"], EVENTS = ["SessionStart", "PreToolUse", "PostToolUse"];

test("다섯 호스트와 세 이벤트가 모두 들어 있다", () => {
  for (const list of [inputs, answers]) for (const host of HOSTS) for (const event of EVENTS) assert.ok(list.some((item) => item.host === host && item.event === event), `${host} ${event}`);
});
for (const { host, event, name, payload, normalized } of inputs) test(`입력: ${host} ${event} ${name}`, () => assert.deepEqual(normalizeHookEvent(host, event, payload), normalized));
for (const { host, event, output, ...answer } of answers) test(`출력: ${host} ${event} ${Object.keys(answer)[0] ?? "할 말 없음"}`, () => assert.equal(JSON.stringify(renderHookAnswer(host, event, answer)), JSON.stringify(output)));

test("환경변수가 달라도 같은 값을 낸다", () => {
  const { host, event, payload, normalized } = inputs.find((item) => item.host === "claude" && item.event === "PreToolUse"), saved = process.env.GROK_HOOK_EVENT;
  process.env.GROK_HOOK_EVENT = "pre_tool_use";
  try { assert.deepEqual(normalizeHookEvent(host, event, payload), normalized); } finally { if (saved === undefined) delete process.env.GROK_HOOK_EVENT; else process.env.GROK_HOOK_EVENT = saved; }
});
