#!/usr/bin/env node
/**
 * jev — TypeSafe 의 판단 전용 모델 Jev 를 부른다. Claude Code 와 Codex 가 같은 CLI 를 쓴다.
 *
 * Jev 는 글을 쓰지 않는다. state(문자열)와 타입이 정해진 질문을 받아 답과 confidence 를
 * 돌려준다. 그래서 파싱이 필요 없고, 코드가 답을 바로 분기에 쓸 수 있다.
 *
 *   node jev.mjs check                         키가 있는지만 본다 (호출 안 함)
 *   node jev.mjs refresh-models                세 공급자의 최신 모델을 지금 조회해 캐시를 갱신한다 (check --refresh-models 도 같다)
 *   node jev.mjs noul   "지시" [--state-file f]
 *   node jev.mjs choice "지시" --option key="설명" --option ... [--state-file f]
 *   node jev.mjs score  "지시" --level "0단계" --level "1단계" ... [--state-file f]
 *   node jev.mjs ask    --questions q.json [--state-file f]
 *   node jev.mjs tier   --state-file spec.md    작업 등급과 호스트별 설정 (Codex effort / Claude 모델)
 *   node jev.mjs review-tier <요청 파일> [--task id] [--root 프로젝트] [--after-approve] [--no-jev]
 *                                               검수 모델(Gemini 4 Neon high/xhigh)과 승인 뒤 확인 판정 여부. 항상 exit 0, JSON
 *
 * --state-file 이 없으면 state 를 stdin 에서 읽는다. 출력은 항상 JSON 한 덩어리다.
 * 시험·진단용으로 --timeout-ms <ms>, --retries <n> 을 줄 수 있다.
 * exit 0 = 답을 받음, 1 = API 오류, 2 = 사용법 오류, 3 = 키 없음(TYPESAFE_API_KEY·OPENAI_API_KEY 둘 다 없음).
 *
 * 백엔드는 둘이다. 출력 모양은 같다(answers.<키>.{choice|score|noul, confidence, probabilities}, usage, ms, ok, backend).
 *   TYPESAFE_API_KEY 가 있으면  → Jev (TypeSafe)
 *   없고 OPENAI_API_KEY 가 있으면 → OpenAI Decisions API (POST /v1/decisions, gpt-6-luna)
 *   JEV_BACKEND=jev|decisions 로 하나를 강제할 수 있다(그 키가 없으면 오류).
 *   Jev 가 크레딧 부족(402, 또는 400·403·429 + 크레딧·quota·billing 낱말)으로 실패하고 OPENAI_API_KEY 가
 *   있으면 같은 요청을 Decisions 에 한 번 다시 보낸다. 출력에 fallback {from, reason, status, message} 이 붙는다.
 *   JEV_CREDIT_FALLBACK=0 또는 JEV_BACKEND=jev 면 대체하지 않는다.
 *
 * state 는 외부 서비스로 나간다. 보내기 전에 mask() 가 흔한 비밀 형식을 가린다.
 * 그래도 비밀이 든 파일을 통째로 state 에 넣지 마라. 가림은 안전망이지 필터가 아니다.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ask, askDecisions, backend, BACKENDS, DECISIONS_MODEL_FAMILY, describe, forcedBackend, hasKey, noKeyMessage,
  QuestionError, redactKeys, toDecisionsQuestions, validConfidence,
} from "./providers.mjs";
import { ensureFreshModelCache, readModelCache, refreshModelCache, resolveCachedModel, resolveClaudeModel } from "./model-resolver.mjs";
import { reviewTier } from "./review-tier.mjs";
import { extractTaskId, saveTierRecord } from "./tier-guard.mjs";

export {
  ask, backend, BACKENDS, CREDIT_NOTICE, creditFallbackEnabled, creditStateFile,
  DECISIONS_MAX_QUESTIONS, DECISIONS_MODEL_FAMILY, decisionsEndpoint, decisionsModel,
  describe, hasKey, isCreditFailure, mask, noKeyMessage, normalizeDecisionAnswer,
  normalizeDecisionUsage, QuestionError, toDecisionsQuestions, validConfidence,
} from "./providers.mjs";
export * from "./review-tier.mjs";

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
let modelTtlHours;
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

function tierMinConfidence() {
  const raw = process.env.JEV_TIER_MIN_CONF;
  if (raw == null || !/^(\d+(\.\d*)?|\.\d+)$/.test(raw.trim())) return TIER_MIN_CONF;
  const value = Number(raw.trim());
  return validConfidence(value) ? value : TIER_MIN_CONF;
}

export function declaredTier(spec) {
  if (typeof spec !== "string") return null;
  let fence = null;
  for (const line of spec.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && /^\s*$/.test(line.slice(marker[0].length))) fence = null;
      continue;
    }
    if (marker && (marker[1][0] !== "`" || !line.slice(marker[0].length).includes("`"))) { fence = marker[1]; continue; }
    const match = line.match(/^tier:[ \t]*(light|standard|heavy|critical|security-audit)[ \t]*$/i);
    if (match) return match[1].toLowerCase();
  }
  return null;
}

const BRIEF_RISK = [
  ["money/credits", /credit|크레딧|결제|과금|price|가격|refund|환불|wallet|billing/i],
  ["auth/security", /auth|oauth|token|secret|비밀|인증|login|로그인|보안|security/i],
  ["data migration", /migration|마이그레이션|schema|스키마/i],
  ["concurrency/locks", /mutex|lock|잠금|concurren|race|동시/i],
  ["deploy/prod", /deploy|배포|production|live/i],
  ["perf/cache", /cache|캐시|perf|성능|speed|속도/i],
];

/**
 * 셸 한 줄을 인자 단위로 읽는다(순수 함수): 작은·큰따옴표로 묶은 인자는 한 토큰(따옴표 없이), `&&`·`||`·`;`·`|` 는 명령을 가르는 연산자 토큰({op})이다.
 * 정규식으로 낱말을 긁으면 따옴표 경로·하이픈 시험 이름·같은 이름의 시험이 어긋난다(dsjev1h).
 */
