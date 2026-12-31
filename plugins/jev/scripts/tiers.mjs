/** tiers — 작업 등급, 승급 사다리와 호스트별 연결표. 사용자 설정 파일이 있으면 이 표를 덮어쓴다. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { validConfidence } from "./backend.mjs";

// ---- 작업 등급 -------------------------------------------------------------
/**
 * 작업의 무게를 네 등급으로 가른다. 등급은 호스트와 무관하다 — Codex 로 돌리든, 토큰이 떨어져
 * Claude 로 역전하든 같은 등급을 쓰고, 호스트별 연결표만 다르다.
 *
 * 기본값은 standard (2026-11-08 변경): Jev 가 답하지 못했을 때만 쓴다. 낮은 등급을 잘못 고르면 gate 가
 * 잡고 한 단계 올려 다시 돈다. 그 왕복 한 판이 오판의 비용이다. 예전 heavy 기본값 + 확신 임계값 덮어쓰기는
 * Jev 가 고른 등급 116건을 heavy 로 바꿔 실제 사용의 87% 가 heavy 였다.
 */
export const TIERS = ["light", "standard", "heavy", "critical"];

// 승급 사다리(사용자 2026-11-08, 10단계). Jev 가 고르는 첫 등급은 TIERS 넷 중 하나이고, 실패 뒤에는 한 단계씩 올라 끝에서 멈춘다.
// light-high 와 critical 이후 단계(astra-medium … astra-xhigh)는 승급으로만 닿는다 — Jev 의 선택지가 아니다.
export const TIER_LADDER = ["light", "light-high", "standard", "heavy", "critical",
  "astra-medium", "sol-high", "sol-xhigh", "astra-high", "astra-xhigh"];

export const TIER_MAP = {
  // Codex 등급표(사용자 2026-12-14 최종 조정: astra 일괄 전환 + 티어별 추론 강도 확정):
  //   light: luna medium / light-high: luna high
  //   standard: astra low / heavy: astra medium / critical: astra medium
  //   sol-high: astra high / sol-xhigh: astra high / astra-medium: astra medium / astra-high: astra high / astra-xhigh: astra xhigh
  codex: {
    light:          { family: "luna",  effort: "medium" },
    "light-high":   { family: "luna",  effort: "high" },
    standard:       { family: "astra", effort: "low" },
    heavy:          { family: "astra", effort: "medium" },
    critical:       { family: "astra", effort: "medium" },
    "sol-high":     { family: "astra", effort: "high" },
    "sol-xhigh":    { family: "astra", effort: "high" },
    "astra-medium": { family: "astra", effort: "medium" },
    "astra-high":   { family: "astra", effort: "high" },
    "astra-xhigh":  { family: "astra", effort: "xhigh" },
  },
  // Claude 는 구현 에이전트의 model 로 옮긴다 (Agent 도구의 model 값). "opus" 는 Opus 계열 별칭이다.
  // critical 도 opus 다 — 사용자 결정. Opus 는 medium 이 기본이고, 실패해서 승급한 뒤에만 high·xhigh 로 올린다.
  // haiku 에는 effort 를 정하지 않는다.
  claude: {
    light:          { model: "haiku" },
    "light-high":   { model: "haiku" },
    standard:       { model: "sonnet", effort: "medium" },
    heavy:          { model: "opus",   effort: "medium" },
    critical:       { model: "opus",   effort: "medium" },
    "astra-medium": { model: "opus",   effort: "medium" },
    "sol-high":     { model: "opus",   effort: "high" },
    "sol-xhigh":    { model: "opus",   effort: "high" },
    "astra-high":   { model: "opus",   effort: "high" },
    "astra-xhigh":  { model: "opus",   effort: "xhigh" },
  },
};

export const SECURITY_AUDIT_MAP = {
  codex: { family: "astra", effort: "high" },
  claude: { family: "top", effort: "high" },
  agy: { key: "xhigh", effort: "xhigh" },
  codexOverride: null,
};

export function isAstraModel(model) {
  return /(?:^|-)astra(?:$|-)/i.test(String(model || "").trim());
}

// 외부 설정 파일(JEV_MODELS_FILE 또는 ~/.dotskills/jev-models.json)이 있으면 등급표를 덮어쓴다. ttlHours 는 모델 캐시의 유효 시간이다.
export let modelTtlHours;
{
  const explicitCfg = process.env.JEV_MODELS_FILE;
  const cfgFile = explicitCfg || path.join(process.env.DOTSKILLS_HOME || path.join(os.homedir(), ".dotskills"), "jev-models.json");
  if (explicitCfg || fs.existsSync(cfgFile)) {
    try {
      const custom = JSON.parse(fs.readFileSync(cfgFile, "utf8"));
      if (custom?.codex) Object.assign(TIER_MAP.codex, custom.codex);
      if (custom?.claude) Object.assign(TIER_MAP.claude, custom.claude);
      modelTtlHours = custom?.ttlHours;
      const secCodex = custom?.securityAudit?.codex;
      if (secCodex) {
        const m = typeof secCodex === "string" ? secCodex : secCodex?.model;
        if (typeof m === "string" && m.trim()) SECURITY_AUDIT_MAP.codexOverride = m.trim();
      }
    } catch (e) {
      const msg = `[jev] 모델 설정 파일(${cfgFile})을 읽지 못했습니다: ${e?.message || e}`;
      process.stderr.write(msg + "\n");
      if (explicitCfg) throw new Error(msg);
    }
  }
}

// Jev 가 답하지 못했을 때(키 없음·호출 오류·답 형식)의 등급. 2026-11-08 측정: 425건 중 실제 사용 87% 가 heavy 였다 —
// 확신 임계값 덮어쓰기와 heavy 기본값이 겹친 결과라, 기본값을 standard 로 내렸다. 낮게 잘못 골라도 gate 가 잡고 승급한다.
export const TIER_DEFAULT = "standard";
// 낮은 확신의 기준 기본값. 환경 변수는 판정할 때마다 검증한다.
export const TIER_MIN_CONF = 0.8;

export function tierMinConfidence() {
  const raw = process.env.JEV_TIER_MIN_CONF;
  if (raw == null || !/^(\d+(\.\d*)?|\.\d+)$/.test(raw.trim())) return TIER_MIN_CONF;
  const value = Number(raw.trim());
  return validConfidence(value) ? value : TIER_MIN_CONF;
}

/** 한 단계 위 등급. 사다리 끝에서 멈추고, 모르는 등급이면 기본 등급이다. */
export function nextTier(t) {
  const i = TIER_LADDER.indexOf(t);
  return i === -1 ? TIER_DEFAULT : TIER_LADDER[Math.min(i + 1, TIER_LADDER.length - 1)];
}
