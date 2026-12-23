// 결정 훅 네 개: 프롬프트 블록, 읽기 관문, DB 로 확인하는 Stop, 압축 뒤 되살리기. 훅을 실제 프로세스로 돌린다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isAutomatic, signalOf } from "../lib/signals.mjs";
import { needsReadGate } from "../lib/tool-gate.mjs";

const PLUGIN = fileURLToPath(new URL("..", import.meta.url));

function fixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "dm-hooks-")), cwd = path.join(base, "repo"), dot = path.join(base, "dot");
  fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
  const env = { ...process.env, DOTSKILLS_HOME: dot };
  for (const name of ["DM_DB", "DM_CLI", "DUALTRACK_CODEX", "BLIND_AUDIT_WORKER"]) delete env[name];
  const node = (args, input = "", extra = {}) => spawnSync(process.execPath, args, { cwd, env: { ...env, ...extra }, input, encoding: "utf8", timeout: 20000, windowsHide: true });
  const dm = (...args) => { const r = node([path.join(PLUGIN, "scripts", "dm.mjs"), ...args]); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout); };
  /** 훅의 출력. 할 말이 없으면 null. */
  const hook = (name, input = {}, { args = [], extra } = {}) => {
    const r = node([path.join(PLUGIN, "hooks-handlers", `on-${name}.mjs`), ...args], JSON.stringify({ session_id: "s1", cwd, ...input }), extra);
    assert.deepEqual([r.status, r.stderr], [0, ""]);
    return r.stdout ? JSON.parse(r.stdout) : null;
  };
  const prompt = (text, input = {}, options) => hook("prompt", { hook_event_name: "UserPromptSubmit", prompt: text, ...input }, options)?.hookSpecificOutput.additionalContext ?? "";
  const session = (event, input = {}, options) => hook("session", { hook_event_name: event, ...input }, options)?.hookSpecificOutput.additionalContext ?? "";
  const stop = (input = {}) => hook("stop", { hook_event_name: "Stop", ...input });
  const decide = (text, ...args) => dm("add", "decision", "--text", text, ...args);
  const correct = (text, ...args) => dm("add", "correction", "--text", text, "--enforce", "none", "시험", ...args);
  return { base, cwd, dot, hook, prompt, session, stop, decide, correct, checklist: (text) => fs.writeFileSync(path.join(cwd, "CHECKLIST.md"), text) };
}

test("정정이 많아도 관련 결정 한 자리는 남고, 긴 기록이 있어도 1KB 안에 모두 들어간다", () => {
  const { prompt, decide, correct } = fixture();
  for (let i = 0; i < 6; i++) correct(`번역모델 정정 ${i} ${"가".repeat(700)}`);
  const { id } = decide(`번역모델 기본값은 알파다 ${"나".repeat(700)}`);
  const text = prompt("번역모델 알려줘");
  assert.equal(text.split("\n").length, 4, text);
  assert.match(text, new RegExp(`\\n- 결정 #${id} `));
  assert.ok(Buffer.byteLength(text) <= 1024, String(Buffer.byteLength(text)));
});

test("대체된 결정은 붙지 않고, 같은 세션에는 한 번만, 압축하면 다시 붙는다", () => {
  const { prompt, session, decide } = fixture();
  decide("배포서버는 알파다"); decide("배포서버는 베타다", "--replaces", "1");
  const first = prompt("배포서버 어디였지");
  assert.ok(first.includes("베타") && !first.includes("알파"), first);
  assert.equal(prompt("배포서버 다시"), "");
  assert.ok(prompt("배포서버 다시", { session_id: "s2" }).includes("베타"), "다른 세션에는 따로 붙는다");
  assert.ok(session("PostCompact").includes("베타"));
  assert.ok(prompt("배포서버 다시").includes("베타"), "압축하면 이미 넣은 기록을 비운다");
  assert.equal(prompt("날씨가 어떤지"), "", "관련 없는 말에는 붙지 않는다");
  decide("Déploiement le vendredi");
  assert.match(prompt("Quand est le déploiement"), /vendredi/);
});

