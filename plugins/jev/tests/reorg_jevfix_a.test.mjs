// node --test plugins/jev/tests/reorg_jevfix_a.test.mjs
// reorg-jevfix-a: 등급 판정(tier)의 되묻기·경로 규칙·크기 질문·기록 필드·SKILL.md 일치. 규칙은 spec.md 지킬 약속 표 한 곳에만 있다.
// 네트워크를 쓰지 않는다. 127.0.0.1 가짜 Decisions 서버만 쓰고 진짜 키는 지운다.
import "./support/isolate.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { listen } from "./support/listen.mjs";
import { FAKE_OPENAI } from "./support/fake-keys.mjs";

process.env.JEV_MODEL_AUTO_REFRESH = "0";   // 시험이 실제 공급자의 모델 목록을 조회하지 않게 한다
const here = path.dirname(fileURLToPath(import.meta.url));
const JEV = path.resolve(here, "..", "scripts", "jev.mjs");
const SKILL = path.resolve(here, "..");
const base = process.env.ACCEPT_TMP || os.tmpdir();
fs.mkdirSync(base, { recursive: true });
const tmp = fs.mkdtempSync(path.join(base, "jev-fixa-"));
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const KEY_VARS = ["TYPESAFE_API_KEY", "TYPESAFE_ENDPOINT", "TYPESAFE_MODEL", "OPENAI_API_KEY", "DECISIONS_BASE_URL", "OPENAI_BASE_URL",
  "DECISIONS_MODEL", "OPENAI_ORG_ID", "OPENAI_PROJECT_ID", "JEV_BACKEND", "JEV_CACHE", "JEV_TIER_MIN_CONF"];
for (const k of KEY_VARS) delete process.env[k];
process.env.DOTSKILLS_HOME = path.join(tmp, "ds-home");
fs.mkdirSync(process.env.DOTSKILLS_HOME, { recursive: true });
fs.writeFileSync(path.join(process.env.DOTSKILLS_HOME, "jev-model-cache.json"), JSON.stringify({
  updatedAt: "2026-12-06",
  agy: { high: "gemini-4-neon-high", xhigh: "gemini-4-neon-xhigh" },
  openai: { luna: "gpt-6-luna", sol: "gpt-6.2-sol", astra: "gpt-6.3-astra" },
}));
process.env.JEV_CACHE = "0";
const jev = await import(pathToFileURL(JEV).href);

/** answerFor(question, call) → 그 질문의 답 객체(type·name 제외). 질문 이름은 요청 본문의 questions[].name 에서 읽는다. */
async function fakeServer(answerFor, failFor) {
  const reqs = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", c => { raw += c; });
    req.on("end", () => {
      let body = null; try { body = JSON.parse(raw); } catch { /* 그대로 */ }
      reqs.push({ body, raw });
      const call = reqs.length;
      const code = failFor ? failFor(call) : 0;
      if (code) { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: { message: "fake failure" } })); return; }
      const answers = (body?.questions || []).map(q => { const a = answerFor(q, call); return a === null ? null : { type: q.type, name: q.name, ...a }; }).filter(Boolean);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ model: "gpt-6-luna", answers, usage: { input_tokens: 5, output_tokens: 0, total_tokens: 5 } }));
    });
  });
  const url = await listen(server);
  return { url, reqs, close: () => new Promise(r => { server.closeAllConnections(); server.close(r); }) };
}
function useServer(s) {
  process.env.OPENAI_API_KEY = FAKE_OPENAI;
  process.env.DECISIONS_BASE_URL = `${s.url}/v1/`;
}
function clearServer() { delete process.env.OPENAI_API_KEY; delete process.env.DECISIONS_BASE_URL; }
const choiceAns = (choice, confidence) => ({ choice, confidence, probabilities: [
  { value: "light", probability: choice === "light" ? confidence : 0.02 }, { value: "standard", probability: choice === "standard" ? confidence : 0.02 },
  { value: "heavy", probability: choice === "heavy" ? confidence : 0.02 }, { value: "critical", probability: choice === "critical" ? confidence : 0.02 }] });
const sizeAns = score => ({ score, confidence: 0.8, probabilities: [0, 1, 2, 3].map(i => ({ value: i, label: String(i), probability: i === score ? 0.8 : 0.0667 })) });
/** tier 질문엔 choiceAns, size 질문엔 sizeAns. */
const answerer = (choiceOf, confOf, size = 1) => (q, call) => q.name === "tier" ? choiceAns(choiceOf(call), confOf(call)) : sizeAns(size);
const tierCalls = s => s.reqs.filter(r => (r.body?.questions || []).some(q => q.name === "tier"));
async function withServer(handler, fn, failFor) {
  const s = await fakeServer(handler, failFor);
  useServer(s);
  try { await fn(s); } finally { clearServer(); await s.close(); }
}

