/** tier — 명세의 선언·변경 경로·모델 답 순서로 작업 등급을 정한다. */
import { confidenceSource, hasKey, noKeyMessage, redactKeys, validConfidence } from "./backend.mjs";
import { askDecisions } from "./decisions.mjs";
import { ask } from "./providers.mjs";
import { conservativeTier, criticalByPath, criticalEvidence, declaredTier, deterministicTier } from "./tier-rules.mjs";
import { TIER_DEFAULT, TIER_MIN_CONF, tierMinConfidence, TIERS } from "./tiers.mjs";

export { criticalByPath, declaredTier } from "./tier-rules.mjs";

/** 두 등급 가운데 높은 쪽. */
const maxTier = (a, b) => (TIERS.indexOf(a) >= TIERS.indexOf(b) ? a : b);

// Jev 는 주로 영어로 학습했다. 명세가 한국어여도 질문과 선택지는 영어로 쓴다.
export const TIER_CRITERIA = Object.freeze({
  light: "Small, local change to config, a memo, the environment, or an existing contract.",
  standard: "Ordinary feature or bug fix touching a few files, with clear requirements and existing patterns to follow.",
  heavy: "Complex work involving multiple modules or concurrency.",
  critical: "High-risk work involving money, security, or data migration.",
});

function tierProbabilities(probabilities) {
  if (probabilities == null || typeof probabilities !== "object") return null;
  const entries = Array.isArray(probabilities)
    ? probabilities.map(entry => [entry?.value, entry?.probability])
    : Object.entries(probabilities);
  return Object.fromEntries(entries.filter(([value, p]) => typeof value === "string" && validConfidence(p)));
}

/** 파일에 쓰지 않고 등급 판단 한 건의 기록 객체를 만든다. */
export function tierRecord(result, { inputChars = null } = {}) {
  const now = new Date();
  const offset = -now.getTimezoneOffset();
  const local = new Date(now.getTime() + offset * 60_000).toISOString().slice(0, 19);
  const pad = value => String(value).padStart(2, "0");
  const absoluteOffset = Math.abs(offset);
  return {
    at: `${local}${offset < 0 ? "-" : "+"}${pad(Math.floor(absoluteOffset / 60))}:${pad(absoluteOffset % 60)}`,
    tier: result.tier ?? null,
    source: result.source ?? null,
    jevTier: result.jevTier ?? null,
    reAskTier: result.reAskTier ?? null,
    confidence: result.confidence ?? null,
    firstConfidence: result.firstConfidence ?? null,
    probabilities: tierProbabilities(result.probabilities),
    limited: result.limited ?? null,
    reAsked: result.reAsked === true,
    reAskError: result.reAskError ?? null,
    size: result.size ?? null,
    inputChars,
  };
}

function tierAnswer(response) {
  // Decisions는 선택 질문의 답이 빠지거나 형식이 틀려도 유효한 등급 답을 함께 반환한다.
  const onlySizeMissing = response.missing?.length === 1 && response.missing[0] === "size"
    && !response.refused?.length;
  if (!response.ok && !onlySizeMissing) return { error: response.error || "등급 호출 실패",
    formatError: response.formatError === true || response.missing?.includes("tier") };
  const answer = response.answers?.tier;
  if (!answer || !TIERS.includes(answer.choice) || !validConfidence(answer.confidence)) {
    return { error: "답 형식이 맞지 않는다", formatError: true };
  }
  return { answer };
}

/**
 * 명세의 선언과 변경 경로를 확인한 뒤 필요한 경우 모델에 등급을 묻는다.
 * degrade 면 답할 백엔드가 없을 때 던지지 않고 규칙만으로 정한 강등 결과를 준다. 기본은 전처럼 던진다.
 */
