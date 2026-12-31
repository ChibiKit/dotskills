import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  currentHead,
  findRepoRoot,
  gitExec,
  handoffStampPath,
  isBlindAuditWorker,
  loadAuditProfile,
  loadAuditRegistry,
  matchWorktreePattern,
  normalizeSessionKey,
  overridesPath,
  profilePath,
  roundsPath,
  stampPath,
  suiteIds,
} from "../lib/blind-worker.mjs";
import { dmDeadline, dmRecordError } from "../lib/dm-record.mjs";
import { extractRoundNumber } from "./blind-audit.mjs";

function normalizeToolCall(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  if (payload.toolCall && typeof payload.toolCall === "object") {
    const args = payload.toolCall.args && typeof payload.toolCall.args === "object" ? payload.toolCall.args : {};
    return {
      tool: String(payload.toolCall.name ?? "").trim().toLowerCase(),
      cmd: String(args.CommandLine ?? args.command ?? ""),
      cwd: typeof payload.cwd === "string" && payload.cwd.trim()
        ? payload.cwd
        : (Array.isArray(payload.workspacePaths) ? payload.workspacePaths[0] : process.cwd()),
    };
  }
  const input = payload.tool_input && typeof payload.tool_input === "object"
    ? payload.tool_input
    : (payload.input && typeof payload.input === "object" ? payload.input : {});
  return {
    tool: String(payload.tool_name ?? payload.tool ?? "").trim().toLowerCase(),
    cmd: String(input.command ?? input.CommandLine ?? ""),
    cwd: typeof payload.cwd === "string" && payload.cwd.trim()
      ? payload.cwd
      : (payload.location?.directory || process.cwd()),
  };
}

function classifyGatewayCommands(cmd) {
  const s = String(cmd || "");
  const matched = [];
  if (/\bgit\b(?:\s+-C\s+\S+)?\s+commit\b/i.test(s)) matched.push("git-commit");
  if (/\bgit\b(?:\s+-C\s+\S+)?\s+push\b/i.test(s)) matched.push("git-push");
  if (/\borca\s+orchestration\s+send\b/i.test(s)) matched.push("orca-send");
  if (/\borca\s+orchestration\s+worker-start\b/i.test(s)) matched.push("orca-worker-start");
  return matched;
}

function extractFlag(cmd, names) {
  for (const name of names) {
    const re = new RegExp(`(?:^|\\s)${name}(?:=|\\s+)(?:"([^"]*)"|'([^']*)'|([^\\s"']+))`);
    const m = re.exec(cmd);
    if (m) return (m[1] ?? m[2] ?? m[3] ?? "").trim();
  }
  return null;
}

function isPathUnder(filePath, prefixDir) {
  const rel = path.relative(path.resolve(prefixDir), path.resolve(filePath));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export function resolveTargetRepo(cmd, cwd, env = process.env) {
  const gitC = /\bgit\s+-C\s+(?:"([^"]+)"|'([^']+)'|(\S+))/i.exec(cmd);
  if (gitC) {
    const p = gitC[1] ?? gitC[2] ?? gitC[3];
    if (p && fs.existsSync(p)) return findRepoRoot(p);
  }
  const repoFlag = extractFlag(cmd, ["--repo"]);
  if (repoFlag && fs.existsSync(repoFlag)) return findRepoRoot(repoFlag);
  const wtFlag = extractFlag(cmd, ["--worktree"]);
  if (wtFlag && wtFlag !== "current" && fs.existsSync(wtFlag)) return findRepoRoot(wtFlag);

  const cwdRoot = findRepoRoot(cwd);
  if (fs.existsSync(profilePath(cwdRoot))) return cwdRoot;

  // 3) 전역 레지스트리(~/.dotskills/audit-registry.json) 매칭
  const reg = loadAuditRegistry(env);
  const toFlag = extractFlag(cmd, ["--to"]);
  const isOrcaSend = /\borca\s+orchestration\s+send\b/i.test(cmd);
  if (toFlag) {
    const key = normalizeSessionKey(toFlag);
    if (reg.sessions[key]) return path.resolve(reg.sessions[key]);
    // orca-send 에 등록되지 않은 다른 외부 세션(dispatch:* 제외)으로 보내는 경우 tmpPrefix/본문 경로 폴백으로 오탐하지 않는다.
    if (isOrcaSend && !/^dispatch:/i.test(toFlag.trim()) && Object.keys(reg.sessions).length > 0) {
      return cwdRoot;
    }
  }
  const itemFlag = extractFlag(cmd, ["--item"]);
  if (itemFlag && reg.items[itemFlag.trim()]) {
    return path.resolve(reg.items[itemFlag.trim()]);
  }
  for (const fileArg of [extractFlag(cmd, ["--body-file"]), extractFlag(cmd, ["--spec-file"])]) {
    if (!fileArg || fileArg === "-") continue;
    const resolvedFile = path.isAbsolute(fileArg) ? path.resolve(fileArg) : path.resolve(cwd || process.cwd(), fileArg);
    for (const tp of reg.tmpPrefixes) {
      if (tp?.prefix && tp?.repo && isPathUnder(resolvedFile, tp.prefix)) {
        return path.resolve(tp.repo);
      }
    }
    if (fs.existsSync(resolvedFile)) {
      try {
        const text = fs.readFileSync(resolvedFile, "utf8").replace(/\\/g, "/").toLowerCase();
        for (const r of reg.repos) {
          const normR = path.resolve(r).replace(/\\/g, "/").toLowerCase();
          if (normR && text.includes(normR)) return path.resolve(r);
        }
      } catch { /* ignore */ }
    }
  }
  return cwdRoot;
}

