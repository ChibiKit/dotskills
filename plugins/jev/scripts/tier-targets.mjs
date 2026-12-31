/** tier-targets — 정해진 등급을 호스트별 실제 모델과 effort 로 옮긴다. */
import { resolveCachedModel, resolveClaudeModel } from "./model-resolver.mjs";
import { isAstraModel, SECURITY_AUDIT_MAP, TIER_MAP } from "./tiers.mjs";

const CLAUDE_FAMILIES = ["haiku", "sonnet", "opus", "fable"];
const SECURITY_EFFORTS = ["high", "xhigh", "max"];

function claudeTarget(raw, effort) {
  if (raw?.family) return { model: resolveClaudeModel(raw.family), ...(effort ? { effort } : {}) };
  return CLAUDE_FAMILIES.includes(raw?.model) ? { ...raw, model: resolveClaudeModel(raw.model) } : raw;
}

function securityAuditTargets({ effort, codexModel }) {
  const wanted = String(effort ?? "").trim().toLowerCase();
  if (wanted && !SECURITY_EFFORTS.includes(wanted)) {
    return { error: `보안검수(--security-audit) --effort는 high 이상(high|xhigh|max)만 허용됩니다: '${effort}'`, showUsage: true };
  }
  const { codex: rawCodex, claude: rawClaude, agy: rawAgy, codexOverride } = SECURITY_AUDIT_MAP;
  const override = codexModel?.trim() || process.env.JEV_SECURITY_AUDIT_CODEX_MODEL?.trim() || codexOverride;
  if (override && !isAstraModel(override)) {
    return { error: `[jev] 보안검수(--security-audit) Codex 대체 모델은 astra 계열이어야 합니다(하위 계열 거부): '${override}'`, showUsage: false };
  }
  const codex = { model: override || resolveCachedModel("openai", rawCodex.family), effort: wanted || rawCodex.effort };
  let agy = null;
  // agy 캐시가 없는 환경에서도 codex/claude 직배정은 유지한다
  try { agy = { model: resolveCachedModel("agy", rawAgy.key), effort: rawAgy.effort }; } catch { /* 위 설명 */ }
  return { codex, claude: claudeTarget(rawClaude, wanted || rawClaude.effort), agy };
}

/**
 * 등급 하나의 배정. 보안검수만 effort·codexModel 을 받는다.
 * @returns {{codex:object, claude:object, agy:object|null} | {error:string, showUsage:boolean}}
 */
export function tierTargets(tier, { effort, codexModel } = {}) {
  if (tier === "security-audit") return securityAuditTargets({ effort, codexModel });
  const raw = TIER_MAP.codex[tier];
  const codex = raw?.model ? raw : { model: resolveCachedModel("openai", raw.family), effort: raw.effort };
  return { codex, claude: claudeTarget(TIER_MAP.claude[tier], TIER_MAP.claude[tier]?.effort), agy: null };
}
