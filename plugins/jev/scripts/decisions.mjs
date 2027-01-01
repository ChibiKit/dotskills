/** decisions — OpenAI Decisions API 호출과, 그 질문·답을 Jev 모양으로 바꾸는 순수 함수. */
import { validAnswerValue } from "./answer-check.mjs";
import { DECISIONS_MAX_QUESTIONS, decisionsEndpoint, decisionsModel, mask, redactKeys, validConfidence } from "./backend.mjs";

// Decisions 는 429 와 5xx 를 재시도한다. 4xx 는 요청이 틀린 것이다.
const DECISIONS_RETRY_STATUS = new Set([429, 500, 502, 503, 504]);

// ---- OpenAI Decisions -------------------------------------------------------
// https://developers.openai.com/api/docs/guides/decisions
// https://developers.openai.com/api/reference/resources/decisions/methods/create
//   Jev noul   → predicate {probability}           (confidence 가 없다 → max(p, 1-p), confidence_source "derived")
//   Jev choice → choice {choices:[{value, description}]} → {choice, confidence, probabilities:[{value, probability}]}
//   Jev score  → score  {levels:[{label, description}]} (2–10) → {score, confidence, probabilities:[{value, label, probability}]}
//   refusal    → 그 질문은 API 오류로 본다. 답을 지어내지 않는다.

/** 사용법 오류. ask() 는 결과 객체로, CLI 는 exit 2 로 바꾼다. */
export class QuestionError extends Error {}

/**
 * Jev 질문 객체({키: {type, instructions, criteria}})를 Decisions questions 배열로 바꾼다.
 * 형식이 틀리면 QuestionError 를 던진다.
 */
export function toDecisionsQuestions(questions) {
  if (!questions || typeof questions !== "object" || Array.isArray(questions)) {
    throw new QuestionError("questions 는 {이름: {type, instructions, criteria}} 객체여야 한다");
  }
  const entries = Object.entries(questions);
  if (entries.length === 0) throw new QuestionError("질문이 하나도 없다");
  if (entries.length > DECISIONS_MAX_QUESTIONS) {
    throw new QuestionError(`질문이 ${entries.length}개다. Decisions 는 한 요청에 ${DECISIONS_MAX_QUESTIONS}개까지 받는다`);
  }
  return entries.map(([name, q]) => {
    if (!q || typeof q !== "object") throw new QuestionError(`질문 '${name}' 이 객체가 아니다`);
    const instructions = q.instructions;
    if (typeof instructions !== "string" || !instructions.trim()) throw new QuestionError(`질문 '${name}' 에 instructions 가 없다`);
    if (q.type === "noul") return { type: "predicate", name, instructions };
    if (q.type === "choice") {
      const c = q.criteria;
      const choices = Array.isArray(c)
        ? c.map(v => ({ value: String(v) }))
        : Object.entries(c || {}).map(([value, d]) => (d == null || d === "" ? { value } : { value, description: String(d) }));
      if (choices.length < 2) throw new QuestionError(`choice '${name}' 는 선택지가 둘 이상 필요하다`);
      if (choices.length > 255) throw new QuestionError(`choice '${name}' 의 선택지가 ${choices.length}개다 (최대 255)`);
      if (new Set(choices.map(x => x.value)).size !== choices.length) throw new QuestionError(`choice '${name}' 의 선택지가 겹친다`);
      return { type: "choice", name, instructions, choices };
    }
    if (q.type === "score") {
      const c = q.criteria;
      const levels = Array.isArray(c)
        ? c.map(l => (l && typeof l === "object")
          ? (l.description == null ? { label: String(l.label) } : { label: String(l.label), description: String(l.description) })
          : { label: String(l) })
        : Object.entries(c || {}).map(([label, d]) => (d == null || d === "" ? { label } : { label, description: String(d) }));
      if (levels.length < 2 || levels.length > 10) throw new QuestionError(`score '${name}' 의 단계는 2–10개여야 한다 (지금 ${levels.length}개)`);
      return { type: "score", name, instructions, levels };
    }
    throw new QuestionError(`질문 '${name}' 의 type 을 모른다: ${q.type} (noul | choice | score)`);
  });
}

/**
 * Decisions 답 하나를 Jev 답 모양으로 바꾼다. 서버 응답은 믿지 않는 입력이다: confidence·probability 가 0 이상 1 이하의 유한수가
 * 아니면 답 형식 오류로 보고 null 을 돌려준다(호출한 쪽이 missing 으로 처리해 ok:false 가 된다).
 * q 는 보낸 질문(toDecisionsQuestions 의 한 칸)이다. 주면 답의 종류·선택지·단계가 그 질문과 맞는지도 본다.
 */
