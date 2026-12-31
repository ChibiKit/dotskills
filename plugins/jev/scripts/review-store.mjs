/** review-store — 검수 판정의 두 상태 저장소. 역할이 달라 갈라 둔다. */
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, validConfidence } from "./backend.mjs";

export const SAFETY_QUESTION = "Does this review task change code that (1) writes, applies, restores or deletes files in a user's game folder or keeps a backup/restore ledger, "
  + "(2) could let a path escape its intended folder (path traversal, links, junctions), (3) bypasses a permission or approval check, "
  + "or (4) exposes secrets such as API keys, tokens, credentials or personal data?";

/**
 * 상태 저장소 두 개(둘 다 ${DOTSKILLS_HOME}/state 아래). 서로 다른 일을 하므로 갈라 둔다(dsjev1h):
 *  - 캐시(review-tier-cache): 같은 요청을 승인 뒤 다시 판정할 때 Jev 에 같은 질문을 또 보내지 않으려는 **비용 절감**용이다. 없어도 판정은 맞아야 한다.
 *    키 = 질문 + 요약 + 요청 전문의 해시(검수 대상 SHA 포함) + 실제로 묻는 백엔드·모델·엔드포인트. 유효한 답(noul 0~1, 있으면 confidence 도 0~1)만 저장하고
 *    24시간 뒤·미래 시각·형식 오류·다른 백엔드의 항목은 받지 않는다. Jev 크레딧 부족으로 Decisions 가 대신 답한 것은 저장하지 않는다.
 *    JEV_CACHE=0 이나 --no-cache 면 쓰지 않는다.
 *  - 계획(review-plan): 첫 판정이 정한 **안전 경계 확인 의무**를 승인 단계로 넘기는 기록이다. 키 = 요청 전문 + 프로젝트 설정 + 루트. 승인 단계는 키·Jev 가 없거나
 *    실패해도 첫 판정의 확인 의무를 잃지 않는다(안전이 한번 정해지면 내려가지 않고 올라가기만 한다). 30일 뒤 만료.
 */
const REVIEW_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const REVIEW_PLAN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const stateDir = sub => path.join(process.env.DOTSKILLS_HOME || path.join(os.homedir(), ".dotskills"), "state", sub);
export const sha = parts => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
export const normRequest = text => String(text ?? "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").trim();
/** Jev 답(noul + 있으면 confidence)이 쓸 수 있는 꼴인가. 범위 밖 confidence 는 형식 오류다. */
export function validNoulAnswer(a) {
  return Boolean(a) && validConfidence(a.noul) && (a.confidence === undefined || validConfidence(a.confidence));
}
function atomicWrite(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmpFile = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(data));
  fs.renameSync(tmpFile, file);
}
const freshAt = (at, ttl) => typeof at === "number" && Number.isFinite(at) && at <= Date.now() + 60 * 1000 && Date.now() - at < ttl;

function reviewCacheFile(brief, reqKey) {
  const d = describe();
  return path.join(stateDir("review-tier-cache"), `${sha([SAFETY_QUESTION, brief, reqKey, d.backend, d.model, d.endpoint])}.json`);
}
export function readReviewCache(brief, reqKey) {
  try {
    const j = JSON.parse(fs.readFileSync(reviewCacheFile(brief, reqKey), "utf8"));
    const d = describe();
    if (j && validNoulAnswer(j) && j.backend === d.backend && j.endpoint === d.endpoint && freshAt(j.at, REVIEW_CACHE_TTL_MS)) return j.noul;
  } catch { /* 없거나 깨짐 — 다시 묻는다 */ }
  return null;
}
export function writeReviewCache(brief, reqKey, a) {
  try {
    const d = describe();
    atomicWrite(reviewCacheFile(brief, reqKey), { noul: a.noul, ...(a.confidence !== undefined ? { confidence: a.confidence } : {}), backend: d.backend, endpoint: d.endpoint, at: Date.now() });
  } catch { /* 캐시 실패가 판정을 막지 않는다 */ }
}

function reviewPlanFile(planKey) { return path.join(stateDir("review-plan"), `${planKey}.json`); }
export function readReviewPlan(planKey) {
  try {
    const j = JSON.parse(fs.readFileSync(reviewPlanFile(planKey), "utf8"));
    if (j && typeof j === "object" && j.safety === true && Array.isArray(j.matched) && freshAt(j.at, REVIEW_PLAN_TTL_MS)) return j;
  } catch { /* 없거나 깨짐 — 첫 판정 기록이 없는 요청 */ }
  return null;
}
export function writeReviewPlan(planKey, plan) {
  try { atomicWrite(reviewPlanFile(planKey), { ...plan, at: Date.now() }); } catch { /* 기록 실패가 판정을 막지 않는다 */ }
}
/** 프로젝트 설정 파일의 지문(없으면 "none"). 설정이 바뀌면 같은 요청도 새 판정이다. */
export function configFingerprint(root) {
  try { return sha([fs.readFileSync(path.join(root || process.cwd(), ".dotskills", "review-tier.json"), "utf8")]); } catch { return "none"; }
}
