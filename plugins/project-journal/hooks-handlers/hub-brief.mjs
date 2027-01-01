/** 허브를 시작한 작업 트리에서만 엔진을 부른다. hub.sqlite 가 없으면 파일 하나를 확인하고 끝난다. */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";

/** 제약은 예산을 넘어도 모두 오므로 넉넉히 둔다. 넘치면 ENOBUFS 로 브리프 전체를 잃는다. */
const MAX_BUFFER = 16 * 1024 * 1024;

/** 양의 정수가 아니면 없는 것으로 본다. */
const positive = (...values) => values.map(Number).find((value) => Number.isSafeInteger(value) && value > 0);

/** 예산에 쓸 값. 환경변수가 먼저고, 크기는 훅 입력의 `context_window` 나 모델 이름 끝의 `[1m]` 으로도 안다. 모르면 적지 않는다. */
function budgetFlags(input, env) {
  const size = (value) => (value && typeof value === "object" ? value.context_window_size ?? value.size : value);
  const model = input?.model;
  const [, count, unit] = /\[(\d+)([km])\]$/i.exec(typeof model === "string" ? model : model?.id ?? "") ?? [];
  const named = count && count * (unit.toLowerCase() === "m" ? 1_000_000 : 1_000);
  const window = positive(env.DOTSKILLS_CONTEXT_WINDOW, size(input?.context_window), size(input?.contextWindow), size(model?.context_window), named);
  // 정규 십진수만 그대로 넘긴다. 지수 표기와 범위 판정은 원문 환경 변수를 읽는 엔진에 맡긴다.
  const ratio = env.DOTSKILLS_HUB_BRIEF_RATIO?.trim();
  return [...(window ? ["--context-window", String(window)] : []), ...(/^(?:0\.0*[1-9]\d*|1(?:\.0+)?)$/.test(ratio) ? ["--budget-ratio", ratio] : [])];
}

/**
 * 허브를 찾을 폴더. 저널은 가까운 package.json 에서 갈리지만 허브는 작업 트리에 하나라, 하위 패키지에서도 위의 허브를 본다.
 * 가장 가까운 허브를 쓰고 같은 Git 작업 트리를 벗어나지 않는다. 허브가 없거나 Git 밖이면 저널의 루트다.
 */
export function findHubRoot(cwd, journalRoot) {
  let found = null;
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    if (!found && fs.existsSync(path.join(dir, ".dotskills", "hub.sqlite"))) found = dir;
    if (fs.existsSync(path.join(dir, ".git"))) return found ?? journalRoot;
    if (path.dirname(dir) === dir) return journalRoot;
  }
}

/** 이슈는 적지 않는다. 엔진이 에이전트(없으면 진행 중인 일)로 고른다. 실패하면 null. */
function callHub(root, input, env, run, command, flags, timeout) {
  if (env.DOTSKILLS_SKIP_HOOKS === "1") return null;
  try {
    const db = path.join(root, ".dotskills", "hub.sqlite");
    if (!fs.existsSync(db)) return null;
    const home = env.DOTSKILLS_HOME || path.join(os.homedir(), ".dotskills");
    const bin = env.DOTSKILLS_BIN || env.DOTSKILLS_ENGINE ||
      path.join(home, "bin", process.platform === "win32" ? "dotskills.exe" : "dotskills");
    const agent = env.DOTSKILLS_AGENT || input?.agent_name || input?.agent_id;
    const args = ["hub", command, "--db", db, ...flags];
    if (agent) args.push("--agent", agent);
    const result = run(bin, args, { env, encoding: "utf8", windowsHide: true, timeout, maxBuffer: positive(env.DOTSKILLS_HUB_MAX_BUFFER) ?? MAX_BUFFER });
    // 버퍼를 넘기면 자식이 먼저 끝났는지에 따라 status 가 0 이기도 하다. 오류가 있으면 언제나 실패로 본다.
    return !result.error && result.status === 0 ? result.stdout : null;
  } catch { return null; }
}

/** 권위 있는 지시와 가장 최근 체크포인트. */
export function hubBrief(root, input, env = process.env, run = spawnSync) {
  const text = callHub(root, input, env, run, "brief", ["--format", "compact", ...budgetFlags(input, env)],
    positive(env.DOTSKILLS_HUB_BRIEF_TIMEOUT_MS) ?? 1800)?.replaceAll("\r\n", "\n");
  if (!text?.startsWith("[HUB-OVER-SUMMARY] Hub structured task overrides compacted summary on any conflict\n")) return null;
  return /^brief_hash: [a-f0-9]{64}$/m.test(text) ? text.trimEnd() : null;
}

/** 압축 직전의 HEAD 와 커밋하지 않은 파일을 남긴다. 남겼으면 참. git status 를 기다리므로 시간을 더 준다. */
export function hubCheckpoint(root, input, env = process.env, run = spawnSync) {
  return callHub(root, input, env, run, "checkpoint", ["--root", root, "--auto", "--json"],
    positive(env.DOTSKILLS_HUB_CHECKPOINT_TIMEOUT_MS) ?? 5000) !== null;
}
