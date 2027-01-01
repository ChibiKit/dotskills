/** providers — 판단 질문의 입구 ask(). 백엔드 선택·크레딧·Decisions 는 옆 파일에 있고, 여기서 다시 내보낸다. */
import { checkJevAnswers } from "./answer-check.mjs";
import { backend, CALIBRATED_BACKENDS, confidenceSource, forcedBackend, jevEndpoint, jevModel, mask, noKeyMessage, redactKeys } from "./backend.mjs";
import { clearCreditState, CREDIT_NOTICE, creditFallbackEnabled, isCreditFailure, recordCreditState } from "./credit.mjs";
import { askDecisions } from "./decisions.mjs";
import { askLadder, degradedAnswer } from "./fallback.mjs";

export {
  backend, BACKENDS, DECISIONS_MAX_QUESTIONS, DECISIONS_MODEL_FAMILY, decisionsEndpoint, decisionsModel,
  describe, forcedBackend, hasKey, mask, noKeyMessage, redactKeys, validConfidence,
} from "./backend.mjs";
export { CREDIT_NOTICE, creditFallbackEnabled, creditStateFile, isCreditFailure } from "./credit.mjs";
export { askDecisions, normalizeDecisionAnswer, normalizeDecisionUsage, QuestionError, toDecisionsQuestions } from "./decisions.mjs";

// 문서 기준 429(한도)와 529(과부하)만 재시도 대상이다. 나머지는 요청이 틀린 것이다.
const RETRY_STATUS = new Set([429, 529]);

/**
 * 한 번 묻는다. 백엔드는 backend() 가 고른다. 던지지 않는다 — 호출하는 쪽이 판단 흐름을 끊지 않게
 * 결과 객체로 돌려준다. 결과 모양은 모든 백엔드가 같고, confidence_source 가 신뢰도의 출처를 알린다.
 * 1·2순위가 있으면 그 결과를 그대로 준다(실패도 가리지 않는다). 없을 때만 3 → 4 → 5순위로 내려간다.
 * strict 면 고른 백엔드 하나만 쓰고, 크레딧 대체도 강등 응답도 하지 않는다.
 * @returns {Promise<{ok:boolean, backend?:string, answers?:object, usage?:object, model?:string, ms:number, error?:string, status?:number}>}
 */
export async function ask(opts, { allowCreditFallback = true, strict = false } = {}) {
  const b = backend();
  if (!b) return strict || forcedBackend() ? { ok: false, backend: null, ms: 0, error: noKeyMessage() } : degradedAnswer(opts);
  if (!CALIBRATED_BACKENDS.includes(b)) {
    try { return await askLadder(opts, { strict }); }
    catch (e) { return { ok: false, backend: b, error: redactKeys(e?.message || e), ms: 0 }; }   // 질문 형식 오류
  }
  const r = await askCalibrated(b, opts, allowCreditFallback && !strict);
  return r.ok ? { ...r, confidence_source: confidenceSource(r.backend) } : r;
}

async function askCalibrated(b, opts, allowCreditFallback) {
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

async function askJev({ state, questions, model = jevModel(), timeoutMs = 30000, retries = 3, creditShortCircuit = false }) {
  const t0 = Date.now();
  const body = JSON.stringify({ state: mask(state), model, questions });
  // 주소와 키는 부를 때 한 번 읽어, 재시도하는 사이 환경이 바뀌어도 한 요청이 섞이지 않게 한다.
  const endpoint = jevEndpoint();
  const headers = { Authorization: `Bearer ${process.env.TYPESAFE_API_KEY}`, "Content-Type": "application/json" };

  for (let attempt = 0; ; attempt++) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers,
        body,
        signal: ac.signal,
      });
      const text = await res.text();
      if (res.ok) {
        const data = JSON.parse(text);
        if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, status: res.status, error: "응답이 객체가 아니다(답 형식 오류)", formatError: true, ms: Date.now() - t0 };
        const { answers, missing } = checkJevAnswers(questions, data.answers);
        const out = { answers, usage: data.usage, model: data.model, ms: Date.now() - t0 };
        if (missing.length) return { ok: false, status: res.status, ...out, missing, error: `Jev 답이 없거나 질문과 맞지 않는다(답 형식 오류): ${missing.join(", ")}`, formatError: true };
        return { ok: true, ...out };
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
