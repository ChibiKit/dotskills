/**
 * tier-guard — 구현·검수 작업(Agent/Task, codex exec, worker-start, dual-track start) 실행 전에
 * 난이도 산정 기록(tierRecord) 유무·신선도·모델/effort 일치를 검사한다.
 *
 * - 읽기 전용 서브에이전트 목록은 tier-guard.json 설정 파일에서 읽는다.
 * - 기록 파일이나 설정 파일이 손상되면 조용히 통과시키지 않고 오류를 던진다(fail-closed).
 */
import {
  effortMatches, isDispatchCommand, modelMatches, optionValues, parseShellModelArgs, readInheritedClaudeModel, readInheritedCodexDefaults, shellWords,
} from "./dispatch-args.mjs";
import { inferHostFromPayload, normalizeHookPayload } from "./hook-host.mjs";
import { extractTaskId, loadGuardConfig, readTierRecords } from "./tier-records.mjs";

export { readInheritedClaudeModel, readInheritedCodexDefaults } from "./dispatch-args.mjs";
export { inferHostFromPayload, normalizeHookPayload } from "./hook-host.mjs";
export { extractTaskId, loadGuardConfig, projectKey, readTierRecords, saveTierRecord, tierRecordFile } from "./tier-records.mjs";

/**
 * 도구 호출(Claude/Codex/Antigravity PreToolUse 또는 OpenCode execute.before)을 검사한다.
 * @returns {{ deny: boolean, reason?: string, exempt?: boolean, host?: string }}
 */
