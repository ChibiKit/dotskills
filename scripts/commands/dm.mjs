/** dm — 결정 기억의 CLI 를 그대로 부른다. 도움말과 종료 코드도 그쪽이 정한다. */
import path from "node:path";
import { spawnSync } from "node:child_process";
import { ROOT } from "./context.mjs";

export function dm(args) {
  const { error, status } = spawnSync(process.execPath, [path.join(ROOT, "plugins", "decision-memory", "scripts", "dm.mjs"), ...args], { stdio: "inherit", windowsHide: true });
  if (error) throw error;
  return status ?? 1;
}