// 관문마다 우회 기록을 확인하므로 잠긴 결정 기억을 기다리는 시간을 한 번의 검사(checkBlindAuditGates, 동기)가 함께 쓴다.
let overrideDeadline;

function hasOverride(repoRoot, gateName, head) {
  const file = overridesPath(repoRoot);
  if (!fs.existsSync(file)) return false;
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    const list = Array.isArray(data?.overrides) ? data.overrides : [];
    const matching = list.filter(o => {
      if (!o || !o.dm) return false;
      const gateMatch = o.gate === gateName || o.gate === "*" || o.gate === "all";
      if (!gateMatch) return false;
      if (o.commit && head && o.commit !== head) return false;
      return true;
    });
    // 파일은 손으로도 쓸 수 있으므로, 적힌 번호가 결정 기억에 실제로 있는지 여기서도 본다.
    return matching.length > 0 && dmRecordError(repoRoot, matching.map(o => o.dm), process.env, overrideDeadline) === null;
  } catch {
    return false;
  }
}

function isSecurityWorkerStart(cmd) {
  return /--security-audit\b|\bsecreview|\bblind-audit\b|보안\s*검수|백지\s*검수/i.test(cmd);
}

const AUDIT_TEXT = /\bsecreview|\bblind[\s-]*audit\b|\bsecurity[\s-]*(?:audit|review)\b|\bblind[\s-]*(?:cross[\s-]*)?review\b|(?:보안|백지)(?:\s*·\s*품질)?\s*(?:교차\s*)?(?:모델\s*)?(?:재\s*)?검수/i;

/**
 * 명령줄이나 --spec-file 본문이 검수를 말하는지 본다.
 * @returns {"yes"|"no"|"unread"} unread 는 표준입력이거나 파일을 읽을 수 없어 확인하지 못한 경우다.
 */
