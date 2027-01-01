// node --test plugins/jev/tests/decisions.test.mjs
// 네트워크를 쓰지 않는다. 127.0.0.1 의 가짜 서버(node:http)를 DECISIONS_BASE_URL·TYPESAFE_ENDPOINT 로 가리킨다.
// 모든 자식 프로세스 환경에서 진짜 TYPESAFE_API_KEY·OPENAI_API_KEY 를 지우고, 필요할 때만 가짜 키를 넣는다.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { JEV, base, tmp, FAKE_OPENAI, FAKE_TYPESAFE, KEY_VARS, cleanEnv, fakeServer, runCli, USAGE, decisionsOk, decEnv, jevEnv } from "./support/decisions-env.mjs";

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

test("no key at all → --strict 는 exit 3, 기본은 강등 응답(exit 0). 둘 다 두 키를 알려 주고 요청하지 않는다", async () => {
  const s = await fakeServer(() => decisionsOk([]));
  try {
    for (const [more, status] of [[["--strict"], 3], [[], 0]]) {
      const r = await runCli(["noul", "x", "--state", "s", ...more], cleanEnv({ DECISIONS_BASE_URL: s.url, TYPESAFE_ENDPOINT: s.url }));
      assert.equal(r.status, status);
      assert.equal(r.json.ok, false);
      assert.match(r.json.error, /TYPESAFE_API_KEY/);
      assert.match(r.json.error, /OPENAI_API_KEY/);
    }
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
      model: "jev-latest", ms: r.json.ms, backend: "jev", confidence_source: "calibrated" });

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
