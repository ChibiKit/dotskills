// 두 단계 전달: 세션 시작에는 짧은 목록, 도구 호출 전에는 그 대상에 걸린 기록만. 일반은 알리고, 치명·보안·파괴·반복 위반은 한 번만 짧게 막는다.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { handle as pretool } from "../hooks-handlers/on-pretool.mjs";
import { handle as promptHook } from "../hooks-handlers/on-prompt.mjs";
import { handle as sessionHook } from "../hooks-handlers/on-session.mjs";
import { openStore } from "../lib/store.mjs";

// 이 시험은 한국어 문구를 견준다. 기계의 언어에 기대지 않는다.
process.env.DOTSKILLS_LANG = "ko";

const PLUGIN = fileURLToPath(new URL("..", import.meta.url)), CLI = path.join(PLUGIN, "scripts", "dm.mjs");
const BASE = fs.mkdtempSync(path.join(os.tmpdir(), "dm-two-tier-")), saved = { ...process.env };
for (const name of ["DUALTRACK_CODEX", "BLIND_AUDIT_WORKER", "GROK_HOOK_EVENT"]) delete process.env[name];
after(() => { Object.assign(process.env, saved); fs.rmSync(BASE, { recursive: true, force: true }); });

let n = 0;
/** 임시 저장소와 DB. records 는 [종류, 내용, 나머지]. */
function box(records = []) {
  const base = path.join(BASE, String(++n)), cwd = path.join(base, "shop"), db = path.join(base, "m.db"), dot = path.join(base, "dot");
  fs.mkdirSync(path.join(cwd, ".git"), { recursive: true }); fs.writeFileSync(path.join(cwd, ".git", "HEAD"), "ref: refs/heads/main\n");
  Object.assign(process.env, { DOTSKILLS_HOME: dot, DM_DB: db });
  const change = (run) => { const store = openStore(db); try { return run(store); } finally { store.close(); } };
  const add = (kind, text, rest = {}) => change((store) => store.add(kind, { text, ...rest }).id);
  change((store) => { for (const [kind, text, rest = {}] of records) store.add(kind, { text, ...rest }); });
  /** { deny, context } */
  const call = async (tool_name, tool_input, input = {}) => {
    const out = (await pretool({ session_id: "s1", cwd, hook_event_name: "PreToolUse", tool_name, tool_input, ...input }))?.hookSpecificOutput ?? {};
    assert.ok(!(out.additionalContext && out.permissionDecision), "알릴 때는 허가 여부를 적지 않는다");
    return { deny: out.permissionDecision === "deny" ? out.permissionDecisionReason : "", context: out.additionalContext ?? "" };
  };
  const edit = (file_path, input) => call("Edit", { file_path }, input), bash = (command, input) => call("Bash", { command }, input);
  const session = async (event = "SessionStart") => (await sessionHook({ session_id: "s1", cwd, hook_event_name: event }))?.hookSpecificOutput.additionalContext ?? "";
  return { base, cwd, db, dot, change, add, call, edit, bash, session };
}
const NOTHING = { deny: "", context: "" }, bytes = (text) => Buffer.byteLength(text);
const lines = (text) => text.split("\n").length;

test("기록이 아무리 많아도 전체를 쏟아내지 않는다", async () => {
  const many = Array.from({ length: 200 }, (_, i) => [i % 3 ? "decision" : "correction", `일반 규칙 ${i} ${"가".repeat(300)}`, { scope: "src/", grade: "normal" }]);
  const { edit } = box(many);
  assert.deepEqual(await edit("docs/a.md"), NOTHING, "걸리지 않으면 아무것도 싣지 않는다");
  const { deny, context } = await edit("src/a.ts");
  assert.equal(deny, "");
  assert.ok(bytes(context) > 0 && bytes(context) <= 1024, String(bytes(context)));
  assert.ok(!fs.existsSync(path.join(PLUGIN, "lib", "read-gate.mjs")) && !fs.existsSync(path.join(PLUGIN, "scripts", "read-gate.mjs")));
});