function auditMention(cmd, cwd, repoRoot) {
  if (AUDIT_TEXT.test(cmd)) return "yes";
  let unread = false;
  for (const m of cmd.matchAll(/(?:^|\s)--spec-file(?:=|\s+)(?:"([^"]*)"|'([^']*)'|([^\s"']+))/g)) {
    let file = (m[1] ?? m[2] ?? m[3] ?? "").trim();
    if (!file || file === "-") { unread = true; continue; }   // 표준입력의 글은 실행 전에 볼 수 없다
    if (process.platform === "win32") file = file.replace(/^\/([a-z])\//i, "$1:/");   // Git Bash 경로
    try {
      if (AUDIT_TEXT.test(fs.readFileSync(path.resolve(cwd || repoRoot, file), "utf8"))) return "yes";
    } catch { unread = true; }
  }
  return unread ? "unread" : "no";
}

function checkContractRegression(repoRoot, profile, head) {
  if (hasOverride(repoRoot, "contract-regression-gate", head)) return null;
  const file = stampPath(repoRoot);
  if (!fs.existsSync(file)) {
    return `[contract-regression-gate] 계약 회귀 스탬프(${file})가 없습니다. 'blind-audit verify --repo "${repoRoot}"' 를 먼저 실행하십시오.`;
  }
  let stamp;
  try {
    stamp = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    return `[contract-regression-gate] 스탬프 파일 파싱 실패: ${e?.message || e}`;
  }
  if (stamp?.passed !== true) {
    return `[contract-regression-gate] 계약 스위트 스탬프가 통과(passed: true) 상태가 아닙니다. 'blind-audit verify' 를 다시 실행하십시오.`;
  }
  if (!head || stamp?.commit !== head) {
    return `[contract-regression-gate] 스탬프 커밋(${stamp?.commit || "없음"})이 현재 HEAD(${head || "불명"})와 다릅니다. 'blind-audit verify' 를 다시 실행하십시오.`;
  }
  const required = suiteIds(profile.requiredSuites);
  const stamped = new Set(Array.isArray(stamp.requiredSuites) ? stamp.requiredSuites : []);
  const missing = required.filter(id => !stamped.has(id));
  if (missing.length > 0) {
    return `[contract-regression-gate] 스탬프에 필수 스위트가 누락되었습니다(${missing.join(", ")}). 'blind-audit verify' 를 다시 실행하십시오.`;
  }
  return null;
}

function checkAuditConvergence(repoRoot, profile, head) {
  if (hasOverride(repoRoot, "audit-convergence-gate", head)) return null;
  const file = roundsPath(repoRoot);
  if (!fs.existsSync(file)) return null;
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    return `[audit-convergence-gate] 회차 기록 파일 파싱 실패: ${e?.message || e}`;
  }
  const rounds = (Array.isArray(data?.rounds) ? data.rounds : []).slice().sort((a, b) => Number(a.round) - Number(b.round));
  const maxStagnant = Number(profile?.convergence?.maxStagnantRounds) || 2;
  const maxRepeat = Number(profile?.convergence?.maxRepeatFileRounds) || 2;
  const maxRounds = Number(profile?.convergence?.maxRounds) || 2;

  // (a) 직전 대비 critical + high 가 줄지 않은 상태가 N회 연속
  if (rounds.length >= maxStagnant + 1) {
    let stagnant = 0;
    for (let i = rounds.length - maxStagnant; i < rounds.length; i++) {
      const prevSum = (Number(rounds[i - 1].critical) || 0) + (Number(rounds[i - 1].high) || 0);
      const currSum = (Number(rounds[i].critical) || 0) + (Number(rounds[i].high) || 0);
      if (currSum > 0 && currSum >= prevSum) stagnant++;
    }
    if (stagnant >= maxStagnant) {
      return `[audit-convergence-gate] 수렴 실패 — 직전 대비 critical+high 가 줄지 않은 상태가 ${maxStagnant}회 연속되었습니다. 사용자에게 구조 결정 요청 후 'blind-audit override --dm <id> --gate audit-convergence-gate' 가 필요합니다.`;
    }
  }

  // (b) 동일 소스 파일에서 critical/high 가 N회 연속 재발
  if (rounds.length >= maxRepeat) {
    const tail = rounds.slice(-maxRepeat);
    if (tail.every(r => ((Number(r.critical) || 0) + (Number(r.high) || 0)) > 0)) {
      const fileSets = tail.map(r => new Set((Array.isArray(r.files) ? r.files : []).map(f => String(f).trim()).filter(Boolean)));
      const repeated = [...fileSets[0]].filter(f => fileSets.slice(1).every(s => s.has(f)));
      if (repeated.length > 0) {
        return `[audit-convergence-gate] 수렴 실패 — 동일 파일(${repeated.join(", ")})에서 critical/high 가 ${maxRepeat}회 연속 재발했습니다. 사용자에게 구조 결정 요청 후 'blind-audit override --dm <id> --gate audit-convergence-gate' 가 필요합니다.`;
      }
    }
  }

  // (c) 마지막 수렴(critical+high 0) 뒤로 수렴하지 못한 회차가 상한에 닿음
  let open = 0;
  for (let i = rounds.length - 1; i >= 0 && (Number(rounds[i].critical) || 0) + (Number(rounds[i].high) || 0) > 0; i--) open++;
  if (open >= maxRounds) {
    return `[audit-convergence-gate] 라운드 상한 — critical+high 가 남은 채 ${open}라운드를 마쳤습니다(상한 ${maxRounds}). 남은 치명·높음은 사용자에게 구조 결정을 요청하고, 비차단 항목은 후속 메모로 남기십시오. 계속하려면 'blind-audit override --dm <id> --gate audit-convergence-gate' 가 필요합니다.`;
  }
  return null;
}

