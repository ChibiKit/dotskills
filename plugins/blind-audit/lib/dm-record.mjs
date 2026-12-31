/** dm-record — 우회에 적은 결정 번호가 결정 기억(dm)에 실제로 있는지 확인한다. 확인하지 못하면 없는 것으로 본다. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const SIBLING = fileURLToPath(new URL("../../decision-memory/scripts/dm.mjs", import.meta.url));
const require = createRequire(import.meta.url);
// 훅 제한 시간(5초) 안에 끝나도록, 잠긴 DB 를 기다리는 마감은 여러 DB·여러 번 부르기를 통틀어 시작 뒤 이만큼이다.
const WAIT_BUDGET_MS = 3000;
const RETRY_MS = 25;
const TABLES = { decision: "decisions", correction: "corrections" };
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
 * dm 의 lib 를 이 프로세스에서 바로 부른다(동기 require). DM_CLI 가 lib 없이 놓인 대체 CLI 이거나 ES 모듈을 require 하지 못하는
 * 옛 Node(22.12 미만)면 null 이고, 그때만 CLI 를 따로 띄운다.
 */
function dmLib(cli) {
  const files = ["store.mjs", "project.mjs"].map(name => path.join(path.dirname(cli), "..", "lib", name));
  if (!files.every(isFile)) return null;
  const { emitWarning } = process;
  process.emitWarning = (warning, ...rest) => { if (!String(warning).includes("SQLite is an experimental feature")) emitWarning.call(process, warning, ...rest); };
  try { return Object.assign({}, ...files.map(file => require(file))); } catch { return null; } finally { process.emitWarning = emitWarning; }
}

/** 지금부터 잠금을 기다릴 수 있는 마감 시각. 한 훅에서 여러 번 확인하면 하나를 만들어 함께 쓴다. */
export const dmDeadline = () => Date.now() + WAIT_BUDGET_MS;

/** 잠겨 있으면(SQLITE_BUSY·SQLITE_LOCKED) deadline 까지만 다시 시도한다. 한 트랜잭션으로 읽어 읽는 도중에는 기다리지 않는다. */
function readDb(file, targets, deadline) {
  // busy_timeout 은 실제 시계가 아니라 잠든 횟수를 세어 Windows 에서 3초 설정이 4.6초가 된다. 그래서 끄고 직접 잰다.
  // dm 의 openStore 는 기다리는 시간을 받지 않아 여기서 읽기 전용으로 연다.
  const { DatabaseSync } = require("node:sqlite");
  for (;;) {
    let db;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      db.exec("PRAGMA busy_timeout=0; BEGIN");
      return targets.flatMap(({ kind, id }) => {
        const row = db.prepare(`SELECT * FROM ${TABLES[kind]} WHERE id=?`).get(id);
        return row ? [{ kind, id: row.id, status: row.status ?? "active" }] : [];   // 옛 DB 의 정정에는 상태가 없고 모두 활성이다
      });
    } catch (error) {
      if (![5, 6].includes(error?.errcode & 0xff) || Date.now() + RETRY_MS >= deadline) throw error;
    } finally { db?.close(); }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_MS);
  }
}

/** targets 가 가리키는 기록들. 종류를 적지 않은 번호는 결정과 정정을 모두 본다(dm show 와 같다). 읽지 못하면 던진다. */
function readRecords(cli, targets, { cwd, project }, env, deadline) {
  const lib = dmLib(cli);
  if (lib) {
    const file = lib.resolveDbPath({ env, project: lib.resolveProject({ project, cwd }) });
    if (!fs.existsSync(file)) return [];
    return readDb(file, targets.flatMap(value => {
      const target = lib.parseTarget(value);
      return value.includes(":") ? [target] : [target, { ...target, kind: "correction" }];
    }), deadline);
  }
  const timeout = Math.min(1500, deadline - Date.now());
  if (timeout <= 0) throw new Error("기다릴 수 있는 시간이 다 됐습니다");
  const r = spawnSync(process.execPath, [cli, "show", ...targets, ...(project ? ["--project", project] : ["--cwd", cwd])], { env, encoding: "utf8", timeout, windowsHide: true });
  let records;
  try { records = r.status === 0 ? JSON.parse(r.stdout) : null; } catch { records = null; }
  if (!Array.isArray(records)) throw new Error(r.error?.message || String(r.stderr || "").trim() || "알 수 없는 오류");
  return records;
}

/**
 * values 중 하나라도 활성 결정·정정을 가리키는지 본다. 번호 하나는 저장소의 결정 > 저장소의 정정 > 공용(default) 결정 > 공용 정정
 * 가운데 처음 나온 기록이다. 대체된 저장소 결정이 번호만 같은 다른 기록 덕분에 통과하지 않게 한다.
 * deadline 은 두 DB 가 함께 쓰는 마감 시각이다. 그 안에 읽지 못하면 확인하지 못한 것으로 끝낸다.
 * @returns {string|null} 통과하면 null, 아니면 사유
 */
export function dmRecordError(repoRoot, values, env = process.env, deadline = dmDeadline()) {
  let targets = [...new Set(values.map(dmTarget).filter(Boolean))];
  const given = targets.join(", ");
  if (!targets.length) return `결정 번호 형식이 아닙니다(${values.map(String).join(", ")}). 결정 기억의 번호(예: 17, dm-17, correction:10)를 적으십시오.`;
  const cli = dmCli(env);
  if (!cli) return "결정 기억(dm)을 찾지 못해 결정 번호를 확인할 수 없습니다.";
  for (const where of [{ cwd: path.resolve(repoRoot) }, { project: "default" }]) {
    let records;
    try { records = readRecords(cli, targets, where, env, deadline); } catch (error) {
      return `결정 기억(dm)을 읽지 못해 결정 번호를 확인할 수 없습니다: ${error?.message || "알 수 없는 오류"}`;
    }
    const found = target => records.find(record => target === String(record?.id) || target === `${record?.kind}:${record?.id}`);
    if (targets.some(target => found(target)?.status === "active")) return null;
    targets = targets.filter(target => !found(target));
    if (!targets.length) break;
  }
  return `결정 기억에 활성 결정·정정이 없는 번호입니다(${given}). 사용자 결정을 'dm add decision' 으로 먼저 기록하십시오.`;
}
