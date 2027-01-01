import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const SOURCE_EXTS = new Set([
  ".rs", ".ts", ".tsx", ".js", ".mjs", ".cjs", ".jsx",
  ".py", ".go", ".java", ".kt", ".kts", ".cs",
  ".c", ".cc", ".cpp", ".cxx", ".h", ".hh", ".hpp", ".swift", ".rb", ".php",
]);

export const FULL_READ_LINE_CAP = 400;

export function normPath(target) {
  if (typeof target !== "string" || !target.trim()) return "";
  const resolved = path.resolve(target.trim());
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function gortexBinName(platform = process.platform) {
  return platform === "win32" ? "gortex.exe" : "gortex";
}

/**
 * 설치된 gortex 실행 파일 경로를 찾는다. 없으면 null.
 */
export function findGortexBin({ env = process.env, home = os.homedir(), platform = process.platform } = {}) {
  const bin = gortexBinName(platform);
  const dotHome = env.DOTSKILLS_HOME || path.join(home, ".dotskills");
  const candidates = [
    env.DOTSKILLS_GORTEX_BIN,
    env.GORTEX_BIN,
    path.join(dotHome, "gortex", "bin", bin),
    path.join(dotHome, "bin", bin),
    platform === "win32" && env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, "Programs", "gortex", bin) : null,
    path.join(home, ".local", "bin", bin),
    "/usr/local/bin/gortex",
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch { /* 다음 후보 */ }
  }

  for (const dir of String(env.PATH || "").split(path.delimiter).filter(Boolean)) {
    const full = path.join(dir, bin);
    try {
      if (fs.statSync(full).isFile()) return full;
    } catch { /* 계속 */ }
  }
  return null;
}

/**
 * cwd 에서 위로 올라가 .git(디렉터리 또는 워크트리 파일) 기준 저장소 루트를 찾는다.
 */
export function findGitRoot(cwd) {
  if (typeof cwd !== "string" || !cwd.trim()) return null;
  let cur;
  try { cur = path.resolve(cwd); } catch { return null; }
  for (;;) {
    try {
      if (fs.existsSync(path.join(cur, ".git"))) return cur;
    } catch { /* 무시 */ }
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

/**
 * ~/.gortex/config.yaml 의 `repos:` 항목에 대상 저장소(또는 상위)가 등록돼 있는지 본다.
 */
export function listTrackedRepos({ home = os.homedir(), env = process.env } = {}) {
  const configFile = env.GORTEX_CONFIG || path.join(env.GORTEX_HOME || path.join(home, ".gortex"), "config.yaml");
  let raw = "";
  try { raw = fs.readFileSync(configFile, "utf8"); } catch { return []; }
  const out = [];
  for (const line of raw.split(/\r?\n/)) {
    const m = /^\s*-\s*path:\s*(.+?)\s*$/.exec(line);
    if (!m) continue;
    const cleaned = m[1].replace(/^(['"])(.*)\1$/, "$2").trim();
    if (cleaned) out.push(cleaned);
  }
  return out;
}

/**
 * 연결된 작업 트리면 본 저장소 루트, 아니면 null. 서브모듈은 `.git` 이 파일이어도 commondir 가 없어 null 이다.
 */
function mainRepoRoot(repoRoot) {
  try {
    const gitDir = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(path.join(repoRoot, ".git"), "utf8"))[1];
    const linked = path.resolve(repoRoot, gitDir);
    const common = path.resolve(linked, fs.readFileSync(path.join(linked, "commondir"), "utf8").trim());
    return path.basename(common) === ".git" ? path.dirname(common) : null;
  } catch { return null; }
}

export function isRepoTracked(repoRoot, opts = {}) {
  const env = opts.env || process.env;
  if (env.DOTSKILLS_GORTEX_TRACKED === "1") return true;
  if (env.DOTSKILLS_GORTEX_TRACKED === "0") return false;
  if (!repoRoot) return false;
  if (fs.existsSync(path.join(repoRoot, ".gortex.yaml"))) return true;
  const targets = [repoRoot, mainRepoRoot(repoRoot)].filter(Boolean).map(normPath);
  return listTrackedRepos(opts).some(entry => {
    const normEntry = normPath(entry);
    return targets.some(target => normEntry === target || target.startsWith(normEntry + path.sep));
  });
}

export function isSourceFile(filePath) {
  if (typeof filePath !== "string" || !filePath.trim()) return false;
  return SOURCE_EXTS.has(path.extname(filePath.trim()).toLowerCase());
}

/**
 * 텍스트 파일 줄 수를 센다. 바이너리·미존재는 null.
 */
export function countFileLines(filePath) {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return null;
    if (st.size === 0) return 0;
    const raw = fs.readFileSync(filePath);
    if (raw.subarray(0, 4096).includes(0)) return null;
    let lines = 0;
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] === 10) lines++;
    }
    if (raw[raw.length - 1] !== 10) lines++;
    return lines;
  } catch {
    return null;
  }
}

export function gortexStateDir({ env = process.env, home = os.homedir() } = {}) {
  return env.DOTSKILLS_STATE_DIR || path.join(env.DOTSKILLS_HOME || path.join(home, ".dotskills"), "state", "gortex");
}
