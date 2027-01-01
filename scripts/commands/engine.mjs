/** engine — Rust 엔진의 하위 명령을 그대로 부른다. 입출력과 종료 코드를 이어 준다. */
import { spawnSync } from "node:child_process";
import { engineFile, env } from "./context.mjs";

export function runEngine(command, args) {
  const result = spawnSync(env.DOTSKILLS_ENGINE || engineFile, [command, ...args], { stdio: "inherit", windowsHide: true });
  if (result.error?.code === "ENOENT" || result.status === 2) {
    console.error(`If the ${command} engine is missing or outdated, run dotskills install to install or update it.`);
    return result.status ?? 1;
  }
  if (result.error) throw result.error;
  return result.status ?? 1;
}

/** hub — 명세·이슈·소유권·증거를 한 파일에 두는 작업 허브. */
export const hub = (args) => runEngine("hub", args);
