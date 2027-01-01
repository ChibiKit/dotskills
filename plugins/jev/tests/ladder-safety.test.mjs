// node --test plugins/jev/tests/ladder-safety.test.mjs
// 보정되지 않은 신뢰도(llm-self·cli-self)와 강등(5순위)이 등급·검수 판정을 낮추지 못하는지 본다.
import { ENVELOPE, fakeServer, ladder, providerEnv } from "./support/ladder-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tier } from "../scripts/tier.mjs";
import { conservativeTier, criticalEvidence, deterministicTier } from "../scripts/tier-rules.mjs";

const PLAIN = "문서의 표를 다듬는다";
const files = dir => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map(String) : []);

async function tierWith(answer, spec, args = []) {
  const f = ladder({ clis: ["claude"], answer: { q0: answer } }), r = await f.jev(["tier", "--state", spec, ...args]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return r.json;
}

test("등급: 보정되지 않은 답은 확신이 낮으면 한 단계 올리고, 위험 근거가 있으면 critical 로 올린다", async () => {
  const sure = await tierWith({ choice: "standard", confidence: 0.95 }, PLAIN);
  assert.deepEqual([sure.tier, sure.source, sure.confidence_source, sure.cli], ["standard", "cli-self", "cli-self", "claude"]);
  assert.equal(sure.codex.model, "gpt-6.3-astra");
  const unsure = await tierWith({ choice: "light", confidence: 0.2 }, PLAIN);
  assert.deepEqual([unsure.tier, unsure.jevTier, unsure.raised], ["standard", "light", "low-confidence"]);
  const money = await tierWith({ choice: "light", confidence: 0.99 }, "결제 금액 계산을 고친다");
  assert.deepEqual([money.tier, money.raised], ["critical", "keyword-rule"]);
  // 보정된 답이라면 heavy 로 내리는 낮은 확신의 critical 도 그대로 둔다.
  const critical = await tierWith({ choice: "critical", confidence: 0.2 }, PLAIN);
  assert.deepEqual([critical.tier, critical.capped], ["critical", undefined]);
});

test("등급: 보정되지 않은 재질문은 첫 답의 등급을 낮추지 못하고 올리는 것만 한다", async t => {
  const replies = [], s = await fakeServer(() => ({ json: ENVELOPE.anthropic(JSON.stringify({ q0: replies.shift() })) })), env = providerEnv("anthropic", s.url);
  Object.assign(process.env, env);
  t.after(async () => { for (const key of Object.keys(env)) delete process.env[key]; await s.close(); });
  const reAsk = async (first, second) => { replies.push(first, second); return tier(PLAIN, { extra: "변경 파일 목록", useCache: false }); };
  const kept = await reAsk({ choice: "critical", confidence: 0.4 }, { choice: "light", confidence: 0.99 });
  assert.deepEqual([kept.tier, kept.jevTier, kept.reAskTier, kept.confidence_source, kept.raised], ["critical", "critical", "light", "llm-self", "first-answer"]);
  assert.equal((await reAsk({ choice: "heavy", confidence: 0.4 }, { choice: "standard", confidence: 0.9 })).tier, "heavy");
  const unsure = await reAsk({ choice: "standard", confidence: 0.4 }, { choice: "light", confidence: 0.6 });
  assert.deepEqual([unsure.tier, unsure.raised], ["heavy", "low-confidence"]);
  const up = await reAsk({ choice: "light", confidence: 0.4 }, { choice: "heavy", confidence: 0.9 });
  assert.deepEqual([up.tier, up.raised], ["heavy", undefined]);
});

test("등급: 보정되지 않은 답은 어떤 입력에서도 모델이 고른 것보다 낮아지지 않는다", () => {
  const order = ["light", "standard", "heavy", "critical"];
  for (const choice of order) for (const confidence of [0, 0.49, 0.5, 1]) for (const evidence of [null, "path", "keyword"]) {
    const { tier } = conservativeTier(choice, { confidence, threshold: 0.5, evidence });
    assert.ok(order.indexOf(tier) >= order.indexOf(choice), `${choice} ${confidence} ${evidence}`);
    if (evidence) assert.equal(tier, "critical");
    else if (confidence < 0.5 && choice !== "critical") assert.ok(order.indexOf(tier) > order.indexOf(choice));
  }
});

test("규칙: 위험한 경로와 낱말만 근거로 본다", () => {
  for (const spec of ["src/billing/total.ts 수정", "로그인 권한 확인", "refund flow", "사용자 비밀번호 재설정", "DB migration"]) assert.ok(criticalEvidence(spec), spec);
  for (const spec of [PLAIN, "배포 스크립트의 로그 글을 고친다", "docs/author.md 정리", "tokenizer 속도", "", null]) assert.equal(criticalEvidence(spec), null, String(spec));
  assert.equal(criticalEvidence("x", ["src/auth/session.ts"]), "path");
  assert.equal(deterministicTier("결제", { reason: "no-backend" }).source, "deterministic");
});

test("등급 5순위: 규칙에 걸리면 critical, 아니면 비워 두고 기록하지 않는다. 선언은 그대로, --strict 는 실패", async () => {
  const run = async (spec, ...more) => { const f = ladder(); return { f, ...(await f.jev(["tier", "--task", "t1", "--root", f.home, "--state", spec, ...more])) }; };
  const risky = await run("결제 금액 계산을 고친다");
  assert.equal(risky.status, 0, risky.stderr);
  assert.deepEqual([risky.json.tier, risky.json.source, risky.json.confidence_source, risky.json.degraded, risky.json.fallback_reason], ["critical", "deterministic", "deterministic", true, "no-backend"]);
  assert.ok(risky.json.codex && risky.json.claude);
  const plain = await run(PLAIN);
  assert.equal(plain.status, 0);
  assert.deepEqual([plain.json.tier, plain.json.source, plain.json.suggested_tier, plain.json.host_judgment_required], [null, "degraded", "standard", true]);
  assert.ok(!files(plain.f.home).some(name => /tier/.test(name)), "정하지 못한 등급을 기록하면 난이도 가드가 통과시킨다");
  const declared = await run(`tier: light\n${PLAIN}`);
  assert.deepEqual([declared.json.tier, declared.json.source], ["light", "declared"]);
  const strict = await run("결제 금액 계산을 고친다", "--strict");
  assert.equal(strict.status, 1);
  assert.match(strict.stderr, /난이도 판정 실패/);
});

const BODY = { plain: "스킬 문서에 표를 더했습니다.", generic: "목록에서 항목을 삭제합니다." };
async function review(answer, body, { args = [], config, env } = {}) {
  const f = ladder({ ...(answer ? { clis: ["claude"], answer: { q0: answer } } : {}), ...env }), file = path.join(f.home, "req.txt");
  fs.writeFileSync(file, `TAB: main\n[검수 요청 1] t1 — 정리\n${body}\n→ 본문 첫 줄에 단독으로 APPROVE — x 또는 HOLD — x\n`);
  if (config) { fs.mkdirSync(path.join(f.home, ".dotskills")); fs.writeFileSync(path.join(f.home, ".dotskills", "review-tier.json"), JSON.stringify(config)); }
  const r = await f.jev(["review-tier", file, "--root", f.home, ...args]);
  return { f, file, ...r };
}

test("검수: 보정되지 않은 답은 명확히 낮지 않으면 안전 경계로 올린다", async () => {
  for (const [answer, safety] of [[{ noul: 0.05, confidence: 0.95 }, false], [{ noul: 0.3, confidence: 0.7 }, false], [{ noul: 0.31, confidence: 0.95 }, true], [{ noul: 0.05, confidence: 0.69 }, true], [{ noul: 0.9, confidence: 0.1 }, true]]) {
    const { json, status, stderr } = await review(answer, BODY.plain);
    assert.equal(status, 0, stderr);
    assert.deepEqual([json.safety, json.confirmOnApprove, json.source, json.confidence_source], [safety, safety, "cli-self", "cli-self"], JSON.stringify(answer));
  }
});

test("검수: 보정되지 않은 낮은 답은 일반 낱말에 걸린 애매함을 지우지 못한다", async () => {
  const low = { noul: 0.01, confidence: 0.99 };
  assert.equal((await review(low, BODY.generic)).json.ambiguous, true);
  assert.equal((await review(low, BODY.generic, { config: { ambiguous: "confirm" } })).json.safety, true);
});

test("검수: 저장된 답도 출처를 잃지 않고, 강등이면 규칙만 쓰며, --strict·강제는 실패한다", async () => {
  const first = await review({ noul: 0.05, confidence: 0.95 }, BODY.plain), again = await first.f.jev(["review-tier", first.file, "--root", first.f.home]);
  assert.equal(first.f.asked().length, 1);
  assert.equal(again.json.confidence_source, "cli-self");
  assert.ok(!again.json.jevCached);
  const none = await review(null, BODY.plain);
  assert.deepEqual([none.status, none.json.degraded, none.json.confidence_source, none.json.safety], [0, true, "degraded", false]);
  for (const o of [{ args: ["--strict"] }, { env: { JEV_BACKEND: "jev" } }]) {
    const r = await review(null, BODY.plain, o);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /검수 등급 판정 실패/);
  }
  const s = await fakeServer(() => ({ status: 500, json: {} }));
  try {
    const failed = await review(null, BODY.plain, { env: providerEnv("anthropic", s.url) });
    assert.deepEqual([failed.status, failed.json.degraded, failed.json.fallback_reason], [0, true, "all-backends-failed"]);
  } finally { await s.close(); }
});
