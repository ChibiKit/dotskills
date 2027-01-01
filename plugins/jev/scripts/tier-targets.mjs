/** tier-targets — 정해진 등급을 호스트별 실제 모델과 effort 로 옮긴다. 모델을 못 찾아도 던지지 않고 그 배정만 null 로 비운다. */
import { resolveCachedModel, resolveClaudeModel } from "./model-resolver.mjs";
import { resolveReviewModel, reviewerCommand } from "./review-models.mjs";
import { isAstraModel, SECURITY_AUDIT_MAP, TIER_MAP } from "./tiers.mjs";

const CLAUDE_FAMILIES = ["haiku", "sonnet", "opus", "fable"];
const SECURITY_EFFORTS = ["high", "xhigh", "max"];

/** 배정 하나를 푼다. 실패하면 null 이고 이유를 unresolved 에 적는다. 이미 나온 등급은 호출한 쪽이 그대로 낸다. */
function resolveTarget(target, unresolved, resolve) {
  try { return resolve(); } catch (e) { unresolved.push({ target, error: e?.message || String(e) }); return null; }
}

/** 검수 등급 하나의 모델과 부르는 법. 둘은 함께 있거나 함께 null 이다. */
export function reviewTarget(tierKey, unresolved) {
  return resolveTarget(`agy.${tierKey}`, unresolved, () => ({ model: resolveReviewModel(tierKey), cli: reviewerCommand(tierKey) })) ?? { model: null, cli: null };
}

/** 출력에 펼쳐 넣을 칸. 다 풀렸으면 아무것도 더하지 않는다. */
export const unresolvedField = unresolved => (unresolved.length ? { unresolved_targets: unresolved } : {});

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
  const unresolved = [];
  const codex = resolveTarget(`openai.${rawCodex.family}`, unresolved,
    () => ({ model: override || resolveCachedModel("openai", rawCodex.family), effort: wanted || rawCodex.effort }));
  let agy = null;
  // agy 캐시가 없는 환경에서도 codex/claude 직배정은 유지한다
  try { agy = { model: resolveCachedModel("agy", rawAgy.key), effort: rawAgy.effort }; } catch { /* 위 설명 */ }
  return { codex, claude: claudeTarget(rawClaude, wanted || rawClaude.effort), agy, unresolved };
}

/**
 * 등급 하나의 배정. 보안검수만 effort·codexModel 을 받는다.
 * @returns {{codex:object|null, claude:object, agy:object|null, unresolved:{target:string, error:string}[]} | {error:string, showUsage:boolean}}
 */
export function tierTargets(tier, { effort, codexModel } = {}) {
  if (tier === "security-audit") return securityAuditTargets({ effort, codexModel });
  const raw = TIER_MAP.codex[tier], unresolved = [];
  const codex = raw?.model ? raw
    : resolveTarget(`openai.${raw.family}`, unresolved, () => ({ model: resolveCachedModel("openai", raw.family), effort: raw.effort }));
  return { codex, claude: claudeTarget(TIER_MAP.claude[tier], TIER_MAP.claude[tier]?.effort), agy: null, unresolved };
}