export function shellSegments(text) {
  const segs = [[]];
  for (const m of String(text ?? "").matchAll(/"([^"]*)"|'([^']*)'|(&&|\|\||[;|\n])|([^\s"';|&]+|&)/g)) {
    if (m[3] !== undefined) { if (segs[segs.length - 1].length) segs.push([]); continue; }
    segs[segs.length - 1].push(m[1] ?? m[2] ?? m[4]);
  }
  return segs.filter(s => s.length);
}
const toolIs = (tok, re) => re.test(String(tok).replace(/\\/g, "/").split("/").pop());

/** 게이트(또는 check)에서 바꿀 파일(allowed-paths 도구의 인자)과 시험을 읽는다(순수 함수). */
export function parseGateTokens(gate, check) {
  const files = [], gateTests = [], checkTests = [];
  const testsOf = (segs, out, skipAllowed) => {
    for (const seg of segs) {
      const ai = seg.findIndex(tok => toolIs(tok, /^(?:[a-z]+-)?allowed[-_]paths(?:\.py|\.exe)?$/i));
      if (ai !== -1) { if (skipAllowed) { files.push(...seg.slice(ai + 2)); continue; } }
      // 시험 파일 경로(.py·.ts·.mjs·.rs)
      for (const tok of seg) for (const m of tok.replace(/\\/g, "/").matchAll(/tests\/[\w/.-]+\.(?:py|ts|mjs|rs)/g)) out.push(m[0]);
      // cargo test: 크레이트(-p/--package/--manifest-path)와 --test 대상을 쌍으로 센다. 대상이 없으면 크레이트 단위 한 건.
      const ci = seg.findIndex(tok => toolIs(tok, /^cargo(?:\.exe)?$/i));
      if (ci === -1) continue;
      const rest = seg.slice(ci + 1);
      const ti = rest.findIndex(x => !x.startsWith("+") && !x.startsWith("-"));
      if (ti === -1 || rest[ti] !== "test") continue;
      const args = rest.slice(ti + 1);
      const end = args.indexOf("--");
      const own = end === -1 ? args : args.slice(0, end);   // -- 뒤는 시험 하니스 인자(필터·--nocapture)다
      const pkgs = [], targets = [];
      let manifest = null;
      for (let i = 0; i < own.length; i++) {
        const x = own[i];
        const val = () => own[++i];
        let m;
        if (x === "-p" || x === "--package") { const v = val(); if (v) pkgs.push(v); }
        else if ((m = x.match(/^--package=(.+)$/)) || (m = x.match(/^-p(.+)$/))) pkgs.push(m[1]);
        else if (x === "--manifest-path") manifest = val();
        else if ((m = x.match(/^--manifest-path=(.+)$/))) manifest = m[1];
        else if (x === "--test") { const v = val(); if (v) targets.push(v); }
        else if ((m = x.match(/^--test=(.+)$/))) targets.push(m[1]);
      }
      const fromManifest = manifest ? ((String(manifest).replace(/\\/g, "/").match(/([\w.-]+)\/Cargo\.toml$/) || [])[1] || "workspace") : null;
      const crates = pkgs.length ? pkgs : [fromManifest || "workspace"];
      if (targets.length) for (const c of crates) for (const tg of targets) out.push(`${c}:${tg}`);
      else for (const c of crates) out.push(`cargo:${c}`);
    }
  };
  testsOf(shellSegments(gate), gateTests, true);
  if (check) testsOf(shellSegments(check), checkTests, false);
  return { files, tests: [...new Set(check ? checkTests : gateTests)] };
}

