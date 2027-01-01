// node --test plugins/jev/tests/pure.test.mjs
// 분리한 모듈의 순수 함수를 프로세스를 띄우지 않고 바로 본다. 모듈 크기 상한과 공개 이름도 여기서 지킨다.
import "./support/isolate.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mask, validConfidence } from "../scripts/backend.mjs";
import { isCreditFailure } from "../scripts/credit.mjs";
import { normalizeDecisionAnswer, normalizeDecisionUsage, QuestionError, toDecisionsQuestions } from "../scripts/decisions.mjs";
import { effortMatches, isDispatchCommand, modelMatches, optionValues, parseShellModelArgs, shellWords } from "../scripts/dispatch-args.mjs";
import { inferHostFromPayload, normalizeHookPayload } from "../scripts/hook-host.mjs";
import { retryReasonLine, withRetryReason } from "../scripts/retry-prompt.mjs";
import { parseReviewRequest } from "../scripts/review-request.mjs";
import { rulesOn, safetyByPaths } from "../scripts/review-safety.mjs";
import { buildTierBrief, shellSegments } from "../scripts/tier-brief.mjs";
import { extractTaskId } from "../scripts/tier-records.mjs";
import { tierTargets } from "../scripts/tier-targets.mjs";
import { criticalByPath, declaredTier } from "../scripts/tier.mjs";
import { nextTier, TIER_DEFAULT, TIER_LADDER, TIER_MAP, tierMinConfidence, TIERS } from "../scripts/tiers.mjs";
import { listen } from "./support/listen.mjs";

const PLUGIN = fileURLToPath(new URL("../", import.meta.url));

/** 환경변수를 잠깐 바꿔 fn 을 돌린다. */
function withEnv(patch, fn) {
  const saved = Object.fromEntries(Object.keys(patch).map(k => [k, process.env[k]]));
  const apply = values => { for (const [k, v] of Object.entries(values)) if (v === undefined) delete process.env[k]; else process.env[k] = v; };
  apply(patch);
  try { return fn(); } finally { apply(saved); }
}

test("모든 jev 소스는 400줄 이하다", () => {
  const files = fs.readdirSync(PLUGIN, { recursive: true }).map(String).filter(f => f.endsWith(".mjs"));
  assert.ok(files.length > 20, `파일을 못 찾았다: ${files.length}`);
  const long = files.map(f => [f, fs.readFileSync(path.join(PLUGIN, f), "utf8").trimEnd().split("\n").length]).filter(([, n]) => n > 400);
  assert.deepEqual(long, []);
});

test("진입점의 공개 이름은 분리 전과 같다", async () => {
  const names = async f => Object.keys(await import(`../scripts/${f}.mjs`)).sort().join(" ");
  assert.equal(await names("jev"), "BACKENDS CREDIT_NOTICE DECISIONS_MAX_QUESTIONS DECISIONS_MODEL_FAMILY QuestionError REVIEW_CHILD_ENV_REMOVE REVIEW_DEFAULT REVIEW_MAP REVIEW_TIERS SAFETY_PATH_PATTERNS SAFETY_RULES SECURITY_AUDIT_MAP TIERS TIER_CRITERIA TIER_DEFAULT TIER_LADDER TIER_MAP TIER_MIN_CONF ask backend buildTierBrief creditFallbackEnabled creditStateFile criticalByPath decisionsEndpoint decisionsModel declaredTier describe extractCommitRange extractReviewSignals gitChangedFiles hasKey isALine isAstraModel isBlockedEnvKey isCreditFailure loadReviewConfig mask nextTier noKeyMessage normalizeDecisionAnswer normalizeDecisionUsage parseGateTokens parseReviewRequest resolveReviewModel retryReasonLine reviewTier reviewerCommand reviewerEnv safetyByPaths safetyByRules shellSegments tier tierRecord toDecisionsQuestions validConfidence validNoulAnswer withRetryReason");
  assert.equal(await names("providers"), "BACKENDS CREDIT_NOTICE DECISIONS_MAX_QUESTIONS DECISIONS_MODEL_FAMILY QuestionError ask askDecisions backend creditFallbackEnabled creditStateFile decisionsEndpoint decisionsModel describe forcedBackend hasKey isCreditFailure mask noKeyMessage normalizeDecisionAnswer normalizeDecisionUsage redactKeys toDecisionsQuestions validConfidence");
  assert.equal(await names("tier-guard"), "checkToolDispatch extractTaskId inferHostFromPayload loadGuardConfig normalizeHookPayload projectKey readInheritedClaudeModel readInheritedCodexDefaults readTierRecords saveTierRecord tierRecordFile");
});