function isExcludedSectionHeading(headingText) {
  return /(?:배경|요약|현황|백로그|분리\s*고지|참고|제외|범위\s*외|미활성|summary|background|backlog|out\s*of\s*scope|excluded)/i.test(headingText);
}

/**
 * 지시서/스펙 본문에서 실제 수정 대상 이슈의 심각도 분포를 파싱한다.
 * - 배경 요약이나 백로그 분리 고지 섹션, 코드 블록 내부는 제외한다.
 * - 제목(# ... [치명|높음|중간|낮음]) 또는 목록(- [치명|높음|중간|낮음] ...) 배지를 집계한다.
 */
export function analyzeHandoffIssues(text) {
  const lines = String(text || "").split(/\r?\n/);
  const h1HighItems = [];
  const h1LowItems = [];
  const subHighItems = [];
  const subLowItems = [];
  let inFence = false;
  let inExcludedSection = false;
  let currentHeadingCounted = false;

  const highBadgeRe = /\[(?:치명|높음|Critical|High)\]/i;
  const lowBadgeRe = /\[(?:중간|낮음|Medium|Low)\]/i;
  const listHighRe = /^\s*(?:[-*]|\d+\.)\s*(?:\*\*)?\[(?:치명|높음|Critical|High)\](?:\*\*)?/i;
  const listLowRe = /^\s*(?:[-*]|\d+\.)\s*(?:\*\*)?\[(?:중간|낮음|Medium|Low)\](?:\*\*)?/i;

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const heading = /^\s*(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const title = heading[2].trim();
      inExcludedSection = isExcludedSectionHeading(title);
      currentHeadingCounted = false;
      if (!inExcludedSection) {
        if (highBadgeRe.test(title)) {
          if (level === 1) h1HighItems.push(title);
          else subHighItems.push(title);
          currentHeadingCounted = true;
        } else if (lowBadgeRe.test(title)) {
          if (level === 1) h1LowItems.push(title);
          else subLowItems.push(title);
          currentHeadingCounted = true;
        }
      }
      continue;
    }

    if (inExcludedSection) continue;
    if (listHighRe.test(line)) {
      if (!currentHeadingCounted || subHighItems[subHighItems.length - 1] !== line.trim()) {
        subHighItems.push(line.trim());
      }
    } else if (listLowRe.test(line)) {
      subLowItems.push(line.trim());
    }
  }

  const highItems = subHighItems.length > 0 ? subHighItems : h1HighItems;
  const lowItems = subLowItems.length > 0 ? subLowItems : h1LowItems;

  return {
    highCount: highItems.length,
    lowCount: lowItems.length,
    highItems,
    lowItems,
  };
}

export function validateSingleHighIssueContent(text) {
  const { highCount, lowCount, highItems, lowItems } = analyzeHandoffIssues(text);
  if (highCount >= 2) {
    return `[single-high-issue-gate] 높음 이상(치명/높음) 이슈는 한 번에 1건만 단독 수정 지시해야 합니다(현재 ${highCount}건: ${highItems.slice(0, 3).join(" | ")}). 이슈별로 지시서를 분리하십시오.`;
  }
  if (highCount >= 1 && lowCount >= 1) {
    return `[single-high-issue-gate] 높음 이상 이슈 수정 지시에 하위 등급(중간/낮음) 이슈(${lowItems.slice(0, 2).join(" | ")})를 함께 섞을 수 없습니다. 하위 등급은 백로그로 분리하십시오.`;
  }
  return null;
}

function checkSingleHighIssueSend(repoRoot, cmd, head, cwd, env = process.env) {
  if (hasOverride(repoRoot, "single-high-issue-gate", head)) return null;
  const typeFlag = extractFlag(cmd, ["--type"]);
  if (typeFlag && /^(?:status|question)$/i.test(typeFlag)) return null;

  const { body } = readSendPayloadText(repoRoot, cmd, cwd);
  const contentErr = validateSingleHighIssueContent(body);
  if (contentErr) return contentErr;

  const { highCount } = analyzeHandoffIssues(body);
  if (highCount >= 1) {
    const toFlag = extractFlag(cmd, ["--to"]);
    if (toFlag && !/^dispatch:/i.test(toFlag.trim())) {
      const reg = loadAuditRegistry(env);
      if (reg.sessions[normalizeSessionKey(toFlag)]) {
        return `[single-high-issue-gate] 높음 이상 이슈 수정 지시는 장기 공용 세션(${toFlag})으로 보낼 수 없습니다. 건별 단독 워커(orca orchestration worker-start --worktree new-child ...)를 새로 띄워 배정하십시오.`;
      }
    }
  }
  return null;
}

