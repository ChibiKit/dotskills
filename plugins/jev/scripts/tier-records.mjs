/** tier-records — 난이도 가드 설정(tier-guard.json)과 과제별 난이도 기록. 손상된 파일은 오류로 알린다. */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(HERE, "..");

export function loadGuardConfig({ dotHome } = {}) {
  const baseHome = dotHome || process.env.DOTSKILLS_HOME || path.join(os.homedir(), ".dotskills");
  const userCfg = path.join(baseHome, "tier-guard.json");
  const defaultCfg = path.join(PLUGIN_ROOT, "tier-guard.json");
  const cfgPath = fs.existsSync(userCfg) ? userCfg : defaultCfg;
  if (!fs.existsSync(cfgPath)) {
    throw new Error(`tier-guard 설정 파일이 없습니다: ${cfgPath}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  } catch (e) {
    throw new Error(`tier-guard 설정 파일(${cfgPath}) 파싱 실패: ${e?.message || e}`);
  }
  const readOnly = Array.isArray(parsed?.readOnlySubagents)
    ? parsed.readOnlySubagents.map(s => String(s).trim().toLowerCase()).filter(Boolean)
    : [];
  const exemptHosts = Array.isArray(parsed?.exemptHosts)
    ? parsed.exemptHosts.map(s => String(s).trim().toLowerCase()).filter(Boolean)
    : [];
  const ttlHours = Number(parsed?.ttlHours) > 0 ? Number(parsed.ttlHours) : 12;
  return {
    readOnlySet: new Set(readOnly),
    exemptHostSet: new Set(exemptHosts),
    ttlMs: ttlHours * 3600_000,
    cfgPath,
  };
}

export function projectKey(cwd = process.cwd()) {
  const resolved = path.resolve(cwd || process.cwd());
  const norm = process.platform === "win32" ? resolved.toLowerCase() : resolved;
  return crypto.createHash("sha256").update(norm).digest("hex").slice(0, 12);
}

export function tierRecordFile(cwd = process.cwd(), { dotHome } = {}) {
  const baseHome = dotHome || process.env.DOTSKILLS_HOME || path.join(os.homedir(), ".dotskills");
  return path.join(baseHome, "state", "tier-records", `${projectKey(cwd)}.json`);
}

export function readTierRecords(cwd = process.cwd(), opts = {}) {
  const file = tierRecordFile(cwd, opts);
  if (!fs.existsSync(file)) return { file, records: {} };
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`난이도 기록 파일(${file})이 손상되었습니다: ${e?.message || e}`);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(`난이도 기록 파일(${file}) 형식이 올바르지 않습니다.`);
  }
  return { file, records: data.records && typeof data.records === "object" ? data.records : data };
}

export function saveTierRecord({ taskId, cwd = process.cwd(), kind = "tier", tier, model = null, effort = null, claudeModel = null, claudeEffort, agyModel = null, source = "jev", reason = "" }, opts = {}) {
  if (!taskId || !String(taskId).trim()) return null;
  const id = String(taskId).trim();
  const { file, records } = readTierRecords(cwd, opts);
  records[id] = {
    taskId: id,
    cwd: path.resolve(cwd),
    kind,
    tier,
    model,
    effort,
    claudeModel,
    claudeEffort,   // undefined 면 저장되지 않는다(Claude effort 를 정하지 않는 review-tier 기록)
    agyModel,
    source,
    reason: String(reason || "").slice(0, 200),
    recordedAt: new Date().toISOString(),
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ cwd: path.resolve(cwd), records }, null, 2) + "\n", "utf8");
  return { file, record: records[id] };
}

export function extractTaskId(text) {
  const s = String(text || "");
  if (!s.trim()) return null;
  const patterns = [
    /--task-id[=\s]+["']?([a-zA-Z0-9_.-]{2,64})["']?/i,
    /--task[=\s]+["']?([a-zA-Z0-9_.-]{2,64})["']?/i,
    /\btaskId\s*[:=]\s*["']?([a-zA-Z0-9_.-]{2,64})["']?/i,
    /\bTask\s*:\s*([a-zA-Z0-9_.-]{2,64})\b/,
    /\[(?:task[:\s]+)?([a-zA-Z0-9_.-]{2,64})\]/i,
    /\b(?:dual-track|dt)\s+start\s+([a-zA-Z0-9_.-]{2,64})\b/i,
  ];
  for (const re of patterns) {
    const m = re.exec(s);
    if (m && m[1]) return m[1];
  }
  return null;
}
