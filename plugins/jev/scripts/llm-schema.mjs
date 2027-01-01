/** llm-schema — 일반 LLM 에 판단을 묻는 프롬프트·JSON 스키마와, 그 답을 Jev 모양으로 바꾸는 순수 함수. */
import { validAnswerValue } from "./answer-check.mjs";
import { toDecisionsQuestions } from "./decisions.mjs";
import { mask, validConfidence } from "./llm-text.mjs";

const object = properties => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
// minimum·maximum 은 Anthropic 이 400 으로 거부하므로 범위는 설명에 적고 받은 뒤 검사한다.
const confidence = { type: "number", description: "0 to 1" };

function answerSchema(q) {
  if (q.type === "choice") return object({ choice: { type: "string", enum: q.choices.map(c => c.value) }, confidence });
  if (q.type === "score") return object({ score: { type: "integer", description: `level number, 0 to ${q.levels.length - 1}` }, confidence });
  return object({ noul: { type: "number", description: "probability from 0 to 1 that the statement is true" }, confidence });
}

/** 질문 이름은 사용자가 정한 글자라 스키마 키로 쓰지 않고 q0·q1… 로 바꿔 보낸다. 질문이 틀리면 QuestionError 를 던진다. */
export function buildJudgeRequest(questions, state) {
  const list = toDecisionsQuestions(questions);
  const schema = object(Object.fromEntries(list.map((q, i) => [`q${i}`, answerSchema(q)])));
  const asked = list.map((q, i) => ({
    key: `q${i}`, type: q.type === "predicate" ? "noul" : q.type, instructions: q.instructions,
    ...(q.choices ? { choices: q.choices } : {}),
    ...(q.levels ? { levels: q.levels.map((l, level) => ({ level, ...l })) } : {}),
  }));
  return { list, schema, prompt: JSON.stringify({ questions: asked, state: mask(state), response_schema: schema }) };
}

/** 답을 {이름: {choice|score|noul, confidence, confidence_source}} 로 바꾼다. 하나라도 형식이 틀리면 answers 없이 missing 만 준다. */
export function normalizeJudgeAnswers(list, raw, source) {
  const answers = {}, missing = [];
  list.forEach((q, i) => {
    const a = raw && typeof raw === "object" ? raw[`q${i}`] : null;
    const key = q.type === "predicate" ? "noul" : q.type, v = a?.[key];
    // 일반 LLM 에는 단계 번호를 정수로 달라고 했으므로 사이 값은 형식 오류다.
    const valid = validConfidence(a?.confidence) && (key !== "score" || Number.isInteger(v)) && validAnswerValue(key, v, { choices: q.choices?.map(c => c.value), levels: q.levels?.length });
    if (valid) answers[q.name] = { [key]: v, confidence: a.confidence, confidence_source: source };
    else missing.push(q.name);
  });
  return missing.length ? { missing } : { answers };
}
