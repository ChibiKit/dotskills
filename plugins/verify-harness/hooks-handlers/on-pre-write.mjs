#!/usr/bin/env node
/**
 * PreToolUse(Claude·Codex·Antigravity 파일 쓰기) — 하드코딩(비밀/토큰, 개인 PC 절대 경로 등)을 쓰기 전에 차단한다.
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

const isPatch = String(inp.tool_name ?? inp.tool ?? "").trim().toLowerCase() === "apply_patch";
const input = inp.tool_input ?? inp.input;
const inp0 = isPatch && typeof input === "string" ? { ...inp, tool_input: { command: input } } : inp;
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

function* patchWrites(patch) {
  let filePath = "";
  let added = [];
  let beforeHunk = false;
  for (const line of patch.split(/\r?\n/)) {
    const header = /^\*\*\* (?:Add File|Update File|Move to): (.+)$/.exec(line);
    if (header || line.startsWith("*** Delete File:") || line === "*** End Patch") {
      if (filePath && added.length) yield [filePath, added.join("\n")];
      filePath = header?.[1].trim() ?? "";
      added = [];
      beforeHunk = line.startsWith("*** Update File:") || line.startsWith("*** Move to:");
    } else if (line.startsWith("@@")) {
      beforeHunk = false;
    } else if (filePath && line.startsWith("+") && !(beforeHunk && /^\+\+\+\s/.test(line))) {
      beforeHunk = false;
      added.push(line.slice(1));
    }
  }
  if (filePath && added.length) yield [filePath, added.join("\n")];
}

function* writes(data) {
  if (!data || typeof data !== "object") return;
  if (isPatch) {
    for (const patch of [data.command, data.patch, data.patchText, data.input]) {
      if (typeof patch === "string") yield* patchWrites(patch);
    }
    return;
  }
  const filePath = [data.file_path, data.filePath, data.path, data.target_file, data.notebook_path, data.target_notebook, data.TargetFile, data.Path]
    .find(p => typeof p === "string" && p.trim());
  if (!filePath) return;
  const chunks = [data.content, data.contents, data.new_source, data.newString, data.CodeContent, data.new_string, data.ReplacementContent,
    data.Content, data.Replacement];
  for (const [edits, key] of [[data.edits, "newString"], [data.edits, "new_string"], [data.ReplacementChunks, "ReplacementContent"], [data.Edits, "Replacement"]]) {
    if (Array.isArray(edits)) for (const edit of edits) chunks.push(edit?.[key]);
  }
  yield [filePath, chunks.filter(c => typeof c === "string").join("\n")];
}

let mod;
try {
  mod = await import(pathToFileURL(path.join(here, "..", "scripts", "hardcode-check.mjs")).href);
} catch { allow(); }

for (const [filePath, text] of writes(isAgy ? inp0.toolCall.args : inp0.tool_input ?? inp0.input)) {
  const hits = mod.findHardcoding(filePath, text);
  if (!hits.length) continue;

  const reason =
    `[하드코딩 금지 훅] ${path.basename(filePath)} 에서 하드코딩이 감지되어 쓰기를 차단했습니다.\n` +
    hits.map(h => `- ${h.line}줄 (${h.rule}): ${h.sample}`).join("\n") +
    `\n환경변수(process.env / os.environ / $env:), os.homedir(), 설정 파일, 또는 인자로 주입하십시오.`;

  denyOut(reason);
}
