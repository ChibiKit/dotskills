// node --test plugins/project-journal/tests/direct-calls.test.mjs
// 플러그인끼리 자식 node 를 띄우지 않고 직접 부르는지, 그 답이 CLI 를 따로 띄웠을 때와 같은지 본다. 네트워크는 127.0.0.1 만 쓴다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { cleanEnv, decEnv, decisionsOk, fakeServer, JEV, jevEnv, tmp } from "../../jev/tests/support/decisions-env.mjs";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const COUNTER = path.join(ROOT, "tests", "support", "count-spawns.cjs").replaceAll("\\", "/");
const JOURNAL = path.join(ROOT, "plugins", "project-journal", "scripts", "journal.mjs");
const DM = path.join(ROOT, "plugins", "decision-memory", "scripts", "dm.mjs");
const urlOf = (...parts) => pathToFileURL(path.join(ROOT, "plugins", ...parts)).href;
let serial = 0;

/** node 를 띄우고, 그 안에서 뜬 node 의 수(자신 포함)를 함께 돌려준다. 가짜 서버가 같은 이벤트 루프에서 답하므로 비동기로 띄운다. */
function run(args, { cwd = tmp, env }) {
  const log = path.join(tmp, `spawn-${serial++}.log`);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd, env: { ...env, SPAWN_LOG: log, NODE_OPTIONS: `--require "${COUNTER}"` }, windowsHide: true });
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8").on("data", c => { stdout += c; });
    child.stderr.setEncoding("utf8").on("data", c => { stderr += c; });
    child.on("error", reject);
    child.on("close", status => resolve({ status, stdout, stderr, nodes: fs.readFileSync(log, "utf8").split("\n").filter(l => l.startsWith("node\t")).length }));
  });
}

