// node --test plugins/jev/tests/tier-brief.test.mjs
// buildTierBrief(순수 함수)와 tier() 의 규칙: Jev 가 답하면 확신과 무관하게 Jev 등급, 답 실패는 standard.
import "./support/isolate.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const jev = await import(pathToFileURL(path.resolve(here, "..", "scripts", "jev.mjs")).href);

test("TIER_DEFAULT is standard", () => {
  assert.equal(jev.TIER_DEFAULT, "standard");
  assert.equal(jev.nextTier("nonsense"), "standard");
  assert.equal(jev.nextTier("light"), "light-high");
  assert.equal(jev.nextTier("light-high"), "standard");
  assert.equal(jev.nextTier("heavy"), "critical");
  assert.equal(jev.nextTier("critical"), "astra-medium");
});

test("validConfidence: 0~1 의 유한한 수만", () => {
  for (const ok of [0, 0.5, 1]) assert.equal(jev.validConfidence(ok), true, String(ok));
  for (const bad of [-0.01, 1.01, NaN, Infinity, -Infinity, "0.9", null, undefined, {}]) assert.equal(jev.validConfidence(bad), false, String(bad));
});

test("TIER_MAP.codex: 계열·effort 규칙표(고정 모델명 없음)", () => {
  assert.deepEqual(jev.TIERS, ["light", "standard", "heavy", "critical"]);   // Jev 의 선택지는 넷 그대로
  assert.deepEqual(jev.TIER_MAP.codex, {
    light: { family: "luna", effort: "medium" },
    "light-high": { family: "luna", effort: "high" },
    standard: { family: "astra", effort: "low" },
    heavy: { family: "astra", effort: "medium" },
    critical: { family: "astra", effort: "medium" },
    "sol-high": { family: "astra", effort: "high" },
    "sol-xhigh": { family: "astra", effort: "high" },
    "astra-medium": { family: "astra", effort: "medium" },
    "astra-high": { family: "astra", effort: "high" },
    "astra-xhigh": { family: "astra", effort: "xhigh" },
  });
});

test("TIER_MAP.claude: Opus 는 medium 이 기본이고 승급 뒤에만 오른다", () => {
  const opus = effort => ({ model: "opus", effort });
  assert.deepEqual(jev.TIER_MAP.claude, {
    light: { model: "haiku" },
    "light-high": { model: "haiku" },
    standard: { model: "sonnet", effort: "medium" },
    heavy: opus("medium"),
    critical: opus("medium"),
    "astra-medium": opus("medium"),
    "sol-high": opus("high"),
    "sol-xhigh": opus("high"),
    "astra-high": opus("high"),
    "astra-xhigh": opus("xhigh"),
  });
  const rank = { medium: 2, high: 3, xhigh: 4 };
  const ranks = jev.TIER_LADDER.map(t => rank[jev.TIER_MAP.claude[t].effort] ?? 0);
  assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b), "사다리를 오를 때 effort 가 내려가지 않는다");
});

test("승급 사다리: 10단계를 한 칸씩 올라가고 끝에서 멈춘다", () => {
  const order = ["light", "light-high", "standard", "heavy", "critical", "astra-medium", "sol-high", "sol-xhigh", "astra-high", "astra-xhigh"];
  assert.equal(order.length, 10);
  assert.deepEqual(jev.TIER_LADDER, order);
  assert.equal(jev.TIER_MAP.claude["light-high"].model, jev.TIER_MAP.claude.light.model);   // haiku
  for (let i = 0; i < order.length - 1; i++) assert.equal(jev.nextTier(order[i]), order[i + 1]);
  assert.equal(jev.nextTier("astra-xhigh"), "astra-xhigh");
  // 모든 단계에 Codex·Claude 연결이 있고, 같은 계열 내 effort 는 단조 비감소여야 한다.
  const effortRank = { low: 1, medium: 2, high: 3, xhigh: 4, max: 5 };
  let prev = null;
  for (const tier of order) {
    const c = jev.TIER_MAP.codex[tier];
    assert.ok(c?.family && c?.effort, tier);
    assert.ok(jev.TIER_MAP.claude[tier]?.model, tier);
    if (prev && prev.family === c.family) {
      assert.ok(effortRank[c.effort] >= effortRank[prev.effort], `${tier} (${c.effort}) < prev (${prev.effort})`);
    }
    prev = c;
  }
  assert.equal(jev.TIER_MAP.claude["astra-xhigh"].model, jev.TIER_MAP.claude.critical.model);
});

const gate = "python .dualtrack/allowed_paths.py base src/a.py src/b.py .dualtrack/x1/spec.md MODULE_MAP.md && python -m pytest tests/test_a.py";
const check = "python -m pytest tests/test_a.py tests/sub/test_b.py tests/test_a.py";

test("brief: title, change files without spec.md/MODULE_MAP.md, unique test names, spec size", () => {
  const spec = "# 명세\n내용".repeat(10);
  const b = jev.buildTierBrief({ id: "x1", title: "Fix\n  the   thing", gate, check }, spec);
  const lines = b.split("\n");
  assert.equal(lines.length, 5);
  assert.equal(lines[0], "task: Fix the thing");
  assert.equal(lines[1], "change files (2): src/a.py, src/b.py");
  assert.equal(lines[2], "acceptance tests (2): test_a.py, test_b.py");
  assert.equal(lines[3], "risk words in spec: none");
  assert.equal(lines[4], `spec size: ${spec.length} chars`);
});

test("brief: caps at 12 files and 8 tests, falls back to id when no title", () => {
  const files = Array.from({ length: 15 }, (_, i) => `f${i}.py`).join(" ");
  const tests = Array.from({ length: 10 }, (_, i) => `tests/t${i}.py`).join(" ");
  const b = jev.buildTierBrief({ id: "zz", gate: `python .dualtrack/allowed_paths.py base ${files}`, check: tests }, "");
  const lines = b.split("\n");
  assert.equal(lines[0], "task: zz");
  assert.match(lines[1], /^change files \(15\): f0\.py, .*f11\.py, \.\.\.$/);
  assert.ok(!lines[1].includes("f12.py"));
  assert.match(lines[2], /^acceptance tests \(10\): t0\.py, .*t7\.py, \.\.\.$/);
  assert.ok(!lines[2].includes("t8.py"));
});

test("brief: detects risk words from the spec (Korean and English), is much shorter than a long spec", () => {
  const spec = "크레딧 차감과 deploy 절차, 잠금(lock) 처리, OAuth token, 마이그레이션, 캐시\n" + "긴 설명 ".repeat(5000);
  const b = jev.buildTierBrief({ id: "r", title: "t", gate, check }, spec);
  assert.match(b, /risk words in spec: money\/credits, auth\/security, data migration, concurrency\/locks, deploy\/prod, perf\/cache/);
  assert.ok(b.length < spec.length / 50);
});

test("brief: empty ledger entry does not throw", () => {
  const b = jev.buildTierBrief();
  assert.match(b, /change files \(0\): /);
  assert.match(b, /acceptance tests \(0\): /);
});

test("tier(): no key → rejects (no silent standard fallback)", async () => {
  const saved = {};
  for (const k of ["TYPESAFE_API_KEY", "OPENAI_API_KEY"]) { saved[k] = process.env[k]; delete process.env[k]; }
  try {
    await assert.rejects(() => jev.tier("brief"), /난이도 판정 실패/);
  } finally { for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v; }
});