test("등급: 선언은 코드 블록 밖의 첫 줄만, 경로는 낱말 단위로 본다", () => {
  assert.equal(declaredTier("\uFEFF제목\r\nTier: HEAVY\r\n"), "heavy");
  assert.equal(declaredTier("```\ntier: light\n```\ntier: critical"), "critical");
  assert.equal(declaredTier("~~~\ntier: light"), null);
  assert.equal(declaredTier("tier: astra-high"), null);
  assert.equal(declaredTier(null), null);
  assert.equal(criticalByPath(["src/billing/total.ts"]), true);
  assert.equal(criticalByPath(["src\\user-tokens.rs"]), true);
  assert.equal(criticalByPath(["src/tokenizer.ts", "docs/author.md", 3]), false);
  assert.equal(criticalByPath(undefined), false);
});

test("승급: 사다리를 한 칸씩 오르고 끝에서 멈추며, 모든 칸에 두 호스트의 배정이 있다", () => {
  let tier = TIER_LADDER[0];
  for (const next of TIER_LADDER.slice(1)) { tier = nextTier(tier); assert.equal(tier, next); }
  assert.equal(nextTier(tier), tier);
  assert.equal(nextTier("없는 등급"), TIER_DEFAULT);
  assert.ok(TIERS.every(t => TIER_LADDER.includes(t)));
  for (const host of ["codex", "claude"]) assert.deepEqual(TIER_LADDER.filter(t => !TIER_MAP[host][t]), [], host);
});

test("확신 임계값: 0~1 의 십진수만 받고 나머지는 기본값이다", () => {
  for (const [raw, expected] of [[undefined, 0.8], ["0.5", 0.5], [" .25 ", 0.25], ["1", 1], ["1.5", 0.8], ["-1", 0.8], ["1e-1", 0.8], ["", 0.8]]) {
    assert.equal(withEnv({ JEV_TIER_MIN_CONF: raw }, tierMinConfidence), expected, String(raw));
  }
  assert.deepEqual([0, 1, 0.5, -0.1, 1.1, NaN, Infinity, "0.5", null].map(validConfidence), [true, true, true, false, false, false, false, false, false]);
});

test("보안검수 배정: 낮은 effort 와 astra 밖의 모델을 거절하고, 일반 등급은 둘을 보지 않는다", () => {
  const clean = { JEV_SECURITY_AUDIT_CODEX_MODEL: undefined };
  withEnv(clean, () => {
    assert.match(tierTargets("security-audit", { effort: "low" }).error, /high 이상/);
    assert.equal(tierTargets("security-audit", { effort: "low" }).showUsage, true);
    const refused = tierTargets("security-audit", { codexModel: "gpt-6.2-sol" });
    assert.match(refused.error, /astra 계열/);
    assert.equal(refused.showUsage, false);
    assert.deepEqual(tierTargets("security-audit", { codexModel: " gpt-6.3-astra ", effort: "XHIGH" }).codex, { model: "gpt-6.3-astra", effort: "xhigh" });
  });
  withEnv({ JEV_SECURITY_AUDIT_CODEX_MODEL: "gpt-6-luna" }, () => {
    assert.match(tierTargets("security-audit").error, /gpt-6-luna/);
    assert.match(tierTargets("security-audit", { codexModel: "astra" }).codex.model, /^astra$/, "인자가 환경변수보다 먼저다");
  });
});

