#!/usr/bin/env node
/**
 * PreToolUse(Bash|shell|run_command) — blind-audit 7대 관문 검사.
 * - audit-profile.json 이 없거나 active !== true 면 즉시 통과한다.
 * - 백지 워커 세션이면 즉시 통과한다.
 */
import fs from "node:fs";
import { pathToFileURL } from "node:url";

const TOOLS = ["bash", "shell", "run_command", "powershell", "pwsh"];
const deny = (reason, isAgy) => {
  const msg = String(reason || "blind-audit 가드 차단").slice(0, 2000);
  return isAgy ? { decision: "deny", reason: msg }
    : { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: msg } };
};
const toolOf = (inp) => String(inp?.toolCall?.name ?? inp?.tool_name ?? inp?.tool ?? "").trim().toLowerCase();

/** 막을 때만 출력을 돌려준다. hook-bridge 는 이 함수를 직접 부른다. */
export async function handle(inp) {
  if (!inp || typeof inp !== "object" || Array.isArray(inp) || !TOOLS.includes(toolOf(inp))) return null;
  const isAgyOut = Boolean(inp.toolCall && !inp.tool_name);
  let gates;
  try { gates = await import("../scripts/gates.mjs"); } catch (e) {
    return deny(`[blind-audit 오류] 검사 모듈 로드 실패: ${e?.message || e}`, isAgyOut);
  }
  try {
    const res = gates.checkBlindAuditGates(inp);
    return res?.deny ? deny(res.reason, isAgyOut) : null;
  } catch (e) {
    return deny(`[blind-audit 오류] 검사 실행 실패: ${e?.message || e}`, isAgyOut);
  }
}

const isMain = () => { try { return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href; } catch { return false; } };
if (isMain() && process.env.DOTSKILLS_SKIP_HOOKS !== "1") {
  let output = null;
  try { output = await handle(JSON.parse(fs.readFileSync(0, "utf8"))); } catch { /* 훅 오류로 도구 호출을 막지 않는다. */ }
  if (output) process.stdout.write(`${JSON.stringify(output)}\n`);
}