/**
 * 등급 판정용 짧은 영어 브리프(순수 함수). 명세 전문 대신 보낸다 — 입력 토큰 ~95% 감소, 긴 명세의 답 실패 방지.
 * 제목, 바꿀 파일(allowed_paths 에서 spec.md·MODULE_MAP.md 제외, 개수+최대 12), 수용 시험(check, 없으면 gate 의 시험 파일 개수+최대 8 이름),
 * 위험 단어(명세에서 감지), 명세 크기.
 * @param {{id?:string, title?:string, gate?:string, check?:string}} t  작업 장부 항목
 * @param {string} spec  명세 전문
 */
export function buildTierBrief(t = {}, spec = "") {
  // 바꿀 파일: 옛 Python 게이트(allowed_paths.py <기점> 경로…)와 Rust 게이트(<접두>-allowed-paths[.exe] <기점> 경로…) 모두 인자 단위로 읽는다(따옴표 경로 포함).
  // 시험: check 가 있으면 check, 없으면 gate 에서. 시험 파일 경로·cargo test 의 크레이트:--test 대상 쌍·--test 없는 cargo test 는 크레이트 단위 한 건.
  const parsed = parseGateTokens(String(t.gate || ""), String(t.check || ""));
  const files = parsed.files.filter(p => !/(^|[\\/])spec\.md$/.test(p) && !/(^|[\\/])MODULE_MAP\.md$/.test(p) && !/^\.dualtrack[\\/]/.test(p));
  const tests = parsed.tests;
  const risks = BRIEF_RISK.filter(([, re]) => re.test(spec)).map(([n]) => n);
  return [
    `task: ${String(t.title || t.id || "").replace(/\s+/g, " ").slice(0, 160)}`,
    `change files (${files.length}): ${files.slice(0, 12).join(", ")}${files.length > 12 ? ", ..." : ""}`,
    `acceptance tests (${tests.length}): ${tests.slice(0, 8).map(p => p.split("/").pop()).join(", ")}${tests.length > 8 ? ", ..." : ""}`,
    `risk words in spec: ${risks.join(", ") || "none"}`,
    `spec size: ${spec.length} chars`,
  ].join("\n");
}

// Jev 는 주로 영어로 학습했다. 명세가 한국어여도 질문과 선택지는 영어로 쓴다.
export const TIER_CRITERIA = Object.freeze({
  light: "Small, local change to config, a memo, the environment, or an existing contract.",
  standard: "Ordinary feature or bug fix touching a few files, with clear requirements and existing patterns to follow.",
  heavy: "Complex work involving multiple modules or concurrency.",
  critical: "High-risk work involving money, security, or data migration.",
});

const CRITICAL_PATH_WORDS = new Set([
  "billing", "billings", "payment", "payments", "wallet", "wallets", "credit", "credits",
  "auth", "oauth", "security", "secret", "secrets", "token", "tokens",
  "migration", "migrations", "deploy", "deployment", "deployments",
]);

