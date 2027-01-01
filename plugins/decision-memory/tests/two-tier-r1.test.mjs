// 두 단계 전달의 회귀 시험: 하위 폴더의 상대 경로, 글로브, 명시 스코프, 30일 반복 위반, 병렬 호출, 많은 전역 치명 기록, 총계.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { handle as pretool } from "../hooks-handlers/on-pretool.mjs";
import { handle as sessionHook } from "../hooks-handlers/on-session.mjs";
import { openStore } from "../lib/store.mjs";

const HOOK = fileURLToPath(new URL("../hooks-handlers/on-pretool.mjs", import.meta.url));
const BASE = fs.mkdtempSync(path.join(os.tmpdir(), "dm-two-tier-r1-")), saved = { ...process.env };
for (const name of ["DUALTRACK_CODEX", "BLIND_AUDIT_WORKER", "GROK_HOOK_EVENT"]) delete process.env[name];
after(() => {
  for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
  Object.assign(process.env, saved);
  fs.rmSync(BASE, { recursive: true, force: true });
});

let n = 0;
function box(records) {
  const base = path.join(BASE, String(++n)), root = path.join(base, "shop");
  fs.mkdirSync(path.join(root, ".git"), { recursive: true }); fs.writeFileSync(path.join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
  fs.mkdirSync(path.join(root, "src", "pay"), { recursive: true });
  Object.assign(process.env, { DOTSKILLS_HOME: path.join(base, "dot"), DM_DB: path.join(base, "m.db") });
  const store = openStore(process.env.DM_DB);
  for (const [kind, text, rest = {}] of records) store.add(kind, { text, ...rest });
  store.close();
  const input = (tool_name, tool_input, rest) => ({ session_id: "s1", cwd: root, hook_event_name: "PreToolUse", tool_name, tool_input, ...rest });
  const call = async (...args) => {
    const out = (await pretool(input(...args)))?.hookSpecificOutput ?? {};
    return { deny: out.permissionDecisionReason ?? "", context: out.additionalContext ?? "" };
  };
  return { root, input, call, edit: (file_path, rest) => call("Edit", { file_path }, rest) };
}
const NOTHING = { deny: "", context: "" };
const critical = (scope) => ["decision", "결제 규칙", { grade: "critical", scope }];

test("하위 폴더에서 돌린 셸 명령의 상대 경로도 저장소 루트 기준으로 견준다", async () => {
  const { root, call } = box([critical("src/pay/")]), src = path.join(root, "src");
  let id = 0;
  const run = (tool, command, cwd = src, rest = {}) => call(tool, { command, ...rest }, { cwd, session_id: `c${id++}` });
  for (const [tool, command] of [
    ["Bash", "node pay/a.ts"], ["Bash", "node ./pay/a.ts"], ["Bash", "echo x >pay/a.ts"], ["Bash", "build --out=pay/a.ts"], ["Bash", "rm -r pay"], ["Bash", "bash -c 'node pay/a.ts'"],
    ["PowerShell", "node pay\\a.ts"], ["PowerShell", "node .\\pay\\a.ts"], ["PowerShell", "Remove-Item -Path:pay\\a.ts"], ["PowerShell", "Remove-Item ui\\b.ts,pay\\a.ts"], ["PowerShell", "Remove-Item 'pay/a.ts'"],
  ]) assert.match((await run(tool, command)).deny, /결제/, `${tool}: ${command}`);
  assert.match((await run("Bash", "node a.ts", path.join(src, "pay"))).deny, /결제/);
  assert.match((await run("exec_command", undefined, root, { cmd: "node pay/a.ts", workdir: "src" })).deny, /결제/, "호출이 따로 적은 작업 폴더");
  for (const command of ["node ui/a.ts", "node ../pay/a.ts", "npm test", "rm -r ..", "curl https://example.com/pay/a.ts"]) assert.deepEqual(await run("Bash", command), NOTHING, command);
  assert.deepEqual(await run("Bash", "node pay/a.ts", root), NOTHING, "루트의 pay 는 src/pay 가 아니다");
});

test("글로브의 /**/ 는 폴더가 없거나 여럿이어도 걸린다", async () => {
  const hits = async (scope, file) => (await box([critical(scope)]).edit(file)).deny !== "";
  for (const file of ["src/a.sql", "src/x/a.sql", "src/x/y/a.sql"]) assert.ok(await hits("src/**/*.sql", file), file);
  for (const file of ["src/a.ts", "srcx/a.sql", "db/a.sql", "src/a.sqlx"]) assert.ok(!await hits("src/**/*.sql", file), file);
  assert.ok(await hits("src/**/db/**/*.sql", "src/db/a.sql"));
  assert.ok(!await hits("src/**/db/*.sql", "src/mydb/a.sql"), "폴더 이름의 뒷부분만 맞는 것은 다른 폴더다");
});

test("스코프를 적었으면 본문의 경로로 넓히지 않고, 적지 않았으면 본문을 본다", async () => {
  const text = "버튼 규칙은 docs/readme.md 에 적는다";
  for (const grade of ["critical", "normal"]) {
    const { edit } = box([["decision", text, { grade, scope: "ui/" }]]);
    assert.deepEqual(await edit("docs/readme.md"), NOTHING, grade);
    assert.notDeepEqual(await edit("ui/a.ts"), NOTHING, grade);
  }
  assert.match((await box([["decision", text]]).edit("docs/readme.md")).context, /버튼 규칙/);
  assert.match((await box([["decision", text, { scope: "shop" }]]).edit("docs/readme.md")).context, /버튼 규칙/, "저장소 이름은 범위를 좁힌 것이 아니다");
});

test("같은 날 정정이 200건을 넘어도 반복 위반을 놓치지 않고, 30일이 지난 것은 세지 않는다", async () => {
  const at = (ms) => new Date(Date.now() - ms).toISOString();
  const noise = Array.from({ length: 200 }, (_, i) => ["correction", `항목${i}a 값${i}b 자리${i}c 표${i}d`, { scope: `n${i}/`, ts: at(60_000 + i) }]);
  const pair = (age) => [["correction", "보고서 제목은 한국어로 짧게 적는다", { scope: "docs/", ts: at(age) }], ...noise, ["correction", "보고서 제목은 반드시 한국어로 짧게 적는다", { scope: "docs/", ts: at(1_000) }]];
  assert.match((await box(pair(3_600_000)).edit("docs/a.md")).deny, /반복 위반/);
  const old = await box(pair(31 * 86_400_000)).edit("docs/a.md");
  assert.equal(old.deny, "");
  assert.match(old.context, /보고서/);
});

// 훅을 미리 읽어 둔 네 프로세스가 약속한 시각에 함께 부른다. 새로 띄우기만 하면 기동 시차에 경합이 가려진다.
const RACER = `
  const { handle } = await import(process.argv[1]);
  const [input, rounds] = JSON.parse(process.argv[2]), wait = (at) => { while (Date.now() < at); };
  await handle({ ...input, session_id: "warm-" + process.pid });
  process.stdout.write("ready\\n");
  const start = await new Promise((resolve) => process.stdin.once("data", (data) => resolve(Number(data))));
  const denied = [];
  for (let i = 0; i < rounds; i++) {
    wait(start + i * 50);
    denied.push((await handle({ ...input, session_id: "race-" + i }))?.hookSpecificOutput.permissionDecision === "deny");
  }
  process.stdout.write(JSON.stringify(denied));
  process.exit(0);
`;

test("같은 치명 기록에 걸린 네 프로세스가 동시에 불러도 정확히 한 번만 막는다", async () => {
  const { input } = box([critical("src/pay/")]), rounds = 40;
  const racers = Array.from({ length: 4 }, (_, i) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", RACER, pathToFileURL(HOOK).href, JSON.stringify([input("Edit", { file_path: `src/pay/${i}.ts` }), rounds])], { windowsHide: true });
    let out = "", err = "", ready;
    const armed = new Promise((resolve) => { ready = resolve; });
    child.stdout.on("data", (chunk) => { out += chunk; if (out.includes("\n")) ready(); });
    child.stderr.on("data", (chunk) => { err += chunk; });
    const closed = new Promise((resolve) => child.on("close", () => { ready(); resolve({ out: out.split("\n")[1], err }); }));
    return { child, armed, closed };
  });
  await Promise.all(racers.map(({ armed }) => armed));
  for (const { child } of racers) child.stdin.write(String(Date.now() + 200));
  const done = await Promise.all(racers.map(({ closed }) => closed));
  assert.deepEqual(done.map(({ err }) => err), ["", "", "", ""], "잠금을 기다리다 포기하지 않는다");
  const denied = done.map(({ out }) => JSON.parse(out));
  assert.deepEqual(Array.from({ length: rounds }, (_, i) => denied.filter((list) => list[i]).length), Array(rounds).fill(1));
});