test("압축은 이번 턴의 기록 검사까지 지우지 않는다", () => {
  const { prompt, session, stop, decide } = fixture();
  decide("첫 결정");
  prompt("앞으로 배포는 금요일에 한다");
  session("SessionStart", { source: "compact" });
  assert.equal(stop()?.decision, "block");
});

test("Stop: 기록이 없으면 두 번까지 막고, DB 에 기록이 생기면 바로 놓아준다", () => {
  const { prompt, stop, decide, correct } = fixture();
  assert.equal(stop(), null, "프롬프트를 본 적이 없으면 막지 않는다");
  prompt("앞으로 배포는 금요일에 한다");
  const blocked = stop();
  assert.equal(blocked.decision, "block");
  assert.match(blocked.reason, /add decision --cwd ".*repo" --text[\s\S]*--replaces <번호>/);
  assert.equal(stop({ stop_hook_active: true }).decision, "block");
  assert.equal(stop({ stop_hook_active: true }), null, "세 번째는 막지 않는다");

  prompt("이제부터 커밋은 영어로 하자");
  decide("커밋은 영어로 쓴다");
  assert.equal(stop(), null);

  prompt("아니, 커밋은 한국어로 쓰지 마");
  decide("이것은 정정이 아니라 결정이다");
  assert.match(stop().reason, /add correction/, "정정은 정정으로 남겨야 한다");
  correct("커밋에 한국어를 쓰지 않는다");
  assert.equal(stop(), null);

  prompt("오늘 뭐 했어?");
  assert.equal(stop(), null);
});

test("Stop 이 막아 같은 발화가 다시 와도 막은 횟수는 처음으로 돌아가지 않는다", () => {
  const { prompt, stop } = fixture();
  for (let i = 0; i < 2; i++) { prompt("앞으로 배포는 금요일에 한다"); assert.equal(stop().decision, "block"); }
  prompt("앞으로 배포는 금요일에 한다");
  assert.equal(stop(), null);
});

