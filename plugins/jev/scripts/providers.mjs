import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveCachedModel } from "./model-resolver.mjs";

const ENDPOINT = process.env.TYPESAFE_ENDPOINT || "https://api.typesafe.ai/v1/systemone";
const MODEL = process.env.TYPESAFE_MODEL || "jev-latest";

// 문서 기준 429(한도)와 529(과부하)만 재시도 대상이다. 나머지는 요청이 틀린 것이다.
const RETRY_STATUS = new Set([429, 529]);

// ---- 백엔드 선택 -------------------------------------------------------------
// 환경변수는 부를 때마다 읽는다. 같은 프로세스에서 시험이 환경을 바꿔도 따라간다.
export const BACKENDS = ["jev", "decisions"];
export const DECISIONS_MODEL_FAMILY = "luna";
export const DECISIONS_MAX_QUESTIONS = 400;
// Decisions 는 429 와 5xx 를 재시도한다. 4xx 는 요청이 틀린 것이다.
const DECISIONS_RETRY_STATUS = new Set([429, 500, 502, 503, 504]);

function forcedBackend() {
  const v = String(process.env.JEV_BACKEND || "").trim().toLowerCase();
  return v || null;
}

/** 쓸 백엔드. "jev" | "decisions" | null(쓸 수 있는 키가 없거나 JEV_BACKEND 값이 틀림). */
export function backend() {
  const f = forcedBackend();
  if (f === "jev") return process.env.TYPESAFE_API_KEY ? "jev" : null;
  if (f === "decisions") return process.env.OPENAI_API_KEY ? "decisions" : null;
  if (f) return null;
  if (process.env.TYPESAFE_API_KEY) return "jev";
  if (process.env.OPENAI_API_KEY) return "decisions";
  return null;
}

export function hasKey() {
  return backend() !== null;
}

/** backend() 가 null 일 때의 이유. 키 값은 넣지 않는다. */
export function noKeyMessage() {
  const f = forcedBackend();
  if (f && !BACKENDS.includes(f)) return `JEV_BACKEND 값이 틀렸다: '${f}' (jev | decisions)`;
  if (f === "jev") return "JEV_BACKEND=jev 인데 TYPESAFE_API_KEY 가 없다";
  if (f === "decisions") return "JEV_BACKEND=decisions 인데 OPENAI_API_KEY 가 없다";
  return "키가 없다: TYPESAFE_API_KEY(Jev) 와 OPENAI_API_KEY(OpenAI Decisions) 둘 다 없다";
}

export function decisionsEndpoint() {
  const base = process.env.DECISIONS_BASE_URL || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1";
  return base.replace(/\/+$/, "") + "/decisions";
}

export function decisionsModel() {
  return process.env.DECISIONS_MODEL || resolveCachedModel("openai", DECISIONS_MODEL_FAMILY);
}

/** check 가 보여 줄 {backend, model, endpoint}. */
export function describe() {
  const b = backend();
  if (b === "decisions") return { backend: b, model: decisionsModel(), endpoint: decisionsEndpoint() };
  return { backend: b, model: MODEL, endpoint: ENDPOINT };
}

