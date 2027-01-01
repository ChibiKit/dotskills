/** tier-rules — 모델에 묻지 않고 등급을 정하는 규칙(선언·경로·낱말)과, 보정되지 않은 답을 안전한 쪽으로 읽는 규칙. */
import { TIER_DEFAULT, TIERS } from "./tiers.mjs";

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

const PATH_TOKEN = /[\w.@-]+(?:[\\/][\w.@-]+)+|[\w-]+\.[a-z]\w{0,4}\b/gi;
const CRITICAL_WORDS = /결제|과금|환불|인증|권한|보안|비밀\s*번호|자격\s*증명|개인\s*정보|마이그레이션|\b(?:payments?|billing|refunds?|oauth|authenticat\w*|authoriz\w*|security|credentials?|passwords?|migrations?)\b/i;

/** 명세의 경로나 낱말이 위험 작업을 가리키면 그 근거. 아니면 null. */
export function criticalEvidence(spec, files) {
  const text = String(spec ?? "");
  if (criticalByPath(files) || criticalByPath(text.match(PATH_TOKEN) ?? [])) return "path";
  return CRITICAL_WORDS.test(text) ? "keyword" : null;
}

/** 5순위의 등급. 규칙에 걸린 것만 정하고, 나머지는 등급을 지어내지 않고 비워 둔다(tier: null). */
export function deterministicTier(spec, { files, reason, error, attempts } = {}) {
  const evidence = criticalEvidence(spec, files), source = evidence ? "deterministic" : "degraded";
  return {
    tier: evidence ? "critical" : null, source, confidence: null, confidence_source: source, degraded: true, fallback_reason: reason, error,
    ...(attempts ? { attempts } : {}), ...(evidence ? { evidence } : {
      suggested_tier: TIER_DEFAULT, host_judgment_required: true,
      guidance: "판단 모델의 답이 없어 등급을 정하지 못했다. 호스트 에이전트가 직접 판단해 명세에 'tier: <light|standard|heavy|critical>' 를 적고 다시 실행한다.",
    }),
  };
}

/** 모델이 스스로 적은 신뢰도로는 등급을 낮추지 않는다: 위험 근거가 있으면 critical, 확신이 낮으면 한 단계 올린다. */
export function conservativeTier(choice, { confidence, threshold, evidence }) {
  if (evidence && choice !== "critical") return { tier: "critical", raised: `${evidence}-rule` };
  if (confidence < threshold && choice !== "critical") return { tier: TIERS[TIERS.indexOf(choice) + 1], raised: "low-confidence" };
  return { tier: choice };
}