test("Decisions 질문: 세 종류를 바꾸고, 형식이 틀리면 QuestionError 다", () => {
  assert.deepEqual(toDecisionsQuestions({ a: { type: "noul", instructions: "?" }, b: { type: "choice", instructions: "?", criteria: { x: "설명", y: "" } }, c: { type: "score", instructions: "?", criteria: ["낮음", { label: "높음", description: "d" }] } }), [
    { type: "predicate", name: "a", instructions: "?" },
    { type: "choice", name: "b", instructions: "?", choices: [{ value: "x", description: "설명" }, { value: "y" }] },
    { type: "score", name: "c", instructions: "?", levels: [{ label: "낮음" }, { label: "높음", description: "d" }] },
  ]);
  const q = extra => ({ q: { type: "choice", instructions: "?", criteria: ["a", "b"], ...extra } });
  for (const bad of [null, [], {}, { q: 1 }, q({ instructions: " " }), q({ criteria: ["a"] }), q({ criteria: ["a", "a"] }), q({ type: "score", criteria: ["하나"] }), q({ type: "모름" })]) {
    assert.throws(() => toDecisionsQuestions(bad), QuestionError, JSON.stringify(bad));
  }
});

test("Decisions 답과 사용량: 유효한 확률만 받아 Jev 모양으로 바꾼다", () => {
  assert.deepEqual(normalizeDecisionAnswer({ type: "predicate", probability: 0.07 }), { noul: 0.07, confidence: 0.93, confidence_source: "derived" });
  assert.deepEqual(normalizeDecisionAnswer({ type: "score", score: 2, confidence: 0.6, probabilities: [{ value: 2, probability: 0.6 }] }), { score: 2, confidence: 0.6, probabilities: { 2: 0.6 } });
  for (const bad of [null, "x", { type: "refusal" }, { type: "predicate", probability: 2 }, { type: "choice", choice: "a", confidence: "0.9" }, { type: "choice", choice: "a", confidence: 0.9, probabilities: {} }]) assert.equal(normalizeDecisionAnswer(bad), null);
  assert.equal(normalizeDecisionUsage(undefined), undefined);
  assert.equal(normalizeDecisionUsage({ input_tokens: 3 }).cached_tokens, 0);
});

test("크레딧 판정: 402 는 언제나, 429 는 낱말이 있을 때만 크레딧 부족이다", () => {
  const body = message => JSON.stringify({ error: { message } });
  assert.deepEqual([[402, ""], [429, body("insufficient_quota")], [429, body("rate limit")], [401, body("billing")], [500, "credits"], [403, "payment required"]].map(a => isCreditFailure(...a)), [true, true, false, false, false, true]);
});

test("mask: 토큰·대입값·개인 키 블록을 가리고 평범한 글은 그대로 둔다", () => {
  const token = `ghp_${"a1".repeat(12)}`, secret = "hunter".repeat(2);
  const pem = edge => `-----${edge} ${["PRIVATE", "KEY"].join(" ")}-----`;
  const out = mask(`${token} password="${secret}" ${pem("BEGIN")}\nzz\n${pem("END")} 평범한 글`);
  assert.ok(!out.includes(token) && !out.includes(secret) && !out.includes("zz"), out);
  assert.ok(out.endsWith("평범한 글"));
});

test("작업 띄우기 명령: 옵션을 읽고 산정 모델·effort 와 견준다", () => {
  assert.deepEqual(["codex exec x", "orca orchestration worker-start", "dt start a1", "git status"].map(isDispatchCommand), [true, true, true, false]);
  assert.deepEqual(parseShellModelArgs('codex exec -m "gpt-6.3-astra" -c model_reasoning_effort=high'), { model: "gpt-6.3-astra", effort: "high", agent: null });
  const { words, closed } = shellWords(`a --spec "x --effort low" --effort=high 'b c'`);
  assert.deepEqual([words, closed], [["a", "--spec", "x --effort low", "--effort=high", "b c"], true]);
  assert.deepEqual(optionValues(words, "--effort"), ["high"], "지시문 속 글자는 옵션이 아니다");
  assert.equal(shellWords(`a "b`).closed, false);
  for (const [actual, expected, same] of [["opus[1m]", "claude-opus-5-6", true], ["claude-sonnet-5-6", "claude-opus-5-6", false], ["claude-fable-5-2", "opus", true], ["claude-opus-4-1", "claude-opus-5-6", false], [null, "opus", false], [null, null, true]]) {
    assert.equal(modelMatches(actual, expected), same, `${actual} / ${expected}`);
  }
  assert.deepEqual([["high", "high"], ["xhigh", "high"], ["xhigh", "high", "security-audit"], ["medium", "high", "security-audit"]].map(a => effortMatches(...a)), [true, false, true, false]);
});

