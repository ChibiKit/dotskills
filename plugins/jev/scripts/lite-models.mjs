/** lite-models — 2순위(Decisions)·3순위(API)·4순위(CLI)가 쓸 최경량 모델을 정한다. 환경변수 → jev-models.json 의 lite → 모델 캐시 → 기본값 순서다. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readModelCache } from "./model-resolver.mjs";

// 기본값은 2027-01-01 공식 문서·CLI 로 확인했다(references/backends.md 의 표). openai-compatible 은 서버마다 달라 기본값이 없다.
// cache 는 모델 캐시(refresh-models)의 [공급자, 계열] 이고, cli-claude·cli-gemini 의 기본값은 CLI 가 최신 모델로 푸는 별칭이다.
const LITE = {
  decisions: { fallback: "gpt-6-luna", cache: ["openai", "luna"] },
  anthropic: { fallback: "claude-haiku-5-5", cache: ["claude", "haiku"] },
  gemini: { fallback: "gemini-3.5-flash-lite" },
  xai: { fallback: "grok-4.20-0309-non-reasoning" },
  "openai-compatible": {},
  "cli-claude": { fallback: "haiku", cache: ["claude", "haiku"] },
  "cli-codex": { fallback: "gpt-6-luna", cache: ["openai", "luna"] },
  "cli-gemini": { fallback: "flash-lite" },
  "cli-grok": { fallback: "grok-4.7" },
  "cli-opencode": {},
};

const text = v => (typeof v === "string" && v.trim() ? v.trim() : null);

function configured(id) {
  const file = process.env.JEV_MODELS_FILE || path.join(process.env.DOTSKILLS_HOME || path.join(os.homedir(), ".dotskills"), "jev-models.json");
  try { return text(JSON.parse(fs.readFileSync(file, "utf8"))?.lite?.[id]); } catch { return null; }   // 깨진 설정은 tiers.mjs 가 알린다
}

export const liteModelEnv = id => `JEV_LITE_MODEL_${id.toUpperCase().replace(/-/g, "_")}`;

/** 정할 수 없으면 null. */
export function liteModel(id) {
  const { fallback = null, cache } = LITE[id];
  return text(process.env[liteModelEnv(id)]) || configured(id) || (cache && text(readModelCache()?.[cache[0]]?.[cache[1]])) || fallback;
}
