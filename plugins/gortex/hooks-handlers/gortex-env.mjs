import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseYaml } from "./yaml-lite.mjs";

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
 * ~/.gortex/config.yaml 의 `repos` 목록에 적힌 경로들. 파일이 없으면 빈 목록, 있는데 읽지 못하면 null 이다.
 * 못 읽은 것을 빈 목록으로 보면 이미 등록한 저장소를 새 저장소로 잘못 안다.
 */
export function listTrackedRepos({ home = os.homedir(), env = process.env } = {}) {
  const configFile = env.GORTEX_CONFIG || path.join(env.GORTEX_HOME || path.join(home, ".gortex"), "config.yaml");
  let raw = "";
  try { raw = fs.readFileSync(configFile, "utf8"); } catch (error) { return error.code === "ENOENT" ? [] : null; }
  const out = [];
  const collect = (value) => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value.repos)) out.push(...value.repos.map((repo) => repo?.path).filter((entry) => typeof entry === "string" && entry.trim()));
    Object.values(value).forEach(collect);
  };
  try { collect(parseYaml(raw)); } catch { return null; }
  return out;
}

/**
 * 작업 트리의 Git 디렉터리와, 연결된 작업 트리들이 함께 쓰는 공통 디렉터리(id 는 그 실제 경로). Git 표식이 없거나 끊겼으면 null.
 * 서브모듈은 `.git` 이 파일이어도 commondir 가 없어 연결된 트리가 아니다.
 */
function gitDirs(repoRoot) {
  try {
    const dot = path.join(repoRoot, ".git");
    const dir = fs.statSync(dot).isDirectory() ? dot : path.resolve(repoRoot, /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(dot, "utf8"))[1]);
    const pointer = path.join(dir, "commondir"), linked = fs.existsSync(pointer);
    const common = linked ? path.resolve(dir, fs.readFileSync(pointer, "utf8").trim()) : dir;
    return { dir, linked, common, id: normPath(fs.realpathSync(common)) };
  } catch { return null; }
}

/** git 이 읽는 HEAD: 브랜치를 가리키거나(ref: refs/…) 커밋 해시(SHA-1 40자, SHA-256 64자)다. */
const GIT_HEAD = /^(?:ref:\s*refs\/\S+|[0-9a-f]{40}|[0-9a-f]{64})\s*$/i;
function hasValidHead(dir) {
  try { return GIT_HEAD.test(fs.readFileSync(path.join(dir, "HEAD"), "utf8")); } catch { return false; }
}

/** git 이 저장소로 인정하는 모양인가. 빈 .git, 비었거나 망가진 HEAD, 사라진 gitdir 를 가리키는 파일은 아니다. 프로세스를 띄우지 않고 git 과 같은 세 가지를 본다. */
export function isGitRepository(repoRoot) {
  const git = gitDirs(repoRoot);
  return Boolean(git) && hasValidHead(git.dir) && ["objects", "refs"].every((name) => fs.existsSync(path.join(git.common, name)));
}

/** "tracked" | "untracked" | "unknown"(설정을 읽지 못해 알 수 없음). 연결된 작업 트리는 본 저장소의 등록과 표식을 따른다. */
export function trackingState(repoRoot, opts = {}) {
  const env = opts.env || process.env;
  if (env.DOTSKILLS_GORTEX_TRACKED === "1") return "tracked";
  if (env.DOTSKILLS_GORTEX_TRACKED === "0" || !repoRoot) return "untracked";
  const git = gitDirs(repoRoot);
  const main = git?.linked && path.basename(git.common) === ".git" ? path.dirname(git.common) : null;
  const roots = [repoRoot, main].filter(Boolean);
  if (roots.some((root) => fs.existsSync(path.join(root, ".gortex.yaml")))) return "tracked";
  const entries = listTrackedRepos(opts);
  if (!entries) return "unknown";
  const targets = roots.map(normPath);
  const listed = entries.some((entry) => {
    const normEntry = normPath(entry);
    if (targets.some((target) => normEntry === target || target.startsWith(normEntry + path.sep))) return true;
    // 별도 Git 디렉터리와 서브모듈은 공통 디렉터리의 자리로 본 저장소를 알 수 없어, 등록된 저장소의 것과 견준다.
    return git?.linked === true && gitDirs(entry)?.id === git.id;
  });
  return listed ? "tracked" : "untracked";
}

export const isRepoTracked = (repoRoot, opts) => trackingState(repoRoot, opts) === "tracked";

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
