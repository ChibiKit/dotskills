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
if (!["bash", "powershell", "shell", "run_command"].includes(tool)) allow();

const here = path.dirname(fileURLToPath(import.meta.url));
let pyGuard;
try {
  pyGuard = await import(pathToFileURL(path.join(here, "..", "scripts", "py-guard.mjs")).href);
} catch { allow(); }

const res = pyGuard.checkPythonPolicy(inp);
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
