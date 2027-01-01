#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { cooling, daemonConfig } from "../scripts/watchdog.mjs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { findGortexBin, findGitRoot, isRepoTracked } from "./gortex-env.mjs";

const isMain = process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

function formatReply(isAntigravity, message) {
  if (!message) return isAntigravity ? "{}" : JSON.stringify({ suppressOutput: true });
  if (isAntigravity) {
    return JSON.stringify({
      injectSteps: [{ systemMessage: { systemMessage: message } }],
    });
  }
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: message },
    suppressOutput: true,
  });
}

function startBackgroundTrack(gortexBin, repoRoot, tracked, env, launch = spawn) {
  if (env.DOTSKILLS_GORTEX_NO_SPAWN === "1") return;
  try {
    const check = !tracked || !cooling(env);
    const { cliEnv, startArgs, root } = daemonConfig(env);
    if (!check && fs.existsSync(path.join(root, "watchdog.lock"))) return;
    const child = launch(check ? process.execPath : gortexBin, check
      ? [fileURLToPath(new URL("../scripts/watchdog.mjs", import.meta.url)), ...(tracked ? [] : ["--track", repoRoot])]
      : startArgs, {
      cwd: repoRoot, env: { ...cliEnv, DOTSKILLS_GORTEX_BIN: gortexBin },
      detached: true, stdio: "ignore", windowsHide: true,
    });
    child.on("error", () => {});
    child.unref();
  } catch { /* 훅은 세션 시작을 막지 않는다 */ }
}

export function handleSessionStart(inp, opts = {}) {
  const env = opts.env || process.env;
  const isAntigravity = Boolean(
    inp && typeof inp === "object" && ("conversationId" in inp || "workspacePaths" in inp || "artifactDirectoryPath" in inp)
  );
  if (env.DOTSKILLS_SKIP_GORTEX === "1" || env.DOTSKILLS_SKILL_ROUTE === "off" || env.DOTSKILLS_TEST_TMP) {
    return formatReply(isAntigravity, null);
  }
  const gortexBin = opts.gortexBin !== undefined ? opts.gortexBin : findGortexBin({ env, home: opts.home });
  const rawCwd = typeof inp?.cwd === "string"
    ? inp.cwd
    : (Array.isArray(inp?.workspacePaths) && typeof inp.workspacePaths[0] === "string" ? inp.workspacePaths[0] : null);
  const repoRoot = rawCwd ? findGitRoot(rawCwd) : null;
  if (!gortexBin || !repoRoot) return formatReply(isAntigravity, null);

  const tracked = isRepoTracked(repoRoot, { env, home: opts.home });
  const autoTrack = env.DOTSKILLS_GORTEX_AUTO_TRACK !== "0";
  if (tracked || autoTrack) {
    startBackgroundTrack(gortexBin, repoRoot, tracked, env, opts.spawn);
  }

  const name = path.basename(repoRoot);
  const msg = tracked
    ? `<gortex>저장소(${name})가 Gortex 코드 그래프에 연결돼 있습니다. 심볼·호출자·영향 범위 파악에는 전체 파일 통읽기 대신 Gortex MCP(explore/analyze/change) 또는 gortex query 를 먼저 쓰고, 400줄 이상 파일은 필요한 줄 범위만 읽으십시오.</gortex>`
    : `<gortex>새 저장소(${name})를 Gortex 백그라운드 추적에 등록했습니다. 색인이 완료되면 Gortex MCP(explore/analyze)로 심볼과 호출 관계를 조회하십시오.</gortex>`;
  return formatReply(isAntigravity, msg);
}

/** hook-bridge 는 이 함수를 직접 부른다. */
export const handle = (input) => JSON.parse(handleSessionStart(input));

if (isMain && process.env.DOTSKILLS_SKIP_HOOKS !== "1") {
  const quiet = () => { try { process.stdout.write("{}"); } catch {} process.exit(0); };
  process.on("uncaughtException", quiet);
  let raw = "";
  try {
    raw = await new Promise(resolve => {
      let buf = "";
      process.stdin.on("data", chunk => { buf += chunk; });
      process.stdin.on("end", () => resolve(buf));
      process.stdin.on("error", () => resolve(""));
    });
  } catch { quiet(); }

  let inp = {};
  try { inp = JSON.parse(raw) || {}; } catch { inp = {}; }
  try {
    process.stdout.write(handleSessionStart(inp));
  } catch {
    quiet();
  }
}
