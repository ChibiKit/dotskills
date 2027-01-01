// node --test plugins/jev/tests/decisions-credit.test.mjs
// 등급 판정과 Jev 크레딧 부족 → Decisions 대체. 네트워크를 쓰지 않는다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { JEV, FAKE_OPENAI, FAKE_TYPESAFE, CREDIT_FILE, cleanEnv, fakeServer, runCli, decisionsOk, decEnv, pair, noulArgs } from "./support/decisions-env.mjs";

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
    const none = await runCli(["tier", "--state", "x", "--strict"], cleanEnv());
    assert.equal(none.status, 1);
    assert.match(none.stderr, /난이도 판정 실패/);
  } finally { await s.close(); }
});

// ---- Jev 크레딧 부족 → Decisions 대체 ------------------------------------------------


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
