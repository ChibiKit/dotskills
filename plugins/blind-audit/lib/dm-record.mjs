/** dm-record — 우회에 적은 결정 번호가 결정 기억(dm)에 실제로 있는지 확인한다. 확인하지 못하면 없는 것으로 본다. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SIBLING = fileURLToPath(new URL("../../decision-memory/scripts/dm.mjs", import.meta.url));
const isFile = file => { try { return fs.statSync(file).isFile(); } catch { return false; } };

/** project-journal 과 같은 순서로 찾는다: DM_CLI > 저장소의 옆 폴더 > <DOTSKILLS_HOME>/decision-memory. */
function dmCli(env) {
  const home = env.DOTSKILLS_HOME || path.join(os.homedir(), ".dotskills");
  return (env.DM_CLI ? [env.DM_CLI] : [SIBLING, path.join(home, "decision-memory", "scripts", "dm.mjs")]).find(isFile) ?? null;
}

/** "17"·"#17"·"dm-17"·"dm #17"·"decision:17"·"correction:10" 을 dm 의 번호로 바꾼다. 그 밖은 null. */
function dmTarget(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const m = /^(?:dm[\s-]*)?((?:decision|correction):)?#?([1-9]\d*)$/i.exec(String(value).trim());
  return m ? `${(m[1] ?? "").toLowerCase()}${m[2]}` : null;
}

/**
 * values 중 하나라도 활성 결정·정정을 가리키는지 본다. 번호 하나는 저장소의 결정 > 저장소의 정정 > 공용(default) 결정 > 공용 정정
 * 가운데 처음 나온 기록이다. 대체된 저장소 결정이 번호만 같은 다른 기록 덕분에 통과하지 않게 한다.
 * @returns {string|null} 통과하면 null, 아니면 사유
 */
export function dmRecordError(repoRoot, values, env = process.env) {
  let targets = [...new Set(values.map(dmTarget).filter(Boolean))];
  const given = targets.join(", ");
  if (!targets.length) return `결정 번호 형식이 아닙니다(${values.map(String).join(", ")}). 결정 기억의 번호(예: 17, dm-17, correction:10)를 적으십시오.`;
  const cli = dmCli(env);
  if (!cli) return "결정 기억(dm)을 찾지 못해 결정 번호를 확인할 수 없습니다.";
  for (const where of [["--cwd", path.resolve(repoRoot)], ["--project", "default"]]) {
    // 훅 제한 시간(5초) 안에 두 곳을 다 볼 수 있게 끊는다.
    const r = spawnSync(process.execPath, [cli, "show", ...targets, ...where], { env, encoding: "utf8", timeout: 1500, windowsHide: true });
    let records;
    try { records = r.status === 0 ? JSON.parse(r.stdout) : null; } catch { records = null; }
    if (!Array.isArray(records)) return `결정 기억(dm)을 읽지 못해 결정 번호를 확인할 수 없습니다: ${r.error?.message || String(r.stderr || "").trim() || "알 수 없는 오류"}`;
    const found = target => records.find(record => target === String(record?.id) || target === `${record?.kind}:${record?.id}`);
    if (targets.some(target => found(target)?.status === "active")) return null;
    targets = targets.filter(target => !found(target));
    if (!targets.length) break;
  }
  return `결정 기억에 활성 결정·정정이 없는 번호입니다(${given}). 사용자 결정을 'dm add decision' 으로 먼저 기록하십시오.`;
}
