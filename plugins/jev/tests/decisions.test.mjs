// node --test plugins/jev/tests/decisions.test.mjs
// 네트워크를 쓰지 않는다. 127.0.0.1 의 가짜 서버(node:http)를 DECISIONS_BASE_URL·TYPESAFE_ENDPOINT 로 가리킨다.
// 모든 자식 프로세스 환경에서 진짜 TYPESAFE_API_KEY·OPENAI_API_KEY 를 지우고, 필요할 때만 가짜 키를 넣는다.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

process.env.JEV_MODEL_AUTO_REFRESH = "0";   // 시험이 실제 공급자의 모델 목록을 조회하지 않게 한다
const here = path.dirname(fileURLToPath(import.meta.url));
const JEV = path.resolve(here, "..", "scripts", "jev.mjs");
const base = process.env.ACCEPT_TMP || os.tmpdir();
fs.mkdirSync(base, { recursive: true });
const tmp = fs.mkdtempSync(path.join(base, "jev-decisions-"));

const FAKE_OPENAI = "sk-test-FAKEOPENAIKEY0123456789";
const FAKE_TYPESAFE = "ts-test-FAKETYPESAFEKEY0123456789";
const KEY_VARS = ["TYPESAFE_API_KEY", "TYPESAFE_ENDPOINT", "TYPESAFE_MODEL", "OPENAI_API_KEY", "DECISIONS_BASE_URL",
  "OPENAI_BASE_URL", "DECISIONS_MODEL", "OPENAI_ORG_ID", "OPENAI_PROJECT_ID", "JEV_BACKEND"];
for (const k of KEY_VARS) delete process.env[k];   // 이 프로세스에서 import 하는 jev.mjs 도 진짜 키를 못 본다
// 크레딧 상태 파일은 진짜 홈이 아니라 임시 DOTSKILLS_HOME 에 쓴다.
const DS_HOME = path.join(tmp, "dotskills-home");
process.env.DOTSKILLS_HOME = DS_HOME;
fs.mkdirSync(DS_HOME, { recursive: true });
fs.writeFileSync(path.join(DS_HOME, "jev-model-cache.json"), JSON.stringify({
  updatedAt: "2026-12-06",
  agy: { high: "gemini-4-neon-high", xhigh: "gemini-4-neon-xhigh" },
  openai: { luna: "gpt-6-luna", sol: "gpt-6.2-sol", astra: "gpt-6.3-astra" },
}));
const CREDIT_FILE = path.join(DS_HOME, "state", "jev-credit.json");

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of KEY_VARS) delete env[k];
  return { ...env, DOTSKILLS_HOME: DS_HOME, JEV_CREDIT_FALLBACK: "", ...extra };
}

/** 가짜 HTTP 서버. handler(req, body) → {status, json} | {hang:true}. 요청은 reqs 에 쌓인다. */
async function fakeServer(handler) {
  const reqs = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", c => { raw += c; });
    req.on("end", () => {
      let body = null;
      try { body = JSON.parse(raw); } catch { /* 그대로 둔다 */ }
      const rec = { method: req.method, url: req.url, headers: req.headers, body };
      reqs.push(rec);
      const out = handler(rec);
      if (out.hang) return;   // 응답하지 않는다 → 시간 초과
      res.writeHead(out.status ?? 200, { "Content-Type": "application/json" });
      res.end(typeof out.json === "string" ? out.json : JSON.stringify(out.json));
    });
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, reqs, close: () => new Promise(r => { server.closeAllConnections(); server.close(r); }) };
}

/** jev.mjs CLI 를 비동기로 돌린다(서버가 같은 이벤트 루프에서 응답해야 하므로 spawnSync 를 쓰지 않는다). */
function runCli(args, env, input = "") {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [JEV, ...args], { env, cwd: tmp, windowsHide: true });
    let stdout = "", stderr = "";
    p.stdout.on("data", c => { stdout += c; });
    p.stderr.on("data", c => { stderr += c; });
    p.on("error", reject);
    p.on("close", status => {
      let json = null;
      try { json = JSON.parse(stdout); } catch { /* 출력이 JSON 이 아닐 수 있다 */ }
      resolve({ status, stdout, stderr, json });
    });
    p.stdin.end(input);
  });
}

const USAGE = { input_tokens: 42, input_tokens_details: { cached_tokens: 7, cache_write_tokens: 0 }, output_tokens: 0,
  output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 42 };
const decisionsOk = answers => ({ json: { model: "gpt-6-luna", answers, usage: USAGE } });
const decEnv = (url, extra = {}) => cleanEnv({ OPENAI_API_KEY: FAKE_OPENAI, DECISIONS_BASE_URL: `${url}/v1/`, ...extra });
const jevEnv = (url, extra = {}) => cleanEnv({ TYPESAFE_API_KEY: FAKE_TYPESAFE, TYPESAFE_ENDPOINT: `${url}/v1/systemone`, ...extra });