function checkSingleHighIssueWorkerStart(repoRoot, cmd, head, cwd) {
  if (hasOverride(repoRoot, "single-high-issue-gate", head)) return null;
  if (isSecurityWorkerStart(cmd)) return null;

  let text = extractFlag(cmd, ["--spec"]) || "";
  const specFile = extractFlag(cmd, ["--spec-file"]);
  if (specFile && specFile !== "-") {
    const resolved = path.isAbsolute(specFile) ? specFile : path.resolve(cwd || repoRoot, specFile);
    if (fs.existsSync(resolved)) text += "\n" + fs.readFileSync(resolved, "utf8");
  }
  if (!text.trim()) return null;

  const contentErr = validateSingleHighIssueContent(text);
  if (contentErr) return contentErr;

  const { highCount } = analyzeHandoffIssues(text);
  if (highCount >= 1) {
    const wtFlag = extractFlag(cmd, ["--worktree"]);
    if (!wtFlag || /^current$/i.test(wtFlag.trim())) {
      return `[single-high-issue-gate] 높음 이상 이슈 수정 워커는 공용/현재 워크트리로 띄울 수 없습니다. '--worktree new-child' 로 전용 워크트리 단독 워커를 배정하십시오.`;
    }
  }
  return null;
}

function readSendPayloadText(repoRoot, cmd, cwd) {
  let body = extractFlag(cmd, ["--body"]) || "";
  let filePath = null;
  const bodyFile = extractFlag(cmd, ["--body-file"]);
  if (bodyFile) {
    const resolved = path.isAbsolute(bodyFile) ? bodyFile : path.resolve(cwd || repoRoot, bodyFile);
    if (fs.existsSync(resolved)) {
      body = fs.readFileSync(resolved, "utf8");
      filePath = resolved;
    }
  }
  return { body, filePath, bodyFile };
}

