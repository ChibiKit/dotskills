/** map — 모듈 지도. 색인과 검색은 엔진이, 지도와 디스크의 대조는 modular-build 의 스크립트가 한다. */
import path from "node:path";
import { spawnSync } from "node:child_process";
import { engineFile, env, ROOT } from "./context.mjs";

export function map(args) {
  if (args[0] === "check") {
    const checked = spawnSync(process.execPath, [path.join(ROOT, "plugins", "modular-build", "scripts", "module-map.mjs"), ...args], { stdio: "inherit", windowsHide: true });
    if (checked.error) throw checked.error;
    return checked.status ?? 1;
  }
  const result = spawnSync(env.DOTSKILLS_ENGINE || engineFile, ["map", ...args], { stdio: "inherit", windowsHide: true });
  if (result.error?.code === "ENOENT" || result.status === 2) {
    console.error("If the map engine is missing or outdated, run dotskills install to install or update it.");
    return result.status ?? 1;
  }
  if (result.error) throw result.error;
  return result.status ?? 1;
}
