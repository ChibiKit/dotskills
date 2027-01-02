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

/** 훅이 받을 도구 이름. 이 표와 다르면 훅이 조용히 불리지 않거나 너무 자주 불린다. */
const MATCHERS = {
  jev: { "on-pre-dispatch": "Agent|Task|Bash" },
  "blind-audit": { "on-pre-dispatch": "Bash|PowerShell" },
  "verify-harness": { "on-pre-write": "Write|Edit|MultiEdit|NotebookEdit|apply_patch", "on-pre-shell-py": "Bash|PowerShell|shell|shell_command|exec_command", "on-hub-pretool": "Write|Edit|MultiEdit|NotebookEdit|apply_patch|Bash|PowerShell|shell|shell_command|exec_command|Agent|Task|spawn_agent|subagent" },
};
for (const [name, expected] of Object.entries(MATCHERS)) test(`${name} hooks.json 은 정한 도구에만 걸린다`, () => {
  const { hooks } = JSON.parse(fs.readFileSync(new URL(`../plugins/${name}/hooks/hooks.json`, import.meta.url), "utf8"));
  const stops = name === "verify-harness" ? ["on-hub-stop"] : [];
  assert.deepEqual(Object.keys(hooks), ["PreToolUse", ...(stops.length ? ["Stop"] : [])]);
  assert.deepEqual((hooks.Stop ?? []).flatMap((group) => group.hooks).map(({ command }) => /([\w-]+)\.mjs"$/.exec(command)[1]), stops);
  const found = hooks.PreToolUse.map(({ matcher, hooks: [{ command }, ...rest] }) => { assert.equal(rest.length, 0); return [/([\w-]+)\.mjs"$/.exec(command)[1], matcher]; });
  assert.deepEqual(found, Object.entries(expected));
});

test("plugin hook manifests register commands with existing handlers", () => {
  const plugins = new URL("../plugins/", import.meta.url);
  for (const name of fs.readdirSync(plugins)) {
    const root = new URL(name + "/", plugins);
    const dir = new URL("hooks/", root);
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir).filter(file => file.endsWith(".json"))) {
      const { hooks } = JSON.parse(fs.readFileSync(new URL(file, dir), "utf8"));
      assert.ok(Object.keys(hooks).length, name);
      for (const groups of Object.values(hooks)) {
        assert.ok(groups.length, name);
        for (const group of groups) {
          assert.ok(group.hooks.length, name);
          for (const { command } of group.hooks) {
            if (command === "dotskills tmp-clean --auto") continue;
            const handler = /^node "\$\{CLAUDE_PLUGIN_ROOT\}\/(hooks-handlers\/[\w-]+\.mjs)"$/.exec(command)?.[1];
            assert.ok(handler && fs.statSync(new URL(handler, root)).isFile(), name);
          }
        }
      }
    }
  }
});