function stripExcludedSections(text) {
  const out = [];
  let inFence = false;
  let inExcluded = false;
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    if (/^\s*```/.test(rawLine)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const h = /^\s*#{1,6}\s+(.+)$/.exec(rawLine);
    if (h) {
      inExcluded = isExcludedSectionHeading(h[1].trim());
      if (!inExcluded) out.push(rawLine);
      continue;
    }
    if (!inExcluded) out.push(rawLine);
  }
  return out.join("\n");
}

function checkScopeFreezeSend(repoRoot, profile, cmd, head, cwd) {
  if (profile?.freezeMode !== "critical-high-only") return null;
  if (hasOverride(repoRoot, "scope-freeze-gate", head)) return null;
  const { body } = readSendPayloadText(repoRoot, cmd, cwd);
  const activeBody = stripExcludedSections(body);
  if (/\[(?:중간|낮음)\]/i.test(activeBody)) {
    return `[scope-freeze-gate] freezeMode(critical-high-only) 상태에서 수정 지시서에 [중간] 또는 [낮음] 항목을 포함할 수 없습니다. 백로그로 분리하거나 'blind-audit override --dm <id> --gate scope-freeze-gate' 를 사용하십시오.`;
  }
  const rawPatterns = Array.isArray(profile?.forbiddenNewPatterns) ? profile.forbiddenNewPatterns : [];
  for (const item of rawPatterns) {
    const pat = typeof item === "string" ? item : item?.pattern;
    if (!pat) continue;
    const flags = (typeof item === "object" && item?.flags) ? item.flags : "";
    const label = (typeof item === "object" && (item?.message || item?.name)) || pat;
    if (new RegExp(pat, flags).test(body)) {
      return `[scope-freeze-gate] 수정 지시서 본문에 금지 패턴(${label})이 포함되어 있습니다. 제거하거나 'blind-audit override --dm <id> --gate scope-freeze-gate' 를 사용하십시오.`;
    }
  }
  const inactive = Array.isArray(profile?.handoffReview?.inactiveFeatures) ? profile.handoffReview.inactiveFeatures : [];
  for (const feat of inactive) {
    const f = String(feat || "").trim();
    if (!f) continue;
    const escaped = f.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(escaped, "i").test(body)) {
      return `[scope-freeze-gate] 수정 지시서 본문에 미활성/범위 외 기능(${f}) 수정 지시가 포함되어 있습니다. 제거하거나 'blind-audit override --dm <id> --gate scope-freeze-gate' 를 사용하십시오.`;
    }
  }
  return null;
}

function checkHandoffReview(repoRoot, profile, cmd, head, cwd, env = process.env) {
  if (profile?.handoffReview?.enabled === false) return null;
  if (hasOverride(repoRoot, "handoff-review-gate", head)) return null;

  const reg = loadAuditRegistry(env);
  const toFlag = extractFlag(cmd, ["--to"]);
  const isRegisteredSession = Boolean(toFlag && reg.sessions[normalizeSessionKey(toFlag)]);
  const { body, filePath, bodyFile } = readSendPayloadText(repoRoot, cmd, cwd);
  if (!isRegisteredSession && !bodyFile) return null;

  if (bodyFile && !filePath) {
    return `[handoff-review-gate] --body-file 경로를 찾을 수 없습니다: ${bodyFile}`;
  }
  if (!body) {
    return `[handoff-review-gate] 전송할 지시서 본문이 비어 있어 SHA-256 검토 스탬프를 확인할 수 없습니다.`;
  }
  const sha = crypto.createHash("sha256").update(body, "utf8").digest("hex");
  const sFile = handoffStampPath(repoRoot);
  if (!fs.existsSync(sFile)) {
    return `[handoff-review-gate] 지시서 사전 검토 스탬프(${sFile})가 없습니다. 'blind-audit review-handoff --repo "${repoRoot}" --file "${filePath || "<handoff.md>"}"' 를 먼저 실행하십시오.`;
  }
  let stampData;
  try {
    stampData = JSON.parse(fs.readFileSync(sFile, "utf8"));
  } catch (e) {
    return `[handoff-review-gate] 검토 스탬프 파싱 실패: ${e?.message || e}`;
  }
  const matched = stampData?.stamps?.[sha] || (stampData?.sha256 === sha ? stampData : null);
  if (!matched) {
    return `[handoff-review-gate] 현재 지시서(sha256:${sha.slice(0, 12)})와 일치하는 사전 검토 스탬프가 없습니다(지시서가 수정되었거나 미검토). 'blind-audit review-handoff --repo "${repoRoot}" --file "${filePath || "<handoff.md>"}"' 를 실행하십시오.`;
  }
  if (matched.verdict !== "APPROVE") {
    return `[handoff-review-gate] 지시서 검토 판정이 '${matched.verdict}' 입니다(APPROVE 필요). 검토 보고서(${matched.reviewFile || sFile})를 확인해 수정하거나 'blind-audit override --dm <id> --gate handoff-review-gate' 를 사용하십시오.`;
  }
  const reqSections = Array.isArray(profile?.handoffReview?.requiredHandoffSections)
    ? profile.handoffReview.requiredHandoffSections
    : [];
  if (reqSections.length > 0) {
    const missing = reqSections.filter(sec => !hasNonEmptySection(body, sec));
    if (missing.length > 0) {
      const names = missing.map(s => (typeof s === "string" ? s : s?.name || s?.pattern)).join(", ");
      return `[handoff-review-gate] 지시서에 필수 상태 전이/엣지케이스 점검 섹션이 없거나 비어 있습니다: ${names}`;
    }
  }
  return null;
}

function checkScopeFreezeCommit(repoRoot, profile, head) {
  if (profile?.freezeMode !== "critical-high-only") return null;
  if (hasOverride(repoRoot, "scope-freeze-gate", head)) return null;
  const rawPatterns = Array.isArray(profile?.forbiddenNewPatterns) ? profile.forbiddenNewPatterns : [];
  if (rawPatterns.length === 0) return null;

  let diff = "";
  try {
    diff = gitExec(["diff", "--cached", "--unified=0"], repoRoot);
  } catch {
    return null;
  }
  const addedLines = diff.split(/\r?\n/).filter(l => l.startsWith("+") && !l.startsWith("+++"));
  if (addedLines.length === 0) return null;

  for (const item of rawPatterns) {
    const pat = typeof item === "string" ? item : item?.pattern;
    if (!pat) continue;
    const flags = (typeof item === "object" && item?.flags) ? item.flags : "";
    const label = (typeof item === "object" && (item?.message || item?.name)) || pat;
    const re = new RegExp(pat, flags);
    for (const line of addedLines) {
      if (re.test(line.slice(1))) {
        return `[scope-freeze-gate] 스테이징 diff 에 금지 패턴(${label})이 새로 추가되었습니다. 제거하거나 'blind-audit override --dm <id> --gate scope-freeze-gate --reason "..."' 를 사용하십시오.`;
      }
    }
  }
  return null;
}

function checkWorktreeHygiene(repoRoot, profile, cmd, head) {
  if (hasOverride(repoRoot, "worktree-hygiene-gate", head)) return null;
  const pat = profile?.blindWorktreePattern || "secreview*";
  const roundFlag = extractFlag(cmd, ["--round"]);
  const taskFlag = extractFlag(cmd, ["--task", "--task-id"]);
  const taskTitleFlag = extractFlag(cmd, ["--task-title"]);
  const specFileFlag = extractFlag(cmd, ["--spec-file"]);
  const wtFlag = extractFlag(cmd, ["--worktree", "--name"]);
  const nextRound = roundFlag
    ? Number(roundFlag)
    : (extractRoundNumber(wtFlag)
      ?? extractRoundNumber(taskFlag)
      ?? extractRoundNumber(taskTitleFlag)
      ?? extractRoundNumber(specFileFlag ? path.basename(specFileFlag) : null));

  let out = "";
  try {
    out = gitExec(["worktree", "list", "--porcelain"], repoRoot);
  } catch {
    return null;
  }
  const resolvedRoot = path.resolve(repoRoot).toLowerCase();
  const leftover = [];
  for (const line of out.split(/\r?\n/)) {
    if (!line.startsWith("worktree ")) continue;
    const wtPath = path.resolve(line.slice(9).trim());
    if (wtPath.toLowerCase() === resolvedRoot) continue;
    const base = path.basename(wtPath);
    if (/^wt-verify/i.test(base)) {
      leftover.push(base);
      continue;
    }
    if (matchWorktreePattern(base, pat)) {
      const rNum = extractRoundNumber(base);
      if (nextRound === null || (rNum !== null && rNum < nextRound)) {
        leftover.push(base);
      }
    }
  }
  if (leftover.length > 0) {
    return `[worktree-hygiene-gate] 이전 검수/검증 워크트리(${leftover.join(", ")})가 남아 있습니다. 'blind-audit prune-worktrees --repo "${repoRoot}"${nextRound !== null ? ` --before ${nextRound}` : ""}' 를 먼저 실행하십시오.`;
  }
  return null;
}

export function hasNonEmptySection(text, entry) {
  const pat = typeof entry === "string" ? entry : (entry?.pattern || entry?.name);
  if (!pat) return true;
  const lines = String(text || "").split(/\r?\n/);
  const headingRe = new RegExp(`^(?:#{1,6}\\s*.*(?:${pat})|\\s*(?:${pat})\\s*:)`, "i");
  let inSec = false;
  for (const line of lines) {
    if (!inSec) {
      if (headingRe.test(line)) inSec = true;
      continue;
    }
    if (/^#{1,6}\s+/.test(line)) break;
    if (line.trim()) return true;
  }
  return false;
}

function checkPolicyWiring(repoRoot, profile, cmd, cwd, head) {
  if (hasOverride(repoRoot, "policy-wiring-check", head)) return null;
  const required = Array.isArray(profile?.requiredSpecSections) ? profile.requiredSpecSections : [];
  if (required.length === 0) return null;
  const specFile = extractFlag(cmd, ["--spec-file"]);
  if (!specFile || specFile === "-") return null;
  const resolved = path.isAbsolute(specFile) ? specFile : path.resolve(cwd || repoRoot, specFile);
  if (!fs.existsSync(resolved)) {
    return `[policy-wiring-check] --spec-file 경로를 찾을 수 없습니다: ${resolved}`;
  }
  const content = fs.readFileSync(resolved, "utf8");
  const missing = required.filter(sec => !hasNonEmptySection(content, sec));
  if (missing.length > 0) {
    const names = missing.map(s => (typeof s === "string" ? s : s?.name || s?.pattern)).join(", ");
    return `[policy-wiring-check] 보안검수 스펙 파일(${path.basename(resolved)})에 필수 섹션이 없거나 비어 있습니다: ${names}`;
  }
  return null;
}

/**
 * 7대 강제 훅 통합 검사.
 * - audit-profile.json 이 없거나 active !== true 이면 즉시 { deny: false }
 * - 백지 워커 세션(.blind-audit-worker / blindWorktreePattern / BLIND_AUDIT_WORKER=1)이면 즉시 { deny: false }
 * - 4개 관문 명령(git commit, git push, orca orchestration send, orca orchestration worker-start) 외에는 즉시 { deny: false }
 */
export function checkBlindAuditGates(payload, opts = {}) {
  // 저장소 확인·git 이 쓴 시간도 예산에서 빠지도록 들어오자마자 마감 시각을 정한다.
  overrideDeadline = dmDeadline();
  const norm = normalizeToolCall(payload);
  if (!norm || !["bash", "shell", "run_command", "powershell", "pwsh"].includes(norm.tool)) return { deny: false };

  const gateways = classifyGatewayCommands(norm.cmd);
  if (gateways.length === 0) return { deny: false };

  const env = opts.env || process.env;
  const repoRoot = opts.repoRoot ? path.resolve(opts.repoRoot) : resolveTargetRepo(norm.cmd, norm.cwd, env);
  const profile = loadAuditProfile(repoRoot);
  if (!profile || profile.active !== true) return { deny: false };
  if (profile._parseError) {
    return { deny: true, reason: `[blind-audit] audit-profile.json 파싱 실패: ${profile._parseError}` };
  }

  if (isBlindAuditWorker(norm.cwd, env, profile)) {
    return { deny: false, blindWorker: true };
  }

  const head = currentHead(repoRoot);
  const reasons = [];

  for (const gateway of gateways) {
    if (gateway === "git-push") {
      const r = checkContractRegression(repoRoot, profile, head);
      if (r) reasons.push(r);
    } else if (gateway === "git-commit") {
      const r = checkScopeFreezeCommit(repoRoot, profile, head);
      if (r) reasons.push(r);
    } else if (gateway === "orca-send") {
      const toFlag = extractFlag(norm.cmd, ["--to"]);
      const reg = loadAuditRegistry(env);
      const hasRegisteredSessions = Object.keys(reg.sessions).length > 0;
      const isDispatchTarget = Boolean(toFlag && /^dispatch:/i.test(toFlag.trim()));
      const isUnregisteredExternalSession = Boolean(toFlag && !isDispatchTarget && hasRegisteredSessions && !reg.sessions[normalizeSessionKey(toFlag)]);
      if (!isUnregisteredExternalSession) {
        const r1 = checkScopeFreezeSend(repoRoot, profile, norm.cmd, head, norm.cwd);
        if (r1) reasons.push(r1);
        const r2 = checkSingleHighIssueSend(repoRoot, norm.cmd, head, norm.cwd, env);
        if (r2) reasons.push(r2);
        const r3 = checkHandoffReview(repoRoot, profile, norm.cmd, head, norm.cwd, env);
        if (r3) reasons.push(r3);
      }
    } else if (gateway === "orca-worker-start") {
      const secAudit = isSecurityWorkerStart(norm.cmd);
      if (secAudit) {
        const r1 = checkWorktreeHygiene(repoRoot, profile, norm.cmd, head);
        if (r1) reasons.push(r1);
        const r2 = checkContractRegression(repoRoot, profile, head);
        if (r2) reasons.push(r2);
        const r3 = checkAuditConvergence(repoRoot, profile, head);
        if (r3) reasons.push(r3);
        const r4 = checkPolicyWiring(repoRoot, profile, norm.cmd, norm.cwd, head);
        if (r4) reasons.push(r4);
      } else {
        const rSingle = checkSingleHighIssueWorkerStart(repoRoot, norm.cmd, head, norm.cwd);
        if (rSingle) reasons.push(rSingle);
        // 본문에 검수라는 말만 있는 수정 작업도 있으므로 다른 검수 관문은 더하지 않고 라운드 상한만 본다.
        const mention = auditMention(norm.cmd, norm.cwd, repoRoot);
        const rRounds = mention === "no" ? null : checkAuditConvergence(repoRoot, profile, head);
        if (rRounds) reasons.push(mention === "yes" ? rRounds : `${rRounds}\n확인하지 못한 스펙(표준입력이거나 읽을 수 없는 파일)이라 검수로 보고 막았습니다. 검수가 아니면 읽을 수 있는 --spec-file 경로를 주십시오.`);
      }
    }
  }

  if (reasons.length > 0) {
    return { deny: true, reason: reasons.join("\n") };
  }
  return { deny: false };
}