export async function tier(spec, callOpts = {}) {
  const { files, extra, size, securityAudit, degrade = false, strict = false, ...requestOpts } = callOpts;
  const hasFiles = Array.isArray(files);
  const hasExtra = typeof extra === "string";
  const askSize = size === true;
  const optionMode = hasFiles || hasExtra || askSize;
  const defaults = { size: null, reAsked: false };
  if (securityAudit) return { ...defaults, tier: "security-audit", source: "security-audit" };
  const declared = declaredTier(spec);
  if (declared) return { ...defaults, tier: declared, source: "declared" };
  if (optionMode && criticalByPath(files)) return { ...defaults, tier: "critical", source: "path-rule" };
  if (!hasKey()) {
    if (degrade) return { ...defaults, ...deterministicTier(spec, { files, reason: "no-backend", error: noKeyMessage() }) };
    throw new Error("난이도 판정 실패(쓸 백엔드 없음): 난이도 조사 조건을 확인하거나 명세에 'tier: <light|standard|heavy|critical>' 를 직접 선언하십시오.");
  }

  const questions = {
    tier: {
      type: "choice",
      instructions: "How heavy is this software task for an AI coding agent to implement correctly on the first try?",
      criteria: TIER_CRITERIA,
    },
  };
  if (askSize) {
    questions.size = {
      type: "score",
      instructions: "How large is the implementation workload?",
      criteria: ["Minimal change", "Small change", "Moderate change", "Large change"],
    };
  }

  const first = await ask({ ...requestOpts, state: spec, questions }, { strict });
  if (first.degraded && degrade) {
    return { ...defaults, ...deterministicTier(spec, { files, reason: first.fallback_reason, error: first.error, attempts: first.attempts }) };
  }
  const { answer: original, error, formatError } = tierAnswer(first);
  const fb = first.fallback ? { fallback: first.fallback, notice: first.notice } : {};
  if (error) {
    throw new Error(`난이도 판정 실패(${error}): 조사를 다시 실행하거나 명세에 'tier: <등급>' 을 선언하십시오.`);
  }

  let selected = first;
  let answer = original;
  let reAsk = {};
  if (hasExtra && original.confidence < 0.5) {
    const reAskOpts = { ...requestOpts, state: `${spec}\n\n${extra}`, questions, retries: 0 };
    const second = first.backend === "decisions"
      ? await askDecisions(reAskOpts)
      : await ask(reAskOpts, { allowCreditFallback: false, strict });
    const { answer: candidate, error: reAskError } = tierAnswer(second);
    reAsk = { reAsked: true, firstConfidence: original.confidence };
    if (reAskError) {
      reAsk.reAskError = redactKeys(reAskError);
    } else {
      selected = second;
      answer = candidate;
      reAsk.reAskTier = candidate.choice;
    }
  }

  const useDefault = reAsk.reAsked && (reAsk.reAskError || answer.confidence < 0.5);
  if (useDefault) {
    throw new Error(`난이도 판정 확신 부족(confidence=${answer.confidence}): 명세를 보완해 다시 판정하거나 'tier: <등급>' 을 선언하십시오.`);
  }
  const score = askSize ? selected.answers?.size?.score : null;
  const threshold = tierMinConfidence();
  // 보정되지 않은 답은 critical 을 낮추는 두 규칙(limited·capped)을 쓰지 않고 위로만 고친다.
  const trust = confidenceSource(selected.backend), calibrated = trust === "calibrated";
  // 재질문의 답도 스스로 적은 신뢰도라, 아무리 확신해도 첫 답의 등급 아래로 내리지 못한다.
  const floor = calibrated ? answer.choice : maxTier(original.choice, answer.choice);
  const safe = calibrated ? null : conservativeTier(floor, { confidence: answer.confidence, threshold, evidence: criticalEvidence(spec, files) });
  const raised = safe?.raised ?? (floor !== answer.choice ? "first-answer" : null);
  const cleanupWarning = first.cleanupWarning ?? selected.cleanupWarning;
  const limited = calibrated && !useDefault && hasFiles && answer.choice === "critical";
  const criticalThreshold = optionMode ? TIER_MIN_CONF : threshold;
  const capped = calibrated && !useDefault && !hasFiles && answer.choice === "critical" && answer.confidence < criticalThreshold;
  const lowConfidence = answer.confidence < threshold;
  return {
    ...defaults, ...reAsk, ...fb,
    tier: safe ? safe.tier : useDefault ? TIER_DEFAULT : limited || capped ? "heavy" : answer.choice,
    source: calibrated ? "jev" : trust,
    backend: selected.backend,
    jevTier: original.choice,
    confidence: answer.confidence,
    confidence_source: trust,
    ...(raised ? { raised } : {}),
    ...(selected.cli ? { cli: selected.cli } : {}),
    ...(selected.cached ? { cached: true } : {}),
    ...(cleanupWarning ? { cleanupWarning } : {}),
    probabilities: tierProbabilities(answer.probabilities),
    size: Number.isInteger(score) && score >= 0 && score <= 3 ? score : null,
    usage: selected.usage,
    ms: selected.ms,
    ...(useDefault || lowConfidence ? { lowConfidence: true } : {}),
    ...(lowConfidence ? { warning: `confidence ${answer.confidence} < ${threshold}` } : {}),
    ...(limited ? { limited: "path-rule" } : {}),
    ...(capped ? { capped: "low-confidence" } : {}),
  };
}