test("훅 입력: 호스트마다 다른 꼴을 하나로 바꾸고, 모순된 입력은 호스트를 정하지 않는다", () => {
  assert.deepEqual(normalizeHookPayload({ toolCall: { name: "run_command", args: { CommandLine: "x" } }, cwd: "/w" }), { shape: "camel", tool: "run_command", input: { CommandLine: "x" }, cwd: "/w", inheritedModel: null });
  assert.equal(normalizeHookPayload([]), null);
  const snake = extra => ({ tool_name: "Bash", tool_input: {}, ...extra });
  assert.equal(inferHostFromPayload(snake(), { CLAUDECODE: "1" }), "claude");
  assert.equal(inferHostFromPayload(snake({ turn_id: "t" }), {}), "codex");
  assert.equal(inferHostFromPayload(snake({ turn_id: "t" }), { CLAUDECODE: "1" }), null);
  assert.equal(inferHostFromPayload(snake(), { GROK_HOOK_EVENT: "x" }), "grok");
  assert.equal(inferHostFromPayload({ tool: "bash", input: {} }, {}), "opencode");
  assert.equal(inferHostFromPayload(snake(), {}), null);
});

test("글에서 읽기: 과제 id·검수 요청·안전 규칙·등급 요약·재시도 사유", () => {
  assert.deepEqual(["--task a-1", "Task: b2 를", "[task: c3] x", "dt start d4", "없음", ""].map(extractTaskId), ["a-1", "b2", "c3", "d4", null, null]);
  assert.deepEqual(parseReviewRequest("TAB: x\n[검수 요청 1] part-2a — 정리\n본문"), { taskId: "part-2a", title: "[검수 요청 1] part-2a — 정리", body: "본문" });
  assert.deepEqual(rulesOn("삭제 없음, 복원하지 않는다"), []);
  assert.deepEqual(rulesOn("삭제 없이 복원한다"), ["apply-restore"]);
  assert.deepEqual(safetyByPaths(["src/vault/a.rs", "src/list.rs"]), { "path:vault": ["src/vault/a.rs"] });
  assert.deepEqual(shellSegments(`a "b c" && d; e | f`), [["a", "b c"], ["d"], ["e"], ["f"]]);
  assert.match(buildTierBrief({ title: "제목", gate: "allowed_paths.py base src/a.rs spec.md && node --test tests/a.test.mjs" }, "결제 로직"), /change files \(1\): src\/a\.rs\nacceptance tests \(1\): a\.test\.mjs\nrisk words in spec: money\/credits/);
  assert.equal(retryReasonLine("  시간\n초과 "), "재시도 사유: 시간 초과");
  assert.equal(withRetryReason("지시\n둘째 줄", "실패"), "재시도 사유: 실패\n지시\n둘째 줄");
  assert.throws(() => withRetryReason("지시", " \n"));
});

test("listen: 금지 포트를 여러 번 받아도 리스너가 쌓이지 않고, 원래 처리기를 돌려놓는다", async t => {
  const handler = (req, res) => res.end("시험 처리기");
  const server = http.createServer(handler), events = ["error", "listening", "close", "request"];
  const counts = () => events.map(name => server.listenerCount(name));
  const before = counts();
  let left = 15;
  t.mock.method(globalThis, "fetch", async () => {
    if (left-- > 0) throw new TypeError("fetch failed", { cause: new Error("bad port") });
  });
  try {
    assert.match(await listen(server), /^http:/);
    assert.equal(left, -1);
    assert.deepEqual(counts(), before);
    assert.deepEqual(server.listeners("request"), [handler]);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test("listen 은 점유된 포트에서 실패한 뒤 같은 서버로 다시 불러도 요청 처리기를 지킨다", async () => {
  const holder = http.createServer(), server = http.createServer((req, res) => res.end("real"));
  const url = await listen(holder), bind = server.listen.bind(server);
  server.listen = (port, host) => { server.listen = bind; return bind(Number(new URL(url).port), host); };   // 첫 시도만 점유된 포트
  try {
    await assert.rejects(listen(server), { code: "EADDRINUSE" });
    const retried = await listen(server);
    assert.notEqual(retried, url);
    assert.equal(await (await fetch(retried)).text(), "real");
  } finally {
    holder.close();
    server.close();
  }
});