test("일반 기록은 스코프에 걸릴 때만 막지 않고 알리며, 같은 세션에 되풀이하지 않는다", async () => {
  const { edit, bash, call, session, add } = box([
    ["decision", "버튼은 파란색", { scope: "src/ui/" }], ["correction", "버튼 문구는 존댓말", { scope: "src/ui/" }],
    ["decision", "릴리스는 금요일", { scope: "release" }], ["decision", "스코프 없는 일반 결정"], ["decision", "이름만 적은 결정", { scope: "shop" }],
  ]);
  const first = await edit("src/ui/button.ts");
  assert.equal(first.deny, "");
  assert.match(first.context, /결정 #1 [\s\S]*파란색/);
  assert.match(first.context, /정정 #1 [\s\S]*존댓말/);
  assert.doesNotMatch(first.context, /금요일|스코프 없는|이름만/);
  assert.deepEqual(await edit("src/ui/button.ts"), NOTHING);
  assert.match((await bash("npm run release")).context, /금요일/);
  assert.match((await call("Task", { prompt: "release 노트를 쓴다" }, { session_id: "s2" })).context, /금요일/);
  assert.deepEqual(await edit("src/uikit/a.ts", { session_id: "s3" }), NOTHING, "비슷한 폴더 이름은 다른 곳이다");
  add("decision", "버튼은 둥글게", { scope: "src/ui/" });
  const next = await edit("src/ui/button.ts");
  assert.ok(next.context.includes("둥글게") && !next.context.includes("파란색"), "새로 생긴 것만 싣는다");
  await session("PostCompact");
  assert.match((await edit("src/ui/button.ts")).context, /파란색/, "압축하면 문맥에서 사라졌으므로 다시 싣는다");
});

test("프롬프트에 이미 붙인 일반 기록은 도구 호출 전에 또 싣지 않는다", async () => {
  const { cwd, edit } = box([["decision", "버튼색은 파란색", { scope: "src/ui/" }]]);
  assert.match((await promptHook({ session_id: "s1", cwd, prompt: "버튼색은 뭐였지" })).hookSpecificOutput.additionalContext, /파란색/);
  assert.deepEqual(await edit("src/ui/a.ts"), NOTHING);
});

test("치명·보안·파괴 등급은 걸린 것만 3~5줄로 한 번 막고, 그다음에는 지나간다", async () => {
  for (const grade of ["critical", "security", "destructive"]) for (const kind of ["decision", "correction"]) {
    const { edit, session } = box([[kind, `결제 금액은 서버에서만 정한다 ${"가".repeat(4000)}`, { grade, scope: "src/pay/" }], ["decision", "버튼은 파란색", { scope: "src/pay/" }]]);
    assert.deepEqual(await edit("src/ui/a.ts"), NOTHING, "스코프 밖은 막지 않는다");
    const { deny } = await edit("src/pay/a.ts");
    assert.match(deny, /결제 금액/, `${grade} ${kind}`);
    assert.doesNotMatch(deny, /파란색/, "일반 기록은 막는 글에 섞지 않는다");
    assert.ok(lines(deny) >= 3 && lines(deny) <= 5 && bytes(deny) < 1500, `${lines(deny)}줄 ${bytes(deny)}B`);
    assert.match(deny, new RegExp(`show ${kind}:1 `));
    const second = await edit("src/pay/a.ts");
    assert.equal(second.deny, "");
    assert.match(second.context, /파란색/);
    assert.deepEqual(await edit("src/pay/b.ts"), NOTHING);
    await session("PostCompact");
    const later = await edit("src/pay/a.ts");
    assert.equal(later.deny, "", "압축한 뒤에도 같은 세션에서는 다시 막지 않는다");
    assert.match(later.context, /결제 금액/, "대신 알린다");
    assert.match((await edit("src/pay/a.ts", { session_id: "other" })).deny, /결제 금액/);
  }
});

test("치명 기록이 수백 건 걸려도 다섯 줄을 넘지 않고, 한 번만 막는다", async () => {
  const { edit } = box(Array.from({ length: 70 }, (_, i) => ["decision", `규칙 ${i}`, { grade: "critical" }]));
  let denied = 0;
  for (let answer; (answer = await edit("a.ts")).deny; denied++) {
    assert.ok(lines(answer.deny) <= 5 && bytes(answer.deny) < 1500, answer.deny);
    assert.ok(denied < 5, "끝나지 않는다");
  }
  assert.equal(denied, 1);
});

test("셸 명령의 파괴 규칙은 그 명령에만 걸린다", async () => {
  const { bash, edit } = box([["correction", "main 에 강제로 밀지 않는다", { grade: "destructive", scope: "git push" }]]);
  for (const command of ["git status", "git commit -m x", "npm test"]) assert.deepEqual(await bash(command), NOTHING, command);
  assert.deepEqual(await edit("a.ts"), NOTHING);
  assert.match((await bash("npm test && git push origin main --force")).deny, /강제로/);
  assert.deepEqual(await bash("git push origin main"), NOTHING);
});

test("등급이 없는 옛 기록도 보안·파괴를 말하면 막고, normal 이라고 적으면 막지 않는다", async () => {
  for (const text of ["API 키를 커밋하지 마라", "비밀번호를 로그에 남기지 않는다", "rm -rf 를 쓰지 않는다", "Never force push", "백업 파일을 삭제하지 않는다"]) {
    assert.match((await box([["correction", text]]).edit("a.ts")).deny, /정정 #1/, text);
    assert.deepEqual(await box([["correction", text, { grade: "normal" }]]).edit("a.ts"), NOTHING, text);
  }
  for (const text of ["토큰 사용량을 표로 적는다", "버튼은 파란색", "키보드 단축키를 추가한다"]) assert.deepEqual(await box([["decision", text]]).edit("a.ts"), NOTHING, text);
});

test("최근에 같은 일을 또 정정했으면 반복 위반으로 막고, 오래됐거나 한 번뿐이면 막지 않는다", async () => {
  const old = new Date(Date.now() - 90 * 86_400_000).toISOString(), scope = "docs/";
  const pair = ["보고서 제목은 한국어로 짧게 적는다", "보고서 제목은 반드시 한국어로 짧게 적는다"];
  assert.match((await box(pair.map((text) => ["correction", text, { scope }])).edit("docs/a.md")).deny, /반복 위반/);
  for (const records of [[["correction", pair[0], { scope }]], pair.map((text) => ["correction", text, { scope, ts: old }]), pair.map((text) => ["decision", text, { scope }])]) {
    const { deny, context } = await box(records).edit("docs/a.md");
    assert.equal(deny, "");
    assert.match(context, /보고서/);
  }
});

test("추가·수정·승격·대체·삭제가 다음 호출에 바로 보인다", async () => {
  const { edit, change, db, add } = box([["decision", "처음 내용", { scope: "src/" }]]), target = { kind: "decision", id: 1 };
  const sql = (text) => { const open = new DatabaseSync(db); try { open.exec(text); } finally { open.close(); } };
  assert.match((await edit("src/a.ts")).context, /처음 내용/);
  change((store) => store.regrade(target, { grade: "critical" }));
  assert.match((await edit("src/a.ts")).deny, /처음 내용/, "알린 적이 있어도 승격하면 한 번 막는다");
  assert.deepEqual(await edit("src/a.ts"), NOTHING);
  sql("UPDATE decisions SET text = '고친 내용' WHERE id = 1");
  assert.match((await edit("src/a.ts")).deny, /고친 내용/);
  add("decision", "대신할 내용", { scope: "src/", replaces: target });
  const replaced = await edit("src/a.ts", { session_id: "s2" });
  assert.ok(replaced.deny === "" && replaced.context.includes("대신할") && !replaced.context.includes("고친"));
  sql("DELETE FROM decisions");
  assert.deepEqual(await edit("src/a.ts", { session_id: "s3" }), NOTHING);
});

test("부모가 확인한 기록으로 하위 에이전트를 막지 않고 알리며, 자식의 확인은 부모에게 치지 않는다", async () => {
  const rule = [["decision", "결제 규칙", { grade: "critical" }]];
  for (const child of [{ agent_id: "a1" }, { session_id: "child", parent_session_ids: ["s1"] }]) {
    const { edit } = box(rule);
    assert.match((await edit("a.ts")).deny, /결제/);
    const answer = await edit("a.ts", child);
    assert.ok(answer.deny === "" && answer.context.includes("결제"), JSON.stringify(child));
    const other = box(rule);
    assert.match((await other.edit("a.ts", child)).deny, /결제/);
    assert.match((await other.edit("a.ts")).deny, /결제/);
  }
});

test("세션을 모르거나 막았다고 적지 못하면 막지 않는다", async (t) => {
  const { edit, dot, cwd } = box([["decision", "결제 규칙", { grade: "critical" }]]);
  for (const session_id of [undefined, "", "  ", 5]) {
    const answer = await edit("a.ts", { session_id });
    assert.ok(answer.deny === "" && answer.context.includes("결제"));
  }
  const warned = t.mock.method(console, "error", () => {});
  fs.mkdirSync(path.join(dot, "state"), { recursive: true });
  fs.writeFileSync(path.join(dot, "state", "decision-read"), "폴더가 아님");
  assert.deepEqual(await edit("a.ts"), NOTHING);
  assert.match(warned.mock.calls[0].arguments[0], /경고/);
  fs.writeFileSync(process.env.DM_DB, "DB 가 아니다".repeat(99));
  assert.deepEqual(await pretool({ session_id: "s9", cwd, tool_name: "Edit", tool_input: {} }), null);
});

test("세션 이름은 영수증 폴더를 벗어나지 못하고, 깨진 영수증은 한 번 더 막고 고쳐진다", async () => {
  const { edit, dot, base } = box([["decision", "결제 규칙", { grade: "critical" }]]);
  for (const session_id of ["../../x", "..\\y", "a/b", path.join(base, "z")]) {
    assert.ok((await edit("a.ts", { session_id })).deny);
    assert.equal((await edit("a.ts", { session_id })).deny, "");
  }
  const dir = path.join(dot, "state", "decision-read"), [project] = fs.readdirSync(dir), files = fs.readdirSync(path.join(dir, project));
  assert.ok(files.length === 4 && files.every((name) => /^[0-9a-f]{64}\.json$/.test(name)), files.join());
  for (const name of files) fs.writeFileSync(path.join(dir, project, name), "{");
  assert.ok((await edit("a.ts", { session_id: "a/b" })).deny);
  assert.equal((await edit("a.ts", { session_id: "a/b" })).deny, "");
});

test("도구를 함께 불러도 막은 기록을 잃지 않는다", async () => {
  const { cwd, edit } = box(Array.from({ length: 6 }, (_, i) => ["decision", `규칙 ${i}`, { grade: "critical", scope: `m${i}/` }]));
  const file = path.join(PLUGIN, "hooks-handlers", "on-pretool.mjs");
  const outputs = await Promise.all(Array.from({ length: 6 }, (_, i) => new Promise((resolve) => {
    const child = spawn(process.execPath, [file], { windowsHide: true });
    let out = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.on("close", () => resolve(out));
    child.stdin.end(JSON.stringify({ session_id: "s1", cwd, tool_name: "Edit", tool_input: { file_path: `m${i}/a.ts` } }));
  })));
  outputs.forEach((out, i) => assert.match(out, new RegExp(`규칙 ${i}`)));
  for (let i = 0; i < 6; i++) assert.equal((await edit(`m${i}/a.ts`)).deny, "", `m${i}`);
});

test("패치·절대 경로·글로브·백틱으로 적은 명령도 견준다", async () => {
  const { call, edit, bash, cwd } = box([["decision", "SQL 은 되돌릴 수 있게", { scope: "**/*.sql" }], ["decision", "배포는 `npm publish` 대신 태그로"], ["decision", "설정은 config/app.json 하나로"]]);
  assert.match((await call("apply_patch", { command: "*** Begin Patch\n*** Update File: db/a.sql\n@@\n-x\n+y\n*** End Patch" })).context, /SQL/);
  assert.match((await bash("npm publish --tag x")).context, /태그로/);
  assert.match((await edit(path.join(cwd, "config", "app.json"))).context, /하나로/);
  assert.deepEqual(await edit(path.join(cwd, "config", "other.json"), { session_id: "s2" }), NOTHING);
});

test("세션 시작 목록: 번호와 한 줄 요약, 3KB 이하, 치명 먼저, 자르면 전체 건수와 조회 방법", async () => {
  const records = Array.from({ length: 150 }, (_, i) => [i % 3 ? "decision" : "correction", `규칙 ${i} ${"설명 ".repeat(200)}\n둘째 줄`]);
  const { session } = box([["decision", "가장 오래된 치명 규칙", { grade: "critical", ts: "2020-01-01T00:00:00Z" }], ...records]);
  const text = await session();
  assert.ok(bytes(text) <= 2048 && bytes(text) > 1200, String(bytes(text)));
  const items = text.split("\n").filter((line) => line.startsWith("- "));
  assert.ok(items.length >= 6 && items.every((line) => /^- #\d+ \d{4}-\d\d-\d\d /.test(line) && line.length <= 200), text);
  assert.match(text, /### 이미 정한 결정\n- #1 2020-01-01 \[치명\] 가장 오래된/);
  assert.match(text, /search "<질의>"/);
  assert.match(text, new RegExp(`총 151건\\(결정 101·정정 50\\) 중 ${items.length}건 표시`));
  const few = await box([["decision", "하나뿐인 결정"]]).session();
  assert.ok(few.includes("- #1 ") && few.includes("총 1건(결정 1·정정 0) 중 1건 표시"));
});

test("dm: 등급과 스코프를 적고, 나중에 승격하고, 틀린 등급은 거절한다", () => {
  const { db, cwd } = box(), dm = (...args) => spawnSync(process.execPath, [CLI, "--db", db, ...args], { cwd, encoding: "utf8" }), ok = (...args) => { const r = dm(...args); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout); };
  ok("add", "correction", "--text", "스코프정정 하나", "--enforce", "none", "시험", "--scope", "src/pay/", "--grade", "security");
  assert.equal(ok("search", "스코프정정")[0].scope, "src/pay/");
  ok("add", "decision", "--text", "승격할 결정");
  assert.deepEqual(ok("grade", "1", "critical", "--scope", "deploy"), { kind: "decision", id: 1, grade: "critical", scope: "deploy" });
  assert.equal(ok("search", "deploy")[0].id, 1, "바꾼 스코프로 찾는다");
  assert.match(dm("brief").stdout, /\[치명\] \[deploy\] 승격할/);
  for (const args of [["add", "decision", "--text", "x", "--grade", "high"], ["grade", "1", "high"], ["grade", "99", "critical"]]) assert.equal(dm(...args).status, 1, args.join(" "));
  for (const args of [["grade", "1"], ["add", "failure", "--text", "x", "--grade", "critical"]]) assert.equal(dm(...args).status, 2, args.join(" "));
});

test("등급 열이 없는 DB: 읽기만 할 때는 그대로 두고, 첫 기록 때 사본을 남긴 뒤 열을 더한다", async () => {
  const { db, edit, add } = box([["correction", "비밀번호를 남기지 않는다"]]);
  const open = new DatabaseSync(db);
  open.exec("PRAGMA journal_mode=DELETE; ALTER TABLE decisions DROP COLUMN grade; ALTER TABLE corrections DROP COLUMN grade; ALTER TABLE corrections DROP COLUMN scope");
  open.close();
  const before = fs.readFileSync(db);
  assert.match((await edit("a.ts")).deny, /비밀번호/);
  assert.ok(before.equals(fs.readFileSync(db)));
  add("decision", "새 결정", { grade: "critical" });
  assert.ok(fs.existsSync(`${db}.before-grade.bak`));
  assert.match((await edit("a.ts")).deny, /새 결정/);
});