test("이번 턴에 생긴 충돌만 Stop 에서 막고, 전부터 있던 충돌은 프롬프트에서 한 번 알린다", () => {
  const { prompt, stop, session, decide, checklist } = fixture();
  checklist("- [ ] E01 옛 일 dm #1\n- [ ] E02 다른 일 dm #3\n");
  decide("가나다 하나"); decide("가나다 둘", "--replaces", "1"); decide("라마바 하나");
  assert.match(prompt("진행 상황 알려줘"), /E01: dm #1 은 #2/);
  assert.equal(prompt("계속 진행해줘"), "", "같은 충돌은 되풀이하지 않는다");
  assert.equal(stop(), null, "전부터 있던 충돌로는 막지 않는다");
  prompt("라마바 바꿔줘");
  decide("라마바 둘", "--replaces", "3");
  const { reason } = stop();
  assert.ok(reason.includes("E02: dm #3 은 #4") && !reason.includes("E01"), reason);
  checklist("- [ ] E01 옛 일 dm #1\n- [ ] E02 다른 일 dm #4\n");
  assert.equal(stop(), null);
  assert.match(session("SessionStart", { source: "startup" }), /## 결정 충돌\n- E01/);
});

test("읽기 관문: 편집 전에 한 번 전달하고, 새 결정이 생기면 다시 전달한다", () => {
  const { hook, decide } = fixture();
  const edit = (input = {}) => hook("pretool", { hook_event_name: "PreToolUse", tool_name: "Edit", tool_input: {}, ...input })?.hookSpecificOutput;
  assert.equal(edit(), undefined, "기록이 없으면 지나간다");
  decide("첫 결정");
  assert.equal(hook("pretool", { tool_name: "Bash", tool_input: { command: "ls" } }), null);
  const denied = edit();
  assert.equal(denied.permissionDecision, "deny");
  assert.match(denied.permissionDecisionReason, /첫 결정/);
  assert.equal(edit(), undefined);
  assert.equal(edit({ agent_id: "a1" }), undefined, "부모가 읽었으면 하위 에이전트도 지나간다");
  decide("둘째 결정");
  assert.match(edit().permissionDecisionReason, /둘째 결정/);
});

test("작업자와 자동 입력에는 아무 일도 하지 않는다", () => {
  const { base, cwd, prompt, session, stop, hook, decide } = fixture();
  decide("배포서버는 알파다");
  assert.equal(prompt("앞으로 배포서버 금지", {}, { extra: { DUALTRACK_CODEX: "1" } }), "");
  assert.equal(prompt("앞으로 배포서버 금지", { source: "poll_event" }), "");
  assert.equal(prompt("[dotskills 훅 — 사용자가 쓴 글이 아님]\n앞으로 배포서버 금지"), "");
  assert.equal(stop(), null);
  fs.writeFileSync(path.join(cwd, ".blind-audit-worker"), "");
  assert.equal(prompt("앞으로 배포서버 금지"), "");
  assert.equal(session("SessionStart"), "");
  assert.equal(hook("pretool", { tool_name: "Edit", tool_input: {} }), null);
  const blind = path.join(base, "secreview-1");
  fs.mkdirSync(path.join(blind, ".git"), { recursive: true });
  assert.equal(prompt("앞으로 배포서버 금지", { cwd: blind }), "");
});

test("project-journal 이 요약을 넣는 호스트에서는 요약을 겹쳐 넣지 않는다", () => {
  const { base, session, decide } = fixture(), journal = path.join(base, "project-journal");
  decide("배포서버는 알파다");
  assert.match(session("SessionStart", {}, { args: ["--journal", journal] }), /알파/, "그 폴더가 없으면 직접 넣는다");
  fs.mkdirSync(journal);
  assert.equal(session("SessionStart", {}, { args: ["--journal", journal] }), "");
});

test("입력이 깨졌거나 상태를 못 쓰면 막지 않는다. 프롬프트 원문은 저장하지 않는다", () => {
  const { dot, prompt, stop } = fixture(), sessions = path.join(dot, "state", "decision-memory", "sessions");
  const broken = spawnSync(process.execPath, [path.join(PLUGIN, "hooks-handlers", "on-stop.mjs")], { input: "{", encoding: "utf8" });
  assert.deepEqual([broken.status, broken.stdout], [0, ""]);
  prompt("앞으로 비밀문구 금지");
  assert.ok(!fs.readdirSync(sessions).some((name) => fs.readFileSync(path.join(sessions, name), "utf8").includes("비밀문구")));
  const [file] = fs.readdirSync(sessions);
  fs.rmSync(path.join(sessions, file));
  fs.mkdirSync(path.join(sessions, file));
  prompt("앞으로 배포 금지");
  assert.equal(stop(), null);
});

test("신호와 관문 판정", () => {
  assert.deepEqual(["앞으로 이렇게 하자", "아니, 그거 말고", "건드리지 마", "이걸로 할까요?", "```\n금지\n``` 확인해줘", "고마워"].map(signalOf), ["decision", "correction", "correction", null, null, null]);
  assert.deepEqual(["<task-notification>", "[push-worktree-cleanup 자동 — 사용자가 쓴 글이 아님]\nx", "[1] 하자"].map(isAutomatic), [true, true, false]);
  const gated = [["Task", {}], ["Bash", { command: "cd x && codex exec y" }], ["shell", { command: ["codex", "exec", "x"] }], ["PowerShell", { command: "node C:\\t\\track.mjs run a" }]];
  const open = [["Read", {}], ["Bash", { command: "echo 'codex exec'" }], ["Bash", { command: "codex --version" }], ["Bash", {}]];
  assert.deepEqual([...gated, ...open].map(([tool, input]) => needsReadGate(tool, input)), [...gated.map(() => true), ...open.map(() => false)]);
});