const CHECKLIST = "# 목록\n\n## 작업\n- [x] A01 준비\n- [ ] A02 문서 정리\n";
function repo(text = CHECKLIST) {
  const dir = fs.mkdtempSync(path.join(tmp, "repo-"));
  fs.mkdirSync(path.join(dir, ".git")); fs.writeFileSync(path.join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
  fs.writeFileSync(path.join(dir, "CHECKLIST.md"), text);
  return dir;
}

/** 같은 triage 를 직접 호출과, 같은 jev.mjs 를 외부 명령으로 띄우는 길(JOURNAL_JEV_CMD)로 한 번씩 돌린다. */
async function bothWays(env, text) {
  const results = [];
  for (const extra of [{}, { JOURNAL_JEV_CMD: JEV }]) {
    const dir = repo(text);
    const r = await run([JOURNAL, "checklist", "triage"], { cwd: dir, env: { ...env, ...extra } });
    results.push({ ...r, file: fs.readFileSync(path.join(dir, "CHECKLIST.md"), "utf8").replace(/^갱신:.*$/m, "") });
  }
  const [direct, external] = results;
  assert.equal(direct.nodes, 1, `직접 호출이 자식 node 를 띄웠다: ${direct.nodes}`);
  assert.deepEqual([direct.status, direct.stdout, direct.file], [external.status, external.stdout, external.file]);
  return { direct, external };
}

test("checklist triage: Decisions·Jev 두 백엔드 모두 자식 없이 묻고, CLI 를 띄운 결과와 같다", async () => {
  const dec = await fakeServer(({ body }) => decisionsOk(body.questions.map(q => ({ type: "choice", name: q.name, choice: q.choices[0].value, confidence: 0.9, probabilities: [] }))));
  const jev = await fakeServer(({ body }) => ({ json: { model: "jev-latest", answers: { q: { choice: Object.keys(body.questions.q.criteria)[0], confidence: 0.8 } } } }));
  try {
    for (const env of [decEnv(dec.url), jevEnv(jev.url)]) {
      const { direct, external } = await bothWays(env);
      assert.equal(direct.status, 0, direct.stderr);
      assert.match(direct.file, /A02 문서 정리 — mode: parallel, jev: parallel 0\.[89]0, after: A01/);
      assert.equal(external.nodes, 3, "대조군: 외부 명령은 질문마다 하나씩 띄운다");
    }
    assert.deepEqual(dec.reqs[0].body, dec.reqs[2].body, "보내는 질문도 같다");
    assert.deepEqual(jev.reqs[0].body, jev.reqs[2].body);
  } finally { await dec.close(); await jev.close(); }
});

test("checklist triage: 키 없음·백엔드 이름 오류·API 오류·깨진 설정도 CLI 와 같은 코드와 안내로 끝난다", async () => {
  const bad = await fakeServer(() => ({ status: 401, json: { error: { message: "denied" } } }));
  const broken = path.join(tmp, "broken-models.json");
  fs.writeFileSync(broken, "{");
  try {
    assert.equal((await bothWays(cleanEnv())).direct.status, 3);
    for (const [env, pattern] of [[cleanEnv({ JEV_BACKEND: "nope" }), /jev exit 2: JEV_BACKEND 값이 틀렸다/], [decEnv(bad.url), /jev exit 1: HTTP 401: denied/]]) {
      const { direct } = await bothWays(env);
      assert.equal(direct.status, 1);
      assert.match(direct.stdout, pattern);
      assert.equal(direct.file, CHECKLIST);
    }
    const dir = repo();
    const r = await run([JOURNAL, "checklist", "triage"], { cwd: dir, env: decEnv(bad.url, { JEV_MODELS_FILE: broken }) });
    assert.deepEqual([r.status, r.nodes], [1, 1]);
    assert.match(r.stdout, /Jev 호출 실패: jev exit 1: .*모델 설정 파일/);
  } finally { await bad.close(); }
});

const CHECK = urlOf("project-journal", "scripts", "checklist.mjs");
/** 자식 프로세스에서 body 를 돌리고 console.log 한 JSON 을 받는다. m 은 checklist.mjs 다. */
async function inChild(env, body) {
  const r = await run(["--input-type=module", "-e", `const m = await import(${JSON.stringify(CHECK)}); ${body}`], { env });
  assert.equal(r.status, 0, r.stderr);
  return { ...r, value: JSON.parse(r.stdout) };
}

test("jevChoice·triage·runChecklist 는 Promise 가 아닌 값을 바로 돌려준다", async () => {
  const jev = await fakeServer(({ body }) => ({ json: { model: "jev-latest", answers: { q: { choice: Object.keys(body.questions.q.criteria)[0], confidence: 0.8 } } } }));
  const sync = (dir, body) => `const quiet = () => {}, dir = ${JSON.stringify(dir)}, file = dir + "/CHECKLIST.md"; console.log(JSON.stringify(${body}));`;
  try {
    const dir = repo();
    const { value } = await inChild(jevEnv(jev.url), sync(dir, '[m.jevChoice("고른다", { a: "가", b: "나" }, "상태"), m.triage(file, [], quiet), m.runChecklist(["show"], { cwd: dir, log: quiet }), m.runChecklist([], { cwd: dir, err: quiet })]'));
    assert.deepEqual(value, [{ choice: "a", confidence: 0.8, backend: "jev" }, { code: 0, decided: ["A02"] }, 0, 2]);
    assert.match(fs.readFileSync(path.join(dir, "CHECKLIST.md"), "utf8"), /A02 문서 정리 — mode: parallel/);
    const none = await inChild(cleanEnv(), sync(repo(), 'm.runChecklist(["triage"], { cwd: dir, log: quiet })'));
    assert.equal(none.value, 3);
  } finally { await jev.close(); }
});

test("jev 질문의 빈 입력·틀린 질문은 직접 불러도 CLI 와 같이 exit 2 이고, 요청을 보내지 않는다", async () => {
  const srv = await fakeServer(() => ({ status: 500, json: {} }));
  const two = { a: "가", b: "나" };
  const cases = [["고른다", two, ""], ["고른다", two, " \n"], ["", two, "상태"], ["--고른다", two, "상태"], ["고른다", { a: "가" }, "상태"], ["고른다", {}, ""]];
  try {
    for (const env of [jevEnv(srv.url), decEnv(srv.url)]) {
      const { value, nodes } = await inChild(env, `const out = []; for (const c of ${JSON.stringify(cases)}) out.push(await m.jevChoiceAsync(...c)); console.log(JSON.stringify(out));`);
      const cli = await inChild(env, `console.log(JSON.stringify(${JSON.stringify(cases)}.map(c => m.jevChoice(...c))));`);
      assert.equal(nodes, 1);
      for (const [i, { error }] of value.entries()) {
        assert.match(error, /^jev exit 2: /, JSON.stringify(cases[i]));
        assert.equal(cli.value[i].error.split("\n")[0], error, "CLI 는 같은 첫 줄 뒤에 사용법을 붙인다");
      }
    }
    assert.equal(srv.reqs.length, 0);
  } finally { await srv.close(); }
});

test("같은 프로세스에서 주소·모델을 A 에서 B 로 바꾸면 다음 질문은 B 로 간다", async () => {
  const [a, b] = [await fakeServer(() => ({ json: { answers: {} } })), await fakeServer(() => ({ json: { answers: {} } }))];
  try {
    const body = `const jev = await import(${JSON.stringify(pathToFileURL(JEV).href)}); const seen = [];
      for (const [url, model] of ${JSON.stringify([[a.url, "model-a"], [b.url, "model-b"]])}) {
        process.env.TYPESAFE_ENDPOINT = url; process.env.TYPESAFE_MODEL = model;
        await jev.ask({ state: "s", questions: {}, retries: 0 }); seen.push(jev.describe());
      }
      console.log(JSON.stringify(seen));`;
    const { value } = await inChild(jevEnv(a.url), body);
    assert.deepEqual([a, b].map(s => s.reqs.map(r => r.body.model)), [["model-a"], ["model-b"]]);
    assert.deepEqual(value.map(d => [d.endpoint, d.model]), [[a.url, "model-a"], [b.url, "model-b"]]);
  } finally { await a.close(); await b.close(); }
});

const dm = (env, ...args) => {
  const r = spawnSync(process.execPath, [DM, ...args], { env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};
/** 한 프로세스에서 module 의 name 을 인자마다 부르고 결과를 받는다. */
async function call(env, module, name, calls) {
  const code = `const m = await import(${JSON.stringify(module)}); console.log(JSON.stringify(${JSON.stringify(calls)}.map(a => m.${name}(...a))));`;
  const r = await run(["--input-type=module", "-e", code], { env });
  assert.equal(r.status, 0, r.stderr);
  return { ...r, value: JSON.parse(r.stdout) };
}

test("decisionBrief 와 dmRecordError: 자식 없이 dm CLI 와 같은 기록을 읽고, sqlite 경고를 흘리지 않는다", async () => {
  const cwd = repo(), home = fs.mkdtempSync(path.join(tmp, "dm-home-"));
  const env = cleanEnv({ DOTSKILLS_HOME: home });
  for (const key of ["DM_CLI", "DM_DB"]) delete env[key];
  const brief = urlOf("project-journal", "lib", "decision-cli.mjs"), record = urlOf("blind-audit", "lib", "dm-record.mjs");
  assert.deepEqual((await call(env, brief, "decisionBrief", [[cwd]])).value, [null], "기록이 없으면 null");
  assert.ok(!fs.existsSync(path.join(home, "decision-memory")), "읽기만으로 DB 를 만들지 않는다");

  const add = (...args) => JSON.parse(dm(env, "add", ...args)).id;
  const first = add("decision", "--text", "배포는 알파부터", "--cwd", cwd);
  add("decision", "--text", "배포는 베타부터", "--replaces", String(first), "--cwd", cwd);
  const correction = add("correction", "--text", "로그는 파일로", "--enforce", "none", "시험", "--cwd", cwd);
  add("pending", "--text", "대기", "--command", "node job.mjs", "--cwd", cwd);
  for (let i = 0; i < 3; i++) add("decision", "--text", `공용 결정 ${i}`, "--project", "default");

  const shown = await call(env, brief, "decisionBrief", [[cwd]]);
  assert.equal(shown.value[0], dm(env, "brief", "--cwd", cwd, "--max-bytes", "2048"));
  assert.match(shown.value[0], /배포는 베타부터/);
  const checks = await call(env, record, "dmRecordError", [["dm-2"], [`correction:${correction}`], ["#3"], [String(first)], ["dm-99"], ["승인"]].map(values => [cwd, values]));
  assert.deepEqual(checks.value.slice(0, 3), [null, null, null]);
  for (const [i, pattern] of [[3, /활성 결정·정정이 없는/], [4, /활성 결정·정정이 없는/], [5, /번호 형식이 아닙니다/]]) assert.match(checks.value[i], pattern);
  for (const r of [shown, checks]) assert.deepEqual([r.nodes, r.stderr], [1, ""]);

  // 읽지 못하는 DB: 요약은 빠지고, 우회 확인은 막는 쪽으로 끝난다.
  const damaged = path.join(tmp, "damaged.db");
  fs.writeFileSync(damaged, "not a database, ".repeat(100));
  assert.deepEqual((await call({ ...env, DM_DB: damaged }, brief, "decisionBrief", [[cwd]])).value, [null]);
  assert.match((await call({ ...env, DM_DB: damaged }, record, "dmRecordError", [[cwd, ["dm-2"]]])).value[0], /읽지 못해/);
});

test("lib 없이 놓인 대체 dm(DM_CLI)은 그 CLI 를 띄워 읽는다", async () => {
  const cli = path.join(fs.mkdtempSync(path.join(tmp, "alt-dm-")), "dm.mjs");
  fs.writeFileSync(cli, 'console.log(process.argv[2] === "show" ? JSON.stringify([{ id: 7, kind: "decision", status: "active" }]) : "## 결정 기억\\n대체 요약");\n');
  const env = cleanEnv({ DM_CLI: cli });
  const brief = await call(env, urlOf("project-journal", "lib", "decision-cli.mjs"), "decisionBrief", [[tmp]]);
  assert.match(brief.value[0], /대체 요약/);
  assert.equal(brief.nodes, 2);
  assert.deepEqual((await call(env, urlOf("blind-audit", "lib", "dm-record.mjs"), "dmRecordError", [[tmp, ["dm-7"]]])).value, [null]);
});

test("answers 가 없는 성공 응답은 던지지 않고 동기·비동기 모두 exit 1 이고 파일을 그대로 둔다", async () => {
  const jev = await fakeServer(() => ({ json: { model: "jev-latest" } }));
  try {
    for (const name of ["runChecklist", "runChecklistAsync"]) {
      const dir = repo();
      const body = `const out = []; const code = await m.${name}(["triage"], { cwd: ${JSON.stringify(dir)}, log: s => out.push(s) }); console.log(JSON.stringify([code, out.join("\\n")]));`;
      const { value: [code, log] } = await inChild(jevEnv(jev.url), body);
      assert.equal(code, 1, name);
      assert.match(log, /jev 답 형식이 맞지 않는다/, name);
      assert.equal(fs.readFileSync(path.join(dir, "CHECKLIST.md"), "utf8"), CHECKLIST, name);
    }
  } finally { await jev.close(); }
});