// ---- 요청 모양 -------------------------------------------------------------------

test("choice: request shape, headers, trailing-slash base URL, normalized Jev shape", async () => {
  const s = await fakeServer(() => decisionsOk([{ type: "choice", name: "q", choice: "impl", confidence: 0.93,
    probabilities: [{ value: "impl", probability: 0.95 }, { value: "spec", probability: 0.05 }] }]));
  try {
    const r = await runCli(["choice", "Why did it fail?", "--option", "impl=구현 버그", "--option", "spec=명세 모호", "--state", "상태 글"],
      decEnv(s.url, { OPENAI_ORG_ID: "org-test", OPENAI_PROJECT_ID: "proj-test" }));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(s.reqs.length, 1);
    const q = s.reqs[0];
    assert.equal(q.method, "POST");
    assert.equal(q.url, "/v1/decisions");
    assert.equal(q.headers.authorization, `Bearer ${FAKE_OPENAI}`);
    assert.equal(q.headers["openai-organization"], "org-test");
    assert.equal(q.headers["openai-project"], "proj-test");
    assert.deepEqual(q.body, {
      model: "gpt-6-luna",
      input: "상태 글",
      questions: [{ type: "choice", name: "q", instructions: "Why did it fail?",
        choices: [{ value: "impl", description: "구현 버그" }, { value: "spec", description: "명세 모호" }] }],
    });
    const j = r.json;
    assert.equal(j.ok, true);
    assert.equal(j.backend, "decisions");
    assert.equal(j.model, "gpt-6-luna");
    assert.deepEqual(j.answers, { q: { choice: "impl", confidence: 0.93, probabilities: { impl: 0.95, spec: 0.05 } } });
    assert.equal(j.usage.input_tokens, 42);
    assert.equal(j.usage.output_tokens, 0);
    assert.equal(j.usage.cached_tokens, 7);
    assert.deepEqual(j.usage.raw, USAGE);
    assert.equal(typeof j.ms, "number");
    assert.ok(!r.stdout.includes(FAKE_OPENAI));
  } finally { await s.close(); }
});

test("no org/project headers when the env vars are absent", async () => {
  const s = await fakeServer(() => decisionsOk([{ type: "predicate", name: "q", probability: 0.5 }]));
  try {
    const r = await runCli(["noul", "x", "--state", "s"], decEnv(s.url));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(s.reqs[0].headers["openai-organization"], undefined);
    assert.equal(s.reqs[0].headers["openai-project"], undefined);
  } finally { await s.close(); }
});

test("score: levels mapping and normalized answer; 1 or 11 levels refused before any request", async () => {
  const s = await fakeServer(() => decisionsOk([{ type: "score", name: "q", score: 1.1, confidence: 0.55, probabilities: [
    { value: 0, label: "기준 없음", probability: 0.1 }, { value: 1, label: "기준 일부", probability: 0.7 },
    { value: 2, label: "기준 명확", probability: 0.2 }] }]));
  try {
    const r = await runCli(["score", "명세의 구체성", "--level", "기준 없음", "--level", "기준 일부", "--level", "기준 명확"],
      decEnv(s.url), "명세 본문");
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(s.reqs[0].body.questions, [{ type: "score", name: "q", instructions: "명세의 구체성",
      levels: [{ label: "기준 없음" }, { label: "기준 일부" }, { label: "기준 명확" }] }]);
    assert.equal(s.reqs[0].body.input, "명세 본문");
    assert.deepEqual(r.json.answers, { q: { score: 1.1, confidence: 0.55, probabilities: { 0: 0.1, 1: 0.7, 2: 0.2 } } });

    const levels = Array.from({ length: 11 }, (_, i) => ["--level", `L${i}`]).flat();
    const r11 = await runCli(["score", "too many", ...levels, "--state", "s"], decEnv(s.url));
    assert.equal(r11.status, 2);
    assert.match(r11.stderr, /2–10/);
    const qf = path.join(tmp, "one-level.json");
    fs.writeFileSync(qf, JSON.stringify({ a: { type: "score", instructions: "x", criteria: ["only"] } }));
    const r1 = await runCli(["ask", "--questions", qf, "--state", "s"], decEnv(s.url));
    assert.equal(r1.status, 2);
    assert.equal(s.reqs.length, 1, "잘못된 질문은 보내지 않는다");
  } finally { await s.close(); }
});

