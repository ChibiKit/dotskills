/** llm-api — 3순위: 다른 공급자의 API 키로 최경량 모델을 한 번만 부른다. 재시도하지 않고, 실패하면 부른 쪽이 다음 단계로 넘긴다. */
import { liteModel } from "./lite-models.mjs";
import { JUDGE_SYSTEM, parseJudgeText, redactKeys } from "./llm-text.mjs";

const env = name => process.env[name]?.trim() || "";
const base = (name, fallback = "") => (env(name) || fallback).replace(/\/+$/, "");

// 요청 모양의 출처와 확인 날짜는 references/backends.md 에 있다.
const PROVIDERS = {
  anthropic: {
    key: "ANTHROPIC_API_KEY",
    url: () => `${base("ANTHROPIC_BASE_URL", "https://api.anthropic.com").replace(/\/v1$/, "")}/v1/messages`,
    headers: key => ({ "x-api-key": key, "anthropic-version": "2023-06-01" }),
    body: (model, prompt, schema) => ({ model, max_tokens: 8192, system: JUDGE_SYSTEM, messages: [{ role: "user", content: prompt }],
      output_config: { format: { type: "json_schema", schema } } }),
    // 거절(refusal)·잘림(max_tokens)·스키마 실패는 답이 아니다.
    text: j => (j.stop_reason === "end_turn" ? j.content?.filter(b => b?.type === "text").map(b => b.text).join("") : null),
  },
  gemini: {
    key: "GEMINI_API_KEY",
    url: () => `${base("GEMINI_BASE_URL", "https://generativelanguage.googleapis.com/v1beta")}/interactions`,
    headers: key => ({ "x-goog-api-key": key, "Api-Revision": "2026-05-20" }),
    body: (model, prompt, schema) => ({ model, input: `${JUDGE_SYSTEM}\n\n${prompt}`, store: false,
      response_format: { type: "text", mime_type: "application/json", schema } }),
    text: j => j.steps?.filter(s => s?.type === "model_output").flatMap(s => s.content ?? []).filter(c => c?.type === "text").map(c => c.text).join(""),
  },
  xai: {
    key: "XAI_API_KEY",
    url: () => `${base("XAI_BASE_URL", "https://api.grok.com/v1")}/responses`,
    headers: key => ({ Authorization: `Bearer ${key}` }),
    body: (model, prompt, schema) => ({ model, store: false, input: [{ role: "system", content: JUDGE_SYSTEM }, { role: "user", content: prompt }],
      text: { format: { type: "json_schema", name: "judgment", schema, strict: true } } }),
    text: j => j.output?.filter(o => o?.type === "message").flatMap(o => o.content ?? []).filter(c => c?.type === "output_text").map(c => c.text).join(""),
  },
  // OpenAI 호환 서버(사내 게이트웨이·로컬 서버 등). 주소와 모델은 추측하지 않는다.
  "openai-compatible": {
    key: "JEV_COMPAT_API_KEY",
    ready: () => Boolean(base("JEV_COMPAT_BASE_URL") && liteModel("openai-compatible")),
    url: () => `${base("JEV_COMPAT_BASE_URL")}/chat/completions`,
    headers: key => ({ Authorization: `Bearer ${key}` }),
    body: (model, prompt, schema) => ({ model, messages: [{ role: "system", content: JUDGE_SYSTEM }, { role: "user", content: prompt }],
      response_format: { type: "json_schema", json_schema: { name: "judgment", schema, strict: true } } }),
    text: j => j.choices?.[0]?.message?.content,
  },
};

export const llmReady = id => Boolean(env(PROVIDERS[id].key)) && (PROVIDERS[id].ready?.() ?? true);
export const llmKeyName = id => PROVIDERS[id].key;
export const llmTarget = id => ({ backend: id, model: liteModel(id), endpoint: PROVIDERS[id].url() });

/** @returns {Promise<{raw?: object, usage?: object, error?: string, status?: number}>} */
export async function callLlmApi(id, { prompt, schema, timeoutMs }) {
  const p = PROVIDERS[id], { model, endpoint } = llmTarget(id);
  try {
    // 키 헤더가 다른 호스트로 따라가지 않게 리다이렉트는 오류로 본다.
    const res = await fetch(endpoint, { method: "POST", redirect: "error", signal: AbortSignal.timeout(timeoutMs),
      headers: { "Content-Type": "application/json", ...p.headers(env(p.key)) }, body: JSON.stringify(p.body(model, prompt, schema)) });
    const text = await res.text();
    if (!res.ok) return { status: res.status, error: `HTTP ${res.status}: ${redactKeys(text.slice(0, 300))}` };
    const data = JSON.parse(text), raw = parseJudgeText(p.text(data));
    return raw ? { raw, usage: data.usage } : { error: "답이 JSON 이 아니거나 거절·잘림으로 끝났다" };
  } catch (e) {
    return { error: e?.name === "TimeoutError" ? `시간 초과 (${timeoutMs}ms)` : redactKeys(e?.message || e) };
  }
}
