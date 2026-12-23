#!/usr/bin/env node
/**
 * PreToolUse(Agent|Task|Bash) — 구현·검수 작업 띄우기 전 난이도 산정 기록(tierRecord)을 강제 확인한다.
 * - 비대상 도구/빈 입력은 조용히 통과한다.
 * - 대상 도구인데 기록·설정·모듈에 오류가 나면 fail-closed 로 차단한다.
 */
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const allow = () => { process.exit(0); };
const deny = (reason, isAgy) => {
  const msg = String(reason || "난이도 가드 차단").slice(0, 2000);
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
if (!["agent", "task", "bash", "shell", "run_command"].includes(tool)) allow();

const isAgyOut = Boolean(inp.toolCall && !inp.tool_name);
const here = path.dirname(fileURLToPath(import.meta.url));
let guard;
try {
  guard = await import(pathToFileURL(path.join(here, "..", "scripts", "tier-guard.mjs")).href);
} catch (e) {
  deny(`[난이도 가드 오류] 검사 모듈 로드 실패: ${e?.message || e}`, isAgyOut);
}

try {
  const res = guard.checkToolDispatch(inp);
  if (res?.deny) deny(res.reason, isAgyOut);
} catch (e) {
  deny(`[난이도 가드 오류] 검사 실행 실패: ${e?.message || e}`, isAgyOut);
}