test("noul → predicate; confidence derived as max(p, 1-p)", async () => {
  const s = await fakeServer(() => decisionsOk([{ type: "predicate", name: "q", probability: 0.2 }]));
  try {
    const r = await runCli(["noul", "The diff weakens tests.", "--state", "diff"], decEnv(s.url));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(s.reqs[0].body.questions, [{ type: "predicate", name: "q", instructions: "The diff weakens tests." }]);
    assert.deepEqual(r.json.answers, { q: { noul: 0.2, confidence: 0.8, confidence_source: "derived" } });
  } finally { await s.close(); }
});

test("ask: several questions in one request, answers matched by name (not order); >400 refused", async () => {
  const s = await fakeServer(() => decisionsOk([
    { type: "predicate", name: "gamed", probability: 0.07 },
    { type: "score", name: "spec", score: 1, confidence: 0.9, probabilities: [{ value: 0, label: "a", probability: 0.05 }, { value: 1, label: "b", probability: 0.95 }] },
    { type: "choice", name: "cause", choice: "gate", confidence: 0.64,
      probabilities: [{ value: "impl", probability: 0.22 }, { value: "spec", probability: 0.02 }, { value: "gate", probability: 0.76 }] },
  ]));
  try {
    const qf = path.join(tmp, "q.json");
    fs.writeFileSync(qf, JSON.stringify({
      cause: { type: "choice", instructions: "Why?", criteria: { impl: "구현", spec: "명세", gate: "기준" } },
      spec: { type: "score", instructions: "How specific?", criteria: ["a", "b"] },
      gamed: { type: "noul", instructions: "Gamed?" },
    }));
    const r = await runCli(["ask", "--questions", qf, "--state", "s"], decEnv(s.url));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(s.reqs.length, 1);
    assert.deepEqual(s.reqs[0].body.questions.map(q => [q.type, q.name]), [["choice", "cause"], ["score", "spec"], ["predicate", "gamed"]]);
    assert.deepEqual(r.json.answers, {
      cause: { choice: "gate", confidence: 0.64, probabilities: { impl: 0.22, spec: 0.02, gate: 0.76 } },
      spec: { score: 1, confidence: 0.9, probabilities: { 0: 0.05, 1: 0.95 } },
      gamed: { noul: 0.07, confidence: 0.93, confidence_source: "derived" },
    });

    const big = path.join(tmp, "q401.json");
    fs.writeFileSync(big, JSON.stringify(Object.fromEntries(Array.from({ length: 401 }, (_, i) => [`n${i}`, { type: "noul", instructions: "x" }]))));
    const rb = await runCli(["ask", "--questions", big, "--state", "s"], decEnv(s.url));
    assert.equal(rb.status, 2);
    assert.match(rb.stderr, /400/);
    assert.equal(s.reqs.length, 1);
  } finally { await s.close(); }
});

test("normalized Decisions output has the same shape as the Jev output for the same answers", async () => {
  const jevAnswers = {
    cause: { choice: "impl", confidence: 0.93, probabilities: { impl: 0.95, spec: 0.05 } },
  };
  const dec = await fakeServer(() => decisionsOk([{ type: "choice", name: "cause", choice: "impl", confidence: 0.93,
    probabilities: [{ value: "impl", probability: 0.95 }, { value: "spec", probability: 0.05 }] }]));
  const jev = await fakeServer(() => ({ json: { answers: jevAnswers, usage: { input_tokens: 42, output_tokens: 38 }, model: "jev-latest" } }));
  try {
    const qf = path.join(tmp, "same.json");
    fs.writeFileSync(qf, JSON.stringify({ cause: { type: "choice", instructions: "Why?", criteria: { impl: "구현", spec: "명세" } } }));
    const a = await runCli(["ask", "--questions", qf, "--state", "s"], decEnv(dec.url));
    const b = await runCli(["ask", "--questions", qf, "--state", "s"], jevEnv(jev.url));
    assert.equal(a.status, 0, a.stdout);
    assert.equal(b.status, 0, b.stdout);
    assert.deepEqual(a.json.answers, b.json.answers);
    assert.deepEqual(Object.keys(a.json).sort(), Object.keys(b.json).sort());
    assert.equal(a.json.backend, "decisions");
    assert.equal(b.json.backend, "jev");
    assert.equal(typeof a.json.usage.input_tokens, "number");
  } finally { await dec.close(); await jev.close(); }
});

// ---- 오류 -----------------------------------------------------------------------

test("refusal → exit 1, never a guessed answer", async () => {
  const s = await fakeServer(() => decisionsOk([{ type: "refusal", name: "q" }]));
  try {
    const r = await runCli(["choice", "x", "--option", "a=1", "--option", "b=2", "--state", "s"], decEnv(s.url));
    assert.equal(r.status, 1);
    assert.equal(r.json.ok, false);
    assert.equal(r.json.backend, "decisions");
    assert.match(r.json.error, /refusal/);
    assert.deepEqual(r.json.refused, ["q"]);
    assert.equal(r.json.answers.q, undefined);
  } finally { await s.close(); }
});