test("전역 치명 기록이 21건이어도 한 번만 막고, 보이지 않은 것은 막지 않고 알린다", async () => {
  const { edit } = box(Array.from({ length: 21 }, (_, i) => ["decision", `규칙 ${i}`, { grade: "critical" }]));
  const { deny } = await edit("a.ts");
  const count = deny.split("\n").length;
  assert.ok(count >= 3 && count <= 5, deny);
  assert.match(deny, /21건/);
  assert.match(deny, /나머지 18건[^\n]*search/);
  assert.match((await edit("a.ts")).context, /규칙/);
  for (let i = 0; i < 5; i++) assert.equal((await edit(`${i}.ts`)).deny, "");
  assert.equal((await edit("a.ts", { session_id: "s2", parent_session_ids: ["s1"] })).deny, "");
});

test("세션 시작 목록은 적을 때나 많을 때나 같은 형식으로 총계를 적는다", async () => {
  const text = async (records) => { const { root } = box(records); return (await sessionHook({ session_id: "s1", cwd: root, hook_event_name: "SessionStart" })).hookSpecificOutput.additionalContext; };
  const total = /^총 (\d+)건\(결정 (\d+)·정정 (\d+)\) 중 (\d+)건 표시$/m;
  assert.deepEqual(total.exec(await text([["decision", "하나뿐인 결정"]]))?.slice(1), ["1", "1", "0", "1"]);
  assert.deepEqual(total.exec(await text([["decision", "결정"], ["correction", "정정"]]))?.slice(1), ["2", "1", "1", "2"]);
  const many = await text(Array.from({ length: 90 }, (_, i) => [i % 3 ? "decision" : "correction", `규칙 ${i} ${"설명 ".repeat(100)}`]));
  const [, all, , , shown] = total.exec(many);
  assert.equal(all, "90");
  assert.equal(Number(shown), many.split("\n").filter((line) => line.startsWith("- #")).length);
  assert.ok(Buffer.byteLength(many) <= 2048);
});

