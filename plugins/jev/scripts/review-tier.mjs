/** review-tier — 검수 요청 하나에 쓸 검수 모델과 승인 뒤 확인 판정을 정한다. 규칙·요청 읽기·상태 저장은 옆 파일에 있다. */
import path from "node:path";
import { confidenceSource } from "./backend.mjs";
import { cleanupWarnings } from "./fallback.mjs";
import { ask, describe, forcedBackend, hasKey, noKeyMessage } from "./providers.mjs";
import { extractCommitRange, extractReviewSignals, gitChangedFiles, parseReviewRequest } from "./review-request.mjs";
import { loadReviewConfig, rulesOn, safetyByPaths, STRONG_BODY_RULES } from "./review-safety.mjs";
import {
  configFingerprint, normRequest, readReviewCache, readReviewPlan, SAFETY_QUESTION, sha, validNoulAnswer, writeReviewCache, writeReviewPlan,
} from "./review-store.mjs";
import { reviewTarget, unresolvedField } from "./tier-targets.mjs";

export * from "./review-models.mjs";
export * from "./review-request.mjs";
export { loadReviewConfig, SAFETY_PATH_PATTERNS, SAFETY_RULES, safetyByPaths, safetyByRules } from "./review-safety.mjs";
export { validNoulAnswer } from "./review-store.mjs";

/**
 * 검수 모델을 정한다. 규칙 표와 경로 표가 먼저이고(기계로 가릴 수 있는 것은 모델에 묻지 않는다), 안 걸린 요청만 Jev 에게
 * noul(안전 경계인가) 로 한 번 묻는다. 모델 답은 믿지 않는 입력이라 0~1 유한수가 아니면 답 형식 오류(source fallback)다.
 * 키가 없거나 호출이 실패하거나 확신이 낮으면(0.7 미만) 안전 경계가 아닌 것으로 두고 source·note 에 그렇게 적는다.
 * 보정되지 않은 답(llm-self·cli-self)은 올리는 데만 쓴다: 0.3 을 넘거나 스스로 적은 확신이 0.7 미만이면 안전 경계로 올리고, 낮은 값이어도
 * 일반 낱말에 걸린 애매함을 지우지 않는다. 답할 백엔드가 없으면 규칙 표만 쓰고 degraded 로 알린다.
 * strict 이거나 JEV_BACKEND 로 강제했는데 물어야 할 때 답을 못 받으면 던진다.
 * 첫 검수는 항상 high 이고, 안전 경계 과제는 승인 뒤 xhigh 확인 판정이 필요하다.
 * afterApprove 가 true 면 "high 가 APPROVE 했다" 뒤의 단계를 답한다: 안전 경계면 xhigh, 아니면 확인 불필요(model null).
 * @returns {Promise<object>}
 */
