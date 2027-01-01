#!/usr/bin/env node
/**
 * PreToolUse(opencode 실행) / PostToolUse(opencode.json 수정) — 원격 모델·최대 컨텍스트 길이를 자동 동기화한다.
 * 관련 없는 명령·파일에서는 즉시 exit 0 으로 통과하며, 예외 시에도 fail-open 으로 툴 실행을 막지 않는다.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const allow = () => { process.exit(0); };
process.on("uncaughtException", allow);
if (process.env.DOTSKILLS_SKIP_HOOKS === "1") allow();

let raw = "";
try {
  raw = await new Promise((resolve) => {
    let s = "";
    process.stdin.on("data", (c) => (s += c));
    process.stdin.on("end", () => resolve(s));
    process.stdin.on("error", () => resolve(""));
  });
} catch {
  allow();
}

let inp = {};
try { inp = JSON.parse(raw) || {}; } catch { allow(); }
if (!inp || typeof inp !== "object" || Array.isArray(inp)) allow();

const isAgy = Boolean(inp.toolCall && typeof inp.toolCall === "object");
const args = isAgy
  ? (inp.toolCall.args && typeof inp.toolCall.args === "object" ? inp.toolCall.args : {})
  : (inp.tool_input && typeof inp.tool_input === "object" ? inp.tool_input : {});

const isPatch = (inp.tool_name ?? inp.tool) === "apply_patch";
const patch = isPatch ? (typeof inp.tool_input === "string" ? inp.tool_input : args.command ?? args.patch ?? args.patchText ?? args.input) : "";
const cmd = isPatch ? "" : String(args.command ?? args.CommandLine ?? args.cmd ?? "");
const filePath = String(args.file_path ?? args.filePath ?? args.Path ?? args.TargetFile ?? args.target_file ?? args.path ?? "");

const isOpencodeLaunch = Boolean(cmd && /(?:^|\s|["'\\/])opencode(?:\.exe)?(?:\s|["']|$)/i.test(cmd));
const isOpencodeConfigEdit = Boolean(filePath && /(?:^|[\\/])opencode\.json$/i.test(filePath.trim()));

const patchesConfig = typeof patch === "string" && /^\*\*\* (?:Add File|Update File|Move to): (?:.*[\\/])?opencode\.json\s*$/im.test(patch);
if (!isOpencodeLaunch && !isOpencodeConfigEdit && !patchesConfig) {
  allow();
}

try {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dotHome = process.env.DOTSKILLS_HOME || path.join(os.homedir(), ".dotskills");
  const candidates = [
    path.join(dotHome, "hooks", "opencode-models-sync.mjs"),
    path.resolve(here, "..", "..", "..", "scripts", "lib", "opencode-models-sync.mjs"),
  ];
  const syncPath = candidates.find((p) => fs.existsSync(p));
  if (syncPath) {
    const mod = await import(pathToFileURL(syncPath).href);
    if (typeof mod.syncOpenCodeProviderModels === "function") {
      await mod.syncOpenCodeProviderModels({ timeoutMs: 3000 });
    }
  }
} catch {
  /* fail-open */
}

allow();
