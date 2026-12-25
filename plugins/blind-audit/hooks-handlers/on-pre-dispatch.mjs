#!/usr/bin/env node
/**
 * PreToolUse(Bash|shell|run_command) — blind-audit 7대 관문 검사.
 * - audit-profile.json 이 없거나 active !== true 면 즉시 통과한다.
 * - 백지 워커 세션이면 즉시 통과한다.
 */
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const allow = () => { process.exit(0); };
const deny = (reason, isAgy) => {
  const msg = String(reason || "blind-audit 가드 차단").slice(0, 2000);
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
  process.exit(0);
};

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

const tool = String(inp.toolCall?.name ?? inp.tool_name ?? inp.tool ?? "").trim().toLowerCase();
if (!["bash", "shell", "run_command", "powershell", "pwsh"].includes(tool)) allow();

const isAgyOut = Boolean(inp.toolCall && !inp.tool_name);
const here = path.dirname(fileURLToPath(import.meta.url));
let gates;
try {
  gates = await import(pathToFileURL(path.join(here, "..", "scripts", "gates.mjs")).href);
} catch (e) {
  deny(`[blind-audit 오류] 검사 모듈 로드 실패: ${e?.message || e}`, isAgyOut);
}

try {
  const res = gates.checkBlindAuditGates(inp);
  if (res?.deny) deny(res.reason, isAgyOut);
} catch (e) {
  deny(`[blind-audit 오류] 검사 실행 실패: ${e?.message || e}`, isAgyOut);
}
