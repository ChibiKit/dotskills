/**
 * tier-guard — 구현·검수 작업(Agent/Task, codex exec, worker-start, dual-track start) 실행 전에
 * 난이도 산정 기록(tierRecord) 유무·신선도·모델/effort 일치를 검사한다.
 *
 * - 읽기 전용 서브에이전트 목록은 tier-guard.json 설정 파일에서 읽는다.
 * - 기록 파일이나 설정 파일이 손상되면 조용히 통과시키지 않고 오류를 던진다(fail-closed).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(HERE, "..");

export function loadGuardConfig({ dotHome } = {}) {
  const baseHome = dotHome || process.env.DOTSKILLS_HOME || path.join(os.homedir(), ".dotskills");
  const userCfg = path.join(baseHome, "tier-guard.json");
  const defaultCfg = path.join(PLUGIN_ROOT, "tier-guard.json");
  const cfgPath = fs.existsSync(userCfg) ? userCfg : defaultCfg;
  if (!fs.existsSync(cfgPath)) {
    throw new Error(`tier-guard 설정 파일이 없습니다: ${cfgPath}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  } catch (e) {
    throw new Error(`tier-guard 설정 파일(${cfgPath}) 파싱 실패: ${e?.message || e}`);
  }
  const readOnly = Array.isArray(parsed?.readOnlySubagents)
    ? parsed.readOnlySubagents.map(s => String(s).trim().toLowerCase()).filter(Boolean)
    : [];
  const exemptHosts = Array.isArray(parsed?.exemptHosts)
    ? parsed.exemptHosts.map(s => String(s).trim().toLowerCase()).filter(Boolean)
    : [];
  const ttlHours = Number(parsed?.ttlHours) > 0 ? Number(parsed.ttlHours) : 12;
  return {
    readOnlySet: new Set(readOnly),
    exemptHostSet: new Set(exemptHosts),
    ttlMs: ttlHours * 3600_000,
    cfgPath,
  };
}

export function projectKey(cwd = process.cwd()) {
  const resolved = path.resolve(cwd || process.cwd());
  const norm = process.platform === "win32" ? resolved.toLowerCase() : resolved;
  return crypto.createHash("sha256").update(norm).digest("hex").slice(0, 12);
}

export function tierRecordFile(cwd = process.cwd(), { dotHome } = {}) {
  const baseHome = dotHome || process.env.DOTSKILLS_HOME || path.join(os.homedir(), ".dotskills");
  return path.join(baseHome, "state", "tier-records", `${projectKey(cwd)}.json`);
}

export function readTierRecords(cwd = process.cwd(), opts = {}) {
  const file = tierRecordFile(cwd, opts);
  if (!fs.existsSync(file)) return { file, records: {} };
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`난이도 기록 파일(${file})이 손상되었습니다: ${e?.message || e}`);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(`난이도 기록 파일(${file}) 형식이 올바르지 않습니다.`);
  }
  return { file, records: data.records && typeof data.records === "object" ? data.records : data };
}

export function saveTierRecord({ taskId, cwd = process.cwd(), kind = "tier", tier, model = null, effort = null, claudeModel = null, claudeEffort, agyModel = null, source = "jev", reason = "" }, opts = {}) {
  if (!taskId || !String(taskId).trim()) return null;
  const id = String(taskId).trim();
  const { file, records } = readTierRecords(cwd, opts);
  records[id] = {
    taskId: id,
    cwd: path.resolve(cwd),
    kind,
    tier,
    model,
    effort,
    claudeModel,
    claudeEffort,   // undefined 면 저장되지 않는다(Claude effort 를 정하지 않는 review-tier 기록)
    agyModel,
    source,
    reason: String(reason || "").slice(0, 200),
    recordedAt: new Date().toISOString(),
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ cwd: path.resolve(cwd), records }, null, 2) + "\n", "utf8");
  return { file, record: records[id] };
}

export function extractTaskId(text) {
  const s = String(text || "");
  if (!s.trim()) return null;
  const patterns = [
    /--task-id[=\s]+["']?([a-zA-Z0-9_.-]{2,64})["']?/i,
    /--task[=\s]+["']?([a-zA-Z0-9_.-]{2,64})["']?/i,
    /\btaskId\s*[:=]\s*["']?([a-zA-Z0-9_.-]{2,64})["']?/i,
    /\bTask\s*:\s*([a-zA-Z0-9_.-]{2,64})\b/,
    /\[(?:task[:\s]+)?([a-zA-Z0-9_.-]{2,64})\]/i,
    /\b(?:dual-track|dt)\s+start\s+([a-zA-Z0-9_.-]{2,64})\b/i,
  ];
  for (const re of patterns) {
    const m = re.exec(s);
    if (m && m[1]) return m[1];
  }
  return null;
}

export function readInheritedClaudeModel(home = os.homedir()) {
  if (process.env.CLAUDE_MODEL) return process.env.CLAUDE_MODEL.trim();
  try {
    const p = path.join(home, ".claude", "settings.json");
    if (fs.existsSync(p)) {
      const j = JSON.parse(fs.readFileSync(p, "utf8"));
      if (typeof j.model === "string" && j.model.trim()) return j.model.trim();
    }
  } catch { /* 무시 */ }
  return null;
}

