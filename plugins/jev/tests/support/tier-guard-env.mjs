/** tier-guard 시험들이 함께 쓰는 환경·가짜 서버·도우미. */
import "./isolate.mjs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { hostlessEnv } from "../../../../scripts/lib/hostless-env.mjs";

process.env.JEV_MODEL_AUTO_REFRESH = "0";   // 시험이 실제 공급자의 모델 목록을 조회하지 않게 한다
// 시험을 띄운 호스트의 표시가 남으면 호스트 자동 판정이 달라진다.
const hostless = hostlessEnv();
for (const key of Object.keys(process.env)) if (!(key in hostless)) delete process.env[key];
const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOOK = path.resolve(HERE, "..", "..", "hooks-handlers", "on-pre-dispatch.mjs");
const JEV_CLI = path.resolve(HERE, "..", "..", "scripts", "jev.mjs");

function runHook(payload, env) {
  return spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify(payload),
    env,
    encoding: "utf8",
  });
}

export { HOOK, JEV_CLI, runHook };
