// node --test plugins/project-journal/tests/checklist.test.mjs   (temp folders under CHECKLIST_TMP or the OS temp dir)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseChecklist, analyze, summary } from "../scripts/checklist.mjs";

const base = process.env.CHECKLIST_TMP || os.tmpdir();
fs.mkdirSync(base, { recursive: true });
const here = path.dirname(fileURLToPath(import.meta.url));
const journal = path.join(here, "..", "scripts", "journal.mjs");
const fakeJev = path.join(here, "fake-jev.mjs");
const hook = name => path.join(here, "..", "hooks-handlers", name);

const FIXTURE = [
  "# CHECKLIST — 친구 알파 (2026-11-08)",
  "목표: 친구에게 줄 알파 빌드",
  "갱신: 2026-11-06 18:40",
  "",
  "자유 메모 줄 — 그대로 남아야 한다",
  "",
  "## 엔진 지원",
  "- [x] E01 RPG Maker MV/MZ 번역·적용·복원 — mode: parallel, evidence: GG-025",
  "- [~] E02 Ren'Py .rpyc 읽기 — mode: solo, after: E01, owner: codex",
  "- [ ] I01 이미지 번역 Unity — mode: parallel, after: E02",
  "  들여쓴 이어짐",
  "",
  "## 운영",
  "- [!] S01 운영 배포 — blocked: 사용자 결정",
  "- [ ] S02 문서 정리",
  "",
].join("\n");

