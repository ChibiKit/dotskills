/** answer-check — 백엔드가 돌려준 답이 물은 질문에 맞는지 보는 순수 함수. 서버·모델의 응답은 모두 믿지 않는 입력이다. */
import { validConfidence } from "./llm-text.mjs";

/**
 * 답 값이 질문의 종류와 범위에 맞는가. choices 는 허용한 값들, levels 는 단계 수다. 모르는 종류는 맞지 않는 것으로 본다.
 * score 는 정수로 묶지 않는다: Decisions 의 score 는 단계 번호의 확률 가중 평균이라 단계 사이 값이 정상이다
 * (https://developers.openai.com/api/docs/guides/decisions, 2027-01-01 확인).
 */
export function validAnswerValue(type, value, { choices = [], levels = 0 } = {}) {
  if (type === "choice") return typeof value === "string" && choices.includes(value);
  if (type === "score") return Number.isFinite(value) && value >= 0 && value <= levels - 1;
  return type === "noul" && validConfidence(value);
}

/**
 * Jev 의 답 객체를 질문마다 검사해 맞는 것만 answers 에, 없거나 어긋난 질문의 이름은 missing 에 담는다.
 * noul 은 확률 자체가 답이라 confidence 가 없어도 되지만, 있으면 0~1 이어야 한다.
 */
export function checkJevAnswers(questions, raw) {
  const answers = {}, missing = [];
  for (const [name, q] of Object.entries(questions ?? {})) {
    const a = raw && typeof raw === "object" && Object.hasOwn(raw, name) ? raw[name] : null;
    const names = Array.isArray(q?.criteria) ? q.criteria.map(String) : Object.keys(q?.criteria ?? {});
    const confident = validConfidence(a?.confidence) || (q?.type === "noul" && a?.confidence === undefined);
    if (confident && validAnswerValue(q?.type, a?.[q?.type], { choices: names, levels: names.length })) answers[name] = a;
    else missing.push(name);
  }
  return { answers, missing };
}