test("low_confidence_reasks_once_then_rejects", async () => {
  await withServer(answerer(call => call === 1 ? "heavy" : "light", () => 0.3), async s => {
    await assert.rejects(() => jev.tier("task: change something", { extra: "EXTRA-ACCEPTANCE-MARKER" }), /확신 부족/);
    assert.equal(tierCalls(s).length, 2, "되묻기는 정확히 한 번");
    assert.ok(!tierCalls(s)[0].raw.includes("EXTRA-ACCEPTANCE-MARKER"), "첫 호출엔 extra 가 없다");
    assert.ok(tierCalls(s)[1].raw.includes("EXTRA-ACCEPTANCE-MARKER"), "두 번째 호출 입력에 extra 가 붙는다");
  });
  await withServer(answerer(() => "light", () => 0.9), async s => {
    const r = await jev.tier("task: x", { extra: "E" });
    assert.equal(tierCalls(s).length, 1, "확신이 0.5 이상이면 되묻지 않는다");
    assert.equal(r.tier, "light");
    assert.ok(!r.reAsked);
  });
});

test("reask_recovers_when_second_answer_is_confident", async () => {
  await withServer(answerer(call => call === 1 ? "heavy" : "light", call => call === 1 ? 0.3 : 0.9), async s => {
    const r = await jev.tier("task: x", { extra: "E" });
    assert.equal(tierCalls(s).length, 2);
    assert.equal(r.tier, "light");
    assert.equal(r.reAsked, true);
    assert.ok(!r.lowConfidence);
    assert.equal(r.confidence, 0.9);
    assert.equal(r.jevTier, "heavy", "jevTier 는 첫 답");
    assert.equal(r.reAskTier, "light");
    assert.equal(r.firstConfidence, 0.3);
  });
});

test("no_extra_means_no_reask", async () => {
  await withServer(answerer(() => "heavy", () => 0.3), async s => {
    const r = await jev.tier("task: x", { size: true });
    assert.equal(tierCalls(s).length, 1, "extra 가 없으면 되묻지 않는다");
    assert.equal(r.tier, "heavy", "extra 가 없으면 standard 하향도 없다(기존 규칙)");
    assert.equal(r.lowConfidence, true);
    assert.equal(r.reAsked, false);
    assert.equal(r.source, "jev");
    assert.equal(r.jevTier, "heavy");
  });
});

test("reask_failure_rejects_without_third_call", async () => {
  // 둘째 호출이 HTTP 오류
  await withServer(answerer(() => "heavy", () => 0.3), async s => {
    await assert.rejects(() => jev.tier("task: x", { extra: "E" }), /확신 부족/);
    assert.equal(s.reqs.length, 2, "세 번째 호출은 없다");
  }, call => call === 2 ? 400 : 0);
  // 둘째 답에 tier 답이 없다(형식 오류)
  await withServer((q, call) => q.name === "tier" && call === 2 ? null : q.name === "tier" ? choiceAns("heavy", 0.3) : sizeAns(1), async s => {
    await assert.rejects(() => jev.tier("task: x", { extra: "E" }), /확신 부족/);
    assert.equal(s.reqs.length, 2);
  });
  // 둘째 답이 critical@0.95 이고 위험 경로가 아니면 A2 가 똑같이 적용된다
  await withServer(answerer(call => call === 1 ? "heavy" : "critical", call => call === 1 ? 0.3 : 0.95), async () => {
    const r = await jev.tier("task: x", { extra: "E", files: ["docs/notes.md"] });
    assert.equal(r.tier, "heavy");
    assert.equal(r.limited, "path-rule");
    assert.equal(r.reAsked, true);
    assert.equal(r.jevTier, "heavy");
    assert.equal(r.reAskTier, "critical");
  });
});

test("confidence_exactly_half_does_not_reask", async () => {
  await withServer(answerer(() => "heavy", () => 0.5), async s => {
    const r = await jev.tier("task: x", { extra: "E" });
    assert.equal(tierCalls(s).length, 1, "0.5 정확히는 되묻지 않는다");
    assert.equal(r.tier, "heavy");
    assert.ok(!r.reAsked);
  });
});