export function criticalByPath(files) {
  return Array.isArray(files) && files.some(file => {
    if (typeof file !== "string") return false;
    const parts = file.toLowerCase().split(/[\\/]/);
    const last = parts.length - 1;
    parts[last] = parts[last].replace(/\.[^.]*$/, "");
    return parts.some(part => part.split(/[_\.\d-]+/).some(word => CRITICAL_PATH_WORDS.has(word)));
  });
}

function tierProbabilities(probabilities) {
  if (probabilities == null || typeof probabilities !== "object") return null;
  const entries = Array.isArray(probabilities)
    ? probabilities.map(entry => [entry?.value, entry?.probability])
    : Object.entries(probabilities);
  return Object.fromEntries(entries.filter(([value, p]) => typeof value === "string" && validConfidence(p)));
}

/** 파일에 쓰지 않고 등급 판단 한 건의 기록 객체를 만든다. */
export function tierRecord(result, { inputChars = null } = {}) {
  const now = new Date();
  const offset = -now.getTimezoneOffset();
  const local = new Date(now.getTime() + offset * 60_000).toISOString().slice(0, 19);
  const pad = value => String(value).padStart(2, "0");
  const absoluteOffset = Math.abs(offset);
  return {
    at: `${local}${offset < 0 ? "-" : "+"}${pad(Math.floor(absoluteOffset / 60))}:${pad(absoluteOffset % 60)}`,
    tier: result.tier ?? null,
    source: result.source ?? null,
    jevTier: result.jevTier ?? null,
    reAskTier: result.reAskTier ?? null,
    confidence: result.confidence ?? null,
    firstConfidence: result.firstConfidence ?? null,
    probabilities: tierProbabilities(result.probabilities),
    limited: result.limited ?? null,
    reAsked: result.reAsked === true,
    reAskError: result.reAskError ?? null,
    size: result.size ?? null,
    inputChars,
  };
}

/** confidence 로 쓸 수 있는 값인가: 숫자이고 유한하며 0 이상 1 이하. */
export function nextTier(t) {
  const i = TIER_LADDER.indexOf(t);
  return i === -1 ? TIER_DEFAULT : TIER_LADDER[Math.min(i + 1, TIER_LADDER.length - 1)];
}

function tierAnswer(response) {
  // Decisions는 선택 질문의 답이 빠지거나 형식이 틀려도 유효한 등급 답을 함께 반환한다.
  const onlySizeMissing = response.missing?.length === 1 && response.missing[0] === "size"
    && !response.refused?.length;
  if (!response.ok && !onlySizeMissing) return { error: response.error || "등급 호출 실패",
    formatError: response.formatError === true || response.missing?.includes("tier") };
  const answer = response.answers?.tier;
  if (!answer || !TIERS.includes(answer.choice) || !validConfidence(answer.confidence)) {
    return { error: "답 형식이 맞지 않는다", formatError: true };
  }
  return { answer };
}

