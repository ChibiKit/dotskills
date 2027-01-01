// 세션 시작 때의 청소: 끝난 세션의 기록만 지우고, 다른 곳에 활동·잠금·활성 표시가 있는 세션과 연결된 폴더 밖은 건드리지 않는다.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { grok } from "../../../scripts/hook-bridge.mjs";
import { handle } from "../hooks-handlers/on-session.mjs";

const BASE = fs.mkdtempSync(path.join(os.tmpdir(), "dm-clean-")), saved = { ...process.env };
after(() => {
  for (const name of ["DOTSKILLS_HOME", "DOTSKILLS_STATE_TTL_DAYS"]) if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name];
  fs.rmSync(BASE, { recursive: true, force: true });
});
const sha = (text) => createHash("sha256").update(text).digest("hex");
const UUID = "0a1b2c3d-1111-4222-8333-444455556666";
let n = 0;
function box() {
  const base = path.join(BASE, String(++n)), state = path.join(base, "dot", "state"), cwd = path.join(base, "repo");
  fs.mkdirSync(path.join(cwd, ".git"), { recursive: true }); fs.writeFileSync(path.join(cwd, ".git", "HEAD"), "ref: refs/heads/main\n");
  process.env.DOTSKILLS_HOME = path.join(base, "dot");
  delete process.env.DOTSKILLS_STATE_TTL_DAYS;
  const put = (file, days, root = state) => {
    const target = path.join(root, file), at = new Date(Date.now() - days * 86_400_000);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, "[]");
    fs.utimesSync(target, at, at);
    return target;
  };
  const start = () => handle({ session_id: "starting", cwd, hook_event_name: "SessionStart" });
  return { base, state, cwd, put, start };
}
const recordsOf = (put, session, days) => [put(`decision-memory/sessions/${sha(session).slice(0, 16)}.json`, days), put(`grok-context/${sha(session).slice(0, 16)}.0123456789abcdef01234567.json`, days)];

test("끝난 세션의 기록은 지우고, 어디에든 활동이 있는 세션의 기록은 남긴다", async () => {
  for (const [session, signal, days] of [
    [UUID, `p/${UUID}.json`, 1], [UUID, `p/active/${UUID}`, 30], [UUID, `p/${UUID}.json.lock`, 30], [UUID, `decision-read/repo-1/${sha(UUID)}.json`, 1],
    ["conv.7", "p/active/conv.7.json", 30], ["conv.7", `decision-read/repo-1/${sha("conv.7")}.json`, 1],
  ]) {
    const { put, start } = box();
    put(signal, days);
    const kept = recordsOf(put, session, 30), ended = recordsOf(put, "ended", 8), recent = recordsOf(put, "recent", 6);
    await start();
    assert.deepEqual(kept.map(fs.existsSync), [true, true], signal);
    assert.deepEqual(recent.map(fs.existsSync), [true, true], signal);
    assert.deepEqual(ended.map(fs.existsSync), [false, false], signal);
  }
});

test("기간은 엔진과 같은 설정을 따르고, 잘못된 값은 7일로 본다", async () => {
  const { put, start } = box(), eight = recordsOf(put, "ended", 8);
  process.env.DOTSKILLS_STATE_TTL_DAYS = "30";
  await start();
  assert.deepEqual(eight.map(fs.existsSync), [true, true]);
  process.env.DOTSKILLS_STATE_TTL_DAYS = "0";
  await start();
  assert.deepEqual(eight.map(fs.existsSync), [false, false]);
});

test("연결된 폴더 밖의 파일은 지우지 않는다", async () => {
  const { base, state, put, start } = box(), outside = path.join(base, "outside"), target = put("aaaa.json", 30, outside);
  fs.mkdirSync(path.join(state, "decision-memory"), { recursive: true });
  for (const link of ["grok-context", path.join("decision-memory", "sessions")]) fs.symlinkSync(outside, path.join(state, link), "junction");
  await start();
  assert.ok(fs.existsSync(target));
});

test("Grok 다리는 대기 글의 이름을 세션의 해시로 시작해, 활성 세션의 것인지 알 수 있게 한다", async () => {
  const { base, state, put, cwd } = box(), root = path.join(base, "plugin"), file = path.join(root, "hooks", "hooks.json");
  fs.mkdirSync(path.join(root, "hooks"), { recursive: true });
  fs.writeFileSync(path.join(root, "say.mjs"), 'export const handle = () => ({ hookSpecificOutput: { additionalContext: "대기 글" } });\n');
  const hook = [{ hooks: [{ type: "command", command: 'node "${CLAUDE_PLUGIN_ROOT}/say.mjs"' }] }];
  fs.writeFileSync(file, JSON.stringify({ hooks: { SessionStart: hook, UserPromptSubmit: hook } }));
  await grok("UserPromptSubmit", file, { session_id: UUID, cwd, prompt: "안녕" });
  const [name] = fs.readdirSync(path.join(state, "grok-context"));
  assert.ok(name.startsWith(`${sha(UUID).slice(0, 16)}.`), name);
  // 다른 세션이 시작해도 오래된 활성 세션의 대기 글은 그대로다.
  put(`grok-context/${name}`, 30);
  put(`p/active/${UUID}`, 30);
  await grok("SessionStart", file, { session_id: "other", cwd });
  assert.ok(fs.existsSync(path.join(state, "grok-context", name)));
});