test("critical_only_by_path_rule", async () => {
  const yesList = ["engine/src/auth/login.rs", "src/auth_middleware.rs", "db/001_migration.sql", "docs/live-deploy-and-secrets.md",
    "docs\\Billing\\x.md", "plugins/x/migration.sql", "src/payments/x.rs", "a/wallets.ts", "a/Credits.md", "x/tokens/y.js"];
  for (const p of yesList) assert.equal(jev.criticalByPath([p]), true, p);
  for (const p of ["docs/notes.md", "engine/src/authors.rs", "src/authority.rs", "src/tokenizer.rs", "src/credited.rs"]) assert.equal(jev.criticalByPath([p]), false, p);
  assert.equal(jev.criticalByPath(["docs/notes.md", "engine/src/auth/login.rs"]), true, "하나라도 위험하면 참");
  assert.equal(jev.criticalByPath([]), false);
  assert.equal(jev.criticalByPath(undefined), false);
  assert.equal(jev.criticalByPath("auth/x.rs"), false, "비배열은 거짓");
  await withServer(answerer(() => "critical", () => 0.95), async () => {
    const no = await jev.tier("task: x", { files: ["docs/notes.md"] });
    assert.equal(no.tier, "heavy", "경로 규칙이 거짓이면 critical 을 heavy 로 내린다");
    assert.equal(no.limited, "path-rule");
    assert.equal(no.jevTier, "critical");
    const yes = await jev.tier("task: x", { files: ["engine/src/auth/login.rs"] });
    assert.equal(yes.tier, "critical");
    assert.ok(!yes.limited);
  });
  // 경로 규칙은 강제 상향이다: Jev 가 light/standard 라도 위험 경로면 critical, Jev 를 부르지 않는다.
  await withServer(answerer(() => "light", () => 0.9), async s => {
    const r = await jev.tier("task: x", { files: ["engine/src/auth/login.rs"] });
    assert.equal(r.tier, "critical");
    assert.equal(r.source, "path-rule");
    assert.equal(s.reqs.length, 0);
  });
});

test("no_files_option_keeps_old_critical_behavior", async () => {
  await withServer(answerer(() => "critical", () => 0.95), async () => {
    const r = await jev.tier("task: x");
    assert.equal(r.tier, "critical", "files 옵션이 없으면 확신 0.8 이상의 critical 을 그대로 쓴다");
    assert.equal(r.source, "jev");
  });
  await withServer(answerer(() => "critical", () => 0.6), async () => {
    const r = await jev.tier("task: x");
    assert.equal(r.tier, "heavy", "확신이 0.8 미만이면 기존대로 heavy");
  });
});

test("declared_tier_skips_jev", async () => {
  await withServer(answerer(() => "light", () => 0.9), async s => {
    const r = await jev.tier("# 명세\ntier: critical\n본문", { files: ["docs/notes.md"] });
    assert.equal(r.tier, "critical", "선언은 경로 규칙보다 앞선다");
    assert.equal(r.source, "declared");
    assert.equal(s.reqs.length, 0, "선언이 있으면 Jev 를 부르지 않는다");
    const fenced = await jev.tier("```\ntier: heavy\n```\n본문");
    assert.notEqual(fenced.source, "declared", "코드 울타리 안의 줄은 선언이 아니다");
  });
});

test("declared_and_path_rule_work_without_key", async () => {
  const noOpt = await jev.tier("# 명세\ntier: critical\n본문");
  assert.equal(noOpt.source, "declared", "키가 없어도 사람이 적은 tier: 선언은 인정한다");
  const d = await jev.tier("# 명세\ntier: critical\n본문", { files: ["docs/notes.md"] });
  assert.equal(d.tier, "critical");
  assert.equal(d.source, "declared");
  const l = await jev.tier("tier: light\nx", { files: ["engine/src/auth/login.rs"] });
  assert.equal(l.source, "declared");
  assert.equal(l.tier, "light", "선언이 경로 규칙보다 앞선다");
  assert.equal(l.source, "declared");
  const p = await jev.tier("task: x", { files: ["engine/src/auth/login.rs"] });
  assert.equal(p.tier, "critical", "키가 없어도 위험 경로면 critical");
  assert.equal(p.source, "path-rule");
  await assert.rejects(() => jev.tier("task: x", { files: ["docs/notes.md"] }), /난이도 판정 실패/);
});