export function readInheritedCodexDefaults(home = os.homedir()) {
  const out = { model: null, effort: null };
  try {
    const p = path.join(home, ".codex", "config.toml");
    if (!fs.existsSync(p)) return out;
    const txt = fs.readFileSync(p, "utf8");
    const m = /^\s*model\s*=\s*"([^"]+)"/m.exec(txt);
    if (m) out.model = m[1];
    const e = /^\s*model_reasoning_effort\s*=\s*"([^"]+)"/m.exec(txt);
    if (e) out.effort = e[1];
  } catch { /* 무시 */ }
  return out;
}

const CLAUDE_RANK = { fable: 40, opus: 30, sonnet: 20, haiku: 10 };

function parseClaudeRankAndVer(name) {
  const s = String(name || "").toLowerCase();
  const m = /\b(?:claude-)?(fable|opus|sonnet|haiku)(?:-(\d+(?:[.-]\d+)*))?/.exec(s);
  if (!m) return null;
  const rank = CLAUDE_RANK[m[1]] ?? 0;
  const ver = m[2] ? m[2].replace(/-/g, ".").split(".").map(n => Number(n) || 0) : null;
  return { rank, ver };
}

function cmpVerArr(a, b) {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const d = (a[i] || 0) - (b[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

function modelMatches(actual, expected) {
  if (!expected) return true;
  if (!actual) return false;
  // "opus[1m]" 의 대괄호는 컨텍스트 크기 표시라 모델 비교에서 뺀다.
  const a = String(actual).toLowerCase().replace(/\[[^\]]*\]$/, "");
  const e = String(expected).toLowerCase().replace(/\[[^\]]*\]$/, "");
  if (!a) return false;
  if (a === e || a.includes(e) || e.includes(a)) return true;
  // 산정 등급 이상 상위 Claude 모델(예: opus → claude-fable-5-2, 또는 같은 계열 상위 버전)은 허용한다.
  const ca = parseClaudeRankAndVer(a);
  const ce = parseClaudeRankAndVer(e);
  if (ca && ce) {
    if (ca.rank > ce.rank) return true;
    if (ca.rank === ce.rank && ca.ver && ce.ver && cmpVerArr(ca.ver, ce.ver) >= 0) return true;
  }
  return false;
}

function isDispatchCommand(cmd) {
  const s = String(cmd || "");
  return (
    /\bcodex\s+exec\b/i.test(s) ||
    /\borca\s+orchestration\s+worker-start\b/i.test(s) ||
    /\b(?:dual-track|dt)\s+start\b/i.test(s)
  );
}

/** 명령줄을 셸처럼 낱말로 나눈다(따옴표·역슬래시 처리). 따옴표가 닫히지 않으면 closed 가 false 다. */
function shellWords(cmd) {
  const words = [];
  let word = null, quote = "";
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (quote) {
      if (c === quote) quote = "";
      else if (c === "\\" && quote === '"' && /["\\]/.test(cmd[i + 1] ?? "")) word += cmd[++i];
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      word ??= "";
    } else if (/\s/.test(c)) {
      if (word !== null) words.push(word);
      word = null;
    } else if (c === "\\" && /["'\\\s]/.test(cmd[i + 1] ?? "")) {
      const next = cmd[++i];
      if (next !== "\n") word = (word ?? "") + next;   // 역슬래시 줄바꿈은 줄 잇기다
    } else word = (word ?? "") + c;
  }
  if (word !== null) words.push(word);
  return { words, closed: !quote };
}

/** 낱말 목록에서 옵션 값을 모두 찾는다("--x v" 와 "--x=v"). 값이 없으면 빈 문자열이다. */
function optionValues(words, name) {
  return words.flatMap((w, i) => w === name ? [words[i + 1] ?? ""] : w.startsWith(`${name}=`) ? [w.slice(name.length + 1)] : []);
}

function parseShellModelArgs(cmd) {
  const s = String(cmd || "");
  const m = /(?:^|\s)(?:--model|-m)(?:=|\s+)["']?([^\s"']+)["']?/.exec(s);
  const e = /(?:^|\s)(?:--effort|model_reasoning_effort)(?:=|\s+)["']?([^\s"']+)["']?/.exec(s);
  const a = /(?:^|\s)--agent(?:=|\s+)["']?([^\s"']+)["']?/.exec(s);
  return { model: m ? m[1] : null, effort: e ? e[1] : null, agent: a ? a[1].toLowerCase() : null };
}

/**
 * 훅 입력을 호스트 공통 형태로 정규화한다 (Claude/Codex snake_case + Antigravity toolCall camelCase).
 */
export function normalizeHookPayload(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  if (payload.toolCall && typeof payload.toolCall === "object") {
    const args = payload.toolCall.args && typeof payload.toolCall.args === "object" ? payload.toolCall.args : {};
    return {
      shape: "camel",
      tool: String(payload.toolCall.name ?? "").trim(),
      input: args,
      cwd: typeof payload.cwd === "string" && payload.cwd.trim()
        ? payload.cwd
        : (Array.isArray(payload.workspacePaths) ? payload.workspacePaths[0] : process.cwd()),
      inheritedModel: payload.inheritedModel ?? payload.modelName ?? null,
    };
  }
  const tool = String(payload.tool_name ?? payload.tool ?? "").trim();
  const input = payload.tool_input && typeof payload.tool_input === "object"
    ? payload.tool_input
    : (payload.input && typeof payload.input === "object" ? payload.input : null);
  return {
    shape: "snake",
    tool,
    input,
    cwd: typeof payload.cwd === "string" && payload.cwd.trim()
      ? payload.cwd
      : (payload.location?.directory || process.cwd()),
    inheritedModel: payload.inheritedModel ?? null,
  };
}

/**
 * stdin 입력 JSON의 형식·경로·고유 필드·실행 환경만으로 호스트를 자동 판정한다.
 * DOTSKILLS_HOST 환경변수나 payload.host 는 신뢰하지 않는다.
 * 판정이 애매하거나 형식·환경이 서로 모순되면 null 을 반환한다(fail-closed).
 */
export function inferHostFromPayload(payload, env = process.env) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;

  const hasCodexRuntimeEnv = Boolean(
    env?.CODEX_THREAD_ID ||
    env?.CODEX_SANDBOX ||
    env?.CODEX_CI ||
    env?.CODEX_MANAGED_BY_NPM ||
    env?.CODEX_MANAGED_PACKAGE_ROOT
  );
  const hasClaudeEnv = Boolean(env?.CLAUDECODE || env?.CLAUDE_CODE_ENTRYPOINT);

  // 1) Antigravity: camelCase toolCall 구조
  if (payload.toolCall && typeof payload.toolCall === "object") {
    if (payload.tool_name !== undefined || payload.tool_input !== undefined) return null;
    if (hasCodexRuntimeEnv || hasClaudeEnv) return null;
    if (typeof payload.transcriptPath === "string" && payload.transcriptPath.trim()) {
      if (!/(?:antigravity|(?:^|[\\/])agy-sessions(?:[\\/]|$))/i.test(payload.transcriptPath)) return null;
      return "antigravity";
    }
    if (payload.hookEventName !== undefined || payload.conversationId !== undefined || payload.modelName !== undefined) {
      return "antigravity";
    }
    return null;
  }

  // 2) Claude / Codex / Grok: snake_case tool_name + tool_input 구조
  if (typeof payload.tool_name === "string") {
    // Grok 은 모든 훅에 이 변수를 준다. 면제 대상이 아니므로 꾸며 넣어도 검사를 건너뛰지 못한다.
    if (env?.GROK_HOOK_EVENT) return "grok";
    if (payload.transcriptPath !== undefined || payload.conversationId !== undefined) return null;
    if (typeof payload.transcript_path === "string" && payload.transcript_path.trim()) {
      const tp = payload.transcript_path;
      const isClaude = /(?:^|[\\/])(?:\.claude|claude|claude-profiles)(?:[\\/]|$)/i.test(tp);
      const isCodex = /(?:^|[\\/])(?:\.codex|codex|codex-accounts)(?:[\\/]|$)/i.test(tp) || /[\\/]rollout-\d{4}-\d{2}-\d{2}T/i.test(tp);
      const isAgyPath = /(?:^|[\\/])(?:antigravity(?:-cli|-ide)?|agy-sessions)(?:[\\/]|$)/i.test(tp);
      if (isAgyPath && !isClaude && !isCodex) return null;
      if (isClaude && !isCodex) return hasCodexRuntimeEnv ? null : "claude";
      if (isCodex && !isClaude) return hasClaudeEnv ? null : "codex";
      // 경로만으로 호스트를 가릴 수 없으면 아래 고유 필드·실행 환경 단서로 이어진다
    }
    const hasCodexFields = (
      payload.approval_policy !== undefined ||
      payload.sandbox_policy !== undefined ||
      payload.sandbox_mode !== undefined ||
      payload.turn_id !== undefined ||
      payload.codex !== undefined
    );
    if (hasCodexFields) return hasClaudeEnv ? null : "codex";
    if (hasCodexRuntimeEnv && !hasClaudeEnv) return "codex";
    if (hasClaudeEnv && !hasCodexRuntimeEnv) return "claude";
    if (payload.permission_mode !== undefined && !hasCodexRuntimeEnv) return "claude";
    // transcript_path 도 고유 필드·실행 환경 단서도 없으면 Claude/Codex 구분 불가 -> 애매(차단)
    return null;
  }

  // 3) OpenCode execute.before: tool 문자열 + input 객체 (tool_name/toolCall 없음)
  if (typeof payload.tool === "string" && payload.input && typeof payload.input === "object") {
    if (payload.transcript_path !== undefined || payload.transcriptPath !== undefined) return null;
    return "opencode";
  }

  return null;
}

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

const EFFORT_RANK = { low: 1, medium: 2, high: 3, xhigh: 4, max: 5 };

function effortMatches(actual, expected, tier) {
  if (!expected || !actual) return true;
  const a = String(actual).trim().toLowerCase();
  const e = String(expected).trim().toLowerCase();
  if (a === e) return true;
  // 보안검수(security-audit)는 기본 high 이상(xhigh/max) 명시 상향을 허용한다.
  if (tier === "security-audit" && EFFORT_RANK[a] && EFFORT_RANK[e]) {
    return EFFORT_RANK[a] >= EFFORT_RANK[e];
  }
  return false;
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