/** 흔한 비밀 형식을 가린다. 키=값 대입, 알려진 토큰 접두사, PEM 블록. */
export function mask(text) {
  return String(text)
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[가림:PRIVATE KEY]")
    .replace(/\b(sk|pk|rk|ghp|gho|ghs|xox[abps]|AKIA)[-_A-Za-z0-9]{12,}/g, "[가림:토큰]")
    .replace(/((?:api[_-]?key|secret|token|passw(?:or)?d|private[_-]?key|access[_-]?key)["']?\s*[:=]\s*)(["']?)[^\s"',;]{6,}\2/gi,
      "$1$2[가림]$2");
}

/**
 * 한 번 묻는다. 백엔드는 backend() 가 고른다. 던지지 않는다 — 호출하는 쪽이 판단 흐름을 끊지 않게
 * 결과 객체로 돌려준다. 결과 모양은 두 백엔드가 같다.
 * @returns {Promise<{ok:boolean, backend?:string, answers?:object, usage?:object, model?:string, ms:number, error?:string, status?:number}>}
 */
export async function ask(opts, { allowCreditFallback = true } = {}) {
  const b = backend();
  if (!b) return { ok: false, backend: null, ms: 0, error: noKeyMessage() };
  if (b === "decisions") return askDecisions(opts);

  // Jev 크레딧이 떨어졌고 OpenAI 키가 있으면 같은 요청을 Decisions 에 한 번만 다시 보낸다.
  // 다른 실패(네트워크·시간 초과·5xx·401·형식 오류)는 그대로 돌려준다 — 진짜 문제를 가리지 않는다.
  const t0 = Date.now();
  const canFallback = allowCreditFallback && creditFallbackEnabled();
  const { credit, ...r } = await askJev({ ...opts, creditShortCircuit: canFallback });
  if (!(credit && canFallback)) {
    if (r.ok) clearCreditState();   // Jev 가 정상으로 답했다 → 크레딧이 돌아왔다
    return { ...r, backend: "jev" };
  }
  const fallback = { from: "jev", reason: "jev-credits", status: r.status ?? null, message: r.error };
  recordCreditState(fallback);
  const d = await askDecisions(opts);
  const out = { ...d, backend: "decisions", fallback, notice: CREDIT_NOTICE, ms: Date.now() - t0 };
  if (!d.ok) out.error = `Jev 크레딧 부족(HTTP ${r.status}) → Decisions 로 대신 물었으나 실패: ${d.error}`;
  return out;
}

// ---- 크레딧 부족 알림 ---------------------------------------------------------
// 대체가 일어나면 사용자가 충전할 수 있게 알린다. 훅처럼 출력이 묻히는 호출자도 있으므로 상태 파일로도 남긴다.
// session-workflow 가 이 파일을 보고 매 프롬프트에 알림을 넣는다. Jev 가 정상으로 답하면 지운다.
export const CREDIT_NOTICE = "Jev 크레딧이 부족해 이번 판단은 OpenAI Decisions API 로 대신했습니다. Jev 크레딧을 충전해 주세요(https://console.typesafe.ai/keys).";

export function creditStateFile() {
  const home = process.env.DOTSKILLS_HOME || path.join(os.homedir(), ".dotskills");
  return path.join(home, "state", "jev-credit.json");
}

/** {since, lastAt, count, lastReason} 를 원자적으로 쓴다. 키·오류 본문은 넣지 않는다. 실패해도 던지지 않는다. */
function recordCreditState(fallback) {
  try {
    const file = creditStateFile();
    let prev = null;
    try { prev = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* 처음이다 */ }
    const now = new Date().toISOString();
    const next = {
      since: typeof prev?.since === "string" ? prev.since : now,
      lastAt: now,
      count: (Number.isInteger(prev?.count) ? prev.count : 0) + 1,
      lastReason: `${fallback.reason} (Jev HTTP ${fallback.status ?? "?"})`,
    };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n");
    fs.renameSync(tmp, file);
  } catch { /* 알림 기록 실패가 판단을 막지 않는다 */ }
}

function clearCreditState() {
  try { fs.rmSync(creditStateFile(), { force: true }); } catch { /* 없거나 못 지워도 판단은 그대로 */ }
}

/** 크레딧 부족 대체가 켜져 있고 쓸 수 있는가. JEV_BACKEND=jev 로 강제했거나 JEV_CREDIT_FALLBACK=0 이면 끈다. */
export function creditFallbackEnabled() {
  if (String(process.env.JEV_CREDIT_FALLBACK ?? "").trim() === "0") return false;
  if (forcedBackend() === "jev") return false;
  return Boolean(process.env.OPENAI_API_KEY);
}

// ---- 크레딧 부족 판정 ---------------------------------------------------------
// TypeSafe 의 크레딧 오류 본문 형식은 이 저장소에 기록된 것이 없다(2026-11-06 확인). 그래서 상태 코드와
// 오류 본문(code·type·message, 대소문자 무시)의 낱말로만 가른다. 402 는 그 자체로 결제 필요다.
// 429 는 한도 초과(rate limit)와 섞이므로 낱말이 있을 때만 크레딧으로 본다.
const CREDIT_STATUS_ALWAYS = new Set([402]);
const CREDIT_STATUS_WITH_WORDS = new Set([400, 403, 429]);
const CREDIT_PATTERNS = [
  /insufficient[\s_-]*(credits?|quota|balance|funds)/i,
  /\bcredits?\b/i,
  /\bbalance\b/i,
  /\bquota\b/i,
  /\bbilling\b/i,
  /payment[\s_-]*required/i,
];

/** 오류 본문에서 code·type·message 를 모은다. JSON 이 아니면 본문 그대로. */
function errorWords(bodyText) {
  const text = String(bodyText ?? "");
  try {
    const j = JSON.parse(text);
    const parts = [];
    const take = o => {
      if (!o || typeof o !== "object") { if (typeof o === "string") parts.push(o); return; }
      for (const k of ["code", "type", "message", "detail", "error"]) {
        if (typeof o[k] === "string") parts.push(o[k]);
      }
      if (o.error && typeof o.error === "object") take(o.error);
    };
    take(j);
    return parts.join(" ");
  } catch {
    return text;
  }
}

/** Jev 실패가 크레딧·잔액·한도(quota)·결제 문제인가. */
export function isCreditFailure(status, bodyText) {
  if (CREDIT_STATUS_ALWAYS.has(status)) return true;
  if (!CREDIT_STATUS_WITH_WORDS.has(status)) return false;
  const words = errorWords(bodyText);
  return CREDIT_PATTERNS.some(p => p.test(words));
}

function redactKeys(s) {
  let out = String(s);
  for (const k of [process.env.TYPESAFE_API_KEY, process.env.OPENAI_API_KEY]) if (k) out = out.split(k).join("[가림:키]");
  return mask(out);
}

async function askJev({ state, questions, model = MODEL, timeoutMs = 30000, retries = 3, creditShortCircuit = false }) {
  const t0 = Date.now();
  const body = JSON.stringify({ state: mask(state), model, questions });

  for (let attempt = 0; ; attempt++) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetch(ENDPOINT, {
        method: "POST",
        headers: { Authorization: `Bearer ${process.env.TYPESAFE_API_KEY}`, "Content-Type": "application/json" },
        body,
        signal: ac.signal,
      });
      const text = await res.text();
      if (res.ok) {
        const data = JSON.parse(text);
        if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, status: res.status, error: "응답이 객체가 아니다(답 형식 오류)", formatError: true, ms: Date.now() - t0 };
        return { ok: true, answers: data.answers, usage: data.usage, model: data.model, ms: Date.now() - t0 };
      }
      // 대체할 수 있을 때만 크레딧 실패를 재시도 없이 바로 넘긴다. 대체가 없으면 지금까지와 같다.
      if (creditShortCircuit && isCreditFailure(res.status, text)) {
        return { ok: false, status: res.status, error: redactKeys(text.slice(0, 500)), ms: Date.now() - t0, credit: true };
      }
      if (RETRY_STATUS.has(res.status) && attempt < retries) {
        await new Promise(r => setTimeout(r, 500 * 2 ** attempt));
        continue;
      }
      return { ok: false, status: res.status, error: text.slice(0, 500), ms: Date.now() - t0 };
    } catch (e) {
      if (attempt < retries && e.name !== "SyntaxError") {
        await new Promise(r => setTimeout(r, 500 * 2 ** attempt));
        continue;
      }
      return { ok: false, error: e.name === "AbortError" ? `시간 초과 (${timeoutMs}ms)` : String(e.message || e),
        ...(e.name === "SyntaxError" ? { formatError: true } : {}), ms: Date.now() - t0 };
    } finally {
      clearTimeout(timer);
    }
  }
}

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
 */
export function normalizeDecisionAnswer(a) {
  if (!a || typeof a !== "object") return null;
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

async function askDecisions({ state, questions, timeoutMs = 30000, retries = 3 }) {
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
      try { n = normalizeDecisionAnswer(a); } catch { n = null; }   // 믿지 않는 응답: 어떤 모양이어도 호출이 예외로 끝나지 않게 한다
      if (!n) { missing.push(q.name); return; }
      answers[q.name] = n;
    });
    const out = { ...base, answers, usage: normalizeDecisionUsage(data.usage), model: data.model ?? model, ms: Date.now() - t0 };
    if (refused.length || missing.length) {
      const parts = [];
      if (refused.length) parts.push(`답을 거절했다(refusal): ${refused.join(", ")}`);
      if (missing.length) parts.push(`답이 없거나 형식을 모른다: ${missing.join(", ")}`);
      return { ok: false, ...out, status: res.status, refused, missing, error: `Decisions ${parts.join("; ")}` };
    }
    return { ok: true, ...out };
  }
}

export function validConfidence(c) {
  return typeof c === "number" && Number.isFinite(c) && c >= 0 && c <= 1;
}

export { askDecisions, forcedBackend, redactKeys };