test("HTTP 401 → exit 1 with status and API message, key never printed (even if the API echoes it)", async () => {
  const s = await fakeServer(rec => ({ status: 401, json: { error: { message: `Incorrect API key provided: ${rec.headers.authorization.slice(7)}`, code: "invalid_api_key" } } }));
  try {
    const r = await runCli(["noul", "x", "--state", "s"], decEnv(s.url));
    assert.equal(r.status, 1);
    assert.equal(r.json.ok, false);
    assert.equal(r.json.status, 401, r.stdout + r.stderr);
    assert.match(r.json.error, /HTTP 401: Incorrect API key provided/);
    assert.ok(!r.stdout.includes(FAKE_OPENAI) && !r.stderr.includes(FAKE_OPENAI), "키가 출력에 나오면 안 된다");
    assert.equal(s.reqs.length, 1, "401 은 재시도하지 않는다");
  } finally { await s.close(); }
});

test("HTTP 500 → retried, then exit 1 with status", async () => {
  const s = await fakeServer(() => ({ status: 500, json: { error: { message: "server exploded" } } }));
  try {
    const r = await runCli(["noul", "x", "--state", "s", "--retries", "1"], decEnv(s.url));
    assert.equal(r.status, 1);
    assert.equal(r.json.status, 500, r.stdout + r.stderr);
    assert.match(r.json.error, /server exploded/);
    assert.equal(s.reqs.length, 2);
    assert.ok(!r.stdout.includes(FAKE_OPENAI));
  } finally { await s.close(); }
});

test("timeout → exit 1 with 시간 초과", async () => {
  const s = await fakeServer(() => ({ hang: true }));
  try {
    const r = await runCli(["noul", "x", "--state", "s", "--timeout-ms", "300", "--retries", "0"], decEnv(s.url));
    assert.equal(r.status, 1);
    assert.equal(r.json.ok, false);
    assert.match(r.json.error, /시간 초과 \(300ms\)/);
    assert.ok(!r.stdout.includes(FAKE_OPENAI));
  } finally { await s.close(); }
});

// ---- 백엔드 선택 -----------------------------------------------------------------

test("backend matrix via check (no network)", async () => {
  const check = env => runCli(["check"], env);
  let r = await check(cleanEnv({ TYPESAFE_API_KEY: FAKE_TYPESAFE }));
  assert.equal(r.status, 0);
  assert.deepEqual(r.json, { key: true, backend: "jev", model: "jev-latest", endpoint: "https://api.typesafe.ai/v1/systemone" });

  r = await check(cleanEnv({ OPENAI_API_KEY: FAKE_OPENAI }));
  assert.equal(r.status, 0);
  assert.deepEqual(r.json, { key: true, backend: "decisions", model: "gpt-6-luna", endpoint: "https://api.openai.com/v1/decisions" });

  r = await check(cleanEnv({ OPENAI_API_KEY: FAKE_OPENAI, OPENAI_BASE_URL: "http://127.0.0.1:9/v1//", DECISIONS_MODEL: "gpt-6-luna-x" }));
  assert.equal(r.json.endpoint, "http://127.0.0.1:9/v1/decisions");
  assert.equal(r.json.model, "gpt-6-luna-x");
  r = await check(cleanEnv({ OPENAI_API_KEY: FAKE_OPENAI, OPENAI_BASE_URL: "http://a.invalid/v1", DECISIONS_BASE_URL: "http://127.0.0.1:9/x" }));
  assert.equal(r.json.endpoint, "http://127.0.0.1:9/x/decisions", "DECISIONS_BASE_URL 이 OPENAI_BASE_URL 보다 먼저다");

  r = await check(cleanEnv({ TYPESAFE_API_KEY: FAKE_TYPESAFE, OPENAI_API_KEY: FAKE_OPENAI }));
  assert.equal(r.json.backend, "jev", "둘 다 있으면 Jev");

  r = await check(cleanEnv());
  assert.equal(r.status, 3);
  assert.equal(r.json.key, false);
  assert.equal(r.json.backend, null);
  assert.match(r.json.error, /TYPESAFE_API_KEY.*OPENAI_API_KEY/);

  r = await check(cleanEnv({ TYPESAFE_API_KEY: FAKE_TYPESAFE, OPENAI_API_KEY: FAKE_OPENAI, JEV_BACKEND: "decisions" }));
  assert.equal(r.json.backend, "decisions");
  r = await check(cleanEnv({ TYPESAFE_API_KEY: FAKE_TYPESAFE, OPENAI_API_KEY: FAKE_OPENAI, JEV_BACKEND: "jev" }));
  assert.equal(r.json.backend, "jev");
  r = await check(cleanEnv({ TYPESAFE_API_KEY: FAKE_TYPESAFE, JEV_BACKEND: "decisions" }));
  assert.equal(r.status, 3);
  assert.match(r.json.error, /JEV_BACKEND=decisions 인데 OPENAI_API_KEY 가 없다/);
  r = await check(cleanEnv({ OPENAI_API_KEY: FAKE_OPENAI, JEV_BACKEND: "jev" }));
  assert.equal(r.status, 3);
  assert.match(r.json.error, /JEV_BACKEND=jev 인데 TYPESAFE_API_KEY 가 없다/);
  r = await check(cleanEnv({ OPENAI_API_KEY: FAKE_OPENAI, JEV_BACKEND: "bogus" }));
  assert.equal(r.status, 2);
  for (const out of [r.stdout, r.stderr]) assert.ok(!out.includes(FAKE_OPENAI) && !out.includes(FAKE_TYPESAFE));
});