test("size_score_is_asked_with_tier", async () => {
  await withServer(answerer(() => "standard", () => 0.9, 2), async s => {
    const r = await jev.tier("task: x", { size: true });
    assert.equal(tierCalls(s).length, 1, "한 호출에 함께 묻는다");
    const qs = tierCalls(s)[0].body.questions;
    const size = qs.find(q => q.name === "size");
    assert.ok(size, "size 질문이 있다");
    assert.equal(size.type, "score");
    assert.equal(size.levels.length, 4, "단계 0~3");
    assert.equal(r.size, 2);
    assert.equal(r.tier, "standard", "크기는 등급을 바꾸지 않는다");
  });
});

test("size_not_asked_by_default", async () => {
  await withServer(answerer(() => "standard", () => 0.9, 2), async s => {
    const r = await jev.tier("task: x");
    assert.ok(!tierCalls(s)[0].body.questions.some(q => q.name === "size"), "size 옵션이 없으면 묻지 않는다");
    assert.equal(r.size, null);
  });
});

test("invalid_size_is_null_and_does_not_change_tier", async () => {
  for (const bad of ["x", 7, -1, 1.5, null]) {
    await withServer((q) => q.name === "tier" ? choiceAns("heavy", 0.9) : (bad === null ? null : { score: bad, confidence: 0.8, probabilities: [] }), async () => {
      const r = await jev.tier("task: x", { size: true });
      assert.equal(r.size, null, `size ${bad}`);
      assert.equal(r.tier, "heavy");
      assert.equal(r.source, "jev");
    });
  }
});

test("tier_choices_carry_user_definitions", async () => {
  const c = jev.TIER_CRITERIA;
  assert.deepEqual(Object.keys(c), ["light", "standard", "heavy", "critical"]);
  for (const w of ["config", "memo", "environment", "contract"]) assert.match(c.light, new RegExp(w, "i"), `light: ${w}`);
  assert.match(c.standard, /ordinary feature/i);
  assert.match(c.heavy, /multiple modules/i);
  assert.match(c.heavy, /concurren/i);
  assert.match(c.critical, /money/i);
  assert.match(c.critical, /security/i);
  assert.match(c.critical, /data migration/i);
  await withServer(answerer(() => "standard", () => 0.9), async s => {
    await jev.tier("task: x");
    const q = tierCalls(s)[0].body.questions.find(x => x.name === "tier");
    const got = Object.fromEntries(q.choices.map(x => [x.value, x.description]));
    assert.deepEqual(got, c, "선택지 설명이 TIER_CRITERIA 와 글자 그대로 같다");
  });
});

test("record_keeps_original_answer_and_local_time", async () => {
  await withServer(answerer(() => "critical", () => 0.95, 3), async () => {
    const r = await jev.tier("task: x", { files: ["docs/notes.md"], size: true });
    const rec = jev.tierRecord(r, { inputChars: 1234 });
    assert.match(rec.at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/);
    assert.ok(!rec.at.endsWith("Z"));
    assert.equal(rec.tier, "heavy");
    assert.equal(rec.jevTier, "critical", "원래 답을 잃지 않는다");
    assert.equal(rec.limited, "path-rule");
    assert.equal(rec.confidence, 0.95);
    assert.equal(rec.inputChars, 1234);
    assert.equal(rec.size, 3);
    assert.equal(rec.reAsked, false);
    assert.ok(rec.probabilities && typeof rec.probabilities === "object" && !Array.isArray(rec.probabilities), "확률 분포는 {값: 확률} 객체");
    assert.equal(rec.probabilities.critical, 0.95);
  });
  const empty = jev.tierRecord({ tier: "standard", source: "fallback" }, {});
  for (const k of ["jevTier", "reAskTier", "confidence", "firstConfidence", "probabilities", "limited", "reAskError", "size", "inputChars"]) assert.equal(empty[k], null, `${k} 는 null`);
  assert.equal(empty.reAsked, false);
  assert.equal(empty.tier, "standard");
  assert.equal(empty.source, "fallback");
});

test("record_after_reask_keeps_both_answers", async () => {
  await withServer(answerer(call => call === 1 ? "heavy" : "light", call => call === 1 ? 0.3 : 0.9), async () => {
    const rec = jev.tierRecord(await jev.tier("task: x", { extra: "E" }), { inputChars: 10 });
    assert.equal(rec.reAsked, true);
    assert.equal(rec.jevTier, "heavy");
    assert.equal(rec.reAskTier, "light");
    assert.equal(rec.firstConfidence, 0.3);
    assert.equal(rec.confidence, 0.9);
    assert.equal(rec.tier, "light");
    assert.equal(rec.limited, null);
    assert.equal(rec.probabilities.light, 0.9, "채택한 답의 확률 분포");
  });
  await withServer(answerer(() => "heavy", () => 0.3), async () => {
    await assert.rejects(() => jev.tier("task: x", { extra: "E" }), /확신 부족/);
  });
});