/** 명세의 선언과 변경 경로를 확인한 뒤 필요한 경우 모델에 등급을 묻는다. */
export async function tier(spec, callOpts = {}) {
  const { files, extra, size, securityAudit, ...requestOpts } = callOpts;
  const hasFiles = Array.isArray(files);
  const hasExtra = typeof extra === "string";
  const askSize = size === true;
  const optionMode = hasFiles || hasExtra || askSize;
  const defaults = { size: null, reAsked: false };
  if (securityAudit) return { ...defaults, tier: "security-audit", source: "security-audit" };
  const declared = declaredTier(spec);
  if (declared) return { ...defaults, tier: declared, source: "declared" };
  if (optionMode && criticalByPath(files)) return { ...defaults, tier: "critical", source: "path-rule" };
  if (!hasKey()) {
    throw new Error("난이도 판정 실패(API 키 없음): 난이도 조사 조건을 확인하거나 명세에 'tier: <light|standard|heavy|critical>' 를 직접 선언하십시오.");
  }

  const questions = {
    tier: {
      type: "choice",
      instructions: "How heavy is this software task for an AI coding agent to implement correctly on the first try?",
      criteria: TIER_CRITERIA,
    },
  };
  if (askSize) {
    questions.size = {
      type: "score",
      instructions: "How large is the implementation workload?",
      criteria: ["Minimal change", "Small change", "Moderate change", "Large change"],
    };
  }

  const first = await ask({ ...requestOpts, state: spec, questions });
  const { answer: original, error, formatError } = tierAnswer(first);
  const fb = first.fallback ? { fallback: first.fallback, notice: first.notice } : {};
  if (error) {
    throw new Error(`난이도 판정 실패(${error}): 조사를 다시 실행하거나 명세에 'tier: <등급>' 을 선언하십시오.`);
  }

  let selected = first;
  let answer = original;
  let reAsk = {};
  if (hasExtra && original.confidence < 0.5) {
    const reAskOpts = { ...requestOpts, state: `${spec}\n\n${extra}`, questions, retries: 0 };
    const second = first.backend === "decisions"
      ? await askDecisions(reAskOpts)
      : await ask(reAskOpts, { allowCreditFallback: false });
    const { answer: candidate, error: reAskError } = tierAnswer(second);
    reAsk = { reAsked: true, firstConfidence: original.confidence };
    if (reAskError) {
      reAsk.reAskError = redactKeys(reAskError);
    } else {
      selected = second;
      answer = candidate;
      reAsk.reAskTier = candidate.choice;
    }
  }

  const useDefault = reAsk.reAsked && (reAsk.reAskError || answer.confidence < 0.5);
  if (useDefault) {
    throw new Error(`난이도 판정 확신 부족(confidence=${answer.confidence}): 명세를 보완해 다시 판정하거나 'tier: <등급>' 을 선언하십시오.`);
  }
  const score = askSize ? selected.answers?.size?.score : null;
  const threshold = tierMinConfidence();
  const limited = !useDefault && hasFiles && answer.choice === "critical";
  const criticalThreshold = optionMode ? TIER_MIN_CONF : threshold;
  const capped = !useDefault && !hasFiles && answer.choice === "critical" && answer.confidence < criticalThreshold;
  const lowConfidence = answer.confidence < threshold;
  return {
    ...defaults, ...reAsk, ...fb,
    tier: useDefault ? TIER_DEFAULT : limited || capped ? "heavy" : answer.choice,
    source: "jev",
    backend: selected.backend,
    jevTier: original.choice,
    confidence: answer.confidence,
    probabilities: tierProbabilities(answer.probabilities),
    size: Number.isInteger(score) && score >= 0 && score <= 3 ? score : null,
    usage: selected.usage,
    ms: selected.ms,
    ...(useDefault || lowConfidence ? { lowConfidence: true } : {}),
    ...(lowConfidence ? { warning: `confidence ${answer.confidence} < ${threshold}` } : {}),
    ...(limited ? { limited: "path-rule" } : {}),
    ...(capped ? { capped: "low-confidence" } : {}),
  };
}

