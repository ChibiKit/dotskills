#!/usr/bin/env node
/**
 * PreToolUse(Write|Edit|MultiEdit|NotebookEdit) — 하드코딩(비밀/토큰, 개인 PC 절대 경로 등)을 쓰기 전에 차단한다.
 * 어떤 예외 입력에도 크래시하지 않고, 정상 작업은 조용히 통과한다.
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

let inp = {};
try { inp = JSON.parse(raw) || {}; } catch { allow(); }
if (!inp || typeof inp !== "object" || Array.isArray(inp)) allow();

const inp0 = inp;
const isAgy = Boolean(inp0.toolCall && typeof inp0.toolCall === "object");

const here = path.dirname(fileURLToPath(import.meta.url));
const denyOut = (reason) => {
  const msg = String(reason || "쓰기 차단").slice(0, 2000);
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

// 1) Rust 우선 / Python 구현 차단 검사 (Claude · Codex · Antigravity 공통)
try {
  const pyGuard = await import(pathToFileURL(path.join(here, "..", "scripts", "py-guard.mjs")).href);
  const pyRes = pyGuard.checkPythonPolicy(inp0);
  if (pyRes?.deny) denyOut(pyRes.reason);
} catch { /* 모듈 로드 실패 시 아래 검사 계속 */ }

const data = isAgy
  ? (inp0.toolCall.args && typeof inp0.toolCall.args === "object" ? inp0.toolCall.args : {})
  : (inp0.tool_input && typeof inp0.tool_input === "object" ? inp0.tool_input : {});
const filePath = typeof data.file_path === "string"
  ? data.file_path
  : (typeof data.notebook_path === "string"
    ? data.notebook_path
    : (typeof data.TargetFile === "string" ? data.TargetFile : ""));
if (!filePath) allow();

const chunks = [];
if (typeof data.content === "string") chunks.push(data.content);
if (typeof data.CodeContent === "string") chunks.push(data.CodeContent);
if (typeof data.new_string === "string") chunks.push(data.new_string);
if (typeof data.ReplacementContent === "string") chunks.push(data.ReplacementContent);
if (Array.isArray(data.edits)) {
  for (const e of data.edits) if (typeof e?.new_string === "string") chunks.push(e.new_string);
}
if (Array.isArray(data.ReplacementChunks)) {
  for (const e of data.ReplacementChunks) if (typeof e?.ReplacementContent === "string") chunks.push(e.ReplacementContent);
}
const text = chunks.join("\n");
if (!text) allow();

let mod;
try {
  mod = await import(pathToFileURL(path.join(here, "..", "scripts", "hardcode-check.mjs")).href);
} catch { allow(); }

const hits = mod.findHardcoding(filePath, text);
if (!hits.length) allow();

const reason =
  `[하드코딩 금지 훅] ${path.basename(filePath)} 에서 하드코딩이 감지되어 쓰기를 차단했습니다.\n` +
  hits.map(h => `- ${h.line}줄 (${h.rule}): ${h.sample}`).join("\n") +
  `\n환경변수(process.env / os.environ / $env:), os.homedir(), 설정 파일, 또는 인자로 주입하십시오.`;

denyOut(reason);
