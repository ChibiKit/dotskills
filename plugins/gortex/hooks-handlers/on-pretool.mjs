#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  FULL_READ_LINE_CAP,
  countFileLines,
  findGitRoot,
  findGortexBin,
  gortexStateDir,
  isRepoTracked,
  isSourceFile,
} from "./gortex-env.mjs";

const isMain = process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

const READ_TOOLS = new Set(["read", "read_file", "view_file"]);
const SEARCH_TOOLS = new Set(["grep", "glob", "grep_search", "find_by_name"]);
const SHELL_TOOLS = new Set(["bash", "powershell", "shell", "shell_command", "exec_command", "run_command"]);

function extractTool(inp) {
  if (!inp || typeof inp !== "object" || Array.isArray(inp)) return null;
  if (inp.toolCall && typeof inp.toolCall === "object") {
    return {
      host: "antigravity",
      name: typeof inp.toolCall.name === "string" ? inp.toolCall.name : "",
      args: inp.toolCall.args && typeof inp.toolCall.args === "object" ? inp.toolCall.args : {},
      sessionId: typeof inp.conversationId === "string" ? inp.conversationId : "",
      cwd: typeof inp.cwd === "string" ? inp.cwd : (Array.isArray(inp.workspacePaths) ? inp.workspacePaths[0] : ""),
    };
  }
  if (typeof inp.tool_name === "string") {
    return {
      host: "claude",
      name: inp.tool_name,
      args: inp.tool_input && typeof inp.tool_input === "object" ? inp.tool_input : {},
      sessionId: typeof inp.session_id === "string" ? inp.session_id : "",
      cwd: typeof inp.cwd === "string" ? inp.cwd : "",
    };
  }
  return null;
}

function hasReadBounds(args) {
  return args.StartLine != null || args.EndLine != null ||
    args.start_line != null || args.end_line != null ||
    args.offset != null || args.limit != null || args.ByteOffset != null;
}

function resolveTargetPath(rawPath, cwd) {
  if (typeof rawPath !== "string" || !rawPath.trim()) return null;
  return path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(cwd || process.cwd(), rawPath);
}

/**
 * 셸 명령에서 파이프나 줄 제한 없이 >400줄 소스 파일을 통째로 출력하는 경우만 잡는다.
 */
function findUnboundedShellDump(cmd) {
  if (typeof cmd !== "string" || !cmd.trim()) return null;
  if (/[|;&>]/.test(cmd) || /\r?\n/.test(cmd)) return null;
  const trimmed = cmd.trim();
  const m = /^(?:cat|type|Get-Content|gc)\s+(?:"([^"]+)"|'([^']+)'|(\S+))\s*$/i.exec(trimmed);
  if (!m) return null;
  return m[1] || m[2] || m[3] || null;
}

function markNudged(sessionId, opts) {
  if (!sessionId) return false;
  try {
    const dir = gortexStateDir(opts);
    const safe = sessionId.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
    const flag = path.join(dir, `nudge-${safe}.flag`);
    if (fs.existsSync(flag)) return false;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(flag, "1");
    return true;
  } catch {
    return false;
  }
}

function formatDecision(host, kind, message) {
  if (host === "antigravity") {
    if (kind === "deny") return JSON.stringify({ decision: "deny", reason: message });
    return JSON.stringify({ decision: "allow" });
  }
  if (kind === "deny") {
    return JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: message,
      },
    });
  }
  if (kind === "advise") {
    return JSON.stringify({
      hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: message },
      suppressOutput: true,
    });
  }
  return "";
}

export function evaluatePreTool(inp, opts = {}) {
  const env = opts.env || process.env;
  const call = extractTool(inp);
  if (!call || !call.name) return "";
  if (env.DOTSKILLS_SKIP_GORTEX === "1" || env.DOTSKILLS_GORTEX_ENFORCE === "off" || env.DOTSKILLS_SKILL_ROUTE === "off") {
    return formatDecision(call.host, "allow", "");
  }

  const gortexBin = opts.gortexBin !== undefined ? opts.gortexBin : findGortexBin({ env, home: opts.home });
  const repoRoot = call.cwd ? findGitRoot(call.cwd) : null;
  const tracked = Boolean(gortexBin && repoRoot && isRepoTracked(repoRoot, { env, home: opts.home }));
  if (!tracked) return formatDecision(call.host, "allow", "");

  const tool = call.name.toLowerCase();
  if (READ_TOOLS.has(tool) && !hasReadBounds(call.args)) {
    const target = resolveTargetPath(call.args.Path ?? call.args.file_path ?? call.args.path, call.cwd);
    if (target && isSourceFile(target)) {
      const lines = countFileLines(target);
      if (lines !== null && lines > FULL_READ_LINE_CAP) {
        const rel = path.relative(repoRoot, target).split(path.sep).join("/") || path.basename(target);
        return formatDecision(
          call.host,
          "deny",
          `${rel} 파일은 ${lines}줄(${FULL_READ_LINE_CAP}줄 초과)입니다. 전체를 통째로 읽지 말고 Gortex(explore/analyze 또는 gortex query symbol)로 위치를 먼저 찾은 뒤 줄 범위(StartLine/EndLine 또는 offset/limit)로 필요한 부분만 읽으십시오.`,
        );
      }
    }
  }

  if (SHELL_TOOLS.has(tool)) {
    const dumped = findUnboundedShellDump(call.args.CommandLine ?? call.args.command ?? call.args.cmd);
    const target = resolveTargetPath(dumped, call.cwd);
    if (target && isSourceFile(target)) {
      const lines = countFileLines(target);
      if (lines !== null && lines > FULL_READ_LINE_CAP) {
        const rel = path.relative(repoRoot, target).split(path.sep).join("/") || path.basename(target);
        return formatDecision(
          call.host,
          "deny",
          `${rel} 파일은 ${lines}줄입니다. 셸로 전체 파일을 출력하지 말고 Gortex(explore/analyze 또는 gortex query) 또는 줄 범위 읽기를 사용하십시오.`,
        );
      }
    }
  }

  if (SEARCH_TOOLS.has(tool) && call.host !== "antigravity" && markNudged(call.sessionId, { env, home: opts.home })) {
    return formatDecision(
      call.host,
      "advise",
      "Gortex 참고: 심볼·호출자·타입 정의 추적은 grep/glob 대신 Gortex(explore / analyze / gortex query callers)를 먼저 쓰는 편이 빠르고 정확합니다. 리터럴 문자열·에러 코드·설정 키 검색은 그대로 진행하십시오.",
    );
  }

  return formatDecision(call.host, "allow", "");
}

if (isMain && process.env.DOTSKILLS_SKIP_HOOKS !== "1") {
  const exitQuiet = () => process.exit(0);
  process.on("uncaughtException", exitQuiet);
  let raw = "";
  try {
    raw = await new Promise(resolve => {
      let buf = "";
      process.stdin.setEncoding("utf8");   // 청크 경계에 걸린 한글 경로가 깨지지 않게 한다
      process.stdin.on("data", chunk => { buf += chunk; });
      process.stdin.on("end", () => resolve(buf));
      process.stdin.on("error", () => resolve(""));
    });
  } catch { exitQuiet(); }

  let inp = null;
  try { inp = JSON.parse(raw); } catch { inp = null; }
  try {
    const out = evaluatePreTool(inp);
    if (out) process.stdout.write(out);
  } catch { /* fail-open */ }
}