test("no_key_rejects_and_old_fields_unchanged", async () => {
  await assert.rejects(() => jev.tier("task: x"), /난이도 판정 실패/);
  await withServer(answerer(() => "heavy", () => 0.9), async () => {
    const r = await jev.tier("task: x");
    for (const k of ["tier", "source", "backend", "confidence", "jevTier"]) assert.ok(k in r, `${k} 가 있다`);
    assert.equal(r.tier, "heavy");
    assert.equal(r.source, "jev");
    assert.equal(r.jevTier, "heavy");
  });
  // 확신 0.5~0.8 은 되묻지 않고 표시만(기존 lowConfidence 의미 유지)
  await withServer(answerer(() => "standard", () => 0.6), async s => {
    const r = await jev.tier("task: x", { extra: "E" });
    assert.equal(tierCalls(s).length, 1);
    assert.equal(r.tier, "standard");
    assert.equal(r.lowConfidence, true);
    assert.ok(r.warning);
  });
  // 호출 실패(HTTP 오류)도 무음 fallback 없이 오류로 멈춘다
  await withServer(answerer(() => "heavy", () => 0.9), async () => {
    await assert.rejects(() => jev.tier("task: x"), /난이도 판정 실패/);
  }, () => 400);
});

test("legacy_mode_matches_old_behavior", async () => {
  // 옵션이 없는 호출은 기존 dsfix4·codex-pick 시험이 기대하는 결과와 같다.
  await withServer(answerer(() => "critical", () => 0.4), async s => {
    const r = await jev.tier("task: x");
    assert.equal(r.tier, "heavy");
    assert.equal(r.capped, "low-confidence");
    assert.equal(r.lowConfidence, true);
    assert.ok(r.warning);
    assert.equal(tierCalls(s).length, 1, "되묻지 않는다");
    assert.ok(!tierCalls(s)[0].body.questions.some(q => q.name === "size"));
  });
  for (const c of ["light", "heavy", "standard"]) {
    await withServer(answerer(() => c, () => 0.3), async s => {
      const r = await jev.tier("task: x");
      assert.equal(r.tier, c, `낮은 확신에도 ${c} 유지`);
      assert.equal(r.lowConfidence, true);
      assert.equal(r.source, "jev");
      assert.equal(tierCalls(s).length, 1);
      assert.ok(!("reAsked" in r) || r.reAsked === false || r.reAsked === undefined);
    });
  }
  process.env.JEV_TIER_MIN_CONF = "0";
  try {
    await withServer(answerer(() => "critical", () => 0), async () => {
      const r = await jev.tier("task: x");
      assert.equal(r.tier, "critical", "JEV_TIER_MIN_CONF=0 이면 critical@0 도 그대로");
      assert.ok(!r.capped);
    });
  } finally { delete process.env.JEV_TIER_MIN_CONF; }
});

test("skill_md_matches_code", () => {
  // 틀 머리말(description)은 동결이라 읽지 않는다. 본문은 색인과 references/ 에 나뉘어 있다.
  const index = fs.readFileSync(path.join(SKILL, "SKILL.md"), "utf8").replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
  const t = [index, ...["usage", "backends", "tiers", "review-model"].map((name) => fs.readFileSync(path.join(SKILL, "references", `${name}.md`), "utf8"))].join("\n");
  assert.match(t, /\(p\s*[−-]\s*1\/N\)\s*\/\s*\(1\s*[−-]\s*1\/N\)/, "confidence 정의");
  assert.match(t, /noul[^\n]*confidence[^\n]*(없|파생|derived)/, "noul 은 confidence 를 안 돌려준다");
  assert.match(t, /0\.5[^\n]*(되묻|한 번)|(되묻|한 번)[^\n]*0\.5/, "낮은 확신 0.5 되묻기");
  assert.doesNotMatch(t, /확신이 낮아도 선택한 등급을 쓰고/, "옛 서술 제거");
  assert.doesNotMatch(t, /낮은 확신[^\n]*고른 등급을 (그대로|쓴다)/, "옛 서술 제거");
  assert.doesNotMatch(t, /noul[^\n]*confidence[^\n]*(돌려준다|내려준다|답한다)/, "옛 noul 서술 제거");
});
