/** credit — Jev 크레딧 부족 판정과 알림 기록. 언제 Decisions 로 대체해도 되는지도 여기서 정한다. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { forcedBackend } from "./backend.mjs";

// ---- 크레딧 부족 알림 ---------------------------------------------------------
// 대체가 일어나면 사용자가 충전할 수 있게 알린다. 훅처럼 출력이 묻히는 호출자도 있으므로 상태 파일로도 남긴다.
// session-workflow 가 이 파일을 보고 매 프롬프트에 알림을 넣는다. Jev 가 정상으로 답하면 지운다.
export const CREDIT_NOTICE = "Jev 크레딧이 부족해 이번 판단은 OpenAI Decisions API 로 대신했습니다. Jev 크레딧을 충전해 주세요(https://console.typesafe.ai/keys).";

export function creditStateFile() {
  const home = process.env.DOTSKILLS_HOME || path.join(os.homedir(), ".dotskills");
  return path.join(home, "state", "jev-credit.json");
}

/** {since, lastAt, count, lastReason} 를 원자적으로 쓴다. 키·오류 본문은 넣지 않는다. 실패해도 던지지 않는다. */
export function recordCreditState(fallback) {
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

export function clearCreditState() {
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
