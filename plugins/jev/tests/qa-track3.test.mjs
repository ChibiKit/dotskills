// node --test plugins/jev/tests/qa-track3.test.mjs
// v2.0.0 트랙 3 QA 의 A01–A09 회귀 시험. 가짜 서버와 가짜 CLI 만 쓴다.
import { decEnv, decisionsOk, fakeServer, JEV, jevEnv, pair, runCli, tmp } from "./support/decisions-env.mjs";
import { ladder, noul } from "./support/ladder-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 이 PC 의 ~/.claude 기록·로그인이 판정에 섞이지 않게 사용자 홈을 빈 임시 폴더로 돌린다. 자식 CLI 는 이 환경을 물려받는다.
const USER_HOME = path.join(tmp, "user-home");
fs.mkdirSync(USER_HOME);
Object.assign(process.env, {
  HOME: USER_HOME, USERPROFILE: USER_HOME,
  HOMEDRIVE: path.parse(USER_HOME).root.replace(/[\\/]$/, ""), HOMEPATH: USER_HOME.slice(path.parse(USER_HOME).root.length - 1),
  XDG_CONFIG_HOME: path.join(USER_HOME, ".config"), XDG_DATA_HOME: path.join(USER_HOME, ".local", "share"),
});

const jevAnswers = answers => ({ json: { model: "jev-latest", answers, usage: { input_tokens: 1, output_tokens: 1 } } });
const file = (name, text) => { const f = path.join(tmp, name); fs.writeFileSync(f, text); return f; };
const serve = async (reply, run) => { const s = await fakeServer(reply); try { return await run(s); } finally { await s.close(); } };
const REVIEW = () => file("review.md", "TAB: main\nT1 표 서식 정리\n문서의 표 간격을 맞춘다\n");
const reviewArgs = (...more) => ["review-tier", REVIEW(), "--no-plan", "--no-cache", "--retries", "0", ...more];
const askOne = (q, ...more) => ["ask", "--questions", file("q.json", JSON.stringify({ q })), "--state", "s", "--retries", "0", ...more];

/** 표준 출력을 늦게 읽는 상위 도구. */
const slowPipe = (args, env) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [JEV, ...args], { env, cwd: tmp, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
  let out = "";
  child.stdout.pause().setEncoding("utf8").on("data", c => { out += c; });
  const resume = setTimeout(() => child.stdout.resume(), 500);
  const deadline = setTimeout(() => {
    child.kill("SIGKILL");
    child.stdout.destroy();
    reject(new Error("Timed out reading CLI output"));
  }, 30_000);
  child.on("error", reject);
  child.on("close", status => {
    clearTimeout(resume);
    clearTimeout(deadline);
    resolve({ status, out });
  });
});

test("A01: 파이프로 받는 400개 답과 강등 질문이 잘리지 않는다", async () => {
  const criteria = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`option-${i}`, `설명 ${i} ${"x".repeat(40)}`]));
  const questions = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`question-${i}`, { type: "choice", instructions: `질문 ${i} ${"y".repeat(60)}`, criteria }]));
  const args = ["ask", "--questions", file("many.json", JSON.stringify(questions)), "--state", "s"];
  const probabilities = Object.fromEntries(Object.keys(criteria).map(k => [k, 0.125]));
  await serve(() => jevAnswers(Object.fromEntries(Object.keys(questions).map(k => [k, { choice: "option-1", confidence: 0.9, probabilities }]))), async s => {
    const r = await slowPipe(args, jevEnv(s.url));
    assert.equal(r.status, 0);
    assert.ok(r.out.length > 65_536, String(r.out.length));
    assert.equal(Object.keys(JSON.parse(r.out).answers).length, 400);
  });
  const r = await slowPipe(args, ladder().env);
  assert.equal(r.status, 0);
  assert.equal(Object.keys(JSON.parse(r.out).questions).length, 400);
});

