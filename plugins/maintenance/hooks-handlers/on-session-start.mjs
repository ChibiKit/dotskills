import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

function startCleanup(env) {
  if (env.DOTSKILLS_TMP_CLEAN === "0" || env.DUALTRACK_CODEX === "1") return;

  try {
    const input = JSON.parse(fs.readFileSync(0, "utf8"));
    if (input?.hook_event_name !== "SessionStart") return;

    const home = env.DOTSKILLS_HOME || path.join(env.USERPROFILE || env.HOME || os.homedir(), ".dotskills");
    const bin = env.DOTSKILLS_BIN || path.join(home, "bin", process.platform === "win32" ? "dotskills.exe" : "dotskills");
    if (!fs.statSync(bin).isFile()) return;

    const script = /\.(?:js|mjs|cjs)$/i.test(bin);
    const args = [...(script ? [bin] : []), "tmp-clean", "--auto"];
    const child = spawn(script ? process.execPath : bin, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.on("error", () => {});
    child.unref();
  } catch { /* 잘못된 입력이나 실행 실패는 세션 시작을 막지 않는다. */ }
}

startCleanup(process.env);