export function normalizeDecisionAnswer(a, q) {
  if (!a || typeof a !== "object") return null;
  if (q) {
    if (a.type !== q.type) return null;
    const asked = { choices: q.choices?.map(c => c.value), levels: q.levels?.length };
    if (q.type !== "predicate" && !validAnswerValue(q.type, a[q.type], asked)) return null;
  }
  // probabilities 는 없거나(null·undefined) 배열이어야 한다. 객체·문자열·숫자면 답 형식 오류다(예외를 던지지 않는다).
  const probsOk = list => list == null || (Array.isArray(list) && list.every(p => p && validConfidence(p.probability)));
  if (a.type === "choice" || a.type === "score") {
    if (!validConfidence(a.confidence) || !probsOk(a.probabilities)) return null;
  }
  if (a.type === "predicate" && !validConfidence(a.probability)) return null;
  if (a.type === "choice") {
    return {
      choice: typeof a.choice === "string" ? a.choice : String(a.choice),
      confidence: a.confidence,
      probabilities: Object.fromEntries((a.probabilities || []).map(p => [String(p.value), p.probability])),
    };
  }
  if (a.type === "score") {
    // 단계 번호(0부터, 보낸 --level 순서)를 키로 둔다.
    return {
      score: a.score,
      confidence: a.confidence,
      probabilities: Object.fromEntries((a.probabilities || []).map(p => [String(p.value), p.probability])),
    };
  }
  if (a.type === "predicate") {
    const p = a.probability;
    // 1 - 0.07 = 0.9299999… 같은 부동소수 꼬리를 자른다.
    return { noul: p, confidence: Math.round(Math.max(p, 1 - p) * 1e9) / 1e9, confidence_source: "derived" };
  }
  return null;
}

/** Decisions usage 를 Jev 쪽 필드 이름으로 옮긴다. 원본은 raw 에 둔다. */
export function normalizeDecisionUsage(u) {
  if (!u || typeof u !== "object") return u;
  const d = u.input_tokens_details || {};
  return {
    input_tokens: u.input_tokens,
    output_tokens: u.output_tokens,
    cached_tokens: d.cached_tokens ?? 0,
    cache_write_tokens: d.cache_write_tokens ?? 0,
    total_tokens: u.total_tokens,
    raw: u,
  };
}

const redactKey = s => redactKeys(s);

function apiErrorMessage(status, text) {
  let msg = text;
  try {
    const j = JSON.parse(text);
    if (j?.error?.message) msg = j.error.message + (j.error.code ? ` (${j.error.code})` : "");
  } catch { /* 본문이 JSON 이 아니다 */ }
  return redactKey(`HTTP ${status}: ${String(msg).slice(0, 500)}`);
}

export async function askDecisions({ state, questions, timeoutMs = 30000, retries = 3 }) {
  const t0 = Date.now();
  const base = { backend: "decisions" };
  let qs;
  try { qs = toDecisionsQuestions(questions); }
  catch (e) { return { ok: false, ...base, error: e.message, ms: Date.now() - t0 }; }
  const model = decisionsModel();
  const body = JSON.stringify({ model, input: mask(state), questions: qs });
  const headers = { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": "application/json" };
  if (process.env.OPENAI_ORG_ID) headers["OpenAI-Organization"] = process.env.OPENAI_ORG_ID;
  if (process.env.OPENAI_PROJECT_ID) headers["OpenAI-Project"] = process.env.OPENAI_PROJECT_ID;
  const endpoint = decisionsEndpoint();

  for (let attempt = 0; ; attempt++) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    let res, text;
    try {
      res = await fetch(endpoint, { method: "POST", headers, body, signal: ac.signal });
      text = await res.text();
    } catch (e) {
      clearTimeout(timer);
      if (attempt < retries) { await new Promise(r => setTimeout(r, 500 * 2 ** attempt)); continue; }
      return { ok: false, ...base, error: e.name === "AbortError" ? `시간 초과 (${timeoutMs}ms)` : redactKey(e.message || e), ms: Date.now() - t0 };
    }
    clearTimeout(timer);
    if (!res.ok) {
      if (DECISIONS_RETRY_STATUS.has(res.status) && attempt < retries) {
        await new Promise(r => setTimeout(r, 500 * 2 ** attempt));
        continue;
      }
      return { ok: false, ...base, status: res.status, error: apiErrorMessage(res.status, text), ms: Date.now() - t0 };
    }
    let data;
    try { data = JSON.parse(text); }
    catch { return { ok: false, ...base, status: res.status, error: `응답이 JSON 이 아니다: ${redactKey(text.slice(0, 200))}`, formatError: true, ms: Date.now() - t0 }; }
    if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, ...base, status: res.status, error: "응답이 객체가 아니다(답 형식 오류)", formatError: true, ms: Date.now() - t0 };
    const list = Array.isArray(data?.answers) ? data.answers : [];
    const answers = {};
    const refused = [];
    const missing = [];
    qs.forEach((q, i) => {
      // 이름으로 맞춘다. 이름이 비어 오면 문서대로 같은 순서의 답을 쓴다.
      const a = list.find(x => x && x.name === q.name) ?? (list[i] && (list[i].name == null) ? list[i] : undefined);
      if (!a) { missing.push(q.name); return; }
      if (a.type === "refusal") { refused.push(q.name); return; }
      let n = null;
      try { n = normalizeDecisionAnswer(a, q); } catch { n = null; }   // 믿지 않는 응답: 어떤 모양이어도 호출이 예외로 끝나지 않게 한다
      if (!n) { missing.push(q.name); return; }
      answers[q.name] = n;
    });
    const out = { ...base, answers, usage: normalizeDecisionUsage(data.usage), model: data.model ?? model, ms: Date.now() - t0 };
    if (refused.length || missing.length) {
      const parts = [];
      if (refused.length) parts.push(`답을 거절했다(refusal): ${refused.join(", ")}`);
      if (missing.length) parts.push(`답이 없거나 형식을 모른다: ${missing.join(", ")}`);
      return { ok: false, ...out, status: res.status, refused, missing, ...(missing.length ? { formatError: true } : {}), error: `Decisions ${parts.join("; ")}` };
    }
    return { ok: true, ...out };
  }
}