test("A01: 결과를 쓴 뒤 곧바로 끝내지 않고 쓰기가 끝나기를 기다린다", async () => {
  // OS 마다 파이프의 동기·비동기가 달라, 늦게 비워지는 stdout 을 직접 흉내 낸다.
  const slow = file("slow-stdout.mjs", `const real = process.stdout.write.bind(process.stdout);
process.stdout.write = (text, done) => { setTimeout(() => real(text, done), 50); return false; };\n`);
  const { env } = ladder();
  const r = await runCli(noul, { ...env, NODE_OPTIONS: `--import=${new URL(`file:///${slow.replaceAll("\\", "/").replace(/^\//, "")}`).href}` });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json?.degraded, true, r.stdout);
});

test("A02: Jev 의 빠지거나 어긋난 답은 성공이 아니고 출처도 붙지 않는다", async () => {
  const noulQ = { type: "noul", instructions: "x" }, choiceQ = { type: "choice", instructions: "x", criteria: { A: "a", B: "b" } }, scoreQ = { type: "score", instructions: "x", criteria: ["0", "1"] };
  for (const [q, answers] of [
    [noulQ, undefined], [noulQ, {}], [noulQ, { q: {} }], [noulQ, { q: { noul: 2, confidence: 0.9 } }], [noulQ, { q: { noul: 0.4, confidence: -1 } }], [noulQ, { q: { score: 0, confidence: 0.9 } }],
    [choiceQ, { q: { choice: "C", confidence: 0.9 } }], [choiceQ, { q: { choice: "A" } }], [scoreQ, { q: { score: 8, confidence: 0.9 } }], [scoreQ, { q: { score: "1", confidence: 0.9 } }],
  ]) await serve(() => jevAnswers(answers), async s => {
    const r = await runCli(askOne(q, "--strict"), jevEnv(s.url)), label = `${q.type} ${JSON.stringify(answers)}`;
    assert.equal(r.status, 1, label);
    assert.deepEqual([r.json.ok, r.json.confidence_source, r.json.formatError, r.json.missing], [false, undefined, true, ["q"]], label);
  });
  for (const [q, a] of [[noulQ, { noul: 0.7, confidence: 0.85 }], [choiceQ, { choice: "B", confidence: 0.9 }], [scoreQ, { score: 1, confidence: 0.9 }]]) await serve(() => jevAnswers({ q: a }), async s => {
    const r = await runCli(askOne(q, "--strict"), jevEnv(s.url));
    assert.equal(r.status, 0, r.stdout);
    assert.deepEqual([r.json.answers.q, r.json.confidence_source], [a, "calibrated"]);
  });
});

test("A03: Decisions 가 다른 종류·선택지·단계를 답하면 실패다. 단계 사이의 평균 점수는 정상이다", async () => {
  const noulQ = { type: "noul", instructions: "x" }, choiceQ = { type: "choice", instructions: "x", criteria: { A: "a", B: "b" } }, scoreQ = { type: "score", instructions: "x", criteria: ["0", "1"] };
  const reply = a => () => decisionsOk([{ name: "q", confidence: 0.9, ...a }]);
  for (const [q, a] of [[noulQ, { type: "score", score: 0 }], [choiceQ, { type: "choice", choice: "C" }], [choiceQ, { type: "choice", choice: 1 }], [scoreQ, { type: "score", score: 8 }], [scoreQ, { type: "score", score: -0.1 }], [scoreQ, { type: "score" }]]) {
    await serve(reply(a), async s => {
      const r = await runCli(askOne(q, "--strict"), decEnv(s.url)), label = JSON.stringify(a);
      assert.equal(r.status, 1, label);
      assert.deepEqual([r.json.ok, r.json.confidence_source, r.json.missing], [false, undefined, ["q"]], label);
    });
  }
  await serve(reply({ type: "score", score: 0.6 }), async s => assert.equal((await runCli(askOne(scoreQ), decEnv(s.url))).json.answers.q.score, 0.6));
});

test("A04: review-tier --strict 는 형식 오류에서 멈추고, 일반 모드는 규칙 판정에 calibrated 를 붙이지 않는다", async () => {
  for (const safety of [{}, { noul: 2, confidence: 0.9 }, { noul: 0.4, confidence: -1 }]) await serve(() => jevAnswers({ safety }), async s => {
    const strict = await runCli(reviewArgs("--strict"), jevEnv(s.url)), label = JSON.stringify(safety);
    assert.deepEqual([strict.status, strict.stdout], [1, ""], label);
    assert.match(strict.stderr, /검수 등급 판정 실패/);
    const plain = await runCli(reviewArgs(), jevEnv(s.url));
    assert.deepEqual([plain.status, plain.json.source, plain.json.confidence_source], [0, "fallback", undefined], label);
  });
  await serve(() => decisionsOk([{ type: "score", name: "safety", score: 0, confidence: 0.9 }]), async s => assert.equal((await runCli(reviewArgs("--strict"), decEnv(s.url))).status, 1));
  await serve(() => jevAnswers({ safety: { noul: 0.74, confidence: 0.9 } }), async s => {
    const { status, json } = await runCli(reviewArgs("--strict"), jevEnv(s.url));
    assert.deepEqual([status, json.source, json.confidence_source, json.safety, json.confirmOnApprove], [0, "jev", "calibrated", true, true]);
  });
});

test("A05: 모델 캐시가 없어도 Decisions 는 문서의 기본 모델로 답하고, Jev 402 는 대체된다", async () => {
  const empty = () => { const home = path.join(tmp, `cold-${Math.random().toString(36).slice(2)}`); fs.mkdirSync(home); return { DOTSKILLS_HOME: home }; };
  await serve(() => decisionsOk([{ type: "predicate", name: "q", probability: 0.25 }]), async s => {
    const check = await runCli(["check"], decEnv(s.url, empty()));
    assert.deepEqual([check.status, check.json?.model], [0, "gpt-6-luna"], check.stderr);
    const r = await runCli(noul, decEnv(s.url, empty()));
    assert.equal(r.json?.ok, true, r.stderr);
    assert.equal(s.reqs[0].body.model, "gpt-6-luna");
  });
  const two = await pair(() => ({ status: 402, json: { error: { message: "no credit" } } }));
  try {
    const r = await runCli([...noul, "--retries", "0"], two.env(empty()));
    assert.deepEqual([r.status, r.json?.backend, r.json?.fallback?.reason], [0, "decisions", "jev-credits"], r.stderr);
  } finally { await two.close(); }
});

test("A06: 대상 모델을 못 찾아도 이미 나온 판정은 JSON 으로 남고 배정만 빈다", async () => {
  const cold = () => { const f = ladder(); fs.rmSync(path.join(f.home, "jev-model-cache.json")); return f; };
  const f = cold(), t = await f.jev(["tier", "--state", "결제 금액 변경", "--task", "T9"]);
  assert.equal(t.status, 0, t.stderr);
  assert.deepEqual([t.json.tier, t.json.source, t.json.codex, t.json.claude.model], ["critical", "deterministic", null, "opus"]);
  assert.deepEqual(t.json.unresolved_targets.map(u => u.target), ["openai.astra"]);
  assert.ok(!fs.existsSync(path.join(f.home, "state", "tier-records")), "빈 배정은 난이도 가드의 실행 근거로 남기지 않는다");
  const r = await cold().jev(reviewArgs());
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([r.json.tier, r.json.degraded, r.json.model, r.json.cli, r.json.unresolved_targets.map(u => u.target)], ["high", true, null, null, ["agy.high"]]);
  // 검수가 필요 없어서 비운 것과는 구별된다.
  const done = await cold().jev(reviewArgs("--after-approve"));
  assert.deepEqual([done.json.model, done.json.tier, done.json.unresolved_targets], [null, null, undefined]);
  const audit = await cold().jev(["tier", "--security-audit", "--state", "x"]);
  assert.deepEqual([audit.status, audit.json.tier, audit.json.codex], [0, "security-audit", null]);
  const warm = await ladder().jev(["tier", "--state", "결제 금액 변경"]);
  assert.deepEqual([warm.json.codex.model, warm.json.unresolved_targets], ["gpt-6.3-astra", undefined]);
});

test("A07: 상대 경로로 적은 CLI 는 check 와 실행이 같은 파일을 쓴다", async () => {
  const dir = path.join(tmp, "한 글 Tools");
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(fileURLToPath(new URL("./support/fake-cli.mjs", import.meta.url)), path.join(dir, "검증 도구.mjs"));
  const f = ladder({ clis: ["claude"], JEV_CLI_BIN_CLAUDE: path.join("한 글 Tools", "검증 도구.mjs") });   // runCli 의 작업 폴더가 tmp 다
  assert.equal((await f.jev(["check"])).json.cli, "claude");
  const r = await f.jev([...noul, "--strict", "--no-cache"]);
  assert.deepEqual([r.status, r.json.ok, f.asked().length], [0, true, 1], r.stdout);
});

test("A08: 다음 CLI 가 성공해도 앞 CLI 의 정리 경고가 tier·review-tier 에 남는다", async () => {
  const setup = answer => ladder({ clis: ["gemini", "opencode"], mode: { gemini: "fail" }, cleanup: { code: 7 }, answer });
  const t = await setup({ q0: { choice: "standard", confidence: 0.9 } }).jev(["tier", "--state", "버튼 색을 바꾼다"]);
  assert.equal(t.json.cli, "opencode", t.stdout + t.stderr);
  assert.match(t.json.cleanupWarning, /gemini 세션 정리 실패: exit 7/);
  const r = await setup({ q0: { noul: 0.45, confidence: 0.85 } }).jev(reviewArgs());
  assert.equal(r.json.source, "cli-self");
  assert.match(r.json.cleanupWarning, /gemini 세션 정리 실패: exit 7/);
});

test("A08: 재질문이 있으면 두 번의 정리 경고를 함께 낸다", async () => {
  const { cleanupWarnings } = await import("../scripts/fallback.mjs");
  assert.deepEqual(cleanupWarnings({ attempts: [{ cleanupWarning: "a" }, {}], cleanupWarning: "b" }, { attempts: [{ cleanupWarning: "c" }] }, undefined), { cleanupWarning: "a; b; c" });
  assert.deepEqual(cleanupWarnings({ ok: true }, undefined), {});
});

test("A09: 값이 빠진 옵션은 모델을 부르기 전에 사용법 오류다", async () => {
  for (const flag of ["--timeout-ms", "--retries", "--state-file", "--task"]) {
    const r = await ladder().jev([...noul, flag]);
    assert.deepEqual([r.status, r.stdout], [2, ""], flag);
    assert.match(r.stderr, new RegExp(`${flag} 에 값이 없다`));
  }
  // 값 자리에 다른 옵션이 오면 그 옵션을 값으로 삼지 않는다.
  for (const [flag, args] of [["--task", ["tier", "--security-audit", "--state", "x", "--task", "--no-cache"]], ["--state", ["tier", "--state", "--task", "T1"]],
    ["--retries", [...noul, "--retries", "--strict"]], ["--root", reviewArgs("--root", "--after-approve")]]) {
    const r = await ladder().jev(args);
    assert.deepEqual([r.status, r.stdout], [2, ""], args.join(" "));
    assert.match(r.stderr, new RegExp(`${flag} 에 값이 없다`));
  }
  assert.equal((await ladder().jev([...noul, "--timeout-ms", "1000", "--retries", "0"])).status, 0);
  assert.equal((await ladder().jev(["noul", "질문", "--state", "--unknown 은 그냥 글이다"])).status, 0);
});
