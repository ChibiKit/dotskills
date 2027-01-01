/** backend — 다섯 단계 가운데 어느 판단 백엔드를 쓸지 환경변수와 설치된 CLI 로 정한다. */
import { availableClis, cliDisabled, pinnedCli } from "./cli-adapters.mjs";
import { llmKeyName, llmReady, llmTarget } from "./llm-api.mjs";
import { liteModel } from "./lite-models.mjs";

export { mask, redactKeys, validConfidence } from "./llm-text.mjs";

// ---- 백엔드 선택 -------------------------------------------------------------
// 환경변수는 부를 때마다 읽는다. 같은 프로세스에서 시험이 환경을 바꿔도 따라간다.
/** 보정된 신뢰도를 주는 1·2순위. */
export const CALIBRATED_BACKENDS = ["jev", "decisions"];
/** 그 백엔드의 신뢰도가 어디서 왔는지. "calibrated" 가 아니면 모델이 스스로 적은 값이라 안전 판정을 낮추는 근거로 쓰지 않는다. */
export const confidenceSource = b => (CALIBRATED_BACKENDS.includes(b) ? "calibrated" : LLM_BACKENDS.includes(b) ? "llm-self" : b === "cli" ? "cli-self" : "degraded");
/** 3순위. 앞의 것부터 쓴다. */
export const LLM_BACKENDS = ["anthropic", "gemini", "xai", "openai-compatible"];
/** JEV_BACKEND 로 강제할 수 있는 이름. cli 안에서 하나만 쓰려면 JEV_CLI 로 정한다. */
export const BACKENDS = [...CALIBRATED_BACKENDS, ...LLM_BACKENDS, "cli"];
export const DECISIONS_MODEL_FAMILY = "luna";
export const DECISIONS_MAX_QUESTIONS = 400;

export function forcedBackend() {
  const v = String(process.env.JEV_BACKEND || "").trim().toLowerCase();
  return v || null;
}

const READY = {
  jev: () => Boolean(process.env.TYPESAFE_API_KEY),
  decisions: () => Boolean(process.env.OPENAI_API_KEY),
  ...Object.fromEntries(LLM_BACKENDS.map(id => [id, () => llmReady(id)])),
  cli: () => availableClis().length > 0,
};

/** 쓸 백엔드. BACKENDS 의 하나이거나 null(쓸 수 있는 키도 CLI 도 없거나, 강제한 것이 없거나, JEV_BACKEND 값이 틀림). */
export function backend() {
  const f = forcedBackend();
  if (f) return BACKENDS.includes(f) && READY[f]() ? f : null;
  return BACKENDS.find(id => READY[id]()) ?? null;
}

export function hasKey() {
  return backend() !== null;
}

/** backend() 가 null 일 때의 이유. 키 값은 넣지 않는다. */
export function noKeyMessage() {
  const f = forcedBackend();
  if (f && !BACKENDS.includes(f)) return `JEV_BACKEND 값이 틀렸다: '${f}' (${BACKENDS.join(" | ")})`;
  if (f === "jev") return "JEV_BACKEND=jev 인데 TYPESAFE_API_KEY 가 없다";
  if (f === "decisions") return "JEV_BACKEND=decisions 인데 OPENAI_API_KEY 가 없다";
  const cli = cliDisabled() ? "JEV_NO_CLI_FALLBACK=1 이라 CLI 를 쓰지 않는다" : `쓸 수 있는 CLI(${pinnedCli() || "claude·codex·gemini·opencode·grok"})가 없다`;
  if (f === "cli") return `JEV_BACKEND=cli 인데 ${cli}`;
  if (f) return `JEV_BACKEND=${f} 인데 ${llmKeyName(f)} 등 필요한 환경변수가 없다`;
  return `키가 없다: TYPESAFE_API_KEY(Jev)·OPENAI_API_KEY(OpenAI Decisions)·${LLM_BACKENDS.map(llmKeyName).join("·")} 가 모두 없고, ${cli}`;
}

export const jevEndpoint = () => process.env.TYPESAFE_ENDPOINT || "https://api.typesafe.ai/v1/systemone";
export const jevModel = () => process.env.TYPESAFE_MODEL || "jev-latest";

export function decisionsEndpoint() {
  const base = process.env.DECISIONS_BASE_URL || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1";
  return base.replace(/\/+$/, "") + "/decisions";
}

/** 모델 캐시가 비어도 던지지 않는다: 문서에 적은 기본값으로 묻는다. */
export function decisionsModel() {
  return process.env.DECISIONS_MODEL || liteModel("decisions");
}

/** check 가 보여 줄 {backend, model, endpoint}. */
export function describe() {
  const b = backend();
  if (b === "decisions") return { backend: b, model: decisionsModel(), endpoint: decisionsEndpoint() };
  if (LLM_BACKENDS.includes(b)) return llmTarget(b);
  if (b === "cli") { const [{ name, model }] = availableClis(); return { backend: b, cli: name, model, endpoint: `cli:${name}` }; }
  return { backend: b, model: jevModel(), endpoint: jevEndpoint() };
}
