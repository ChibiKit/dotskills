/** backend — 어느 판단 백엔드(Jev·OpenAI Decisions)를 쓸지 환경변수로 정하고, 밖으로 나가는 글에서 비밀을 가린다. */
import { resolveCachedModel } from "./model-resolver.mjs";

// ---- 백엔드 선택 -------------------------------------------------------------
// 환경변수는 부를 때마다 읽는다. 같은 프로세스에서 시험이 환경을 바꿔도 따라간다.
export const BACKENDS = ["jev", "decisions"];
export const DECISIONS_MODEL_FAMILY = "luna";
export const DECISIONS_MAX_QUESTIONS = 400;

export function forcedBackend() {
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

export const jevEndpoint = () => process.env.TYPESAFE_ENDPOINT || "https://api.typesafe.ai/v1/systemone";
export const jevModel = () => process.env.TYPESAFE_MODEL || "jev-latest";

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
  return { backend: b, model: jevModel(), endpoint: jevEndpoint() };
}

/** 흔한 비밀 형식을 가린다. 키=값 대입, 알려진 토큰 접두사, PEM 블록. */
export function mask(text) {
  return String(text)
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[가림:PRIVATE KEY]")
    .replace(/\b(sk|pk|rk|ghp|gho|ghs|xox[abps]|AKIA)[-_A-Za-z0-9]{12,}/g, "[가림:토큰]")
    .replace(/((?:api[_-]?key|secret|token|passw(?:or)?d|private[_-]?key|access[_-]?key)["']?\s*[:=]\s*)(["']?)[^\s"',;]{6,}\2/gi,
      "$1$2[가림]$2");
}

export function redactKeys(s) {
  let out = String(s);
  for (const k of [process.env.TYPESAFE_API_KEY, process.env.OPENAI_API_KEY]) if (k) out = out.split(k).join("[가림:키]");
  return mask(out);
}

export function validConfidence(c) {
  return typeof c === "number" && Number.isFinite(c) && c >= 0 && c <= 1;
}