test("no key at all → exit 3 naming both keys, no request", async () => {
  const s = await fakeServer(() => decisionsOk([]));
  try {
    const r = await runCli(["noul", "x", "--state", "s"], cleanEnv({ DECISIONS_BASE_URL: s.url, TYPESAFE_ENDPOINT: s.url }));
    assert.equal(r.status, 3);
    assert.equal(r.json.ok, false);
    assert.match(r.json.error, /TYPESAFE_API_KEY/);
    assert.match(r.json.error, /OPENAI_API_KEY/);
    assert.equal(s.reqs.length, 0);
  } finally { await s.close(); }
});

test("both keys → Jev path (unchanged request), Decisions server untouched; JEV_BACKEND=decisions flips it", async () => {
  const dec = await fakeServer(() => decisionsOk([{ type: "predicate", name: "q", probability: 0.3 }]));
  const jev = await fakeServer(() => ({ json: { answers: { q: { noul: 0.3, confidence: 0.9 } }, usage: { input_tokens: 5, output_tokens: 21 }, model: "jev-latest" } }));
  try {
    const both = { ...jevEnv(jev.url), OPENAI_API_KEY: FAKE_OPENAI, DECISIONS_BASE_URL: dec.url };
    const r = await runCli(["noul", "x", "--state", "s"], both);
    assert.equal(r.status, 0, r.stdout);
    assert.equal(jev.reqs.length, 1);
    assert.equal(dec.reqs.length, 0);
    assert.deepEqual(jev.reqs[0].body, { state: "s", model: "jev-latest", questions: { q: { type: "noul", instructions: "x" } } });
    assert.equal(jev.reqs[0].headers.authorization, `Bearer ${FAKE_TYPESAFE}`);
    assert.deepEqual(r.json, { ok: true, answers: { q: { noul: 0.3, confidence: 0.9 } }, usage: { input_tokens: 5, output_tokens: 21 },
      model: "jev-latest", ms: r.json.ms, backend: "jev" });

    const r2 = await runCli(["noul", "x", "--state", "s"], { ...both, JEV_BACKEND: "decisions" });
    assert.equal(r2.status, 0, r2.stdout);
    assert.equal(dec.reqs.length, 1);
    assert.equal(jev.reqs.length, 1);
    assert.equal(r2.json.backend, "decisions");
  } finally { await dec.close(); await jev.close(); }
});

