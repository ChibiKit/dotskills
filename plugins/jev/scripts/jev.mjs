#!/usr/bin/env node
/**
 * jev — TypeSafe 의 판단 전용 모델 Jev 를 부른다. Claude Code 와 Codex 가 같은 CLI 를 쓴다.
 *
 * Jev 는 글을 쓰지 않는다. state(문자열)와 타입이 정해진 질문을 받아 답과 confidence 를
 * 돌려준다. 그래서 파싱이 필요 없고, 코드가 답을 바로 분기에 쓸 수 있다.
 *
 *   node jev.mjs check                         어느 백엔드를 쓸지만 본다 (호출 안 함)
 *   node jev.mjs refresh-models                세 공급자의 최신 모델을 지금 조회해 캐시를 갱신한다 (check --refresh-models 도 같다)
 *   node jev.mjs noul   "지시" [--state-file f]
 *   node jev.mjs choice "지시" --option key="설명" --option ... [--state-file f]
 *   node jev.mjs score  "지시" --level "0단계" --level "1단계" ... [--state-file f]
 *   node jev.mjs ask    --questions q.json [--state-file f]
 *   node jev.mjs tier   --state-file spec.md    작업 등급과 호스트별 설정 (Codex effort / Claude 모델)
 *   node jev.mjs review-tier <요청 파일> [--task id] [--root 프로젝트] [--after-approve] [--no-jev]
 *                                               검수 모델(Gemini 4 Neon high/xhigh)과 승인 뒤 확인 판정 여부. JSON
 *
 * --state-file 이 없으면 state 를 stdin 에서 읽는다. 출력은 항상 JSON 한 덩어리다.
 * --timeout-ms <ms>, --retries <n>, --no-cache, --strict(대체·강등 없이 실패)를 줄 수 있다.
 * exit 0 = 답을 받았거나 강등 응답(ok:false, degraded:true), 1 = 호출 실패, 2 = 사용법 오류, 3 = --strict·JEV_BACKEND 인데 쓸 백엔드가 없음.
 *
 * 백엔드는 다섯 단계다(references/backends.md). 출력 모양은 같다(answers.<키>.{choice|score|noul, confidence}, ms, ok, backend, confidence_source).
 *   TYPESAFE_API_KEY 가 있으면  → Jev (TypeSafe)
 *   없고 OPENAI_API_KEY 가 있으면 → OpenAI Decisions API (POST /v1/decisions, gpt-6-luna)
 *   둘 다 없으면 다른 API 키의 최경량 모델 → 로그인된 CLI → 규칙과 강등 응답
 *   JEV_BACKEND 로 하나를 강제할 수 있다(쓸 수 없으면 오류).
 *   Jev 가 크레딧 부족(402, 또는 400·403·429 + 크레딧·quota·billing 낱말)으로 실패하고 OPENAI_API_KEY 가
 *   있으면 같은 요청을 Decisions 에 한 번 다시 보낸다. 출력에 fallback {from, reason, status, message} 이 붙는다.
 *   JEV_CREDIT_FALLBACK=0 또는 JEV_BACKEND=jev 면 대체하지 않는다.
 *
 * state 는 외부 서비스로 나간다. 보내기 전에 mask() 가 흔한 비밀 형식을 가린다.
 * 그래도 비밀이 든 파일을 통째로 state 에 넣지 마라. 가림은 안전망이지 필터가 아니다.
 */

import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { main } from "./cli.mjs";

export {
  ask, backend, BACKENDS, CREDIT_NOTICE, creditFallbackEnabled, creditStateFile,
  DECISIONS_MAX_QUESTIONS, DECISIONS_MODEL_FAMILY, decisionsEndpoint, decisionsModel,
  describe, hasKey, isCreditFailure, mask, noKeyMessage, normalizeDecisionAnswer,
  normalizeDecisionUsage, QuestionError, toDecisionsQuestions, validConfidence,
} from "./providers.mjs";
export { retryReasonLine, withRetryReason } from "./retry-prompt.mjs";
export * from "./review-tier.mjs";
export { buildTierBrief, parseGateTokens, shellSegments } from "./tier-brief.mjs";
export { criticalByPath, declaredTier, tier, TIER_CRITERIA, tierRecord } from "./tier.mjs";
export {
  isAstraModel, nextTier, SECURITY_AUDIT_MAP, TIER_DEFAULT, TIER_LADDER, TIER_MAP, TIER_MIN_CONF, TIERS,
} from "./tiers.mjs";

// import 될 때는 CLI 를 돌리지 않는다. track.mjs 가 ask() 만 가져다 쓴다.
function isMain() {
  try { return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1]); }
  catch { return false; }
}
if (isMain()) main();