test("경로 글로브는 셸 인자 하나 안에서만 맞고, 두 인자를 가로질러 맞지 않는다", async () => {
  for (const tool of ["Bash", "PowerShell"]) {
    for (const command of ["node src/a.ts db/b.sql", "bash -c 'node src/a.ts db/b.sql'", "bash -c 'node ./src/a.ts db/b.sql'", "cp \"./src\" db/b.sql", "bash -c 'cp ./src db/b.sql'", "bash -c './src/run db/b.sql'"]) {
      const { call, edit } = box([critical("src/**/*.sql")]);
      assert.deepEqual(await call(tool, { command }), NOTHING, `${tool}: ${command}`);
      assert.match((await edit("src/a.sql")).deny, /결제/, "앞 호출이 영수증을 쓰지 않았다");
    }
    const { call } = box([critical("src/**/*.sql")]);
    assert.deepEqual(await call(tool, { command: "node src/a.ts db/b.sql" }), NOTHING);
    assert.match((await call(tool, { command: "node src/a.sql" })).deny, /결제/);
  }
});

test("파일·폴더 이름의 공백을 보존한 채 글로브에 견준다", async () => {
  const denies = async (tool, input, from) => {
    const { call, root } = box([critical("src/**/*.sql")]);
    fs.mkdirSync(path.join(root, "src", "sub dir"));
    const first = await call(tool, input, from && { cwd: path.join(root, from) });
    assert.match(first.deny, /결제/, `${tool}: ${JSON.stringify(input)}`);
  };
  for (const file_path of ["src/a file.sql", "src/sub dir/a file.sql"]) await denies("Edit", { file_path });
  for (const tool of ["Bash", "PowerShell"]) {
    for (const command of ['"src/a file.sql"', "node 'src/a file.sql'", 'node "src/sub dir/a file.sql"', "build --out=\"src/a file.sql\"", "bash -c 'node \"src/a file.sql\"'"]) await denies(tool, { command });
    await denies(tool, { command: 'node "sub dir/a file.sql"' }, "src");
  }
  await denies("Agent", { prompt: "`src/a file.sql` 을 고치시오" });
});

test("인자 단위로 견줘도 리비전 경로·변수 경로·위임 글의 경로는 놓치지 않는다", async () => {
  for (const command of ["git checkout HEAD:src/a.sql", 'node "$ROOT/src/a.sql"']) {
    assert.match((await box([critical("src/**/*.sql")]).call("Bash", { command })).deny, /결제/, command);
  }
  assert.match((await box([critical("src/")]).call("Bash", { command: "mkdir src" })).deny, /결제/);
  assert.match((await box([critical("src/**/*.sql")]).call("Agent", { prompt: "src/a.sql 수정" })).deny, /결제/);
  assert.deepEqual(await box([critical("src/**/*.sql")]).call("Agent", { prompt: "src/a.ts 와 db/b.sql 비교" }), NOTHING);
});