function repo(text = FIXTURE) {
  const dir = fs.mkdtempSync(path.join(base, "pj-checklist-"));
  fs.mkdirSync(path.join(dir, ".git")); fs.writeFileSync(path.join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
  if (text !== null) fs.writeFileSync(path.join(dir, "CHECKLIST.md"), text);
  return dir;
}
const read = dir => fs.readFileSync(path.join(dir, "CHECKLIST.md"), "utf8");
// 회사 PC 의 진짜 키가 시험에서 실제 호출을 일으키지 않게 두 백엔드의 키·주소를 모두 지운다.
const noKeyEnv = () => {
  const env = { ...process.env };
  for (const k of ["TYPESAFE_API_KEY", "TYPESAFE_ENDPOINT", "OPENAI_API_KEY", "DECISIONS_BASE_URL", "OPENAI_BASE_URL", "JEV_BACKEND", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "XAI_API_KEY", "JEV_COMPAT_API_KEY"]) delete env[k];
  return { ...env, JEV_NO_CLI_FALLBACK: "1" };
};
const run = (dir, args, env = {}) => spawnSync(process.execPath, [journal, "checklist", ...args],
  { cwd: dir, encoding: "utf8", env: { ...noKeyEnv(), ...env } });
const items = dir => Object.fromEntries(parseChecklist(read(dir)).items.map(i => [i.id, i]));
const jevEnv = (dir, plan) => ({ JOURNAL_JEV_CMD: fakeJev, FAKE_JEV_PLAN: JSON.stringify(plan), FAKE_JEV_LOG: path.join(dir, "jev.log") });

test("show: per-section counts, in progress, blocked, next actionable (Korean)", () => {
  const dir = repo();
  const r = run(dir, ["show"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /엔진 지원 {2}완료 1\/3 · 진행 중 1 · 막힘 0 · 할 일 1/);
  assert.match(r.stdout, /운영 {2}완료 0\/2 · 진행 중 0 · 막힘 1 · 할 일 1/);
  assert.match(r.stdout, /진행 중\(이어서\) \(1\):\n {2}E02 Ren'Py \.rpyc 읽기 \(codex\)/);
  assert.match(r.stdout, /막힘 \(1\):\n {2}S01 운영 배포 — 사용자 결정/);
  assert.match(r.stdout, /다음 실행 가능 \(급한 순\) \(1\):\n {2}S02 /);
  assert.ok(!/다음 실행 가능[\s\S]*(S01|E02)/.test(r.stdout));                    // [!] 막힘은 다음 실행 가능에 없다
  assert.ok(!r.stdout.includes("[x] E01"));
  assert.match(run(dir, ["show", "--all"]).stdout, /\[x\] E01 RPG Maker MV\/MZ 번역·적용·복원 — mode: parallel, evidence: GG-025/);
  assert.equal(read(dir), FIXTURE);                                       // show never writes
});

test("add: allocates the next id per prefix, keeps other lines, updates 갱신", () => {
  const dir = repo();
  assert.equal(run(dir, ["add", "엔진 지원", "Unity 자산 읽기", "--kind", "feature", "--mode", "parallel", "--after", "E01+E02"]).status, 0);
  assert.equal(run(dir, ["add", "엔진 지원", "Godot 지원", "--kind", "rust", "--id", "E"]).status, 0);
  assert.equal(run(dir, ["add", "운영", "백업", "--kind", "infra", "--id", "S10"]).status, 0);
  assert.equal(run(dir, ["add", "새 섹션", "첫 항목", "--kind", "small"]).status, 0);
  const text = read(dir);
  const it = items(dir);
  assert.equal(it.I02.title, "Unity 자산 읽기");                          // prefix of the section's last item (I01)
  assert.deepEqual(it.I02.attrs, { kind: "feature", mode: "parallel", after: "E01+E02" });
  assert.equal(it.E03.title, "Godot 지원");
  assert.equal(it.S10.section, "운영");
  assert.equal(it.T01.section, "새 섹션");
  assert.ok(text.includes("자유 메모 줄 — 그대로 남아야 한다\n") && text.includes("  들여쓴 이어짐\n"));
  assert.ok(text.indexOf("I02 Unity") > text.indexOf("I01 이미지") && text.indexOf("I02 Unity") < text.indexOf("## 운영"));
  assert.match(text, /^갱신: \d{4}-\d\d-\d\d \d\d:\d\d$/m);
  assert.ok(!text.includes("갱신: 2026-11-06 18:40"));
  assert.ok(text.endsWith("\n## 새 섹션\n- [ ] T01 첫 항목 — kind: small\n"));
  // refusals change nothing
  const before = read(dir);
  assert.equal(run(dir, ["add", "운영", "x", "--kind", "small", "--id", "S10"]).status, 1);
  assert.equal(run(dir, ["add", "운영", "x", "--kind", "small", "--after", "Z99"]).status, 1);
  assert.equal(run(dir, ["add", "운영", "a — b", "--kind", "small"]).status, 1);
  assert.equal(run(dir, ["add", "운영", "x", "--kind", "small", "--mode", "fast"]).status, 1);
  assert.equal(read(dir), before);
});

test("start/done/block/todo keep attributes; done refuses open prerequisites unless --force", () => {
  const dir = repo();
  const r = run(dir, ["done", "I01"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /선행 항목이 아직 완료가 아니다: E02/);
  assert.equal(read(dir), FIXTURE);
  assert.equal(run(dir, ["done", "E02", "--evidence", "pytest 12 passed"]).status, 0);
  assert.deepEqual(items(dir).E02.attrs, { mode: "solo", after: "E01", owner: "codex", evidence: "pytest 12 passed" });
  assert.equal(items(dir).E02.status, "done");
  assert.equal(run(dir, ["start", "I01"]).status, 0);
  assert.equal(items(dir).I01.status, "doing");
  assert.equal(run(dir, ["block", "I01", "--reason", "자산 없음"]).status, 0);
  assert.deepEqual(items(dir).I01.attrs, { mode: "parallel", after: "E02", blocked: "자산 없음" });
  assert.equal(run(dir, ["todo", "I01"]).status, 0);
  assert.deepEqual(items(dir).I01.attrs, { mode: "parallel", after: "E02" }); // unblocked: reason dropped
  assert.equal(run(dir, ["start", "S01"]).status, 0);
  const dir2 = repo();
  assert.equal(run(dir2, ["done", "I01", "--force"]).status, 0);
  assert.equal(items(dir2).I01.status, "done");
  assert.equal(run(dir2, ["done", "Z99"]).status, 1);
});

test("CRLF and BOM are preserved; non-item lines kept verbatim", () => {
  const crlf = "\uFEFF" + FIXTURE.replace(/\n/g, "\r\n");
  const dir = repo(crlf);
  assert.equal(run(dir, ["start", "S02"]).status, 0);
  assert.equal(run(dir, ["add", "운영", "로그 정리", "--kind", "small"]).status, 0);
  const raw = fs.readFileSync(path.join(dir, "CHECKLIST.md"));
  assert.deepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const text = raw.subarray(3).toString("utf8");
  assert.ok(!/[^\r]\n/.test(text), "every line ends with CRLF");
  const expect = FIXTURE.replace(/\n/g, "\r\n")
    .replace(/갱신: [^\r]+/, text.match(/갱신: [^\r]+/)[0])
    .replace("- [ ] S02 문서 정리\r\n", "- [~] S02 문서 정리\r\n- [ ] S03 로그 정리 — kind: small\r\n");
  assert.equal(text, expect);
});

test("lock: concurrent adds all land with unique ids; a stale lock is cleared; a fresh lock blocks", async () => {
  const dir = repo();
  const n = 6;
  const codes = await Promise.all(Array.from({ length: n }, (_, k) => new Promise(res => {
    const c = spawn(process.execPath, [journal, "checklist", "add", "운영", `동시 ${k}`, "--kind", "small"], { cwd: dir, stdio: "ignore" });
    c.on("exit", res);
  })));
  assert.deepEqual(codes, Array(n).fill(0));
  const added = Object.values(items(dir)).filter(i => i.title.startsWith("동시 "));
  assert.equal(added.length, n);
  assert.equal(new Set(added.map(i => i.id)).size, n);
  assert.ok(!fs.existsSync(path.join(dir, "CHECKLIST.md.lock")));
  assert.deepEqual(fs.readdirSync(dir).filter(f => f.endsWith(".tmp")), []);

  const lock = path.join(dir, "CHECKLIST.md.lock");
  fs.writeFileSync(lock, "{}");
  const r = run(dir, ["start", "S02"], { JOURNAL_CHECKLIST_LOCK_WAIT_MS: "300" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /잠금을 얻지 못했다/);
  const old = new Date(Date.now() - 11 * 60 * 1000);
  fs.utimesSync(lock, old, old);
  assert.equal(run(dir, ["start", "S02"], { JOURNAL_CHECKLIST_LOCK_WAIT_MS: "300" }).status, 0);
  assert.equal(items(dir).S02.status, "doing");
  assert.ok(!fs.existsSync(lock));
});

test("triage writes mode/after/jev only at confidence >= 0.5, with the whole checklist as state", () => {
  const dir = repo();
  fs.appendFileSync(path.join(dir, "CHECKLIST.md"), "- [ ] S03 로그 수집\n");
  const env = jevEnv(dir, { S02: { mode: ["parallel", 0.82], after: ["E01", 0.71] }, S03: { mode: ["solo", 0.41], after: ["S02", 0.3] } });
  const r = run(dir, ["triage"], env);
  assert.equal(r.status, 0, r.stderr);
  const it = items(dir);
  assert.deepEqual(it.S02.attrs, { mode: "parallel", jev: "parallel 0.82", after: "E01" });
  assert.deepEqual(it.S03.attrs, {});
  assert.match(r.stdout, /S03: mode Jev 판정 보류/);
  assert.match(r.stdout, /after Jev 판정 보류/);
  const calls = fs.readFileSync(env.FAKE_JEV_LOG, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(calls.length, 4);                                           // two questions per untriaged todo
  assert.equal(calls[0].args[0], "choice");
  assert.ok(calls[0].args.includes("parallel=다른 항목과 동시에 진행 가능") && calls[0].args.includes("solo=자원·파일·순서 충돌로 단독 진행"));
  assert.ok(calls[1].args.includes("none=선행 항목 없음") && calls[1].args.includes("E01=RPG Maker MV/MZ 번역·적용·복원"));
  assert.ok(calls[0].state.includes("대상 항목: S02 문서 정리") && calls[0].state.includes("- [~] E02 Ren'Py .rpyc 읽기"));
  // explicit ids re-triage even when mode exists; existing after is extended, not replaced
  const r2 = run(dir, ["triage", "I01"], jevEnv(dir, { I01: { mode: ["solo", 0.9], after: ["S02", 0.6] } }));
  assert.equal(r2.status, 0, r2.stderr);
  assert.deepEqual(items(dir).I01.attrs, { mode: "solo", after: "E02+S02", jev: "solo 0.90" });
});

test("triage shows the Jev credit fallback to Decisions in one line", () => {
  const dir = repo();
  const r = run(dir, ["triage", "S02"], jevEnv(dir, { fallback: true, S02: { mode: ["parallel", 0.8], after: ["none", 0.9] } }));
  assert.equal(r.status, 0, r.stderr);
  assert.equal((r.stdout.match(/Jev 크레딧 부족 → Decisions API 로 대신 판단/g) || []).length, 1);
  assert.match(r.stdout, /S02: mode: parallel \(0\.80\).*\[decisions\]/);
  assert.equal((r.stdout.match(/Jev 크레딧을 충전해 주세요/g) || []).length, 1, "충전 알림은 한 번");
});

test("triage with all confidences low changes nothing; unknown id refuses", () => {
  const dir = repo();
  const r = run(dir, ["triage"], jevEnv(dir, { "*": { mode: ["solo", 0.2], after: ["none", 0.1] } }));
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Jev 판정 보류/);
  assert.equal(read(dir), FIXTURE);
  assert.equal(run(dir, ["triage", "Z99"], jevEnv(dir, {})).status, 1);
});

test("triage without Jev (exit 3 / missing script / API error) prints a clear message and changes nothing", () => {
  const dir = repo();
  const r = run(dir, ["triage"], jevEnv(dir, { exit: 3 }));
  assert.equal(r.status, 3);
  assert.match(r.stdout, /Jev 를 쓸 수 없다: 키가 없다: TYPESAFE_API_KEY\(Jev\)·OPENAI_API_KEY\(OpenAI Decisions\) 둘 다 없다.*바꾸지 않았다/);
  const r2 = run(dir, ["triage"], { JOURNAL_JEV_CMD: path.join(dir, "missing-jev.mjs") });
  assert.equal(r2.status, 3);
  assert.match(r2.stdout, /jev\.mjs 를 찾지 못했다/);
  const r3 = run(dir, ["triage"], jevEnv(dir, { exit: 1 }));
  assert.equal(r3.status, 1);
  assert.match(r3.stdout, /Jev 호출 실패/);
  assert.equal(read(dir), FIXTURE);
  assert.ok(!fs.existsSync(path.join(dir, "CHECKLIST.md.lock")));
});

test("no CHECKLIST.md / not a git repo: clear message, exit 1", () => {
  const dir = repo(null);
  const r = run(dir, ["show"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /CHECKLIST\.md 가 없다/);
  assert.equal(run(dir, []).status, 2);                                   // usage
  const outside = fs.mkdtempSync(path.join(base, "pj-nogit-"));
  if (!fs.existsSync(path.join(path.parse(outside).root, ".git"))) assert.match(run(outside, ["show"]).stderr, /git 저장소가 아니다/);
});

const runHook = (name, input) => spawnSync(process.execPath, [hook(name)], { input: JSON.stringify(input), encoding: "utf8" });

test("SessionStart adds the checklist summary (even without JOURNAL.md) and stays quiet without either", () => {
  const dir = repo();
  const out = JSON.parse(runHook("on-session-start.mjs", { cwd: dir, hook_event_name: "SessionStart" }).stdout);
  const ctx = out.hookSpecificOutput.additionalContext;
  assert.match(ctx, /\[project-journal\] 체크리스트 /);
  assert.match(ctx, /진행 중\(이어서\): E02/);
  assert.match(ctx, /막힘: S01 운영 배포\(사용자 결정\)/);
  assert.match(ctx, /다음 실행 가능 \(1\):\n- S02 /);
  fs.writeFileSync(path.join(dir, "JOURNAL.md"), "# JOURNAL\n\n## 지금\n- [ ] 일하는 중\n\n## 확정\n\n## 폐기\n");
  const both = JSON.parse(runHook("on-session-start.mjs", { cwd: dir }).stdout).hookSpecificOutput.additionalContext;
  assert.ok(both.indexOf("일하는 중") >= 0 && both.indexOf("일하는 중") < both.indexOf("체크리스트"));
  const none = JSON.parse(runHook("on-session-start.mjs", { cwd: repo(null) }).stdout);
  assert.deepEqual(none, { suppressOutput: true });
});

test("PreCompact and PostCompact include the checklist summary", () => {
  const dir = repo();
  const pre = JSON.parse(runHook("on-compact.mjs", { cwd: dir, hook_event_name: "PreCompact" }).stdout);
  assert.match(pre.systemMessage, /체크리스트[\s\S]*다음 실행 가능/);
  const post = JSON.parse(runHook("on-compact.mjs", { cwd: dir, hook_event_name: "PostCompact" }).stdout);
  assert.match(post.hookSpecificOutput.additionalContext, /진행 중\(이어서\): E02/);
  const none = JSON.parse(runHook("on-compact.mjs", { cwd: repo(null), hook_event_name: "PreCompact" }).stdout);
  assert.deepEqual(none, { suppressOutput: true });
});

// ---- 급한 순 정렬: urgency → 기다리는 항목 수 → 파일 순서 (고정 순서가 아니다) ----
const urgencyList = e01 => [
  "## 섹션",
  "- [ ] A01 낮은 급함 — urgency: P3",
  "- [ ] B01 등급 없음(=P2)",
  "- [ ] C01 P1 이고 기다리는 항목 없음 — urgency: P1",
  "- [ ] D01 P1 이고 둘이 기다림 — urgency: P1",
  `- [ ] E01 바꿔 보는 항목 — urgency: ${e01}`,
  "- [ ] F02 D01 을 기다림 — after: D01",
  "- [ ] F03 D01 을 기다림 — after: D01",
  "- [x] Z01 완료",
  "- [ ] G01 선행 미완료라 빠진다 — urgency: P0, after: F02",
  "",
].join("\n");
const nextIds = t => analyze(parseChecklist(t)).next.map(it => it.id);

test("next order: P0 before P1, more waiters first within a grade, changing urgency changes the order", () => {
  const a = nextIds(urgencyList("P0"));
  assert.deepEqual(a, ["E01", "D01", "C01", "B01", "A01"]);                 // P0 → P1(기다림 2 → 0) → P2 → P3
  const b = nextIds(urgencyList("P3"));
  assert.deepEqual(b, ["D01", "C01", "B01", "A01", "E01"]);                 // 같은 P3 는 파일 순서(A01 이 앞)
  const c = nextIds(urgencyList("P1"));
  assert.deepEqual(c, ["D01", "C01", "E01", "B01", "A01"]);                 // 같은 P1·기다림 0 은 파일 순서
  // 선행이 끝나면 기다리던 항목이 들어오고, 그 항목의 P0 이 맨 앞으로 간다.
  const done = urgencyList("P2").replace("- [ ] D01", "- [x] D01").replace("after: F02", "after: D01");
  assert.equal(nextIds(done)[0], "G01");
});

test("next list shows urgency and waiter count; urgency defaults to P2", () => {
  const s = summary(urgencyList("P0"));
  assert.match(s, /^- E01 [^\n]*P0 · 기다림 0$/m);
  assert.match(s, /^- D01 [^\n]*P1 · 기다림 2$/m);
  assert.ok(s.indexOf("- E01") < s.indexOf("- D01") && s.indexOf("- D01") < s.indexOf("- C01"));
  assert.match(summary("## 섹션\n- [ ] B01 등급 없음\n"), /P2 · 기다림 0/);
});