export function checkToolDispatch(payload, opts = {}) {
  const norm = normalizeHookPayload(payload);
  if (!norm || !norm.input) return { deny: false };

  const toolLower = norm.tool.toLowerCase();
  const isAgentTool = toolLower === "agent" || toolLower === "task";
  const isShellTool = toolLower === "bash" || toolLower === "shell" || toolLower === "run_command";
  if (!isAgentTool && !isShellTool) return { deny: false };

  let cfg;
  try {
    cfg = loadGuardConfig(opts);
  } catch (e) {
    return { deny: true, reason: `[난이도 가드 오류] ${e.message}` };
  }

  // 호스트 판정은 환경변수(DOTSKILLS_HOST)와 --host 고정을 쓰지 않고 입력 형식·실행 환경으로만 판정한다.
  const detected = inferHostFromPayload(payload, opts.env || process.env);
  if (!detected) {
    return {
      deny: true,
      reason: "[난이도 가드 호스트 불명] 입력 형식 및 실행 환경만으로 호스트를 판정할 수 없거나 형식이 모순됩니다(실행 차단).",
    };
  }
  const registered = String(opts.host ?? "").trim().toLowerCase();
  if (registered && detected !== registered) {
    return {
      deny: true,
      reason: `[난이도 가드 호스트 불일치] 기대 호스트(${registered})와 입력 판정(${detected})이 다릅니다.`,
    };
  }

  const hostId = detected;
  if (cfg.exemptHostSet.has(hostId)) {
    return { deny: false, exempt: true, host: hostId };
  }

  const input = norm.input;
  const cwd = norm.cwd;

  if (isAgentTool) {
    const subType = String(input.subagent_type ?? input.type ?? "").trim().toLowerCase();
    if (subType && cfg.readOnlySet.has(subType)) return { deny: false };

    const text = [input.prompt, input.description, input.name].filter(x => typeof x === "string").join("\n");
    const taskId = extractTaskId(text);
    if (!taskId) {
      return {
        deny: true,
        reason: "[난이도 가드] 구현·검수 서브에이전트를 띄우기 전에 과제 id(taskId)를 밝히고 난이도 조사(jev tier / review-tier)부터 실행하십시오.",
      };
    }

    let recData;
    try {
      recData = readTierRecords(cwd, opts);
    } catch (e) {
      return { deny: true, reason: `[난이도 가드 오류] ${e.message}` };
    }
    const rec = recData.records[taskId];
    if (!rec) {
      return {
        deny: true,
        reason: `[난이도 가드] 과제 '${taskId}' 의 난이도 산정 기록(tierRecord)이 없습니다. 난이도 조사(jev tier --task ${taskId} 또는 tier: 선언)부터 하십시오.`,
      };
    }
    const age = Date.now() - Date.parse(rec.recordedAt || 0);
    if (!Number.isFinite(age) || age > cfg.ttlMs) {
      return {
        deny: true,
        reason: `[난이도 가드] 과제 '${taskId}' 의 난이도 산정 기록이 만료되었습니다. 난이도 조사를 다시 실행하십시오.`,
      };
    }

    const expectedModel = rec.claudeModel || rec.model;
    const actualModel = (typeof input.model === "string" && input.model.trim())
      ? input.model.trim()
      : (norm.inheritedModel || readInheritedClaudeModel(opts.home));
    if (expectedModel && actualModel && !modelMatches(actualModel, expectedModel)) {
      return {
        deny: true,
        reason: `[난이도 가드] 과제 '${taskId}' 의 산정 등급(${rec.tier}) 모델은 '${expectedModel}' 이지만, 요청/상속 모델이 '${actualModel}' 입니다.`,
      };
    }
    return { deny: false };
  }

  // Shell / Bash / run_command 도구 검사
  const cmd = String(input.command ?? input.CommandLine ?? "");
  if (!isDispatchCommand(cmd)) return { deny: false };

  const taskId = extractTaskId(cmd);
  if (!taskId) {
    return {
      deny: true,
      reason: "[난이도 가드] 구현·검수 명령에 과제 id(--task / --task-id / taskId)가 없습니다. 난이도 조사부터 하십시오.",
    };
  }

  let recData;
  try {
    recData = readTierRecords(cwd, opts);
  } catch (e) {
    return { deny: true, reason: `[난이도 가드 오류] ${e.message}` };
  }
  const rec = recData.records[taskId];
  if (!rec) {
    return {
      deny: true,
      reason: `[난이도 가드] 과제 '${taskId}' 의 난이도 산정 기록(tierRecord)이 없습니다. 난이도 조사부터 하십시오.`,
    };
  }
  const age = Date.now() - Date.parse(rec.recordedAt || 0);
  if (!Number.isFinite(age) || age > cfg.ttlMs) {
    return {
      deny: true,
      reason: `[난이도 가드] 과제 '${taskId}' 의 난이도 산정 기록이 만료되었습니다. 난이도 조사를 다시 실행하십시오.`,
    };
  }

  const parsedArgs = parseShellModelArgs(cmd);
  if (/\bcodex\s+exec\b/i.test(cmd)) {
    const codexDefaults = readInheritedCodexDefaults(opts.home);
    const actualModel = parsedArgs.model || codexDefaults.model;
    const actualEffort = parsedArgs.effort || codexDefaults.effort;
    if (rec.model && actualModel && !modelMatches(actualModel, rec.model)) {
      return {
        deny: true,
        reason: `[난이도 가드] 과제 '${taskId}' (${rec.tier})의 산정 모델 '${rec.model}' 과 codex exec 모델 '${actualModel}' 이 다릅니다.`,
      };
    }
    if (rec.effort && actualEffort && !effortMatches(actualEffort, rec.effort, rec.tier)) {
      return {
        deny: true,
        reason: `[난이도 가드] 과제 '${taskId}' (${rec.tier})의 산정 effort '${rec.effort}' 와 codex exec effort '${actualEffort}' 가 다릅니다.`,
      };
    }
  } else if (/\borca\s+orchestration\s+worker-start\b/i.test(cmd)) {
    const isAgy = parsedArgs.agent === "antigravity" || parsedArgs.agent === "agy";
    const expected = parsedArgs.agent === "claude"
      ? (rec.claudeModel || rec.model)
      : isAgy
        ? (rec.agyModel || rec.model)
        : rec.model;
    if (parsedArgs.model && expected && !modelMatches(parsedArgs.model, expected)) {
      return {
        deny: true,
        reason: `[난이도 가드] 과제 '${taskId}' (${rec.tier})의 산정 모델 '${expected}' 와 worker-start 모델 '${parsedArgs.model}' 이 다릅니다.`,
      };
    }
    if (rec.tier === "security-audit" && parsedArgs.agent === "codex" && parsedArgs.model && !/(?:^|-)astra(?:$|-)/i.test(parsedArgs.model)) {
      return {
        deny: true,
        reason: `[난이도 가드] 보안검수(${rec.tier}) Codex 워커는 astra 계열 모델만 허용됩니다: '${parsedArgs.model}'.`,
      };
    }
    // rec.effort 는 Codex 값이다. Claude 워커는 claudeEffort 와 비교하고, 그 값이 없는 옛 기록만 rec.effort 로 본다.
    // 재시도는 적지 않은 effort 를 이전 세션에서 물려받는다. 새로 산정한 값이 있으면 명령에 적게 한다.
    // 지시문 속 글자를 옵션으로 읽지 않도록 셸처럼 나눠서 본다. 따옴표가 안 맞으면 나눈 결과를 믿지 않고 빈칸으로만 나눈다.
    const { words, closed } = shellWords(cmd);
    const args = closed ? words : cmd.split(/\s+/).map(w => w.replace(/["']/g, ""));
    if (optionValues(args, "--retry-of").length) {
      const efforts = optionValues(args, "--effort");
      const isClaude = parsedArgs.agent === "claude";
      const allowed = (parsedArgs.agent
        ? [isAgy && rec.tier === "security-audit" ? "xhigh" : isClaude && rec.claudeEffort !== undefined ? rec.claudeEffort : rec.effort]
        : [rec.effort, rec.claudeEffort]).filter(Boolean);
      const stated = efforts.length || (isAgy && optionValues(args, "--model").some(Boolean));   // Antigravity 는 모델 이름에 강도가 들어 있다
      if (allowed.length && (!stated || !efforts.every(given => given && allowed.some(e => effortMatches(given, e, rec.tier))))) {
        return {
          deny: true,
          reason: `[난이도 가드] 과제 '${taskId}' (${rec.tier})의 --retry-of 재시도는 산정 effort 를 적어야 합니다(적지 않으면 이전 세션 값을 물려받음): ${[...new Set(allowed)].map(e => `--effort ${e}`).join(" 또는 ")}`,
        };
      }
      return { deny: false };
    }
    const expectedEffort = (isAgy && rec.tier === "security-audit")
      ? "xhigh"
      : (parsedArgs.agent === "claude" && rec.claudeEffort !== undefined) ? rec.claudeEffort : rec.effort;
    if (parsedArgs.effort && expectedEffort && !effortMatches(parsedArgs.effort, expectedEffort, rec.tier)) {
      return {
        deny: true,
        reason: `[난이도 가드] 과제 '${taskId}' (${rec.tier})의 산정 effort '${expectedEffort}' 와 worker-start effort '${parsedArgs.effort}' 가 다릅니다.`,
      };
    }
  }

  return { deny: false };
}