/** 재시도 사유 줄(한 줄, 앞뒤 공백 정리, 200자까지). 사유가 비면 null. 엔진 사다리(engine/src/hook/ladder.rs)가 읽는 꼴 그대로다. */
export function retryReasonLine(reason) {
  const text = String(reason ?? "").replace(/[\r\n\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
  return text ? `재시도 사유: ${text}` : null;
}

/** 지시문 맨 앞에 재시도 사유 줄을 붙인다. 나머지 지시는 글자 하나 바꾸지 않는다(엔진은 첫 줄과 그 줄바꿈만 빼고 지시 해시를 구한다). */
export function withRetryReason(prompt, reason) {
  const line = retryReasonLine(reason);
  if (!line) throw new Error("재시도 사유가 비어 있다");
  return `${line}\n${prompt}`;
}

// ---- CLI -------------------------------------------------------------------

function flagAll(args, name) {
  const out = [];
  for (let i = 0; i < args.length; i++) if (args[i] === "--" + name && i + 1 < args.length) out.push(args[++i]);
  return out;
}

function readState(args) {
  const f = flagAll(args, "state-file")[0];
  if (f) return fs.readFileSync(f, "utf8");
  const s = flagAll(args, "state")[0];
  if (s !== undefined) return s;
  if (process.stdin.isTTY) return "";
  return fs.readFileSync(0, "utf8");
}

function usage(msg) {
  if (msg) console.error(msg);
  console.error("명령: check [--refresh-models] | refresh-models | tier | review-tier <요청 파일> [--task id] [--root 폴더] [--after-approve] [--no-jev] [--no-cache] [--no-plan] | retry-prompt --reason \"사유\" | noul \"지시\" | choice \"지시\" --option k=설명 ... | score \"지시\" --level ... | ask --questions q.json");
  console.error("state: --state-file <경로> | --state \"문자열\" | stdin    선택: --timeout-ms <ms> --retries <n>");
  console.error("백엔드: TYPESAFE_API_KEY → Jev, 없으면 OPENAI_API_KEY → OpenAI Decisions. JEV_BACKEND=jev|decisions 로 강제");
  process.exit(2);
}

/** refresh-models 와 check --refresh-models 가 함께 쓰는 강제 갱신. 실패하면 이유를 적고 exit 1. */
async function forceRefreshModels() {
  try { return (await refreshModelCache()).cache; } catch (e) {
    console.error(e?.message || String(e));
    process.exit(1);
  }
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];
  if (!cmd) usage();

  const forced = forcedBackend();
  if (forced && !BACKENDS.includes(forced)) {
    console.log(JSON.stringify({ ok: false, backend: null, error: noKeyMessage() }));
    process.exit(2);
  }

  if (cmd === "check") {
    const models = args.includes("--refresh-models") ? await forceRefreshModels() : null;
    const d = describe();
    const out = { key: hasKey(), backend: d.backend, model: d.model, endpoint: d.endpoint };
    if (!d.backend) out.error = noKeyMessage();
    if (models) out.models = models;
    console.log(JSON.stringify(out));
    process.exit(hasKey() ? 0 : 3);
  }

  const callOpts = {};
  const tm = flagAll(args, "timeout-ms")[0];
  if (tm !== undefined) {
    // 상한 2147483647 은 setTimeout 이 받는 최댓값이다. 그 위는 Node 가 1ms 로 바꿔 버려 즉시 시간 초과가 된다.
    if (!/^\d+$/.test(tm) || Number(tm) <= 0 || Number(tm) > 2147483647) usage("--timeout-ms 는 1 이상 2147483647 이하의 정수여야 한다.");
    callOpts.timeoutMs = Number(tm);
  }
  const rt = flagAll(args, "retries")[0];
  if (rt !== undefined) {
    // 재시도는 지수 백오프(500ms·1s·2s…)라 큰 값은 사실상 멈춘 것과 같다. 10 번까지만 받는다.
    if (!/^\d+$/.test(rt) || Number(rt) > 10) usage("--retries 는 0 이상 10 이하의 정수여야 한다.");
    callOpts.retries = Number(rt);
  }

  if (cmd === "tier") {
    const state = readState(args);
    const securityAudit = args.includes("--security-audit");
    const codexModelFlag = flagAll(args, "codex-model")[0] || flagAll(args, "security-codex-model")[0];
    if (!state.trim() && !securityAudit) usage("state(명세)가 비었다.");
    // 판정과 나란히 갱신한다 — 호출한 훅의 제한 시간을 갱신이 따로 쓰지 않는다. 판정(Decisions)이 쓸 모델조차 없을 때만 먼저 기다린다.
    const refreshing = ensureFreshModelCache({ ttlHours: modelTtlHours });
    if (!readModelCache()?.openai) await refreshing;
    let r;
    try {
      r = await tier(state, { ...callOpts, securityAudit });
    } catch (e) {
      console.error(e?.message || String(e));
      process.exit(1);
    }
    if (codexModelFlag && r.tier !== "security-audit") {
      usage("--codex-model / --security-codex-model 은 --security-audit (또는 tier: security-audit) 에서만 사용할 수 있습니다.");
    }
    if (r.notice) console.error(r.notice);
    await refreshing;
    const rawCodex = r.tier === "security-audit" ? SECURITY_AUDIT_MAP.codex : TIER_MAP.codex[r.tier];
    const effortFlag = flagAll(args, "effort")[0] || process.env.JEV_SECURITY_AUDIT_EFFORT;
    let secEffort = null;
    if (r.tier === "security-audit" && effortFlag && String(effortFlag).trim()) {
      const normalized = String(effortFlag).trim().toLowerCase();
      if (!["high", "xhigh", "max"].includes(normalized)) {
        usage(`보안검수(--security-audit) --effort는 high 이상(high|xhigh|max)만 허용됩니다: '${effortFlag}'`);
      }
      secEffort = normalized;
    }
    let codex;
    if (r.tier === "security-audit") {
      const codexEffort = secEffort || rawCodex.effort;
      const envOverride = process.env.JEV_SECURITY_AUDIT_CODEX_MODEL?.trim();
      const override = (codexModelFlag && codexModelFlag.trim()) || envOverride || SECURITY_AUDIT_MAP.codexOverride;
      if (override) {
        if (!isAstraModel(override)) {
          console.error(`[jev] 보안검수(--security-audit) Codex 대체 모델은 astra 계열이어야 합니다(하위 계열 거부): '${override}'`);
          process.exit(2);
        }
        codex = { model: override, effort: codexEffort };
      } else {
        codex = { model: resolveCachedModel("openai", rawCodex.family), effort: codexEffort };
      }
    } else {
      codex = rawCodex?.model
        ? rawCodex
        : { model: resolveCachedModel("openai", rawCodex.family), effort: rawCodex.effort };
    }
    const rawClaude = r.tier === "security-audit" ? SECURITY_AUDIT_MAP.claude : TIER_MAP.claude[r.tier];
    const claudeEffort = r.tier === "security-audit" ? (secEffort || rawClaude?.effort) : rawClaude?.effort;
    const claude = rawClaude?.family
      ? { model: resolveClaudeModel(rawClaude.family), ...(claudeEffort ? { effort: claudeEffort } : {}) }
      : (rawClaude?.model && ["haiku", "sonnet", "opus", "fable"].includes(rawClaude.model)
          ? { ...rawClaude, model: resolveClaudeModel(rawClaude.model) }
          : rawClaude);
    let agy = null;
    if (r.tier === "security-audit") {
      try {
        agy = { model: resolveCachedModel("agy", SECURITY_AUDIT_MAP.agy.key), effort: SECURITY_AUDIT_MAP.agy.effort };
      } catch {
        // agy 캐시가 없는 환경에서도 codex/claude 직배정은 유지한다
      }
    }
    const taskId = flagAll(args, "task")[0] || flagAll(args, "task-id")[0] || extractTaskId(state);
    if (taskId) {
      try {
        saveTierRecord({
          taskId,
          cwd: flagAll(args, "root")[0] || process.cwd(),
          kind: "tier",
          tier: r.tier,
          model: codex.model,
          effort: codex.effort,
          claudeModel: claude?.model || null,
          claudeEffort: claude?.effort || null,
          agyModel: agy?.model || null,
          source: r.source,
          reason: r.warning || r.limited || r.capped || r.source,
        });
      } catch (e) {
        console.error(`[jev] tierRecord 저장 경고: ${e?.message || e}`);
      }
    }
    console.log(JSON.stringify({ ...r, codex, claude, ...(agy ? { agy } : {}), ...(taskId ? { taskId } : {}) }, null, 2));
    process.exit(0);
  }

  if (cmd === "refresh-models") {
    const cache = await forceRefreshModels();
    try {
      const dotHome = process.env.DOTSKILLS_HOME || path.join(os.homedir(), ".dotskills");
      const candidates = [
        path.join(dotHome, "hooks", "opencode-models-sync.mjs"),
        path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "scripts", "lib", "opencode-models-sync.mjs"),
      ];
      const syncMod = candidates.find((p) => fs.existsSync(p));
      if (syncMod) {
        const mod = await import(pathToFileURL(syncMod).href);
        if (typeof mod.syncOpenCodeProviderModels === "function") {
          await mod.syncOpenCodeProviderModels();
        }
      }
    } catch { /* opencode 동기화는 fail-open */ }
    console.log(JSON.stringify(cache, null, 2));
    process.exit(0);
  }

  if (cmd === "review-tier") {
    // 검수 요청 파일을 읽어 검수 모델(Gemini 4 Neon)을 정한다. 키가 없어도 답한다(규칙 표만 쓴다).
    const file = args[1] && !args[1].startsWith("--") ? args[1] : null;
    if (!file) usage("검수 요청 파일 경로가 필요하다: review-tier <요청 파일> [--task <id>] [--root 프로젝트] [--after-approve] [--no-jev] [--no-cache] [--retries n] [--timeout-ms ms]");
    let text;
    try { text = fs.readFileSync(file, "utf8"); } catch (e) { usage(`요청 파일을 읽지 못했다: ${e.message}`); }
    if (!text.trim()) usage("요청 파일이 비었다.");
    const r = await reviewTier(text, { taskId: flagAll(args, "task")[0], afterApprove: args.includes("--after-approve"), securityAudit: args.includes("--security-audit"), useJev: !args.includes("--no-jev"), useCache: !args.includes("--no-cache"), usePlan: !args.includes("--no-plan") && String(process.env.JEV_PLAN ?? "").trim() !== "0", callOpts, root: flagAll(args, "root")[0] });
    if (r.notice) console.error(r.notice);   // Jev 크레딧 부족으로 Decisions 가 대신 답했다 — 다른 명령과 같이 충전 알림을 낸다
    const revTaskId = r.taskId || flagAll(args, "task")[0] || extractTaskId(text);
    if (revTaskId) {
      try {
        saveTierRecord({
          taskId: revTaskId,
          cwd: flagAll(args, "root")[0] || process.cwd(),
          kind: "review-tier",
          tier: r.tier,
          model: r.model,
          effort: r.tier,
          source: r.source,
          reason: r.reason,
        });
      } catch (e) {
        console.error(`[jev] tierRecord 저장 경고: ${e?.message || e}`);
      }
    }
    console.log(JSON.stringify(r, null, 2));
    process.exit(0);
  }

  if (cmd === "retry-prompt") {
    // 하위 에이전트(Claude Code Agent·OpenCode subagent)에 같은 지시를 다시 맡길 때 쓴다: 지시문 첫 줄에 재시도 사유 줄을 붙여 내보낸다.
    // 엔진 사다리는 첫 줄의 사유 줄이 있을 때만 오른다(사유 없는 반복은 오르지 않는다).
    const reason = flagAll(args, "reason")[0];
    if (!reason || !reason.trim()) usage("--reason \"왜 다시 맡기는지\" 가 필요하다.");
    const prompt = readState(args);
    if (!prompt.trim()) usage("지시문이 비었다(--state-file 또는 stdin).");
    process.stdout.write(withRetryReason(prompt, reason));
    process.exit(0);
  }

  let questions;
  if (cmd === "ask") {
    const q = flagAll(args, "questions")[0];
    if (!q) usage("--questions 가 필요하다.");
    questions = JSON.parse(fs.readFileSync(q, "utf8"));
  } else if (cmd === "noul" || cmd === "choice" || cmd === "score") {
    const instructions = args[1];
    if (!instructions || instructions.startsWith("--")) usage("지시문이 필요하다.");
    const q = { type: cmd, instructions };
    if (cmd === "choice") {
      const opts = flagAll(args, "option");
      if (opts.length < 2) usage("choice 는 --option key=설명 이 둘 이상 필요하다.");
      q.criteria = Object.fromEntries(opts.map(o => {
        const i = o.indexOf("=");
        return i === -1 ? [o, null] : [o.slice(0, i), o.slice(i + 1)];
      }));
    }
    if (cmd === "score") {
      q.criteria = flagAll(args, "level");
      if (q.criteria.length < 2) usage("score 는 --level 이 둘 이상 필요하다.");
    }
    questions = { q };
  } else {
    usage(`모르는 명령: ${cmd}`);
  }

  const b = backend();
  if (!b) {
    const hint = forced
      ? ""
      : " TYPESAFE_API_KEY(Jev, https://console.typesafe.ai/keys) 나 OPENAI_API_KEY(OpenAI Decisions) 중 하나를 환경변수로 둬라.";
    console.log(JSON.stringify({ ok: false, backend: null, error: noKeyMessage() + "." + hint }));
    process.exit(3);
  }
  if (b === "decisions") {
    try { toDecisionsQuestions(questions); }
    catch (e) { if (e instanceof QuestionError) usage(e.message); throw e; }
  }
  const state = readState(args);
  if (!state.trim()) usage("state 가 비었다.");
  const r = await ask({ state, questions, ...callOpts });
  if (r.notice) console.error(r.notice);
  console.log(JSON.stringify(r, null, 2));
  process.exit(r.ok ? 0 : 1);
}

// import 될 때는 CLI 를 돌리지 않는다. track.mjs 가 ask() 만 가져다 쓴다.
function isMain() {
  try { return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1]); }
  catch { return false; }
}
if (isMain()) main();