test("backend()/hasKey() in-process follow the env at call time", async () => {
  const mod = await import(pathToFileURL(JEV).href);
  const saved = Object.fromEntries(KEY_VARS.map(k => [k, process.env[k]]));
  try {
    assert.equal(mod.backend(), null);
    assert.equal(mod.hasKey(), false);
    const r0 = await mod.ask({ state: "s", questions: { q: { type: "noul", instructions: "x" } } });
    assert.equal(r0.ok, false);
    assert.match(r0.error, /OPENAI_API_KEY/);
    process.env.OPENAI_API_KEY = FAKE_OPENAI;
    assert.equal(mod.backend(), "decisions");
    assert.equal(mod.hasKey(), true);
    process.env.TYPESAFE_API_KEY = FAKE_TYPESAFE;
    assert.equal(mod.backend(), "jev");
    process.env.JEV_BACKEND = "decisions";
    assert.equal(mod.backend(), "decisions");
    delete process.env.OPENAI_API_KEY;
    assert.equal(mod.backend(), null);
    assert.equal(mod.hasKey(), false);
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

// ---- tier ----------------------------------------------------------------------

test("tier: confidence 가 0~1 밖이거나 숫자가 아니면 답 형식 오류 → 무음 폴백 없이 오류 중단", async () => {
  let conf = 1.5;
  const s = await fakeServer(() => decisionsOk([{ type: "choice", name: "tier", choice: "critical", confidence: conf,
    probabilities: [{ value: "light", probability: 0.01 }, { value: "standard", probability: 0.01 }, { value: "heavy", probability: 0.01 }, { value: "critical", probability: 0.97 }] }]));
  try {
    for (const bad of [1.5, -0.2, "0.9", null]) {
      conf = bad;
      const r = await runCli(["tier", "--state", "돈 관련 작업"], decEnv(s.url));
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.match(r.stderr, /난이도 판정 실패/);
    }
    conf = 1;   // 경계값은 유효
    assert.equal((await runCli(["tier", "--state", "돈 관련 작업"], decEnv(s.url))).json.tier, "critical");
    conf = 0;
    assert.equal((await runCli(["tier", "--state", "돈 관련 작업"], decEnv(s.url))).json.source, "jev");
  } finally { await s.close(); }
});

test("tier on the Decisions backend keeps TIER_MAP semantics", async () => {
  let conf = 0.92;
  const s = await fakeServer(() => decisionsOk([{ type: "choice", name: "tier", choice: "standard", confidence: conf,
    probabilities: [{ value: "light", probability: 0.02 }, { value: "standard", probability: 0.94 }, { value: "heavy", probability: 0.03 }, { value: "critical", probability: 0.01 }] }]));
  try {
    const r = await runCli(["tier", "--state", "작은 기능 추가"], decEnv(s.url));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(s.reqs[0].body.questions[0].choices.map(c => c.value), ["light", "standard", "heavy", "critical"]);
    assert.equal(r.json.tier, "standard");
    assert.equal(r.json.source, "jev");
    assert.equal(r.json.backend, "decisions");
    assert.equal(r.json.confidence, 0.92);
    assert.deepEqual(r.json.codex, { model: "gpt-6.3-astra", effort: "low" });
    assert.deepEqual(r.json.claude, { model: "sonnet", effort: "medium" });

    conf = 0.5;
    const low = await runCli(["tier", "--state", "작은 기능 추가"], decEnv(s.url));
    // 확신 0.5 여도 Jev 가 고른 등급을 쓴다(덮어쓰지 않음). 낮은 확신은 표시만.
    assert.equal(low.json.tier, "standard");
    assert.equal(low.json.source, "jev");
    assert.equal(low.json.jevTier, "standard");
    assert.equal(low.json.lowConfidence, true);
    assert.equal(low.json.confidence, 0.5);

    conf = 0.3;
    const verylow = await runCli(["tier", "--state", "작은 기능 추가"], decEnv(s.url));
    assert.equal(verylow.json.tier, "standard");
    assert.equal(verylow.json.source, "jev");

    // 키가 없으면 무음 폴백 대신 오류 중단
    const none = await runCli(["tier", "--state", "x"], cleanEnv());
    assert.equal(none.status, 1);
    assert.match(none.stderr, /난이도 판정 실패/);
  } finally { await s.close(); }
});

// ---- Jev 크레딧 부족 → Decisions 대체 ------------------------------------------------

const DEC_ANSWER = [{ type: "predicate", name: "q", probability: 0.25 }];
/** Jev 서버 응답을 정해 두고 두 서버를 띄운다. */
async function pair(jevReply, decReply = () => decisionsOk(DEC_ANSWER)) {
  const jev = await fakeServer(jevReply);
  const dec = await fakeServer(decReply);
  const env = (extra = {}) => ({ ...jevEnv(jev.url), OPENAI_API_KEY: FAKE_OPENAI, DECISIONS_BASE_URL: dec.url, ...extra });
  return { jev, dec, env, close: async () => { await jev.close(); await dec.close(); } };
}
const noulArgs = (...more) => ["noul", "x", "--state", "s", "--retries", "0", ...more];

test("isCreditFailure pattern table", async () => {
  const { isCreditFailure } = await import(pathToFileURL(JEV).href);
  assert.equal(isCreditFailure(402, ""), true);
  assert.equal(isCreditFailure(402, "anything"), true);
  assert.equal(isCreditFailure(429, JSON.stringify({ error: { code: "insufficient_quota", message: "You exceeded your current quota" } })), true);
  assert.equal(isCreditFailure(429, JSON.stringify({ error: { type: "INSUFFICIENT_CREDITS" } })), true);
  assert.equal(isCreditFailure(403, JSON.stringify({ message: "Billing hard limit reached" })), true);
  assert.equal(isCreditFailure(400, "Your credit balance is too low"), true);
  assert.equal(isCreditFailure(400, JSON.stringify({ detail: "Payment Required" })), true);
  assert.equal(isCreditFailure(429, JSON.stringify({ error: { code: "rate_limit_exceeded", message: "Too many requests, slow down" } })), false);
  assert.equal(isCreditFailure(429, ""), false);
  assert.equal(isCreditFailure(401, "insufficient credits"), false, "401 은 키 문제다");
  assert.equal(isCreditFailure(500, "credit service down"), false);
  assert.equal(isCreditFailure(529, "quota"), false);
});

test("Jev 402 → same request answered by Decisions once; output says so, no secrets", async () => {
  const p = await pair(rec => ({ status: 402, json: { error: { code: "insufficient_credits", message: `No credits left for key ${rec.headers.authorization.slice(7)}` } } }));
  try {
    const r = await runCli(["noul", "x", "--state", "s"], p.env());
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(p.jev.reqs.length, 1);
    assert.equal(p.dec.reqs.length, 1);
    assert.deepEqual(p.dec.reqs[0].body.questions, [{ type: "predicate", name: "q", instructions: "x" }]);
    assert.equal(p.dec.reqs[0].body.input, "s");
    assert.equal(r.json.ok, true);
    assert.equal(r.json.backend, "decisions");
    assert.deepEqual(r.json.answers, { q: { noul: 0.25, confidence: 0.75, confidence_source: "derived" } });
    assert.equal(r.json.fallback.from, "jev");
    assert.equal(r.json.fallback.reason, "jev-credits");
    assert.equal(r.json.fallback.status, 402);
    assert.match(r.json.fallback.message, /insufficient_credits/);
    for (const k of [FAKE_OPENAI, FAKE_TYPESAFE]) assert.ok(!r.stdout.includes(k) && !r.stderr.includes(k), "키가 출력에 나오면 안 된다");
  } finally { await p.close(); }
});

test("Jev 429 insufficient_quota → fallback without retrying Jev", async () => {
  const p = await pair(() => ({ status: 429, json: { error: { code: "insufficient_quota", message: "You exceeded your current quota" } } }));
  try {
    const r = await runCli(["noul", "x", "--state", "s"], p.env());   // 기본 retries 3 이어도 Jev 는 한 번만
    assert.equal(r.status, 0, r.stdout);
    assert.equal(p.jev.reqs.length, 1);
    assert.equal(p.dec.reqs.length, 1);
    assert.equal(r.json.fallback.status, 429);
  } finally { await p.close(); }
});

test("no fallback: plain 429 rate limit, 500, 401, timeout keep today's Jev error", async () => {
  for (const [label, reply, extra] of [
    ["429 rate limit", () => ({ status: 429, json: { error: { code: "rate_limit_exceeded", message: "Too many requests" } } }), []],
    ["500", () => ({ status: 500, json: { error: "internal" } }), []],
    ["401", () => ({ status: 401, json: { error: "invalid api key" } }), []],
    ["timeout", () => ({ hang: true }), ["--timeout-ms", "300"]],
  ]) {
    const p = await pair(reply);
    try {
      const r = await runCli(noulArgs(...extra), p.env());
      assert.equal(r.status, 1, label);
      assert.equal(r.json.backend, "jev", label);
      assert.equal(r.json.fallback, undefined, label);
      assert.equal(p.dec.reqs.length, 0, `${label}: Decisions 를 부르면 안 된다`);
    } finally { await p.close(); }
  }
});

test("credit failure without OPENAI_API_KEY, with JEV_CREDIT_FALLBACK=0, or with JEV_BACKEND=jev → today's error", async () => {
  const p = await pair(() => ({ status: 402, json: { error: { code: "insufficient_credits", message: "No credits" } } }));
  try {
    const noOpenai = p.env();
    delete noOpenai.OPENAI_API_KEY;
    for (const [label, env] of [["no OPENAI_API_KEY", noOpenai], ["JEV_CREDIT_FALLBACK=0", p.env({ JEV_CREDIT_FALLBACK: "0" })],
      ["JEV_BACKEND=jev", p.env({ JEV_BACKEND: "jev" })]]) {
      const before = p.jev.reqs.length;
      const r = await runCli(noulArgs(), env);
      assert.equal(r.status, 1, label);
      assert.deepEqual(Object.keys(r.json).sort(), ["backend", "error", "ms", "ok", "status"], label);
      assert.equal(r.json.status, 402, label);
      assert.match(r.json.error, /insufficient_credits/, label);
      assert.equal(p.jev.reqs.length, before + 1, label);
    }
    assert.equal(p.dec.reqs.length, 0);
  } finally { await p.close(); }
});

test("Decisions also fails after fallback → exit 1, both errors described, no loop", async () => {
  const p = await pair(() => ({ status: 402, json: { error: "payment required" } }),
    () => ({ status: 500, json: { error: { message: "decisions down" } } }));
  try {
    const r = await runCli(noulArgs(), p.env());
    assert.equal(r.status, 1);
    assert.equal(r.json.ok, false);
    assert.equal(r.json.backend, "decisions");
    assert.equal(r.json.fallback.reason, "jev-credits");
    assert.match(r.json.error, /Jev 크레딧 부족\(HTTP 402\)/);
    assert.match(r.json.error, /decisions down/);
    assert.equal(p.jev.reqs.length, 1);
    assert.equal(p.dec.reqs.length, 1);
  } finally { await p.close(); }
});

test("credit fallback: notice in JSON and stderr, state file written (count grows), removed after a normal Jev answer", async () => {
  fs.rmSync(CREDIT_FILE, { force: true });
  let jevMode = "credit";
  const p = await pair(() => jevMode === "credit"
    ? { status: 402, json: { error: { code: "insufficient_credits", message: "No credits" } } }
    : { json: { answers: { q: { noul: 0.4, confidence: 0.6 } }, usage: { input_tokens: 1, output_tokens: 1 }, model: "jev-latest" } });
  try {
    const NOTICE = "Jev 크레딧이 부족해 이번 판단은 OpenAI Decisions API 로 대신했습니다. Jev 크레딧을 충전해 주세요(https://console.typesafe.ai/keys).";
    const r = await runCli(noulArgs(), p.env());
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.json.notice, NOTICE);
    assert.ok(r.stderr.includes(NOTICE));
    const s1 = JSON.parse(fs.readFileSync(CREDIT_FILE, "utf8"));
    assert.deepEqual(Object.keys(s1).sort(), ["count", "lastAt", "lastReason", "since"]);
    assert.equal(s1.count, 1);
    assert.equal(s1.lastReason, "jev-credits (Jev HTTP 402)");
    const raw = fs.readFileSync(CREDIT_FILE, "utf8");
    assert.ok(!raw.includes(FAKE_OPENAI) && !raw.includes(FAKE_TYPESAFE) && !raw.includes("No credits"), "상태 파일에 키·오류 본문을 넣지 않는다");
    assert.deepEqual(fs.readdirSync(path.dirname(CREDIT_FILE)), ["jev-credit.json"], "임시 파일이 남지 않는다");

    await runCli(noulArgs(), p.env());
    const s2 = JSON.parse(fs.readFileSync(CREDIT_FILE, "utf8"));
    assert.equal(s2.count, 2);
    assert.equal(s2.since, s1.since);

    // 크레딧이 돌아와 Jev 가 정상으로 답한다
    jevMode = "ok";
    const ok = await runCli(noulArgs(), p.env());
    assert.equal(ok.status, 0, ok.stdout);
    assert.equal(ok.json.backend, "jev");
    assert.equal(ok.json.notice, undefined);
    assert.ok(!ok.stderr.includes("충전"));
    assert.ok(!fs.existsSync(CREDIT_FILE), "Jev 가 정상으로 답하면 상태 파일을 지운다");
  } finally { await p.close(); }
});

test("a non-credit Jev failure leaves the credit state file alone", async () => {
  fs.mkdirSync(path.dirname(CREDIT_FILE), { recursive: true });
  fs.writeFileSync(CREDIT_FILE, JSON.stringify({ since: "a", lastAt: "b", count: 5, lastReason: "x" }));
  const p = await pair(() => ({ status: 500, json: { error: "down" } }));
  try {
    const r = await runCli(noulArgs(), p.env());
    assert.equal(r.status, 1);
    assert.equal(JSON.parse(fs.readFileSync(CREDIT_FILE, "utf8")).count, 5);
  } finally { await p.close(); fs.rmSync(CREDIT_FILE, { force: true }); }
});

test("tier falls back too and reports it", async () => {
  const p = await pair(() => ({ status: 402, json: { error: "no credits" } }), () => decisionsOk([{ type: "choice", name: "tier", choice: "light", confidence: 0.95,
    probabilities: [{ value: "light", probability: 0.95 }, { value: "standard", probability: 0.05 }] }]));
  try {
    const r = await runCli(["tier", "--state", "오타 수정"], p.env());
    assert.equal(r.status, 0, r.stdout);
    assert.equal(r.json.tier, "light");
    assert.equal(r.json.backend, "decisions");
    assert.equal(r.json.fallback.reason, "jev-credits");
    assert.match(r.json.notice, /Jev 크레딧을 충전해 주세요/);
    assert.match(r.stderr, /Jev 크레딧을 충전해 주세요/);
  } finally { await p.close(); }
});

test.after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });
