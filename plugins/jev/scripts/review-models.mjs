/** review-models — 검수 모델 표와 검수자를 부르는 법. */
import { resolveCachedModel } from "./model-resolver.mjs";

// ---- 검수 모델 ---------------------------------------------------------------
/**
 * 검수자는 Gemini Neon 계열(Antigravity CLI `agy`, 구독)의 최신 버전이다.
 * 고정 모델명 대신 계열과 effort 규칙만 두고, 실제 모델 slug 는 캐시(agy models 조회)에서 해석한다.
 */
export const REVIEW_TIERS = ["high", "xhigh"];
export const REVIEW_DEFAULT = "high";
export const REVIEW_MAP = {
  high: { family: "gemini-neon", effort: "high", use: "기본 검수" },
  xhigh: { family: "gemini-neon", effort: "xhigh", use: "안전 경계 과제의 승인 확인 판정" },
};

export function resolveReviewModel(tierKey) {
  const key = REVIEW_MAP[tierKey] ? tierKey : REVIEW_DEFAULT;
  if (key === "high" && process.env.JEV_REVIEW_HIGH_MODEL) return process.env.JEV_REVIEW_HIGH_MODEL;
  if (key === "xhigh" && process.env.JEV_REVIEW_XHIGH_MODEL) return process.env.JEV_REVIEW_XHIGH_MODEL;
  return resolveCachedModel("agy", key);
}
// 구독만 쓴다. 이 PC 사용자 환경에 두 키가 실제로 있어서 자식 프로세스에서 반드시 뺀다(API 키가 있으면 agy 가 키 요금을 쓸 수 있다).
export const REVIEW_CHILD_ENV_REMOVE = ["GEMINI_API_KEY", "GOOGLE_API_KEY"];

/**
 * 차단 대상 키 이름인가. Windows 환경 변수는 대소문자를 가리지 않으므로 `gemini_api_key`·`Google_Api_Key` 도 같은 키다 —
 * 어느 OS 에서든 대소문자를 가리지 않고 같게 처리한다(POSIX 에서 없는 이름을 더 지우는 것은 해가 없다).
 */
export function isBlockedEnvKey(name) {
  return REVIEW_CHILD_ENV_REMOVE.includes(String(name).toUpperCase());
}

/** agy 를 띄울 자식 환경: 부모 환경에서 API 키(대소문자 무시)를 뺀 사본. 원본은 바꾸지 않는다. */
export function reviewerEnv(env = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (!isBlockedEnvKey(k)) out[k] = v;
  return out;
}

/** 부르는 법. `-p` 는 프롬프트를 값으로 받으므로 args 뒤에 프롬프트를 마지막 인자로 붙인다. */
export function reviewerCommand(tierKey) {
  const m = REVIEW_MAP[tierKey];
  if (!m) throw new Error(`검수 등급을 모른다: ${tierKey} (${REVIEW_TIERS.join(" | ")})`);
  return { command: "agy", args: ["--model", resolveReviewModel(tierKey), "-p"], promptPosition: "last", childEnvRemove: [...REVIEW_CHILD_ENV_REMOVE] };
}