export async function reviewTier(requestText, { taskId, afterApprove = false, securityAudit = false, useJev = true, useCache = true, usePlan = true, strict = false, callOpts = {}, root } = {}) {
  const req = parseReviewRequest(requestText);
  const id = taskId || req.taskId;
  const unresolved = [], named = model => model ?? "(모델 미해결)";
  if (securityAudit) {
    const { model: xhigh, cli } = reviewTarget("xhigh", unresolved);
    return {
      taskId: id,
      safety: true,
      source: "security-audit",
      basis: "security-audit",
      matched: ["security-audit"],
      pathsSource: "text",
      model: xhigh,
      tier: "xhigh",
      confirmOnApprove: false,
      plan: { first: xhigh, confirm: null },
      reason: `보안 검수 직배정 — 최상위 검수 모델 ${named(xhigh)} 로 바로 검수`,
      cli,
      ...unresolvedField(unresolved),
    };
  }
  const config = loadReviewConfig(root);
  const signals = extractReviewSignals(req.body);
  const aLines = signals.aLines;
  // 변경 경로: 요청서에 커밋 범위가 있고 git 이 답하면 실제 변경 파일이 요청서 글보다 우선한다(글에 안 적힌 안전 경로도 잡는다). 아니면 요청서 글의 경로.
  const range = extractCommitRange(req.body);
  const gitInfo = range ? gitChangedFiles(range, config, root) : null;
  const paths = gitInfo && gitInfo.ok ? gitInfo.files.map(p => p.replace(/\\/g, "/")) : signals.paths;
  // 정형 요청 = 실제 [A] 줄이 있는 요청뿐이다. 경로가 있다는 이유만으로 본문 규칙을 건너뛰면 일반 경로 하나로 안전 경계가 빠진다.
  const structured = aLines.length > 0;
  // 경로와 프로젝트 safetyTasks 는 정형·비정형 모두에서 항상 적용한다(--task 로 덮어쓴 id 포함).
  const fromPaths = Object.keys(safetyByPaths(paths, config));
  const fromTask = id && config.tasks.some(re => re.test(id)) ? ["task:config"] : [];
  const fromTitleAll = rulesOn(req.title);   // 제목은 정형·비정형 모두에서 직접 근거다(과제 요약)
  let matched, basis, weak = [], ambiguous = false, genericIds = [];
  if (structured) {
    // 제목은 사람이 쓴 과제 요약이라 [A] 줄·경로와 같은 급의 근거다(표본: 옛 형식 요청의 적용·복원·장부 과제는 제목에서만 드러난다).
    const fromA = rulesOn(aLines.join("\n"));
    const fromTitle = fromTitleAll;
    matched = [...new Set([...fromA, ...fromTitle, ...fromPaths, ...fromTask])];
    basis = [fromA.length ? "a-lines" : null, fromTitle.length ? "title" : null, fromPaths.length ? "paths" : null, fromTask.length ? "task" : null].filter(Boolean).join("+") || "structured-none";
    weak = rulesOn(`${req.title}\n${req.body}`).filter(x => !matched.includes(x));   // 본문 낱말: 참고만
  } else {
    // [A] 줄이 없는 요청: 본문 전체를 보되, 일반 낱말만 걸린 것은 모호하다(아래에서 Jev 가 판단하고, 판단 못 하면 보수적으로 올린다).
    const fromBody = rulesOn(`${req.title}\n${req.body}`);
    const strong = [...new Set([...fromBody.filter(x => STRONG_BODY_RULES.has(x)), ...fromTitleAll.filter(x => STRONG_BODY_RULES.has(x) || !STRONG_BODY_RULES.has(x))])];
    // 제목에 걸린 규칙(복원·장부·삭제 포함)은 모호로 강등하지 않는다: 제목은 과제 요약이므로 직접 근거다.
    genericIds = fromBody.filter(x => !STRONG_BODY_RULES.has(x) && !fromTitleAll.includes(x));
    matched = [...new Set([...strong, ...fromPaths, ...fromTask])];
    ambiguous = matched.length === 0 && genericIds.length > 0;
    basis = [strong.length ? "body" : null, fromPaths.length ? "paths" : null, fromTask.length ? "task" : null].filter(Boolean).join("+") || (ambiguous ? "body-generic" : "body-none");
  }
  let safety = matched.length > 0;
  let source = safety ? "rule" : "none";
  const notes = [];
  if (config.error) notes.push(`프로젝트 설정을 못 읽어 어긋난 칸·항목은 기본으로 쓰고 나머지는 지킴(${config.error})`);
  if (gitInfo && !gitInfo.ok) notes.push(`커밋 범위를 git 으로 확인하지 못해 요청서 글의 경로만 씀(${gitInfo.reason})`);
  let notice, jevBand = false, jevCached = false, trust = null;
  const failClosed = strict || Boolean(forcedBackend());
  if (!safety && useJev && !hasKey()) {
    if (failClosed) throw new Error(`검수 등급 판정 실패: ${noKeyMessage()}`);
    trust = { degraded: true, confidence_source: "degraded", fallback_reason: "no-backend" };
  }
  if (!safety && useJev && hasKey()) {
    const brief = structured
      ? `task: ${req.title.slice(0, 200)}\nchecks requested ([A] lines):\n${aLines.join("\n").slice(0, 1500)}\nchanged paths: ${paths.slice(0, 40).join(", ")}`
      : `task: ${req.title.slice(0, 200)}\n${req.body.slice(0, 4000)}`;
    // 보정되지 않은 답은 ask() 의 캐시가 출처와 함께 맡는다. 여기 캐시에는 확률만 남아 출처를 잃는다.
    const cacheOn = useCache && confidenceSource(describe().backend) === "calibrated" && String(process.env.JEV_CACHE ?? "").trim() !== "0";
    const reqKey = sha([normRequest(requestText)]);
    const cached = cacheOn ? readReviewCache(brief, reqKey) : null;
    let r, a;
    if (cached !== null) { r = { ok: true, backend: describe().backend }; trust = { confidence_source: "calibrated" }; a = { noul: cached }; jevCached = true; }
    else {
      r = await ask({ ...callOpts, useCache, state: brief, questions: { safety: { type: "noul", instructions: SAFETY_QUESTION } } }, { strict });
      a = r.ok && validNoulAnswer(r.answers?.safety) ? r.answers.safety : null;
      if (!a && failClosed) throw new Error(`검수 등급 판정 실패: ${r.error || "답 형식 오류"}`);
      // 출처는 쓸 수 있는 답을 받았을 때만 적는다. 규칙 표로 돌아간 판정에 calibrated 를 붙이지 않는다.
      if (r.degraded) trust = { degraded: true, confidence_source: "degraded", fallback_reason: r.fallback_reason };
      else if (a) trust = { confidence_source: r.confidence_source };
      trust = { ...trust, ...cleanupWarnings(r) };
      if (r.notice) notice = r.notice;
      // 저장은 설정한 백엔드가 직접 답한 유효한 답만: 크레딧 부족으로 Decisions 가 대신한 답·형식 오류 답은 저장하지 않는다.
      if (cacheOn && a && !r.fallback && r.backend === describe().backend) writeReviewCache(brief, reqKey, a);
    }
    if (validNoulAnswer(a) && confidenceSource(r.backend) !== "calibrated") {
      source = trust.confidence_source;
      if (a.noul > 0.3 || a.confidence < 0.7) {
        safety = true; matched = ["jev-noul"]; basis = "jev";
        notes.push(`보정되지 않은 판단(${source}, noul=${a.noul}, confidence=${a.confidence})이 명확히 낮지 않아 안전 경계로 올림`);
      }
    } else if (validNoulAnswer(a)) {
      // 참일 확률 0.7 이상만 안전 경계로 올린다. 0.3~0.7 은 애매해 올리지 않고 사실을 적는다.
      if (a.noul >= 0.7) { safety = true; source = "jev"; matched = ["jev-noul"]; basis = "jev"; }
      else { source = "jev"; if (a.noul > 0.3) jevBand = true; }   // 0.3~0.7 애매 구간(아래에서 ambiguous 정책으로 처리)
    } else {
      source = "fallback";
      notes.push(r.ok ? "Jev 답(noul·confidence)이 0~1 유한수가 아니라 형식 오류로 보고 규칙 표만 씀" : `Jev 답을 못 받아 규칙 표만 씀(${r.error || "답 형식 오류"})`);
    }
  }
  // 애매: 일반 낱말만 걸렸는데 Jev 가 명확히 낮다(0.3 이하)고 답하지 않은 경우(답 없음·실패·0.3~0.7). 정책 ambiguous: "high"(기본)면 high 검수만, "confirm" 이면 보수적으로 xhigh 확인.
  let isAmbiguous = false;
  if (ambiguous && !safety) {
    const clearlyLow = source === "jev" && !jevBand;
    if (clearlyLow) weak = genericIds;   // Jev 가 0.3 이하로 명확히 안전 경계가 아니라고 판단했다 — 일반 낱말은 참고만
    else if (config.ambiguous === "confirm") { safety = true; matched = genericIds; source = "rule"; notes.push("일반 낱말(복원·장부·삭제)만 걸렸고 Jev 판단이 명확하지 않아 보수적으로 안전 경계로 올림(설정 ambiguous=confirm)"); }
    else { isAmbiguous = true; weak = genericIds; notes.push("애매(일반 낱말만 걸렸고 Jev 판단이 명확하지 않음) — high 검수만, 승인 뒤 xhigh 확인 없음(설정 ambiguous=high; confirm 으로 바꾸면 확인)"); }
  } else if (jevBand && !safety) {
    notes.push(`Jev noul 이 애매 구간(0.3~0.7)이지만 규칙에 걸린 것이 없어 올리지 않음`);
  }
  // 첫 판정이 정한 안전 경계 확인 의무는 내려가지 않는다: 같은 요청(전문·설정·루트)의 계획에 safety 가 기록돼 있으면 이번 판정이 달라도(키 없음·--no-jev·Jev 실패) 안전 경계로 이어받는다.
  const planKey = sha([normRequest(requestText), configFingerprint(root), path.resolve(root || process.cwd())]);
  let inherited = false;
  if (usePlan) {
    // 이어받는 것은 승인 단계뿐이다. 첫 판정은 매번 새로 판정한다(이유·확인 계획이 그 판정의 것이어야 한다).
    const prior = afterApprove ? readReviewPlan(planKey) : null;
    if (prior && !safety) {
      safety = true; inherited = true; source = "plan"; basis = "first-stage-plan"; matched = prior.matched; isAmbiguous = false;
      notes.push(`첫 판정이 기록한 안전 경계 확인 의무(${prior.matched.join(", ")})를 이어받음`);
    }
  }
  // 이 단계의 판정에 쓰는 모델만 찾는다. 못 찾으면 model·cli 가 null 이고 unresolved_targets 에 이유가 남는다(검수 불필요의 null 과 다르다).
  const { model: high, cli: highCli } = afterApprove ? {} : reviewTarget("high", unresolved);
  const { model: xhigh, cli: xhighCli } = safety ? reviewTarget("xhigh", unresolved) : {};
  const base = { taskId: id, ...unresolvedField(unresolved), safety, source, basis, matched, pathsSource: gitInfo && gitInfo.ok ? "git" : "text", ...(gitInfo && gitInfo.ok ? { changedFiles: gitInfo.files.length } : {}), ...(isAmbiguous ? { ambiguous: true } : {}), ...(jevCached ? { jevCached: true } : {}), ...trust, ...(weak.length ? { weak } : {}), ...(notes.length ? { note: notes.join("; ") } : {}), ...(notice ? { notice } : {}) };
  // 판정 이유(reason)·확인 계획(confirmOnApprove·confirmModel)·실행 계획(plan)은 이 한 곳에서 같은 safety 로 만든다 — 서로 어긋날 수 없다.
  if (usePlan && safety && !afterApprove && !inherited) writeReviewPlan(planKey, { safety: true, matched, source, basis });
  const why = isAmbiguous ? "애매(일반 낱말만 걸렸고 Jev 판단이 명확하지 않음) — 기본 " + named(high) + " 로만 검수" : `안전 경계 아님 — 기본 ${named(high)} 로 검수`;
  if (!afterApprove) {
    const confirm = safety ? xhigh : null;
    return { ...base, model: high, tier: "high", confirmOnApprove: safety, ...(safety ? { confirmModel: xhigh } : {}),
      plan: { first: high, confirm },
      reason: safety ? `안전 경계 과제(${matched.join(", ")}) — ${named(high)} 로 검수하고 APPROVE 면 착지 전 ${named(xhigh)} 로 확인 판정` : why,
      cli: highCli };
  }
  if (safety) {
    return { ...base, model: xhigh, tier: "xhigh", confirmOnApprove: false, plan: { first: xhigh, confirm: null },
      reason: `high 가 APPROVE 했고 안전 경계 과제(${matched.join(", ")}) — 착지 전 ${named(xhigh)} 로 확인 판정`,
      cli: xhighCli };
  }
  return { ...base, model: null, tier: null, confirmOnApprove: false, plan: { first: null, confirm: null }, reason: isAmbiguous ? "애매 — high 검수만 받았으므로 추가 검수 불필요" : "안전 경계 아님 — 추가 검수 불필요", cli: null };
}
