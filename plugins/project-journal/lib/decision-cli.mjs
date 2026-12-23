/** decision-cli — 결정 기억(dm.mjs)의 자리를 찾아 요약과 자동 백업을 돌린다. 훅마다 따로 찾으면 한쪽만 고치게 되어 한 곳에 둔다. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SIBLING = fileURLToPath(new URL("../../decision-memory/scripts/dm.mjs", import.meta.url));
const isFile = (file) => { try { return fs.statSync(file).isFile(); } catch { return false; } };
const dataDir = (env) => path.join(env.DOTSKILLS_HOME || path.join(os.homedir(), ".dotskills"), "decision-memory");

/** DM_CLI > 저장소의 옆 폴더 > 설치기가 놓는 <DOTSKILLS_HOME>/decision-memory. DM_CLI 를 주면 다른 곳은 보지 않는다. 없으면 null. */
export function resolveDecisionCli(env = process.env) {
  const candidates = env.DM_CLI ? [env.DM_CLI] : [SIBLING, path.join(dataDir(env), "scripts", "dm.mjs")];
  return candidates.find(isFile) ?? null;
}

/** 세션 시작·압축 뒤에 넣을 결정 요약(2KB 이하). 기록이 없거나 실패하면 null. */
export function decisionBrief(cwd, env = process.env) {
  const cli = resolveDecisionCli(env);
  if (!cli) return null;
  const result = spawnSync(process.execPath, [cli, "brief", "--cwd", cwd, "--max-bytes", "2048"], {
    env, encoding: "utf8", timeout: 2000, maxBuffer: 65536, windowsHide: true,
  });
  const valid = !result.error && result.status === 0 && result.stdout.startsWith("## 결정 기억") && Buffer.byteLength(result.stdout, "utf8") <= 2048;
  return valid ? result.stdout : null;
}

/** 백업할 DB 가 있으면 백업을 따로 띄운다. 어느 DB 를 언제 백업할지는 dm-maintain 이 정한다. 실패해도 세션 시작을 막지 않는다. */
export function startDecisionBackup(env = process.env) {
  try {
    const present = env.DM_DB ? isFile(env.DM_DB) : fs.readdirSync(dataDir(env)).some((name) => /\.db$/i.test(name));
    const cli = present && resolveDecisionCli(env), maintain = cli && path.join(path.dirname(cli), "dm-maintain.mjs");
    if (!maintain || !isFile(maintain)) return;
    const child = spawn(process.execPath, [maintain, "backup"], { env, detached: true, stdio: "ignore", windowsHide: true });
    child.on("error", () => {});
    child.unref();
  } catch { /* 백업은 세션 시작을 방해하지 않는다 */ }
}
