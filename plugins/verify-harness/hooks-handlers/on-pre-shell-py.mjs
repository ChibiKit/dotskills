#!/usr/bin/env node
/**
 * PreToolUse(Bash|PowerShell|shell|run_command) — 셸을 통한 .py 파일 작성·인라인 Python 구현을 차단한다.
 */
import fs from "node:fs";
import { pathToFileURL } from "node:url";

// shortcut: 정적으로 읽히는 단일 쓰기만 검사한다. 복합 명령은 셸별 구문 분석기가 필요하다.
function literalWrite(command) {
  if (typeof command !== "string") return;
  const word = String.raw`(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"'|;&<>]+)`;
  const unquote = value => /^["']/.test(value) ? value.slice(1, -1) : value;
  const match = pattern => new RegExp("^" + pattern + "$", "i").exec(command.trim());
  const hereDoc = match("cat\\s+>>?\\s*(" + word + ")\\s*<<\\s*['\"]?(\\w+)['\"]?\\r?\\n([\\s\\S]*?)\\r?\\n\\2");
  if (hereDoc) return [unquote(hereDoc[1]), hereDoc[3]];
  const file = "(?:(?:-LiteralPath|-Path|-FilePath)\\s+)?(" + word + ")";
  const set = match("(?:Set|Add)-Content\\s+" + file + "\\s+(?:-Value\\s+)?(" + word + ")");
  if (set) return [unquote(set[1]), unquote(set[2])];
  const output = match("(?:(?:echo|Write-Output|printf(?:\\s+['\"]?%s['\"]?)?)\\s+)?(" + word +
    ")\\s*(?:>>?\\s*|\\|\\s*(?:tee(?:\\s+-a)?|Out-File|Set-Content|Add-Content)\\s+)" + file);
  if (output && (/^(?:echo|Write-Output|printf)\s/i.test(command.trim()) || /^["']/.test(output[1]))) {
    return [unquote(output[2]), unquote(output[1])];
  }
}

const SHELLS = ["bash", "powershell", "shell", "shell_command", "exec_command", "run_command"];

/** 막을 때만 출력을 돌려준다. hook-bridge 는 이 함수를 직접 부른다. */
export async function handle(inp) {
  if (!inp || typeof inp !== "object" || Array.isArray(inp)) return null;
  const isAgy = Boolean(inp.toolCall && typeof inp.toolCall === "object");
  if (!SHELLS.includes(String(isAgy ? inp.toolCall.name : (inp.tool_name ?? inp.tool ?? "")).trim().toLowerCase())) return null;

  const { checkPythonPolicy } = await import("../scripts/py-guard.mjs");
  let res = checkPythonPolicy(inp);
  const args = inp.toolCall?.args ?? inp.tool_input ?? inp.input;
  const write = literalWrite(args?.command ?? args?.cmd ?? args?.CommandLine);
  if (!res?.deny && write) {
    const [file_path, content] = write;
    res = checkPythonPolicy({ cwd: inp.cwd, location: inp.location, tool_name: "Write", tool_input: { file_path } });
    if (!res?.deny) {
      const { findHardcoding } = await import("../scripts/hardcode-check.mjs");
      const hits = findHardcoding(file_path, content);
      if (hits.length) res = { deny: true, reason: "[하드코딩 금지 훅] " + hits.map(h => h.rule).join(", ") };
    }
  }
  if (!res?.deny) return null;
  const msg = String(res.reason || "Python 구현 차단").slice(0, 2000);
  return isAgy ? { decision: "deny", reason: msg }
    : { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: msg } };
}

const isMain = () => { try { return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href; } catch { return false; } };
if (isMain() && process.env.DOTSKILLS_SKIP_HOOKS !== "1") {
  let output = null;
  try { output = await handle(JSON.parse(fs.readFileSync(0, "utf8"))); } catch { /* 훅 오류로 도구 호출을 막지 않는다. */ }
  if (output) process.stdout.write(`${JSON.stringify(output)}\n`);
}
