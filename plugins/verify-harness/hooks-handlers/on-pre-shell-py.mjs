#!/usr/bin/env node
/**
 * PreToolUse(Bash|PowerShell|shell|run_command) — 셸을 통한 .py 파일 작성·인라인 Python 구현을 차단한다.
 */
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const allow = () => { process.exit(0); };
process.on("uncaughtException", allow);

let raw = "";
try {
  raw = await new Promise(r => {
    let s = "";
    process.stdin.on("data", c => s += c);
    process.stdin.on("end", () => r(s));
    process.stdin.on("error", () => r(""));
  });
} catch { allow(); }

let inp = null;
try { inp = JSON.parse(raw || "null"); } catch { allow(); }
if (!inp || typeof inp !== "object" || Array.isArray(inp)) allow();

const isAgy = Boolean(inp.toolCall && typeof inp.toolCall === "object");
const tool = String(isAgy ? inp.toolCall.name : (inp.tool_name ?? inp.tool ?? "")).trim().toLowerCase();
if (!["bash", "powershell", "shell", "shell_command", "exec_command", "run_command"].includes(tool)) allow();

const here = path.dirname(fileURLToPath(import.meta.url));
let pyGuard;
try {
  pyGuard = await import(pathToFileURL(path.join(here, "..", "scripts", "py-guard.mjs")).href);
} catch { allow(); }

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

let res = pyGuard.checkPythonPolicy(inp);
const args = inp.toolCall?.args ?? inp.tool_input ?? inp.input;
const write = literalWrite(args?.command ?? args?.cmd ?? args?.CommandLine);
if (!res?.deny && write) {
  const [file_path, content] = write;
  res = pyGuard.checkPythonPolicy({ cwd: inp.cwd, location: inp.location, tool_name: "Write", tool_input: { file_path } });
  if (!res?.deny) {
    const { findHardcoding } = await import("../scripts/hardcode-check.mjs");
    const hits = findHardcoding(file_path, content);
    if (hits.length) res = { deny: true, reason: "[하드코딩 금지 훅] " + hits.map(h => h.rule).join(", ") };
  }
}
if (!res?.deny) allow();

const msg = String(res.reason || "Python 구현 차단").slice(0, 2000);
if (isAgy) {
  process.stdout.write(JSON.stringify({ decision: "deny", reason: msg }) + "\n");
} else {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: msg,
    },
  }) + "\n");
}
